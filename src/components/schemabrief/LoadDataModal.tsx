import { useEffect, useRef, useState } from 'react';
import {
  Check,
  Code2,
  Copy,
  Database,
  FileSpreadsheet,
  FileUp,
  Loader2,
  X,
} from 'lucide-react';
import { INFORMATION_SCHEMA_SNIPPETS } from '../../engine/demoFundSchema.ts';
import type { ExcelWorkbookInspect, SqlDialect } from '../../engine/types.ts';

type LoadTab = 'files' | 'ddl' | 'sample';

interface LoadDataModalProps {
  open: boolean;
  onClose: () => void;
  ddlText: string;
  dialect: SqlDialect;
  loadingFile: boolean;
  initialAppendMode?: boolean;
  hasExistingTables?: boolean;
  pendingExcel: ExcelWorkbookInspect | null;
  onConfirmExcelSheets: (sheets: string[], append: boolean) => void;
  onCancelExcel: () => void;
  onFilesSelected: (files: File[], append: boolean) => void;
  onApplyDdl: (raw: string) => void;
  onLoadDemo: () => void;
}

export function LoadDataModal({
  open,
  onClose,
  ddlText,
  dialect,
  loadingFile,
  initialAppendMode = false,
  hasExistingTables = false,
  pendingExcel,
  onConfirmExcelSheets,
  onCancelExcel,
  onFilesSelected,
  onApplyDdl,
  onLoadDemo,
}: LoadDataModalProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [tab, setTab] = useState<LoadTab>('files');
  const [appendMode, setAppendMode] = useState(initialAppendMode);
  const [dragActive, setDragActive] = useState(false);
  const [draftDdl, setDraftDdl] = useState(ddlText);
  const [showInfoSchema, setShowInfoSchema] = useState(false);
  const [copiedSnippet, setCopiedSnippet] = useState(false);
  const [selectedSheets, setSelectedSheets] = useState<string[]>([]);

  // Sync appendMode whenever modal opens
  useEffect(() => {
    if (open) {
      setAppendMode(initialAppendMode);
      if (pendingExcel) setTab('files');
    }
  }, [open, initialAppendMode, pendingExcel]);

  // Initialize selectedSheets strictly when a new Excel workbook arrives (never reset mid-import!)
  const excelKey = pendingExcel
    ? `${pendingExcel.file.name}::${pendingExcel.file.size}::${pendingExcel.sheetNames.join('|')}`
    : '';
  useEffect(() => {
    if (pendingExcel) {
      setSelectedSheets([...pendingExcel.sheetNames]);
    } else {
      setSelectedSheets([]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [excelKey]);

  const sheetList = pendingExcel?.sheetNames || [];

  if (!open) return null;

  const toggleSheet = (name: string) => {
    if (loadingFile) return;
    setSelectedSheets((prev) =>
      prev.includes(name) ? prev.filter((s) => s !== name) : [...prev, name],
    );
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragActive(false);
    const files = Array.from(e.dataTransfer.files || []);
    if (files.length > 0) {
      onFilesSelected(files, appendMode);
    }
  };

  const handleCopyInfoSchema = async () => {
    try {
      await navigator.clipboard.writeText(INFORMATION_SCHEMA_SNIPPETS[dialect]);
      setCopiedSnippet(true);
      window.setTimeout(() => setCopiedSnippet(false), 1600);
    } catch {
      // Ignore clipboard failure
    }
  };

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/55 p-3 sm:p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Load data or SQL schema"
    >
      <div
        className="w-full max-w-2xl border border-[var(--border-strong)] bg-[var(--surface)] rounded-lg overflow-hidden shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-[var(--border)] flex items-center justify-between gap-4">
          <div>
            <h2 className="font-serif text-[20px] font-medium text-[var(--fg)] leading-tight">
              Load local data or SQL schema
            </h2>
            <p className="mt-0.5 text-[12.5px] text-[var(--muted)]">
              Everything is parsed inside your browser WebAssembly worker — zero files leave your machine.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="cursor-pointer h-8 w-8 inline-flex items-center justify-center rounded-md text-[var(--muted)] hover:text-[var(--fg)] hover:bg-[var(--surface-alt)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Clean Underline Tabs */}
        <div className="px-5 border-b border-[var(--border)] flex items-center gap-6">
          {(
            [
              { id: 'files', label: 'Upload files', icon: FileUp },
              { id: 'ddl', label: 'Paste SQL / DDL', icon: Code2 },
              { id: 'sample', label: 'Sample dataset', icon: Database },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setTab(item.id);
                  if (item.id === 'ddl') setDraftDdl(ddlText);
                }}
                className={`cursor-pointer relative py-3 inline-flex items-center gap-1.5 text-[13px] transition-colors ${
                  active
                    ? 'text-[var(--fg)] font-medium'
                    : 'text-[var(--muted)] hover:text-[var(--fg)]'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{item.label}</span>
                {active && (
                  <span className="absolute left-0 right-0 bottom-0 h-[2px] bg-[var(--accent)]" />
                )}
              </button>
            );
          })}
        </div>

        {/* Content */}
        <div className="p-5 space-y-4 max-h-[75vh] overflow-y-auto">
          {tab === 'files' && (
            <>
              {/* Excel Multi-Sheet Picker */}
              {pendingExcel ? (
                <div className="space-y-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-2.5 min-w-0">
                      <FileSpreadsheet className="w-5 h-5 text-[var(--accent-text)] shrink-0 mt-0.5" />
                      <div className="min-w-0">
                        <div className="text-[14px] font-medium text-[var(--fg)] truncate">
                          Choose sheets from {pendingExcel.file.name}
                        </div>
                        <p className="text-[12.5px] text-[var(--muted)]">
                          Only checked sheets will be imported. Cross-sheet joins are detected automatically.
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0 text-[12px]">
                      <button
                        type="button"
                        disabled={loadingFile}
                        onClick={() => setSelectedSheets([...sheetList])}
                        className="cursor-pointer text-[var(--accent-text)] hover:underline disabled:opacity-40"
                      >
                        Select all
                      </button>
                      <span className="text-[var(--border-strong)]">·</span>
                      <button
                        type="button"
                        disabled={loadingFile}
                        onClick={() => setSelectedSheets([])}
                        className="cursor-pointer text-[var(--muted)] hover:text-[var(--fg)] hover:underline disabled:opacity-40"
                      >
                        Clear
                      </button>
                    </div>
                  </div>

                  {hasExistingTables && (
                    <div className="flex items-center justify-between gap-3 text-[12.5px]">
                      <span className="text-[var(--muted)]">Import behavior</span>
                      <div className="inline-flex border border-[var(--border)] rounded-md p-0.5 bg-[var(--bg)]">
                        <button
                          type="button"
                          disabled={loadingFile}
                          onClick={() => setAppendMode(false)}
                          className={`cursor-pointer px-2.5 py-1 rounded-[4px] text-[12px] transition-colors ${
                            !appendMode
                              ? 'bg-[var(--surface)] text-[var(--fg)] font-medium'
                              : 'text-[var(--muted)] hover:text-[var(--fg)]'
                          }`}
                        >
                          Replace workspace
                        </button>
                        <button
                          type="button"
                          disabled={loadingFile}
                          onClick={() => setAppendMode(true)}
                          className={`cursor-pointer px-2.5 py-1 rounded-[4px] text-[12px] transition-colors ${
                            appendMode
                              ? 'bg-[var(--surface)] text-[var(--fg)] font-medium'
                              : 'text-[var(--muted)] hover:text-[var(--fg)]'
                          }`}
                        >
                          Add alongside existing
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="border border-[var(--border)] rounded-md divide-y divide-[var(--border)] max-h-56 overflow-y-auto">
                    {sheetList.map((sheet) => {
                      const checked = selectedSheets.includes(sheet);
                      return (
                        <label
                          key={sheet}
                          className={`px-3.5 py-2.5 flex items-center justify-between gap-3 text-[13px] transition-colors ${
                            loadingFile
                              ? 'opacity-65 cursor-wait'
                              : 'cursor-pointer hover:bg-[var(--surface-alt)]/50'
                          }`}
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={loadingFile}
                              onChange={() => toggleSheet(sheet)}
                              className="accent-[var(--accent)] h-4 w-4 shrink-0"
                            />
                            <span className="font-mono text-[12.5px] text-[var(--fg)] truncate">
                              {sheet}
                            </span>
                          </div>
                          <span className="text-[11px] font-mono text-[var(--muted)] shrink-0">
                            {checked ? 'Selected' : 'Skipped'}
                          </span>
                        </label>
                      );
                    })}
                  </div>

                  <div className="flex items-center justify-between gap-3">
                    <span className="text-[12px] font-mono text-[var(--muted)] tabular-nums">
                      {selectedSheets.length} of {sheetList.length} sheet
                      {sheetList.length === 1 ? '' : 's'} selected
                    </span>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={loadingFile}
                        onClick={() => {
                          setSelectedSheets([]);
                          onCancelExcel();
                        }}
                        className="cursor-pointer h-9 px-3.5 rounded-md border border-[var(--border)] text-[13px] text-[var(--muted)] hover:text-[var(--fg)] disabled:opacity-45"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={loadingFile || selectedSheets.length === 0}
                        onClick={() => onConfirmExcelSheets([...selectedSheets], appendMode)}
                        className="cursor-pointer h-9 px-4 rounded-md bg-[var(--accent)] text-white text-[13px] font-medium hover:brightness-105 disabled:opacity-45 inline-flex items-center gap-2"
                      >
                        {loadingFile && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                        <span>
                          {loadingFile
                            ? `Importing ${selectedSheets.length} sheet${selectedSheets.length === 1 ? '' : 's'}…`
                            : selectedSheets.length === 0
                              ? 'Select at least 1 sheet'
                              : `Load ${selectedSheets.length} sheet${selectedSheets.length === 1 ? '' : 's'}`}
                        </span>
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                <>
                  {/* Mode toggle: Replace vs Add alongside */}
                  <div className="flex items-center justify-between gap-3 text-[12.5px]">
                    <span className="text-[var(--muted)]">Import behavior</span>
                    <div className="inline-flex border border-[var(--border)] rounded-md p-0.5 bg-[var(--bg)]">
                      <button
                        type="button"
                        onClick={() => setAppendMode(false)}
                        className={`cursor-pointer px-2.5 py-1 rounded-[4px] text-[12px] transition-colors ${
                          !appendMode
                            ? 'bg-[var(--surface)] text-[var(--fg)] font-medium'
                            : 'text-[var(--muted)] hover:text-[var(--fg)]'
                        }`}
                      >
                        Replace workspace
                      </button>
                      <button
                        type="button"
                        onClick={() => setAppendMode(true)}
                        className={`cursor-pointer px-2.5 py-1 rounded-[4px] text-[12px] transition-colors ${
                          appendMode
                            ? 'bg-[var(--surface)] text-[var(--fg)] font-medium'
                            : 'text-[var(--muted)] hover:text-[var(--fg)]'
                        }`}
                      >
                        Add alongside tables
                      </button>
                    </div>
                  </div>

                  {/* Dropzone */}
                  <div
                    onDragOver={(e) => {
                      e.preventDefault();
                      setDragActive(true);
                    }}
                    onDragLeave={() => setDragActive(false)}
                    onDrop={handleDrop}
                    onClick={() => fileInputRef.current?.click()}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') fileInputRef.current?.click();
                    }}
                    className={`cursor-pointer border border-dashed rounded-lg px-6 py-10 text-center transition-colors ${
                      dragActive
                        ? 'border-[var(--accent)] bg-[var(--accent)]/6'
                        : 'border-[var(--border-strong)] bg-[var(--bg)] hover:border-[var(--accent)]'
                    }`}
                  >
                    <input
                      ref={fileInputRef}
                      type="file"
                      multiple
                      accept=".csv,.tsv,.xlsx,.xls,.parquet,.duckdb,.db,.sqlite,.sqlite3,.sql,.ddl,.json"
                      className="hidden"
                      onChange={(e) => {
                        const files = Array.from(e.target.files || []);
                        if (files.length > 0) onFilesSelected(files, appendMode);
                        e.target.value = '';
                      }}
                    />

                    <div className="inline-flex h-10 w-10 items-center justify-center rounded-md border border-[var(--border)] bg-[var(--surface)] text-[var(--accent-text)] mb-3">
                      {loadingFile ? (
                        <Loader2 className="w-5 h-5 animate-spin" />
                      ) : (
                        <FileUp className="w-5 h-5" />
                      )}
                    </div>

                    <div className="text-[14px] font-medium text-[var(--fg)]">
                      {loadingFile
                        ? 'Loading files locally into DuckDB-Wasm…'
                        : 'Drop files here or click to browse'}
                    </div>
                    <p className="mt-1.5 text-[12.5px] text-[var(--muted)] font-mono">
                      .csv · .tsv · .xlsx · .parquet · .duckdb · .sqlite · .sql · .json
                    </p>
                    <p className="mt-2 text-[12px] text-[var(--muted)]">
                      Drop multiple files at once to detect cross-table joins automatically.
                    </p>
                  </div>
                </>
              )}
            </>
          )}

          {tab === 'ddl' && (
            <div className="space-y-3">
              <textarea
                rows={10}
                value={draftDdl}
                onChange={(e) => setDraftDdl(e.target.value)}
                placeholder="Paste CREATE TABLE statements (PostgreSQL, MySQL, SQL Server, Oracle, Snowflake, DuckDB) or INFORMATION_SCHEMA JSON…"
                className="w-full p-3 border border-[var(--border)] bg-[var(--code-bg)] rounded-md font-mono text-[12px] leading-relaxed text-[var(--fg)] focus:border-[var(--accent)] focus:outline-none resize-y"
              />

              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setShowInfoSchema((v) => !v)}
                  className="cursor-pointer text-[12.5px] text-[var(--muted)] hover:text-[var(--fg)] underline underline-offset-4"
                >
                  {showInfoSchema ? 'Hide' : 'Copy'} {dialect} metadata-only export query
                </button>

                <button
                  type="button"
                  onClick={() => {
                    onApplyDdl(draftDdl);
                    onClose();
                  }}
                  className="cursor-pointer h-9 px-4 rounded-md bg-[var(--accent)] text-white text-[13px] font-medium hover:brightness-105"
                >
                  Parse schema
                </button>
              </div>

              {showInfoSchema && (
                <div className="border border-[var(--border)] bg-[var(--bg)] rounded-md overflow-hidden">
                  <div className="px-3 py-2 border-b border-[var(--border)] flex items-center justify-between text-[12px] text-[var(--muted)]">
                    <span>{dialect} INFORMATION_SCHEMA query (zero row data)</span>
                    <button
                      type="button"
                      onClick={() => void handleCopyInfoSchema()}
                      className="cursor-pointer inline-flex items-center gap-1 text-[var(--fg)] hover:text-[var(--accent-text)]"
                    >
                      {copiedSnippet ? (
                        <Check className="w-3.5 h-3.5 text-emerald-500" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      <span>{copiedSnippet ? 'Copied' : 'Copy'}</span>
                    </button>
                  </div>
                  <pre className="p-3 font-mono text-[11px] leading-relaxed text-[var(--fg)] overflow-x-auto max-h-44">
                    {INFORMATION_SCHEMA_SNIPPETS[dialect]}
                  </pre>
                </div>
              )}
            </div>
          )}

          {tab === 'sample' && (
            <div className="space-y-4">
              <div className="p-4 border border-[var(--border)] bg-[var(--bg)] rounded-lg space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[14px] font-semibold text-[var(--fg)]">
                    3-File Multi-Database Commerce Pack
                  </span>
                  <span className="font-mono text-[11.5px] text-[var(--muted)]">
                    3 tables · Q1 vs Q2 + CRM
                  </span>
                </div>
                <p className="text-[13px] text-[var(--muted)] leading-relaxed">
                  Loads <code className="font-mono text-[12px]">Q1_ORDERS</code>,{' '}
                  <code className="font-mono text-[12px]">Q2_ORDERS</code> (with added/removed rows,
                  modified revenue &amp; status cells, and a new{' '}
                  <code className="font-mono text-[12px]">promo_code</code> column for instant Diff),
                  and <code className="font-mono text-[12px]">CUSTOMERS</code> (with cross-name{' '}
                  <code className="font-mono text-[12px]">cust_id</code> ↔{' '}
                  <code className="font-mono text-[12px]">customer_code</code> VLOOKUP matching and
                  orphan rows).
                </p>
              </div>

              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => {
                    onLoadDemo();
                    onClose();
                  }}
                  className="cursor-pointer h-10 px-4 rounded-lg bg-[var(--accent)] text-white text-[13px] font-medium hover:brightness-105"
                >
                  Load 3-file sample pack
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
