import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AreaChart as AreaChartIcon,
  ArrowRight,
  BarChart2,
  BarChartHorizontal,
  CheckCircle2,
  Compass,
  Download,
  FilePlus2,
  GitCompareArrows,
  LayoutGrid,
  Loader2,
  PieChart as PieChartIcon,
  Plus,
  ScatterChart as ScatterChartIcon,
  Search,
  Table2,
  Upload,
  X,
} from 'lucide-react';
import {
  askDataToChartDeterministic,
  buildChartPayloadFromResult,
  buildStarterVisualConfigs,
  computeAutoDashboard,
  formatCompactNumber,
  profileTableInDuckDb,
  runCrossTableComparisonQuery,
  runVisualBuilderQuery,
} from '../../engine/autoDashboard.ts';
import { compileSchemaBrief } from '../../engine/briefCompiler.ts';
import { generateSqlViaByok } from '../../engine/byokClient.ts';
import { ensureDemoDatabaseLoaded, executeDuckDbSql } from '../../engine/duckdbSandbox.ts';
import {
  getInstantDemoDashboard,
  runInstantDemoBuilder,
} from '../../engine/instantDemoData.ts';
import { suggestQuestionsForSchema } from '../../engine/localTextToSql.ts';
import { planQuestion } from '../../engine/queryPlanner.ts';
import { validateSqlAgainstSchema } from '../../engine/sqlValidator.ts';
import type {
  AggOp,
  AnalyzedSchema,
  AutoDashboardData,
  ByokConfig,
  ChartKind,
  ChartPayload,
  CrossTableCompareConfig,
  DashboardCardItem,
  SuggestedOverlapJoin,
  TableProfile,
  VisualBuilderConfig,
} from '../../engine/types.ts';
import { ChartCard, exportRowsToCsv } from './ChartCard.tsx';
import { TabExplainerBanner } from './TabExplainerBanner.tsx';

interface DataDashboardViewProps {
  schema: AnalyzedSchema;
  activeTable: string;
  onSelectTable: (tableName: string) => void;
  duckDbReady: boolean;
  canRunInDuckDb: boolean;
  byok: ByokConfig;
  overlapJoins: SuggestedOverlapJoin[];
  bannerDismissed: boolean;
  onDismissBanner: () => void;
  onOpenLoadModal: () => void;
  onOpenAddDocument: () => void;
  onOpenSettings: () => void;
}

type DashboardSubView = 'dashboard' | 'ask' | 'rows';
type EditorModalMode = null | 'chart' | 'compare';

const CHART_TYPES: ReadonlyArray<{
  id: ChartKind;
  label: string;
  icon: typeof Activity;
}> = [
  { id: 'bar', label: 'Bar', icon: BarChart2 },
  { id: 'horizontal-bar', label: 'H-Bar', icon: BarChartHorizontal },
  { id: 'line', label: 'Line', icon: Activity },
  { id: 'area', label: 'Area', icon: AreaChartIcon },
  { id: 'pie', label: 'Donut', icon: PieChartIcon },
  { id: 'scatter', label: 'Scatter', icon: ScatterChartIcon },
];

const LIMIT_OPTIONS = [
  { value: 5, label: 'Top 5' },
  { value: 10, label: 'Top 10' },
  { value: 15, label: 'Top 15' },
  { value: 25, label: 'Top 25' },
  { value: 50, label: 'Top 50' },
];

function buildDefaultBuilderConfig(
  tableName: string,
  profile: TableProfile,
): VisualBuilderConfig {
  const starters = buildStarterVisualConfigs(profile, tableName);
  if (starters.length > 0) return starters[0];

  const cols = profile.columns;
  const defaultYCol =
    profile.primaryMeasure || cols.find((c) => c.kind === 'measure' && !c.duplicateOf);
  return {
    tableName,
    chartKind: 'bar',
    xColumn: profile.primaryDimension?.name || cols[0]?.name || '',
    yColumn: defaultYCol?.name || '',
    agg: !defaultYCol ? 'COUNT' : defaultYCol.inferredUnit === 'percent' ? 'AVG' : 'SUM',
    groupByColumn: '',
    sortBy: 'value-desc',
    limit: 12,
  };
}

function buildDefaultCompareConfig(
  schema: AnalyzedSchema,
  activeTable: string,
): CrossTableCompareConfig {
  const tables = schema.tables.filter((t) => t.role !== 'reference');
  const pool = tables.length >= 2 ? tables : schema.tables;
  const tableA = pool.find((t) => t.name === activeTable) || pool[0];
  const tableB = pool.find((t) => t.name !== tableA?.name) || pool[1] || tableA;

  const numA = tableA?.columns.find(
    (c) => (c.role === 'money' || c.role === 'metric') && !c.isPrimaryKey && !c.duplicateOf,
  );
  const numB =
    tableB?.columns.find((c) => c.name.toUpperCase() === numA?.name.toUpperCase()) ||
    tableB?.columns.find(
      (c) => (c.role === 'money' || c.role === 'metric') && !c.isPrimaryKey && !c.duplicateOf,
    );

  // Check if a safe join edge connects tableA and tableB
  const directEdge = schema.edges.find(
    (e) =>
      e.kind !== 'trap' &&
      ((e.sourceTable === tableA?.name && e.targetTable === tableB?.name) ||
        (e.targetTable === tableA?.name && e.sourceTable === tableB?.name)),
  );

  // Check if both tables share a categorical column name for side-by-side comparison
  const sharedCat = tableA?.columns.find(
    (c) =>
      (c.role === 'category' || c.role === 'enum' || c.role === 'name' || c.inferredUnit === 'category') &&
      !c.isPrimaryKey &&
      tableB?.columns.some((oc) => oc.name.toUpperCase() === c.name.toUpperCase()),
  );

  const joinKeyA = directEdge
    ? directEdge.sourceTable === tableA?.name
      ? directEdge.sourceColumn
      : directEdge.targetColumn
    : tableA?.primaryKeys[0] || tableA?.columns[0]?.name || '';
  const joinKeyB = directEdge
    ? directEdge.sourceTable === tableB?.name
      ? directEdge.sourceColumn
      : directEdge.targetColumn
    : tableB?.columns.find((c) => c.name.toUpperCase() === joinKeyA.toUpperCase())?.name ||
      tableB?.primaryKeys[0] ||
      tableB?.columns[0]?.name ||
      '';

  const xColA =
    tableA?.columns.find((c) => c.role === 'name' || c.role === 'category')?.name ||
    tableA?.columns[0]?.name ||
    '';

  return {
    strategy: directEdge && !sharedCat ? 'joined' : 'side-by-side',
    tableA: tableA?.name || '',
    metricA: numA?.name || '',
    aggA: numA ? (numA.inferredUnit === 'percent' ? 'AVG' : 'SUM') : 'COUNT',
    labelA: tableA?.name || '',
    tableB: tableB?.name || '',
    metricB: numB?.name || '',
    aggB: numB ? (numB.inferredUnit === 'percent' ? 'AVG' : 'SUM') : 'COUNT',
    labelB: tableB?.name || '',
    sharedCategoryCol: sharedCat?.name || '',
    joinKeyA,
    joinKeyB,
    xCol: xColA,
    chartKind: directEdge && !sharedCat ? 'horizontal-bar' : 'bar',
    limit: 12,
  };
}

export function DataDashboardView({
  schema,
  activeTable,
  onSelectTable,
  duckDbReady,
  canRunInDuckDb,
  byok,
  overlapJoins,
  bannerDismissed,
  onDismissBanner,
  onOpenLoadModal,
  onOpenAddDocument,
  onOpenSettings,
}: DataDashboardViewProps) {
  const isDemo = schema.sourceKind === 'demo';
  const [subView, setSubView] = useState<DashboardSubView>('dashboard');

  // Cache TableProfile per table so users can build charts from ANY loaded document/table smoothly
  const [profilesByTable, setProfilesByTable] = useState<Record<string, TableProfile>>({});

  // Synchronous Frame-1 instant projection for the sample dataset (0ms latency)
  const instantDemoDash = useMemo<AutoDashboardData | null>(
    () => (isDemo && activeTable ? getInstantDemoDashboard(activeTable) : null),
    [isDemo, activeTable],
  );

  const [liveDashboard, setLiveDashboard] = useState<AutoDashboardData | null>(null);
  const [loadingDash, setLoadingDash] = useState(false);
  const [dashError, setDashError] = useState('');

  const dashboard: AutoDashboardData | null = useMemo(() => {
    if (liveDashboard && liveDashboard.profile.tableName === activeTable) {
      if (isDemo && activeTable === 'TXN_HIST' && instantDemoDash) {
        return {
          ...liveDashboard,
          kpis: {
            ...liveDashboard.kpis,
            totalRowsLabel: instantDemoDash.kpis.totalRowsLabel,
            primaryMetricLabel: instantDemoDash.kpis.primaryMetricLabel,
            secondaryMetricLabel: instantDemoDash.kpis.secondaryMetricLabel,
            secondaryMetricValue: instantDemoDash.kpis.secondaryMetricValue,
            secondaryMetricExpr: instantDemoDash.kpis.secondaryMetricExpr,
            activeEntitiesLabel: instantDemoDash.kpis.activeEntitiesLabel,
            activeEntitiesCount: instantDemoDash.kpis.activeEntitiesCount,
            healthNote: instantDemoDash.kpis.healthNote,
          },
        };
      }
      return liveDashboard;
    }
    return instantDemoDash;
  }, [liveDashboard, instantDemoDash, activeTable, isDemo]);

  // Multi-Chart Dashboard Cards (persists across table switches; seeded with 2 smart visuals on first dataset load!)
  const [dashboardCards, setDashboardCards] = useState<DashboardCardItem[]>([]);
  const seededSignatureRef = useRef<string>('');

  // Modal Editor State (Add Chart / Edit Chart / Compare Tables)
  const [editorMode, setEditorMode] = useState<EditorModalMode>(null);
  const [editingCardId, setEditingCardId] = useState<string | null>(null);

  // Single-Chart Editor State
  const [draftConfig, setDraftConfig] = useState<VisualBuilderConfig | null>(null);
  const [draftPreview, setDraftPreview] = useState<ChartPayload | null>(null);
  const [draftLoading, setDraftLoading] = useState(false);
  const [draftError, setDraftError] = useState('');

  // Cross-Table / Multi-Document Comparison Editor State
  const [compareDraft, setCompareDraft] = useState<CrossTableCompareConfig | null>(null);
  const [comparePreview, setComparePreview] = useState<ChartPayload | null>(null);
  const [compareLoading, setCompareLoading] = useState(false);
  const [compareError, setCompareError] = useState('');

  // NLP-to-Chart state
  const [nlpQuery, setNlpQuery] = useState('');
  const [nlpLoading, setNlpLoading] = useState(false);
  const [nlpError, setNlpError] = useState('');
  const [nlpChart, setNlpChart] = useState<ChartPayload | null>(null);

  // Track base dataset reset (only clear dashboard cards if ALL table names changed — NOT when user appends another document!)
  const prevTablesKeyRef = useRef<string>('');
  useEffect(() => {
    const names = schema.tables.map((t) => t.name);
    const prevNames = prevTablesKeyRef.current ? prevTablesKeyRef.current.split('|') : [];
    const hasOverlap = prevNames.some((n) => names.includes(n));
    if (prevNames.length > 0 && !hasOverlap) {
      setDashboardCards([]);
      setProfilesByTable({});
      setNlpChart(null);
      seededSignatureRef.current = '';
    }
    prevTablesKeyRef.current = names.join('|');
  }, [schema.tables]);

  // Helper to get or lazily compute TableProfile for any loaded table
  const ensureTableProfile = useCallback(
    async (tableName: string): Promise<TableProfile | null> => {
      if (profilesByTable[tableName]) return profilesByTable[tableName];
      if (dashboard && dashboard.profile.tableName === tableName) {
        return dashboard.profile;
      }
      if (!duckDbReady) {
        if (isDemo) {
          const demo = getInstantDemoDashboard(tableName);
          return demo.profile;
        }
        return null;
      }
      const analyzed = schema.tables.find((t) => t.name === tableName);
      const prof = await profileTableInDuckDb(tableName, analyzed);
      setProfilesByTable((prev) => ({ ...prev, [tableName]: prof }));
      return prof;
    },
    [profilesByTable, dashboard, duckDbReady, isDemo, schema.tables],
  );

  // Compute live DuckDB Auto-Dashboard for the active table
  useEffect(() => {
    if (!canRunInDuckDb || !activeTable) {
      setLiveDashboard(null);
      return;
    }

    if (!duckDbReady) {
      if (!isDemo) setLiveDashboard(null);
      return;
    }

    let cancelled = false;
    setLoadingDash(true);
    setDashError('');

    computeAutoDashboard(schema, activeTable)
      .then((data) => {
        if (cancelled) return;
        setLiveDashboard(data);
        setProfilesByTable((prev) => ({ ...prev, [activeTable]: data.profile }));
      })
      .catch((err) => {
        if (!cancelled && !isDemo) {
          setDashError(err instanceof Error ? err.message : 'Unable to profile table.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingDash(false);
      });

    return () => {
      cancelled = true;
    };
  }, [schema, activeTable, duckDbReady, canRunInDuckDb, isDemo]);

  // Seed 2 complementary starter visuals on first load of a dataset/table (so dashboard is immediately rich!)
  useEffect(() => {
    if (!dashboard || !activeTable) return;
    const seedSig = `${activeTable}::${duckDbReady ? 'duck' : 'demo'}`;
    if (dashboardCards.length > 0 && seededSignatureRef.current.startsWith(`${activeTable}::`)) {
      return;
    }
    if (dashboardCards.length > 0 && seededSignatureRef.current !== '') {
      return;
    }

    let cancelled = false;
    const starterConfigs = buildStarterVisualConfigs(dashboard.profile, activeTable);

    const buildCards = async () => {
      const nextCards: DashboardCardItem[] = [];
      for (let i = 0; i < starterConfigs.length; i++) {
        const cfg = starterConfigs[i];
        try {
          let payload: ChartPayload | null = null;
          if (duckDbReady) {
            payload = await runVisualBuilderQuery(cfg, dashboard.profile);
          } else if (isDemo) {
            payload = runInstantDemoBuilder(cfg);
          }
          if (payload) {
            nextCards.push({
              id: `card-${Date.now()}-${i}`,
              mode: 'single',
              config: cfg,
              chart: payload,
            });
          }
        } catch {
          // Skip failed starter visual
        }
      }
      if (!cancelled && nextCards.length > 0) {
        seededSignatureRef.current = seedSig;
        setDashboardCards(nextCards);
      }
    };

    void buildCards();
    return () => {
      cancelled = true;
    };
  }, [dashboard, activeTable, duckDbReady, isDemo, dashboardCards.length]);

  // Live preview runner for Single-Chart Editor Modal
  useEffect(() => {
    if (editorMode !== 'chart' || !draftConfig) return;
    let cancelled = false;

    const runPreview = async () => {
      setDraftLoading(true);
      setDraftError('');
      try {
        const prof = await ensureTableProfile(draftConfig.tableName);
        if (!prof) {
          throw new Error('Table profile is still loading.');
        }
        let payload: ChartPayload | null = null;
        if (duckDbReady) {
          payload = await runVisualBuilderQuery(draftConfig, prof);
        } else if (isDemo) {
          payload = runInstantDemoBuilder(draftConfig);
        }
        if (!cancelled && payload) setDraftPreview(payload);
      } catch (err) {
        if (!cancelled) {
          setDraftError(err instanceof Error ? err.message : 'Unable to build preview.');
        }
      } finally {
        if (!cancelled) setDraftLoading(false);
      }
    };

    void runPreview();
    return () => {
      cancelled = true;
    };
  }, [editorMode, draftConfig, ensureTableProfile, duckDbReady, isDemo]);

  // Live preview runner for Cross-Table Comparison Modal
  useEffect(() => {
    if (editorMode !== 'compare' || !compareDraft) return;
    let cancelled = false;

    const runComparePreview = async () => {
      setCompareLoading(true);
      setCompareError('');
      try {
        if (isDemo && !duckDbReady) {
          await ensureDemoDatabaseLoaded(false);
        }
        const payload = await runCrossTableComparisonQuery(compareDraft, schema);
        if (!cancelled) setComparePreview(payload);
      } catch (err) {
        if (!cancelled) {
          setCompareError(err instanceof Error ? err.message : 'Comparison query failed.');
        }
      } finally {
        if (!cancelled) setCompareLoading(false);
      }
    };

    void runComparePreview();
    return () => {
      cancelled = true;
    };
  }, [editorMode, compareDraft, schema, isDemo, duckDbReady]);

  const byokConfigured = useMemo(
    () => byok.provider === 'ollama' || Boolean(byok.apiKey.trim()),
    [byok],
  );

  const dynamicSuggestions = useMemo(() => suggestQuestionsForSchema(schema), [schema]);

  const activeAnalyzedTable = useMemo(
    () => schema.tables.find((t) => t.name === activeTable),
    [schema.tables, activeTable],
  );

  const handleOpenAddChart = async (targetTable = activeTable) => {
    const prof = await ensureTableProfile(targetTable);
    if (!prof) return;
    setEditingCardId(null);
    setDraftConfig(buildDefaultBuilderConfig(targetTable, prof));
    setDraftPreview(null);
    setDraftError('');
    setEditorMode('chart');
  };

  const handleOpenEditCard = async (card: DashboardCardItem) => {
    setEditingCardId(card.id);
    if (card.mode === 'compare' && card.compareConfig) {
      setCompareDraft({ ...card.compareConfig });
      setComparePreview(card.chart);
      setCompareError('');
      setEditorMode('compare');
    } else if (card.config) {
      await ensureTableProfile(card.config.tableName);
      setDraftConfig({ ...card.config });
      setDraftPreview(card.chart);
      setDraftError('');
      setEditorMode('chart');
    }
  };

  const handleDuplicateCard = (card: DashboardCardItem) => {
    const copy: DashboardCardItem = {
      ...card,
      id: `card-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      chart: {
        ...card.chart,
        id: `chart-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      },
    };
    setDashboardCards((prev) => {
      const idx = prev.findIndex((c) => c.id === card.id);
      if (idx === -1) return [copy, ...prev];
      const next = [...prev];
      next.splice(idx + 1, 0, copy);
      return next;
    });
  };

  const handleToggleWideCard = (cardId: string) => {
    setDashboardCards((prev) =>
      prev.map((c) => (c.id === cardId ? { ...c, wide: !c.wide } : c)),
    );
  };

  const handleSaveChartCard = () => {
    if (!draftConfig || !draftPreview) return;
    const finalChart: ChartPayload = {
      ...draftPreview,
      id: `chart-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    };
    if (editingCardId) {
      setDashboardCards((prev) =>
        prev.map((c) =>
          c.id === editingCardId ? { ...c, config: { ...draftConfig }, chart: finalChart } : c,
        ),
      );
    } else {
      setDashboardCards((prev) => [
        ...prev,
        {
          id: `card-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          mode: 'single',
          config: { ...draftConfig },
          chart: finalChart,
        },
      ]);
    }
    setEditorMode(null);
    setEditingCardId(null);
  };

  const handleOpenCompareBuilder = () => {
    if (schema.tables.length < 2) {
      onOpenAddDocument();
      return;
    }
    setEditingCardId(null);
    setCompareDraft(buildDefaultCompareConfig(schema, activeTable));
    setComparePreview(null);
    setCompareError('');
    setEditorMode('compare');
  };

  const handleSaveCompareCard = () => {
    if (!compareDraft || !comparePreview) return;
    const finalChart: ChartPayload = {
      ...comparePreview,
      id: `compare-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    };
    if (editingCardId) {
      setDashboardCards((prev) =>
        prev.map((c) =>
          c.id === editingCardId
            ? { ...c, compareConfig: { ...compareDraft }, chart: finalChart }
            : c,
        ),
      );
    } else {
      setDashboardCards((prev) => [
        ...prev,
        {
          id: `card-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          mode: 'compare',
          compareConfig: { ...compareDraft },
          chart: finalChart,
          wide: true,
        },
      ]);
    }
    setEditorMode(null);
    setEditingCardId(null);
  };

  const handleAskData = async (overridePrompt?: string, useByok = false) => {
    const q = (overridePrompt ?? nlpQuery).trim();
    if (!q || !canRunInDuckDb) return;
    if (overridePrompt) setNlpQuery(overridePrompt);

    setNlpLoading(true);
    setNlpError('');
    try {
      if (isDemo && !duckDbReady) {
        await ensureDemoDatabaseLoaded(false);
      }

      if (useByok) {
        const plan = planQuestion(schema, q, 'DuckDB');
        const brief = compileSchemaBrief(schema, plan);
        const { sql } = await generateSqlViaByok(byok, brief.promptText);
        const validation = validateSqlAgainstSchema(sql, schema, 'DuckDB');
        if (!validation.readOnlySafe) {
          throw new Error('Blocked unsafe SQL statement returned by model.');
        }
        const res = await executeDuckDbSql(sql, 200);
        setNlpChart(buildChartPayloadFromResult(q, sql, res));
      } else {
        const chart = await askDataToChartDeterministic(q, schema, activeTable);
        setNlpChart(chart);
      }
    } catch (err) {
      setNlpError(err instanceof Error ? err.message : 'Could not build chart for that question.');
    } finally {
      setNlpLoading(false);
    }
  };

  const handlePinNlpChart = () => {
    if (!nlpChart) return;
    setDashboardCards((prev) => [
      ...prev,
      {
        id: `card-ask-${Date.now()}`,
        mode: 'single',
        chart: { ...nlpChart, id: `chart-ask-${Date.now()}` },
      },
    ]);
    setSubView('dashboard');
  };

  // DDL-only state (schema uploaded without actual data rows)
  if (!canRunInDuckDb) {
    return (
      <div>
        <TabExplainerBanner
          message="Build multi-chart dashboards from your uploaded data. Add multiple documents, compare tables side-by-side, and customize every visual."
          dismissed={bannerDismissed}
          onDismiss={onDismissBanner}
        />
        <div className="max-w-xl mx-auto py-12 px-4 text-center space-y-4 border border-[var(--border)] bg-[var(--surface)] rounded-xl">
          <h2 className="font-serif text-[22px] sm:text-[24px] font-medium text-[var(--fg)]">
            SQL schema analyzed—upload tabular rows to build charts
          </h2>
          <p className="text-[14px] text-[var(--muted)] leading-relaxed">
            Your <code className="font-mono text-[12.5px]">CREATE TABLE</code> SQL schema contains
            table definitions without row values. View its full analysis in{' '}
            <strong className="font-medium text-[var(--fg)]">Analyze</strong>, or upload CSV,
            Excel, Parquet, DuckDB, or SQLite files to build custom multi-chart dashboards locally.
          </p>
          <div className="pt-2 flex items-center justify-center">
            <button
              type="button"
              onClick={onOpenLoadModal}
              className="cursor-pointer inline-flex items-center gap-2 min-h-[44px] px-5 rounded-lg bg-[var(--accent)] text-white text-[13.5px] font-medium hover:brightness-105"
            >
              <Upload className="w-4 h-4" />
              <span>Upload CSV / Excel / DuckDB</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Active profile for the Chart Editor Modal
  const draftProfile = draftConfig
    ? profilesByTable[draftConfig.tableName] ||
      (dashboard?.profile.tableName === draftConfig.tableName ? dashboard.profile : undefined)
    : undefined;
  const draftAllCols = draftProfile?.columns || [];
  const draftMeasureCols = draftAllCols.filter((c) => c.kind === 'measure');
  const draftFilterColMeta = draftConfig?.filterColumn
    ? schema.tables
        .find((t) => t.name === draftConfig.tableName)
        ?.columns.find((c) => c.name === draftConfig.filterColumn)
    : undefined;
  const draftFilterValues = Array.from(
    new Set([
      ...(draftFilterColMeta?.enumValues || []),
      ...(draftFilterColMeta?.sampleValues || []),
    ]),
  ).slice(0, 20);

  // Compare Modal helpers
  const compareTableA = compareDraft
    ? schema.tables.find((t) => t.name === compareDraft.tableA)
    : undefined;
  const compareTableB = compareDraft
    ? schema.tables.find((t) => t.name === compareDraft.tableB)
    : undefined;
  const sharedCategories = useMemo(() => {
    if (!compareTableA || !compareTableB) return [];
    return compareTableA.columns.filter(
      (c) =>
        c.role !== 'money' &&
        c.role !== 'metric' &&
        compareTableB.columns.some((oc) => oc.name.toUpperCase() === c.name.toUpperCase()),
    );
  }, [compareTableA, compareTableB]);

  return (
    <div className="space-y-5">
      {/* Dismissible Plain-English Explainer Banner */}
      <TabExplainerBanner
        message="Multi-Chart & Multi-Document Dashboard. Add as many visuals as you want across any uploaded spreadsheet, or compare two documents side-by-side."
        dismissed={bannerDismissed}
        onDismiss={onDismissBanner}
      />

      {/* Multi-Document / Table Bar + "+ Add Document" Action */}
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2 border-b border-[var(--border)]">
          <div className="flex items-center gap-1 overflow-x-auto no-scrollbar min-w-0">
            {schema.tables.map((t) => {
              const active = t.name === activeTable;
              return (
                <button
                  key={t.name}
                  type="button"
                  title={t.sourceFile ? `${t.name} (from ${t.sourceFile})` : t.name}
                  onClick={() => onSelectTable(t.name)}
                  className={`cursor-pointer relative min-h-[40px] px-3 py-2 text-[13px] font-mono whitespace-nowrap shrink-0 transition-colors ${
                    active
                      ? 'text-[var(--fg)] font-medium'
                      : 'text-[var(--muted)] hover:text-[var(--fg)]'
                  }`}
                >
                  <span>{t.name}</span>
                  {t.rowCountHint !== undefined && (
                    <span className="ml-1.5 text-[11px] text-[var(--muted)] tabular-nums">
                      {t.rowCountHint.toLocaleString()}
                    </span>
                  )}
                  {active && (
                    <span className="absolute left-0 right-0 bottom-0 h-[2px] bg-[var(--accent)]" />
                  )}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={onOpenAddDocument}
            className="cursor-pointer shrink-0 mb-1 min-h-[34px] px-2.5 rounded-md border border-[var(--border-strong)] bg-[var(--surface)] text-[12px] font-medium text-[var(--fg)] hover:border-[var(--accent)] hover:text-[var(--accent-text)] inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <FilePlus2 className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Add Document</span>
            <span className="sm:hidden">Add Doc</span>
          </button>
        </div>

        {/* Clean 3-Way Sub-View Switcher + Dashboard Actions */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-grid grid-cols-3 sm:inline-flex w-full sm:w-auto p-1 rounded-lg border border-[var(--border)] bg-[var(--surface-alt)]/70">
            <button
              type="button"
              onClick={() => setSubView('dashboard')}
              className={`cursor-pointer min-h-[38px] px-3 sm:px-4 rounded-md text-[12.5px] font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors ${
                subView === 'dashboard'
                  ? 'bg-[var(--surface)] text-[var(--fg)] shadow-2xs'
                  : 'text-[var(--muted)] hover:text-[var(--fg)]'
              }`}
            >
              <LayoutGrid className="w-3.5 h-3.5" />
              <span>Dashboard</span>
              {dashboardCards.length > 0 && (
                <span className="font-mono text-[11px] text-[var(--accent-text)]">
                  ({dashboardCards.length})
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setSubView('ask')}
              className={`cursor-pointer min-h-[38px] px-3 sm:px-4 rounded-md text-[12.5px] font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors ${
                subView === 'ask'
                  ? 'bg-[var(--surface)] text-[var(--fg)] shadow-2xs'
                  : 'text-[var(--muted)] hover:text-[var(--fg)]'
              }`}
            >
              <Compass className="w-3.5 h-3.5" />
              <span>Ask Data</span>
            </button>

            <button
              type="button"
              onClick={() => setSubView('rows')}
              className={`cursor-pointer min-h-[38px] px-3 sm:px-4 rounded-md text-[12.5px] font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors ${
                subView === 'rows'
                  ? 'bg-[var(--surface)] text-[var(--fg)] shadow-2xs'
                  : 'text-[var(--muted)] hover:text-[var(--fg)]'
              }`}
            >
              <Table2 className="w-3.5 h-3.5" />
              <span>Data Rows</span>
            </button>
          </div>

          {/* Primary Multi-Chart + Multi-Document Action Buttons */}
          {subView === 'dashboard' && dashboard && (
            <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
              <button
                type="button"
                onClick={() => void handleOpenAddChart(activeTable)}
                className="cursor-pointer flex-1 sm:flex-initial min-h-[38px] px-3.5 rounded-lg bg-[var(--accent)] text-white text-[13px] font-medium hover:brightness-105 inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
              >
                <Plus className="w-4 h-4" />
                <span>Add Chart</span>
              </button>

              <button
                type="button"
                onClick={handleOpenCompareBuilder}
                className="cursor-pointer flex-1 sm:flex-initial min-h-[38px] px-3.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] text-[var(--fg)] text-[13px] font-medium hover:border-[var(--accent)] inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
              >
                <GitCompareArrows className="w-4 h-4 text-[var(--accent-text)]" />
                <span>
                  {schema.tables.length >= 2 ? 'Compare Tables' : 'Add Doc to Compare'}
                </span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Loading State */}
      {loadingDash && !dashboard && (
        <div className="grid grid-cols-2 xl:grid-cols-4 gap-3">
          {[0, 1, 2, 3].map((i) => (
            <div
              key={i}
              className="h-[88px] border border-[var(--border)] bg-[var(--surface)] rounded-lg p-4 skeleton-shimmer"
            />
          ))}
        </div>
      )}

      {dashError && (
        <div className="p-4 border border-rose-500/30 bg-rose-500/5 rounded-lg text-[13px] text-rose-500">
          {dashError}
        </div>
      )}

      {dashboard && (
        <>
          {/* Smart Tabular Cleanup Notice */}
          {activeAnalyzedTable?.ingestionNotes && activeAnalyzedTable.ingestionNotes.length > 0 && (
            <div className="border border-emerald-600/30 bg-emerald-500/6 rounded-lg px-3.5 py-2.5 flex items-start gap-2 text-[12.5px] text-[var(--muted)]">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
              <div className="min-w-0 leading-relaxed">
                <span className="font-medium text-[var(--fg)] mr-1.5">Auto-cleaned report:</span>
                <span>{activeAnalyzedTable.ingestionNotes.join(' · ')}</span>
              </div>
            </div>
          )}

          {/* Compact 2x2 Mobile / 4-Col Desktop KPI Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="border border-[var(--border)] bg-[var(--surface)] rounded-lg px-3.5 py-3">
              <div className="text-[11.5px] sm:text-[12px] text-[var(--muted)] truncate">
                {dashboard.kpis.primaryMetricSum !== null
                  ? `Total ${dashboard.kpis.primaryMetricLabel}`
                  : 'Primary sum'}
              </div>
              <div className="mt-1 font-mono text-[20px] sm:text-[23px] font-medium tracking-tight text-[var(--fg)] tabular-nums truncate">
                {formatCompactNumber(
                  dashboard.kpis.primaryMetricSum,
                  dashboard.kpis.isCurrency,
                  dashboard.kpis.isPercent,
                )}
              </div>
              <div className="mt-0.5 text-[11px] text-[var(--muted)] font-mono truncate">
                {dashboard.profile.primaryMeasure
                  ? `SUM(${dashboard.profile.primaryMeasure.name})`
                  : 'No measure'}
              </div>
            </div>

            <div className="border border-[var(--border)] bg-[var(--surface)] rounded-lg px-3.5 py-3">
              <div className="text-[11.5px] sm:text-[12px] text-[var(--muted)] truncate">
                {dashboard.kpis.totalRowsLabel || 'Total rows'}
              </div>
              <div className="mt-1 font-mono text-[20px] sm:text-[23px] font-medium tracking-tight text-[var(--fg)] tabular-nums">
                {dashboard.kpis.totalRows.toLocaleString()}
              </div>
              <div className="mt-0.5 text-[11px] text-[var(--muted)] font-mono tabular-nums truncate">
                {dashboard.profile.columns.length} cols · {activeTable}
              </div>
            </div>

            <div className="border border-[var(--border)] bg-[var(--surface)] rounded-lg px-3.5 py-3">
              <div className="text-[11.5px] sm:text-[12px] text-[var(--muted)] truncate">
                {dashboard.kpis.secondaryMetricLabel
                  ? dashboard.kpis.secondaryMetricLabel
                  : dashboard.kpis.primaryMetricAvg !== null
                    ? `Avg ${dashboard.kpis.primaryMetricLabel}`
                    : 'Average'}
              </div>
              <div className="mt-1 font-mono text-[20px] sm:text-[23px] font-medium tracking-tight text-[var(--fg)] tabular-nums truncate">
                {dashboard.kpis.secondaryMetricValue !== undefined
                  ? formatCompactNumber(
                      dashboard.kpis.secondaryMetricValue,
                      dashboard.kpis.isCurrency,
                      dashboard.kpis.isPercent,
                    )
                  : formatCompactNumber(
                      dashboard.kpis.primaryMetricAvg,
                      dashboard.kpis.isCurrency,
                      dashboard.kpis.isPercent,
                    )}
              </div>
              <div className="mt-0.5 text-[11px] text-[var(--muted)] font-mono truncate">
                {dashboard.kpis.secondaryMetricExpr
                  ? dashboard.kpis.secondaryMetricExpr
                  : dashboard.profile.primaryMeasure
                    ? `AVG(${dashboard.profile.primaryMeasure.name})`
                    : 'No measure'}
              </div>
            </div>

            <div className="border border-[var(--border)] bg-[var(--surface)] rounded-lg px-3.5 py-3">
              <div className="text-[11.5px] sm:text-[12px] text-[var(--muted)] truncate">
                {overlapJoins.length > 0
                  ? 'Loaded documents'
                  : dashboard.kpis.activeEntitiesLabel || 'Data health'}
              </div>
              <div className="mt-1 flex items-baseline gap-1.5">
                <span className="font-mono text-[20px] sm:text-[23px] font-medium tracking-tight text-[var(--fg)] tabular-nums">
                  {dashboard.kpis.activeEntitiesCount !== undefined
                    ? dashboard.kpis.activeEntitiesCount.toLocaleString()
                    : `${dashboard.kpis.healthScore}%`}
                </span>
                <span
                  className={`text-[11.5px] font-medium ${
                    dashboard.kpis.healthScore >= 85
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : dashboard.kpis.healthScore >= 65
                        ? 'text-amber-600 dark:text-amber-400'
                        : 'text-rose-600 dark:text-rose-400'
                  }`}
                >
                  {dashboard.kpis.healthScore >= 85
                    ? 'Healthy'
                    : dashboard.kpis.healthScore >= 65
                      ? 'Watch'
                      : 'Review'}
                </span>
              </div>
              <div
                className="mt-0.5 text-[11px] text-[var(--muted)] truncate"
                title={dashboard.kpis.healthNote}
              >
                {overlapJoins.length > 0
                  ? `${schema.tables.length} tables · ${overlapJoins.length} shared key${overlapJoins.length === 1 ? '' : 's'}`
                  : dashboard.kpis.healthNote}
              </div>
            </div>
          </div>

          {/* SUB-VIEW 1: MULTI-CHART LIVE DASHBOARD */}
          {subView === 'dashboard' && (
            <div className="space-y-4">
              {dashboardCards.length === 0 ? (
                <div className="border border-dashed border-[var(--border-strong)] bg-[var(--surface)] rounded-xl py-12 px-4 text-center space-y-3">
                  <h3 className="font-serif text-[20px] font-medium text-[var(--fg)]">
                    Build your custom dashboard
                  </h3>
                  <p className="text-[13.5px] text-[var(--muted)] max-w-md mx-auto">
                    Add as many charts as you need—bar, horizontal bar, line, area, donut, scatter,
                    or side-by-side comparisons across multiple uploaded documents.
                  </p>
                  <div className="pt-1 flex flex-wrap items-center justify-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => void handleOpenAddChart(activeTable)}
                      className="cursor-pointer min-h-[42px] px-4 rounded-lg bg-[var(--accent)] text-white text-[13px] font-medium hover:brightness-105 inline-flex items-center gap-1.5"
                    >
                      <Plus className="w-4 h-4" />
                      <span>Add First Chart</span>
                    </button>
                    {schema.tables.length >= 2 && (
                      <button
                        type="button"
                        onClick={handleOpenCompareBuilder}
                        className="cursor-pointer min-h-[42px] px-4 rounded-lg border border-[var(--border-strong)] bg-[var(--bg)] text-[var(--fg)] text-[13px] font-medium hover:border-[var(--accent)] inline-flex items-center gap-1.5"
                      >
                        <GitCompareArrows className="w-4 h-4 text-[var(--accent-text)]" />
                        <span>Compare Tables</span>
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
                  {dashboardCards.map((card) => {
                    const sourceTag =
                      card.mode === 'compare' && card.compareConfig
                        ? `${card.compareConfig.tableA} vs ${card.compareConfig.tableB}`
                        : card.config?.tableName;
                    return (
                      <div key={card.id} className={card.wide ? 'xl:col-span-2' : ''}>
                        <ChartCard
                          chart={card.chart}
                          allowKindSwitch
                          sourceTag={sourceTag}
                          isWide={Boolean(card.wide)}
                          onEdit={
                            card.config || card.compareConfig
                              ? () => void handleOpenEditCard(card)
                              : undefined
                          }
                          onDuplicate={() => handleDuplicateCard(card)}
                          onToggleWide={() => handleToggleWideCard(card.id)}
                          onDismiss={() =>
                            setDashboardCards((prev) => prev.filter((item) => item.id !== card.id))
                          }
                          height={card.wide ? 310 : 272}
                        />
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Clean Full-Width Footer Action Bar (Never leaves an awkward dangling half-row card!) */}
              {dashboardCards.length > 0 && (
                <div className="border border-dashed border-[var(--border-strong)] bg-[var(--surface)]/50 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                  <div className="text-[13px] text-[var(--muted)]">
                    Want another angle? Add custom charts from any loaded table or compare documents side-by-side.
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleOpenAddChart(activeTable)}
                      className="cursor-pointer min-h-[36px] px-3.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] text-[12.5px] font-medium text-[var(--fg)] hover:border-[var(--accent)] hover:text-[var(--accent-text)] inline-flex items-center gap-1.5"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Add Visual</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleOpenCompareBuilder}
                      className="cursor-pointer min-h-[36px] px-3.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] text-[12.5px] font-medium text-[var(--muted)] hover:text-[var(--fg)] hover:border-[var(--border-strong)] inline-flex items-center gap-1.5"
                    >
                      <GitCompareArrows className="w-3.5 h-3.5" />
                      <span>
                        {schema.tables.length >= 2 ? 'Compare Tables' : 'Add Doc to Compare'}
                      </span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* SUB-VIEW 2: PLAIN-ENGLISH ASK & AUTO VISUALS */}
          {subView === 'ask' && (
            <div className="space-y-5">
              <section className="space-y-2.5">
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleAskData(undefined, false);
                  }}
                  className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2"
                >
                  <div className="relative flex-1">
                    <Search className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--muted)]" />
                    <input
                      type="text"
                      value={nlpQuery}
                      onChange={(e) => setNlpQuery(e.target.value)}
                      placeholder='Ask in plain English (e.g., "Total AUM by company name")'
                      aria-label="Ask your data a question"
                      className="w-full min-h-[44px] pl-10 pr-3 border border-[var(--border-strong)] bg-[var(--surface)] rounded-lg text-[13.5px] text-[var(--fg)] placeholder:text-[var(--muted)] focus:border-[var(--accent)] focus:outline-none"
                    />
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="submit"
                      disabled={nlpLoading || !nlpQuery.trim()}
                      className="cursor-pointer flex-1 sm:flex-initial min-h-[44px] px-4 rounded-lg bg-[var(--accent)] text-white text-[13px] font-medium hover:brightness-105 disabled:opacity-45 inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                    >
                      {nlpLoading ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <ArrowRight className="w-3.5 h-3.5" />
                      )}
                      <span>Plot locally</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        if (!byokConfigured) {
                          onOpenSettings();
                        } else {
                          void handleAskData(undefined, true);
                        }
                      }}
                      disabled={nlpLoading || (byokConfigured && !nlpQuery.trim())}
                      className="cursor-pointer min-h-[44px] px-3.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] text-[12.5px] text-[var(--muted)] hover:text-[var(--fg)] hover:border-[var(--border-strong)] whitespace-nowrap"
                    >
                      {byokConfigured ? `BYOK (${byok.provider})` : 'BYOK'}
                    </button>
                  </div>
                </form>

                {dynamicSuggestions.length > 0 && (
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[12px] text-[var(--muted)]">
                    <span>Try:</span>
                    {dynamicSuggestions.map((item, idx) => (
                      <span key={item.question} className="inline-flex items-center gap-3">
                        <button
                          type="button"
                          onClick={() => void handleAskData(item.question, false)}
                          className="cursor-pointer text-[var(--muted)] hover:text-[var(--fg)] underline decoration-[var(--border-strong)] underline-offset-4 hover:decoration-[var(--accent)]"
                        >
                          {item.label}
                        </button>
                        {idx < dynamicSuggestions.length - 1 && (
                          <span aria-hidden="true" className="text-[var(--border-strong)]">
                            ·
                          </span>
                        )}
                      </span>
                    ))}
                  </div>
                )}

                {nlpError && <p className="text-[12.5px] text-rose-500">{nlpError}</p>}
              </section>

              {nlpChart && (
                <div className="space-y-2">
                  <div className="flex items-center justify-end">
                    <button
                      type="button"
                      onClick={handlePinNlpChart}
                      className="cursor-pointer min-h-[34px] px-3 rounded-md bg-[var(--accent)] text-white text-[12.5px] font-medium hover:brightness-105 inline-flex items-center gap-1.5"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Add to Dashboard</span>
                    </button>
                  </div>
                  <ChartCard
                    chart={nlpChart}
                    allowKindSwitch
                    onDismiss={() => setNlpChart(null)}
                    height={280}
                  />
                </div>
              )}

              {(dashboard.trendChart || dashboard.categoryChart) && (
                <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
                  {dashboard.trendChart && (
                    <ChartCard chart={dashboard.trendChart} allowKindSwitch height={272} />
                  )}
                  {dashboard.categoryChart && (
                    <ChartCard chart={dashboard.categoryChart} allowKindSwitch height={272} />
                  )}
                </div>
              )}
            </div>
          )}

          {/* SUB-VIEW 3: RAW DATA ROWS */}
          {subView === 'rows' && (
            <div className="border border-[var(--border)] bg-[var(--surface)] rounded-xl overflow-hidden">
              <div className="px-4 py-3 border-b border-[var(--border)] flex flex-wrap items-center justify-between gap-2">
                <div className="text-[12.5px] text-[var(--muted)] font-mono tabular-nums">
                  {activeTable} · showing first {dashboard.previewRows.rows.length} of{' '}
                  {dashboard.kpis.totalRows.toLocaleString()} rows
                </div>
                <button
                  type="button"
                  onClick={() =>
                    exportRowsToCsv(
                      dashboard.previewRows.columns,
                      dashboard.previewRows.rows,
                      `${activeTable}_sample`,
                    )
                  }
                  className="cursor-pointer inline-flex items-center gap-1.5 min-h-[36px] px-3 rounded-md border border-[var(--border)] text-[12px] text-[var(--fg)] hover:border-[var(--accent)]"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Export CSV</span>
                </button>
              </div>
              <div className="overflow-x-auto max-h-[460px]">
                <table className="w-full text-left border-collapse font-mono text-[11.5px] tabular-nums">
                  <thead>
                    <tr className="border-b border-[var(--border)] bg-[var(--bg)]">
                      {dashboard.previewRows.columns.map((c) => (
                        <th
                          key={c}
                          className="px-3 py-2.5 font-medium text-[var(--muted)] whitespace-nowrap"
                        >
                          {c}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]/60">
                    {dashboard.previewRows.rows.map((row, idx) => (
                      <tr key={idx} className="hover:bg-[var(--surface-alt)]/50">
                        {dashboard.previewRows.columns.map((c) => {
                          const v = row[c];
                          const isNum = typeof v === 'number';
                          return (
                            <td
                              key={c}
                              className={`px-3 py-2 text-[var(--fg)] whitespace-nowrap ${
                                isNum ? 'text-right' : 'text-left'
                              }`}
                            >
                              {isNum
                                ? v.toLocaleString(undefined, { maximumFractionDigits: 4 })
                                : v === null || v === undefined
                                  ? '—'
                                  : String(v)}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}

      {/* MODAL 1: ADD / EDIT CUSTOM CHART STUDIO */}
      {editorMode === 'chart' && draftConfig && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-black/55 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-label={editingCardId ? 'Edit chart' : 'Add chart to dashboard'}
        >
          <div className="w-full max-w-4xl max-h-[92vh] border border-[var(--border-strong)] bg-[var(--surface)] rounded-xl shadow-2xl flex flex-col overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[var(--border)] flex items-center justify-between gap-3">
              <div>
                <h2 className="font-serif text-[20px] font-medium text-[var(--fg)] leading-tight">
                  {editingCardId ? 'Edit Visual' : 'Add Custom Visual'}
                </h2>
                <p className="text-[12.5px] text-[var(--muted)]">
                  Choose any loaded document/table, visual style, axes, aggregation, and filters.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setEditorMode(null);
                  setEditingCardId(null);
                }}
                aria-label="Close chart studio"
                className="cursor-pointer w-8 h-8 inline-flex items-center justify-center rounded-md text-[var(--muted)] hover:text-[var(--fg)] hover:bg-[var(--surface-alt)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
              {/* Row 1: Source Table + Visual Type */}
              <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
                <label className="md:col-span-4 block space-y-1">
                  <span className="block text-[12px] font-medium text-[var(--muted)]">
                    Source Table / Document
                  </span>
                  <select
                    value={draftConfig.tableName}
                    onChange={async (e) => {
                      const nextTbl = e.target.value;
                      const prof = await ensureTableProfile(nextTbl);
                      if (prof) {
                        setDraftConfig({
                          ...buildDefaultBuilderConfig(nextTbl, prof),
                          chartKind: draftConfig.chartKind,
                        });
                      }
                    }}
                    className="w-full min-h-[40px] px-3 border border-[var(--border-strong)] bg-[var(--bg)] rounded-lg font-mono text-[12.5px] text-[var(--fg)] cursor-pointer"
                  >
                    {schema.tables.map((t) => (
                      <option key={t.name} value={t.name}>
                        {t.name} {t.rowCountHint ? `(${t.rowCountHint.toLocaleString()} rows)` : ''}
                      </option>
                    ))}
                  </select>
                </label>

                <div className="md:col-span-8 space-y-1">
                  <span className="block text-[12px] font-medium text-[var(--muted)]">
                    Visual Type
                  </span>
                  <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5">
                    {CHART_TYPES.map((ct) => {
                      const Icon = ct.icon;
                      const active = draftConfig.chartKind === ct.id;
                      return (
                        <button
                          key={ct.id}
                          type="button"
                          onClick={() =>
                            setDraftConfig({ ...draftConfig, chartKind: ct.id })
                          }
                          className={`cursor-pointer min-h-[40px] px-2 rounded-lg border text-[12px] font-medium inline-flex items-center justify-center gap-1 transition-colors ${
                            active
                              ? 'border-[var(--accent)] bg-[var(--accent)] text-white'
                              : 'border-[var(--border)] bg-[var(--bg)] text-[var(--fg)] hover:border-[var(--border-strong)]'
                          }`}
                        >
                          <Icon className="w-3.5 h-3.5 shrink-0" />
                          <span>{ct.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Row 2: X-Axis, Y-Axis, Aggregation, Split Series */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <label className="block space-y-1">
                  <span className="block text-[12px] font-medium text-[var(--muted)]">
                    {draftConfig.chartKind === 'pie' ? 'Slice Category' : 'X-Axis Column'}
                  </span>
                  <select
                    value={draftConfig.xColumn}
                    onChange={(e) =>
                      setDraftConfig({ ...draftConfig, xColumn: e.target.value })
                    }
                    className="w-full min-h-[40px] px-3 border border-[var(--border-strong)] bg-[var(--bg)] rounded-lg font-mono text-[12px] text-[var(--fg)] cursor-pointer"
                  >
                    {draftAllCols.map((c) => (
                      <option key={c.name} value={c.name}>
                        {c.displayLabel || c.name} ({c.inferredUnit || c.kind})
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block space-y-1">
                  <span className="block text-[12px] font-medium text-[var(--muted)]">
                    {draftConfig.chartKind === 'pie' ? 'Slice Value' : 'Y-Axis Metric'}
                  </span>
                  <select
                    value={draftConfig.yColumn}
                    onChange={(e) => {
                      const nextY = e.target.value;
                      const picked = draftMeasureCols.find((c) => c.name === nextY);
                      const nextAgg: AggOp = !nextY
                        ? 'COUNT'
                        : picked?.inferredUnit === 'percent'
                          ? 'AVG'
                          : draftConfig.agg === 'COUNT'
                            ? 'SUM'
                            : draftConfig.agg;
                      setDraftConfig({ ...draftConfig, yColumn: nextY, agg: nextAgg });
                    }}
                    className="w-full min-h-[40px] px-3 border border-[var(--border-strong)] bg-[var(--bg)] rounded-lg font-mono text-[12px] text-[var(--fg)] cursor-pointer"
                  >
                    <option value="">Row count (COUNT)</option>
                    {draftMeasureCols.map((c) => (
                      <option key={c.name} value={c.name}>
                        {c.displayLabel || c.name} ({c.inferredUnit || 'number'})
                      </option>
                    ))}
                  </select>
                </label>

                {draftConfig.chartKind !== 'scatter' && (
                  <label className="block space-y-1">
                    <span className="block text-[12px] font-medium text-[var(--muted)]">
                      Aggregation
                    </span>
                    <select
                      value={!draftConfig.yColumn ? 'COUNT' : draftConfig.agg}
                      disabled={!draftConfig.yColumn}
                      onChange={(e) =>
                        setDraftConfig({ ...draftConfig, agg: e.target.value as AggOp })
                      }
                      className="w-full min-h-[40px] px-3 border border-[var(--border-strong)] bg-[var(--bg)] rounded-lg font-mono text-[12px] text-[var(--fg)] cursor-pointer disabled:opacity-60"
                    >
                      {draftConfig.yColumn ? (
                        <>
                          <option value="SUM">SUM (Total)</option>
                          <option value="AVG">AVG (Average)</option>
                          <option value="MIN">MIN (Lowest)</option>
                          <option value="MAX">MAX (Highest)</option>
                          <option value="COUNT">COUNT (Rows)</option>
                        </>
                      ) : (
                        <option value="COUNT">COUNT (Rows)</option>
                      )}
                    </select>
                  </label>
                )}

                {draftConfig.chartKind !== 'scatter' && draftConfig.chartKind !== 'pie' && (
                  <label className="block space-y-1">
                    <span className="block text-[12px] font-medium text-[var(--muted)]">
                      Split Series / Group By
                    </span>
                    <select
                      value={draftConfig.groupByColumn}
                      onChange={(e) =>
                        setDraftConfig({ ...draftConfig, groupByColumn: e.target.value })
                      }
                      className="w-full min-h-[40px] px-3 border border-[var(--border-strong)] bg-[var(--bg)] rounded-lg font-mono text-[12px] text-[var(--fg)] cursor-pointer"
                    >
                      <option value="">None (Single series)</option>
                      {draftAllCols
                        .filter((c) => c.kind === 'dimension' && c.name !== draftConfig.xColumn)
                        .map((c) => (
                          <option key={c.name} value={c.name}>
                            {c.displayLabel || c.name}
                          </option>
                        ))}
                    </select>
                  </label>
                )}
              </div>

              {/* Row 3: Sort, Limit, Quick Filter, Custom Title */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-1 border-t border-[var(--border)]">
                <label className="block space-y-1">
                  <span className="block text-[12px] font-medium text-[var(--muted)]">
                    Sort &amp; Limit
                  </span>
                  <div className="grid grid-cols-2 gap-1.5">
                    <select
                      value={draftConfig.sortBy || 'value-desc'}
                      onChange={(e) =>
                        setDraftConfig({
                          ...draftConfig,
                          sortBy: e.target.value as VisualBuilderConfig['sortBy'],
                        })
                      }
                      className="min-h-[38px] px-2 border border-[var(--border)] bg-[var(--bg)] rounded-lg text-[12px] text-[var(--fg)] cursor-pointer"
                    >
                      <option value="value-desc">Highest</option>
                      <option value="value-asc">Lowest</option>
                      <option value="label-asc">A → Z</option>
                    </select>
                    <select
                      value={draftConfig.limit || 12}
                      onChange={(e) =>
                        setDraftConfig({ ...draftConfig, limit: Number(e.target.value) })
                      }
                      className="min-h-[38px] px-2 border border-[var(--border)] bg-[var(--bg)] rounded-lg text-[12px] text-[var(--fg)] cursor-pointer"
                    >
                      {LIMIT_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </label>

                <label className="block space-y-1">
                  <span className="block text-[12px] font-medium text-[var(--muted)]">
                    Filter Column (Optional)
                  </span>
                  <select
                    value={draftConfig.filterColumn || ''}
                    onChange={(e) =>
                      setDraftConfig({
                        ...draftConfig,
                        filterColumn: e.target.value,
                        filterValue: '',
                      })
                    }
                    className="w-full min-h-[38px] px-2.5 border border-[var(--border)] bg-[var(--bg)] rounded-lg font-mono text-[12px] text-[var(--fg)] cursor-pointer"
                  >
                    <option value="">No filter</option>
                    {draftAllCols
                      .filter((c) => c.kind === 'dimension' || c.kind === 'entity')
                      .map((c) => (
                        <option key={c.name} value={c.name}>
                          {c.displayLabel || c.name}
                        </option>
                      ))}
                  </select>
                </label>

                <label className="block space-y-1">
                  <span className="block text-[12px] font-medium text-[var(--muted)]">
                    Filter Value
                  </span>
                  {draftFilterValues.length > 0 ? (
                    <select
                      disabled={!draftConfig.filterColumn}
                      value={draftConfig.filterValue || ''}
                      onChange={(e) =>
                        setDraftConfig({ ...draftConfig, filterValue: e.target.value })
                      }
                      className="w-full min-h-[38px] px-2.5 border border-[var(--border)] bg-[var(--bg)] rounded-lg font-mono text-[12px] text-[var(--fg)] cursor-pointer disabled:opacity-50"
                    >
                      <option value="">All values</option>
                      {draftFilterValues.map((val) => (
                        <option key={val} value={val}>
                          {val}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      type="text"
                      disabled={!draftConfig.filterColumn}
                      value={draftConfig.filterValue || ''}
                      onChange={(e) =>
                        setDraftConfig({ ...draftConfig, filterValue: e.target.value })
                      }
                      placeholder={draftConfig.filterColumn ? 'Exact value…' : 'Pick column first'}
                      className="w-full min-h-[38px] px-2.5 border border-[var(--border)] bg-[var(--bg)] rounded-lg text-[12px] text-[var(--fg)] disabled:opacity-50"
                    />
                  )}
                </label>

                <label className="block space-y-1">
                  <span className="block text-[12px] font-medium text-[var(--muted)]">
                    Custom Title (Optional)
                  </span>
                  <input
                    type="text"
                    value={draftConfig.title || ''}
                    onChange={(e) =>
                      setDraftConfig({ ...draftConfig, title: e.target.value })
                    }
                    placeholder="Auto-generated title"
                    className="w-full min-h-[38px] px-2.5 border border-[var(--border)] bg-[var(--bg)] rounded-lg text-[12.5px] text-[var(--fg)]"
                  />
                </label>
              </div>

              {/* Live Preview */}
              <div className="pt-1">
                {draftError && <p className="mb-2 text-[12.5px] text-rose-500">{draftError}</p>}
                {draftLoading && !draftPreview ? (
                  <div className="h-[260px] rounded-xl border border-[var(--border)] bg-[var(--bg)] flex items-center justify-center gap-2 text-[13px] text-[var(--muted)]">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Computing live preview…</span>
                  </div>
                ) : (
                  draftPreview && <ChartCard chart={draftPreview} height={260} />
                )}
              </div>
            </div>

            <div className="px-5 py-3.5 border-t border-[var(--border)] bg-[var(--bg)]/70 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setEditorMode(null);
                  setEditingCardId(null);
                }}
                className="cursor-pointer min-h-[40px] px-4 rounded-lg border border-[var(--border)] bg-[var(--surface)] text-[13px] text-[var(--fg)]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!draftPreview || draftLoading}
                onClick={handleSaveChartCard}
                className="cursor-pointer min-h-[40px] px-5 rounded-lg bg-[var(--accent)] text-white text-[13px] font-medium hover:brightness-105 disabled:opacity-45 inline-flex items-center gap-1.5"
              >
                <Plus className="w-4 h-4" />
                <span>{editingCardId ? 'Save Changes' : 'Add to Dashboard'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 2: CROSS-DOCUMENT / MULTI-TABLE COMPARISON BUILDER */}
      {editorMode === 'compare' && compareDraft && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-black/55 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-label="Compare tables or documents"
        >
          <div className="w-full max-w-4xl max-h-[92vh] border border-[var(--border-strong)] bg-[var(--surface)] rounded-xl shadow-2xl flex flex-col overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[var(--border)] flex items-center justify-between gap-3">
              <div>
                <h2 className="font-serif text-[20px] font-medium text-[var(--fg)] leading-tight">
                  Compare Tables &amp; Documents
                </h2>
                <p className="text-[12.5px] text-[var(--muted)]">
                  Compare two uploaded files side-by-side or plot joined columns across related tables.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setEditorMode(null);
                  setEditingCardId(null);
                }}
                aria-label="Close comparison builder"
                className="cursor-pointer w-8 h-8 inline-flex items-center justify-center rounded-md text-[var(--muted)] hover:text-[var(--fg)] hover:bg-[var(--surface-alt)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
              {/* Strategy Toggle */}
              <div className="inline-grid grid-cols-2 p-1 rounded-lg border border-[var(--border)] bg-[var(--bg)]">
                <button
                  type="button"
                  onClick={() =>
                    setCompareDraft({ ...compareDraft, strategy: 'side-by-side', chartKind: 'bar' })
                  }
                  className={`cursor-pointer min-h-[36px] px-4 rounded-md text-[12.5px] font-medium transition-colors ${
                    compareDraft.strategy === 'side-by-side'
                      ? 'bg-[var(--surface)] text-[var(--fg)] shadow-2xs'
                      : 'text-[var(--muted)] hover:text-[var(--fg)]'
                  }`}
                >
                  Side-by-Side Comparison
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setCompareDraft({
                      ...compareDraft,
                      strategy: 'joined',
                      chartKind: 'horizontal-bar',
                    })
                  }
                  className={`cursor-pointer min-h-[36px] px-4 rounded-md text-[12.5px] font-medium transition-colors ${
                    compareDraft.strategy === 'joined'
                      ? 'bg-[var(--surface)] text-[var(--fg)] shadow-2xs'
                      : 'text-[var(--muted)] hover:text-[var(--fg)]'
                  }`}
                >
                  Joined Cross-Table Chart
                </button>
              </div>

              {/* Table A vs Table B selectors */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="p-3.5 rounded-lg border border-[var(--border)] bg-[var(--bg)]/60 space-y-2.5">
                  <div className="text-[12px] font-medium text-[var(--accent-text)]">
                    Document / Table A
                  </div>
                  <select
                    value={compareDraft.tableA}
                    onChange={(e) => {
                      const nextT = schema.tables.find((t) => t.name === e.target.value);
                      const firstNum = nextT?.columns.find(
                        (c) => (c.role === 'money' || c.role === 'metric') && !c.isPrimaryKey,
                      );
                      setCompareDraft({
                        ...compareDraft,
                        tableA: e.target.value,
                        labelA: e.target.value,
                        metricA: firstNum?.name || '',
                        xCol: nextT?.columns.find((c) => c.role === 'name' || c.role === 'category')?.name || nextT?.columns[0]?.name || '',
                        joinKeyA: nextT?.primaryKeys[0] || nextT?.columns[0]?.name || '',
                      });
                    }}
                    className="w-full min-h-[38px] px-2.5 border border-[var(--border-strong)] bg-[var(--surface)] rounded-md font-mono text-[12px] text-[var(--fg)] cursor-pointer"
                  >
                    {schema.tables.map((t) => (
                      <option key={t.name} value={t.name}>
                        {t.name}
                      </option>
                    ))}
                  </select>

                  {compareDraft.strategy === 'side-by-side' ? (
                    <div className="grid grid-cols-3 gap-2">
                      <select
                        value={compareDraft.aggA}
                        onChange={(e) =>
                          setCompareDraft({ ...compareDraft, aggA: e.target.value as AggOp })
                        }
                        className="min-h-[36px] px-2 border border-[var(--border)] bg-[var(--surface)] rounded-md font-mono text-[12px] text-[var(--fg)]"
                      >
                        <option value="SUM">SUM</option>
                        <option value="AVG">AVG</option>
                        <option value="MIN">MIN</option>
                        <option value="MAX">MAX</option>
                        <option value="COUNT">COUNT</option>
                      </select>
                      <select
                        value={compareDraft.metricA}
                        onChange={(e) =>
                          setCompareDraft({ ...compareDraft, metricA: e.target.value })
                        }
                        className="col-span-2 min-h-[36px] px-2 border border-[var(--border)] bg-[var(--surface)] rounded-md font-mono text-[12px] text-[var(--fg)]"
                      >
                        <option value="">Row Count (*)</option>
                        {(compareTableA?.columns || [])
                          .filter((c) => c.role === 'money' || c.role === 'metric' || /INT|DEC|NUM|DOUBLE|FLOAT/i.test(c.rawType))
                          .map((c) => (
                            <option key={c.name} value={c.name}>
                              {c.displayLabel || c.name}
                            </option>
                          ))}
                      </select>
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 gap-2">
                      <label className="block space-y-1">
                        <span className="text-[11px] text-[var(--muted)]">Join Key (A)</span>
                        <select
                          value={compareDraft.joinKeyA || ''}
                          onChange={(e) =>
                            setCompareDraft({ ...compareDraft, joinKeyA: e.target.value })
                          }
                          className="w-full min-h-[36px] px-2 border border-[var(--border)] bg-[var(--surface)] rounded-md font-mono text-[12px] text-[var(--fg)]"
                        >
                          {(compareTableA?.columns || []).map((c) => (
                            <option key={c.name} value={c.name}>
                              {c.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="block space-y-1">
                        <span className="text-[11px] text-[var(--muted)]">Label / X-Axis (A)</span>
                        <select
                          value={compareDraft.xCol || ''}
                          onChange={(e) =>
                            setCompareDraft({ ...compareDraft, xCol: e.target.value })
                          }
                          className="w-full min-h-[36px] px-2 border border-[var(--border)] bg-[var(--surface)] rounded-md font-mono text-[12px] text-[var(--fg)]"
                        >
                          {(compareTableA?.columns || []).map((c) => (
                            <option key={c.name} value={c.name}>
                              {c.displayLabel || c.name}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                  )}
                </div>

                <div className="p-3.5 rounded-lg border border-[var(--border)] bg-[var(--bg)]/60 space-y-2.5">
                  <div className="text-[12px] font-medium text-[#4E89E8]">
                    Document / Table B
                  </div>
                  <select
                    value={compareDraft.tableB}
                    onChange={(e) => {
                      const nextT = schema.tables.find((t) => t.name === e.target.value);
                      const firstNum = nextT?.columns.find(
                        (c) => (c.role === 'money' || c.role === 'metric') && !c.isPrimaryKey,
                      );
                      setCompareDraft({
                        ...compareDraft,
                        tableB: e.target.value,
                        labelB: e.target.value,
                        metricB: firstNum?.name || '',
                        joinKeyB:
                          nextT?.columns.find(
                            (c) => c.name.toUpperCase() === (compareDraft.joinKeyA || '').toUpperCase(),
                          )?.name ||
                          nextT?.primaryKeys[0] ||
                          nextT?.columns[0]?.name ||
                          '',
                      });
                    }}
                    className="w-full min-h-[38px] px-2.5 border border-[var(--border-strong)] bg-[var(--surface)] rounded-md font-mono text-[12px] text-[var(--fg)] cursor-pointer"
                  >
                    {schema.tables.map((t) => (
                      <option key={t.name} value={t.name}>
                        {t.name}
                      </option>
                    ))}
                  </select>

                  <div className="grid grid-cols-3 gap-2">
                    <select
                      value={compareDraft.aggB}
                      onChange={(e) =>
                        setCompareDraft({ ...compareDraft, aggB: e.target.value as AggOp })
                      }
                      className="min-h-[36px] px-2 border border-[var(--border)] bg-[var(--surface)] rounded-md font-mono text-[12px] text-[var(--fg)]"
                    >
                      <option value="SUM">SUM</option>
                      <option value="AVG">AVG</option>
                      <option value="MIN">MIN</option>
                      <option value="MAX">MAX</option>
                      <option value="COUNT">COUNT</option>
                    </select>
                    <select
                      value={compareDraft.metricB}
                      onChange={(e) =>
                        setCompareDraft({ ...compareDraft, metricB: e.target.value })
                      }
                      className="col-span-2 min-h-[36px] px-2 border border-[var(--border)] bg-[var(--surface)] rounded-md font-mono text-[12px] text-[var(--fg)]"
                    >
                      <option value="">Row Count (*)</option>
                      {(compareTableB?.columns || [])
                        .filter((c) => c.role === 'money' || c.role === 'metric' || /INT|DEC|NUM|DOUBLE|FLOAT/i.test(c.rawType))
                        .map((c) => (
                          <option key={c.name} value={c.name}>
                            {c.displayLabel || c.name}
                          </option>
                        ))}
                    </select>
                  </div>

                  {compareDraft.strategy === 'joined' && (
                    <label className="block space-y-1">
                      <span className="text-[11px] text-[var(--muted)]">Join Key (B)</span>
                      <select
                        value={compareDraft.joinKeyB || ''}
                        onChange={(e) =>
                          setCompareDraft({ ...compareDraft, joinKeyB: e.target.value })
                        }
                        className="w-full min-h-[36px] px-2 border border-[var(--border)] bg-[var(--surface)] rounded-md font-mono text-[12px] text-[var(--fg)]"
                      >
                        {(compareTableB?.columns || []).map((c) => (
                          <option key={c.name} value={c.name}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>
              </div>

              {/* Shared Category Breakdown (Side-by-Side mode) */}
              {compareDraft.strategy === 'side-by-side' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="block space-y-1">
                    <span className="block text-[12px] font-medium text-[var(--muted)]">
                      Break Down by Shared Column (Optional)
                    </span>
                    <select
                      value={compareDraft.sharedCategoryCol || ''}
                      onChange={(e) =>
                        setCompareDraft({ ...compareDraft, sharedCategoryCol: e.target.value })
                      }
                      className="w-full min-h-[38px] px-2.5 border border-[var(--border-strong)] bg-[var(--bg)] rounded-lg font-mono text-[12px] text-[var(--fg)]"
                    >
                      <option value="">None (Compare overall totals)</option>
                      {sharedCategories.map((c) => (
                        <option key={c.name} value={c.name}>
                          {c.displayLabel || c.name}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="block space-y-1">
                    <span className="block text-[12px] font-medium text-[var(--muted)]">
                      Chart Style
                    </span>
                    <select
                      value={compareDraft.chartKind || 'bar'}
                      onChange={(e) =>
                        setCompareDraft({
                          ...compareDraft,
                          chartKind: e.target.value as ChartKind,
                        })
                      }
                      className="w-full min-h-[38px] px-2.5 border border-[var(--border-strong)] bg-[var(--bg)] rounded-lg text-[12.5px] text-[var(--fg)]"
                    >
                      <option value="bar">Grouped Vertical Bars</option>
                      {compareDraft.sharedCategoryCol && <option value="line">Comparison Line</option>}
                      {compareDraft.sharedCategoryCol && <option value="area">Comparison Area</option>}
                      {!compareDraft.sharedCategoryCol && (
                        <option value="horizontal-bar">Horizontal Bars</option>
                      )}
                    </select>
                  </label>
                </div>
              )}

              {/* Live Comparison Preview */}
              <div className="pt-1">
                {compareError && <p className="mb-2 text-[12.5px] text-rose-500">{compareError}</p>}
                {compareLoading && !comparePreview ? (
                  <div className="h-[260px] rounded-xl border border-[var(--border)] bg-[var(--bg)] flex items-center justify-center gap-2 text-[13px] text-[var(--muted)]">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Running cross-table comparison in DuckDB-Wasm…</span>
                  </div>
                ) : (
                  comparePreview && <ChartCard chart={comparePreview} height={260} />
                )}
              </div>
            </div>

            <div className="px-5 py-3.5 border-t border-[var(--border)] bg-[var(--bg)]/70 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setEditorMode(null);
                  setEditingCardId(null);
                }}
                className="cursor-pointer min-h-[40px] px-4 rounded-lg border border-[var(--border)] bg-[var(--surface)] text-[13px] text-[var(--fg)]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!comparePreview || compareLoading}
                onClick={handleSaveCompareCard}
                className="cursor-pointer min-h-[40px] px-5 rounded-lg bg-[var(--accent)] text-white text-[13px] font-medium hover:brightness-105 disabled:opacity-45 inline-flex items-center gap-1.5"
              >
                <GitCompareArrows className="w-4 h-4" />
                <span>{editingCardId ? 'Save Comparison' : 'Add Comparison to Dashboard'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
