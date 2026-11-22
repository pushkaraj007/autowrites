import NodeSqlParser from 'node-sql-parser';
import type {
  AnalyzedSchema,
  SqlDialect,
  SqlValidationIssue,
  SqlValidationResult,
} from './types.ts';

const ParserCtor =
  (NodeSqlParser as unknown as { Parser?: typeof NodeSqlParser.Parser }).Parser ||
  (NodeSqlParser as unknown as typeof NodeSqlParser.Parser);
const parser = new ParserCtor();

const WRITE_KEYWORD_REGEX =
  /^\s*(?:DROP|DELETE|UPDATE|INSERT|ALTER|TRUNCATE|CREATE|REPLACE|MERGE|GRANT|REVOKE|ATTACH|DETACH|COPY|PRAGMA|EXEC|CALL)\b/i;

function mapToParserDatabase(dialect: SqlDialect): string {
  switch (dialect) {
    case 'MySQL':
      return 'MySQL';
    case 'SQL Server':
      return 'TransactSQL';
    case 'Snowflake':
      return 'Snowflake';
    default:
      return 'PostgresQL';
  }
}

function normalizeSqlForAst(sql: string, dialect: SqlDialect): string {
  let out = sql.trim();
  // Strip Oracle FETCH FIRST / DuckDB STRFTIME quirks if using PostgresQL grammar
  if (dialect === 'Oracle') {
    out = out.replace(/\bFETCH\s+FIRST\s+(\d+)\s+ROWS\s+ONLY\b/gi, 'LIMIT $1');
  }
  return out;
}

export function validateSqlAgainstSchema(
  rawSql: string,
  schema: AnalyzedSchema,
  dialect: SqlDialect,
): SqlValidationResult {
  const sql = (rawSql || '').trim();
  const issues: SqlValidationIssue[] = [];

  if (!sql) {
    return {
      valid: false,
      readOnlySafe: true,
      statementType: 'EMPTY',
      referencedTables: [],
      referencedColumns: [],
      issues: [{ severity: 'error', code: 'SYNTAX_ERROR', message: 'Enter a SQL query to validate.' }],
    };
  }

  // Strip comments before read-only check
  const uncommented = sql
    .replace(/--[^\n]*/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .trim();

  if (WRITE_KEYWORD_REGEX.test(uncommented) || /;\s*(?:DROP|DELETE|UPDATE|INSERT|ALTER|TRUNCATE)\b/i.test(uncommented)) {
    issues.push({
      severity: 'error',
      code: 'UNSAFE_WRITE',
      message: 'Blocked: Only read-only SELECT / WITH queries are allowed. Destructive or write statements are rejected.',
    });
    return {
      valid: false,
      readOnlySafe: false,
      statementType: 'UNSAFE',
      referencedTables: [],
      referencedColumns: [],
      issues,
    };
  }

  const knownTables = new Map<string, { name: string; cols: Set<string>; role: string; shadowOf?: string }>();
  for (const t of schema.tables) {
    knownTables.set(t.name.toUpperCase(), {
      name: t.name,
      cols: new Set(t.columns.map((c) => c.name.toUpperCase())),
      role: t.role,
      shadowOf: t.shadowOf,
    });
  }

  let statementType = 'SELECT';
  const referencedTables = new Set<string>();
  const referencedColumns = new Set<string>();
  const aliasToTable = new Map<string, string>();
  const cteNames = new Set<string>();

  // Parse AST via node-sql-parser
  const dbOpt = { database: mapToParserDatabase(dialect) };
  let astParsed = false;

  try {
    const normalized = normalizeSqlForAst(uncommented, dialect);
    const ast = parser.astify(normalized, dbOpt);
    astParsed = true;
    const stmts = Array.isArray(ast) ? ast : [ast];

    for (const stmt of stmts) {
      if (!stmt || typeof stmt !== 'object') continue;
      const type = String((stmt as { type?: string }).type || 'select').toUpperCase();
      statementType = type;
      if (type !== 'SELECT') {
        issues.push({
          severity: 'error',
          code: 'UNSAFE_WRITE',
          message: `Blocked statement type "${type}". Only read-only SELECT queries are permitted.`,
        });
      }

      // Collect CTE names so they aren't flagged as missing tables
      const withArr = (stmt as { with?: Array<{ name?: { value?: string } }> }).with;
      if (Array.isArray(withArr)) {
        for (const cte of withArr) {
          if (cte?.name?.value) cteNames.add(cte.name.value.toUpperCase());
        }
      }
    }

    // Extract table & column authority lists from node-sql-parser
    const tableList = parser.tableList(normalized, dbOpt);
    for (const entry of tableList) {
      // format: "select::null::INV_MST"
      const parts = entry.split('::');
      const tbl = (parts[2] || '').replace(/^["`[\]]+|["`[\]]+$/g, '').trim();
      if (tbl && !cteNames.has(tbl.toUpperCase())) {
        referencedTables.add(tbl);
      }
    }

    const colList = parser.columnList(normalized, dbOpt);
    for (const entry of colList) {
      const parts = entry.split('::');
      const tblOrAlias = (parts[1] || '').replace(/^["`[\]]+|["`[\]]+$/g, '').trim();
      const col = (parts[2] || '').replace(/^["`[\]]+|["`[\]]+$/g, '').trim();
      if (col && col !== '(.*)') {
        referencedColumns.add(tblOrAlias && tblOrAlias !== 'null' ? `${tblOrAlias}.${col}` : col);
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Unable to parse SQL syntax.';
    issues.push({
      severity: 'warning',
      code: 'SYNTAX_ERROR',
      message: `AST parser notice (${dialect}): ${msg.slice(0, 140)}`,
    });
  }

  // Build alias map via FROM / JOIN regex (reliable across all dialects including DuckDB functions)
  const fromJoinRegex =
    /\b(?:FROM|JOIN)\s+["`[]?([A-Za-z_][A-Za-z0-9_$]*)["`\]]?(?:\s+(?:AS\s+)?["`[]?([A-Za-z_][A-Za-z0-9_$]*)["`\]]?)?/gi;
  const SQL_RESERVED_AFTER_TABLE = new Set([
    'ON',
    'WHERE',
    'GROUP',
    'ORDER',
    'LIMIT',
    'JOIN',
    'LEFT',
    'RIGHT',
    'INNER',
    'OUTER',
    'CROSS',
    'FULL',
    'HAVING',
    'UNION',
    'FETCH',
    'SET',
  ]);

  let m: RegExpExecArray | null;
  while ((m = fromJoinRegex.exec(uncommented)) !== null) {
    const tbl = m[1];
    const maybeAlias = m[2];
    if (tbl && !cteNames.has(tbl.toUpperCase())) {
      if (!astParsed) referencedTables.add(tbl);
      aliasToTable.set(tbl.toUpperCase(), tbl.toUpperCase());
      if (maybeAlias && !SQL_RESERVED_AFTER_TABLE.has(maybeAlias.toUpperCase())) {
        aliasToTable.set(maybeAlias.toUpperCase(), tbl.toUpperCase());
      }
    }
  }

  // 1. Validate referenced tables exist & check for shadow tables
  const validUpperTables = new Set<string>();
  for (const tbl of referencedTables) {
    const upper = tbl.toUpperCase();
    const meta = knownTables.get(upper);
    if (!meta) {
      issues.push({
        severity: 'error',
        code: 'UNKNOWN_TABLE',
        message: `Hallucinated or unknown table "${tbl}" — not present in the loaded schema.`,
      });
    } else {
      validUpperTables.add(upper);
      if (meta.role === 'shadow') {
        issues.push({
          severity: 'warning',
          code: 'SHADOW_TABLE',
          message: `Shadow table "${meta.name}" referenced. ${meta.shadowOf ? `Prefer current master table "${meta.shadowOf}" to avoid duplicate historical snapshots.` : 'Verify you intend to query archival rows.'}`,
        });
      }
    }
  }

  // 2. Validate referenced columns against resolved tables
  for (const colRef of referencedColumns) {
    if (colRef.includes('.')) {
      const [prefix, colName] = colRef.split('.');
      const resolvedTableUpper = aliasToTable.get(prefix.toUpperCase()) || prefix.toUpperCase();
      if (cteNames.has(resolvedTableUpper)) continue;
      const meta = knownTables.get(resolvedTableUpper);
      if (meta && !meta.cols.has(colName.toUpperCase())) {
        issues.push({
          severity: 'error',
          code: 'UNKNOWN_COLUMN',
          message: `Unknown column "${colRef}" — column "${colName}" does not exist on table "${meta.name}".`,
        });
      }
    } else {
      // Unqualified column: check if it exists in any referenced table (ignore SELECT aliases)
      const colUpper = colRef.toUpperCase();
      const existsInSelected = Array.from(validUpperTables).some((tUp) =>
        knownTables.get(tUp)?.cols.has(colUpper),
      );
      const isSelectAlias = new RegExp(`\\bAS\\s+["\`\\[]?${colRef}["\`\\]]?\\b`, 'i').test(
        uncommented,
      );
      if (validUpperTables.size > 0 && !existsInSelected && !isSelectAlias) {
        issues.push({
          severity: 'error',
          code: 'UNKNOWN_COLUMN',
          message: `Unknown column "${colRef}" — not found in referenced table(s).`,
        });
      }
    }
  }

  // 3. Detect Crimson Fan-Out Join Trap predicates in JOIN ... ON a.COL = b.COL
  const trapColNames = new Set(
    schema.edges
      .filter((e) => e.kind === 'trap')
      .flatMap((e) => [e.sourceColumn.toUpperCase(), e.targetColumn.toUpperCase()]),
  );
  const joinOnRegex =
    /\bON\s+[A-Za-z_][A-Za-z0-9_$]*\.([A-Za-z_][A-Za-z0-9_$]*)\s*=\s*[A-Za-z_][A-Za-z0-9_$]*\.([A-Za-z_][A-Za-z0-9_$]*)/gi;
  let jm: RegExpExecArray | null;
  while ((jm = joinOnRegex.exec(uncommented)) !== null) {
    const leftCol = jm[1].toUpperCase();
    const rightCol = jm[2].toUpperCase();
    if (leftCol === rightCol && trapColNames.has(leftCol)) {
      issues.push({
        severity: 'error',
        code: 'FAN_OUT_JOIN',
        message: `DANGEROUS FAN-OUT JOIN detected on "${leftCol}". Joining on non-unique column "${leftCol}" multiplies rows and inflates SUM()/COUNT() totals.`,
      });
    }
  }

  const readOnlySafe = !issues.some((i) => i.code === 'UNSAFE_WRITE');
  const hasErrors = issues.some((i) => i.severity === 'error');

  return {
    valid: !hasErrors,
    readOnlySafe,
    statementType,
    referencedTables: Array.from(referencedTables),
    referencedColumns: Array.from(referencedColumns),
    issues,
  };
}
