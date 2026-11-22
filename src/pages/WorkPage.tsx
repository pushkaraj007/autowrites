import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { FadeUp, StaggerGrid, StaggerTile, TileGridSkeleton } from '../components/EditorialMotion.tsx';
import { Layout } from '../components/Layout.tsx';
import { Pagination } from '../components/Pagination.tsx';
import { EngagementBadges } from '../components/social/EngagementBadges.tsx';
import { useSiteData } from '../contexts/SiteDataContext.tsx';
import { navigateWithOrigin } from '../utils/flipTransition.ts';
import { computeReadTime } from '../utils/markdown.ts';
import { compareProjectsByPriority } from '../utils/posts.ts';
import { usePageSeo } from '../utils/seo.ts';
import { formatSeoPageTitle } from '../utils/seoFormatting.ts';

const PAGE_SIZE = 10;

export function WorkPage() {
  const navigate = useNavigate();
  const { projects, loadingProjects, siteContent, getLikesCount, getCommentsCount, isLikedByMe } = useSiteData();

  usePageSeo({
    title: formatSeoPageTitle('Work', siteContent.siteName || 'Pushkaraj Chaudhari', 59),
    description: `Selected engineering case studies by ${siteContent.siteName}: Text-to-SQL, compliance RAG, agentic platforms, and enterprise AI infrastructure.`,
    path: '/work',
    type: 'website',
  });
  const [searchParams, setSearchParams] = useSearchParams();
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const initialStack = searchParams.get('stack') || 'all';
  const initialQuery = searchParams.get('q') || '';
  const rawPage = Number(searchParams.get('page') || '1');
  const currentPage = Number.isFinite(rawPage) && rawPage >= 1 ? Math.floor(rawPage) : 1;

  const [search, setSearch] = useState(initialQuery);
  const [selectedStack, setSelectedStack] = useState(initialStack);

  useEffect(() => {
    setSelectedStack(searchParams.get('stack') || 'all');
  }, [searchParams]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === '/' &&
        document.activeElement?.tagName !== 'INPUT' &&
        document.activeElement?.tagName !== 'TEXTAREA'
      ) {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const orderedProjects = useMemo(
    () => [...projects].sort(compareProjectsByPriority),
    [projects],
  );

  const projectRankMap = useMemo(() => {
    const map = new Map<string, number>();
    orderedProjects.forEach((p, idx) => {
      map.set(p.id, idx + 1);
    });
    return map;
  }, [orderedProjects]);

  const stackCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const p of orderedProjects) {
      for (const s of p.stack) {
        counts.set(s, (counts.get(s) || 0) + 1);
      }
    }
    return counts;
  }, [orderedProjects]);

  const allStacks = useMemo(() => {
    return Array.from(stackCounts.keys()).sort();
  }, [stackCounts]);

  const handleSelectStack = (stack: string) => {
    setSelectedStack(stack);
    const next = new URLSearchParams(searchParams);
    if (stack === 'all') {
      next.delete('stack');
    } else {
      next.set('stack', stack);
    }
    next.delete('page');
    setSearchParams(next, { replace: true });
  };

  const handleSearchChange = (value: string) => {
    setSearch(value);
    const next = new URLSearchParams(searchParams);
    if (value.trim()) {
      next.set('q', value);
    } else {
      next.delete('q');
    }
    next.delete('page');
    setSearchParams(next, { replace: true });
  };

  const handlePageChange = (page: number) => {
    const next = new URLSearchParams(searchParams);
    if (page <= 1) {
      next.delete('page');
    } else {
      next.set('page', String(page));
    }
    setSearchParams(next, { replace: true });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const filteredProjects = useMemo(() => {
    const q = search.trim().toLowerCase();
    return orderedProjects.filter((p) => {
      const matchesStack =
        selectedStack === 'all' ||
        p.stack.some((s) => s.toLowerCase() === selectedStack.toLowerCase());
      if (!matchesStack) return false;
      if (!q) return true;
      return (
        p.title.toLowerCase().includes(q) ||
        p.oneLiner.toLowerCase().includes(q) ||
        p.body.toLowerCase().includes(q) ||
        p.stack.some((s) => s.toLowerCase().includes(q))
      );
    });
  }, [orderedProjects, search, selectedStack]);

  const totalPages = Math.max(1, Math.ceil(filteredProjects.length / PAGE_SIZE));
  const safePage = Math.min(currentPage, totalPages);
  const paginatedProjects = useMemo(() => {
    const start = (safePage - 1) * PAGE_SIZE;
    return filteredProjects.slice(start, start + PAGE_SIZE);
  }, [filteredProjects, safePage]);

  return (
    <Layout>
      <FadeUp delay={0} y={8} duration={0.34} className="space-y-6">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div className="space-y-2">
            <h1 className="font-serif text-[32px] sm:text-[40px] font-medium tracking-[-0.02em] text-[var(--fg)]">
              Work
            </h1>
            <div className="h-[2px] w-10 bg-[var(--accent)]" />
          </div>

          {/* Search input with short placeholder */}
          <div className="w-full md:w-80">
            <input
              ref={searchInputRef}
              type="text"
              value={search}
              onChange={(e) => handleSearchChange(e.target.value)}
              placeholder="Search work…"
              className="w-full bg-[var(--surface)] border border-[var(--border)] rounded-md px-3.5 py-2.5 font-sans text-[14px] text-[var(--fg)] placeholder:text-[var(--muted)]/70 focus:outline-none focus:border-[var(--accent)]"
            />
          </div>
        </div>

        {/* Horizontally scrolling stack filter with fade */}
        <div className="relative">
          <div
            className="flex items-center gap-2 overflow-x-auto no-scrollbar py-1 pr-8"
            style={{ WebkitOverflowScrolling: 'touch' }}
          >
            <button
              type="button"
              onClick={() => handleSelectStack('all')}
              className={`cursor-pointer shrink-0 px-3 py-1.5 rounded-md font-mono text-[12px] border transition-colors ${
                selectedStack === 'all'
                  ? 'bg-[var(--fg)] text-[var(--bg)] border-[var(--fg)] font-medium'
                  : 'bg-[var(--surface)] text-[var(--muted)] border-[var(--border)] hover:text-[var(--fg)] hover:border-[var(--border-strong)]'
              }`}
            >
              All ({orderedProjects.length})
            </button>

            {allStacks.map((st) => {
              const count = stackCounts.get(st) || 0;
              const active = selectedStack.toLowerCase() === st.toLowerCase();
              return (
                <button
                  key={st}
                  type="button"
                  onClick={() => handleSelectStack(st)}
                  className={`cursor-pointer shrink-0 px-3 py-1.5 rounded-md font-mono text-[12px] border transition-colors ${
                    active
                      ? 'bg-[var(--fg)] text-[var(--bg)] border-[var(--fg)] font-medium'
                      : 'bg-[var(--surface)] text-[var(--muted)] border-[var(--border)] hover:text-[var(--fg)] hover:border-[var(--border-strong)]'
                  }`}
                >
                  {st} ({count})
                </button>
              );
            })}
          </div>

          <div className="absolute right-0 top-0 bottom-1 w-12 bg-gradient-to-l from-[var(--bg)] to-transparent pointer-events-none" />
        </div>
      </FadeUp>

      {/* Projects List (10 per page) */}
      <div className="mt-6 sm:mt-8 space-y-6">
        {loadingProjects ? (
          <TileGridSkeleton count={4} />
        ) : filteredProjects.length === 0 ? (
          <div className="py-12 text-center font-sans text-[14.5px] text-[var(--muted)]">
            No projects found matching your search.
          </div>
        ) : (
          <>
            <StaggerGrid key={`work-page-${safePage}-${selectedStack}-${search}`} className="grid grid-cols-1 md:grid-cols-2 gap-2.5 sm:gap-4">
              {paginatedProjects.map((project, idx) => {
                const rank = projectRankMap.get(project.id) || idx + 1;
                return (
                  <StaggerTile key={project.id} index={idx}>
                    <Link
                      to={`/work/${project.slug}`}
                      onClick={(e) =>
                        navigateWithOrigin(e, navigate, `/work/${project.slug}`, {
                          previewProject: project,
                        })
                      }
                      className="editorial-tile group flex flex-col justify-between gap-2 sm:gap-3.5 p-3 sm:p-5 rounded-lg bg-[var(--surface)] border border-[var(--border)] hover:border-[var(--border-strong)] h-full"
                    >
                      <div className="space-y-1 sm:space-y-1.5 min-w-0">
                        <div className="flex items-center justify-between gap-2 font-mono text-[10.5px] sm:text-[12px] text-[var(--muted)]">
                          <span className="truncate">
                            <span className="hidden sm:inline">Project </span>
                            № {String(rank).padStart(2, '0')} · {computeReadTime(project.body, project.readTimeMinutes)}m
                            <span className="hidden sm:inline"> read</span>
                          </span>
                          <EngagementBadges
                            likes={getLikesCount('project', project.id, project.slug)}
                            comments={getCommentsCount('project', project.id, project.slug)}
                            likedByMe={isLikedByMe('project', project.id, project.slug)}
                          />
                        </div>
                        <h2 className="font-serif text-[15.5px] sm:text-[20px] font-medium leading-[1.28] sm:leading-[1.3] text-[var(--fg)] group-hover:text-[var(--accent)] transition-colors line-clamp-2">
                          {project.title}
                        </h2>
                        {project.oneLiner && (
                          <div className="hidden sm:block">
                            <p className="font-sans text-[14px] leading-relaxed text-[var(--muted)] line-clamp-2">
                              {project.oneLiner}
                            </p>
                          </div>
                        )}
                      </div>

                      <div className="flex items-center justify-between gap-3 pt-0.5 sm:pt-1 min-w-0">
                        <div className="flex items-center gap-1.5 font-mono text-[10.5px] sm:text-[11px] text-[var(--muted)] truncate min-w-0">
                          {project.stack.slice(0, 4).map((s, sIdx) => (
                            <span
                              key={s}
                              className={`${
                                sIdx >= 2 ? 'hidden sm:inline-flex' : 'inline-flex'
                              } items-center gap-1.5 shrink-0`}
                            >
                              {sIdx > 0 && <span aria-hidden="true" className="opacity-45">·</span>}
                              <span>{s}</span>
                            </span>
                          ))}
                        </div>
                        <span className="font-mono text-[12px] text-[var(--muted)] group-hover:text-[var(--accent)] transition-transform duration-150 group-hover:translate-x-1 whitespace-nowrap shrink-0">
                          <span className="hidden sm:inline">Case study </span>→
                        </span>
                      </div>
                    </Link>
                  </StaggerTile>
                );
              })}
            </StaggerGrid>

            <Pagination
              currentPage={safePage}
              totalItems={filteredProjects.length}
              pageSize={PAGE_SIZE}
              itemLabel="projects"
              onPageChange={handlePageChange}
            />
          </>
        )}
      </div>
    </Layout>
  );
}
