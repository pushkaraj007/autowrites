import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  BarChart3,
  Check,
  CheckCircle2,
  Copy,
  Download,
  FileSpreadsheet,
  Filter,
  Link2,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Settings,
  Sparkles,
  Table2,
  Trash2,
} from 'lucide-react';
import { compileSchemaBrief } from '../../engine/briefCompiler.ts';
import { generateSqlViaByok } from '../../engine/byokClient.ts';
import { executeDuckDbSql } from '../../engine/duckdbSandbox.ts';
import { planQuestion } from '../../engine/queryPlanner.ts';
import { validateSqlAgainstSchema } from '../../engine/sqlValidator.ts';
import type {
  AggOp,
  AnalyzedSchema,
  AnalyzedTable,
  ByokConfig,
  ChartPayload,
  DuckDbQueryResult,
  SqlDialect,
} from '../../engine/types.ts';
import {
  compileVisualQuerySql,
  discoverCrossTableMatches,
  exportRowsToCsvFile,
  exportRowsToXlsxFile,
  fetchDistinctColumnValues,
  formatCellValue,
  humanizeColName,
  isDateType,
  isNumericType,
  looksLikeCurrency,
  looksLikePercent,
  type DiscoveredKeyMatch,
  type FilterOperator,
  type GridFilterRule,
  type VisualQuerySpec,
} from '../../engine/workbenchEngine.ts';
import { StudioChartCard } from './StudioChartCard.tsx';

interface QueryLabViewProps {
  schema: AnalyzedSchema;
  activeTable: string;
  dialect: SqlDialect;
  canRunQueries: boolean;
  byok: ByokConfig;
  injectedSql: { sql: string; nonce: number } | null;
  onDialectChange: (d: SqlDialect) => void;
  onOpenSettings: () => void;
  onToast: (msg: string, type?: 'success' | 'error' | 'info') => void;
}

const DIALECTS: ReadonlyArray<SqlDialect> = [
  'DuckDB',
  'PostgreSQL',
  'MySQL',
  'SQL Server',
  'Snowflake',
  'Oracle',
];

const OPERATORS: ReadonlyArray<{ id: FilterOperator; label: string }> = [
  { id: '=', label: '=' },
  { id: '!=', label: '≠' },
  { id: '>', label: '>' },
  { id: '>=', label: '≥' },
  { id: '<', label: '<' },
  { id: '<=', label: '≤' },
  { id: 'contains', label: 'contains' },
  { id: 'is_not_null', label: 'is not empty' },
  { id: 'is_null', label: 'is empty' },
];

const METRIC_AGGS: ReadonlyArray<{ id: AggOp | 'COUNT_DISTINCT'; label: string }> = [
  { id: 'COUNT', label: 'COUNT' },
  { id: 'SUM', label: 'SUM' },
  { id: 'AVG', label: 'AVG' },
  { id: 'MAX', label: 'MAX' },
  { id: 'MIN', label: 'MIN' },
  { id: 'COUNT_DISTINCT', label: 'UNIQUE' },
];

export function QueryLabView({
  schema,
  activeTable,
  dialect,
  canRunQueries,
  byok,
  injectedSql,
  onDialectChange,
  onOpenSettings,
  onToast,
}: QueryLabViewProps) {
  const tablesByName = useMemo(
    () => new Map<string, AnalyzedTable>(schema.tables.map((t) => [t.name, t])),
    [schema.tables],
  );

  const defaultTableName = useMemo(
    () =>
      tablesByName.has(activeTable) ? activeTable : schema.tables[0]?.name || '',
    [tablesByName, activeTable, schema.tables],
  );

  // Visual Query Builder state (100% deterministic — zero guessing)
  const [spec, setSpec] = useState<VisualQuerySpec>({
    table: defaultTableName,
    filters: [],
    metrics: [],
    groupBy: [],
    dateGrain: 'month',
    sortDir: 'DESC',
    limit: 100,
  });

  const [joinEnabled, setJoinEnabled] = useState(false);
  const [discoveredMatches, setDiscoveredMatches] = useState<DiscoveredKeyMatch[]>([]);
  const [distinctCache, setDistinctCache] = useState<Record<string, string[]>>({});

  // SQL Editor & Execution state
  const [sqlText, setSqlText] = useState('');
  const [manualSqlOverride, setManualSqlOverride] = useState(false);
  const [copiedSql, setCopiedSql] = useState(false);
  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState('');
  const [result, setResult] = useState<DuckDbQueryResult | null>(null);
  const [resultView, setResultView] = useState<'table' | 'chart'>('table');

  // Optional BYOK AI assistant (strictly opt-in via user's own API key or local Ollama)
  const [aiOpen, setAiOpen] = useState(false);
  const [aiPrompt, setAiPrompt] = useState('');
  const [aiLoading, setAiLoading] = useState(false);

  // Keep base table synced when schema changes
  useEffect(() => {
    if (!defaultTableName) return;
    setSpec((prev) => {
      if (tablesByName.has(prev.table)) return prev;
      return {
        table: defaultTableName,
        filters: [],
        metrics: [],
        groupBy: [],
        dateGrain: 'month',
        sortDir: 'DESC',
        limit: 100,
      };
    });
  }, [defaultTableName, tablesByName]);

  // Discover cross-table join suggestions in DuckDB for 1-click safe joins
  useEffect(() => {
    if (!canRunQueries || schema.tables.length < 2) {
      setDiscoveredMatches([]);
      return;
    }
    let cancelled = false;
    void discoverCrossTableMatches(schema.tables)
      .then((m) => {
        if (!cancelled) setDiscoveredMatches(m);
      })
      .catch(() => {
        // Ignore
      });
    return () => {
      cancelled = true;
    };
  }, [canRunQueries, schema.tables]);

  // Accept SQL pushed from Mix & Match ("Open in SQL Lab")
  useEffect(() => {
    if (!injectedSql?.sql) return;
    setSqlText(injectedSql.sql);
    setManualSqlOverride(true);
    setRunError('');
  }, [injectedSql]);

  // Compile deterministic Visual Builder SQL whenever spec or dialect changes (unless manually edited)
  const compiledSql = useMemo(() => {
    const effectiveSpec: VisualQuerySpec = joinEnabled
      ? spec
      : { ...spec, joinTable: undefined, joinLeftCol: undefined, joinRightCol: undefined };
    return compileVisualQuerySql(effectiveSpec, dialect, tablesByName);
  }, [spec, joinEnabled, dialect, tablesByName]);

  useEffect(() => {
    if (!manualSqlOverride) {
      setSqlText(compiledSql);
    }
  }, [compiledSql, manualSqlOverride]);

  const baseTable = tablesByName.get(spec.table) || null;
  const joinedTable = joinEnabled && spec.joinTable ? tablesByName.get(spec.joinTable) || null : null;

  // All columns selectable in Filters / Metrics / Group By
  const selectableColumns = useMemo(() => {
    const out: Array<{ key: string; label: string; rawType: string; tableName: string; colName: string }> = [];
    if (baseTable) {
      for (const c of baseTable.columns) {
        out.push({
          key: joinEnabled && joinedTable ? `${baseTable.name}.${c.name}` : c.name,
          label: joinEnabled && joinedTable ? `${baseTable.name}.${c.name}` : c.name,
          rawType: c.rawType,
          tableName: baseTable.name,
          colName: c.name,
        });
      }
    }
    if (joinEnabled && joinedTable) {
      for (const c of joinedTable.columns) {
        out.push({
          key: `${joinedTable.name}.${c.name}`,
          label: `${joinedTable.name}.${c.name}`,
          rawType: c.rawType,
          tableName: joinedTable.name,
          colName: c.name,
        });
      }
    }
    return out;
  }, [baseTable, joinedTable, joinEnabled]);

  const hasGroupedDate = useMemo(
    () =>
      spec.groupBy.some((g) => {
        const meta = selectableColumns.find((c) => c.key === g);
        return meta ? isDateType(meta.rawType) : false;
      }),
    [spec.groupBy, selectableColumns],
  );

  // Lazy-fetch live DuckDB distinct values for filter autocomplete
  const ensureDistinctValues = useCallback(
    (colKey: string) => {
      if (!canRunQueries || !colKey || distinctCache[colKey]) return;
      const meta = selectableColumns.find((c) => c.key === colKey);
      if (!meta) return;
      void fetchDistinctColumnValues(meta.tableName, meta.colName, 80)
        .then((vals) => {
          setDistinctCache((prev) => ({ ...prev, [colKey]: vals }));
        })
        .catch(() => {
          // Ignore
        });
    },
    [canRunQueries, distinctCache, selectableColumns],
  );

  // Live AST read-only validation
  const validation = useMemo(
    () => validateSqlAgainstSchema(sqlText, schema, dialect),
    [sqlText, schema, dialect],
  );

  const handleRunSql = useCallback(
    async (overrideSql?: string) => {
      const targetSql = (overrideSql ?? sqlText).trim();
      if (!targetSql) return;
      if (!canRunQueries) {
        onToast('Upload a CSV, Excel, Parquet, or SQLite file to execute queries live.', 'info');
        return;
      }

      const check = validateSqlAgainstSchema(targetSql, schema, dialect);
      if (!check.readOnlySafe) {
        setRunError('Blocked: Only read-only SELECT / WITH queries can run in the browser sandbox.');
        return;
      }

      // If user chose PostgreSQL/Oracle/SQL Server dialect in visual mode, execute DuckDB-compiled equivalent when not manually edited
      const execSql =
        !manualSqlOverride && dialect !== 'DuckDB'
          ? compileVisualQuerySql(
              joinEnabled
                ? spec
                : { ...spec, joinTable: undefined, joinLeftCol: undefined, joinRightCol: undefined },
              'DuckDB',
              tablesByName,
            )
          : targetSql;

      setRunning(true);
      setRunError('');
      try {
        const res = await executeDuckDbSql(execSql, 500);
        setResult(res);
      } catch (err) {
        setRunError(err instanceof Error ? err.message : 'DuckDB query execution failed.');
        setResult(null);
      } finally {
        setRunning(false);
      }
    },
    [sqlText, canRunQueries, schema, dialect, manualSqlOverride, joinEnabled, spec, tablesByName, onToast],
  );

  // Auto-build chart payload from SQL result if 1 text/date col + >=1 numeric col
  const resultChartPayload = useMemo<ChartPayload | null>(() => {
    if (!result || result.rows.length === 0 || result.columns.length < 2) return null;
    const sample = result.rows[0];
    const numericCols = result.columns.filter((c) => {
      const v = sample[c];
      return typeof v === 'number' || (typeof v === 'string' && /^-?\d+(?:\.\d+)?$/.test(v.trim()));
    });
    const labelCol = result.columns.find((c) => !numericCols.includes(c)) || result.columns[0];
    const valueCol = numericCols.find((c) => c !== labelCol);
    if (!labelCol || !valueCol) return null;

    const cleanRows = result.rows.slice(0, 30).map((r) => ({
      ...r,
      [labelCol]: String(r[labelCol] ?? '(Blank)'),
      [valueCol]: Number(r[valueCol] || 0),
    }));

    return {
      id: 'sql-result-chart',
      title: `${humanizeColName(valueCol)} by ${humanizeColName(labelCol)}`,
      subtitle: `Query output · ${cleanRows.length} rows`,
      chartKind: cleanRows.length > 8 ? 'horizontal-bar' : 'bar',
      xKey: labelCol,
      yKey: valueCol,
      xLabel: humanizeColName(labelCol),
      yLabel: humanizeColName(valueCol),
      sql: sqlText,
      result: {
        ...result,
        rows: cleanRows,
        rowCount: cleanRows.length,
      },
      horizontal: cleanRows.length > 8,
      isCurrency: looksLikeCurrency(valueCol),
      isPercent: looksLikePercent(valueCol),
    };
  }, [result, sqlText]);

  const handleCopySql = async () => {
    try {
      await navigator.clipboard.writeText(sqlText);
      setCopiedSql(true);
      window.setTimeout(() => setCopiedSql(false), 1600);
    } catch {
      // Ignore
    }
  };

  const handleGenerateByok = async () => {
    if (!aiPrompt.trim()) return;
    setAiLoading(true);
    try {
      const plan = planQuestion(schema, aiPrompt.trim(), dialect);
      const brief = compileSchemaBrief(schema, plan);
      const out = await generateSqlViaByok(byok, brief.promptText);
      if (out.sql) {
        setSqlText(out.sql);
        setManualSqlOverride(true);
        onToast(`Generated SQL via ${out.model}.`, 'success');
        if (canRunQueries) {
          void handleRunSql(out.sql);
        }
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'BYOK request failed.', 'error');
    } finally {
      setAiLoading(false);
    }
  };

  const addFilter = () => {
    const firstCol = selectableColumns[0]?.key || '';
    if (!firstCol) return;
    ensureDistinctValues(firstCol);
    setManualSqlOverride(false);
    setSpec((prev) => ({
      ...prev,
      filters: [
        ...prev.filters,
        { id: `flt-${Date.now()}`, column: firstCol, operator: '=', value: '' },
      ],
    }));
  };

  const updateFilter = (id: string, patch: Partial<GridFilterRule>) => {
    if (patch.column) ensureDistinctValues(patch.column);
    setManualSqlOverride(false);
    setSpec((prev) => ({
      ...prev,
      filters: prev.filters.map((f) => (f.id === id ? { ...f, ...patch } : f)),
    }));
  };

  const removeFilter = (id: string) => {
    setManualSqlOverride(false);
    setSpec((prev) => ({
      ...prev,
      filters: prev.filters.filter((f) => f.id !== id),
    }));
  };

  const addMetric = () => {
    const firstNum = selectableColumns.find((c) => isNumericType(c.rawType));
    setManualSqlOverride(false);
    setSpec((prev) => ({
      ...prev,
      metrics: [
        ...prev.metrics,
        {
          id: `met-${Date.now()}`,
          column: firstNum ? firstNum.key : '*',
          agg: firstNum ? 'SUM' : 'COUNT',
        },
      ],
    }));
  };

  const toggleGroupBy = (colKey: string) => {
    setManualSqlOverride(false);
    setSpec((prev) => {
      const exists = prev.groupBy.includes(colKey);
      const nextGroup = exists
        ? prev.groupBy.filter((g) => g !== colKey)
        : [...prev.groupBy, colKey];
      // Auto-add COUNT(*) if user selects a Group By with no metrics yet
      const nextMetrics =
        nextGroup.length > 0 && prev.metrics.length === 0
          ? [{ id: `met-auto-${Date.now()}`, column: '*', agg: 'COUNT' as const }]
          : prev.metrics;
      return { ...prev, groupBy: nextGroup, metrics: nextMetrics };
    });
  };

  const applySuggestedJoin = (m: DiscoveredKeyMatch) => {
    setManualSqlOverride(false);
    setJoinEnabled(true);
    setSpec((prev) => ({
      ...prev,
      table: m.leftTable,
      joinTable: m.rightTable,
      joinLeftCol: m.leftCol,
      joinRightCol: m.rightCol,
      joinType: 'LEFT',
      filters: [],
      metrics: [],
      groupBy: [],
    }));
  };

  const relevantMatches = useMemo(
    () =>
      discoveredMatches.filter(
        (m) => m.leftTable === spec.table || m.rightTable === spec.table,
      ),
    [discoveredMatches, spec.table],
  );

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
      {/* LEFT (5 cols): 100% Accurate Metabase-Style Visual Query Builder */}
      <section className="lg:col-span-5 space-y-3 border border-[var(--border)] bg-[var(--surface)] rounded-xl p-4">
        <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[var(--border)]">
          <div>
            <h2 className="text-[14.5px] font-semibold text-[var(--fg)]">Visual Query Builder</h2>
            <p className="text-[12px] text-[var(--muted)]">
              Every filter and metric compiles deterministically into exact SQL.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setManualSqlOverride(false);
              setJoinEnabled(false);
              setSpec({
                table: defaultTableName,
                filters: [],
                metrics: [],
                groupBy: [],
                dateGrain: 'month',
                sortDir: 'DESC',
                limit: 100,
              });
            }}
            className="cursor-pointer text-[12px] text-[var(--muted)] hover:text-[var(--fg)] inline-flex items-center gap-1"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Reset</span>
          </button>
        </div>

        {/* Step 1: Base Table + Optional Join */}
        <div className="space-y-2.5">
          <div>
            <label className="block text-[11.5px] font-medium text-[var(--muted)] mb-1">
              1. Source Table
            </label>
            <select
              value={spec.table}
              onChange={(e) => {
                setManualSqlOverride(false);
                setJoinEnabled(false);
                setSpec({
                  table: e.target.value,
                  filters: [],
                  metrics: [],
                  groupBy: [],
                  dateGrain: 'month',
                  sortDir: 'DESC',
                  limit: 100,
                });
              }}
              className="w-full h-10 px-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg)] text-[13px] font-medium text-[var(--fg)]"
            >
              {schema.tables.map((t) => (
                <option key={t.name} value={t.name}>
                  {t.name} ({t.columns.length} cols)
                </option>
              ))}
            </select>
          </div>

          {schema.tables.length >= 2 && (
            <div className="p-3 rounded-lg border border-[var(--border)] bg-[var(--bg)] space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[var(--fg)]">
                  <Link2 className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                  <span>Join Another Table</span>
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setManualSqlOverride(false);
                    if (!joinEnabled) {
                      const other = schema.tables.find((t) => t.name !== spec.table);
                      const match = relevantMatches[0];
                      setJoinEnabled(true);
                      if (match) {
                        const isLeft = match.leftTable === spec.table;
                        setSpec((prev) => ({
                          ...prev,
                          joinTable: isLeft ? match.rightTable : match.leftTable,
                          joinLeftCol: isLeft ? match.leftCol : match.rightCol,
                          joinRightCol: isLeft ? match.rightCol : match.leftCol,
                          joinType: 'LEFT',
                        }));
                      } else if (other && baseTable) {
                        setSpec((prev) => ({
                          ...prev,
                          joinTable: other.name,
                          joinLeftCol: baseTable.columns[0]?.name || '',
                          joinRightCol: other.columns[0]?.name || '',
                          joinType: 'LEFT',
                        }));
                      }
                    } else {
                      setJoinEnabled(false);
                    }
                  }}
                  className="cursor-pointer text-[12px] font-medium text-[var(--accent-text)] hover:underline"
                >
                  {joinEnabled ? 'Remove join' : '+ Add join'}
                </button>
              </div>

              {!joinEnabled && relevantMatches.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {relevantMatches.slice(0, 2).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => applySuggestedJoin(m)}
                      className="cursor-pointer px-2.5 py-1 rounded-md border border-[var(--border)] bg-[var(--surface)] text-[11.5px] font-mono text-[var(--fg)] hover:border-[var(--accent)]"
                    >
                      {m.leftTable}.{m.leftCol} = {m.rightTable}.{m.rightCol} ({m.overlapPct}%)
                    </button>
                  ))}
                </div>
              )}

              {joinEnabled && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <select
                    value={spec.joinType || 'LEFT'}
                    onChange={(e) => {
                      setManualSqlOverride(false);
                      setSpec((p) => ({ ...p, joinType: e.target.value as 'LEFT' | 'INNER' }));
                    }}
                    className="h-9 px-2 rounded-md border border-[var(--border)] bg-[var(--surface)] text-[12px] text-[var(--fg)]"
                  >
                    <option value="LEFT">LEFT JOIN</option>
                    <option value="INNER">INNER JOIN</option>
                  </select>
                  <select
                    value={spec.joinTable || ''}
                    onChange={(e) => {
                      const nextTbl = tablesByName.get(e.target.value);
                      setManualSqlOverride(false);
                      setSpec((p) => ({
                        ...p,
                        joinTable: e.target.value,
                        joinRightCol: nextTbl?.columns[0]?.name || '',
                      }));
                    }}
                    className="h-9 px-2 rounded-md border border-[var(--border)] bg-[var(--surface)] text-[12px] text-[var(--fg)]"
                  >
                    {schema.tables
                      .filter((t) => t.name !== spec.table)
                      .map((t) => (
                        <option key={t.name} value={t.name}>
                          {t.name}
                        </option>
                      ))}
                  </select>
                  <select
                    value={spec.joinLeftCol || ''}
                    onChange={(e) => {
                      setManualSqlOverride(false);
                      setSpec((p) => ({ ...p, joinLeftCol: e.target.value }));
                    }}
                    className="h-9 px-2 rounded-md border border-[var(--border)] bg-[var(--surface)] text-[12px] font-mono text-[var(--fg)]"
                  >
                    {(baseTable?.columns || []).map((c) => (
                      <option key={c.name} value={c.name}>
                        a.{c.name}
                      </option>
                    ))}
                  </select>
                  <select
                    value={spec.joinRightCol || ''}
                    onChange={(e) => {
                      setManualSqlOverride(false);
                      setSpec((p) => ({ ...p, joinRightCol: e.target.value }));
                    }}
                    className="h-9 px-2 rounded-md border border-[var(--border)] bg-[var(--surface)] text-[12px] font-mono text-[var(--fg)]"
                  >
                    {(joinedTable?.columns || []).map((c) => (
                      <option key={c.name} value={c.name}>
                        b.{c.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Step 2: Filters with Live DuckDB Autocomplete */}
        <div className="space-y-2 pt-1">
          <div className="flex items-center justify-between">
            <span className="text-[11.5px] font-medium text-[var(--muted)] inline-flex items-center gap-1">
              <Filter className="w-3 h-3" />
              <span>2. Filters (WHERE)</span>
            </span>
            <button
              type="button"
              onClick={addFilter}
              className="cursor-pointer text-[12px] font-medium text-[var(--accent-text)] hover:underline inline-flex items-center gap-1"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add filter</span>
            </button>
          </div>

          {spec.filters.length > 0 && (
            <div className="space-y-2">
              {spec.filters.map((f) => {
                const suggestions = distinctCache[f.column] || [];
                const listId = `vals-${f.id}`;
                return (
                  <div
                    key={f.id}
                    className="p-2.5 rounded-lg border border-[var(--border)] bg-[var(--bg)] space-y-2"
                  >
                    <div className="flex items-center gap-1.5">
                      <select
                        value={f.column}
                        onChange={(e) => updateFilter(f.id, { column: e.target.value })}
                        className="flex-1 min-w-0 h-9 px-2 rounded-md border border-[var(--border)] bg-[var(--surface)] text-[12px] font-mono text-[var(--fg)]"
                      >
                        {selectableColumns.map((c) => (
                          <option key={c.key} value={c.key}>
                            {c.label}
                          </option>
                        ))}
                      </select>
                      <select
                        value={f.operator}
                        onChange={(e) =>
                          updateFilter(f.id, { operator: e.target.value as FilterOperator })
                        }
                        className="w-24 h-9 px-2 rounded-md border border-[var(--border)] bg-[var(--surface)] text-[12px] text-[var(--fg)]"
                      >
                        {OPERATORS.map((o) => (
                          <option key={o.id} value={o.id}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() => removeFilter(f.id)}
                        aria-label="Remove filter"
                        className="cursor-pointer h-9 w-9 inline-flex items-center justify-center rounded-md text-[var(--muted)] hover:text-rose-600"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    {f.operator !== 'is_null' && f.operator !== 'is_not_null' && (
                      <>
                        <input
                          type="text"
                          list={listId}
                          value={f.value}
                          onFocus={() => ensureDistinctValues(f.column)}
                          onChange={(e) => updateFilter(f.id, { value: e.target.value })}
                          placeholder="Type or pick a real value…"
                          className="w-full h-9 px-2.5 rounded-md border border-[var(--border)] bg-[var(--surface)] text-[12.5px] text-[var(--fg)]"
                        />
                        {suggestions.length > 0 && (
                          <datalist id={listId}>
                            {suggestions.map((val) => (
                              <option key={val} value={val} />
                            ))}
                          </datalist>
                        )}
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Step 3: Summarize Metrics */}
        <div className="space-y-2 pt-1">
          <div className="flex items-center justify-between">
            <span className="text-[11.5px] font-medium text-[var(--muted)]">
              3. Summarize Metrics
            </span>
            <button
              type="button"
              onClick={addMetric}
              className="cursor-pointer text-[12px] font-medium text-[var(--accent-text)] hover:underline inline-flex items-center gap-1"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add metric</span>
            </button>
          </div>

          {spec.metrics.length > 0 && (
            <div className="space-y-1.5">
              {spec.metrics.map((m) => (
                <div key={m.id} className="flex items-center gap-1.5">
                  <select
                    value={m.agg}
                    onChange={(e) => {
                      const nextAgg = e.target.value as AggOp | 'COUNT_DISTINCT';
                      setManualSqlOverride(false);
                      setSpec((prev) => ({
                        ...prev,
                        metrics: prev.metrics.map((x) =>
                          x.id === m.id ? { ...x, agg: nextAgg } : x,
                        ),
                      }));
                    }}
                    className="w-24 h-9 px-2 rounded-md border border-[var(--border)] bg-[var(--bg)] text-[12px] font-medium text-[var(--fg)]"
                  >
                    {METRIC_AGGS.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.label}
                      </option>
                    ))}
                  </select>
                  <select
                    value={m.column}
                    onChange={(e) => {
                      setManualSqlOverride(false);
                      setSpec((prev) => ({
                        ...prev,
                        metrics: prev.metrics.map((x) =>
                          x.id === m.id ? { ...x, column: e.target.value } : x,
                        ),
                      }));
                    }}
                    className="flex-1 min-w-0 h-9 px-2 rounded-md border border-[var(--border)] bg-[var(--bg)] text-[12px] font-mono text-[var(--fg)]"
                  >
                    <option value="*">* (All Rows)</option>
                    {selectableColumns.map((c) => (
                      <option key={c.key} value={c.key}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => {
                      setManualSqlOverride(false);
                      setSpec((prev) => ({
                        ...prev,
                        metrics: prev.metrics.filter((x) => x.id !== m.id),
                      }));
                    }}
                    aria-label="Remove metric"
                    className="cursor-pointer h-9 w-9 inline-flex items-center justify-center rounded-md text-[var(--muted)] hover:text-rose-600"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Step 4: Group By */}
        <div className="space-y-2 pt-1">
          <div className="flex items-center justify-between">
            <span className="text-[11.5px] font-medium text-[var(--muted)]">
              4. Group By Columns
            </span>
            {hasGroupedDate && (
              <select
                aria-label="Date grain"
                value={spec.dateGrain || 'month'}
                onChange={(e) => {
                  setManualSqlOverride(false);
                  setSpec((prev) => ({
                    ...prev,
                    dateGrain: e.target.value as 'year' | 'quarter' | 'month' | 'day',
                  }));
                }}
                className="h-7 px-2 rounded border border-[var(--border)] bg-[var(--bg)] text-[11.5px] text-[var(--fg)]"
              >
                <option value="day">By Day</option>
                <option value="month">By Month</option>
                <option value="year">By Year</option>
              </select>
            )}
          </div>
          <div className="flex flex-wrap gap-1.5 max-h-36 overflow-y-auto pr-1">
            {selectableColumns.map((c) => {
              const active = spec.groupBy.includes(c.key);
              return (
                <button
                  key={c.key}
                  type="button"
                  onClick={() => toggleGroupBy(c.key)}
                  className={`cursor-pointer px-2.5 py-1 rounded-md border text-[11.5px] font-mono transition-colors ${
                    active
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)] font-medium'
                      : 'border-[var(--border)] bg-[var(--bg)] text-[var(--muted)] hover:text-[var(--fg)]'
                  }`}
                >
                  {c.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Step 5: Sort & Limit */}
        <div className="grid grid-cols-2 gap-2.5 pt-1 border-t border-[var(--border)]">
          <div>
            <label className="block text-[11px] font-medium text-[var(--muted)] mb-1">
              Sort Order
            </label>
            <select
              value={spec.sortDir}
              onChange={(e) => {
                setManualSqlOverride(false);
                setSpec((p) => ({ ...p, sortDir: e.target.value as 'DESC' | 'ASC' }));
              }}
              className="w-full h-9 px-2 rounded-md border border-[var(--border)] bg-[var(--bg)] text-[12px] text-[var(--fg)]"
            >
              <option value="DESC">Descending (High → Low)</option>
              <option value="ASC">Ascending (Low → High)</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-medium text-[var(--muted)] mb-1">
              Row Limit
            </label>
            <input
              type="number"
              min={1}
              max={1000}
              value={spec.limit}
              onChange={(e) => {
                setManualSqlOverride(false);
                setSpec((p) => ({
                  ...p,
                  limit: Math.max(1, Math.min(1000, Number(e.target.value) || 100)),
                }));
              }}
              className="w-full h-9 px-2.5 rounded-md border border-[var(--border)] bg-[var(--bg)] text-[12.5px] font-mono text-[var(--fg)]"
            />
          </div>
        </div>
      </section>

      {/* RIGHT (7 cols): Live SQL Lab Editor + Results (Table / Chart + Export) */}
      <section className="lg:col-span-7 space-y-4 min-w-0">
        <div className="border border-[var(--border)] bg-[var(--surface)] rounded-xl overflow-hidden">
          {/* SQL Editor Header */}
          <div className="px-4 py-3 border-b border-[var(--border)] flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <select
                aria-label="SQL Dialect"
                value={dialect}
                onChange={(e) => onDialectChange(e.target.value as SqlDialect)}
                className="h-9 px-2.5 rounded-lg border border-[var(--border)] bg-[var(--bg)] text-[12.5px] font-medium text-[var(--fg)]"
              >
                {DIALECTS.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>

              {validation.readOnlySafe ? (
                <span className="inline-flex items-center gap-1 text-[11.5px] font-medium text-emerald-700 dark:text-emerald-400">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Read-only safe</span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-[11.5px] font-medium text-rose-600 dark:text-rose-400">
                  <AlertCircle className="w-3.5 h-3.5" />
                  <span>Write blocked</span>
                </span>
              )}

              {manualSqlOverride && (
                <button
                  type="button"
                  onClick={() => {
                    setManualSqlOverride(false);
                    setSqlText(compiledSql);
                  }}
                  className="cursor-pointer text-[11.5px] text-[var(--accent-text)] hover:underline"
                >
                  Sync from builder
                </button>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setAiOpen((v) => !v)}
                className={`cursor-pointer h-9 px-2.5 rounded-lg border text-[12px] font-medium inline-flex items-center gap-1.5 transition-colors ${
                  aiOpen
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                    : 'border-[var(--border)] text-[var(--muted)] hover:text-[var(--fg)]'
                }`}
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">BYOK AI</span>
              </button>

              <button
                type="button"
                onClick={() => void handleCopySql()}
                className="cursor-pointer h-9 px-2.5 rounded-lg border border-[var(--border)] text-[12px] text-[var(--muted)] hover:text-[var(--fg)] inline-flex items-center gap-1"
              >
                {copiedSql ? (
                  <Check className="w-3.5 h-3.5 text-emerald-500" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>{copiedSql ? 'Copied' : 'Copy'}</span>
              </button>

              <button
                type="button"
                disabled={running || !canRunQueries}
                onClick={() => void handleRunSql()}
                title={
                  canRunQueries
                    ? 'Execute query locally in DuckDB-Wasm'
                    : 'Schema-only (DDL) loaded — upload CSV/Excel rows to execute live'
                }
                className="cursor-pointer h-9 px-3.5 rounded-lg bg-[var(--accent)] text-white text-[12.5px] font-medium hover:brightness-105 disabled:opacity-45 inline-flex items-center gap-1.5"
              >
                {running ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Play className="w-3.5 h-3.5" />
                )}
                <span>Run</span>
              </button>
            </div>
          </div>

          {/* Optional BYOK AI Prompt Drawer */}
          {aiOpen && (
            <div className="px-4 py-3 border-b border-[var(--border)] bg-[var(--bg)] space-y-2">
              <div className="flex items-center justify-between gap-2 text-[12px]">
                <span className="text-[var(--muted)]">
                  Optional: ask your own{' '}
                  <span className="font-mono text-[var(--fg)]">{byok.provider}</span> key or local
                  Ollama (key stays in browser).
                </span>
                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="cursor-pointer inline-flex items-center gap-1 text-[var(--accent-text)] hover:underline shrink-0"
                >
                  <Settings className="w-3 h-3" />
                  <span>Configure</span>
                </button>
              </div>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={aiPrompt}
                  onChange={(e) => setAiPrompt(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleGenerateByok();
                  }}
                  placeholder="e.g. Monthly revenue by segment for Enterprise customers"
                  className="flex-1 h-9 px-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] text-[12.5px] text-[var(--fg)]"
                />
                <button
                  type="button"
                  disabled={aiLoading || !aiPrompt.trim()}
                  onClick={() => void handleGenerateByok()}
                  className="cursor-pointer h-9 px-3.5 rounded-lg bg-[var(--accent)] text-white text-[12.5px] font-medium disabled:opacity-45 inline-flex items-center gap-1.5"
                >
                  {aiLoading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>Generate</span>
                </button>
              </div>
            </div>
          )}

          {/* Monospace SQL Textarea */}
          <textarea
            rows={10}
            value={sqlText}
            onChange={(e) => {
              setSqlText(e.target.value);
              setManualSqlOverride(true);
            }}
            spellCheck={false}
            aria-label="SQL Query Editor"
            className="w-full p-4 bg-[var(--code-bg)] font-mono text-[12.5px] leading-relaxed text-[var(--fg)] focus:outline-none resize-y"
          />

          {/* Execution Error / Schema-Only Note */}
          {runError && (
            <div className="px-4 py-2.5 border-t border-rose-500/30 bg-rose-500/8 text-[12.5px] text-rose-700 dark:text-rose-300">
              {runError}
            </div>
          )}
          {!canRunQueries && (
            <div className="px-4 py-2.5 border-t border-[var(--border)] bg-[var(--surface-alt)] text-[12px] text-[var(--muted)]">
              Schema-only (DDL) mode: compile and validate dialect-specific SQL above, or upload CSV/Excel rows to execute live in DuckDB-Wasm.
            </div>
          )}
        </div>

        {/* Live Query Results Card */}
        {result && (
          <div className="border border-[var(--border)] bg-[var(--surface)] rounded-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-[var(--border)] flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-3">
                <span className="text-[13px] font-semibold text-[var(--fg)]">Results</span>
                <span className="text-[12px] font-mono text-[var(--muted)] tabular-nums">
                  {result.rowCount.toLocaleString()} rows · {result.elapsedMs}ms
                </span>
              </div>

              <div className="flex items-center gap-1.5">
                {resultChartPayload && (
                  <div className="inline-flex p-0.5 rounded-lg bg-[var(--surface-alt)] mr-1">
                    <button
                      type="button"
                      onClick={() => setResultView('table')}
                      className={`cursor-pointer px-2.5 py-1 rounded-md text-[12px] font-medium inline-flex items-center gap-1 ${
                        resultView === 'table'
                          ? 'bg-[var(--surface)] text-[var(--fg)] shadow-xs'
                          : 'text-[var(--muted)]'
                      }`}
                    >
                      <Table2 className="w-3.5 h-3.5" />
                      <span>Table</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setResultView('chart')}
                      className={`cursor-pointer px-2.5 py-1 rounded-md text-[12px] font-medium inline-flex items-center gap-1 ${
                        resultView === 'chart'
                          ? 'bg-[var(--surface)] text-[var(--fg)] shadow-xs'
                          : 'text-[var(--muted)]'
                      }`}
                    >
                      <BarChart3 className="w-3.5 h-3.5" />
                      <span>Chart</span>
                    </button>
                  </div>
                )}

                <button
                  type="button"
                  onClick={() =>
                    exportRowsToCsvFile(`${spec.table}_query`, result.columns, result.rows)
                  }
                  className="cursor-pointer h-8 px-2.5 rounded-md border border-[var(--border)] text-[12px] text-[var(--fg)] hover:border-[var(--accent)] inline-flex items-center gap-1"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>CSV</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    exportRowsToXlsxFile(
                      `${spec.table}_query`,
                      'QueryResult',
                      result.columns,
                      result.rows,
                    )
                  }
                  className="cursor-pointer h-8 px-2.5 rounded-md border border-[var(--border)] text-[12px] text-[var(--fg)] hover:border-[var(--accent)] inline-flex items-center gap-1"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                  <span>Excel</span>
                </button>
              </div>
            </div>

            {resultView === 'chart' && resultChartPayload ? (
              <div className="p-4">
                <StudioChartCard chart={resultChartPayload} height={300} />
              </div>
            ) : (
              <div className="overflow-x-auto max-h-[420px]">
                <table className="w-full text-left border-collapse text-[12.5px]">
                  <thead className="sticky top-0 bg-[var(--surface-alt)] border-b border-[var(--border)]">
                    <tr>
                      {result.columns.map((col) => (
                        <th
                          key={col}
                          className="px-3 py-2 font-mono text-[11.5px] font-semibold text-[var(--fg)] whitespace-nowrap"
                        >
                          {col}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]">
                    {result.rows.map((row, idx) => (
                      <tr key={idx} className="hover:bg-[var(--surface-alt)]/45">
                        {result.columns.map((col) => {
                          const val = row[col];
                          const isNum = typeof val === 'number';
                          return (
                            <td
                              key={col}
                              className={`px-3 py-2 whitespace-nowrap text-[var(--fg)] ${
                                isNum ? 'font-mono tabular-nums text-right' : ''
                              }`}
                            >
                              {formatCellValue(val)}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
