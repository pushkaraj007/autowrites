import type {
  AggOp,
  AutoDashboardData,
  ChartPayload,
  ColumnProfile,
  DuckDbQueryResult,
  TableProfile,
  VisualBuilderConfig,
} from './types.ts';

/**
 * Lightweight, synchronous in-memory mirror of the 7-table sample financial dataset.
 * Ensures Data & Charts renders real KPIs and Recharts graphs on frame 1 (0ms latency)
 * without forcing a heavy DuckDB-Wasm download on the Overview landing page, and acts
 * as an instant fallback while DuckDB-Wasm initializes in the background.
 */

interface DemoTxnRow {
  TXN_ID: number;
  INV_ID: number;
  FND_ID: number;
  TXN_CD: string;
  AMT_GRS: number;
  AMT_NET: number;
  FEE_AMT: number;
  REGION: string;
  DT_TXN: string;
  DT_MAJ: string;
}

interface DemoNavRow {
  NAV_ID: number;
  FND_ID: number;
  DT_VAL: string;
  NAV_VAL: number;
  SHARES_OUT: number;
  NAV_PER_SHR: number;
  DT_MAJ: string;
}

interface DemoInvRow {
  INV_ID: number;
  INV_NM: string;
  INV_TYP: string;
  REGION: string;
  KYC_STAT: string;
  DT_ONBRD: string;
  DT_MAJ: string;
}

interface DemoFndRow {
  FND_ID: number;
  FND_CD: string;
  FND_NM: string;
  FND_STRAT: string;
  FND_CCY: string;
  REGION: string;
  MGMT_FEE_BPS: number;
  DT_MAJ: string;
}

const DEMO_INV: DemoInvRow[] = [
  { INV_ID: 101, INV_NM: 'CalPERS Strategic Mandate', INV_TYP: 'INSTITUTIONAL', REGION: 'NA', KYC_STAT: 'VERIFIED', DT_ONBRD: '20210412', DT_MAJ: '20250301' },
  { INV_ID: 102, INV_NM: 'Nordic Sovereign Reserve', INV_TYP: 'SOVEREIGN', REGION: 'EMEA', KYC_STAT: 'VERIFIED', DT_ONBRD: '20200918', DT_MAJ: '20250301' },
  { INV_ID: 103, INV_NM: 'Temasek Core Allocation', INV_TYP: 'SOVEREIGN', REGION: 'APAC', KYC_STAT: 'VERIFIED', DT_ONBRD: '20220110', DT_MAJ: '20250301' },
  { INV_ID: 104, INV_NM: 'Meridian Endowment Partners', INV_TYP: 'INSTITUTIONAL', REGION: 'NA', KYC_STAT: 'VERIFIED', DT_ONBRD: '20220622', DT_MAJ: '20250301' },
  { INV_ID: 105, INV_NM: 'Vanguardia Family Holdings', INV_TYP: 'FAMILY_OFFICE', REGION: 'LATAM', KYC_STAT: 'VERIFIED', DT_ONBRD: '20230305', DT_MAJ: '20250301' },
  { INV_ID: 106, INV_NM: 'Alpine Private Wealth', INV_TYP: 'FAMILY_OFFICE', REGION: 'EMEA', KYC_STAT: 'VERIFIED', DT_ONBRD: '20230814', DT_MAJ: '20250301' },
  { INV_ID: 107, INV_NM: 'Kyoto Pension Trust', INV_TYP: 'INSTITUTIONAL', REGION: 'APAC', KYC_STAT: 'VERIFIED', DT_ONBRD: '20211130', DT_MAJ: '20250301' },
  { INV_ID: 108, INV_NM: 'Horizon Direct Retail Pool', INV_TYP: 'RETAIL', REGION: 'NA', KYC_STAT: 'PENDING', DT_ONBRD: '20240219', DT_MAJ: '20250301' },
];

const DEMO_FND: DemoFndRow[] = [
  { FND_ID: 10, FND_CD: 'GMAC-1', FND_NM: 'Global Macro Alpha Fund I', FND_STRAT: 'GLOBAL_MACRO', FND_CCY: 'USD', REGION: 'NA', MGMT_FEE_BPS: 150, DT_MAJ: '20250301' },
  { FND_ID: 20, FND_CD: 'CROP-2', FND_NM: 'European Credit Opportunities II', FND_STRAT: 'CREDIT_OPP', FND_CCY: 'EUR', REGION: 'EMEA', MGMT_FEE_BPS: 125, DT_MAJ: '20250301' },
  { FND_ID: 30, FND_CD: 'QEQ-3', FND_NM: 'Asia-Pacific Quant Equity III', FND_STRAT: 'QUANT_EQ', FND_CCY: 'USD', REGION: 'APAC', MGMT_FEE_BPS: 175, DT_MAJ: '20250301' },
  { FND_ID: 40, FND_CD: 'INFR-4', FND_NM: 'Core Infrastructure Debt IV', FND_STRAT: 'INFRA_DEBT', FND_CCY: 'GBP', REGION: 'EMEA', MGMT_FEE_BPS: 95, DT_MAJ: '20250301' },
];

const DEMO_TXN: DemoTxnRow[] = [
  { TXN_ID: 9001, INV_ID: 101, FND_ID: 10, TXN_CD: 'SUB', AMT_GRS: 38000000, AMT_NET: 37905000, FEE_AMT: 95000, REGION: 'NA', DT_TXN: '20241014', DT_MAJ: '20250301' },
  { TXN_ID: 9002, INV_ID: 102, FND_ID: 20, TXN_CD: 'SUB', AMT_GRS: 52000000, AMT_NET: 51870000, FEE_AMT: 130000, REGION: 'EMEA', DT_TXN: '20241022', DT_MAJ: '20250301' },
  { TXN_ID: 9003, INV_ID: 103, FND_ID: 30, TXN_CD: 'SUB', AMT_GRS: 46000000, AMT_NET: 45885000, FEE_AMT: 115000, REGION: 'APAC', DT_TXN: '20241108', DT_MAJ: '20250301' },
  { TXN_ID: 9004, INV_ID: 104, FND_ID: 10, TXN_CD: 'SUB', AMT_GRS: 24000000, AMT_NET: 23940000, FEE_AMT: 60000, REGION: 'NA', DT_TXN: '20241119', DT_MAJ: '20250301' },
  { TXN_ID: 9005, INV_ID: 105, FND_ID: 40, TXN_CD: 'SUB', AMT_GRS: 18500000, AMT_NET: 18453750, FEE_AMT: 46250, REGION: 'LATAM', DT_TXN: '20241126', DT_MAJ: '20250301' },
  { TXN_ID: 9006, INV_ID: 106, FND_ID: 20, TXN_CD: 'SUB', AMT_GRS: 29000000, AMT_NET: 28927500, FEE_AMT: 72500, REGION: 'EMEA', DT_TXN: '20241205', DT_MAJ: '20250301' },
  { TXN_ID: 9007, INV_ID: 107, FND_ID: 30, TXN_CD: 'SUB', AMT_GRS: 36000000, AMT_NET: 35910000, FEE_AMT: 90000, REGION: 'APAC', DT_TXN: '20241216', DT_MAJ: '20250301' },
  { TXN_ID: 9008, INV_ID: 101, FND_ID: 10, TXN_CD: 'DIV', AMT_GRS: 4200000, AMT_NET: 4200000, FEE_AMT: 0, REGION: 'NA', DT_TXN: '20241228', DT_MAJ: '20250301' },
  { TXN_ID: 9009, INV_ID: 101, FND_ID: 10, TXN_CD: 'SUB', AMT_GRS: 45000000, AMT_NET: 44887500, FEE_AMT: 112500, REGION: 'NA', DT_TXN: '20250115', DT_MAJ: '20250301' },
  { TXN_ID: 9010, INV_ID: 102, FND_ID: 20, TXN_CD: 'SUB', AMT_GRS: 62000000, AMT_NET: 61845000, FEE_AMT: 155000, REGION: 'EMEA', DT_TXN: '20250120', DT_MAJ: '20250301' },
  { TXN_ID: 9011, INV_ID: 103, FND_ID: 30, TXN_CD: 'SUB', AMT_GRS: 54000000, AMT_NET: 53865000, FEE_AMT: 135000, REGION: 'APAC', DT_TXN: '20250125', DT_MAJ: '20250301' },
  { TXN_ID: 9012, INV_ID: 107, FND_ID: 30, TXN_CD: 'SUB', AMT_GRS: 41000000, AMT_NET: 40897500, FEE_AMT: 102500, REGION: 'APAC', DT_TXN: '20250128', DT_MAJ: '20250301' },
  { TXN_ID: 9013, INV_ID: 104, FND_ID: 10, TXN_CD: 'SUB', AMT_GRS: 31000000, AMT_NET: 30922500, FEE_AMT: 77500, REGION: 'NA', DT_TXN: '20250205', DT_MAJ: '20250301' },
  { TXN_ID: 9014, INV_ID: 101, FND_ID: 30, TXN_CD: 'SUB', AMT_GRS: 28000000, AMT_NET: 27930000, FEE_AMT: 70000, REGION: 'NA', DT_TXN: '20250210', DT_MAJ: '20250301' },
  { TXN_ID: 9015, INV_ID: 105, FND_ID: 10, TXN_CD: 'SUB', AMT_GRS: 14500000, AMT_NET: 14463750, FEE_AMT: 36250, REGION: 'LATAM', DT_TXN: '20250214', DT_MAJ: '20250301' },
  { TXN_ID: 9016, INV_ID: 102, FND_ID: 40, TXN_CD: 'SUB', AMT_GRS: 35000000, AMT_NET: 34912500, FEE_AMT: 87500, REGION: 'EMEA', DT_TXN: '20250218', DT_MAJ: '20250301' },
  { TXN_ID: 9017, INV_ID: 106, FND_ID: 40, TXN_CD: 'SUB', AMT_GRS: 19000000, AMT_NET: 18952500, FEE_AMT: 47500, REGION: 'EMEA', DT_TXN: '20250221', DT_MAJ: '20250301' },
  { TXN_ID: 9018, INV_ID: 108, FND_ID: 10, TXN_CD: 'SUB', AMT_GRS: 6800000, AMT_NET: 6783000, FEE_AMT: 17000, REGION: 'NA', DT_TXN: '20250226', DT_MAJ: '20250301' },
  { TXN_ID: 9019, INV_ID: 107, FND_ID: 10, TXN_CD: 'DIV', AMT_GRS: 3250000, AMT_NET: 3250000, FEE_AMT: 0, REGION: 'APAC', DT_TXN: '20250301', DT_MAJ: '20250301' },
  { TXN_ID: 9020, INV_ID: 103, FND_ID: 10, TXN_CD: 'SUB', AMT_GRS: 48000000, AMT_NET: 47880000, FEE_AMT: 120000, REGION: 'APAC', DT_TXN: '20250302', DT_MAJ: '20250302' },
  { TXN_ID: 9021, INV_ID: 104, FND_ID: 20, TXN_CD: 'RED', AMT_GRS: -8500000, AMT_NET: -8500000, FEE_AMT: 0, REGION: 'NA', DT_TXN: '20250304', DT_MAJ: '20250304' },
  { TXN_ID: 9022, INV_ID: 102, FND_ID: 30, TXN_CD: 'SUB', AMT_GRS: 42000000, AMT_NET: 41895000, FEE_AMT: 105000, REGION: 'EMEA', DT_TXN: '20250311', DT_MAJ: '20250311' },
  { TXN_ID: 9023, INV_ID: 105, FND_ID: 40, TXN_CD: 'FEE', AMT_GRS: 1420000, AMT_NET: 1420000, FEE_AMT: 1420000, REGION: 'LATAM', DT_TXN: '20250318', DT_MAJ: '20250318' },
  { TXN_ID: 9024, INV_ID: 101, FND_ID: 40, TXN_CD: 'SUB', AMT_GRS: 56000000, AMT_NET: 55860000, FEE_AMT: 140000, REGION: 'NA', DT_TXN: '20250324', DT_MAJ: '20250324' },
];

const DEMO_NAV: DemoNavRow[] = [
  { NAV_ID: 501, FND_ID: 10, DT_VAL: '20241031', NAV_VAL: 98500000, SHARES_OUT: 910000, NAV_PER_SHR: 108.2418, DT_MAJ: '20241101' },
  { NAV_ID: 502, FND_ID: 10, DT_VAL: '20241130', NAV_VAL: 103200000, SHARES_OUT: 945000, NAV_PER_SHR: 109.2063, DT_MAJ: '20241201' },
  { NAV_ID: 503, FND_ID: 10, DT_VAL: '20241231', NAV_VAL: 108100000, SHARES_OUT: 975000, NAV_PER_SHR: 110.8718, DT_MAJ: '20250101' },
  { NAV_ID: 504, FND_ID: 10, DT_VAL: '20250131', NAV_VAL: 112400000, SHARES_OUT: 1000000, NAV_PER_SHR: 112.4, DT_MAJ: '20250201' },
  { NAV_ID: 505, FND_ID: 10, DT_VAL: '20250228', NAV_VAL: 118950000, SHARES_OUT: 1045000, NAV_PER_SHR: 113.8278, DT_MAJ: '20250301' },
  { NAV_ID: 506, FND_ID: 10, DT_VAL: '20250331', NAV_VAL: 124600000, SHARES_OUT: 1080000, NAV_PER_SHR: 115.3704, DT_MAJ: '20250401' },
  { NAV_ID: 507, FND_ID: 20, DT_VAL: '20241031', NAV_VAL: 76400000, SHARES_OUT: 740000, NAV_PER_SHR: 103.2432, DT_MAJ: '20241101' },
  { NAV_ID: 508, FND_ID: 20, DT_VAL: '20241130', NAV_VAL: 79100000, SHARES_OUT: 760000, NAV_PER_SHR: 104.0789, DT_MAJ: '20241201' },
  { NAV_ID: 509, FND_ID: 20, DT_VAL: '20241231', NAV_VAL: 81900000, SHARES_OUT: 785000, NAV_PER_SHR: 104.3312, DT_MAJ: '20250101' },
  { NAV_ID: 510, FND_ID: 20, DT_VAL: '20250131', NAV_VAL: 84200000, SHARES_OUT: 800000, NAV_PER_SHR: 105.25, DT_MAJ: '20250201' },
  { NAV_ID: 511, FND_ID: 20, DT_VAL: '20250228', NAV_VAL: 86750000, SHARES_OUT: 815000, NAV_PER_SHR: 106.4417, DT_MAJ: '20250301' },
  { NAV_ID: 512, FND_ID: 20, DT_VAL: '20250331', NAV_VAL: 89100000, SHARES_OUT: 825000, NAV_PER_SHR: 108.0, DT_MAJ: '20250401' },
  { NAV_ID: 513, FND_ID: 30, DT_VAL: '20241031', NAV_VAL: 114800000, SHARES_OUT: 1005000, NAV_PER_SHR: 114.2289, DT_MAJ: '20241101' },
  { NAV_ID: 514, FND_ID: 30, DT_VAL: '20241130', NAV_VAL: 120500000, SHARES_OUT: 1040000, NAV_PER_SHR: 115.8654, DT_MAJ: '20241201' },
  { NAV_ID: 515, FND_ID: 30, DT_VAL: '20241231', NAV_VAL: 126400000, SHARES_OUT: 1072000, NAV_PER_SHR: 117.9104, DT_MAJ: '20250101' },
  { NAV_ID: 516, FND_ID: 30, DT_VAL: '20250131', NAV_VAL: 132000000, SHARES_OUT: 1100000, NAV_PER_SHR: 120.0, DT_MAJ: '20250201' },
  { NAV_ID: 517, FND_ID: 30, DT_VAL: '20250228', NAV_VAL: 139800000, SHARES_OUT: 1140000, NAV_PER_SHR: 122.6316, DT_MAJ: '20250301' },
  { NAV_ID: 518, FND_ID: 30, DT_VAL: '20250331', NAV_VAL: 146200000, SHARES_OUT: 1175000, NAV_PER_SHR: 124.4255, DT_MAJ: '20250401' },
  { NAV_ID: 519, FND_ID: 40, DT_VAL: '20241031', NAV_VAL: 48200000, SHARES_OUT: 475000, NAV_PER_SHR: 101.4737, DT_MAJ: '20241101' },
  { NAV_ID: 520, FND_ID: 40, DT_VAL: '20241130', NAV_VAL: 50100000, SHARES_OUT: 490000, NAV_PER_SHR: 102.2449, DT_MAJ: '20241201' },
  { NAV_ID: 521, FND_ID: 40, DT_VAL: '20241231', NAV_VAL: 52050000, SHARES_OUT: 505000, NAV_PER_SHR: 103.0693, DT_MAJ: '20250101' },
  { NAV_ID: 522, FND_ID: 40, DT_VAL: '20250131', NAV_VAL: 54000000, SHARES_OUT: 520000, NAV_PER_SHR: 103.8462, DT_MAJ: '20250201' },
  { NAV_ID: 523, FND_ID: 40, DT_VAL: '20250228', NAV_VAL: 56100000, SHARES_OUT: 535000, NAV_PER_SHR: 104.8598, DT_MAJ: '20250301' },
  { NAV_ID: 524, FND_ID: 40, DT_VAL: '20250331', NAV_VAL: 58400000, SHARES_OUT: 550000, NAV_PER_SHR: 106.1818, DT_MAJ: '20250401' },
];

const DEMO_TABLES: Record<string, Array<Record<string, unknown>>> = {
  TXN_HIST: DEMO_TXN as unknown as Array<Record<string, unknown>>,
  NAV_HIST: DEMO_NAV as unknown as Array<Record<string, unknown>>,
  INV_MST: DEMO_INV as unknown as Array<Record<string, unknown>>,
  FND_MST: DEMO_FND as unknown as Array<Record<string, unknown>>,
  INV_HIST: [
    { HIST_ID: 1, INV_ID: 101, INV_NM: 'CalPERS Legacy Mandate', INV_TYP: 'INSTITUTIONAL', REGION: 'NA', KYC_STAT: 'PENDING', DT_EFF: '20210412', DT_MAJ: '20230101' },
    { HIST_ID: 2, INV_ID: 101, INV_NM: 'CalPERS Strategic Mandate', INV_TYP: 'INSTITUTIONAL', REGION: 'NA', KYC_STAT: 'VERIFIED', DT_EFF: '20230102', DT_MAJ: '20250301' },
    { HIST_ID: 3, INV_ID: 102, INV_NM: 'Nordic Sovereign Reserve', INV_TYP: 'SOVEREIGN', REGION: 'EMEA', KYC_STAT: 'VERIFIED', DT_EFF: '20200918', DT_MAJ: '20250301' },
    { HIST_ID: 4, INV_ID: 104, INV_NM: 'Meridian Endowment', INV_TYP: 'INSTITUTIONAL', REGION: 'NA', KYC_STAT: 'VERIFIED', DT_EFF: '20220622', DT_MAJ: '20240501' },
    { HIST_ID: 5, INV_ID: 104, INV_NM: 'Meridian Endowment Partners', INV_TYP: 'INSTITUTIONAL', REGION: 'NA', KYC_STAT: 'VERIFIED', DT_EFF: '20240502', DT_MAJ: '20250301' },
  ],
  PARAM_REF: [
    { PRM_KEY: 'BASE_CCY', PRM_VAL: 'USD', PRM_GRP: 'REPORTING', DT_MAJ: '20250101' },
    { PRM_KEY: 'CUTOFF_HR', PRM_VAL: '17:00', PRM_GRP: 'SETTLEMENT', DT_MAJ: '20250101' },
    { PRM_KEY: 'NAV_FREQ', PRM_VAL: 'MONTHLY', PRM_GRP: 'VALUATION', DT_MAJ: '20250101' },
  ],
  AUDIT_LOG: [
    { AUD_ID: 1, TBL_NM: 'TXN_HIST', ACT_CD: 'BATCH', USR_ID: 'ETL_NIGHTLY', DT_MAJ: '20250301' },
    { AUD_ID: 2, TBL_NM: 'NAV_HIST', ACT_CD: 'INSERT', USR_ID: 'VAL_ENGINE', DT_MAJ: '20250301' },
    { AUD_ID: 3, TBL_NM: 'INV_MST', ACT_CD: 'UPDATE', USR_ID: 'KYC_OPS', DT_MAJ: '20250301' },
  ],
};

function ymFromCompact(val: unknown): string {
  const s = String(val || '');
  return s.length >= 6 ? `${s.slice(0, 4)}-${s.slice(4, 6)}` : s;
}

function buildDemoProfile(tableName: string): TableProfile {
  const rows = DEMO_TABLES[tableName] || DEMO_TABLES.TXN_HIST;
  const cols = Object.keys(rows[0] || {});
  const colProfiles: ColumnProfile[] = cols.map((name) => {
    const sample = rows[0]?.[name];
    const isNum = typeof sample === 'number';
    const isId = /_ID$/i.test(name);
    const isDate = /^DT_/i.test(name);
    const distinct = new Set(rows.map((r) => r[name])).size;
    return {
      name,
      rawType: isNum ? (Number.isInteger(sample) ? 'INTEGER' : 'DECIMAL') : 'VARCHAR',
      kind: isDate
        ? 'date'
        : isId
          ? 'entity'
          : isNum
            ? 'measure'
            : distinct >= 2 && distinct <= 25
              ? 'dimension'
              : 'entity',
      approxUnique: distinct,
      nullPercentage: 0,
      min: String(rows[0]?.[name] ?? ''),
      max: String(rows[rows.length - 1]?.[name] ?? ''),
      isTextDate: isDate,
    };
  });

  const textDateCount = colProfiles.filter((c) => c.isTextDate).length;
  const healthScore = Math.max(70, 100 - textDateCount * 6);
  const healthIssues =
    textDateCount > 0
      ? [`${textDateCount} text-stored date column${textDateCount === 1 ? '' : 's'} (YYYYMMDD)`]
      : [];

  return {
    tableName,
    rowCount: rows.length,
    columns: colProfiles,
    healthScore,
    healthIssues,
    primaryMeasure: colProfiles.find((c) => c.kind === 'measure'),
    primaryDate: colProfiles.find((c) => c.kind === 'date' && c.name !== 'DT_MAJ'),
    primaryDimension: colProfiles.find((c) => c.kind === 'dimension'),
  };
}

export function getInstantDemoDashboard(tableName: string): AutoDashboardData {
  const safeName = DEMO_TABLES[tableName] ? tableName : 'TXN_HIST';
  const rows = DEMO_TABLES[safeName];
  const profile = buildDemoProfile(safeName);
  const fndNameById = new Map(DEMO_FND.map((f) => [f.FND_ID, f.FND_NM]));

  // Default rich view for TXN_HIST (auto-joined with FND_MST for Top Funds)
  if (safeName === 'TXN_HIST') {
    const totalGross = DEMO_TXN.reduce((s, r) => s + r.AMT_GRS, 0);
    const avgGross = Math.round((totalGross / DEMO_TXN.length) * 100) / 100;
    const totalFee = DEMO_TXN.reduce((s, r) => s + r.FEE_AMT, 0);
    const avgFee = Math.round((totalFee / DEMO_TXN.length) * 100) / 100;
    const activeFundIds = new Set(DEMO_TXN.map((r) => r.FND_ID));

    // Monthly Gross Amount Trend
    const byMonth = new Map<string, number>();
    for (const r of DEMO_TXN) {
      const m = ymFromCompact(r.DT_TXN);
      byMonth.set(m, Math.round(((byMonth.get(m) || 0) + r.AMT_GRS) * 100) / 100);
    }
    const trendRows = Array.from(byMonth.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([period, value]) => ({ period, value }));

    // Top Funds by Gross Volume (safe 1:N join TXN_HIST -> FND_MST)
    const byFund = new Map<string, number>();
    for (const r of DEMO_TXN) {
      const fn = fndNameById.get(r.FND_ID) || `Fund ${r.FND_ID}`;
      byFund.set(fn, Math.round(((byFund.get(fn) || 0) + r.AMT_GRS) * 100) / 100);
    }
    const fundRows = Array.from(byFund.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([category, value]) => ({ category, value }));

    return {
      profile,
      kpis: {
        totalRows: DEMO_TXN.length,
        totalRowsLabel: 'Total Transactions',
        primaryMetricLabel: 'Gross Volume',
        primaryMetricSum: totalGross,
        primaryMetricAvg: avgGross,
        secondaryMetricLabel: 'Average Fee',
        secondaryMetricValue: avgFee,
        secondaryMetricExpr: 'AVG(FEE_AMT)',
        activeEntitiesLabel: 'Active Funds',
        activeEntitiesCount: activeFundIds.size,
        isCurrency: true,
        healthScore: profile.healthScore,
        healthNote: `${profile.healthScore}% health · ${profile.healthIssues[0] || 'Clean types'}`,
      },
      trendChart: {
        id: 'demo-txn-trend',
        title: 'Monthly Gross Volume',
        subtitle: 'Sum of AMT_GRS by transaction month (Oct 2024 – Mar 2025)',
        chartKind: 'area',
        xKey: 'period',
        yKey: 'value',
        xLabel: 'Month',
        yLabel: 'Gross Volume',
        sql: `SELECT SUBSTR(DT_TXN, 1, 4) || '-' || SUBSTR(DT_TXN, 5, 2) AS period,\n       ROUND(SUM(AMT_GRS), 2) AS value\nFROM TXN_HIST\nGROUP BY 1\nORDER BY 1 ASC;`,
        result: { columns: ['period', 'value'], rows: trendRows, rowCount: trendRows.length, elapsedMs: 2 },
        isCurrency: true,
      },
      categoryChart: {
        id: 'demo-txn-funds',
        title: 'Top Funds by Gross Volume',
        subtitle: 'Joined TXN_HIST → FND_MST on FND_ID (1:N safe join)',
        chartKind: 'bar',
        xKey: 'category',
        yKey: 'value',
        xLabel: 'Fund',
        yLabel: 'Gross Volume',
        sql: `SELECT m.FND_NM AS category,\n       ROUND(SUM(f.AMT_GRS), 2) AS value\nFROM TXN_HIST f\nJOIN FND_MST m ON f.FND_ID = m.FND_ID\nGROUP BY 1\nORDER BY 2 DESC\nLIMIT 5;`,
        result: { columns: ['category', 'value'], rows: fundRows, rowCount: fundRows.length, elapsedMs: 2 },
        horizontal: true,
        isCurrency: true,
      },
      previewRows: {
        columns: Object.keys(DEMO_TXN[0]),
        rows: rows.slice(0, 50),
        rowCount: rows.length,
        elapsedMs: 1,
      },
    };
  }

  // NAV_HIST instant view
  if (safeName === 'NAV_HIST') {
    const totalNav = DEMO_NAV.reduce((s, r) => s + r.NAV_VAL, 0);
    const avgNav = Math.round((totalNav / DEMO_NAV.length) * 100) / 100;
    const byMonth = new Map<string, number>();
    for (const r of DEMO_NAV) {
      const m = ymFromCompact(r.DT_VAL);
      byMonth.set(m, Math.round(((byMonth.get(m) || 0) + r.NAV_VAL) * 100) / 100);
    }
    const trendRows = Array.from(byMonth.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([period, value]) => ({ period, value }));

    const latestByFund = new Map<string, number>();
    for (const r of DEMO_NAV.filter((x) => x.DT_VAL === '20250331')) {
      latestByFund.set(fndNameById.get(r.FND_ID) || `Fund ${r.FND_ID}`, r.NAV_VAL);
    }
    const fundRows = Array.from(latestByFund.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([category, value]) => ({ category, value }));

    return {
      profile,
      kpis: {
        totalRows: DEMO_NAV.length,
        primaryMetricLabel: 'Net Asset Value',
        primaryMetricSum: totalNav,
        primaryMetricAvg: avgNav,
        isCurrency: true,
        healthScore: profile.healthScore,
        healthNote: profile.healthIssues[0] || 'Clean types',
      },
      trendChart: {
        id: 'demo-nav-trend',
        title: 'Total Net Asset Value Over Time',
        subtitle: 'Combined fund NAV across all 4 vehicles by valuation month',
        chartKind: 'area',
        xKey: 'period',
        yKey: 'value',
        xLabel: 'Month',
        yLabel: 'NAV',
        sql: `SELECT SUBSTR(DT_VAL, 1, 4) || '-' || SUBSTR(DT_VAL, 5, 2) AS period,\n       ROUND(SUM(NAV_VAL), 2) AS value\nFROM NAV_HIST\nGROUP BY 1\nORDER BY 1 ASC;`,
        result: { columns: ['period', 'value'], rows: trendRows, rowCount: trendRows.length, elapsedMs: 2 },
        isCurrency: true,
      },
      categoryChart: {
        id: 'demo-nav-funds',
        title: 'Latest NAV by Fund (Mar 2025)',
        subtitle: 'Joined NAV_HIST → FND_MST on FND_ID',
        chartKind: 'bar',
        xKey: 'category',
        yKey: 'value',
        xLabel: 'Fund',
        yLabel: 'Net Asset Value',
        sql: `SELECT m.FND_NM AS category,\n       ROUND(SUM(f.NAV_VAL), 2) AS value\nFROM NAV_HIST f\nJOIN FND_MST m ON f.FND_ID = m.FND_ID\nWHERE f.DT_VAL = '20250331'\nGROUP BY 1\nORDER BY 2 DESC;`,
        result: { columns: ['category', 'value'], rows: fundRows, rowCount: fundRows.length, elapsedMs: 2 },
        horizontal: true,
        isCurrency: true,
      },
      previewRows: {
        columns: Object.keys(DEMO_NAV[0]),
        rows: rows.slice(0, 50),
        rowCount: rows.length,
        elapsedMs: 1,
      },
    };
  }

  // Generic instant view for INV_MST, FND_MST, INV_HIST, PARAM_REF, AUDIT_LOG
  const pm = profile.primaryMeasure;
  const pd = profile.primaryDimension;
  let sumVal: number | null = null;
  let avgVal: number | null = null;
  if (pm) {
    const nums = rows.map((r) => Number(r[pm.name] || 0));
    sumVal = Math.round(nums.reduce((a, b) => a + b, 0) * 100) / 100;
    avgVal = Math.round((sumVal / Math.max(1, nums.length)) * 100) / 100;
  }

  let catChart: ChartPayload | null = null;
  if (pd) {
    const grouped = new Map<string, number>();
    for (const r of rows) {
      const k = String(r[pd.name] ?? 'Unknown');
      const v = pm ? Number(r[pm.name] || 0) : 1;
      grouped.set(k, (grouped.get(k) || 0) + v);
    }
    const catRows = Array.from(grouped.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([category, value]) => ({ category, value }));
    catChart = {
      id: `demo-cat-${safeName}`,
      title: pm ? `${pm.name} by ${pd.name}` : `Records by ${pd.name}`,
      subtitle: `${safeName} · ${rows.length} rows`,
      chartKind: 'bar',
      xKey: 'category',
      yKey: 'value',
      xLabel: pd.name,
      yLabel: pm ? pm.name : 'Count',
      sql: `SELECT ${pd.name} AS category, ${pm ? `SUM(${pm.name})` : 'COUNT(*)'} AS value\nFROM ${safeName}\nGROUP BY 1\nORDER BY 2 DESC;`,
      result: { columns: ['category', 'value'], rows: catRows, rowCount: catRows.length, elapsedMs: 1 },
      horizontal: true,
      isCurrency: false,
    };
  }

  const previewResult: DuckDbQueryResult = {
    columns: Object.keys(rows[0] || {}),
    rows: rows.slice(0, 50),
    rowCount: rows.length,
    elapsedMs: 1,
  };

  return {
    profile,
    kpis: {
      totalRows: rows.length,
      primaryMetricLabel: pm ? pm.name : 'Total Rows',
      primaryMetricSum: sumVal,
      primaryMetricAvg: avgVal,
      isCurrency: false,
      healthScore: profile.healthScore,
      healthNote: profile.healthIssues[0] || 'Clean types across columns',
    },
    trendChart: null,
    categoryChart: catChart,
    previewRows: previewResult,
  };
}

/**
 * Synchronous fallback for the Visual Builder on the sample dataset while DuckDB-Wasm warms up.
 */
export function runInstantDemoBuilder(config: VisualBuilderConfig): ChartPayload | null {
  const rows = DEMO_TABLES[config.tableName];
  if (!rows || rows.length === 0) return null;

  const isDateX = /^DT_/i.test(config.xColumn);
  const filteredRows =
    config.filterColumn && config.filterValue
      ? rows.filter((r) => String(r[config.filterColumn!] ?? '') === config.filterValue)
      : rows;

  const buckets = new Map<string, number[]>();
  for (const r of filteredRows) {
    const rawX = r[config.xColumn];
    const xKey = isDateX ? ymFromCompact(rawX) : String(rawX ?? 'Unknown');
    const yVal = config.yColumn ? Number(r[config.yColumn] || 0) : 1;
    const arr = buckets.get(xKey) || [];
    arr.push(yVal);
    buckets.set(xKey, arr);
  }

  const aggFn = (vals: number[], op: AggOp): number => {
    if (op === 'COUNT' || vals.length === 0) return vals.length;
    if (op === 'MIN') return Math.round(Math.min(...vals) * 100) / 100;
    if (op === 'MAX') return Math.round(Math.max(...vals) * 100) / 100;
    const sum = vals.reduce((a, b) => a + b, 0);
    return Math.round((op === 'AVG' ? sum / Math.max(1, vals.length) : sum) * 100) / 100;
  };

  let outRows = Array.from(buckets.entries()).map(([x_val, vals]) => ({
    x_val,
    y_val: aggFn(vals, config.agg),
  }));

  if (config.sortBy === 'value-asc') {
    outRows.sort((a, b) => a.y_val - b.y_val);
  } else if (config.sortBy === 'label-asc' || (!config.sortBy && (isDateX || config.chartKind === 'line' || config.chartKind === 'area'))) {
    outRows.sort((a, b) => a.x_val.localeCompare(b.x_val));
  } else {
    outRows.sort((a, b) => b.y_val - a.y_val);
  }

  const maxRows = config.limit && config.limit > 0 ? config.limit : config.chartKind === 'pie' ? 8 : 40;
  outRows = outRows.slice(0, maxRows);

  const isCurrency = /AMT|NAV|FEE/i.test(config.yColumn);
  const yLabel =
    config.agg === 'COUNT' || !config.yColumn ? 'Row Count' : `${config.agg}(${config.yColumn})`;

  return {
    id: `instant-builder-${config.tableName}-${config.xColumn}-${config.yColumn}-${config.agg}-${config.chartKind}`,
    title: config.title?.trim() || `${yLabel} by ${config.xColumn}`,
    subtitle: `${config.tableName} · ${outRows.length} groups`,
    chartKind: config.chartKind,
    xKey: 'x_val',
    yKey: 'y_val',
    xLabel: config.xColumn,
    yLabel,
    sql: `SELECT ${isDateX ? `SUBSTR(${config.xColumn}, 1, 4) || '-' || SUBSTR(${config.xColumn}, 5, 2)` : config.xColumn} AS x_val,\n       ${config.agg === 'COUNT' || !config.yColumn ? 'COUNT(*)' : `ROUND(${config.agg}(${config.yColumn}), 2)`} AS y_val\nFROM ${config.tableName}${config.filterColumn && config.filterValue ? `\nWHERE CAST(${config.filterColumn} AS VARCHAR) = '${config.filterValue.replace(/'/g, "''")}'` : ''}\nGROUP BY 1\nORDER BY ${config.sortBy === 'value-asc' ? '2 ASC' : config.sortBy === 'label-asc' || isDateX ? '1 ASC' : '2 DESC'}\nLIMIT ${maxRows};`,
    result: { columns: ['x_val', 'y_val'], rows: outRows, rowCount: outRows.length, elapsedMs: 1 },
    horizontal: config.chartKind === 'horizontal-bar',
    isCurrency: config.agg !== 'COUNT' && isCurrency,
  };
}
