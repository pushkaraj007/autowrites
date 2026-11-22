import { useState } from 'react';
import {
  Calendar,
  ChevronDown,
  ChevronRight,
  Database,
  Hash,
  KeyRound,
  Layers,
  Plus,
  Table2,
  Trash2,
  Type,
  X,
} from 'lucide-react';
import type { AnalyzedColumn, AnalyzedSchema } from '../../engine/types.ts';

interface DataCatalogSidebarProps {
  schema: AnalyzedSchema;
  activeTable: string;
  onSelectTable: (tableName: string) => void;
  onAddFile: () => void;
  onRemoveTable: (tableName: string) => void;
  onClose?: () => void;
}

function ColumnTypeIcon({ col }: { col: AnalyzedColumn }) {
  if (col.isPrimaryKey || col.role === 'pk' || col.role === 'fk') {
    return <KeyRound className="w-3 h-3 text-amber-600 dark:text-amber-400 shrink-0" />;
  }
  if (col.role === 'date' || col.inferredUnit === 'date' || /DATE|TIME/i.test(col.rawType)) {
    return <Calendar className="w-3 h-3 text-sky-600 dark:text-sky-400 shrink-0" />;
  }
  if (/INT|DEC|NUM|DOUBLE|FLOAT/i.test(col.rawType)) {
    return <Hash className="w-3 h-3 text-emerald-600 dark:text-emerald-400 shrink-0" />;
  }
  return <Type className="w-3 h-3 text-[var(--muted)] shrink-0" />;
}

export function DataCatalogSidebar({
  schema,
  activeTable,
  onSelectTable,
  onAddFile,
  onRemoveTable,
  onClose,
}: DataCatalogSidebarProps) {
  const [expandedTables, setExpandedTables] = useState<Record<string, boolean>>({});

  const toggleExpand = (name: string) => {
    setExpandedTables((prev) => ({ ...prev, [name]: !prev[name] }));
  };

  const baseTables = schema.tables.filter((t) => !t.isVirtualView);
  const blendedTables = schema.tables.filter((t) => t.isVirtualView);

  return (
    <aside className="w-[264px] max-w-[85vw] h-full border-r border-[var(--border)] bg-[var(--surface)] flex flex-col">
      {/* Catalog Header */}
      <div className="h-12 px-3.5 border-b border-[var(--border)] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <Database className="w-4 h-4 text-[var(--accent-text)] shrink-0" />
          <span className="text-[13px] font-semibold text-[var(--fg)] truncate">
            Data Catalog
          </span>
          <span className="text-[11.5px] font-mono tabular-nums text-[var(--muted)]">
            {schema.tables.length}
          </span>
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close data catalog"
            className="cursor-pointer min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-md text-[var(--muted)] hover:text-[var(--fg)] hover:bg-[var(--surface-alt)]"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Add File / Sheet CTA */}
      <div className="p-3 border-b border-[var(--border)] shrink-0">
        <button
          type="button"
          onClick={onAddFile}
          className="cursor-pointer w-full min-h-[40px] px-3 rounded-lg border border-dashed border-[var(--border-strong)] bg-[var(--bg)]/60 hover:border-[var(--accent)] hover:text-[var(--accent-text)] text-[12.5px] font-medium text-[var(--fg)] inline-flex items-center justify-center gap-1.5"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>Add File / Sheet / DB</span>
        </button>
      </div>

      {/* Tables Tree */}
      <div className="flex-1 overflow-y-auto sidebar-scroll p-2.5 space-y-4">
        {/* Source Tables */}
        <div className="space-y-1">
          <div className="px-2 pb-1 text-[11px] font-semibold text-[var(--muted)]">
            Loaded Tables ({baseTables.length})
          </div>
          {baseTables.map((table) => {
            const isActive = table.name === activeTable;
            const isExpanded = Boolean(expandedTables[table.name]);
            return (
              <div key={table.name} className="space-y-0.5">
                <div
                  className={`group flex items-center gap-1 rounded-lg px-1.5 py-1 transition-colors ${
                    isActive
                      ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                      : 'text-[var(--fg)] hover:bg-[var(--surface-alt)]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => toggleExpand(table.name)}
                    aria-label={`Toggle columns for ${table.name}`}
                    className="cursor-pointer w-6 h-7 inline-flex items-center justify-center rounded text-[var(--muted)] hover:text-[var(--fg)] shrink-0"
                  >
                    {isExpanded ? (
                      <ChevronDown className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronRight className="w-3.5 h-3.5" />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => onSelectTable(table.name)}
                    className="cursor-pointer flex-1 min-w-0 text-left py-1 pr-1"
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      <Table2 className="w-3.5 h-3.5 shrink-0 opacity-80" />
                      <span className="text-[12.5px] font-semibold font-mono truncate">
                        {table.name}
                      </span>
                    </div>
                    <div className="text-[11px] text-[var(--muted)] font-mono tabular-nums truncate pl-5">
                      {table.rowCountHint !== undefined
                        ? `${table.rowCountHint.toLocaleString()} rows · `
                        : ''}
                      {table.columns.length} cols
                    </div>
                  </button>

                  {schema.tables.length > 1 && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onRemoveTable(table.name);
                      }}
                      title={`Remove ${table.name}`}
                      aria-label={`Remove ${table.name}`}
                      className="cursor-pointer opacity-70 lg:opacity-0 lg:group-hover:opacity-100 w-7 h-7 inline-flex items-center justify-center rounded text-[var(--muted)] hover:text-rose-600 dark:hover:text-rose-400 shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                {isExpanded && (
                  <div className="ml-5 pl-2.5 border-l border-[var(--border)] py-1 space-y-0.5">
                    {table.columns.map((col) => (
                      <div
                        key={col.name}
                        className="flex items-center justify-between gap-2 px-1.5 py-1 rounded text-[11.5px] hover:bg-[var(--surface-alt)]/70"
                      >
                        <div className="flex items-center gap-1.5 min-w-0">
                          <ColumnTypeIcon col={col} />
                          <span className="font-mono text-[var(--fg)] truncate">{col.name}</span>
                        </div>
                        <span className="font-mono text-[10px] text-[var(--muted)] shrink-0">
                          {col.rawType.replace(/\(.+\)/, '')}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Blended / Saved Virtual Tables (Created via Mix & Match) */}
        {blendedTables.length > 0 && (
          <div className="space-y-1 pt-2 border-t border-[var(--border)]">
            <div className="px-2 pb-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 flex items-center gap-1.5">
              <Layers className="w-3 h-3" />
              <span>Blended Tables ({blendedTables.length})</span>
            </div>
            {blendedTables.map((table) => {
              const isActive = table.name === activeTable;
              const isExpanded = Boolean(expandedTables[table.name]);
              return (
                <div key={table.name} className="space-y-0.5">
                  <div
                    className={`group flex items-center gap-1 rounded-lg px-1.5 py-1 transition-colors ${
                      isActive
                        ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                        : 'text-[var(--fg)] hover:bg-[var(--surface-alt)]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => toggleExpand(table.name)}
                      className="cursor-pointer w-6 h-7 inline-flex items-center justify-center rounded text-[var(--muted)] shrink-0"
                    >
                      {isExpanded ? (
                        <ChevronDown className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => onSelectTable(table.name)}
                      className="cursor-pointer flex-1 min-w-0 text-left py-1 pr-1"
                    >
                      <div className="text-[12.5px] font-semibold font-mono truncate">
                        {table.name}
                      </div>
                      <div className="text-[11px] text-[var(--muted)] font-mono tabular-nums truncate">
                        {table.rowCountHint?.toLocaleString() || 0} rows · {table.columns.length}{' '}
                        cols
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onRemoveTable(table.name);
                      }}
                      title={`Remove ${table.name}`}
                      className="cursor-pointer opacity-70 lg:opacity-0 lg:group-hover:opacity-100 w-7 h-7 inline-flex items-center justify-center rounded text-[var(--muted)] hover:text-rose-600 shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {isExpanded && (
                    <div className="ml-5 pl-2.5 border-l border-[var(--border)] py-1 space-y-0.5">
                      {table.columns.map((col) => (
                        <div
                          key={col.name}
                          className="flex items-center justify-between gap-2 px-1.5 py-1 rounded text-[11.5px]"
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            <ColumnTypeIcon col={col} />
                            <span className="font-mono text-[var(--fg)] truncate">{col.name}</span>
                          </div>
                          <span className="font-mono text-[10px] text-[var(--muted)] shrink-0">
                            {col.rawType.replace(/\(.+\)/, '')}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </aside>
  );
}
