import { useCallback, useEffect, useMemo, useState } from 'react';
import firebaseConfig from '../../../firebase-applet-config.json';
import {
  clearServerZeroBillCaches,
  DEFAULT_BILLING_GUARD_CONFIG,
  fetchBillingDailyLedger,
  fetchBillingGuardConfig,
  fetchServerBillingSummary,
  persistTodayBillingSnapshot,
  saveBillingGuardConfig,
} from '../../services/billingService.ts';
import {
  estimateStorageBreakdown,
  fetchDailyStats,
  fetchTotalRegisteredUsersCount,
  type DailyStatItem,
} from '../../services/firestoreService.ts';
import {
  getLosAngelesDateString,
  getNextResetInIST,
} from '../../services/tracking.ts';
import type {
  BillingDailyRecord,
  BillingGuardConfig,
  ServerBillingSummary,
} from '../../types.ts';
import { useToast } from './AdminToast.tsx';

const PROJECT_ID = firebaseConfig.projectId;
const GCP_BUDGETS_URL = `https://console.cloud.google.com/billing/budgets?project=${PROJECT_ID}`;
const GCP_BILLING_URL = `https://console.cloud.google.com/billing?project=${PROJECT_ID}`;
const GCP_CLOUD_RUN_URL = `https://console.cloud.google.com/run?project=${PROJECT_ID}`;
const GCP_QUOTAS_URL = `https://console.cloud.google.com/iam-admin/quotas?project=${PROJECT_ID}`;
const FIREBASE_USAGE_URL = `https://console.firebase.google.com/project/${PROJECT_ID}/usage`;
const AISTUDIO_API_KEYS_URL = 'https://aistudio.google.com/apikey';

// Published Google Cloud / Firebase Always-Free Tier Limits
const LIMIT_FS_READS_DAY = 50_000;
const LIMIT_FS_WRITES_DAY = 20_000;
const LIMIT_FS_DELETES_DAY = 20_000;
const LIMIT_FS_STORAGE_BYTES = 1024 * 1024 * 1024; // 1 GiB
const LIMIT_FS_EGRESS_MONTH_BYTES = 10 * 1024 * 1024 * 1024; // 10 GiB
const LIMIT_CLOUD_RUN_REQ_MONTH = 2_000_000;
const LIMIT_CLOUD_RUN_VCPU_SEC = 180_000;
const LIMIT_CLOUD_RUN_GIB_SEC = 360_000;
const LIMIT_AUTH_MAU = 50_000;

interface ChecklistItemDef {
  id: string;
  title: string;
  detail: string;
  actionLabel: string;
  href?: string;
  autoVerified?: boolean;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatUptime(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.floor(seconds / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hrs < 24) return `${hrs}h ${remMins}m`;
  const days = Math.floor(hrs / 24);
  return `${days}d ${hrs % 24}h`;
}

function formatUsd(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return '$0.00';
  if (amount < 0.01) return `$${amount.toFixed(4)}`;
  return `$${amount.toFixed(2)}`;
}

function formatInrFromUsd(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) return '₹0.00';
  return `₹${(usd * 84).toFixed(2)}`;
}

function getQuotaTone(used: number, max: number, alertPct = 75) {
  const pct = max > 0 ? Math.min(100, (used / max) * 100) : 0;
  if (pct >= 90) {
    return {
      pct,
      label: 'CRITICAL',
      textClass: 'text-rose-600 dark:text-rose-400',
      barClass: 'bg-rose-500',
    };
  }
  if (pct >= alertPct) {
    return {
      pct,
      label: 'ALERT',
      textClass: 'text-amber-600 dark:text-amber-400',
      barClass: 'bg-amber-500',
    };
  }
  return {
    pct,
    label: 'SAFE',
    textClass: 'text-emerald-600 dark:text-emerald-400',
    barClass: 'bg-emerald-500',
  };
}

interface UnifiedLedgerRow {
  day: string;
  reads: number;
  writes: number;
  deletes: number;
  bytesRead: number;
  geminiCalls: number;
  geminiBlocked: number;
  geminiTokens: number;
  groundedCalls: number;
  serverRequests: number;
  cacheHitsSaved: number;
  bytesSavedByCache: number;
  rateLimited: number;
  paidEquivUsd: number;
}

export function AdminBilling() {
  const { toast } = useToast();

  const [loading, setLoading] = useState(true);
  const [savingConfig, setSavingConfig] = useState(false);
  const [clearingCache, setClearingCache] = useState(false);
  const [togglingKillSwitch, setTogglingKillSwitch] = useState(false);

  const [savedConfig, setSavedConfig] = useState<BillingGuardConfig>(DEFAULT_BILLING_GUARD_CONFIG);
  const [draftConfig, setDraftConfig] = useState<BillingGuardConfig>(DEFAULT_BILLING_GUARD_CONFIG);
  const [serverSummary, setServerSummary] = useState<ServerBillingSummary | null>(null);
  const [billingLedger, setBillingLedger] = useState<BillingDailyRecord[]>([]);
  const [firestoreStats, setFirestoreStats] = useState<DailyStatItem[]>([]);
  const [storageBytes, setStorageBytes] = useState<number>(0);
  const [registeredUsers, setRegisteredUsers] = useState<number>(0);

  const [activeLogTab, setActiveLogTab] = useState<'ledger' | 'ai-events'>('ledger');
  const [tableSearch, setTableSearch] = useState('');

  const resetTimeIST = useMemo(() => getNextResetInIST(), []);

  const hasUnsavedChanges = useMemo(() => {
    const normalize = (c: BillingGuardConfig) =>
      JSON.stringify({
        zeroBillMode: c.zeroBillMode,
        emergencyAiKillSwitch: c.emergencyAiKillSwitch,
        allowSearchGrounding: c.allowSearchGrounding,
        allowBackgroundAutopilot: c.allowBackgroundAutopilot,
        dailyGeminiCallCap: c.dailyGeminiCallCap,
        dailyGeminiTokenCap: c.dailyGeminiTokenCap,
        monthlyGeminiTokenCap: c.monthlyGeminiTokenCap,
        monthlyBudgetCapUsd: c.monthlyBudgetCapUsd,
        firestoreReadAlertPct: c.firestoreReadAlertPct,
        firestoreWriteAlertPct: c.firestoreWriteAlertPct,
      });
    return normalize(savedConfig) !== normalize(draftConfig);
  }, [savedConfig, draftConfig]);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [cfg, dailyLedger, fsStats, storage, usersCount] = await Promise.all([
        fetchBillingGuardConfig(),
        fetchBillingDailyLedger(30),
        fetchDailyStats(30),
        estimateStorageBreakdown(),
        fetchTotalRegisteredUsersCount(),
      ]);

      setSavedConfig(cfg);
      setDraftConfig(cfg);
      setBillingLedger(dailyLedger);
      setFirestoreStats(fsStats);
      setStorageBytes(storage.totalBytes);
      setRegisteredUsers(usersCount);

      const summary = await fetchServerBillingSummary(cfg, dailyLedger);
      setServerSummary(summary);

      // Persist today's server AI & cache metrics to Firestore so ledger survives restarts
      if (
        summary.today.geminiCalls > 0 ||
        summary.today.geminiBlockedCalls > 0 ||
        summary.today.cacheHitsSaved > 0 ||
        summary.today.serverRequests > 0
      ) {
        void persistTodayBillingSnapshot(summary.today);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to load billing telemetry.';
      toast(message, 'error');
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleSaveGuardrails = async () => {
    setSavingConfig(true);
    try {
      const saved = await saveBillingGuardConfig(draftConfig);
      setSavedConfig(saved);
      setDraftConfig(saved);
      const summary = await fetchServerBillingSummary(saved);
      setServerSummary(summary);
      toast('Zero-Bill guardrails saved and enforced live on the server.', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to save guardrails.', 'error');
    } finally {
      setSavingConfig(false);
    }
  };

  const handleResetZeroBillDefaults = async () => {
    const next: BillingGuardConfig = {
      ...DEFAULT_BILLING_GUARD_CONFIG,
      completedChecklistIds: savedConfig.completedChecklistIds,
      updatedAt: new Date().toISOString(),
    };
    setDraftConfig(next);
    setSavingConfig(true);
    try {
      const saved = await saveBillingGuardConfig(next);
      setSavedConfig(saved);
      setDraftConfig(saved);
      const summary = await fetchServerBillingSummary(saved);
      setServerSummary(summary);
      toast('Strict $0.00 Zero-Bill defaults restored.', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to restore defaults.', 'error');
    } finally {
      setSavingConfig(false);
    }
  };

  const handleToggleEmergencyKillSwitch = async () => {
    const nextState = !savedConfig.emergencyAiKillSwitch;
    setTogglingKillSwitch(true);
    try {
      const updated: BillingGuardConfig = {
        ...savedConfig,
        emergencyAiKillSwitch: nextState,
        updatedAt: new Date().toISOString(),
      };
      const saved = await saveBillingGuardConfig(updated);
      setSavedConfig(saved);
      setDraftConfig((prev) => ({ ...prev, emergencyAiKillSwitch: saved.emergencyAiKillSwitch }));
      const summary = await fetchServerBillingSummary(saved);
      setServerSummary(summary);
      toast(
        nextState
          ? 'Emergency AI Kill Switch ENABLED — all Gemini endpoints are now blocked.'
          : 'Emergency AI Kill Switch disabled — daily caps remain enforced.',
        nextState ? 'info' : 'success',
      );
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to toggle AI kill switch.', 'error');
    } finally {
      setTogglingKillSwitch(false);
    }
  };

  const handleToggleChecklistItem = async (id: string) => {
    const exists = savedConfig.completedChecklistIds.includes(id);
    const nextIds = exists
      ? savedConfig.completedChecklistIds.filter((x) => x !== id)
      : [...savedConfig.completedChecklistIds, id];

    const updated: BillingGuardConfig = {
      ...savedConfig,
      completedChecklistIds: nextIds,
      updatedAt: new Date().toISOString(),
    };
    setSavedConfig(updated);
    setDraftConfig((prev) => ({ ...prev, completedChecklistIds: nextIds }));
    try {
      await saveBillingGuardConfig(updated);
    } catch {
      toast('Could not persist checklist state.', 'error');
    }
  };

  const handleClearCaches = async () => {
    setClearingCache(true);
    try {
      await clearServerZeroBillCaches();
      const summary = await fetchServerBillingSummary(savedConfig);
      setServerSummary(summary);
      toast('Server SEO, media, and resume RAM caches cleared.', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to clear caches.', 'error');
    } finally {
      setClearingCache(false);
    }
  };

  // Merge Firestore stats + Billing daily ledger + live server today
  const unifiedLedger = useMemo<UnifiedLedgerRow[]>(() => {
    const byDay = new Map<string, UnifiedLedgerRow>();
    const ensure = (day: string): UnifiedLedgerRow => {
      let row = byDay.get(day);
      if (!row) {
        row = {
          day,
          reads: 0,
          writes: 0,
          deletes: 0,
          bytesRead: 0,
          geminiCalls: 0,
          geminiBlocked: 0,
          geminiTokens: 0,
          groundedCalls: 0,
          serverRequests: 0,
          cacheHitsSaved: 0,
          bytesSavedByCache: 0,
          rateLimited: 0,
          paidEquivUsd: 0,
        };
        byDay.set(day, row);
      }
      return row;
    };

    for (const s of firestoreStats) {
      const r = ensure(s.day);
      r.reads = s.reads;
      r.writes = s.writes;
      r.deletes = s.deletes;
      r.bytesRead = s.bytesRead;
    }

    const allBilling = [...billingLedger];
    if (serverSummary?.today) {
      allBilling.push(serverSummary.today);
    }

    for (const b of allBilling) {
      const r = ensure(b.day);
      r.geminiCalls = Math.max(r.geminiCalls, b.geminiCalls);
      r.geminiBlocked = Math.max(r.geminiBlocked, b.geminiBlockedCalls);
      const tokens = b.geminiInputTokens + b.geminiOutputTokens + b.geminiThinkingTokens;
      r.geminiTokens = Math.max(r.geminiTokens, tokens);
      r.groundedCalls = Math.max(r.groundedCalls, b.geminiGroundedCalls);
      r.serverRequests = Math.max(r.serverRequests, b.serverRequests);
      r.cacheHitsSaved = Math.max(r.cacheHitsSaved, b.cacheHitsSaved);
      r.bytesSavedByCache = Math.max(r.bytesSavedByCache, b.bytesSavedByCache);
      r.rateLimited = Math.max(r.rateLimited, b.rateLimitedRequests);
      r.paidEquivUsd = Math.max(r.paidEquivUsd, b.estimatedPaidCostMicros / 1_000_000);
    }

    return Array.from(byDay.values()).sort((a, b) => b.day.localeCompare(a.day));
  }, [firestoreStats, billingLedger, serverSummary]);

  const todayKey = useMemo(() => getLosAngelesDateString(), []);

  const todayFs = useMemo(() => {
    return (
      firestoreStats.find((s) => s.day === todayKey) || {
        day: todayKey,
        reads: 0,
        writes: 0,
        deletes: 0,
        bytesRead: 0,
        pageViews: 0,
        visitors: 0,
      }
    );
  }, [firestoreStats, todayKey]);

  const monthBytesRead = useMemo(() => {
    const prefix = todayKey.slice(0, 7);
    return firestoreStats
      .filter((s) => s.day.startsWith(prefix))
      .reduce((acc, s) => acc + s.bytesRead, 0);
  }, [firestoreStats, todayKey]);

  const liveMetrics = serverSummary?.serverMetrics;
  const todayAi = serverSummary?.today;
  const mtdAi = serverSummary?.monthToDate;

  const todayAiTokens =
    (todayAi?.geminiInputTokens || 0) +
    (todayAi?.geminiOutputTokens || 0) +
    (todayAi?.geminiThinkingTokens || 0);
  const mtdAiTokens =
    (mtdAi?.geminiInputTokens || 0) +
    (mtdAi?.geminiOutputTokens || 0) +
    (mtdAi?.geminiThinkingTokens || 0);

  const totalCacheHits =
    (liveMetrics?.seoCacheHits || 0) +
    (liveMetrics?.mediaCacheHits || 0) +
    (liveMetrics?.resumeCacheHits || 0);
  const totalCacheMisses =
    (liveMetrics?.seoCacheMisses || 0) +
    (liveMetrics?.mediaCacheMisses || 0) +
    (liveMetrics?.resumeCacheMisses || 0);
  const cacheHitRatePct =
    totalCacheHits + totalCacheMisses > 0
      ? Math.round((totalCacheHits / (totalCacheHits + totalCacheMisses)) * 100)
      : 100;

  // Projected Monthly Bill calculation across Firestore + Cloud Run + Gemini
  const projectedMonthlyBillUsd = useMemo(() => {
    let overageUsd = 0;

    // Firestore overages (Blaze pricing after daily/monthly free tier)
    const extraReadsDay = Math.max(0, todayFs.reads - LIMIT_FS_READS_DAY);
    const extraWritesDay = Math.max(0, todayFs.writes - LIMIT_FS_WRITES_DAY);
    const extraDeletesDay = Math.max(0, todayFs.deletes - LIMIT_FS_DELETES_DAY);
    overageUsd += (extraReadsDay / 100_000) * 0.06 * 30;
    overageUsd += (extraWritesDay / 100_000) * 0.18 * 30;
    overageUsd += (extraDeletesDay / 100_000) * 0.02 * 30;

    const extraStorageGb = Math.max(0, (storageBytes - LIMIT_FS_STORAGE_BYTES) / (1024 ** 3));
    overageUsd += extraStorageGb * 0.18;

    const extraEgressGb = Math.max(0, (monthBytesRead - LIMIT_FS_EGRESS_MONTH_BYTES) / (1024 ** 3));
    overageUsd += extraEgressGb * 0.12;

    // Cloud Run overages after Always-Free tier
    if (liveMetrics) {
      const extraReqs = Math.max(0, liveMetrics.estimatedMonthlyRequests - LIMIT_CLOUD_RUN_REQ_MONTH);
      const extraVcpu = Math.max(0, liveMetrics.estimatedMonthlyVcpuSec - LIMIT_CLOUD_RUN_VCPU_SEC);
      const extraGib = Math.max(0, liveMetrics.estimatedMonthlyGibSec - LIMIT_CLOUD_RUN_GIB_SEC);
      overageUsd += (extraReqs / 1_000_000) * 0.4;
      overageUsd += extraVcpu * 0.000024;
      overageUsd += extraGib * 0.0000025;
    }

    // Gemini paid grounding or non-free-tier spend
    if (mtdAi) {
      overageUsd += mtdAi.effectiveZeroBillUsd;
    }

    return Number(overageUsd.toFixed(4));
  }, [todayFs, storageBytes, monthBytesRead, liveMetrics, mtdAi]);

  const inAppHardeningActive =
    savedConfig.zeroBillMode &&
    !savedConfig.allowSearchGrounding &&
    !savedConfig.allowBackgroundAutopilot;

  const checklistItems = useMemo<ChecklistItemDef[]>(
    () => [
      {
        id: 'in-app-guard',
        title: 'In-App Zero-Bill Mode ON, Grounding OFF, Background Autopilot Paused',
        detail:
          'Verified automatically from your live guardrail config. Stops unattended AI loops and $35/1k Search Grounding fees.',
        actionLabel: inAppHardeningActive ? 'Auto-Verified' : 'Enable Below',
        autoVerified: inAppHardeningActive,
      },
      {
        id: 'gcp-budget-alert',
        title: 'Create a $1.00 Google Cloud Billing Budget & Email Alerts (50% / 90% / 100%)',
        detail:
          'When you link your billing account, immediately set a $1 monthly budget on project ' +
          PROJECT_ID +
          ' so Google emails you before any charge occurs.',
        actionLabel: 'Open GCP Budgets',
        href: GCP_BUDGETS_URL,
      },
      {
        id: 'cloud-run-max-instances',
        title: 'Lock Cloud Run Scaling to min-instances=0 and max-instances=1',
        detail:
          'Prevents idle container charges (min=0 scales to zero) and blocks traffic bursts from spinning up multiple paid containers (max=1).',
        actionLabel: 'Open Cloud Run',
        href: GCP_CLOUD_RUN_URL,
      },
      {
        id: 'gcp-api-quotas',
        title: 'Set Hard Daily Quotas on Firestore & Generative Language APIs',
        detail:
          'In IAM & Admin → Quotas, cap daily API usage slightly below free-tier ceilings as a hard cloud-level circuit breaker.',
        actionLabel: 'Open IAM Quotas',
        href: GCP_QUOTAS_URL,
      },
      {
        id: 'gemini-api-plan',
        title: 'Confirm Gemini API Key Tier in Google AI Studio',
        detail:
          'Keep your GEMINI_API_KEY on the Free Tier project (or confirm pay-as-you-go caps) so model calls stay $0.00.',
        actionLabel: 'Open AI Studio Keys',
        href: AISTUDIO_API_KEYS_URL,
      },
      {
        id: 'firebase-usage-review',
        title: 'Review Firebase Blaze Free-Tier Allowances & Usage Dashboard',
        detail:
          'Confirm Firestore stays inside 50k reads/day, 20k writes/day, 1 GiB storage, and 10 GiB/month egress.',
        actionLabel: 'Open Firebase Usage',
        href: FIREBASE_USAGE_URL,
      },
    ],
    [inAppHardeningActive],
  );

  const checklistCompletedCount = useMemo(() => {
    return checklistItems.filter((item) =>
      item.id === 'in-app-guard'
        ? Boolean(item.autoVerified)
        : savedConfig.completedChecklistIds.includes(item.id),
    ).length;
  }, [checklistItems, savedConfig.completedChecklistIds]);

  const handleExportCsv = () => {
    const headers = [
      'Date (LA)',
      'Firestore Reads',
      'Firestore Writes',
      'Firestore Deletes',
      'Firestore Egress Bytes',
      'Gemini Calls',
      'Gemini Blocked Calls',
      'Gemini Total Tokens',
      'Grounded Calls',
      'Server Requests',
      'Cache Reads Saved',
      'Cache Egress Bytes Saved',
      'Rate-Limited Requests',
      'Worst-Case Paid Equiv (USD)',
    ];
    const rows = unifiedLedger.map((r) => [
      r.day,
      r.reads,
      r.writes,
      r.deletes,
      r.bytesRead,
      r.geminiCalls,
      r.geminiBlocked,
      r.geminiTokens,
      r.groundedCalls,
      r.serverRequests,
      r.cacheHitsSaved,
      r.bytesSavedByCache,
      r.rateLimited,
      r.paidEquivUsd.toFixed(4),
    ]);
    const csv = [headers.join(','), ...rows.map((row) => row.join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `zero-bill-ledger-${PROJECT_ID}-${todayKey}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    toast('Exported 30-day billing & quota ledger CSV.', 'success');
  };

  const filteredLedger = useMemo(() => {
    const q = tableSearch.trim().toLowerCase();
    if (!q) return unifiedLedger;
    return unifiedLedger.filter((r) => r.day.toLowerCase().includes(q));
  }, [unifiedLedger, tableSearch]);

  const filteredAiEvents = useMemo(() => {
    const events = serverSummary?.recentAiEvents || [];
    const q = tableSearch.trim().toLowerCase();
    if (!q) return events;
    return events.filter(
      (e) =>
        e.endpoint.toLowerCase().includes(q) ||
        e.model.toLowerCase().includes(q) ||
        e.status.toLowerCase().includes(q) ||
        (e.reason || '').toLowerCase().includes(q),
    );
  }, [serverSummary, tableSearch]);

  const fsReadTone = getQuotaTone(todayFs.reads, LIMIT_FS_READS_DAY, savedConfig.firestoreReadAlertPct);
  const fsWriteTone = getQuotaTone(todayFs.writes, LIMIT_FS_WRITES_DAY, savedConfig.firestoreWriteAlertPct);
  const fsDeleteTone = getQuotaTone(todayFs.deletes, LIMIT_FS_DELETES_DAY, 75);
  const fsStorageTone = getQuotaTone(storageBytes, LIMIT_FS_STORAGE_BYTES, 75);
  const fsEgressTone = getQuotaTone(monthBytesRead, LIMIT_FS_EGRESS_MONTH_BYTES, 75);

  const aiCallTone = getQuotaTone(
    todayAi?.geminiCalls || 0,
    Math.max(1, savedConfig.dailyGeminiCallCap),
    75,
  );
  const aiDailyTokenTone = getQuotaTone(
    todayAiTokens,
    Math.max(1, savedConfig.dailyGeminiTokenCap),
    75,
  );
  const aiMonthTokenTone = getQuotaTone(
    mtdAiTokens,
    Math.max(1, savedConfig.monthlyGeminiTokenCap),
    75,
  );

  const shieldLabel = savedConfig.emergencyAiKillSwitch
    ? 'AI LOCKED (KILL SWITCH ON)'
    : projectedMonthlyBillUsd === 0 && inAppHardeningActive
      ? 'ZERO-BILL SHIELD ACTIVE'
      : savedConfig.allowSearchGrounding
        ? 'PAID GROUNDING ENABLED'
        : 'MONITORING ACTIVE';

  const shieldToneClass = savedConfig.emergencyAiKillSwitch
    ? 'text-rose-600 dark:text-rose-400'
    : projectedMonthlyBillUsd === 0 && inAppHardeningActive
      ? 'text-emerald-600 dark:text-emerald-400'
      : 'text-amber-600 dark:text-amber-400';

  return (
    <div className="space-y-8 text-[var(--fg)] pb-14">
      {/* ===================================================================== */}
      {/* COMMAND HEADER: ZERO-BILL SHIELD & ACTIONS                            */}
      {/* ===================================================================== */}
      <div
        className="border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
        style={{ borderRadius: '4px' }}
      >
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h2 className="font-serif text-[21px] font-medium tracking-tight text-[var(--fg)]">
              Billing &amp; Zero-Bill Guard
            </h2>
            <span className={`font-mono text-[11px] font-semibold tracking-wider uppercase ${shieldToneClass}`}>
              {shieldLabel}
            </span>
          </div>
          <p className="font-mono text-[11.5px] text-[var(--muted)]">
            Project <strong className="text-[var(--fg)]">{PROJECT_ID}</strong> · Daily quotas reset at{' '}
            <strong className="text-[var(--fg)]">{resetTimeIST}</strong>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleToggleEmergencyKillSwitch()}
            disabled={togglingKillSwitch}
            className={`cursor-pointer min-h-[40px] px-3.5 font-sans text-[12.5px] font-semibold border transition-colors disabled:opacity-50 ${
              savedConfig.emergencyAiKillSwitch
                ? 'bg-rose-600 text-white border-rose-600 hover:bg-rose-700'
                : 'bg-[var(--bg)] text-rose-600 dark:text-rose-400 border-rose-500/40 hover:bg-rose-500/10'
            }`}
            style={{ borderRadius: '4px' }}
          >
            {togglingKillSwitch
              ? 'Updating…'
              : savedConfig.emergencyAiKillSwitch
                ? 'Unlock AI Kill Switch'
                : 'Emergency AI Kill Switch'}
          </button>

          <button
            type="button"
            onClick={handleExportCsv}
            className="cursor-pointer min-h-[40px] px-3.5 border border-[var(--border)] bg-[var(--bg)] font-sans text-[12.5px] font-medium text-[var(--fg)] hover:border-[var(--accent)] hover:text-[var(--accent)] transition-colors"
            style={{ borderRadius: '4px' }}
          >
            Export CSV
          </button>

          <a
            href={GCP_BILLING_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="cursor-pointer min-h-[40px] px-3.5 border border-[var(--border)] bg-[var(--bg)] font-sans text-[12.5px] font-medium text-[var(--fg)] hover:border-[var(--accent)] hover:text-[var(--accent)] flex items-center gap-1 transition-colors"
            style={{ borderRadius: '4px' }}
          >
            <span>GCP Billing</span>
            <span className="font-mono text-[11px]">↗</span>
          </a>

          <button
            type="button"
            onClick={() => void loadAll()}
            disabled={loading}
            className="cursor-pointer min-h-[40px] px-3 border border-[var(--border)] bg-[var(--bg)] font-mono text-[12px] text-[var(--muted)] hover:text-[var(--fg)] transition-colors disabled:opacity-50"
            style={{ borderRadius: '4px' }}
          >
            {loading ? 'Syncing…' : '↻ Sync'}
          </button>
        </div>
      </div>

      {/* ===================================================================== */}
      {/* TOP 4-METRIC KPI STRIP (SINGLE FLAT HAIRLINE GRID)                    */}
      {/* ===================================================================== */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-px bg-[var(--border)] border border-[var(--border)]">
        <div className="bg-[var(--surface)] p-4 sm:p-5 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--muted)]">
              Projected Monthly Bill
            </span>
            <span
              className={`font-mono text-[10.5px] font-semibold ${
                projectedMonthlyBillUsd === 0
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-amber-600 dark:text-amber-400'
              }`}
            >
              {projectedMonthlyBillUsd === 0 ? 'FREE TIER' : 'OVERAGE RISK'}
            </span>
          </div>
          <div className="font-mono tabular-nums text-[28px] font-semibold tracking-tight text-[var(--fg)]">
            {formatInrFromUsd(projectedMonthlyBillUsd)}
            <span className="text-[14px] font-normal text-[var(--muted)]">
              {' '}
              ({formatUsd(projectedMonthlyBillUsd)})
            </span>
          </div>
          <p className="font-mono tabular-nums text-[11.5px] text-[var(--muted)]">
            Paid-tier equiv: {formatUsd(mtdAi?.estimatedPaidCostUsd || 0)} · Cap:{' '}
            {formatUsd(savedConfig.monthlyBudgetCapUsd)}
          </p>
        </div>

        <div className="bg-[var(--surface)] p-4 sm:p-5 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--muted)]">
              Gemini Calls Today
            </span>
            <span className={`font-mono text-[10.5px] font-semibold ${aiCallTone.textClass}`}>
              {aiCallTone.label}
            </span>
          </div>
          <div className="font-mono tabular-nums text-[28px] font-semibold tracking-tight text-[var(--fg)]">
            {(todayAi?.geminiCalls || 0).toLocaleString()}
            <span className="text-[14px] font-normal text-[var(--muted)]">
              {' '}
              / {savedConfig.dailyGeminiCallCap}
            </span>
          </div>
          <p className="font-mono tabular-nums text-[11.5px] text-[var(--muted)]">
            {todayAi?.geminiGroundedCalls || 0} grounded · {todayAi?.geminiBlockedCalls || 0} blocked
          </p>
        </div>

        <div className="bg-[var(--surface)] p-4 sm:p-5 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--muted)]">
              Firestore Reads Today
            </span>
            <span className={`font-mono text-[10.5px] font-semibold ${fsReadTone.textClass}`}>
              {fsReadTone.pct.toFixed(1)}%
            </span>
          </div>
          <div className="font-mono tabular-nums text-[28px] font-semibold tracking-tight text-[var(--fg)]">
            {todayFs.reads.toLocaleString()}
            <span className="text-[14px] font-normal text-[var(--muted)]"> / 50k</span>
          </div>
          <p className="font-mono tabular-nums text-[11.5px] text-[var(--muted)]">
            Writes: {todayFs.writes.toLocaleString()} / 20k · Storage: {formatBytes(storageBytes)}
          </p>
        </div>

        <div className="bg-[var(--surface)] p-4 sm:p-5 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--muted)]">
              RAM Cache Shield
            </span>
            <span className="font-mono text-[10.5px] font-semibold text-emerald-600 dark:text-emerald-400">
              ACTIVE
            </span>
          </div>
          <div className="font-mono tabular-nums text-[28px] font-semibold tracking-tight text-[var(--fg)]">
            {cacheHitRatePct}%
            <span className="text-[14px] font-normal text-[var(--muted)]"> hit rate</span>
          </div>
          <p className="font-mono tabular-nums text-[11.5px] text-[var(--muted)]">
            {(liveMetrics?.readsSavedByCache || 0).toLocaleString()} reads &amp;{' '}
            {formatBytes(liveMetrics?.bytesSavedByCache || 0)} saved
          </p>
        </div>
      </div>

      {/* ===================================================================== */}
      {/* AUTO-STOP FREE-QUOTA CIRCUIT BREAKER                                  */}
      {/* ===================================================================== */}
      {serverSummary?.quotaBreaker && (
        <section
          className={`border p-4 sm:p-5 space-y-3 ${
            serverSummary.quotaBreaker.tripped
              ? 'border-rose-500/50 bg-rose-500/5'
              : 'border-[var(--border)] bg-[var(--surface)]'
          }`}
          style={{ borderRadius: '4px' }}
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <div className="flex items-center gap-2">
                <span
                  className={`font-mono text-[10.5px] uppercase tracking-wider px-2 py-0.5 border font-semibold ${
                    serverSummary.quotaBreaker.tripped
                      ? 'border-rose-500/40 text-rose-600 dark:text-rose-400 bg-rose-500/10'
                      : serverSummary.quotaBreaker.armed
                        ? 'border-emerald-500/40 text-emerald-600 dark:text-emerald-400 bg-emerald-500/10'
                        : 'border-amber-500/40 text-amber-600 dark:text-amber-400 bg-amber-500/10'
                  }`}
                  style={{ borderRadius: '2px' }}
                >
                  {serverSummary.quotaBreaker.tripped
                    ? 'PAUSED · AUTO-STOP TRIGGERED'
                    : serverSummary.quotaBreaker.armed
                      ? 'ARMED · AUTO-STOP ON FREE QUOTA'
                      : 'DISARMED · ZERO-BILL MODE OFF'}
                </span>
                <span className="font-mono text-[11px] text-[var(--muted)]">
                  Auto-resumes in {serverSummary.quotaBreaker.resetLabel}
                </span>
              </div>
              <p className="font-sans text-[13px] text-[var(--muted)] mt-1.5">
                {serverSummary.quotaBreaker.tripped
                  ? serverSummary.quotaBreaker.reason
                  : 'If traffic, bandwidth, or server Firestore reads ever hit the free-tier ceiling, public pages automatically pause (HTTP 503) until the quota resets — while /admin stays open.'}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 pt-1 font-mono text-[11.5px] tabular-nums">
            <div className="border border-[var(--border)] bg-[var(--bg)] p-2.5" style={{ borderRadius: '3px' }}>
              <div className="text-[10.5px] text-[var(--muted)] uppercase">Daily Reqs Cap</div>
              <div className="text-[var(--fg)] font-semibold mt-0.5">
                {serverSummary.quotaBreaker.dailyRequests.toLocaleString()} /{' '}
                {serverSummary.quotaBreaker.dailyRequestCap.toLocaleString()}
              </div>
            </div>
            <div className="border border-[var(--border)] bg-[var(--bg)] p-2.5" style={{ borderRadius: '3px' }}>
              <div className="text-[10.5px] text-[var(--muted)] uppercase">Daily Egress Cap</div>
              <div className="text-[var(--fg)] font-semibold mt-0.5">
                {formatBytes(serverSummary.quotaBreaker.dailyEgressBytes)} /{' '}
                {formatBytes(serverSummary.quotaBreaker.dailyEgressCapBytes)}
              </div>
            </div>
            <div className="border border-[var(--border)] bg-[var(--bg)] p-2.5" style={{ borderRadius: '3px' }}>
              <div className="text-[10.5px] text-[var(--muted)] uppercase">Monthly Reqs Cap</div>
              <div className="text-[var(--fg)] font-semibold mt-0.5">
                {serverSummary.quotaBreaker.monthlyRequests.toLocaleString()} /{' '}
                {serverSummary.quotaBreaker.monthlyRequestCap.toLocaleString()}
              </div>
            </div>
            <div className="border border-[var(--border)] bg-[var(--bg)] p-2.5" style={{ borderRadius: '3px' }}>
              <div className="text-[10.5px] text-[var(--muted)] uppercase">Server FS Reads Cap</div>
              <div className="text-[var(--fg)] font-semibold mt-0.5">
                {serverSummary.quotaBreaker.dailyServerReads.toLocaleString()} /{' '}
                {serverSummary.quotaBreaker.dailyServerReadCap.toLocaleString()}
              </div>
            </div>
          </div>
        </section>
      )}

      {/* ===================================================================== */}
      {/* 4-SERVICE FREE-TIER QUOTA MATRIX                                      */}
      {/* ===================================================================== */}
      <section className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2 border-b border-[var(--border)] pb-2">
          <div>
            <h3 className="font-serif text-[20px] font-medium text-[var(--fg)]">
              Always-Free Quota Allowances
            </h3>
            <p className="font-sans text-[12.5px] text-[var(--muted)]">
              Live tracking against Google Cloud &amp; Firebase free-tier limits across every service used by this app.
            </p>
          </div>
          <span className="font-mono text-[11px] text-[var(--muted)]">
            Server uptime: {liveMetrics ? formatUptime(serverSummary.uptimeSeconds) : '—'} · RSS:{' '}
            {serverSummary ? `${serverSummary.memoryRssMb} MB` : '—'}
          </span>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* 1. Cloud Firestore */}
          <div
            className="border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5 space-y-4"
            style={{ borderRadius: '4px' }}
          >
            <div className="flex items-center justify-between border-b border-[var(--border)] pb-2.5">
              <div>
                <h4 className="font-sans text-[14px] font-semibold text-[var(--fg)]">
                  Cloud Firestore
                </h4>
                <p className="font-mono text-[11px] text-[var(--muted)]">
                  Blaze Always-Free Daily &amp; Monthly Allowance
                </p>
              </div>
              <a
                href={FIREBASE_USAGE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="font-mono text-[11.5px] text-[var(--accent)] hover:underline"
              >
                Console ↗
              </a>
            </div>

            <div className="space-y-3">
              {[
                {
                  label: 'Daily Reads',
                  usedText: `${todayFs.reads.toLocaleString()} / 50,000`,
                  tone: fsReadTone,
                },
                {
                  label: 'Daily Writes',
                  usedText: `${todayFs.writes.toLocaleString()} / 20,000`,
                  tone: fsWriteTone,
                },
                {
                  label: 'Daily Deletes',
                  usedText: `${todayFs.deletes.toLocaleString()} / 20,000`,
                  tone: fsDeleteTone,
                },
                {
                  label: 'Stored Data',
                  usedText: `${formatBytes(storageBytes)} / 1.00 GB`,
                  tone: fsStorageTone,
                },
                {
                  label: 'Monthly Egress',
                  usedText: `${formatBytes(monthBytesRead)} / 10.00 GB`,
                  tone: fsEgressTone,
                },
              ].map((row) => (
                <div key={row.label} className="space-y-1">
                  <div className="flex items-center justify-between font-mono text-[11.5px] tabular-nums">
                    <span className="text-[var(--fg)]">{row.label}</span>
                    <span className={row.tone.textClass}>
                      {row.usedText} ({row.tone.pct.toFixed(1)}%)
                    </span>
                  </div>
                  <div className="h-1.5 w-full bg-[var(--bg)] border border-[var(--border)] overflow-hidden">
                    <div
                      className={`h-full ${row.tone.barClass} transition-all`}
                      style={{ width: `${Math.max(row.tone.pct > 0 ? 1.5 : 0, row.tone.pct)}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* 2. Gemini API & Editorial Autopilot */}
          <div
            className="border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5 space-y-4"
            style={{ borderRadius: '4px' }}
          >
            <div className="flex items-center justify-between border-b border-[var(--border)] pb-2.5">
              <div>
                <h4 className="font-sans text-[14px] font-semibold text-[var(--fg)]">
                  Gemini API &amp; Editorial Autopilot
                </h4>
                <p className="font-mono text-[11px] text-[var(--muted)]">
                  Hard Server-Side Token, Call &amp; Grounding Gates
                </p>
              </div>
              <a
                href={AISTUDIO_API_KEYS_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="font-mono text-[11.5px] text-[var(--accent)] hover:underline"
              >
                API Keys ↗
              </a>
            </div>

            <div className="space-y-3">
              {[
                {
                  label: 'Today Calls',
                  usedText: `${(todayAi?.geminiCalls || 0).toLocaleString()} / ${savedConfig.dailyGeminiCallCap.toLocaleString()}`,
                  tone: aiCallTone,
                },
                {
                  label: 'Today Tokens',
                  usedText: `${todayAiTokens.toLocaleString()} / ${savedConfig.dailyGeminiTokenCap.toLocaleString()}`,
                  tone: aiDailyTokenTone,
                },
                {
                  label: 'Month-to-Date Tokens',
                  usedText: `${mtdAiTokens.toLocaleString()} / ${savedConfig.monthlyGeminiTokenCap.toLocaleString()}`,
                  tone: aiMonthTokenTone,
                },
              ].map((row) => (
                <div key={row.label} className="space-y-1">
                  <div className="flex items-center justify-between font-mono text-[11.5px] tabular-nums">
                    <span className="text-[var(--fg)]">{row.label}</span>
                    <span className={row.tone.textClass}>
                      {row.usedText} ({row.tone.pct.toFixed(1)}%)
                    </span>
                  </div>
                  <div className="h-1.5 w-full bg-[var(--bg)] border border-[var(--border)] overflow-hidden">
                    <div
                      className={`h-full ${row.tone.barClass} transition-all`}
                      style={{ width: `${Math.max(row.tone.pct > 0 ? 1.5 : 0, row.tone.pct)}%` }}
                    />
                  </div>
                </div>
              ))}

              <div className="pt-2 border-t border-[var(--border)] grid grid-cols-2 gap-3 font-mono text-[11.5px] tabular-nums">
                <div>
                  <span className="text-[var(--muted)] block">Search Grounding ($35/1k)</span>
                  <span
                    className={
                      savedConfig.allowSearchGrounding
                        ? 'text-amber-600 dark:text-amber-400 font-semibold'
                        : 'text-emerald-600 dark:text-emerald-400 font-semibold'
                    }
                  >
                    {savedConfig.allowSearchGrounding ? 'OPTED IN' : 'BLOCKED ($0.00)'} ·{' '}
                    {mtdAi?.geminiGroundedCalls || 0} MTD
                  </span>
                </div>
                <div>
                  <span className="text-[var(--muted)] block">Background 6h Autopilot</span>
                  <span
                    className={
                      savedConfig.zeroBillMode && !savedConfig.allowBackgroundAutopilot
                        ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                        : 'text-amber-600 dark:text-amber-400 font-semibold'
                    }
                  >
                    {savedConfig.zeroBillMode && !savedConfig.allowBackgroundAutopilot
                      ? 'PAUSED (SAFE)'
                      : 'AUTO-RUNNING'}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* 3. Cloud Run & RAM Cache Shield */}
          <div
            className="border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5 space-y-4"
            style={{ borderRadius: '4px' }}
          >
            <div className="flex items-center justify-between border-b border-[var(--border)] pb-2.5">
              <div>
                <h4 className="font-sans text-[14px] font-semibold text-[var(--fg)]">
                  Cloud Run &amp; Server Cache Shield
                </h4>
                <p className="font-mono text-[11px] text-[var(--muted)]">
                  Always-Free: 2M req · 180k vCPU-s · 360k GiB-s / mo
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleClearCaches()}
                disabled={clearingCache}
                className="cursor-pointer font-mono text-[11.5px] text-[var(--accent)] hover:underline disabled:opacity-50"
              >
                {clearingCache ? 'Clearing…' : 'Clear RAM Cache'}
              </button>
            </div>

            <div className="space-y-3">
              {[
                {
                  label: 'Est. Monthly Requests',
                  usedText: `${(liveMetrics?.estimatedMonthlyRequests || 0).toLocaleString()} / 2,000,000`,
                  tone: getQuotaTone(
                    liveMetrics?.estimatedMonthlyRequests || 0,
                    LIMIT_CLOUD_RUN_REQ_MONTH,
                    75,
                  ),
                },
                {
                  label: 'Est. Monthly vCPU-sec',
                  usedText: `${(liveMetrics?.estimatedMonthlyVcpuSec || 0).toLocaleString()} / 180,000`,
                  tone: getQuotaTone(
                    liveMetrics?.estimatedMonthlyVcpuSec || 0,
                    LIMIT_CLOUD_RUN_VCPU_SEC,
                    75,
                  ),
                },
                {
                  label: 'Est. Monthly GiB-sec',
                  usedText: `${(liveMetrics?.estimatedMonthlyGibSec || 0).toLocaleString()} / 360,000`,
                  tone: getQuotaTone(
                    liveMetrics?.estimatedMonthlyGibSec || 0,
                    LIMIT_CLOUD_RUN_GIB_SEC,
                    75,
                  ),
                },
              ].map((row) => (
                <div key={row.label} className="space-y-1">
                  <div className="flex items-center justify-between font-mono text-[11.5px] tabular-nums">
                    <span className="text-[var(--fg)]">{row.label}</span>
                    <span className={row.tone.textClass}>
                      {row.usedText} ({row.tone.pct.toFixed(2)}%)
                    </span>
                  </div>
                  <div className="h-1.5 w-full bg-[var(--bg)] border border-[var(--border)] overflow-hidden">
                    <div
                      className={`h-full ${row.tone.barClass} transition-all`}
                      style={{ width: `${Math.max(row.tone.pct > 0 ? 1.5 : 0, row.tone.pct)}%` }}
                    />
                  </div>
                </div>
              ))}

              <div className="pt-2 border-t border-[var(--border)] grid grid-cols-3 gap-2 font-mono text-[11px] tabular-nums text-[var(--muted)]">
                <div>
                  <span className="block">SEO Cache</span>
                  <strong className="text-[var(--fg)]">
                    {liveMetrics?.seoCacheHits || 0}h / {liveMetrics?.seoCacheMisses || 0}m
                  </strong>
                </div>
                <div>
                  <span className="block">Media Cache</span>
                  <strong className="text-[var(--fg)]">
                    {liveMetrics?.mediaCacheHits || 0}h / {liveMetrics?.mediaCacheMisses || 0}m (
                    {liveMetrics?.mediaCacheEntries || 0} items)
                  </strong>
                </div>
                <div>
                  <span className="block">Bot Throttled</span>
                  <strong className="text-[var(--fg)]">
                    {liveMetrics?.rateLimitedRequests || 0} blocked ({liveMetrics?.crawlerRequests || 0}{' '}
                    bots)
                  </strong>
                </div>
              </div>
            </div>
          </div>

          {/* 4. Auth, Email & Public Rate Shields */}
          <div
            className="border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5 space-y-4"
            style={{ borderRadius: '4px' }}
          >
            <div className="flex items-center justify-between border-b border-[var(--border)] pb-2.5">
              <div>
                <h4 className="font-sans text-[14px] font-semibold text-[var(--fg)]">
                  Auth, Email &amp; Anti-Spike Shields
                </h4>
                <p className="font-mono text-[11px] text-[var(--muted)]">
                  Active Zero-Bill Optimizations Built Into Runtime
                </p>
              </div>
              <span className="font-mono text-[11px] text-emerald-600 dark:text-emerald-400 font-semibold">
                $0.00 FIXED
              </span>
            </div>

            <div className="space-y-2.5 font-sans text-[12.5px]">
              <div className="flex items-center justify-between py-1 border-b border-[var(--border)]/60">
                <span className="text-[var(--muted)]">Firebase Auth Registered Users</span>
                <span className="font-mono tabular-nums text-[12px] text-[var(--fg)]">
                  {registeredUsers.toLocaleString()} / {LIMIT_AUTH_MAU.toLocaleString()} MAU
                </span>
              </div>
              <div className="flex items-center justify-between py-1 border-b border-[var(--border)]/60">
                <span className="text-[var(--muted)]">Sitemap &amp; RSS Firestore Protection</span>
                <span className="font-mono text-[11.5px] text-emerald-600 dark:text-emerald-400">
                  15-min RAM Cache · 30 req/min
                </span>
              </div>
              <div className="flex items-center justify-between py-1 border-b border-[var(--border)]/60">
                <span className="text-[var(--muted)]">Media &amp; Resume Egress Protection</span>
                <span className="font-mono text-[11.5px] text-emerald-600 dark:text-emerald-400">
                  30m / 10m RAM Cache · 24 MiB cap
                </span>
              </div>
              <div className="flex items-center justify-between py-1 border-b border-[var(--border)]/60">
                <span className="text-[var(--muted)]">Visitor Browser Session Cache</span>
                <span className="font-mono text-[11.5px] text-emerald-600 dark:text-emerald-400">
                  15-min TTL · 15s Write Coalescing
                </span>
              </div>
              <div className="flex items-center justify-between py-1">
                <span className="text-[var(--muted)]">Gmail Notifications &amp; Inquiries</span>
                <span className="font-mono text-[11.5px] text-emerald-600 dark:text-emerald-400">
                  Client OAuth · $0.00 Quota
                </span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ===================================================================== */}
      {/* ZERO-BILL GUARDRAILS & HARD CAPS CONFIGURATION                        */}
      {/* ===================================================================== */}
      <section className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2 border-b border-[var(--border)] pb-2">
          <div>
            <h3 className="font-serif text-[20px] font-medium text-[var(--fg)]">
              Hard Caps &amp; Spend Guardrails
            </h3>
            <p className="font-sans text-[12.5px] text-[var(--muted)]">
              Persisted in Firestore (<code className="font-mono text-[11.5px]">billingConfig/main</code>) and enforced before every Gemini API call on Express.
            </p>
          </div>
          {hasUnsavedChanges && (
            <span className="font-mono text-[11.5px] text-amber-600 dark:text-amber-400 font-medium">
              Unsaved changes
            </span>
          )}
        </div>

        <div
          className="border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5 space-y-6"
          style={{ borderRadius: '4px' }}
        >
          {/* Toggle Controls */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <label className="flex items-start justify-between gap-4 border border-[var(--border)] bg-[var(--bg)] p-3.5 cursor-pointer">
              <div className="space-y-1">
                <span className="font-sans text-[13.5px] font-medium text-[var(--fg)] block">
                  Strict Zero-Bill Mode
                </span>
                <span className="font-sans text-[12px] text-[var(--muted)] block leading-snug">
                  Enforces strict free-tier defaults and blocks unattended background generation unless explicitly enabled.
                </span>
              </div>
              <input
                type="checkbox"
                checked={draftConfig.zeroBillMode}
                onChange={(e) =>
                  setDraftConfig((prev) => ({ ...prev, zeroBillMode: e.target.checked }))
                }
                className="mt-1 h-4 w-4 accent-[var(--accent)] shrink-0 cursor-pointer"
              />
            </label>

            <label className="flex items-start justify-between gap-4 border border-[var(--border)] bg-[var(--bg)] p-3.5 cursor-pointer">
              <div className="space-y-1">
                <span className="font-sans text-[13.5px] font-medium text-[var(--fg)] block">
                  Allow Paid Google Search Grounding
                </span>
                <span className="font-sans text-[12px] text-[var(--muted)] block leading-snug">
                  Keep OFF for $0.00. Google Search Grounding can charge $35 per 1,000 grounded prompts once a billing account is linked.
                </span>
              </div>
              <input
                type="checkbox"
                checked={draftConfig.allowSearchGrounding}
                onChange={(e) =>
                  setDraftConfig((prev) => ({ ...prev, allowSearchGrounding: e.target.checked }))
                }
                className="mt-1 h-4 w-4 accent-[var(--accent)] shrink-0 cursor-pointer"
              />
            </label>

            <label className="flex items-start justify-between gap-4 border border-[var(--border)] bg-[var(--bg)] p-3.5 cursor-pointer">
              <div className="space-y-1">
                <span className="font-sans text-[13.5px] font-medium text-[var(--fg)] block">
                  Allow Unattended 6h Background Autopilot
                </span>
                <span className="font-sans text-[12px] text-[var(--muted)] block leading-snug">
                  Keep OFF to avoid automatic scheduled Gemini calls while away. Manual drafting from the Autopilot tab still works within daily caps.
                </span>
              </div>
              <input
                type="checkbox"
                checked={draftConfig.allowBackgroundAutopilot}
                onChange={(e) =>
                  setDraftConfig((prev) => ({
                    ...prev,
                    allowBackgroundAutopilot: e.target.checked,
                  }))
                }
                className="mt-1 h-4 w-4 accent-[var(--accent)] shrink-0 cursor-pointer"
              />
            </label>

            <label className="flex items-start justify-between gap-4 border border-[var(--border)] bg-[var(--bg)] p-3.5 cursor-pointer">
              <div className="space-y-1">
                <span className="font-sans text-[13.5px] font-medium text-rose-600 dark:text-rose-400 block">
                  Emergency AI Kill Switch
                </span>
                <span className="font-sans text-[12px] text-[var(--muted)] block leading-snug">
                  Immediately blocks all Gemini API calls (Editor Suggest &amp; Autopilot) with HTTP 403 until turned off.
                </span>
              </div>
              <input
                type="checkbox"
                checked={draftConfig.emergencyAiKillSwitch}
                onChange={(e) =>
                  setDraftConfig((prev) => ({ ...prev, emergencyAiKillSwitch: e.target.checked }))
                }
                className="mt-1 h-4 w-4 accent-rose-600 shrink-0 cursor-pointer"
              />
            </label>
          </div>

          {/* Numeric Caps */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 pt-2 border-t border-[var(--border)]">
            <div className="space-y-1">
              <label
                htmlFor="cap-daily-calls"
                className="font-mono text-[11.5px] text-[var(--muted)] block"
              >
                Daily Gemini Call Cap (0–500)
              </label>
              <input
                id="cap-daily-calls"
                type="number"
                min={0}
                max={500}
                value={draftConfig.dailyGeminiCallCap}
                onChange={(e) =>
                  setDraftConfig((prev) => ({
                    ...prev,
                    dailyGeminiCallCap: Math.max(0, Number(e.target.value) || 0),
                  }))
                }
                className="w-full min-h-[40px] px-3 bg-[var(--bg)] border border-[var(--border)] font-mono tabular-nums text-[13px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
                style={{ borderRadius: '4px' }}
              />
            </div>

            <div className="space-y-1">
              <label
                htmlFor="cap-daily-tokens"
                className="font-mono text-[11.5px] text-[var(--muted)] block"
              >
                Daily Gemini Token Cap
              </label>
              <input
                id="cap-daily-tokens"
                type="number"
                min={0}
                max={5_000_000}
                step={10000}
                value={draftConfig.dailyGeminiTokenCap}
                onChange={(e) =>
                  setDraftConfig((prev) => ({
                    ...prev,
                    dailyGeminiTokenCap: Math.max(0, Number(e.target.value) || 0),
                  }))
                }
                className="w-full min-h-[40px] px-3 bg-[var(--bg)] border border-[var(--border)] font-mono tabular-nums text-[13px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
                style={{ borderRadius: '4px' }}
              />
            </div>

            <div className="space-y-1">
              <label
                htmlFor="cap-monthly-tokens"
                className="font-mono text-[11.5px] text-[var(--muted)] block"
              >
                Monthly Gemini Token Cap
              </label>
              <input
                id="cap-monthly-tokens"
                type="number"
                min={0}
                max={50_000_000}
                step={100000}
                value={draftConfig.monthlyGeminiTokenCap}
                onChange={(e) =>
                  setDraftConfig((prev) => ({
                    ...prev,
                    monthlyGeminiTokenCap: Math.max(0, Number(e.target.value) || 0),
                  }))
                }
                className="w-full min-h-[40px] px-3 bg-[var(--bg)] border border-[var(--border)] font-mono tabular-nums text-[13px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
                style={{ borderRadius: '4px' }}
              />
            </div>

            <div className="space-y-1">
              <label
                htmlFor="cap-monthly-usd"
                className="font-mono text-[11.5px] text-[var(--muted)] block"
              >
                Monthly Paid-Equiv Cap (USD, $0 = free-only)
              </label>
              <input
                id="cap-monthly-usd"
                type="number"
                min={0}
                max={1000}
                step={0.5}
                value={draftConfig.monthlyBudgetCapUsd}
                onChange={(e) =>
                  setDraftConfig((prev) => ({
                    ...prev,
                    monthlyBudgetCapUsd: Math.max(0, Number(e.target.value) || 0),
                  }))
                }
                className="w-full min-h-[40px] px-3 bg-[var(--bg)] border border-[var(--border)] font-mono tabular-nums text-[13px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
                style={{ borderRadius: '4px' }}
              />
            </div>

            <div className="space-y-1">
              <label
                htmlFor="alert-fs-reads"
                className="font-mono text-[11.5px] text-[var(--muted)] block"
              >
                Firestore Reads Alert Threshold (%)
              </label>
              <input
                id="alert-fs-reads"
                type="number"
                min={10}
                max={100}
                value={draftConfig.firestoreReadAlertPct}
                onChange={(e) =>
                  setDraftConfig((prev) => ({
                    ...prev,
                    firestoreReadAlertPct: Math.max(10, Math.min(100, Number(e.target.value) || 75)),
                  }))
                }
                className="w-full min-h-[40px] px-3 bg-[var(--bg)] border border-[var(--border)] font-mono tabular-nums text-[13px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
                style={{ borderRadius: '4px' }}
              />
            </div>

            <div className="space-y-1">
              <label
                htmlFor="alert-fs-writes"
                className="font-mono text-[11.5px] text-[var(--muted)] block"
              >
                Firestore Writes Alert Threshold (%)
              </label>
              <input
                id="alert-fs-writes"
                type="number"
                min={10}
                max={100}
                value={draftConfig.firestoreWriteAlertPct}
                onChange={(e) =>
                  setDraftConfig((prev) => ({
                    ...prev,
                    firestoreWriteAlertPct: Math.max(10, Math.min(100, Number(e.target.value) || 75)),
                  }))
                }
                className="w-full min-h-[40px] px-3 bg-[var(--bg)] border border-[var(--border)] font-mono tabular-nums text-[13px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
                style={{ borderRadius: '4px' }}
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[var(--border)]">
            <button
              type="button"
              onClick={() => void handleResetZeroBillDefaults()}
              disabled={savingConfig}
              className="cursor-pointer min-h-[40px] px-3.5 border border-[var(--border)] bg-[var(--bg)] font-sans text-[12.5px] text-[var(--muted)] hover:text-[var(--fg)] hover:border-[var(--accent)] disabled:opacity-50 transition-colors"
              style={{ borderRadius: '4px' }}
            >
              Restore Strict $0.00 Defaults
            </button>

            <button
              type="button"
              onClick={() => void handleSaveGuardrails()}
              disabled={savingConfig || !hasUnsavedChanges}
              className="cursor-pointer min-h-[40px] px-5 font-sans text-[13px] font-semibold bg-[var(--fg)] text-[var(--bg)] hover:opacity-90 disabled:opacity-40 transition-all"
              style={{ borderRadius: '4px' }}
            >
              {savingConfig ? 'Saving & Syncing…' : 'Save & Enforce Guardrails'}
            </button>
          </div>
        </div>
      </section>

      {/* ===================================================================== */}
      {/* GCP BILLING ACCOUNT ZERO-BILL HARDENING CHECKLIST                     */}
      {/* ===================================================================== */}
      <section className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2 border-b border-[var(--border)] pb-2">
          <div>
            <h3 className="font-serif text-[20px] font-medium text-[var(--fg)]">
              Billing Account Zero-Bill Checklist
            </h3>
            <p className="font-sans text-[12.5px] text-[var(--muted)]">
              In-app guardrails stop code-side overuse; complete these 5 cloud-console locks when creating your billing account so Google Cloud enforces them at the account level too.
            </p>
          </div>
          <span className="font-mono tabular-nums text-[12px] font-medium text-[var(--fg)]">
            {checklistCompletedCount} / {checklistItems.length} verified
          </span>
        </div>

        <div
          className="border border-[var(--border)] bg-[var(--surface)] divide-y divide-[var(--border)]"
          style={{ borderRadius: '4px' }}
        >
          {checklistItems.map((item) => {
            const checked =
              item.id === 'in-app-guard'
                ? Boolean(item.autoVerified)
                : savedConfig.completedChecklistIds.includes(item.id);

            return (
              <div
                key={item.id}
                className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="flex items-start gap-3 min-w-0">
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={item.id === 'in-app-guard'}
                    onChange={() => void handleToggleChecklistItem(item.id)}
                    aria-label={item.title}
                    className="mt-1 h-4 w-4 accent-[var(--accent)] shrink-0 cursor-pointer disabled:cursor-default"
                  />
                  <div className="space-y-0.5 min-w-0">
                    <p
                      className={`font-sans text-[13.5px] font-medium ${
                        checked ? 'line-through text-[var(--muted)]' : 'text-[var(--fg)]'
                      }`}
                    >
                      {item.title}
                    </p>
                    <p className="font-sans text-[12px] text-[var(--muted)] leading-relaxed">
                      {item.detail}
                    </p>
                  </div>
                </div>

                {item.href ? (
                  <a
                    href={item.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="cursor-pointer shrink-0 min-h-[36px] px-3 border border-[var(--border)] bg-[var(--bg)] font-mono text-[11.5px] text-[var(--fg)] hover:border-[var(--accent)] hover:text-[var(--accent)] flex items-center gap-1 transition-colors self-start sm:self-center"
                    style={{ borderRadius: '4px' }}
                  >
                    <span>{item.actionLabel}</span>
                    <span>↗</span>
                  </a>
                ) : (
                  <span
                    className={`shrink-0 font-mono text-[11px] font-semibold self-start sm:self-center ${
                      checked
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-amber-600 dark:text-amber-400'
                    }`}
                  >
                    {item.actionLabel}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* ===================================================================== */}
      {/* 30-DAY UNIFIED LEDGER & RECENT AI AUDIT LOG                           */}
      {/* ===================================================================== */}
      <section className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[var(--border)] pb-2.5">
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={() => setActiveLogTab('ledger')}
              className={`cursor-pointer font-serif text-[18px] transition-colors ${
                activeLogTab === 'ledger'
                  ? 'font-medium text-[var(--fg)] underline underline-offset-8 decoration-[var(--accent)]'
                  : 'text-[var(--muted)] hover:text-[var(--fg)]'
              }`}
            >
              30-Day Usage Ledger ({unifiedLedger.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveLogTab('ai-events')}
              className={`cursor-pointer font-serif text-[18px] transition-colors ${
                activeLogTab === 'ai-events'
                  ? 'font-medium text-[var(--fg)] underline underline-offset-8 decoration-[var(--accent)]'
                  : 'text-[var(--muted)] hover:text-[var(--fg)]'
              }`}
            >
              AI Call Audit Log ({serverSummary?.recentAiEvents.length || 0})
            </button>
          </div>

          <input
            type="text"
            value={tableSearch}
            onChange={(e) => setTableSearch(e.target.value)}
            placeholder={
              activeLogTab === 'ledger' ? 'Filter by YYYY-MM-DD…' : 'Filter endpoint, model, status…'
            }
            className="w-full sm:w-64 min-h-[38px] px-3 bg-[var(--surface)] border border-[var(--border)] font-sans text-[12.5px] text-[var(--fg)] placeholder:text-[var(--muted)] focus:outline-none focus:border-[var(--accent)]"
            style={{ borderRadius: '4px' }}
          />
        </div>

        {activeLogTab === 'ledger' ? (
          <div
            className="border border-[var(--border)] bg-[var(--surface)] overflow-x-auto"
            style={{ borderRadius: '4px' }}
          >
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[var(--border)] font-mono text-[11px] uppercase tracking-wider text-[var(--muted)] bg-[var(--bg)]/50">
                  <th className="py-2.5 px-3 font-medium">Day (LA)</th>
                  <th className="py-2.5 px-3 font-medium text-right">FS Reads</th>
                  <th className="py-2.5 px-3 font-medium text-right">FS Writes</th>
                  <th className="py-2.5 px-3 font-medium text-right">Egress</th>
                  <th className="py-2.5 px-3 font-medium text-right">AI Calls</th>
                  <th className="py-2.5 px-3 font-medium text-right">AI Tokens</th>
                  <th className="py-2.5 px-3 font-medium text-right">Cache Saved</th>
                  <th className="py-2.5 px-3 font-medium text-right">Paid Equiv</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)] font-mono tabular-nums text-[12px]">
                {filteredLedger.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-8 text-center font-sans text-[13px] text-[var(--muted)]">
                      No daily telemetry rows recorded yet.
                    </td>
                  </tr>
                ) : (
                  filteredLedger.map((row) => (
                    <tr key={row.day} className="hover:bg-[var(--bg)]/40 transition-colors">
                      <td className="py-2.5 px-3 text-[var(--fg)] whitespace-nowrap">
                        {row.day}
                        {row.day === todayKey ? (
                          <span className="ml-1.5 text-[10px] text-[var(--accent)]">TODAY</span>
                        ) : null}
                      </td>
                      <td className="py-2.5 px-3 text-right text-[var(--fg)]">
                        {row.reads.toLocaleString()}
                      </td>
                      <td className="py-2.5 px-3 text-right text-[var(--fg)]">
                        {row.writes.toLocaleString()}
                      </td>
                      <td className="py-2.5 px-3 text-right text-[var(--muted)]">
                        {formatBytes(row.bytesRead)}
                      </td>
                      <td className="py-2.5 px-3 text-right text-[var(--fg)]">
                        {row.geminiCalls}
                        {row.geminiBlocked > 0 ? (
                          <span className="text-rose-600 dark:text-rose-400">
                            {' '}
                            ({row.geminiBlocked} blk)
                          </span>
                        ) : null}
                      </td>
                      <td className="py-2.5 px-3 text-right text-[var(--fg)]">
                        {row.geminiTokens.toLocaleString()}
                      </td>
                      <td className="py-2.5 px-3 text-right text-emerald-600 dark:text-emerald-400">
                        {row.cacheHitsSaved.toLocaleString()} r / {formatBytes(row.bytesSavedByCache)}
                      </td>
                      <td className="py-2.5 px-3 text-right text-[var(--muted)]">
                        {formatUsd(row.paidEquivUsd)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        ) : (
          <div
            className="border border-[var(--border)] bg-[var(--surface)] overflow-x-auto"
            style={{ borderRadius: '4px' }}
          >
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[var(--border)] font-mono text-[11px] uppercase tracking-wider text-[var(--muted)] bg-[var(--bg)]/50">
                  <th className="py-2.5 px-3 font-medium">Time</th>
                  <th className="py-2.5 px-3 font-medium">Endpoint</th>
                  <th className="py-2.5 px-3 font-medium">Model</th>
                  <th className="py-2.5 px-3 font-medium">Status</th>
                  <th className="py-2.5 px-3 font-medium text-right">In / Out Tokens</th>
                  <th className="py-2.5 px-3 font-medium text-right">Paid Equiv</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)] font-mono tabular-nums text-[12px]">
                {filteredAiEvents.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-8 text-center font-sans text-[13px] text-[var(--muted)]">
                      No Gemini API calls have run in this server session yet ($0.00).
                    </td>
                  </tr>
                ) : (
                  filteredAiEvents.map((evt) => (
                    <tr key={evt.id} className="hover:bg-[var(--bg)]/40 transition-colors">
                      <td className="py-2.5 px-3 text-[var(--muted)] whitespace-nowrap">
                        {new Date(evt.at).toLocaleTimeString()}
                      </td>
                      <td className="py-2.5 px-3 text-[var(--fg)]">
                        <div>{evt.endpoint}</div>
                        {evt.reason && (
                          <div className="font-sans text-[11px] text-rose-600 dark:text-rose-400 max-w-md truncate">
                            {evt.reason}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-[var(--muted)] whitespace-nowrap">
                        {evt.model}
                        {evt.grounded ? ' + Search' : ''}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span
                          className={
                            evt.status === 'blocked'
                              ? 'text-rose-600 dark:text-rose-400 font-semibold uppercase text-[11px]'
                              : 'text-emerald-600 dark:text-emerald-400 font-semibold uppercase text-[11px]'
                          }
                        >
                          {evt.status}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-right text-[var(--fg)] whitespace-nowrap">
                        {evt.inputTokens.toLocaleString()} /{' '}
                        {(evt.outputTokens + evt.thinkingTokens).toLocaleString()}
                      </td>
                      <td className="py-2.5 px-3 text-right text-[var(--muted)] whitespace-nowrap">
                        {formatUsd(evt.estimatedPaidCostMicros / 1_000_000)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
