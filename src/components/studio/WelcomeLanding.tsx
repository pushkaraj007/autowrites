import { useRef, useState } from 'react';
import {
  ArrowRight,
  BarChart3,
  Code2,
  Database,
  FileSpreadsheet,
  FileUp,
  GitCompareArrows,
  Loader2,
  Merge,
  Table2,
  Trash2,
} from 'lucide-react';

export type StudioTab = 'welcome' | 'explore' | 'visuals' | 'diff' | 'mix' | 'query';

interface WelcomeLandingProps {
  hasLoadedData: boolean;
  loadedSourceName?: string;
  loadedTableCount?: number;
  canRunQueries: boolean;
  loadingFile: boolean;
  onFilesSelected: (files: File[]) => void;
  onApplyDdl: (rawDdl: string) => void;
  onLoadSamplePack: () => void;
  onNavigateTab: (tab: StudioTab) => void;
  onClearData: () => void;
}

const SAMPLE_SQL_DDL = `CREATE TABLE customers (
  cust_id VARCHAR(16) PRIMARY KEY,
  company_name VARCHAR(120),
  segment VARCHAR(32),
  region VARCHAR(32)
);

CREATE TABLE orders (
  order_id VARCHAR(16) PRIMARY KEY,
  customer_code VARCHAR(16) REFERENCES customers(cust_id),
  region VARCHAR(32),
  order_date DATE,
  gross_revenue DECIMAL(12, 2),
  discount_pct DECIMAL(5, 2)
);`;

export function WelcomeLanding({
  hasLoadedData,
  loadedSourceName,
  loadedTableCount = 0,
  canRunQueries,
  loadingFile,
  onFilesSelected,
  onApplyDdl,
  onLoadSamplePack,
  onNavigateTab,
  onClearData,
}: WelcomeLandingProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [inputMode, setInputMode] = useState<'files' | 'sql'>('files');
  const [dragActive, setDragActive] = useState(false);
  const [draftSql, setDraftSql] = useState('');

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragActive(false);
    const files = Array.from(e.dataTransfer.files || []);
    if (files.length > 0) onFilesSelected(files);
  };

  return (
    <div className="max-w-[1320px] mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-12 lg:py-16 space-y-12 sm:space-y-16">
      {/* Resume Active Workspace Strip (only visible if user clicks brand logo while data is loaded) */}
      {hasLoadedData && (
        <div className="border border-[var(--accent)]/35 bg-[var(--surface)] rounded-xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="min-w-0 space-y-0.5">
            <div className="text-[14.5px] font-semibold text-[var(--fg)] truncate">
              Active workspace: {loadedSourceName}
            </div>
            <div className="text-[12.5px] text-[var(--muted)] font-mono tabular-nums">
              {loadedTableCount} table{loadedTableCount === 1 ? '' : 's'} loaded locally in DuckDB-Wasm
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {canRunQueries && (
              <button
                type="button"
                onClick={() => onNavigateTab('explore')}
                className="cursor-pointer min-h-[44px] sm:min-h-[38px] px-4 rounded-lg bg-[var(--accent)] text-white text-[13px] font-medium hover:brightness-105 inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <Table2 className="w-4 h-4" />
                <span>Open Explore</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            )}
            {canRunQueries && loadedTableCount >= 2 && (
              <button
                type="button"
                onClick={() => onNavigateTab('diff')}
                className="cursor-pointer min-h-[44px] sm:min-h-[38px] px-3.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg)] text-[var(--fg)] text-[13px] font-medium hover:border-[var(--accent)] inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <GitCompareArrows className="w-4 h-4 text-[var(--accent-text)]" />
                <span>Diff</span>
              </button>
            )}
            {loadedTableCount >= 2 && (
              <button
                type="button"
                onClick={() => onNavigateTab('mix')}
                className="cursor-pointer min-h-[44px] sm:min-h-[38px] px-3.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg)] text-[var(--fg)] text-[13px] font-medium hover:border-[var(--accent)] inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <Merge className="w-4 h-4 text-[var(--accent-text)]" />
                <span>Mix &amp; Match</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClearData}
              className="cursor-pointer min-h-[44px] sm:min-h-[38px] px-3 rounded-lg text-[12.5px] text-[var(--muted)] hover:text-rose-600 dark:hover:text-rose-400 inline-flex items-center gap-1"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Clear</span>
            </button>
          </div>
        </div>
      )}

      {/* Split Precision Hero (12-col Desktop / Clean Stack Mobile) */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-stretch">
        {/* Left Editorial Value Narrative */}
        <div className="lg:col-span-5 flex flex-col justify-center space-y-6">
          <div className="space-y-4">
            <div className="text-[12.5px] font-medium text-[var(--accent-text)]">
              100% browser-local · Powered by DuckDB-Wasm · Zero uploads
            </div>
            <h1 className="text-[32px] sm:text-[40px] lg:text-[44px] font-bold leading-[1.1] tracking-[-0.03em] text-[var(--fg)] text-balance">
              Explore, diff, and blend spreadsheets &amp; databases in seconds.
            </h1>
            <p className="text-[15px] sm:text-[16px] leading-relaxed text-[var(--muted)]">
              Drop one file for instant column histograms, pivot tables, and cross-filtering
              visuals—or drop multiple files and databases to diff what changed and mix &amp; match
              them without Excel VLOOKUP.
            </p>
          </div>

          {/* Grounded Proof Specs */}
          <dl className="grid grid-cols-2 gap-x-6 gap-y-4 pt-5 border-t border-[var(--border)]">
            <div>
              <dt className="text-[12px] text-[var(--muted)]">Privacy guarantee</dt>
              <dd className="mt-0.5 text-[14px] font-semibold text-[var(--fg)] font-mono tabular-nums">
                0 bytes uploaded
              </dd>
            </div>
            <div>
              <dt className="text-[12px] text-[var(--muted)]">Calculation engine</dt>
              <dd className="mt-0.5 text-[14px] font-semibold text-[var(--fg)] font-mono">
                Exact SQL (WASM)
              </dd>
            </div>
            <div>
              <dt className="text-[12px] text-[var(--muted)]">Supported formats</dt>
              <dd className="mt-0.5 text-[13.5px] font-medium text-[var(--fg)]">
                CSV, Excel, Parquet, SQLite, DuckDB
              </dd>
            </div>
            <div>
              <dt className="text-[12px] text-[var(--muted)]">Export output</dt>
              <dd className="mt-0.5 text-[13.5px] font-medium text-[var(--fg)]">
                Clean CSV, Excel (.xlsx) &amp; SQL
              </dd>
            </div>
          </dl>
        </div>

        {/* Right Interactive Drop & Start Card */}
        <div className="lg:col-span-7 border border-[var(--border-strong)] bg-[var(--surface)] rounded-2xl overflow-hidden flex flex-col justify-between">
          {/* Mode Tabs */}
          <div className="px-4 sm:px-6 pt-3 border-b border-[var(--border)] flex items-center gap-6 overflow-x-auto no-scrollbar">
            <button
              type="button"
              onClick={() => setInputMode('files')}
              className={`cursor-pointer relative min-h-[44px] pb-2.5 text-[13.5px] font-semibold inline-flex items-center gap-2 whitespace-nowrap shrink-0 ${
                inputMode === 'files'
                  ? 'text-[var(--fg)]'
                  : 'text-[var(--muted)] hover:text-[var(--fg)]'
              }`}
            >
              <FileSpreadsheet className="w-4 h-4" />
              <span>Drop Files or Databases</span>
              {inputMode === 'files' && (
                <span className="absolute left-0 right-0 bottom-0 h-[2px] bg-[var(--accent)]" />
              )}
            </button>

            <button
              type="button"
              onClick={() => setInputMode('sql')}
              className={`cursor-pointer relative min-h-[44px] pb-2.5 text-[13.5px] font-semibold inline-flex items-center gap-2 whitespace-nowrap shrink-0 ${
                inputMode === 'sql'
                  ? 'text-[var(--fg)]'
                  : 'text-[var(--muted)] hover:text-[var(--fg)]'
              }`}
            >
              <Code2 className="w-4 h-4" />
              <span>Paste SQL Schema (DDL)</span>
              {inputMode === 'sql' && (
                <span className="absolute left-0 right-0 bottom-0 h-[2px] bg-[var(--accent)]" />
              )}
            </button>
          </div>

          <div className="p-4 sm:p-6 flex-1 flex flex-col justify-between gap-5">
            {inputMode === 'files' ? (
              <>
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept=".csv,.tsv,.xlsx,.xls,.parquet,.duckdb,.db,.sqlite,.sqlite3,.sql,.ddl,.json"
                  className="hidden"
                  onChange={(e) => {
                    const files = Array.from(e.target.files || []);
                    if (files.length > 0) onFilesSelected(files);
                    e.target.value = '';
                  }}
                />
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragActive(true);
                  }}
                  onDragLeave={() => setDragActive(false)}
                  onDrop={handleDrop}
                  onClick={() => !loadingFile && fileInputRef.current?.click()}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if ((e.key === 'Enter' || e.key === ' ') && !loadingFile) {
                      e.preventDefault();
                      fileInputRef.current?.click();
                    }
                  }}
                  className={`cursor-pointer flex-1 min-h-[210px] rounded-xl border-2 border-dashed px-5 py-8 flex flex-col items-center justify-center text-center transition-colors ${
                    dragActive
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                      : 'border-[var(--border-strong)] bg-[var(--bg)]/60 hover:border-[var(--accent)]'
                  }`}
                >
                  {loadingFile ? (
                    <div className="flex flex-col items-center gap-3 text-[var(--fg)]">
                      <Loader2 className="w-7 h-7 animate-spin text-[var(--accent)]" />
                      <div className="space-y-1">
                        <div className="text-[14.5px] font-semibold">
                          Initializing local DuckDB-Wasm engine…
                        </div>
                        <div className="text-[12.5px] text-[var(--muted)]">
                          Detecting headers, date formats, and column profiles locally
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-3.5 max-w-md">
                      <div className="mx-auto w-12 h-12 rounded-xl bg-[var(--accent-soft)] text-[var(--accent-text)] flex items-center justify-center">
                        <FileUp className="w-5 h-5" />
                      </div>
                      <div className="space-y-1">
                        <div className="text-[15.5px] font-semibold text-[var(--fg)]">
                          Drop one or multiple files here
                        </div>
                        <p className="text-[13px] text-[var(--muted)]">
                          Select multiple CSVs, multi-sheet Excel workbooks, Parquet, SQLite, or
                          DuckDB databases to compare or blend them together.
                        </p>
                      </div>
                      <div className="pt-1">
                        <span className="inline-flex items-center justify-center min-h-[44px] px-5 rounded-lg bg-[var(--accent)] text-white text-[13.5px] font-semibold hover:brightness-105">
                          Choose Files from Device
                        </span>
                      </div>
                    </div>
                  )}
                </div>
              </>
            ) : (
              <div className="space-y-3 flex-1 flex flex-col">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="welcome-ddl-input"
                    className="text-[13px] font-medium text-[var(--fg)]"
                  >
                    Paste <span className="font-mono">CREATE TABLE</span> SQL or catalog JSON
                  </label>
                  <button
                    type="button"
                    onClick={() => setDraftSql(SAMPLE_SQL_DDL)}
                    className="cursor-pointer min-h-[36px] text-[12.5px] font-medium text-[var(--accent-text)] hover:underline"
                  >
                    Insert example SQL
                  </button>
                </div>

                <textarea
                  id="welcome-ddl-input"
                  rows={7}
                  value={draftSql}
                  onChange={(e) => setDraftSql(e.target.value)}
                  placeholder="CREATE TABLE orders (order_id VARCHAR PRIMARY KEY, ...);"
                  spellCheck={false}
                  className="w-full flex-1 p-3.5 border border-[var(--border-strong)] bg-[var(--code-bg)] rounded-xl font-mono text-[12.5px] leading-relaxed text-[var(--fg)] placeholder:text-[var(--muted)] focus:border-[var(--accent)] focus:outline-none resize-y"
                />

                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={!draftSql.trim()}
                    onClick={() => onApplyDdl(draftSql)}
                    className="cursor-pointer w-full sm:w-auto min-h-[44px] px-5 rounded-lg bg-[var(--accent)] text-white text-[13.5px] font-semibold hover:brightness-105 disabled:opacity-45 inline-flex items-center justify-center gap-2"
                  >
                    <span>Map SQL Relationships</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </div>
              </div>
            )}

            {/* Explicit Opt-In Sample Loader */}
            <div className="pt-4 border-t border-[var(--border)] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-0.5">
                <div className="text-[13px] font-semibold text-[var(--fg)]">
                  Want to test every feature right away?
                </div>
                <div className="text-[12px] text-[var(--muted)]">
                  Opt-in 3-file pack: <span className="font-mono">Q1_ORDERS</span>,{' '}
                  <span className="font-mono">Q2_ORDERS</span> &amp;{' '}
                  <span className="font-mono">CUSTOMERS</span>
                </div>
              </div>

              <button
                type="button"
                disabled={loadingFile}
                onClick={onLoadSamplePack}
                className="cursor-pointer min-h-[44px] sm:min-h-[40px] px-4 rounded-lg border border-[var(--border-strong)] bg-[var(--bg)] text-[var(--fg)] text-[13px] font-semibold hover:border-[var(--accent)] hover:text-[var(--accent-text)] inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 disabled:opacity-50"
              >
                <Database className="w-4 h-4 text-[var(--accent-text)]" />
                <span>Load 3-File Sample</span>
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* Four Clean Capability Pillars — What Unlocks Once You Load Data */}
      <section className="space-y-5 pt-4 border-t border-[var(--border)]">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2">
          <div className="space-y-1">
            <h2 className="text-[20px] sm:text-[24px] font-bold tracking-[-0.02em] text-[var(--fg)]">
              Workspace layers unlock automatically based on what you drop
            </h2>
            <p className="text-[14px] text-[var(--muted)]">
              One file opens Explore, Pivot, Visuals &amp; SQL. Adding a second file unlocks Diff
              and Mix &amp; Match automatically.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="border border-[var(--border)] bg-[var(--surface)] rounded-xl p-5 space-y-2.5">
            <div className="w-9 h-9 rounded-lg bg-[var(--surface-alt)] text-[var(--accent-text)] flex items-center justify-center">
              <Table2 className="w-4 h-4" />
            </div>
            <h3 className="text-[15px] font-semibold text-[var(--fg)]">
              Explore, Histograms &amp; Pivot
            </h3>
            <p className="text-[13px] text-[var(--muted)] leading-relaxed">
              Instant column distributions, sortable spreadsheet grid, calculated formula columns,
              and Excel-style Pivot Tables with native <span className="font-mono">.xlsx</span>{' '}
              export.
            </p>
          </div>

          <div className="border border-[var(--border)] bg-[var(--surface)] rounded-xl p-5 space-y-2.5">
            <div className="w-9 h-9 rounded-lg bg-[var(--surface-alt)] text-[var(--accent-text)] flex items-center justify-center">
              <GitCompareArrows className="w-4 h-4" />
            </div>
            <h3 className="text-[15px] font-semibold text-[var(--fg)]">
              Git-Style Data Diff
            </h3>
            <p className="text-[13px] text-[var(--muted)] leading-relaxed">
              Compare two files or database tables to pinpoint every added, removed, and modified
              row with cell-level <span className="font-mono">old → new</span> deltas and variance
              charts.
            </p>
          </div>

          <div className="border border-[var(--border)] bg-[var(--surface)] rounded-xl p-5 space-y-2.5">
            <div className="w-9 h-9 rounded-lg bg-[var(--surface-alt)] text-[var(--accent-text)] flex items-center justify-center">
              <Merge className="w-4 h-4" />
            </div>
            <h3 className="text-[15px] font-semibold text-[var(--fg)]">
              Visual VLOOKUP &amp; XLOOKUP
            </h3>
            <p className="text-[13px] text-[var(--muted)] leading-relaxed">
              Exact, multi-key, range, and wildcard lookups with first/last match control, custom
              #N/A fallbacks, fan-out protection, and live table saving.
            </p>
          </div>

          <div className="border border-[var(--border)] bg-[var(--surface)] rounded-xl p-5 space-y-2.5">
            <div className="w-9 h-9 rounded-lg bg-[var(--surface-alt)] text-[var(--accent-text)] flex items-center justify-center">
              <BarChart3 className="w-4 h-4" />
            </div>
            <h3 className="text-[15px] font-semibold text-[var(--fg)]">
              Cross-Filter BI &amp; Visual SQL
            </h3>
            <p className="text-[13px] text-[var(--muted)] leading-relaxed">
              Click any bar or slice to filter the entire dashboard in milliseconds, or build
              100% accurate SQL step-by-step with live autocomplete values.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
