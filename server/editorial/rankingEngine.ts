import type { AutopilotSignal, AutopilotSource, AutopilotSourceId } from '../../src/types.ts';

/**
 * Hybrid Information Retrieval & Event Corroboration Engine ($0, zero external dependencies).
 *
 * Pipeline:
 * 1. Tech Query Expansion (bidirectional acronym/concept expansion for better recall)
 * 2. BM25-Lite Lexical Relevance Scoring (title 3x weight, summary 1x weight, boundary-safe)
 * 3. Cross-Source Event Clustering (merges near-duplicate headlines across engines into a
 *    single corroborated signal instead of discarding independent confirmations)
 * 4. Reciprocal Rank Fusion (RRF) across heterogeneous engines + Exponential Time-Decay
 *    + Publisher Authority Weighting + Multi-Source Consensus Boost
 * 5. Diversity-Preserving Interleaving (prevents any single feed from crowding out others)
 */

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'your', 'have', 'will',
  'about', 'after', 'before', 'over', 'under', 'more', 'most', 'less', 'than', 'when',
  'what', 'where', 'which', 'while', 'their', 'there', 'here', 'been', 'being', 'were',
  'they', 'them', 'just', 'like', 'make', 'makes', 'made', 'using', 'used', 'uses',
  'build', 'building', 'built', 'guide', 'how', 'why', 'new', 'now', 'all', 'out',
  'not', 'but', 'can', 'are', 'was', 'has', 'had', 'its', 'you', 'our', 'via',
]);

// Bidirectional technical concept expansions used during query building & lexical scoring
const TECH_SYNONYM_GROUPS: ReadonlyArray<readonly string[]> = [
  ['rag', 'retrieval-augmented generation', 'retrieval augmented generation', 'hybrid search', 'reranking'],
  ['mcp', 'model context protocol', 'tool calling', 'agent tools'],
  ['llm', 'large language model', 'foundation model', 'frontier model'],
  ['pgvector', 'postgres vector', 'postgresql vector', 'hnsw'],
  ['vllm', 'sglang', 'pagedattention', 'llm inference', 'kv cache', 'kv-cache'],
  ['duckdb', 'olap', 'arrow', 'parquet', 'columnar'],
  ['clickhouse', 'olap', 'time-series', 'columnar'],
  ['sqlite', 'libsql', 'turso', 'embedded database'],
  ['postgres', 'postgresql', 'psql'],
  ['k8s', 'kubernetes', 'container orchestration'],
  ['wasm', 'webassembly', 'wasi'],
  ['evals', 'llm evaluation', 'benchmarking', 'hallucination detection'],
  ['agents', 'agentic', 'multi-agent', 'coding agent', 'tool use'],
  ['quantization', 'fp8', 'int4', 'gguf', 'lora', 'qlora'],
  ['context engineering', 'long context', 'prompt caching', 'context window'],
  ['rust', 'cargo', 'tokio', 'memory safety'],
  ['typescript', 'ts', 'deno', 'bun', 'node.js'],
];

// Primary engineering / research domains get a mild authority boost over SEO aggregators
const HIGH_AUTHORITY_DOMAINS = [
  'arxiv.org',
  'huggingface.co',
  'github.com',
  'blog.cloudflare.com',
  'github.blog',
  'openai.com',
  'anthropic.com',
  'deepmind.google',
  'engineering.fb.com',
  'netflixtechblog.com',
  'aws.amazon.com',
  'cloud.google.com',
  'simonwillison.net',
  'arstechnica.com',
  'infoq.com',
  'lwn.net',
  'postgresql.org',
  'duckdb.org',
  'sqlite.org',
  'vercel.com',
  'stripe.com',
  'tailscale.com',
  'fly.io',
  'oxide.computer',
  'lobste.rs',
];

const LOW_SIGNAL_DOMAINS = [
  'medium.com',
  'analyticsvidhya.com',
  'geeksforgeeks.org',
  'prnewswire.com',
  'globenewswire.com',
  'businesswire.com',
  'yahoo.com',
  'msn.com',
];

export function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function tokenizeEditorial(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9.+-]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !STOP_WORDS.has(w));
}

export function matchesBoundaryTerm(lower: string, tokenSet: Set<string>, rawTerm: string): boolean {
  const clean = rawTerm.trim().toLowerCase();
  if (clean.length < 2) return false;
  if (clean.includes(' ') || clean.includes('-')) {
    return new RegExp(`(?:^|[^a-z0-9])${escapeRegex(clean)}(?:$|[^a-z0-9])`, 'i').test(lower);
  }
  if (clean.length <= 4) {
    if (tokenSet.has(clean)) return true;
    return new RegExp(`(?:^|[^a-z0-9])${escapeRegex(clean)}(?:$|[^a-z0-9])`, 'i').test(lower);
  }
  return tokenSet.has(clean) || lower.includes(clean);
}

/**
 * Expands a raw user search query or custom topic list with high-precision technical synonyms.
 * Keeps primary terms separate from secondary expansions so primary matches always score higher.
 */
export function expandSearchTerms(rawTerms: string[]): {
  primary: string[];
  expanded: string[];
} {
  const primary = Array.from(
    new Set(rawTerms.map((t) => t.trim().toLowerCase()).filter((t) => t.length >= 2)),
  );
  const expandedSet = new Set<string>();

  for (const term of primary) {
    for (const group of TECH_SYNONYM_GROUPS) {
      if (group.some((g) => g === term || (term.length >= 4 && g.includes(term)))) {
        for (const syn of group) {
          if (syn !== term) expandedSet.add(syn);
        }
      }
    }
  }

  return {
    primary,
    expanded: Array.from(expandedSet).slice(0, 8),
  };
}

function extractDomain(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, '').toLowerCase();
  } catch {
    return '';
  }
}

function getAuthorityMultiplier(signal: AutopilotSignal): number {
  const domain = extractDomain(signal.url);
  if (HIGH_AUTHORITY_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`))) {
    return 1.24;
  }
  if (signal.source === 'arxiv' || signal.source === 'huggingface' || signal.source === 'lobsters') {
    return 1.16;
  }
  if (LOW_SIGNAL_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`))) {
    return 0.78;
  }
  return 1.0;
}

/**
 * Exponential freshness decay:
 * - <= 12h: ~1.00
 * - 24h: ~0.88
 * - 72h: ~0.68
 * - 7d: ~0.42
 * - 30d: ~0.18
 */
function computeFreshnessScore(publishedAt: string, timeWindow: '24h' | '7d' | '30d'): number {
  const ts = new Date(publishedAt).getTime();
  if (!Number.isFinite(ts)) return 0.5;
  const ageHours = Math.max(0, (Date.now() - ts) / 3600_000);
  const halfLifeHours = timeWindow === '24h' ? 18 : timeWindow === '30d' ? 240 : 96;
  const lambda = Math.LN2 / halfLifeHours;
  return Math.max(0.15, Math.exp(-lambda * ageHours));
}

/**
 * Computes BM25-lite lexical relevance of a signal against query/focus terms + beat context.
 * Title hits carry 3x weight; whyNow/summary hits carry 1x weight; synonym hits carry 0.5x.
 */
function computeLexicalRelevance(
  signal: AutopilotSignal,
  primaryTerms: string[],
  expandedTerms: string[],
): number {
  if (primaryTerms.length === 0 && expandedTerms.length === 0) return 0.5;

  const titleLower = signal.title.toLowerCase();
  const bodyLower = (signal.whyNow || '').toLowerCase();
  const titleTokens = new Set(tokenizeEditorial(signal.title));
  const bodyTokens = new Set(tokenizeEditorial(signal.whyNow || ''));

  // Penalize overly short / vague titles (< 4 meaningful tokens)
  const lengthNorm = Math.min(1.1, Math.max(0.6, titleTokens.size / 6));

  let rawScore = 0;
  let primaryHits = 0;

  for (const term of primaryTerms) {
    const inTitle = matchesBoundaryTerm(titleLower, titleTokens, term);
    const inBody = matchesBoundaryTerm(bodyLower, bodyTokens, term);
    if (inTitle) {
      rawScore += 3.0;
      primaryHits += 1;
    } else if (inBody) {
      rawScore += 1.25;
      primaryHits += 1;
    }
  }

  for (const syn of expandedTerms) {
    const inTitle = matchesBoundaryTerm(titleLower, titleTokens, syn);
    const inBody = matchesBoundaryTerm(bodyLower, bodyTokens, syn);
    if (inTitle) rawScore += 1.2;
    else if (inBody) rawScore += 0.5;
  }

  // Saturating BM25-style normalization into [0, 1.5]
  const k1 = 2.2;
  const saturated = (rawScore * (k1 + 1)) / (rawScore + k1);
  const coverageBonus = primaryTerms.length > 0 ? (primaryHits / primaryTerms.length) * 0.35 : 0;
  return Math.min(1.8, (saturated + coverageBonus) * lengthNorm);
}

/**
 * Computes normalized engagement score inside a single engine bucket (0..1),
 * avoiding cross-engine scale distortion (e.g. GitHub 40,000 stars vs HN 120 points vs arXiv 0).
 */
function computeIntraSourceEngagement(signal: AutopilotSignal): number {
  const pts = signal.points || 0;
  const comments = signal.commentsCount || 0;
  const stars = signal.stars || 0;

  let raw = 0;
  if (signal.source === 'github') {
    raw = Math.log10(stars + 10) / 4.8;
  } else if (signal.source === 'hacker-news') {
    raw = Math.log10(pts + comments * 1.4 + 10) / 3.2;
  } else if (signal.source === 'lobsters') {
    raw = Math.log10(pts * 3 + comments * 2.5 + 10) / 2.6;
  } else if (signal.source === 'huggingface') {
    raw = Math.log10(pts * 4 + 10) / 2.5;
  } else if (signal.source === 'dev-to') {
    raw = Math.log10(pts + comments * 2 + 10) / 2.8;
  } else {
    // News / arXiv / Tech Press have no vote counters; judge by freshness & authority
    raw = signal.isBreakout ? 0.65 : 0.45;
  }

  return Math.max(0.1, Math.min(1.0, raw));
}

function titleFingerprintSet(title: string): Set<string> {
  return new Set(tokenizeEditorial(title).filter((w) => w.length >= 3));
}

/**
 * Checks whether two headlines describe the same underlying launch/event/paper.
 * Uses symmetric overlap + Jaccard threshold, plus exact URL canonical match.
 */
export function areSameEvent(a: AutopilotSignal, b: AutopilotSignal): boolean {
  const normUrl = (u: string) => u.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/+$/, '').toLowerCase();
  if (normUrl(a.url) === normUrl(b.url)) return true;

  const setA = titleFingerprintSet(a.title);
  const setB = titleFingerprintSet(b.title);
  if (setA.size < 3 || setB.size < 3) return false;

  let overlap = 0;
  for (const tok of setA) {
    if (setB.has(tok)) overlap += 1;
  }
  const minSize = Math.min(setA.size, setB.size);
  const unionSize = setA.size + setB.size - overlap;
  const containment = overlap / minSize;
  const jaccard = overlap / unionSize;

  return (overlap >= 3 && containment >= 0.58) || jaccard >= 0.48;
}

export interface RankedDiscoveryResult {
  signals: AutopilotSignal[];
  clustersFormed: number;
  totalCandidates: number;
}

/**
 * Runs Reciprocal Rank Fusion + Cross-Source Event Clustering + BM25 Relevance + Time-Decay
 * over heterogeneous engine buckets, producing a crisp, corroborated, diversity-balanced feed.
 */
export function fuseAndRankSignals(params: {
  sourceBuckets: AutopilotSignal[][];
  queryTerms: string[];
  timeWindow: '24h' | '7d' | '30d';
  blockedUrls: Set<string>;
  blockedTitles: string[];
  onlySingleSource: boolean;
  maxResults?: number;
}): RankedDiscoveryResult {
  const maxResults = params.maxResults ?? 22;
  const { primary, expanded } = expandSearchTerms(params.queryTerms);
  const RRF_K = 18;

  // Step 1: Rank each source bucket internally so every engine produces its own calibrated rank list
  interface ScoredCandidate {
    signal: AutopilotSignal;
    rrfScore: number;
    lexical: number;
    freshness: number;
    authority: number;
    engagement: number;
  }

  const allScored: ScoredCandidate[] = [];
  let totalCandidates = 0;

  for (const rawBucket of params.sourceBuckets) {
    if (rawBucket.length === 0) continue;
    totalCandidates += rawBucket.length;

    const bucketRanked = rawBucket
      .map((sig) => {
        const lexical = computeLexicalRelevance(sig, primary, expanded);
        const freshness = computeFreshnessScore(sig.publishedAt, params.timeWindow);
        const engagement = computeIntraSourceEngagement(sig);
        const authority = getAuthorityMultiplier(sig);
        const internalScore = lexical * 0.48 + freshness * 0.28 + engagement * 0.24;
        return { sig, lexical, freshness, engagement, authority, internalScore };
      })
      .sort((a, b) => b.internalScore - a.internalScore);

    bucketRanked.forEach((item, rankIdx) => {
      const rrf = 1 / (RRF_K + rankIdx + 1);
      allScored.push({
        signal: item.sig,
        rrfScore: rrf,
        lexical: item.lexical,
        freshness: item.freshness,
        authority: item.authority,
        engagement: item.engagement,
      });
    });
  }

  // Step 2: Cross-Source Event Clustering
  // Instead of throwing away duplicate reports from other engines, merge them into corroborated clusters!
  interface EventCluster {
    lead: ScoredCandidate;
    members: ScoredCandidate[];
    sources: Set<AutopilotSourceId>;
    rrfSum: number;
  }

  const clusters: EventCluster[] = [];

  // Sort candidates so the highest-authority, highest-relevance item becomes cluster lead first
  allScored.sort((a, b) => {
    const scoreA = (a.rrfScore * 20 + a.lexical * 0.7 + a.engagement * 0.3) * a.authority;
    const scoreB = (b.rrfScore * 20 + b.lexical * 0.7 + b.engagement * 0.3) * b.authority;
    return scoreB - scoreA;
  });

  for (const cand of allScored) {
    const existingCluster = clusters.find((cl) => areSameEvent(cl.lead.signal, cand.signal));
    if (existingCluster) {
      existingCluster.members.push(cand);
      existingCluster.sources.add(cand.signal.source);
      existingCluster.rrfSum += cand.rrfScore;

      // Prefer a discussionUrl (HN / Lobste.rs) on the lead even if another source won the headline
      if (!existingCluster.lead.signal.discussionUrl && cand.signal.discussionUrl) {
        existingCluster.lead.signal = {
          ...existingCluster.lead.signal,
          discussionUrl: cand.signal.discussionUrl,
        };
      }
      // Prefer highest points/comments metadata if available
      if ((cand.signal.points || 0) > (existingCluster.lead.signal.points || 0)) {
        existingCluster.lead.signal = {
          ...existingCluster.lead.signal,
          points: cand.signal.points,
          commentsCount: cand.signal.commentsCount ?? existingCluster.lead.signal.commentsCount,
        };
      }
    } else {
      clusters.push({
        lead: cand,
        members: [cand],
        sources: new Set<AutopilotSourceId>([cand.signal.source]),
        rrfSum: cand.rrfScore,
      });
    }
  }

  // Step 3: Compute Final Hybrid Score for each cluster
  const isDuplicateOfExisting = (title: string): boolean => {
    const candTokens = titleFingerprintSet(title);
    if (candTokens.size < 3) return false;
    for (const ex of params.blockedTitles) {
      const exTokens = titleFingerprintSet(ex);
      if (exTokens.size === 0) continue;
      let overlap = 0;
      for (const w of exTokens) {
        if (candTokens.has(w)) overlap += 1;
      }
      if (overlap / Math.min(candTokens.size, exTokens.size) >= 0.6) return true;
    }
    return false;
  };

  let clustersFormed = 0;

  const scoredClusters = clusters
    .filter(
      (cl) =>
        !params.blockedUrls.has(cl.lead.signal.url) &&
        !isDuplicateOfExisting(cl.lead.signal.title),
    )
    .map((cl) => {
      const uniqueEngineCount = cl.sources.size;
      if (uniqueEngineCount > 1) clustersFormed += 1;

      // Consensus boost: corroborated across 2+ independent engines is a strong real-world signal
      const consensusBoost = uniqueEngineCount >= 3 ? 1.48 : uniqueEngineCount === 2 ? 1.26 : 1.0;

      const rawHybrid =
        (cl.rrfSum * 16 +
          cl.lead.lexical * 0.85 +
          cl.lead.freshness * 0.55 +
          cl.lead.engagement * 0.35) *
        cl.lead.authority *
        consensusBoost;

      const corroboratedSources: AutopilotSource[] = [];
      const seenUrls = new Set<string>([cl.lead.signal.url]);
      for (const m of cl.members) {
        if (m.signal.url && !seenUrls.has(m.signal.url)) {
          seenUrls.add(m.signal.url);
          corroboratedSources.push({
            title: m.signal.publisher
              ? `${m.signal.title.slice(0, 90)} (${m.signal.publisher})`
              : m.signal.title.slice(0, 110),
            url: m.signal.url,
            origin: m.signal.source,
          });
        }
        if (m.signal.discussionUrl && !seenUrls.has(m.signal.discussionUrl)) {
          seenUrls.add(m.signal.discussionUrl);
          corroboratedSources.push({
            title: `Discussion: ${m.signal.title.slice(0, 80)}`,
            url: m.signal.discussionUrl,
            origin: m.signal.source,
          });
        }
      }

      return {
        rawHybrid,
        signal: {
          ...cl.lead.signal,
          isBreakout: cl.lead.signal.isBreakout || uniqueEngineCount >= 2,
          corroborationCount: uniqueEngineCount,
          corroboratedBy: Array.from(cl.sources),
          corroboratedSources: corroboratedSources.slice(0, 5),
        } as AutopilotSignal,
      };
    })
    .sort((a, b) => b.rawHybrid - a.rawHybrid);

  // Normalize score into clean 55..99 editorial signal index
  const maxRaw = scoredClusters[0]?.rawHybrid || 1;
  const minRaw = scoredClusters[scoredClusters.length - 1]?.rawHybrid || 0;
  const span = Math.max(0.001, maxRaw - minRaw);

  // Step 4: Diversity-capped selection (no single engine takes over the entire feed)
  const perSourceCap = (src: AutopilotSourceId) => {
    if (params.onlySingleSource) return maxResults;
    if (src === 'google-news' || src === 'bing-news' || src === 'tech-press') return 5;
    return 4;
  };

  const sourceCounts = new Map<string, number>();
  const finalSignals: AutopilotSignal[] = [];

  for (const entry of scoredClusters) {
    if (finalSignals.length >= maxResults) break;
    const cap = perSourceCap(entry.signal.source);
    const used = sourceCounts.get(entry.signal.source) || 0;
    if (used >= cap) continue;

    const normalizedScore = Math.round(58 + ((entry.rawHybrid - minRaw) / span) * 40);
    sourceCounts.set(entry.signal.source, used + 1);
    finalSignals.push({
      ...entry.signal,
      relevanceScore: Math.max(55, Math.min(99, normalizedScore)),
    });
  }

  return {
    signals: finalSignals,
    clustersFormed,
    totalCandidates,
  };
}
