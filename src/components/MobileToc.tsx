import { useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import type { TocHeading } from '../utils/markdown.ts';

interface MobileTocProps {
  headings: TocHeading[];
}

export function MobileToc({ headings }: MobileTocProps) {
  const prefersReducedMotion = useReducedMotion();
  const [open, setOpen] = useState(false);

  if (headings.length === 0) return null;

  const handleHeadingClick = (e: React.MouseEvent<HTMLAnchorElement>, id: string) => {
    const target = document.getElementById(id);
    if (!target) return;
    e.preventDefault();
    setOpen(false);
    window.setTimeout(() => {
      const y = target.getBoundingClientRect().top + window.scrollY - 76;
      window.scrollTo({ top: Math.max(0, y), behavior: 'smooth' });
      window.history.replaceState(null, '', `#${id}`);
    }, 80);
  };

  return (
    <div className="lg:hidden mb-6 border border-[var(--border)] bg-[var(--surface)] rounded-lg overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="cursor-pointer w-full flex items-center justify-between gap-3 px-4 py-3 text-left hover:bg-[var(--bg)]/40 transition-colors"
      >
        <span className="font-mono text-[12px] text-[var(--fg)] font-medium">
          Index <span className="text-[var(--muted)] font-normal">({headings.length} sections)</span>
        </span>
        <svg
          width="15"
          height="15"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          className={`text-[var(--muted)] transition-transform duration-200 ${
            open ? 'rotate-180' : 'rotate-0'
          }`}
        >
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>

      <AnimatePresence initial={false}>
        {open && (
          <motion.nav
            aria-label="Mobile table of contents"
            initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, height: 0 }}
            animate={prefersReducedMotion ? { opacity: 1 } : { opacity: 1, height: 'auto' }}
            exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, height: 0 }}
            transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
            className="overflow-hidden border-t border-[var(--border)]"
          >
            <ul className="p-3 space-y-1 font-sans text-[13.5px] max-h-72 overflow-y-auto">
              {headings.map((h) => (
                <li
                  key={h.id}
                  style={{ paddingLeft: `${Math.max(0, h.level - 2) * 12}px` }}
                >
                  <a
                    href={`#${h.id}`}
                    onClick={(e) => handleHeadingClick(e, h.id)}
                    className="block py-1.5 px-2 rounded text-[var(--muted)] hover:text-[var(--accent)] hover:bg-[var(--bg)]/60 transition-colors"
                  >
                    {h.text}
                  </a>
                </li>
              ))}
            </ul>
          </motion.nav>
        )}
      </AnimatePresence>
    </div>
  );
}
