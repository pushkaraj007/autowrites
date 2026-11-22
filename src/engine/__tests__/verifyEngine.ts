import assert from 'node:assert/strict';
import { compileSchemaBrief } from '../briefCompiler.ts';
import { parseSchemaInput } from '../ddlParser.ts';
import { DEFAULT_DEMO_NICKNAMES, DEMO_FUND_DDL } from '../demoFundSchema.ts';
import { generateLocalTextToSql, suggestQuestionsForSchema } from '../localTextToSql.ts';
import { planQuestion } from '../queryPlanner.ts';
import { analyzeSchema } from '../schemaAnalyzer.ts';
import { parseSmartSheetMatrix } from '../smartTabularParser.ts';
import { validateSqlAgainstSchema } from '../sqlValidator.ts';

// 1. Parse 7-table Legacy Fund DB DDL
const parsed = parseSchemaInput(DEMO_FUND_DDL, 'Legacy Fund DB', 'demo');
assert.equal(parsed.tables.length, 7, 'Expected 7 tables parsed from Legacy Fund DDL');
const invMst = parsed.tables.find((t) => t.name === 'INV_MST');
assert.ok(invMst, 'INV_MST table must exist');
assert.deepEqual(
  invMst.columns.find((c) => c.name === 'INV_TYP')?.enumValues,
  ['INSTITUTIONAL', 'RETAIL', 'SOVEREIGN', 'FAMILY_OFFICE'],
  'CHECK IN enum values must be extracted',
);

// 2. Analyze Schema: Roles, Inferred Joins, Fan-Out Traps, Shadow Table, Text Dates
const analyzed = analyzeSchema(parsed, DEFAULT_DEMO_NICKNAMES);
assert.equal(analyzed.tables.find((t) => t.name === 'INV_HIST')?.role, 'shadow');
assert.equal(analyzed.tables.find((t) => t.name === 'INV_HIST')?.shadowOf, 'INV_MST');
assert.equal(analyzed.tables.find((t) => t.name === 'TXN_HIST')?.role, 'fact');
assert.equal(analyzed.tables.find((t) => t.name === 'PARAM_REF')?.role, 'reference');
assert.ok(
  analyzed.edges.some((e) => e.kind === 'inferred' && e.sourceTable === 'INV_MST' && e.targetTable === 'TXN_HIST'),
  'Must infer 1:N join INV_MST -> TXN_HIST via INV_ID',
);
assert.ok(
  analyzed.edges.some((e) => e.kind === 'trap' && (e.sourceColumn === 'REGION' || e.sourceColumn === 'DT_MAJ')),
  'Must detect crimson fan-out traps on REGION / DT_MAJ',
);
assert.ok(
  analyzed.traps.some((t) => t.kind === 'text-date'),
  'Must flag VARCHAR(8) text-stored dates',
);

// 3. Deterministic Planner: "Who are our biggest clients?" -> Completeness check pulls in TXN_HIST, avoids INV_HIST
const plan = planQuestion(analyzed, 'Who are our biggest clients?', 'PostgreSQL');
assert.equal(plan.intent, 'ranking');
assert.ok(plan.selectedTables.includes('INV_MST'), 'Should select INV_MST');
assert.ok(plan.selectedTables.includes('TXN_HIST'), 'Completeness check must pull in TXN_HIST for money measure');
assert.ok(!plan.selectedTables.includes('INV_HIST'), 'Must penalize and exclude INV_HIST shadow table');
assert.ok(plan.activeEdges.length >= 1, 'Must resolve safe join edge');
assert.ok(plan.savingsPct > 10, 'Brief should prune irrelevant tables & columns');

// 4. Brief Compiler
const brief = compileSchemaBrief(analyzed, plan);
assert.ok(brief.promptText.includes('DO NOT query shadow table `INV_HIST`'));
assert.ok(brief.promptText.includes('INV_MST.INV_ID = TXN_HIST.INV_ID'));

// 5. SQL AST Validator: Safe query passes, DROP fails, Fan-out JOIN fails, hallucinated table fails
const goodRes = validateSqlAgainstSchema(plan.starterSql, analyzed, 'PostgreSQL');
assert.equal(goodRes.readOnlySafe, true);
assert.equal(goodRes.valid, true, `Starter SQL should pass validation: ${JSON.stringify(goodRes.issues)}`);

const dropRes = validateSqlAgainstSchema('DROP TABLE INV_MST;', analyzed, 'PostgreSQL');
assert.equal(dropRes.readOnlySafe, false);
assert.equal(dropRes.valid, false);

const trapRes = validateSqlAgainstSchema(
  'SELECT i.INV_NM, SUM(t.AMT_GRS) FROM INV_MST i JOIN TXN_HIST t ON i.REGION = t.REGION GROUP BY i.INV_NM;',
  analyzed,
  'PostgreSQL',
);
assert.equal(trapRes.valid, false);
assert.ok(trapRes.issues.some((i) => i.code === 'FAN_OUT_JOIN'), 'Must block REGION fan-out join');

const hallucinatedRes = validateSqlAgainstSchema(
  'SELECT FAKE_COL FROM NON_EXISTENT_TBL;',
  analyzed,
  'PostgreSQL',
);
assert.equal(hallucinatedRes.valid, false);
assert.ok(hallucinatedRes.issues.some((i) => i.code === 'UNKNOWN_TABLE'));

// 6. Smart Excel / CSV Report Parser Test (exact replica of Comprehensive Fund AUM & Performance Tabular Report)
const fundReportMatrix: unknown[][] = [
  ['Comprehensive Fund AUM & Performance Tabular Report', '', '', '', '', '', '', '', '', '', '', ''],
  ['Schedule 1: Fund Master Summary • As of: 2025-01-15 | Generated: 2026-09-23 11:36 UTC', '', '', '', '', '', '', '', '', '', '', ''],
  ['', '', '', '', '', '', '', '', '', '', '', ''],
  ['FUND NAME', 'TOTAL FEE %', 'MGMT FEE PCT', 'PERF FEE PCT', 'TARGET RETURN', 'INCEPTION DATE', 'AUM (USD)', 'AUM USD', 'BASE CURRENCY', 'COMPANY NAME', 'FUND ID', 'FUND TYPE'],
  ['Amundi Euro Government Bond', '0.00%', '0.00%', '0.00%', '2', '2015-09-01 0:00:00', '12,000,000,000.00', '12000000000', 'EUR', 'Amundi Asset Management', 'F005', 'UCITS'],
  ['Vanguard US Treasury Bond Fund', '0.00%', '0.00%', '0.00%', '3.2', '2008-06-01 0:00:00', '8,200,000,000.00', '8200000000', 'USD', 'Vanguard Asset Management', 'F002', 'UCITS'],
  ['UBS Money Market Fund CHF', '0.00%', '0.00%', '0.00%', '1.5', '2000-01-15 0:00:00', '6,700,000,000.00', '6700000000', 'CHF', 'UBS Asset Management', 'F008', 'UCITS'],
  ['BlackRock Global High Yield Bond', '0.01%', '0.01%', '0.00%', '5.5', '2012-04-01 0:00:00', '5,600,000,000.00', '5600000000', 'USD', 'BlackRock Fund Managers', 'F004', 'UCITS'],
  ['Vanguard Global Equity Fund', '0.01%', '0.01%', '0.00%', '8.5', '2005-03-15 0:00:00', '4,500,000,000.00', '4500000000', 'USD', 'Vanguard Asset Management', 'F001', 'UCITS'],
  ['BlackRock European Equity Fund', '0.16%', '0.01%', '0.15%', '7', '2010-01-20 0:00:00', '3,200,000,000.00', '3200000000', 'EUR', 'BlackRock Fund Managers', 'F003', 'UCITS'],
  ['UBS Global Real Estate Fund', '0.01%', '0.01%', '0.00%', '6', '2011-06-01 0:00:00', '2,400,000,000.00', '2400000000', 'USD', 'UBS Asset Management', 'F007', 'UCITS'],
  ['Amundi Asia Pacific Equity', '0.21%', '0.01%', '0.20%', '9', '2016-03-15 0:00:00', '1,800,000,000.00', '1800000000', 'USD', 'Amundi Asset Management', 'F006', 'UCITS'],
  ['Total — UCITS', '', '', '', '', '', '', '44,400,000,000.00', '', '', '', ''],
  ['Schroders Emerging Markets Debt', '0.01%', '0.01%', '0.00%', '6.5', '2014-02-01 0:00:00', '1,500,000,000.00', '1500000000', 'USD', 'Schroders Investment', 'F010', 'OEIC'],
  ['Schroders UK Opportunities', '0.11%', '0.01%', '0.10%', '7.5', '2003-11-01 0:00:00', '980,000,000.00', '980000000', 'GBP', 'Schroders Investment', 'F009', 'OEIC'],
  ['Total — OEIC', '', '', '', '', '', '', '2,480,000,000.00', '', '', '', ''],
  ['Grand Total', '', '', '', '', '', '', '#############', '', '', '', ''],
];

const smartFund = parseSmartSheetMatrix(fundReportMatrix, 'Schedule 1: Fund Master Summary');
assert.equal(smartFund.skippedTopRows, 3, 'Must skip 3 banner/blank rows above true header');
assert.equal(smartFund.reportTitle, 'Comprehensive Fund AUM & Performance Tabular Report');
assert.equal(smartFund.rowCount, 10, 'Must keep exactly 10 fund rows and exclude 3 subtotal/grand-total rows');
assert.deepEqual(smartFund.strippedSummaryRows, ['Total — UCITS', 'Total — OEIC', 'Grand Total']);
assert.equal(smartFund.columns.length, 12, 'Must extract all 12 real columns');
assert.ok(
  !smartFund.columns.some((c) => /^COLUMN_?\d+$/i.test(c.name)),
  'Must never fall back to generic column01 names',
);

const aumCol = smartFund.columns.find((c) => c.name === 'AUM_USD');
assert.ok(aumCol, 'AUM_USD column must exist');
assert.equal(aumCol.sqlType, 'DOUBLE');
assert.equal(aumCol.inferredUnit, 'currency');

const aumDupCol = smartFund.columns.find((c) => c.name === 'AUM_USD_2');
assert.ok(aumDupCol, 'Duplicate AUM USD column must be deduplicated cleanly');
assert.equal(aumDupCol.duplicateOf, 'AUM_USD', 'Must detect identical value duplicate column');

const totalFeeCol = smartFund.columns.find((c) => c.name === 'TOTAL_FEE_PCT');
assert.ok(totalFeeCol, 'TOTAL_FEE_PCT column must exist');
assert.equal(totalFeeCol.sqlType, 'DOUBLE');
assert.equal(totalFeeCol.inferredUnit, 'percent');

const inceptionCol = smartFund.columns.find((c) => c.name === 'INCEPTION_DATE');
assert.ok(inceptionCol, 'INCEPTION_DATE column must exist');
assert.equal(inceptionCol.sqlType, 'DATE');
assert.equal(inceptionCol.inferredUnit, 'date');

const aumIdx = smartFund.columns.findIndex((c) => c.name === 'AUM_USD');
const aumSum = smartFund.cleanedRows.reduce((acc, row) => acc + Number(row[aumIdx] || 0), 0);
assert.equal(aumSum, 46_880_000_000, 'Total AUM across 10 funds must equal $46.88B without double-counting subtotals');

const analyzedExcel = analyzeSchema({
  sourceName: 'Comprehensive_Fund_AUM_&_Performance_Tabular_Report.xlsx',
  sourceKind: 'file-upload',
  rawText: smartFund.ddl,
  tables: [smartFund.parsedTable],
  parseWarnings: [],
});
assert.equal(analyzedExcel.analysisMode, 'data-backed');
assert.equal(analyzedExcel.tables[0].columns.find((c) => c.name === 'FUND_ID')?.role, 'pk');
assert.equal(analyzedExcel.tables[0].columns.find((c) => c.name === 'AUM_USD')?.role, 'money');
assert.equal(analyzedExcel.tables[0].columns.find((c) => c.name === 'INCEPTION_DATE')?.role, 'date');
assert.equal(analyzedExcel.tables[0].columns.find((c) => c.name === 'INCEPTION_DATE')?.isTextDateTrap, false);

// 7. Verify Schema-Only (DDL) vs Data-Backed mode distinction
const ddlOnlyAnalyzed = analyzeSchema(
  parseSchemaInput('CREATE TABLE orders (order_id INT PRIMARY KEY, amount DECIMAL(12,2));', 'pasted.sql', 'ddl'),
);
assert.equal(ddlOnlyAnalyzed.analysisMode, 'schema-only');

// 8. Local Zero-LLM Text-to-SQL Engine Tests (Fuse.js + sql-formatter + node-sql-parser)
// 8a. Fuzzy typo tolerance ("avg mgmt fee by compny")
const fuzzyRes = generateLocalTextToSql(analyzedExcel, 'avg mgmt fee by compny', 'DuckDB');
assert.equal(fuzzyRes.validation.valid, true, `Fuzzy SQL must pass AST check: ${JSON.stringify(fuzzyRes.validation.issues)}`);
assert.match(fuzzyRes.sql, /AVG\(MGMT_FEE_PCT\)/i);
assert.match(fuzzyRes.sql, /GROUP BY\s+COMPANY_NAME/i);

// 8b. Multi-metric + grounded enum/sample filter + numeric threshold ("5B" / "2B") + Top N
const richRes = generateLocalTextToSql(
  analyzedExcel,
  'top 5 funds by total aum and avg total fee for UCITS with aum over 2B',
  'PostgreSQL',
);
assert.equal(richRes.validation.valid, true, `Rich SQL must pass AST check: ${JSON.stringify(richRes.validation.issues)}`);
assert.match(richRes.sql, /SUM\(AUM_USD\)/i);
assert.match(richRes.sql, /AVG\(TOTAL_FEE_PCT\)/i);
assert.match(richRes.sql, /FUND_TYPE\s*=\s*'UCITS'/i);
assert.match(richRes.sql, /AUM_USD\s*>\s*2000000000/i);
assert.match(richRes.sql, /LIMIT\s+5/i);

// 8c. Negation filter ("excluding OEIC")
const negRes = generateLocalTextToSql(analyzedExcel, 'total aum by company excluding OEIC', 'DuckDB');
assert.equal(negRes.validation.valid, true);
assert.match(negRes.sql, /FUND_TYPE\s*<>\s*'OEIC'/i);

// 8d. Manual table selection override (pinnedTables) with safe JOIN traversal
const pinnedRes = generateLocalTextToSql(
  analyzed,
  'top 3 funds by total nav',
  'PostgreSQL',
  ['FND_MST', 'NAV_HIST'],
);
assert.equal(pinnedRes.validation.valid, true, `Pinned join SQL must pass AST check: ${JSON.stringify(pinnedRes.validation.issues)}`);
assert.equal(pinnedRes.breakdown.pinnedByUser, true);
assert.match(pinnedRes.sql, /JOIN\s+NAV_HIST/i);
assert.match(pinnedRes.sql, /LIMIT\s+3/i);

// 8e. Dialect-specific limits (SQL Server TOP & Oracle FETCH FIRST)
const tsqlRes = generateLocalTextToSql(analyzedExcel, 'top 4 funds by total aum', 'SQL Server');
assert.match(tsqlRes.sql, /SELECT\s+TOP\s+4/i);
const oraRes = generateLocalTextToSql(analyzedExcel, 'top 4 funds by total aum', 'Oracle');
assert.match(oraRes.sql, /FETCH\s+FIRST\s+4\s+ROWS\s+ONLY/i);

// 8f. Cross-document UNION ALL comparison when 2 independent sheets are pinned
const multiDocAnalyzed = analyzeSchema({
  sourceName: 'Q1.csv + Q2.csv',
  sourceKind: 'file-upload',
  rawText: '',
  tables: [
    { ...smartFund.parsedTable, name: 'Q1_FUNDS' },
    { ...smartFund.parsedTable, name: 'Q2_FUNDS' },
  ],
  parseWarnings: [],
});
const unionRes = generateLocalTextToSql(
  multiDocAnalyzed,
  'compare total aum by fund type',
  'DuckDB',
  ['Q1_FUNDS', 'Q2_FUNDS'],
);
assert.match(unionRes.sql, /UNION ALL/i);
assert.match(unionRes.sql, /'Q1_FUNDS'/);
assert.match(unionRes.sql, /'Q2_FUNDS'/);

// 8g. Dynamic suggestions tailored to user's actual columns
const suggestions = suggestQuestionsForSchema(analyzedExcel);
assert.ok(suggestions.length >= 2, 'Should generate domain-specific suggestions for uploaded Excel');

console.log('PASS: All SchemaBrief engine unit assertions succeeded!');
console.log({
  tablesParsed: parsed.tables.length,
  edgesFound: analyzed.edges.length,
  trapsFound: analyzed.traps.length,
  selectedTables: plan.selectedTables,
  rawTokens: plan.rawTokens,
  briefTokens: brief.tokenEstimate,
  savingsPct: `${brief.savingsPct}%`,
  smartExcelRows: smartFund.rowCount,
  smartExcelSumUsd: aumSum,
  smartExcelStripped: smartFund.strippedSummaryRows,
  localTextToSqlVerified: true,
});
