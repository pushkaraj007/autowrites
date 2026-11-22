export interface RouteSeoSpec {
  path: string;
  title: string;
  description: string;
  robots: string;
  jsonLd?: Record<string, unknown>;
}

export const PUBLIC_SEO_ROUTES: ReadonlyArray<RouteSeoSpec> = [
  {
    path: '/',
    title: 'SchemaBrief — Private In-Browser CSV Dashboard, SQL Visualizer & Text-to-SQL Workbench',
    description:
      '100% free, zero-data-leak browser workbench for instant CSV & Excel dashboards, interactive SQL DDL & join-trap visualization, and Text-to-SQL prompt compilation.',
    robots: 'index, follow',
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'SoftwareApplication',
      name: 'SchemaBrief',
      applicationCategory: 'DeveloperApplication',
      operatingSystem: 'All',
      description:
        'Zero-data-leak, 100% in-browser CSV/Excel visual dashboard generator, SQL DDL & join-trap visualizer, Text-to-SQL brief compiler, and DuckDB-Wasm sandbox.',
      offers: {
        '@type': 'Offer',
        price: '0',
        priceCurrency: 'USD',
      },
      featureList: [
        'Instant CSV, TSV, Excel, Parquet, DuckDB & SQLite visual dashboards in DuckDB-Wasm',
        'Deterministic NLP-to-Chart and interactive visual chart builder with SQL inspection',
        'Interactive SQL DDL & ERD visualizer with heuristic FK inference and M:N fan-out trap detection',
        'Deterministic 9-step Text-to-SQL context pruner, brief compiler, and client-side SQL AST validator',
      ],
    },
  },
  {
    path: '/csv-dashboard',
    title: 'Free Private CSV & Excel Instant Dashboard Generator (DuckDB-Wasm) | SchemaBrief',
    description:
      'Drop CSV, TSV, Excel, Parquet, DuckDB, or SQLite files to generate instant KPI cards, trend charts, category breakdowns, and NLP charts locally in DuckDB-Wasm.',
    robots: 'index, follow',
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'SoftwareApplication',
      name: 'SchemaBrief CSV & Excel Dashboard Generator',
      applicationCategory: 'BusinessApplication',
      operatingSystem: 'All',
      description:
        'Free, 100% browser-based CSV and Excel instant dashboard generator powered by DuckDB-Wasm with zero server uploads.',
      offers: {
        '@type': 'Offer',
        price: '0',
        priceCurrency: 'USD',
      },
    },
  },
  {
    path: '/ddl-visualizer',
    title: 'Interactive SQL DDL & ERD Visualizer with Join-Trap Detection | SchemaBrief',
    description:
      'Visualize PostgreSQL, MySQL, SQL Server, Oracle, Snowflake, and DuckDB schemas locally—auto-infer missing foreign keys, flag shadow tables, and spot fan-out join traps.',
    robots: 'index, follow',
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'SoftwareApplication',
      name: 'SchemaBrief SQL DDL & ERD Visualizer',
      applicationCategory: 'DeveloperApplication',
      operatingSystem: 'All',
      description:
        'Interactive in-browser SQL DDL and ERD visualizer with automatic foreign-key inference, shadow table detection, and M:N fan-out join trap warnings.',
      offers: {
        '@type': 'Offer',
        price: '0',
        priceCurrency: 'USD',
      },
    },
  },
  {
    path: '/text-to-sql',
    title: 'Zero-Data-Leak Text-to-SQL Prompt Compiler & SQL AST Validator | SchemaBrief',
    description:
      'Shrink large SQL schemas up to 90% into verified SCHEMA PLAN prompts for ChatGPT, Claude, and Cursor—and AST-validate read-only SQL locally in DuckDB-Wasm.',
    robots: 'index, follow',
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'SoftwareApplication',
      name: 'SchemaBrief Text-to-SQL Prompt Compiler & AST Validator',
      applicationCategory: 'DeveloperApplication',
      operatingSystem: 'All',
      description:
        'Zero-data-leak in-browser Text-to-SQL context pruner, prompt compiler, client-side SQL AST validator, and DuckDB-Wasm execution sandbox.',
      offers: {
        '@type': 'Offer',
        price: '0',
        priceCurrency: 'USD',
      },
    },
  },
];

const PRIVATE_NOINDEX_SPEC: RouteSeoSpec = {
  path: '/studio',
  title: 'Private Workspace',
  description: 'Restricted private workspace.',
  robots: 'noindex, nofollow, noarchive, nosnippet, noimageindex',
};

function escapeHtmlAttr(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function isPrivateNoIndexPath(pathname: string): boolean {
  const clean = (pathname || '/').split('?')[0].toLowerCase();
  return (
    clean === '/studio' ||
    clean.startsWith('/studio/') ||
    clean === '/admin' ||
    clean.startsWith('/admin/') ||
    clean === '/api' ||
    clean.startsWith('/api/')
  );
}

export function resolveRouteSeoSpec(pathname: string): RouteSeoSpec {
  const clean = (pathname || '/').split('?')[0].replace(/\/+$/, '') || '/';
  if (isPrivateNoIndexPath(clean)) {
    return PRIVATE_NOINDEX_SPEC;
  }
  return PUBLIC_SEO_ROUTES.find((r) => r.path === clean) || PUBLIC_SEO_ROUTES[0];
}

export function buildSeoHeadMarkup(pathname: string, origin: string): string {
  const spec = resolveRouteSeoSpec(pathname);
  const safeOrigin = origin.replace(/\/+$/, '');
  const canonicalUrl = `${safeOrigin}${spec.path === '/' ? '/' : spec.path}`;
  const safeTitle = escapeHtmlAttr(spec.title);
  const safeDesc = escapeHtmlAttr(spec.description);

  const lines: string[] = [
    `<title>${safeTitle}</title>`,
    `<meta name="description" content="${safeDesc}" />`,
    `<meta name="robots" content="${spec.robots}" />`,
  ];

  if (!isPrivateNoIndexPath(pathname)) {
    lines.push(
      `<link rel="canonical" href="${escapeHtmlAttr(canonicalUrl)}" />`,
      `<meta property="og:type" content="website" />`,
      `<meta property="og:site_name" content="SchemaBrief" />`,
      `<meta property="og:title" content="${safeTitle}" />`,
      `<meta property="og:description" content="${safeDesc}" />`,
      `<meta property="og:url" content="${escapeHtmlAttr(canonicalUrl)}" />`,
      `<meta name="twitter:card" content="summary_large_image" />`,
      `<meta name="twitter:title" content="${safeTitle}" />`,
      `<meta name="twitter:description" content="${safeDesc}" />`,
    );

    if (spec.jsonLd) {
      const ldPayload = { ...spec.jsonLd, url: canonicalUrl };
      lines.push(
        `<script type="application/ld+json">${JSON.stringify(ldPayload).replace(/</g, '\\u003c')}</script>`,
      );
    }
  }

  return lines.join('\n    ');
}

export function injectRouteSeoMeta(html: string, pathname: string, origin: string): string {
  const seoMarkup = buildSeoHeadMarkup(pathname, origin);
  const blockRegex = /<!--SEO_META_START-->[\s\S]*?<!--SEO_META_END-->/;
  if (blockRegex.test(html)) {
    return html.replace(
      blockRegex,
      `<!--SEO_META_START-->\n    ${seoMarkup}\n    <!--SEO_META_END-->`,
    );
  }
  return html.replace('</head>', `    ${seoMarkup}\n  </head>`);
}

export function buildSitemapXml(origin: string): string {
  const safeOrigin = origin.replace(/\/+$/, '');
  const today = new Date().toISOString().slice(0, 10);
  const urls = PUBLIC_SEO_ROUTES.map((r) => {
    const loc = `${safeOrigin}${r.path === '/' ? '/' : r.path}`;
    const priority = r.path === '/' ? '1.0' : '0.9';
    return `  <url>\n    <loc>${escapeHtmlAttr(loc)}</loc>\n    <lastmod>${today}</lastmod>\n    <changefreq>weekly</changefreq>\n    <priority>${priority}</priority>\n  </url>`;
  });

  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`;
}
