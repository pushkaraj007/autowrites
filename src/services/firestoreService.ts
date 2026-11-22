import {
  collection,
  deleteDoc,
  doc,
  getCountFromServer,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  setDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import { BUNDLED_RESUME_ASSET_URL } from '../config/admin.ts';
import {
  DEFAULT_TECH_STACKS,
  SEED_CAREER_TIMELINE,
  SEED_POSTS,
  SEED_PROJECTS,
  SEED_SITE_CONTENT,
} from '../data/seedData.ts';
import { db, handleFirestoreError, OperationType } from '../firebase.ts';
import type {
  CareerItem,
  MediaItem,
  Post,
  Project,
  PublishStatus,
  ResumeDocument,
  ResumeMetadata,
  SiteContent,
} from '../types.ts';
import { processDeviceImage } from '../utils/imageUpload.ts';
import { computeReadTime, slugify } from '../utils/markdown.ts';
import { comparePostsByPriority, compareProjectsByPriority } from '../utils/posts.ts';
import { reconcilePostsMetadata, truncateAtWordBoundary } from '../utils/seoFormatting.ts';
import {
  clearSessionCache,
  getSessionCache,
  setSessionCache,
  trackFirestoreDelete,
  trackFirestoreRead,
  trackFirestoreWrite,
} from './tracking.ts';

function isLegacyScaffoldPost(raw: Record<string, unknown>): boolean {
  const title = typeof raw.title === 'string' ? raw.title.trim().toLowerCase() : '';
  const body = typeof raw.body === 'string' ? raw.body.trim() : '';
  return title === 'uccu' || !body;
}

const SINGLE_DOC_BODY_BYTE_LIMIT = 650_000;
const CHUNK_TARGET_BYTES = 600_000;
const CHUNK_TARGET_CHARS = 600_000;
const COMBINED_PARENT_BYTE_LIMIT = 820_000;
const textEncoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;

function utf8ByteLength(text: string): number {
  if (!text) return 0;
  if (textEncoder) return textEncoder.encode(text).length;
  return unescape(encodeURIComponent(text)).length;
}

function truncateUtf8Safe(text: string, maxBytes: number): string {
  if (!text) return '';
  if (utf8ByteLength(text) <= maxBytes) return text;
  let bytes = 0;
  let out = '';
  for (const ch of text) {
    const chBytes = utf8ByteLength(ch);
    if (bytes + chBytes > maxBytes) break;
    out += ch;
    bytes += chBytes;
  }
  return out || text.slice(0, 1);
}

function splitBodyIntoChunks(body: string): string[] {
  const chunks: string[] = [];
  let current = '';
  let currentBytes = 0;

  let i = 0;
  while (i < body.length) {
    // Fast-path slice of safe ASCII-sized segment when possible
    const remaining = body.length - i;
    const step = Math.min(remaining, Math.max(1, CHUNK_TARGET_CHARS - current.length));
    let slice = body.slice(i, i + step);
    // Avoid splitting a UTF-16 surrogate pair
    const lastCode = slice.charCodeAt(slice.length - 1);
    if (lastCode >= 0xd800 && lastCode <= 0xdbff && i + slice.length < body.length) {
      slice = body.slice(i, i + step + 1);
    }
    const sliceBytes = utf8ByteLength(slice);

    if (
      currentBytes + sliceBytes <= CHUNK_TARGET_BYTES &&
      current.length + slice.length <= CHUNK_TARGET_CHARS
    ) {
      current += slice;
      currentBytes += sliceBytes;
      i += slice.length;
      if (currentBytes >= CHUNK_TARGET_BYTES || current.length >= CHUNK_TARGET_CHARS) {
        chunks.push(current);
        current = '';
        currentBytes = 0;
      }
      continue;
    }

    // Fallback character-by-character when multi-byte UTF-8 exceeds threshold
    const cp = body.codePointAt(i);
    if (cp === undefined) break;
    const ch = String.fromCodePoint(cp);
    const chBytes = utf8ByteLength(ch);
    if (
      current.length > 0 &&
      (currentBytes + chBytes > CHUNK_TARGET_BYTES || current.length + ch.length > CHUNK_TARGET_CHARS)
    ) {
      chunks.push(current);
      current = '';
      currentBytes = 0;
    }
    current += ch;
    currentBytes += chBytes;
    i += ch.length;
  }

  if (current.length > 0) {
    chunks.push(current);
  }
  return chunks.slice(0, 500);
}

async function deleteCollectionDocs(docsToDelete: Array<{ ref: ReturnType<typeof doc> }>): Promise<void> {
  for (let i = 0; i < docsToDelete.length; i += 400) {
    const batch = writeBatch(db);
    for (const d of docsToDelete.slice(i, i + 400)) {
      batch.delete(d.ref);
    }
    await batch.commit();
    trackFirestoreDelete(Math.min(400, docsToDelete.length - i));
  }
}

export async function fetchFullItemBody(
  collectionName: 'posts' | 'projects',
  itemId: string,
  inlineBody: string,
  bodyChunkCount?: number,
  status?: PublishStatus,
): Promise<string> {
  if (!bodyChunkCount || bodyChunkCount <= 0 || !itemId) {
    return inlineBody;
  }
  try {
    const chunksCol = collection(db, collectionName, itemId, 'chunks');
    const q = status === 'published' ? query(chunksCol, where('status', '==', 'published')) : chunksCol;
    const snap = await getDocs(q);
    if (snap.empty) {
      return inlineBody;
    }
    trackFirestoreRead(snap.docs.length, snap.docs.length * 400_000);
    const ordered = [...snap.docs].sort((a, b) => {
      const aIdx = typeof a.data().index === 'number' ? a.data().index : Number(a.id);
      const bIdx = typeof b.data().index === 'number' ? b.data().index : Number(b.id);
      return aIdx - bIdx;
    });
    const combined = ordered
      .map((d) => (typeof d.data().content === 'string' ? d.data().content : ''))
      .join('');
    return combined || inlineBody;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, `${collectionName}/${itemId}/chunks`);
  }
}

function normalizePost(id: string, raw: Record<string, unknown>): Post {
  return {
    id,
    slug: typeof raw.slug === 'string' && raw.slug ? raw.slug : id,
    title: typeof raw.title === 'string' ? raw.title : 'Untitled',
    summary: typeof raw.summary === 'string' ? raw.summary : '',
    excerpt:
      typeof raw.excerpt === 'string' && raw.excerpt.trim()
        ? raw.excerpt.trim().slice(0, 160)
        : undefined,
    body: typeof raw.body === 'string' ? raw.body : '',
    bodyChunkCount:
      typeof raw.bodyChunkCount === 'number' && Number.isFinite(raw.bodyChunkCount)
        ? raw.bodyChunkCount
        : undefined,
    readTimeMinutes:
      typeof raw.readTimeMinutes === 'number' && Number.isFinite(raw.readTimeMinutes)
        ? raw.readTimeMinutes
        : undefined,
    order:
      typeof raw.order === 'number' && Number.isFinite(raw.order) && raw.order >= 0
        ? raw.order
        : undefined,
    series:
      typeof raw.series === 'string' && raw.series.trim()
        ? raw.series.trim()
        : undefined,
    seriesOrder:
      typeof raw.seriesOrder === 'number' && Number.isFinite(raw.seriesOrder) && raw.seriesOrder >= 0
        ? raw.seriesOrder
        : undefined,
    tags: Array.isArray(raw.tags)
      ? raw.tags.filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
      : [],
    status: raw.status === 'published' ? 'published' : 'draft',
    publishedAt: typeof raw.publishedAt === 'string' ? raw.publishedAt : '',
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
    coverImageUrl: typeof raw.coverImageUrl === 'string' && raw.coverImageUrl.trim() ? raw.coverImageUrl.trim() : undefined,
  };
}

function normalizeProject(id: string, raw: Record<string, unknown>): Project {
  const rawLinks =
    raw.links && typeof raw.links === 'object'
      ? (raw.links as Record<string, unknown>)
      : {};
  const links: { repo?: string; demo?: string } = {};
  if (typeof rawLinks.repo === 'string' && rawLinks.repo.trim()) {
    links.repo = rawLinks.repo.trim();
  }
  if (typeof rawLinks.demo === 'string' && rawLinks.demo.trim()) {
    links.demo = rawLinks.demo.trim();
  }

  return {
    id,
    slug: typeof raw.slug === 'string' && raw.slug ? raw.slug : id,
    title: typeof raw.title === 'string' ? raw.title : 'Untitled project',
    oneLiner: typeof raw.oneLiner === 'string' ? raw.oneLiner : '',
    stack: Array.isArray(raw.stack)
      ? raw.stack.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
      : [],
    links,
    body: typeof raw.body === 'string' ? raw.body : '',
    bodyChunkCount:
      typeof raw.bodyChunkCount === 'number' && Number.isFinite(raw.bodyChunkCount)
        ? raw.bodyChunkCount
        : undefined,
    readTimeMinutes:
      typeof raw.readTimeMinutes === 'number' && Number.isFinite(raw.readTimeMinutes)
        ? raw.readTimeMinutes
        : undefined,
    order: typeof raw.order === 'number' && Number.isFinite(raw.order) ? raw.order : 99,
    status: raw.status === 'published' ? 'published' : 'draft',
    coverImageUrl: typeof raw.coverImageUrl === 'string' && raw.coverImageUrl.trim() ? raw.coverImageUrl.trim() : undefined,
  };
}

const LEGACY_SEED_ABOUT_PREFIX =
  "I'm Pushkaraj—an AI engineer in Mumbai who spends most weekdays convincing language models";

function sanitizeCareerTimeline(rawItems: unknown[]): CareerItem[] {
  const result: CareerItem[] = [];
  for (const item of rawItems) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const role = typeof rec.role === 'string' ? rec.role.trim().slice(0, 160) : '';
    const company = typeof rec.company === 'string' ? rec.company.trim().slice(0, 160) : '';
    const period = typeof rec.period === 'string' ? rec.period.trim().slice(0, 80) : '';
    const location = typeof rec.location === 'string' ? rec.location.trim().slice(0, 120) : '';
    const summary = typeof rec.summary === 'string' ? rec.summary.trim().slice(0, 800) : '';
    if (!role || !company) continue;
    result.push({
      role,
      company,
      period: period || 'Present',
      location,
      summary,
    });
    if (result.length >= 15) break;
  }
  return result;
}

function normalizeSiteContent(raw: Record<string, unknown> | undefined): SiteContent {
  if (!raw) return SEED_SITE_CONTENT;
  const hasTechStacks = Array.isArray(raw.techStacks);
  const hasCareerTimeline = Array.isArray(raw.careerTimeline);
  const rawAboutBody = typeof raw.aboutBody === 'string' ? raw.aboutBody.trim() : '';
  const sanitizedAboutBody = rawAboutBody
    .replace(/^##\s+Now\s*/gim, '')
    .replace(/^##\s+Previously\s*/gim, '')
    .replace(/^##\s+Toolkit\s*&\s*Life\s*/gim, '')
    .trim();
  const resolvedAboutBody =
    !sanitizedAboutBody || sanitizedAboutBody.startsWith(LEGACY_SEED_ABOUT_PREFIX)
      ? SEED_SITE_CONTENT.aboutBody
      : sanitizedAboutBody;
  const hasResumeUrlProp = 'resumeUrl' in raw;
  const rawResumeUrl = typeof raw.resumeUrl === 'string' ? raw.resumeUrl.trim() : '';
  const resolvedResumeUrl =
    !hasResumeUrlProp || rawResumeUrl.startsWith('/assets/aistudio/Pushkaraj_Chaudhari_-_Resume')
      ? SEED_SITE_CONTENT.resumeUrl
      : rawResumeUrl;

  return {
    siteName:
      typeof raw.siteName === 'string' && raw.siteName.trim()
        ? raw.siteName
        : SEED_SITE_CONTENT.siteName,
    location:
      typeof raw.location === 'string' && raw.location.trim()
        ? raw.location
        : SEED_SITE_CONTENT.location,
    homeHeadline:
      typeof raw.homeHeadline === 'string' && raw.homeHeadline.trim()
        ? raw.homeHeadline
        : SEED_SITE_CONTENT.homeHeadline,
    aboutTitle:
      typeof raw.aboutTitle === 'string' && raw.aboutTitle.trim()
        ? raw.aboutTitle
        : SEED_SITE_CONTENT.aboutTitle,
    aboutBody: resolvedAboutBody,
    techStacks: hasTechStacks
      ? (raw.techStacks as unknown[]).filter(
          (item): item is string => typeof item === 'string' && item.trim().length > 0,
        )
      : DEFAULT_TECH_STACKS,
    careerTimeline: hasCareerTimeline
      ? sanitizeCareerTimeline(raw.careerTimeline as unknown[])
      : SEED_CAREER_TIMELINE,
    email:
      typeof raw.email === 'string' && raw.email.trim()
        ? raw.email
        : SEED_SITE_CONTENT.email,
    githubUrl:
      typeof raw.githubUrl === 'string'
        ? raw.githubUrl
        : SEED_SITE_CONTENT.githubUrl,
    linkedinUrl:
      typeof raw.linkedinUrl === 'string'
        ? raw.linkedinUrl
        : SEED_SITE_CONTENT.linkedinUrl,
    resumeUrl: resolvedResumeUrl,
    updatedAt:
      typeof raw.updatedAt === 'string'
        ? raw.updatedAt
        : SEED_SITE_CONTENT.updatedAt,
  };
}

function getFallbackPublishedPosts(): Post[] {
  return reconcilePostsMetadata(
    SEED_POSTS.filter((p) => p.status === 'published').map((p) => ({ id: p.slug, ...p })),
  ).sort(comparePostsByPriority);
}

function getFallbackPublishedProjects(): Project[] {
  return SEED_PROJECTS.filter((p) => p.status === 'published')
    .map((p) => ({ id: p.slug, ...p }))
    .sort(compareProjectsByPriority);
}

async function isDatabaseInitialized(): Promise<boolean> {
  try {
    const snap = await getDoc(doc(db, 'siteContent', 'main'));
    return snap.exists();
  } catch {
    return false;
  }
}

export function subscribeSiteContent(
  onData: (content: SiteContent) => void,
  onError?: (err: unknown) => void,
): Unsubscribe {
  const ref = doc(db, 'siteContent', 'main');
  return onSnapshot(
    ref,
    (snap) => {
      if (!snap.exists()) {
        onData(SEED_SITE_CONTENT);
        return;
      }
      onData(normalizeSiteContent(snap.data()));
    },
    (error) => {
      if (onError) {
        onError(error);
      } else {
        handleFirestoreError(error, OperationType.GET, 'siteContent/main');
      }
    },
  );
}

export function subscribePublishedPosts(
  onData: (posts: Post[]) => void,
  onError?: (err: unknown) => void,
): Unsubscribe {
  const q = query(collection(db, 'posts'), where('status', '==', 'published'));
  return onSnapshot(
    q,
    async (snap) => {
      const items = snap.docs
        .filter((d) => !isLegacyScaffoldPost(d.data()))
        .map((d) => normalizePost(d.id, d.data()));
      if (items.length === 0) {
        const initialized = await isDatabaseInitialized();
        onData(initialized ? [] : getFallbackPublishedPosts());
        return;
      }
      onData(reconcilePostsMetadata(items).sort(comparePostsByPriority));
    },
    (error) => {
      if (onError) {
        onError(error);
      } else {
        handleFirestoreError(error, OperationType.LIST, 'posts');
      }
    },
  );
}

export function subscribePublishedProjects(
  onData: (projects: Project[]) => void,
  onError?: (err: unknown) => void,
): Unsubscribe {
  const q = query(collection(db, 'projects'), where('status', '==', 'published'));
  return onSnapshot(
    q,
    async (snap) => {
      const items = snap.docs.map((d) => normalizeProject(d.id, d.data()));
      if (items.length === 0) {
        const initialized = await isDatabaseInitialized();
        onData(initialized ? [] : getFallbackPublishedProjects());
        return;
      }
      onData(items.sort(compareProjectsByPriority));
    },
    (error) => {
      if (onError) {
        onError(error);
      } else {
        handleFirestoreError(error, OperationType.LIST, 'projects');
      }
    },
  );
}

export async function fetchSiteContent(): Promise<SiteContent> {
  const cached = getSessionCache<SiteContent>('site_content');
  if (cached) {
    return cached;
  }
  try {
    const snap = await getDoc(doc(db, 'siteContent', 'main'));
    trackFirestoreRead(1, 1500);
    const resolved = snap.exists() ? normalizeSiteContent(snap.data()) : SEED_SITE_CONTENT;
    setSessionCache('site_content', resolved);
    return resolved;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, 'siteContent/main');
  }
}

export async function saveSiteContent(
  input: Omit<SiteContent, 'updatedAt'>,
): Promise<SiteContent> {
  const cleanStacks = input.techStacks
    .map((line) => line.trim().slice(0, 400))
    .filter(Boolean)
    .slice(0, 12);

  const cleanTimeline = sanitizeCareerTimeline(input.careerTimeline || []);

  const payload: SiteContent = {
    siteName: (input.siteName.trim() || SEED_SITE_CONTENT.siteName).slice(0, 120),
    location: (input.location.trim() || SEED_SITE_CONTENT.location).slice(0, 120),
    homeHeadline: input.homeHeadline.trim().slice(0, 500),
    aboutTitle: (input.aboutTitle.trim() || 'About').slice(0, 120),
    aboutBody: input.aboutBody.trim().slice(0, 200000),
    techStacks: cleanStacks,
    careerTimeline: cleanTimeline,
    email: input.email.trim().slice(0, 160),
    githubUrl: input.githubUrl.trim().slice(0, 300),
    linkedinUrl: input.linkedinUrl.trim().slice(0, 300),
    resumeUrl: input.resumeUrl.trim().slice(0, 300),
    updatedAt: new Date().toISOString(),
  };

  try {
    await setDoc(doc(db, 'siteContent', 'main'), payload);
    trackFirestoreWrite(1);
    clearSessionCache('site_content');
    return payload;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'siteContent/main');
  }
}

export async function fetchPublishedPosts(): Promise<Post[]> {
  const cached = getSessionCache<Post[]>('published_posts');
  if (cached) {
    return cached;
  }
  try {
    const q = query(collection(db, 'posts'), where('status', '==', 'published'));
    const snap = await getDocs(q);
    trackFirestoreRead(snap.docs.length, snap.docs.length * 800);
    const items = snap.docs
      .filter((d) => !isLegacyScaffoldPost(d.data()))
      .map((d) => normalizePost(d.id, d.data()));
    if (items.length === 0) {
      const initialized = await isDatabaseInitialized();
      const res = initialized ? [] : getFallbackPublishedPosts();
      setSessionCache('published_posts', res);
      return res;
    }
    const sorted = reconcilePostsMetadata(items).sort(comparePostsByPriority);
    setSessionCache('published_posts', sorted);
    return sorted;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'posts');
  }
}

export async function fetchPublishedPostBySlug(slug: string): Promise<Post | null> {
  const posts = await fetchPublishedPosts();
  return posts.find((p) => p.slug === slug || p.id === slug) ?? null;
}

export async function fetchAllPostsAdmin(): Promise<Post[]> {
  try {
    const snap = await getDocs(collection(db, 'posts'));
    trackFirestoreRead(snap.docs.length, snap.docs.length * 800);
    const items = snap.docs.map((d) => normalizePost(d.id, d.data()));
    return reconcilePostsMetadata(items).sort(comparePostsByPriority);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'posts');
  }
}

export interface SavePostInput {
  id?: string;
  slug: string;
  title: string;
  summary: string;
  excerpt?: string;
  body: string;
  tags: string[];
  status: PublishStatus;
  existingPublishedAt?: string;
  coverImageUrl?: string;
  order?: number;
  series?: string;
  seriesOrder?: number;
}

export async function savePost(input: SavePostInput): Promise<Post> {
  const rawSlug = slugify(input.slug || input.title)
    .slice(0, 140)
    .replace(/^-+|-+$/g, '');
  const cleanSlug = rawSlug || `post-${Date.now().toString(36)}`;
  const generatedId = `post_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const docId = (input.id ? input.id.trim() : generatedId).slice(0, 160);
  const now = new Date().toISOString();
  const isPublishing = input.status === 'published';
  const publishedAt = isPublishing
    ? (input.existingPublishedAt || now).slice(0, 64)
    : (input.existingPublishedAt || '').slice(0, 64);

  const cleanTitle = (input.title || '').trim().slice(0, 200) || 'Untitled Post';
  const cleanSummary = (input.summary || '').trim().slice(0, 500);
  const cleanExcerpt =
    typeof input.excerpt === 'string' && input.excerpt.trim()
      ? truncateAtWordBoundary(input.excerpt.trim(), 155)
      : undefined;
  const fullBody =
    typeof input.body === 'string' && input.body.trim().length > 0
      ? input.body
      : 'Draft notes.';
  const cleanTags = Array.from(
    new Set(
      (input.tags || [])
        .map((t) => t.trim().toLowerCase().slice(0, 40))
        .filter(Boolean),
    ),
  ).slice(0, 10);
  const coverImageUrl =
    input.coverImageUrl && input.coverImageUrl.trim()
      ? input.coverImageUrl.trim().slice(0, 1040000)
      : '';
  const readTimeMinutes = computeReadTime(fullBody);

  const cleanOrder =
    typeof input.order === 'number' && Number.isFinite(input.order) && input.order >= 0
      ? Math.min(10000, Math.round(input.order))
      : undefined;
  const cleanSeries =
    typeof input.series === 'string' && input.series.trim()
      ? input.series.trim().slice(0, 120)
      : undefined;
  const cleanSeriesOrder =
    cleanSeries &&
    typeof input.seriesOrder === 'number' &&
    Number.isFinite(input.seriesOrder) &&
    input.seriesOrder >= 1
      ? Math.min(500, Math.round(input.seriesOrder))
      : undefined;

  const needsChunking =
    fullBody.length > SINGLE_DOC_BODY_BYTE_LIMIT ||
    utf8ByteLength(fullBody) > SINGLE_DOC_BODY_BYTE_LIMIT ||
    utf8ByteLength(fullBody) + utf8ByteLength(coverImageUrl) > COMBINED_PARENT_BYTE_LIMIT;

  const chunks = needsChunking ? splitBodyIntoChunks(fullBody) : [];
  const parentBody = needsChunking
    ? truncateUtf8Safe(fullBody, 8000) || fullBody.slice(0, 1000)
    : fullBody;

  const payload: {
    slug: string;
    title: string;
    summary: string;
    excerpt?: string;
    body: string;
    bodyChunkCount: number;
    readTimeMinutes: number;
    tags: string[];
    status: PublishStatus;
    publishedAt: string;
    updatedAt: string;
    coverImageUrl: string;
    order?: number;
    series?: string;
    seriesOrder?: number;
  } = {
    slug: cleanSlug,
    title: cleanTitle,
    summary: cleanSummary,
    body: parentBody,
    bodyChunkCount: chunks.length,
    readTimeMinutes,
    tags: cleanTags,
    status: input.status,
    publishedAt,
    updatedAt: now,
    coverImageUrl,
  };
  if (cleanExcerpt !== undefined) {
    payload.excerpt = cleanExcerpt;
  }
  if (cleanOrder !== undefined) {
    payload.order = cleanOrder;
  }
  if (cleanSeries !== undefined) {
    payload.series = cleanSeries;
    if (cleanSeriesOrder !== undefined) {
      payload.seriesOrder = cleanSeriesOrder;
    }
  }

  try {
    const parentRef = doc(db, 'posts', docId);
    const chunksCol = collection(db, 'posts', docId, 'chunks');
    const existingChunksSnap = input.id ? await getDocs(chunksCol) : null;

    if (chunks.length === 0) {
      await setDoc(parentRef, payload);
      trackFirestoreWrite(1);
      if (existingChunksSnap && !existingChunksSnap.empty) {
        await deleteCollectionDocs(existingChunksSnap.docs);
      }
    } else {
      // Commit parent + first batch of chunks atomically
      const firstBatch = writeBatch(db);
      firstBatch.set(parentRef, payload);
      const firstGroup = chunks.slice(0, 400);
      firstGroup.forEach((content, idx) => {
        firstBatch.set(doc(db, 'posts', docId, 'chunks', String(idx)), {
          index: idx,
          content,
          status: input.status,
        });
      });
      await firstBatch.commit();
      trackFirestoreWrite(1 + firstGroup.length);

      for (let start = 400; start < chunks.length; start += 400) {
        const batch = writeBatch(db);
        const group = chunks.slice(start, start + 400);
        group.forEach((content, offset) => {
          const idx = start + offset;
          batch.set(doc(db, 'posts', docId, 'chunks', String(idx)), {
            index: idx,
            content,
            status: input.status,
          });
        });
        await batch.commit();
        trackFirestoreWrite(group.length);
      }

      if (existingChunksSnap && !existingChunksSnap.empty) {
        const stale = existingChunksSnap.docs.filter((d) => {
          const idx = Number(d.id);
          return !Number.isFinite(idx) || idx >= chunks.length;
        });
        if (stale.length > 0) {
          await deleteCollectionDocs(stale);
        }
      }
    }

    clearSessionCache();
    return {
      id: docId,
      ...payload,
      body: fullBody,
      coverImageUrl: payload.coverImageUrl || undefined,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `posts/${docId}`);
  }
}

export async function deletePost(id: string): Promise<void> {
  try {
    const chunksSnap = await getDocs(collection(db, 'posts', id, 'chunks'));
    if (!chunksSnap.empty) {
      await deleteCollectionDocs(chunksSnap.docs);
    }
    await deleteDoc(doc(db, 'posts', id));
    trackFirestoreDelete(1);
    clearSessionCache();
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `posts/${id}`);
  }
}

export async function fetchPublishedProjects(): Promise<Project[]> {
  const cached = getSessionCache<Project[]>('published_projects');
  if (cached) {
    return cached;
  }
  try {
    const q = query(collection(db, 'projects'), where('status', '==', 'published'));
    const snap = await getDocs(q);
    trackFirestoreRead(snap.docs.length, snap.docs.length * 800);
    const items = snap.docs.map((d) => normalizeProject(d.id, d.data()));
    if (items.length === 0) {
      const initialized = await isDatabaseInitialized();
      const res = initialized ? [] : getFallbackPublishedProjects();
      setSessionCache('published_projects', res);
      return res;
    }
    const sorted = items.sort(compareProjectsByPriority);
    setSessionCache('published_projects', sorted);
    return sorted;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'projects');
  }
}

export async function fetchPublishedProjectBySlug(slug: string): Promise<Project | null> {
  const projects = await fetchPublishedProjects();
  return projects.find((p) => p.slug === slug || p.id === slug) ?? null;
}

export async function fetchAllProjectsAdmin(): Promise<Project[]> {
  try {
    const snap = await getDocs(collection(db, 'projects'));
    trackFirestoreRead(snap.docs.length, snap.docs.length * 800);
    const items = snap.docs.map((d) => normalizeProject(d.id, d.data()));
    return items.sort(compareProjectsByPriority);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'projects');
  }
}

export interface SaveProjectInput {
  id?: string;
  slug: string;
  title: string;
  oneLiner: string;
  stack: string[];
  repoUrl?: string;
  demoUrl?: string;
  body: string;
  order: number;
  status: PublishStatus;
  coverImageUrl?: string;
}

export async function saveProject(input: SaveProjectInput): Promise<Project> {
  const rawSlug = slugify(input.slug || input.title)
    .slice(0, 140)
    .replace(/^-+|-+$/g, '');
  const cleanSlug = rawSlug || `project-${Date.now().toString(36)}`;
  const generatedId = `proj_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const docId = (input.id ? input.id.trim() : generatedId).slice(0, 160);
  const links: { repo?: string; demo?: string } = {};
  if (input.repoUrl && input.repoUrl.trim()) {
    links.repo = input.repoUrl.trim().slice(0, 300);
  }
  if (input.demoUrl && input.demoUrl.trim()) {
    links.demo = input.demoUrl.trim().slice(0, 300);
  }

  const cleanTitle = (input.title || '').trim().slice(0, 200) || 'Untitled Project';
  const cleanOneLiner =
    (input.oneLiner || '').trim().slice(0, 500) || cleanTitle;
  const fullBody =
    typeof input.body === 'string' && input.body.trim().length > 0
      ? input.body
      : 'Project case study draft.';
  const cleanStack = Array.from(
    new Set(
      (input.stack || [])
        .map((s) => s.trim().slice(0, 60))
        .filter(Boolean),
    ),
  ).slice(0, 20);
  const coverImageUrl =
    input.coverImageUrl && input.coverImageUrl.trim()
      ? input.coverImageUrl.trim().slice(0, 1040000)
      : '';
  const readTimeMinutes = computeReadTime(fullBody);

  const needsChunking =
    fullBody.length > SINGLE_DOC_BODY_BYTE_LIMIT ||
    utf8ByteLength(fullBody) > SINGLE_DOC_BODY_BYTE_LIMIT ||
    utf8ByteLength(fullBody) + utf8ByteLength(coverImageUrl) > COMBINED_PARENT_BYTE_LIMIT;

  const chunks = needsChunking ? splitBodyIntoChunks(fullBody) : [];
  const parentBody = needsChunking
    ? truncateUtf8Safe(fullBody, 8000) || fullBody.slice(0, 1000)
    : fullBody;

  const payload = {
    slug: cleanSlug,
    title: cleanTitle,
    oneLiner: cleanOneLiner,
    stack: cleanStack,
    links,
    body: parentBody,
    bodyChunkCount: chunks.length,
    readTimeMinutes,
    order: Number.isFinite(input.order)
      ? Math.min(10000, Math.max(0, Math.round(input.order)))
      : 1,
    status: input.status,
    coverImageUrl,
  };

  try {
    const parentRef = doc(db, 'projects', docId);
    const chunksCol = collection(db, 'projects', docId, 'chunks');
    const existingChunksSnap = input.id ? await getDocs(chunksCol) : null;

    if (chunks.length === 0) {
      await setDoc(parentRef, payload);
      trackFirestoreWrite(1);
      if (existingChunksSnap && !existingChunksSnap.empty) {
        await deleteCollectionDocs(existingChunksSnap.docs);
      }
    } else {
      const firstBatch = writeBatch(db);
      firstBatch.set(parentRef, payload);
      const firstGroup = chunks.slice(0, 400);
      firstGroup.forEach((content, idx) => {
        firstBatch.set(doc(db, 'projects', docId, 'chunks', String(idx)), {
          index: idx,
          content,
          status: input.status,
        });
      });
      await firstBatch.commit();
      trackFirestoreWrite(1 + firstGroup.length);

      for (let start = 400; start < chunks.length; start += 400) {
        const batch = writeBatch(db);
        const group = chunks.slice(start, start + 400);
        group.forEach((content, offset) => {
          const idx = start + offset;
          batch.set(doc(db, 'projects', docId, 'chunks', String(idx)), {
            index: idx,
            content,
            status: input.status,
          });
        });
        await batch.commit();
        trackFirestoreWrite(group.length);
      }

      if (existingChunksSnap && !existingChunksSnap.empty) {
        const stale = existingChunksSnap.docs.filter((d) => {
          const idx = Number(d.id);
          return !Number.isFinite(idx) || idx >= chunks.length;
        });
        if (stale.length > 0) {
          await deleteCollectionDocs(stale);
        }
      }
    }

    clearSessionCache();
    return {
      id: docId,
      ...payload,
      body: fullBody,
      coverImageUrl: payload.coverImageUrl || undefined,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `projects/${docId}`);
  }
}

export async function deleteProject(id: string): Promise<void> {
  try {
    const chunksSnap = await getDocs(collection(db, 'projects', id, 'chunks'));
    if (!chunksSnap.empty) {
      await deleteCollectionDocs(chunksSnap.docs);
    }
    await deleteDoc(doc(db, 'projects', id));
    trackFirestoreDelete(1);
    clearSessionCache();
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `projects/${id}`);
  }
}

export async function updatePostsPriority(
  updates: Array<{ id: string; order: number }>,
): Promise<void> {
  if (updates.length === 0) return;
  const now = new Date().toISOString();
  try {
    for (let i = 0; i < updates.length; i += 400) {
      const slice = updates.slice(i, i + 400);
      const batch = writeBatch(db);
      for (const u of slice) {
        const cleanOrder = Math.min(10000, Math.max(0, Math.round(u.order)));
        batch.update(doc(db, 'posts', u.id), {
          order: cleanOrder,
          updatedAt: now,
        });
      }
      await batch.commit();
      trackFirestoreWrite(slice.length);
    }
    clearSessionCache();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, 'posts/reorder');
  }
}

export async function updateProjectsPriority(
  updates: Array<{ id: string; order: number }>,
): Promise<void> {
  if (updates.length === 0) return;
  try {
    for (let i = 0; i < updates.length; i += 400) {
      const slice = updates.slice(i, i + 400);
      const batch = writeBatch(db);
      for (const u of slice) {
        const cleanOrder = Math.min(10000, Math.max(0, Math.round(u.order)));
        batch.update(doc(db, 'projects', u.id), {
          order: cleanOrder,
        });
      }
      await batch.commit();
      trackFirestoreWrite(slice.length);
    }
    clearSessionCache();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, 'projects/reorder');
  }
}

export async function seedInitialContentInFirestore(forceMissing = false): Promise<{
  removedLegacyCount: number;
  seededPosts: number;
  seededProjects: number;
  seededSiteContent: boolean;
}> {
  let removedLegacyCount = 0;
  let seededPosts = 0;
  let seededProjects = 0;
  let seededSiteContent = false;

  try {
    const siteSnap = await getDoc(doc(db, 'siteContent', 'main'));
    if (!siteSnap.exists()) {
      await setDoc(doc(db, 'siteContent', 'main'), SEED_SITE_CONTENT);
      trackFirestoreWrite(1);
      seededSiteContent = true;
    }

    const postSnap = await getDocs(collection(db, 'posts'));
    trackFirestoreRead(postSnap.docs.length, postSnap.docs.length * 800);
    for (const d of postSnap.docs) {
      if (isLegacyScaffoldPost(d.data())) {
        await deleteDoc(doc(db, 'posts', d.id));
        trackFirestoreDelete(1);
        removedLegacyCount += 1;
      }
    }

    const nonLegacyPosts = postSnap.docs.filter((d) => !isLegacyScaffoldPost(d.data()));
    const existingPostSlugs = new Set(
      nonLegacyPosts.map((d) =>
        typeof d.data().slug === 'string' ? d.data().slug : d.id,
      ),
    );

    if (forceMissing || nonLegacyPosts.length === 0) {
      for (const post of SEED_POSTS) {
        if (!existingPostSlugs.has(post.slug) && !nonLegacyPosts.some((d) => d.id === post.slug)) {
          await setDoc(doc(db, 'posts', post.slug), post);
          trackFirestoreWrite(1);
          seededPosts += 1;
        }
      }
    }

    const projectSnap = await getDocs(collection(db, 'projects'));
    trackFirestoreRead(projectSnap.docs.length, projectSnap.docs.length * 800);
    const existingProjectSlugs = new Set(
      projectSnap.docs.map((d) =>
        typeof d.data().slug === 'string' ? d.data().slug : d.id,
      ),
    );

    if (forceMissing || projectSnap.empty) {
      for (const project of SEED_PROJECTS) {
        if (
          !existingProjectSlugs.has(project.slug) &&
          !projectSnap.docs.some((d) => d.id === project.slug)
        ) {
          await setDoc(doc(db, 'projects', project.slug), project);
          trackFirestoreWrite(1);
          seededProjects += 1;
        }
      }
    }

    await syncBundledResumeToFirestore(true);
    clearSessionCache();
    return { removedLegacyCount, seededPosts, seededProjects, seededSiteContent };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'posts');
  }
}

export async function uploadMediaToFirestore(
  file: File,
  customName?: string,
): Promise<MediaItem> {
  const processed = await processDeviceImage(file);
  const now = new Date().toISOString();
  const rawId = `${Date.now()}_${slugify(customName || processed.name || 'image')}`
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 80);
  const docId = `media_${rawId}`;

  const docPayload = {
    name: (customName || processed.name).slice(0, 180),
    dataUrl: processed.dataUrl,
    sizeBytes: processed.sizeBytes,
    createdAt: now,
  };

  try {
    await setDoc(doc(db, 'media', docId), docPayload);
    trackFirestoreWrite(1);
    return { id: docId, ...docPayload };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `media/${docId}`);
  }
}

export async function fetchAllMediaAdmin(): Promise<MediaItem[]> {
  try {
    const snap = await getDocs(collection(db, 'media'));
    trackFirestoreRead(snap.docs.length, snap.docs.length * 2000);
    const items = snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        name: typeof data.name === 'string' ? data.name : d.id,
        dataUrl: typeof data.dataUrl === 'string' ? data.dataUrl : '',
        sizeBytes: typeof data.sizeBytes === 'number' ? data.sizeBytes : 0,
        createdAt: typeof data.createdAt === 'string' ? data.createdAt : '',
      } as MediaItem;
    });
    return items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'media');
  }
}

export async function deleteMediaItem(id: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'media', id));
    trackFirestoreDelete(1);
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `media/${id}`);
  }
}

const MAX_RESUME_PDF_BYTES = 700 * 1024; // Keeps base64 safely < 1 MB Firestore doc limit

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export async function fetchResumeMetadata(): Promise<ResumeMetadata | null> {
  try {
    const snap = await getDoc(doc(db, 'resume', 'main'));
    trackFirestoreRead(1, 2000);
    if (!snap.exists()) return null;
    const data = snap.data();
    return {
      fileName: typeof data.fileName === 'string' ? data.fileName : 'Resume.pdf',
      mimeType: 'application/pdf',
      sizeBytes: typeof data.sizeBytes === 'number' ? data.sizeBytes : 0,
      updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : '',
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, 'resume/main');
  }
}

export async function saveResumePdfBytes(
  fileName: string,
  buffer: ArrayBuffer,
): Promise<ResumeMetadata> {
  const sizeBytes = buffer.byteLength;
  if (sizeBytes < 16) {
    throw new Error('Selected PDF file is empty or invalid.');
  }
  if (sizeBytes > MAX_RESUME_PDF_BYTES) {
    throw new Error('Resume PDF must be 700 KB or smaller to fit within Firestore document limits.');
  }

  const headerBytes = new Uint8Array(buffer.slice(0, 5));
  const magic = String.fromCharCode(...headerBytes);
  if (!magic.startsWith('%PDF-')) {
    throw new Error('Invalid PDF file format (missing %PDF- signature).');
  }

  const cleanName =
    fileName
      .trim()
      .replace(/[^a-zA-Z0-9._-]/g, '_')
      .slice(0, 180) || 'Pushkaraj_Chaudhari_Resume.pdf';

  const payload: ResumeDocument = {
    fileName: cleanName,
    mimeType: 'application/pdf',
    sizeBytes,
    dataBase64: arrayBufferToBase64(buffer),
    updatedAt: new Date().toISOString(),
  };

  try {
    await setDoc(doc(db, 'resume', 'main'), payload);
    trackFirestoreWrite(1);
    return {
      fileName: payload.fileName,
      mimeType: payload.mimeType,
      sizeBytes: payload.sizeBytes,
      updatedAt: payload.updatedAt,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'resume/main');
  }
}

export async function uploadResumePdfToFirestore(file: File): Promise<ResumeMetadata> {
  const isPdf =
    file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
  if (!isPdf) {
    throw new Error('Please upload a valid .pdf file.');
  }
  const buffer = await file.arrayBuffer();
  return saveResumePdfBytes(file.name, buffer);
}

export async function deleteResumeFromFirestore(): Promise<void> {
  try {
    await deleteDoc(doc(db, 'resume', 'main'));
    trackFirestoreDelete(1);
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, 'resume/main');
  }
}

export async function syncBundledResumeToFirestore(
  onlyIfMissing = false,
): Promise<ResumeMetadata | null> {
  try {
    if (onlyIfMissing) {
      const existingSnap = await getDoc(doc(db, 'resume', 'main'));
      if (existingSnap.exists()) {
        const data = existingSnap.data();
        return {
          fileName: typeof data.fileName === 'string' ? data.fileName : 'Resume.pdf',
          mimeType: 'application/pdf',
          sizeBytes: typeof data.sizeBytes === 'number' ? data.sizeBytes : 0,
          updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : '',
        };
      }
    }

    const res = await fetch(BUNDLED_RESUME_ASSET_URL);
    if (!res.ok) {
      throw new Error('Could not fetch bundled resume PDF.');
    }
    const buffer = await res.arrayBuffer();
    return await saveResumePdfBytes('Pushkaraj_Chaudhari_Resume.pdf', buffer);
  } catch (err) {
    if (onlyIfMissing) {
      console.debug('Resume auto-sync notice:', err);
      return null;
    }
    throw err;
  }
}

// Insights data models & queries
export interface DailyStatItem {
  day: string; // YYYY-MM-DD
  reads: number;
  writes: number;
  deletes: number;
  bytesRead: number;
  pageViews: number;
  visitors: number;
}

export interface ContentPerformanceItem {
  id: string;
  type: 'post' | 'project';
  title: string;
  slug: string;
  views: number;
  likes: number;
  comments: number;
}

export interface CommentItem {
  id: string;
  author: string;
  itemTitle: string;
  text: string;
  createdAt: string;
}

export async function fetchDailyStats(limitDays = 30): Promise<DailyStatItem[]> {
  try {
    const q = query(collection(db, 'stats'), orderBy('__name__', 'desc'), limit(limitDays));
    const snap = await getDocs(q);
    trackFirestoreRead(snap.docs.length, snap.docs.length * 300);
    const items: DailyStatItem[] = snap.docs.map((d) => {
      const data = d.data();
      return {
        day: d.id,
        reads: typeof data.reads === 'number' ? data.reads : 0,
        writes: typeof data.writes === 'number' ? data.writes : 0,
        deletes: typeof data.deletes === 'number' ? data.deletes : 0,
        bytesRead: typeof data.bytesRead === 'number' ? data.bytesRead : 0,
        pageViews: typeof data.pageViews === 'number' ? data.pageViews : 0,
        visitors: typeof data.visitors === 'number' ? data.visitors : 0,
      };
    });
    return items.sort((a, b) => a.day.localeCompare(b.day));
  } catch (err) {
    console.debug('Stats query notice:', err);
    return [];
  }
}

export async function fetchContentPerformance(): Promise<ContentPerformanceItem[]> {
  try {
    const [postsSnap, projsSnap, viewsSnap] = await Promise.all([
      getDocs(collection(db, 'posts')),
      getDocs(collection(db, 'projects')),
      getDocs(collection(db, 'views')),
    ]);

    trackFirestoreRead(
      postsSnap.docs.length + projsSnap.docs.length + viewsSnap.docs.length,
      (postsSnap.docs.length + projsSnap.docs.length + viewsSnap.docs.length) * 500,
    );

    const viewsMap = new Map<string, number>();
    for (const d of viewsSnap.docs) {
      const data = d.data();
      viewsMap.set(d.id, typeof data.count === 'number' ? data.count : 0);
    }

    const items: ContentPerformanceItem[] = [];

    for (const d of postsSnap.docs) {
      const data = d.data();
      const slug = typeof data.slug === 'string' ? data.slug : d.id;
      const views = viewsMap.get(`post_${slug}`) || viewsMap.get(`post_${d.id}`) || 0;
      items.push({
        id: d.id,
        type: 'post',
        title: typeof data.title === 'string' ? data.title : 'Untitled post',
        slug,
        views,
        likes: 0,
        comments: 0,
      });
    }

    for (const d of projsSnap.docs) {
      const data = d.data();
      const slug = typeof data.slug === 'string' ? data.slug : d.id;
      const views = viewsMap.get(`project_${slug}`) || viewsMap.get(`project_${d.id}`) || 0;
      items.push({
        id: d.id,
        type: 'project',
        title: typeof data.title === 'string' ? data.title : 'Untitled project',
        slug,
        views,
        likes: 0,
        comments: 0,
      });
    }

    items.sort((a, b) => b.views - a.views);
    const top10 = items.slice(0, 10);

    // Likes and comments counts using getCountFromServer only when Insights opens
    await Promise.all(
      top10.map(async (item) => {
        try {
          const lq = query(
            collection(db, 'likes'),
            where('itemType', '==', item.type),
            where('itemId', '==', item.id),
          );
          const lsnap = await getCountFromServer(lq);
          item.likes = lsnap.data().count;
        } catch {
          item.likes = 0;
        }

        try {
          const cq = query(
            collection(db, 'comments'),
            where('itemType', '==', item.type),
            where('itemId', '==', item.id),
          );
          const csnap = await getCountFromServer(cq);
          item.comments = csnap.data().count;
        } catch {
          item.comments = 0;
        }
      }),
    );

    return top10;
  } catch (err) {
    console.debug('Content performance notice:', err);
    return [];
  }
}

export async function fetchTotalRegisteredUsersCount(): Promise<number> {
  try {
    const snap = await getCountFromServer(collection(db, 'users'));
    return snap.data().count;
  } catch {
    return 0;
  }
}

export async function fetchRecentComments(limitCount = 30): Promise<CommentItem[]> {
  try {
    const q = query(collection(db, 'comments'), orderBy('createdAt', 'desc'), limit(limitCount));
    const snap = await getDocs(q);
    trackFirestoreRead(snap.docs.length, snap.docs.length * 300);
    return snap.docs.map((d) => {
      const data = d.data();
      let createdIso = '';
      const rawCreated = data.createdAt as { toDate?: () => Date } | string | undefined;
      if (rawCreated && typeof rawCreated === 'object' && typeof rawCreated.toDate === 'function') {
        createdIso = rawCreated.toDate().toISOString();
      } else if (typeof rawCreated === 'string') {
        createdIso = rawCreated;
      }
      return {
        id: d.id,
        author:
          typeof data.displayName === 'string'
            ? data.displayName
            : typeof data.author === 'string'
              ? data.author
              : 'Visitor',
        itemTitle:
          typeof data.itemTitle === 'string'
            ? data.itemTitle
            : `${data.itemType === 'project' ? 'Project' : 'Post'} · ${typeof data.itemId === 'string' ? data.itemId : ''}`,
        text: typeof data.text === 'string' ? data.text : '',
        createdAt: createdIso,
      };
    });
  } catch {
    return [];
  }
}

export async function deleteComment(commentId: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'comments', commentId));
    trackFirestoreDelete(1);
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `comments/${commentId}`);
  }
}

export interface CollectionStorageBreakdown {
  collection: string;
  count: number;
  bytes: number;
}

export async function estimateStorageBreakdown(): Promise<{
  totalBytes: number;
  breakdown: CollectionStorageBreakdown[];
}> {
  const bundle = await fetchInsightsStorageAndPerformance({ includeEngagementCounts: false });
  return bundle.storage;
}

export async function fetchInsightsStorageAndPerformance(options?: {
  includeEngagementCounts?: boolean;
}): Promise<{
  performance: ContentPerformanceItem[];
  storage: { totalBytes: number; breakdown: CollectionStorageBreakdown[] };
  messagesCount: number;
}> {
  const includeEngagementCounts = options?.includeEngagementCounts !== false;
  try {
    const [postsSnap, projsSnap, mediaSnap, siteSnap, statsSnap, viewsSnap, resumeSnap, messagesSnap] =
      await Promise.all([
        getDocs(collection(db, 'posts')),
        getDocs(collection(db, 'projects')),
        getDocs(collection(db, 'media')),
        getDocs(collection(db, 'siteContent')),
        getDocs(collection(db, 'stats')),
        getDocs(collection(db, 'views')),
        getDoc(doc(db, 'resume', 'main')),
        getDocs(collection(db, 'messages')),
      ]);

    const calcDocsBytes = (docs: Array<{ data: () => Record<string, unknown> }>): number => {
      return docs.reduce((acc, d) => {
        try {
          return acc + new Blob([JSON.stringify(d.data())]).size;
        } catch {
          return acc + 800;
        }
      }, 0);
    };

    const postsBytes = calcDocsBytes(postsSnap.docs);
    const projsBytes = calcDocsBytes(projsSnap.docs);
    const mediaBytes = mediaSnap.docs.reduce((acc, d) => {
      const s = d.data().sizeBytes;
      return acc + (typeof s === 'number' ? s : 100000);
    }, 0);
    const resumeBytes = resumeSnap.exists()
      ? new Blob([JSON.stringify(resumeSnap.data())]).size
      : 0;
    const siteBytes = calcDocsBytes(siteSnap.docs);
    const statsBytes = calcDocsBytes(statsSnap.docs);
    const viewsBytes = calcDocsBytes(viewsSnap.docs);
    const messagesBytes = calcDocsBytes(messagesSnap.docs);

    const breakdown: CollectionStorageBreakdown[] = [
      { collection: 'media', count: mediaSnap.docs.length, bytes: mediaBytes },
      { collection: 'resume', count: resumeSnap.exists() ? 1 : 0, bytes: resumeBytes },
      { collection: 'posts', count: postsSnap.docs.length, bytes: postsBytes },
      { collection: 'projects', count: projsSnap.docs.length, bytes: projsBytes },
      { collection: 'messages', count: messagesSnap.docs.length, bytes: messagesBytes },
      { collection: 'siteContent', count: siteSnap.docs.length, bytes: siteBytes },
      { collection: 'stats', count: statsSnap.docs.length, bytes: statsBytes },
      { collection: 'views', count: viewsSnap.docs.length, bytes: viewsBytes },
    ];
    const totalBytes = breakdown.reduce((acc, b) => acc + b.bytes, 0);

    const totalDocsRead =
      postsSnap.docs.length +
      projsSnap.docs.length +
      mediaSnap.docs.length +
      siteSnap.docs.length +
      statsSnap.docs.length +
      viewsSnap.docs.length +
      (resumeSnap.exists() ? 1 : 0) +
      messagesSnap.docs.length;
    trackFirestoreRead(Math.max(1, totalDocsRead), Math.max(800, totalBytes));

    const viewsMap = new Map<string, number>();
    for (const d of viewsSnap.docs) {
      const data = d.data();
      viewsMap.set(d.id, typeof data.count === 'number' ? data.count : 0);
    }

    const items: ContentPerformanceItem[] = [];
    for (const d of postsSnap.docs) {
      const data = d.data();
      const slug = typeof data.slug === 'string' ? data.slug : d.id;
      const views = viewsMap.get(`post_${slug}`) || viewsMap.get(`post_${d.id}`) || 0;
      items.push({
        id: d.id,
        type: 'post',
        title: typeof data.title === 'string' ? data.title : 'Untitled post',
        slug,
        views,
        likes: 0,
        comments: 0,
      });
    }
    for (const d of projsSnap.docs) {
      const data = d.data();
      const slug = typeof data.slug === 'string' ? data.slug : d.id;
      const views = viewsMap.get(`project_${slug}`) || viewsMap.get(`project_${d.id}`) || 0;
      items.push({
        id: d.id,
        type: 'project',
        title: typeof data.title === 'string' ? data.title : 'Untitled project',
        slug,
        views,
        likes: 0,
        comments: 0,
      });
    }

    items.sort((a, b) => b.views - a.views);
    const top10 = items.slice(0, 10);

    if (includeEngagementCounts) {
      await Promise.all(
        top10.map(async (item) => {
          try {
            const lq = query(
              collection(db, 'likes'),
              where('itemType', '==', item.type),
              where('itemId', '==', item.id),
            );
            const lsnap = await getCountFromServer(lq);
            item.likes = lsnap.data().count;
          } catch {
            item.likes = 0;
          }

          try {
            const cq = query(
              collection(db, 'comments'),
              where('itemType', '==', item.type),
              where('itemId', '==', item.id),
            );
            const csnap = await getCountFromServer(cq);
            item.comments = csnap.data().count;
          } catch {
            item.comments = 0;
          }
        }),
      );
    }

    return {
      performance: top10,
      storage: { totalBytes, breakdown },
      messagesCount: messagesSnap.docs.length,
    };
  } catch (err) {
    console.debug('Insights bundle notice:', err);
    return {
      performance: [],
      storage: { totalBytes: 0, breakdown: [] },
      messagesCount: 0,
    };
  }
}

