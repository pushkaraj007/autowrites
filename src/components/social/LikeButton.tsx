import { useEffect, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { useToast } from '../Toast.tsx';
import { useFirebase } from '../../contexts/FirebaseContext.tsx';
import { useSiteData } from '../../contexts/SiteDataContext.tsx';
import { toggleLike } from '../../services/socialService.ts';

interface LikeButtonProps {
  itemType: 'post' | 'project';
  itemId: string;
  size?: 'sm' | 'md';
}

export function LikeButton({ itemType, itemId, size = 'md' }: LikeButtonProps) {
  const { user, openSignInSheet } = useFirebase();
  const { getLikesCount, isLikedByMe } = useSiteData();
  const { toast } = useToast();
  const prefersReducedMotion = useReducedMotion();

  const [likesCount, setLikesCount] = useState<number>(() => getLikesCount(itemType, itemId));
  const [isLiked, setIsLiked] = useState<boolean>(() => isLikedByMe(itemType, itemId));
  const [busy, setBusy] = useState<boolean>(false);

  useEffect(() => {
    setLikesCount(getLikesCount(itemType, itemId));
    setIsLiked(isLikedByMe(itemType, itemId));
  }, [itemType, itemId, getLikesCount, isLikedByMe]);

  const handleToggle = async () => {
    if (!user) {
      toast('Sign in with Google to like and save your reaction.', 'info');
      openSignInSheet();
      return;
    }
    if (busy || !itemId) return;

    const prevLiked = isLiked;
    const prevCount = likesCount;
    const nextState = !prevLiked;

    // Optimistic UI update
    setIsLiked(nextState);
    setLikesCount(Math.max(0, prevCount + (nextState ? 1 : -1)));
    setBusy(true);

    try {
      await toggleLike(itemType, itemId, user.uid, prevLiked);
    } catch {
      setIsLiked(prevLiked);
      setLikesCount(prevCount);
      toast('Could not update like. Please try again.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const isSmall = size === 'sm';

  return (
    <motion.button
      type="button"
      onClick={handleToggle}
      whileTap={prefersReducedMotion ? undefined : { scale: 0.94 }}
      aria-pressed={isLiked}
      aria-label={isLiked ? `Unlike (${likesCount})` : `Like (${likesCount})`}
      title={user ? (isLiked ? 'Unlike' : 'Like') : 'Sign in with Google to like'}
      className={`cursor-pointer inline-flex items-center gap-1.5 transition-colors duration-150 select-none group h-9 px-3 rounded-md border bg-[var(--surface)] hover:border-[var(--accent)] ${
        isLiked
          ? 'text-[var(--accent)] border-[var(--accent)]'
          : 'text-[var(--muted)] border-[var(--border)] hover:text-[var(--fg)] hover:border-[var(--border-strong)]'
      }`}
    >
      <motion.svg
        key={isLiked ? 'liked' : 'unliked'}
        initial={prefersReducedMotion ? false : { scale: isLiked ? 0.72 : 1 }}
        animate={{ scale: isLiked ? [0.72, 1.3, 1] : 1 }}
        transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
        width={isSmall ? '15' : '16'}
        height={isSmall ? '15' : '16'}
        viewBox="0 0 24 24"
        fill={isLiked ? 'currentColor' : 'none'}
        stroke="currentColor"
        strokeWidth={likedStrokeWidth(isLiked)}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z" />
      </motion.svg>
      <span className="font-mono text-[12.5px] tabular-nums font-medium">
        {likesCount}
      </span>
      {!isSmall && (
        <span className="font-sans text-[12.5px] font-medium">
          {isLiked ? 'Liked' : 'Like'}
        </span>
      )}
    </motion.button>
  );
}

function likedStrokeWidth(isLiked: boolean): string {
  return isLiked ? '2' : '1.75';
}
