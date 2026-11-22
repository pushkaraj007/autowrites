import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dagre from '@dagrejs/dagre';
import {
  Background,
  Controls,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import {
  AlertTriangle,
  ArrowRight,
  BarChart3,
  CheckCircle2,
  ChevronRight,
  Eye,
  FileText,
  GitBranch,
  LayoutGrid,
  Maximize2,
  Plus,
  Search,
  ShieldAlert,
  ShieldCheck,
  Table2,
  Terminal,
  Upload,
  X,
} from 'lucide-react';
import type {
  AnalyzedColumn,
  AnalyzedSchema,
  AnalyzedTable,
  QueryPlan,
  SchemaJoinEdge,
  SchemaTrapWarning,
} from '../../engine/types.ts';

interface TableNodeData extends Record<string, unknown> {
  table: AnalyzedTable;
  isSelectedInPlan: boolean;
  isInspected: boolean;
  dimmed: boolean;
  keptColumns: Set<string>;
  focusPlan: boolean;
  onAddTableNickname: (tableName: string, nickname: string) => void;
  onRemoveTableNickname: (tableName: string, nickname: string) => void;
}

type InspectTarget =
  | { kind: 'edge'; edge: SchemaJoinEdge }
  | { kind: 'trap'; trap: SchemaTrapWarning }
  | { kind: 'table'; tableName: string };

function getColumnTag(col: AnalyzedColumn): { label: string; className: string } | null {
  switch (col.role) {
    case 'pk':
      return { label: 'PK', className: 'text-emerald-600 dark:text-emerald-400' };
    case 'fk':
      return { label: 'FK', className: 'text-sky-600 dark:text-sky-400' };
    case 'money':
      return { label: 'Money', className: 'text-amber-600 dark:text-amber-400' };
    case 'text_date_warning':
      return { label: 'Text-Date', className: 'text-rose-600 dark:text-rose-400' };
    case 'date':
      return { label: 'Date', className: 'text-violet-600 dark:text-violet-400' };
    case 'enum':
      return { label: 'Enum', className: 'text-[var(--accent-text)]' };
    default:
      return null;
  }
}

function getTableRoleMeta(role: AnalyzedTable['role']): {
  label: string;
  textClass: string;
  topBarClass: string;
} {
  switch (role) {
    case 'master':
      return {
        label: 'Master',
        textClass: 'text-emerald-700 dark:text-emerald-400',
        topBarClass: 'bg-emerald-500',
      };
    case 'fact':
      return {
        label: 'Event / Fact',
        textClass: 'text-[var(--accent-text)]',
        topBarClass: 'bg-[var(--accent)]',
      };
    case 'shadow':
      return {
        label: 'Shadow History',
        textClass: 'text-rose-600 dark:text-rose-400',
        topBarClass: 'bg-rose-500',
      };
    default:
      return {
        label: 'Reference',
        textClass: 'text-[var(--muted)]',
        topBarClass: 'bg-[var(--border-strong)]',
      };
  }
}

function buildTrapSqlGuide(
  trapOrEdge: { kind: 'edge'; edge: SchemaJoinEdge } | { kind: 'trap'; trap: SchemaTrapWarning },
  schema: AnalyzedSchema,
): {
  headline: string;
  whyDangerous: string;
  riskySql: string;
  safeSql: string;
  sandboxSql: string;
  affectedTables: string[];
} {
  if (trapOrEdge.kind === 'edge') {
    const e = trapOrEdge.edge;
    if (e.kind === 'trap') {
      const safeEdge = schema.edges.find(
        (cand) =>
          cand.kind !== 'trap' &&
          ((cand.sourceTable === e.sourceTable && cand.targetTable === e.targetTable) ||
            (cand.sourceTable === e.targetTable && cand.targetTable === e.sourceTable)),
      );
      const joinCol = safeEdge ? `${safeEdge.sourceColumn} = ${safeEdge.targetColumn}` : 'primary_key_id';
      const riskySql = `-- Fan-out trap: joining on non-unique ${e.sourceColumn} multiplies rows\nSELECT a.*, b.*\nFROM ${e.sourceTable} a\nJOIN ${e.targetTable} b\n  ON a.${e.sourceColumn} = b.${e.targetColumn};`;
      const safeSql = safeEdge
        ? `-- Safe 1:N join using verified key\nSELECT a.*, b.*\nFROM ${safeEdge.sourceTable} a\nJOIN ${safeEdge.targetTable} b\n  ON a.${safeEdge.sourceColumn} = b.${safeEdge.targetColumn};`
        : `-- Safe pattern: pre-aggregate before joining on a unique key\nSELECT * FROM ${e.sourceTable} /* join on ${joinCol} */;`;
      const sandboxSql =
        e.sourceColumn.toUpperCase() === 'REGION' &&
        (e.sourceTable === 'INV_MST' || e.targetTable === 'INV_MST')
          ? `-- Fan-out trap demo: joining on REGION silently multiplies SUM(AMT_GRS)\nSELECT i.INV_NM, SUM(t.AMT_GRS) AS inflated_total\nFROM INV_MST i\nJOIN TXN_HIST t ON i.REGION = t.REGION\nGROUP BY i.INV_NM;`
          : riskySql;

      return {
        headline: `Fan-out join trap on ${e.sourceColumn}`,
        whyDangerous: e.reason,
        riskySql,
        safeSql,
        sandboxSql,
        affectedTables: [e.sourceTable, e.targetTable],
      };
    }

    const sqlSnippet = `SELECT a.*, b.*\nFROM ${e.sourceTable} a\nJOIN ${e.targetTable} b\n  ON a.${e.sourceColumn} = b.${e.targetColumn}\nLIMIT 25;`;
    return {
      headline:
        e.kind === 'declared'
          ? `Verified Foreign Key (${e.sourceTable}.${e.sourceColumn} → ${e.targetTable}.${e.targetColumn})`
          : `Inferred Key Match (${e.sourceTable}.${e.sourceColumn} → ${e.targetTable}.${e.targetColumn})`,
      whyDangerous: e.reason,
      riskySql: '',
      safeSql: sqlSnippet,
      sandboxSql: sqlSnippet,
      affectedTables: [e.sourceTable, e.targetTable],
    };
  }

  const t = trapOrEdge.trap;
  const primaryTbl = t.tables[0] || 'TXN_HIST';
  const secondTbl = t.tables[1] || 'INV_MST';

  if (t.kind === 'shadow-table') {
    const riskySql = `-- Double-counts records that changed over time\nSELECT COUNT(*) FROM ${primaryTbl};`;
    const safeSql = `-- Query the active master table instead\nSELECT COUNT(*) FROM ${secondTbl};`;
    return {
      headline: t.title,
      whyDangerous: `${t.detail} Because historical snapshots keep older rows for the same entity, summing or counting against ${primaryTbl} double-counts anyone whose profile changed.`,
      riskySql,
      safeSql,
      sandboxSql: `-- Compare shadow history rows vs active master rows\nSELECT '${primaryTbl} (shadow)' AS source, COUNT(*) AS row_cnt FROM ${primaryTbl}\nUNION ALL\nSELECT '${secondTbl} (active)' AS source, COUNT(*) AS row_cnt FROM ${secondTbl};`,
      affectedTables: t.tables,
    };
  }

  if (t.kind === 'text-date') {
    const riskySql = `-- Fails or compares lexicographically on VARCHAR(8) dates\nSELECT * FROM ${primaryTbl}\nWHERE DT_TXN >= CURRENT_DATE - INTERVAL 30 DAY;`;
    const safeSql = `-- Parse YYYYMMDD strings explicitly before filtering or grouping\nSELECT SUBSTR(DT_TXN, 1, 4) || '-' || SUBSTR(DT_TXN, 5, 2) AS month,\n       COUNT(*) AS rows_cnt\nFROM ${primaryTbl}\nGROUP BY 1\nORDER BY 1;`;
    return {
      headline: t.title,
      whyDangerous: `${t.detail} Standard date math and DATE_TRUNC calls fail at runtime—or silently mis-sort dates—unless you cast or slice the string format explicitly.`,
      riskySql,
      safeSql,
      sandboxSql: safeSql,
      affectedTables: t.tables,
    };
  }

  const riskySql = `-- Fan-out trap: joining on non-unique shared columns inflates SUM()\nSELECT i.INV_NM, SUM(t.AMT_GRS) AS inflated_total\nFROM ${primaryTbl} i\nJOIN ${secondTbl} t ON i.REGION = t.REGION\nGROUP BY i.INV_NM;`;
  const safeSql = `-- Safe 1:N join on primary/foreign key\nSELECT i.INV_NM, SUM(t.AMT_GRS) AS accurate_total\nFROM INV_MST i\nJOIN TXN_HIST t ON i.INV_ID = t.INV_ID\nGROUP BY i.INV_NM\nORDER BY accurate_total DESC;`;
  return {
    headline: t.title,
    whyDangerous: `${t.detail} SQL will not throw an error—it quietly multiplies every matching row and returns inflated totals.`,
    riskySql,
    safeSql,
    sandboxSql: riskySql,
    affectedTables: t.tables,
  };
}

function TableCardNode({ data }: NodeProps<Node<TableNodeData>>) {
  const {
    table,
    isSelectedInPlan,
    isInspected,
    dimmed,
    keptColumns,
    focusPlan,
    onAddTableNickname,
    onRemoveTableNickname,
  } = data;

  const [addingNick, setAddingNick] = useState(false);
  const [nickInput, setNickInput] = useState('');
  const roleMeta = getTableRoleMeta(table.role);

  const submitNick = (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const clean = nickInput.trim();
    if (clean) {
      onAddTableNickname(table.name, clean);
      setNickInput('');
      setAddingNick(false);
    }
  };

  return (
    <div
      className={`w-[282px] border rounded-lg bg-[var(--surface)] text-[var(--fg)] transition-opacity duration-200 overflow-hidden shadow-xs ${
        isInspected
          ? 'border-[var(--accent)] ring-2 ring-[var(--accent)]/35'
          : isSelectedInPlan
            ? 'border-[var(--accent)] ring-1 ring-[var(--accent)]/25'
            : table.role === 'shadow'
              ? 'border-rose-500/45'
              : 'border-[var(--border-strong)]'
      } ${dimmed ? 'opacity-25' : 'opacity-100'}`}
    >
      {/* Clean 2px top role hairline bar */}
      <div className={`h-[2px] w-full ${roleMeta.topBarClass}`} />

      <Handle
        type="target"
        position={Position.Left}
        className="!w-2.5 !h-2.5 !bg-[var(--muted)] !border-2 !border-[var(--surface)]"
      />
      <Handle
        type="source"
        position={Position.Right}
        className="!w-2.5 !h-2.5 !bg-[var(--accent)] !border-2 !border-[var(--surface)]"
      />

      {/* Table Header */}
      <div className="px-3.5 py-2.5 border-b border-[var(--border)] bg-[var(--bg)]/55 space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="font-mono text-[13px] font-semibold tracking-tight text-[var(--fg)] truncate">
            {table.name}
          </span>
          <span className={`shrink-0 font-sans text-[11px] font-medium ${roleMeta.textClass}`}>
            {roleMeta.label}
          </span>
        </div>

        <div className="font-sans text-[11.5px] text-[var(--muted)] flex items-center justify-between gap-2">
          <span className="truncate">{table.decodedMeaning}</span>
          {table.shadowOf && (
            <span className="font-mono text-[10px] text-rose-600 dark:text-rose-400 shrink-0">
              shadow of {table.shadowOf}
            </span>
          )}
        </div>

        {/* Inline Editable Business Nicknames */}
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          {table.nicknames.map((nick) => (
            <span
              key={nick}
              className="inline-flex items-center gap-1 px-1.5 py-0.5 bg-[var(--surface)] border border-[var(--border)] font-mono text-[10px] text-[var(--fg)] rounded"
            >
              <span>{nick}</span>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onRemoveTableNickname(table.name, nick);
                }}
                className="cursor-pointer text-[var(--muted)] hover:text-rose-500"
                aria-label={`Remove nickname ${nick}`}
              >
                <X className="w-2.5 h-2.5" />
              </button>
            </span>
          ))}

          {addingNick ? (
            <form onSubmit={submitNick} onClick={(e) => e.stopPropagation()} className="inline-flex">
              <input
                type="text"
                autoFocus
                value={nickInput}
                onChange={(e) => setNickInput(e.target.value)}
                onBlur={() => setAddingNick(false)}
                placeholder="e.g. clients"
                className="nodrag w-24 h-5 px-1.5 border border-[var(--accent)] bg-[var(--surface)] font-mono text-[10px] text-[var(--fg)] rounded focus:outline-none"
              />
            </form>
          ) : (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setAddingNick(true);
              }}
              className="nodrag cursor-pointer inline-flex items-center gap-0.5 font-sans text-[11px] text-[var(--muted)] hover:text-[var(--accent-text)]"
            >
              <Plus className="w-3 h-3" />
              <span>nickname</span>
            </button>
          )}
        </div>
      </div>

      {/* Column Rows */}
      <div className="divide-y divide-[var(--border)]/50 max-h-[256px] overflow-y-auto sidebar-scroll">
        {table.columns.map((col) => {
          const tag = getColumnTag(col);
          const isKept = !focusPlan || !isSelectedInPlan || keptColumns.has(col.name);
          return (
            <div
              key={col.name}
              title={`${col.decodedMeaning} (${col.rawType})${col.enumValues ? ` · Allowed: ${col.enumValues.join(', ')}` : ''}`}
              className={`px-3.5 py-1.5 flex items-center justify-between gap-2 text-[11.5px] ${
                isKept ? '' : 'opacity-30 line-through'
              }`}
            >
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="font-mono text-[11.5px] text-[var(--fg)] truncate">
                  {col.name}
                </span>
                {tag && (
                  <span className={`shrink-0 font-mono text-[10px] font-medium ${tag.className}`}>
                    {tag.label}
                  </span>
                )}
              </div>
              <span className="shrink-0 font-mono text-[10px] text-[var(--muted)] truncate max-w-[78px]">
                {col.rawType.replace(/\(.*\)/, '')}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

const NODE_TYPES = { tableCard: TableCardNode };

function computeDagreLayout(
  tables: AnalyzedTable[],
  edges: SchemaJoinEdge[],
): Map<string, { x: number; y: number }> {
  const g = new dagre.graphlib.Graph();
  g.setDefaultEdgeLabel(() => ({}));
  g.setGraph({ rankdir: 'LR', nodesep: 64, ranksep: 124, marginx: 36, marginy: 36 });

  for (const t of tables) {
    const estimatedHeight = Math.min(350, 102 + t.columns.length * 29);
    g.setNode(t.name, { width: 288, height: estimatedHeight });
  }

  for (const e of edges) {
    if (e.kind !== 'trap') {
      g.setEdge(e.sourceTable, e.targetTable);
    }
  }

  dagre.layout(g);

  const positions = new Map<string, { x: number; y: number }>();
  for (const t of tables) {
    const pos = g.node(t.name);
    if (pos) {
      positions.set(t.name, {
        x: Math.round(pos.x - 144),
        y: Math.round(pos.y - Math.min(350, 102 + t.columns.length * 29) / 2),
      });
    }
  }
  return positions;
}

function FitViewFloatingButton() {
  const { fitView } = useReactFlow();
  return (
    <button
      type="button"
      onClick={() => void fitView({ padding: 0.18, maxZoom: 1, duration: 240 })}
      className="cursor-pointer absolute bottom-3 right-3 z-10 inline-flex items-center gap-1.5 min-h-[38px] px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)]/95 backdrop-blur-xs text-[12px] font-medium text-[var(--fg)] hover:border-[var(--accent)] shadow-sm"
    >
      <Maximize2 className="w-3.5 h-3.5 text-[var(--muted)]" />
      <span>Fit view</span>
    </button>
  );
}

/**
 * Re-runs React Flow fitView whenever the canvas container transitions from 0x0
 * (e.g. switching to the mobile "Visual Map" tab) or resizes/resets layout.
 */
function AutoFitCanvas({
  containerRef,
  active,
  triggerKey,
}: {
  containerRef: React.RefObject<HTMLDivElement | null>;
  active: boolean;
  triggerKey: string;
}) {
  const { fitView } = useReactFlow();

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const runFit = () => {
      if (el.clientWidth > 0 && el.clientHeight > 0) {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            void fitView({ padding: 0.18, maxZoom: 0.96, duration: 180 });
          });
        });
      }
    };

    runFit();

    let prevWidth = el.clientWidth;
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect) return;
      if (rect.width > 0 && rect.height > 0 && (prevWidth === 0 || Math.abs(rect.width - prevWidth) > 24)) {
        prevWidth = rect.width;
        runFit();
      } else {
        prevWidth = rect.width;
      }
    });

    observer.observe(el);
    return () => observer.disconnect();
  }, [containerRef, active, triggerKey, fitView]);

  return null;
}

export interface SchemaGraphProps {
  schema: AnalyzedSchema;
  plan: QueryPlan;
  dark: boolean;
  canBuildCharts: boolean;
  bannerDismissed: boolean;
  onDismissBanner: () => void;
  onAddTableNickname: (tableName: string, nickname: string) => void;
  onRemoveTableNickname: (tableName: string, nickname: string) => void;
  onTestSqlInSandbox?: (sql: string) => void;
  onProceedToCharts?: () => void;
  onProceedToSql?: () => void;
  onOpenLoadModal?: () => void;
  heightClass?: string;
}

function SchemaGraphInner({
  schema,
  plan,
  dark,
  canBuildCharts,
  onAddTableNickname,
  onRemoveTableNickname,
  onTestSqlInSandbox,
  onProceedToCharts,
  onProceedToSql,
  onOpenLoadModal,
  heightClass = 'h-[62dvh] min-h-[420px] sm:h-[520px] lg:h-[600px]',
}: SchemaGraphProps) {
  const canvasWrapperRef = useRef<HTMLDivElement | null>(null);
  const [focusPlan, setFocusPlan] = useState(false);
  const [showTraps, setShowTraps] = useState(true);
  const [tableFilter, setTableFilter] = useState('');
  const [inspectTarget, setInspectTarget] = useState<InspectTarget | null>(null);
  const [drawerNickInput, setDrawerNickInput] = useState('');
  const [layoutNonce, setLayoutNonce] = useState(0);
  const [mobileSection, setMobileSection] = useState<'report' | 'map'>('report');

  const selectedTableSet = useMemo(() => new Set(plan.selectedTables), [plan.selectedTables]);
  const activeEdgeIds = useMemo(() => new Set(plan.activeEdges.map((e) => e.id)), [plan.activeEdges]);

  const keptColsByTable = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const ts of plan.tableScores) {
      map.set(ts.tableName, new Set(ts.keptColumns));
    }
    return map;
  }, [plan.tableScores]);

  const inspectedTableNames = useMemo(() => {
    const s = new Set<string>();
    if (!inspectTarget) return s;
    if (inspectTarget.kind === 'table') s.add(inspectTarget.tableName);
    if (inspectTarget.kind === 'edge') {
      s.add(inspectTarget.edge.sourceTable);
      s.add(inspectTarget.edge.targetTable);
    }
    if (inspectTarget.kind === 'trap') {
      for (const t of inspectTarget.trap.tables) s.add(t);
    }
    return s;
  }, [inspectTarget]);

  const positions = useMemo(
    () => computeDagreLayout(schema.tables, schema.edges),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [schema.tables, schema.edges, layoutNonce],
  );

  const computedNodes = useMemo<Node<TableNodeData>[]>(() => {
    const q = tableFilter.trim().toLowerCase();
    return schema.tables.map((t, idx) => {
      const pos = positions.get(t.name) || { x: (idx % 3) * 330, y: Math.floor(idx / 3) * 330 };
      const isPlanTable = selectedTableSet.has(t.name);
      const isInspected = inspectedTableNames.has(t.name);
      const matchesSearch =
        !q ||
        t.name.toLowerCase().includes(q) ||
        t.decodedMeaning.toLowerCase().includes(q) ||
        t.nicknames.some((n) => n.toLowerCase().includes(q)) ||
        t.columns.some((c) => c.name.toLowerCase().includes(q));

      const dimmed = (focusPlan && !isPlanTable) || (Boolean(q) && !matchesSearch);

      return {
        id: t.name,
        type: 'tableCard',
        position: pos,
        data: {
          table: t,
          isSelectedInPlan: isPlanTable,
          isInspected,
          dimmed,
          keptColumns: keptColsByTable.get(t.name) || new Set<string>(),
          focusPlan,
          onAddTableNickname,
          onRemoveTableNickname,
        },
      };
    });
  }, [
    schema.tables,
    positions,
    selectedTableSet,
    inspectedTableNames,
    tableFilter,
    focusPlan,
    keptColsByTable,
    onAddTableNickname,
    onRemoveTableNickname,
  ]);

  const computedEdges = useMemo<Edge[]>(() => {
    return schema.edges
      .filter((e) => (e.kind === 'trap' ? showTraps : true))
      .map((e) => {
        const isActiveInPlan = activeEdgeIds.has(e.id);
        const isTrap = e.kind === 'trap';
        const isDeclared = e.kind === 'declared';

        const stroke = isTrap
          ? '#DC2626'
          : isDeclared
            ? '#16A34A'
            : isActiveInPlan
              ? '#E86F2C'
              : '#2563EB';

        const dimmed =
          focusPlan &&
          !isActiveInPlan &&
          !(isTrap && selectedTableSet.has(e.sourceTable) && selectedTableSet.has(e.targetTable));

        const labelTextColor = isTrap
          ? dark
            ? '#FCA5A5'
            : '#B91C1C'
          : dark
            ? '#F2F0EA'
            : '#181816';

        const labelBgColor = isTrap
          ? dark
            ? '#450A0A'
            : '#FEF2F2'
          : dark
            ? '#181818'
            : '#FFFFFF';

        return {
          id: e.id,
          source: e.sourceTable,
          target: e.targetTable,
          label: isTrap ? `Trap: ${e.sourceColumn}` : `${e.sourceColumn} = ${e.targetColumn}`,
          animated: isActiveInPlan || isTrap,
          style: {
            stroke,
            strokeWidth: isActiveInPlan ? 2.4 : isTrap ? 2 : 1.75,
            strokeDasharray: isDeclared ? undefined : isTrap ? '5 4' : '6 4',
            opacity: dimmed ? 0.14 : 0.94,
          },
          labelStyle: {
            fill: labelTextColor,
            fontFamily: 'JetBrains Mono, monospace',
            fontSize: 10.5,
            fontWeight: 500,
          },
          labelBgStyle: {
            fill: labelBgColor,
            fillOpacity: dimmed ? 0.18 : 0.96,
            stroke: isTrap ? '#EF4444' : dark ? '#363636' : '#D6D3C9',
            strokeWidth: 0.9,
          },
          labelBgPadding: [7, 3.5],
          labelBgBorderRadius: 4,
          markerEnd: {
            type: MarkerType.ArrowClosed,
            color: stroke,
            width: 14,
            height: 14,
          },
          data: { edgeMeta: e },
        };
      });
  }, [schema.edges, showTraps, activeEdgeIds, focusPlan, selectedTableSet, dark]);

  const [nodes, setNodes, onNodesChange] = useNodesState(computedNodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState(computedEdges);

  useEffect(() => {
    setNodes(computedNodes);
  }, [computedNodes, setNodes]);

  useEffect(() => {
    setEdges(computedEdges);
  }, [computedEdges, setEdges]);

  const handleEdgeClick = useCallback((_evt: React.MouseEvent, edge: Edge) => {
    const meta = (edge.data as { edgeMeta?: SchemaJoinEdge } | undefined)?.edgeMeta;
    if (meta) setInspectTarget({ kind: 'edge', edge: meta });
  }, []);

  const handleNodeClick = useCallback((_evt: React.MouseEvent, node: Node) => {
    setInspectTarget({ kind: 'table', tableName: node.id });
    setDrawerNickInput('');
  }, []);

  const inspectedTableObj = useMemo(() => {
    if (!inspectTarget || inspectTarget.kind !== 'table') return null;
    return schema.tables.find((t) => t.name === inspectTarget.tableName) || null;
  }, [inspectTarget, schema.tables]);

  const inspectedTrapGuide = useMemo(() => {
    if (!inspectTarget || inspectTarget.kind === 'table') return null;
    return buildTrapSqlGuide(inspectTarget, schema);
  }, [inspectTarget, schema]);

  const canvasBgColor = dark ? '#101010' : '#F4F2EC';
  const dotColor = dark ? '#262626' : '#D6D3C9';

  const totalColumns = useMemo(
    () => schema.tables.reduce((sum, t) => sum + t.columns.length, 0),
    [schema.tables],
  );
  const safeJoinCount = useMemo(
    () => schema.edges.filter((e) => e.kind !== 'trap').length,
    [schema.edges],
  );

  const inspectorBody = inspectTarget ? (
    inspectTarget.kind === 'table' && inspectedTableObj ? (
      <div className="p-4 space-y-4">
        <div className="flex items-start justify-between gap-2 pb-3 border-b border-[var(--border)]">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Table2 className="w-4 h-4 text-[var(--accent-text)] shrink-0" />
              <h3 className="font-mono text-[14px] font-semibold text-[var(--fg)] truncate">
                {inspectedTableObj.name}
              </h3>
            </div>
            <p className="mt-1 text-[12.5px] text-[var(--muted)]">
              {inspectedTableObj.decodedMeaning} ·{' '}
              {getTableRoleMeta(inspectedTableObj.role).label}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setInspectTarget(null)}
            aria-label="Close inspector drawer"
            className="cursor-pointer min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-md text-[var(--muted)] hover:text-[var(--fg)] hover:bg-[var(--surface-alt)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Business Nicknames */}
        <div className="space-y-2">
          <div className="text-[12px] font-medium text-[var(--fg)]">Business nicknames</div>
          <p className="text-[12px] text-[var(--muted)] leading-relaxed">
            Add everyday words your team uses (like <span className="font-mono">clients</span>) so
            plain-English questions automatically map to{' '}
            <span className="font-mono">{inspectedTableObj.name}</span>.
          </p>
          <div className="flex flex-wrap items-center gap-1.5">
            {inspectedTableObj.nicknames.map((nick) => (
              <span
                key={nick}
                className="inline-flex items-center gap-1 px-2 py-0.5 border border-[var(--border)] bg-[var(--bg)] rounded font-mono text-[11px] text-[var(--fg)]"
              >
                <span>{nick}</span>
                <button
                  type="button"
                  onClick={() => onRemoveTableNickname(inspectedTableObj.name, nick)}
                  className="cursor-pointer text-[var(--muted)] hover:text-rose-500"
                  aria-label={`Remove nickname ${nick}`}
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            ))}
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const clean = drawerNickInput.trim();
              if (clean) {
                onAddTableNickname(inspectedTableObj.name, clean);
                setDrawerNickInput('');
              }
            }}
            className="flex items-center gap-1.5"
          >
            <input
              type="text"
              value={drawerNickInput}
              onChange={(e) => setDrawerNickInput(e.target.value)}
              placeholder="Add nickname (e.g. clients)"
              className="flex-1 min-h-[38px] px-2.5 border border-[var(--border)] bg-[var(--bg)] rounded-md text-[12px] text-[var(--fg)] focus:border-[var(--accent)] focus:outline-none"
            />
            <button
              type="submit"
              className="cursor-pointer min-h-[38px] px-3 rounded-md border border-[var(--border-strong)] bg-[var(--surface)] text-[12px] font-medium text-[var(--fg)] hover:border-[var(--accent)]"
            >
              Add
            </button>
          </form>
        </div>

        {/* Columns List */}
        <div className="space-y-2 pt-2 border-t border-[var(--border)]">
          <div className="text-[12px] font-medium text-[var(--fg)]">
            Columns ({inspectedTableObj.columns.length})
          </div>
          <div className="divide-y divide-[var(--border)]/60 border border-[var(--border)] rounded-md overflow-hidden">
            {inspectedTableObj.columns.map((col) => {
              const tag = getColumnTag(col);
              return (
                <div
                  key={col.name}
                  className="px-3 py-2 bg-[var(--bg)]/40 flex items-start justify-between gap-2 text-[11.5px]"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-1.5">
                      <span className="font-mono font-medium text-[var(--fg)] truncate">
                        {col.name}
                      </span>
                      {tag && (
                        <span className={`font-mono text-[10px] font-medium ${tag.className}`}>
                          {tag.label}
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-[var(--muted)] leading-snug">
                      {col.decodedMeaning}
                    </div>
                    {col.sampleValues && col.sampleValues.length > 0 ? (
                      <div className="font-mono text-[10.5px] text-[var(--muted)] truncate">
                        e.g. {col.sampleValues.slice(0, 3).join(' · ')}
                      </div>
                    ) : schema.analysisMode === 'schema-only' ? (
                      <div className="text-[10.5px] text-[var(--muted)]/80 italic">
                        DDL structure only (no sample rows)
                      </div>
                    ) : null}
                  </div>
                  <span className="font-mono text-[10.5px] text-[var(--muted)] shrink-0">
                    {col.rawType}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    ) : inspectedTrapGuide ? (
      <div className="p-4 space-y-4">
        <div className="flex items-start justify-between gap-2 pb-3 border-b border-[var(--border)]">
          <div className="flex items-start gap-2 min-w-0">
            {inspectTarget.kind === 'edge' && inspectTarget.edge.kind !== 'trap' ? (
              <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-rose-500 shrink-0 mt-0.5" />
            )}
            <div className="min-w-0">
              <h3 className="font-sans text-[14px] font-semibold text-[var(--fg)] leading-snug">
                {inspectedTrapGuide.headline}
              </h3>
              <p className="mt-0.5 font-mono text-[11px] text-[var(--muted)]">
                {inspectedTrapGuide.affectedTables.join(' ↔ ')}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setInspectTarget(null)}
            aria-label="Close inspector drawer"
            className="cursor-pointer min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-md text-[var(--muted)] hover:text-[var(--fg)] hover:bg-[var(--surface-alt)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Why It Matters */}
        <div className="space-y-1.5">
          <div className="text-[12px] font-medium text-[var(--fg)]">
            {inspectTarget.kind === 'edge' && inspectTarget.edge.kind !== 'trap'
              ? 'Relationship details'
              : 'Why this breaks reports & AI SQL'}
          </div>
          <p className="text-[12.5px] text-[var(--muted)] leading-relaxed">
            {inspectedTrapGuide.whyDangerous}
          </p>
        </div>

        {/* Risky SQL */}
        {inspectedTrapGuide.riskySql && (
          <div className="space-y-1.5">
            <div className="text-[11.5px] font-medium text-rose-600 dark:text-rose-400">
              Risky SQL (silently wrong)
            </div>
            <pre className="p-3 border border-rose-500/30 bg-rose-500/5 rounded-md font-mono text-[11px] leading-relaxed text-[var(--fg)] overflow-x-auto whitespace-pre-wrap">
              {inspectedTrapGuide.riskySql}
            </pre>
          </div>
        )}

        {/* Safe SQL */}
        <div className="space-y-1.5">
          <div className="text-[11.5px] font-medium text-emerald-700 dark:text-emerald-400">
            Safe SQL pattern
          </div>
          <pre className="p-3 border border-[var(--border)] bg-[var(--code-bg)] rounded-md font-mono text-[11px] leading-relaxed text-[var(--fg)] overflow-x-auto whitespace-pre-wrap">
            {inspectedTrapGuide.safeSql}
          </pre>
        </div>

        {onTestSqlInSandbox && (
          <button
            type="button"
            onClick={() => onTestSqlInSandbox(inspectedTrapGuide.sandboxSql)}
            className="cursor-pointer w-full min-h-[42px] px-3.5 rounded-lg bg-[var(--accent)] text-white text-[13px] font-medium hover:brightness-105 inline-flex items-center justify-center gap-1.5"
          >
            <span>Test in SQL Sandbox</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
    ) : null
  ) : null;

  return (
    <div className="space-y-4">
      {/* Compact 4-Metric Database Analysis Summary */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 sm:gap-3">
        <div className="border border-[var(--border)] bg-[var(--surface)] rounded-lg px-3.5 py-2.5 sm:py-3">
          <div className="text-[11.5px] text-[var(--muted)]">Tables analyzed</div>
          <div className="mt-1 font-mono text-[20px] sm:text-[22px] font-medium text-[var(--fg)] tabular-nums">
            {schema.tables.length}
          </div>
        </div>
        <div className="border border-[var(--border)] bg-[var(--surface)] rounded-lg px-3.5 py-2.5 sm:py-3">
          <div className="text-[11.5px] text-[var(--muted)]">Columns decoded</div>
          <div className="mt-1 font-mono text-[20px] sm:text-[22px] font-medium text-[var(--fg)] tabular-nums">
            {totalColumns}
          </div>
        </div>
        <div className="border border-[var(--border)] bg-[var(--surface)] rounded-lg px-3.5 py-2.5 sm:py-3">
          <div className="text-[11.5px] text-[var(--muted)]">Safe joins found</div>
          <div className="mt-1 font-mono text-[20px] sm:text-[22px] font-medium text-emerald-600 dark:text-emerald-400 tabular-nums">
            {safeJoinCount}
          </div>
        </div>
        <div className="border border-[var(--border)] bg-[var(--surface)] rounded-lg px-3.5 py-2.5 sm:py-3">
          <div className="text-[11.5px] text-[var(--muted)]">Traps &amp; warnings</div>
          <div
            className={`mt-1 font-mono text-[20px] sm:text-[22px] font-medium tabular-nums ${
              schema.traps.length > 0
                ? 'text-rose-600 dark:text-rose-400'
                : 'text-emerald-600 dark:text-emerald-400'
            }`}
          >
            {schema.traps.length}
          </div>
        </div>
      </div>

      {/* Honest Analysis Depth Distinction: Data-Backed vs. Schema-Only (DDL) */}
      {schema.analysisMode === 'schema-only' ? (
        <div className="border border-amber-500/40 bg-amber-500/8 rounded-xl px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <div className="space-y-0.5 text-[13px]">
              <div className="font-medium text-[var(--fg)]">
                Schema-Only Mode (Structure Inference — No Row Data Loaded)
              </div>
              <p className="text-[12.5px] text-[var(--muted)] leading-relaxed">
                Column meanings, roles, and join traps are inferred from DDL names, SQL types, and
                constraints only—actual cell values cannot be verified and Charts are unavailable
                until you upload tabular rows (CSV, Excel, Parquet, or DuckDB).
              </p>
            </div>
          </div>
          {onOpenLoadModal && (
            <button
              type="button"
              onClick={onOpenLoadModal}
              className="cursor-pointer shrink-0 min-h-[38px] px-3.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] text-[12.5px] font-medium text-[var(--fg)] hover:border-[var(--accent)] inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <Upload className="w-3.5 h-3.5 text-[var(--accent-text)]" />
              <span>Upload Data Rows</span>
            </button>
          )}
        </div>
      ) : (
        (() => {
          const allNotes = schema.tables.flatMap((t) =>
            (t.ingestionNotes || []).map((note) => ({ table: t.name, note })),
          );
          if (allNotes.length === 0) return null;
          return (
            <div className="border border-emerald-600/30 bg-emerald-500/6 rounded-xl px-4 py-3.5 space-y-1.5">
              <div className="flex items-center gap-2 text-[13px] font-medium text-[var(--fg)]">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span>Smart Tabular Ingestion &amp; Value-Verified Profiling</span>
              </div>
              <ul className="space-y-1 pl-6 list-disc text-[12.5px] text-[var(--muted)]">
                {allNotes.map((item, idx) => (
                  <li key={`${item.table}-${idx}`}>
                    {schema.tables.length > 1 && (
                      <span className="font-mono text-[11.5px] text-[var(--fg)] mr-1.5">
                        {item.table}:
                      </span>
                    )}
                    <span>{item.note}</span>
                  </li>
                ))}
              </ul>
            </div>
          );
        })()
      )}

      {/* Mobile-Only View Toggle: Analysis Report vs. Interactive Map */}
      <div className="lg:hidden grid grid-cols-2 p-1 rounded-lg border border-[var(--border)] bg-[var(--surface-alt)]/70">
        <button
          type="button"
          onClick={() => setMobileSection('report')}
          className={`cursor-pointer min-h-[40px] rounded-md text-[13px] font-medium inline-flex items-center justify-center gap-1.5 transition-colors ${
            mobileSection === 'report'
              ? 'bg-[var(--surface)] text-[var(--fg)] shadow-2xs'
              : 'text-[var(--muted)]'
          }`}
        >
          <FileText className="w-3.5 h-3.5" />
          <span>Analysis Report</span>
        </button>
        <button
          type="button"
          onClick={() => setMobileSection('map')}
          className={`cursor-pointer min-h-[40px] rounded-md text-[13px] font-medium inline-flex items-center justify-center gap-1.5 transition-colors ${
            mobileSection === 'map'
              ? 'bg-[var(--surface)] text-[var(--fg)] shadow-2xs'
              : 'text-[var(--muted)]'
          }`}
        >
          <GitBranch className="w-3.5 h-3.5" />
          <span>Visual Map</span>
        </button>
      </div>

      {/* Main ERD Container (Hidden on mobile when reading Analysis Report) */}
      <div
        className={`${
          mobileSection === 'map' ? 'flex' : 'hidden lg:flex'
        } border border-[var(--border)] bg-[var(--surface)] rounded-xl overflow-hidden flex-col`}
      >
        {/* Top Toolbar */}
        <div className="px-3.5 sm:px-4 py-2.5 border-b border-[var(--border)] flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="flex items-center gap-3 min-w-0">
            <div className="relative flex-1 sm:flex-initial">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[var(--muted)]" />
              <input
                type="text"
                value={tableFilter}
                onChange={(e) => setTableFilter(e.target.value)}
                placeholder="Filter tables or columns…"
                className="min-h-[38px] sm:min-h-[34px] w-full sm:w-56 pl-8 pr-2.5 border border-[var(--border)] bg-[var(--bg)] rounded-md text-[12.5px] text-[var(--fg)] placeholder:text-[var(--muted)] focus:border-[var(--accent)] focus:outline-none"
              />
            </div>

            <span className="hidden md:inline text-[12px] text-[var(--muted)] font-mono tabular-nums whitespace-nowrap">
              {schema.tables.length} tables · {schema.edges.filter((e) => e.kind !== 'trap').length}{' '}
              joins · {schema.edges.filter((e) => e.kind === 'trap').length} traps
            </span>
          </div>

          <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-0.5 sm:pb-0">
            <button
              type="button"
              onClick={() => setFocusPlan((v) => !v)}
              className={`cursor-pointer inline-flex min-h-[36px] sm:min-h-[34px] items-center gap-1.5 px-3 rounded-md border text-[12px] sm:text-[12.5px] whitespace-nowrap shrink-0 transition-colors ${
                focusPlan
                  ? 'border-[var(--accent)] bg-[var(--accent)] text-white font-medium'
                  : 'border-[var(--border)] bg-[var(--surface)] text-[var(--fg)] hover:border-[var(--border-strong)]'
              }`}
            >
              <Eye className="w-3.5 h-3.5" />
              <span>Focus query plan</span>
            </button>

            <button
              type="button"
              onClick={() => setShowTraps((v) => !v)}
              className={`cursor-pointer inline-flex min-h-[36px] sm:min-h-[34px] items-center gap-1.5 px-3 rounded-md border text-[12px] sm:text-[12.5px] whitespace-nowrap shrink-0 transition-colors ${
                showTraps
                  ? 'border-rose-500/45 bg-rose-500/8 text-rose-600 dark:text-rose-400'
                  : 'border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--fg)]'
              }`}
            >
              <ShieldAlert className="w-3.5 h-3.5" />
              <span>Join traps</span>
            </button>

            <button
              type="button"
              onClick={() => setLayoutNonce((n) => n + 1)}
              title="Reset auto-layout"
              className="cursor-pointer inline-flex min-h-[36px] sm:min-h-[34px] items-center gap-1.5 px-2.5 rounded-md border border-[var(--border)] bg-[var(--surface)] text-[12px] sm:text-[12.5px] text-[var(--muted)] hover:text-[var(--fg)] hover:border-[var(--border-strong)] whitespace-nowrap shrink-0"
            >
              <LayoutGrid className="w-3.5 h-3.5" />
              <span>Reset</span>
            </button>
          </div>
        </div>

        {/* Compact Legend Bar Directly Above Graph Canvas */}
        <div className="px-3.5 sm:px-4 py-2 border-b border-[var(--border)] bg-[var(--bg)]/65 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[11.5px] sm:text-[12px]">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <span className="inline-flex items-center gap-1.5 text-[var(--fg)]">
              <span className="w-4 h-[2px] bg-emerald-600 inline-block rounded-full" />
              <span>
                <strong className="font-medium">Green</strong> = Verified FK
              </span>
            </span>

            <span className="inline-flex items-center gap-1.5 text-[var(--fg)]">
              <span className="w-4 h-0 border-t-2 border-dashed border-blue-600 inline-block" />
              <span>
                <strong className="font-medium">Blue</strong> = Inferred
              </span>
            </span>

            <span className="inline-flex items-center gap-1.5 text-rose-700 dark:text-rose-400">
              <span className="w-4 h-0 border-t-2 border-dashed border-rose-600 inline-block" />
              <span>
                <strong className="font-medium">Red</strong> = Join Trap
              </span>
            </span>
          </div>

          <span className="text-[11.5px] text-[var(--muted)] hidden md:inline">
            Tap any table or line to inspect
          </span>
        </div>

        {/* Graph Canvas + Desktop Side Drawer */}
        <div className="relative flex flex-col lg:flex-row">
          {/* Interactive React Flow Canvas */}
          <div
            ref={canvasWrapperRef}
            className={`flex-1 min-w-0 ${heightClass} relative`}
            style={{ backgroundColor: canvasBgColor }}
          >
            <ReactFlow
              style={
                {
                  backgroundColor: canvasBgColor,
                  colorScheme: dark ? 'dark' : 'light',
                  '--xy-background-color': canvasBgColor,
                  '--xy-background-color-props': canvasBgColor,
                } as React.CSSProperties
              }
              nodes={nodes}
              edges={edges}
              nodeTypes={NODE_TYPES}
              onNodesChange={onNodesChange}
              onEdgesChange={onEdgesChange}
              onEdgeClick={handleEdgeClick}
              onNodeClick={handleNodeClick}
              fitView
              fitViewOptions={{ padding: 0.18, maxZoom: 0.96 }}
              minZoom={0.14}
              maxZoom={1.6}
              proOptions={{ hideAttribution: true }}
            >
              <Background
                gap={22}
                size={dark ? 1.15 : 1.25}
                color={dotColor}
                bgColor={canvasBgColor}
              />
              <Controls
                showInteractive={false}
                className="!bg-[var(--surface)] !border-[var(--border-strong)] !shadow-xs [&_button]:!bg-[var(--surface)] [&_button]:!text-[var(--fg)] [&_button]:!border-[var(--border)]"
              />
              <FitViewFloatingButton />
              <AutoFitCanvas
                containerRef={canvasWrapperRef}
                active={mobileSection === 'map'}
                triggerKey={`${schema.tables.length}-${layoutNonce}`}
              />
            </ReactFlow>
          </div>

          {/* Desktop Docked Right-Hand Inspector Drawer (lg+) */}
          {inspectTarget && inspectorBody && (
            <aside
              aria-label="Schema inspector drawer"
              className="hidden lg:flex w-[360px] shrink-0 border-l border-[var(--border)] bg-[var(--surface)] flex-col h-[600px] overflow-y-auto sidebar-scroll"
            >
              {inspectorBody}
            </aside>
          )}
        </div>

        {/* Mobile Bottom-Sheet Inspector Drawer (<lg) — Slides cleanly in thumb zone */}
        {inspectTarget && inspectorBody && (
          <div className="lg:hidden fixed inset-0 z-50 flex items-end">
            <div
              className="fixed inset-0 bg-black/50 backdrop-blur-[1px]"
              onClick={() => setInspectTarget(null)}
              aria-hidden="true"
            />
            <aside
              aria-label="Mobile schema inspector"
              className="relative z-10 w-full max-h-[78dvh] rounded-t-2xl border-t border-[var(--border-strong)] bg-[var(--surface)] shadow-2xl flex flex-col overflow-hidden"
            >
              <div className="pt-2.5 pb-1 shrink-0 flex justify-center">
                <span className="w-10 h-1.5 rounded-full bg-[var(--border-strong)]" />
              </div>
              <div className="flex-1 overflow-y-auto pb-6">{inspectorBody}</div>
            </aside>
          </div>
        )}
      </div>

      {/* Detected Traps & Structural Findings List (Clickable to open Detail Drawer) */}
      <div className={`${mobileSection === 'report' ? 'block' : 'hidden lg:block'} space-y-4`}>
        {schema.traps.length > 0 && (
          <section className="border border-[var(--border)] bg-[var(--surface)] rounded-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-[var(--border)] flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="font-serif text-[18px] font-medium text-[var(--fg)]">
                  Detected traps &amp; schema warnings
                </h2>
                <p className="text-[12px] text-[var(--muted)]">
                  Tap any warning to inspect why it inflates totals and see the safe SQL pattern.
                </p>
              </div>
              <span className="font-mono text-[12px] text-[var(--muted)] tabular-nums">
                {schema.traps.length} finding{schema.traps.length === 1 ? '' : 's'}
              </span>
            </div>
            <div className="divide-y divide-[var(--border)]">
              {schema.traps.map((trap) => {
                const isSelected =
                  inspectTarget?.kind === 'trap' && inspectTarget.trap.id === trap.id;
                return (
                  <button
                    key={trap.id}
                    type="button"
                    onClick={() => {
                      setInspectTarget({ kind: 'trap', trap });
                      setMobileSection('map');
                    }}
                    className={`cursor-pointer w-full text-left px-4 py-3.5 flex items-center justify-between gap-3 transition-colors ${
                      isSelected
                        ? 'bg-[var(--surface-alt)]'
                        : 'hover:bg-[var(--surface-alt)]/55'
                    }`}
                  >
                    <div className="flex items-start gap-3 min-w-0">
                      <AlertTriangle
                        className={`w-4 h-4 shrink-0 mt-0.5 ${
                          trap.severity === 'high' ? 'text-rose-500' : 'text-amber-500'
                        }`}
                      />
                      <div className="space-y-0.5 min-w-0">
                        <div className="text-[13.5px] font-medium text-[var(--fg)]">
                          {trap.title}
                        </div>
                        <p className="text-[12.5px] text-[var(--muted)] leading-relaxed">
                          {trap.detail}
                        </p>
                      </div>
                    </div>
                    <span className="shrink-0 inline-flex items-center gap-1 text-[12px] font-medium text-[var(--accent-text)] whitespace-nowrap">
                      <span className="hidden sm:inline">Inspect</span>
                      <ChevronRight className="w-4 h-4" />
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {/* Table-by-Table Decoded Summary (Mobile-friendly structured analysis) */}
        <section className="border border-[var(--border)] bg-[var(--surface)] rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-[var(--border)] flex items-center justify-between gap-2">
            <div>
              <h2 className="font-serif text-[18px] font-medium text-[var(--fg)]">
                Table inventory &amp; decoded roles
              </h2>
              <p className="text-[12px] text-[var(--muted)]">
                Tap any table to inspect columns and add business nicknames.
              </p>
            </div>
            <span className="font-mono text-[12px] text-[var(--muted)] tabular-nums">
              {schema.tables.length} tables
            </span>
          </div>
          <div className="divide-y divide-[var(--border)]">
            {schema.tables.map((t) => {
              const roleMeta = getTableRoleMeta(t.role);
              return (
                <button
                  key={t.name}
                  type="button"
                  onClick={() => {
                    setInspectTarget({ kind: 'table', tableName: t.name });
                    setMobileSection('map');
                  }}
                  className="cursor-pointer w-full text-left px-4 py-3 flex items-center justify-between gap-3 hover:bg-[var(--surface-alt)]/55 transition-colors"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="font-mono text-[13px] font-semibold text-[var(--fg)]">
                        {t.name}
                      </span>
                      <span className={`text-[11.5px] font-medium ${roleMeta.textClass}`}>
                        {roleMeta.label}
                      </span>
                    </div>
                    <p className="text-[12.5px] text-[var(--muted)] truncate">
                      {t.decodedMeaning} · {t.columns.length} columns
                      {t.nicknames.length > 0 ? ` · aka ${t.nicknames.join(', ')}` : ''}
                    </p>
                  </div>
                  <ChevronRight className="w-4 h-4 text-[var(--muted)] shrink-0" />
                </button>
              );
            })}
          </div>
        </section>

        {/* Next Step Storyline Footer Bar */}
        <div className="border border-[var(--border)] bg-[var(--surface)] rounded-xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="text-[14px] font-medium text-[var(--fg)]">
              {canBuildCharts
                ? 'Ready to visualize this data?'
                : 'Ready to write hallucination-free SQL?'}
            </div>
            <p className="text-[12.5px] text-[var(--muted)]">
              {canBuildCharts
                ? 'Choose Line, Area, Bar, or Scatter charts on any X/Y columns in the Custom Chart Studio.'
                : 'Compile a pruned schema prompt for ChatGPT, Claude, or Cursor with trap warnings included.'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {canBuildCharts && onProceedToCharts && (
              <button
                type="button"
                onClick={onProceedToCharts}
                className="cursor-pointer min-h-[42px] px-4 rounded-lg bg-[var(--accent)] text-white text-[13px] font-medium hover:brightness-105 inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <BarChart3 className="w-4 h-4" />
                <span>Next: Build Custom Charts</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            )}
            {onProceedToSql && (
              <button
                type="button"
                onClick={onProceedToSql}
                className={`cursor-pointer min-h-[42px] px-4 rounded-lg text-[13px] font-medium inline-flex items-center gap-1.5 whitespace-nowrap ${
                  canBuildCharts
                    ? 'border border-[var(--border-strong)] bg-[var(--bg)] text-[var(--fg)] hover:border-[var(--accent)]'
                    : 'bg-[var(--accent)] text-white hover:brightness-105'
                }`}
              >
                <Terminal className="w-4 h-4" />
                <span>Open SQL &amp; Brief</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export function SchemaGraph(props: SchemaGraphProps) {
  return (
    <ReactFlowProvider>
      <SchemaGraphInner {...props} />
    </ReactFlowProvider>
  );
}

export default SchemaGraph;
