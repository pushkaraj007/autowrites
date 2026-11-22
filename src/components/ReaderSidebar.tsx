import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import type { TocHeading } from '../utils/markdown.ts';

interface ReaderSidebarProps {
  label: string;
  metaText: string;
  headings: TocHeading[];
}

export function ReaderSidebar({
  label,
  metaText,
  headings,
}: ReaderSidebarProps) {
  const prefersReducedMotion = useReducedMotion();
  const [activeId, setActiveId] = useState<string>(headings[0]?.id || '');
  const [scrollPct, setScrollPct] = useState<number>(0);
  const [indexOpen, setIndexOpen] = useState<boolean>(true);
  const asideRef = useRef<HTMLElement | null>(null);
  const linkRefs = useRef<Map<string, HTMLAnchorElement>>(new Map());

  useEffect(() => {
    setActiveId(headings[0]?.id || '');
  }, [headings]);

  useEffect(() => {
    let rafId = 0;

    const updateScroll = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        const doc = document.documentElement;
        const scrollable = doc.scrollHeight - window.innerHeight;
        if (scrollable <= 20) {
          setScrollPct(0);
        } else {
          const scrollTop = window.scrollY || doc.scrollTop || 0;
          setScrollPct(Math.round(Math.min(1, Math.max(0, scrollTop / scrollable)) * 100));
        }

        if (headings.length === 0) return;
        const offset = 120;
        let current = headings[0].id;
        for (const h of headings) {
          const el = document.getElementById(h.id);
          if (el) {
            const top = el.getBoundingClientRect().top;
            if (top <= offset) {
              current = h.id;
            }
          }
        }
        setActiveId((prev) => (prev === current ? prev : current));
      });
    };

    updateScroll();
    window.addEventListener('scroll', updateScroll, { passive: true });
    window.addEventListener('resize', updateScroll, { passive: true });

    const resizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => updateScroll())
        : null;
    if (resizeObserver && document.body) {
      resizeObserver.observe(document.body);
    }

    return () => {
      window.removeEventListener('scroll', updateScroll);
      window.removeEventListener('resize', updateScroll);
      if (resizeObserver) resizeObserver.disconnect();
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [headings]);

  // Keep active ToC item scrolled into view inside the sidebar container if long
  useEffect(() => {
    if (!indexOpen || !activeId || !asideRef.current) return;
    const activeLink = linkRefs.current.get(activeId);
    const container = asideRef.current;
    if (!activeLink) return;

    const cRect = container.getBoundingClientRect();
    const lRect = activeLink.getBoundingClientRect();
    if (lRect.top < cRect.top + 48 || lRect.bottom > cRect.bottom - 24) {
      activeLink.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }, [activeId, indexOpen]);

  const handleHeadingClick = (e: React.MouseEvent<HTMLAnchorElement>, id: string) => {
    const target = document.getElementById(id);
    if (!target) return;
    e.preventDefault();
    setActiveId(id);
    const y = target.getBoundingClientRect().top + window.scrollY - 76;
    window.scrollTo({ top: Math.max(0, y), behavior: 'smooth' });
    window.history.replaceState(null, '', `#${id}`);
  };

  return (
    <aside
      ref={asideRef}
      aria-label="Article legend and navigation"
      className="hidden lg:flex flex-col gap-5 sticky top-[76px] max-h-[calc(100vh-96px)] overflow-y-auto sidebar-scroll border-l border-[var(--border)] pl-6 pr-2 py-1"
    >
      {/* Metadata & compact reading progress */}
      <div className="space-y-2.5 shrink-0">
        <div className="flex items-center justify-between gap-2">
          <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--muted)]">
            {label}
          </span>
          <span className="font-mono text-[11px] tabular-nums text-[var(--accent)] font-medium">
            {scrollPct}%
          </span>
        </div>

        <p className="font-mono text-[12.5px] text-[var(--fg)] leading-relaxed">
          {metaText}
        </p>

        <div className="w-full h-[3px] bg-[var(--border)] overflow-hidden rounded-full">
          <div
            className="h-full bg-[var(--accent)] origin-left will-change-transform"
            style={{
              transform: `scaleX(${scrollPct / 100})`,
              transition: 'transform 120ms cubic-bezier(0.22, 1, 0.36, 1)',
            }}
          />
        </div>
      </div>

      {/* Collapsible Index / Table of Contents */}
      {headings.length > 0 && (
        <nav
          aria-label="Table of contents"
          className="pt-4 border-t border-[var(--border)]"
        >
          <button
            type="button"
            onClick={() => setIndexOpen((o) => !o)}
            aria-expanded={indexOpen}
            className="cursor-pointer w-full flex items-center justify-between gap-2 py-1 text-left group"
          >
            <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--muted)] group-hover:text-[var(--fg)] transition-colors">
              Index ({headings.length})
            </span>
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              className={`text-[var(--muted)] group-hover:text-[var(--fg)] transition-transform duration-200 ${
                indexOpen ? 'rotate-180' : 'rotate-0'
              }`}
            >
              <path d="m6 9 6 6 6-6" />
            </svg>
          </button>

          <AnimatePresence initial={false}>
            {indexOpen && (
              <motion.ul
                initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, height: 0 }}
                animate={prefersReducedMotion ? { opacity: 1 } : { opacity: 1, height: 'auto' }}
                exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, height: 0 }}
                transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
                className="overflow-hidden space-y-1 pt-2 font-sans text-[13px]"
              >
                {headings.map((h) => {
                  const isActive = activeId === h.id;
                  return (
                    <li
                      key={h.id}
                      style={{ paddingLeft: `${Math.max(0, h.level - 2) * 10}px` }}
                    >
                      <a
                        ref={(el) => {
                          if (el) linkRefs.current.set(h.id, el);
                          else linkRefs.current.delete(h.id);
                        }}
                        href={`#${h.id}`}
                        onClick={(e) => handleHeadingClick(e, h.id)}
                        className={`block py-1 pl-2.5 border-l-2 transition-colors line-clamp-2 ${
                          isActive
                            ? 'border-[var(--accent)] text-[var(--accent)] font-medium'
                            : 'border-transparent text-[var(--muted)] hover:text-[var(--fg)] hover:border-[var(--border)]'
                        }`}
                      >
                        {h.text}
                      </a>
                    </li>
                  );
                })}
              </motion.ul>
            )}
          </AnimatePresence>
        </nav>
      )}

      {/* Quick Back-to-Top Control */}
      {scrollPct > 12 && (
        <div className="pt-3 border-t border-[var(--border)] shrink-0">
          <button
            type="button"
            onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
            className="cursor-pointer font-mono text-[11.5px] text-[var(--muted)] hover:text-[var(--accent)] transition-colors flex items-center gap-1.5 py-1"
          >
            <span>↑</span>
            <span>Back to top</span>
          </button>
        </div>
      )}
    </aside>
  );
}
