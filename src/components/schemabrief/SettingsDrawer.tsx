import { Check, Copy, Download, RotateCcw, X } from 'lucide-react';
import { useState } from 'react';
import type { ByokConfig, ByokProvider, SqlDialect } from '../../engine/types.ts';

const DIALECTS: SqlDialect[] = [
  'PostgreSQL',
  'MySQL',
  'SQL Server',
  'Oracle',
  'DuckDB',
  'Snowflake',
];

const PROVIDER_DEFAULTS: Record<
  ByokProvider,
  { label: string; model: string; placeholder: string }
> = {
  ollama: {
    label: 'Local Ollama',
    model: 'qwen2.5-coder:7b',
    placeholder: 'No key required (local)',
  },
  openai: {
    label: 'OpenAI',
    model: 'gpt-4o-mini',
    placeholder: 'sk-…',
  },
  gemini: {
    label: 'Google Gemini',
    model: 'gemini-2.5-flash',
    placeholder: 'AIza…',
  },
  anthropic: {
    label: 'Anthropic Claude',
    model: 'claude-3-5-sonnet-latest',
    placeholder: 'sk-ant-…',
  },
};

interface SettingsDrawerProps {
  open: boolean;
  onClose: () => void;
  dialect: SqlDialect;
  onDialectChange: (d: SqlDialect) => void;
  byok: ByokConfig;
  onByokChange: (patch: Partial<ByokConfig>) => void;
  ddlText: string;
  onResetNicknames: () => void;
}

export function SettingsDrawer({
  open,
  onClose,
  dialect,
  onDialectChange,
  byok,
  onByokChange,
  ddlText,
  onResetNicknames,
}: SettingsDrawerProps) {
  const [copiedDdl, setCopiedDdl] = useState(false);

  if (!open) return null;

  const handleCopyDdl = async () => {
    try {
      await navigator.clipboard.writeText(ddlText);
      setCopiedDdl(true);
      window.setTimeout(() => setCopiedDdl(false), 1500);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleDownloadDdl = () => {
    const blob = new Blob([ddlText], { type: 'text/sql;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'schemabrief_schema.sql';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div
      className="fixed inset-0 z-[100] flex justify-end bg-black/50"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Workspace settings"
    >
      <aside
        className="w-full max-w-md h-full bg-[var(--surface)] border-l border-[var(--border-strong)] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="h-14 px-5 border-b border-[var(--border)] flex items-center justify-between">
          <h2 className="text-[16px] font-semibold text-[var(--fg)]">
            Workspace settings
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className="cursor-pointer h-8 w-8 inline-flex items-center justify-center rounded-md text-[var(--muted)] hover:text-[var(--fg)] hover:bg-[var(--surface-alt)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-6">
          {/* SQL Dialect */}
          <section className="space-y-2">
            <label
              htmlFor="settings-dialect"
              className="block text-[13px] font-medium text-[var(--fg)]"
            >
              Target SQL dialect
            </label>
            <p className="text-[12px] text-[var(--muted)]">
              Controls syntax rules in compiled briefs, starter SQL, and AST validation.
            </p>
            <select
              id="settings-dialect"
              value={dialect}
              onChange={(e) => onDialectChange(e.target.value as SqlDialect)}
              className="w-full h-9 px-3 border border-[var(--border-strong)] bg-[var(--bg)] rounded-md font-mono text-[12.5px] text-[var(--fg)]"
            >
              {DIALECTS.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </section>

          <hr className="border-[var(--border)]" />

          {/* Optional BYOK / Local Ollama */}
          <section className="space-y-3">
            <div>
              <h3 className="text-[13px] font-medium text-[var(--fg)]">
                Optional BYOK / Local Ollama
              </h3>
              <p className="mt-0.5 text-[12px] text-[var(--muted)] leading-relaxed">
                SchemaBrief works 100% deterministically with no API key. Add a local Ollama endpoint
                or your own API key if you want direct LLM generation for complex queries. Keys stay
                exclusively in your browser&apos;s <code className="font-mono text-[11px]">localStorage</code>.
              </p>
            </div>

            <div className="space-y-2.5">
              <div>
                <label className="block text-[12px] text-[var(--muted)] mb-1">Provider</label>
                <select
                  value={byok.provider}
                  onChange={(e) => {
                    const p = e.target.value as ByokProvider;
                    onByokChange({ provider: p, model: PROVIDER_DEFAULTS[p].model });
                  }}
                  className="w-full h-9 px-3 border border-[var(--border)] bg-[var(--bg)] rounded-md text-[13px] text-[var(--fg)]"
                >
                  {(Object.keys(PROVIDER_DEFAULTS) as ByokProvider[]).map((p) => (
                    <option key={p} value={p}>
                      {PROVIDER_DEFAULTS[p].label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[12px] text-[var(--muted)] mb-1">Model</label>
                <input
                  type="text"
                  value={byok.model}
                  onChange={(e) => onByokChange({ model: e.target.value })}
                  className="w-full h-9 px-3 border border-[var(--border)] bg-[var(--bg)] rounded-md font-mono text-[12.5px] text-[var(--fg)]"
                />
              </div>

              {byok.provider === 'ollama' ? (
                <div>
                  <label className="block text-[12px] text-[var(--muted)] mb-1">
                    Ollama endpoint
                  </label>
                  <input
                    type="url"
                    value={byok.ollamaBaseUrl}
                    onChange={(e) => onByokChange({ ollamaBaseUrl: e.target.value })}
                    placeholder="http://localhost:11434"
                    className="w-full h-9 px-3 border border-[var(--border)] bg-[var(--bg)] rounded-md font-mono text-[12.5px] text-[var(--fg)]"
                  />
                </div>
              ) : (
                <div>
                  <label className="block text-[12px] text-[var(--muted)] mb-1">
                    API key (browser-only)
                  </label>
                  <input
                    type="password"
                    value={byok.apiKey}
                    onChange={(e) => onByokChange({ apiKey: e.target.value })}
                    placeholder={PROVIDER_DEFAULTS[byok.provider].placeholder}
                    className="w-full h-9 px-3 border border-[var(--border)] bg-[var(--bg)] rounded-md font-mono text-[12.5px] text-[var(--fg)]"
                  />
                </div>
              )}
            </div>
          </section>

          <hr className="border-[var(--border)]" />

          {/* Export & Local State */}
          <section className="space-y-2.5">
            <h3 className="text-[13px] font-medium text-[var(--fg)]">Export &amp; local data</h3>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void handleCopyDdl()}
                className="cursor-pointer h-8 px-3 rounded-md border border-[var(--border)] bg-[var(--bg)] text-[12.5px] text-[var(--fg)] hover:border-[var(--border-strong)] inline-flex items-center gap-1.5"
              >
                {copiedDdl ? (
                  <Check className="w-3.5 h-3.5 text-emerald-500" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>{copiedDdl ? 'Copied DDL' : 'Copy schema DDL'}</span>
              </button>

              <button
                type="button"
                onClick={handleDownloadDdl}
                className="cursor-pointer h-8 px-3 rounded-md border border-[var(--border)] bg-[var(--bg)] text-[12.5px] text-[var(--fg)] hover:border-[var(--border-strong)] inline-flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download .sql</span>
              </button>

              <button
                type="button"
                onClick={onResetNicknames}
                className="cursor-pointer h-8 px-3 rounded-md border border-[var(--border)] bg-[var(--bg)] text-[12.5px] text-[var(--muted)] hover:text-[var(--fg)] hover:border-[var(--border-strong)] inline-flex items-center gap-1.5"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reset nicknames</span>
              </button>
            </div>
          </section>
        </div>
      </aside>
    </div>
  );
}
