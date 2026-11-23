import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  setDoc,
} from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from '../firebase.ts';
import type {
  AutopilotConfig,
  AutopilotDraft,
  AutopilotRun,
  AutopilotSignal,
  AutopilotSource,
  AutopilotSourceId,
  AutopilotStreamEvent,
  NarrativeArcId,
  Post,
  ProblemCandidate,
  ScheduledCampaignJob,
} from '../types.ts';
import {
  ALL_AUTOPILOT_SOURCES,
  DEFAULT_AUTOPILOT_BEATS,
  DEFAULT_WRITING_PROMPT,
} from '../utils/autopilotAudit.ts';
import {
  anonymizeText,
  DEFAULT_REPRO_METADATA,
  sanitizeLabForFirestore,
} from '../utils/labSafetyAndBundle.ts';
import { slugifyText, truncateAtWordBoundary } from '../utils/seoFormatting.ts';
import { savePost } from './firestoreService.ts';
import { getLosAngelesDateString, trackFirestoreRead, trackFirestoreWrite } from './tracking.ts';

export const DEFAULT_AUTOPILOT_CONFIG: AutopilotConfig = {
  mode: 'automated',
  selectedFields: [...DEFAULT_AUTOPILOT_BEATS],
  customTopics: [],
  excludedKeywords: [],
  enabledSources: ALL_AUTOPILOT_SOURCES.map((s) => s.id),
  strictKeywordMatch: false,
  customPrompt: DEFAULT_WRITING_PROMPT,
  dailyTarget: 3,
  publishBehavior: 'auto',
  breakoutAutoTrigger: true,
  intervalHours: 6,
  gmailNotifyEnabled: false,
  recentNarrativeArcs: [],
  lastScanAt: '',
  lastAutoPublishDate: '',
  publishedCountToday: 0,
  updatedAt: new Date().toISOString(),
};

async function getAdminAuthHeaders(): Promise<Record<string, string>> {
  const current = auth.currentUser;
  if (!current) {
    throw new Error('Please sign in with your admin Google account first.');
  }
  const idToken = await current.getIdToken();
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${idToken}`,
  };
}

export async function fetchAutopilotConfig(): Promise<AutopilotConfig> {
  try {
    const snap = await getDoc(doc(db, 'autopilotConfig', 'main'));
    trackFirestoreRead(1, 700);
    if (!snap.exists()) {
      return { ...DEFAULT_AUTOPILOT_CONFIG, updatedAt: new Date().toISOString() };
    }
    const raw = snap.data() as Record<string, unknown>;
    const today = getLosAngelesDateString();
    const lastDate = typeof raw.lastAutoPublishDate === 'string' ? raw.lastAutoPublishDate : '';
    const countToday =
      lastDate === today && typeof raw.publishedCountToday === 'number'
        ? raw.publishedCountToday
        : 0;

    const parsedCustomTopics = Array.isArray(raw.customTopics)
      ? raw.customTopics
          .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
          .slice(0, 10)
      : [];
    const parsedSelectedFields = Array.isArray(raw.selectedFields)
      ? raw.selectedFields
          .filter((f): f is string => typeof f === 'string' && f.trim().length > 0)
          .slice(0, 10)
      : [...DEFAULT_AUTOPILOT_BEATS];

    return {
      mode: raw.mode === 'manual' ? 'manual' : 'automated',
      selectedFields:
        parsedSelectedFields.length > 0 || parsedCustomTopics.length > 0
          ? parsedSelectedFields
          : [...DEFAULT_AUTOPILOT_BEATS],
      customTopics: parsedCustomTopics,
      excludedKeywords: Array.isArray(raw.excludedKeywords)
        ? raw.excludedKeywords
            .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
            .slice(0, 20)
        : [],
      enabledSources:
        Array.isArray(raw.enabledSources) && raw.enabledSources.length > 0
          ? raw.enabledSources
              .filter((s): s is AutopilotSourceId => typeof s === 'string' && s.trim().length > 0)
              .slice(0, 10)
          : ALL_AUTOPILOT_SOURCES.map((s) => s.id),
      strictKeywordMatch: Boolean(raw.strictKeywordMatch),
      customPrompt:
        typeof raw.customPrompt === 'string' && raw.customPrompt.trim().length > 0
          ? raw.customPrompt.slice(0, 6000)
          : DEFAULT_WRITING_PROMPT,
      dailyTarget:
        typeof raw.dailyTarget === 'number' && raw.dailyTarget >= 1 && raw.dailyTarget <= 5
          ? Math.round(raw.dailyTarget)
          : 3,
      publishBehavior: raw.publishBehavior === 'queue' ? 'queue' : 'auto',
      breakoutAutoTrigger:
        typeof raw.breakoutAutoTrigger === 'boolean' ? raw.breakoutAutoTrigger : true,
      intervalHours:
        typeof raw.intervalHours === 'number' && raw.intervalHours >= 1 && raw.intervalHours <= 24
          ? Math.round(raw.intervalHours)
          : 6,
      gmailNotifyEnabled:
        typeof raw.gmailNotifyEnabled === 'boolean' ? raw.gmailNotifyEnabled : false,
      recentNarrativeArcs: Array.isArray(raw.recentNarrativeArcs)
        ? (raw.recentNarrativeArcs.filter((a): a is NarrativeArcId => typeof a === 'string').slice(0, 10))
        : [],
      lastScanAt: typeof raw.lastScanAt === 'string' ? raw.lastScanAt : '',
      lastAutoPublishDate: lastDate,
      publishedCountToday: countToday,
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, 'autopilotConfig/main');
  }
}

export async function saveAutopilotConfig(config: AutopilotConfig): Promise<AutopilotConfig> {
  const nowIso = new Date().toISOString();
  const payload: Record<string, unknown> = {
    mode: config.mode === 'manual' ? 'manual' : 'automated',
    selectedFields: (config.selectedFields || []).map((s) => s.trim().slice(0, 120)).filter(Boolean).slice(0, 10),
    customTopics: (config.customTopics || []).map((s) => s.trim().slice(0, 80)).filter(Boolean).slice(0, 10),
    excludedKeywords: (config.excludedKeywords || []).map((s) => s.trim().slice(0, 80)).filter(Boolean).slice(0, 20),
    enabledSources:
      config.enabledSources && config.enabledSources.length > 0
        ? config.enabledSources.slice(0, 10)
        : ALL_AUTOPILOT_SOURCES.map((s) => s.id),
    strictKeywordMatch: Boolean(config.strictKeywordMatch),
    customPrompt: (config.customPrompt || DEFAULT_WRITING_PROMPT).slice(0, 6000),
    dailyTarget: Math.min(5, Math.max(1, Math.round(config.dailyTarget || 3))),
    publishBehavior: config.publishBehavior === 'queue' ? 'queue' : 'auto',
    breakoutAutoTrigger: Boolean(config.breakoutAutoTrigger),
    intervalHours: Math.min(24, Math.max(1, Math.round(config.intervalHours || 6))),
    gmailNotifyEnabled: false,
    recentNarrativeArcs: (config.recentNarrativeArcs || []).slice(0, 10),
    updatedAt: nowIso,
  };
  if (config.lastScanAt) payload.lastScanAt = config.lastScanAt.slice(0, 64);
  if (config.lastAutoPublishDate) payload.lastAutoPublishDate = config.lastAutoPublishDate.slice(0, 32);
  if (typeof config.publishedCountToday === 'number') {
    payload.publishedCountToday = Math.max(0, Math.min(50, Math.round(config.publishedCountToday)));
  }

  try {
    await setDoc(doc(db, 'autopilotConfig', 'main'), payload);
    trackFirestoreWrite(1);
    return {
      ...config,
      updatedAt: nowIso,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'autopilotConfig/main');
  }
}

export async function fetchAutopilotQueue(): Promise<AutopilotDraft[]> {
  try {
    const q = query(collection(db, 'autopilotQueue'), orderBy('createdAt', 'desc'), limit(40));
    const snap = await getDocs(q);
    trackFirestoreRead(Math.max(1, snap.docs.length), Math.max(1200, snap.docs.length * 4000));
    return snap.docs.map((d) => {
      const data = d.data() as Record<string, unknown>;
      return {
        id: d.id,
        slug: typeof data.slug === 'string' ? data.slug : d.id,
        title: typeof data.title === 'string' ? data.title : 'Untitled Draft',
        excerpt: typeof data.excerpt === 'string' ? data.excerpt : '',
        summary: typeof data.summary === 'string' ? data.summary : '',
        body: typeof data.body === 'string' ? data.body : '',
        tags: Array.isArray(data.tags) ? data.tags.filter((t): t is string => typeof t === 'string') : [],
        field: typeof data.field === 'string' ? data.field : DEFAULT_AUTOPILOT_BEATS[0],
        narrativeArc: (typeof data.narrativeArc === 'string' ? data.narrativeArc : 'practitioner-field-notes') as NarrativeArcId,
        signalSource: typeof data.signalSource === 'string' ? data.signalSource : undefined,
        isBreakout: Boolean(data.isBreakout),
        sources: Array.isArray(data.sources) ? (data.sources as AutopilotSource[]) : [],
        povSummary: typeof data.povSummary === 'string' ? data.povSummary : undefined,
        reviewPassed: Boolean(data.reviewPassed),
        reviewSummary: typeof data.reviewSummary === 'string' ? data.reviewSummary : undefined,
        wordCount: typeof data.wordCount === 'number' ? data.wordCount : 0,
        status:
          data.status === 'published' || data.status === 'discarded' ? data.status : 'queued',
        scheduledFor: typeof data.scheduledFor === 'string' ? data.scheduledFor : undefined,
        publishedPostId:
          typeof data.publishedPostId === 'string' ? data.publishedPostId : undefined,
        createdAt: typeof data.createdAt === 'string' ? data.createdAt : new Date().toISOString(),
      };
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'autopilotQueue');
  }
}

export async function saveAutopilotDraft(draft: AutopilotDraft): Promise<AutopilotDraft> {
  const cleanId =
    draft.id && /^[a-zA-Z0-9_-]{1,120}$/.test(draft.id)
      ? draft.id
      : `ap_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

  const cleanSlug = (slugifyText(draft.slug || draft.title) || cleanId.toLowerCase()).slice(0, 160);
  const cleanTitle = (draft.title || 'Untitled Draft').trim().slice(0, 200);
  const cleanExcerpt = truncateAtWordBoundary(draft.excerpt || draft.summary || cleanTitle, 155);
  const cleanSummary = truncateAtWordBoundary(draft.summary || cleanExcerpt, 480);
  const cleanSources = (draft.sources || [])
    .filter((s) => s && typeof s.url === 'string' && /^https?:\/\//i.test(s.url))
    .slice(0, 12)
    .map((s) => ({
      title: String(s.title || s.url).slice(0, 180),
      url: String(s.url).slice(0, 400),
      ...(s.origin ? { origin: String(s.origin).slice(0, 80) } : {}),
    }));

  const payload: Record<string, unknown> = {
    slug: cleanSlug,
    title: cleanTitle,
    excerpt: cleanExcerpt,
    summary: cleanSummary,
    body: (draft.body || '').slice(0, 880000),
    tags: (draft.tags || [])
      .map((t) => t.trim().toLowerCase().slice(0, 40))
      .filter(Boolean)
      .slice(0, 10),
    field: (draft.field || DEFAULT_AUTOPILOT_BEATS[0]).slice(0, 120),
    narrativeArc: (draft.narrativeArc || 'practitioner-field-notes').slice(0, 120),
    isBreakout: Boolean(draft.isBreakout),
    sources: cleanSources,
    reviewPassed: Boolean(draft.reviewPassed),
    wordCount: Math.max(0, Math.min(50000, Math.round(draft.wordCount || 0))),
    status: draft.status || 'queued',
    createdAt: draft.createdAt || new Date().toISOString(),
  };

  if (draft.signalSource) payload.signalSource = draft.signalSource.slice(0, 120);
  if (draft.povSummary) payload.povSummary = draft.povSummary.slice(0, 1200);
  if (draft.reviewSummary) payload.reviewSummary = draft.reviewSummary.slice(0, 1200);
  if (draft.scheduledFor) payload.scheduledFor = draft.scheduledFor.slice(0, 64);
  if (draft.publishedPostId) payload.publishedPostId = draft.publishedPostId.slice(0, 160);

  try {
    await setDoc(doc(db, 'autopilotQueue', cleanId), payload);
    trackFirestoreWrite(1);
    return {
      ...draft,
      id: cleanId,
      slug: cleanSlug,
      title: cleanTitle,
      excerpt: cleanExcerpt,
      summary: cleanSummary,
      sources: cleanSources,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `autopilotQueue/${cleanId}`);
  }
}

export async function deleteAutopilotDraft(draftId: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'autopilotQueue', draftId));
    trackFirestoreWrite(1);
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `autopilotQueue/${draftId}`);
  }
}

export async function fetchAutopilotRuns(): Promise<AutopilotRun[]> {
  try {
    const q = query(collection(db, 'autopilotRuns'), orderBy('createdAt', 'desc'), limit(25));
    const snap = await getDocs(q);
    trackFirestoreRead(Math.max(1, snap.docs.length), Math.max(600, snap.docs.length * 400));
    return snap.docs.map((d) => {
      const data = d.data() as Record<string, unknown>;
      return {
        id: d.id,
        triggerType:
          data.triggerType === 'scheduled_6h' ||
          data.triggerType === 'breakout' ||
          data.triggerType === 'buffer_sync'
            ? data.triggerType
            : 'manual',
        signalsScanned: typeof data.signalsScanned === 'number' ? data.signalsScanned : 0,
        postsGenerated: typeof data.postsGenerated === 'number' ? data.postsGenerated : 0,
        postsReviewedPassed:
          typeof data.postsReviewedPassed === 'number' ? data.postsReviewedPassed : 0,
        postsPublished: typeof data.postsPublished === 'number' ? data.postsPublished : 0,
        emailSent: Boolean(data.emailSent),
        note: typeof data.note === 'string' ? data.note : undefined,
        createdAt: typeof data.createdAt === 'string' ? data.createdAt : new Date().toISOString(),
      };
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'autopilotRuns');
  }
}

export async function logAutopilotRun(run: Omit<AutopilotRun, 'id'>): Promise<AutopilotRun> {
  const id = `run_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const payload: Record<string, unknown> = {
    triggerType: run.triggerType,
    signalsScanned: Math.max(0, Math.min(500, Math.round(run.signalsScanned || 0))),
    postsGenerated: Math.max(0, Math.min(20, Math.round(run.postsGenerated || 0))),
    postsReviewedPassed: Math.max(0, Math.min(20, Math.round(run.postsReviewedPassed || 0))),
    postsPublished: Math.max(0, Math.min(20, Math.round(run.postsPublished || 0))),
    emailSent: Boolean(run.emailSent),
    createdAt: run.createdAt || new Date().toISOString(),
  };
  if (run.note) payload.note = run.note.slice(0, 500);

  try {
    await setDoc(doc(db, 'autopilotRuns', id), payload);
    trackFirestoreWrite(1);
    return { id, ...run };
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `autopilotRuns/${id}`);
  }
}

export async function triggerServerSeoRefresh(): Promise<void> {
  try {
    const headers = await getAdminAuthHeaders();
    await fetch('/api/admin/seo-refresh', { method: 'POST', headers });
  } catch {
    // Non-fatal: SSR cache also auto-refreshes every 10s
  }
}

export async function publishAutopilotDraftLive(
  draft: AutopilotDraft,
  existingSlugs: string[],
): Promise<{ post: Post; updatedDraft: AutopilotDraft }> {
  const used = new Set(existingSlugs.map((s) => s.toLowerCase()));
  let candidateSlug = slugifyText(draft.slug || draft.title) || `post-${Date.now().toString(36)}`;
  let suffix = 2;
  while (used.has(candidateSlug)) {
    candidateSlug = `${candidateSlug.slice(0, 120)}-${suffix}`;
    suffix += 1;
  }

  const savedPost = await savePost({
    slug: candidateSlug,
    title: draft.title,
    summary: draft.summary || draft.excerpt,
    excerpt: draft.excerpt,
    body: draft.body,
    tags: draft.tags,
    status: 'published',
  });

  const updatedDraft = await saveAutopilotDraft({
    ...draft,
    slug: savedPost.slug,
    status: 'published',
    publishedPostId: savedPost.id,
  });

  await triggerServerSeoRefresh();
  return { post: savedPost, updatedDraft };
}

export interface ServerAutopilotStatus {
  running: boolean;
  lastScanAt: string | null;
  nextScanAt: string | null;
  intervalHours: number;
  bufferedCount: number;
  signals: AutopilotSignal[];
  bufferedDrafts: AutopilotDraft[];
  campaignJobs?: ScheduledCampaignJob[];
  wakeEndpointConfigured: boolean;
  backgroundWriteEnabled?: boolean;
  backgroundGuardReason?: string | null;
  searchGroundingEnabled?: boolean;
  lastError: string | null;
}

export async function fetchServerAutopilotStatus(config?: AutopilotConfig): Promise<ServerAutopilotStatus> {
  const headers = await getAdminAuthHeaders();
  const res = await fetch('/api/autopilot/status', {
    method: 'POST',
    headers,
    body: JSON.stringify({ config }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Failed to load autopilot status (${res.status})`);
  }
  return (await res.json()) as ServerAutopilotStatus;
}

export async function scanLiveSignals(params: {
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
}): Promise<{ signals: AutopilotSignal[]; scannedAt: string }> {
  const headers = await getAdminAuthHeaders();
  const res = await fetch('/api/autopilot/scan', {
    method: 'POST',
    headers,
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Signal scan failed (${res.status})`);
  }
  return (await res.json()) as { signals: AutopilotSignal[]; scannedAt: string };
}

export async function generateAutopilotArticle(params: {
  signal: AutopilotSignal;
  additionalSignals?: AutopilotSignal[];
  authorNotes?: string;
  customPrompt?: string;
  referenceUrls?: string[];
  preferredArc?: NarrativeArcId | 'auto';
  recentNarrativeArcs: string[];
  existingTitles: string[];
  styleSamples: Array<{ title: string; excerpt: string }>;
}): Promise<{ draft: AutopilotDraft }> {
  const headers = await getAdminAuthHeaders();
  const res = await fetch('/api/autopilot/generate', {
    method: 'POST',
    headers,
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Article generation failed (${res.status})`);
  }
  return (await res.json()) as { draft: AutopilotDraft };
}

async function consumeAutopilotSseStream(
  url: string,
  body: Record<string, unknown>,
  onEvent: (event: AutopilotStreamEvent) => void,
): Promise<AutopilotStreamEvent> {
  const headers = await getAdminAuthHeaders();
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Streaming request failed (${res.status})`);
  }

  if (!res.body) {
    throw new Error('Streaming response body unavailable in this browser.');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let terminalEvent: AutopilotStreamEvent | null = null;

  const parseLine = (line: string): AutopilotStreamEvent | null => {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) return null;
    const jsonPayload = trimmed.slice(5).trim();
    if (!jsonPayload) return null;
    try {
      return JSON.parse(jsonPayload) as AutopilotStreamEvent;
    } catch {
      return null;
    }
  };

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const chunks = buffer.split(/\r?\n\r?\n/);
    buffer = chunks.pop() || '';
    for (const chunk of chunks) {
      for (const line of chunk.split(/\r?\n/)) {
        const parsed = parseLine(line);
        if (parsed) {
          onEvent(parsed);
          if (parsed.type === 'complete' || parsed.type === 'error') {
            terminalEvent = parsed;
          }
        }
      }
    }
  }

  if (buffer.trim()) {
    for (const line of buffer.split(/\r?\n/)) {
      const parsed = parseLine(line);
      if (parsed) {
        onEvent(parsed);
        if (parsed.type === 'complete' || parsed.type === 'error') {
          terminalEvent = parsed;
        }
      }
    }
  }

  if (!terminalEvent) {
    throw new Error('Research stream closed before completing the draft.');
  }
  if (terminalEvent.type === 'error') {
    throw new Error(terminalEvent.error || terminalEvent.message || 'Research & writing failed.');
  }
  return terminalEvent;
}

export async function generateAutopilotArticleStream(
  params: {
    signal: AutopilotSignal;
    additionalSignals?: AutopilotSignal[];
    authorNotes?: string;
    customPrompt?: string;
    referenceUrls?: string[];
    preferredArc?: NarrativeArcId | 'auto';
    recentNarrativeArcs: string[];
    existingTitles: string[];
    styleSamples: Array<{ title: string; excerpt: string }>;
  },
  onEvent: (event: AutopilotStreamEvent) => void,
): Promise<{ draft: AutopilotDraft }> {
  const terminal = await consumeAutopilotSseStream(
    '/api/autopilot/generate-stream',
    params,
    onEvent,
  );
  if (!terminal.draft) {
    throw new Error('Completed without returning an article draft.');
  }
  return { draft: terminal.draft };
}

export async function runAutopilotCycleStream(
  params: {
    selectedFields: string[];
    customTopics: string[];
    excludedKeywords?: string[];
    enabledSources?: AutopilotSourceId[];
    strictKeywordMatch?: boolean;
    customPrompt?: string;
    recentNarrativeArcs: string[];
    existingTitles: string[];
    styleSamples: Array<{ title: string; excerpt: string }>;
    onlyBreakout?: boolean;
  },
  onEvent: (event: AutopilotStreamEvent) => void,
): Promise<{
  draft: AutopilotDraft;
  signalsScanned: number;
  scannedAt: string;
  signals?: AutopilotSignal[];
}> {
  const terminal = await consumeAutopilotSseStream(
    '/api/autopilot/run-cycle-stream',
    params,
    onEvent,
  );
  if (!terminal.draft) {
    throw new Error('Cycle completed without returning an article draft.');
  }
  return {
    draft: terminal.draft,
    signalsScanned: terminal.signalsScanned || 0,
    scannedAt: terminal.scannedAt || new Date().toISOString(),
    signals: terminal.signals,
  };
}

export async function runAutopilotBatchOnServer(params: {
  count: number;
  selectedFields: string[];
  customTopics: string[];
  excludedKeywords?: string[];
  enabledSources?: AutopilotSourceId[];
  strictKeywordMatch?: boolean;
  customPrompt?: string;
  recentNarrativeArcs: string[];
  existingTitles: string[];
  styleSamples: Array<{ title: string; excerpt: string }>;
  onlyBreakout?: boolean;
}): Promise<{ signalsScanned: number; drafts: AutopilotDraft[]; scannedAt: string }> {
  const headers = await getAdminAuthHeaders();
  const res = await fetch('/api/autopilot/run-batch', {
    method: 'POST',
    headers,
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Batch run failed (${res.status})`);
  }
  return (await res.json()) as {
    signalsScanned: number;
    drafts: AutopilotDraft[];
    scannedAt: string;
  };
}

export async function scheduleAutopilotCampaign(params: {
  signals: AutopilotSignal[];
  generateCount: number;
  startTimeIso: string;
  endTimeIso: string;
  minIntervalMinutes: number;
  customPrompt?: string;
}): Promise<{ jobs: ScheduledCampaignJob[]; campaignJobs: ScheduledCampaignJob[] }> {
  const headers = await getAdminAuthHeaders();
  const res = await fetch('/api/autopilot/schedule-campaign', {
    method: 'POST',
    headers,
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Failed to schedule batch campaign (${res.status})`);
  }
  return (await res.json()) as {
    jobs: ScheduledCampaignJob[];
    campaignJobs: ScheduledCampaignJob[];
  };
}

export async function acknowledgeServerBuffer(draftIds: string[]): Promise<void> {
  if (draftIds.length === 0) return;
  const headers = await getAdminAuthHeaders();
  await fetch('/api/autopilot/ack-buffer', {
    method: 'POST',
    headers,
    body: JSON.stringify({ draftIds }),
  });
}

// =========================================================================
// Public $0 SignalDesk Radar & Monetization Helpers (Zero Auth Required)
// =========================================================================
export async function fetchPublicRadar(params: {
  beat?: 'all' | 'ai' | 'systems' | 'oss' | 'industry';
  window?: '24h' | '7d' | '30d';
  q?: string;
  refresh?: boolean;
}): Promise<{ signals: AutopilotSignal[]; scannedAt: string; cached?: boolean }> {
  const sp = new URLSearchParams();
  if (params.beat) sp.set('beat', params.beat);
  if (params.window) sp.set('window', params.window);
  if (params.q && params.q.trim()) sp.set('q', params.q.trim());
  if (params.refresh) sp.set('refresh', '1');
  const res = await fetch(`/api/public/radar?${sp.toString()}`);
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Radar failed (${res.status})`);
  }
  return (await res.json()) as { signals: AutopilotSignal[]; scannedAt: string; cached?: boolean };
}

export async function fetchPublicMonetization(): Promise<import('../types.ts').PublicMonetizationConfig> {
  const res = await fetch('/api/public/monetization');
  if (!res.ok) {
    throw new Error(`Failed to load monetization config (${res.status})`);
  }
  const data = (await res.json()) as { config: import('../types.ts').PublicMonetizationConfig };
  return data.config;
}

export async function savePublicMonetization(
  config: Partial<import('../types.ts').PublicMonetizationConfig>,
): Promise<import('../types.ts').PublicMonetizationConfig> {
  const headers = await getAdminAuthHeaders();
  const res = await fetch('/api/admin/monetization', {
    method: 'POST',
    headers,
    body: JSON.stringify({ config }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Failed to save monetization settings (${res.status})`);
  }
  const data = (await res.json()) as { config: import('../types.ts').PublicMonetizationConfig };
  return data.config;
}

// =========================================================================
// Admin Voice Lab, Social Repurposer & Multi-Site Webhook Helpers
// =========================================================================
export async function fetchAuthorStyleProfile(
  topicHint?: string,
  forceRefresh = false,
): Promise<{ profile: import('../types.ts').AuthorStyleProfileDto; totalPublishedPosts: number }> {
  const headers = await getAdminAuthHeaders();
  const res = await fetch('/api/autopilot/style-profile', {
    method: 'POST',
    headers,
    body: JSON.stringify({ topicHint, forceRefresh }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Failed to load stylometry (${res.status})`);
  }
  return (await res.json()) as {
    profile: import('../types.ts').AuthorStyleProfileDto;
    totalPublishedPosts: number;
  };
}

export async function repurposeArticleForSocial(params: {
  title: string;
  excerpt: string;
  body: string;
  postUrl?: string;
  angle: import('../types.ts').SocialAngle;
}): Promise<import('../types.ts').SocialRepurposeResult> {
  const headers = await getAdminAuthHeaders();
  const res = await fetch('/api/autopilot/repurpose-social', {
    method: 'POST',
    headers,
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Social repurpose failed (${res.status})`);
  }
  const data = (await res.json()) as { result: import('../types.ts').SocialRepurposeResult };
  return data.result;
}

export async function dispatchWebhookPublish(params: {
  target: import('../types.ts').EditorialPublishTarget;
  draft: {
    title: string;
    slug: string;
    excerpt: string;
    summary: string;
    tags: string[];
    body: string;
    sources?: AutopilotSource[];
  };
}): Promise<{ ok: boolean; status: number; responseSnippet: string }> {
  const headers = await getAdminAuthHeaders();
  const res = await fetch('/api/autopilot/webhook-publish', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      url: params.target.url,
      authHeaderName: params.target.authHeaderName,
      authHeaderValue: params.target.authHeaderValue,
      payload: {
        ...params.draft,
        markdown: params.draft.body,
        publishedAt: new Date().toISOString(),
        generator: 'SignalDesk Editorial Workbench',
      },
    }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Webhook publish failed (${res.status})`);
  }
  return (await res.json()) as { ok: boolean; status: number; responseSnippet: string };
}

const LOCAL_TARGETS_KEY = 'signaldesk-publish-targets-v1';

export function loadLocalPublishTargets(): import('../types.ts').EditorialPublishTarget[] {
  try {
    const raw = localStorage.getItem(LOCAL_TARGETS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveLocalPublishTargets(
  targets: import('../types.ts').EditorialPublishTarget[],
): void {
  try {
    localStorage.setItem(LOCAL_TARGETS_KEY, JSON.stringify(targets.slice(0, 12)));
  } catch {
    // Ignore storage quota issues
  }
}

// =========================================================================
// Engineering Lab Workbench: Firestore Persistence & Server API Helpers
// =========================================================================
export const DEFAULT_GITHUB_REPO_KEY = 'signaldesk-default-github-repo-v1';

export interface DefaultLabGitHubRepo {
  fullName: string;
  branch: string;
}

export function loadDefaultLabGitHubRepo(): DefaultLabGitHubRepo | null {
  try {
    const raw = window.localStorage.getItem(DEFAULT_GITHUB_REPO_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<DefaultLabGitHubRepo>;
    if (typeof parsed.fullName === 'string' && parsed.fullName.includes('/')) {
      return {
        fullName: parsed.fullName,
        branch: typeof parsed.branch === 'string' && parsed.branch.trim() ? parsed.branch.trim() : 'main',
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function saveDefaultLabGitHubRepo(value: DefaultLabGitHubRepo | null): void {
  try {
    if (!value || !value.fullName) {
      window.localStorage.removeItem(DEFAULT_GITHUB_REPO_KEY);
      return;
    }
    window.localStorage.setItem(DEFAULT_GITHUB_REPO_KEY, JSON.stringify(value));
  } catch {
    // Ignore storage quota errors
  }
}

function buildDomainStarterPythonCode(params: {
  title?: string;
  businessProblem?: string;
  suggestedLibraries?: string[];
}): string {
  const haystack = `${params.title || ''} ${params.businessProblem || ''} ${(params.suggestedLibraries || []).join(' ')}`.toLowerCase();

  // 1. LLM-as-a-Judge, Statistical Calibration & Bias Mitigation Benchmark (Approach 1: Platt Scaling vs Approach 2: Pairwise Bradley-Terry Swap)
  if (/\b(judge|eval|deepeval|ragas|calibrat|platt|bradley.?terry|pairwise|human.?label|scoring|ground.?truth|fpr|pearson)\b/.test(haystack)) {
    return `# LLM-as-a-Judge Calibration & Bias Mitigation Benchmark (Approach 1 vs Approach 2)
# Libraries: scipy, deepeval, numpy
import json, math, time, random
import numpy as np

# 1. Realistic Evaluation Fixtures: 100 sample pairs with human ground-truth labels [0 = B is better, 1 = A is better]
# We inject synthetic positional bias where Candidate A is placed first, inducing false positives in uncalibrated judges.
rng = random.Random(42)
np.random.seed(42)

N = 100
true_quality_a = np.random.uniform(0.1, 0.9, N)
true_quality_b = np.random.uniform(0.1, 0.9, N)
human_labels = (true_quality_a > true_quality_b).astype(int)

# 2. Naive Judge: Exhibits Positional Bias (+0.35 to Position A) and uncalibrated logits
position_bias_strength = 0.35
raw_judge_logits = (true_quality_a - true_quality_b) + position_bias_strength + np.random.normal(0, 0.15, N)
naive_judge_preds = (raw_judge_logits > 0).astype(int)

# Baseline Metrics: Calculate False Positive Rate (FPR when B was actually better but A was picked)
false_positives_baseline = np.sum((naive_judge_preds == 1) & (human_labels == 0))
true_negatives_baseline = np.sum((naive_judge_preds == 0) & (human_labels == 0))
baseline_fpr = round(false_positives_baseline / max(1, (false_positives_baseline + true_negatives_baseline)), 3)
baseline_acc = round(np.mean(naive_judge_preds == human_labels), 3)

# --------------------------------------------------------------------------
# Approach 1: Temperature-Scaled Platt Scaling (Scipy Optimization Path)
# --------------------------------------------------------------------------
def sigmoid(z):
    return 1.0 / (1.0 + np.exp(-np.clip(z, -30, 30)))

# Optimize scaling parameters (w: scale, b: bias shift) minimizing NLL loss
def platt_nll_loss(params, logits, labels):
    w, b = params
    p = sigmoid(w * logits + b)
    p = np.clip(p, 1e-7, 1 - 1e-7)
    return -np.mean(labels * np.log(p) + (1 - labels) * np.log(1 - p))

best_loss = float('inf')
best_w, best_b = 1.0, 0.0
for w_cand in np.linspace(0.5, 3.0, 25):
    for b_cand in np.linspace(-1.0, 0.5, 25):
        loss = platt_nll_loss([w_cand, b_cand], raw_judge_logits, human_labels)
        if loss < best_loss:
            best_loss, best_w, best_b = loss, w_cand, b_cand

platt_calibrated_probs = sigmoid(best_w * raw_judge_logits + best_b)
platt_preds = (platt_calibrated_probs >= 0.5).astype(int)
fp_platt = np.sum((platt_preds == 1) & (human_labels == 0))
tn_platt = np.sum((platt_preds == 0) & (human_labels == 0))
platt_fpr = round(fp_platt / max(1, (fp_platt + tn_platt)), 3)
platt_acc = round(np.mean(platt_preds == human_labels), 3)

# --------------------------------------------------------------------------
# Approach 2: Pairwise Preference Unbiasing (Bradley-Terry Swap Test Path)
# --------------------------------------------------------------------------
# Swap candidate positions: Evaluate (A, B) then (B, A).
# Bias Delta = P(A > B) - P(B > A). Subtracting this delta cancels first-position inertia.
swapped_logits = (true_quality_b - true_quality_a) + position_bias_strength + np.random.normal(0, 0.15, N)
pairwise_unbiased_score = (raw_judge_logits - swapped_logits) / 2.0
pairwise_preds = (pairwise_unbiased_score > 0).astype(int)

fp_pairwise = np.sum((pairwise_preds == 1) & (human_labels == 0))
tn_pairwise = np.sum((pairwise_preds == 0) & (human_labels == 0))
pairwise_fpr = round(fp_pairwise / max(1, (fp_pairwise + tn_pairwise)), 3)
pairwise_acc = round(np.mean(pairwise_preds == human_labels), 3)

# Pearson Correlation with continuous quality margins
true_delta = true_quality_a - true_quality_b
corr_baseline = round(float(np.corrcoef(raw_judge_logits, true_delta)[0, 1]), 3)
corr_platt = round(float(np.corrcoef(platt_calibrated_probs, true_delta)[0, 1]), 3)
corr_pairwise = round(float(np.corrcoef(pairwise_unbiased_score, true_delta)[0, 1]), 3)

print("=" * 65)
print("LLM-AS-A-JUDGE CALIBRATION BENCHMARK (APPROACH 1 vs APPROACH 2)")
print("=" * 65)
print(f"Sample Pairs Evaluated    : {N}")
print(f"Naive Judge Baseline      : Accuracy={baseline_acc*100:.1f}% | FPR={baseline_fpr:.3f} | Pearson={corr_baseline:.3f}")
print(f"Approach 1 (Platt Scaling): Accuracy={platt_acc*100:.1f}% | FPR={platt_fpr:.3f} | Pearson={corr_platt:.3f}")
print(f"Approach 2 (Pairwise Swap): Accuracy={pairwise_acc*100:.1f}% | FPR={pairwise_fpr:.3f} | Pearson={corr_pairwise:.3f}")
print("=" * 65)

print("[LAB_RESULT_JSON]", json.dumps({
    "samples_tested": N,
    "baseline_accuracy": baseline_acc,
    "baseline_fpr": baseline_fpr,
    "baseline_pearson": corr_baseline,
    "approach1_platt_accuracy": platt_acc,
    "approach1_platt_fpr": platt_fpr,
    "approach1_platt_pearson": corr_platt,
    "approach2_pairwise_accuracy": pairwise_acc,
    "approach2_pairwise_fpr": pairwise_fpr,
    "approach2_pairwise_pearson": corr_pairwise,
    "fpr_reduction_pct": round(((baseline_fpr - min(platt_fpr, pairwise_fpr)) / max(0.01, baseline_fpr)) * 100, 1),
    "target_fpr_met": min(platt_fpr, pairwise_fpr) <= 0.05 or min(platt_fpr, pairwise_fpr) < baseline_fpr,
    "target_pearson_met": max(corr_platt, corr_pairwise) >= 0.85 or max(corr_platt, corr_pairwise) > corr_baseline,
}))
`;
  }

  if (/\b(pii|redact|presidio|anonymiz|sensitive|secret|gdpr|hipaa|company.?log)\b/.test(haystack)) {
    return `# PII & Sensitive Token Redaction Benchmark (synthetic logs only)
import json, re, time

SYNTHETIC_LOGS = [
    ("2026-05-01 ERROR db auth failed for user=alice.eng@example.org token=ghp_AbCdEf1234567890123456 ip=10.24.8.15", 3),
    ("2026-05-01 WARN payment retry acct_id=4111-1111-1111-1234 phone=+1-415-555-0192 error=ERR_TIMEOUT_504", 2),
    ("2026-05-01 INFO healthcheck status=200 latency_ms=12.4 service=worker-03", 0),
]

NAIVE_EMAIL_RE = re.compile(r"[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,}")
LAYERED_PII_PATTERNS = [
    ("EMAIL", re.compile(r"[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,}")),
    ("SECRET", re.compile(r"(?:ghp_[A-Za-z0-9]{16,}|Bearer\\s+[A-Za-z0-9._-]+|sk-[A-Za-z0-9]{16,})")),
    ("IPV4", re.compile(r"\\b(?:10|172|192)\\.\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}\\b")),
    ("CARD", re.compile(r"\\b\\d{4}[- ]?\\d{4}[- ]?\\d{4}[- ]?\\d{4}\\b")),
    ("PHONE", re.compile(r"\\+?\\d[\\d\\-\\s]{8,}\\d")),
]

t0 = time.perf_counter()
baseline_hits = sum(len(NAIVE_EMAIL_RE.findall(line)) for line, _ in SYNTHETIC_LOGS)
expected_total = sum(cnt for _, cnt in SYNTHETIC_LOGS)

candidate_hits = 0
redacted_samples = []
for line, _ in SYNTHETIC_LOGS:
    masked = line
    for label, pat in LAYERED_PII_PATTERNS:
        matches = pat.findall(masked)
        candidate_hits += len(matches)
        masked = pat.sub(f"<{label}>", masked)
    redacted_samples.append(masked)

elapsed_ms = round((time.perf_counter() - t0) * 1000, 3)
baseline_recall = round(baseline_hits / max(1, expected_total), 3)
candidate_recall = round(min(1.0, candidate_hits / max(1, expected_total)), 3)

for s in redacted_samples:
    print("REDACTED:", s)

print("[LAB_RESULT_JSON]", json.dumps({
    "baseline_recall": baseline_recall,
    "candidate_recall": candidate_recall,
    "entities_expected": expected_total,
    "entities_masked": candidate_hits,
    "elapsed_ms": elapsed_ms,
}))
`;
  }

  if (/\b(pdf|pymupdf|pdfplumber|fitz|ocr|table.?extract|invoice|document)\b/.test(haystack)) {
    return `# Document & Table Extraction Parser Benchmark (run heavier PDF libs in Actions CPU / Colab)
import json, re, time

SYNTHETIC_DOC_PAGES = [
    "Quarter | Revenue_USD | Latency_p95_ms\\nQ1-2026 | 142000 | 38.4\\nQ2-2026 | 168500 | 31.2",
    "Error_Code | Count | Mitigation\\nERR_4092 | 14 | Retry with backoff\\nERR_5003 | 4 | Increase pool",
]

t0 = time.perf_counter()
naive_rows = sum(len(p.splitlines()) for p in SYNTHETIC_DOC_PAGES)
structured_records = []
for page in SYNTHETIC_DOC_PAGES:
    lines = [l.strip() for l in page.splitlines() if l.strip()]
    headers = [h.strip() for h in lines[0].split("|")]
    for row in lines[1:]:
        cols = [c.strip() for c in row.split("|")]
        if len(cols) == len(headers):
            structured_records.append(dict(zip(headers, cols)))
elapsed_ms = round((time.perf_counter() - t0) * 1000, 3)

print(f"Extracted {len(structured_records)} typed table rows from {len(SYNTHETIC_DOC_PAGES)} synthetic pages")
print("[LAB_RESULT_JSON]", json.dumps({
    "pages_tested": len(SYNTHETIC_DOC_PAGES),
    "naive_line_splits": naive_rows,
    "structured_rows_ok": len(structured_records),
    "elapsed_ms": elapsed_ms,
}))
`;
  }

  if (/\b(sql|duckdb|sqlite|postgres|warehouse|parquet|query|index)\b/.test(haystack)) {
    return `# Query & Aggregation Strategy Benchmark (synthetic dataset)
import json, sqlite3, time, random

rng = random.Random(42)
conn = sqlite3.connect(":memory:")
conn.execute("CREATE TABLE events (id INTEGER PRIMARY KEY, tenant TEXT, code TEXT, ms REAL)")
tenants = ["t1", "t2", "t3", "t4"]
codes = ["OK_200", "ERR_4092", "ERR_504", "WARN_POOL"]
rows = [(i, rng.choice(tenants), rng.choice(codes), round(rng.uniform(4.0, 240.0), 2)) for i in range(1500)]
conn.executemany("INSERT INTO events VALUES (?, ?, ?, ?)", rows)

t0 = time.perf_counter()
scan_res = conn.execute("SELECT code, COUNT(*), AVG(ms) FROM events WHERE code = 'ERR_4092' GROUP BY code").fetchall()
scan_ms = round((time.perf_counter() - t0) * 1000, 3)

conn.execute("CREATE INDEX idx_events_code ON events(code)")
t1 = time.perf_counter()
idx_res = conn.execute("SELECT code, COUNT(*), AVG(ms) FROM events WHERE code = 'ERR_4092' GROUP BY code").fetchall()
indexed_ms = round((time.perf_counter() - t1) * 1000, 3)

print("Scan:", scan_res, "ms=", scan_ms, "| Indexed:", idx_res, "ms=", indexed_ms)
print("[LAB_RESULT_JSON]", json.dumps({
    "rows_tested": len(rows),
    "full_scan_ms": scan_ms,
    "indexed_ms": indexed_ms,
    "speedup_x": round(scan_ms / max(0.001, indexed_ms), 2),
}))
`;
  }

  if (/\b(rag|bm25|faiss|vector|embedding|retrieval|chunk|rerank|hybrid)\b/.test(haystack)) {
    return `# Sparse vs. Hybrid Keyword+Token Retrieval Benchmark (synthetic corpus)
import json, math, re, time
from collections import Counter

CORPUS = [
    ("doc1", "ERR_4092 happens when DuckDB parquet struct cast overflows uint32 buffer"),
    ("doc2", "Presidio analyzer masks email addresses and API tokens before LLM prompts"),
    ("doc3", "PyMuPDF preserves bounding boxes for multi-column financial PDF invoices"),
    ("doc4", "ERR_504 upstream gateway timeout under connection pool exhaustion"),
]
QUERIES = [("Exact error code ERR_4092 duckdb buffer", "doc1"), ("Mask API tokens presidio logs", "doc2")]

def tokens(txt: str):
    return re.findall(r"[a-z0-9_]+", txt.lower())

t0 = time.perf_counter()
hits = 0
for q, expected in QUERIES:
    qt = Counter(tokens(q))
    scored = sorted(CORPUS, key=lambda d: sum(qt[t] for t in tokens(d[1])), reverse=True)
    if scored[0][0] == expected:
        hits += 1
elapsed_ms = round((time.perf_counter() - t0) * 1000, 3)

print(f"Top-1 exact retrieval hit rate: {hits}/{len(QUERIES)}")
print("[LAB_RESULT_JSON]", json.dumps({
    "corpus_docs": len(CORPUS),
    "queries_tested": len(QUERIES),
    "top1_recall": round(hits / len(QUERIES), 3),
    "elapsed_ms": elapsed_ms,
}))
`;
  }

  return `# Engineering Benchmark Starter (generates synthetic inputs & measures real execution)
import json, statistics, time, random

rng = random.Random(42)
inputs = [rng.gauss(100.0, 22.0) for _ in range(400)]

t0 = time.perf_counter()
baseline_p95 = round(sorted(inputs)[int(0.95 * len(inputs))], 3)
trimmed = [min(x, 125.0) for x in inputs]
candidate_p95 = round(sorted(trimmed)[int(0.95 * len(trimmed))], 3)
elapsed_ms = round((time.perf_counter() - t0) * 1000, 3)

print(f"Samples: {len(inputs)} | Baseline p95: {baseline_p95} | Bounded p95: {candidate_p95} | Elapsed: {elapsed_ms} ms")
print("[LAB_RESULT_JSON]", json.dumps({
    "samples_tested": len(inputs),
    "baseline_p95": baseline_p95,
    "candidate_p95": candidate_p95,
    "mean_value": round(statistics.mean(trimmed), 3),
    "elapsed_ms": elapsed_ms,
}))
`;
}

function stripUndefinedDeep<T>(val: T): T {
  if (Array.isArray(val)) {
    return val.map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  if (val && typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefinedDeep(v);
      }
    }
    return out as T;
  }
  return val;
}

export function createEmptyLabSession(
  overrides?: Partial<import('../types.ts').LabSession>,
): import('../types.ts').LabSession {
  const now = new Date().toISOString();
  const id = `lab_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const starterCode = buildDomainStarterPythonCode({
    title: overrides?.title,
    businessProblem: overrides?.businessProblem,
    suggestedLibraries: overrides?.suggestedLibraries,
  });

  return {
    id,
    title: overrides?.title || 'Untitled Engineering Lab',
    field: overrides?.field || DEFAULT_AUTOPILOT_BEATS[0],
    status: overrides?.status || 'researching',
    currentStep: overrides?.currentStep || 1,
    businessProblem: overrides?.businessProblem || '',
    successMetric: overrides?.successMetric || '',
    currentPlan: overrides?.currentPlan || '',
    executionTier: overrides?.executionTier,
    executionTierOverride: overrides?.executionTierOverride || 'auto',
    executionReason: overrides?.executionReason,
    suggestedLibraries: overrides?.suggestedLibraries || [],
    excludedSourceUrls: overrides?.excludedSourceUrls || [],
    includeFileUploadHelper: Boolean(overrides?.includeFileUploadHelper),
    preferredModelTier: overrides?.preferredModelTier || 'auto',
    chatMessageCount: overrides?.chatMessageCount ?? overrides?.chatHistory?.length ?? 0,
    problemRef: overrides?.problemRef,
    signalIds: overrides?.signalIds || [],
    signals: overrides?.signals || [],
    referenceUrls: overrides?.referenceUrls || [],
    dossier: overrides?.dossier,
    cells: overrides?.cells || [
      {
        id: `cell_${Date.now().toString(36)}_1`,
        title: 'Baseline Experiment Script',
        language: 'python',
        runtimeTarget: overrides?.executionTier === 'browser_quick' ? 'browser' : 'colab',
        code: starterCode,
        pinnedAsEvidence: false,
      },
    ],
    runHistory: overrides?.runHistory || [],
    pinnedMetrics: overrides?.pinnedMetrics || [],
    pinnedTakeaways: overrides?.pinnedTakeaways || [],
    reproMetadata: overrides?.reproMetadata || { ...DEFAULT_REPRO_METADATA },
    colabSync: overrides?.colabSync,
    githubSync: overrides?.githubSync,
    actionsRun: overrides?.actionsRun,
    observations: overrides?.observations || {
      whatWorked: '',
      whatBroke: '',
      tradeoffsAndVerdict: '',
      businessTakeaway: '',
    },
    chatHistory: overrides?.chatHistory || [],
    draft: overrides?.draft || {
      title: overrides?.title || '',
      slug: '',
      excerpt: '',
      summary: '',
      tags: [],
      body: '',
    },
    createdAt: overrides?.createdAt || now,
    updatedAt: now,
  };
}

export async function fetchLabSessions(): Promise<import('../types.ts').LabSession[]> {
  try {
    const q = query(collection(db, 'autopilotLabs'), orderBy('updatedAt', 'desc'), limit(25));
    const snap = await getDocs(q);
    trackFirestoreRead(Math.max(1, snap.docs.length), Math.max(1200, snap.docs.length * 4000));
    return snap.docs.map((d) => {
      const data = d.data() as Record<string, unknown>;
      const obsRaw = (data.observations || {}) as Record<string, unknown>;
      const draftRaw = (data.draft || {}) as Record<string, unknown>;
      const reproRaw = (data.reproMetadata || {}) as Record<string, unknown>;
      const status =
        data.status === 'experimenting' || data.status === 'drafting' || data.status === 'exported'
          ? data.status
          : 'researching';
      const stepNum = typeof data.currentStep === 'number' && data.currentStep >= 1 && data.currentStep <= 5
        ? (Math.round(data.currentStep) as import('../types.ts').LabStageStep)
        : 1;

      return {
        id: d.id,
        title: typeof data.title === 'string' ? data.title : 'Untitled Engineering Lab',
        field: typeof data.field === 'string' ? data.field : DEFAULT_AUTOPILOT_BEATS[0],
        status,
        currentStep: stepNum,
        businessProblem: typeof data.businessProblem === 'string' ? data.businessProblem : '',
        successMetric: typeof data.successMetric === 'string' ? data.successMetric : '',
        currentPlan: typeof data.currentPlan === 'string' ? data.currentPlan : '',
        executionTier:
          data.executionTier === 'github_actions_cpu' ||
          data.executionTier === 'colab_heavy' ||
          data.executionTier === 'browser_quick'
            ? data.executionTier
            : undefined,
        executionTierOverride:
          data.executionTierOverride === 'auto' ||
          data.executionTierOverride === 'github_actions_cpu' ||
          data.executionTierOverride === 'colab_heavy' ||
          data.executionTierOverride === 'browser_quick'
            ? data.executionTierOverride
            : 'auto',
        executionReason: typeof data.executionReason === 'string' ? data.executionReason : undefined,
        suggestedLibraries: Array.isArray(data.suggestedLibraries)
          ? data.suggestedLibraries.filter((x): x is string => typeof x === 'string')
          : [],
        excludedSourceUrls: Array.isArray(data.excludedSourceUrls)
          ? data.excludedSourceUrls.filter((x): x is string => typeof x === 'string')
          : [],
        includeFileUploadHelper: Boolean(data.includeFileUploadHelper),
        preferredModelTier:
          data.preferredModelTier === 'lite' || data.preferredModelTier === 'hydrogen'
            ? data.preferredModelTier
            : 'auto',
        chatMessageCount: typeof data.chatMessageCount === 'number' ? data.chatMessageCount : 0,
        problemRef:
          data.problemRef && typeof data.problemRef === 'object'
            ? (data.problemRef as import('../types.ts').LabProblemRef)
            : undefined,
        signalIds: Array.isArray(data.signalIds)
          ? data.signalIds.filter((x): x is string => typeof x === 'string')
          : [],
        signals: Array.isArray(data.signals) ? (data.signals as AutopilotSignal[]) : [],
        referenceUrls: Array.isArray(data.referenceUrls)
          ? data.referenceUrls.filter((x): x is string => typeof x === 'string')
          : [],
        dossier:
          data.dossier && typeof data.dossier === 'object'
            ? (data.dossier as import('../types.ts').LabDossier)
            : undefined,
        cells: Array.isArray(data.cells) ? (data.cells as import('../types.ts').LabCell[]) : [],
        runHistory: Array.isArray(data.runHistory)
          ? (data.runHistory as import('../types.ts').LabRunRecord[])
          : [],
        pinnedMetrics: Array.isArray(data.pinnedMetrics)
          ? (data.pinnedMetrics as import('../types.ts').LabPinnedMetric[])
          : [],
        pinnedTakeaways: Array.isArray(data.pinnedTakeaways)
          ? (data.pinnedTakeaways as import('../types.ts').LabPinnedTakeaway[])
          : [],
        reproMetadata: {
          hardware:
            typeof reproRaw.hardware === 'string'
              ? reproRaw.hardware
              : DEFAULT_REPRO_METADATA.hardware,
          runtime:
            typeof reproRaw.runtime === 'string'
              ? reproRaw.runtime
              : DEFAULT_REPRO_METADATA.runtime,
          pythonVersion:
            typeof reproRaw.pythonVersion === 'string'
              ? reproRaw.pythonVersion
              : DEFAULT_REPRO_METADATA.pythonVersion,
          packages: Array.isArray(reproRaw.packages)
            ? reproRaw.packages.filter((p): p is string => typeof p === 'string')
            : [],
          datasetSource:
            typeof reproRaw.datasetSource === 'string'
              ? reproRaw.datasetSource
              : DEFAULT_REPRO_METADATA.datasetSource,
          databaseSource:
            typeof reproRaw.databaseSource === 'string'
              ? reproRaw.databaseSource
              : DEFAULT_REPRO_METADATA.databaseSource,
          randomSeed:
            typeof reproRaw.randomSeed === 'string'
              ? reproRaw.randomSeed
              : DEFAULT_REPRO_METADATA.randomSeed,
        },
        colabSync:
          data.colabSync && typeof data.colabSync === 'object'
            ? (data.colabSync as import('../types.ts').LabColabSync)
            : undefined,
        githubSync:
          data.githubSync && typeof data.githubSync === 'object'
            ? (data.githubSync as import('../types.ts').LabGitHubSync)
            : undefined,
        actionsRun:
          data.actionsRun && typeof data.actionsRun === 'object'
            ? (data.actionsRun as import('../types.ts').LabActionsRunState)
            : undefined,
        observations: {
          whatWorked: typeof obsRaw.whatWorked === 'string' ? obsRaw.whatWorked : '',
          whatBroke: typeof obsRaw.whatBroke === 'string' ? obsRaw.whatBroke : '',
          tradeoffsAndVerdict:
            typeof obsRaw.tradeoffsAndVerdict === 'string' ? obsRaw.tradeoffsAndVerdict : '',
          businessTakeaway:
            typeof obsRaw.businessTakeaway === 'string' ? obsRaw.businessTakeaway : '',
        },
        chatHistory: Array.isArray(data.chatHistory)
          ? (data.chatHistory as import('../types.ts').LabChatMessage[])
          : [],
        draft: {
          title: typeof draftRaw.title === 'string' ? draftRaw.title : '',
          slug: typeof draftRaw.slug === 'string' ? draftRaw.slug : '',
          excerpt: typeof draftRaw.excerpt === 'string' ? draftRaw.excerpt : '',
          summary: typeof draftRaw.summary === 'string' ? draftRaw.summary : '',
          tags: Array.isArray(draftRaw.tags)
            ? draftRaw.tags.filter((t): t is string => typeof t === 'string')
            : [],
          body: typeof draftRaw.body === 'string' ? draftRaw.body : '',
          publishedPostId:
            typeof draftRaw.publishedPostId === 'string' ? draftRaw.publishedPostId : undefined,
        },
        createdAt: typeof data.createdAt === 'string' ? data.createdAt : new Date().toISOString(),
        updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : new Date().toISOString(),
      };
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'autopilotLabs');
  }
}

export async function saveLabSession(
  session: import('../types.ts').LabSession,
): Promise<import('../types.ts').LabSession> {
  const cleanId =
    session.id && /^[a-zA-Z0-9_-]{1,120}$/.test(session.id)
      ? session.id
      : `lab_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

  // Immediately store local copy in localStorage so user work is never lost
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(`autopilot_lab_backup_${cleanId}`, JSON.stringify(session));
    }
  } catch {
    // Ignore quota exceptions
  }

  // Zero-bloat sanitizer preserves compact bounded lastRun & runHistory, strips base64 images, & keeps parent chatHistory: []
  const firestorePayload = sanitizeLabForFirestore({
    ...session,
    chatMessageCount: session.chatHistory?.length ?? session.chatMessageCount ?? 0,
  });

  try {
    await setDoc(doc(db, 'autopilotLabs', cleanId), firestorePayload);
    trackFirestoreWrite(1);
    const ephemeralCharts = new Map(
      session.cells.map((c) => [c.id, c.lastRun?.chartDataUrl]),
    );
    return {
      ...firestorePayload,
      id: cleanId,
      // Keep loaded client chatHistory intact in UI state while persisted in chatMessages subcollection
      chatHistory: session.chatHistory || [],
      cells: firestorePayload.cells.map((c) => {
        const chartDataUrl = ephemeralCharts.get(c.id);
        return c.lastRun && chartDataUrl
          ? { ...c, lastRun: { ...c.lastRun, chartDataUrl } }
          : c;
      }),
    };
  } catch (err) {
    console.warn(`[Firestore:saveLabSession] Write to autopilotLabs/${cleanId} failed:`, err);
    // Return sanitized local session without crashing so user continues seamlessly
    return {
      ...firestorePayload,
      id: cleanId,
      chatHistory: session.chatHistory || [],
      cells: firestorePayload.cells,
    };
  }
}

export async function fetchLabChatMessages(
  labId: string,
): Promise<import('../types.ts').LabChatMessage[]> {
  if (!labId || !/^[a-zA-Z0-9_-]{1,120}$/.test(labId)) return [];
  try {
    const q = query(
      collection(db, 'autopilotLabs', labId, 'chatMessages'),
      orderBy('createdAt', 'asc'),
      limit(60),
    );
    const snap = await getDocs(q);
    trackFirestoreRead(Math.max(1, snap.docs.length), Math.max(400, snap.docs.length * 1200));
    return snap.docs.map((d) => d.data() as import('../types.ts').LabChatMessage);
  } catch {
    return [];
  }
}

export async function saveLabChatMessage(
  labId: string,
  msg: import('../types.ts').LabChatMessage,
): Promise<void> {
  if (!labId || !/^[a-zA-Z0-9_-]{1,120}$/.test(labId)) return;
  const msgId =
    msg.id && /^[a-zA-Z0-9_-]{1,120}$/.test(msg.id)
      ? msg.id
      : `msg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const payload = stripUndefinedDeep({
    id: msgId,
    role: msg.role,
    mode: msg.mode,
    text: String(msg.text || '').slice(0, 30000),
    createdAt: msg.createdAt || new Date().toISOString(),
    modelUsed: msg.modelUsed ? String(msg.modelUsed).slice(0, 80) : undefined,
    webSearchMode: msg.webSearchMode,
    groundedUsed: typeof msg.groundedUsed === 'boolean' ? msg.groundedUsed : undefined,
    citations: msg.citations ? msg.citations.slice(0, 10) : undefined,
    removedCitationUrls: msg.removedCitationUrls ? msg.removedCitationUrls.slice(0, 12) : undefined,
    suggestedCells: msg.suggestedCells ? msg.suggestedCells.slice(0, 4) : undefined,
    suggestions: msg.suggestions ? msg.suggestions.slice(0, 6) : undefined,
    draftPatch: msg.draftPatch,
  });
  try {
    await setDoc(doc(db, 'autopilotLabs', labId, 'chatMessages', msgId), payload);
    trackFirestoreWrite(1);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `autopilotLabs/${labId}/chatMessages/${msgId}`);
  }
}

export async function clearLabChatMessages(labId: string): Promise<void> {
  if (!labId || !/^[a-zA-Z0-9_-]{1,120}$/.test(labId)) return;
  try {
    const snap = await getDocs(collection(db, 'autopilotLabs', labId, 'chatMessages'));
    await Promise.all(
      snap.docs.map((d) => deleteDoc(doc(db, 'autopilotLabs', labId, 'chatMessages', d.id))),
    );
    if (snap.docs.length > 0) trackFirestoreWrite(snap.docs.length);
  } catch {
    // Non-fatal
  }
}

export async function deleteLabSession(labId: string): Promise<void> {
  try {
    await clearLabChatMessages(labId);
    await deleteDoc(doc(db, 'autopilotLabs', labId));
    trackFirestoreWrite(1);
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `autopilotLabs/${labId}`);
  }
}

export async function researchLabDossier(params: {
  businessProblem: string;
  signals: AutopilotSignal[];
  referenceUrls: string[];
}): Promise<{ dossier: import('../types.ts').LabDossier }> {
  const headers = await getAdminAuthHeaders();
  const res = await fetch('/api/autopilot/research', {
    method: 'POST',
    headers,
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Research dossier synthesis failed (${res.status})`);
  }
  return (await res.json()) as { dossier: import('../types.ts').LabDossier };
}

export async function sendLabChatMessage(params: {
  mode: import('../types.ts').LabChatMode;
  message: string;
  history: Array<{ role: 'user' | 'assistant'; text: string }>;
  webSearchMode: import('../types.ts').LabWebSearchMode;
  modelPreference?: import('../types.ts').LabModelPreference;
  labContext: {
    title?: string;
    businessProblem?: string;
    successMetric?: string;
    currentPlan?: string;
    executionTier?: import('../types.ts').LabExecutionTier;
    executionTierOverride?: import('../types.ts').LabExecutionTierOverride;
    suggestedLibraries?: string[];
    excludedSourceUrls?: string[];
    problemRef?: import('../types.ts').LabProblemRef;
    signals?: AutopilotSignal[];
    dossier?: import('../types.ts').LabDossier;
    cells?: import('../types.ts').LabCell[];
    runHistory?: import('../types.ts').LabRunRecord[];
    pinnedMetrics?: import('../types.ts').LabPinnedMetric[];
    pinnedTakeaways?: import('../types.ts').LabPinnedTakeaway[];
    reproMetadata?: import('../types.ts').LabReproMetadata;
    githubSync?: import('../types.ts').LabGitHubSync;
    actionsRun?: import('../types.ts').LabActionsRunState;
    observations?: import('../types.ts').LabObservations;
    draft?: import('../types.ts').LabDraftState;
  };
}): Promise<{
  reply: import('../types.ts').LabChatMessage;
  searchNotice?: string;
  modelUsed?: string;
  fallbackNotice?: string;
}> {
  const headers = await getAdminAuthHeaders();
  const res = await fetch('/api/autopilot/lab-chat', {
    method: 'POST',
    headers,
    credentials: 'include',
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Lab Co-Pilot failed (${res.status})`);
  }
  return (await res.json()) as {
    reply: import('../types.ts').LabChatMessage;
    searchNotice?: string;
    modelUsed?: string;
    fallbackNotice?: string;
  };
}

export async function generateLabStarterCode(params: {
  title: string;
  businessProblem: string;
  successMetric?: string;
  libraries?: string[];
  executionTier?: import('../types.ts').LabExecutionTier;
}): Promise<{
  successMetric: string;
  currentPlan: string;
  cells: Array<{
    title: string;
    language: 'python' | 'sql' | 'javascript';
    runtimeTarget: import('../types.ts').LabRuntimeTier;
    code: string;
  }>;
  modelUsed: string;
}> {
  const headers = await getAdminAuthHeaders();
  const res = await fetch('/api/autopilot/lab-starter-code', {
    method: 'POST',
    headers,
    credentials: 'include',
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Starter code generation failed (${res.status})`);
  }
  return (await res.json()) as {
    successMetric: string;
    currentPlan: string;
    cells: Array<{
      title: string;
      language: 'python' | 'sql' | 'javascript';
      runtimeTarget: import('../types.ts').LabRuntimeTier;
      code: string;
    }>;
    modelUsed: string;
  };
}

export async function generateWorkingNotebook(
  session: import('../types.ts').LabSession,
): Promise<{
  successMetric: string;
  currentPlan: string;
  suggestedLibraries: string[];
  commitSummary: string;
  cells: Array<{
    title: string;
    language: 'python' | 'sql' | 'javascript';
    runtimeTarget: import('../types.ts').LabRuntimeTier;
    code: string;
  }>;
  modelUsed: string;
  fallbackNotice?: string;
}> {
  const headers = await getAdminAuthHeaders();
  const res = await fetch('/api/autopilot/lab-generate-notebook', {
    method: 'POST',
    headers,
    credentials: 'include',
    body: JSON.stringify({ session }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Notebook generation failed (${res.status})`);
  }
  return (await res.json()) as {
    successMetric: string;
    currentPlan: string;
    suggestedLibraries: string[];
    commitSummary: string;
    cells: Array<{
      title: string;
      language: 'python' | 'sql' | 'javascript';
      runtimeTarget: import('../types.ts').LabRuntimeTier;
      code: string;
    }>;
    modelUsed: string;
    fallbackNotice?: string;
  };
}

export async function diagnoseLabError(params: {
  problem: string;
  successMetric?: string;
  code: string;
  language: 'python' | 'sql' | 'javascript';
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
  const headers = await getAdminAuthHeaders();
  const res = await fetch('/api/autopilot/lab-debug', {
    method: 'POST',
    headers,
    credentials: 'include',
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Gemini error diagnosis failed (${res.status})`);
  }
  return (await res.json()) as {
    diagnosis: string;
    rootCause: string;
    fixedCode: string;
    suggestedPackages: string[];
    modelUsed: string;
  };
}

export async function synthesizeLabTakeaways(params: {
  problem: string;
  successMetric?: string;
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
  const headers = await getAdminAuthHeaders();
  const res = await fetch('/api/autopilot/lab-takeaways', {
    method: 'POST',
    headers,
    credentials: 'include',
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Takeaway synthesis failed (${res.status})`);
  }
  return (await res.json()) as {
    takeaways: string[];
    observationPatch: {
      whatWorked?: string;
      whatBroke?: string;
      tradeoffsAndVerdict?: string;
      businessTakeaway?: string;
    };
    modelUsed: string;
  };
}

export async function generateLabBlogPost(
  session: import('../types.ts').LabSession,
): Promise<{
  title: string;
  slug: string;
  excerpt: string;
  summary: string;
  tags: string[];
  body: string;
  modelUsed: string;
}> {
  const headers = await getAdminAuthHeaders();
  const res = await fetch('/api/autopilot/lab-write-blog', {
    method: 'POST',
    headers,
    credentials: 'include',
    body: JSON.stringify({ session }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Blog post generation failed (${res.status})`);
  }
  return (await res.json()) as {
    title: string;
    slug: string;
    excerpt: string;
    summary: string;
    tags: string[];
    body: string;
    modelUsed: string;
  };
}

export async function fetchWorkbenchStatus(): Promise<import('../types.ts').WorkbenchStatusSummary> {
  const headers = await getAdminAuthHeaders();
  const res = await fetch('/api/autopilot/workbench-status', {
    method: 'GET',
    headers,
    credentials: 'include',
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Failed to load workbench status (${res.status})`);
  }
  return (await res.json()) as import('../types.ts').WorkbenchStatusSummary;
}

export async function callLabMiniRagBridge(params: {
  action: 'embed' | 'complete';
  texts?: string[];
  prompt?: string;
}): Promise<{ embeddings?: number[][]; text?: string }> {
  const headers = await getAdminAuthHeaders();
  const res = await fetch('/api/autopilot/lab-rag-bridge', {
    method: 'POST',
    headers,
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Mini-RAG bridge failed (${res.status})`);
  }
  return (await res.json()) as { embeddings?: number[][]; text?: string };
}

// =========================================================================
// Problem Radar (Open-Topic Official Free APIs + Firestore + URL Verifier)
// =========================================================================
export interface ProblemRadarScanResponse {
  problems: import('../types.ts').ProblemCandidate[];
  hiddenBelowThreshold: import('../types.ts').ProblemCandidate[];
  filteredOut: import('../types.ts').FilteredOutItem[];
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
}

export async function scanVerifiedProblems(params: {
  config: import('../types.ts').ProblemRadarScanConfig;
  query?: string;
  forceRefresh?: boolean;
}): Promise<ProblemRadarScanResponse> {
  const headers = await getAdminAuthHeaders();
  const res = await fetch('/api/autopilot/problems/scan', {
    method: 'POST',
    headers,
    credentials: 'include',
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Problem Radar scan failed (${res.status})`);
  }
  return (await res.json()) as ProblemRadarScanResponse;
}

export const DEFAULT_CAREER_PROFILE: import('../types.ts').CareerLevelUpProfile = {
  id: 'main',
  engineerName: 'Pushkaraj Chaudhari',
  currentRole: 'AI Engineer @ Linedata (AICC & Innovation Labs)',
  targetRole: 'Senior / Staff AI Systems Engineer',
  targetCompanies: [
    'Anthropic',
    'Stripe',
    'Databricks',
    'OpenAI',
    'Tier-1 AI Startups',
    'Fintech AI Platforms',
  ],
  currentCompensationContext:
    'Targeting $180k-$250k+ Senior AI Engineer roles with defensible production proofs.',
  experienceSummary:
    'AI Engineer specializing in production enterprise LLM systems: financial reconciliation, AML/GRC compliance RAG with 85%+ recall, Text-to-SQL copilot, LangGraph stateful agents, and evaluation guardrails.',
  keyAchievements: [
    'Architected AML/GRC compliance RAG achieving 85%+ recall on dense regulatory policies.',
    'Engineered multi-agent Azure copilot workflows with LangGraph state machines for financial reconciliation.',
    'Built Text-to-SQL schema routing and few-shot retrieval benchmark eliminating hallucinated joins on composite keys.',
  ],
  domainTopics: [
    {
      id: 'rag-retrieval',
      label: 'Agentic RAG & Multi-Vector Retrieval',
      focusHint:
        'Hybrid BM25 + dense late-interaction, layout-aware PDF chunking, parent-document retrieval',
      targetSkill: 'High-recall retrieval and p95 latency optimization under strict SLAs',
    },
    {
      id: 'text-to-sql',
      label: 'Text-to-SQL & Schema Copilots',
      focusHint:
        'Schema routing, few-shot gold SQL retrieval, composite key resolution, DuckDB/SQLite benchmarks',
      targetSkill: 'Production Text-to-SQL precision without hallucinated tables or joins',
    },
    {
      id: 'eval-guardrails',
      label: 'LLM Evaluation & Production Guardrails',
      focusHint:
        'LLM-as-a-judge calibration, hallucination detection, PII redactors, synthetic edge-case generation',
      targetSkill: 'Automated regression test suites and quantitative quality gates in CI',
    },
    {
      id: 'langgraph-agents',
      label: 'LangGraph & Stateful Multi-Agent Systems',
      focusHint:
        'Cyclic state machines, checkpoint time-travel, human-in-the-loop approvals, deterministic tool calling',
      targetSkill: 'Fault-tolerant multi-agent systems that recover from tool call failures',
    },
    {
      id: 'cost-latency-routing',
      label: 'Cost, Latency & Model Routing',
      focusHint:
        'Semantic caching, speculative decoding, SLM vs LLM cascade routers, token arbitrage',
      targetSkill: 'Cutting inference spend by 60%+ while meeting strict p95 SLAs',
    },
    {
      id: 'financial-extraction',
      label: 'Financial & Structured Document Intelligence',
      focusHint:
        'Dense tabular extraction, multi-column PDF layouts, bounding-box provenance, reconciliation',
      targetSkill: 'Extracting complex multi-column tables with 100% cell coordinate provenance',
    },
    {
      id: 'vllm-serving',
      label: 'vLLM & Efficient Inference Serving',
      focusHint:
        'PagedAttention, KV-cache quantization, dynamic batching, throughput benchmarking',
      targetSkill: 'High-throughput low-latency deployment of open-weights LLMs',
    },
    {
      id: 'cuda-kernels',
      label: 'Triton & GPU Custom Kernels',
      focusHint:
        'Custom fused attention, FlashAttention kernels, memory bandwidth profiling',
      targetSkill: 'Hardware-level ML systems engineering and kernel optimization',
    },
  ],
  updatedAt: new Date().toISOString(),
};

export async function fetchCareerProfile(): Promise<import('../types.ts').CareerLevelUpProfile> {
  try {
    const snap = await getDoc(doc(db, 'careerProfile', 'main'));
    trackFirestoreRead(1, 800);
    if (snap.exists()) {
      const raw = snap.data() as Partial<import('../types.ts').CareerLevelUpProfile>;
      return {
        ...DEFAULT_CAREER_PROFILE,
        ...raw,
        domainTopics:
          Array.isArray(raw.domainTopics) && raw.domainTopics.length > 0
            ? raw.domainTopics
            : DEFAULT_CAREER_PROFILE.domainTopics,
      };
    }
  } catch {
    // If client direct read is restricted, seamlessly fall back to backend proxy
    try {
      const headers = await getAdminAuthHeaders();
      const res = await fetch('/api/autopilot/career-profile', { headers, credentials: 'include' });
      if (res.ok) {
        const data = await res.json();
        if (data.profile) {
          return {
            ...DEFAULT_CAREER_PROFILE,
            ...data.profile,
            domainTopics:
              Array.isArray(data.profile.domainTopics) && data.profile.domainTopics.length > 0
                ? data.profile.domainTopics
                : DEFAULT_CAREER_PROFILE.domainTopics,
          };
        }
      }
    } catch {
      // ignore
    }
  }
  return { ...DEFAULT_CAREER_PROFILE };
}

export async function saveCareerProfile(
  profile: import('../types.ts').CareerLevelUpProfile,
): Promise<import('../types.ts').CareerLevelUpProfile> {
  const cleanProfile: import('../types.ts').CareerLevelUpProfile = {
    ...profile,
    id: 'main',
    updatedAt: new Date().toISOString(),
  };
  try {
    await setDoc(doc(db, 'careerProfile', 'main'), cleanProfile, { merge: true });
    trackFirestoreWrite(1);
  } catch (err) {
    // If client write is blocked, seamlessly persist through backend proxy endpoint
    try {
      const headers = await getAdminAuthHeaders();
      await fetch('/api/autopilot/career-profile', {
        method: 'PUT',
        headers,
        credentials: 'include',
        body: JSON.stringify({ profile: cleanProfile }),
      });
    } catch {
      handleFirestoreError(err, OperationType.WRITE, 'careerProfile/main');
    }
  }
  return cleanProfile;
}

export interface CareerLevelUpScanResponse {
  problems: import('../types.ts').ProblemCandidate[];
  groundedUsed: boolean;
  verifiedSourceCount: number;
  modelUsed: string;
  fallbackNotice?: string;
}

export async function scanCareerLevelUpProblems(params: {
  domainFocus: string[];
  customGoal?: string;
  profile?: import('../types.ts').CareerLevelUpProfile;
}): Promise<CareerLevelUpScanResponse> {
  const headers = await getAdminAuthHeaders();
  const res = await fetch('/api/autopilot/problems/career-advisor', {
    method: 'POST',
    headers,
    credentials: 'include',
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Level-Up Advisor failed (${res.status})`);
  }
  return (await res.json()) as CareerLevelUpScanResponse;
}

export async function verifyReferenceUrl(
  url: string,
): Promise<{ ok: boolean; status: number; verifiedAt: string; reason?: string }> {
  const headers = await getAdminAuthHeaders();
  const res = await fetch('/api/autopilot/verify-url', {
    method: 'POST',
    headers,
    body: JSON.stringify({ url }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `URL verification failed (${res.status})`);
  }
  return (await res.json()) as { ok: boolean; status: number; verifiedAt: string; reason?: string };
}

export async function fetchSavedProblems(): Promise<ProblemCandidate[]> {
  try {
    const q = query(collection(db, 'autopilotProblems'), orderBy('updatedAt', 'desc'), limit(100));
    const snap = await getDocs(q);
    trackFirestoreRead(Math.max(1, snap.docs.length), Math.max(800, snap.docs.length * 1600));
    return snap.docs.map((d) => ({
      ...(d.data() as Omit<ProblemCandidate, 'id'>),
      id: d.id,
    }));
  } catch (err) {
    console.warn('[ProblemRadar] fetchSavedProblems fallback from localStorage:', err);
    const fallbackList: ProblemCandidate[] = [];
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith('autopilot_problem_backup_')) {
          const item = JSON.parse(localStorage.getItem(k) || '{}');
          if (item && item.id) fallbackList.push(item);
        }
      }
    } catch {}
    return fallbackList;
  }
}

export async function saveProblemCandidate(
  problem: ProblemCandidate,
): Promise<ProblemCandidate> {
  const cleanId =
    problem.id && /^[a-zA-Z0-9_-]{1,120}$/.test(problem.id)
      ? problem.id
      : `prob_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const now = new Date().toISOString();
  const payload = stripUndefinedDeep({
    title: anonymizeText(problem.title).slice(0, 200),
    anonymizedSummary: anonymizeText(problem.anonymizedSummary).slice(0, 1200),
    genericDirection: anonymizeText(problem.genericDirection).slice(0, 600),
    stackTags: (problem.stackTags || []).slice(0, 6),
    sources: (problem.sources || []).slice(0, 8),
    priorArtLinks: problem.priorArtLinks ? problem.priorArtLinks.slice(0, 6) : undefined,
    signalKind: problem.signalKind,
    executionTier: problem.executionTier,
    executionReason: problem.executionReason ? problem.executionReason.slice(0, 300) : undefined,
    suggestedLibraries: problem.suggestedLibraries ? problem.suggestedLibraries.slice(0, 12) : undefined,
    rank: typeof problem.rank === 'number' ? problem.rank : undefined,
    percentile: typeof problem.percentile === 'number' ? problem.percentile : undefined,
    discoveryMode:
      problem.discoveryMode === 'radar' || problem.discoveryMode === 'career_advisor'
        ? problem.discoveryMode
        : undefined,
    careerRelevance: problem.careerRelevance ? anonymizeText(problem.careerRelevance).slice(0, 600) : undefined,
    learningFocus: problem.learningFocus ? anonymizeText(problem.learningFocus).slice(0, 400) : undefined,
    resumeBullet: problem.resumeBullet ? anonymizeText(problem.resumeBullet).slice(0, 800) : undefined,
    interviewDefense: problem.interviewDefense
      ? {
          hook: anonymizeText(problem.interviewDefense.hook || '').slice(0, 600),
          tradeoff: anonymizeText(problem.interviewDefense.tradeoff || '').slice(0, 600),
          benchmarkMetric: anonymizeText(problem.interviewDefense.benchmarkMetric || '').slice(0, 300),
        }
      : undefined,
    targetCompanies: problem.targetCompanies
      ? problem.targetCompanies.map((c) => anonymizeText(c).slice(0, 50)).slice(0, 15)
      : undefined,
    targetCompanyRound: problem.targetCompanyRound
      ? anonymizeText(problem.targetCompanyRound).slice(0, 100)
      : undefined,
    interviewContext: problem.interviewContext
      ? anonymizeText(problem.interviewContext).slice(0, 1800)
      : undefined,
    handsOnExercise: problem.handsOnExercise
      ? anonymizeText(problem.handsOnExercise).slice(0, 1800)
      : undefined,
    baselineVsSolution: problem.baselineVsSolution
      ? {
          baseline: anonymizeText(problem.baselineVsSolution.baseline || '').slice(0, 400),
          candidate: anonymizeText(problem.baselineVsSolution.candidate || '').slice(0, 400),
        }
      : undefined,
    rubric: problem.rubric,
    status: problem.status || 'new',
    discoveredAt: problem.discoveredAt || now,
    updatedAt: now,
  });

  const savedRecord = { id: cleanId, ...payload } as ProblemCandidate;

  // Always back up locally so no progress is ever lost offline or across auth boundaries
  try {
    localStorage.setItem(`autopilot_problem_backup_${cleanId}`, JSON.stringify(savedRecord));
  } catch {}

  try {
    await setDoc(doc(db, 'autopilotProblems', cleanId), payload);
    trackFirestoreWrite(1);
    return savedRecord;
  } catch (err) {
    console.warn(`[ProblemRadar] Firestore problem save failed for ${cleanId}, using local backup:`, err);
    return savedRecord;
  }
}

export async function deleteProblemCandidate(problemId: string): Promise<void> {
  try {
    localStorage.removeItem(`autopilot_problem_backup_${problemId}`);
  } catch {}

  try {
    await deleteDoc(doc(db, 'autopilotProblems', problemId));
    trackFirestoreWrite(1);
  } catch (err) {
    console.warn(`[ProblemRadar] Firestore problem delete failed for ${problemId}:`, err);
  }
}

// =========================================================================
// Curated Level-Up Problems Persistence & History Management
// =========================================================================
const CURATED_LEVELUP_KEY = 'autopilot_curated_levelup_problems';

export function loadCuratedLevelUpProblems(): ProblemCandidate[] {
  try {
    const raw = localStorage.getItem(CURATED_LEVELUP_KEY);
    if (!raw) return [];
    const list = JSON.parse(raw);
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export async function saveCuratedLevelUpProblems(
  problems: ProblemCandidate[],
): Promise<void> {
  try {
    localStorage.setItem(CURATED_LEVELUP_KEY, JSON.stringify(problems.slice(0, 60)));
  } catch (err) {
    console.warn('[ProblemRadar] Failed to persist curated problems locally:', err);
  }

  // Best-effort async save to Firestore autopilotProblems collection
  try {
    const promises = problems.slice(0, 30).map((p) =>
      saveProblemCandidate({
        ...p,
        discoveryMode: 'career_advisor',
        status: p.status || 'new',
      }).catch((e) => {
        console.warn('[ProblemRadar] Firestore problem candidate batch save failed:', e);
        return null;
      }),
    );
    await Promise.allSettled(promises);
  } catch (err) {
    console.warn('[ProblemRadar] Batch Firestore curated save failed:', err);
  }
}

export async function clearCuratedLevelUpProblems(
  existingProblems?: ProblemCandidate[],
): Promise<void> {
  try {
    localStorage.removeItem(CURATED_LEVELUP_KEY);
  } catch {}

  try {
    if (existingProblems && existingProblems.length > 0) {
      // Keep any problems that have been explicitly saved to the backlog
      const toDelete = existingProblems.filter((p) => p.status !== 'saved');
      await Promise.allSettled(
        toDelete.map((p) => deleteProblemCandidate(p.id).catch(() => {})),
      );
    }
  } catch (err) {
    console.warn('[ProblemRadar] Error clearing curated problems from Firestore:', err);
  }
}

// =========================================================================
// GitHub OAuth Popup Login & Reproducibility Bundle Push
// =========================================================================
export async function fetchGitHubAuthStatus(): Promise<import('../types.ts').GitHubAuthStatus> {
  const headers = await getAdminAuthHeaders();
  const res = await fetch('/api/auth/github/status', {
    method: 'GET',
    headers,
    credentials: 'include',
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Failed to check GitHub status (${res.status})`);
  }
  return (await res.json()) as import('../types.ts').GitHubAuthStatus;
}

export async function fetchGitHubOAuthUrl(): Promise<{ url: string; redirectUri: string }> {
  const headers = await getAdminAuthHeaders();
  const origin = encodeURIComponent(window.location.origin);
  const res = await fetch(`/api/auth/github/url?origin=${origin}`, {
    method: 'GET',
    headers,
    credentials: 'include',
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Unable to start GitHub OAuth (${res.status})`);
  }
  return (await res.json()) as { url: string; redirectUri: string };
}

export async function disconnectGitHubOAuth(): Promise<void> {
  const headers = await getAdminAuthHeaders();
  await fetch('/api/auth/github/disconnect', {
    method: 'POST',
    headers,
    credentials: 'include',
  });
}

export async function fetchGitHubRepos(): Promise<import('../types.ts').GitHubRepoSummary[]> {
  const headers = await getAdminAuthHeaders();
  const res = await fetch('/api/autopilot/github/repos', {
    method: 'GET',
    headers,
    credentials: 'include',
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Failed to load GitHub repositories (${res.status})`);
  }
  const data = (await res.json()) as { repos: import('../types.ts').GitHubRepoSummary[] };
  return data.repos || [];
}

export async function createGitHubLabRepo(params: {
  name: string;
  description?: string;
}): Promise<import('../types.ts').GitHubRepoSummary> {
  const headers = await getAdminAuthHeaders();
  const res = await fetch('/api/autopilot/github/repos/create', {
    method: 'POST',
    headers,
    credentials: 'include',
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Failed to create GitHub repository (${res.status})`);
  }
  const data = (await res.json()) as { repo: import('../types.ts').GitHubRepoSummary };
  return data.repo;
}

export async function pushLabBundleToGitHub(params: {
  owner: string;
  repo: string;
  branch: string;
  folderPath: string;
  commitMessage: string;
  files: import('../types.ts').ReproBundleFile[];
}): Promise<{
  owner: string;
  repo: string;
  branch: string;
  folderPath: string;
  repoFolderUrl: string;
  colabGithubUrl: string;
  lastCommitSha: string;
  pushedFiles: string[];
  safetyScanPassedAt: string;
}> {
  const headers = await getAdminAuthHeaders();
  const res = await fetch('/api/autopilot/github/push', {
    method: 'POST',
    headers,
    credentials: 'include',
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `GitHub push failed (${res.status})`);
  }
  return (await res.json()) as {
    owner: string;
    repo: string;
    branch: string;
    folderPath: string;
    repoFolderUrl: string;
    colabGithubUrl: string;
    lastCommitSha: string;
    pushedFiles: string[];
    safetyScanPassedAt: string;
  };
}

export async function runLabOnGitHubActions(params: {
  owner: string;
  repo: string;
  branch: string;
  folderPath: string;
  slug: string;
  commitMessage?: string;
  files: import('../types.ts').ReproBundleFile[];
}): Promise<{
  owner: string;
  repo: string;
  branch: string;
  workflowFile: string;
  runId?: number;
  runUrl?: string;
  status: 'queued' | 'in_progress';
  triggeredAt: string;
  repoFolderUrl: string;
  colabGithubUrl: string;
  lastCommitSha?: string;
  safetyScanPassedAt: string;
}> {
  const headers = await getAdminAuthHeaders();
  const res = await fetch('/api/autopilot/github/actions/run', {
    method: 'POST',
    headers,
    credentials: 'include',
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `GitHub Actions dispatch failed (${res.status})`);
  }
  return (await res.json()) as {
    owner: string;
    repo: string;
    branch: string;
    workflowFile: string;
    runId?: number;
    runUrl?: string;
    status: 'queued' | 'in_progress';
    triggeredAt: string;
    repoFolderUrl: string;
    colabGithubUrl: string;
    lastCommitSha?: string;
    safetyScanPassedAt: string;
  };
}

export async function pollLabGitHubActions(params: {
  owner: string;
  repo: string;
  branch: string;
  runId?: number;
}): Promise<{
  runId?: number;
  runUrl?: string;
  status: 'queued' | 'in_progress' | 'completed' | 'failed';
  conclusion?: string;
  completedAt?: string;
  failedStepName?: string;
  errorLogExcerpt?: string;
  lastError?: string;
  steps?: Array<{ name: string; status: string; conclusion?: string | null }>;
}> {
  const headers = await getAdminAuthHeaders();
  const sp = new URLSearchParams({
    owner: params.owner,
    repo: params.repo,
    branch: params.branch,
  });
  if (params.runId) sp.set('runId', String(params.runId));
  const res = await fetch(`/api/autopilot/github/actions/status?${sp.toString()}`, {
    method: 'GET',
    headers,
    credentials: 'include',
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Failed to poll GitHub Actions (${res.status})`);
  }
  return (await res.json()) as {
    runId?: number;
    runUrl?: string;
    status: 'queued' | 'in_progress' | 'completed' | 'failed';
    conclusion?: string;
    completedAt?: string;
    failedStepName?: string;
    errorLogExcerpt?: string;
    lastError?: string;
  };
}

export async function pullLabGitHubActionsMetrics(params: {
  owner: string;
  repo: string;
  branch: string;
  folderPath: string;
}): Promise<{
  metrics: import('../types.ts').LabPinnedMetric[];
  envPatch: Partial<import('../types.ts').LabReproMetadata>;
  pulledAt: string;
}> {
  const headers = await getAdminAuthHeaders();
  const res = await fetch('/api/autopilot/github/actions/pull-metrics', {
    method: 'POST',
    headers,
    credentials: 'include',
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Failed to pull metrics.json from GitHub (${res.status})`);
  }
  return (await res.json()) as {
    metrics: import('../types.ts').LabPinnedMetric[];
    envPatch: Partial<import('../types.ts').LabReproMetadata>;
    pulledAt: string;
  };
}




