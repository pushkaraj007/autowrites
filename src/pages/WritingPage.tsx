import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { FadeUp, StaggerGrid, StaggerTile, TileGridSkeleton } from '../components/EditorialMotion.tsx';
import { Layout } from '../components/Layout.tsx';
import { Pagination } from '../components/Pagination.tsx';
import { EngagementBadges } from '../components/social/EngagementBadges.tsx';
import { useSiteData } from '../contexts/SiteDataContext.tsx';
import { navigateWithOrigin } from '../utils/flipTransition.ts';
import { computeReadTime, formatDate } from '../utils/markdown.ts';
import {
  buildChronologicalPostNumberMap,
  comparePostsByPriority,
  getSeriesPosts,
  normalizeSeriesKey,
} from '../utils/posts.ts';
import { usePageSeo } from '../utils/seo.ts';
import { formatSeoPageTitle, resolvePostExcerpt } from '../utils/seoFormatting.ts';
import type { Post } from '../types.ts';

const PAGE_SIZE = 10;

type WritingSegment =
  | { kind: 'standalone'; posts: Post[] }
  | { kind: 'series'; seriesName: string; seriesKey: string; totalInSeries: number; posts: Post[] };

export function WritingPage() {
  const navigate = useNavigate();
  const { posts, loadingPosts, siteContent, getLikesCount, getCommentsCount, isLikedByMe } = useSiteData();

  usePageSeo({
    title: formatSeoPageTitle('Writing', siteContent.siteName || 'Pushkaraj Chaudhari', 59),
    description: `Engineering notes and essays by ${siteContent.siteName} on retrieval systems, multi-agent workflows, and LLM evaluation.`,
    path: '/writing',
    type: 'website',
  });
  const [searchParams, setSearchParams] = useSearchParams();
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const initialTag = searchParams.get('tag') || 'all';
  const initialSeries = searchParams.get('series') || 'all';
  const initialQuery = searchParams.get('q') || '';
  const rawPage = Number(searchParams.get('page') || '1');
  const currentPage = Number.isFinite(rawPage) && rawPage >= 1 ? Math.floor(rawPage) : 1;

  const [search, setSearch] = useState(initialQuery);
  const [selectedTag, setSelectedTag] = useState(initialTag);
  const [selectedSeries, setSelectedSeries] = useState(initialSeries);

  useEffect(() => {
    setSelectedTag(searchParams.get('tag') || 'all');
    setSelectedSeries(searchParams.get('series') || 'all');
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

  const postNumberMap = useMemo(() => buildChronologicalPostNumberMap(posts), [posts]);

  const orderedPosts = useMemo(
    () => [...posts].sort(comparePostsByPriority),
    [posts],
  );

  // Discover all series and their ordered parts
  const seriesDirectory = useMemo(() => {
    const map = new Map<string, { name: string; posts: Post[] }>();
    for (const post of orderedPosts) {
      const key = normalizeSeriesKey(post.series);
      if (!key || !post.series) continue;
      if (!map.has(key)) {
        map.set(key, {
          name: post.series.trim(),
          posts: getSeriesPosts(orderedPosts, post.series),
        });
      }
    }
    return map;
  }, [orderedPosts]);

  const seriesList = useMemo(() => {
    return Array.from(seriesDirectory.entries()).map(([key, val]) => ({
      key,
      name: val.name,
      count: val.posts.length,
    }));
  }, [seriesDirectory]);

  // Tag counts calculation
  const tagCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const post of orderedPosts) {
      for (const tag of post.tags) {
        counts.set(tag, (counts.get(tag) || 0) + 1);
      }
    }
    return counts;
  }, [orderedPosts]);

  const allTags = useMemo(() => {
    return Array.from(tagCounts.keys()).sort();
  }, [tagCounts]);

  const handleSelectTag = (tag: string) => {
    setSelectedTag(tag);
    const next = new URLSearchParams(searchParams);
    if (tag === 'all') {
      next.delete('tag');
    } else {
      next.set('tag', tag);
    }
    next.delete('page');
    setSearchParams(next, { replace: true });
  };

  const handleSelectSeries = (seriesName: string) => {
    setSelectedSeries(seriesName);
    const next = new URLSearchParams(searchParams);
    if (seriesName === 'all') {
      next.delete('series');
    } else {
      next.set('series', seriesName);
    }
    next.delete('page');
    setSearchParams(next, { replace: true });
  };

  const handleOpenFullSeries = (seriesName: string) => {
    setSelectedSeries(seriesName);
    setSelectedTag('all');
    setSearch('');
    const next = new URLSearchParams();
    next.set('series', seriesName);
    setSearchParams(next, { replace: true });
    window.scrollTo({ top: 0, behavior: 'smooth' });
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

  const filteredPosts = useMemo(() => {
    const q = search.trim().toLowerCase();
    const targetSeriesKey = selectedSeries === 'all' ? '' : normalizeSeriesKey(selectedSeries);
    const list = orderedPosts.filter((post) => {
      const matchesTag = selectedTag === 'all' || post.tags.includes(selectedTag);
      if (!matchesTag) return false;
      if (targetSeriesKey && normalizeSeriesKey(post.series) !== targetSeriesKey) {
        return false;
      }
      if (!q) return true;
      return (
        post.title.toLowerCase().includes(q) ||
        post.summary.toLowerCase().includes(q) ||
        post.body.toLowerCase().includes(q) ||
        (post.series || '').toLowerCase().includes(q) ||
        post.tags.some((t) => t.toLowerCase().includes(q))
      );
    });

    if (targetSeriesKey) {
      return getSeriesPosts(list, selectedSeries);
    }
    return list;
  }, [orderedPosts, search, selectedTag, selectedSeries]);

  const totalPages = Math.max(1, Math.ceil(filteredPosts.length / PAGE_SIZE));
  const safePage = Math.min(currentPage, totalPages);
  const paginatedPosts = useMemo(() => {
    const start = (safePage - 1) * PAGE_SIZE;
    return filteredPosts.slice(start, start + PAGE_SIZE);
  }, [filteredPosts, safePage]);

  // Group series posts into visual Series sections while keeping priority order on the page
  const segments = useMemo<WritingSegment[]>(() => {
    if (selectedSeries !== 'all') {
      return [{ kind: 'standalone', posts: paginatedPosts }];
    }
    const result: WritingSegment[] = [];
    const emittedSeries = new Set<string>();
    let currentStandalone: Post[] = [];

    const flushStandalone = () => {
      if (currentStandalone.length > 0) {
        result.push({ kind: 'standalone', posts: currentStandalone });
        currentStandalone = [];
      }
    };

    for (const post of paginatedPosts) {
      const sKey = normalizeSeriesKey(post.series);
      if (!sKey) {
        currentStandalone.push(post);
        continue;
      }
      if (emittedSeries.has(sKey)) {
        continue;
      }
      emittedSeries.add(sKey);
      flushStandalone();

      const pageSeriesPosts = getSeriesPosts(
        paginatedPosts.filter((p) => normalizeSeriesKey(p.series) === sKey),
        post.series,
      );
      const totalInSeries = seriesDirectory.get(sKey)?.posts.length || pageSeriesPosts.length;
      result.push({
        kind: 'series',
        seriesName: post.series!.trim(),
        seriesKey: sKey,
        totalInSeries,
        posts: pageSeriesPosts,
      });
    }
    flushStandalone();
    return result;
  }, [paginatedPosts, selectedSeries, seriesDirectory]);

  const activeSeriesEntry =
    selectedSeries !== 'all' ? seriesDirectory.get(normalizeSeriesKey(selectedSeries)) : undefined;

  const renderPostTile = (post: Post, idx: number, seriesPartInfo?: { partNum: number; total: number }) => {
    const globalNum = postNumberMap.get(post.id) || idx + 1;
    const labelPrefix = seriesPartInfo
      ? `Part ${String(seriesPartInfo.partNum).padStart(2, '0')}`
      : `№ ${String(globalNum).padStart(2, '0')}`;

    return (
      <StaggerTile key={post.id} index={idx}>
        <Link
          to={`/writing/${post.slug}`}
          onClick={(e) =>
            navigateWithOrigin(e, navigate, `/writing/${post.slug}`, {
              previewPost: post,
            })
          }
          className="editorial-tile group flex flex-col justify-between gap-2 sm:gap-3.5 p-3 sm:p-5 rounded-lg bg-[var(--surface)] border border-[var(--border)] hover:border-[var(--border-strong)] h-full"
        >
          <div className="space-y-1 sm:space-y-1.5 min-w-0">
            <div className="flex items-center justify-between gap-2 font-mono text-[10.5px] sm:text-[12px] text-[var(--muted)]">
              <span className="truncate">
                <span className={seriesPartInfo ? 'text-[var(--accent)] font-medium' : ''}>
                  {labelPrefix}
                </span>
                {post.publishedAt && ` · ${formatDate(post.publishedAt)}`}
                {` · ${computeReadTime(post.body, post.readTimeMinutes)}m`}
              </span>
              <EngagementBadges
                likes={getLikesCount('post', post.id, post.slug)}
                comments={getCommentsCount('post', post.id, post.slug)}
                likedByMe={isLikedByMe('post', post.id, post.slug)}
              />
            </div>

            <h2 className="font-serif text-[15.5px] sm:text-[20px] font-medium leading-[1.28] sm:leading-[1.3] text-[var(--fg)] group-hover:text-[var(--accent)] transition-colors line-clamp-2">
              {post.title}
            </h2>

            {(() => {
              const previewText = resolvePostExcerpt(post, 155);
              return previewText ? (
                <div className="hidden sm:block">
                  <p className="font-sans text-[14px] leading-relaxed text-[var(--muted)] line-clamp-2">
                    {previewText}
                  </p>
                </div>
              ) : null;
            })()}
          </div>

          <div className="flex items-center justify-between gap-3 pt-0.5 sm:pt-1 min-w-0">
            {post.tags.length > 0 ? (
              <div className="flex items-center gap-1.5 font-mono text-[10.5px] sm:text-[11px] text-[var(--muted)] truncate min-w-0">
                {post.tags.slice(0, 3).map((t, tIdx) => (
                  <span
                    key={t}
                    className={`${
                      tIdx >= 2 ? 'hidden sm:inline-flex' : 'inline-flex'
                    } items-center gap-1.5 shrink-0`}
                  >
                    {tIdx > 0 && <span aria-hidden="true" className="opacity-45">·</span>}
                    <span>{t.trim()}</span>
                  </span>
                ))}
              </div>
            ) : (
              <span />
            )}
            <span className="font-mono text-[12px] text-[var(--muted)] group-hover:text-[var(--accent)] transition-transform duration-150 group-hover:translate-x-1 whitespace-nowrap shrink-0">
              <span className="hidden sm:inline">Read </span>→
            </span>
          </div>
        </Link>
      </StaggerTile>
    );
  };

  return (
    <Layout>
      <FadeUp delay={0} y={8} duration={0.34} className="space-y-5 sm:space-y-6">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div className="space-y-2">
            <h1 className="font-serif text-[32px] sm:text-[40px] font-medium tracking-[-0.02em] text-[var(--fg)]">
              Writing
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
              placeholder="Search posts…"
              className="w-full bg-[var(--surface)] border border-[var(--border)] rounded-md px-3.5 py-2.5 font-sans text-[14px] text-[var(--fg)] placeholder:text-[var(--muted)]/70 focus:outline-none focus:border-[var(--accent)]"
            />
          </div>
        </div>

        {/* Horizontally scrolling tag filter with soft fade at right edge */}
        <div className="space-y-2.5">
          <div className="relative">
            <div
              className="flex items-center gap-2 overflow-x-auto no-scrollbar py-1 pr-8"
              style={{ WebkitOverflowScrolling: 'touch' }}
            >
              <button
                type="button"
                onClick={() => handleSelectTag('all')}
                className={`cursor-pointer shrink-0 px-3 py-1.5 rounded-md font-mono text-[12px] border transition-colors ${
                  selectedTag === 'all'
                    ? 'bg-[var(--fg)] text-[var(--bg)] border-[var(--fg)] font-medium'
                    : 'bg-[var(--surface)] text-[var(--muted)] border-[var(--border)] hover:text-[var(--fg)] hover:border-[var(--border-strong)]'
                }`}
              >
                All ({orderedPosts.length})
              </button>

              {allTags.map((tag) => {
                const count = tagCounts.get(tag) || 0;
                const active = selectedTag === tag;
                return (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => handleSelectTag(tag)}
                    className={`cursor-pointer shrink-0 px-3 py-1.5 rounded-md font-mono text-[12px] border transition-colors ${
                      active
                        ? 'bg-[var(--fg)] text-[var(--bg)] border-[var(--fg)] font-medium'
                        : 'bg-[var(--surface)] text-[var(--muted)] border-[var(--border)] hover:text-[var(--fg)] hover:border-[var(--border-strong)]'
                    }`}
                  >
                    {tag} ({count})
                  </button>
                );
              })}
            </div>

            <div className="absolute right-0 top-0 bottom-1 w-12 bg-gradient-to-l from-[var(--bg)] to-transparent pointer-events-none" />
          </div>

          {/* Series quick-filter row when series exist */}
          {seriesList.length > 0 && (
            <div className="flex items-center gap-2 overflow-x-auto no-scrollbar py-0.5">
              <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--muted)] shrink-0">
                Series:
              </span>
              <button
                type="button"
                onClick={() => handleSelectSeries('all')}
                className={`cursor-pointer shrink-0 px-2.5 py-1 rounded font-mono text-[11.5px] border transition-colors ${
                  selectedSeries === 'all'
                    ? 'bg-[var(--surface)] text-[var(--fg)] border-[var(--border-strong)] font-medium'
                    : 'bg-transparent text-[var(--muted)] border-transparent hover:text-[var(--fg)]'
                }`}
              >
                All
              </button>
              {seriesList.map((item) => {
                const active = normalizeSeriesKey(selectedSeries) === item.key;
                return (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => handleSelectSeries(active ? 'all' : item.name)}
                    className={`cursor-pointer shrink-0 px-2.5 py-1 rounded font-mono text-[11.5px] border transition-colors ${
                      active
                        ? 'bg-[var(--accent)] text-white border-[var(--accent)] font-medium'
                        : 'bg-[var(--surface)] text-[var(--muted)] border-[var(--border)] hover:text-[var(--fg)] hover:border-[var(--accent)]'
                    }`}
                  >
                    {item.name} ({item.count})
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </FadeUp>

      {/* Active Series Header when filtering to a single series */}
      {selectedSeries !== 'all' && activeSeriesEntry && (
        <div className="mt-5 p-4 border border-[var(--border)] rounded-lg bg-[var(--surface)] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-0.5">
            <div className="font-mono text-[11px] uppercase tracking-wider text-[var(--accent)]">
              Series · {activeSeriesEntry.posts.length}{' '}
              {activeSeriesEntry.posts.length === 1 ? 'part' : 'parts'}
            </div>
            <h2 className="font-serif text-[20px] sm:text-[22px] font-medium text-[var(--fg)]">
              {activeSeriesEntry.name}
            </h2>
          </div>
          <button
            type="button"
            onClick={() => handleSelectSeries('all')}
            className="cursor-pointer self-start sm:self-center min-h-[38px] px-3 rounded border border-[var(--border)] bg-[var(--bg)] font-sans text-[12.5px] text-[var(--muted)] hover:text-[var(--fg)] hover:border-[var(--border-strong)] transition-colors whitespace-nowrap"
          >
            View all posts ×
          </button>
        </div>
      )}

      {/* Content List (10 per page) */}
      <div className="mt-6 sm:mt-8 space-y-6 sm:space-y-7">
        {loadingPosts ? (
          <TileGridSkeleton count={4} />
        ) : filteredPosts.length === 0 ? (
          <div className="py-12 text-center font-sans text-[14.5px] text-[var(--muted)]">
            No posts found matching your search.
          </div>
        ) : (
          <>
            <div key={`writing-page-${safePage}-${selectedTag}-${selectedSeries}-${search}`} className="space-y-5 sm:space-y-6">
              {segments.map((seg, segIdx) => {
                if (seg.kind === 'series') {
                  const fullSeries = seriesDirectory.get(seg.seriesKey)?.posts || seg.posts;
                  return (
                    <section
                      key={`series-${seg.seriesKey}-${segIdx}`}
                      className="rounded-lg border border-[var(--border)] bg-[var(--surface)]/45 p-3 sm:p-4 space-y-3"
                    >
                      <div className="flex items-baseline justify-between gap-3 border-b border-[var(--border)] pb-2.5">
                        <div className="space-y-0.5 min-w-0">
                          <div className="font-mono text-[10.5px] sm:text-[11px] uppercase tracking-wider text-[var(--accent)]">
                            Series · {seg.totalInSeries}{' '}
                            {seg.totalInSeries === 1 ? 'part' : 'parts'}
                          </div>
                          <h2 className="font-serif text-[18px] sm:text-[21px] font-medium text-[var(--fg)] truncate">
                            {seg.seriesName}
                          </h2>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleOpenFullSeries(seg.seriesName)}
                          className="cursor-pointer font-mono text-[11.5px] text-[var(--muted)] hover:text-[var(--accent)] underline underline-offset-4 decoration-[var(--border)] hover:decoration-[var(--accent)] whitespace-nowrap shrink-0"
                        >
                          All {seg.totalInSeries} parts →
                        </button>
                      </div>

                      <StaggerGrid className="grid grid-cols-1 md:grid-cols-2 gap-2.5 sm:gap-3.5">
                        {seg.posts.map((post, idx) => {
                          const partIdx = fullSeries.findIndex((p) => p.id === post.id);
                          const partNum =
                            typeof post.seriesOrder === 'number' && post.seriesOrder > 0
                              ? post.seriesOrder
                              : partIdx >= 0
                                ? partIdx + 1
                                : idx + 1;
                          return renderPostTile(post, idx, {
                            partNum,
                            total: seg.totalInSeries,
                          });
                        })}
                      </StaggerGrid>
                    </section>
                  );
                }

                return (
                  <StaggerGrid
                    key={`standalone-${segIdx}`}
                    className="grid grid-cols-1 md:grid-cols-2 gap-2.5 sm:gap-4"
                  >
                    {seg.posts.map((post, idx) => {
                      const sKey = normalizeSeriesKey(post.series);
                      const fullSeries = sKey ? seriesDirectory.get(sKey)?.posts : undefined;
                      const partIdx = fullSeries ? fullSeries.findIndex((p) => p.id === post.id) : -1;
                      const seriesPartInfo =
                        selectedSeries !== 'all' && fullSeries
                          ? {
                              partNum:
                                typeof post.seriesOrder === 'number' && post.seriesOrder > 0
                                  ? post.seriesOrder
                                  : partIdx >= 0
                                    ? partIdx + 1
                                    : idx + 1,
                              total: fullSeries.length,
                            }
                          : undefined;
                      return renderPostTile(post, idx, seriesPartInfo);
                    })}
                  </StaggerGrid>
                );
              })}
            </div>

            <Pagination
              currentPage={safePage}
              totalItems={filteredPosts.length}
              pageSize={PAGE_SIZE}
              itemLabel="posts"
              onPageChange={handlePageChange}
            />
          </>
        )}
      </div>
    </Layout>
  );
}
