import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  ArticleSkeleton,
  ExpandDivider,
  FadeUp,
} from '../components/EditorialMotion.tsx';
import { Layout } from '../components/Layout.tsx';
import { MarkdownRenderer } from '../components/MarkdownRenderer.tsx';
import { MediaLightbox, type LightboxMedia } from '../components/MediaLightbox.tsx';
import { MobileToc } from '../components/MobileToc.tsx';
import { ReaderSidebar } from '../components/ReaderSidebar.tsx';
import { ShareButton } from '../components/ShareButton.tsx';
import { CommentsSection } from '../components/social/CommentsSection.tsx';
import { LikeButton } from '../components/social/LikeButton.tsx';
import { useFirebase } from '../contexts/FirebaseContext.tsx';
import { useSiteData } from '../contexts/SiteDataContext.tsx';
import { fetchFullItemBody } from '../services/firestoreService.ts';
import { trackItemView } from '../services/tracking.ts';
import {
  navigateWithOrigin,
  type TransitionNavigationState,
} from '../utils/flipTransition.ts';
import {
  computeReadTime,
  extractTocHeadings,
  formatDate,
} from '../utils/markdown.ts';
import { getSeriesPosts } from '../utils/posts.ts';
import { safeImageSrc } from '../utils/safeUrl.ts';
import { usePageSeo } from '../utils/seo.ts';
import { formatSeoPageTitle, resolvePostExcerpt } from '../utils/seoFormatting.ts';

export function PostPage() {
  const { slug } = useParams<{ slug: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const navState = (location.state as TransitionNavigationState | null) ?? null;
  const previewPost =
    navState?.previewPost &&
    (navState.previewPost.slug === slug || navState.previewPost.id === slug)
      ? navState.previewPost
      : null;

  const { authReady } = useFirebase();
  const { posts, loadingPosts, siteContent } = useSiteData();
  const titleRef = useRef<HTMLHeadingElement | null>(null);
  const [coverLightbox, setCoverLightbox] = useState<LightboxMedia | null>(null);
  const [bodyReady, setBodyReady] = useState(false);

  const currentIndex = useMemo(
    () => posts.findIndex((p) => p.slug === slug || p.id === slug),
    [posts, slug],
  );
  const post = (currentIndex >= 0 ? posts[currentIndex] : null) ?? previewPost;
  const newerPost = currentIndex > 0 ? posts[currentIndex - 1] : null;
  const olderPost =
    currentIndex >= 0 && currentIndex < posts.length - 1
      ? posts[currentIndex + 1]
      : null;

  const seriesPosts = useMemo(
    () => (post?.series ? getSeriesPosts(posts, post.series) : []),
    [posts, post?.series],
  );
  const seriesIndex = useMemo(
    () => (post ? seriesPosts.findIndex((p) => p.id === post.id) : -1),
    [seriesPosts, post],
  );
  const prevInSeries = seriesIndex > 0 ? seriesPosts[seriesIndex - 1] : null;
  const nextInSeries =
    seriesIndex >= 0 && seriesIndex < seriesPosts.length - 1
      ? seriesPosts[seriesIndex + 1]
      : null;

  const [resolvedBody, setResolvedBody] = useState<string>('');
  const [loadingFullBody, setLoadingFullBody] = useState<boolean>(false);

  // Defer heavy markdown tree by 1 animation frame so tap & header transition paint instantaneously
  useEffect(() => {
    setBodyReady(false);
    let raf1 = 0;
    let raf2 = 0;
    raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => {
        setBodyReady(true);
      });
    });
    return () => {
      window.cancelAnimationFrame(raf1);
      window.cancelAnimationFrame(raf2);
    };
  }, [slug]);

  useEffect(() => {
    if (!post) {
      setResolvedBody('');
      setLoadingFullBody(false);
      return;
    }
    const chunkCount = post.bodyChunkCount || 0;
    if (chunkCount <= 0) {
      setResolvedBody(post.body);
      setLoadingFullBody(false);
      return;
    }
    let cancelled = false;
    setLoadingFullBody(true);
    fetchFullItemBody('posts', post.id, post.body, chunkCount, post.status)
      .then((full) => {
        if (!cancelled) {
          setResolvedBody(full);
          setLoadingFullBody(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setResolvedBody(post.body);
          setLoadingFullBody(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [post]);

  const relatedPosts = useMemo(() => {
    if (!post) return [];
    const postTagSet = new Set(post.tags.map((t) => t.toLowerCase()));
    const excludedIds = new Set(
      [
        post.id,
        newerPost?.id,
        olderPost?.id,
        ...seriesPosts.map((s) => s.id),
      ].filter((v): v is string => Boolean(v)),
    );
    return posts
      .filter((p) => !excludedIds.has(p.id) && p.slug !== post.slug)
      .map((p) => ({
        post: p,
        shared: p.tags.filter((t) => postTagSet.has(t.toLowerCase())).length,
      }))
      .filter((entry) => entry.shared > 0)
      .sort((a, b) =>
        b.shared !== a.shared
          ? b.shared - a.shared
          : (b.post.publishedAt || '').localeCompare(a.post.publishedAt || ''),
      )
      .slice(0, 2)
      .map((entry) => entry.post);
  }, [posts, post, newerPost?.id, olderPost?.id, seriesPosts]);

  const seoExcerpt = post ? resolvePostExcerpt(post, 155) : siteContent.homeHeadline;
  const siteName = siteContent.siteName || 'Pushkaraj Chaudhari';
  const seoTitle = post ? formatSeoPageTitle(post.title, siteName, 59) : siteName;
  const blogPostingJsonLd = useMemo(() => {
    if (!post) return undefined;
    const origin = typeof window !== 'undefined' ? window.location.origin : '';
    const canonicalUrl = `${origin}/writing/${post.slug}`;
    const imageUrl =
      post.coverImageUrl && !post.coverImageUrl.startsWith('data:')
        ? /^https?:\/\//i.test(post.coverImageUrl)
          ? post.coverImageUrl
          : `${origin}${post.coverImageUrl.startsWith('/') ? post.coverImageUrl : `/${post.coverImageUrl}`}`
        : `${origin}/og-image.png?title=${encodeURIComponent(seoTitle.slice(0, 90))}`;
    return {
      '@context': 'https://schema.org',
      '@type': 'BlogPosting',
      headline: post.title,
      description: seoExcerpt,
      url: canonicalUrl,
      mainEntityOfPage: { '@type': 'WebPage', '@id': canonicalUrl },
      datePublished: post.publishedAt || undefined,
      dateModified: post.updatedAt || post.publishedAt || undefined,
      keywords: post.tags.join(', '),
      author: {
        '@type': 'Person',
        '@id': `${origin}/#person`,
        name: siteName,
        url: `${origin}/`,
      },
      publisher: {
        '@type': 'Person',
        '@id': `${origin}/#person`,
        name: siteName,
        url: `${origin}/`,
      },
      image: imageUrl,
    };
  }, [post, seoExcerpt, seoTitle, siteName]);

  usePageSeo({
    title: seoTitle,
    description: seoExcerpt,
    path: post ? `/writing/${post.slug}` : `/writing/${slug || ''}`,
    type: post ? 'article' : 'website',
    imageUrl: post?.coverImageUrl,
    jsonLd: blogPostingJsonLd,
  });

  useEffect(() => {
    if (!authReady || !post?.id) return;
    const itemId = post.id;
    const timer = window.setTimeout(() => {
      void trackItemView('post', itemId);
    }, 2500);
    return () => window.clearTimeout(timer);
  }, [authReady, post?.id]);

  const activeBody = resolvedBody || post?.body || '';

  const readTime = useMemo(
    () => (post ? computeReadTime(activeBody, post.readTimeMinutes) : 1),
    [post, activeBody],
  );

  const tocHeadings = useMemo(
    () => (post ? extractTocHeadings(activeBody) : []),
    [post, activeBody],
  );

  const coverUrl = safeImageSrc(post?.coverImageUrl || '');

  if (loadingPosts && !post) {
    return (
      <Layout showProgress>
        <ArticleSkeleton />
      </Layout>
    );
  }

  if (!post) {
    return (
      <Layout>
        <FadeUp>
          <h1 className="font-serif text-[30px] font-medium tracking-[-0.02em] text-[var(--fg)]">
            Post not found
          </h1>
          <p className="mt-3 font-sans text-[16px] text-[var(--muted)]">
            This article does not exist or is not published yet.
          </p>
          <p className="mt-5">
            <Link
              to="/writing"
              className="font-sans text-[15px] text-[var(--accent)] underline underline-offset-4"
            >
              ← Back to writing
            </Link>
          </p>
        </FadeUp>
      </Layout>
    );
  }

  return (
    <Layout showProgress>
      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_260px] gap-10 lg:gap-14 items-start pb-12">
        <article className="min-w-0 max-w-[840px] w-full">
          <FadeUp delay={0} y={6} duration={0.28} className="mb-6 flex items-center justify-between gap-4">
            <Link
              to="/writing"
              className="group inline-flex items-center gap-1.5 font-sans text-[13.5px] text-[var(--muted)] hover:text-[var(--accent)] transition-colors"
            >
              <span className="transition-transform duration-150 group-hover:-translate-x-1">←</span>
              <span>Back to Writing</span>
            </Link>
            <ShareButton title={post.title} />
          </FadeUp>

          {/* Header meta & staggered text */}
          <div className="space-y-3 mb-7">
            <FadeUp delay={0.03} y={8} duration={0.32} className="font-mono text-[12.5px] text-[var(--muted)] flex flex-wrap items-center gap-x-2 gap-y-1">
              <span>{formatDate(post.publishedAt)} · {readTime} min read</span>
              {post.series && (
                <>
                  <span aria-hidden="true" className="opacity-40">·</span>
                  <Link
                    to={`/writing?series=${encodeURIComponent(post.series)}`}
                    className="text-[var(--accent)] hover:underline underline-offset-4"
                  >
                    {post.series}
                    {seriesPosts.length > 0 && seriesIndex >= 0
                      ? ` · Part ${seriesIndex + 1} of ${seriesPosts.length}`
                      : post.seriesOrder
                        ? ` · Part ${post.seriesOrder}`
                        : ''}
                  </Link>
                </>
              )}
            </FadeUp>

            <FadeUp delay={0.06} y={10} duration={0.36}>
              <h1
                ref={titleRef}
                className="font-serif text-[30px] sm:text-[40px] font-medium tracking-[-0.02em] leading-[1.2] text-[var(--fg)] text-balance"
              >
                {post.title}
              </h1>
            </FadeUp>

            {seoExcerpt && (
              <FadeUp delay={0.1} y={8} duration={0.36}>
                <p className="font-sans text-[16px] text-[var(--muted)] leading-relaxed">
                  {post.summary &&
                  !/^>?\s*reading\s+time\s*:/i.test(post.summary.trim()) &&
                  !(/\w\.\.\.$/.test(post.summary.trim()) && post.summary.trim().length >= 150)
                    ? post.summary
                    : seoExcerpt}
                </p>
              </FadeUp>
            )}

            {post.tags.length > 0 && (
              <FadeUp delay={0.13} y={6} duration={0.34}>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 font-mono text-[12px] text-[var(--muted)]">
                  {post.tags.map((t, idx) => (
                    <span key={t} className="inline-flex items-center gap-3">
                      {idx > 0 && <span aria-hidden="true" className="opacity-35">·</span>}
                      <Link
                        to={`/writing?tag=${encodeURIComponent(t)}`}
                        className="hover:text-[var(--accent)] underline underline-offset-4 decoration-[var(--border)] hover:decoration-[var(--accent)] transition-colors"
                      >
                        {t}
                      </Link>
                    </span>
                  ))}
                </div>
              </FadeUp>
            )}
          </div>

          {/* Series interlinking index box */}
          {post.series && seriesPosts.length > 1 && (
            <FadeUp delay={0.14} y={8} duration={0.34} className="mb-7">
              <nav
                aria-label="Series chapters"
                className="border border-[var(--border)] rounded-lg bg-[var(--surface)]/65 p-3.5 sm:p-4 space-y-2.5"
              >
                <div className="flex items-baseline justify-between gap-3 border-b border-[var(--border)] pb-2">
                  <div className="font-mono text-[11px] uppercase tracking-wider text-[var(--muted)]">
                    Series ·{' '}
                    <Link
                      to={`/writing?series=${encodeURIComponent(post.series)}`}
                      className="text-[var(--fg)] font-semibold hover:text-[var(--accent)] underline underline-offset-4 decoration-[var(--border)] hover:decoration-[var(--accent)]"
                    >
                      {post.series}
                    </Link>
                  </div>
                  <span className="font-mono text-[11px] text-[var(--muted)] shrink-0 tabular-nums">
                    {seriesPosts.length} parts
                  </span>
                </div>

                <ol className="space-y-1">
                  {seriesPosts.map((sp, idx) => {
                    const isCurrent = sp.id === post.id;
                    const partNum =
                      typeof sp.seriesOrder === 'number' && sp.seriesOrder > 0
                        ? sp.seriesOrder
                        : idx + 1;
                    return (
                      <li key={sp.id}>
                        {isCurrent ? (
                          <div
                            aria-current="page"
                            className="flex items-baseline gap-2.5 py-1 px-2 rounded bg-[var(--bg)] border border-[var(--border)] font-sans text-[13.5px] text-[var(--fg)] font-medium"
                          >
                            <span className="font-mono text-[11px] text-[var(--accent)] shrink-0 tabular-nums">
                              {String(partNum).padStart(2, '0')}
                            </span>
                            <span className="truncate">{sp.title}</span>
                          </div>
                        ) : (
                          <Link
                            to={`/writing/${sp.slug}`}
                            onClick={(e) =>
                              navigateWithOrigin(e, navigate, `/writing/${sp.slug}`, {
                                previewPost: sp,
                              })
                            }
                            className="group flex items-baseline gap-2.5 py-1 px-2 rounded hover:bg-[var(--bg)] font-sans text-[13.5px] text-[var(--muted)] hover:text-[var(--fg)] transition-colors"
                          >
                            <span className="font-mono text-[11px] text-[var(--muted)] group-hover:text-[var(--accent)] shrink-0 tabular-nums">
                              {String(partNum).padStart(2, '0')}
                            </span>
                            <span className="truncate group-hover:text-[var(--accent)] transition-colors">
                              {sp.title}
                            </span>
                          </Link>
                        )}
                      </li>
                    );
                  })}
                </ol>
              </nav>
            </FadeUp>
          )}

          {/* Cover image if available — clickable popup */}
          {coverUrl && (
            <FadeUp delay={0.15} y={10} duration={0.38} className="mb-7">
              <button
                type="button"
                onClick={() =>
                  setCoverLightbox({
                    type: 'image',
                    src: coverUrl,
                    alt: post.title,
                    caption: post.title,
                  })
                }
                aria-label="Open cover image in popup"
                className="group relative w-full cursor-zoom-in overflow-hidden border border-[var(--border)] hover:border-[var(--border-strong)] bg-[var(--surface)] p-2 sm:p-3 flex items-center justify-center rounded-lg transition-colors"
              >
                <img
                  src={coverUrl}
                  alt={post.title}
                  loading="eager"
                  decoding="async"
                  className="w-full max-h-[500px] object-contain mx-auto"
                  referrerPolicy="no-referrer"
                />
                <span className="pointer-events-none absolute bottom-2.5 right-2.5 opacity-0 group-hover:opacity-100 transition-opacity font-mono text-[11px] px-2 py-1 rounded bg-[var(--fg)]/85 text-[var(--bg)]">
                  Expand ↗
                </span>
              </button>
            </FadeUp>
          )}

          {/* Divider */}
          <ExpandDivider delay={0.14} className="mb-7" />

          {/* Mobile/Tablet Collapsible Index */}
          <MobileToc headings={tocHeadings} />

          {/* Body */}
          {bodyReady && !loadingFullBody ? (
            <FadeUp delay={0.02} y={10} duration={0.38}>
              <MarkdownRenderer content={activeBody} />
            </FadeUp>
          ) : (
            <div className="space-y-3.5 py-2">
              <div className="h-4 w-full skeleton-shimmer rounded" />
              <div className="h-4 w-11/12 skeleton-shimmer rounded" />
              <div className="h-4 w-5/6 skeleton-shimmer rounded" />
              <div className="h-4 w-3/4 skeleton-shimmer rounded" />
            </div>
          )}

          {/* Bottom comments, like counter & navigation */}
          {bodyReady && !loadingFullBody && (
            <FadeUp delay={0.08} y={10} duration={0.38} className="space-y-8">
              {/* Series Next / Previous Interlink */}
              {post.series && seriesPosts.length > 1 && (prevInSeries || nextInSeries) && (
                <section className="pt-6 border-t border-[var(--border)] space-y-3">
                  <div className="flex items-baseline justify-between gap-3">
                    <h2 className="font-mono text-[11.5px] uppercase tracking-wider text-[var(--muted)]">
                      More in “{post.series}”
                    </h2>
                    <Link
                      to={`/writing?series=${encodeURIComponent(post.series)}`}
                      className="font-mono text-[11.5px] text-[var(--accent)] hover:underline underline-offset-4"
                    >
                      All {seriesPosts.length} parts →
                    </Link>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 font-sans text-[14px]">
                    {prevInSeries ? (
                      <Link
                        to={`/writing/${prevInSeries.slug}`}
                        onClick={(e) =>
                          navigateWithOrigin(e, navigate, `/writing/${prevInSeries.slug}`, {
                            previewPost: prevInSeries,
                          })
                        }
                        className="group p-4 border border-[var(--border)] rounded-lg bg-[var(--surface)] hover:border-[var(--border-strong)] transition-colors space-y-1"
                      >
                        <span className="font-mono text-[11px] text-[var(--accent)] uppercase tracking-wider block">
                          ← Previous part
                        </span>
                        <span className="font-serif font-medium text-[var(--fg)] group-hover:text-[var(--accent)] line-clamp-1">
                          {prevInSeries.title}
                        </span>
                      </Link>
                    ) : (
                      <div />
                    )}

                    {nextInSeries && (
                      <Link
                        to={`/writing/${nextInSeries.slug}`}
                        onClick={(e) =>
                          navigateWithOrigin(e, navigate, `/writing/${nextInSeries.slug}`, {
                            previewPost: nextInSeries,
                          })
                        }
                        className="group p-4 border border-[var(--border)] rounded-lg bg-[var(--surface)] hover:border-[var(--border-strong)] transition-colors space-y-1 text-left sm:text-right"
                      >
                        <span className="font-mono text-[11px] text-[var(--accent)] uppercase tracking-wider block">
                          Next part →
                        </span>
                        <span className="font-serif font-medium text-[var(--fg)] group-hover:text-[var(--accent)] line-clamp-1">
                          {nextInSeries.title}
                        </span>
                      </Link>
                    )}
                  </div>
                </section>
              )}

              <CommentsSection
                itemType="post"
                itemId={post.id}
                headerAction={<LikeButton itemType="post" itemId={post.id} />}
              />

              {/* Related posts matched by tags (excluding adjacent & series posts) */}
              {relatedPosts.length > 0 && (
                <section className="pt-6 border-t border-[var(--border)] space-y-3">
                  <h2 className="font-mono text-[11.5px] uppercase tracking-wider text-[var(--muted)]">
                    Related reading
                  </h2>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    {relatedPosts.map((rel) => (
                      <Link
                        key={rel.id}
                        to={`/writing/${rel.slug}`}
                        onClick={(e) =>
                          navigateWithOrigin(e, navigate, `/writing/${rel.slug}`, {
                            previewPost: rel,
                          })
                        }
                        className="editorial-tile group p-4 border border-[var(--border)] rounded-lg bg-[var(--surface)] hover:border-[var(--border-strong)] space-y-1.5"
                      >
                        <div className="font-mono text-[11px] text-[var(--muted)]">
                          {formatDate(rel.publishedAt)} · {computeReadTime(rel.body, rel.readTimeMinutes)}m read
                        </div>
                        <h3 className="font-serif text-[16.5px] font-medium text-[var(--fg)] group-hover:text-[var(--accent)] transition-colors line-clamp-2">
                          {rel.title}
                        </h3>
                        {(() => {
                          const relExcerpt = resolvePostExcerpt(rel, 155);
                          return relExcerpt ? (
                            <p className="font-sans text-[13px] text-[var(--muted)] line-clamp-2">
                              {relExcerpt}
                            </p>
                          ) : null;
                        })()}
                      </Link>
                    ))}
                  </div>
                </section>
              )}

              {/* Previous / Next links */}
              {(newerPost || olderPost) && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-6 border-t border-[var(--border)] font-sans text-[14px]">
                  {newerPost ? (
                    <Link
                      to={`/writing/${newerPost.slug}`}
                      onClick={(e) =>
                        navigateWithOrigin(e, navigate, `/writing/${newerPost.slug}`, {
                          previewPost: newerPost,
                        })
                      }
                      className="group p-4 border border-[var(--border)] rounded-lg bg-[var(--surface)] hover:border-[var(--border-strong)] transition-colors space-y-1"
                    >
                      <span className="font-mono text-[11px] text-[var(--muted)] uppercase tracking-wider block">
                        ← Previous post
                      </span>
                      <span className="font-serif font-medium text-[var(--fg)] group-hover:text-[var(--accent)] line-clamp-1">
                        {newerPost.title}
                      </span>
                    </Link>
                  ) : (
                    <div />
                  )}

                  {olderPost && (
                    <Link
                      to={`/writing/${olderPost.slug}`}
                      onClick={(e) =>
                        navigateWithOrigin(e, navigate, `/writing/${olderPost.slug}`, {
                          previewPost: olderPost,
                        })
                      }
                      className="group p-4 border border-[var(--border)] rounded-lg bg-[var(--surface)] hover:border-[var(--border-strong)] transition-colors space-y-1 text-left sm:text-right"
                    >
                      <span className="font-mono text-[11px] text-[var(--muted)] uppercase tracking-wider block">
                        Next post →
                      </span>
                      <span className="font-serif font-medium text-[var(--fg)] group-hover:text-[var(--accent)] line-clamp-1">
                        {olderPost.title}
                      </span>
                    </Link>
                  )}
                </div>
              )}
            </FadeUp>
          )}
        </article>

        {/* Desktop Self-Scrollable Sticky Sidebar with Collapsible Index */}
        <ReaderSidebar
          label="Published"
          metaText={`${formatDate(post.publishedAt)} · ${readTime} min read`}
          headings={tocHeadings}
        />
      </div>

      <MediaLightbox media={coverLightbox} onClose={() => setCoverLightbox(null)} />
    </Layout>
  );
}
