import type {
  AutopilotAuditReport,
  AutopilotSource,
  AutopilotSourceId,
  NarrativeArcId,
} from '../types.ts';
import { formatSeoPageTitle, truncateAtWordBoundary } from './seoFormatting.ts';

export const DEFAULT_AUTOPILOT_BEATS = [
  'AI Engineering, RAG, and Agents',
  'Databases, SQL, and Backend Systems',
  'Broader Tech and Industry News',
  'Open Source and Developer Tools',
] as const;

export const ALL_AUTOPILOT_SOURCES: ReadonlyArray<{
  id: AutopilotSourceId;
  label: string;
  hint: string;
  free: boolean;
}> = [
  { id: 'google-news', label: 'Google News', hint: 'Multi-publisher tech & AI news', free: true },
  { id: 'bing-news', label: 'Bing News', hint: 'Independent global news index', free: true },
  { id: 'hacker-news', label: 'Hacker News', hint: 'Algolia stories & engineer threads', free: true },
  { id: 'tech-press', label: 'Tech Press RSS', hint: 'Ars, TechCrunch, Verge, Cloudflare, InfoQ', free: true },
  { id: 'github', label: 'GitHub Rising', hint: 'Fast-growing open-source repos', free: true },
  { id: 'arxiv', label: 'arXiv Papers', hint: 'Live CS.AI, ML, DB & systems papers', free: true },
  { id: 'huggingface', label: 'Hugging Face Papers', hint: 'Daily trending ML research', free: true },
  { id: 'lobsters', label: 'Lobste.rs', hint: 'Systems & backend discussions', free: true },
  { id: 'dev-to', label: 'DEV Community', hint: 'Practical developer tutorials', free: true },
  { id: 'web-search', label: 'Google Search (AI)', hint: 'Optional Gemini Search Grounding', free: false },
];

export const DEFAULT_WRITING_PROMPT = `Write like a sharp senior systems & AI engineer who ships production code — never like a textbook or content marketer.

HOW TO MAKE IT INTERESTING (NON-BORING):
1. Hook in the first two lines: Start directly with the surprising bottleneck, cost cliff, architecture mistake, or industry shift happening right now. Zero warm-up throat clearing.
2. Take a real stance: Never end sections with wishy-washy "it depends on your use case" filler. Explain clearly what breaks at scale, what is hype vs durable, and what choice you would actually make.
3. Vary rhythm & pacing: Mix crisp 1-line observations with tight technical paragraphs. Contrast real production constraints (latency, memory, p99 tail, cost per 1M tokens) against glossy launch announcements.
4. Smart formatting per topic: Include runnable SQL, Python/TypeScript, or config snippets ONLY when explaining real mechanics or queries; use Markdown comparison tables when weighing architectures or benchmarks; keep pure strategy/industry pieces tight and narrative-driven without forced fake code.
5. Strictly original & human: Synthesize across all checked websites, never mention fake coworker names ("Sarah", "Alex"), and never repeat robotic transitions.`;

export interface NarrativeArcSpec {
  id: NarrativeArcId;
  label: string;
  blueprint: string;
}

export const NARRATIVE_ARCS: readonly NarrativeArcSpec[] = [
  {
    id: 'failure-mode-autopsy',
    label: 'Failure-Mode Autopsy',
    blueprint:
      'Open with a concrete production failure or brittle assumption engineers hit right now, trace the root cause layer by layer, compare what breaks vs what holds up, and close with guardrails you can ship this week.',
  },
  {
    id: 'architecture-tradeoffs',
    label: 'Architecture Trade-Off Matrix',
    blueprint:
      'Frame a real engineering decision triggered by recent developments, contrast 2–3 serious architectural options with a markdown comparison table (latency, memory, operational overhead, failure modes), and give a clear practitioner verdict.',
  },
  {
    id: 'under-the-hood-trace',
    label: 'Under-the-Hood Request Trace',
    blueprint:
      'Trace one real query, packet, payload, or document end-to-end through the system step by step—showing intermediate representations, concrete code or SQL/JSON payloads, and where hidden bottlenecks live.',
  },
  {
    id: 'practitioner-field-notes',
    label: 'Practitioner Field Notes',
    blueprint:
      'Cut through the week’s hype with calm, first-principles field notes: what actually changed, what skeptical engineers on Hacker News/GitHub are pushing back on, what remains unsolved, and what is worth adopting vs ignoring.',
  },
  {
    id: 'constraints-and-benchmarks',
    label: 'Constraints & Bottlenecks Deep-Dive',
    blueprint:
      'Anchor the piece around hard system constraints—throughput, p99 latency, token/compute economics, or storage layout—using concrete numbers, realistic sizing math, and reproducible snippets.',
  },
  {
    id: 'first-principles-rebuild',
    label: 'First-Principles Rebuild',
    blueprint:
      'Strip away marketing terminology and rebuild the core mechanism from scratch in ~40 lines of clean code or pseudocode, then show why real production deployments add complexity on top of that minimal core.',
  },
] as const;

export function pickNextNarrativeArc(recentArcs: string[] = []): NarrativeArcSpec {
  const recentSet = new Set(recentArcs.slice(0, 4));
  const candidates = NARRATIVE_ARCS.filter((arc) => !recentSet.has(arc.id));
  const pool = candidates.length > 0 ? candidates : NARRATIVE_ARCS;
  const idx = Math.floor(Math.random() * pool.length);
  return pool[idx] || NARRATIVE_ARCS[0];
}

export function getNarrativeArcLabel(id: string): string {
  return NARRATIVE_ARCS.find((a) => a.id === id)?.label || 'Practitioner Field Notes';
}

export const BANNED_AI_CLICHES: readonly string[] = [
  'in today\'s fast-paced world',
  'in today’s fast-paced world',
  'in an era where',
  'in the ever-evolving',
  'ever-evolving landscape',
  'rapidly evolving landscape',
  'delve into',
  'let\'s delve',
  'let’s delve',
  'a testament to',
  'stands as a testament',
  'rich tapestry',
  'tapestry of',
  'game-changer',
  'game changer',
  'paradigm shift',
  'unlock the full potential',
  'unleash the power',
  'harness the power',
  'revolutionize the way',
  'seamlessly integrate',
  'navigating the complexities',
  'navigate the landscape',
  'it is worth noting that',
  'it\'s important to note that',
  'in conclusion,',
  'to sum up,',
  'without further ado',
  'buckle up',
  'dive deep into',
  'let\'s dive in',
  'let’s dive in',
  'at the end of the day',
  'cutting-edge solution',
  'synergy',
  'embark on a journey',
  'let\'s unpack',
  'let’s unpack',
  'in the realm of',
  'it\'s no secret that',
  'it’s no secret that',
  'stands out as a beacon',
  'paves the way for',
  'redefines the boundaries',
  'not just a buzzword',
];

// Patterns that catch classic fictional-persona storytelling ("Meet Sarah, a backend engineer...", "Imagine Alex working at...")
const FICTIONAL_PERSONA_PATTERNS: readonly RegExp[] = [
  /\b(?:[Mm]eet|[Ii]magine|[Cc]onsider|[Pp]icture|[Ss]uppose)\s+([A-Z][a-z]{2,14})(?:,\s+(?:a|an|the)\s+(?:senior|staff|lead|junior|backend|frontend|ml|ai|data|software|devops|platform)?\s*(?:engineer|developer|architect|founder|analyst|manager|student)|(?:\s+at|\s+who|\s+works|\s+runs|\s+manages))\b/g,
  /\b([A-Z][a-z]{2,14})\s+(?:sits at|stares at|opens|deploys|wakes up at|gets paged at)\s+(?:his|her|their)\s+(?:desk|laptop|terminal|pager|monitor|screen)\b/g,
  /\b(?:[Oo]ur engineer|[Aa] developer named|[Aa]n engineer named)\s+([A-Z][a-z]{2,14})\b/g,
];

export function estimateArticleWords(body: string): number {
  const plain = (body || '')
    .replace(/```[\s\S]*?```/g, ' code ')
    .replace(/[#*_`>|[\]()-]/g, ' ')
    .trim();
  if (!plain) return 0;
  return plain.split(/\s+/).filter(Boolean).length;
}

/**
 * Computes sentence-length rhythm variation (burstiness, 0..100).
 * Monotonous AI prose clusters tightly around 16-20 words per sentence (stdDev < 4.5);
 * natural human technical prose mixes short punchlines with dense explanations (stdDev >= 6.5).
 */
function computeProseBurstiness(body: string): number {
  const proseOnly = (body || '')
    .replace(/```[\s\S]*?```/g, '\n')
    .replace(/^#{1,6}\s+.*$/gm, '')
    .replace(/^\|.*\|$/gm, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_`>]/g, ' ')
    .trim();

  const lengths = proseOnly
    .replace(/\n+/g, ' ')
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim().split(/\s+/).filter(Boolean).length)
    .filter((n) => n >= 3 && n <= 65);

  if (lengths.length < 6) return 65;
  const mean = lengths.reduce((a, b) => a + b, 0) / lengths.length;
  const variance = lengths.reduce((acc, n) => acc + (n - mean) ** 2, 0) / lengths.length;
  const stdDev = Math.sqrt(variance);
  const shortRatio = lengths.filter((n) => n <= 10).length / lengths.length;

  // Healthy human editorial target: stdDev ~7-11, shortRatio ~0.18-0.45
  const stdComponent = Math.min(70, (stdDev / 9.5) * 70);
  const rhythmComponent = Math.min(30, shortRatio * 95);
  return Math.round(Math.max(15, Math.min(99, stdComponent + rhythmComponent)));
}

/**
 * Computes concrete grounding & citation density (0..100):
 * rewards verified source links, inline citations, and concrete numeric/technical evidence.
 */
function computeGroundingScore(body: string, validSourcesCount: number, claimsCount: number): number {
  const inlineLinks = (body.match(/\[[^\]]{3,80}\]\(https?:\/\/[^)]+\)/g) || []).length;
  const hasSourcesHeading = /^##\s+sources/im.test(body);
  const numericHits = (
    body.match(/\b\d+(?:\.\d+)?\s*(?:%|ms|µs|us|s\b|gb|mb|kb|tb|x\b|×|qps|rps|tokens|billion|million)|\$\d+/gi) ||
    []
  ).length;

  const sourcePts = Math.min(35, validSourcesCount * 8);
  const linkPts = Math.min(25, inlineLinks * 5 + (hasSourcesHeading ? 10 : 0));
  const evidencePts = Math.min(25, numericHits * 4);
  const claimPts = Math.min(15, claimsCount * 3);

  return Math.round(Math.max(20, Math.min(99, sourcePts + linkPts + evidencePts + claimPts)));
}

export function auditGeneratedArticle(params: {
  title: string;
  excerpt: string;
  body: string;
  sources: AutopilotSource[];
  claimsCount?: number;
  reviewerNotes?: string;
  repairedAutomatically?: boolean;
}): AutopilotAuditReport {
  const body = (params.body || '').trim();
  const lowerBody = body.toLowerCase();
  const wordCount = estimateArticleWords(body);

  const seoTitle = formatSeoPageTitle(params.title, 'Pushkaraj Chaudhari', 59);
  const cleanExcerpt = truncateAtWordBoundary(params.excerpt || '', 155);

  const clichesFound = BANNED_AI_CLICHES.filter((phrase) => lowerBody.includes(phrase));

  const personaSet = new Set<string>();
  for (const pattern of FICTIONAL_PERSONA_PATTERNS) {
    pattern.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = pattern.exec(body)) !== null) {
      if (m[1]) personaSet.add(m[1]);
    }
  }
  const personaNamesFlagged = Array.from(personaSet);

  const markdownIssues: string[] = [];
  const fenceMatches = body.match(/^\s*```/gm) || [];
  if (fenceMatches.length % 2 !== 0) {
    markdownIssues.push('Unclosed fenced code block detected');
  }
  if (!/^##\s+\S/m.test(body)) {
    markdownIssues.push('Missing ## section headings');
  }
  if (wordCount < 650) {
    markdownIssues.push(`Article too short (${wordCount} words; minimum 650)`);
  }
  if (cleanExcerpt.length < 40) {
    markdownIssues.push('SEO excerpt too short');
  }

  const validSourcesCount = (params.sources || []).filter(
    (s) => s && typeof s.url === 'string' && /^https?:\/\//i.test(s.url),
  ).length;

  const burstinessScore = computeProseBurstiness(body);
  const claimsCount = params.claimsCount ?? 0;
  const groundingScore = computeGroundingScore(body, validSourcesCount, claimsCount);

  if (burstinessScore < 42) {
    markdownIssues.push(
      `Monotonous sentence cadence (rhythm score ${burstinessScore}/100 — vary short punchlines with technical depth)`,
    );
  }

  const passed =
    clichesFound.length === 0 &&
    personaNamesFlagged.length === 0 &&
    markdownIssues.length === 0 &&
    seoTitle.length > 0 &&
    seoTitle.length < 60 &&
    cleanExcerpt.length <= 155;

  return {
    passed,
    wordCount,
    seoTitleLength: seoTitle.length,
    excerptLength: cleanExcerpt.length,
    clichesFound,
    personaNamesFlagged,
    markdownIssues,
    sourcesCount: validSourcesCount,
    burstinessScore,
    groundingScore,
    claimsCount,
    repairedAutomatically: params.repairedAutomatically,
    reviewerNotes:
      params.reviewerNotes ||
      (passed
        ? `Passed anti-AI style, rhythm (${burstinessScore}/100), grounding (${groundingScore}/100), Markdown, and SEO checks.`
        : 'Flagged items need revision before live publish.'),
  };
}

/**
 * Deterministic Information Gain Readiness Audit for Engineering Lab posts.
 * Verifies genuine human observations, real experiment evidence, zero AI slop,
 * and clean SEO metadata before opening in the Writing editor.
 */
export function auditLabDraftReadiness(
  session: import('../types.ts').LabSession,
): import('../types.ts').LabReadinessReport {
  const body = (session.draft.body || '').trim();
  const lowerBody = body.toLowerCase();
  const wordCount = estimateArticleWords(body);

  const clichesFound = BANNED_AI_CLICHES.filter((phrase) => lowerBody.includes(phrase));
  const personaSet = new Set<string>();
  for (const pattern of FICTIONAL_PERSONA_PATTERNS) {
    pattern.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = pattern.exec(body)) !== null) {
      if (m[1]) personaSet.add(m[1]);
    }
  }

  const obsCombined = [
    session.observations.whatWorked,
    session.observations.whatBroke,
    session.observations.tradeoffsAndVerdict,
    session.observations.businessTakeaway,
  ]
    .join(' ')
    .trim();

  const pinnedEvidenceCount =
    (session.pinnedMetrics?.length || 0) + (session.pinnedTakeaways?.length || 0);
  const verifiedSourcesCount =
    (session.problemRef?.sources?.length || 0) + (session.referenceUrls?.length || 0);
  const hasReproBundle = Boolean(
    session.githubSync?.lastPushedAt ||
      (session.reproMetadata?.hardware && session.reproMetadata?.datasetSource),
  );
  const hasCodeOrTableInDraft = /```[\s\S]+?```|^\|.+\|$/m.test(body);
  const fenceCount = (body.match(/^\s*```/gm) || []).length;
  const seoTitle = formatSeoPageTitle(session.draft.title || session.title, 'Pushkaraj Chaudhari', 59);
  const excerptLen = (session.draft.excerpt || '').trim().length;

  const checks: import('../types.ts').LabReadinessCheck[] = [
    {
      id: 'human_observations',
      label: 'First-hand observations & generic verdict logged',
      passed: obsCombined.length >= 60,
      detail:
        obsCombined.length >= 60
          ? `${obsCombined.length} chars of practitioner notes recorded.`
          : 'Log what worked, what broke, and your generic trade-off verdict in Brief & Notes (60+ chars).',
    },
    {
      id: 'experiment_evidence',
      label: 'Key metrics or takeaways pinned (no raw output bloat)',
      passed: pinnedEvidenceCount >= 1,
      detail:
        pinnedEvidenceCount >= 1
          ? `${session.pinnedMetrics?.length || 0} metric(s) · ${session.pinnedTakeaways?.length || 0} takeaway(s) pinned.`
          : 'Run a browser or Colab experiment and pin at least one metric or takeaway.',
    },
    {
      id: 'reproducibility_and_sources',
      label: 'Verified source links & reproducibility metadata',
      passed: verifiedSourcesCount >= 1 && hasReproBundle,
      detail:
        verifiedSourcesCount >= 1 && hasReproBundle
          ? `${verifiedSourcesCount} source link(s) · ${session.githubSync?.lastPushedAt ? 'GitHub bundle pushed' : 'Environment metadata set'}.`
          : 'Attach at least 1 verified source URL and fill Reproducibility metadata (or push to GitHub).',
    },
    {
      id: 'technical_artifact',
      label: 'Concrete code, SQL, or benchmark table in draft',
      passed: hasCodeOrTableInDraft,
      detail: hasCodeOrTableInDraft
        ? 'Draft includes real technical artifact(s).'
        : 'Include a real code snippet, SQL query, or benchmark table from your experiment.',
    },
    {
      id: 'zero_ai_slop',
      label: 'Zero AI clichés or fictional personas',
      passed: clichesFound.length === 0 && personaSet.size === 0,
      detail:
        clichesFound.length === 0 && personaSet.size === 0
          ? 'Clean human voice — no banned clichés or fictional characters.'
          : `Flagged: ${[...clichesFound, ...Array.from(personaSet)].slice(0, 4).join(', ')}`,
    },
    {
      id: 'markdown_and_seo',
      label: 'Structure, length & SEO limits',
      passed:
        wordCount >= 300 &&
        fenceCount % 2 === 0 &&
        /^##\s+\S/m.test(body) &&
        seoTitle.length > 0 &&
        seoTitle.length < 60 &&
        excerptLen >= 40 &&
        excerptLen <= 160,
      detail: `${wordCount} words · SEO title ${seoTitle.length}/59 · Excerpt ${excerptLen}/160`,
    },
  ];

  const passedCount = checks.filter((c) => c.passed).length;
  return {
    passed: passedCount === checks.length,
    score: Math.round((passedCount / checks.length) * 100),
    wordCount,
    checks,
    clichesFound,
  };
}


