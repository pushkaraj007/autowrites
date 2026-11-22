import { estimateTokens } from './ddlParser.ts';
import type {
  AnalyzedColumn,
  AnalyzedSchema,
  AnalyzedTable,
  ColumnRole,
  ParsedColumn,
  ParsedSchema,
  ParsedTable,
  SchemaJoinEdge,
  SchemaTrapWarning,
  TableRole,
  UserNicknames,
} from './types.ts';

const ABBREVIATION_DICT: Record<string, string> = {
  INV: 'Investor',
  MST: 'Master',
  FND: 'Fund',
  TXN: 'Transaction',
  HIST: 'History',
  NAV: 'Net Asset Value',
  AMT: 'Amount',
  GRS: 'Gross',
  NET: 'Net',
  FEE: 'Fee',
  CCY: 'Currency',
  STRAT: 'Strategy',
  TYP: 'Type',
  STAT: 'Status',
  KYC: 'KYC',
  NM: 'Name',
  CD: 'Code',
  ID: 'ID',
  DT: 'Date',
  MAJ: 'Last Modified',
  ONBRD: 'Onboarding',
  VAL: 'Valuation',
  EFF: 'Effective',
  PRM: 'Parameter',
  REF: 'Reference',
  GRP: 'Group',
  AUD: 'Audit',
  TBL: 'Table',
  ACT: 'Action',
  USR: 'User',
  MGMT: 'Management',
  BPS: 'Basis Points',
  SHARES: 'Shares',
  SHR: 'Share',
  OUT: 'Outstanding',
  CUST: 'Customer',
  ACCT: 'Account',
  ORD: 'Order',
  QTY: 'Quantity',
  PRC: 'Price',
  REV: 'Revenue',
  BAL: 'Balance',
  DESC: 'Description',
  CAT: 'Category',
  REG: 'Region',
  REGION: 'Region',
  DIM: 'Dimension',
  FACT: 'Fact',
  LOG: 'Log',
  PCT: 'Percent',
  PERF: 'Performance',
  AUM: 'AUM',
  USD: 'USD',
  EUR: 'EUR',
  GBP: 'GBP',
  CHF: 'CHF',
  FUND: 'Fund',
  BASE: 'Base',
  TARGET: 'Target',
  INCEPTION: 'Inception',
  COMPANY: 'Company',
  TOTAL: 'Total',
  RETURN: 'Return',
};

const TRAP_COLUMN_PATTERNS = [
  /^REGION$/i,
  /^COUNTRY$/i,
  /^DT_MAJ$/i,
  /^UPDATED_AT$/i,
  /^MODIFIED_AT$/i,
  /^LAST_MODIFIED$/i,
  /^CREATED_AT$/i,
  /^STATUS$/i,
  /^STAT$/i,
  /^STATE$/i,
  /^CURRENCY$/i,
  /^CCY$/i,
  /^DT_EFF$/i,
];

export function decodeIdentifier(identifier: string): string {
  const parts = identifier
    .replace(/([a-z])([A-Z])/g, '$1_$2')
    .split(/[_\s-]+/)
    .filter(Boolean);
  const decoded = parts.map((part) => {
    const upper = part.toUpperCase();
    if (ABBREVIATION_DICT[upper]) return ABBREVIATION_DICT[upper];
    return part.charAt(0).toUpperCase() + part.slice(1).toLowerCase();
  });
  return decoded.join(' ');
}

function isStringOrIntType(rawType: string): boolean {
  const t = rawType.toUpperCase();
  return (
    t.includes('CHAR') ||
    t.includes('TEXT') ||
    t.includes('STRING') ||
    t.includes('INT') ||
    t.includes('NUMBER')
  );
}

function isDateType(rawType: string): boolean {
  const t = rawType.toUpperCase();
  return t.includes('DATE') || t.includes('TIME') || t.includes('TIMESTAMP');
}

function isNumericType(rawType: string): boolean {
  const t = rawType.toUpperCase();
  return (
    t.includes('DEC') ||
    t.includes('NUM') ||
    t.includes('FLOAT') ||
    t.includes('DOUBLE') ||
    t.includes('REAL') ||
    t.includes('MONEY') ||
    t.includes('INT')
  );
}

function formatShortRangeValue(raw: string, unit?: ParsedColumn['inferredUnit']): string {
  if (unit === 'date') return raw;
  const num = Number(raw);
  if (!Number.isFinite(num)) return raw;
  if (unit === 'percent') return `${num}%`;
  const prefix = unit === 'currency' ? '$' : '';
  const abs = Math.abs(num);
  const sign = num < 0 ? '-' : '';
  if (abs >= 1_000_000_000) return `${sign}${prefix}${(abs / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `${sign}${prefix}${(abs / 1_000_000).toFixed(1)}M`;
  if (abs >= 10_000) return `${sign}${prefix}${(abs / 1_000).toFixed(1)}K`;
  return `${sign}${prefix}${abs.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
}

function buildDecodedColumnMeaning(col: ParsedColumn, role: ColumnRole): string {
  const baseLabel = col.displayLabel?.trim() || decodeIdentifier(col.name);

  if (col.duplicateOf) {
    return `${baseLabel} · Duplicate of ${col.duplicateOf}`;
  }

  // Value-backed enrichment (only when real data rows were inspected)
  if (col.sampleValues && col.sampleValues.length > 0) {
    if (col.inferredUnit === 'currency' && col.minValue !== undefined && col.maxValue !== undefined) {
      return `${baseLabel} · Currency (${formatShortRangeValue(col.minValue, 'currency')} – ${formatShortRangeValue(col.maxValue, 'currency')})`;
    }
    if (col.inferredUnit === 'percent' && col.minValue !== undefined && col.maxValue !== undefined) {
      return `${baseLabel} · Percent (${formatShortRangeValue(col.minValue, 'percent')} – ${formatShortRangeValue(col.maxValue, 'percent')})`;
    }
    if (col.inferredUnit === 'date' && col.minValue && col.maxValue) {
      return `${baseLabel} · Dates (${col.minValue} – ${col.maxValue})`;
    }
    if (col.inferredUnit === 'number' && col.minValue !== undefined && col.maxValue !== undefined) {
      return `${baseLabel} · Numeric (${formatShortRangeValue(col.minValue)} – ${formatShortRangeValue(col.maxValue)})`;
    }
    if (role === 'pk' && col.distinctCount) {
      return `${baseLabel} · ${col.distinctCount.toLocaleString()} unique IDs (${col.sampleValues.slice(0, 3).join(', ')})`;
    }
    if (col.inferredUnit === 'category' && col.distinctCount) {
      return `${baseLabel} · ${col.distinctCount} values (${col.sampleValues.slice(0, 3).join(', ')})`;
    }
    if (col.distinctCount) {
      return `${baseLabel} · ${col.distinctCount.toLocaleString()} distinct (${col.sampleValues.slice(0, 2).join(', ')})`;
    }
  }

  return baseLabel;
}

function classifyColumnRole(
  table: ParsedTable,
  col: ParsedColumn,
  declaredFkCols: Set<string>,
  allMasterPkCols: Set<string>,
): { role: ColumnRole; isTextDateTrap: boolean } {
  const colName = col.name;
  const rawType = col.rawType;
  const upper = colName.toUpperCase();

  if (col.isPrimaryKey) return { role: 'pk', isTextDateTrap: false };
  if (declaredFkCols.has(upper)) return { role: 'fk', isTextDateTrap: false };

  // Check if column matches a master table's PK (inferred FK)
  if (allMasterPkCols.has(upper) && (upper.endsWith('_ID') || upper === 'ID')) {
    return { role: 'fk', isTextDateTrap: false };
  }

  // Value-backed semantic unit overrides (when real tabular data was inspected)
  if (col.inferredUnit === 'date') {
    return { role: 'date', isTextDateTrap: !isDateType(rawType) };
  }
  if (col.inferredUnit === 'currency') {
    return { role: 'money', isTextDateTrap: false };
  }
  if (col.inferredUnit === 'percent') {
    return { role: 'metric', isTextDateTrap: false };
  }
  if (col.inferredUnit === 'id' && col.isUniqueKey) {
    return { role: 'pk', isTextDateTrap: false };
  }

  // Date & Text-stored Date Trap
  const looksLikeDateName =
    /^DT_|_DT$|_DATE$|^DATE_|_AT$|TIMESTAMP|CREATED|UPDATED|MODIFIED|ONBRD|VAL_DT|INCEPTION/i.test(
      upper,
    );
  if (looksLikeDateName) {
    if (!isDateType(rawType) && isStringOrIntType(rawType)) {
      return { role: 'text_date_warning', isTextDateTrap: true };
    }
    return { role: 'date', isTextDateTrap: false };
  }
  if (isDateType(rawType)) {
    return { role: 'date', isTextDateTrap: false };
  }

  // Percentage / rate metrics (check before money so TOTAL_FEE_PCT isn't mislabeled as dollar money)
  if (
    /PCT|PERCENT|BPS|RATE|RETURN|YIELD|MARGIN|RATIO|SHARES|QTY|QUANTITY|COUNT|CNT|SCORE|UNITS|VOLUME|WEIGHT/i.test(
      upper,
    ) &&
    isNumericType(rawType)
  ) {
    return { role: 'metric', isTextDateTrap: false };
  }

  // Monetary values
  if (
    /AUM|AMT|AMOUNT|NAV_VAL|NAV_PER|PRICE|COST|REVENUE|TOTAL|BALANCE|SALARY|FEE|USD|EUR|GBP|BUDGET|VALUE|GROSS|NET/i.test(
      upper,
    ) &&
    isNumericType(rawType)
  ) {
    return { role: 'money', isTextDateTrap: false };
  }

  if (col.enumValues && col.enumValues.length > 0) {
    return { role: 'enum', isTextDateTrap: false };
  }

  if (
    col.inferredUnit === 'category' ||
    /REGION|COUNTRY|TYP|TYPE|STAT|STATUS|STRAT|CATEGORY|CAT|GROUP|GRP|CCY|CURRENCY|SEGMENT|TIER|CD$|CODE$/i.test(
      upper,
    )
  ) {
    return { role: 'category', isTextDateTrap: false };
  }

  if (/_NM$|NAME$|TITLE$|LABEL$/i.test(upper)) {
    return { role: 'name', isTextDateTrap: false };
  }

  void table;
  return { role: 'text', isTextDateTrap: false };
}

function classifyTableRole(
  table: ParsedTable,
  allTableNamesUpper: Set<string>,
): { role: TableRole; roleLabel: string; shadowOf?: string } {
  const upper = table.name.toUpperCase();

  // Reference / Audit / Noise tables
  if (/_REF$|^REF_|_PARAM$|^PARAM_|_CFG$|_CONFIG$|_LOOKUP$|AUDIT_LOG|^AUDIT_|_AUDIT$|_LOG$/i.test(upper)) {
    return { role: 'reference', roleLabel: 'Reference / Noise' };
  }

  // History Shadow check: *_HIST when *_MST or *_DIM or base table exists, OR *_ARCHIVE/_BAK/_TMP/_OLD/_COPY
  const histStem = upper.replace(/_(HIST|HISTORY|ARCHIVE|BAK|OLD|TMP|TEMP|COPY|STG)$/i, '');
  if (histStem !== upper) {
    const masterCandidates = [`${histStem}_MST`, `${histStem}_DIM`, histStem];
    const matchedMaster = masterCandidates.find(
      (cand) => cand !== upper && allTableNamesUpper.has(cand),
    );
    if (matchedMaster) {
      return {
        role: 'shadow',
        roleLabel: 'History Shadow',
        shadowOf: matchedMaster,
      };
    }
    if (/_(ARCHIVE|BAK|OLD|TMP|TEMP|COPY|STG)$/i.test(upper)) {
      return { role: 'shadow', roleLabel: 'History Shadow' };
    }
  }

  // Master / Dimension explicit suffix
  if (/_MST$|_DIM$|_MASTER$/i.test(upper)) {
    return { role: 'master', roleLabel: 'Master / Dimension' };
  }

  // Fact / Event tables (monetary or time-series transactions/valuations)
  const hasMoneyOrMetricCol = table.columns.some((c) =>
    /AMT|AMOUNT|NAV_VAL|PRICE|REVENUE|FEE|TOTAL|BALANCE|SHARES|QTY/i.test(c.name),
  );
  const looksLikeFactName =
    /^TXN_|_TXN|^NAV_|_HIST$|_EVENTS?$|_ORDERS?$|_SALES$|_LEDGER$|_PAYMENTS?$|_INVOICES?$|_FACTS?$/i.test(
      upper,
    );
  if (hasMoneyOrMetricCol || looksLikeFactName) {
    return { role: 'fact', roleLabel: 'Event / Fact' };
  }

  return { role: 'master', roleLabel: 'Master / Dimension' };
}

export function analyzeSchema(
  parsed: ParsedSchema,
  nicknames: UserNicknames = { tables: {}, columns: {} },
): AnalyzedSchema {
  const allTableNamesUpper = new Set(parsed.tables.map((t) => t.name.toUpperCase()));
  const tableRoleMap = new Map<string, { role: TableRole; roleLabel: string; shadowOf?: string }>();

  for (const t of parsed.tables) {
    tableRoleMap.set(t.name, classifyTableRole(t, allTableNamesUpper));
  }

  // Collect PK columns belonging to Master / Dimension tables for FK inference
  const masterPkToTable = new Map<string, { tableName: string; columnName: string }>();
  for (const t of parsed.tables) {
    const info = tableRoleMap.get(t.name)!;
    if (info.role === 'master' && t.primaryKeys.length === 1) {
      const pk = t.primaryKeys[0];
      masterPkToTable.set(pk.toUpperCase(), { tableName: t.name, columnName: pk });
    }
  }
  const allMasterPkCols = new Set(masterPkToTable.keys());

  const analyzedTables: AnalyzedTable[] = parsed.tables.map((table) => {
    const roleInfo = tableRoleMap.get(table.name)!;
    const declaredFkCols = new Set(table.foreignKeys.map((fk) => fk.column.toUpperCase()));
    const tableNicks = nicknames.tables[table.name] || [];

    const analyzedCols: AnalyzedColumn[] = table.columns.map((col) => {
      const { role, isTextDateTrap } = classifyColumnRole(
        table,
        col,
        declaredFkCols,
        allMasterPkCols,
      );
      const colKey = `${table.name}.${col.name}`;
      return {
        ...col,
        role,
        decodedMeaning: buildDecodedColumnMeaning(col, role),
        nicknames: nicknames.columns[colKey] || [],
        isTextDateTrap,
      };
    });

    return {
      name: table.name,
      schema: table.schema,
      role: roleInfo.role,
      roleLabel: roleInfo.roleLabel,
      shadowOf: roleInfo.shadowOf,
      decodedMeaning: table.reportTitle || decodeIdentifier(table.name),
      nicknames: tableNicks,
      columns: analyzedCols,
      primaryKeys: table.primaryKeys,
      foreignKeys: table.foreignKeys,
      rowCountHint: table.rowCountHint,
      reportTitle: table.reportTitle,
      skippedTopRows: table.skippedTopRows,
      strippedSummaryRows: table.strippedSummaryRows,
      ingestionNotes: table.ingestionNotes,
      sourceFile: table.sourceFile,
      isVirtualView: table.isVirtualView,
    };
  });

  const edges: SchemaJoinEdge[] = [];
  const edgeDedup = new Set<string>();
  const traps: SchemaTrapWarning[] = [];

  // 1. Declared Foreign Keys (Solid Emerald 1:N)
  for (const table of analyzedTables) {
    for (const fk of table.foreignKeys) {
      const targetTable = analyzedTables.find(
        (t) => t.name.toUpperCase() === fk.refTable.toUpperCase(),
      );
      if (!targetTable || targetTable.name === table.name) continue;
      const key = `declared::${targetTable.name}.${fk.refColumn}->${table.name}.${fk.column}`;
      if (edgeDedup.has(key)) continue;
      edgeDedup.add(key);

      edges.push({
        id: `edge_${edges.length + 1}`,
        sourceTable: targetTable.name,
        sourceColumn: fk.refColumn,
        targetTable: table.name,
        targetColumn: fk.column,
        kind: 'declared',
        cardinality: '1:N',
        reason: `Declared FOREIGN KEY constraint (${table.name}.${fk.column} → ${targetTable.name}.${fk.refColumn}).`,
      });
    }
  }

  // 2. Heuristic Key Inference (Dashed Amber/Blue 1:N) when FK is missing
  let inferredCount = 0;
  for (const table of analyzedTables) {
    if (table.role === 'reference') continue;
    for (const col of table.columns) {
      if (col.isPrimaryKey) continue;
      const pkOrigin = masterPkToTable.get(col.name.toUpperCase());
      if (!pkOrigin || pkOrigin.tableName === table.name) continue;

      const alreadyDeclared = edges.some(
        (e) =>
          e.sourceTable === pkOrigin.tableName &&
          e.targetTable === table.name &&
          e.targetColumn.toUpperCase() === col.name.toUpperCase(),
      );
      if (alreadyDeclared) continue;

      const dedupKey = `inferred::${pkOrigin.tableName}.${pkOrigin.columnName}->${table.name}.${col.name}`;
      if (edgeDedup.has(dedupKey)) continue;
      edgeDedup.add(dedupKey);
      inferredCount++;

      edges.push({
        id: `edge_${edges.length + 1}`,
        sourceTable: pkOrigin.tableName,
        sourceColumn: pkOrigin.columnName,
        targetTable: table.name,
        targetColumn: col.name,
        kind: 'inferred',
        cardinality: '1:N',
        reason: `Inferred 1:N join: ${pkOrigin.tableName}.${pkOrigin.columnName} (PK) matches ${table.name}.${col.name} without a declared FK.`,
      });
    }
  }

  if (inferredCount > 0 && edges.filter((e) => e.kind === 'declared').length === 0) {
    traps.push({
      id: 'trap_missing_fks',
      severity: 'medium',
      kind: 'missing-fk',
      title: `Zero declared FOREIGN KEY constraints (${inferredCount} inferred)`,
      detail:
        'This schema has no explicit FOREIGN KEY definitions. LLMs often guess wrong join columns unless given verified PK→FK predicates.',
      tables: analyzedTables.filter((t) => t.role !== 'reference').map((t) => t.name),
    });
  }

  // 3. Fan-Out Trap Detector (Dashed Crimson Warning)
  // Detect shared non-unique category / update-timestamp columns (e.g. REGION, DT_MAJ) across Master & Fact tables
  const coreTables = analyzedTables.filter((t) => t.role === 'master' || t.role === 'fact');
  const sharedTrapCols = new Map<string, Array<{ table: AnalyzedTable; colName: string }>>();

  for (const table of coreTables) {
    for (const col of table.columns) {
      if (col.isPrimaryKey || col.role === 'pk' || col.role === 'fk') continue;
      const isTrapCandidate =
        TRAP_COLUMN_PATTERNS.some((rx) => rx.test(col.name)) ||
        col.role === 'category' ||
        col.role === 'text_date_warning';
      if (!isTrapCandidate) continue;

      const upperCol = col.name.toUpperCase();
      const list = sharedTrapCols.get(upperCol) || [];
      list.push({ table, colName: col.name });
      sharedTrapCols.set(upperCol, list);
    }
  }

  for (const [upperCol, holders] of sharedTrapCols.entries()) {
    if (holders.length < 2) continue;

    // Emit crimson trap edges between Master/Fact pairs (cap to avoid spaghetti clutter on huge schemas)
    const pairsAdded: string[] = [];
    for (let i = 0; i < holders.length; i++) {
      for (let j = i + 1; j < holders.length; j++) {
        const a = holders[i];
        const b = holders[j];
        // Prioritize traps involving at least one fact table (where SUM() fan-out destroys numbers)
        if (a.table.role !== 'fact' && b.table.role !== 'fact' && upperCol !== 'REGION') continue;
        if (pairsAdded.length >= 3) continue;

        const key = `trap::${a.table.name}.${a.colName}<->${b.table.name}.${b.colName}`;
        if (edgeDedup.has(key)) continue;
        edgeDedup.add(key);
        pairsAdded.push(`${a.table.name} ↔ ${b.table.name}`);

        edges.push({
          id: `edge_${edges.length + 1}`,
          sourceTable: a.table.name,
          sourceColumn: a.colName,
          targetTable: b.table.name,
          targetColumn: b.colName,
          kind: 'trap',
          cardinality: 'M:N (FAN-OUT)',
          reason: `FAN-OUT TRAP: Joining ${a.table.name} and ${b.table.name} on non-unique column ${a.colName} creates a Many-to-Many Cartesian explosion that inflates SUM() / COUNT() totals.`,
        });
      }
    }

    if (pairsAdded.length > 0) {
      traps.push({
        id: `trap_fanout_${upperCol.toLowerCase()}`,
        severity: 'high',
        kind: 'fan-out',
        title: `Fan-out join trap on shared column ${upperCol}`,
        detail: `${holders.map((h) => h.table.name).join(', ')} all share non-unique ${upperCol}. Joining on ${upperCol} multiplies rows and corrupts SUM() totals.`,
        tables: holders.map((h) => h.table.name),
        columns: [upperCol],
      });
    }
  }

  // 4. History Shadow Table Warnings
  for (const table of analyzedTables) {
    if (table.role === 'shadow') {
      traps.push({
        id: `trap_shadow_${table.name.toLowerCase()}`,
        severity: 'high',
        kind: 'shadow-table',
        title: `Shadow history table detected: ${table.name}`,
        detail: table.shadowOf
          ? `${table.name} duplicates ${table.shadowOf} with historical snapshots. Joining facts to ${table.name} double-counts rows — use ${table.shadowOf} for current entity attributes.`
          : `${table.name} looks like an archival/staging shadow table. Avoid querying it for current operational metrics.`,
        tables: table.shadowOf ? [table.name, table.shadowOf] : [table.name],
      });
    }
  }

  // 5. Text-Stored Date Column Warnings
  const textDateCols: Array<{ table: string; column: string; type: string }> = [];
  for (const table of analyzedTables) {
    for (const col of table.columns) {
      if (col.isTextDateTrap) {
        textDateCols.push({ table: table.name, column: col.name, type: col.rawType });
      }
    }
  }
  if (textDateCols.length > 0) {
    traps.push({
      id: 'trap_text_dates',
      severity: 'medium',
      kind: 'text-date',
      title: `${textDateCols.length} date column${textDateCols.length === 1 ? '' : 's'} stored as text/integer`,
      detail: `Columns like ${textDateCols
        .slice(0, 4)
        .map((c) => `${c.table}.${c.column} (${c.type})`)
        .join(', ')} are not native DATE types. Parse explicitly (e.g. STRPTIME / TO_DATE) before date math or grouping.`,
      tables: Array.from(new Set(textDateCols.map((c) => c.table))),
      columns: textDateCols.map((c) => c.column),
    });
  }

  const analysisMode =
    parsed.sourceKind === 'file-upload' || parsed.sourceKind === 'demo'
      ? 'data-backed'
      : 'schema-only';

  return {
    sourceName: parsed.sourceName,
    sourceKind: parsed.sourceKind,
    analysisMode,
    rawText: parsed.rawText,
    rawTokenEstimate: estimateTokens(parsed.rawText),
    tables: analyzedTables,
    edges,
    traps,
    parseWarnings: parsed.parseWarnings,
  };
}
