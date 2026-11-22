import { useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { FadeUp, StaggerGrid, StaggerTile, TileGridSkeleton } from '../components/EditorialMotion.tsx';
import { Layout } from '../components/Layout.tsx';
import { EngagementBadges } from '../components/social/EngagementBadges.tsx';
import { useSiteData } from '../contexts/SiteDataContext.tsx';
import { navigateWithOrigin } from '../utils/flipTransition.ts';
import { computeReadTime, formatDate } from '../utils/markdown.ts';
import {
  buildChronologicalPostNumberMap,
  comparePostsByPriority,
  compareProjectsByPriority,
} from '../utils/posts.ts';
import { usePageSeo } from '../utils/seo.ts';
import { formatSeoPageTitle } from '../utils/seoFormatting.ts';

export function HomePage() {
  const navigate = useNavigate();
  const {
    siteContent,
    posts,
    projects,
    loadingPosts,
    loadingProjects,
    getLikesCount,
    getCommentsCount,
    isLikedByMe,
  } = useSiteData();

  const siteName = siteContent.siteName || 'Pushkaraj Chaudhari';
  usePageSeo({
    title: formatSeoPageTitle(`${siteName} — AI Engineer & Technical Writing`, siteName, 59),
    description: siteContent.homeHeadline,
    path: '/',
    type: 'website',
  });

  const postNumberMap = useMemo(() => buildChronologicalPostNumberMap(posts), [posts]);

  const orderedPosts = useMemo(
    () => [...posts].sort(comparePostsByPriority),
    [posts],
  );
  const orderedProjects = useMemo(
    () => [...projects].sort(compareProjectsByPriority),
    [projects],
  );

  const topPosts = useMemo(() => orderedPosts.slice(0, 5), [orderedPosts]);
  const topProjects = useMemo(() => orderedProjects.slice(0, 5), [orderedProjects]);

  const spanFirstPost = topPosts.length >= 3 && topPosts.length % 2 === 1;
  const spanFirstProject = topProjects.length >= 3 && topProjects.length % 2 === 1;

  return (
    <Layout>
      {/* Centered, balanced hero section */}
      <section className="pt-2 sm:pt-4 pb-8 sm:pb-10 border-b border-[var(--border)] space-y-4 sm:space-y-5 text-center mx-auto max-w-3xl">
        <FadeUp delay={0} y={10} duration={0.38}>
          <h1 className="font-serif text-[23px] sm:text-[31px] lg:text-[35px] leading-[1.3] sm:leading-[1.26] tracking-[-0.02em] font-normal text-[var(--fg)] text-balance">
            {siteContent.homeHeadline}
          </h1>
        </FadeUp>

        <FadeUp delay={0.07} y={8} duration={0.34}>
          <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1.5 font-mono text-[12px] sm:text-[13px] text-[var(--muted)]">
            <span className="text-[var(--fg)] font-medium">
              {siteContent.location || 'Mumbai'}
            </span>
            <span aria-hidden="true" className="opacity-40">·</span>
            <Link
              to="/writing"
              className="hover:text-[var(--accent)] underline underline-offset-4 decoration-[var(--border)] hover:decoration-[var(--accent)] transition-colors"
            >
              {orderedPosts.length} {orderedPosts.length === 1 ? 'post' : 'posts'}
            </Link>
            <span aria-hidden="true" className="opacity-40">·</span>
            <Link
              to="/work"
              className="hover:text-[var(--accent)] underline underline-offset-4 decoration-[var(--border)] hover:decoration-[var(--accent)] transition-colors"
            >
              {orderedProjects.length} {orderedProjects.length === 1 ? 'project' : 'projects'}
            </Link>
            <span aria-hidden="true" className="opacity-40">·</span>
            <Link
              to="/about#contact"
              className="text-[var(--accent)] font-medium underline underline-offset-4 decoration-[var(--accent)]/40 hover:decoration-[var(--accent)] inline-flex items-center gap-0.5 transition-colors"
            >
              <span>Contact</span>
              <span>→</span>
            </Link>
          </div>
        </FadeUp>
      </section>

      {/* Loading Skeletons */}
      {loadingPosts && (
        <section className="pt-7 sm:pt-9 pb-8 sm:pb-10 border-b border-[var(--border)] space-y-4">
          <div className="h-5 sm:h-6 w-24 sm:w-28 skeleton-shimmer rounded" />
          <TileGridSkeleton count={4} />
        </section>
      )}

      {/* Writing: Clean, lightweight 2-column tiles (top 5 by priority/date) */}
      {!loadingPosts && topPosts.length > 0 && (
        <FadeUp delay={0.11} y={10} duration={0.38} className="pt-7 sm:pt-9 pb-8 sm:pb-11 border-b border-[var(--border)] space-y-4">
          <div className="flex items-baseline justify-between gap-4">
            <h2 className="font-serif text-[20px] sm:text-[23px] font-medium tracking-tight text-[var(--fg)]">
              Writing
            </h2>
            <Link
              to="/writing"
              className="group font-sans text-[13px] sm:text-[13.5px] text-[var(--muted)] underline decoration-[var(--border)] underline-offset-4 hover:text-[var(--accent)] hover:decoration-[var(--accent)] whitespace-nowrap"
            >
              All posts <span className="arrow-nudge">→</span>
            </Link>
          </div>

          <StaggerGrid className="grid grid-cols-1 md:grid-cols-2 gap-2.5 sm:gap-4">
            {topPosts.map((post, idx) => {
              const postNum = postNumberMap.get(post.id) || 1;
              const isFeatured = idx === 0 && spanFirstPost;
              return (
                <StaggerTile
                  key={post.id}
                  index={idx}
                  className={isFeatured ? 'md:col-span-2' : ''}
                >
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
                      <div className="flex items-center justify-between gap-2 font-mono text-[10.5px] sm:text-[11.5px] text-[var(--muted)]">
                        <span className="truncate">
                          <span className={idx === 0 ? 'text-[var(--accent)] font-medium' : ''}>
                            № {String(postNum).padStart(2, '0')}
                          </span>
                          {post.publishedAt && ` · ${formatDate(post.publishedAt)}`}
                          {` · ${computeReadTime(post.body, post.readTimeMinutes)}m`}
                          {post.series && (
                            <span className="text-[var(--accent)]">
                              {` · ${post.series}${post.seriesOrder ? ` (${post.seriesOrder})` : ''}`}
                            </span>
                          )}
                        </span>
                        <EngagementBadges
                          likes={getLikesCount('post', post.id, post.slug)}
                          comments={getCommentsCount('post', post.id, post.slug)}
                          likedByMe={isLikedByMe('post', post.id, post.slug)}
                        />
                      </div>

                      <h3 className="font-serif text-[15.5px] sm:text-[19px] font-medium leading-[1.28] sm:leading-[1.32] text-[var(--fg)] group-hover:text-[var(--accent)] transition-colors line-clamp-2">
                        {post.title}
                      </h3>
                    </div>

                    <div className="flex items-center justify-between gap-3 min-w-0">
                      {post.tags.length > 0 ? (
                        <div className="flex items-center gap-1.5 font-mono text-[10.5px] sm:text-[11px] text-[var(--muted)] truncate min-w-0">
                          {post.tags.slice(0, isFeatured ? 4 : 3).map((t, tIdx) => (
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
                      <span className="font-mono text-[12px] text-[var(--muted)] group-hover:text-[var(--accent)] transition-transform duration-150 group-hover:translate-x-0.5 shrink-0">
                        →
                      </span>
                    </div>
                  </Link>
                </StaggerTile>
              );
            })}
          </StaggerGrid>
        </FadeUp>
      )}

      {/* Work: Clean, lightweight 2-column tiles (top 5 by priority) */}
      {loadingProjects && (
        <section className="pt-7 sm:pt-9 pb-4 sm:pb-6 space-y-4">
          <div className="h-5 sm:h-6 w-20 sm:w-24 skeleton-shimmer rounded" />
          <TileGridSkeleton count={2} />
        </section>
      )}

      {!loadingProjects && topProjects.length > 0 && (
        <FadeUp delay={0.16} y={10} duration={0.38} className="pt-7 sm:pt-9 pb-4 sm:pb-6 space-y-4">
          <div className="flex items-baseline justify-between gap-4">
            <h2 className="font-serif text-[20px] sm:text-[23px] font-medium tracking-tight text-[var(--fg)]">
              Work
            </h2>
            <Link
              to="/work"
              className="group font-sans text-[13px] sm:text-[13.5px] text-[var(--muted)] underline decoration-[var(--border)] underline-offset-4 hover:text-[var(--accent)] hover:decoration-[var(--accent)] whitespace-nowrap"
            >
              All work <span className="arrow-nudge">→</span>
            </Link>
          </div>

          <StaggerGrid className="grid grid-cols-1 md:grid-cols-2 gap-2.5 sm:gap-4">
            {topProjects.map((project, idx) => {
              const isFeatured = idx === 0 && spanFirstProject;
              return (
                <StaggerTile
                  key={project.id}
                  index={idx}
                  className={isFeatured ? 'md:col-span-2' : ''}
                >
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
                      <div className="flex items-center justify-between gap-2 font-mono text-[10.5px] sm:text-[11.5px] text-[var(--muted)]">
                        <span className={idx === 0 ? 'text-[var(--accent)] font-medium' : ''}>
                          № {String(idx + 1).padStart(2, '0')} · {computeReadTime(project.body, project.readTimeMinutes)}m
                          <span className="hidden sm:inline"> read</span>
                        </span>
                        <EngagementBadges
                          likes={getLikesCount('project', project.id, project.slug)}
                          comments={getCommentsCount('project', project.id, project.slug)}
                          likedByMe={isLikedByMe('project', project.id, project.slug)}
                        />
                      </div>

                      <h3 className="font-serif text-[15.5px] sm:text-[19px] font-medium leading-[1.28] sm:leading-[1.32] text-[var(--fg)] group-hover:text-[var(--accent)] transition-colors line-clamp-2">
                        {project.title}
                      </h3>
                    </div>

                    <div className="flex items-center justify-between gap-3 min-w-0">
                      <div className="flex items-center gap-1.5 font-mono text-[10.5px] sm:text-[11px] text-[var(--muted)] truncate min-w-0">
                        {project.stack.slice(0, isFeatured ? 4 : 3).map((s, sIdx) => (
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
                      <span className="font-mono text-[12px] text-[var(--muted)] group-hover:text-[var(--accent)] transition-transform duration-150 group-hover:translate-x-0.5 shrink-0">
                        →
                      </span>
                    </div>
                  </Link>
                </StaggerTile>
              );
            })}
          </StaggerGrid>
        </FadeUp>
      )}
    </Layout>
  );
}
