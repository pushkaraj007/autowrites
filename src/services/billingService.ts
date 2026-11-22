import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  setDoc,
} from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from '../firebase.ts';
import type {
  BillingDailyRecord,
  BillingGuardConfig,
  ServerBillingSummary,
} from '../types.ts';
import { getLosAngelesDateString, trackFirestoreRead, trackFirestoreWrite } from './tracking.ts';

export const DEFAULT_BILLING_GUARD_CONFIG: BillingGuardConfig = {
  zeroBillMode: true,
  emergencyAiKillSwitch: false,
  allowSearchGrounding: false,
  allowBackgroundAutopilot: false,
  dailyGeminiCallCap: 15,
  dailyGeminiTokenCap: 250_000,
  monthlyGeminiTokenCap: 1_500_000,
  monthlyBudgetCapUsd: 0,
  firestoreReadAlertPct: 75,
  firestoreWriteAlertPct: 75,
  completedChecklistIds: [],
  updatedAt: new Date().toISOString(),
};

async function getAdminAuthHeaders(): Promise<Record<string, string>> {
  const current = auth.currentUser;
  if (!current) {
    throw new Error('Sign in with your admin Google account first.');
  }
  const idToken = await current.getIdToken();
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${idToken}`,
  };
}

function sanitizeBillingConfig(raw: Partial<BillingGuardConfig> | undefined): BillingGuardConfig {
  const base = DEFAULT_BILLING_GUARD_CONFIG;
  return {
    zeroBillMode: typeof raw?.zeroBillMode === 'boolean' ? raw.zeroBillMode : base.zeroBillMode,
    emergencyAiKillSwitch:
      typeof raw?.emergencyAiKillSwitch === 'boolean'
        ? raw.emergencyAiKillSwitch
        : base.emergencyAiKillSwitch,
    allowSearchGrounding:
      typeof raw?.allowSearchGrounding === 'boolean'
        ? raw.allowSearchGrounding
        : base.allowSearchGrounding,
    allowBackgroundAutopilot:
      typeof raw?.allowBackgroundAutopilot === 'boolean'
        ? raw.allowBackgroundAutopilot
        : base.allowBackgroundAutopilot,
    dailyGeminiCallCap:
      typeof raw?.dailyGeminiCallCap === 'number' && Number.isFinite(raw.dailyGeminiCallCap)
        ? Math.max(0, Math.min(500, Math.round(raw.dailyGeminiCallCap)))
        : base.dailyGeminiCallCap,
    dailyGeminiTokenCap:
      typeof raw?.dailyGeminiTokenCap === 'number' && Number.isFinite(raw.dailyGeminiTokenCap)
        ? Math.max(0, Math.min(5_000_000, Math.round(raw.dailyGeminiTokenCap)))
        : base.dailyGeminiTokenCap,
    monthlyGeminiTokenCap:
      typeof raw?.monthlyGeminiTokenCap === 'number' && Number.isFinite(raw.monthlyGeminiTokenCap)
        ? Math.max(0, Math.min(50_000_000, Math.round(raw.monthlyGeminiTokenCap)))
        : base.monthlyGeminiTokenCap,
    monthlyBudgetCapUsd:
      typeof raw?.monthlyBudgetCapUsd === 'number' && Number.isFinite(raw.monthlyBudgetCapUsd)
        ? Math.max(0, Math.min(1000, Number(raw.monthlyBudgetCapUsd.toFixed(2))))
        : base.monthlyBudgetCapUsd,
    firestoreReadAlertPct:
      typeof raw?.firestoreReadAlertPct === 'number' && Number.isFinite(raw.firestoreReadAlertPct)
        ? Math.max(10, Math.min(100, Math.round(raw.firestoreReadAlertPct)))
        : base.firestoreReadAlertPct,
    firestoreWriteAlertPct:
      typeof raw?.firestoreWriteAlertPct === 'number' && Number.isFinite(raw.firestoreWriteAlertPct)
        ? Math.max(10, Math.min(100, Math.round(raw.firestoreWriteAlertPct)))
        : base.firestoreWriteAlertPct,
    completedChecklistIds: Array.isArray(raw?.completedChecklistIds)
      ? Array.from(
          new Set(
            raw.completedChecklistIds
              .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
              .map((id) => id.trim().slice(0, 64)),
          ),
        ).slice(0, 20)
      : [],
    updatedAt:
      typeof raw?.updatedAt === 'string' && raw.updatedAt.trim()
        ? raw.updatedAt.slice(0, 64)
        : new Date().toISOString(),
  };
}

export async function fetchBillingGuardConfig(): Promise<BillingGuardConfig> {
  try {
    const snap = await getDoc(doc(db, 'billingConfig', 'main'));
    trackFirestoreRead(1, 600);
    if (!snap.exists()) {
      return { ...DEFAULT_BILLING_GUARD_CONFIG, updatedAt: new Date().toISOString() };
    }
    return sanitizeBillingConfig(snap.data() as Partial<BillingGuardConfig>);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, 'billingConfig/main');
  }
}

export async function saveBillingGuardConfig(
  config: BillingGuardConfig,
): Promise<BillingGuardConfig> {
  const clean = sanitizeBillingConfig({
    ...config,
    updatedAt: new Date().toISOString(),
  });
  try {
    await setDoc(doc(db, 'billingConfig', 'main'), clean);
    trackFirestoreWrite(1);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'billingConfig/main');
  }

  // Push live config immediately to Express server guard engine
  await syncBillingConfigToServer(clean);
  return clean;
}

export async function fetchBillingDailyLedger(limitDays = 30): Promise<BillingDailyRecord[]> {
  try {
    const q = query(collection(db, 'billingDaily'), orderBy('__name__', 'desc'), limit(limitDays));
    const snap = await getDocs(q);
    trackFirestoreRead(Math.max(1, snap.docs.length), Math.max(400, snap.docs.length * 400));
    return snap.docs
      .map((d) => {
        const raw = d.data() as Record<string, unknown>;
        return {
          day: d.id,
          geminiCalls: typeof raw.geminiCalls === 'number' ? raw.geminiCalls : 0,
          geminiBlockedCalls: typeof raw.geminiBlockedCalls === 'number' ? raw.geminiBlockedCalls : 0,
          geminiInputTokens: typeof raw.geminiInputTokens === 'number' ? raw.geminiInputTokens : 0,
          geminiOutputTokens: typeof raw.geminiOutputTokens === 'number' ? raw.geminiOutputTokens : 0,
          geminiThinkingTokens:
            typeof raw.geminiThinkingTokens === 'number' ? raw.geminiThinkingTokens : 0,
          geminiGroundedCalls:
            typeof raw.geminiGroundedCalls === 'number' ? raw.geminiGroundedCalls : 0,
          estimatedPaidCostMicros:
            typeof raw.estimatedPaidCostMicros === 'number' ? raw.estimatedPaidCostMicros : 0,
          serverRequests: typeof raw.serverRequests === 'number' ? raw.serverRequests : 0,
          cacheHitsSaved: typeof raw.cacheHitsSaved === 'number' ? raw.cacheHitsSaved : 0,
          bytesSavedByCache: typeof raw.bytesSavedByCache === 'number' ? raw.bytesSavedByCache : 0,
          rateLimitedRequests:
            typeof raw.rateLimitedRequests === 'number' ? raw.rateLimitedRequests : 0,
          updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
        };
      })
      .sort((a, b) => a.day.localeCompare(b.day));
  } catch (err) {
    console.debug('Billing daily ledger fetch notice:', err);
    return [];
  }
}

export async function persistTodayBillingSnapshot(record: BillingDailyRecord): Promise<void> {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(record.day) ? record.day : getLosAngelesDateString();
  const payload = {
    geminiCalls: Math.max(0, Math.min(100_000, Math.round(record.geminiCalls || 0))),
    geminiBlockedCalls: Math.max(0, Math.min(100_000, Math.round(record.geminiBlockedCalls || 0))),
    geminiInputTokens: Math.max(0, Math.min(500_000_000, Math.round(record.geminiInputTokens || 0))),
    geminiOutputTokens: Math.max(
      0,
      Math.min(500_000_000, Math.round(record.geminiOutputTokens || 0)),
    ),
    geminiThinkingTokens: Math.max(
      0,
      Math.min(500_000_000, Math.round(record.geminiThinkingTokens || 0)),
    ),
    geminiGroundedCalls: Math.max(0, Math.min(100_000, Math.round(record.geminiGroundedCalls || 0))),
    estimatedPaidCostMicros: Math.max(
      0,
      Math.min(1_000_000_000_000, Math.round(record.estimatedPaidCostMicros || 0)),
    ),
    serverRequests: Math.max(0, Math.min(100_000_000, Math.round(record.serverRequests || 0))),
    cacheHitsSaved: Math.max(0, Math.min(100_000_000, Math.round(record.cacheHitsSaved || 0))),
    bytesSavedByCache: Math.max(
      0,
      Math.min(1_000_000_000_000, Math.round(record.bytesSavedByCache || 0)),
    ),
    rateLimitedRequests: Math.max(
      0,
      Math.min(100_000_000, Math.round(record.rateLimitedRequests || 0)),
    ),
    updatedAt: new Date().toISOString(),
  };

  try {
    await setDoc(doc(db, 'billingDaily', day), payload);
    trackFirestoreWrite(1);
  } catch (err) {
    console.debug('Persist billing daily notice:', err);
  }
}

export async function fetchServerBillingSummary(
  config?: BillingGuardConfig,
  persistedDaily?: BillingDailyRecord[],
): Promise<ServerBillingSummary> {
  const headers = await getAdminAuthHeaders();
  const res = await fetch('/api/admin/billing/summary', {
    method: 'POST',
    headers,
    body: JSON.stringify({ config, persistedDaily }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Failed to load live billing telemetry (${res.status})`);
  }
  return (await res.json()) as ServerBillingSummary;
}

export async function syncBillingConfigToServer(
  config: BillingGuardConfig,
): Promise<BillingGuardConfig> {
  const headers = await getAdminAuthHeaders();
  const res = await fetch('/api/admin/billing/config', {
    method: 'POST',
    headers,
    body: JSON.stringify({ config }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Failed to sync billing guardrails (${res.status})`);
  }
  const json = (await res.json()) as { config: BillingGuardConfig };
  return json.config;
}

export async function clearServerZeroBillCaches(): Promise<{ ok: boolean; clearedAt: string }> {
  const headers = await getAdminAuthHeaders();
  const res = await fetch('/api/admin/billing/clear-caches', {
    method: 'POST',
    headers,
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Failed to clear server caches (${res.status})`);
  }
  return (await res.json()) as { ok: boolean; clearedAt: string };
}
