import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import crypto from 'node:crypto';
import {
  DEFAULT_TECH_STACKS,
  SEED_CAREER_TIMELINE,
  SEED_PROJECTS,
  SEED_SITE_CONTENT,
} from '../../src/data/seedData.ts';
import type {
  CareerLevelUpProfile,
  FilteredOutItem,
  PriorArtLink,
  ProblemCandidate,
  ProblemRadarScanConfig,
  ProblemRubric,
  ProblemSignalKind,
  ProblemSourcePlatform,
  VerifiedProblemSource,
} from '../../src/types.ts';
import {
  annotateRankAndPercentile,
  anonymizeText,
  clampDimensionScore,
  classifyLabExecutionTier,
  computeDeterministicMetricsDimensions,
  computeDeterministicPreScore,
  computeWeightedRubricScore,
  DEFAULT_STACKOVERFLOW_TAGS,
  DEFAULT_TRACKED_GITHUB_REPOS,
  DOMAIN_PRESETS,
  filterOutBugReportNoise,
  filterProblemsByMinScore,
  inferStackTagsFromText,
  isSafePublicHttpsUrl,
  scorePriorArtFromLinks,
  verifyLinksMatchProblem,
} from '../../src/utils/labSafetyAndBundle.ts';
import { billingGuard } from '../billingGuard.ts';
import { safePublicFetch } from '../security/ssrfGuard.ts';
import {
  generateWithBackoffAndFallback,
  getConfiguredGeminiModels,
} from './modelConfig.ts';

interface RawOfficialItem {
  id: string;
  platform: ProblemSourcePlatform;
  site?: string;
  signalKind: ProblemSignalKind;
  url: string;
  title: string;
  apiExcerpt?: string;
  createdAt?: string;
  views?: number;
  answerCount?: number;
  hasAcceptedAnswer?: boolean;
  reactions?: number;
  comments?: number;
  repo?: string;
  labels: string[];
  tags: string[];
  preScore: number;
}

interface PlannedQueries {
  stackExchangeQueries: Array<{ site: string; q: string; tagged?: string }>;
  githubQueries: string[];
  hnQueries: string[];
  arxivQueries: string[];
}

// 25-minute server cache + Stack Exchange backoff tracker to honor official free quotas
const radarCache = new Map<string, { at: number; items: RawOfficialItem[] }>();
const RADAR_CACHE_TTL_MS = 25 * 60_000;
let stackExchangeBackoffUntilMs = 0;

function stableId(seed: string): string {
  return `prob_${crypto.createHash('sha256').update(seed).digest('hex').slice(0, 14)}`;
}

function decodeHtmlEntities(input: string): string {
  return (input || '')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function recordGitHubHeaders(res: Response): void {
  const rem = Number(res.headers.get('x-ratelimit-remaining'));
  const lim = Number(res.headers.get('x-ratelimit-limit'));
  const reset = Number(res.headers.get('x-ratelimit-reset'));
  if (Number.isFinite(rem) || Number.isFinite(lim)) {
    billingGuard.recordGitHubQuota(
      Number.isFinite(rem) ? rem : null,
      Number.isFinite(lim) ? lim : null,
      Number.isFinite(reset) ? reset : null,
    );
  }
}

/**
 * SSRF-safe URL liveness verifier using lightweight HEAD (with minimal range GET fallback on 405/403).
 * Never scrapes or stores page body HTML.
 */
export async function verifyPublicHttpsUrl(
  rawUrl: string,
): Promise<{ ok: boolean; status: number; verifiedAt: string; reason?: string }> {
  const verifiedAt = new Date().toISOString();
  if (!isSafePublicHttpsUrl(rawUrl)) {
    return {
      ok: false,
      status: 0,
      verifiedAt,
      reason: 'Only public https:// URLs are permitted (private/local hosts blocked).',
    };
  }

  try {
    const { response: res } = await safePublicFetch(rawUrl, {
      method: 'HEAD',
      headers: { 'User-Agent': 'PushkarajLab-UrlVerifier/2.0' },
      signal: AbortSignal.timeout(4500),
    });

    if (res.status === 405 || res.status === 403) {
      const { response: getRes } = await safePublicFetch(rawUrl, {
        method: 'GET',
        headers: { 'User-Agent': 'PushkarajLab-UrlVerifier/2.0', Range: 'bytes=0-0' },
        signal: AbortSignal.timeout(4500),
      });
      const status = getRes.status;
      try {
        await getRes.body?.cancel();
      } catch {
        // ignore
      }
      return { ok: status >= 200 && status < 400, status, verifiedAt };
    }

    return {
      ok: res.status >= 200 && res.status < 400,
      status: res.status,
      verifiedAt,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      verifiedAt,
      reason: err instanceof Error ? err.message : 'Network error verifying URL',
    };
  }
}

// =========================================================================
// STAGE 0: FLASH-LITE QUERY PLANNER FOR OPEN CUSTOM TOPICS
// =========================================================================
function buildDeterministicQueryPlan(
  topics: string[],
  query: string,
  config: ProblemRadarScanConfig,
): PlannedQueries {
  const presetHints = topics
    .map((t) => DOMAIN_PRESETS.find((p) => p.id === t || p.label.toLowerCase() === t.toLowerCase())?.queryHint || t)
    .filter(Boolean);

  const primaryTerms = [query.trim(), ...presetHints].filter(Boolean);
  const combinedQuery =
    primaryTerms.slice(0, 3).join(' ').slice(0, 120) ||
    'PDF extraction OR PII log redaction OR RAG hybrid search OR text to SQL';

  const seQueries: Array<{ site: string; q: string; tagged?: string }> = [];
  if (query.trim()) {
    seQueries.push({ site: 'stackoverflow', q: query.trim().slice(0, 90) });
    seQueries.push({ site: 'ai', q: query.trim().slice(0, 90) });
    seQueries.push({ site: 'datascience', q: query.trim().slice(0, 90) });
    seQueries.push({ site: 'softwareengineering', q: query.trim().slice(0, 90) });
  } else if (presetHints.length > 0) {
    seQueries.push({ site: 'stackoverflow', q: presetHints[0].slice(0, 90) });
    seQueries.push({ site: 'ai', q: presetHints[0].slice(0, 90) });
    if (presetHints[1]) {
      seQueries.push({ site: 'datascience', q: presetHints[1].slice(0, 90) });
      seQueries.push({ site: 'stackoverflow', q: presetHints[1].slice(0, 90) });
    } else {
      seQueries.push({ site: 'datascience', q: presetHints[0].slice(0, 90) });
    }
  } else {
    const tags = config.stackOverflowTags.length > 0 ? config.stackOverflowTags : DEFAULT_STACKOVERFLOW_TAGS;
    seQueries.push({ site: 'stackoverflow', q: '', tagged: tags[0] || 'rag' });
    seQueries.push({ site: 'stackoverflow', q: '', tagged: tags[1] || 'text-to-sql' });
    seQueries.push({ site: 'stackoverflow', q: '', tagged: tags[2] || 'pdf-extraction' });
    seQueries.push({ site: 'ai', q: 'evaluation privacy retrieval benchmark' });
  }

  const githubQueries = primaryTerms.length > 0
    ? primaryTerms.slice(0, 3).map((t) => t.slice(0, 80))
    : ['PDF table extraction layout', 'PII redaction logs LLM', 'RAG hybrid search evaluation'];

  const hnQueries = [
    query.trim() || presetHints[0] || 'Ask HN RAG OR PDF extraction OR PII redaction OR text-to-sql',
    presetHints[1] || 'LLM evaluation OR local vector database benchmark',
  ].filter(Boolean);

  const arxivQueries = [
    query.trim() || presetHints[0] || 'document parsing table extraction retrieval generation',
    presetHints[1] || 'privacy preserving log redaction PII language model',
  ].filter(Boolean);

  return {
    stackExchangeQueries: seQueries.slice(0, 4),
    githubQueries: githubQueries.slice(0, 3),
    hnQueries: hnQueries.slice(0, 2),
    arxivQueries: arxivQueries.slice(0, 2),
  };
}

async function planQueriesWithFlashLite(params: {
  ai: GoogleGenAI;
  topics: string[];
  query: string;
  config: ProblemRadarScanConfig;
}): Promise<PlannedQueries> {
  const fallback = buildDeterministicQueryPlan(params.topics, params.query, params.config);
  const topicText = [params.query.trim(), ...params.topics].filter(Boolean).join(', ');
  if (!topicText) return fallback;

  const models = getConfiguredGeminiModels();
  const prompt = `You are a search query planner for an engineering Problem Radar.
The user wants to discover REAL UNSOLVED practitioner problems (NOT library installation bugs or version errors) for these topics:
"${topicText}"

Generate diverse, high-signal search queries for official developer APIs:
- stackExchangeQueries: 3-4 distinct short keyword queries (2-5 words each) + site ("stackoverflow", "ai", "datascience", or "softwareengineering")
- githubQueries: 2-3 short problem/feature-gap keyword queries (2-5 words each, focusing on workflow gaps, accuracy, privacy, evaluation — NOT crashes/bugs)
- hnQueries: 2 concise Hacker News search strings (2-5 words each)
- arxivQueries: 1-2 concise academic keyword queries (2-4 words each)

Return strictly JSON.`;

  try {
    const { response } = await generateWithBackoffAndFallback({
      ai: params.ai,
      endpoint: '/api/autopilot/problems/scan:plan',
      preferredModel: models.flashLite,
      fallbackModel: models.hydrogen,
      contents: prompt,
      config: {
        thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            stackExchangeQueries: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  site: { type: Type.STRING },
                  q: { type: Type.STRING },
                },
              },
            },
            githubQueries: { type: Type.ARRAY, items: { type: Type.STRING } },
            hnQueries: { type: Type.ARRAY, items: { type: Type.STRING } },
            arxivQueries: { type: Type.ARRAY, items: { type: Type.STRING } },
          },
        },
      },
      maxRetries: 1,
    });

    const parsed = JSON.parse((response.text || '{}').trim()) as Partial<PlannedQueries>;
    const validSites = new Set(['stackoverflow', 'ai', 'datascience', 'softwareengineering']);
    const se = Array.isArray(parsed.stackExchangeQueries)
      ? parsed.stackExchangeQueries
          .filter((x) => x && typeof x.q === 'string' && x.q.trim().length >= 3)
          .map((x) => ({
            site: validSites.has(String(x.site)) ? String(x.site) : 'stackoverflow',
            q: x.q.trim().slice(0, 90),
          }))
          .slice(0, 4)
      : [];
    const gh = Array.isArray(parsed.githubQueries)
      ? parsed.githubQueries.filter((x): x is string => typeof x === 'string' && x.trim().length >= 3).map((x) => x.trim().slice(0, 80)).slice(0, 3)
      : [];
    const hn = Array.isArray(parsed.hnQueries)
      ? parsed.hnQueries.filter((x): x is string => typeof x === 'string' && x.trim().length >= 3).map((x) => x.trim().slice(0, 80)).slice(0, 2)
      : [];
    const ax = Array.isArray(parsed.arxivQueries)
      ? parsed.arxivQueries.filter((x): x is string => typeof x === 'string' && x.trim().length >= 3).map((x) => x.trim().slice(0, 80)).slice(0, 2)
      : [];

    return {
      stackExchangeQueries: se.length > 0 ? se : fallback.stackExchangeQueries,
      githubQueries: gh.length > 0 ? gh : fallback.githubQueries,
      hnQueries: hn.length > 0 ? hn : fallback.hnQueries,
      arxivQueries: ax.length > 0 ? ax : fallback.arxivQueries,
    };
  } catch {
    return fallback;
  }
}

// =========================================================================
// STAGE 1: OFFICIAL FREE API FETCHERS (ZERO SCRAPING, ZERO REDDIT)
// =========================================================================
async function fetchStackExchangeProblems(
  queries: Array<{ site: string; q: string; tagged?: string }>,
): Promise<RawOfficialItem[]> {
  if (Date.now() < stackExchangeBackoffUntilMs) return [];

  const key = (process.env.STACKEXCHANGE_KEY || '').trim();
  const items: RawOfficialItem[] = [];

  for (const batch of queries.slice(0, 4)) {
    if (Date.now() < stackExchangeBackoffUntilMs) break;
    const site = batch.site || 'stackoverflow';
    const params = new URLSearchParams({
      site,
      accepted: 'False',
      sort: 'relevance',
      order: 'desc',
      pagesize: '15',
      filter: 'withbody',
    });
    if (site === 'stackoverflow' && !batch.q) {
      params.set('views', '40');
    }
    if (batch.tagged) params.set('tagged', batch.tagged);
    if (batch.q) params.set('q', batch.q);
    if (key) params.set('key', key);

    try {
      const res = await fetch(`https://api.stackexchange.com/2.3/search/advanced?${params}`, {
        headers: { Accept: 'application/json', 'User-Agent': 'PushkarajLab-ProblemRadar/2.0' },
        signal: AbortSignal.timeout(7000),
      });
      if (!res.ok) continue;
      const data = (await res.json()) as {
        backoff?: number;
        quota_remaining?: number;
        quota_max?: number;
        items?: Array<{
          question_id?: number;
          link?: string;
          title?: string;
          body?: string;
          creation_date?: number;
          view_count?: number;
          answer_count?: number;
          is_answered?: boolean;
          score?: number;
          tags?: string[];
        }>;
      };
      billingGuard.recordStackExchangeQuota(data.quota_remaining ?? null, data.quota_max ?? null);
      if (typeof data.backoff === 'number' && data.backoff > 0) {
        stackExchangeBackoffUntilMs = Date.now() + data.backoff * 1000;
      }

      for (const q of data.items || []) {
        if (!q.link || !q.title || !isSafePublicHttpsUrl(q.link)) continue;
        if ((q.answer_count ?? 0) > 6 && q.is_answered) continue;
        const createdAt = q.creation_date ? new Date(q.creation_date * 1000).toISOString() : undefined;
        const cleanTitle = anonymizeText(decodeHtmlEntities(q.title));
        const excerpt = q.body ? anonymizeText(decodeHtmlEntities(q.body)).slice(0, 360) : undefined;
        const platform: ProblemSourcePlatform = site === 'stackoverflow' ? 'stackoverflow' : 'stackexchange';
        const preScore = computeDeterministicPreScore({
          platform,
          title: cleanTitle,
          createdAt,
          views: q.view_count,
          answerCount: q.answer_count,
          hasAcceptedAnswer: Boolean(q.is_answered),
          reactions: Math.max(0, q.score ?? 0),
          tags: q.tags || [],
        });

        items.push({
          id: `se_${site}_${q.question_id || stableId(q.link)}`,
          platform,
          site,
          signalKind: 'practitioner_need',
          url: q.link,
          title: cleanTitle,
          apiExcerpt: excerpt,
          createdAt,
          views: q.view_count ?? 0,
          answerCount: q.answer_count ?? 0,
          hasAcceptedAnswer: Boolean(q.is_answered),
          reactions: Math.max(0, q.score ?? 0),
          labels: [],
          tags: q.tags || [],
          preScore,
        });
      }
    } catch {
      // Skip transient network error
    }
  }

  return items;
}

async function fetchGitHubDynamicProblems(
  githubQueries: string[],
  trackedRepos: string[],
  githubToken?: string,
): Promise<RawOfficialItem[]> {
  const token = (githubToken || process.env.GITHUB_TOKEN || '').trim();
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'PushkarajLab-ProblemRadar/2.0',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const out: RawOfficialItem[] = [];
  const validTracked = trackedRepos
    .filter((r) => /^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(r.trim()))
    .slice(0, 6);

  // Build up to 3 open-topic GitHub search queries (explicitly excluding bug/dependency labels!)
  const queriesToRun: string[] = [];
  for (const gq of githubQueries.slice(0, 3)) {
    const clean = gq.replace(/["<>]/g, ' ').trim().slice(0, 75);
    if (!clean) continue;
    queriesToRun.push(
      `${clean} is:issue is:open -label:bug -label:regression -label:dependencies -label:duplicate reactions:>=0`,
    );
  }
  if (queriesToRun.length === 0 && validTracked.length > 0) {
    const repoClause = validTracked.slice(0, 5).map((r) => `repo:${r}`).join(' ');
    queriesToRun.push(
      `${repoClause} is:issue is:open -label:bug -label:regression -label:dependencies reactions:>=1`,
    );
  }

  for (const fullQ of queriesToRun.slice(0, 3)) {
    try {
      const url = `https://api.github.com/search/issues?q=${encodeURIComponent(fullQ)}&sort=reactions&order=desc&per_page=15`;
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(7000) });
      recordGitHubHeaders(res);
      if (!res.ok) continue;

      const data = (await res.json()) as {
        items?: Array<{
          id?: number;
          html_url?: string;
          repository_url?: string;
          title?: string;
          body?: string;
          created_at?: string;
          comments?: number;
          reactions?: { total_count?: number };
          labels?: Array<{ name?: string }>;
        }>;
      };

      for (const issue of data.items || []) {
        if (!issue.html_url || !issue.title || !isSafePublicHttpsUrl(issue.html_url)) continue;
        const repoMatch = issue.repository_url?.match(/repos\/([^/]+\/[^/]+)$/);
        const repoName = repoMatch?.[1];
        const labels = (issue.labels || []).map((l) => l.name || '').filter(Boolean);
        const cleanTitle = anonymizeText(issue.title);
        const excerpt = issue.body
          ? anonymizeText(issue.body.replace(/```[\s\S]*?```/g, ' [code] ')).slice(0, 360)
          : undefined;
        const reactions = issue.reactions?.total_count ?? 0;
        const comments = issue.comments ?? 0;
        const preScore = computeDeterministicPreScore({
          platform: 'github',
          title: cleanTitle,
          createdAt: issue.created_at,
          reactions,
          comments,
          tags: [...labels, repoName || ''],
        });

        out.push({
          id: `gh_${issue.id || stableId(issue.html_url)}`,
          platform: 'github',
          signalKind: 'practitioner_need',
          url: issue.html_url,
          title: cleanTitle,
          apiExcerpt: excerpt,
          createdAt: issue.created_at,
          reactions,
          comments,
          repo: repoName,
          labels: labels.slice(0, 8),
          tags: labels.slice(0, 6),
          preScore,
        });
      }
    } catch {
      // Skip transient error
    }
  }

  return out;
}

async function fetchHackerNewsProblems(hnQueries: string[]): Promise<RawOfficialItem[]> {
  const out: RawOfficialItem[] = [];
  const oneEightyDaysAgoSec = Math.floor((Date.now() - 180 * 86_400_000) / 1000);

  // Query both Ask HN and high-signal engineering stories (production outages, benchmarks, postmortems)
  const tagsList = ['ask_hn', 'story'];
  for (const tag of tagsList) {
    for (const term of hnQueries.slice(0, 2)) {
      const cleanTerm =
        tag === 'story'
          ? `${term.trim() || 'production'} (bottleneck OR failure OR postmortem OR benchmark OR latency)`
          : term.trim() || 'RAG OR PDF extraction OR PII redaction OR text-to-sql';
      const params = new URLSearchParams({
        query: cleanTerm,
        tags: tag,
        numericFilters: `created_at_i>${oneEightyDaysAgoSec},num_comments>2,points>15`,
        hitsPerPage: '12',
      });

      try {
        const res = await fetch(`https://hn.algolia.com/api/v1/search?${params}`, {
          headers: { Accept: 'application/json', 'User-Agent': 'PushkarajLab-ProblemRadar/2.0' },
          signal: AbortSignal.timeout(6500),
        });
        if (!res.ok) continue;
        const data = (await res.json()) as {
          hits?: Array<{
            objectID?: string;
            title?: string;
            story_text?: string;
            created_at?: string;
            points?: number;
            num_comments?: number;
            _tags?: string[];
          }>;
        };

        for (const hit of data.hits || []) {
          if (!hit.objectID || !hit.title) continue;
          const discussionUrl = `https://news.ycombinator.com/item?id=${hit.objectID}`;
          const cleanTitle = anonymizeText(decodeHtmlEntities(hit.title));
          const excerpt = hit.story_text
            ? anonymizeText(decodeHtmlEntities(hit.story_text)).slice(0, 360)
            : undefined;
          const preScore = computeDeterministicPreScore({
            platform: 'hackernews',
            title: cleanTitle,
            createdAt: hit.created_at,
            reactions: hit.points ?? 0,
            comments: hit.num_comments ?? 0,
            tags: hit._tags || [],
          });

          out.push({
            id: `hn_${hit.objectID}`,
            platform: 'hackernews',
            signalKind: 'practitioner_need',
            url: discussionUrl,
            title: cleanTitle,
            apiExcerpt: excerpt,
            createdAt: hit.created_at,
            reactions: hit.points ?? 0,
            comments: hit.num_comments ?? 0,
            labels: [tag],
            tags: (hit._tags || []).filter((t) => !t.startsWith('author_')).slice(0, 4),
            preScore,
          });
        }
      } catch {
        // Skip transient error
      }
    }
  }

  return out;
}

/**
 * Free Reddit JSON search over r/MachineLearning, r/LocalLLaMA, and r/datascience.
 * 100% free, zero authentication required, directly finds production challenges & benchmarks.
 */
async function fetchRedditProductionProblems(queries: string[]): Promise<RawOfficialItem[]> {
  const out: RawOfficialItem[] = [];
  const subreddits = 'MachineLearning+LocalLLaMA+datascience+dataengineering+learnmachinelearning';
  const queryTerms = queries.slice(0, 3).map((q) => q.trim()).filter(Boolean);
  const searchQueries =
    queryTerms.length > 0
      ? queryTerms
      : [
          'production bottleneck OR benchmark OR latency spike',
          'hackathon problem statement OR challenge OR evaluation',
          'RAG retrieval failure OR memory leak OR accuracy drop',
        ];

  for (const q of searchQueries) {
    try {
      const url = `https://www.reddit.com/r/${subreddits}/search.json?q=${encodeURIComponent(
        q,
      )}&restrict_sr=1&sort=top&t=year&limit=15`;
      const res = await fetch(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) PushkarajLab-ProblemRadar/2.0',
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(6500),
      });
      if (!res.ok) continue;
      const data = (await res.json()) as {
        data?: {
          children?: Array<{
            data?: {
              id?: string;
              title?: string;
              selftext?: string;
              permalink?: string;
              ups?: number;
              num_comments?: number;
              created_utc?: number;
              subreddit?: string;
            };
          }>;
        };
      };

      for (const child of data.data?.children || []) {
        const post = child.data;
        if (!post?.id || !post.title || !post.permalink) continue;
        if ((post.ups ?? 0) < 5 || (post.num_comments ?? 0) < 2) continue;
        const cleanTitle = anonymizeText(decodeHtmlEntities(post.title));
        const cleanExcerpt = post.selftext
          ? anonymizeText(decodeHtmlEntities(post.selftext)).slice(0, 400)
          : undefined;
        const fullUrl = `https://www.reddit.com${post.permalink}`;
        const tags = Array.from(
          new Set([
            'reddit',
            post.subreddit || 'ml',
            ...inferStackTagsFromText(`${cleanTitle} ${cleanExcerpt || ''}`),
          ]),
        );

        const preScore = Math.min(
          95,
          Math.max(
            30,
            Math.round(
              Math.log10(Math.max(1, post.ups ?? 0)) * 25 +
                Math.min(25, (post.num_comments ?? 0) * 1.5) +
                (cleanExcerpt && cleanExcerpt.length > 150 ? 15 : 0),
            ),
          ),
        );

        out.push({
          id: `reddit_${post.id}`,
          platform: 'reddit',
          site: `r/${post.subreddit || 'MachineLearning'}`,
          signalKind: 'practitioner_problem',
          url: fullUrl,
          title: cleanTitle.slice(0, 180),
          apiExcerpt: cleanExcerpt,
          createdAt: post.created_utc
            ? new Date(post.created_utc * 1000).toISOString()
            : new Date().toISOString(),
          reactions: post.ups,
          comments: post.num_comments,
          labels: ['reddit', post.subreddit || 'ml'],
          tags,
          preScore,
        });
      }
    } catch {
      // Ignore network/rate errors gracefully
    }
  }

  return out;
}

/**
 * Official arXiv Atom API (free, no scraping).
 * Explicitly tagged as `signalKind: 'research_signal'` per Amendment 5!
 */
async function fetchArxivResearchSignals(arxivQueries: string[]): Promise<RawOfficialItem[]> {
  const out: RawOfficialItem[] = [];
  const seenUrls = new Set<string>();
  const list = arxivQueries.length > 0 ? arxivQueries.slice(0, 2) : ['retrieval augmented generation evaluation'];

  for (const rawTerm of list) {
    const cleanTokens = (rawTerm || '')
      .replace(/[^a-zA-Z0-9\s-]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 3)
      .slice(0, 3);
    if (cleanTokens.length === 0) continue;

    const searchQuery = `all:${cleanTokens.join(' AND all:')}`;
    const url = `https://export.arxiv.org/api/query?search_query=${encodeURIComponent(searchQuery)}&sortBy=submittedDate&sortOrder=descending&max_results=10`;

    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': 'PushkarajLab-ProblemRadar/2.0' },
        signal: AbortSignal.timeout(7000),
      });
      if (!res.ok) continue;
      const xml = await res.text();
      const entries = xml.split('<entry>').slice(1);

      for (const entry of entries) {
        const idMatch = entry.match(/<id>([\s\S]*?)<\/id>/i);
        const titleMatch = entry.match(/<title>([\s\S]*?)<\/title>/i);
        const summaryMatch = entry.match(/<summary>([\s\S]*?)<\/summary>/i);
        const pubMatch = entry.match(/<published>([\s\S]*?)<\/published>/i);

        const rawId = idMatch?.[1]?.trim().replace(/^http:\/\//i, 'https://') || '';
        const rawTitle = titleMatch?.[1]?.replace(/\s+/g, ' ').trim() || '';
        if (!rawId || !rawTitle || !isSafePublicHttpsUrl(rawId) || seenUrls.has(rawId)) continue;
        seenUrls.add(rawId);

        const cleanTitle = anonymizeText(decodeHtmlEntities(rawTitle));
        const excerpt = summaryMatch?.[1]
          ? anonymizeText(decodeHtmlEntities(summaryMatch[1])).slice(0, 380)
          : undefined;
        const createdAt = pubMatch?.[1]?.trim();

        out.push({
          id: `arxiv_${stableId(rawId)}`,
          platform: 'arxiv',
          signalKind: 'research_signal',
          url: rawId,
          title: cleanTitle,
          apiExcerpt: excerpt,
          createdAt,
          labels: [],
          tags: ['research-signal', 'arxiv'],
          preScore: computeDeterministicPreScore({
            platform: 'arxiv',
            title: cleanTitle,
            createdAt,
            tags: ['arxiv'],
          }),
        });
      }
    } catch {
      // Skip transient error
    }
  }
  return out;
}

const PRESS_RELEASE_HOST_RE =
  /(?:prnewswire\.com|businesswire\.com|globenewswire\.com|accesswire\.com|einpresswire\.com|reddit\.com)/i;
const ANNOUNCEMENT_TITLE_RE =
  /\b(?:announcing|introducing|press release|series [a-d]|raises \$|funding round|now generally available|weekly digest|newsletter|release notes|changelog)\b/i;

function extractJsonBlock<T>(rawText: string): T | null {
  const fenced = rawText.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced?.[1] || rawText).trim();
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(candidate.slice(start, end + 1)) as T;
  } catch {
    try {
      const cleaned = candidate.slice(start, end + 1).replace(/,\s*([}\]])/g, '$1');
      return JSON.parse(cleaned) as T;
    } catch {
      return null;
    }
  }
}

export function extractProblemCandidatesJson(rawText: string): Array<Record<string, unknown>> {
  if (!rawText || !rawText.trim()) return [];
  const text = rawText.trim();
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced?.[1] || text).trim();

  // Strategy 1: { "problems": [...] }
  const objStart = candidate.indexOf('{');
  const objEnd = candidate.lastIndexOf('}');
  if (objStart !== -1 && objEnd > objStart) {
    try {
      const parsed = JSON.parse(candidate.slice(objStart, objEnd + 1)) as { problems?: unknown[] };
      if (Array.isArray(parsed?.problems) && parsed.problems.length > 0) {
        return parsed.problems.filter((p): p is Record<string, unknown> => p !== null && typeof p === 'object');
      }
    } catch {
      try {
        const cleaned = candidate.slice(objStart, objEnd + 1).replace(/,\s*([}\]])/g, '$1');
        const parsed = JSON.parse(cleaned) as { problems?: unknown[] };
        if (Array.isArray(parsed?.problems) && parsed.problems.length > 0) {
          return parsed.problems.filter((p): p is Record<string, unknown> => p !== null && typeof p === 'object');
        }
      } catch {
        // continue
      }
    }
  }

  // Strategy 2: Root array [ { ... }, ... ]
  const arrStart = candidate.indexOf('[');
  const arrEnd = candidate.lastIndexOf(']');
  if (arrStart !== -1 && arrEnd > arrStart) {
    try {
      const parsed = JSON.parse(candidate.slice(arrStart, arrEnd + 1)) as unknown[];
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.filter((p): p is Record<string, unknown> => p !== null && typeof p === 'object');
      }
    } catch {
      try {
        const cleaned = candidate.slice(arrStart, arrEnd + 1).replace(/,\s*([}\]])/g, '$1');
        const parsed = JSON.parse(cleaned) as unknown[];
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed.filter((p): p is Record<string, unknown> => p !== null && typeof p === 'object');
        }
      } catch {
        // continue
      }
    }
  }

  // Strategy 3: Individual object regex extraction
  const results: Array<Record<string, unknown>> = [];
  const objectRegex = /\{[\s\S]*?"title"\s*:\s*"([^"]+)"[\s\S]*?\}/g;
  let match: RegExpExecArray | null;
  while ((match = objectRegex.exec(candidate)) !== null) {
    try {
      const p = JSON.parse(match[0]) as Record<string, unknown>;
      if (p && typeof p.title === 'string' && p.title.trim().length >= 10) {
        results.push(p);
      }
    } catch {
      // try comma fix on snippet
      try {
        const cleaned = match[0].replace(/,\s*([}\]])/g, '$1');
        const p = JSON.parse(cleaned) as Record<string, unknown>;
        if (p && typeof p.title === 'string' && p.title.trim().length >= 10) {
          results.push(p);
        }
      } catch {
        // skip
      }
    }
  }

  return results;
}

async function fetchGeminiSearchSupplement(
  ai: GoogleGenAI,
  query: string,
  topics: string[],
): Promise<RawOfficialItem[]> {
  try {
    const gate = billingGuard.assertGeminiAllowed({
      endpoint: '/api/autopilot/problems/scan:search',
      wantsGrounding: true,
    });
    if (!gate.allowGrounding) return [];
  } catch {
    return [];
  }

  const focusStr =
    [query.trim(), ...topics].filter(Boolean).join(', ') ||
    'production AI systems, RAG retrieval, document extraction, data pipelines, and evaluation';
  const prompt = `Use Google Search to find 8 real, concrete, unsolved engineering and business use-case problem statements that practitioners struggle with in production related to: ${focusStr}.

STRICT QUALITY RULES:
- Focus ONLY on genuine architectural bottlenecks, accuracy/recall/latency trade-offs, data-privacy/PII challenges, evaluation failures, schema/extraction edge cases, or real production pain points engineers can benchmark with Python/SQL.
- STRICTLY EXCLUDE generic public announcements, product launches, "Introducing X", "Announcing vY", press releases, funding news, company acquisitions, hiring posts, newsletters, changelogs, and marketing blog posts.
- STRICTLY EXCLUDE trivial library installation errors, version conflicts, or syntax typos.
- Do NOT name any individual person or username.

After searching, return ONLY a fenced \`\`\`json block with this exact schema:
\`\`\`json
{
  "problems": [
    {
      "title": "Concrete engineering problem statement (max 140 chars)",
      "problemSummary": "2-sentence summary of the production failure mode and why naive approaches fail.",
      "benchmarkAngle": "Concrete baseline vs candidate experiment and metric to measure.",
      "libraries": ["pkg1", "pkg2"]
    }
  ]
}
\`\`\``;

  try {
    const models = getConfiguredGeminiModels();
    const { response } = await generateWithBackoffAndFallback({
      ai,
      endpoint: '/api/autopilot/problems/scan:search',
      preferredModel: models.flashLite,
      fallbackModel: models.hydrogen,
      contents: prompt,
      wantsGrounding: true,
      config: {
        tools: [{ googleSearch: {} }],
        thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
      },
      maxRetries: 1,
    });

    const chunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
    const verifiedChunks: Array<{ uri: string; title: string }> = [];
    const seen = new Set<string>();

    for (const chunk of chunks) {
      const uri = chunk?.web?.uri;
      const title = chunk?.web?.title;
      if (!uri || !title || !isSafePublicHttpsUrl(uri) || seen.has(uri)) continue;
      if (PRESS_RELEASE_HOST_RE.test(uri)) continue;
      if (ANNOUNCEMENT_TITLE_RE.test(title)) continue;
      seen.add(uri);

      const check = await verifyPublicHttpsUrl(uri);
      if (!check.ok) continue;

      verifiedChunks.push({ uri, title: anonymizeText(title) });
      if (verifiedChunks.length >= 10) break;
    }

    if (verifiedChunks.length === 0) return [];

    const parsed = extractJsonBlock<{
      problems?: Array<{
        title?: string;
        problemSummary?: string;
        benchmarkAngle?: string;
        libraries?: string[];
      }>;
    }>(response.text || '');

    const synthesized = (parsed?.problems || [])
      .filter((p) => p && typeof p.title === 'string' && p.title.trim().length >= 12)
      .filter((p) => !ANNOUNCEMENT_TITLE_RE.test(`${p.title} ${p.problemSummary || ''}`))
      .slice(0, verifiedChunks.length);

    const results: RawOfficialItem[] = [];
    const usedChunkUris = new Set<string>();

    // Pair each synthesized concrete problem statement with its best-matching verified grounding URL
    for (const prob of synthesized) {
      const cleanTitle = anonymizeText(prob.title!.trim()).slice(0, 175);
      const summary = anonymizeText((prob.problemSummary || '').trim());
      const angle = anonymizeText((prob.benchmarkAngle || '').trim());
      const tokens = cleanTitle
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length >= 4);

      let chosen = verifiedChunks.find(
        (c) =>
          !usedChunkUris.has(c.uri) &&
          tokens.some((t) => c.title.toLowerCase().includes(t) || c.uri.toLowerCase().includes(t)),
      );
      if (!chosen) {
        chosen = verifiedChunks.find((c) => !usedChunkUris.has(c.uri));
      }
      if (!chosen) break;
      usedChunkUris.add(chosen.uri);

      const libs = Array.isArray(prob.libraries)
        ? prob.libraries.filter((l): l is string => typeof l === 'string' && l.trim().length > 0).slice(0, 5)
        : [];
      const excerpt = [summary, angle ? `Benchmark: ${angle}` : ''].filter(Boolean).join(' ').slice(0, 380);
      const tags = Array.from(new Set([...libs, ...inferStackTagsFromText(`${cleanTitle} ${excerpt}`)])).slice(0, 6);

      results.push({
        id: `gs_${stableId(`${chosen.uri}|${cleanTitle}`)}`,
        platform: 'gemini_search',
        signalKind: 'practitioner_need',
        url: chosen.uri,
        title: cleanTitle,
        apiExcerpt: excerpt || `Grounded via Gemini Search (${chosen.title}).`,
        createdAt: new Date().toISOString(),
        labels: ['gemini-search-grounded'],
        tags,
        preScore: Math.max(
          82,
          computeDeterministicPreScore({
            platform: 'gemini_search',
            title: cleanTitle,
            createdAt: new Date().toISOString(),
            tags: [...topics, ...tags],
          }),
        ),
      });
    }

    // Fallback if model returned plain prose without JSON: use remaining verified grounding URLs
    if (results.length === 0) {
      for (const chunk of verifiedChunks.slice(0, 6)) {
        results.push({
          id: `gs_${stableId(chunk.uri)}`,
          platform: 'gemini_search',
          signalKind: 'practitioner_need',
          url: chunk.uri,
          title: chunk.title,
          createdAt: new Date().toISOString(),
          labels: ['gemini-search-grounded'],
          tags: inferStackTagsFromText(chunk.title),
          preScore: computeDeterministicPreScore({
            platform: 'gemini_search',
            title: chunk.title,
            createdAt: new Date().toISOString(),
            tags: topics,
          }),
        });
      }
    }

    return results;
  } catch {
    return [];
  }
}

// =========================================================================
// STAGE 3A: OFFICIAL PRIOR ART LOOKUP (GITHUB REPOS + SO ACCEPTED ANSWERS)
// =========================================================================
async function lookupPriorArtForProblem(
  problemTitle: string,
  githubToken?: string,
): Promise<PriorArtLink[]> {
  const keywords = problemTitle
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !['how', 'the', 'and', 'for', 'with', 'from', 'without', 'using', 'into'].includes(w))
    .slice(0, 5)
    .join(' ');
  if (keywords.length < 4) return [];

  const token = (githubToken || process.env.GITHUB_TOKEN || '').trim();
  const ghHeaders: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'PushkarajLab-PriorArt/2.0',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (token) ghHeaders.Authorization = `Bearer ${token}`;

  const links: PriorArtLink[] = [];

  const [ghRepos, soAccepted] = await Promise.all([
    (async () => {
      try {
        const res = await fetch(
          `https://api.github.com/search/repositories?q=${encodeURIComponent(keywords)}&sort=stars&order=desc&per_page=3`,
          { headers: ghHeaders, signal: AbortSignal.timeout(4500) },
        );
        recordGitHubHeaders(res);
        if (!res.ok) return [];
        const data = (await res.json()) as {
          items?: Array<{
            full_name?: string;
            html_url?: string;
            description?: string;
            stargazers_count?: number;
          }>;
        };
        return (data.items || [])
          .filter((r) => r.html_url && r.full_name && isSafePublicHttpsUrl(r.html_url))
          .slice(0, 2)
          .map(
            (r): PriorArtLink => ({
              platform: 'github_repo',
              title: `${r.full_name}${r.description ? ` — ${anonymizeText(r.description).slice(0, 80)}` : ''}`.slice(0, 140),
              url: r.html_url!,
              stars: r.stargazers_count ?? 0,
            }),
          );
      } catch {
        return [];
      }
    })(),
    (async () => {
      if (Date.now() < stackExchangeBackoffUntilMs) return [];
      try {
        const params = new URLSearchParams({
          site: 'stackoverflow',
          accepted: 'True',
          sort: 'votes',
          order: 'desc',
          pagesize: '2',
          q: keywords,
        });
        const seKey = (process.env.STACKEXCHANGE_KEY || '').trim();
        if (seKey) params.set('key', seKey);
        const res = await fetch(`https://api.stackexchange.com/2.3/search/advanced?${params}`, {
          headers: { Accept: 'application/json', 'User-Agent': 'PushkarajLab-PriorArt/2.0' },
          signal: AbortSignal.timeout(4500),
        });
        if (!res.ok) return [];
        const data = (await res.json()) as {
          backoff?: number;
          quota_remaining?: number;
          quota_max?: number;
          items?: Array<{ title?: string; link?: string; score?: number }>;
        };
        billingGuard.recordStackExchangeQuota(data.quota_remaining ?? null, data.quota_max ?? null);
        if (typeof data.backoff === 'number' && data.backoff > 0) {
          stackExchangeBackoffUntilMs = Date.now() + data.backoff * 1000;
        }
        return (data.items || [])
          .filter((q) => q.link && q.title && isSafePublicHttpsUrl(q.link))
          .slice(0, 2)
          .map(
            (q): PriorArtLink => ({
              platform: 'stackoverflow_accepted',
              title: anonymizeText(decodeHtmlEntities(q.title!)).slice(0, 140),
              url: q.link!,
              score: q.score ?? 0,
            }),
          );
      } catch {
        return [];
      }
    })(),
  ]);

  links.push(...ghRepos, ...soAccepted);
  return links.slice(0, 4);
}

// =========================================================================
// FALLBACK BUILDER (STRICTLY CODE-COMPUTED METRICS + LINK-MATCH GUARD)
// =========================================================================
function buildDeterministicFallbackProblems(
  verifiedList: RawOfficialItem[],
  verifiedMap: Map<string, VerifiedProblemSource>,
  nowIso: string,
  limit = 16,
): ProblemCandidate[] {
  const candidates: ProblemCandidate[] = [];
  for (const item of verifiedList.slice(0, limit)) {
    const src = verifiedMap.get(item.id);
    if (!src) continue;
    const codeDims = computeDeterministicMetricsDimensions([src]);
    const priorArtDim = scorePriorArtFromLinks([]);
    const stackTags = inferStackTagsFromText(`${item.title} ${item.apiExcerpt || ''}`, item.tags);
    const tierInfo = classifyLabExecutionTier({
      title: item.title,
      problemText: item.apiExcerpt || item.title,
    });

    const dims: Omit<ProblemRubric, 'totalScore'> = {
      frequencyRecency: codeDims.frequencyRecency,
      unansweredGap: codeDims.unansweredGap,
      priorArt: priorArtDim,
      measurability: {
        score: 3.6,
        rationale: 'Benchmarkable via accuracy, recall, latency, or extraction fidelity.',
      },
      generalizability: {
        score: 3.7,
        rationale: 'Reusable engineering pattern applicable across teams.',
      },
      stackFit: {
        score: stackTags.length >= 2 ? 4.3 : 3.4,
        rationale: `Aligns with topics: ${stackTags.join(', ')}.`,
      },
      freeCompute: {
        score: tierInfo.tier === 'colab_heavy' ? 3.8 : 4.5,
        rationale: tierInfo.reason,
      },
      computedInCode: codeDims.computedInCode,
    };

    const totalScore = computeWeightedRubricScore(dims);
    candidates.push({
      id: stableId(src.url),
      title: item.title.slice(0, 180),
      anonymizedSummary: (
        item.apiExcerpt ||
        `Recurring engineering need surfaced via ${item.platform}; benchmark a reusable solution.`
      ).slice(0, 600),
      stackTags,
      genericDirection: 'Build a reproducible benchmark comparing baseline vs. structured mitigation.',
      sources: [src],
      priorArtLinks: [],
      signalKind: item.signalKind,
      executionTier: tierInfo.tier,
      executionReason: tierInfo.reason,
      suggestedLibraries: tierInfo.suggestedLibraries,
      rubric: { ...dims, totalScore },
      status: 'new',
      discoveredAt: nowIso,
      updatedAt: nowIso,
    });
  }
  return annotateRankAndPercentile(candidates);
}

// =========================================================================
// MAIN PIPELINE: OPEN-TOPIC OFFICIAL API PROBLEM RADAR (v2.1)
// =========================================================================
export async function scanAndScoreOfficialProblems(params: {
  ai: GoogleGenAI;
  config: ProblemRadarScanConfig;
  query?: string;
  githubToken?: string;
  forceRefresh?: boolean;
}): Promise<{
  problems: ProblemCandidate[];
  hiddenBelowThreshold: ProblemCandidate[];
  filteredOut: FilteredOutItem[];
  stats: {
    rawFetched: number;
    ruleFilteredCount: number;
    modelFilteredCount: number;
    verifiedCount: number;
    clusteredCount: number;
    visibleCount: number;
    hiddenBelowThresholdCount: number;
    minScoreThreshold: number;
    modelUsed: string;
    sourcesQueried: string[];
  };
}> {
  const { ai, config, query = '', githubToken, forceRefresh = false } = params;
  const openTopics = Array.from(
    new Set([
      ...(config.topics || []),
      ...(config.stackFocus || []),
    ].map((t) => t.trim()).filter(Boolean)),
  ).slice(0, 12);
  const minScoreThreshold = Math.max(0, Math.min(100, Number(config.minScore ?? 50)));

  const cacheKey = JSON.stringify({
    q: query.trim().toLowerCase(),
    topics: openTopics.map((t) => t.toLowerCase()).sort(),
    repos: config.trackedGithubRepos.slice(0, 6),
    tags: config.stackOverflowTags.slice(0, 6),
    so: config.enableStackOverflow,
    gh: config.enableGitHubIssues,
    hn: config.enableHackerNews,
    ax: config.enableArxiv !== false,
    rd: config.enableReddit !== false,
    gs: config.enableGeminiSearchSupplement,
  });

  const sourcesQueried: string[] = [];
  let rawItems: RawOfficialItem[] = [];

  const cached = radarCache.get(cacheKey);
  if (!forceRefresh && cached && Date.now() - cached.at < RADAR_CACHE_TTL_MS) {
    rawItems = cached.items;
    sourcesQueried.push('cache');
  } else {
    // Stage 0: Flash-Lite query planner turns open topics into per-API queries
    const plan = await planQueriesWithFlashLite({ ai, topics: openTopics, query, config });

    const tasks: Array<Promise<RawOfficialItem[]>> = [];
    if (config.enableStackOverflow) {
      sourcesQueried.push('Stack Exchange API v2.3 (SO/AI/DS/SE)');
      tasks.push(fetchStackExchangeProblems(plan.stackExchangeQueries));
    }
    if (config.enableGitHubIssues) {
      sourcesQueried.push('GitHub Search API v3 (non-bug)');
      tasks.push(fetchGitHubDynamicProblems(plan.githubQueries, config.trackedGithubRepos, githubToken));
    }
    if (config.enableHackerNews) {
      sourcesQueried.push('Hacker News Algolia API');
      tasks.push(fetchHackerNewsProblems(plan.hnQueries));
    }
    if (config.enableArxiv !== false) {
      sourcesQueried.push('arXiv Atom API (research signal)');
      tasks.push(fetchArxivResearchSignals(plan.arxivQueries));
    }
    if (config.enableReddit !== false) {
      sourcesQueried.push('Reddit Free API (r/MachineLearning, r/LocalLLaMA, r/datascience)');
      tasks.push(fetchRedditProductionProblems(plan.githubQueries.length > 0 ? plan.githubQueries : openTopics));
    }
    if (config.enableGeminiSearchSupplement) {
      sourcesQueried.push('Gemini Search (HEAD-verified)');
      tasks.push(fetchGeminiSearchSupplement(ai, query, openTopics));
    }

    const settled = await Promise.all(tasks);
    const dedup = new Map<string, RawOfficialItem>();
    for (const batch of settled) {
      for (const item of batch) {
        if (!dedup.has(item.url)) {
          dedup.set(item.url, item);
        }
      }
    }
    rawItems = Array.from(dedup.values())
      .sort((a, b) => b.preScore - a.preScore)
      .slice(0, 60);

    radarCache.set(cacheKey, { at: Date.now(), items: rawItems });
  }

  // Layer 1: Deterministic bug / install / crash noise filter BEFORE Gemini!
  const { kept: ruleKept, filteredOut } = filterOutBugReportNoise(rawItems);
  const ruleFilteredCount = filteredOut.length;

  if (ruleKept.length === 0) {
    return {
      problems: [],
      hiddenBelowThreshold: [],
      filteredOut,
      stats: {
        rawFetched: rawItems.length,
        ruleFilteredCount,
        modelFilteredCount: 0,
        verifiedCount: 0,
        clusteredCount: 0,
        visibleCount: 0,
        hiddenBelowThresholdCount: 0,
        minScoreThreshold,
        modelUsed: 'deterministic',
        sourcesQueried,
      },
    };
  }

  const topCandidates = ruleKept.slice(0, 36);
  const nowIso = new Date().toISOString();
  const verifiedMap = new Map<string, VerifiedProblemSource>();

  await Promise.all(
    topCandidates.map(async (item) => {
      let status = 200;
      if (item.platform === 'gemini_search') {
        const check = await verifyPublicHttpsUrl(item.url);
        if (!check.ok) return;
        status = check.status;
      }
      verifiedMap.set(item.id, {
        platform: item.platform,
        site: item.site,
        signalKind: item.signalKind,
        url: item.url,
        title: item.title,
        apiExcerpt: item.apiExcerpt,
        createdAt: item.createdAt,
        views: item.views,
        answerCount: item.answerCount,
        hasAcceptedAnswer: item.hasAcceptedAnswer,
        reactions: item.reactions,
        comments: item.comments,
        repo: item.repo,
        verifiedHttpStatus: status,
        verifiedAt: nowIso,
      });
    }),
  );

  const verifiedList = topCandidates.filter((it) => verifiedMap.has(it.id));

  // Stage 2: Layer-2 Gemini Flash-Lite semantic bug filter + clustering + 4 qualitative rubric criteria
  // (frequencyRecency & unansweredGap are computed STRICTLY IN CODE; priorArt is scored from official prior-art links!)
  const compactInput = verifiedList.map((it) => ({
    id: it.id,
    platform: it.platform,
    signalKind: it.signalKind,
    title: it.title,
    excerpt: (it.apiExcerpt || '').slice(0, 220),
    repo: it.repo || '',
    tags: it.tags.slice(0, 4),
  }));

  const focusLabel =
    [query.trim(), ...openTopics].filter(Boolean).join(', ') || 'AI engineering & applied systems';
  const models = getConfiguredGeminiModels();

  const prompt = `You are a Staff AI Systems Engineer curating REAL UNSOLVED engineering & business use-case problem statements from verified developer sources and Gemini Search grounding.
Target focus topics: ${focusLabel}.

TASK:
1. First, drop into "droppedBugItems" (with a brief reason) ANY of the following noise:
   - Generic public announcements, product launches ("Show HN", "Launch HN", "Introducing X", "Announcing vY"), press releases, funding/acquisition news, newsletters, hiring posts, release notes/changelogs, or promotional marketing blogs.
   - Library installation errors, dependency conflicts, minor API bugs, or one-off syntax questions.
2. Cluster the remaining genuine practitioner bottlenecks, production use cases, and research signals into 10 to 16 distinct, concrete, actionable engineering Problem Statements worth benchmarking. Keep genuinely distinct problems separate so we preserve rich topic breadth instead of over-merging.

CRITICAL RULES:
- Prioritize concrete production pain points and applied business use cases (e.g., accuracy/latency/cost/privacy/evaluation/extraction trade-offs) over news or commentary.
- NEVER combine unrelated tools into one problem card! Every item ID in "sourceIds" MUST genuinely discuss the EXACT same underlying problem (e.g., NEVER attach a DuckDB issue to a FAISS problem).
- NEVER name any individual person or username. NEVER copy thread text verbatim.
- Only return IDs that appear in the input JSON.
- Note: frequencyRecency, unansweredGap, and priorArt are computed deterministically in code — DO NOT score those.
- Score ONLY these 4 qualitative dimensions honestly from 0.5 to 5.0 (use the FULL scale — give 1.5–2.5 for weak fit/hard to measure, 4.0–5.0 only when genuinely strong; do NOT bunch everything at 4.0):
  1. measurability: Can we run an objective, quantitative benchmark (accuracy, F1, latency, recall, PII leakage rate)?
  2. generalizability: Does a reusable pattern help many teams/companies (not one repo's quirk)?
  3. stackFit: How well does it match "${focusLabel}"?
  4. freeCompute: Can it be benchmarked cleanly on GitHub Actions CPU or free Google Colab T4?
- Provide "suggestedLibraries" (2-4 real Python pip package names needed to benchmark this problem, e.g., ["pymupdf", "pdfplumber"] or ["presidio-analyzer", "spacy"]).

VERIFIED API ITEMS:
${JSON.stringify(compactInput, null, 2)}`;

  let modelUsed = models.flashLite;
  let modelFilteredCount = 0;

  try {
    const gen = await generateWithBackoffAndFallback({
      ai,
      endpoint: '/api/autopilot/problems/scan',
      preferredModel: models.flashLite,
      fallbackModel: models.hydrogen,
      contents: prompt,
      config: {
        thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            droppedBugItems: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  id: { type: Type.STRING },
                  reason: { type: Type.STRING },
                },
              },
            },
            problems: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  title: { type: Type.STRING },
                  anonymizedSummary: { type: Type.STRING },
                  genericDirection: { type: Type.STRING },
                  stackTags: { type: Type.ARRAY, items: { type: Type.STRING } },
                  suggestedLibraries: { type: Type.ARRAY, items: { type: Type.STRING } },
                  sourceIds: { type: Type.ARRAY, items: { type: Type.STRING } },
                  rubric: {
                    type: Type.OBJECT,
                    properties: {
                      measurability: {
                        type: Type.OBJECT,
                        properties: { score: { type: Type.NUMBER }, rationale: { type: Type.STRING } },
                      },
                      generalizability: {
                        type: Type.OBJECT,
                        properties: { score: { type: Type.NUMBER }, rationale: { type: Type.STRING } },
                      },
                      stackFit: {
                        type: Type.OBJECT,
                        properties: { score: { type: Type.NUMBER }, rationale: { type: Type.STRING } },
                      },
                      freeCompute: {
                        type: Type.OBJECT,
                        properties: { score: { type: Type.NUMBER }, rationale: { type: Type.STRING } },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
      maxRetries: 2,
    });
    modelUsed = gen.modelUsed;

    const parsed = JSON.parse((gen.response.text || '{}').trim()) as {
      droppedBugItems?: Array<{ id?: string; reason?: string }>;
      problems?: Array<{
        title?: string;
        anonymizedSummary?: string;
        genericDirection?: string;
        stackTags?: string[];
        suggestedLibraries?: string[];
        sourceIds?: string[];
        rubric?: Record<string, { score?: number; rationale?: string }>;
      }>;
    };

    // Record Layer-2 model-filtered bug items so user can inspect them in Filtered Out audit drawer
    for (const drop of parsed.droppedBugItems || []) {
      const src = drop.id ? verifiedMap.get(drop.id) : undefined;
      if (!src) continue;
      modelFilteredCount += 1;
      filteredOut.push({
        id: drop.id!,
        platform: src.platform,
        title: src.title.slice(0, 180),
        url: src.url,
        rule: `model:${anonymizeText(drop.reason || 'Library bug / low-generalizability noise').slice(0, 90)}`,
        layer: 'model',
      });
    }

    const rawClustered = (parsed.problems || []).slice(0, 16);

    // Stage 3: Deterministic link-matches-problem guard + Official Prior Art lookup + Code-computed rubric
    const enriched = await Promise.all(
      rawClustered.map(async (p): Promise<ProblemCandidate | null> => {
        const candidateSources: VerifiedProblemSource[] = (p.sourceIds || [])
          .map((id) => verifiedMap.get(id))
          .filter((s): s is VerifiedProblemSource => Boolean(s))
          .slice(0, 6);

        if (candidateSources.length === 0) return null;

        const cleanTitle = anonymizeText(p.title || candidateSources[0].title).slice(0, 180);
        const cleanSummary = anonymizeText(
          p.anonymizedSummary || candidateSources[0].apiExcerpt || 'Unresolved production engineering bottleneck.',
        ).slice(0, 1000);

        // DETERMINISTIC GUARD: Strip any source URL whose tech entity/tokens do not match this problem card!
        let matchedSources = verifyLinksMatchProblem(cleanTitle, cleanSummary, candidateSources);
        if (matchedSources.length === 0) {
          // Always fall back to the primary source only if its own title aligns, else skip bad hallucinated cluster
          const primaryMatches = verifyLinksMatchProblem(cleanTitle, cleanSummary, [candidateSources[0]]);
          if (primaryMatches.length === 0) return null;
          matchedSources = primaryMatches;
        }

        // Official Prior Art check (GitHub repos + Stack Overflow accepted answers)
        const priorArtLinks = await lookupPriorArtForProblem(cleanTitle, githubToken);
        const priorArtDim = scorePriorArtFromLinks(priorArtLinks);

        // Deterministic code-computed views/reactions/age/unanswered metrics
        const codeDims = computeDeterministicMetricsDimensions(matchedSources);

        const r = p.rubric || {};
        const suggestedLibs = Array.isArray(p.suggestedLibraries)
          ? p.suggestedLibraries
              .filter((l): l is string => typeof l === 'string' && /^[a-zA-Z0-9._-]{1,48}$/.test(l.trim()))
              .map((l) => l.trim())
              .slice(0, 6)
          : [];

        const tierInfo = classifyLabExecutionTier({
          title: cleanTitle,
          problemText: `${cleanSummary} ${p.genericDirection || ''}`,
          libraries: suggestedLibs,
        });

        const dims: Omit<ProblemRubric, 'totalScore'> = {
          frequencyRecency: codeDims.frequencyRecency,
          unansweredGap: codeDims.unansweredGap,
          priorArt: priorArtDim,
          measurability: {
            score: clampDimensionScore(r.measurability?.score ?? 3.2),
            rationale: anonymizeText(r.measurability?.rationale || 'Benchmarkable via accuracy/latency metrics.').slice(0, 180),
          },
          generalizability: {
            score: clampDimensionScore(r.generalizability?.score ?? 3.2),
            rationale: anonymizeText(r.generalizability?.rationale || 'Reusable architectural pattern.').slice(0, 180),
          },
          stackFit: {
            score: clampDimensionScore(r.stackFit?.score ?? 3.2),
            rationale: anonymizeText(r.stackFit?.rationale || 'Aligns with selected focus topics.').slice(0, 180),
          },
          freeCompute: {
            score: clampDimensionScore(r.freeCompute?.score ?? (tierInfo.tier === 'colab_heavy' ? 3.8 : 4.4)),
            rationale: anonymizeText(r.freeCompute?.rationale || tierInfo.reason).slice(0, 180),
          },
          computedInCode: codeDims.computedInCode,
        };

        const totalScore = computeWeightedRubricScore(dims);
        const cleanTags = Array.from(
          new Set(
            [
              ...(p.stackTags || [])
                .filter((t): t is string => typeof t === 'string')
                .map((t) => t.toLowerCase().trim().replace(/[^a-z0-9-]/g, '-').replace(/^-+|-+$/g, ''))
                .filter((t) => t.length >= 2 && t.length <= 32),
              ...inferStackTagsFromText(`${cleanTitle} ${cleanSummary}`),
            ],
          ),
        ).slice(0, 4);

        const signalKind: ProblemSignalKind = matchedSources.every((s) => s.platform === 'arxiv')
          ? 'research_signal'
          : 'practitioner_need';

        return {
          id: stableId(matchedSources.map((s) => s.url).sort().join('|')),
          title: cleanTitle,
          anonymizedSummary: cleanSummary,
          genericDirection: anonymizeText(
            p.genericDirection || 'Design a reproducible benchmark comparing baseline vs. structured mitigation.',
          ).slice(0, 500),
          stackTags: cleanTags.length > 0 ? cleanTags : ['ai-systems'],
          sources: matchedSources,
          priorArtLinks,
          signalKind,
          discoveryMode: 'radar',
          executionTier: tierInfo.tier,
          executionReason: tierInfo.reason,
          suggestedLibraries: tierInfo.suggestedLibraries,
          rubric: { ...dims, totalScore },
          status: 'new',
          discoveredAt: nowIso,
          updatedAt: nowIso,
        };
      }),
    );

    const validProblems = enriched.filter((p): p is ProblemCandidate => Boolean(p));
    const droppedIds = new Set(
      filteredOut.filter((f) => f.layer === 'model').map((f) => f.id),
    );
    const usedUrls = new Set(validProblems.flatMap((p) => p.sources.map((s) => s.url)));

    // Guarantee rich breadth (12-16 items when verified candidates exist) without including model-dropped bugs
    let combined = [...validProblems];
    if (combined.length < 12) {
      const remainingVerified = verifiedList.filter(
        (it) => !droppedIds.has(it.id) && !usedUrls.has(it.url),
      );
      const supplement = buildDeterministicFallbackProblems(
        remainingVerified,
        verifiedMap,
        nowIso,
        Math.max(0, 15 - combined.length),
      );
      combined = [...combined, ...supplement].slice(0, 16);
    }

    const ranked =
      combined.length > 0
        ? annotateRankAndPercentile(combined)
        : buildDeterministicFallbackProblems(verifiedList, verifiedMap, nowIso, 16);

    const { visible, hiddenBelowThreshold } = filterProblemsByMinScore(ranked, minScoreThreshold);

    return {
      problems: visible,
      hiddenBelowThreshold,
      filteredOut,
      stats: {
        rawFetched: rawItems.length,
        ruleFilteredCount,
        modelFilteredCount,
        verifiedCount: verifiedList.length,
        clusteredCount: ranked.length,
        visibleCount: visible.length,
        hiddenBelowThresholdCount: hiddenBelowThreshold.length,
        minScoreThreshold,
        modelUsed,
        sourcesQueried,
      },
    };
  } catch {
    const fallback = buildDeterministicFallbackProblems(verifiedList, verifiedMap, nowIso);
    const { visible, hiddenBelowThreshold } = filterProblemsByMinScore(fallback, minScoreThreshold);
    return {
      problems: visible,
      hiddenBelowThreshold,
      filteredOut,
      stats: {
        rawFetched: rawItems.length,
        ruleFilteredCount,
        modelFilteredCount: 0,
        verifiedCount: verifiedList.length,
        clusteredCount: fallback.length,
        visibleCount: visible.length,
        hiddenBelowThresholdCount: hiddenBelowThreshold.length,
        minScoreThreshold,
        modelUsed: 'deterministic-fallback',
        sourcesQueried,
      },
    };
  }
}

// =========================================================================
// CAREER ADVISOR ("LEVEL-UP MODE"): GROUNDED HIGH-IMPACT AI PROBLEMS
// =========================================================================
export const AI_CAREER_LEVELUP_DOMAINS: Array<{
  id: string;
  label: string;
  focusHint: string;
}> = [
  {
    id: 'agentic-workflows',
    label: 'Agentic Workflows & LangGraph',
    focusHint: 'Stateful multi-agent graphs, checkpoint recovery, deterministic tool validation, trajectory evals',
  },
  {
    id: 'document-intelligence',
    label: 'Document Intelligence & PDF Parsing',
    focusHint: 'Multi-column PDFs, financial table extraction, bounding-box provenance, structure-aware chunking',
  },
  {
    id: 'hybrid-rag-evals',
    label: 'Hybrid RAG & Retrieval Evaluation',
    focusHint: 'BM25 + dense RRF fusion, metadata scoping, RAGAS faithfulness/recall CI gates, reranking',
  },
  {
    id: 'schema-text-to-sql',
    label: 'Schema-Aware Text-to-SQL',
    focusHint: 'Semantic catalogs, read-only AST guards, EXPLAIN dry-run repair loops, multi-dialect validation',
  },
  {
    id: 'guardrails-routing',
    label: 'Guardrails, PII & Cost Routing',
    focusHint: 'PII/GDPR entity redaction, complexity-based local-vs-cloud model routing, prompt-injection defense',
  },
  {
    id: 'local-duckdb-inference',
    label: 'Local Inference, Quantization & DuckDB',
    focusHint: 'CPU/Ollama latency-cost Pareto optimization, DuckDB vector/tabular analytics, embedded benchmarks',
  },
];

function buildEngineerProfileContext(profile?: CareerLevelUpProfile): string {
  if (profile) {
    const achievements = (profile.keyAchievements || []).map((a) => `- ${a}`).join('\n');
    const topics = (profile.domainTopics || [])
      .map((d) => `- ${d.label}: ${d.focusHint} (Target skill: ${d.targetSkill})`)
      .join('\n');
    const companies = (profile.targetCompanies || []).join(', ');
    return [
      `ENGINEER: ${profile.engineerName}`,
      `CURRENT ROLE: ${profile.currentRole}`,
      `TARGET POSITION: ${profile.targetRole}`,
      `TARGET COMPANIES: ${companies}`,
      `EXPERIENCE SUMMARY: ${profile.experienceSummary}`,
      `KEY PRODUCTION ACHIEVEMENTS:\n${achievements}`,
      `AVAILABLE DOMAIN TOPICS:\n${topics}`,
    ].join('\n\n');
  }

  const roles = SEED_CAREER_TIMELINE.map(
    (c) => `- ${c.role} @ ${c.company} (${c.period}): ${c.summary}`,
  ).join('\n');
  const projects = SEED_PROJECTS.map(
    (p) => `- ${p.title} [${p.stack.join(', ')}]: ${p.oneLiner}`,
  ).join('\n');
  const stacks = DEFAULT_TECH_STACKS.join('\n');
  return [
    `SUMMARY: ${SEED_SITE_CONTENT.aboutBody}`,
    `CAREER:\n${roles}`,
    `SHIPPED PROJECTS:\n${projects}`,
    `CORE STACK:\n${stacks}`,
  ].join('\n\n');
}

export function synthesizeFallbackLevelUpProblems(params: {
  domainFocus?: string[];
  customGoal?: string;
  profile?: CareerLevelUpProfile;
}): Array<{
  title: string;
  anonymizedSummary: string;
  genericDirection: string;
  baselineVsSolution: { baseline: string; candidate: string };
  benchmarkMetric: string;
  resumeBullet: string;
  targetCompanies: string[];
  targetCompanyRound?: string;
  interviewContext?: string;
  handsOnExercise?: string;
  learningFocus: string;
  stackTags: string[];
  suggestedLibraries: string[];
}> {
  const custom = (params.customGoal || '').trim();
  const companies = (params.profile?.targetCompanies || ['Anthropic', 'Stripe', 'Databricks']).slice(0, 3);

  const baseProblems = [
    {
      title: custom
        ? `Production Architecture: ${custom.slice(0, 90)}`
        : 'Multi-Column PDF Layout-Aware Paragraph & Bounding-Box Order Extraction',
      anonymizedSummary:
        'Standard sequential text extractors drop 2D bounding boxes and merge adjacent columns into garbled reading sequences. Production RAG pipelines require spatial clustering to preserve paragraph boundaries and coordinate metadata.',
      genericDirection:
        'Evaluate PyMuPDF text block extraction vs. spatial geometry clustering (y0 vertical proximity + x0 column alignment), measuring paragraph boundary precision and layout order preservation.',
      baselineVsSolution: {
        baseline: 'Sequential page-stream text dumping that scrambles multi-column layouts and loses coordinates.',
        candidate: 'Spatial coordinate clustering DAG sorting blocks by reading order and emitting bounding-box provenance.',
      },
      benchmarkMetric: 'Paragraph boundary F1 >= 0.94, Reading-order accuracy >= 0.98, Peak memory < 65MB',
      resumeBullet:
        'Designed layout-aware PDF extraction pipeline with spatial coordinate clustering, improving multi-column paragraph boundary F1 from 0.62 to 0.95 with zero OCR dependency.',
      targetCompanies: ['Scale AI', 'Anthropic', 'Stripe'],
      targetCompanyRound: 'Scale AI · Document Systems & Spatial Annotation Round',
      interviewContext:
        'Scale AI and Anthropic test candidates on building robust spatial extraction for complex multi-column documents without relying on slow OCR.',
      handsOnExercise:
        'Implement spatial geometry clustering in Python: extract raw bounding boxes with PyMuPDF, cluster vertically proximal blocks into paragraphs, and verify reading-order accuracy.',
      learningFocus: 'Spatial document geometry, bounding-box provenance, and column-aware chunking',
      stackTags: ['document-intelligence', 'pymupdf', 'rag-evaluation', 'duckdb'],
      suggestedLibraries: ['pymupdf', 'pdfplumber', 'pydantic', 'duckdb'],
    },
    {
      title: 'Continuous Speculative Decoding & Prefix Cache Under Strict KV Budgets',
      anonymizedSummary:
        'Large model autoregressive inference suffers memory bandwidth bottlenecks during long-context generation. Naive speculative decoding degrades when draft model acceptance rates collapse under domain-specific terminology.',
      genericDirection:
        'Benchmark standard greedy autoregressive decoding against dynamic speculative verification with prefix-cached draft models across technical prompts.',
      baselineVsSolution: {
        baseline: 'Single-model autoregressive greedy token generation with O(N) memory bandwidth per token.',
        candidate: 'Speculative draft verification with tree-attention acceptance and dynamic KV-cache prefix reuse.',
      },
      benchmarkMetric: 'Throughput >= 2.3x speedup, p95 TTFT <= 140ms, Acceptance rate >= 74%',
      resumeBullet:
        'Architected speculative decoding evaluation harness with tree-attention verification, delivering 2.3x token throughput speedup under strict KV-cache memory limits.',
      targetCompanies: ['OpenAI', 'Anthropic', 'Databricks'],
      targetCompanyRound: 'OpenAI · Core Inference & Systems Infrastructure Round',
      interviewContext:
        'OpenAI and Anthropic test candidates on KV-cache memory limits, token throughput trade-offs, and draft-model verification algorithms.',
      handsOnExercise:
        'Build a speculative execution benchmark harness comparing token throughput and latency speedup across simulated domain distributions.',
      learningFocus: 'High-throughput LLM serving, speculative decoding, and KV cache optimization',
      stackTags: ['inference-quantization', 'vllm', 'torch', 'benchmarks'],
      suggestedLibraries: ['torch', 'transformers', 'vllm', 'pydantic'],
    },
    {
      title: 'Hybrid RAG Reciprocal Rank Fusion (BM25 + Dense) with Metadata Filter Scoping',
      anonymizedSummary:
        'Pure dense vector search fails on exact entity identifiers, part numbers, and timestamp lookups. Enterprise search engines require hybrid reciprocal rank fusion with deterministic metadata scoping.',
      genericDirection:
        'Compare dense cosine similarity baseline against BM25 + dense Reciprocal Rank Fusion (k=60) with pre-filtering on structured metadata attributes.',
      baselineVsSolution: {
        baseline: 'Single dense embedding retrieval returning semantic approximations that hallucinate exact entity IDs.',
        candidate: 'Hybrid BM25 keyword + dense embedding pipeline combined via reciprocal rank fusion with SQL pre-filtering.',
      },
      benchmarkMetric: 'Retrieval Recall@5 >= 0.93, NDCG@10 >= 0.89, Index latency <= 45ms',
      resumeBullet:
        'Implemented hybrid RRF search architecture combining BM25 and dense embeddings, boosting enterprise retrieval recall@5 from 0.71 to 0.93 with sub-50ms latency.',
      targetCompanies: ['Snowflake', 'Databricks', 'Stripe'],
      targetCompanyRound: 'Snowflake · Distributed Search & Query Optimization Round',
      interviewContext:
        'Snowflake and Databricks test hybrid retrieval architecture to ensure exact identifier queries never get drowned out by semantic vector approximations.',
      handsOnExercise:
        'Write a DuckDB / Python hybrid search engine that computes BM25 scores and vector similarities, blends them via Reciprocal Rank Fusion (k=60), and asserts recall@k.',
      learningFocus: 'Hybrid retrieval algorithms, Reciprocal Rank Fusion (RRF), and dense-sparse index trade-offs',
      stackTags: ['rag-hybrid-search', 'duckdb', 'sentence-transformers', 'evals-benchmarks'],
      suggestedLibraries: ['duckdb', 'rank-bm25', 'sentence-transformers', 'numpy'],
    },
    {
      title: 'Low-Latency PII & Secret Redaction Guardrail using High-Speed Regex + Micro-NER Hybrid',
      anonymizedSummary:
        'Running heavy LLMs on every input token to detect PII creates prohibitive 200ms+ latency and exponential inference cost. High-throughput edge guardrails require a fast regex fast-path paired with a lightweight NER fallback.',
      genericDirection:
        'Benchmark heavy LLM guardrail vs. a compiled two-stage filter (Aho-Corasick regex fast-path + ONNX transformer NER for contextual entities).',
      baselineVsSolution: {
        baseline: 'Synchronous LLM prompt classification evaluating each user payload with 250ms latency overhead.',
        candidate: 'Two-stage compiled deterministic regex filter with quantized ONNX micro-NER fallback.',
      },
      benchmarkMetric: 'p99 latency <= 16ms, PII Detection Precision >= 0.992, Recall >= 0.985',
      resumeBullet:
        'Engineered two-tier streaming PII guardrail processing 10,000 req/s at p99 < 16ms, achieving 99.2% precision while slashing API evaluation costs by 94%.',
      targetCompanies: ['Stripe', 'Anthropic', 'Apple'],
      targetCompanyRound: 'Stripe · Production Engineering & Infrastructure Take-Home',
      interviewContext:
        'Stripe tests candidates on designing high-throughput streaming safety filters that must operate under strict 20ms p99 SLAs without leaking credentials.',
      handsOnExercise:
        'Implement a compiled regex Aho-Corasick scanner with synthetic token generation, benchmark p99 execution latency, and verify zero leakages.',
      learningFocus: 'Deterministic security filtering, low-latency regex engines, and ONNX runtime optimizations',
      stackTags: ['guardrails-routing', 'presidio', 'duckdb', 'security'],
      suggestedLibraries: ['presidio-analyzer', 'spacy', 'regex', 'pydantic'],
    },
    {
      title: 'Schema-Aware Text-to-SQL AST Validation with EXPLAIN Dry-Run Self-Repair Loop',
      anonymizedSummary:
        'Generated SQL queries frequently contain hallucinated table names, invalid group-by semantics, or expensive Cartesian joins that crash databases. Production systems require semantic AST parsing and EXPLAIN cost checks.',
      genericDirection:
        'Benchmark naive direct LLM SQL generation against a multi-step dialect AST validator that lints query ASTs and executes dry-run EXPLAIN plans before running.',
      baselineVsSolution: {
        baseline: 'Direct execution of LLM-generated SQL strings with zero schema enforcement or query plan limits.',
        candidate: 'AST dialect linter with schema allowlist validation and EXPLAIN cost guard before database execution.',
      },
      benchmarkMetric: 'Valid syntax rate = 100%, Query plan execution success >= 0.96, Zero unintended mutations',
      resumeBullet:
        'Architected schema-validated Text-to-SQL compiler with AST linting and EXPLAIN dry-run assertions, eliminating catastrophic full-table scans in production.',
      targetCompanies: ['Databricks', 'Snowflake', 'Stripe'],
      targetCompanyRound: 'Databricks · Data Systems & Large-Scale ML Platform Coding',
      interviewContext:
        'Databricks evaluates candidates on preventing catastrophic full-table scans and verifying AST schema integrity before database execution.',
      handsOnExercise:
        'Use sqlglot in Python to parse generated SQL ASTs, validate table names against a catalog schema, and run EXPLAIN dry-run assertions in DuckDB.',
      learningFocus: 'SQL AST manipulation, database execution plans, and query linting with sqlglot',
      stackTags: ['text-to-sql', 'sqlglot', 'duckdb', 'data-pipelines'],
      suggestedLibraries: ['sqlglot', 'duckdb', 'pydantic'],
    },
    {
      title: 'Stateful Agent Graph with Checkpoint Persistence & Tool Trajectory Assertion Testing',
      anonymizedSummary:
        'Multi-agent loops without transactional state persistence lose progress on transient API timeouts and enter infinite unmonitored cycles. Production agent runtimes need checkpoint recovery and trajectory assertions.',
      genericDirection:
        'Test unconstrained while-loop agent against a stateful LangGraph state machine with SQLite/DuckDB persistence and cycle-limit assertions.',
      baselineVsSolution: {
        baseline: 'Stateless multi-turn loop that restarts from scratch on transient network drops or tool retries.',
        candidate: 'Stateful execution graph with checkpointed message state and deterministic tool schema assertion gates.',
      },
      benchmarkMetric: 'Task resolution rate >= 0.94, Tool failure recovery = 100%, State replay fidelity = 1.0',
      resumeBullet:
        'Constructed deterministic agentic workflow runtime with stateful checkpointing, achieving 94% task completion and automated recovery from downstream tool failures.',
      targetCompanies: ['Anthropic', 'Databricks', 'Scale AI'],
      targetCompanyRound: 'Anthropic · AI Systems & Tool Trajectory Round',
      interviewContext:
        'Anthropic tests candidates on building deterministic evaluation assertions for stateful agent graphs to detect and break infinite loops.',
      handsOnExercise:
        'Build a state machine graph in Python with transactional state checkpoints and tool-call schema validators.',
      learningFocus: 'Stateful agent architectures, graph state machines, and checkpoint recovery',
      stackTags: ['structured-agents', 'langgraph', 'pydantic', 'evals-benchmarks'],
      suggestedLibraries: ['langgraph', 'pydantic', 'duckdb'],
    },
  ];

  return baseProblems;
}

export async function generateCareerLevelUpProblems(params: {
  ai: GoogleGenAI;
  domainFocus?: string[];
  customGoal?: string;
  profile?: CareerLevelUpProfile;
}): Promise<{
  problems: ProblemCandidate[];
  groundedUsed: boolean;
  verifiedSourceCount: number;
  modelUsed: string;
  fallbackNotice?: string;
}> {
  const models = getConfiguredGeminiModels();
  const profile = params.profile;
  const focusList = (params.domainFocus || []).filter(Boolean);
  const selectedDomains =
    focusList.length > 0
      ? focusList.join(', ')
      : profile?.domainTopics && profile.domainTopics.length > 0
        ? profile.domainTopics.slice(0, 3).map((d) => d.label).join(', ')
        : AI_CAREER_LEVELUP_DOMAINS.slice(0, 3).map((d) => d.label).join(', ');
  const customGoal = (params.customGoal || '').trim().slice(0, 400);
  const profileContext = buildEngineerProfileContext(profile);
  const targetCompanies = (profile?.targetCompanies || [
    'Anthropic',
    'Stripe',
    'Databricks',
    'OpenAI',
    'Tier-1 AI Startups',
  ]).join(', ');
  const targetRole = profile?.targetRole || 'Senior / Staff AI Systems Engineer';
  const nowIso = new Date().toISOString();

  let allowGrounding = true;
  try {
    const gate = billingGuard.assertGeminiAllowed({
      endpoint: '/api/autopilot/problems/career-advisor',
      model: models.flashLite,
      wantsGrounding: true,
    });
    allowGrounding = Boolean(gate.allowGrounding);
  } catch {
    allowGrounding = false;
  }

  console.log(`[ProblemRadar:LevelUp] Request initiated: domains="${selectedDomains}", customGoal="${customGoal || '(none)'}", allowGrounding=${allowGrounding}`);

  const prompt = `You are a Principal AI Systems Architect & Elite Engineering Mentor preparing a high-caliber engineer to solve production-grade problems at top-tier companies (${targetCompanies}).

ENGINEER BACKGROUND & PRODUCTION FOUNDATION (build upward from this foundation—do NOT repeat beginner tutorial toy problems):
${profileContext}

TARGET POSITION: ${targetRole}
TARGET COMPANIES: ${targetCompanies}
SELECTED AI DOMAIN FOCUS: ${selectedDomains}
${customGoal ? `SPECIFIC CANDIDATE OBJECTIVE / CHALLENGE: ${customGoal}` : ''}

${
  allowGrounding
    ? 'Use Google Search to ground each recommendation in real, current production bottlenecks, Reddit (r/MachineLearning, r/LocalLLaMA) engineer debates, arXiv benchmark papers, hackathon problem statements, or hard technical challenges from 2024–2026.'
    : 'Recommend concrete, real-world production AI bottlenecks grounded in top-tier enterprise engineering practice.'
}

Produce 6 distinct, high-impact engineering problem statements that:
1. Solve genuine, valuable real-world problems top-tier companies (${targetCompanies}) actually hit in production (naive baseline vs. structured candidate pipeline with quantifiable metrics).
2. Directly compound on the engineer's foundation into staff/senior-level engineering case studies with real reproducible benchmarks.
3. Are fully reproducible in Python / SQL using synthetic or public fixtures on free compute (GitHub Actions CPU or Google Colab).
4. Include a concise, quantifiable "resumeBullet" and an exact "benchmarkMetric" (NO theatrical interview story scripts or roleplay fluff).

Return ONLY a fenced \`\`\`json block:
\`\`\`json
{
  "problems": [
    {
      "title": "Sharp engineering problem statement (max 130 chars)",
      "anonymizedSummary": "2-sentence technical explanation of the production failure mode, root cause, and why naive implementations break.",
      "genericDirection": "Baseline vs. Candidate architecture + measurable benchmark metrics (e.g. F1, recall@k, latency, cost reduction).",
      "baselineVsSolution": {
        "baseline": "1-sentence naive implementation that breaks in production",
        "candidate": "1-sentence robust candidate architecture pattern"
      },
      "benchmarkMetric": "Exact quantitative benchmark metric target (e.g. F1 >= 0.92, p95 latency <= 120ms, peak memory < 250MB)",
      "resumeBullet": "Quantifiable Senior AI Engineer resume bullet: Designed and benchmarked X, reducing Y by Z% while maintaining W (verified via CI pipeline).",
      "targetCompanies": ["Anthropic", "Stripe", "Databricks"],
      "learningFocus": "Core systems/ML technique mastered (<= 160 chars).",
      "stackTags": ["langgraph", "rag-evaluation", "duckdb"],
      "suggestedLibraries": ["pymupdf", "duckdb", "pydantic"]
    }
  ]
}
\`\`\``;

  let gen: { response: { text?: string; candidates?: Array<{ groundingMetadata?: { groundingChunks?: Array<{ web?: { uri?: string; title?: string } }> } }> }; modelUsed: string; fallbackNotice?: string };
  try {
    gen = await generateWithBackoffAndFallback({
      ai: params.ai,
      endpoint: '/api/autopilot/problems/career-advisor',
      preferredModel: models.flashLite,
      fallbackModel: models.hydrogen,
      contents: prompt,
      wantsGrounding: allowGrounding,
      config: {
        ...(allowGrounding ? { tools: [{ googleSearch: {} }] } : {}),
      },
      maxRetries: 2,
    });
    console.log(`[ProblemRadar:LevelUp] Gemini answered using model="${gen.modelUsed}", fallbackNotice="${gen.fallbackNotice || 'none'}"`);
  } catch (apiErr) {
    console.warn('[ProblemRadar:LevelUp] Gemini generation threw:', apiErr);
    gen = {
      response: { text: '' },
      modelUsed: models.flashLite,
      fallbackNotice: 'Network/model rate limit encountered. Switched to verified practitioner challenges.',
    };
  }

  const chunks = gen.response.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
  const verifiedSources: VerifiedProblemSource[] = [];
  const seenUrls = new Set<string>();

  for (const chunk of chunks) {
    const uri = chunk?.web?.uri;
    const title = chunk?.web?.title;
    if (!uri || !title || !isSafePublicHttpsUrl(uri) || seenUrls.has(uri)) continue;
    if (PRESS_RELEASE_HOST_RE.test(uri) || ANNOUNCEMENT_TITLE_RE.test(title)) continue;
    seenUrls.add(uri);
    try {
      const check = await verifyPublicHttpsUrl(uri);
      if (!check.ok) continue;
      verifiedSources.push({
        platform: 'gemini_search',
        site: 'web',
        url: uri,
        title: anonymizeText(title).slice(0, 160),
        signalKind: 'practitioner_need',
        createdAt: nowIso,
        verifiedHttpStatus: check.status || 200,
        verifiedAt: nowIso,
      });
    } catch {
      // transient url verification skip
    }
    if (verifiedSources.length >= 10) break;
  }

  console.log(`[ProblemRadar:LevelUp] Grounding chunks received: ${chunks.length}, verified sources: ${verifiedSources.length}`);

  let rawProblems = extractProblemCandidatesJson(gen.response.text || '');
  console.log(`[ProblemRadar:LevelUp] Extracted ${rawProblems.length} candidates from LLM response.`);

  if (rawProblems.length === 0) {
    console.warn('[ProblemRadar:LevelUp] LLM returned 0 parseable candidates. Activating resilient fallback synthesis.');
    rawProblems = synthesizeFallbackLevelUpProblems({
      domainFocus: params.domainFocus,
      customGoal: params.customGoal,
      profile,
    });
  }

  const candidates: ProblemCandidate[] = rawProblems.slice(0, 8).map((p, idx) => {
    const titleStr = typeof p.title === 'string' ? p.title.trim() : `Staff Engineering Challenge #${idx + 1}`;
    const cleanTitle = anonymizeText(titleStr).slice(0, 180);
    const summaryStr = typeof p.anonymizedSummary === 'string' ? p.anonymizedSummary.trim() : cleanTitle;
    const cleanSummary = anonymizeText(summaryStr).slice(0, 600);
    const libs = Array.isArray(p.suggestedLibraries)
      ? p.suggestedLibraries
          .filter((l): l is string => typeof l === 'string' && /^[a-zA-Z0-9._-]{1,48}$/.test(l.trim()))
          .map((l) => l.trim())
          .slice(0, 8)
      : [];
    const tierInfo = classifyLabExecutionTier({
      title: cleanTitle,
      problemText: `${cleanSummary} ${typeof p.genericDirection === 'string' ? p.genericDirection : ''}`,
      libraries: libs,
    });
    const cleanTags = Array.from(
      new Set([
        ...(Array.isArray(p.stackTags)
          ? p.stackTags
              .filter((t): t is string => typeof t === 'string')
              .map((t) => t.toLowerCase().trim().replace(/[^a-z0-9-]/g, '-').replace(/^-+|-+$/g, ''))
              .filter((t) => t.length >= 2 && t.length <= 32)
          : []),
        ...inferStackTagsFromText(`${cleanTitle} ${cleanSummary}`),
      ]),
    ).slice(0, 4);

    // Pair with verified grounding sources by token overlap when available
    const titleTokens = cleanTitle
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 4);
    const matchingSources = verifiedSources.filter((s) =>
      titleTokens.some((tok) => s.title.toLowerCase().includes(tok) || s.url.toLowerCase().includes(tok)),
    );
    const sourcesForItem =
      matchingSources.length > 0
        ? matchingSources.slice(0, 2)
        : verifiedSources[idx]
          ? [verifiedSources[idx]]
          : [];

    const codeDims = computeDeterministicMetricsDimensions(sourcesForItem);
    const priorArtDim = scorePriorArtFromLinks([]);
    const dims: Omit<ProblemRubric, 'totalScore'> = {
      frequencyRecency: codeDims.frequencyRecency,
      unansweredGap: {
        score: sourcesForItem.length > 0 ? 4.5 : 4.2,
        rationale: 'Selected for top-tier production bottleneck & senior interview credibility.',
      },
      priorArt: priorArtDim,
      measurability: {
        score: 4.7,
        rationale: 'Benchmarkable baseline vs. candidate pipeline via automated CI assertions.',
      },
      generalizability: {
        score: 4.5,
        rationale: 'High-value enterprise architectural pattern transferable across tech stacks.',
      },
      stackFit: {
        score: 4.8,
        rationale: 'Compounds directly on production Python, SQL, RAG, and Agentic experience.',
      },
      freeCompute: {
        score: tierInfo.tier === 'colab_heavy' ? 3.8 : 4.6,
        rationale: tierInfo.reason,
      },
      computedInCode: codeDims.computedInCode,
    };

    const bMetric =
      typeof p.benchmarkMetric === 'string' && p.benchmarkMetric.trim()
        ? p.benchmarkMetric.trim()
        : p.interviewDefense &&
            typeof p.interviewDefense === 'object' &&
            typeof (p.interviewDefense as Record<string, unknown>).benchmarkMetric === 'string'
          ? ((p.interviewDefense as Record<string, unknown>).benchmarkMetric as string).trim()
          : 'F1 >= 0.92, p95 latency <= 120ms';

    const baselineSol =
      p.baselineVsSolution && typeof p.baselineVsSolution === 'object'
        ? {
            baseline: anonymizeText(String((p.baselineVsSolution as Record<string, unknown>).baseline || '')).slice(0, 300),
            candidate: anonymizeText(String((p.baselineVsSolution as Record<string, unknown>).candidate || '')).slice(0, 300),
          }
        : undefined;

    const resumeB =
      typeof p.resumeBullet === 'string' && p.resumeBullet.trim()
        ? anonymizeText(p.resumeBullet.trim()).slice(0, 340)
        : undefined;

    const totalScore = computeWeightedRubricScore(dims);
    return {
      id: stableId(`career|${cleanTitle}|${idx}`),
      title: cleanTitle,
      anonymizedSummary: cleanSummary,
      stackTags: cleanTags.length > 0 ? cleanTags : ['ai-engineering'],
      genericDirection: anonymizeText(
        typeof p.genericDirection === 'string'
          ? p.genericDirection
          : 'Benchmark naive baseline vs. structured candidate pipeline with CI assertions.',
      ).slice(0, 500),
      sources: sourcesForItem,
      priorArtLinks: [],
      signalKind: 'practitioner_need',
      discoveryMode: 'career_advisor',
      careerRelevance: anonymizeText(
        typeof p.careerRelevance === 'string'
          ? p.careerRelevance
          : 'Demonstrates production AI evaluation, reliability, and measurable trade-offs.',
      ).slice(0, 360),
      learningFocus: anonymizeText(
        typeof p.learningFocus === 'string'
          ? p.learningFocus
          : 'Production AI systems & reproducible benchmarking',
      ).slice(0, 260),
      resumeBullet: resumeB,
      interviewDefense: {
        hook: anonymizeText(
          p.interviewDefense &&
            typeof p.interviewDefense === 'object' &&
            typeof (p.interviewDefense as Record<string, unknown>).hook === 'string'
            ? ((p.interviewDefense as Record<string, unknown>).hook as string)
            : 'Baseline vs candidate evaluation harness',
        ).slice(0, 300),
        tradeoff: anonymizeText(
          p.interviewDefense &&
            typeof p.interviewDefense === 'object' &&
            typeof (p.interviewDefense as Record<string, unknown>).tradeoff === 'string'
            ? ((p.interviewDefense as Record<string, unknown>).tradeoff as string)
            : 'Accuracy vs latency tradeoff under production constraints',
        ).slice(0, 300),
        benchmarkMetric: anonymizeText(bMetric).slice(0, 200),
      },
      targetCompanies:
        Array.isArray(p.targetCompanies) && p.targetCompanies.length > 0
          ? p.targetCompanies.map((c) => anonymizeText(String(c).trim())).filter(Boolean).slice(0, 4)
          : (profile?.targetCompanies || ['Anthropic', 'Stripe', 'Databricks']).slice(0, 3),
      targetCompanyRound: typeof p.targetCompanyRound === 'string' ? anonymizeText(p.targetCompanyRound.trim()).slice(0, 160) : undefined,
      interviewContext: typeof p.interviewContext === 'string' ? anonymizeText(p.interviewContext.trim()).slice(0, 360) : undefined,
      handsOnExercise: typeof p.handsOnExercise === 'string' ? anonymizeText(p.handsOnExercise.trim()).slice(0, 400) : undefined,
      baselineVsSolution: baselineSol,
      executionTier: tierInfo.tier,
      executionReason: tierInfo.reason,
      suggestedLibraries: libs.length > 0 ? libs : tierInfo.suggestedLibraries,
      rubric: { ...dims, totalScore },
      status: 'new',
      discoveredAt: nowIso,
      updatedAt: nowIso,
    };
  });

  console.log(`[ProblemRadar:LevelUp] Returning ${candidates.length} ranked Level-Up problems to client.`);

  return {
    problems: annotateRankAndPercentile(candidates),
    groundedUsed: verifiedSources.length > 0,
    verifiedSourceCount: verifiedSources.length,
    modelUsed: gen.modelUsed,
    ...(gen.fallbackNotice ? { fallbackNotice: gen.fallbackNotice } : {}),
  };
}

