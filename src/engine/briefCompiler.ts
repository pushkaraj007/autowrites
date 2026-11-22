import { estimateTokens } from './ddlParser.ts';
import type { AnalyzedSchema, CompiledBrief, QueryPlan, SqlDialect } from './types.ts';

const DIALECT_RULES: Record<SqlDialect, string[]> = {
  PostgreSQL: [
    'Use standard PostgreSQL syntax with `LIMIT N`.',
    'For YYYYMMDD text dates, parse via `TO_DATE(col, \'YYYYMMDD\')` or `TO_CHAR(TO_DATE(col, \'YYYYMMDD\'), \'YYYY-MM\')`.',
  ],
  MySQL: [
    'Use MySQL 8+ syntax with `LIMIT N` and backtick identifiers if needed.',
    'For YYYYMMDD text dates, parse via `STR_TO_DATE(col, \'%Y%m%d\')` or `LEFT(col, 6)`.',
  ],
  'SQL Server': [
    'Use T-SQL syntax with `SELECT TOP N` (never `LIMIT`).',
    'For YYYYMMDD text dates, parse via `TRY_CONVERT(DATE, col, 112)` or `LEFT(col, 6)`.',
  ],
  Oracle: [
    'Use Oracle SQL syntax with `FETCH FIRST N ROWS ONLY` (never `LIMIT`).',
    'For YYYYMMDD text dates, parse via `TO_DATE(col, \'YYYYMMDD\')`.',
  ],
  DuckDB: [
    'Use DuckDB SQL syntax with `LIMIT N`.',
    'For YYYYMMDD text dates, parse via `STRPTIME(col, \'%Y%m%d\')` or `SUBSTR(col, 1, 6)`.',
  ],
  Snowflake: [
    'Use Snowflake SQL syntax with `LIMIT N`.',
    'For YYYYMMDD text dates, parse via `TO_DATE(col, \'YYYYMMDD\')` or `LEFT(col, 6)`.',
  ],
};

export function compileSchemaBrief(schema: AnalyzedSchema, plan: QueryPlan): CompiledBrief {
  const lines: string[] = [];

  lines.push(`SCHEMA PLAN | Dialect: ${plan.dialect} | Intent: ${plan.intent.toUpperCase()}`);
  lines.push(`Q: ${plan.question}`);
  lines.push('');
  lines.push('TABLES (PRUNED):');

  for (const tableName of plan.selectedTables) {
    const table = schema.tables.find((t) => t.name === tableName);
    const scoreInfo = plan.tableScores.find((s) => s.tableName === tableName);
    if (!table || !scoreInfo) continue;

    const nick = table.nicknames.length > 0 ? ` [${table.nicknames.slice(0, 3).join(', ')}]` : '';
    lines.push(`${table.name} (${table.roleLabel}${nick}):`);

    const keptCols = table.columns.filter((c) => scoreInfo.keptColumns.includes(c.name));
    for (const col of keptCols) {
      const flags: string[] = [col.rawType];
      if (col.isPrimaryKey) flags.push('PK');
      if (col.role === 'fk') flags.push('FK');
      if (col.isTextDateTrap) flags.push('YYYYMMDD_TEXT');
      if (col.enumValues && col.enumValues.length > 0) {
        flags.push(`IN(${col.enumValues.map((v) => `'${v}'`).join(',')})`);
      }
      lines.push(`  - ${col.name} (${flags.join(' ')}) — ${col.decodedMeaning}`);
    }
  }

  if (plan.activeEdges.length > 0) {
    lines.push('');
    lines.push('SAFE JOINS:');
    for (const edge of plan.activeEdges) {
      lines.push(
        `  - ${edge.sourceTable}.${edge.sourceColumn} = ${edge.targetTable}.${edge.targetColumn} (${edge.kind.toUpperCase()} ${edge.cardinality})`,
      );
    }
  }

  const fanOutTraps = plan.relevantTraps.filter((t) => t.kind === 'fan-out');
  if (fanOutTraps.length > 0 || plan.avoidShadowTables.length > 0) {
    lines.push('');
    lines.push('TRAPS TO AVOID:');
    for (const shadow of plan.avoidShadowTables) {
      lines.push(`  - DO NOT query shadow table \`${shadow.shadow}\`; use \`${shadow.useInstead}\`.`);
    }
    for (const trap of fanOutTraps) {
      lines.push(`  - DO NOT join on ${trap.columns?.join(', ') || 'non-unique key'} (M:N fan-out inflates SUM).`);
    }
    if (plan.relevantTraps.some((t) => t.kind === 'text-date')) {
      lines.push('  - Parse YYYYMMDD VARCHAR dates explicitly before date math.');
    }
  }

  lines.push('');
  lines.push(`RULES (${plan.dialect}):`);
  for (const rule of DIALECT_RULES[plan.dialect]) {
    lines.push(`  - ${rule}`);
  }
  lines.push('  - Output ONE read-only SELECT/WITH query using only columns listed above.');

  const promptText = lines.join('\n');
  const tokenEstimate = estimateTokens(promptText);
  const rawTokenEstimate = Math.max(1, schema.rawTokenEstimate);
  const savingsPct = Math.max(0, Math.min(98, Math.round((1 - tokenEstimate / rawTokenEstimate) * 100)));

  return {
    promptText,
    tokenEstimate,
    rawTokenEstimate,
    savingsPct,
  };
}
