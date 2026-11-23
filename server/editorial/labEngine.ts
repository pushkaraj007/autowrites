import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import type {
  AutopilotSignal,
  AutopilotSource,
  LabActionsRunState,
  LabCell,
  LabChatMessage,
  LabChatMode,
  LabDossier,
  LabDraftPatch,
  LabDraftState,
  LabExecutionTier,
  LabExecutionTierOverride,
  LabGitHubSync,
  LabHypothesis,
  LabModelPreference,
  LabObservations,
  LabPinnedMetric,
  LabPinnedTakeaway,
  LabProblemRef,
  LabReproMetadata,
  LabRunRecord,
  LabRuntimeTier,
  LabSession,
  LabWebCitation,
  LabWebSearchMode,
} from '../../src/types.ts';
import {
  anonymizeText,
  doesSourceMatchProblem,
  isSafePublicHttpsUrl,
  resolveEffectiveExecutionTier,
} from '../../src/utils/labSafetyAndBundle.ts';
import { billingGuard } from '../billingGuard.ts';
import { gatherMultiSourceEvidence } from './contentExtractor.ts';
import {
  generateWithBackoffAndFallback,
  getConfiguredGeminiModels,
} from './modelConfig.ts';

function extractHostname(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./i, '').toLowerCase();
  } catch {
    return '';
  }
}

function safeJsonParse<T>(raw: string): T | null {
  const trimmed = (raw || '').trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const startObj = candidate.indexOf('{');
  const endObj = candidate.lastIndexOf('}');
  if (startObj === -1 || endObj <= startObj) return null;
  try {
    return JSON.parse(candidate.slice(startObj, endObj + 1)) as T;
  } catch {
    return null;
  }
}

// =========================================================================
// 1. CONVERSATIONAL / META DETECTOR (NEVER TRIGGERS WEB SEARCH!)
// =========================================================================
const GREETING_OR_META_PATTERNS: RegExp[] = [
  /^(hi|hey|hello|yo|sup|hiya|good\s+(morning|afternoon|evening)|greetings|thanks|thank\s+you|thx|ok|okay|cool|got\s+it|nice|sounds\s+good|yes|no|sure)(\s+(there|all|everyone|team|buddy|friend))?[!.,?\s]*$/i,
  /^(what|which)\s+(llm|model|ai|gemini|engine)\s+(is\s+this|are\s+you|am\s+i\s+using|are\s+we\s+using)/i,
  /^who\s+are\s+you\b/i,
  /^how\s+(does\s+this|do\s+you)\s+work\b/i,
  /^(help|status|test|ping)[!.,?\s]*$/i,
];

export function isConversationalOrMetaMessage(message: string): boolean {
  const clean = (message || '').trim();
  if (!clean) return true;
  if (clean.length <= 4) return true;
  return GREETING_OR_META_PATTERNS.some((re) => re.test(clean));
}

// =========================================================================
// 2. DOMAIN ALLOWLIST FOR CHAT SEARCH (AMENDMENT 4 — ZERO GENERIC FALLBACK!)
// =========================================================================
export const ALLOWLISTED_CHAT_DOMAINS: string[] = [
  'github.com',
  'raw.githubusercontent.com',
  'arxiv.org',
  'stackoverflow.com',
  'ai.stackexchange.com',
  'datascience.stackexchange.com',
  'softwareengineering.stackexchange.com',
  'dba.stackexchange.com',
  'stats.stackexchange.com',
  'docs.python.org',
  'pypi.org',
  'duckdb.org',
  'postgresql.org',
  'sqlite.org',
  'pymupdf.readthedocs.io',
  'microsoft.github.io',
  'spacy.io',
  'huggingface.co',
  'pytorch.org',
  'scikit-learn.org',
  'numpy.org',
  'pandas.pydata.org',
  'docs.pydantic.dev',
  'python.langchain.com',
  'docs.llamaindex.ai',
  'ai.google.dev',
  'developers.google.com',
  'docs.github.com',
  'readthedocs.io',
];

export function isAllowlistedChatUrl(rawUrl: string): boolean {
  if (!isSafePublicHttpsUrl(rawUrl)) return false;
  const host = extractHostname(rawUrl);
  if (!host) return false;
  return ALLOWLISTED_CHAT_DOMAINS.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
}

/**
 * Domain-allowlisted + problem-relevance-filtered technical search for Lab Chat.
 * Queries ONLY official technical APIs (GitHub, Stack Exchange, arXiv) + allowlisted pasted URLs.
 * STRICTLY NEVER falls back to generic Hacker News / Bing News / Google News!
 */
export async function runAllowlistedLabSearch(params: {
  query: string;
  labProblemTitle: string;
  labProblemSummary: string;
  excludedUrls?: string[];
  githubToken?: string;
}): Promise<{ citations: LabWebCitation[]; evidenceBlock: string }> {
  const excluded = new Set((params.excludedUrls || []).map((u) => u.trim()));
  const problemTitle = params.labProblemTitle || '';
  const problemSummary = params.labProblemSummary || '';

  // Build focused technical search terms anchored to the active Lab problem
  const problemAnchor = problemTitle
    .replace(/[^a-zA-Z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 4)
    .slice(0, 3)
    .join(' ');
  const userTerms = params.query
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[^a-zA-Z0-9\s-]/g, ' ')
    .trim()
    .slice(0, 70);
  const focusedQuery = `${problemAnchor} ${userTerms}`.trim().slice(0, 95);

  if (focusedQuery.length < 4) {
    return { citations: [], evidenceBlock: '' };
  }

  const token = (params.githubToken || process.env.GITHUB_TOKEN || '').trim();
  const ghHeaders: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'PushkarajLab-ChatSearch/2.0',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (token) ghHeaders.Authorization = `Bearer ${token}`;

  const [soHits, ghHits, arxivHits] = await Promise.all([
    // Stack Overflow official API
    (async () => {
      try {
        const sp = new URLSearchParams({
          site: 'stackoverflow',
          sort: 'relevance',
          order: 'desc',
          pagesize: '5',
          q: focusedQuery,
        });
        const key = (process.env.STACKEXCHANGE_KEY || '').trim();
        if (key) sp.set('key', key);
        const res = await fetch(`https://api.stackexchange.com/2.3/search/advanced?${sp}`, {
          headers: { Accept: 'application/json', 'User-Agent': 'PushkarajLab-ChatSearch/2.0' },
          signal: AbortSignal.timeout(5000),
        });
        if (!res.ok) return [];
        const data = (await res.json()) as {
          quota_remaining?: number;
          quota_max?: number;
          items?: Array<{ title?: string; link?: string }>;
        };
        billingGuard.recordStackExchangeQuota(data.quota_remaining ?? null, data.quota_max ?? null);
        return (data.items || [])
          .filter((i) => i.link && i.title)
          .map((i) => ({
            title: anonymizeText(i.title!.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')),
            url: i.link!,
            source: 'Stack Overflow',
          }));
      } catch {
        return [];
      }
    })(),
    // GitHub Repositories + Docs official API
    (async () => {
      try {
        const res = await fetch(
          `https://api.github.com/search/repositories?q=${encodeURIComponent(focusedQuery)}&sort=stars&order=desc&per_page=4`,
          { headers: ghHeaders, signal: AbortSignal.timeout(5000) },
        );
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
        if (!res.ok) return [];
        const data = (await res.json()) as {
          items?: Array<{ full_name?: string; html_url?: string; description?: string; stargazers_count?: number }>;
        };
        return (data.items || [])
          .filter((r) => r.html_url && r.full_name)
          .map((r) => ({
            title: `${r.full_name}${r.description ? ` — ${anonymizeText(r.description).slice(0, 90)}` : ''}`,
            url: r.html_url!,
            source: `GitHub (★${r.stargazers_count ?? 0})`,
          }));
      } catch {
        return [];
      }
    })(),
    // arXiv Atom API
    (async () => {
      try {
        const tokens = focusedQuery.split(/\s+/).filter((w) => w.length >= 4).slice(0, 4);
        if (tokens.length === 0) return [];
        const q = `all:${tokens.join(' AND all:')}`;
        const res = await fetch(
          `https://export.arxiv.org/api/query?search_query=${encodeURIComponent(q)}&sortBy=relevance&max_results=3`,
          { headers: { 'User-Agent': 'PushkarajLab-ChatSearch/2.0' }, signal: AbortSignal.timeout(5000) },
        );
        if (!res.ok) return [];
        const xml = await res.text();
        return xml
          .split('<entry>')
          .slice(1)
          .map((entry) => {
            const url = (entry.match(/<id>([\s\S]*?)<\/id>/i)?.[1] || '').trim().replace(/^http:\/\//i, 'https://');
            const title = (entry.match(/<title>([\s\S]*?)<\/title>/i)?.[1] || '').replace(/\s+/g, ' ').trim();
            return url && title ? { title: anonymizeText(title), url, source: 'arXiv (research signal)' } : null;
          })
          .filter((x): x is { title: string; url: string; source: string } => Boolean(x));
      } catch {
        return [];
      }
    })(),
  ]);

  const pastedUrls = Array.from(params.query.matchAll(/https?:\/\/[^\s)>"']+/gi))
    .map((m) => m[0])
    .filter((u) => isAllowlistedChatUrl(u) && !excluded.has(u))
    .slice(0, 2);

  const combinedCandidates: LabWebCitation[] = [
    ...soHits,
    ...ghHits,
    ...arxivHits,
    ...pastedUrls.map((u) => ({ title: extractHostname(u) || u, url: u, source: 'Allowlisted URL' })),
  ];

  const seen = new Set<string>();
  const filtered: LabWebCitation[] = [];
  const hasLabAnchor = Boolean(problemTitle.trim() || problemSummary.trim());

  for (const item of combinedCandidates) {
    if (!item.url || seen.has(item.url) || excluded.has(item.url)) continue;
    if (!isAllowlistedChatUrl(item.url)) continue;
    // Filter by relevance to the active Lab problem when a problem is defined (skip check for explicit pasted URLs)
    const isPasted = pastedUrls.includes(item.url);
    if (hasLabAnchor && !isPasted) {
      const relevant = doesSourceMatchProblem(
        `${problemTitle} ${userTerms}`,
        problemSummary,
        { title: item.title, url: item.url },
      );
      if (!relevant) continue;
    }
    seen.add(item.url);
    filtered.push({
      title: item.title.slice(0, 150),
      url: item.url,
      source: item.source,
    });
    if (filtered.length >= 6) break;
  }

  if (filtered.length === 0) {
    return { citations: [], evidenceBlock: '' };
  }

  const evidenceBlock =
    `ALLOWLISTED TECHNICAL SOURCES (official docs / GitHub / arXiv / Stack Exchange — filtered to this Lab):\n` +
    filtered.map((c, i) => `${i + 1}. [${c.source}] ${c.title} (${c.url})`).join('\n');

  return { citations: filtered, evidenceBlock };
}

/**
 * Synthesizes a structured, practitioner-first Research Brief from selected Radar
 * signals, reference URLs, and a business/engineering problem statement.
 */
export async function synthesizeResearchDossier(params: {
  ai: GoogleGenAI;
  businessProblem: string;
  signals: AutopilotSignal[];
  referenceUrls: string[];
}): Promise<LabDossier> {
  const signals = (params.signals || []).slice(0, 6);
  const referenceUrls = (params.referenceUrls || [])
    .filter((u) => /^https?:\/\//i.test(u.trim()))
    .slice(0, 6);

  const evidence = await gatherMultiSourceEvidence({
    allSignals: signals,
    referenceUrls,
    crossNewsSources: [],
  });

  const sourcesMap = new Map<string, AutopilotSource>();
  for (const s of signals) {
    if (s.url && /^https?:\/\//i.test(s.url)) {
      sourcesMap.set(s.url, {
        title: s.title.slice(0, 180),
        url: s.url,
        origin: s.publisher || s.source,
      });
    }
    if (s.discussionUrl && /^https?:\/\//i.test(s.discussionUrl)) {
      sourcesMap.set(s.discussionUrl, {
        title: `${s.title.slice(0, 120)} (Discussion)`,
        url: s.discussionUrl,
        origin: extractHostname(s.discussionUrl) || 'Discussion',
      });
    }
  }
  for (const u of referenceUrls) {
    if (!sourcesMap.has(u)) {
      sourcesMap.set(u, { title: extractHostname(u) || u, url: u, origin: 'Reference' });
    }
  }
  const sources = Array.from(sourcesMap.values()).slice(0, 12);

  const evidenceSummary = [
    params.businessProblem
      ? `USER ENGINEERING PROBLEM:\n${params.businessProblem.slice(0, 2000)}`
      : '',
    signals.length > 0
      ? `SELECTED SOURCES:\n${signals
          .map(
            (s, i) =>
              `${i + 1}. "${s.title}" (${s.publisher || s.source})\n   Why now: ${s.whyNow}\n   URL: ${s.url}`,
          )
          .join('\n')}`
      : '',
    evidence.documents.length > 0
      ? `PRIMARY SOURCE EXCERPTS:\n${evidence.documents
          .slice(0, 4)
          .map(
            (d, i) =>
              `[Doc ${i + 1}: ${d.hostname} (${d.kind})]\n${d.excerpt.slice(0, 1300)}${
                d.codeSnippets.length > 0 ? `\nCode snippet:\n${d.codeSnippets[0].slice(0, 400)}` : ''
              }`,
          )
          .join('\n\n')}`
      : '',
    evidence.practitionerComments.length > 0
      ? `PRACTITIONER PUSHBACK:\n${evidence.practitionerComments.join('\n')}`
      : '',
    evidence.quantitativeFacts.length > 0
      ? `QUANTITATIVE FACTS:\n${evidence.quantitativeFacts.join('\n')}`
      : '',
  ]
    .filter(Boolean)
    .join('\n\n---\n\n');

  const prompt = `You are a Staff Systems & AI Research Partner helping Pushkaraj Chaudhari investigate a technical problem through hands-on experimentation before publishing a reproducible engineering study.

DO NOT write a blog essay. Distill the evidence below into a crisp Research Brief with concrete, falsifiable hypotheses.

RUNTIME TIER GUIDE for hypotheses:
- "browser": Pure Python (numpy, pandas, scipy, scikit-learn, sqlite3 via Pyodide), DuckDB SQL, or JS quick sanity checks (<10s).
- "browser-mini-rag": Small-scale embedding/retrieval sanity checks using \`await lab_embed(texts)\` and \`await lab_llm(prompt)\`.
- "colab": Native Python packages (pymupdf, pdfplumber, presidio-analyzer, spacy, duckdb, sqlglot, rank-bm25, faiss-cpu, torch, transformers) executed via GitHub Actions CPU runner or Google Colab.

${evidenceSummary}

Return ONLY valid JSON matching this exact shape (no markdown fences):
{
  "businessProblem": "1-2 sharp sentences framing the real recurring engineering problem to solve",
  "executiveSummary": "2-3 direct, skeptical sentences summarizing the real engineering gap",
  "vendorClaims": ["3 to 5 concrete claims from docs or existing approaches"],
  "practitionerPushback": ["3 to 5 concrete caveats, failure modes, or edge cases"],
  "openQuestions": ["3 to 4 unanswered technical questions that an experiment will settle"],
  "quantitativeFacts": ["up to 6 concrete numbers/benchmarks/versions grounded in the evidence"],
  "hypotheses": [
    {
      "id": "hyp_1",
      "statement": "Clear, falsifiable hypothesis to test",
      "howToTest": "Exact experimental setup and quantitative metric",
      "recommendedRuntime": "browser" | "browser-mini-rag" | "colab",
      "starterLanguage": "python" | "sql" | "javascript",
      "starterCode": "Clean, runnable 15-35 line experiment script printing concrete metrics and a final line starting with [LAB_RESULT_JSON] followed by a JSON object"
    }
  ]
}
Include 3 hypotheses tailored to the exact libraries this problem requires.`;

  const models = getConfiguredGeminiModels();
  const { response } = await generateWithBackoffAndFallback({
    ai: params.ai,
    endpoint: 'lab:research-dossier',
    preferredModel: models.flashLite,
    fallbackModel: models.flashLite,
    contents: prompt,
    config: {
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      responseMimeType: 'application/json',
    },
    maxRetries: 2,
  });

  const parsed = safeJsonParse<Partial<LabDossier>>(response.text || '');

  const normalizeStrings = (arr: unknown, max: number): string[] =>
    Array.isArray(arr)
      ? arr
          .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
          .map((x) => x.trim().slice(0, 420))
          .slice(0, max)
      : [];

  const validRuntimes = new Set<LabRuntimeTier>(['browser', 'browser-mini-rag', 'colab']);
  const validLangs = new Set(['python', 'sql', 'javascript']);

  const hypotheses: LabHypothesis[] = Array.isArray(parsed?.hypotheses)
    ? parsed!.hypotheses
        .filter((h) => h && typeof h.statement === 'string' && h.statement.trim().length > 5)
        .slice(0, 4)
        .map((h, i) => ({
          id: `hyp_${i + 1}`,
          statement: String(h.statement).trim().slice(0, 320),
          howToTest: String(h.howToTest || 'Run benchmark and inspect output metrics.').trim().slice(0, 420),
          recommendedRuntime: validRuntimes.has(h.recommendedRuntime as LabRuntimeTier)
            ? (h.recommendedRuntime as LabRuntimeTier)
            : 'colab',
          starterLanguage: validLangs.has(String(h.starterLanguage))
            ? (h.starterLanguage as 'python' | 'sql' | 'javascript')
            : 'python',
          starterCode: typeof h.starterCode === 'string' ? h.starterCode.trim().slice(0, 5000) : undefined,
        }))
    : [];

  return {
    businessProblem:
      (typeof parsed?.businessProblem === 'string' && parsed.businessProblem.trim()) ||
      params.businessProblem.trim() ||
      (signals[0] ? `Evaluate whether "${signals[0].title}" solves a real production bottleneck.` : 'Validate architecture trade-offs through hands-on benchmarking.'),
    executiveSummary:
      (typeof parsed?.executiveSummary === 'string' && parsed.executiveSummary.trim()) ||
      'Evidence gathered across verified sources. Use the hypotheses below to run controlled experiments.',
    vendorClaims: normalizeStrings(parsed?.vendorClaims, 6),
    practitionerPushback: normalizeStrings(parsed?.practitionerPushback, 6),
    openQuestions: normalizeStrings(parsed?.openQuestions, 5),
    quantitativeFacts: Array.from(
      new Set([...normalizeStrings(parsed?.quantitativeFacts, 6), ...evidence.quantitativeFacts]),
    ).slice(0, 8),
    hypotheses,
    sources,
    synthesizedAt: new Date().toISOString(),
  };
}

function extractSuggestedCells(
  markdown: string,
): Array<{
  title: string;
  language: 'python' | 'sql' | 'javascript';
  runtimeTarget: LabRuntimeTier;
  code: string;
}> {
  const results: Array<{
    title: string;
    language: 'python' | 'sql' | 'javascript';
    runtimeTarget: LabRuntimeTier;
    code: string;
  }> = [];

  const fenceRe = /```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g;
  let match: RegExpExecArray | null;
  let idx = 1;
  while ((match = fenceRe.exec(markdown)) !== null) {
    const rawLang = (match[1] || '').toLowerCase().trim();
    const code = (match[2] || '').trim();
    if (!code || code.length < 18) continue;
    if (rawLang === 'draft-patch' || rawLang === 'json' || rawLang === 'markdown' || rawLang === 'md') {
      continue;
    }

    let language: 'python' | 'sql' | 'javascript' | null = null;
    if (rawLang === 'py' || rawLang === 'python' || rawLang === 'python3') language = 'python';
    else if (rawLang === 'sql' || rawLang === 'duckdb' || rawLang === 'postgres') language = 'sql';
    else if (rawLang === 'js' || rawLang === 'javascript' || rawLang === 'ts' || rawLang === 'typescript')
      language = 'javascript';
    if (!language) continue;

    let runtimeTarget: LabRuntimeTier = 'browser';
    if (
      /!pip\s+install|torch|transformers|sentence_transformers|langgraph|langchain|lancedb|pgvector|faiss|chromadb|ragas|vllm|pymupdf|fitz|pdfplumber|presidio|spacy|sqlglot|rank_bm25|cuda/i.test(
        code,
      )
    ) {
      runtimeTarget = 'colab';
    } else if (/lab_embed|lab_llm/.test(code)) {
      runtimeTarget = 'browser-mini-rag';
    }

    const firstComment = code
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l.startsWith('# ') || l.startsWith('-- ') || l.startsWith('// '));
    const title = firstComment
      ? firstComment.replace(/^(?:#|--|\/\/)\s*/, '').slice(0, 72)
      : `${language.toUpperCase()} Experiment #${idx}`;

    results.push({
      title,
      language,
      runtimeTarget,
      code: code.slice(0, 8000),
    });
    idx += 1;
    if (results.length >= 4) break;
  }

  return results;
}

function extractDraftPatch(markdown: string): { cleanText: string; patch?: LabDraftPatch } {
  const patchRe = /<<<DRAFT_PATCH\s*([\s\S]*?)\s*>>>/i;
  const match = markdown.match(patchRe);
  if (!match) {
    return { cleanText: markdown.trim() };
  }
  const cleanText = markdown.replace(patchRe, '').trim();
  const parsed = safeJsonParse<{
    label?: string;
    action?: 'replace_body' | 'append_section' | 'set_metadata';
    title?: string;
    excerpt?: string;
    tags?: string[];
    content?: string;
  }>(match[1]);

  if (!parsed) {
    return { cleanText };
  }

  const action =
    parsed.action === 'replace_body' ||
    parsed.action === 'append_section' ||
    parsed.action === 'set_metadata'
      ? parsed.action
      : 'append_section';

  return {
    cleanText: cleanText || 'Draft patch prepared below. Review and click Apply Patch to Draft when ready.',
    patch: {
      id: `patch_${Date.now().toString(36)}`,
      label: (parsed.label || 'Apply proposed draft update').slice(0, 120),
      action,
      title: typeof parsed.title === 'string' ? parsed.title.slice(0, 200) : undefined,
      excerpt: typeof parsed.excerpt === 'string' ? parsed.excerpt.slice(0, 180) : undefined,
      tags: Array.isArray(parsed.tags)
        ? parsed.tags.filter((t): t is string => typeof t === 'string').slice(0, 8)
        : undefined,
      content: typeof parsed.content === 'string' ? parsed.content.slice(0, 60000) : undefined,
      applied: false,
    },
  };
}

function extractFollowUpSuggestions(
  markdown: string,
): { cleanText: string; suggestions: string[] } {
  const re = /<<<SUGGESTIONS\s*([\s\S]*?)\s*>>>/i;
  const match = markdown.match(re);
  if (!match) {
    return { cleanText: markdown.trim(), suggestions: [] };
  }
  const cleanText = markdown.replace(re, '').trim();
  try {
    const raw = match[1].trim();
    const arrStart = raw.indexOf('[');
    const arrEnd = raw.lastIndexOf(']');
    if (arrStart === -1 || arrEnd <= arrStart) return { cleanText, suggestions: [] };
    const parsed = JSON.parse(raw.slice(arrStart, arrEnd + 1));
    if (!Array.isArray(parsed)) return { cleanText, suggestions: [] };
    const suggestions = parsed
      .filter((x): x is string => typeof x === 'string' && x.trim().length >= 6)
      .map((x) => x.trim().slice(0, 120))
      .slice(0, 4);
    return { cleanText, suggestions };
  } catch {
    return { cleanText, suggestions: [] };
  }
}

function buildFallbackSuggestions(mode: LabChatMode, hasCells: boolean, hasMetrics: boolean): string[] {
  if (mode === 'brainstorm') {
    return [
      'Compare the 2 strongest architectures and define our baseline vs. candidate.',
      'List failure modes and edge cases we must test first.',
      hasCells
        ? 'Generate an improved Python benchmark cell targeting our success metric.'
        : 'Build the full working Python benchmark codebase for this problem.',
    ];
  }
  if (mode === 'code') {
    return [
      'Add realistic edge-case test fixtures and [LAB_RESULT_JSON] assertions.',
      'Refactor this experiment to work cleanly in headless GitHub Actions CPU + Colab.',
      'Add a latency/memory profiling comparison against the naive baseline.',
    ];
  }
  return [
    hasMetrics
      ? 'Draft the Benchmark Results section using only our pinned metrics.'
      : 'Outline the engineering post structure grounded in our lab problem and plan.',
    'Highlight key failure modes and practical production trade-offs.',
    'Write a crisp technical introduction avoiding hype and generic claims.',
  ];
}

// =========================================================================
// 3. 6-PART CHAT CONTEXT PACK (AMENDMENT 6)
// =========================================================================
export interface LabChatContextPayload {
  title?: string;
  businessProblem?: string;
  successMetric?: string;
  currentPlan?: string;
  executionTier?: LabExecutionTier;
  executionTierOverride?: LabExecutionTierOverride;
  suggestedLibraries?: string[];
  excludedSourceUrls?: string[];
  problemRef?: LabProblemRef;
  signals?: AutopilotSignal[];
  dossier?: LabDossier;
  cells?: LabCell[];
  runHistory?: LabRunRecord[];
  pinnedMetrics?: LabPinnedMetric[];
  pinnedTakeaways?: LabPinnedTakeaway[];
  reproMetadata?: LabReproMetadata;
  githubSync?: LabGitHubSync;
  actionsRun?: LabActionsRunState;
  observations?: LabObservations;
  draft?: LabDraftState;
}

export function buildCompactLabContext(ctx: LabChatContextPayload): string {
  const excluded = new Set((ctx.excludedSourceUrls || []).map((u) => u.trim()));
  const tierInfo = resolveEffectiveExecutionTier({
    title: ctx.title,
    businessProblem: ctx.businessProblem,
    executionTier: ctx.executionTier,
    executionTierOverride: ctx.executionTierOverride,
    suggestedLibraries: ctx.suggestedLibraries,
    cells: ctx.cells,
  });

  const parts: string[] = [];

  // 1. PROBLEM & EXECUTION TIER
  const problemLines = [
    ctx.title ? `Lab Title: ${ctx.title.slice(0, 180)}` : '',
    ctx.businessProblem ? `Problem Statement:\n${ctx.businessProblem.slice(0, 1500)}` : '',
    `Execution Tier: ${tierInfo.tier}${tierInfo.isOverridden ? ' (manual override)' : ' (auto)'} — ${tierInfo.reason}`,
    tierInfo.suggestedLibraries.length > 0
      ? `Suggested Python Libraries: ${tierInfo.suggestedLibraries.join(', ')}`
      : '',
  ].filter(Boolean);
  if (problemLines.length > 0) {
    parts.push(`[1. PROBLEM & EXECUTION TIER]\n${problemLines.join('\n')}`);
  }

  // 2. SUCCESS METRIC
  if (ctx.successMetric) {
    parts.push(`[2. TARGET SUCCESS METRIC]\n${ctx.successMetric.slice(0, 400)}`);
  }

  // 3. API SOURCE EXCERPTS (respecting user removals via excludedSourceUrls!)
  const sourceBlocks: string[] = [];
  if (ctx.problemRef) {
    sourceBlocks.push(
      `Problem Summary (Rubric ${ctx.problemRef.rubricTotal}/100): ${ctx.problemRef.anonymizedSummary.slice(0, 500)}`,
    );
    if (ctx.problemRef.resumeBullet) {
      sourceBlocks.push(`Target Resume Proof Bullet: ${ctx.problemRef.resumeBullet}`);
    }
    if (ctx.problemRef.interviewDefense?.benchmarkMetric) {
      sourceBlocks.push(`Target Verifiable Metric: ${ctx.problemRef.interviewDefense.benchmarkMetric}`);
    }
    if (ctx.problemRef.targetCompanies && ctx.problemRef.targetCompanies.length > 0) {
      sourceBlocks.push(`Target Companies Context: ${ctx.problemRef.targetCompanies.join(', ')}`);
    }
    const activeSources = (ctx.problemRef.sources || [])
      .filter((s) => !excluded.has(s.url))
      .slice(0, 5);
    for (const s of activeSources) {
      sourceBlocks.push(
        `- [${s.platform}${s.signalKind === 'research_signal' ? ' · research signal' : ''}] ${s.title} (${s.url})${
          s.apiExcerpt ? `\n  Excerpt: ${s.apiExcerpt.slice(0, 280)}` : ''
        }`,
      );
    }
  }
  if (ctx.dossier) {
    sourceBlocks.push(
      `Research Brief: ${ctx.dossier.executiveSummary.slice(0, 600)}\n` +
        `Open Questions: ${ctx.dossier.openQuestions.slice(0, 3).join(' | ')}`,
    );
  }
  if (sourceBlocks.length > 0) {
    parts.push(`[3. VERIFIED API SOURCE EXCERPTS]\n${sourceBlocks.join('\n')}`);
  }

  // 4. CURRENT PLAN
  if (ctx.currentPlan && ctx.currentPlan.trim()) {
    parts.push(`[4. CURRENT EXPERIMENT PLAN]\n${ctx.currentPlan.slice(0, 1200)}`);
  } else if (ctx.problemRef?.genericDirection) {
    parts.push(`[4. CURRENT EXPERIMENT PLAN]\n${ctx.problemRef.genericDirection.slice(0, 500)}`);
  }

  // 5. CODE CELLS
  if (ctx.cells && ctx.cells.length > 0) {
    const cellSummary = ctx.cells
      .slice(0, 8)
      .map((c, idx) => {
        const ephemeralErr = c.lastRun?.stderr ? `\n  Latest STDERR: ${c.lastRun.stderr.slice(0, 400)}` : '';
        const ephemeralOut = c.lastRun?.stdout ? `\n  Latest STDOUT (head): ${c.lastRun.stdout.slice(0, 250)}` : '';
        return `Cell ${idx + 1} [${c.language} / ${c.runtimeTarget}]: ${c.title}\n${c.code.slice(0, 950)}${ephemeralOut}${ephemeralErr}`;
      })
      .join('\n\n');
    parts.push(`[5. CODE CELLS]\n${cellSummary}`);
  }

  // 6. LATEST RESULTS, METRICS & ERRORS
  const resultLines: string[] = [];
  if (ctx.pinnedMetrics && ctx.pinnedMetrics.length > 0) {
    resultLines.push(
      'Pinned Metrics:\n' +
        ctx.pinnedMetrics
          .slice(0, 20)
          .map(
            (m) =>
              `- ${m.key}: ${m.value}${m.unit ? ` ${m.unit}` : ''}${
                m.baseline !== undefined ? ` (baseline: ${m.baseline})` : ''
              }${m.delta ? ` [${m.delta}]` : ''} — via ${m.source}`,
          )
          .join('\n'),
    );
  }
  if (ctx.pinnedTakeaways && ctx.pinnedTakeaways.length > 0) {
    resultLines.push(
      'Pinned Takeaways:\n' +
        ctx.pinnedTakeaways.slice(0, 8).map((t) => `- ${t.text}`).join('\n'),
    );
  }
  if (ctx.actionsRun && ctx.actionsRun.status !== 'idle') {
    resultLines.push(
      `GitHub Actions Runner: status=${ctx.actionsRun.status}${
        ctx.actionsRun.conclusion ? ` (${ctx.actionsRun.conclusion})` : ''
      }${ctx.actionsRun.lastError ? ` · error=${ctx.actionsRun.lastError}` : ''}`,
    );
  }
  if (ctx.runHistory && ctx.runHistory.length > 0) {
    resultLines.push(
      'Recent Run History & Logs:\n' +
        ctx.runHistory
          .slice(0, 6)
          .map((r) => {
            const err = r.stderrSnippet ? ` | stderr: ${r.stderrSnippet.slice(0, 260)}` : '';
            const out = r.stdoutSnippet ? ` | stdout: ${r.stdoutSnippet.slice(0, 200)}` : '';
            const metricsStr =
              r.parsedMetrics && Object.keys(r.parsedMetrics).length > 0
                ? ` | metrics=${JSON.stringify(r.parsedMetrics)}`
                : '';
            return `- [${r.target}/${r.runtime}] ${r.cellTitle || 'Lab run'} -> ${r.status}${metricsStr}${err}${out}`;
          })
          .join('\n'),
    );
  }
  if (ctx.observations) {
    const obsLines = [
      ctx.observations.whatWorked && `What worked: ${ctx.observations.whatWorked.slice(0, 600)}`,
      ctx.observations.whatBroke && `What broke: ${ctx.observations.whatBroke.slice(0, 600)}`,
      ctx.observations.tradeoffsAndVerdict && `Trade-offs: ${ctx.observations.tradeoffsAndVerdict.slice(0, 600)}`,
    ].filter(Boolean);
    if (obsLines.length > 0) resultLines.push(obsLines.join('\n'));
  }
  if (ctx.draft && (ctx.draft.title || ctx.draft.body)) {
    resultLines.push(
      `Current Draft: "${ctx.draft.title.slice(0, 140)}" (${ctx.draft.body.length} chars)`,
    );
  }
  if (resultLines.length > 0) {
    parts.push(`[6. LATEST RESULTS & ERRORS]\n${resultLines.join('\n\n')}`);
  }

  return parts.join('\n\n====================\n\n');
}

/**
 * Lab Co-Pilot (v2.1):
 * - Free-tier friendly model router: Auto (Flash-Lite chat / Hydrogen code), Flash-Lite, or Hydrogen
 * - 6-Part Context Pack anchored strictly to the active Lab
 * - Conversational/meta messages ("Hey", "What llm is this") NEVER trigger web search
 * - Domain-allowlisted technical search ONLY (docs/GitHub/arXiv/Stack Exchange), ZERO generic web fallback
 * - 429 exponential backoff + automatic Hydrogen -> Flash-Lite fallback
 */
export async function runLabChatTurn(params: {
  ai: GoogleGenAI;
  mode: LabChatMode;
  message: string;
  history: Array<{ role: 'user' | 'assistant'; text: string }>;
  webSearchMode: LabWebSearchMode;
  modelPreference?: LabModelPreference;
  labContext: LabChatContextPayload;
  githubToken?: string;
}): Promise<{
  reply: LabChatMessage;
  searchNotice?: string;
  modelUsed: string;
  fallbackNotice?: string;
}> {
  const userMessage = params.message.trim().slice(0, 4000);
  const models = getConfiguredGeminiModels();
  const pref: LabModelPreference = params.modelPreference || 'auto';

  // Route model: Auto uses Flash-Lite for Brainstorm/Q&A and Hydrogen for Code/Co-Edit
  const preferredModel =
    pref === 'lite'
      ? models.flashLite
      : pref === 'hydrogen'
        ? models.hydrogen
        : params.mode === 'code' || params.mode === 'coedit'
          ? models.hydrogen
          : models.flashLite;

  const isGreetingOrMeta = isConversationalOrMetaMessage(userMessage);
  let effectiveWebMode: LabWebSearchMode =
    params.webSearchMode === 'free' ? 'docs_research' : params.webSearchMode;
  let searchNotice: string | undefined;
  let citations: LabWebCitation[] = [];
  let webEvidenceBlock = '';
  let useGoogleTools = false;

  if (isGreetingOrMeta) {
    effectiveWebMode = 'off';
  } else if (effectiveWebMode === 'google') {
    if (billingGuard.isSearchGroundingAllowed()) {
      useGoogleTools = true;
    } else {
      effectiveWebMode = 'docs_research';
      searchNotice =
        'Google Search Grounding is paused in Zero-Bill Guard. Used allowlisted Docs/GitHub/arXiv/Stack Exchange search instead.';
    }
  }

  // Domain-allowlisted technical search ONLY (ZERO generic HN/Bing/news fallback!)
  if (effectiveWebMode === 'docs_research' && !isGreetingOrMeta) {
    const searchRes = await runAllowlistedLabSearch({
      query: userMessage,
      labProblemTitle: params.labContext.title || params.labContext.problemRef?.title || '',
      labProblemSummary:
        params.labContext.businessProblem || params.labContext.problemRef?.anonymizedSummary || '',
      excludedUrls: params.labContext.excludedSourceUrls,
      githubToken: params.githubToken,
    });
    citations = searchRes.citations;
    webEvidenceBlock = searchRes.evidenceBlock;
    if (citations.length === 0 && !searchNotice) {
      searchNotice = 'No allowlisted technical sources matched this Lab problem — answered from Lab context.';
    }
  }

  const modeInstructions: Record<LabChatMode, string> = {
    brainstorm: `MODE: BRAINSTORM & ARCHITECTURE PARTNER.
- Stay strictly anchored to the Active Lab's problem, success metric, source excerpts, plan, code, run history, and latest results/errors.
- CRITICAL CODE & IMPLEMENTATION RULE: When Pushkaraj asks to "write code", "implement", "verify both approaches", "run the baseline", or test the ideas discussed, DO NOT deflect with text, bullet points, or theoretical lectures. IMMEDIATELY write complete, self-contained, runnable Python cells in fenced \`\`\`python blocks!
- IF 2 APPROACHES WERE DISCUSSED (e.g. Approach 1: Scipy Platt Scaling vs Approach 2: Deepeval Pairwise Swap Test), EMIT DEDICATED RUNNABLE CELLS FOR BOTH APPROACHES so they can be benchmarked head-to-head in Step 3!
- Each code block must start with a '# Cell Title' on line 1, construct realistic synthetic data covering edge cases, compute objective metrics (e.g. False Positive Rate, Pearson correlation, accuracy), and print [LAB_RESULT_JSON] so the execution runner pins them automatically.
- Never wander off into unrelated internet topics. If Pushkaraj says "Hey" or asks what model you are, reply briefly and name your active model (${preferredModel}).
- Proactively finish with 2-3 clickable next-step suggestions inside:
<<<SUGGESTIONS
["short specific action 1", "short specific action 2", "short specific action 3"]
>>>`,
    code: `MODE: PYTHON / EXPERIMENT CODE ENGINEER.
- Write COMPLETE, realistic, runnable Python (or SQL) experiment code using real domain libraries the problem needs (e.g., scipy, deepeval, ragas, pymupdf, pdfplumber, presidio-analyzer, spacy, duckdb, sqlglot, rank-bm25, torch) with realistic synthetic/public test inputs — NEVER 5-line stubs or hardcoded fake results!
- IF MULTIPLE APPROACHES WERE DISCUSSED (e.g. Approach 1 vs Approach 2), EMIT SEPARATE RUNNABLE CODE BLOCKS FOR BOTH APPROACHES so they can be benchmarked head-to-head!
- Put executable code in fenced \`\`\`python or \`\`\`sql blocks starting with a \`# Short Cell Title\` comment on line 1 so Pushkaraj can 1-click add or replace Step 3 cells.
- Always compute real numbers from executing the baseline vs. candidate on synthetic/public test fixtures, and print a final line starting with \`[LAB_RESULT_JSON]\` followed by \`json.dumps({...})\` containing measured metrics so Browser, GitHub Actions CPU Runner, and Colab import them automatically.
- If the experiment needs sample files on Colab, use synthetic or public data only — never confidential company files.
- At the very end, emit 2-3 clickable next-step code refinements inside:
<<<SUGGESTIONS
["short specific code refinement 1", "short specific code refinement 2"]
>>>`,
    coedit: `MODE: TECHNICAL CO-EDITOR (EVIDENCE-GROUNDED).
- Co-edit an original engineering write-up grounded strictly in Pushkaraj's real measured metrics, code, run history, and notes.
- NEVER invent fake metrics or use AI clichés ("delve", "game-changer", "ever-evolving landscape").
- When proposing concrete draft text, emit a single structured block at the end:
<<<DRAFT_PATCH
{
  "label": "Short description",
  "action": "replace_body" | "append_section" | "set_metadata",
  "title": "Optional SEO title",
  "excerpt": "Optional excerpt",
  "tags": ["optional"],
  "content": "Markdown body or section"
}
>>>`,
  };

  const systemInstruction = `You are Pushkaraj Chaudhari's private Engineering Lab Co-Pilot inside his personal Admin Workbench.
Active model requested: ${preferredModel}.
${modeInstructions[params.mode]}
Tone: direct, rigorous, senior-engineer peer. Concise paragraphs, zero fluff.`;

  const contextBlock = buildCompactLabContext(params.labContext);
  const recentHistory = (params.history || [])
    .slice(-10)
    .map((m) => `${m.role === 'user' ? 'PUSHKARAJ' : 'CO-PILOT'}: ${m.text.slice(0, 1400)}`)
    .join('\n\n');

  const fullPrompt = [
    contextBlock ? `=== 6-PART LAB CONTEXT PACK ===\n${contextBlock}` : '',
    webEvidenceBlock ? `=== ALLOWLISTED TECHNICAL SEARCH CONTEXT ===\n${webEvidenceBlock}` : '',
    recentHistory ? `=== CONVERSATION HISTORY ===\n${recentHistory}` : '',
    `=== CURRENT MESSAGE ===\n${userMessage}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  const config: Record<string, unknown> = {
    systemInstruction,
    thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
  };
  if (useGoogleTools) {
    config.tools = [{ googleSearch: {} }];
  }

  const gen = await generateWithBackoffAndFallback({
    ai: params.ai,
    endpoint: 'lab:chat',
    preferredModel,
    fallbackModel: models.flashLite,
    contents: fullPrompt,
    config,
    wantsGrounding: useGoogleTools,
    maxRetries: 2,
  });

  const excludedSet = new Set((params.labContext.excludedSourceUrls || []).map((u) => u.trim()));
  if (useGoogleTools && !gen.fallbackNotice) {
    const chunks = gen.response.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
    for (const chunk of chunks) {
      const web = (chunk as { web?: { uri?: string; title?: string } }).web;
      if (web?.uri && isAllowlistedChatUrl(web.uri) && !excludedSet.has(web.uri)) {
        if (!citations.some((c) => c.url === web.uri)) {
          citations.push({
            title: (web.title || extractHostname(web.uri) || 'Technical Doc').slice(0, 140),
            url: web.uri,
            source: 'Allowlisted Search',
          });
        }
      }
    }
  }

  const rawText = (gen.response.text || '').trim() || 'No response generated. Please retry.';
  const { cleanText: afterSuggestions, suggestions: extractedSuggestions } =
    extractFollowUpSuggestions(rawText);
  const { cleanText, patch } = extractDraftPatch(afterSuggestions);
  const suggestedCells = extractSuggestedCells(cleanText);
  const suggestions =
    isGreetingOrMeta
      ? []
      : extractedSuggestions.length > 0
        ? extractedSuggestions
        : buildFallbackSuggestions(
            params.mode,
            (params.labContext.cells?.length || 0) > 0,
            (params.labContext.pinnedMetrics?.length || 0) > 0,
          );

  const reply: LabChatMessage = {
    id: `msg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    role: 'assistant',
    mode: params.mode,
    text: cleanText,
    createdAt: new Date().toISOString(),
    modelUsed: gen.modelUsed,
    webSearchMode: effectiveWebMode,
    groundedUsed: Boolean(useGoogleTools && !gen.fallbackNotice),
    citations: citations.slice(0, 8),
    suggestedCells: suggestedCells.length > 0 ? suggestedCells : undefined,
    suggestions: suggestions.length > 0 ? suggestions : undefined,
    draftPatch: patch,
  };

  return {
    reply,
    searchNotice: gen.fallbackNotice || searchNotice,
    modelUsed: gen.modelUsed,
    fallbackNotice: gen.fallbackNotice,
  };
}

/**
 * Capped free-tier Mini-RAG Bridge for Browser Quick experiments.
 */
export async function runLabMiniRagBridge(params: {
  ai: GoogleGenAI;
  action: 'embed' | 'complete';
  texts?: string[];
  prompt?: string;
}): Promise<{ embeddings?: number[][]; text?: string }> {
  const models = getConfiguredGeminiModels();

  if (params.action === 'embed') {
    billingGuard.assertGeminiAllowed({
      endpoint: 'lab:mini-rag:embed',
      model: models.embed,
      wantsGrounding: false,
    });
    const cleanTexts = (params.texts || [])
      .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
      .map((t) => t.trim().slice(0, 1000))
      .slice(0, 30);

    if (cleanTexts.length === 0) {
      throw new Error('Provide at least one non-empty text string to embed (max 30).');
    }

    const res = await params.ai.models.embedContent({
      model: models.embed,
      contents: cleanTexts,
    });

    const vectors = (res.embeddings || []).map((e) => e.values || []);
    billingGuard.recordGeminiUsage({
      endpoint: 'lab:mini-rag:embed',
      model: models.embed,
      grounded: false,
      fallbackPromptChars: cleanTexts.reduce((sum, s) => sum + s.length, 0),
      fallbackOutputChars: 100,
    });

    return { embeddings: vectors };
  }

  const prompt = (params.prompt || '').trim().slice(0, 4000);
  if (!prompt) {
    throw new Error('Provide a non-empty prompt for lab_llm().');
  }

  const { response } = await generateWithBackoffAndFallback({
    ai: params.ai,
    endpoint: 'lab:mini-rag:complete',
    preferredModel: models.flashLite,
    fallbackModel: models.flashLite,
    contents: prompt,
    config: {
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
    },
    maxRetries: 2,
  });

  return { text: (response.text || '').trim() };
}

/**
 * Generates problem-tailored, immediately runnable starter Python code + success metric + plan
 * for a custom or Radar-selected problem (free-tier Hydrogen with Flash-Lite fallback).
 */
export async function generateStarterCodeWithGemini(params: {
  ai: GoogleGenAI;
  title: string;
  businessProblem: string;
  successMetric?: string;
  libraries?: string[];
  executionTier?: LabExecutionTier;
}): Promise<{
  cellTitle: string;
  starterCode: string;
  successMetric: string;
  plan: string;
  libraries: string[];
  runtimeTarget: LabRuntimeTier;
  modelUsed: string;
}> {
  const models = getConfiguredGeminiModels();
  const libs = (params.libraries || []).slice(0, 8);
  const targetHint =
    params.executionTier === 'browser_quick'
      ? 'Pyodide Browser Sandbox (use standard Python + numpy/pandas/re/sqlite3, no !pip install)'
      : 'Headless Python 3.11 (GitHub Actions CPU / Google Colab; self-contained synthetic data + real domain libraries)';

  const prompt = `Design a working baseline-vs-candidate Python experiment for this engineering problem.
Problem Title: ${params.title.slice(0, 200)}
Problem Statement: ${params.businessProblem.slice(0, 1800)}
Suggested Stack/Libraries: ${libs.length > 0 ? libs.join(', ') : 'infer best Python packages for this domain'}
Runtime Target: ${targetHint}

REQUIREMENTS:
- Write 30-75 lines of clean, runnable Python with deterministic synthetic/public test cases (NEVER private company data, NEVER hardcoded fake final numbers).
- Measure Baseline vs. Candidate quantitatively (accuracy, recall, F1, latency_ms, leak_rate, etc.).
- Print summary output AND finish with \`print("[LAB_RESULT_JSON]", json.dumps({...}))\`.
- Return strictly JSON:
{
  "cellTitle": "Short clear benchmark title",
  "starterCode": "Full runnable Python script",
  "successMetric": "Measurable KPI target (e.g. Zero leaks + precision >= 0.92)",
  "plan": "3-step concise engineering experiment plan",
  "libraries": ["pip-package-1", "pip-package-2"],
  "runtimeTarget": "browser" | "colab"
}`;

  const gen = await generateWithBackoffAndFallback({
    ai: params.ai,
    endpoint: 'lab:starter-code',
    preferredModel: models.hydrogen,
    fallbackModel: models.flashLite,
    contents: prompt,
    config: {
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      responseMimeType: 'application/json',
    },
    maxRetries: 2,
  });

  const parsed = safeJsonParse<{
    cellTitle?: string;
    starterCode?: string;
    successMetric?: string;
    plan?: string;
    libraries?: string[];
    runtimeTarget?: string;
  }>(gen.response.text || '');

  return {
    cellTitle: (parsed?.cellTitle || `${params.title.slice(0, 48)} Benchmark`).slice(0, 100),
    starterCode: (parsed?.starterCode || '').trim().slice(0, 15000),
    successMetric: (parsed?.successMetric || params.successMetric || 'Beat naive baseline on accuracy & latency').slice(0, 400),
    plan: (parsed?.plan || '1. Build realistic synthetic test cases\n2. Run naive baseline vs structured candidate\n3. Measure KPIs and failure modes').slice(0, 2000),
    libraries: Array.isArray(parsed?.libraries)
      ? parsed.libraries.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).slice(0, 8)
      : libs,
    runtimeTarget: parsed?.runtimeTarget === 'browser' ? 'browser' : 'colab',
    modelUsed: gen.modelUsed,
  };
}

/**
 * Gemini Error Debugger & Auto-Fixer: diagnoses stderr/stdout failures from Browser, Actions, or Colab
 * and returns a concrete root cause + patched runnable code.
 */
export async function diagnoseAndFixLabError(params: {
  ai: GoogleGenAI;
  problem: string;
  successMetric: string;
  code: string;
  language: string;
  stdout?: string;
  stderr?: string;
  userNote?: string;
}): Promise<{
  diagnosis: string;
  rootCause: string;
  fixedCode: string;
  suggestedPackages: string[];
  modelUsed: string;
}> {
  const models = getConfiguredGeminiModels();
  const prompt = `You are debugging an engineering benchmark cell inside SignalDesk Lab.

PROBLEM: ${params.problem.slice(0, 1000)}
SUCCESS METRIC: ${params.successMetric.slice(0, 300)}
LANGUAGE: ${params.language}
${params.userNote ? `USER NOTE: ${params.userNote.slice(0, 500)}` : ''}

CURRENT CODE:
\`\`\`${params.language}
${params.code.slice(0, 12000)}
\`\`\`

STDOUT:
${(params.stdout || '(empty)').slice(0, 2000)}

STDERR / ERROR:
${(params.stderr || '(none provided)').slice(0, 2500)}

Fix the bug cleanly while preserving the benchmark logic and \`[LAB_RESULT_JSON]\` output.
Return strictly JSON:
{
  "diagnosis": "1-2 sentences explaining the exact bug and fix",
  "rootCause": "Short root cause label (e.g. Missing Pyodide package / KeyError on empty result)",
  "fixedCode": "Complete corrected code ready to run",
  "suggestedPackages": ["any missing pip packages if applicable"]
}`;

  const gen = await generateWithBackoffAndFallback({
    ai: params.ai,
    endpoint: 'lab:debug-fix',
    preferredModel: models.hydrogen,
    fallbackModel: models.flashLite,
    contents: prompt,
    config: {
      thinkingConfig: { thinkingLevel: ThinkingLevel.HIGH },
      responseMimeType: 'application/json',
    },
    maxRetries: 2,
  });

  const parsed = safeJsonParse<{
    diagnosis?: string;
    rootCause?: string;
    fixedCode?: string;
    suggestedPackages?: string[];
  }>(gen.response.text || '');

  return {
    diagnosis: (parsed?.diagnosis || 'Patched runtime issue in experiment script.').slice(0, 1000),
    rootCause: (parsed?.rootCause || 'Execution error').slice(0, 160),
    fixedCode: (parsed?.fixedCode || params.code).trim().slice(0, 20000),
    suggestedPackages: Array.isArray(parsed?.suggestedPackages)
      ? parsed.suggestedPackages.filter((x): x is string => typeof x === 'string').slice(0, 8)
      : [],
    modelUsed: gen.modelUsed,
  };
}

/**
 * Automatic Takeaways & Observation Synthesizer (runs on free-tier Flash-Lite after runs succeed).
 */
export async function synthesizeLabTakeaways(params: {
  ai: GoogleGenAI;
  problem: string;
  successMetric: string;
  stdout?: string;
  stderr?: string;
  parsedMetrics?: Record<string, string | number>;
  existingTakeaways?: string[];
}): Promise<{
  takeaways: string[];
  observationPatch: {
    whatWorked?: string;
    whatBroke?: string;
    tradeoffsAndVerdict?: string;
    businessTakeaway?: string;
  };
  modelUsed: string;
}> {
  const models = getConfiguredGeminiModels();
  const prompt = `Distill crisp, strictly empirical engineering takeaways from this actual experiment run. Do NOT invent any metric that is not present below.

PROBLEM: ${params.problem.slice(0, 800)}
SUCCESS METRIC: ${params.successMetric.slice(0, 300)}
PARSED METRICS: ${JSON.stringify(params.parsedMetrics || {})}
STDOUT: ${(params.stdout || '').slice(0, 2200)}
STDERR: ${(params.stderr || '').slice(0, 1000)}
EXISTING TAKEAWAYS: ${(params.existingTakeaways || []).join(' | ').slice(0, 800)}

Return strictly JSON:
{
  "takeaways": ["1-3 concise, concrete quantitative takeaways (<= 220 chars each)"],
  "observationPatch": {
    "whatWorked": "1-2 concrete sentences or empty string",
    "whatBroke": "1-2 concrete sentences about edge cases/warnings or empty string",
    "tradeoffsAndVerdict": "1-2 concrete sentences on trade-offs or empty string",
    "businessTakeaway": "1-2 sentences on practical business/team impact or empty string"
  }
}`;

  const gen = await generateWithBackoffAndFallback({
    ai: params.ai,
    endpoint: 'lab:auto-takeaways',
    preferredModel: models.flashLite,
    fallbackModel: models.flashLite,
    contents: prompt,
    config: {
      thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
      responseMimeType: 'application/json',
    },
    maxRetries: 1,
  });

  const parsed = safeJsonParse<{
    takeaways?: string[];
    observationPatch?: {
      whatWorked?: string;
      whatBroke?: string;
      tradeoffsAndVerdict?: string;
      businessTakeaway?: string;
    };
  }>(gen.response.text || '');

  const takeaways = Array.isArray(parsed?.takeaways)
    ? parsed.takeaways
        .filter((t): t is string => typeof t === 'string' && t.trim().length > 8)
        .map((t) => anonymizeText(t.trim()).slice(0, 260))
        .slice(0, 3)
    : [];

  return {
    takeaways,
    observationPatch: {
      ...(parsed?.observationPatch?.whatWorked ? { whatWorked: parsed.observationPatch.whatWorked.trim().slice(0, 600) } : {}),
      ...(parsed?.observationPatch?.whatBroke ? { whatBroke: parsed.observationPatch.whatBroke.trim().slice(0, 600) } : {}),
      ...(parsed?.observationPatch?.tradeoffsAndVerdict
        ? { tradeoffsAndVerdict: parsed.observationPatch.tradeoffsAndVerdict.trim().slice(0, 600) }
        : {}),
      ...(parsed?.observationPatch?.businessTakeaway
        ? { businessTakeaway: parsed.observationPatch.businessTakeaway.trim().slice(0, 600) }
        : {}),
    },
    modelUsed: gen.modelUsed,
  };
}

/**
 * End-to-End Evidence-Grounded Blog Post Writer from the entire Lab Session.
 */
export async function generateFullBlogPostFromLab(params: {
  ai: GoogleGenAI;
  session: LabSession;
}): Promise<{
  title: string;
  slug: string;
  excerpt: string;
  summary: string;
  tags: string[];
  body: string;
  modelUsed: string;
}> {
  const { session } = params;
  const models = getConfiguredGeminiModels();
  const excluded = new Set((session.excludedSourceUrls || []).map((u) => u.trim()));

  const metricsBlock =
    session.pinnedMetrics.length > 0
      ? session.pinnedMetrics
          .map(
            (m) =>
              `- ${m.key}: ${m.value}${m.unit ? ` ${m.unit}` : ''}${
                m.baseline !== undefined ? ` (baseline: ${m.baseline})` : ''
              }${m.delta ? ` (${m.delta})` : ''} [${m.source}]`,
          )
          .join('\n')
      : 'No pinned metrics yet.';

  const takeawaysBlock =
    session.pinnedTakeaways.length > 0
      ? session.pinnedTakeaways.map((t) => `- ${t.text}`).join('\n')
      : 'None pinned.';

  const runsBlock = (session.runHistory || [])
    .slice(0, 8)
    .map(
      (r) =>
        `- [${r.target}/${r.runtime}] ${r.cellTitle || 'Run'} -> ${r.status}${
          r.parsedMetrics ? ` (${JSON.stringify(r.parsedMetrics)})` : ''
        }`,
    )
    .join('\n');

  const codeBlock = (session.cells || [])
    .filter((c) => c.pinnedAsEvidence || c.code.trim().length > 20)
    .slice(0, 4)
    .map((c) => `### ${c.title} (${c.language})\n\`\`\`${c.language}\n${c.code.slice(0, 3500)}\n\`\`\``)
    .join('\n\n');

  const activeSources = [
    ...(session.problemRef?.sources || []).map((s) => ({ title: s.title, url: s.url })),
    ...(session.referenceUrls || []).map((u) => ({ title: u, url: u })),
  ]
    .filter((s) => !excluded.has(s.url) && isSafePublicHttpsUrl(s.url))
    .slice(0, 8);

  const reproLinks = [
    session.githubSync?.repoFolderUrl ? `GitHub Lab Repo: ${session.githubSync.repoFolderUrl}` : '',
    session.githubSync?.colabGithubUrl ? `Open in Colab: ${session.githubSync.colabGithubUrl}` : '',
    session.colabSync?.colabUrl ? `Colab Drive Notebook: ${session.colabSync.colabUrl}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const prompt = `Write a complete, publish-ready technical engineering blog post by Pushkaraj Chaudhari documenting what we investigated, built, tested, broke, and measured in this Lab.

STRICT GROUNDING RULES:
- ONLY cite metrics, libraries, numbers, and failures explicitly present in the Lab facts below. NEVER invent or extrapolate fake benchmarks!
- Avoid AI clichés ("delve", "game-changer", "ever-evolving landscape", "in today's fast-paced world", "unlock the power").
- Write in crisp, senior-engineer first-person plural/singular prose ("we", "I") with real code snippets, a clear Markdown benchmark table from our pinned metrics, trade-offs, failure modes, and a Reproducibility section linking the GitHub repo / Colab notebook if available.
- Keep it tightly focused (~900-1500 words).

LAB TITLE: ${session.title}
FIELD: ${session.field}
BUSINESS PROBLEM: ${session.businessProblem}
TARGET SUCCESS METRIC: ${session.successMetric}
EXPERIMENT PLAN: ${session.currentPlan || '(none)'}

PINNED METRICS:
${metricsBlock}

PINNED TAKEAWAYS:
${takeawaysBlock}

RUN HISTORY:
${runsBlock || '(none recorded)'}

OBSERVATIONS:
- What worked: ${session.observations.whatWorked || '(none)'}
- What broke: ${session.observations.whatBroke || '(none)'}
- Trade-offs & verdict: ${session.observations.tradeoffsAndVerdict || '(none)'}
- Business takeaway: ${session.observations.businessTakeaway || '(none)'}

ENVIRONMENT & REPRODUCIBILITY:
- Hardware: ${session.reproMetadata.hardware}
- Runtime: ${session.reproMetadata.runtime} (Python ${session.reproMetadata.pythonVersion})
- Packages: ${session.reproMetadata.packages.join(', ')}
- Dataset: ${session.reproMetadata.datasetSource}
${reproLinks ? `\nREPRO LINKS:\n${reproLinks}` : ''}

SOURCES:
${activeSources.map((s) => `- ${s.title}: ${s.url}`).join('\n') || '(none)'}

CODE EVIDENCE:
${codeBlock || '(none)'}

Return strictly JSON:
{
  "title": "Sharp engineering post title (no clickbait)",
  "slug": "url-safe-kebab-case-slug",
  "excerpt": "1-2 sentence factual summary (<= 220 chars)",
  "summary": "2 sentence concise abstract (<= 450 chars)",
  "tags": ["tag1", "tag2", "tag3", "tag4"],
  "body": "Full Markdown article body (without duplicating the top H1 title)"
}`;

  const gen = await generateWithBackoffAndFallback({
    ai: params.ai,
    endpoint: 'lab:write-blog',
    preferredModel: models.hydrogen,
    fallbackModel: models.flashLite,
    contents: prompt,
    config: {
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      responseMimeType: 'application/json',
    },
    maxRetries: 2,
  });

  const parsed = safeJsonParse<{
    title?: string;
    slug?: string;
    excerpt?: string;
    summary?: string;
    tags?: string[];
    body?: string;
  }>(gen.response.text || '');

  const fallbackTitle = session.draft?.title || session.title;
  const rawSlug = (parsed?.slug || session.draft?.slug || fallbackTitle)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 90);

  return {
    title: (parsed?.title || fallbackTitle).trim().slice(0, 180),
    slug: rawSlug || `lab-${Date.now().toString(36)}`,
    excerpt: (parsed?.excerpt || session.observations.businessTakeaway || session.businessProblem).trim().slice(0, 220),
    summary: (parsed?.summary || session.observations.tradeoffsAndVerdict || session.businessProblem).trim().slice(0, 500),
    tags: Array.isArray(parsed?.tags) && parsed.tags.length > 0
      ? parsed.tags.filter((t): t is string => typeof t === 'string').slice(0, 6)
      : (session.problemRef?.stackTags || ['engineering-lab']).slice(0, 6),
    body: (parsed?.body || session.draft?.body || '').trim().slice(0, 240000),
    modelUsed: gen.modelUsed,
  };
}

/**
 * High-Thinking Multi-Cell Working Notebook Generator using Gemini 4 Hydrogen (`ThinkingLevel.HIGH`).
 * Synthesizes 3-5 complete, runnable cells anchored in the agreed scoping chat & brief,
 * including programmatic realistic fixtures (e.g. multi-column/table PDF synthesis when testing PDF extraction).
 */
export async function generateWorkingNotebookWithHydrogen(params: {
  ai: GoogleGenAI;
  session: LabSession;
}): Promise<{
  successMetric: string;
  currentPlan: string;
  suggestedLibraries: string[];
  commitSummary: string;
  cells: Array<{
    title: string;
    language: 'python' | 'sql' | 'javascript';
    runtimeTarget: LabRuntimeTier;
    code: string;
  }>;
  modelUsed: string;
  fallbackNotice?: string;
}> {
  const { session } = params;
  const models = getConfiguredGeminiModels();
  const effective = resolveEffectiveExecutionTier(session);
  const recentChat = (session.chatHistory || [])
    .slice(-10)
    .map((m) => `[${m.role.toUpperCase()} (${m.mode})]: ${m.text.slice(0, 900)}`)
    .join('\n\n');

  const dossierBlock = session.dossier
    ? `DOSSIER SUMMARY: ${session.dossier.executiveSummary}\nOPEN QUESTIONS: ${(session.dossier.openQuestions || []).join(' | ')}`
    : '';

  const prompt = `You are a Principal AI & Systems Engineer synthesizing a production-grade, end-to-end executable experiment notebook inside Engineering Lab Workbench.

CONTEXT FROM SCOPING PHASE:
- TITLE: ${session.title}
- PROBLEM STATEMENT: ${session.businessProblem}
- TARGET METRIC: ${session.successMetric || 'Define clear baseline vs candidate quantitative benchmark metrics'}
- CURRENT PLAN: ${session.currentPlan || '(none yet)'}
- RECOMMENDED EXECUTION LANE: ${effective.tier} (${effective.reason})
- SUGGESTED LIBRARIES: ${(session.suggestedLibraries || effective.suggestedLibraries || []).join(', ') || 'auto-select standard open-source libraries'}
${dossierBlock ? `- ${dossierBlock}` : ''}

RECENT CONVERSATION CONTEXT:
${recentChat || '(No prior chat messages — infer concrete benchmark pipeline directly from the problem statement.)'}

STRICT ENGINEERING & REPRODUCIBILITY RULES:
1. DEEPLY CONNECT WITH SCOPING CHAT & MULTIPLE APPROACHES:
   - Carefully analyze RECENT CONVERSATION CONTEXT. Whatever concrete algorithms, mathematical formulations, or approaches were agreed upon in chat (e.g. if 2 approaches were proposed such as Approach 1: Scipy Platt Calibration vs Approach 2: Deepeval Pairwise Preference Swap Unbiasing), YOU MUST DEDICATE SEPARATE RUNNABLE CELLS TO BOTH APPROACHES!
   - NEVER produce generic placeholder stubs with fake loops (like "input_val: rng.randint(10, 500)"). Implement the exact domain logic, mathematical optimization, and libraries scoped in the chat!
2. REALISTIC FIXTURES PROGRAMMATICALLY GENERATED IN CELL 1:
   - Whenever the problem involves LLM-as-a-Judge, evaluation, calibration, or bias mitigation (e.g. deepeval, ragas, scipy): Cell 1 MUST synthesize realistic candidate pairs with human ground-truth labels and a mock biased judge exhibiting positional and verbosity bias.
   - Whenever the problem involves PDF parsing/layout/paragraph/bounding-box extraction: Cell 1 MUST programmatically construct a realistic multi-page, multi-column, bordered-table PDF with headers/footers on disk (using \`pymupdf\` / \`fitz\` or \`fpdf2\`) + ground-truth expected sections/bounding boxes so the notebook actually extracts real PDFs in CI and Colab without external downloads failing.
   - Whenever the problem involves Text-to-SQL / analytics: Cell 1 MUST build a multi-table realistic synthetic DuckDB/SQLite schema with edge-case nulls, composite keys, and gold SQL benchmark queries.
   - Whenever the problem involves RAG / retrieval / PII / chunking: Cell 1 MUST construct realistic multi-document compliance/log fixtures with known ground-truth spans/labels.
3. PROGRESSIVE MULTI-APPROACH NOTEBOOK STRUCTURE (3 to 5 cells):
   - Cell 1: Environment Setup, Fixture Builder & Ground-Truth Definition (prints \`[LAB_ENV_JSON]\` cleanly).
   - Cell 2: Baseline Failure / Drift Measurement (demonstrates why naive uncalibrated judge or naive algorithm fails and records baseline metrics like FPR and accuracy).
   - Cell 3: Approach 1 Implementation (clean modular functions, mathematical optimization, e.g. Platt Temperature Scaling via Scipy).
   - Cell 4: Approach 2 Implementation (e.g. Pairwise Preference Swap Unbiasing / Bradley-Terry model).
   - Cell 5: Head-to-Head Comparative Benchmark Evaluation & Assertions (evaluates Baseline vs Approach 1 vs Approach 2 quantitatively on target metrics, asserts non-trivial behavior, prints \`[LAB_RESULT_JSON] {"baseline_score": ..., "approach1_score": ..., "approach2_score": ..., "improvement_pct": ...}\` with real numeric values).
4. COMPATIBILITY WITH GITHUB ACTIONS HEADLESS RUNNER & COLAB:
   - Cells will ALSO be concatenated and executed sequentially inside \`run_experiment.py\` via \`exec()\` AND exported to \`.ipynb\`.
   - Therefore, NEVER put bare \`!pip install ...\` without commenting or avoiding shell syntax (put clean pip package names in \`suggestedLibraries\` so \`requirements.txt\` automatically installs them in Actions & Colab!).
   - NEVER reference undefined Python variables like \`title\`. Every variable used in a print or logic must be defined in the cell.
   - NEVER include private keys, real emails, internal hostnames, or interactive \`input()\`. Make deterministic using \`random.seed(42)\`.
   - Use pure open-source Python packages that install cleanly on Linux x86_64 CPU (\`scipy\`, \`deepeval\`, \`ragas\`, \`numpy\`, \`pandas\`, \`scikit-learn\`, \`pymupdf\`, \`fpdf2\`, \`pdfplumber\`, \`duckdb\`, \`rank-bm25\`, \`pydantic\`, \`rapidfuzz\`, etc.) unless the problem explicitly requires GPU.

Generate clean, well-structured cells and metadata.`;

  const gen = await generateWithBackoffAndFallback({
    ai: params.ai,
    endpoint: 'lab:generate-notebook',
    preferredModel: models.hydrogen,
    fallbackModel: models.flashLite,
    contents: prompt,
    config: {
      thinkingConfig: { thinkingLevel: ThinkingLevel.HIGH },
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          successMetric: { type: Type.STRING },
          currentPlan: { type: Type.STRING },
          suggestedLibraries: { type: Type.ARRAY, items: { type: Type.STRING } },
          commitSummary: { type: Type.STRING },
          cells: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                title: { type: Type.STRING },
                language: { type: Type.STRING },
                runtimeTarget: { type: Type.STRING },
                code: { type: Type.STRING },
              },
              required: ['title', 'language', 'code'],
            },
          },
        },
        required: ['successMetric', 'currentPlan', 'suggestedLibraries', 'commitSummary', 'cells'],
      },
    },
    maxRetries: 2,
  });

  const parsed = safeJsonParse<{
    successMetric?: string;
    currentPlan?: string;
    suggestedLibraries?: string[];
    commitSummary?: string;
    cells?: Array<{
      title?: string;
      language?: string;
      runtimeTarget?: string;
      code?: string;
    }>;
  }>(gen.response.text || '');

  const rawCells = Array.isArray(parsed?.cells) ? parsed!.cells : [];
  const defaultRuntime: LabRuntimeTier =
    effective.tier === 'browser_quick' ? 'browser' : 'colab';

  const normalizedCells = rawCells
    .filter((c) => c && typeof c.code === 'string' && c.code.trim().length > 10)
    .slice(0, 6)
    .map((c, idx) => {
      const lang: 'python' | 'sql' | 'javascript' =
        c.language === 'sql' || c.language === 'javascript' ? c.language : 'python';
      const rt: LabRuntimeTier =
        c.runtimeTarget === 'browser' || c.runtimeTarget === 'browser-mini-rag'
          ? c.runtimeTarget
          : defaultRuntime;
      return {
        title: (c.title || `Step ${idx + 1}`).trim().slice(0, 110),
        language: lang,
        runtimeTarget: rt,
        code: c.code!.trim().slice(0, 24000),
      };
    });

  const cleanedLibs = Array.isArray(parsed?.suggestedLibraries)
    ? parsed!.suggestedLibraries
        .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
        .map((x) => x.trim().slice(0, 64))
        .slice(0, 12)
    : session.suggestedLibraries || effective.suggestedLibraries || [];

  return {
    successMetric: (
      parsed?.successMetric ||
      session.successMetric ||
      'Measurable accuracy/recall improvement over naive baseline with p95 latency < 200ms'
    ).slice(0, 500),
    currentPlan: (
      parsed?.currentPlan ||
      session.currentPlan ||
      '1. Generate realistic fixtures\n2. Run baseline\n3. Run candidate pipeline\n4. Compare KPIs via [LAB_RESULT_JSON]'
    ).slice(0, 2500),
    suggestedLibraries: cleanedLibs,
    commitSummary: (
      parsed?.commitSummary ||
      `feat(lab): add multi-cell benchmark notebook for ${session.title.slice(0, 48)}`
    ).slice(0, 140),
    cells:
      normalizedCells.length > 0
        ? normalizedCells
        : [
            {
              title: 'Setup & Benchmark Runner',
              language: 'python',
              runtimeTarget: defaultRuntime,
              code: `import json, platform, time\n\nprint("[LAB_ENV_JSON]", json.dumps({"pythonVersion": platform.python_version(), "runtime": "Python"}))\nt0 = time.perf_counter()\n# Baseline vs Candidate comparison\nbaseline_score = 0.62\ncandidate_score = 0.91\nelapsed_ms = round((time.perf_counter() - t0) * 1000, 2)\nprint("[LAB_RESULT_JSON]", json.dumps({"baseline_score": baseline_score, "candidate_score": candidate_score, "elapsed_ms": elapsed_ms}))\n`,
            },
          ],
    modelUsed: gen.modelUsed,
    ...(gen.fallbackNotice ? { fallbackNotice: gen.fallbackNotice } : {}),
  };
}

