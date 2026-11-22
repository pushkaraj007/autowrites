import Fuse from 'fuse.js';
import { format as formatSql } from 'sql-formatter';
import { validateSqlAgainstSchema } from './sqlValidator.ts';
import type {
  AggOp,
  AnalyzedColumn,
  AnalyzedSchema,
  AnalyzedTable,
  LocalTextToSqlResult,
  QuestionIntent,
  SchemaJoinEdge,
  SqlDialect,
} from './types.ts';

interface IndexedColumn {
  tableName: string;
  table: AnalyzedTable;
  column: AnalyzedColumn;
  searchText: string;
  cleanName: string;
  label: string;
  isNumeric: boolean;
  isDate: boolean;
  isId: boolean;
  isPercent: boolean;
  isCurrency: boolean;
}

interface MetricSpec {
  tableName: string;
  column?: AnalyzedColumn;
  agg: AggOp | 'COUNT_DISTINCT';
  alias: string;
  label: string;
}

interface FilterSpec {
  tableName: string;
  column: AnalyzedColumn;
  sqlFragment: string;
  humanLabel: string;
}

type TimeGrain = 'year' | 'quarter' | 'month' | 'day';

const STOP_WORDS = new Set([
  'the', 'a', 'an', 'of', 'for', 'in', 'on', 'at', 'to', 'from', 'with', 'without',
  'by', 'per', 'each', 'across', 'and', 'or', 'is', 'are', 'was', 'were', 'be',
  'show', 'list', 'get', 'find', 'give', 'me', 'our', 'all', 'what', 'which', 'who',
  'how', 'many', 'much', 'display', 'return', 'select', 'query', 'sql', 'table',
  'tables', 'data', 'rows', 'records', 'top', 'bottom', 'first', 'last', 'highest',
  'lowest', 'largest', 'smallest', 'biggest', 'most', 'least', 'best', 'worst',
  'total', 'sum', 'average', 'avg', 'mean', 'minimum', 'min', 'maximum', 'max',
  'count', 'number', 'unique', 'distinct', 'where', 'having', 'order', 'sort',
  'sorted', 'grouped', 'group', 'split', 'compare', 'comparison', 'versus', 'vs',
  'over', 'under', 'above', 'below', 'greater', 'less', 'more', 'than', 'between',
  'after', 'before', 'since', 'only', 'excluding', 'except', 'not', 'trend', 'time',
  'monthly', 'yearly', 'annual', 'quarterly', 'daily', 'chart', 'graph', 'plot',
]);

function isNumericCol(col: AnalyzedColumn): boolean {
  return (
    col.role === 'money' ||
    col.role === 'metric' ||
    col.inferredUnit === 'currency' ||
    col.inferredUnit === 'percent' ||
    col.inferredUnit === 'number' ||
    /INT|DEC|NUM|DOUBLE|FLOAT|REAL|HUGEINT/i.test(col.rawType)
  );
}

function isDateCol(col: AnalyzedColumn): boolean {
  return (
    col.role === 'date' ||
    col.role === 'text_date_warning' ||
    col.isTextDateTrap ||
    col.inferredUnit === 'date' ||
    /DATE|TIME|TIMESTAMP/i.test(col.rawType)
  );
}

function isPercentCol(col: AnalyzedColumn): boolean {
  return (
    col.inferredUnit === 'percent' ||
    /(?:^|_)(pct|percent|percentage|bps|return|yield|margin|rate)(?:$|_)|%/i.test(col.name)
  );
}

function isCurrencyCol(col: AnalyzedColumn): boolean {
  if (isPercentCol(col)) return false;
  return (
    col.inferredUnit === 'currency' ||
    col.role === 'money' ||
    /aum|amt|amount|nav_val|price|cost|rev|revenue|fee|sales|spend|budget|usd|eur|gbp|balance/i.test(
      col.name,
    )
  );
}

function normalizePhrase(input: string): string {
  return input
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/[^a-z0-9%$.\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function toSqlAlias(raw: string): string {
  const clean = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!clean) return 'val';
  return /^[0-9]/.test(clean) ? `c_${clean}` : clean;
}

function escapeSqlLiteral(val: string): string {
  return val.replace(/'/g, "''");
}

function parseMagnitudeNumber(rawNum: string, suffix?: string): number | null {
  const cleaned = rawNum.replace(/[$,\s%]/g, '');
  const base = Number(cleaned);
  if (!Number.isFinite(base)) return null;
  const s = (suffix || '').toLowerCase();
  if (s === 'b' || s === 'bn' || s === 'billion') return base * 1_000_000_000;
  if (s === 'm' || s === 'mn' || s === 'million') return base * 1_000_000;
  if (s === 'k' || s === 'thousand') return base * 1_000;
  return base;
}

function mapFormatterLanguage(
  dialect: SqlDialect,
): 'postgresql' | 'mysql' | 'tsql' | 'plsql' | 'snowflake' | 'sql' {
  switch (dialect) {
    case 'PostgreSQL':
      return 'postgresql';
    case 'MySQL':
      return 'mysql';
    case 'SQL Server':
      return 'tsql';
    case 'Oracle':
      return 'plsql';
    case 'Snowflake':
      return 'snowflake';
    default:
      return 'sql';
  }
}

function safeFormatSql(sql: string, dialect: SqlDialect): string {
  try {
    return formatSql(sql, {
      language: mapFormatterLanguage(dialect),
      keywordCase: 'upper',
      tabWidth: 2,
      linesBetweenQueries: 2,
    });
  } catch {
    return sql;
  }
}

function buildTableAliases(tables: AnalyzedTable[]): Map<string, string> {
  const used = new Set<string>([
    'as', 'at', 'by', 'do', 'go', 'if', 'in', 'is', 'no', 'of', 'on', 'or', 'to', 'end', 'set',
  ]);
  const map = new Map<string, string>();
  tables.forEach((t, idx) => {
    const stem = t.name
      .toLowerCase()
      .split('_')
      .map((p) => p[0] || '')
      .join('')
      .slice(0, 3);
    let cand = stem && /^[a-z]/.test(stem) ? stem : `t${idx + 1}`;
    if (used.has(cand)) cand = `${cand}${idx + 1}`;
    if (used.has(cand)) cand = `t${idx + 1}`;
    used.add(cand);
    map.set(t.name, cand);
  });
  return map;
}

function buildColRef(aliasMap: Map<string, string>, tableName: string, colName: string, multiTable: boolean): string {
  if (!multiTable) return colName;
  const alias = aliasMap.get(tableName);
  return alias ? `${alias}.${colName}` : colName;
}

function buildDateBucketExpr(
  colRef: string,
  col: AnalyzedColumn,
  grain: TimeGrain,
  dialect: SqlDialect,
): string {
  const isText = col.isTextDateTrap || /CHAR|TEXT|STRING/i.test(col.rawType);
  const sample = col.minValue || col.sampleValues?.[0] || '';
  const isCompactYmd = /^\d{8}$/.test(sample.trim());

  if (isText) {
    const substrFn = dialect === 'SQL Server' ? 'SUBSTRING' : 'SUBSTR';
    if (grain === 'year') return `${substrFn}(${colRef}, 1, 4)`;
    if (grain === 'month') {
      if (isCompactYmd) {
        if (dialect === 'MySQL') return `CONCAT(SUBSTR(${colRef}, 1, 4), '-', SUBSTR(${colRef}, 5, 2))`;
        if (dialect === 'SQL Server') return `SUBSTRING(${colRef}, 1, 4) + '-' + SUBSTRING(${colRef}, 5, 2)`;
        return `SUBSTR(${colRef}, 1, 4) || '-' || SUBSTR(${colRef}, 5, 2)`;
      }
      return `${substrFn}(${colRef}, 1, 7)`;
    }
    if (grain === 'quarter') {
      const mStart = isCompactYmd ? 5 : 6;
      const qCalc = `CAST((CAST(${substrFn}(${colRef}, ${mStart}, 2) AS INT) + 2) / 3 AS VARCHAR)`;
      if (dialect === 'MySQL') return `CONCAT(SUBSTR(${colRef}, 1, 4), '-Q', CEIL(CAST(SUBSTR(${colRef}, ${mStart}, 2) AS UNSIGNED) / 3))`;
      if (dialect === 'SQL Server') return `SUBSTRING(${colRef}, 1, 4) + '-Q' + CAST((CAST(SUBSTRING(${colRef}, ${mStart}, 2) AS INT) + 2) / 3 AS VARCHAR(2))`;
      return `SUBSTR(${colRef}, 1, 4) || '-Q' || ${qCalc}`;
    }
    return isCompactYmd ? colRef : `${substrFn}(${colRef}, 1, 10)`;
  }

  // Native DATE / TIMESTAMP formatting per dialect
  if (dialect === 'DuckDB') {
    if (grain === 'year') return `STRFTIME(${colRef}, '%Y')`;
    if (grain === 'quarter') return `STRFTIME(${colRef}, '%Y') || '-Q' || CAST(EXTRACT(QUARTER FROM ${colRef}) AS VARCHAR)`;
    if (grain === 'day') return `STRFTIME(${colRef}, '%Y-%m-%d')`;
    return `STRFTIME(${colRef}, '%Y-%m')`;
  }
  if (dialect === 'MySQL') {
    if (grain === 'year') return `DATE_FORMAT(${colRef}, '%Y')`;
    if (grain === 'quarter') return `CONCAT(YEAR(${colRef}), '-Q', QUARTER(${colRef}))`;
    if (grain === 'day') return `DATE_FORMAT(${colRef}, '%Y-%m-%d')`;
    return `DATE_FORMAT(${colRef}, '%Y-%m')`;
  }
  if (dialect === 'SQL Server') {
    if (grain === 'year') return `FORMAT(${colRef}, 'yyyy')`;
    if (grain === 'quarter') return `CONCAT(YEAR(${colRef}), '-Q', DATEPART(QUARTER, ${colRef}))`;
    if (grain === 'day') return `FORMAT(${colRef}, 'yyyy-MM-dd')`;
    return `FORMAT(${colRef}, 'yyyy-MM')`;
  }
  // PostgreSQL, Oracle, Snowflake
  if (grain === 'year') return `TO_CHAR(${colRef}, 'YYYY')`;
  if (grain === 'quarter') return `TO_CHAR(${colRef}, 'YYYY-"Q"Q')`;
  if (grain === 'day') return `TO_CHAR(${colRef}, 'YYYY-MM-DD')`;
  return `TO_CHAR(${colRef}, 'YYYY-MM')`;
}

function buildYearFilterExpr(colRef: string, col: AnalyzedColumn, op: string, year: number): string {
  const isText = col.isTextDateTrap || /CHAR|TEXT|STRING/i.test(col.rawType);
  if (isText) {
    return `CAST(SUBSTR(${colRef}, 1, 4) AS INT) ${op} ${year}`;
  }
  return `EXTRACT(YEAR FROM ${colRef}) ${op} ${year}`;
}

function buildSafeAdjacency(schema: AnalyzedSchema): Map<string, Array<{ neighbor: string; edge: SchemaJoinEdge }>> {
  const adj = new Map<string, Array<{ neighbor: string; edge: SchemaJoinEdge }>>();
  for (const t of schema.tables) adj.set(t.name, []);
  for (const edge of schema.edges) {
    if (edge.kind === 'trap') continue;
    adj.get(edge.sourceTable)?.push({ neighbor: edge.targetTable, edge });
    adj.get(edge.targetTable)?.push({ neighbor: edge.sourceTable, edge });
  }
  return adj;
}

function findShortestSafePath(
  start: string,
  goal: string,
  adj: Map<string, Array<{ neighbor: string; edge: SchemaJoinEdge }>>,
  avoidShadowSet: Set<string>,
): SchemaJoinEdge[] | null {
  if (start === goal) return [];
  const queue: Array<{ node: string; path: SchemaJoinEdge[] }> = [{ node: start, path: [] }];
  const visited = new Set<string>([start]);

  while (queue.length > 0) {
    const cur = queue.shift()!;
    const neighbors = adj.get(cur.node) || [];
    for (const { neighbor, edge } of neighbors) {
      if (visited.has(neighbor)) continue;
      if (neighbor !== goal && avoidShadowSet.has(neighbor)) continue;
      const nextPath = [...cur.path, edge];
      if (neighbor === goal) return nextPath;
      visited.add(neighbor);
      queue.push({ node: neighbor, path: nextPath });
    }
  }
  return null;
}

function detectIntent(lower: string): QuestionIntent {
  if (/\b(trend|monthly|yearly|quarterly|daily|over time|history|timeline|growth|by month|by year|by quarter)\b/.test(lower)) {
    return 'trend';
  }
  if (/\b(top\s*\d+|bottom\s*\d+|biggest|largest|highest|lowest|cheapest|most expensive|best|worst|rank|ranking|leaders)\b/.test(lower)) {
    return 'ranking';
  }
  if (/\b(compare|comparison|versus|vs\.?|across|difference|between)\b/.test(lower)) {
    return 'comparison';
  }
  if (/\b(total|sum|average|avg|mean|count|how many|min|minimum|max|maximum|breakdown|distribution)\b/.test(lower)) {
    return 'summary';
  }
  return 'lookup';
}

function detectTimeGrain(lower: string): TimeGrain | undefined {
  if (/\b(by year|yearly|annual|annually|per year|each year)\b/.test(lower)) return 'year';
  if (/\b(by quarter|quarterly|per quarter|each quarter)\b/.test(lower)) return 'quarter';
  if (/\b(by day|daily|per day|each day)\b/.test(lower)) return 'day';
  if (/\b(by month|monthly|per month|each month|over time|trend|timeline)\b/.test(lower)) return 'month';
  return undefined;
}

function indexColumns(tables: AnalyzedTable[]): IndexedColumn[] {
  const items: IndexedColumn[] = [];
  for (const table of tables) {
    for (const column of table.columns) {
      const label = column.displayLabel || column.decodedMeaning || column.name.replace(/_/g, ' ');
      const cleanName = column.name.replace(/_/g, ' ').toLowerCase();
      const searchParts = [
        cleanName,
        column.name.toLowerCase(),
        label.toLowerCase(),
        column.decodedMeaning.toLowerCase(),
        ...column.nicknames.map((n) => n.toLowerCase()),
      ];
      items.push({
        tableName: table.name,
        table,
        column,
        searchText: searchParts.join(' '),
        cleanName,
        label,
        isNumeric: isNumericCol(column),
        isDate: isDateCol(column),
        isId: column.isPrimaryKey || column.role === 'pk' || column.role === 'fk' || column.inferredUnit === 'id',
        isPercent: isPercentCol(column),
        isCurrency: isCurrencyCol(column),
      });
    }
  }
  return items;
}

function matchBestColumn(
  phrase: string,
  candidates: IndexedColumn[],
  fuse: Fuse<IndexedColumn>,
  preferNonDuplicate = true,
): IndexedColumn | undefined {
  const norm = normalizePhrase(phrase);
  if (!norm || candidates.length === 0) return undefined;

  const pool = preferNonDuplicate
    ? candidates.filter((c) => !c.column.duplicateOf)
    : candidates;
  const effectivePool = pool.length > 0 ? pool : candidates;

  // 1. Exact / strong substring match first (zero false positives)
  const phraseWords = norm.split(/\s+/).filter((w) => w.length >= 2 && !STOP_WORDS.has(w));
  if (phraseWords.length === 0) return undefined;

  let bestExact: { item: IndexedColumn; score: number } | undefined;
  for (const item of effectivePool) {
    let score = 0;
    if (item.cleanName === norm || item.column.name.toLowerCase() === norm || item.label.toLowerCase() === norm) {
      score += 100;
    }
    for (const w of phraseWords) {
      const singular = w.endsWith('s') && w.length > 3 ? w.slice(0, -1) : w;
      if (item.cleanName.split(/\s+/).includes(w) || item.cleanName.split(/\s+/).includes(singular)) {
        score += 32;
      } else if (item.searchText.includes(w) || item.searchText.includes(singular)) {
        score += 16;
      }
    }
    if (score > 0 && (!bestExact || score > bestExact.score)) {
      bestExact = { item, score };
    }
  }
  if (bestExact && bestExact.score >= 30) return bestExact.item;

  // 2. Fuzzy search via Fuse.js (handles typos like "compny", "incepton", "curreny", "fees")
  const results = fuse.search(phraseWords.join(' '));
  const bestFuse = results.find(
    (r) =>
      effectivePool.some(
        (c) => c.tableName === r.item.tableName && c.column.name === r.item.column.name,
      ) && (r.score ?? 1) <= 0.42,
  );
  if (bestFuse) return bestFuse.item;

  // 3. Try individual meaningful tokens in Fuse (for phrases with extra modifiers)
  for (const w of phraseWords.filter((t) => t.length >= 4)) {
    const tokenRes = fuse.search(w);
    const match = tokenRes.find(
      (r) =>
        effectivePool.some(
          (c) => c.tableName === r.item.tableName && c.column.name === r.item.column.name,
        ) && (r.score ?? 1) <= 0.34,
    );
    if (match) return match.item;
  }

  return bestExact?.item;
}

/**
 * Resolves which tables participate in the query (either user-pinned checkboxes OR Fuse-scored auto-selection).
 */
function resolveTables(
  schema: AnalyzedSchema,
  question: string,
  intent: QuestionIntent,
  pinnedTables?: string[],
): {
  tables: AnalyzedTable[];
  joinEdges: SchemaJoinEdge[];
  pinnedByUser: boolean;
  notes: string[];
} {
  const notes: string[] = [];
  const tableByName = new Map(schema.tables.map((t) => [t.name, t]));
  const adj = buildSafeAdjacency(schema);
  const shadowSet = new Set(schema.tables.filter((t) => t.role === 'shadow').map((t) => t.name));

  // Case A: User explicitly pinned tables via Table Selector checkboxes
  if (pinnedTables && pinnedTables.length > 0) {
    const validPinned = pinnedTables
      .map((name) => tableByName.get(name))
      .filter((t): t is AnalyzedTable => Boolean(t));

    if (validPinned.length > 0) {
      const selectedSet = new Set(validPinned.map((t) => t.name));
      const joinEdges: SchemaJoinEdge[] = [];
      const edgeSeen = new Set<string>();

      // Connect pinned tables along shortest safe join paths
      for (let i = 1; i < validPinned.length; i++) {
        const path = findShortestSafePath(
          validPinned[0].name,
          validPinned[i].name,
          adj,
          new Set([...shadowSet].filter((s) => !selectedSet.has(s))),
        );
        if (path && path.length > 0) {
          for (const e of path) {
            if (!edgeSeen.has(e.id)) {
              edgeSeen.add(e.id);
              joinEdges.push(e);
            }
            selectedSet.add(e.sourceTable);
            selectedSet.add(e.targetTable);
          }
        }
      }

      const finalTables = Array.from(selectedSet)
        .map((n) => tableByName.get(n)!)
        .filter(Boolean);

      if (finalTables.length > validPinned.length) {
        const bridges = finalTables
          .filter((t) => !validPinned.some((p) => p.name === t.name))
          .map((t) => t.name);
        notes.push(`Added safe bridge table (${bridges.join(', ')}) to connect your selected tables.`);
      }

      return { tables: finalTables, joinEdges, pinnedByUser: true, notes };
    }
  }

  // Case B: Auto-select via Fuse.js + schema role heuristics
  if (schema.tables.length === 1) {
    return { tables: [schema.tables[0]], joinEdges: [], pinnedByUser: false, notes };
  }

  const lower = normalizePhrase(question);
  const tokens = lower.split(/\s+/).filter((w) => w.length >= 3 && !STOP_WORDS.has(w));

  const tableDocs = schema.tables.map((t) => ({
    table: t,
    nameText: `${t.name.replace(/_/g, ' ')} ${t.decodedMeaning} ${t.nicknames.join(' ')}`,
    colText: t.columns
      .map(
        (c) =>
          `${c.name.replace(/_/g, ' ')} ${c.displayLabel || ''} ${c.decodedMeaning} ${c.nicknames.join(' ')}`,
      )
      .join(' '),
    valText: t.columns
      .flatMap((c) => [...(c.enumValues || []), ...(c.sampleValues || [])])
      .join(' '),
  }));

  const tableFuse = new Fuse(tableDocs, {
    keys: [
      { name: 'nameText', weight: 0.45 },
      { name: 'colText', weight: 0.4 },
      { name: 'valText', weight: 0.15 },
    ],
    threshold: 0.42,
    includeScore: true,
    ignoreLocation: true,
  });

  const scoreMap = new Map<string, number>();
  for (const t of schema.tables) scoreMap.set(t.name, 0);

  // Token-level exact & fuzzy boosts
  for (const tok of tokens) {
    const singular = tok.endsWith('s') && tok.length > 3 ? tok.slice(0, -1) : tok;
    for (const doc of tableDocs) {
      const nLow = doc.nameText.toLowerCase();
      const cLow = doc.colText.toLowerCase();
      const vLow = doc.valText.toLowerCase();
      if (nLow.includes(tok) || nLow.includes(singular)) {
        scoreMap.set(doc.table.name, (scoreMap.get(doc.table.name) || 0) + 32);
      }
      if (cLow.includes(tok) || cLow.includes(singular)) {
        scoreMap.set(doc.table.name, (scoreMap.get(doc.table.name) || 0) + 22);
      }
      if (vLow.includes(tok)) {
        scoreMap.set(doc.table.name, (scoreMap.get(doc.table.name) || 0) + 18);
      }
    }

    const fuzzyHits = tableFuse.search(tok);
    for (const hit of fuzzyHits.slice(0, 3)) {
      const boost = Math.round((1 - (hit.score ?? 0.4)) * 22);
      scoreMap.set(hit.item.table.name, (scoreMap.get(hit.item.table.name) || 0) + boost);
    }
  }

  // Domain shortcuts + role penalties
  for (const t of schema.tables) {
    let s = scoreMap.get(t.name) || 0;
    if (t.role === 'shadow' && !lower.includes('history') && !lower.includes('archive') && !lower.includes(t.name.toLowerCase())) {
      s -= 65;
    }
    if (t.role === 'reference' && !lower.includes(t.name.toLowerCase()) && !lower.includes('audit') && !lower.includes('param')) {
      s -= 45;
    }
    if (/\b(subscription|redemption|transaction|gross|flow)\b/.test(lower) && /TXN/i.test(t.name)) {
      s += 35;
    }
    if (/\b(nav|net asset|valuation|share price)\b/.test(lower) && /NAV/i.test(t.name)) {
      s += 35;
    }
    scoreMap.set(t.name, s);
  }

  const ranked = [...schema.tables].sort(
    (a, b) => (scoreMap.get(b.name) || 0) - (scoreMap.get(a.name) || 0),
  );

  const selected: AnalyzedTable[] = [];
  const topScore = scoreMap.get(ranked[0].name) || 0;
  selected.push(ranked[0]);

  for (const cand of ranked.slice(1)) {
    const s = scoreMap.get(cand.name) || 0;
    if (s > 0 && s >= Math.max(18, topScore * 0.42) && selected.length < 3) {
      // Only auto-add a second table if it actually has a safe join path to the primary table
      const path = findShortestSafePath(selected[0].name, cand.name, adj, shadowSet);
      if (path && path.length <= 2) {
        selected.push(cand);
      }
    }
  }

  // Completeness Check: if query needs a numeric measure or trend date and selected tables lack one, pull connected Fact table
  const needsMeasure =
    intent === 'ranking' ||
    intent === 'trend' ||
    /\b(total|sum|avg|average|biggest|largest|highest|amount|revenue|aum|fee|nav|volume)\b/.test(lower);

  const hasMeasure = selected.some((t) =>
    t.columns.some((c) => isNumericCol(c) && !c.isPrimaryKey && c.role !== 'fk'),
  );

  if (needsMeasure && !hasMeasure) {
    const connectedFact = schema.tables.find(
      (t) =>
        t.role === 'fact' &&
        !selected.some((s) => s.name === t.name) &&
        findShortestSafePath(selected[0].name, t.name, adj, shadowSet) !== null,
    );
    if (connectedFact) {
      selected.push(connectedFact);
      notes.push(`Auto-joined ${connectedFact.name} to provide quantitative measures.`);
    }
  }

  // Collect safe join edges connecting all selected tables
  const selectedSet = new Set(selected.map((t) => t.name));
  const joinEdges: SchemaJoinEdge[] = [];
  const edgeSeen = new Set<string>();
  for (let i = 1; i < selected.length; i++) {
    const path = findShortestSafePath(selected[0].name, selected[i].name, adj, shadowSet);
    if (path) {
      for (const e of path) {
        if (!edgeSeen.has(e.id)) {
          edgeSeen.add(e.id);
          joinEdges.push(e);
        }
        selectedSet.add(e.sourceTable);
        selectedSet.add(e.targetTable);
      }
    }
  }

  const finalTables = Array.from(selectedSet)
    .map((n) => tableByName.get(n)!)
    .filter(Boolean);

  return { tables: finalTables, joinEdges, pinnedByUser: false, notes };
}

/**
 * Extracts explicit WHERE filters from grounded sample/enum values, numeric thresholds, and year ranges.
 */
function extractFilters(
  question: string,
  tables: AnalyzedTable[],
  indexedCols: IndexedColumn[],
  fuse: Fuse<IndexedColumn>,
  aliasMap: Map<string, string>,
  multiTable: boolean,
): FilterSpec[] {
  const filters: FilterSpec[] = [];
  const usedSignatures = new Set<string>();
  const lower = question.toLowerCase();

  const addFilter = (tableName: string, column: AnalyzedColumn, sqlFragment: string, humanLabel: string) => {
    const sig = `${tableName}.${column.name}::${sqlFragment}`;
    if (usedSignatures.has(sig)) return;
    usedSignatures.add(sig);
    filters.push({ tableName, column, sqlFragment, humanLabel });
  };

  // 1. Domain code shorthands (e.g., subscriptions -> TXN_CD = 'SUB')
  for (const t of tables) {
    const txnCol = t.columns.find((c) => c.name.toUpperCase() === 'TXN_CD');
    if (txnCol) {
      const ref = buildColRef(aliasMap, t.name, txnCol.name, multiTable);
      if (/\bsubscription/i.test(lower)) {
        addFilter(t.name, txnCol, `${ref} = 'SUB'`, `${txnCol.name} = 'SUB'`);
      } else if (/\bredemption/i.test(lower)) {
        addFilter(t.name, txnCol, `${ref} = 'RED'`, `${txnCol.name} = 'RED'`);
      } else if (/\bdividend/i.test(lower)) {
        addFilter(t.name, txnCol, `${ref} = 'DIV'`, `${txnCol.name} = 'DIV'`);
      }
    }
  }

  // 2. Grounded enum & sample categorical values (supports negation: "excluding OEIC", "not USD")
  for (const item of indexedCols) {
    if (item.isNumeric || item.isDate) continue;
    const candidates = Array.from(
      new Set([...(item.column.enumValues || []), ...(item.column.sampleValues || [])]),
    ).filter((v) => v && v.trim().length >= 2 && v.trim().length <= 48);

    // Sort longest first so "BlackRock Fund Managers" matches before "BlackRock"
    candidates.sort((a, b) => b.length - a.length);

    for (const rawVal of candidates) {
      const valClean = rawVal.trim();
      const valLower = valClean.toLowerCase();
      const valSpaces = valLower.replace(/_/g, ' ');
      // Match whole word or exact phrase (also first brand token if >=5 chars like "BlackRock", "Vanguard", "Amundi", "Schroders")
      const brandWord = valClean.split(/\s+/)[0];
      const escapedExact = valSpaces.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const exactRegex = new RegExp(`\\b${escapedExact}\\b`, 'i');
      const brandRegex =
        brandWord.length >= 5 && !STOP_WORDS.has(brandWord.toLowerCase())
          ? new RegExp(`\\b${brandWord.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i')
          : null;

      let matchedToken: string | null = null;
      let useLike = false;
      if (exactRegex.test(lower)) {
        matchedToken = valSpaces;
      } else if (
        brandRegex &&
        brandRegex.test(lower) &&
        (item.column.role === 'name' || item.column.role === 'category' || item.column.inferredUnit === 'category') &&
        candidates.filter((c) => c.toLowerCase().startsWith(brandWord.toLowerCase())).length === 1
      ) {
        matchedToken = brandWord.toLowerCase();
        useLike = brandWord.toLowerCase() !== valLower;
      }

      if (!matchedToken) continue;

      // Avoid matching a value if it's literally the same word as a column name in a "by X" clause
      const byColRegex = new RegExp(`\\b(?:by|per|each|across)\\s+${matchedToken}\\b`, 'i');
      if (byColRegex.test(lower)) continue;

      const negRegex = new RegExp(
        `\\b(?:not|excluding|exclude|except|without|non[-\\s])${matchedToken.length > 0 ? `\\s+${matchedToken.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}` : ''}\\b`,
        'i',
      );
      const isNegated = negRegex.test(lower);
      const ref = buildColRef(aliasMap, item.tableName, item.column.name, multiTable);

      if (useLike) {
        const op = isNegated ? 'NOT LIKE' : 'LIKE';
        addFilter(
          item.tableName,
          item.column,
          `${ref} ${op} '${escapeSqlLiteral(brandWord)}%'`,
          `${item.column.name} ${op} '${brandWord}%'`,
        );
      } else {
        const op = isNegated ? '<>' : '=';
        addFilter(
          item.tableName,
          item.column,
          `${ref} ${op} '${escapeSqlLiteral(valClean)}'`,
          `${item.column.name} ${op} '${valClean}'`,
        );
      }
      break; // One grounded match per column unless multiple explicit values
    }
  }

  // 3. Numeric range & comparison filters ("AUM over 5B", "fee < 0.1%", "target return between 3 and 7")
  const numericCols = indexedCols.filter((c) => c.isNumeric && !c.isId);
  const betweenRegex =
    /([a-z][a-z0-9_\s%]{1,32}?)\s+between\s+\$?([\d,.]+)\s*(b|bn|billion|m|mn|million|k|thousand|%)?\s+and\s+\$?([\d,.]+)\s*(b|bn|billion|m|mn|million|k|thousand|%)?/gi;
  let bm: RegExpExecArray | null;
  while ((bm = betweenRegex.exec(question)) !== null) {
    const lhs = bm[1].trim();
    const low = parseMagnitudeNumber(bm[2], bm[3]);
    const high = parseMagnitudeNumber(bm[4], bm[5]);
    if (low === null || high === null) continue;

    // Check if it's a year range (e.g., 2005 and 2015)
    if (low >= 1900 && low <= 2100 && high >= 1900 && high <= 2100) {
      const dtCol = indexedCols.find((c) => c.isDate);
      if (dtCol) {
        const ref = buildColRef(aliasMap, dtCol.tableName, dtCol.column.name, multiTable);
        addFilter(
          dtCol.tableName,
          dtCol.column,
          `${buildYearFilterExpr(ref, dtCol.column, '>=', low)} AND ${buildYearFilterExpr(ref, dtCol.column, '<=', high)}`,
          `${dtCol.column.name} between ${low} and ${high}`,
        );
        continue;
      }
    }

    const colMatch = matchBestColumn(lhs, numericCols, fuse) || numericCols[0];
    if (colMatch) {
      const ref = buildColRef(aliasMap, colMatch.tableName, colMatch.column.name, multiTable);
      addFilter(
        colMatch.tableName,
        colMatch.column,
        `${ref} BETWEEN ${low} AND ${high}`,
        `${colMatch.column.name} BETWEEN ${low} AND ${high}`,
      );
    }
  }

  const cmpRegex =
    /([a-z][a-z0-9_\s%]{1,36}?)\s+(>=|<=|>|<|greater than or equal to|at least|greater than|more than|over|above|exceeds|less than or equal to|at most|less than|fewer than|under|below)\s+\$?([\d,.]+)\s*(b|bn|billion|m|mn|million|k|thousand|%)?/gi;
  let cm: RegExpExecArray | null;
  while ((cm = cmpRegex.exec(question)) !== null) {
    const rawLhs = (cm[1].split(/\b(?:with|where|having|and|for|whose)\b/i).pop() || cm[1]).trim();
    const opPhrase = cm[2].toLowerCase().trim();
    const numVal = parseMagnitudeNumber(cm[3], cm[4]);
    if (numVal === null) continue;

    let sqlOp = '>';
    if (opPhrase === '>=' || opPhrase === 'greater than or equal to' || opPhrase === 'at least') sqlOp = '>=';
    else if (opPhrase === '<=' || opPhrase === 'less than or equal to' || opPhrase === 'at most') sqlOp = '<=';
    else if (opPhrase === '<' || opPhrase === 'less than' || opPhrase === 'fewer than' || opPhrase === 'under' || opPhrase === 'below') sqlOp = '<';

    const colMatch = matchBestColumn(rawLhs, numericCols, fuse) || numericCols[0];
    if (colMatch) {
      const ref = buildColRef(aliasMap, colMatch.tableName, colMatch.column.name, multiTable);
      addFilter(
        colMatch.tableName,
        colMatch.column,
        `${ref} ${sqlOp} ${numVal}`,
        `${colMatch.column.name} ${sqlOp} ${numVal.toLocaleString()}`,
      );
    }
  }

  // 4. Year filters ("after 2010", "before 2015", "since 2012", "in 2024")
  const dateCols = indexedCols.filter((c) => c.isDate);
  if (dateCols.length > 0) {
    const primaryDate =
      dateCols.find((c) => !/^dt_maj$|^updated_at$|^modified_at$/i.test(c.column.name)) || dateCols[0];
    const ref = buildColRef(aliasMap, primaryDate.tableName, primaryDate.column.name, multiTable);
    const yearRegex = /\b(after|since|from|before|until|in)\s+(19\d{2}|20\d{2})\b/gi;
    let ym: RegExpExecArray | null;
    while ((ym = yearRegex.exec(question)) !== null) {
      const kw = ym[1].toLowerCase();
      const yr = Number(ym[2]);
      const op =
        kw === 'after'
          ? '>'
          : kw === 'since' || kw === 'from'
            ? '>='
            : kw === 'before'
              ? '<'
              : kw === 'until'
                ? '<='
                : '=';
      addFilter(
        primaryDate.tableName,
        primaryDate.column,
        buildYearFilterExpr(ref, primaryDate.column, op, yr),
        `YEAR(${primaryDate.column.name}) ${op} ${yr}`,
      );
    }
  }

  return filters;
}

/**
 * Extracts one or more requested metrics (SUM, AVG, MIN, MAX, COUNT, COUNT DISTINCT) using Fuse.js grounding.
 */
function extractMetrics(
  question: string,
  indexedCols: IndexedColumn[],
  fuse: Fuse<IndexedColumn>,
  intent: QuestionIntent,
): MetricSpec[] {
  const numericCols = indexedCols.filter((c) => c.isNumeric && !c.isId && !c.column.duplicateOf);
  const allNumericCols =
    numericCols.length > 0 ? numericCols : indexedCols.filter((c) => c.isNumeric && !c.isId);
  const metrics: MetricSpec[] = [];
  const seenKey = new Set<string>();

  const pushMetric = (spec: MetricSpec) => {
    const key = `${spec.agg}::${spec.tableName}::${spec.column?.name || '*'}`;
    if (seenKey.has(key)) return;
    seenKey.add(key);
    metrics.push(spec);
  };

  // Explicit aggregation + target phrase patterns (supports multiple metrics in one query!)
  const aggPatterns: Array<{ regex: RegExp; agg: MetricSpec['agg'] }> = [
    { regex: /\b(?:count\s+distinct|unique|distinct\s+count(?:\s+of)?)\s+([a-z][a-z0-9_\s%]{1,28}?)(?=\s+(?:by|per|for|from|where|with|and|in|over|under|having|order|limit)\b|$|,)/gi, agg: 'COUNT_DISTINCT' },
    { regex: /(?<!\b(?:average|avg|mean|minimum|min|maximum|max)\s+)\b(?:total|sum(?:\s+of)?)\s+([a-z][a-z0-9_\s%]{1,28}?)(?=\s+(?:by|per|for|from|where|with|and|in|over|under|having|order|limit)\b|$|,)/gi, agg: 'SUM' },
    { regex: /\b(?:average|avg|mean)(?:\s+of)?\s+([a-z][a-z0-9_\s%]{1,28}?)(?=\s+(?:by|per|for|from|where|with|and|in|over|under|having|order|limit)\b|$|,)/gi, agg: 'AVG' },
    { regex: /\b(?:minimum|min|lowest|smallest)(?:\s+of)?\s+([a-z][a-z0-9_\s%]{1,28}?)(?=\s+(?:by|per|for|from|where|with|and|in|over|under|having|order|limit)\b|$|,)/gi, agg: 'MIN' },
    { regex: /\b(?:maximum|max|highest|largest|peak)(?:\s+of)?\s+([a-z][a-z0-9_\s%]{1,28}?)(?=\s+(?:by|per|for|from|where|with|and|in|over|under|having|order|limit)\b|$|,)/gi, agg: 'MAX' },
    { regex: /\b(?:count(?:\s+of)?|number\s+of|how\s+many)\s+([a-z][a-z0-9_\s%]{1,24}?)(?=\s+(?:by|per|for|from|where|with|and|in|over|under|having|order|limit)\b|$|,)/gi, agg: 'COUNT' },
  ];

  for (const { regex, agg } of aggPatterns) {
    let m: RegExpExecArray | null;
    while ((m = regex.exec(question)) !== null) {
      const targetPhrase = m[1].trim();
      if (agg === 'COUNT') {
        const colMatch = matchBestColumn(targetPhrase, indexedCols, fuse);
        if (colMatch && colMatch.isId) {
          pushMetric({
            tableName: colMatch.tableName,
            column: colMatch.column,
            agg: 'COUNT_DISTINCT',
            alias: `distinct_${toSqlAlias(colMatch.column.name)}`,
            label: `COUNT(DISTINCT ${colMatch.column.name})`,
          });
        } else {
          const primaryTable = indexedCols[0]?.tableName || '';
          pushMetric({
            tableName: primaryTable,
            agg: 'COUNT',
            alias: 'record_count',
            label: 'COUNT(*)',
          });
        }
        continue;
      }

      if (agg === 'COUNT_DISTINCT') {
        const colMatch = matchBestColumn(targetPhrase, indexedCols, fuse);
        if (colMatch) {
          pushMetric({
            tableName: colMatch.tableName,
            column: colMatch.column,
            agg: 'COUNT_DISTINCT',
            alias: `unique_${toSqlAlias(colMatch.column.name)}`,
            label: `COUNT(DISTINCT ${colMatch.column.name})`,
          });
        }
        continue;
      }

      const colMatch = matchBestColumn(targetPhrase, allNumericCols, fuse);
      if (colMatch) {
        const prefix = agg.toLowerCase();
        pushMetric({
          tableName: colMatch.tableName,
          column: colMatch.column,
          agg,
          alias: `${prefix}_${toSqlAlias(colMatch.column.name)}`,
          label: `${agg}(${colMatch.column.name})`,
        });
      }
    }
  }

  // Fallback: if no explicit agg phrase matched, match numeric column mentions directly in the question
  if (metrics.length === 0 && allNumericCols.length > 0) {
    const lower = question.toLowerCase();
    const wantsCountOnly = /\b(count|how many|number of|frequency)\b/.test(lower);
    if (wantsCountOnly) {
      pushMetric({
        tableName: indexedCols[0]?.tableName || '',
        agg: 'COUNT',
        alias: 'record_count',
        label: 'COUNT(*)',
      });
    } else {
      const matched = matchBestColumn(question, allNumericCols, fuse);
      const chosen =
        matched ||
        allNumericCols.find((c) => c.isCurrency) ||
        allNumericCols.find((c) => !c.isPercent) ||
        allNumericCols[0];

      if (chosen) {
        let inferredAgg: AggOp = chosen.isPercent ? 'AVG' : 'SUM';
        if (/\b(avg|average|mean)\b/.test(lower)) inferredAgg = 'AVG';
        else if (/\b(min|minimum|lowest|cheapest)\b/.test(lower) && intent !== 'ranking') inferredAgg = 'MIN';
        else if (/\b(max|maximum|highest|peak)\b/.test(lower) && intent !== 'ranking') inferredAgg = 'MAX';

        pushMetric({
          tableName: chosen.tableName,
          column: chosen.column,
          agg: inferredAgg,
          alias: `${inferredAgg.toLowerCase()}_${toSqlAlias(chosen.column.name)}`,
          label: `${inferredAgg}(${chosen.column.name})`,
        });
      }
    }
  }

  if (metrics.length === 0 && indexedCols.length > 0) {
    pushMetric({
      tableName: indexedCols[0].tableName,
      agg: 'COUNT',
      alias: 'record_count',
      label: 'COUNT(*)',
    });
  }

  return metrics;
}

/**
 * Extracts GROUP BY dimension columns from "by X", "per X", "for each X", "across X", or entity rankings ("top 5 funds").
 */
function extractDimensions(
  question: string,
  tables: AnalyzedTable[],
  indexedCols: IndexedColumn[],
  fuse: Fuse<IndexedColumn>,
  intent: QuestionIntent,
  hasTimeBucket: boolean,
): IndexedColumn[] {
  const dims: IndexedColumn[] = [];
  const seen = new Set<string>();
  const nonMetricCols = indexedCols.filter((c) => !c.isNumeric || c.isId);

  const addDim = (item: IndexedColumn | undefined) => {
    if (!item) return;
    const key = `${item.tableName}.${item.column.name}`;
    if (seen.has(key)) return;
    seen.add(key);
    dims.push(item);
  };

  // 1. Explicit "by X (and Y)" / "per X" / "across X" / "grouped by X" / "for each X"
  const groupRegex =
    /\b(?:grouped\s+by|group\s+by|split\s+by|broken\s+down\s+by|by|per|for\s+each|across)\s+([a-z][a-z0-9_\s]{1,42}?)(?=\s+(?:where|with|having|for|over|under|above|below|greater|less|in\s+\d{4}|after|before|since|order|sort|limit|top|bottom)\b|$|,|\?)/gi;

  let gm: RegExpExecArray | null;
  while ((gm = groupRegex.exec(question)) !== null) {
    const rawClause = gm[1].trim();
    // Skip time-grain words already handled by date bucket
    if (/^(?:year|month|quarter|day|date|time|total|sum|avg|average|count|aum|amount|revenue|fee|nav|value)/i.test(rawClause)) {
      continue;
    }

    const subPhrases = rawClause.split(/\s+and\s+/i).map((s) => s.trim()).filter(Boolean);
    for (const phrase of subPhrases) {
      if (/^(?:year|month|quarter|day|time)$/i.test(phrase)) continue;
      // Avoid matching a pure metric phrase like "by total AUM" when user writes "top 5 funds by total AUM"
      const norm = normalizePhrase(phrase);
      if (/\b(total|sum|avg|average|min|max|count)\b/.test(norm)) continue;

      const dimMatch = matchBestColumn(phrase, nonMetricCols, fuse);
      if (dimMatch) {
        addDim(dimMatch);
      } else {
        // Check if phrase names a master table (e.g., "by fund", "by investor", "by company")
        const matchedMaster = tables.find((t) => {
          const hay = `${t.name.replace(/_/g, ' ')} ${t.decodedMeaning} ${t.nicknames.join(' ')}`.toLowerCase();
          return phrase.split(/\s+/).some((w) => {
            const s = w.endsWith('s') && w.length > 3 ? w.slice(0, -1) : w;
            return s.length >= 3 && hay.includes(s);
          });
        });
        if (matchedMaster) {
          const nameCol = indexedCols.find(
            (c) =>
              c.tableName === matchedMaster.name &&
              (c.column.role === 'name' || /name$|_nm$|title$/i.test(c.column.name)),
          );
          if (nameCol) addDim(nameCol);
        }
      }
    }
  }

  // 2. Entity ranking pattern ("top 5 funds", "biggest clients", "largest companies")
  if (dims.length === 0 && !hasTimeBucket) {
    const entityMatch = question.match(
      /\b(?:top\s+\d+|bottom\s+\d+|biggest|largest|highest|lowest|best|worst|cheapest|most\s+expensive)\s+([a-z][a-z0-9_\s]{2,26}?)(?=\s+(?:by|with|where|for|in|from|having|that)\b|$|\?)/i,
    );
    if (entityMatch) {
      const entityPhrase = entityMatch[1].trim();
      const colMatch = matchBestColumn(entityPhrase, nonMetricCols, fuse);
      if (colMatch) {
        addDim(colMatch);
      } else {
        const nameCol = indexedCols.find(
          (c) => c.column.role === 'name' || /name$|_nm$|title$/i.test(c.column.name),
        );
        if (nameCol) addDim(nameCol);
      }
    }
  }

  // 3. If ranking/comparison/summary with multiple tables and still no dim, pick master table's descriptive name column
  if (dims.length === 0 && !hasTimeBucket && (intent === 'ranking' || intent === 'comparison' || tables.length > 1)) {
    const masterName = indexedCols.find(
      (c) =>
        (c.table.role === 'master' || tables.length === 1) &&
        (c.column.role === 'name' || /name$|_nm$|title$/i.test(c.column.name)),
    );
    if (masterName) addDim(masterName);
  }

  return dims;
}

/**
 * Checks if multiple user-pinned tables have no join path between them yet share comparable columns
 * (e.g., comparing Q1_Sales.csv and Q2_Sales.csv via UNION ALL).
 */
function buildCrossDocumentUnionQuery(
  tables: AnalyzedTable[],
  question: string,
  dialect: SqlDialect,
  schema: AnalyzedSchema,
  notes: string[],
): LocalTextToSqlResult | null {
  if (tables.length < 2) return null;

  const first = tables[0];
  const sharedNumeric = first.columns.filter(
    (c) =>
      isNumericCol(c) &&
      !c.isPrimaryKey &&
      !c.duplicateOf &&
      tables.slice(1).every((other) => other.columns.some((oc) => oc.name.toUpperCase() === c.name.toUpperCase())),
  );
  const sharedDims = first.columns.filter(
    (c) =>
      !isNumericCol(c) &&
      !c.isPrimaryKey &&
      tables.slice(1).every((other) => other.columns.some((oc) => oc.name.toUpperCase() === c.name.toUpperCase())),
  );

  if (sharedNumeric.length === 0 && sharedDims.length === 0) return null;

  const lower = question.toLowerCase();
  const metricCol =
    sharedNumeric.find((c) => lower.includes(c.name.replace(/_/g, ' ').toLowerCase())) ||
    sharedNumeric.find((c) => isCurrencyCol(c)) ||
    sharedNumeric[0];
  const dimCol =
    sharedDims.find((c) => lower.includes(c.name.replace(/_/g, ' ').toLowerCase())) ||
    sharedDims.find((c) => c.role === 'category' || c.role === 'name') ||
    sharedDims[0];

  const agg: AggOp = /\b(avg|average|mean)\b/.test(lower)
    ? 'AVG'
    : /\b(count|how many)\b/.test(lower)
      ? 'COUNT'
      : metricCol && isPercentCol(metricCol)
        ? 'AVG'
        : 'SUM';

  const parts = tables.map((t) => {
    const metricExpr =
      agg === 'COUNT' || !metricCol
        ? 'COUNT(*) AS record_count'
        : `ROUND(${agg}(${metricCol.name}), 2) AS ${agg.toLowerCase()}_${toSqlAlias(metricCol.name)}`;
    if (dimCol) {
      return `SELECT '${escapeSqlLiteral(t.name)}' AS source_table, ${dimCol.name}, ${metricExpr} FROM ${t.name} GROUP BY ${dimCol.name}`;
    }
    return `SELECT '${escapeSqlLiteral(t.name)}' AS source_table, COUNT(*) AS row_count${metricCol ? `, ${metricExpr}` : ''} FROM ${t.name}`;
  });

  const rawSql = `${parts.join('\nUNION ALL\n')}\nORDER BY 1 ASC${dimCol ? ', 3 DESC' : ''};`;
  const formattedSql = safeFormatSql(rawSql, dialect);
  const validation = validateSqlAgainstSchema(formattedSql, schema, dialect);

  notes.push('Selected tables share no foreign key; generated a labeled UNION ALL cross-document comparison.');

  return {
    sql: formattedSql,
    rawSql,
    dialect,
    selectedTables: tables.map((t) => t.name),
    confidence: 'high',
    breakdown: {
      intent: 'comparison',
      tables: tables.map((t) => t.name),
      pinnedByUser: true,
      joins: ['UNION ALL (Cross-document comparison)'],
      metrics: [metricCol ? `${agg}(${metricCol.name})` : 'COUNT(*)'],
      dimensions: dimCol ? ['source_table', dimCol.name] : ['source_table'],
      filters: [],
      sortAndLimit: 'Ordered by source_table',
    },
    validation,
    notes,
  };
}

/**
 * Generates high-accuracy, dialect-formatted, AST-validated SQL 100% locally in the browser (Zero LLM).
 * Powered by Fuse.js (fuzzy schema grounding), sql-formatter (pretty dialect SQL), and node-sql-parser (AST validation).
 */
export function generateLocalTextToSql(
  schema: AnalyzedSchema,
  question: string,
  dialect: SqlDialect,
  pinnedTables?: string[],
): LocalTextToSqlResult {
  const trimmedQ = question.trim();
  const lower = trimmedQ.toLowerCase();
  const intent = detectIntent(lower);
  const { tables, joinEdges, pinnedByUser, notes } = resolveTables(
    schema,
    trimmedQ,
    intent,
    pinnedTables,
  );

  if (tables.length === 0) {
    const emptySql = '-- Load a schema or dataset to generate SQL.';
    return {
      sql: emptySql,
      rawSql: emptySql,
      dialect,
      selectedTables: [],
      confidence: 'low',
      breakdown: {
        intent,
        tables: [],
        pinnedByUser,
        joins: [],
        metrics: [],
        dimensions: [],
        filters: [],
      },
      validation: validateSqlAgainstSchema('', schema, dialect),
      notes: ['No tables available in the loaded workspace.'],
    };
  }

  // If user explicitly selected 2+ unrelated documents/tables with no join path, offer UNION ALL comparison
  if (pinnedByUser && tables.length >= 2 && joinEdges.length === 0) {
    const unionRes = buildCrossDocumentUnionQuery(tables, trimmedQ, dialect, schema, [...notes]);
    if (unionRes) return unionRes;
  }

  const multiTable = tables.length > 1 && joinEdges.length > 0;
  const activeTables = multiTable ? tables : [tables[0]];
  const aliasMap = buildTableAliases(activeTables);

  const indexedCols = indexColumns(activeTables);
  const fuse = new Fuse(indexedCols, {
    keys: [
      { name: 'cleanName', weight: 0.45 },
      { name: 'label', weight: 0.35 },
      { name: 'searchText', weight: 0.2 },
    ],
    threshold: 0.42,
    includeScore: true,
    ignoreLocation: true,
  });

  // Extract clauses
  const timeGrain = detectTimeGrain(lower);
  const dateCols = indexedCols.filter((c) => c.isDate);
  const primaryDateCol =
    dateCols.find((c) => !/^dt_maj$|^updated_at$|^modified_at$/i.test(c.column.name)) || dateCols[0];
  const useTimeBucket = Boolean(timeGrain && primaryDateCol);

  const filters = extractFilters(trimmedQ, activeTables, indexedCols, fuse, aliasMap, multiTable);

  // Extract Top N limit & sort direction
  const limitMatch = lower.match(/\b(?:top|bottom|first|last|limit)\s+(\d{1,3})\b/);
  const explicitLimit = limitMatch ? Math.max(1, Math.min(200, Number(limitMatch[1]))) : undefined;
  const isAscending = /\b(bottom|lowest|smallest|cheapest|worst|least|ascending|asc)\b/.test(lower);

  // Check if user wants a plain row lookup ("show all funds where ...", "list records ...")
  const wantsRawLookup =
    intent === 'lookup' &&
    !useTimeBucket &&
    !/\b(total|sum|avg|average|mean|min|max|count|how many|by\s+[a-z]|per\s+[a-z]|grouped)\b/.test(lower);

  // Build FROM + JOIN clause
  const baseTable = activeTables[0];
  const fromClause = multiTable
    ? `${baseTable.name} ${aliasMap.get(baseTable.name)}`
    : baseTable.name;

  const joinedSet = new Set<string>([baseTable.name]);
  const joinLines: string[] = [];
  const joinLabels: string[] = [];

  if (multiTable) {
    let progress = true;
    while (progress) {
      progress = false;
      for (const edge of joinEdges) {
        const srcIn = joinedSet.has(edge.sourceTable);
        const tgtIn = joinedSet.has(edge.targetTable);
        if (srcIn && !tgtIn) {
          const sA = aliasMap.get(edge.sourceTable);
          const tA = aliasMap.get(edge.targetTable);
          joinLines.push(
            `JOIN ${edge.targetTable} ${tA} ON ${sA}.${edge.sourceColumn} = ${tA}.${edge.targetColumn}`,
          );
          joinLabels.push(`${edge.sourceTable}.${edge.sourceColumn} = ${edge.targetTable}.${edge.targetColumn}`);
          joinedSet.add(edge.targetTable);
          progress = true;
        } else if (tgtIn && !srcIn) {
          const sA = aliasMap.get(edge.sourceTable);
          const tA = aliasMap.get(edge.targetTable);
          joinLines.push(
            `JOIN ${edge.sourceTable} ${sA} ON ${tA}.${edge.targetColumn} = ${sA}.${edge.sourceColumn}`,
          );
          joinLabels.push(`${edge.targetTable}.${edge.targetColumn} = ${edge.sourceTable}.${edge.sourceColumn}`);
          joinedSet.add(edge.sourceTable);
          progress = true;
        }
      }
    }
  }

  const whereClause =
    filters.length > 0 ? `WHERE ${filters.map((f) => f.sqlFragment).join(' AND ')}` : '';

  const applyLimit = (selectBody: string, limitNum: number): string => {
    if (dialect === 'SQL Server') {
      return selectBody.replace(/^SELECT\s+/i, `SELECT TOP ${limitNum} `);
    }
    if (dialect === 'Oracle') {
      return `${selectBody}\nFETCH FIRST ${limitNum} ROWS ONLY`;
    }
    return `${selectBody}\nLIMIT ${limitNum}`;
  };

  // CASE 1: Raw Row Lookup (e.g., "Show funds where base currency is USD and AUM over 5B")
  if (wantsRawLookup) {
    const visibleCols = indexedCols
      .filter((c) => !c.column.duplicateOf)
      .slice(0, 8);
    const selectList = visibleCols
      .map((c) => buildColRef(aliasMap, c.tableName, c.column.name, multiTable))
      .join(', ');

    const primaryNumeric = visibleCols.find((c) => c.isNumeric && !c.isId);
    const orderClause = primaryNumeric
      ? `ORDER BY ${buildColRef(aliasMap, primaryNumeric.tableName, primaryNumeric.column.name, multiTable)} ${isAscending ? 'ASC' : 'DESC'}`
      : '';
    const limitNum = explicitLimit || 25;

    const rawSelect = [
      `SELECT ${selectList}`,
      `FROM ${fromClause}`,
      ...joinLines,
      whereClause,
      orderClause,
    ]
      .filter(Boolean)
      .join('\n');

    const rawSql = `${applyLimit(rawSelect, limitNum)};`;
    const formattedSql = safeFormatSql(rawSql, dialect);
    const validation = validateSqlAgainstSchema(formattedSql, schema, dialect);

    return {
      sql: formattedSql,
      rawSql,
      dialect,
      selectedTables: activeTables.map((t) => t.name),
      confidence: filters.length > 0 ? 'high' : 'medium',
      breakdown: {
        intent,
        tables: activeTables.map((t) => t.name),
        pinnedByUser,
        joins: joinLabels,
        metrics: ['Row detail lookup'],
        dimensions: visibleCols.slice(0, 4).map((c) => c.column.name),
        filters: filters.map((f) => f.humanLabel),
        sortAndLimit: `${primaryNumeric ? `${primaryNumeric.column.name} ${isAscending ? 'ASC' : 'DESC'}, ` : ''}LIMIT ${limitNum}`,
      },
      validation,
      notes,
    };
  }

  // CASE 2: Analytical Aggregation / Ranking / Trend / Comparison Query
  const metrics = extractMetrics(trimmedQ, indexedCols, fuse, intent);
  const dimensions = extractDimensions(trimmedQ, activeTables, indexedCols, fuse, intent, useTimeBucket);

  const selectItems: string[] = [];
  const groupByItems: string[] = [];
  const dimLabels: string[] = [];

  if (useTimeBucket && primaryDateCol && timeGrain) {
    const dtRef = buildColRef(aliasMap, primaryDateCol.tableName, primaryDateCol.column.name, multiTable);
    const bucketExpr = buildDateBucketExpr(dtRef, primaryDateCol.column, timeGrain, dialect);
    const bucketAlias = timeGrain === 'year' ? 'year' : timeGrain === 'quarter' ? 'quarter' : timeGrain === 'day' ? 'day' : 'month';
    selectItems.push(`${bucketExpr} AS ${bucketAlias}`);
    groupByItems.push(bucketExpr);
    dimLabels.push(`${primaryDateCol.column.name} (${timeGrain})`);
  }

  for (const dim of dimensions) {
    const dRef = buildColRef(aliasMap, dim.tableName, dim.column.name, multiTable);
    selectItems.push(dRef);
    groupByItems.push(dRef);
    dimLabels.push(dim.column.name);
  }

  for (const m of metrics) {
    if (m.agg === 'COUNT') {
      selectItems.push(`COUNT(*) AS ${m.alias}`);
    } else if (m.agg === 'COUNT_DISTINCT' && m.column) {
      const cRef = buildColRef(aliasMap, m.tableName, m.column.name, multiTable);
      selectItems.push(`COUNT(DISTINCT ${cRef}) AS ${m.alias}`);
    } else if (m.column) {
      const cRef = buildColRef(aliasMap, m.tableName, m.column.name, multiTable);
      selectItems.push(`ROUND(${m.agg}(${cRef}), 2) AS ${m.alias}`);
    }
  }

  const groupClause = groupByItems.length > 0 ? `GROUP BY ${groupByItems.join(', ')}` : '';

  let orderClause = '';
  let sortSummary = '';
  if (useTimeBucket && dimensions.length === 0) {
    orderClause = `ORDER BY ${groupByItems[0]} ASC`;
    sortSummary = `${timeGrain} ASC`;
  } else if (groupByItems.length > 0 && metrics.length > 0) {
    const primaryMetricAlias = metrics[0].alias;
    orderClause = `ORDER BY ${primaryMetricAlias} ${isAscending ? 'ASC' : 'DESC'}`;
    sortSummary = `${primaryMetricAlias} ${isAscending ? 'ASC' : 'DESC'}`;
  }

  const limitNum =
    explicitLimit ?? (intent === 'ranking' ? 10 : groupByItems.length > 0 ? 50 : undefined);
  if (limitNum) {
    sortSummary = sortSummary ? `${sortSummary} · LIMIT ${limitNum}` : `LIMIT ${limitNum}`;
  }

  const rawSelect = [
    `SELECT ${selectItems.join(', ')}`,
    `FROM ${fromClause}`,
    ...joinLines,
    whereClause,
    groupClause,
    orderClause,
  ]
    .filter(Boolean)
    .join('\n');

  const rawSql = `${limitNum ? applyLimit(rawSelect, limitNum) : rawSelect};`;
  const formattedSql = safeFormatSql(rawSql, dialect);
  const validation = validateSqlAgainstSchema(formattedSql, schema, dialect);

  const confidence: LocalTextToSqlResult['confidence'] =
    validation.valid && (dimensions.length > 0 || useTimeBucket || filters.length > 0)
      ? 'high'
      : validation.valid
        ? 'medium'
        : 'low';

  return {
    sql: formattedSql,
    rawSql,
    dialect,
    selectedTables: activeTables.map((t) => t.name),
    confidence,
    breakdown: {
      intent,
      tables: activeTables.map((t) => t.name),
      pinnedByUser,
      joins: joinLabels,
      metrics: metrics.map((m) => m.label),
      dimensions: dimLabels,
      filters: filters.map((f) => f.humanLabel),
      timeGrain: useTimeBucket ? timeGrain : undefined,
      sortAndLimit: sortSummary || undefined,
    },
    validation,
    notes,
  };
}

/**
 * Generates contextual, domain-accurate sample questions tailored to whatever tables & columns the user uploaded.
 */
export function suggestQuestionsForSchema(schema: AnalyzedSchema): Array<{ label: string; question: string }> {
  const activeTables = schema.tables.filter((t) => t.role !== 'shadow' && t.role !== 'reference');
  const pool = activeTables.length > 0 ? activeTables : schema.tables;
  if (pool.length === 0) return [];

  const primaryTable =
    pool.find((t) => t.columns.some((c) => isCurrencyCol(c))) ||
    pool.find((t) => t.columns.some((c) => isNumericCol(c) && !c.isPrimaryKey)) ||
    pool[0];

  const measures = primaryTable.columns.filter((c) => isNumericCol(c) && !c.isPrimaryKey && !c.duplicateOf);
  const primaryMeasure = measures.find((c) => isCurrencyCol(c)) || measures[0];
  const secondaryMeasure = measures.find((c) => c !== primaryMeasure);
  const dims = primaryTable.columns.filter(
    (c) => (c.role === 'category' || c.role === 'enum' || c.inferredUnit === 'category') && !c.isPrimaryKey,
  );
  const nameCol = primaryTable.columns.find((c) => c.role === 'name');
  const dateCol = primaryTable.columns.find((c) => isDateCol(c) && !/^dt_maj$/i.test(c.name));

  const mLabel = (c?: AnalyzedColumn) =>
    c ? (c.displayLabel || c.name.replace(/_/g, ' ')).toLowerCase() : 'records';

  const suggestions: Array<{ label: string; question: string }> = [];

  if (primaryMeasure && dims[0]) {
    const dimText = mLabel(dims[0]);
    const measText = mLabel(primaryMeasure);
    suggestions.push({
      label: `Total ${measText} by ${dimText}`,
      question: `Total ${measText} by ${dimText}`,
    });
  }

  if (primaryMeasure && nameCol) {
    const measText = mLabel(primaryMeasure);
    const entityText = mLabel(nameCol).replace(/\s+name$/, 's');
    suggestions.push({
      label: `Top 5 ${entityText}`,
      question: `Top 5 ${entityText} by total ${measText}`,
    });
  }

  if (secondaryMeasure && (dims[1] || dims[0])) {
    const d = dims[1] || dims[0];
    const aggWord = isPercentCol(secondaryMeasure) ? 'Average' : 'Total';
    suggestions.push({
      label: `${aggWord} ${mLabel(secondaryMeasure)} by ${mLabel(d)}`,
      question: `${aggWord} ${mLabel(secondaryMeasure)} by ${mLabel(d)}`,
    });
  }

  if (primaryMeasure && dateCol) {
    suggestions.push({
      label: `${mLabel(primaryMeasure)} by year`,
      question: `Total ${mLabel(primaryMeasure)} by year`,
    });
  }

  // Add a grounded filter example if sample/enum values exist
  const filterDim = dims.find((d) => (d.enumValues?.length || d.sampleValues?.length || 0) >= 2);
  const sampleVal = filterDim?.enumValues?.[0] || filterDim?.sampleValues?.[0];
  if (primaryMeasure && filterDim && sampleVal && sampleVal.length <= 20) {
    suggestions.push({
      label: `Only ${sampleVal}`,
      question: `Top 5 ${nameCol ? mLabel(nameCol) : 'records'} by total ${mLabel(primaryMeasure)} for ${sampleVal}`,
    });
  }

  return suggestions.slice(0, 4);
}
