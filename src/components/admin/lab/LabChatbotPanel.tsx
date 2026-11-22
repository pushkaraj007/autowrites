import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Code2,
  ExternalLink,
  FileEdit,
  Globe,
  Loader2,
  Plus,
  Send,
  Sparkles,
  Trash2,
  X,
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
  onApplyDraftPatch: (messageId: string, patch: LabDraftPatch) => void;
  onRemoveSourceUrl: (url: string) => void;
  onRemoveCitation: (messageId: string, url: string) => void;
  onClearHistory: () => void;
  onGenerateWorkingNotebook?: () => Promise<void>;
  generatingNotebook?: boolean;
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
  onApplyDraftPatch,
  onRemoveSourceUrl,
  onRemoveCitation,
  onClearHistory,
  onGenerateWorkingNotebook,
  generatingNotebook = false,
}: LabChatbotPanelProps) {
  const [input, setInput] = useState('');
  const [showContextPack, setShowContextPack] = useState(false);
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

  const runHistoryCount = session.runHistory?.length || 0;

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
      errs.push(`GitHub Actions: ${session.actionsRun.lastError}`);
    }
    return Array.from(new Set(errs)).slice(0, 4);
  }, [session.cells, session.runHistory, session.actionsRun]);

  const starterPrompts = useMemo(() => {
    const libs =
      session.suggestedLibraries && session.suggestedLibraries.length > 0
        ? session.suggestedLibraries.slice(0, 3).join(', ')
        : 'standard Python libraries';
    return [
      'Compare the top 2 architectural approaches for this problem, list failure modes, and propose a fair baseline vs. candidate.',
      `Write a complete runnable Python benchmark using ${libs} with synthetic inputs that prints [LAB_RESULT_JSON] metrics.`,
      'What edge cases, privacy/security pitfalls, or false-positive traps should we measure before trusting this solution?',
    ];
  }, [session.suggestedLibraries]);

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
        : 'appropriate open-source Python packages';
    onModeChange('code');
    await onSendMessage(
      `Based on our agreed approach, generate the complete, runnable experiment codebase for Step 3 using ${libs}. Include realistic synthetic test fixtures (zero hardcoded fake scores), baseline vs candidate comparison, error-handling assertions, and output [LAB_RESULT_JSON] metrics.`,
      'code',
    );
  };

  return (
    <div className="space-y-4 min-w-0">
      {/* Context Readiness Strip & Hydrogen Notebook Builder */}
      <section className="rounded-[8px] border border-[var(--accent)]/40 bg-[var(--surface)] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-amber-500" />
            <span className="font-sans text-[13.5px] font-semibold text-[var(--fg)]">
              Context Readiness &amp; Notebook Builder
            </span>
          </div>
          <span className="font-mono text-[12px] font-semibold text-[var(--accent-text)] tabular-nums">
            {readiness.score}% Scoped
          </span>
        </div>

        {/* Progress bar */}
        <div className="w-full h-1.5 bg-[var(--bg)] rounded-full overflow-hidden border border-[var(--border)]">
          <div
            className="h-full bg-[var(--accent)] transition-all duration-300"
            style={{ width: `${readiness.score}%` }}
          />
        </div>

        <p className="font-sans text-[12.5px] text-[var(--muted)] leading-snug">
          {readiness.summary}
        </p>

        {/* Checkpoint pills */}
        <div className="grid grid-cols-2 gap-1.5 pt-1 text-[11.5px] font-mono">
          {readiness.checks.map((chk) => (
            <div
              key={chk.key}
              className={`flex items-center gap-1.5 px-2 py-1 rounded-[4px] border ${
                chk.met
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                  : 'border-[var(--border)] bg-[var(--bg)] text-[var(--muted)]'
              }`}
            >
              <Check className={`w-3 h-3 ${chk.met ? 'opacity-100' : 'opacity-30'}`} />
              <span className="truncate">{chk.label}</span>
            </div>
          ))}
        </div>

        {/* Action Button: Generate Full Notebook with Hydrogen */}
        {onGenerateWorkingNotebook && (
          <div className="pt-2 border-t border-[var(--border)]/60 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2">
            <span className="font-mono text-[11px] text-[var(--muted)]">
              Coding: <strong className="text-[var(--fg)]">Gemini 4 Hydrogen (Thinking HIGH)</strong>
            </span>
            <button
              type="button"
              onClick={() => void onGenerateWorkingNotebook()}
              disabled={generatingNotebook}
              className="cursor-pointer min-h-[38px] px-3.5 py-1.5 bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90 disabled:opacity-50 rounded-[5px] font-sans text-[12.5px] font-medium inline-flex items-center justify-center gap-1.5 transition-opacity shrink-0"
            >
              {generatingNotebook ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Synthesizing Multi-Cell Notebook…</span>
                </>
              ) : (
                <>
                  <Code2 className="w-3.5 h-3.5" />
                  <span>Generate Full Notebook with Hydrogen →</span>
                </>
              )}
            </button>
          </div>
        )}
      </section>

      {/* 6-Part Context Pack Inspector */}
      <section className="border border-[var(--border)] bg-[var(--surface)] rounded-[6px] p-3.5 space-y-2.5">
        <button
          type="button"
          onClick={() => setShowContextPack((v) => !v)}
          className="cursor-pointer w-full flex items-center justify-between gap-2 text-left"
        >
          <div className="min-w-0">
            <div className="font-sans text-[13.5px] font-semibold text-[var(--fg)]">
              Context Pack Attached to Every Turn
            </div>
            <div className="font-mono text-[11px] text-[var(--muted)] break-words">
              Problem · Metric · {activeProblemSources.length} sources · Plan ·{' '}
              {session.cells.length} cells · {runHistoryCount} runs · {session.pinnedMetrics.length} metrics
              {latestErrors.length > 0 ? ` · ${latestErrors.length} errors` : ''}
            </div>
          </div>
          {showContextPack ? (
            <ChevronUp className="w-4 h-4 text-[var(--muted)] shrink-0" />
          ) : (
            <ChevronDown className="w-4 h-4 text-[var(--muted)] shrink-0" />
          )}
        </button>

        {showContextPack && (
          <div className="border-t border-[var(--border)] pt-3 grid grid-cols-1 md:grid-cols-2 gap-3 text-[12px]">
            <div className="space-y-1">
              <div className="font-mono text-[11px] text-[var(--muted)]">1. Problem &amp; Lane</div>
              <p className="font-sans text-[var(--fg)] break-words">
                {session.businessProblem || session.title || 'Not framed yet (fill Step 1 Brief).'}
              </p>
              <div className="font-mono text-[11px] text-[var(--muted)]">
                Lane: {effectiveTier}
                {session.suggestedLibraries && session.suggestedLibraries.length > 0
                  ? ` · Libs: ${session.suggestedLibraries.join(', ')}`
                  : ''}
              </div>
            </div>

            <div className="space-y-1">
              <div className="font-mono text-[11px] text-[var(--muted)]">2. Success Metric</div>
              <p className="font-sans text-[var(--fg)] break-words">
                {session.successMetric || 'Not set yet.'}
              </p>
              <div className="font-mono text-[11px] text-[var(--muted)] pt-1">4. Current Plan</div>
              <p className="font-sans text-[var(--fg)] break-words">
                {session.currentPlan || 'No explicit plan notes yet.'}
              </p>
            </div>

            <div className="space-y-1.5 md:col-span-2">
              <div className="font-mono text-[11px] text-[var(--muted)]">
                3. Active API Source Excerpts ({activeProblemSources.length})
              </div>
              {activeProblemSources.length === 0 ? (
                <p className="font-sans text-[var(--muted)]">
                  No verified problem sources attached (or all removed).
                </p>
              ) : (
                <ul className="space-y-1.5">
                  {activeProblemSources.map((src) => (
                    <li
                      key={src.url}
                      className="flex items-start justify-between gap-2 bg-[var(--bg)] border border-[var(--border)] rounded-[4px] p-2"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <a
                          href={src.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-[var(--accent-text)] hover:underline inline-flex items-center gap-1 break-words"
                        >
                          <ExternalLink className="w-3 h-3 shrink-0" />
                          <span>{src.title}</span>
                        </a>
                        {src.apiExcerpt && (
                          <p className="text-[11.5px] text-[var(--muted)] line-clamp-2 break-words">
                            {src.apiExcerpt}
                          </p>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => onRemoveSourceUrl(src.url)}
                        title="Exclude source from chat context"
                        className="cursor-pointer shrink-0 p-1 text-[var(--muted)] hover:text-red-600 dark:hover:text-red-400"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="space-y-1">
              <div className="font-mono text-[11px] text-[var(--muted)]">
                5. Code Cells ({session.cells.length})
              </div>
              <div className="font-mono text-[11.5px] text-[var(--fg)]">
                {session.cells.map((c) => c.title).join(' · ') || 'None'}
              </div>
            </div>

            <div className="space-y-1">
              <div className="font-mono text-[11px] text-[var(--muted)]">
                6. Latest Results, Runs ({runHistoryCount}) &amp; Errors
              </div>
              <div className="font-mono text-[11.5px] text-[var(--fg)]">
                {session.pinnedMetrics.length > 0
                  ? session.pinnedMetrics
                      .slice(0, 4)
                      .map((m) => `${m.key}=${m.value}${m.unit ? m.unit : ''}`)
                      .join(' · ')
                  : 'No pinned metrics yet'}
              </div>
              {latestErrors.length > 0 && (
                <div className="font-mono text-[11px] text-red-600 dark:text-red-400 break-words">
                  {latestErrors.join(' | ')}
                </div>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Controls Bar: Mode, Model Switcher, Allowlisted Search */}
      <section className="border border-[var(--border)] bg-[var(--surface)] rounded-[6px] p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          {/* Chat Mode */}
          <div className="flex flex-wrap items-center gap-1.5">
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
                className={`cursor-pointer min-h-[40px] px-3 py-1.5 rounded-[5px] border font-sans text-[12.5px] font-medium transition-colors ${
                  mode === item.id
                    ? 'bg-[var(--fg)] text-[var(--bg)] border-[var(--fg)]'
                    : 'bg-[var(--bg)] text-[var(--muted)] border-[var(--border)] hover:text-[var(--fg)]'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleBuildFullCodebase()}
              disabled={sending}
              className="cursor-pointer min-h-[38px] px-3 py-1.5 bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90 disabled:opacity-45 rounded-[5px] font-sans text-[12px] font-medium inline-flex items-center gap-1.5"
            >
              <Code2 className="w-3.5 h-3.5" />
              <span>Build Full Working Codebase →</span>
            </button>

            {session.chatHistory.length > 0 && (
              <button
                type="button"
                onClick={onClearHistory}
                className="cursor-pointer min-h-[38px] px-2.5 py-1.5 border border-[var(--border)] bg-[var(--bg)] hover:border-red-500/60 text-[var(--muted)] hover:text-red-600 dark:hover:text-red-400 rounded-[5px] font-mono text-[11.5px] inline-flex items-center gap-1"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Clear</span>
              </button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-[var(--border)]">
          {/* Model Switcher */}
          <div className="space-y-1">
            <label className="block font-mono text-[11px] text-[var(--muted)]">
              Model Routing (Flash-Lite for free chat · Hydrogen for code/thinking)
            </label>
            <div className="grid grid-cols-3 gap-1.5">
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
                  className={`cursor-pointer min-h-[38px] px-2 py-1.5 rounded-[4px] border font-mono text-[11.5px] transition-colors ${
                    modelPreference === opt.id
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)] font-medium'
                      : 'border-[var(--border)] bg-[var(--bg)] text-[var(--muted)] hover:text-[var(--fg)]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* Allowlisted Search Mode */}
          <div className="space-y-1">
            <label className="block font-mono text-[11px] text-[var(--muted)]">
              External Lookup (allowlisted docs, GitHub, arXiv, SE only — never generic web)
            </label>
            <div className="grid grid-cols-3 gap-1.5">
              {(
                [
                  { id: 'off', label: 'Off' },
                  { id: 'docs_research', label: 'Docs & APIs' },
                  { id: 'google', label: 'Grounding' },
                ] as Array<{ id: LabWebSearchMode; label: string }>
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onWebSearchModeChange(opt.id)}
                  className={`cursor-pointer min-h-[38px] px-2 py-1.5 rounded-[4px] border font-mono text-[11.5px] inline-flex items-center justify-center gap-1 transition-colors ${
                    webSearchMode === opt.id ||
                    (opt.id === 'docs_research' && webSearchMode === 'free')
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)] font-medium'
                      : 'border-[var(--border)] bg-[var(--bg)] text-[var(--muted)] hover:text-[var(--fg)]'
                  }`}
                >
                  {opt.id !== 'off' && <Globe className="w-3 h-3 shrink-0" />}
                  <span>{opt.label}</span>
                </button>
              ))}
            </div>
          </div>
        </div>

        {searchNotice && (
          <div className="font-mono text-[11.5px] text-amber-700 dark:text-amber-400 bg-amber-500/10 border border-amber-500/30 rounded-[4px] px-3 py-2 break-words">
            {searchNotice}
          </div>
        )}
      </section>

      {/* Conversation Stream */}
      <section className="border border-[var(--border)] bg-[var(--surface)] rounded-[6px] p-4 space-y-4 min-h-[320px]">
        {session.chatHistory.length === 0 ? (
          <div className="space-y-3 py-4">
            <div className="flex items-center gap-2 font-sans text-[14px] font-medium text-[var(--fg)]">
              <Sparkles className="w-4 h-4 text-[var(--accent)]" />
              <span>Grounded exclusively in this Lab&apos;s problem, sources, code, and metrics.</span>
            </div>
            <p className="font-sans text-[13px] text-[var(--muted)]">
              Brainstorm architecture on Flash-Lite, click a starter prompt below, or hit Build Full Working Codebase above to generate runnable Python scripts for Step 3.
            </p>
            <div className="grid grid-cols-1 gap-2 pt-1">
              {starterPrompts.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  disabled={sending}
                  onClick={() => {
                    if (!sending) void onSendMessage(prompt);
                  }}
                  className="cursor-pointer text-left px-3 py-2.5 border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)] disabled:opacity-50 rounded-[5px] font-sans text-[13px] text-[var(--fg)] transition-colors"
                >
                  {prompt}
                </button>
              ))}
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

              return (
                <div
                  key={msg.id}
                  className={`rounded-[6px] p-3.5 space-y-2.5 min-w-0 ${
                    msg.role === 'user'
                      ? 'bg-[var(--surface-alt)] border border-[var(--border)] ml-4 sm:ml-10'
                      : 'bg-[var(--bg)] border border-[var(--border)]'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-[var(--muted)]">
                    <span className="uppercase tracking-wider">
                      {msg.role === 'user' ? 'You' : `Lab Partner · ${msg.mode}`}
                    </span>
                    <div className="flex flex-wrap items-center gap-2">
                      {msg.modelUsed && <span>{msg.modelUsed}</span>}
                      {msg.fallbackNotice && (
                        <span className="text-amber-700 dark:text-amber-400">
                          · {msg.fallbackNotice}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="min-w-0 overflow-x-auto text-[14px]">
                    {msg.role === 'user' ? (
                      <p className="font-sans text-[13.5px] text-[var(--fg)] whitespace-pre-wrap break-words">
                        {msg.text}
                      </p>
                    ) : (
                      <MarkdownRenderer content={msg.text} />
                    )}
                  </div>

                  {/* Suggested Code Cells -> Add to Step 3 (Run) */}
                  {msg.suggestedCells && msg.suggestedCells.length > 0 && (
                    <div className="border-t border-[var(--border)] pt-2.5 space-y-2">
                      {msg.suggestedCells.map((cell, idx) => (
                        <div
                          key={`${msg.id}_cell_${idx}`}
                          className="border border-[var(--border)] bg-[var(--surface)] rounded-[5px] p-2.5 flex flex-wrap items-center justify-between gap-2"
                        >
                          <div className="min-w-0 flex items-center gap-2">
                            <Code2 className="w-4 h-4 text-[var(--accent)] shrink-0" />
                            <div className="min-w-0">
                              <div className="font-sans text-[12.5px] font-medium text-[var(--fg)] truncate">
                                {cell.title}
                              </div>
                              <div className="font-mono text-[11px] text-[var(--muted)]">
                                {cell.language} · {cell.runtimeTarget} ·{' '}
                                {cell.code.split('\n').length} lines
                              </div>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => onAddSuggestedCell(cell)}
                            className="cursor-pointer min-h-[40px] px-3 py-1.5 bg-[var(--fg)] text-[var(--bg)] hover:opacity-90 rounded-[5px] font-sans text-[12.5px] font-medium inline-flex items-center gap-1.5 shrink-0"
                          >
                            <Plus className="w-3.5 h-3.5" />
                            <span>Add to Step 3 (Run)</span>
                          </button>
                        </div>
                      ))}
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
                        className="cursor-pointer min-h-[40px] px-3 py-1.5 border border-[var(--accent)] text-[var(--accent-text)] hover:bg-[var(--accent-soft)] disabled:opacity-50 rounded-[5px] font-sans text-[12.5px] font-medium inline-flex items-center gap-1.5"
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
                      <div className="font-mono text-[10.5px] uppercase tracking-wider text-[var(--muted)]">
                        Suggested Next Steps
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {msg.suggestions.map((suggestion) => (
                          <button
                            key={suggestion}
                            type="button"
                            disabled={sending}
                            onClick={() => void onSendMessage(suggestion)}
                            className="cursor-pointer text-left px-2.5 py-1.5 border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--accent)] disabled:opacity-50 rounded-[4px] font-sans text-[12px] text-[var(--fg)]"
                          >
                            {suggestion}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Removable Allowlisted Citations */}
                  {visibleCitations.length > 0 && (
                    <div className="border-t border-[var(--border)] pt-2 space-y-1.5">
                      <div className="font-mono text-[10.5px] uppercase tracking-wider text-[var(--muted)]">
                        Sources Checked ({visibleCitations.length}) — click × to remove from Lab context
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
                              title="Remove source"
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
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[5px] border border-rose-500/40 bg-rose-500/10 px-3 py-2.5 text-[12.5px] text-rose-700 dark:text-rose-300">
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

        {/* Composer */}
        <div className="border-t border-[var(--border)] pt-3 space-y-2">
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                e.preventDefault();
                void handleSubmit();
              }
            }}
            rows={3}
            placeholder={
              mode === 'code'
                ? 'Describe the Python benchmark, dataset, or library test to generate for Step 3…'
                : mode === 'coedit'
                  ? 'Ask to tighten a section, add a trade-off table, or format measured findings…'
                  : 'Brainstorm approaches, challenge assumptions, or plan the experiment…'
            }
            className="w-full px-3 py-2.5 bg-[var(--bg)] border border-[var(--border)] rounded-[5px] font-sans text-[13.5px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
          />
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-[11px] text-[var(--muted)]">
              Ctrl/⌘ + Enter to send
            </span>
            <button
              type="button"
              onClick={() => void handleSubmit()}
              disabled={sending || !input.trim()}
              className="cursor-pointer min-h-[44px] px-4 py-2 bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90 disabled:opacity-45 rounded-[5px] font-sans text-[13.5px] font-medium inline-flex items-center gap-2"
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
