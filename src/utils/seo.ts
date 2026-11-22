import { useEffect } from 'react';
import { truncateAtWordBoundary } from './seoFormatting.ts';

export interface PageSeoOptions {
  title: string;
  description: string;
  path: string;
  type?: 'website' | 'article' | 'profile';
  imageUrl?: string;
  jsonLd?: Record<string, unknown>;
}

function upsertMeta(attr: 'name' | 'property', key: string, content: string) {
  if (typeof document === 'undefined') return;
  let el = document.head.querySelector<HTMLMetaElement>(`meta[${attr}="${key}"]`);
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute(attr, key);
    document.head.appendChild(el);
  }
  el.setAttribute('content', content);
}

function upsertCanonical(href: string) {
  if (typeof document === 'undefined') return;
  let el = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (!el) {
    el = document.createElement('link');
    el.setAttribute('rel', 'canonical');
    document.head.appendChild(el);
  }
  el.setAttribute('href', href);
}

function upsertJsonLd(data?: Record<string, unknown>) {
  if (typeof document === 'undefined' || !data) return;
  const scripts = Array.from(
    document.head.querySelectorAll<HTMLScriptElement>('script[type="application/ld+json"]'),
  );
  const target = scripts[0] || document.createElement('script');
  target.type = 'application/ld+json';
  target.textContent = JSON.stringify(data).replace(/</g, '\\u003c');
  if (!target.parentElement) {
    document.head.appendChild(target);
  }
  for (let i = 1; i < scripts.length; i++) {
    scripts[i].remove();
  }
}

export function usePageSeo({
  title,
  description,
  path,
  type = 'website',
  imageUrl,
  jsonLd,
}: PageSeoOptions) {
  const jsonLdText = jsonLd ? JSON.stringify(jsonLd) : '';

  useEffect(() => {
    if (typeof document === 'undefined' || typeof window === 'undefined') return;

    const cleanDesc = truncateAtWordBoundary(description, 155);
    const origin = window.location.origin;
    const normalizedPath = path.startsWith('/blog/')
      ? `/writing/${path.slice('/blog/'.length)}`
      : path === '/blog'
        ? '/writing'
        : path.startsWith('/')
          ? path
          : `/${path}`;
    const canonical = `${origin}${normalizedPath}`;

    document.title = title;
    upsertMeta('name', 'description', cleanDesc);
    upsertMeta(
      'name',
      'robots',
      normalizedPath.startsWith('/admin')
        ? 'noindex, nofollow'
        : 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1',
    );
    upsertMeta('property', 'og:title', title);
    upsertMeta('property', 'og:description', cleanDesc);
    upsertMeta('property', 'og:type', type);
    upsertMeta('property', 'og:url', canonical);
    upsertMeta('name', 'twitter:title', title);
    upsertMeta('name', 'twitter:description', cleanDesc);
    upsertCanonical(canonical);

    const fallbackOgImage = `${origin}/og-image.png?title=${encodeURIComponent(title.slice(0, 90))}`;
    const usableImage =
      imageUrl && !imageUrl.startsWith('data:')
        ? imageUrl.startsWith('http')
          ? imageUrl
          : `${origin}${imageUrl.startsWith('/') ? imageUrl : `/${imageUrl}`}`
        : fallbackOgImage;

    upsertMeta('property', 'og:image', usableImage);
    upsertMeta('property', 'og:image:alt', title);
    upsertMeta('name', 'twitter:image', usableImage);
    upsertMeta('name', 'twitter:image:alt', title);

    if (jsonLdText) {
      try {
        upsertJsonLd(JSON.parse(jsonLdText) as Record<string, unknown>);
      } catch {}
    }
  }, [title, description, path, type, imageUrl, jsonLdText]);
}
