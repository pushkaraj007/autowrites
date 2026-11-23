export type PublishStatus = 'draft' | 'published';

export interface Post {
  id: string;
  slug: string;
  title: string;
  summary: string;
  excerpt?: string;
  body: string;
  bodyChunkCount?: number;
  readTimeMinutes?: number;
  order?: number;
  series?: string;
  seriesOrder?: number;
  tags: string[];
  status: PublishStatus;
  publishedAt: string;
  updatedAt: string;
  coverImageUrl?: string;
}

export interface ProjectLinks {
  repo?: string;
  demo?: string;
}

export interface Project {
  id: string;
  slug: string;
  title: string;
  oneLiner: string;
  stack: string[];
  links: ProjectLinks;
  body: string;
  bodyChunkCount?: number;
  readTimeMinutes?: number;
  order: number;
  status: PublishStatus;
  coverImageUrl?: string;
}

export interface TechStackGroup {
  category: string;
  items: string[];
}

export interface CareerItem {
  role: string;
  company: string;
  period: string;
  location: string;
  summary: string;
}

export interface SiteContent {
  siteName: string;
  location: string;
  homeHeadline: string;
  aboutTitle: string;
  aboutBody: string;
  techStacks: string[];
  careerTimeline: CareerItem[];
  email: string;
  githubUrl: string;
  linkedinUrl: string;
  resumeUrl: string;
  updatedAt: string;
}

export interface MediaItem {
  id: string;
  name: string;
  dataUrl: string;
  sizeBytes: number;
  createdAt: string;
}

export interface ResumeMetadata {
  fileName: string;
  mimeType: 'application/pdf';
  sizeBytes: number;
  updatedAt: string;
}

export interface ResumeDocument extends ResumeMetadata {
  dataBase64: string;
}

export type AutopilotMode = 'manual' | 'automated';
export type AutopilotPublishBehavior = 'auto' | 'queue';
export type AutopilotDraftStatus = 'queued' | 'published' | 'discarded';
export type AutopilotTriggerType = 'scheduled_6h' | 'breakout' | 'manual' | 'buffer_sync';

export type NarrativeArcId =
  | 'failure-mode-autopsy'
  | 'architecture-tradeoffs'
  | 'under-the-hood-trace'
  | 'practitioner-field-notes'
  | 'constraints-and-benchmarks'
  | 'first-principles-rebuild';

export interface AutopilotSource {
  title: string;
  url: string;
  origin?: string;
}

export type AutopilotSourceId =
  | 'web-search'
  | 'google-news'
  | 'bing-news'
  | 'hacker-news'
  | 'github'
  | 'arxiv'
  | 'tech-press'
  | 'dev-to'
  | 'lobsters'
  | 'huggingface';

export interface AutopilotSignal {
  id: string;
  title: string;
  url: string;
  source: AutopilotSourceId;
  publisher?: string;
  field: string;
  points?: number;
  commentsCount?: number;
  stars?: number;
  isBreakout: boolean;
  whyNow: string;
  povHint: string;
  publishedAt: string;
  discussionUrl?: string;
  relevanceScore?: number;
  corroborationCount?: number;
  corroboratedBy?: AutopilotSourceId[];
  corroboratedSources?: AutopilotSource[];
}

export interface AutopilotAuditReport {
  passed: boolean;
  wordCount: number;
  seoTitleLength: number;
  excerptLength: number;
  clichesFound: string[];
  personaNamesFlagged: string[];
  markdownIssues: string[];
  sourcesCount: number;
  burstinessScore?: number;
  groundingScore?: number;
  claimsCount?: number;
  repairedAutomatically?: boolean;
  reviewerNotes: string;
}

export interface AutopilotConfig {
  mode: AutopilotMode;
  selectedFields: string[];
  customTopics: string[];
  excludedKeywords?: string[];
  enabledSources?: AutopilotSourceId[];
  strictKeywordMatch?: boolean;
  customPrompt?: string;
  dailyTarget: number;
  publishBehavior: AutopilotPublishBehavior;
  breakoutAutoTrigger: boolean;
  intervalHours: number;
  gmailNotifyEnabled: boolean;
  recentNarrativeArcs: NarrativeArcId[];
  lastScanAt?: string;
  lastAutoPublishDate?: string;
  publishedCountToday?: number;
  updatedAt: string;
}

export interface AutopilotDraft {
  id: string;
  slug: string;
  title: string;
  excerpt: string;
  summary: string;
  body: string;
  tags: string[];
  field: string;
  narrativeArc: NarrativeArcId;
  signalSource?: string;
  isBreakout: boolean;
  sources: AutopilotSource[];
  povSummary?: string;
  reviewPassed: boolean;
  reviewSummary?: string;
  wordCount: number;
  status: AutopilotDraftStatus;
  scheduledFor?: string;
  publishedPostId?: string;
  createdAt: string;
  audit?: AutopilotAuditReport;
}

export interface ScheduledCampaignJob {
  id: string;
  signalTitle: string;
  signalUrl: string;
  field: string;
  scheduledFor: string;
  status: 'pending' | 'generating' | 'ready' | 'failed';
  draftId?: string;
  error?: string;
}

export interface AutopilotRun {
  id: string;
  triggerType: AutopilotTriggerType;
  signalsScanned: number;
  postsGenerated: number;
  postsReviewedPassed: number;
  postsPublished: number;
  emailSent: boolean;
  note?: string;
  createdAt: string;
}

export type AutopilotStreamStage =
  | 'scanning_topics'
  | 'selected_topic'
  | 'discovering_sources'
  | 'reading_sites'
  | 'synthesizing'
  | 'drafting'
  | 'auditing'
  | 'complete'
  | 'error';

export interface AutopilotStreamEvent {
  type: 'progress' | 'complete' | 'error';
  stage: AutopilotStreamStage;
  message: string;
  signal?: AutopilotSignal;
  signals?: AutopilotSignal[];
  sources?: AutopilotSource[];
  editorialChoices?: string;
  narrativeArcLabel?: string;
  draft?: AutopilotDraft;
  signalsScanned?: number;
  scannedAt?: string;
  error?: string;
  status?: number;
}

export interface BillingGuardConfig {
  zeroBillMode: boolean;
  emergencyAiKillSwitch: boolean;
  allowSearchGrounding: boolean;
  allowBackgroundAutopilot: boolean;
  dailyGeminiCallCap: number;
  flashLiteDailyCallCap?: number;
  hydrogenDailyCallCap?: number;
  rpmLimit?: number;
  dailyGeminiTokenCap: number;
  monthlyGeminiTokenCap: number;
  monthlyBudgetCapUsd: number;
  firestoreReadAlertPct: number;
  firestoreWriteAlertPct: number;
  completedChecklistIds: string[];
  updatedAt: string;
}

export interface BillingDailyRecord {
  day: string; // YYYY-MM-DD (America/Los_Angeles)
  geminiCalls: number;
  geminiBlockedCalls: number;
  geminiInputTokens: number;
  geminiOutputTokens: number;
  geminiThinkingTokens: number;
  geminiGroundedCalls: number;
  estimatedPaidCostMicros: number; // USD * 1_000_000 (worst-case paid-tier estimate)
  serverRequests: number;
  cacheHitsSaved: number;
  bytesSavedByCache: number;
  rateLimitedRequests: number;
  updatedAt: string;
}

export interface GeminiUsageEvent {
  id: string;
  at: string;
  endpoint: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  grounded: boolean;
  status: 'allowed' | 'blocked';
  estimatedPaidCostMicros: number;
  reason?: string;
}

export interface ServerBillingSummary {
  day: string;
  uptimeSeconds: number;
  memoryRssMb: number;
  config: BillingGuardConfig;
  today: BillingDailyRecord;
  monthToDate: {
    geminiCalls: number;
    geminiBlockedCalls: number;
    geminiInputTokens: number;
    geminiOutputTokens: number;
    geminiThinkingTokens: number;
    geminiGroundedCalls: number;
    estimatedPaidCostUsd: number;
    effectiveZeroBillUsd: number;
  };
  serverMetrics: {
    totalRequests: number;
    ssrRequests: number;
    apiRequests: number;
    mediaRequests: number;
    resumeRequests: number;
    crawlerRequests: number;
    rateLimitedRequests: number;
    seoCacheHits: number;
    seoCacheMisses: number;
    mediaCacheHits: number;
    mediaCacheMisses: number;
    mediaCacheEntries: number;
    resumeCacheHits: number;
    resumeCacheMisses: number;
    serverFirestoreReads: number;
    readsSavedByCache: number;
    bytesSavedByCache: number;
    avgResponseMs: number;
    estimatedMonthlyRequests: number;
    estimatedMonthlyVcpuSec: number;
    estimatedMonthlyGibSec: number;
  };
  quotaBreaker?: {
    armed: boolean;
    tripped: boolean;
    reason?: string;
    metric?: string;
    retryAfterSeconds: number;
    resetLabel: string;
    dailyRequests: number;
    dailyRequestCap: number;
    monthlyRequests: number;
    monthlyRequestCap: number;
    dailyEgressBytes: number;
    dailyEgressCapBytes: number;
    dailyServerReads: number;
    dailyServerReadCap: number;
  };
  recentAiEvents: GeminiUsageEvent[];
}

export type SocialAngle = 'builder-insight' | 'contrarian-take' | 'technical-breakdown';

export interface SocialRepurposeResult {
  oneLiner: string;
  linkedinPost: string;
  xThread: string[];
  angle: SocialAngle;
  generatedAt: string;
}

export interface AuthorStyleProfileDto {
  sampleCount: number;
  avgSentenceWords: number;
  sentenceStdDev: number;
  shortSentencePct: number;
  avgParagraphWords: number;
  usesCodeBlocksPct: number;
  usesTablesPct: number;
  firstPersonRatio: number;
  rhythmDirective: string;
  exemplars: Array<{ title: string; excerpt: string }>;
  internalLinkCandidates: Array<{ title: string; slug: string; overlapScore: number }>;
}

export interface EditorialPublishTarget {
  id: string;
  name: string;
  type: 'webhook';
  url: string;
  authHeaderName?: string;
  authHeaderValue?: string;
  enabled: boolean;
}

export interface PublicMonetizationConfig {
  enabled: boolean;
  tipLabel: string;
  tipNote: string;
  tipUrl: string;
  proKitEnabled: boolean;
  proKitTitle: string;
  proKitDescription: string;
  proKitPriceLabel: string;
  proKitUrl: string;
  sponsorEnabled: boolean;
  sponsorLabel: string;
  sponsorPitch: string;
  sponsorUrl: string;
  updatedAt: string;
}

// =========================================================================
// Engineering Problem Radar, Guided Lab, Colab Drive Sync & GitHub Repro Types
// =========================================================================
export type LabSessionStatus = 'researching' | 'experimenting' | 'drafting' | 'exported';
export type LabRuntimeTier = 'browser' | 'browser-mini-rag' | 'colab';
export type LabExecutionTier = 'github_actions_cpu' | 'colab_heavy' | 'browser_quick';
export type LabExecutionTierOverride = 'auto' | LabExecutionTier;
export type LabModelPreference = 'auto' | 'lite' | 'hydrogen';
export type LabCellLanguage = 'python' | 'sql' | 'javascript' | 'markdown';
export type LabChatMode = 'brainstorm' | 'code' | 'coedit';
export type LabWebSearchMode = 'off' | 'docs_research' | 'free' | 'google';
export type LabStageStep = 1 | 2 | 3 | 4 | 5;

export type ProblemSourcePlatform =
  | 'stackoverflow'
  | 'stackexchange'
  | 'github'
  | 'hackernews'
  | 'arxiv'
  | 'gemini_search'
  | 'reddit'
  | 'manual';
export type ProblemSignalKind = 'practitioner_problem' | 'practitioner_need' | 'research_signal';
export type ProblemStackTag = string;
export type ProblemStatus = 'new' | 'saved' | 'investigating' | 'archived';

export interface VerifiedProblemSource {
  platform: ProblemSourcePlatform;
  site?: string;
  url: string;
  title: string;
  apiExcerpt?: string;
  signalKind?: ProblemSignalKind;
  createdAt?: string;
  views?: number;
  answerCount?: number;
  hasAcceptedAnswer?: boolean;
  reactions?: number;
  comments?: number;
  repo?: string;
  verifiedHttpStatus: number;
  verifiedAt: string;
}

export interface PriorArtLink {
  platform: 'github_repo' | 'stackoverflow_accepted';
  title: string;
  url: string;
  stars?: number;
  score?: number;
  updatedAt?: string;
}

export interface FilteredOutItem {
  id: string;
  platform: ProblemSourcePlatform;
  title: string;
  url: string;
  rule: string;
  layer: 'rule' | 'model';
}

export interface ProblemRubricDimension {
  score: number; // 0-5
  rationale: string;
}

export interface ProblemRubric {
  frequencyRecency: ProblemRubricDimension;
  unansweredGap: ProblemRubricDimension;
  priorArt?: ProblemRubricDimension;
  measurability: ProblemRubricDimension;
  generalizability: ProblemRubricDimension;
  stackFit: ProblemRubricDimension;
  freeCompute: ProblemRubricDimension;
  totalScore: number; // 0-100 absolute weighted score (no forced spread)
  priorArtLinks?: PriorArtLink[];
  computedInCode?: {
    views: number;
    reactions: number;
    comments: number;
    ageDays: number;
    unansweredRatio: number;
  };
}

export interface ProblemCandidate {
  id: string;
  title: string;
  anonymizedSummary: string;
  stackTags: ProblemStackTag[];
  genericDirection: string;
  sources: VerifiedProblemSource[];
  priorArtLinks?: PriorArtLink[];
  rubric: ProblemRubric;
  signalKind?: ProblemSignalKind;
  rank?: number;
  percentile?: number;
  executionTier?: LabExecutionTier;
  executionReason?: string;
  suggestedLibraries?: string[];
  discoveryMode?: 'radar' | 'career_advisor';
  careerRelevance?: string;
  learningFocus?: string;
  resumeBullet?: string;
  interviewDefense?: {
    hook: string;
    tradeoff: string;
    benchmarkMetric: string;
  };
  targetCompanies?: string[];
  targetCompanyRound?: string;
  interviewContext?: string;
  handsOnExercise?: string;
  baselineVsSolution?: {
    baseline: string;
    candidate: string;
  };
  status: ProblemStatus;
  discoveredAt: string;
  updatedAt: string;
}

export interface CareerLevelUpDomain {
  id: string;
  label: string;
  focusHint: string;
  targetSkill: string;
}

export interface CareerLevelUpProfile {
  id: string;
  engineerName: string;
  currentRole: string;
  targetRole: string;
  targetCompanies: string[];
  currentCompensationContext?: string;
  experienceSummary: string;
  keyAchievements: string[];
  domainTopics: CareerLevelUpDomain[];
  updatedAt: string;
}

export interface ProblemRadarScanConfig {
  topics?: string[];
  trackedGithubRepos: string[];
  stackOverflowTags: string[];
  stackFocus: ProblemStackTag[];
  enableStackOverflow: boolean;
  enableGitHubIssues: boolean;
  enableHackerNews: boolean;
  enableArxiv?: boolean;
  enableReddit?: boolean;
  enableGeminiSearchSupplement: boolean;
  minScore?: number;
}

export interface LabHypothesis {
  id: string;
  statement: string;
  howToTest: string;
  recommendedRuntime: LabRuntimeTier;
  starterLanguage: 'python' | 'sql' | 'javascript';
  starterCode?: string;
}

export interface LabDossier {
  businessProblem: string;
  executiveSummary: string;
  vendorClaims: string[];
  practitionerPushback: string[];
  openQuestions: string[];
  quantitativeFacts: string[];
  hypotheses: LabHypothesis[];
  sources: AutopilotSource[];
  synthesizedAt: string;
}

/**
 * Compact run output — chartDataUrl (base64 images) stays strictly ephemeral in browser RAM,
 * while bounded stdout/stderr/metrics persist cleanly to Firestore per lab.
 */
export interface LabCellRun {
  executedAt: string;
  runtime: 'pyodide' | 'duckdb' | 'js-worker' | 'colab-sync';
  status: 'ok' | 'error' | 'timeout';
  durationMs: number;
  stdout: string;
  stderr: string;
  tablePreview?: string;
  chartDataUrl?: string;
  parsedMetrics?: Record<string, string | number>;
}

export interface LabRunRecord {
  id: string;
  executedAt: string;
  target: 'browser' | 'colab' | 'actions';
  cellId?: string;
  cellTitle?: string;
  runtime: string;
  status: 'ok' | 'error' | 'timeout' | 'completed' | 'failed';
  durationMs?: number;
  stdoutSnippet?: string;
  stderrSnippet?: string;
  parsedMetrics?: Record<string, string | number>;
  metricsCount?: number;
  runUrl?: string;
  diagnosis?: string;
}

export interface LabCell {
  id: string;
  title: string;
  language: LabCellLanguage;
  runtimeTarget: LabRuntimeTier;
  code: string;
  pinnedAsEvidence: boolean;
  /** Ephemeral chartDataUrl is stripped; compact run logs/metrics persist to Firestore */
  lastRun?: LabCellRun;
}

export interface LabPinnedMetric {
  id: string;
  key: string;
  value: string | number;
  unit?: string;
  baseline?: string | number;
  delta?: string;
  source: 'browser' | 'colab' | 'actions' | 'manual';
  capturedAt: string;
}

export interface LabPinnedTakeaway {
  id: string;
  text: string;
  source: 'browser' | 'colab' | 'actions' | 'manual';
  capturedAt: string;
}

export interface LabReproMetadata {
  hardware: string;
  runtime: string;
  pythonVersion: string;
  packages: string[];
  datasetSource: string;
  databaseSource: string;
  randomSeed: string;
}

export interface LabColabSync {
  driveFileId: string;
  driveFileName: string;
  colabUrl: string;
  lastSyncedAt?: string;
  lastMetricsSyncedAt?: string;
}

export interface LabGitHubSync {
  owner: string;
  repo: string;
  branch: string;
  folderPath: string;
  repoFolderUrl: string;
  colabGithubUrl: string;
  lastCommitSha?: string;
  lastPushedAt?: string;
  lastPushedHash?: string;
  lastCommitMessage?: string;
  safetyScanPassedAt?: string;
}

export interface LabActionsRunState {
  owner: string;
  repo: string;
  branch: string;
  workflowFile: string;
  runId?: number;
  runUrl?: string;
  status: 'idle' | 'queued' | 'in_progress' | 'completed' | 'failed';
  conclusion?: string;
  triggeredAt?: string;
  completedAt?: string;
  metricsPulledAt?: string;
  failedStepName?: string;
  errorLogExcerpt?: string;
  lastError?: string;
}

export interface LabContextReadiness {
  score: number; // 0-100
  readyToBuild: boolean;
  summary: string;
  checks: Array<{
    key: string;
    label: string;
    met: boolean;
  }>;
}

export interface LabProblemRef {
  problemId: string;
  title: string;
  anonymizedSummary: string;
  genericDirection: string;
  stackTags: ProblemStackTag[];
  rubricTotal: number;
  sources: VerifiedProblemSource[];
  resumeBullet?: string;
  interviewDefense?: {
    hook: string;
    tradeoff: string;
    benchmarkMetric: string;
  };
  targetCompanies?: string[];
  targetCompanyRound?: string;
  interviewContext?: string;
  handsOnExercise?: string;
  baselineVsSolution?: {
    baseline: string;
    candidate: string;
  };
}

export interface LabObservations {
  whatWorked: string;
  whatBroke: string;
  tradeoffsAndVerdict: string;
  businessTakeaway: string;
}

export interface LabWebCitation {
  title: string;
  url: string;
  source?: string;
}

export interface LabDraftPatch {
  id: string;
  label: string;
  action: 'replace_body' | 'append_section' | 'set_metadata';
  title?: string;
  excerpt?: string;
  tags?: string[];
  content?: string;
  applied?: boolean;
}

export interface LabChatMessage {
  id: string;
  role: 'user' | 'assistant';
  mode: LabChatMode;
  text: string;
  createdAt: string;
  webSearchMode?: LabWebSearchMode;
  groundedUsed?: boolean;
  modelUsed?: string;
  fallbackNotice?: string;
  citations?: LabWebCitation[];
  removedCitationUrls?: string[];
  suggestedCells?: Array<{
    title: string;
    language: 'python' | 'sql' | 'javascript';
    runtimeTarget: LabRuntimeTier;
    code: string;
  }>;
  suggestions?: string[];
  draftPatch?: LabDraftPatch;
}

export interface LabDraftState {
  title: string;
  slug: string;
  excerpt: string;
  summary: string;
  tags: string[];
  body: string;
  publishedPostId?: string;
}

export interface LabSession {
  id: string;
  title: string;
  field: string;
  status: LabSessionStatus;
  currentStep: LabStageStep;
  businessProblem: string;
  successMetric: string;
  currentPlan?: string;
  executionTier?: LabExecutionTier;
  executionTierOverride?: LabExecutionTierOverride;
  executionReason?: string;
  suggestedLibraries?: string[];
  excludedSourceUrls?: string[];
  includeFileUploadHelper?: boolean;
  preferredModelTier?: LabModelPreference;
  chatMessageCount?: number;
  problemRef?: LabProblemRef;
  signalIds: string[];
  signals: AutopilotSignal[];
  referenceUrls: string[];
  dossier?: LabDossier;
  cells: LabCell[];
  runHistory?: LabRunRecord[];
  pinnedMetrics: LabPinnedMetric[];
  pinnedTakeaways: LabPinnedTakeaway[];
  reproMetadata: LabReproMetadata;
  colabSync?: LabColabSync;
  githubSync?: LabGitHubSync;
  actionsRun?: LabActionsRunState;
  observations: LabObservations;
  chatHistory: LabChatMessage[];
  draft: LabDraftState;
  createdAt: string;
  updatedAt: string;
}

export interface LabReadinessCheck {
  id: string;
  label: string;
  passed: boolean;
  detail: string;
}

export interface LabReadinessReport {
  passed: boolean;
  score: number;
  wordCount: number;
  checks: LabReadinessCheck[];
  clichesFound: string[];
}

export type SafetyFindingSeverity = 'critical' | 'warning';

export interface SafetyScanFinding {
  id: string;
  severity: SafetyFindingSeverity;
  category: 'secret' | 'pii' | 'local-path' | 'individual-handle' | 'oversized-blob';
  filePath: string;
  line: number;
  message: string;
  snippet: string;
}

export interface SafetyScanReport {
  passed: boolean; // true only when criticalCount === 0
  criticalCount: number;
  warningCount: number;
  findings: SafetyScanFinding[];
  scannedFiles: number;
  scannedAt: string;
}

export interface ReproBundleFile {
  path: string; // relative path inside labs/<slug>/ e.g. README.md
  content: string;
  description: string;
}

export interface ReproBundle {
  slug: string;
  folderPath: string; // labs/<slug>
  files: ReproBundleFile[];
  generatedAt: string;
}

export interface GitHubAuthStatus {
  configured: boolean;
  connected: boolean;
  authMode?: 'oauth' | 'pat' | 'none';
  patConfigured?: boolean;
  login?: string;
  avatarUrl?: string;
  scopes?: string[];
  callbackUrls: {
    development: string;
    shared: string;
  };
}

export interface GitHubRepoSummary {
  id: number;
  name: string;
  fullName: string;
  owner: string;
  defaultBranch: string;
  private: boolean;
  htmlUrl: string;
}

export interface ApiQuotaStatus {
  stackExchange: {
    keyConfigured: boolean;
    remaining: number | null;
    max: number | null;
    updatedAt?: string;
  };
  github: {
    keyConfigured: boolean;
    remaining: number | null;
    limit: number | null;
    resetAt?: string;
    updatedAt?: string;
  };
}

export interface ModelAvailabilityStatus {
  checkedAt: string | null;
  configured: {
    flashLite: string;
    hydrogen: string;
    embed: string;
  };
  availability: {
    flashLite: boolean | null;
    hydrogen: boolean | null;
    embed: boolean | null;
  };
  warnings: string[];
}

export interface WorkbenchStatusSummary {
  billingPosture: {
    zeroBillMode: boolean;
    monthlyBudgetCapUsd: number;
    capsElevatedForNoBilling: boolean;
    postureLabel: string;
    disclaimer: string;
  };
  gemini: {
    flashLiteCallsToday: number;
    flashLiteDailyCap: number;
    hydrogenCallsToday: number;
    hydrogenDailyCap: number;
    totalCallsToday: number;
    totalDailyCap: number;
    rpmLimit: number;
    callsLastMinute: number;
  };
  externalApis: ApiQuotaStatus;
  models: ModelAvailabilityStatus;
}





