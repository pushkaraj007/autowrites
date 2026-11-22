import { isValidElement, useEffect, useId, useState, type ReactNode } from 'react';
import hljs from 'highlight.js/lib/common';
import ReactMarkdown from 'react-markdown';
import rehypeKatex from 'rehype-katex';
import rehypeSlug from 'rehype-slug';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { safeHref, safeImageSrc, sanitizeSvgHtml } from '../utils/safeUrl.ts';
import { MediaLightbox, type LightboxMedia } from './MediaLightbox.tsx';

interface CodeBlockProps {
  language: string;
  title?: string;
  code: string;
}

function extractText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(extractText).join('');
  }
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return extractText(node.props.children);
  }
  return '';
}

function parseCodeFenceTitle(meta?: string): string | undefined {
  if (!meta) return undefined;
  const quoted = meta.match(/(?:title|filename|file)=["']([^"']+)["']/i);
  if (quoted?.[1]) return quoted[1].trim();
  const bare = meta.match(/(?:title|filename|file)=([^\s]+)/i);
  if (bare?.[1]) return bare[1].trim();
  return undefined;
}

function CodeBlock({ language, title, code }: CodeBlockProps) {
  const [copied, setCopied] = useState(false);
  const [wrapped, setWrapped] = useState(false);
  const cleanCode = code.replace(/\n$/, '');

  let highlightedHtml = '';
  try {
    if (language && hljs.getLanguage(language)) {
      highlightedHtml = hljs.highlight(cleanCode, { language }).value;
    }
  } catch {
    highlightedHtml = '';
  }

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(cleanCode);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div
      className="my-6 border border-[var(--border)] bg-[var(--surface)] relative group overflow-hidden rounded-lg"
    >
      <div className="flex items-center justify-between gap-3 border-b border-[var(--border)] px-4 py-2 font-mono text-[11.5px] text-[var(--muted)] bg-[var(--bg)]/60">
        <div className="flex items-center gap-2 min-w-0">
          {title && (
            <span className="text-[var(--fg)] font-medium truncate">{title}</span>
          )}
          {title && <span aria-hidden="true" className="opacity-45">·</span>}
          <span className="uppercase tracking-wider shrink-0">{language || 'text'}</span>
        </div>
        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => setWrapped((w) => !w)}
            className={`cursor-pointer font-mono text-[11.5px] transition-colors ${
              wrapped ? 'text-[var(--accent)]' : 'text-[var(--muted)] hover:text-[var(--fg)]'
            }`}
          >
            {wrapped ? 'Unwrap' : 'Wrap'}
          </button>
          <button
            type="button"
            onClick={handleCopy}
            className="cursor-pointer font-mono text-[11.5px] text-[var(--muted)] hover:text-[var(--accent)]"
          >
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
      </div>
      <pre
        className={`px-4 py-3.5 font-mono text-[13.5px] leading-[1.6] text-[var(--fg)] ${
          wrapped ? 'whitespace-pre-wrap break-words overflow-x-hidden' : 'overflow-x-auto'
        }`}
      >
        {highlightedHtml ? (
          <code
            className={`hljs ${language ? `language-${language}` : ''}`}
            dangerouslySetInnerHTML={{ __html: highlightedHtml }}
          />
        ) : (
          <code>{cleanCode}</code>
        )}
      </pre>
    </div>
  );
}

function HeadingWithAnchor({
  level,
  id,
  children,
}: {
  level: 2 | 3 | 4;
  id?: string;
  children: ReactNode;
}) {
  const [copiedId, setCopiedId] = useState(false);

  const handleAnchorClick = async (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (!id) return;
    e.preventDefault();
    const target = document.getElementById(id);
    if (target) {
      const y = target.getBoundingClientRect().top + window.scrollY - 76;
      window.scrollTo({ top: Math.max(0, y), behavior: 'smooth' });
      window.history.replaceState(null, '', `#${id}`);
    }
    try {
      await navigator.clipboard.writeText(`${window.location.origin}${window.location.pathname}#${id}`);
      setCopiedId(true);
      window.setTimeout(() => setCopiedId(false), 1400);
    } catch {}
  };

  const anchor = id ? (
    <a
      href={`#${id}`}
      onClick={handleAnchorClick}
      aria-label="Copy direct link to this section"
      className="ml-2 inline-flex items-center font-mono text-[0.72em] text-[var(--muted)] opacity-0 group-hover:opacity-100 focus:opacity-100 hover:text-[var(--accent)] transition-opacity no-underline"
    >
      {copiedId ? 'copied' : '#'}
    </a>
  ) : null;

  if (level === 2) {
    return (
      <h2 id={id} className="group">
        {children}
        {anchor}
      </h2>
    );
  }
  if (level === 3) {
    return (
      <h3 id={id} className="group">
        {children}
        {anchor}
      </h3>
    );
  }
  return (
    <h4 id={id} className="group">
      {children}
      {anchor}
    </h4>
  );
}

function MermaidDiagram({
  code,
  onOpenLightbox,
}: {
  code: string;
  onOpenLightbox: (media: LightboxMedia) => void;
}) {
  const uniqueId = useId().replace(/[^a-zA-Z0-9]/g, '');
  const [svg, setSvg] = useState<string>('');
  const [failed, setFailed] = useState(false);
  const [showSource, setShowSource] = useState(false);
  const [isDark, setIsDark] = useState(() =>
    typeof document !== 'undefined' && document.documentElement.classList.contains('dark'),
  );

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const observer = new MutationObserver(() => {
      setIsDark(document.documentElement.classList.contains('dark'));
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class'],
    });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let cancelled = false;
    const clean = code.replace(/\n$/, '').trim();
    if (!clean) return;

    void (async () => {
      try {
        const mermaidMod = await import('mermaid');
        const mermaid = mermaidMod.default;
        mermaid.initialize({
          startOnLoad: false,
          theme: isDark ? 'dark' : 'neutral',
          securityLevel: 'strict',
          fontFamily: 'IBM Plex Sans, sans-serif',
        });
        const renderId = `mmd_${uniqueId}_${Date.now()}`;
        const { svg: renderedSvg } = await mermaid.render(renderId, clean);
        const safeSvg = sanitizeSvgHtml(renderedSvg);
        if (!cancelled) {
          setSvg(safeSvg);
          setFailed(false);
        }
      } catch {
        if (!cancelled) {
          setFailed(true);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [code, isDark, uniqueId]);

  if (failed) {
    return <CodeBlock language="mermaid" code={code} />;
  }

  return (
    <figure className="my-7 border border-[var(--border)] bg-[var(--surface)] overflow-hidden rounded-lg">
      <div className="flex items-center justify-between border-b border-[var(--border)] px-4 py-2 font-mono text-[11.5px] text-[var(--muted)] bg-[var(--bg)]/60">
        <span className="uppercase tracking-wider">Diagram</span>
        <div className="flex items-center gap-3">
          {!showSource && svg && (
            <button
              type="button"
              onClick={() => onOpenLightbox({ type: 'svg', svgHtml: svg, title: 'Architecture Diagram' })}
              className="cursor-pointer font-mono text-[11.5px] text-[var(--muted)] hover:text-[var(--accent)]"
            >
              Expand ↗
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowSource((v) => !v)}
            className="cursor-pointer font-mono text-[11.5px] text-[var(--muted)] hover:text-[var(--accent)]"
          >
            {showSource ? 'View Diagram' : 'View Source'}
          </button>
        </div>
      </div>

      {showSource ? (
        <pre className="overflow-x-auto px-4 py-3.5 font-mono text-[13px] leading-[1.6] text-[var(--fg)]">
          <code>{code.replace(/\n$/, '')}</code>
        </pre>
      ) : svg ? (
        <button
          type="button"
          onClick={() => onOpenLightbox({ type: 'svg', svgHtml: svg, title: 'Architecture Diagram' })}
          aria-label="Open diagram in fullscreen popup"
          className="w-full cursor-zoom-in p-4 sm:p-6 overflow-x-auto flex items-center justify-center [&>svg]:max-w-full [&>svg]:h-auto hover:bg-[var(--bg)]/30 transition-colors"
        >
          <span
            className="w-full flex items-center justify-center [&>svg]:max-w-full [&>svg]:h-auto"
            dangerouslySetInnerHTML={{ __html: svg }}
          />
        </button>
      ) : (
        <div className="p-6">
          <div className="h-40 w-full skeleton-shimmer rounded-md" />
        </div>
      )}
    </figure>
  );
}

function autoWrapImageUrls(raw: string): string {
  if (!raw) return '';
  return raw.replace(
    /(^|\n)(https?:\/\/[^\s<>()]+(?:\.(?:png|jpe?g|webp|svg|gif|avif)(?:\?[^\s<>()]*)?|images\.unsplash\.com\/[^\s<>()]+))($|\n)/gi,
    (_match, before, url, after) => {
      return `${before}\n![Illustration or diagram](${url})\n${after}`;
    },
  );
}

interface MarkdownRendererProps {
  content: string;
}

export function MarkdownRenderer({ content }: MarkdownRendererProps) {
  const [lightboxMedia, setLightboxMedia] = useState<LightboxMedia | null>(null);
  const processedContent = autoWrapImageUrls(content);

  return (
    <>
      <div className="editorial-prose">
        <ReactMarkdown
          remarkPlugins={[remarkGfm, remarkMath]}
          rehypePlugins={[rehypeSlug, rehypeKatex]}
          components={{
            h1({ id, children }) {
              return <HeadingWithAnchor level={2} id={id}>{children}</HeadingWithAnchor>;
            },
            h2({ id, children }) {
              return <HeadingWithAnchor level={2} id={id}>{children}</HeadingWithAnchor>;
            },
            h3({ id, children }) {
              return <HeadingWithAnchor level={3} id={id}>{children}</HeadingWithAnchor>;
            },
            h4({ id, children }) {
              return <HeadingWithAnchor level={4} id={id}>{children}</HeadingWithAnchor>;
            },
            img({ src, alt, ...props }) {
              const cleanSrc = safeImageSrc(src || '');
              if (!cleanSrc) return null;
              const altText = alt || 'Technical diagram or illustration';
              const hasCaption =
                alt && alt.trim() && !alt.startsWith('data:') && alt !== 'Illustration or diagram';
              return (
                <figure className="my-7 space-y-2">
                  <button
                    type="button"
                    onClick={() =>
                      setLightboxMedia({
                        type: 'image',
                        src: cleanSrc,
                        alt: altText,
                        caption: hasCaption ? alt : undefined,
                      })
                    }
                    aria-label={`Open ${altText} in popup`}
                    className="group relative w-full cursor-zoom-in overflow-hidden border border-[var(--border)] hover:border-[var(--border-strong)] bg-[var(--surface)] flex items-center justify-center p-2 sm:p-3 rounded-lg transition-colors"
                  >
                    <img
                      src={cleanSrc}
                      alt={altText}
                      loading="lazy"
                      decoding="async"
                      className="w-full max-h-[640px] object-contain mx-auto"
                      referrerPolicy="no-referrer"
                      {...props}
                    />
                    <span className="pointer-events-none absolute bottom-2.5 right-2.5 opacity-0 group-hover:opacity-100 transition-opacity font-mono text-[11px] px-2 py-1 rounded bg-[var(--fg)]/85 text-[var(--bg)]">
                      Expand ↗
                    </span>
                  </button>
                  {hasCaption && (
                    <figcaption className="text-center font-sans text-[13px] text-[var(--muted)] italic">
                      {alt}
                    </figcaption>
                  )}
                </figure>
              );
            },
            pre({ children, node }) {
              let language = '';
              let fenceTitle: string | undefined;

              const firstChildNode =
                node && Array.isArray(node.children) ? (node.children[0] as { data?: { meta?: string } } | undefined) : undefined;
              const metaStr = firstChildNode?.data?.meta;
              if (typeof metaStr === 'string') {
                fenceTitle = parseCodeFenceTitle(metaStr);
              }

              if (isValidElement<{ className?: string }>(children)) {
                const match = /language-([\w-]+)/.exec(children.props.className || '');
                if (match) {
                  language = match[1];
                }
              }
              const rawCode = extractText(children);
              if (language.toLowerCase() === 'mermaid') {
                return (
                  <MermaidDiagram
                    code={rawCode}
                    onOpenLightbox={(media) => setLightboxMedia(media)}
                  />
                );
              }
              return <CodeBlock language={language} title={fenceTitle} code={rawCode} />;
            },
            blockquote({ children, node: _node, ...props }) {
              const textContent = extractText(children).trim();
              let calloutType: 'broke' | 'note' | 'numbers' | null = null;

              if (textContent.toLowerCase().startsWith('[!broke]')) {
                calloutType = 'broke';
              } else if (textContent.toLowerCase().startsWith('[!note]')) {
                calloutType = 'note';
              } else if (textContent.toLowerCase().startsWith('[!numbers]')) {
                calloutType = 'numbers';
              }

              if (calloutType) {
                return (
                  <div className="my-6 p-4 border border-[var(--border)] bg-[var(--surface)] text-[var(--fg)] rounded-lg space-y-1.5">
                    <div className="font-mono text-[11px] uppercase tracking-wider text-[var(--accent)] font-semibold">
                      {calloutType}
                    </div>
                    <div className="font-sans text-[14.5px] leading-relaxed">{children}</div>
                  </div>
                );
              }

              return <blockquote {...props}>{children}</blockquote>;
            },
            table({ children }) {
              return (
                <div className="my-6 overflow-x-auto border border-[var(--border)] rounded-md">
                  <table>{children}</table>
                </div>
              );
            },
            a({ href, children, ...props }) {
              const safe = safeHref(href);
              const isExternal = safe.startsWith('http://') || safe.startsWith('https://');
              return (
                <a
                  href={safe}
                  target={isExternal ? '_blank' : undefined}
                  rel={isExternal ? 'noopener noreferrer' : undefined}
                  {...props}
                >
                  {children}
                </a>
              );
            },
          }}
        >
          {processedContent}
        </ReactMarkdown>
      </div>

      <MediaLightbox media={lightboxMedia} onClose={() => setLightboxMedia(null)} />
    </>
  );
}
