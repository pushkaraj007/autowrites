import type { AutopilotSignal, AutopilotSource } from '../../src/types.ts';
import { safePublicFetch } from '../security/ssrfGuard.ts';

/**
 * Multi-Format Primary Source & Practitioner Evidence Extractor ($0, zero API keys).
 *
 * Instead of dumping raw HTML menus/cookie banners into an LLM prompt, this module extracts:
 * 1. Main article text via semantic HTML readability stripping (<article>/<main> priority)
 * 2. GitHub repository README.md via raw.githubusercontent.com (main/master fallback)
 * 3. arXiv paper abstracts & author lists directly from arxiv.org/abs/<id>
 * 4. Engineer criticism & production trade-off comments from BOTH Hacker News & Lobste.rs
 * 5. Deterministic Quantitative Fact Mining (benchmarks, latency, token costs, dates, versions)
 */

export interface ExtractedSourceDocument {
  url: string;
  hostname: string;
  kind: 'article' | 'github-readme' | 'arxiv-paper' | 'discussion';
  titleHint?: string;
  excerpt: string;
  codeSnippets: string[];
  quantitativeFacts: string[];
}

export interface ExtractedEvidencePack {
  documents: ExtractedSourceDocument[];
  practitionerComments: string[];
  quantitativeFacts: string[];
  allUrlsInspected: string[];
}

function extractHostname(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./i, '').toLowerCase();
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
    .replace(/&nbsp;/g, ' ')
    .replace(/&#x27;/gi, "'")
    .replace(/&#x2F;/gi, '/')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .trim();
}

const QUANT_FACT_RE =
  /(?:\b\d+(?:\.\d+)?\s*(?:%|ms|µs|us|ns|s\b|sec|seconds|gb|mb|kb|tb|gib|mib|x\b|×|qps|rps|tps|tok\/s|tokens|billion|million|k\b|m\b|b\b|stars|ghz|mhz)|\$\d+(?:\.\d+)?(?:\s*\/\s*(?:1m|m|1k|k|month|hr|hour))?|\bv?\d+\.\d+(?:\.\d+)?\b)/i;

const SKEPTICISM_KEYWORDS = [
  'latency', 'overhead', 'benchmark', 'production', 'caveat', 'actually', 'however',
  'problem', 'cost', 'memory', 'p99', 'scale', 'tradeoff', 'trade-off', 'failure',
  'bottleneck', 'hype', 'skeptical', 'breaks', 'brittle', 'in practice', 'real-world',
  'compared to', 'instead of', 'downside', 'limitation', 'complexity',
];

function extractQuantitativeFacts(text: string, sourceLabel: string): string[] {
  const sentences = text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((s) => s.length >= 35 && s.length <= 260);

  const facts: string[] = [];
  const seen = new Set<string>();

  for (const s of sentences) {
    if (!QUANT_FACT_RE.test(s)) continue;
    // Skip cookie/footer/navigation dates like "Copyright 2026"
    if (/copyright|all rights reserved|subscribe|cookie|sign in|privacy policy/i.test(s)) continue;
    const key = s.toLowerCase().slice(0, 60);
    if (seen.has(key)) continue;
    seen.add(key);
    facts.push(`[${sourceLabel}] ${s}`);
    if (facts.length >= 6) break;
  }

  return facts;
}

/**
 * Strips chrome (<nav>, <header>, <footer>, <aside>, <form>, <script>, <style>) and
 * prioritizes <article> or <main> blocks to yield clean prose and real code blocks.
 */
function extractReadableFromHtml(html: string): {
  titleHint: string;
  bodyText: string;
  codeSnippets: string[];
} {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const titleHint = titleMatch ? decodeHtmlEntities(titleMatch[1].replace(/\s+/g, ' ').trim()) : '';

  // Remove noisy non-content containers first
  const cleaned = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<nav[\s\S]*?<\/nav>/gi, ' ')
    .replace(/<footer[\s\S]*?<\/footer>/gi, ' ')
    .replace(/<header[\s\S]*?<\/header>/gi, ' ')
    .replace(/<aside[\s\S]*?<\/aside>/gi, ' ')
    .replace(/<form[\s\S]*?<\/form>/gi, ' ');

  // Prefer semantic <article> or <main> content if substantial
  const articleMatch = cleaned.match(/<article[^>]*>([\s\S]*?)<\/article>/i);
  const mainMatch = cleaned.match(/<main[^>]*>([\s\S]*?)<\/main>/i);
  const candidateHtml =
    articleMatch && articleMatch[1].length > 500
      ? articleMatch[1]
      : mainMatch && mainMatch[1].length > 500
        ? mainMatch[1]
        : cleaned;

  // Capture up to 2 concise real code blocks (<pre>) if present
  const codeSnippets: string[] = [];
  const preMatches = candidateHtml.match(/<pre[^>]*>([\s\S]*?)<\/pre>/gi) || [];
  for (const pre of preMatches.slice(0, 3)) {
    const codeText = decodeHtmlEntities(pre.replace(/<[^>]+>/g, '').trim());
    if (codeText.length >= 30 && codeText.length <= 750) {
      codeSnippets.push(codeText);
    }
    if (codeSnippets.length >= 2) break;
  }

  // Extract structured paragraph/heading/list text for clean sentence boundaries
  const blocks: string[] = [];
  const blockMatches =
    candidateHtml.match(/<(?:h[1-4]|p|li|blockquote)[^>]*>([\s\S]*?)<\/(?:h[1-4]|p|li|blockquote)>/gi) ||
    [];

  for (const block of blockMatches) {
    const plain = decodeHtmlEntities(block.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
    if (plain.length < 28) continue;
    if (/^(accept cookies|subscribe|sign up|read more|share this|follow us|advertisement)/i.test(plain)) {
      continue;
    }
    blocks.push(plain);
    if (blocks.join('\n').length > 4200) break;
  }

  const bodyText =
    blocks.length >= 3
      ? blocks.join('\n')
      : decodeHtmlEntities(candidateHtml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());

  return {
    titleHint,
    bodyText: bodyText.slice(0, 3200),
    codeSnippets,
  };
}

async function fetchGitHubReadme(url: string): Promise<ExtractedSourceDocument | null> {
  const match = url.match(/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)/i);
  if (!match) return null;
  const [, owner, rawRepo] = match;
  const repo = rawRepo.replace(/\.git$/i, '').split(/[?#]/)[0];
  if (!owner || !repo) return null;

  for (const branch of ['main', 'master']) {
    try {
      const rawUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/README.md`;
      const res = await fetch(rawUrl, {
        headers: { 'User-Agent': 'pushkaraj-writes-research/2.0' },
        signal: AbortSignal.timeout(4500),
      });
      if (!res.ok) continue;
      const md = await res.text();
      if (md.length < 100) continue;

      // Extract up to 2 fenced code snippets from README
      const codeSnippets: string[] = [];
      const fenceRe = /```[a-zA-Z0-9_-]*\n([\s\S]*?)```/g;
      let fm: RegExpExecArray | null;
      while ((fm = fenceRe.exec(md)) !== null) {
        const snippet = fm[1].trim();
        if (snippet.length >= 25 && snippet.length <= 650) {
          codeSnippets.push(snippet);
          if (codeSnippets.length >= 2) break;
        }
      }

      const cleanMd = md
        .replace(/!\[[^\]]*\]\([^)]*\)/g, '') // drop badges/images
        .replace(/<[^>]+>/g, ' ')
        .replace(/\n{3,}/g, '\n\n')
        .trim();

      return {
        url,
        hostname: `github.com/${owner}/${repo}`,
        kind: 'github-readme',
        titleHint: `${owner}/${repo} README`,
        excerpt: cleanMd.slice(0, 2600),
        codeSnippets,
        quantitativeFacts: extractQuantitativeFacts(cleanMd, `${owner}/${repo}`),
      };
    } catch {
      // Try next branch
    }
  }
  return null;
}

async function fetchArxivAbstract(url: string): Promise<ExtractedSourceDocument | null> {
  const match = url.match(/(?:arxiv\.org\/(?:abs|pdf)\/|huggingface\.co\/papers\/)(\d{4}\.\d{4,5})/i);
  if (!match) return null;
  const paperId = match[1];
  try {
    const res = await fetch(`https://export.arxiv.org/api/query?id_list=${encodeURIComponent(paperId)}`, {
      headers: { 'User-Agent': 'pushkaraj-writes-research/2.0' },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    const xml = await res.text();
    const entry = xml.match(/<entry>([\s\S]*?)<\/entry>/i)?.[1];
    if (!entry) return null;
    const title = decodeHtmlEntities(
      (entry.match(/<title>([\s\S]*?)<\/title>/i)?.[1] || '').replace(/\s+/g, ' ').trim(),
    );
    const summary = decodeHtmlEntities(
      (entry.match(/<summary>([\s\S]*?)<\/summary>/i)?.[1] || '').replace(/\s+/g, ' ').trim(),
    );
    const authors = (entry.match(/<author>\s*<name>([\s\S]*?)<\/name>/gi) || [])
      .map((a) => decodeHtmlEntities(a.replace(/<[^>]+>/g, '').trim()))
      .slice(0, 5);

    if (!summary) return null;
    const fullText = `Paper: ${title}\nAuthors: ${authors.join(', ')}\nAbstract: ${summary}`;
    return {
      url,
      hostname: `arxiv:${paperId}`,
      kind: 'arxiv-paper',
      titleHint: title,
      excerpt: fullText.slice(0, 2600),
      codeSnippets: [],
      quantitativeFacts: extractQuantitativeFacts(summary, `arXiv ${paperId}`),
    };
  } catch {
    return null;
  }
}

async function fetchSingleSourceDocument(url: string): Promise<ExtractedSourceDocument | null> {
  // Specialized primary extractors first (much higher fidelity than raw HTML scraping)
  if (/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+/i.test(url) && !url.includes('/issues/') && !url.includes('/pull/')) {
    const gh = await fetchGitHubReadme(url);
    if (gh) return gh;
  }
  if (/arxiv\.org\/(?:abs|pdf)\/\d{4}\.\d{4,5}|huggingface\.co\/papers\/\d{4}\.\d{4,5}/i.test(url)) {
    const paper = await fetchArxivAbstract(url);
    if (paper) return paper;
  }

  // General readable HTML/text extractor (strictly public HTTPS + DNS + redirect checked)
  try {
    const { response: res, finalUrl } = await safePublicFetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; PushkarajEditorialResearch/2.0)',
        Accept: 'text/html, text/plain, application/xhtml+xml;q=0.9',
      },
      signal: AbortSignal.timeout(5200),
    });
    if (!res.ok) return null;
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('text/html') && !contentType.includes('text/plain')) return null;

    const raw = await res.text();
    const host = extractHostname(finalUrl || url) || extractHostname(url);

    if (contentType.includes('text/plain')) {
      const clean = raw.trim();
      if (clean.length < 140) return null;
      return {
        url: finalUrl || url,
        hostname: host,
        kind: 'article',
        excerpt: clean.slice(0, 2400),
        codeSnippets: [],
        quantitativeFacts: extractQuantitativeFacts(clean, host),
      };
    }

    const { titleHint, bodyText, codeSnippets } = extractReadableFromHtml(raw);
    if (bodyText.length < 180) return null;

    return {
      url: finalUrl || url,
      hostname: host,
      kind: 'article',
      titleHint,
      excerpt: bodyText.slice(0, 2400),
      codeSnippets,
      quantitativeFacts: extractQuantitativeFacts(bodyText, host),
    };
  } catch {
    return null;
  }
}

function scoreCommentTechnicalValue(comment: string): number {
  const lower = comment.toLowerCase();
  let score = Math.min(2, comment.length / 220);
  for (const kw of SKEPTICISM_KEYWORDS) {
    if (lower.includes(kw)) score += 1.2;
  }
  if (QUANT_FACT_RE.test(comment)) score += 1.5;
  return score;
}

async function fetchHnPractitionerComments(discussionUrl: string): Promise<string[]> {
  const match = discussionUrl.match(/news\.ycombinator\.com\/item\?id=(\d+)/i);
  if (!match) return [];
  try {
    const res = await fetch(`https://hn.algolia.com/api/v1/items/${match[1]}`, {
      signal: AbortSignal.timeout(5500),
    });
    if (!res.ok) return [];
    const json = (await res.json()) as {
      children?: Array<{ text?: string; author?: string; children?: Array<{ text?: string }> }>;
    };
    const flat: string[] = [];
    for (const c of json.children || []) {
      const top = decodeHtmlEntities((c.text || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
      if (top.length >= 75) flat.push(top);
      // Also inspect first direct reply (often contains the sharpest counter-argument!)
      const reply = c.children?.[0]?.text;
      if (reply) {
        const cleanReply = decodeHtmlEntities(reply.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
        if (cleanReply.length >= 75) flat.push(cleanReply);
      }
    }
    return flat
      .sort((a, b) => scoreCommentTechnicalValue(b) - scoreCommentTechnicalValue(a))
      .slice(0, 5)
      .map((c) => `[HN Engineer] ${c.slice(0, 440)}`);
  } catch {
    return [];
  }
}

async function fetchLobstersPractitionerComments(discussionUrl: string): Promise<string[]> {
  const match = discussionUrl.match(/lobste\.rs\/s\/([a-z0-9]+)/i);
  if (!match) return [];
  try {
    const res = await fetch(`https://lobste.rs/s/${match[1]}.json`, {
      headers: { 'User-Agent': 'pushkaraj-writes-research/2.0' },
      signal: AbortSignal.timeout(5500),
    });
    if (!res.ok) return [];
    const json = (await res.json()) as {
      comments?: Array<{ comment_plain?: string; comment?: string; score?: number }>;
    };
    const texts = (json.comments || [])
      .map((c) =>
        (c.comment_plain || decodeHtmlEntities((c.comment || '').replace(/<[^>]+>/g, ' ')))
          .replace(/\s+/g, ' ')
          .trim(),
      )
      .filter((t) => t.length >= 75);

    return texts
      .sort((a, b) => scoreCommentTechnicalValue(b) - scoreCommentTechnicalValue(a))
      .slice(0, 4)
      .map((c) => `[Lobste.rs Systems Engineer] ${c.slice(0, 440)}`);
  } catch {
    return [];
  }
}

/**
 * Builds a structured, fact-dense Evidence Pack across:
 * - Primary signal + any corroborated cluster URLs
 * - Any additional user-selected combined stories
 * - User reference URLs
 * - Cross-site Google/Bing News coverage
 * - Hacker News & Lobste.rs engineer discussions
 */
export async function gatherMultiSourceEvidence(params: {
  allSignals: AutopilotSignal[];
  referenceUrls?: string[];
  crossNewsSources: AutopilotSource[];
}): Promise<ExtractedEvidencePack> {
  const candidateUrls: string[] = [];
  const discussionUrls: string[] = [];

  for (const sig of params.allSignals) {
    if (sig.url && /^https?:\/\//i.test(sig.url)) candidateUrls.push(sig.url);
    if (sig.discussionUrl && /^https?:\/\//i.test(sig.discussionUrl)) {
      discussionUrls.push(sig.discussionUrl);
    }
    for (const cor of sig.corroboratedSources || []) {
      if (cor.url && /^https?:\/\//i.test(cor.url)) {
        if (/news\.ycombinator\.com\/item\?id=|lobste\.rs\/s\//i.test(cor.url)) {
          discussionUrls.push(cor.url);
        } else {
          candidateUrls.push(cor.url);
        }
      }
    }
  }

  for (const u of params.referenceUrls || []) {
    if (/^https?:\/\//i.test(u.trim())) candidateUrls.push(u.trim());
  }
  for (const s of params.crossNewsSources) {
    if (/^https?:\/\//i.test(s.url)) candidateUrls.push(s.url);
  }

  const uniqueDocUrls = Array.from(new Set(candidateUrls)).slice(0, 6);
  const uniqueDiscussionUrls = Array.from(new Set(discussionUrls)).slice(0, 3);

  const [docResults, commentResults] = await Promise.all([
    Promise.allSettled(uniqueDocUrls.map((u) => fetchSingleSourceDocument(u))),
    Promise.allSettled(
      uniqueDiscussionUrls.map((u) =>
        u.includes('lobste.rs/s/')
          ? fetchLobstersPractitionerComments(u)
          : fetchHnPractitionerComments(u),
      ),
    ),
  ]);

  const documents = docResults
    .map((r) => (r.status === 'fulfilled' ? r.value : null))
    .filter((d): d is ExtractedSourceDocument => Boolean(d));

  const practitionerComments = commentResults
    .flatMap((r) => (r.status === 'fulfilled' ? r.value : []))
    .slice(0, 8);

  const quantitativeFacts = Array.from(
    new Set(documents.flatMap((d) => d.quantitativeFacts)),
  ).slice(0, 14);

  return {
    documents,
    practitionerComments,
    quantitativeFacts,
    allUrlsInspected: uniqueDocUrls,
  };
}
