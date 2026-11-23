import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronUp,
  Code2,
  Copy,
  ExternalLink,
  FileEdit,
  Globe,
  Layers,
  Loader2,
  Plus,
  RefreshCw,
  Send,
  Sparkles,
  Terminal,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import type {
  LabChatMode,
  LabDraftPatch,
  LabModelPreference,
  LabRuntimeTier,
  LabSession,
  LabWebSearchMode,
} from '../../../types.ts';
import {
  computeContextReadiness,
  resolveEffectiveExecutionTier,
} from '../../../utils/labSafetyAndBundle.ts';
import { MarkdownRenderer } from '../../MarkdownRenderer.tsx';

interface LabChatbotPanelProps {
  session: LabSession;
  mode: LabChatMode;
  onModeChange: (mode: LabChatMode) => void;
  modelPreference: LabModelPreference;
  onModelPreferenceChange: (pref: LabModelPreference) => void;
  webSearchMode: LabWebSearchMode;
  onWebSearchModeChange: (mode: LabWebSearchMode) => void;
  sending: boolean;
  chatError?: string | null;
  onRetryLastMessage?: () => void;
  searchNotice: string | null;
  draftPromptSeed?: string;
  onConsumePromptSeed: () => void;
  onSendMessage: (message: string, overrideMode?: LabChatMode) => Promise<void>;
  onAddSuggestedCell: (cell: {
    title: string;
    language: 'python' | 'sql' | 'javascript';
    runtimeTarget: LabRuntimeTier;
    code: string;
  }) => void;
  onReplaceAllCells?: (cells: Array<{
    title: string;
    language: 'python' | 'sql' | 'javascript';
    runtimeTarget: LabRuntimeTier;
    code: string;
  }>) => void;
  onApplyDraftPatch: (messageId: string, patch: LabDraftPatch) => void;
  onRemoveSourceUrl: (url: string) => void;
  onRemoveCitation: (messageId: string, url: string) => void;
  onClearHistory: () => void;
  onGenerateWorkingNotebook?: () => Promise<void>;
  generatingNotebook?: boolean;
}

function extractCodeBlocksFromMarkdown(text: string): Array<{
  title: string;
  code: string;
  language: 'python' | 'sql' | 'javascript';
  runtimeTarget: LabRuntimeTier;
}> {
  const blocks: Array<{
    title: string;
    code: string;
    language: 'python' | 'sql' | 'javascript';
    runtimeTarget: LabRuntimeTier;
  }> = [];
  const regex = /```(python|py|sql|javascript|js)?\n([\s\S]*?)```/g;
  let match;
  let idx = 1;
  while ((match = regex.exec(text)) !== null) {
    const rawLang = (match[1] || 'python').toLowerCase();
    const lang: 'python' | 'sql' | 'javascript' =
      rawLang === 'sql'
        ? 'sql'
        : rawLang === 'javascript' || rawLang === 'js'
          ? 'javascript'
          : 'python';
    const code = match[2].trim();
    if (code.length > 25) {
      const firstLine = code.split('\n')[0].trim();
      const title =
        firstLine.startsWith('#') || firstLine.startsWith('//')
          ? firstLine.replace(/^[#\s/]+/, '').trim() || `Experiment Cell ${idx}`
          : `Experiment Cell ${idx}`;
      blocks.push({
        title,
        code,
        language: lang,
        runtimeTarget: lang === 'python' ? 'github_actions_cpu' : 'browser_quick',
      });
      idx++;
    }
  }
  return blocks;
}

export default function LabChatbotPanel({
  session,
  mode,
  onModeChange,
  modelPreference,
  onModelPreferenceChange,
  webSearchMode,
  onWebSearchModeChange,
  sending,
  chatError,
  onRetryLastMessage,
  searchNotice,
  draftPromptSeed,
  onConsumePromptSeed,
  onSendMessage,
  onAddSuggestedCell,
  onReplaceAllCells,
  onApplyDraftPatch,
  onRemoveSourceUrl,
  onRemoveCitation,
  onClearHistory,
  onGenerateWorkingNotebook,
  generatingNotebook = false,
}: LabChatbotPanelProps) {
  const [input, setInput] = useState('');
  const [showContextPack, setShowContextPack] = useState(false);
  const [copiedCellKey, setCopiedCellKey] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (draftPromptSeed) {
      setInput(draftPromptSeed);
      onConsumePromptSeed();
    }
  }, [draftPromptSeed, onConsumePromptSeed]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [session.chatHistory.length, sending]);

  const effectiveTier = useMemo(() => resolveEffectiveExecutionTier(session).tier, [session]);
  const readiness = useMemo(() => computeContextReadiness(session), [session]);

  const excludedSet = useMemo(
    () => new Set((session.excludedSourceUrls || []).map((u) => u.trim().toLowerCase())),
    [session.excludedSourceUrls],
  );

  const activeProblemSources = useMemo(
    () =>
      (session.problemRef?.sources || []).filter(
        (s) => !excludedSet.has(s.url.trim().toLowerCase()),
      ),
    [session.problemRef?.sources, excludedSet],
  );

  const latestErrors = useMemo(() => {
    const errs: string[] = [];
    for (const c of session.cells) {
      if (c.lastRun?.status === 'error' && c.lastRun.stderr) {
        errs.push(`${c.title}: ${c.lastRun.stderr.slice(0, 140)}`);
      }
    }
    for (const r of session.runHistory || []) {
      if (r.status === 'error' || r.status === 'failed') {
        if (r.stderrSnippet) errs.push(`[${r.target}] ${r.stderrSnippet.slice(0, 140)}`);
      }
    }
    if (session.actionsRun?.lastError) {
      errs.push(`GitHub Actions: ${session.actionsRun.lastError.slice(0, 140)}`);
    }
    return Array.from(new Set(errs)).slice(0, 3);
  }, [session.cells, session.runHistory, session.actionsRun]);

  const starterPrompts = useMemo(() => {
    const libs =
      session.suggestedLibraries && session.suggestedLibraries.length > 0
        ? session.suggestedLibraries.slice(0, 3).join(', ')
        : 'standard Python libraries';
    return [
      {
        icon: Zap,
        label: 'Baseline vs Candidate',
        desc: 'Compare architectural approaches, identify failure modes, and define baseline vs candidate.',
        prompt:
          'Compare the top 2 architectural approaches for this problem, list concrete failure modes, and propose a fair baseline vs. candidate evaluation.',
      },
      {
        icon: Code2,
        label: 'Runnable Benchmark',
        desc: `Write runnable Python benchmark using ${libs} with synthetic inputs logging [LAB_RESULT_JSON].`,
        prompt: `Write a complete runnable Python benchmark using ${libs} with synthetic inputs that prints [LAB_RESULT_JSON] metrics.`,
      },
      {
        icon: AlertCircle,
        label: 'Edge Cases & Traps',
        desc: 'Analyze non-obvious production failure modes, false-positive traps, and resource limits.',
        prompt:
          'What edge cases, privacy/security pitfalls, memory bottlenecks, or false-positive traps should we measure before trusting this solution?',
      },
    ];
  }, [session.suggestedLibraries]);

  const handleCopyCode = async (code: string, key: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCellKey(key);
      setTimeout(() => setCopiedCellKey(null), 2000);
    } catch {
      // Fallback
    }
  };

  const handleSubmit = async () => {
    const text = input.trim();
    if (!text || sending) return;
    setInput('');
    await onSendMessage(text);
  };

  const handleBuildFullCodebase = async () => {
    if (sending) return;
    const libs =
      session.suggestedLibraries && session.suggestedLibraries.length > 0
        ? session.suggestedLibraries.join(', ')
        : 'standard Python packages';
    onModeChange('code');
    await onSendMessage(
      `Write the complete, runnable Python experiment benchmark for Step 3 using ${libs}.
Based on our scoping discussion, if 2 approaches were proposed (e.g. Approach 1 vs Approach 2), write separate runnable code cells for BOTH approaches so we can directly benchmark and compare them against the baseline!
Include:
1. Realistic synthetic fixtures and ground truth covering edge cases.
2. Naive baseline demonstrating failure mode / bias drift.
3. Approach 1 implementation with clean modular code.
4. Approach 2 implementation with clean modular code.
5. Head-to-head comparison measuring our target metric (${session.problemRef?.interviewDefense?.benchmarkMetric || session.successMetric || 'accuracy/recall'}) and outputting [LAB_RESULT_JSON].`,
      'code',
    );
  };

  return (
    <div className="space-y-4 min-w-0">
      {/* Sleek Chat Control Deck */}
      <section className="border border-[var(--border)] bg-[var(--surface)] rounded-[8px] p-3.5 space-y-3 shadow-xs">
        {/* Row 1: Mode Switcher, Model Toggle, Grounding & Clear */}
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          {/* Chat Mode */}
          <div className="flex items-center gap-1 bg-[var(--bg)] p-1 rounded-[6px] border border-[var(--border)]">
            {(
              [
                { id: 'brainstorm', label: 'Brainstorm' },
                { id: 'code', label: 'Python Code' },
                { id: 'coedit', label: 'Co-Edit' },
              ] as Array<{ id: LabChatMode; label: string }>
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => onModeChange(item.id)}
                className={`cursor-pointer px-3 py-1.5 rounded-[4px] font-sans text-[12.5px] font-medium transition-colors ${
                  mode === item.id
                    ? 'bg-[var(--fg)] text-[var(--bg)] shadow-xs'
                    : 'text-[var(--muted)] hover:text-[var(--fg)]'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          {/* Model & Search Controls */}
          <div className="flex items-center gap-2 flex-wrap">
            {/* Model Selector */}
            <div className="flex items-center gap-1 bg-[var(--bg)] p-1 rounded-[5px] border border-[var(--border)] text-[11px] font-mono">
              {(
                [
                  { id: 'auto', label: 'Auto' },
                  { id: 'lite', label: 'Flash-Lite' },
                  { id: 'hydrogen', label: 'Hydrogen' },
                ] as Array<{ id: LabModelPreference; label: string }>
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onModelPreferenceChange(opt.id)}
                  className={`cursor-pointer px-2 py-1 rounded-[3px] transition-colors ${
                    modelPreference === opt.id
                      ? 'bg-[var(--accent)] text-[var(--accent-fg)] font-semibold'
                      : 'text-[var(--muted)] hover:text-[var(--fg)]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {/* Grounding Toggle */}
            <button
              type="button"
              onClick={() => onWebSearchModeChange(webSearchMode === 'off' ? 'google' : 'off')}
              className={`cursor-pointer px-2.5 py-1.5 rounded-[5px] border font-mono text-[11px] inline-flex items-center gap-1.5 transition-colors ${
                webSearchMode !== 'off'
                  ? 'border-[var(--accent)] bg-[var(--accent)]/10 text-[var(--accent-text)] font-semibold'
                  : 'border-[var(--border)] bg-[var(--bg)] text-[var(--muted)] hover:text-[var(--fg)]'
              }`}
              title="Toggle Google Search Grounding"
            >
              <Globe className="w-3 h-3" />
              <span>{webSearchMode !== 'off' ? 'Grounding On' : 'Search Off'}</span>
            </button>

            {session.chatHistory.length > 0 && (
              <button
                type="button"
                onClick={onClearHistory}
                className="cursor-pointer p-1.5 border border-[var(--border)] bg-[var(--bg)] hover:border-red-500/40 text-[var(--muted)] hover:text-red-500 rounded-[5px] transition-colors"
                title="Clear Chat History"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Row 2: Readiness Progress & Action Strip */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 pt-2 border-t border-[var(--border)] text-[12px]">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-mono text-[11px] font-semibold text-[var(--accent-text)] bg-[var(--accent)]/10 px-2 py-0.5 rounded-[4px] border border-[var(--accent)]/20">
              {readiness.score}% Scoped
            </span>
            <span className="font-sans text-[12.5px] text-[var(--muted)] truncate max-w-sm">
              {readiness.summary}
            </span>
            <button
              type="button"
              onClick={() => setShowContextPack((v) => !v)}
              className="cursor-pointer font-mono text-[11px] text-[var(--muted)] hover:text-[var(--fg)] underline underline-offset-2 ml-1"
            >
              {showContextPack ? 'Hide Context Pack' : 'View Context Pack'}
            </button>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={() => void handleBuildFullCodebase()}
              disabled={sending}
              className="cursor-pointer px-3 py-1.5 bg-[var(--bg)] border border-[var(--border)] hover:border-[var(--accent)] text-[var(--fg)] rounded-[5px] font-sans text-[12px] font-medium inline-flex items-center gap-1.5 transition-colors"
            >
              <Code2 className="w-3.5 h-3.5 text-[var(--accent-text)]" />
              <span>Draft Codebase in Chat</span>
            </button>

            {onGenerateWorkingNotebook && (
              <button
                type="button"
                onClick={() => void onGenerateWorkingNotebook()}
                disabled={generatingNotebook}
                className="cursor-pointer px-3.5 py-1.5 bg-[var(--fg)] text-[var(--bg)] hover:opacity-90 disabled:opacity-50 rounded-[5px] font-sans text-[12px] font-medium inline-flex items-center gap-1.5 transition-opacity shadow-xs"
              >
                {generatingNotebook ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Synthesizing Multi-Cell Notebook...</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                    <span>Generate Full Notebook with Hydrogen →</span>
                  </>
                )}
              </button>
            )}
          </div>
        </div>

        {searchNotice && (
          <div className="font-mono text-[11px] text-amber-700 dark:text-amber-400 bg-amber-500/10 border border-amber-500/30 rounded-[4px] px-3 py-1.5 break-words">
            {searchNotice}
          </div>
        )}

        {/* Collapsible Context Pack Inspector */}
        {showContextPack && (
          <div className="border-t border-[var(--border)] pt-3 grid grid-cols-1 md:grid-cols-2 gap-3 text-[11.5px] font-mono bg-[var(--bg)] p-3 rounded-[6px]">
            <div className="space-y-1">
              <div className="text-[var(--muted)] font-semibold">1. Problem &amp; Lane</div>
              <p className="font-sans text-[var(--fg)] break-words">
                {session.businessProblem || session.title || 'Not framed yet (fill Step 1 Brief).'}
              </p>
              <div className="text-[var(--muted)]">
                Lane: {effectiveTier}
                {session.suggestedLibraries && session.suggestedLibraries.length > 0
                  ? ` · Libs: ${session.suggestedLibraries.join(', ')}`
                  : ''}
              </div>
            </div>

            <div className="space-y-1">
              <div className="text-[var(--muted)] font-semibold">2. Target Metric &amp; Plan</div>
              <p className="font-sans text-[var(--fg)] break-words">
                {session.successMetric || 'Not set yet.'}
              </p>
              <p className="font-sans text-[var(--muted)] break-words">
                {session.currentPlan || 'No explicit plan notes yet.'}
              </p>
            </div>

            <div className="space-y-1 md:col-span-2">
              <div className="text-[var(--muted)] font-semibold">
                3. Attached Sources ({activeProblemSources.length}) &amp; Cells ({session.cells.length})
              </div>
              <div className="text-[var(--fg)]">
                Cells: {session.cells.map((c) => c.title).join(' · ') || 'None'}
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Quick Error Debugger Strip (If any execution errors exist) */}
      {latestErrors.length > 0 && (
        <div className="border border-red-500/30 bg-red-500/5 rounded-[6px] p-2.5 flex flex-wrap items-center justify-between gap-2 text-[12px]">
          <div className="flex items-center gap-2 min-w-0">
            <AlertCircle className="w-4 h-4 text-red-500 shrink-0" />
            <span className="font-mono text-[11.5px] text-red-600 dark:text-red-400 truncate">
              Recent Error: {latestErrors[0]}
            </span>
          </div>
          <button
            type="button"
            disabled={sending}
            onClick={() => {
              void onSendMessage(
                `We encountered this execution error: "${latestErrors[0]}". Please analyze the root cause in the libraries/environment, and provide a corrected, runnable code block to fix it.`,
                'code',
              );
            }}
            className="cursor-pointer px-2.5 py-1 bg-red-500/10 hover:bg-red-500/20 text-red-600 dark:text-red-400 border border-red-500/30 rounded-[4px] font-sans text-[11.5px] font-medium inline-flex items-center gap-1 shrink-0"
          >
            <Sparkles className="w-3 h-3" />
            <span>Fix Error with Gemini</span>
          </button>
        </div>
      )}

      {/* Conversation Stream */}
      <section className="border border-[var(--border)] bg-[var(--surface)] rounded-[8px] p-4 space-y-4 min-h-[340px]">
        {session.chatHistory.length === 0 ? (
          <div className="space-y-4 py-4">
            <div className="flex items-center gap-2 font-sans text-[14px] font-medium text-[var(--fg)]">
              <Sparkles className="w-4 h-4 text-[var(--accent)]" />
              <span>Grounded exclusively in this Lab&apos;s problem, code, and benchmark targets.</span>
            </div>
            <p className="font-sans text-[13px] text-[var(--muted)]">
              Brainstorm architectural trade-offs, draft reproducible benchmarks, or analyze edge cases. Any code suggested here can be added directly to your Step 3 experiment cells with 1 click.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1">
              {starterPrompts.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.label}
                    type="button"
                    disabled={sending}
                    onClick={() => {
                      if (!sending) void onSendMessage(item.prompt);
                    }}
                    className="cursor-pointer text-left p-3 border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)] disabled:opacity-50 rounded-[6px] space-y-1 transition-colors"
                  >
                    <div className="flex items-center gap-1.5 font-sans text-[13px] font-medium text-[var(--fg)]">
                      <Icon className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                      <span>{item.label}</span>
                    </div>
                    <div className="font-sans text-[11.5px] text-[var(--muted)] leading-relaxed">
                      {item.desc}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            {session.chatHistory.map((msg) => {
              const removedSet = new Set(
                [
                  ...(msg.removedCitationUrls || []),
                  ...(session.excludedSourceUrls || []),
                ].map((u) => u.trim().toLowerCase()),
              );
              const visibleCitations = (msg.citations || []).filter(
                (c) => !removedSet.has(c.url.trim().toLowerCase()),
              );

              // Extract any runnable code blocks directly from the text if suggestedCells wasn't populated
              const detectedBlocks =
                msg.suggestedCells && msg.suggestedCells.length > 0
                  ? msg.suggestedCells
                  : extractCodeBlocksFromMarkdown(msg.text);

              return (
                <div
                  key={msg.id}
                  className={`rounded-[7px] p-4 space-y-3 min-w-0 ${
                    msg.role === 'user'
                      ? 'bg-[var(--surface-alt)] border border-[var(--border)] ml-4 sm:ml-12'
                      : 'bg-[var(--bg)] border border-[var(--border)]'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-[var(--muted)] border-b border-[var(--border)]/50 pb-2">
                    <span className="uppercase tracking-wider font-semibold text-[var(--fg)]">
                      {msg.role === 'user' ? 'You' : `Lab Research Partner · ${msg.mode}`}
                    </span>
                    <div className="flex flex-wrap items-center gap-2">
                      {msg.modelUsed && (
                        <span className="px-1.5 py-0.5 rounded bg-[var(--surface)] border border-[var(--border)] text-[var(--muted)]">
                          {msg.modelUsed}
                        </span>
                      )}
                      {msg.fallbackNotice && (
                        <span className="text-amber-700 dark:text-amber-400">
                          · {msg.fallbackNotice}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="min-w-0 overflow-x-auto text-[14px]">
                    {msg.role === 'user' ? (
                      <p className="font-sans text-[13.5px] text-[var(--fg)] whitespace-pre-wrap break-words leading-relaxed">
                        {msg.text}
                      </p>
                    ) : (
                      <MarkdownRenderer content={msg.text} />
                    )}
                  </div>

                  {/* Runnable Code Blocks -> 1-Click Add or Replace in Step 3 Experiment Cells */}
                  {detectedBlocks.length > 0 && msg.role === 'assistant' && (
                    <div className="border-t border-[var(--border)] pt-3 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="font-mono text-[10.5px] uppercase tracking-wider text-[var(--muted)] font-semibold flex items-center gap-1.5">
                          <Terminal className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                          <span>Runnable Code Cells ({detectedBlocks.length})</span>
                        </div>
                        {onReplaceAllCells && (
                          <button
                            type="button"
                            onClick={() => onReplaceAllCells(detectedBlocks)}
                            className="cursor-pointer min-h-[30px] px-2.5 py-1 bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90 rounded-[5px] font-sans text-[11.5px] font-semibold inline-flex items-center gap-1 shadow-xs"
                            title="Replace existing Step 3 cells with these freshly brainstormed code cells"
                          >
                            <Sparkles className="w-3.5 h-3.5" />
                            <span>Load &amp; Replace Step 3 Notebook ({detectedBlocks.length} cells) →</span>
                          </button>
                        )}
                      </div>
                      {detectedBlocks.map((cell, idx) => {
                        const cellKey = `${msg.id}_cell_${idx}`;
                        const isCopied = copiedCellKey === cellKey;
                        return (
                          <div
                            key={cellKey}
                            className="border border-[var(--border)] bg-[var(--surface)] rounded-[6px] p-3 flex flex-wrap items-center justify-between gap-2.5 shadow-2xs"
                          >
                            <div className="min-w-0 flex items-center gap-2.5">
                              <div className="w-7 h-7 rounded-[4px] bg-[var(--accent)]/10 text-[var(--accent-text)] flex items-center justify-center shrink-0">
                                <Code2 className="w-4 h-4" />
                              </div>
                              <div className="min-w-0">
                                <div className="font-sans text-[13px] font-semibold text-[var(--fg)] truncate">
                                  {cell.title}
                                </div>
                                <div className="font-mono text-[11px] text-[var(--muted)]">
                                  {cell.language} · {cell.runtimeTarget} ·{' '}
                                  {cell.code.split('\n').length} lines
                                </div>
                              </div>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              <button
                                type="button"
                                onClick={() => void handleCopyCode(cell.code, cellKey)}
                                className="cursor-pointer min-h-[36px] px-2.5 py-1.5 border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)] rounded-[5px] font-mono text-[11px] text-[var(--fg)] inline-flex items-center gap-1 transition-colors"
                              >
                                {isCopied ? (
                                  <>
                                    <Check className="w-3 h-3 text-[var(--accent)]" />
                                    <span className="text-[var(--accent-text)] font-semibold">
                                      Copied
                                    </span>
                                  </>
                                ) : (
                                  <>
                                    <Copy className="w-3 h-3 text-[var(--muted)]" />
                                    <span>Copy</span>
                                  </>
                                )}
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  onAddSuggestedCell({
                                    title: cell.title,
                                    language: cell.language,
                                    runtimeTarget: cell.runtimeTarget,
                                    code: cell.code,
                                  })
                                }
                                className="cursor-pointer min-h-[36px] px-3.5 py-1.5 bg-[var(--fg)] text-[var(--bg)] hover:opacity-90 rounded-[5px] font-sans text-[12px] font-medium inline-flex items-center gap-1.5 shadow-xs"
                              >
                                <Plus className="w-3.5 h-3.5" />
                                <span>+ Add to Step 3 Cells</span>
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* Draft Patch */}
                  {msg.draftPatch && (
                    <div className="border-t border-[var(--border)] pt-2.5 flex flex-wrap items-center justify-between gap-2">
                      <div className="font-sans text-[12.5px] text-[var(--fg)] inline-flex items-center gap-1.5">
                        <FileEdit className="w-4 h-4 text-[var(--accent)]" />
                        <span>{msg.draftPatch.label}</span>
                      </div>
                      <button
                        type="button"
                        disabled={Boolean(msg.draftPatch.applied)}
                        onClick={() => onApplyDraftPatch(msg.id, msg.draftPatch!)}
                        className="cursor-pointer min-h-[36px] px-3 py-1.5 border border-[var(--accent)] text-[var(--accent-text)] hover:bg-[var(--accent-soft)] disabled:opacity-50 rounded-[5px] font-sans text-[12px] font-medium inline-flex items-center gap-1.5"
                      >
                        {msg.draftPatch.applied ? (
                          <>
                            <Check className="w-3.5 h-3.5" />
                            <span>Applied</span>
                          </>
                        ) : (
                          <span>Apply Draft Patch</span>
                        )}
                      </button>
                    </div>
                  )}

                  {/* Clickable Next-Step Suggestions */}
                  {msg.role === 'assistant' && msg.suggestions && msg.suggestions.length > 0 && (
                    <div className="border-t border-[var(--border)] pt-2.5 space-y-1.5">
                      <div className="font-mono text-[10.5px] uppercase tracking-wider text-[var(--muted)] font-semibold">
                        Suggested Next Actions
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {msg.suggestions.map((suggestion) => (
                          <button
                            key={suggestion}
                            type="button"
                            disabled={sending}
                            onClick={() => void onSendMessage(suggestion)}
                            className="cursor-pointer text-left px-2.5 py-1.5 border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--accent)] disabled:opacity-50 rounded-[4px] font-sans text-[12px] text-[var(--fg)] transition-colors"
                          >
                            {suggestion}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Allowlisted Citations */}
                  {visibleCitations.length > 0 && (
                    <div className="border-t border-[var(--border)] pt-2 space-y-1.5">
                      <div className="font-mono text-[10.5px] uppercase tracking-wider text-[var(--muted)]">
                        Verified Sources ({visibleCitations.length})
                      </div>
                      <ul className="space-y-1">
                        {visibleCitations.map((cit) => (
                          <li
                            key={cit.url}
                            className="flex items-start justify-between gap-2 text-[12px]"
                          >
                            <a
                              href={cit.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-[var(--accent-text)] hover:underline inline-flex items-start gap-1 break-words min-w-0"
                            >
                              <ExternalLink className="w-3 h-3 shrink-0 mt-0.5" />
                              <span className="break-words">
                                {cit.title}
                                {cit.source ? ` (${cit.source})` : ''}
                              </span>
                            </a>
                            <button
                              type="button"
                              onClick={() => onRemoveCitation(msg.id, cit.url)}
                              title="Remove source from Lab context"
                              className="cursor-pointer shrink-0 px-1.5 py-0.5 font-mono text-[11px] text-[var(--muted)] hover:text-red-600 dark:hover:text-red-400"
                            >
                              × Remove
                            </button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              );
            })}
            <div ref={bottomRef} />
          </div>
        )}

        {chatError && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-[12.5px] text-rose-700 dark:text-rose-300">
            <span className="font-sans break-words">{chatError}</span>
            {onRetryLastMessage && (
              <button
                type="button"
                disabled={sending}
                onClick={onRetryLastMessage}
                className="cursor-pointer shrink-0 px-2.5 py-1 rounded-[4px] border border-rose-500/50 bg-[var(--bg)] hover:border-rose-500 font-mono text-[11.5px] text-[var(--fg)] disabled:opacity-50"
              >
                Retry
              </button>
            )}
          </div>
        )}

        {/* Modern Composer */}
        <div className="border-t border-[var(--border)] pt-3.5 space-y-2">
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void handleSubmit();
              } else if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                e.preventDefault();
                void handleSubmit();
              }
            }}
            rows={3}
            placeholder={
              mode === 'code'
                ? 'Describe the Python benchmark, dataset fixture, or library evaluation to generate for Step 3…'
                : mode === 'coedit'
                  ? 'Ask to tighten a technical section, add a trade-off comparison, or format measured findings…'
                  : 'Brainstorm approaches, challenge assumptions, or plan the benchmark experiment…'
            }
            className="w-full px-3.5 py-2.5 bg-[var(--bg)] border border-[var(--border)] rounded-[6px] font-sans text-[13.5px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)] leading-relaxed"
          />
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-[11px] text-[var(--muted)]">
              Enter to send · Shift + Enter for new line
            </span>
            <button
              type="button"
              onClick={() => void handleSubmit()}
              disabled={sending || !input.trim()}
              className="cursor-pointer min-h-[42px] px-5 py-2 bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90 disabled:opacity-45 rounded-[6px] font-sans text-[13px] font-medium inline-flex items-center gap-2 shadow-xs"
            >
              {sending ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Thinking…</span>
                </>
              ) : (
                <>
                  <Send className="w-4 h-4" />
                  <span>Send</span>
                </>
              )}
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
