import { executeDuckDbSql, quoteIdent } from './duckdbSandbox.ts';
import type {
  AggOp,
  AnalyzedSchema,
  AnalyzedTable,
  AutoDashboardData,
  ChartKind,
  ChartPayload,
  ColumnProfile,
  CrossTableCompareConfig,
  DashboardColumnKind,
  DuckDbQueryResult,
  SchemaJoinEdge,
  TableProfile,
  VisualBuilderConfig,
} from './types.ts';

function isNumericSqlType(rawType: string): boolean {
  return /INT|BIGINT|SMALLINT|TINYINT|DEC|NUM|DOUBLE|FLOAT|REAL|HUGEINT/i.test(rawType);
}

function isNativeDateSqlType(rawType: string): boolean {
  return /DATE|TIME|TIMESTAMP/i.test(rawType);
}

function looksLikeTextDateCol(name: string, minVal?: string, maxVal?: string): boolean {
  const dateName = /^dt_|_dt$|_date$|^date_|_at$|onbrd|val_dt/i.test(name);
  const yyyymmdd =
    typeof minVal === 'string' &&
    /^\d{8}$/.test(minVal.trim()) &&
    typeof maxVal === 'string' &&
    /^\d{8}$/.test(maxVal.trim());
  const isoStr =
    typeof minVal === 'string' && /^\d{4}-\d{2}-\d{2}/.test(minVal.trim());
  return dateName || yyyymmdd || isoStr;
}

function looksLikePercentCol(name: string, unit?: ColumnProfile['inferredUnit']): boolean {
  if (unit === 'percent') return true;
  if (unit === 'currency') return false;
  return /(?:^|_)(pct|percent|percentage|bps|return|yield|margin|rate)(?:$|_)|%/i.test(name);
}

function looksLikeCurrencyCol(name: string, unit?: ColumnProfile['inferredUnit']): boolean {
  if (unit === 'currency') return true;
  if (unit === 'percent') return false;
  if (looksLikePercentCol(name)) return false;
  return /aum|amt|amount|nav_val|nav_per|price|cost|rev|revenue|fee|sales|spend|budget|salary|balance|gross|net|profit|usd|eur|gbp|val$/i.test(
    name,
  );
}

function formatReadableLabel(colName: string): string {
  const dict: Record<string, string> = {
    AMT_GRS: 'Gross Amount',
    AMT_NET: 'Net Amount',
    FEE_AMT: 'Fee Amount',
    NAV_VAL: 'Net Asset Value',
    NAV_PER_SHR: 'NAV per Share',
    SHARES_OUT: 'Shares Outstanding',
    DT_TXN: 'Transaction Month',
    DT_VAL: 'Valuation Month',
    DT_ONBRD: 'Onboarding Date',
    DT_MAJ: 'Updated Date',
    TXN_CD: 'Transaction Type',
    FND_NM: 'Fund',
    FND_STRAT: 'Fund Strategy',
    FND_CCY: 'Currency',
    INV_NM: 'Investor',
    INV_TYP: 'Investor Type',
    KYC_STAT: 'KYC Status',
    REGION: 'Region',
    MGMT_FEE_BPS: 'Mgmt Fee (bps)',
  };
  const upper = colName.toUpperCase();
  if (dict[upper]) return dict[upper];
  return colName
    .replace(/_/g, ' ')
    .toLowerCase()
    .replace(/\b\w/g, (m) => m.toUpperCase());
}

function classifyDashboardColumn(
  name: string,
  rawType: string,
  approxUnique: number,
  rowCount: number,
  isPk: boolean,
  minVal?: string,
  maxVal?: string,
): { kind: DashboardColumnKind; isTextDate: boolean } {
  const upper = name.toUpperCase();

  // 1. Date / Time
  if (isNativeDateSqlType(rawType)) {
    return { kind: 'date', isTextDate: false };
  }
  if (!isNumericSqlType(rawType) && looksLikeTextDateCol(name, minVal, maxVal)) {
    return { kind: 'date', isTextDate: true };
  }

  // 2. Entity / ID
  if (
    isPk ||
    /^id$|_id$|^uuid$|^guid$|_key$/i.test(upper) ||
    (rowCount > 25 && approxUnique >= rowCount * 0.92 && !isNumericSqlType(rawType))
  ) {
    return { kind: 'entity', isTextDate: false };
  }

  // 3. Measure / Metric (numeric non-IDs)
  if (isNumericSqlType(rawType)) {
    return { kind: 'measure', isTextDate: false };
  }

  // 4. Dimension / Category (2–25 unique values)
  if (approxUnique >= 2 && approxUnique <= 25) {
    return { kind: 'dimension', isTextDate: false };
  }

  return { kind: 'entity', isTextDate: false };
}

/**
 * Profiles a DuckDB table via SUMMARIZE + COUNT(*) and classifies every column.
 */
export async function profileTableInDuckDb(
  tableName: string,
  analyzedTable?: AnalyzedTable,
): Promise<TableProfile> {
  const qTable = quoteIdent(tableName);
  const countRes = await executeDuckDbSql(`SELECT COUNT(*) AS cnt FROM ${qTable};`, 1);
  const rowCount = Number(countRes.rows[0]?.cnt || 0);

  const summaryRes = await executeDuckDbSql(`SUMMARIZE SELECT * FROM ${qTable};`, 200);
  const pkSet = new Set((analyzedTable?.primaryKeys || []).map((k) => k.toUpperCase()));

  const analyzedColMap = new Map(
    (analyzedTable?.columns || []).map((c) => [c.name.toUpperCase(), c]),
  );

  const columns: ColumnProfile[] = summaryRes.rows.map((r) => {
    const colName = String(r.column_name || '');
    const rawType = String(r.column_type || 'VARCHAR').toUpperCase();
    const approxUnique = Number(r.approx_unique || 0);
    const nullPctRaw = r.null_percentage;
    const nullPercentage =
      typeof nullPctRaw === 'number'
        ? nullPctRaw
        : Number(String(nullPctRaw || '0').replace('%', '')) || 0;
    const min = r.min !== null && r.min !== undefined ? String(r.min) : undefined;
    const max = r.max !== null && r.max !== undefined ? String(r.max) : undefined;
    const avgNum = r.avg !== null && r.avg !== undefined && !Number.isNaN(Number(r.avg))
      ? Number(r.avg)
      : undefined;

    const meta = analyzedColMap.get(colName.toUpperCase());
    const { kind, isTextDate } = classifyDashboardColumn(
      colName,
      rawType,
      approxUnique,
      rowCount,
      pkSet.has(colName.toUpperCase()),
      min,
      max,
    );

    return {
      name: colName,
      displayLabel: meta?.displayLabel,
      rawType,
      kind,
      inferredUnit: meta?.inferredUnit,
      duplicateOf: meta?.duplicateOf,
      approxUnique,
      nullPercentage: Math.round(nullPercentage * 10) / 10,
      min,
      max,
      avg: avgNum,
      isTextDate,
    };
  });

  // Compute Data Health Score deterministically
  let healthScore = 100;
  const healthIssues: string[] = [];

  const textDateCols = columns.filter((c) => c.isTextDate);
  if (textDateCols.length > 0) {
    const penalty = Math.min(18, textDateCols.length * 6);
    healthScore -= penalty;
    healthIssues.push(
      `${textDateCols.length} text-stored date column${textDateCols.length === 1 ? '' : 's'} (${textDateCols.map((c) => c.name).slice(0, 2).join(', ')})`,
    );
  }

  const highNullCols = columns.filter((c) => c.nullPercentage >= 15);
  if (highNullCols.length > 0) {
    const penalty = Math.min(30, highNullCols.length * 10);
    healthScore -= penalty;
    healthIssues.push(
      `${highNullCols.length} column${highNullCols.length === 1 ? '' : 's'} with ≥15% nulls`,
    );
  }

  const moderateNullCols = columns.filter((c) => c.nullPercentage > 0 && c.nullPercentage < 15);
  if (moderateNullCols.length > 0) {
    healthScore -= Math.min(10, moderateNullCols.length * 2);
  }

  if (rowCount === 0) {
    healthScore = 0;
    healthIssues.push('Table contains 0 rows');
  }

  healthScore = Math.max(0, Math.min(100, Math.round(healthScore)));

  // Pick primary measure (skip duplicate columns, prefer currency over percent/small rates)
  const nonDupMeasures = columns.filter((c) => c.kind === 'measure' && !c.duplicateOf);
  const measures = nonDupMeasures.length > 0 ? nonDupMeasures : columns.filter((c) => c.kind === 'measure');
  const primaryMeasure =
    measures.find((c) => looksLikeCurrencyCol(c.name, c.inferredUnit)) ||
    measures.find((c) => !looksLikePercentCol(c.name, c.inferredUnit)) ||
    measures[0];

  const dates = columns.filter((c) => c.kind === 'date');
  const primaryDate =
    dates.find((c) => !/^dt_maj$|^updated_at$|^modified_at$/i.test(c.name)) || dates[0];

  const dimensions = columns.filter((c) => c.kind === 'dimension' && c.approxUnique >= 2);
  // Prefer rich categorical dimensions (like COMPANY_NAME, FUND_TYPE, REGION) or descriptive entity names on compact tables
  const compactNameCol =
    rowCount <= 25
      ? columns.find(
          (c) =>
            (c.kind === 'entity' || c.kind === 'dimension') &&
            /name$|_nm$|title$|label$/i.test(c.name) &&
            c.approxUnique >= 2,
        )
      : undefined;
  const primaryDimension =
    dimensions.find((c) => !/^kyc_stat$|^status$/i.test(c.name) && c.approxUnique >= 3) ||
    dimensions.find((c) => !/^kyc_stat$|^status$/i.test(c.name)) ||
    compactNameCol ||
    dimensions[0];

  return {
    tableName,
    rowCount,
    columns,
    healthScore,
    healthIssues,
    primaryMeasure,
    primaryDate,
    primaryDimension,
  };
}

function buildDateBucketSql(colExpr: string, col: ColumnProfile, rowCount = 100): string {
  // For compact datasets spanning 4+ years (e.g. fund inception dates 2000–2016), bucket by Year for readable trends
  const minYear = col.min ? Number(col.min.slice(0, 4)) : NaN;
  const maxYear = col.max ? Number(col.max.slice(0, 4)) : NaN;
  const spanYears =
    Number.isFinite(minYear) && Number.isFinite(maxYear) ? maxYear - minYear : 0;
  const useYearBucket = rowCount <= 30 && spanYears >= 4;

  if (col.isTextDate) {
    if (useYearBucket) return `SUBSTR(CAST(${colExpr} AS VARCHAR), 1, 4)`;
    if (col.min && /^\d{8}$/.test(col.min.trim())) {
      return `SUBSTR(CAST(${colExpr} AS VARCHAR), 1, 4) || '-' || SUBSTR(CAST(${colExpr} AS VARCHAR), 5, 2)`;
    }
    return `SUBSTR(CAST(${colExpr} AS VARCHAR), 1, 7)`;
  }
  return useYearBucket
    ? `STRFTIME(CAST(${colExpr} AS TIMESTAMP), '%Y')`
    : `STRFTIME(CAST(${colExpr} AS TIMESTAMP), '%Y-%m')`;
}

/**
 * Picks the best default table to showcase in Tab 1 (prefers primary Event/Fact table with metrics).
 */
export function pickDefaultDashboardTable(schema: AnalyzedSchema): string {
  const factWithMoney = schema.tables.find(
    (t) => t.role === 'fact' && t.columns.some((c) => c.role === 'money'),
  );
  if (factWithMoney) return factWithMoney.name;
  const anyFact = schema.tables.find((t) => t.role === 'fact');
  if (anyFact) return anyFact.name;
  const nonNoise = schema.tables.find((t) => t.role !== 'reference' && t.role !== 'shadow');
  return (nonNoise || schema.tables[0])?.name || '';
}

/**
 * Computes the Zero-Click Auto-Dashboard for the selected table:
 * 4 KPI cards, Auto Time-Series Trend Chart, Auto Category Breakdown Chart, and preview rows.
 */
export async function computeAutoDashboard(
  schema: AnalyzedSchema,
  tableName: string,
): Promise<AutoDashboardData> {
  const analyzedTable = schema.tables.find((t) => t.name === tableName);
  const profile = await profileTableInDuckDb(tableName, analyzedTable);
  const qTable = quoteIdent(tableName);

  // 1. Primary Metric Sum & Average
  let primaryMetricSum: number | null = null;
  let primaryMetricAvg: number | null = null;
  let primaryMetricLabel = 'Total Rows';
  let isCurrency = false;
  let isPercent = false;

  if (profile.primaryMeasure) {
    const pm = profile.primaryMeasure;
    const qCol = quoteIdent(pm.name);
    primaryMetricLabel = pm.displayLabel || formatReadableLabel(pm.name);
    isCurrency = looksLikeCurrencyCol(pm.name, pm.inferredUnit);
    isPercent = looksLikePercentCol(pm.name, pm.inferredUnit);
    const aggRes = await executeDuckDbSql(
      `SELECT ROUND(SUM(CAST(${qCol} AS DOUBLE)), 2) AS total_val, ROUND(AVG(CAST(${qCol} AS DOUBLE)), 2) AS avg_val FROM ${qTable} WHERE ${qCol} IS NOT NULL;`,
      1,
    );
    primaryMetricSum =
      aggRes.rows[0]?.total_val !== null && aggRes.rows[0]?.total_val !== undefined
        ? Number(aggRes.rows[0].total_val)
        : null;
    primaryMetricAvg =
      aggRes.rows[0]?.avg_val !== null && aggRes.rows[0]?.avg_val !== undefined
        ? Number(aggRes.rows[0].avg_val)
        : null;
  }

  // 2. Auto Time-Series Trend Chart (if date + measure exist)
  let trendChart: ChartPayload | null = null;
  if (profile.primaryDate && profile.primaryMeasure) {
    const dt = profile.primaryDate;
    const pm = profile.primaryMeasure;
    const bucketExpr = buildDateBucketSql(quoteIdent(dt.name), dt, profile.rowCount);
    const qMeasure = quoteIdent(pm.name);
    const aggFn = isPercent ? 'AVG' : 'SUM';
    const sql = `SELECT ${bucketExpr} AS period,\n       ROUND(${aggFn}(CAST(${qMeasure} AS DOUBLE)), 2) AS value\nFROM ${qTable}\nWHERE ${quoteIdent(dt.name)} IS NOT NULL\nGROUP BY 1\nORDER BY 1 ASC\nLIMIT 60;`;
    try {
      const result = await executeDuckDbSql(sql, 60);
      if (result.rows.length >= 2) {
        trendChart = {
          id: `auto-trend-${tableName}`,
          title: `${pm.displayLabel || formatReadableLabel(pm.name)} over time`,
          subtitle: `${aggFn === 'AVG' ? 'Average' : 'Sum'} grouped by ${dt.displayLabel || dt.name}${dt.isTextDate ? ' (parsed from text date)' : ''}`,
          chartKind: 'area',
          xKey: 'period',
          yKey: 'value',
          xLabel: dt.displayLabel || formatReadableLabel(dt.name),
          yLabel: pm.displayLabel || formatReadableLabel(pm.name),
          sql,
          result,
          isCurrency,
          isPercent,
        };
      }
    } catch {
      trendChart = null;
    }
  }

  // 3. Auto Category Breakdown Chart (Top 10 categories by primary measure, or connected Master name if FK!)
  let categoryChart: ChartPayload | null = null;
  const measureCol = profile.primaryMeasure;

  // Check if this table has a safe 1:N join to a Master table with a descriptive name (e.g., FND_MST.FND_NM)
  const linkedMasterEdge = schema.edges.find(
    (e) =>
      e.kind !== 'trap' &&
      e.targetTable === tableName &&
      schema.tables.some(
        (t) => t.name === e.sourceTable && t.role === 'master' && t.columns.some((c) => c.role === 'name'),
      ),
  );

  if (measureCol && profile.primaryDimension) {
    const dim = profile.primaryDimension;
    const qDim = quoteIdent(dim.name);
    const qMeasure = quoteIdent(measureCol.name);
    const sql = `SELECT CAST(${qDim} AS VARCHAR) AS category,\n       ROUND(SUM(CAST(${qMeasure} AS DOUBLE)), 2) AS value\nFROM ${qTable}\nWHERE ${qDim} IS NOT NULL\nGROUP BY 1\nORDER BY 2 DESC\nLIMIT 10;`;
    try {
      const result = await executeDuckDbSql(sql, 10);
      if (result.rows.length > 0) {
        categoryChart = {
          id: `auto-cat-${tableName}`,
          title: `${formatReadableLabel(measureCol.name)} by ${formatReadableLabel(dim.name)}`,
          subtitle: `Top ${result.rows.length} categories in ${tableName}`,
          chartKind: 'bar',
          xKey: 'category',
          yKey: 'value',
          xLabel: formatReadableLabel(dim.name),
          yLabel: formatReadableLabel(measureCol.name),
          sql,
          result,
          horizontal: true,
          isCurrency,
        };
      }
    } catch {
      categoryChart = null;
    }
  } else if (measureCol && linkedMasterEdge) {
    const masterTbl = schema.tables.find((t) => t.name === linkedMasterEdge.sourceTable);
    const nameCol = masterTbl?.columns.find((c) => c.role === 'name');
    if (masterTbl && nameCol) {
      const qMeasure = quoteIdent(measureCol.name);
      const sql = `SELECT m.${quoteIdent(nameCol.name)} AS category,\n       ROUND(SUM(CAST(f.${qMeasure} AS DOUBLE)), 2) AS value\nFROM ${qTable} f\nJOIN ${quoteIdent(masterTbl.name)} m ON f.${quoteIdent(linkedMasterEdge.targetColumn)} = m.${quoteIdent(linkedMasterEdge.sourceColumn)}\nGROUP BY 1\nORDER BY 2 DESC\nLIMIT 10;`;
      try {
        const result = await executeDuckDbSql(sql, 10);
        if (result.rows.length > 0) {
          categoryChart = {
            id: `auto-cat-join-${tableName}`,
            title: `${formatReadableLabel(measureCol.name)} by ${formatReadableLabel(nameCol.name)}`,
            subtitle: `Joined ${tableName} → ${masterTbl.name} on ${linkedMasterEdge.targetColumn}`,
            chartKind: 'bar',
            xKey: 'category',
            yKey: 'value',
            xLabel: formatReadableLabel(nameCol.name),
            yLabel: formatReadableLabel(measureCol.name),
            sql,
            result,
            horizontal: true,
            isCurrency,
          };
        }
      } catch {
        categoryChart = null;
      }
    }
  } else if (profile.primaryDimension) {
    const dim = profile.primaryDimension;
    const qDim = quoteIdent(dim.name);
    const sql = `SELECT CAST(${qDim} AS VARCHAR) AS category,\n       COUNT(*) AS value\nFROM ${qTable}\nWHERE ${qDim} IS NOT NULL\nGROUP BY 1\nORDER BY 2 DESC\nLIMIT 10;`;
    try {
      const result = await executeDuckDbSql(sql, 10);
      if (result.rows.length > 0) {
        categoryChart = {
          id: `auto-count-${tableName}`,
          title: `Records by ${formatReadableLabel(dim.name)}`,
          subtitle: `Top ${result.rows.length} categories by row count`,
          chartKind: 'bar',
          xKey: 'category',
          yKey: 'value',
          xLabel: formatReadableLabel(dim.name),
          yLabel: 'Row Count',
          sql,
          result,
          horizontal: true,
          isCurrency: false,
        };
      }
    } catch {
      categoryChart = null;
    }
  }

  const previewRows = await executeDuckDbSql(`SELECT * FROM ${qTable} LIMIT 50;`, 50);

  return {
    profile,
    kpis: {
      totalRows: profile.rowCount,
      primaryMetricLabel,
      primaryMetricSum,
      primaryMetricAvg,
      isCurrency,
      isPercent,
      healthScore: profile.healthScore,
      healthNote:
        profile.healthIssues.length > 0
          ? profile.healthIssues.join(' · ')
          : 'Native types and low null rate across columns',
    },
    trendChart,
    categoryChart,
    previewRows,
  };
}

/**
 * Generates 2 complementary starter VisualBuilderConfigs for any loaded table
 * so the Multi-Chart Dashboard opens with multiple meaningful visuals immediately.
 */
export function buildStarterVisualConfigs(
  profile: TableProfile,
  tableName: string,
): VisualBuilderConfig[] {
  const cols = profile.columns;
  const nonDupMeasures = cols.filter((c) => c.kind === 'measure' && !c.duplicateOf);
  const measures = nonDupMeasures.length > 0 ? nonDupMeasures : cols.filter((c) => c.kind === 'measure');
  const primaryMeasure = profile.primaryMeasure || measures[0];
  const secondaryMeasure = measures.find((c) => c.name !== primaryMeasure?.name);

  const dims = cols.filter((c) => c.kind === 'dimension' && c.approxUnique >= 2);
  const nameCol = cols.find(
    (c) =>
      (c.kind === 'entity' || c.kind === 'dimension') &&
      /name$|_nm$|title$|label$/i.test(c.name) &&
      c.approxUnique >= 2,
  );
  const dateCol = profile.primaryDate && profile.primaryDate.approxUnique >= 2 ? profile.primaryDate : undefined;

  const primaryAgg: AggOp = !primaryMeasure
    ? 'COUNT'
    : primaryMeasure.inferredUnit === 'percent'
      ? 'AVG'
      : 'SUM';

  const configs: VisualBuilderConfig[] = [];

  // Visual 1: Primary breakdown (Horizontal Bar of entities/categories OR Area trend over time)
  if (profile.rowCount <= 25 && nameCol && primaryMeasure) {
    configs.push({
      tableName,
      chartKind: 'horizontal-bar',
      xColumn: nameCol.name,
      yColumn: primaryMeasure.name,
      agg: primaryAgg,
      groupByColumn: '',
      sortBy: 'value-desc',
      limit: 12,
    });
  } else if (dateCol && primaryMeasure) {
    configs.push({
      tableName,
      chartKind: 'area',
      xColumn: dateCol.name,
      yColumn: primaryMeasure.name,
      agg: primaryAgg,
      groupByColumn: '',
      sortBy: 'label-asc',
      limit: 40,
    });
  } else if ((dims[0] || nameCol) && primaryMeasure) {
    configs.push({
      tableName,
      chartKind: 'horizontal-bar',
      xColumn: (dims[0] || nameCol)!.name,
      yColumn: primaryMeasure.name,
      agg: primaryAgg,
      groupByColumn: '',
      sortBy: 'value-desc',
      limit: 12,
    });
  } else if (cols[0]) {
    configs.push({
      tableName,
      chartKind: 'bar',
      xColumn: (dims[0] || cols[0]).name,
      yColumn: primaryMeasure?.name || '',
      agg: primaryMeasure ? primaryAgg : 'COUNT',
      groupByColumn: '',
      sortBy: 'value-desc',
      limit: 12,
    });
  }

  // Visual 2: Complementary share / category / secondary metric visual
  const usedX = configs[0]?.xColumn;
  const donutDim =
    dims.find((d) => d.name !== usedX && d.approxUnique >= 2 && d.approxUnique <= 8) ||
    dims.find((d) => d.name !== usedX);

  if (donutDim && primaryMeasure) {
    configs.push({
      tableName,
      chartKind: donutDim.approxUnique <= 7 ? 'pie' : 'bar',
      xColumn: donutDim.name,
      yColumn: primaryMeasure.name,
      agg: primaryAgg,
      groupByColumn: '',
      sortBy: 'value-desc',
      limit: 8,
    });
  } else if (secondaryMeasure && (nameCol || dims[0])) {
    const secAgg: AggOp = secondaryMeasure.inferredUnit === 'percent' ? 'AVG' : 'SUM';
    configs.push({
      tableName,
      chartKind: 'bar',
      xColumn: (dims[0] || nameCol)!.name,
      yColumn: secondaryMeasure.name,
      agg: secAgg,
      groupByColumn: '',
      sortBy: 'value-desc',
      limit: 10,
    });
  } else if (dateCol && usedX !== dateCol.name && primaryMeasure) {
    configs.push({
      tableName,
      chartKind: 'line',
      xColumn: dateCol.name,
      yColumn: primaryMeasure.name,
      agg: primaryAgg,
      groupByColumn: '',
      sortBy: 'label-asc',
      limit: 30,
    });
  }

  return configs;
}

/**
 * Interactive Visual Builder: builds and runs DuckDB SQL from explicit axis, visual type,
 * aggregation (SUM/AVG/MIN/MAX/COUNT), optional filter, sort order, and limit (<15ms).
 */
export async function runVisualBuilderQuery(
  config: VisualBuilderConfig,
  profile: TableProfile,
): Promise<ChartPayload> {
  const qTable = quoteIdent(config.tableName);
  const xCol = profile.columns.find((c) => c.name === config.xColumn) || profile.columns[0];
  const yCol = profile.columns.find((c) => c.name === config.yColumn);
  const groupCol =
    config.groupByColumn && config.chartKind !== 'pie' && config.chartKind !== 'scatter'
      ? profile.columns.find((c) => c.name === config.groupByColumn)
      : undefined;

  if (!xCol) {
    throw new Error('Select an X-axis column to build a chart.');
  }

  const isCurrency = yCol ? looksLikeCurrencyCol(yCol.name, yCol.inferredUnit) : false;
  const isPercent = yCol ? looksLikePercentCol(yCol.name, yCol.inferredUnit) : false;
  const xLabel = xCol.displayLabel || formatReadableLabel(xCol.name);
  const yColLabel = yCol ? yCol.displayLabel || formatReadableLabel(yCol.name) : '';

  const filterParts: string[] = [];
  if (config.filterColumn && config.filterValue && config.filterValue.trim()) {
    const escaped = config.filterValue.trim().replace(/'/g, "''");
    filterParts.push(`CAST(${quoteIdent(config.filterColumn)} AS VARCHAR) = '${escaped}'`);
  }
  const filterNote =
    config.filterColumn && config.filterValue
      ? ` · ${config.filterColumn} = ${config.filterValue}`
      : '';

  const limitNum =
    config.limit && config.limit > 0
      ? config.limit
      : config.chartKind === 'pie'
        ? 8
        : 40;

  // Scatter plot uses raw unaggregated numeric pairs
  if (config.chartKind === 'scatter' && yCol) {
    const whereParts = [
      `${quoteIdent(xCol.name)} IS NOT NULL`,
      `${quoteIdent(yCol.name)} IS NOT NULL`,
      ...filterParts,
    ];
    const sql = `SELECT CAST(${quoteIdent(xCol.name)} AS DOUBLE) AS x_val,\n       CAST(${quoteIdent(yCol.name)} AS DOUBLE) AS y_val\nFROM ${qTable}\nWHERE ${whereParts.join('\n  AND ')}\nLIMIT 200;`;
    const result = await executeDuckDbSql(sql, 200);
    return {
      id: `builder-scatter-${Date.now()}`,
      title: config.title?.trim() || `${yColLabel} vs. ${xLabel}`,
      subtitle: `${config.tableName}${filterNote} · ${result.rowCount} points · ${result.elapsedMs}ms`,
      chartKind: 'scatter',
      xKey: 'x_val',
      yKey: 'y_val',
      xLabel,
      yLabel: yColLabel,
      sql,
      result,
      isCurrency,
      isPercent,
    };
  }

  const effectiveAgg: AggOp = !yCol ? 'COUNT' : config.agg;

  const xExpr =
    xCol.kind === 'date'
      ? buildDateBucketSql(quoteIdent(xCol.name), xCol, profile.rowCount)
      : `CAST(${quoteIdent(xCol.name)} AS VARCHAR)`;

  const yExpr =
    effectiveAgg === 'COUNT' || !yCol
      ? 'COUNT(*)'
      : `ROUND(${effectiveAgg}(CAST(${quoteIdent(yCol.name)} AS DOUBLE)), 2)`;

  const yLabel =
    effectiveAgg === 'COUNT' || !yCol
      ? 'Row Count'
      : `${effectiveAgg} of ${yColLabel}`;

  // Grouped multi-series pivot in JS after clean DuckDB GROUP BY 1, 2
  if (groupCol && groupCol.name !== xCol.name) {
    const gExpr = `CAST(${quoteIdent(groupCol.name)} AS VARCHAR)`;
    const whereParts = [
      `${quoteIdent(xCol.name)} IS NOT NULL`,
      `${quoteIdent(groupCol.name)} IS NOT NULL`,
      ...filterParts,
    ];
    const orderClause =
      config.sortBy === 'label-asc' || xCol.kind === 'date'
        ? 'ORDER BY 1 ASC'
        : config.sortBy === 'value-asc'
          ? 'ORDER BY 3 ASC'
          : 'ORDER BY 3 DESC';
    const sql = `SELECT ${xExpr} AS x_val,\n       ${gExpr} AS series_key,\n       ${yExpr} AS y_val\nFROM ${qTable}\nWHERE ${whereParts.join('\n  AND ')}\nGROUP BY 1, 2\n${orderClause}\nLIMIT 180;`;

    const rawRes = await executeDuckDbSql(sql, 180);
    const seriesTotals = new Map<string, number>();
    for (const r of rawRes.rows) {
      const s = String(r.series_key ?? 'Other');
      seriesTotals.set(s, (seriesTotals.get(s) || 0) + Number(r.y_val || 0));
    }
    const topSeries = Array.from(seriesTotals.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([k]) => k);

    const pivotedMap = new Map<string, Record<string, unknown>>();
    for (const r of rawRes.rows) {
      const x = String(r.x_val ?? '');
      const s = String(r.series_key ?? 'Other');
      if (!topSeries.includes(s)) continue;
      const entry = pivotedMap.get(x) || { x_val: x };
      entry[s] = Number(r.y_val || 0);
      pivotedMap.set(x, entry);
    }

    let pivotedRows = Array.from(pivotedMap.values());
    if (xCol.kind === 'date' || config.sortBy === 'label-asc') {
      pivotedRows.sort((a, b) => String(a.x_val).localeCompare(String(b.x_val)));
    }
    pivotedRows = pivotedRows.slice(0, limitNum);

    return {
      id: `builder-grouped-${Date.now()}`,
      title:
        config.title?.trim() ||
        `${yLabel} by ${xLabel} · split by ${groupCol.displayLabel || formatReadableLabel(groupCol.name)}`,
      subtitle: `${config.tableName}${filterNote} · ${rawRes.elapsedMs}ms`,
      chartKind: config.chartKind === 'horizontal-bar' ? 'bar' : config.chartKind,
      xKey: 'x_val',
      yKey: topSeries[0] || 'y_val',
      yKeys: topSeries,
      xLabel,
      yLabel,
      sql,
      result: {
        columns: ['x_val', ...topSeries],
        rows: pivotedRows,
        rowCount: pivotedRows.length,
        elapsedMs: rawRes.elapsedMs,
      },
      isCurrency: effectiveAgg !== 'COUNT' && isCurrency,
      isPercent: effectiveAgg !== 'COUNT' && isPercent,
    };
  }

  const orderClause =
    config.sortBy === 'value-asc'
      ? 'ORDER BY 2 ASC'
      : config.sortBy === 'label-asc' ||
          (!config.sortBy &&
            (xCol.kind === 'date' || config.chartKind === 'line' || config.chartKind === 'area'))
        ? 'ORDER BY 1 ASC'
        : 'ORDER BY 2 DESC';

  const whereParts = [`${quoteIdent(xCol.name)} IS NOT NULL`, ...filterParts];
  const sql = `SELECT ${xExpr} AS x_val,\n       ${yExpr} AS y_val\nFROM ${qTable}\nWHERE ${whereParts.join('\n  AND ')}\nGROUP BY 1\n${orderClause}\nLIMIT ${limitNum};`;
  const result = await executeDuckDbSql(sql, limitNum);

  return {
    id: `builder-${Date.now()}`,
    title: config.title?.trim() || `${yLabel} by ${xLabel}`,
    subtitle: `${config.tableName}${filterNote} · ${result.rowCount} groups · ${result.elapsedMs}ms`,
    chartKind: config.chartKind,
    xKey: 'x_val',
    yKey: 'y_val',
    xLabel,
    yLabel,
    sql,
    result,
    horizontal: config.chartKind === 'horizontal-bar',
    isCurrency: effectiveAgg !== 'COUNT' && isCurrency,
    isPercent: effectiveAgg !== 'COUNT' && isPercent,
  };
}

/**
 * Runs a Cross-Document or Cross-Table Comparison query in DuckDB-Wasm:
 *  - 'side-by-side' with sharedCategoryCol: grouped multi-series bar/line chart comparing Table A vs Table B across matching categories
 *  - 'side-by-side' without sharedCategoryCol: clean headline aggregate comparison between Table A and Table B
 *  - 'joined': joins Table A and Table B on joinKeyA = joinKeyB and plots X from Table A vs Metric from Table B
 */
export async function runCrossTableComparisonQuery(
  config: CrossTableCompareConfig,
  schema: AnalyzedSchema,
): Promise<ChartPayload> {
  const tableA = schema.tables.find((t) => t.name === config.tableA);
  const tableB = schema.tables.find((t) => t.name === config.tableB);
  if (!tableA || !tableB) {
    throw new Error('Select two loaded tables or documents to compare.');
  }

  const qA = quoteIdent(tableA.name);
  const qB = quoteIdent(tableB.name);
  const labelA = config.labelA?.trim() || tableA.name;
  const labelB = config.labelB?.trim() || tableB.name;
  const safeLabelA = labelA === labelB ? `${labelA} (A)` : labelA;
  const safeLabelB = labelA === labelB ? `${labelB} (B)` : labelB;

  const colA = tableA.columns.find((c) => c.name === config.metricA);
  const colB = tableB.columns.find((c) => c.name === config.metricB);
  const isCurrency = Boolean(
    (colA && looksLikeCurrencyCol(colA.name, colA.inferredUnit)) ||
      (colB && looksLikeCurrencyCol(colB.name, colB.inferredUnit)),
  );
  const isPercent = Boolean(
    !isCurrency &&
      ((colA && looksLikePercentCol(colA.name, colA.inferredUnit)) ||
        (colB && looksLikePercentCol(colB.name, colB.inferredUnit))),
  );

  const metricExprA =
    config.aggA === 'COUNT' || !colA
      ? 'COUNT(*)'
      : `ROUND(${config.aggA}(CAST(${quoteIdent(colA.name)} AS DOUBLE)), 2)`;
  const metricExprB =
    config.aggB === 'COUNT' || !colB
      ? 'COUNT(*)'
      : `ROUND(${config.aggB}(CAST(${quoteIdent(colB.name)} AS DOUBLE)), 2)`;

  const limitNum = config.limit && config.limit > 0 ? config.limit : 15;

  // MODE 1: Joined Cross-Table Visual (Table A joined with Table B on matching key)
  if (config.strategy === 'joined' && config.joinKeyA && config.joinKeyB && config.xCol) {
    const xColMeta = tableA.columns.find((c) => c.name === config.xCol) || tableA.columns[0];
    const mExprB =
      config.aggB === 'COUNT' || !colB
        ? 'COUNT(*)'
        : `ROUND(${config.aggB}(CAST(b.${quoteIdent(colB.name)} AS DOUBLE)), 2)`;
    const yLabel =
      config.aggB === 'COUNT' || !colB
        ? 'Row Count'
        : `${config.aggB} of ${colB.displayLabel || formatReadableLabel(colB.name)}`;
    const xLabel = xColMeta.displayLabel || formatReadableLabel(xColMeta.name);

    const sql = `SELECT CAST(a.${quoteIdent(xColMeta.name)} AS VARCHAR) AS category,\n       ${mExprB} AS value\nFROM ${qA} a\nJOIN ${qB} b ON CAST(a.${quoteIdent(config.joinKeyA)} AS VARCHAR) = CAST(b.${quoteIdent(config.joinKeyB)} AS VARCHAR)\nWHERE a.${quoteIdent(xColMeta.name)} IS NOT NULL\nGROUP BY 1\nORDER BY 2 DESC\nLIMIT ${limitNum};`;

    const result = await executeDuckDbSql(sql, limitNum);
    const kind: ChartKind = config.chartKind || 'horizontal-bar';
    return {
      id: `compare-join-${Date.now()}`,
      title: config.title?.trim() || `${yLabel} by ${xLabel}`,
      subtitle: `Joined ${tableA.name}.${config.joinKeyA} = ${tableB.name}.${config.joinKeyB} · ${result.elapsedMs}ms`,
      chartKind: kind,
      xKey: 'category',
      yKey: 'value',
      xLabel,
      yLabel,
      sql,
      result,
      horizontal: kind === 'horizontal-bar',
      isCurrency: config.aggB !== 'COUNT' && isCurrency,
      isPercent: config.aggB !== 'COUNT' && isPercent,
    };
  }

  // MODE 2: Side-by-Side Category Comparison across 2 documents/tables
  if (config.sharedCategoryCol) {
    const catColA = tableA.columns.find(
      (c) => c.name.toUpperCase() === config.sharedCategoryCol!.toUpperCase(),
    );
    const catColB = tableB.columns.find(
      (c) => c.name.toUpperCase() === config.sharedCategoryCol!.toUpperCase(),
    );

    if (catColA && catColB) {
      const qCatA = quoteIdent(catColA.name);
      const qCatB = quoteIdent(catColB.name);
      const qLA = quoteIdent(safeLabelA);
      const qLB = quoteIdent(safeLabelB);

      const sql = `WITH part_a AS (\n  SELECT CAST(${qCatA} AS VARCHAR) AS category, ${metricExprA} AS val_a\n  FROM ${qA}\n  WHERE ${qCatA} IS NOT NULL\n  GROUP BY 1\n),\npart_b AS (\n  SELECT CAST(${qCatB} AS VARCHAR) AS category, ${metricExprB} AS val_b\n  FROM ${qB}\n  WHERE ${qCatB} IS NOT NULL\n  GROUP BY 1\n)\nSELECT COALESCE(a.category, b.category) AS category,\n       COALESCE(a.val_a, 0) AS ${qLA},\n       COALESCE(b.val_b, 0) AS ${qLB}\nFROM part_a a\nFULL OUTER JOIN part_b b ON a.category = b.category\nORDER BY COALESCE(a.val_a, 0) + COALESCE(b.val_b, 0) DESC\nLIMIT ${limitNum};`;

      const result = await executeDuckDbSql(sql, limitNum);
      const xLabel = catColA.displayLabel || formatReadableLabel(catColA.name);
      const yLabel = colA
        ? `${config.aggA} of ${colA.displayLabel || formatReadableLabel(colA.name)}`
        : 'Row Count';

      return {
        id: `compare-cat-${Date.now()}`,
        title: config.title?.trim() || `${safeLabelA} vs. ${safeLabelB} by ${xLabel}`,
        subtitle: `Cross-table comparison · ${result.rowCount} categories · ${result.elapsedMs}ms`,
        chartKind: config.chartKind === 'line' || config.chartKind === 'area' ? config.chartKind : 'bar',
        xKey: 'category',
        yKey: safeLabelA,
        yKeys: [safeLabelA, safeLabelB],
        xLabel,
        yLabel,
        sql,
        result,
        isCurrency: config.aggA !== 'COUNT' && isCurrency,
        isPercent: config.aggA !== 'COUNT' && isPercent,
      };
    }
  }

  // MODE 3: Side-by-Side Headline Metric Comparison between Table A & Table B
  const escA = safeLabelA.replace(/'/g, "''");
  const escB = safeLabelB.replace(/'/g, "''");
  const sql = `SELECT '${escA}' AS source_table, ${metricExprA} AS value FROM ${qA}\nUNION ALL\nSELECT '${escB}' AS source_table, ${metricExprB} AS value FROM ${qB};`;
  const result = await executeDuckDbSql(sql, 10);

  return {
    id: `compare-summary-${Date.now()}`,
    title: config.title?.trim() || `${safeLabelA} vs. ${safeLabelB}`,
    subtitle: `${config.aggA}(${config.metricA || '*'}) vs ${config.aggB}(${config.metricB || '*'}) · ${result.elapsedMs}ms`,
    chartKind: config.chartKind === 'horizontal-bar' ? 'horizontal-bar' : 'bar',
    xKey: 'source_table',
    yKey: 'value',
    xLabel: 'Document / Table',
    yLabel: colA ? `${config.aggA} of ${colA.displayLabel || formatReadableLabel(colA.name)}` : 'Value',
    sql,
    result,
    horizontal: config.chartKind === 'horizontal-bar',
    isCurrency: config.aggA !== 'COUNT' && isCurrency,
    isPercent: config.aggA !== 'COUNT' && isPercent,
  };
}

/**
 * Deterministic NLP-to-Chart Engine ($0, 100% browser-local TypeScript + DuckDB-Wasm).
 * Resolves intent, target fact/master tables, safe 1:N joins, aggregations, limits, and chart kind.
 */
export async function askDataToChartDeterministic(
  question: string,
  schema: AnalyzedSchema,
  activeTableName: string,
): Promise<ChartPayload> {
  const cleanQ = question.trim();
  const lower = cleanQ.toLowerCase();

  // Extract Top N limit
  const topMatch = lower.match(/\b(?:top|bottom|first|last)\s+(\d{1,2})\b/);
  const limit = topMatch ? Math.max(1, Math.min(30, Number(topMatch[1]))) : 12;
  const isBottom = /\b(bottom|lowest|smallest|worst)\b/.test(lower);

  // Determine aggregation
  let agg: AggOp = 'SUM';
  if (/\b(average|avg|mean)\b/.test(lower)) agg = 'AVG';
  else if (/\b(count|how many|number of|frequency)\b/.test(lower)) agg = 'COUNT';

  // Determine intent / chart type
  const wantsTrend = /\b(monthly|quarterly|daily|yearly|over time|trend|by month|timeline|history)\b/.test(lower);
  const wantsScatter = /\b(scatter|vs\.?|versus|correlation|against)\b/.test(lower) && !/\bby\b/.test(lower);

  // Score tables to pick primary fact/target table
  const scoreTable = (t: AnalyzedTable): number => {
    let s = 0;
    const hay = `${t.name} ${t.decodedMeaning} ${t.nicknames.join(' ')}`.toLowerCase();
    for (const word of lower.split(/[^a-z0-9]+/).filter((w) => w.length >= 3)) {
      if (hay.includes(word)) s += 15;
    }
    for (const c of t.columns) {
      const cHay = `${c.name} ${c.decodedMeaning} ${c.nicknames.join(' ')}`.toLowerCase();
      for (const word of lower.split(/[^a-z0-9]+/).filter((w) => w.length >= 3)) {
        if (cHay.includes(word)) s += 12;
      }
    }
    if (t.name === activeTableName) s += 6;
    if (t.role === 'shadow' || t.role === 'reference') s -= 40;
    return s;
  };

  // Explicit NAV / Net Assets preference
  const scoredTables = schema.tables
    .map((t) => ({ table: t, score: scoreTable(t) }))
    .sort((a, b) => b.score - a.score);

  let factTable =
    scoredTables.find((x) => x.table.role === 'fact' && x.score > 0)?.table ||
    schema.tables.find((t) => t.name === activeTableName) ||
    scoredTables[0]?.table;

  if (/\b(nav|net asset|valuation|aum|share price)\b/.test(lower)) {
    const navT = schema.tables.find((t) => /NAV/i.test(t.name));
    if (navT) factTable = navT;
  } else if (/\b(transaction|subscription|redemption|gross|fee|flow)\b/.test(lower)) {
    const txnT = schema.tables.find((t) => /TXN/i.test(t.name));
    if (txnT) factTable = txnT;
  }

  if (!factTable) {
    throw new Error('No loaded tables available to query.');
  }

  const profile = await profileTableInDuckDb(factTable.name, factTable);

  // Pick measure column (prefer non-duplicate columns and score exact/token overlap)
  const measureCandidates = profile.columns.filter((c) => c.kind === 'measure' && !c.duplicateOf);
  const allMeasureCandidates =
    measureCandidates.length > 0
      ? measureCandidates
      : profile.columns.filter((c) => c.kind === 'measure');

  const queryTokens = lower
    .split(/[^a-z0-9]+/)
    .filter(
      (w) =>
        w.length >= 3 &&
        !['top', 'bottom', 'the', 'for', 'and', 'show', 'trend', 'monthly', 'yearly', 'average', 'avg', 'total', 'sum', 'count', 'chart', 'plot', 'graph'].includes(w),
    );

  let measureCol: ColumnProfile | undefined;
  let bestMeasureScore = 0;
  for (const c of allMeasureCandidates) {
    const meta = factTable.columns.find((ac) => ac.name === c.name);
    const normHay = `${c.name.replace(/_/g, ' ')} ${c.displayLabel || ''} ${meta?.decodedMeaning || ''} ${(meta?.nicknames || []).join(' ')}`.toLowerCase();
    let score = 0;
    for (const w of queryTokens) {
      if (normHay.includes(w)) score += 10;
    }
    if (score > bestMeasureScore) {
      bestMeasureScore = score;
      measureCol = c;
    }
  }
  if (!measureCol) {
    if (/\bfee\b/.test(lower)) {
      measureCol = allMeasureCandidates.find((c) => /fee/i.test(c.name));
    } else if (/\breturn|yield\b/.test(lower)) {
      measureCol = allMeasureCandidates.find((c) => /return|yield/i.test(c.name));
    } else if (/\baum|asset\b/.test(lower)) {
      measureCol = allMeasureCandidates.find((c) => /aum|nav/i.test(c.name));
    } else if (/\bnet\b/.test(lower) && !/\bnet asset\b/.test(lower)) {
      measureCol = allMeasureCandidates.find((c) => /net/i.test(c.name));
    }
  }
  if (!measureCol) measureCol = profile.primaryMeasure || allMeasureCandidates[0];

  const isCurrency = measureCol ? looksLikeCurrencyCol(measureCol.name, measureCol.inferredUnit) : false;
  const isPercent = measureCol ? looksLikePercentCol(measureCol.name, measureCol.inferredUnit) : false;
  // Default to AVG when user didn't explicitly ask for SUM on a percentage/rate column
  if (isPercent && agg === 'SUM' && !/\bsum\b/.test(lower)) {
    agg = 'AVG';
  }

  // Check if user wants a dimension that lives in a connected Master table (e.g., "funds", "clients", "investors", "strategy")
  let joinEdge: SchemaJoinEdge | undefined;
  let joinedMaster: AnalyzedTable | undefined;
  let joinedDimCol: string | undefined;

  const safeIncoming = schema.edges.filter(
    (e) => e.kind !== 'trap' && (e.targetTable === factTable.name || e.sourceTable === factTable.name),
  );

  for (const edge of safeIncoming) {
    const otherName = edge.targetTable === factTable.name ? edge.sourceTable : edge.targetTable;
    const otherTable = schema.tables.find((t) => t.name === otherName);
    if (!otherTable || otherTable.role === 'shadow' || otherTable.role === 'reference') continue;

    const hay = `${otherTable.name} ${otherTable.decodedMeaning} ${otherTable.nicknames.join(' ')}`.toLowerCase();
    const mentionsTable = lower
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 3)
      .some((w) => hay.includes(w) || (w.endsWith('s') && hay.includes(w.slice(0, -1))));

    const matchedCol = otherTable.columns.find((c) => {
      if (c.isPrimaryKey) return false;
      const cHay = `${c.name} ${c.decodedMeaning} ${c.nicknames.join(' ')}`.toLowerCase();
      return lower
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length >= 4 && !['total', 'gross', 'monthly', 'average', 'trend'].includes(w))
        .some((w) => cHay.includes(w) || (w.endsWith('s') && cHay.includes(w.slice(0, -1))));
    });

    if (mentionsTable || matchedCol) {
      joinEdge = edge;
      joinedMaster = otherTable;
      if (matchedCol && matchedCol.role !== 'money' && matchedCol.role !== 'metric') {
        joinedDimCol = matchedCol.name;
      } else {
        const nameCol = otherTable.columns.find((c) => c.role === 'name') || otherTable.columns[1];
        joinedDimCol = nameCol?.name;
      }
      break;
    }
  }

  // Optional WHERE filter from enum mentions (e.g., "subscriptions", "institutional", "EMEA")
  const whereClauses: string[] = [];
  if (/\bsubscription/i.test(lower) && factTable.columns.some((c) => c.name.toUpperCase() === 'TXN_CD')) {
    whereClauses.push(`f.${quoteIdent('TXN_CD')} = 'SUB'`);
  } else if (/\bredemption/i.test(lower) && factTable.columns.some((c) => c.name.toUpperCase() === 'TXN_CD')) {
    whereClauses.push(`f.${quoteIdent('TXN_CD')} = 'RED'`);
  }
  for (const col of factTable.columns) {
    if (col.enumValues) {
      for (const ev of col.enumValues) {
        if (ev.length >= 3 && lower.includes(ev.toLowerCase().replace(/_/g, ' '))) {
          whereClauses.push(`f.${quoteIdent(col.name)} = '${ev}'`);
        }
      }
    }
  }
  if (joinedMaster) {
    for (const col of joinedMaster.columns) {
      if (col.enumValues) {
        for (const ev of col.enumValues) {
          if (ev.length >= 3 && lower.includes(ev.toLowerCase().replace(/_/g, ' '))) {
            whereClauses.push(`m.${quoteIdent(col.name)} = '${ev}'`);
          }
        }
      }
    }
  }

  const aggExpr =
    agg === 'COUNT' || !measureCol
      ? 'COUNT(*)'
      : `ROUND(${agg}(CAST(f.${quoteIdent(measureCol.name)} AS DOUBLE)), 2)`;
  const yLabel =
    agg === 'COUNT' || !measureCol
      ? 'Row Count'
      : `${agg === 'SUM' ? 'Total' : 'Average'} ${formatReadableLabel(measureCol.name)}`;

  // CASE A: Time-series trend
  if (wantsTrend && profile.primaryDate) {
    const dt = profile.primaryDate;
    const bucket = buildDateBucketSql(`f.${quoteIdent(dt.name)}`, dt, profile.rowCount);
    const joinSql =
      joinEdge && joinedMaster
        ? `\nJOIN ${quoteIdent(joinedMaster.name)} m ON f.${quoteIdent(
            joinEdge.targetTable === factTable.name ? joinEdge.targetColumn : joinEdge.sourceColumn,
          )} = m.${quoteIdent(
            joinEdge.targetTable === factTable.name ? joinEdge.sourceColumn : joinEdge.targetColumn,
          )}`
        : '';
    const whereSql = whereClauses.length > 0 ? `\nWHERE ${whereClauses.join('\n  AND ')}` : '';
    const sql = `SELECT ${bucket} AS period,\n       ${aggExpr} AS value\nFROM ${quoteIdent(factTable.name)} f${joinSql}${whereSql}\nGROUP BY 1\nORDER BY 1 ASC\nLIMIT 60;`;
    const result = await executeDuckDbSql(sql, 60);
    return {
      id: `nlp-trend-${Date.now()}`,
      title: cleanQ,
      subtitle: `${factTable.name}${joinedMaster ? ` + ${joinedMaster.name}` : ''} · ${result.elapsedMs}ms`,
      chartKind: 'area',
      xKey: 'period',
      yKey: 'value',
      xLabel: dt.displayLabel || formatReadableLabel(dt.name),
      yLabel,
      sql,
      result,
      isCurrency: agg !== 'COUNT' && isCurrency,
      isPercent: agg !== 'COUNT' && isPercent,
    };
  }

  // CASE B: Scatter between 2 numeric columns
  if (wantsScatter && allMeasureCandidates.length >= 2) {
    const xM = allMeasureCandidates[0];
    const yM = allMeasureCandidates[1];
    const sql = `SELECT CAST(f.${quoteIdent(xM.name)} AS DOUBLE) AS x_val,\n       CAST(f.${quoteIdent(yM.name)} AS DOUBLE) AS y_val\nFROM ${quoteIdent(factTable.name)} f\nWHERE f.${quoteIdent(xM.name)} IS NOT NULL AND f.${quoteIdent(yM.name)} IS NOT NULL\nLIMIT 200;`;
    const result = await executeDuckDbSql(sql, 200);
    return {
      id: `nlp-scatter-${Date.now()}`,
      title: cleanQ,
      subtitle: `${factTable.name} · ${result.elapsedMs}ms`,
      chartKind: 'scatter',
      xKey: 'x_val',
      yKey: 'y_val',
      xLabel: xM.displayLabel || formatReadableLabel(xM.name),
      yLabel: yM.displayLabel || formatReadableLabel(yM.name),
      sql,
      result,
      isCurrency,
      isPercent,
    };
  }

  // CASE C: Category / Ranking / Comparison Bar Chart (local dimension OR joined Master dimension)
  const localDimMatch = profile.columns.find((c) => {
    if (c.kind !== 'dimension' && c.kind !== 'entity') return false;
    const meta = factTable.columns.find((ac) => ac.name === c.name);
    const hay = `${c.name.replace(/_/g, ' ')} ${c.displayLabel || ''} ${meta?.decodedMeaning || ''} ${(meta?.nicknames || []).join(' ')}`.toLowerCase();
    return queryTokens.some((w) => hay.includes(w) || (w.endsWith('s') && hay.includes(w.slice(0, -1))));
  });

  if (joinEdge && joinedMaster && joinedDimCol && !localDimMatch) {
    const factKey =
      joinEdge.targetTable === factTable.name ? joinEdge.targetColumn : joinEdge.sourceColumn;
    const masterKey =
      joinEdge.targetTable === factTable.name ? joinEdge.sourceColumn : joinEdge.targetColumn;
    const whereSql = whereClauses.length > 0 ? `\nWHERE ${whereClauses.join('\n  AND ')}` : '';
    const sql = `SELECT CAST(m.${quoteIdent(joinedDimCol)} AS VARCHAR) AS label,\n       ${aggExpr} AS value\nFROM ${quoteIdent(factTable.name)} f\nJOIN ${quoteIdent(joinedMaster.name)} m ON f.${quoteIdent(factKey)} = m.${quoteIdent(masterKey)}${whereSql}\nGROUP BY 1\nORDER BY 2 ${isBottom ? 'ASC' : 'DESC'}\nLIMIT ${limit};`;
    const result = await executeDuckDbSql(sql, limit);
    return {
      id: `nlp-join-bar-${Date.now()}`,
      title: cleanQ,
      subtitle: `Joined ${factTable.name} → ${joinedMaster.name} on ${factKey} · ${result.elapsedMs}ms`,
      chartKind: 'bar',
      xKey: 'label',
      yKey: 'value',
      xLabel: formatReadableLabel(joinedDimCol),
      yLabel,
      sql,
      result,
      horizontal: true,
      isCurrency: agg !== 'COUNT' && isCurrency,
      isPercent: agg !== 'COUNT' && isPercent,
    };
  }

  const dimCol = localDimMatch || profile.primaryDimension || profile.columns[0];
  const whereSql = whereClauses.length > 0 ? `\nWHERE ${whereClauses.join('\n  AND ')}` : '';
  const sql = `SELECT CAST(f.${quoteIdent(dimCol.name)} AS VARCHAR) AS label,\n       ${aggExpr} AS value\nFROM ${quoteIdent(factTable.name)} f${whereSql}\nGROUP BY 1\nORDER BY 2 ${isBottom ? 'ASC' : 'DESC'}\nLIMIT ${limit};`;
  const result = await executeDuckDbSql(sql, limit);

  return {
    id: `nlp-bar-${Date.now()}`,
    title: cleanQ,
    subtitle: `${factTable.name} · ${result.elapsedMs}ms`,
    chartKind: 'bar',
    xKey: 'label',
    yKey: 'value',
    xLabel: dimCol.displayLabel || formatReadableLabel(dimCol.name),
    yLabel,
    sql,
    result,
    horizontal: result.rows.length <= 15,
    isCurrency: agg !== 'COUNT' && isCurrency,
    isPercent: agg !== 'COUNT' && isPercent,
  };
}

/**
 * Converts arbitrary validated DuckDB query results (e.g., from BYOK SQL) into a ChartPayload.
 */
export function buildChartPayloadFromResult(
  title: string,
  sql: string,
  result: DuckDbQueryResult,
): ChartPayload {
  const cols = result.columns;
  const firstRow = result.rows[0] || {};
  const numericCols = cols.filter((c) => typeof firstRow[c] === 'number');
  const labelCols = cols.filter((c) => typeof firstRow[c] !== 'number');

  const xKey = labelCols[0] || cols[0] || 'x';
  const yKey = numericCols[0] || cols[1] || cols[0] || 'y';
  const looksDate =
    /date|month|period|year|dt_|_dt|time/i.test(xKey) ||
    /^\d{4}-\d{2}/.test(String(firstRow[xKey] || ''));

  return {
    id: `byok-chart-${Date.now()}`,
    title,
    subtitle: `Executed locally in DuckDB-Wasm · ${result.rowCount} rows · ${result.elapsedMs}ms`,
    chartKind: looksDate ? 'area' : 'bar',
    xKey,
    yKey,
    xLabel: formatReadableLabel(xKey),
    yLabel: formatReadableLabel(yKey),
    sql,
    result,
    horizontal: !looksDate && result.rows.length <= 15,
    isCurrency: looksLikeCurrencyCol(yKey),
    isPercent: looksLikePercentCol(yKey),
  };
}

export function formatCompactNumber(
  val: number | null | undefined,
  isCurrency = false,
  isPercent = false,
): string {
  if (val === null || val === undefined || Number.isNaN(val)) return '—';
  if (isPercent) {
    return `${val.toLocaleString(undefined, { maximumFractionDigits: 2 })}%`;
  }
  const abs = Math.abs(val);
  const sign = val < 0 ? '-' : '';
  const prefix = isCurrency ? '$' : '';
  if (abs >= 1_000_000_000) return `${sign}${prefix}${(abs / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `${sign}${prefix}${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 10_000) return `${sign}${prefix}${(abs / 1_000).toFixed(1)}K`;
  return `${sign}${prefix}${abs.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
}

export function formatAxisNumber(
  val: number | null | undefined,
  isCurrency = false,
  isPercent = false,
): string {
  if (val === null || val === undefined || Number.isNaN(val)) return '';
  if (val === 0) return isCurrency ? '$0' : isPercent ? '0%' : '0';
  if (isPercent) {
    return `${Number(val.toFixed(2))}%`;
  }
  const abs = Math.abs(val);
  const sign = val < 0 ? '-' : '';
  const prefix = isCurrency ? '$' : '';
  if (abs >= 1_000_000_000) return `${sign}${prefix}${Number((abs / 1_000_000_000).toFixed(1))}B`;
  if (abs >= 1_000_000) return `${sign}${prefix}${Number((abs / 1_000_000).toFixed(1))}M`;
  if (abs >= 1_000) return `${sign}${prefix}${Number((abs / 1_000).toFixed(1))}K`;
  return `${sign}${prefix}${Number(abs.toFixed(1))}`;
}
