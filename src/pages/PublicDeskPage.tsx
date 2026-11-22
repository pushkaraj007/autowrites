import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowUpRight,
  Check,
  Copy,
  FileSearch,
  Moon,
  Radio,
  RefreshCw,
  Search,
  Sparkles,
  Sun,
} from 'lucide-react';
import {
  fetchPublicMonetization,
  fetchPublicRadar,
} from '../services/autopilotService.ts';
import type { AutopilotSignal, PublicMonetizationConfig } from '../types.ts';
import { auditGeneratedArticle } from '../utils/autopilotAudit.ts';
import { useEditorialTheme } from '../utils/theme.ts';

type DeskTab = 'radar' | 'auditor';
type RadarBeat = 'all' | 'ai' | 'systems' | 'oss' | 'industry';
type RadarWindow = '24h' | '7d';

const BEATS: ReadonlyArray<{ id: RadarBeat; label: string }> = [
  { id: 'all', label: 'All Engineering' },
  { id: 'ai', label: 'AI & RAG' },
  { id: 'systems', label: 'Databases & Systems' },
  { id: 'oss', label: 'Open Source' },
  { id: 'industry', label: 'Industry' },
];

const SAMPLE_AI_SLOP = {
  title: 'Unlocking the Full Potential of Vector Databases in Today’s Fast-Paced World',
  excerpt:
    'In this comprehensive guide, we delve into how vector search is a true game-changer and paradigm shift for modern AI applications.',
  body: `In today's fast-paced world, organizations are rapidly embracing AI to unlock the full potential of their data. In the ever-evolving landscape of large language models, vector databases stand as a testament to how retrieval-augmented generation can revolutionize the way teams build software.

Let's delve into a real-world scenario. Imagine Sarah, a lead architect at Acme Corp, trying to scale semantic search. Her team discovered that vector search is a real game-changer and a paradigm shift for customer queries.

## Why Vector Search Matters

Vector embeddings create a rich tapestry of semantic meaning across enterprise documents. By harnessing the power of approximate nearest neighbor algorithms, engineering teams can unleash the power of contextual retrieval without worrying about traditional keyword limits.

Ultimately, it depends on your use case. Whether you choose HNSW or IVF, adopting a thoughtful strategy will empower your organization to stay ahead of the curve in an era where data moves faster than ever.`,
};

function formatRelativeTime(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return 'recent';
  const diffMin = Math.max(1, Math.round((Date.now() - ts) / 60000));
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 48) return `${diffHr}h ago`;
  return `${Math.round(diffHr / 24)}d ago`;
}

function getHostname(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

export function PublicDeskPage() {
  const { dark, toggleTheme } = useEditorialTheme();
  const [activeTab, setActiveTab] = useState<DeskTab>('radar');

  // Radar state
  const [beat, setBeat] = useState<RadarBeat>('all');
  const [timeWindow, setTimeWindow] = useState<RadarWindow>('7d');
  const [searchInput, setSearchInput] = useState('');
  const [submittedQuery, setSubmittedQuery] = useState('');
  const [signals, setSignals] = useState<AutopilotSignal[]>([]);
  const [scannedAt, setScannedAt] = useState('');
  const [radarCached, setRadarCached] = useState(false);
  const [loadingRadar, setLoadingRadar] = useState(true);
  const [radarError, setRadarError] = useState('');

  // Public Monetization config
  const [monetization, setMonetization] = useState<PublicMonetizationConfig | null>(null);

  // Instant Anti-AI & Burstiness Draft Auditor state (100% client-side)
  const [draftTitle, setDraftTitle] = useState('');
  const [draftExcerpt, setDraftExcerpt] = useState('');
  const [draftBody, setDraftBody] = useState('');
  const [copiedReport, setCopiedReport] = useState(false);

  const loadRadar = useCallback(
    async (opts?: { refresh?: boolean; nextBeat?: RadarBeat; nextWindow?: RadarWindow; nextQuery?: string }) => {
      const targetBeat = opts?.nextBeat ?? beat;
      const targetWindow = opts?.nextWindow ?? timeWindow;
      const targetQuery = opts?.nextQuery ?? submittedQuery;
      setLoadingRadar(true);
      setRadarError('');
      try {
        const res = await fetchPublicRadar({
          beat: targetBeat,
          window: targetWindow,
          q: targetQuery,
          refresh: opts?.refresh,
        });
        setSignals(res.signals || []);
        setScannedAt(res.scannedAt || '');
        setRadarCached(Boolean(res.cached));
      } catch (err) {
        setRadarError(err instanceof Error ? err.message : 'Unable to fetch live engineering signals.');
      } finally {
        setLoadingRadar(false);
      }
    },
    [beat, timeWindow, submittedQuery],
  );

  useEffect(() => {
    void loadRadar();
  }, [loadRadar]);

  useEffect(() => {
    void fetchPublicMonetization()
      .then((cfg) => setMonetization(cfg))
      .catch(() => {
        // Non-fatal: monetization strip stays hidden if unavailable
      });
  }, []);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setSubmittedQuery(searchInput.trim());
  };

  // Extract inline markdown URLs from draft body so grounding score reflects real citations
  const detectedDraftSources = useMemo(() => {
    const matches = draftBody.match(/https?:\/\/[^\s)>\]"']+/g) || [];
    const unique = Array.from(new Set(matches)).slice(0, 12);
    return unique.map((url) => ({ title: getHostname(url) || url, url }));
  }, [draftBody]);

  const auditReport = useMemo(() => {
    if (!draftTitle.trim() && !draftBody.trim() && !draftExcerpt.trim()) {
      return null;
    }
    return auditGeneratedArticle({
      title: draftTitle || 'Untitled Draft',
      excerpt: draftExcerpt,
      body: draftBody,
      sources: detectedDraftSources,
    });
  }, [draftTitle, draftExcerpt, draftBody, detectedDraftSources]);

  const handleCopyAuditReport = async () => {
    if (!auditReport) return;
    const lines = [
      `SignalDesk Draft Audit — ${auditReport.passed ? 'PASS' : 'NEEDS REVISION'}`,
      `Words: ${auditReport.wordCount} | Burstiness: ${auditReport.burstinessScore ?? 0}/100 | Grounding: ${auditReport.groundingScore ?? 0}/100`,
      `SEO Title: ${auditReport.seoTitleLength}/59 chars | Excerpt: ${auditReport.excerptLength}/155 chars`,
      `AI Clichés (${auditReport.clichesFound.length}): ${auditReport.clichesFound.length ? auditReport.clichesFound.join(', ') : 'None'}`,
      `Fictional Personas (${auditReport.personaNamesFlagged.length}): ${auditReport.personaNamesFlagged.length ? auditReport.personaNamesFlagged.join(', ') : 'None'}`,
      `Structure Issues (${auditReport.markdownIssues.length}): ${auditReport.markdownIssues.length ? auditReport.markdownIssues.join('; ') : 'None'}`,
    ];
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setCopiedReport(true);
      window.setTimeout(() => setCopiedReport(false), 1800);
    } catch {
      // Ignore clipboard failures
    }
  };

  const showFooterCards =
    monetization?.enabled &&
    (Boolean(monetization.tipUrl) || (monetization.proKitEnabled && Boolean(monetization.proKitUrl)) || Boolean(monetization.tipLabel));

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--fg)] flex flex-col">
      {/* Top Editorial Bar */}
      <header className="sticky top-0 z-30 h-14 border-b border-[var(--border)] bg-[var(--bg)]/95 backdrop-blur-xs">
        <div className="mx-auto flex h-full max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
          <div className="flex items-center gap-5 min-w-0">
            <button
              type="button"
              onClick={() => setActiveTab('radar')}
              className="cursor-pointer flex items-baseline gap-2 text-left"
            >
              <span className="font-serif text-[21px] font-semibold tracking-tight text-[var(--fg)]">
                SignalDesk
              </span>
              <span className="hidden sm:inline font-mono text-[11px] uppercase tracking-wider text-[var(--muted)]">
                Editorial Radar & Auditor
              </span>
            </button>

            <nav aria-label="Public workbench tools" className="flex items-center border border-[var(--border)] bg-[var(--surface)] rounded-[3px] p-0.5">
              <button
                type="button"
                onClick={() => setActiveTab('radar')}
                className={`cursor-pointer flex items-center gap-1.5 px-3 py-1 text-[12.5px] font-sans font-medium rounded-[2px] transition-colors ${
                  activeTab === 'radar'
                    ? 'bg-[var(--fg)] text-[var(--bg)]'
                    : 'text-[var(--muted)] hover:text-[var(--fg)]'
                }`}
              >
                <Radio className="w-3.5 h-3.5" />
                <span>Live Radar</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('auditor')}
                className={`cursor-pointer flex items-center gap-1.5 px-3 py-1 text-[12.5px] font-sans font-medium rounded-[2px] transition-colors ${
                  activeTab === 'auditor'
                    ? 'bg-[var(--fg)] text-[var(--bg)]'
                    : 'text-[var(--muted)] hover:text-[var(--fg)]'
                }`}
              >
                <FileSearch className="w-3.5 h-3.5" />
                <span>Draft Auditor</span>
              </button>
            </nav>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={dark ? 'Switch to light theme' : 'Switch to dark theme'}
              className="cursor-pointer inline-flex h-8 w-8 items-center justify-center border border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--fg)] hover:border-[var(--border-strong)] rounded-[3px]"
            >
              {dark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 sm:px-6 py-7 space-y-8 page-fade">
        {activeTab === 'radar' ? (
          <section className="space-y-5">
            {/* Compact Masthead */}
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between border-b border-[var(--border)] pb-5">
              <div className="space-y-1 max-w-2xl">
                <h1 className="font-serif text-[28px] sm:text-[32px] font-medium leading-tight tracking-tight text-[var(--fg)]">
                  Live Tech &amp; AI Signal Radar
                </h1>
                <p className="font-sans text-[14px] text-[var(--muted)] leading-relaxed">
                  Real-time engineering stories ranked across 9 open indexes (Hacker News, arXiv, GitHub Rising, Hugging Face, Lobste.rs, Tech Press) with hybrid BM25 and cross-source corroboration.
                </p>
              </div>
              <div className="flex items-center gap-2 font-mono text-[11.5px] text-[var(--muted)] tabular-nums shrink-0">
                <span>
                  {scannedAt ? `Updated ${formatRelativeTime(scannedAt)}` : 'Scanning wire…'}
                </span>
                {radarCached && <span>· cached</span>}
                <button
                  type="button"
                  onClick={() => void loadRadar({ refresh: true })}
                  disabled={loadingRadar}
                  className="cursor-pointer inline-flex items-center gap-1.5 px-2.5 py-1.5 border border-[var(--border)] bg-[var(--surface)] text-[var(--fg)] hover:border-[var(--border-strong)] disabled:opacity-50 rounded-[3px]"
                >
                  <RefreshCw className={`w-3 h-3 ${loadingRadar ? 'animate-spin' : ''}`} />
                  <span>Refresh</span>
                </button>
              </div>
            </div>

            {/* Filter & Search Toolbar */}
            <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
              <div className="flex flex-wrap items-center gap-1.5">
                {BEATS.map((item) => {
                  const active = beat === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setBeat(item.id)}
                      className={`cursor-pointer px-3 py-1.5 text-[12.5px] font-sans font-medium border rounded-[3px] transition-colors ${
                        active
                          ? 'bg-[var(--fg)] text-[var(--bg)] border-[var(--fg)]'
                          : 'bg-[var(--surface)] text-[var(--muted)] border-[var(--border)] hover:text-[var(--fg)] hover:border-[var(--border-strong)]'
                      }`}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="flex items-center border border-[var(--border)] bg-[var(--surface)] rounded-[3px] p-0.5 font-mono text-[11.5px]">
                  {(['24h', '7d'] as const).map((w) => (
                    <button
                      key={w}
                      type="button"
                      onClick={() => setTimeWindow(w)}
                      className={`cursor-pointer px-2.5 py-1 rounded-[2px] ${
                        timeWindow === w
                          ? 'bg-[var(--fg)] text-[var(--bg)]'
                          : 'text-[var(--muted)] hover:text-[var(--fg)]'
                      }`}
                    >
                      {w}
                    </button>
                  ))}
                </div>

                <form onSubmit={handleSearchSubmit} className="flex items-center gap-1.5 flex-1 sm:flex-initial">
                  <div className="relative flex-1 sm:w-64">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[var(--muted)]" />
                    <input
                      type="text"
                      value={searchInput}
                      onChange={(e) => setSearchInput(e.target.value)}
                      placeholder="Filter keyword (e.g. Postgres, RAG)…"
                      className="h-8 w-full pl-8 pr-3 border border-[var(--border)] bg-[var(--surface)] text-[13px] font-sans text-[var(--fg)] placeholder:text-[var(--muted)]/70 rounded-[3px]"
                    />
                  </div>
                  <button
                    type="submit"
                    className="cursor-pointer h-8 px-3 border border-[var(--border)] bg-[var(--surface)] text-[12px] font-mono text-[var(--fg)] hover:border-[var(--border-strong)] rounded-[3px]"
                  >
                    Filter
                  </button>
                  {submittedQuery && (
                    <button
                      type="button"
                      onClick={() => {
                        setSearchInput('');
                        setSubmittedQuery('');
                      }}
                      className="cursor-pointer h-8 px-2 text-[12px] font-mono text-[var(--muted)] hover:text-[var(--fg)]"
                    >
                      Clear
                    </button>
                  )}
                </form>
              </div>
            </div>

            {/* Wire Feed */}
            {radarError && (
              <div className="border border-rose-500/30 bg-rose-500/5 px-4 py-3 text-[13px] text-rose-700 dark:text-rose-400 rounded-[3px]">
                {radarError}
              </div>
            )}

            <div className="border border-[var(--border)] bg-[var(--surface)] rounded-[3px] overflow-hidden">
              {loadingRadar && signals.length === 0 ? (
                <div className="divide-y divide-[var(--border)]">
                  {Array.from({ length: 6 }).map((_, idx) => (
                    <div key={idx} className="px-4 py-4 space-y-2">
                      <div className="h-3 w-48 bg-[var(--bg)] animate-pulse" />
                      <div className="h-5 w-3/4 bg-[var(--bg)] animate-pulse" />
                      <div className="h-3.5 w-2/3 bg-[var(--bg)] animate-pulse" />
                    </div>
                  ))}
                </div>
              ) : signals.length === 0 ? (
                <div className="px-6 py-12 text-center space-y-2">
                  <p className="font-serif text-[19px] text-[var(--fg)]">No matching signals found</p>
                  <p className="font-sans text-[13.5px] text-[var(--muted)]">
                    Try switching to the 7d window or clearing your keyword filter.
                  </p>
                </div>
              ) : (
                <ul className="divide-y divide-[var(--border)]">
                  {signals.map((sig, idx) => {
                    const host = getHostname(sig.url);
                    const corroborated = (sig.corroborationCount || 1) > 1;
                    const showSponsorAfterThis =
                      idx === 2 && monetization?.enabled && monetization?.sponsorEnabled;

                    return (
                      <li key={`${sig.id}_${idx}`}>
                        <article className="group px-4 sm:px-5 py-4 hover:bg-[var(--bg)]/55 transition-colors">
                          <div className="flex items-start justify-between gap-4">
                            <div className="min-w-0 space-y-1.5 flex-1">
                              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[11px] text-[var(--muted)] tabular-nums">
                                <span className="text-[var(--fg)] font-medium">{sig.source}</span>
                                <span>·</span>
                                <span>{formatRelativeTime(sig.publishedAt)}</span>
                                {host && (
                                  <>
                                    <span>·</span>
                                    <span className="truncate max-w-[200px]">{host}</span>
                                  </>
                                )}
                                {corroborated && (
                                  <>
                                    <span>·</span>
                                    <span className="text-[var(--accent)] font-medium">
                                      {sig.corroborationCount}× corroborated
                                    </span>
                                  </>
                                )}
                                {sig.isBreakout && (
                                  <>
                                    <span>·</span>
                                    <span className="text-[var(--accent)] font-medium uppercase">
                                      Breakout
                                    </span>
                                  </>
                                )}
                              </div>

                              <a
                                href={sig.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="block font-serif text-[18px] sm:text-[19px] font-medium leading-snug text-[var(--fg)] group-hover:text-[var(--accent)] transition-colors"
                              >
                                {sig.title}
                              </a>

                              {sig.whyNow && (
                                <p className="font-sans text-[13.5px] leading-relaxed text-[var(--muted)] line-clamp-2">
                                  {sig.whyNow}
                                </p>
                              )}
                            </div>

                            <div className="flex flex-col items-end gap-2 shrink-0 pt-0.5">
                              <span
                                title="Hybrid BM25 + RRF + Recency Rank Score"
                                className="font-mono text-[11.5px] text-[var(--muted)] tabular-nums border border-[var(--border)] bg-[var(--bg)] px-2 py-0.5 rounded-[2px]"
                              >
                                {Math.round(sig.relevanceScore ?? sig.points ?? 50)}
                              </span>
                              <a
                                href={sig.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                aria-label={`Open ${sig.title}`}
                                className="text-[var(--muted)] group-hover:text-[var(--accent)]"
                              >
                                <ArrowUpRight className="w-4 h-4" />
                              </a>
                            </div>
                          </div>
                        </article>

                        {/* Configurable Inline Sponsor Slot (Pocket Money) */}
                        {showSponsorAfterThis && monetization && (
                          <div className="border-t border-[var(--border)] bg-[var(--bg)]/80 px-4 sm:px-5 py-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                            <div className="space-y-0.5">
                              <div className="flex items-center gap-2 font-mono text-[10.5px] uppercase tracking-wider text-[var(--accent)]">
                                <span>{monetization.sponsorLabel || 'Weekly Sponsor Slot'}</span>
                              </div>
                              <p className="font-sans text-[13.5px] text-[var(--fg)]">
                                {monetization.sponsorPitch}
                              </p>
                            </div>
                            {monetization.sponsorUrl && (
                              <a
                                href={monetization.sponsorUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1.5 self-start sm:self-center shrink-0 px-3 py-1.5 border border-[var(--border-strong)] bg-[var(--surface)] text-[12px] font-mono text-[var(--fg)] hover:border-[var(--accent)] hover:text-[var(--accent)] rounded-[3px]"
                              >
                                <span>Sponsor</span>
                                <ArrowUpRight className="w-3.5 h-3.5" />
                              </a>
                            )}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </section>
        ) : (
          /* TAB 2: Instant Client-Side Anti-AI & Technical Draft Auditor ($0) */
          <section className="space-y-5">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between border-b border-[var(--border)] pb-5">
              <div className="space-y-1 max-w-2xl">
                <h1 className="font-serif text-[28px] sm:text-[32px] font-medium leading-tight tracking-tight text-[var(--fg)]">
                  Anti-AI &amp; Technical Draft Auditor
                </h1>
                <p className="font-sans text-[14px] text-[var(--muted)] leading-relaxed">
                  Runs 100% locally in your browser with zero tracking. Checks sentence burstiness rhythm, banned LLM clichés, fictional placeholder personas, evidence grounding, and SEO metadata bounds.
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setDraftTitle(SAMPLE_AI_SLOP.title);
                    setDraftExcerpt(SAMPLE_AI_SLOP.excerpt);
                    setDraftBody(SAMPLE_AI_SLOP.body);
                  }}
                  className="cursor-pointer inline-flex items-center gap-1.5 px-3 py-1.5 border border-[var(--border)] bg-[var(--surface)] text-[12px] font-mono text-[var(--fg)] hover:border-[var(--border-strong)] rounded-[3px]"
                >
                  <Sparkles className="w-3.5 h-3.5 text-[var(--accent)]" />
                  <span>Load AI-Slop Sample</span>
                </button>
                {(draftTitle || draftExcerpt || draftBody) && (
                  <button
                    type="button"
                    onClick={() => {
                      setDraftTitle('');
                      setDraftExcerpt('');
                      setDraftBody('');
                    }}
                    className="cursor-pointer px-2.5 py-1.5 text-[12px] font-mono text-[var(--muted)] hover:text-[var(--fg)]"
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              {/* Editor Column */}
              <div className="lg:col-span-7 space-y-4 border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5 rounded-[3px]">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label htmlFor="audit-title" className="font-mono text-[11px] uppercase tracking-wider text-[var(--muted)]">
                      Headline
                    </label>
                    <span className="font-mono text-[11px] text-[var(--muted)] tabular-nums">
                      {draftTitle.trim().length} chars
                    </span>
                  </div>
                  <input
                    id="audit-title"
                    type="text"
                    value={draftTitle}
                    onChange={(e) => setDraftTitle(e.target.value)}
                    placeholder="Paste your article title…"
                    className="w-full h-10 px-3 border border-[var(--border)] bg-[var(--bg)] font-serif text-[17px] text-[var(--fg)] placeholder:text-[var(--muted)]/60 rounded-[3px]"
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label htmlFor="audit-excerpt" className="font-mono text-[11px] uppercase tracking-wider text-[var(--muted)]">
                      Meta Excerpt / Deck
                    </label>
                    <span className="font-mono text-[11px] text-[var(--muted)] tabular-nums">
                      {draftExcerpt.trim().length} / 155
                    </span>
                  </div>
                  <input
                    id="audit-excerpt"
                    type="text"
                    value={draftExcerpt}
                    onChange={(e) => setDraftExcerpt(e.target.value)}
                    placeholder="1-2 crisp sentences summarizing the concrete takeaway…"
                    className="w-full h-9 px-3 border border-[var(--border)] bg-[var(--bg)] font-sans text-[13.5px] text-[var(--fg)] placeholder:text-[var(--muted)]/60 rounded-[3px]"
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label htmlFor="audit-body" className="font-mono text-[11px] uppercase tracking-wider text-[var(--muted)]">
                      Markdown Body
                    </label>
                    <span className="font-mono text-[11px] text-[var(--muted)] tabular-nums">
                      {detectedDraftSources.length} URLs detected
                    </span>
                  </div>
                  <textarea
                    id="audit-body"
                    rows={15}
                    value={draftBody}
                    onChange={(e) => setDraftBody(e.target.value)}
                    placeholder="Paste your technical blog post or newsletter draft in Markdown…"
                    className="w-full p-3 border border-[var(--border)] bg-[var(--bg)] font-mono text-[13px] leading-relaxed text-[var(--fg)] placeholder:text-[var(--muted)]/60 rounded-[3px] resize-y"
                  />
                </div>
              </div>

              {/* Scorecard Column */}
              <div className="lg:col-span-5 space-y-4">
                {!auditReport ? (
                  <div className="border border-[var(--border)] bg-[var(--surface)] p-6 rounded-[3px] space-y-3">
                    <p className="font-serif text-[19px] text-[var(--fg)]">
                      Instant Deterministic Scorecard
                    </p>
                    <p className="font-sans text-[13.5px] text-[var(--muted)] leading-relaxed">
                      Paste a draft on the left—or click <span className="text-[var(--fg)] font-medium">Load AI-Slop Sample</span>—to inspect burstiness cadence, cliché flags, fictional placeholder names, and grounding density in real time.
                    </p>
                    <div className="border-t border-[var(--border)] pt-3 grid grid-cols-2 gap-3 font-mono text-[11.5px] text-[var(--muted)]">
                      <div>✓ Zero API calls</div>
                      <div>✓ Private in browser</div>
                      <div>✓ 40+ AI cliché checks</div>
                      <div>✓ Burstiness variance</div>
                    </div>
                  </div>
                ) : (
                  <div className="border border-[var(--border)] bg-[var(--surface)] rounded-[3px] overflow-hidden">
                    {/* Verdict Header */}
                    <div className="px-4 py-3.5 border-b border-[var(--border)] flex items-center justify-between gap-3 bg-[var(--bg)]/60">
                      <div className="flex items-center gap-2.5">
                        <span
                          className={`inline-block w-2 h-2 rounded-full ${
                            auditReport.passed ? 'bg-emerald-600' : 'bg-[var(--accent)]'
                          }`}
                        />
                        <span className="font-mono text-[12px] font-semibold uppercase tracking-wider text-[var(--fg)]">
                          {auditReport.passed ? 'Editorial Gate Passed' : 'Needs Revision'}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleCopyAuditReport()}
                        className="cursor-pointer inline-flex items-center gap-1.5 px-2.5 py-1 border border-[var(--border)] bg-[var(--surface)] font-mono text-[11px] text-[var(--fg)] hover:border-[var(--border-strong)] rounded-[2px]"
                      >
                        {copiedReport ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                        <span>{copiedReport ? 'Copied' : 'Copy Report'}</span>
                      </button>
                    </div>

                    {/* 4-Cell Metric Strip */}
                    <div className="grid grid-cols-2 divide-x divide-y divide-[var(--border)] border-b border-[var(--border)]">
                      <div className="p-3.5">
                        <div className="font-mono text-[10.5px] uppercase tracking-wider text-[var(--muted)]">
                          Word Count
                        </div>
                        <div className="mt-1 font-mono text-[22px] font-medium tabular-nums text-[var(--fg)]">
                          {auditReport.wordCount}
                        </div>
                      </div>
                      <div className="p-3.5">
                        <div className="font-mono text-[10.5px] uppercase tracking-wider text-[var(--muted)]">
                          Burstiness Rhythm
                        </div>
                        <div className="mt-1 font-mono text-[22px] font-medium tabular-nums text-[var(--fg)]">
                          {auditReport.burstinessScore ?? 0}
                          <span className="text-[12px] text-[var(--muted)]">/100</span>
                        </div>
                      </div>
                      <div className="p-3.5">
                        <div className="font-mono text-[10.5px] uppercase tracking-wider text-[var(--muted)]">
                          Grounding Density
                        </div>
                        <div className="mt-1 font-mono text-[22px] font-medium tabular-nums text-[var(--fg)]">
                          {auditReport.groundingScore ?? 0}
                          <span className="text-[12px] text-[var(--muted)]">/100</span>
                        </div>
                      </div>
                      <div className="p-3.5">
                        <div className="font-mono text-[10.5px] uppercase tracking-wider text-[var(--muted)]">
                          AI Clichés Found
                        </div>
                        <div
                          className={`mt-1 font-mono text-[22px] font-medium tabular-nums ${
                            auditReport.clichesFound.length > 0 ? 'text-[var(--accent)]' : 'text-emerald-700 dark:text-emerald-400'
                          }`}
                        >
                          {auditReport.clichesFound.length}
                        </div>
                      </div>
                    </div>

                    {/* Diagnostics Breakdown */}
                    <div className="p-4 space-y-4 text-[13px]">
                      <div className="space-y-1.5">
                        <div className="font-mono text-[11px] uppercase tracking-wider text-[var(--muted)]">
                          Flagged AI Clichés ({auditReport.clichesFound.length})
                        </div>
                        {auditReport.clichesFound.length === 0 ? (
                          <p className="font-sans text-[13px] text-[var(--muted)]">
                            Clean — zero robotic LLM tropes detected.
                          </p>
                        ) : (
                          <div className="flex flex-wrap gap-1.5">
                            {auditReport.clichesFound.map((phrase) => (
                              <span
                                key={phrase}
                                className="px-2 py-0.5 border border-[var(--accent)]/40 bg-[var(--accent)]/8 font-mono text-[11.5px] text-[var(--accent)] rounded-[2px]"
                              >
                                “{phrase}”
                              </span>
                            ))}
                          </div>
                        )}
                      </div>

                      {auditReport.personaNamesFlagged.length > 0 && (
                        <div className="space-y-1.5 border-t border-[var(--border)] pt-3">
                          <div className="font-mono text-[11px] uppercase tracking-wider text-[var(--accent)]">
                            Fictional Placeholder Personas
                          </div>
                          <p className="font-sans text-[12.5px] text-[var(--muted)]">
                            Detected generic synthetic names: {auditReport.personaNamesFlagged.join(', ')}. Replace with concrete systems or real teams.
                          </p>
                        </div>
                      )}

                      <div className="space-y-1.5 border-t border-[var(--border)] pt-3">
                        <div className="font-mono text-[11px] uppercase tracking-wider text-[var(--muted)]">
                          Structure &amp; Metadata Notes
                        </div>
                        {auditReport.markdownIssues.length === 0 ? (
                          <p className="font-sans text-[13px] text-[var(--muted)]">
                            Markdown headings, code fences, and structure look solid.
                          </p>
                        ) : (
                          <ul className="space-y-1 font-sans text-[13px] text-[var(--fg)] list-disc pl-4">
                            {auditReport.markdownIssues.map((issue) => (
                              <li key={issue}>{issue}</li>
                            ))}
                          </ul>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </section>
        )}

        {/* Pocket-Money Support & Pro Kit Strip (Configurable in /studio) */}
        {showFooterCards && monetization && (
          <section className="border-t border-[var(--border)] pt-7">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="border border-[var(--border)] bg-[var(--surface)] p-5 rounded-[3px] flex flex-col justify-between gap-4">
                <div className="space-y-1.5">
                  <div className="font-mono text-[10.5px] uppercase tracking-wider text-[var(--muted)]">
                    Support Free Tools
                  </div>
                  <h2 className="font-serif text-[20px] font-medium text-[var(--fg)]">
                    {monetization.tipLabel}
                  </h2>
                  <p className="font-sans text-[13.5px] text-[var(--muted)] leading-relaxed">
                    {monetization.tipNote}
                  </p>
                </div>
                {monetization.tipUrl ? (
                  <div>
                    <a
                      href={monetization.tipUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[var(--fg)] text-[var(--bg)] font-mono text-[12px] hover:opacity-90 rounded-[3px]"
                    >
                      <span>{monetization.tipLabel}</span>
                      <ArrowUpRight className="w-3.5 h-3.5" />
                    </a>
                  </div>
                ) : null}
              </div>

              {monetization.proKitEnabled && (
                <div className="border border-[var(--border)] bg-[var(--surface)] p-5 rounded-[3px] flex flex-col justify-between gap-4">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[10.5px] uppercase tracking-wider text-[var(--accent)]">
                        Digital Kit
                      </span>
                      <span className="font-mono text-[11.5px] text-[var(--fg)] tabular-nums">
                        {monetization.proKitPriceLabel}
                      </span>
                    </div>
                    <h2 className="font-serif text-[20px] font-medium text-[var(--fg)]">
                      {monetization.proKitTitle}
                    </h2>
                    <p className="font-sans text-[13.5px] text-[var(--muted)] leading-relaxed">
                      {monetization.proKitDescription}
                    </p>
                  </div>
                  {monetization.proKitUrl ? (
                    <div>
                      <a
                        href={monetization.proKitUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 border border-[var(--border-strong)] bg-[var(--bg)] text-[var(--fg)] font-mono text-[12px] hover:border-[var(--accent)] hover:text-[var(--accent)] rounded-[3px]"
                      >
                        <span>Get the Kit</span>
                        <ArrowUpRight className="w-3.5 h-3.5" />
                      </a>
                    </div>
                  ) : null}
                </div>
              )}
            </div>
          </section>
        )}
      </main>

      <footer className="border-t border-[var(--border)] py-4">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 flex flex-wrap items-center justify-between gap-2 font-mono text-[11.5px] text-[var(--muted)]">
          <span>SignalDesk — Independent Tech Signal Radar &amp; Writing Auditor</span>
          <span>9 open sources · Client-side auditor · Zero trackers</span>
        </div>
      </footer>
    </div>
  );
}
