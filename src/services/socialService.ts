import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  where,
  type DocumentSnapshot,
  type Unsubscribe,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase.ts';
import {
  clearSessionCache,
  getSessionCache,
  setSessionCache,
  trackFirestoreDelete,
  trackFirestoreRead,
  trackFirestoreWrite,
} from './tracking.ts';

export interface CommentData {
  id: string;
  itemType: 'post' | 'project';
  itemId: string;
  uid: string;
  displayName: string;
  photoURL: string;
  text: string;
  createdAt: string;
}

export interface ContactMessageItem {
  id: string;
  name: string;
  email: string;
  message: string;
  createdAt: string;
}

export interface EngagementCounts {
  likes: Record<string, number>;
  comments: Record<string, number>;
  likedByMe: Record<string, boolean>;
}

/**
 * One-shot fetch of likes count and whether current user liked an item.
 */
export async function fetchLikesForItem(
  itemType: 'post' | 'project',
  itemId: string,
  uid: string | undefined,
): Promise<{ count: number; isLiked: boolean }> {
  if (!itemId) return { count: 0, isLiked: false };
  try {
    const q = query(
      collection(db, 'likes'),
      where('itemType', '==', itemType),
      where('itemId', '==', itemId),
    );
    const snap = await getDocs(q);
    if (snap.size > 0) trackFirestoreRead(snap.size, snap.size * 180);
    return {
      count: snap.size,
      isLiked: uid ? snap.docs.some((d) => d.data()?.uid === uid) : false,
    };
  } catch {
    return { count: 0, isLiked: false };
  }
}

/**
 * Subscribe in real time to likes count and whether current user liked an item.
 * Works for both authenticated and unauthenticated visitors.
 */
export function subscribeLikesForItem(
  itemType: 'post' | 'project',
  itemId: string,
  uid: string | undefined,
  onUpdate: (state: { count: number; isLiked: boolean }) => void,
  onError?: (err: unknown) => void,
): Unsubscribe {
  if (!itemId) {
    onUpdate({ count: 0, isLiked: false });
    return () => {};
  }

  const q = query(
    collection(db, 'likes'),
    where('itemType', '==', itemType),
    where('itemId', '==', itemId),
  );

  return onSnapshot(
    q,
    (snap) => {
      const count = snap.size;
      const isLiked = uid ? snap.docs.some((d) => d.data()?.uid === uid) : false;
      onUpdate({ count, isLiked });
    },
    (error) => {
      if (onError) {
        onError(error);
      } else {
        console.debug('Failed to subscribe to likes:', error);
      }
    },
  );
}

/**
 * One-shot fetch of likes, user's own likes, & comments counts across all posts and projects.
 */
export async function fetchEngagementSummary(
  uid: string | undefined,
): Promise<EngagementCounts> {
  const cacheKey = `engagement_${uid || 'anon'}`;
  const cached = getSessionCache<EngagementCounts>(cacheKey);
  if (cached) {
    return cached;
  }
  const empty: EngagementCounts = { likes: {}, comments: {}, likedByMe: {} };
  try {
    const [postLikesSnap, projectLikesSnap, postCommentsSnap, projectCommentsSnap] = await Promise.all([
      getDocs(query(collection(db, 'likes'), where('itemType', '==', 'post'), limit(500))),
      getDocs(query(collection(db, 'likes'), where('itemType', '==', 'project'), limit(500))),
      getDocs(query(collection(db, 'comments'), where('itemType', '==', 'post'), limit(500))),
      getDocs(query(collection(db, 'comments'), where('itemType', '==', 'project'), limit(500))),
    ]);

    const totalDocs =
      postLikesSnap.docs.length +
      projectLikesSnap.docs.length +
      postCommentsSnap.docs.length +
      projectCommentsSnap.docs.length;
    if (totalDocs > 0) {
      trackFirestoreRead(totalDocs, totalDocs * 200);
    }

    const likes: Record<string, number> = {};
    const likedByMe: Record<string, boolean> = {};
    const comments: Record<string, number> = {};

    for (const d of postLikesSnap.docs) {
      const data = d.data();
      if (typeof data.itemId === 'string' && data.itemId) {
        const key = `post_${data.itemId}`;
        likes[key] = (likes[key] || 0) + 1;
        if (uid && data.uid === uid) likedByMe[key] = true;
      }
    }
    for (const d of projectLikesSnap.docs) {
      const data = d.data();
      if (typeof data.itemId === 'string' && data.itemId) {
        const key = `project_${data.itemId}`;
        likes[key] = (likes[key] || 0) + 1;
        if (uid && data.uid === uid) likedByMe[key] = true;
      }
    }
    for (const d of postCommentsSnap.docs) {
      const data = d.data();
      if (typeof data.itemId === 'string' && data.itemId) {
        const key = `post_${data.itemId}`;
        comments[key] = (comments[key] || 0) + 1;
      }
    }
    for (const d of projectCommentsSnap.docs) {
      const data = d.data();
      if (typeof data.itemId === 'string' && data.itemId) {
        const key = `project_${data.itemId}`;
        comments[key] = (comments[key] || 0) + 1;
      }
    }

    const result = { likes, comments, likedByMe };
    setSessionCache(cacheKey, result);
    return result;
  } catch (err) {
    console.debug('Engagement summary fetch notice:', err);
    return empty;
  }
}

/**
 * Subscribe to real-time likes, user's own likes, & comments counts across all posts and projects.
 */
export function subscribeEngagementSummary(
  uid: string | undefined,
  onUpdate: (counts: EngagementCounts) => void,
): Unsubscribe {
  let postLikes: Record<string, number> = {};
  let projectLikes: Record<string, number> = {};
  let postLikedByMe: Record<string, boolean> = {};
  let projectLikedByMe: Record<string, boolean> = {};
  let postComments: Record<string, number> = {};
  let projectComments: Record<string, number> = {};

  const emit = () => {
    onUpdate({
      likes: { ...postLikes, ...projectLikes },
      comments: { ...postComments, ...projectComments },
      likedByMe: { ...postLikedByMe, ...projectLikedByMe },
    });
  };

  const countByItem = (
    docs: Array<{ data: () => Record<string, unknown> }>,
    itemType: 'post' | 'project',
  ) => {
    const next: Record<string, number> = {};
    for (const d of docs) {
      const data = d.data();
      if (typeof data.itemId === 'string' && data.itemId) {
        const key = `${itemType}_${data.itemId}`;
        next[key] = (next[key] || 0) + 1;
      }
    }
    return next;
  };

  const summarizeLikes = (
    docs: Array<{ data: () => Record<string, unknown> }>,
    itemType: 'post' | 'project',
  ) => {
    const counts: Record<string, number> = {};
    const mine: Record<string, boolean> = {};
    for (const d of docs) {
      const data = d.data();
      if (typeof data.itemId === 'string' && data.itemId) {
        const key = `${itemType}_${data.itemId}`;
        counts[key] = (counts[key] || 0) + 1;
        if (uid && data.uid === uid) {
          mine[key] = true;
        }
      }
    }
    return { counts, mine };
  };

  const unsubPostLikes = onSnapshot(
    query(collection(db, 'likes'), where('itemType', '==', 'post'), limit(1000)),
    (snap) => {
      const res = summarizeLikes(snap.docs, 'post');
      postLikes = res.counts;
      postLikedByMe = res.mine;
      emit();
    },
    (err) => console.debug('Post likes summary error:', err),
  );

  const unsubProjectLikes = onSnapshot(
    query(collection(db, 'likes'), where('itemType', '==', 'project'), limit(1000)),
    (snap) => {
      const res = summarizeLikes(snap.docs, 'project');
      projectLikes = res.counts;
      projectLikedByMe = res.mine;
      emit();
    },
    (err) => console.debug('Project likes summary error:', err),
  );

  const unsubPostComments = onSnapshot(
    query(collection(db, 'comments'), where('itemType', '==', 'post'), limit(1000)),
    (snap) => {
      postComments = countByItem(snap.docs, 'post');
      emit();
    },
    (err) => console.debug('Post comments summary error:', err),
  );

  const unsubProjectComments = onSnapshot(
    query(collection(db, 'comments'), where('itemType', '==', 'project'), limit(1000)),
    (snap) => {
      projectComments = countByItem(snap.docs, 'project');
      emit();
    },
    (err) => console.debug('Project comments summary error:', err),
  );

  return () => {
    unsubPostLikes();
    unsubProjectLikes();
    unsubPostComments();
    unsubProjectComments();
  };
}

/**
 * Fetch total likes count for an item
 */
export async function fetchLikesCount(
  itemType: 'post' | 'project',
  itemId: string,
): Promise<number> {
  try {
    const q = query(
      collection(db, 'likes'),
      where('itemType', '==', itemType),
      where('itemId', '==', itemId),
    );
    const snap = await getDocs(q);
    return snap.size;
  } catch (err) {
    console.debug('Failed to fetch likes count:', err);
    return 0;
  }
}

/**
 * Check if the current user has liked this item
 */
export async function checkUserLiked(
  itemType: 'post' | 'project',
  itemId: string,
  uid: string,
): Promise<boolean> {
  if (!uid) return false;
  try {
    const likeDocId = `${itemType}_${itemId}_${uid}`;
    const snap = await getDoc(doc(db, 'likes', likeDocId));
    trackFirestoreRead(1, 100);
    return snap.exists();
  } catch {
    return false;
  }
}

/**
 * Toggle like for an item (creates or deletes the doc in /likes)
 */
export async function toggleLike(
  itemType: 'post' | 'project',
  itemId: string,
  uid: string,
  currentlyLiked: boolean,
): Promise<boolean> {
  const likeDocId = `${itemType}_${itemId}_${uid}`;
  const likeDocRef = doc(db, 'likes', likeDocId);

  try {
    if (currentlyLiked) {
      await deleteDoc(likeDocRef);
      trackFirestoreDelete(1);
      clearSessionCache(`engagement_${uid}`);
      clearSessionCache('engagement_anon');
      return false;
    } else {
      await setDoc(likeDocRef, {
        itemType,
        itemId,
        uid,
        createdAt: serverTimestamp(),
      });
      trackFirestoreWrite(1);
      clearSessionCache(`engagement_${uid}`);
      clearSessionCache('engagement_anon');
      return true;
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `likes/${likeDocId}`);
  }
}

function mapCommentDoc(d: { id: string; data: () => Record<string, unknown> }): CommentData {
  const data = d.data();
  let createdIso = new Date().toISOString();
  const rawCreated = data.createdAt as { toDate?: () => Date } | string | undefined;
  if (rawCreated && typeof rawCreated === 'object' && typeof rawCreated.toDate === 'function') {
    createdIso = rawCreated.toDate().toISOString();
  } else if (typeof rawCreated === 'string') {
    createdIso = rawCreated;
  }
  return {
    id: d.id,
    itemType: data.itemType === 'project' ? 'project' : 'post',
    itemId: typeof data.itemId === 'string' ? data.itemId : '',
    uid: typeof data.uid === 'string' ? data.uid : '',
    displayName: typeof data.displayName === 'string' ? data.displayName : 'Visitor',
    photoURL: typeof data.photoURL === 'string' ? data.photoURL : '',
    text: typeof data.text === 'string' ? data.text : '',
    createdAt: createdIso,
  };
}

/**
 * Subscribe in real time to comments for an item (sorted client-side oldest first so no composite index is needed).
 */
export function subscribeComments(
  itemType: 'post' | 'project',
  itemId: string,
  onUpdate: (comments: CommentData[]) => void,
  onError?: (err: unknown) => void,
): Unsubscribe {
  if (!itemId) {
    onUpdate([]);
    return () => {};
  }

  const q = query(
    collection(db, 'comments'),
    where('itemType', '==', itemType),
    where('itemId', '==', itemId),
  );

  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => mapCommentDoc(d))
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      onUpdate(items);
    },
    (error) => {
      if (onError) {
        onError(error);
      } else {
        console.debug('Failed to subscribe to comments:', error);
      }
    },
  );
}

/**
 * Fetch comments for an item (oldest first)
 */
export async function fetchComments(
  itemType: 'post' | 'project',
  itemId: string,
  pageSize = 50,
  _lastSnapshot?: DocumentSnapshot,
): Promise<{ comments: CommentData[]; lastVisible?: DocumentSnapshot; hasMore: boolean }> {
  const cacheKey = `comments_${itemType}_${itemId}`;
  const cached = getSessionCache<CommentData[]>(cacheKey);
  if (cached) {
    return { comments: cached, lastVisible: undefined, hasMore: false };
  }
  try {
    const q = query(
      collection(db, 'comments'),
      where('itemType', '==', itemType),
      where('itemId', '==', itemId),
      limit(pageSize),
    );

    const snap = await getDocs(q);
    trackFirestoreRead(snap.docs.length, snap.docs.length * 300);

    const comments: CommentData[] = snap.docs
      .map((d) => mapCommentDoc(d))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

    setSessionCache(cacheKey, comments);
    return { comments, lastVisible: undefined, hasMore: false };
  } catch (err) {
    console.debug('Failed to fetch comments:', err);
    return { comments: [], hasMore: false };
  }
}

/**
 * Post a new comment
 */
export async function postComment(input: {
  itemType: 'post' | 'project';
  itemId: string;
  uid: string;
  displayName: string;
  photoURL: string;
  text: string;
}): Promise<CommentData> {
  const commentId = `c_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const commentRef = doc(db, 'comments', commentId);

  try {
    const cleanPhoto = (input.photoURL || '').trim();
    const safePhoto = cleanPhoto.startsWith('https://') ? cleanPhoto.slice(0, 600) : '';
    await setDoc(commentRef, {
      itemType: input.itemType,
      itemId: input.itemId,
      uid: input.uid,
      displayName: (input.displayName || 'Visitor').trim().slice(0, 120) || 'Visitor',
      photoURL: safePhoto,
      text: input.text.trim().slice(0, 1000),
      createdAt: serverTimestamp(),
    });
    trackFirestoreWrite(1);
    clearSessionCache(`comments_${input.itemType}_${input.itemId}`);
    clearSessionCache(`engagement_${input.uid}`);
    clearSessionCache('engagement_anon');
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `comments/${commentId}`);
  }

  return {
    id: commentId,
    itemType: input.itemType,
    itemId: input.itemId,
    uid: input.uid,
    displayName: input.displayName,
    photoURL: input.photoURL,
    text: input.text,
    createdAt: new Date().toISOString(),
  };
}

/**
 * Delete a comment by its id
 */
export async function deleteCommentDoc(
  commentId: string,
  meta?: { itemType?: 'post' | 'project'; itemId?: string; uid?: string },
): Promise<void> {
  try {
    await deleteDoc(doc(db, 'comments', commentId));
    trackFirestoreDelete(1);
    if (meta?.itemType && meta?.itemId) {
      clearSessionCache(`comments_${meta.itemType}_${meta.itemId}`);
    }
    if (meta?.uid) {
      clearSessionCache(`engagement_${meta.uid}`);
    }
    clearSessionCache('engagement_anon');
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `comments/${commentId}`);
  }
}

/**
 * Send a contact message from the About page
 */
export async function sendContactMessage(input: {
  uid: string;
  name: string;
  email: string;
  message: string;
}): Promise<void> {
  const msgId = `msg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  try {
    await setDoc(doc(db, 'messages', msgId), {
      uid: input.uid,
      name: input.name.trim().slice(0, 120),
      email: input.email.trim().slice(0, 160),
      message: input.message.trim().slice(0, 2000),
      createdAt: serverTimestamp(),
    });
    trackFirestoreWrite(1);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `messages/${msgId}`);
  }
}

/**
 * Fetch all contact messages for the admin panel
 */
export async function fetchContactMessagesAdmin(): Promise<ContactMessageItem[]> {
  try {
    const q = query(collection(db, 'messages'), orderBy('createdAt', 'desc'), limit(100));
    const snap = await getDocs(q);
    trackFirestoreRead(snap.docs.length, snap.docs.length * 400);

    return snap.docs.map((d) => {
      const data = d.data();
      let createdIso = new Date().toISOString();
      if (data.createdAt?.toDate) {
        createdIso = data.createdAt.toDate().toISOString();
      } else if (typeof data.createdAt === 'string') {
        createdIso = data.createdAt;
      }
      return {
        id: d.id,
        name: typeof data.name === 'string' ? data.name : 'Anonymous',
        email: typeof data.email === 'string' ? data.email : '',
        message: typeof data.message === 'string' ? data.message : '',
        createdAt: createdIso,
      };
    });
  } catch (err) {
    console.debug('Failed to fetch messages:', err);
    return [];
  }
}

/**
 * Subscribe in real time to contact messages for admin
 */
export function subscribeContactMessagesAdmin(
  onUpdate: (messages: ContactMessageItem[]) => void,
  onError?: (err: unknown) => void,
): Unsubscribe {
  const q = query(collection(db, 'messages'), orderBy('createdAt', 'desc'), limit(100));
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs.map((d) => {
        const data = d.data();
        let createdIso = new Date().toISOString();
        if (data.createdAt?.toDate) {
          createdIso = data.createdAt.toDate().toISOString();
        } else if (typeof data.createdAt === 'string') {
          createdIso = data.createdAt;
        }
        return {
          id: d.id,
          name: typeof data.name === 'string' ? data.name : 'Anonymous',
          email: typeof data.email === 'string' ? data.email : '',
          message: typeof data.message === 'string' ? data.message : '',
          createdAt: createdIso,
        };
      });
      onUpdate(items);
    },
    (error) => {
      if (onError) onError(error);
      else console.debug('Failed to subscribe to messages:', error);
    },
  );
}

/**
 * Delete a contact message from admin
 */
export async function deleteContactMessage(id: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'messages', id));
    trackFirestoreDelete(1);
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `messages/${id}`);
  }
}
