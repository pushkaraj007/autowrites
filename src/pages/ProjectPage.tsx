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
import { computeReadTime, extractTocHeadings } from '../utils/markdown.ts';
import { safeHref, safeImageSrc } from '../utils/safeUrl.ts';
import { usePageSeo } from '../utils/seo.ts';
import { formatSeoPageTitle } from '../utils/seoFormatting.ts';

export function ProjectPage() {
  const { slug } = useParams<{ slug: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const navState = (location.state as TransitionNavigationState | null) ?? null;
  const previewProject =
    navState?.previewProject &&
    (navState.previewProject.slug === slug || navState.previewProject.id === slug)
      ? navState.previewProject
      : null;

  const { authReady } = useFirebase();
  const { projects, loadingProjects, siteContent } = useSiteData();
  const titleRef = useRef<HTMLHeadingElement | null>(null);
  const [coverLightbox, setCoverLightbox] = useState<LightboxMedia | null>(null);
  const [bodyReady, setBodyReady] = useState(false);

  const currentIndex = useMemo(
    () => projects.findIndex((p) => p.slug === slug || p.id === slug),
    [projects, slug],
  );
  const project = (currentIndex >= 0 ? projects[currentIndex] : null) ?? previewProject;
  const prevProject = currentIndex > 0 ? projects[currentIndex - 1] : null;
  const nextProject =
    currentIndex >= 0 && currentIndex < projects.length - 1
      ? projects[currentIndex + 1]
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
    if (!project) {
      setResolvedBody('');
      setLoadingFullBody(false);
      return;
    }
    const chunkCount = project.bodyChunkCount || 0;
    if (chunkCount <= 0) {
      setResolvedBody(project.body);
      setLoadingFullBody(false);
      return;
    }
    let cancelled = false;
    setLoadingFullBody(true);
    fetchFullItemBody('projects', project.id, project.body, chunkCount, project.status)
      .then((full) => {
        if (!cancelled) {
          setResolvedBody(full);
          setLoadingFullBody(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setResolvedBody(project.body);
          setLoadingFullBody(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [project]);

  const siteName = siteContent.siteName || 'Pushkaraj Chaudhari';
  usePageSeo({
    title: project ? formatSeoPageTitle(project.title, siteName, 59) : siteName,
    description: project?.oneLiner || siteContent.homeHeadline,
    path: project ? `/work/${project.slug}` : `/work/${slug || ''}`,
    type: project ? 'article' : 'website',
    imageUrl: project?.coverImageUrl,
  });

  useEffect(() => {
    if (!authReady || !project?.id) return;
    const itemId = project.id;
    const timer = window.setTimeout(() => {
      void trackItemView('project', itemId);
    }, 2500);
    return () => window.clearTimeout(timer);
  }, [authReady, project?.id]);

  const activeBody = resolvedBody || project?.body || '';

  const readTime = useMemo(
    () => (project ? computeReadTime(activeBody, project.readTimeMinutes) : 1),
    [project, activeBody],
  );

  const tocHeadings = useMemo(
    () => (project ? extractTocHeadings(activeBody) : []),
    [project, activeBody],
  );

  if (loadingProjects && !project) {
    return (
      <Layout showProgress>
        <ArticleSkeleton />
      </Layout>
    );
  }

  if (!project) {
    return (
      <Layout>
        <FadeUp>
          <h1 className="font-serif text-[30px] font-medium tracking-[-0.02em] text-[var(--fg)]">
            Case study not found
          </h1>
          <p className="mt-3 font-sans text-[16px] text-[var(--muted)]">
            This project write-up does not exist or is not published yet.
          </p>
          <p className="mt-5">
            <Link
              to="/work"
              className="font-sans text-[15px] text-[var(--accent)] underline underline-offset-4"
            >
              ← Back to work
            </Link>
          </p>
        </FadeUp>
      </Layout>
    );
  }

  const coverUrl = safeImageSrc(project.coverImageUrl || '');
  const projectNumber = currentIndex >= 0 ? String(currentIndex + 1).padStart(2, '0') : '01';

  return (
    <Layout showProgress>
      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_260px] gap-10 lg:gap-14 items-start pb-12">
        <article className="min-w-0 max-w-[840px] w-full">
          <FadeUp delay={0} y={6} duration={0.28} className="mb-6 flex items-center justify-between gap-4">
            <Link
              to="/work"
              className="group inline-flex items-center gap-1.5 font-sans text-[13.5px] text-[var(--muted)] hover:text-[var(--accent)] transition-colors"
            >
              <span className="transition-transform duration-150 group-hover:-translate-x-1">←</span>
              <span>Back to Work</span>
            </Link>
            <ShareButton title={project.title} />
          </FadeUp>

          {/* Header meta & staggered text */}
          <div className="space-y-3 mb-7">
            <FadeUp
              delay={0.03}
              y={8}
              duration={0.32}
              className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[12.5px] text-[var(--muted)]"
            >
              <span>Project № {projectNumber} · {readTime} min read</span>
              {project.links.repo && (
                <a
                  href={safeHref(project.links.repo)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[var(--accent)] underline underline-offset-4 hover:opacity-80"
                >
                  GitHub ↗
                </a>
              )}
              {project.links.demo && (
                <a
                  href={safeHref(project.links.demo)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[var(--accent)] underline underline-offset-4 hover:opacity-80"
                >
                  Live Demo ↗
                </a>
              )}
            </FadeUp>

            <FadeUp delay={0.06} y={10} duration={0.36}>
              <h1
                ref={titleRef}
                className="font-serif text-[30px] sm:text-[40px] font-medium tracking-[-0.02em] leading-[1.2] text-[var(--fg)] text-balance"
              >
                {project.title}
              </h1>
            </FadeUp>

            {project.oneLiner && (
              <FadeUp delay={0.1} y={8} duration={0.36}>
                <p className="font-sans text-[16px] text-[var(--muted)] leading-relaxed">
                  {project.oneLiner}
                </p>
              </FadeUp>
            )}

            {project.stack.length > 0 && (
              <FadeUp delay={0.13} y={6} duration={0.34}>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 font-mono text-[12px] text-[var(--muted)]">
                  {project.stack.map((s, idx) => (
                    <span key={s} className="inline-flex items-center gap-3">
                      {idx > 0 && <span aria-hidden="true" className="opacity-35">·</span>}
                      <Link
                        to={`/work?stack=${encodeURIComponent(s)}`}
                        className="hover:text-[var(--accent)] underline underline-offset-4 decoration-[var(--border)] hover:decoration-[var(--accent)] transition-colors"
                      >
                        {s}
                      </Link>
                    </span>
                  ))}
                </div>
              </FadeUp>
            )}
          </div>

          {/* Diagram slot at top if coverImageUrl exists — clickable popup */}
          {coverUrl && (
            <FadeUp delay={0.15} y={10} duration={0.38} className="mb-7">
              <button
                type="button"
                onClick={() =>
                  setCoverLightbox({
                    type: 'image',
                    src: coverUrl,
                    alt: `${project.title} architecture diagram`,
                    caption: `${project.title} — System architecture & pipeline overview`,
                  })
                }
                aria-label="Open architecture diagram in popup"
                className="group relative w-full cursor-zoom-in overflow-hidden border border-[var(--border)] hover:border-[var(--border-strong)] bg-[var(--surface)] p-2 sm:p-3 flex items-center justify-center rounded-lg transition-colors"
              >
                <img
                  src={coverUrl}
                  alt={`${project.title} architecture diagram`}
                  loading="eager"
                  decoding="async"
                  className="w-full max-h-[500px] object-contain mx-auto"
                  referrerPolicy="no-referrer"
                />
                <span className="pointer-events-none absolute bottom-2.5 right-2.5 opacity-0 group-hover:opacity-100 transition-opacity font-mono text-[11px] px-2 py-1 rounded bg-[var(--fg)]/85 text-[var(--bg)]">
                  Expand ↗
                </span>
              </button>
              <p className="mt-2 text-center font-mono text-[11.5px] text-[var(--muted)]">
                System architecture &amp; pipeline overview
              </p>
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
              <CommentsSection
                itemType="project"
                itemId={project.id}
                headerAction={<LikeButton itemType="project" itemId={project.id} />}
              />

              {/* Previous / Next projects */}
              {(prevProject || nextProject) && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-6 border-t border-[var(--border)] font-sans text-[14px]">
                  {prevProject ? (
                    <Link
                      to={`/work/${prevProject.slug}`}
                      onClick={(e) =>
                        navigateWithOrigin(e, navigate, `/work/${prevProject.slug}`, {
                          previewProject: prevProject,
                        })
                      }
                      className="group p-4 border border-[var(--border)] rounded-lg bg-[var(--surface)] hover:border-[var(--border-strong)] transition-colors space-y-1"
                    >
                      <span className="font-mono text-[11px] text-[var(--muted)] uppercase tracking-wider block">
                        ← Previous project
                      </span>
                      <span className="font-serif font-medium text-[var(--fg)] group-hover:text-[var(--accent)] line-clamp-1">
                        {prevProject.title}
                      </span>
                    </Link>
                  ) : (
                    <div />
                  )}

                  {nextProject && (
                    <Link
                      to={`/work/${nextProject.slug}`}
                      onClick={(e) =>
                        navigateWithOrigin(e, navigate, `/work/${nextProject.slug}`, {
                          previewProject: nextProject,
                        })
                      }
                      className="group p-4 border border-[var(--border)] rounded-lg bg-[var(--surface)] hover:border-[var(--border-strong)] transition-colors space-y-1 text-left sm:text-right"
                    >
                      <span className="font-mono text-[11px] text-[var(--muted)] uppercase tracking-wider block">
                        Next project →
                      </span>
                      <span className="font-serif font-medium text-[var(--fg)] group-hover:text-[var(--accent)] line-clamp-1">
                        {nextProject.title}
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
          label="Case Study"
          metaText={`Project № ${projectNumber} · ${readTime} min read`}
          headings={tocHeadings}
        />
      </div>

      <MediaLightbox media={coverLightbox} onClose={() => setCoverLightbox(null)} />
    </Layout>
  );
}
