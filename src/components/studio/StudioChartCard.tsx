import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ReferenceLine,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  BarChart3,
  Code2,
  Copy,
  CopyPlus,
  Download,
  Expand,
  FileSpreadsheet,
  Filter,
  Image as ImageIcon,
  MoreHorizontal,
  SlidersHorizontal,
  Table2,
  Trash2,
  TrendingUp,
  X,
} from 'lucide-react';
import type { ChartKind, ChartPayload } from '../../engine/types.ts';
import {
  exportRowsToCsvFile,
  exportRowsToXlsxFile,
  formatCellValue,
  formatCompactMetric,
} from '../../engine/workbenchEngine.ts';

const STUDIO_SERIES_COLORS = [
  '#2563EB', // Cobalt
  '#0EA5E9', // Sky
  '#10B981', // Emerald
  '#F59E0B', // Amber
  '#8B5CF6', // Violet
  '#EC4899', // Rose
];

const SWITCHABLE_KINDS: ReadonlyArray<{ id: ChartKind; label: string }> = [
  { id: 'bar', label: 'Bar' },
  { id: 'horizontal-bar', label: 'H-Bar' },
  { id: 'line', label: 'Line' },
  { id: 'area', label: 'Area' },
  { id: 'pie', label: 'Donut' },
];

interface StudioChartCardProps {
  chart: ChartPayload;
  height?: number;
  activeFilterValue?: string | null;
  onSelectCategory?: (value: string) => void;
  onQuickChangeKind?: (kind: ChartKind) => void;
  onDuplicate?: () => void;
  onEdit?: () => void;
  onRemove?: () => void;
}

function truncateLabel(raw: string, maxChars: number): string {
  const s = String(raw ?? '').trim();
  if (s.length <= maxChars) return s;
  return `${s.slice(0, Math.max(4, maxChars - 1))}…`;
}

function CompactYAxisTick({
  x = 0,
  y = 0,
  payload,
  maxChars,
}: {
  x?: number;
  y?: number;
  payload?: { value?: string | number };
  maxChars: number;
}) {
  const text = truncateLabel(String(payload?.value ?? ''), maxChars);
  return (
    <g transform={`translate(${x},${y})`}>
      <text
        x={-6}
        y={0}
        dy={4}
        textAnchor="end"
        fill="var(--muted)"
        fontSize={11}
        fontFamily="var(--font-sans)"
      >
        {text}
      </text>
    </g>
  );
}

interface CustomTooltipProps {
  active?: boolean;
  label?: string | number;
  payload?: Array<{ name?: string; value?: unknown; color?: string }>;
  isCurrency?: boolean;
  isPercent?: boolean;
  yLabel?: string;
}

function StudioTooltip({
  active,
  label,
  payload,
  isCurrency,
  isPercent,
  yLabel,
}: CustomTooltipProps) {
  if (!active || !payload || payload.length === 0) return null;
  return (
    <div className="rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-2 shadow-lg max-w-[240px]">
      {label !== undefined && label !== '' && (
        <div className="text-[12px] font-semibold text-[var(--fg)] pb-1.5 mb-1.5 border-b border-[var(--border)] truncate">
          {String(label)}
        </div>
      )}
      <div className="space-y-1">
        {payload.map((entry, idx) => {
          const numVal = typeof entry.value === 'number' ? entry.value : Number(entry.value);
          const formatted = Number.isFinite(numVal)
            ? formatCompactMetric(numVal, { isCurrency, isPercent })
            : String(entry.value ?? '');
          const name =
            entry.name && entry.name !== 'value' && entry.name !== 'y_val'
              ? entry.name
              : yLabel || 'Value';
          return (
            <div key={idx} className="flex items-center justify-between gap-3 text-[12px]">
              <span className="flex items-center gap-1.5 text-[var(--muted)] truncate">
                <span
                  className="w-2 h-2 rounded-full shrink-0"
                  style={{ backgroundColor: entry.color || STUDIO_SERIES_COLORS[0] }}
                />
                <span className="truncate">{name}</span>
              </span>
              <span className="font-mono font-semibold text-[var(--fg)] tabular-nums shrink-0">
                {formatted}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function exportChartSvgElement(container: HTMLDivElement | null, title: string) {
  if (!container) return;
  const svgEl = container.querySelector('svg.recharts-surface') as SVGSVGElement | null;
  if (!svgEl) return;

  const clone = svgEl.cloneNode(true) as SVGSVGElement;
  const rect = svgEl.getBoundingClientRect();
  const width = Math.max(400, Math.round(rect.width || 600));
  const height = Math.max(240, Math.round(rect.height || 320));
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('width', String(width));
  clone.setAttribute('height', String(height));

  // Resolve CSS variable fills/strokes so exported SVG renders cleanly standalone
  const styles = getComputedStyle(document.documentElement);
  const bg = styles.getPropertyValue('--surface').trim() || '#FFFFFF';
  const fg = styles.getPropertyValue('--fg').trim() || '#0F172A';
  const muted = styles.getPropertyValue('--muted').trim() || '#64748B';
  const border = styles.getPropertyValue('--border').trim() || '#E2E8F0';

  const bgRect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
  bgRect.setAttribute('width', '100%');
  bgRect.setAttribute('height', '100%');
  bgRect.setAttribute('fill', bg);
  clone.insertBefore(bgRect, clone.firstChild);

  let serialized = new XMLSerializer().serializeToString(clone);
  serialized = serialized
    .replace(/var\(--fg\)/g, fg)
    .replace(/var\(--muted\)/g, muted)
    .replace(/var\(--border\)/g, border)
    .replace(/var\(--surface\)/g, bg);

  const blob = new Blob([serialized], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const safeName = title.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'chart';
  const a = document.createElement('a');
  a.href = url;
  a.download = `${safeName}.svg`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function StudioChartCard({
  chart,
  height = 285,
  activeFilterValue,
  onSelectCategory,
  onQuickChangeKind,
  onDuplicate,
  onEdit,
  onRemove,
}: StudioChartCardProps) {
  const [showSql, setShowSql] = useState(false);
  const [viewMode, setViewMode] = useState<'chart' | 'table'>('chart');
  const [showAvgLine, setShowAvgLine] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [copiedSql, setCopiedSql] = useState(false);
  const [containerWidth, setContainerWidth] = useState(0);

  const chartBoxRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = chartBoxRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect?.width || 0;
      if (w > 0) setContainerWidth(Math.round(w));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [menuOpen]);

  useEffect(() => {
    if (!expanded) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [expanded]);

  const isCompact = !expanded && containerWidth > 0 && containerWidth < 430;
  const rows = chart.result.rows;
  const seriesKeys = chart.yKeys && chart.yKeys.length > 0 ? chart.yKeys : [chart.yKey];
  const isHorizontal = chart.chartKind === 'horizontal-bar' || Boolean(chart.horizontal);
  const effectiveKind: ChartKind = isHorizontal ? 'horizontal-bar' : chart.chartKind;

  const pieTotal = useMemo(() => {
    if (effectiveKind !== 'pie') return 0;
    return rows.reduce((sum, r) => sum + Math.max(0, Number(r[chart.yKey] || 0)), 0);
  }, [effectiveKind, rows, chart.yKey]);

  const seriesAverage = useMemo(() => {
    if (rows.length === 0 || seriesKeys.length !== 1) return null;
    const vals = rows.map((r) => Number(r[chart.yKey])).filter((n) => Number.isFinite(n));
    if (vals.length === 0) return null;
    return vals.reduce((a, b) => a + b, 0) / vals.length;
  }, [rows, seriesKeys.length, chart.yKey]);

  const formatTick = (val: unknown) => {
    const n = Number(val);
    if (!Number.isFinite(n)) return String(val ?? '');
    return formatCompactMetric(n, { isCurrency: chart.isCurrency, isPercent: chart.isPercent });
  };

  const handleCopySql = async () => {
    try {
      await navigator.clipboard.writeText(chart.sql);
      setCopiedSql(true);
      window.setTimeout(() => setCopiedSql(false), 1500);
    } catch {
      // Ignore
    }
  };

  const handlePointClick = (rawLabel: unknown) => {
    if (!onSelectCategory || rawLabel === null || rawLabel === undefined) return;
    onSelectCategory(String(rawLabel));
  };

  const supportsAvgLine =
    seriesKeys.length === 1 &&
    seriesAverage !== null &&
    effectiveKind !== 'pie' &&
    effectiveKind !== 'scatter';

  const renderChartBody = (targetHeight: number, compactLayout: boolean) => {
    if (rows.length === 0) {
      return (
        <div className="h-[220px] flex items-center justify-center text-[13px] text-[var(--muted)]">
          No matching rows for current filter selection.
        </div>
      );
    }

    if (viewMode === 'table') {
      return (
        <div
          className="overflow-auto sidebar-scroll rounded-lg border border-[var(--border)]"
          style={{ maxHeight: targetHeight }}
        >
          <table className="w-full border-collapse text-left text-[12px]">
            <thead className="sticky top-0 bg-[var(--surface-alt)] border-b border-[var(--border)]">
              <tr>
                {chart.result.columns.map((col) => (
                  <th
                    key={col}
                    className="px-3 py-2 font-semibold text-[var(--fg)] whitespace-nowrap"
                  >
                    {col}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]/60">
              {rows.map((row, idx) => {
                const labelVal = String(row[chart.xKey] ?? '');
                const isSelected = Boolean(activeFilterValue && activeFilterValue === labelVal);
                return (
                  <tr
                    key={idx}
                    onClick={() => handlePointClick(row[chart.xKey])}
                    className={`${onSelectCategory ? 'cursor-pointer' : ''} ${
                      isSelected
                        ? 'bg-[var(--accent-soft)]'
                        : 'hover:bg-[var(--surface-alt)]/50'
                    }`}
                  >
                    {chart.result.columns.map((col) => {
                      const val = row[col];
                      const isNum = typeof val === 'number';
                      return (
                        <td
                          key={col}
                          className={`px-3 py-1.5 whitespace-nowrap ${
                            isNum
                              ? 'font-mono tabular-nums font-medium text-[var(--fg)]'
                              : 'text-[var(--fg)]'
                          }`}
                        >
                          {isNum && (col === chart.yKey || seriesKeys.includes(col))
                            ? formatCompactMetric(val, {
                                isCurrency: chart.isCurrency,
                                isPercent: chart.isPercent,
                              })
                            : formatCellValue(val)}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      );
    }

    return (
      <div style={{ width: '100%', height: targetHeight }}>
        <ResponsiveContainer width="100%" height="100%">
          {effectiveKind === 'horizontal-bar' ? (
            <BarChart
              data={rows}
              layout="vertical"
              margin={{ top: 4, right: compactLayout ? 12 : 24, left: 2, bottom: 4 }}
            >
              <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="var(--border)" />
              <XAxis
                type="number"
                tickFormatter={formatTick}
                tick={{ fill: 'var(--muted)', fontSize: 11 }}
                axisLine={false}
                tickLine={false}
              />
              <YAxis
                type="category"
                dataKey={chart.xKey}
                width={compactLayout ? 96 : 138}
                axisLine={false}
                tickLine={false}
                tick={<CompactYAxisTick maxChars={compactLayout ? 13 : 20} />}
              />
              <Tooltip
                cursor={{ fill: 'var(--surface-alt)', opacity: 0.6 }}
                allowEscapeViewBox={{ x: false, y: false }}
                content={
                  <StudioTooltip
                    isCurrency={chart.isCurrency}
                    isPercent={chart.isPercent}
                    yLabel={chart.yLabel}
                  />
                }
              />
              {showAvgLine && seriesAverage !== null && (
                <ReferenceLine
                  x={seriesAverage}
                  stroke="#F59E0B"
                  strokeDasharray="4 4"
                  strokeWidth={1.5}
                  label={{
                    value: `Avg ${formatTick(seriesAverage)}`,
                    position: 'top',
                    fill: '#D97706',
                    fontSize: 10.5,
                  }}
                />
              )}
              <Bar
                dataKey={chart.yKey}
                radius={[0, 4, 4, 0]}
                barSize={compactLayout ? 16 : 20}
                className={onSelectCategory ? 'cursor-pointer' : undefined}
                onClick={(data) => {
                  const d = data as unknown as {
                    payload?: Record<string, unknown>;
                  } & Record<string, unknown>;
                  handlePointClick(d?.payload?.[chart.xKey] ?? d?.[chart.xKey]);
                }}
              >
                {rows.map((entry, idx) => {
                  const valStr = String(entry[chart.xKey] ?? '');
                  const dimmed = Boolean(activeFilterValue) && activeFilterValue !== valStr;
                  return (
                    <Cell
                      key={`cell-${idx}`}
                      fill={STUDIO_SERIES_COLORS[0]}
                      fillOpacity={dimmed ? 0.25 : 0.92}
                    />
                  );
                })}
              </Bar>
            </BarChart>
          ) : effectiveKind === 'line' ? (
            <LineChart
              data={rows}
              margin={{ top: 10, right: compactLayout ? 10 : 20, left: 0, bottom: 8 }}
            >
              <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--border)" />
              <XAxis
                dataKey={chart.xKey}
                tick={{ fill: 'var(--muted)', fontSize: 11 }}
                tickFormatter={(v) => truncateLabel(String(v), compactLayout ? 10 : 14)}
                interval={compactLayout ? 'preserveStartEnd' : 'equidistantPreserveStart'}
                axisLine={false}
                tickLine={false}
              />
              <YAxis
                width={compactLayout ? 48 : 60}
                tickFormatter={formatTick}
                tick={{ fill: 'var(--muted)', fontSize: 11 }}
                axisLine={false}
                tickLine={false}
              />
              <Tooltip
                allowEscapeViewBox={{ x: false, y: false }}
                content={
                  <StudioTooltip
                    isCurrency={chart.isCurrency}
                    isPercent={chart.isPercent}
                    yLabel={chart.yLabel}
                  />
                }
              />
              {showAvgLine && seriesAverage !== null && (
                <ReferenceLine
                  y={seriesAverage}
                  stroke="#F59E0B"
                  strokeDasharray="4 4"
                  strokeWidth={1.5}
                  label={{
                    value: `Avg ${formatTick(seriesAverage)}`,
                    position: 'insideTopRight',
                    fill: '#D97706',
                    fontSize: 10.5,
                  }}
                />
              )}
              {seriesKeys.length > 1 && <Legend wrapperStyle={{ fontSize: 11 }} />}
              {seriesKeys.map((sk, idx) => (
                <Line
                  key={sk}
                  type="monotone"
                  dataKey={sk}
                  stroke={STUDIO_SERIES_COLORS[idx % STUDIO_SERIES_COLORS.length]}
                  strokeWidth={2.2}
                  dot={{ r: 3 }}
                  activeDot={{ r: 5 }}
                />
              ))}
            </LineChart>
          ) : effectiveKind === 'area' ? (
            <AreaChart
              data={rows}
              margin={{ top: 10, right: compactLayout ? 10 : 20, left: 0, bottom: 8 }}
            >
              <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--border)" />
              <XAxis
                dataKey={chart.xKey}
                tick={{ fill: 'var(--muted)', fontSize: 11 }}
                tickFormatter={(v) => truncateLabel(String(v), compactLayout ? 10 : 14)}
                interval={compactLayout ? 'preserveStartEnd' : 'equidistantPreserveStart'}
                axisLine={false}
                tickLine={false}
              />
              <YAxis
                width={compactLayout ? 48 : 60}
                tickFormatter={formatTick}
                tick={{ fill: 'var(--muted)', fontSize: 11 }}
                axisLine={false}
                tickLine={false}
              />
              <Tooltip
                allowEscapeViewBox={{ x: false, y: false }}
                content={
                  <StudioTooltip
                    isCurrency={chart.isCurrency}
                    isPercent={chart.isPercent}
                    yLabel={chart.yLabel}
                  />
                }
              />
              {showAvgLine && seriesAverage !== null && (
                <ReferenceLine
                  y={seriesAverage}
                  stroke="#F59E0B"
                  strokeDasharray="4 4"
                  strokeWidth={1.5}
                  label={{
                    value: `Avg ${formatTick(seriesAverage)}`,
                    position: 'insideTopRight',
                    fill: '#D97706',
                    fontSize: 10.5,
                  }}
                />
              )}
              {seriesKeys.length > 1 && <Legend wrapperStyle={{ fontSize: 11 }} />}
              {seriesKeys.map((sk, idx) => (
                <Area
                  key={sk}
                  type="monotone"
                  dataKey={sk}
                  stroke={STUDIO_SERIES_COLORS[idx % STUDIO_SERIES_COLORS.length]}
                  fill={STUDIO_SERIES_COLORS[idx % STUDIO_SERIES_COLORS.length]}
                  fillOpacity={0.14}
                  strokeWidth={2.2}
                />
              ))}
            </AreaChart>
          ) : effectiveKind === 'pie' ? (
            <PieChart>
              <Tooltip
                allowEscapeViewBox={{ x: false, y: false }}
                content={
                  <StudioTooltip
                    isCurrency={chart.isCurrency}
                    isPercent={chart.isPercent}
                    yLabel={chart.yLabel}
                  />
                }
              />
              <Pie
                data={rows}
                dataKey={chart.yKey}
                nameKey={chart.xKey}
                cx="50%"
                cy="48%"
                innerRadius={compactLayout ? 48 : expanded ? 82 : 58}
                outerRadius={compactLayout ? 76 : expanded ? 128 : 92}
                paddingAngle={2}
                className={onSelectCategory ? 'cursor-pointer' : undefined}
                onClick={(data) => {
                  const d = data as unknown as {
                    payload?: Record<string, unknown>;
                  } & Record<string, unknown>;
                  handlePointClick(d?.payload?.[chart.xKey] ?? d?.[chart.xKey]);
                }}
              >
                {rows.map((entry, idx) => {
                  const valStr = String(entry[chart.xKey] ?? '');
                  const dimmed = Boolean(activeFilterValue) && activeFilterValue !== valStr;
                  return (
                    <Cell
                      key={`slice-${idx}`}
                      fill={STUDIO_SERIES_COLORS[idx % STUDIO_SERIES_COLORS.length]}
                      fillOpacity={dimmed ? 0.25 : 0.95}
                    />
                  );
                })}
              </Pie>
              <text
                x="50%"
                y="46%"
                textAnchor="middle"
                dominantBaseline="central"
                fill="var(--fg)"
                fontSize={compactLayout ? 13 : expanded ? 18 : 15}
                fontWeight={600}
                fontFamily="var(--font-mono)"
              >
                {formatCompactMetric(pieTotal, {
                  isCurrency: chart.isCurrency,
                  isPercent: chart.isPercent,
                })}
              </text>
              <text
                x="50%"
                y="54%"
                textAnchor="middle"
                dominantBaseline="central"
                fill="var(--muted)"
                fontSize={10.5}
              >
                Total
              </text>
              <Legend
                wrapperStyle={{ fontSize: 11 }}
                formatter={(val) => truncateLabel(String(val), compactLayout ? 14 : 20)}
              />
            </PieChart>
          ) : effectiveKind === 'scatter' ? (
            <ScatterChart
              margin={{ top: 8, right: compactLayout ? 10 : 20, left: 0, bottom: 8 }}
            >
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
              <XAxis
                type="number"
                dataKey={chart.xKey}
                name={chart.xLabel}
                tick={{ fill: 'var(--muted)', fontSize: 11 }}
                axisLine={false}
                tickLine={false}
              />
              <YAxis
                type="number"
                dataKey={chart.yKey}
                name={chart.yLabel}
                width={compactLayout ? 48 : 60}
                tickFormatter={formatTick}
                tick={{ fill: 'var(--muted)', fontSize: 11 }}
                axisLine={false}
                tickLine={false}
              />
              <Tooltip
                allowEscapeViewBox={{ x: false, y: false }}
                content={
                  <StudioTooltip
                    isCurrency={chart.isCurrency}
                    isPercent={chart.isPercent}
                    yLabel={chart.yLabel}
                  />
                }
              />
              <Scatter data={rows} fill={STUDIO_SERIES_COLORS[0]} fillOpacity={0.78} />
            </ScatterChart>
          ) : (
            <BarChart
              data={rows}
              margin={{ top: 10, right: compactLayout ? 8 : 16, left: 0, bottom: 8 }}
            >
              <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--border)" />
              <XAxis
                dataKey={chart.xKey}
                tick={{ fill: 'var(--muted)', fontSize: 11 }}
                tickFormatter={(v) => truncateLabel(String(v), compactLayout ? 10 : 14)}
                interval={0}
                axisLine={false}
                tickLine={false}
              />
              <YAxis
                width={compactLayout ? 48 : 60}
                tickFormatter={formatTick}
                tick={{ fill: 'var(--muted)', fontSize: 11 }}
                axisLine={false}
                tickLine={false}
              />
              <Tooltip
                cursor={{ fill: 'var(--surface-alt)', opacity: 0.6 }}
                allowEscapeViewBox={{ x: false, y: false }}
                content={
                  <StudioTooltip
                    isCurrency={chart.isCurrency}
                    isPercent={chart.isPercent}
                    yLabel={chart.yLabel}
                  />
                }
              />
              {showAvgLine && seriesAverage !== null && (
                <ReferenceLine
                  y={seriesAverage}
                  stroke="#F59E0B"
                  strokeDasharray="4 4"
                  strokeWidth={1.5}
                  label={{
                    value: `Avg ${formatTick(seriesAverage)}`,
                    position: 'insideTopRight',
                    fill: '#D97706',
                    fontSize: 10.5,
                  }}
                />
              )}
              {seriesKeys.length > 1 && <Legend wrapperStyle={{ fontSize: 11 }} />}
              {seriesKeys.map((sk, idx) => (
                <Bar
                  key={sk}
                  dataKey={sk}
                  fill={STUDIO_SERIES_COLORS[idx % STUDIO_SERIES_COLORS.length]}
                  radius={[4, 4, 0, 0]}
                  maxBarSize={compactLayout ? 28 : 42}
                  className={
                    onSelectCategory && seriesKeys.length === 1 ? 'cursor-pointer' : undefined
                  }
                  onClick={(data) => {
                    if (seriesKeys.length !== 1) return;
                    const d = data as unknown as {
                      payload?: Record<string, unknown>;
                    } & Record<string, unknown>;
                    handlePointClick(d?.payload?.[chart.xKey] ?? d?.[chart.xKey]);
                  }}
                >
                  {seriesKeys.length === 1 &&
                    rows.map((entry, rIdx) => {
                      const valStr = String(entry[chart.xKey] ?? '');
                      const dimmed = Boolean(activeFilterValue) && activeFilterValue !== valStr;
                      return (
                        <Cell
                          key={`bar-cell-${rIdx}`}
                          fill={STUDIO_SERIES_COLORS[0]}
                          fillOpacity={dimmed ? 0.25 : 0.92}
                        />
                      );
                    })}
                </Bar>
              ))}
            </BarChart>
          )}
        </ResponsiveContainer>
      </div>
    );
  };

  const chartHeight =
    isHorizontal && rows.length > 7
      ? Math.max(height, Math.min(440, rows.length * (isCompact ? 32 : 36)))
      : isCompact
        ? Math.max(235, height - 30)
        : height;

  return (
    <>
      <article className="border border-[var(--border)] bg-[var(--surface)] rounded-xl flex flex-col min-w-0">
        {/* Header Row */}
        <div className="px-4 pt-3.5 pb-2.5 border-b border-[var(--border)] flex flex-col gap-2">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 flex-1">
              <h3 className="text-[14.5px] font-semibold text-[var(--fg)] leading-snug truncate">
                {chart.title}
              </h3>
              <p className="text-[12px] text-[var(--muted)] truncate mt-0.5">
                {chart.subtitle}
                {onSelectCategory && !isCompact && (
                  <span className="text-[var(--accent-text)]"> · Click to cross-filter</span>
                )}
              </p>
            </div>

            <div className="flex items-center gap-1 shrink-0" ref={menuRef}>
              {onEdit && (
                <button
                  type="button"
                  onClick={onEdit}
                  title="Customize visual"
                  aria-label="Customize visual"
                  className="cursor-pointer min-h-[34px] px-2.5 rounded-md border border-[var(--border)] text-[12px] font-medium text-[var(--fg)] hover:border-[var(--accent)] hover:text-[var(--accent-text)] inline-flex items-center gap-1 whitespace-nowrap"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Edit</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => setExpanded(true)}
                title="Expand chart fullscreen"
                aria-label="Expand chart fullscreen"
                className="cursor-pointer min-h-[34px] min-w-[34px] inline-flex items-center justify-center rounded-md text-[var(--muted)] hover:text-[var(--fg)] hover:bg-[var(--surface-alt)]"
              >
                <Expand className="w-3.5 h-3.5" />
              </button>

              <div className="relative">
                <button
                  type="button"
                  onClick={() => setMenuOpen((v) => !v)}
                  aria-label="More chart actions"
                  className="cursor-pointer min-h-[34px] min-w-[34px] inline-flex items-center justify-center rounded-md text-[var(--muted)] hover:text-[var(--fg)] hover:bg-[var(--surface-alt)]"
                >
                  <MoreHorizontal className="w-4 h-4" />
                </button>

                {menuOpen && (
                  <div className="absolute right-0 mt-1 w-48 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] shadow-lg py-1 z-30">
                    {supportsAvgLine && (
                      <button
                        type="button"
                        onClick={() => {
                          setShowAvgLine((v) => !v);
                          setMenuOpen(false);
                        }}
                        className="cursor-pointer w-full px-3 py-2 text-left text-[12.5px] text-[var(--fg)] hover:bg-[var(--surface-alt)] inline-flex items-center gap-2"
                      >
                        <TrendingUp className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                        <span>{showAvgLine ? 'Hide Avg Line' : 'Show Avg Line'}</span>
                      </button>
                    )}
                    {onDuplicate && (
                      <button
                        type="button"
                        onClick={() => {
                          setMenuOpen(false);
                          onDuplicate();
                        }}
                        className="cursor-pointer w-full px-3 py-2 text-left text-[12.5px] text-[var(--fg)] hover:bg-[var(--surface-alt)] inline-flex items-center gap-2"
                      >
                        <CopyPlus className="w-3.5 h-3.5 text-[var(--muted)]" />
                        <span>Duplicate Visual</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setShowSql((v) => !v);
                        setMenuOpen(false);
                      }}
                      className="cursor-pointer w-full px-3 py-2 text-left text-[12.5px] text-[var(--fg)] hover:bg-[var(--surface-alt)] inline-flex items-center gap-2"
                    >
                      <Code2 className="w-3.5 h-3.5 text-[var(--muted)]" />
                      <span>{showSql ? 'Hide SQL' : 'Inspect SQL'}</span>
                    </button>
                    {viewMode === 'chart' && (
                      <button
                        type="button"
                        onClick={() => {
                          exportChartSvgElement(chartBoxRef.current, chart.title);
                          setMenuOpen(false);
                        }}
                        className="cursor-pointer w-full px-3 py-2 text-left text-[12.5px] text-[var(--fg)] hover:bg-[var(--surface-alt)] inline-flex items-center gap-2"
                      >
                        <ImageIcon className="w-3.5 h-3.5 text-[var(--muted)]" />
                        <span>Download SVG</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        exportRowsToCsvFile(chart.title, chart.result.columns, rows);
                        setMenuOpen(false);
                      }}
                      className="cursor-pointer w-full px-3 py-2 text-left text-[12.5px] text-[var(--fg)] hover:bg-[var(--surface-alt)] inline-flex items-center gap-2"
                    >
                      <Download className="w-3.5 h-3.5 text-[var(--muted)]" />
                      <span>Export CSV</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        exportRowsToXlsxFile(chart.title, 'ChartData', chart.result.columns, rows);
                        setMenuOpen(false);
                      }}
                      className="cursor-pointer w-full px-3 py-2 text-left text-[12.5px] text-[var(--fg)] hover:bg-[var(--surface-alt)] inline-flex items-center gap-2"
                    >
                      <FileSpreadsheet className="w-3.5 h-3.5 text-[var(--muted)]" />
                      <span>Export Excel</span>
                    </button>
                    {onRemove && (
                      <button
                        type="button"
                        onClick={() => {
                          setMenuOpen(false);
                          onRemove();
                        }}
                        className="cursor-pointer w-full px-3 py-2 text-left text-[12.5px] text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 inline-flex items-center gap-2 border-t border-[var(--border)] mt-1 pt-2"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Remove Visual</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Scroll-safe Visual Type Switcher + Chart/Table Toggle + Active Filter */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar min-w-0">
              {onQuickChangeKind && effectiveKind !== 'scatter' && viewMode === 'chart' && (
                <div className="flex items-center gap-0.5 p-0.5 rounded-lg bg-[var(--surface-alt)] shrink-0">
                  {SWITCHABLE_KINDS.map((k) => {
                    const active = effectiveKind === k.id;
                    return (
                      <button
                        key={k.id}
                        type="button"
                        onClick={() => onQuickChangeKind(k.id)}
                        className={`cursor-pointer px-2 py-1 rounded-md text-[11.5px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                          active
                            ? 'bg-[var(--surface)] text-[var(--fg)] shadow-xs'
                            : 'text-[var(--muted)] hover:text-[var(--fg)]'
                        }`}
                      >
                        {k.label}
                      </button>
                    );
                  })}
                </div>
              )}

              {/* 1-Tap Chart / Data Table Flip */}
              <div className="flex items-center gap-0.5 p-0.5 rounded-lg bg-[var(--surface-alt)] shrink-0">
                <button
                  type="button"
                  onClick={() => setViewMode('chart')}
                  title="Chart view"
                  aria-label="Chart view"
                  className={`cursor-pointer px-2 py-1 rounded-md text-[11.5px] inline-flex items-center gap-1 transition-colors ${
                    viewMode === 'chart'
                      ? 'bg-[var(--surface)] text-[var(--fg)] shadow-xs font-medium'
                      : 'text-[var(--muted)] hover:text-[var(--fg)]'
                  }`}
                >
                  <BarChart3 className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('table')}
                  title="Data table view"
                  aria-label="Data table view"
                  className={`cursor-pointer px-2 py-1 rounded-md text-[11.5px] inline-flex items-center gap-1 transition-colors ${
                    viewMode === 'table'
                      ? 'bg-[var(--surface)] text-[var(--fg)] shadow-xs font-medium'
                      : 'text-[var(--muted)] hover:text-[var(--fg)]'
                  }`}
                >
                  <Table2 className="w-3 h-3" />
                </button>
              </div>
            </div>

            {activeFilterValue && (
              <span className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[var(--accent-text)] shrink-0">
                <Filter className="w-3 h-3" />
                <span className="max-w-[110px] truncate">{activeFilterValue}</span>
              </span>
            )}
          </div>
        </div>

        {/* Responsive Chart / Data Table Viewport */}
        <div ref={chartBoxRef} className="p-3 sm:p-4 flex-1 min-w-0">
          {renderChartBody(chartHeight, isCompact)}
        </div>

        {/* Collapsible SQL Inspector */}
        {showSql && (
          <div className="px-4 py-3 border-t border-[var(--border)] bg-[var(--code-bg)] rounded-b-xl">
            <div className="flex items-center justify-between gap-2 mb-1.5">
              <span className="text-[11px] font-mono font-medium text-[var(--muted)]">
                DuckDB-Wasm SQL
              </span>
              <button
                type="button"
                onClick={() => void handleCopySql()}
                className="cursor-pointer inline-flex items-center gap-1 text-[11.5px] font-medium text-[var(--accent-text)] hover:underline"
              >
                <Copy className="w-3 h-3" />
                <span>{copiedSql ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
            <pre className="text-[11.5px] font-mono text-[var(--fg)] overflow-x-auto leading-relaxed">
              {chart.sql}
            </pre>
          </div>
        )}
      </article>

      {/* Fullscreen Chart Lightbox (Portaled at z-[100]) */}
      {expanded &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed inset-0 z-[100] bg-[var(--surface)] flex flex-col"
            role="dialog"
            aria-modal="true"
            aria-label={chart.title}
          >
            <div className="px-4 sm:px-6 py-3.5 border-b border-[var(--border)] flex items-center justify-between gap-3 shrink-0">
              <div className="min-w-0">
                <h3 className="text-[16px] font-bold text-[var(--fg)] truncate">{chart.title}</h3>
                <p className="text-[12px] text-[var(--muted)] truncate">{chart.subtitle}</p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {supportsAvgLine && (
                  <button
                    type="button"
                    onClick={() => setShowAvgLine((v) => !v)}
                    className={`cursor-pointer h-9 px-3 rounded-lg border text-[12px] font-medium inline-flex items-center gap-1.5 ${
                      showAvgLine
                        ? 'border-amber-500 bg-amber-500/10 text-amber-700 dark:text-amber-400'
                        : 'border-[var(--border)] text-[var(--fg)]'
                    }`}
                  >
                    <TrendingUp className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Avg Line</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setViewMode((m) => (m === 'chart' ? 'table' : 'chart'))}
                  className="cursor-pointer h-9 px-3 rounded-lg border border-[var(--border)] text-[12px] font-medium text-[var(--fg)] inline-flex items-center gap-1.5"
                >
                  {viewMode === 'chart' ? (
                    <>
                      <Table2 className="w-3.5 h-3.5" />
                      <span>Table</span>
                    </>
                  ) : (
                    <>
                      <BarChart3 className="w-3.5 h-3.5" />
                      <span>Chart</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setExpanded(false)}
                  aria-label="Close fullscreen chart"
                  className="cursor-pointer h-9 w-9 inline-flex items-center justify-center rounded-lg border border-[var(--border-strong)] text-[var(--fg)] hover:bg-[var(--surface-alt)]"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="flex-1 min-h-0 p-4 sm:p-6 overflow-auto">
              {renderChartBody(
                typeof window !== 'undefined' ? Math.max(360, window.innerHeight - 160) : 480,
                false,
              )}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
