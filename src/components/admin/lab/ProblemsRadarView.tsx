import { useMemo, useState } from 'react';
import {
  ArrowRight,
  Bookmark,
  BookmarkCheck,
  ChevronDown,
  ChevronUp,
  Cpu,
  ExternalLink,
  Filter,
  FlaskConical,
  Laptop,
  Loader2,
  Plus,
  Search,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react';
import type {
  FilteredOutItem,
  LabExecutionTier,
  ProblemCandidate,
  ProblemRadarScanConfig,
} from '../../../types.ts';
import { DOMAIN_PRESETS } from '../../../utils/labSafetyAndBundle.ts';
import { verifyReferenceUrl } from '../../../services/autopilotService.ts';

interface ProblemsRadarViewProps {
  problems: ProblemCandidate[];
  hiddenBelowThreshold: ProblemCandidate[];
  filteredOut: FilteredOutItem[];
  savedProblems: ProblemCandidate[];
  scanConfig: ProblemRadarScanConfig;
  onChangeScanConfig: (next: ProblemRadarScanConfig) => void;
  scanning: boolean;
  scanStats: {
    rawFetched: number;
    ruleFilteredCount: number;
    modelFilteredCount: number;
    verifiedCount: number;
    clusteredCount: number;
    visibleCount: number;
    hiddenBelowThresholdCount: number;
    minScoreThreshold: number;
    modelUsed: string;
    sourcesQueried: string[];
  } | null;
  onScanProblems: (query: string, forceRefresh?: boolean) => Promise<void>;
  onToggleSaveProblem: (problem: ProblemCandidate) => Promise<void>;
  onStartLabFromProblem: (problem: ProblemCandidate) => Promise<void>;
  onStartCustomLab: (params: {
    title: string;
    problemStatement: string;
    libraries?: string[];
    referenceUrl?: string;
    verifiedStatus?: number;
  }) => Promise<void>;
  onNotify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}

const TIER_META: Record<
  LabExecutionTier,
  { label: string; short: string; icon: typeof Cpu }
> = {
  github_actions_cpu: {
    label: 'GitHub Actions CPU',
    short: 'Actions CPU',
    icon: Cpu,
  },
  colab_heavy: {
    label: 'Google Colab (GPU/Files)',
    short: 'Colab Heavy',
    icon: FlaskConical,
  },
  browser_quick: {
    label: 'Browser Quick',
    short: 'Browser Quick',
    icon: Laptop,
  },
};

export default function ProblemsRadarView({
  problems,
  hiddenBelowThreshold,
  filteredOut,
  savedProblems,
  scanConfig,
  onChangeScanConfig,
  scanning,
  scanStats,
  onScanProblems,
  onToggleSaveProblem,
  onStartLabFromProblem,
  onStartCustomLab,
  onNotify,
}: ProblemsRadarViewProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [topicInput, setTopicInput] = useState('');
  const [showFilters, setShowFilters] = useState(false);
  const [showFilteredAudit, setShowFilteredAudit] = useState(false);
  const [showHiddenLow, setShowHiddenLow] = useState(false);
  const [listView, setListView] = useState<'scan' | 'saved'>('scan');
  const [expandedRubricIds, setExpandedRubricIds] = useState<Record<string, boolean>>({});
  const [expandedExcerptUrls, setExpandedExcerptUrls] = useState<Record<string, boolean>>({});

  // Prominent custom problem builder
  const [customTitle, setCustomTitle] = useState('');
  const [customStatement, setCustomStatement] = useState('');
  const [customLibs, setCustomLibs] = useState('');
  const [customUrl, setCustomUrl] = useState('');
  const [startingCustom, setStartingCustom] = useState(false);

  const activeTopics = scanConfig.topics || [];
  const savedIdSet = useMemo(() => new Set(savedProblems.map((p) => p.id)), [savedProblems]);
  const displayedProblems = listView === 'saved' ? savedProblems : problems;

  const toggleTopic = (topic: string) => {
    const clean = topic.trim();
    if (!clean) return;
    const exists = activeTopics.some((t) => t.toLowerCase() === clean.toLowerCase());
    const nextTopics = exists
      ? activeTopics.filter((t) => t.toLowerCase() !== clean.toLowerCase())
      : [...activeTopics, clean].slice(0, 8);
    onChangeScanConfig({
      ...scanConfig,
      topics: nextTopics,
    });
  };

  const handleAddCustomTopic = () => {
    const clean = topicInput.trim();
    if (!clean) return;
    if (!activeTopics.some((t) => t.toLowerCase() === clean.toLowerCase())) {
      onChangeScanConfig({
        ...scanConfig,
        topics: [...activeTopics, clean].slice(0, 8),
      });
    }
    setTopicInput('');
  };

  const handleStartCustomSubmit = async () => {
    if (!customTitle.trim() || !customStatement.trim()) {
      onNotify('Enter a problem title and statement first.', 'error');
      return;
    }
    setStartingCustom(true);
    try {
      let verifiedStatus: number | undefined;
      let cleanUrl = customUrl.trim();
      if (cleanUrl) {
        const res = await verifyReferenceUrl(cleanUrl);
        if (!res.ok) {
          onNotify(res.reason || `URL returned HTTP ${res.status}.`, 'error');
          setStartingCustom(false);
          return;
        }
        verifiedStatus = res.status;
      } else {
        cleanUrl = '';
      }
      const parsedLibs = customLibs
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 10);
      await onStartCustomLab({
        title: customTitle.trim(),
        problemStatement: customStatement.trim(),
        libraries: parsedLibs.length > 0 ? parsedLibs : undefined,
        referenceUrl: cleanUrl || undefined,
        verifiedStatus,
      });
      setCustomTitle('');
      setCustomStatement('');
      setCustomLibs('');
      setCustomUrl('');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to start custom lab.', 'error');
    } finally {
      setStartingCustom(false);
    }
  };

  const renderProblemCard = (problem: ProblemCandidate) => {
    const isSaved = savedIdSet.has(problem.id);
    const rubricOpen = Boolean(expandedRubricIds[problem.id]);
    const tierKey: LabExecutionTier = problem.executionTier || 'github_actions_cpu';
    const tierInfo = TIER_META[tierKey];
    const TierIcon = tierInfo.icon;
    const isResearch = problem.signalKind === 'research_signal';

    return (
      <article
        key={problem.id}
        className="border border-[var(--border)] bg-[var(--surface)] rounded-[6px] p-4 space-y-3 min-w-0"
      >
        {/* Top Metadata Bar: Score, Rank, Signal Kind, Tier */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] font-mono">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0">
            <span className="font-semibold text-[var(--accent-text)] tabular-nums text-[13px]">
              {problem.rubric.totalScore}/100
            </span>
            {typeof problem.rank === 'number' && (
              <span className="text-[var(--muted)] tabular-nums">
                · #{problem.rank}
                {typeof problem.percentile === 'number' ? ` (Top ${problem.percentile}%)` : ''}
              </span>
            )}
            {isResearch && (
              <span className="text-amber-700 dark:text-amber-400 font-medium">
                · research signal
              </span>
            )}
          </div>

          <span className="inline-flex items-center gap-1.5 text-[11.5px] text-[var(--muted)]">
            <TierIcon className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
            <span>{tierInfo.short}</span>
          </span>
        </div>

        {/* Title & Summary */}
        <div className="space-y-1.5 min-w-0">
          <h3 className="font-serif text-[18px] leading-snug font-medium text-[var(--fg)] break-words">
            {problem.title}
          </h3>
          <p className="font-sans text-[13.5px] leading-relaxed text-[var(--fg)]/85 break-words">
            {problem.anonymizedSummary}
          </p>
          {problem.genericDirection && (
            <p className="font-sans text-[13px] text-[var(--muted)] break-words">
              <span className="font-medium text-[var(--fg)]">Experiment direction: </span>
              {problem.genericDirection}
            </p>
          )}
        </div>

        {/* Plain Metadata Line: Libraries & Topics (Zero static pills) */}
        <div className="font-mono text-[11.5px] text-[var(--muted)] flex flex-wrap gap-x-2 gap-y-1 break-words">
          {problem.suggestedLibraries && problem.suggestedLibraries.length > 0 && (
            <span>
              libs: {problem.suggestedLibraries.slice(0, 5).join(', ')}
            </span>
          )}
          {problem.stackTags.length > 0 && (
            <span>
              · topics: {problem.stackTags.slice(0, 4).join(' · ')}
            </span>
          )}
        </div>

        {/* Verified Source Links */}
        {problem.sources.length > 0 && (
          <div className="border-t border-[var(--border)] pt-2.5 space-y-2">
            <div className="font-mono text-[11px] uppercase tracking-wider text-[var(--muted)]">
              Verified Sources ({problem.sources.length})
            </div>
            <ul className="space-y-2">
              {problem.sources.map((src) => {
                const excerptKey = `${problem.id}:${src.url}`;
                const excerptOpen = Boolean(expandedExcerptUrls[excerptKey]);
                const statBits = [
                  src.site || src.platform,
                  typeof src.views === 'number' && src.views > 0 ? `${src.views} views` : null,
                  typeof src.answerCount === 'number' ? `${src.answerCount} answers` : null,
                  typeof src.reactions === 'number' && src.reactions > 0
                    ? `${src.reactions} reactions`
                    : null,
                  typeof src.comments === 'number' && src.comments > 0
                    ? `${src.comments} comments`
                    : null,
                ].filter(Boolean);

                return (
                  <li key={src.url} className="text-[12.5px] space-y-1 min-w-0">
                    <div className="flex items-start justify-between gap-2">
                      <a
                        href={src.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-[var(--accent-text)] hover:underline font-sans leading-snug break-words min-w-0 inline-flex items-start gap-1"
                      >
                        <ExternalLink className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                        <span className="break-words">{src.title}</span>
                      </a>
                      {src.apiExcerpt && (
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedExcerptUrls((prev) => ({
                              ...prev,
                              [excerptKey]: !prev[excerptKey],
                            }))
                          }
                          className="cursor-pointer shrink-0 font-mono text-[11px] text-[var(--muted)] hover:text-[var(--fg)] px-1.5 py-0.5"
                        >
                          {excerptOpen ? 'Hide excerpt' : 'Excerpt'}
                        </button>
                      )}
                    </div>
                    <div className="font-mono text-[11px] text-[var(--muted)] pl-4">
                      {statBits.join(' · ')}
                    </div>
                    {excerptOpen && src.apiExcerpt && (
                      <p className="font-sans text-[12px] text-[var(--muted)] bg-[var(--bg)] border border-[var(--border)] rounded-[4px] p-2.5 ml-4 break-words">
                        {src.apiExcerpt}
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        )}

        {/* Expandable 7-Dimension Rubric Breakdown */}
        <div className="border-t border-[var(--border)] pt-2">
          <button
            type="button"
            onClick={() =>
              setExpandedRubricIds((prev) => ({ ...prev, [problem.id]: !prev[problem.id] }))
            }
            className="cursor-pointer w-full flex items-center justify-between py-1.5 font-mono text-[11.5px] text-[var(--muted)] hover:text-[var(--fg)]"
          >
            <span>
              7-Dimension Rubric &amp; Prior Art ({problem.rubric.priorArtLinks?.length || 0} links)
            </span>
            {rubricOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </button>

          {rubricOpen && (
            <div className="mt-2 space-y-2.5 bg-[var(--bg)] border border-[var(--border)] rounded-[4px] p-3 text-[12px]">
              {problem.rubric.computedInCode && (
                <div className="font-mono text-[11px] text-[var(--muted)] pb-1.5 border-b border-[var(--border)]">
                  Code metrics: {problem.rubric.computedInCode.views} views ·{' '}
                  {problem.rubric.computedInCode.reactions} reactions ·{' '}
                  {problem.rubric.computedInCode.ageDays}d old ·{' '}
                  {Math.round(problem.rubric.computedInCode.unansweredRatio * 100)}% unanswered
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {[
                  {
                    label: 'Frequency & Recency (code)',
                    dim: problem.rubric.frequencyRecency,
                  },
                  {
                    label: 'Unanswered Gap (code)',
                    dim: problem.rubric.unansweredGap,
                  },
                  {
                    label: 'Prior Art Gap (API lookup)',
                    dim: problem.rubric.priorArt,
                  },
                  {
                    label: 'Measurability',
                    dim: problem.rubric.measurability,
                  },
                  {
                    label: 'Generalizability',
                    dim: problem.rubric.generalizability,
                  },
                  {
                    label: 'Stack Fit',
                    dim: problem.rubric.stackFit,
                  },
                  {
                    label: 'Free Compute',
                    dim: problem.rubric.freeCompute,
                  },
                ]
                  .filter((row) => Boolean(row.dim))
                  .map((row) => (
                    <div key={row.label} className="space-y-0.5 min-w-0">
                      <div className="flex items-center justify-between font-mono text-[11px]">
                        <span className="text-[var(--fg)] font-medium">{row.label}</span>
                        <span className="tabular-nums text-[var(--accent-text)]">
                          {row.dim!.score}/5
                        </span>
                      </div>
                      <p className="font-sans text-[11.5px] text-[var(--muted)] leading-snug">
                        {row.dim!.rationale}
                      </p>
                    </div>
                  ))}
              </div>

              {problem.rubric.priorArtLinks && problem.rubric.priorArtLinks.length > 0 && (
                <div className="pt-2 border-t border-[var(--border)] space-y-1">
                  <div className="font-mono text-[11px] text-[var(--muted)]">
                    Prior Art Found (official GitHub / Stack Overflow):
                  </div>
                  <ul className="space-y-1">
                    {problem.rubric.priorArtLinks.map((pa) => (
                      <li key={pa.url} className="text-[12px] font-sans">
                        <a
                          href={pa.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-[var(--accent-text)] hover:underline inline-flex items-center gap-1 break-words"
                        >
                          <ExternalLink className="w-3 h-3 shrink-0" />
                          <span>{pa.title}</span>
                          {typeof pa.stars === 'number' && (
                            <span className="font-mono text-[10.5px] text-[var(--muted)]">
                              ({pa.stars}★)
                            </span>
                          )}
                        </a>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {problem.executionReason && (
                <div className="pt-1.5 border-t border-[var(--border)] font-sans text-[11.5px] text-[var(--muted)]">
                  <span className="font-medium text-[var(--fg)]">Execution lane: </span>
                  {tierInfo.label} — {problem.executionReason}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Action Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--border)]">
          <button
            type="button"
            onClick={() => void onToggleSaveProblem(problem)}
            className="cursor-pointer min-h-[44px] px-3 py-2 border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)] rounded-[5px] font-sans text-[13px] text-[var(--fg)] inline-flex items-center gap-1.5"
          >
            {isSaved ? (
              <>
                <BookmarkCheck className="w-4 h-4 text-[var(--accent)]" />
                <span>Saved</span>
              </>
            ) : (
              <>
                <Bookmark className="w-4 h-4 text-[var(--muted)]" />
                <span>Save</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => void onStartLabFromProblem(problem)}
            className="cursor-pointer min-h-[44px] px-4 py-2 bg-[var(--fg)] text-[var(--bg)] hover:opacity-90 rounded-[5px] font-sans text-[13px] font-medium inline-flex items-center gap-1.5"
          >
            <span>Open Lab</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      </article>
    );
  };

  return (
    <div className="space-y-5 min-w-0">
      {/* 4-Stage End-to-End Lab Workflow Guide */}
      <section className="border border-[var(--border)] bg-[var(--surface)] rounded-[6px] p-3.5">
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 text-[12px]">
          {[
            { num: '1', title: 'Define or Discover', sub: 'Own business problem or scan APIs' },
            { num: '2', title: 'Brainstorm & Code', sub: 'Architecture + runnable Python/SQL' },
            { num: '3', title: 'Run & Gemini Debug', sub: 'Browser, Actions CPU, or Colab' },
            { num: '4', title: 'Blog & Publish', sub: 'Push clean repo, write & go live' },
          ].map((s) => (
            <div
              key={s.num}
              className="border border-[var(--border)] bg-[var(--bg)] rounded-[5px] px-3 py-2 space-y-0.5 min-w-0"
            >
              <div className="font-mono text-[11px] font-semibold text-[var(--accent-text)]">
                STEP {s.num} · {s.title}
              </div>
              <div className="font-sans text-[12px] text-[var(--muted)] leading-snug">
                {s.sub}
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Primary Section A: Define Your Own Business Problem */}
      <section className="border border-[var(--accent)]/40 bg-[var(--surface)] rounded-[6px] p-4 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="space-y-0.5">
            <div className="font-mono text-[11px] uppercase tracking-wider text-[var(--accent-text)]">
              Bring Your Own Business Case
            </div>
            <h3 className="font-serif text-[20px] font-medium text-[var(--fg)]">
              Define Your Own Business Problem
            </h3>
            <p className="font-sans text-[13px] text-[var(--muted)]">
              Describe what your team needs solved. SignalDesk tailors starter code, recommends open-source Python stacks, and opens Step 2 Brainstorming immediately.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
          <input
            type="text"
            value={customTitle}
            onChange={(e) => setCustomTitle(e.target.value)}
            placeholder="Problem title (e.g. Redact PII from company logs before sending to LLM)"
            className="w-full min-h-[42px] px-3 py-2 bg-[var(--bg)] border border-[var(--border)] rounded-[5px] font-sans text-[13px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
          />
          <input
            type="text"
            value={customLibs}
            onChange={(e) => setCustomLibs(e.target.value)}
            placeholder="Optional libraries/stack (e.g. presidio-analyzer, spacy, duckdb)"
            className="w-full min-h-[42px] px-3 py-2 bg-[var(--bg)] border border-[var(--border)] rounded-[5px] font-mono text-[12px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
          />
        </div>

        <textarea
          value={customStatement}
          onChange={(e) => setCustomStatement(e.target.value)}
          rows={3}
          placeholder="Describe the engineering bottleneck, real-world constraints (latency, privacy, budget, accuracy), and what a measurable win looks like…"
          className="w-full px-3 py-2.5 bg-[var(--bg)] border border-[var(--border)] rounded-[5px] font-sans text-[13px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
        />

        <div className="flex flex-col sm:flex-row gap-2">
          <input
            type="url"
            value={customUrl}
            onChange={(e) => setCustomUrl(e.target.value)}
            placeholder="Optional public HTTPS reference URL (docs, GitHub issue, paper — verified live)"
            className="flex-1 min-h-[42px] px-3 py-2 bg-[var(--bg)] border border-[var(--border)] rounded-[5px] font-mono text-[12px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
          />
          <button
            type="button"
            onClick={() => void handleStartCustomSubmit()}
            disabled={startingCustom}
            className="cursor-pointer min-h-[44px] px-4 py-2 bg-[var(--fg)] text-[var(--bg)] hover:opacity-90 disabled:opacity-50 rounded-[5px] font-sans text-[13.5px] font-medium inline-flex items-center justify-center gap-2 shrink-0"
          >
            {startingCustom ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Building Lab &amp; Starter Code…</span>
              </>
            ) : (
              <>
                <span>Create Lab &amp; Brainstorm</span>
                <ArrowRight className="w-4 h-4" />
              </>
            )}
          </button>
        </div>
      </section>

      {/* Primary Section B: Discovery Search & Topic Composer */}
      <section className="border border-[var(--border)] bg-[var(--surface)] rounded-[6px] p-4 space-y-4">
        <div className="space-y-1">
          <h3 className="font-serif text-[20px] font-medium text-[var(--fg)]">
            Or Discover Real Engineering Problems (10–16 Scored Candidates)
          </h3>
          <p className="font-sans text-[13px] text-[var(--muted)]">
            Uses free Gemini Google Search grounding alongside Stack Exchange, GitHub, Ask HN, and arXiv to surface real production use cases — automatically filtering out generic public announcements, launches, press releases, and library bugs.
          </p>
        </div>

        {/* Main Search Row */}
        <div className="flex flex-col sm:flex-row gap-2">
          <div className="relative flex-1 min-w-0">
            <Search className="w-4 h-4 text-[var(--muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !scanning) {
                  void onScanProblems(searchQuery, true);
                }
              }}
              placeholder="e.g. redact PII from company logs before LLM, PDF table extraction…"
              className="w-full min-h-[44px] pl-9 pr-3 py-2 bg-[var(--bg)] border border-[var(--border)] rounded-[5px] font-sans text-[13.5px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
            />
          </div>

          <button
            type="button"
            onClick={() => void onScanProblems(searchQuery, true)}
            disabled={scanning}
            className="cursor-pointer min-h-[44px] px-4 py-2 bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90 disabled:opacity-50 rounded-[5px] font-sans text-[13.5px] font-medium inline-flex items-center justify-center gap-2 shrink-0"
          >
            {scanning ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Scanning APIs…</span>
              </>
            ) : (
              <>
                <Sparkles className="w-4 h-4" />
                <span>Scan Problems</span>
              </>
            )}
          </button>
        </div>

        {/* Open Custom Topics + Editable Presets */}
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-mono text-[11.5px] text-[var(--muted)]">
              Topics ({activeTopics.length > 0 ? activeTopics.length : 'using query or default'})
            </span>
            <button
              type="button"
              onClick={() => setShowFilters((v) => !v)}
              className="cursor-pointer min-h-[36px] px-2.5 py-1 border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)] rounded-[4px] font-mono text-[11.5px] text-[var(--fg)] inline-flex items-center gap-1.5"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span>Sources &amp; Min Score ({scanConfig.minScore ?? 50})</span>
            </button>
          </div>

          {/* Preset toggles */}
          <div className="flex flex-wrap gap-1.5">
            {DOMAIN_PRESETS.map((preset) => {
              const selected = activeTopics.some(
                (t) => t.toLowerCase() === preset.label.toLowerCase(),
              );
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => toggleTopic(preset.label)}
                  className={`cursor-pointer min-h-[36px] px-2.5 py-1 rounded-[4px] border font-sans text-[12px] transition-colors ${
                    selected
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)] font-medium'
                      : 'border-[var(--border)] bg-[var(--bg)] text-[var(--muted)] hover:text-[var(--fg)]'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>

          {/* Custom Topic Adder */}
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={topicInput}
              onChange={(e) => setTopicInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleAddCustomTopic();
                }
              }}
              placeholder="Add any custom topic (e.g. HIPAA log scrubbing, OCR invoices)…"
              className="flex-1 min-w-[200px] min-h-[40px] px-3 py-1.5 bg-[var(--bg)] border border-[var(--border)] rounded-[4px] font-sans text-[12.5px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
            />
            <button
              type="button"
              onClick={handleAddCustomTopic}
              className="cursor-pointer min-h-[40px] px-3 py-1.5 border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)] rounded-[4px] font-mono text-[12px] text-[var(--fg)]"
            >
              + Add Topic
            </button>
          </div>

          {/* Active custom topics not in presets */}
          {activeTopics.filter(
            (t) => !DOMAIN_PRESETS.some((p) => p.label.toLowerCase() === t.toLowerCase()),
          ).length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              {activeTopics
                .filter(
                  (t) => !DOMAIN_PRESETS.some((p) => p.label.toLowerCase() === t.toLowerCase()),
                )
                .map((topic) => (
                  <button
                    key={topic}
                    type="button"
                    onClick={() => toggleTopic(topic)}
                    className="cursor-pointer min-h-[32px] px-2.5 py-1 border border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)] rounded-[4px] font-mono text-[11.5px] inline-flex items-center gap-1.5"
                  >
                    <span>{topic}</span>
                    <X className="w-3 h-3" />
                  </button>
                ))}
            </div>
          )}
        </div>

        {/* Collapsible Sources & Min Score Controls */}
        {showFilters && (
          <div className="border-t border-[var(--border)] pt-3 space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 font-sans text-[13px]">
              {[
                { key: 'enableStackOverflow', label: 'Stack Exchange (SO, AI, DS, SE)' },
                { key: 'enableGitHubIssues', label: 'GitHub Non-Bug Discussions' },
                { key: 'enableHackerNews', label: 'Ask HN (Algolia Q&A only)' },
                { key: 'enableArxiv', label: 'arXiv (tagged research signal)' },
                { key: 'enableGeminiSearchSupplement', label: 'Gemini Google Search (Free Grounding)' },
              ].map((src) => {
                const checked = Boolean(scanConfig[src.key as keyof ProblemRadarScanConfig]);
                return (
                  <label
                    key={src.key}
                    className="flex items-center gap-2 min-h-[36px] cursor-pointer text-[var(--fg)]"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) =>
                        onChangeScanConfig({
                          ...scanConfig,
                          [src.key]: e.target.checked,
                        })
                      }
                      className="w-4 h-4 accent-[var(--accent)]"
                    />
                    <span>{src.label}</span>
                  </label>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <label className="font-mono text-[12px] text-[var(--muted)]">
                Minimum absolute score to show:{' '}
                <strong className="text-[var(--fg)] tabular-nums">
                  {scanConfig.minScore ?? 50}/100
                </strong>
              </label>
              <input
                type="range"
                min={0}
                max={85}
                step={5}
                value={scanConfig.minScore ?? 50}
                onChange={(e) =>
                  onChangeScanConfig({
                    ...scanConfig,
                    minScore: Number(e.target.value),
                  })
                }
                className="w-44 accent-[var(--accent)]"
              />
            </div>
          </div>
        )}
      </section>

      {/* Scan Telemetry & Filtered-Out Audit Drawer */}
      {scanStats && (
        <div className="border border-[var(--border)] bg-[var(--surface)] rounded-[6px] px-4 py-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11.5px] text-[var(--muted)]">
            <div className="break-words">
              Fetched {scanStats.rawFetched} · Verified {scanStats.verifiedCount} · Shown{' '}
              <strong className="text-[var(--fg)]">{scanStats.visibleCount}</strong> (≥
              {scanStats.minScoreThreshold}) · Filtered {scanStats.ruleFilteredCount} by rule,{' '}
              {scanStats.modelFilteredCount} by model · {scanStats.modelUsed}
            </div>
            {filteredOut.length > 0 && (
              <button
                type="button"
                onClick={() => setShowFilteredAudit((v) => !v)}
                className="cursor-pointer inline-flex items-center gap-1 text-[var(--accent-text)] hover:underline shrink-0"
              >
                <Filter className="w-3.5 h-3.5" />
                <span>
                  Filtered Out ({filteredOut.length})
                </span>
              </button>
            )}
          </div>

          {showFilteredAudit && filteredOut.length > 0 && (
            <div className="border-t border-[var(--border)] pt-2.5 max-h-60 overflow-y-auto space-y-1.5">
              {filteredOut.map((item) => (
                <div
                  key={item.id}
                  className="text-[12px] flex flex-col sm:flex-row sm:items-center justify-between gap-1 py-1 border-b border-[var(--border)]/60 last:border-b-0"
                >
                  <div className="min-w-0">
                    <a
                      href={item.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[var(--fg)] hover:text-[var(--accent-text)] hover:underline break-words"
                    >
                      {item.title}
                    </a>
                    <span className="font-mono text-[11px] text-[var(--muted)] ml-2">
                      ({item.platform})
                    </span>
                  </div>
                  <span className="font-mono text-[11px] text-amber-700 dark:text-amber-400 shrink-0">
                    [{item.layer}] {item.rule}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Latest Scan vs Saved Backlog Switcher */}
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border)] pb-2">
        <div className="flex items-center gap-4 font-sans text-[13.5px]">
          <button
            type="button"
            onClick={() => setListView('scan')}
            className={`cursor-pointer pb-1 transition-colors ${
              listView === 'scan'
                ? 'font-semibold text-[var(--accent-text)] border-b-2 border-[var(--accent)]'
                : 'text-[var(--muted)] hover:text-[var(--fg)]'
            }`}
          >
            Ranked Results ({problems.length})
          </button>
          <button
            type="button"
            onClick={() => setListView('saved')}
            className={`cursor-pointer pb-1 transition-colors ${
              listView === 'saved'
                ? 'font-semibold text-[var(--accent-text)] border-b-2 border-[var(--accent)]'
                : 'text-[var(--muted)] hover:text-[var(--fg)]'
            }`}
          >
            Saved Backlog ({savedProblems.length})
          </button>
        </div>
      </div>

      {/* Results List */}
      {displayedProblems.length === 0 ? (
        <div className="border border-[var(--border)] bg-[var(--surface)] rounded-[6px] p-6 text-center space-y-2">
          <p className="font-sans text-[14px] font-medium text-[var(--fg)]">
            {listView === 'saved'
              ? 'No saved problems yet.'
              : 'Pick a topic or type a real problem above, then click Scan Problems.'}
          </p>
          <p className="font-sans text-[12.5px] text-[var(--muted)]">
            Every result is fetched from official APIs, filtered against library-bug noise, verified for URL-to-problem alignment, and scored on 7 dimensions.
          </p>
        </div>
      ) : (
        <div className="space-y-4">{displayedProblems.map(renderProblemCard)}</div>
      )}

      {/* Hidden Below Threshold Drawer */}
      {listView === 'scan' && hiddenBelowThreshold.length > 0 && (
        <section className="border border-[var(--border)] bg-[var(--surface)] rounded-[6px] p-4 space-y-3">
          <button
            type="button"
            onClick={() => setShowHiddenLow((v) => !v)}
            className="cursor-pointer w-full flex items-center justify-between font-mono text-[12px] text-[var(--muted)] hover:text-[var(--fg)]"
          >
            <span>
              Hidden below score threshold ({hiddenBelowThreshold.length} candidates &lt;{' '}
              {scanStats?.minScoreThreshold ?? scanConfig.minScore ?? 50})
            </span>
            {showHiddenLow ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </button>
          {showHiddenLow && (
            <div className="space-y-3 pt-2">{hiddenBelowThreshold.map(renderProblemCard)}</div>
          )}
        </section>
      )}
    </div>
  );
}
