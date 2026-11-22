import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import type {
  AutopilotDraft,
  AutopilotSignal,
  AutopilotSource,
  AutopilotStreamEvent,
  NarrativeArcId,
} from '../../src/types.ts';
import {
  auditGeneratedArticle,
  BANNED_AI_CLICHES,
  DEFAULT_AUTOPILOT_BEATS,
  DEFAULT_WRITING_PROMPT,
  NARRATIVE_ARCS,
  pickNextNarrativeArc,
} from '../../src/utils/autopilotAudit.ts';
import {
  formatSeoPageTitle,
  slugifyText,
  truncateAtWordBoundary,
} from '../../src/utils/seoFormatting.ts';
import { billingGuard, BillingGuardBlockedError } from '../billingGuard.ts';
import { gatherMultiSourceEvidence, type ExtractedEvidencePack } from './contentExtractor.ts';
import { analyzeAuthorStyle, type AuthorPostCorpusItem } from './styleAnalyzer.ts';

/**
 * Evidence-First Multi-Stage Editorial Writing Pipeline.
 *
 * Architecture:
 * - Stage 1 (Free, $0): Multi-format Evidence Extraction (HTML readability, GitHub READMEs,
 *   arXiv abstracts, HN + Lobste.rs skepticism threads, quantitative fact mining) + Deterministic
 *   Author Stylometry & Internal Link Matching.
 * - Stage 2 (Structured Blueprint Architect — gemini-3.1-flash-lite, LOW thinking, responseSchema):
 *   Synthesizes a claim-grounded EditorialBlueprint (thesis, opening hook, proponent claims vs
 *   skepticism, verified numeric facts, section plan, format verdict). Optional Search Grounding
 *   augments this stage ONLY if explicitly enabled in Admin -> Billing.
 * - Stage 3 (Voice-Matched Synthesis Writer — gemini-4-hydrogen, MEDIUM thinking, responseSchema):
 *   Drafts the full Markdown essay strictly anchored to the Blueprint, Author Stylometric Profile,
 *   verified facts, and source URLs.
 * - Stage 4 (Deterministic Quality & Burstiness Gate + Conditional Targeted Repair):
 *   Audits anti-AI clichés, fictional personas, sentence-length burstiness/rhythm, grounding depth,
 *   Markdown validity, and SEO lengths. Spends a lightweight repair call ONLY when checks fail.
 */

const ARCHITECT_MODEL = 'gemini-3.1-flash-lite';
const WRITER_MODEL = 'gemini-4-hydrogen';

interface EditorialBlueprint {
  thesis: string;
  openingHook: string;
  proponentClaims: string[];
  skepticCounterpoints: string[];
  verifiedFacts: string[];
  formatVerdict: string;
  sections: Array<{
    heading: string;
    keyPoint: string;
    artifact: string;
  }>;
}

interface StructuredDraftOutput {
  title: string;
  excerpt: string;
  summary: string;
  tags: string[];
  editorialChoices: string;
  povSummary: string;
  body: string;
}

interface StructuredRepairOutput {
  reviewerNotes: string;
  repairedTitle: string;
  repairedExcerpt: string;
  repairedBody: string;
}

const BLUEPRINT_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    thesis: {
      type: Type.STRING,
      description: 'One sharp, non-generic senior-engineer thesis taking a clear stance.',
    },
    openingHook: {
      type: Type.STRING,
      description: 'Two concrete opening sentences starting directly with the bottleneck, metric, or architectural shift.',
    },
    proponentClaims: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: '2-3 specific claims made by the authors/launch/paper.',
    },
    skepticCounterpoints: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: '2-3 concrete production trade-offs, bottlenecks, or engineer criticisms.',
    },
    verifiedFacts: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: '4-7 concrete numbers, dates, specs, or API details directly present in the Evidence Pack.',
    },
    formatVerdict: {
      type: Type.STRING,
      description: '1 sentence deciding whether runnable code/SQL or comparison tables genuinely fit this topic.',
    },
    sections: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          heading: { type: Type.STRING },
          keyPoint: { type: Type.STRING },
          artifact: {
            type: Type.STRING,
            description: 'One of: prose, code, table, diagram',
          },
        },
        required: ['heading', 'keyPoint', 'artifact'],
      },
    },
  },
  required: [
    'thesis',
    'openingHook',
    'proponentClaims',
    'skepticCounterpoints',
    'verifiedFacts',
    'formatVerdict',
    'sections',
  ],
};

const DRAFT_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    title: {
      type: Type.STRING,
      description: 'Compelling, human technical title ideally 42-56 characters (strictly max 80 chars).',
    },
    excerpt: {
      type: Type.STRING,
      description: 'Crisp 1-sentence SEO description strictly under 150 characters, no trailing ellipsis.',
    },
    summary: {
      type: Type.STRING,
      description: '2-sentence editorial summary under 260 characters.',
    },
    tags: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: '3 to 5 lowercase hyphenated technical tags.',
    },
    editorialChoices: {
      type: Type.STRING,
      description: '1-2 sentences explaining the thesis angle and why code/tables were or were not included.',
    },
    povSummary: {
      type: Type.STRING,
      description: '2 sentences summarizing the competing engineering viewpoints weighed in the essay.',
    },
    body: {
      type: Type.STRING,
      description: 'Complete original GFM Markdown essay body without top H1 title.',
    },
  },
  required: ['title', 'excerpt', 'summary', 'tags', 'editorialChoices', 'povSummary', 'body'],
};

const REPAIR_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    reviewerNotes: { type: Type.STRING },
    repairedTitle: { type: Type.STRING },
    repairedExcerpt: { type: Type.STRING },
    repairedBody: { type: Type.STRING },
  },
  required: ['reviewerNotes', 'repairedTitle', 'repairedExcerpt', 'repairedBody'],
};

function parseStructuredJson<T>(raw: string): T | null {
  const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '');
  try {
    return JSON.parse(cleaned) as T;
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start === -1 || end === -1 || end <= start) return null;
    try {
      return JSON.parse(cleaned.slice(start, end + 1)) as T;
    } catch {
      return null;
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableQuotaErr(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  const status = (err as { status?: number })?.status;
  return status === 429 || status === 503 || msg.includes('resource_exhausted') || msg.includes('429');
}

async function callStructuredGemini<T>(
  ai: GoogleGenAI,
  opts: {
    endpoint: string;
    primaryModel: string;
    fallbackModel?: string;
    isBackground?: boolean;
    contents: string;
    systemInstruction?: string;
    thinkingLevel: ThinkingLevel;
    responseSchema: Record<string, unknown>;
  },
): Promise<{ data: T | null; rawText: string; modelUsed: string }> {
  billingGuard.assertGeminiAllowed({
    endpoint: opts.endpoint,
    wantsGrounding: false,
    isBackground: opts.isBackground,
  });

  const invoke = async (model: string) => {
    const config: Record<string, unknown> = {
      thinkingConfig: { thinkingLevel: opts.thinkingLevel },
      responseMimeType: 'application/json',
      responseSchema: opts.responseSchema,
    };
    if (opts.systemInstruction) {
      config.systemInstruction = opts.systemInstruction;
    }

    const res = await ai.models.generateContent({
      model,
      contents: opts.contents,
      config: config as never,
    });

    const text = (res.text || '').trim();
    billingGuard.recordGeminiUsage({
      endpoint: opts.endpoint,
      model,
      grounded: false,
      usageMetadata: res.usageMetadata,
      fallbackPromptChars: opts.contents.length + (opts.systemInstruction?.length || 0),
      fallbackOutputChars: text.length,
    });

    return { text, model };
  };

  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await invoke(opts.primaryModel);
      return { data: parseStructuredJson<T>(res.text), rawText: res.text, modelUsed: res.model };
    } catch (err) {
      if (err instanceof BillingGuardBlockedError) throw err;
      lastErr = err;
      if (!isRetryableQuotaErr(err)) throw err;
      if (attempt === 0) await sleep(2200);
    }
  }

  if (opts.fallbackModel && opts.fallbackModel !== opts.primaryModel) {
    billingGuard.assertGeminiAllowed({
      endpoint: `${opts.endpoint}:fallback`,
      wantsGrounding: false,
      isBackground: opts.isBackground,
    });
    const res = await invoke(opts.fallbackModel);
    return { data: parseStructuredJson<T>(res.text), rawText: res.text, modelUsed: res.model };
  }

  throw lastErr;
}

function formatEvidenceDossier(
  allSignals: AutopilotSignal[],
  evidence: ExtractedEvidencePack,
  crossNewsSources: AutopilotSource[],
  authorNotes?: string,
  groundedAddon?: string,
): string {
  const parts: string[] = [];

  if (allSignals.length > 1) {
    parts.push(
      `COMBINED STORIES TO SYNTHESIZE INTO ONE UNIFIED ESSAY (${allSignals.length} items):\n` +
        allSignals
          .map(
            (s, i) =>
              `${i + 1}. "${s.title}" [${s.publisher || s.source}] — ${s.whyNow} (${s.url})`,
          )
          .join('\n'),
    );
  } else {
    const primary = allSignals[0];
    parts.push(
      `PRIMARY STORY:\nTitle: ${primary.title}\nBeat: ${primary.field}\nSource: ${primary.publisher || primary.source}\nContext: ${primary.whyNow}\nTension Hint: ${primary.povHint}`,
    );
    if (primary.corroboratedSources && primary.corroboratedSources.length > 0) {
      parts.push(
        `CORROBORATING COVERAGE (${primary.corroboratedSources.length + 1} independent engines):\n` +
          primary.corroboratedSources.map((c) => `- ${c.title} (${c.url})`).join('\n'),
      );
    }
  }

  if (evidence.quantitativeFacts.length > 0) {
    parts.push(
      `MINED QUANTITATIVE FACTS & BENCHMARKS (ground every number in these — never invent stats):\n` +
        evidence.quantitativeFacts.map((f) => `- ${f}`).join('\n'),
    );
  }

  if (evidence.documents.length > 0) {
    parts.push(
      `EXTRACTED PRIMARY SOURCE CONTENT (${evidence.documents.length} readable pages/READMEs/papers):\n` +
        evidence.documents
          .map((doc, idx) => {
            const codeNote =
              doc.codeSnippets.length > 0
                ? `\nReal Code/Config Snippet from ${doc.hostname}:\n\`\`\`\n${doc.codeSnippets[0].slice(0, 480)}\n\`\`\``
                : '';
            return `[Source ${idx + 1}: ${doc.hostname} (${doc.kind})]\n${doc.excerpt.slice(0, 1550)}${codeNote}`;
          })
          .join('\n\n'),
    );
  }

  if (evidence.practitionerComments.length > 0) {
    parts.push(
      `ENGINEER CRITICISM & PRODUCTION PUSHBACK (HN / Lobste.rs):\n` +
        evidence.practitionerComments.map((c) => `- ${c}`).join('\n'),
    );
  }

  if (crossNewsSources.length > 0) {
    parts.push(
      `CROSS-SITE COVERAGE:\n` +
        crossNewsSources.map((s) => `- ${s.title} (${s.url})`).join('\n'),
    );
  }

  if (groundedAddon) {
    parts.push(`LIVE WEB SEARCH AUGMENTATION:\n${groundedAddon}`);
  }

  if (authorNotes?.trim()) {
    parts.push(`AUTHOR'S OWN ANGLE & NOTES:\n${authorNotes.trim()}`);
  }

  return parts.join('\n\n').slice(0, 15000);
}

export async function runEnhancedEditorialPipeline(params: {
  ai: GoogleGenAI;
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
  crossNewsFetcher: (topicTitle: string) => Promise<AutopilotSource[]>;
  isBackground?: boolean;
  onProgress?: (event: AutopilotStreamEvent) => void;
}): Promise<AutopilotDraft> {
  // Pre-flight Zero-Bill Guard check before spending time fetching external pages
  billingGuard.assertGeminiAllowed({
    endpoint: 'autopilot:pipeline-preflight',
    wantsGrounding: false,
    isBackground: params.isBackground,
  });

  const emit = params.onProgress;
  const extraSignals = (params.additionalSignals || [])
    .filter((s) => s && typeof s.title === 'string' && s.title.trim().length > 0 && s.id !== params.signal.id)
    .slice(0, 5);
  const allSignals = [params.signal, ...extraSignals];
  const isCombined = allSignals.length > 1;

  const arcSpec =
    params.preferredArc && params.preferredArc !== 'auto'
      ? NARRATIVE_ARCS.find((a) => a.id === params.preferredArc) ||
        pickNextNarrativeArc(params.recentNarrativeArcs)
      : pickNextNarrativeArc(params.recentNarrativeArcs);

  // =========================================================================
  // STAGE 1: Multi-Format Evidence Extraction & Author Stylometry ($0)
  // =========================================================================
  emit?.({
    type: 'progress',
    stage: 'discovering_sources',
    message: isCombined
      ? `Cross-checking ${allSignals.length} selected stories across news indexes & developer threads…`
      : params.signal.corroborationCount && params.signal.corroborationCount > 1
        ? `Cross-checking ${params.signal.corroborationCount} corroborated sources & practitioner discussions…`
        : `Finding independent coverage and engineer discussions for "${params.signal.title.slice(0, 68)}"…`,
    signal: params.signal,
    narrativeArcLabel: arcSpec.label,
  });

  const crossNewsSources = await params.crossNewsFetcher(params.signal.title).catch(() => []);

  const safeRefUrls = (params.referenceUrls || [])
    .map((u) => u.trim())
    .filter((u) => /^https?:\/\//i.test(u))
    .slice(0, 5);

  const prelimSourcesMap = new Map<string, AutopilotSource>();
  for (const sig of allSignals) {
    if (sig.url && /^https?:\/\//i.test(sig.url) && !prelimSourcesMap.has(sig.url)) {
      prelimSourcesMap.set(sig.url, {
        title: sig.publisher ? `${sig.title.slice(0, 90)} (${sig.publisher})` : sig.title.slice(0, 120),
        url: sig.url,
        origin: sig.source,
      });
    }
    if (sig.discussionUrl && /^https?:\/\//i.test(sig.discussionUrl) && !prelimSourcesMap.has(sig.discussionUrl)) {
      prelimSourcesMap.set(sig.discussionUrl, {
        title: `Engineer Discussion: ${sig.title.slice(0, 72)}`,
        url: sig.discussionUrl,
        origin: sig.source,
      });
    }
    for (const cor of sig.corroboratedSources || []) {
      if (cor.url && /^https?:\/\//i.test(cor.url) && !prelimSourcesMap.has(cor.url)) {
        prelimSourcesMap.set(cor.url, cor);
      }
    }
  }
  for (const s of crossNewsSources) {
    if (!prelimSourcesMap.has(s.url)) prelimSourcesMap.set(s.url, s);
  }
  for (const u of safeRefUrls) {
    if (!prelimSourcesMap.has(u)) {
      prelimSourcesMap.set(u, { title: u.replace(/^https?:\/\//, '').slice(0, 100), url: u, origin: 'reference' });
    }
  }

  emit?.({
    type: 'progress',
    stage: 'reading_sites',
    message: `Extracting readable articles, GitHub READMEs, arXiv abstracts & HN/Lobste.rs critiques…`,
    sources: Array.from(prelimSourcesMap.values()).slice(0, 8),
    narrativeArcLabel: arcSpec.label,
  });

  const [evidencePack, styleFingerprint] = await Promise.all([
    gatherMultiSourceEvidence({
      allSignals,
      referenceUrls: safeRefUrls,
      crossNewsSources,
    }),
    Promise.resolve(
      analyzeAuthorStyle(
        params.authorCorpus || [],
        `${params.signal.title} ${params.signal.field} ${params.signal.whyNow}`,
        params.styleSamples,
      ),
    ),
  ]);

  // Optional Gemini Google Search Grounding augmentation (OFF by default in Zero-Bill Mode)
  let groundedAddon = '';
  if (billingGuard.isSearchGroundingAllowed()) {
    try {
      const gate = billingGuard.assertGeminiAllowed({
        endpoint: 'autopilot:stage1-grounded-check',
        wantsGrounding: true,
        isBackground: params.isBackground,
      });
      if (gate.allowGrounding) {
        const gRes = await params.ai.models.generateContent({
          model: ARCHITECT_MODEL,
          contents: `Verify latest concrete benchmarks, release dates, and engineering criticisms for: "${params.signal.title}". Return 5 crisp bullet points with source names.`,
          config: {
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            tools: [{ googleSearch: {} }] as never,
          },
        });
        groundedAddon = (gRes.text || '').trim().slice(0, 1600);
        billingGuard.recordGeminiUsage({
          endpoint: 'autopilot:stage1-grounded-check',
          model: ARCHITECT_MODEL,
          grounded: true,
          usageMetadata: gRes.usageMetadata,
          fallbackPromptChars: 180,
          fallbackOutputChars: groundedAddon.length,
        });
        const chunks = gRes.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
        for (const c of chunks) {
          const web = (c as { web?: { uri?: string; title?: string } }).web;
          if (web?.uri && /^https?:\/\//i.test(web.uri) && !prelimSourcesMap.has(web.uri)) {
            prelimSourcesMap.set(web.uri, {
              title: (web.title || web.uri).slice(0, 120),
              url: web.uri,
              origin: 'web-search',
            });
          }
        }
      }
    } catch (err) {
      if (err instanceof BillingGuardBlockedError) throw err;
    }
  }

  const sources = Array.from(prelimSourcesMap.values()).slice(0, 10);
  const evidenceDossier = formatEvidenceDossier(
    allSignals,
    evidencePack,
    crossNewsSources,
    params.authorNotes,
    groundedAddon,
  );

  // =========================================================================
  // STAGE 2: Structured Editorial Architect & Claim-to-Source Blueprint
  // =========================================================================
  emit?.({
    type: 'progress',
    stage: 'synthesizing',
    message: `Extracted ${evidencePack.documents.length} readable source${evidencePack.documents.length === 1 ? '' : 's'}, ${evidencePack.quantitativeFacts.length} facts & ${evidencePack.practitionerComments.length} engineer comments. Designing "${arcSpec.label}" blueprint…`,
    sources,
    narrativeArcLabel: arcSpec.label,
  });

  const blueprintPrompt = `You are a Principal Editorial Architect planning a high-signal technical essay.

ASSIGNED NARRATIVE ARC: ${arcSpec.label}
ARC BLUEPRINT: ${arcSpec.blueprint}
${isCombined ? `GOAL: Synthesize ALL ${allSignals.length} selected stories into ONE cohesive thesis — find the deeper engineering thread connecting them.` : ''}

EVIDENCE DOSSIER (ONLY use facts, numbers, and specs actually grounded below — NEVER invent benchmarks):
${evidenceDossier}

Design a sharp, claim-grounded Editorial Blueprint:
1. Pick a specific, opinionated senior-engineer thesis (not a generic summary).
2. Draft a concrete 2-sentence opening hook anchored in a real bottleneck, metric, or architectural shift from the dossier.
3. Contrast proponent claims against real production skepticism/trade-offs.
4. Extract 4-7 verified facts directly from the dossier to weave into the essay.
5. Plan 4-5 logical H2 sections, explicitly marking which section (if any) genuinely earns a runnable code snippet or Markdown comparison table (use "prose" if pure analysis is stronger).`;

  let blueprint: EditorialBlueprint | null = null;
  try {
    const bpRes = await callStructuredGemini<EditorialBlueprint>(params.ai, {
      endpoint: 'autopilot:stage2-blueprint',
      primaryModel: ARCHITECT_MODEL,
      fallbackModel: WRITER_MODEL,
      isBackground: params.isBackground,
      contents: blueprintPrompt,
      thinkingLevel: ThinkingLevel.LOW,
      responseSchema: BLUEPRINT_SCHEMA,
    });
    blueprint = bpRes.data;
  } catch (err) {
    if (err instanceof BillingGuardBlockedError) throw err;
    // Non-fatal: writer can proceed directly from the structured evidence dossier
  }

  // =========================================================================
  // STAGE 3: Voice-Matched Synthesis Writer (Structured Schema Output)
  // =========================================================================
  emit?.({
    type: 'progress',
    stage: 'drafting',
    message: blueprint
      ? `Writing essay in your voice (${blueprint.verifiedFacts.length} grounded facts, ${blueprint.sections.length} planned sections)…`
      : `Writing original essay in your voice (${sources.length} sources verified)…`,
    sources,
    editorialChoices: blueprint?.formatVerdict,
    narrativeArcLabel: arcSpec.label,
  });

  const styleReferenceBlock =
    styleFingerprint.exemplars.length > 0
      ? styleFingerprint.exemplars
          .map((s, idx) => `Style Sample ${idx + 1} — "${s.title}":\n${s.excerpt}`)
          .join('\n\n')
      : 'Tone: Direct, calm, senior AI & systems engineer. Concrete architecture, real trade-offs, crisp prose, zero hype.';

  const internalLinksBlock =
    styleFingerprint.internalLinkCandidates.length > 0
      ? `OPTIONAL INTERNAL LINKS TO AUTHOR'S OWN PAST POSTS (include 1 only if genuinely relevant to a point you make):\n` +
        styleFingerprint.internalLinkCandidates
          .map((c) => `- [${c.title}](/writing/${c.slug})`)
          .join('\n')
      : '';

  const bannedList = BANNED_AI_CLICHES.slice(0, 28).join(' | ');
  const userWritingDirectives =
    params.customPrompt && params.customPrompt.trim().length > 12
      ? params.customPrompt.trim().slice(0, 6000)
      : DEFAULT_WRITING_PROMPT;

  const stage3SystemInstruction = `You are ghostwriting an original, deeply technical blog essay for an independent AI & systems engineer.

AUTHOR'S WRITING & ENGAGEMENT DIRECTIVES (FOLLOW CLOSELY):
${userWritingDirectives}

MEASURED AUTHOR STYLOMETRY (MATCH THIS CADENCE):
${styleFingerprint.rhythmDirective}

NON-NEGOTIABLE EDITORIAL GUARDRAILS:
1. EVIDENCE INTEGRITY: Every benchmark, latency number, version, or quote MUST come from the Verified Facts / Evidence Dossier. Never hallucinate fake benchmark tables or made-up percentages. If exact benchmarks aren't in the dossier, reason from concrete architectural mechanics and complexity instead.
2. ZERO AI SLOP: Forbidden phrases: ${bannedList}. Zero emoji headings, zero "In conclusion," zero throat-clearing introductions ("In recent years..."), zero fake rhetorical filler ("So what does this mean for you?").
3. ZERO FICTIONAL PERSONAS: Never invent fictional people ("Meet Sarah", "Alex opens his terminal"). Refer to real systems, teams, queries, repos, and architectures.
4. NATURAL HUMAN RHYTHM: Deliberately alternate crisp 5-10 word punchlines with denser 20-26 word technical explanations. Avoid 3 consecutive sentences of identical length or repetitive bullet-list fatigue.
5. MULTI-SOURCE ATTRIBUTION: Synthesize across multiple perspectives and attribute concrete claims inline with clean Markdown links to verified source URLs where natural, PLUS end with "## Sources & Further Reading" listing the verified URLs.
6. CLEAN MARKDOWN: No H1 (# Title) or Reading Time banner at top; open immediately with the hook; use ## and ### cleanly.`;

  const sourcesListText = sources.map((s, idx) => `${idx + 1}. ${s.title} — ${s.url}`).join('\n');

  const blueprintBlock = blueprint
    ? `EDITORIAL BLUEPRINT (FOLLOW THIS STRUCTURE & THESIS):
- Thesis: ${blueprint.thesis}
- Opening Hook Direction: ${blueprint.openingHook}
- Proponent Claims: ${blueprint.proponentClaims.join(' | ')}
- Skeptic Counterpoints: ${blueprint.skepticCounterpoints.join(' | ')}
- Verified Facts to Ground: ${blueprint.verifiedFacts.join(' | ')}
- Format Verdict: ${blueprint.formatVerdict}
- Section Plan:
${blueprint.sections.map((s, i) => `  ${i + 1}. ## ${s.heading} [${s.artifact}] — ${s.keyPoint}`).join('\n')}`
    : '';

  const stage3Prompt = `Write a complete, original technical blog post (target ~1,000–1,450 words) grounded in the Blueprint and Evidence Dossier below.

ASSIGNED NARRATIVE ARC: ${arcSpec.label}
ARC BLUEPRINT: ${arcSpec.blueprint}

${blueprintBlock}

AUTHOR STYLE EXEMPLARS (absorb cadence & phrasing rhythm only — never repeat their topics):
${styleReferenceBlock}

${internalLinksBlock}

EXISTING SITE TITLES (do NOT repeat these titles):
${params.existingTitles.slice(0, 15).join('\n')}

EVIDENCE DOSSIER:
${evidenceDossier.slice(0, 11500)}

VERIFIED SOURCE URLS (use ONLY these URLs for inline citations and "## Sources & Further Reading"):
${sourcesListText}`;

  const stage3Res = await callStructuredGemini<StructuredDraftOutput>(params.ai, {
    endpoint: 'autopilot:stage3-draft',
    primaryModel: WRITER_MODEL,
    fallbackModel: ARCHITECT_MODEL,
    isBackground: params.isBackground,
    contents: stage3Prompt,
    systemInstruction: stage3SystemInstruction,
    thinkingLevel: ThinkingLevel.MEDIUM,
    responseSchema: DRAFT_SCHEMA,
  });

  const drafted = stage3Res.data;
  if (!drafted || !drafted.body || !drafted.title) {
    throw new Error('Model returned an incomplete article structure. Please retry.');
  }

  let title = drafted.title.trim().slice(0, 180);
  let excerpt = truncateAtWordBoundary(drafted.excerpt || drafted.summary || title, 155);
  const summary = truncateAtWordBoundary(drafted.summary || excerpt, 420);
  let body = drafted.body.replace(/^#\s+[^\n]+\n+/, '').trim();
  const povCombined = [blueprint?.thesis, drafted.editorialChoices, drafted.povSummary]
    .filter(Boolean)
    .join(' ')
    .trim();
  const povSummary = (povCombined || params.signal.povHint || '').slice(0, 1000);
  const tags = Array.isArray(drafted.tags)
    ? drafted.tags
        .map((t) =>
          String(t)
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9-]/g, '-')
            .replace(/-+/g, '-')
            .replace(/^-|-$/g, '')
            .slice(0, 36),
        )
        .filter(Boolean)
        .slice(0, 6)
    : ['engineering'];

  if (sources.length > 0 && !/##\s+sources/i.test(body)) {
    const refsMd = sources.map((s) => `- [${s.title}](${s.url})`).join('\n');
    body = `${body}\n\n## Sources & Further Reading\n\n${refsMd}`;
  }

  // =========================================================================
  // STAGE 4: Deterministic Editorial, Rhythm & Grounding Gate + Conditional Repair
  // =========================================================================
  emit?.({
    type: 'progress',
    stage: 'auditing',
    message: 'Auditing prose rhythm, anti-AI clichés, claim grounding, Markdown & SEO limits…',
    sources,
    editorialChoices: drafted.editorialChoices || blueprint?.formatVerdict,
    narrativeArcLabel: arcSpec.label,
  });

  const initialAudit = auditGeneratedArticle({
    title,
    excerpt,
    body,
    sources,
    claimsCount: blueprint?.verifiedFacts.length ?? evidencePack.quantitativeFacts.length,
  });

  let reviewerNotes = initialAudit.reviewerNotes;
  let repairedAutomatically = false;

  if (!initialAudit.passed) {
    const repairPrompt = `Fix ONLY the specific editorial audit failures listed below while preserving the author's voice, technical depth, and verified citations:
- Banned AI clichés detected: ${initialAudit.clichesFound.length > 0 ? initialAudit.clichesFound.join(', ') : 'None'}
- Fictional personas flagged: ${initialAudit.personaNamesFlagged.length > 0 ? initialAudit.personaNamesFlagged.join(', ') : 'None'}
- Structure/rhythm/SEO issues: ${initialAudit.markdownIssues.length > 0 ? initialAudit.markdownIssues.join('; ') : 'None'}
- Target SEO title length: strictly under 58 characters (current title: "${title}", ${title.length} chars)
- Target SEO excerpt length: 60-150 characters (current excerpt: "${excerpt}", ${excerpt.length} chars)

Article Body:
${body.slice(0, 14500)}

Return the tightened title (or empty string if already under 58 chars), tightened excerpt (or empty string if already valid), and complete repaired Markdown body.`;

    try {
      const repairRes = await callStructuredGemini<StructuredRepairOutput>(params.ai, {
        endpoint: 'autopilot:stage4-repair',
        primaryModel: ARCHITECT_MODEL,
        fallbackModel: WRITER_MODEL,
        isBackground: params.isBackground,
        contents: repairPrompt,
        thinkingLevel: ThinkingLevel.LOW,
        responseSchema: REPAIR_SCHEMA,
      });

      const review = repairRes.data;
      if (review) {
        if (review.reviewerNotes) {
          reviewerNotes = review.reviewerNotes.trim().slice(0, 900);
        }
        if (review.repairedTitle && review.repairedTitle.trim().length >= 12) {
          title = review.repairedTitle.trim().slice(0, 180);
        }
        if (review.repairedExcerpt && review.repairedExcerpt.trim().length >= 40) {
          excerpt = truncateAtWordBoundary(review.repairedExcerpt.trim(), 155);
        }
        if (review.repairedBody && review.repairedBody.trim().length > 1500) {
          body = review.repairedBody.replace(/^#\s+[^\n]+\n+/, '').trim();
          repairedAutomatically = true;
        }
      }
    } catch {
      // Preserve deterministic audit verdict without masking or crashing
    }
  }

  const finalAudit = auditGeneratedArticle({
    title,
    excerpt,
    body,
    sources,
    claimsCount: blueprint?.verifiedFacts.length ?? evidencePack.quantitativeFacts.length,
    reviewerNotes,
    repairedAutomatically,
  });

  const seoTitlePreview = formatSeoPageTitle(title, 'Pushkaraj Chaudhari', 59);
  const slug = slugifyText(title) || `post-${Date.now().toString(36)}`;

  return {
    id: `ap_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    slug,
    title,
    excerpt,
    summary,
    body,
    tags: tags.length > 0 ? tags : ['engineering'],
    field: params.signal.field || DEFAULT_AUTOPILOT_BEATS[0],
    narrativeArc: arcSpec.id,
    signalSource: params.signal.source,
    isBreakout: params.signal.isBreakout,
    sources,
    povSummary,
    reviewPassed: finalAudit.passed && seoTitlePreview.length < 60,
    reviewSummary: finalAudit.reviewerNotes,
    wordCount: finalAudit.wordCount,
    status: 'queued',
    createdAt: new Date().toISOString(),
    audit: finalAudit,
  };
}
