interface PaginationProps {
  currentPage: number;
  totalItems: number;
  pageSize?: number;
  itemLabel?: string;
  onPageChange: (page: number) => void;
}

export function Pagination({
  currentPage,
  totalItems,
  pageSize = 10,
  itemLabel = 'items',
  onPageChange,
}: PaginationProps) {
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  if (totalItems === 0 || totalPages <= 1) {
    return null;
  }

  const safePage = Math.min(Math.max(1, currentPage), totalPages);
  const startItem = (safePage - 1) * pageSize + 1;
  const endItem = Math.min(totalItems, safePage * pageSize);

  // Build compact page list with ellipsis markers (-1)
  const pages: number[] = [];
  if (totalPages <= 7) {
    for (let i = 1; i <= totalPages; i++) pages.push(i);
  } else {
    pages.push(1);
    if (safePage > 3) pages.push(-1);
    const start = Math.max(2, safePage - 1);
    const end = Math.min(totalPages - 1, safePage + 1);
    for (let i = start; i <= end; i++) pages.push(i);
    if (safePage < totalPages - 2) pages.push(-1);
    pages.push(totalPages);
  }

  return (
    <nav
      aria-label="Pagination"
      className="pt-6 border-t border-[var(--border)] flex flex-col sm:flex-row sm:items-center justify-between gap-3"
    >
      <p className="font-mono text-[11.5px] sm:text-[12px] text-[var(--muted)] tabular-nums text-center sm:text-left">
        Showing {startItem}–{endItem} of {totalItems} {itemLabel}
      </p>

      <div className="flex items-center justify-center sm:justify-end gap-1.5">
        <button
          type="button"
          onClick={() => onPageChange(safePage - 1)}
          disabled={safePage <= 1}
          aria-label="Previous page"
          className="cursor-pointer min-h-[42px] px-3 sm:px-3.5 rounded-md border border-[var(--border)] bg-[var(--surface)] font-sans text-[13px] font-medium text-[var(--fg)] hover:border-[var(--border-strong)] hover:text-[var(--accent)] disabled:opacity-40 disabled:pointer-events-none transition-colors whitespace-nowrap shrink-0"
        >
          ← Previous
        </button>

        <div className="hidden sm:flex items-center gap-1">
          {pages.map((p, idx) =>
            p === -1 ? (
              <span
                key={`ellipsis-${idx}`}
                className="px-1.5 font-mono text-[12px] text-[var(--muted)] select-none"
                aria-hidden="true"
              >
                …
              </span>
            ) : (
              <button
                key={p}
                type="button"
                onClick={() => onPageChange(p)}
                aria-current={p === safePage ? 'page' : undefined}
                aria-label={`Page ${p}`}
                className={`cursor-pointer min-w-[40px] min-h-[42px] px-2 rounded-md border font-mono text-[12.5px] tabular-nums transition-colors ${
                  p === safePage
                    ? 'bg-[var(--fg)] text-[var(--bg)] border-[var(--fg)] font-semibold'
                    : 'bg-[var(--surface)] text-[var(--muted)] border-[var(--border)] hover:text-[var(--fg)] hover:border-[var(--border-strong)]'
                }`}
              >
                {p}
              </button>
            ),
          )}
        </div>

        <span className="sm:hidden font-mono text-[12px] text-[var(--muted)] px-2 tabular-nums">
          {safePage} / {totalPages}
        </span>

        <button
          type="button"
          onClick={() => onPageChange(safePage + 1)}
          disabled={safePage >= totalPages}
          aria-label="Next page"
          className="cursor-pointer min-h-[42px] px-3 sm:px-3.5 rounded-md border border-[var(--border)] bg-[var(--surface)] font-sans text-[13px] font-medium text-[var(--fg)] hover:border-[var(--border-strong)] hover:text-[var(--accent)] disabled:opacity-40 disabled:pointer-events-none transition-colors whitespace-nowrap shrink-0"
        >
          Next →
        </button>
      </div>
    </nav>
  );
}
