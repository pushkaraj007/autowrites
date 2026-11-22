import type { ForeignKeyRef, ParsedColumn, ParsedSchema, ParsedTable } from './types.ts';

export function estimateTokens(text: string): number {
  if (!text) return 0;
  // ~3.6 chars per SQL/code token is closer to cl100k_base / Gemini tokenizer than 4.0
  return Math.max(1, Math.ceil(text.trim().length / 3.6));
}

function stripIdentifierQuotes(raw: string): string {
  const cleaned = raw.trim().replace(/^["`[\]]+|["`[\]]+$/g, '');
  // If schema-qualified like public.users or dbo.INV_MST, keep the table portion
  const parts = cleaned.split('.');
  return parts[parts.length - 1].replace(/^["`[\]]+|["`[\]]+$/g, '').trim();
}

function stripSqlComments(sql: string): string {
  let out = '';
  let i = 0;
  let inSingle = false;
  let inDouble = false;

  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];

    if (!inSingle && !inDouble) {
      if (ch === '-' && next === '-') {
        while (i < sql.length && sql[i] !== '\n') i++;
        continue;
      }
      if (ch === '/' && next === '*') {
        i += 2;
        while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) i++;
        i += 2;
        out += ' ';
        continue;
      }
    }

    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
    } else if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
    }

    out += ch;
    i++;
  }

  return out;
}

function splitTopLevelCommas(body: string): string[] {
  const parts: string[] = [];
  let current = '';
  let depth = 0;
  let inSingle = false;
  let inDouble = false;

  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
    } else if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
    } else if (!inSingle && !inDouble) {
      if (ch === '(') depth++;
      else if (ch === ')') depth = Math.max(0, depth - 1);
      else if (ch === ',' && depth === 0) {
        if (current.trim()) parts.push(current.trim());
        current = '';
        continue;
      }
    }
    current += ch;
  }

  if (current.trim()) parts.push(current.trim());
  return parts;
}

function extractCheckEnumValues(fragment: string): string[] | undefined {
  // Match CHECK (... IN ('A', 'B', 'C')) or ENUM('A', 'B')
  const enumMatch = fragment.match(/\bENUM\s*\(([^)]+)\)/i);
  const inMatch = fragment.match(/\bIN\s*\(([^)]+)\)/i);
  const rawList = enumMatch?.[1] || inMatch?.[1];
  if (!rawList) return undefined;

  const vals: string[] = [];
  const quoteRegex = /'([^']*)'|"([^"]*)"/g;
  let m: RegExpExecArray | null;
  while ((m = quoteRegex.exec(rawList)) !== null) {
    const val = (m[1] ?? m[2] ?? '').trim();
    if (val && !vals.includes(val)) vals.push(val);
  }
  return vals.length > 0 ? vals.slice(0, 24) : undefined;
}

function extractCreateTableBlocks(
  cleanSql: string,
): Array<{ schema?: string; tableName: string; body: string }> {
  const results: Array<{ schema?: string; tableName: string; body: string }> = [];
  const headerRegex =
    /CREATE\s+(?:OR\s+REPLACE\s+)?(?:TEMP(?:ORARY)?\s+|EXTERNAL\s+|UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?((?:["`[]?[A-Za-z0-9_$]+["`\]]?\.)?["`[]?[A-Za-z0-9_$]+["`\]]?)\s*\(/gi;

  let match: RegExpExecArray | null;
  while ((match = headerRegex.exec(cleanSql)) !== null) {
    const rawTableToken = match[1];
    const dotParts = rawTableToken.split('.');
    const schema = dotParts.length > 1 ? stripIdentifierQuotes(dotParts[0]) : undefined;
    const tableName = stripIdentifierQuotes(rawTableToken);

    let depth = 1;
    let i = headerRegex.lastIndex;
    let inSingle = false;
    let inDouble = false;

    while (i < cleanSql.length && depth > 0) {
      const ch = cleanSql[i];
      if (ch === "'" && !inDouble) inSingle = !inSingle;
      else if (ch === '"' && !inSingle) inDouble = !inDouble;
      else if (!inSingle && !inDouble) {
        if (ch === '(') depth++;
        else if (ch === ')') depth--;
      }
      i++;
    }

    if (depth === 0) {
      const body = cleanSql.slice(headerRegex.lastIndex, i - 1);
      results.push({ schema, tableName, body });
      headerRegex.lastIndex = i;
    }
  }

  return results;
}

function parseCatalogJson(rawInput: string, sourceName: string): ParsedSchema | null {
  const trimmed = rawInput.trim();
  if (!trimmed.startsWith('[') && !trimmed.startsWith('{')) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }

  const warnings: string[] = [];
  const tablesMap = new Map<string, ParsedTable>();

  // Case 1: { tables: [{ name, columns: [...] }] }
  if (
    parsed &&
    typeof parsed === 'object' &&
    !Array.isArray(parsed) &&
    Array.isArray((parsed as Record<string, unknown>).tables)
  ) {
    const rawTables = (parsed as { tables: unknown[] }).tables;
    for (const rt of rawTables) {
      if (!rt || typeof rt !== 'object') continue;
      const tObj = rt as Record<string, unknown>;
      const tName = stripIdentifierQuotes(String(tObj.name || tObj.table_name || ''));
      if (!tName) continue;

      const cols: ParsedColumn[] = [];
      const pks: string[] = [];
      const fks: ForeignKeyRef[] = [];

      if (Array.isArray(tObj.columns)) {
        for (const rc of tObj.columns) {
          if (!rc || typeof rc !== 'object') continue;
          const cObj = rc as Record<string, unknown>;
          const cName = stripIdentifierQuotes(String(cObj.name || cObj.column_name || ''));
          if (!cName) continue;
          const isPk = Boolean(cObj.isPrimaryKey ?? cObj.is_pk ?? cObj.pk);
          if (isPk && !pks.includes(cName)) pks.push(cName);
          cols.push({
            name: cName,
            rawType: String(cObj.rawType || cObj.data_type || cObj.type || 'TEXT').toUpperCase(),
            nullable: cObj.nullable !== false,
            isPrimaryKey: isPk,
            enumValues: Array.isArray(cObj.enumValues)
              ? cObj.enumValues.map((v) => String(v))
              : undefined,
          });
        }
      }

      if (Array.isArray(tObj.foreignKeys)) {
        for (const rfk of tObj.foreignKeys) {
          if (!rfk || typeof rfk !== 'object') continue;
          const fObj = rfk as Record<string, unknown>;
          const column = stripIdentifierQuotes(String(fObj.column || ''));
          const refTable = stripIdentifierQuotes(String(fObj.refTable || fObj.ref_table || ''));
          const refColumn = stripIdentifierQuotes(String(fObj.refColumn || fObj.ref_column || ''));
          if (column && refTable && refColumn) {
            fks.push({ column, refTable, refColumn });
          }
        }
      }

      tablesMap.set(tName, {
        name: tName,
        columns: cols,
        primaryKeys: pks,
        foreignKeys: fks,
      });
    }
  } else {
    // Case 2: INFORMATION_SCHEMA flat array or wrapped single-key object ({ schema_catalog: [...] })
    let rows: unknown[] = [];
    if (Array.isArray(parsed)) {
      rows = parsed;
    } else if (parsed && typeof parsed === 'object') {
      const firstArrayVal = Object.values(parsed as Record<string, unknown>).find((v) =>
        Array.isArray(v),
      );
      if (Array.isArray(firstArrayVal)) rows = firstArrayVal;
    }

    for (const item of rows) {
      if (!item || typeof item !== 'object') continue;
      const row = item as Record<string, unknown>;
      const tName = stripIdentifierQuotes(
        String(row.table_name || row.TABLE_NAME || row.table || ''),
      );
      const cName = stripIdentifierQuotes(
        String(row.column_name || row.COLUMN_NAME || row.column || ''),
      );
      if (!tName || !cName) continue;

      let table = tablesMap.get(tName);
      if (!table) {
        table = { name: tName, columns: [], primaryKeys: [], foreignKeys: [] };
        tablesMap.set(tName, table);
      }

      const rawType = String(row.data_type || row.DATA_TYPE || row.type || 'TEXT').toUpperCase();
      const isPk = Boolean(row.is_pk || row.IS_PK || row.column_key === 'PRI' || row.pk);
      const nullableRaw = row.nullable ?? row.is_nullable ?? row.IS_NULLABLE;
      const nullable =
        typeof nullableRaw === 'boolean'
          ? nullableRaw
          : String(nullableRaw || 'YES').toUpperCase() !== 'NO' &&
            String(nullableRaw || '1') !== '0';

      if (isPk && !table.primaryKeys.includes(cName)) {
        table.primaryKeys.push(cName);
      }

      if (!table.columns.some((c) => c.name.toLowerCase() === cName.toLowerCase())) {
        table.columns.push({
          name: cName,
          rawType,
          nullable,
          isPrimaryKey: isPk,
        });
      }

      const refTable = stripIdentifierQuotes(String(row.ref_table || row.referenced_table_name || ''));
      const refColumn = stripIdentifierQuotes(
        String(row.ref_column || row.referenced_column_name || ''),
      );
      if (refTable && refColumn) {
        table.foreignKeys.push({ column: cName, refTable, refColumn });
      }
    }
  }

  const tables = Array.from(tablesMap.values());
  if (tables.length === 0) return null;

  return {
    sourceName,
    sourceKind: 'catalog-json',
    rawText: rawInput,
    tables,
    parseWarnings: warnings,
  };
}

export function parseSchemaInput(
  rawInput: string,
  sourceName = 'Custom Schema',
  sourceKind: ParsedSchema['sourceKind'] = 'ddl',
): ParsedSchema {
  const warnings: string[] = [];
  const trimmed = (rawInput || '').trim();
  if (!trimmed) {
    return {
      sourceName,
      sourceKind,
      rawText: '',
      tables: [],
      parseWarnings: ['Paste CREATE TABLE DDL statements or INFORMATION_SCHEMA JSON to inspect.'],
    };
  }

  const maybeJson = parseCatalogJson(trimmed, sourceName);
  if (maybeJson) return maybeJson;

  const cleanSql = stripSqlComments(trimmed);
  const blocks = extractCreateTableBlocks(cleanSql);

  const tablesMap = new Map<string, ParsedTable>();

  for (const block of blocks) {
    const columns: ParsedColumn[] = [];
    const primaryKeys: string[] = [];
    const foreignKeys: ForeignKeyRef[] = [];
    const tableChecks: string[] = [];

    const items = splitTopLevelCommas(block.body);
    for (const item of items) {
      const upper = item.trim().toUpperCase();

      // Table-level CONSTRAINT ... PRIMARY KEY / FOREIGN KEY / CHECK / UNIQUE
      if (/^(?:CONSTRAINT\s+["`[]?[A-Za-z0-9_$]+["`\]]?\s+)?PRIMARY\s+KEY\b/i.test(item)) {
        const pkMatch = item.match(/PRIMARY\s+KEY\s*\(([^)]+)\)/i);
        if (pkMatch) {
          for (const col of pkMatch[1].split(',')) {
            const cleanCol = stripIdentifierQuotes(col.replace(/\b(?:ASC|DESC)\b/gi, ''));
            if (cleanCol && !primaryKeys.includes(cleanCol)) primaryKeys.push(cleanCol);
          }
        }
        continue;
      }

      if (/^(?:CONSTRAINT\s+["`[]?[A-Za-z0-9_$]+["`\]]?\s+)?FOREIGN\s+KEY\b/i.test(item)) {
        const fkMatch = item.match(
          /FOREIGN\s+KEY\s*\(([^)]+)\)\s*REFERENCES\s+((?:["`[]?[A-Za-z0-9_$]+["`\]]?\.)?["`[]?[A-Za-z0-9_$]+["`\]]?)\s*\(([^)]+)\)/i,
        );
        if (fkMatch) {
          const srcCols = fkMatch[1].split(',').map((s) => stripIdentifierQuotes(s));
          const refTable = stripIdentifierQuotes(fkMatch[2]);
          const refCols = fkMatch[3].split(',').map((s) => stripIdentifierQuotes(s));
          srcCols.forEach((sc, idx) => {
            const rc = refCols[idx] || refCols[0];
            if (sc && refTable && rc) {
              foreignKeys.push({ column: sc, refTable, refColumn: rc });
            }
          });
        }
        continue;
      }

      if (/^(?:CONSTRAINT\s+["`[]?[A-Za-z0-9_$]+["`\]]?\s+)?CHECK\b/i.test(item)) {
        tableChecks.push(item);
        continue;
      }

      if (
        upper.startsWith('UNIQUE ') ||
        upper.startsWith('UNIQUE(') ||
        upper.startsWith('KEY ') ||
        upper.startsWith('INDEX ') ||
        upper.startsWith('FULLTEXT ') ||
        upper.startsWith('CONSTRAINT ')
      ) {
        continue;
      }

      // Column definition: <name> <type...> [constraints...]
      const colMatch = item.match(/^((?:["`[][^"`\]]+["`\]])|[A-Za-z_][A-Za-z0-9_$]*)\s+(.+)$/s);
      if (!colMatch) continue;

      const colName = stripIdentifierQuotes(colMatch[1]);
      const rest = colMatch[2].trim();

      // Extract data type token (including optional parentheses like DECIMAL(18,2) or ENUM('A','B'))
      const typeMatch = rest.match(
        /^([A-Za-z][A-Za-z0-9_]*(?:\s+(?:PRECISION|VARYING|WITHOUT\s+TIME\s+ZONE|WITH\s+TIME\s+ZONE|UNSIGNED))?(?:\s*\([^)]+\))?(?:\[\])?)/i,
      );
      const rawType = (typeMatch?.[1] || rest.split(/\s+/)[0] || 'TEXT')
        .replace(/\s+/g, ' ')
        .toUpperCase();

      const isPk = /\bPRIMARY\s+KEY\b/i.test(rest);
      const nullable = !/\bNOT\s+NULL\b/i.test(rest) && !isPk;
      const enumValues = extractCheckEnumValues(rest);

      if (isPk && !primaryKeys.includes(colName)) {
        primaryKeys.push(colName);
      }

      // Inline REFERENCES other_table(other_col)
      const inlineRef = rest.match(
        /\bREFERENCES\s+((?:["`[]?[A-Za-z0-9_$]+["`\]]?\.)?["`[]?[A-Za-z0-9_$]+["`\]]?)\s*(?:\(([^)]+)\))?/i,
      );
      if (inlineRef) {
        const refTable = stripIdentifierQuotes(inlineRef[1]);
        const refColumn = inlineRef[2] ? stripIdentifierQuotes(inlineRef[2]) : colName;
        if (refTable) {
          foreignKeys.push({ column: colName, refTable, refColumn });
        }
      }

      columns.push({
        name: colName,
        rawType,
        nullable,
        isPrimaryKey: isPk,
        enumValues,
      });
    }

    // Apply table-level PRIMARY KEYs back onto columns
    const pkUpper = new Set(primaryKeys.map((p) => p.toUpperCase()));
    for (const col of columns) {
      if (pkUpper.has(col.name.toUpperCase())) {
        col.isPrimaryKey = true;
        col.nullable = false;
      }
    }

    // Apply table-level CHECK (col IN (...)) enum values back onto matching columns
    for (const checkExpr of tableChecks) {
      const colInMatch = checkExpr.match(/([A-Za-z_][A-Za-z0-9_$]*)\s+IN\s*\(([^)]+)\)/i);
      if (colInMatch) {
        const targetCol = colInMatch[1].toUpperCase();
        const vals = extractCheckEnumValues(checkExpr);
        const found = columns.find((c) => c.name.toUpperCase() === targetCol);
        if (found && vals && !found.enumValues) {
          found.enumValues = vals;
        }
      }
    }

    if (columns.length > 0) {
      tablesMap.set(block.tableName, {
        name: block.tableName,
        schema: block.schema,
        columns,
        primaryKeys,
        foreignKeys,
      });
    }
  }

  // Also parse standalone ALTER TABLE ... ADD CONSTRAINT ... FOREIGN KEY (...) REFERENCES ...
  const alterFkRegex =
    /ALTER\s+TABLE\s+(?:ONLY\s+)?((?:["`[]?[A-Za-z0-9_$]+["`\]]?\.)?["`[]?[A-Za-z0-9_$]+["`\]]?)\s+ADD\s+(?:CONSTRAINT\s+["`[]?[A-Za-z0-9_$]+["`\]]?\s+)?FOREIGN\s+KEY\s*\(([^)]+)\)\s*REFERENCES\s+((?:["`[]?[A-Za-z0-9_$]+["`\]]?\.)?["`[]?[A-Za-z0-9_$]+["`\]]?)\s*\(([^)]+)\)/gi;
  let alterMatch: RegExpExecArray | null;
  while ((alterMatch = alterFkRegex.exec(cleanSql)) !== null) {
    const srcTableName = stripIdentifierQuotes(alterMatch[1]);
    const srcCol = stripIdentifierQuotes(alterMatch[2]);
    const refTable = stripIdentifierQuotes(alterMatch[3]);
    const refCol = stripIdentifierQuotes(alterMatch[4]);
    const target = Array.from(tablesMap.values()).find(
      (t) => t.name.toUpperCase() === srcTableName.toUpperCase(),
    );
    if (target && srcCol && refTable && refCol) {
      target.foreignKeys.push({ column: srcCol, refTable, refColumn: refCol });
    }
  }

  const tables = Array.from(tablesMap.values());
  if (tables.length === 0) {
    warnings.push(
      'No CREATE TABLE statements or valid INFORMATION_SCHEMA JSON rows were detected.',
    );
  }

  return {
    sourceName,
    sourceKind,
    rawText: rawInput,
    tables,
    parseWarnings: warnings,
  };
}
