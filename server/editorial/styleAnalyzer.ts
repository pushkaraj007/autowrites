import { tokenizeEditorial } from './rankingEngine.ts';
import { truncateAtWordBoundary } from '../../src/utils/seoFormatting.ts';

/**
 * Deterministic Author Stylometry & Internal Link Matcher ($0, zero LLM calls).
 *
 * Computes a quantitative voice profile from the author's real published essays
 * (sentence-length mean & burstiness, punchy-line ratio, paragraph rhythm, code/table habits)
 * and selects the most topically aligned style exemplars + organic internal links.
 */

export interface AuthorPostCorpusItem {
  title: string;
  slug?: string;
  summary: string;
  body: string;
}

export interface AuthorStyleFingerprint {
  sampleCount: number;
  avgSentenceWords: number;
  sentenceStdDev: number;
  shortSentencePct: number;
  avgParagraphWords: number;
  usesCodeBlocksPct: number;
  usesTablesPct: number;
  firstPersonRatio: number;
  rhythmDirective: string;
  exemplars: Array<{ title: string; excerpt: string }>;
  internalLinkCandidates: Array<{ title: string; slug: string; overlapScore: number }>;
}

function stripMarkdownForProse(md: string): string {
  return (md || '')
    .replace(/```[\s\S]*?```/g, '\n')
    .replace(/`[^`]+`/g, 'code')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+.*$/gm, '')
    .replace(/^\|.*\|$/gm, '')
    .replace(/^[-*+]\s+/gm, '')
    .replace(/^\d+\.\s+/gm, '')
    .replace(/[*_~>]/g, '')
    .trim();
}

function computeTokenOverlapScore(topicTokens: Set<string>, docText: string): number {
  if (topicTokens.size === 0) return 0;
  const docTokens = new Set(tokenizeEditorial(docText));
  if (docTokens.size === 0) return 0;
  let hits = 0;
  for (const t of topicTokens) {
    if (docTokens.has(t)) hits += 1;
  }
  return hits / Math.sqrt(topicTokens.size * Math.min(docTokens.size, 80));
}

export function analyzeAuthorStyle(
  corpus: AuthorPostCorpusItem[],
  topicContext: string,
  fallbackSamples: Array<{ title: string; excerpt: string }> = [],
): AuthorStyleFingerprint {
  const usable = (corpus || []).filter((p) => (p.body || p.summary || '').trim().length > 160);

  if (usable.length === 0) {
    return {
      sampleCount: fallbackSamples.length,
      avgSentenceWords: 16,
      sentenceStdDev: 7.5,
      shortSentencePct: 28,
      avgParagraphWords: 55,
      usesCodeBlocksPct: 60,
      usesTablesPct: 40,
      firstPersonRatio: 0.35,
      rhythmDirective:
        'Target ~15-18 words/sentence with deliberate rhythm variation (mix crisp 6-9 word punchlines with 20-26 word architectural explanations). Keep paragraphs tight (~45-65 words). Use direct senior-engineer prose with zero filler.',
      exemplars: fallbackSamples.slice(0, 3),
      internalLinkCandidates: [],
    };
  }

  const sentenceLengths: number[] = [];
  const paragraphLengths: number[] = [];
  let codeDocs = 0;
  let tableDocs = 0;
  let firstPersonHits = 0;
  let totalSentences = 0;

  for (const post of usable.slice(0, 12)) {
    const raw = post.body || post.summary || '';
    if (/```[\s\S]*?```/.test(raw)) codeDocs += 1;
    if (/^\|.+\|\s*\n\|[\s:|-]+\|/m.test(raw)) tableDocs += 1;

    const prose = stripMarkdownForProse(raw);
    const paragraphs = prose
      .split(/\n{2,}/)
      .map((p) => p.replace(/\s+/g, ' ').trim())
      .filter((p) => p.split(/\s+/).length >= 8);

    for (const p of paragraphs) {
      paragraphLengths.push(p.split(/\s+/).length);
    }

    const sentences = prose
      .replace(/\n+/g, ' ')
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 12);

    for (const s of sentences) {
      const words = s.split(/\s+/).filter(Boolean).length;
      if (words >= 3 && words <= 65) {
        sentenceLengths.push(words);
        totalSentences += 1;
        if (/\b(I|I'm|I've|my|we|we've|you|your)\b/.test(s)) {
          firstPersonHits += 1;
        }
      }
    }
  }

  const avgSentenceWords =
    sentenceLengths.length > 0
      ? Number(
          (sentenceLengths.reduce((acc, n) => acc + n, 0) / sentenceLengths.length).toFixed(1),
        )
      : 16;

  const variance =
    sentenceLengths.length > 1
      ? sentenceLengths.reduce((acc, n) => acc + (n - avgSentenceWords) ** 2, 0) /
        sentenceLengths.length
      : 49;
  const sentenceStdDev = Number(Math.sqrt(variance).toFixed(1));

  const shortSentencePct =
    sentenceLengths.length > 0
      ? Math.round((sentenceLengths.filter((w) => w <= 10).length / sentenceLengths.length) * 100)
      : 28;

  const avgParagraphWords =
    paragraphLengths.length > 0
      ? Math.round(paragraphLengths.reduce((acc, n) => acc + n, 0) / paragraphLengths.length)
      : 55;

  const sampleDocCount = Math.min(12, usable.length);
  const usesCodeBlocksPct = Math.round((codeDocs / sampleDocCount) * 100);
  const usesTablesPct = Math.round((tableDocs / sampleDocCount) * 100);
  const firstPersonRatio =
    totalSentences > 0 ? Number((firstPersonHits / totalSentences).toFixed(2)) : 0.3;

  // Match the best style exemplars & organic internal-link candidates for this specific topic
  const topicTokens = new Set(tokenizeEditorial(topicContext));
  const scoredPosts = usable.map((post) => ({
    post,
    overlap: computeTokenOverlapScore(topicTokens, `${post.title} ${post.summary}`),
  }));
  scoredPosts.sort((a, b) => b.overlap - a.overlap);

  // Pick top 2 topically closest + 1 recent voice anchor (deduped)
  const chosenExemplarPosts: AuthorPostCorpusItem[] = [];
  for (const item of scoredPosts) {
    if (chosenExemplarPosts.length >= 2) break;
    chosenExemplarPosts.push(item.post);
  }
  if (usable[0] && !chosenExemplarPosts.includes(usable[0])) {
    chosenExemplarPosts.push(usable[0]);
  }

  const exemplars = chosenExemplarPosts.slice(0, 3).map((p) => {
    const cleanStart = (p.body || p.summary || '').replace(/^#\s+[^\n]+\n+/, '').trim();
    return {
      title: p.title,
      excerpt: truncateAtWordBoundary(cleanStart, 520),
    };
  });

  const internalLinkCandidates = scoredPosts
    .filter((item) => Boolean(item.post.slug) && item.overlap >= 0.14)
    .slice(0, 2)
    .map((item) => ({
      title: item.post.title,
      slug: item.post.slug!,
      overlapScore: Number(item.overlap.toFixed(2)),
    }));

  const voicePronounNote =
    firstPersonRatio >= 0.25
      ? 'Uses direct practitioner voice ("I", "we", "you") — write as an opinionated builder, not a distant encyclopedia.'
      : 'Uses crisp analytical voice — tight, direct claims without corporate PR tone.';

  const rhythmDirective = [
    `Measured author cadence across ${sampleDocCount} published essays: ~${avgSentenceWords} words/sentence (std-dev ${Math.max(6, sentenceStdDev)} words; ~${Math.max(20, shortSentencePct)}% punchy sentences <=10 words).`,
    `Keep paragraphs tight (~${Math.max(35, Math.min(75, avgParagraphWords))} words average) and intentionally vary sentence length so prose never reads like uniform AI cadence.`,
    voicePronounNote,
    `Historical technical artifact habit: ${usesCodeBlocksPct}% include runnable code/SQL blocks, ${usesTablesPct}% include comparison tables — include them only when they sharpen the technical argument.`,
  ].join(' ');

  return {
    sampleCount: sampleDocCount,
    avgSentenceWords,
    sentenceStdDev,
    shortSentencePct,
    avgParagraphWords,
    usesCodeBlocksPct,
    usesTablesPct,
    firstPersonRatio,
    rhythmDirective,
    exemplars,
    internalLinkCandidates,
  };
}
