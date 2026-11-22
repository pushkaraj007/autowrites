import { useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  Database,
  FileUp,
  Plus,
  Sparkles,
  X,
} from 'lucide-react';
import { INFORMATION_SCHEMA_SNIPPETS } from '../../engine/demoFundSchema.ts';
import type { AnalyzedSchema, SqlDialect } from '../../engine/types.ts';

interface SchemaInputPanelProps {
  schema: AnalyzedSchema;
  ddlText: string;
  dialect: SqlDialect;
  loadingFile: boolean;
  onLoadDemo: () => void;
  onApplyDdl: (raw: string) => void;
  onFileSelected: (file: File) => void;
  onAddTableNickname: (tableName: string, nickname: string) => void;
  onRemoveTableNickname: (tableName: string, nickname: string) => void;
  onAddColumnNickname: (tableName: string, colName: string, nickname: string) => void;
  onRemoveColumnNickname: (tableName: string, colName: string, nickname: string) => void;
  defaultDdlOpen?: boolean;
}

export function SchemaInputPanel({
  schema,
  ddlText,
  dialect,
  loadingFile,
  onLoadDemo,
  onApplyDdl,
  onFileSelected,
  onAddTableNickname,
  onRemoveTableNickname,
  onAddColumnNickname,
  onRemoveColumnNickname,
  defaultDdlOpen = false,
}: SchemaInputPanelProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [showDdlEditor, setShowDdlEditor] = useState(defaultDdlOpen);
  const [draftDdl, setDraftDdl] = useState(ddlText);
  const [showInfoSchema, setShowInfoSchema] = useState(false);
  const [copiedSnippet, setCopiedSnippet] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [expandedTable, setExpandedTable] = useState<string | null>(
    schema.tables[0]?.name || null,
  );
  const [editingNickTarget, setEditingNickTarget] = useState<string | null>(null);
  const [nickDraft, setNickDraft] = useState('');

  const handleCopyInfoSchema = async () => {
    try {
      await navigator.clipboard.writeText(INFORMATION_SCHEMA_SNIPPETS[dialect]);
      setCopiedSnippet(true);
      window.setTimeout(() => setCopiedSnippet(false), 1600);
    } catch {
      // Ignore clipboard error
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragActive(false);
    const file = e.dataTransfer.files?.[0];
    if (file) onFileSelected(file);
  };

  const handleNicknameSubmit = (e: React.FormEvent, tableName: string, colName?: string) => {
    e.preventDefault();
    const clean = nickDraft.trim();
    if (!clean) return;
    if (colName) {
      onAddColumnNickname(tableName, colName, clean);
    } else {
      onAddTableNickname(tableName, clean);
    }
    setNickDraft('');
    setEditingNickTarget(null);
  };

  return (
    <div className="space-y-4">
      {/* 3 Ways to Load Data */}
      <div className="border border-[var(--border)] bg-[var(--surface)] rounded-[4px] p-3.5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <span className="font-mono text-[10.5px] uppercase tracking-wider text-[var(--accent)] font-medium">
            DATA SOURCE · ZERO UPLOAD
          </span>
          <span className="font-mono text-[11px] text-[var(--muted)] tabular-nums">
            {schema.tables.length} tables · ~{schema.rawTokenEstimate} tok
          </span>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => {
              onLoadDemo();
              setShowDdlEditor(false);
            }}
            className="cursor-pointer h-8 px-2.5 border border-[var(--border-strong)] bg-[var(--bg)] font-mono text-[11px] text-[var(--fg)] hover:border-[var(--accent)] hover:text-[var(--accent)] rounded-[3px] inline-flex items-center justify-center gap-1.5"
          >
            <Sparkles className="w-3.5 h-3.5 text-[var(--accent)]" />
            <span>Legacy Fund Demo</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setDraftDdl(ddlText);
              setShowDdlEditor((v) => !v);
            }}
            className={`cursor-pointer h-8 px-2.5 border font-mono text-[11px] rounded-[3px] inline-flex items-center justify-center gap-1.5 ${
              showDdlEditor
                ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)] font-medium'
                : 'border-[var(--border)] bg-[var(--bg)] text-[var(--fg)] hover:border-[var(--border-strong)]'
            }`}
          >
            <Code2 className="w-3.5 h-3.5" />
            <span>Paste DDL / JSON</span>
          </button>
        </div>

        {/* Drag-and-Drop Local File Box (.duckdb / .sqlite / .csv / .sql) */}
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
          className={`cursor-pointer border border-dashed rounded-[3px] px-3 py-2.5 text-center transition-colors ${
            dragActive
              ? 'border-[var(--accent)] bg-[var(--accent)]/10'
              : 'border-[var(--border-strong)] bg-[var(--bg)]/60 hover:border-[var(--accent)]'
          }`}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept=".sql,.ddl,.json,.csv,.duckdb,.db,.sqlite,.sqlite3"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) onFileSelected(file);
              e.target.value = '';
            }}
          />
          <div className="flex items-center justify-center gap-2 font-mono text-[11px] text-[var(--fg)]">
            <FileUp className="w-3.5 h-3.5 text-[var(--accent)]" />
            <span>
              {loadingFile
                ? 'Loading locally into DuckDB-Wasm…'
                : 'Drop .duckdb, .sqlite, .csv, or .sql'}
            </span>
          </div>
          <p className="mt-0.5 font-sans text-[11px] text-[var(--muted)]">
            Parsed inside your browser WebAssembly worker — never uploaded.
          </p>
        </div>

        {/* Paste DDL / Catalog JSON Editor */}
        {showDdlEditor && (
          <div className="space-y-2 pt-1 border-t border-[var(--border)]">
            <textarea
              rows={9}
              value={draftDdl}
              onChange={(e) => setDraftDdl(e.target.value)}
              placeholder="Paste CREATE TABLE statements (PostgreSQL, MySQL, SQL Server, Oracle, SQLite, DuckDB) or INFORMATION_SCHEMA JSON…"
              className="w-full p-2.5 border border-[var(--border)] bg-[var(--bg)] font-mono text-[11.5px] leading-relaxed text-[var(--fg)] rounded-[3px] resize-y"
            />
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setShowInfoSchema((v) => !v)}
                className="cursor-pointer font-mono text-[11px] text-[var(--muted)] hover:text-[var(--accent)] underline underline-offset-4"
              >
                {showInfoSchema ? 'Hide' : 'Get'} INFORMATION_SCHEMA SQL
              </button>
              <button
                type="button"
                onClick={() => onApplyDdl(draftDdl)}
                className="cursor-pointer h-8 px-3 bg-[var(--accent)] text-[var(--accent-fg)] font-mono text-[11.5px] font-medium hover:opacity-90 rounded-[3px]"
              >
                Parse Schema
              </button>
            </div>
          </div>
        )}

        {/* Zero-Row INFORMATION_SCHEMA Export Snippet */}
        <div>
          {!showDdlEditor && (
            <button
              type="button"
              onClick={() => setShowInfoSchema((v) => !v)}
              className="cursor-pointer w-full flex items-center justify-between text-left font-mono text-[11px] text-[var(--muted)] hover:text-[var(--fg)]"
            >
              <span>Export {dialect} metadata JSON (zero row data)</span>
              {showInfoSchema ? (
                <ChevronDown className="w-3.5 h-3.5" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5" />
              )}
            </button>
          )}
          {showInfoSchema && (
            <div className="mt-2 border border-[var(--border)] bg-[var(--bg)] rounded-[3px] overflow-hidden">
              <div className="px-2.5 py-1.5 border-b border-[var(--border)] flex items-center justify-between font-mono text-[10.5px] text-[var(--muted)]">
                <span>{dialect} INFORMATION_SCHEMA query</span>
                <button
                  type="button"
                  onClick={() => void handleCopyInfoSchema()}
                  className="cursor-pointer inline-flex items-center gap-1 text-[var(--fg)] hover:text-[var(--accent)]"
                >
                  {copiedSnippet ? (
                    <Check className="w-3 h-3 text-emerald-500" />
                  ) : (
                    <Copy className="w-3 h-3" />
                  )}
                  <span>{copiedSnippet ? 'Copied' : 'Copy'}</span>
                </button>
              </div>
              <pre className="p-2.5 font-mono text-[10.5px] leading-relaxed text-[var(--fg)] overflow-x-auto max-h-40">
                {INFORMATION_SCHEMA_SNIPPETS[dialect]}
              </pre>
            </div>
          )}
        </div>
      </div>

      {/* Trap Detector Summary */}
      {schema.traps.length > 0 && (
        <div className="border border-rose-500/35 bg-rose-500/6 rounded-[4px] p-3.5 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 font-mono text-[10.5px] uppercase tracking-wider text-rose-400 font-semibold">
              <AlertTriangle className="w-3.5 h-3.5" />
              <span>TRAP DETECTED ({schema.traps.length})</span>
            </span>
          </div>
          <ul className="space-y-2">
            {schema.traps.map((trap) => (
              <li
                key={trap.id}
                className="border-t border-rose-500/20 pt-2 first:border-t-0 first:pt-0 space-y-0.5"
              >
                <div className="font-mono text-[11.5px] font-medium text-[var(--fg)]">
                  {trap.title}
                </div>
                <p className="font-sans text-[11.5px] leading-snug text-[var(--muted)]">
                  {trap.detail}
                </p>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Table Tree & Editable Business Nicknames */}
      <div className="border border-[var(--border)] bg-[var(--surface)] rounded-[4px] overflow-hidden">
        <div className="px-3.5 py-2.5 border-b border-[var(--border)] bg-[var(--bg)]/60 flex items-center justify-between">
          <span className="inline-flex items-center gap-1.5 font-mono text-[10.5px] uppercase tracking-wider text-[var(--muted)]">
            <Database className="w-3.5 h-3.5 text-[var(--accent)]" />
            <span>TABLES &amp; NICKNAMES</span>
          </span>
          <span className="font-mono text-[10.5px] text-[var(--muted)]">
            {schema.sourceName}
          </span>
        </div>

        <div className="divide-y divide-[var(--border)] max-h-[420px] overflow-y-auto sidebar-scroll">
          {schema.tables.map((t) => {
            const isOpen = expandedTable === t.name;
            return (
              <div key={t.name} className="bg-[var(--surface)]">
                <button
                  type="button"
                  onClick={() => setExpandedTable(isOpen ? null : t.name)}
                  className="cursor-pointer w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-[var(--bg)]/50"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    {isOpen ? (
                      <ChevronDown className="w-3.5 h-3.5 text-[var(--muted)] shrink-0" />
                    ) : (
                      <ChevronRight className="w-3.5 h-3.5 text-[var(--muted)] shrink-0" />
                    )}
                    <span className="font-mono text-[12.5px] font-medium text-[var(--fg)] truncate">
                      {t.name}
                    </span>
                  </div>
                  <span className="font-mono text-[10px] uppercase text-[var(--muted)] shrink-0">
                    {t.role} · {t.columns.length}c
                  </span>
                </button>

                {isOpen && (
                  <div className="px-3.5 pb-3 pt-1 space-y-2.5 border-t border-[var(--border)]/60 bg-[var(--bg)]/40">
                    {/* Table Nicknames */}
                    <div className="flex flex-wrap items-center gap-1">
                      {t.nicknames.map((nick) => (
                        <span
                          key={nick}
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 border border-[var(--border)] bg-[var(--surface)] font-mono text-[10.5px] text-[var(--fg)] rounded-[2px]"
                        >
                          {nick}
                          <button
                            type="button"
                            onClick={() => onRemoveTableNickname(t.name, nick)}
                            className="cursor-pointer text-[var(--muted)] hover:text-rose-400"
                          >
                            <X className="w-2.5 h-2.5" />
                          </button>
                        </span>
                      ))}
                      {editingNickTarget === `tbl:${t.name}` ? (
                        <form
                          onSubmit={(e) => handleNicknameSubmit(e, t.name)}
                          className="inline-flex items-center gap-1"
                        >
                          <input
                            type="text"
                            autoFocus
                            value={nickDraft}
                            onChange={(e) => setNickDraft(e.target.value)}
                            onBlur={() => setEditingNickTarget(null)}
                            placeholder="clients…"
                            className="h-5 w-24 px-1.5 border border-[var(--accent)] bg-[var(--surface)] font-mono text-[10.5px] text-[var(--fg)] rounded-[2px]"
                          />
                        </form>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setNickDraft('');
                            setEditingNickTarget(`tbl:${t.name}`);
                          }}
                          className="cursor-pointer inline-flex items-center gap-0.5 px-1.5 py-0.5 border border-dashed border-[var(--border-strong)] font-mono text-[10px] text-[var(--muted)] hover:text-[var(--accent)] rounded-[2px]"
                        >
                          <Plus className="w-2.5 h-2.5" />
                          <span>nickname</span>
                        </button>
                      )}
                    </div>

                    {/* Columns */}
                    <ul className="space-y-1.5">
                      {t.columns.map((c) => {
                        const key = `col:${t.name}.${c.name}`;
                        return (
                          <li key={c.name} className="space-y-1">
                            <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
                              <span className="text-[var(--fg)] truncate">
                                {c.name}{' '}
                                <span className="text-[var(--muted)] text-[10px]">
                                  {c.rawType}
                                </span>
                              </span>
                              <button
                                type="button"
                                onClick={() => {
                                  setNickDraft('');
                                  setEditingNickTarget(key);
                                }}
                                className="cursor-pointer text-[10px] text-[var(--muted)] hover:text-[var(--accent)] shrink-0"
                              >
                                +aka
                              </button>
                            </div>
                            {(c.nicknames.length > 0 || editingNickTarget === key) && (
                              <div className="flex flex-wrap items-center gap-1 pl-2">
                                {c.nicknames.map((cn) => (
                                  <span
                                    key={cn}
                                    className="inline-flex items-center gap-1 px-1 py-px border border-[var(--border)] bg-[var(--surface)] font-mono text-[9.5px] text-[var(--muted)] rounded-[2px]"
                                  >
                                    {cn}
                                    <button
                                      type="button"
                                      onClick={() => onRemoveColumnNickname(t.name, c.name, cn)}
                                      className="cursor-pointer hover:text-rose-400"
                                    >
                                      <X className="w-2.5 h-2.5" />
                                    </button>
                                  </span>
                                ))}
                                {editingNickTarget === key && (
                                  <form
                                    onSubmit={(e) => handleNicknameSubmit(e, t.name, c.name)}
                                    className="inline-flex"
                                  >
                                    <input
                                      type="text"
                                      autoFocus
                                      value={nickDraft}
                                      onChange={(e) => setNickDraft(e.target.value)}
                                      onBlur={() => setEditingNickTarget(null)}
                                      placeholder="alias…"
                                      className="h-5 w-24 px-1.5 border border-[var(--accent)] bg-[var(--surface)] font-mono text-[10px] text-[var(--fg)] rounded-[2px]"
                                    />
                                  </form>
                                )}
                              </div>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
