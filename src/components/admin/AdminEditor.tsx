import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MarkdownRenderer } from '../MarkdownRenderer.tsx';
import { auth } from '../../firebase.ts';
import {
  fetchFullItemBody,
  savePost,
  saveProject,
  uploadMediaToFirestore,
} from '../../services/firestoreService.ts';
import type { Post, Project, PublishStatus } from '../../types.ts';
import { computeReadTime, formatDate, slugify } from '../../utils/markdown.ts';
import { resolvePostExcerpt, truncateAtWordBoundary } from '../../utils/seoFormatting.ts';
import { useToast } from './AdminToast.tsx';

interface AdminEditorProps {
  mode: 'post' | 'project';
  initialItem?: Post | Project | null;
  onClose: () => void;
  onSaved: (item: Post | Project) => void;
  existingTags: string[];
  existingStacks?: string[];
  existingSlugs?: string[];
  existingSeries?: string[];
}

function toLocalDateString(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function toDateInputValue(iso?: string): string {
  if (!iso) return '';
  const trimmed = iso.trim();
  const parsed = new Date(trimmed);
  if (!Number.isNaN(parsed.getTime())) {
    return toLocalDateString(parsed);
  }
  const ymd = /^(\d{4}-\d{2}-\d{2})/.exec(trimmed);
  return ymd ? ymd[1] : '';
}

function fromDateInputValue(dateStr: string): string {
  const trimmed = dateStr.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return '';
  return `${trimmed}T12:00:00.000Z`;
}

const TECHNICAL_POST_TEMPLATE = `## Problem

State the specific engineering bottleneck, scaling hurdle, or failure mode clearly.

## What I tried

Initial hypotheses, patterns evaluated, and the experiments run.

## What broke

Edge cases encountered, race conditions, memory leaks, or unhandled states.

## What worked

The final architecture or fix that stabilized the system.

## Numbers

Latency deltas, throughput, error rate drops, or cost efficiency.
`;

const NOTE_TEMPLATE = `A brief note, observation, or architectural principle.
`;

const PROJECT_TEMPLATE = `## Problem

What business problem or technical bottleneck required this system to exist?

## Constraints

- Latency, token throughput, or concurrency limits.
- Security, memory, or budget boundaries.

## What I built

Component architecture, data pipelines, and runtime responsibilities.

## What went wrong

Key failure modes caught during staging or production and how they were resolved.

## Result

Measurable latency drops, cost reductions, or adoption metrics.
`;

export function AdminEditor({
  mode,
  initialItem,
  onClose,
  onSaved,
  existingTags,
  existingStacks = [],
  existingSlugs = [],
  existingSeries = [],
}: AdminEditorProps) {
  const { toast } = useToast();

  const isPost = mode === 'post';
  const initialPost = isPost ? (initialItem as Post | undefined) : undefined;
  const initialProject = !isPost ? (initialItem as Project | undefined) : undefined;

  // Form State
  const [id, setId] = useState<string>(initialItem?.id || '');
  const [title, setTitle] = useState<string>(initialItem?.title || '');
  const [slug, setSlug] = useState<string>(initialItem?.slug || '');
  const [slugManual, setSlugManual] = useState<boolean>(Boolean(initialItem?.slug));
  const [summary, setSummary] = useState<string>(
    isPost ? (initialPost?.summary || '') : (initialProject?.oneLiner || ''),
  );
  const [excerpt, setExcerpt] = useState<string>(
    isPost ? (initialPost?.excerpt || '') : '',
  );
  const [body, setPostBody] = useState<string>(
    initialItem?.body || (isPost ? TECHNICAL_POST_TEMPLATE : PROJECT_TEMPLATE),
  );
  const [tags, setTags] = useState<string[]>(
    isPost ? (initialPost?.tags || []) : (initialProject?.stack || []),
  );
  const [status, setStatus] = useState<PublishStatus>(initialItem?.status || 'draft');
  const [publishedAt, setPublishedAt] = useState<string>(initialPost?.publishedAt || '');
  const [postOrderInput, setPostOrderInput] = useState<string>(
    typeof initialPost?.order === 'number' && Number.isFinite(initialPost.order)
      ? String(initialPost.order)
      : '',
  );
  const [series, setSeries] = useState<string>(initialPost?.series || '');
  const [seriesOrderInput, setSeriesOrderInput] = useState<string>(
    typeof initialPost?.seriesOrder === 'number' && Number.isFinite(initialPost.seriesOrder) && initialPost.seriesOrder > 0
      ? String(initialPost.seriesOrder)
      : '',
  );
  const [coverImageUrl, setCoverImageUrl] = useState<string>(
    initialItem?.coverImageUrl || '',
  );

  // Project extra fields
  const [repoUrl, setRepoUrl] = useState<string>(initialProject?.links.repo || '');
  const [demoUrl, setDemoUrl] = useState<string>(initialProject?.links.demo || '');
  const [order, setOrder] = useState<number>(initialProject?.order ?? 1);

  // UI state
  const [saveState, setSaveState] = useState<'saved' | 'saving' | 'unsaved'>('saved');
  const [isDirty, setIsDirty] = useState<boolean>(false);
  const [showDetails, setShowDetails] = useState<boolean>(false);
  const [showPublishConfirm, setShowPublishConfirm] = useState<boolean>(false);
  const [showTemplateMenu, setShowTemplateMenu] = useState<boolean>(false);
  const [showPlusMenu, setShowPlusMenu] = useState<boolean>(false);
  const [previewActive, setPreviewActive] = useState<boolean>(false);
  const [suggesting, setSuggesting] = useState<boolean>(false);
  const [uploadingImage, setUploadingImage] = useState<boolean>(false);
  const [loadingFullBody, setLoadingFullBody] = useState<boolean>(
    Boolean(initialItem?.id && initialItem.bodyChunkCount && initialItem.bodyChunkCount > 0),
  );
  const [tagInput, setTagInput] = useState<string>('');

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const autosaveTimerRef = useRef<number | null>(null);
  const savingLockRef = useRef<boolean>(false);

  // Auto-generate slug from title unless manually edited
  const handleTitleChange = (val: string) => {
    setTitle(val);
    setIsDirty(true);
    setSaveState('unsaved');
    if (!slugManual) {
      setSlug(slugify(val));
    }
  };

  const handleBodyChange = (val: string) => {
    if (loadingFullBody) return;
    setPostBody(val);
    setIsDirty(true);
    setSaveState('unsaved');
  };

  // Hydrate full body when opening a multi-chunk article
  useEffect(() => {
    const chunkCount = initialItem?.bodyChunkCount || 0;
    if (!initialItem?.id || chunkCount <= 0) {
      setLoadingFullBody(false);
      return;
    }
    let cancelled = false;
    setLoadingFullBody(true);
    fetchFullItemBody(
      isPost ? 'posts' : 'projects',
      initialItem.id,
      initialItem.body,
      chunkCount,
      initialItem.status,
    )
      .then((full) => {
        if (!cancelled) {
          setPostBody(full);
          setLoadingFullBody(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setLoadingFullBody(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [initialItem?.id, initialItem?.bodyChunkCount, initialItem?.body, initialItem?.status, isPost]);

  // Word count, character count & read time
  const stats = useMemo(() => {
    const words = body
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/`[^`]*`/g, ' ')
      .replace(/[#>*_[\]()~-]/g, ' ')
      .trim()
      .split(/\s+/)
      .filter(Boolean).length;
    const readTime = computeReadTime(body);
    return { words, chars: body.length, readTime };
  }, [body]);

  // Core save routine
  const performSave = useCallback(
    async (targetStatus: PublishStatus, isAutoSave = false): Promise<Post | Project | null> => {
      if (loadingFullBody) {
        return null;
      }

      if (autosaveTimerRef.current) {
        window.clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = null;
      }

      if (isAutoSave && !id && !title.trim()) {
        return null;
      }

      if (!title.trim() && !isAutoSave) {
        toast('Please enter a title before saving.', 'error');
        return null;
      }

      if (savingLockRef.current) {
        if (!isAutoSave) {
          toast('A save is already in progress, please try again in a moment.', 'info');
        }
        return null;
      }

      let baseSlug = slugify(slug.trim() || title) || `${isPost ? 'post' : 'project'}-${Date.now().toString(36)}`;
      baseSlug = baseSlug.slice(0, 135).replace(/^-+|-+$/g, '') || `${isPost ? 'post' : 'project'}-${Date.now().toString(36)}`;

      let cleanSlug = baseSlug;
      if (existingSlugs.length > 0) {
        const slugSet = new Set(existingSlugs.map((s) => s.toLowerCase()));
        let suffix = 2;
        while (slugSet.has(cleanSlug.toLowerCase())) {
          cleanSlug = `${baseSlug.slice(0, 125)}-${suffix}`;
          suffix += 1;
        }
      }

      // Auto-fill summary at a clean word boundary if empty
      let finalSummary = summary.trim().slice(0, 500);
      if (!finalSummary) {
        finalSummary = resolvePostExcerpt({ summary: '', body, title }, 155);
      }

      const finalExcerpt = excerpt.trim()
        ? truncateAtWordBoundary(excerpt.trim(), 155)
        : undefined;

      savingLockRef.current = true;
      setSaveState('saving');
      try {
        if (isPost) {
          const isPublishing = targetStatus === 'published';
          const pubDate = isPublishing
            ? publishedAt || new Date().toISOString()
            : publishedAt;

          const parsedPostOrder =
            postOrderInput.trim() !== '' && Number.isFinite(Number(postOrderInput.trim()))
              ? Math.max(0, Math.round(Number(postOrderInput.trim())))
              : undefined;
          const cleanSeriesName = series.trim();
          const parsedSeriesOrder =
            cleanSeriesName &&
            seriesOrderInput.trim() !== '' &&
            Number.isFinite(Number(seriesOrderInput.trim()))
              ? Math.max(1, Math.round(Number(seriesOrderInput.trim())))
              : undefined;

          const saved = await savePost({
            id: id || undefined,
            slug: cleanSlug,
            title: title.trim() || 'Untitled Post',
            summary: finalSummary,
            excerpt: finalExcerpt,
            body,
            tags,
            status: targetStatus,
            existingPublishedAt: pubDate,
            coverImageUrl: coverImageUrl.trim() || undefined,
            order: parsedPostOrder,
            series: cleanSeriesName || undefined,
            seriesOrder: parsedSeriesOrder,
          });

          setId(saved.id);
          setSlug(saved.slug);
          setExcerpt(saved.excerpt || '');
          setStatus(saved.status);
          setPublishedAt(saved.publishedAt);
          setPostOrderInput(typeof saved.order === 'number' ? String(saved.order) : '');
          setSeries(saved.series || '');
          setSeriesOrderInput(typeof saved.seriesOrder === 'number' ? String(saved.seriesOrder) : '');
          setIsDirty(false);
          setSaveState('saved');
          onSaved(saved);
          return saved;
        } else {
          const saved = await saveProject({
            id: id || undefined,
            slug: cleanSlug,
            title: title.trim() || 'Untitled Project',
            oneLiner: finalSummary,
            stack: tags,
            repoUrl: repoUrl.trim() || undefined,
            demoUrl: demoUrl.trim() || undefined,
            order: Number(order) || 1,
            body,
            status: targetStatus,
            coverImageUrl: coverImageUrl.trim() || undefined,
          });

          setId(saved.id);
          setSlug(saved.slug);
          setStatus(saved.status);
          setIsDirty(false);
          setSaveState('saved');
          onSaved(saved);
          return saved;
        }
      } catch (err) {
        setSaveState('unsaved');
        let msg = err instanceof Error ? err.message : 'Save failed';
        try {
          const parsed = JSON.parse(msg) as { error?: string };
          if (parsed && typeof parsed.error === 'string') {
            msg = parsed.error;
          }
        } catch {}
        if (!isAutoSave) {
          toast(msg, 'error');
        }
        return null;
      } finally {
        savingLockRef.current = false;
      }
    },
    [
      title,
      slug,
      summary,
      excerpt,
      body,
      tags,
      isPost,
      id,
      publishedAt,
      postOrderInput,
      series,
      seriesOrderInput,
      coverImageUrl,
      repoUrl,
      demoUrl,
      order,
      loadingFullBody,
      existingSlugs,
      onSaved,
      toast,
    ],
  );

  // Autosave 3 seconds after typing stops (only once a title or existing id is present)
  useEffect(() => {
    if (!isDirty || showPublishConfirm) return;
    if (!id && !title.trim()) return;
    if (autosaveTimerRef.current) {
      window.clearTimeout(autosaveTimerRef.current);
    }
    autosaveTimerRef.current = window.setTimeout(() => {
      void performSave(status, true);
    }, 3000);

    return () => {
      if (autosaveTimerRef.current) {
        window.clearTimeout(autosaveTimerRef.current);
      }
    };
  }, [body, title, id, isDirty, showPublishConfirm, performSave, status]);

  // Keyboard shortcut Ctrl/Cmd+S
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void performSave(status, false).then((res) => {
          if (res) toast('Saved to Firestore.', 'success');
        });
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [performSave, status, toast]);

  // Warn before leaving with unsaved changes
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (isDirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [isDirty]);

  const handleClose = () => {
    if (isDirty) {
      const confirmLeave = window.confirm(
        'You have unsaved edits. Are you sure you want to leave without saving?',
      );
      if (!confirmLeave) return;
    }
    onClose();
  };

  // Formatting toolbar helpers
  const insertTextAtCursor = (prefix: string, suffix = '', defaultText = '') => {
    const el = textareaRef.current;
    if (!el) return;
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const selected = body.slice(start, end) || defaultText;
    const replacement = `${prefix}${selected}${suffix}`;
    const nextBody = body.slice(0, start) + replacement + body.slice(end);
    setPostBody(nextBody);
    setIsDirty(true);
    setSaveState('unsaved');

    window.requestAnimationFrame(() => {
      el.focus();
      const newPos = start + prefix.length + selected.length;
      el.setSelectionRange(newPos, newPos);
    });
  };

  // Image upload handler (uploads to media and inserts /api/media/:id)
  const handleUploadImageFile = async (file: File) => {
    setUploadingImage(true);
    try {
      const media = await uploadMediaToFirestore(file, file.name);
      // Per Section 6: store image in media collection, referenced by ID from posts/projects. Never embed base64.
      const snippet = `\n![${media.name}](/api/media/${media.id})\n`;
      insertTextAtCursor(snippet, '', '');
      toast(`Inserted image "${media.name}".`, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to upload image';
      toast(msg, 'error');
    } finally {
      setUploadingImage(false);
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const files = e.clipboardData.files;
    if (files && files.length > 0) {
      const file = files[0];
      if (file.type.startsWith('image/')) {
        e.preventDefault();
        void handleUploadImageFile(file);
        return;
      }
    }

    const items = e.clipboardData.items;
    if (items && items.length > 0) {
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.kind === 'file' && item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) {
            e.preventDefault();
            void handleUploadImageFile(file);
            return;
          }
        }
      }
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLTextAreaElement>) => {
    const files = e.dataTransfer.files;
    if (files && files.length > 0) {
      const file = files[0];
      if (file.type.startsWith('image/')) {
        e.preventDefault();
        void handleUploadImageFile(file);
      }
    }
  };

  // Gemini API suggestion (admin-authenticated)
  const handleSuggest = async () => {
    if (!title.trim() && !body.trim()) {
      toast('Add some title or body text first.', 'info');
      return;
    }
    setSuggesting(true);
    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) {
        throw new Error('Admin session required. Please sign in again.');
      }
      const res = await fetch('/api/gemini/suggest', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ title, body, mode }),
      });
      if (!res.ok) {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errData.error || 'Failed to get suggestions');
      }
      const data = (await res.json()) as { summary?: string; tags?: string[] };
      if (data.summary) {
        setSummary(data.summary);
      }
      if (Array.isArray(data.tags) && data.tags.length > 0) {
        setTags((prev) => Array.from(new Set([...prev, ...data.tags!])));
      }
      setIsDirty(true);
      setSaveState('unsaved');
      toast('Generated summary and tags using Gemini.', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to suggest tags/summary.', 'error');
    } finally {
      setSuggesting(false);
    }
  };

  const handleAddTag = (raw: string) => {
    const parts = raw
      .split(',')
      .map((item) => item.trim().toLowerCase())
      .filter(Boolean);
    if (parts.length === 0) {
      setTagInput('');
      return;
    }
    const nextTags = [...tags];
    let changed = false;
    for (const part of parts) {
      if (!nextTags.includes(part)) {
        nextTags.push(part);
        changed = true;
      }
    }
    if (changed) {
      setTags(nextTags);
      setIsDirty(true);
      setSaveState('unsaved');
    }
    setTagInput('');
  };

  const handleTagInputChange = (val: string) => {
    if (val.includes(',')) {
      const segments = val.split(',');
      const completed = segments.slice(0, -1).join(',');
      const trailing = segments[segments.length - 1];
      if (completed.trim()) {
        handleAddTag(completed);
      }
      setTagInput(trailing);
      return;
    }
    setTagInput(val);
  };

  const handleRemoveTag = (target: string) => {
    setTags(tags.filter((t) => t !== target));
    setIsDirty(true);
    setSaveState('unsaved');
  };

  const suggestedPool = isPost ? existingTags : existingStacks;
  const filteredSuggestions = suggestedPool.filter(
    (s) => !tags.includes(s) && s.toLowerCase().includes(tagInput.toLowerCase()),
  );
  const filteredSeriesSuggestions = existingSeries.filter(
    (s) => s.toLowerCase() !== series.trim().toLowerCase(),
  );

  const finalPublicUrl = isPost
    ? `/writing/${slug || slugify(title) || 'draft'}`
    : `/work/${slug || slugify(title) || 'draft'}`;

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-[var(--bg)] text-[var(--fg)]">
      {/* Top Bar: Back, Status, Words, Size, Preview, Details, Publish */}
      <header className="h-[54px] sm:h-[56px] shrink-0 border-b border-[var(--border)] bg-[var(--surface)] px-2.5 sm:px-4 flex items-center justify-between gap-1.5 sm:gap-3">
        {/* Left: Back button & Save Status Indicator */}
        <div className="flex items-center gap-1.5 sm:gap-2.5 min-w-0 shrink-0">
          <button
            type="button"
            onClick={handleClose}
            aria-label="Back to items list"
            title="Back to items list"
            className="cursor-pointer w-9 h-9 sm:w-10 sm:h-10 flex items-center justify-center text-[var(--muted)] hover:text-[var(--fg)] hover:border-[var(--accent)] border border-[var(--border)] bg-[var(--bg)] transition-colors shrink-0"
            style={{ borderRadius: '4px' }}
          >
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <line x1="19" y1="12" x2="5" y2="12" />
              <polyline points="12 19 5 12 12 5" />
            </svg>
          </button>

          <div className="flex items-center gap-1.5 font-mono text-[11.5px] text-[var(--muted)] shrink-0">
            <span
              className={`w-2 h-2 rounded-full ${
                saveState === 'saved'
                  ? 'bg-emerald-500'
                  : saveState === 'saving'
                    ? 'bg-amber-500 animate-pulse'
                    : 'bg-[var(--muted)]'
              }`}
            />
            <span className="hidden sm:inline capitalize">
              {saveState === 'saving'
                ? 'Saving…'
                : saveState === 'saved'
                  ? 'Saved'
                  : 'Unsaved'}
            </span>
          </div>

          <div className="hidden lg:flex items-center gap-2 pl-2 border-l border-[var(--border)] font-mono text-[11.5px] text-[var(--muted)]">
            <span>
              {stats.words.toLocaleString()} words · {stats.chars.toLocaleString()} chars · {stats.readTime} min
            </span>
          </div>
        </div>

        {/* Right: Template Menu, Preview Toggle, Details Drawer, Publish */}
        <div className="flex items-center gap-1 sm:gap-2 shrink-0">
          {/* Insert Template Button */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setShowTemplateMenu((v) => !v)}
              className="cursor-pointer min-h-[36px] sm:min-h-[38px] px-2.5 sm:px-3 font-sans text-[12px] sm:text-[13px] text-[var(--muted)] hover:text-[var(--fg)] border border-[var(--border)] bg-[var(--bg)] flex items-center gap-1 shrink-0"
              style={{ borderRadius: '4px' }}
            >
              <span>Template</span>
              <span className="font-mono text-[10px]">▾</span>
            </button>
            {showTemplateMenu && (
              <>
                <div
                  className="fixed inset-0 z-40"
                  onClick={() => setShowTemplateMenu(false)}
                />
                <div
                  className="absolute right-0 top-full mt-1.5 z-50 w-52 max-w-[calc(100vw-24px)] border border-[var(--border)] bg-[var(--surface)] p-1 shadow-xl font-sans text-[13px]"
                  style={{ borderRadius: '4px' }}
                >
                  {isPost ? (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          insertTextAtCursor(TECHNICAL_POST_TEMPLATE);
                          setShowTemplateMenu(false);
                        }}
                        className="cursor-pointer w-full text-left px-3 py-2 text-[var(--fg)] hover:bg-[var(--bg)] min-h-[40px] flex items-center"
                      >
                        Technical Post
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          insertTextAtCursor(NOTE_TEMPLATE);
                          setShowTemplateMenu(false);
                        }}
                        className="cursor-pointer w-full text-left px-3 py-2 text-[var(--fg)] hover:bg-[var(--bg)] min-h-[40px] flex items-center border-t border-[var(--border)]"
                      >
                        Brief Note
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        insertTextAtCursor(PROJECT_TEMPLATE);
                        setShowTemplateMenu(false);
                      }}
                      className="cursor-pointer w-full text-left px-3 py-2 text-[var(--fg)] hover:bg-[var(--bg)] min-h-[40px] flex items-center"
                    >
                      Project Case Study
                    </button>
                  )}
                </div>
              </>
            )}
          </div>

          {/* Preview Toggle */}
          <button
            type="button"
            onClick={() => setPreviewActive((v) => !v)}
            aria-pressed={previewActive}
            className={`cursor-pointer min-h-[36px] sm:min-h-[38px] px-2.5 sm:px-3 font-sans text-[12px] sm:text-[13px] font-medium border border-[var(--border)] flex items-center gap-1 transition-colors shrink-0 ${
              previewActive
                ? 'bg-[var(--fg)] text-[var(--bg)]'
                : 'bg-[var(--bg)] text-[var(--muted)] hover:text-[var(--fg)]'
            }`}
            style={{ borderRadius: '4px' }}
          >
            <span>Preview</span>
          </button>

          {/* Details Drawer Trigger */}
          <button
            type="button"
            onClick={() => setShowDetails(true)}
            className="cursor-pointer min-h-[36px] sm:min-h-[38px] px-2.5 sm:px-3 font-sans text-[12px] sm:text-[13px] font-medium text-[var(--muted)] hover:text-[var(--fg)] border border-[var(--border)] bg-[var(--bg)] flex items-center gap-1 shrink-0"
            style={{ borderRadius: '4px' }}
          >
            <span>Details</span>
          </button>

          {/* Publish / Update Button */}
          <button
            type="button"
            onClick={() => setShowPublishConfirm(true)}
            disabled={loadingFullBody}
            className="cursor-pointer min-h-[36px] sm:min-h-[38px] px-3 sm:px-4 font-sans text-[12.5px] sm:text-[13.5px] font-semibold bg-[var(--accent)] text-white hover:opacity-90 active:scale-[0.98] disabled:opacity-40 transition-all shrink-0 shadow-xs"
            style={{ borderRadius: '4px' }}
          >
            {status === 'published' ? 'Update' : 'Publish'}
          </button>
        </div>
      </header>

      {/* Main Workspace: Title Input + Body Editor / Split Preview */}
      <div className="flex-1 flex overflow-hidden">
        {/* Editor Pane */}
        <div
          className={`flex-1 flex flex-col min-w-0 bg-[var(--bg)] ${
            previewActive ? 'hidden lg:flex lg:w-1/2 lg:border-r lg:border-[var(--border)]' : 'flex'
          }`}
        >
          {/* Scrollable Document Area */}
          <div className="flex-1 overflow-y-auto px-4 sm:px-10 py-6 sm:py-8 max-w-[840px] w-full mx-auto flex flex-col gap-4">
            {/* Newsreader Large Title Input */}
            <input
              type="text"
              value={title}
              onChange={(e) => handleTitleChange(e.target.value)}
              placeholder={isPost ? 'Title of your post…' : 'Project title…'}
              className="w-full bg-transparent font-serif text-[26px] sm:text-[36px] font-medium tracking-tight text-[var(--fg)] placeholder:text-[var(--muted)]/50 focus:outline-none border-b border-transparent focus:border-[var(--border)] pb-2 transition-colors"
            />

            {/* Markdown Body Textarea */}
            <textarea
              ref={textareaRef}
              value={loadingFullBody ? 'Loading full article content…' : body}
              readOnly={loadingFullBody}
              onChange={(e) => handleBodyChange(e.target.value)}
              onPaste={handlePaste}
              onDrop={handleDrop}
              placeholder="Write in Markdown as long as you like. Paste or drag images here to upload automatically…"
              className="flex-1 min-h-[440px] w-full bg-transparent font-mono text-[14px] sm:text-[14.5px] leading-relaxed text-[var(--fg)] placeholder:text-[var(--muted)]/50 focus:outline-none resize-none pt-2"
            />
          </div>

          {/* Sticky Formatting Bar: Full features available on all screen sizes */}
          <div className="border-t border-[var(--border)] bg-[var(--surface)] px-2 sm:px-3 py-1 flex items-center justify-between gap-1 overflow-x-auto no-scrollbar shrink-0">
            <div className="flex items-center gap-0.5 shrink-0">
              <button
                type="button"
                onClick={() => insertTextAtCursor('## ', '', 'Heading 2')}
                title="Heading 2"
                className="cursor-pointer min-h-[38px] min-w-[36px] px-1.5 font-mono text-[12.5px] font-bold text-[var(--muted)] hover:text-[var(--fg)] hover:bg-[var(--bg)] transition-colors"
                style={{ borderRadius: '3px' }}
              >
                H2
              </button>
              <button
                type="button"
                onClick={() => insertTextAtCursor('### ', '', 'Heading 3')}
                title="Heading 3"
                className="cursor-pointer min-h-[38px] min-w-[36px] px-1.5 font-mono text-[11.5px] font-bold text-[var(--muted)] hover:text-[var(--fg)] hover:bg-[var(--bg)] transition-colors"
                style={{ borderRadius: '3px' }}
              >
                H3
              </button>
              <span className="w-px h-4 bg-[var(--border)] mx-1" />
              <button
                type="button"
                onClick={() => insertTextAtCursor('**', '**', 'bold')}
                title="Bold"
                className="cursor-pointer min-h-[38px] min-w-[34px] px-1.5 font-sans font-bold text-[13px] text-[var(--muted)] hover:text-[var(--fg)] hover:bg-[var(--bg)] transition-colors"
                style={{ borderRadius: '3px' }}
              >
                B
              </button>
              <button
                type="button"
                onClick={() => insertTextAtCursor('*', '*', 'italic')}
                title="Italic"
                className="cursor-pointer min-h-[38px] min-w-[34px] px-1.5 font-serif italic text-[13px] text-[var(--muted)] hover:text-[var(--fg)] hover:bg-[var(--bg)] transition-colors"
                style={{ borderRadius: '3px' }}
              >
                I
              </button>
              <button
                type="button"
                onClick={() => insertTextAtCursor('`', '`', 'code')}
                title="Inline Code"
                className="cursor-pointer min-h-[38px] min-w-[34px] px-1.5 font-mono text-[11.5px] text-[var(--muted)] hover:text-[var(--fg)] hover:bg-[var(--bg)] transition-colors"
                style={{ borderRadius: '3px' }}
              >
                `c`
              </button>
              <span className="w-px h-4 bg-[var(--border)] mx-1" />
              <button
                type="button"
                onClick={() => insertTextAtCursor('[', '](https://)', 'link')}
                title="Link"
                className="cursor-pointer min-h-[38px] px-2 font-sans text-[12px] text-[var(--muted)] hover:text-[var(--fg)] hover:bg-[var(--bg)] transition-colors"
                style={{ borderRadius: '3px' }}
              >
                Link
              </button>
              <button
                type="button"
                onClick={() => insertTextAtCursor('- ', '', 'List item')}
                title="Bullet List"
                className="cursor-pointer min-h-[38px] px-2 font-mono text-[12px] text-[var(--muted)] hover:text-[var(--fg)] hover:bg-[var(--bg)] transition-colors"
                style={{ borderRadius: '3px' }}
              >
                • List
              </button>
              <button
                type="button"
                onClick={() => insertTextAtCursor('1. ', '', 'Numbered item')}
                title="Numbered List"
                className="cursor-pointer min-h-[38px] px-2 font-mono text-[11.5px] text-[var(--muted)] hover:text-[var(--fg)] hover:bg-[var(--bg)] transition-colors"
                style={{ borderRadius: '3px' }}
              >
                1. List
              </button>
              <button
                type="button"
                onClick={() => insertTextAtCursor('> ', '', 'Quote text')}
                title="Quote"
                className="cursor-pointer min-h-[38px] px-2 font-serif italic text-[12.5px] text-[var(--muted)] hover:text-[var(--fg)] hover:bg-[var(--bg)] transition-colors"
                style={{ borderRadius: '3px' }}
              >
                “ Quote
              </button>
              <button
                type="button"
                onClick={() => insertTextAtCursor('```ts\n', '\n```', '// code here')}
                title="Code Block"
                className="cursor-pointer min-h-[38px] px-2 font-mono text-[11.5px] text-[var(--muted)] hover:text-[var(--fg)] hover:bg-[var(--bg)] transition-colors"
                style={{ borderRadius: '3px' }}
              >
                ``` Block
              </button>
              <button
                type="button"
                onClick={() => insertTextAtCursor('> [!NOTE]\n> ', '', 'Callout notice')}
                title="Callout"
                className="cursor-pointer min-h-[38px] px-2 font-sans text-[12px] text-[var(--muted)] hover:text-[var(--fg)] hover:bg-[var(--bg)] transition-colors"
                style={{ borderRadius: '3px' }}
              >
                Callout
              </button>
              <button
                type="button"
                onClick={() =>
                  insertTextAtCursor(
                    '```mermaid\n',
                    '\n```',
                    'flowchart LR\n  A[Input] --> B[Process] --> C[Output]',
                  )
                }
                title="Mermaid Diagram"
                className="cursor-pointer min-h-[38px] px-2 font-sans text-[12px] text-[var(--muted)] hover:text-[var(--fg)] hover:bg-[var(--bg)] transition-colors"
                style={{ borderRadius: '3px' }}
              >
                Diagram
              </button>
            </div>

            {/* Device Image Uploader Tool */}
            <label className="cursor-pointer min-h-[38px] px-2.5 font-sans text-[12px] text-[var(--muted)] hover:text-[var(--fg)] flex items-center gap-1.5 shrink-0 border-l border-[var(--border)] pl-2">
              <input
                type="file"
                accept="image/*,.svg"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleUploadImageFile(f);
                }}
              />
              <svg
                width="15"
                height="15"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
                <circle cx="8.5" cy="8.5" r="1.5" />
                <polyline points="21 15 16 10 5 21" />
              </svg>
              <span>{uploadingImage ? 'Uploading…' : 'Attach image'}</span>
            </label>
          </div>
        </div>

        {/* Live Preview Pane */}
        {previewActive && (
          <div className="flex-1 overflow-y-auto px-4 sm:px-10 py-6 sm:py-8 bg-[var(--bg)] max-w-[840px] w-full mx-auto">
            <div className="flex items-center justify-between pb-3 mb-6 border-b border-[var(--border)] font-mono text-[11.5px] text-[var(--muted)]">
              <span>Preview Mode (Read-only)</span>
              <button
                type="button"
                onClick={() => setPreviewActive(false)}
                className="cursor-pointer text-[var(--accent)] hover:underline underline-offset-4 font-sans text-[12px]"
              >
                ← Return to editing
              </button>
            </div>
            <h1 className="font-serif text-[28px] sm:text-[38px] font-medium tracking-tight text-[var(--fg)] mb-6 leading-tight">
              {title || 'Untitled'}
            </h1>
            <article className="editorial-prose">
              <MarkdownRenderer content={body} />
            </article>
          </div>
        )}
      </div>

      {/* Details Sheet: Bottom Sheet on Mobile, Slide-Over Panel on Desktop */}
      {showDetails && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="details-title"
          className="fixed inset-0 z-50 flex justify-end bg-black/40 backdrop-blur-xs transition-opacity"
        >
          <div
            className="w-full sm:max-w-[460px] h-full bg-[var(--surface)] border-l border-[var(--border)] p-6 overflow-y-auto flex flex-col justify-between shadow-2xl"
          >
            <div className="space-y-6">
              <div className="flex items-center justify-between pb-4 border-b border-[var(--border)]">
                <h2 id="details-title" className="font-serif text-[20px] font-medium text-[var(--fg)]">
                  {isPost ? 'Post Details' : 'Project Details'}
                </h2>
                <button
                  type="button"
                  onClick={() => setShowDetails(false)}
                  aria-label="Close details panel"
                  className="cursor-pointer min-w-[44px] min-h-[44px] flex items-center justify-center text-[var(--muted)] hover:text-[var(--fg)] font-mono text-[16px]"
                >
                  ✕
                </button>
              </div>

              {/* Gemini AI Assistant Button */}
              <div>
                <button
                  type="button"
                  onClick={handleSuggest}
                  disabled={suggesting}
                  className="w-full cursor-pointer min-h-[44px] px-4 font-sans text-[13px] font-medium border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)] text-[var(--fg)] flex items-center justify-center gap-2 transition-colors"
                  style={{ borderRadius: '4px' }}
                >
                  <span>{suggesting ? 'Analyzing content…' : 'Suggest summary & tags (Gemini)'}</span>
                </button>
              </div>

              {/* Slug */}
              <div className="space-y-1.5">
                <label htmlFor="details-slug" className="block font-sans text-[13px] font-medium text-[var(--fg)]">
                  URL Slug
                </label>
                <input
                  id="details-slug"
                  type="text"
                  value={slug}
                  onChange={(e) => {
                    setSlugManual(true);
                    setSlug(slugify(e.target.value));
                    setIsDirty(true);
                    setSaveState('unsaved');
                  }}
                  placeholder="post-slug-here"
                  className="w-full bg-[var(--bg)] border border-[var(--border)] px-3 py-2 font-mono text-[13px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
                  style={{ borderRadius: '4px' }}
                />
                <p className="font-mono text-[11.5px] text-[var(--muted)] truncate">
                  Final URL: {finalPublicUrl}
                </p>
              </div>

              {/* Publish Date (Posts only) */}
              {isPost && (
                <div className="space-y-1.5">
                  <label htmlFor="details-published-at" className="block font-sans text-[13px] font-medium text-[var(--fg)]">
                    Publish Date
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      id="details-published-at"
                      type="date"
                      value={toDateInputValue(publishedAt)}
                      onChange={(e) => {
                        const nextIso = fromDateInputValue(e.target.value);
                        setPublishedAt(nextIso);
                        setIsDirty(true);
                        setSaveState('unsaved');
                      }}
                      className="flex-1 bg-[var(--bg)] border border-[var(--border)] px-3 py-2 font-mono text-[13px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
                      style={{ borderRadius: '4px' }}
                    />
                    <button
                      type="button"
                      onClick={() => {
                        setPublishedAt(new Date().toISOString());
                        setIsDirty(true);
                        setSaveState('unsaved');
                      }}
                      className="cursor-pointer min-h-[38px] px-3 font-sans text-[12px] text-[var(--muted)] hover:text-[var(--fg)] border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)] shrink-0"
                      style={{ borderRadius: '4px' }}
                    >
                      Today
                    </button>
                    {status === 'draft' && publishedAt && (
                      <button
                        type="button"
                        onClick={() => {
                          setPublishedAt('');
                          setIsDirty(true);
                          setSaveState('unsaved');
                        }}
                        className="cursor-pointer min-h-[38px] px-2.5 font-sans text-[12px] text-[var(--muted)] hover:text-rose-500 border border-[var(--border)] bg-[var(--bg)] shrink-0"
                        style={{ borderRadius: '4px' }}
                      >
                        Clear
                      </button>
                    )}
                  </div>
                  <p className="font-mono text-[11.5px] text-[var(--muted)]">
                    {publishedAt
                      ? `Shown on blog: ${formatDate(publishedAt)}`
                      : 'Auto-set to today when published, or pick any backdate above.'}
                  </p>
                </div>
              )}

              {/* Summary / One-Liner */}
              <div className="space-y-1.5">
                <label htmlFor="details-summary" className="block font-sans text-[13px] font-medium text-[var(--fg)]">
                  {isPost ? 'Summary' : 'One-Liner Overview'}
                </label>
                <textarea
                  id="details-summary"
                  value={summary}
                  onChange={(e) => {
                    setSummary(e.target.value);
                    setIsDirty(true);
                    setSaveState('unsaved');
                  }}
                  rows={3}
                  placeholder="A concise synopsis of this post or project…"
                  className="w-full bg-[var(--bg)] border border-[var(--border)] px-3 py-2 font-sans text-[13.5px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)] resize-none"
                  style={{ borderRadius: '4px' }}
                />
              </div>

              {/* Optional SEO Excerpt (Posts only, max 155 chars) */}
              {isPost && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="details-excerpt" className="block font-sans text-[13px] font-medium text-[var(--fg)]">
                      SEO Excerpt (optional)
                    </label>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[11px] text-[var(--muted)]">
                        {excerpt.length}/155
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          const generated = resolvePostExcerpt({ summary: '', body, title }, 155);
                          setExcerpt(generated);
                          setIsDirty(true);
                          setSaveState('unsaved');
                        }}
                        className="cursor-pointer px-2 py-0.5 font-mono text-[11px] text-[var(--muted)] hover:text-[var(--fg)] border border-[var(--border)] bg-[var(--bg)]"
                        style={{ borderRadius: '3px' }}
                      >
                        Auto-fill
                      </button>
                    </div>
                  </div>
                  <textarea
                    id="details-excerpt"
                    value={excerpt}
                    maxLength={155}
                    onChange={(e) => {
                      setExcerpt(e.target.value.slice(0, 155));
                      setIsDirty(true);
                      setSaveState('unsaved');
                    }}
                    rows={2}
                    placeholder="Word-boundary preview used for /writing cards & search meta descriptions (auto-generated if blank)…"
                    className="w-full bg-[var(--bg)] border border-[var(--border)] px-3 py-2 font-sans text-[13px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)] resize-none"
                    style={{ borderRadius: '4px' }}
                  />
                </div>
              )}

              {/* Post Display Priority & Blog Series (Posts only) */}
              {isPost && (
                <div className="space-y-4 pt-2 border-t border-[var(--border)]">
                  <div className="space-y-1.5">
                    <label htmlFor="details-post-priority" className="block font-sans text-[13px] font-medium text-[var(--fg)]">
                      Display Priority (optional)
                    </label>
                    <div className="flex items-center gap-2">
                      <input
                        id="details-post-priority"
                        type="number"
                        min={1}
                        max={10000}
                        inputMode="numeric"
                        value={postOrderInput}
                        onChange={(e) => {
                          setPostOrderInput(e.target.value);
                          setIsDirty(true);
                          setSaveState('unsaved');
                        }}
                        placeholder="Auto (by date)"
                        className="w-36 bg-[var(--bg)] border border-[var(--border)] px-3 py-2 font-mono text-[13px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
                        style={{ borderRadius: '4px' }}
                      />
                      {postOrderInput && (
                        <button
                          type="button"
                          onClick={() => {
                            setPostOrderInput('');
                            setIsDirty(true);
                            setSaveState('unsaved');
                          }}
                          className="cursor-pointer min-h-[38px] px-2.5 font-sans text-[12px] text-[var(--muted)] hover:text-rose-500 border border-[var(--border)] bg-[var(--bg)]"
                          style={{ borderRadius: '4px' }}
                        >
                          Clear
                        </button>
                      )}
                    </div>
                    <p className="font-mono text-[11.5px] text-[var(--muted)]">
                      1 = shown first, 2 = second, etc. Leave blank for date order.
                    </p>
                  </div>

                  <div className="space-y-2">
                    <label htmlFor="details-series" className="block font-sans text-[13px] font-medium text-[var(--fg)]">
                      Blog Series (optional)
                    </label>
                    <div className="flex items-center gap-2">
                      <input
                        id="details-series"
                        type="text"
                        value={series}
                        onChange={(e) => {
                          setSeries(e.target.value);
                          setIsDirty(true);
                          setSaveState('unsaved');
                        }}
                        placeholder="e.g. How AI Works"
                        className="flex-1 min-w-0 bg-[var(--bg)] border border-[var(--border)] px-3 py-2 font-sans text-[13px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
                        style={{ borderRadius: '4px' }}
                      />
                      <input
                        id="details-series-order"
                        type="number"
                        min={1}
                        max={500}
                        inputMode="numeric"
                        aria-label="Part number in series"
                        value={seriesOrderInput}
                        onChange={(e) => {
                          setSeriesOrderInput(e.target.value);
                          setIsDirty(true);
                          setSaveState('unsaved');
                        }}
                        placeholder="Part #"
                        disabled={!series.trim()}
                        className="w-20 bg-[var(--bg)] border border-[var(--border)] px-2.5 py-2 font-mono text-[13px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)] disabled:opacity-40"
                        style={{ borderRadius: '4px' }}
                      />
                    </div>
                    {filteredSeriesSuggestions.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-0.5">
                        <span className="font-mono text-[11px] text-[var(--muted)] self-center mr-1">
                          Existing:
                        </span>
                        {filteredSeriesSuggestions.slice(0, 5).map((s) => (
                          <button
                            key={s}
                            type="button"
                            onClick={() => {
                              setSeries(s);
                              setIsDirty(true);
                              setSaveState('unsaved');
                            }}
                            className="cursor-pointer border border-[var(--border)] px-2 py-0.5 font-mono text-[11.5px] text-[var(--muted)] hover:text-[var(--fg)] hover:border-[var(--accent)]"
                            style={{ borderRadius: '3px' }}
                          >
                            + {s}
                          </button>
                        ))}
                      </div>
                    )}
                    <p className="font-mono text-[11.5px] text-[var(--muted)]">
                      Posts in the same series automatically link together and group on Writing.
                    </p>
                  </div>
                </div>
              )}

              {/* Tags or Stack */}
              <div className="space-y-2">
                <span className="block font-sans text-[13px] font-medium text-[var(--fg)]">
                  {isPost ? 'Tags' : 'Tech Stack'}
                </span>
                <div
                  className="border border-[var(--border)] bg-[var(--bg)] px-2.5 py-2 flex flex-wrap items-center gap-1.5 min-h-[44px]"
                  style={{ borderRadius: '4px' }}
                >
                  {tags.map((t) => (
                    <span
                      key={t}
                      className="inline-flex items-center gap-1 border border-[var(--border)] bg-[var(--surface)] px-2 py-0.5 font-mono text-[12px] text-[var(--fg)]"
                      style={{ borderRadius: '3px' }}
                    >
                      <span>{t}</span>
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => handleRemoveTag(t)}
                        aria-label={`Remove tag ${t}`}
                        className="cursor-pointer text-[var(--muted)] hover:text-rose-500 font-bold ml-0.5 px-0.5"
                      >
                        ×
                      </button>
                    </span>
                  ))}
                  <div className="flex items-center gap-1.5 flex-1 min-w-[160px]">
                    <input
                      type="text"
                      enterKeyHint="done"
                      autoCapitalize="none"
                      autoCorrect="off"
                      value={tagInput}
                      onChange={(e) => handleTagInputChange(e.target.value)}
                      onKeyDown={(e) => {
                        if (
                          e.key === 'Enter' ||
                          e.key === 'Done' ||
                          e.key === ',' ||
                          e.keyCode === 13
                        ) {
                          e.preventDefault();
                          e.stopPropagation();
                          handleAddTag(tagInput);
                        }
                      }}
                      onBlur={() => {
                        if (tagInput.trim()) {
                          handleAddTag(tagInput);
                        }
                      }}
                      placeholder={tags.length === 0 ? 'Add tag & tap Add…' : 'Add…'}
                      className="flex-1 min-w-[90px] bg-transparent font-mono text-[13px] text-[var(--fg)] focus:outline-none py-1"
                    />
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => handleAddTag(tagInput)}
                      disabled={!tagInput.trim()}
                      className="cursor-pointer min-h-[34px] px-2.5 font-sans text-[12px] font-medium border border-[var(--border)] bg-[var(--surface)] text-[var(--fg)] hover:border-[var(--accent)] hover:text-[var(--accent)] disabled:opacity-40 shrink-0"
                      style={{ borderRadius: '3px' }}
                    >
                      + Add
                    </button>
                  </div>
                </div>

                {/* Suggestions */}
                {filteredSuggestions.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    <span className="font-mono text-[11px] text-[var(--muted)] self-center mr-1">
                      Quick add:
                    </span>
                    {filteredSuggestions.slice(0, 6).map((s) => (
                      <button
                        key={s}
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => handleAddTag(s)}
                        className="cursor-pointer border border-[var(--border)] px-2 py-0.5 font-mono text-[11.5px] text-[var(--muted)] hover:text-[var(--fg)] hover:border-[var(--accent)]"
                        style={{ borderRadius: '3px' }}
                      >
                        + {s}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Cover Image */}
              <div className="space-y-1.5">
                <label htmlFor="details-cover-image" className="block font-sans text-[13px] font-medium text-[var(--fg)]">
                  Cover Image URL
                </label>
                <input
                  id="details-cover-image"
                  type="text"
                  value={coverImageUrl}
                  onChange={(e) => {
                    setCoverImageUrl(e.target.value);
                    setIsDirty(true);
                    setSaveState('unsaved');
                  }}
                  placeholder="/api/media/media_... or https://..."
                  className="w-full bg-[var(--bg)] border border-[var(--border)] px-3 py-2 font-mono text-[12.5px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
                  style={{ borderRadius: '4px' }}
                />
              </div>

              {/* Project Specific: Repo, Demo, Order */}
              {!isPost && (
                <div className="space-y-4 pt-2 border-t border-[var(--border)]">
                  <div className="space-y-1.5">
                    <label htmlFor="details-repo-url" className="block font-sans text-[13px] font-medium text-[var(--fg)]">
                      GitHub Repository URL
                    </label>
                    <input
                      id="details-repo-url"
                      type="url"
                      value={repoUrl}
                      onChange={(e) => {
                        setRepoUrl(e.target.value);
                        setIsDirty(true);
                        setSaveState('unsaved');
                      }}
                      placeholder="https://github.com/username/repo"
                      className="w-full bg-[var(--bg)] border border-[var(--border)] px-3 py-2 font-mono text-[12.5px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
                      style={{ borderRadius: '4px' }}
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor="details-demo-url" className="block font-sans text-[13px] font-medium text-[var(--fg)]">
                      Live Demo / Product URL
                    </label>
                    <input
                      id="details-demo-url"
                      type="url"
                      value={demoUrl}
                      onChange={(e) => {
                        setDemoUrl(e.target.value);
                        setIsDirty(true);
                        setSaveState('unsaved');
                      }}
                      placeholder="https://myproject.com"
                      className="w-full bg-[var(--bg)] border border-[var(--border)] px-3 py-2 font-mono text-[12.5px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
                      style={{ borderRadius: '4px' }}
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor="details-display-order" className="block font-sans text-[13px] font-medium text-[var(--fg)]">
                      Display Priority (1 = first, 2 = second…)
                    </label>
                    <input
                      id="details-display-order"
                      type="number"
                      min={1}
                      max={10000}
                      inputMode="numeric"
                      value={order}
                      onChange={(e) => {
                        setOrder(Number(e.target.value));
                        setIsDirty(true);
                        setSaveState('unsaved');
                      }}
                      className="w-28 bg-[var(--bg)] border border-[var(--border)] px-3 py-2 font-mono text-[13px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
                      style={{ borderRadius: '4px' }}
                    />
                  </div>
                </div>
              )}

              {/* Article Length Stats in Details */}
              <div className="p-3 border border-[var(--border)] bg-[var(--bg)] space-y-1.5">
                <div className="flex items-center justify-between font-mono text-[12px]">
                  <span className="text-[var(--muted)]">Article Length</span>
                  <span className="text-[var(--fg)] font-medium">
                    {stats.words.toLocaleString()} words · {stats.chars.toLocaleString()} chars
                  </span>
                </div>
                <p className="font-sans text-[12px] text-[var(--muted)]">
                  No length limit — long write-ups are automatically chunked cleanly on save.
                </p>
              </div>
            </div>

            <div className="pt-6 border-t border-[var(--border)]">
              <button
                type="button"
                onClick={() => setShowDetails(false)}
                className="w-full cursor-pointer min-h-[44px] font-sans text-[13.5px] font-medium bg-[var(--fg)] text-[var(--bg)] hover:opacity-90 transition-opacity"
                style={{ borderRadius: '4px' }}
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Publish Confirm Modal */}
      {showPublishConfirm && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="confirm-publish-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs"
        >
          <div
            className="w-full max-w-[460px] bg-[var(--surface)] border border-[var(--border)] p-6 space-y-5 shadow-2xl"
            style={{ borderRadius: '4px' }}
          >
            <div className="space-y-1">
              <h2 id="confirm-publish-title" className="font-serif text-[22px] font-medium text-[var(--fg)]">
                {status === 'published' ? 'Update Published Item?' : 'Ready to Publish?'}
              </h2>
              <p className="font-sans text-[13.5px] text-[var(--muted)]">
                {status === 'published'
                  ? 'Changes will be saved and visible publicly immediately.'
                  : 'This item will be marked published and visible on your public website.'}
              </p>
            </div>

            <div className="border border-[var(--border)] bg-[var(--bg)] p-3.5 space-y-2 font-mono text-[12px]">
              <div>
                <span className="text-[var(--muted)]">Title: </span>
                <span className="text-[var(--fg)] font-sans font-medium">{title || 'Untitled'}</span>
              </div>
              <div className="truncate">
                <span className="text-[var(--muted)]">URL: </span>
                <span className="text-[var(--accent)]">{finalPublicUrl}</span>
              </div>
              {isPost && (
                <div className="flex items-center justify-between gap-3">
                  <label htmlFor="confirm-published-at" className="text-[var(--muted)] shrink-0">
                    Publish Date:
                  </label>
                  <input
                    id="confirm-published-at"
                    type="date"
                    value={toDateInputValue(publishedAt || new Date().toISOString())}
                    onChange={(e) => {
                      const nextIso = fromDateInputValue(e.target.value);
                      if (nextIso) {
                        setPublishedAt(nextIso);
                        setIsDirty(true);
                        setSaveState('unsaved');
                      }
                    }}
                    className="bg-[var(--surface)] border border-[var(--border)] px-2 py-1 font-mono text-[12px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
                    style={{ borderRadius: '3px' }}
                  />
                </div>
              )}
              {tags.length > 0 && (
                <div>
                  <span className="text-[var(--muted)]">Tags: </span>
                  <span className="text-[var(--fg)]">{tags.join(', ')}</span>
                </div>
              )}
              <div>
                <span className="text-[var(--muted)]">Length: </span>
                <span className="text-[var(--fg)]">
                  {stats.words.toLocaleString()} words · {stats.readTime} min read
                </span>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setShowPublishConfirm(false)}
                className="cursor-pointer min-h-[44px] px-4 font-sans text-[13.5px] text-[var(--muted)] hover:text-[var(--fg)] border border-[var(--border)] bg-[var(--bg)]"
                style={{ borderRadius: '4px' }}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={async () => {
                  const wasPublished = status === 'published';
                  setShowPublishConfirm(false);
                  const res = await performSave('published');
                  if (res) {
                    toast(
                      wasPublished ? 'Updated successfully.' : 'Published live to website.',
                      'success',
                    );
                  }
                }}
                disabled={loadingFullBody || saveState === 'saving'}
                className="cursor-pointer min-h-[44px] px-5 font-sans text-[13.5px] font-semibold bg-[var(--accent)] text-white hover:opacity-90 active:scale-[0.98] disabled:opacity-40"
                style={{ borderRadius: '4px' }}
              >
                Confirm {status === 'published' ? 'Update' : 'Publish'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
