import { useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BarChart3,
  Code2,
  Database,
  FileUp,
  GitBranch,
  Loader2,
  Terminal,
  Trash2,
} from 'lucide-react';
type WorkspaceTab = 'overview' | 'schema' | 'data' | 'sql';

interface OverviewLandingProps {
  hasLoadedData: boolean;
  loadedSourceName?: string;
  loadedTableCount?: number;
  loadedTrapCount?: number;
  canBuildCharts: boolean;
  loadingFile: boolean;
  onFilesSelected: (files: File[]) => void;
  onApplyDdl: (rawDdl: string) => void;
  onLoadSample: (targetTab?: WorkspaceTab) => void;
  onNavigateTab: (tab: WorkspaceTab) => void;
  onClearData: () => void;
}

const SAMPLE_QUICK_DDL = `CREATE TABLE customers (
  customer_id INT PRIMARY KEY,
  customer_name VARCHAR(120),
  region VARCHAR(20),
  created_at VARCHAR(8)
);

CREATE TABLE orders (
  order_id INT PRIMARY KEY,
  customer_id INT REFERENCES customers(customer_id),
  region VARCHAR(20),
  order_amount DECIMAL(12,2),
  order_date VARCHAR(8)
);`;

export function OverviewLanding({
  hasLoadedData,
  loadedSourceName,
  loadedTableCount = 0,
  loadedTrapCount = 0,
  canBuildCharts,
  loadingFile,
  onFilesSelected,
  onApplyDdl,
  onLoadSample,
  onNavigateTab,
  onClearData,
}: OverviewLandingProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [inputMode, setInputMode] = useState<'file' | 'sql'>('file');
  const [dragActive, setDragActive] = useState(false);
  const [draftSql, setDraftSql] = useState('');

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragActive(false);
    const files = Array.from(e.dataTransfer.files || []);
    if (files.length > 0) {
      onFilesSelected(files);
    }
  };

  return (
    <div className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8 py-7 sm:py-12 lg:py-16 space-y-12 sm:space-y-16">
      {/* 1. Above-the-Fold Split Editorial Hero (Desktop) + Focused Single-Column Flow (Mobile) */}
      <section className="space-y-6">
        {/* Active Dataset Quick-Jump Banner (Shown only when user returns to Overview after adding data) */}
        {hasLoadedData && (
          <div className="border border-[var(--accent)]/45 bg-[var(--surface)] rounded-xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1 min-w-0">
              <div className="text-[14px] font-medium text-[var(--fg)] truncate">
                Active dataset: {loadedSourceName}
              </div>
              <p className="text-[12.5px] text-[var(--muted)] font-mono tabular-nums">
                {loadedTableCount} table{loadedTableCount === 1 ? '' : 's'}
                {loadedTrapCount > 0
                  ? ` · ${loadedTrapCount} schema trap${loadedTrapCount === 1 ? '' : 's'} detected`
                  : ' · Ready to inspect'}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => onNavigateTab('schema')}
                className="cursor-pointer min-h-[44px] sm:min-h-[40px] px-3.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg)] text-[var(--fg)] text-[13px] font-medium hover:border-[var(--accent)] inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <GitBranch className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                <span>Analyze</span>
              </button>

              {canBuildCharts && (
                <button
                  type="button"
                  onClick={() => onNavigateTab('data')}
                  className="cursor-pointer min-h-[44px] sm:min-h-[40px] px-4 rounded-lg bg-[var(--accent)] text-white text-[13px] font-medium hover:brightness-105 inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <BarChart3 className="w-3.5 h-3.5" />
                  <span>Charts</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              )}

              <button
                type="button"
                onClick={() => onNavigateTab('sql')}
                className="cursor-pointer min-h-[44px] sm:min-h-[40px] px-3.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg)] text-[var(--fg)] text-[13px] font-medium hover:border-[var(--accent)] inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <Terminal className="w-3.5 h-3.5 text-[var(--muted)]" />
                <span>Text-to-SQL</span>
              </button>

              <button
                type="button"
                onClick={onClearData}
                title="Clear loaded dataset"
                aria-label="Clear loaded dataset"
                className="cursor-pointer min-h-[44px] sm:min-h-[40px] px-3 rounded-lg text-[12.5px] text-[var(--muted)] hover:text-rose-600 dark:hover:text-rose-400 inline-flex items-center gap-1"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Clear</span>
              </button>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 items-start">
          {/* Left Editorial Column */}
          <div className="lg:col-span-5 space-y-5 lg:pt-2">
            <div className="space-y-3.5">
              <h1 className="font-serif text-[30px] sm:text-[38px] lg:text-[42px] font-medium leading-[1.12] tracking-[-0.02em] text-[var(--fg)] text-balance">
                Drop a file or SQL schema. Unlock visual analysis &amp; local SQL.
              </h1>
              <p className="font-sans text-[15px] sm:text-[16px] leading-relaxed text-[var(--muted)]">
                100% browser-local via DuckDB-Wasm. Nothing is preloaded or sent to any server—upload
                data when you are ready to reveal the schema map, multi-chart studio, and Text-to-SQL
                workbench.
              </p>
            </div>

            {/* Quiet Hairline Proof Points */}
            <dl className="pt-4 border-t border-[var(--border)] space-y-2.5 text-[13px]">
              <div className="flex items-start gap-2.5">
                <span className="mt-1.5 w-1.5 h-1.5 rounded-full bg-[var(--accent)] shrink-0" />
                <div className="text-[var(--muted)]">
                  <strong className="font-medium text-[var(--fg)]">Value-verified spreadsheets:</strong>{' '}
                  auto-skips banner titles, strips subtotal rows, and picks selected Excel sheets only.
                </div>
              </div>
              <div className="flex items-start gap-2.5">
                <span className="mt-1.5 w-1.5 h-1.5 rounded-full bg-[var(--accent)] shrink-0" />
                <div className="text-[var(--muted)]">
                  <strong className="font-medium text-[var(--fg)]">Multi-chart &amp; compare studio:</strong>{' '}
                  pin custom Bar, Line, Area, Donut, or Scatter visuals and compare documents side-by-side.
                </div>
              </div>
              <div className="flex items-start gap-2.5">
                <span className="mt-1.5 w-1.5 h-1.5 rounded-full bg-[var(--accent)] shrink-0" />
                <div className="text-[var(--muted)]">
                  <strong className="font-medium text-[var(--fg)]">Zero-LLM Text-to-SQL:</strong>{' '}
                  fuzzy table matching, join path resolution, and AST safety checks right in your browser.
                </div>
              </div>
            </dl>
          </div>

          {/* Right Interactive Start Card */}
          <div className="lg:col-span-7 border border-[var(--border-strong)] bg-[var(--surface)] rounded-xl overflow-hidden shadow-xs">
            {/* Clean Segmented Mode Tabs */}
            <div className="px-4 sm:px-5 pt-3 border-b border-[var(--border)] flex items-center gap-5 overflow-x-auto no-scrollbar">
              <button
                type="button"
                onClick={() => setInputMode('file')}
                className={`cursor-pointer relative min-h-[44px] pb-2.5 text-[13.5px] font-medium inline-flex items-center gap-2 whitespace-nowrap shrink-0 transition-colors ${
                  inputMode === 'file'
                    ? 'text-[var(--fg)]'
                    : 'text-[var(--muted)] hover:text-[var(--fg)]'
                }`}
              >
                <FileUp className="w-4 h-4" />
                <span>Upload Data (CSV / Excel / DB)</span>
                {inputMode === 'file' && (
                  <span className="absolute left-0 right-0 bottom-0 h-[2px] bg-[var(--accent)]" />
                )}
              </button>

              <button
                type="button"
                onClick={() => setInputMode('sql')}
                className={`cursor-pointer relative min-h-[44px] pb-2.5 text-[13.5px] font-medium inline-flex items-center gap-2 whitespace-nowrap shrink-0 transition-colors ${
                  inputMode === 'sql'
                    ? 'text-[var(--fg)]'
                    : 'text-[var(--muted)] hover:text-[var(--fg)]'
                }`}
              >
                <Code2 className="w-4 h-4" />
                <span>Paste SQL Schema (DDL only)</span>
                {inputMode === 'sql' && (
                  <span className="absolute left-0 right-0 bottom-0 h-[2px] bg-[var(--accent)]" />
                )}
              </button>
            </div>

            <div className="p-4 sm:p-6 space-y-4">
              {inputMode === 'file' ? (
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
                    className={`cursor-pointer rounded-xl border-2 border-dashed px-4 sm:px-6 py-8 sm:py-10 text-center transition-colors ${
                      dragActive
                        ? 'border-[var(--accent)] bg-[var(--accent)]/5'
                        : 'border-[var(--border-strong)] bg-[var(--bg)]/60 hover:border-[var(--accent)]'
                    }`}
                  >
                    {loadingFile ? (
                      <div className="flex flex-col items-center gap-2.5 text-[var(--fg)]">
                        <Loader2 className="w-6 h-6 animate-spin text-[var(--accent)]" />
                        <span className="text-[14px] font-medium">
                          Reading and analyzing locally in WebAssembly…
                        </span>
                      </div>
                    ) : (
                      <div className="space-y-3">
                        <div className="mx-auto w-11 h-11 rounded-full bg-[var(--surface)] border border-[var(--border)] flex items-center justify-center">
                          <FileUp className="w-5 h-5 text-[var(--accent-text)]" />
                        </div>
                        <div className="space-y-1">
                          <div className="text-[15px] font-medium text-[var(--fg)]">
                            Drop spreadsheets or database files here
                          </div>
                          <p className="text-[13px] text-[var(--muted)]">
                            Supports{' '}
                            <span className="font-mono text-[12px]">
                              .csv · .xlsx · .parquet · .duckdb · .sqlite · .sql
                            </span>
                          </p>
                        </div>
                        <div className="pt-1">
                          <span className="inline-flex items-center justify-center min-h-[44px] px-5 rounded-lg bg-[var(--accent)] text-white text-[13.5px] font-medium">
                            Select Files from Device
                          </span>
                        </div>
                      </div>
                    )}
                  </div>
                </>
              ) : (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label
                      htmlFor="start-sql-ddl"
                      className="text-[13px] font-medium text-[var(--fg)]"
                    >
                      Paste <span className="font-mono">CREATE TABLE</span> SQL or{' '}
                      <span className="font-mono">INFORMATION_SCHEMA</span> JSON
                    </label>
                    <button
                      type="button"
                      onClick={() => setDraftSql(SAMPLE_QUICK_DDL)}
                      className="cursor-pointer min-h-[36px] text-[12px] text-[var(--muted)] hover:text-[var(--fg)] underline underline-offset-4"
                    >
                      Insert small example DDL
                    </button>
                  </div>

                  <p className="text-[12.5px] text-[var(--muted)] leading-relaxed">
                    <strong className="font-medium text-[var(--fg)]">Structure-only mode:</strong>{' '}
                    analyzes relationships, traps, and AI SQL prompts; charts unlock once tabular
                    rows are uploaded.
                  </p>

                  <textarea
                    id="start-sql-ddl"
                    rows={6}
                    value={draftSql}
                    onChange={(e) => setDraftSql(e.target.value)}
                    placeholder="CREATE TABLE orders (order_id INT PRIMARY KEY, ...);"
                    spellCheck={false}
                    className="w-full p-3.5 border border-[var(--border-strong)] bg-[var(--code-bg)] rounded-lg font-mono text-[12.5px] leading-relaxed text-[var(--fg)] placeholder:text-[var(--muted)] focus:border-[var(--accent)] focus:outline-none resize-y"
                  />

                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={!draftSql.trim()}
                      onClick={() => onApplyDdl(draftSql)}
                      className="cursor-pointer w-full sm:w-auto min-h-[44px] px-5 rounded-lg bg-[var(--accent)] text-white text-[13.5px] font-medium hover:brightness-105 disabled:opacity-45 inline-flex items-center justify-center gap-2"
                    >
                      <span>Analyze SQL Structure</span>
                      <ArrowRight className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              )}

              {/* Explicit Opt-In Sample Loader (Never Preloaded Automatically) */}
              <div className="pt-3 border-t border-[var(--border)] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="text-[12.5px] text-[var(--muted)]">
                  Want to test first? Load the 7-table financial sample on demand:
                </div>
                <div className="grid grid-cols-2 sm:flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={loadingFile}
                    onClick={() => onLoadSample('schema')}
                    className="cursor-pointer min-h-[42px] px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg)] text-[var(--fg)] text-[12.5px] font-medium hover:border-[var(--accent)] inline-flex items-center justify-center gap-1.5 whitespace-nowrap disabled:opacity-50"
                  >
                    <Database className="w-3.5 h-3.5 text-[var(--muted)]" />
                    <span>Sample Map</span>
                  </button>
                  <button
                    type="button"
                    disabled={loadingFile}
                    onClick={() => onLoadSample('data')}
                    className="cursor-pointer min-h-[42px] px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg)] text-[var(--fg)] text-[12.5px] font-medium hover:border-[var(--accent)] inline-flex items-center justify-center gap-1.5 whitespace-nowrap disabled:opacity-50"
                  >
                    <BarChart3 className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                    <span>Sample Charts</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 2. Clear 3-Step User Story: What Unlocks Once You Add Data */}
      <section className="space-y-5">
        <div className="space-y-1">
          <h2 className="font-serif text-[22px] sm:text-[26px] font-medium text-[var(--fg)]">
            Three workspace layers unlock when you load data
          </h2>
          <p className="text-[14px] text-[var(--muted)]">
            No cluttered empty tabs up front—start with your file, then inspect traps, build multi-chart comparisons, or query locally in plain English.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="border border-[var(--border)] bg-[var(--surface)] rounded-xl p-5 space-y-2">
            <div className="flex items-center gap-2 text-[12px] font-mono text-[var(--accent-text)] font-medium">
              <GitBranch className="w-3.5 h-3.5" />
              <span>Layer 1 · Analyze</span>
            </div>
            <h3 className="font-sans text-[15.5px] font-semibold text-[var(--fg)] leading-snug">
              Visual Map &amp; Trap Report
            </h3>
            <p className="text-[13.5px] text-[var(--muted)] leading-relaxed">
              Inspect verified foreign keys, shadow history tables (
              <span className="font-mono text-[12px]">*_HIST</span>), text-stored dates, and
              fan-out join traps with tap-to-inspect SQL fixes.
            </p>
          </div>

          <div className="border border-[var(--border)] bg-[var(--surface)] rounded-xl p-5 space-y-2">
            <div className="flex items-center gap-2 text-[12px] font-mono text-[var(--accent-text)] font-medium">
              <BarChart3 className="w-3.5 h-3.5" />
              <span>Layer 2 · Charts</span>
            </div>
            <h3 className="font-sans text-[15.5px] font-semibold text-[var(--fg)] leading-snug">
              Multi-Chart &amp; Compare Studio
            </h3>
            <p className="text-[13.5px] text-[var(--muted)] leading-relaxed">
              Add unlimited custom Bar, Line, Area, Donut, and Scatter charts across any X/Y axes,
              append extra files, and compare tables side-by-side.
            </p>
          </div>

          <div className="border border-[var(--border)] bg-[var(--surface)] rounded-xl p-5 space-y-2">
            <div className="flex items-center gap-2 text-[12px] font-mono text-[var(--accent-text)] font-medium">
              <Terminal className="w-3.5 h-3.5" />
              <span>Layer 3 · Text-to-SQL</span>
            </div>
            <h3 className="font-sans text-[15.5px] font-semibold text-[var(--fg)] leading-snug">
              Zero-LLM Browser SQL Compiler
            </h3>
            <p className="text-[13.5px] text-[var(--muted)] leading-relaxed">
              Pin tables or let fuzzy matching auto-pick them, translate plain English to formatted
              AST-checked SQL locally, and export CSVs.
            </p>
          </div>
        </div>
      </section>

      {/* 3. Plain-English Explainer: What Are Schema Traps? */}
      <section className="border-t border-[var(--border)] pt-9 space-y-5">
        <div className="max-w-2xl space-y-1.5">
          <h2 className="font-serif text-[21px] sm:text-[24px] font-medium text-[var(--fg)]">
            Why catch schema traps before charting?
          </h2>
          <p className="text-[14px] text-[var(--muted)] leading-relaxed">
            Three silent structural bugs distort financial totals without ever raising a SQL error:
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2 text-[14px] font-medium text-[var(--fg)]">
              <AlertTriangle className="w-4 h-4 text-rose-500 shrink-0" />
              <span>Fan-Out Join Traps</span>
            </div>
            <p className="text-[13.5px] text-[var(--muted)] leading-relaxed">
              Joining two tables on a non-unique column like{' '}
              <span className="font-mono text-[12px] text-[var(--fg)]">REGION</span> multiplies rows
              many-to-many and silently inflates <span className="font-mono text-[12px]">SUM()</span>{' '}
              totals by 3×–10×.
            </p>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center gap-2 text-[14px] font-medium text-[var(--fg)]">
              <AlertTriangle className="w-4 h-4 text-rose-500 shrink-0" />
              <span>Shadow History Tables</span>
            </div>
            <p className="text-[13.5px] text-[var(--muted)] leading-relaxed">
              Audit snapshots (<span className="font-mono text-[12px] text-[var(--fg)]">INV_HIST</span>)
              sitting beside active master tables (
              <span className="font-mono text-[12px] text-[var(--fg)]">INV_MST</span>) double-count
              any record that changed over time.
            </p>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center gap-2 text-[14px] font-medium text-[var(--fg)]">
              <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0" />
              <span>Text-Stored Dates</span>
            </div>
            <p className="text-[13.5px] text-[var(--muted)] leading-relaxed">
              Dates stored as <span className="font-mono text-[12px] text-[var(--fg)]">VARCHAR(8)</span>{' '}
              strings like <span className="font-mono text-[12px]">'20250301'</span> break monthly
              charts and date math unless sliced or cast explicitly.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
