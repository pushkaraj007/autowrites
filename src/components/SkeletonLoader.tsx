export function SkeletonListRow() {
  return (
    <div className="py-4 px-3 bg-[var(--surface)]/60 border border-[var(--border)] animate-pulse" style={{ borderRadius: '6px' }}>
      <div className="flex items-center justify-between gap-4 mb-2">
        <div className="h-3.5 w-24 bg-[var(--border)] rounded" />
        <div className="h-3.5 w-16 bg-[var(--border)] rounded" />
      </div>
      <div className="h-5 w-3/4 bg-[var(--border)] rounded mb-2" />
      <div className="h-3.5 w-full bg-[var(--border)] rounded" />
    </div>
  );
}

export function SkeletonTileGrid() {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
      <div className="p-4 bg-[var(--surface)]/70 border border-[var(--border)] animate-pulse" style={{ borderRadius: '6px' }}>
        <div className="h-3 w-20 bg-[var(--border)] rounded mb-3" />
        <div className="h-5 w-5/6 bg-[var(--border)] rounded mb-2" />
        <div className="h-3.5 w-full bg-[var(--border)] rounded" />
      </div>
      <div className="p-4 bg-[var(--surface)]/70 border border-[var(--border)] animate-pulse" style={{ borderRadius: '6px' }}>
        <div className="h-3 w-20 bg-[var(--border)] rounded mb-3" />
        <div className="h-5 w-5/6 bg-[var(--border)] rounded mb-2" />
        <div className="h-3.5 w-full bg-[var(--border)] rounded" />
      </div>
    </div>
  );
}

export function SkeletonArticle() {
  return (
    <div className="animate-pulse space-y-6 py-4">
      <div className="h-9 w-4/5 bg-[var(--surface)] rounded" />
      <div className="h-4 w-40 bg-[var(--surface)] rounded" />
      <div className="h-[1px] bg-[var(--border)] my-6" />
      <div className="space-y-3">
        <div className="h-4 w-full bg-[var(--surface)] rounded" />
        <div className="h-4 w-11/12 bg-[var(--surface)] rounded" />
        <div className="h-4 w-4/5 bg-[var(--surface)] rounded" />
        <div className="h-28 w-full bg-[var(--surface)] rounded my-4" />
        <div className="h-4 w-full bg-[var(--surface)] rounded" />
        <div className="h-4 w-3/4 bg-[var(--surface)] rounded" />
      </div>
    </div>
  );
}
