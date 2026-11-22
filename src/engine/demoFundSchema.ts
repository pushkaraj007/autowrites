import type { SqlDialect, UserNicknames } from './types.ts';

export const DEMO_FUND_DDL = `-- Legacy Institutional Fund Accounting Database (7 tables, intentional legacy traps)
-- Note: Zero declared FOREIGN KEY constraints, VARCHAR(8) dates, shadow INV_HIST table, shared REGION / DT_MAJ fan-out keys.

CREATE TABLE INV_MST (
  INV_ID INTEGER PRIMARY KEY,
  INV_NM VARCHAR(120) NOT NULL,
  INV_TYP VARCHAR(24) NOT NULL CHECK (INV_TYP IN ('INSTITUTIONAL', 'RETAIL', 'SOVEREIGN', 'FAMILY_OFFICE')),
  REGION VARCHAR(16) NOT NULL CHECK (REGION IN ('NA', 'EMEA', 'APAC', 'LATAM')),
  KYC_STAT VARCHAR(16) NOT NULL CHECK (KYC_STAT IN ('VERIFIED', 'PENDING', 'RESTRICTED')),
  DT_ONBRD VARCHAR(8) NOT NULL,
  DT_MAJ VARCHAR(8) NOT NULL
);

CREATE TABLE INV_HIST (
  HIST_ID INTEGER PRIMARY KEY,
  INV_ID INTEGER NOT NULL,
  INV_NM VARCHAR(120) NOT NULL,
  INV_TYP VARCHAR(24) NOT NULL,
  REGION VARCHAR(16) NOT NULL,
  KYC_STAT VARCHAR(16) NOT NULL,
  DT_EFF VARCHAR(8) NOT NULL,
  DT_MAJ VARCHAR(8) NOT NULL
);

CREATE TABLE FND_MST (
  FND_ID INTEGER PRIMARY KEY,
  FND_CD VARCHAR(16) NOT NULL,
  FND_NM VARCHAR(120) NOT NULL,
  FND_STRAT VARCHAR(32) NOT NULL CHECK (FND_STRAT IN ('GLOBAL_MACRO', 'CREDIT_OPP', 'QUANT_EQ', 'INFRA_DEBT')),
  FND_CCY VARCHAR(3) NOT NULL CHECK (FND_CCY IN ('USD', 'EUR', 'GBP', 'JPY')),
  REGION VARCHAR(16) NOT NULL,
  MGMT_FEE_BPS INTEGER NOT NULL,
  DT_MAJ VARCHAR(8) NOT NULL
);

CREATE TABLE TXN_HIST (
  TXN_ID INTEGER PRIMARY KEY,
  INV_ID INTEGER NOT NULL,
  FND_ID INTEGER NOT NULL,
  TXN_CD VARCHAR(8) NOT NULL CHECK (TXN_CD IN ('SUB', 'RED', 'DIV', 'FEE')),
  AMT_GRS DECIMAL(18, 2) NOT NULL,
  AMT_NET DECIMAL(18, 2) NOT NULL,
  FEE_AMT DECIMAL(18, 2) NOT NULL,
  REGION VARCHAR(16) NOT NULL,
  DT_TXN VARCHAR(8) NOT NULL,
  DT_MAJ VARCHAR(8) NOT NULL
);

CREATE TABLE NAV_HIST (
  NAV_ID INTEGER PRIMARY KEY,
  FND_ID INTEGER NOT NULL,
  DT_VAL VARCHAR(8) NOT NULL,
  NAV_VAL DECIMAL(18, 2) NOT NULL,
  SHARES_OUT DECIMAL(18, 4) NOT NULL,
  NAV_PER_SHR DECIMAL(12, 4) NOT NULL,
  DT_MAJ VARCHAR(8) NOT NULL
);

CREATE TABLE PARAM_REF (
  PRM_KEY VARCHAR(48) PRIMARY KEY,
  PRM_VAL VARCHAR(120) NOT NULL,
  PRM_GRP VARCHAR(32) NOT NULL,
  DT_MAJ VARCHAR(8) NOT NULL
);

CREATE TABLE AUDIT_LOG (
  AUD_ID INTEGER PRIMARY KEY,
  TBL_NM VARCHAR(48) NOT NULL,
  ACT_CD VARCHAR(16) NOT NULL CHECK (ACT_CD IN ('INSERT', 'UPDATE', 'DELETE', 'BATCH')),
  USR_ID VARCHAR(48) NOT NULL,
  DT_MAJ VARCHAR(8) NOT NULL
);
`;

export const DEMO_FUND_SEED_SQL = `
INSERT INTO INV_MST VALUES
  (101, 'CalPERS Strategic Mandate', 'INSTITUTIONAL', 'NA', 'VERIFIED', '20210412', '20250301'),
  (102, 'Nordic Sovereign Reserve', 'SOVEREIGN', 'EMEA', 'VERIFIED', '20200918', '20250301'),
  (103, 'Temasek Core Allocation', 'SOVEREIGN', 'APAC', 'VERIFIED', '20220110', '20250301'),
  (104, 'Meridian Endowment Partners', 'INSTITUTIONAL', 'NA', 'VERIFIED', '20220622', '20250301'),
  (105, 'Vanguardia Family Holdings', 'FAMILY_OFFICE', 'LATAM', 'VERIFIED', '20230305', '20250301'),
  (106, 'Alpine Private Wealth', 'FAMILY_OFFICE', 'EMEA', 'VERIFIED', '20230814', '20250301'),
  (107, 'Kyoto Pension Trust', 'INSTITUTIONAL', 'APAC', 'VERIFIED', '20211130', '20250301'),
  (108, 'Horizon Direct Retail Pool', 'RETAIL', 'NA', 'PENDING', '20240219', '20250301');

INSERT INTO INV_HIST VALUES
  (1, 101, 'CalPERS Legacy Mandate', 'INSTITUTIONAL', 'NA', 'PENDING', '20210412', '20230101'),
  (2, 101, 'CalPERS Strategic Mandate', 'INSTITUTIONAL', 'NA', 'VERIFIED', '20230102', '20250301'),
  (3, 102, 'Nordic Sovereign Reserve', 'SOVEREIGN', 'EMEA', 'VERIFIED', '20200918', '20250301'),
  (4, 104, 'Meridian Endowment', 'INSTITUTIONAL', 'NA', 'VERIFIED', '20220622', '20240501'),
  (5, 104, 'Meridian Endowment Partners', 'INSTITUTIONAL', 'NA', 'VERIFIED', '20240502', '20250301');

INSERT INTO FND_MST VALUES
  (10, 'GMAC-1', 'Global Macro Alpha Fund I', 'GLOBAL_MACRO', 'USD', 'NA', 150, '20250301'),
  (20, 'CROP-2', 'European Credit Opportunities II', 'CREDIT_OPP', 'EUR', 'EMEA', 125, '20250301'),
  (30, 'QEQ-3', 'Asia-Pacific Quant Equity III', 'QUANT_EQ', 'USD', 'APAC', 175, '20250301'),
  (40, 'INFR-4', 'Core Infrastructure Debt IV', 'INFRA_DEBT', 'GBP', 'EMEA', 95, '20250301');

INSERT INTO TXN_HIST VALUES
  (9001, 101, 10, 'SUB', 38000000.00, 37905000.00, 95000.00, 'NA', '20241014', '20250301'),
  (9002, 102, 20, 'SUB', 52000000.00, 51870000.00, 130000.00, 'EMEA', '20241022', '20250301'),
  (9003, 103, 30, 'SUB', 46000000.00, 45885000.00, 115000.00, 'APAC', '20241108', '20250301'),
  (9004, 104, 10, 'SUB', 24000000.00, 23940000.00, 60000.00, 'NA', '20241119', '20250301'),
  (9005, 105, 40, 'SUB', 18500000.00, 18453750.00, 46250.00, 'LATAM', '20241126', '20250301'),
  (9006, 106, 20, 'SUB', 29000000.00, 28927500.00, 72500.00, 'EMEA', '20241205', '20250301'),
  (9007, 107, 30, 'SUB', 36000000.00, 35910000.00, 90000.00, 'APAC', '20241216', '20250301'),
  (9008, 101, 10, 'DIV', 4200000.00, 4200000.00, 0.00, 'NA', '20241228', '20250301'),
  (9009, 101, 10, 'SUB', 45000000.00, 44887500.00, 112500.00, 'NA', '20250115', '20250301'),
  (9010, 102, 20, 'SUB', 62000000.00, 61845000.00, 155000.00, 'EMEA', '20250120', '20250301'),
  (9011, 103, 30, 'SUB', 54000000.00, 53865000.00, 135000.00, 'APAC', '20250125', '20250301'),
  (9012, 107, 30, 'SUB', 41000000.00, 40897500.00, 102500.00, 'APAC', '20250128', '20250301'),
  (9013, 104, 10, 'SUB', 31000000.00, 30922500.00, 77500.00, 'NA', '20250205', '20250301'),
  (9014, 101, 30, 'SUB', 28000000.00, 27930000.00, 70000.00, 'NA', '20250210', '20250301'),
  (9015, 105, 10, 'SUB', 14500000.00, 14463750.00, 36250.00, 'LATAM', '20250214', '20250301'),
  (9016, 102, 40, 'SUB', 35000000.00, 34912500.00, 87500.00, 'EMEA', '20250218', '20250301'),
  (9017, 106, 40, 'SUB', 19000000.00, 18952500.00, 47500.00, 'EMEA', '20250221', '20250301'),
  (9018, 108, 10, 'SUB', 6800000.00, 6783000.00, 17000.00, 'NA', '20250226', '20250301'),
  (9019, 107, 10, 'DIV', 3250000.00, 3250000.00, 0.00, 'APAC', '20250301', '20250301'),
  (9020, 103, 10, 'SUB', 48000000.00, 47880000.00, 120000.00, 'APAC', '20250302', '20250302'),
  (9021, 104, 20, 'RED', -8500000.00, -8500000.00, 0.00, 'NA', '20250304', '20250304'),
  (9022, 102, 30, 'SUB', 42000000.00, 41895000.00, 105000.00, 'EMEA', '20250311', '20250311'),
  (9023, 105, 40, 'FEE', 1420000.00, 1420000.00, 1420000.00, 'LATAM', '20250318', '20250318'),
  (9024, 101, 40, 'SUB', 56000000.00, 55860000.00, 140000.00, 'NA', '20250324', '20250324');

INSERT INTO NAV_HIST VALUES
  (501, 10, '20241031', 98500000.00, 910000.0000, 108.2418, '20241101'),
  (502, 10, '20241130', 103200000.00, 945000.0000, 109.2063, '20241201'),
  (503, 10, '20241231', 108100000.00, 975000.0000, 110.8718, '20250101'),
  (504, 10, '20250131', 112400000.00, 1000000.0000, 112.4000, '20250201'),
  (505, 10, '20250228', 118950000.00, 1045000.0000, 113.8278, '20250301'),
  (506, 10, '20250331', 124600000.00, 1080000.0000, 115.3704, '20250401'),
  (507, 20, '20241031', 76400000.00, 740000.0000, 103.2432, '20241101'),
  (508, 20, '20241130', 79100000.00, 760000.0000, 104.0789, '20241201'),
  (509, 20, '20241231', 81900000.00, 785000.0000, 104.3312, '20250101'),
  (510, 20, '20250131', 84200000.00, 800000.0000, 105.2500, '20250201'),
  (511, 20, '20250228', 86750000.00, 815000.0000, 106.4417, '20250301'),
  (512, 20, '20250331', 89100000.00, 825000.0000, 108.0000, '20250401'),
  (513, 30, '20241031', 114800000.00, 1005000.0000, 114.2289, '20241101'),
  (514, 30, '20241130', 120500000.00, 1040000.0000, 115.8654, '20241201'),
  (515, 30, '20241231', 126400000.00, 1072000.0000, 117.9104, '20250101'),
  (516, 30, '20250131', 132000000.00, 1100000.0000, 120.0000, '20250201'),
  (517, 30, '20250228', 139800000.00, 1140000.0000, 122.6316, '20250301'),
  (518, 30, '20250331', 146200000.00, 1175000.0000, 124.4255, '20250401'),
  (519, 40, '20241031', 48200000.00, 475000.0000, 101.4737, '20241101'),
  (520, 40, '20241130', 50100000.00, 490000.0000, 102.2449, '20241201'),
  (521, 40, '20241231', 52050000.00, 505000.0000, 103.0693, '20250101'),
  (522, 40, '20250131', 54000000.00, 520000.0000, 103.8462, '20250201'),
  (523, 40, '20250228', 56100000.00, 535000.0000, 104.8598, '20250301'),
  (524, 40, '20250331', 58400000.00, 550000.0000, 106.1818, '20250401');

INSERT INTO PARAM_REF VALUES
  ('BASE_CCY', 'USD', 'REPORTING', '20250101'),
  ('CUTOFF_HR', '17:00', 'SETTLEMENT', '20250101'),
  ('NAV_FREQ', 'MONTHLY', 'VALUATION', '20250101');

INSERT INTO AUDIT_LOG VALUES
  (1, 'TXN_HIST', 'BATCH', 'ETL_NIGHTLY', '20250301'),
  (2, 'NAV_HIST', 'INSERT', 'VAL_ENGINE', '20250301'),
  (3, 'INV_MST', 'UPDATE', 'KYC_OPS', '20250301');
`;

export const DEFAULT_DEMO_NICKNAMES: UserNicknames = {
  tables: {
    INV_MST: ['clients', 'customers', 'investors', 'limited partners'],
    FND_MST: ['funds', 'vehicles', 'portfolios'],
    TXN_HIST: ['transactions', 'subscriptions', 'flows', 'trades'],
    NAV_HIST: ['nav', 'net asset value', 'valuations', 'aum'],
  },
  columns: {
    'INV_MST.INV_NM': ['client name', 'investor name'],
    'TXN_HIST.AMT_GRS': ['gross amount', 'investment volume', 'aum flow'],
    'NAV_HIST.NAV_VAL': ['net asset value', 'fund value'],
  },
};

export const DEMO_PRESET_QUESTIONS: ReadonlyArray<{ label: string; question: string }> = [
  {
    label: 'Biggest clients',
    question: 'Who are our biggest clients by total gross amount?',
  },
  {
    label: 'Monthly NAV by fund',
    question: 'Show monthly net asset value by fund over time',
  },
  {
    label: 'Institutional totals',
    question: 'Total gross amount and fees for institutional investors by region',
  },
  {
    label: 'Fund strategy breakdown',
    question: 'Compare subscription volume across fund strategies',
  },
];

export const INFORMATION_SCHEMA_SNIPPETS: Record<SqlDialect, string> = {
  PostgreSQL: `-- Run locally in psql / DBeaver — exports metadata JSON ONLY (zero row data)
SELECT json_agg(t) AS schema_catalog
FROM (
  SELECT
    c.table_name,
    c.column_name,
    c.data_type,
    (c.is_nullable = 'YES') AS nullable,
    EXISTS (
      SELECT 1 FROM information_schema.table_constraints tc
      JOIN information_schema.key_column_usage kcu
        ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
      WHERE tc.constraint_type = 'PRIMARY KEY'
        AND tc.table_schema = c.table_schema
        AND tc.table_name = c.table_name
        AND kcu.column_name = c.column_name
    ) AS is_pk
  FROM information_schema.columns c
  WHERE c.table_schema = 'public'
  ORDER BY c.table_name, c.ordinal_position
) t;`,
  MySQL: `-- Exports schema metadata JSON ONLY (zero row data)
SELECT JSON_ARRAYAGG(
  JSON_OBJECT(
    'table_name', TABLE_NAME,
    'column_name', COLUMN_NAME,
    'data_type', COLUMN_TYPE,
    'nullable', IS_NULLABLE = 'YES',
    'is_pk', COLUMN_KEY = 'PRI'
  )
) AS schema_catalog
FROM INFORMATION_SCHEMA.COLUMNS
WHERE TABLE_SCHEMA = DATABASE();`,
  'SQL Server': `-- Exports schema metadata JSON ONLY (zero row data)
SELECT
  c.TABLE_NAME AS table_name,
  c.COLUMN_NAME AS column_name,
  c.DATA_TYPE AS data_type,
  CASE WHEN c.IS_NULLABLE = 'YES' THEN CAST(1 AS BIT) ELSE CAST(0 AS BIT) END AS nullable,
  CASE WHEN pk.COLUMN_NAME IS NOT NULL THEN CAST(1 AS BIT) ELSE CAST(0 AS BIT) END AS is_pk
FROM INFORMATION_SCHEMA.COLUMNS c
LEFT JOIN (
  SELECT ku.TABLE_NAME, ku.COLUMN_NAME
  FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS tc
  JOIN INFORMATION_SCHEMA.KEY_COLUMN_USAGE ku ON tc.CONSTRAINT_NAME = ku.CONSTRAINT_NAME
  WHERE tc.CONSTRAINT_TYPE = 'PRIMARY KEY'
) pk ON pk.TABLE_NAME = c.TABLE_NAME AND pk.COLUMN_NAME = c.COLUMN_NAME
FOR JSON PATH;`,
  Oracle: `-- Exports schema metadata rows (export query result as JSON in SQL Developer)
SELECT
  c.TABLE_NAME AS table_name,
  c.COLUMN_NAME AS column_name,
  c.DATA_TYPE AS data_type,
  CASE WHEN c.NULLABLE = 'Y' THEN 1 ELSE 0 END AS nullable
FROM USER_TAB_COLUMNS c
ORDER BY c.TABLE_NAME, c.COLUMN_ID;`,
  DuckDB: `-- Exports local DuckDB metadata JSON ONLY (zero row data)
SELECT json_group_array(json_object(
  'table_name', table_name,
  'column_name', column_name,
  'data_type', data_type,
  'nullable', is_nullable = 'YES'
)) AS schema_catalog
FROM information_schema.columns
WHERE table_schema = 'main';`,
  Snowflake: `-- Exports Snowflake metadata JSON ONLY (zero row data)
SELECT ARRAY_AGG(OBJECT_CONSTRUCT(
  'table_name', TABLE_NAME,
  'column_name', COLUMN_NAME,
  'data_type', DATA_TYPE,
  'nullable', IS_NULLABLE = 'YES'
)) AS schema_catalog
FROM INFORMATION_SCHEMA.COLUMNS
WHERE TABLE_SCHEMA = CURRENT_SCHEMA();`,
};
