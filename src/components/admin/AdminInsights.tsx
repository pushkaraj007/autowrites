import { useEffect, useMemo, useState } from 'react';
import firebaseConfig from '../../../firebase-applet-config.json';
import {
  deleteComment,
  fetchDailyStats,
  fetchInsightsStorageAndPerformance,
  fetchRecentComments,
  fetchTotalRegisteredUsersCount,
  type CollectionStorageBreakdown,
  type CommentItem,
  type ContentPerformanceItem,
  type DailyStatItem,
} from '../../services/firestoreService.ts';
import {
  getLosAngelesDateString,
  getNextResetInIST,
} from '../../services/tracking.ts';
import { formatDate } from '../../utils/markdown.ts';
import { useToast } from './AdminToast.tsx';

const FIREBASE_PROJECT_ID = firebaseConfig.projectId;
const FIREBASE_USAGE_URL = `https://console.firebase.google.com/project/${FIREBASE_PROJECT_ID}/usage`;
const FIREBASE_CONSOLE_URL = `https://console.firebase.google.com/project/${FIREBASE_PROJECT_ID}`;
const CLOUD_RUN_URL = `https://console.cloud.google.com/run?project=${FIREBASE_PROJECT_ID}`;

// Quota Constants for Firebase Free Spark Plan
const LIMIT_STORED_BYTES = 1024 * 1024 * 1024; // 1 GiB
const LIMIT_DAILY_READS = 50000;
const LIMIT_DAILY_WRITES = 20000;
const LIMIT_DAILY_DELETES = 20000;
const LIMIT_MONTHLY_OUTBOUND_BYTES = 10 * 1024 * 1024 * 1024; // 10 GiB

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function getUsageStatus(used: number, max: number): {
  percent: number;
  colorClass: string;
  barColor: string;
  isWarning: boolean;
} {
  const percent = Math.min(100, Math.round((used / max) * 100));
  if (percent > 85) {
    return {
      percent,
      colorClass: 'text-rose-600 dark:text-rose-400 font-semibold',
      barColor: 'bg-rose-500',
      isWarning: true,
    };
  }
  if (percent >= 60) {
    return {
      percent,
      colorClass: 'text-amber-600 dark:text-amber-400 font-medium',
      barColor: 'bg-amber-500',
      isWarning: false,
    };
  }
  return {
    percent,
    colorClass: 'text-[var(--muted)]',
    barColor: 'bg-[var(--accent)]',
    isWarning: false,
  };
}

interface AdminInsightsProps {
  onNavigateToMessages?: () => void;
  onNavigateToBilling?: () => void;
}

export function AdminInsights({
  onNavigateToMessages,
  onNavigateToBilling,
}: AdminInsightsProps) {
  const { toast } = useToast();

  const [loading, setLoading] = useState(true);
  const [dailyStats, setDailyStats] = useState<DailyStatItem[]>([]);
  const [contentPerformance, setContentPerformance] = useState<ContentPerformanceItem[]>([]);
  const [registeredUsersCount, setRegisteredUsersCount] = useState<number>(0);
  const [messagesCount, setMessagesCount] = useState<number>(0);
  const [recentComments, setRecentComments] = useState<CommentItem[]>([]);
  const [newCommentsCount, setNewCommentsCount] = useState<number>(0);
  const [storageData, setStorageData] = useState<{
    totalBytes: number;
    breakdown: CollectionStorageBreakdown[];
  }>({ totalBytes: 0, breakdown: [] });

  const [selectedChartDay, setSelectedChartDay] = useState<DailyStatItem | null>(null);
  const [deletingCommentId, setDeletingCommentId] = useState<string | null>(null);

  const resetTimeIST = useMemo(() => getNextResetInIST(), []);

  const loadData = async () => {
    setLoading(true);
    try {
      const [stats, bundle, users, comments] = await Promise.all([
        fetchDailyStats(30),
        fetchInsightsStorageAndPerformance({ includeEngagementCounts: true }),
        fetchTotalRegisteredUsersCount(),
        fetchRecentComments(30),
      ]);

      setMessagesCount(bundle.messagesCount);
      setDailyStats(stats);
      setContentPerformance(bundle.performance);
      setRegisteredUsersCount(users);
      setRecentComments(comments);
      setStorageData(bundle.storage);

      // Check new comments count since last visit
      try {
        const lastSeen = localStorage.getItem('pc_last_comments_seen');
        if (lastSeen) {
          const lastSeenTime = new Date(lastSeen).getTime();
          const fresh = comments.filter((c) => new Date(c.createdAt).getTime() > lastSeenTime);
          setNewCommentsCount(fresh.length);
        } else {
          setNewCommentsCount(0);
        }
        localStorage.setItem('pc_last_comments_seen', new Date().toISOString());
      } catch {
        // Ignore localStorage error
      }
    } catch (err) {
      console.error('Insights load error:', err);
      toast('Failed to load insights data', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, []);

  // Aggregated traffic numbers
  const trafficAggregates = useMemo(() => {
    const todayStr = getLosAngelesDateString();
    const todayItem = dailyStats.find((s) => s.day === todayStr) || {
      day: todayStr,
      pageViews: 0,
      visitors: 0,
      reads: 0,
      writes: 0,
      deletes: 0,
      bytesRead: 0,
    };

    const last7Days = dailyStats.slice(-7);
    const views7d = last7Days.reduce((acc, s) => acc + s.pageViews, 0);
    const visitors7d = last7Days.reduce((acc, s) => acc + s.visitors, 0);

    const views30d = dailyStats.reduce((acc, s) => acc + s.pageViews, 0);
    const visitors30d = dailyStats.reduce((acc, s) => acc + s.visitors, 0);

    const totalMonthBytesRead = dailyStats.reduce((acc, s) => acc + s.bytesRead, 0);

    return {
      today: todayItem,
      views7d,
      visitors7d,
      views30d,
      visitors30d,
      totalMonthBytesRead,
    };
  }, [dailyStats]);

  // Capacity calculations
  const capacityStats = useMemo(() => {
    const mediaItem = storageData.breakdown.find((b) => b.collection === 'media');
    const postsItem = storageData.breakdown.find((b) => b.collection === 'posts');

    const imageCount = mediaItem?.count || 0;
    const imageTotalMb = ((mediaItem?.bytes || 0) / (1024 * 1024)).toFixed(2);

    const freeBytes = Math.max(0, LIMIT_STORED_BYTES - storageData.totalBytes);
    // At ~250 KB per compressed image
    const estImagesRemaining = Math.max(0, Math.floor(freeBytes / (250 * 1024)));

    // Average post size
    const avgPostBytes =
      postsItem && postsItem.count > 0
        ? Math.max(500, Math.round(postsItem.bytes / postsItem.count))
        : 8000;
    const estPostsRemaining = Math.max(0, Math.floor(freeBytes / avgPostBytes));

    return {
      imageCount,
      imageTotalMb,
      estImagesRemaining,
      estPostsRemaining,
    };
  }, [storageData]);

  // Handle comment deletion
  const handleDeleteComment = async (commentId: string) => {
    const confirmed = window.confirm('Delete this comment permanently?');
    if (!confirmed) return;
    setDeletingCommentId(commentId);
    try {
      await deleteComment(commentId);
      setRecentComments((prev) => prev.filter((c) => c.id !== commentId));
      toast('Comment deleted.', 'success');
    } catch {
      toast('Failed to delete comment', 'error');
    } finally {
      setDeletingCommentId(null);
    }
  };

  // Quotas calculations
  const storageUsage = getUsageStatus(storageData.totalBytes, LIMIT_STORED_BYTES);
  const readsUsage = getUsageStatus(trafficAggregates.today.reads, LIMIT_DAILY_READS);
  const writesUsage = getUsageStatus(trafficAggregates.today.writes, LIMIT_DAILY_WRITES);
  const deletesUsage = getUsageStatus(trafficAggregates.today.deletes, LIMIT_DAILY_DELETES);
  const outboundUsage = getUsageStatus(
    trafficAggregates.totalMonthBytesRead,
    LIMIT_MONTHLY_OUTBOUND_BYTES,
  );

  return (
    <div className="space-y-10 text-[var(--fg)] pb-12">
      {/* External Direct Links & Reset Banner */}
      <div className="border border-[var(--border)] bg-[var(--surface)] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="space-y-1">
          <p className="font-mono text-[12px] text-[var(--muted)]">
            Daily Firebase Quotas · Resets at{' '}
            <strong className="text-[var(--fg)]">{resetTimeIST}</strong>
          </p>
          <p className="font-sans text-[12.5px] text-[var(--muted)]">
            The Firebase console is the authoritative source of truth for exact billing &amp; network metrics.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onNavigateToBilling && (
            <button
              type="button"
              onClick={onNavigateToBilling}
              className="cursor-pointer min-h-[44px] px-3.5 border border-[var(--accent)] bg-[var(--bg)] font-sans text-[13px] font-medium text-[var(--accent)] hover:bg-[var(--accent)] hover:text-[var(--accent-fg)] flex items-center gap-1.5 transition-colors"
              style={{ borderRadius: '4px' }}
            >
              <span>Zero-Bill &amp; Billing Guard →</span>
            </button>
          )}
          <a
            href={FIREBASE_USAGE_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="cursor-pointer min-h-[44px] px-3.5 border border-[var(--border)] bg-[var(--bg)] font-sans text-[13px] font-medium text-[var(--fg)] hover:border-[var(--accent)] hover:text-[var(--accent)] flex items-center gap-1.5 transition-colors"
            style={{ borderRadius: '4px' }}
          >
            <span>Open Firebase usage</span>
            <span className="font-mono text-[11px]">↗</span>
          </a>
          <a
            href={CLOUD_RUN_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="cursor-pointer min-h-[44px] px-3.5 border border-[var(--border)] bg-[var(--bg)] font-sans text-[13px] font-medium text-[var(--muted)] hover:text-[var(--fg)] hover:border-[var(--accent)] flex items-center gap-1.5 transition-colors"
            style={{ borderRadius: '4px' }}
          >
            <span>Server traffic</span>
            <span className="font-mono text-[11px]">↗</span>
          </a>
          <button
            type="button"
            onClick={loadData}
            disabled={loading}
            className="cursor-pointer min-h-[44px] px-3 border border-[var(--border)] bg-[var(--bg)] font-mono text-[12px] text-[var(--muted)] hover:text-[var(--fg)] flex items-center"
            style={{ borderRadius: '4px' }}
          >
            {loading ? 'Refreshing…' : '↻ Refresh'}
          </button>
        </div>
      </div>

      {/* SECTION A: Traffic */}
      <section className="space-y-4">
        <div className="flex items-center justify-between border-b border-[var(--border)] pb-2">
          <h2 className="font-serif text-[20px] font-medium">Traffic &amp; Reach</h2>
          <div className="flex items-center gap-3 sm:gap-4 font-mono text-[12px] text-[var(--muted)] flex-wrap">
            <span>Registered users: <strong className="text-[var(--fg)]">{registeredUsersCount}</strong></span>
            <span>·</span>
            {onNavigateToMessages ? (
              <button
                type="button"
                onClick={onNavigateToMessages}
                className="cursor-pointer text-[var(--muted)] hover:text-[var(--accent)] underline underline-offset-3"
              >
                Inquiries: <strong className="text-[var(--fg)]">{messagesCount}</strong>
              </button>
            ) : (
              <span>Inquiries: <strong className="text-[var(--fg)]">{messagesCount}</strong></span>
            )}
            <span>·</span>
            <span>New comments: <strong className="text-[var(--fg)]">{newCommentsCount}</strong></span>
          </div>
        </div>

        {/* Traffic Stat Matrix */}
        <div className="grid grid-cols-2 md:grid-cols-3 gap-px bg-[var(--border)] border border-[var(--border)]">
          <div className="bg-[var(--surface)] p-4 space-y-1">
            <span className="font-mono text-[11.5px] text-[var(--muted)] uppercase tracking-wider block">
              Today
            </span>
            <div className="font-serif text-[26px] font-semibold text-[var(--fg)]">
              {trafficAggregates.today.pageViews.toLocaleString()} <span className="font-sans text-[13px] font-normal text-[var(--muted)]">views</span>
            </div>
            <p className="font-mono text-[12px] text-[var(--muted)]">
              {trafficAggregates.today.visitors.toLocaleString()} unique visitors
            </p>
          </div>

          <div className="bg-[var(--surface)] p-4 space-y-1">
            <span className="font-mono text-[11.5px] text-[var(--muted)] uppercase tracking-wider block">
              Last 7 Days
            </span>
            <div className="font-serif text-[26px] font-semibold text-[var(--fg)]">
              {trafficAggregates.views7d.toLocaleString()} <span className="font-sans text-[13px] font-normal text-[var(--muted)]">views</span>
            </div>
            <p className="font-mono text-[12px] text-[var(--muted)]">
              {trafficAggregates.visitors7d.toLocaleString()} unique visitors
            </p>
          </div>

          <div className="bg-[var(--surface)] p-4 space-y-1 col-span-2 md:col-span-1">
            <span className="font-mono text-[11.5px] text-[var(--muted)] uppercase tracking-wider block">
              Last 30 Days
            </span>
            <div className="font-serif text-[26px] font-semibold text-[var(--fg)]">
              {trafficAggregates.views30d.toLocaleString()} <span className="font-sans text-[13px] font-normal text-[var(--muted)]">views</span>
            </div>
            <p className="font-mono text-[12px] text-[var(--muted)]">
              {trafficAggregates.visitors30d.toLocaleString()} unique visitors
            </p>
          </div>
        </div>

        {/* 30-Day SVG Bar Chart */}
        <div className="border border-[var(--border)] bg-[var(--surface)] p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="font-sans text-[13.5px] font-medium text-[var(--fg)]">
              30-Day Page Views Activity
            </h3>
            {selectedChartDay && (
              <span className="font-mono text-[12px] text-[var(--accent)]">
                {selectedChartDay.day}: {selectedChartDay.pageViews} views ({selectedChartDay.visitors} visitors)
              </span>
            )}
          </div>

          {dailyStats.length === 0 ? (
            <p className="py-8 text-center font-sans text-[13px] text-[var(--muted)]">
              No traffic recorded yet. Visits will plot here automatically.
            </p>
          ) : (
            <div className="w-full overflow-x-auto no-scrollbar pt-2 pb-1">
              {(() => {
                const maxViews = Math.max(10, ...dailyStats.map((d) => d.pageViews));
                const chartHeight = 90;
                const barWidth = 14;
                const gap = 5;
                const totalWidth = dailyStats.length * (barWidth + gap);

                return (
                  <svg
                    width={Math.max(totalWidth, 540)}
                    height={chartHeight + 24}
                    className="overflow-visible"
                    aria-label="30-day traffic chart"
                  >
                    {dailyStats.map((d, idx) => {
                      const h = Math.max(3, Math.round((d.pageViews / maxViews) * chartHeight));
                      const x = idx * (barWidth + gap);
                      const y = chartHeight - h;
                      const isSelected = selectedChartDay?.day === d.day;

                      return (
                        <g
                          key={d.day}
                          className="cursor-pointer group"
                          onClick={() => setSelectedChartDay(d)}
                        >
                          <rect
                            x={x}
                            y={y}
                            width={barWidth}
                            height={h}
                            className={`transition-colors ${
                              isSelected
                                ? 'fill-[var(--fg)]'
                                : 'fill-[var(--accent)] opacity-85 group-hover:opacity-100'
                            }`}
                            rx="1"
                          />
                          {idx % 5 === 0 && (
                            <text
                              x={x + barWidth / 2}
                              y={chartHeight + 16}
                              textAnchor="middle"
                              className="fill-[var(--muted)] font-mono text-[9.5px]"
                            >
                              {d.day.slice(5)}
                            </text>
                          )}
                        </g>
                      );
                    })}
                  </svg>
                );
              })()}
            </div>
          )}
        </div>
      </section>

      {/* SECTION B: Content Performance */}
      <section className="space-y-3">
        <div className="border-b border-[var(--border)] pb-2 flex items-center justify-between">
          <h2 className="font-serif text-[20px] font-medium">Content Performance</h2>
          <span className="font-mono text-[11.5px] text-[var(--muted)]">Top 10 Ranked by Views</span>
        </div>

        {contentPerformance.length === 0 ? (
          <p className="py-6 text-center font-sans text-[13.5px] text-[var(--muted)]">
            No published posts or projects to display.
          </p>
        ) : (
          <div className="border border-[var(--border)] divide-y divide-[var(--border)] bg-[var(--surface)]">
            {contentPerformance.map((item, idx) => (
              <div
                key={`${item.type}_${item.id}`}
                className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[13.5px] font-sans"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span className="font-mono text-[12px] text-[var(--muted)] w-5 text-right shrink-0">
                    {idx + 1}.
                  </span>
                  <span className="font-mono text-[11px] text-[var(--muted)] uppercase border border-[var(--border)] px-1.5 py-0.5 shrink-0" style={{ borderRadius: '2px' }}>
                    {item.type}
                  </span>
                  <span className="font-medium text-[var(--fg)] truncate">
                    {item.title}
                  </span>
                </div>

                <div className="flex items-center gap-4 sm:gap-6 font-mono text-[12px] text-[var(--muted)] shrink-0 pl-8 sm:pl-0">
                  <span>
                    <strong className="text-[var(--fg)]">{item.views.toLocaleString()}</strong> views
                  </span>
                  <span>
                    <strong className="text-[var(--fg)]">{item.likes}</strong> likes
                  </span>
                  <span>
                    <strong className="text-[var(--fg)]">{item.comments}</strong> comments
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* SECTION C: Usage vs Free Limits */}
      <section className="space-y-4">
        <div className="border-b border-[var(--border)] pb-2 flex flex-col sm:flex-row sm:items-baseline justify-between gap-1">
          <h2 className="font-serif text-[20px] font-medium">Usage vs Free Limits</h2>
          <span className="font-sans text-[12px] text-[var(--muted)]">
            Estimates counted by this site
          </span>
        </div>

        <div className="border border-[var(--border)] bg-[var(--surface)] p-5 space-y-5">
          {/* 1. Stored Data */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[13px] font-sans">
              <span className="font-medium text-[var(--fg)]">Stored Firestore Data</span>
              <span className="font-mono text-[12px]">
                {formatByteSize(storageData.totalBytes)} / 1.00 GiB{' '}
                <span className={`ml-1.5 ${storageUsage.colorClass}`}>({storageUsage.percent}%)</span>
              </span>
            </div>
            <div className="w-full h-2 bg-[var(--border)] overflow-hidden" style={{ borderRadius: '1px' }}>
              <div
                className={`h-full ${storageUsage.barColor}`}
                style={{ width: `${storageUsage.percent}%` }}
              />
            </div>
            {/* Breakdown per collection */}
            {storageData.breakdown.length > 0 && (
              <div className="pt-1 flex flex-wrap gap-x-4 gap-y-1 font-mono text-[11px] text-[var(--muted)]">
                {storageData.breakdown.map((b) => (
                  <span key={b.collection}>
                    {b.collection}: {formatByteSize(b.bytes)} ({b.count} docs)
                  </span>
                ))}
              </div>
            )}
            {storageUsage.isWarning && (
              <p className="font-sans text-[12px] text-rose-600 dark:text-rose-400">
                Warning: Firestore storage is nearing the free 1 GiB limit.
              </p>
            )}
          </div>

          {/* 2. Reads Today */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[13px] font-sans">
              <span className="font-medium text-[var(--fg)]">Document Reads Today</span>
              <span className="font-mono text-[12px]">
                {trafficAggregates.today.reads.toLocaleString()} / 50,000{' '}
                <span className={`ml-1.5 ${readsUsage.colorClass}`}>({readsUsage.percent}%)</span>
              </span>
            </div>
            <div className="w-full h-2 bg-[var(--border)] overflow-hidden" style={{ borderRadius: '1px' }}>
              <div
                className={`h-full ${readsUsage.barColor}`}
                style={{ width: `${readsUsage.percent}%` }}
              />
            </div>
            {readsUsage.isWarning && (
              <p className="font-sans text-[12px] text-rose-600 dark:text-rose-400">
                Warning: Reads have exceeded 85% of today's free quota.
              </p>
            )}
          </div>

          {/* 3. Writes Today */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[13px] font-sans">
              <span className="font-medium text-[var(--fg)]">Document Writes Today</span>
              <span className="font-mono text-[12px]">
                {trafficAggregates.today.writes.toLocaleString()} / 20,000{' '}
                <span className={`ml-1.5 ${writesUsage.colorClass}`}>({writesUsage.percent}%)</span>
              </span>
            </div>
            <div className="w-full h-2 bg-[var(--border)] overflow-hidden" style={{ borderRadius: '1px' }}>
              <div
                className={`h-full ${writesUsage.barColor}`}
                style={{ width: `${writesUsage.percent}%` }}
              />
            </div>
          </div>

          {/* 4. Deletes Today */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[13px] font-sans">
              <span className="font-medium text-[var(--fg)]">Document Deletes Today</span>
              <span className="font-mono text-[12px]">
                {trafficAggregates.today.deletes.toLocaleString()} / 20,000{' '}
                <span className={`ml-1.5 ${deletesUsage.colorClass}`}>({deletesUsage.percent}%)</span>
              </span>
            </div>
            <div className="w-full h-2 bg-[var(--border)] overflow-hidden" style={{ borderRadius: '1px' }}>
              <div
                className={`h-full ${deletesUsage.barColor}`}
                style={{ width: `${deletesUsage.percent}%` }}
              />
            </div>
          </div>

          {/* 5. Outbound Network */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[13px] font-sans">
              <span className="font-medium text-[var(--fg)]">Outbound Data Transfer This Month</span>
              <span className="font-mono text-[12px]">
                {formatByteSize(trafficAggregates.totalMonthBytesRead)} / 10.00 GiB{' '}
                <span className={`ml-1.5 ${outboundUsage.colorClass}`}>({outboundUsage.percent}%)</span>
              </span>
            </div>
            <div className="w-full h-2 bg-[var(--border)] overflow-hidden" style={{ borderRadius: '1px' }}>
              <div
                className={`h-full ${outboundUsage.barColor}`}
                style={{ width: `${outboundUsage.percent}%` }}
              />
            </div>
          </div>
        </div>
      </section>

      {/* SECTION D: Capacity Projections */}
      <section className="space-y-3">
        <div className="border-b border-[var(--border)] pb-2">
          <h2 className="font-serif text-[20px] font-medium">Storage Capacity &amp; Projections</h2>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="border border-[var(--border)] bg-[var(--surface)] p-4 space-y-1">
            <span className="font-mono text-[11.5px] text-[var(--muted)] uppercase tracking-wider block">
              Media Collection
            </span>
            <div className="font-serif text-[22px] font-semibold text-[var(--fg)]">
              {capacityStats.imageCount} images{' '}
              <span className="font-sans text-[13.5px] font-normal text-[var(--muted)]">
                ({capacityStats.imageTotalMb} MB)
              </span>
            </div>
            <p className="font-sans text-[13px] text-[var(--muted)] pt-1">
              ≈ {capacityStats.estImagesRemaining.toLocaleString()} more images uploadable at ~250 KB each.
            </p>
          </div>

          <div className="border border-[var(--border)] bg-[var(--surface)] p-4 space-y-1">
            <span className="font-mono text-[11.5px] text-[var(--muted)] uppercase tracking-wider block">
              Writing &amp; Project Headroom
            </span>
            <div className="font-serif text-[22px] font-semibold text-[var(--accent)]">
              ≈ {capacityStats.estPostsRemaining.toLocaleString()} more posts
            </div>
            <p className="font-sans text-[13px] text-[var(--muted)] pt-1">
              Calculated based on your average serialized post body and metadata size.
            </p>
          </div>
        </div>
      </section>

      {/* SECTION E: Recent Comments Moderation */}
      <section className="space-y-3">
        <div className="border-b border-[var(--border)] pb-2 flex items-center justify-between">
          <h2 className="font-serif text-[20px] font-medium">Comments Moderation</h2>
          <span className="font-mono text-[11.5px] text-[var(--muted)]">
            Latest {recentComments.length} comments
          </span>
        </div>

        {recentComments.length === 0 ? (
          <div className="border border-[var(--border)] bg-[var(--surface)] p-6 text-center font-sans text-[13.5px] text-[var(--muted)]">
            No comments yet.
          </div>
        ) : (
          <div className="border border-[var(--border)] divide-y divide-[var(--border)] bg-[var(--surface)]">
            {recentComments.map((c) => (
              <div key={c.id} className="p-4 flex items-start justify-between gap-4">
                <div className="space-y-1 min-w-0">
                  <div className="flex items-center gap-2 font-mono text-[12px]">
                    <span className="font-semibold text-[var(--fg)]">{c.author}</span>
                    <span className="text-[var(--muted)]">on</span>
                    <span className="text-[var(--accent)] truncate max-w-[200px]">{c.itemTitle}</span>
                    <span className="text-[var(--muted)]">· {formatDate(c.createdAt)}</span>
                  </div>
                  <p className="font-sans text-[13.5px] text-[var(--fg)] leading-relaxed">
                    {c.text}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => handleDeleteComment(c.id)}
                  disabled={deletingCommentId === c.id}
                  className="cursor-pointer min-h-[44px] px-3 font-sans text-[12.5px] text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 border border-transparent hover:border-rose-500/20 shrink-0"
                  style={{ borderRadius: '4px' }}
                >
                  {deletingCommentId === c.id ? 'Deleting…' : 'Delete'}
                </button>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
