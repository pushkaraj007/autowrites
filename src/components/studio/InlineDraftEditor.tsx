import { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Download,
  FileCode2,
  Plus,
  Save,
  Send,
  Share2,
  Webhook,
} from 'lucide-react';
import {
  dispatchWebhookPublish,
  loadLocalPublishTargets,
  publishAutopilotDraftLive,
  saveAutopilotDraft,
} from '../../services/autopilotService.ts';
import type {
  AutopilotDraft,
  EditorialPublishTarget,
  Post,
} from '../../types.ts';
import { auditGeneratedArticle, DEFAULT_AUTOPILOT_BEATS } from '../../utils/autopilotAudit.ts';
import { slugifyText } from '../../utils/seoFormatting.ts';
import { MarkdownRenderer } from '../MarkdownRenderer.tsx';
import { useToast } from '../Toast.tsx';

interface InlineDraftEditorProps {
  drafts: AutopilotDraft[];
  selectedDraftId: string | null;
  onSelectDraftId: (id: string | null) => void;
  existingSlugs: string[];
  onDraftSaved: (draft: AutopilotDraft) => void;
  onPostPublished: (post: Post, updatedDraft: AutopilotDraft) => void;
  onSendToSocial: (draft: AutopilotDraft) => void;
}

type ViewMode = 'split' | 'write' | 'preview';

function buildFrontmatterMarkdown(draft: AutopilotDraft): string {
  const safeTitle = draft.title.replace(/"/g, '\\"');
  const safeExcerpt = (draft.excerpt || '').replace(/"/g, '\\"');
  const tagsLine = `[${draft.tags.map((t) => `"${t.replace(/"/g, '')}"`).join(', ')}]`;
  return `---
title: "${safeTitle}"
slug: "${draft.slug}"
date: "${new Date().toISOString().slice(0, 10)}"
excerpt: "${safeExcerpt}"
tags: ${tagsLine}
---

${draft.body}
`;
}

function triggerFileDownload(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function InlineDraftEditor({
  drafts,
  selectedDraftId,
  onSelectDraftId,
  existingSlugs,
  onDraftSaved,
  onPostPublished,
  onSendToSocial,
}: InlineDraftEditorProps) {
  const { toast } = useToast();
  const [viewMode, setViewMode] = useState<ViewMode>('split');
  const [saving, setSaving] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [pushingWebhook, setPushingWebhook] = useState(false);
  const [targets, setTargets] = useState<EditorialPublishTarget[]>([]);
  const [selectedTargetId, setSelectedTargetId] = useState('');

  const activeSourceDraft = useMemo(
    () => drafts.find((d) => d.id === selectedDraftId) || drafts[0] || null,
    [drafts, selectedDraftId],
  );

  const [draftId, setDraftId] = useState<string>('');
  const [title, setTitle] = useState('');
  const [slug, setSlug] = useState('');
  const [excerpt, setExcerpt] = useState('');
  const [summary, setSummary] = useState('');
  const [tagsText, setTagsText] = useState('');
  const [body, setBody] = useState('');
  const [field, setField] = useState<string>(DEFAULT_AUTOPILOT_BEATS[0]);

  useEffect(() => {
    const loaded = loadLocalPublishTargets().filter((t) => t.enabled);
    setTargets(loaded);
    if (loaded.length > 0 && !selectedTargetId) {
      setSelectedTargetId(loaded[0].id);
    }
  }, [selectedTargetId]);

  useEffect(() => {
    if (activeSourceDraft) {
      setDraftId(activeSourceDraft.id);
      setTitle(activeSourceDraft.title);
      setSlug(activeSourceDraft.slug);
      setExcerpt(activeSourceDraft.excerpt);
      setSummary(activeSourceDraft.summary || activeSourceDraft.excerpt);
      setTagsText((activeSourceDraft.tags || []).join(', '));
      setBody(activeSourceDraft.body);
      setField(activeSourceDraft.field || DEFAULT_AUTOPILOT_BEATS[0]);
    }
  }, [activeSourceDraft]);

  const parsedTags = useMemo(
    () =>
      tagsText
        .split(',')
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean)
        .slice(0, 10),
    [tagsText],
  );

  const liveAudit = useMemo(
    () =>
      auditGeneratedArticle({
        title: title || 'Untitled Draft',
        excerpt,
        body,
        sources: activeSourceDraft?.sources || [],
      }),
    [title, excerpt, body, activeSourceDraft?.sources],
  );

  const buildCurrentDraft = (): AutopilotDraft => ({
    id: draftId || `ap_${Date.now().toString(36)}`,
    slug: slug.trim() || slugifyText(title) || `draft-${Date.now().toString(36)}`,
    title: title.trim() || 'Untitled Draft',
    excerpt: excerpt.trim(),
    summary: summary.trim() || excerpt.trim(),
    body,
    tags: parsedTags,
    field,
    narrativeArc: activeSourceDraft?.narrativeArc || 'practitioner-field-notes',
    signalSource: activeSourceDraft?.signalSource,
    isBreakout: Boolean(activeSourceDraft?.isBreakout),
    sources: activeSourceDraft?.sources || [],
    povSummary: activeSourceDraft?.povSummary,
    reviewPassed: liveAudit.passed,
    reviewSummary: liveAudit.reviewerNotes,
    wordCount: liveAudit.wordCount,
    status: activeSourceDraft?.status || 'queued',
    scheduledFor: activeSourceDraft?.scheduledFor,
    publishedPostId: activeSourceDraft?.publishedPostId,
    createdAt: activeSourceDraft?.createdAt || new Date().toISOString(),
  });

  const handleNewBlankDraft = () => {
    onSelectDraftId(null);
    setDraftId(`ap_${Date.now().toString(36)}`);
    setTitle('');
    setSlug('');
    setExcerpt('');
    setSummary('');
    setTagsText('engineering, systems');
    setBody('## Core Observation\n\n');
    setField(DEFAULT_AUTOPILOT_BEATS[0]);
  };

  const handleSave = async () => {
    if (!title.trim() || !body.trim()) {
      toast('Add a title and Markdown body before saving.', 'error');
      return;
    }
    setSaving(true);
    try {
      const saved = await saveAutopilotDraft(buildCurrentDraft());
      setDraftId(saved.id);
      setSlug(saved.slug);
      onDraftSaved(saved);
      onSelectDraftId(saved.id);
      toast('Draft saved to editorial queue.', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to save draft.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handlePublishToPortfolio = async () => {
    if (!title.trim() || !body.trim()) {
      toast('Add a title and body before publishing.', 'error');
      return;
    }
    setPublishing(true);
    try {
      const current = buildCurrentDraft();
      const { post, updatedDraft } = await publishAutopilotDraftLive(current, existingSlugs);
      onPostPublished(post, updatedDraft);
      onSelectDraftId(updatedDraft.id);
      toast(`Published live to portfolio as /writing/${post.slug}`, 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to publish to portfolio.', 'error');
    } finally {
      setPublishing(false);
    }
  };

  const handleWebhookPush = async () => {
    const target = targets.find((t) => t.id === selectedTargetId);
    if (!target) {
      toast('Configure an active webhook target in Voice Lab & Targets first.', 'error');
      return;
    }
    setPushingWebhook(true);
    try {
      const current = buildCurrentDraft();
      const res = await dispatchWebhookPublish({
        target,
        draft: {
          title: current.title,
          slug: current.slug,
          excerpt: current.excerpt,
          summary: current.summary,
          tags: current.tags,
          body: current.body,
          sources: current.sources,
        },
      });
      toast(`Pushed to ${target.name} (HTTP ${res.status}).`, 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Webhook publish failed.', 'error');
    } finally {
      setPushingWebhook(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Header & Queue Selector */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between border-b border-[var(--border)] pb-4">
        <div className="flex flex-wrap items-center gap-2.5">
          <select
            aria-label="Select queued draft"
            value={activeSourceDraft?.id || ''}
            onChange={(e) => onSelectDraftId(e.target.value || null)}
            className="h-9 max-w-[360px] px-3 border border-[var(--border)] bg-[var(--surface)] font-sans text-[13px] text-[var(--fg)] rounded-[3px]"
          >
            {drafts.length === 0 ? (
              <option value="">No queued drafts yet</option>
            ) : (
              drafts.map((d) => (
                <option key={d.id} value={d.id}>
                  [{d.status === 'published' ? 'LIVE' : 'QUEUE'}] {d.title}
                </option>
              ))
            )}
          </select>

          <button
            type="button"
            onClick={handleNewBlankDraft}
            className="cursor-pointer inline-flex h-9 items-center gap-1.5 px-3 border border-[var(--border)] bg-[var(--surface)] font-mono text-[12px] text-[var(--fg)] hover:border-[var(--border-strong)] rounded-[3px]"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New Draft</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center border border-[var(--border)] bg-[var(--surface)] p-0.5 rounded-[3px] font-mono text-[11.5px]">
            {(['write', 'split', 'preview'] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => setViewMode(mode)}
                className={`cursor-pointer px-2.5 py-1 capitalize rounded-[2px] ${
                  viewMode === mode
                    ? 'bg-[var(--fg)] text-[var(--bg)]'
                    : 'text-[var(--muted)] hover:text-[var(--fg)]'
                }`}
              >
                {mode}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => onSendToSocial(buildCurrentDraft())}
            disabled={!body.trim()}
            className="cursor-pointer inline-flex h-8 items-center gap-1.5 px-2.5 border border-[var(--border)] bg-[var(--surface)] font-mono text-[11.5px] text-[var(--fg)] hover:border-[var(--border-strong)] disabled:opacity-45 rounded-[3px]"
          >
            <Share2 className="w-3.5 h-3.5" />
            <span>Social Lab</span>
          </button>

          <button
            type="button"
            onClick={() => {
              const current = buildCurrentDraft();
              triggerFileDownload(`${current.slug}.md`, buildFrontmatterMarkdown(current), 'text/markdown');
            }}
            disabled={!body.trim()}
            title="Download Markdown with YAML frontmatter"
            className="cursor-pointer inline-flex h-8 items-center gap-1 px-2.5 border border-[var(--border)] bg-[var(--surface)] font-mono text-[11.5px] text-[var(--muted)] hover:text-[var(--fg)] disabled:opacity-45 rounded-[3px]"
          >
            <Download className="w-3.5 h-3.5" />
            <span>.md</span>
          </button>

          <button
            type="button"
            onClick={() => {
              const current = buildCurrentDraft();
              triggerFileDownload(`${current.slug}.json`, JSON.stringify(current, null, 2), 'application/json');
            }}
            disabled={!body.trim()}
            title="Download structured JSON"
            className="cursor-pointer inline-flex h-8 items-center gap-1 px-2.5 border border-[var(--border)] bg-[var(--surface)] font-mono text-[11.5px] text-[var(--muted)] hover:text-[var(--fg)] disabled:opacity-45 rounded-[3px]"
          >
            <FileCode2 className="w-3.5 h-3.5" />
            <span>.json</span>
          </button>
        </div>
      </div>

      {/* Live Deterministic Audit Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3 border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 rounded-[3px] font-mono text-[11.5px] tabular-nums">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className={liveAudit.passed ? 'text-emerald-700 dark:text-emerald-400 font-medium' : 'text-[var(--accent)] font-medium'}>
            {liveAudit.passed ? '● PASS' : '● NEEDS EDIT'}
          </span>
          <span className="text-[var(--muted)]">
            Words: <strong className="text-[var(--fg)]">{liveAudit.wordCount}</strong>
          </span>
          <span className="text-[var(--muted)]">
            Burstiness: <strong className="text-[var(--fg)]">{liveAudit.burstinessScore ?? 0}/100</strong>
          </span>
          <span className="text-[var(--muted)]">
            Grounding: <strong className="text-[var(--fg)]">{liveAudit.groundingScore ?? 0}/100</strong>
          </span>
          <span className="text-[var(--muted)]">
            Clichés:{' '}
            <strong className={liveAudit.clichesFound.length > 0 ? 'text-[var(--accent)]' : 'text-[var(--fg)]'}>
              {liveAudit.clichesFound.length}
            </strong>
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={saving}
            className="cursor-pointer inline-flex h-8 items-center gap-1.5 px-3 border border-[var(--border-strong)] bg-[var(--bg)] text-[var(--fg)] hover:border-[var(--fg)] disabled:opacity-50 rounded-[3px]"
          >
            <Save className="w-3.5 h-3.5" />
            <span>{saving ? 'Saving…' : 'Save Draft'}</span>
          </button>

          {targets.length > 0 && (
            <div className="flex items-center gap-1">
              <select
                aria-label="Webhook target"
                value={selectedTargetId}
                onChange={(e) => setSelectedTargetId(e.target.value)}
                className="h-8 px-2 border border-[var(--border)] bg-[var(--bg)] text-[11.5px] text-[var(--fg)] rounded-[3px]"
              >
                {targets.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => void handleWebhookPush()}
                disabled={pushingWebhook}
                className="cursor-pointer inline-flex h-8 items-center gap-1 px-2.5 border border-[var(--border)] bg-[var(--surface)] text-[var(--fg)] hover:border-[var(--accent)] hover:text-[var(--accent)] disabled:opacity-50 rounded-[3px]"
              >
                <Webhook className="w-3.5 h-3.5" />
                <span>{pushingWebhook ? 'Pushing…' : 'Push'}</span>
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={() => void handlePublishToPortfolio()}
            disabled={publishing}
            className="cursor-pointer inline-flex h-8 items-center gap-1.5 px-3.5 bg-[var(--accent)] text-[var(--accent-fg)] font-medium hover:opacity-90 disabled:opacity-50 rounded-[3px]"
          >
            {activeSourceDraft?.status === 'published' ? (
              <CheckCircle2 className="w-3.5 h-3.5" />
            ) : (
              <Send className="w-3.5 h-3.5" />
            )}
            <span>{publishing ? 'Publishing…' : 'Publish to Portfolio'}</span>
          </button>
        </div>
      </div>

      {/* Metadata Fields */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 border border-[var(--border)] bg-[var(--surface)] p-4 rounded-[3px]">
        <div className="space-y-1">
          <label className="font-mono text-[10.5px] uppercase tracking-wider text-[var(--muted)]">
            Article Title
          </label>
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Sharp, concrete engineering headline…"
            className="w-full h-9 px-3 border border-[var(--border)] bg-[var(--bg)] font-serif text-[16px] text-[var(--fg)] rounded-[3px]"
          />
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <div className="space-y-1">
            <label className="font-mono text-[10.5px] uppercase tracking-wider text-[var(--muted)]">
              URL Slug
            </label>
            <input
              type="text"
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
              placeholder="auto-generated-slug"
              className="w-full h-9 px-2.5 border border-[var(--border)] bg-[var(--bg)] font-mono text-[12px] text-[var(--fg)] rounded-[3px]"
            />
          </div>
          <div className="space-y-1">
            <label className="font-mono text-[10.5px] uppercase tracking-wider text-[var(--muted)]">
              Tags (comma-separated)
            </label>
            <input
              type="text"
              value={tagsText}
              onChange={(e) => setTagsText(e.target.value)}
              placeholder="rag, postgres, systems"
              className="w-full h-9 px-2.5 border border-[var(--border)] bg-[var(--bg)] font-mono text-[12px] text-[var(--fg)] rounded-[3px]"
            />
          </div>
        </div>

        <div className="md:col-span-2 space-y-1">
          <div className="flex items-center justify-between">
            <label className="font-mono text-[10.5px] uppercase tracking-wider text-[var(--muted)]">
              Meta Excerpt
            </label>
            <span className="font-mono text-[10.5px] text-[var(--muted)] tabular-nums">
              {excerpt.length}/155
            </span>
          </div>
          <input
            type="text"
            value={excerpt}
            onChange={(e) => {
              setExcerpt(e.target.value);
              if (!summary) setSummary(e.target.value);
            }}
            placeholder="Concise 1-sentence summary for your portfolio feed…"
            className="w-full h-9 px-3 border border-[var(--border)] bg-[var(--bg)] font-sans text-[13px] text-[var(--fg)] rounded-[3px]"
          />
        </div>
      </div>

      {/* Split Markdown Editor + Live Editorial Preview */}
      <div
        className={`grid gap-4 ${
          viewMode === 'split' ? 'grid-cols-1 xl:grid-cols-2' : 'grid-cols-1'
        }`}
      >
        {viewMode !== 'preview' && (
          <div className="border border-[var(--border)] bg-[var(--surface)] rounded-[3px] flex flex-col">
            <div className="px-3.5 py-2 border-b border-[var(--border)] bg-[var(--bg)]/50 flex items-center justify-between font-mono text-[11px] text-[var(--muted)]">
              <span>MARKDOWN SOURCE</span>
              <span>{body.length.toLocaleString()} chars</span>
            </div>
            <textarea
              value={body}
              onChange={(e) => setBody(e.target.value)}
              rows={24}
              placeholder="Write or refine your Markdown essay here…"
              className="w-full flex-1 p-4 bg-transparent font-mono text-[13px] leading-relaxed text-[var(--fg)] focus:outline-none resize-y min-h-[480px]"
            />
          </div>
        )}

        {viewMode !== 'write' && (
          <div className="border border-[var(--border)] bg-[var(--surface)] rounded-[3px] flex flex-col overflow-hidden">
            <div className="px-3.5 py-2 border-b border-[var(--border)] bg-[var(--bg)]/50 font-mono text-[11px] text-[var(--muted)]">
              LIVE EDITORIAL PREVIEW
            </div>
            <div className="p-5 sm:p-6 overflow-y-auto max-h-[680px]">
              <h1 className="font-serif text-[28px] font-medium leading-tight tracking-tight text-[var(--fg)]">
                {title || 'Untitled Draft'}
              </h1>
              {excerpt && (
                <p className="mt-2 font-sans text-[14.5px] text-[var(--muted)] leading-relaxed border-b border-[var(--border)] pb-4">
                  {excerpt}
                </p>
              )}
              <div className="mt-5">
                <MarkdownRenderer content={body || '*Start typing to preview…*'} />
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
