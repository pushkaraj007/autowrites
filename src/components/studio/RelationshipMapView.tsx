import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import dagre from '@dagrejs/dagre';
import {
  Background,
  BackgroundVariant,
  Handle,
  MarkerType,
  MiniMap,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useOnViewportChange,
  useReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import {
  AlertTriangle,
  ArrowDownUp,
  ArrowLeftRight,
  BarChart3,
  CheckCircle2,
  Columns3,
  Download,
  Expand,
  GitCompareArrows,
  KeyRound,
  Link2,
  Loader2,
  Map as MapIcon,
  Maximize2,
  Merge,
  Minimize2,
  Minus,
  Plus,
  RotateCcw,
  Search,
  Table2,
  Terminal,
  X,
} from 'lucide-react';
import type { AnalyzedSchema, AnalyzedTable } from '../../engine/types.ts';
import {
  testJoinEdgeLive,
  type DiscoveredKeyMatch,
  type LiveEdgeTestResult,
} from '../../engine/workbenchEngine.ts';

export interface UnifiedRelationEdge {
  id: string;
  sourceTable: string;
  sourceCol: string;
  targetTable: string;
  targetCol: string;
  kind: 'declared' | 'verified-overlap' | 'inferred' | 'trap';
  cardinality?: string;
  overlapPct?: number;
  reason: string;
}

interface MapTableNodeData extends Record<string, unknown> {
  table: AnalyzedTable;
  compact: boolean;
  layoutDir: 'LR' | 'TB';
  isSelected: boolean;
  isNeighbor: boolean;
  dimmed: boolean;
  connectedCols: Set<string>;
  relationCount: number;
}

type EdgeFilterMode = 'all' | 'safe' | 'traps';

type InspectSelection =
  | { kind: 'table'; tableName: string }
  | { kind: 'edge'; edge: UnifiedRelationEdge };

export interface RelationshipMapViewProps {
  schema: AnalyzedSchema;
  discoveredMatches: DiscoveredKeyMatch[];
  dark: boolean;
  canRunQueries: boolean;
  onLoadInLookup?: (params: {
    leftTable: string;
    rightTable: string;
    leftKey: string;
    rightKey: string;
  }) => void;
  onOpenSqlInLab?: (sql: string) => void;
  onExploreTable?: (tableName: string) => void;
  onChartTable?: (tableName: string) => void;
  onDiffTable?: (tableName: string) => void;
  onToast?: (msg: string, type?: 'success' | 'error' | 'info') => void;
}

function getRoleAccent(role: AnalyzedTable['role']): {
  label: string;
  barClass: string;
  textClass: string;
} {
  switch (role) {
    case 'master':
      return {
        label: 'Master',
        barClass: 'bg-emerald-500',
        textClass: 'text-emerald-700 dark:text-emerald-400',
      };
    case 'fact':
      return {
        label: 'Fact',
        barClass: 'bg-[var(--accent)]',
        textClass: 'text-[var(--accent-text)]',
      };
    case 'shadow':
      return {
        label: 'History',
        barClass: 'bg-rose-500',
        textClass: 'text-rose-600 dark:text-rose-400',
      };
    default:
      return {
        label: 'Table',
        barClass: 'bg-slate-400 dark:bg-slate-600',
        textClass: 'text-[var(--muted)]',
      };
  }
}

function shortSqlType(raw: string): string {
  return raw
    .replace(/\(.*\)/, '')
    .replace(/^CHARACTER VARYING$/i, 'VARCHAR')
    .replace(/^DOUBLE PRECISION$/i, 'DOUBLE')
    .replace(/^TIMESTAMP.*/i, 'TIMESTAMP')
    .slice(0, 10);
}

function TableCardNode({ data }: NodeProps<Node<MapTableNodeData>>) {
  const {
    table,
    compact,
    layoutDir,
    isSelected,
    isNeighbor,
    dimmed,
    connectedCols,
    relationCount,
  } = data;

  const role = getRoleAccent(table.role);
  const targetPos = layoutDir === 'LR' ? Position.Left : Position.Top;
  const sourcePos = layoutDir === 'LR' ? Position.Right : Position.Bottom;

  // Prioritize PK, FK, and connected columns when compact mode is active
  const visibleColumns = useMemo(() => {
    if (!compact || table.columns.length <= 6) return table.columns;
    const priority = table.columns.filter(
      (c) =>
        c.isPrimaryKey ||
        c.role === 'pk' ||
        c.role === 'fk' ||
        connectedCols.has(c.name.toLowerCase()),
    );
    const rest = table.columns.filter((c) => !priority.includes(c));
    return [...priority, ...rest].slice(0, 6);
  }, [compact, table.columns, connectedCols]);

  const hiddenCount = Math.max(0, table.columns.length - visibleColumns.length);

  return (
    <div
      className={`w-[258px] rounded-xl border bg-[var(--surface)] text-[var(--fg)] transition-opacity duration-150 overflow-hidden shadow-sm ${
        isSelected
          ? 'border-[var(--accent)] ring-2 ring-[var(--accent)]/30 shadow-md'
          : isNeighbor
            ? 'border-[var(--accent)]/70'
            : 'border-[var(--border-strong)]'
      } ${dimmed ? 'opacity-25' : 'opacity-100'}`}
    >
      <div className={`h-[3px] w-full ${role.barClass}`} />

      <Handle
        type="target"
        position={targetPos}
        className="!w-2.5 !h-2.5 !bg-[var(--surface)] !border-2 !border-[var(--accent)]"
      />
      <Handle
        type="source"
        position={sourcePos}
        className="!w-2.5 !h-2.5 !bg-[var(--accent)] !border-2 !border-[var(--surface)]"
      />

      {/* Header */}
      <div className="px-3 py-2.5 border-b border-[var(--border)] bg-[var(--surface-alt)]/55">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <Table2 className="w-3.5 h-3.5 text-[var(--accent-text)] shrink-0" />
            <span className="font-mono text-[12.5px] font-bold tracking-tight text-[var(--fg)] truncate">
              {table.name}
            </span>
          </div>
          <span className={`shrink-0 text-[10.5px] font-semibold ${role.textClass}`}>
            {role.label}
          </span>
        </div>

        <div className="mt-1 flex items-center gap-1.5 text-[11px] text-[var(--muted)] font-mono tabular-nums">
          {typeof table.rowCountHint === 'number' && (
            <>
              <span>{table.rowCountHint.toLocaleString()} rows</span>
              <span aria-hidden="true">·</span>
            </>
          )}
          <span>{table.columns.length} cols</span>
          {relationCount > 0 && (
            <>
              <span aria-hidden="true">·</span>
              <span className="text-[var(--accent-text)]">{relationCount} links</span>
            </>
          )}
        </div>
      </div>

      {/* Column Rows */}
      <div className="divide-y divide-[var(--border)]/60">
        {visibleColumns.map((col) => {
          const isKey = col.isPrimaryKey || col.role === 'pk';
          const isFk = col.role === 'fk';
          const isLinked = connectedCols.has(col.name.toLowerCase());
          return (
            <div
              key={col.name}
              className={`px-3 py-1.5 flex items-center justify-between gap-2 text-[11.5px] ${
                isLinked ? 'bg-[var(--accent-soft)]/50' : ''
              }`}
            >
              <div className="flex items-center gap-1.5 min-w-0">
                {isKey ? (
                  <KeyRound className="w-3 h-3 text-emerald-600 dark:text-emerald-400 shrink-0" />
                ) : isFk || isLinked ? (
                  <Link2 className="w-3 h-3 text-[var(--accent-text)] shrink-0" />
                ) : (
                  <span className="w-3 shrink-0" />
                )}
                <span
                  className={`font-mono truncate ${
                    isKey || isLinked ? 'font-semibold text-[var(--fg)]' : 'text-[var(--fg)]/90'
                  }`}
                >
                  {col.name}
                </span>
              </div>
              <span className="shrink-0 font-mono text-[10px] text-[var(--muted)] uppercase">
                {shortSqlType(col.rawType)}
              </span>
            </div>
          );
        })}

        {hiddenCount > 0 && (
          <div className="px-3 py-1.5 text-[11px] text-[var(--muted)] bg-[var(--bg)]/40 text-center">
            +{hiddenCount} more column{hiddenCount === 1 ? '' : 's'} (tap to inspect)
          </div>
        )}
      </div>
    </div>
  );
}

const NODE_TYPES = { tableCard: TableCardNode };

function buildUnifiedEdges(
  schema: AnalyzedSchema,
  discoveredMatches: DiscoveredKeyMatch[],
): UnifiedRelationEdge[] {
  const result: UnifiedRelationEdge[] = [];
  const seenPairs = new Set<string>();
  const tableSet = new Set(schema.tables.map((t) => t.name));

  const pairKey = (t1: string, c1: string, t2: string, c2: string) => {
    const a = `${t1}.${c1}`.toLowerCase();
    const b = `${t2}.${c2}`.toLowerCase();
    return a < b ? `${a}|${b}` : `${b}|${a}`;
  };

  // 1. Live DuckDB value-overlap matches first (richest cardinality + overlap proof)
  for (const m of discoveredMatches) {
    if (!tableSet.has(m.leftTable) || !tableSet.has(m.rightTable)) continue;
    const key = pairKey(m.leftTable, m.leftCol, m.rightTable, m.rightCol);
    if (seenPairs.has(key)) continue;
    seenPairs.add(key);

    result.push({
      id: `live-${m.id}`,
      sourceTable: m.leftTable,
      sourceCol: m.leftCol,
      targetTable: m.rightTable,
      targetCol: m.rightCol,
      kind: m.fanOutRisk ? 'trap' : 'verified-overlap',
      cardinality: m.cardinality,
      overlapPct: m.overlapPct,
      reason: m.fanOutRisk
        ? `${m.overlapPct}% value overlap on non-unique keys (${m.cardinality}) — joining directly multiplies rows.`
        : `Verified by DuckDB: ${m.matchedDistinct.toLocaleString()} matching key values (${m.overlapPct}% overlap, ${m.cardinality}).`,
    });
  }

  // 2. Declared DDL FKs, inferred FKs, and schema traps
  for (const e of schema.edges) {
    if (!tableSet.has(e.sourceTable) || !tableSet.has(e.targetTable)) continue;
    const key = pairKey(e.sourceTable, e.sourceColumn, e.targetTable, e.targetColumn);
    if (seenPairs.has(key)) continue;
    seenPairs.add(key);

    result.push({
      id: `schema-${e.id}`,
      sourceTable: e.sourceTable,
      sourceCol: e.sourceColumn,
      targetTable: e.targetTable,
      targetCol: e.targetColumn,
      kind: e.kind === 'declared' ? 'declared' : e.kind === 'trap' ? 'trap' : 'inferred',
      cardinality: e.kind === 'trap' ? 'M:N TRAP' : e.kind === 'declared' ? 'FK' : 'Inferred',
      reason: e.reason,
    });
  }

  return result;
}

function computeLayout(
  tables: AnalyzedTable[],
  edges: UnifiedRelationEdge[],
  dir: 'LR' | 'TB',
  compact: boolean,
): Map<string, { x: number; y: number; width: number; height: number }> {
  const g = new dagre.graphlib.Graph();
  g.setDefaultEdgeLabel(() => ({}));
  g.setGraph({
    rankdir: dir,
    nodesep: dir === 'LR' ? 56 : 64,
    ranksep: dir === 'LR' ? 120 : 92,
    marginx: 28,
    marginy: 28,
  });

  const dims = new Map<string, { width: number; height: number }>();
  for (const t of tables) {
    const shownCols = compact ? Math.min(6, t.columns.length) : t.columns.length;
    const extraRow = compact && t.columns.length > 6 ? 28 : 0;
    const height = 64 + shownCols * 29 + extraRow;
    const width = 264;
    dims.set(t.name, { width, height });
    g.setNode(t.name, { width, height });
  }

  const layoutEdges = edges.filter((e) => e.kind !== 'trap');
  const edgesToUse = layoutEdges.length > 0 ? layoutEdges : edges;
  const addedEdgePairs = new Set<string>();
  for (const e of edgesToUse) {
    if (e.sourceTable === e.targetTable) continue;
    const k = `${e.sourceTable}->${e.targetTable}`;
    if (addedEdgePairs.has(k)) continue;
    addedEdgePairs.add(k);
    g.setEdge(e.sourceTable, e.targetTable);
  }

  dagre.layout(g);

  const positions = new Map<string, { x: number; y: number; width: number; height: number }>();
  tables.forEach((t, idx) => {
    const d = dims.get(t.name) || { width: 264, height: 220 };
    const pos = g.node(t.name);
    if (pos && Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
      positions.set(t.name, {
        x: Math.round(pos.x - d.width / 2),
        y: Math.round(pos.y - d.height / 2),
        width: d.width,
        height: d.height,
      });
    } else {
      const col = idx % 2;
      const row = Math.floor(idx / 2);
      positions.set(t.name, {
        x: col * 340 + 24,
        y: row * 280 + 24,
        width: d.width,
        height: d.height,
      });
    }
  });

  return positions;
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function downloadDiagramSvg(
  tables: AnalyzedTable[],
  edges: UnifiedRelationEdge[],
  positions: Map<string, { x: number; y: number; width: number; height: number }>,
  dark: boolean,
) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const t of tables) {
    const p = positions.get(t.name);
    if (!p) continue;
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x + p.width);
    maxY = Math.max(maxY, p.y + p.height);
  }

  if (!Number.isFinite(minX)) return;
  const pad = 44;
  const width = Math.max(600, maxX - minX + pad * 2);
  const height = Math.max(400, maxY - minY + pad * 2);
  const ox = -minX + pad;
  const oy = -minY + pad;

  const bg = dark ? '#0B1120' : '#F8FAFC';
  const cardBg = dark ? '#111827' : '#FFFFFF';
  const cardHeaderBg = dark ? '#1E293B' : '#F1F5F9';
  const border = dark ? '#334155' : '#CBD5E1';
  const fg = dark ? '#F8FAFC' : '#0F172A';
  const muted = dark ? '#94A3B8' : '#64748B';

  const edgeSvgs = edges
    .map((e) => {
      const a = positions.get(e.sourceTable);
      const b = positions.get(e.targetTable);
      if (!a || !b) return '';
      const x1 = a.x + a.width + ox;
      const y1 = a.y + a.height / 2 + oy;
      const x2 = b.x + ox;
      const y2 = b.y + b.height / 2 + oy;
      const cx = (x1 + x2) / 2;
      const stroke =
        e.kind === 'trap' ? '#E11D48' : e.kind === 'declared' ? '#10B981' : '#2563EB';
      const dash = e.kind === 'declared' ? '' : 'stroke-dasharray="6 4"';
      const label = `${e.sourceCol} = ${e.targetCol}${e.cardinality ? ` (${e.cardinality})` : ''}`;
      return `<g>
        <path d="M ${x1} ${y1} C ${cx} ${y1}, ${cx} ${y2}, ${x2} ${y2}" fill="none" stroke="${stroke}" stroke-width="2" ${dash} />
        <rect x="${cx - 72}" y="${(y1 + y2) / 2 - 11}" width="144" height="22" rx="6" fill="${cardBg}" stroke="${stroke}" stroke-width="1" />
        <text x="${cx}" y="${(y1 + y2) / 2 + 4}" text-anchor="middle" font-family="monospace" font-size="10" fill="${fg}">${escapeXml(label.slice(0, 24))}</text>
      </g>`;
    })
    .join('\n');

  const nodeSvgs = tables
    .map((t) => {
      const p = positions.get(t.name);
      if (!p) return '';
      const x = p.x + ox;
      const y = p.y + oy;
      const cols = t.columns.slice(0, 12);
      const h = Math.max(p.height, 56 + cols.length * 24 + 12);
      const rowsSvg = cols
        .map((c, idx) => {
          const ry = y + 58 + idx * 24;
          return `<text x="${x + 12}" y="${ry}" font-family="monospace" font-size="11" fill="${fg}">${escapeXml(c.name)}</text>
            <text x="${x + p.width - 12}" y="${ry}" text-anchor="end" font-family="monospace" font-size="10" fill="${muted}">${escapeXml(shortSqlType(c.rawType))}</text>`;
        })
        .join('\n');

      return `<g>
        <rect x="${x}" y="${y}" width="${p.width}" height="${h}" rx="10" fill="${cardBg}" stroke="${border}" stroke-width="1.2" />
        <rect x="${x}" y="${y}" width="${p.width}" height="40" rx="10" fill="${cardHeaderBg}" />
        <text x="${x + 12}" y="${y + 24}" font-family="monospace" font-size="12.5" font-weight="700" fill="${fg}">${escapeXml(t.name)}</text>
        ${rowsSvg}
      </g>`;
    })
    .join('\n');

  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <rect width="100%" height="100%" fill="${bg}" />
  ${edgeSvgs}
  ${nodeSvgs}
</svg>`;

  const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `schemabrief_relationship_map.svg`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/**
 * Floating Zoom / Pan / Fit HUD inside React Flow with crisp >=40px touch targets
 * and guaranteed ResizeObserver auto-fit so the map is never blank or clipped.
 */
function CanvasZoomHud({
  containerRef,
  fitTriggerKey,
  focusTableId,
  layoutDir,
  showMiniMap,
  onToggleLayoutDir,
  onToggleMiniMap,
  onResetAll,
}: {
  containerRef: React.RefObject<HTMLDivElement | null>;
  fitTriggerKey: string;
  focusTableId: { id: string; nonce: number } | null;
  layoutDir: 'LR' | 'TB';
  showMiniMap: boolean;
  onToggleLayoutDir: () => void;
  onToggleMiniMap: () => void;
  onResetAll: () => void;
}) {
  const { zoomIn, zoomOut, fitView, setViewport, getViewport } = useReactFlow();
  const [zoomPct, setZoomPct] = useState(100);

  useOnViewportChange({
    onChange: (vp) => {
      setZoomPct(Math.round(vp.zoom * 100));
    },
  });

  const runFit = useCallback(
    (duration = 220) => {
      void fitView({
        padding: 0.16,
        minZoom: 0.2,
        maxZoom: 1.05,
        duration,
      });
    },
    [fitView],
  );

  // Auto-fit on mount, layout changes, fullscreen switches, and container resize
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const scheduleFit = () => {
      if (el.clientWidth > 0 && el.clientHeight > 0) {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            runFit(180);
          });
        });
      }
    };

    scheduleFit();
    const timer = window.setTimeout(scheduleFit, 180);

    let lastW = el.clientWidth;
    let lastH = el.clientHeight;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect || rect.width === 0 || rect.height === 0) return;
      if (Math.abs(rect.width - lastW) > 20 || Math.abs(rect.height - lastH) > 20 || lastW === 0) {
        lastW = rect.width;
        lastH = rect.height;
        scheduleFit();
      }
    });
    ro.observe(el);

    return () => {
      window.clearTimeout(timer);
      ro.disconnect();
    };
  }, [containerRef, fitTriggerKey, runFit]);

  // Smoothly pan & zoom to a specific table when clicked in the quick-jump strip
  useEffect(() => {
    if (!focusTableId) return;
    void fitView({
      nodes: [{ id: focusTableId.id }],
      padding: 0.45,
      maxZoom: 1.08,
      duration: 280,
    });
  }, [focusTableId, fitView]);

  return (
    <div className="absolute bottom-3 right-3 z-20 flex items-center gap-1 p-1 rounded-xl border border-[var(--border-strong)] bg-[var(--surface)]/95 backdrop-blur-sm shadow-md">
      <button
        type="button"
        onClick={() => void zoomOut({ duration: 160 })}
        aria-label="Zoom out"
        title="Zoom out"
        className="cursor-pointer h-9 w-9 inline-flex items-center justify-center rounded-lg text-[var(--fg)] hover:bg-[var(--surface-alt)] transition-colors"
      >
        <Minus className="w-4 h-4" />
      </button>

      <button
        type="button"
        onClick={() => {
          const cur = getViewport();
          void setViewport({ x: cur.x, y: cur.y, zoom: 1 }, { duration: 180 });
        }}
        title="Reset zoom to 100%"
        className="cursor-pointer h-9 px-2 rounded-lg font-mono text-[11.5px] font-semibold tabular-nums text-[var(--fg)] hover:bg-[var(--surface-alt)] min-w-[48px]"
      >
        {zoomPct}%
      </button>

      <button
        type="button"
        onClick={() => void zoomIn({ duration: 160 })}
        aria-label="Zoom in"
        title="Zoom in"
        className="cursor-pointer h-9 w-9 inline-flex items-center justify-center rounded-lg text-[var(--fg)] hover:bg-[var(--surface-alt)] transition-colors"
      >
        <Plus className="w-4 h-4" />
      </button>

      <div className="w-px h-5 bg-[var(--border)] mx-0.5" />

      <button
        type="button"
        onClick={() => runFit(220)}
        aria-label="Fit map to screen"
        title="Fit all tables to screen"
        className="cursor-pointer h-9 px-2.5 inline-flex items-center gap-1 rounded-lg text-[12px] font-medium text-[var(--fg)] hover:bg-[var(--surface-alt)] whitespace-nowrap"
      >
        <Maximize2 className="w-3.5 h-3.5 text-[var(--accent-text)]" />
        <span className="hidden sm:inline">Fit</span>
      </button>

      <button
        type="button"
        onClick={onToggleLayoutDir}
        aria-label="Toggle layout direction"
        title={layoutDir === 'LR' ? 'Switch to Vertical layout' : 'Switch to Horizontal layout'}
        className="cursor-pointer h-9 w-9 inline-flex items-center justify-center rounded-lg text-[var(--muted)] hover:text-[var(--fg)] hover:bg-[var(--surface-alt)]"
      >
        {layoutDir === 'LR' ? (
          <ArrowDownUp className="w-4 h-4" />
        ) : (
          <ArrowLeftRight className="w-4 h-4" />
        )}
      </button>

      <button
        type="button"
        onClick={onToggleMiniMap}
        aria-label="Toggle minimap"
        title="Toggle minimap"
        className={`cursor-pointer hidden sm:inline-flex h-9 w-9 items-center justify-center rounded-lg transition-colors ${
          showMiniMap
            ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
            : 'text-[var(--muted)] hover:text-[var(--fg)] hover:bg-[var(--surface-alt)]'
        }`}
      >
        <MapIcon className="w-4 h-4" />
      </button>

      <button
        type="button"
        onClick={onResetAll}
        aria-label="Reset layout"
        title="Reset layout & selection"
        className="cursor-pointer h-9 w-9 inline-flex items-center justify-center rounded-lg text-[var(--muted)] hover:text-[var(--fg)] hover:bg-[var(--surface-alt)]"
      >
        <RotateCcw className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}

function RelationshipMapInner({
  schema,
  discoveredMatches,
  dark,
  canRunQueries,
  onLoadInLookup,
  onOpenSqlInLab,
  onExploreTable,
  onChartTable,
  onDiffTable,
  onToast,
}: RelationshipMapViewProps) {
  const canvasRef = useRef<HTMLDivElement | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [edgeFilter, setEdgeFilter] = useState<EdgeFilterMode>('all');
  const [layoutDir, setLayoutDir] = useState<'LR' | 'TB'>(() =>
    typeof window !== 'undefined' && window.innerWidth < 768 ? 'TB' : 'LR',
  );
  const [compactCols, setCompactCols] = useState(true);
  const [fullscreen, setFullscreen] = useState(false);
  const [showMiniMap, setShowMiniMap] = useState(
    () => typeof window !== 'undefined' && window.innerWidth >= 768,
  );
  const [layoutNonce, setLayoutNonce] = useState(0);
  const [focusTableId, setFocusTableId] = useState<{ id: string; nonce: number } | null>(null);
  const [selection, setSelection] = useState<InspectSelection | null>(null);

  // Live DuckDB join proof when an edge is selected
  const [edgeProof, setEdgeProof] = useState<LiveEdgeTestResult | null>(null);
  const [loadingProof, setLoadingProof] = useState(false);

  // Lock page scroll during fullscreen or mobile inspector sheet
  useEffect(() => {
    if (!fullscreen && (!selection || (typeof window !== 'undefined' && window.innerWidth >= 1024))) {
      return;
    }
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [fullscreen, selection]);

  const unifiedEdges = useMemo(
    () => buildUnifiedEdges(schema, discoveredMatches),
    [schema, discoveredMatches],
  );

  const visibleUnifiedEdges = useMemo(() => {
    if (edgeFilter === 'safe') return unifiedEdges.filter((e) => e.kind !== 'trap');
    if (edgeFilter === 'traps') return unifiedEdges.filter((e) => e.kind === 'trap');
    return unifiedEdges;
  }, [unifiedEdges, edgeFilter]);

  // Run live DuckDB proof automatically when an edge is clicked
  useEffect(() => {
    if (!selection || selection.kind !== 'edge' || !canRunQueries) {
      setEdgeProof(null);
      return;
    }
    let cancelled = false;
    setLoadingProof(true);
    setEdgeProof(null);
    const e = selection.edge;
    void testJoinEdgeLive(e.sourceTable, e.sourceCol, e.targetTable, e.targetCol)
      .then((res) => {
        if (!cancelled) setEdgeProof(res);
      })
      .catch(() => {
        if (!cancelled) setEdgeProof(null);
      })
      .finally(() => {
        if (!cancelled) setLoadingProof(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selection, canRunQueries]);

  const positions = useMemo(
    () => computeLayout(schema.tables, visibleUnifiedEdges, layoutDir, compactCols),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [schema.tables, visibleUnifiedEdges, layoutDir, compactCols, layoutNonce],
  );

  // Neighbor highlighting for selected table or edge
  const { selectedTables, neighborTables, connectedColsByTable, relationCountByTable } =
    useMemo(() => {
      const sel = new Set<string>();
      const nbr = new Set<string>();
      const colsMap = new Map<string, Set<string>>();
      const relCount = new Map<string, number>();

      for (const e of visibleUnifiedEdges) {
        relCount.set(e.sourceTable, (relCount.get(e.sourceTable) || 0) + 1);
        relCount.set(e.targetTable, (relCount.get(e.targetTable) || 0) + 1);
        if (!colsMap.has(e.sourceTable)) colsMap.set(e.sourceTable, new Set());
        if (!colsMap.has(e.targetTable)) colsMap.set(e.targetTable, new Set());
        colsMap.get(e.sourceTable)!.add(e.sourceCol.toLowerCase());
        colsMap.get(e.targetTable)!.add(e.targetCol.toLowerCase());
      }

      if (selection?.kind === 'table') {
        sel.add(selection.tableName);
        for (const e of visibleUnifiedEdges) {
          if (e.sourceTable === selection.tableName) nbr.add(e.targetTable);
          if (e.targetTable === selection.tableName) nbr.add(e.sourceTable);
        }
      } else if (selection?.kind === 'edge') {
        sel.add(selection.edge.sourceTable);
        sel.add(selection.edge.targetTable);
      }

      return {
        selectedTables: sel,
        neighborTables: nbr,
        connectedColsByTable: colsMap,
        relationCountByTable: relCount,
      };
    }, [selection, visibleUnifiedEdges]);

  const computedNodes = useMemo<Node<MapTableNodeData>[]>(() => {
    const q = searchQuery.trim().toLowerCase();
    const hasSelection = selectedTables.size > 0;

    return schema.tables.map((t, idx) => {
      const pos = positions.get(t.name) || {
        x: (idx % 2) * 320 + 24,
        y: Math.floor(idx / 2) * 260 + 24,
        width: 264,
        height: 220,
      };
      const matchesSearch =
        !q ||
        t.name.toLowerCase().includes(q) ||
        t.columns.some((c) => c.name.toLowerCase().includes(q));
      const isSelected = selectedTables.has(t.name);
      const isNeighbor = neighborTables.has(t.name);
      const dimmed =
        (Boolean(q) && !matchesSearch) || (hasSelection && !isSelected && !isNeighbor);

      return {
        id: t.name,
        type: 'tableCard',
        position: { x: pos.x, y: pos.y },
        data: {
          table: t,
          compact: compactCols,
          layoutDir,
          isSelected,
          isNeighbor,
          dimmed,
          connectedCols: connectedColsByTable.get(t.name) || new Set<string>(),
          relationCount: relationCountByTable.get(t.name) || 0,
        },
      };
    });
  }, [
    schema.tables,
    positions,
    searchQuery,
    selectedTables,
    neighborTables,
    compactCols,
    layoutDir,
    connectedColsByTable,
    relationCountByTable,
  ]);

  const computedEdges = useMemo<Edge[]>(() => {
    const hasSelection = selectedTables.size > 0;
    return visibleUnifiedEdges.map((e) => {
      const isSelectedEdge = selection?.kind === 'edge' && selection.edge.id === e.id;
      const touchesSelection =
        selectedTables.has(e.sourceTable) || selectedTables.has(e.targetTable);
      const dimmed = hasSelection && !isSelectedEdge && !touchesSelection;

      const isTrap = e.kind === 'trap';
      const isDeclared = e.kind === 'declared';
      const stroke = isTrap
        ? '#E11D48'
        : isDeclared
          ? '#10B981'
          : e.kind === 'verified-overlap'
            ? '#2563EB'
            : '#6366F1';

      const compactLabel = isTrap
        ? `TRAP · ${e.sourceCol}`
        : e.overlapPct !== undefined
          ? `${e.sourceCol} = ${e.targetCol} · ${e.cardinality} (${e.overlapPct}%)`
          : `${e.sourceCol} = ${e.targetCol}`;

      return {
        id: e.id,
        source: e.sourceTable,
        target: e.targetTable,
        type: 'smoothstep',
        label: compactLabel,
        animated: isSelectedEdge || isTrap,
        style: {
          stroke,
          strokeWidth: isSelectedEdge ? 3 : isTrap ? 2.2 : 2,
          strokeDasharray: isDeclared ? undefined : isTrap ? '5 4' : '6 4',
          opacity: dimmed ? 0.16 : 0.95,
          cursor: 'pointer',
        },
        labelStyle: {
          fill: isTrap ? (dark ? '#FDA4AF' : '#BE123C') : dark ? '#F8FAFC' : '#0F172A',
          fontFamily: 'JetBrains Mono, monospace',
          fontSize: 10.5,
          fontWeight: 600,
          cursor: 'pointer',
        },
        labelBgStyle: {
          fill: isTrap
            ? dark
              ? '#4C0519'
              : '#FFF1F2'
            : dark
              ? '#0F172A'
              : '#FFFFFF',
          fillOpacity: dimmed ? 0.2 : 0.96,
          stroke: isSelectedEdge ? '#2563EB' : stroke,
          strokeWidth: isSelectedEdge ? 1.5 : 1,
        },
        labelBgPadding: [8, 4],
        labelBgBorderRadius: 6,
        markerEnd: {
          type: MarkerType.ArrowClosed,
          color: stroke,
          width: 15,
          height: 15,
        },
        data: { relation: e },
      };
    });
  }, [visibleUnifiedEdges, selection, selectedTables, dark]);

  const [nodes, setNodes, onNodesChange] = useNodesState(computedNodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState(computedEdges);

  useEffect(() => {
    setNodes(computedNodes);
  }, [computedNodes, setNodes]);

  useEffect(() => {
    setEdges(computedEdges);
  }, [computedEdges, setEdges]);

  const handleNodeClick = useCallback((_evt: React.MouseEvent, node: Node) => {
    setSelection({ kind: 'table', tableName: node.id });
  }, []);

  const handleEdgeClick = useCallback((_evt: React.MouseEvent, edge: Edge) => {
    const rel = (edge.data as { relation?: UnifiedRelationEdge } | undefined)?.relation;
    if (rel) setSelection({ kind: 'edge', edge: rel });
  }, []);

  const handlePaneClick = useCallback(() => {
    setSelection(null);
  }, []);

  const selectedTableObj = useMemo(() => {
    if (!selection || selection.kind !== 'table') return null;
    return schema.tables.find((t) => t.name === selection.tableName) || null;
  }, [selection, schema.tables]);

  const selectedTableEdges = useMemo(() => {
    if (!selectedTableObj) return [];
    return unifiedEdges.filter(
      (e) => e.sourceTable === selectedTableObj.name || e.targetTable === selectedTableObj.name,
    );
  }, [selectedTableObj, unifiedEdges]);

  const trapCount = useMemo(
    () => unifiedEdges.filter((e) => e.kind === 'trap').length,
    [unifiedEdges],
  );
  const safeCount = unifiedEdges.length - trapCount;

  const canvasBg = dark ? '#0B1120' : '#F8FAFC';
  const gridDotColor = dark ? '#1E293B' : '#CBD5E1';

  const inspectorContent = selection ? (
    selection.kind === 'table' && selectedTableObj ? (
      <div className="space-y-4">
        <div className="flex items-start justify-between gap-2 pb-3 border-b border-[var(--border)]">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Table2 className="w-4 h-4 text-[var(--accent-text)] shrink-0" />
              <h3 className="font-mono text-[14.5px] font-bold text-[var(--fg)] truncate">
                {selectedTableObj.name}
              </h3>
            </div>
            <p className="mt-1 text-[12px] text-[var(--muted)] font-mono tabular-nums">
              {typeof selectedTableObj.rowCountHint === 'number'
                ? `${selectedTableObj.rowCountHint.toLocaleString()} rows · `
                : ''}
              {selectedTableObj.columns.length} cols · {selectedTableEdges.length} links
            </p>
          </div>
          <button
            type="button"
            onClick={() => setSelection(null)}
            aria-label="Close inspector"
            className="cursor-pointer h-9 w-9 inline-flex items-center justify-center rounded-lg text-[var(--muted)] hover:text-[var(--fg)] hover:bg-[var(--surface-alt)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 1-Click Quick Actions */}
        {canRunQueries && (
          <div className="grid grid-cols-2 gap-2">
            {onExploreTable && (
              <button
                type="button"
                onClick={() => {
                  setFullscreen(false);
                  onExploreTable(selectedTableObj.name);
                }}
                className="cursor-pointer min-h-[38px] px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg)] text-[12px] font-medium text-[var(--fg)] hover:border-[var(--accent)] inline-flex items-center justify-center gap-1.5"
              >
                <Table2 className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                <span>Explore Data</span>
              </button>
            )}
            {onChartTable && (
              <button
                type="button"
                onClick={() => {
                  setFullscreen(false);
                  onChartTable(selectedTableObj.name);
                }}
                className="cursor-pointer min-h-[38px] px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg)] text-[12px] font-medium text-[var(--fg)] hover:border-[var(--accent)] inline-flex items-center justify-center gap-1.5"
              >
                <BarChart3 className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                <span>Build Charts</span>
              </button>
            )}
            {onDiffTable && schema.tables.length >= 2 && (
              <button
                type="button"
                onClick={() => {
                  setFullscreen(false);
                  onDiffTable(selectedTableObj.name);
                }}
                className="cursor-pointer min-h-[38px] px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg)] text-[12px] font-medium text-[var(--fg)] hover:border-[var(--accent)] inline-flex items-center justify-center gap-1.5 col-span-2"
              >
                <GitCompareArrows className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                <span>Compare in Diff</span>
              </button>
            )}
          </div>
        )}

        {/* Connected Relationships */}
        {selectedTableEdges.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-[12px] font-semibold text-[var(--fg)]">
              Connected Relationships ({selectedTableEdges.length})
            </div>
            <div className="space-y-1.5">
              {selectedTableEdges.map((edge) => (
                <button
                  key={edge.id}
                  type="button"
                  onClick={() => setSelection({ kind: 'edge', edge })}
                  className={`cursor-pointer w-full text-left px-3 py-2 rounded-lg border transition-colors ${
                    edge.kind === 'trap'
                      ? 'border-rose-300 dark:border-rose-800 bg-rose-50/60 dark:bg-rose-950/25'
                      : 'border-[var(--border)] bg-[var(--bg)]/60 hover:border-[var(--accent)]'
                  }`}
                >
                  <div className="font-mono text-[11.5px] font-semibold text-[var(--fg)] truncate">
                    {edge.sourceTable}.{edge.sourceCol} ↔ {edge.targetTable}.{edge.targetCol}
                  </div>
                  <div className="mt-0.5 text-[11px] font-mono text-[var(--muted)] flex items-center gap-2">
                    <span
                      className={
                        edge.kind === 'trap'
                          ? 'text-rose-600 dark:text-rose-400 font-semibold'
                          : 'text-emerald-600 dark:text-emerald-400 font-semibold'
                      }
                    >
                      {edge.cardinality || 'Link'}
                    </span>
                    {edge.overlapPct !== undefined && <span>· {edge.overlapPct}% match</span>}
                    <span className="ml-auto text-[var(--accent-text)]">Inspect →</span>
                  </div>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Columns List */}
        <div className="space-y-1.5">
          <div className="text-[12px] font-semibold text-[var(--fg)]">
            Columns ({selectedTableObj.columns.length})
          </div>
          <div className="border border-[var(--border)] rounded-lg divide-y divide-[var(--border)]/60 overflow-hidden">
            {selectedTableObj.columns.map((col) => (
              <div
                key={col.name}
                className="px-3 py-2 bg-[var(--bg)]/40 flex items-start justify-between gap-2 text-[12px]"
              >
                <div className="min-w-0">
                  <div className="font-mono font-medium text-[var(--fg)] truncate flex items-center gap-1.5">
                    <span>{col.name}</span>
                    {(col.isPrimaryKey || col.role === 'pk') && (
                      <span className="text-[10px] font-semibold text-emerald-600 dark:text-emerald-400">
                        PK
                      </span>
                    )}
                    {col.role === 'fk' && (
                      <span className="text-[10px] font-semibold text-[var(--accent-text)]">
                        FK
                      </span>
                    )}
                  </div>
                  {col.sampleValues && col.sampleValues.length > 0 && (
                    <div className="text-[11px] font-mono text-[var(--muted)] truncate mt-0.5">
                      {col.sampleValues.slice(0, 3).join(' · ')}
                    </div>
                  )}
                </div>
                <span className="font-mono text-[10.5px] text-[var(--muted)] shrink-0">
                  {shortSqlType(col.rawType)}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    ) : selection.kind === 'edge' ? (
      <div className="space-y-4">
        <div className="flex items-start justify-between gap-2 pb-3 border-b border-[var(--border)]">
          <div className="flex items-start gap-2 min-w-0">
            {selection.edge.kind === 'trap' ? (
              <AlertTriangle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
            ) : (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
            )}
            <div className="min-w-0">
              <h3 className="font-mono text-[13px] font-bold text-[var(--fg)] break-all">
                {selection.edge.sourceTable}.{selection.edge.sourceCol} ↔{' '}
                {selection.edge.targetTable}.{selection.edge.targetCol}
              </h3>
              <p className="mt-1 text-[12px] text-[var(--muted)]">
                {selection.edge.cardinality || 'Relationship'}
                {selection.edge.overlapPct !== undefined
                  ? ` · ${selection.edge.overlapPct}% value overlap`
                  : ''}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setSelection(null)}
            aria-label="Close inspector"
            className="cursor-pointer h-9 w-9 inline-flex items-center justify-center rounded-lg text-[var(--muted)] hover:text-[var(--fg)] hover:bg-[var(--surface-alt)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <p className="text-[12.5px] text-[var(--muted)] leading-relaxed">{selection.edge.reason}</p>

        {/* Live DuckDB Join Cardinality Proof */}
        {canRunQueries && (
          <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)]/70 p-3 space-y-2.5">
            <div className="text-[11.5px] font-semibold text-[var(--fg)] flex items-center justify-between">
              <span>Live DuckDB Join Proof</span>
              {loadingProof && <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent)]" />}
            </div>
            {edgeProof ? (
              <>
                <div className="grid grid-cols-3 gap-2 font-mono tabular-nums">
                  <div className="p-2 rounded-md bg-[var(--surface)] border border-[var(--border)]">
                    <div className="text-[10px] text-[var(--muted)] truncate">
                      {edgeProof.sourceTable}
                    </div>
                    <div className="text-[13.5px] font-bold text-[var(--fg)]">
                      {edgeProof.sourceRows.toLocaleString()}
                    </div>
                  </div>
                  <div className="p-2 rounded-md bg-[var(--surface)] border border-[var(--border)]">
                    <div className="text-[10px] text-[var(--muted)] truncate">
                      {edgeProof.targetTable}
                    </div>
                    <div className="text-[13.5px] font-bold text-[var(--fg)]">
                      {edgeProof.targetRows.toLocaleString()}
                    </div>
                  </div>
                  <div className="p-2 rounded-md bg-[var(--surface)] border border-[var(--border)]">
                    <div className="text-[10px] text-[var(--muted)]">Joined</div>
                    <div
                      className={`text-[13.5px] font-bold ${
                        edgeProof.verdict === 'fan-out'
                          ? 'text-rose-600 dark:text-rose-400'
                          : 'text-emerald-600 dark:text-emerald-400'
                      }`}
                    >
                      {edgeProof.joinedRows.toLocaleString()}
                    </div>
                  </div>
                </div>
                <div className="text-[11.5px] font-mono tabular-nums text-[var(--muted)] flex flex-wrap gap-x-3 gap-y-1">
                  <span>
                    Verdict:{' '}
                    <strong
                      className={
                        edgeProof.verdict === 'fan-out'
                          ? 'text-rose-600 dark:text-rose-400'
                          : 'text-emerald-600 dark:text-emerald-400'
                      }
                    >
                      {edgeProof.verdict === 'fan-out'
                        ? `FAN-OUT (${edgeProof.fanOutMultiplier}×)`
                        : edgeProof.verdict === 'empty'
                          ? '0 MATCHES'
                          : 'SAFE JOIN'}
                    </strong>
                  </span>
                  {edgeProof.unmatchedSource > 0 && (
                    <span className="text-amber-700 dark:text-amber-400">
                      {edgeProof.unmatchedSource} left #N/A
                    </span>
                  )}
                  {edgeProof.unmatchedTarget > 0 && (
                    <span>{edgeProof.unmatchedTarget} right unmatched</span>
                  )}
                </div>
              </>
            ) : !loadingProof ? (
              <div className="text-[12px] text-[var(--muted)]">
                Could not compute live proof for this edge.
              </div>
            ) : null}
          </div>
        )}

        {/* SQL Snippet */}
        <pre className="p-3 rounded-lg border border-[var(--border)] bg-[var(--code-bg)] font-mono text-[11px] leading-relaxed text-[var(--fg)] overflow-x-auto whitespace-pre-wrap">
          {`SELECT a.*, b.*\nFROM "${selection.edge.sourceTable}" a\nLEFT JOIN "${selection.edge.targetTable}" b\n  ON a."${selection.edge.sourceCol}" = b."${selection.edge.targetCol}"\nLIMIT 50;`}
        </pre>

        {/* 1-Click Actions */}
        <div className="space-y-2">
          {onLoadInLookup && canRunQueries && (
            <button
              type="button"
              onClick={() => {
                setFullscreen(false);
                onLoadInLookup({
                  leftTable: selection.edge.sourceTable,
                  rightTable: selection.edge.targetTable,
                  leftKey: selection.edge.sourceCol,
                  rightKey: selection.edge.targetCol,
                });
              }}
              className="cursor-pointer w-full min-h-[42px] px-4 rounded-lg bg-[var(--accent)] text-white text-[13px] font-semibold hover:brightness-105 inline-flex items-center justify-center gap-2"
            >
              <Merge className="w-4 h-4" />
              <span>Load in VLOOKUP / XLOOKUP</span>
            </button>
          )}
          {onOpenSqlInLab && (
            <button
              type="button"
              onClick={() => {
                setFullscreen(false);
                onOpenSqlInLab(
                  `SELECT a.*, b.*\nFROM "${selection.edge.sourceTable}" a\nLEFT JOIN "${selection.edge.targetTable}" b\n  ON a."${selection.edge.sourceCol}" = b."${selection.edge.targetCol}"\nLIMIT 50;`,
                );
              }}
              className="cursor-pointer w-full min-h-[40px] px-4 rounded-lg border border-[var(--border-strong)] bg-[var(--bg)] text-[12.5px] font-medium text-[var(--fg)] hover:border-[var(--accent)] inline-flex items-center justify-center gap-2"
            >
              <Terminal className="w-3.5 h-3.5 text-[var(--accent-text)]" />
              <span>Open SQL in Query Lab</span>
            </button>
          )}
        </div>
      </div>
    ) : null
  ) : null;

  const mapShell = (
    <div
      className={
        fullscreen
          ? 'fixed inset-0 z-[100] bg-[var(--surface)] flex flex-col'
          : 'border border-[var(--border)] bg-[var(--surface)] rounded-xl overflow-hidden flex flex-col'
      }
    >
      {/* Concise Single-Line Header Toolbar */}
      <div className="px-3 sm:px-4 py-2.5 border-b border-[var(--border)] flex flex-wrap items-center justify-between gap-2 shrink-0 bg-[var(--surface)]">
        <div className="flex items-center gap-2 flex-1 min-w-[160px] max-w-[300px]">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[var(--muted)]" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search tables or keys…"
              className="h-9 w-full pl-8 pr-2.5 rounded-lg border border-[var(--border)] bg-[var(--bg)] text-[12.5px] text-[var(--fg)] placeholder:text-[var(--muted)] focus:border-[var(--accent)] focus:outline-none"
            />
          </div>
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
          {/* Clean Segmented Link Filter */}
          <div className="inline-flex items-center p-0.5 rounded-lg bg-[var(--surface-alt)] border border-[var(--border)] shrink-0">
            {(
              [
                { id: 'all', label: `All (${unifiedEdges.length})` },
                { id: 'safe', label: `Safe (${safeCount})` },
                { id: 'traps', label: `Traps (${trapCount})` },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setEdgeFilter(opt.id)}
                className={`cursor-pointer h-8 px-2.5 rounded-md text-[11.5px] font-medium whitespace-nowrap transition-colors ${
                  edgeFilter === opt.id
                    ? 'bg-[var(--surface)] text-[var(--fg)] shadow-2xs'
                    : 'text-[var(--muted)] hover:text-[var(--fg)]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setCompactCols((v) => !v)}
            title={compactCols ? 'Show all columns on cards' : 'Show compact key columns'}
            className={`cursor-pointer h-9 px-2.5 rounded-lg border text-[12px] font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
              !compactCols
                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                : 'border-[var(--border)] bg-[var(--bg)] text-[var(--fg)] hover:border-[var(--border-strong)]'
            }`}
          >
            <Columns3 className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">{compactCols ? 'All Cols' : 'Compact'}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              downloadDiagramSvg(schema.tables, visibleUnifiedEdges, positions, dark);
              onToast?.('Exported Relationship Map as SVG.', 'success');
            }}
            title="Download diagram as SVG"
            className="cursor-pointer h-9 px-2.5 rounded-lg border border-[var(--border)] bg-[var(--bg)] text-[12px] font-medium text-[var(--fg)] hover:border-[var(--accent)] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">SVG</span>
          </button>

          <button
            type="button"
            onClick={() => setFullscreen((v) => !v)}
            title={fullscreen ? 'Exit fullscreen' : 'Expand map fullscreen'}
            className="cursor-pointer h-9 px-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] text-[12px] font-medium text-[var(--fg)] hover:border-[var(--accent)] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            {fullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Expand className="w-3.5 h-3.5" />}
            <span className="hidden sm:inline">{fullscreen ? 'Exit' : 'Expand'}</span>
          </button>
        </div>
      </div>

      {/* Quick Jump Strip + Compact Inline Legend */}
      <div className="px-3 sm:px-4 py-2 border-b border-[var(--border)] bg-[var(--bg)]/60 flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar min-w-0">
          {schema.tables.map((t) => {
            const active = selection?.kind === 'table' && selection.tableName === t.name;
            return (
              <button
                key={t.name}
                type="button"
                onClick={() => {
                  setSelection({ kind: 'table', tableName: t.name });
                  setFocusTableId({ id: t.name, nonce: Date.now() });
                }}
                className={`cursor-pointer h-7 px-2.5 rounded-md border font-mono text-[11.5px] whitespace-nowrap shrink-0 transition-colors ${
                  active
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)] font-semibold'
                    : 'border-[var(--border)] bg-[var(--surface)] text-[var(--fg)] hover:border-[var(--accent)]'
                }`}
              >
                {t.name}
              </button>
            );
          })}
        </div>

        <div className="hidden lg:flex items-center gap-3 text-[11px] text-[var(--muted)] shrink-0">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3.5 h-[2px] bg-emerald-500 inline-block" />
            <span>FK</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3.5 h-0 border-t-2 border-dashed border-blue-600 inline-block" />
            <span>Overlap</span>
          </span>
          <span className="inline-flex items-center gap-1.5 text-rose-600 dark:text-rose-400">
            <span className="w-3.5 h-0 border-t-2 border-dashed border-rose-600 inline-block" />
            <span>Fan-Out Trap</span>
          </span>
        </div>
      </div>

      {/* Main Interactive Canvas + Docked Desktop Inspector */}
      <div
        className={
          fullscreen
            ? 'flex-1 min-h-0 flex relative'
            : 'flex flex-col lg:flex-row relative'
        }
      >
        {/* EXPLICIT DEFINITE-HEIGHT WRAPPER so React Flow NEVER computes 0px height on mobile */}
        <div
          ref={canvasRef}
          className={
            fullscreen
              ? 'flex-1 min-w-0 h-full relative'
              : 'w-full lg:flex-1 lg:min-w-0 h-[56dvh] min-h-[380px] max-h-[600px] sm:h-[540px] lg:h-[600px] relative'
          }
          style={{ backgroundColor: canvasBg }}
        >
          <ReactFlow
            className="w-full h-full"
            style={
              {
                width: '100%',
                height: '100%',
                backgroundColor: canvasBg,
                colorScheme: dark ? 'dark' : 'light',
                '--xy-background-color': canvasBg,
                '--xy-background-color-props': canvasBg,
              } as React.CSSProperties
            }
            nodes={nodes}
            edges={edges}
            nodeTypes={NODE_TYPES}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onNodeClick={handleNodeClick}
            onEdgeClick={handleEdgeClick}
            onPaneClick={handlePaneClick}
            fitView
            fitViewOptions={{ padding: 0.16, minZoom: 0.2, maxZoom: 1.05 }}
            minZoom={0.18}
            maxZoom={2.4}
            zoomOnPinch
            zoomOnScroll
            panOnDrag
            nodesDraggable
            elementsSelectable
            proOptions={{ hideAttribution: true }}
          >
            <Background
              variant={BackgroundVariant.Dots}
              gap={20}
              size={1.2}
              color={gridDotColor}
              bgColor={canvasBg}
            />

            {showMiniMap && (
              <MiniMap
                pannable
                zoomable
                position="bottom-left"
                nodeColor={dark ? '#334155' : '#94A3B8'}
                maskColor={dark ? 'rgba(15, 23, 42, 0.72)' : 'rgba(241, 245, 249, 0.72)'}
                className="!bg-[var(--surface)] !border !border-[var(--border-strong)] !rounded-lg !shadow-sm !m-3"
              />
            )}

            <CanvasZoomHud
              containerRef={canvasRef}
              fitTriggerKey={`${schema.tables.length}-${visibleUnifiedEdges.length}-${layoutDir}-${compactCols}-${fullscreen}-${layoutNonce}`}
              focusTableId={focusTableId}
              layoutDir={layoutDir}
              showMiniMap={showMiniMap}
              onToggleLayoutDir={() => setLayoutDir((d) => (d === 'LR' ? 'TB' : 'LR'))}
              onToggleMiniMap={() => setShowMiniMap((v) => !v)}
              onResetAll={() => {
                setSelection(null);
                setSearchQuery('');
                setEdgeFilter('all');
                setLayoutNonce((n) => n + 1);
              }}
            />
          </ReactFlow>

          {/* Subtle Hint Chip (top-left) */}
          {!selection && (
            <div className="pointer-events-none absolute top-3 left-3 z-10 px-2.5 py-1 rounded-md border border-[var(--border)] bg-[var(--surface)]/90 backdrop-blur-xs text-[11px] text-[var(--muted)]">
              Tap any table or line to inspect · Pinch or scroll to zoom
            </div>
          )}
        </div>

        {/* Desktop Docked Right-Hand Inspector */}
        {selection && (
          <aside className="hidden lg:block w-[330px] shrink-0 border-l border-[var(--border)] bg-[var(--surface)] p-4 overflow-y-auto sidebar-scroll max-h-[600px]">
            {inspectorContent}
          </aside>
        )}
      </div>
    </div>
  );

  return (
    <>
      {fullscreen && typeof document !== 'undefined'
        ? createPortal(mapShell, document.body)
        : mapShell}

      {/* Mobile Portaled Inspector Sheet (<lg) */}
      {selection &&
        typeof document !== 'undefined' &&
        createPortal(
          <div className="lg:hidden fixed inset-0 z-[110] flex flex-col justify-end">
            <div
              className="fixed inset-0 bg-black/50 backdrop-blur-[1px]"
              onClick={() => setSelection(null)}
              aria-hidden="true"
            />
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Map item inspector"
              className="relative z-10 max-h-[82dvh] bg-[var(--surface)] rounded-t-2xl border-t border-[var(--border-strong)] shadow-2xl flex flex-col sheet-up pb-safe"
            >
              <div className="pt-2.5 pb-1 flex justify-center shrink-0">
                <div className="w-10 h-1 rounded-full bg-[var(--border-strong)]" />
              </div>
              <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-4">
                {inspectorContent}
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}

export function RelationshipMapView(props: RelationshipMapViewProps) {
  return (
    <ReactFlowProvider>
      <RelationshipMapInner {...props} />
    </ReactFlowProvider>
  );
}

export default RelationshipMapView;
