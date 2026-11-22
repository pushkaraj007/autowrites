import { useState } from 'react';
import type { TocHeading } from '../utils/markdown.ts';

interface CollapsibleTocProps {
  headings: TocHeading[];
  className?: string;
  defaultExpanded?: boolean;
}

export function CollapsibleToc({
  headings,
  className = '',
  defaultExpanded = false,
}: CollapsibleTocProps) {
  const [isOpen, setIsOpen] = useState(defaultExpanded);

  if (!headings || headings.length === 0) return null;

  const handleHeadingClick = (e: React.MouseEvent<HTMLAnchorElement>, id: string) => {
    const target = document.getElementById(id);
    if (!target) return;
    e.preventDefault();
    target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    window.history.replaceState(null, '', `#${id}`);
  };

  return (
    <nav
      aria-label="Table of Contents"
      className={`border border-[var(--border)] bg-[var(--surface)] p-3 sm:p-4 shadow-xs ${className}`}
      style={{ borderRadius: '6px' }}
    >
      <button
        type="button"
        onClick={() => setIsOpen((prev) => !prev)}
        aria-expanded={isOpen}
        className="w-full flex items-center justify-between gap-3 text-left cursor-pointer group"
      >
        <span className="font-mono text-[12px] uppercase tracking-wider font-medium text-[var(--fg)] group-hover:text-[var(--accent)] flex items-center gap-2">
          <span>Index</span>
          <span className="font-mono text-[11px] text-[var(--muted)] font-normal">
            ({headings.length} sections)
          </span>
        </span>
        <span className="font-mono text-[11px] text-[var(--accent)] group-hover:underline">
          {isOpen ? 'Collapse ▴' : 'Expand ▾'}
        </span>
      </button>

      {isOpen && (
        <ul className="mt-3 pt-3 border-t border-[var(--border)] space-y-1.5 font-sans text-[13.5px]">
          {headings.map((h) => (
            <li
              key={h.id}
              style={{ paddingLeft: `${Math.max(0, h.level - 2) * 12}px` }}
            >
              <a
                href={`#${h.id}`}
                onClick={(e) => handleHeadingClick(e, h.id)}
                className="block py-1 pl-2 border-l-2 border-[var(--border)] hover:border-[var(--accent)] text-[var(--muted)] hover:text-[var(--accent)] transition-colors line-clamp-2"
              >
                {h.text}
              </a>
            </li>
          ))}
        </ul>
      )}
    </nav>
  );
}
