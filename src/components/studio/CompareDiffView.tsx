import { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Download,
  FileSpreadsheet,
  GitCompareArrows,
  Loader2,
  Plus,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import type { AnalyzedSchema, ChartPayload } from '../../engine/types.ts';
import {
  exportRowsToCsvFile,
  exportRowsToXlsxFile,
  formatCellValue,
  formatCompactMetric,
  runTableDiff,
  type DiffRowRecord,
  type TableDiffResult,
} from '../../engine/workbenchEngine.ts';
import { StudioChartCard } from './StudioChartCard.tsx';

interface CompareDiffViewProps {
  schema: AnalyzedSchema;
  onAddFile: () => void;
  onToast: (msg: string, type?: 'success' | 'error' | 'info') => void;
}

type DiffFilter = 'discrepancies' | 'all' | 'added' | 'removed' | 'modified' | 'unchanged';

export function CompareDiffView({ schema, onAddFile, onToast }: CompareDiffViewProps) {
  const [tableAName, setTableAName] = useState<string>('');
  const [tableBName, setTableBName] = useState<string>('');
  const [keyColA, setKeyColA] = useState<string>('');
  const [keyColB, setKeyColB] = useState<string>('');
  const [normalizeKey, setNormalizeKey] = useState(true);
  const [statusFilter, setStatusFilter] = useState<DiffFilter>('discrepancies');

  const [diffResult, setDiffResult] = useState<TableDiffResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  // Auto-select the best 2 comparable tables (e.g. Q1_ORDERS vs Q2_ORDERS)
  useEffect(() => {
    if (schema.tables.length < 2) return;
    const validA = schema.tables.some((t) => t.name === tableAName);
    const validB = schema.tables.some((t) => t.name === tableBName && t.name !== tableAName);
    if (validA && validB) return;

    // Pick pair with highest shared column count
    let bestPair: [string, string] = [schema.tables[0].name, schema.tables[1].name];
    let bestShared = -1;
    for (let i = 0; i < schema.tables.length; i++) {
      for (let j = i + 1; j < schema.tables.length; j++) {
        const setA = new Set(schema.tables[i].columns.map((c) => c.name.toLowerCase()));
        const shared = schema.tables[j].columns.filter((c) => setA.has(c.name.toLowerCase())).length;
        if (shared > bestShared) {
          bestShared = shared;
          bestPair = [schema.tables[i].name, schema.tables[j].name];
        }
      }
    }
    setTableAName(bestPair[0]);
    setTableBName(bestPair[1]);
  }, [schema.tables, tableAName, tableBName]);

  const tableA = useMemo(
    () => schema.tables.find((t) => t.name === tableAName),
    [schema.tables, tableAName],
  );
  const tableB = useMemo(
    () => schema.tables.find((t) => t.name === tableBName),
    [schema.tables, tableBName],
  );

  // Auto-pick best matching primary/ID key column whenever tableA or tableB changes
  useEffect(() => {
    if (!tableA || !tableB) return;
    const bColsLower = new Map(tableB.columns.map((c) => [c.name.toLowerCase(), c.name]));

    const sharedPk = tableA.columns.find(
      (c) => (c.isPrimaryKey || /id$|_id$|code$|key$/i.test(c.name)) && bColsLower.has(c.name.toLowerCase()),
    );
    if (sharedPk) {
      setKeyColA(sharedPk.name);
      setKeyColB(bColsLower.get(sharedPk.name.toLowerCase())!);
      return;
    }

    const firstShared = tableA.columns.find((c) => bColsLower.has(c.name.toLowerCase()));
    if (firstShared) {
      setKeyColA(firstShared.name);
      setKeyColB(bColsLower.get(firstShared.name.toLowerCase())!);
    } else {
      setKeyColA(tableA.primaryKeys[0] || tableA.columns[0]?.name || '');
      setKeyColB(tableB.primaryKeys[0] || tableB.columns[0]?.name || '');
    }
  }, [tableA, tableB]);

  // Auto-run diff cleanly whenever tables or keys change
  useEffect(() => {
    if (!tableA || !tableB || !keyColA || !keyColB) return;
    let cancelled = false;
    setLoading(true);
    setError('');

    void runTableDiff({
      tableA,
      tableB,
      keyColA,
      keyColB,
      normalizeKey,
    })
      .then((res) => {
        if (!cancelled) setDiffResult(res);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Unable to diff tables.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [tableA, tableB, keyColA, keyColB, normalizeKey]);

  const filteredRows = useMemo<DiffRowRecord[]>(() => {
    if (!diffResult) return [];
    if (statusFilter === 'all') return diffResult.rows;
    if (statusFilter === 'discrepancies') {
      return diffResult.rows.filter((r) => r.status !== 'unchanged');
    }
    return diffResult.rows.filter((r) => r.status === statusFilter);
  }, [diffResult, statusFilter]);

  // Build side-by-side numeric variance chart payload for primary currency/numeric metric
  const varianceChartPayload = useMemo<ChartPayload | null>(() => {
    if (!diffResult || diffResult.variances.length === 0) return null;
    const primaryVars = diffResult.variances.slice(0, 6);
    const rows = primaryVars.map((v) => ({
      metric: v.label,
      [diffResult.tableA]: v.totalA,
      [diffResult.tableB]: v.totalB,
    }));
    const firstCurrency = primaryVars.every((v) => v.isCurrency);
    return {
      id: `diff-var-${diffResult.tableA}-${diffResult.tableB}`,
      title: `Metric Comparison: ${diffResult.tableA} vs ${diffResult.tableB}`,
      subtitle: 'Exact aggregate totals across shared numeric columns',
      chartKind: 'bar',
      xKey: 'metric',
      yKey: diffResult.tableA,
      yKeys: [diffResult.tableA, diffResult.tableB],
      xLabel: 'Metric',
      yLabel: 'Total',
      sql: diffResult.sql,
      result: {
        columns: ['metric', diffResult.tableA, diffResult.tableB],
        rows,
        rowCount: rows.length,
        elapsedMs: diffResult.elapsedMs,
      },
      isCurrency: firstCurrency,
    };
  }, [diffResult]);

  const handleExportDiscrepancies = (fmt: 'csv' | 'xlsx') => {
    if (!diffResult) return;
    const targetRows = filteredRows.map((r) => {
      const obj: Record<string, unknown> = {
        match_key: r.key,
        diff_status: r.status.toUpperCase(),
        changes_summary:
          r.changedCells.length > 0
            ? r.changedCells
                .map((c) => `${c.column}: ${c.oldVal ?? 'NULL'} -> ${c.newVal ?? 'NULL'}`)
                .join(' | ')
            : '',
      };
      const sourceRow = r.rowB || r.rowA || {};
      for (const col of diffResult.sharedColumns) {
        obj[col] = sourceRow[col] ?? '';
      }
      return obj;
    });
    const cols = ['match_key', 'diff_status', 'changes_summary', ...diffResult.sharedColumns];
    const fname = `diff_${diffResult.tableA}_vs_${diffResult.tableB}`;
    if (fmt === 'xlsx') {
      exportRowsToXlsxFile(fname, 'DiffReport', cols, targetRows);
      onToast(`Exported ${targetRows.length} diff rows to Excel (.xlsx).`, 'success');
    } else {
      exportRowsToCsvFile(fname, cols, targetRows);
      onToast(`Exported ${targetRows.length} diff rows to CSV.`, 'success');
    }
  };

  if (schema.tables.length < 2) {
    return (
      <div className="border border-dashed border-[var(--border-strong)] bg-[var(--surface)] rounded-2xl p-8 sm:p-12 text-center space-y-4 max-w-xl mx-auto my-8">
        <div className="mx-auto w-12 h-12 rounded-xl bg-[var(--accent-soft)] text-[var(--accent-text)] flex items-center justify-center">
          <GitCompareArrows className="w-5 h-5" />
        </div>
        <div className="space-y-1.5">
          <h2 className="text-[18px] font-bold text-[var(--fg)]">
            Add a second file or sheet to compare
          </h2>
          <p className="text-[13.5px] text-[var(--muted)]">
            Drop another CSV, Excel sheet, or database table to see every added, removed, and
            modified cell side-by-side with numeric deltas.
          </p>
        </div>
        <button
          type="button"
          onClick={onAddFile}
          className="cursor-pointer min-h-[44px] px-5 rounded-lg bg-[var(--accent)] text-white text-[13.5px] font-semibold hover:brightness-105 inline-flex items-center gap-2"
        >
          <Plus className="w-4 h-4" />
          <span>Add Second File / Database</span>
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Top Diff Config Bar */}
      <section className="border border-[var(--border)] bg-[var(--surface)] rounded-xl p-4 space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
          <div className="space-y-1">
            <label className="text-[11.5px] font-medium text-[var(--muted)]">
              Baseline Table (A)
            </label>
            <select
              value={tableAName}
              onChange={(e) => setTableAName(e.target.value)}
              className="w-full min-h-[40px] px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg)] font-mono text-[12.5px] font-semibold text-[var(--fg)]"
            >
              {schema.tables.map((t) => (
                <option key={t.name} value={t.name}>
                  {t.name}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <label className="text-[11.5px] font-medium text-[var(--muted)]">
              Key Column (A)
            </label>
            <select
              value={keyColA}
              onChange={(e) => setKeyColA(e.target.value)}
              className="w-full min-h-[40px] px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg)] font-mono text-[12.5px] text-[var(--fg)]"
            >
              {(tableA?.columns || []).map((c) => (
                <option key={c.name} value={c.name}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <label className="text-[11.5px] font-medium text-[var(--muted)]">
              Updated Table (B)
            </label>
            <select
              value={tableBName}
              onChange={(e) => setTableBName(e.target.value)}
              className="w-full min-h-[40px] px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg)] font-mono text-[12.5px] font-semibold text-[var(--fg)]"
            >
              {schema.tables.map((t) => (
                <option key={t.name} value={t.name}>
                  {t.name}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <label className="text-[11.5px] font-medium text-[var(--muted)]">
              Key Column (B)
            </label>
            <select
              value={keyColB}
              onChange={(e) => setKeyColB(e.target.value)}
              className="w-full min-h-[40px] px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg)] font-mono text-[12.5px] text-[var(--fg)]"
            >
              {(tableB?.columns || []).map((c) => (
                <option key={c.name} value={c.name}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>

          <label className="min-h-[40px] px-3 rounded-lg border border-[var(--border)] bg-[var(--bg)] flex items-center gap-2 text-[12.5px] font-medium text-[var(--fg)] cursor-pointer">
            <input
              type="checkbox"
              checked={normalizeKey}
              onChange={(e) => setNormalizeKey(e.target.checked)}
              className="w-4 h-4 accent-[var(--accent)]"
            />
            <span>Trim &amp; ignore case</span>
          </label>
        </div>
      </section>

      {error && (
        <div className="p-4 rounded-xl border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 text-[13px] text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}

      {loading ? (
        <div className="p-12 border border-[var(--border)] bg-[var(--surface)] rounded-xl flex items-center justify-center gap-2.5 text-[13.5px] text-[var(--muted)]">
          <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)]" />
          <span>Comparing rows &amp; cell values in DuckDB-Wasm…</span>
        </div>
      ) : diffResult ? (
        <>
          {/* 4 Clickable Summary Status Cards */}
          <section className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {(
              [
                {
                  id: 'added',
                  label: 'Added in B',
                  count: diffResult.counts.added,
                  tone: 'text-emerald-700 dark:text-emerald-400',
                  ring: 'border-emerald-500',
                },
                {
                  id: 'removed',
                  label: 'Removed from A',
                  count: diffResult.counts.removed,
                  tone: 'text-rose-700 dark:text-rose-400',
                  ring: 'border-rose-500',
                },
                {
                  id: 'modified',
                  label: 'Modified Rows',
                  count: diffResult.counts.modified,
                  tone: 'text-amber-700 dark:text-amber-400',
                  ring: 'border-amber-500',
                },
                {
                  id: 'unchanged',
                  label: 'Unchanged',
                  count: diffResult.counts.unchanged,
                  tone: 'text-[var(--fg)]',
                  ring: 'border-[var(--accent)]',
                },
              ] as const
            ).map((card) => {
              const selected = statusFilter === card.id;
              return (
                <button
                  key={card.id}
                  type="button"
                  onClick={() =>
                    setStatusFilter((prev) => (prev === card.id ? 'discrepancies' : card.id))
                  }
                  className={`cursor-pointer text-left rounded-xl border bg-[var(--surface)] p-4 transition-colors ${
                    selected ? card.ring : 'border-[var(--border)] hover:border-[var(--border-strong)]'
                  }`}
                >
                  <div className="text-[12px] font-medium text-[var(--muted)]">{card.label}</div>
                  <div className={`mt-1 text-[26px] font-bold font-mono tabular-nums ${card.tone}`}>
                    {card.count.toLocaleString()}
                  </div>
                </button>
              );
            })}
          </section>

          {/* Schema Differences Strip (only when columns differ) */}
          {diffResult.schemaDiff.length > 0 && (
            <section className="border border-[var(--border)] bg-[var(--surface)] rounded-xl p-4 flex flex-wrap items-center gap-x-5 gap-y-2 text-[12.5px]">
              <span className="font-semibold text-[var(--fg)]">Schema changes:</span>
              {diffResult.schemaDiff.map((sd) => (
                <span key={sd.column} className="font-mono">
                  {sd.status === 'added' && (
                    <span className="text-emerald-700 dark:text-emerald-400">
                      + {sd.column} ({sd.typeB})
                    </span>
                  )}
                  {sd.status === 'removed' && (
                    <span className="text-rose-700 dark:text-rose-400">
                      - {sd.column} ({sd.typeA})
                    </span>
                  )}
                  {sd.status === 'type-changed' && (
                    <span className="text-amber-700 dark:text-amber-400">
                      ~ {sd.column} ({sd.typeA} → {sd.typeB})
                    </span>
                  )}
                </span>
              ))}
            </section>
          )}

          {/* Numeric Variance Summary + Side-by-Side Comparison Visual */}
          {diffResult.variances.length > 0 && (
            <section className="grid grid-cols-1 lg:grid-cols-12 gap-4">
              <div className="lg:col-span-5 border border-[var(--border)] bg-[var(--surface)] rounded-xl p-4 space-y-3">
                <div className="text-[14px] font-semibold text-[var(--fg)]">
                  Numeric Variance ({diffResult.tableA} → {diffResult.tableB})
                </div>
                <div className="divide-y divide-[var(--border)]">
                  {diffResult.variances.slice(0, 6).map((v) => {
                    const positive = v.delta > 0;
                    const negative = v.delta < 0;
                    return (
                      <div key={v.column} className="py-2.5 flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <div className="text-[13px] font-medium text-[var(--fg)] truncate">
                            {v.label}
                          </div>
                          <div className="text-[11.5px] font-mono tabular-nums text-[var(--muted)]">
                            {formatCompactMetric(v.totalA, {
                              isCurrency: v.isCurrency,
                              isPercent: v.isPercent,
                            })}{' '}
                            →{' '}
                            {formatCompactMetric(v.totalB, {
                              isCurrency: v.isCurrency,
                              isPercent: v.isPercent,
                            })}
                          </div>
                        </div>
                        <div className="text-right font-mono tabular-nums shrink-0">
                          <div
                            className={`text-[13px] font-semibold inline-flex items-center gap-1 ${
                              positive
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : negative
                                  ? 'text-rose-700 dark:text-rose-400'
                                  : 'text-[var(--muted)]'
                            }`}
                          >
                            {positive && <TrendingUp className="w-3.5 h-3.5" />}
                            {negative && <TrendingDown className="w-3.5 h-3.5" />}
                            <span>
                              {positive ? '+' : ''}
                              {formatCompactMetric(v.delta, {
                                isCurrency: v.isCurrency,
                                isPercent: v.isPercent,
                              })}
                            </span>
                          </div>
                          {v.deltaPct !== null && (
                            <div className="text-[11px] text-[var(--muted)]">
                              {positive ? '+' : ''}
                              {v.deltaPct}%
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {varianceChartPayload && (
                <div className="lg:col-span-7">
                  <StudioChartCard chart={varianceChartPayload} height={270} />
                </div>
              )}
            </section>
          )}

          {/* Cell-Level Diff Table */}
          <section className="border border-[var(--border)] bg-[var(--surface)] rounded-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-[var(--border)] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-1 p-1 rounded-lg bg-[var(--surface-alt)] overflow-x-auto no-scrollbar max-w-full">
                {(
                  [
                    { id: 'discrepancies', label: 'Discrepancies' },
                    { id: 'all', label: 'All Rows' },
                    { id: 'modified', label: `Modified (${diffResult.counts.modified})` },
                    { id: 'added', label: `Added (${diffResult.counts.added})` },
                    { id: 'removed', label: `Removed (${diffResult.counts.removed})` },
                  ] as const
                ).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setStatusFilter(f.id)}
                    className={`cursor-pointer min-h-[34px] px-3 rounded-md text-[12px] font-medium whitespace-nowrap shrink-0 ${
                      statusFilter === f.id
                        ? 'bg-[var(--surface)] text-[var(--fg)] shadow-xs'
                        : 'text-[var(--muted)] hover:text-[var(--fg)]'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => handleExportDiscrepancies('csv')}
                  className="cursor-pointer min-h-[36px] px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] text-[12px] font-medium text-[var(--fg)] hover:border-[var(--accent)] inline-flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>CSV</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleExportDiscrepancies('xlsx')}
                  className="cursor-pointer min-h-[36px] px-3 rounded-lg bg-[var(--accent)] text-white text-[12px] font-medium hover:brightness-105 inline-flex items-center gap-1.5"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                  <span>Export Diff (.xlsx)</span>
                </button>
              </div>
            </div>

            <div className="overflow-x-auto sidebar-scroll">
              <table className="w-full border-collapse text-left text-[12.5px]">
                <thead>
                  <tr className="bg-[var(--surface-alt)]/75 border-b border-[var(--border)] text-[var(--muted)]">
                    <th className="sticky left-0 z-10 bg-[var(--surface-alt)] px-3.5 py-2.5 font-semibold text-[var(--fg)] border-r border-[var(--border)] whitespace-nowrap">
                      Status · {keyColA}
                    </th>
                    {diffResult.sharedColumns
                      .filter((c) => c.toLowerCase() !== keyColA.toLowerCase())
                      .map((col) => (
                        <th key={col} className="px-3.5 py-2.5 font-semibold whitespace-nowrap">
                          {col}
                        </th>
                      ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {filteredRows.length === 0 ? (
                    <tr>
                      <td
                        colSpan={Math.max(1, diffResult.sharedColumns.length)}
                        className="px-4 py-10 text-center text-[var(--muted)]"
                      >
                        Zero discrepancies found for this filter.
                      </td>
                    </tr>
                  ) : (
                    filteredRows.slice(0, 200).map((r) => {
                      const changedMap = new Map(r.changedCells.map((c) => [c.column, c]));
                      const rowBg =
                        r.status === 'added'
                          ? 'bg-emerald-50/55 dark:bg-emerald-950/20'
                          : r.status === 'removed'
                            ? 'bg-rose-50/55 dark:bg-rose-950/20'
                            : r.status === 'modified'
                              ? 'bg-amber-50/35 dark:bg-amber-950/15'
                              : '';
                      const statusColor =
                        r.status === 'added'
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : r.status === 'removed'
                            ? 'text-rose-700 dark:text-rose-400'
                            : r.status === 'modified'
                              ? 'text-amber-700 dark:text-amber-400'
                              : 'text-[var(--muted)]';
                      const activeSource = r.rowB || r.rowA || {};

                      return (
                        <tr key={`${r.status}-${r.key}`} className={rowBg}>
                          <td className="sticky left-0 z-10 bg-[var(--surface)] px-3.5 py-2 border-r border-[var(--border)] whitespace-nowrap font-mono">
                            <span className={`font-semibold mr-2 uppercase text-[10.5px] ${statusColor}`}>
                              {r.status === 'added'
                                ? '+ ADD'
                                : r.status === 'removed'
                                  ? '- REM'
                                  : r.status === 'modified'
                                    ? '~ MOD'
                                    : '= OK'}
                            </span>
                            <span className="font-semibold text-[var(--fg)]">{r.key}</span>
                          </td>

                          {diffResult.sharedColumns
                            .filter((c) => c.toLowerCase() !== keyColA.toLowerCase())
                            .map((col) => {
                              const diffCell = changedMap.get(col);
                              if (diffCell) {
                                return (
                                  <td key={col} className="px-3.5 py-2 whitespace-nowrap font-mono">
                                    <span className="line-through text-rose-600/80 dark:text-rose-400/80 mr-1.5">
                                      {formatCellValue(diffCell.oldVal)}
                                    </span>
                                    <ArrowRight className="w-3 h-3 inline text-[var(--muted)] mr-1.5" />
                                    <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                                      {formatCellValue(diffCell.newVal)}
                                    </span>
                                    {diffCell.numericDelta !== undefined && (
                                      <span className="ml-1.5 text-[11px] text-[var(--muted)]">
                                        ({diffCell.numericDelta > 0 ? '+' : ''}
                                        {diffCell.numericDelta.toLocaleString()})
                                      </span>
                                    )}
                                  </td>
                                );
                              }
                              return (
                                <td
                                  key={col}
                                  className="px-3.5 py-2 whitespace-nowrap text-[var(--fg)] max-w-[220px] truncate"
                                >
                                  {formatCellValue(activeSource[col])}
                                </td>
                              );
                            })}
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </>
      ) : null}
    </div>
  );
}
