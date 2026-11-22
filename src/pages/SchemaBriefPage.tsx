import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowUpRight,
  BarChart3,
  Database,
  GitCompareArrows,
  Merge,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Settings,
  Sun,
  Table2,
  Terminal,
  Trash2,
  Upload,
} from 'lucide-react';
import { LoadDataModal } from '../components/schemabrief/LoadDataModal.tsx';
import { SettingsDrawer } from '../components/schemabrief/SettingsDrawer.tsx';
import { CompareDiffView } from '../components/studio/CompareDiffView.tsx';
import { DataCatalogSidebar } from '../components/studio/DataCatalogSidebar.tsx';
import { ExploreView } from '../components/studio/ExploreView.tsx';
import { MixMatchView } from '../components/studio/MixMatchView.tsx';
import { QueryLabView } from '../components/studio/QueryLabView.tsx';
import {
  VisualsStudioView,
  type QuickChartRequest,
} from '../components/studio/VisualsStudioView.tsx';
import { WelcomeLanding, type StudioTab } from '../components/studio/WelcomeLanding.tsx';
import { useToast } from '../components/Toast.tsx';
import { pickDefaultDashboardTable } from '../engine/autoDashboard.ts';
import { parseSchemaInput } from '../engine/ddlParser.ts';
import {
  detectValueOverlapJoins,
  getDuckDbConnection,
  inspectExcelWorkbook,
  loadExcelSheetsIntoDuckDb,
  loadLocalFileIntoDuckDb,
  quoteIdent,
} from '../engine/duckdbSandbox.ts';
import { planQuestion } from '../engine/queryPlanner.ts';
import { loadCommerceSamplePackIntoDuckDb } from '../engine/sampleCommercePack.ts';
import { analyzeSchema } from '../engine/schemaAnalyzer.ts';
import {
  loadByokConfig,
  loadUserNicknames,
  saveByokConfig,
  saveUserNicknames,
} from '../engine/storage.ts';
import type {
  ByokConfig,
  ExcelWorkbookInspect,
  ParsedSchema,
  ParsedTable,
  SqlDialect,
  UserNicknames,
} from '../engine/types.ts';
import { useEditorialTheme } from '../utils/theme.ts';

function mergeParsedSchemas(base: ParsedSchema, incoming: ParsedSchema): ParsedSchema {
  const map = new Map<string, ParsedTable>();
  for (const t of base.tables) map.set(t.name.toUpperCase(), t);
  for (const t of incoming.tables) map.set(t.name.toUpperCase(), t);
  const tables = Array.from(map.values());
  return {
    sourceName: `${base.sourceName} + ${incoming.sourceName}`,
    sourceKind:
      base.sourceKind === 'file-upload' || incoming.sourceKind === 'file-upload'
        ? 'file-upload'
        : incoming.sourceKind,
    rawText: [base.rawText, incoming.rawText].filter(Boolean).join('\n\n'),
    tables,
    parseWarnings: [...base.parseWarnings, ...incoming.parseWarnings],
  };
}

interface NavTabDef {
  id: StudioTab;
  label: string;
  mobileLabel: string;
  icon: typeof Table2;
}

export function SchemaBriefPage({ initialTab = 'welcome' }: { initialTab?: StudioTab }) {
  const { dark, toggleTheme } = useEditorialTheme();
  const { toast } = useToast();
  const navigate = useNavigate();

  const [activeTab, setActiveTab] = useState<StudioTab>(initialTab);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [loadModalOpen, setLoadModalOpen] = useState(false);
  const [loadModalAppendMode, setLoadModalAppendMode] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  // ZERO PRELOADED DATABASE: strictly null on arrival until user loads files/DDL or clicks opt-in sample
  const [ddlText, setDdlText] = useState('');
  const [parsedSchema, setParsedSchema] = useState<ParsedSchema | null>(null);
  const [nicknames, setNicknames] = useState<UserNicknames>(() => loadUserNicknames());
  const [dialect, setDialect] = useState<SqlDialect>('DuckDB');
  const [byok, setByok] = useState<ByokConfig>(() => loadByokConfig());

  const [loadingFile, setLoadingFile] = useState(false);
  const [pendingExcel, setPendingExcel] = useState<ExcelWorkbookInspect | null>(null);
  const [activeTable, setActiveTable] = useState('');
  const [injectedSql, setInjectedSql] = useState<{ sql: string; nonce: number } | null>(null);
  const [quickChartRequest, setQuickChartRequest] = useState<QuickChartRequest | null>(null);

  // Stealth Owner Access: Global Cmd/Ctrl + Shift + . navigates straight to private /studio
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const isDot = e.key === '.' || e.code === 'Period';
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && isDot) {
        e.preventDefault();
        navigate('/studio');
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [navigate]);

  const analyzedSchema = useMemo(
    () => (parsedSchema ? analyzeSchema(parsedSchema, nicknames) : null),
    [parsedSchema, nicknames],
  );

  // Used by SchemaGraph inside MixMatchView for edge highlights
  const queryPlan = useMemo(
    () => (analyzedSchema ? planQuestion(analyzedSchema, '', dialect) : null),
    [analyzedSchema, dialect],
  );

  // Keep activeTable valid whenever tables change
  useEffect(() => {
    if (!analyzedSchema || analyzedSchema.tables.length === 0) {
      setActiveTable('');
      return;
    }
    if (!analyzedSchema.tables.some((t) => t.name === activeTable)) {
      setActiveTable(pickDefaultDashboardTable(analyzedSchema));
    }
  }, [analyzedSchema, activeTable]);

  const canRunQueries =
    parsedSchema?.sourceKind === 'file-upload' || parsedSchema?.sourceKind === 'demo';
  const hasLoadedData = Boolean(parsedSchema && analyzedSchema && analyzedSchema.tables.length > 0);
  const tableCount = analyzedSchema?.tables.length || 0;

  // Adaptive Navigation — Progressive Disclosure:
  // 0 tables -> none (WelcomeLanding only)
  // 1 tabular table -> Explore · Visuals · Query (3 clean tabs)
  // 2+ tabular tables -> Explore · Visuals · Diff · Mix & Match · Query (5 tabs)
  // SQL DDL only -> Map · Query (2 tabs)
  const visibleTabs = useMemo<NavTabDef[]>(() => {
    if (!hasLoadedData) return [];
    if (!canRunQueries) {
      return [
        { id: 'mix', label: 'Schema Map', mobileLabel: 'Map', icon: Merge },
        { id: 'query', label: 'Query Lab', mobileLabel: 'SQL', icon: Terminal },
      ];
    }
    if (tableCount >= 2) {
      return [
        { id: 'explore', label: 'Explore', mobileLabel: 'Explore', icon: Table2 },
        { id: 'visuals', label: 'Visuals', mobileLabel: 'Charts', icon: BarChart3 },
        { id: 'diff', label: 'Diff', mobileLabel: 'Diff', icon: GitCompareArrows },
        { id: 'mix', label: 'Lookup & Mix', mobileLabel: 'Lookup', icon: Merge },
        { id: 'query', label: 'Query Lab', mobileLabel: 'SQL', icon: Terminal },
      ];
    }
    return [
      { id: 'explore', label: 'Explore', mobileLabel: 'Explore', icon: Table2 },
      { id: 'visuals', label: 'Visuals', mobileLabel: 'Charts', icon: BarChart3 },
      { id: 'query', label: 'Query Lab', mobileLabel: 'SQL', icon: Terminal },
    ];
  }, [hasLoadedData, canRunQueries, tableCount]);

  // If user is on a tab that doesn't apply (e.g., deleted 2nd table while on Diff), fall back gracefully
  useEffect(() => {
    if (!hasLoadedData) return;
    if (activeTab === 'welcome') return;
    if (!visibleTabs.some((t) => t.id === activeTab) && visibleTabs[0]) {
      setActiveTab(visibleTabs[0].id);
    }
  }, [hasLoadedData, activeTab, visibleTabs]);

  const handleTabSwitch = useCallback((tab: StudioTab) => {
    setActiveTab(tab);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const openLoadModal = useCallback((append = false) => {
    setLoadModalAppendMode(append);
    setLoadModalOpen(true);
  }, []);

  const applyMultiTableJoinDetection = useCallback(async (schemaObj: ParsedSchema) => {
    if (schemaObj.tables.length < 2) return schemaObj;
    try {
      const { inferredFks } = await detectValueOverlapJoins(schemaObj.tables);
      if (inferredFks.size === 0) return schemaObj;
      const updatedTables = schemaObj.tables.map((t) => {
        const extra = inferredFks.get(t.name);
        if (!extra || extra.length === 0) return t;
        const mergedFks = [...t.foreignKeys];
        for (const fk of extra) {
          if (
            !mergedFks.some(
              (x) =>
                x.column.toLowerCase() === fk.column.toLowerCase() &&
                x.refTable.toLowerCase() === fk.refTable.toLowerCase(),
            )
          ) {
            mergedFks.push(fk);
          }
        }
        return { ...t, foreignKeys: mergedFks };
      });
      return { ...schemaObj, tables: updatedTables };
    } catch {
      return schemaObj;
    }
  }, []);

  // Opt-in 3-file sample pack loader (ONLY on explicit click)
  const handleLoadSamplePack = useCallback(async () => {
    setLoadingFile(true);
    try {
      let loaded = await loadCommerceSamplePackIntoDuckDb();
      loaded = await applyMultiTableJoinDetection(loaded);
      setDdlText(loaded.rawText);
      setParsedSchema(loaded);
      setActiveTable('Q1_ORDERS');
      setLoadModalOpen(false);
      setActiveTab('explore');
      toast(
        'Loaded 3-file sample (Q1_ORDERS, Q2_ORDERS, CUSTOMERS) — Diff & Mix & Match unlocked.',
        'success',
      );
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Unable to load sample pack.', 'error');
    } finally {
      setLoadingFile(false);
    }
  }, [applyMultiTableJoinDetection, toast]);

  const handleApplyDdl = useCallback(
    (raw: string) => {
      const parsed = parseSchemaInput(raw, 'SQL Schema', 'ddl');
      if (parsed.tables.length === 0) {
        toast(parsed.parseWarnings[0] || 'No CREATE TABLE definitions detected.', 'error');
        return;
      }
      setDdlText(raw);
      setParsedSchema(parsed);
      setActiveTable(parsed.tables[0].name);
      setLoadModalOpen(false);
      setActiveTab('mix');
      toast(`Parsed ${parsed.tables.length} tables locally in your browser.`, 'success');
    },
    [toast],
  );

  const handleFilesSelected = useCallback(
    async (files: File[], append: boolean) => {
      if (files.length === 0) return;

      // Multi-sheet Excel workbook -> show sheet picker inside modal
      if (files.length === 1 && /\.(xlsx|xls)$/i.test(files[0].name)) {
        try {
          const info = await inspectExcelWorkbook(files[0]);
          if (info.sheetNames.length > 1) {
            setLoadModalAppendMode(append);
            setPendingExcel(info);
            setLoadModalOpen(true);
            return;
          }
        } catch (err) {
          toast(err instanceof Error ? err.message : 'Unable to read Excel workbook.', 'error');
          return;
        }
      }

      setLoadingFile(true);
      try {
        let workingSchema: ParsedSchema | null = append && parsedSchema ? parsedSchema : null;
        let lastWasDdlOnly = false;

        for (const file of files) {
          const lower = file.name.toLowerCase();
          if (lower.endsWith('.sql') || lower.endsWith('.ddl') || lower.endsWith('.json')) {
            const text = await file.text();
            const parsed = parseSchemaInput(
              text,
              file.name,
              lower.endsWith('.json') ? 'catalog-json' : 'ddl',
            );
            if (parsed.tables.length > 0) {
              workingSchema = workingSchema ? mergeParsedSchemas(workingSchema, parsed) : parsed;
              lastWasDdlOnly = true;
            }
          } else {
            const loaded = await loadLocalFileIntoDuckDb(file);
            if (loaded.tables.length > 0) {
              workingSchema = workingSchema ? mergeParsedSchemas(workingSchema, loaded) : loaded;
              lastWasDdlOnly = false;
            }
          }
        }

        if (!workingSchema || workingSchema.tables.length === 0) {
          toast('No tables detected in the selected file(s).', 'error');
          return;
        }

        if (workingSchema.sourceKind === 'file-upload') {
          workingSchema = await applyMultiTableJoinDetection(workingSchema);
        }

        setDdlText(workingSchema.rawText);
        setParsedSchema(workingSchema);
        setActiveTable(workingSchema.tables[workingSchema.tables.length - 1].name);
        setLoadModalOpen(false);
        setActiveTab(
          lastWasDdlOnly && workingSchema.sourceKind !== 'file-upload' ? 'mix' : 'explore',
        );

        const count = workingSchema.tables.length;
        toast(
          count >= 2 && workingSchema.sourceKind === 'file-upload'
            ? `Loaded ${count} tables — Diff & Mix & Match unlocked.`
            : `Loaded ${count} table${count === 1 ? '' : 's'} locally into DuckDB-Wasm.`,
          'success',
        );
      } catch (err) {
        toast(err instanceof Error ? err.message : 'Unable to load file locally.', 'error');
      } finally {
        setLoadingFile(false);
      }
    },
    [parsedSchema, applyMultiTableJoinDetection, toast],
  );

  const handleConfirmExcelSheets = useCallback(
    async (sheets: string[], append: boolean) => {
      if (!pendingExcel) return;
      setLoadingFile(true);
      try {
        const loaded = await loadExcelSheetsIntoDuckDb(pendingExcel.file, sheets);
        let merged = append && parsedSchema ? mergeParsedSchemas(parsedSchema, loaded) : loaded;
        merged = await applyMultiTableJoinDetection(merged);

        setDdlText(merged.rawText);
        setParsedSchema(merged);
        setActiveTable(loaded.tables[0]?.name || merged.tables[0]?.name || '');
        setPendingExcel(null);
        setLoadModalOpen(false);
        setActiveTab('explore');
        toast(
          `Loaded ${loaded.tables.length} Excel sheet${loaded.tables.length === 1 ? '' : 's'} locally.`,
          'success',
        );
      } catch (err) {
        toast(err instanceof Error ? err.message : 'Failed to load Excel sheets.', 'error');
      } finally {
        setLoadingFile(false);
      }
    },
    [pendingExcel, parsedSchema, applyMultiTableJoinDetection, toast],
  );

  const handleClearData = useCallback(() => {
    setParsedSchema(null);
    setDdlText('');
    setActiveTable('');
    setSidebarOpen(false);
    setActiveTab('welcome');
    toast('Workspace cleared.', 'success');
  }, [toast]);

  const handleRemoveTable = useCallback(
    async (tableName: string) => {
      if (!parsedSchema) return;
      try {
        if (canRunQueries) {
          const conn = await getDuckDbConnection();
          await conn.query(`DROP TABLE IF EXISTS ${quoteIdent(tableName)};`);
        }
      } catch {
        // Non-fatal
      }

      const remaining = parsedSchema.tables.filter((t) => t.name !== tableName);
      if (remaining.length === 0) {
        handleClearData();
        return;
      }

      setParsedSchema({ ...parsedSchema, tables: remaining });
      if (activeTable === tableName) {
        setActiveTable(remaining[0].name);
      }
      toast(`Removed ${tableName}.`, 'info');
    },
    [parsedSchema, canRunQueries, activeTable, handleClearData, toast],
  );

  const handleTableMutated = useCallback((updatedTable: ParsedTable, ddl: string) => {
    setParsedSchema((prev) => {
      if (!prev) return prev;
      const exists = prev.tables.some((t) => t.name === updatedTable.name);
      const nextTables = exists
        ? prev.tables.map((t) => (t.name === updatedTable.name ? updatedTable : t))
        : [...prev.tables, updatedTable];
      return {
        ...prev,
        tables: nextTables,
        rawText: ddl ? `${prev.rawText}\n\n${ddl}`.trim() : prev.rawText,
      };
    });
  }, []);

  const handleBlendedTableCreated = useCallback(
    (table: ParsedTable, ddl: string) => {
      setParsedSchema((prev) => {
        if (!prev) return prev;
        const filtered = prev.tables.filter(
          (t) => t.name.toUpperCase() !== table.name.toUpperCase(),
        );
        return {
          ...prev,
          tables: [...filtered, table],
          rawText: `${prev.rawText}\n\n${ddl}`.trim(),
        };
      });
      setActiveTable(table.name);
    },
    [],
  );

  const handleQuickChartColumn = useCallback((tableName: string, colName: string) => {
    setActiveTable(tableName);
    setQuickChartRequest({ tableName, colName, nonce: Date.now() });
    setActiveTab('visuals');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const handleOpenSqlInLab = useCallback((sql: string) => {
    setInjectedSql({ sql, nonce: Date.now() });
    setActiveTab('query');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const handleByokChange = useCallback((patch: Partial<ByokConfig>) => {
    setByok((prev) => {
      const next = { ...prev, ...patch };
      saveByokConfig(next);
      return next;
    });
  }, []);

  const handleResetNicknames = useCallback(() => {
    const empty: UserNicknames = { tables: {}, columns: {} };
    saveUserNicknames(empty);
    setNicknames(empty);
    toast('Reset column labels.', 'success');
  }, [toast]);

  const showWorkspace = hasLoadedData && activeTab !== 'welcome';

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--fg)] flex flex-col">
      {/* Top 52px–56px Precision Header — Progressive Disclosure: Nav reveals ONLY once data is loaded */}
      <header className="sticky top-0 z-30 h-[52px] md:h-14 border-b border-[var(--border)] bg-[var(--surface)]/95 backdrop-blur-xs">
        <div className="h-full max-w-[1440px] mx-auto px-4 sm:px-6 flex items-center justify-between gap-4">
          {/* Brand Wordmark */}
          <button
            type="button"
            onClick={() => handleTabSwitch('welcome')}
            className="cursor-pointer inline-flex items-center gap-2 whitespace-nowrap shrink-0"
          >
            <span className="h-7 w-7 rounded-lg bg-[var(--accent)] text-white inline-flex items-center justify-center">
              <Database className="w-3.5 h-3.5" />
            </span>
            <span className="text-[16.5px] font-bold tracking-tight text-[var(--fg)]">
              SchemaBrief
            </span>
          </button>

          {/* Desktop Workspace Tabs — Hidden until data is loaded */}
          {hasLoadedData ? (
            <nav
              aria-label="Workspace modes"
              className="hidden md:flex items-center h-full gap-6 shrink-0"
            >
              {visibleTabs.map((tab) => {
                const Icon = tab.icon;
                const active = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => handleTabSwitch(tab.id)}
                    className={`cursor-pointer relative h-full inline-flex items-center gap-1.5 text-[13.5px] whitespace-nowrap shrink-0 transition-colors ${
                      active
                        ? 'text-[var(--fg)] font-semibold'
                        : 'text-[var(--muted)] hover:text-[var(--fg)]'
                    }`}
                  >
                    <Icon className={`w-3.5 h-3.5 ${active ? 'text-[var(--accent-text)]' : ''}`} />
                    <span>{tab.label}</span>
                    {active && (
                      <span className="absolute left-0 right-0 bottom-0 h-[2px] bg-[var(--accent)]" />
                    )}
                  </button>
                );
              })}
            </nav>
          ) : (
            <div className="hidden md:block" />
          )}

          {/* Right Action Zone */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <button
              type="button"
              onClick={() => openLoadModal(hasLoadedData)}
              className="cursor-pointer min-h-[38px] sm:h-9 sm:min-h-0 px-3 sm:px-3.5 rounded-lg bg-[var(--accent)] text-white text-[12.5px] sm:text-[13px] font-semibold hover:brightness-105 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              {hasLoadedData ? <Plus className="w-3.5 h-3.5" /> : <Upload className="w-3.5 h-3.5" />}
              <span className="sm:hidden">{hasLoadedData ? 'Add' : 'Load'}</span>
              <span className="hidden sm:inline">
                {hasLoadedData ? 'Add File / DB' : 'Load Data'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              title="Dialect & BYOK settings"
              aria-label="Open settings"
              className="cursor-pointer min-h-[40px] min-w-[40px] sm:min-h-0 sm:min-w-0 sm:h-9 sm:w-9 inline-flex items-center justify-center rounded-lg text-[var(--muted)] hover:text-[var(--fg)] hover:bg-[var(--surface-alt)]"
            >
              <Settings className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={toggleTheme}
              title={dark ? 'Switch to light theme' : 'Switch to dark theme'}
              aria-label={dark ? 'Switch to light theme' : 'Switch to dark theme'}
              className="cursor-pointer min-h-[40px] min-w-[40px] sm:min-h-0 sm:min-w-0 sm:h-9 sm:w-9 inline-flex items-center justify-center rounded-lg text-[var(--muted)] hover:text-[var(--fg)] hover:bg-[var(--surface-alt)]"
            >
              {dark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
          </div>
        </div>
      </header>

      {/* Main Content: Strictly WelcomeLanding until user loads data */}
      {!showWorkspace || !analyzedSchema || !queryPlan ? (
        <main className="flex-1 w-full page-fade">
          <WelcomeLanding
            hasLoadedData={hasLoadedData}
            loadedSourceName={parsedSchema?.sourceName}
            loadedTableCount={tableCount}
            canRunQueries={canRunQueries}
            loadingFile={loadingFile}
            onFilesSelected={(files) => void handleFilesSelected(files, false)}
            onApplyDdl={handleApplyDdl}
            onLoadSamplePack={() => void handleLoadSamplePack()}
            onNavigateTab={handleTabSwitch}
            onClearData={handleClearData}
          />
        </main>
      ) : (
        <div className="flex-1 flex max-w-[1440px] w-full mx-auto min-h-0 relative">
          {/* Desktop Collapsible Data Catalog Rail */}
          {sidebarOpen && (
            <div className="hidden lg:block sticky top-14 h-[calc(100vh-3.5rem)] shrink-0">
              <DataCatalogSidebar
                schema={analyzedSchema}
                activeTable={activeTable}
                onSelectTable={(tn) => setActiveTable(tn)}
                onAddFile={() => openLoadModal(true)}
                onRemoveTable={(tn) => void handleRemoveTable(tn)}
                onClose={() => setSidebarOpen(false)}
              />
            </div>
          )}

          {/* Mobile/Tablet Slide-Over Data Catalog Drawer */}
          {sidebarOpen && (
            <div className="lg:hidden fixed inset-0 z-[100] flex">
              <div
                className="fixed inset-0 bg-black/50 backdrop-blur-[1px]"
                onClick={() => setSidebarOpen(false)}
                aria-hidden="true"
              />
              <div className="relative z-10 h-full max-w-[85vw] bg-[var(--surface)] shadow-xl flex flex-col">
                <DataCatalogSidebar
                  schema={analyzedSchema}
                  activeTable={activeTable}
                  onSelectTable={(tn) => {
                    setActiveTable(tn);
                    setSidebarOpen(false);
                  }}
                  onAddFile={() => {
                    setSidebarOpen(false);
                    openLoadModal(true);
                  }}
                  onRemoveTable={(tn) => void handleRemoveTable(tn)}
                  onClose={() => setSidebarOpen(false)}
                />
              </div>
            </div>
          )}

          <main className="flex-1 min-w-0 px-3.5 sm:px-6 lg:px-7 py-4 sm:py-5 page-fade">
            {/* Clean Compact Workspace Context Strip */}
            <div className="mb-4 pb-3 border-b border-[var(--border)] flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <button
                  type="button"
                  onClick={() => setSidebarOpen((v) => !v)}
                  className={`cursor-pointer inline-flex min-h-[38px] sm:h-9 items-center gap-1.5 px-3 rounded-lg border text-[12.5px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                    sidebarOpen
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                      : 'border-[var(--border-strong)] bg-[var(--surface)] text-[var(--fg)] hover:border-[var(--accent)]'
                  }`}
                >
                  {sidebarOpen ? (
                    <PanelLeftClose className="w-3.5 h-3.5" />
                  ) : (
                    <PanelLeftOpen className="w-3.5 h-3.5" />
                  )}
                  <span>Catalog ({tableCount})</span>
                </button>

                <div className="text-[12.5px] text-[var(--muted)] truncate">
                  <span className="font-medium text-[var(--fg)]">{parsedSchema?.sourceName}</span>
                  {canRunQueries && tableCount === 1 && (
                    <button
                      type="button"
                      onClick={() => openLoadModal(true)}
                      className="cursor-pointer hidden sm:inline ml-2 text-[12px] text-[var(--accent-text)] hover:underline"
                    >
                      + Add 2nd file to unlock Diff &amp; Mix &amp; Match
                    </button>
                  )}
                </div>
              </div>

              <button
                type="button"
                onClick={handleClearData}
                aria-label="Clear workspace"
                className="cursor-pointer inline-flex items-center gap-1 min-h-[38px] sm:h-8 px-2.5 rounded-lg text-[12px] text-[var(--muted)] hover:text-rose-600 dark:hover:text-rose-400 shrink-0"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Clear</span>
              </button>
            </div>

            {/* Active Studio Workspace View */}
            {activeTab === 'explore' && canRunQueries && (
              <ExploreView
                schema={analyzedSchema}
                activeTable={activeTable}
                onSelectTable={setActiveTable}
                onTableMutated={handleTableMutated}
                onQuickChartColumn={handleQuickChartColumn}
                onToast={toast}
              />
            )}

            {activeTab === 'visuals' && canRunQueries && (
              <VisualsStudioView
                schema={analyzedSchema}
                activeTable={activeTable}
                onSelectTable={setActiveTable}
                quickChartRequest={quickChartRequest}
                onClearQuickChartRequest={() => setQuickChartRequest(null)}
                onOpenLoadModal={() => openLoadModal(false)}
                onToast={toast}
              />
            )}

            {activeTab === 'diff' && canRunQueries && (
              <CompareDiffView
                schema={analyzedSchema}
                onAddFile={() => openLoadModal(true)}
                onToast={toast}
              />
            )}

            {activeTab === 'mix' && (
              <MixMatchView
                schema={analyzedSchema}
                plan={queryPlan}
                dark={dark}
                canRunQueries={canRunQueries}
                onAddFile={() => openLoadModal(true)}
                onBlendedTableCreated={handleBlendedTableCreated}
                onOpenSqlInLab={handleOpenSqlInLab}
                onExploreTable={(tableName) => {
                  setActiveTable(tableName);
                  handleTabSwitch('explore');
                }}
                onChartTable={(tableName) => {
                  setActiveTable(tableName);
                  handleTabSwitch('visuals');
                }}
                onDiffTable={(tableName) => {
                  setActiveTable(tableName);
                  handleTabSwitch('diff');
                }}
                onToast={toast}
              />
            )}

            {activeTab === 'query' && (
              <QueryLabView
                schema={analyzedSchema}
                activeTable={activeTable}
                dialect={dialect}
                canRunQueries={canRunQueries}
                byok={byok}
                injectedSql={injectedSql}
                onDialectChange={setDialect}
                onOpenSettings={() => setSettingsOpen(true)}
                onToast={toast}
              />
            )}
          </main>
        </div>
      )}

      {/* Clean Minimal Footer — Extra bottom spacing ONLY when mobile Bottom Tab Bar is visible */}
      <footer
        className={`border-t border-[var(--border)] bg-[var(--surface)] ${
          hasLoadedData ? 'pb-20 md:pb-0' : 'pb-0'
        }`}
      >
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 text-[12px] text-[var(--muted)]">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-semibold text-[var(--fg)]">SchemaBrief</span>
            <span aria-hidden="true">·</span>
            <span>100% browser-local DuckDB-Wasm workbench · zero files uploaded</span>
          </div>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <a
              href="https://pushkaraj-writes.ai.studio"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-[var(--muted)] hover:text-[var(--fg)] transition-colors"
            >
              <span>pushkaraj-writes.ai.studio</span>
              <ArrowUpRight className="w-3.5 h-3.5" />
            </a>
            <button
              type="button"
              onClick={toggleTheme}
              className="cursor-pointer text-[var(--muted)] hover:text-[var(--fg)] transition-colors"
            >
              {dark ? 'Light theme' : 'Dark theme'}
            </button>
            {/* Discreet Owner Studio Dot tucked in the footer corner (1-click to private /studio) */}
            <button
              type="button"
              onClick={() => navigate('/studio')}
              title="·"
              aria-label="Workspace"
              className="cursor-pointer w-6 h-6 inline-flex items-center justify-center rounded-full opacity-30 hover:opacity-90 text-[var(--muted)] hover:text-[var(--accent-text)] transition-opacity"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-current" />
            </button>
          </div>
        </div>
      </footer>

      {/* Mobile Bottom Navigation (<768px) — Shown ONLY after data is loaded (<=15% sticky height cap) */}
      {hasLoadedData && visibleTabs.length > 0 && (
        <nav
          aria-label="Mobile workspace navigation"
          className="md:hidden fixed bottom-0 left-0 right-0 z-30 border-t border-[var(--border)] bg-[var(--surface)]/95 backdrop-blur-md pb-safe"
        >
          <div
            className="grid h-[58px]"
            style={{ gridTemplateColumns: `repeat(${visibleTabs.length}, minmax(0, 1fr))` }}
          >
            {visibleTabs.map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => handleTabSwitch(tab.id)}
                  className={`cursor-pointer flex flex-col items-center justify-center gap-1 min-h-[44px] transition-colors ${
                    active ? 'text-[var(--accent-text)] font-semibold' : 'text-[var(--muted)]'
                  }`}
                >
                  <Icon className="w-[18px] h-[18px]" />
                  <span className="text-[10.5px] leading-none tracking-tight">
                    {tab.mobileLabel}
                  </span>
                </button>
              );
            })}
          </div>
        </nav>
      )}

      {/* Multi-File / Excel Sheet Picker / DDL Modal */}
      <LoadDataModal
        open={loadModalOpen}
        onClose={() => {
          setLoadModalOpen(false);
          setPendingExcel(null);
        }}
        ddlText={ddlText}
        dialect={dialect}
        loadingFile={loadingFile}
        initialAppendMode={loadModalAppendMode}
        hasExistingTables={hasLoadedData}
        pendingExcel={pendingExcel}
        onConfirmExcelSheets={(sheets, append) => void handleConfirmExcelSheets(sheets, append)}
        onCancelExcel={() => setPendingExcel(null)}
        onFilesSelected={(files, append) => void handleFilesSelected(files, append)}
        onApplyDdl={handleApplyDdl}
        onLoadDemo={() => void handleLoadSamplePack()}
      />

      {/* Settings Slide-Over Drawer (Dialect, Optional BYOK/Ollama, DDL Export) */}
      <SettingsDrawer
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        dialect={dialect}
        onDialectChange={setDialect}
        byok={byok}
        onByokChange={handleByokChange}
        ddlText={ddlText}
        onResetNicknames={handleResetNicknames}
      />
    </div>
  );
}
