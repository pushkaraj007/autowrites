import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  CheckCircle2,
  Circle,
  ExternalLink,
  FilePlus2,
  FolderGit2,
  Globe,
  Loader2,
  Save,
  Sparkles,
} from 'lucide-react';
import type { LabSession } from '../../../types.ts';
import { auditLabDraftReadiness } from '../../../utils/autopilotAudit.ts';
import { formatSeoPageTitle, slugifyText } from '../../../utils/seoFormatting.ts';
import { MarkdownRenderer } from '../../MarkdownRenderer.tsx';

interface LabCoEditViewProps {
  session: LabSession;
  onChangeSession: (updater: (prev: LabSession) => LabSession) => void;
  onSaveSession: () => Promise<void>;
  savingSession: boolean;
  onGenerateFullBlog: () => Promise<void>;
  generatingBlog: boolean;
  onPublishBlogNow: () => Promise<void>;
  publishingBlog: boolean;
  onSaveAsWritingDraft: () => Promise<void>;
  savingPostDraft: boolean;
  onOpenInPostEditor: () => void;
  onAskCopilot: (prompt: string, mode: 'brainstorm' | 'code' | 'coedit') => void;
}

export default function LabCoEditView({
  session,
  onChangeSession,
  onSaveSession,
  savingSession,
  onGenerateFullBlog,
  generatingBlog,
  onPublishBlogNow,
  publishingBlog,
  onSaveAsWritingDraft,
  savingPostDraft,
  onOpenInPostEditor,
  onAskCopilot,
}: LabCoEditViewProps) {
  const [viewMode, setViewMode] = useState<'edit' | 'preview' | 'split'>('edit');
  const [tagsInput, setTagsInput] = useState(session.draft.tags.join(', '));

  useEffect(() => {
    setTagsInput(session.draft.tags.join(', '));
  }, [session.id, session.draft.tags.join(',')]);

  const readiness = useMemo(() => auditLabDraftReadiness(session), [session]);
  const seoTitleLen = formatSeoPageTitle(
    session.draft.title || session.title,
    'Pushkaraj Chaudhari',
    59,
  ).length;

  const updateDraft = (patch: Partial<LabSession['draft']>) => {
    onChangeSession((prev) => ({
      ...prev,
      status: prev.status === 'exported' ? 'exported' : 'drafting',
      draft: { ...prev.draft, ...patch },
    }));
  };

  const handleInsertReproLinks = () => {
    const lines: string[] = ['## Reproduce This Experiment'];
    if (session.githubSync?.repoFolderUrl) {
      lines.push(
        `- **GitHub Code & Tests:** [${session.githubSync.owner}/${session.githubSync.repo}/${session.githubSync.folderPath}](${session.githubSync.repoFolderUrl})`,
      );
    }
    const colabLink = session.githubSync?.colabGithubUrl || session.colabSync?.colabUrl;
    if (colabLink) {
      lines.push(
        `- **Interactive Notebook:** [![Open In Colab](https://colab.research.google.com/assets/colab-badge.svg)](${colabLink})`,
      );
    }
    if (session.actionsRun?.runUrl) {
      lines.push(`- **CI Verification Run:** [GitHub Actions Run](${session.actionsRun.runUrl})`);
    }
    lines.push(
      `- **Environment:** ${session.reproMetadata.hardware} · ${session.reproMetadata.runtime} (Python ${session.reproMetadata.pythonVersion})`,
    );
    lines.push(
      `- **Dataset / Database:** ${session.reproMetadata.datasetSource} · ${session.reproMetadata.databaseSource}`,
    );
    lines.push(`- **Random Seed:** \`${session.reproMetadata.randomSeed}\``);

    const block = lines.join('\n');
    updateDraft({
      body: session.draft.body.trim() ? `${session.draft.body.trim()}\n\n${block}` : block,
    });
  };

  const handleInsertPinnedEvidence = () => {
    const sections: string[] = [];

    if (session.businessProblem.trim()) {
      sections.push(`## The Problem\n\n${session.businessProblem.trim()}`);
    }

    if (session.pinnedMetrics.length > 0) {
      const table =
        `| Metric | Value | Baseline | Source |\n| --- | --- | --- | --- |\n` +
        session.pinnedMetrics
          .map(
            (m) =>
              `| ${m.key} | ${m.value}${m.unit ? ` ${m.unit}` : ''} | ${m.baseline ?? '—'} | ${m.source} |`,
          )
          .join('\n');
      sections.push(`## Measured Benchmark Results\n\n${table}`);
    }

    if (session.pinnedTakeaways.length > 0) {
      sections.push(
        `## Key Empirical Takeaways\n\n${session.pinnedTakeaways
          .map((t) => `- ${t.text}`)
          .join('\n')}`,
      );
    }

    const obsBlocks = [
      session.observations.whatWorked.trim() &&
        `### What Worked\n\n${session.observations.whatWorked.trim()}`,
      session.observations.whatBroke.trim() &&
        `### What Broke & Surprises\n\n${session.observations.whatBroke.trim()}`,
      session.observations.tradeoffsAndVerdict.trim() &&
        `### Trade-Offs & Generic Pattern\n\n${session.observations.tradeoffsAndVerdict.trim()}`,
      session.observations.businessTakeaway.trim() &&
        `### Practical Engineering Impact\n\n${session.observations.businessTakeaway.trim()}`,
    ].filter(Boolean);

    if (obsBlocks.length > 0) {
      sections.push(`## First-Hand Findings\n\n${obsBlocks.join('\n\n')}`);
    }

    const excluded = new Set(
      (session.excludedSourceUrls || []).map((u) => u.trim().toLowerCase()),
    );
    const refLinks = [
      ...(session.problemRef?.sources || [])
        .filter((s) => !excluded.has(s.url.trim().toLowerCase()))
        .map((s) => `- [${s.title}](${s.url}) — ${s.platform}`),
      ...session.referenceUrls
        .filter((u) => !excluded.has(u.trim().toLowerCase()))
        .map((u) => `- [Primary reference](${u})`),
    ];
    if (refLinks.length > 0) {
      sections.push(`## Referenced Discussions & Sources\n\n${refLinks.join('\n')}`);
    }

    const assembled = sections.join('\n\n');
    if (!assembled) return;
    updateDraft({
      title: session.draft.title || session.title,
      slug: session.draft.slug || slugifyText(session.draft.title || session.title),
      body: session.draft.body.trim()
        ? `${session.draft.body.trim()}\n\n${assembled}`
        : assembled,
    });
  };

  return (
    <div className="space-y-4 min-w-0">
      {/* Publication Readiness Checklist */}
      <section className="border border-[var(--border)] bg-[var(--surface)] p-4 rounded-[6px] space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <h4 className="font-sans text-[14.5px] font-semibold text-[var(--fg)]">
              Article Draft &amp; Readiness ·{' '}
              <span className="font-mono tabular-nums text-[var(--accent-text)]">
                {readiness.score}%
              </span>
            </h4>
            <p className="font-sans text-[12.5px] text-[var(--muted)]">
              Assemble your verified metrics, notes, and GitHub/Colab links into a publishable post draft.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void onGenerateFullBlog()}
            disabled={generatingBlog}
            className="cursor-pointer min-h-[42px] px-4 py-2 bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90 disabled:opacity-50 font-sans text-[13px] font-medium rounded-[5px] inline-flex items-center gap-1.5"
          >
            {generatingBlog ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Sparkles className="w-4 h-4" />
            )}
            <span>{generatingBlog ? 'Writing Blog Post…' : '1-Click Write Full Blog Post with Gemini'}</span>
          </button>

          <button
            type="button"
            onClick={handleInsertPinnedEvidence}
            className="cursor-pointer min-h-[40px] px-3 py-1.5 border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)] font-mono text-[12px] text-[var(--fg)] rounded-[5px]"
          >
            + Insert Metrics &amp; Notes
          </button>
          <button
            type="button"
            onClick={handleInsertReproLinks}
            className="cursor-pointer min-h-[40px] px-3 py-1.5 border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)] font-mono text-[12px] text-[var(--fg)] rounded-[5px] inline-flex items-center gap-1.5"
          >
            <FolderGit2 className="w-3.5 h-3.5 text-[var(--accent)]" />
            <span>+ Insert GitHub &amp; Colab</span>
          </button>
          <button
            type="button"
            onClick={() =>
              onAskCopilot(
                'Tighten the current draft for human voice, concrete measured numbers, and generic reusability. Propose a clean DRAFT_PATCH without inventing metrics.',
                'coedit',
              )
            }
            className="cursor-pointer min-h-[40px] px-3 py-1.5 border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)] font-mono text-[12px] text-[var(--fg)] rounded-[5px] inline-flex items-center gap-1.5"
          >
            <Sparkles className="w-3.5 h-3.5 text-[var(--accent)]" />
            <span>Co-Edit in Step 2 Chat</span>
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
          {readiness.checks.map((chk) => (
            <div
              key={chk.id}
              className="border border-[var(--border)] bg-[var(--bg)] px-3 py-2 rounded-[5px] flex items-start gap-2 min-w-0"
            >
              {chk.passed ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
              ) : (
                <Circle className="w-4 h-4 text-[var(--muted)] shrink-0 mt-0.5" />
              )}
              <div className="min-w-0">
                <div className="font-sans text-[12px] font-medium text-[var(--fg)] break-words">
                  {chk.label}
                </div>
                <div className="font-mono text-[10.5px] text-[var(--muted)] leading-snug break-words">
                  {chk.detail}
                </div>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Post Metadata & Markdown Editor */}
      <section className="border border-[var(--border)] bg-[var(--surface)] p-4 rounded-[6px] space-y-3">
        {session.status === 'exported' && session.draft.publishedPostId && session.draft.slug && (
          <div className="border border-emerald-500/40 bg-emerald-500/10 rounded-[5px] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-[12.5px]">
            <div className="inline-flex items-center gap-2 font-sans text-[var(--fg)]">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span>Linked post ready on Writing desk</span>
            </div>
            <Link
              to={`/writing/${session.draft.slug}`}
              className="font-mono text-[12px] text-[var(--accent-text)] hover:underline inline-flex items-center gap-1"
            >
              <span>Open /writing/{session.draft.slug}</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </Link>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="space-y-1">
            <div className="flex items-center justify-between font-mono text-[11px] text-[var(--muted)]">
              <label>Post Title</label>
              <span className="tabular-nums">{seoTitleLen}/59 SEO</span>
            </div>
            <input
              type="text"
              value={session.draft.title}
              onChange={(e) =>
                updateDraft({
                  title: e.target.value,
                  slug: session.draft.slug || slugifyText(e.target.value),
                })
              }
              placeholder="Sharp, specific engineering title…"
              className="w-full min-h-[42px] bg-[var(--bg)] border border-[var(--border)] px-3 py-2 font-sans text-[13.5px] text-[var(--fg)] rounded-[5px] focus:outline-none focus:border-[var(--accent)]"
            />
          </div>

          <div className="space-y-1">
            <label className="block font-mono text-[11px] text-[var(--muted)]">URL Slug</label>
            <input
              type="text"
              value={session.draft.slug}
              onChange={(e) => updateDraft({ slug: slugifyText(e.target.value) })}
              placeholder="pii-log-redaction-benchmark"
              className="w-full min-h-[42px] bg-[var(--bg)] border border-[var(--border)] px-3 py-2 font-mono text-[12.5px] text-[var(--fg)] rounded-[5px] focus:outline-none focus:border-[var(--accent)]"
            />
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between font-mono text-[11px] text-[var(--muted)]">
              <label>SEO Excerpt</label>
              <span className="tabular-nums">{session.draft.excerpt.length}/155</span>
            </div>
            <input
              type="text"
              value={session.draft.excerpt}
              onChange={(e) => updateDraft({ excerpt: e.target.value, summary: e.target.value })}
              placeholder="1-sentence summary grounded in measured results…"
              className="w-full min-h-[42px] bg-[var(--bg)] border border-[var(--border)] px-3 py-2 font-sans text-[12.5px] text-[var(--fg)] rounded-[5px] focus:outline-none focus:border-[var(--accent)]"
            />
          </div>

          <div className="space-y-1">
            <label className="block font-mono text-[11px] text-[var(--muted)]">
              Tags (comma-separated)
            </label>
            <input
              type="text"
              value={tagsInput}
              onChange={(e) => {
                setTagsInput(e.target.value);
                updateDraft({
                  tags: e.target.value
                    .split(',')
                    .map((t) => t.trim().toLowerCase())
                    .filter(Boolean)
                    .slice(0, 8),
                });
              }}
              placeholder="privacy, python, benchmarks"
              className="w-full min-h-[42px] bg-[var(--bg)] border border-[var(--border)] px-3 py-2 font-mono text-[12px] text-[var(--fg)] rounded-[5px] focus:outline-none focus:border-[var(--accent)]"
            />
          </div>
        </div>

        {/* Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--border)]">
          <div className="flex items-center border border-[var(--border)] rounded-[5px] overflow-hidden font-mono text-[12px]">
            {(['edit', 'preview', 'split'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setViewMode(m)}
                className={`cursor-pointer min-h-[38px] px-3 py-1 capitalize ${
                  viewMode === m
                    ? 'bg-[var(--fg)] text-[var(--bg)]'
                    : 'bg-[var(--bg)] text-[var(--muted)] hover:text-[var(--fg)]'
                }`}
              >
                {m}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void onSaveSession()}
              disabled={savingSession}
              className="cursor-pointer min-h-[42px] px-3 py-2 border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)] font-sans text-[12.5px] text-[var(--fg)] rounded-[5px] inline-flex items-center gap-1.5"
            >
              {savingSession ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Save className="w-3.5 h-3.5" />
              )}
              <span>Save Lab</span>
            </button>

            <button
              type="button"
              onClick={() => void onSaveAsWritingDraft()}
              disabled={savingPostDraft || !session.draft.body.trim()}
              className="cursor-pointer min-h-[42px] px-3 py-2 border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)] disabled:opacity-40 font-sans text-[12.5px] font-medium text-[var(--fg)] rounded-[5px] inline-flex items-center gap-1.5"
            >
              {savingPostDraft ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <FilePlus2 className="w-3.5 h-3.5" />
              )}
              <span>Save Draft</span>
            </button>

            <button
              type="button"
              onClick={onOpenInPostEditor}
              disabled={!session.draft.body.trim()}
              className="cursor-pointer min-h-[42px] px-3 py-2 border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)] disabled:opacity-40 font-sans text-[12.5px] font-medium text-[var(--fg)] rounded-[5px] inline-flex items-center gap-1.5"
            >
              <span>Post Editor</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={() => void onPublishBlogNow()}
              disabled={publishingBlog || !session.draft.body.trim()}
              className="cursor-pointer min-h-[42px] px-4 py-2 bg-[var(--fg)] text-[var(--bg)] hover:opacity-90 disabled:opacity-40 font-sans text-[12.5px] font-medium rounded-[5px] inline-flex items-center gap-1.5"
            >
              {publishingBlog ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Globe className="w-3.5 h-3.5" />
              )}
              <span>{publishingBlog ? 'Publishing…' : 'Publish Blog Live →'}</span>
            </button>
          </div>
        </div>

        {/* Editor & Preview */}
        <div
          className={`grid gap-4 ${
            viewMode === 'split' ? 'grid-cols-1 lg:grid-cols-2' : 'grid-cols-1'
          }`}
        >
          {viewMode !== 'preview' && (
            <textarea
              value={session.draft.body}
              onChange={(e) => updateDraft({ body: e.target.value })}
              rows={18}
              placeholder="Write or co-edit your Markdown post here. Click '+ Insert Metrics & Notes' and '+ Insert GitHub & Colab' above to pull in verified evidence…"
              className="w-full bg-[var(--bg)] border border-[var(--border)] p-3.5 font-mono text-[12.5px] leading-relaxed text-[var(--fg)] rounded-[5px] focus:outline-none focus:border-[var(--accent)]"
            />
          )}

          {viewMode !== 'edit' && (
            <div className="border border-[var(--border)] bg-[var(--bg)] p-4 rounded-[5px] max-h-[520px] overflow-y-auto min-w-0">
              {session.draft.body.trim() ? (
                <MarkdownRenderer content={session.draft.body} />
              ) : (
                <p className="font-sans text-[13px] text-[var(--muted)]">
                  Preview will appear here as you draft or apply co-edited patches.
                </p>
              )}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
