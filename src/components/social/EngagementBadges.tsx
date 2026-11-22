interface EngagementBadgesProps {
  likes: number;
  comments: number;
  likedByMe?: boolean;
}

export function EngagementBadges({
  likes,
  comments,
  likedByMe = false,
}: EngagementBadgesProps) {
  return (
    <span className="inline-flex items-center gap-2.5 font-mono text-[11px] text-[var(--muted)] tabular-nums shrink-0 leading-none">
      <span
        className={`inline-flex items-center gap-1 transition-colors ${
          likedByMe
            ? 'text-[var(--accent)] font-semibold'
            : likes > 0
              ? 'text-[var(--fg)] font-medium'
              : ''
        }`}
        title={
          likedByMe
            ? `You liked this (${likes} ${likes === 1 ? 'like' : 'likes'})`
            : `${likes} ${likes === 1 ? 'like' : 'likes'}`
        }
      >
        <svg
          width="11.5"
          height="11.5"
          viewBox="0 0 24 24"
          fill={likedByMe ? 'currentColor' : 'none'}
          stroke="currentColor"
          strokeWidth={likedByMe ? '2.2' : '1.9'}
          strokeLinecap="round"
          strokeLinejoin="round"
          className={likedByMe ? 'text-[var(--accent)] scale-105 transition-transform' : ''}
          aria-hidden="true"
        >
          <path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z" />
        </svg>
        <span>{likes}</span>
      </span>

      <span
        className={`inline-flex items-center gap-1 ${
          comments > 0 ? 'text-[var(--fg)] font-medium' : ''
        }`}
        title={`${comments} ${comments === 1 ? 'comment' : 'comments'}`}
      >
        <svg
          width="11.5"
          height="11.5"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
        </svg>
        <span>{comments}</span>
      </span>
    </span>
  );
}
