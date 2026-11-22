export function slugifyText(input: string): string {
  return input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 140);
}

export function stripMarkdownToPlainText(raw: string): string {
  return (raw || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^>\s*(\[![A-Z]+\]\s*)?/gm, '')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, '')
    .replace(/[*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function truncateAtWordBoundary(raw: string, maxLen = 155): string {
  const clean = stripMarkdownToPlainText(raw);
  if (clean.length <= maxLen) return clean;
  const budget = Math.max(20, maxLen - 1);
  const sliced = clean.slice(0, budget);
  const nextChar = clean.charAt(budget);
  // If we landed right on a word boundary or punctuation, keep sliced intact
  if (!nextChar || /\s|[.,;:!?]/.test(nextChar)) {
    return `${sliced.replace(/[\s,;:-]+$/, '').trim()}…`;
  }
  const lastSpace = sliced.lastIndexOf(' ');
  const cut = lastSpace > budget * 0.45 ? sliced.slice(0, lastSpace) : sliced;
  return `${cut.replace(/[\s,;:-]+$/, '').trim()}…`;
}

function isPoorOrTruncatedSummary(summary: string): boolean {
  const s = (summary || '').trim();
  if (!s) return true;
  if (/^>?\s*reading\s+time\s*:/i.test(s)) return true;
  // Detect legacy AdminEditor slice(0, 160) + '...' mid-word truncation
  if (/\w\.\.\.$/.test(s) && s.length >= 150) return true;
  return false;
}

function extractOpeningProseFromBody(body: string): string {
  if (!body || !body.trim()) return '';
  const lines = body.replace(/\r\n/g, '\n').split('\n');
  const collected: string[] = [];
  let inFence = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (/^(```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence || !line) continue;
    if (line.startsWith('|') && line.includes('|', 1)) continue;
    if (/^[-*_]{3,}$/.test(line)) continue;
    if (/^#{1,6}\s+/.test(line)) continue;
    if (/^>?\s*reading\s+time\s*:/i.test(line)) continue;
    if (/^part\s+\d+\s+of\s+\d+\s+on\s+/i.test(line)) continue;
    if (/^>/.test(line)) continue;
    if (/^!\[[^\]]*\]\([^)]+\)$/.test(line)) continue;

    const plain = stripMarkdownToPlainText(line);
    if (plain.length < 18) continue;
    collected.push(plain);
    if (collected.join(' ').length >= 175) break;
  }

  return collected.join(' ');
}

export function resolvePostExcerpt(
  post: {
    excerpt?: string;
    summary?: string;
    body?: string;
    title?: string;
  },
  maxLen = 155,
): string {
  const explicit = (post.excerpt || '').trim();
  if (explicit) {
    return truncateAtWordBoundary(explicit, maxLen);
  }

  const rawSummary = (post.summary || '').trim();
  if (rawSummary && !isPoorOrTruncatedSummary(rawSummary)) {
    return truncateAtWordBoundary(rawSummary, maxLen);
  }

  const bodyProse = extractOpeningProseFromBody(post.body || '');
  if (bodyProse) {
    return truncateAtWordBoundary(bodyProse, maxLen);
  }

  if (rawSummary) {
    const cleaned = rawSummary.replace(/^>?\s*reading\s+time\s*:[^·\n]*·?/i, '').trim();
    return truncateAtWordBoundary(cleaned || rawSummary, maxLen);
  }

  return truncateAtWordBoundary(post.title || '', maxLen);
}

export function formatSeoPageTitle(
  pageTitle: string,
  siteName = 'Pushkaraj Chaudhari',
  maxLen = 59,
): string {
  const cleanTitle = (pageTitle || '').trim();
  const cleanSite = (siteName || '').trim();
  if (!cleanTitle) return cleanSite.slice(0, maxLen);

  if (cleanSite && !cleanTitle.toLowerCase().includes(cleanSite.toLowerCase())) {
    const withSuffix = `${cleanTitle} — ${cleanSite}`;
    if (withSuffix.length <= maxLen) {
      return withSuffix;
    }
  }

  if (cleanTitle.length <= maxLen) {
    return cleanTitle;
  }

  const budget = maxLen - 1;
  const sliced = cleanTitle.slice(0, budget);
  const nextChar = cleanTitle.charAt(budget);
  if (!nextChar || /\s|[.,;:!?—-]/.test(nextChar)) {
    return `${sliced.replace(/[\s,;:—-]+$/, '').trim()}…`;
  }
  const lastSpace = sliced.lastIndexOf(' ');
  const cut = lastSpace > budget * 0.45 ? sliced.slice(0, lastSpace) : sliced;
  return `${cut.replace(/[\s,;:—-]+$/, '').trim()}…`;
}

export interface ReconcilablePost {
  id: string;
  slug: string;
  title: string;
  summary: string;
  excerpt?: string;
  series?: string;
  seriesOrder?: number;
}

const TEXT_TO_SQL_SERIES_NAME = 'Getting Reliable Answers from Text-to-SQL';

export function reconcilePostsMetadata<T extends ReconcilablePost>(posts: T[]): T[] {
  const patched = posts.map((post) => {
    const next = { ...post };
    const lowerTitle = (next.title || '').toLowerCase();

    // Fix legacy duplicate post ("How We Taught an AI to Read a Database Without Showing It the Data")
    if (lowerTitle.includes('how we taught an ai to read a database')) {
      if (
        !next.slug ||
        next.id === 'draft' ||
        next.slug.startsWith('which-tables-answer-this-question')
      ) {
        next.slug =
          'how-we-taught-an-ai-to-read-a-database-without-showing-it-the-data';
      }
      if (/^part\s+[23]\s+of\s+3\b/i.test(next.summary || '')) {
        next.summary = (next.summary || '').replace(
          /^part\s+[23]\s+of\s+3\b/i,
          'Part 1 of 3',
        );
      }
      if (!next.series) {
        next.series = TEXT_TO_SQL_SERIES_NAME;
        next.seriesOrder = next.seriesOrder || 1;
      }
    } else if (
      lowerTitle.includes('which tables answer this question') ||
      /^part\s+2\s+of\s+3\s+on\s+getting\s+reliable\s+answers\s+from\s+text-to-sql/i.test(
        next.summary || '',
      )
    ) {
      if (!next.series) {
        next.series = TEXT_TO_SQL_SERIES_NAME;
        next.seriesOrder = next.seriesOrder || 2;
      }
    } else if (
      lowerTitle.includes('text-to-sql you can trust') ||
      /^part\s+3\s+of\s+3\s+on\s+getting\s+reliable\s+answers\s+from\s+text-to-sql/i.test(
        next.summary || '',
      )
    ) {
      if (!next.series) {
        next.series = TEXT_TO_SQL_SERIES_NAME;
        next.seriesOrder = next.seriesOrder || 3;
      }
    }

    return next;
  });

  // Deduplicate any colliding slugs: prefer the post whose title slug matches the claimed slug
  const usedSlugs = new Set<string>();
  const resolved = patched.map((post) => ({ ...post }));

  // First pass: grant slug to exact title-slug owners
  const ownerIds = new Set<string>();
  for (const post of resolved) {
    const titleSlug = slugifyText(post.title);
    const currentSlug = (post.slug || '').toLowerCase();
    if (
      currentSlug &&
      (currentSlug === titleSlug || titleSlug.startsWith(currentSlug.slice(0, 24))) &&
      !usedSlugs.has(currentSlug)
    ) {
      usedSlugs.add(currentSlug);
      ownerIds.add(post.id);
      post.slug = currentSlug;
    }
  }

  // Second pass: ensure every remaining post has a strictly unique slug
  for (const post of resolved) {
    if (ownerIds.has(post.id)) continue;

    const currentSlug = (post.slug || '').toLowerCase();
    if (currentSlug && !usedSlugs.has(currentSlug)) {
      usedSlugs.add(currentSlug);
      post.slug = currentSlug;
      continue;
    }

    const base = slugifyText(post.title) || slugifyText(post.id) || 'post';
    let candidate = base;
    let counter = 2;
    while (usedSlugs.has(candidate)) {
      candidate = `${base.slice(0, 125)}-${counter}`;
      counter += 1;
    }
    usedSlugs.add(candidate);
    post.slug = candidate;
  }

  return resolved;
}
