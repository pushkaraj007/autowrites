import * as XLSX from 'xlsx';
import { DEMO_FUND_DDL, DEMO_FUND_SEED_SQL } from './demoFundSchema.ts';
import {
  parseSmartCsvText,
  parseSmartSheetMatrix,
  type SmartParsedTable,
} from './smartTabularParser.ts';
import type {
  ColumnSemanticUnit,
  DuckDbQueryResult,
  ExcelWorkbookInspect,
  ForeignKeyRef,
  ParsedColumn,
  ParsedSchema,
  ParsedTable,
  SuggestedOverlapJoin,
} from './types.ts';

type DuckDbModule = typeof import('@duckdb/duckdb-wasm');
type AsyncDuckDB = import('@duckdb/duckdb-wasm').AsyncDuckDB;
type AsyncDuckDBConnection = import('@duckdb/duckdb-wasm').AsyncDuckDBConnection;

let dbInstance: AsyncDuckDB | null = null;
let connInstance: AsyncDuckDBConnection | null = null;
let initPromise: Promise<AsyncDuckDBConnection> | null = null;
let demoLoaded = false;

export async function getDuckDbConnection(): Promise<AsyncDuckDBConnection> {
  if (connInstance) return connInstance;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    const duckdb: DuckDbModule = await import('@duckdb/duckdb-wasm');
    const JSDELIVR_BUNDLES = duckdb.getJsDelivrBundles();
    const bundle = await duckdb.selectBundle(JSDELIVR_BUNDLES);
    if (!bundle.mainWorker) {
      throw new Error('DuckDB-Wasm worker bundle unavailable in this browser.');
    }

    const workerBlobUrl = URL.createObjectURL(
      new Blob([`importScripts("${bundle.mainWorker}");`], { type: 'text/javascript' }),
    );
    const worker = new Worker(workerBlobUrl);
    const logger = new duckdb.ConsoleLogger(duckdb.LogLevel.WARNING);
    const db = new duckdb.AsyncDuckDB(logger, worker);
    await db.instantiate(bundle.mainModule, bundle.pthreadWorker);
    URL.revokeObjectURL(workerBlobUrl);

    const conn = await db.connect();
    dbInstance = db;
    connInstance = conn;
    return conn;
  })();

  try {
    return await initPromise;
  } catch (err) {
    initPromise = null;
    throw err;
  }
}

function splitSqlStatements(sql: string): string[] {
  return sql
    .split(/;\s*(?=\n|$)/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && !s.startsWith('--'));
}

export async function ensureDemoDatabaseLoaded(forceReload = false): Promise<void> {
  const conn = await getDuckDbConnection();
  if (demoLoaded && !forceReload) return;

  const dropTables = [
    'INV_MST',
    'INV_HIST',
    'FND_MST',
    'TXN_HIST',
    'NAV_HIST',
    'PARAM_REF',
    'AUDIT_LOG',
  ];
  for (const t of dropTables) {
    await conn.query(`DROP TABLE IF EXISTS "${t}";`);
    await conn.query(`DROP VIEW IF EXISTS "${t}";`);
  }

  for (const stmt of splitSqlStatements(DEMO_FUND_DDL)) {
    await conn.query(`${stmt};`);
  }
  for (const stmt of splitSqlStatements(DEMO_FUND_SEED_SQL)) {
    await conn.query(`${stmt};`);
  }
  demoLoaded = true;
}

function normalizeCellValue(val: unknown): unknown {
  if (typeof val === 'bigint') return Number(val);
  if (val instanceof Date) return val.toISOString().slice(0, 10);
  if (val && typeof val === 'object') {
    if (ArrayBuffer.isView(val)) return String(val);
    if (!Array.isArray(val) && 'toString' in val) {
      const str = String(val);
      return str === '[object Object]' ? JSON.stringify(val) : str;
    }
  }
  return val;
}

export async function executeDuckDbSql(sql: string, maxRows = 250): Promise<DuckDbQueryResult> {
  const conn = await getDuckDbConnection();
  const started = performance.now();
  const arrowTable = await conn.query(sql);
  const elapsedMs = Math.max(1, Math.round(performance.now() - started));

  const columns = arrowTable.schema.fields.map((f) => f.name);
  const rawRows = arrowTable.toArray();
  const rows: Array<Record<string, unknown>> = rawRows.slice(0, maxRows).map((r) => {
    const obj: Record<string, unknown> = {};
    for (const col of columns) {
      obj[col] = normalizeCellValue((r as Record<string, unknown>)[col]);
    }
    return obj;
  });

  return {
    columns,
    rows,
    rowCount: rawRows.length,
    elapsedMs,
  };
}

function sanitizeTableIdentifier(name: string): string {
  const stem = name.replace(/\.[^.]+$/, '');
  const clean = stem.replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
  const safe = /^[0-9]/.test(clean) ? `T_${clean}` : clean;
  return (safe || 'LOCAL_DATA').toUpperCase().slice(0, 48);
}

export function quoteIdent(ident: string): string {
  return `"${ident.replace(/"/g, '""')}"`;
}

async function loadSmartTableIntoDuckDb(
  conn: AsyncDuckDBConnection,
  smart: SmartParsedTable,
): Promise<{ table: ParsedTable; ddl: string }> {
  if (!dbInstance) throw new Error('DuckDB-Wasm instance is not ready.');

  const qName = quoteIdent(smart.tableName);
  const virtualName = `smart_${Date.now()}_${smart.tableName}.csv`;
  await dbInstance.registerFileText(virtualName, smart.csvText);

  await conn.query(`DROP VIEW IF EXISTS ${qName};`);
  await conn.query(`DROP TABLE IF EXISTS ${qName};`);

  // Pass explicit SQL types to DuckDB read_csv so formatted currency/percent/date columns NEVER degrade to VARCHAR
  const colStructEntries = smart.columns
    .map((c) => `'${c.name.replace(/'/g, "''")}': '${c.sqlType}'`)
    .join(', ');

  try {
    await conn.query(
      `CREATE TABLE ${qName} AS SELECT * FROM read_csv('${virtualName}', header=true, delim=',', quote='"', escape='"', nullstr='', columns={${colStructEntries}}, ignore_errors=true);`,
    );
  } catch {
    await conn.query(
      `CREATE TABLE ${qName} AS SELECT * FROM read_csv_auto('${virtualName}', header=true, ignore_errors=true);`,
    );
  }

  // Verify actual row count in DuckDB
  try {
    const cntRes = await conn.query(`SELECT COUNT(*) AS cnt FROM ${qName};`);
    const actualCnt = Number((cntRes.toArray()[0] as Record<string, unknown>)?.cnt || 0);
    if (actualCnt > 0) {
      smart.parsedTable.rowCountHint = actualCnt;
    }
  } catch {
    // Keep parser rowCountHint
  }

  return { table: smart.parsedTable, ddl: smart.ddl };
}

function inferUnitFromSummary(
  name: string,
  rawType: string,
  approxUnique: number,
  rowCount: number,
  isPrimaryKey: boolean,
): ColumnSemanticUnit {
  const upper = name.toUpperCase();
  if (/DATE|TIME|TIMESTAMP/i.test(rawType)) return 'date';
  if (isPrimaryKey || /(?:^|_)(id|code|cd|key|sku|uuid)(?:$|_)/i.test(upper)) return 'id';
  if (/INT|DEC|NUM|DOUBLE|FLOAT|REAL|HUGEINT/i.test(rawType)) {
    if (/PCT|PERCENT|RATE|RETURN|YIELD|MARGIN|BPS/i.test(upper)) return 'percent';
    if (/AUM|AMT|AMOUNT|USD|EUR|GBP|PRICE|COST|REV|FEE|NAV|BALANCE|SALES|BUDGET/i.test(upper)) {
      return 'currency';
    }
    return 'number';
  }
  if (approxUnique >= 2 && approxUnique <= Math.min(25, Math.max(2, Math.floor(rowCount * 0.75)))) {
    return 'category';
  }
  return 'text';
}

async function describeDuckDbTable(
  conn: AsyncDuckDBConnection,
  tblName: string,
): Promise<{ table: ParsedTable; ddl: string }> {
  const qName = quoteIdent(tblName);
  const desc = await conn.query(`DESCRIBE ${qName};`);
  const countRes = await conn.query(`SELECT COUNT(*) AS cnt FROM ${qName};`);
  const rowCount = Number((countRes.toArray()[0] as Record<string, unknown>)?.cnt || 0);

  // Pull lightweight SUMMARIZE stats + up to 50 sample rows so Parquet/DuckDB/SQLite also get value-backed profiles
  const summaryByCol = new Map<
    string,
    { approxUnique: number; nullCount: number; min?: string; max?: string }
  >();
  try {
    const sumRes = await conn.query(`SUMMARIZE SELECT * FROM ${qName};`);
    for (const r of sumRes.toArray() as Array<Record<string, unknown>>) {
      const cname = String(r.column_name || '');
      const nullPct = Number(String(r.null_percentage || '0').replace('%', '')) || 0;
      summaryByCol.set(cname, {
        approxUnique: Number(r.approx_unique || 0),
        nullCount: Math.round((nullPct / 100) * rowCount),
        min: r.min !== null && r.min !== undefined ? String(r.min) : undefined,
        max: r.max !== null && r.max !== undefined ? String(r.max) : undefined,
      });
    }
  } catch {
    // Non-fatal
  }

  const samplesByCol = new Map<string, Set<string>>();
  try {
    const sampleRes = await conn.query(`SELECT * FROM ${qName} LIMIT 40;`);
    for (const r of sampleRes.toArray() as Array<Record<string, unknown>>) {
      for (const [k, v] of Object.entries(r)) {
        if (v === null || v === undefined) continue;
        const set = samplesByCol.get(k) || new Set<string>();
        if (set.size < 4) {
          set.add(String(normalizeCellValue(v)));
          samplesByCol.set(k, set);
        }
      }
    }
  } catch {
    // Non-fatal
  }

  const cols: ParsedColumn[] = desc.toArray().map((row) => {
    const r = row as Record<string, unknown>;
    const colName = String(r.column_name || '');
    const colType = String(r.column_type || 'VARCHAR').toUpperCase();
    const keyFlag = String(r.key || '').toUpperCase().includes('PRI');
    const sum = summaryByCol.get(colName);
    const isPk = keyFlag || /^id$|_id$/i.test(colName);
    const approxUnique = sum?.approxUnique ?? 0;
    const isUniqueKey = rowCount > 0 && approxUnique >= rowCount && (sum?.nullCount ?? 0) === 0;
    const inferredUnit = inferUnitFromSummary(colName, colType, approxUnique, rowCount, isPk);
    const sampleValues = Array.from(samplesByCol.get(colName) || []);

    return {
      name: colName,
      rawType: colType,
      nullable: String(r.null || 'YES').toUpperCase() !== 'NO',
      isPrimaryKey: isPk,
      sampleValues: sampleValues.length > 0 ? sampleValues : undefined,
      distinctCount: approxUnique > 0 ? approxUnique : undefined,
      nullCount: sum?.nullCount,
      minValue: sum?.min,
      maxValue: sum?.max,
      inferredUnit,
      isUniqueKey,
    };
  });

  // If multiple *_id columns exist and none is explicitly PRI, pick only the best matching table stem or first ID as PK
  const explicitPk = cols.filter((c) => c.isPrimaryKey);
  let primaryKeys: string[] = [];
  if (explicitPk.length === 1) {
    primaryKeys = [explicitPk[0].name];
  } else if (explicitPk.length > 1) {
    const stem = tblName.toLowerCase().replace(/s$/, '');
    const best =
      explicitPk.find((c) => c.name.toLowerCase() === 'id' || c.name.toLowerCase().startsWith(stem)) ||
      explicitPk[0];
    primaryKeys = best ? [best.name] : [];
    for (const c of cols) {
      c.isPrimaryKey = primaryKeys.includes(c.name);
    }
  }

  const table: ParsedTable = {
    name: tblName,
    columns: cols,
    primaryKeys,
    foreignKeys: [],
    rowCountHint: rowCount,
  };

  const ddl = `CREATE TABLE ${tblName} (\n${cols
    .map((c) => `  ${c.name} ${c.rawType}${c.isPrimaryKey ? ' PRIMARY KEY' : ''}`)
    .join(',\n')}\n);`;

  return { table, ddl };
}

export async function inspectExcelWorkbook(file: File): Promise<ExcelWorkbookInspect> {
  const buf = await file.arrayBuffer();
  const wb = XLSX.read(buf, { type: 'array', bookSheets: true });
  return {
    file,
    sheetNames: wb.SheetNames || [],
  };
}

export async function loadExcelSheetsIntoDuckDb(
  file: File,
  selectedSheets: string[],
): Promise<ParsedSchema> {
  const conn = await getDuckDbConnection();
  if (!dbInstance) throw new Error('DuckDB-Wasm instance is not ready.');

  const buf = await file.arrayBuffer();
  const wb = XLSX.read(buf, { type: 'array', cellDates: false });
  const sheetsToLoad =
    selectedSheets.length > 0 ? selectedSheets : wb.SheetNames.slice(0, 1);

  const tables: ParsedTable[] = [];
  const ddlFragments: string[] = [];
  const warnings: string[] = [];

  for (const sheetName of sheetsToLoad) {
    const ws = wb.Sheets[sheetName];
    if (!ws) continue;

    // Extract exact 2D display grid (preserving formatted %, currency commas, and dates)
    const matrix = XLSX.utils.sheet_to_json<unknown[]>(ws, {
      header: 1,
      raw: false,
      defval: '',
      blankrows: true,
    });

    const hasContent = matrix.some(
      (row) => Array.isArray(row) && row.some((cell) => String(cell ?? '').trim().length > 0),
    );
    if (!hasContent) {
      warnings.push(`Sheet "${sheetName}" is empty and was skipped.`);
      continue;
    }

    // Choose a clean, readable table name (avoid generic "Sheet1")
    const isGenericSheet = /^sheet\s*\d*$/i.test(sheetName.trim());
    const preferredName =
      sheetsToLoad.length === 1 && (wb.SheetNames.length === 1 || isGenericSheet)
        ? isGenericSheet
          ? file.name
          : sheetName
        : sheetName;

    const smart = parseSmartSheetMatrix(matrix, preferredName);
    if (smart.columns.length === 0) {
      warnings.push(`Sheet "${sheetName}" had no structured columns and was skipped.`);
      continue;
    }

    const { table, ddl } = await loadSmartTableIntoDuckDb(conn, smart);
    table.sourceFile = file.name;
    tables.push(table);
    ddlFragments.push(ddl);
  }

  return {
    sourceName: file.name,
    sourceKind: 'file-upload',
    rawText: ddlFragments.join('\n\n'),
    tables,
    parseWarnings: warnings,
  };
}

export async function loadLocalFileIntoDuckDb(file: File): Promise<ParsedSchema> {
  const lowerName = file.name.toLowerCase();

  // Excel files handled via SheetJS → Smart Tabular Parser → DuckDB-Wasm
  if (lowerName.endsWith('.xlsx') || lowerName.endsWith('.xls')) {
    const info = await inspectExcelWorkbook(file);
    return loadExcelSheetsIntoDuckDb(file, info.sheetNames.slice(0, 8));
  }

  const conn = await getDuckDbConnection();
  if (!dbInstance) {
    throw new Error('DuckDB-Wasm instance is not ready.');
  }

  const tables: ParsedTable[] = [];
  const ddlFragments: string[] = [];
  const warnings: string[] = [];

  if (lowerName.endsWith('.csv') || lowerName.endsWith('.tsv')) {
    const rawText = await file.text();
    const smart = parseSmartCsvText(
      rawText,
      file.name,
      lowerName.endsWith('.tsv') ? '\t' : undefined,
    );
    if (smart.columns.length === 0) {
      throw new Error('No structured columns were found in the uploaded CSV/TSV file.');
    }
    const { table, ddl } = await loadSmartTableIntoDuckDb(conn, smart);
    table.sourceFile = file.name;
    tables.push(table);
    ddlFragments.push(ddl);

    return {
      sourceName: file.name,
      sourceKind: 'file-upload',
      rawText: ddlFragments.join('\n\n'),
      tables,
      parseWarnings: warnings,
    };
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  const virtualName = `local_${Date.now()}_${file.name.replace(/[^A-Za-z0-9._-]/g, '_')}`;
  await dbInstance.registerFileBuffer(virtualName, bytes);

  if (lowerName.endsWith('.parquet')) {
    const tblName = sanitizeTableIdentifier(file.name);
    const qName = quoteIdent(tblName);
    await conn.query(`DROP VIEW IF EXISTS ${qName};`);
    await conn.query(`DROP TABLE IF EXISTS ${qName};`);
    await conn.query(
      `CREATE TABLE ${qName} AS SELECT * FROM read_parquet('${virtualName}');`,
    );

    const { table, ddl } = await describeDuckDbTable(conn, tblName);
    table.sourceFile = file.name;
    tables.push(table);
    ddlFragments.push(ddl);
  } else if (
    lowerName.endsWith('.duckdb') ||
    lowerName.endsWith('.db') ||
    lowerName.endsWith('.sqlite') ||
    lowerName.endsWith('.sqlite3')
  ) {
    const alias = `ext_${Date.now().toString(36)}`;
    const isSqlite = lowerName.endsWith('.sqlite') || lowerName.endsWith('.sqlite3');
    if (isSqlite) {
      await conn.query(`INSTALL sqlite; LOAD sqlite;`);
      await conn.query(`ATTACH '${virtualName}' AS ${alias} (TYPE SQLITE, READ_ONLY);`);
    } else {
      await conn.query(`ATTACH '${virtualName}' AS ${alias} (READ_ONLY);`);
    }

    const tblRows = await conn.query(
      `SELECT table_name FROM information_schema.tables WHERE table_catalog = '${alias}' AND table_schema = 'main' ORDER BY table_name;`,
    );
    const tableNames = tblRows
      .toArray()
      .map((r) => String((r as Record<string, unknown>).table_name || ''))
      .filter(Boolean);

    for (const tName of tableNames.slice(0, 40)) {
      const qSafe = quoteIdent(tName);
      await conn.query(`DROP TABLE IF EXISTS ${qSafe};`);
      await conn.query(`CREATE OR REPLACE VIEW ${qSafe} AS SELECT * FROM ${alias}.main.${qSafe};`);
      const { table, ddl } = await describeDuckDbTable(conn, tName);
      table.sourceFile = file.name;
      tables.push(table);
      ddlFragments.push(ddl);
    }

    if (tableNames.length === 0) {
      warnings.push('No tables were found in the main schema of the dropped database file.');
    }
  } else {
    throw new Error(
      'Unsupported file type. Drop .csv, .tsv, .xlsx, .parquet, .duckdb, .sqlite, .sql, or .json.',
    );
  }

  return {
    sourceName: file.name,
    sourceKind: 'file-upload',
    rawText: ddlFragments.join('\n\n'),
    tables,
    parseWarnings: warnings,
  };
}

/**
 * Inspects column name + actual value overlap across multiple tables loaded into DuckDB-Wasm
 * to suggest safe joins automatically when multiple CSV/Excel/Parquet files are loaded.
 */
export async function detectValueOverlapJoins(
  tables: ParsedTable[],
): Promise<{ suggestions: SuggestedOverlapJoin[]; inferredFks: Map<string, ForeignKeyRef[]> }> {
  const suggestions: SuggestedOverlapJoin[] = [];
  const inferredFks = new Map<string, ForeignKeyRef[]>();
  if (tables.length < 2) return { suggestions, inferredFks };

  const conn = await getDuckDbConnection();

  for (let i = 0; i < tables.length; i++) {
    for (let j = i + 1; j < tables.length; j++) {
      const a = tables[i];
      const b = tables[j];

      for (const colA of a.columns) {
        const colB = b.columns.find(
          (c) => c.name.toLowerCase() === colA.name.toLowerCase(),
        );
        if (!colB) continue;

        // Skip obvious non-join trap columns like updated_at, region, status
        if (/^(region|country|status|stat|dt_maj|updated_at|created_at|currency|ccy)$/i.test(colA.name)) {
          continue;
        }
        // Focus on ID/code/key columns or columns with high-value overlap
        const looksJoinable =
          /id$|_id$|^id_|code$|_cd$|key$|_key$|sku|email|account/i.test(colA.name);
        if (!looksJoinable) continue;

        try {
          const qA = quoteIdent(a.name);
          const qB = quoteIdent(b.name);
          const qcA = quoteIdent(colA.name);
          const qcB = quoteIdent(colB.name);

          const res = await conn.query(`
            WITH a_vals AS (SELECT DISTINCT CAST(${qcA} AS VARCHAR) AS v FROM ${qA} WHERE ${qcA} IS NOT NULL LIMIT 5000),
                 b_vals AS (SELECT DISTINCT CAST(${qcB} AS VARCHAR) AS v FROM ${qB} WHERE ${qcB} IS NOT NULL LIMIT 5000)
            SELECT
              (SELECT COUNT(*) FROM a_vals) AS cnt_a,
              (SELECT COUNT(*) FROM b_vals) AS cnt_b,
              (SELECT COUNT(*) FROM a_vals INNER JOIN b_vals USING (v)) AS matched;
          `);
          const row = res.toArray()[0] as Record<string, unknown> | undefined;
          const cntA = Number(row?.cnt_a || 0);
          const cntB = Number(row?.cnt_b || 0);
          const matched = Number(row?.matched || 0);
          const minCnt = Math.min(cntA, cntB);

          if (matched > 0 && minCnt > 0) {
            const ratio = matched / minCnt;
            if (ratio >= 0.4) {
              // Parent table is the one with fewer duplicate rows (higher uniqueness)
              const aRows = a.rowCountHint || cntA;
              const bRows = b.rowCountHint || cntB;
              const aUnique = cntA >= aRows * 0.9;
              const bUnique = cntB >= bRows * 0.9;

              if (aUnique || bUnique) {
                const parent = aUnique && (!bUnique || aRows <= bRows) ? a : b;
                const child = parent === a ? b : a;
                const parentCol = parent === a ? colA.name : colB.name;
                const childCol = child === a ? colA.name : colB.name;

                suggestions.push({
                  sourceTable: parent.name,
                  sourceColumn: parentCol,
                  targetTable: child.name,
                  targetColumn: childCol,
                  overlapRatio: Math.round(ratio * 100),
                  matchedValues: matched,
                });

                const existing = inferredFks.get(child.name) || [];
                existing.push({
                  column: childCol,
                  refTable: parent.name,
                  refColumn: parentCol,
                });
                inferredFks.set(child.name, existing);
              }
            }
          }
        } catch {
          // Ignore incompatible column casts
        }
      }
    }
  }

  return { suggestions, inferredFks };
}
