import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import firebaseConfig from '../firebase-applet-config.json' with { type: 'json' };
import { ADMIN_EMAIL } from '../src/config/admin.ts';
import type {
  AutopilotConfig,
  AutopilotDraft,
  AutopilotSignal,
  AutopilotSource,
  AutopilotSourceId,
  AutopilotStreamEvent,
  NarrativeArcId,
  ScheduledCampaignJob,
} from '../src/types.ts';
import {
  ALL_AUTOPILOT_SOURCES,
  auditGeneratedArticle,
  BANNED_AI_CLICHES,
  DEFAULT_AUTOPILOT_BEATS,
  DEFAULT_WRITING_PROMPT,
  NARRATIVE_ARCS,
  pickNextNarrativeArc,
} from '../src/utils/autopilotAudit.ts';
import {
  formatSeoPageTitle,
  slugifyText,
  truncateAtWordBoundary,
} from '../src/utils/seoFormatting.ts';
import { billingGuard, BillingGuardBlockedError } from './billingGuard.ts';
import { expandSearchTerms, fuseAndRankSignals } from './editorial/rankingEngine.ts';
import type { AuthorPostCorpusItem } from './editorial/styleAnalyzer.ts';
import { runEnhancedEditorialPipeline } from './editorial/writingPipeline.ts';

const FIREBASE_PROJECT_ID = firebaseConfig.projectId;
const GEMINI_MODEL = 'gemini-4-hydrogen';
const GEMINI_FALLBACK_MODEL = 'gemini-3.1-flash-lite';
const GOOGLE_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

function stableSignalId(prefix: string, seed: string): string {
  const digest = crypto.createHash('sha256').update(seed).digest('base64url').slice(0, 16);
  return `${prefix}_${digest}`;
}

let cachedCerts: { map: Record<string, string>; expiresAt: number } | null = null;

async function getFirebasePublicCerts(): Promise<Record<string, string>> {
  if (cachedCerts && Date.now() < cachedCerts.expiresAt) {
    return cachedCerts.map;
  }
  const res = await fetch(GOOGLE_CERTS_URL);
  if (!res.ok) {
    throw new Error(`Unable to fetch Google public keys (${res.status})`);
  }
  const cacheControl = res.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const ttlSec = maxAgeMatch ? Math.max(60, Number(maxAgeMatch[1])) : 3600;
  const map = (await res.json()) as Record<string, string>;
  cachedCerts = {
    map,
    expiresAt: Date.now() + ttlSec * 1000,
  };
  return map;
}

function decodeBase64UrlJson<T>(segment: string): T {
  const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  return JSON.parse(Buffer.from(padded, 'base64').toString('utf8')) as T;
}

export interface VerifiedAdminClaims {
  uid: string;
  email: string;
}

export async function verifyAdminFirebaseToken(idToken: string): Promise<VerifiedAdminClaims> {
  const parts = idToken.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed Firebase ID token.');
  }
  const [headerB64, payloadB64, sigB64] = parts;
  const header = decodeBase64UrlJson<{ alg?: string; kid?: string }>(headerB64);
  const payload = decodeBase64UrlJson<{
    aud?: string;
    iss?: string;
    sub?: string;
    exp?: number;
    iat?: number;
    email?: string;
    email_verified?: boolean;
  }>(payloadB64);

  if (header.alg !== 'RS256' || !header.kid) {
    throw new Error('Unsupported token algorithm.');
  }

  const certs = await getFirebasePublicCerts();
  const certPem = certs[header.kid];
  if (!certPem) {
    throw new Error('Token signing key not recognized.');
  }

  const normalizedSig = sigB64.replace(/-/g, '+').replace(/_/g, '/');
  const paddedSig = normalizedSig + '='.repeat((4 - (normalizedSig.length % 4)) % 4);
  const signature = Buffer.from(paddedSig, 'base64');

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${headerB64}.${payloadB64}`);
  verifier.end();
  if (!verifier.verify(certPem, signature)) {
    throw new Error('Invalid token signature.');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (payload.aud !== FIREBASE_PROJECT_ID) {
    throw new Error('Token audience mismatch.');
  }
  if (payload.iss !== `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`) {
    throw new Error('Token issuer mismatch.');
  }
  if (typeof payload.sub !== 'string' || payload.sub.length === 0 || payload.sub.length > 128) {
    throw new Error('Unauthorized');
  }
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
    throw new Error('Firebase ID token has expired.');
  }
  if (typeof payload.iat !== 'number' || payload.iat > nowSec + 300) {
    throw new Error('Invalid token issue timestamp.');
  }
  if (!payload.email_verified || !payload.email) {
    throw new Error('Verified email is required.');
  }
  const actualHash = crypto
    .createHash('sha256')
    .update(payload.email.trim().toLowerCase())
    .digest();
  const expectedHash = crypto
    .createHash('sha256')
    .update(ADMIN_EMAIL.trim().toLowerCase())
    .digest();
  if (!crypto.timingSafeEqual(actualHash, expectedHash)) {
    throw new Error('Forbidden');
  }

  return {
    uid: payload.sub,
    email: payload.email,
  };
}

export function createRequireAdminAuth(
  verifier: (idToken: string) => Promise<VerifiedAdminClaims> = verifyAdminFirebaseToken,
) {
  return async function requireAdminAuthMiddleware(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    const authHeader = req.headers.authorization || '';
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (!match) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    try {
      await verifier(match[1].trim());
      next();
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unauthorized';
      const isForbidden = message.toLowerCase().includes('forbidden');
      res.status(isForbidden ? 403 : 401).json({
        error: isForbidden ? 'Access denied.' : 'Authentication required.',
      });
    }
  };
}

export const requireAdminAuth = createRequireAdminAuth();

export function createGeminiClient(): GoogleGenAI {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY is not configured. Check your API key in Settings > Secrets.',
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function getErrText(err: unknown): string {
  if (!err) return '';
  if (err instanceof Error) return err.message || '';
  return String(err);
}

export function isGeminiQuotaOrRateError(err: unknown): boolean {
  const msg = getErrText(err).toLowerCase();
  const status = (err as { status?: number })?.status;
  return (
    status === 429 ||
    msg.includes('resource_exhausted') ||
    msg.includes('429') ||
    msg.includes('quota') ||
    msg.includes('rate limit')
  );
}

export function extractGeminiHttpError(err: unknown): { status: number; message: string } {
  if (err instanceof BillingGuardBlockedError) {
    return { status: err.status, message: err.message };
  }
  const raw = getErrText(err);
  const lower = raw.toLowerCase();
  if (lower.includes('gemini_api_key is not configured')) {
    return {
      status: 503,
      message: 'GEMINI_API_KEY is not configured. Check your API key in Settings > Secrets.',
    };
  }
  if (isGeminiQuotaOrRateError(err)) {
    return {
      status: 429,
      message:
        'Gemini API quota or rate limit reached. Wait ~60 seconds and try again, or verify your API key/plan in Settings > Secrets.',
    };
  }
  if (lower.includes('permission_denied') || lower.includes('api_key_invalid') || lower.includes('403')) {
    return {
      status: 403,
      message: 'Gemini API key was rejected or lacks permission. Check Settings > Secrets.',
    };
  }
  return {
    status: 502,
    message: raw.slice(0, 280) || 'Gemini request failed. Please retry.',
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function generateWithResilience(
  ai: GoogleGenAI,
  opts: {
    endpoint: string;
    isBackground?: boolean;
    contents: string;
    systemInstruction?: string;
    thinkingLevel?: ThinkingLevel;
    tools?: Array<Record<string, unknown>>;
    allowModelFallback?: boolean;
  },
) {
  const { allowGrounding } = billingGuard.assertGeminiAllowed({
    endpoint: opts.endpoint,
    wantsGrounding: Boolean(opts.tools && opts.tools.length > 0),
    isBackground: opts.isBackground,
  });

  const callModel = async (model: string, includeTools: boolean) => {
    const useTools = Boolean(includeTools && allowGrounding && opts.tools && opts.tools.length > 0);
    const config: Record<string, unknown> = {
      thinkingConfig: { thinkingLevel: opts.thinkingLevel ?? ThinkingLevel.LOW },
    };
    if (opts.systemInstruction) {
      config.systemInstruction = opts.systemInstruction;
    }
    if (useTools && opts.tools) {
      config.tools = opts.tools;
    }
    const res = await ai.models.generateContent({
      model,
      contents: opts.contents,
      config: config as never,
    });
    billingGuard.recordGeminiUsage({
      endpoint: opts.endpoint,
      model,
      grounded: useTools,
      usageMetadata: res.usageMetadata,
      fallbackPromptChars: opts.contents.length + (opts.systemInstruction?.length || 0),
      fallbackOutputChars: (res.text || '').length,
    });
    return res;
  };

  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await callModel(GEMINI_MODEL, true);
    } catch (err) {
      if (err instanceof BillingGuardBlockedError) throw err;
      lastErr = err;
      const msg = getErrText(err).toLowerCase();
      const transient = isGeminiQuotaOrRateError(err) || msg.includes('503') || msg.includes('unavailable');
      if (!transient) throw err;
      if (attempt === 0) {
        await sleep(1800);
      }
    }
  }

  // Fallback to secondary free-tier model quota bucket if allowed (without grounding tools first)
  if (opts.allowModelFallback !== false && isGeminiQuotaOrRateError(lastErr)) {
    try {
      return await callModel(GEMINI_FALLBACK_MODEL, false);
    } catch (fallbackErr) {
      lastErr = fallbackErr;
    }
  }

  throw lastErr;
}

// =========================================================================
// Relevance Matching & Domain Extraction
// =========================================================================
const BEAT_KEYWORDS: Record<string, string[]> = {
  'AI Engineering, RAG, and Agents': [
    'ai',
    'llm',
    'llms',
    'rag',
    'agent',
    'agents',
    'agentic',
    'openai',
    'anthropic',
    'claude',
    'gemini',
    'gpt',
    'embedding',
    'embeddings',
    'vector',
    'rerank',
    'chunking',
    'inference',
    'eval',
    'evals',
    'mcp',
    'model',
    'transformer',
    'fine-tuning',
    'vllm',
    'reasoning',
    'text-to-sql',
    'prompt',
  ],
  'Databases, SQL, and Backend Systems': [
    'sql',
    'postgres',
    'postgresql',
    'sqlite',
    'duckdb',
    'clickhouse',
    'mysql',
    'database',
    'databases',
    'db',
    'redis',
    'kafka',
    'queue',
    'distributed',
    'consensus',
    'raft',
    'mvcc',
    'wal',
    'index',
    'query',
    'storage',
    'transaction',
    'replication',
    'sharding',
    'latency',
    'throughput',
    'backend',
    'microservice',
    'grpc',
    'kubernetes',
    'docker',
    'linux',
    'kernel',
    'memory',
    'cache',
  ],
  'Broader Tech and Industry News': [
    'nvidia',
    'amd',
    'intel',
    'tsmc',
    'gpu',
    'chip',
    'chips',
    'semiconductor',
    'cloud',
    'aws',
    'gcp',
    'azure',
    'cloudflare',
    'outage',
    'security',
    'vulnerability',
    'cve',
    'acquisition',
    'antitrust',
    'regulation',
    'benchmark',
    'datacenter',
    'compute',
    'apple',
    'microsoft',
    'google',
    'meta',
  ],
  'Open Source and Developer Tools': [
    'open source',
    'open-source',
    'oss',
    'github',
    'cli',
    'compiler',
    'typescript',
    'rust',
    'python',
    'go',
    'golang',
    'zig',
    'bun',
    'deno',
    'vite',
    'eslint',
    'framework',
    'sdk',
    'ide',
    'editor',
    'debugger',
    'profiler',
    'testing',
    'ci/cd',
    'git',
    'release',
    'library',
  ],
};

function getBeatKeywords(field: string): string[] {
  if (BEAT_KEYWORDS[field]) return BEAT_KEYWORDS[field];
  const lower = field.toLowerCase();
  if (lower.includes('rag') || lower.includes('agent') || lower.includes('ai')) {
    return BEAT_KEYWORDS['AI Engineering, RAG, and Agents'];
  }
  if (lower.includes('database') || lower.includes('sql') || lower.includes('backend')) {
    return BEAT_KEYWORDS['Databases, SQL, and Backend Systems'];
  }
  if (lower.includes('open source') || lower.includes('developer')) {
    return BEAT_KEYWORDS['Open Source and Developer Tools'];
  }
  if (lower.includes('tech') || lower.includes('industry')) {
    return BEAT_KEYWORDS['Broader Tech and Industry News'];
  }
  return lower.split(/\s+/).filter((w) => w.length >= 2);
}

function tokenizeText(raw: string): Set<string> {
  return new Set(
    raw
      .toLowerCase()
      .replace(/[^a-z0-9.+-]+/g, ' ')
      .split(/\s+/)
      .filter(Boolean),
  );
}

function scoreBeatMatch(
  text: string,
  selectedFields: string[],
  customTopics: string[],
): { bestField: string | null; score: number } {
  const lower = text.toLowerCase();
  const tokens = tokenizeText(text);

  // Explicit boost if user's custom focus keyword matches
  for (const custom of customTopics) {
    const clean = custom.trim().toLowerCase();
    if (clean.length >= 2 && (tokens.has(clean) || lower.includes(clean))) {
      return {
        bestField: selectedFields[0] || custom.trim(),
        score: 5,
      };
    }
  }

  let bestField: string | null = null;
  let bestScore = 0;

  for (const field of selectedFields) {
    const kws = getBeatKeywords(field);
    let score = 0;
    for (const kw of kws) {
      if (kw.includes(' ') || kw.includes('-')) {
        if (lower.includes(kw)) score += 2;
      } else if (tokens.has(kw)) {
        score += 1;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      bestField = field;
    }
  }

  return { bestField, score: bestScore };
}

function isExcludedText(text: string, excludedKeywords: string[]): boolean {
  if (!excludedKeywords || excludedKeywords.length === 0) return false;
  const lower = text.toLowerCase();
  const tokens = tokenizeText(text);
  for (const kw of excludedKeywords) {
    const clean = kw.trim().toLowerCase();
    if (!clean) continue;
    if (clean.includes(' ') || clean.includes('-')) {
      if (lower.includes(clean)) return true;
    } else if (tokens.has(clean) || (clean.length >= 4 && lower.includes(clean))) {
      return true;
    }
  }
  return false;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesKeywordTerm(lower: string, tokens: Set<string>, rawTerm: string): boolean {
  const clean = rawTerm.trim().toLowerCase();
  if (clean.length < 2) return false;
  if (clean.includes(' ') || clean.includes('-')) {
    return new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(clean)}(?:$|[^a-z0-9])`, 'i').test(lower);
  }
  if (clean.length <= 4) {
    if (tokens.has(clean)) return true;
    return new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(clean)}(?:$|[^a-z0-9])`, 'i').test(lower);
  }
  return tokens.has(clean) || lower.includes(clean);
}

function matchesSearchQuery(text: string, searchQuery: string): boolean {
  const clean = searchQuery.trim().toLowerCase();
  if (clean.length < 2) return true;
  const lower = text.toLowerCase();
  const tokens = tokenizeText(text);
  if (matchesKeywordTerm(lower, tokens, clean)) return true;
  const terms = clean
    .replace(/[^a-z0-9.+-]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2);
  if (terms.length === 0) return true;
  const hits = terms.filter((t) => matchesKeywordTerm(lower, tokens, t)).length;
  return hits >= Math.ceil(terms.length * 0.6);
}

function passesTopicFilters(params: {
  text: string;
  selectedFields: string[];
  customTopics: string[];
  excludedKeywords: string[];
  strictKeywordMatch: boolean;
  searchQuery?: string;
}): boolean {
  if (isExcludedText(params.text, params.excludedKeywords)) return false;

  // When the user explicitly searches a query, require the result to match that query
  if (params.searchQuery && params.searchQuery.trim().length >= 2) {
    return matchesSearchQuery(params.text, params.searchQuery);
  }

  const lower = params.text.toLowerCase();
  const tokens = tokenizeText(params.text);
  const hasCustomHit = params.customTopics.some((c) => matchesKeywordTerm(lower, tokens, c));

  // If user deselected all beats and relies on focus keywords, match strictly on focus keywords
  if (params.selectedFields.length === 0) {
    return params.customTopics.length > 0 ? hasCustomHit : true;
  }

  // Strict keyword mode with focus keywords requires a focus keyword hit
  if (params.strictKeywordMatch && params.customTopics.length > 0) {
    return hasCustomHit;
  }

  if (hasCustomHit) return true;
  const matched = scoreBeatMatch(params.text, params.selectedFields, params.customTopics);
  return matched.score >= 1;
}

function extractHostname(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./i, '');
  } catch {
    return '';
  }
}

function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .trim();
}

function isDuplicateTopic(candidateTitle: string, existingTitles: string[]): boolean {
  const norm = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 3);
  const candWords = new Set(norm(candidateTitle));
  if (candWords.size < 3) return false;
  for (const existing of existingTitles) {
    const exWords = norm(existing);
    if (exWords.length === 0) continue;
    let overlap = 0;
    for (const w of exWords) {
      if (candWords.has(w)) overlap += 1;
    }
    const ratio = overlap / Math.min(candWords.size, exWords.length);
    if (ratio >= 0.6) return true;
  }
  return false;
}

// =========================================================================
// Source 1: Gemini Live Google Search Grounding (Per-Beat Web Search)
// =========================================================================
async function fetchGeminiGroundedWebSignals(
  selectedFields: string[],
  customTopics: string[],
): Promise<AutopilotSignal[]> {
  // Zero-Bill Guard: Google Search Grounding costs $35/1,000 requests on paid billing accounts.
  // Skip completely unless explicitly opted in via Admin -> Billing.
  if (!billingGuard.isSearchGroundingAllowed()) {
    return [];
  }
  if (!(process.env.GEMINI_API_KEY || '').trim()) {
    return [];
  }
  const ai = createGeminiClient();
  const today = new Date().toISOString().slice(0, 10);
  const queriesToRun = selectedFields.slice(0, 1).map((beat, idx) => ({
    beat,
    extra: idx === 0 && customTopics.length > 0 ? ` (also check: ${customTopics.slice(0, 4).join(', ')})` : '',
  }));

  const collected: AutopilotSignal[] = [];

  await Promise.all(
    queriesToRun.map(async ({ beat, extra }) => {
      try {
        const gate = billingGuard.assertGeminiAllowed({
          endpoint: 'autopilot:web-search-signals',
          wantsGrounding: true,
        });
        if (!gate.allowGrounding) return;

        const promptText = `Today is ${today}. Use Google Search to find 4 concrete, genuinely new or widely discussed software engineering developments from the past 7 days specifically in: "${beat}"${extra}.
Use diverse independent engineering blogs, docs, benchmarks, and tech news websites (NOT just a single aggregator).

Return ONLY valid JSON (no markdown fences) as an array:
[
  {
    "title": "concise factual headline",
    "publisher": "website or publication name e.g. Cloudflare Blog, Ars Technica, Anthropic",
    "whyNow": "1 concrete sentence on what launched, broke, or changed this week",
    "povHint": "1 sentence on the real engineering trade-off or skepticism practitioners are discussing",
    "isBreakout": true or false,
    "url": "https://..."
  }
]`;

        const response = await ai.models.generateContent({
          model: GEMINI_MODEL,
          contents: promptText,
          config: {
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            tools: [{ googleSearch: {} }],
          },
        });

        billingGuard.recordGeminiUsage({
          endpoint: 'autopilot:web-search-signals',
          model: GEMINI_MODEL,
          grounded: true,
          usageMetadata: response.usageMetadata,
          fallbackPromptChars: promptText.length,
          fallbackOutputChars: (response.text || '').length,
        });

        const groundingChunks =
          response.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
        const groundedUrls = groundingChunks
          .map((c) => {
            const web = (c as { web?: { uri?: string; title?: string } }).web;
            if (!web?.uri || !/^https?:\/\//i.test(web.uri)) return null;
            return { title: web.title || extractHostname(web.uri), url: web.uri };
          })
          .filter((x): x is { title: string; url: string } => Boolean(x));

        const rawText = (response.text || '').trim();
        const jsonStart = rawText.indexOf('[');
        const jsonEnd = rawText.lastIndexOf(']');
        if (jsonStart !== -1 && jsonEnd > jsonStart) {
          const parsed = JSON.parse(rawText.slice(jsonStart, jsonEnd + 1)) as Array<{
            title?: string;
            publisher?: string;
            whyNow?: string;
            povHint?: string;
            isBreakout?: boolean;
            url?: string;
          }>;
          parsed
            .filter((item) => item && typeof item.title === 'string' && item.title.trim().length > 10)
            .slice(0, 4)
            .forEach((item, idx) => {
              const chosenUrl =
                item.url && /^https?:\/\//i.test(item.url)
                  ? item.url
                  : groundedUrls[idx]?.url || groundedUrls[0]?.url || '';
              if (!chosenUrl) return;
              const publisher =
                (item.publisher || '').trim() || extractHostname(chosenUrl) || 'Google Search';
              collected.push({
                id: `gsearch_${beat.slice(0, 8).replace(/[^a-z0-9]/gi, '')}_${Date.now().toString(36)}_${idx}`,
                title: item.title!.trim(),
                url: chosenUrl,
                source: 'web-search',
                publisher,
                field: beat,
                isBreakout: Boolean(item.isBreakout),
                whyNow: (item.whyNow || 'Surfaced via live Google Search this week.').trim(),
                povHint: (
                  item.povHint ||
                  'Compare vendor claims against independent engineering benchmarks and production trade-offs.'
                ).trim(),
                publishedAt: new Date().toISOString(),
              });
            });
        } else if (groundedUrls.length > 0) {
          groundedUrls.slice(0, 2).forEach((g, idx) => {
            collected.push({
              id: `gchunk_${Date.now().toString(36)}_${idx}`,
              title: g.title,
              url: g.url,
              source: 'web-search',
              publisher: extractHostname(g.url) || 'Google Search',
              field: beat,
              isBreakout: false,
              whyNow: `Discovered on ${extractHostname(g.url) || 'live web'} via Google Search.`,
              povHint: 'Synthesize cross-site technical perspectives and architecture constraints.',
              publishedAt: new Date().toISOString(),
            });
          });
        }
      } catch {
        // Other search engines continue seamlessly
      }
    }),
  );

  return collected;
}

// =========================================================================
// Source 2: Google News Search Engine (Multi-Publisher Tech Index)
// =========================================================================
function buildTopicQueries(
  selectedFields: string[],
  customTopics: string[],
  searchQuery?: string,
): Array<{ query: string; field: string }> {
  const configs: Array<{ query: string; field: string }> = [];
  const cleanSearch = (searchQuery || '').trim();

  if (cleanSearch.length >= 2) {
    configs.push({
      query: cleanSearch,
      field: selectedFields[0] || cleanSearch,
    });
    return configs;
  }

  if (customTopics.length > 0) {
    configs.push({
      query: customTopics
        .slice(0, 5)
        .map((t) => (t.includes(' ') ? `"${t}"` : t))
        .join(' OR '),
      field: selectedFields[0] || customTopics[0],
    });
  }

  for (const field of selectedFields) {
    const lower = field.toLowerCase();
    if (lower.includes('rag') || lower.includes('agent') || lower.includes('ai')) {
      configs.push({
        query: '("AI agents" OR "RAG" OR "LLM" OR OpenAI OR Anthropic OR Gemini) engineering',
        field,
      });
    } else if (lower.includes('database') || lower.includes('sql') || lower.includes('backend')) {
      configs.push({
        query: '(PostgreSQL OR SQL OR DuckDB OR ClickHouse OR "distributed database" OR backend)',
        field,
      });
    } else if (lower.includes('open source') || lower.includes('developer')) {
      configs.push({
        query: '("open source" OR TypeScript OR Rust OR GitHub OR "developer tools")',
        field,
      });
    } else if (lower.includes('tech') || lower.includes('industry')) {
      configs.push({
        query: '(Nvidia OR Cloudflare OR AWS OR semiconductors OR cybersecurity OR "AI infrastructure")',
        field,
      });
    } else {
      configs.push({ query: `${field} engineering`, field });
    }
  }

  return configs;
}

async function fetchGoogleNewsSearchSignals(
  selectedFields: string[],
  customTopics: string[],
  options?: { searchQuery?: string; timeWindow?: '24h' | '7d' | '30d' },
): Promise<AutopilotSignal[]> {
  const whenSuffix =
    options?.timeWindow === '24h'
      ? 'when:1d'
      : options?.timeWindow === '30d'
        ? 'when:30d'
        : 'when:7d';
  const searchConfigs = buildTopicQueries(selectedFields, customTopics, options?.searchQuery);

  const collected: AutopilotSignal[] = [];
  const seenTitles = new Set<string>();

  await Promise.all(
    searchConfigs.slice(0, 5).map(async ({ query, field }) => {
      try {
        const newsQuery =
          query.trim().length <= 4 && !query.includes(' ')
            ? `("${query.trim()}" AND (AI OR LLM OR software OR engineering OR tech))`
            : query;
        const rssUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(
          `${newsQuery} ${whenSuffix}`,
        )}&hl=en-US&gl=US&ceid=US:en`;
        const res = await fetch(rssUrl, {
          headers: { 'User-Agent': 'pushkaraj-writes-research/1.0' },
          signal: AbortSignal.timeout(7000),
        });
        if (!res.ok) return;
        const xml = await res.text();
        const itemMatches = xml.match(/<item>[\s\S]*?<\/item>/g) || [];
        let countForBeat = 0;

        for (const itemXml of itemMatches) {
          if (countForBeat >= 12) break;
          const rawTitle = decodeHtmlEntities(
            (itemXml.match(/<title>([\s\S]*?)<\/title>/i)?.[1] || '').trim(),
          );
          const rawLink = decodeHtmlEntities(
            (itemXml.match(/<link>([\s\S]*?)<\/link>/i)?.[1] || '').trim(),
          );
          const pubDate = decodeHtmlEntities(
            (itemXml.match(/<pubDate>([\s\S]*?)<\/pubDate>/i)?.[1] || '').trim(),
          );
          const sourceMatch = itemXml.match(/<source(?:\s+url="([^"]*)")?>([\s\S]*?)<\/source>/i);
          const publisher = decodeHtmlEntities((sourceMatch?.[2] || '').trim()) || 'Google News';

          const cleanTitle = rawTitle.replace(/\s+-\s+[^-]+$/, '').trim();
          if (!cleanTitle || cleanTitle.length < 12 || !/^https?:\/\//i.test(rawLink)) continue;

          const dedupeKey = cleanTitle.toLowerCase();
          if (seenTitles.has(dedupeKey)) continue;
          seenTitles.add(dedupeKey);

          const matched = scoreBeatMatch(cleanTitle, selectedFields, customTopics);
          const resolvedField = matched.score > 0 && matched.bestField ? matched.bestField : field;

          const parsedDate = pubDate ? new Date(pubDate) : new Date();
          const publishedIso = Number.isNaN(parsedDate.getTime())
            ? new Date().toISOString()
            : parsedDate.toISOString();
          const ageHours = (Date.now() - new Date(publishedIso).getTime()) / 3600_000;

          collected.push({
            id: stableSignalId('gnews', `${rawLink}|${cleanTitle}`),
            title: cleanTitle,
            url: rawLink,
            source: 'google-news',
            publisher,
            field: resolvedField,
            isBreakout: ageHours <= 24,
            whyNow: `Reported by ${publisher}${ageHours <= 24 ? ' in the last 24h' : ageHours <= 72 ? ' in the last 3 days' : ' recently'} via Google News.`,
            povHint:
              'Cross-check the news claim against primary engineering docs, benchmarks, and practitioner criticism.',
            publishedAt: publishedIso,
          });
          countForBeat += 1;
        }
      } catch {
        // Non-fatal Google News timeout
      }
    }),
  );

  return collected;
}

// =========================================================================
// Source 2b: Bing News RSS Search Engine (Free Independent Multi-Publisher Index)
// =========================================================================
function unwrapBingNewsUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.hostname.includes('bing.com')) {
      const target = parsed.searchParams.get('url');
      if (target && /^https?:\/\//i.test(target)) return target;
    }
  } catch {
    // Keep original URL
  }
  return rawUrl;
}

async function fetchBingNewsSearchSignals(
  selectedFields: string[],
  customTopics: string[],
  options?: { searchQuery?: string; timeWindow?: '24h' | '7d' | '30d' },
): Promise<AutopilotSignal[]> {
  const searchConfigs = buildTopicQueries(selectedFields, customTopics, options?.searchQuery);
  const collected: AutopilotSignal[] = [];
  const seenTitles = new Set<string>();
  const maxAgeHours =
    options?.timeWindow === '24h' ? 36 : options?.timeWindow === '30d' ? 31 * 24 : 8 * 24;

  await Promise.all(
    searchConfigs.slice(0, 4).map(async ({ query, field }) => {
      try {
        const newsQuery =
          query.trim().length <= 4 && !query.includes(' ')
            ? `("${query.trim()}" AND (AI OR LLM OR software OR engineering OR tech))`
            : query;
        const rssUrl = `https://www.bing.com/news/search?q=${encodeURIComponent(
          newsQuery,
        )}&format=rss&mkt=en-US`;
        const res = await fetch(rssUrl, {
          headers: { 'User-Agent': 'Mozilla/5.0 (compatible; EditorialResearch/1.0)' },
          signal: AbortSignal.timeout(7000),
        });
        if (!res.ok) return;
        const xml = await res.text();
        const itemMatches = xml.match(/<item>[\s\S]*?<\/item>/g) || [];
        let count = 0;

        for (const itemXml of itemMatches) {
          if (count >= 10) break;
          const cleanTitle = decodeHtmlEntities(
            (itemXml.match(/<title>([\s\S]*?)<\/title>/i)?.[1] || '').trim(),
          );
          const rawLink = decodeHtmlEntities(
            (itemXml.match(/<link>([\s\S]*?)<\/link>/i)?.[1] || '').trim(),
          );
          const pubDate = decodeHtmlEntities(
            (itemXml.match(/<pubDate>([\s\S]*?)<\/pubDate>/i)?.[1] || '').trim(),
          );
          const descRaw = decodeHtmlEntities(
            (itemXml.match(/<description>([\s\S]*?)<\/description>/i)?.[1] || '')
              .replace(/<[^>]+>/g, ' ')
              .replace(/\s+/g, ' ')
              .trim(),
          );
          const sourceTag = decodeHtmlEntities(
            (
              itemXml.match(/<(?:news:Source|source)[^>]*>([\s\S]*?)<\/(?:news:Source|source)>/i)?.[1] ||
              ''
            ).trim(),
          );

          const url = unwrapBingNewsUrl(rawLink);
          if (!cleanTitle || cleanTitle.length < 12 || !/^https?:\/\//i.test(url)) continue;

          const dedupeKey = cleanTitle.toLowerCase();
          if (seenTitles.has(dedupeKey)) continue;
          seenTitles.add(dedupeKey);

          const parsedDate = pubDate ? new Date(pubDate) : new Date();
          const publishedIso = Number.isNaN(parsedDate.getTime())
            ? new Date().toISOString()
            : parsedDate.toISOString();
          const ageHours = (Date.now() - new Date(publishedIso).getTime()) / 3600_000;
          if (Number.isFinite(ageHours) && ageHours > maxAgeHours) continue;

          const publisher = sourceTag || extractHostname(url) || 'Bing News';
          const matched = scoreBeatMatch(`${cleanTitle} ${descRaw}`, selectedFields, customTopics);
          const resolvedField = matched.score > 0 && matched.bestField ? matched.bestField : field;

          collected.push({
            id: stableSignalId('bnews', `${url}|${cleanTitle}`),
            title: cleanTitle,
            url,
            source: 'bing-news',
            publisher,
            field: resolvedField,
            isBreakout: ageHours <= 24,
            whyNow:
              descRaw.length > 35
                ? descRaw.slice(0, 165)
                : `Covered by ${publisher} via Bing News.`,
            povHint: 'Compare mainstream news reporting with primary technical releases and benchmarks.',
            publishedAt: publishedIso,
          });
          count += 1;
        }
      } catch {
        // Non-fatal Bing News timeout
      }
    }),
  );

  return collected;
}

// =========================================================================
// Source 3: Hacker News Algolia (Full Search Query, Timeframe & Beat Support)
// =========================================================================
async function fetchHackerNewsSignals(
  selectedFields: string[],
  customTopics: string[],
  pageOffset = 0,
  options?: { searchQuery?: string; timeWindow?: '24h' | '7d' | '30d' },
): Promise<AutopilotSignal[]> {
  const windowHours =
    options?.timeWindow === '24h' ? 36 : options?.timeWindow === '30d' ? 30 * 24 : 7 * 24;
  const sinceSec = Math.floor(Date.now() / 1000) - windowHours * 3600;
  const cleanSearch = (options?.searchQuery || '').trim();

  const queries = cleanSearch
    ? [cleanSearch]
    : Array.from(
        new Set([
          ...customTopics.slice(0, 4),
          ...selectedFields.flatMap((f) => getBeatKeywords(f).slice(0, 2)),
        ]),
      ).slice(0, 5);

  const minPoints = cleanSearch || customTopics.length > 0 ? 8 : 35;
  const collected: AutopilotSignal[] = [];
  const seenIds = new Set<string>();
  const hnPage = pageOffset % 3;

  await Promise.all(
    queries.map(async (q) => {
      try {
        const url = `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(
          q,
        )}&tags=story&numericFilters=created_at_i>${sinceSec},points>${minPoints}&hitsPerPage=14&page=${hnPage}`;
        const res = await fetch(url, { signal: AbortSignal.timeout(7000) });
        if (!res.ok) return;
        const json = (await res.json()) as {
          hits?: Array<{
            objectID?: string;
            title?: string;
            url?: string;
            points?: number;
            num_comments?: number;
            created_at?: string;
          }>;
        };
        for (const hit of json.hits || []) {
          const id = `hn_${hit.objectID || ''}`;
          if (!hit.objectID || !hit.title || seenIds.has(id)) continue;

          const text = `${hit.title} ${hit.url || ''}`;
          const match = scoreBeatMatch(text, selectedFields, customTopics);
          if (!cleanSearch && match.score < 1) continue;

          seenIds.add(id);
          const points = Number(hit.points || 0);
          const commentsCount = Number(hit.num_comments || 0);
          const isBreakout = points >= 160 || commentsCount >= 80;
          const domain = hit.url ? extractHostname(hit.url) : 'news.ycombinator.com';

          collected.push({
            id,
            title: hit.title.trim(),
            url: hit.url || `https://news.ycombinator.com/item?id=${hit.objectID}`,
            discussionUrl: `https://news.ycombinator.com/item?id=${hit.objectID}`,
            source: 'hacker-news',
            publisher: domain ? `${domain} (HN)` : 'Hacker News',
            field: match.bestField || cleanSearch || customTopics[0] || DEFAULT_AUTOPILOT_BEATS[0],
            points,
            commentsCount,
            isBreakout,
            whyNow: `${points} points and ${commentsCount} engineer comments on Hacker News.`,
            povHint:
              commentsCount >= 40
                ? 'Active technical debate in comments—strong source of contrarian trade-offs.'
                : 'Rising practitioner discussion on an emerging implementation detail.',
            publishedAt: hit.created_at || new Date().toISOString(),
          });
        }
      } catch {
        // Non-fatal HN timeout
      }
    }),
  );

  return collected;
}

// =========================================================================
// Source 4: GitHub Rising Repositories (Search + Focus Keywords + Beats)
// =========================================================================
async function fetchGitHubRisingSignals(
  selectedFields: string[],
  customTopics: string[],
  pageOffset = 0,
  options?: { searchQuery?: string; timeWindow?: '24h' | '7d' | '30d' },
): Promise<AutopilotSignal[]> {
  const daysBack = options?.timeWindow === '24h' ? 7 : options?.timeWindow === '7d' ? 21 : 45;
  const pushedAfter = new Date(Date.now() - daysBack * 24 * 3600 * 1000).toISOString().slice(0, 10);
  const cleanSearch = (options?.searchQuery || '').trim();
  const queries: Array<{ q: string; field: string }> = [];

  if (cleanSearch) {
    queries.push({
      q: `${cleanSearch} stars:>15 pushed:>${pushedAfter}`,
      field: selectedFields[0] || cleanSearch,
    });
  } else {
    for (const kw of customTopics.slice(0, 2)) {
      queries.push({
        q: `${kw} stars:>20 pushed:>${pushedAfter}`,
        field: selectedFields[0] || kw,
      });
    }
    for (const field of selectedFields) {
      const lower = field.toLowerCase();
      if (lower.includes('rag') || lower.includes('ai') || lower.includes('agent')) {
        queries.push({ q: `(llm OR rag OR agents) stars:>50 pushed:>${pushedAfter}`, field });
      } else if (lower.includes('database') || lower.includes('sql') || lower.includes('backend')) {
        queries.push({
          q: `(postgresql OR duckdb OR sql OR database) stars:>50 pushed:>${pushedAfter}`,
          field,
        });
      } else if (lower.includes('open source') || lower.includes('developer')) {
        queries.push({
          q: `(cli OR "developer-tools" OR typescript OR rust) stars:>80 created:>${pushedAfter}`,
          field,
        });
      }
    }
  }

  const collected: AutopilotSignal[] = [];
  const seen = new Set<string>();
  const ghPage = (pageOffset % 2) + 1;

  await Promise.all(
    queries.slice(0, 3).map(async ({ q, field }) => {
      try {
        const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(
          q,
        )}&sort=stars&order=desc&per_page=8&page=${ghPage}`;
        const res = await fetch(url, {
          headers: {
            Accept: 'application/vnd.github+json',
            'User-Agent': 'pushkaraj-writes-autopilot',
          },
          signal: AbortSignal.timeout(7000),
        });
        if (!res.ok) return;
        const json = (await res.json()) as {
          items?: Array<{
            id?: number;
            full_name?: string;
            html_url?: string;
            description?: string;
            stargazers_count?: number;
            pushed_at?: string;
          }>;
        };
        for (const repo of json.items || []) {
          if (!repo.full_name || !repo.html_url || seen.has(repo.full_name)) continue;
          seen.add(repo.full_name);
          const stars = Number(repo.stargazers_count || 0);
          collected.push({
            id: `gh_${repo.id}`,
            title: `${repo.full_name}: ${(repo.description || 'Fast-rising open-source repository').slice(0, 110)}`,
            url: repo.html_url,
            source: 'github',
            publisher: 'GitHub',
            field,
            stars,
            isBreakout: stars >= 2000,
            whyNow: `${stars.toLocaleString()} GitHub stars with active commits recently.`,
            povHint: 'Evaluate architecture choices, real limits, and alternatives before adopting.',
            publishedAt: repo.pushed_at || new Date().toISOString(),
          });
        }
      } catch {
        // Non-fatal GitHub rate limit
      }
    }),
  );

  return collected;
}

// =========================================================================
// Source 5: arXiv Live Research Papers API (CS.AI, CS.CL, CS.LG, CS.DB, CS.SE)
// =========================================================================
async function fetchArxivPaperSignals(
  selectedFields: string[],
  customTopics: string[],
  pageOffset = 0,
  options?: { searchQuery?: string },
): Promise<AutopilotSignal[]> {
  const cleanSearch = (options?.searchQuery || '').trim();
  const terms = cleanSearch
    ? [cleanSearch]
    : customTopics.length > 0
      ? customTopics.slice(0, 3)
      : selectedFields.some((f) => f.toLowerCase().includes('database'))
        ? ['database', 'retrieval', 'agents']
        : ['retrieval augmented', 'agents', 'inference'];

  const keywordExpr = terms
    .map((t) => `all:"${t.replace(/"/g, '').trim()}"`)
    .filter((s) => s.length > 6)
    .join(' OR ');

  const catExpr = 'cat:cs.AI OR cat:cs.CL OR cat:cs.LG OR cat:cs.DB OR cat:cs.SE';
  const searchExpr = keywordExpr ? `(${keywordExpr}) AND (${catExpr})` : `(${catExpr})`;
  const start = (pageOffset % 3) * 8;

  try {
    const url = `https://export.arxiv.org/api/query?search_query=${encodeURIComponent(
      searchExpr,
    )}&sortBy=submittedDate&sortOrder=descending&start=${start}&max_results=10`;
    const res = await fetch(url, {
      headers: { 'User-Agent': 'pushkaraj-writes-research/1.0' },
      signal: AbortSignal.timeout(7000),
    });
    if (!res.ok) return [];
    const xml = await res.text();
    const entries = xml.match(/<entry>[\s\S]*?<\/entry>/g) || [];
    const collected: AutopilotSignal[] = [];

    for (const entryXml of entries) {
      const rawId = decodeHtmlEntities((entryXml.match(/<id>([\s\S]*?)<\/id>/i)?.[1] || '').trim());
      const title = decodeHtmlEntities(
        (entryXml.match(/<title>([\s\S]*?)<\/title>/i)?.[1] || '').replace(/\s+/g, ' ').trim(),
      );
      const summary = decodeHtmlEntities(
        (entryXml.match(/<summary>([\s\S]*?)<\/summary>/i)?.[1] || '').replace(/\s+/g, ' ').trim(),
      );
      const published = decodeHtmlEntities(
        (entryXml.match(/<published>([\s\S]*?)<\/published>/i)?.[1] || '').trim(),
      );
      if (!title || !/^https?:\/\//i.test(rawId)) continue;

      const absUrl = rawId.replace(/^http:\/\//i, 'https://');
      const matched = scoreBeatMatch(`${title} ${summary}`, selectedFields, customTopics);
      const publishedIso = published && !Number.isNaN(new Date(published).getTime())
        ? new Date(published).toISOString()
        : new Date().toISOString();
      const ageHours = (Date.now() - new Date(publishedIso).getTime()) / 3600_000;

      collected.push({
        id: stableSignalId('arxiv', absUrl),
        title,
        url: absUrl,
        source: 'arxiv',
        publisher: 'arXiv',
        field: matched.bestField || cleanSearch || customTopics[0] || DEFAULT_AUTOPILOT_BEATS[0],
        isBreakout: ageHours <= 48,
        whyNow: summary ? summary.slice(0, 165) : 'New computer science preprint published on arXiv.',
        povHint: 'Separate reproducible mechanism and production cost from clean benchmark gains.',
        publishedAt: publishedIso,
      });
    }
    return collected;
  } catch {
    return [];
  }
}

// =========================================================================
// Source 6: Curated Tech & Engineering Press RSS (Ars, TechCrunch, Verge, Cloudflare, GitHub, InfoQ, OpenAI, Simon Willison)
// =========================================================================
const TECH_PRESS_FEEDS: ReadonlyArray<{ name: string; url: string }> = [
  { name: 'Ars Technica', url: 'https://feeds.arstechnica.com/arstechnica/technology-lab' },
  { name: 'TechCrunch AI', url: 'https://techcrunch.com/category/artificial-intelligence/feed/' },
  { name: 'The Verge', url: 'https://www.theverge.com/rss/tech/index.xml' },
  { name: 'Cloudflare Blog', url: 'https://blog.cloudflare.com/rss/' },
  { name: 'GitHub Blog', url: 'https://github.blog/feed/' },
  { name: 'InfoQ', url: 'https://feed.infoq.com/' },
  { name: 'OpenAI News', url: 'https://openai.com/news/rss.xml' },
  { name: 'Simon Willison', url: 'https://simonwillison.net/atom/everything/' },
];

async function fetchTechPressRssSignals(
  selectedFields: string[],
  customTopics: string[],
  options?: { searchQuery?: string; timeWindow?: '24h' | '7d' | '30d' },
): Promise<AutopilotSignal[]> {
  const maxAgeHours =
    options?.timeWindow === '24h' ? 36 : options?.timeWindow === '30d' ? 31 * 24 : 9 * 24;
  const collected: AutopilotSignal[] = [];

  await Promise.allSettled(
    TECH_PRESS_FEEDS.map(async (feed) => {
      try {
        const res = await fetch(feed.url, {
          headers: { 'User-Agent': 'Mozilla/5.0 (compatible; EditorialResearch/1.0)' },
          signal: AbortSignal.timeout(5500),
        });
        if (!res.ok) return;
        const xml = await res.text();
        const rssItems = xml.match(/<item\b[\s\S]*?<\/item>/gi) || [];
        const atomEntries = rssItems.length === 0 ? xml.match(/<entry\b[\s\S]*?<\/entry>/gi) || [] : [];
        const blocks = (rssItems.length > 0 ? rssItems : atomEntries).slice(0, 12);

        for (const block of blocks) {
          const title = decodeHtmlEntities(
            (block.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '')
              .replace(/<[^>]+>/g, ' ')
              .replace(/\s+/g, ' ')
              .trim(),
          );
          let link = decodeHtmlEntities(
            (block.match(/<link[^>]*>([\s\S]*?)<\/link>/i)?.[1] || '').trim(),
          );
          if (!link) {
            link = decodeHtmlEntities(
              (block.match(/<link[^>]+href="([^"]+)"/i)?.[1] || '').trim(),
            );
          }
          const rawDate = decodeHtmlEntities(
            (
              block.match(/<(?:pubDate|published|updated)>([\s\S]*?)<\/(?:pubDate|published|updated)>/i)?.[1] ||
              ''
            ).trim(),
          );
          const rawDesc = decodeHtmlEntities(
            (block.match(/<(?:description|summary)>([\s\S]*?)<\/(?:description|summary)>/i)?.[1] || '')
              .replace(/<[^>]+>/g, ' ')
              .replace(/\s+/g, ' ')
              .trim(),
          );

          if (!title || title.length < 12 || !/^https?:\/\//i.test(link)) continue;
          const parsedDate = rawDate ? new Date(rawDate) : new Date();
          const publishedIso = Number.isNaN(parsedDate.getTime())
            ? new Date().toISOString()
            : parsedDate.toISOString();
          const ageHours = (Date.now() - new Date(publishedIso).getTime()) / 3600_000;
          if (Number.isFinite(ageHours) && ageHours > maxAgeHours) continue;

          const match = scoreBeatMatch(`${title} ${rawDesc}`, selectedFields, customTopics);
          collected.push({
            id: stableSignalId('press', `${link}|${title}`),
            title,
            url: link,
            source: 'tech-press',
            publisher: feed.name,
            field:
              match.bestField ||
              options?.searchQuery?.trim() ||
              customTopics[0] ||
              selectedFields[0] ||
              DEFAULT_AUTOPILOT_BEATS[2],
            isBreakout: ageHours <= 24,
            whyNow:
              rawDesc.length > 30
                ? rawDesc.slice(0, 165)
                : `Published on ${feed.name}.`,
            povHint: 'Analyze real architectural and ecosystem implications beyond the launch post.',
            publishedAt: publishedIso,
          });
        }
      } catch {
        // Non-fatal single feed timeout
      }
    }),
  );

  return collected;
}

// =========================================================================
// Source 7: Dev.to, Lobste.rs & Hugging Face Daily Papers
// =========================================================================
async function fetchDevToAndLobstersAndHfSignals(
  selectedFields: string[],
  customTopics: string[],
  pageOffset = 0,
  options?: {
    searchQuery?: string;
    activeSources?: Set<AutopilotSourceId>;
  },
): Promise<AutopilotSignal[]> {
  const collected: AutopilotSignal[] = [];
  const devPage = (pageOffset % 3) + 1;
  const active = options?.activeSources;
  const wantDev = !active || active.has('dev-to');
  const wantLobsters = !active || active.has('lobsters');
  const wantHf = !active || active.has('huggingface');

  const tagCandidate = (options?.searchQuery || customTopics[0] || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .slice(0, 24);
  const devUrl = tagCandidate
    ? `https://dev.to/api/articles?tag=${encodeURIComponent(tagCandidate)}&top=14&per_page=18&page=${devPage}`
    : `https://dev.to/api/articles?top=7&per_page=20&page=${devPage}`;

  const [devToRes, lobstersRes, hfRes] = await Promise.allSettled([
    wantDev
      ? fetch(devUrl, {
          headers: { 'User-Agent': 'pushkaraj-writes-autopilot' },
          signal: AbortSignal.timeout(6000),
        })
      : Promise.resolve(null),
    wantLobsters
      ? fetch('https://lobste.rs/hottest.json', {
          headers: { 'User-Agent': 'pushkaraj-writes-autopilot' },
          signal: AbortSignal.timeout(6000),
        })
      : Promise.resolve(null),
    wantHf
      ? fetch('https://huggingface.co/api/daily_papers', {
          headers: { 'User-Agent': 'pushkaraj-writes-autopilot' },
          signal: AbortSignal.timeout(6000),
        })
      : Promise.resolve(null),
  ]);

  if (devToRes.status === 'fulfilled' && devToRes.value && devToRes.value.ok) {
    try {
      const articles = (await devToRes.value.json()) as Array<{
        id?: number;
        title?: string;
        url?: string;
        tag_list?: string[];
        positive_reactions_count?: number;
        comments_count?: number;
        published_at?: string;
      }>;
      for (const art of articles) {
        if (!art.title || !art.url) continue;
        const text = `${art.title} ${(art.tag_list || []).join(' ')}`;
        const match = scoreBeatMatch(text, selectedFields, customTopics);
        collected.push({
          id: `devto_${art.id}`,
          title: art.title.trim(),
          url: art.url,
          source: 'dev-to',
          publisher: 'DEV Community',
          field: match.bestField || options?.searchQuery || customTopics[0] || DEFAULT_AUTOPILOT_BEATS[3],
          points: art.positive_reactions_count || 0,
          commentsCount: art.comments_count || 0,
          isBreakout: (art.positive_reactions_count || 0) >= 120,
          whyNow: `${art.positive_reactions_count || 0} developer reactions on DEV Community.`,
          povHint: 'Audit practical patterns shown and contrast against production scaling failure modes.',
          publishedAt: art.published_at || new Date().toISOString(),
        });
      }
    } catch {
      // Ignore parse issue
    }
  }

  if (lobstersRes.status === 'fulfilled' && lobstersRes.value && lobstersRes.value.ok) {
    try {
      const stories = (await lobstersRes.value.json()) as Array<{
        short_id?: string;
        title?: string;
        url?: string;
        comments_url?: string;
        score?: number;
        comment_count?: number;
        tags?: string[];
        created_at?: string;
      }>;
      for (const st of stories) {
        if (!st.title || !st.url) continue;
        const text = `${st.title} ${(st.tags || []).join(' ')}`;
        const match = scoreBeatMatch(text, selectedFields, customTopics);
        const domain = extractHostname(st.url) || 'lobste.rs';
        collected.push({
          id: `lob_${st.short_id}`,
          title: st.title.trim(),
          url: st.url,
          discussionUrl: st.comments_url,
          source: 'lobsters',
          publisher: `${domain} (Lobste.rs)`,
          field: match.bestField || options?.searchQuery || customTopics[0] || DEFAULT_AUTOPILOT_BEATS[1],
          points: st.score || 0,
          commentsCount: st.comment_count || 0,
          isBreakout: (st.score || 0) >= 35,
          whyNow: `${st.score || 0} votes and ${st.comment_count || 0} systems comments on Lobste.rs.`,
          povHint: 'Extract low-level systems trade-offs from veteran engineers in the discussion.',
          publishedAt: st.created_at || new Date().toISOString(),
        });
      }
    } catch {
      // Ignore parse issue
    }
  }

  if (hfRes.status === 'fulfilled' && hfRes.value && hfRes.value.ok) {
    try {
      const papers = (await hfRes.value.json()) as Array<{
        paper?: {
          id?: string;
          title?: string;
          summary?: string;
          upvotes?: number;
          publishedAt?: string;
        };
      }>;
      const aiField =
        selectedFields.find((f) => f.toLowerCase().includes('ai') || f.toLowerCase().includes('rag')) ||
        customTopics[0] ||
        selectedFields[0] ||
        DEFAULT_AUTOPILOT_BEATS[0];
      for (const entry of papers.slice(0, 14)) {
        const p = entry.paper;
        if (!p?.id || !p.title) continue;
        const text = `${p.title} ${p.summary || ''}`;
        const match = scoreBeatMatch(text, selectedFields, customTopics);
        collected.push({
          id: `hf_${p.id}`,
          title: p.title.trim(),
          url: `https://huggingface.co/papers/${p.id}`,
          source: 'huggingface',
          publisher: 'Hugging Face Papers',
          field: match.bestField || aiField,
          points: p.upvotes || 0,
          isBreakout: (p.upvotes || 0) >= 30,
          whyNow: p.summary
            ? p.summary.replace(/\s+/g, ' ').trim().slice(0, 165)
            : `Trending AI research paper (${p.upvotes || 0} upvotes) on Hugging Face.`,
          povHint: 'Translate the paper mechanism into whether it actually works outside clean benchmarks.',
          publishedAt: p.publishedAt || new Date().toISOString(),
        });
      }
    } catch {
      // Ignore parse issue
    }
  }

  return collected;
}

// =========================================================================
// Unified Multi-Engine Discovery + Strict User Filtering + Diversity Interleaving
// =========================================================================
let cachedSignalsDiscovery: { key: string; at: number; signals: AutopilotSignal[] } | null = null;

const ALL_SOURCE_IDS: AutopilotSourceId[] = ALL_AUTOPILOT_SOURCES.map((s) => s.id);

export async function discoverLiveSignals(params: {
  selectedFields: string[];
  customTopics: string[];
  excludedKeywords?: string[];
  enabledSources?: AutopilotSourceId[];
  strictKeywordMatch?: boolean;
  searchQuery?: string;
  timeWindow?: '24h' | '7d' | '30d';
  existingTitles: string[];
  excludeUrls?: string[];
  excludeTitles?: string[];
  forceRefresh?: boolean;
  pageOffset?: number;
}): Promise<AutopilotSignal[]> {
  const custom = (params.customTopics || []).map((t) => t.trim()).filter(Boolean);
  const searchQuery = (params.searchQuery || '').trim();
  const fields =
    params.selectedFields.length > 0
      ? params.selectedFields
      : custom.length > 0 || searchQuery.length >= 2
        ? []
        : [...DEFAULT_AUTOPILOT_BEATS];
  const excludedKeywords = (params.excludedKeywords || []).filter(Boolean);
  const strictKeywordMatch = Boolean(params.strictKeywordMatch);
  const timeWindow = params.timeWindow || '7d';
  const activeSources = new Set<AutopilotSourceId>(
    params.enabledSources && params.enabledSources.length > 0
      ? params.enabledSources
      : ALL_SOURCE_IDS,
  );

  const cacheKey = `${fields.join('|')}::${custom.join('|')}::${excludedKeywords.join('|')}::${Array.from(activeSources).sort().join(',')}::${strictKeywordMatch}::${searchQuery}::${timeWindow}`;
  const pageOffset = Math.max(0, Number(params.pageOffset) || 0);
  const excludeUrlSet = new Set(params.excludeUrls || []);
  const excludeTitleList = [...(params.existingTitles || []), ...(params.excludeTitles || [])];

  if (
    !params.forceRefresh &&
    pageOffset === 0 &&
    cachedSignalsDiscovery &&
    cachedSignalsDiscovery.key === cacheKey &&
    Date.now() - cachedSignalsDiscovery.at < 3 * 60_000 &&
    cachedSignalsDiscovery.signals.length > 0
  ) {
    const filtered = cachedSignalsDiscovery.signals.filter(
      (s) => !excludeUrlSet.has(s.url) && !isDuplicateTopic(s.title, excludeTitleList),
    );
    if (filtered.length >= 6) return filtered;
  }

  const effectiveTopics = searchQuery ? [searchQuery, ...custom] : custom;
  const needCommunity =
    activeSources.has('dev-to') || activeSources.has('lobsters') || activeSources.has('huggingface');

  const [gNewsRes, bingNewsRes, pressRes, hnRes, ghRes, arxivRes, communityRes] =
    await Promise.allSettled([
      activeSources.has('google-news')
        ? fetchGoogleNewsSearchSignals(fields, custom, { searchQuery, timeWindow })
        : Promise.resolve([]),
      activeSources.has('bing-news')
        ? fetchBingNewsSearchSignals(fields, custom, { searchQuery, timeWindow })
        : Promise.resolve([]),
      activeSources.has('tech-press')
        ? fetchTechPressRssSignals(fields, custom, { searchQuery, timeWindow })
        : Promise.resolve([]),
      activeSources.has('hacker-news')
        ? fetchHackerNewsSignals(fields, custom, pageOffset, { searchQuery, timeWindow })
        : Promise.resolve([]),
      activeSources.has('github')
        ? fetchGitHubRisingSignals(fields, custom, pageOffset, { searchQuery, timeWindow })
        : Promise.resolve([]),
      activeSources.has('arxiv')
        ? fetchArxivPaperSignals(fields, custom, pageOffset, { searchQuery })
        : Promise.resolve([]),
      needCommunity
        ? fetchDevToAndLobstersAndHfSignals(fields, custom, pageOffset, {
            searchQuery,
            activeSources,
          })
        : Promise.resolve([]),
    ]);

  const filterBucket = (list: AutopilotSignal[]) =>
    list.filter((s) => {
      if (!activeSources.has(s.source)) return false;
      if (timeWindow === '24h') {
        const ageMs = Date.now() - new Date(s.publishedAt).getTime();
        if (Number.isFinite(ageMs) && ageMs > 36 * 3600_000) return false;
      }
      return passesTopicFilters({
        text: `${s.title} ${s.whyNow}`,
        selectedFields: fields,
        customTopics: custom,
        excludedKeywords,
        strictKeywordMatch,
        searchQuery,
      });
    });

  const rawBuckets: AutopilotSignal[][] = [
    filterBucket(pressRes.status === 'fulfilled' ? pressRes.value : []),
    filterBucket(gNewsRes.status === 'fulfilled' ? gNewsRes.value : []),
    filterBucket(bingNewsRes.status === 'fulfilled' ? bingNewsRes.value : []),
    filterBucket(hnRes.status === 'fulfilled' ? hnRes.value : []),
    filterBucket(arxivRes.status === 'fulfilled' ? arxivRes.value : []),
    filterBucket(ghRes.status === 'fulfilled' ? ghRes.value : []),
    filterBucket(communityRes.status === 'fulfilled' ? communityRes.value : []),
  ];

  const onlySingleSource = activeSources.size === 1;
  const queryTerms = [
    ...(searchQuery ? [searchQuery] : []),
    ...custom,
    ...(searchQuery || custom.length > 0 ? [] : fields),
  ];

  // Expand query terms lightly for recall during BM25 scoring (primary terms still dominate 3:1)
  const { primary: expandedPrimary } = expandSearchTerms(queryTerms);

  let ranked = fuseAndRankSignals({
    sourceBuckets: rawBuckets,
    queryTerms: expandedPrimary.length > 0 ? expandedPrimary : queryTerms,
    timeWindow,
    blockedUrls: excludeUrlSet,
    blockedTitles: excludeTitleList,
    onlySingleSource,
    maxResults: 22,
  });
  let finalSignals = ranked.signals;

  if (finalSignals.length < 5 && activeSources.has('web-search')) {
    const webSignals = await fetchGeminiGroundedWebSignals(
      fields.length > 0 ? fields : [searchQuery || custom[0] || DEFAULT_AUTOPILOT_BEATS[0]],
      effectiveTopics,
    ).catch(() => []);
    if (webSignals.length > 0) {
      ranked = fuseAndRankSignals({
        sourceBuckets: [filterBucket(webSignals), ...rawBuckets],
        queryTerms: expandedPrimary.length > 0 ? expandedPrimary : queryTerms,
        timeWindow,
        blockedUrls: excludeUrlSet,
        blockedTitles: excludeTitleList,
        onlySingleSource,
        maxResults: 22,
      });
      finalSignals = ranked.signals;
    }
  }

  if (finalSignals.length === 0 && (excludeUrlSet.size > 0 || (params.excludeTitles || []).length > 0)) {
    finalSignals = fuseAndRankSignals({
      sourceBuckets: rawBuckets,
      queryTerms: expandedPrimary.length > 0 ? expandedPrimary : queryTerms,
      timeWindow,
      blockedUrls: new Set<string>(),
      blockedTitles: params.existingTitles || [],
      onlySingleSource,
      maxResults: 22,
    }).signals;
  }

  if (finalSignals.length > 0 && pageOffset === 0 && excludeUrlSet.size === 0) {
    cachedSignalsDiscovery = { key: cacheKey, at: Date.now(), signals: finalSignals };
  }

  return finalSignals;
}

async function fetchHnDiscussionSnippets(discussionUrl?: string): Promise<string> {
  if (!discussionUrl || !discussionUrl.includes('news.ycombinator.com/item?id=')) return '';
  const match = discussionUrl.match(/id=(\d+)/);
  if (!match) return '';
  try {
    const res = await fetch(`https://hn.algolia.com/api/v1/items/${match[1]}`, {
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return '';
    const json = (await res.json()) as {
      children?: Array<{ text?: string }>;
    };
    const comments = (json.children || [])
      .map((c) => (c.text || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim())
      .filter((t) => t.length > 60)
      .slice(0, 6);
    if (comments.length === 0) return '';
    return comments.map((c, i) => `Comment ${i + 1}: ${c.slice(0, 420)}`).join('\n');
  } catch {
    return '';
  }
}

async function fetchCrossSiteNewsUrlsForTopic(topicTitle: string): Promise<AutopilotSource[]> {
  const keywords = topicTitle
    .replace(/[^a-zA-Z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 3)
    .slice(0, 6)
    .join(' ');
  if (!keywords) return [];

  const [gRes, bRes] = await Promise.allSettled([
    fetch(
      `https://news.google.com/rss/search?q=${encodeURIComponent(
        `${keywords} when:14d`,
      )}&hl=en-US&gl=US&ceid=US:en`,
      {
        headers: { 'User-Agent': 'pushkaraj-writes-research/1.0' },
        signal: AbortSignal.timeout(5000),
      },
    ),
    fetch(
      `https://www.bing.com/news/search?q=${encodeURIComponent(keywords)}&format=rss&mkt=en-US`,
      {
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; EditorialResearch/1.0)' },
        signal: AbortSignal.timeout(5000),
      },
    ),
  ]);

  const sources: AutopilotSource[] = [];
  const seen = new Set<string>();

  if (gRes.status === 'fulfilled' && gRes.value.ok) {
    try {
      const xml = await gRes.value.text();
      const items = xml.match(/<item>[\s\S]*?<\/item>/g) || [];
      for (const itemXml of items.slice(0, 3)) {
        const title = decodeHtmlEntities(
          (itemXml.match(/<title>([\s\S]*?)<\/title>/i)?.[1] || '').replace(/\s+-\s+[^-]+$/, '').trim(),
        );
        const url = decodeHtmlEntities(
          (itemXml.match(/<link>([\s\S]*?)<\/link>/i)?.[1] || '').trim(),
        );
        const publisher = decodeHtmlEntities(
          (itemXml.match(/<source[^>]*>([\s\S]*?)<\/source>/i)?.[1] || '').trim(),
        );
        if (title && /^https?:\/\//i.test(url) && !seen.has(url)) {
          seen.add(url);
          sources.push({
            title: publisher ? `${title} (${publisher})` : title,
            url,
            origin: 'google-news',
          });
        }
      }
    } catch {
      // Ignore parse error
    }
  }

  if (bRes.status === 'fulfilled' && bRes.value.ok) {
    try {
      const xml = await bRes.value.text();
      const items = xml.match(/<item>[\s\S]*?<\/item>/g) || [];
      for (const itemXml of items.slice(0, 3)) {
        const title = decodeHtmlEntities(
          (itemXml.match(/<title>([\s\S]*?)<\/title>/i)?.[1] || '').trim(),
        );
        const rawUrl = decodeHtmlEntities(
          (itemXml.match(/<link>([\s\S]*?)<\/link>/i)?.[1] || '').trim(),
        );
        const url = unwrapBingNewsUrl(rawUrl);
        const publisher = decodeHtmlEntities(
          (
            itemXml.match(/<(?:news:Source|source)[^>]*>([\s\S]*?)<\/(?:news:Source|source)>/i)?.[1] ||
            ''
          ).trim(),
        );
        if (title && /^https?:\/\//i.test(url) && !seen.has(url)) {
          seen.add(url);
          sources.push({
            title: publisher ? `${title} (${publisher})` : title,
            url,
            origin: 'bing-news',
          });
        }
      }
    } catch {
      // Ignore parse error
    }
  }

  return sources.slice(0, 5);
}

function extractJsonObject<T>(raw: string): T | null {
  const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '');
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    return JSON.parse(cleaned.slice(start, end + 1)) as T;
  } catch {
    return null;
  }
}

async function fetchDirectWebExcerpts(urls: string[]): Promise<string> {
  const results = await Promise.allSettled(
    urls.slice(0, 5).map(async (url) => {
      const res = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; PushkarajResearchBot/1.0)' },
        redirect: 'follow',
        signal: AbortSignal.timeout(4800),
      });
      if (!res.ok) return '';
      const contentType = res.headers.get('content-type') || '';
      if (!contentType.includes('text/html') && !contentType.includes('text/plain')) return '';
      const html = await res.text();
      const text = html
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      return text.length > 200 ? `Source (${extractHostname(url) || url}): ${text.slice(0, 1400)}` : '';
    }),
  );

  return results
    .map((r) => (r.status === 'fulfilled' ? r.value : ''))
    .filter(Boolean)
    .join('\n\n');
}

/**
 * 4-Stage Autonomous Evidence-First Pipeline (modularized under ./editorial/):
 * Stage 1: Multi-Format Evidence Extraction ($0: HTML readability, GitHub README, arXiv abstract, HN + Lobste.rs critiques) + Author Stylometry
 * Stage 2: Structured Editorial Architect & Claim-to-Source Blueprint (gemini-3.1-flash-lite + responseSchema)
 * Stage 3: Voice-Matched Synthesis Writer (gemini-4-hydrogen + responseSchema)
 * Stage 4: Deterministic Anti-AI / Burstiness / Grounding / SEO Gate + Conditional Targeted Repair
 */
export async function runFourStageArticlePipeline(params: {
  signal: AutopilotSignal;
  additionalSignals?: AutopilotSignal[];
  authorNotes?: string;
  customPrompt?: string;
  referenceUrls?: string[];
  preferredArc?: NarrativeArcId | 'auto';
  recentNarrativeArcs: string[];
  existingTitles: string[];
  styleSamples: Array<{ title: string; excerpt: string }>;
  authorCorpus?: AuthorPostCorpusItem[];
  isBackground?: boolean;
  onProgress?: (event: AutopilotStreamEvent) => void;
}): Promise<AutopilotDraft> {
  const ai = createGeminiClient();
  return runEnhancedEditorialPipeline({
    ai,
    signal: params.signal,
    additionalSignals: params.additionalSignals,
    authorNotes: params.authorNotes,
    customPrompt: params.customPrompt,
    referenceUrls: params.referenceUrls,
    preferredArc: params.preferredArc,
    recentNarrativeArcs: params.recentNarrativeArcs,
    existingTitles: params.existingTitles,
    styleSamples: params.styleSamples,
    authorCorpus: params.authorCorpus,
    crossNewsFetcher: fetchCrossSiteNewsUrlsForTopic,
    isBackground: params.isBackground,
    onProgress: params.onProgress,
  });
}

// =========================================================================
// 6-Hour Backend Scheduler & Randomized Multi-Topic Drip Campaign Runner
// =========================================================================
interface InternalCampaignTask {
  job: ScheduledCampaignJob;
  signal: AutopilotSignal;
  customPrompt?: string;
}

interface ServerAutopilotState {
  running: boolean;
  lastScanAt: string | null;
  nextScanAt: string | null;
  lastGeneratedAt: number;
  lastError: string | null;
  signals: AutopilotSignal[];
  bufferedDrafts: AutopilotDraft[];
  campaignJobs: ScheduledCampaignJob[];
  activeConfig: AutopilotConfig;
  generatedDateKey: string;
  generatedCountToday: number;
}

function getLaTodayKey(): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Los_Angeles',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

export function computeRandomizedPublishSlots(params: {
  count: number;
  startTimeIso: string;
  endTimeIso: string;
  minIntervalMinutes: number;
}): string[] {
  const n = Math.max(1, Math.min(10, Math.round(params.count)));
  const now = Date.now();
  let startMs = new Date(params.startTimeIso).getTime();
  let endMs = new Date(params.endTimeIso).getTime();

  if (!Number.isFinite(startMs) || startMs < now - 60_000) {
    startMs = now + 2 * 60_000;
  }
  if (!Number.isFinite(endMs) || endMs <= startMs + 10 * 60_000) {
    endMs = startMs + Math.max(n * 60, 240) * 60_000;
  }

  const totalSpan = endMs - startMs;
  const requestedMinGap = Math.max(5, Number(params.minIntervalMinutes) || 45) * 60_000;
  const maxSafeGap = n > 1 ? Math.floor((totalSpan * 0.85) / (n - 1)) : totalSpan;
  const effectiveGap = n > 1 ? Math.min(requestedMinGap, Math.max(2 * 60_000, maxSafeGap)) : 0;

  const extraSlack = Math.max(0, totalSpan - effectiveGap * (n - 1));
  const randomOffsets = Array.from({ length: n }, () => Math.random() * extraSlack).sort(
    (a, b) => a - b,
  );

  return randomOffsets.map((offset, idx) => {
    const ts = Math.min(endMs, Math.round(startMs + idx * effectiveGap + offset));
    return new Date(ts).toISOString();
  });
}

export class AutopilotBackgroundManager {
  private timer: ReturnType<typeof setInterval> | null = null;
  private campaignTimer: ReturnType<typeof setTimeout> | null = null;
  private campaignTasks: InternalCampaignTask[] = [];
  private processingCampaign = false;
  private getPublishedPosts: () => Promise<AuthorPostCorpusItem[]>;

  public state: ServerAutopilotState = {
    running: false,
    lastScanAt: null,
    nextScanAt: null,
    lastGeneratedAt: 0,
    lastError: null,
    signals: [],
    bufferedDrafts: [],
    campaignJobs: [],
    activeConfig: {
      mode: 'automated',
      selectedFields: [...DEFAULT_AUTOPILOT_BEATS],
      customTopics: [],
      excludedKeywords: [],
      enabledSources: [...ALL_SOURCE_IDS],
      strictKeywordMatch: false,
      customPrompt: DEFAULT_WRITING_PROMPT,
      dailyTarget: 3,
      publishBehavior: 'auto',
      breakoutAutoTrigger: true,
      intervalHours: 6,
      gmailNotifyEnabled: true,
      recentNarrativeArcs: [],
      updatedAt: new Date().toISOString(),
    },
    generatedDateKey: getLaTodayKey(),
    generatedCountToday: 0,
  };

  constructor(getPublishedPosts: () => Promise<AuthorPostCorpusItem[]>) {
    this.getPublishedPosts = getPublishedPosts;
  }

  public syncConfig(next: Partial<AutopilotConfig>): void {
    const prevHours = this.state.activeConfig.intervalHours;
    const nextCustomTopics = Array.isArray(next.customTopics)
      ? next.customTopics.slice(0, 10)
      : this.state.activeConfig.customTopics;
    const nextSelectedFields = Array.isArray(next.selectedFields)
      ? next.selectedFields.length > 0 || nextCustomTopics.length > 0
        ? next.selectedFields.slice(0, 10)
        : this.state.activeConfig.selectedFields
      : this.state.activeConfig.selectedFields;

    this.state.activeConfig = {
      ...this.state.activeConfig,
      ...next,
      selectedFields: nextSelectedFields,
      customTopics: nextCustomTopics,
      excludedKeywords: Array.isArray(next.excludedKeywords)
        ? next.excludedKeywords.slice(0, 20)
        : this.state.activeConfig.excludedKeywords,
      enabledSources:
        Array.isArray(next.enabledSources) && next.enabledSources.length > 0
          ? next.enabledSources.slice(0, 10)
          : this.state.activeConfig.enabledSources,
      strictKeywordMatch:
        typeof next.strictKeywordMatch === 'boolean'
          ? next.strictKeywordMatch
          : this.state.activeConfig.strictKeywordMatch,
      customPrompt:
        typeof next.customPrompt === 'string'
          ? next.customPrompt.slice(0, 6000)
          : this.state.activeConfig.customPrompt,
      dailyTarget:
        typeof next.dailyTarget === 'number'
          ? Math.min(5, Math.max(1, Math.round(next.dailyTarget)))
          : this.state.activeConfig.dailyTarget,
      intervalHours:
        typeof next.intervalHours === 'number'
          ? Math.min(24, Math.max(1, Math.round(next.intervalHours)))
          : this.state.activeConfig.intervalHours,
    };

    if (typeof next.publishedCountToday === 'number' && next.lastAutoPublishDate === getLaTodayKey()) {
      this.state.generatedDateKey = getLaTodayKey();
      this.state.generatedCountToday = Math.max(
        this.state.generatedCountToday,
        next.publishedCountToday,
      );
    }

    if (prevHours !== this.state.activeConfig.intervalHours) {
      this.startScheduler();
    }
  }

  public startScheduler(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    const intervalMs = Math.max(1, this.state.activeConfig.intervalHours) * 60 * 60 * 1000;
    this.state.nextScanAt = new Date(Date.now() + intervalMs).toISOString();
    this.timer = setInterval(() => {
      void this.runScheduledCycle('scheduled_6h');
    }, intervalMs);
    if (typeof this.timer.unref === 'function') {
      this.timer.unref();
    }
  }

  public acknowledgeBufferedDrafts(ids: string[]): void {
    const idSet = new Set(ids);
    this.state.bufferedDrafts = this.state.bufferedDrafts.filter((d) => !idSet.has(d.id));
  }

  public scheduleBatchCampaign(_params: {
    signals: AutopilotSignal[];
    generateCount: number;
    startTimeIso: string;
    endTimeIso: string;
    minIntervalMinutes: number;
    customPrompt?: string;
  }): ScheduledCampaignJob[] {
    // Unattended drip-writing campaigns have been retired in favor of the Engineering Lab Workbench.
    return [];
  }

  public async runScheduledCycle(
    _reason: 'scheduled_6h' | 'wake' = 'scheduled_6h',
  ): Promise<{ signalsScanned: number; draftsBuffered: number; skipped?: string }> {
    if (this.state.running) {
      return { signalsScanned: this.state.signals.length, draftsBuffered: 0, skipped: 'already-running' };
    }

    this.state.running = true;
    this.state.lastError = null;
    try {
      const published = await this.getPublishedPosts().catch(() => []);
      const existingTitles = published.map((p) => p.title);

      // Free Radar discovery ONLY (0 Gemini tokens, $0.00 cost — zero unattended auto-writing)
      const signals = await discoverLiveSignals({
        selectedFields: this.state.activeConfig.selectedFields,
        customTopics: this.state.activeConfig.customTopics,
        excludedKeywords: this.state.activeConfig.excludedKeywords,
        enabledSources: this.state.activeConfig.enabledSources,
        strictKeywordMatch: this.state.activeConfig.strictKeywordMatch,
        existingTitles,
        forceRefresh: true,
      });

      this.state.signals = signals;
      this.state.lastScanAt = new Date().toISOString();
      const intervalMs = Math.max(1, this.state.activeConfig.intervalHours) * 60 * 60 * 1000;
      this.state.nextScanAt = new Date(Date.now() + intervalMs).toISOString();

      return { signalsScanned: signals.length, draftsBuffered: 0, skipped: 'radar-discovery-only' };
    } catch (err) {
      this.state.lastError = err instanceof Error ? err.message : 'Background radar scan failed';
      return { signalsScanned: 0, draftsBuffered: 0 };
    } finally {
      this.state.running = false;
    }
  }
}

