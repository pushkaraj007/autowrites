import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  BarChart3,
  Calculator,
  ChevronLeft,
  ChevronRight,
  Download,
  FileSpreadsheet,
  Filter,
  Info,
  Loader2,
  Plus,
  Search,
  Table2,
  X,
} from 'lucide-react';
import type { AggOp, AnalyzedSchema, DuckDbQueryResult, ParsedTable } from '../../engine/types.ts';
import {
  exportRowsToCsvFile,
  exportRowsToXlsxFile,
  formatCellValue,
  formatCompactMetric,
  profileTableExact,
  queryTableGrid,
  runPivotTable,
  type ExactColumnProfile,
  type ExactTableProfile,
  type GridFilterRule,
  type PivotConfig,
  type PivotResult,
} from '../../engine/workbenchEngine.ts';
import { FormulaColumnSheet } from './FormulaColumnSheet.tsx';

interface ExploreViewProps {
  schema: AnalyzedSchema;
  activeTable: string;
  onSelectTable: (tableName: string) => void;
  onTableMutated: (updatedTable: ParsedTable, ddl: string) => void;
  onQuickChartColumn: (tableName: string, colName: string) => void;
  onToast: (msg: string, type?: 'success' | 'error' | 'info') => void;
}

type ExploreMode = 'grid' | 'pivot' | 'audit';

function MiniHistogram({
  col,
  onClickValue,
}: {
  col: ExactColumnProfile;
  onClickValue?: (val: string) => void;
}) {
  if (col.bins.length === 0) {
    return (
      <div className="h-9 flex items-center text-[11px] text-[var(--muted)] font-mono">
        No distribution
      </div>
    );
  }
  const maxCnt = Math.max(...col.bins.map((b) => b.count), 1);

  return (
    <div className="h-9 flex items-end gap-[3px] pt-1">
      {col.bins.map((bin, idx) => {
        const pct = Math.max(10, Math.round((bin.count / maxCnt) * 100));
        const clickable = Boolean(bin.filterValue && onClickValue);
        return (
          <button
            key={`${bin.label}-${idx}`}
            type="button"
            disabled={!clickable}
            onClick={() => bin.filterValue && onClickValue?.(bin.filterValue)}
            title={`${bin.label}: ${bin.count.toLocaleString()} rows${clickable ? ' (click to filter)' : ''}`}
            className={`flex-1 min-w-[6px] h-full flex items-end group ${
              clickable ? 'cursor-pointer' : 'cursor-default'
            }`}
          >
            <span
              style={{ height: `${pct}%` }}
              className={`w-full rounded-t-[2px] transition-colors ${
                clickable
                  ? 'bg-[var(--accent)]/75 group-hover:bg-[var(--accent)]'
                  : 'bg-[var(--accent)]/60'
              }`}
            />
          </button>
        );
      })}
    </div>
  );
}

export function ExploreView({
  schema,
  activeTable,
  onSelectTable,
  onTableMutated,
  onQuickChartColumn,
  onToast,
}: ExploreViewProps) {
  const [mode, setMode] = useState<ExploreMode>('grid');
  const [profile, setProfile] = useState<ExactTableProfile | null>(null);
  const [loadingProfile, setLoadingProfile] = useState(false);

  // Grid State
  const [search, setSearch] = useState('');
  const [filters, setFilters] = useState<GridFilterRule[]>([]);
  const [sortCol, setSortCol] = useState<string | undefined>(undefined);
  const [sortDir, setSortDir] = useState<'ASC' | 'DESC'>('ASC');
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(50);
  const [gridData, setGridData] = useState<DuckDbQueryResult | null>(null);
  const [filteredCount, setFilteredCount] = useState(0);
  const [loadingGrid, setLoadingGrid] = useState(false);
  const [gridError, setGridError] = useState('');

  // Formula Column Studio State
  const [formulaOpen, setFormulaOpen] = useState(false);

  // Pivot Table State
  const [pivotRowDim, setPivotRowDim] = useState('');
  const [pivotColDim, setPivotColDim] = useState('');
  const [pivotValCol, setPivotValCol] = useState('');
  const [pivotAgg, setPivotAgg] = useState<AggOp>('SUM');
  const [pivotShowPct, setPivotShowPct] = useState(false);
  const [pivotResult, setPivotResult] = useState<PivotResult | null>(null);
  const [loadingPivot, setLoadingPivot] = useState(false);

  const currentAnalyzedTable = useMemo(
    () => schema.tables.find((t) => t.name === activeTable),
    [schema.tables, activeTable],
  );

  // Load exact DuckDB column profile + histograms when activeTable changes
  const refreshProfile = useCallback(async () => {
    if (!activeTable) return;
    setLoadingProfile(true);
    try {
      const p = await profileTableExact(activeTable, currentAnalyzedTable);
      setProfile(p);
      setFilters([]);
      setSearch('');
      setSortCol(undefined);
      setPage(0);

      // Seed sensible default Pivot dimensions
      const dims = p.columns.filter((c) => !c.isNumeric && !c.isDate && c.distinctCount <= 40);
      setPivotRowDim(p.primaryDimension?.name || dims[0]?.name || p.columns[0]?.name || '');
      setPivotColDim(dims.find((d) => d.name !== (p.primaryDimension?.name || dims[0]?.name))?.name || '');
      setPivotValCol(p.primaryMeasure?.name || '');
      setPivotAgg(p.primaryMeasure?.isPercent ? 'AVG' : p.primaryMeasure ? 'SUM' : 'COUNT');
    } catch (err) {
      setGridError(err instanceof Error ? err.message : 'Unable to profile table.');
    } finally {
      setLoadingProfile(false);
    }
  }, [activeTable, currentAnalyzedTable]);

  useEffect(() => {
    void refreshProfile();
  }, [refreshProfile]);

  // Execute live grid query whenever search/filters/sort/page changes
  useEffect(() => {
    if (!profile || mode !== 'grid') return;
    let cancelled = false;
    setLoadingGrid(true);
    setGridError('');

    const timer = window.setTimeout(async () => {
      try {
        const res = await queryTableGrid({
          tableName: profile.tableName,
          columns: profile.columns.map((c) => c.name),
          search,
          filters,
          sortCol,
          sortDir,
          page,
          pageSize,
        });
        if (!cancelled) {
          setGridData(res.result);
          setFilteredCount(res.filteredCount);
        }
      } catch (err) {
        if (!cancelled) {
          setGridError(err instanceof Error ? err.message : 'Query failed.');
        }
      } finally {
        if (!cancelled) setLoadingGrid(false);
      }
    }, search ? 150 : 0);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [profile, mode, search, filters, sortCol, sortDir, page, pageSize]);

  // Execute Pivot Table whenever pivot controls change
  useEffect(() => {
    if (!profile || mode !== 'pivot' || !pivotRowDim) return;
    let cancelled = false;
    setLoadingPivot(true);

    const cfg: PivotConfig = {
      tableName: profile.tableName,
      rowDim: pivotRowDim,
      colDim: pivotColDim,
      valueCol: pivotValCol,
      agg: pivotAgg,
      showPctOfTotal: pivotShowPct,
    };

    void runPivotTable(cfg, profile)
      .then((res) => {
        if (!cancelled) setPivotResult(res);
      })
      .catch((err) => {
        if (!cancelled) {
          onToast(err instanceof Error ? err.message : 'Pivot calculation failed.', 'error');
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingPivot(false);
      });

    return () => {
      cancelled = true;
    };
  }, [profile, mode, pivotRowDim, pivotColDim, pivotValCol, pivotAgg, pivotShowPct, onToast]);

  const handleToggleSort = (colName: string) => {
    setPage(0);
    if (sortCol === colName) {
      if (sortDir === 'ASC') setSortDir('DESC');
      else setSortCol(undefined);
    } else {
      setSortCol(colName);
      setSortDir('ASC');
    }
  };

  const handleHistogramFilter = (column: string, value: string) => {
    setMode('grid');
    setPage(0);
    setFilters((prev) => {
      const exists = prev.some((f) => f.column === column && f.value === value && f.operator === '=');
      if (exists) return prev.filter((f) => !(f.column === column && f.value === value));
      return [
        ...prev.filter((f) => f.column !== column),
        { id: `${column}-${Date.now()}`, column, operator: '=', value },
      ];
    });
  };

  const handleFormulaCreated = useCallback(
    async (updatedTable: ParsedTable, ddl: string, colName: string) => {
      onTableMutated(updatedTable, ddl);
      onToast(`Added calculated column "${colName}" to ${activeTable}.`, 'success');
      await refreshProfile();
    },
    [onTableMutated, onToast, activeTable, refreshProfile],
  );

  const handleExportPivotXlsx = () => {
    if (!pivotResult) return;
    const cols = [pivotResult.rowDim, ...pivotResult.colValues, 'Row Total'];
    const rows = pivotResult.rows.map((r) => {
      const obj: Record<string, unknown> = { [pivotResult.rowDim]: r.rowKey };
      for (const cv of pivotResult.colValues) obj[cv] = r.cells[cv] ?? 0;
      obj['Row Total'] = r.rowTotal;
      return obj;
    });
    const totalRow: Record<string, unknown> = { [pivotResult.rowDim]: 'Grand Total' };
    for (const cv of pivotResult.colValues) totalRow[cv] = pivotResult.colTotals[cv] ?? 0;
    totalRow['Row Total'] = pivotResult.grandTotal;
    rows.push(totalRow);

    exportRowsToXlsxFile(`${activeTable}_pivot`, 'Pivot', cols, rows);
    onToast('Exported Pivot Table to Excel (.xlsx).', 'success');
  };

  const totalPages = Math.max(1, Math.ceil(filteredCount / pageSize));
  const colMetaMap = useMemo(
    () => new Map((profile?.columns || []).map((c) => [c.name, c])),
    [profile],
  );

  // Suggest a realistic formula based on actual numeric columns in the table
  const numericCols = useMemo(
    () => (profile?.columns || []).filter((c) => c.isNumeric),
    [profile],
  );

  return (
    <div className="space-y-4">
      {/* Top Toolbar: Table Selector + Mode Switcher + Formula & Export Actions */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {schema.tables.length > 1 && (
            <select
              aria-label="Active table"
              value={activeTable}
              onChange={(e) => onSelectTable(e.target.value)}
              className="min-h-[40px] px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] text-[13px] font-mono font-semibold text-[var(--fg)] focus:border-[var(--accent)] focus:outline-none"
            >
              {schema.tables.map((t) => (
                <option key={t.name} value={t.name}>
                  {t.name} ({(t.rowCountHint ?? 0).toLocaleString()} rows)
                </option>
              ))}
            </select>
          )}

          {/* Segmented Mode Control */}
          <div className="inline-flex items-center p-1 rounded-lg bg-[var(--surface-alt)] border border-[var(--border)]">
            {(
              [
                { id: 'grid', label: 'Data Grid', icon: Table2 },
                { id: 'pivot', label: 'Pivot Table', icon: BarChart3 },
                { id: 'audit', label: 'Audit', icon: Info },
              ] as const
            ).map((m) => {
              const Icon = m.icon;
              const active = mode === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setMode(m.id)}
                  className={`cursor-pointer min-h-[34px] px-3 rounded-md text-[12.5px] font-medium inline-flex items-center gap-1.5 whitespace-nowrap ${
                    active
                      ? 'bg-[var(--surface)] text-[var(--fg)] shadow-xs'
                      : 'text-[var(--muted)] hover:text-[var(--fg)]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{m.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setFormulaOpen(true)}
            className="cursor-pointer min-h-[40px] sm:min-h-[36px] px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] text-[12.5px] font-medium text-[var(--fg)] hover:border-[var(--accent)] hover:text-[var(--accent-text)] inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <Calculator className="w-3.5 h-3.5" />
            <span>Add Formula</span>
          </button>

          {mode === 'grid' && gridData && (
            <>
              <button
                type="button"
                onClick={() => {
                  exportRowsToCsvFile(activeTable, gridData.columns, gridData.rows);
                  onToast('Exported current view to CSV.', 'success');
                }}
                className="cursor-pointer min-h-[40px] sm:min-h-[36px] px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] text-[12.5px] font-medium text-[var(--fg)] hover:border-[var(--accent)] inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                <span>CSV</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  exportRowsToXlsxFile(activeTable, activeTable, gridData.columns, gridData.rows);
                  onToast('Exported current view to Excel (.xlsx).', 'success');
                }}
                className="cursor-pointer min-h-[40px] sm:min-h-[36px] px-3 rounded-lg bg-[var(--accent)] text-white text-[12.5px] font-medium hover:brightness-105 inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                <span>Excel</span>
              </button>
            </>
          )}

          {mode === 'pivot' && pivotResult && (
            <button
              type="button"
              onClick={handleExportPivotXlsx}
              className="cursor-pointer min-h-[40px] sm:min-h-[36px] px-3.5 rounded-lg bg-[var(--accent)] text-white text-[12.5px] font-medium hover:brightness-105 inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              <span>Export Pivot (.xlsx)</span>
            </button>
          )}
        </div>
      </div>

      {/* Live Column Profile Strip (DuckDB Local UI Style Histograms) */}
      {mode === 'grid' && (
        <section aria-label="Column distribution profiles">
          {loadingProfile ? (
            <div className="flex gap-3 overflow-x-auto pb-1 no-scrollbar">
              {[1, 2, 3, 4, 5].map((i) => (
                <div key={i} className="w-[196px] h-[112px] shrink-0 rounded-xl skeleton-shimmer" />
              ))}
            </div>
          ) : profile ? (
            <div className="flex gap-3 overflow-x-auto pb-1.5 sidebar-scroll">
              {profile.columns.map((col) => {
                const activeF = filters.find((f) => f.column === col.name);
                return (
                  <div
                    key={col.name}
                    className={`w-[205px] shrink-0 rounded-xl border bg-[var(--surface)] p-3 flex flex-col justify-between gap-1.5 ${
                      activeF ? 'border-[var(--accent)]' : 'border-[var(--border)]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-1.5">
                      <div className="min-w-0">
                        <div className="text-[12.5px] font-semibold text-[var(--fg)] truncate">
                          {col.displayLabel}
                        </div>
                        <div className="text-[10.5px] font-mono text-[var(--muted)] truncate">
                          {col.rawType.replace(/\(.+\)/, '')} · {col.distinctCount.toLocaleString()}{' '}
                          unique
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => onQuickChartColumn(profile.tableName, col.name)}
                        title={`Chart ${col.displayLabel}`}
                        aria-label={`Chart ${col.displayLabel}`}
                        className="cursor-pointer w-7 h-7 rounded-md text-[var(--muted)] hover:text-[var(--accent-text)] hover:bg-[var(--surface-alt)] inline-flex items-center justify-center shrink-0"
                      >
                        <BarChart3 className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    <MiniHistogram
                      col={col}
                      onClickValue={(val) => handleHistogramFilter(col.name, val)}
                    />

                    <div className="flex items-center justify-between text-[10.5px] font-mono tabular-nums text-[var(--muted)] pt-0.5 border-t border-[var(--border)]/70">
                      <span className="truncate max-w-[125px]">
                        {col.isNumeric && col.min !== undefined && col.max !== undefined
                          ? `${formatCompactMetric(Number(col.min), { isCurrency: col.isCurrency, isPercent: col.isPercent })}–${formatCompactMetric(Number(col.max), { isCurrency: col.isCurrency, isPercent: col.isPercent })}`
                          : col.isDate && col.min && col.max
                            ? `${col.min.slice(0, 7)}–${col.max.slice(0, 7)}`
                            : col.bins[0]?.label || 'Text'}
                      </span>
                      <span className={col.nullPct > 0 ? 'text-amber-600 dark:text-amber-400' : ''}>
                        {col.nullPct > 0 ? `${col.nullPct}% null` : '0% null'}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : null}
        </section>
      )}

      {/* MODE 1: INTERACTIVE SPREADSHEET GRID */}
      {mode === 'grid' && (
        <section className="border border-[var(--border)] bg-[var(--surface)] rounded-xl overflow-hidden">
          {/* Search + Active Filters Bar */}
          <div className="p-3 sm:px-4 border-b border-[var(--border)] flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div className="relative flex-1 max-w-md">
              <Search className="w-4 h-4 text-[var(--muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(0);
                }}
                placeholder={`Search across all ${profile?.columns.length || 0} columns…`}
                className="w-full min-h-[40px] sm:min-h-[36px] pl-9 pr-8 rounded-lg border border-[var(--border-strong)] bg-[var(--bg)] text-[13px] text-[var(--fg)] placeholder:text-[var(--muted)] focus:border-[var(--accent)] focus:outline-none"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  aria-label="Clear search"
                  className="cursor-pointer absolute right-2 top-1/2 -translate-y-1/2 p-1 text-[var(--muted)] hover:text-[var(--fg)]"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 text-[12px] text-[var(--muted)] font-mono tabular-nums">
              {filters.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setFilters((prev) => prev.filter((x) => x.id !== f.id))}
                  className="cursor-pointer inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[var(--accent-soft)] text-[var(--accent-text)] font-sans text-[12px] font-medium"
                >
                  <Filter className="w-3 h-3" />
                  <span>
                    {f.column} {f.operator} {f.value}
                  </span>
                  <X className="w-3 h-3" />
                </button>
              ))}
              {filters.length > 0 && (
                <button
                  type="button"
                  onClick={() => setFilters([])}
                  className="cursor-pointer text-[12px] font-sans text-[var(--muted)] hover:text-[var(--fg)] underline"
                >
                  Clear all
                </button>
              )}
              <span>
                {filteredCount.toLocaleString()} of {(profile?.rowCount ?? 0).toLocaleString()} rows
              </span>
            </div>
          </div>

          {gridError && (
            <div className="p-4 text-[13px] text-rose-600 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/20 border-b border-[var(--border)]">
              {gridError}
            </div>
          )}

          {/* High-Density Sortable Data Table */}
          <div className="overflow-x-auto sidebar-scroll">
            <table className="w-full border-collapse text-left">
              <thead>
                <tr className="bg-[var(--surface-alt)]/75 border-b border-[var(--border)]">
                  {(gridData?.columns || profile?.columns.map((c) => c.name) || []).map((col) => {
                    const meta = colMetaMap.get(col);
                    const sorted = sortCol === col;
                    return (
                      <th
                        key={col}
                        className={`px-3.5 py-2.5 text-[12px] font-semibold text-[var(--fg)] whitespace-nowrap select-none ${
                          meta?.isNumeric ? 'text-right' : 'text-left'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => handleToggleSort(col)}
                          className={`cursor-pointer inline-flex items-center gap-1 hover:text-[var(--accent-text)] ${
                            meta?.isNumeric ? 'flex-row-reverse' : ''
                          }`}
                        >
                          <span>{meta?.displayLabel || col}</span>
                          {sorted ? (
                            sortDir === 'ASC' ? (
                              <ArrowUp className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                            ) : (
                              <ArrowDown className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                            )
                          ) : (
                            <ArrowUpDown className="w-3 h-3 opacity-35" />
                          )}
                        </button>
                      </th>
                    );
                  })}
                </tr>
              </thead>

              <tbody className="divide-y divide-[var(--border)] text-[13px]">
                {loadingGrid && !gridData ? (
                  [1, 2, 3, 4, 5, 6].map((r) => (
                    <tr key={r}>
                      <td colSpan={Math.max(1, profile?.columns.length || 4)} className="px-4 py-3">
                        <div className="h-4 rounded skeleton-shimmer" />
                      </td>
                    </tr>
                  ))
                ) : !gridData || gridData.rows.length === 0 ? (
                  <tr>
                    <td
                      colSpan={Math.max(1, profile?.columns.length || 1)}
                      className="px-4 py-12 text-center text-[13.5px] text-[var(--muted)]"
                    >
                      No rows match your current search or filter.
                    </td>
                  </tr>
                ) : (
                  gridData.rows.map((row, rIdx) => (
                    <tr
                      key={rIdx}
                      className="hover:bg-[var(--surface-alt)]/55 transition-colors"
                    >
                      {gridData.columns.map((col) => {
                        const meta = colMetaMap.get(col);
                        const val = row[col];
                        const isNull = val === null || val === undefined || val === '';
                        return (
                          <td
                            key={col}
                            className={`px-3.5 py-2 whitespace-nowrap max-w-[260px] truncate ${
                              meta?.isNumeric
                                ? 'text-right font-mono tabular-nums text-[12.5px]'
                                : meta?.isDate
                                  ? 'font-mono tabular-nums text-[12.5px]'
                                  : ''
                            } ${isNull ? 'text-[var(--muted)]/55 italic' : 'text-[var(--fg)]'}`}
                            title={isNull ? 'NULL' : String(val)}
                          >
                            {formatCellValue(val, {
                              isCurrency: meta?.isCurrency,
                              isPercent: meta?.isPercent,
                            })}
                          </td>
                        );
                      })}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {/* Pagination Footer */}
          <div className="px-4 py-2.5 border-t border-[var(--border)] bg-[var(--surface-alt)]/40 flex flex-wrap items-center justify-between gap-3 text-[12px] text-[var(--muted)]">
            <div className="flex items-center gap-2">
              <span>Rows per page</span>
              <select
                aria-label="Rows per page"
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setPage(0);
                }}
                className="min-h-[32px] px-2 rounded border border-[var(--border-strong)] bg-[var(--surface)] text-[var(--fg)] font-mono"
              >
                <option value={25}>25</option>
                <option value={50}>50</option>
                <option value={100}>100</option>
                <option value={250}>250</option>
              </select>
            </div>

            <div className="flex items-center gap-2 font-mono tabular-nums">
              <span>
                Page {page + 1} of {totalPages}
              </span>
              <button
                type="button"
                disabled={page === 0}
                onClick={() => setPage((p) => Math.max(0, p - 1))}
                aria-label="Previous page"
                className="cursor-pointer min-h-[34px] min-w-[34px] inline-flex items-center justify-center rounded-md border border-[var(--border-strong)] bg-[var(--surface)] text-[var(--fg)] disabled:opacity-40"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                disabled={page + 1 >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
                aria-label="Next page"
                className="cursor-pointer min-h-[34px] min-w-[34px] inline-flex items-center justify-center rounded-md border border-[var(--border-strong)] bg-[var(--surface)] text-[var(--fg)] disabled:opacity-40"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        </section>
      )}

      {/* MODE 2: EXCEL-STYLE PIVOT TABLE */}
      {mode === 'pivot' && profile && (
        <section className="space-y-4">
          <div className="border border-[var(--border)] bg-[var(--surface)] rounded-xl p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
            <div className="space-y-1">
              <label className="text-[11.5px] font-medium text-[var(--muted)]">Rows</label>
              <select
                value={pivotRowDim}
                onChange={(e) => setPivotRowDim(e.target.value)}
                className="w-full min-h-[40px] px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg)] text-[13px] text-[var(--fg)]"
              >
                {profile.columns.map((c) => (
                  <option key={c.name} value={c.name}>
                    {c.displayLabel}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label className="text-[11.5px] font-medium text-[var(--muted)]">
                Columns (optional)
              </label>
              <select
                value={pivotColDim}
                onChange={(e) => setPivotColDim(e.target.value)}
                className="w-full min-h-[40px] px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg)] text-[13px] text-[var(--fg)]"
              >
                <option value="">None (1D summary)</option>
                {profile.columns
                  .filter((c) => c.name !== pivotRowDim)
                  .map((c) => (
                    <option key={c.name} value={c.name}>
                      {c.displayLabel}
                    </option>
                  ))}
              </select>
            </div>

            <div className="space-y-1">
              <label className="text-[11.5px] font-medium text-[var(--muted)]">Values</label>
              <select
                value={pivotValCol}
                onChange={(e) => {
                  const col = e.target.value;
                  setPivotValCol(col);
                  const meta = colMetaMap.get(col);
                  if (!col) setPivotAgg('COUNT');
                  else if (meta?.isPercent) setPivotAgg('AVG');
                  else if (pivotAgg === 'COUNT') setPivotAgg('SUM');
                }}
                className="w-full min-h-[40px] px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg)] text-[13px] text-[var(--fg)]"
              >
                <option value="">Row Count (*)</option>
                {numericCols.map((c) => (
                  <option key={c.name} value={c.name}>
                    {c.displayLabel}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label className="text-[11.5px] font-medium text-[var(--muted)]">Summarize by</label>
              <select
                value={pivotAgg}
                onChange={(e) => setPivotAgg(e.target.value as AggOp)}
                className="w-full min-h-[40px] px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg)] text-[13px] font-mono text-[var(--fg)]"
              >
                <option value="SUM">SUM</option>
                <option value="AVG">AVG</option>
                <option value="COUNT">COUNT</option>
                <option value="MIN">MIN</option>
                <option value="MAX">MAX</option>
              </select>
            </div>

            <label className="min-h-[40px] px-3 rounded-lg border border-[var(--border)] bg-[var(--bg)] flex items-center gap-2 text-[12.5px] font-medium text-[var(--fg)] cursor-pointer">
              <input
                type="checkbox"
                checked={pivotShowPct}
                onChange={(e) => setPivotShowPct(e.target.checked)}
                className="w-4 h-4 accent-[var(--accent)]"
              />
              <span>Show % of total</span>
            </label>
          </div>

          <div className="border border-[var(--border)] bg-[var(--surface)] rounded-xl overflow-hidden">
            {loadingPivot ? (
              <div className="p-10 flex items-center justify-center gap-2 text-[13px] text-[var(--muted)]">
                <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)]" />
                <span>Calculating pivot matrix in DuckDB-Wasm…</span>
              </div>
            ) : pivotResult ? (
              <div className="overflow-x-auto sidebar-scroll">
                <table className="w-full border-collapse text-left">
                  <thead>
                    <tr className="bg-[var(--surface-alt)] border-b border-[var(--border)]">
                      <th className="sticky left-0 z-10 bg-[var(--surface-alt)] px-4 py-2.5 text-[12px] font-semibold text-[var(--fg)] border-r border-[var(--border)] whitespace-nowrap">
                        {colMetaMap.get(pivotResult.rowDim)?.displayLabel || pivotResult.rowDim}
                      </th>
                      {pivotResult.colValues.map((cv) => (
                        <th
                          key={cv}
                          className="px-3.5 py-2.5 text-right text-[12px] font-semibold text-[var(--fg)] whitespace-nowrap"
                        >
                          {cv}
                        </th>
                      ))}
                      {pivotResult.colDim && (
                        <th className="px-4 py-2.5 text-right text-[12px] font-bold text-[var(--accent-text)] bg-[var(--accent-soft)]/50 border-l border-[var(--border)] whitespace-nowrap">
                          Row Total
                        </th>
                      )}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)] text-[13px]">
                    {pivotResult.rows.map((r) => (
                      <tr key={r.rowKey} className="hover:bg-[var(--surface-alt)]/50">
                        <td className="sticky left-0 z-10 bg-[var(--surface)] px-4 py-2.5 font-medium text-[var(--fg)] border-r border-[var(--border)] whitespace-nowrap">
                          {r.rowKey}
                        </td>
                        {pivotResult.colValues.map((cv) => {
                          const v = r.cells[cv] ?? 0;
                          const pct =
                            pivotResult.grandTotal > 0
                              ? Math.round((v / pivotResult.grandTotal) * 1000) / 10
                              : 0;
                          return (
                            <td
                              key={cv}
                              className="px-3.5 py-2.5 text-right font-mono tabular-nums text-[12.5px] text-[var(--fg)] whitespace-nowrap"
                            >
                              {pivotShowPct
                                ? `${pct}%`
                                : formatCellValue(v, {
                                    isCurrency: pivotResult.isCurrency,
                                    isPercent: pivotResult.isPercent,
                                  })}
                            </td>
                          );
                        })}
                        {pivotResult.colDim && (
                          <td className="px-4 py-2.5 text-right font-mono font-semibold tabular-nums text-[12.5px] text-[var(--fg)] bg-[var(--surface-alt)]/35 border-l border-[var(--border)] whitespace-nowrap">
                            {pivotShowPct && pivotResult.grandTotal > 0
                              ? `${Math.round((r.rowTotal / pivotResult.grandTotal) * 1000) / 10}%`
                              : formatCellValue(r.rowTotal, {
                                  isCurrency: pivotResult.isCurrency,
                                  isPercent: pivotResult.isPercent,
                                })}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="bg-[var(--surface-alt)] border-t-2 border-[var(--border-strong)] font-semibold">
                      <td className="sticky left-0 z-10 bg-[var(--surface-alt)] px-4 py-2.5 text-[12.5px] text-[var(--fg)] border-r border-[var(--border)]">
                        Grand Total
                      </td>
                      {pivotResult.colValues.map((cv) => {
                        const v = pivotResult.colTotals[cv] ?? 0;
                        return (
                          <td
                            key={cv}
                            className="px-3.5 py-2.5 text-right font-mono tabular-nums text-[12.5px] text-[var(--fg)]"
                          >
                            {pivotShowPct && pivotResult.grandTotal > 0
                              ? `${Math.round((v / pivotResult.grandTotal) * 1000) / 10}%`
                              : formatCellValue(v, {
                                  isCurrency: pivotResult.isCurrency,
                                  isPercent: pivotResult.isPercent,
                                })}
                          </td>
                        );
                      })}
                      {pivotResult.colDim && (
                        <td className="px-4 py-2.5 text-right font-mono font-bold tabular-nums text-[12.5px] text-[var(--accent-text)] bg-[var(--accent-soft)]/50 border-l border-[var(--border)]">
                          {pivotShowPct
                            ? '100%'
                            : formatCellValue(pivotResult.grandTotal, {
                                isCurrency: pivotResult.isCurrency,
                                isPercent: pivotResult.isPercent,
                              })}
                        </td>
                      )}
                    </tr>
                  </tfoot>
                </table>
              </div>
            ) : null}
          </div>
        </section>
      )}

      {/* MODE 3: TRANSPARENT INGESTION & COLUMN AUDIT */}
      {mode === 'audit' && profile && (
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-5 border border-[var(--border)] bg-[var(--surface)] rounded-xl p-5 space-y-3">
            <h3 className="text-[14.5px] font-semibold text-[var(--fg)]">
              Ingestion &amp; Cleaning Audit
            </h3>
            <dl className="grid grid-cols-2 gap-3 text-[13px]">
              <div className="p-3 rounded-lg bg-[var(--surface-alt)]/70">
                <dt className="text-[11.5px] text-[var(--muted)]">Table</dt>
                <dd className="font-mono font-semibold text-[var(--fg)] mt-0.5 truncate">
                  {profile.tableName}
                </dd>
              </div>
              <div className="p-3 rounded-lg bg-[var(--surface-alt)]/70">
                <dt className="text-[11.5px] text-[var(--muted)]">Exact Rows</dt>
                <dd className="font-mono font-semibold tabular-nums text-[var(--fg)] mt-0.5">
                  {profile.rowCount.toLocaleString()}
                </dd>
              </div>
            </dl>
            <div className="space-y-2 pt-2 border-t border-[var(--border)]">
              <div className="text-[12px] font-medium text-[var(--muted)]">Parser Notes</div>
              {currentAnalyzedTable?.ingestionNotes &&
              currentAnalyzedTable.ingestionNotes.length > 0 ? (
                <ul className="space-y-1.5 text-[13px] text-[var(--fg)] list-disc pl-4">
                  {currentAnalyzedTable.ingestionNotes.map((note, idx) => (
                    <li key={idx}>{note}</li>
                  ))}
                </ul>
              ) : (
                <p className="text-[13px] text-[var(--muted)]">
                  Clean tabular layout—no banner rows, subtotal rows, or duplicate columns needed
                  stripping.
                </p>
              )}
            </div>
          </div>

          <div className="lg:col-span-7 border border-[var(--border)] bg-[var(--surface)] rounded-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-[var(--border)] text-[14px] font-semibold text-[var(--fg)]">
              Column Schema &amp; Exact Statistics
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-[12.5px]">
                <thead>
                  <tr className="bg-[var(--surface-alt)]/70 border-b border-[var(--border)] text-[var(--muted)]">
                    <th className="px-4 py-2 font-medium">Column</th>
                    <th className="px-3 py-2 font-medium">SQL Type</th>
                    <th className="px-3 py-2 font-medium text-right">Unique</th>
                    <th className="px-3 py-2 font-medium text-right">Null %</th>
                    <th className="px-3 py-2 font-medium">Min – Max</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {profile.columns.map((c) => (
                    <tr key={c.name}>
                      <td className="px-4 py-2 font-mono font-medium text-[var(--fg)]">{c.name}</td>
                      <td className="px-3 py-2 font-mono text-[var(--muted)]">{c.rawType}</td>
                      <td className="px-3 py-2 font-mono tabular-nums text-right text-[var(--fg)]">
                        {c.distinctCount.toLocaleString()}
                      </td>
                      <td
                        className={`px-3 py-2 font-mono tabular-nums text-right ${
                          c.nullPct > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-[var(--muted)]'
                        }`}
                      >
                        {c.nullPct}%
                      </td>
                      <td className="px-3 py-2 font-mono text-[11.5px] text-[var(--muted)] truncate max-w-[180px]">
                        {c.min !== undefined && c.max !== undefined ? `${c.min} → ${c.max}` : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}

      {/* FORMULA COLUMN STUDIO (Quick No-Code Builder + Excel fx Bar + Live 5-Row Preview) */}
      {profile && (
        <FormulaColumnSheet
          open={formulaOpen}
          profile={profile}
          onClose={() => setFormulaOpen(false)}
          onCreated={(updatedTable, ddl, name) => void handleFormulaCreated(updatedTable, ddl, name)}
        />
      )}
    </div>
  );
}
