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
