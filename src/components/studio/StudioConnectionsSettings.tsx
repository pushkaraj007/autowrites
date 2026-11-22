import { useEffect, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  ExternalLink,
  FlaskConical,
  FolderGit2,
  GitBranch,
  Laptop,
  Loader2,
  Plus,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import {
  createGitHubLabRepo,
  disconnectGitHubOAuth,
  fetchGitHubAuthStatus,
  fetchGitHubOAuthUrl,
  fetchGitHubRepos,
  loadDefaultLabGitHubRepo,
  saveDefaultLabGitHubRepo,
} from '../../services/autopilotService.ts';
import { COLAB_BLANK_NOTEBOOK_URL } from '../../services/colabDriveService.ts';
import type { GitHubAuthStatus, GitHubRepoSummary } from '../../types.ts';
import { useToast } from '../admin/AdminToast.tsx';

interface StudioConnectionsSettingsProps {
  externalGhStatus?: GitHubAuthStatus | null;
  externalGhRepos?: GitHubRepoSummary[];
  onRefreshGitHub?: () => Promise<void>;
}

export function StudioConnectionsSettings({
  externalGhStatus,
  externalGhRepos,
  onRefreshGitHub,
}: StudioConnectionsSettingsProps) {
  const { toast } = useToast();

  const [localGhStatus, setLocalGhStatus] = useState<GitHubAuthStatus | null>(
    externalGhStatus ?? null,
  );
  const [localGhRepos, setLocalGhRepos] = useState<GitHubRepoSummary[]>(externalGhRepos ?? []);
  const [loadingGh, setLoadingGh] = useState(false);

  const savedDefault = loadDefaultLabGitHubRepo();
  const [defaultRepoFull, setDefaultRepoFull] = useState(savedDefault?.fullName || '');
  const [defaultBranch, setDefaultBranch] = useState(savedDefault?.branch || 'main');
  const [copiedCallback, setCopiedCallback] = useState(false);
  const [newRepoName, setNewRepoName] = useState('');
  const [creatingRepo, setCreatingRepo] = useState(false);

  const ghStatus = externalGhStatus ?? localGhStatus;
  const ghRepos = externalGhRepos && externalGhRepos.length > 0 ? externalGhRepos : localGhRepos;

  const callbackUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/auth/github/callback`
      : '/auth/github/callback';

  const refreshGitHub = async () => {
    setLoadingGh(true);
    try {
      if (onRefreshGitHub) {
        await onRefreshGitHub();
      } else {
        const st = await fetchGitHubAuthStatus();
        setLocalGhStatus(st);
        if (st.connected) {
          const repos = await fetchGitHubRepos();
          setLocalGhRepos(repos);
        } else {
          setLocalGhRepos([]);
        }
      }
    } catch {
      // Non-fatal
    } finally {
      setLoadingGh(false);
    }
  };

  useEffect(() => {
    if (!ghStatus) {
      void refreshGitHub();
    }
  }, []);

  const handleConnectGitHub = async () => {
    try {
      const { url } = await fetchGitHubOAuthUrl();
      const popup = window.open(url, 'github_oauth_settings', 'width=640,height=720');
      if (!popup) {
        toast('Popup blocked. Please allow popups for GitHub sign-in.', 'error');
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Unable to launch GitHub OAuth.', 'error');
    }
  };

  const handleDisconnectGitHub = async () => {
    await disconnectGitHubOAuth();
    setLocalGhStatus((prev) => (prev ? { ...prev, connected: false, login: undefined } : prev));
    setLocalGhRepos([]);
    if (onRefreshGitHub) await onRefreshGitHub();
    toast('Disconnected GitHub OAuth.', 'info');
  };

  const handleSaveDefaultRepo = (fullName: string, branch: string) => {
    setDefaultRepoFull(fullName);
    const cleanBranch = branch.trim() || 'main';
    setDefaultBranch(cleanBranch);
    if (fullName) {
      saveDefaultLabGitHubRepo({ fullName, branch: cleanBranch });
      toast(`Default public Lab repo set to ${fullName} (${cleanBranch}).`, 'success');
    } else {
      saveDefaultLabGitHubRepo(null);
      toast('Cleared default Lab repo.', 'info');
    }
  };

  const handleCopyCallback = async () => {
    try {
      await navigator.clipboard.writeText(callbackUrl);
      setCopiedCallback(true);
      window.setTimeout(() => setCopiedCallback(false), 1800);
    } catch {
      toast('Copy failed — select and copy manually.', 'error');
    }
  };

  const handleCreateQuickRepo = async () => {
    const clean = newRepoName.trim();
    if (!clean) return;
    setCreatingRepo(true);
    try {
      const created = await createGitHubLabRepo({
        name: clean,
        description: 'Reproducible engineering labs created by SignalDesk Studio',
      });
      setLocalGhRepos((prev) => [created, ...prev.filter((r) => r.fullName !== created.fullName)]);
      handleSaveDefaultRepo(created.fullName, created.defaultBranch || 'main');
      setNewRepoName('');
      if (onRefreshGitHub) await onRefreshGitHub();
      toast(`Created public GitHub repo ${created.fullName} and set as default.`, 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to create repository.', 'error');
    } finally {
      setCreatingRepo(false);
    }
  };

  const selectedRepoObj = ghRepos.find((r) => r.fullName === defaultRepoFull) || null;

  return (
    <div className="space-y-8 max-w-5xl mx-auto min-w-0">
      <header className="border-b border-[var(--border)] pb-5 space-y-2">
        <h2 className="font-serif text-[28px] font-medium text-[var(--fg)] tracking-tight leading-tight">
          Connections &amp; Compute Runners
        </h2>
        <p className="font-sans text-[14px] text-[var(--muted)] max-w-2xl leading-relaxed">
          Connect a public GitHub repository for automated Actions CPU execution and 1-click Google Colab notebooks — no Google Drive OAuth required.
        </p>
      </header>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch">
        {/* Card 1: GitHub Public Lab Repos & Actions */}
        <section className="border border-[var(--border)] bg-[var(--surface)] rounded-[6px] p-5 flex flex-col justify-between gap-5">
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="space-y-1">
                <div className="flex items-center gap-2 font-sans text-[15.5px] font-semibold text-[var(--fg)]">
                  <FolderGit2 className="w-4 h-4 text-[var(--accent)] shrink-0" />
                  <span>GitHub Public Lab Repos</span>
                </div>
                <div className="font-mono text-[11.5px] text-[var(--muted)] flex flex-wrap items-center gap-1.5">
                  {ghStatus?.connected ? (
                    <>
                      <span className="text-emerald-600 dark:text-emerald-400 font-medium">
                        Connected as @{ghStatus.login}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {ghStatus.authMode === 'pat' ? 'Server GITHUB_TOKEN' : 'GitHub OAuth'}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">{ghRepos.length} public</span>
                    </>
                  ) : (
                    <span>Not connected · Public repos only (private repos untouched)</span>
                  )}
                </div>
              </div>
              {ghStatus?.connected && (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-1" />
              )}
            </div>

            <p className="font-sans text-[13px] text-[var(--muted)] leading-relaxed">
              Pushes sanitized lab bundles to a dedicated <strong className="text-[var(--fg)]">public</strong> repository. Public repos get unlimited free GitHub Actions CPU runs and instant 1-click Google Colab URLs.
            </p>

            {ghStatus?.connected ? (
              <div className="space-y-4 pt-1 border-t border-[var(--border)]">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-3">
                  <div className="sm:col-span-2 space-y-1.5">
                    <label
                      htmlFor="default-lab-repo-select"
                      className="block font-mono text-[11px] text-[var(--muted)]"
                    >
                      Default Public Lab Repository
                    </label>
                    <select
                      id="default-lab-repo-select"
                      value={defaultRepoFull}
                      onChange={(e) => {
                        const nextFull = e.target.value;
                        const found = ghRepos.find((r) => r.fullName === nextFull);
                        handleSaveDefaultRepo(nextFull, found?.defaultBranch || defaultBranch);
                      }}
                      className="w-full min-h-[40px] px-2.5 py-1.5 bg-[var(--bg)] border border-[var(--border)] rounded-[5px] font-mono text-[12px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
                    >
                      <option value="">Select a public repository…</option>
                      {ghRepos.map((r) => (
                        <option key={r.id} value={r.fullName}>
                          {r.fullName}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1.5">
                    <label
                      htmlFor="default-lab-branch-input"
                      className="block font-mono text-[11px] text-[var(--muted)]"
                    >
                      Branch
                    </label>
                    <input
                      id="default-lab-branch-input"
                      type="text"
                      value={defaultBranch}
                      onChange={(e) => handleSaveDefaultRepo(defaultRepoFull, e.target.value)}
                      className="w-full min-h-[40px] px-2.5 py-1.5 bg-[var(--bg)] border border-[var(--border)] rounded-[5px] font-mono text-[12px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
                    />
                  </div>
                </div>

                {selectedRepoObj && (
                  <div className="flex items-center justify-between gap-2 text-[12px] font-mono text-[var(--muted)]">
                    <span className="truncate">Active: {selectedRepoObj.fullName}</span>
                    <a
                      href={selectedRepoObj.htmlUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-[var(--accent-text)] hover:underline whitespace-nowrap shrink-0"
                    >
                      <span>Open Repo</span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  </div>
                )}

                <div className="space-y-1.5">
                  <label
                    htmlFor="new-public-lab-repo"
                    className="block font-mono text-[11px] text-[var(--muted)]"
                  >
                    Create a dedicated public Lab repository
                  </label>
                  <div className="flex gap-2">
                    <input
                      id="new-public-lab-repo"
                      type="text"
                      value={newRepoName}
                      onChange={(e) => setNewRepoName(e.target.value)}
                      placeholder="e.g. signaldesk-labs"
                      className="flex-1 min-w-0 min-h-[40px] px-3 py-1.5 bg-[var(--bg)] border border-[var(--border)] rounded-[5px] font-mono text-[12px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
                    />
                    <button
                      type="button"
                      onClick={() => void handleCreateQuickRepo()}
                      disabled={creatingRepo || !newRepoName.trim()}
                      className="cursor-pointer min-h-[40px] px-3.5 py-1.5 bg-[var(--fg)] text-[var(--bg)] hover:opacity-90 disabled:opacity-40 rounded-[5px] font-sans text-[12.5px] font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                    >
                      {creatingRepo ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Plus className="w-3.5 h-3.5" />
                      )}
                      <span>Create Repo</span>
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <div className="border-t border-[var(--border)] pt-4 space-y-3">
                <div className="font-sans text-[13px] font-semibold text-[var(--fg)]">
                  60-Second Free Setup (Server-Side Token)
                </div>
                <ol className="list-decimal pl-4 space-y-1.5 font-sans text-[12.5px] text-[var(--muted)] leading-relaxed">
                  <li>
                    In GitHub, open <strong className="text-[var(--fg)]">Settings → Developer settings → Personal access tokens → Fine-grained tokens</strong>.
                  </li>
                  <li>
                    Grant <strong className="text-[var(--fg)]">Read and write</strong> for{' '}
                    <code className="font-mono text-[11.5px] text-[var(--fg)]">Contents</code>,{' '}
                    <code className="font-mono text-[11.5px] text-[var(--fg)]">Actions</code>, and{' '}
                    <code className="font-mono text-[11.5px] text-[var(--fg)]">Workflows</code> (plus{' '}
                    <code className="font-mono text-[11.5px] text-[var(--fg)]">Administration</code> if you want SignalDesk to auto-create repos).
                  </li>
                  <li>
                    Save the token as <code className="font-mono text-[11.5px] text-[var(--fg)]">GITHUB_TOKEN</code> in your app&apos;s Secrets panel and reload.
                  </li>
                </ol>
              </div>
            )}
          </div>

          <div className="pt-3 border-t border-[var(--border)] flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              {ghStatus?.connected ? (
                <>
                  <button
                    type="button"
                    onClick={() => void refreshGitHub()}
                    disabled={loadingGh}
                    className="cursor-pointer min-h-[40px] px-3 py-1.5 border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)] rounded-[5px] font-sans text-[12.5px] font-medium text-[var(--fg)] inline-flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${loadingGh ? 'animate-spin' : ''}`} />
                    <span>Refresh Repos</span>
                  </button>
                  {ghStatus.authMode !== 'pat' && (
                    <button
                      type="button"
                      onClick={() => void handleDisconnectGitHub()}
                      className="cursor-pointer min-h-[40px] px-3 py-1.5 border border-[var(--border)] bg-[var(--bg)] hover:border-red-500/60 rounded-[5px] font-sans text-[12.5px] text-[var(--muted)] hover:text-red-600 dark:hover:text-red-400 whitespace-nowrap"
                    >
                      Disconnect
                    </button>
                  )}
                </>
              ) : (
                <>
                  {ghStatus?.configured !== false && (
                    <button
                      type="button"
                      onClick={() => void handleConnectGitHub()}
                      className="cursor-pointer min-h-[40px] px-4 py-2 bg-[var(--fg)] text-[var(--bg)] hover:opacity-90 rounded-[5px] font-sans text-[13px] font-medium inline-flex items-center gap-2 whitespace-nowrap"
                    >
                      <GitBranch className="w-4 h-4" />
                      <span>Connect GitHub OAuth</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void refreshGitHub()}
                    disabled={loadingGh}
                    className="cursor-pointer min-h-[40px] px-3.5 py-2 border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)] rounded-[5px] font-sans text-[12.5px] font-medium text-[var(--fg)] inline-flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${loadingGh ? 'animate-spin' : ''}`} />
                    <span>Check Connection</span>
                  </button>
                </>
              )}
            </div>

            <details className="w-full pt-1">
              <summary className="cursor-pointer font-mono text-[11px] text-[var(--muted)] hover:text-[var(--fg)]">
                Optional: GitHub OAuth App callback URL
              </summary>
              <div className="flex items-center gap-2 pt-2">
                <code className="flex-1 min-w-0 truncate px-2.5 py-1.5 bg-[var(--bg)] border border-[var(--border)] rounded-[4px] font-mono text-[11.5px] text-[var(--fg)]">
                  {callbackUrl}
                </code>
                <button
                  type="button"
                  onClick={() => void handleCopyCallback()}
                  className="cursor-pointer min-h-[34px] px-2.5 py-1 border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)] rounded-[4px] font-mono text-[11px] text-[var(--fg)] inline-flex items-center gap-1 shrink-0 whitespace-nowrap"
                >
                  {copiedCallback ? (
                    <Check className="w-3.5 h-3.5 text-emerald-500" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  <span>{copiedCallback ? 'Copied' : 'Copy'}</span>
                </button>
              </div>
            </details>
          </div>
        </section>

        {/* Card 2: Google Colab via GitHub (Zero Drive OAuth) */}
        <section className="border border-[var(--border)] bg-[var(--surface)] rounded-[6px] p-5 flex flex-col justify-between gap-5">
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="space-y-1">
                <div className="flex items-center gap-2 font-sans text-[15.5px] font-semibold text-[var(--fg)]">
                  <FlaskConical className="w-4 h-4 text-[var(--accent)] shrink-0" />
                  <span>Google Colab (Via GitHub)</span>
                </div>
                <div className="font-mono text-[11.5px] text-emerald-600 dark:text-emerald-400">
                  Zero Google Drive OAuth · Ready immediately
                </div>
              </div>
              <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-1" />
            </div>

            <p className="font-sans text-[13px] text-[var(--muted)] leading-relaxed">
              Google Drive OAuth has been removed completely so Studio never asks for Drive access or hits Google verification blocks. Launch Colab seamlessly in two ways:
            </p>

            <div className="space-y-3 border-t border-[var(--border)] pt-3.5">
              <div className="space-y-0.5">
                <div className="font-sans text-[13px] font-semibold text-[var(--fg)]">
                  01. GitHub → 1-Click Colab (Recommended)
                </div>
                <p className="font-sans text-[12.5px] text-[var(--muted)] leading-relaxed">
                  Push any Lab from Step 3 to your public GitHub repo to generate a permanent{' '}
                  <code className="font-mono text-[11px] text-[var(--fg)]">
                    colab.research.google.com/github/...
                  </code>{' '}
                  link with full multi-cell notebooks and free T4 GPU access.
                </p>
              </div>

              <div className="space-y-0.5">
                <div className="font-sans text-[13px] font-semibold text-[var(--fg)]">
                  02. Instant Blank Colab (Zero Setup)
                </div>
                <p className="font-sans text-[12.5px] text-[var(--muted)] leading-relaxed">
                  Inside any Lab, click <strong className="text-[var(--fg)]">Copy Script &amp; Open Blank Colab</strong> to copy the self-contained script and open a fresh notebook — press <code className="font-mono text-[11px] text-[var(--fg)]">Ctrl+V</code> → <code className="font-mono text-[11px] text-[var(--fg)]">Shift+Enter</code>, or upload the downloaded <code className="font-mono text-[11px] text-[var(--fg)]">.ipynb</code>.
                </p>
              </div>
            </div>
          </div>

          <div className="pt-3 border-t border-[var(--border)] flex flex-wrap items-center justify-between gap-2">
            <a
              href={COLAB_BLANK_NOTEBOOK_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="min-h-[40px] px-4 py-2 bg-[var(--fg)] text-[var(--bg)] hover:opacity-90 rounded-[5px] font-sans text-[13px] font-medium inline-flex items-center gap-2 whitespace-nowrap"
            >
              <ExternalLink className="w-4 h-4" />
              <span>Open Blank Google Colab</span>
            </a>

            <span className="font-mono text-[11px] text-[var(--muted)] inline-flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
              <span>Secret scan runs before every push</span>
            </span>
          </div>
        </section>
      </div>

      {/* Execution Architecture Summary — Flat Hairline Grid (No Nested Boxes) */}
      <section className="border-t border-[var(--border)] pt-6 space-y-4">
        <div className="flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-[var(--accent)] shrink-0" />
          <h3 className="font-sans text-[15px] font-semibold text-[var(--fg)]">
            Where Your Code Executes &amp; Security Boundaries
          </h3>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2 font-sans text-[13.5px] font-semibold text-[var(--fg)]">
              <Laptop className="w-4 h-4 text-[var(--accent)] shrink-0" />
              <span>01. Browser Sandbox</span>
            </div>
            <p className="font-sans text-[12.5px] text-[var(--muted)] leading-relaxed">
              Runs Pyodide (Python 3.11 WebAssembly), DuckDB-Wasm (SQL), and JS inside your browser tab&apos;s RAM. Zero setup needed; compact measured metrics save to Firestore.
            </p>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center gap-2 font-sans text-[13.5px] font-semibold text-[var(--fg)]">
              <Cpu className="w-4 h-4 text-[var(--accent)] shrink-0" />
              <span>02. GitHub Actions CPU</span>
            </div>
            <p className="font-sans text-[12.5px] text-[var(--muted)] leading-relaxed">
              Runs on GitHub&apos;s Ubuntu 2-core runner via <code className="font-mono text-[11px]">.github/workflows/run-lab.yml</code> (10m timeout, unlimited free on public repos) and commits verified <code className="font-mono text-[11px]">metrics.json</code> back automatically.
            </p>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center gap-2 font-sans text-[13.5px] font-semibold text-[var(--fg)]">
              <FlaskConical className="w-4 h-4 text-[var(--accent)] shrink-0" />
              <span>03. Google Colab via GitHub</span>
            </div>
            <p className="font-sans text-[12.5px] text-[var(--muted)] leading-relaxed">
              Pushes an output-stripped, secret-scanned <code className="font-mono text-[11px]">.ipynb</code> to your public repo and opens it directly in Colab CPU/T4 GPU — zero Google Drive API tokens ever requested.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}

export default StudioConnectionsSettings;
