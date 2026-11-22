import type { ColumnSemanticUnit, ParsedColumn, ParsedTable } from './types.ts';

export type DateOrderPreference = 'ISO' | 'MDY' | 'DMY';

export interface SmartColumnMeta {
  name: string;
  displayLabel: string;
  sqlType: 'DATE' | 'BIGINT' | 'DOUBLE' | 'VARCHAR';
  inferredUnit: ColumnSemanticUnit;
  nullable: boolean;
  isUniqueKey: boolean;
  sampleValues: string[];
  distinctCount: number;
  nullCount: number;
  minValue?: string;
  maxValue?: string;
  duplicateOf?: string;
  detectedDateFormat?: DateOrderPreference;
}

export interface SmartParsedTable {
  tableName: string;
  reportTitle?: string;
  skippedTopRows: number;
  strippedSummaryRows: string[];
  ingestionNotes: string[];
  columns: SmartColumnMeta[];
  cleanedRows: Array<Array<string | number | null>>;
  rowCount: number;
  csvText: string;
  parsedTable: ParsedTable;
  ddl: string;
}

const EXCEL_ERROR_TOKENS = new Set([
  '#N/A',
  '#NA',
  '#DIV/0!',
  '#VALUE!',
  '#REF!',
  '#NAME?',
  '#NUM!',
  '#NULL!',
  'N/A',
  'NA',
  'NULL',
  'NONE',
  'NAN',
  '-',
  '—',
  '–',
]);

const SUMMARY_PREFIX_RX =
  /^(grand\s+total|sub[\s-]?total|overall\s+total|sum\s+total|total\s+all|all\s+total|total(?:\s*[—–\-:|(].*)?|summary(?:\s*[—–\-:|].*)?)$/i;

const FOOTNOTE_PREFIX_RX = /^(note:|notes:|source:|disclaimer:|prepared\s+by:|as\s+of:|\*)/i;

const CURRENCY_NAME_RX =
  /(?:^|_)(aum|amt|amount|usd|eur|gbp|chf|jpy|inr|price|cost|rev|revenue|sales|spend|budget|salary|balance|gross|net|profit|nav|value|val|acv|mrr|arr)(?:$|_)/i;

const PERCENT_NAME_RX =
  /(?:^|_)(pct|percent|percentage|bps|yield|return|margin|ratio|rate|discount)(?:$|_)|%/i;

const ID_NAME_RX =
  /(?:^|_)(id|code|cd|key|sku|uuid|guid|ticker|isin|cusip|zip|postal)(?:$|_)/i;

const MONTH_MAP: Record<string, string> = {
  jan: '01',
  january: '01',
  feb: '02',
  february: '02',
  mar: '03',
  march: '03',
  apr: '04',
  april: '04',
  may: '05',
  jun: '06',
  june: '06',
  jul: '07',
  july: '07',
  aug: '08',
  august: '08',
  sep: '09',
  sept: '09',
  september: '09',
  oct: '10',
  october: '10',
  nov: '11',
  november: '11',
  dec: '12',
  december: '12',
};

function cellToTrimmedString(cell: unknown): string {
  if (cell === null || cell === undefined) return '';
  if (cell instanceof Date && !Number.isNaN(cell.getTime())) {
    return cell.toISOString().slice(0, 10);
  }
  return String(cell).replace(/\u00A0/g, ' ').trim();
}

function isNullOrOverflowToken(raw: string): boolean {
  if (!raw) return true;
  if (/^#{4,}$/.test(raw)) return true; // Excel column-width overflow #######
  return EXCEL_ERROR_TOKENS.has(raw.toUpperCase());
}

/**
 * Parses a percentage string like "0.16%", "12.5%", "-2.4%" -> numeric percentage points (e.g. 0.16).
 */
function parsePercentString(raw: string): number | null {
  const m = raw.match(/^\(?([+-]?\d[\d,]*(?:\.\d+)?)\s*%\)?$/);
  if (!m) return null;
  const isParenNeg = raw.startsWith('(') && raw.endsWith(')');
  const num = Number(m[1].replace(/,/g, ''));
  if (!Number.isFinite(num)) return null;
  return isParenNeg ? -Math.abs(num) : num;
}

/**
 * Parses currency or comma-formatted numbers like "$12,000,000.00", "(450.25)", "8200000", "3.2".
 * Strictly preserves leading-zero strings like "01234" as VARCHAR (not numeric).
 */
function parseFormattedNumber(raw: string): { value: number; hadCurrencySymbol: boolean } | null {
  if (!raw) return null;
  if (raw.includes('%')) return null;
  if (/^\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(raw)) return null;

  let s = raw.trim();
  let negative = false;
  if (s.startsWith('(') && s.endsWith(')')) {
    negative = true;
    s = s.slice(1, -1).trim();
  }

  let hadCurrencySymbol = false;
  const ccyPrefix = s.match(/^(?:US\$|CA\$|AU\$|HK\$|[$€£¥₹]|(?:USD|EUR|GBP|CHF)\s+)/i);
  if (ccyPrefix) {
    hadCurrencySymbol = true;
    s = s.slice(ccyPrefix[0].length).trim();
  }
  const ccySuffix = s.match(/\s+(?:USD|EUR|GBP|CHF)$/i);
  if (ccySuffix) {
    hadCurrencySymbol = true;
    s = s.slice(0, -ccySuffix[0].length).trim();
  }

  if (s.startsWith('-')) {
    negative = !negative;
    s = s.slice(1).trim();
  } else if (s.startsWith('+')) {
    s = s.slice(1).trim();
  }

  if (!/^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/.test(s)) {
    return null;
  }

  // Guard against leading-zero codes like "00123" or ZIP codes "02138"
  if (/^0\d+/.test(s) && !s.startsWith('0.')) {
    return null;
  }

  const num = Number(s.replace(/,/g, ''));
  if (!Number.isFinite(num)) return null;
  return { value: negative ? -num : num, hadCurrencySymbol };
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function isValidCalendarDate(y: number, m: number, d: number): boolean {
  if (y < 1900 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/**
 * WHOLE-COLUMN DATE CONSENSUS SCANNER:
 * Inspects every slash/dash date in a column BEFORE parsing a single row so European DMY files
 * never silently flip between May 4 and April 15 row-by-row.
 */
function detectColumnDatePreference(nonNullRaw: string[]): DateOrderPreference {
  let isoCount = 0;
  let dmyEvidence = 0;
  let mdyEvidence = 0;

  for (const raw of nonNullRaw) {
    const s = raw.trim();
    if (/^\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(s)) {
      isoCount++;
      continue;
    }
    const slash = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?$/);
    if (slash) {
      const p1 = Number(slash[1]);
      const p2 = Number(slash[2]);
      if (p1 > 12 && p2 <= 12) dmyEvidence++;
      else if (p2 > 12 && p1 <= 12) mdyEvidence++;
    }
  }

  if (dmyEvidence > mdyEvidence) return 'DMY';
  if (mdyEvidence > dmyEvidence) return 'MDY';
  if (isoCount > 0 && dmyEvidence === 0 && mdyEvidence === 0) return 'ISO';
  return 'MDY';
}

/**
 * Parses a date string into ISO YYYY-MM-DD using the locked whole-column preference (ISO / MDY / DMY).
 */
function parseDateToIso(
  raw: string,
  allowCompactYyyymmdd = false,
  pref: DateOrderPreference = 'MDY',
): string | null {
  const s = raw.trim();
  if (!s) return null;

  // ISO YYYY-MM-DD or YYYY/MM/DD with optional time
  const iso = s.match(
    /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s]\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?Z?)?$/,
  );
  if (iso) {
    const y = Number(iso[1]);
    const m = Number(iso[2]);
    const d = Number(iso[3]);
    if (isValidCalendarDate(y, m, d)) return `${y}-${pad2(m)}-${pad2(d)}`;
    return null;
  }

  // DD-Mon-YYYY or DD Mon YYYY
  const dmyWord = s.match(/^(\d{1,2})[\s-]([A-Za-z]{3,9})[\s,-]+(\d{2,4})$/);
  if (dmyWord) {
    const d = Number(dmyWord[1]);
    const mStr = MONTH_MAP[dmyWord[2].toLowerCase()];
    let y = Number(dmyWord[3]);
    if (y < 100) y += y >= 50 ? 1900 : 2000;
    if (mStr && isValidCalendarDate(y, Number(mStr), d)) {
      return `${y}-${mStr}-${pad2(d)}`;
    }
  }

  // Mon DD, YYYY
  const mdyWord = s.match(/^([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(\d{4})$/);
  if (mdyWord) {
    const mStr = MONTH_MAP[mdyWord[1].toLowerCase()];
    const d = Number(mdyWord[2]);
    const y = Number(mdyWord[3]);
    if (mStr && isValidCalendarDate(y, Number(mStr), d)) {
      return `${y}-${mStr}-${pad2(d)}`;
    }
  }

  // MM/DD/YYYY or DD/MM/YYYY — strictly governed by whole-column consensus
  const slash = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?$/);
  if (slash) {
    const p1 = Number(slash[1]);
    const p2 = Number(slash[2]);
    let y = Number(slash[3]);
    if (y < 100) y += y >= 50 ? 1900 : 2000;
    const m = pref === 'DMY' ? p2 : p1;
    const d = pref === 'DMY' ? p1 : p2;
    if (isValidCalendarDate(y, m, d)) return `${y}-${pad2(m)}-${pad2(d)}`;
  }

  // Compact YYYYMMDD
  if (allowCompactYyyymmdd && /^\d{8}$/.test(s)) {
    const y = Number(s.slice(0, 4));
    const m = Number(s.slice(4, 6));
    const d = Number(s.slice(6, 8));
    if (isValidCalendarDate(y, m, d)) return `${y}-${pad2(m)}-${pad2(d)}`;
  }

  return null;
}

function isLikelyDataCell(raw: string): boolean {
  if (!raw || isNullOrOverflowToken(raw)) return false;
  if (parsePercentString(raw) !== null) return true;
  if (parseFormattedNumber(raw) !== null) return true;
  if (parseDateToIso(raw, false, 'MDY') !== null || parseDateToIso(raw, false, 'DMY') !== null) {
    return true;
  }
  if (/^[A-Z]{1,4}[-_]?\d{2,6}$/.test(raw)) return true;
  return false;
}

function isLikelyHeaderCell(raw: string): boolean {
  if (!raw) return false;
  if (raw.length > 52) return false;
  if (parsePercentString(raw) !== null) return false;
  if (parseFormattedNumber(raw) !== null) return false;
  if (parseDateToIso(raw, false, 'MDY') !== null) return false;
  return /[A-Za-z]/.test(raw);
}

function detectHeaderRowIndex(rows: string[][]): number {
  const scanLimit = Math.min(rows.length, 25);
  if (scanLimit === 0) return 0;

  let maxCols = 0;
  for (let i = 0; i < Math.min(rows.length, 60); i++) {
    const nonEmpty = rows[i].filter((c) => c.length > 0).length;
    if (nonEmpty > maxCols) maxCols = nonEmpty;
  }
  if (maxCols <= 1) return 0;

  let bestIdx = 0;
  let bestScore = -Infinity;

  for (let i = 0; i < scanLimit; i++) {
    const row = rows[i];
    const nonEmptyCells = row.filter((c) => c.length > 0);
    const width = nonEmptyCells.length;
    if (width === 0) continue;

    const widthRatio = width / maxCols;
    if (width < 2 || widthRatio < 0.5) continue;

    const headerLikeCount = nonEmptyCells.filter(isLikelyHeaderCell).length;
    const dataLikeCount = nonEmptyCells.filter(isLikelyDataCell).length;
    const headerRatio = headerLikeCount / width;
    const uniqueRatio = new Set(nonEmptyCells.map((c) => c.toLowerCase())).size / width;
    const avgLen = nonEmptyCells.reduce((s, c) => s + c.length, 0) / width;

    let dataRowsBelow = 0;
    let typedCellsBelow = 0;
    let totalCellsBelow = 0;
    for (let j = i + 1; j < Math.min(rows.length, i + 12) && dataRowsBelow < 5; j++) {
      const belowNonEmpty = rows[j].filter((c) => c.length > 0);
      if (belowNonEmpty.length >= Math.max(2, Math.floor(width * 0.5))) {
        dataRowsBelow++;
        totalCellsBelow += belowNonEmpty.length;
        typedCellsBelow += belowNonEmpty.filter(isLikelyDataCell).length;
      }
    }

    const belowDataRatio = totalCellsBelow > 0 ? typedCellsBelow / totalCellsBelow : 0;

    let score = 0;
    score += widthRatio * 45;
    score += headerRatio * 40;
    score -= (dataLikeCount / width) * 55;
    score += uniqueRatio * 15;
    if (avgLen <= 24) score += 10;
    else if (avgLen > 38) score -= 18;
    if (dataRowsBelow > 0) score += 18 + belowDataRatio * 22;
    score -= i * 0.6;

    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }

  return bestIdx;
}

function toCleanSqlIdentifier(rawHeader: string, colIndex: number): string {
  const expanded = rawHeader
    .replace(/%/g, ' PCT ')
    .replace(/\$/g, ' USD ')
    .replace(/€/g, ' EUR ')
    .replace(/£/g, ' GBP ')
    .replace(/&/g, ' AND ')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/_+/g, '_');

  if (!expanded) return `COLUMN_${colIndex + 1}`;
  const prefixed = /^[0-9]/.test(expanded) ? `COL_${expanded}` : expanded;
  return prefixed.toLowerCase().slice(0, 48);
}

function sanitizeTableIdentifier(name: string): string {
  const stem = name.replace(/\.[^.]+$/, '');
  const clean = stem
    .replace(/[^A-Za-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/_+/g, '_');
  const safe = /^[0-9]/.test(clean) ? `T_${clean}` : clean;
  return (safe || 'LOCAL_DATA').toUpperCase().slice(0, 48);
}

function isSummaryOrFootnoteRow(
  row: string[],
  activeColCount: number,
): { skip: boolean; label: string; kind: 'summary' | 'footnote' | 'blank' } {
  const nonEmpty: Array<{ idx: number; val: string }> = [];
  for (let i = 0; i < row.length; i++) {
    if (row[i].length > 0) nonEmpty.push({ idx: i, val: row[i] });
  }

  if (nonEmpty.length === 0) {
    return { skip: true, label: '', kind: 'blank' };
  }

  const firstVal = nonEmpty[0].val;

  if (SUMMARY_PREFIX_RX.test(firstVal)) {
    return { skip: true, label: firstVal, kind: 'summary' };
  }

  if (
    /\b(total|subtotal|sub-total|grand\s+total)\b/i.test(firstVal) &&
    nonEmpty.length <= Math.max(3, Math.floor(activeColCount * 0.45))
  ) {
    return { skip: true, label: firstVal, kind: 'summary' };
  }

  if (nonEmpty.length === 1 && FOOTNOTE_PREFIX_RX.test(firstVal)) {
    return { skip: true, label: firstVal, kind: 'footnote' };
  }

  return { skip: false, label: '', kind: 'blank' };
}

function escapeCsvCell(val: string | number | null): string {
  if (val === null || val === undefined) return '';
  const s = String(val);
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function parseDelimitedTextToMatrix(text: string, forcedDelimiter?: string): string[][] {
  const cleanText = text.replace(/^\uFEFF/, '');
  const linesSample = cleanText.split(/\r?\n/).slice(0, 12).filter((l) => l.trim().length > 0);
  let delimiter = forcedDelimiter || ',';
  if (!forcedDelimiter && linesSample.length > 0) {
    const scoreDelim = (d: string) =>
      linesSample.reduce((sum, line) => sum + (line.split(d).length - 1), 0);
    const candidates = [',', '\t', ';', '|'];
    candidates.sort((a, b) => scoreDelim(b) - scoreDelim(a));
    if (scoreDelim(candidates[0]) > 0) {
      delimiter = candidates[0];
    }
  }

  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < cleanText.length; i++) {
    const ch = cleanText[i];
    if (inQuotes) {
      if (ch === '"') {
        if (cleanText[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && cleanText[i + 1] === '\n') i++;
      row.push(field.trim());
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    rows.push(row);
  }

  return rows;
}

export function parseSmartSheetMatrix(
  rawMatrix: unknown[][],
  rawTableName: string,
): SmartParsedTable {
  const stringMatrix: string[][] = rawMatrix.map((row) =>
    Array.isArray(row) ? row.map(cellToTrimmedString) : [],
  );

  const headerIdx = detectHeaderRowIndex(stringMatrix);
  const topLines: string[] = [];
  for (let i = 0; i < headerIdx; i++) {
    const line = stringMatrix[i].filter(Boolean).join(' · ').trim();
    if (line) topLines.push(line);
  }

  const reportTitle = topLines[0] || undefined;
  const skippedTopRows = headerIdx;

  const rawHeaderRow = stringMatrix[headerIdx] || [];
  const dataCandidates = stringMatrix.slice(headerIdx + 1);

  const maxWidth = Math.max(
    rawHeaderRow.length,
    ...dataCandidates.slice(0, 100).map((r) => r.length),
    0,
  );

  const activeColIndices: number[] = [];
  for (let c = 0; c < maxWidth; c++) {
    const hdr = rawHeaderRow[c] || '';
    const hasAnyValue =
      hdr.length > 0 || dataCandidates.some((r) => (r[c] || '').length > 0);
    if (hasAnyValue) activeColIndices.push(c);
  }

  const usedNames = new Map<string, number>();
  const columnDefs = activeColIndices.map((srcIdx, pos) => {
    const displayLabel = rawHeaderRow[srcIdx] || `Column ${pos + 1}`;
    const baseName = toCleanSqlIdentifier(displayLabel, pos);
    const seen = usedNames.get(baseName) || 0;
    usedNames.set(baseName, seen + 1);
    const name = seen === 0 ? baseName : `${baseName}_${seen + 1}`;
    return { srcIdx, name, displayLabel };
  });

  const strippedSummaryRows: string[] = [];
  const keptRawRows: string[][] = [];
  let strippedFootnoteCount = 0;

  for (const r of dataCandidates) {
    const projected = activeColIndices.map((idx) => r[idx] || '');
    const check = isSummaryOrFootnoteRow(projected, activeColIndices.length);
    if (check.skip) {
      if (check.kind === 'summary' && check.label) {
        strippedSummaryRows.push(check.label);
      } else if (check.kind === 'footnote') {
        strippedFootnoteCount++;
      }
      continue;
    }
    keptRawRows.push(projected);
  }

  const rowCount = keptRawRows.length;
  const cleanedColumnArrays: Array<Array<string | number | null>> = [];
  const columns: SmartColumnMeta[] = [];
  const dateFormatNotes: string[] = [];

  for (let c = 0; c < columnDefs.length; c++) {
    const { name, displayLabel } = columnDefs[c];
    const rawVals = keptRawRows.map((r) => r[c] || '');
    const nonNullRaw = rawVals.filter((v) => !isNullOrOverflowToken(v));
    const nullCount = rowCount - nonNullRaw.length;

    const headerLooksDate =
      /(?:^|_)(date|dt|inception|created|updated|modified|timestamp|month|year|signup)(?:$|_)/i.test(
        name,
      );
    const headerLooksPercent = PERCENT_NAME_RX.test(name) || displayLabel.includes('%');
    const headerLooksCurrency = !headerLooksPercent && CURRENCY_NAME_RX.test(name);
    const headerLooksId = ID_NAME_RX.test(name);

    // Whole-column consensus for DMY vs MDY vs ISO before parsing any individual cell
    const colDatePref = detectColumnDatePreference(nonNullRaw);

    let percentMatches = 0;
    let numberMatches = 0;
    let integerMatches = 0;
    let currencySymbolCount = 0;
    let dateMatches = 0;
    let leadingZeroCount = 0;

    for (const v of nonNullRaw) {
      if (/^0\d+$/.test(v.trim())) leadingZeroCount++;
      if (parsePercentString(v) !== null) {
        percentMatches++;
        continue;
      }
      if (parseDateToIso(v, headerLooksDate, colDatePref) !== null) {
        dateMatches++;
      }
      const numParsed = parseFormattedNumber(v);
      if (numParsed !== null) {
        numberMatches++;
        if (Number.isInteger(numParsed.value) && Math.abs(numParsed.value) < 9e15) {
          integerMatches++;
        }
        if (numParsed.hadCurrencySymbol) currencySymbolCount++;
      }
    }

    const n = nonNullRaw.length;
    const threshold = n > 0 ? Math.ceil(n * 0.78) : 1;

    let sqlType: SmartColumnMeta['sqlType'] = 'VARCHAR';
    let inferredUnit: ColumnSemanticUnit = 'text';
    let detectedDateFormat: DateOrderPreference | undefined;
    const cleanedCol: Array<string | number | null> = new Array(rowCount).fill(null);

    if (n > 0 && percentMatches >= threshold) {
      sqlType = 'DOUBLE';
      inferredUnit = 'percent';
      for (let r = 0; r < rowCount; r++) {
        const raw = rawVals[r];
        if (isNullOrOverflowToken(raw)) continue;
        const p = parsePercentString(raw);
        if (p !== null) cleanedCol[r] = p;
        else {
          const num = parseFormattedNumber(raw);
          cleanedCol[r] = num ? num.value : null;
        }
      }
    } else if (
      n > 0 &&
      dateMatches >= threshold &&
      (dateMatches >= numberMatches || headerLooksDate)
    ) {
      sqlType = 'DATE';
      inferredUnit = 'date';
      detectedDateFormat = colDatePref;
      if (colDatePref !== 'ISO') {
        dateFormatNotes.push(`Parsed "${displayLabel}" consistently as ${colDatePref} dates.`);
      }
      for (let r = 0; r < rowCount; r++) {
        const raw = rawVals[r];
        if (isNullOrOverflowToken(raw)) continue;
        cleanedCol[r] = parseDateToIso(raw, headerLooksDate, colDatePref);
      }
    } else if (n > 0 && numberMatches >= threshold && leadingZeroCount === 0 && !/zip|postal/i.test(name)) {
      const allIntegers = integerMatches === numberMatches;
      sqlType = allIntegers && !headerLooksCurrency && !headerLooksPercent ? 'BIGINT' : 'DOUBLE';
      inferredUnit = headerLooksPercent
        ? 'percent'
        : currencySymbolCount > 0 || headerLooksCurrency
          ? 'currency'
          : headerLooksId
            ? 'id'
            : 'number';

      for (let r = 0; r < rowCount; r++) {
        const raw = rawVals[r];
        if (isNullOrOverflowToken(raw)) continue;
        const parsed = parseFormattedNumber(raw);
        cleanedCol[r] = parsed ? parsed.value : null;
      }
    } else {
      sqlType = 'VARCHAR';
      for (let r = 0; r < rowCount; r++) {
        const raw = rawVals[r];
        cleanedCol[r] = isNullOrOverflowToken(raw) ? null : raw;
      }
    }

    cleanedColumnArrays.push(cleanedCol);

    const nonNullCleaned = cleanedCol.filter((v): v is string | number => v !== null);
    const distinctSet = new Set(nonNullCleaned.map((v) => String(v)));
    const distinctCount = distinctSet.size;
    const isUniqueKey = rowCount > 0 && nullCount === 0 && distinctCount === rowCount;

    if (sqlType === 'VARCHAR') {
      if (isUniqueKey && headerLooksId) {
        inferredUnit = 'id';
      } else if (
        distinctCount >= 2 &&
        distinctCount <= Math.min(30, Math.max(2, Math.floor(rowCount * 0.75)))
      ) {
        inferredUnit = 'category';
      } else if (headerLooksId) {
        inferredUnit = 'id';
      } else {
        inferredUnit = 'text';
      }
    } else if (isUniqueKey && headerLooksId) {
      inferredUnit = 'id';
    }

    let minValue: string | undefined;
    let maxValue: string | undefined;
    if (sqlType === 'DOUBLE' || sqlType === 'BIGINT') {
      const nums = nonNullCleaned.filter((v): v is number => typeof v === 'number');
      if (nums.length > 0) {
        minValue = String(Math.min(...nums));
        maxValue = String(Math.max(...nums));
      }
    } else if (sqlType === 'DATE') {
      const sorted = nonNullCleaned.map(String).sort();
      if (sorted.length > 0) {
        minValue = sorted[0];
        maxValue = sorted[sorted.length - 1];
      }
    }

    // Keep up to 25 distinct sample values (fixes old 4-value truncation bug)
    const sampleValues = Array.from(distinctSet).slice(0, 25);

    columns.push({
      name,
      displayLabel,
      sqlType,
      inferredUnit,
      nullable: nullCount > 0,
      isUniqueKey,
      sampleValues,
      distinctCount,
      nullCount,
      minValue,
      maxValue,
      detectedDateFormat,
    });
  }

  // Detect exact value-duplicate columns
  const duplicateNotes: string[] = [];
  if (rowCount >= 2) {
    for (let i = 1; i < columns.length; i++) {
      for (let j = 0; j < i; j++) {
        if (columns[i].sqlType !== columns[j].sqlType) continue;
        const arrA = cleanedColumnArrays[j];
        const arrB = cleanedColumnArrays[i];
        let allEqual = true;
        for (let r = 0; r < rowCount; r++) {
          if (arrA[r] !== arrB[r]) {
            allEqual = false;
            break;
          }
        }
        if (allEqual) {
          columns[i].duplicateOf = columns[j].name;
          duplicateNotes.push(
            `Column "${columns[i].displayLabel}" has identical values to "${columns[j].displayLabel}".`,
          );
          break;
        }
      }
    }
  }

  const cleanedRows: Array<Array<string | number | null>> = [];
  for (let r = 0; r < rowCount; r++) {
    const rowOut: Array<string | number | null> = [];
    for (let c = 0; c < columns.length; c++) {
      rowOut.push(cleanedColumnArrays[c][r]);
    }
    cleanedRows.push(rowOut);
  }

  const csvLines = [
    columns.map((c) => escapeCsvCell(c.name)).join(','),
    ...cleanedRows.map((row) => row.map(escapeCsvCell).join(',')),
  ];
  const csvText = `${csvLines.join('\n')}\n`;

  const pkCandidate =
    columns.find((c) => c.isUniqueKey && ID_NAME_RX.test(c.name)) ||
    columns.find((c) => c.isUniqueKey && /^id$/i.test(c.name));
  const primaryKeys = pkCandidate ? [pkCandidate.name] : [];

  const tableName = sanitizeTableIdentifier(rawTableName);

  const ingestionNotes: string[] = [];
  if (skippedTopRows > 0) {
    ingestionNotes.push(
      reportTitle
        ? `Header detected on row ${headerIdx + 1} (skipped ${skippedTopRows} title/spacer row${skippedTopRows === 1 ? '' : 's'} under "${reportTitle}").`
        : `Header detected on row ${headerIdx + 1} (skipped ${skippedTopRows} spacer row${skippedTopRows === 1 ? '' : 's'}).`,
    );
  }
  if (strippedSummaryRows.length > 0) {
    ingestionNotes.push(
      `Excluded ${strippedSummaryRows.length} subtotal/grand-total row${strippedSummaryRows.length === 1 ? '' : 's'} (${strippedSummaryRows.slice(0, 4).join(', ')}) to prevent double-counting.`,
    );
  }
  if (strippedFootnoteCount > 0) {
    ingestionNotes.push(
      `Skipped ${strippedFootnoteCount} trailing footnote row${strippedFootnoteCount === 1 ? '' : 's'}.`,
    );
  }
  ingestionNotes.push(...dateFormatNotes, ...duplicateNotes);

  const parsedCols: ParsedColumn[] = columns.map((c) => ({
    name: c.name,
    displayLabel: c.displayLabel,
    rawType: c.sqlType,
    nullable: c.nullable,
    isPrimaryKey: primaryKeys.includes(c.name),
    enumValues:
      c.inferredUnit === 'category' && c.distinctCount <= 25 ? c.sampleValues : undefined,
    sampleValues: c.sampleValues,
    distinctCount: c.distinctCount,
    nullCount: c.nullCount,
    minValue: c.minValue,
    maxValue: c.maxValue,
    inferredUnit: c.inferredUnit,
    isUniqueKey: c.isUniqueKey,
    duplicateOf: c.duplicateOf,
  }));

  const parsedTable: ParsedTable = {
    name: tableName,
    columns: parsedCols,
    primaryKeys,
    foreignKeys: [],
    rowCountHint: rowCount,
    reportTitle,
    skippedTopRows,
    strippedSummaryRows,
    ingestionNotes,
  };

  const ddl = `CREATE TABLE ${tableName} (\n${parsedCols
    .map((c) => `  ${c.name} ${c.rawType}${c.isPrimaryKey ? ' PRIMARY KEY' : ''}`)
    .join(',\n')}\n);`;

  return {
    tableName,
    reportTitle,
    skippedTopRows,
    strippedSummaryRows,
    ingestionNotes,
    columns,
    cleanedRows,
    rowCount,
    csvText,
    parsedTable,
    ddl,
  };
}

export function parseSmartCsvText(
  csvText: string,
  tableName: string,
  forcedDelimiter?: string,
): SmartParsedTable {
  const matrix = parseDelimitedTextToMatrix(csvText, forcedDelimiter);
  return parseSmartSheetMatrix(matrix, tableName);
}
