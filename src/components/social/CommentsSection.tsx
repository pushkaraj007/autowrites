import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useToast } from '../Toast.tsx';
import { ADMIN_EMAIL } from '../../config/admin.ts';
import { useFirebase } from '../../contexts/FirebaseContext.tsx';
import {
  deleteCommentDoc,
  fetchComments,
  postComment,
  type CommentData,
} from '../../services/socialService.ts';
import { safeImageSrc } from '../../utils/safeUrl.ts';

interface CommentsSectionProps {
  itemType: 'post' | 'project';
  itemId: string;
  headerAction?: ReactNode;
}

function formatRelativeTime(iso: string): string {
  try {
    const date = new Date(iso);
    const now = new Date();
    const diffSec = Math.floor((now.getTime() - date.getTime()) / 1000);

    if (diffSec < 60) return 'just now';
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin}m ago`;
    const diffHours = Math.floor(diffMin / 60);
    if (diffHours < 24) return `${diffHours}h ago`;
    const diffDays = Math.floor(diffHours / 24);
    if (diffDays < 30) return `${diffDays}d ago`;

    return new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      year: date.getFullYear() !== now.getFullYear() ? 'numeric' : undefined,
    }).format(date);
  } catch {
    return 'recently';
  }
}

export function CommentsSection({ itemType, itemId, headerAction }: CommentsSectionProps) {
  const { user, isAdmin, openSignInSheet, signOutUser } = useFirebase();
  const { toast } = useToast();

  const [comments, setComments] = useState<CommentData[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [commentText, setCommentText] = useState<string>('');
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const lastCommentTimeRef = useRef<number>(0);

  useEffect(() => {
    if (!itemId) return;
    setLoading(true);

    let cancelled = false;
    void fetchComments(itemType, itemId, 50)
      .then((res) => {
        if (!cancelled) setComments(res.comments);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [itemType, itemId]);

  const handlePostComment = async () => {
    if (!user) {
      openSignInSheet();
      return;
    }

    const trimmed = commentText.trim();
    if (!trimmed) {
      toast('Please enter a comment before posting.', 'error');
      return;
    }

    // Client-side rate limit: 20 seconds
    const now = Date.now();
    const timeSinceLast = (now - lastCommentTimeRef.current) / 1000;
    if (timeSinceLast < 20) {
      const remaining = Math.ceil(20 - timeSinceLast);
      toast(`Please wait ${remaining}s before posting another comment.`, 'error');
      return;
    }

    setSubmitting(true);
    try {
      const created = await postComment({
        itemType,
        itemId,
        uid: user.uid,
        displayName: user.displayName || 'Visitor',
        photoURL: user.photoURL || '',
        text: trimmed,
      });

      lastCommentTimeRef.current = Date.now();
      setComments((prev) =>
        prev.some((c) => c.id === created.id) ? prev : [...prev, created],
      );
      setCommentText('');
      toast('Comment posted.', 'success');
    } catch {
      toast('Failed to post comment. Please try again.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (commentId: string) => {
    const confirmed = window.confirm('Delete your comment?');
    if (!confirmed) return;

    setDeletingId(commentId);
    try {
      await deleteCommentDoc(commentId, { itemType, itemId, uid: user?.uid });
      setComments((prev) => prev.filter((c) => c.id !== commentId));
      toast('Comment removed.', 'success');
    } catch {
      toast('Failed to delete comment.', 'error');
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <section className="pt-8 mt-10 border-t border-[var(--border)] space-y-6">
      <div className="flex items-center justify-between gap-4">
        <h2 className="font-serif text-[22px] font-medium tracking-tight text-[var(--fg)]">
          Comments {comments.length > 0 && <span className="font-mono text-[14px] text-[var(--muted)] font-normal">({comments.length})</span>}
        </h2>
        {headerAction && <div className="shrink-0">{headerAction}</div>}
      </div>

      {/* Input area or Sign In prompt */}
      {user ? (
        <div className="space-y-3">
          <div className="flex items-start gap-3">
            {safeImageSrc(user.photoURL) ? (
              <img
                src={safeImageSrc(user.photoURL)}
                alt={user.displayName || 'Avatar'}
                loading="lazy"
                decoding="async"
                className="w-8 h-8 rounded-full border border-[var(--border)] object-cover shrink-0 mt-1"
                referrerPolicy="no-referrer"
              />
            ) : (
              <div
                className="w-8 h-8 rounded-full border border-[var(--border)] bg-[var(--surface)] text-[var(--accent)] font-mono text-[12px] flex items-center justify-center font-bold shrink-0 mt-1"
              >
                {(user.displayName || 'V').slice(0, 2).toUpperCase()}
              </div>
            )}

            <div className="flex-1 space-y-2">
              <textarea
                value={commentText}
                onChange={(e) => setCommentText(e.target.value)}
                maxLength={1000}
                rows={3}
                placeholder="Write a comment…"
                className="w-full rounded-md bg-[var(--surface)] border border-[var(--border)] px-3 py-2 font-sans text-[14px] text-[var(--fg)] placeholder:text-[var(--muted)]/60 focus:outline-none focus:border-[var(--accent)] resize-none"
              />

              <div className="flex items-center justify-between gap-3">
                <span className="font-mono text-[11.5px] text-[var(--muted)]">
                  Commenting as <strong className="text-[var(--fg)]">{user.displayName || 'Visitor'}</strong> ·{' '}
                  <button
                    type="button"
                    onClick={signOutUser}
                    className="cursor-pointer hover:text-[var(--accent)] underline underline-offset-2"
                  >
                    Sign out
                  </button>
                </span>

                <div className="flex items-center gap-3">
                  <span className="font-mono text-[11.5px] text-[var(--muted)]">
                    {commentText.length}/1000
                  </span>
                  <button
                    type="button"
                    onClick={handlePostComment}
                    disabled={submitting || !commentText.trim()}
                    className="cursor-pointer min-h-[38px] px-4 rounded-md font-sans text-[13px] font-semibold bg-[var(--fg)] text-[var(--bg)] hover:opacity-90 active:scale-[0.98] disabled:opacity-40 transition-all shadow-xs"
                  >
                    {submitting ? 'Posting…' : 'Post comment'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div
          className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-center sm:text-left"
        >
          <div>
            <p className="font-sans text-[14px] font-medium text-[var(--fg)]">
              Sign in to join the discussion
            </p>
            <p className="font-mono text-[11.5px] text-[var(--muted)] mt-0.5">
              Only your name and photo are shown publicly.
            </p>
          </div>
          <button
            type="button"
            onClick={() => openSignInSheet()}
            className="cursor-pointer min-h-[40px] px-4 rounded-md font-sans text-[13.5px] font-medium border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)] text-[var(--fg)] transition-colors inline-flex items-center justify-center gap-2"
          >
            <span>Sign in with Google</span>
          </button>
        </div>
      )}

      {/* Comments List (flat, oldest first) */}
      <div className="space-y-4 pt-2">
        {loading ? (
          <p className="font-mono text-[12.5px] text-[var(--muted)]">Loading comments…</p>
        ) : comments.length === 0 ? (
          <p className="font-sans text-[14px] text-[var(--muted)] py-2">
            No comments yet. Be the first to share your thoughts.
          </p>
        ) : (
          <div className="divide-y divide-[var(--border)] border-y border-[var(--border)]">
            {comments.map((comment) => {
              const isOwnComment = Boolean(user && user.uid === comment.uid);
              const isCommentAdmin = Boolean(
                isAdmin && (user?.uid === comment.uid || user?.email?.toLowerCase() === ADMIN_EMAIL.toLowerCase()),
              );

              return (
                <div key={comment.id} className="py-4 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      {safeImageSrc(comment.photoURL) ? (
                        <img
                          src={safeImageSrc(comment.photoURL)}
                          alt={comment.displayName}
                          loading="lazy"
                          decoding="async"
                          className="w-6 h-6 rounded-full border border-[var(--border)] object-cover"
                          referrerPolicy="no-referrer"
                        />
                      ) : (
                        <div className="w-6 h-6 rounded-full border border-[var(--border)] bg-[var(--surface)] text-[var(--accent)] font-mono text-[10px] flex items-center justify-center font-bold">
                          {comment.displayName.slice(0, 2).toUpperCase()}
                        </div>
                      )}

                      <span className="font-sans text-[13.5px] font-medium text-[var(--fg)]">
                        {comment.displayName}
                      </span>

                      {isCommentAdmin && (
                        <span
                          className="font-mono text-[10px] uppercase tracking-wider text-[var(--accent)] border border-[var(--accent)]/40 px-1.5 py-0.2"
                          style={{ borderRadius: '2px' }}
                        >
                          Author
                        </span>
                      )}

                      <span className="font-mono text-[11.5px] text-[var(--muted)]">
                        · {formatRelativeTime(comment.createdAt)}
                      </span>
                    </div>

                    {(isOwnComment || isAdmin) && (
                      <button
                        type="button"
                        onClick={() => handleDelete(comment.id)}
                        disabled={deletingId === comment.id}
                        aria-label="Delete comment"
                        className="cursor-pointer font-sans text-[12px] text-rose-600 dark:text-rose-400 hover:underline underline-offset-2"
                      >
                        {deletingId === comment.id ? 'Deleting…' : 'Delete'}
                      </button>
                    )}
                  </div>

                  {/* Comment text: plain text only, escaped, no linkification */}
                  <p className="font-sans text-[14.5px] leading-relaxed text-[var(--fg)] whitespace-pre-wrap pl-8">
                    {comment.text}
                  </p>
                </div>
              );
            })}
          </div>
        )}

      </div>
    </section>
  );
}
