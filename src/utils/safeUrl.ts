/**
 * Sanitizes external and internal href values to prevent javascript:, vbscript:, data:,
 * control-character, and protocol-relative URI injection.
 */
export function safeHref(raw: string | undefined | null, fallback = '#'): string {
  const trimmed = (raw || '').replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!trimmed) return fallback;
  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith('https://') ||
    lower.startsWith('http://') ||
    lower.startsWith('mailto:') ||
    (trimmed.startsWith('/') && !trimmed.startsWith('//')) ||
    trimmed.startsWith('#')
  ) {
    return trimmed;
  }
  return fallback;
}

/**
 * Sanitizes image src attributes, supporting safe https/http, single-slash local assets,
 * and safe raster or non-scripted SVG data:image/ URIs.
 */
export function safeImageSrc(raw: string | undefined | null, fallback = ''): string {
  const trimmed = (raw || '').replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!trimmed) return fallback;
  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith('https://') ||
    lower.startsWith('http://') ||
    (trimmed.startsWith('/') && !trimmed.startsWith('//'))
  ) {
    return trimmed;
  }
  if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(lower)) {
    return trimmed;
  }
  if (/^data:image\/svg\+xml(;charset=utf-8)?[,;]/i.test(lower)) {
    let decoded = lower;
    try {
      decoded = decodeURIComponent(lower);
    } catch {
      decoded = lower;
    }
    if (
      decoded.includes('<script') ||
      decoded.includes('<foreignobject') ||
      /\bon[a-z]+\s*=/.test(decoded) ||
      decoded.includes('javascript:')
    ) {
      return fallback;
    }
    return trimmed;
  }
  return fallback;
}

const DANGEROUS_SVG_TAGS = new Set([
  'script',
  'iframe',
  'object',
  'embed',
  'link',
  'meta',
  'base',
  'applet',
]);

/**
 * Sanitizes inline SVG markup (e.g., Mermaid diagrams) by removing active elements,
 * inline event handlers (on*), and unsafe URI schemes (javascript:, vbscript:, data:text/html).
 */
export function sanitizeSvgHtml(rawSvg: string | undefined | null): string {
  const input = (rawSvg || '').trim();
  if (!input) return '';

  if (typeof DOMParser !== 'undefined') {
    try {
      const parser = new DOMParser();
      const doc = parser.parseFromString(input, 'image/svg+xml');
      if (!doc.querySelector('parsererror') && doc.documentElement?.tagName.toLowerCase() === 'svg') {
        const elements = [doc.documentElement, ...Array.from(doc.documentElement.querySelectorAll('*'))];
        for (const el of elements) {
          const tag = el.tagName.toLowerCase();
          if (DANGEROUS_SVG_TAGS.has(tag)) {
            el.remove();
            continue;
          }
          for (const attr of Array.from(el.attributes)) {
            const name = attr.name.toLowerCase();
            const val = attr.value.replace(/[\u0000-\u001f\u007f\s]+/g, '').toLowerCase();
            if (name.startsWith('on')) {
              el.removeAttribute(attr.name);
              continue;
            }
            if (
              (name === 'href' || name === 'xlink:href' || name === 'src' || name === 'action' || name === 'formaction') &&
              (val.startsWith('javascript:') || val.startsWith('vbscript:') || val.startsWith('data:text/html'))
            ) {
              el.removeAttribute(attr.name);
            }
          }
        }
        return new XMLSerializer().serializeToString(doc.documentElement);
      }
    } catch {
      // Fall through to deterministic string sanitizer
    }
  }

  return input
    .replace(/<(script|iframe|object|embed|link|meta|base|applet)\b[\s\S]*?(?:<\/\1>|\/?>)/gi, '')
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\s+(?:xlink:)?href\s*=\s*(?:"\s*(?:javascript|vbscript|data:text\/html)[^"]*"|'\s*(?:javascript|vbscript|data:text\/html)[^']*')/gi, '');
}

