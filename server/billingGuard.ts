import type { NextFunction, Request, Response } from 'express';
import type {
  ApiQuotaStatus,
  BillingDailyRecord,
  BillingGuardConfig,
  GeminiUsageEvent,
  ModelAvailabilityStatus,
  ServerBillingSummary,
  WorkbenchStatusSummary,
} from '../src/types.ts';

export class BillingGuardBlockedError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(message: string, status = 429, code = 'BILLING_GUARD_BLOCKED') {
    super(message);
    this.name = 'BillingGuardBlockedError';
    this.status = status;
    this.code = code;
  }
}

export function getLosAngelesDayKey(d: Date = new Date()): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Los_Angeles',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(d);
  } catch {
    return d.toISOString().slice(0, 10);
  }
}

export function createDefaultBillingGuardConfig(): BillingGuardConfig {
  return {
    zeroBillMode: true,
    emergencyAiKillSwitch: false,
    allowSearchGrounding: true,
    allowBackgroundAutopilot: false,
    dailyGeminiCallCap: 15,
    flashLiteDailyCallCap: 250,
    hydrogenDailyCallCap: 25,
    rpmLimit: 12,
    dailyGeminiTokenCap: 600_000,
    monthlyGeminiTokenCap: 4_000_000,
    monthlyBudgetCapUsd: 0,
    firestoreReadAlertPct: 75,
    firestoreWriteAlertPct: 75,
    completedChecklistIds: [],
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Billing-aware cap policy (Amendment 2 & 10):
 * NEVER raise caps unless the app is configured with zeroBillMode === true AND monthlyBudgetCapUsd === 0.
 * If billing is attached (!zeroBillMode || monthlyBudgetCapUsd > 0), strictly preserve conservative caps.
 */
export function resolveEffectiveGeminiCaps(config: BillingGuardConfig): {
  capsElevatedForNoBilling: boolean;
  flashLiteDailyCap: number;
  hydrogenDailyCap: number;
  totalDailyCap: number;
  rpmLimit: number;
} {
  const noBillingConfigured = Boolean(config.zeroBillMode) && Number(config.monthlyBudgetCapUsd || 0) === 0;
  const configuredRpm = Math.max(1, Math.min(60, Math.round(config.rpmLimit ?? 12)));

  if (noBillingConfigured) {
    const flashLiteDailyCap = Math.max(0, Math.min(1000, Math.round(config.flashLiteDailyCallCap ?? 250)));
    const hydrogenDailyCap = Math.max(0, Math.min(100, Math.round(config.hydrogenDailyCallCap ?? 25)));
    const totalDailyCap = Math.max(config.dailyGeminiCallCap, flashLiteDailyCap + hydrogenDailyCap);
    return {
      capsElevatedForNoBilling: true,
      flashLiteDailyCap,
      hydrogenDailyCap,
      totalDailyCap,
      rpmLimit: configuredRpm,
    };
  }

  // Billing attached or paid budget configured: strictly enforce conservative dailyGeminiCallCap
  const conservativeTotal = Math.max(0, Math.round(config.dailyGeminiCallCap));
  const flashLiteDailyCap = Math.min(
    conservativeTotal,
    Math.max(0, Math.round(config.flashLiteDailyCallCap ?? conservativeTotal)),
  );
  const hydrogenDailyCap = Math.min(
    conservativeTotal,
    Math.max(0, Math.round(config.hydrogenDailyCallCap ?? Math.min(15, conservativeTotal))),
  );
  return {
    capsElevatedForNoBilling: false,
    flashLiteDailyCap,
    hydrogenDailyCap,
    totalDailyCap: conservativeTotal,
    rpmLimit: Math.min(10, configuredRpm),
  };
}

function emptyDailyRecord(day: string): BillingDailyRecord {
  return {
    day,
    geminiCalls: 0,
    geminiBlockedCalls: 0,
    geminiInputTokens: 0,
    geminiOutputTokens: 0,
    geminiThinkingTokens: 0,
    geminiGroundedCalls: 0,
    estimatedPaidCostMicros: 0,
    serverRequests: 0,
    cacheHitsSaved: 0,
    bytesSavedByCache: 0,
    rateLimitedRequests: 0,
    updatedAt: new Date().toISOString(),
  };
}

function estimatePaidCostMicros(params: {
  model: string;
  inputTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  grounded: boolean;
}): number {
  const lower = params.model.toLowerCase();
  const isLite = lower.includes('lite');
  const inputRatePerM = isLite ? 75_000 : 150_000;
  const outputRatePerM = isLite ? 300_000 : 600_000;

  const tokenMicros =
    (Math.max(0, params.inputTokens) * inputRatePerM) / 1_000_000 +
    (Math.max(0, params.outputTokens + params.thinkingTokens) * outputRatePerM) / 1_000_000;

  const groundingMicros = params.grounded ? 35_000 : 0;
  return Math.round(tokenMicros + groundingMicros);
}

const CRAWLER_UA_RE =
  /bot|crawl|spider|slurp|mediapartners|facebookexternalhit|linkedinbot|twitterbot|whatsapp|telegrambot|slackbot|discordbot|gptbot|claudebot|perplexitybot|applebot|bingpreview|google-inspectiontool|lighthouse|pagespeed|headlesschrome|curl|wget|python-requests/i;

class ServerBillingGuard {
  private readonly startedAtMs = Date.now();
  private config: BillingGuardConfig = createDefaultBillingGuardConfig();
  private dailyMap = new Map<string, BillingDailyRecord>();
  private dailyModelCalls = new Map<string, { flashLite: number; hydrogen: number }>();
  private geminiCallTimestampsMs: number[] = [];
  private recentAiEvents: GeminiUsageEvent[] = [];

  // External official API remaining quota telemetry (Stack Exchange + GitHub)
  private stackExchangeQuota: { remaining: number | null; max: number | null; updatedAt?: string } = {
    remaining: null,
    max: null,
  };
  private githubQuota: { remaining: number | null; limit: number | null; resetAt?: string; updatedAt?: string } = {
    remaining: null,
    limit: null,
  };

  // Process-lifetime server telemetry for Cloud Run Free-Tier estimation
  private totalRequests = 0;
  private ssrRequests = 0;
  private apiRequests = 0;
  private mediaRequests = 0;
  private resumeRequests = 0;
  private crawlerRequests = 0;
  private rateLimitedRequests = 0;
  private seoCacheHits = 0;
  private seoCacheMisses = 0;
  private mediaCacheHits = 0;
  private mediaCacheMisses = 0;
  private mediaCacheEntries = 0;
  private resumeCacheHits = 0;
  private resumeCacheMisses = 0;
  private serverFirestoreReads = 0;
  private readsSavedByCache = 0;
  private bytesSavedByCache = 0;
  private totalDurationMs = 0;

  // Per-IP sliding window rate limiter buckets
  private ipBuckets = new Map<string, number[]>();

  // Daily outbound egress & server Firestore read tracking for hard Free-Quota Auto-Stop
  private dailyEgressMap = new Map<string, number>();
  private dailyServerReadsMap = new Map<string, number>();

  private readonly DAILY_FREE_REQUEST_STOP = 45_000;
  private readonly MONTHLY_FREE_REQUEST_STOP = 1_500_000;
  private readonly DAILY_FREE_EGRESS_BYTES_STOP = 280 * 1024 * 1024;
  private readonly DAILY_FREE_SERVER_READS_STOP = 35_000;

  private getOrCreateToday(): BillingDailyRecord {
    const day = getLosAngelesDayKey();
    let rec = this.dailyMap.get(day);
    if (!rec) {
      rec = emptyDailyRecord(day);
      this.dailyMap.set(day, rec);
      if (this.dailyMap.size > 45) {
        const sortedKeys = Array.from(this.dailyMap.keys()).sort();
        while (sortedKeys.length > 45) {
          const oldest = sortedKeys.shift();
          if (oldest) this.dailyMap.delete(oldest);
        }
      }
    }
    return rec;
  }

  private getOrCreateTodayModelCounts(): { flashLite: number; hydrogen: number } {
    const day = getLosAngelesDayKey();
    let counts = this.dailyModelCalls.get(day);
    if (!counts) {
      counts = { flashLite: 0, hydrogen: 0 };
      this.dailyModelCalls.set(day, counts);
      if (this.dailyModelCalls.size > 14) {
        const oldest = Array.from(this.dailyModelCalls.keys()).sort()[0];
        if (oldest) this.dailyModelCalls.delete(oldest);
      }
    }
    return counts;
  }

  public recordStackExchangeQuota(remaining: number | null, max: number | null): void {
    this.stackExchangeQuota = {
      remaining: typeof remaining === 'number' && Number.isFinite(remaining) ? remaining : this.stackExchangeQuota.remaining,
      max: typeof max === 'number' && Number.isFinite(max) ? max : this.stackExchangeQuota.max,
      updatedAt: new Date().toISOString(),
    };
  }

  public recordGitHubQuota(remaining: number | null, limit: number | null, resetUnixSec?: number | null): void {
    this.githubQuota = {
      remaining: typeof remaining === 'number' && Number.isFinite(remaining) ? remaining : this.githubQuota.remaining,
      limit: typeof limit === 'number' && Number.isFinite(limit) ? limit : this.githubQuota.limit,
      resetAt:
        typeof resetUnixSec === 'number' && Number.isFinite(resetUnixSec) && resetUnixSec > 0
          ? new Date(resetUnixSec * 1000).toISOString()
          : this.githubQuota.resetAt,
      updatedAt: new Date().toISOString(),
    };
  }

  public getExternalApiQuotas(): ApiQuotaStatus {
    return {
      stackExchange: {
        keyConfigured: Boolean((process.env.STACKEXCHANGE_KEY || '').trim()),
        remaining: this.stackExchangeQuota.remaining,
        max: this.stackExchangeQuota.max,
        updatedAt: this.stackExchangeQuota.updatedAt,
      },
      github: {
        keyConfigured: Boolean((process.env.GITHUB_TOKEN || '').trim()),
        remaining: this.githubQuota.remaining,
        limit: this.githubQuota.limit,
        resetAt: this.githubQuota.resetAt,
        updatedAt: this.githubQuota.updatedAt,
      },
    };
  }

  public getWorkbenchQuotaSummary(models: ModelAvailabilityStatus): WorkbenchStatusSummary {
    const today = this.getOrCreateToday();
    const counts = this.getOrCreateTodayModelCounts();
    const caps = resolveEffectiveGeminiCaps(this.config);
    const now = Date.now();
    this.geminiCallTimestampsMs = this.geminiCallTimestampsMs.filter((t) => now - t < 60_000);

    return {
      billingPosture: {
        zeroBillMode: this.config.zeroBillMode,
        monthlyBudgetCapUsd: this.config.monthlyBudgetCapUsd,
        capsElevatedForNoBilling: caps.capsElevatedForNoBilling,
        postureLabel: caps.capsElevatedForNoBilling
          ? 'Zero-Bill Mode ($0 budget)'
          : `Billing-Capped Mode (cap: ${caps.totalDailyCap}/day)`,
        disclaimer: 'app setting, confirm billing in Google Cloud console',
      },
      gemini: {
        flashLiteCallsToday: counts.flashLite,
        flashLiteDailyCap: caps.flashLiteDailyCap,
        hydrogenCallsToday: counts.hydrogen,
        hydrogenDailyCap: caps.hydrogenDailyCap,
        totalCallsToday: today.geminiCalls,
        totalDailyCap: caps.totalDailyCap,
        rpmLimit: caps.rpmLimit,
        callsLastMinute: this.geminiCallTimestampsMs.length,
      },
      externalApis: this.getExternalApiQuotas(),
      models,
    };
  }

  public getConfig(): BillingGuardConfig {
    return { ...this.config, completedChecklistIds: [...this.config.completedChecklistIds] };
  }

  public syncConfig(next: Partial<BillingGuardConfig>): BillingGuardConfig {
    const cur = this.config;
    this.config = {
      zeroBillMode: typeof next.zeroBillMode === 'boolean' ? next.zeroBillMode : cur.zeroBillMode,
      emergencyAiKillSwitch:
        typeof next.emergencyAiKillSwitch === 'boolean'
          ? next.emergencyAiKillSwitch
          : cur.emergencyAiKillSwitch,
      allowSearchGrounding:
        typeof next.allowSearchGrounding === 'boolean'
          ? next.allowSearchGrounding
          : cur.allowSearchGrounding,
      allowBackgroundAutopilot:
        typeof next.allowBackgroundAutopilot === 'boolean'
          ? next.allowBackgroundAutopilot
          : cur.allowBackgroundAutopilot,
      dailyGeminiCallCap:
        typeof next.dailyGeminiCallCap === 'number' && Number.isFinite(next.dailyGeminiCallCap)
          ? Math.max(0, Math.min(500, Math.round(next.dailyGeminiCallCap)))
          : cur.dailyGeminiCallCap,
      flashLiteDailyCallCap:
        typeof next.flashLiteDailyCallCap === 'number' && Number.isFinite(next.flashLiteDailyCallCap)
          ? Math.max(0, Math.min(1000, Math.round(next.flashLiteDailyCallCap)))
          : cur.flashLiteDailyCallCap,
      hydrogenDailyCallCap:
        typeof next.hydrogenDailyCallCap === 'number' && Number.isFinite(next.hydrogenDailyCallCap)
          ? Math.max(0, Math.min(100, Math.round(next.hydrogenDailyCallCap)))
          : cur.hydrogenDailyCallCap,
      rpmLimit:
        typeof next.rpmLimit === 'number' && Number.isFinite(next.rpmLimit)
          ? Math.max(1, Math.min(60, Math.round(next.rpmLimit)))
          : cur.rpmLimit,
      dailyGeminiTokenCap:
        typeof next.dailyGeminiTokenCap === 'number' && Number.isFinite(next.dailyGeminiTokenCap)
          ? Math.max(0, Math.min(5_000_000, Math.round(next.dailyGeminiTokenCap)))
          : cur.dailyGeminiTokenCap,
      monthlyGeminiTokenCap:
        typeof next.monthlyGeminiTokenCap === 'number' && Number.isFinite(next.monthlyGeminiTokenCap)
          ? Math.max(0, Math.min(50_000_000, Math.round(next.monthlyGeminiTokenCap)))
          : cur.monthlyGeminiTokenCap,
      monthlyBudgetCapUsd:
        typeof next.monthlyBudgetCapUsd === 'number' && Number.isFinite(next.monthlyBudgetCapUsd)
          ? Math.max(0, Math.min(1000, Number(next.monthlyBudgetCapUsd.toFixed(2))))
          : cur.monthlyBudgetCapUsd,
      firestoreReadAlertPct:
        typeof next.firestoreReadAlertPct === 'number' && Number.isFinite(next.firestoreReadAlertPct)
          ? Math.max(10, Math.min(100, Math.round(next.firestoreReadAlertPct)))
          : cur.firestoreReadAlertPct,
      firestoreWriteAlertPct:
        typeof next.firestoreWriteAlertPct === 'number' && Number.isFinite(next.firestoreWriteAlertPct)
          ? Math.max(10, Math.min(100, Math.round(next.firestoreWriteAlertPct)))
          : cur.firestoreWriteAlertPct,
      completedChecklistIds: Array.isArray(next.completedChecklistIds)
        ? next.completedChecklistIds
            .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
            .slice(0, 20)
        : cur.completedChecklistIds,
      updatedAt:
        typeof next.updatedAt === 'string' && next.updatedAt.trim()
          ? next.updatedAt
          : new Date().toISOString(),
    };
    return this.getConfig();
  }

  public mergePersistedDailyRecords(records: BillingDailyRecord[]): void {
    for (const r of records) {
      if (!r || typeof r.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(r.day)) continue;
      const existing = this.dailyMap.get(r.day);
      if (!existing) {
        this.dailyMap.set(r.day, { ...r });
      } else {
        existing.geminiCalls = Math.max(existing.geminiCalls, r.geminiCalls || 0);
        existing.geminiBlockedCalls = Math.max(existing.geminiBlockedCalls, r.geminiBlockedCalls || 0);
        existing.geminiInputTokens = Math.max(existing.geminiInputTokens, r.geminiInputTokens || 0);
        existing.geminiOutputTokens = Math.max(existing.geminiOutputTokens, r.geminiOutputTokens || 0);
        existing.geminiThinkingTokens = Math.max(existing.geminiThinkingTokens, r.geminiThinkingTokens || 0);
        existing.geminiGroundedCalls = Math.max(existing.geminiGroundedCalls, r.geminiGroundedCalls || 0);
        existing.estimatedPaidCostMicros = Math.max(
          existing.estimatedPaidCostMicros,
          r.estimatedPaidCostMicros || 0,
        );
        existing.serverRequests = Math.max(existing.serverRequests, r.serverRequests || 0);
        existing.cacheHitsSaved = Math.max(existing.cacheHitsSaved, r.cacheHitsSaved || 0);
        existing.bytesSavedByCache = Math.max(existing.bytesSavedByCache, r.bytesSavedByCache || 0);
        existing.rateLimitedRequests = Math.max(
          existing.rateLimitedRequests,
          r.rateLimitedRequests || 0,
        );
      }
    }
  }

  public canRunBackgroundAutopilot(): { allowed: boolean; reason?: string } {
    if (this.config.emergencyAiKillSwitch) {
      return { allowed: false, reason: 'emergency-ai-kill-switch' };
    }
    if (this.config.zeroBillMode && !this.config.allowBackgroundAutopilot) {
      return { allowed: false, reason: 'zero-bill-background-paused' };
    }
    const today = this.getOrCreateToday();
    const caps = resolveEffectiveGeminiCaps(this.config);
    if (today.geminiCalls >= caps.totalDailyCap) {
      return { allowed: false, reason: 'daily-gemini-cap-reached' };
    }
    const todayTokens = today.geminiInputTokens + today.geminiOutputTokens + today.geminiThinkingTokens;
    if (this.config.dailyGeminiTokenCap > 0 && todayTokens >= this.config.dailyGeminiTokenCap) {
      return { allowed: false, reason: 'daily-token-cap-reached' };
    }
    return { allowed: true };
  }

  public isSearchGroundingAllowed(): boolean {
    if (this.config.emergencyAiKillSwitch) return false;
    return Boolean(this.config.allowSearchGrounding);
  }

  private getMonthToDateTotals() {
    const todayKey = getLosAngelesDayKey();
    const monthPrefix = todayKey.slice(0, 7); // YYYY-MM
    let geminiCalls = 0;
    let geminiBlockedCalls = 0;
    let geminiInputTokens = 0;
    let geminiOutputTokens = 0;
    let geminiThinkingTokens = 0;
    let geminiGroundedCalls = 0;
    let estimatedPaidCostMicros = 0;

    for (const [day, rec] of this.dailyMap.entries()) {
      if (!day.startsWith(monthPrefix)) continue;
      geminiCalls += rec.geminiCalls;
      geminiBlockedCalls += rec.geminiBlockedCalls;
      geminiInputTokens += rec.geminiInputTokens;
      geminiOutputTokens += rec.geminiOutputTokens;
      geminiThinkingTokens += rec.geminiThinkingTokens;
      geminiGroundedCalls += rec.geminiGroundedCalls;
      estimatedPaidCostMicros += rec.estimatedPaidCostMicros;
    }

    const estimatedPaidCostUsd = Number((estimatedPaidCostMicros / 1_000_000).toFixed(4));
    // Under zero-bill mode with grounding off and calls within free tier, effective bill is $0.00
    const effectiveZeroBillUsd =
      this.config.zeroBillMode && geminiGroundedCalls === 0 ? 0 : estimatedPaidCostUsd;

    return {
      geminiCalls,
      geminiBlockedCalls,
      geminiInputTokens,
      geminiOutputTokens,
      geminiThinkingTokens,
      geminiGroundedCalls,
      estimatedPaidCostMicros,
      estimatedPaidCostUsd,
      effectiveZeroBillUsd,
    };
  }

  public assertGeminiAllowed(params: {
    endpoint: string;
    model?: string;
    wantsGrounding?: boolean;
    isBackground?: boolean;
  }): { allowGrounding: boolean } {
    const today = this.getOrCreateToday();
    const modelCounts = this.getOrCreateTodayModelCounts();
    const mtd = this.getMonthToDateTotals();
    const caps = resolveEffectiveGeminiCaps(this.config);
    const modelLower = (params.model || '').toLowerCase();
    const isLiteModel = modelLower.includes('lite') || modelLower.includes('embed');
    const isHydrogenModel = Boolean(modelLower) && !isLiteModel;

    const block = (reason: string, status: number, code = 'BILLING_GUARD_BLOCKED'): never => {
      today.geminiBlockedCalls += 1;
      today.updatedAt = new Date().toISOString();
      this.pushAiEvent({
        id: `ai_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        at: new Date().toISOString(),
        endpoint: params.endpoint,
        model: params.model || 'blocked',
        inputTokens: 0,
        outputTokens: 0,
        thinkingTokens: 0,
        grounded: Boolean(params.wantsGrounding),
        status: 'blocked',
        estimatedPaidCostMicros: 0,
        reason,
      });
      throw new BillingGuardBlockedError(reason, status, code);
    };

    if (this.config.emergencyAiKillSwitch) {
      block(
        'Blocked by Zero-Bill Guard: Emergency AI Kill Switch is enabled. Disable it in Admin → Billing to resume AI generation.',
        403,
      );
    }

    if (params.isBackground && this.config.zeroBillMode && !this.config.allowBackgroundAutopilot) {
      block(
        'Blocked by Zero-Bill Guard: Background Autopilot is paused in Zero-Bill Mode to prevent unattended Gemini usage.',
        403,
      );
    }

    // Sliding-window RPM protection
    const now = Date.now();
    this.geminiCallTimestampsMs = this.geminiCallTimestampsMs.filter((ts) => now - ts < 60_000);
    if (this.geminiCallTimestampsMs.length >= caps.rpmLimit) {
      block(
        `Rate limit paused (${this.geminiCallTimestampsMs.length}/${caps.rpmLimit} RPM). Wait a few seconds and retry.`,
        429,
        'RPM_LIMIT_REACHED',
      );
    }

    // Per-model daily caps (Hydrogen throws MODEL_CAP_REACHED so callers can fall back to Flash-Lite)
    if (isHydrogenModel && (caps.hydrogenDailyCap <= 0 || modelCounts.hydrogen >= caps.hydrogenDailyCap)) {
      block(
        `Hydrogen daily cap (${modelCounts.hydrogen}/${caps.hydrogenDailyCap}) reached for today. Switching to Flash-Lite or adjust in Admin → Billing.`,
        429,
        'MODEL_CAP_REACHED',
      );
    }
    if (isLiteModel && (caps.flashLiteDailyCap <= 0 || modelCounts.flashLite >= caps.flashLiteDailyCap)) {
      block(
        `Flash-Lite daily cap (${modelCounts.flashLite}/${caps.flashLiteDailyCap}) reached for today. Adjust in Admin → Billing or wait for LA midnight reset.`,
        429,
        'MODEL_CAP_REACHED',
      );
    }

    if (caps.totalDailyCap <= 0 || today.geminiCalls >= caps.totalDailyCap) {
      block(
        `Blocked by Zero-Bill Guard: Daily Gemini call cap (${today.geminiCalls}/${caps.totalDailyCap}) reached. Adjust cap in Admin → Billing or wait for LA midnight reset.`,
        429,
      );
    }

    const todayTokens =
      today.geminiInputTokens + today.geminiOutputTokens + today.geminiThinkingTokens;
    if (this.config.dailyGeminiTokenCap > 0 && todayTokens >= this.config.dailyGeminiTokenCap) {
      block(
        `Blocked by Zero-Bill Guard: Daily token cap (${todayTokens.toLocaleString()}/${this.config.dailyGeminiTokenCap.toLocaleString()}) reached.`,
        429,
      );
    }

    const monthTokens = mtd.geminiInputTokens + mtd.geminiOutputTokens + mtd.geminiThinkingTokens;
    if (
      this.config.monthlyGeminiTokenCap > 0 &&
      monthTokens >= this.config.monthlyGeminiTokenCap
    ) {
      block(
        `Blocked by Zero-Bill Guard: Monthly token cap (${monthTokens.toLocaleString()}/${this.config.monthlyGeminiTokenCap.toLocaleString()}) reached.`,
        429,
      );
    }

    if (
      this.config.monthlyBudgetCapUsd > 0 &&
      mtd.estimatedPaidCostUsd >= this.config.monthlyBudgetCapUsd
    ) {
      block(
        `Blocked by Zero-Bill Guard: Estimated monthly AI spend ($${mtd.estimatedPaidCostUsd.toFixed(4)}) reached your $${this.config.monthlyBudgetCapUsd.toFixed(2)} cap.`,
        429,
      );
    }

    // Grounding costs $35/1,000 requests on paid tier — strictly require explicit opt-in
    const allowGrounding = Boolean(params.wantsGrounding && this.config.allowSearchGrounding);
    return { allowGrounding };
  }

  public recordGeminiUsage(params: {
    endpoint: string;
    model: string;
    grounded: boolean;
    usageMetadata?: {
      promptTokenCount?: number;
      candidatesTokenCount?: number;
      thoughtsTokenCount?: number;
      totalTokenCount?: number;
    };
    fallbackPromptChars?: number;
    fallbackOutputChars?: number;
  }): void {
    const today = this.getOrCreateToday();
    const meta = params.usageMetadata || {};
    const inputTokens =
      typeof meta.promptTokenCount === 'number' && meta.promptTokenCount > 0
        ? Math.round(meta.promptTokenCount)
        : Math.max(1, Math.round((params.fallbackPromptChars || 400) / 4));
    const outputTokens =
      typeof meta.candidatesTokenCount === 'number' && meta.candidatesTokenCount > 0
        ? Math.round(meta.candidatesTokenCount)
        : Math.max(1, Math.round((params.fallbackOutputChars || 200) / 4));
    const thinkingTokens =
      typeof meta.thoughtsTokenCount === 'number' && meta.thoughtsTokenCount > 0
        ? Math.round(meta.thoughtsTokenCount)
        : 0;

    const costMicros = estimatePaidCostMicros({
      model: params.model,
      inputTokens,
      outputTokens,
      thinkingTokens,
      grounded: params.grounded,
    });

    today.geminiCalls += 1;
    today.geminiInputTokens += inputTokens;
    today.geminiOutputTokens += outputTokens;
    today.geminiThinkingTokens += thinkingTokens;
    if (params.grounded) {
      today.geminiGroundedCalls += 1;
    }
    today.estimatedPaidCostMicros += costMicros;
    today.updatedAt = new Date().toISOString();

    const modelCounts = this.getOrCreateTodayModelCounts();
    const lowerModel = (params.model || '').toLowerCase();
    if (lowerModel.includes('lite') || lowerModel.includes('embed')) {
      modelCounts.flashLite += 1;
    } else {
      modelCounts.hydrogen += 1;
    }
    const now = Date.now();
    this.geminiCallTimestampsMs = this.geminiCallTimestampsMs.filter((ts) => now - ts < 60_000);
    this.geminiCallTimestampsMs.push(now);

    this.pushAiEvent({
      id: `ai_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      at: new Date().toISOString(),
      endpoint: params.endpoint,
      model: params.model,
      inputTokens,
      outputTokens,
      thinkingTokens,
      grounded: params.grounded,
      status: 'allowed',
      estimatedPaidCostMicros: costMicros,
    });
  }

  private pushAiEvent(evt: GeminiUsageEvent): void {
    this.recentAiEvents.unshift(evt);
    if (this.recentAiEvents.length > 40) {
      this.recentAiEvents.length = 40;
    }
  }

  public recordSeoCacheHit(docsSaved: number, bytesSaved: number): void {
    this.seoCacheHits += 1;
    this.readsSavedByCache += Math.max(1, docsSaved);
    this.bytesSavedByCache += Math.max(0, bytesSaved);
    const today = this.getOrCreateToday();
    today.cacheHitsSaved += Math.max(1, docsSaved);
    today.bytesSavedByCache += Math.max(0, bytesSaved);
    today.updatedAt = new Date().toISOString();
  }

  private addDailyServerReads(count: number): void {
    const day = getLosAngelesDayKey();
    const prev = this.dailyServerReadsMap.get(day) || 0;
    this.dailyServerReadsMap.set(day, prev + Math.max(1, count));
    if (this.dailyServerReadsMap.size > 45) {
      const oldest = Array.from(this.dailyServerReadsMap.keys()).sort()[0];
      if (oldest) this.dailyServerReadsMap.delete(oldest);
    }
  }

  private addDailyEgressBytes(bytes: number): void {
    if (!Number.isFinite(bytes) || bytes <= 0) return;
    const day = getLosAngelesDayKey();
    const prev = this.dailyEgressMap.get(day) || 0;
    this.dailyEgressMap.set(day, prev + bytes);
    if (this.dailyEgressMap.size > 45) {
      const oldest = Array.from(this.dailyEgressMap.keys()).sort()[0];
      if (oldest) this.dailyEgressMap.delete(oldest);
    }
  }

  public recordSeoCacheMiss(docsRead: number): void {
    this.seoCacheMisses += 1;
    const n = Math.max(1, docsRead);
    this.serverFirestoreReads += n;
    this.addDailyServerReads(n);
  }

  public recordMediaCacheHit(bytesSaved: number, cacheSize: number): void {
    this.mediaCacheHits += 1;
    this.mediaCacheEntries = cacheSize;
    this.readsSavedByCache += 1;
    this.bytesSavedByCache += Math.max(0, bytesSaved);
    const today = this.getOrCreateToday();
    today.cacheHitsSaved += 1;
    today.bytesSavedByCache += Math.max(0, bytesSaved);
    today.updatedAt = new Date().toISOString();
  }

  public recordMediaCacheMiss(cacheSize: number): void {
    this.mediaCacheMisses += 1;
    this.mediaCacheEntries = cacheSize;
    this.serverFirestoreReads += 1;
    this.addDailyServerReads(1);
  }

  public recordResumeCacheHit(bytesSaved: number): void {
    this.resumeCacheHits += 1;
    this.readsSavedByCache += 1;
    this.bytesSavedByCache += Math.max(0, bytesSaved);
    const today = this.getOrCreateToday();
    today.cacheHitsSaved += 1;
    today.bytesSavedByCache += Math.max(0, bytesSaved);
    today.updatedAt = new Date().toISOString();
  }

  public recordResumeCacheMiss(): void {
    this.resumeCacheMisses += 1;
    this.serverFirestoreReads += 1;
    this.addDailyServerReads(1);
  }

  public recordServerFirestoreRead(count = 1): void {
    const n = Math.max(1, count);
    this.serverFirestoreReads += n;
    this.addDailyServerReads(n);
  }

  public updateMediaCacheEntries(size: number): void {
    this.mediaCacheEntries = Math.max(0, size);
  }

  public requestTelemetryMiddleware = (req: Request, res: Response, next: NextFunction): void => {
    const startMs = Date.now();
    const pathname = req.path || '/';
    const ua = String(req.headers['user-agent'] || '');

    // Ignore Vite dev HMR/module asset noise when measuring billing metrics
    if (
      pathname.startsWith('/@') ||
      pathname.startsWith('/node_modules/') ||
      pathname.startsWith('/src/')
    ) {
      next();
      return;
    }

    this.totalRequests += 1;
    const today = this.getOrCreateToday();
    today.serverRequests += 1;

    if (CRAWLER_UA_RE.test(ua)) {
      this.crawlerRequests += 1;
    }
    if (pathname.startsWith('/api/media/')) {
      this.mediaRequests += 1;
    } else if (pathname === '/api/resume') {
      this.resumeRequests += 1;
    } else if (pathname.startsWith('/api/')) {
      this.apiRequests += 1;
    } else if (
      pathname === '/' ||
      pathname.startsWith('/writing') ||
      pathname.startsWith('/work') ||
      pathname.startsWith('/about') ||
      pathname === '/sitemap.xml' ||
      pathname === '/rss.xml' ||
      pathname === '/feed.xml'
    ) {
      this.ssrRequests += 1;
    }

    let responseBytes = 0;
    const origWrite = res.write.bind(res) as (...args: unknown[]) => boolean;
    const origEnd = res.end.bind(res) as (...args: unknown[]) => Response;

    res.write = ((chunk: unknown, ...rest: unknown[]) => {
      if (chunk) {
        responseBytes += Buffer.isBuffer(chunk)
          ? chunk.length
          : Buffer.byteLength(String(chunk), 'utf8');
      }
      return origWrite(chunk, ...rest);
    }) as typeof res.write;

    res.end = ((chunk?: unknown, ...rest: unknown[]) => {
      if (chunk && typeof chunk !== 'function') {
        responseBytes += Buffer.isBuffer(chunk)
          ? chunk.length
          : Buffer.byteLength(String(chunk), 'utf8');
      }
      return origEnd(chunk, ...rest);
    }) as typeof res.end;

    res.on('finish', () => {
      const elapsed = Math.max(1, Date.now() - startMs);
      this.totalDurationMs += elapsed;
      const contentLenHeader = Number(res.getHeader('content-length') || 0);
      const finalBytes = Math.max(responseBytes, Number.isFinite(contentLenHeader) ? contentLenHeader : 0);
      if (finalBytes > 0) {
        this.addDailyEgressBytes(finalBytes);
      }
    });

    next();
  };

  private getSecondsUntilLaMidnight(): number {
    try {
      const now = new Date();
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/Los_Angeles',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      }).formatToParts(now);
      const h = Number(parts.find((p) => p.type === 'hour')?.value || 0) % 24;
      const m = Number(parts.find((p) => p.type === 'minute')?.value || 0);
      const s = Number(parts.find((p) => p.type === 'second')?.value || 0);
      const elapsed = h * 3600 + m * 60 + s;
      return Math.max(60, 86400 - elapsed);
    } catch {
      return 3600;
    }
  }

  private getMonthToDateServerRequests(): number {
    const monthPrefix = getLosAngelesDayKey().slice(0, 7);
    let total = 0;
    for (const [day, rec] of this.dailyMap.entries()) {
      if (day.startsWith(monthPrefix)) {
        total += rec.serverRequests || 0;
      }
    }
    return total;
  }

  public getQuotaBreakerStatus() {
    const today = this.getOrCreateToday();
    const dayKey = today.day;
    const dailyRequests = today.serverRequests || 0;
    const monthlyRequests = this.getMonthToDateServerRequests();
    const dailyEgressBytes = this.dailyEgressMap.get(dayKey) || 0;
    const dailyServerReads = this.dailyServerReadsMap.get(dayKey) || 0;
    const retryAfterSeconds = this.getSecondsUntilLaMidnight();
    const hrs = Math.floor(retryAfterSeconds / 3600);
    const mins = Math.floor((retryAfterSeconds % 3600) / 60);
    const resetLabel = `${hrs}h ${mins}m (LA Midnight)`;

    const armed = Boolean(this.config.zeroBillMode);
    let tripped = false;
    let reason: string | undefined;
    let metric: string | undefined;

    if (armed) {
      if (dailyRequests >= this.DAILY_FREE_REQUEST_STOP) {
        tripped = true;
        metric = 'dailyRequests';
        reason = `Daily free-tier request cap (${dailyRequests.toLocaleString()}/${this.DAILY_FREE_REQUEST_STOP.toLocaleString()}) reached.`;
      } else if (monthlyRequests >= this.MONTHLY_FREE_REQUEST_STOP) {
        tripped = true;
        metric = 'monthlyRequests';
        reason = `Monthly free-tier request cap (${monthlyRequests.toLocaleString()}/${this.MONTHLY_FREE_REQUEST_STOP.toLocaleString()}) reached.`;
      } else if (dailyEgressBytes >= this.DAILY_FREE_EGRESS_BYTES_STOP) {
        tripped = true;
        metric = 'dailyEgressBytes';
        reason = `Daily free-tier bandwidth cap (${(dailyEgressBytes / (1024 * 1024)).toFixed(1)} MB / ${(this.DAILY_FREE_EGRESS_BYTES_STOP / (1024 * 1024)).toFixed(0)} MB) reached.`;
      } else if (dailyServerReads >= this.DAILY_FREE_SERVER_READS_STOP) {
        tripped = true;
        metric = 'dailyServerReads';
        reason = `Daily free-tier Firestore read cap (${dailyServerReads.toLocaleString()}/${this.DAILY_FREE_SERVER_READS_STOP.toLocaleString()}) reached.`;
      }
    }

    return {
      armed,
      tripped,
      reason,
      metric,
      retryAfterSeconds,
      resetLabel,
      dailyRequests,
      dailyRequestCap: this.DAILY_FREE_REQUEST_STOP,
      monthlyRequests,
      monthlyRequestCap: this.MONTHLY_FREE_REQUEST_STOP,
      dailyEgressBytes,
      dailyEgressCapBytes: this.DAILY_FREE_EGRESS_BYTES_STOP,
      dailyServerReads,
      dailyServerReadCap: this.DAILY_FREE_SERVER_READS_STOP,
    };
  }

  /**
   * Auto-Stop Free-Quota Circuit Breaker.
   * When Zero-Bill Mode is ON and daily/monthly free limits are reached, public pages
   * and heavy endpoints automatically pause (HTTP 503 + Retry-After) until the quota resets,
   * while /admin and /api/admin/* remain accessible to the site owner.
   */
  public freeQuotaCircuitBreakerMiddleware = (req: Request, res: Response, next: NextFunction): void => {
    const pathname = req.path || '/';
    if (
      pathname === '/admin' ||
      pathname.startsWith('/admin/') ||
      pathname.startsWith('/api/admin/') ||
      pathname === '/api/health' ||
      pathname.startsWith('/@') ||
      pathname.startsWith('/node_modules/') ||
      pathname.startsWith('/src/') ||
      pathname.startsWith('/assets/') ||
      pathname.startsWith('/favicon')
    ) {
      next();
      return;
    }

    const status = this.getQuotaBreakerStatus();
    if (!status.tripped) {
      next();
      return;
    }

    res.setHeader('Retry-After', String(status.retryAfterSeconds));
    res.setHeader('Cache-Control', 'no-store');
    if (pathname.startsWith('/api/')) {
      res.status(503).json({
        error: 'Site temporarily paused to stay within Always-Free quota.',
        reason: status.reason,
        resumesIn: status.resetLabel,
      });
      return;
    }

    res.status(503).setHeader('Content-Type', 'text/html; charset=utf-8').send(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><meta name="robots" content="noindex"/><title>Temporarily Paused — Free Quota Reset</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;font-family:system-ui,-apple-system,sans-serif;background:#faf8f5;color:#1c1917;padding:24px}main{max-width:460px;border:1px solid #e7e5e4;background:#fff;padding:28px;border-radius:8px}h1{font-size:20px;margin:0 0 10px}p{font-size:14px;line-height:1.6;color:#57534e;margin:0 0 12px}code{font-size:12px;background:#f5f5f4;padding:2px 6px;border-radius:4px}</style></head><body><main><h1>Site paused until free quota resets</h1><p>This personal site runs strictly on free-tier infrastructure and has automatically paused for today after reaching its daily free traffic limit.</p><p>It will resume automatically in <strong>${status.resetLabel}</strong>.</p></main></body></html>`,
    );
  };

  /**
   * Sliding-window per-IP rate limiter to stop runaway bots/scrapers from inflating
   * Cloud Run request counts or Firestore reads/egress.
   */
  public checkPublicRateLimit(ip: string, bucketName: string, maxPerMinute: number): boolean {
    const now = Date.now();
    const key = `${bucketName}:${ip}`;
    const prev = this.ipBuckets.get(key) || [];
    const recent = prev.filter((ts) => now - ts < 60_000);
    if (recent.length >= maxPerMinute) {
      this.ipBuckets.set(key, recent);
      this.rateLimitedRequests += 1;
      const today = this.getOrCreateToday();
      today.rateLimitedRequests += 1;
      today.updatedAt = new Date().toISOString();
      return true;
    }
    recent.push(now);
    this.ipBuckets.set(key, recent);
    if (this.ipBuckets.size > 1500) {
      for (const [k, times] of this.ipBuckets.entries()) {
        if (times.every((ts) => now - ts >= 60_000)) {
          this.ipBuckets.delete(k);
        }
      }
    }
    return false;
  }

  public getSummary(): ServerBillingSummary {
    const today = this.getOrCreateToday();
    const mtd = this.getMonthToDateTotals();
    const uptimeSeconds = Math.max(1, Math.round((Date.now() - this.startedAtMs) / 1000));
    const memoryRssMb = Math.round(process.memoryUsage().rss / (1024 * 1024));
    const avgResponseMs =
      this.totalRequests > 0 ? Math.round(this.totalDurationMs / this.totalRequests) : 0;

    // Conservative extrapolation to 30 days using at least 1 hour denominator to avoid wild early spikes
    const effectiveHours = Math.max(1, uptimeSeconds / 3600);
    const reqsPerHour = this.totalRequests / effectiveHours;
    const estimatedMonthlyRequests = Math.round(reqsPerHour * 24 * 30);
    // Assume 1 vCPU, 0.5 GiB instance active during request duration
    const avgDurationSec = Math.max(0.05, avgResponseMs / 1000);
    const estimatedMonthlyVcpuSec = Math.round(estimatedMonthlyRequests * avgDurationSec);
    const estimatedMonthlyGibSec = Math.round(estimatedMonthlyVcpuSec * 0.5);

    return {
      day: today.day,
      uptimeSeconds,
      memoryRssMb,
      config: this.getConfig(),
      today: { ...today },
      monthToDate: {
        geminiCalls: mtd.geminiCalls,
        geminiBlockedCalls: mtd.geminiBlockedCalls,
        geminiInputTokens: mtd.geminiInputTokens,
        geminiOutputTokens: mtd.geminiOutputTokens,
        geminiThinkingTokens: mtd.geminiThinkingTokens,
        geminiGroundedCalls: mtd.geminiGroundedCalls,
        estimatedPaidCostUsd: mtd.estimatedPaidCostUsd,
        effectiveZeroBillUsd: mtd.effectiveZeroBillUsd,
      },
      serverMetrics: {
        totalRequests: this.totalRequests,
        ssrRequests: this.ssrRequests,
        apiRequests: this.apiRequests,
        mediaRequests: this.mediaRequests,
        resumeRequests: this.resumeRequests,
        crawlerRequests: this.crawlerRequests,
        rateLimitedRequests: this.rateLimitedRequests,
        seoCacheHits: this.seoCacheHits,
        seoCacheMisses: this.seoCacheMisses,
        mediaCacheHits: this.mediaCacheHits,
        mediaCacheMisses: this.mediaCacheMisses,
        mediaCacheEntries: this.mediaCacheEntries,
        resumeCacheHits: this.resumeCacheHits,
        resumeCacheMisses: this.resumeCacheMisses,
        serverFirestoreReads: this.serverFirestoreReads,
        readsSavedByCache: this.readsSavedByCache,
        bytesSavedByCache: this.bytesSavedByCache,
        avgResponseMs,
        estimatedMonthlyRequests,
        estimatedMonthlyVcpuSec,
        estimatedMonthlyGibSec,
      },
      quotaBreaker: this.getQuotaBreakerStatus(),
      recentAiEvents: [...this.recentAiEvents],
    };
  }
}

export const billingGuard = new ServerBillingGuard();
