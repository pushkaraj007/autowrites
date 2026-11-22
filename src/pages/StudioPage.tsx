import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowLeft,
  FileEdit,
  FlaskConical,
  Gauge,
  GitBranch,
  Lock,
  LogOut,
  Menu,
  Moon,
  Radio,
  Settings,
  Share2,
  Sliders,
  Sun,
  X,
} from 'lucide-react';
import { AdminAutopilot } from '../components/admin/AdminAutopilot.tsx';
import { AdminBilling } from '../components/admin/AdminBilling.tsx';
import { InlineDraftEditor } from '../components/studio/InlineDraftEditor.tsx';
import { SocialRepurposerPanel } from '../components/studio/SocialRepurposerPanel.tsx';
import { StudioConnectionsSettings } from '../components/studio/StudioConnectionsSettings.tsx';
import { VoiceLabPanel } from '../components/studio/VoiceLabPanel.tsx';
import { useFirebase } from '../contexts/FirebaseContext.tsx';
import {
  fetchAutopilotQueue,
  fetchGitHubAuthStatus,
  fetchGitHubOAuthUrl,
  fetchGitHubRepos,
} from '../services/autopilotService.ts';
import { fetchAllPostsAdmin } from '../services/firestoreService.ts';
import type { AutopilotDraft, GitHubAuthStatus, GitHubRepoSummary, Post } from '../types.ts';
import { useEditorialTheme } from '../utils/theme.ts';

type StudioTab = 'discover' | 'editor' | 'social' | 'voice' | 'billing' | 'settings';

const NAV_ITEMS: ReadonlyArray<{
  id: StudioTab;
  label: string;
  caption: string;
  icon: typeof Radio;
}> = [
  { id: 'discover', label: 'Discover & Labs', caption: 'Problem Radar, Code & Colab', icon: Radio },
  { id: 'editor', label: 'Draft Editor', caption: 'Split Markdown & 1-click publish', icon: FileEdit },
  { id: 'social', label: 'Social Lab', caption: 'LinkedIn & X thread repurposer', icon: Share2 },
  { id: 'voice', label: 'Voice Lab & Targets', caption: 'Stylometry, webhooks & links', icon: Sliders },
  { id: 'billing', label: 'Zero-Bill Guard', caption: 'Gemini caps & free-tier telemetry', icon: Gauge },
  { id: 'settings', label: 'Connections & Settings', caption: 'GitHub, Actions CPU & Colab', icon: Settings },
];

export function StudioPage() {
  const {
    user,
    authReady,
    isAdmin,
    signingIn,
    authError,
    signInToStudio,
    signOutUser,
  } = useFirebase();
  const { dark, toggleTheme } = useEditorialTheme();

  const [activeTab, setActiveTab] = useState<StudioTab>('discover');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [posts, setPosts] = useState<Post[]>([]);
  const [drafts, setDrafts] = useState<AutopilotDraft[]>([]);
  const [selectedDraftId, setSelectedDraftId] = useState<string | null>(null);
  const [socialInitialDraft, setSocialInitialDraft] = useState<AutopilotDraft | null>(null);

  const [ghStatus, setGhStatus] = useState<GitHubAuthStatus | null>(null);
  const [ghRepos, setGhRepos] = useState<GitHubRepoSummary[]>([]);

  const refreshGitHubStatus = useCallback(async () => {
    try {
      const st = await fetchGitHubAuthStatus();
      setGhStatus(st);
      if (st.connected) {
        const repos = await fetchGitHubRepos();
        setGhRepos(repos);
      } else {
        setGhRepos([]);
      }
    } catch {
      // Non-fatal
    }
  }, []);

  const handleQuickConnectGitHub = async () => {
    try {
      const { url } = await fetchGitHubOAuthUrl();
      window.open(url, 'github_oauth_studio', 'width=640,height=720');
    } catch {
      setActiveTab('settings');
    }
  };

  const loadStudioCollections = useCallback(async () => {
    try {
      const [loadedPosts, loadedQueue] = await Promise.all([
        fetchAllPostsAdmin(),
        fetchAutopilotQueue(),
      ]);
      setPosts(loadedPosts);
      setDrafts(loadedQueue);
      if (loadedQueue.length > 0 && !selectedDraftId) {
        setSelectedDraftId(loadedQueue[0].id);
      }
    } catch {
      // Sub-panels surface specific errors if needed
    }
  }, [selectedDraftId]);

  useEffect(() => {
    if (authReady && isAdmin) {
      void loadStudioCollections();
      void refreshGitHubStatus();
    }
  }, [authReady, isAdmin, loadStudioCollections, refreshGitHubStatus]);

  useEffect(() => {
    const onMsg = (ev: MessageEvent) => {
      if (ev.origin !== window.location.origin) return;
      if (!ev.data || typeof ev.data !== 'object') return;
      if (ev.data.type === 'GITHUB_OAUTH_SUCCESS') {
        void refreshGitHubStatus();
      }
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [refreshGitHubStatus]);

  const existingSlugs = useMemo(() => posts.map((p) => p.slug), [posts]);

  const handlePostPublished = useCallback((post: Post, updatedDraft?: AutopilotDraft) => {
    setPosts((prev) => [post, ...prev.filter((p) => p.id !== post.id)]);
    if (updatedDraft) {
      setDrafts((prev) => [updatedDraft, ...prev.filter((d) => d.id !== updatedDraft.id)]);
    }
  }, []);

  const handleOpenDraftInEditor = useCallback((draft: AutopilotDraft) => {
    setDrafts((prev) => {
      const exists = prev.some((d) => d.id === draft.id);
      return exists ? prev.map((d) => (d.id === draft.id ? draft : d)) : [draft, ...prev];
    });
    setSelectedDraftId(draft.id);
    setActiveTab('editor');
    setMobileMenuOpen(false);
  }, []);

  const handleDraftSaved = useCallback((saved: AutopilotDraft) => {
    setDrafts((prev) => {
      const exists = prev.some((d) => d.id === saved.id);
      return exists ? prev.map((d) => (d.id === saved.id ? saved : d)) : [saved, ...prev];
    });
  }, []);

  const handleSendToSocial = useCallback((draft: AutopilotDraft) => {
    setSocialInitialDraft(draft);
    setActiveTab('social');
  }, []);

  // Loading Firebase auth state
  if (!authReady) {
    return (
      <div className="min-h-screen bg-[var(--bg)] text-[var(--fg)] flex items-center justify-center p-6">
        <div className="font-mono text-[12px] text-[var(--muted)]">Loading…</div>
      </div>
    );
  }

  // Discreet Private Gate: Minimal, quiet, single-action sign-in with zero info disclosure
  if (!user || !isAdmin) {
    return (
      <div className="min-h-screen bg-[var(--bg)] text-[var(--fg)] flex flex-col justify-between p-6">
        <div className="mx-auto w-full max-w-5xl flex items-center justify-between">
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 font-mono text-[12px] text-[var(--muted)] hover:text-[var(--fg)]"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Back</span>
          </Link>
          <button
            type="button"
            onClick={toggleTheme}
            aria-label="Toggle theme"
            className="cursor-pointer inline-flex h-8 w-8 items-center justify-center border border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--fg)] rounded-[3px]"
          >
            {dark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
          </button>
        </div>

        <div className="mx-auto w-full max-w-[340px] border border-[var(--border)] bg-[var(--surface)] p-6 rounded-[4px] space-y-5">
          <div className="flex items-center gap-2.5">
            <div className="h-8 w-8 rounded-[3px] border border-[var(--border)] bg-[var(--bg)] flex items-center justify-center text-[var(--muted)]">
              <Lock className="w-3.5 h-3.5" />
            </div>
            <h1 className="font-serif text-[20px] font-medium tracking-tight text-[var(--fg)]">
              Sign in
            </h1>
          </div>

          {user && !isAdmin ? (
            <div className="space-y-3">
              <p className="font-sans text-[13px] text-[var(--muted)]">
                Access unavailable.
              </p>
              <button
                type="button"
                onClick={() => void signOutUser()}
                className="cursor-pointer w-full h-10 border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--border-strong)] text-[var(--fg)] font-sans text-[13px] font-medium rounded-[4px] inline-flex items-center justify-center gap-2 transition-colors"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Sign out</span>
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              {authError && (
                <p className="border border-rose-500/30 bg-rose-500/8 px-3 py-2 text-[12px] text-rose-700 dark:text-rose-400 rounded-[3px]">
                  {authError}
                </p>
              )}
              <button
                type="button"
                onClick={() => void signInToStudio()}
                disabled={signingIn}
                className="cursor-pointer w-full h-10 bg-[var(--fg)] text-[var(--bg)] hover:opacity-90 disabled:opacity-50 font-sans text-[13.5px] font-medium rounded-[4px] flex items-center justify-center gap-2.5 transition-opacity"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    fill="currentColor"
                    d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                  />
                  <path
                    fill="currentColor"
                    d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                  />
                  <path
                    fill="currentColor"
                    d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"
                  />
                  <path
                    fill="currentColor"
                    d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"
                  />
                </svg>
                <span>{signingIn ? 'Signing in…' : 'Continue with Google'}</span>
              </button>
            </div>
          )}
        </div>

        <div className="h-4" aria-hidden="true" />
      </div>
    );
  }

  // Authenticated Editorial Workbench Shell
  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--fg)] flex">
      {/* Desktop Left Sidebar (240px) */}
      <aside className="hidden lg:flex lg:w-[240px] lg:shrink-0 lg:flex-col border-r border-[var(--border)] bg-[var(--surface)] sticky top-0 h-screen">
        <div className="h-14 px-4 border-b border-[var(--border)] flex items-center justify-between">
          <div>
            <div className="font-serif text-[19px] font-semibold tracking-tight text-[var(--fg)] leading-none">
              SignalDesk
            </div>
            <div className="mt-1 font-mono text-[10px] uppercase tracking-wider text-[var(--accent)]">
              Private Studio
            </div>
          </div>
          <Link
            to="/"
            title="View public desk"
            className="font-mono text-[11px] text-[var(--muted)] hover:text-[var(--fg)]"
          >
            Public ↗
          </Link>
        </div>

        <nav className="flex-1 p-3 space-y-1 overflow-y-auto sidebar-scroll">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`cursor-pointer w-full text-left px-3 py-2.5 rounded-[3px] border transition-colors flex items-start gap-2.5 ${
                  active
                    ? 'bg-[var(--bg)] border-[var(--border-strong)] text-[var(--fg)]'
                    : 'bg-transparent border-transparent text-[var(--muted)] hover:text-[var(--fg)] hover:bg-[var(--bg)]/50'
                }`}
              >
                <Icon className={`w-4 h-4 mt-0.5 shrink-0 ${active ? 'text-[var(--accent)]' : ''}`} />
                <div className="min-w-0">
                  <div className="font-sans text-[13px] font-medium leading-tight">
                    {item.label}
                  </div>
                  <div className="mt-0.5 font-mono text-[10.5px] text-[var(--muted)] truncate">
                    {item.caption}
                  </div>
                </div>
              </button>
            );
          })}
        </nav>

        <div className="p-3 border-t border-[var(--border)] space-y-2.5">
          <div className="px-2 font-mono text-[11px] text-[var(--muted)] tabular-nums flex items-center justify-between">
            <span>Portfolio live</span>
            <strong className="text-[var(--fg)]">{posts.length}</strong>
          </div>
          <div className="px-2 font-mono text-[11px] text-[var(--muted)] tabular-nums flex items-center justify-between">
            <span>Queue drafts</span>
            <strong className="text-[var(--fg)]">{drafts.filter((d) => d.status === 'queued').length}</strong>
          </div>
          <div className="flex items-center gap-1.5 pt-1">
            <button
              type="button"
              onClick={toggleTheme}
              className="cursor-pointer flex-1 h-8 inline-flex items-center justify-center gap-1.5 border border-[var(--border)] bg-[var(--bg)] font-mono text-[11px] text-[var(--muted)] hover:text-[var(--fg)] rounded-[3px]"
            >
              {dark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
              <span>{dark ? 'Light' : 'Dark'}</span>
            </button>
            <button
              type="button"
              onClick={() => void signOutUser()}
              title="Sign out"
              className="cursor-pointer h-8 px-2.5 inline-flex items-center justify-center border border-[var(--border)] bg-[var(--bg)] text-[var(--muted)] hover:text-rose-600 rounded-[3px]"
            >
              <LogOut className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </aside>

      {/* Main Studio Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Mobile Header */}
        <header className="lg:hidden sticky top-0 z-30 h-14 border-b border-[var(--border)] bg-[var(--surface)] px-4 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              aria-label="Toggle navigation"
              className="cursor-pointer p-1.5 border border-[var(--border)] rounded-[3px]"
            >
              {mobileMenuOpen ? <X className="w-4 h-4" /> : <Menu className="w-4 h-4" />}
            </button>
            <span className="font-serif text-[18px] font-semibold">SignalDesk Studio</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={toggleTheme}
              className="cursor-pointer p-1.5 border border-[var(--border)] rounded-[3px]"
            >
              {dark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            </button>
            <Link to="/" className="font-mono text-[11.5px] text-[var(--muted)]">
              Public ↗
            </Link>
          </div>
        </header>

        {/* Mobile Drawer */}
        {mobileMenuOpen && (
          <div className="lg:hidden border-b border-[var(--border)] bg-[var(--surface)] p-3 space-y-1">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setActiveTab(item.id);
                    setMobileMenuOpen(false);
                  }}
                  className={`cursor-pointer w-full text-left px-3 py-2 rounded-[3px] flex items-center gap-2.5 text-[13px] font-sans ${
                    active ? 'bg-[var(--bg)] font-medium text-[var(--fg)]' : 'text-[var(--muted)]'
                  }`}
                >
                  <Icon className="w-4 h-4" />
                  <span>{item.label}</span>
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => void signOutUser()}
              className="cursor-pointer w-full text-left px-3 py-2 text-[12.5px] font-mono text-rose-600 flex items-center gap-2"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign out</span>
            </button>
          </div>
        )}

        {/* Compact Connections & Runners Strip */}
        <div className="border-b border-[var(--border)] bg-[var(--surface)]/70 px-4 sm:px-6 lg:px-8 py-2">
          <div className="max-w-6xl mx-auto flex flex-wrap items-center justify-between gap-2 font-mono text-[11.5px]">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[var(--muted)]">
              <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                <GitBranch className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                <span>GitHub:</span>
                {ghStatus?.connected ? (
                  <strong className="text-emerald-600 dark:text-emerald-400 tabular-nums">
                    @{ghStatus.login} · {ghRepos.length} public
                  </strong>
                ) : (
                  <button
                    type="button"
                    onClick={() =>
                      ghStatus?.configured === false
                        ? setActiveTab('settings')
                        : void handleQuickConnectGitHub()
                    }
                    className="cursor-pointer text-[var(--accent-text)] hover:underline whitespace-nowrap"
                  >
                    {ghStatus?.configured === false ? 'Set up GITHUB_TOKEN' : 'Connect GitHub'}
                  </button>
                )}
              </span>

              <span aria-hidden="true" className="text-[var(--border-strong)]">
                ·
              </span>

              <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                <FlaskConical className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                <span>Colab:</span>
                <strong className="text-[var(--fg)] font-normal">
                  {ghStatus?.connected ? '1-click via GitHub' : 'Copy & Open ready'}
                </strong>
              </span>
            </div>

            <button
              type="button"
              onClick={() => setActiveTab('settings')}
              className="cursor-pointer text-[var(--muted)] hover:text-[var(--fg)] hover:underline whitespace-nowrap shrink-0"
            >
              Connections &amp; Runners →
            </button>
          </div>
        </div>

        {/* Active Workspace Content */}
        <main className="flex-1 w-full max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-6 page-fade">
          {activeTab === 'discover' && (
            <AdminAutopilot
              posts={posts}
              onPostPublished={(post) => handlePostPublished(post)}
              onOpenDraftInEditor={handleOpenDraftInEditor}
            />
          )}

          {activeTab === 'editor' && (
            <InlineDraftEditor
              drafts={drafts}
              selectedDraftId={selectedDraftId}
              onSelectDraftId={setSelectedDraftId}
              existingSlugs={existingSlugs}
              onDraftSaved={handleDraftSaved}
              onPostPublished={handlePostPublished}
              onSendToSocial={handleSendToSocial}
            />
          )}

          {activeTab === 'social' && (
            <SocialRepurposerPanel
              drafts={drafts}
              posts={posts}
              initialDraft={socialInitialDraft}
            />
          )}

          {activeTab === 'voice' && <VoiceLabPanel />}

          {activeTab === 'billing' && <AdminBilling />}

          {activeTab === 'settings' && (
            <StudioConnectionsSettings
              externalGhStatus={ghStatus}
              externalGhRepos={ghRepos}
              onRefreshGitHub={refreshGitHubStatus}
            />
          )}
        </main>
      </div>
    </div>
  );
}
