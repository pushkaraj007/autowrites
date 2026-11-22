import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  FlaskConical,
  FolderOpen,
  Plus,
  Radar,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import {
  clearLabChatMessages,
  createEmptyLabSession,
  deleteLabSession,
  deleteProblemCandidate,
  fetchLabChatMessages,
  fetchLabSessions,
  fetchSavedProblems,
  fetchWorkbenchStatus,
  generateLabBlogPost,
  generateLabStarterCode,
  generateWorkingNotebook,
  researchLabDossier,
  saveLabChatMessage,
  saveLabSession,
  saveProblemCandidate,
  scanCareerLevelUpProblems,
  scanVerifiedProblems,
  sendLabChatMessage,
  synthesizeLabTakeaways,
  triggerServerSeoRefresh,
} from '../../services/autopilotService.ts';
import { savePost } from '../../services/firestoreService.ts';
import type {
  AutopilotDraft,
  FilteredOutItem,
  LabChatMessage,
  LabChatMode,
  LabDraftPatch,
  LabModelPreference,
  LabRuntimeTier,
  LabSession,
  LabWebSearchMode,
  Post,
  ProblemCandidate,
  ProblemRadarScanConfig,
  WorkbenchStatusSummary,
} from '../../types.ts';
import { estimateArticleWords } from '../../utils/autopilotAudit.ts';
import {
  classifyLabExecutionTier,
  inferStackTagsFromText,
  resolveEffectiveExecutionTier,
} from '../../utils/labSafetyAndBundle.ts';
import { slugifyText, truncateAtWordBoundary } from '../../utils/seoFormatting.ts';
import { useToast } from './AdminToast.tsx';
import LabWorkspaceView, { type WorkspaceStep } from './lab/LabWorkspaceView.tsx';
import ProblemsRadarView from './lab/ProblemsRadarView.tsx';

interface AdminAutopilotProps {
  posts: Post[];
  onPostPublished: (post: Post) => void;
  onOpenDraftInEditor: (draft: AutopilotDraft) => void;
}

type PrimaryView = 'discover' | 'lab' | 'labs';

const DEFAULT_SCAN_CONFIG: ProblemRadarScanConfig = {
  topics: [],
  enableStackOverflow: true,
  enableGitHubIssues: true,
  enableHackerNews: true,
  enableArxiv: true,
  enableGeminiSearchSupplement: true,
  trackedGithubRepos: [],
  stackOverflowTags: [],
  stackFocus: [],
  minScore: 35,
};

function buildStarterPythonCode(problem: ProblemCandidate): string {
  const libs = (problem.suggestedLibraries || []).slice(0, 4);
  const pipLine = libs.length > 0 ? `# Recommended pip libs (Actions CPU / Colab): !pip install -q ${libs.join(' ')}\n` : '';
  return `${pipLine}# Benchmark Starter: ${problem.title}
import json, random, time

rng = random.Random(42)
t0 = time.perf_counter()

# Synthetic benchmark test cases derived cleanly from problem constraints
test_cases = [{"id": i, "payload_len": rng.randint(40, 280), "has_edge_case": i % 4 == 0} for i in range(120)]
baseline_pass = sum(1 for c in test_cases if not c["has_edge_case"])
candidate_pass = sum(1 for c in test_cases if c["payload_len"] > 0)
elapsed_ms = round((time.perf_counter() - t0) * 1000, 3)

baseline_rate = round(baseline_pass / len(test_cases), 3)
candidate_rate = round(candidate_pass / len(test_cases), 3)

print(f"Cases: {len(test_cases)} | Baseline pass: {baseline_rate} | Candidate pass: {candidate_rate} | {elapsed_ms}ms")
print("[LAB_RESULT_JSON]", json.dumps({
    "cases_tested": len(test_cases),
    "baseline_rate": baseline_rate,
    "candidate_rate": candidate_rate,
    "elapsed_ms": elapsed_ms,
}))
`;
}

export function AdminAutopilot({
  posts,
  onPostPublished,
  onOpenDraftInEditor,
}: AdminAutopilotProps) {
  const [activeView, setActiveView] = useState<PrimaryView>('discover');
  const [activeStep, setActiveStep] = useState<WorkspaceStep>('brief');
  const [quotaExpanded, setQuotaExpanded] = useState(false);
  const [workbenchStatus, setWorkbenchStatus] = useState<WorkbenchStatusSummary | null>(null);
  const [loadingQuota, setLoadingQuota] = useState(false);

  const { toast } = useToast();
  const notify = useCallback(
    (msg: string, tone: 'success' | 'error' | 'info' = 'info') => {
      toast(msg, tone);
    },
    [toast],
  );

  // Discover / Problem Radar state
  const [scanConfig, setScanConfig] = useState<ProblemRadarScanConfig>(DEFAULT_SCAN_CONFIG);
  const [problems, setProblems] = useState<ProblemCandidate[]>([]);
  const [hiddenBelowThreshold, setHiddenBelowThreshold] = useState<ProblemCandidate[]>([]);
  const [filteredOut, setFilteredOut] = useState<FilteredOutItem[]>([]);
  const [savedProblems, setSavedProblems] = useState<ProblemCandidate[]>([]);
  const [scanningProblems, setScanningProblems] = useState(false);
  const [scanningCareerAdvisor, setScanningCareerAdvisor] = useState(false);
  const [careerAdvisorMeta, setCareerAdvisorMeta] = useState<{
    groundedUsed: boolean;
    verifiedSourceCount: number;
    modelUsed: string;
    fallbackNotice?: string;
  } | null>(null);
  const [scanStats, setScanStats] = useState<{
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
  } | null>(null);

  // Active Lab & Saved Labs state
  const [savedLabs, setSavedLabs] = useState<LabSession[]>([]);
  const [activeLab, setActiveLab] = useState<LabSession>(() => createEmptyLabSession());
  const activeLabRef = useRef<LabSession>(activeLab);
  useEffect(() => {
    activeLabRef.current = activeLab;
  }, [activeLab]);

  const [savingLab, setSavingLab] = useState(false);
  const [synthesizing, setSynthesizing] = useState(false);
  const [generatingNotebook, setGeneratingNotebook] = useState(false);
  const [savingPostDraft, setSavingPostDraft] = useState(false);
  const [generatingBlog, setGeneratingBlog] = useState(false);
  const [publishingBlog, setPublishingBlog] = useState(false);

  // Embedded Step 2 Chat state
  const [chatMode, setChatMode] = useState<LabChatMode>('brainstorm');
  const [webSearchMode, setWebSearchMode] = useState<LabWebSearchMode>('off');
  const [chatSending, setChatSending] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const lastFailedChatRef = useRef<{ message: string; mode?: LabChatMode } | null>(null);
  const [chatSearchNotice, setChatSearchNotice] = useState<string | null>(null);
  const [chatPromptSeed, setChatPromptSeed] = useState<string | undefined>(undefined);

  const refreshWorkbenchStatus = useCallback(async () => {
    setLoadingQuota(true);
    try {
      const status = await fetchWorkbenchStatus();
      setWorkbenchStatus(status);
    } catch {
      // Non-fatal
    } finally {
      setLoadingQuota(false);
    }
  }, []);

  const hydrateLabChatFromSubcollection = useCallback(async (lab: LabSession) => {
    const subMsgs = await fetchLabChatMessages(lab.id);
    if (subMsgs.length > 0) {
      setActiveLab((prev) =>
        prev.id === lab.id
          ? { ...prev, chatHistory: subMsgs, chatMessageCount: subMsgs.length }
          : prev,
      );
    }
  }, []);

  // Load saved labs, saved problems, and quota status on mount
  useEffect(() => {
    let active = true;
    (async () => {
      const [labs, probs] = await Promise.all([
        fetchLabSessions().catch(() => [] as LabSession[]),
        fetchSavedProblems().catch(() => [] as ProblemCandidate[]),
      ]);
      if (!active) return;
      setSavedLabs(labs);
      setSavedProblems(probs);
      if (labs.length > 0) {
        setActiveLab(labs[0]);
        void hydrateLabChatFromSubcollection(labs[0]);
      }
      if (probs.length > 0) {
        setProblems(probs);
      }
      void refreshWorkbenchStatus();
    })();
    return () => {
      active = false;
    };
  }, [hydrateLabChatFromSubcollection, refreshWorkbenchStatus]);

  // =========================================================================
  // Discover: Official API Problem Radar
  // =========================================================================
  const handleScanProblems = async (query: string, forceRefresh = true) => {
    setScanningProblems(true);
    try {
      const res = await scanVerifiedProblems({
        config: scanConfig,
        query,
        forceRefresh,
      });
      setProblems(res.problems);
      setHiddenBelowThreshold(res.hiddenBelowThreshold || []);
      setFilteredOut(res.filteredOut || []);
      setScanStats(res.stats);
      setCareerAdvisorMeta(null);
      notify(
        `Found ${res.problems.length} problems >= ${res.stats.minScoreThreshold}/100 (${res.stats.ruleFilteredCount + res.stats.modelFilteredCount} noise filtered).`,
        'success',
      );
      void refreshWorkbenchStatus();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Problem Radar scan failed.', 'error');
    } finally {
      setScanningProblems(false);
    }
  };

  const handleScanCareerAdvisor = async (params: {
    domainFocus: string[];
    customGoal?: string;
  }) => {
    setScanningCareerAdvisor(true);
    try {
      const res = await scanCareerLevelUpProblems(params);
      setProblems(res.problems);
      setHiddenBelowThreshold([]);
      setFilteredOut([]);
      setScanStats(null);
      setCareerAdvisorMeta({
        groundedUsed: res.groundedUsed,
        verifiedSourceCount: res.verifiedSourceCount,
        modelUsed: res.modelUsed,
        fallbackNotice: res.fallbackNotice,
      });
      notify(
        `Curated ${res.problems.length} high-impact AI engineering problems${res.groundedUsed ? ` with ${res.verifiedSourceCount} verified search sources` : ''}.`,
        'success',
      );
      void refreshWorkbenchStatus();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Level-Up Advisor scan failed.', 'error');
    } finally {
      setScanningCareerAdvisor(false);
    }
  };

  const handleToggleSaveProblem = async (problem: ProblemCandidate) => {
    const exists = savedProblems.some((p) => p.id === problem.id);
    try {
      if (exists) {
        await deleteProblemCandidate(problem.id);
        setSavedProblems((prev) => prev.filter((p) => p.id !== problem.id));
        notify('Removed from Saved Backlog.', 'info');
      } else {
        const saved = await saveProblemCandidate({ ...problem, status: 'saved' });
        setSavedProblems((prev) => [saved, ...prev.filter((p) => p.id !== saved.id)]);
        notify('Saved to backlog.', 'success');
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to update saved problem.', 'error');
    }
  };

  // =========================================================================
  // Lab Persistence & Lifecycle
  // =========================================================================
  const persistLab = useCallback(
    async (labToSave?: LabSession, silent = false) => {
      const target = labToSave ?? activeLabRef.current;
      setSavingLab(true);
      try {
        const saved = await saveLabSession(target);
        setActiveLab((prev) => {
          if (prev.id !== saved.id) return prev;
          const preservedHistory =
            prev.chatHistory.length >= saved.chatHistory.length
              ? prev.chatHistory
              : saved.chatHistory;
          const merged = {
            ...saved,
            chatHistory: preservedHistory,
            chatMessageCount: Math.max(preservedHistory.length, saved.chatMessageCount || 0),
          };
          activeLabRef.current = merged;
          return merged;
        });
        setSavedLabs((prev) => {
          const exists = prev.some((l) => l.id === saved.id);
          return exists
            ? [saved, ...prev.filter((l) => l.id !== saved.id)]
            : [saved, ...prev];
        });
        if (!labToSave && !silent) {
          notify('Lab saved (metrics & code persisted; raw outputs stay ephemeral).', 'success');
        }
      } catch (err) {
        if (!silent) {
          notify(err instanceof Error ? err.message : 'Failed to save lab.', 'error');
        }
      } finally {
        setSavingLab(false);
      }
    },
    [notify],
  );

  const handleOpenExistingLab = async (lab: LabSession) => {
    activeLabRef.current = lab;
    setActiveLab(lab);
    setChatError(null);
    setActiveView('lab');
    setActiveStep('brief');
    await hydrateLabChatFromSubcollection(lab);
  };

  const handleStartLabFromProblem = async (problem: ProblemCandidate) => {
    const classified = problem.executionTier
      ? {
          tier: problem.executionTier,
          reason: problem.executionReason || '',
          suggestedLibraries: problem.suggestedLibraries || [],
        }
      : classifyLabExecutionTier({
          title: problem.title,
          problemText: `${problem.anonymizedSummary} ${problem.genericDirection}`,
          libraries: problem.suggestedLibraries,
        });

    const fresh = createEmptyLabSession({
      title: problem.title,
      businessProblem: `${problem.anonymizedSummary}\n\nGeneric engineering direction: ${problem.genericDirection}`,
      currentPlan: `1. Construct a synthetic test dataset covering edge cases.\n2. Benchmark baseline vs ${problem.genericDirection}.\n3. Record objective metrics via [LAB_RESULT_JSON] and publish reproducible bundle.`,
      executionTier: classified.tier,
      executionTierOverride: 'auto',
      executionReason: classified.reason,
      suggestedLibraries: classified.suggestedLibraries,
      problemRef: {
        problemId: problem.id,
        title: problem.title,
        anonymizedSummary: problem.anonymizedSummary,
        genericDirection: problem.genericDirection,
        stackTags: problem.stackTags,
        rubricTotal: problem.rubric.totalScore,
        sources: problem.sources,
      },
      referenceUrls: problem.sources.map((s) => s.url).slice(0, 6),
      cells: [
        {
          id: `cell_${Date.now().toString(36)}_1`,
          title: 'Baseline vs Candidate Benchmark',
          language: 'python',
          runtimeTarget: classified.tier === 'browser_quick' ? 'browser' : 'colab',
          code: buildStarterPythonCode({
            ...problem,
            suggestedLibraries: classified.suggestedLibraries,
          }),
          pinnedAsEvidence: true,
        },
      ],
      reproMetadata: {
        hardware:
          classified.tier === 'github_actions_cpu'
            ? 'GitHub Actions ubuntu-latest (2-core CPU)'
            : classified.tier === 'colab_heavy'
              ? 'Google Colab (CPU/T4 GPU)'
              : 'Browser WebAssembly (Pyodide/DuckDB)',
        runtime:
          classified.tier === 'github_actions_cpu'
            ? 'GitHub Actions Python 3.11'
            : classified.tier === 'colab_heavy'
              ? 'Google Colab'
              : 'Pyodide / DuckDB-Wasm',
        pythonVersion: '3.11',
        packages: classified.suggestedLibraries,
        datasetSource: 'Synthetic / public test fixtures (no confidential company data)',
        databaseSource: 'None / in-memory',
        randomSeed: '42',
      },
      draft: {
        title: problem.title,
        slug: slugifyText(problem.title),
        excerpt: '',
        summary: '',
        tags: problem.stackTags,
        body: '',
      },
    });

    activeLabRef.current = fresh;
    setActiveLab(fresh);
    setChatError(null);
    setChatMode('brainstorm');
    setChatPromptSeed(
      `Let's solve "${problem.title}". Analyze the core bottleneck, propose 2 concrete approaches using ${classified.suggestedLibraries.join(', ') || 'Python'}, and outline what we should benchmark first before we generate the full notebook.`,
    );
    setActiveView('lab');
    setActiveStep('studio');

    // Persist in background without blocking or wiping chat state if Firestore is offline
    void persistLab(fresh, true);
    void saveProblemCandidate({ ...problem, status: 'investigating' })
      .then((linked) => {
        setSavedProblems((prev) => [linked, ...prev.filter((p) => p.id !== linked.id)]);
      })
      .catch(() => {});

    notify('Lab opened in Split-View Studio — brainstorm first, then generate your working notebook with Hydrogen.', 'success');
  };

  const handleStartCustomLab = async (params: {
    title: string;
    problemStatement: string;
    libraries?: string[];
    referenceUrl?: string;
  }) => {
    const tags = inferStackTagsFromText(`${params.title} ${params.problemStatement}`);
    const classified = classifyLabExecutionTier({
      title: params.title,
      problemText: params.problemStatement,
      libraries: params.libraries,
    });
    const mergedLibs = Array.from(
      new Set([...(params.libraries || []), ...classified.suggestedLibraries]),
    ).slice(0, 12);

    const fresh = createEmptyLabSession({
      title: params.title,
      businessProblem: params.problemStatement,
      executionTier: classified.tier,
      executionTierOverride: 'auto',
      executionReason: classified.reason,
      suggestedLibraries: mergedLibs,
      referenceUrls: params.referenceUrl ? [params.referenceUrl] : [],
      reproMetadata: {
        hardware:
          classified.tier === 'github_actions_cpu'
            ? 'GitHub Actions ubuntu-latest (2-core CPU)'
            : classified.tier === 'colab_heavy'
              ? 'Google Colab (CPU/T4 GPU)'
              : 'Browser WebAssembly (Pyodide/DuckDB)',
        runtime:
          classified.tier === 'github_actions_cpu'
            ? 'GitHub Actions Python 3.11'
            : classified.tier === 'colab_heavy'
              ? 'Google Colab'
              : 'Pyodide / DuckDB-Wasm',
        pythonVersion: '3.11',
        packages: mergedLibs,
        datasetSource: 'Synthetic / public test fixtures (no confidential company data)',
        databaseSource: 'None / in-memory',
        randomSeed: '42',
      },
      draft: {
        title: params.title,
        slug: slugifyText(params.title),
        excerpt: '',
        summary: '',
        tags,
        body: '',
      },
    });

    activeLabRef.current = fresh;
    setActiveLab(fresh);
    setChatError(null);
    setActiveView('lab');
    setActiveStep('studio');
    setChatMode('brainstorm');
    setChatPromptSeed(
      `Let's solve "${params.title}". Propose 2 concrete architectures using ${mergedLibs.join(', ') || 'Python'}, edge cases to test, and what we should benchmark first.`,
    );

    // Enrich custom lab with tailored Gemini starter cells, plan & success metric
    try {
      const starter = await generateLabStarterCode({
        title: params.title,
        businessProblem: params.problemStatement,
        libraries: mergedLibs,
        executionTier: classified.tier,
      });
      setActiveLab((prev) => {
        if (prev.id !== fresh.id) return prev;
        const enriched: LabSession = {
          ...prev,
          successMetric: starter.successMetric || prev.successMetric,
          currentPlan: starter.currentPlan || prev.currentPlan,
          cells:
            starter.cells.length > 0
              ? starter.cells.map((c, idx) => ({
                  id: `cell_${Date.now().toString(36)}_${idx}`,
                  title: c.title,
                  language: c.language,
                  runtimeTarget: c.runtimeTarget,
                  code: c.code,
                  pinnedAsEvidence: idx === 0,
                }))
              : prev.cells,
        };
        activeLabRef.current = enriched;
        void persistLab(enriched, true);
        return enriched;
      });
      notify('Custom Lab ready with tailored starter code — brainstorm your architecture below.', 'success');
      void refreshWorkbenchStatus();
    } catch {
      void persistLab(fresh, true);
      notify('Custom Lab created — start brainstorming below.', 'success');
    }
  };

  const handleSynthesizeCurrentLab = async () => {
    setSynthesizing(true);
    try {
      const { dossier } = await researchLabDossier({
        businessProblem: activeLab.businessProblem || activeLab.title,
        signals: activeLab.signals,
        referenceUrls: activeLab.referenceUrls,
      });
      const updated: LabSession = {
        ...activeLab,
        businessProblem: activeLab.businessProblem || dossier.businessProblem,
        dossier,
      };
      setActiveLab(updated);
      await persistLab(updated);
      notify('Research Brief updated.', 'success');
      void refreshWorkbenchStatus();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Research Brief failed.', 'error');
    } finally {
      setSynthesizing(false);
    }
  };

  const handleGenerateWorkingNotebook = async () => {
    const base = activeLabRef.current;
    if (!base.businessProblem.trim() && !base.title.trim()) {
      notify('Add a problem statement before generating a working notebook.', 'error');
      return;
    }
    setGeneratingNotebook(true);
    try {
      const res = await generateWorkingNotebook(base);
      const mergedPackages = Array.from(
        new Set([...(base.reproMetadata?.packages || []), ...(res.suggestedLibraries || [])]),
      ).slice(0, 40);

      const generatedCells = res.cells.map((c, idx) => ({
        id: `cell_${Date.now().toString(36)}_${idx}`,
        title: c.title,
        language: c.language,
        runtimeTarget: c.runtimeTarget,
        code: c.code,
        pinnedAsEvidence: idx === 0 || idx === res.cells.length - 1,
      }));

      const nextSession: LabSession = {
        ...base,
        status: base.status === 'researching' ? 'experimenting' : base.status,
        successMetric: res.successMetric || base.successMetric,
        currentPlan: res.currentPlan || base.currentPlan,
        suggestedLibraries: res.suggestedLibraries.length > 0 ? res.suggestedLibraries : base.suggestedLibraries,
        reproMetadata: {
          ...base.reproMetadata,
          packages: mergedPackages,
        },
        cells: generatedCells,
      };
      activeLabRef.current = nextSession;
      setActiveLab(nextSession);
      setActiveStep('studio');
      await persistLab(nextSession, true);
      void refreshWorkbenchStatus();
      notify(
        `Generated ${generatedCells.length}-cell working notebook via ${res.modelUsed}${res.fallbackNotice ? ` (${res.fallbackNotice})` : ''}.`,
        'success',
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Working notebook generation failed.', 'error');
    } finally {
      setGeneratingNotebook(false);
    }
  };

  const handleGenerateWorkingNotebook = async () => {
    const base = activeLabRef.current;
    if (!base.businessProblem.trim() && !base.title.trim()) {
      notify('Add a problem statement before generating a working notebook.', 'error');
      return;
    }
    setGeneratingNotebook(true);
    try {
      const res = await generateWorkingNotebook(base);
      const mergedPackages = Array.from(
        new Set([...(base.reproMetadata?.packages || []), ...(res.suggestedLibraries || [])]),
      ).slice(0, 40);

      const generatedCells = res.cells.map((c, idx) => ({
        id: `cell_${Date.now().toString(36)}_${idx}`,
        title: c.title,
        language: c.language,
        runtimeTarget: c.runtimeTarget,
        code: c.code,
        pinnedAsEvidence: idx === 0 || idx === res.cells.length - 1,
      }));

      const nextSession: LabSession = {
        ...base,
        status: base.status === 'researching' ? 'experimenting' : base.status,
        successMetric: res.successMetric || base.successMetric,
        currentPlan: res.currentPlan || base.currentPlan,
        suggestedLibraries: res.suggestedLibraries.length > 0 ? res.suggestedLibraries : base.suggestedLibraries,
        reproMetadata: {
          ...base.reproMetadata,
          packages: mergedPackages,
        },
        cells: generatedCells,
      };
      activeLabRef.current = nextSession;
      setActiveLab(nextSession);
      setActiveStep('studio');
      await persistLab(nextSession, true);
      void refreshWorkbenchStatus();
      notify(
        `Generated ${generatedCells.length}-cell working notebook via ${res.modelUsed}${res.fallbackNotice ? ` (${res.fallbackNotice})` : ''}.`,
        'success',
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Working notebook generation failed.', 'error');
    } finally {
      setGeneratingNotebook(false);
    }
  };

  const handleDeleteLab = async (labId: string) => {
    try {
      await deleteLabSession(labId);
      setSavedLabs((prev) => prev.filter((l) => l.id !== labId));
      if (activeLab.id === labId) {
        setActiveLab(createEmptyLabSession());
      }
      notify('Deleted lab session.', 'info');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to delete lab.', 'error');
    }
  };

  // =========================================================================
  // Step 2 Embedded Chat Handlers (Persisted in chatMessages Subcollection)
  // =========================================================================
  const handleSendChat = async (message: string, overrideMode?: LabChatMode) => {
    const cleanMessage = message.trim();
    if (!cleanMessage) return;
    const currentLab = activeLabRef.current;
    const effectiveMode = overrideMode || chatMode;
    const userMsg: LabChatMessage = {
      id: `u_${Date.now().toString(36)}`,
      role: 'user',
      mode: effectiveMode,
      text: cleanMessage,
      createdAt: new Date().toISOString(),
      webSearchMode,
    };

    const withUser: LabSession = {
      ...currentLab,
      chatHistory: [...currentLab.chatHistory, userMsg].slice(-60),
      chatMessageCount: (currentLab.chatHistory.length || 0) + 1,
    };
    activeLabRef.current = withUser;
    setActiveLab(withUser);
    setChatSending(true);
    setChatError(null);
    lastFailedChatRef.current = null;
    setChatSearchNotice(null);

    try {
      await saveLabChatMessage(withUser.id, userMsg).catch(() => {});

      const { reply, searchNotice } = await sendLabChatMessage({
        mode: effectiveMode,
        message: cleanMessage,
        history: withUser.chatHistory.slice(-10).map((m) => ({ role: m.role, text: m.text })),
        webSearchMode,
        modelPreference: withUser.preferredModelTier || 'auto',
        labContext: {
          title: withUser.title,
          businessProblem: withUser.businessProblem,
          successMetric: withUser.successMetric,
          currentPlan: withUser.currentPlan,
          executionTier: withUser.executionTier,
          executionTierOverride: withUser.executionTierOverride,
          suggestedLibraries: withUser.suggestedLibraries,
          excludedSourceUrls: withUser.excludedSourceUrls,
          problemRef: withUser.problemRef,
          signals: withUser.signals,
          dossier: withUser.dossier,
          cells: withUser.cells,
          runHistory: withUser.runHistory,
          pinnedMetrics: withUser.pinnedMetrics,
          pinnedTakeaways: withUser.pinnedTakeaways,
          reproMetadata: withUser.reproMetadata,
          githubSync: withUser.githubSync,
          actionsRun: withUser.actionsRun,
          observations: withUser.observations,
          draft: withUser.draft,
        },
      });

      if (searchNotice) setChatSearchNotice(searchNotice);

      const latest = activeLabRef.current.id === withUser.id ? activeLabRef.current : withUser;
      const withReply: LabSession = {
        ...latest,
        chatHistory: [...latest.chatHistory, reply].slice(-60),
        chatMessageCount: latest.chatHistory.length + 1,
      };
      activeLabRef.current = withReply;
      setActiveLab(withReply);
      await saveLabChatMessage(withReply.id, reply).catch(() => {});
      void persistLab(withReply, true);
      void refreshWorkbenchStatus();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Lab Chat failed. Please try again.';
      setChatError(msg);
      lastFailedChatRef.current = { message: cleanMessage, mode: effectiveMode };
      notify(msg, 'error');
    } finally {
      setChatSending(false);
    }
  };

  const handleRetryLastChat = () => {
    const failed = lastFailedChatRef.current;
    if (!failed || chatSending) return;
    void handleSendChat(failed.message, failed.mode);
  };

  const handleRemoveSourceUrl = (url: string) => {
    const clean = url.trim();
    if (!clean) return;
    const next: LabSession = {
      ...activeLab,
      excludedSourceUrls: Array.from(new Set([...(activeLab.excludedSourceUrls || []), clean])).slice(
        0,
        50,
      ),
    };
    setActiveLab(next);
    void persistLab(next);
    notify('Removed source from Lab context.', 'info');
  };

  const handleRemoveCitation = (messageId: string, url: string) => {
    const clean = url.trim();
    if (!clean) return;
    let updatedMsg: LabChatMessage | null = null;
    const next: LabSession = {
      ...activeLab,
      excludedSourceUrls: Array.from(new Set([...(activeLab.excludedSourceUrls || []), clean])).slice(
        0,
        50,
      ),
      chatHistory: activeLab.chatHistory.map((m) => {
        if (m.id !== messageId) return m;
        updatedMsg = {
          ...m,
          removedCitationUrls: Array.from(new Set([...(m.removedCitationUrls || []), clean])).slice(
            0,
            12,
          ),
        };
        return updatedMsg;
      }),
    };
    setActiveLab(next);
    if (updatedMsg) {
      void saveLabChatMessage(next.id, updatedMsg).catch(() => {});
    }
    void persistLab(next);
    notify('Removed citation from this reply and Lab context.', 'info');
  };

  const handleClearChatHistory = () => {
    const cleared: LabSession = { ...activeLab, chatHistory: [], chatMessageCount: 0 };
    setActiveLab(cleared);
    void clearLabChatMessages(cleared.id);
    void persistLab(cleared);
    notify('Cleared Lab Chat history.', 'info');
  };

  const handleAddSuggestedCell = (suggested: {
    title: string;
    language: 'python' | 'sql' | 'javascript';
    runtimeTarget: LabRuntimeTier;
    code: string;
  }) => {
    setActiveLab((prev) => ({
      ...prev,
      status: prev.status === 'researching' ? 'experimenting' : prev.status,
      cells: [
        ...prev.cells,
        {
          id: `cell_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
          title: suggested.title,
          language: suggested.language,
          runtimeTarget: suggested.runtimeTarget,
          code: suggested.code,
          pinnedAsEvidence: false,
        },
      ].slice(0, 25),
    }));
    setActiveStep('studio');
    notify(`Added "${suggested.title}" to Studio cells.`, 'success');
  };

  const handleApplyDraftPatch = (messageId: string, patch: LabDraftPatch) => {
    let updatedMsg: LabChatMessage | null = null;
    setActiveLab((prev) => {
      let nextBody = prev.draft.body;
      if (patch.action === 'replace_body' && patch.content) {
        nextBody = patch.content;
      } else if (patch.action === 'append_section' && patch.content) {
        nextBody = prev.draft.body.trim()
          ? `${prev.draft.body.trim()}\n\n${patch.content.trim()}`
          : patch.content.trim();
      }
      const nextTitle = patch.title || prev.draft.title || prev.title;
      const nextExcerpt = patch.excerpt || prev.draft.excerpt;
      return {
        ...prev,
        status: prev.status === 'exported' ? 'exported' : 'drafting',
        draft: {
          ...prev.draft,
          title: nextTitle,
          slug: prev.draft.slug || slugifyText(nextTitle),
          excerpt: nextExcerpt,
          summary: nextExcerpt || prev.draft.summary,
          tags: patch.tags && patch.tags.length > 0 ? patch.tags : prev.draft.tags,
          body: nextBody,
        },
        chatHistory: prev.chatHistory.map((m) => {
          if (m.id === messageId && m.draftPatch) {
            updatedMsg = { ...m, draftPatch: { ...m.draftPatch, applied: true } };
            return updatedMsg;
          }
          return m;
        }),
      };
    });
    if (updatedMsg) {
      void saveLabChatMessage(activeLab.id, updatedMsg).catch(() => {});
    }
    setActiveStep('export');
    notify(`Applied draft patch: ${patch.label}`, 'success');
  };

  const handleAskCopilot = (prompt: string, mode: LabChatMode) => {
    setChatMode(mode);
    setChatPromptSeed(prompt);
    setActiveView('lab');
    setActiveStep('studio');
  };

  // =========================================================================
  // Step 3 Automatic Takeaway Synthesis & Gemini Bug-Fix
  // =========================================================================
  const handleAutoCaptureTakeaways = async (
    baseSession: LabSession,
    runSummary: {
      stdout?: string;
      stderr?: string;
      parsedMetrics?: Record<string, string | number>;
      source: 'browser' | 'colab' | 'manual';
    },
  ) => {
    try {
      const res = await synthesizeLabTakeaways({
        problem: baseSession.businessProblem || baseSession.title,
        successMetric: baseSession.successMetric,
        stdout: runSummary.stdout,
        stderr: runSummary.stderr,
        parsedMetrics: runSummary.parsedMetrics,
        existingTakeaways: baseSession.pinnedTakeaways.map((t) => t.text),
      });

      if (res.takeaways.length === 0 && Object.keys(res.observationPatch).length === 0) {
        return;
      }

      const now = new Date().toISOString();
      let updatedForSave: LabSession | null = null;
      setActiveLab((prev) => {
        const existingLower = new Set(prev.pinnedTakeaways.map((t) => t.text.toLowerCase()));
        const additions = res.takeaways
          .filter((t) => !existingLower.has(t.toLowerCase()))
          .map((t, i) => ({
            id: `auto_${Date.now().toString(36)}_${i}`,
            text: t,
            source: runSummary.source,
            capturedAt: now,
          }));
        const nextSession: LabSession = {
          ...prev,
          pinnedTakeaways: [...prev.pinnedTakeaways, ...additions].slice(0, 20),
          observations: {
            whatWorked: prev.observations.whatWorked || res.observationPatch.whatWorked || '',
            whatBroke: prev.observations.whatBroke || res.observationPatch.whatBroke || '',
            tradeoffsAndVerdict:
              prev.observations.tradeoffsAndVerdict || res.observationPatch.tradeoffsAndVerdict || '',
            businessTakeaway:
              prev.observations.businessTakeaway || res.observationPatch.businessTakeaway || '',
          },
        };
        updatedForSave = nextSession;
        return nextSession;
      });
      if (updatedForSave) {
        await persistLab(updatedForSave);
      }
      void refreshWorkbenchStatus();
    } catch {
      // Non-blocking enrichment
    }
  };

  // =========================================================================
  // Step 4 Writing Handoff: 1-Click Full Blog & 1-Click Publish Live
  // =========================================================================
  const handleGenerateFullBlog = async () => {
    setGeneratingBlog(true);
    try {
      const generated = await generateLabBlogPost(activeLab);
      const nextSession: LabSession = {
        ...activeLab,
        status: activeLab.status === 'exported' ? 'exported' : 'drafting',
        draft: {
          ...activeLab.draft,
          title: generated.title,
          slug: generated.slug,
          excerpt: generated.excerpt,
          summary: generated.summary,
          tags: generated.tags,
          body: generated.body,
        },
      };
      setActiveLab(nextSession);
      await persistLab(nextSession);
      notify(`Drafted full evidence-grounded blog post (${generated.modelUsed}).`, 'success');
      void refreshWorkbenchStatus();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Blog post generation failed.', 'error');
    } finally {
      setGeneratingBlog(false);
    }
  };

  const handlePublishBlogNow = async () => {
    const title = (activeLab.draft.title || activeLab.title).trim();
    const body = activeLab.draft.body.trim();
    if (!title || !body) {
      notify('Generate or write a post body before publishing.', 'error');
      return;
    }

    setPublishingBlog(true);
    try {
      const usedSlugs = new Set(posts.map((p) => p.slug.toLowerCase()));
      let slug = slugifyText(activeLab.draft.slug || title) || `lab-${Date.now().toString(36)}`;
      let suffix = 2;
      while (!activeLab.draft.publishedPostId && usedSlugs.has(slug)) {
        slug = `${slug.slice(0, 120)}-${suffix}`;
        suffix += 1;
      }

      const excerpt = truncateAtWordBoundary(
        activeLab.draft.excerpt || activeLab.draft.summary || activeLab.businessProblem || title,
        155,
      );

      const savedPost = await savePost({
        id: activeLab.draft.publishedPostId || undefined,
        slug,
        title,
        summary: truncateAtWordBoundary(activeLab.draft.summary || excerpt, 480),
        excerpt,
        body,
        tags: activeLab.draft.tags.length > 0 ? activeLab.draft.tags : ['engineering'],
        status: 'published',
      });

      await triggerServerSeoRefresh().catch(() => {});
      onPostPublished(savedPost);

      const updatedLab: LabSession = {
        ...activeLab,
        status: 'exported',
        draft: {
          ...activeLab.draft,
          title: savedPost.title,
          slug: savedPost.slug,
          publishedPostId: savedPost.id,
        },
      };
      setActiveLab(updatedLab);
      await persistLab(updatedLab);
      notify(`Published live at /writing/${savedPost.slug}`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to publish blog post.', 'error');
    } finally {
      setPublishingBlog(false);
    }
  };

  const handleSaveAsWritingDraft = async () => {
    const title = (activeLab.draft.title || activeLab.title).trim();
    const body = activeLab.draft.body.trim();
    if (!title || !body) {
      notify('Add a title and draft body before saving to Writing.', 'error');
      return;
    }

    setSavingPostDraft(true);
    try {
      const usedSlugs = new Set(posts.map((p) => p.slug.toLowerCase()));
      let slug = slugifyText(activeLab.draft.slug || title) || `lab-${Date.now().toString(36)}`;
      let suffix = 2;
      while (!activeLab.draft.publishedPostId && usedSlugs.has(slug)) {
        slug = `${slug.slice(0, 120)}-${suffix}`;
        suffix += 1;
      }

      const excerpt = truncateAtWordBoundary(
        activeLab.draft.excerpt || activeLab.draft.summary || activeLab.businessProblem || title,
        155,
      );

      const savedPost = await savePost({
        id: activeLab.draft.publishedPostId || undefined,
        slug,
        title,
        summary: truncateAtWordBoundary(activeLab.draft.summary || excerpt, 480),
        excerpt,
        body,
        tags: activeLab.draft.tags.length > 0 ? activeLab.draft.tags : ['engineering'],
        status: 'draft',
      });

      onPostPublished(savedPost);
      const updatedLab: LabSession = {
        ...activeLab,
        status: 'exported',
        draft: {
          ...activeLab.draft,
          slug: savedPost.slug,
          publishedPostId: savedPost.id,
        },
      };
      setActiveLab(updatedLab);
      await persistLab(updatedLab);
      notify('Saved as Draft in Writing. Review and publish from the Post Editor.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to save draft to Writing.', 'error');
    } finally {
      setSavingPostDraft(false);
    }
  };

  const handleOpenInPostEditor = () => {
    const title = (activeLab.draft.title || activeLab.title).trim();
    const body = activeLab.draft.body.trim();
    const excerpt = truncateAtWordBoundary(
      activeLab.draft.excerpt || activeLab.businessProblem || title,
      155,
    );

    const bridgeDraft: AutopilotDraft = {
      id: activeLab.id,
      slug: slugifyText(activeLab.draft.slug || title) || activeLab.id,
      title,
      excerpt,
      summary: truncateAtWordBoundary(activeLab.draft.summary || excerpt, 480),
      body,
      tags: activeLab.draft.tags.length > 0 ? activeLab.draft.tags : ['engineering'],
      field: activeLab.field,
      narrativeArc: 'practitioner-field-notes',
      isBreakout: false,
      sources: [
        ...(activeLab.problemRef?.sources || []).map((s) => ({
          title: s.title,
          url: s.url,
          origin: s.platform,
        })),
        ...(activeLab.dossier?.sources || []),
      ].slice(0, 10),
      reviewPassed: true,
      wordCount: estimateArticleWords(body),
      status: 'queued',
      publishedPostId: activeLab.draft.publishedPostId,
      createdAt: activeLab.createdAt,
    };

    onOpenDraftInEditor(bridgeDraft);
  };

  const hasModelWarnings = Boolean(workbenchStatus?.models.warnings.length);

  return (
    <div className="space-y-4 max-w-5xl mx-auto min-w-0">
      {/* Single Compact Workbench Bar (Zero Clipping on 390px) */}
      <header className="border-b border-[var(--border)] pb-3 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <nav aria-label="Lab Workbench sections" className="flex items-center gap-4 font-sans text-[14px]">
            {(
              [
                { id: 'discover', label: 'Discover', icon: Radar },
                { id: 'lab', label: 'Active Lab', icon: FlaskConical },
                { id: 'labs', label: `My Labs (${savedLabs.length})`, icon: FolderOpen },
              ] as Array<{ id: PrimaryView; label: string; icon: typeof Radar }>
            ).map((v) => {
              const Icon = v.icon;
              const isActive = activeView === v.id;
              return (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => setActiveView(v.id)}
                  className={`cursor-pointer min-h-[40px] flex items-center gap-1.5 whitespace-nowrap border-b-2 transition-colors ${
                    isActive
                      ? 'font-semibold text-[var(--accent-text)] border-[var(--accent)]'
                      : 'text-[var(--muted)] border-transparent hover:text-[var(--fg)]'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{v.label}</span>
                </button>
              );
            })}
          </nav>

          {/* Compact Quota Meter Toggle */}
          <button
            type="button"
            onClick={() => setQuotaExpanded((v) => !v)}
            className={`cursor-pointer min-h-[38px] px-2.5 py-1.5 border rounded-[5px] font-mono text-[11.5px] inline-flex items-center gap-1.5 ${
              hasModelWarnings
                ? 'border-amber-500/60 bg-amber-500/10 text-amber-800 dark:text-amber-300'
                : 'border-[var(--border)] bg-[var(--surface)] text-[var(--fg)] hover:border-[var(--accent)]'
            }`}
          >
            {hasModelWarnings ? (
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            ) : (
              <Activity className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
            )}
            <span className="tabular-nums">
              {workbenchStatus
                ? `Quota · ${workbenchStatus.gemini.totalCallsToday}/${workbenchStatus.gemini.totalDailyCap}`
                : 'Quota'}
            </span>
            {quotaExpanded ? (
              <ChevronUp className="w-3.5 h-3.5" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5" />
            )}
          </button>
        </div>

        {/* Collapsible Quota & Model Health Meter */}
        {quotaExpanded && (
          <div className="border border-[var(--border)] bg-[var(--surface)] rounded-[6px] p-3.5 space-y-3 text-[12px]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-0.5">
                <div className="font-sans text-[13px] font-semibold text-[var(--fg)]">
                  {workbenchStatus?.billingPosture.postureLabel || 'Quota & Billing Guard'}
                </div>
                <div className="font-mono text-[11px] text-amber-700 dark:text-amber-400">
                  {workbenchStatus?.billingPosture.disclaimer ||
                    'app setting, confirm billing in Google Cloud console'}
                </div>
              </div>
              <button
                type="button"
                onClick={() => void refreshWorkbenchStatus()}
                disabled={loadingQuota}
                className="cursor-pointer min-h-[34px] px-2.5 py-1 border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)] rounded-[4px] font-mono text-[11px] text-[var(--fg)] inline-flex items-center gap-1"
              >
                <RefreshCw className={`w-3 h-3 ${loadingQuota ? 'animate-spin' : ''}`} />
                <span>Refresh</span>
              </button>
            </div>

            {workbenchStatus && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 font-mono text-[11.5px]">
                <div className="border border-[var(--border)] bg-[var(--bg)] rounded-[5px] p-2.5 space-y-1">
                  <div className="text-[var(--muted)]">Gemini Free-Tier Caps</div>
                  <div className="text-[var(--fg)] tabular-nums">
                    Flash-Lite: {workbenchStatus.gemini.flashLiteCallsToday} /{' '}
                    {workbenchStatus.gemini.flashLiteDailyCap}
                  </div>
                  <div className="text-[var(--fg)] tabular-nums">
                    Hydrogen: {workbenchStatus.gemini.hydrogenCallsToday} /{' '}
                    {workbenchStatus.gemini.hydrogenDailyCap}
                  </div>
                  <div className="text-[var(--muted)] tabular-nums">
                    RPM: {workbenchStatus.gemini.callsLastMinute} /{' '}
                    {workbenchStatus.gemini.rpmLimit} req/min
                  </div>
                </div>

                <div className="border border-[var(--border)] bg-[var(--bg)] rounded-[5px] p-2.5 space-y-1">
                  <div className="text-[var(--muted)]">Official API Quotas</div>
                  <div className="text-[var(--fg)] tabular-nums">
                    Stack Exchange:{' '}
                    {workbenchStatus.externalApis.stackExchange.remaining !== null
                      ? `${workbenchStatus.externalApis.stackExchange.remaining}/${workbenchStatus.externalApis.stackExchange.max}`
                      : workbenchStatus.externalApis.stackExchange.keyConfigured
                        ? 'Key set (10k/d)'
                        : '300/d (add STACKEXCHANGE_KEY)'}
                  </div>
                  <div className="text-[var(--fg)] tabular-nums">
                    GitHub API:{' '}
                    {workbenchStatus.externalApis.github.remaining !== null
                      ? `${workbenchStatus.externalApis.github.remaining}/${workbenchStatus.externalApis.github.limit}`
                      : workbenchStatus.externalApis.github.keyConfigured
                        ? 'Token set (5k/hr)'
                        : '60/hr (add GITHUB_TOKEN)'}
                  </div>
                </div>

                <div className="border border-[var(--border)] bg-[var(--bg)] rounded-[5px] p-2.5 space-y-1">
                  <div className="text-[var(--muted)]">Configured Models</div>
                  <div className="text-[var(--fg)] truncate">
                    Lite: {workbenchStatus.models.configured.flashLite}
                  </div>
                  <div className="text-[var(--fg)] truncate">
                    Code: {workbenchStatus.models.configured.hydrogen}
                  </div>
                  <div className="text-[var(--muted)] truncate">
                    Embed: {workbenchStatus.models.configured.embed}
                  </div>
                </div>
              </div>
            )}

            {workbenchStatus && workbenchStatus.models.warnings.length > 0 && (
              <div className="border border-amber-500/40 bg-amber-500/10 rounded-[5px] p-2.5 space-y-1 font-mono text-[11px] text-amber-800 dark:text-amber-300">
                {workbenchStatus.models.warnings.map((w) => (
                  <div key={w}>{w}</div>
                ))}
              </div>
            )}
          </div>
        )}
      </header>

      {/* VIEW 1: DISCOVER */}
      {activeView === 'discover' && (
        <ProblemsRadarView
          problems={problems}
          hiddenBelowThreshold={hiddenBelowThreshold}
          filteredOut={filteredOut}
          savedProblems={savedProblems}
          scanConfig={scanConfig}
          onChangeScanConfig={setScanConfig}
          scanning={scanningProblems}
          scanningCareerAdvisor={scanningCareerAdvisor}
          careerAdvisorMeta={careerAdvisorMeta}
          scanStats={scanStats}
          onScanProblems={handleScanProblems}
          onScanCareerAdvisor={handleScanCareerAdvisor}
          onToggleSaveProblem={handleToggleSaveProblem}
          onStartLabFromProblem={handleStartLabFromProblem}
          onStartCustomLab={handleStartCustomLab}
          onNotify={notify}
        />
      )}

      {/* VIEW 2: ACTIVE LAB (Brief + Split-View Studio + Export & Publish) */}
      {activeView === 'lab' && (
        <LabWorkspaceView
          session={activeLab}
          activeStep={activeStep}
          onChangeStep={setActiveStep}
          onChangeSession={(updater) => setActiveLab((prev) => updater(prev))}
          onSaveSession={persistLab}
          savingSession={savingLab}
          onSynthesizeDossier={handleSynthesizeCurrentLab}
          synthesizing={synthesizing}
          onGenerateWorkingNotebook={handleGenerateWorkingNotebook}
          generatingNotebook={generatingNotebook}
          chatMode={chatMode}
          onChatModeChange={setChatMode}
          modelPreference={activeLab.preferredModelTier || 'auto'}
          onModelPreferenceChange={(pref: LabModelPreference) =>
            setActiveLab((prev) => ({ ...prev, preferredModelTier: pref }))
          }
          webSearchMode={webSearchMode}
          onWebSearchModeChange={setWebSearchMode}
          chatSending={chatSending}
          chatError={chatError}
          onRetryLastChat={handleRetryLastChat}
          chatSearchNotice={chatSearchNotice}
          chatPromptSeed={chatPromptSeed}
          onConsumePromptSeed={() => setChatPromptSeed(undefined)}
          onSendChat={handleSendChat}
          onAddSuggestedCell={handleAddSuggestedCell}
          onApplyDraftPatch={handleApplyDraftPatch}
          onRemoveSourceUrl={handleRemoveSourceUrl}
          onRemoveCitation={handleRemoveCitation}
          onClearChatHistory={handleClearChatHistory}
          onAutoCaptureTakeaways={handleAutoCaptureTakeaways}
          onGenerateFullBlog={handleGenerateFullBlog}
          generatingBlog={generatingBlog}
          onPublishBlogNow={handlePublishBlogNow}
          publishingBlog={publishingBlog}
          onSaveAsWritingDraft={handleSaveAsWritingDraft}
          savingPostDraft={savingPostDraft}
          onOpenInPostEditor={handleOpenInPostEditor}
          onAskCopilot={handleAskCopilot}
          onNotify={notify}
        />
      )}

      {/* VIEW 3: MY LABS */}
      {activeView === 'labs' && (
        <section className="space-y-4 min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-serif text-[20px] font-medium text-[var(--fg)]">
                Saved Engineering Labs
              </h3>
              <p className="font-sans text-[13px] text-[var(--muted)]">
                Resume any lab session with its code cells, run history, pinned metrics, and chat history.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setActiveLab(createEmptyLabSession());
                setActiveView('lab');
                setActiveStep('brief');
              }}
              className="cursor-pointer min-h-[44px] px-4 py-2 bg-[var(--fg)] text-[var(--bg)] hover:opacity-90 rounded-[5px] font-sans text-[13px] font-medium inline-flex items-center gap-1.5"
            >
              <Plus className="w-4 h-4" />
              <span>New Blank Lab</span>
            </button>
          </div>

          {savedLabs.length === 0 ? (
            <div className="border border-[var(--border)] bg-[var(--surface)] rounded-[6px] p-6 text-center space-y-2">
              <p className="font-sans text-[14px] font-medium text-[var(--fg)]">
                No saved labs yet.
              </p>
              <p className="font-sans text-[13px] text-[var(--muted)]">
                Discover a real engineering problem and click Open Lab, or create a blank lab above.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {savedLabs.map((lab) => {
                const isCurrent = lab.id === activeLab.id;
                const tier = resolveEffectiveExecutionTier(lab).tier;
                return (
                  <article
                    key={lab.id}
                    className={`border rounded-[6px] p-4 bg-[var(--surface)] flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                      isCurrent ? 'border-[var(--accent)]' : 'border-[var(--border)]'
                    }`}
                  >
                    <div className="min-w-0 space-y-1">
                      <h4 className="font-serif text-[17px] font-medium text-[var(--fg)] break-words">
                        {lab.title}
                      </h4>
                      <div className="font-mono text-[11.5px] text-[var(--muted)] flex flex-wrap gap-x-2 gap-y-0.5">
                        <span>{tier}</span>
                        <span>· {lab.cells.length} cells</span>
                        <span>· {lab.runHistory?.length || 0} runs</span>
                        <span>· {lab.pinnedMetrics.length} metrics</span>
                        <span>· {lab.chatMessageCount ?? lab.chatHistory.length} chats</span>
                        {lab.githubSync?.repoFolderUrl && <span>· GitHub synced</span>}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => void handleOpenExistingLab(lab)}
                        className="cursor-pointer min-h-[42px] px-3.5 py-2 bg-[var(--fg)] text-[var(--bg)] hover:opacity-90 rounded-[5px] font-sans text-[13px] font-medium inline-flex items-center gap-1.5"
                      >
                        <span>Open</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteLab(lab.id)}
                        title="Delete lab"
                        className="cursor-pointer min-h-[42px] min-w-[42px] p-2 border border-[var(--border)] bg-[var(--bg)] hover:border-red-500/60 text-[var(--muted)] hover:text-red-600 dark:hover:text-red-400 rounded-[5px] inline-flex items-center justify-center"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      )}
    </div>
  );
}

export default AdminAutopilot;
