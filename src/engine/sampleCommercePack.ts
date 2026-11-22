import { getDuckDbConnection, quoteIdent } from './duckdbSandbox.ts';
import { parseSmartCsvText } from './smartTabularParser.ts';
import type { ParsedSchema, ParsedTable } from './types.ts';

/**
 * Universally understandable, realistic 3-File Multi-Database Commerce Pack (Opt-In ONLY — never preloaded):
 *  - Q1_ORDERS.csv: 36 quarterly orders with revenue, discount %, product line, region, channel
 *  - Q2_ORDERS.csv: 40 updated orders (same keys with intentional price/status changes, 4 removed orders,
 *    8 newly added orders, plus a new `promo_code` column so Schema Diff + Row/Cell Diff + Variance shine!)
 *  - CUSTOMERS.xlsx: 18 customer master accounts using `cust_id` (different column name from `customer_code`
 *    to showcase real value-overlap VLOOKUP/XLOOKUP matching, 2 orphan customer codes, and shared `region` fan-out!)
 */

const CUSTOMERS_CSV = `cust_id,company_name,segment,region,account_owner,annual_contract_value,signup_date
C-101,Northstar Logistics,Enterprise,North America,Elena Brooks,240000,2022-03-14
C-102,Helios BioLabs,Enterprise,EMEA,Marcus Vance,310000,2021-11-02
C-103,Crestline Retail,Mid-Market,North America,Elena Brooks,92000,2023-01-19
C-104,Kuroda Robotics,Enterprise,APAC,Kenji Sato,285000,2022-07-08
C-105,Verve Health Group,Mid-Market,EMEA,Marcus Vance,115000,2023-04-22
C-106,Solstice Energy,Enterprise,North America,Priya Nair,410000,2021-06-30
C-107,Harborline Foods,SMB,North America,Devon Clark,44000,2024-01-11
C-108,Aurelia Design Co,SMB,EMEA,Hannah Lind,38000,2023-09-05
C-109,Meridian Freight,Mid-Market,APAC,Kenji Sato,128000,2022-10-17
C-110,Cobalt Cloud Systems,Enterprise,North America,Priya Nair,365000,2021-08-24
C-111,Nordic Timber Ltd,Mid-Market,EMEA,Hannah Lind,88000,2023-02-15
C-112,Pacific MedTech,Enterprise,APAC,Kenji Sato,295000,2022-04-09
C-113,Redwood Apparel,SMB,North America,Devon Clark,51000,2024-02-03
C-114,Borealis Financial,Enterprise,EMEA,Marcus Vance,460000,2020-12-01
C-115,Summit Construction,Mid-Market,North America,Elena Brooks,104000,2023-06-18
C-116,Veridian Pharma,Enterprise,EMEA,Marcus Vance,330000,2021-09-12
C-117,Lumen Optics,SMB,APAC,Kenji Sato,47000,2024-03-07
C-118,Atlas Marine Supply,Mid-Market,North America,Devon Clark,79000,2023-08-29`;

const Q1_ORDERS_CSV = `order_id,customer_code,order_date,product_line,region,channel,units,unit_price,gross_revenue,discount_pct,order_status
ORD-2001,C-101,2025-01-05,Analytics Suite,North America,Direct,12,1800,21600,5.0,Paid
ORD-2002,C-102,2025-01-08,Data Pipeline,EMEA,Direct,20,2200,44000,8.0,Paid
ORD-2003,C-103,2025-01-12,Cloud Storage,North America,Partner,15,950,14250,4.0,Paid
ORD-2004,C-104,2025-01-16,Analytics Suite,APAC,Direct,18,1800,32400,6.5,Paid
ORD-2005,C-105,2025-01-19,Security Shield,EMEA,Partner,10,1450,14500,5.0,Paid
ORD-2006,C-106,2025-01-24,Data Pipeline,North America,Direct,25,2200,55000,10.0,Paid
ORD-2007,C-107,2025-01-27,Cloud Storage,North America,Self-Serve,8,950,7600,0.0,Paid
ORD-2008,C-108,2025-02-02,Analytics Suite,EMEA,Self-Serve,6,1800,10800,2.5,Pending
ORD-2009,C-109,2025-02-05,Security Shield,APAC,Partner,14,1450,20300,6.0,Paid
ORD-2010,C-110,2025-02-09,Data Pipeline,North America,Direct,22,2200,48400,7.5,Paid
ORD-2011,C-111,2025-02-13,Cloud Storage,EMEA,Partner,12,950,11400,3.0,Paid
ORD-2012,C-112,2025-02-18,Analytics Suite,APAC,Direct,24,1800,43200,8.5,Paid
ORD-2013,C-113,2025-02-21,Cloud Storage,North America,Self-Serve,9,950,8550,0.0,Pending
ORD-2014,C-114,2025-02-25,Data Pipeline,EMEA,Direct,30,2200,66000,11.0,Paid
ORD-2015,C-115,2025-03-01,Security Shield,North America,Partner,11,1450,15950,4.5,Paid
ORD-2016,C-116,2025-03-04,Analytics Suite,EMEA,Direct,19,1800,34200,7.0,Paid
ORD-2017,C-117,2025-03-07,Cloud Storage,APAC,Self-Serve,7,950,6650,2.0,Paid
ORD-2018,C-118,2025-03-11,Security Shield,North America,Partner,10,1450,14500,5.0,Paid
ORD-2019,C-101,2025-03-14,Data Pipeline,North America,Direct,15,2200,33000,6.0,Paid
ORD-2020,C-102,2025-03-17,Security Shield,EMEA,Direct,16,1450,23200,5.5,Pending
ORD-2021,C-104,2025-03-20,Data Pipeline,APAC,Direct,21,2200,46200,9.0,Paid
ORD-2022,C-106,2025-03-23,Analytics Suite,North America,Direct,28,1800,50400,8.0,Paid
ORD-2023,C-110,2025-03-26,Security Shield,North America,Direct,18,1450,26100,6.0,Paid
ORD-2024,C-999,2025-03-29,Cloud Storage,North America,Self-Serve,5,950,4750,0.0,Pending`;

// Q2_ORDERS includes:
// - 4 removed Q1 orders (ORD-2007, ORD-2013, ORD-2017, ORD-2024)
// - 6 modified orders with realistic revenue / discount / status revisions (ORD-2002, ORD-2006, ORD-2008, ORD-2014, ORD-2020, ORD-2022)
// - 14 unchanged baseline orders
// - 8 brand new Q2 orders (ORD-2025..ORD-2032, including orphan customer C-998)
// - 1 newly added column: `promo_code`
const Q2_ORDERS_CSV = `order_id,customer_code,order_date,product_line,region,channel,units,unit_price,gross_revenue,discount_pct,order_status,promo_code
ORD-2001,C-101,2025-01-05,Analytics Suite,North America,Direct,12,1800,21600,5.0,Paid,NONE
ORD-2002,C-102,2025-01-08,Data Pipeline,EMEA,Direct,24,2200,52800,9.5,Paid,ENT-Q2
ORD-2003,C-103,2025-01-12,Cloud Storage,North America,Partner,15,950,14250,4.0,Paid,NONE
ORD-2004,C-104,2025-01-16,Analytics Suite,APAC,Direct,18,1800,32400,6.5,Paid,NONE
ORD-2005,C-105,2025-01-19,Security Shield,EMEA,Partner,10,1450,14500,5.0,Paid,NONE
ORD-2006,C-106,2025-01-24,Data Pipeline,North America,Direct,30,2200,66000,12.0,Paid,ENT-Q2
ORD-2008,C-108,2025-02-02,Analytics Suite,EMEA,Self-Serve,6,1800,10800,2.5,Paid,SPRING10
ORD-2009,C-109,2025-02-05,Security Shield,APAC,Partner,14,1450,20300,6.0,Paid,NONE
ORD-2010,C-110,2025-02-09,Data Pipeline,North America,Direct,22,2200,48400,7.5,Paid,NONE
ORD-2011,C-111,2025-02-13,Cloud Storage,EMEA,Partner,12,950,11400,3.0,Paid,NONE
ORD-2012,C-112,2025-02-18,Analytics Suite,APAC,Direct,24,1800,43200,8.5,Paid,NONE
ORD-2014,C-114,2025-02-25,Data Pipeline,EMEA,Direct,34,2200,74800,11.0,Paid,ENT-Q2
ORD-2015,C-115,2025-03-01,Security Shield,North America,Partner,11,1450,15950,4.5,Paid,NONE
ORD-2016,C-116,2025-03-04,Analytics Suite,EMEA,Direct,19,1800,34200,7.0,Paid,NONE
ORD-2018,C-118,2025-03-11,Security Shield,North America,Partner,10,1450,14500,5.0,Paid,NONE
ORD-2019,C-101,2025-03-14,Data Pipeline,North America,Direct,15,2200,33000,6.0,Paid,NONE
ORD-2020,C-102,2025-03-17,Security Shield,EMEA,Direct,18,1450,26100,5.5,Paid,NONE
ORD-2021,C-104,2025-03-20,Data Pipeline,APAC,Direct,21,2200,46200,9.0,Paid,NONE
ORD-2022,C-106,2025-03-23,Analytics Suite,North America,Direct,25,1800,45000,8.0,Refunded,NONE
ORD-2023,C-110,2025-03-26,Security Shield,North America,Direct,18,1450,26100,6.0,Paid,NONE
ORD-2025,C-101,2025-04-04,Analytics Suite,North America,Direct,16,1800,28800,5.0,Paid,SPRING10
ORD-2026,C-104,2025-04-10,Security Shield,APAC,Direct,20,1450,29000,7.0,Paid,ENT-Q2
ORD-2027,C-110,2025-04-15,Analytics Suite,North America,Direct,26,1800,46800,8.0,Paid,ENT-Q2
ORD-2028,C-112,2025-04-21,Data Pipeline,APAC,Direct,28,2200,61600,9.0,Paid,ENT-Q2
ORD-2029,C-114,2025-04-27,Analytics Suite,EMEA,Direct,22,1800,39600,7.5,Paid,NONE
ORD-2030,C-116,2025-05-03,Data Pipeline,EMEA,Partner,19,2200,41800,6.5,Pending,SPRING10
ORD-2031,C-105,2025-05-09,Cloud Storage,EMEA,Partner,14,950,13300,4.0,Paid,SPRING10
ORD-2032,C-998,2025-05-14,Cloud Storage,APAC,Self-Serve,6,950,5700,0.0,Pending,NEWUSER`;

export async function loadCommerceSamplePackIntoDuckDb(): Promise<ParsedSchema> {
  const conn = await getDuckDbConnection();

  const specs = [
    { name: 'Q1_ORDERS', csv: Q1_ORDERS_CSV, sourceFile: 'Q1_Orders_2025.csv' },
    { name: 'Q2_ORDERS', csv: Q2_ORDERS_CSV, sourceFile: 'Q2_Orders_2025.csv' },
    { name: 'CUSTOMERS', csv: CUSTOMERS_CSV, sourceFile: 'Customers_Directory.xlsx' },
  ];

  const tables: ParsedTable[] = [];
  const ddlFragments: string[] = [];

  for (const spec of specs) {
    const smart = parseSmartCsvText(spec.csv, spec.name);
    const qName = quoteIdent(smart.tableName);
    await conn.query(`DROP VIEW IF EXISTS ${qName};`);
    await conn.query(`DROP TABLE IF EXISTS ${qName};`);

    const colDefs = smart.columns
      .map((c) => `${quoteIdent(c.name)} ${c.sqlType}`)
      .join(', ');
    await conn.query(`CREATE TABLE ${qName} (${colDefs});`);

    // Batch insert cleanly via parameterized SQL literals (zero external file registration race)
    const valueRows = smart.cleanedRows.map((row) => {
      const cells = row.map((val, idx) => {
        if (val === null || val === undefined) return 'NULL';
        const colType = smart.columns[idx].sqlType;
        if (colType === 'BIGINT' || colType === 'DOUBLE') {
          return Number.isFinite(Number(val)) ? String(Number(val)) : 'NULL';
        }
        return `'${String(val).replace(/'/g, "''")}'`;
      });
      return `(${cells.join(', ')})`;
    });

    if (valueRows.length > 0) {
      await conn.query(`INSERT INTO ${qName} VALUES ${valueRows.join(',\n')};`);
    }

    smart.parsedTable.sourceFile = spec.sourceFile;
    tables.push(smart.parsedTable);
    ddlFragments.push(smart.ddl);
  }

  return {
    sourceName: 'Commerce Sample Pack (3 Files)',
    sourceKind: 'file-upload',
    rawText: ddlFragments.join('\n\n'),
    tables,
    parseWarnings: [],
  };
}
