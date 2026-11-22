export type SqlDialect =
  | 'PostgreSQL'
  | 'MySQL'
  | 'SQL Server'
  | 'Oracle'
  | 'DuckDB'
  | 'Snowflake';

export type TableRole = 'master' | 'fact' | 'shadow' | 'reference';

export type ColumnRole =
  | 'pk'
  | 'fk'
  | 'money'
  | 'metric'
  | 'date'
  | 'text_date_warning'
  | 'enum'
  | 'category'
  | 'name'
  | 'text';

export type DashboardColumnKind = 'date' | 'dimension' | 'measure' | 'entity';

export type ColumnSemanticUnit =
  | 'currency'
  | 'percent'
  | 'date'
  | 'id'
  | 'category'
  | 'number'
  | 'text';

export type AnalysisMode = 'data-backed' | 'schema-only';

export interface ForeignKeyRef {
  column: string;
  refTable: string;
  refColumn: string;
}

export interface ParsedColumn {
  name: string;
  displayLabel?: string;
  rawType: string;
  nullable: boolean;
  isPrimaryKey: boolean;
  enumValues?: string[];
  comment?: string;
  sampleValues?: string[];
  distinctCount?: number;
  nullCount?: number;
  minValue?: string;
  maxValue?: string;
  inferredUnit?: ColumnSemanticUnit;
  isUniqueKey?: boolean;
  duplicateOf?: string;
}

export interface ParsedTable {
  name: string;
  schema?: string;
  columns: ParsedColumn[];
  primaryKeys: string[];
  foreignKeys: ForeignKeyRef[];
  rowCountHint?: number;
  reportTitle?: string;
  skippedTopRows?: number;
  strippedSummaryRows?: string[];
  ingestionNotes?: string[];
  sourceFile?: string;
  isVirtualView?: boolean;
}

export interface ParsedSchema {
  sourceName: string;
  sourceKind: 'demo' | 'ddl' | 'catalog-json' | 'file-upload';
  rawText: string;
  tables: ParsedTable[];
  parseWarnings: string[];
}

export interface UserNicknames {
  tables: Record<string, string[]>;
  columns: Record<string, string[]>; // key: `${TABLE}.${COLUMN}`
}

export interface AnalyzedColumn extends ParsedColumn {
  role: ColumnRole;
  decodedMeaning: string;
  nicknames: string[];
  isTextDateTrap: boolean;
}

export interface AnalyzedTable {
  name: string;
  schema?: string;
  role: TableRole;
  roleLabel: string;
  shadowOf?: string;
  decodedMeaning: string;
  nicknames: string[];
  columns: AnalyzedColumn[];
  primaryKeys: string[];
  foreignKeys: ForeignKeyRef[];
  rowCountHint?: number;
  reportTitle?: string;
  skippedTopRows?: number;
  strippedSummaryRows?: string[];
  ingestionNotes?: string[];
  sourceFile?: string;
  isVirtualView?: boolean;
}

export type JoinEdgeKind = 'declared' | 'inferred' | 'trap';

export interface SchemaJoinEdge {
  id: string;
  sourceTable: string;
  sourceColumn: string;
  targetTable: string;
  targetColumn: string;
  kind: JoinEdgeKind;
  cardinality: '1:N' | 'N:1' | 'M:N (FAN-OUT)';
  reason: string;
}

export interface SchemaTrapWarning {
  id: string;
  severity: 'high' | 'medium';
  kind: 'fan-out' | 'shadow-table' | 'text-date' | 'missing-fk';
  title: string;
  detail: string;
  tables: string[];
  columns?: string[];
}

export interface AnalyzedSchema {
  sourceName: string;
  sourceKind: ParsedSchema['sourceKind'];
  analysisMode: AnalysisMode;
  rawText: string;
  rawTokenEstimate: number;
  tables: AnalyzedTable[];
  edges: SchemaJoinEdge[];
  traps: SchemaTrapWarning[];
  parseWarnings: string[];
}

export type QuestionIntent = 'ranking' | 'trend' | 'comparison' | 'summary' | 'lookup';

export interface PlannedTableScore {
  tableName: string;
  score: number;
  reasons: string[];
  selected: boolean;
  addedViaGraphTraversal?: boolean;
  keptColumns: string[];
  prunedColumns: string[];
}

export interface QueryPlan {
  question: string;
  dialect: SqlDialect;
  intent: QuestionIntent;
  selectedTables: string[];
  tableScores: PlannedTableScore[];
  activeEdges: SchemaJoinEdge[];
  relevantTraps: SchemaTrapWarning[];
  avoidShadowTables: Array<{ shadow: string; useInstead: string }>;
  matchedEnums: Array<{ table: string; column: string; value: string }>;
  completenessNote?: string;
  rawTokens: number;
  briefTokens: number;
  savingsPct: number;
  starterSql: string;
  plannerSteps: string[];
}

export interface CompiledBrief {
  promptText: string;
  tokenEstimate: number;
  rawTokenEstimate: number;
  savingsPct: number;
}

export interface SqlValidationIssue {
  severity: 'error' | 'warning';
  code:
    | 'UNSAFE_WRITE'
    | 'SYNTAX_ERROR'
    | 'UNKNOWN_TABLE'
    | 'UNKNOWN_COLUMN'
    | 'FAN_OUT_JOIN'
    | 'SHADOW_TABLE'
    | 'TEXT_DATE_SORT';
  message: string;
}

export interface SqlValidationResult {
  valid: boolean;
  readOnlySafe: boolean;
  statementType: string;
  referencedTables: string[];
  referencedColumns: string[];
  issues: SqlValidationIssue[];
}

export interface DuckDbQueryResult {
  columns: string[];
  rows: Array<Record<string, unknown>>;
  rowCount: number;
  elapsedMs: number;
}

export type ByokProvider = 'openai' | 'anthropic' | 'gemini' | 'ollama';

export interface ByokConfig {
  provider: ByokProvider;
  apiKey: string;
  model: string;
  ollamaBaseUrl: string;
}

/* ---------- Tab 1: Auto-Dashboard, Profiling & Visual Chart Builder ---------- */

export interface ColumnProfile {
  name: string;
  displayLabel?: string;
  rawType: string;
  kind: DashboardColumnKind;
  inferredUnit?: ColumnSemanticUnit;
  duplicateOf?: string;
  approxUnique: number;
  nullPercentage: number;
  min?: string;
  max?: string;
  avg?: number;
  isTextDate: boolean;
}

export interface TableProfile {
  tableName: string;
  rowCount: number;
  columns: ColumnProfile[];
  healthScore: number;
  healthIssues: string[];
  primaryMeasure?: ColumnProfile;
  primaryDate?: ColumnProfile;
  primaryDimension?: ColumnProfile;
}

export type ChartKind = 'bar' | 'horizontal-bar' | 'line' | 'area' | 'pie' | 'scatter';
export type AggOp = 'SUM' | 'AVG' | 'MIN' | 'MAX' | 'COUNT';

export interface ChartPayload {
  id: string;
  title: string;
  subtitle: string;
  chartKind: ChartKind;
  xKey: string;
  yKey: string;
  yKeys?: string[];
  xLabel: string;
  yLabel: string;
  sql: string;
  result: DuckDbQueryResult;
  horizontal?: boolean;
  isCurrency?: boolean;
  isPercent?: boolean;
}

export interface AutoDashboardData {
  profile: TableProfile;
  kpis: {
    totalRows: number;
    totalRowsLabel?: string;
    primaryMetricLabel: string;
    primaryMetricSum: number | null;
    primaryMetricAvg: number | null;
    secondaryMetricLabel?: string;
    secondaryMetricValue?: number | null;
    secondaryMetricExpr?: string;
    activeEntitiesLabel?: string;
    activeEntitiesCount?: number;
    isCurrency: boolean;
    isPercent?: boolean;
    healthScore: number;
    healthNote: string;
  };
  trendChart: ChartPayload | null;
  categoryChart: ChartPayload | null;
  previewRows: DuckDbQueryResult;
}

export interface VisualBuilderConfig {
  tableName: string;
  chartKind: ChartKind;
  xColumn: string;
  yColumn: string;
  agg: AggOp;
  groupByColumn: string;
  title?: string;
  sortBy?: 'value-desc' | 'value-asc' | 'label-asc';
  limit?: number;
  filterColumn?: string;
  filterValue?: string;
}

export interface CrossTableCompareConfig {
  strategy: 'side-by-side' | 'joined';
  tableA: string;
  metricA: string;
  aggA: AggOp;
  labelA?: string;
  tableB: string;
  metricB: string;
  aggB: AggOp;
  labelB?: string;
  sharedCategoryCol?: string;
  joinKeyA?: string;
  joinKeyB?: string;
  xCol?: string;
  chartKind?: ChartKind;
  limit?: number;
  title?: string;
}

export interface DashboardCardItem {
  id: string;
  mode: 'single' | 'compare';
  config?: VisualBuilderConfig;
  compareConfig?: CrossTableCompareConfig;
  chart: ChartPayload;
  wide?: boolean;
}

export interface LocalTextToSqlBreakdown {
  intent: QuestionIntent;
  tables: string[];
  pinnedByUser: boolean;
  joins: string[];
  metrics: string[];
  dimensions: string[];
  filters: string[];
  timeGrain?: string;
  sortAndLimit?: string;
}

export interface LocalTextToSqlResult {
  sql: string;
  rawSql: string;
  dialect: SqlDialect;
  selectedTables: string[];
  confidence: 'high' | 'medium' | 'low';
  breakdown: LocalTextToSqlBreakdown;
  validation: SqlValidationResult;
  notes: string[];
}

export interface ExcelWorkbookInspect {
  file: File;
  sheetNames: string[];
}

export interface SuggestedOverlapJoin {
  sourceTable: string;
  sourceColumn: string;
  targetTable: string;
  targetColumn: string;
  overlapRatio: number;
  matchedValues: number;
}
