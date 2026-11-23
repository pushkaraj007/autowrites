import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Briefcase,
  Building2,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  FlaskConical,
  FolderGit2,
  GitBranch,
  GraduationCap,
  Laptop,
  Loader2,
  MessageSquare,
  Pin,
  Play,
  Plus,
  RefreshCw,
  Save,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
  Target,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  callLabMiniRagBridge,
  createGitHubLabRepo,
  diagnoseLabError,
  disconnectGitHubOAuth,
  fetchGitHubAuthStatus,
  fetchGitHubOAuthUrl,
  fetchGitHubRepos,
  loadDefaultLabGitHubRepo,
  pollLabGitHubActions,
  pullLabGitHubActionsMetrics,
  pushLabBundleToGitHub,
  runLabOnGitHubActions,
  saveDefaultLabGitHubRepo,
  verifyReferenceUrl,
} from '../../../services/autopilotService.ts';
import {
  COLAB_BLANK_NOTEBOOK_URL,
  parseColabSummaryFromIpynb,
} from '../../../services/colabDriveService.ts';
import { runJsLabCell, runPythonLabCell, runSqlLabCell } from '../../../services/labRuntime.ts';
import type {
  GitHubAuthStatus,
  GitHubRepoSummary,
  LabActionsRunState,
  LabCell,
  LabChatMode,
  LabDraftPatch,
  LabExecutionTier,
  LabExecutionTierOverride,
  LabModelPreference,
  LabPinnedMetric,
  LabRunRecord,
  LabRuntimeTier,
  LabSession,
  LabWebSearchMode,
} from '../../../types.ts';
import {
  buildCleanRepoName,
  buildConventionalCommitMessage,
  computeLabBundleHash,
  buildReproducibilityBundle,
  inferPipPackagesFromCells,
  resolveEffectiveExecutionTier,
  scanBundleForSafety,
} from '../../../utils/labSafetyAndBundle.ts';
import LabChatbotPanel from './LabChatbotPanel.tsx';
import LabCoEditView from './LabCoEditView.tsx';

export type WorkspaceStep = 'brief' | 'studio' | 'chat' | 'run' | 'export';

interface LabWorkspaceViewProps {
  session: LabSession;
  activeStep: WorkspaceStep;
  onChangeStep: (step: WorkspaceStep) => void;
  onChangeSession: (updater: (prev: LabSession) => LabSession) => void;
  onSaveSession: (next?: LabSession) => Promise<void>;
  savingSession: boolean;
  onSynthesizeDossier: () => Promise<void>;
  synthesizing: boolean;
  onGenerateWorkingNotebook?: () => Promise<void>;
  generatingNotebook?: boolean;
  // Embedded Step 2 Chat props
  chatMode: LabChatMode;
  onChatModeChange: (mode: LabChatMode) => void;
  modelPreference: LabModelPreference;
  onModelPreferenceChange: (pref: LabModelPreference) => void;
  webSearchMode: LabWebSearchMode;
  onWebSearchModeChange: (mode: LabWebSearchMode) => void;
  chatSending: boolean;
  chatError?: string | null;
  onRetryLastChat?: () => void;
  chatSearchNotice: string | null;
  chatPromptSeed?: string;
  onConsumePromptSeed: () => void;
  onSendChat: (message: string, overrideMode?: LabChatMode) => Promise<void>;
  onAddSuggestedCell: (cell: {
    title: string;
    language: 'python' | 'sql' | 'javascript';
    runtimeTarget: LabRuntimeTier;
    code: string;
  }) => void;
  onApplyDraftPatch: (messageId: string, patch: LabDraftPatch) => void;
  onRemoveSourceUrl: (url: string) => void;
  onRemoveCitation: (messageId: string, url: string) => void;
  onClearChatHistory: () => void;
  onAutoCaptureTakeaways: (
    baseSession: LabSession,
    runSummary: {
      stdout?: string;
      stderr?: string;
      parsedMetrics?: Record<string, string | number>;
      source: 'browser' | 'colab' | 'manual';
    },
  ) => Promise<void>;
  // Step 4 Draft handoff props
  onGenerateFullBlog: () => Promise<void>;
  generatingBlog: boolean;
  onPublishBlogNow: () => Promise<void>;
  publishingBlog: boolean;
  onSaveAsWritingDraft: () => Promise<void>;
  savingPostDraft: boolean;
  onOpenInPostEditor: () => void;
  onAskCopilot: (prompt: string, mode: LabChatMode) => void;
  onNotify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}

const STEP_ITEMS: Array<{ id: WorkspaceStep; num: string; label: string }> = [
  { id: 'brief', num: '1', label: 'Brief & Context' },
  { id: 'chat', num: '2', label: 'Chat & Scoping' },
  { id: 'run', num: '3', label: 'Code & Run' },
  { id: 'export', num: '4', label: 'Publish & Co-Edit' },
];

const TIER_LABELS: Record<LabExecutionTier, string> = {
  github_actions_cpu: 'GitHub Actions CPU',
  colab_heavy: 'Google Colab (GPU / Files)',
  browser_quick: 'Browser Quick',
};

export default function LabWorkspaceView({
  session,
  activeStep,
  onChangeStep,
  onChangeSession,
  onSaveSession,
  savingSession,
  onSynthesizeDossier,
  synthesizing,
  onGenerateWorkingNotebook,
  generatingNotebook = false,
  chatMode,
  onChatModeChange,
  modelPreference,
  onModelPreferenceChange,
  webSearchMode,
  onWebSearchModeChange,
  chatSending,
  chatError,
  onRetryLastChat,
  chatSearchNotice,
  chatPromptSeed,
  onConsumePromptSeed,
  onSendChat,
  onAddSuggestedCell,
  onApplyDraftPatch,
  onRemoveSourceUrl,
  onRemoveCitation,
  onClearChatHistory,
  onAutoCaptureTakeaways,
  onGenerateFullBlog,
  generatingBlog,
  onPublishBlogNow,
  publishingBlog,
  onSaveAsWritingDraft,
  savingPostDraft,
  onOpenInPostEditor,
  onAskCopilot,
  onNotify,
}: LabWorkspaceViewProps) {

  const defaultCommitMsg = useMemo(() => buildConventionalCommitMessage(session), [session]);
  const cleanLabRepoName = useMemo(() => buildCleanRepoName(session.title), [session.title]);

  const effectiveTierInfo = useMemo(() => resolveEffectiveExecutionTier(session), [session]);
  const effectiveTier = effectiveTierInfo.tier;
  const [activeRunLane, setActiveRunLane] = useState<LabExecutionTier>(effectiveTier);

  useEffect(() => {
    setActiveRunLane(effectiveTier);
  }, [effectiveTier, session.id]);

  // Step 1 Brief state
  const [newRefUrl, setNewRefUrl] = useState('');
  const [verifyingRefUrl, setVerifyingRefUrl] = useState(false);
  const [libsInput, setLibsInput] = useState((session.suggestedLibraries || []).join(', '));
  const [showDossier, setShowDossier] = useState(false);
  const [copiedResumeBullet, setCopiedResumeBullet] = useState(false);

  const handleCopyResumeBullet = async (bulletText: string) => {
    try {
      await navigator.clipboard.writeText(bulletText);
      setCopiedResumeBullet(true);
      onNotify('Copied verified resume bullet to clipboard!', 'success');
      setTimeout(() => setCopiedResumeBullet(false), 2200);
    } catch {
      onNotify('Failed to copy to clipboard', 'error');
    }
  };

  useEffect(() => {
    setLibsInput((session.suggestedLibraries || []).join(', '));
  }, [session.id, session.suggestedLibraries?.join(',')]);

  // Step 3 Browser Runner & Gemini Error-Fix state
  const [runningCellId, setRunningCellId] = useState<string | null>(null);
  const [fixingCellId, setFixingCellId] = useState<string | null>(null);
  const [cellFixDiagnosis, setCellFixDiagnosis] = useState<Record<string, string>>({});
  const [runnerStatus, setRunnerStatus] = useState('');
  const abortRef = useRef<AbortController | null>(null);

  // Step 3 Google Colab (via Public GitHub Repo + Zero-Setup Blank Colab) state
  const [syncingColabGitHub, setSyncingColabGitHub] = useState(false);
  const [pasteColabText, setPasteColabText] = useState('');
  const [publicColabUrlInput, setPublicColabUrlInput] = useState('');
  const [copiedColabScript, setCopiedColabScript] = useState(false);
  const ipynbFileInputRef = useRef<HTMLInputElement | null>(null);

  // Step 3 Pinned Metric / Takeaway manual form
  const [metricKey, setMetricKey] = useState('');
  const [metricValue, setMetricValue] = useState('');
  const [metricUnit, setMetricUnit] = useState('');
  const [metricBaseline, setMetricBaseline] = useState('');
  const [takeawayInput, setTakeawayInput] = useState('');

  // GitHub Auth, Auto-Repo Creation, Actions & Push state (shared between Step 3 & Step 4)
  const [ghStatus, setGhStatus] = useState<GitHubAuthStatus | null>(null);
  const [ghLoadingStatus, setGhLoadingStatus] = useState(false);
  const [ghRepos, setGhRepos] = useState<GitHubRepoSummary[]>([]);
  const [showCreateRepo, setShowCreateRepo] = useState(false);
  const [newRepoName, setNewRepoName] = useState('');
  const [creatingRepo, setCreatingRepo] = useState(false);
  const [selectedRepoFull, setSelectedRepoFull] = useState(
    session.githubSync
      ? `${session.githubSync.owner}/${session.githubSync.repo}`
      : session.actionsRun
        ? `${session.actionsRun.owner}/${session.actionsRun.repo}`
        : '',
  );
  const [targetBranch, setTargetBranch] = useState(
    session.githubSync?.branch || session.actionsRun?.branch || 'main',
  );
  const [commitMessage, setCommitMessage] = useState(
    session.githubSync?.lastCommitMessage || defaultCommitMsg,
  );
  const [confirmGitHubPush, setConfirmGitHubPush] = useState(false);
  const [pushingGitHub, setPushingGitHub] = useState(false);
  const [dispatchingActions, setDispatchingActions] = useState(false);
  const [pollingActions, setPollingActions] = useState(false);
  const [pullingActionsMetrics, setPullingActionsMetrics] = useState(false);
  const [liveActionSteps, setLiveActionSteps] = useState<
    Array<{ name: string; status: string; conclusion?: string | null }>
  >([]);
  const [runElapsedSec, setRunElapsedSec] = useState<number>(0);

  // Step 4 Bundle file preview & packages input
  const [selectedBundleFile, setSelectedBundleFile] = useState('README.md');
  const [reproPackagesInput, setReproPackagesInput] = useState(
    session.reproMetadata.packages.join(', '),
  );

  useEffect(() => {
    setReproPackagesInput(session.reproMetadata.packages.join(', '));
  }, [session.id, session.reproMetadata.packages.join(',')]);

  const labSlug = slugifyLabName(session.draft?.slug || session.title);
  const cleanLabRepoName = `lab-${labSlug}`.slice(0, 80);

  const selectedRepoObj = useMemo(() => {
    const targetSlug = cleanLabRepoName.toLowerCase();
    const dedicated = ghRepos.find((r) => r.name.toLowerCase() === targetSlug);
    if (dedicated) return dedicated;
    if (selectedRepoFull) {
      return ghRepos.find((r) => r.fullName === selectedRepoFull);
    }
    return undefined;
  }, [ghRepos, cleanLabRepoName, selectedRepoFull]);

  // Mandatory stripOutputs: true for all reproducibility bundles & pushes
  const reproBundle = useMemo(
    () =>
      buildReproducibilityBundle(session, {
        stripOutputs: true,
        includeActionsRunner: true,
        includeFileUploadHelper: Boolean(session.includeFileUploadHelper),
        githubOwner: selectedRepoObj?.owner || session.githubSync?.owner,
        githubRepo: selectedRepoObj?.name || session.githubSync?.repo,
        githubBranch: targetBranch || session.githubSync?.branch || 'main',
      }),
    [session, selectedRepoObj, targetBranch],
  );

  const currentBundleHash = useMemo(
    () => computeLabBundleHash(session, reproBundle.files),
    [session, reproBundle.files],
  );

  const isGitHubSynced = Boolean(
    session.githubSync?.lastPushedHash && session.githubSync.lastPushedHash === currentBundleHash,
  );

  const safetyReport = useMemo(
    () => scanBundleForSafety(reproBundle.files),
    [reproBundle.files],
  );

  const excludedSet = useMemo(
    () => new Set((session.excludedSourceUrls || []).map((u) => u.trim().toLowerCase())),
    [session.excludedSourceUrls],
  );

  const visibleProblemSources = useMemo(
    () =>
      (session.problemRef?.sources || []).filter(
        (s) => !excludedSet.has(s.url.trim().toLowerCase()),
      ),
    [session.problemRef?.sources, excludedSet],
  );

  const visibleRefUrls = useMemo(
    () => session.referenceUrls.filter((u) => !excludedSet.has(u.trim().toLowerCase())),
    [session.referenceUrls, excludedSet],
  );

  // Load GitHub OAuth status when opening Step 3 or Step 4
  const refreshGitHubStatus = async () => {
    setGhLoadingStatus(true);
    try {
      const st = await fetchGitHubAuthStatus();
      setGhStatus(st);
      if (st.connected) {
        const repos = await fetchGitHubRepos();
        setGhRepos(repos);
        const dedicatedSlug = cleanLabRepoName.toLowerCase();
        const dedicated = repos.find((r) => r.name.toLowerCase() === dedicatedSlug);
        if (dedicated) {
          setSelectedRepoFull(dedicated.fullName);
          setTargetBranch(dedicated.defaultBranch || 'main');
        } else if (session.githubSync) {
          const syncRepo = repos.find(
            (r) =>
              r.fullName.toLowerCase() ===
              `${session.githubSync!.owner}/${session.githubSync!.repo}`.toLowerCase(),
          );
          if (syncRepo) {
            setSelectedRepoFull(syncRepo.fullName);
            setTargetBranch(syncRepo.defaultBranch || 'main');
          }
        } else {
          // Dedicated repo will be auto-created on first run/push for this lab
          setSelectedRepoFull('');
          setTargetBranch('main');
        }
      } else {
        setGhRepos([]);
      }
    } catch {
      // Non-fatal
    } finally {
      setGhLoadingStatus(false);
    }
  };

  useEffect(() => {
    if ((activeStep === 'run' || activeStep === 'export') && !ghStatus) {
      void refreshGitHubStatus();
    }
  }, [activeStep]);

  useEffect(() => {
    const onMsg = (ev: MessageEvent) => {
      if (ev.origin !== window.location.origin) return;
      if (!ev.data || typeof ev.data !== 'object') return;
      if (ev.data.type === 'GITHUB_OAUTH_SUCCESS') {
        onNotify(`Connected GitHub${ev.data.login ? ` as @${ev.data.login}` : ''}`, 'success');
        void refreshGitHubStatus();
      } else if (ev.data.type === 'GITHUB_OAUTH_ERROR') {
        onNotify(ev.data.message || 'GitHub sign-in failed.', 'error');
      }
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [onNotify]);

  // Auto-poll GitHub Actions every 4s while queued or in_progress, with live elapsed timer
  useEffect(() => {
    const ar = session.actionsRun;
    if (!ar || (ar.status !== 'queued' && ar.status !== 'in_progress')) {
      setRunElapsedSec(0);
      return;
    }
    const startMs = ar.triggeredAt ? new Date(ar.triggeredAt).getTime() : Date.now();
    setRunElapsedSec(Math.max(1, Math.round((Date.now() - startMs) / 1000)));

    const secTimer = window.setInterval(() => {
      setRunElapsedSec(Math.max(1, Math.round((Date.now() - startMs) / 1000)));
    }, 1000);

    const pollTimer = window.setInterval(() => {
      void handlePollGitHubActions(true);
    }, 4000);

    return () => {
      window.clearInterval(secTimer);
      window.clearInterval(pollTimer);
    };
  }, [session.actionsRun?.status, session.actionsRun?.runId, session.actionsRun?.triggeredAt, session.id]);

  // =========================================================================
  // Step 1 Helpers
  // =========================================================================
  const handleAddVerifiedRefUrl = async () => {
    const clean = newRefUrl.trim();
    if (!clean) return;
    setVerifyingRefUrl(true);
    try {
      const res = await verifyReferenceUrl(clean);
      if (!res.ok) {
        onNotify(res.reason || `URL returned HTTP ${res.status}.`, 'error');
        return;
      }
      onChangeSession((prev) => ({
        ...prev,
        referenceUrls: Array.from(new Set([...prev.referenceUrls, clean])).slice(0, 12),
        excludedSourceUrls: (prev.excludedSourceUrls || []).filter(
          (u) => u.trim().toLowerCase() !== clean.toLowerCase(),
        ),
      }));
      setNewRefUrl('');
      onNotify(`Verified public URL (HTTP ${res.status}) and added to Brief.`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'URL verification failed.', 'error');
    } finally {
      setVerifyingRefUrl(false);
    }
  };

  // =========================================================================
  // Step 3A: GitHub OAuth & Actions CPU Runner
  // =========================================================================
  const handleConnectGitHub = async () => {
    try {
      const { url } = await fetchGitHubOAuthUrl();
      const popup = window.open(url, 'github_oauth_lab', 'width=640,height=720');
      if (!popup) {
        onNotify('Popup was blocked. Please allow popups for GitHub sign-in.', 'error');
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to launch GitHub OAuth.', 'error');
    }
  };

  const handleDisconnectGitHub = async () => {
    await disconnectGitHubOAuth();
    setGhStatus((prev) => (prev ? { ...prev, connected: false, login: undefined } : prev));
    setGhRepos([]);
    onNotify('Disconnected GitHub OAuth.', 'info');
  };

  const createDedicatedRepoForLab = async (): Promise<GitHubRepoSummary> => {
    const repoSlug = `lab-${reproBundle.slug}`.slice(0, 80);
    const existing = ghRepos.find(
      (r) => r.name.toLowerCase() === repoSlug.toLowerCase(),
    );
    if (existing) {
      setSelectedRepoFull(existing.fullName);
      setTargetBranch(existing.defaultBranch || 'main');
      return existing;
    }

    const created = await createGitHubLabRepo({
      name: repoSlug,
      description: (session.businessProblem || session.title).slice(0, 220),
    });
    setGhRepos((prev) => [created, ...prev.filter((r) => r.fullName !== created.fullName)]);
    setSelectedRepoFull(created.fullName);
    setTargetBranch(created.defaultBranch || 'main');
    return created;
  };

  const handleRunGitHubActions = async (_autoCreateDedicatedRepo = false) => {
    if (!safetyReport.passed) {
      onNotify(
        `Safety scan blocked dispatch (${safetyReport.criticalCount} critical secret findings). Inspect Step 4 Safety Scan.`,
        'error',
      );
      return;
    }

    setDispatchingActions(true);
    try {
      // ALWAYS ensure every lab runs in its own dedicated repository (lab-<slug>)
      const repoSlug = `lab-${reproBundle.slug}`.slice(0, 80);
      const hadExisting = ghRepos.some(
        (r) => r.name.toLowerCase() === repoSlug.toLowerCase(),
      );
      const targetRepo = await createDedicatedRepoForLab();
      const createdNewRepo = !hadExisting;
      const branchToUse = targetRepo.defaultBranch || 'main';

      // Build fresh bundle targeted at resolved repo with includeActionsRunner: true so run_experiment.py is always pushed
      const actionsBundle = buildReproducibilityBundle(session, {
        stripOutputs: true,
        includeActionsRunner: true,
        includeFileUploadHelper: Boolean(session.includeFileUploadHelper),
        githubOwner: targetRepo.owner,
        githubRepo: targetRepo.name,
        githubBranch: branchToUse,
      });

      const res = await runLabOnGitHubActions({
        owner: targetRepo.owner,
        repo: targetRepo.name,
        branch: branchToUse,
        folderPath: actionsBundle.folderPath,
        slug: actionsBundle.slug,
        files: actionsBundle.files,
      });

      const nextSession: LabSession = {
        ...session,
        status: session.status === 'researching' ? 'experimenting' : session.status,
        githubSync: {
          owner: res.owner,
          repo: res.repo,
          branch: res.branch,
          folderPath: actionsBundle.folderPath,
          repoFolderUrl: res.repoFolderUrl,
          colabGithubUrl: res.colabGithubUrl,
          lastPushedAt: res.triggeredAt,
          lastPushedHash: currentBundleHash,
          lastCommitMessage: commitMessage.trim() || defaultCommitMsg,
          safetyScanPassedAt: res.safetyScanPassedAt,
        },
        actionsRun: {
          owner: res.owner,
          repo: res.repo,
          branch: res.branch,
          workflowFile: res.workflowFile,
          runId: res.runId,
          runUrl: res.runUrl,
          status: res.status,
          triggeredAt: res.triggeredAt,
        },
      };
      onChangeSession(() => nextSession);
      await onSaveSession(nextSession);
      onNotify(
        createdNewRepo
          ? `Created ${res.owner}/${res.repo}, pushed lab files, and started GitHub Actions CPU run.`
          : 'Pushed clean scripts & triggered GitHub Actions CPU runner. Polling status automatically…',
        'success',
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'GitHub Actions dispatch failed.', 'error');
    } finally {
      setDispatchingActions(false);
    }
  };

  const handlePullGitHubActionsMetrics = async (silent = false) => {
    const ar = session.actionsRun;
    if (!ar) return;
    setPullingActionsMetrics(true);
    try {
      const pulled = await pullLabGitHubActionsMetrics({
        owner: ar.owner,
        repo: ar.repo,
        branch: ar.branch,
        folderPath: session.githubSync?.folderPath || reproBundle.folderPath,
      });

      const runRec: LabRunRecord = {
        id: `run_act_${Date.now().toString(36)}`,
        executedAt: pulled.pulledAt,
        target: 'actions',
        runtime: 'github-actions-cpu',
        status: 'completed',
        metricsCount: pulled.metrics.length,
        runUrl: ar.runUrl,
      };

      const nextSession: LabSession = {
        ...session,
        pinnedMetrics: mergeMetrics(session.pinnedMetrics, pulled.metrics),
        runHistory: [runRec, ...(session.runHistory || [])].slice(0, 15),
        reproMetadata: {
          ...session.reproMetadata,
          ...pulled.envPatch,
        },
        actionsRun: {
          ...ar,
          status: 'completed',
          conclusion: 'success',
          metricsPulledAt: pulled.pulledAt,
          lastError: undefined,
        },
        ...(session.githubSync
          ? {
              githubSync: {
                ...session.githubSync,
                lastPushedHash: currentBundleHash,
              },
            }
          : {}),
      };
      onChangeSession(() => nextSession);
      await onSaveSession(nextSession);
      if (pulled.metrics.length > 0) {
        const metricMap: Record<string, string | number> = {};
        for (const m of pulled.metrics) metricMap[m.key] = m.value;
        void onAutoCaptureTakeaways(nextSession, {
          parsedMetrics: metricMap,
          source: 'colab',
        });
      }
      if (!silent) {
        onNotify(`Pulled ${pulled.metrics.length} metrics & environment metadata from GitHub Actions.`, 'success');
      }
    } catch (err) {
      if (!silent) {
        onNotify(err instanceof Error ? err.message : 'Failed to pull metrics.json from GitHub.', 'error');
      }
    } finally {
      setPullingActionsMetrics(false);
    }
  };

  const handlePollGitHubActions = async (silent = false) => {
    const ar = session.actionsRun;
    if (!ar) return;
    setPollingActions(true);
    try {
      const res = await pollLabGitHubActions({
        owner: ar.owner,
        repo: ar.repo,
        branch: ar.branch,
        runId: ar.runId,
      });
      if (res.steps && res.steps.length > 0) {
        setLiveActionSteps(res.steps);
      }
      const updatedRun: LabActionsRunState = {
        ...ar,
        runId: res.runId ?? ar.runId,
        runUrl: res.runUrl ?? ar.runUrl,
        status: res.status,
        conclusion: res.conclusion,
        completedAt: res.completedAt,
        failedStepName: res.failedStepName,
        errorLogExcerpt: res.errorLogExcerpt,
        lastError:
          res.lastError ||
          (res.status === 'failed'
            ? `Workflow concluded with "${res.conclusion || 'failure'}". Check run logs on GitHub.`
            : undefined),
      };
      onChangeSession((prev) => ({
        ...prev,
        actionsRun: updatedRun,
      }));
      if (res.status === 'failed') {
        await onSaveSession({
          ...session,
          actionsRun: updatedRun,
        });
      }
      if (res.status === 'completed' && !ar.metricsPulledAt) {
        onNotify('GitHub Actions run completed! Pulling metrics.json…', 'success');
        await handlePullGitHubActionsMetrics(false);
      } else if (!silent) {
        onNotify(`GitHub Actions status: ${res.status}${res.conclusion ? ` (${res.conclusion})` : ''}`, 'info');
      }
    } catch (err) {
      if (!silent) {
        onNotify(err instanceof Error ? err.message : 'Failed to poll GitHub Actions status.', 'error');
      }
    } finally {
      setPollingActions(false);
    }
  };

  // =========================================================================
  // Step 3B: Google Colab (Download .ipynb, Paste Summary, Optional Drive OAuth)
  // =========================================================================
  const handleDownloadIpynb = () => {
    const nbFile = reproBundle.files.find((f) => f.path === 'notebook.ipynb');
    if (!nbFile) return;
    const blob = new Blob([nbFile.content], { type: 'application/x-ipynb+json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${reproBundle.slug}.ipynb`;
    a.click();
    URL.revokeObjectURL(url);
    onNotify(`Downloaded ${reproBundle.slug}.ipynb (outputs stripped).`, 'success');
  };

  const handleParsePastedColabResults = () => {
    const raw = pasteColabText.trim();
    if (!raw) return;
    const now = new Date().toISOString();

    // Case 1: Full .ipynb JSON pasted
    if (raw.startsWith('{') && raw.includes('"cells"')) {
      try {
        const parsed = parseColabSummaryFromIpynb(raw, session.cells);
        onChangeSession((prev) => ({
          ...prev,
          pinnedMetrics: mergeMetrics(prev.pinnedMetrics, parsed.importedMetrics),
          reproMetadata: {
            ...prev.reproMetadata,
            ...parsed.envPatch,
          },
        }));
        setPasteColabText('');
        onNotify(
          `Imported ${parsed.importedMetrics.length} metrics & env metadata from pasted .ipynb (raw outputs discarded).`,
          'success',
        );
        return;
      } catch {
        // Fall through to line parser
      }
    }

    // Case 2: [LAB_RESULT_JSON] / [LAB_ENV_JSON] lines or raw JSON object
    const importedMetrics: LabPinnedMetric[] = [];
    let envPatch: Partial<LabSession['reproMetadata']> = {};

    const lines = raw.split('\n');
    for (const line of lines) {
      const trimmed = line.trim();
      const envIdx = trimmed.indexOf('[LAB_ENV_JSON]');
      if (envIdx !== -1) {
        try {
          const obj = JSON.parse(trimmed.slice(envIdx + '[LAB_ENV_JSON]'.length).trim());
          if (obj && typeof obj === 'object') {
            if (typeof obj.hardware === 'string') envPatch.hardware = obj.hardware.slice(0, 120);
            if (typeof obj.pythonVersion === 'string') envPatch.pythonVersion = obj.pythonVersion.slice(0, 40);
            if (typeof obj.runtime === 'string') envPatch.runtime = obj.runtime.slice(0, 80);
          }
        } catch {
          // ignore
        }
        continue;
      }
      const resIdx = trimmed.indexOf('[LAB_RESULT_JSON]');
      if (resIdx !== -1) {
        try {
          const obj = JSON.parse(trimmed.slice(resIdx + '[LAB_RESULT_JSON]'.length).trim());
          if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
            for (const [k, v] of Object.entries(obj)) {
              if (typeof v === 'string' || typeof v === 'number') {
                importedMetrics.push({
                  id: `colab_${Date.now().toString(36)}_${importedMetrics.length}`,
                  key: k.slice(0, 48),
                  value: typeof v === 'string' ? v.slice(0, 120) : v,
                  source: 'colab',
                  capturedAt: now,
                });
              }
            }
          }
        } catch {
          // ignore
        }
      }
    }

    // Fallback: whole pasted text is a flat JSON metrics object
    if (importedMetrics.length === 0) {
      try {
        const obj = JSON.parse(raw);
        if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
          for (const [k, v] of Object.entries(obj)) {
            if (typeof v === 'string' || typeof v === 'number') {
              importedMetrics.push({
                id: `colab_${Date.now().toString(36)}_${importedMetrics.length}`,
                key: k.slice(0, 48),
                value: typeof v === 'string' ? v.slice(0, 120) : v,
                source: 'colab',
                capturedAt: now,
              });
            }
          }
        }
      } catch {
        // ignore
      }
    }

    if (importedMetrics.length === 0 && Object.keys(envPatch).length === 0) {
      onNotify(
        'Could not parse [LAB_RESULT_JSON] or valid JSON metrics. Copy the [LAB_RESULT_JSON] stdout line from Colab.',
        'error',
      );
      return;
    }

    const runRec: LabRunRecord = {
      id: `run_colab_paste_${Date.now().toString(36)}`,
      executedAt: now,
      target: 'colab',
      runtime: 'colab-paste',
      status: 'completed',
      metricsCount: importedMetrics.length,
    };

    const nextSession: LabSession = {
      ...session,
      pinnedMetrics: mergeMetrics(session.pinnedMetrics, importedMetrics),
      runHistory: [runRec, ...(session.runHistory || [])].slice(0, 15),
      reproMetadata: {
        ...session.reproMetadata,
        ...envPatch,
      },
    };
    onChangeSession(() => nextSession);
    void onSaveSession(nextSession);
    if (importedMetrics.length > 0) {
      const metricMap: Record<string, string | number> = {};
      for (const m of importedMetrics) metricMap[m.key] = m.value;
      void onAutoCaptureTakeaways(nextSession, { parsedMetrics: metricMap, source: 'colab' });
    }
    setPasteColabText('');
    onNotify(`Imported ${importedMetrics.length} metrics from Colab output.`, 'success');
  };

  const handleCopyColabSingleCell = async () => {
    const pkgs = inferPipPackagesFromCells(
      session.cells,
      Array.from(new Set([...(session.reproMetadata.packages || []), ...(session.suggestedLibraries || [])])),
    );
    const pyCells = session.cells.filter((c) => c.language === 'python');
    const parts: string[] = [
      `# SignalDesk Lab (Zero-OAuth Colab Runner): ${session.title}`,
      `# Problem: ${session.businessProblem || session.title}`,
      pkgs.length > 0 ? `!pip install -q ${pkgs.join(' ')}` : '# Standard Python packages only',
      '',
      'import json, platform, subprocess',
      '_hw = "CPU"',
      'try:',
      '    _gpu = subprocess.check_output(["nvidia-smi", "--query-gpu=name", "--format=csv,noheader"], text=True).strip()',
      '    if _gpu: _hw = _gpu.splitlines()[0]',
      'except Exception:',
      '    pass',
      'print("[LAB_ENV_JSON]", json.dumps({"pythonVersion": platform.python_version(), "hardware": _hw, "runtime": "Google Colab"}))',
    ];

    if (session.includeFileUploadHelper) {
      parts.push(
        '',
        '# Synthetic or public files only — never upload confidential data or credentials',
        'try:',
        '    from google.colab import files',
        '    uploaded = files.upload()',
        '    print("Uploaded files:", list(uploaded.keys()))',
        'except ImportError:',
        '    print("Not running in Colab — skipping files.upload()")',
      );
    }

    pyCells.forEach((cell, idx) => {
      parts.push('', `# === Cell ${idx + 1}: ${cell.title} ===`, cell.code.trim());
    });

    try {
      await navigator.clipboard.writeText(parts.join('\n') + '\n');
      setCopiedColabScript(true);
      window.setTimeout(() => setCopiedColabScript(false), 2500);
      onNotify(
        'Copied all-in-one Colab script! Click "Open Blank Colab", paste into cell 1, and press Shift+Enter.',
        'success',
      );
    } catch {
      onNotify('Clipboard copy blocked — use "Download .ipynb" instead.', 'error');
    }
  };

  const handleUploadRunIpynb = async (file: File | null) => {
    if (!file) return;
    try {
      const text = await file.text();
      const summary = parseColabSummaryFromIpynb(text, session.cells);
      if (summary.importedMetrics.length === 0 && Object.keys(summary.envPatch).length === 0) {
        onNotify(
          'No [LAB_RESULT_JSON] or [LAB_ENV_JSON] found in that .ipynb file. Make sure you ran all cells in Colab before downloading.',
          'error',
        );
        return;
      }
      const now = new Date().toISOString();
      const metricMap: Record<string, string | number> = {};
      for (const m of summary.importedMetrics) metricMap[m.key] = m.value;

      const runRec: LabRunRecord = {
        id: `run_colab_file_${Date.now().toString(36)}`,
        executedAt: now,
        target: 'colab',
        cellTitle: file.name,
        runtime: summary.envPatch.hardware ? `Colab (${summary.envPatch.hardware})` : 'Google Colab',
        status: 'completed',
        parsedMetrics: Object.keys(metricMap).length > 0 ? metricMap : undefined,
        metricsCount: summary.importedMetrics.length,
      };

      const nextSession: LabSession = {
        ...session,
        status: session.status === 'researching' ? 'experimenting' : session.status,
        cells: summary.updatedCells.length > 0 ? summary.updatedCells : session.cells,
        pinnedMetrics: mergeMetrics(session.pinnedMetrics, summary.importedMetrics),
        runHistory: [runRec, ...(session.runHistory || [])].slice(0, 15),
        reproMetadata: {
          ...session.reproMetadata,
          ...summary.envPatch,
        },
      };
      onChangeSession(() => nextSession);
      void onSaveSession(nextSession);
      if (summary.importedMetrics.length > 0) {
        void onAutoCaptureTakeaways(nextSession, { parsedMetrics: metricMap, source: 'colab' });
      }
      onNotify(
        `Imported ${summary.importedMetrics.length} metrics & env specs from ${file.name} and saved to Firebase (raw outputs stripped).`,
        'success',
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to read .ipynb file.', 'error');
    } finally {
      if (ipynbFileInputRef.current) ipynbFileInputRef.current.value = '';
    }
  };

  const handleAttachPublicColabLink = async () => {
    const raw = publicColabUrlInput.trim();
    if (!raw) return;
    let colabUrl = '';
    try {
      const u = new URL(raw);
      if (u.hostname === 'colab.research.google.com') {
        colabUrl = raw;
      } else if (u.hostname === 'github.com') {
        // https://github.com/owner/repo/blob/branch/path/file.ipynb -> https://colab.research.google.com/github/owner/repo/blob/branch/path/file.ipynb
        const cleanPath = u.pathname.replace(/^\/+/, '');
        if (cleanPath.includes('/blob/')) {
          colabUrl = `https://colab.research.google.com/github/${cleanPath}`;
        }
      } else if (u.hostname === 'gist.github.com') {
        const cleanPath = u.pathname.replace(/^\/+/, '');
        colabUrl = `https://colab.research.google.com/gist/${cleanPath}`;
      }
    } catch {
      // handled below
    }
    if (!colabUrl) {
      onNotify(
        'Paste a public GitHub .ipynb URL (github.com/user/repo/blob/...), a public GitHub Gist URL, or a Colab share URL.',
        'error',
      );
      return;
    }

    const nextSession: LabSession = {
      ...session,
      colabSync: {
        driveFileId: session.colabSync?.driveFileId || 'public-link',
        driveFileName: session.colabSync?.driveFileName || `${reproBundle.slug}.ipynb`,
        colabUrl,
        lastSyncedAt: new Date().toISOString(),
        lastMetricsSyncedAt: session.colabSync?.lastMetricsSyncedAt,
      },
    };
    onChangeSession(() => nextSession);
    await onSaveSession(nextSession);
    setPublicColabUrlInput('');
    onNotify('Linked 1-click Colab URL to this Lab (zero OAuth required).', 'success');
  };

  const activeColabUrl =
    session.githubSync?.colabGithubUrl || session.colabSync?.colabUrl || '';

  const handleSyncNotebookToGitHubForColab = async (autoCreateDedicatedRepo = false) => {
    if (!safetyReport.passed) {
      onNotify('Critical secrets detected. Remove them before pushing to GitHub.', 'error');
      return;
    }
    setSyncingColabGitHub(true);
    try {
      const repoSlug = `lab-${reproBundle.slug}`.slice(0, 80);
      const hadExisting = ghRepos.some(
        (r) => r.name.toLowerCase() === repoSlug.toLowerCase(),
      );
      const targetRepo = await createDedicatedRepoForLab();
      const createdNewRepo = !hadExisting;
      const branchToUse = targetRepo.defaultBranch || 'main';

      const res = await pushLabBundleToGitHub({
        owner: targetRepo.owner,
        repo: targetRepo.name,
        branch: branchToUse,
        folderPath: reproBundle.folderPath,
        commitMessage: `Sync Colab notebook for ${reproBundle.slug}`,
        files: reproBundle.files,
      });
      const nowIso = new Date().toISOString();
      const nextSession: LabSession = {
        ...session,
        status: session.status === 'researching' ? 'experimenting' : session.status,
        githubSync: {
          owner: res.owner,
          repo: res.repo,
          branch: res.branch,
          folderPath: res.folderPath,
          repoFolderUrl: res.repoFolderUrl,
          colabGithubUrl: res.colabGithubUrl,
          lastCommitSha: res.lastCommitSha,
          lastPushedAt: nowIso,
          safetyScanPassedAt: res.safetyScanPassedAt,
        },
        colabSync: {
          driveFileId: 'github-public',
          driveFileName: `${reproBundle.slug}.ipynb`,
          colabUrl: res.colabGithubUrl,
          lastSyncedAt: nowIso,
          lastMetricsSyncedAt: session.colabSync?.lastMetricsSyncedAt,
        },
      };
      onChangeSession(() => nextSession);
      await onSaveSession(nextSession);
      onNotify(
        createdNewRepo
          ? `Created ${res.owner}/${res.repo} and synced notebook. Click "Open in Google Colab" to run.`
          : `Synced notebook to ${res.owner}/${res.repo}. Click "Open in Google Colab" to run.`,
        'success',
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'GitHub Colab sync failed.', 'error');
    } finally {
      setSyncingColabGitHub(false);
    }
  };

  // =========================================================================
  // Step 3C: In-Browser Cell Runner (Ephemeral RAM Outputs Only)
  // =========================================================================
  const handleRunCellInBrowser = async (cell: LabCell) => {
    if (runningCellId) return;
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setRunningCellId(cell.id);
    setRunnerStatus(`Starting ${cell.language} runtime…`);

    try {
      const ragBridge = (req: {
        action: 'embed' | 'complete';
        texts?: string[];
        prompt?: string;
      }) => callLabMiniRagBridge(req);

      let result;
      if (cell.language === 'python') {
        result = await runPythonLabCell(cell.code, ragBridge, ctrl.signal, (st: string) =>
          setRunnerStatus(st),
        );
      } else if (cell.language === 'sql') {
        result = await runSqlLabCell(cell.code);
      } else {
        result = await runJsLabCell(cell.code, ragBridge, ctrl.signal);
      }

      const runRec: LabRunRecord = {
        id: `run_br_${Date.now().toString(36)}`,
        executedAt: result.executedAt,
        target: 'browser',
        cellId: cell.id,
        cellTitle: cell.title,
        runtime: result.runtime,
        status: result.status,
        durationMs: result.durationMs,
        stdoutSnippet: result.stdout ? result.stdout.slice(0, 800) : undefined,
        stderrSnippet: result.stderr ? result.stderr.slice(0, 600) : undefined,
        parsedMetrics: result.parsedMetrics,
        metricsCount: result.parsedMetrics ? Object.keys(result.parsedMetrics).length : 0,
      };

      const parsedAdditions: LabPinnedMetric[] = result.parsedMetrics
        ? Object.entries(result.parsedMetrics).map(([k, v], i) => ({
            id: `bm_auto_${Date.now().toString(36)}_${i}`,
            key: k.slice(0, 48),
            value: v,
            source: 'browser' as const,
            capturedAt: result.executedAt,
          }))
        : [];

      const nextSession: LabSession = {
        ...session,
        status: session.status === 'researching' ? 'experimenting' : session.status,
        cells: session.cells.map((c) => (c.id === cell.id ? { ...c, lastRun: result } : c)),
        runHistory: [runRec, ...(session.runHistory || [])].slice(0, 15),
        pinnedMetrics:
          parsedAdditions.length > 0
            ? mergeMetrics(session.pinnedMetrics, parsedAdditions)
            : session.pinnedMetrics,
      };
      onChangeSession(() => nextSession);
      void onSaveSession(nextSession);

      if (result.status === 'ok' && (result.parsedMetrics || result.stdout.trim())) {
        void onAutoCaptureTakeaways(nextSession, {
          stdout: result.stdout,
          parsedMetrics: result.parsedMetrics,
          source: 'browser',
        });
      }

      onNotify(
        result.status === 'ok'
          ? `Cell finished in ${result.durationMs}ms${parsedAdditions.length > 0 ? ` · ${parsedAdditions.length} metrics auto-pinned` : ''} & saved to Firebase.`
          : `Cell exited with error (${result.durationMs}ms). Click "Fix with Gemini" below to auto-diagnose.`,
        result.status === 'ok' ? 'success' : 'error',
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Browser cell execution failed.', 'error');
    } finally {
      setRunningCellId(null);
      setRunnerStatus('');
      abortRef.current = null;
    }
  };

  const handleFixCellWithGemini = async (cell: LabCell) => {
    if (fixingCellId) return;
    setFixingCellId(cell.id);
    try {
      const res = await diagnoseLabError({
        problem: session.businessProblem || session.title,
        successMetric: session.successMetric,
        code: cell.code,
        language: cell.language === 'sql' || cell.language === 'javascript' ? cell.language : 'python',
        stdout: cell.lastRun?.stdout,
        stderr: cell.lastRun?.stderr,
      });
      setCellFixDiagnosis((prev) => ({
        ...prev,
        [cell.id]: `${res.rootCause} — ${res.diagnosis}`,
      }));

      const nextPackages = Array.from(
        new Set([...session.reproMetadata.packages, ...(res.suggestedPackages || [])]),
      ).slice(0, 40);

      const nextSession: LabSession = {
        ...session,
        cells: session.cells.map((c) =>
          c.id === cell.id
            ? {
                ...c,
                code: res.fixedCode || c.code,
              }
            : c,
        ),
        reproMetadata: {
          ...session.reproMetadata,
          packages: nextPackages,
        },
      };
      onChangeSession(() => nextSession);
      void onSaveSession(nextSession);
      onNotify(`Gemini patched "${cell.title}" (${res.modelUsed}). Re-run to verify.`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Gemini error fix failed.', 'error');
    } finally {
      setFixingCellId(null);
    }
  };

  const handlePinParsedMetrics = (parsedMetrics: Record<string, string | number>) => {
    const now = new Date().toISOString();
    const additions: LabPinnedMetric[] = Object.entries(parsedMetrics).map(([k, v], i) => ({
      id: `bm_${Date.now().toString(36)}_${i}`,
      key: k.slice(0, 48),
      value: v,
      source: 'browser',
      capturedAt: now,
    }));
    onChangeSession((prev) => ({
      ...prev,
      pinnedMetrics: mergeMetrics(prev.pinnedMetrics, additions),
    }));
    onNotify(`Pinned ${additions.length} measured metrics to Lab.`, 'success');
  };

  const handleAddManualMetric = () => {
    if (!metricKey.trim() || !metricValue.trim()) return;
    const numVal = Number(metricValue);
    const val: string | number =
      metricValue.trim() !== '' && !Number.isNaN(numVal) ? numVal : metricValue.trim();
    const baseNum = Number(metricBaseline);
    const baseVal: string | number | undefined = metricBaseline.trim()
      ? !Number.isNaN(baseNum)
        ? baseNum
        : metricBaseline.trim()
      : undefined;

    const item: LabPinnedMetric = {
      id: `mm_${Date.now().toString(36)}`,
      key: metricKey.trim().slice(0, 48),
      value: val,
      unit: metricUnit.trim().slice(0, 24) || undefined,
      baseline: baseVal,
      source: 'manual',
      capturedAt: new Date().toISOString(),
    };
    onChangeSession((prev) => ({
      ...prev,
      pinnedMetrics: [...prev.pinnedMetrics, item].slice(0, 30),
    }));
    setMetricKey('');
    setMetricValue('');
    setMetricUnit('');
    setMetricBaseline('');
  };

  const handleAddTakeaway = () => {
    const text = takeawayInput.trim();
    if (!text) return;
    onChangeSession((prev) => ({
      ...prev,
      pinnedTakeaways: [
        ...prev.pinnedTakeaways,
        {
          id: `tk_${Date.now().toString(36)}`,
          text: text.slice(0, 400),
          source: 'manual' as const,
          capturedAt: new Date().toISOString(),
        },
      ].slice(0, 20),
    }));
    setTakeawayInput('');
  };

  // =========================================================================
  // Step 4: Public GitHub Push & Download Bundle
  // =========================================================================
  const handlePushBundleToGitHub = async (skipConfirmation = false) => {
    if (!safetyReport.passed) {
      onNotify('Critical secrets detected. Remove them before pushing.', 'error');
      return;
    }
    if (!skipConfirmation && !confirmGitHubPush) {
      onNotify('Confirm the public repository push checkbox first.', 'error');
      return;
    }
    setPushingGitHub(true);
    try {
      // ALWAYS ensure every lab runs in its own dedicated repository (lab-<slug>)
      const targetRepo = await createDedicatedRepoForLab();
      const res = await pushLabBundleToGitHub({
        owner: targetRepo.owner,
        repo: targetRepo.name,
        branch: targetBranch || targetRepo.defaultBranch || 'main',
        folderPath: reproBundle.folderPath,
        commitMessage: commitMessage.trim() || `Add lab bundle ${reproBundle.slug}`,
        files: reproBundle.files,
      });
      const nextSession: LabSession = {
        ...session,
        githubSync: {
          owner: res.owner,
          repo: res.repo,
          branch: res.branch,
          folderPath: res.folderPath,
          repoFolderUrl: res.repoFolderUrl,
          colabGithubUrl: res.colabGithubUrl,
          lastCommitSha: res.lastCommitSha,
          lastPushedAt: new Date().toISOString(),
          lastPushedHash: currentBundleHash,
          lastCommitMessage: commitMessage.trim() || defaultCommitMsg,
          safetyScanPassedAt: res.safetyScanPassedAt,
        },
      };
      onChangeSession(() => nextSession);
      await onSaveSession(nextSession);
      setConfirmGitHubPush(false);
      onNotify(`Pushed ${res.pushedFiles.length} clean files to ${res.owner}/${res.repo}.`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'GitHub push failed.', 'error');
    } finally {
      setPushingGitHub(false);
    }
  };

  const handleDownloadBundleJson = () => {
    const blob = new Blob([JSON.stringify(reproBundle, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${reproBundle.slug}-repro-bundle.json`;
    a.click();
    URL.revokeObjectURL(url);
    onNotify('Downloaded clean 6-file reproducibility bundle JSON.', 'success');
  };

  const handleCreateLabRepo = async () => {
    const candidateName = (newRepoName.trim() || `lab-${reproBundle.slug}`).slice(0, 80);
    setCreatingRepo(true);
    try {
      const created = await createGitHubLabRepo({
        name: candidateName,
        description: (session.businessProblem || session.title).slice(0, 220),
      });
      setGhRepos((prev) => [created, ...prev.filter((r) => r.fullName !== created.fullName)]);
      setSelectedRepoFull(created.fullName);
      setTargetBranch(created.defaultBranch || 'main');
      saveDefaultLabGitHubRepo({
        fullName: created.fullName,
        branch: created.defaultBranch || 'main',
      });
      setShowCreateRepo(false);
      setNewRepoName('');
      onNotify(
        `Created public GitHub repository ${created.fullName}! You can now run GitHub Actions CPU or push this lab bundle.`,
        'success',
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to create GitHub repository.', 'error');
    } finally {
      setCreatingRepo(false);
    }
  };

  // Shared Public GitHub Connection Box (used in Step 3 Actions & Step 4 Export)
  const renderGitHubConnectControls = () => (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="font-mono text-[11.5px] text-[var(--muted)]">
          {ghLoadingStatus
            ? 'Checking GitHub connection…'
            : ghStatus?.connected
              ? `Connected as @${ghStatus.login} (${ghStatus.authMode === 'pat' ? 'Free GITHUB_TOKEN PAT' : 'GitHub OAuth'}) · public_repo + workflow`
              : ghStatus?.configured === false
                ? 'Add a free GITHUB_TOKEN Personal Access Token in app secrets (no GitHub OAuth App needed) — see Connections & Settings.'
                : 'Not connected · Least-privilege public_repo + workflow scope only'}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {ghStatus?.connected ? (
            <>
              <button
                type="button"
                onClick={() => {
                  setShowCreateRepo((v) => !v);
                  if (!newRepoName) setNewRepoName(`lab-${reproBundle.slug}`);
                }}
                className="cursor-pointer min-h-[38px] px-3 py-1 border border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)] hover:opacity-90 rounded-[4px] font-mono text-[11.5px] font-medium inline-flex items-center gap-1"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Create New Repo for This Lab</span>
              </button>
              <button
                type="button"
                onClick={() => void refreshGitHubStatus()}
                className="cursor-pointer min-h-[38px] px-2.5 py-1 border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)] rounded-[4px] font-mono text-[11.5px] text-[var(--fg)] inline-flex items-center gap-1"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Refresh</span>
              </button>
              {ghStatus.authMode !== 'pat' && (
                <button
                  type="button"
                  onClick={() => void handleDisconnectGitHub()}
                  className="cursor-pointer min-h-[38px] px-2.5 py-1 border border-[var(--border)] bg-[var(--bg)] hover:border-red-500/60 rounded-[4px] font-mono text-[11.5px] text-[var(--muted)] hover:text-red-600 dark:hover:text-red-400"
                >
                  Disconnect
                </button>
              )}
            </>
          ) : (
            <button
              type="button"
              onClick={() => void handleConnectGitHub()}
              disabled={ghStatus?.configured === false}
              className="cursor-pointer min-h-[42px] px-3.5 py-2 bg-[var(--fg)] text-[var(--bg)] hover:opacity-90 disabled:opacity-40 rounded-[5px] font-sans text-[12.5px] font-medium inline-flex items-center gap-1.5"
            >
              <GitBranch className="w-3.5 h-3.5" />
              <span>Connect GitHub (Public Lab Repo)</span>
            </button>
          )}
        </div>
      </div>

      {ghStatus?.connected && showCreateRepo && (
        <div className="border border-[var(--accent)]/40 bg-[var(--bg)] rounded-[5px] p-3 space-y-2">
          <div className="font-mono text-[11px] text-[var(--fg)] font-medium">
            Create a dedicated PUBLIC repository for this experiment (gets unlimited free GitHub Actions CPU + 1-click Colab URL):
          </div>
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              type="text"
              value={newRepoName}
              onChange={(e) => setNewRepoName(e.target.value)}
              placeholder={`lab-${reproBundle.slug}`}
              className="flex-1 min-w-0 min-h-[40px] px-3 py-1.5 bg-[var(--surface)] border border-[var(--border)] rounded-[5px] font-mono text-[12px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
            />
            <button
              type="button"
              onClick={() => void handleCreateLabRepo()}
              disabled={creatingRepo}
              className="cursor-pointer min-h-[40px] px-3.5 py-1.5 bg-[var(--fg)] text-[var(--bg)] hover:opacity-90 disabled:opacity-45 rounded-[5px] font-sans text-[12.5px] font-medium inline-flex items-center justify-center gap-1.5 shrink-0"
            >
              {creatingRepo ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FolderGit2 className="w-3.5 h-3.5" />}
              <span>{creatingRepo ? 'Creating…' : 'Create Public Repo'}</span>
            </button>
            <button
              type="button"
              onClick={() => setShowCreateRepo(false)}
              className="cursor-pointer min-h-[40px] px-3 py-1.5 border border-[var(--border)] bg-[var(--surface)] rounded-[5px] font-mono text-[11.5px] text-[var(--muted)] shrink-0"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {ghStatus?.connected && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          <div className="sm:col-span-2 space-y-1">
            <label className="block font-mono text-[11px] text-[var(--muted)]">
              Target PUBLIC Lab Repository (pick existing or create new above)
            </label>
            <select
              value={selectedRepoFull}
              onChange={(e) => {
                setSelectedRepoFull(e.target.value);
                const found = ghRepos.find((r) => r.fullName === e.target.value);
                const br = found?.defaultBranch || 'main';
                if (found) {
                  setTargetBranch(br);
                }
              }}
              className="w-full min-h-[42px] px-2.5 py-2 bg-[var(--bg)] border border-[var(--border)] rounded-[5px] font-mono text-[12px] text-[var(--fg)]"
            >
              <option value="">
                {`★ Dedicated Repo: ${cleanLabRepoName} (Auto-created on first run)`}
              </option>
              {ghRepos.map((r) => (
                <option key={r.id} value={r.fullName}>
                  {r.name.toLowerCase() === cleanLabRepoName.toLowerCase()
                    ? `✓ ${r.fullName} (Dedicated for this lab)`
                    : `${r.fullName} (public)`}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <label className="block font-mono text-[11px] text-[var(--muted)]">Branch</label>
            <input
              type="text"
              value={targetBranch}
              onChange={(e) => setTargetBranch(e.target.value)}
              className="w-full min-h-[42px] px-2.5 py-2 bg-[var(--bg)] border border-[var(--border)] rounded-[5px] font-mono text-[12px] text-[var(--fg)]"
            />
          </div>
        </div>
      )}
    </div>
  );

  const previewFileContent = useMemo(
    () => reproBundle.files.find((f) => f.path === selectedBundleFile)?.content || '',
    [reproBundle.files, selectedBundleFile],
  );

  return (
    <div className="space-y-4 min-w-0">
      {/* Compact Lab Title & Save Row */}
      <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
        <input
          type="text"
          value={session.title}
          onChange={(e) => onChangeSession((prev) => ({ ...prev, title: e.target.value }))}
          aria-label="Lab title"
          placeholder="Lab title…"
          className="flex-1 min-w-0 min-h-[44px] px-3 py-2 bg-[var(--surface)] border border-[var(--border)] rounded-[6px] font-serif text-[18px] font-medium text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
        />
        <div className="flex items-center justify-between sm:justify-end gap-2 shrink-0">
          <span className="font-mono text-[11.5px] text-[var(--muted)]">
            {TIER_LABELS[effectiveTier]}
          </span>
          <button
            type="button"
            onClick={() => void onSaveSession()}
            disabled={savingSession}
            className="cursor-pointer min-h-[44px] px-3.5 py-2 border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--accent)] rounded-[6px] font-sans text-[13px] font-medium text-[var(--fg)] inline-flex items-center gap-1.5"
          >
            {savingSession ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Save className="w-4 h-4" />
            )}
            <span>Save</span>
          </button>
        </div>
      </div>

      {/* Single Clean 4-Step Rail (Fits 390px Portrait with Zero Clipping) */}
      <nav
        aria-label="Lab workflow steps"
        className="grid grid-cols-4 gap-1.5 bg-[var(--surface)] border border-[var(--border)] p-1 rounded-[6px]"
      >
        {STEP_ITEMS.map((step) => {
          const isActive = activeStep === step.id;
          return (
            <button
              key={step.id}
              type="button"
              onClick={() => onChangeStep(step.id)}
              className={`cursor-pointer min-h-[44px] px-1.5 py-2 rounded-[5px] font-sans text-[12.5px] sm:text-[13px] font-medium flex items-center justify-center gap-1 transition-colors ${
                isActive
                  ? 'bg-[var(--fg)] text-[var(--bg)]'
                  : 'text-[var(--muted)] hover:text-[var(--fg)] hover:bg-[var(--bg)]'
              }`}
            >
              <span className="font-mono text-[11px] opacity-80">{step.num}.</span>
              <span>{step.label}</span>
            </button>
          );
        })}
      </nav>

      {/* ================================================================= */}
      {/* STEP 1: BRIEF (Problem, Metric, Plan, Execution Tier Override, Sources) */}
      {/* ================================================================= */}
      {activeStep === 'brief' && (
        <div className="space-y-4 min-w-0">
          {/* Engineering Benchmark & Architecture */}
          {Boolean(
            session.problemRef?.resumeBullet ||
              session.problemRef?.baselineVsSolution ||
              session.problemRef?.interviewDefense?.benchmarkMetric,
          ) && (
            <section className="border border-[var(--border)] bg-[var(--surface)] rounded-[6px] p-4 space-y-4 shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] pb-3">
                <div className="flex items-center gap-2">
                  <div className="w-6 h-6 rounded-[4px] bg-[var(--accent)]/10 text-[var(--accent-text)] flex items-center justify-center">
                    <Target className="w-4 h-4" />
                  </div>
                  <div>
                    <h4 className="font-sans text-[13.5px] font-semibold text-[var(--fg)]">
                      Engineering Benchmark &amp; Architecture Target
                    </h4>
                    <p className="font-sans text-[11px] text-[var(--muted)]">
                      Objective failure analysis, verified benchmark targets, and architectural trade-offs
                    </p>
                  </div>
                </div>
                {session.problemRef?.targetCompanies && session.problemRef.targetCompanies.length > 0 && (
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="font-mono text-[11px] text-[var(--muted)]">Target Roles / Systems:</span>
                    {session.problemRef.targetCompanies.map((tc) => (
                      <span
                        key={tc}
                        className="px-2 py-0.5 rounded-[4px] bg-[var(--bg)] border border-[var(--border)] font-mono text-[10.5px] text-[var(--fg)]"
                      >
                        {tc}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {session.problemRef?.interviewDefense && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div className="space-y-1 bg-[var(--bg)] border border-[var(--border)] rounded-[5px] p-3">
                    <span className="font-mono text-[10.5px] text-[var(--muted)] uppercase tracking-wider block font-medium">
                      Production Failure Mode &amp; Trade-Off
                    </span>
                    <p className="font-sans text-[12.5px] text-[var(--fg)] leading-relaxed">
                      {session.problemRef.interviewDefense.tradeoff || session.problemRef.interviewDefense.hook}
                    </p>
                  </div>
                  <div className="space-y-1 bg-[var(--bg)] border border-[var(--accent)]/20 rounded-[5px] p-3">
                    <span className="font-mono text-[10.5px] text-[var(--accent-text)] uppercase tracking-wider block font-semibold">
                      Target Objective Metric
                    </span>
                    <p className="font-mono text-[12.5px] text-[var(--accent-text)] font-semibold leading-relaxed">
                      {session.problemRef.interviewDefense.benchmarkMetric}
                    </p>
                  </div>
                </div>
              )}

              {session.problemRef?.baselineVsSolution && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[12px]">
                  <div className="p-3 bg-[var(--bg)] border border-[var(--border)] rounded-[5px] space-y-1">
                    <span className="font-mono text-[10.5px] text-[var(--muted)] uppercase tracking-wider font-medium">
                      Naive Production Baseline
                    </span>
                    <p className="font-sans text-[12px] text-[var(--muted)] leading-relaxed">
                      {session.problemRef.baselineVsSolution.baseline}
                    </p>
                  </div>
                  <div className="p-3 bg-[var(--bg)] border border-[var(--accent)]/30 rounded-[5px] space-y-1">
                    <span className="font-mono text-[10.5px] text-[var(--accent-text)] uppercase tracking-wider font-semibold">
                      Senior Candidate Architecture
                    </span>
                    <p className="font-sans text-[12px] text-[var(--fg)] leading-relaxed">
                      {session.problemRef.baselineVsSolution.candidate}
                    </p>
                  </div>
                </div>
              )}

              {session.problemRef?.resumeBullet && (
                <div className="space-y-2 bg-[var(--bg)] border border-[var(--border)] rounded-[6px] p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <Target className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                      <span className="font-mono text-[11px] text-[var(--muted)] uppercase tracking-wider font-semibold">
                        Engineering Portfolio Summary
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleCopyResumeBullet(session.problemRef!.resumeBullet!)}
                      className="cursor-pointer inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[4px] bg-[var(--surface)] border border-[var(--border)] hover:border-[var(--accent)] font-mono text-[11px] text-[var(--fg)] transition-colors"
                      title="Copy portfolio bullet to clipboard"
                    >
                      {copiedResumeBullet ? (
                        <>
                          <Check className="w-3 h-3 text-[var(--accent)]" />
                          <span className="text-[var(--accent-text)] font-semibold">Copied!</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3 h-3 text-[var(--muted)]" />
                          <span>Copy Bullet</span>
                        </>
                      )}
                    </button>
                  </div>
                  <p className="font-sans text-[13px] text-[var(--fg)] font-medium leading-relaxed">
                    {session.problemRef.resumeBullet}
                  </p>
                </div>
              )}
            </section>
          )}

          <section className="border border-[var(--border)] bg-[var(--surface)] rounded-[6px] p-4 space-y-4">
            <div className="space-y-1.5">
              <label className="block font-mono text-[11.5px] text-[var(--muted)]">
                Problem Statement (keep generalized &amp; reusable — no private company data)
              </label>
              <textarea
                value={session.businessProblem}
                onChange={(e) =>
                  onChangeSession((prev) => ({ ...prev, businessProblem: e.target.value }))
                }
                rows={4}
                placeholder="What recurring engineering problem are we solving, why do default tools fail, and what constraints apply?"
                className="w-full px-3 py-2.5 bg-[var(--bg)] border border-[var(--border)] rounded-[5px] font-sans text-[13.5px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
              />
            </div>

            <div className="space-y-1.5">
              <label className="block font-mono text-[11.5px] text-[var(--muted)]">
                Target Success Metric (how will we measure improvement objectively?)
              </label>
              <input
                type="text"
                value={session.successMetric}
                onChange={(e) =>
                  onChangeSession((prev) => ({ ...prev, successMetric: e.target.value }))
                }
                placeholder="e.g. >= 98% PII recall with < 1% false positives at < 50ms/log line"
                className="w-full min-h-[44px] px-3 py-2 bg-[var(--bg)] border border-[var(--border)] rounded-[5px] font-sans text-[13.5px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
              />
            </div>

            <div className="space-y-1.5">
              <label className="block font-mono text-[11.5px] text-[var(--muted)]">
                Current Experiment Plan (attached automatically to Step 2 Chat context)
              </label>
              <textarea
                value={session.currentPlan || ''}
                onChange={(e) =>
                  onChangeSession((prev) => ({ ...prev, currentPlan: e.target.value }))
                }
                rows={3}
                placeholder="1. Build synthetic dataset  2. Run baseline approach  3. Benchmark candidate approach & log [LAB_RESULT_JSON]"
                className="w-full px-3 py-2.5 bg-[var(--bg)] border border-[var(--border)] rounded-[5px] font-sans text-[13.5px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
              />
            </div>
          </section>

          {/* Execution Lane Classification & Manual Override */}
          <section className="border border-[var(--border)] bg-[var(--surface)] rounded-[6px] p-4 space-y-3">
            <div className="space-y-1">
              <h4 className="font-sans text-[14px] font-semibold text-[var(--fg)]">
                Execution Tier &amp; Libraries
              </h4>
              <p className="font-sans text-[12.5px] text-[var(--muted)]">
                Auto-classified as{' '}
                <strong className="text-[var(--fg)]">
                  {TIER_LABELS[session.executionTier || 'github_actions_cpu']}
                </strong>
                {session.executionReason ? ` — ${session.executionReason}` : '.'} Override below anytime.
              </p>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {(
                [
                  { id: 'auto', label: 'Auto' },
                  { id: 'github_actions_cpu', label: 'Actions CPU' },
                  { id: 'colab_heavy', label: 'Colab Heavy' },
                  { id: 'browser_quick', label: 'Browser Quick' },
                ] as Array<{ id: LabExecutionTierOverride; label: string }>
              ).map((opt) => {
                const active = (session.executionTierOverride || 'auto') === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() =>
                      onChangeSession((prev) => ({
                        ...prev,
                        executionTierOverride: opt.id,
                      }))
                    }
                    className={`cursor-pointer min-h-[42px] px-2.5 py-2 rounded-[5px] border font-mono text-[12px] transition-colors ${
                      active
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)] font-medium'
                        : 'border-[var(--border)] bg-[var(--bg)] text-[var(--muted)] hover:text-[var(--fg)]'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            <div className="space-y-1">
              <label className="block font-mono text-[11px] text-[var(--muted)]">
                Suggested Python Libraries (comma-separated)
              </label>
              <input
                type="text"
                value={libsInput}
                onChange={(e) => {
                  setLibsInput(e.target.value);
                  const parsed = e.target.value
                    .split(',')
                    .map((s) => s.trim())
                    .filter(Boolean)
                    .slice(0, 12);
                  onChangeSession((prev) => ({ ...prev, suggestedLibraries: parsed }));
                }}
                placeholder="e.g. presidio-analyzer, pdfplumber, duckdb, pytest"
                className="w-full min-h-[42px] px-3 py-2 bg-[var(--bg)] border border-[var(--border)] rounded-[5px] font-mono text-[12px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
              />
            </div>
          </section>

          {/* Verified Discussion & Reference Sources */}
          <section className="border border-[var(--border)] bg-[var(--surface)] rounded-[6px] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="font-sans text-[14px] font-semibold text-[var(--fg)]">
                Verified Sources ({visibleProblemSources.length + visibleRefUrls.length})
              </h4>
              <button
                type="button"
                onClick={() => void onSynthesizeDossier()}
                disabled={synthesizing}
                className="cursor-pointer min-h-[40px] px-3 py-1.5 border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)] rounded-[5px] font-mono text-[11.5px] text-[var(--fg)] inline-flex items-center gap-1.5"
              >
                {synthesizing ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Sparkles className="w-3.5 h-3.5 text-[var(--accent)]" />
                )}
                <span>Build Research Brief</span>
              </button>
            </div>

            {visibleProblemSources.length > 0 && (
              <ul className="space-y-2">
                {visibleProblemSources.map((src) => (
                  <li
                    key={src.url}
                    className="border border-[var(--border)] bg-[var(--bg)] rounded-[5px] p-2.5 flex items-start justify-between gap-2"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <a
                        href={src.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-sans text-[13px] text-[var(--accent-text)] hover:underline inline-flex items-start gap-1 break-words"
                      >
                        <ExternalLink className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                        <span>{src.title}</span>
                      </a>
                      <div className="font-mono text-[11px] text-[var(--muted)]">
                        {src.site || src.platform} · HTTP {src.verifiedHttpStatus}
                      </div>
                      {src.apiExcerpt && (
                        <p className="font-sans text-[12px] text-[var(--muted)] break-words">
                          {src.apiExcerpt}
                        </p>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => onRemoveSourceUrl(src.url)}
                      className="cursor-pointer shrink-0 p-1.5 text-[var(--muted)] hover:text-red-600 dark:hover:text-red-400"
                      title="Remove source"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </li>
                ))}
              </ul>
            )}

            {visibleRefUrls.length > 0 && (
              <ul className="space-y-1.5">
                {visibleRefUrls.map((url) => (
                  <li
                    key={url}
                    className="border border-[var(--border)] bg-[var(--bg)] rounded-[5px] px-3 py-2 flex items-center justify-between gap-2"
                  >
                    <a
                      href={url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-mono text-[12px] text-[var(--accent-text)] hover:underline truncate"
                    >
                      {url}
                    </a>
                    <button
                      type="button"
                      onClick={() => onRemoveSourceUrl(url)}
                      className="cursor-pointer shrink-0 p-1 text-[var(--muted)] hover:text-red-600 dark:hover:text-red-400"
                      title="Remove URL"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </li>
                ))}
              </ul>
            )}

            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="url"
                value={newRefUrl}
                onChange={(e) => setNewRefUrl(e.target.value)}
                placeholder="Add & verify public https:// documentation or discussion URL…"
                className="flex-1 min-h-[42px] px-3 py-2 bg-[var(--bg)] border border-[var(--border)] rounded-[5px] font-mono text-[12px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
              />
              <button
                type="button"
                onClick={() => void handleAddVerifiedRefUrl()}
                disabled={verifyingRefUrl || !newRefUrl.trim()}
                className="cursor-pointer min-h-[42px] px-3.5 py-2 border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)] disabled:opacity-45 rounded-[5px] font-sans text-[12.5px] font-medium text-[var(--fg)] inline-flex items-center justify-center gap-1.5 shrink-0"
              >
                {verifyingRefUrl ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
                <span>Verify &amp; Add</span>
              </button>
            </div>

            {session.dossier && (
              <div className="border-t border-[var(--border)] pt-3 space-y-2">
                <button
                  type="button"
                  onClick={() => setShowDossier((v) => !v)}
                  className="cursor-pointer font-mono text-[12px] text-[var(--accent-text)] hover:underline"
                >
                  {showDossier ? 'Hide Research Brief' : 'Show Research Brief Summary'}
                </button>
                {showDossier && (
                  <div className="bg-[var(--bg)] border border-[var(--border)] rounded-[5px] p-3 space-y-2 text-[12.5px]">
                    <p className="font-sans text-[var(--fg)]">{session.dossier.executiveSummary}</p>
                    {session.dossier.openQuestions.length > 0 && (
                      <ul className="list-disc pl-5 text-[var(--muted)] space-y-0.5">
                        {session.dossier.openQuestions.map((q) => (
                          <li key={q}>{q}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </div>
            )}
          </section>

          <div className="flex justify-end pt-2">
            <button
              type="button"
              onClick={() => onChangeStep('chat')}
              className="cursor-pointer min-h-[44px] px-5 py-2.5 bg-[var(--fg)] text-[var(--bg)] hover:opacity-90 rounded-[6px] font-sans text-[13.5px] font-medium inline-flex items-center gap-2 shadow-xs"
            >
              <span>Next: 2. Chat &amp; Scoping</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* STEP 2: CHAT & SCOPING (Full-Width High-Reasoning Scoping) */}
      {/* ================================================================= */}
      {activeStep === 'chat' && (
        <div className="space-y-4 min-w-0">
          {/* Technical Target Strip */}
          {Boolean(
            session.problemRef?.resumeBullet ||
              session.problemRef?.interviewDefense?.benchmarkMetric ||
              session.successMetric,
          ) && (
            <div className="border border-[var(--border)] bg-[var(--surface)] rounded-[6px] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5 shadow-xs">
              <div className="flex items-center gap-2.5 flex-wrap min-w-0">
                <div className="flex items-center gap-1.5 font-mono text-[11px] text-[var(--accent-text)] font-semibold uppercase tracking-wider shrink-0">
                  <Target className="w-3.5 h-3.5 text-[var(--accent)]" />
                  <span>Target Metric:</span>
                </div>
                <span className="font-mono text-[11.5px] text-[var(--fg)] font-semibold truncate max-w-md">
                  {session.problemRef?.interviewDefense?.benchmarkMetric || session.successMetric || 'Not specified'}
                </span>
                {session.problemRef?.targetCompanies && session.problemRef.targetCompanies.length > 0 && (
                  <div className="flex items-center gap-1 flex-wrap">
                    {session.problemRef.targetCompanies.map((tc) => (
                      <span
                        key={tc}
                        className="px-2 py-0.5 rounded-[4px] bg-[var(--bg)] border border-[var(--border)] font-mono text-[10.5px] text-[var(--muted)]"
                      >
                        {tc}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {session.problemRef?.resumeBullet && (
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleCopyResumeBullet(session.problemRef!.resumeBullet!)}
                    className="cursor-pointer inline-flex items-center gap-1.5 px-3 py-1 rounded-[4px] bg-[var(--bg)] border border-[var(--border)] hover:border-[var(--accent)] font-mono text-[11px] text-[var(--fg)] transition-colors shadow-xs"
                    title="Copy verifiable portfolio bullet"
                  >
                    {copiedResumeBullet ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-[var(--accent)]" />
                        <span className="text-[var(--accent-text)] font-semibold">Bullet Copied!</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5 text-[var(--muted)]" />
                        <span>Copy Bullet</span>
                      </>
                    )}
                  </button>
                </div>
              )}
            </div>
          )}

          <LabChatbotPanel
            session={session}
            mode={chatMode}
            onModeChange={onChatModeChange}
            modelPreference={modelPreference}
            onModelPreferenceChange={onModelPreferenceChange}
            webSearchMode={webSearchMode}
            onWebSearchModeChange={onWebSearchModeChange}
            sending={chatSending}
            chatError={chatError}
            onRetryLastMessage={onRetryLastChat}
            searchNotice={chatSearchNotice}
            draftPromptSeed={chatPromptSeed}
            onConsumePromptSeed={onConsumePromptSeed}
            onSendMessage={onSendChat}
            onAddSuggestedCell={(cell) => {
              onAddSuggestedCell(cell);
              onChangeStep('run');
            }}
            onApplyDraftPatch={(messageId, patch) => {
              onApplyDraftPatch(messageId, patch);
              onChangeStep('export');
            }}
            onRemoveSourceUrl={onRemoveSourceUrl}
            onRemoveCitation={onRemoveCitation}
            onClearHistory={onClearChatHistory}
            onGenerateWorkingNotebook={async () => {
              if (onGenerateWorkingNotebook) {
                await onGenerateWorkingNotebook();
                onChangeStep('run');
              }
            }}
            generatingNotebook={generatingNotebook}
          />

          <div className="flex justify-between items-center pt-2">
            <button
              type="button"
              onClick={() => onChangeStep('brief')}
              className="cursor-pointer min-h-[40px] px-4 py-2 border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--bg)] text-[var(--fg)] rounded-[6px] font-sans text-[13px] font-medium"
            >
              ← Back to 1. Brief &amp; Context
            </button>
            <button
              type="button"
              onClick={() => onChangeStep('run')}
              className="cursor-pointer min-h-[44px] px-5 py-2.5 bg-[var(--fg)] text-[var(--bg)] hover:opacity-90 rounded-[6px] font-sans text-[13.5px] font-medium inline-flex items-center gap-2 shadow-xs"
            >
              <span>Next: 3. Code &amp; Run ({session.cells.length} cells)</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* STEP 3: CODE & RUN (Full-Width Execution Lanes + Live Cells + Run History) */}
      {/* ================================================================= */}
      {activeStep === 'run' && (
        <div className="space-y-4 min-w-0">
          {/* Technical Target Strip */}
          {Boolean(
            session.problemRef?.resumeBullet ||
              session.problemRef?.interviewDefense?.benchmarkMetric ||
              session.successMetric,
          ) && (
            <div className="border border-[var(--border)] bg-[var(--surface)] rounded-[6px] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5 shadow-xs">
              <div className="flex items-center gap-2.5 flex-wrap min-w-0">
                <div className="flex items-center gap-1.5 font-mono text-[11px] text-[var(--accent-text)] font-semibold uppercase tracking-wider shrink-0">
                  <Target className="w-3.5 h-3.5 text-[var(--accent)]" />
                  <span>Target Metric:</span>
                </div>
                <span className="font-mono text-[11.5px] text-[var(--fg)] font-semibold truncate max-w-md">
                  {session.problemRef?.interviewDefense?.benchmarkMetric || session.successMetric || 'Not specified'}
                </span>
                {session.problemRef?.targetCompanies && session.problemRef.targetCompanies.length > 0 && (
                  <div className="flex items-center gap-1 flex-wrap">
                    {session.problemRef.targetCompanies.map((tc) => (
                      <span
                        key={tc}
                        className="px-2 py-0.5 rounded-[4px] bg-[var(--bg)] border border-[var(--border)] font-mono text-[10.5px] text-[var(--muted)]"
                      >
                        {tc}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {session.problemRef?.resumeBullet && (
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleCopyResumeBullet(session.problemRef!.resumeBullet!)}
                    className="cursor-pointer inline-flex items-center gap-1.5 px-3 py-1 rounded-[4px] bg-[var(--bg)] border border-[var(--border)] hover:border-[var(--accent)] font-mono text-[11px] text-[var(--fg)] transition-colors shadow-xs"
                    title="Copy verifiable portfolio bullet"
                  >
                    {copiedResumeBullet ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-[var(--accent)]" />
                        <span className="text-[var(--accent-text)] font-semibold">Bullet Copied!</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5 text-[var(--muted)]" />
                        <span>Copy Bullet</span>
                      </>
                    )}
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Execution Lane Panel */}
              <section className="border border-[var(--border)] bg-[var(--surface)] rounded-[6px] p-4 space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {(
                    [
                      {
                        id: 'github_actions_cpu',
                        label: 'GitHub Actions CPU',
                        sub: 'Automated Python & pip',
                        icon: Cpu,
                      },
                      {
                        id: 'colab_heavy',
                        label: 'Google Colab',
                        sub: 'GPU / interactive files',
                        icon: FlaskConical,
                      },
                      {
                        id: 'browser_quick',
                        label: 'Browser Quick',
                        sub: 'Pyodide / DuckDB / JS',
                        icon: Laptop,
                      },
                    ] as Array<{
                      id: LabExecutionTier;
                      label: string;
                      sub: string;
                      icon: typeof Cpu;
                    }>
                  ).map((lane) => {
                    const Icon = lane.icon;
                    const active = activeRunLane === lane.id;
                    const isRecommended = effectiveTier === lane.id;
                    return (
                      <button
                        key={lane.id}
                        type="button"
                        onClick={() => setActiveRunLane(lane.id)}
                        className={`cursor-pointer min-h-[54px] p-2.5 rounded-[5px] border text-left transition-colors ${
                          active
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                            : 'border-[var(--border)] bg-[var(--bg)] hover:border-[var(--border-strong)]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="inline-flex items-center gap-1.5 font-sans text-[13px] font-semibold text-[var(--fg)]">
                            <Icon className="w-4 h-4 text-[var(--accent)] shrink-0" />
                            <span>{lane.label}</span>
                          </span>
                          {isRecommended && (
                            <span className="font-mono text-[10px] text-[var(--accent-text)]">
                              active
                            </span>
                          )}
                        </div>
                        <div className="font-mono text-[11px] text-[var(--muted)] mt-0.5">
                          {lane.sub}
                        </div>
                      </button>
                    );
                  })}
                </div>

                {/* Lane A: GitHub Actions CPU Runner */}
                {activeRunLane === 'github_actions_cpu' && (
                  <div className="border-t border-[var(--border)] pt-3.5 space-y-3.5">
                    <p className="font-sans text-[13px] text-[var(--muted)]">
                      Pushes your sanitized Python script (`run_experiment.py`), `requirements.txt`, and a locked `workflow_dispatch` runner (`timeout-minutes: 10`, zero secrets) to your dedicated PUBLIC lab repo, runs it on GitHub CPU, and pulls `metrics.json` back automatically.
                    </p>

                    {renderGitHubConnectControls()}

                    {ghStatus?.connected && (
                      <div className="border border-[var(--border)] bg-[var(--surface)] rounded-[8px] p-4 space-y-4">
                        {/* Status & Target Repository Bar */}
                        <div className="flex flex-wrap items-center justify-between gap-3 text-[12px] font-mono border-b border-[var(--border)]/70 pb-3">
                          <div className="flex items-center gap-2">
                            <span
                              className={`inline-block w-2.5 h-2.5 rounded-full ${
                                session.actionsRun?.status === 'in_progress' || session.actionsRun?.status === 'queued'
                                  ? 'bg-blue-500 animate-ping'
                                  : session.actionsRun?.status === 'failed' || session.actionsRun?.conclusion === 'failure'
                                    ? 'bg-red-500'
                                    : isGitHubSynced
                                      ? 'bg-emerald-500'
                                      : 'bg-amber-500 animate-pulse'
                              }`}
                            />
                            <span className="font-semibold text-[var(--fg)]">
                              {session.actionsRun?.status === 'in_progress' || session.actionsRun?.status === 'queued'
                                ? `Running on GitHub Actions CPU (${runElapsedSec}s)`
                                : session.actionsRun?.status === 'failed' || session.actionsRun?.conclusion === 'failure'
                                  ? `Run Failed in step "${session.actionsRun?.failedStepName || 'run_experiment'}"`
                                  : isGitHubSynced
                                    ? 'In Sync with GitHub'
                                    : 'Changes Pending (Push required)'}
                            </span>
                          </div>

                          <div className="flex items-center gap-2 text-[11.5px] text-[var(--muted)]">
                            {selectedRepoObj ? (
                              <span>
                                Target: <strong className="text-[var(--fg)]">{selectedRepoObj.owner}/{selectedRepoObj.name}</strong> ({targetBranch || 'main'})
                              </span>
                            ) : (
                              <span>Default Repo: <strong className="text-[var(--fg)]">{cleanLabRepoName}</strong></span>
                            )}
                            {session.githubSync?.lastCommitSha && (
                              <span className="px-1.5 py-0.5 rounded bg-[var(--bg)] border border-[var(--border)] text-[var(--muted)] font-mono text-[11px]">
                                {session.githubSync.lastCommitSha.slice(0, 7)}
                              </span>
                            )}
                          </div>
                        </div>

                        {/* Action Controls */}
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="flex flex-wrap items-center gap-2.5">
                            {/* Primary Action Button */}
                            {session.actionsRun?.status === 'in_progress' || session.actionsRun?.status === 'queued' ? (
                              <button
                                type="button"
                                disabled
                                className="min-h-[42px] px-4 py-2 bg-blue-600/15 text-blue-400 border border-blue-500/30 rounded-[6px] font-sans text-[13px] font-medium inline-flex items-center gap-2"
                              >
                                <Loader2 className="w-4 h-4 animate-spin text-blue-400" />
                                <span>Running on Actions CPU ({runElapsedSec}s)…</span>
                              </button>
                            ) : !isGitHubSynced ? (
                              <button
                                type="button"
                                onClick={async () => {
                                  await handlePushBundleToGitHub(true);
                                  await handleRunGitHubActions(!selectedRepoObj);
                                }}
                                disabled={pushingGitHub || dispatchingActions || !safetyReport.passed || !selectedRepoObj}
                                className="cursor-pointer min-h-[42px] px-4 py-2 bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90 disabled:opacity-45 rounded-[6px] font-sans text-[13px] font-semibold inline-flex items-center gap-2 shadow-sm"
                              >
                                {pushingGitHub || dispatchingActions ? (
                                  <Loader2 className="w-4 h-4 animate-spin" />
                                ) : (
                                  <Play className="w-4 h-4" />
                                )}
                                <span>Push &amp; Run on GitHub Actions</span>
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => void handleRunGitHubActions(!selectedRepoObj)}
                                disabled={dispatchingActions || !safetyReport.passed}
                                className="cursor-pointer min-h-[42px] px-4 py-2 bg-[var(--fg)] text-[var(--bg)] hover:opacity-90 disabled:opacity-45 rounded-[6px] font-sans text-[13px] font-semibold inline-flex items-center gap-2 shadow-sm"
                              >
                                {dispatchingActions ? (
                                  <Loader2 className="w-4 h-4 animate-spin" />
                                ) : (
                                  <Play className="w-4 h-4 text-emerald-400" />
                                )}
                                <span>Run Experiment on GitHub Actions CPU</span>
                              </button>
                            )}

                            {/* Subtle Push Code Only (if changes pending) */}
                            {!isGitHubSynced && (
                              <button
                                type="button"
                                onClick={() => void handlePushBundleToGitHub(true)}
                                disabled={pushingGitHub || !safetyReport.passed || !selectedRepoObj}
                                className="cursor-pointer min-h-[42px] px-3.5 py-2 border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)] disabled:opacity-45 rounded-[6px] font-sans text-[12.5px] font-medium text-[var(--fg)] inline-flex items-center gap-1.5"
                              >
                                {pushingGitHub ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
                                <span>Push Code Only</span>
                              </button>
                            )}

                            {/* Open in Colab Badge */}
                            {activeColabUrl && (
                              <a
                                href={activeColabUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="min-h-[42px] px-3.5 py-2 border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)] rounded-[6px] font-sans text-[12.5px] font-medium text-[var(--fg)] inline-flex items-center gap-1.5"
                              >
                                <ExternalLink className="w-3.5 h-3.5 text-[var(--accent)]" />
                                <span>Colab Notebook</span>
                              </a>
                            )}
                          </div>

                          {/* Right Action Icons: Refresh / Link to GitHub */}
                          <div className="flex items-center gap-2">
                            {session.actionsRun?.runUrl && (
                              <a
                                href={session.actionsRun.runUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="min-h-[38px] px-3 py-1.5 font-mono text-[11.5px] text-[var(--accent-text)] hover:underline inline-flex items-center gap-1"
                              >
                                <span>View on GitHub</span>
                                <ExternalLink className="w-3 h-3" />
                              </a>
                            )}
                            <button
                              type="button"
                              onClick={() => void handlePollGitHubActions(false)}
                              disabled={pollingActions}
                              title="Refresh Actions run status"
                              className="cursor-pointer min-h-[38px] px-2.5 py-1.5 border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)] disabled:opacity-45 rounded-[6px] text-[var(--muted)] hover:text-[var(--fg)] inline-flex items-center gap-1"
                            >
                              <RefreshCw className={`w-3.5 h-3.5 ${pollingActions ? 'animate-spin' : ''}`} />
                            </button>
                          </div>
                        </div>

                        {/* Commit Message Input */}
                        <div className="space-y-1 pt-1 border-t border-[var(--border)]/40">
                          <div className="flex items-center justify-between font-mono text-[11px] text-[var(--muted)]">
                            <span>Commit Message:</span>
                            <button
                              type="button"
                              onClick={() => setCommitMessage(defaultCommitMsg)}
                              className="text-[var(--accent-text)] hover:underline"
                            >
                              Reset to default
                            </button>
                          </div>
                          <input
                            type="text"
                            value={commitMessage}
                            onChange={(e) => setCommitMessage(e.target.value)}
                            placeholder={defaultCommitMsg}
                            className="w-full min-h-[34px] px-3 py-1 bg-[var(--bg)] border border-[var(--border)] rounded-[4px] font-mono text-[11.5px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
                          />
                        </div>

                        {/* Execution Steps & Live Progress / Failure Panel */}
                        {session.actionsRun && (
                          <div className="space-y-3 pt-2 border-t border-[var(--border)]/60">
                            {/* Step Pipeline Visualization */}
                            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 font-mono text-[11px]">
                              {(liveActionSteps.length > 0
                                ? liveActionSteps
                                : [
                                    {
                                      name: '1. Checkout repo',
                                      status: session.actionsRun.status === 'in_progress' ? 'completed' : session.actionsRun.status,
                                      conclusion: session.actionsRun.status === 'completed' ? 'success' : null,
                                    },
                                    {
                                      name: '2. Setup Python 3.11',
                                      status: session.actionsRun.status === 'in_progress' ? 'completed' : session.actionsRun.status,
                                      conclusion: session.actionsRun.status === 'completed' ? 'success' : null,
                                    },
                                    {
                                      name: '3. Install deps',
                                      status: session.actionsRun.status === 'in_progress' ? 'in_progress' : session.actionsRun.status,
                                      conclusion: session.actionsRun.status === 'completed' ? 'success' : null,
                                    },
                                    {
                                      name: '4. Run experiment',
                                      status: session.actionsRun.status,
                                      conclusion: session.actionsRun.conclusion || (session.actionsRun.status === 'completed' ? 'success' : null),
                                    },
                                    {
                                      name: '5. Pull metrics.json',
                                      status: session.actionsRun.metricsPulledAt ? 'completed' : 'queued',
                                      conclusion: session.actionsRun.metricsPulledAt ? 'success' : null,
                                    },
                                  ]
                              ).map((step, idx) => {
                                const isStepSuccess =
                                  step.conclusion === 'success' || (step.status === 'completed' && !step.conclusion);
                                const isStepFail =
                                  step.conclusion === 'failure' || step.conclusion === 'cancelled';
                                const isStepRunning = step.status === 'in_progress';
                                return (
                                  <div
                                    key={idx}
                                    className={`p-2 rounded-[5px] border ${
                                      isStepFail
                                        ? 'border-red-500/40 bg-red-500/10 text-red-400'
                                        : isStepRunning
                                          ? 'border-blue-500/40 bg-blue-500/10 text-blue-400'
                                          : isStepSuccess
                                            ? 'border-emerald-500/30 bg-emerald-500/5 text-emerald-400'
                                            : 'border-[var(--border)] bg-[var(--bg)] text-[var(--muted)]'
                                    }`}
                                  >
                                    <div className="flex items-center gap-1.5 truncate">
                                      {isStepFail ? (
                                        <AlertTriangle className="w-3 h-3 text-red-500 shrink-0" />
                                      ) : isStepRunning ? (
                                        <Loader2 className="w-3 h-3 animate-spin text-blue-400 shrink-0" />
                                      ) : isStepSuccess ? (
                                        <Check className="w-3 h-3 text-emerald-500 shrink-0" />
                                      ) : (
                                        <span className="w-2 h-2 rounded-full bg-[var(--muted)]/40 shrink-0" />
                                      )}
                                      <span className="truncate">{step.name}</span>
                                    </div>
                                  </div>
                                );
                              })}
                            </div>

                            {/* If Succeeded: Show Pulled Benchmark Metrics Chips */}
                            {session.actionsRun.status === 'completed' && session.pinnedMetrics && session.pinnedMetrics.length > 0 && (
                              <div className="p-3 bg-emerald-500/5 border border-emerald-500/20 rounded-[6px] space-y-2">
                                <div className="flex items-center justify-between">
                                  <span className="font-mono text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 flex items-center gap-1.5">
                                    <CheckCircle2 className="w-3.5 h-3.5" />
                                    <span>Benchmark Metrics Pulled from GitHub Actions Runner:</span>
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => onChangeStep(4)}
                                    className="cursor-pointer font-sans text-[12px] font-medium text-[var(--accent-text)] hover:underline inline-flex items-center gap-1"
                                  >
                                    <span>Step 4: Publish &amp; Co-Edit Draft</span>
                                    <ArrowRight className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                                <div className="flex flex-wrap items-center gap-2">
                                  {session.pinnedMetrics.map((m) => (
                                    <div
                                      key={m.id}
                                      className="px-2.5 py-1 rounded-[4px] bg-[var(--surface)] border border-emerald-500/30 font-mono text-[11.5px] text-[var(--fg)] flex items-center gap-1.5"
                                    >
                                      <span className="text-[var(--muted)]">{m.key}:</span>
                                      <strong className="text-emerald-700 dark:text-emerald-400">{String(m.value)}</strong>
                                      {m.unit && <span className="text-[10px] text-[var(--muted)]">{m.unit}</span>}
                                    </div>
                                  ))}
                                </div>
                              </div>
                            )}

                            {/* If Failed: Inline Terminal Diagnostic Log & Auto-Fix */}
                            {(session.actionsRun.status === 'failed' ||
                              session.actionsRun.conclusion === 'failure' ||
                              session.actionsRun.lastError ||
                              session.actionsRun.errorLogExcerpt) && (
                              <div className="border border-red-500/40 bg-red-500/10 rounded-[6px] p-3.5 space-y-2.5">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <span className="font-mono text-[12px] font-semibold text-red-600 dark:text-red-400 inline-flex items-center gap-1.5">
                                    <AlertTriangle className="w-4 h-4 shrink-0" />
                                    <span>Failed in step: &quot;{session.actionsRun.failedStepName || 'run_experiment'}&quot;</span>
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const errSnippet =
                                        session.actionsRun?.errorLogExcerpt ||
                                        session.actionsRun?.lastError ||
                                        'GitHub Actions run failed.';
                                      const step = session.actionsRun?.failedStepName || 'run_experiment';
                                      onAskCopilot(
                                        `GitHub Actions CPU run failed in step "${step}".\n\nLog tail excerpt:\n\`\`\`\n${errSnippet}\n\`\`\`\n\nPlease diagnose what broke and provide the updated code to fix our notebook cells.`,
                                        'code',
                                      );
                                    }}
                                    className="cursor-pointer px-3 py-1 bg-red-600 text-white hover:opacity-90 rounded-[4px] font-mono text-[11.5px] font-medium inline-flex items-center gap-1.5 shadow-sm"
                                  >
                                    <Sparkles className="w-3.5 h-3.5" />
                                    <span>Fix Error with Gemini</span>
                                  </button>
                                </div>

                                {session.actionsRun.lastError && (
                                  <p className="font-mono text-[11.5px] text-red-600 dark:text-red-400 break-words">
                                    {session.actionsRun.lastError}
                                  </p>
                                )}

                                {session.actionsRun.errorLogExcerpt && (
                                  <pre className="font-mono text-[11px] leading-relaxed text-red-700 dark:text-red-300 bg-black/90 p-3 rounded-[5px] whitespace-pre-wrap break-words max-h-56 overflow-y-auto border border-red-500/20">
                                    {session.actionsRun.errorLogExcerpt}
                                  </pre>
                                )}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}

            {/* Lane B: Google Colab via Public GitHub + Instant Blank Colab (Zero Drive OAuth) */}
            {activeRunLane === 'colab_heavy' && (
              <div className="border-t border-[var(--border)] pt-4 space-y-5">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="font-sans text-[14px] font-semibold text-[var(--fg)]">
                      Google Colab via Public GitHub
                    </h4>
                    <span className="font-mono text-[11px] text-[var(--muted)] inline-flex items-center gap-1.5">
                      <ShieldCheck className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                      <span>Zero Drive OAuth · Secret scan enforced</span>
                    </span>
                  </div>
                  <p className="font-sans text-[13px] text-[var(--muted)] leading-relaxed">
                    Push your clean, output-stripped <code className="font-mono text-[11.5px]">.ipynb</code> to a public GitHub repo for a direct 1-click Colab launch link — or copy the self-contained script into a fresh Colab tab instantly.
                  </p>
                </div>

                {/* Path 1: GitHub -> 1-Click Colab */}
                <div className="space-y-3 border-t border-[var(--border)] pt-3.5">
                  {renderGitHubConnectControls()}

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    {ghStatus?.connected && (
                      <>
                        <button
                          type="button"
                          onClick={() => void handleSyncNotebookToGitHubForColab(!selectedRepoObj)}
                          disabled={syncingColabGitHub || !safetyReport.passed}
                          className="cursor-pointer min-h-[42px] px-4 py-2 bg-[var(--fg)] text-[var(--bg)] hover:opacity-90 disabled:opacity-45 rounded-[5px] font-sans text-[13px] font-medium inline-flex items-center gap-2 whitespace-nowrap"
                        >
                          {syncingColabGitHub ? (
                            <Loader2 className="w-4 h-4 animate-spin" />
                          ) : (
                            <FolderGit2 className="w-4 h-4" />
                          )}
                          <span>
                            {!selectedRepoObj
                              ? 'Create Lab Repo & Sync for Colab'
                              : session.githubSync?.colabGithubUrl
                                ? 'Sync Latest Notebook to GitHub'
                                : 'Push Notebook to GitHub for Colab'}
                          </span>
                        </button>

                        {selectedRepoObj &&
                          selectedRepoObj.name.toLowerCase() !==
                            `lab-${reproBundle.slug}`.toLowerCase() && (
                            <button
                              type="button"
                              onClick={() => void handleSyncNotebookToGitHubForColab(true)}
                              disabled={syncingColabGitHub || !safetyReport.passed}
                              className="cursor-pointer min-h-[42px] px-3.5 py-2 border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)] disabled:opacity-45 rounded-[5px] font-sans text-[13px] font-medium text-[var(--fg)] inline-flex items-center gap-1.5 whitespace-nowrap"
                            >
                              <Plus className="w-4 h-4 text-[var(--accent)]" />
                              <span>New Repo for This Lab &amp; Colab</span>
                            </button>
                          )}
                      </>
                    )}

                    {activeColabUrl && (
                      <a
                        href={activeColabUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="min-h-[42px] px-4 py-2 bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90 rounded-[5px] font-sans text-[13px] font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
                      >
                        <ExternalLink className="w-4 h-4" />
                        <span>Open in Google Colab</span>
                      </a>
                    )}

                    {!safetyReport.passed && (
                      <span className="font-mono text-[11.5px] text-red-600 dark:text-red-400">
                        Blocked by Safety Scan ({safetyReport.criticalCount} critical findings).
                      </span>
                    )}
                  </div>

                  {session.githubSync?.repoFolderUrl && (
                    <div className="flex flex-wrap items-center gap-2 font-mono text-[11.5px] text-[var(--muted)]">
                      <span>
                        Synced to{' '}
                        <a
                          href={session.githubSync.repoFolderUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-[var(--fg)] hover:underline"
                        >
                          {session.githubSync.owner}/{session.githubSync.repo}
                        </a>
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">
                        {session.githubSync.lastCommitSha?.slice(0, 7) || session.githubSync.branch}
                      </span>
                      {session.githubSync.lastPushedAt && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="tabular-nums">
                            {new Date(session.githubSync.lastPushedAt).toLocaleTimeString()}
                          </span>
                        </>
                      )}
                    </div>
                  )}
                </div>

                {/* Path 2: Instant Zero-Setup Colab Controls (Always Visible) */}
                <div className="space-y-3 border-t border-[var(--border)] pt-3.5">
                  <div className="font-mono text-[11px] text-[var(--muted)]">
                    Instant zero-setup options (no GitHub token needed):
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <a
                      href={COLAB_BLANK_NOTEBOOK_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => void handleCopyColabSingleCell()}
                      className="min-h-[40px] px-3.5 py-2 border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)] rounded-[5px] font-sans text-[12.5px] font-medium text-[var(--fg)] inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <Copy className="w-3.5 h-3.5 text-[var(--accent)]" />
                      <span>
                        {copiedColabScript
                          ? 'Copied! Paste in Colab (Ctrl+V)'
                          : 'Copy Script & Open Blank Colab'}
                      </span>
                      <ExternalLink className="w-3.5 h-3.5 text-[var(--muted)]" />
                    </a>

                    <button
                      type="button"
                      onClick={handleDownloadIpynb}
                      className="cursor-pointer min-h-[40px] px-3 py-2 border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)] rounded-[5px] font-sans text-[12.5px] text-[var(--fg)] inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Download .ipynb</span>
                    </button>

                    <input
                      ref={ipynbFileInputRef}
                      type="file"
                      accept=".ipynb,.json"
                      onChange={(e) => void handleUploadRunIpynb(e.target.files?.[0] || null)}
                      className="hidden"
                    />
                    <button
                      type="button"
                      onClick={() => ipynbFileInputRef.current?.click()}
                      className="cursor-pointer min-h-[40px] px-3 py-2 border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)] rounded-[5px] font-sans text-[12.5px] text-[var(--fg)] inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <Upload className="w-3.5 h-3.5 text-[var(--accent)]" />
                      <span>Upload Run .ipynb</span>
                    </button>
                  </div>

                  {/* Synthetic / Public File Upload Helper Toggle */}
                  <label className="flex items-start gap-2.5 cursor-pointer pt-1">
                    <input
                      type="checkbox"
                      checked={Boolean(session.includeFileUploadHelper)}
                      onChange={(e) =>
                        onChangeSession((prev) => ({
                          ...prev,
                          includeFileUploadHelper: e.target.checked,
                        }))
                      }
                      className="w-4 h-4 mt-0.5 accent-[var(--accent)] shrink-0"
                    />
                    <span className="font-sans text-[12.5px] text-[var(--muted)] leading-snug">
                      <strong className="text-[var(--fg)] font-medium">
                        Include Colab file upload helper cell
                      </strong>{' '}
                      (synthetic or public CSVs/PDFs only — never upload confidential data or credentials)
                    </span>
                  </label>
                </div>

                {/* Bring Results Back from Colab */}
                <div className="space-y-2.5 border-t border-[var(--border)] pt-3.5">
                  <label className="block font-mono text-[11px] text-[var(--muted)]">
                    Paste [LAB_RESULT_JSON] / [LAB_ENV_JSON] output from Colab to pin metrics to this Lab:
                  </label>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <textarea
                      value={pasteColabText}
                      onChange={(e) => setPasteColabText(e.target.value)}
                      rows={2}
                      placeholder='e.g. [LAB_RESULT_JSON] {"pii_recall": 0.985, "p95_ms": 14.2}'
                      className="flex-1 min-w-0 px-3 py-2 bg-[var(--bg)] border border-[var(--border)] rounded-[5px] font-mono text-[12px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
                    />
                    <button
                      type="button"
                      onClick={handleParsePastedColabResults}
                      disabled={!pasteColabText.trim()}
                      className="cursor-pointer min-h-[40px] px-3.5 py-2 border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)] disabled:opacity-40 rounded-[5px] font-sans text-[12.5px] font-medium text-[var(--fg)] self-start whitespace-nowrap shrink-0"
                    >
                      Import Metrics
                    </button>
                  </div>

                  <details className="pt-1">
                    <summary className="cursor-pointer font-mono text-[11px] text-[var(--muted)] hover:text-[var(--fg)]">
                      Or bind an existing public GitHub .ipynb / Gist URL manually
                    </summary>
                    <div className="flex flex-col sm:flex-row gap-2 pt-2">
                      <input
                        type="url"
                        value={publicColabUrlInput}
                        onChange={(e) => setPublicColabUrlInput(e.target.value)}
                        placeholder="https://github.com/user/repo/blob/main/notebook.ipynb"
                        className="flex-1 min-w-0 min-h-[38px] px-3 py-1.5 bg-[var(--bg)] border border-[var(--border)] rounded-[5px] font-mono text-[12px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
                      />
                      <button
                        type="button"
                        onClick={() => void handleAttachPublicColabLink()}
                        disabled={!publicColabUrlInput.trim()}
                        className="cursor-pointer min-h-[38px] px-3 py-1.5 border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)] disabled:opacity-40 rounded-[5px] font-sans text-[12px] font-medium text-[var(--fg)] shrink-0 whitespace-nowrap"
                      >
                        Link Colab URL
                      </button>
                    </div>
                  </details>
                </div>
              </div>
            )}

            {/* Lane C: Browser Quick */}
            {activeRunLane === 'browser_quick' && (
              <div className="border-t border-[var(--border)] pt-3 font-sans text-[13px] text-[var(--muted)]">
                Run lightweight Python (Pyodide), SQL (DuckDB-Wasm), or JS cells directly below with zero OAuth setup. Compact logs &amp; structured <code className="font-mono text-[11.5px]">[LAB_RESULT_JSON]</code> metrics auto-pin and save to Firebase tied to this Lab.
              </div>
            )}
          </section>

          {/* Code Cells (Mobile-Safe 2-Row Header — Zero Crushed Inputs!) */}
          <section className="space-y-3 min-w-0">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="font-sans text-[14.5px] font-semibold text-[var(--fg)]">
                Experiment Code Cells ({session.cells.length})
              </h4>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    onChangeSession((prev) => ({
                      ...prev,
                      cells: [
                        ...prev.cells,
                        {
                          id: `cell_${Date.now().toString(36)}`,
                          title: `Python Experiment ${prev.cells.length + 1}`,
                          language: 'python' as const,
                          runtimeTarget: (effectiveTier === 'browser_quick'
                            ? 'browser'
                            : 'colab') as LabRuntimeTier,
                          code: `import json\n# Write benchmark logic and print structured metrics:\nprint("[LAB_RESULT_JSON]", json.dumps({"metric": 1.0}))\n`,
                          pinnedAsEvidence: false,
                        },
                      ].slice(0, 25),
                    }))
                  }
                  className="cursor-pointer min-h-[40px] px-3 py-1.5 border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--accent)] rounded-[5px] font-mono text-[12px] text-[var(--fg)] inline-flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Python Cell</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onChangeSession((prev) => ({
                      ...prev,
                      cells: [
                        ...prev.cells,
                        {
                          id: `cell_${Date.now().toString(36)}`,
                          title: `SQL Query ${prev.cells.length + 1}`,
                          language: 'sql' as const,
                          runtimeTarget: 'browser' as const,
                          code: `SELECT 'baseline' AS variant, 0.92 AS score;\n`,
                          pinnedAsEvidence: false,
                        },
                      ].slice(0, 25),
                    }))
                  }
                  className="cursor-pointer min-h-[40px] px-3 py-1.5 border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--accent)] rounded-[5px] font-mono text-[12px] text-[var(--fg)] inline-flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>SQL Cell</span>
                </button>
              </div>
            </div>

            {session.cells.map((cell) => {
              const isRunning = runningCellId === cell.id;
              return (
                <div
                  key={cell.id}
                  className="border border-[var(--border)] bg-[var(--surface)] rounded-[6px] p-3.5 space-y-2.5 min-w-0"
                >
                  {/* Row 1: Full-width editable title + Pin + Delete */}
                  <div className="flex items-center gap-2 min-w-0">
                    <input
                      type="text"
                      value={cell.title}
                      onChange={(e) =>
                        onChangeSession((prev) => ({
                          ...prev,
                          cells: prev.cells.map((c) =>
                            c.id === cell.id ? { ...c, title: e.target.value } : c,
                          ),
                        }))
                      }
                      aria-label="Cell title"
                      className="flex-1 min-w-0 min-h-[40px] px-2.5 py-1.5 bg-[var(--bg)] border border-[var(--border)] rounded-[4px] font-sans text-[13.5px] font-medium text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        onChangeSession((prev) => ({
                          ...prev,
                          cells: prev.cells.map((c) =>
                            c.id === cell.id ? { ...c, pinnedAsEvidence: !c.pinnedAsEvidence } : c,
                          ),
                        }))
                      }
                      title="Include in evidence & notebook"
                      className={`cursor-pointer min-h-[40px] min-w-[40px] p-2 border rounded-[4px] inline-flex items-center justify-center shrink-0 ${
                        cell.pinnedAsEvidence
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                          : 'border-[var(--border)] bg-[var(--bg)] text-[var(--muted)]'
                      }`}
                    >
                      <Pin className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onChangeSession((prev) => ({
                          ...prev,
                          cells: prev.cells.filter((c) => c.id !== cell.id),
                        }))
                      }
                      title="Delete cell"
                      className="cursor-pointer min-h-[40px] min-w-[40px] p-2 border border-[var(--border)] bg-[var(--bg)] hover:border-red-500/60 text-[var(--muted)] hover:text-red-600 dark:hover:text-red-400 rounded-[4px] inline-flex items-center justify-center shrink-0"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>

                  {/* Row 2: Language, Runtime Target, Run in Browser */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        value={cell.language}
                        onChange={(e) =>
                          onChangeSession((prev) => ({
                            ...prev,
                            cells: prev.cells.map((c) =>
                              c.id === cell.id
                                ? { ...c, language: e.target.value as LabCell['language'] }
                                : c,
                            ),
                          }))
                        }
                        className="min-h-[38px] px-2.5 py-1 bg-[var(--bg)] border border-[var(--border)] rounded-[4px] font-mono text-[12px] text-[var(--fg)]"
                      >
                        <option value="python">Python</option>
                        <option value="sql">SQL (DuckDB)</option>
                        <option value="javascript">JavaScript</option>
                      </select>

                      <select
                        value={cell.runtimeTarget}
                        onChange={(e) =>
                          onChangeSession((prev) => ({
                            ...prev,
                            cells: prev.cells.map((c) =>
                              c.id === cell.id
                                ? { ...c, runtimeTarget: e.target.value as LabRuntimeTier }
                                : c,
                            ),
                          }))
                        }
                        className="min-h-[38px] px-2.5 py-1 bg-[var(--bg)] border border-[var(--border)] rounded-[4px] font-mono text-[12px] text-[var(--fg)]"
                      >
                        <option value="colab">Target: Actions / Colab</option>
                        <option value="browser">Target: Browser</option>
                        <option value="browser-mini-rag">Target: Browser + Embed</option>
                      </select>
                    </div>

                    {isRunning ? (
                      <button
                        type="button"
                        onClick={() => abortRef.current?.abort()}
                        className="cursor-pointer min-h-[38px] px-3 py-1.5 border border-red-500/60 text-red-600 dark:text-red-400 rounded-[4px] font-mono text-[12px] inline-flex items-center gap-1.5"
                      >
                        <Square className="w-3.5 h-3.5" />
                        <span>{runnerStatus || 'Stop'}</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void handleRunCellInBrowser(cell)}
                        disabled={Boolean(runningCellId)}
                        className="cursor-pointer min-h-[38px] px-3 py-1.5 border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)] disabled:opacity-45 rounded-[4px] font-mono text-[12px] text-[var(--fg)] inline-flex items-center gap-1.5"
                      >
                        <Play className="w-3.5 h-3.5 text-[var(--accent)]" />
                        <span>Run in Browser</span>
                      </button>
                    )}
                  </div>

                  {/* Code Editor */}
                  <textarea
                    value={cell.code}
                    onChange={(e) =>
                      onChangeSession((prev) => ({
                        ...prev,
                        cells: prev.cells.map((c) =>
                          c.id === cell.id ? { ...c, code: e.target.value } : c,
                        ),
                      }))
                    }
                    rows={8}
                    spellCheck={false}
                    className="w-full p-3 bg-[var(--code-bg)] border border-[var(--border)] rounded-[5px] font-mono text-[12.5px] leading-relaxed text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
                  />

                  {/* Ephemeral Output + Gemini Bug-Fix Box */}
                  {(cell.lastRun || cellFixDiagnosis[cell.id]) && (
                    <div className="border border-[var(--border)] bg-[var(--bg)] rounded-[5px] p-3 space-y-2">
                      {cell.lastRun && (
                        <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-[var(--muted)]">
                          <span>
                            {cell.lastRun.runtime} · {cell.lastRun.status} · {cell.lastRun.durationMs}ms
                          </span>
                          <div className="flex flex-wrap items-center gap-1.5">
                            {cell.lastRun.parsedMetrics && (
                              <button
                                type="button"
                                onClick={() => handlePinParsedMetrics(cell.lastRun!.parsedMetrics!)}
                                className="cursor-pointer px-2.5 py-1 bg-[var(--accent)] text-[var(--accent-fg)] rounded-[4px] font-mono text-[11px]"
                              >
                                + Pin Metrics
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => void handleFixCellWithGemini(cell)}
                              disabled={fixingCellId === cell.id}
                              className={`cursor-pointer px-2.5 py-1 rounded-[4px] font-mono text-[11px] inline-flex items-center gap-1 ${
                                cell.lastRun.status === 'error'
                                  ? 'bg-red-600 text-white hover:opacity-90'
                                  : 'border border-[var(--border)] bg-[var(--surface)] text-[var(--fg)] hover:border-[var(--accent)]'
                              }`}
                            >
                              {fixingCellId === cell.id ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <Sparkles className="w-3 h-3" />
                              )}
                              <span>
                                {cell.lastRun.status === 'error' ? 'Fix Error with Gemini' : 'Optimize with Gemini'}
                              </span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                const summaryLines = [
                                  `Fine-tune cell "${cell.title}" (${cell.lastRun?.runtime}, status: ${cell.lastRun?.status}, ${cell.lastRun?.durationMs}ms).`,
                                  cell.lastRun?.parsedMetrics
                                    ? `Measured metrics: ${JSON.stringify(cell.lastRun.parsedMetrics)}`
                                    : '',
                                  cell.lastRun?.stderr
                                    ? `Error log:\n${cell.lastRun.stderr.slice(0, 600)}`
                                    : cell.lastRun?.stdout
                                      ? `Stdout snippet:\n${cell.lastRun.stdout.slice(0, 500)}`
                                      : '',
                                  'Analyze this run, explain what can be improved or fixed, and give me an updated runnable cell.',
                                ].filter(Boolean);
                                onAskCopilot(summaryLines.join('\n\n'), 'code');
                              }}
                              className="cursor-pointer px-2.5 py-1 border border-[var(--border)] bg-[var(--surface)] text-[var(--fg)] hover:border-[var(--accent)] rounded-[4px] font-mono text-[11px] inline-flex items-center gap-1"
                            >
                              <MessageSquare className="w-3 h-3" />
                              <span>Fine-tune in Chat</span>
                            </button>
                          </div>
                        </div>
                      )}
                      {cellFixDiagnosis[cell.id] && (
                        <div className="border border-emerald-500/40 bg-emerald-500/10 rounded-[4px] px-2.5 py-1.5 font-sans text-[12px] text-[var(--fg)]">
                          <strong>Gemini Diagnosis:</strong> {cellFixDiagnosis[cell.id]}
                        </div>
                      )}
                      {cell.lastRun?.stdout && (
                        <pre className="font-mono text-[11.5px] text-[var(--fg)] whitespace-pre-wrap break-words max-h-48 overflow-y-auto">
                          {cell.lastRun.stdout}
                        </pre>
                      )}
                      {cell.lastRun?.stderr && (
                        <pre className="font-mono text-[11.5px] text-red-600 dark:text-red-400 whitespace-pre-wrap break-words max-h-40 overflow-y-auto">
                          {cell.lastRun.stderr}
                        </pre>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </section>

          {/* Saved Run History (Persisted in Firebase) */}
          {(session.runHistory || []).length > 0 && (
            <section className="border border-[var(--border)] bg-[var(--surface)] rounded-[6px] p-4 space-y-2.5">
              <h4 className="font-sans text-[14px] font-semibold text-[var(--fg)]">
                Saved Run History ({session.runHistory!.length})
              </h4>
              <div className="space-y-2">
                {session.runHistory!.slice(0, 6).map((run) => (
                  <div
                    key={run.id}
                    className="border border-[var(--border)] bg-[var(--bg)] rounded-[5px] p-2.5 space-y-1 font-mono text-[11.5px]"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[var(--fg)] font-medium">
                        [{run.target}] {run.cellTitle || run.runtime} ·{' '}
                        <span
                          className={
                            run.status === 'error' || run.status === 'failed'
                              ? 'text-red-600 dark:text-red-400'
                              : 'text-emerald-600 dark:text-emerald-400'
                          }
                        >
                          {run.status}
                        </span>
                        {typeof run.durationMs === 'number' ? ` · ${run.durationMs}ms` : ''}
                      </span>
                      <div className="flex items-center gap-2">
                        <span className="text-[var(--muted)]">
                          {new Date(run.executedAt).toLocaleTimeString()}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            const prompt = [
                              `Review this saved ${run.target} run for "${run.cellTitle || run.runtime}" (status: ${run.status}).`,
                              run.parsedMetrics ? `Metrics: ${JSON.stringify(run.parsedMetrics)}` : '',
                              run.stderrSnippet ? `Error: ${run.stderrSnippet}` : '',
                              run.stdoutSnippet ? `Output: ${run.stdoutSnippet.slice(0, 400)}` : '',
                              'Suggest the next optimization or fix to improve our target metric.',
                            ]
                              .filter(Boolean)
                              .join('\n');
                            onAskCopilot(prompt, 'code');
                          }}
                          className="cursor-pointer px-2 py-0.5 border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--accent)] rounded-[3px] font-mono text-[10.5px] text-[var(--fg)]"
                        >
                          Fine-tune in Chat
                        </button>
                      </div>
                    </div>
                    {run.parsedMetrics && Object.keys(run.parsedMetrics).length > 0 && (
                      <div className="text-[var(--accent-text)]">
                        Metrics: {JSON.stringify(run.parsedMetrics)}
                      </div>
                    )}
                    {run.stderrSnippet && (
                      <div className="text-red-600 dark:text-red-400 truncate">
                        Error: {run.stderrSnippet}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Pinned Metrics & Key Takeaways */}
          <section className="border border-[var(--border)] bg-[var(--surface)] rounded-[6px] p-4 space-y-4">
            <h4 className="font-sans text-[14.5px] font-semibold text-[var(--fg)]">
              Pinned Metrics ({session.pinnedMetrics.length}) &amp; Takeaways (
              {session.pinnedTakeaways.length})
            </h4>

            {session.pinnedMetrics.length > 0 && (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse font-mono text-[12px]">
                  <thead>
                    <tr className="border-b border-[var(--border)] text-[var(--muted)]">
                      <th className="py-1.5 pr-3">Metric</th>
                      <th className="py-1.5 pr-3">Value</th>
                      <th className="py-1.5 pr-3">Baseline</th>
                      <th className="py-1.5 pr-3">Source</th>
                      <th className="py-1.5 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {session.pinnedMetrics.map((m) => (
                      <tr key={m.id} className="border-b border-[var(--border)]/60">
                        <td className="py-2 pr-3 text-[var(--fg)] font-medium">{m.key}</td>
                        <td className="py-2 pr-3 tabular-nums text-[var(--accent-text)]">
                          {m.value}
                          {m.unit ? ` ${m.unit}` : ''}
                        </td>
                        <td className="py-2 pr-3 tabular-nums text-[var(--muted)]">
                          {m.baseline ?? '—'}
                        </td>
                        <td className="py-2 pr-3 text-[var(--muted)]">{m.source}</td>
                        <td className="py-2 text-right">
                          <button
                            type="button"
                            onClick={() =>
                              onChangeSession((prev) => ({
                                ...prev,
                                pinnedMetrics: prev.pinnedMetrics.filter((x) => x.id !== m.id),
                              }))
                            }
                            className="cursor-pointer text-[var(--muted)] hover:text-red-600 dark:hover:text-red-400"
                          >
                            Remove
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {/* Add Manual Metric */}
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
              <input
                type="text"
                value={metricKey}
                onChange={(e) => setMetricKey(e.target.value)}
                placeholder="Metric key"
                className="min-h-[40px] px-2.5 py-1.5 bg-[var(--bg)] border border-[var(--border)] rounded-[4px] font-mono text-[12px] text-[var(--fg)]"
              />
              <input
                type="text"
                value={metricValue}
                onChange={(e) => setMetricValue(e.target.value)}
                placeholder="Value"
                className="min-h-[40px] px-2.5 py-1.5 bg-[var(--bg)] border border-[var(--border)] rounded-[4px] font-mono text-[12px] text-[var(--fg)]"
              />
              <input
                type="text"
                value={metricUnit}
                onChange={(e) => setMetricUnit(e.target.value)}
                placeholder="Unit (ms, %)"
                className="min-h-[40px] px-2.5 py-1.5 bg-[var(--bg)] border border-[var(--border)] rounded-[4px] font-mono text-[12px] text-[var(--fg)]"
              />
              <input
                type="text"
                value={metricBaseline}
                onChange={(e) => setMetricBaseline(e.target.value)}
                placeholder="Baseline"
                className="min-h-[40px] px-2.5 py-1.5 bg-[var(--bg)] border border-[var(--border)] rounded-[4px] font-mono text-[12px] text-[var(--fg)]"
              />
              <button
                type="button"
                onClick={handleAddManualMetric}
                className="cursor-pointer col-span-2 sm:col-span-1 min-h-[40px] px-3 py-1.5 border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)] rounded-[4px] font-mono text-[12px] text-[var(--fg)]"
              >
                + Pin Metric
              </button>
            </div>

            {/* Takeaways */}
            <div className="border-t border-[var(--border)] pt-3 space-y-2">
              {session.pinnedTakeaways.map((tk) => (
                <div
                  key={tk.id}
                  className="flex items-start justify-between gap-2 bg-[var(--bg)] border border-[var(--border)] rounded-[4px] px-3 py-2 text-[13px]"
                >
                  <span className="font-sans text-[var(--fg)] break-words">{tk.text}</span>
                  <button
                    type="button"
                    onClick={() =>
                      onChangeSession((prev) => ({
                        ...prev,
                        pinnedTakeaways: prev.pinnedTakeaways.filter((x) => x.id !== tk.id),
                      }))
                    }
                    className="cursor-pointer shrink-0 text-[var(--muted)] hover:text-red-600 dark:hover:text-red-400"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              ))}
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  value={takeawayInput}
                  onChange={(e) => setTakeawayInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddTakeaway();
                    }
                  }}
                  placeholder="Pin an empirical takeaway from your run…"
                  className="flex-1 min-h-[40px] px-3 py-1.5 bg-[var(--bg)] border border-[var(--border)] rounded-[4px] font-sans text-[13px] text-[var(--fg)]"
                />
                <button
                  type="button"
                  onClick={handleAddTakeaway}
                  className="cursor-pointer min-h-[40px] px-3.5 py-1.5 border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)] rounded-[4px] font-mono text-[12px] text-[var(--fg)] shrink-0"
                >
                  + Pin Takeaway
                </button>
              </div>
            </div>
          </section>

          <div className="flex justify-between items-center pt-2">
            <button
              type="button"
              onClick={() => onChangeStep('chat')}
              className="cursor-pointer min-h-[40px] px-4 py-2 border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--bg)] text-[var(--fg)] rounded-[6px] font-sans text-[13px] font-medium"
            >
              ← Back to 2. Chat &amp; Scoping
            </button>
            <button
              type="button"
              onClick={() => onChangeStep('export')}
              className="cursor-pointer min-h-[44px] px-5 py-2.5 bg-[var(--fg)] text-[var(--bg)] hover:opacity-90 rounded-[6px] font-sans text-[13.5px] font-medium inline-flex items-center gap-2 shadow-xs"
            >
              <span>Next: 4. Publish &amp; Co-Edit</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* STEP 4: PUBLISH & CO-EDIT */}
      {/* ================================================================= */}
      {activeStep === 'export' && (
        <div className="space-y-4 min-w-0">
          {/* First-Hand Notes */}
          <section className="border border-[var(--border)] bg-[var(--surface)] rounded-[6px] p-4 space-y-3">
            <h4 className="font-sans text-[14.5px] font-semibold text-[var(--fg)]">
              First-Hand Engineering Notes
            </h4>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {[
                { key: 'whatWorked', label: 'What Worked' },
                { key: 'whatBroke', label: 'What Broke / Surprised Us' },
                { key: 'tradeoffsAndVerdict', label: 'Trade-Offs & Generic Pattern' },
                { key: 'businessTakeaway', label: 'Practical Engineering Takeaway' },
              ].map((f) => (
                <div key={f.key} className="space-y-1">
                  <label className="block font-mono text-[11px] text-[var(--muted)]">
                    {f.label}
                  </label>
                  <textarea
                    value={session.observations[f.key as keyof LabSession['observations']]}
                    onChange={(e) =>
                      onChangeSession((prev) => ({
                        ...prev,
                        observations: {
                          ...prev.observations,
                          [f.key]: e.target.value,
                        },
                      }))
                    }
                    rows={3}
                    className="w-full px-3 py-2 bg-[var(--bg)] border border-[var(--border)] rounded-[5px] font-sans text-[13px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
                  />
                </div>
              ))}
            </div>
          </section>

          {/* Reproducibility Metadata */}
          <section className="border border-[var(--border)] bg-[var(--surface)] rounded-[6px] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="font-sans text-[14.5px] font-semibold text-[var(--fg)]">
                Reproducibility Metadata
              </h4>
              <button
                type="button"
                onClick={() => {
                  const inferred = inferPipPackagesFromCells(
                    session.cells,
                    session.suggestedLibraries || [],
                  );
                  setReproPackagesInput(inferred.join(', '));
                  onChangeSession((prev) => ({
                    ...prev,
                    reproMetadata: { ...prev.reproMetadata, packages: inferred },
                  }));
                  onNotify(`Inferred ${inferred.length} pip packages from code cells.`, 'info');
                }}
                className="cursor-pointer min-h-[38px] px-2.5 py-1 border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)] rounded-[4px] font-mono text-[11.5px] text-[var(--fg)]"
              >
                Auto-infer pip packages
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {[
                { key: 'hardware', label: 'Hardware' },
                { key: 'runtime', label: 'Runtime' },
                { key: 'pythonVersion', label: 'Python Version' },
                { key: 'datasetSource', label: 'Dataset Source (synthetic/public)' },
                { key: 'databaseSource', label: 'Database / Engine' },
                { key: 'randomSeed', label: 'Random Seed' },
              ].map((field) => (
                <div key={field.key} className="space-y-1">
                  <label className="block font-mono text-[11px] text-[var(--muted)]">
                    {field.label}
                  </label>
                  <input
                    type="text"
                    value={String(
                      session.reproMetadata[field.key as keyof LabSession['reproMetadata']] || '',
                    )}
                    onChange={(e) =>
                      onChangeSession((prev) => ({
                        ...prev,
                        reproMetadata: {
                          ...prev.reproMetadata,
                          [field.key]: e.target.value,
                        },
                      }))
                    }
                    className="w-full min-h-[40px] px-2.5 py-1.5 bg-[var(--bg)] border border-[var(--border)] rounded-[5px] font-mono text-[12px] text-[var(--fg)]"
                  />
                </div>
              ))}
              <div className="sm:col-span-2 lg:col-span-3 space-y-1">
                <label className="block font-mono text-[11px] text-[var(--muted)]">
                  Pip Packages (comma-separated)
                </label>
                <input
                  type="text"
                  value={reproPackagesInput}
                  onChange={(e) => {
                    setReproPackagesInput(e.target.value);
                    onChangeSession((prev) => ({
                      ...prev,
                      reproMetadata: {
                        ...prev.reproMetadata,
                        packages: e.target.value
                          .split(',')
                          .map((p) => p.trim())
                          .filter(Boolean)
                          .slice(0, 40),
                      },
                    }));
                  }}
                  className="w-full min-h-[40px] px-2.5 py-1.5 bg-[var(--bg)] border border-[var(--border)] rounded-[5px] font-mono text-[12px] text-[var(--fg)]"
                />
              </div>
            </div>
          </section>

          {/* Mandatory Output-Stripped Safety Scan & Public GitHub Bundle Push */}
          <section className="border border-[var(--border)] bg-[var(--surface)] rounded-[6px] p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                {safetyReport.passed ? (
                  <ShieldCheck className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                ) : (
                  <ShieldAlert className="w-5 h-5 text-red-600 dark:text-red-400 shrink-0" />
                )}
                <div>
                  <h4 className="font-sans text-[14.5px] font-semibold text-[var(--fg)]">
                    Pre-Push Safety Scan &amp; Public Bundle ({reproBundle.folderPath})
                  </h4>
                  <p className="font-mono text-[11.5px] text-[var(--muted)]">
                    Outputs always stripped · {safetyReport.criticalCount} critical secrets ·{' '}
                    {safetyReport.warningCount} warnings
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleDownloadIpynb}
                  className="cursor-pointer min-h-[40px] px-3 py-1.5 border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)] rounded-[5px] font-mono text-[12px] text-[var(--fg)] inline-flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>.ipynb</span>
                </button>
                <button
                  type="button"
                  onClick={handleDownloadBundleJson}
                  className="cursor-pointer min-h-[40px] px-3 py-1.5 border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)] rounded-[5px] font-mono text-[12px] text-[var(--fg)] inline-flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Bundle JSON</span>
                </button>
              </div>
            </div>

            {safetyReport.findings.length > 0 && (
              <ul className="space-y-1.5 border border-[var(--border)] bg-[var(--bg)] rounded-[5px] p-3">
                {safetyReport.findings.slice(0, 8).map((f) => (
                  <li key={f.id} className="font-mono text-[11.5px] flex items-start gap-2">
                    <AlertTriangle
                      className={`w-3.5 h-3.5 shrink-0 mt-0.5 ${
                        f.severity === 'critical'
                          ? 'text-red-600 dark:text-red-400'
                          : 'text-amber-600 dark:text-amber-400'
                      }`}
                    />
                    <span className="break-words">
                      <strong>
                        [{f.severity}] {f.filePath}:{f.line}
                      </strong>{' '}
                      — {f.message}
                    </span>
                  </li>
                ))}
              </ul>
            )}

            {/* 6-File Bundle Preview */}
            <div className="space-y-2">
              <div className="flex flex-wrap gap-1.5">
                {reproBundle.files.map((f) => (
                  <button
                    key={f.path}
                    type="button"
                    onClick={() => setSelectedBundleFile(f.path)}
                    className={`cursor-pointer min-h-[34px] px-2.5 py-1 rounded-[4px] border font-mono text-[11.5px] ${
                      selectedBundleFile === f.path
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)] font-medium'
                        : 'border-[var(--border)] bg-[var(--bg)] text-[var(--muted)] hover:text-[var(--fg)]'
                    }`}
                  >
                    {f.path}
                  </button>
                ))}
              </div>
              <pre className="p-3 bg-[var(--code-bg)] border border-[var(--border)] rounded-[5px] font-mono text-[11.5px] text-[var(--fg)] max-h-56 overflow-auto whitespace-pre-wrap break-words">
                {previewFileContent}
              </pre>
            </div>

            {/* Public GitHub Push Controls */}
            <div className="border-t border-[var(--border)] pt-3.5 space-y-3">
              {renderGitHubConnectControls()}

              {ghStatus?.connected && (
                <div className="space-y-2.5">
                  <input
                    type="text"
                    value={commitMessage}
                    onChange={(e) => setCommitMessage(e.target.value)}
                    placeholder="Commit message…"
                    className="w-full min-h-[40px] px-3 py-1.5 bg-[var(--bg)] border border-[var(--border)] rounded-[5px] font-mono text-[12px] text-[var(--fg)]"
                  />
                  <label className="flex items-start gap-2 cursor-pointer font-sans text-[12.5px] text-[var(--fg)]">
                    <input
                      type="checkbox"
                      checked={confirmGitHubPush}
                      onChange={(e) => setConfirmGitHubPush(e.target.checked)}
                      className="w-4 h-4 mt-0.5 accent-[var(--accent)] shrink-0"
                    />
                    <span>
                      I confirm this bundle contains only generic code, synthetic/public data, and stripped outputs safe for a PUBLIC GitHub repository.
                    </span>
                  </label>
                  <button
                    type="button"
                    onClick={() => void handlePushBundleToGitHub()}
                    disabled={
                      pushingGitHub ||
                      !selectedRepoObj ||
                      !safetyReport.passed ||
                      !confirmGitHubPush
                    }
                    className="cursor-pointer min-h-[44px] px-4 py-2 bg-[var(--fg)] text-[var(--bg)] hover:opacity-90 disabled:opacity-40 rounded-[5px] font-sans text-[13px] font-medium inline-flex items-center gap-2"
                  >
                    {pushingGitHub ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <FolderGit2 className="w-4 h-4" />
                    )}
                    <span>Push Clean 6-File Bundle to Public GitHub</span>
                  </button>
                </div>
              )}

              {session.githubSync?.repoFolderUrl && (
                <div className="flex flex-wrap items-center gap-3 font-mono text-[12px] pt-1">
                  <a
                    href={session.githubSync.repoFolderUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-[var(--accent-text)] hover:underline inline-flex items-center gap-1"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                    <span>GitHub Folder</span>
                  </a>
                  <a
                    href={session.githubSync.colabGithubUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-[var(--accent-text)] hover:underline inline-flex items-center gap-1"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>Open GitHub Notebook in Colab</span>
                  </a>
                </div>
              )}
            </div>
          </section>

          {/* Embedded Draft Studio & Writing Handoff */}
          <LabCoEditView
            session={session}
            onChangeSession={onChangeSession}
            onSaveSession={() => onSaveSession()}
            savingSession={savingSession}
            onGenerateFullBlog={onGenerateFullBlog}
            generatingBlog={generatingBlog}
            onPublishBlogNow={onPublishBlogNow}
            publishingBlog={publishingBlog}
            onSaveAsWritingDraft={onSaveAsWritingDraft}
            savingPostDraft={savingPostDraft}
            onOpenInPostEditor={onOpenInPostEditor}
            onAskCopilot={onAskCopilot}
          />

          <div className="flex justify-start items-center pt-2">
            <button
              type="button"
              onClick={() => onChangeStep('run')}
              className="cursor-pointer min-h-[40px] px-4 py-2 border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--bg)] text-[var(--fg)] rounded-[6px] font-sans text-[13px] font-medium transition-colors"
            >
              ← Back to 3. Code &amp; Run
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function mergeMetrics(
  existing: LabPinnedMetric[],
  incoming: LabPinnedMetric[],
): LabPinnedMetric[] {
  const byKey = new Map<string, LabPinnedMetric>();
  for (const m of existing) {
    byKey.set(m.key.toLowerCase(), m);
  }
  for (const m of incoming) {
    const prev = byKey.get(m.key.toLowerCase());
    byKey.set(m.key.toLowerCase(), {
      ...prev,
      ...m,
      baseline: m.baseline ?? prev?.baseline,
      unit: m.unit ?? prev?.unit,
    });
  }
  return Array.from(byKey.values()).slice(0, 24);
}
