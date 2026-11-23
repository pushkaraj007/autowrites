import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Bookmark,
  BookmarkCheck,
  Briefcase,
  Building2,
  Check,
  ChevronDown,
  ChevronUp,
  Compass,
  Copy,
  Cpu,
  Edit3,
  ExternalLink,
  Filter,
  FlaskConical,
  Globe,
  GraduationCap,
  Laptop,
  Loader2,
  Plus,
  Radar,
  Save,
  Search,
  SlidersHorizontal,
  Sparkles,
  Target,
  Trash2,
  X,
} from 'lucide-react';
import type {
  CareerLevelUpDomain,
  CareerLevelUpProfile,
  FilteredOutItem,
  LabExecutionTier,
  ProblemCandidate,
  ProblemRadarScanConfig,
} from '../../../types.ts';
import { DOMAIN_PRESETS } from '../../../utils/labSafetyAndBundle.ts';
import {
  DEFAULT_CAREER_PROFILE,
  verifyReferenceUrl,
} from '../../../services/autopilotService.ts';

export interface CareerAdvisorMeta {
  groundedUsed: boolean;
  verifiedSourceCount: number;
  modelUsed: string;
  fallbackNotice?: string;
}

interface ProblemsRadarViewProps {
  problems: ProblemCandidate[];
  levelUpProblems?: ProblemCandidate[];
  discoverProblems?: ProblemCandidate[];
  hiddenBelowThreshold: ProblemCandidate[];
  filteredOut: FilteredOutItem[];
  savedProblems: ProblemCandidate[];
  scanConfig: ProblemRadarScanConfig;
  onChangeScanConfig: (next: ProblemRadarScanConfig) => void;
  scanning: boolean;
  scanningCareerAdvisor?: boolean;
  careerAdvisorMeta?: CareerAdvisorMeta | null;
  careerProfile?: CareerLevelUpProfile;
  onSaveCareerProfile?: (updated: CareerLevelUpProfile) => Promise<void>;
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
  workbenchStatus?: import('../../../types.ts').WorkbenchStatusSummary | null;
  onScanProblems: (query: string, forceRefresh?: boolean) => Promise<void>;
  onScanCareerAdvisor?: (params: {
    domainFocus: string[];
    customGoal?: string;
  }) => Promise<void>;
  onToggleSaveProblem: (problem: ProblemCandidate) => Promise<void>;
  onClearCuratedProblems?: () => Promise<void>;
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

const TARGET_COMPANY_OPTIONS = [
  'Anthropic',
  'Stripe',
  'Databricks',
  'OpenAI',
  'Scale AI',
  'Snowflake',
];

export default function ProblemsRadarView({
  problems,
  levelUpProblems,
  discoverProblems,
  hiddenBelowThreshold,
  filteredOut,
  savedProblems,
  scanConfig,
  onChangeScanConfig,
  scanning,
  scanningCareerAdvisor = false,
  careerAdvisorMeta,
  careerProfile = DEFAULT_CAREER_PROFILE,
  onSaveCareerProfile,
  scanStats,
  workbenchStatus,
  onScanProblems,
  onScanCareerAdvisor,
  onToggleSaveProblem,
  onClearCuratedProblems,
  onStartLabFromProblem,
  onStartCustomLab,
  onNotify,
}: ProblemsRadarViewProps) {
  // Mode selection: default to 'levelup' for career elevation
  const [radarMode, setRadarMode] = useState<'levelup' | 'discover'>('levelup');

  // Dynamic Profile & Topic Customizer State
  const [showProfileEditor, setShowProfileEditor] = useState(false);
  const [profileForm, setProfileForm] = useState<CareerLevelUpProfile>(careerProfile);
  const [savingProfile, setSavingProfile] = useState(false);
  const [newTopicLabel, setNewTopicLabel] = useState('');
  const [newTopicHint, setNewTopicHint] = useState('');
  const [newTopicSkill, setNewTopicSkill] = useState('');

  // Level-Up Mode State
  const activeDomains = useMemo(() => {
    return careerProfile.domainTopics && careerProfile.domainTopics.length > 0
      ? careerProfile.domainTopics
      : DEFAULT_CAREER_PROFILE.domainTopics;
  }, [careerProfile]);

  const [selectedDomains, setSelectedDomains] = useState<string[]>([
    'Agentic RAG & Multi-Vector Retrieval',
    'Financial & Structured Document Intelligence',
    'LangGraph & Stateful Multi-Agent Systems',
  ]);
  const [levelUpSearchQuery, setLevelUpSearchQuery] = useState('');
  const [discoverSearchQuery, setDiscoverSearchQuery] = useState('');
  const [topicInput, setTopicInput] = useState('');
  const [showFilters, setShowFilters] = useState(false);
  const [showFilteredAudit, setShowFilteredAudit] = useState(false);
  const [showHiddenLow, setShowHiddenLow] = useState(false);
  const [listView, setListView] = useState<'scan' | 'saved'>('scan');
  const [expandedRubricIds, setExpandedRubricIds] = useState<Record<string, boolean>>({});
  const [expandedExcerptUrls, setExpandedExcerptUrls] = useState<Record<string, boolean>>({});
  const [expandedDefenseIds, setExpandedDefenseIds] = useState<Record<string, boolean>>({});

  // Custom problem builder
  const [customTitle, setCustomTitle] = useState('');
  const [customStatement, setCustomStatement] = useState('');
  const [customLibs, setCustomLibs] = useState('');
  const [customUrl, setCustomUrl] = useState('');
  const [startingCustom, setStartingCustom] = useState(false);

  const activeTopics = scanConfig.topics || [];
  const savedIdSet = useMemo(() => new Set(savedProblems.map((p) => p.id)), [savedProblems]);

  const displayedProblems = useMemo(() => {
    if (listView === 'saved') {
      const modeSaved = savedProblems.filter((p) => {
        if (radarMode === 'levelup') {
          return p.discoveryMode === 'career_advisor';
        }
        return p.discoveryMode !== 'career_advisor';
      });
      return modeSaved;
    }

    if (radarMode === 'levelup') {
      return levelUpProblems && levelUpProblems.length > 0 ? levelUpProblems : [];
    } else {
      return discoverProblems && discoverProblems.length > 0 ? discoverProblems : [];
    }
  }, [listView, savedProblems, radarMode, levelUpProblems, discoverProblems]);

  const toggleDomain = (label: string) => {
    setSelectedDomains((prev) =>
      prev.includes(label)
        ? prev.filter((d) => d !== label)
        : [...prev, label].slice(0, 6),
    );
  };

  const handleRunLevelUpScan = async (overrideQuery?: string) => {
    if (!onScanCareerAdvisor) {
      onNotify('Level-Up Advisor service not available.', 'error');
      return;
    }
    const queryToUse = (overrideQuery ?? levelUpSearchQuery).trim();
    if (selectedDomains.length === 0 && !queryToUse) {
      onNotify('Select at least one domain focus or enter a challenge topic.', 'info');
      return;
    }
    await onScanCareerAdvisor({
      domainFocus: selectedDomains,
      customGoal: queryToUse || undefined,
    });
  };

  const handleSaveProfileChanges = async () => {
    if (!onSaveCareerProfile) return;
    setSavingProfile(true);
    try {
      await onSaveCareerProfile(profileForm);
      setShowProfileEditor(false);
    } catch {
      // onSaveCareerProfile displays error notification
    } finally {
      setSavingProfile(false);
    }
  };

  const handleAddNewTopic = () => {
    if (!newTopicLabel.trim()) return;
    const newTopic: CareerLevelUpDomain = {
      id: `topic_${Date.now().toString(36)}`,
      label: newTopicLabel.trim(),
      focusHint: newTopicHint.trim() || 'Custom production AI architecture and benchmark',
      targetSkill: newTopicSkill.trim() || 'High-performance AI systems engineering',
    };
    setProfileForm((prev) => ({
      ...prev,
      domainTopics: [...(prev.domainTopics || []), newTopic],
    }));
    setNewTopicLabel('');
    setNewTopicHint('');
    setNewTopicSkill('');
  };

  const handleDeleteTopic = (topicId: string) => {
    setProfileForm((prev) => ({
      ...prev,
      domainTopics: (prev.domainTopics || []).filter((t) => t.id !== topicId),
    }));
  };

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

  const copyToClipboard = (text: string, label: string) => {
    void navigator.clipboard.writeText(text);
    onNotify(`Copied ${label} to clipboard!`, 'success');
  };

  const renderProblemCard = (problem: ProblemCandidate) => {
    const isSaved = savedIdSet.has(problem.id);
    const tierKey: LabExecutionTier = problem.executionTier || 'github_actions_cpu';
    const tierInfo = TIER_META[tierKey];
    const TierIcon = tierInfo.icon;
    const isResearch = problem.signalKind === 'research_signal';
    const isLevelUp = problem.discoveryMode === 'career_advisor';

    return (
      <article
        key={problem.id}
        className="border border-[var(--border)] bg-[var(--surface)] rounded-[8px] p-5 space-y-4 min-w-0 transition-all hover:border-[var(--accent)]/50"
      >
        {/* Top Metadata Bar: Score, Rank, Tier, Target Companies */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] font-mono">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 min-w-0">
            <span className="font-semibold text-[var(--accent-text)] tabular-nums text-[13.5px]">
              {problem.rubric.totalScore}/100
            </span>
            {typeof problem.rank === 'number' && (
              <span className="text-[var(--muted)] tabular-nums">
                · #{problem.rank}
                {typeof problem.percentile === 'number' ? ` (Top ${problem.percentile}%)` : ''}
              </span>
            )}
            {problem.targetCompanyRound ? (
              <span className="px-2 py-0.5 rounded-[4px] bg-[var(--accent-soft)]/40 border border-[var(--accent)]/30 text-[var(--accent-text)] font-semibold inline-flex items-center gap-1">
                <Building2 className="w-3.5 h-3.5" />
                <span>{problem.targetCompanyRound}</span>
              </span>
            ) : isLevelUp ? (
              <span className="text-emerald-700 dark:text-emerald-400 font-medium inline-flex items-center gap-1">
                <Target className="w-3.5 h-3.5" />
                <span>Level-Up Case Study</span>
              </span>
            ) : null}
            {isResearch && (
              <span className="text-amber-700 dark:text-amber-400 font-medium">
                · Research Signal
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1.5 text-[11.5px] text-[var(--muted)]">
              <TierIcon className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
              <span>{tierInfo.short}</span>
            </span>
          </div>
        </div>

        {/* Title & Production Failure Summary */}
        <div className="space-y-2.5 min-w-0">
          <h3 className="font-serif text-[19px] sm:text-[21px] leading-snug font-medium text-[var(--fg)] break-words">
            {problem.title}
          </h3>
          <p className="font-sans text-[13.5px] leading-relaxed text-[var(--fg)]/90 break-words">
            {problem.anonymizedSummary}
          </p>

          {/* Naive Baseline vs. Candidate Architectural Pattern */}
          {problem.baselineVsSolution ? (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2 pt-1 font-sans text-[12.5px]">
              <div className="p-2.5 rounded-[5px] border border-red-500/30 bg-red-500/5 text-red-900 dark:text-red-300">
                <strong className="block font-mono text-[11px] uppercase tracking-wider text-red-700 dark:text-red-400">
                  Naive Baseline (What Fails in Production):
                </strong>
                <span className="mt-0.5 block">{problem.baselineVsSolution.baseline}</span>
              </div>
              <div className="p-2.5 rounded-[5px] border border-emerald-500/30 bg-emerald-500/5 text-emerald-900 dark:text-emerald-300">
                <strong className="block font-mono text-[11px] uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                  Candidate Architecture (What to Implement):
                </strong>
                <span className="mt-0.5 block">{problem.baselineVsSolution.candidate}</span>
              </div>
            </div>
          ) : problem.genericDirection ? (
            <p className="font-sans text-[13px] text-[var(--muted)] break-words">
              <strong className="text-[var(--fg)] font-medium">Architecture Plan: </strong>
              {problem.genericDirection}
            </p>
          ) : null}
        </div>

        {/* Real Interview Context & Hands-on Implementation Challenge */}
        {isLevelUp && (
          <div className="rounded-[6px] border border-[var(--accent)]/30 bg-[var(--surface)] p-3.5 space-y-3">
            {/* Why Top Companies Ask This in Senior Rounds */}
            {problem.interviewContext && (
              <div className="p-2.5 rounded-[5px] bg-[var(--bg)] border border-[var(--border)] text-[12.5px] font-sans text-[var(--fg)] space-y-1">
                <div className="font-mono text-[11px] font-semibold text-[var(--accent-text)] uppercase tracking-wider flex items-center gap-1.5">
                  <Building2 className="w-3.5 h-3.5 text-[var(--accent)]" />
                  <span>Interview Evaluation Focus ({problem.targetCompanies?.slice(0, 3).join(', ') || 'Target Companies'}):</span>
                </div>
                <p className="text-[var(--fg)]/90 leading-relaxed">{problem.interviewContext}</p>
              </div>
            )}

            {/* Hands-On Practice Coding Task */}
            {problem.handsOnExercise && (
              <div className="p-2.5 rounded-[5px] bg-emerald-500/5 border border-emerald-500/20 text-[12.5px] font-sans text-[var(--fg)] space-y-1">
                <div className="font-mono text-[11px] font-semibold text-emerald-600 dark:text-emerald-400 uppercase tracking-wider flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>Hands-On Implementation Challenge:</span>
                </div>
                <p className="text-[var(--fg)]/90 leading-relaxed font-mono text-[11.5px]">{problem.handsOnExercise}</p>
              </div>
            )}

            {/* Target Benchmark KPI & Technical Focus */}
            {(problem.interviewDefense?.benchmarkMetric || problem.learningFocus) && (
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] font-mono">
                {problem.interviewDefense?.benchmarkMetric && (
                  <div className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400">
                    <span className="text-[var(--muted)]">Target Benchmark KPI:</span>
                    <strong className="bg-emerald-500/10 px-2 py-0.5 rounded border border-emerald-500/20">
                      {problem.interviewDefense.benchmarkMetric}
                    </strong>
                  </div>
                )}
                {problem.learningFocus && (
                  <div className="text-[var(--muted)]">
                    Focus: <span className="text-[var(--fg)]">{problem.learningFocus}</span>
                  </div>
                )}
              </div>
            )}

            {/* Resume Bullet Point with 1-Click Copy */}
            {problem.resumeBullet && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--muted)] font-semibold flex items-center gap-1.5">
                    <Briefcase className="w-3.5 h-3.5 text-[var(--accent)]" />
                    <span>Portfolio Resume Bullet</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => copyToClipboard(problem.resumeBullet!, 'Resume bullet')}
                    className="cursor-pointer font-mono text-[11px] text-[var(--accent-text)] hover:underline inline-flex items-center gap-1"
                  >
                    <Copy className="w-3 h-3" />
                    <span>Copy</span>
                  </button>
                </div>
                <div className="font-sans text-[13px] text-[var(--fg)] bg-[var(--bg)] border border-[var(--border)] rounded-[5px] p-2.5 leading-relaxed break-words">
                  • {problem.resumeBullet}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Libraries & Stack Tags */}
        <div className="font-mono text-[11.5px] text-[var(--muted)] flex flex-wrap gap-x-2.5 gap-y-1 break-words">
          {problem.suggestedLibraries && problem.suggestedLibraries.length > 0 && (
            <span>libs: {problem.suggestedLibraries.slice(0, 5).join(', ')}</span>
          )}
          {problem.stackTags.length > 0 && (
            <span>· topics: {problem.stackTags.slice(0, 4).join(' · ')}</span>
          )}
        </div>

        {/* Verified Grounding Sources (Reddit / GitHub / arXiv / Search) */}
        {problem.sources.length > 0 && (
          <div className="border-t border-[var(--border)] pt-3 space-y-2">
            <div className="font-mono text-[11px] uppercase tracking-wider text-[var(--muted)]">
              Verified Evidence Sources ({problem.sources.length})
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

        {/* Action Row: Save to Backlog & Open in Studio */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-[var(--border)]">
          <button
            type="button"
            onClick={() => void onToggleSaveProblem(problem)}
            className={`cursor-pointer min-h-[38px] px-3.5 py-1.5 rounded-[5px] border font-mono text-[12px] inline-flex items-center gap-1.5 transition-colors ${
              isSaved
                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)] font-medium'
                : 'border-[var(--border)] bg-[var(--bg)] text-[var(--muted)] hover:text-[var(--fg)]'
            }`}
          >
            {isSaved ? <BookmarkCheck className="w-3.5 h-3.5" /> : <Bookmark className="w-3.5 h-3.5" />}
            <span>{isSaved ? 'Saved in Backlog' : 'Save to Backlog'}</span>
          </button>

          <button
            type="button"
            onClick={() => void onStartLabFromProblem(problem)}
            className="cursor-pointer min-h-[42px] px-5 py-2 bg-[var(--fg)] text-[var(--bg)] hover:opacity-90 rounded-[6px] font-sans text-[13px] font-medium inline-flex items-center gap-2 transition-all hover:gap-2.5"
          >
            <span>Open in Lab Studio</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      </article>
    );
  };

  return (
    <div className="space-y-5 min-w-0">
      {/* Live Gemini Quota & Telemetry Deck */}
      {workbenchStatus?.gemini && (
        <section className="border border-[var(--border)] bg-[var(--surface)] rounded-[8px] px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-[12px] font-mono shadow-xs">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="text-emerald-600 dark:text-emerald-400 font-semibold flex items-center gap-1.5">
              <Cpu className="w-3.5 h-3.5" />
              <span>Gemini Free Quota Today</span>
            </span>
            <span className="text-[var(--muted)]">
              Flash-Lite: <strong className="text-[var(--fg)]">{workbenchStatus.gemini.flashLiteCallsToday}</strong>/{workbenchStatus.gemini.flashLiteDailyCap}
            </span>
            <span className="text-[var(--border)]">·</span>
            <span className="text-[var(--muted)]">
              Hydrogen: <strong className="text-[var(--fg)]">{workbenchStatus.gemini.hydrogenCallsToday}</strong>/{workbenchStatus.gemini.hydrogenDailyCap}
            </span>
            <span className="text-[var(--border)]">·</span>
            <span className="text-[var(--muted)]">
              Speed: <strong className="text-[var(--fg)]">{workbenchStatus.gemini.rpmLimit} RPM</strong>
            </span>
          </div>
          <div className="text-[11px] text-[var(--muted)] flex items-center gap-1.5">
            <span className="inline-block w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
            <span>Zero-Bill Safe Free Tier</span>
          </div>
        </section>
      )}

      {/* Primary Mode Toggle: Level-Up Mode vs Real-World Discover */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 border-b border-[var(--border)] pb-3">
        <div className="inline-flex rounded-[6px] border border-[var(--border)] bg-[var(--surface)] p-1 gap-1">
          <button
            type="button"
            onClick={() => setRadarMode('levelup')}
            className={`cursor-pointer px-4 py-2 rounded-[5px] font-sans text-[13px] font-medium flex items-center gap-2 transition-all ${
              radarMode === 'levelup'
                ? 'bg-[var(--fg)] text-[var(--bg)] shadow-sm'
                : 'text-[var(--muted)] hover:text-[var(--fg)]'
            }`}
          >
            <Sparkles className="w-4 h-4 text-amber-500" />
            <span>Level-Up Mode (AI Career Advisor)</span>
          </button>
          <button
            type="button"
            onClick={() => setRadarMode('discover')}
            className={`cursor-pointer px-4 py-2 rounded-[5px] font-sans text-[13px] font-medium flex items-center gap-2 transition-all ${
              radarMode === 'discover'
                ? 'bg-[var(--fg)] text-[var(--bg)] shadow-sm'
                : 'text-[var(--muted)] hover:text-[var(--fg)]'
            }`}
          >
            <Radar className="w-4 h-4" />
            <span>Real-World Discover (Reddit, HN, GitHub)</span>
          </button>
        </div>

        {careerAdvisorMeta && radarMode === 'levelup' && (
          <div className="font-mono text-[11.5px] text-[var(--muted)] flex flex-wrap items-center gap-2 self-center sm:self-auto">
            {careerAdvisorMeta.groundedUsed && careerAdvisorMeta.verifiedSourceCount > 0 ? (
              <span className="flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400 font-medium">
                <Globe className="w-3.5 h-3.5" />
                <span>Grounded via Google Search ({careerAdvisorMeta.verifiedSourceCount} sources)</span>
              </span>
            ) : (
              <span className="flex items-center gap-1.5 text-blue-500 dark:text-blue-400 font-medium">
                <Target className="w-3.5 h-3.5" />
                <span>Interview Grounded · {careerAdvisorMeta.modelUsed}</span>
              </span>
            )}
            {careerAdvisorMeta.fallbackNotice && (
              <>
                <span className="text-[var(--border)]">·</span>
                <span className="text-amber-500">{careerAdvisorMeta.fallbackNotice}</span>
              </>
            )}
          </div>
        )}
      </div>

      {/* ================================================================= */}
      {/* MODE A: LEVEL-UP CAREER ADVISOR (Dynamic Profile & Database-Driven) */}
      {/* ================================================================= */}
      {radarMode === 'levelup' && (
        <div className="space-y-5">
          {/* Dynamic Profile Grounding Banner */}
          <section className="rounded-[8px] border border-[var(--accent)]/40 bg-[var(--surface)] p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1.5 max-w-3xl">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--accent-text)] font-semibold flex items-center gap-1">
                    <Target className="w-3.5 h-3.5" />
                    <span>Career Acceleration · {careerProfile.targetRole}</span>
                  </span>
                  <span className="text-[var(--border)] font-mono">|</span>
                  <span className="font-mono text-[11.5px] text-[var(--muted)]">
                    Current: {careerProfile.currentRole}
                  </span>
                </div>
                <h3 className="font-serif text-[22px] font-medium text-[var(--fg)]">
                  Turn Production Bottlenecks into Verifiable Technical Benchmarks
                </h3>
                <p className="font-sans text-[13.5px] text-[var(--muted)] leading-relaxed">
                  {careerProfile.experienceSummary}
                </p>
                {/* Interactive 1-Click Target Company Interview Round Selector */}
                <div className="space-y-1.5 pt-1">
                  <div className="flex items-center gap-2 font-mono text-[11px] uppercase tracking-wider text-[var(--muted)] font-semibold">
                    <Building2 className="w-3.5 h-3.5 text-[var(--accent)]" />
                    <span>Target Interview Rounds (click to toggle company focus):</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {TARGET_COMPANY_OPTIONS.map((c) => {
                      const isSelected = (careerProfile.targetCompanies || []).includes(c);
                      return (
                        <button
                          key={c}
                          type="button"
                          onClick={async () => {
                            const current = careerProfile.targetCompanies || [];
                            const next = current.includes(c)
                              ? current.filter((x) => x !== c)
                              : [...current, c];
                            const updated = { ...careerProfile, targetCompanies: next };
                            if (onSaveCareerProfile) {
                              await onSaveCareerProfile(updated);
                            }
                          }}
                          className={`cursor-pointer min-h-[30px] px-2.5 py-1 rounded-[5px] font-mono text-[11.5px] border transition-all ${
                            isSelected
                              ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)] font-semibold shadow-xs'
                              : 'border-[var(--border)] bg-[var(--bg)] text-[var(--muted)] hover:text-[var(--fg)] hover:border-[var(--border-strong)]'
                          }`}
                        >
                          {isSelected ? '✓ ' : '+ '}{c}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={() => {
                  setProfileForm(careerProfile);
                  setShowProfileEditor((v) => !v);
                }}
                className="cursor-pointer min-h-[38px] px-3 py-1.5 border border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)] hover:opacity-90 rounded-[5px] font-mono text-[11.5px] font-medium inline-flex items-center gap-1.5 shrink-0"
              >
                <Edit3 className="w-3.5 h-3.5" />
                <span>{showProfileEditor ? 'Close Target Editor' : 'Customize Target & Topics'}</span>
              </button>
            </div>

            {/* Inline Database Profile & Topic Customizer Drawer */}
            {showProfileEditor && (
              <div className="border-t border-[var(--border)] pt-4 space-y-4 bg-[var(--bg)] -mx-5 -mb-5 p-5 rounded-b-[8px]">
                <div className="flex items-center justify-between">
                  <h4 className="font-sans text-[14px] font-semibold text-[var(--fg)] flex items-center gap-1.5">
                    <Save className="w-4 h-4 text-[var(--accent)]" />
                    <span>Database-Driven Career Profile &amp; Topics (Zero Hardcoding)</span>
                  </h4>
                  <span className="font-mono text-[11px] text-[var(--muted)]">
                    Stored in Firestore systemSettings
                  </span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="block font-mono text-[11px] text-[var(--muted)]">
                      Engineer Name:
                    </label>
                    <input
                      type="text"
                      value={profileForm.engineerName}
                      onChange={(e) =>
                        setProfileForm((p) => ({ ...p, engineerName: e.target.value }))
                      }
                      className="w-full min-h-[38px] px-3 py-1.5 bg-[var(--surface)] border border-[var(--border)] rounded-[4px] font-sans text-[13px] text-[var(--fg)]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block font-mono text-[11px] text-[var(--muted)]">
                      Current Role &amp; Company:
                    </label>
                    <input
                      type="text"
                      value={profileForm.currentRole}
                      onChange={(e) =>
                        setProfileForm((p) => ({ ...p, currentRole: e.target.value }))
                      }
                      className="w-full min-h-[38px] px-3 py-1.5 bg-[var(--surface)] border border-[var(--border)] rounded-[4px] font-sans text-[13px] text-[var(--fg)]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block font-mono text-[11px] text-[var(--muted)]">
                      Target Senior Role:
                    </label>
                    <input
                      type="text"
                      value={profileForm.targetRole}
                      onChange={(e) =>
                        setProfileForm((p) => ({ ...p, targetRole: e.target.value }))
                      }
                      className="w-full min-h-[38px] px-3 py-1.5 bg-[var(--surface)] border border-[var(--border)] rounded-[4px] font-sans text-[13px] text-[var(--fg)]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block font-mono text-[11px] text-[var(--muted)]">
                      Target Companies (comma-separated):
                    </label>
                    <input
                      type="text"
                      value={(profileForm.targetCompanies || []).join(', ')}
                      onChange={(e) =>
                        setProfileForm((p) => ({
                          ...p,
                          targetCompanies: e.target.value
                            .split(',')
                            .map((s) => s.trim())
                            .filter(Boolean),
                        }))
                      }
                      className="w-full min-h-[38px] px-3 py-1.5 bg-[var(--surface)] border border-[var(--border)] rounded-[4px] font-sans text-[13px] text-[var(--fg)]"
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="block font-mono text-[11px] text-[var(--muted)]">
                    Experience &amp; Foundation Summary:
                  </label>
                  <textarea
                    value={profileForm.experienceSummary}
                    onChange={(e) =>
                      setProfileForm((p) => ({ ...p, experienceSummary: e.target.value }))
                    }
                    rows={2}
                    className="w-full p-2.5 bg-[var(--surface)] border border-[var(--border)] rounded-[4px] font-sans text-[13px] text-[var(--fg)]"
                  />
                </div>

                {/* Manage Focus Topics */}
                <div className="space-y-2 border-t border-[var(--border)] pt-3">
                  <label className="block font-mono text-[11px] text-[var(--muted)] uppercase tracking-wider">
                    Dynamic Domain Topics ({profileForm.domainTopics?.length || 0}):
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-56 overflow-y-auto">
                    {(profileForm.domainTopics || []).map((t) => (
                      <div
                        key={t.id}
                        className="flex items-start justify-between gap-2 p-2 rounded-[4px] border border-[var(--border)] bg-[var(--surface)] text-[12px]"
                      >
                        <div className="min-w-0">
                          <strong className="block text-[var(--fg)] font-medium truncate">
                            {t.label}
                          </strong>
                          <span className="text-[var(--muted)] text-[11px] line-clamp-1">
                            {t.focusHint}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleDeleteTopic(t.id)}
                          className="cursor-pointer text-[var(--muted)] hover:text-red-500 shrink-0 p-1"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>

                  {/* Add New Custom Topic */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-2">
                    <input
                      type="text"
                      placeholder="Topic label (e.g. CUDA / Triton)"
                      value={newTopicLabel}
                      onChange={(e) => setNewTopicLabel(e.target.value)}
                      className="min-h-[36px] px-2.5 py-1 bg-[var(--surface)] border border-[var(--border)] rounded-[4px] font-sans text-[12.5px] text-[var(--fg)]"
                    />
                    <input
                      type="text"
                      placeholder="Focus hint (e.g. FlashAttention kernels)"
                      value={newTopicHint}
                      onChange={(e) => setNewTopicHint(e.target.value)}
                      className="min-h-[36px] px-2.5 py-1 bg-[var(--surface)] border border-[var(--border)] rounded-[4px] font-sans text-[12.5px] text-[var(--fg)]"
                    />
                    <div className="flex gap-1.5">
                      <input
                        type="text"
                        placeholder="Target skill (e.g. GPU optimization)"
                        value={newTopicSkill}
                        onChange={(e) => setNewTopicSkill(e.target.value)}
                        className="flex-1 min-h-[36px] px-2.5 py-1 bg-[var(--surface)] border border-[var(--border)] rounded-[4px] font-sans text-[12.5px] text-[var(--fg)]"
                      />
                      <button
                        type="button"
                        onClick={handleAddNewTopic}
                        className="cursor-pointer px-3 py-1 bg-[var(--fg)] text-[var(--bg)] rounded-[4px] font-mono text-[11px] shrink-0"
                      >
                        + Add
                      </button>
                    </div>
                  </div>
                </div>

                <div className="flex justify-end gap-2 pt-2 border-t border-[var(--border)]">
                  <button
                    type="button"
                    onClick={() => setShowProfileEditor(false)}
                    className="cursor-pointer px-4 py-2 border border-[var(--border)] rounded-[4px] font-mono text-[12px] text-[var(--muted)]"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSaveProfileChanges()}
                    disabled={savingProfile}
                    className="cursor-pointer px-4 py-2 bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90 disabled:opacity-50 rounded-[4px] font-sans text-[12.5px] font-medium inline-flex items-center gap-1.5"
                  >
                    {savingProfile ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                    <span>Save to Database</span>
                  </button>
                </div>
              </div>
            )}

            {/* AI Domain Focus Selection Chips (Loaded Dynamically) */}
            <div className="space-y-2 pt-2 border-t border-[var(--border)]">
              <label className="block font-mono text-[11.5px] text-[var(--muted)] uppercase tracking-wider">
                Select Active Focus Areas ({selectedDomains.length} selected):
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
                {activeDomains.map((domain) => {
                  const isSelected = selectedDomains.includes(domain.label);
                  return (
                    <button
                      key={domain.id}
                      type="button"
                      onClick={() => toggleDomain(domain.label)}
                      className={`cursor-pointer text-left p-3 rounded-[6px] border transition-all ${
                        isSelected
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)]/20 text-[var(--fg)] shadow-xs'
                          : 'border-[var(--border)] bg-[var(--bg)] text-[var(--muted)] hover:text-[var(--fg)] hover:border-[var(--border-strong)]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="font-sans text-[13px] font-semibold text-[var(--fg)] truncate">
                          {domain.label}
                        </span>
                        {isSelected ? (
                          <Check className="w-3.5 h-3.5 text-[var(--accent-text)] shrink-0" />
                        ) : null}
                      </div>
                      <p className="font-sans text-[11.5px] text-[var(--muted)] mt-1 leading-snug line-clamp-2">
                        {domain.focusHint}
                      </p>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Level-Up Search Engine Bar */}
            <div className="space-y-1.5 pt-2">
              <label className="block font-mono text-[11.5px] text-[var(--accent-text)] font-semibold flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-amber-500" />
                <span>Search Level-Up Challenges &amp; Benchmarks (Grounded with Gemini Search):</span>
              </label>
              <div className="flex flex-col sm:flex-row gap-2">
                <div className="relative flex-1">
                  <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--muted)]" />
                  <input
                    type="text"
                    value={levelUpSearchQuery}
                    onChange={(e) => setLevelUpSearchQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !scanningCareerAdvisor) {
                        void handleRunLevelUpScan();
                      }
                    }}
                    placeholder="Search engineering challenge (e.g. Multi-column financial PDF table extraction, LangGraph cyclic recovery, Text-to-SQL schema routing)…"
                    className="w-full min-h-[44px] pl-10 pr-9 py-2 bg-[var(--bg)] border border-[var(--border)] rounded-[6px] font-sans text-[13.5px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
                  />
                  {levelUpSearchQuery && (
                    <button
                      type="button"
                      onClick={() => setLevelUpSearchQuery('')}
                      className="cursor-pointer absolute right-3 top-1/2 -translate-y-1/2 text-[var(--muted)] hover:text-[var(--fg)] p-1 rounded-[3px]"
                      title="Clear search text"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => void handleRunLevelUpScan()}
                  disabled={scanningCareerAdvisor}
                  className="cursor-pointer min-h-[44px] px-5 py-2.5 bg-[var(--fg)] text-[var(--bg)] hover:opacity-90 disabled:opacity-50 rounded-[6px] font-sans text-[13.5px] font-medium inline-flex items-center justify-center gap-2 shrink-0 transition-opacity"
                >
                  {scanningCareerAdvisor ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Consulting Gemini Google Search…</span>
                    </>
                  ) : (
                    <>
                      <Sparkles className="w-4 h-4 text-amber-500" />
                      <span>Search Level-Up Problems</span>
                    </>
                  )}
                </button>
              </div>

              {/* Live Search Status & Telemetry */}
              {scanningCareerAdvisor && (
                <div className="p-3 rounded-[6px] bg-[var(--accent-soft)] border border-[var(--accent)]/30 font-mono text-[12px] text-[var(--fg)] flex items-center gap-2.5 animate-pulse">
                  <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)] shrink-0" />
                  <span>
                    Searching Google for production AI bottlenecks in <strong>{selectedDomains.join(', ') || 'AI Systems Engineering'}</strong> and grounding with benchmark criteria…
                  </span>
                </div>
              )}

              {careerAdvisorMeta?.fallbackNotice && !scanningCareerAdvisor && (
                <div className="p-3 rounded-[6px] bg-amber-500/10 border border-amber-500/30 font-sans text-[12px] text-amber-800 dark:text-amber-300 flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0" />
                  <span>{careerAdvisorMeta.fallbackNotice}</span>
                </div>
              )}
            </div>
          </section>
        </div>
      )}

      {/* ================================================================= */}
      {/* MODE B: REAL-WORLD DISCOVER (Reddit, HN, GitHub, StackExchange) */}
      {/* ================================================================= */}
      {radarMode === 'discover' && (
        <div className="space-y-5">
          {/* Custom Problem Form */}
          <section className="border border-[var(--accent)]/40 bg-[var(--surface)] rounded-[8px] p-5 space-y-3">
            <div className="space-y-0.5">
              <div className="font-mono text-[11px] uppercase tracking-wider text-[var(--accent-text)] font-semibold">
                Bring Your Own Bottleneck
              </div>
              <h3 className="font-serif text-[20px] font-medium text-[var(--fg)]">
                Define Your Own Engineering Problem
              </h3>
              <p className="font-sans text-[13px] text-[var(--muted)]">
                Frame a recurring real-world problem. SignalDesk tailors starter code, recommends open-source Python stacks, and launches Split-View Studio immediately.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              <input
                type="text"
                value={customTitle}
                onChange={(e) => setCustomTitle(e.target.value)}
                placeholder="Problem title (e.g. Redact PII from multi-tenant logs before LLM)"
                className="w-full min-h-[42px] px-3.5 py-2 bg-[var(--bg)] border border-[var(--border)] rounded-[6px] font-sans text-[13px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
              />
              <input
                type="text"
                value={customLibs}
                onChange={(e) => setCustomLibs(e.target.value)}
                placeholder="Optional libraries (e.g. presidio-analyzer, duckdb, spacy)"
                className="w-full min-h-[42px] px-3.5 py-2 bg-[var(--bg)] border border-[var(--border)] rounded-[6px] font-mono text-[12px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
              />
            </div>

            <textarea
              value={customStatement}
              onChange={(e) => setCustomStatement(e.target.value)}
              rows={3}
              placeholder="Describe the engineering bottleneck, constraints (latency, memory, recall), and how a fair benchmark compares baseline vs candidate…"
              className="w-full px-3.5 py-2.5 bg-[var(--bg)] border border-[var(--border)] rounded-[6px] font-sans text-[13px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
            />

            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="url"
                value={customUrl}
                onChange={(e) => setCustomUrl(e.target.value)}
                placeholder="Optional public HTTPS reference URL (GitHub issue, arXiv, docs)"
                className="flex-1 min-h-[42px] px-3.5 py-2 bg-[var(--bg)] border border-[var(--border)] rounded-[6px] font-mono text-[12px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
              />
              <button
                type="button"
                onClick={() => void handleStartCustomSubmit()}
                disabled={startingCustom}
                className="cursor-pointer min-h-[44px] px-5 py-2 bg-[var(--fg)] text-[var(--bg)] hover:opacity-90 disabled:opacity-50 rounded-[6px] font-sans text-[13.5px] font-medium inline-flex items-center justify-center gap-2 shrink-0 transition-opacity"
              >
                {startingCustom ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Building Lab…</span>
                  </>
                ) : (
                  <>
                    <span>Create Lab &amp; Launch Studio</span>
                    <ArrowRight className="w-4 h-4" />
                  </>
                )}
              </button>
            </div>
          </section>

          {/* Scanner Controls (Reddit + HN + GitHub + StackExchange) */}
          <section className="border border-[var(--border)] bg-[var(--surface)] rounded-[8px] p-5 space-y-4">
            <div className="flex flex-col sm:flex-row gap-2">
              <div className="relative flex-1">
                <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--muted)]" />
                <input
                  type="text"
                  value={discoverSearchQuery}
                  onChange={(e) => setDiscoverSearchQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !scanning) {
                      void onScanProblems(discoverSearchQuery, true);
                    }
                  }}
                  placeholder="Filter or search practitioner problems across Reddit, HN, GitHub, and arXiv…"
                  className="w-full min-h-[44px] pl-10 pr-3.5 py-2 bg-[var(--bg)] border border-[var(--border)] rounded-[6px] font-sans text-[13.5px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
                />
              </div>

              <button
                type="button"
                onClick={() => void onScanProblems(discoverSearchQuery, true)}
                disabled={scanning}
                className="cursor-pointer min-h-[44px] px-5 py-2 bg-[var(--fg)] text-[var(--bg)] hover:opacity-90 disabled:opacity-50 rounded-[6px] font-sans text-[13.5px] font-medium inline-flex items-center justify-center gap-2 shrink-0 transition-opacity"
              >
                {scanning ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Scanning Communities…</span>
                  </>
                ) : (
                  <>
                    <Search className="w-4 h-4" />
                    <span>Scan Communities</span>
                  </>
                )}
              </button>
            </div>

            {/* Topic Presets & Filters */}
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono text-[11.5px] text-[var(--muted)]">
                  Topics ({activeTopics.length > 0 ? activeTopics.length : 'using defaults'})
                </span>
                <button
                  type="button"
                  onClick={() => setShowFilters((v) => !v)}
                  className="cursor-pointer min-h-[34px] px-2.5 py-1 border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)] rounded-[5px] font-mono text-[11.5px] text-[var(--fg)] inline-flex items-center gap-1.5"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  <span>Sources &amp; Min Score ({scanConfig.minScore ?? 35})</span>
                </button>
              </div>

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
                      className={`cursor-pointer min-h-[34px] px-2.5 py-1 rounded-[5px] border font-sans text-[12px] transition-colors ${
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
                  placeholder="Add custom topic (e.g. invoice OCR, HIPAA logs, Triton kernels)…"
                  className="flex-1 min-w-[200px] min-h-[38px] px-3 py-1.5 bg-[var(--bg)] border border-[var(--border)] rounded-[5px] font-sans text-[12.5px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
                />
                <button
                  type="button"
                  onClick={handleAddCustomTopic}
                  className="cursor-pointer min-h-[38px] px-3 py-1.5 border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)] rounded-[5px] font-mono text-[12px] text-[var(--fg)]"
                >
                  + Add Topic
                </button>
              </div>
            </div>

            {/* Collapsible Source Controls */}
            {showFilters && (
              <div className="border-t border-[var(--border)] pt-3 space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 font-sans text-[13px]">
                  {[
                    { key: 'enableReddit', label: 'Reddit Free API (r/MachineLearning, r/LocalLLaMA)' },
                    { key: 'enableHackerNews', label: 'Hacker News (Postmortems & Benchmarks)' },
                    { key: 'enableGitHubIssues', label: 'GitHub Discussions & Benchmarks' },
                    { key: 'enableArxiv', label: 'arXiv (Research Gap Signals)' },
                    { key: 'enableStackOverflow', label: 'Stack Exchange (SO, AI, DS, SE)' },
                    { key: 'enableGeminiSearchSupplement', label: 'Gemini Google Search (Hackathons)' },
                  ].map((src) => {
                    const checked = scanConfig[src.key as keyof ProblemRadarScanConfig] !== false;
                    return (
                      <label
                        key={src.key}
                        className="flex items-center gap-2 min-h-[34px] cursor-pointer text-[var(--fg)]"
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
                    Minimum score threshold:{' '}
                    <strong className="text-[var(--fg)] tabular-nums">
                      {scanConfig.minScore ?? 35}/100
                    </strong>
                  </label>
                  <input
                    type="range"
                    min={0}
                    max={85}
                    step={5}
                    value={scanConfig.minScore ?? 35}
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

          {/* Scan Telemetry */}
          {scanStats && (
            <div className="border border-[var(--border)] bg-[var(--surface)] rounded-[6px] px-4 py-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11.5px] text-[var(--muted)]">
                <div className="break-words">
                  Fetched {scanStats.rawFetched} · Verified {scanStats.verifiedCount} · Shown{' '}
                  <strong className="text-[var(--fg)]">{scanStats.visibleCount}</strong> (≥
                  {scanStats.minScoreThreshold}) · Filtered {scanStats.ruleFilteredCount + scanStats.modelFilteredCount} noise · {scanStats.modelUsed}
                </div>
                {filteredOut.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowFilteredAudit((v) => !v)}
                    className="cursor-pointer inline-flex items-center gap-1 text-[var(--accent-text)] hover:underline shrink-0"
                  >
                    <Filter className="w-3.5 h-3.5" />
                    <span>Filtered Out ({filteredOut.length})</span>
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
        </div>
      )}

      {/* Results Header: Ranked vs Saved Backlog */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] pb-2 pt-2">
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
            {radarMode === 'levelup' ? 'Curated Level-Up Problems' : 'Ranked Discover Problems'} ({displayedProblems.length})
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

        {/* Clear Option for Previously Generated/Searched Curated Problems */}
        {radarMode === 'levelup' && listView === 'scan' && displayedProblems.length > 0 && onClearCuratedProblems && (
          <button
            type="button"
            onClick={() => {
              if (window.confirm('Clear all previously generated and searched Level-Up problems from history? (Saved backlog problems will be kept)')) {
                void onClearCuratedProblems();
              }
            }}
            className="cursor-pointer min-h-[30px] px-2.5 py-1 rounded-[5px] border border-[var(--border)] bg-[var(--surface)] hover:border-red-500/50 hover:text-red-500 font-mono text-[11.5px] text-[var(--muted)] inline-flex items-center gap-1.5 transition-colors"
            title="Clear all previously curated problems history"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Clear History</span>
          </button>
        )}
      </div>

      {/* Results List */}
      {displayedProblems.length === 0 ? (
        <div className="border border-[var(--border)] bg-[var(--surface)] rounded-[8px] p-8 text-center space-y-4">
          <div className="space-y-1.5">
            <p className="font-sans text-[15px] font-semibold text-[var(--fg)]">
              {listView === 'saved'
                ? 'No saved problems in backlog yet.'
                : radarMode === 'levelup'
                  ? 'Ready to Discover Production AI Benchmarks & Bottlenecks'
                  : 'Pick a topic or type a query above, then click Scan Problems.'}
            </p>
            <p className="font-sans text-[13px] text-[var(--muted)] max-w-lg mx-auto">
              {radarMode === 'levelup'
                ? 'SignalDesk uses Gemini Google Search grounding to extract architectural failure modes, baseline-vs-solution comparisons, and measurable KPIs tailored to your profile.'
                : 'Pulls verified practitioner discussions and benchmarks from Reddit, Hacker News, GitHub, and arXiv.'}
            </p>
          </div>

          {radarMode === 'levelup' && listView !== 'saved' && (
            <div>
              <button
                type="button"
                onClick={() => void handleRunLevelUpScan()}
                disabled={scanningCareerAdvisor}
                className="cursor-pointer min-h-[44px] px-6 py-2.5 bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90 disabled:opacity-50 rounded-[6px] font-sans text-[13.5px] font-semibold inline-flex items-center gap-2 shadow-sm transition-opacity"
              >
                {scanningCareerAdvisor ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Consulting Gemini Google Search…</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="w-4 h-4" />
                    <span>Recommend Level-Up Problems with Gemini Search</span>
                  </>
                )}
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-4">{displayedProblems.map(renderProblemCard)}</div>
      )}

      {/* Hidden Below Threshold Drawer */}
      {listView === 'scan' && hiddenBelowThreshold.length > 0 && (
        <section className="border border-[var(--border)] bg-[var(--surface)] rounded-[8px] p-4 space-y-3">
          <button
            type="button"
            onClick={() => setShowHiddenLow((v) => !v)}
            className="cursor-pointer w-full flex items-center justify-between font-mono text-[12px] text-[var(--muted)] hover:text-[var(--fg)]"
          >
            <span>
              Hidden below score threshold ({hiddenBelowThreshold.length} candidates &lt;{' '}
              {scanStats?.minScoreThreshold ?? scanConfig.minScore ?? 35})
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
