export interface ParsedMarkdownTable {
  startIndex: number;
  endIndex: number;
  headers: string[];
  rows: string[][];
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim();
  const stripped = trimmed.replace(/^\|/, '').replace(/\|$/, '');
  return stripped.split('|').map((cell) => cell.trim());
}

function isSeparatorLine(line: string): boolean {
  const cells = splitTableRow(line);
  return (
    cells.length > 0 &&
    cells.every((cell) => /^:?-{2,}:?$/.test(cell.replace(/\s+/g, '')))
  );
}

/**
 * Finds and parses a GFM markdown table enclosing the given character offset in text, if any.
 */
export function findMarkdownTableAtCursor(
  markdown: string,
  cursorOffset: number,
): ParsedMarkdownTable | null {
  const lines = markdown.split('\n');
  let running = 0;
  let cursorLine = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const lineEnd = running + lines[i].length;
    if (cursorOffset <= lineEnd) {
      cursorLine = i;
      break;
    }
    running = lineEnd + 1;
    cursorLine = i;
  }

  const isTableLine = (idx: number) =>
    idx >= 0 && idx < lines.length && lines[idx].includes('|') && lines[idx].trim().length > 0;

  if (!isTableLine(cursorLine)) {
    return null;
  }

  let firstLine = cursorLine;
  while (firstLine > 0 && isTableLine(firstLine - 1)) {
    firstLine -= 1;
  }

  let lastLine = cursorLine;
  while (lastLine < lines.length - 1 && isTableLine(lastLine + 1)) {
    lastLine += 1;
  }

  if (lastLine - firstLine < 1 || !isSeparatorLine(lines[firstLine + 1])) {
    return null;
  }

  const headers = splitTableRow(lines[firstLine]);
  const colCount = Math.max(1, headers.length);
  const rows: string[][] = [];

  for (let i = firstLine + 2; i <= lastLine; i += 1) {
    const cells = splitTableRow(lines[i]);
    const padded = Array.from({ length: colCount }, (_, idx) => cells[idx] ?? '');
    rows.push(padded);
  }

  if (rows.length === 0) {
    rows.push(Array.from({ length: colCount }, () => ''));
  }

  let startIndex = 0;
  for (let i = 0; i < firstLine; i += 1) {
    startIndex += lines[i].length + 1;
  }

  let endIndex = startIndex;
  for (let i = firstLine; i <= lastLine; i += 1) {
    endIndex += lines[i].length + (i < lastLine ? 1 : 0);
  }

  return {
    startIndex,
    endIndex,
    headers,
    rows,
  };
}

function escapeCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
}

export function serializeMarkdownTable(
  headers: string[],
  rows: string[][],
): string {
  const safeHeaders = headers.map((h, idx) => escapeCell(h) || `Column ${idx + 1}`);
  const separator = safeHeaders.map(() => '---');
  const formatRow = (cells: string[]) => `| ${cells.join(' | ')} |`;

  const bodyLines = rows.map((row) =>
    formatRow(
      safeHeaders.map((_, idx) => escapeCell(row[idx] ?? '')),
    ),
  );

  return [formatRow(safeHeaders), formatRow(separator), ...bodyLines].join('\n');
}
