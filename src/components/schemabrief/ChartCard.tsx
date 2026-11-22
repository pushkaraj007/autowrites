import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  Check,
  Code2,
  Copy,
  CopyPlus,
  Download,
  Image as ImageIcon,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  Pencil,
  Trash2,
} from 'lucide-react';
import { formatAxisNumber, formatCompactNumber } from '../../engine/autoDashboard.ts';
import type { ChartKind, ChartPayload } from '../../engine/types.ts';

const SERIES_COLORS = [
  '#E86F2C',
  '#4E89E8',
  '#2CA577',
  '#9B7EDE',
  '#D49A2A',
  '#D96B8A',
  '#3A9DB8',
  '#8C7A6B',
];

const QUICK_SWITCH_KINDS: ReadonlyArray<{ id: ChartKind; label: string }> = [
  { id: 'bar', label: 'Bar' },
  { id: 'horizontal-bar', label: 'H-Bar' },
  { id: 'line', label: 'Line' },
  { id: 'area', label: 'Area' },
  { id: 'pie', label: 'Donut' },
];

interface ChartCardProps {
  chart: ChartPayload;
  allowKindSwitch?: boolean;
  sourceTag?: string;
  isWide?: boolean;
  onEdit?: () => void;
  onDuplicate?: () => void;
  onToggleWide?: () => void;
  onDismiss?: () => void;
  height?: number;
}

export function exportRowsToCsv(
  columns: string[],
  rows: Array<Record<string, unknown>>,
  filenameBase: string,
): void {
  const escape = (val: unknown) => {
    if (val === null || val === undefined) return '';
    const s = String(val);
    if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  };
  const header = columns.map(escape).join(',');
  const body = rows.map((r) => columns.map((c) => escape(r[c])).join(',')).join('\n');
  const blob = new Blob([`${header}\n${body}\n`], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${filenameBase.replace(/[^a-z0-9_-]+/gi, '_').toLowerCase()}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

/**
 * Single-line SVG Y-axis tick renderer so long category names truncate gracefully
 * with ellipsis instead of wrapping into cramped, overlapping 2-line stacks.
 */
function SingleLineYAxisTick({
  x = 0,
  y = 0,
  payload,
}: {
  x?: number;
  y?: number;
  payload?: { value?: unknown };
}) {
  const raw = String(payload?.value ?? '');
  const truncated = raw.length > 21 ? `${raw.slice(0, 20)}…` : raw;
  return (
    <g transform={`translate(${x},${y})`}>
      <text
        x={-6}
        y={0}
        dy={4}
        textAnchor="end"
        fill="var(--fg)"
        fontSize={11.5}
        fontFamily="Inter, system-ui, sans-serif"
      >
        <title>{raw}</title>
        {truncated}
      </text>
    </g>
  );
}

interface CustomTooltipProps {
  active?: boolean;
  payload?: Array<{
    name?: string;
    value?: unknown;
    color?: string;
    payload?: Record<string, unknown>;
  }>;
  label?: string | number;
  yLabel: string;
  isCurrency?: boolean;
  isPercent?: boolean;
  isPie?: boolean;
  multiSeries?: boolean;
}

function EditorialChartTooltip({
  active,
  payload,
  label,
  yLabel,
  isCurrency,
  isPercent,
  isPie,
  multiSeries,
}: CustomTooltipProps) {
  if (!active || !payload || payload.length === 0) return null;

  const heading = isPie ? String(payload[0]?.name ?? '') : String(label ?? '');

  return (
    <div className="max-w-[240px] rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-2 shadow-lg">
      {heading && (
        <div className="mb-1 text-[12px] font-medium text-[var(--fg)] leading-snug break-words">
          {heading}
        </div>
      )}
      <div className="space-y-1">
        {payload.map((entry, idx) => {
          const num = Number(entry.value);
          const formatted = formatCompactNumber(
            Number.isNaN(num) ? null : num,
            isCurrency,
            isPercent,
          );
          const pct =
            isPie && entry.payload && typeof entry.payload.pct === 'number'
              ? ` (${entry.payload.pct}%)`
              : '';
          const seriesName = isPie
            ? yLabel
            : multiSeries && entry.name
              ? entry.name
              : yLabel;

          return (
            <div key={idx} className="flex items-center justify-between gap-3 text-[11.5px]">
              <span className="inline-flex items-center gap-1.5 text-[var(--muted)] truncate">
                <span
                  className="w-2 h-2 rounded-full shrink-0"
                  style={{ backgroundColor: entry.color || '#E86F2C' }}
                />
                <span className="truncate">{seriesName}</span>
              </span>
              <span className="font-mono font-medium text-[var(--fg)] tabular-nums shrink-0">
                {formatted}
                {pct && <span className="text-[var(--muted)] font-normal">{pct}</span>}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function ChartCard({
  chart,
  allowKindSwitch = false,
  sourceTag,
  isWide = false,
  onEdit,
  onDuplicate,
  onToggleWide,
  onDismiss,
  height = 264,
}: ChartCardProps) {
  const chartBoxRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [inspectOpen, setInspectOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [copiedSql, setCopiedSql] = useState(false);
  const [activeKind, setActiveKind] = useState<ChartKind>(
    chart.chartKind === 'bar' && chart.horizontal ? 'horizontal-bar' : chart.chartKind,
  );

  useEffect(() => {
    setActiveKind(
      chart.chartKind === 'bar' && chart.horizontal ? 'horizontal-bar' : chart.chartKind,
    );
  }, [chart.id, chart.chartKind, chart.horizontal]);

  // Close overflow menu on outside click
  useEffect(() => {
    if (!menuOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [menuOpen]);

  const effectiveKind: ChartKind = allowKindSwitch ? activeKind : chart.chartKind;

  const seriesKeys = useMemo(
    () => (chart.yKeys && chart.yKeys.length > 0 ? chart.yKeys : [chart.yKey]),
    [chart.yKeys, chart.yKey],
  );

  const chartRows = useMemo(() => {
    return chart.result.rows.map((r) => {
      const out: Record<string, unknown> = { ...r };
      for (const k of seriesKeys) {
        const num = Number(r[k]);
        out[k] = Number.isNaN(num) ? 0 : num;
      }
      if (effectiveKind === 'scatter') {
        const xv = Number(r[chart.xKey]);
        out[chart.xKey] = Number.isNaN(xv) ? 0 : xv;
      }
      return out;
    });
  }, [chart.result.rows, seriesKeys, effectiveKind, chart.xKey]);

  const { pieSlices, pieTotal } = useMemo(() => {
    if (effectiveKind !== 'pie') return { pieSlices: [], pieTotal: 0 };
    const primaryKey = seriesKeys[0];
    const items = chartRows
      .map((r) => ({
        name: String(r[chart.xKey] ?? 'Unknown'),
        value: Math.max(0, Number(r[primaryKey] || 0)),
      }))
      .filter((d) => d.value > 0);
    const total = items.reduce((s, d) => s + d.value, 0);
    const denom = total || 1;
    return {
      pieTotal: total,
      pieSlices: items.slice(0, 8).map((d) => ({
        ...d,
        pct: Math.round((d.value / denom) * 1000) / 10,
      })),
    };
  }, [effectiveKind, chartRows, chart.xKey, seriesKeys]);

  // Clean subtitle: avoid echoing long table name twice if sourceTag is already shown
  const cleanSubtitle = useMemo(() => {
    if (!sourceTag) return chart.subtitle;
    const prefix = `${sourceTag} · `;
    if (chart.subtitle.startsWith(prefix)) {
      return chart.subtitle.slice(prefix.length);
    }
    return chart.subtitle;
  }, [chart.subtitle, sourceTag]);

  const handleCopySql = async () => {
    try {
      await navigator.clipboard.writeText(chart.sql);
      setCopiedSql(true);
      window.setTimeout(() => setCopiedSql(false), 1500);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleExportPng = () => {
    const container = chartBoxRef.current;
    if (!container) return;
    const svg = container.querySelector('svg');
    if (!svg) return;

    const rect = svg.getBoundingClientRect();
    const width = Math.max(480, Math.round(rect.width));
    const svgHeight = Math.max(240, Math.round(rect.height));

    const clone = svg.cloneNode(true) as SVGSVGElement;
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    clone.setAttribute('width', String(width));
    clone.setAttribute('height', String(svgHeight));

    const computed = getComputedStyle(document.documentElement);
    const bgHex = computed.getPropertyValue('--surface').trim() || '#FFFFFF';
    const fgHex = computed.getPropertyValue('--fg').trim() || '#1A1916';
    const mutedHex = computed.getPropertyValue('--muted').trim() || '#726E65';

    const serialized = new XMLSerializer()
      .serializeToString(clone)
      .replace(/var\(--fg\)/g, fgHex)
      .replace(/var\(--muted\)/g, mutedHex)
      .replace(/var\(--border\)/g, '#E2DDD4')
      .replace(/var\(--accent\)/g, '#E86F2C');

    const img = new Image();
    const svgBlob = new Blob([serialized], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(svgBlob);

    img.onload = () => {
      const scale = 2;
      const pad = 28;
      const titleBlock = 40;
      const canvas = document.createElement('canvas');
      canvas.width = (width + pad * 2) * scale;
      canvas.height = (svgHeight + pad * 2 + titleBlock) * scale;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.scale(scale, scale);
        ctx.fillStyle = bgHex;
        ctx.fillRect(0, 0, width + pad * 2, svgHeight + pad * 2 + titleBlock);
        ctx.fillStyle = fgHex;
        ctx.font = '600 15px Inter, system-ui, sans-serif';
        ctx.fillText(chart.title, pad, pad + 14);
        ctx.fillStyle = mutedHex;
        ctx.font = '400 11px Inter, system-ui, sans-serif';
        ctx.fillText(chart.subtitle, pad, pad + 30);
        ctx.drawImage(img, pad, pad + titleBlock, width, svgHeight);

        const pngUrl = canvas.toDataURL('image/png');
        const link = document.createElement('a');
        link.href = pngUrl;
        link.download = `${chart.title.replace(/[^a-z0-9_-]+/gi, '_').toLowerCase()}.png`;
        link.click();
      }
      URL.revokeObjectURL(url);
    };
    img.src = url;
  };

  const renderChart = () => {
    if (chartRows.length === 0) {
      return (
        <div
          style={{ height }}
          className="flex items-center justify-center text-[13px] text-[var(--muted)]"
        >
          No matching rows to visualize.
        </div>
      );
    }

    const barTooltip = (
      <Tooltip
        cursor={{ fill: 'var(--surface-alt)', fillOpacity: 0.55 }}
        wrapperStyle={{ zIndex: 40, pointerEvents: 'none' }}
        content={
          <EditorialChartTooltip
            yLabel={chart.yLabel}
            isCurrency={chart.isCurrency}
            isPercent={chart.isPercent}
            multiSeries={seriesKeys.length > 1}
          />
        }
      />
    );

    const lineTooltip = (
      <Tooltip
        cursor={{ stroke: 'var(--border-strong)', strokeDasharray: '3 3' }}
        wrapperStyle={{ zIndex: 40, pointerEvents: 'none' }}
        content={
          <EditorialChartTooltip
            yLabel={chart.yLabel}
            isCurrency={chart.isCurrency}
            isPercent={chart.isPercent}
            multiSeries={seriesKeys.length > 1}
          />
        }
      />
    );

    const pieTooltip = (
      <Tooltip
        wrapperStyle={{ zIndex: 40, pointerEvents: 'none' }}
        content={
          <EditorialChartTooltip
            yLabel={chart.yLabel}
            isCurrency={chart.isCurrency}
            isPercent={chart.isPercent}
            isPie
          />
        }
      />
    );

    const chartHeight = Math.max(256, height);

    if (effectiveKind === 'pie') {
      if (pieSlices.length === 0) {
        return (
          <div
            style={{ height: chartHeight }}
            className="flex items-center justify-center text-[13px] text-[var(--muted)]"
          >
            Donut chart requires positive numeric values.
          </div>
        );
      }

      return (
        <div
          className="grid grid-cols-1 sm:grid-cols-12 gap-4 items-center px-1"
          style={{ minHeight: chartHeight }}
        >
          <div className="sm:col-span-6 relative h-[236px] sm:h-[250px] w-full min-w-0">
            <ResponsiveContainer width="100%" height="100%" minWidth={0}>
              <PieChart>
                <Pie
                  data={pieSlices}
                  dataKey="value"
                  nameKey="name"
                  cx="50%"
                  cy="50%"
                  innerRadius="54%"
                  outerRadius="84%"
                  paddingAngle={2}
                  stroke="var(--surface)"
                  strokeWidth={2}
                >
                  {pieSlices.map((slice, idx) => (
                    <Cell
                      key={slice.name}
                      fill={SERIES_COLORS[idx % SERIES_COLORS.length]}
                    />
                  ))}
                </Pie>
                {pieTooltip}
              </PieChart>
            </ResponsiveContainer>

            {/* Centered Total Callout inside Donut Ring */}
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center px-6">
              <span className="font-mono text-[16px] sm:text-[17px] font-semibold tracking-tight text-[var(--fg)] tabular-nums leading-none">
                {formatCompactNumber(pieTotal, chart.isCurrency, chart.isPercent)}
              </span>
              <span className="mt-1 text-[10.5px] uppercase tracking-wider text-[var(--muted)]">
                Total
              </span>
            </div>
          </div>

          <div className="sm:col-span-6 space-y-1.5 pr-1 max-h-[246px] overflow-y-auto">
            {pieSlices.map((slice, idx) => (
              <div
                key={slice.name}
                className="flex items-center justify-between gap-2.5 text-[12.5px] py-1.5 border-b border-[var(--border)]/50 last:border-b-0"
              >
                <span className="flex items-center gap-2 min-w-0">
                  <span
                    className="w-2.5 h-2.5 rounded-[3px] shrink-0"
                    style={{ backgroundColor: SERIES_COLORS[idx % SERIES_COLORS.length] }}
                  />
                  <span className="truncate text-[var(--fg)]" title={slice.name}>
                    {slice.name}
                  </span>
                </span>
                <span className="font-mono text-[12px] text-[var(--muted)] tabular-nums shrink-0">
                  {formatCompactNumber(slice.value, chart.isCurrency, chart.isPercent)}{' '}
                  <span className="text-[var(--fg)] font-medium">({slice.pct}%)</span>
                </span>
              </div>
            ))}
          </div>
        </div>
      );
    }

    if (effectiveKind === 'area') {
      return (
        <ResponsiveContainer width="100%" height={chartHeight} minWidth={0}>
          <AreaChart data={chartRows} margin={{ top: 10, right: 16, left: 2, bottom: 4 }}>
            <defs>
              {seriesKeys.map((k, idx) => (
                <linearGradient key={k} id={`grad-${chart.id}-${idx}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={SERIES_COLORS[idx % SERIES_COLORS.length]} stopOpacity={0.22} />
                  <stop offset="100%" stopColor={SERIES_COLORS[idx % SERIES_COLORS.length]} stopOpacity={0.01} />
                </linearGradient>
              ))}
            </defs>
            <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
            <XAxis
              dataKey={chart.xKey}
              tick={{ fill: 'var(--muted)', fontSize: 11, fontFamily: 'JetBrains Mono, monospace' }}
              axisLine={{ stroke: 'var(--border)' }}
              tickLine={false}
              minTickGap={22}
            />
            <YAxis
              tickFormatter={(v) => formatAxisNumber(Number(v), chart.isCurrency, chart.isPercent)}
              tick={{ fill: 'var(--muted)', fontSize: 11, fontFamily: 'JetBrains Mono, monospace' }}
              axisLine={false}
              tickLine={false}
              width={60}
            />
            {lineTooltip}
            {seriesKeys.map((k, idx) => (
              <Area
                key={k}
                type="monotone"
                dataKey={k}
                stroke={SERIES_COLORS[idx % SERIES_COLORS.length]}
                strokeWidth={2}
                fill={`url(#grad-${chart.id}-${idx})`}
                activeDot={{ r: 4, strokeWidth: 0 }}
              />
            ))}
          </AreaChart>
        </ResponsiveContainer>
      );
    }

    if (effectiveKind === 'line') {
      return (
        <ResponsiveContainer width="100%" height={chartHeight} minWidth={0}>
          <AreaChart data={chartRows} margin={{ top: 10, right: 16, left: 2, bottom: 4 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
            <XAxis
              dataKey={chart.xKey}
              tick={{ fill: 'var(--muted)', fontSize: 11, fontFamily: 'JetBrains Mono, monospace' }}
              axisLine={{ stroke: 'var(--border)' }}
              tickLine={false}
              minTickGap={22}
            />
            <YAxis
              tickFormatter={(v) => formatAxisNumber(Number(v), chart.isCurrency, chart.isPercent)}
              tick={{ fill: 'var(--muted)', fontSize: 11, fontFamily: 'JetBrains Mono, monospace' }}
              axisLine={false}
              tickLine={false}
              width={60}
            />
            {lineTooltip}
            {seriesKeys.map((k, idx) => (
              <Area
                key={k}
                type="monotone"
                dataKey={k}
                stroke={SERIES_COLORS[idx % SERIES_COLORS.length]}
                strokeWidth={2}
                fill="none"
                dot={{ r: 3, fill: SERIES_COLORS[idx % SERIES_COLORS.length], strokeWidth: 0 }}
                activeDot={{ r: 5 }}
              />
            ))}
          </AreaChart>
        </ResponsiveContainer>
      );
    }

    if (effectiveKind === 'scatter') {
      return (
        <ResponsiveContainer width="100%" height={chartHeight} minWidth={0}>
          <ScatterChart margin={{ top: 10, right: 18, left: 4, bottom: 4 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
            <XAxis
              type="number"
              dataKey={chart.xKey}
              name={chart.xLabel}
              tickFormatter={(v) => formatAxisNumber(Number(v), false)}
              tick={{ fill: 'var(--muted)', fontSize: 11, fontFamily: 'JetBrains Mono, monospace' }}
              axisLine={{ stroke: 'var(--border)' }}
              tickLine={false}
            />
            <YAxis
              type="number"
              dataKey={chart.yKey}
              name={chart.yLabel}
              tickFormatter={(v) => formatAxisNumber(Number(v), chart.isCurrency, chart.isPercent)}
              tick={{ fill: 'var(--muted)', fontSize: 11, fontFamily: 'JetBrains Mono, monospace' }}
              axisLine={false}
              tickLine={false}
              width={60}
            />
            {barTooltip}
            <Scatter name={chart.yLabel} data={chartRows} fill="#E86F2C" fillOpacity={0.85} />
          </ScatterChart>
        </ResponsiveContainer>
      );
    }

    // Horizontal Bar Chart
    const isHorizontal =
      (effectiveKind === 'horizontal-bar' ||
        (effectiveKind === 'bar' && chart.horizontal && !allowKindSwitch)) &&
      seriesKeys.length === 1;

    if (isHorizontal) {
      return (
        <ResponsiveContainer width="100%" height={chartHeight} minWidth={0}>
          <BarChart
            data={chartRows}
            layout="vertical"
            barCategoryGap="24%"
            margin={{ top: 4, right: 20, left: 6, bottom: 4 }}
          >
            <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" horizontal={false} />
            <XAxis
              type="number"
              tickFormatter={(v) => formatAxisNumber(Number(v), chart.isCurrency, chart.isPercent)}
              tick={{ fill: 'var(--muted)', fontSize: 11, fontFamily: 'JetBrains Mono, monospace' }}
              axisLine={{ stroke: 'var(--border)' }}
              tickLine={false}
            />
            <YAxis
              type="category"
              dataKey={chart.xKey}
              width={148}
              interval={0}
              tick={<SingleLineYAxisTick />}
              axisLine={false}
              tickLine={false}
            />
            {barTooltip}
            <Bar
              dataKey={chart.yKey}
              fill="#E86F2C"
              radius={[0, 4, 4, 0]}
              barSize={19}
            />
          </BarChart>
        </ResponsiveContainer>
      );
    }

    // Vertical Bar Chart (single or multi-series comparison)
    return (
      <ResponsiveContainer width="100%" height={chartHeight} minWidth={0}>
        <BarChart data={chartRows} margin={{ top: 10, right: 16, left: 2, bottom: 4 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
          <XAxis
            dataKey={chart.xKey}
            tick={{ fill: 'var(--muted)', fontSize: 11, fontFamily: 'JetBrains Mono, monospace' }}
            axisLine={{ stroke: 'var(--border)' }}
            tickLine={false}
            tickFormatter={(v) => {
              const s = String(v);
              return s.length > 14 ? `${s.slice(0, 13)}…` : s;
            }}
          />
          <YAxis
            tickFormatter={(v) => formatAxisNumber(Number(v), chart.isCurrency, chart.isPercent)}
            tick={{ fill: 'var(--muted)', fontSize: 11, fontFamily: 'JetBrains Mono, monospace' }}
            axisLine={false}
            tickLine={false}
            width={60}
          />
          {barTooltip}
          {seriesKeys.map((k, idx) => (
            <Bar
              key={k}
              dataKey={k}
              fill={SERIES_COLORS[idx % SERIES_COLORS.length]}
              radius={[4, 4, 0, 0]}
              maxBarSize={36}
            />
          ))}
        </BarChart>
      </ResponsiveContainer>
    );
  };

  const switchOptions = useMemo(() => {
    if (effectiveKind === 'scatter') return [];
    if (seriesKeys.length > 1) {
      return QUICK_SWITCH_KINDS.filter((k) => k.id === 'bar' || k.id === 'line' || k.id === 'area');
    }
    return QUICK_SWITCH_KINDS;
  }, [effectiveKind, seriesKeys.length]);

  return (
    <div className="border border-[var(--border)] bg-[var(--surface)] rounded-xl flex flex-col">
      {/* Row 1: Clean Title + Quiet Action Controls (Never crushed or overlapping!) */}
      <div className="px-4 pt-3.5 pb-2.5 flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h3
            title={chart.title}
            className="font-sans text-[15px] font-semibold text-[var(--fg)] leading-snug truncate"
          >
            {chart.title}
          </h3>
          <p
            title={chart.subtitle}
            className="mt-0.5 font-sans text-[12px] text-[var(--muted)] truncate"
          >
            {sourceTag && (
              <span className="font-mono text-[11px] text-[var(--fg)]/75 mr-1.5">
                {sourceTag}
              </span>
            )}
            {sourceTag && cleanSubtitle && <span className="mr-1.5">·</span>}
            <span>{cleanSubtitle}</span>
          </p>
        </div>

        {/* Compact Top-Right Controls: Edit, SQL, and Clean Overflow Menu */}
        <div className="flex items-center gap-1 shrink-0">
          {onEdit && (
            <button
              type="button"
              onClick={onEdit}
              title="Edit chart axes & filters"
              aria-label="Edit chart"
              className="cursor-pointer inline-flex h-7 px-2 items-center gap-1 rounded-md text-[12px] text-[var(--muted)] hover:text-[var(--fg)] hover:bg-[var(--surface-alt)] transition-colors"
            >
              <Pencil className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Edit</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setInspectOpen((v) => !v)}
            title="Inspect SQL query & raw table"
            aria-label="Inspect SQL query and raw table"
            className={`cursor-pointer inline-flex h-7 px-2 items-center gap-1 rounded-md text-[12px] font-mono transition-colors ${
              inspectOpen
                ? 'bg-[var(--surface-alt)] text-[var(--accent-text)] font-medium'
                : 'text-[var(--muted)] hover:text-[var(--fg)] hover:bg-[var(--surface-alt)]'
            }`}
          >
            <Code2 className="w-3.5 h-3.5" />
            <span>SQL</span>
          </button>

          {/* Clean Overflow Menu for Secondary Actions (Duplicate, Wide, CSV, PNG, Remove) */}
          <div ref={menuRef} className="relative">
            <button
              type="button"
              onClick={() => setMenuOpen((v) => !v)}
              title="More chart actions"
              aria-label="More chart actions"
              aria-expanded={menuOpen}
              className={`cursor-pointer inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors ${
                menuOpen
                  ? 'bg-[var(--surface-alt)] text-[var(--fg)]'
                  : 'text-[var(--muted)] hover:text-[var(--fg)] hover:bg-[var(--surface-alt)]'
              }`}
            >
              <MoreHorizontal className="w-4 h-4" />
            </button>

            {menuOpen && (
              <div className="absolute right-0 mt-1.5 w-44 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] shadow-xl py-1 z-50 text-[12.5px]">
                {onToggleWide && (
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      onToggleWide();
                    }}
                    className="hidden xl:flex cursor-pointer w-full px-3 py-1.5 items-center gap-2 text-left text-[var(--fg)] hover:bg-[var(--surface-alt)]"
                  >
                    {isWide ? (
                      <Minimize2 className="w-3.5 h-3.5 text-[var(--muted)]" />
                    ) : (
                      <Maximize2 className="w-3.5 h-3.5 text-[var(--muted)]" />
                    )}
                    <span>{isWide ? 'Half width' : 'Full width'}</span>
                  </button>
                )}

                {onDuplicate && (
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      onDuplicate();
                    }}
                    className="cursor-pointer w-full px-3 py-1.5 flex items-center gap-2 text-left text-[var(--fg)] hover:bg-[var(--surface-alt)]"
                  >
                    <CopyPlus className="w-3.5 h-3.5 text-[var(--muted)]" />
                    <span>Duplicate visual</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    exportRowsToCsv(chart.result.columns, chart.result.rows, chart.title);
                  }}
                  className="cursor-pointer w-full px-3 py-1.5 flex items-center gap-2 text-left text-[var(--fg)] hover:bg-[var(--surface-alt)]"
                >
                  <Download className="w-3.5 h-3.5 text-[var(--muted)]" />
                  <span>Download CSV</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    handleExportPng();
                  }}
                  className="cursor-pointer w-full px-3 py-1.5 flex items-center gap-2 text-left text-[var(--fg)] hover:bg-[var(--surface-alt)]"
                >
                  <ImageIcon className="w-3.5 h-3.5 text-[var(--muted)]" />
                  <span>Download PNG</span>
                </button>

                {onDismiss && (
                  <>
                    <div className="my-1 border-t border-[var(--border)]" />
                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        onDismiss();
                      }}
                      className="cursor-pointer w-full px-3 py-1.5 flex items-center gap-2 text-left text-rose-600 dark:text-rose-400 hover:bg-rose-500/8"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Remove visual</span>
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Row 2: Dedicated Quiet Visual-Type Switcher Strip (Zero title collisions!) */}
      {allowKindSwitch && switchOptions.length > 0 && (
        <div className="px-4 pb-2.5 border-b border-[var(--border)] flex items-center justify-between gap-2">
          <div className="inline-flex items-center gap-0.5 rounded-md border border-[var(--border)] bg-[var(--bg)] p-0.5">
            {switchOptions.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setActiveKind(opt.id)}
                className={`cursor-pointer px-2 py-0.5 text-[11.5px] font-sans rounded-[4px] transition-colors ${
                  effectiveKind === opt.id
                    ? 'bg-[var(--surface)] text-[var(--fg)] font-medium shadow-2xs'
                    : 'text-[var(--muted)] hover:text-[var(--fg)]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <span className="font-mono text-[11px] text-[var(--muted)] tabular-nums">
            {chart.result.rowCount} {chart.result.rowCount === 1 ? 'item' : 'items'}
          </span>
        </div>
      )}

      {!(allowKindSwitch && switchOptions.length > 0) && (
        <div className="border-b border-[var(--border)]" />
      )}

      {/* Chart Area (overflow-visible so hover tooltips NEVER clip!) */}
      <div
        ref={chartBoxRef}
        style={{ minHeight: Math.max(256, height) + 24 }}
        className="w-full min-w-0 px-3 pt-4 pb-3 overflow-visible"
      >
        {renderChart()}
      </div>

      {/* Multi-series quiet legend */}
      {seriesKeys.length > 1 && effectiveKind !== 'pie' && (
        <div className="px-4 pb-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px] text-[var(--muted)]">
          {seriesKeys.map((k, idx) => (
            <span key={k} className="inline-flex items-center gap-1.5">
              <span
                className="w-2.5 h-2.5 rounded-[2px] inline-block"
                style={{ backgroundColor: SERIES_COLORS[idx % SERIES_COLORS.length] }}
              />
              <span>{k}</span>
            </span>
          ))}
        </div>
      )}

      {/* Expandable SQL + Raw Result Table Drawer */}
      {inspectOpen && (
        <div className="border-t border-[var(--border)] bg-[var(--bg)] rounded-b-xl overflow-hidden">
          <div className="px-4 py-2 border-b border-[var(--border)] flex items-center justify-between">
            <span className="font-mono text-[11.5px] text-[var(--muted)]">
              DuckDB SQL · {chart.result.rowCount} rows · {chart.result.elapsedMs}ms
            </span>
            <button
              type="button"
              onClick={() => void handleCopySql()}
              className="cursor-pointer inline-flex items-center gap-1 text-[12px] text-[var(--muted)] hover:text-[var(--fg)]"
            >
              {copiedSql ? (
                <Check className="w-3.5 h-3.5 text-emerald-500" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              <span>{copiedSql ? 'Copied' : 'Copy SQL'}</span>
            </button>
          </div>
          <pre className="px-4 py-3 font-mono text-[12px] leading-relaxed text-[var(--fg)] overflow-x-auto border-b border-[var(--border)] bg-[var(--code-bg)]">
            {chart.sql}
          </pre>

          <div className="overflow-x-auto max-h-52">
            <table className="w-full text-left border-collapse font-mono text-[11.5px] tabular-nums">
              <thead>
                <tr className="border-b border-[var(--border)] bg-[var(--surface)]">
                  {chart.result.columns.map((c) => (
                    <th
                      key={c}
                      className="px-3 py-1.5 font-medium text-[var(--muted)] whitespace-nowrap"
                    >
                      {c}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]/60">
                {chart.result.rows.slice(0, 20).map((row, idx) => (
                  <tr key={idx} className="hover:bg-[var(--surface-alt)]/50">
                    {chart.result.columns.map((c) => {
                      const v = row[c];
                      const formatted =
                        typeof v === 'number'
                          ? v.toLocaleString(undefined, { maximumFractionDigits: 4 })
                          : v === null || v === undefined
                            ? '—'
                            : String(v);
                      return (
                        <td
                          key={c}
                          className={`px-3 py-1.5 text-[var(--fg)] whitespace-nowrap ${
                            typeof v === 'number' ? 'text-right' : 'text-left'
                          }`}
                        >
                          {formatted}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
