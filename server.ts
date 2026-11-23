import 'dotenv/config';
import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import firebaseConfig from './firebase-applet-config.json' with { type: 'json' };
import {
  AutopilotBackgroundManager,
  createGeminiClient,
  discoverLiveSignals,
  extractGeminiHttpError,
  requireAdminAuth,
  runFourStageArticlePipeline,
} from './server/autopilotEngine.ts';
import { billingGuard } from './server/billingGuard.ts';
import {
  getPublicMonetizationConfig,
  savePublicMonetizationConfig,
} from './server/editorial/monetizationStore.ts';
import {
  diagnoseAndFixLabError,
  generateFullBlogPostFromLab,
  generateStarterCodeWithGemini,
  generateWorkingNotebookWithHydrogen,
  runLabChatTurn,
  runLabMiniRagBridge,
  synthesizeLabTakeaways,
  synthesizeResearchDossier,
} from './server/editorial/labEngine.ts';
import {
  generateCareerLevelUpProblems,
  scanAndScoreOfficialProblems,
  verifyPublicHttpsUrl,
} from './server/editorial/problemRadarEngine.ts';
import {
  buildGitHubAuthorizeUrl,
  clearGitHubSession,
  createPublicLabGitHubRepo,
  getGitHubAuthStatusAsync,
  getGitHubSessionFromRequest,
  handleGitHubOAuthCallback,
  listUserGitHubRepos,
  pollLabActionsRun,
  pullLabActionsMetrics,
  pushAndDispatchLabActions,
  pushReproBundleToGitHub,
  resolveGitHubSessionForRequest,
} from './server/editorial/githubOAuthService.ts';
import {
  checkConfiguredModelsAvailability,
  getCachedModelAvailability,
} from './server/editorial/modelConfig.ts';
import { safePublicFetch } from './server/security/ssrfGuard.ts';
import { generateSocialRepurpose } from './server/editorial/socialRepurposer.ts';
import { analyzeAuthorStyle, type AuthorPostCorpusItem } from './server/editorial/styleAnalyzer.ts';
import {
  buildSitemapXml,
  injectRouteSeoMeta,
  isPrivateNoIndexPath,
} from './server/seoMeta.ts';
import { SEED_POSTS } from './src/data/seedData.ts';
import type {
  AutopilotConfig,
  AutopilotDraft,
  AutopilotSignal,
  AutopilotSourceId,
  AutopilotStreamEvent,
  BillingDailyRecord,
  BillingGuardConfig,
  LabModelPreference,
  LabWebSearchMode,
  NarrativeArcId,
  ProblemRadarScanConfig,
  PublicMonetizationConfig,
  ReproBundleFile,
  SocialAngle,
} from './src/types.ts';
import { DEFAULT_AUTOPILOT_BEATS } from './src/utils/autopilotAudit.ts';
import {
  DEFAULT_STACKOVERFLOW_TAGS,
  DEFAULT_TRACKED_GITHUB_REPOS,
} from './src/utils/labSafetyAndBundle.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT) || 3000;

const PUBLIC_FREE_SOURCES: AutopilotSourceId[] = [
  'google-news',
  'bing-news',
  'hacker-news',
  'tech-press',
  'github',
  'arxiv',
  'huggingface',
  'lobsters',
  'dev-to',
];

const PUBLIC_BEAT_MAP: Record<string, string[]> = {
  all: [...DEFAULT_AUTOPILOT_BEATS],
  ai: ['AI Engineering, RAG, and Agents'],
  systems: ['Databases, SQL, and Backend Systems'],
  oss: ['Open Source and Developer Tools'],
  industry: ['Broader Tech and Industry News'],
};

let firestoreDbPromise: Promise<import('firebase/firestore').Firestore> | null = null;

async function getFirestoreDb() {
  if (!firestoreDbPromise) {
    firestoreDbPromise = (async () => {
      const { getApps, initializeApp } = await import('firebase/app');
      const { getFirestore } = await import('firebase/firestore');
      const app = getApps()[0] ?? initializeApp(firebaseConfig);
      const firestoreDatabaseId = (firebaseConfig as { firestoreDatabaseId?: string }).firestoreDatabaseId;
      return firestoreDatabaseId ? getFirestore(app, firestoreDatabaseId) : getFirestore(app);
    })();
  }
  return firestoreDbPromise;
}

// Admin-only cached published posts from your live portfolio (used ONLY for Author Stylometry & title dedupe)
let cachedAuthorCorpus: { posts: AuthorPostCorpusItem[]; at: number } | null = null;
const AUTHOR_CORPUS_CACHE_MS = 15 * 60_000;

async function getAuthorCorpus(bypassCache = false): Promise<AuthorPostCorpusItem[]> {
  if (!bypassCache && cachedAuthorCorpus && Date.now() - cachedAuthorCorpus.at < AUTHOR_CORPUS_CACHE_MS) {
    billingGuard.recordSeoCacheHit(cachedAuthorCorpus.posts.length || 1, 8192);
    return cachedAuthorCorpus.posts;
  }

  try {
    const { collection, getDocs, query, where } = await import('firebase/firestore');
    const db = await getFirestoreDb();
    const snap = await getDocs(query(collection(db, 'posts'), where('status', '==', 'published')));
    billingGuard.recordSeoCacheMiss(Math.max(1, snap.docs.length));

    const posts: AuthorPostCorpusItem[] = snap.docs.map((d) => {
      const raw = d.data() as Record<string, unknown>;
      return {
        title: typeof raw.title === 'string' ? raw.title : d.id,
        slug: typeof raw.slug === 'string' ? raw.slug : d.id,
        summary: typeof raw.summary === 'string' ? raw.summary : '',
        body: typeof raw.body === 'string' ? raw.body : '',
      };
    });

    if (posts.length > 0) {
      cachedAuthorCorpus = { posts, at: Date.now() };
      return posts;
    }
  } catch {
    // Fall back to local seed corpus for stylometry if Firestore read fails
  }

  const fallback = SEED_POSTS.filter((p) => p.status === 'published').map((p) => ({
    title: p.title,
    slug: p.slug,
    summary: p.summary,
    body: p.body,
  }));
  cachedAuthorCorpus = { posts: fallback, at: Date.now() };
  return fallback;
}

// Public 15-minute RAM cache for the free public Signal Radar ($0 cost, zero Firestore/Gemini calls)
const publicRadarCache = new Map<string, { signals: AutopilotSignal[]; scannedAt: string; at: number }>();
const PUBLIC_RADAR_TTL_MS = 15 * 60_000;

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '1mb' }));

  const resolveRequestOrigin = (req: express.Request): string => {
    const envUrl = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
    if (envUrl && /^https?:\/\//i.test(envUrl)) return envUrl;
    const proto = (req.headers['x-forwarded-proto'] as string)?.split(',')[0]?.trim() || req.protocol || 'https';
    const host = (req.headers['x-forwarded-host'] as string)?.split(',')[0]?.trim() || req.get('host') || `localhost:${PORT}`;
    return `${proto}://${host}`;
  };

  const getAllowedRequestOrigins = (req: express.Request): Set<string> => {
    const allowed = new Set<string>();
    const proto = (req.headers['x-forwarded-proto'] as string)?.split(',')[0]?.trim() || req.protocol || 'https';
    const host = (req.headers['x-forwarded-host'] as string)?.split(',')[0]?.trim() || req.get('host') || `localhost:${PORT}`;
    allowed.add(`${proto}://${host}`);
    for (const raw of [process.env.APP_URL, process.env.SHARED_APP_URL]) {
      const clean = (raw || '').trim();
      if (clean && /^https?:\/\//i.test(clean)) {
        try {
          allowed.add(new URL(clean).origin);
        } catch {
          // ignore malformed env URL
        }
      }
    }
    return allowed;
  };

  // Selective SEO & Security Headers:
  // Strictly enforce noindex, no-referrer, and no-store on private /studio, /admin, /api/*, and /auth/*
  app.use((req, res, next) => {
    const isPrivateApi =
      req.path.startsWith('/api/autopilot/') ||
      req.path.startsWith('/api/admin/') ||
      req.path.startsWith('/api/auth/') ||
      req.path.startsWith('/auth/');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
    if (isPrivateNoIndexPath(req.path) || isPrivateApi) {
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive, nosnippet, noimageindex');
      res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    } else {
      res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    }

    // Defense-in-depth: block cross-origin browser requests to private mutating endpoints
    if (
      isPrivateApi &&
      req.method !== 'GET' &&
      req.method !== 'HEAD' &&
      req.method !== 'OPTIONS' &&
      req.path !== '/api/autopilot/cron'
    ) {
      const originHeader = req.headers.origin;
      if (typeof originHeader === 'string' && originHeader.trim()) {
        const allowed = getAllowedRequestOrigins(req);
        try {
          const normalizedOrigin = new URL(originHeader.trim()).origin;
          if (!allowed.has(normalizedOrigin)) {
            res.status(403).json({ error: 'Cross-origin request rejected.' });
            return;
          }
        } catch {
          res.status(403).json({ error: 'Invalid request origin.' });
          return;
        }
      }
    }

    next();
  });

  app.use(billingGuard.requestTelemetryMiddleware);
  app.use(billingGuard.freeQuotaCircuitBreakerMiddleware);

  // Crawl rules: Allow public SchemaBrief tools, explicitly block private /studio, /admin, and /api/
  app.get('/robots.txt', (req, res) => {
    const origin = resolveRequestOrigin(req);
    const body = [
      'User-agent: *',
      'Allow: /',
      'Disallow: /studio',
      'Disallow: /admin',
      'Disallow: /api/',
      '',
      `Sitemap: ${origin}/sitemap.xml`,
      '',
    ].join('\n');
    res
      .status(200)
      .setHeader('Content-Type', 'text/plain; charset=utf-8')
      .setHeader('Cache-Control', 'public, max-age=3600')
      .send(body);
  });

  // Dynamic XML Sitemap listing ONLY the 4 public SchemaBrief SEO routes
  app.get('/sitemap.xml', (req, res) => {
    const origin = resolveRequestOrigin(req);
    res
      .status(200)
      .setHeader('Content-Type', 'application/xml; charset=utf-8')
      .setHeader('Cache-Control', 'public, max-age=3600')
      .send(buildSitemapXml(origin));
  });

  // Disable legacy portfolio RSS feeds
  app.get(['/rss.xml', '/feed.xml'], (_req, res) => {
    res.status(404).setHeader('Content-Type', 'text/plain; charset=utf-8').send('Not Found');
  });

  // Health check
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'schemabrief', timestamp: new Date().toISOString() });
  });

  // =========================================================================
  // ZONE 1: PUBLIC READ-ONLY $0 ROUTES (ZERO GEMINI, ZERO FIRESTORE)
  // =========================================================================
  app.get('/api/public/radar', async (req, res) => {
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    if (billingGuard.checkPublicRateLimit(clientIp, 'public-radar', 30)) {
      res.setHeader('Retry-After', '60');
      return res.status(429).json({ error: 'Too many requests. Please wait a minute.' });
    }

    const beatKey =
      typeof req.query.beat === 'string' && req.query.beat in PUBLIC_BEAT_MAP
        ? req.query.beat
        : 'all';
    const timeWindow =
      req.query.window === '24h' || req.query.window === '30d' ? req.query.window : '7d';
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 80) : '';
    const force = req.query.refresh === '1';

    const cacheKey = `${beatKey}::${timeWindow}::${q.toLowerCase()}`;
    const cached = publicRadarCache.get(cacheKey);
    if (!force && cached && Date.now() - cached.at < PUBLIC_RADAR_TTL_MS) {
      res.setHeader('Cache-Control', 'public, max-age=180');
      return res.json({
        signals: cached.signals,
        scannedAt: cached.scannedAt,
        cached: true,
      });
    }

    // Extra rate-limit on forced uncached scans to protect free upstream feeds
    if (force && billingGuard.checkPublicRateLimit(clientIp, 'public-radar-refresh', 6)) {
      if (cached) {
        return res.json({ signals: cached.signals, scannedAt: cached.scannedAt, cached: true });
      }
      return res.status(429).json({ error: 'Refresh rate limit reached. Try again shortly.' });
    }

    try {
      const selectedFields = PUBLIC_BEAT_MAP[beatKey] || [...DEFAULT_AUTOPILOT_BEATS];
      const signals = await discoverLiveSignals({
        selectedFields: q.length >= 2 ? [] : selectedFields,
        customTopics: [],
        excludedKeywords: [],
        enabledSources: PUBLIC_FREE_SOURCES,
        strictKeywordMatch: false,
        searchQuery: q.length >= 2 ? q : undefined,
        timeWindow,
        existingTitles: [],
        forceRefresh: force,
      });

      const scannedAt = new Date().toISOString();
      publicRadarCache.set(cacheKey, { signals, scannedAt, at: Date.now() });
      if (publicRadarCache.size > 40) {
        const oldestKey = publicRadarCache.keys().next().value;
        if (oldestKey) publicRadarCache.delete(oldestKey);
      }

      res.setHeader('Cache-Control', 'public, max-age=180');
      return res.json({ signals, scannedAt, cached: false });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to load public radar right now.';
      return res.status(502).json({ error: message });
    }
  });

  app.get('/api/public/monetization', async (_req, res) => {
    const config = await getPublicMonetizationConfig();
    res.setHeader('Cache-Control', 'public, max-age=120');
    return res.json({ config });
  });

  // =========================================================================
  // ZONE 2: PRIVATE ADMIN WORKBENCH ROUTES (STRICTLY LOCKED TO ADMIN EMAIL)
  // =========================================================================
  const autopilotManager = new AutopilotBackgroundManager(() => getAuthorCorpus(false));
  autopilotManager.startScheduler();

  // Non-blocking startup verification of configured Gemini models via models.list()
  void (async () => {
    try {
      const apiKey = (process.env.GEMINI_API_KEY || '').trim();
      await checkConfiguredModelsAvailability(apiKey ? createGeminiClient() : null);
    } catch {
      // Non-fatal; status endpoint exposes warning cleanly
    }
  })();

  // Workbench Quota Meter & startup model availability status
  app.get('/api/autopilot/workbench-status', requireAdminAuth, (_req, res) => {
    return res.json(billingGuard.getWorkbenchQuotaSummary(getCachedModelAvailability()));
  });

  app.post('/api/admin/seo-refresh', requireAdminAuth, (_req, res) => {
    cachedAuthorCorpus = null;
    publicRadarCache.clear();
    res.json({ ok: true, refreshedAt: new Date().toISOString() });
  });

  app.post('/api/admin/monetization', requireAdminAuth, async (req, res) => {
    const incoming = req.body?.config as Partial<PublicMonetizationConfig> | undefined;
    const config = await savePublicMonetizationConfig(incoming || {});
    return res.json({ config });
  });

  // Billing & Zero-Bill Guard telemetry + config sync
  app.post('/api/admin/billing/summary', requireAdminAuth, (req, res) => {
    const incomingConfig = req.body?.config as Partial<BillingGuardConfig> | undefined;
    if (incomingConfig && typeof incomingConfig === 'object') {
      billingGuard.syncConfig(incomingConfig);
    }
    const persistedDaily = req.body?.persistedDaily as BillingDailyRecord[] | undefined;
    if (Array.isArray(persistedDaily) && persistedDaily.length > 0) {
      billingGuard.mergePersistedDailyRecords(persistedDaily);
    }
    return res.json(billingGuard.getSummary());
  });

  app.post('/api/admin/billing/config', requireAdminAuth, (req, res) => {
    const incomingConfig = req.body?.config as Partial<BillingGuardConfig> | undefined;
    const config =
      incomingConfig && typeof incomingConfig === 'object'
        ? billingGuard.syncConfig(incomingConfig)
        : billingGuard.getConfig();
    return res.json({ config });
  });

  app.post('/api/admin/billing/clear-caches', requireAdminAuth, (_req, res) => {
    cachedAuthorCorpus = null;
    publicRadarCache.clear();
    return res.json({ ok: true, clearedAt: new Date().toISOString() });
  });

  // Deterministic Live Author Stylometry Profile ($0, 0 Gemini calls)
  app.post('/api/autopilot/style-profile', requireAdminAuth, async (req, res) => {
    try {
      const topicHint =
        typeof req.body?.topicHint === 'string' ? req.body.topicHint.trim().slice(0, 160) : 'AI systems and databases';
      const corpus = await getAuthorCorpus(Boolean(req.body?.forceRefresh));
      const profile = analyzeAuthorStyle(corpus, topicHint);
      return res.json({ profile, totalPublishedPosts: corpus.length });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to compute style profile.';
      return res.status(500).json({ error: message });
    }
  });

  // LinkedIn & X Thread Social Repurposer (Structured Gemini, Zero-Bill Guarded)
  app.post('/api/autopilot/repurpose-social', requireAdminAuth, async (req, res) => {
    try {
      const title = typeof req.body?.title === 'string' ? req.body.title.trim().slice(0, 220) : '';
      const excerpt = typeof req.body?.excerpt === 'string' ? req.body.excerpt.trim().slice(0, 400) : '';
      const body = typeof req.body?.body === 'string' ? req.body.body.trim().slice(0, 40000) : '';
      const postUrl =
        typeof req.body?.postUrl === 'string' && /^https?:\/\//i.test(req.body.postUrl.trim())
          ? req.body.postUrl.trim().slice(0, 300)
          : undefined;
      const angle: SocialAngle =
        req.body?.angle === 'contrarian-take' || req.body?.angle === 'technical-breakdown'
          ? req.body.angle
          : 'builder-insight';

      if (!title || body.length < 120) {
        return res.status(400).json({ error: 'Provide an article title and at least 120 characters of body text.' });
      }

      const ai = createGeminiClient();
      const authorCorpus = await getAuthorCorpus(false);
      const result = await generateSocialRepurpose({
        ai,
        title,
        excerpt: excerpt || title,
        body,
        postUrl,
        angle,
        authorCorpus,
      });
      return res.json({ result });
    } catch (err) {
      const { status, message } = extractGeminiHttpError(err);
      return res.status(status).json({ error: message });
    }
  });

  // Multi-Site Custom Webhook Publisher (SSRF-safe server proxy with DNS + redirect checks)
  app.post('/api/autopilot/webhook-publish', requireAdminAuth, async (req, res) => {
    try {
      const targetUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
      if (!targetUrl) {
        return res.status(400).json({ error: 'Enter a valid public https:// webhook URL.' });
      }
      const authHeaderName =
        typeof req.body?.authHeaderName === 'string'
          ? req.body.authHeaderName.trim().replace(/[^a-zA-Z0-9-]/g, '').slice(0, 64)
          : '';
      const authHeaderValue =
        typeof req.body?.authHeaderValue === 'string' ? req.body.authHeaderValue.trim().slice(0, 400) : '';
      const payload = req.body?.payload;
      if (!payload || typeof payload !== 'object') {
        return res.status(400).json({ error: 'Missing article payload.' });
      }

      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'User-Agent': 'SignalDesk-Editorial-Webhook/1.0',
      };
      if (authHeaderName && authHeaderValue) {
        headers[authHeaderName] = authHeaderValue;
      }

      const { response: upstream } = await safePublicFetch(targetUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(10000),
      });

      const responseSnippet = (await upstream.text().catch(() => '')).slice(0, 240);
      if (!upstream.ok) {
        return res.status(502).json({
          error: `Webhook returned HTTP ${upstream.status}${responseSnippet ? `: ${responseSnippet}` : ''}`,
        });
      }

      return res.json({
        ok: true,
        status: upstream.status,
        responseSnippet,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Webhook delivery failed.';
      const status =
        message.includes('public https://') || message.includes('restricted network address')
          ? 400
          : 502;
      return res.status(status).json({ error: message });
    }
  });

  // Autopilot status & config sync
  app.post('/api/autopilot/status', requireAdminAuth, (req, res) => {
    const incomingConfig = req.body?.config as Partial<AutopilotConfig> | undefined;
    if (incomingConfig && typeof incomingConfig === 'object') {
      autopilotManager.syncConfig(incomingConfig);
    }
    const st = autopilotManager.state;
    const bgGuard = billingGuard.canRunBackgroundAutopilot();
    res.json({
      running: st.running,
      lastScanAt: st.lastScanAt,
      nextScanAt: st.nextScanAt,
      intervalHours: st.activeConfig.intervalHours,
      bufferedCount: st.bufferedDrafts.length,
      signals: st.signals,
      bufferedDrafts: st.bufferedDrafts,
      campaignJobs: st.campaignJobs,
      wakeEndpointConfigured: Boolean(process.env.AUTOPILOT_CRON_SECRET),
      backgroundWriteEnabled: bgGuard.allowed,
      backgroundGuardReason: bgGuard.reason || null,
      searchGroundingEnabled: billingGuard.isSearchGroundingAllowed(),
      lastError: st.lastError,
    });
  });

  // Admin live multi-engine scan
  app.post('/api/autopilot/scan', requireAdminAuth, async (req, res) => {
    try {
      const selectedFields = Array.isArray(req.body?.selectedFields)
        ? req.body.selectedFields.filter((x: unknown): x is string => typeof x === 'string')
        : autopilotManager.state.activeConfig.selectedFields;
      const customTopics = Array.isArray(req.body?.customTopics)
        ? req.body.customTopics.filter((x: unknown): x is string => typeof x === 'string')
        : autopilotManager.state.activeConfig.customTopics;
      const excludedKeywords = Array.isArray(req.body?.excludedKeywords)
        ? req.body.excludedKeywords.filter((x: unknown): x is string => typeof x === 'string')
        : autopilotManager.state.activeConfig.excludedKeywords || [];
      const enabledSources = Array.isArray(req.body?.enabledSources)
        ? req.body.enabledSources.filter((x: unknown): x is AutopilotSourceId => typeof x === 'string')
        : autopilotManager.state.activeConfig.enabledSources;
      const strictKeywordMatch =
        typeof req.body?.strictKeywordMatch === 'boolean'
          ? req.body.strictKeywordMatch
          : Boolean(autopilotManager.state.activeConfig.strictKeywordMatch);
      const searchQuery =
        typeof req.body?.searchQuery === 'string' ? req.body.searchQuery.trim().slice(0, 140) : undefined;
      const timeWindow =
        req.body?.timeWindow === '24h' || req.body?.timeWindow === '30d' ? req.body.timeWindow : '7d';
      const existingTitles = Array.isArray(req.body?.existingTitles)
        ? req.body.existingTitles.filter((x: unknown): x is string => typeof x === 'string')
        : [];
      const excludeUrls = Array.isArray(req.body?.excludeUrls)
        ? req.body.excludeUrls.filter((x: unknown): x is string => typeof x === 'string')
        : [];
      const excludeTitles = Array.isArray(req.body?.excludeTitles)
        ? req.body.excludeTitles.filter((x: unknown): x is string => typeof x === 'string')
        : [];
      const forceRefresh = Boolean(req.body?.forceRefresh);
      const pageOffset = Math.max(0, Number(req.body?.pageOffset) || 0);

      const signals = await discoverLiveSignals({
        selectedFields,
        customTopics,
        excludedKeywords,
        enabledSources,
        strictKeywordMatch,
        searchQuery,
        timeWindow,
        existingTitles,
        excludeUrls,
        excludeTitles,
        forceRefresh,
        pageOffset,
      });
      const scannedAt = new Date().toISOString();
      autopilotManager.state.signals = signals;
      autopilotManager.state.lastScanAt = scannedAt;
      autopilotManager.state.lastError = null;
      return res.json({ signals, scannedAt });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Live signal scan failed.';
      autopilotManager.state.lastError = msg;
      return res.status(502).json({ error: msg });
    }
  });

  // Single or combined article generation
  app.post('/api/autopilot/generate', requireAdminAuth, async (req, res) => {
    try {
      const signal = req.body?.signal as AutopilotSignal | undefined;
      if (!signal || typeof signal.title !== 'string' || !signal.title.trim()) {
        return res.status(400).json({ error: 'A valid topic signal is required.' });
      }
      const additionalSignals = Array.isArray(req.body?.additionalSignals)
        ? (req.body.additionalSignals as AutopilotSignal[]).slice(0, 5)
        : [];
      const authorNotes =
        typeof req.body?.authorNotes === 'string' ? req.body.authorNotes.trim().slice(0, 4000) : undefined;
      const customPrompt =
        typeof req.body?.customPrompt === 'string'
          ? req.body.customPrompt.trim().slice(0, 6000)
          : autopilotManager.state.activeConfig.customPrompt;
      const referenceUrls = Array.isArray(req.body?.referenceUrls)
        ? req.body.referenceUrls.filter((u: unknown): u is string => typeof u === 'string').slice(0, 5)
        : [];
      const preferredArc =
        typeof req.body?.preferredArc === 'string'
          ? (req.body.preferredArc as NarrativeArcId | 'auto')
          : 'auto';
      const recentNarrativeArcs = Array.isArray(req.body?.recentNarrativeArcs)
        ? req.body.recentNarrativeArcs.filter((a: unknown): a is string => typeof a === 'string')
        : [];
      const existingTitles = Array.isArray(req.body?.existingTitles)
        ? req.body.existingTitles.filter((t: unknown): t is string => typeof t === 'string')
        : [];
      const styleSamples = Array.isArray(req.body?.styleSamples)
        ? (req.body.styleSamples as Array<{ title: string; excerpt: string }>).slice(0, 4)
        : [];

      const authorCorpus = await getAuthorCorpus(false);
      const draft = await runFourStageArticlePipeline({
        signal,
        additionalSignals,
        authorNotes,
        customPrompt,
        referenceUrls,
        preferredArc,
        recentNarrativeArcs,
        existingTitles,
        styleSamples,
        authorCorpus,
      });
      return res.json({ draft });
    } catch (err) {
      const { status, message } = extractGeminiHttpError(err);
      return res.status(status).json({ error: message });
    }
  });

  // SSE stream: single or combined writing studio
  app.post('/api/autopilot/generate-stream', requireAdminAuth, async (req, res) => {
    const signal = req.body?.signal as AutopilotSignal | undefined;
    if (!signal || typeof signal.title !== 'string' || !signal.title.trim()) {
      return res.status(400).json({ error: 'A valid topic signal is required.' });
    }
    const additionalSignals = Array.isArray(req.body?.additionalSignals)
      ? (req.body.additionalSignals as AutopilotSignal[]).slice(0, 5)
      : [];
    const authorNotes =
      typeof req.body?.authorNotes === 'string' ? req.body.authorNotes.trim().slice(0, 4000) : undefined;
    const customPrompt =
      typeof req.body?.customPrompt === 'string'
        ? req.body.customPrompt.trim().slice(0, 6000)
        : autopilotManager.state.activeConfig.customPrompt;
    const referenceUrls = Array.isArray(req.body?.referenceUrls)
      ? req.body.referenceUrls.filter((u: unknown): u is string => typeof u === 'string').slice(0, 5)
      : [];
    const preferredArc =
      typeof req.body?.preferredArc === 'string'
        ? (req.body.preferredArc as NarrativeArcId | 'auto')
        : 'auto';
    const recentNarrativeArcs = Array.isArray(req.body?.recentNarrativeArcs)
      ? req.body.recentNarrativeArcs.filter((a: unknown): a is string => typeof a === 'string')
      : [];
    const existingTitles = Array.isArray(req.body?.existingTitles)
      ? req.body.existingTitles.filter((t: unknown): t is string => typeof t === 'string')
      : [];
    const styleSamples = Array.isArray(req.body?.styleSamples)
      ? (req.body.styleSamples as Array<{ title: string; excerpt: string }>).slice(0, 4)
      : [];

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const sendEvent = (evt: AutopilotStreamEvent) => {
      if (res.writableEnded) return;
      res.write(`data: ${JSON.stringify(evt)}\n\n`);
    };

    try {
      const authorCorpus = await getAuthorCorpus(false);
      const draft = await runFourStageArticlePipeline({
        signal,
        additionalSignals,
        authorNotes,
        customPrompt,
        referenceUrls,
        preferredArc,
        recentNarrativeArcs,
        existingTitles,
        styleSamples,
        authorCorpus,
        onProgress: sendEvent,
      });
      sendEvent({
        type: 'complete',
        stage: 'complete',
        message: 'Draft complete and audited.',
        draft,
        sources: draft.sources,
      });
    } catch (err) {
      const { message } = extractGeminiHttpError(err);
      sendEvent({
        type: 'error',
        stage: 'error',
        message,
        error: message,
      });
    } finally {
      if (!res.writableEnded) res.end();
    }
  });

  // Autonomous 1-post cycle (non-streaming)
  app.post('/api/autopilot/run-batch', requireAdminAuth, async (req, res) => {
    try {
      const selectedFields = Array.isArray(req.body?.selectedFields)
        ? req.body.selectedFields.filter((x: unknown): x is string => typeof x === 'string')
        : autopilotManager.state.activeConfig.selectedFields;
      const customTopics = Array.isArray(req.body?.customTopics)
        ? req.body.customTopics.filter((x: unknown): x is string => typeof x === 'string')
        : autopilotManager.state.activeConfig.customTopics;
      const excludedKeywords = Array.isArray(req.body?.excludedKeywords)
        ? req.body.excludedKeywords.filter((x: unknown): x is string => typeof x === 'string')
        : autopilotManager.state.activeConfig.excludedKeywords || [];
      const enabledSources = Array.isArray(req.body?.enabledSources)
        ? req.body.enabledSources.filter((x: unknown): x is AutopilotSourceId => typeof x === 'string')
        : autopilotManager.state.activeConfig.enabledSources;
      const strictKeywordMatch =
        typeof req.body?.strictKeywordMatch === 'boolean'
          ? req.body.strictKeywordMatch
          : Boolean(autopilotManager.state.activeConfig.strictKeywordMatch);
      const customPrompt =
        typeof req.body?.customPrompt === 'string'
          ? req.body.customPrompt.trim().slice(0, 6000)
          : autopilotManager.state.activeConfig.customPrompt;
      const existingTitles = Array.isArray(req.body?.existingTitles)
        ? req.body.existingTitles.filter((t: unknown): t is string => typeof t === 'string')
        : [];
      const usedArcs = Array.isArray(req.body?.recentNarrativeArcs)
        ? [...req.body.recentNarrativeArcs.filter((a: unknown): a is string => typeof a === 'string')]
        : [...autopilotManager.state.activeConfig.recentNarrativeArcs];
      const styleSamples = Array.isArray(req.body?.styleSamples)
        ? (req.body.styleSamples as Array<{ title: string; excerpt: string }>).slice(0, 4)
        : [];
      const onlyBreakout = Boolean(req.body?.onlyBreakout);

      const signals = await discoverLiveSignals({
        selectedFields,
        customTopics,
        excludedKeywords,
        enabledSources,
        strictKeywordMatch,
        existingTitles,
      });
      const scannedAt = new Date().toISOString();
      autopilotManager.state.signals = signals;
      autopilotManager.state.lastScanAt = scannedAt;

      const pool = onlyBreakout ? signals.filter((s) => s.isBreakout) : signals;
      const targets = (pool.length > 0 ? pool : signals).slice(0, 1);
      const drafts: AutopilotDraft[] = [];

      if (targets[0]) {
        const authorCorpus = await getAuthorCorpus(false);
        const draft = await runFourStageArticlePipeline({
          signal: targets[0],
          customPrompt,
          recentNarrativeArcs: usedArcs,
          existingTitles,
          styleSamples,
          authorCorpus,
        });
        drafts.push(draft);
      }

      return res.json({ signalsScanned: signals.length, drafts, scannedAt });
    } catch (err) {
      const { status, message } = extractGeminiHttpError(err);
      autopilotManager.state.lastError = message;
      return res.status(status).json({ error: message });
    }
  });

  // SSE stream: autonomous scan + pick top story + write
  app.post('/api/autopilot/run-cycle-stream', requireAdminAuth, async (req, res) => {
    const selectedFields = Array.isArray(req.body?.selectedFields)
      ? req.body.selectedFields.filter((x: unknown): x is string => typeof x === 'string')
      : autopilotManager.state.activeConfig.selectedFields;
    const customTopics = Array.isArray(req.body?.customTopics)
      ? req.body.customTopics.filter((x: unknown): x is string => typeof x === 'string')
      : autopilotManager.state.activeConfig.customTopics;
    const excludedKeywords = Array.isArray(req.body?.excludedKeywords)
      ? req.body.excludedKeywords.filter((x: unknown): x is string => typeof x === 'string')
      : autopilotManager.state.activeConfig.excludedKeywords || [];
    const enabledSources = Array.isArray(req.body?.enabledSources)
      ? req.body.enabledSources.filter((x: unknown): x is AutopilotSourceId => typeof x === 'string')
      : autopilotManager.state.activeConfig.enabledSources;
    const strictKeywordMatch =
      typeof req.body?.strictKeywordMatch === 'boolean'
        ? req.body.strictKeywordMatch
        : Boolean(autopilotManager.state.activeConfig.strictKeywordMatch);
    const customPrompt =
      typeof req.body?.customPrompt === 'string'
        ? req.body.customPrompt.trim().slice(0, 6000)
        : autopilotManager.state.activeConfig.customPrompt;
    const existingTitles = Array.isArray(req.body?.existingTitles)
      ? req.body.existingTitles.filter((t: unknown): t is string => typeof t === 'string')
      : [];
    const usedArcs = Array.isArray(req.body?.recentNarrativeArcs)
      ? [...req.body.recentNarrativeArcs.filter((a: unknown): a is string => typeof a === 'string')]
      : [...autopilotManager.state.activeConfig.recentNarrativeArcs];
    const styleSamples = Array.isArray(req.body?.styleSamples)
      ? (req.body.styleSamples as Array<{ title: string; excerpt: string }>).slice(0, 4)
      : [];
    const onlyBreakout = Boolean(req.body?.onlyBreakout);

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const sendEvent = (evt: AutopilotStreamEvent) => {
      if (res.writableEnded) return;
      res.write(`data: ${JSON.stringify(evt)}\n\n`);
    };

    try {
      sendEvent({
        type: 'progress',
        stage: 'scanning_topics',
        message: 'Scanning enabled news, research & engineering engines using your active filters…',
      });

      const signals = await discoverLiveSignals({
        selectedFields,
        customTopics,
        excludedKeywords,
        enabledSources,
        strictKeywordMatch,
        existingTitles,
        forceRefresh: true,
      });
      const scannedAt = new Date().toISOString();
      autopilotManager.state.signals = signals;
      autopilotManager.state.lastScanAt = scannedAt;

      const pool = onlyBreakout ? signals.filter((s) => s.isBreakout) : signals;
      const target = (pool.length > 0 ? pool : signals)[0];
      if (!target) {
        sendEvent({
          type: 'error',
          stage: 'error',
          message: 'No fresh undrafted topic matched your filters right now.',
          error: 'No fresh topic found.',
        });
        if (!res.writableEnded) res.end();
        return;
      }

      sendEvent({
        type: 'progress',
        stage: 'selected_topic',
        message: `Found ${signals.length} fresh stories. Selected: "${target.title}" (${target.publisher || target.source})`,
        signal: target,
        signals,
        signalsScanned: signals.length,
        scannedAt,
      });

      const authorCorpus = await getAuthorCorpus(false);
      const draft = await runFourStageArticlePipeline({
        signal: target,
        customPrompt,
        recentNarrativeArcs: usedArcs,
        existingTitles,
        styleSamples,
        authorCorpus,
        onProgress: sendEvent,
      });

      autopilotManager.state.lastError = null;
      sendEvent({
        type: 'complete',
        stage: 'complete',
        message: 'Cycle complete.',
        draft,
        signals,
        signalsScanned: signals.length,
        scannedAt,
        sources: draft.sources,
      });
    } catch (err) {
      const { message } = extractGeminiHttpError(err);
      autopilotManager.state.lastError = message;
      sendEvent({
        type: 'error',
        stage: 'error',
        message,
        error: message,
      });
    } finally {
      if (!res.writableEnded) res.end();
    }
  });

  // =========================================================================
  // ENGINEERING LAB: RESEARCH DOSSIER, WEB-SEARCH CHATBOT, MINI-RAG & COLAB PROXY
  // =========================================================================
  app.post('/api/autopilot/research', requireAdminAuth, async (req, res) => {
    try {
      const businessProblem =
        typeof req.body?.businessProblem === 'string'
          ? req.body.businessProblem.trim().slice(0, 3000)
          : '';
      const signals = Array.isArray(req.body?.signals)
        ? (req.body.signals as AutopilotSignal[]).slice(0, 6)
        : [];
      const referenceUrls = Array.isArray(req.body?.referenceUrls)
        ? req.body.referenceUrls
            .filter((u: unknown): u is string => typeof u === 'string' && /^https?:\/\//i.test(u.trim()))
            .slice(0, 6)
        : [];

      if (!businessProblem && signals.length === 0 && referenceUrls.length === 0) {
        return res.status(400).json({
          error: 'Select at least one radar signal, add a reference URL, or describe a business problem to research.',
        });
      }

      const ai = createGeminiClient();
      const dossier = await synthesizeResearchDossier({
        ai,
        businessProblem,
        signals,
        referenceUrls,
      });
      return res.json({ dossier });
    } catch (err) {
      const { status, message } = extractGeminiHttpError(err);
      return res.status(status).json({ error: message });
    }
  });

  app.post('/api/autopilot/lab-chat', requireAdminAuth, async (req, res) => {
    try {
      const message = typeof req.body?.message === 'string' ? req.body.message.trim().slice(0, 4000) : '';
      if (!message) {
        return res.status(400).json({ error: 'Enter a message for the Lab Co-Pilot.' });
      }
      const mode =
        req.body?.mode === 'code' || req.body?.mode === 'coedit' ? req.body.mode : 'brainstorm';
      const rawWeb = req.body?.webSearchMode;
      const webSearchMode: LabWebSearchMode =
        rawWeb === 'docs_research' || rawWeb === 'free'
          ? 'docs_research'
          : rawWeb === 'google'
            ? 'google'
            : 'off';
      const rawModelPref = req.body?.modelPreference;
      const modelPreference: LabModelPreference =
        rawModelPref === 'lite' || rawModelPref === 'hydrogen' ? rawModelPref : 'auto';
      const history = Array.isArray(req.body?.history)
        ? (req.body.history as Array<{ role: 'user' | 'assistant'; text: string }>)
            .filter((h) => h && (h.role === 'user' || h.role === 'assistant') && typeof h.text === 'string')
            .slice(-10)
        : [];
      const labContext =
        req.body?.labContext && typeof req.body.labContext === 'object' ? req.body.labContext : {};
      const ghSession = getGitHubSessionFromRequest(req);

      const ai = createGeminiClient();
      const result = await runLabChatTurn({
        ai,
        mode,
        message,
        history,
        webSearchMode,
        modelPreference,
        labContext,
        githubToken: ghSession?.accessToken,
      });
      return res.json(result);
    } catch (err) {
      const { status, message } = extractGeminiHttpError(err);
      return res.status(status).json({ error: message });
    }
  });

  app.post('/api/autopilot/lab-rag-bridge', requireAdminAuth, async (req, res) => {
    try {
      const action = req.body?.action === 'complete' ? 'complete' : 'embed';
      const ai = createGeminiClient();
      const result = await runLabMiniRagBridge({
        ai,
        action,
        texts: Array.isArray(req.body?.texts) ? req.body.texts : undefined,
        prompt: typeof req.body?.prompt === 'string' ? req.body.prompt : undefined,
      });
      return res.json(result);
    } catch (err) {
      const { status, message } = extractGeminiHttpError(err);
      return res.status(status).json({ error: message });
    }
  });

  app.post('/api/autopilot/lab-starter-code', requireAdminAuth, async (req, res) => {
    try {
      const title = typeof req.body?.title === 'string' ? req.body.title.trim().slice(0, 200) : '';
      const businessProblem =
        typeof req.body?.businessProblem === 'string'
          ? req.body.businessProblem.trim().slice(0, 3000)
          : '';
      if (!businessProblem && !title) {
        return res.status(400).json({ error: 'Provide a problem title or statement.' });
      }
      const ai = createGeminiClient();
      const result = await generateStarterCodeWithGemini({
        ai,
        title: title || 'Custom Engineering Benchmark',
        businessProblem: businessProblem || title,
        successMetric: typeof req.body?.successMetric === 'string' ? req.body.successMetric : undefined,
        libraries: Array.isArray(req.body?.libraries) ? req.body.libraries : undefined,
        executionTier: req.body?.executionTier,
      });
      return res.json(result);
    } catch (err) {
      const { status, message } = extractGeminiHttpError(err);
      return res.status(status).json({ error: message });
    }
  });

  app.post('/api/autopilot/lab-generate-notebook', requireAdminAuth, async (req, res) => {
    try {
      const session = req.body?.session;
      if (!session || typeof session !== 'object' || (!session.businessProblem && !session.title)) {
        return res.status(400).json({ error: 'Provide the active lab session to generate a full working notebook.' });
      }
      const ai = createGeminiClient();
      const result = await generateWorkingNotebookWithHydrogen({ ai, session });
      return res.json(result);
    } catch (err) {
      const { status, message } = extractGeminiHttpError(err);
      return res.status(status).json({ error: message });
    }
  });

  app.post('/api/autopilot/lab-debug', requireAdminAuth, async (req, res) => {
    try {
      const code = typeof req.body?.code === 'string' ? req.body.code : '';
      if (!code.trim()) {
        return res.status(400).json({ error: 'Provide the failing code cell to diagnose.' });
      }
      const ai = createGeminiClient();
      const result = await diagnoseAndFixLabError({
        ai,
        problem: typeof req.body?.problem === 'string' ? req.body.problem : '',
        successMetric: typeof req.body?.successMetric === 'string' ? req.body.successMetric : '',
        code,
        language: typeof req.body?.language === 'string' ? req.body.language : 'python',
        stdout: typeof req.body?.stdout === 'string' ? req.body.stdout : undefined,
        stderr: typeof req.body?.stderr === 'string' ? req.body.stderr : undefined,
        userNote: typeof req.body?.userNote === 'string' ? req.body.userNote : undefined,
      });
      return res.json(result);
    } catch (err) {
      const { status, message } = extractGeminiHttpError(err);
      return res.status(status).json({ error: message });
    }
  });

  app.post('/api/autopilot/lab-takeaways', requireAdminAuth, async (req, res) => {
    try {
      const problem = typeof req.body?.problem === 'string' ? req.body.problem : '';
      const ai = createGeminiClient();
      const result = await synthesizeLabTakeaways({
        ai,
        problem,
        successMetric: typeof req.body?.successMetric === 'string' ? req.body.successMetric : '',
        stdout: typeof req.body?.stdout === 'string' ? req.body.stdout : undefined,
        stderr: typeof req.body?.stderr === 'string' ? req.body.stderr : undefined,
        parsedMetrics:
          req.body?.parsedMetrics && typeof req.body.parsedMetrics === 'object'
            ? req.body.parsedMetrics
            : undefined,
        existingTakeaways: Array.isArray(req.body?.existingTakeaways)
          ? req.body.existingTakeaways
          : undefined,
      });
      return res.json(result);
    } catch (err) {
      const { status, message } = extractGeminiHttpError(err);
      return res.status(status).json({ error: message });
    }
  });

  app.post('/api/autopilot/lab-write-blog', requireAdminAuth, async (req, res) => {
    try {
      const session = req.body?.session;
      if (!session || typeof session !== 'object' || !session.businessProblem) {
        return res.status(400).json({ error: 'Provide the active lab session to write the blog post.' });
      }
      const ai = createGeminiClient();
      const result = await generateFullBlogPostFromLab({ ai, session });
      return res.json(result);
    } catch (err) {
      const { status, message } = extractGeminiHttpError(err);
      return res.status(status).json({ error: message });
    }
  });

  // =========================================================================
  // OPEN-TOPIC OFFICIAL FREE-API PROBLEM RADAR & URL LIVENESS VERIFIER
  // =========================================================================
  app.post('/api/autopilot/problems/scan', requireAdminAuth, async (req, res) => {
    try {
      const rawCfg = (req.body?.config || {}) as Partial<ProblemRadarScanConfig>;
      const openTopics = Array.isArray(rawCfg.topics)
        ? rawCfg.topics
            .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
            .map((t) => t.trim().slice(0, 64))
            .slice(0, 12)
        : [];
      const stackFocus = Array.isArray(rawCfg.stackFocus)
        ? rawCfg.stackFocus
            .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
            .map((s) => s.trim().slice(0, 48))
            .slice(0, 10)
        : [];

      const scanConfig: ProblemRadarScanConfig = {
        enableStackOverflow: rawCfg.enableStackOverflow !== false,
        enableGitHubIssues: rawCfg.enableGitHubIssues !== false,
        enableHackerNews: rawCfg.enableHackerNews !== false,
        enableArxiv: rawCfg.enableArxiv !== false,
        enableGeminiSearchSupplement: rawCfg.enableGeminiSearchSupplement !== false,
        topics: openTopics,
        minScore:
          typeof rawCfg.minScore === 'number' && Number.isFinite(rawCfg.minScore)
            ? Math.max(0, Math.min(100, Math.round(rawCfg.minScore)))
            : 50,
        trackedGithubRepos:
          Array.isArray(rawCfg.trackedGithubRepos) && rawCfg.trackedGithubRepos.length > 0
            ? rawCfg.trackedGithubRepos
                .filter((r): r is string => typeof r === 'string' && /^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(r.trim()))
                .slice(0, 12)
            : DEFAULT_TRACKED_GITHUB_REPOS,
        stackOverflowTags:
          Array.isArray(rawCfg.stackOverflowTags) && rawCfg.stackOverflowTags.length > 0
            ? rawCfg.stackOverflowTags
                .filter((t): t is string => typeof t === 'string' && /^[a-z0-9.+#-]{1,32}$/i.test(t.trim()))
                .slice(0, 10)
            : DEFAULT_STACKOVERFLOW_TAGS,
        stackFocus,
      };

      const query = typeof req.body?.query === 'string' ? req.body.query.trim().slice(0, 180) : '';
      const forceRefresh = Boolean(req.body?.forceRefresh);
      const ghSession = getGitHubSessionFromRequest(req);

      const ai = createGeminiClient();
      const result = await scanAndScoreOfficialProblems({
        ai,
        config: scanConfig,
        query,
        githubToken: ghSession?.accessToken,
        forceRefresh,
      });
      return res.json(result);
    } catch (err) {
      const { status, message } = extractGeminiHttpError(err);
      return res.status(status).json({ error: message });
    }
  });

  app.get('/api/autopilot/career-profile', requireAdminAuth, async (req, res) => {
    try {
      const { doc, getDoc } = await import('firebase/firestore');
      const db = await getFirestoreDb();
      const snap = await getDoc(doc(db, 'careerProfile', 'main'));
      if (snap.exists()) {
        return res.json(snap.data());
      }
      return res.json(null);
    } catch {
      return res.json(null);
    }
  });

  app.put('/api/autopilot/career-profile', requireAdminAuth, async (req, res) => {
    try {
      const profile = req.body;
      if (!profile || typeof profile !== 'object') {
        return res.status(400).json({ error: 'Invalid profile data.' });
      }
      const { doc, setDoc } = await import('firebase/firestore');
      const db = await getFirestoreDb();
      const cleanProfile = {
        ...profile,
        id: 'main',
        updatedAt: new Date().toISOString(),
      };
      await setDoc(doc(db, 'careerProfile', 'main'), cleanProfile, { merge: true });
      return res.json({ ok: true, profile: cleanProfile });
    } catch (err) {
      return res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to save career profile.',
      });
    }
  });

  app.post('/api/autopilot/problems/career-advisor', requireAdminAuth, async (req, res) => {
    try {
      const domainFocus = Array.isArray(req.body?.domainFocus)
        ? req.body.domainFocus
            .filter((d: unknown): d is string => typeof d === 'string' && d.trim().length > 0)
            .map((d: string) => d.trim().slice(0, 80))
            .slice(0, 12)
        : [];
      const customGoal =
        typeof req.body?.customGoal === 'string' ? req.body.customGoal.trim().slice(0, 400) : '';
      const profile =
        req.body?.profile && typeof req.body.profile === 'object' ? req.body.profile : undefined;
      
      console.log(`[HTTP POST /api/autopilot/problems/career-advisor] Request from user="${(req as { authUser?: { email?: string } }).authUser?.email || 'unknown'}". Domains: [${domainFocus.join(', ')}]. Goal: "${customGoal || '(none)'}"`);
      const ai = createGeminiClient();
      const result = await generateCareerLevelUpProblems({
        ai,
        domainFocus,
        customGoal,
        profile,
      });
      console.log(`[HTTP POST /api/autopilot/problems/career-advisor] Returned ${result.problems.length} problems (modelUsed=${result.modelUsed}, groundedSources=${result.verifiedSourceCount})`);
      return res.json(result);
    } catch (err) {
      console.error('[HTTP POST /api/autopilot/problems/career-advisor] Failed with error:', err);
      const { status, message } = extractGeminiHttpError(err);
      return res.status(status).json({ error: message });
    }
  });

  app.post('/api/autopilot/verify-url', requireAdminAuth, async (req, res) => {
    const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    if (!rawUrl) {
      return res.status(400).json({ error: 'Provide a public https:// URL to verify.' });
    }
    const result = await verifyPublicHttpsUrl(rawUrl);
    return res.json(result);
  });

  // =========================================================================
  // GITHUB OAUTH POPUP LOGIN & SAFE REPRODUCIBILITY BUNDLE PUSH
  // =========================================================================
  app.get('/api/auth/github/status', requireAdminAuth, async (req, res) => {
    const status = await getGitHubAuthStatusAsync(req);
    return res.json(status);
  });

  app.get('/api/auth/github/url', requireAdminAuth, (req, res) => {
    try {
      const origin = typeof req.query.origin === 'string' ? req.query.origin.trim() : undefined;
      const result = buildGitHubAuthorizeUrl(req, origin);
      return res.json(result);
    } catch (err) {
      return res.status(400).json({
        error: err instanceof Error ? err.message : 'GitHub OAuth is not configured.',
      });
    }
  });

  app.get(['/auth/github/callback', '/auth/github/callback/'], async (req, res) => {
    await handleGitHubOAuthCallback(req, res);
  });

  app.post('/api/auth/github/disconnect', requireAdminAuth, (req, res) => {
    clearGitHubSession(req, res);
    return res.json({ ok: true });
  });

  app.get('/api/autopilot/github/repos', requireAdminAuth, async (req, res) => {
    const ghSession = await resolveGitHubSessionForRequest(req);
    if (!ghSession) {
      return res.status(401).json({
        error: 'Connect GitHub via a free GITHUB_TOKEN Personal Access Token or GitHub OAuth first.',
      });
    }
    try {
      const repos = await listUserGitHubRepos(ghSession.accessToken);
      return res.json({ repos });
    } catch (err) {
      return res.status(502).json({
        error: err instanceof Error ? err.message : 'Failed to load GitHub repositories.',
      });
    }
  });

  app.post('/api/autopilot/github/repos/create', requireAdminAuth, async (req, res) => {
    const ghSession = await resolveGitHubSessionForRequest(req);
    if (!ghSession) {
      return res.status(401).json({
        error: 'Connect GitHub via a free GITHUB_TOKEN Personal Access Token or GitHub OAuth first.',
      });
    }
    try {
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      const description = typeof req.body?.description === 'string' ? req.body.description.trim() : '';
      if (!name) {
        return res.status(400).json({ error: 'Provide a repository name.' });
      }
      const repo = await createPublicLabGitHubRepo({
        accessToken: ghSession.accessToken,
        name,
        description,
      });
      return res.status(201).json({ repo });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to create GitHub repository.';
      const status = msg.includes('already exists') || msg.includes('must be 2–80') ? 422 : 502;
      return res.status(status).json({ error: msg });
    }
  });

  app.post('/api/autopilot/github/push', requireAdminAuth, async (req, res) => {
    const ghSession = await resolveGitHubSessionForRequest(req);
    if (!ghSession) {
      return res.status(401).json({ error: 'Connect your GitHub account first.' });
    }
    try {
      const owner = typeof req.body?.owner === 'string' ? req.body.owner.trim() : '';
      const repo = typeof req.body?.repo === 'string' ? req.body.repo.trim() : '';
      const branch = typeof req.body?.branch === 'string' ? req.body.branch.trim() : 'main';
      const folderPath = typeof req.body?.folderPath === 'string' ? req.body.folderPath.trim() : '';
      const commitMessage =
        typeof req.body?.commitMessage === 'string' && req.body.commitMessage.trim()
          ? req.body.commitMessage.trim().slice(0, 120)
          : `Add reproducible lab bundle (${folderPath})`;
      const files = Array.isArray(req.body?.files)
        ? (req.body.files as ReproBundleFile[]).filter(
            (f) => f && typeof f.path === 'string' && typeof f.content === 'string',
          )
        : [];

      if (!owner || !repo || !folderPath || files.length === 0) {
        return res.status(400).json({
          error: 'Provide owner, repo, folderPath (labs/<slug>), and at least one bundle file.',
        });
      }

      const result = await pushReproBundleToGitHub({
        accessToken: ghSession.accessToken,
        owner,
        repo,
        branch,
        folderPath,
        commitMessage,
        files: files.slice(0, 12),
      });
      return res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to push reproducibility bundle to GitHub.';
      const status = msg.includes('Pre-push safety scan blocked') || msg.includes('Refusing to push to private repo') ? 422 : 502;
      return res.status(status).json({ error: msg });
    }
  });

  // Amendment 1: GitHub Actions CPU Runner (dedicated PUBLIC lab repo, workflow_dispatch, timeout 10m)
  app.post('/api/autopilot/github/actions/run', requireAdminAuth, async (req, res) => {
    const ghSession = await resolveGitHubSessionForRequest(req);
    if (!ghSession) {
      return res.status(401).json({ error: 'Connect your GitHub account first (GITHUB_TOKEN PAT or GitHub OAuth).' });
    }
    try {
      const owner = typeof req.body?.owner === 'string' ? req.body.owner.trim() : '';
      const repo = typeof req.body?.repo === 'string' ? req.body.repo.trim() : '';
      const branch = typeof req.body?.branch === 'string' ? req.body.branch.trim() : 'main';
      const folderPath = typeof req.body?.folderPath === 'string' ? req.body.folderPath.trim() : '';
      const slug = typeof req.body?.slug === 'string' ? req.body.slug.trim() : '';
      const commitMessage =
        typeof req.body?.commitMessage === 'string' && req.body.commitMessage.trim()
          ? req.body.commitMessage.trim().slice(0, 140)
          : undefined;
      const files = Array.isArray(req.body?.files)
        ? (req.body.files as ReproBundleFile[]).filter(
            (f) => f && typeof f.path === 'string' && typeof f.content === 'string',
          )
        : [];
      if (!owner || !repo || !folderPath || !slug || files.length === 0) {
        return res.status(400).json({ error: 'Provide owner, repo, folderPath, slug, and bundle files.' });
      }
      const result = await pushAndDispatchLabActions({
        accessToken: ghSession.accessToken,
        owner,
        repo,
        branch,
        folderPath,
        slug,
        commitMessage,
        files: files.slice(0, 12),
      });
      return res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to dispatch GitHub Actions CPU run.';
      const status = msg.includes('Pre-push safety scan blocked') || msg.includes('Refusing to push to private repo') ? 422 : 502;
      return res.status(status).json({ error: msg });
    }
  });

  app.get('/api/autopilot/github/actions/status', requireAdminAuth, async (req, res) => {
    const ghSession = await resolveGitHubSessionForRequest(req);
    if (!ghSession) {
      return res.status(401).json({ error: 'Connect your GitHub account first.' });
    }
    try {
      const owner = typeof req.query.owner === 'string' ? req.query.owner.trim() : '';
      const repo = typeof req.query.repo === 'string' ? req.query.repo.trim() : '';
      const branch = typeof req.query.branch === 'string' ? req.query.branch.trim() : 'main';
      const runId = typeof req.query.runId === 'string' && /^\d+$/.test(req.query.runId)
        ? Number(req.query.runId)
        : undefined;
      if (!owner || !repo) {
        return res.status(400).json({ error: 'Provide owner and repo.' });
      }
      const result = await pollLabActionsRun({
        accessToken: ghSession.accessToken,
        owner,
        repo,
        branch,
        runId,
      });
      return res.json(result);
    } catch (err) {
      return res.status(502).json({
        error: err instanceof Error ? err.message : 'Failed to poll GitHub Actions status.',
      });
    }
  });

  app.post('/api/autopilot/github/actions/pull-metrics', requireAdminAuth, async (req, res) => {
    const ghSession = await resolveGitHubSessionForRequest(req);
    if (!ghSession) {
      return res.status(401).json({ error: 'Connect your GitHub account first.' });
    }
    try {
      const owner = typeof req.body?.owner === 'string' ? req.body.owner.trim() : '';
      const repo = typeof req.body?.repo === 'string' ? req.body.repo.trim() : '';
      const branch = typeof req.body?.branch === 'string' ? req.body.branch.trim() : 'main';
      const folderPath = typeof req.body?.folderPath === 'string' ? req.body.folderPath.trim() : '';
      if (!owner || !repo || !folderPath) {
        return res.status(400).json({ error: 'Provide owner, repo, and folderPath.' });
      }
      const result = await pullLabActionsMetrics({
        accessToken: ghSession.accessToken,
        owner,
        repo,
        branch,
        folderPath,
      });
      return res.json(result);
    } catch (err) {
      return res.status(502).json({
        error: err instanceof Error ? err.message : 'Failed to pull metrics.json from GitHub.',
      });
    }
  });

  // Legacy drip campaign scheduler retired
  app.post('/api/autopilot/schedule-campaign', requireAdminAuth, (_req, res) => {
    return res.status(410).json({
      error: 'Automated drip writing campaigns have been retired. Use the Engineering Lab Workbench to run experiments and co-edit posts.',
    });
  });

  app.post('/api/autopilot/ack-buffer', requireAdminAuth, (req, res) => {
    const draftIds = Array.isArray(req.body?.draftIds)
      ? req.body.draftIds.filter((id: unknown): id is string => typeof id === 'string')
      : [];
    autopilotManager.acknowledgeBufferedDrafts(draftIds);
    return res.json({ ok: true, remaining: autopilotManager.state.bufferedDrafts.length });
  });

  // External 24/7 cron wake endpoint (protected by constant-time AUTOPILOT_CRON_SECRET)
  app.post('/api/autopilot/cron', async (req, res) => {
    const expected = (process.env.AUTOPILOT_CRON_SECRET || '').trim();
    if (!expected) {
      return res.status(503).json({
        error: 'AUTOPILOT_CRON_SECRET is not configured in environment secrets.',
      });
    }
    const provided = String(
      req.headers['x-autopilot-secret'] ||
        (req.headers.authorization || '').replace(/^Bearer\s+/i, '') ||
        '',
    ).trim();
    const a = Buffer.from(expected);
    const b = Buffer.from(provided);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return res.status(401).json({ error: 'Invalid cron secret.' });
    }
    const result = await autopilotManager.runScheduledCycle('wake');
    return res.json({ ok: true, ...result });
  });

  // =========================================================================
  // SPA SERVING WITH PER-ROUTE SSR SEO META INJECTION
  // =========================================================================
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
      },
      appType: 'custom',
    });

    app.use(vite.middlewares);

    app.use('*', async (req, res, next) => {
      try {
        const origin = resolveRequestOrigin(req);
        const rawTemplate = await fs.readFile(path.join(__dirname, 'index.html'), 'utf-8');
        const withSeo = injectRouteSeoMeta(rawTemplate, req.originalUrl, origin);
        const transformed = await vite.transformIndexHtml(req.originalUrl, withSeo);
        res
          .status(200)
          .setHeader('Content-Type', 'text/html; charset=utf-8')
          .setHeader(
            'Cache-Control',
            isPrivateNoIndexPath(req.originalUrl) ? 'private, no-store' : 'public, max-age=60',
          )
          .end(transformed);
      } catch (err) {
        vite.ssrFixStacktrace(err as Error);
        next(err);
      }
    });
  } else {
    const distDir = path.join(__dirname, 'dist');
    const prodTemplate = await fs.readFile(path.join(distDir, 'index.html'), 'utf-8');
    app.use(express.static(distDir, { index: false }));
    app.get('*', (req, res) => {
      const origin = resolveRequestOrigin(req);
      const html = injectRouteSeoMeta(prodTemplate, req.originalUrl, origin);
      res
        .status(200)
        .setHeader('Content-Type', 'text/html; charset=utf-8')
        .setHeader(
          'Cache-Control',
          isPrivateNoIndexPath(req.originalUrl) ? 'private, no-store' : 'public, max-age=300',
        )
        .send(html);
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`SchemaBrief server running on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start SignalDesk server:', err);
  process.exit(1);
});
