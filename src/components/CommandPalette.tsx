import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  ArrowRight,
  Briefcase,
  Compass,
  FileText,
  Mail,
  Moon,
  Rss,
  Search,
  Sun,
} from 'lucide-react';
import { useSiteData } from '../contexts/SiteDataContext.tsx';
import { formatDate } from '../utils/markdown.ts';

interface CommandItem {
  id: string;
  section: 'Writing' | 'Work' | 'Navigate';
  title: string;
  subtitle?: string;
  keywords: string;
  action: () => void;
  icon: 'post' | 'project' | 'nav' | 'mail' | 'rss' | 'theme';
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  isDark: boolean;
  onToggleTheme: () => void;
}

export function CommandPalette({
  open,
  onClose,
  isDark,
  onToggleTheme,
}: CommandPaletteProps) {
  const navigate = useNavigate();
  const prefersReducedMotion = useReducedMotion();
  const { posts, projects, siteContent } = useSiteData();
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) {
      setQuery('');
      setActiveIndex(0);
      return;
    }
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 20);
    return () => window.clearTimeout(timer);
  }, [open]);

  // Lock body scroll when open
  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [open]);

  const allItems = useMemo<CommandItem[]>(() => {
    const postItems: CommandItem[] = posts.map((post) => ({
      id: `post-${post.id}`,
      section: 'Writing',
      title: post.title,
      subtitle: `${post.publishedAt ? formatDate(post.publishedAt) : 'Draft'}${post.tags.length ? ` · ${post.tags.slice(0, 3).join(', ')}` : ''}`,
      keywords: `${post.title} ${post.summary} ${post.tags.join(' ')}`,
      icon: 'post',
      action: () => {
        onClose();
        navigate(`/writing/${post.slug}`, { state: { previewPost: post } });
      },
    }));

    const projectItems: CommandItem[] = projects.map((proj) => ({
      id: `project-${proj.id}`,
      section: 'Work',
      title: proj.title,
      subtitle: proj.stack.slice(0, 4).join(' · ') || proj.oneLiner,
      keywords: `${proj.title} ${proj.oneLiner} ${proj.stack.join(' ')}`,
      icon: 'project',
      action: () => {
        onClose();
        navigate(`/work/${proj.slug}`, { state: { previewProject: proj } });
      },
    }));

    const navItems: CommandItem[] = [
      {
        id: 'nav-home',
        section: 'Navigate',
        title: 'Home',
        subtitle: 'Recent writing and work overview',
        keywords: 'home index start',
        icon: 'nav',
        action: () => {
          onClose();
          navigate('/');
        },
      },
      {
        id: 'nav-writing',
        section: 'Navigate',
        title: 'All Writing',
        subtitle: `${posts.length} published essays and notes`,
        keywords: 'writing blog posts essays articles',
        icon: 'nav',
        action: () => {
          onClose();
          navigate('/writing');
        },
      },
      {
        id: 'nav-work',
        section: 'Navigate',
        title: 'All Work',
        subtitle: `${projects.length} engineering case studies`,
        keywords: 'work projects portfolio case studies',
        icon: 'nav',
        action: () => {
          onClose();
          navigate('/work');
        },
      },
      {
        id: 'nav-about',
        section: 'Navigate',
        title: 'About & Career Timeline',
        subtitle: 'Background, experience, and core stack',
        keywords: 'about bio career timeline experience skills resume',
        icon: 'nav',
        action: () => {
          onClose();
          navigate('/about');
        },
      },
      {
        id: 'nav-contact',
        section: 'Navigate',
        title: 'Contact Me',
        subtitle: 'Jump to the contact form on About',
        keywords: 'contact email message reach out',
        icon: 'mail',
        action: () => {
          onClose();
          navigate('/about#contact');
        },
      },
      ...(siteContent.resumeUrl
        ? [
            {
              id: 'nav-resume',
              section: 'Navigate' as const,
              title: 'Resume PDF',
              subtitle: 'Open resume in a new tab',
              keywords: 'resume cv pdf download',
              icon: 'post' as const,
              action: () => {
                onClose();
                window.open(siteContent.resumeUrl, '_blank', 'noopener,noreferrer');
              },
            },
          ]
        : []),
      {
        id: 'nav-rss',
        section: 'Navigate',
        title: 'RSS Feed',
        subtitle: 'Subscribe via /rss.xml',
        keywords: 'rss feed xml subscribe atom',
        icon: 'rss',
        action: () => {
          onClose();
          window.open('/rss.xml', '_blank', 'noopener,noreferrer');
        },
      },
      {
        id: 'action-theme',
        section: 'Navigate',
        title: isDark ? 'Switch to Light Mode' : 'Switch to Dark Mode',
        subtitle: `Currently ${isDark ? 'Dark' : 'Light'} theme`,
        keywords: 'theme dark light appearance mode toggle',
        icon: 'theme',
        action: () => {
          onToggleTheme();
          onClose();
        },
      },
    ];

    return [...postItems, ...projectItems, ...navItems];
  }, [posts, projects, siteContent.resumeUrl, isDark, onToggleTheme, onClose, navigate]);

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return allItems;
    const terms = q.split(/\s+/).filter(Boolean);
    return allItems.filter((item) => {
      const haystack = `${item.title} ${item.subtitle || ''} ${item.keywords}`.toLowerCase();
      return terms.every((term) => haystack.includes(term));
    });
  }, [allItems, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const activeEl = listRef.current?.querySelector<HTMLElement>(
      `[data-cmd-index="${activeIndex}"]`,
    );
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, open]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((prev) => (filteredItems.length === 0 ? 0 : (prev + 1) % filteredItems.length));
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((prev) =>
        filteredItems.length === 0
          ? 0
          : (prev - 1 + filteredItems.length) % filteredItems.length,
      );
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      const target = filteredItems[activeIndex];
      if (target) target.action();
    }
  };

  const renderIcon = (icon: CommandItem['icon']) => {
    const cls = 'w-4 h-4 text-[var(--muted)] shrink-0';
    switch (icon) {
      case 'post':
        return <FileText className={cls} aria-hidden="true" />;
      case 'project':
        return <Briefcase className={cls} aria-hidden="true" />;
      case 'mail':
        return <Mail className={cls} aria-hidden="true" />;
      case 'rss':
        return <Rss className={cls} aria-hidden="true" />;
      case 'theme':
        return isDark ? (
          <Sun className={cls} aria-hidden="true" />
        ) : (
          <Moon className={cls} aria-hidden="true" />
        );
      default:
        return <Compass className={cls} aria-hidden="true" />;
    }
  };

  if (typeof document === 'undefined') return null;

  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          role="dialog"
          aria-modal="true"
          aria-label="Quick search and command palette"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: prefersReducedMotion ? 0.01 : 0.16 }}
          onClick={onClose}
          className="fixed inset-0 z-50 flex items-start justify-center pt-[10vh] sm:pt-[14vh] px-4 bg-black/50 backdrop-blur-[2px]"
        >
          <motion.div
            initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.97, y: -6 }}
            animate={prefersReducedMotion ? { opacity: 1 } : { opacity: 1, scale: 1, y: 0 }}
            exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.98, y: -4 }}
            transition={{ duration: prefersReducedMotion ? 0.01 : 0.18, ease: [0.22, 1, 0.36, 1] }}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={handleKeyDown}
            className="w-full max-w-[600px] rounded-xl border border-[var(--border)] bg-[var(--surface)] shadow-2xl overflow-hidden flex flex-col max-h-[72vh]"
          >
            {/* Search Header */}
            <div className="flex items-center gap-3 px-4 py-3 border-b border-[var(--border)]">
              <Search className="w-4 h-4 text-[var(--muted)] shrink-0" aria-hidden="true" />
              <input
                ref={inputRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search posts, projects, or jump to a section…"
                aria-label="Search site"
                className="flex-1 bg-transparent font-sans text-[14.5px] text-[var(--fg)] placeholder:text-[var(--muted)]/70 focus:outline-none"
              />
              <button
                type="button"
                onClick={onClose}
                className="cursor-pointer font-mono text-[11px] px-2 py-0.5 rounded border border-[var(--border)] text-[var(--muted)] hover:text-[var(--fg)]"
              >
                ESC
              </button>
            </div>

            {/* Results */}
            <div ref={listRef} className="overflow-y-auto sidebar-scroll p-2 space-y-1">
              {filteredItems.length === 0 ? (
                <div className="py-10 text-center font-sans text-[13.5px] text-[var(--muted)]">
                  No matching posts, projects, or actions.
                </div>
              ) : (
                filteredItems.map((item, idx) => {
                  const isActive = idx === activeIndex;
                  const showSectionHeader =
                    idx === 0 || filteredItems[idx - 1].section !== item.section;

                  return (
                    <div key={item.id}>
                      {showSectionHeader && (
                        <div className="px-3 pt-2 pb-1 font-mono text-[10.5px] uppercase tracking-wider text-[var(--muted)]">
                          {item.section}
                        </div>
                      )}
                      <button
                        type="button"
                        data-cmd-index={idx}
                        onMouseEnter={() => setActiveIndex(idx)}
                        onClick={item.action}
                        className={`cursor-pointer w-full text-left px-3 py-2.5 rounded-lg flex items-center justify-between gap-3 transition-colors ${
                          isActive
                            ? 'bg-[var(--bg)] text-[var(--fg)]'
                            : 'text-[var(--fg)] hover:bg-[var(--bg)]/60'
                        }`}
                      >
                        <div className="flex items-start gap-3 min-w-0">
                          <span className="mt-0.5">{renderIcon(item.icon)}</span>
                          <div className="min-w-0">
                            <div
                              className={`font-sans text-[14px] font-medium truncate ${
                                isActive ? 'text-[var(--accent)]' : 'text-[var(--fg)]'
                              }`}
                            >
                              {item.title}
                            </div>
                            {item.subtitle && (
                              <div className="font-mono text-[11.5px] text-[var(--muted)] truncate">
                                {item.subtitle}
                              </div>
                            )}
                          </div>
                        </div>
                        <ArrowRight
                          className={`w-3.5 h-3.5 shrink-0 transition-opacity ${
                            isActive ? 'opacity-100 text-[var(--accent)]' : 'opacity-0'
                          }`}
                          aria-hidden="true"
                        />
                      </button>
                    </div>
                  );
                })
              )}
            </div>

            {/* Footer Hints */}
            <div className="px-4 py-2 border-t border-[var(--border)] bg-[var(--bg)]/60 flex items-center justify-between font-mono text-[11px] text-[var(--muted)]">
              <div className="flex items-center gap-3">
                <span>↑↓ Navigate</span>
                <span>↵ Open</span>
              </div>
              <span>⌘K / Ctrl+K</span>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
}
