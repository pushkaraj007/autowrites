import { doc, increment, setDoc } from 'firebase/firestore';
import { ADMIN_EMAIL } from '../config/admin.ts';
import { auth, db } from '../firebase.ts';
import { isAutomatedCrawler } from '../utils/botDetect.ts';

interface UsageTally {
  reads: number;
  writes: number;
  deletes: number;
  bytesRead: number;
  pageViews: number;
  visitors: number;
}

const tally: UsageTally = {
  reads: 0,
  writes: 0,
  deletes: 0,
  bytesRead: 0,
  pageViews: 0,
  visitors: 0,
};

let isFlushing = false;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let flushDueAt = 0;
const viewedItemsInSession = new Set<string>();

function scheduleFlush(delayMs = 15000): void {
  if (typeof window === 'undefined' || isAutomatedCrawler()) return;
  const targetAt = Date.now() + delayMs;
  if (flushTimer) {
    if (targetAt >= flushDueAt) return;
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  flushDueAt = targetAt;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    flushDueAt = 0;
    void flushUsageStats();
  }, delayMs);
}

/**
 * Returns today's date formatted as YYYY-MM-DD in America/Los_Angeles timezone,
 * matching Firebase's daily quota reset schedule.
 */
export function getLosAngelesDateString(d: Date = new Date()): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Los_Angeles',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(d);
  } catch {
    return d.toISOString().slice(0, 10);
  }
}

/**
 * Computes next America/Los_Angeles midnight formatted in Indian Standard Time (IST, UTC+5:30).
 */
export function getNextResetInIST(): string {
  try {
    const now = new Date();
    // Format current time parts in America/Los_Angeles
    const laParts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Los_Angeles',
      hour12: false,
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    }).formatToParts(now);

    const map: Record<string, number> = {};
    for (const p of laParts) {
      if (p.type !== 'literal') {
        map[p.type] = Number(p.value);
      }
    }

    const currentHour = map.hour ?? 0;
    const currentMin = map.minute ?? 0;
    const currentSec = map.second ?? 0;

    // Milliseconds remaining until midnight in LA (24 - currentHour - 1 hr etc)
    const msRemaining =
      (24 - currentHour - 1) * 3600000 +
      (60 - currentMin - 1) * 60000 +
      (60 - currentSec) * 1000;

    const nextMidnightUtc = new Date(now.getTime() + Math.max(0, msRemaining));

    return new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
      timeZoneName: 'short',
    }).format(nextMidnightUtc);
  } catch {
    return '1:30 PM IST (LA Midnight)';
  }
}

function isCurrentAdmin(): boolean {
  const current = auth.currentUser;
  return Boolean(
    current &&
      current.emailVerified &&
      current.email?.toLowerCase() === ADMIN_EMAIL.toLowerCase(),
  );
}

let inMemoryVisitorDay = '';

function checkAndMarkVisitorToday(): boolean {
  const today = getLosAngelesDateString();
  try {
    const lastDay = localStorage.getItem('pc_vday');
    if (lastDay !== today) {
      localStorage.setItem('pc_vday', today);
      inMemoryVisitorDay = today;
      return true;
    }
    inMemoryVisitorDay = today;
    return false;
  } catch {
    // Incognito or restricted storage fallback: count visitor once per page session
    if (inMemoryVisitorDay !== today) {
      inMemoryVisitorDay = today;
      return true;
    }
    return false;
  }
}

export function trackFirestoreRead(docCount = 1, approxBytes = 800): void {
  if (isAutomatedCrawler()) return;
  tally.reads += Math.max(1, docCount);
  tally.bytesRead += Math.max(100, approxBytes);
  scheduleFlush(15000);
}

export function trackFirestoreWrite(docCount = 1): void {
  if (isAutomatedCrawler()) return;
  tally.writes += Math.max(1, docCount);
  scheduleFlush(15000);
}

export function trackFirestoreDelete(docCount = 1): void {
  if (isAutomatedCrawler()) return;
  tally.deletes += Math.max(1, docCount);
  scheduleFlush(15000);
}

export function trackPageView(): void {
  if (isAutomatedCrawler() || isCurrentAdmin()) return;
  tally.pageViews += 1;
  if (checkAndMarkVisitorToday()) {
    tally.visitors += 1;
  }
  scheduleFlush(1200);
}

export async function trackItemView(itemType: 'post' | 'project', itemId: string): Promise<void> {
  if (!itemId || isAutomatedCrawler() || isCurrentAdmin()) return;
  const key = `${itemType}_${itemId}`;
  if (viewedItemsInSession.has(key)) return;
  viewedItemsInSession.add(key);

  try {
    const viewDocRef = doc(db, 'views', key);
    await setDoc(
      viewDocRef,
      {
        count: increment(1),
        updatedAt: new Date().toISOString(),
      },
      { merge: true },
    );
    trackFirestoreWrite(1);
  } catch (err) {
    // Non-blocking view count tracking
    console.debug('View tracking notice:', err);
  }
}

export async function flushUsageStats(): Promise<void> {
  if (isFlushing || isAutomatedCrawler()) return;
  const hasPending =
    tally.reads > 0 ||
    tally.writes > 0 ||
    tally.deletes > 0 ||
    tally.bytesRead > 0 ||
    tally.pageViews > 0 ||
    tally.visitors > 0;

  if (!hasPending) return;

  const toFlush = { ...tally };
  tally.reads = 0;
  tally.writes = 0;
  tally.deletes = 0;
  tally.bytesRead = 0;
  tally.pageViews = 0;
  tally.visitors = 0;

  isFlushing = true;
  try {
    const day = getLosAngelesDateString();
    const statsDocRef = doc(db, 'stats', day);
    const payload: Record<string, unknown> = {
      updatedAt: new Date().toISOString(),
    };

    if (toFlush.reads > 0) payload.reads = increment(toFlush.reads);
    if (toFlush.writes > 0) payload.writes = increment(toFlush.writes);
    if (toFlush.deletes > 0) payload.deletes = increment(toFlush.deletes);
    if (toFlush.bytesRead > 0) payload.bytesRead = increment(toFlush.bytesRead);
    if (toFlush.pageViews > 0) payload.pageViews = increment(toFlush.pageViews);
    if (toFlush.visitors > 0) payload.visitors = increment(toFlush.visitors);

    await setDoc(statsDocRef, payload, { merge: true });
  } catch (err) {
    // On failure, restore tally so the next flush or session transition retries
    tally.reads += toFlush.reads;
    tally.writes += toFlush.writes;
    tally.deletes += toFlush.deletes;
    tally.bytesRead += toFlush.bytesRead;
    tally.pageViews += toFlush.pageViews;
    tally.visitors += toFlush.visitors;
    console.debug('Failed to flush stats:', err);
  } finally {
    isFlushing = false;
  }
}

// SessionStorage caching helpers (15 minute TTL to minimize visitor Firestore reads)
const CACHE_TTL_MS = 15 * 60 * 1000;

export function getSessionCache<T>(key: string): T | null {
  try {
    const raw = sessionStorage.getItem(`pc_cache_${key}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (Date.now() - parsed.ts > CACHE_TTL_MS) {
      sessionStorage.removeItem(`pc_cache_${key}`);
      return null;
    }
    return parsed.data as T;
  } catch {
    return null;
  }
}

export function setSessionCache<T>(key: string, data: T): void {
  try {
    sessionStorage.setItem(
      `pc_cache_${key}`,
      JSON.stringify({ ts: Date.now(), data }),
    );
  } catch {
    // Ignore storage quota
  }
}

export function clearSessionCache(key?: string): void {
  try {
    if (key) {
      sessionStorage.removeItem(`pc_cache_${key}`);
    } else {
      for (const k of Object.keys(sessionStorage)) {
        if (k.startsWith('pc_cache_')) {
          sessionStorage.removeItem(k);
        }
      }
    }
  } catch {
    // Ignore
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      void flushUsageStats();
    }
  });
  window.addEventListener('pagehide', () => {
    void flushUsageStats();
  });
}
