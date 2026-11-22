import { useEffect, useMemo, useState } from 'react';
import { Layout } from '../components/Layout.tsx';
import { AdminAutopilot } from '../components/admin/AdminAutopilot.tsx';
import { AdminBilling } from '../components/admin/AdminBilling.tsx';
import { AdminEditor } from '../components/admin/AdminEditor.tsx';
import { AdminInsights } from '../components/admin/AdminInsights.tsx';
import { AdminMessages } from '../components/admin/AdminMessages.tsx';
import { AdminSettings } from '../components/admin/AdminSettings.tsx';
import { ToastProvider, useToast } from '../components/admin/AdminToast.tsx';
import { useFirebase } from '../contexts/FirebaseContext.tsx';
import {
  fetchBillingDailyLedger,
  fetchBillingGuardConfig,
  fetchServerBillingSummary,
} from '../services/billingService.ts';
import {
  deletePost,
  deleteProject,
  fetchAllPostsAdmin,
  fetchAllProjectsAdmin,
  fetchFullItemBody,
  savePost,
  saveProject,
  updatePostsPriority,
  updateProjectsPriority,
} from '../services/firestoreService.ts';
import { subscribeContactMessagesAdmin } from '../services/socialService.ts';
import type { AutopilotDraft, Post, Project, PublishStatus } from '../types.ts';
import { computeReadTime, formatDate, slugify } from '../utils/markdown.ts';
import { comparePostsByPriority, compareProjectsByPriority } from '../utils/posts.ts';

type AdminTab = 'posts' | 'autopilot' | 'projects' | 'messages' | 'insights' | 'billing' | 'settings';
type FilterStatus = 'all' | 'published' | 'draft';

export function AdminPage() {
  return (
    <ToastProvider>
      <AdminPageInner />
    </ToastProvider>
  );
}

function AdminPageInner() {
  const { user, authReady, isAdmin, authError, signingIn, signInWithGoogle, signOutUser } =
    useFirebase();
  const { toast } = useToast();

  const [currentTab, setCurrentTab] = useState<AdminTab>(() => {
    try {
      const saved = window.sessionStorage.getItem('admin_active_tab');
      if (
        saved === 'posts' ||
        saved === 'autopilot' ||
        saved === 'projects' ||
        saved === 'messages' ||
        saved === 'insights' ||
        saved === 'billing' ||
        saved === 'settings'
      ) {
        return saved;
      }
    } catch {
      // Ignore storage access restrictions
    }
    return 'posts';
  });
  useEffect(() => {
    try {
      window.sessionStorage.setItem('admin_active_tab', currentTab);
    } catch {
      // Ignore storage access restrictions
    }
  }, [currentTab]);
  const [posts, setPosts] = useState<Post[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [messagesCount, setMessagesCount] = useState<number>(0);
  const [loadingList, setLoadingList] = useState(false);

  // Filters & Search
  const [postFilter, setPostFilter] = useState<FilterStatus>('all');
  const [postSearch, setPostSearch] = useState('');
  const [projectFilter, setProjectFilter] = useState<FilterStatus>('all');
  const [projectSearch, setProjectSearch] = useState('');

  // Active Row Menu Dropdown
  const [activeMenuId, setActiveMenuId] = useState<string | null>(null);

  // Editor modal/view
  const [editingMode, setEditingMode] = useState<'post' | 'project' | null>(null);
  const [activeItem, setActiveItem] = useState<Post | Project | null>(null);

  // Load Posts and Projects
  const loadData = async () => {
    setLoadingList(true);
    try {
      const [allPosts, allProjects] = await Promise.all([
        fetchAllPostsAdmin(),
        fetchAllProjectsAdmin(),
      ]);
      setPosts(allPosts);
      setProjects(allProjects);
    } catch {
      toast('Failed to load documents from database.', 'error');
    } finally {
      setLoadingList(false);
    }
  };

  useEffect(() => {
    if (isAdmin) {
      void loadData();

      // Hydrate server-side Zero-Bill guardrails & monthly ledger immediately on admin login
      void Promise.all([
        fetchBillingGuardConfig().catch(() => undefined),
        fetchBillingDailyLedger(30).catch(() => []),
      ])
        .then(([cfg, ledger]) => {
          if (cfg) {
            return fetchServerBillingSummary(cfg, ledger);
          }
          return undefined;
        })
        .catch(() => {
          // Non-blocking background sync
        });

      const unsub = subscribeContactMessagesAdmin((msgs) => {
        setMessagesCount(msgs.length);
      });
      return () => unsub();
    }
  }, [isAdmin]);

  // Close row dropdown menu on outside click
  useEffect(() => {
    const handleWindowClick = () => setActiveMenuId(null);
    window.addEventListener('click', handleWindowClick);
    return () => window.removeEventListener('click', handleWindowClick);
  }, []);

  // Tag & Stack suggestions for editor
  const existingTags = useMemo(() => {
    const set = new Set<string>();
    for (const p of posts) {
      for (const t of p.tags) set.add(t);
    }
    return Array.from(set).sort();
  }, [posts]);

  const existingStacks = useMemo(() => {
    const set = new Set<string>();
    for (const p of projects) {
      for (const s of p.stack) set.add(s);
    }
    return Array.from(set).sort();
  }, [projects]);

  const existingSeries = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of posts) {
      if (p.series && p.series.trim()) {
        const key = p.series.trim().toLowerCase();
        if (!map.has(key)) map.set(key, p.series.trim());
      }
    }
    return Array.from(map.values()).sort((a, b) => a.localeCompare(b));
  }, [posts]);

  // Filtered lists
  const filteredPosts = useMemo(() => {
    const q = postSearch.trim().toLowerCase();
    return posts.filter((p) => {
      if (postFilter !== 'all' && p.status !== postFilter) return false;
      if (!q) return true;
      return (
        p.title.toLowerCase().includes(q) ||
        p.slug.toLowerCase().includes(q) ||
        p.tags.some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [posts, postFilter, postSearch]);

  const filteredProjects = useMemo(() => {
    const q = projectSearch.trim().toLowerCase();
    return projects.filter((p) => {
      if (projectFilter !== 'all' && p.status !== projectFilter) return false;
      if (!q) return true;
      return (
        p.title.toLowerCase().includes(q) ||
        p.slug.toLowerCase().includes(q) ||
        p.stack.some((s) => s.toLowerCase().includes(q))
      );
    });
  }, [projects, projectFilter, projectSearch]);

  // ==========================================
  // Auth Gates
  // ==========================================
  if (!authReady) {
    return (
      <Layout>
        <div className="py-20 text-center font-sans text-[14.5px] text-[var(--muted)]">
          Verifying administrative credentials…
        </div>
      </Layout>
    );
  }

  if (!user) {
    return (
      <Layout>
        <div className="max-w-[440px] mx-auto py-16 text-center space-y-6">
          <h1 className="font-serif text-[28px] font-medium tracking-tight text-[var(--fg)]">
            Admin Authentication
          </h1>
          <p className="font-sans text-[14.5px] text-[var(--muted)] leading-relaxed">
            Sign in with your authorized Google account to manage writing, project case studies, and site copy.
          </p>

          {authError && (
            <div
              className="p-3 bg-rose-500/10 border border-rose-500/20 text-rose-600 dark:text-rose-400 font-sans text-[13px]"
              style={{ borderRadius: '4px' }}
            >
              {authError}
            </div>
          )}

          <div>
            <button
              type="button"
              onClick={() => void signInWithGoogle()}
              disabled={signingIn}
              className="cursor-pointer min-h-[44px] px-6 font-sans text-[14px] font-medium bg-[var(--fg)] text-[var(--bg)] hover:opacity-90 active:scale-[0.98] disabled:opacity-50 transition-all shadow-xs"
              style={{ borderRadius: '4px' }}
            >
              {signingIn ? 'Connecting to Google…' : 'Sign in with Google'}
            </button>
          </div>
        </div>
      </Layout>
    );
  }

  if (!isAdmin) {
    return (
      <Layout>
        <div className="max-w-[440px] mx-auto py-16 text-center space-y-5">
          <h1 className="font-serif text-[26px] font-medium text-[var(--fg)]">
            Not authorized
          </h1>
          <p className="font-sans text-[14px] text-[var(--muted)]">
            The account <span className="font-mono text-[13px] text-[var(--fg)]">{user.email}</span> does not have administrative privileges.
          </p>
          <div className="pt-2">
            <button
              type="button"
              onClick={signOutUser}
              className="cursor-pointer min-h-[44px] px-5 font-sans text-[13.5px] text-[var(--fg)] border border-[var(--border)] hover:border-[var(--accent)] hover:text-[var(--accent)] transition-colors"
              style={{ borderRadius: '4px' }}
            >
              Sign out
            </button>
          </div>
        </div>
      </Layout>
    );
  }

  // ==========================================
  // Full-Screen Editor View
  // ==========================================
  if (editingMode) {
    return (
      <AdminEditor
        key={activeItem?.id || `new-${editingMode}`}
        mode={editingMode}
        initialItem={activeItem}
        onClose={() => {
          setEditingMode(null);
          setActiveItem(null);
        }}
        onSaved={(saved) => {
          if (editingMode === 'post') {
            setPosts((prev) => {
              const idx = prev.findIndex((p) => p.id === saved.id);
              const next =
                idx >= 0
                  ? prev.map((p, i) => (i === idx ? (saved as Post) : p))
                  : [saved as Post, ...prev];
              return [...next].sort(comparePostsByPriority);
            });
          } else {
            setProjects((prev) => {
              const idx = prev.findIndex((p) => p.id === saved.id);
              const next =
                idx >= 0
                  ? prev.map((p, i) => (i === idx ? (saved as Project) : p))
                  : [saved as Project, ...prev];
              return [...next].sort(compareProjectsByPriority);
            });
          }
        }}
        existingTags={existingTags}
        existingStacks={existingStacks}
        existingSeries={existingSeries}
        existingSlugs={
          editingMode === 'post'
            ? posts.filter((p) => p.id !== activeItem?.id).map((p) => p.slug)
            : projects.filter((p) => p.id !== activeItem?.id).map((p) => p.slug)
        }
      />
    );
  }

  // ==========================================
  // Post Actions
  // ==========================================
  const handleNewPost = () => {
    setActiveItem(null);
    setEditingMode('post');
  };

  const handleIdeaPost = async () => {
    const title = 'Untitled Idea';
    const cleanSlug = `idea-${Date.now().toString().slice(-6)}`;
    try {
      const saved = await savePost({
        slug: cleanSlug,
        title,
        summary: 'Draft idea notes.',
        body: '## Notes\n\nWrite your thoughts here.',
        tags: ['idea'],
        status: 'draft',
      });
      setPosts((prev) => [saved, ...prev]);
      setActiveItem(saved);
      setEditingMode('post');
      toast('Created quick draft.', 'success');
    } catch {
      toast('Failed to create idea draft.', 'error');
    }
  };

  const handleDuplicatePost = async (post: Post) => {
    const newTitle = `${post.title} (Copy)`;
    const newSlug = slugify(`${post.slug}-copy-${Date.now().toString().slice(-4)}`);
    try {
      const fullBody = await fetchFullItemBody(
        'posts',
        post.id,
        post.body,
        post.bodyChunkCount,
        post.status,
      );
      const saved = await savePost({
        slug: newSlug,
        title: newTitle,
        summary: post.summary,
        excerpt: post.excerpt,
        body: fullBody,
        tags: post.tags,
        status: 'draft',
        coverImageUrl: post.coverImageUrl,
      });
      setPosts((prev) => [saved, ...prev]);
      toast(`Duplicated "${post.title}" as draft.`, 'success');
    } catch {
      toast('Failed to duplicate post.', 'error');
    }
  };

  const handleTogglePostPublish = async (post: Post) => {
    const nextStatus: PublishStatus = post.status === 'published' ? 'draft' : 'published';
    try {
      const fullBody = await fetchFullItemBody(
        'posts',
        post.id,
        post.body,
        post.bodyChunkCount,
        post.status,
      );
      const saved = await savePost({
        id: post.id,
        slug: post.slug,
        title: post.title,
        summary: post.summary,
        excerpt: post.excerpt,
        body: fullBody,
        tags: post.tags,
        status: nextStatus,
        existingPublishedAt: post.publishedAt,
        coverImageUrl: post.coverImageUrl,
        order: post.order,
        series: post.series,
        seriesOrder: post.seriesOrder,
      });
      setPosts((prev) => prev.map((p) => (p.id === saved.id ? saved : p)));
      toast(
        nextStatus === 'published' ? `Published "${post.title}".` : `Unpublished "${post.title}".`,
        'success',
      );
    } catch {
      toast('Failed to update status.', 'error');
    }
  };

  const handleMovePost = async (postId: string, direction: -1 | 1) => {
    const ordered = [...posts].sort(comparePostsByPriority);
    const idx = ordered.findIndex((p) => p.id === postId);
    const targetIdx = idx + direction;
    if (idx < 0 || targetIdx < 0 || targetIdx >= ordered.length) return;

    const swapped = [...ordered];
    const [moved] = swapped.splice(idx, 1);
    swapped.splice(targetIdx, 0, moved);

    const prevSnapshot = posts;
    const updates: Array<{ id: string; order: number }> = [];
    const nextList = swapped.map((p, i) => {
      const nextOrder = i + 1;
      if (p.order !== nextOrder) {
        updates.push({ id: p.id, order: nextOrder });
      }
      return { ...p, order: nextOrder };
    });

    setPosts(nextList);
    try {
      await updatePostsPriority(updates);
      toast(`Moved "${moved.title}" to priority #${targetIdx + 1}.`, 'success');
    } catch {
      setPosts(prevSnapshot);
      toast('Failed to save post priority.', 'error');
    }
  };

  const handleMoveProject = async (projectId: string, direction: -1 | 1) => {
    const ordered = [...projects].sort(compareProjectsByPriority);
    const idx = ordered.findIndex((p) => p.id === projectId);
    const targetIdx = idx + direction;
    if (idx < 0 || targetIdx < 0 || targetIdx >= ordered.length) return;

    const swapped = [...ordered];
    const [moved] = swapped.splice(idx, 1);
    swapped.splice(targetIdx, 0, moved);

    const prevSnapshot = projects;
    const updates: Array<{ id: string; order: number }> = [];
    const nextList = swapped.map((p, i) => {
      const nextOrder = i + 1;
      if (p.order !== nextOrder) {
        updates.push({ id: p.id, order: nextOrder });
      }
      return { ...p, order: nextOrder };
    });

    setProjects(nextList);
    try {
      await updateProjectsPriority(updates);
      toast(`Moved "${moved.title}" to priority #${targetIdx + 1}.`, 'success');
    } catch {
      setProjects(prevSnapshot);
      toast('Failed to save project priority.', 'error');
    }
  };

  const handleDeletePost = async (post: Post) => {
    const confirm = window.confirm(`Permanently delete "${post.title}"?`);
    if (!confirm) return;
    try {
      await deletePost(post.id);
      setPosts((prev) => prev.filter((p) => p.id !== post.id));
      toast(`Deleted "${post.title}".`, 'success');
    } catch {
      toast('Failed to delete post.', 'error');
    }
  };

  // ==========================================
  // Project Actions
  // ==========================================
  const handleNewProject = () => {
    setActiveItem(null);
    setEditingMode('project');
  };

  const handleIdeaProject = async () => {
    const title = 'Untitled Project Idea';
    const cleanSlug = `proj-${Date.now().toString().slice(-6)}`;
    try {
      const saved = await saveProject({
        slug: cleanSlug,
        title,
        oneLiner: 'Project draft summary.',
        stack: ['Research'],
        order: (projects.length > 0 ? Math.max(...projects.map((p) => p.order)) + 1 : 1),
        body: '## Problem\n\nDescribe the problem and architecture.',
        status: 'draft',
      });
      setProjects((prev) => [saved, ...prev]);
      setActiveItem(saved);
      setEditingMode('project');
      toast('Created project draft.', 'success');
    } catch {
      toast('Failed to create project draft.', 'error');
    }
  };

  const handleDuplicateProject = async (project: Project) => {
    const newTitle = `${project.title} (Copy)`;
    const newSlug = slugify(`${project.slug}-copy-${Date.now().toString().slice(-4)}`);
    try {
      const fullBody = await fetchFullItemBody(
        'projects',
        project.id,
        project.body,
        project.bodyChunkCount,
        project.status,
      );
      const saved = await saveProject({
        slug: newSlug,
        title: newTitle,
        oneLiner: project.oneLiner,
        stack: project.stack,
        repoUrl: project.links.repo,
        demoUrl: project.links.demo,
        order: project.order + 1,
        body: fullBody,
        status: 'draft',
        coverImageUrl: project.coverImageUrl,
      });
      setProjects((prev) => [saved, ...prev]);
      toast(`Duplicated "${project.title}" as draft.`, 'success');
    } catch {
      toast('Failed to duplicate project.', 'error');
    }
  };

  const handleToggleProjectPublish = async (project: Project) => {
    const nextStatus: PublishStatus = project.status === 'published' ? 'draft' : 'published';
    try {
      const fullBody = await fetchFullItemBody(
        'projects',
        project.id,
        project.body,
        project.bodyChunkCount,
        project.status,
      );
      const saved = await saveProject({
        id: project.id,
        slug: project.slug,
        title: project.title,
        oneLiner: project.oneLiner,
        stack: project.stack,
        repoUrl: project.links.repo,
        demoUrl: project.links.demo,
        order: project.order,
        body: fullBody,
        status: nextStatus,
        coverImageUrl: project.coverImageUrl,
      });
      setProjects((prev) => prev.map((p) => (p.id === saved.id ? saved : p)));
      toast(
        nextStatus === 'published'
          ? `Published "${project.title}".`
          : `Unpublished "${project.title}".`,
        'success',
      );
    } catch {
      toast('Failed to update project status.', 'error');
    }
  };

  const handleDeleteProject = async (project: Project) => {
    const confirm = window.confirm(`Permanently delete "${project.title}"?`);
    if (!confirm) return;
    try {
      await deleteProject(project.id);
      setProjects((prev) => prev.filter((p) => p.id !== project.id));
      toast(`Deleted "${project.title}".`, 'success');
    } catch {
      toast('Failed to delete project.', 'error');
    }
  };

  const handleOpenAutopilotDraftInEditor = (draft: AutopilotDraft) => {
    if (draft.publishedPostId) {
      const existing = posts.find((p) => p.id === draft.publishedPostId);
      if (existing) {
        setActiveItem(existing);
        setEditingMode('post');
        return;
      }
    }
    const nowIso = new Date().toISOString();
    const prefilled: Post = {
      id: '',
      slug: draft.slug,
      title: draft.title,
      summary: draft.summary || draft.excerpt,
      excerpt: draft.excerpt,
      body: draft.body,
      tags: draft.tags,
      status: 'draft',
      publishedAt: '',
      updatedAt: nowIso,
      readTimeMinutes: computeReadTime(draft.body),
    };
    setActiveItem(prefilled);
    setEditingMode('post');
  };

  return (
    <Layout
      wideContainer={
        currentTab === 'autopilot' ||
        currentTab === 'insights' ||
        currentTab === 'billing' ||
        currentTab === 'settings' ||
        currentTab === 'messages'
      }
    >
      <div className="space-y-6">
        {/* Top Header & Segmented Control */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[var(--border)] pb-4">
          <div>
            <h1 className="font-serif text-[26px] sm:text-[28px] font-medium tracking-tight text-[var(--fg)]">
              Admin
            </h1>
            <p className="font-mono text-[11.5px] text-[var(--muted)]">
              {user.email}
            </p>
          </div>

          {/* Segmented Control */}
          <nav
            aria-label="Admin Sections"
            className="flex items-center border border-[var(--border)] bg-[var(--surface)] p-0.5 overflow-x-auto no-scrollbar max-w-full shrink-0"
            style={{ borderRadius: '4px' }}
          >
            <button
              type="button"
              onClick={() => setCurrentTab('posts')}
              className={`cursor-pointer shrink-0 min-h-[40px] sm:min-h-[44px] px-3 sm:px-4 font-sans text-[12.5px] sm:text-[13px] font-medium transition-colors ${
                currentTab === 'posts'
                  ? 'bg-[var(--fg)] text-[var(--bg)] shadow-xs'
                  : 'text-[var(--muted)] hover:text-[var(--fg)]'
              }`}
              style={{ borderRadius: '3px' }}
            >
              Posts ({posts.length})
            </button>

            <button
              type="button"
              onClick={() => setCurrentTab('autopilot')}
              className={`cursor-pointer shrink-0 min-h-[40px] sm:min-h-[44px] px-3 sm:px-4 font-sans text-[12.5px] sm:text-[13px] font-medium transition-colors ${
                currentTab === 'autopilot'
                  ? 'bg-[var(--fg)] text-[var(--bg)] shadow-xs'
                  : 'text-[var(--muted)] hover:text-[var(--fg)]'
              }`}
              style={{ borderRadius: '3px' }}
            >
              Autopilot
            </button>

            <button
              type="button"
              onClick={() => setCurrentTab('projects')}
              className={`cursor-pointer shrink-0 min-h-[40px] sm:min-h-[44px] px-3 sm:px-4 font-sans text-[12.5px] sm:text-[13px] font-medium transition-colors ${
                currentTab === 'projects'
                  ? 'bg-[var(--fg)] text-[var(--bg)] shadow-xs'
                  : 'text-[var(--muted)] hover:text-[var(--fg)]'
              }`}
              style={{ borderRadius: '3px' }}
            >
              Projects ({projects.length})
            </button>

            <button
              type="button"
              onClick={() => setCurrentTab('messages')}
              className={`cursor-pointer shrink-0 min-h-[40px] sm:min-h-[44px] px-3 sm:px-4 font-sans text-[12.5px] sm:text-[13px] font-medium transition-colors ${
                currentTab === 'messages'
                  ? 'bg-[var(--fg)] text-[var(--bg)] shadow-xs'
                  : 'text-[var(--muted)] hover:text-[var(--fg)]'
              }`}
              style={{ borderRadius: '3px' }}
            >
              Messages ({messagesCount})
            </button>

            <button
              type="button"
              onClick={() => setCurrentTab('insights')}
              className={`cursor-pointer shrink-0 min-h-[40px] sm:min-h-[44px] px-3 sm:px-4 font-sans text-[12.5px] sm:text-[13px] font-medium transition-colors ${
                currentTab === 'insights'
                  ? 'bg-[var(--fg)] text-[var(--bg)] shadow-xs'
                  : 'text-[var(--muted)] hover:text-[var(--fg)]'
              }`}
              style={{ borderRadius: '3px' }}
            >
              Insights
            </button>

            <button
              type="button"
              onClick={() => setCurrentTab('billing')}
              className={`cursor-pointer shrink-0 min-h-[40px] sm:min-h-[44px] px-3 sm:px-4 font-sans text-[12.5px] sm:text-[13px] font-medium transition-colors ${
                currentTab === 'billing'
                  ? 'bg-[var(--fg)] text-[var(--bg)] shadow-xs'
                  : 'text-[var(--muted)] hover:text-[var(--fg)]'
              }`}
              style={{ borderRadius: '3px' }}
            >
              Billing
            </button>

            <button
              type="button"
              onClick={() => setCurrentTab('settings')}
              className={`cursor-pointer shrink-0 min-h-[40px] sm:min-h-[44px] px-3 sm:px-4 font-sans text-[12.5px] sm:text-[13px] font-medium transition-colors ${
                currentTab === 'settings'
                  ? 'bg-[var(--fg)] text-[var(--bg)] shadow-xs'
                  : 'text-[var(--muted)] hover:text-[var(--fg)]'
              }`}
              style={{ borderRadius: '3px' }}
            >
              Settings
            </button>
          </nav>
        </div>

        {/* ========================================================================= */}
        {/* TAB 1: POSTS                                                             */}
        {/* ========================================================================= */}
        {currentTab === 'posts' && (
          <div className="space-y-4">
            {/* Action Bar: Title + Count, New Post, Idea, Search */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <span className="font-serif text-[20px] font-medium text-[var(--fg)]">
                  Posts ({posts.length})
                </span>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleNewPost}
                    className="cursor-pointer min-h-[44px] px-4 font-sans text-[13.5px] font-medium bg-[var(--fg)] text-[var(--bg)] hover:opacity-90 active:scale-[0.98] transition-all"
                    style={{ borderRadius: '4px' }}
                  >
                    New post
                  </button>

                  <button
                    type="button"
                    onClick={handleIdeaPost}
                    title="Save quick title-only draft"
                    className="cursor-pointer min-h-[44px] px-3 font-sans text-[13px] text-[var(--fg)] border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
                    style={{ borderRadius: '4px' }}
                  >
                    Idea
                  </button>
                </div>
              </div>

              {/* Search input */}
              <div className="w-full sm:w-64">
                <input
                  type="text"
                  value={postSearch}
                  onChange={(e) => setPostSearch(e.target.value)}
                  placeholder="Search posts or tags…"
                  className="w-full min-h-[44px] bg-[var(--surface)] border border-[var(--border)] px-3 font-sans text-[13px] text-[var(--fg)] placeholder:text-[var(--muted)] focus:outline-none focus:border-[var(--accent)]"
                  style={{ borderRadius: '4px' }}
                />
              </div>
            </div>

            {/* Plain text status tabs: All / Published / Draft */}
            <div className="flex items-center gap-5 border-b border-[var(--border)] pb-2 text-[13px] font-sans">
              <button
                type="button"
                onClick={() => setPostFilter('all')}
                className={`cursor-pointer min-h-[36px] transition-colors ${
                  postFilter === 'all'
                    ? 'font-semibold text-[var(--accent)] underline underline-offset-4'
                    : 'text-[var(--muted)] hover:text-[var(--fg)]'
                }`}
              >
                All ({posts.length})
              </button>
              <button
                type="button"
                onClick={() => setPostFilter('published')}
                className={`cursor-pointer min-h-[36px] transition-colors ${
                  postFilter === 'published'
                    ? 'font-semibold text-[var(--accent)] underline underline-offset-4'
                    : 'text-[var(--muted)] hover:text-[var(--fg)]'
                }`}
              >
                Published ({posts.filter((p) => p.status === 'published').length})
              </button>
              <button
                type="button"
                onClick={() => setPostFilter('draft')}
                className={`cursor-pointer min-h-[36px] transition-colors ${
                  postFilter === 'draft'
                    ? 'font-semibold text-[var(--accent)] underline underline-offset-4'
                    : 'text-[var(--muted)] hover:text-[var(--fg)]'
                }`}
              >
                Draft ({posts.filter((p) => p.status === 'draft').length})
              </button>
            </div>

            {/* Posts Rows List */}
            {loadingList ? (
              <div className="py-12 text-center font-sans text-[14px] text-[var(--muted)]">
                Loading posts…
              </div>
            ) : filteredPosts.length === 0 ? (
              <div className="border border-[var(--border)] bg-[var(--surface)] p-10 text-center space-y-3">
                <p className="font-sans text-[14.5px] text-[var(--muted)]">
                  {postSearch ? 'No matching posts found.' : 'Write your first post'}
                </p>
                {!postSearch && (
                  <button
                    type="button"
                    onClick={handleNewPost}
                    className="cursor-pointer min-h-[44px] px-4 font-sans text-[13px] font-medium text-[var(--accent)] underline underline-offset-4"
                  >
                    Start writing →
                  </button>
                )}
              </div>
            ) : (
              <div className="border border-[var(--border)] divide-y divide-[var(--border)] bg-[var(--surface)]">
                {filteredPosts.map((post, idx) => {
                  const readTime = computeReadTime(post.body, post.readTimeMinutes);
                  const isMenuOpen = activeMenuId === post.id;
                  const canReorderPosts = postFilter === 'all' && !postSearch.trim() && filteredPosts.length > 1;

                  return (
                    <div
                      key={post.id}
                      onClick={() => {
                        setActiveItem(post);
                        setEditingMode('post');
                      }}
                      className="cursor-pointer min-h-[64px] px-3 sm:px-4 py-3 flex items-center justify-between gap-2 sm:gap-4 hover:bg-[var(--bg)]/50 transition-colors group relative"
                    >
                      {/* Left: Status dot + Title + Meta line */}
                      <div className="flex items-start gap-2.5 sm:gap-3 min-w-0">
                        {/* Status dot: green published, amber draft */}
                        <span
                          className={`w-2 h-2 rounded-full mt-2 shrink-0 ${
                            post.status === 'published' ? 'bg-emerald-500' : 'bg-amber-500'
                          }`}
                          title={post.status === 'published' ? 'Published' : 'Draft'}
                        />

                        <div className="space-y-0.5 min-w-0">
                          <h2 className="font-serif text-[16px] sm:text-[17px] font-medium text-[var(--fg)] group-hover:text-[var(--accent)] transition-colors truncate">
                            {post.title}
                          </h2>
                          <div className="font-mono text-[11px] sm:text-[11.5px] text-[var(--muted)] truncate">
                            {typeof post.order === 'number' ? `#${post.order} · ` : ''}
                            {post.publishedAt ? formatDate(post.publishedAt) : 'Unpublished'} ·{' '}
                            {readTime} min
                            {post.series &&
                              ` · ${post.series}${post.seriesOrder ? ` (Pt ${post.seriesOrder})` : ''}`}
                            {post.tags.length > 0 && ` · ${post.tags.join(', ')}`}
                          </div>
                        </div>
                      </div>

                      {/* Right: Priority Reorder + "..." Menu Trigger */}
                      <div
                        className="relative shrink-0 flex items-center gap-0.5 sm:gap-1"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {canReorderPosts && (
                          <div className="flex items-center border border-[var(--border)] bg-[var(--bg)] rounded">
                            <button
                              type="button"
                              onClick={() => void handleMovePost(post.id, -1)}
                              disabled={idx === 0}
                              title="Move higher priority"
                              aria-label={`Move ${post.title} up in priority`}
                              className="cursor-pointer min-w-[34px] min-h-[36px] flex items-center justify-center font-mono text-[13px] text-[var(--muted)] hover:text-[var(--fg)] disabled:opacity-25 disabled:pointer-events-none"
                            >
                              ↑
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleMovePost(post.id, 1)}
                              disabled={idx === filteredPosts.length - 1}
                              title="Move lower priority"
                              aria-label={`Move ${post.title} down in priority`}
                              className="cursor-pointer min-w-[34px] min-h-[36px] flex items-center justify-center font-mono text-[13px] text-[var(--muted)] hover:text-[var(--fg)] border-l border-[var(--border)] disabled:opacity-25 disabled:pointer-events-none"
                            >
                              ↓
                            </button>
                          </div>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            setActiveMenuId((prev) => (prev === post.id ? null : post.id))
                          }
                          aria-label="Actions menu"
                          className="cursor-pointer min-w-[40px] min-h-[44px] flex items-center justify-center font-mono text-[18px] text-[var(--muted)] hover:text-[var(--fg)]"
                        >
                          •••
                        </button>

                        {/* Dropdown Menu */}
                        {isMenuOpen && (
                          <>
                            <div
                              className="fixed inset-0 z-40"
                              onClick={() => setActiveMenuId(null)}
                            />
                            <div
                              className="absolute right-0 top-[40px] z-50 w-44 max-w-[calc(100vw-32px)] border border-[var(--border)] bg-[var(--surface)] p-1 shadow-xl font-sans text-[13px]"
                              style={{ borderRadius: '4px' }}
                            >
                              <a
                                href={`/writing/${post.slug}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="w-full text-left px-3 py-2 text-[var(--fg)] hover:bg-[var(--bg)] min-h-[40px] flex items-center"
                              >
                                View live ↗
                              </a>
                              <button
                                type="button"
                                onClick={() => {
                                  setActiveMenuId(null);
                                  void handleDuplicatePost(post);
                                }}
                                className="w-full text-left px-3 py-2 text-[var(--fg)] hover:bg-[var(--bg)] min-h-[40px] flex items-center"
                              >
                                Duplicate
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setActiveMenuId(null);
                                  void handleTogglePostPublish(post);
                                }}
                                className="w-full text-left px-3 py-2 text-[var(--fg)] hover:bg-[var(--bg)] min-h-[40px] flex items-center"
                              >
                                {post.status === 'published' ? 'Unpublish' : 'Publish'}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setActiveMenuId(null);
                                  void handleDeletePost(post);
                                }}
                                className="w-full text-left px-3 py-2 text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 min-h-[40px] flex items-center border-t border-[var(--border)]"
                              >
                                Delete
                              </button>
                            </div>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* ========================================================================= */}
        {/* TAB 2: PROJECTS                                                          */}
        {/* ========================================================================= */}
        {currentTab === 'projects' && (
          <div className="space-y-4">
            {/* Action Bar */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <span className="font-serif text-[20px] font-medium text-[var(--fg)]">
                  Projects ({projects.length})
                </span>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleNewProject}
                    className="cursor-pointer min-h-[44px] px-4 font-sans text-[13.5px] font-medium bg-[var(--fg)] text-[var(--bg)] hover:opacity-90 active:scale-[0.98] transition-all"
                    style={{ borderRadius: '4px' }}
                  >
                    New project
                  </button>

                  <button
                    type="button"
                    onClick={handleIdeaProject}
                    title="Save quick title-only project draft"
                    className="cursor-pointer min-h-[44px] px-3 font-sans text-[13px] text-[var(--fg)] border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
                    style={{ borderRadius: '4px' }}
                  >
                    Idea
                  </button>
                </div>
              </div>

              {/* Search input */}
              <div className="w-full sm:w-64">
                <input
                  type="text"
                  value={projectSearch}
                  onChange={(e) => setProjectSearch(e.target.value)}
                  placeholder="Search projects or stack…"
                  className="w-full min-h-[44px] bg-[var(--surface)] border border-[var(--border)] px-3 font-sans text-[13px] text-[var(--fg)] placeholder:text-[var(--muted)] focus:outline-none focus:border-[var(--accent)]"
                  style={{ borderRadius: '4px' }}
                />
              </div>
            </div>

            {/* Plain text status tabs: All / Published / Draft */}
            <div className="flex items-center gap-5 border-b border-[var(--border)] pb-2 text-[13px] font-sans">
              <button
                type="button"
                onClick={() => setProjectFilter('all')}
                className={`cursor-pointer min-h-[36px] transition-colors ${
                  projectFilter === 'all'
                    ? 'font-semibold text-[var(--accent)] underline underline-offset-4'
                    : 'text-[var(--muted)] hover:text-[var(--fg)]'
                }`}
              >
                All ({projects.length})
              </button>
              <button
                type="button"
                onClick={() => setProjectFilter('published')}
                className={`cursor-pointer min-h-[36px] transition-colors ${
                  projectFilter === 'published'
                    ? 'font-semibold text-[var(--accent)] underline underline-offset-4'
                    : 'text-[var(--muted)] hover:text-[var(--fg)]'
                }`}
              >
                Published ({projects.filter((p) => p.status === 'published').length})
              </button>
              <button
                type="button"
                onClick={() => setProjectFilter('draft')}
                className={`cursor-pointer min-h-[36px] transition-colors ${
                  projectFilter === 'draft'
                    ? 'font-semibold text-[var(--accent)] underline underline-offset-4'
                    : 'text-[var(--muted)] hover:text-[var(--fg)]'
                }`}
              >
                Draft ({projects.filter((p) => p.status === 'draft').length})
              </button>
            </div>

            {/* Projects Rows List */}
            {loadingList ? (
              <div className="py-12 text-center font-sans text-[14px] text-[var(--muted)]">
                Loading projects…
              </div>
            ) : filteredProjects.length === 0 ? (
              <div className="border border-[var(--border)] bg-[var(--surface)] p-10 text-center space-y-3">
                <p className="font-sans text-[14.5px] text-[var(--muted)]">
                  {projectSearch ? 'No matching projects found.' : 'Add your first project'}
                </p>
                {!projectSearch && (
                  <button
                    type="button"
                    onClick={handleNewProject}
                    className="cursor-pointer min-h-[44px] px-4 font-sans text-[13px] font-medium text-[var(--accent)] underline underline-offset-4"
                  >
                    Create case study →
                  </button>
                )}
              </div>
            ) : (
              <div className="border border-[var(--border)] divide-y divide-[var(--border)] bg-[var(--surface)]">
                {filteredProjects.map((project, idx) => {
                  const isMenuOpen = activeMenuId === project.id;
                  const canReorderProjects = projectFilter === 'all' && !projectSearch.trim() && filteredProjects.length > 1;

                  return (
                    <div
                      key={project.id}
                      onClick={() => {
                        setActiveItem(project);
                        setEditingMode('project');
                      }}
                      className="cursor-pointer min-h-[64px] px-3 sm:px-4 py-3 flex items-center justify-between gap-2 sm:gap-4 hover:bg-[var(--bg)]/50 transition-colors group relative"
                    >
                      {/* Left: Status dot + Title + Meta line */}
                      <div className="flex items-start gap-2.5 sm:gap-3 min-w-0">
                        <span
                          className={`w-2 h-2 rounded-full mt-2 shrink-0 ${
                            project.status === 'published' ? 'bg-emerald-500' : 'bg-amber-500'
                          }`}
                          title={project.status === 'published' ? 'Published' : 'Draft'}
                        />

                        <div className="space-y-0.5 min-w-0">
                          <h2 className="font-serif text-[16px] sm:text-[17px] font-medium text-[var(--fg)] group-hover:text-[var(--accent)] transition-colors truncate">
                            {project.title}
                          </h2>
                          <div className="font-mono text-[11px] sm:text-[11.5px] text-[var(--muted)] truncate">
                            #{project.order}
                            {project.stack.length > 0 && ` · ${project.stack.join(', ')}`}
                            {project.oneLiner && ` · ${project.oneLiner}`}
                          </div>
                        </div>
                      </div>

                      {/* Right: Priority Reorder + "..." Menu Trigger */}
                      <div
                        className="relative shrink-0 flex items-center gap-0.5 sm:gap-1"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {canReorderProjects && (
                          <div className="flex items-center border border-[var(--border)] bg-[var(--bg)] rounded">
                            <button
                              type="button"
                              onClick={() => void handleMoveProject(project.id, -1)}
                              disabled={idx === 0}
                              title="Move higher priority"
                              aria-label={`Move ${project.title} up in priority`}
                              className="cursor-pointer min-w-[34px] min-h-[36px] flex items-center justify-center font-mono text-[13px] text-[var(--muted)] hover:text-[var(--fg)] disabled:opacity-25 disabled:pointer-events-none"
                            >
                              ↑
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleMoveProject(project.id, 1)}
                              disabled={idx === filteredProjects.length - 1}
                              title="Move lower priority"
                              aria-label={`Move ${project.title} down in priority`}
                              className="cursor-pointer min-w-[34px] min-h-[36px] flex items-center justify-center font-mono text-[13px] text-[var(--muted)] hover:text-[var(--fg)] border-l border-[var(--border)] disabled:opacity-25 disabled:pointer-events-none"
                            >
                              ↓
                            </button>
                          </div>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            setActiveMenuId((prev) => (prev === project.id ? null : project.id))
                          }
                          aria-label="Actions menu"
                          className="cursor-pointer min-w-[40px] min-h-[44px] flex items-center justify-center font-mono text-[18px] text-[var(--muted)] hover:text-[var(--fg)]"
                        >
                          •••
                        </button>

                        {/* Dropdown Menu */}
                        {isMenuOpen && (
                          <>
                            <div
                              className="fixed inset-0 z-40"
                              onClick={() => setActiveMenuId(null)}
                            />
                            <div
                              className="absolute right-0 top-[40px] z-50 w-44 max-w-[calc(100vw-32px)] border border-[var(--border)] bg-[var(--surface)] p-1 shadow-xl font-sans text-[13px]"
                              style={{ borderRadius: '4px' }}
                            >
                              <a
                                href={`/work/${project.slug}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="w-full text-left px-3 py-2 text-[var(--fg)] hover:bg-[var(--bg)] min-h-[40px] flex items-center"
                              >
                                View live ↗
                              </a>
                              <button
                                type="button"
                                onClick={() => {
                                  setActiveMenuId(null);
                                  void handleDuplicateProject(project);
                                }}
                                className="w-full text-left px-3 py-2 text-[var(--fg)] hover:bg-[var(--bg)] min-h-[40px] flex items-center"
                              >
                                Duplicate
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setActiveMenuId(null);
                                  void handleToggleProjectPublish(project);
                                }}
                                className="w-full text-left px-3 py-2 text-[var(--fg)] hover:bg-[var(--bg)] min-h-[40px] flex items-center"
                              >
                                {project.status === 'published' ? 'Unpublish' : 'Publish'}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setActiveMenuId(null);
                                  void handleDeleteProject(project);
                                }}
                                className="w-full text-left px-3 py-2 text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 min-h-[40px] flex items-center border-t border-[var(--border)]"
                              >
                                Delete
                              </button>
                            </div>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* ========================================================================= */}
        {/* TAB 2B: EDITORIAL AUTOPILOT STUDIO                                       */}
        {/* ========================================================================= */}
        {currentTab === 'autopilot' && (
          <AdminAutopilot
            posts={posts}
            onPostPublished={(publishedPost) => {
              setPosts((prev) => {
                const idx = prev.findIndex((p) => p.id === publishedPost.id);
                const next =
                  idx >= 0
                    ? prev.map((p, i) => (i === idx ? publishedPost : p))
                    : [publishedPost, ...prev];
                return [...next].sort(comparePostsByPriority);
              });
            }}
            onOpenDraftInEditor={handleOpenAutopilotDraftInEditor}
          />
        )}

        {/* ========================================================================= */}
        {/* TAB 3: MESSAGES                                                          */}
        {/* ========================================================================= */}
        {currentTab === 'messages' && <AdminMessages />}

        {/* ========================================================================= */}
        {/* TAB 4: INSIGHTS                                                          */}
        {/* ========================================================================= */}
        {currentTab === 'insights' && (
          <AdminInsights
            onNavigateToMessages={() => setCurrentTab('messages')}
            onNavigateToBilling={() => setCurrentTab('billing')}
          />
        )}

        {/* ========================================================================= */}
        {/* TAB 4B: BILLING & ZERO-BILL GUARD                                        */}
        {/* ========================================================================= */}
        {currentTab === 'billing' && <AdminBilling />}

        {/* ========================================================================= */}
        {/* TAB 5: SETTINGS                                                          */}
        {/* ========================================================================= */}
        {currentTab === 'settings' && (
          <AdminSettings
            onNavigateToInsights={() => setCurrentTab('insights')}
            onNavigateToBilling={() => setCurrentTab('billing')}
            onSignOut={signOutUser}
            userEmail={user.email || undefined}
            onRefreshData={loadData}
          />
        )}
      </div>
    </Layout>
  );
}
