import { useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  PanelLeftClose,
  Plus,
  X,
} from 'lucide-react';
import type { AnalyzedSchema, AnalyzedTable } from '../../engine/types.ts';

interface SchemaSidebarProps {
  schema: AnalyzedSchema;
  activeTable: string;
  onSelectTable: (tableName: string) => void;
  onAddTableNickname: (tableName: string, nickname: string) => void;
  onRemoveTableNickname: (tableName: string, nickname: string) => void;
  onAddColumnNickname: (tableName: string, colName: string, nickname: string) => void;
  onRemoveColumnNickname: (tableName: string, colName: string, nickname: string) => void;
  onCollapse: () => void;
  onJumpToTraps: () => void;
}

function getShortRoleText(role: AnalyzedTable['role']): { label: string; className: string } {
  switch (role) {
    case 'master':
      return { label: 'Master', className: 'text-emerald-600 dark:text-emerald-400' };
    case 'fact':
      return { label: 'Fact', className: 'text-[var(--accent-text)]' };
    case 'shadow':
      return { label: 'Shadow', className: 'text-rose-600 dark:text-rose-400' };
    default:
      return { label: 'Ref', className: 'text-[var(--muted)]' };
  }
}

export function SchemaSidebar({
  schema,
  activeTable,
  onSelectTable,
  onAddTableNickname,
  onRemoveTableNickname,
  onAddColumnNickname,
  onRemoveColumnNickname,
  onCollapse,
  onJumpToTraps,
}: SchemaSidebarProps) {
  const [expandedTable, setExpandedTable] = useState<string | null>(
    activeTable || schema.tables[0]?.name || null,
  );
  const [editingTarget, setEditingTarget] = useState<string | null>(null);
  const [nickDraft, setNickDraft] = useState('');

  const submitNickname = (e: React.FormEvent, tableName: string, colName?: string) => {
    e.preventDefault();
    const clean = nickDraft.trim();
    if (!clean) return;
    if (colName) {
      onAddColumnNickname(tableName, colName, clean);
    } else {
      onAddTableNickname(tableName, clean);
    }
    setNickDraft('');
    setEditingTarget(null);
  };

  return (
    <aside className="w-[260px] shrink-0 border-r border-[var(--border)] bg-[var(--surface)]/60 flex flex-col h-full">
      {/* Sidebar Header */}
      <div className="px-3.5 py-3 border-b border-[var(--border)] flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="text-[12.5px] font-medium text-[var(--fg)] truncate">
            {schema.sourceName}
          </div>
          <div className="font-mono text-[11px] text-[var(--muted)] tabular-nums">
            {schema.tables.length} tables · ~{schema.rawTokenEstimate.toLocaleString()} tok
          </div>
        </div>
        <button
          type="button"
          onClick={onCollapse}
          title="Collapse schema inspector"
          aria-label="Collapse schema inspector"
          className="cursor-pointer h-7 w-7 inline-flex items-center justify-center rounded-md text-[var(--muted)] hover:text-[var(--fg)] hover:bg-[var(--surface-alt)] shrink-0"
        >
          <PanelLeftClose className="w-4 h-4" />
        </button>
      </div>

      {/* Quiet Traps Notice */}
      {schema.traps.length > 0 && (
        <button
          type="button"
          onClick={onJumpToTraps}
          className="cursor-pointer px-3.5 py-2.5 border-b border-[var(--border)] bg-rose-500/[0.05] hover:bg-rose-500/[0.09] text-left flex items-center justify-between gap-2 transition-colors"
        >
          <span className="inline-flex items-center gap-2 text-[12px] text-rose-600 dark:text-rose-400 font-medium">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span>
              {schema.traps.length} schema warning{schema.traps.length === 1 ? '' : 's'}
            </span>
          </span>
          <ChevronRight className="w-3.5 h-3.5 text-rose-500/70" />
        </button>
      )}

      {/* Table List */}
      <div className="flex-1 overflow-y-auto sidebar-scroll divide-y divide-[var(--border)]/60">
        {schema.tables.map((t) => {
          const isOpen = expandedTable === t.name;
          const isActive = activeTable === t.name;
          const roleMeta = getShortRoleText(t.role);

          return (
            <div key={t.name} className={isActive ? 'bg-[var(--surface-alt)]/40' : ''}>
              <div className="flex items-center gap-1 px-2 py-2">
                <button
                  type="button"
                  onClick={() => setExpandedTable(isOpen ? null : t.name)}
                  aria-label={isOpen ? `Collapse ${t.name}` : `Expand ${t.name}`}
                  className="cursor-pointer h-6 w-6 inline-flex items-center justify-center rounded text-[var(--muted)] hover:text-[var(--fg)] shrink-0"
                >
                  {isOpen ? (
                    <ChevronDown className="w-3.5 h-3.5" />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5" />
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    onSelectTable(t.name);
                    setExpandedTable(t.name);
                  }}
                  className="cursor-pointer flex-1 min-w-0 text-left flex items-center justify-between gap-2 pr-1.5"
                >
                  <span
                    className={`font-mono text-[12.5px] truncate ${
                      isActive ? 'text-[var(--fg)] font-semibold' : 'text-[var(--fg)]'
                    }`}
                  >
                    {t.name}
                  </span>
                  <span className={`text-[11px] font-sans shrink-0 ${roleMeta.className}`}>
                    {roleMeta.label}
                  </span>
                </button>
              </div>

              {isOpen && (
                <div className="pl-8 pr-3 pb-3 pt-0.5 space-y-2.5">
                  <div className="text-[11.5px] text-[var(--muted)] flex items-center justify-between gap-2">
                    <span className="truncate">{t.decodedMeaning}</span>
                    {t.rowCountHint !== undefined && (
                      <span className="font-mono text-[10.5px] tabular-nums shrink-0">
                        {t.rowCountHint.toLocaleString()}r
                      </span>
                    )}
                  </div>

                  {/* Table business nicknames */}
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    {t.nicknames.map((nick) => (
                      <span
                        key={nick}
                        className="inline-flex items-center gap-1 text-[var(--muted)] bg-[var(--bg)] border border-[var(--border)] rounded px-1.5 py-0.5 font-mono text-[10.5px]"
                      >
                        <span>{nick}</span>
                        <button
                          type="button"
                          onClick={() => onRemoveTableNickname(t.name, nick)}
                          aria-label={`Remove ${nick}`}
                          className="cursor-pointer hover:text-rose-500"
                        >
                          <X className="w-2.5 h-2.5" />
                        </button>
                      </span>
                    ))}

                    {editingTarget === `tbl:${t.name}` ? (
                      <form onSubmit={(e) => submitNickname(e, t.name)} className="inline-flex">
                        <input
                          type="text"
                          autoFocus
                          value={nickDraft}
                          onChange={(e) => setNickDraft(e.target.value)}
                          onBlur={() => setEditingTarget(null)}
                          placeholder="e.g. clients"
                          className="h-5 w-24 px-1.5 border border-[var(--accent)] bg-[var(--bg)] rounded font-mono text-[10.5px] text-[var(--fg)] focus:outline-none"
                        />
                      </form>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setNickDraft('');
                          setEditingTarget(`tbl:${t.name}`);
                        }}
                        className="cursor-pointer inline-flex items-center gap-0.5 text-[11px] text-[var(--muted)] hover:text-[var(--accent-text)]"
                      >
                        <Plus className="w-3 h-3" />
                        <span>nickname</span>
                      </button>
                    )}
                  </div>

                  {/* Column List */}
                  <ul className="space-y-1">
                    {t.columns.map((c) => {
                      const cKey = `col:${t.name}.${c.name}`;
                      return (
                        <li key={c.name} className="space-y-0.5">
                          <div className="group flex items-center justify-between gap-2 text-[11.5px] font-mono">
                            <span className="truncate text-[var(--fg)]" title={c.decodedMeaning}>
                              {c.name}
                              {c.isPrimaryKey && (
                                <span className="ml-1 text-[10px] text-emerald-600 dark:text-emerald-400">
                                  PK
                                </span>
                              )}
                              {!c.isPrimaryKey && c.role === 'fk' && (
                                <span className="ml-1 text-[10px] text-sky-600 dark:text-sky-400">
                                  FK
                                </span>
                              )}
                              {c.isTextDateTrap && (
                                <span className="ml-1 text-[10px] text-rose-500">txt-dt</span>
                              )}
                            </span>

                            <div className="flex items-center gap-1.5 shrink-0">
                              <span className="text-[10px] text-[var(--muted)]">
                                {c.rawType.replace(/\(.*\)/, '')}
                              </span>
                              <button
                                type="button"
                                onClick={() => {
                                  setNickDraft('');
                                  setEditingTarget(cKey);
                                }}
                                title="Add column nickname"
                                className="cursor-pointer opacity-0 group-hover:opacity-100 focus:opacity-100 text-[10px] text-[var(--muted)] hover:text-[var(--accent-text)]"
                              >
                                +
                              </button>
                            </div>
                          </div>

                          {(c.nicknames.length > 0 || editingTarget === cKey) && (
                            <div className="flex flex-wrap items-center gap-1 pl-1">
                              {c.nicknames.map((cn) => (
                                <span
                                  key={cn}
                                  className="inline-flex items-center gap-1 text-[10px] font-mono text-[var(--muted)]"
                                >
                                  <span>{cn}</span>
                                  <button
                                    type="button"
                                    onClick={() => onRemoveColumnNickname(t.name, c.name, cn)}
                                    className="cursor-pointer hover:text-rose-500"
                                  >
                                    <X className="w-2.5 h-2.5" />
                                  </button>
                                </span>
                              ))}
                              {editingTarget === cKey && (
                                <form
                                  onSubmit={(e) => submitNickname(e, t.name, c.name)}
                                  className="inline-flex"
                                >
                                  <input
                                    type="text"
                                    autoFocus
                                    value={nickDraft}
                                    onChange={(e) => setNickDraft(e.target.value)}
                                    onBlur={() => setEditingTarget(null)}
                                    placeholder="alias…"
                                    className="h-5 w-24 px-1.5 border border-[var(--accent)] bg-[var(--bg)] rounded font-mono text-[10px] text-[var(--fg)] focus:outline-none"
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
    </aside>
  );
}
