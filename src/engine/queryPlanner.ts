import { estimateTokens } from './ddlParser.ts';
import type {
  AnalyzedColumn,
  AnalyzedSchema,
  AnalyzedTable,
  PlannedTableScore,
  QueryPlan,
  QuestionIntent,
  SchemaJoinEdge,
  SqlDialect,
} from './types.ts';

const STOP_WORDS = new Set([
  'the',
  'a',
  'an',
  'is',
  'are',
  'was',
  'were',
  'of',
  'for',
  'to',
  'in',
  'on',
  'at',
  'by',
  'with',
  'from',
  'and',
  'or',
  'our',
  'my',
  'we',
  'me',
  'show',
  'give',
  'get',
  'find',
  'list',
  'what',
  'which',
  'who',
  'how',
  'many',
  'much',
  'all',
  'each',
  'per',
  'do',
  'does',
  'have',
  'has',
]);

const SYNONYM_MAP: Record<string, string[]> = {
  client: ['investor', 'inv', 'customer', 'account', 'lp'],
  clients: ['investor', 'inv', 'customer', 'account', 'lp'],
  customer: ['investor', 'inv', 'client'],
  customers: ['investor', 'inv', 'client'],
  investor: ['inv', 'client', 'customer'],
  investors: ['inv', 'client', 'customer'],
  biggest: ['top', 'largest', 'amount', 'gross', 'total', 'money', 'volume'],
  largest: ['top', 'biggest', 'amount', 'gross', 'total', 'money'],
  top: ['biggest', 'largest', 'highest', 'ranking'],
  fund: ['fnd', 'portfolio', 'vehicle', 'strategy'],
  funds: ['fnd', 'portfolio', 'vehicle', 'strategy'],
  nav: ['net', 'asset', 'value', 'valuation', 'aum'],
  aum: ['nav', 'asset', 'value', 'gross', 'amount'],
  monthly: ['month', 'date', 'time', 'trend', 'val', 'txn'],
  quarterly: ['quarter', 'date', 'time', 'trend'],
  daily: ['day', 'date', 'time', 'trend'],
  gross: ['grs', 'amt', 'amount'],
  net: ['amt', 'amount', 'nav'],
  fee: ['fees', 'mgmt', 'bps', 'amt'],
  fees: ['fee', 'mgmt', 'bps', 'amt'],
  subscription: ['sub', 'txn', 'transaction', 'flow'],
  subscriptions: ['sub', 'txn', 'transaction', 'flow'],
  redemption: ['red', 'txn', 'transaction', 'outflow'],
  redemptions: ['red', 'txn', 'transaction', 'outflow'],
  volume: ['amt', 'gross', 'total', 'txn', 'transaction'],
  strategy: ['strat', 'fnd', 'fund'],
  strategies: ['strat', 'fnd', 'fund'],
  institutional: ['inv_typ', 'investor', 'inv'],
  sovereign: ['inv_typ', 'investor', 'inv'],
  retail: ['inv_typ', 'investor', 'inv'],
};

function tokenizeQuestion(q: string): string[] {
  const base = q
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !STOP_WORDS.has(w));

  const expanded = new Set<string>(base);
  for (const w of base) {
    if (w.endsWith('s') && w.length > 3) expanded.add(w.slice(0, -1));
    const syns = SYNONYM_MAP[w];
    if (syns) syns.forEach((s) => expanded.add(s));
  }
  return Array.from(expanded);
}

function classifyIntent(q: string): QuestionIntent {
  const lower = q.toLowerCase();
  if (/\b(monthly|quarterly|daily|weekly|yearly|over time|trend|by month|by year|timeline|history)\b/.test(lower)) {
    return 'trend';
  }
  if (/\b(biggest|largest|top\s*\d*|highest|lowest|smallest|best|worst|rank|most)\b/.test(lower)) {
    return 'ranking';
  }
  if (/\b(compare|comparison|versus|vs\b|across|breakdown|by region|by strategy|by type|split)\b/.test(lower)) {
    return 'comparison';
  }
  if (/\b(total|sum|average|avg|count|how many|overall|summary)\b/.test(lower)) {
    return 'summary';
  }
  return 'lookup';
}

function questionNeedsMoney(q: string): boolean {
  return /\b(biggest|largest|top|total|sum|amount|gross|net|fee|fees|revenue|value|nav|aum|volume|spend|sales|balance|worth|investment|subscription|redemption)\b/i.test(
    q,
  );
}

function questionNeedsDate(q: string, intent: QuestionIntent): boolean {
  return (
    intent === 'trend' ||
    /\b(monthly|quarterly|daily|yearly|date|month|year|recent|latest|over time|202\d)\b/i.test(q)
  );
}

function buildSafeAdjacency(edges: SchemaJoinEdge[]): Map<string, Array<{ to: string; edge: SchemaJoinEdge }>> {
  const adj = new Map<string, Array<{ to: string; edge: SchemaJoinEdge }>>();
  for (const e of edges) {
    if (e.kind === 'trap') continue;
    const listA = adj.get(e.sourceTable) || [];
    listA.push({ to: e.targetTable, edge: e });
    adj.set(e.sourceTable, listA);

    const listB = adj.get(e.targetTable) || [];
    listB.push({ to: e.sourceTable, edge: e });
    adj.set(e.targetTable, listB);
  }
  return adj;
}

function findShortestSafePath(
  adj: Map<string, Array<{ to: string; edge: SchemaJoinEdge }>>,
  start: string,
  goal: string,
): { tables: string[]; edges: SchemaJoinEdge[] } | null {
  if (start === goal) return { tables: [start], edges: [] };
  const queue: Array<{ node: string; tables: string[]; edges: SchemaJoinEdge[] }> = [
    { node: start, tables: [start], edges: [] },
  ];
  const visited = new Set<string>([start]);

  while (queue.length > 0) {
    const curr = queue.shift()!;
    const neighbors = adj.get(curr.node) || [];
    for (const { to, edge } of neighbors) {
      if (visited.has(to)) continue;
      const nextTables = [...curr.tables, to];
      const nextEdges = [...curr.edges, edge];
      if (to === goal) return { tables: nextTables, edges: nextEdges };
      visited.add(to);
      queue.push({ node: to, tables: nextTables, edges: nextEdges });
    }
  }
  return null;
}

function pruneTableColumns(
  table: AnalyzedTable,
  tokens: string[],
  activeJoinCols: Set<string>,
  needsMoney: boolean,
  needsDate: boolean,
  matchedEnums: Array<{ table: string; column: string; value: string }>,
): { kept: string[]; pruned: string[] } {
  const kept = new Set<string>();
  const tokenSet = new Set(tokens);

  for (const col of table.columns) {
    const colUpper = col.name.toUpperCase();
    const colLower = col.name.toLowerCase();
    const colWords = `${colLower} ${col.decodedMeaning.toLowerCase()} ${col.nicknames.join(' ').toLowerCase()}`
      .split(/[^a-z0-9]+/)
      .filter(Boolean);

    // Always keep primary keys & active join keys
    if (col.isPrimaryKey || activeJoinCols.has(colUpper)) {
      kept.add(col.name);
      continue;
    }

    // Keep primary descriptive name column on master tables
    if (table.role === 'master' && col.role === 'name') {
      kept.add(col.name);
      continue;
    }

    // Keep matched enum filter columns
    if (matchedEnums.some((m) => m.table === table.name && m.column === col.name)) {
      kept.add(col.name);
      continue;
    }

    // Keep columns whose name/meaning/nicknames match question tokens
    if (colWords.some((w) => w.length >= 2 && tokenSet.has(w))) {
      kept.add(col.name);
      continue;
    }

    // Keep monetary/metric columns if question needs money
    if (needsMoney && col.role === 'money') {
      kept.add(col.name);
      continue;
    }

    // Keep analytical date columns (but drop generic audit timestamp DT_MAJ unless asked)
    if (
      needsDate &&
      (col.role === 'date' || col.role === 'text_date_warning') &&
      !/^DT_MAJ$|^UPDATED_AT$|^MODIFIED_AT$/i.test(col.name)
    ) {
      kept.add(col.name);
      continue;
    }
  }

  // Ensure at least 2 meaningful columns if table was selected
  if (kept.size < 2) {
    for (const col of table.columns.slice(0, 3)) {
      kept.add(col.name);
    }
  }

  const keptList = table.columns.filter((c) => kept.has(c.name)).map((c) => c.name);
  const prunedList = table.columns.filter((c) => !kept.has(c.name)).map((c) => c.name);
  return { kept: keptList, pruned: prunedList };
}

function buildStarterSql(
  schema: AnalyzedSchema,
  selectedTables: AnalyzedTable[],
  activeEdges: SchemaJoinEdge[],
  intent: QuestionIntent,
  dialect: SqlDialect,
  matchedEnums: Array<{ table: string; column: string; value: string }>,
  question: string,
): string {
  if (selectedTables.length === 0) {
    return '-- Select or load a schema to generate a verified starter query.';
  }

  const aliases = new Map<string, string>();
  const usedAliases = new Set<string>();
  for (const t of selectedTables) {
    let candidate = t.name
      .split('_')
      .map((p) => p[0] || '')
      .join('')
      .toLowerCase();
    if (!candidate || usedAliases.has(candidate)) {
      candidate = t.name.slice(0, 2).toLowerCase();
    }
    let idx = 2;
    while (usedAliases.has(candidate)) {
      candidate = `${candidate[0]}${idx++}`;
    }
    usedAliases.add(candidate);
    aliases.set(t.name, candidate);
  }

  // Order tables so Fact or primary Master comes first, then join connected tables in order
  const primaryFact = selectedTables.find((t) => t.role === 'fact');
  const primaryMaster = selectedTables.find((t) => t.role === 'master');
  const rootTable = primaryFact || primaryMaster || selectedTables[0];
  const rootAlias = aliases.get(rootTable.name)!;

  // Pick measure column
  const lowerQ = question.toLowerCase();
  let measureTable = primaryFact || rootTable;
  let measureCol: AnalyzedColumn | undefined;
  if (lowerQ.includes('nav') || lowerQ.includes('net asset')) {
    const navT = selectedTables.find((t) => t.columns.some((c) => /NAV_VAL/i.test(c.name)));
    if (navT) {
      measureTable = navT;
      measureCol = navT.columns.find((c) => /NAV_VAL/i.test(c.name));
    }
  }
  if (!measureCol && lowerQ.includes('fee')) {
    measureCol = measureTable.columns.find((c) => /FEE_AMT/i.test(c.name));
  }
  if (!measureCol) {
    measureCol =
      measureTable.columns.find((c) => c.role === 'money') ||
      measureTable.columns.find((c) => c.role === 'metric');
  }

  // Pick dimension / group-by columns
  const groupCols: Array<{ expr: string; label: string }> = [];
  if (primaryMaster) {
    const mAlias = aliases.get(primaryMaster.name)!;
    const nameCol =
      primaryMaster.columns.find((c) => c.role === 'name') ||
      primaryMaster.columns.find((c) => c.isPrimaryKey);
    if (nameCol) {
      groupCols.push({ expr: `${mAlias}.${nameCol.name}`, label: nameCol.name.toLowerCase() });
    }
    if (/\bby region\b/i.test(question)) {
      const regCol = primaryMaster.columns.find((c) => /REGION/i.test(c.name));
      if (regCol) groupCols.push({ expr: `${mAlias}.${regCol.name}`, label: 'region' });
    }
    if (/\bstrateg/i.test(question)) {
      const stratCol = primaryMaster.columns.find((c) => /STRAT/i.test(c.name));
      if (stratCol) groupCols.push({ expr: `${mAlias}.${stratCol.name}`, label: 'strategy' });
    }
  }

  // If trend intent, include month bucket from non-DT_MAJ date column
  if (intent === 'trend') {
    const dateOwner = primaryFact || rootTable;
    const dAlias = aliases.get(dateOwner.name)!;
    const dateCol = dateOwner.columns.find(
      (c) =>
        (c.role === 'date' || c.role === 'text_date_warning') &&
        !/^DT_MAJ$|^UPDATED_AT$/i.test(c.name),
    );
    if (dateCol) {
      const monthExpr = dateCol.isTextDateTrap
        ? `SUBSTR(${dAlias}.${dateCol.name}, 1, 6)`
        : dialect === 'SQL Server'
          ? `FORMAT(${dAlias}.${dateCol.name}, 'yyyy-MM')`
          : dialect === 'MySQL'
            ? `DATE_FORMAT(${dAlias}.${dateCol.name}, '%Y-%m')`
            : `STRFTIME(${dAlias}.${dateCol.name}, '%Y-%m')`;
      groupCols.unshift({ expr: monthExpr, label: 'period_ym' });
    }
  }

  // Build FROM + JOIN clauses following safe edges
  const joined = new Set<string>([rootTable.name]);
  const joinLines: string[] = [];
  let progressed = true;
  while (progressed && joined.size < selectedTables.length) {
    progressed = false;
    for (const edge of activeEdges) {
      if (joined.has(edge.sourceTable) && !joined.has(edge.targetTable)) {
        const sAlias = aliases.get(edge.sourceTable)!;
        const tAlias = aliases.get(edge.targetTable)!;
        joinLines.push(
          `JOIN ${edge.targetTable} ${tAlias} ON ${tAlias}.${edge.targetColumn} = ${sAlias}.${edge.sourceColumn}`,
        );
        joined.add(edge.targetTable);
        progressed = true;
      } else if (joined.has(edge.targetTable) && !joined.has(edge.sourceTable)) {
        const sAlias = aliases.get(edge.sourceTable)!;
        const tAlias = aliases.get(edge.targetTable)!;
        joinLines.push(
          `JOIN ${edge.sourceTable} ${sAlias} ON ${tAlias}.${edge.targetColumn} = ${sAlias}.${edge.sourceColumn}`,
        );
        joined.add(edge.sourceTable);
        progressed = true;
      }
    }
  }

  // WHERE clauses from matched enums (e.g. INV_TYP = 'INSTITUTIONAL', TXN_CD = 'SUB')
  const whereClauses: string[] = [];
  for (const m of matchedEnums) {
    const a = aliases.get(m.table);
    if (a) {
      whereClauses.push(`${a}.${m.column} = '${m.value}'`);
    }
  }
  if (lowerQ.includes('subscription') && selectedTables.some((t) => t.name === 'TXN_HIST')) {
    const a = aliases.get('TXN_HIST');
    if (a && !whereClauses.some((w) => w.includes('TXN_CD'))) {
      whereClauses.push(`${a}.TXN_CD = 'SUB'`);
    }
  }

  // SELECT list
  const selectParts: string[] = [];
  for (const g of groupCols) {
    selectParts.push(`${g.expr} AS ${g.label}`);
  }
  const mAlias = aliases.get(measureTable.name)!;
  if (measureCol) {
    selectParts.push(`ROUND(SUM(${mAlias}.${measureCol.name}), 2) AS total_${measureCol.name.toLowerCase()}`);
    if (lowerQ.includes('fee') && measureTable.columns.some((c) => c.name === 'FEE_AMT') && measureCol.name !== 'FEE_AMT') {
      selectParts.push(`ROUND(SUM(${mAlias}.FEE_AMT), 2) AS total_fees`);
    }
  } else {
    selectParts.push('COUNT(*) AS row_count');
  }

  const topPrefix = dialect === 'SQL Server' ? 'TOP 20 ' : '';
  const limitSuffix =
    dialect === 'SQL Server'
      ? ''
      : dialect === 'Oracle'
        ? '\nFETCH FIRST 20 ROWS ONLY'
        : '\nLIMIT 20';

  const lines: string[] = [];
  lines.push(`SELECT ${topPrefix}${selectParts.join(',\n       ')}`);
  lines.push(`FROM ${rootTable.name} ${rootAlias}`);
  lines.push(...joinLines);
  if (whereClauses.length > 0) {
    lines.push(`WHERE ${whereClauses.join('\n  AND ')}`);
  }
  if (groupCols.length > 0) {
    lines.push(`GROUP BY ${groupCols.map((g) => g.expr).join(', ')}`);
  }
  if (intent === 'trend' && groupCols.length > 0) {
    lines.push(`ORDER BY ${groupCols[0].label} ASC`);
  } else if (measureCol) {
    lines.push(`ORDER BY total_${measureCol.name.toLowerCase()} DESC`);
  }

  void schema;
  return `${lines.join('\n')}${limitSuffix};`;
}

export function planQuestion(
  schema: AnalyzedSchema,
  question: string,
  dialect: SqlDialect,
): QueryPlan {
  const cleanQ = (question || '').trim() || 'Show top records by total value';
  const lowerQ = cleanQ.toLowerCase();
  const tokens = tokenizeQuestion(cleanQ);
  const tokenSet = new Set(tokens);
  const intent = classifyIntent(cleanQ);
  const needsMoney = questionNeedsMoney(cleanQ);
  const needsDate = questionNeedsDate(cleanQ, intent);
  const steps: string[] = [];

  steps.push(`1. Intent classified as "${intent.toUpperCase()}" (${tokens.slice(0, 6).join(', ') || 'general'}).`);

  // Step 2-3: Score every table using names, decoded abbreviations, nicknames, columns, and enum hits
  const matchedEnums: Array<{ table: string; column: string; value: string }> = [];
  const rawScores = schema.tables.map((table) => {
    let score = 0;
    const reasons: string[] = [];

    const nameTokens = `${table.name.toLowerCase()} ${table.decodedMeaning.toLowerCase()} ${table.nicknames.join(' ').toLowerCase()}`
      .split(/[^a-z0-9]+/)
      .filter(Boolean);

    const directHits = new Set<string>();
    for (const nt of nameTokens) {
      if (nt.length >= 2 && tokenSet.has(nt)) {
        directHits.add(nt);
      }
    }
    if (directHits.size > 0) {
      const pts = directHits.size * 18;
      score += pts;
      reasons.push(`Table/nickname match: ${Array.from(directHits).join(', ')} (+${pts})`);
    }

    // Exact table name mention
    if (lowerQ.includes(table.name.toLowerCase())) {
      score += 45;
      reasons.push(`Explicit table mention (+45)`);
    }

    // Column & Enum matching
    let colHits = 0;
    for (const col of table.columns) {
      const colWords = `${col.name.toLowerCase()} ${col.decodedMeaning.toLowerCase()} ${col.nicknames.join(' ').toLowerCase()}`
        .split(/[^a-z0-9]+/)
        .filter(Boolean);
      const matchedColWords = colWords.filter((w) => w.length >= 3 && tokenSet.has(w));
      if (matchedColWords.length > 0) {
        colHits++;
        score += 10;
      }

      // Check enum values against question
      if (col.enumValues) {
        for (const ev of col.enumValues) {
          const evNorm = ev.toLowerCase().replace(/_/g, ' ');
          if (evNorm.length >= 3 && lowerQ.includes(evNorm)) {
            score += 24;
            reasons.push(`Enum hit ${col.name}='${ev}' (+24)`);
            if (!matchedEnums.some((m) => m.table === table.name && m.column === col.name && m.value === ev)) {
              matchedEnums.push({ table: table.name, column: col.name, value: ev });
            }
          }
        }
      }
    }
    if (colHits > 0) {
      reasons.push(`${colHits} matching column${colHits === 1 ? '' : 's'} (+${colHits * 10})`);
    }

    // Step 4: Penalize Shadow & Reference noise tables unless explicitly requested
    const explicitlyAskedShadow =
      lowerQ.includes(table.name.toLowerCase()) ||
      /\b(audit|history snapshot|historical changes|kyc history|parameter|config)\b/i.test(lowerQ);

    if (table.role === 'shadow' && !explicitlyAskedShadow) {
      score -= 45;
      reasons.push(`Shadow history penalty (-45; prefer ${table.shadowOf || 'master'})`);
    } else if (table.role === 'reference' && !explicitlyAskedShadow) {
      score -= 35;
      reasons.push('Reference/noise table penalty (-35)');
    }

    return { table, score, reasons };
  });

  rawScores.sort((a, b) => b.score - a.score);

  // Step 5: Seed selection
  const selectedSet = new Set<string>();
  const addedViaTraversal = new Set<string>();

  for (const item of rawScores) {
    if (item.score >= 16 && selectedSet.size < 3) {
      selectedSet.add(item.table.name);
    }
  }
  if (selectedSet.size === 0 && rawScores.length > 0) {
    const firstNonNoise = rawScores.find((r) => r.table.role !== 'shadow' && r.table.role !== 'reference');
    selectedSet.add((firstNonNoise || rawScores[0]).table.name);
  }

  // Filter out shadow if its master is already available and shadow wasn't explicitly named
  for (const tName of Array.from(selectedSet)) {
    const t = schema.tables.find((x) => x.name === tName);
    if (t?.role === 'shadow' && t.shadowOf && !lowerQ.includes(t.name.toLowerCase())) {
      selectedSet.delete(tName);
      selectedSet.add(t.shadowOf);
    }
  }

  steps.push(`2. Seed tables scored & selected: ${Array.from(selectedSet).join(', ')}.`);

  // Step 6: Completeness check & Safe Graph Traversal
  const adj = buildSafeAdjacency(schema.edges);
  let completenessNote: string | undefined;

  const hasMoneyInSelected = () =>
    Array.from(selectedSet).some((name) => {
      const t = schema.tables.find((x) => x.name === name);
      return t?.columns.some((c) => c.role === 'money' || c.role === 'metric');
    });

  if (needsMoney && !hasMoneyInSelected()) {
    // Find closest connected fact table with money column
    const candidateFacts = rawScores.filter(
      (r) =>
        !selectedSet.has(r.table.name) &&
        r.table.role === 'fact' &&
        r.table.columns.some((c) => c.role === 'money'),
    );

    let bestAddition: { tables: string[]; target: AnalyzedTable } | null = null;
    for (const seed of Array.from(selectedSet)) {
      for (const cand of candidateFacts) {
        const path = findShortestSafePath(adj, seed, cand.table.name);
        if (path) {
          bestAddition = { tables: path.tables, target: cand.table };
          break;
        }
      }
      if (bestAddition) break;
    }

    if (bestAddition) {
      for (const tName of bestAddition.tables) {
        if (!selectedSet.has(tName)) {
          selectedSet.add(tName);
          addedViaTraversal.add(tName);
        }
      }
      const moneyCol = bestAddition.target.columns.find((c) => c.role === 'money');
      completenessNote = `Completeness Check: Question asks for monetary totals, but seed table lacked a money column. Traversed safe join graph to include ${bestAddition.target.name}${moneyCol ? `.${moneyCol.name}` : ''}.`;
      steps.push(`3. ${completenessNote}`);
    }
  }

  if (needsDate) {
    const hasDateInSelected = Array.from(selectedSet).some((name) => {
      const t = schema.tables.find((x) => x.name === name);
      return t?.columns.some(
        (c) => (c.role === 'date' || c.role === 'text_date_warning') && !/^DT_MAJ$/i.test(c.name),
      );
    });
    if (!hasDateInSelected) {
      const dateFact = rawScores.find(
        (r) =>
          !selectedSet.has(r.table.name) &&
          r.table.role === 'fact' &&
          r.table.columns.some((c) => (c.role === 'date' || c.role === 'text_date_warning') && !/^DT_MAJ$/i.test(c.name)),
      );
      if (dateFact) {
        for (const seed of Array.from(selectedSet)) {
          const path = findShortestSafePath(adj, seed, dateFact.table.name);
          if (path) {
            path.tables.forEach((tn) => {
              if (!selectedSet.has(tn)) {
                selectedSet.add(tn);
                addedViaTraversal.add(tn);
              }
            });
            steps.push(`3b. Added ${dateFact.table.name} via safe join path to satisfy time-series date requirement.`);
            break;
          }
        }
      }
    }
  }

  // Step 7: Connect all selected tables via shortest safe join paths
  const selectedList = Array.from(selectedSet);
  const activeEdgesMap = new Map<string, SchemaJoinEdge>();
  for (let i = 0; i < selectedList.length; i++) {
    for (let j = i + 1; j < selectedList.length; j++) {
      const path = findShortestSafePath(adj, selectedList[i], selectedList[j]);
      if (path) {
        path.tables.forEach((tn) => {
          if (!selectedSet.has(tn)) {
            selectedSet.add(tn);
            addedViaTraversal.add(tn);
          }
        });
        path.edges.forEach((e) => activeEdgesMap.set(e.id, e));
      }
    }
  }

  const finalSelectedNames = Array.from(selectedSet);
  const activeEdges = Array.from(activeEdgesMap.values());
  const selectedTables = finalSelectedNames
    .map((n) => schema.tables.find((t) => t.name === n))
    .filter((t): t is AnalyzedTable => Boolean(t));

  steps.push(
    `4. Resolved ${activeEdges.length} verified/inferred join predicate${activeEdges.length === 1 ? '' : 's'} (excluded crimson fan-out traps).`,
  );

  // Collect relevant traps & shadow warnings touching selected tables
  const relevantTraps = schema.traps.filter((trap) =>
    trap.tables.some((t) => selectedSet.has(t)),
  );
  const avoidShadowTables = schema.tables
    .filter((t) => t.role === 'shadow' && t.shadowOf && selectedSet.has(t.shadowOf))
    .map((t) => ({ shadow: t.name, useInstead: t.shadowOf! }));

  // Step 8: Prune columns per selected table
  const activeJoinColsByTable = new Map<string, Set<string>>();
  for (const e of activeEdges) {
    const s = activeJoinColsByTable.get(e.sourceTable) || new Set<string>();
    s.add(e.sourceColumn.toUpperCase());
    activeJoinColsByTable.set(e.sourceTable, s);

    const t = activeJoinColsByTable.get(e.targetTable) || new Set<string>();
    t.add(e.targetColumn.toUpperCase());
    activeJoinColsByTable.set(e.targetTable, t);
  }

  const tableScores: PlannedTableScore[] = rawScores.map(({ table, score, reasons }) => {
    const isSel = selectedSet.has(table.name);
    const { kept, pruned } = isSel
      ? pruneTableColumns(
          table,
          tokens,
          activeJoinColsByTable.get(table.name) || new Set(),
          needsMoney,
          needsDate,
          matchedEnums,
        )
      : { kept: [], pruned: table.columns.map((c) => c.name) };

    return {
      tableName: table.name,
      score,
      reasons,
      selected: isSel,
      addedViaGraphTraversal: addedViaTraversal.has(table.name),
      keptColumns: kept,
      prunedColumns: pruned,
    };
  });

  // Estimate pruned schema brief tokens vs raw DDL tokens
  const prunedSchemaSnippet = selectedTables
    .map((t) => {
      const ts = tableScores.find((x) => x.tableName === t.name);
      const cols = t.columns.filter((c) => ts?.keptColumns.includes(c.name));
      return `${t.name}(${cols.map((c) => `${c.name}:${c.rawType}`).join(', ')})`;
    })
    .join('\n');

  const rawTokens = Math.max(1, schema.rawTokenEstimate || estimateTokens(schema.rawText));
  const briefTokens = Math.max(40, estimateTokens(prunedSchemaSnippet) + 85 + activeEdges.length * 14);
  const savingsPct = Math.max(0, Math.min(98, Math.round((1 - briefTokens / rawTokens) * 100)));

  steps.push(
    `5. Pruned ${schema.tables.length - selectedTables.length} irrelevant tables → ~${briefTokens} tokens (${savingsPct}% smaller than raw DDL).`,
  );

  // Step 9: Build deterministic starter SQL
  const starterSql = buildStarterSql(
    schema,
    selectedTables,
    activeEdges,
    intent,
    dialect,
    matchedEnums,
    cleanQ,
  );

  return {
    question: cleanQ,
    dialect,
    intent,
    selectedTables: finalSelectedNames,
    tableScores,
    activeEdges,
    relevantTraps,
    avoidShadowTables,
    matchedEnums,
    completenessNote,
    rawTokens,
    briefTokens,
    savingsPct,
    starterSql,
    plannerSteps: steps,
  };
}
