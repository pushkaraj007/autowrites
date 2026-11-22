import { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  BarChart3,
  Filter,
  GitCompareArrows,
  LayoutGrid,
  Loader2,
  Plus,
  RotateCcw,
  Rows3,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { executeDuckDbSql, quoteIdent } from '../../engine/duckdbSandbox.ts';
import type {
  AggOp,
  AnalyzedSchema,
  ChartKind,
  ChartPayload,
} from '../../engine/types.ts';
import {
  computeFilteredKpis,
  fetchDistinctColumnValues,
  formatCompactMetric,
  humanizeColName,
  looksLikeCurrency,
  looksLikePercent,
  profileTableExact,
  runCrossFilteredChart,
  type CrossFilterPredicate,
  type ExactTableProfile,
} from '../../engine/workbenchEngine.ts';
import { StudioChartCard } from './StudioChartCard.tsx';

export interface QuickChartRequest {
  tableName: string;
  colName: string;
  nonce: number;
}

interface VisualSpec {
  id: string;
  kind: 'single' | 'compare';
  chartKind: ChartKind;
  xColumn: string;
  yColumn: string;
  agg: AggOp;
  groupByColumn?: string;
  sortBy: 'value-desc' | 'value-asc' | 'label-asc';
  limit: number;
  title?: string;
  // Optional side-by-side table comparison config
  compareTableB?: string;
  compareDimCol?: string;
  compareValCol?: string;
}

interface VisualsStudioViewProps {
  schema: AnalyzedSchema;
  activeTable: string;
  onSelectTable: (tableName: string) => void;
  quickChartRequest: QuickChartRequest | null;
  onClearQuickChartRequest: () => void;
  onOpenLoadModal: () => void;
  onToast: (msg: string, type?: 'success' | 'error' | 'info') => void;
}

const CHART_KIND_OPTIONS: ReadonlyArray<{ id: ChartKind; label: string }> = [
  { id: 'bar', label: 'Column' },
  { id: 'horizontal-bar', label: 'H-Bar' },
  { id: 'line', label: 'Line' },
  { id: 'area', label: 'Area' },
  { id: 'pie', label: 'Donut' },
  { id: 'scatter', label: 'Scatter' },
];

const AGG_OPTIONS: ReadonlyArray<AggOp> = ['SUM', 'AVG', 'COUNT', 'MAX', 'MIN'];

function buildDefaultSpecs(profile: ExactTableProfile): VisualSpec[] {
  const specs: VisualSpec[] = [];
  const measure = profile.primaryMeasure;
  const dim = profile.primaryDimension;
  const dateCol = profile.primaryDate;
  const defaultAgg: AggOp = measure ? (measure.isPercent ? 'AVG' : 'SUM') : 'COUNT';

  const secondaryDims = profile.columns.filter(
    (c) =>
      !c.isNumeric &&
      !c.isDate &&
      c.name !== dim?.name &&
      c.distinctCount >= 2 &&
      c.distinctCount <= 12,
  );

  // Visual 1: Primary breakdown
  if (dim) {
    specs.push({
      id: `seed-1-${profile.tableName}`,
      kind: 'single',
      chartKind: dim.distinctCount > 7 ? 'horizontal-bar' : 'bar',
      xColumn: dim.name,
      yColumn: measure?.name || '',
      agg: defaultAgg,
      sortBy: 'value-desc',
      limit: 12,
    });
  } else if (profile.columns[0]) {
    specs.push({
      id: `seed-1-${profile.tableName}`,
      kind: 'single',
      chartKind: 'bar',
      xColumn: profile.columns[0].name,
      yColumn: measure?.name || '',
      agg: defaultAgg,
      sortBy: 'value-desc',
      limit: 12,
    });
  }

  // Visual 2: Time trend OR second dimension donut
  if (dateCol) {
    specs.push({
      id: `seed-2-${profile.tableName}`,
      kind: 'single',
      chartKind: 'area',
      xColumn: dateCol.name,
      yColumn: measure?.name || '',
      agg: defaultAgg,
      sortBy: 'label-asc',
      limit: 24,
    });
  } else if (secondaryDims[0]) {
    specs.push({
      id: `seed-2-${profile.tableName}`,
      kind: 'single',
      chartKind: secondaryDims[0].distinctCount <= 6 ? 'pie' : 'horizontal-bar',
      xColumn: secondaryDims[0].name,
      yColumn: measure?.name || '',
      agg: defaultAgg,
      sortBy: 'value-desc',
      limit: 8,
    });
  }

  return specs;
}

async function runCompareTablesChart(params: {
  tableA: string;
  tableB: string;
  dimCol: string;
  valCol: string;
  agg: AggOp;
  chartKind: ChartKind;
  title?: string;
}): Promise<ChartPayload> {
  const { tableA, tableB, dimCol, valCol, agg, chartKind, title } = params;
  const qA = quoteIdent(tableA);
  const qB = quoteIdent(tableB);
  const qDim = quoteIdent(dimCol);
  const isPct = looksLikePercent(valCol);
  const isCurr = !isPct && looksLikeCurrency(valCol);
  const valExpr =
    agg === 'COUNT' || !valCol
      ? 'COUNT(*)'
      : `ROUND(${agg}(TRY_CAST(${quoteIdent(valCol)} AS DOUBLE)), 2)`;

  const sql = `WITH agg_a AS (
  SELECT COALESCE(CAST(${qDim} AS VARCHAR), '(Blank)') AS dim_key, ${valExpr} AS val_a
  FROM ${qA}
  GROUP BY 1
),
agg_b AS (
  SELECT COALESCE(CAST(${qDim} AS VARCHAR), '(Blank)') AS dim_key, ${valExpr} AS val_b
  FROM ${qB}
  GROUP BY 1
)
SELECT COALESCE(a.dim_key, b.dim_key) AS category,
       COALESCE(a.val_a, 0) AS ${quoteIdent(tableA)},
       COALESCE(b.val_b, 0) AS ${quoteIdent(tableB)}
FROM agg_a a
FULL OUTER JOIN agg_b b ON a.dim_key = b.dim_key
ORDER BY GREATEST(COALESCE(a.val_a, 0), COALESCE(b.val_b, 0)) DESC
LIMIT 15;`;

  const result = await executeDuckDbSql(sql, 15);
  return {
    id: `cmp-vis-${Date.now()}`,
    title:
      title?.trim() ||
      `${tableA} vs ${tableB} · ${valCol ? `${agg} of ${humanizeColName(valCol)}` : 'Row Count'} by ${humanizeColName(dimCol)}`,
    subtitle: `Side-by-side table comparison · ${result.rowCount} groups`,
    chartKind: chartKind === 'pie' || chartKind === 'scatter' ? 'bar' : chartKind,
    xKey: 'category',
    yKey: tableA,
    yKeys: [tableA, tableB],
    xLabel: humanizeColName(dimCol),
    yLabel: valCol ? humanizeColName(valCol) : 'Row Count',
    sql,
    result,
    isCurrency: isCurr,
    isPercent: isPct,
  };
}

export function VisualsStudioView({
  schema,
  activeTable,
  onSelectTable,
  quickChartRequest,
  onClearQuickChartRequest,
  onOpenLoadModal,
  onToast,
}: VisualsStudioViewProps) {
  const currentTable = useMemo(
    () => schema.tables.find((t) => t.name === activeTable) || schema.tables[0] || null,
    [schema.tables, activeTable],
  );

  const [profile, setProfile] = useState<ExactTableProfile | null>(null);
  const [loadingProfile, setLoadingProfile] = useState(false);

  const [crossFilters, setCrossFilters] = useState<CrossFilterPredicate[]>([]);
  const [kpiMeasureCol, setKpiMeasureCol] = useState<string>('');
  const [gridCols, setGridCols] = useState<1 | 2>(2);
  const [quickFilterVals, setQuickFilterVals] = useState<string[]>([]);
  const [kpis, setKpis] = useState<{
    totalRows: number;
    filteredRows: number;
    primaryColName: string;
    primaryLabel: string;
    primaryTotal: number | null;
    primaryAvg: number | null;
    primaryMin: number | null;
    primaryMax: number | null;
    isCurrency: boolean;
    isPercent: boolean;
  } | null>(null);

  const [specsByTable, setSpecsByTable] = useState<Record<string, VisualSpec[]>>({});
  const [renderedCharts, setRenderedCharts] = useState<Record<string, ChartPayload>>({});
  const [loadingCharts, setLoadingCharts] = useState(false);

  // Slicer popover state
  const [slicerOpen, setSlicerOpen] = useState(false);
  const [slicerCol, setSlicerCol] = useState('');
  const [slicerValues, setSlicerValues] = useState<string[]>([]);
  const [slicerValue, setSlicerValue] = useState('');
  const [loadingSlicerVals, setLoadingSlicerVals] = useState(false);

  // Inspector state (right panel on desktop, slide-up sheet on mobile)
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [editingSpecId, setEditingSpecId] = useState<string | null>(null);
  const [draftMode, setDraftMode] = useState<'single' | 'compare'>('single');
  const [draftKind, setDraftKind] = useState<ChartKind>('bar');
  const [draftX, setDraftX] = useState('');
  const [draftY, setDraftY] = useState('');
  const [draftAgg, setDraftAgg] = useState<AggOp>('SUM');
  const [draftGroupBy, setDraftGroupBy] = useState('');
  const [draftSort, setDraftSort] = useState<'value-desc' | 'value-asc' | 'label-asc'>('value-desc');
  const [draftLimit, setDraftLimit] = useState(12);
  const [draftTitle, setDraftTitle] = useState('');

  // Side-by-side compare draft fields
  const [draftCompareTableB, setDraftCompareTableB] = useState('');
  const [draftCompareDim, setDraftCompareDim] = useState('');
  const [draftCompareVal, setDraftCompareVal] = useState('');

  // Lock background page scroll on mobile when Visual Inspector sheet is open
  useEffect(() => {
    if (!inspectorOpen || typeof window === 'undefined' || window.innerWidth >= 1024) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [inspectorOpen]);

  // 1. Profile active table cleanly
  useEffect(() => {
    if (!currentTable) return;
    let cancelled = false;
    setLoadingProfile(true);
    setCrossFilters([]);
    setKpiMeasureCol('');
    setQuickFilterVals([]);

    void profileTableExact(currentTable.name, currentTable)
      .then((prof) => {
        if (cancelled) return;
        setProfile(prof);
        setKpiMeasureCol(prof.primaryMeasure?.name || '');
        setSpecsByTable((prev) => {
          if (prev[prof.tableName] && prev[prof.tableName].length > 0) return prev;
          return { ...prev, [prof.tableName]: buildDefaultSpecs(prof) };
        });
        setSlicerCol(prof.primaryDimension?.name || prof.columns[0]?.name || '');
        if (prof.primaryDimension && prof.primaryDimension.distinctCount <= 12) {
          void fetchDistinctColumnValues(prof.tableName, prof.primaryDimension.name, 8).then(
            (vals) => {
              if (!cancelled) setQuickFilterVals(vals);
            },
          );
        }
      })
      .catch((err) => {
        if (!cancelled) {
          onToast(err instanceof Error ? err.message : 'Unable to profile table.', 'error');
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingProfile(false);
      });

    return () => {
      cancelled = true;
    };
  }, [currentTable, onToast]);

  // 2. Handle Quick Chart request coming from ExploreView column header click
  useEffect(() => {
    if (!quickChartRequest || !profile) return;
    if (quickChartRequest.tableName !== profile.tableName) return;

    const targetCol = profile.columns.find((c) => c.name === quickChartRequest.colName);
    if (!targetCol) {
      onClearQuickChartRequest();
      return;
    }

    const measure = profile.primaryMeasure;
    const dim = profile.primaryDimension || profile.columns[0];
    const newSpec: VisualSpec = targetCol.isNumeric
      ? {
          id: `quick-${Date.now()}`,
          kind: 'single',
          chartKind: 'bar',
          xColumn: dim?.name || profile.columns[0].name,
          yColumn: targetCol.name,
          agg: targetCol.isPercent ? 'AVG' : 'SUM',
          sortBy: 'value-desc',
          limit: 12,
        }
      : {
          id: `quick-${Date.now()}`,
          kind: 'single',
          chartKind: targetCol.isDate ? 'area' : targetCol.distinctCount <= 6 ? 'pie' : 'horizontal-bar',
          xColumn: targetCol.name,
          yColumn: measure?.name || '',
          agg: measure ? (measure.isPercent ? 'AVG' : 'SUM') : 'COUNT',
          sortBy: targetCol.isDate ? 'label-asc' : 'value-desc',
          limit: targetCol.isDate ? 24 : 12,
        };

    setSpecsByTable((prev) => ({
      ...prev,
      [profile.tableName]: [newSpec, ...(prev[profile.tableName] || [])],
    }));
    onClearQuickChartRequest();
    onToast(`Added chart for ${targetCol.displayLabel}.`, 'success');
  }, [quickChartRequest, profile, onClearQuickChartRequest, onToast]);

  const activeSpecs = useMemo(
    () => (profile ? specsByTable[profile.tableName] || [] : []),
    [profile, specsByTable],
  );

  // 3. Re-compute KPIs & all Visuals in DuckDB whenever activeSpecs, kpiMeasureCol, or crossFilters change (<20ms)
  useEffect(() => {
    if (!profile) return;
    let cancelled = false;
    setLoadingCharts(true);

    const runAll = async () => {
      try {
        const kpiData = await computeFilteredKpis(
          profile,
          crossFilters,
          kpiMeasureCol || undefined,
        );
        if (!cancelled) setKpis(kpiData);

        const nextCharts: Record<string, ChartPayload> = {};
        await Promise.all(
          activeSpecs.map(async (spec) => {
            try {
              if (spec.kind === 'compare' && spec.compareTableB && spec.compareDimCol) {
                const payload = await runCompareTablesChart({
                  tableA: profile.tableName,
                  tableB: spec.compareTableB,
                  dimCol: spec.compareDimCol,
                  valCol: spec.compareValCol || '',
                  agg: spec.agg,
                  chartKind: spec.chartKind,
                  title: spec.title,
                });
                nextCharts[spec.id] = { ...payload, id: spec.id };
              } else {
                const payload = await runCrossFilteredChart({
                  profile,
                  chartKind: spec.chartKind,
                  xColumn: spec.xColumn,
                  yColumn: spec.yColumn,
                  agg: spec.agg,
                  groupByColumn: spec.groupByColumn,
                  sortBy: spec.sortBy,
                  limit: spec.limit,
                  title: spec.title,
                  crossFilters,
                });
                nextCharts[spec.id] = { ...payload, id: spec.id };
              }
            } catch {
              // Skip broken single spec
            }
          }),
        );

        if (!cancelled) setRenderedCharts(nextCharts);
      } finally {
        if (!cancelled) setLoadingCharts(false);
      }
    };

    void runAll();
    return () => {
      cancelled = true;
    };
  }, [profile, activeSpecs, crossFilters, kpiMeasureCol]);

  // 4. Load distinct values when Slicer column changes
  useEffect(() => {
    if (!slicerOpen || !profile || !slicerCol) return;
    let cancelled = false;
    setLoadingSlicerVals(true);
    void fetchDistinctColumnValues(profile.tableName, slicerCol, 80)
      .then((vals) => {
        if (!cancelled) {
          setSlicerValues(vals);
          setSlicerValue(vals[0] || '');
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingSlicerVals(false);
      });
    return () => {
      cancelled = true;
    };
  }, [slicerOpen, profile, slicerCol]);

  const toggleCrossFilter = useCallback((column: string, value: string) => {
    setCrossFilters((prev) => {
      const existing = prev.find((f) => f.column === column);
      if (existing && existing.value === value) {
        return prev.filter((f) => f.column !== column);
      }
      return [...prev.filter((f) => f.column !== column), { column, value }];
    });
  }, []);

  const openNewInspector = (mode: 'single' | 'compare' = 'single') => {
    if (!profile) return;
    setEditingSpecId(null);
    setDraftMode(mode);
    setDraftKind('bar');
    setDraftX(profile.primaryDimension?.name || profile.columns[0]?.name || '');
    setDraftY(profile.primaryMeasure?.name || '');
    setDraftAgg(profile.primaryMeasure?.isPercent ? 'AVG' : 'SUM');
    setDraftGroupBy('');
    setDraftSort('value-desc');
    setDraftLimit(12);
    setDraftTitle('');

    const otherTable = schema.tables.find((t) => t.name !== profile.tableName);
    if (otherTable) {
      setDraftCompareTableB(otherTable.name);
      const shared = profile.columns.filter((c) =>
        otherTable.columns.some((oc) => oc.name.toLowerCase() === c.name.toLowerCase()),
      );
      const sharedDim = shared.find((c) => !c.isNumeric) || shared[0];
      const sharedNum = shared.find((c) => c.isNumeric);
      setDraftCompareDim(sharedDim?.name || '');
      setDraftCompareVal(sharedNum?.name || '');
    }
    setInspectorOpen(true);
  };

  const openEditInspector = (spec: VisualSpec) => {
    setEditingSpecId(spec.id);
    setDraftMode(spec.kind);
    setDraftKind(spec.chartKind);
    setDraftX(spec.xColumn);
    setDraftY(spec.yColumn);
    setDraftAgg(spec.agg);
    setDraftGroupBy(spec.groupByColumn || '');
    setDraftSort(spec.sortBy);
    setDraftLimit(spec.limit);
    setDraftTitle(spec.title || '');
    setDraftCompareTableB(spec.compareTableB || '');
    setDraftCompareDim(spec.compareDimCol || '');
    setDraftCompareVal(spec.compareValCol || '');
    setInspectorOpen(true);
  };

  const handleSaveInspector = () => {
    if (!profile) return;
    const newSpec: VisualSpec =
      draftMode === 'compare'
        ? {
            id: editingSpecId || `cmp-${Date.now()}`,
            kind: 'compare',
            chartKind: draftKind === 'pie' || draftKind === 'scatter' ? 'bar' : draftKind,
            xColumn: draftCompareDim,
            yColumn: draftCompareVal,
            agg: draftAgg,
            sortBy: 'value-desc',
            limit: 15,
            title: draftTitle.trim() || undefined,
            compareTableB: draftCompareTableB,
            compareDimCol: draftCompareDim,
            compareValCol: draftCompareVal,
          }
        : {
            id: editingSpecId || `vis-${Date.now()}`,
            kind: 'single',
            chartKind: draftKind,
            xColumn: draftX,
            yColumn: draftY,
            agg: draftAgg,
            groupByColumn: draftGroupBy || undefined,
            sortBy: draftSort,
            limit: draftLimit,
            title: draftTitle.trim() || undefined,
          };

    if (newSpec.kind === 'compare' && (!newSpec.compareTableB || !newSpec.compareDimCol)) {
      onToast('Pick a comparison table and a shared category column.', 'error');
      return;
    }

    setSpecsByTable((prev) => {
      const list = prev[profile.tableName] || [];
      const updated = editingSpecId
        ? list.map((s) => (s.id === editingSpecId ? newSpec : s))
        : [newSpec, ...list];
      return { ...prev, [profile.tableName]: updated };
    });

    setInspectorOpen(false);
    setEditingSpecId(null);
    onToast(editingSpecId ? 'Visual updated.' : 'Added visual to canvas.', 'success');
  };

  const handleQuickChangeKind = (specId: string, nextKind: ChartKind) => {
    if (!profile) return;
    setSpecsByTable((prev) => ({
      ...prev,
      [profile.tableName]: (prev[profile.tableName] || []).map((s) =>
        s.id === specId ? { ...s, chartKind: nextKind } : s,
      ),
    }));
  };

  const handleRemoveSpec = (specId: string) => {
    if (!profile) return;
    setSpecsByTable((prev) => ({
      ...prev,
      [profile.tableName]: (prev[profile.tableName] || []).filter((s) => s.id !== specId),
    }));
  };

  const handleDuplicateSpec = (spec: VisualSpec) => {
    if (!profile) return;
    const copy: VisualSpec = {
      ...spec,
      id: `dup-${Date.now()}`,
      title: spec.title ? `${spec.title} (Copy)` : undefined,
    };
    setSpecsByTable((prev) => ({
      ...prev,
      [profile.tableName]: [copy, ...(prev[profile.tableName] || [])],
    }));
    onToast('Duplicated visual.', 'info');
  };

  const handleQuickAddPreset = (preset: 'breakdown' | 'trend' | 'donut' | 'scatter') => {
    if (!profile) return;
    const measure =
      profile.columns.find((c) => c.name === kpiMeasureCol && c.isNumeric) ||
      profile.primaryMeasure;
    const numCols = profile.columns.filter((c) => c.isNumeric);
    const dim = profile.primaryDimension || profile.columns[0];
    const altDim =
      profile.columns.find(
        (c) => !c.isNumeric && !c.isDate && c.name !== dim?.name && c.distinctCount >= 2,
      ) || dim;

    let newSpec: VisualSpec | null = null;
    if (preset === 'trend' && profile.primaryDate) {
      newSpec = {
        id: `preset-${Date.now()}`,
        kind: 'single',
        chartKind: 'area',
        xColumn: profile.primaryDate.name,
        yColumn: measure?.name || '',
        agg: measure?.isPercent ? 'AVG' : 'SUM',
        sortBy: 'label-asc',
        limit: 24,
      };
    } else if (preset === 'donut' && altDim) {
      newSpec = {
        id: `preset-${Date.now()}`,
        kind: 'single',
        chartKind: 'pie',
        xColumn: altDim.name,
        yColumn: measure?.name || '',
        agg: measure?.isPercent ? 'AVG' : 'SUM',
        sortBy: 'value-desc',
        limit: 8,
      };
    } else if (preset === 'scatter' && numCols.length >= 2) {
      newSpec = {
        id: `preset-${Date.now()}`,
        kind: 'single',
        chartKind: 'scatter',
        xColumn: numCols[0].name,
        yColumn: numCols[1].name,
        agg: 'SUM',
        sortBy: 'value-desc',
        limit: 40,
      };
    } else if (dim) {
      newSpec = {
        id: `preset-${Date.now()}`,
        kind: 'single',
        chartKind: 'horizontal-bar',
        xColumn: dim.name,
        yColumn: measure?.name || '',
        agg: measure?.isPercent ? 'AVG' : 'SUM',
        sortBy: 'value-desc',
        limit: 12,
      };
    }

    if (!newSpec) return;
    setSpecsByTable((prev) => ({
      ...prev,
      [profile.tableName]: [newSpec!, ...(prev[profile.tableName] || [])],
    }));
    onToast('Added quick visual to canvas.', 'success');
  };

  const numericColumns = useMemo(
    () => (profile?.columns || []).filter((c) => c.isNumeric),
    [profile],
  );

  const otherTables = useMemo(
    () => schema.tables.filter((t) => t.name !== profile?.tableName),
    [schema.tables, profile?.tableName],
  );

  const sharedCompareCols = useMemo(() => {
    if (!profile || !draftCompareTableB) return [];
    const tb = schema.tables.find((t) => t.name === draftCompareTableB);
    if (!tb) return [];
    return profile.columns.filter((c) =>
      tb.columns.some((oc) => oc.name.toLowerCase() === c.name.toLowerCase()),
    );
  }, [profile, draftCompareTableB, schema.tables]);

  if (!currentTable) {
    return (
      <div className="border border-[var(--border)] bg-[var(--surface)] rounded-xl p-8 text-center">
        <p className="text-[14px] text-[var(--muted)]">Load a CSV, Excel, Parquet, or SQLite file to build interactive visuals.</p>
        <button
          type="button"
          onClick={onOpenLoadModal}
          className="cursor-pointer mt-4 h-10 px-4 rounded-lg bg-[var(--accent)] text-white text-[13px] font-medium"
        >
          Load Data
        </button>
      </div>
    );
  }

  const inspectorBody = (
    <div className="space-y-4">
      {otherTables.length > 0 && (
        <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-[var(--surface-alt)]">
          <button
            type="button"
            onClick={() => setDraftMode('single')}
            className={`cursor-pointer py-1.5 rounded-md text-[12px] font-medium transition-colors ${
              draftMode === 'single'
                ? 'bg-[var(--surface)] text-[var(--fg)] shadow-xs'
                : 'text-[var(--muted)] hover:text-[var(--fg)]'
            }`}
          >
            Single Table
          </button>
          <button
            type="button"
            onClick={() => setDraftMode('compare')}
            className={`cursor-pointer py-1.5 rounded-md text-[12px] font-medium transition-colors inline-flex items-center justify-center gap-1 ${
              draftMode === 'compare'
                ? 'bg-[var(--surface)] text-[var(--fg)] shadow-xs'
                : 'text-[var(--muted)] hover:text-[var(--fg)]'
            }`}
          >
            <GitCompareArrows className="w-3.5 h-3.5" />
            <span>Compare 2 Tables</span>
          </button>
        </div>
      )}

      {/* Chart Type Picker */}
      <div>
        <label className="block text-[11.5px] font-medium text-[var(--muted)] mb-1.5">
          Visual Type
        </label>
        <div className="grid grid-cols-3 gap-1.5">
          {CHART_KIND_OPTIONS.filter((o) =>
            draftMode === 'compare' ? o.id !== 'pie' && o.id !== 'scatter' : true,
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setDraftKind(opt.id)}
              className={`cursor-pointer h-9 rounded-lg border text-[12px] font-medium transition-colors ${
                draftKind === opt.id
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                  : 'border-[var(--border)] bg-[var(--bg)] text-[var(--muted)] hover:text-[var(--fg)]'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {draftMode === 'compare' ? (
        <>
          <div>
            <label className="block text-[11.5px] font-medium text-[var(--muted)] mb-1">
              Compare {profile?.tableName} with
            </label>
            <select
              value={draftCompareTableB}
              onChange={(e) => setDraftCompareTableB(e.target.value)}
              className="w-full h-10 px-2.5 rounded-lg border border-[var(--border)] bg-[var(--bg)] text-[13px] text-[var(--fg)]"
            >
              {otherTables.map((t) => (
                <option key={t.name} value={t.name}>
                  {t.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11.5px] font-medium text-[var(--muted)] mb-1">
              Shared Category (X-Axis)
            </label>
            <select
              value={draftCompareDim}
              onChange={(e) => setDraftCompareDim(e.target.value)}
              className="w-full h-10 px-2.5 rounded-lg border border-[var(--border)] bg-[var(--bg)] text-[13px] text-[var(--fg)]"
            >
              <option value="">Select shared column…</option>
              {sharedCompareCols.map((c) => (
                <option key={c.name} value={c.name}>
                  {c.displayLabel} ({c.name})
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block text-[11.5px] font-medium text-[var(--muted)] mb-1">
                Metric Column
              </label>
              <select
                value={draftCompareVal}
                onChange={(e) => setDraftCompareVal(e.target.value)}
                className="w-full h-10 px-2.5 rounded-lg border border-[var(--border)] bg-[var(--bg)] text-[13px] text-[var(--fg)]"
              >
                <option value="">Row Count (*)</option>
                {sharedCompareCols
                  .filter((c) => c.isNumeric)
                  .map((c) => (
                    <option key={c.name} value={c.name}>
                      {c.displayLabel}
                    </option>
                  ))}
              </select>
            </div>

            <div>
              <label className="block text-[11.5px] font-medium text-[var(--muted)] mb-1">
                Aggregation
              </label>
              <select
                value={draftAgg}
                onChange={(e) => setDraftAgg(e.target.value as AggOp)}
                className="w-full h-10 px-2.5 rounded-lg border border-[var(--border)] bg-[var(--bg)] text-[13px] text-[var(--fg)]"
              >
                {AGG_OPTIONS.map((a) => (
                  <option key={a} value={a}>
                    {a}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </>
      ) : (
        <>
          <div>
            <label className="block text-[11.5px] font-medium text-[var(--muted)] mb-1">
              {draftKind === 'scatter' ? 'X-Axis (Numeric)' : 'Category / Date (X-Axis)'}
            </label>
            <select
              value={draftX}
              onChange={(e) => setDraftX(e.target.value)}
              className="w-full h-10 px-2.5 rounded-lg border border-[var(--border)] bg-[var(--bg)] text-[13px] text-[var(--fg)]"
            >
              {(profile?.columns || []).map((c) => (
                <option key={c.name} value={c.name}>
                  {c.displayLabel} ({c.rawType})
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block text-[11.5px] font-medium text-[var(--muted)] mb-1">
                Measure (Y-Axis)
              </label>
              <select
                value={draftY}
                onChange={(e) => setDraftY(e.target.value)}
                className="w-full h-10 px-2.5 rounded-lg border border-[var(--border)] bg-[var(--bg)] text-[13px] text-[var(--fg)]"
              >
                <option value="">Row Count (*)</option>
                {(profile?.columns || [])
                  .filter((c) => c.isNumeric)
                  .map((c) => (
                    <option key={c.name} value={c.name}>
                      {c.displayLabel}
                    </option>
                  ))}
              </select>
            </div>

            <div>
              <label className="block text-[11.5px] font-medium text-[var(--muted)] mb-1">
                Aggregation
              </label>
              <select
                value={draftAgg}
                onChange={(e) => setDraftAgg(e.target.value as AggOp)}
                disabled={!draftY}
                className="w-full h-10 px-2.5 rounded-lg border border-[var(--border)] bg-[var(--bg)] text-[13px] text-[var(--fg)] disabled:opacity-50"
              >
                {AGG_OPTIONS.map((a) => (
                  <option key={a} value={a}>
                    {a}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {draftKind !== 'pie' && draftKind !== 'scatter' && (
            <div>
              <label className="block text-[11.5px] font-medium text-[var(--muted)] mb-1">
                Split Series By (Optional)
              </label>
              <select
                value={draftGroupBy}
                onChange={(e) => setDraftGroupBy(e.target.value)}
                className="w-full h-10 px-2.5 rounded-lg border border-[var(--border)] bg-[var(--bg)] text-[13px] text-[var(--fg)]"
              >
                <option value="">None (single series)</option>
                {(profile?.columns || [])
                  .filter((c) => !c.isNumeric && !c.isDate && c.name !== draftX)
                  .map((c) => (
                    <option key={c.name} value={c.name}>
                      {c.displayLabel} ({c.distinctCount} values)
                    </option>
                  ))}
              </select>
            </div>
          )}

          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block text-[11.5px] font-medium text-[var(--muted)] mb-1">
                Sort Order
              </label>
              <select
                value={draftSort}
                onChange={(e) =>
                  setDraftSort(e.target.value as 'value-desc' | 'value-asc' | 'label-asc')
                }
                className="w-full h-10 px-2.5 rounded-lg border border-[var(--border)] bg-[var(--bg)] text-[13px] text-[var(--fg)]"
              >
                <option value="value-desc">Highest First</option>
                <option value="value-asc">Lowest First</option>
                <option value="label-asc">A → Z / Chronological</option>
              </select>
            </div>

            <div>
              <label className="block text-[11.5px] font-medium text-[var(--muted)] mb-1">
                Top N Groups
              </label>
              <input
                type="number"
                min={3}
                max={40}
                value={draftLimit}
                onChange={(e) => setDraftLimit(Math.max(3, Math.min(40, Number(e.target.value) || 12)))}
                className="w-full h-10 px-2.5 rounded-lg border border-[var(--border)] bg-[var(--bg)] text-[13px] font-mono text-[var(--fg)]"
              />
            </div>
          </div>
        </>
      )}

      <div>
        <label className="block text-[11.5px] font-medium text-[var(--muted)] mb-1">
          Custom Title (Optional)
        </label>
        <input
          type="text"
          value={draftTitle}
          onChange={(e) => setDraftTitle(e.target.value)}
          placeholder="Auto-generated from axes"
          className="w-full h-10 px-3 rounded-lg border border-[var(--border)] bg-[var(--bg)] text-[13px] text-[var(--fg)]"
        />
      </div>
    </div>
  );

  const inspectorActions = (
    <div className="flex items-center justify-end gap-2">
      <button
        type="button"
        onClick={() => setInspectorOpen(false)}
        className="cursor-pointer min-h-[42px] px-4 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] text-[13px] font-medium text-[var(--fg)]"
      >
        Cancel
      </button>
      <button
        type="button"
        onClick={handleSaveInspector}
        className="cursor-pointer min-h-[42px] px-5 rounded-lg bg-[var(--accent)] text-white text-[13px] font-semibold hover:brightness-105"
      >
        {editingSpecId ? 'Apply Changes' : 'Add to Canvas'}
      </button>
    </div>
  );

  return (
    <div className="space-y-4">
      {/* Top Toolbar: Table Picker + Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          {schema.tables.length > 1 && (
            <select
              aria-label="Active visual table"
              value={currentTable.name}
              onChange={(e) => onSelectTable(e.target.value)}
              className="h-10 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] text-[13px] font-medium text-[var(--fg)]"
            >
              {schema.tables.map((t) => (
                <option key={t.name} value={t.name}>
                  {t.name}
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            onClick={() => setSlicerOpen((v) => !v)}
            className={`cursor-pointer h-10 px-3 rounded-lg border text-[13px] font-medium inline-flex items-center gap-1.5 transition-colors ${
              slicerOpen || crossFilters.length > 0
                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                : 'border-[var(--border)] bg-[var(--surface)] text-[var(--fg)] hover:border-[var(--accent)]'
            }`}
          >
            <Filter className="w-3.5 h-3.5" />
            <span>Filter Slicer</span>
            {crossFilters.length > 0 && (
              <span className="font-mono text-[11px] tabular-nums">({crossFilters.length})</span>
            )}
          </button>

          {loadingCharts && (
            <Loader2 className="w-4 h-4 animate-spin text-[var(--accent-text)]" />
          )}
        </div>

        <div className="flex items-center gap-2">
          {/* Desktop 2-Col / 1-Col Layout Density Switcher */}
          <div className="hidden lg:inline-flex items-center p-0.5 rounded-lg bg-[var(--surface-alt)] border border-[var(--border)]">
            <button
              type="button"
              onClick={() => setGridCols(2)}
              title="2-column grid"
              aria-label="2-column grid"
              className={`cursor-pointer h-8 w-8 inline-flex items-center justify-center rounded-md transition-colors ${
                gridCols === 2
                  ? 'bg-[var(--surface)] text-[var(--fg)] shadow-2xs'
                  : 'text-[var(--muted)] hover:text-[var(--fg)]'
              }`}
            >
              <LayoutGrid className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setGridCols(1)}
              title="Wide single-column view"
              aria-label="Wide single-column view"
              className={`cursor-pointer h-8 w-8 inline-flex items-center justify-center rounded-md transition-colors ${
                gridCols === 1
                  ? 'bg-[var(--surface)] text-[var(--fg)] shadow-2xs'
                  : 'text-[var(--muted)] hover:text-[var(--fg)]'
              }`}
            >
              <Rows3 className="w-3.5 h-3.5" />
            </button>
          </div>

          {otherTables.length > 0 && (
            <button
              type="button"
              onClick={() => openNewInspector('compare')}
              className="cursor-pointer h-10 px-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] text-[13px] font-medium text-[var(--fg)] hover:border-[var(--accent)] inline-flex items-center gap-1.5"
            >
              <GitCompareArrows className="w-3.5 h-3.5 text-[var(--accent-text)]" />
              <span className="hidden sm:inline">Compare Tables</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => openNewInspector('single')}
            className="cursor-pointer h-10 px-3.5 rounded-lg bg-[var(--accent)] text-white text-[13px] font-medium hover:brightness-105 inline-flex items-center gap-1.5"
          >
            <Plus className="w-4 h-4" />
            <span>Add Visual</span>
          </button>
        </div>
      </div>

      {/* Inline Filter Slicer Bar */}
      {slicerOpen && profile && (
        <div className="p-3.5 rounded-xl border border-[var(--border-strong)] bg-[var(--surface)] flex flex-wrap items-end gap-2.5">
          <div className="min-w-[160px] flex-1">
            <label className="block text-[11px] font-medium text-[var(--muted)] mb-1">
              Column
            </label>
            <select
              value={slicerCol}
              onChange={(e) => setSlicerCol(e.target.value)}
              className="w-full h-9 px-2.5 rounded-lg border border-[var(--border)] bg-[var(--bg)] text-[12.5px] text-[var(--fg)]"
            >
              {profile.columns.map((c) => (
                <option key={c.name} value={c.name}>
                  {c.displayLabel}
                </option>
              ))}
            </select>
          </div>
          <div className="min-w-[180px] flex-1">
            <label className="block text-[11px] font-medium text-[var(--muted)] mb-1">
              Value {loadingSlicerVals ? '(loading…)' : `(${slicerValues.length})`}
            </label>
            <select
              value={slicerValue}
              onChange={(e) => setSlicerValue(e.target.value)}
              className="w-full h-9 px-2.5 rounded-lg border border-[var(--border)] bg-[var(--bg)] text-[12.5px] text-[var(--fg)]"
            >
              {slicerValues.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
          </div>
          <button
            type="button"
            disabled={!slicerCol || !slicerValue}
            onClick={() => {
              if (!slicerCol || !slicerValue) return;
              toggleCrossFilter(slicerCol, slicerValue);
              setSlicerOpen(false);
            }}
            className="cursor-pointer h-9 px-3.5 rounded-lg bg-[var(--accent)] text-white text-[12.5px] font-medium disabled:opacity-45"
          >
            Apply Filter
          </button>
        </div>
      )}

      {/* Active Cross-Filter Chips */}
      {crossFilters.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 px-3.5 py-2.5 rounded-xl border border-[var(--accent)]/30 bg-[var(--accent-soft)]">
          <span className="text-[12px] font-medium text-[var(--accent-text)]">
            Cross-filtering all visuals:
          </span>
          {crossFilters.map((f) => (
            <span
              key={`${f.column}=${f.value}`}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[var(--surface)] border border-[var(--border)] text-[12px] text-[var(--fg)]"
            >
              <span className="text-[var(--muted)]">{humanizeColName(f.column)}:</span>
              <span className="font-medium">{f.value}</span>
              <button
                type="button"
                onClick={() => toggleCrossFilter(f.column, f.value)}
                aria-label={`Remove filter ${f.column}`}
                className="cursor-pointer text-[var(--muted)] hover:text-[var(--fg)]"
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          ))}
          <button
            type="button"
            onClick={() => setCrossFilters([])}
            className="cursor-pointer ml-auto text-[12px] font-medium text-[var(--accent-text)] hover:underline inline-flex items-center gap-1"
          >
            <RotateCcw className="w-3 h-3" />
            <span>Reset</span>
          </button>
        </div>
      )}

      {/* Exact DuckDB KPI Strip with Metric Switcher + Min/Max Range */}
      {loadingProfile ? (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {[0, 1, 2, 3].map((i) => (
            <div
              key={i}
              className="h-[84px] rounded-xl border border-[var(--border)] bg-[var(--surface)] animate-pulse"
            />
          ))}
        </div>
      ) : (
        kpis && (
          <div className="space-y-2.5">
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3">
              <div className="p-3.5 rounded-xl border border-[var(--border)] bg-[var(--surface)]">
                <div className="text-[11.5px] font-medium text-[var(--muted)]">
                  {crossFilters.length > 0 ? 'Filtered Rows' : 'Total Rows'}
                </div>
                <div className="mt-1 text-[21px] sm:text-[22px] font-semibold font-mono text-[var(--fg)] tabular-nums leading-tight">
                  {kpis.filteredRows.toLocaleString()}
                </div>
                <div className="mt-0.5 text-[11px] font-mono text-[var(--muted)] tabular-nums truncate">
                  {crossFilters.length > 0 && kpis.totalRows > 0 ? (
                    <span className="text-[var(--accent-text)]">
                      {Math.round((kpis.filteredRows / kpis.totalRows) * 1000) / 10}% of{' '}
                      {kpis.totalRows.toLocaleString()}
                    </span>
                  ) : (
                    `${profile?.columns.length || 0} columns · ${currentTable.name}`
                  )}
                </div>
              </div>

              <div className="p-3.5 rounded-xl border border-[var(--border)] bg-[var(--surface)]">
                <div className="flex items-center justify-between gap-1">
                  <span className="text-[11.5px] font-medium text-[var(--muted)] truncate">
                    {kpis.isPercent ? 'Average' : 'Total'}
                  </span>
                  {numericColumns.length > 1 && (
                    <select
                      aria-label="Choose KPI metric"
                      value={kpiMeasureCol || kpis.primaryColName}
                      onChange={(e) => setKpiMeasureCol(e.target.value)}
                      className="max-w-[115px] text-[11px] font-medium text-[var(--accent-text)] bg-transparent border-none focus:outline-none cursor-pointer truncate text-right"
                    >
                      {numericColumns.map((c) => (
                        <option key={c.name} value={c.name}>
                          {c.displayLabel}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
                <div className="mt-1 text-[21px] sm:text-[22px] font-semibold font-mono text-[var(--fg)] tabular-nums leading-tight">
                  {kpis.primaryTotal !== null
                    ? formatCompactMetric(
                        kpis.isPercent ? (kpis.primaryAvg ?? 0) : kpis.primaryTotal,
                        { isCurrency: kpis.isCurrency, isPercent: kpis.isPercent },
                      )
                    : '—'}
                </div>
                <div className="mt-0.5 text-[11px] text-[var(--muted)] truncate">
                  {kpis.primaryLabel}
                </div>
              </div>

              <div className="p-3.5 rounded-xl border border-[var(--border)] bg-[var(--surface)]">
                <div className="text-[11.5px] font-medium text-[var(--muted)] truncate">
                  Avg {kpis.primaryLabel}
                </div>
                <div className="mt-1 text-[21px] sm:text-[22px] font-semibold font-mono text-[var(--fg)] tabular-nums leading-tight">
                  {kpis.primaryAvg !== null
                    ? formatCompactMetric(kpis.primaryAvg, {
                        isCurrency: kpis.isCurrency,
                        isPercent: kpis.isPercent,
                      })
                    : '—'}
                </div>
                <div className="mt-0.5 text-[11px] font-mono text-[var(--muted)] tabular-nums truncate">
                  per row average
                </div>
              </div>

              <div className="p-3.5 rounded-xl border border-[var(--border)] bg-[var(--surface)]">
                <div className="text-[11.5px] font-medium text-[var(--muted)] truncate">
                  Range (Min – Max)
                </div>
                <div className="mt-1 text-[16px] sm:text-[18px] font-semibold font-mono text-[var(--fg)] tabular-nums leading-snug truncate">
                  {kpis.primaryMin !== null && kpis.primaryMax !== null
                    ? `${formatCompactMetric(kpis.primaryMin, {
                        isCurrency: kpis.isCurrency,
                        isPercent: kpis.isPercent,
                      })} – ${formatCompactMetric(kpis.primaryMax, {
                        isCurrency: kpis.isCurrency,
                        isPercent: kpis.isPercent,
                      })}`
                    : '—'}
                </div>
                <div className="mt-1 text-[11px] text-[var(--muted)] truncate">
                  {kpis.primaryLabel} spread
                </div>
              </div>
            </div>

            {/* 1-Tap Power BI Quick-Slicer + Quick Visual Presets Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
              {profile?.primaryDimension && quickFilterVals.length > 1 ? (
                <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar max-w-full">
                  <span className="text-[11.5px] font-medium text-[var(--muted)] whitespace-nowrap shrink-0">
                    {profile.primaryDimension.displayLabel}:
                  </span>
                  {quickFilterVals.slice(0, 6).map((val) => {
                    const active = crossFilters.some(
                      (f) => f.column === profile.primaryDimension?.name && f.value === val,
                    );
                    return (
                      <button
                        key={val}
                        type="button"
                        onClick={() => toggleCrossFilter(profile.primaryDimension!.name, val)}
                        className={`cursor-pointer h-7 px-2.5 rounded-md border text-[11.5px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                          active
                            ? 'border-[var(--accent)] bg-[var(--accent)] text-white'
                            : 'border-[var(--border)] bg-[var(--surface)] text-[var(--fg)] hover:border-[var(--accent)]'
                        }`}
                      >
                        {val}
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div />
              )}

              <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                <button
                  type="button"
                  onClick={() => handleQuickAddPreset('breakdown')}
                  className="cursor-pointer h-7 px-2.5 rounded-md border border-[var(--border)] bg-[var(--surface)] text-[11.5px] font-medium text-[var(--muted)] hover:text-[var(--fg)] hover:border-[var(--accent)] whitespace-nowrap shrink-0"
                >
                  + Top Bars
                </button>
                {profile?.primaryDate && (
                  <button
                    type="button"
                    onClick={() => handleQuickAddPreset('trend')}
                    className="cursor-pointer h-7 px-2.5 rounded-md border border-[var(--border)] bg-[var(--surface)] text-[11.5px] font-medium text-[var(--muted)] hover:text-[var(--fg)] hover:border-[var(--accent)] whitespace-nowrap shrink-0"
                  >
                    + Trend
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => handleQuickAddPreset('donut')}
                  className="cursor-pointer h-7 px-2.5 rounded-md border border-[var(--border)] bg-[var(--surface)] text-[11.5px] font-medium text-[var(--muted)] hover:text-[var(--fg)] hover:border-[var(--accent)] whitespace-nowrap shrink-0"
                >
                  + Donut
                </button>
                {numericColumns.length >= 2 && (
                  <button
                    type="button"
                    onClick={() => handleQuickAddPreset('scatter')}
                    className="cursor-pointer h-7 px-2.5 rounded-md border border-[var(--border)] bg-[var(--surface)] text-[11.5px] font-medium text-[var(--muted)] hover:text-[var(--fg)] hover:border-[var(--accent)] whitespace-nowrap shrink-0"
                  >
                    + Scatter
                  </button>
                )}
              </div>
            </div>
          </div>
        )
      )}

      {/* Main Split: Responsive Chart Grid + Desktop Right Inspector */}
      <div className="flex flex-col lg:flex-row gap-4 items-start">
        <div className="flex-1 min-w-0 w-full">
          {activeSpecs.length === 0 ? (
            <div className="border border-dashed border-[var(--border-strong)] bg-[var(--surface)] rounded-xl p-10 text-center">
              <BarChart3 className="w-7 h-7 text-[var(--muted)] mx-auto mb-2.5" />
              <div className="text-[15px] font-semibold text-[var(--fg)]">
                No visuals on this canvas yet
              </div>
              <p className="text-[13px] text-[var(--muted)] mt-1">
                Click Add Visual to plot any column, split series, or compare two tables side-by-side.
              </p>
              <button
                type="button"
                onClick={() => openNewInspector('single')}
                className="cursor-pointer mt-4 h-10 px-4 rounded-lg bg-[var(--accent)] text-white text-[13px] font-medium inline-flex items-center gap-1.5"
              >
                <Plus className="w-4 h-4" />
                <span>Add Visual</span>
              </button>
            </div>
          ) : (
            <div
              className={`grid grid-cols-1 ${
                gridCols === 1 ? '' : inspectorOpen ? 'xl:grid-cols-2' : 'lg:grid-cols-2'
              } gap-4`}
            >
              {activeSpecs.map((spec) => {
                const payload = renderedCharts[spec.id];
                if (!payload) {
                  return (
                    <div
                      key={spec.id}
                      className="h-[340px] rounded-xl border border-[var(--border)] bg-[var(--surface)] flex items-center justify-center text-[12.5px] text-[var(--muted)]"
                    >
                      <Loader2 className="w-4 h-4 animate-spin mr-2" />
                      Computing in DuckDB…
                    </div>
                  );
                }

                const canCrossFilter =
                  spec.kind === 'single' &&
                  spec.chartKind !== 'scatter' &&
                  !spec.groupByColumn &&
                  !profile?.columns.find((c) => c.name === spec.xColumn)?.isDate;

                const activeVal = canCrossFilter
                  ? crossFilters.find((f) => f.column === spec.xColumn)?.value || null
                  : null;

                return (
                  <StudioChartCard
                    key={spec.id}
                    chart={payload}
                    activeFilterValue={activeVal}
                    onSelectCategory={
                      canCrossFilter
                        ? (val) => toggleCrossFilter(spec.xColumn, val)
                        : undefined
                    }
                    onQuickChangeKind={(k) => handleQuickChangeKind(spec.id, k)}
                    onDuplicate={() => handleDuplicateSpec(spec)}
                    onEdit={() => openEditInspector(spec)}
                    onRemove={() => handleRemoveSpec(spec.id)}
                  />
                );
              })}
            </div>
          )}
        </div>

        {/* Desktop Docked Right-Hand Visual Inspector (lg+) */}
        {inspectorOpen && (
          <aside className="hidden lg:block w-[320px] shrink-0 sticky top-16 rounded-xl border border-[var(--border-strong)] bg-[var(--surface)] p-4">
            <div className="flex items-center justify-between pb-3 mb-3 border-b border-[var(--border)]">
              <div className="inline-flex items-center gap-1.5 text-[13.5px] font-semibold text-[var(--fg)]">
                <SlidersHorizontal className="w-4 h-4 text-[var(--accent-text)]" />
                <span>{editingSpecId ? 'Edit Visual' : 'Add Visual'}</span>
              </div>
              <button
                type="button"
                onClick={() => setInspectorOpen(false)}
                aria-label="Close inspector"
                className="cursor-pointer h-8 w-8 inline-flex items-center justify-center rounded-md text-[var(--muted)] hover:text-[var(--fg)] hover:bg-[var(--surface-alt)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {inspectorBody}
            <div className="pt-4 mt-4 border-t border-[var(--border)]">
              {inspectorActions}
            </div>
          </aside>
        )}
      </div>

      {/* Mobile Full-Height Portaled Visual Sheet (<lg) with Pinned Header & Footer */}
      {inspectorOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="lg:hidden fixed inset-0 z-[100] flex flex-col bg-[var(--surface)] sheet-up"
            role="dialog"
            aria-modal="true"
            aria-label="Visual Inspector"
          >
            <div className="px-4 py-3.5 border-b border-[var(--border)] flex items-center justify-between shrink-0 bg-[var(--surface)]">
              <div className="inline-flex items-center gap-2">
                <SlidersHorizontal className="w-4 h-4 text-[var(--accent-text)]" />
                <h3 className="text-[16px] font-semibold text-[var(--fg)]">
                  {editingSpecId ? 'Edit Visual' : 'Add Visual'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setInspectorOpen(false)}
                aria-label="Close visual sheet"
                className="cursor-pointer min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-lg text-[var(--muted)] hover:text-[var(--fg)] hover:bg-[var(--surface-alt)]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-4">
              {inspectorBody}
            </div>

            <div className="px-4 py-3 border-t border-[var(--border)] bg-[var(--surface-alt)]/60 shrink-0 pb-safe">
              {inspectorActions}
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
