import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { useFirebase } from '../contexts/FirebaseContext.tsx';
import { useSiteData } from '../contexts/SiteDataContext.tsx';
import { trackPageView } from '../services/tracking.ts';
import { safeHref, safeImageSrc } from '../utils/safeUrl.ts';
import { CommandPalette } from './CommandPalette.tsx';
import { ReadingProgress } from './ReadingProgress.tsx';

function readInitialDark(): boolean {
  if (typeof document !== 'undefined') {
    return document.documentElement.classList.contains('dark');
  }
  return false;
}

function SunIcon() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2" />
      <path d="M12 20v2" />
      <path d="m4.93 4.93 1.41 1.41" />
      <path d="m17.66 17.66 1.41 1.41" />
      <path d="M2 12h2" />
      <path d="M20 12h2" />
      <path d="m6.34 17.66-1.41 1.41" />
      <path d="m19.07 4.93-1.41 1.41" />
    </svg>
  );
}

function MoonIcon() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
    </svg>
  );
}

function PersonIcon() {
  return (
    <svg
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" />
      <circle cx="12" cy="7" r="4" />
    </svg>
  );
}

type HeaderStage = 'expanded' | 'compacted' | 'hidden';

const NAV_ITEMS = [
  { to: '/writing', label: 'Writing' },
  { to: '/work', label: 'Work' },
  { to: '/about', label: 'About' },
] as const;

interface LayoutConfig {
  wideContainer: boolean;
  showProgress: boolean;
}

const LayoutConfigContext = createContext<{
  setConfig: (next: LayoutConfig) => void;
} | null>(null);

export function AppShell({ children }: { children: ReactNode }) {
  const { siteContent } = useSiteData();
  const { user, authReady, isAdmin, openSignInSheet, signOutUser } = useFirebase();
  const prefersReducedMotion = useReducedMotion();

  const [config, setConfigState] = useState<LayoutConfig>({
    wideContainer: false,
    showProgress: false,
  });

  const setConfig = useCallback((next: LayoutConfig) => {
    setConfigState((prev) =>
      prev.wideContainer === next.wideContainer && prev.showProgress === next.showProgress
        ? prev
        : next,
    );
  }, []);

  const [isDark, setIsDark] = useState<boolean>(readInitialDark);
  const [isScrolled, setIsScrolled] = useState(false);
  const [headerStage, setHeaderStage] = useState<HeaderStage>('expanded');
  const [isHeaderHovered, setIsHeaderHovered] = useState(false);
  const [showUserMenu, setShowUserMenu] = useState(false);
  const [showCommandPalette, setShowCommandPalette] = useState(false);
  const [tuckOffsetX, setTuckOffsetX] = useState<number>(-180);

  const lastScrollYRef = useRef<number>(0);
  const brandRef = useRef<HTMLAnchorElement | null>(null);
  const navRef = useRef<HTMLElement | null>(null);
  const location = useLocation();
  const navigate = useNavigate();

  // Measure horizontal distance from center nav back into the brand wordmark
  useEffect(() => {
    const measureOffset = () => {
      if (!brandRef.current || !navRef.current) return;
      const brandRect = brandRef.current.getBoundingClientRect();
      const navRect = navRef.current.getBoundingClientRect();
      const targetX = brandRect.left + Math.min(brandRect.width * 0.55, 110);
      const navCenterX = navRect.left + navRect.width / 2;
      const delta = Math.round(targetX - navCenterX);
      setTuckOffsetX(delta < -20 ? delta : -140);
    };

    measureOffset();
    window.addEventListener('resize', measureOffset, { passive: true });
    return () => window.removeEventListener('resize', measureOffset);
  }, [siteContent.siteName, config.wideContainer]);

  // Smoothly scroll to top OR to hash anchor (e.g. /about#contact) without focusing input
  useEffect(() => {
    setHeaderStage('expanded');
    setIsHeaderHovered(false);
    setShowUserMenu(false);

    if (location.hash) {
      const targetId = location.hash.slice(1);
      let attempts = 0;
      const tryScrollToHash = () => {
        const targetEl = document.getElementById(targetId);
        if (targetEl) {
          const y = targetEl.getBoundingClientRect().top + window.scrollY - 76;
          window.scrollTo({ top: Math.max(0, y), behavior: 'smooth' });
          lastScrollYRef.current = Math.max(0, y);
          return;
        }
        attempts += 1;
        if (attempts < 10) {
          window.requestAnimationFrame(tryScrollToHash);
        }
      };
      const timer = window.setTimeout(() => {
        window.requestAnimationFrame(tryScrollToHash);
      }, 60);
      return () => window.clearTimeout(timer);
    }

    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
    lastScrollYRef.current = 0;
    setIsScrolled(false);
  }, [location.pathname, location.hash]);

  // Record visitor and pageView counts for public routes once auth settles
  useEffect(() => {
    if (!authReady || location.pathname.startsWith('/admin')) return;
    const timer = window.setTimeout(() => {
      trackPageView();
    }, 350);
    return () => window.clearTimeout(timer);
  }, [authReady, location.pathname]);

  useEffect(() => {
    const handleWindowClick = () => setShowUserMenu(false);
    window.addEventListener('click', handleWindowClick);
    return () => window.removeEventListener('click', handleWindowClick);
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setShowUserMenu(false);
        setShowCommandPalette((v) => !v);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        navigate('/admin');
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [navigate]);

  // GPU-only scroll choreography with touch/jitter hysteresis
  useEffect(() => {
    let rafId = 0;

    const handleScroll = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        const doc = document.documentElement;
        const maxScroll = Math.max(0, doc.scrollHeight - window.innerHeight);
        const currentY = Math.min(maxScroll, Math.max(0, window.scrollY || doc.scrollTop || 0));
        const lastY = lastScrollYRef.current;
        const delta = currentY - lastY;
        const hideThreshold =
          maxScroll < 120 ? 9999 : Math.min(160, Math.max(88, Math.round(maxScroll * 0.35)));

        setIsScrolled(currentY > 10);

        if (currentY <= 24) {
          setHeaderStage('expanded');
        } else if (delta > 4) {
          setShowUserMenu(false);
          setIsHeaderHovered(false);
          if (currentY >= hideThreshold) {
            setHeaderStage('hidden');
          } else {
            setHeaderStage('compacted');
          }
        } else if (delta < -8 && currentY < maxScroll - 12) {
          setHeaderStage('expanded');
        }

        lastScrollYRef.current = currentY;
      });
    };

    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', handleScroll);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, []);

  const toggleTheme = () => {
    const next = !isDark;
    const root = document.documentElement;
    root.classList.add('theme-transition');
    setIsDark(next);
    root.classList.toggle('dark', next);
    window.setTimeout(() => {
      root.classList.remove('theme-transition');
    }, 260);
    try {
      window.localStorage.setItem('pc-theme', next ? 'dark' : 'light');
    } catch {}
  };

  const containerMaxWidth = config.wideContainer ? 'max-w-[1380px]' : 'max-w-[1140px]';

  const effectiveStage: HeaderStage =
    headerStage === 'compacted' && isHeaderHovered ? 'expanded' : headerStage;
  const tabsTucked = effectiveStage !== 'expanded';
  const isCompacted = effectiveStage === 'compacted';
  const isHidden = effectiveStage === 'hidden';

  const springTransition = prefersReducedMotion
    ? { duration: 0.01 }
    : { type: 'spring' as const, stiffness: 360, damping: 32, mass: 0.78 };

  return (
    <LayoutConfigContext.Provider value={{ setConfig }}>
      <div className="min-h-dvh flex flex-col bg-[var(--bg)] text-[var(--fg)]">
        <ReadingProgress active={config.showProgress} />

        <motion.header
          onMouseEnter={() => {
            if (headerStage === 'compacted') setIsHeaderHovered(true);
          }}
          onMouseLeave={() => setIsHeaderHovered(false)}
          initial={false}
          animate={{
            y: isHidden ? -68 : 0,
            opacity: isHidden ? 0 : 1,
          }}
          transition={
            prefersReducedMotion
              ? { duration: 0.01 }
              : { type: 'spring', stiffness: 340, damping: 34, mass: 0.8 }
          }
          className={`fixed top-0 left-0 right-0 z-40 overflow-x-clip bg-[var(--bg)]/92 backdrop-blur-md border-b border-[var(--border)] ${
            isHidden ? 'pointer-events-none' : 'pointer-events-auto'
          } ${isScrolled ? 'shadow-xs' : ''}`}
        >
          <div
            className={`h-[56px] w-full ${containerMaxWidth} mx-auto px-4 sm:px-8 lg:px-10 flex items-center justify-between md:grid md:grid-cols-[1fr_auto_1fr] gap-2 sm:gap-4`}
          >
            {/* Left: Clean Editorial Wordmark */}
            <motion.div
              initial={false}
              animate={{
                scale: isCompacted ? 0.94 : 1,
              }}
              transition={springTransition}
              style={{ transformOrigin: 'left center' }}
              className="flex items-center md:justify-self-start min-w-0 relative z-20"
            >
              <Link
                ref={brandRef}
                to="/"
                className={`inline-flex items-center font-serif text-[16.5px] sm:text-[19px] md:text-[21px] font-medium tracking-tight whitespace-nowrap shrink-0 transition-colors ${
                  location.pathname === '/'
                    ? 'text-[var(--accent)]'
                    : 'text-[var(--fg)] hover:text-[var(--accent)]'
                }`}
              >
                <span>{siteContent.siteName}</span>
              </Link>
            </motion.div>

            {/* Center: Primary Nav Tabs */}
            <nav
              ref={navRef}
              aria-label="Primary"
              className={`flex items-center justify-center gap-3 sm:gap-6 md:gap-8 shrink-0 md:justify-self-center relative z-10 ${
                tabsTucked ? 'pointer-events-none' : 'pointer-events-auto'
              }`}
            >
              {NAV_ITEMS.map((item, idx) => {
                const delay = prefersReducedMotion
                  ? 0
                  : tabsTucked
                    ? (NAV_ITEMS.length - 1 - idx) * 0.025
                    : idx * 0.025;

                return (
                  <motion.div
                    key={item.to}
                    initial={false}
                    animate={{
                      x: tabsTucked ? tuckOffsetX : 0,
                      scale: tabsTucked ? 0.78 : 1,
                      opacity: tabsTucked ? 0 : 1,
                    }}
                    transition={
                      prefersReducedMotion
                        ? { duration: 0.01 }
                        : {
                            type: 'spring',
                            stiffness: 380,
                            damping: 32,
                            mass: 0.74,
                            delay,
                          }
                    }
                  >
                    <NavLink
                      to={item.to}
                      tabIndex={tabsTucked ? -1 : 0}
                      className={({ isActive }) =>
                        [
                          'whitespace-nowrap shrink-0 text-[13.5px] sm:text-[14.5px] md:text-[15px] font-sans transition-colors duration-150 relative py-1 block',
                          isActive
                            ? 'text-[var(--accent)] font-medium'
                            : 'text-[var(--muted)] hover:text-[var(--fg)]',
                        ].join(' ')
                      }
                    >
                      {({ isActive }) => (
                        <>
                          <span>{item.label}</span>
                          {isActive && (
                            <motion.span
                              layoutId="nav-active-underline"
                              transition={
                                prefersReducedMotion
                                  ? { duration: 0.01 }
                                  : { type: 'spring', stiffness: 420, damping: 36 }
                              }
                              className="absolute bottom-0 left-0 right-0 h-[2px] bg-[var(--accent)]"
                            />
                          )}
                        </>
                      )}
                    </NavLink>
                  </motion.div>
                );
              })}
            </nav>

            {/* Right: Account / Person Icon Menu */}
            <motion.div
              initial={false}
              animate={{ scale: isCompacted ? 0.92 : 1 }}
              transition={springTransition}
              style={{ transformOrigin: 'right center' }}
              className="flex items-center justify-end md:justify-self-end shrink-0 relative z-20"
            >
              <div className="relative" onClick={(e) => e.stopPropagation()}>
                <button
                  type="button"
                  onClick={() => setShowUserMenu((v) => !v)}
                  aria-label="Account menu"
                  className="cursor-pointer relative w-8 h-8 sm:w-9 sm:h-9 rounded-full border border-[var(--border)] overflow-hidden flex items-center justify-center bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--fg)] hover:border-[var(--border-strong)] transition-all shadow-2xs active:scale-95"
                >
                  {user ? (
                    safeImageSrc(user.photoURL) ? (
                      <img
                        src={safeImageSrc(user.photoURL)}
                        alt={user.displayName || 'Avatar'}
                        loading="lazy"
                        decoding="async"
                        className="w-full h-full object-cover"
                        referrerPolicy="no-referrer"
                      />
                    ) : (
                      <span className="font-mono text-[11px] font-bold text-[var(--accent)]">
                        {(user.displayName || 'U').slice(0, 2).toUpperCase()}
                      </span>
                    )
                  ) : (
                    <PersonIcon />
                  )}
                </button>

                <AnimatePresence>
                  {showUserMenu && (
                    <motion.div
                      initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.95, y: -4 }}
                      animate={prefersReducedMotion ? { opacity: 1 } : { opacity: 1, scale: 1, y: 0 }}
                      exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.96, y: -4 }}
                      transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                      style={{ transformOrigin: 'top right' }}
                      className="absolute right-0 top-full mt-2 z-50 w-56 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-1.5 shadow-xl font-sans text-[13px] space-y-1"
                    >
                      {user ? (
                        <div className="px-3 py-2 border-b border-[var(--border)]">
                          <p className="font-medium text-[var(--fg)] truncate">
                            {user.displayName || 'Visitor'}
                          </p>
                          <p className="font-mono text-[11px] text-[var(--muted)] truncate">
                            Signed in with Google
                          </p>
                        </div>
                      ) : (
                        <div className="px-3 py-2.5 border-b border-[var(--border)] space-y-2">
                          <button
                            type="button"
                            onClick={() => {
                              setShowUserMenu(false);
                              openSignInSheet();
                            }}
                            className="cursor-pointer w-full py-2 px-3 rounded-md bg-[var(--accent)] text-[var(--accent-fg)] font-medium hover:opacity-90 transition-opacity flex items-center justify-center gap-2"
                          >
                            Sign in with Google
                          </button>
                        </div>
                      )}

                      <button
                        type="button"
                        onClick={() => {
                          setShowUserMenu(false);
                          setShowCommandPalette(true);
                        }}
                        className="cursor-pointer w-full text-left px-3 py-2 rounded-md text-[var(--fg)] hover:bg-[var(--bg)] flex items-center justify-between transition-colors"
                      >
                        <span className="flex items-center gap-2">
                          <svg
                            width="14"
                            height="14"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="1.75"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            aria-hidden="true"
                          >
                            <circle cx="11" cy="11" r="8" />
                            <path d="m21 21-4.3-4.3" />
                          </svg>
                          <span>Quick Search</span>
                        </span>
                        <span className="font-mono text-[11px] text-[var(--muted)]">
                          ⌘K
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          toggleTheme();
                        }}
                        className="cursor-pointer w-full text-left px-3 py-2 rounded-md text-[var(--fg)] hover:bg-[var(--bg)] flex items-center justify-between transition-colors"
                      >
                        <span className="flex items-center gap-2">
                          {isDark ? <SunIcon /> : <MoonIcon />}
                          <span>Theme</span>
                        </span>
                        <span className="font-mono text-[11px] text-[var(--muted)]">
                          {isDark ? 'Dark' : 'Light'}
                        </span>
                      </button>

                      {user && isAdmin && (
                        <Link
                          to="/admin"
                          onClick={() => setShowUserMenu(false)}
                          className="w-full text-left px-3 py-2 rounded-md text-[var(--fg)] hover:bg-[var(--bg)] flex items-center transition-colors"
                        >
                          Admin Studio
                        </Link>
                      )}

                      {user && (
                        <button
                          type="button"
                          onClick={() => {
                            setShowUserMenu(false);
                            void signOutUser();
                          }}
                          className="cursor-pointer w-full text-left px-3 py-2 rounded-md text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 flex items-center transition-colors"
                        >
                          Sign out
                        </button>
                      )}
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            </motion.div>
          </div>
        </motion.header>

        {/* Spacer matching fixed header height */}
        <div className="h-[56px]" />

        <main className={`flex-1 w-full mx-auto px-4 sm:px-8 lg:px-10 py-6 sm:py-10 ${containerMaxWidth}`}>
          <motion.div
            key={location.pathname}
            initial={prefersReducedMotion ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
          >
            {children}
          </motion.div>
        </main>

        <footer className="w-full border-t border-[var(--border)]">
          <div
            className={`w-full ${containerMaxWidth} mx-auto px-4 sm:px-8 lg:px-10 py-4 sm:py-5 text-[12.5px] text-[var(--muted)] font-sans flex flex-col sm:flex-row sm:items-center justify-between gap-3`}
          >
            <p className="w-full sm:w-auto flex items-center justify-between sm:justify-start gap-2 select-none">
              <span>
                © {new Date().getFullYear()} {siteContent.siteName}
              </span>
              {siteContent.location && (
                <>
                  <span className="hidden sm:inline" aria-hidden="true">
                    ·
                  </span>
                  <span>{siteContent.location}</span>
                </>
              )}
            </p>

            <div className="w-full sm:w-auto flex flex-wrap items-center justify-between sm:justify-end gap-x-5 gap-y-1.5 font-mono text-[12px]">
              {siteContent.githubUrl && (
                <a
                  href={safeHref(siteContent.githubUrl)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="hover:text-[var(--accent)] transition-colors underline underline-offset-3"
                >
                  GitHub
                </a>
              )}
              {siteContent.linkedinUrl && (
                <a
                  href={safeHref(siteContent.linkedinUrl)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="hover:text-[var(--accent)] transition-colors underline underline-offset-3"
                >
                  LinkedIn
                </a>
              )}
              {siteContent.email && (
                <a
                  href={safeHref(`mailto:${siteContent.email}`)}
                  className="hover:text-[var(--accent)] transition-colors underline underline-offset-3"
                >
                  Email
                </a>
              )}
              {siteContent.resumeUrl && (
                <a
                  href={safeHref(siteContent.resumeUrl)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="hover:text-[var(--accent)] transition-colors underline underline-offset-3"
                >
                  Resume
                </a>
              )}
              <a
                href="/rss.xml"
                target="_blank"
                rel="noopener noreferrer"
                className="hover:text-[var(--accent)] transition-colors underline underline-offset-3"
              >
                RSS
              </a>
              <button
                type="button"
                onClick={() => setShowCommandPalette(true)}
                className="cursor-pointer hover:text-[var(--accent)] transition-colors underline underline-offset-3"
              >
                Search ⌘K
              </button>
            </div>
          </div>
        </footer>

        <CommandPalette
          open={showCommandPalette}
          onClose={() => setShowCommandPalette(false)}
          isDark={isDark}
          onToggleTheme={toggleTheme}
        />
      </div>
    </LayoutConfigContext.Provider>
  );
}

interface LayoutProps {
  children: ReactNode;
  wideContainer?: boolean;
  showProgress?: boolean;
}

export function Layout({ children, wideContainer = false, showProgress = false }: LayoutProps) {
  const ctx = useContext(LayoutConfigContext);

  useLayoutEffect(() => {
    if (!ctx) return;
    ctx.setConfig({ wideContainer, showProgress });
  }, [ctx, wideContainer, showProgress]);

  return <>{children}</>;
}
