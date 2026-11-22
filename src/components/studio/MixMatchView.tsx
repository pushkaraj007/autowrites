import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Code2,
  Download,
  FileSpreadsheet,
  GitBranch,
  Layers,
  Loader2,
  Merge,
  Plus,
  Save,
  SlidersHorizontal,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type {
  AnalyzedSchema,
  ParsedTable,
  QueryPlan,
} from '../../engine/types.ts';
import {
  discoverCrossTableMatches,
  exportRowsToCsvFile,
  exportRowsToXlsxFile,
  formatCellValue,
  materializeJoinTable,
  previewJoinBlend,
  type DiscoveredKeyMatch,
  type JoinBlendConfig,
  type JoinBlendKind,
  type JoinBlendPreview,
  type JoinDuplicateMode,
  type JoinKeyPair,
  type JoinMatchStrategy,
} from '../../engine/workbenchEngine.ts';

const LazyRelationshipMap = lazy(() => import('./RelationshipMapView.tsx'));

interface MixMatchViewProps {
  schema: AnalyzedSchema;
  plan: QueryPlan;
  dark: boolean;
  canRunQueries: boolean;
  onAddFile: () => void;
  onBlendedTableCreated: (table: ParsedTable, ddl: string) => void;
  onOpenSqlInLab: (sql: string) => void;
  onExploreTable?: (tableName: string) => void;
  onChartTable?: (tableName: string) => void;
  onDiffTable?: (tableName: string) => void;
  onToast: (msg: string, type?: 'success' | 'error' | 'info') => void;
}

type MixSubView = 'blend' | 'map';

const JOIN_KINDS: ReadonlyArray<{
  id: JoinBlendKind;
  label: string;
  desc: string;
}> = [
  { id: 'LEFT', label: 'VLOOKUP / XLOOKUP', desc: 'Keep all Left rows + pull Right columns' },
  { id: 'INNER', label: 'Inner Match', desc: 'Only rows matching in both tables' },
  { id: 'FULL', label: 'Full Merge', desc: 'Keep all rows from both tables' },
  { id: 'LEFT_ANTI', label: 'Find #N/A Orphans', desc: 'Rows missing from the Right table' },
];

const MATCH_STRATEGIES: ReadonlyArray<{ id: JoinMatchStrategy; label: string }> = [
  { id: 'exact', label: 'Exact Match (=)' },
  { id: 'range_lte', label: 'Range ≤ (VLOOKUP TRUE)' },
  { id: 'range_gte', label: 'Range ≥ (Next Larger)' },
  { id: 'contains', label: 'Wildcard (Contains)' },
  { id: 'starts_with', label: 'Wildcard (Starts With)' },
];

const DUPLICATE_MODES: ReadonlyArray<{ id: JoinDuplicateMode; label: string }> = [
  { id: 'first', label: 'First match (VLOOKUP)' },
  { id: 'last', label: 'Last match (XLOOKUP)' },
  { id: 'all', label: 'All matches (SQL Join)' },
];

export function MixMatchView({
  schema,
  dark,
  canRunQueries,
  onAddFile,
  onBlendedTableCreated,
  onOpenSqlInLab,
  onExploreTable,
  onChartTable,
  onDiffTable,
  onToast,
}: MixMatchViewProps) {
  const [subView, setSubView] = useState<MixSubView>(canRunQueries ? 'blend' : 'map');
  const [discoveredMatches, setDiscoveredMatches] = useState<DiscoveredKeyMatch[]>([]);
  const [scanningMatches, setScanningMatches] = useState(false);

  // VLOOKUP / XLOOKUP Config State
  const [leftTable, setLeftTable] = useState('');
  const [rightTable, setRightTable] = useState('');
  const [leftKey, setLeftKey] = useState('');
  const [rightKey, setRightKey] = useState('');
  const [extraKeys, setExtraKeys] = useState<JoinKeyPair[]>([]);
  const [joinKind, setJoinKind] = useState<JoinBlendKind>('LEFT');
  const [matchStrategy, setMatchStrategy] = useState<JoinMatchStrategy>('exact');
  const [duplicateMode, setDuplicateMode] = useState<JoinDuplicateMode>('first');
  const [ifNotFound, setIfNotFound] = useState('');
  const [normalizeKey, setNormalizeKey] = useState(true);
  const [optionsOpen, setOptionsOpen] = useState(false);

  const [selectedLeftCols, setSelectedLeftCols] = useState<string[]>([]);
  const [selectedRightCols, setSelectedRightCols] = useState<string[]>([]);
  const [saveTableName, setSaveTableName] = useState('');

  // Live Preview + Save State
  const [preview, setPreview] = useState<JoinBlendPreview | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const [savingTable, setSavingTable] = useState(false);
  const [showFormulaSql, setShowFormulaSql] = useState(false);

  // Discover real value-overlap key matches across ALL loaded tables in DuckDB
  useEffect(() => {
    if (!canRunQueries || schema.tables.length < 2) {
      setDiscoveredMatches([]);
      return;
    }
    let cancelled = false;
    setScanningMatches(true);
    void discoverCrossTableMatches(schema.tables)
      .then((matches) => {
        if (cancelled) return;
        setDiscoveredMatches(matches);

        const bestSafe = matches.find((m) => !m.fanOutRisk) || matches[0];
        if (bestSafe && !leftTable && !rightTable) {
          setLeftTable(bestSafe.leftTable);
          setRightTable(bestSafe.rightTable);
          setLeftKey(bestSafe.leftCol);
          setRightKey(bestSafe.rightCol);
        } else if (!leftTable && !rightTable && schema.tables.length >= 2) {
          setLeftTable(schema.tables[0].name);
          setRightTable(schema.tables[1].name);
        }
      })
      .finally(() => {
        if (!cancelled) setScanningMatches(false);
      });
    return () => {
      cancelled = true;
    };
  }, [schema.tables, canRunQueries, leftTable, rightTable]);

  const leftMeta = useMemo(
    () => schema.tables.find((t) => t.name === leftTable),
    [schema.tables, leftTable],
  );
  const rightMeta = useMemo(
    () => schema.tables.find((t) => t.name === rightTable),
    [schema.tables, rightTable],
  );

  // Keep selected columns & keys valid when tables change
  useEffect(() => {
    if (!leftMeta) return;
    setSelectedLeftCols(leftMeta.columns.map((c) => c.name));
    if (!leftMeta.columns.some((c) => c.name === leftKey)) {
      setLeftKey(leftMeta.primaryKeys[0] || leftMeta.columns[0]?.name || '');
    }
    setExtraKeys((prev) =>
      prev.filter((k) => leftMeta.columns.some((c) => c.name === k.leftKey)),
    );
  }, [leftMeta, leftKey]);

  useEffect(() => {
    if (!rightMeta) return;
    setSelectedRightCols(
      rightMeta.columns.filter((c) => c.name !== rightKey).map((c) => c.name),
    );
    if (!rightMeta.columns.some((c) => c.name === rightKey)) {
      setRightKey(rightMeta.primaryKeys[0] || rightMeta.columns[0]?.name || '');
    }
    setExtraKeys((prev) =>
      prev.filter((k) => rightMeta.columns.some((c) => c.name === k.rightKey)),
    );
  }, [rightMeta, rightKey]);

  useEffect(() => {
    if (leftTable && rightTable) {
      setSaveTableName(`${leftTable}_${rightTable}_LOOKUP`.slice(0, 40));
    }
  }, [leftTable, rightTable]);

  // Run live VLOOKUP / XLOOKUP preview in DuckDB-Wasm
  useEffect(() => {
    if (!canRunQueries || subView !== 'blend' || !leftTable || !rightTable || !leftKey || !rightKey) {
      return;
    }
    let cancelled = false;
    setLoadingPreview(true);
    setPreviewError('');

    const cfg: JoinBlendConfig = {
      leftTable,
      rightTable,
      leftKey,
      rightKey,
      extraKeys,
      joinKind,
      matchStrategy,
      duplicateMode,
      ifNotFound,
      normalizeKey,
      leftCols: selectedLeftCols,
      rightCols: selectedRightCols,
    };

    void previewJoinBlend(cfg)
      .then((res) => {
        if (!cancelled) setPreview(res);
      })
      .catch((err) => {
        if (!cancelled) {
          setPreviewError(err instanceof Error ? err.message : 'Unable to preview lookup.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingPreview(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    canRunQueries,
    subView,
    leftTable,
    rightTable,
    leftKey,
    rightKey,
    extraKeys,
    joinKind,
    matchStrategy,
    duplicateMode,
    ifNotFound,
    normalizeKey,
    selectedLeftCols,
    selectedRightCols,
  ]);

  const applyDiscoveredMatch = (m: DiscoveredKeyMatch) => {
    setLeftTable(m.leftTable);
    setRightTable(m.rightTable);
    setLeftKey(m.leftCol);
    setRightKey(m.rightCol);
    setExtraKeys([]);
  };

  const handleAddCompositeKey = () => {
    if (!leftMeta || !rightMeta) return;
    const nextL =
      leftMeta.columns.find((c) => c.name !== leftKey && !extraKeys.some((k) => k.leftKey === c.name))
        ?.name || leftMeta.columns[0]?.name || '';
    const nextR =
      rightMeta.columns.find(
        (c) => c.name !== rightKey && !extraKeys.some((k) => k.rightKey === c.name),
      )?.name || rightMeta.columns[0]?.name || '';
    if (!nextL || !nextR) return;
    setExtraKeys((prev) => [...prev, { leftKey: nextL, rightKey: nextR }]);
  };

  const handleSaveBlendedTable = async () => {
    if (!leftTable || !rightTable || !leftKey || !rightKey) return;
    setSavingTable(true);
    try {
      const cfg: JoinBlendConfig = {
        leftTable,
        rightTable,
        leftKey,
        rightKey,
        extraKeys,
        joinKind,
        matchStrategy,
        duplicateMode,
        ifNotFound,
        normalizeKey,
        leftCols: selectedLeftCols,
        rightCols: selectedRightCols,
      };
      const { parsedTable, ddl } = await materializeJoinTable(saveTableName, cfg);
      onBlendedTableCreated(parsedTable, ddl);
      onToast(
        `Saved lookup table "${parsedTable.name}" (${parsedTable.rowCountHint?.toLocaleString() || 0} rows) to catalog.`,
        'success',
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to save lookup table.', 'error');
    } finally {
      setSavingTable(false);
    }
  };

  const handleLoadFromMapEdge = (params: {
    leftTable: string;
    rightTable: string;
    leftKey: string;
    rightKey: string;
  }) => {
    setLeftTable(params.leftTable);
    setRightTable(params.rightTable);
    setLeftKey(params.leftKey);
    setRightKey(params.rightKey);
    setExtraKeys([]);
    setSubView('blend');
    onToast(
      `Loaded ${params.leftTable}.${params.leftKey} ↔ ${params.rightTable}.${params.rightKey} in VLOOKUP.`,
      'info',
    );
  };

  const optionsSummary = useMemo(() => {
    const parts: string[] = [];
    const stratLabel =
      matchStrategy === 'exact'
        ? 'Exact'
        : matchStrategy === 'range_lte'
          ? 'Range ≤'
          : matchStrategy === 'range_gte'
            ? 'Range ≥'
            : matchStrategy === 'contains'
              ? 'Contains'
              : 'Starts with';
    parts.push(stratLabel);
    parts.push(
      duplicateMode === 'first'
        ? 'First match'
        : duplicateMode === 'last'
          ? 'Last match'
          : 'All matches',
    );
    if (ifNotFound.trim()) parts.push(`If #N/A → "${ifNotFound.trim()}"`);
    if (normalizeKey) parts.push('Trim & ignore case');
    return parts.join(' · ');
  }, [matchStrategy, duplicateMode, ifNotFound, normalizeKey]);

  if (schema.tables.length < 2) {
    return (
      <div className="border border-dashed border-[var(--border-strong)] bg-[var(--surface)] rounded-2xl p-8 sm:p-12 text-center space-y-4 max-w-xl mx-auto my-8">
        <div className="mx-auto w-12 h-12 rounded-xl bg-[var(--accent-soft)] text-[var(--accent-text)] flex items-center justify-center">
          <Merge className="w-5 h-5" />
        </div>
        <div className="space-y-1.5">
          <h2 className="text-[18px] font-bold text-[var(--fg)]">
            Add a second table for VLOOKUP / XLOOKUP
          </h2>
          <p className="text-[13.5px] text-[var(--muted)]">
            Upload a second CSV, Excel sheet, or SQLite/DuckDB database to run exact, multi-key,
            range, or wildcard lookups and catch `#N/A` orphans automatically.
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
      {/* Sub-view Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex items-center p-1 rounded-lg bg-[var(--surface-alt)] border border-[var(--border)]">
          {canRunQueries && (
            <button
              type="button"
              onClick={() => setSubView('blend')}
              className={`cursor-pointer min-h-[34px] px-3.5 rounded-md text-[12.5px] font-medium inline-flex items-center gap-1.5 ${
                subView === 'blend'
                  ? 'bg-[var(--surface)] text-[var(--fg)] shadow-xs'
                  : 'text-[var(--muted)] hover:text-[var(--fg)]'
              }`}
            >
              <Merge className="w-3.5 h-3.5" />
              <span>VLOOKUP / XLOOKUP</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setSubView('map')}
            className={`cursor-pointer min-h-[34px] px-3.5 rounded-md text-[12.5px] font-medium inline-flex items-center gap-1.5 ${
              subView === 'map'
                ? 'bg-[var(--surface)] text-[var(--fg)] shadow-xs'
                : 'text-[var(--muted)] hover:text-[var(--fg)]'
            }`}
          >
            <GitBranch className="w-3.5 h-3.5" />
            <span>Relationship Map</span>
          </button>
        </div>

        {scanningMatches && (
          <div className="inline-flex items-center gap-1.5 text-[12px] text-[var(--muted)]">
            <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent)]" />
            <span>Scanning matching keys across tables…</span>
          </div>
        )}
      </div>

      {/* Auto-Discovered Key Matches Ribbon (only in VLOOKUP mode; Map renders them visually) */}
      {subView === 'blend' && discoveredMatches.length > 0 && (
        <section className="border border-[var(--border)] bg-[var(--surface)] rounded-xl p-3.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="text-[12.5px] font-semibold text-[var(--fg)] inline-flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-[var(--accent-text)]" />
              <span>Suggested lookup keys (verified by live value overlap)</span>
            </div>
            <span className="text-[11.5px] text-[var(--muted)] hidden sm:inline">
              Tap to load into lookup
            </span>
          </div>

          <div className="flex gap-2 overflow-x-auto pb-1 no-scrollbar">
            {discoveredMatches.slice(0, 8).map((m) => {
              const active =
                leftTable === m.leftTable &&
                rightTable === m.rightTable &&
                leftKey === m.leftCol &&
                rightKey === m.rightCol;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => applyDiscoveredMatch(m)}
                  className={`cursor-pointer shrink-0 rounded-lg border px-3 py-2 text-left transition-colors ${
                    active
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                      : m.fanOutRisk
                        ? 'border-rose-300 dark:border-rose-800/70 bg-rose-50/50 dark:bg-rose-950/20 hover:border-rose-500'
                        : 'border-[var(--border)] bg-[var(--bg)]/60 hover:border-[var(--accent)]'
                  }`}
                >
                  <div className="text-[12px] font-mono font-semibold text-[var(--fg)] whitespace-nowrap">
                    {m.leftTable}.{m.leftCol} ↔ {m.rightTable}.{m.rightCol}
                  </div>
                  <div className="text-[11px] font-mono tabular-nums mt-0.5 flex items-center gap-2">
                    <span
                      className={
                        m.fanOutRisk
                          ? 'text-rose-700 dark:text-rose-400 font-semibold'
                          : 'text-emerald-700 dark:text-emerald-400 font-semibold'
                      }
                    >
                      {m.cardinality}
                    </span>
                    <span className="text-[var(--muted)]">· {m.overlapPct}% overlap</span>
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* SUB-VIEW 1: FULL VLOOKUP / XLOOKUP STUDIO */}
      {subView === 'blend' && canRunQueries && (
        <div className="space-y-4">
          <section className="border border-[var(--border)] bg-[var(--surface)] rounded-xl p-4 sm:p-5 space-y-4">
            {/* Primary Table & Key Row */}
            <div className="space-y-2.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3 items-end">
                <div className="lg:col-span-3 space-y-1">
                  <label className="text-[11.5px] font-medium text-[var(--muted)]">
                    Base Table (Left)
                  </label>
                  <select
                    value={leftTable}
                    onChange={(e) => setLeftTable(e.target.value)}
                    className="w-full min-h-[40px] px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg)] font-mono text-[12.5px] font-semibold text-[var(--fg)]"
                  >
                    {schema.tables.map((t) => (
                      <option key={t.name} value={t.name}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="lg:col-span-2 space-y-1">
                  <label className="text-[11.5px] font-medium text-[var(--muted)]">
                    Lookup Column
                  </label>
                  <select
                    value={leftKey}
                    onChange={(e) => setLeftKey(e.target.value)}
                    className="w-full min-h-[40px] px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg)] font-mono text-[12.5px] text-[var(--fg)]"
                  >
                    {(leftMeta?.columns || []).map((c) => (
                      <option key={c.name} value={c.name}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="lg:col-span-3 space-y-1">
                  <label className="text-[11.5px] font-medium text-[var(--muted)]">
                    Lookup Table (Right)
                  </label>
                  <select
                    value={rightTable}
                    onChange={(e) => setRightTable(e.target.value)}
                    className="w-full min-h-[40px] px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg)] font-mono text-[12.5px] font-semibold text-[var(--fg)]"
                  >
                    {schema.tables.map((t) => (
                      <option key={t.name} value={t.name}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="lg:col-span-2 space-y-1">
                  <label className="text-[11.5px] font-medium text-[var(--muted)]">
                    Match Column
                  </label>
                  <select
                    value={rightKey}
                    onChange={(e) => setRightKey(e.target.value)}
                    className="w-full min-h-[40px] px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg)] font-mono text-[12.5px] text-[var(--fg)]"
                  >
                    {(rightMeta?.columns || []).map((c) => (
                      <option key={c.name} value={c.name}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="lg:col-span-2">
                  <button
                    type="button"
                    onClick={handleAddCompositeKey}
                    className="cursor-pointer w-full min-h-[40px] px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg)] text-[12px] font-medium text-[var(--fg)] hover:border-[var(--accent)] hover:text-[var(--accent-text)] inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Multi-Key</span>
                  </button>
                </div>
              </div>

              {/* Extra Composite Key Rows (only rendered when user clicks + Multi-Key) */}
              {extraKeys.length > 0 && (
                <div className="space-y-2 pt-1">
                  {extraKeys.map((pair, idx) => (
                    <div
                      key={idx}
                      className="flex flex-wrap sm:flex-nowrap items-center gap-2 pl-2 border-l border-[var(--border-strong)]"
                    >
                      <span className="text-[11.5px] font-mono text-[var(--muted)] shrink-0">
                        AND
                      </span>
                      <select
                        value={pair.leftKey}
                        onChange={(e) =>
                          setExtraKeys((prev) =>
                            prev.map((k, i) => (i === idx ? { ...k, leftKey: e.target.value } : k)),
                          )
                        }
                        className="flex-1 min-w-[130px] h-9 px-2.5 rounded-lg border border-[var(--border)] bg-[var(--bg)] font-mono text-[12px] text-[var(--fg)]"
                      >
                        {(leftMeta?.columns || []).map((c) => (
                          <option key={c.name} value={c.name}>
                            {leftTable}.{c.name}
                          </option>
                        ))}
                      </select>
                      <span className="text-[12px] font-mono text-[var(--muted)]">=</span>
                      <select
                        value={pair.rightKey}
                        onChange={(e) =>
                          setExtraKeys((prev) =>
                            prev.map((k, i) =>
                              i === idx ? { ...k, rightKey: e.target.value } : k,
                            ),
                          )
                        }
                        className="flex-1 min-w-[130px] h-9 px-2.5 rounded-lg border border-[var(--border)] bg-[var(--bg)] font-mono text-[12px] text-[var(--fg)]"
                      >
                        {(rightMeta?.columns || []).map((c) => (
                          <option key={c.name} value={c.name}>
                            {rightTable}.{c.name}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() => setExtraKeys((prev) => prev.filter((_, i) => i !== idx))}
                        aria-label="Remove extra key"
                        className="cursor-pointer h-9 w-9 inline-flex items-center justify-center rounded-lg text-[var(--muted)] hover:text-rose-600"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Clean Lookup Mode Row */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
              {JOIN_KINDS.map((jk) => {
                const active = joinKind === jk.id;
                return (
                  <button
                    key={jk.id}
                    type="button"
                    onClick={() => setJoinKind(jk.id)}
                    className={`cursor-pointer text-left rounded-lg border px-3 py-2.5 transition-colors ${
                      active
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                        : 'border-[var(--border)] bg-[var(--bg)]/50 hover:border-[var(--border-strong)]'
                    }`}
                  >
                    <div
                      className={`text-[12.5px] font-semibold ${
                        active ? 'text-[var(--accent-text)]' : 'text-[var(--fg)]'
                      }`}
                    >
                      {jk.label}
                    </div>
                    <div className="text-[11px] text-[var(--muted)] mt-0.5 line-clamp-1">
                      {jk.desc}
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Progressive Disclosure: Compact Collapsible XLOOKUP Rules Drawer */}
            <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)]/60">
              <button
                type="button"
                onClick={() => setOptionsOpen((v) => !v)}
                className="cursor-pointer w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left"
              >
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  <SlidersHorizontal className="w-3.5 h-3.5 text-[var(--accent-text)] shrink-0" />
                  <span className="text-[12.5px] font-semibold text-[var(--fg)]">
                    VLOOKUP / XLOOKUP Rules
                  </span>
                  <span className="text-[12px] text-[var(--muted)] truncate">
                    {optionsSummary}
                  </span>
                </div>
                {optionsOpen ? (
                  <ChevronUp className="w-4 h-4 text-[var(--muted)] shrink-0" />
                ) : (
                  <ChevronDown className="w-4 h-4 text-[var(--muted)] shrink-0" />
                )}
              </button>

              {optionsOpen && (
                <div className="px-3.5 pb-3.5 pt-2.5 border-t border-[var(--border)] grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-end">
                  <div className="space-y-1">
                    <label className="text-[11px] font-medium text-[var(--muted)]">
                      Match Mode
                    </label>
                    <select
                      value={matchStrategy}
                      onChange={(e) => setMatchStrategy(e.target.value as JoinMatchStrategy)}
                      className="w-full h-9 px-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] text-[12px] text-[var(--fg)]"
                    >
                      {MATCH_STRATEGIES.map((ms) => (
                        <option key={ms.id} value={ms.id}>
                          {ms.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label className="text-[11px] font-medium text-[var(--muted)]">
                      Duplicate Matches
                    </label>
                    <select
                      value={duplicateMode}
                      disabled={joinKind === 'FULL' || joinKind === 'LEFT_ANTI'}
                      onChange={(e) => setDuplicateMode(e.target.value as JoinDuplicateMode)}
                      className="w-full h-9 px-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] text-[12px] text-[var(--fg)] disabled:opacity-50"
                    >
                      {DUPLICATE_MODES.map((dm) => (
                        <option key={dm.id} value={dm.id}>
                          {dm.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label className="text-[11px] font-medium text-[var(--muted)]">
                      If Not Found (#N/A fallback)
                    </label>
                    <input
                      type="text"
                      value={ifNotFound}
                      disabled={joinKind === 'INNER' || joinKind === 'LEFT_ANTI'}
                      onChange={(e) => setIfNotFound(e.target.value)}
                      placeholder='Leave blank, or "Unknown" / 0'
                      className="w-full h-9 px-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] text-[12px] text-[var(--fg)] disabled:opacity-50"
                    />
                  </div>

                  <label className="h-9 px-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] flex items-center gap-2 text-[12px] font-medium text-[var(--fg)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={normalizeKey}
                      onChange={(e) => setNormalizeKey(e.target.checked)}
                      className="w-4 h-4 accent-[var(--accent)]"
                    />
                    <span className="truncate">Trim &amp; ignore case</span>
                  </label>
                </div>
              )}
            </div>

            {/* XLOOKUP Return Columns Picker */}
            {joinKind !== 'LEFT_ANTI' && rightMeta && (
              <div className="space-y-2 pt-2 border-t border-[var(--border)]">
                <div className="flex items-center justify-between">
                  <span className="text-[12px] font-semibold text-[var(--fg)]">
                    Return columns from <span className="font-mono">{rightTable}</span> (
                    {selectedRightCols.length}/{rightMeta.columns.length})
                  </span>
                  <div className="flex items-center gap-3 text-[12px]">
                    <button
                      type="button"
                      onClick={() => setSelectedRightCols(rightMeta.columns.map((c) => c.name))}
                      className="cursor-pointer text-[var(--accent-text)] hover:underline"
                    >
                      All
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedRightCols([])}
                      className="cursor-pointer text-[var(--muted)] hover:text-[var(--fg)]"
                    >
                      None
                    </button>
                  </div>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {rightMeta.columns.map((c) => {
                    const checked = selectedRightCols.includes(c.name);
                    return (
                      <button
                        key={c.name}
                        type="button"
                        onClick={() =>
                          setSelectedRightCols((prev) =>
                            checked ? prev.filter((x) => x !== c.name) : [...prev, c.name],
                          )
                        }
                        className={`cursor-pointer min-h-[34px] px-2.5 rounded-lg border text-[12px] font-mono transition-colors ${
                          checked
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)] font-semibold'
                            : 'border-[var(--border)] bg-[var(--bg)] text-[var(--muted)]'
                        }`}
                      >
                        {checked ? '✓ ' : '+ '}
                        {c.name}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </section>

          {/* Live Lookup Diagnostics & Fan-Out Proof Banner */}
          {previewError && (
            <div className="p-4 rounded-xl border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 text-[13px] text-rose-700 dark:text-rose-300">
              {previewError}
            </div>
          )}

          {preview && (
            <section
              className={`rounded-xl border p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4 ${
                preview.hasFanOut
                  ? 'border-rose-400 dark:border-rose-700 bg-rose-50/70 dark:bg-rose-950/25'
                  : 'border-[var(--border)] bg-[var(--surface)]'
              }`}
            >
              <div className="flex items-start gap-3">
                {preview.hasFanOut ? (
                  <AlertTriangle className="w-5 h-5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                ) : (
                  <CheckCircle2 className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                )}
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2 text-[13.5px] font-semibold text-[var(--fg)]">
                    <span>
                      {preview.hasFanOut
                        ? `Row Fan-Out (${preview.fanOutRatio}× rows multiplied)`
                        : `Lookup Verified · ${preview.matchRatePct}% of ${leftTable} matched`}
                    </span>
                    {preview.hasFanOut && duplicateMode === 'all' && (
                      <button
                        type="button"
                        onClick={() => setDuplicateMode('first')}
                        className="cursor-pointer px-2.5 py-0.5 rounded-md bg-rose-600 text-white text-[11.5px] font-medium hover:brightness-105"
                      >
                        Fix with First Match (VLOOKUP)
                      </button>
                    )}
                  </div>
                  <div className="text-[12.5px] text-[var(--muted)] font-mono tabular-nums flex flex-wrap gap-x-3 gap-y-1">
                    <span>Left: {preview.leftRows.toLocaleString()}</span>
                    <span>Right: {preview.rightRows.toLocaleString()}</span>
                    <span className="font-semibold text-[var(--fg)]">
                      Output: {preview.outputRows.toLocaleString()} rows
                    </span>
                    {preview.unmatchedLeftRows > 0 && (
                      <span className="text-amber-700 dark:text-amber-400">
                        {preview.unmatchedLeftRows.toLocaleString()} #N/A unmatched
                      </span>
                    )}
                  </div>
                </div>
              </div>

              {/* Save as Live Table Control */}
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 shrink-0">
                <input
                  type="text"
                  aria-label="Lookup result table name"
                  value={saveTableName}
                  onChange={(e) => setSaveTableName(e.target.value)}
                  className="min-h-[40px] px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg)] font-mono text-[12px] text-[var(--fg)] sm:w-52"
                />
                <button
                  type="button"
                  disabled={savingTable || !saveTableName.trim()}
                  onClick={() => void handleSaveBlendedTable()}
                  className="cursor-pointer min-h-[40px] px-4 rounded-lg bg-[var(--accent)] text-white text-[13px] font-semibold hover:brightness-105 disabled:opacity-45 inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                >
                  {savingTable ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Save className="w-4 h-4" />
                  )}
                  <span>Save as Live Table</span>
                </button>
              </div>
            </section>
          )}

          {/* Lookup Preview Grid + Export + Excel/SQL Inspector */}
          <section className="border border-[var(--border)] bg-[var(--surface)] rounded-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-[var(--border)] flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[13.5px] font-semibold text-[var(--fg)]">
                <Layers className="w-4 h-4 text-[var(--accent-text)]" />
                <span>Live Lookup Preview</span>
                {preview && (
                  <span className="text-[12px] font-mono font-normal text-[var(--muted)] tabular-nums">
                    (showing {preview.preview.rows.length} of {preview.outputRows.toLocaleString()})
                  </span>
                )}
              </div>

              {preview && (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowFormulaSql((v) => !v)}
                    className="cursor-pointer min-h-[34px] px-2.5 rounded-lg border border-[var(--border)] text-[12px] font-medium text-[var(--muted)] hover:text-[var(--fg)] inline-flex items-center gap-1.5"
                  >
                    <Code2 className="w-3.5 h-3.5" />
                    <span>{showFormulaSql ? 'Hide Formula / SQL' : 'Formula & SQL'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      exportRowsToCsvFile(
                        saveTableName || 'lookup_result',
                        preview.preview.columns,
                        preview.preview.rows,
                      );
                      onToast('Exported lookup rows to CSV.', 'success');
                    }}
                    className="cursor-pointer min-h-[34px] px-2.5 rounded-lg border border-[var(--border-strong)] text-[12px] font-medium text-[var(--fg)] hover:border-[var(--accent)] inline-flex items-center gap-1.5"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>CSV</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      exportRowsToXlsxFile(
                        saveTableName || 'lookup_result',
                        'Lookup',
                        preview.preview.columns,
                        preview.preview.rows,
                      );
                      onToast('Exported lookup rows to Excel (.xlsx).', 'success');
                    }}
                    className="cursor-pointer min-h-[34px] px-3 rounded-lg border border-[var(--border-strong)] text-[12px] font-medium text-[var(--fg)] hover:border-[var(--accent)] inline-flex items-center gap-1.5"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5" />
                    <span>Excel</span>
                  </button>
                </div>
              )}
            </div>

            {showFormulaSql && preview && (
              <div className="px-4 py-3 border-b border-[var(--border)] bg-[var(--code-bg)] space-y-3">
                <div className="space-y-1">
                  <div className="text-[11px] font-medium text-[var(--muted)]">
                    Excel XLOOKUP Equivalent
                  </div>
                  <div className="p-2.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] font-mono text-[12px] text-[var(--accent-text)] overflow-x-auto">
                    {preview.excelFormula}
                  </div>
                </div>
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                  <pre className="text-[11.5px] font-mono text-[var(--fg)] overflow-x-auto leading-relaxed">
                    {preview.sql}
                  </pre>
                  <button
                    type="button"
                    onClick={() => onOpenSqlInLab(preview.sql)}
                    className="cursor-pointer shrink-0 min-h-[34px] px-3 rounded-md border border-[var(--border-strong)] bg-[var(--surface)] text-[12px] font-medium text-[var(--accent-text)] hover:border-[var(--accent)]"
                  >
                    Open in SQL Lab
                  </button>
                </div>
              </div>
            )}

            {loadingPreview && !preview ? (
              <div className="p-10 flex items-center justify-center gap-2 text-[13px] text-[var(--muted)]">
                <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)]" />
                <span>Running lookup in DuckDB-Wasm…</span>
              </div>
            ) : preview ? (
              <div className="overflow-x-auto sidebar-scroll">
                <table className="w-full border-collapse text-left text-[12.5px]">
                  <thead>
                    <tr className="bg-[var(--surface-alt)]/70 border-b border-[var(--border)]">
                      {preview.preview.columns.map((col) => (
                        <th
                          key={col}
                          className="px-3.5 py-2.5 font-semibold text-[var(--fg)] whitespace-nowrap"
                        >
                          {col}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]">
                    {preview.preview.rows.length === 0 ? (
                      <tr>
                        <td
                          colSpan={Math.max(1, preview.preview.columns.length)}
                          className="px-4 py-10 text-center text-[var(--muted)]"
                        >
                          0 matching rows for this lookup configuration.
                        </td>
                      </tr>
                    ) : (
                      preview.preview.rows.map((row, idx) => (
                        <tr key={idx} className="hover:bg-[var(--surface-alt)]/50">
                          {preview.preview.columns.map((col) => {
                            const val = row[col];
                            const isNull = val === null || val === undefined || val === '';
                            return (
                              <td
                                key={col}
                                className={`px-3.5 py-2 whitespace-nowrap max-w-[220px] truncate ${
                                  typeof val === 'number' ? 'font-mono tabular-nums' : ''
                                } ${isNull ? 'text-[var(--muted)]/55 italic' : 'text-[var(--fg)]'}`}
                              >
                                {formatCellValue(val)}
                              </td>
                            );
                          })}
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            ) : null}
          </section>
        </div>
      )}

      {/* SUB-VIEW 2: INTERACTIVE RELATIONSHIP MAP + LIVE FAN-OUT PROOF */}
      {subView === 'map' && (
        <Suspense
          fallback={
            <div className="h-[54dvh] min-h-[380px] border border-[var(--border)] bg-[var(--surface)] rounded-xl flex items-center justify-center gap-2 text-[13px] text-[var(--muted)]">
              <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)]" />
              <span>Loading interactive relationship map…</span>
            </div>
          }
        >
          <LazyRelationshipMap
            schema={schema}
            discoveredMatches={discoveredMatches}
            dark={dark}
            canRunQueries={canRunQueries}
            onLoadInLookup={handleLoadFromMapEdge}
            onOpenSqlInLab={onOpenSqlInLab}
            onExploreTable={onExploreTable}
            onChartTable={onChartTable}
            onDiffTable={onDiffTable}
            onToast={onToast}
          />
        </Suspense>
      )}
    </div>
  );
}
