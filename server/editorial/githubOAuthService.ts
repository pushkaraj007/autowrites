import crypto from 'node:crypto';
import type express from 'express';
import type {
  GitHubAuthStatus,
  GitHubRepoSummary,
  LabPinnedMetric,
  LabReproMetadata,
  ReproBundleFile,
} from '../../src/types.ts';
import {
  buildLabActionsWorkflowYaml,
  scanBundleForSafety,
  stripNotebookOutputs,
} from '../../src/utils/labSafetyAndBundle.ts';
import { billingGuard } from '../billingGuard.ts';

interface GitHubSessionEntry {
  accessToken: string;
  login: string;
  avatarUrl: string;
  scopes: string[];
  createdAt: number;
}

const SESSION_COOKIE_NAME = 'gh_lab_sid';
const SESSION_TTL_MS = 12 * 60 * 60_000; // 12 hours in-memory
const OAUTH_STATE_TTL_MS = 10 * 60_000; // 10 minutes
// Amendment 1: strictly public_repo + workflow + read:user — NEVER full `repo` scope!
export const GITHUB_REQUIRED_SCOPES = ['public_repo', 'workflow', 'read:user'] as const;
export const LAB_ACTIONS_WORKFLOW_PATH = '.github/workflows/run-lab.yml';

const pendingStates = new Map<string, { createdAt: number; redirectUri: string }>();
const githubSessions = new Map<string, GitHubSessionEntry>();

function pruneExpired() {
  const now = Date.now();
  for (const [k, v] of pendingStates.entries()) {
    if (now - v.createdAt > OAUTH_STATE_TTL_MS) pendingStates.delete(k);
  }
  for (const [k, v] of githubSessions.entries()) {
    if (now - v.createdAt > SESSION_TTL_MS) githubSessions.delete(k);
  }
}

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

function captureGitHubRateHeaders(res: Response) {
  const rem = Number(res.headers.get('x-ratelimit-remaining'));
  const lim = Number(res.headers.get('x-ratelimit-limit'));
  const rst = Number(res.headers.get('x-ratelimit-reset'));
  if (Number.isFinite(rem) && Number.isFinite(lim)) {
    billingGuard.recordGitHubQuota(rem, lim, Number.isFinite(rst) ? rst : null);
  }
}

export function getGitHubConfig() {
  const clientId = (process.env.GITHUB_CLIENT_ID || '').trim();
  const clientSecret = (process.env.GITHUB_CLIENT_SECRET || '').trim();
  const patToken = (process.env.GITHUB_TOKEN || '').trim();
  const appUrl = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
  const sharedUrl = (process.env.SHARED_APP_URL || '').trim().replace(/\/+$/, '');
  return {
    clientId,
    clientSecret,
    patToken,
    patConfigured: Boolean(patToken),
    configured: Boolean((clientId && clientSecret) || patToken),
    oauthConfigured: Boolean(clientId && clientSecret),
    appUrl,
    sharedUrl,
  };
}

export function resolveGitHubRedirectUri(req: express.Request, clientOrigin?: string): string {
  const { appUrl, sharedUrl } = getGitHubConfig();
  const proto = (req.headers['x-forwarded-proto'] as string)?.split(',')[0]?.trim() || req.protocol || 'https';
  const host = (req.headers['x-forwarded-host'] as string)?.split(',')[0]?.trim() || req.get('host') || 'localhost:3000';
  const serverOrigin = `${proto}://${host}`;

  const allowedOrigins = new Set<string>([serverOrigin]);
  for (const candidate of [appUrl, sharedUrl]) {
    if (candidate && /^https?:\/\//i.test(candidate)) {
      try {
        allowedOrigins.add(new URL(candidate).origin);
      } catch {
        // ignore invalid env URL
      }
    }
  }

  if (clientOrigin) {
    try {
      const normalized = new URL(clientOrigin).origin;
      if (allowedOrigins.has(normalized)) {
        return `${normalized}/auth/github/callback`;
      }
    } catch {
      // ignore invalid origin
    }
  }

  if (appUrl && /^https?:\/\//i.test(appUrl)) {
    return `${new URL(appUrl).origin}/auth/github/callback`;
  }
  return `${serverOrigin}/auth/github/callback`;
}

export function buildGitHubAuthorizeUrl(req: express.Request, clientOrigin?: string): {
  url: string;
  redirectUri: string;
  scopes: string[];
} {
  pruneExpired();
  const { clientId, oauthConfigured } = getGitHubConfig();
  if (!oauthConfigured) {
    throw new Error(
      'GitHub OAuth App is not configured. Either add a free GITHUB_TOKEN Personal Access Token (recommended, 30s setup) or add GITHUB_CLIENT_ID + GITHUB_CLIENT_SECRET in environment secrets.',
    );
  }
  const redirectUri = resolveGitHubRedirectUri(req, clientOrigin);
  const state = crypto.randomBytes(24).toString('hex');
  pendingStates.set(state, { createdAt: Date.now(), redirectUri });

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    // Strictly public_repo + workflow + read:user (NEVER full repo scope)
    scope: GITHUB_REQUIRED_SCOPES.join(' '),
    state,
  });

  return {
    url: `https://github.com/login/oauth/authorize?${params.toString()}`,
    redirectUri,
    scopes: [...GITHUB_REQUIRED_SCOPES],
  };
}

export async function handleGitHubOAuthCallback(
  req: express.Request,
  res: express.Response,
): Promise<void> {
  pruneExpired();
  const code = typeof req.query.code === 'string' ? req.query.code.trim() : '';
  const state = typeof req.query.state === 'string' ? req.query.state.trim() : '';
  const errorParam = typeof req.query.error === 'string' ? req.query.error.trim() : '';

  const fallbackOrigin = new URL(resolveGitHubRedirectUri(req)).origin;

  const sendPopupHtml = (ok: boolean, message: string, login?: string, targetOrigin = fallbackOrigin) => {
    const safePayload = JSON.stringify({
      type: ok ? 'GITHUB_OAUTH_SUCCESS' : 'GITHUB_OAUTH_ERROR',
      message,
      login: login || '',
    }).replace(/</g, '\\u003c');
    const safeTargetOrigin = JSON.stringify(targetOrigin).replace(/</g, '\\u003c');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.send(`<!doctype html>
<html>
  <head><meta charset="utf-8"><title>GitHub Connection</title></head>
  <body style="font-family:system-ui,sans-serif;padding:24px;color:#111;">
    <p>${ok ? 'GitHub connected successfully (public_repo + workflow). Closing window…' : 'GitHub sign-in failed. You can close this window.'}</p>
    <script>
      try {
        if (window.opener) {
          window.opener.postMessage(${safePayload}, ${safeTargetOrigin});
          window.close();
        }
      } catch (e) {}
    </script>
  </body>
</html>`);
  };

  if (errorParam || !code || !state) {
    sendPopupHtml(false, errorParam || 'Missing authorization code or state.');
    return;
  }

  const stateEntry = pendingStates.get(state);
  pendingStates.delete(state);
  if (!stateEntry) {
    sendPopupHtml(false, 'Expired or invalid OAuth state. Please try connecting again.');
    return;
  }
  const verifiedOrigin = new URL(stateEntry.redirectUri).origin;

  const { clientId, clientSecret, oauthConfigured } = getGitHubConfig();
  if (!oauthConfigured) {
    sendPopupHtml(false, 'Server GitHub OAuth credentials are missing.');
    return;
  }

  try {
    const tokenRes = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'User-Agent': 'PushkarajLab-GitHubOAuth/1.0',
      },
      body: JSON.stringify({
        client_id: clientId,
        client_secret: clientSecret,
        code,
        redirect_uri: stateEntry.redirectUri,
      }),
      signal: AbortSignal.timeout(10000),
    });

    const tokenJson = (await tokenRes.json()) as {
      access_token?: string;
      scope?: string;
      error?: string;
      error_description?: string;
    };

    if (!tokenRes.ok || !tokenJson.access_token) {
      sendPopupHtml(false, tokenJson.error_description || tokenJson.error || 'Token exchange failed.');
      return;
    }

    const viewerRes = await fetch('https://api.github.com/user', {
      headers: {
        Authorization: `Bearer ${tokenJson.access_token}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'PushkarajLab-GitHubOAuth/1.0',
      },
      signal: AbortSignal.timeout(8000),
    });
    captureGitHubRateHeaders(viewerRes);

    if (!viewerRes.ok) {
      sendPopupHtml(false, 'Failed to read authenticated GitHub profile.');
      return;
    }
    const viewer = (await viewerRes.json()) as { login?: string; avatar_url?: string };
    const grantedScopes = (tokenJson.scope || '')
      .split(/[,\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    const sid = crypto.randomBytes(32).toString('hex');
    githubSessions.set(sid, {
      accessToken: tokenJson.access_token,
      login: viewer.login || 'github-user',
      avatarUrl: viewer.avatar_url || '',
      scopes: grantedScopes.length > 0 ? grantedScopes : [...GITHUB_REQUIRED_SCOPES],
      createdAt: Date.now(),
    });

    res.setHeader(
      'Set-Cookie',
      `${SESSION_COOKIE_NAME}=${encodeURIComponent(sid)}; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
    );

    sendPopupHtml(true, 'Connected to GitHub.', viewer.login);
  } catch (err) {
    sendPopupHtml(false, err instanceof Error ? err.message : 'GitHub OAuth failed.');
  }
}

export function getGitHubSessionFromRequest(req: express.Request): GitHubSessionEntry | null {
  pruneExpired();
  const cookies = parseCookies(req.headers.cookie);
  const sid = cookies[SESSION_COOKIE_NAME];
  if (!sid) return null;
  return githubSessions.get(sid) || null;
}

export function clearGitHubSession(req: express.Request, res: express.Response): void {
  const cookies = parseCookies(req.headers.cookie);
  const sid = cookies[SESSION_COOKIE_NAME];
  if (sid) githubSessions.delete(sid);
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=0`,
  );
}

let cachedPatViewer: {
  tokenHash: string;
  login: string;
  avatarUrl: string;
  fetchedAt: number;
} | null = null;
const PAT_VIEWER_TTL_MS = 10 * 60_000;

async function resolvePatViewer(patToken: string): Promise<{ login: string; avatarUrl: string } | null> {
  const tokenHash = crypto.createHash('sha256').update(patToken).digest('hex').slice(0, 16);
  if (
    cachedPatViewer &&
    cachedPatViewer.tokenHash === tokenHash &&
    Date.now() - cachedPatViewer.fetchedAt < PAT_VIEWER_TTL_MS
  ) {
    return { login: cachedPatViewer.login, avatarUrl: cachedPatViewer.avatarUrl };
  }
  try {
    const res = await fetch('https://api.github.com/user', {
      headers: {
        Authorization: `Bearer ${patToken}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'PushkarajLab-GitHubOAuth/1.0',
        'X-GitHub-Api-Version': '2022-11-28',
      },
      signal: AbortSignal.timeout(7000),
    });
    captureGitHubRateHeaders(res);
    if (!res.ok) return null;
    const viewer = (await res.json()) as { login?: string; avatar_url?: string };
    if (!viewer.login) return null;
    cachedPatViewer = {
      tokenHash,
      login: viewer.login,
      avatarUrl: viewer.avatar_url || '',
      fetchedAt: Date.now(),
    };
    return { login: viewer.login, avatarUrl: viewer.avatar_url || '' };
  } catch {
    return null;
  }
}

/**
 * Resolves either an active GitHub OAuth cookie session OR the server's free
 * GITHUB_TOKEN Personal Access Token (no GitHub OAuth App required).
 */
export async function resolveGitHubSessionForRequest(
  req: express.Request,
): Promise<(GitHubSessionEntry & { authMode: 'oauth' | 'pat' }) | null> {
  const oauthSession = getGitHubSessionFromRequest(req);
  if (oauthSession) {
    return { ...oauthSession, authMode: 'oauth' };
  }
  const { patToken } = getGitHubConfig();
  if (!patToken) return null;
  const viewer = await resolvePatViewer(patToken);
  return {
    accessToken: patToken,
    login: viewer?.login || 'github-pat',
    avatarUrl: viewer?.avatarUrl || '',
    scopes: ['public_repo', 'workflow', 'read:user'],
    createdAt: Date.now(),
    authMode: 'pat',
  };
}

export function getGitHubAuthStatus(req: express.Request): GitHubAuthStatus {
  const cfg = getGitHubConfig();
  const session = getGitHubSessionFromRequest(req);
  const devCallback = resolveGitHubRedirectUri(req);
  const sharedCallback = cfg.sharedUrl
    ? `${cfg.sharedUrl}/auth/github/callback`
    : devCallback.replace('ais-dev-', 'ais-pre-');

  return {
    configured: cfg.configured,
    connected: Boolean(session || cfg.patConfigured),
    authMode: session ? 'oauth' : cfg.patConfigured ? 'pat' : 'none',
    patConfigured: cfg.patConfigured,
    login: session?.login,
    avatarUrl: session?.avatarUrl,
    scopes: session?.scopes || [...GITHUB_REQUIRED_SCOPES],
    callbackUrls: {
      development: devCallback,
      shared: sharedCallback,
    },
  };
}

export async function getGitHubAuthStatusAsync(req: express.Request): Promise<GitHubAuthStatus> {
  const cfg = getGitHubConfig();
  const oauthSession = getGitHubSessionFromRequest(req);
  const devCallback = resolveGitHubRedirectUri(req);
  const sharedCallback = cfg.sharedUrl
    ? `${cfg.sharedUrl}/auth/github/callback`
    : devCallback.replace('ais-dev-', 'ais-pre-');

  if (oauthSession) {
    return {
      configured: cfg.configured,
      connected: true,
      authMode: 'oauth',
      patConfigured: cfg.patConfigured,
      login: oauthSession.login,
      avatarUrl: oauthSession.avatarUrl,
      scopes: oauthSession.scopes,
      callbackUrls: {
        development: devCallback,
        shared: sharedCallback,
      },
    };
  }

  if (cfg.patConfigured) {
    const viewer = await resolvePatViewer(cfg.patToken);
    if (viewer) {
      return {
        configured: true,
        connected: true,
        authMode: 'pat',
        patConfigured: true,
        login: viewer.login,
        avatarUrl: viewer.avatarUrl,
        scopes: [...GITHUB_REQUIRED_SCOPES],
        callbackUrls: {
          development: devCallback,
          shared: sharedCallback,
        },
      };
    }
  }

  return {
    configured: cfg.oauthConfigured,
    connected: false,
    authMode: 'none',
    patConfigured: cfg.patConfigured,
    scopes: [...GITHUB_REQUIRED_SCOPES],
    callbackUrls: {
      development: devCallback,
      shared: sharedCallback,
    },
  };
}

/**
 * Automatically creates a new PUBLIC GitHub repository for an experiment/lab
 * via POST /user/repos (works on any free GitHub account with PAT or OAuth).
 * Public repos get unlimited free GitHub Actions CPU minutes + 1-click Colab URLs.
 */
export async function createPublicLabGitHubRepo(params: {
  accessToken: string;
  name: string;
  description?: string;
}): Promise<GitHubRepoSummary> {
  const cleanName = params.name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);

  if (!/^[a-z0-9][a-z0-9._-]{1,79}$/.test(cleanName)) {
    throw new Error(
      'Repository name must be 2–80 characters using letters, numbers, hyphens, dots, or underscores.',
    );
  }

  const description = (params.description || 'Reproducible engineering lab created by SignalDesk Studio')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240);

  const res = await fetch('https://api.github.com/user/repos', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
      'User-Agent': 'PushkarajLab-GitHubOAuth/1.0',
      'X-GitHub-Api-Version': '2022-11-28',
    },
    body: JSON.stringify({
      name: cleanName,
      description,
      private: false,
      auto_init: true,
    }),
    signal: AbortSignal.timeout(12000),
  });
  captureGitHubRateHeaders(res);

  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as {
      message?: string;
      errors?: Array<{ message?: string }>;
    };
    const detail = errBody.errors?.[0]?.message || errBody.message || `HTTP ${res.status}`;
    if (res.status === 422 && /already exists/i.test(detail)) {
      throw new Error(
        `Repository "${cleanName}" already exists on your GitHub account. Select it from the dropdown or pick a slightly different name.`,
      );
    }
    if (res.status === 403) {
      throw new Error(
        `GitHub token lacks permission to create repositories (${detail}). Enable "Repository creation" or "Administration: Read and write" on your free GitHub PAT.`,
      );
    }
    throw new Error(`GitHub refused to create repository "${cleanName}": ${detail}`);
  }

  const created = (await res.json()) as {
    id: number;
    name: string;
    full_name: string;
    owner?: { login?: string };
    default_branch?: string;
    html_url?: string;
  };

  return {
    id: created.id,
    name: created.name,
    fullName: created.full_name,
    owner: created.owner?.login || '',
    defaultBranch: created.default_branch || 'main',
    private: false,
    htmlUrl: created.html_url || `https://github.com/${created.full_name}`,
  };
}

/**
 * Lists ONLY PUBLIC repositories (Amendment 1: target one dedicated PUBLIC lab repo,
 * separate from private/portfolio repos).
 */
export async function listUserGitHubRepos(accessToken: string): Promise<GitHubRepoSummary[]> {
  const res = await fetch(
    'https://api.github.com/user/repos?visibility=public&sort=updated&per_page=50&affiliation=owner,collaborator',
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'PushkarajLab-GitHubOAuth/1.0',
        'X-GitHub-Api-Version': '2022-11-28',
      },
      signal: AbortSignal.timeout(9000),
    },
  );
  captureGitHubRateHeaders(res);
  if (!res.ok) {
    throw new Error(`GitHub returned HTTP ${res.status} while listing public repositories.`);
  }
  const raw = (await res.json()) as Array<{
    id: number;
    name: string;
    full_name: string;
    owner?: { login?: string };
    default_branch?: string;
    private?: boolean;
    html_url?: string;
  }>;

  return raw
    .filter((r) => !r.private)
    .map((r) => ({
      id: r.id,
      name: r.name,
      fullName: r.full_name,
      owner: r.owner?.login || '',
      defaultBranch: r.default_branch || 'main',
      private: false,
      htmlUrl: r.html_url || `https://github.com/${r.full_name}`,
    }));
}

async function assertPublicLabRepo(
  accessToken: string,
  owner: string,
  repo: string,
): Promise<void> {
  const res = await fetch(
    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'PushkarajLab-GitHubOAuth/1.0',
        'X-GitHub-Api-Version': '2022-11-28',
      },
      signal: AbortSignal.timeout(8000),
    },
  );
  captureGitHubRateHeaders(res);
  if (!res.ok) {
    throw new Error(`Unable to verify repository ${owner}/${repo} (HTTP ${res.status}).`);
  }
  const info = (await res.json()) as { private?: boolean };
  if (info.private) {
    throw new Error(
      `Refusing to push to private repo "${owner}/${repo}". Select a dedicated PUBLIC lab repository (public_repo scope only).`,
    );
  }
}

async function upsertGitHubFile(params: {
  accessToken: string;
  owner: string;
  repo: string;
  branch: string;
  repoFilePath: string;
  content: string;
  commitMessage: string;
}): Promise<string> {
  const { accessToken, owner, repo, branch, repoFilePath, content, commitMessage } = params;
  const headers = {
    Authorization: `Bearer ${accessToken}`,
    Accept: 'application/vnd.github+json',
    'Content-Type': 'application/json',
    'User-Agent': 'PushkarajLab-GitHubOAuth/1.0',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  const apiUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${repoFilePath
    .split('/')
    .map(encodeURIComponent)
    .join('/')}`;

  let existingSha: string | undefined;
  const headRes = await fetch(`${apiUrl}?ref=${encodeURIComponent(branch)}`, {
    method: 'GET',
    headers,
    signal: AbortSignal.timeout(7000),
  });
  captureGitHubRateHeaders(headRes);
  if (headRes.ok) {
    const existing = (await headRes.json()) as { sha?: string };
    existingSha = existing.sha;
  }

  const putRes = await fetch(apiUrl, {
    method: 'PUT',
    headers,
    body: JSON.stringify({
      message: commitMessage.slice(0, 160),
      content: Buffer.from(content, 'utf-8').toString('base64'),
      branch,
      ...(existingSha ? { sha: existingSha } : {}),
    }),
    signal: AbortSignal.timeout(10000),
  });
  captureGitHubRateHeaders(putRes);

  if (!putRes.ok) {
    const errText = await putRes.text().catch(() => '');
    throw new Error(`GitHub rejected ${repoFilePath} (HTTP ${putRes.status}): ${errText.slice(0, 200)}`);
  }

  const putJson = (await putRes.json()) as { commit?: { sha?: string } };
  return putJson.commit?.sha || '';
}

/**
 * Strips outputs on any .ipynb file BEFORE safety scan and push (Amendment 7).
 */
export function prepareSanitizedPushFiles(files: ReproBundleFile[]): ReproBundleFile[] {
  return files.map((file) => {
    if (file.path.toLowerCase().endsWith('.ipynb')) {
      return {
        ...file,
        content: stripNotebookOutputs(file.content),
      };
    }
    return file;
  });
}

export async function pushReproBundleToGitHub(params: {
  accessToken: string;
  owner: string;
  repo: string;
  branch: string;
  folderPath: string;
  commitMessage: string;
  files: ReproBundleFile[];
}): Promise<{
  owner: string;
  repo: string;
  branch: string;
  folderPath: string;
  repoFolderUrl: string;
  colabGithubUrl: string;
  lastCommitSha: string;
  pushedFiles: string[];
  safetyScanPassedAt: string;
}> {
  const { accessToken, owner, repo, branch, folderPath, commitMessage } = params;

  if (!/^[a-zA-Z0-9_.-]+$/.test(owner) || !/^[a-zA-Z0-9_.-]+$/.test(repo)) {
    throw new Error('Invalid GitHub owner or repository name.');
  }
  if (!/^[a-zA-Z0-9_./-]+$/.test(branch)) {
    throw new Error('Invalid GitHub branch name.');
  }
  const cleanFolder = folderPath.replace(/^\/+|\/+$/g, '');
  if (!/^labs\/[a-z0-9-]+$/.test(cleanFolder)) {
    throw new Error('Folder path must follow labs/<slug> format.');
  }

  // Enforce public-only dedicated lab repo
  await assertPublicLabRepo(accessToken, owner, repo);

  // MANDATORY SERVER-SIDE OUTPUT STRIPPING + SAFETY SCAN
  const sanitizedFiles = prepareSanitizedPushFiles(params.files);
  const safetyReport = scanBundleForSafety(sanitizedFiles);
  if (!safetyReport.passed) {
    const first = safetyReport.findings.find((f) => f.severity === 'critical');
    throw new Error(
      `Pre-push safety scan blocked push (${safetyReport.criticalCount} critical finding(s)): ${first?.filePath}:${first?.line} — ${first?.message}`,
    );
  }

  let lastCommitSha = '';
  const pushedFiles: string[] = [];

  for (const file of sanitizedFiles) {
    const cleanRel = file.path.replace(/^\/+/, '');
    if (cleanRel.includes('..')) {
      throw new Error(`Invalid file path in bundle: ${file.path}`);
    }
    const fullPath = `${cleanFolder}/${cleanRel}`;
    const sha = await upsertGitHubFile({
      accessToken,
      owner,
      repo,
      branch,
      repoFilePath: fullPath,
      content: file.content,
      commitMessage: `${commitMessage} (${cleanRel})`,
    });
    if (sha) lastCommitSha = sha;
    pushedFiles.push(fullPath);
  }

  return {
    owner,
    repo,
    branch,
    folderPath: cleanFolder,
    repoFolderUrl: `https://github.com/${owner}/${repo}/tree/${branch}/${cleanFolder}`,
    colabGithubUrl: `https://colab.research.google.com/github/${owner}/${repo}/blob/${branch}/${cleanFolder}/notebook.ipynb`,
    lastCommitSha,
    pushedFiles,
    safetyScanPassedAt: safetyReport.scannedAt,
  };
}

export function extractSanitizedFailureFromActionsLogs(rawLog: string): string {
  if (!rawLog || typeof rawLog !== 'string') return '';
  const noAnsi = rawLog
    // Strip ANSI escape codes & GitHub Actions timestamps
    .replace(/\u001b\[[0-9;]*[A-Za-z]/g, '')
    .replace(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d+Z\s*/gm, '')
    .replace(/\r/g, '');

  const redacted = noAnsi
    .replace(/(?:ghp|gho|ghu|ghs|github_pat)_[A-Za-z0-9_]{10,}/g, '[redacted-github-token]')
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[redacted-api-key]')
    .replace(/(?:sk|pk)-[A-Za-z0-9_-]{16,}/g, '[redacted-secret]')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [redacted]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[redacted-email]')
    .replace(/\/home\/runner\/work\/[^/\s]+\/[^/\s]+/g, '$GITHUB_WORKSPACE');

  const lines = redacted
    .split('\n')
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0);

  if (lines.length === 0) return '';

  const errorIdx = lines.findIndex((l) =>
    /(?:Traceback \(most recent call last\)|##\[error\]|Error:|ModuleNotFoundError|ImportError|SyntaxError|AssertionError|FAILED\b|exit code \d+)/i.test(
      l,
    ),
  );

  const selected =
    errorIdx !== -1
      ? lines.slice(Math.max(0, errorIdx - 3), Math.min(lines.length, errorIdx + 35))
      : lines.slice(-32);

  let excerpt = selected.join('\n').trim();
  if (excerpt.length > 2200) {
    excerpt = `...[trimmed]\n${excerpt.slice(-2185)}`;
  }
  return excerpt;
}

/**
 * Amendment 2: GitHub Actions CPU Runner
 * Pushes sanitized lab bundle (with run_experiment.py), installs locked workflow_dispatch YAML
 * (timeout-minutes: 10, pinned action versions, zero secrets), dispatches workflow, and returns run metadata.
 */
export async function pushAndDispatchLabActions(params: {
  accessToken: string;
  owner: string;
  repo: string;
  branch: string;
  folderPath: string;
  slug: string;
  commitMessage?: string;
  files: ReproBundleFile[];
}): Promise<{
  owner: string;
  repo: string;
  branch: string;
  workflowFile: string;
  runId?: number;
  runUrl?: string;
  status: 'queued' | 'in_progress';
  triggeredAt: string;
  repoFolderUrl: string;
  colabGithubUrl: string;
  lastCommitSha?: string;
  safetyScanPassedAt: string;
}> {
  const { accessToken, owner, repo, branch, folderPath, slug, commitMessage, files } = params;
  if (!/^[a-z0-9-]+$/.test(slug)) {
    throw new Error('Invalid lab slug for GitHub Actions runner.');
  }
  const hasRunner = files.some((f) => f.path.replace(/^\/+/, '') === 'run_experiment.py' && f.content.trim().length > 0);
  if (!hasRunner) {
    throw new Error('Reproducibility bundle is missing run_experiment.py required by GitHub Actions runner.');
  }

  // Push sanitized bundle first (also verifies public repo, strips outputs, and runs safety scan)
  const cleanCommit =
    typeof commitMessage === 'string' && commitMessage.trim()
      ? commitMessage.trim().slice(0, 140)
      : `chore(lab): sync CPU experiment ${slug}`;
  const pushResult = await pushReproBundleToGitHub({
    accessToken,
    owner,
    repo,
    branch,
    folderPath,
    commitMessage: cleanCommit,
    files,
  });

  // Ensure pinned workflow_dispatch YAML exists in dedicated public lab repo
  const workflowYaml = buildLabActionsWorkflowYaml();
  await upsertGitHubFile({
    accessToken,
    owner,
    repo,
    branch,
    repoFilePath: LAB_ACTIONS_WORKFLOW_PATH,
    content: workflowYaml,
    commitMessage: 'ci: ensure pinned workflow_dispatch CPU lab runner (timeout 10m)',
  });

  const headers = {
    Authorization: `Bearer ${accessToken}`,
    Accept: 'application/vnd.github+json',
    'Content-Type': 'application/json',
    'User-Agent': 'PushkarajLab-GitHubOAuth/1.0',
    'X-GitHub-Api-Version': '2022-11-28',
  };

  const dispatchUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/workflows/run-lab.yml/dispatches`;
  const dispatchBody = JSON.stringify({
    ref: branch,
    inputs: { lab_slug: slug },
  });

  let dispatchRes = await fetch(dispatchUrl, {
    method: 'POST',
    headers,
    body: dispatchBody,
    signal: AbortSignal.timeout(10000),
  });
  // GitHub occasionally needs ~1.5s to index a newly committed workflow file in a fresh repo
  if (dispatchRes.status === 404 || dispatchRes.status === 422) {
    await new Promise((r) => setTimeout(r, 1500));
    dispatchRes = await fetch(dispatchUrl, {
      method: 'POST',
      headers,
      body: dispatchBody,
      signal: AbortSignal.timeout(10000),
    });
  }
  captureGitHubRateHeaders(dispatchRes);

  if (!dispatchRes.ok) {
    const errText = await dispatchRes.text().catch(() => '');
    throw new Error(
      `Failed to trigger GitHub Actions workflow_dispatch (HTTP ${dispatchRes.status}): ${errText.slice(0, 200)}`,
    );
  }

  // Wait briefly then query latest workflow_dispatch run ID
  const triggeredAt = new Date().toISOString();
  await new Promise((r) => setTimeout(r, 1200));

  let runId: number | undefined;
  let runUrl: string | undefined;
  try {
    const runsRes = await fetch(
      `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/workflows/run-lab.yml/runs?event=workflow_dispatch&branch=${encodeURIComponent(branch)}&per_page=3`,
      { headers, signal: AbortSignal.timeout(8000) },
    );
    captureGitHubRateHeaders(runsRes);
    if (runsRes.ok) {
      const runsJson = (await runsRes.json()) as {
        workflow_runs?: Array<{ id?: number; html_url?: string }>;
      };
      const latest = runsJson.workflow_runs?.[0];
      if (latest?.id) {
        runId = latest.id;
        runUrl = latest.html_url;
      }
    }
  } catch {
    // Non-fatal; client can still poll latest run
  }

  return {
    owner,
    repo,
    branch,
    workflowFile: LAB_ACTIONS_WORKFLOW_PATH,
    runId,
    runUrl: runUrl || `https://github.com/${owner}/${repo}/actions/workflows/run-lab.yml`,
    status: 'queued',
    triggeredAt,
    repoFolderUrl: pushResult.repoFolderUrl,
    colabGithubUrl: pushResult.colabGithubUrl,
    lastCommitSha: pushResult.lastCommitSha,
    safetyScanPassedAt: pushResult.safetyScanPassedAt,
  };
}

export async function pollLabActionsRun(params: {
  accessToken: string;
  owner: string;
  repo: string;
  branch: string;
  runId?: number;
}): Promise<{
  runId?: number;
  runUrl?: string;
  status: 'queued' | 'in_progress' | 'completed' | 'failed';
  conclusion?: string;
  completedAt?: string;
  failedStepName?: string;
  errorLogExcerpt?: string;
  lastError?: string;
}> {
  const { accessToken, owner, repo, branch, runId } = params;
  const headers = {
    Authorization: `Bearer ${accessToken}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'PushkarajLab-GitHubOAuth/1.0',
    'X-GitHub-Api-Version': '2022-11-28',
  };

  const url = runId
    ? `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/runs/${runId}`
    : `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/workflows/run-lab.yml/runs?event=workflow_dispatch&branch=${encodeURIComponent(branch)}&per_page=1`;

  const res = await fetch(url, { headers, signal: AbortSignal.timeout(8000) });
  captureGitHubRateHeaders(res);
  if (!res.ok) {
    throw new Error(`Failed to poll GitHub Actions status (HTTP ${res.status}).`);
  }

  const raw = (await res.json()) as {
    id?: number;
    html_url?: string;
    status?: string;
    conclusion?: string | null;
    updated_at?: string;
    workflow_runs?: Array<{
      id?: number;
      html_url?: string;
      status?: string;
      conclusion?: string | null;
      updated_at?: string;
    }>;
  };

  const run = runId ? raw : raw.workflow_runs?.[0];
  if (!run) {
    return { status: 'queued' };
  }

  const ghStatus = (run.status || 'queued').toLowerCase();
  const conclusion = run.conclusion || undefined;
  let mappedStatus: 'queued' | 'in_progress' | 'completed' | 'failed' = 'queued';
  if (ghStatus === 'in_progress') mappedStatus = 'in_progress';
  else if (ghStatus === 'completed') {
    mappedStatus = conclusion === 'success' ? 'completed' : 'failed';
  }

  let failedStepName: string | undefined;
  let errorLogExcerpt: string | undefined;
  let lastError: string | undefined;
  let steps: Array<{ name: string; status: string; conclusion?: string | null }> | undefined;

  if (run.id) {
    try {
      const jobsRes = await fetch(
        `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/runs/${run.id}/jobs`,
        { headers, signal: AbortSignal.timeout(8000) },
      );
      captureGitHubRateHeaders(jobsRes);
      if (jobsRes.ok) {
        const jobsJson = (await jobsRes.json()) as {
          jobs?: Array<{
            id?: number;
            name?: string;
            status?: string;
            conclusion?: string | null;
            steps?: Array<{ name?: string; status?: string; conclusion?: string | null }>;
          }>;
        };

        const primaryJob = jobsJson.jobs?.[0];
        if (primaryJob?.steps && Array.isArray(primaryJob.steps)) {
          steps = primaryJob.steps.map((s) => ({
            name: String(s.name || '').slice(0, 80),
            status: String(s.status || '').slice(0, 30),
            conclusion: s.conclusion ? String(s.conclusion).slice(0, 30) : null,
          }));
        }

        if (mappedStatus === 'failed') {
          const failedJob =
            jobsJson.jobs?.find((j) => j.conclusion && j.conclusion !== 'success' && j.conclusion !== 'skipped') ||
            primaryJob;

          if (failedJob) {
            const badStep = failedJob.steps?.find(
              (s) => s.conclusion === 'failure' || s.conclusion === 'cancelled' || s.conclusion === 'timed_out',
            );
            failedStepName = (badStep?.name || failedJob.name || 'workflow job').slice(0, 140);

            if (failedJob.id) {
              // IMPORTANT: Do NOT auto-follow redirects with Authorization header to Azure Blob pre-signed log URL
              const logApiUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/jobs/${failedJob.id}/logs`;
              const logInitRes = await fetch(logApiUrl, {
                headers,
                redirect: 'manual',
                signal: AbortSignal.timeout(8000),
              });
              let rawLogText = '';
              if (
                (logInitRes.status === 301 ||
                  logInitRes.status === 302 ||
                  logInitRes.status === 307 ||
                  logInitRes.status === 308) &&
                logInitRes.headers.get('location')
              ) {
                const signedUrl = logInitRes.headers.get('location')!;
                if (/^https:\/\//i.test(signedUrl)) {
                  const signedRes = await fetch(signedUrl, { signal: AbortSignal.timeout(8000) });
                  if (signedRes.ok) {
                    rawLogText = (await signedRes.text()).slice(-120000);
                  }
                }
              } else if (logInitRes.ok) {
                rawLogText = (await logInitRes.text()).slice(-120000);
              }

              if (rawLogText) {
                const cleaned = extractSanitizedFailureFromActionsLogs(rawLogText);
                if (cleaned) errorLogExcerpt = cleaned;
              }
            }
          }
        }
      }
    } catch {
      // Non-fatal; fallback summary below still informs user
    }

    if (mappedStatus === 'failed') {
      lastError = failedStepName
        ? `Workflow failed at step "${failedStepName}" (${conclusion || 'failure'}).`
        : `Workflow concluded with "${conclusion || 'failure'}".`;
    }
  }

  return {
    runId: run.id,
    runUrl: run.html_url,
    status: mappedStatus,
    conclusion,
    completedAt: ghStatus === 'completed' ? run.updated_at || new Date().toISOString() : undefined,
    ...(failedStepName ? { failedStepName } : {}),
    ...(errorLogExcerpt ? { errorLogExcerpt } : {}),
    ...(lastError ? { lastError } : {}),
    ...(steps && steps.length > 0 ? { steps } : {}),
  };
}

export async function pullLabActionsMetrics(params: {
  accessToken: string;
  owner: string;
  repo: string;
  branch: string;
  folderPath: string;
}): Promise<{
  metrics: LabPinnedMetric[];
  envPatch: Partial<LabReproMetadata>;
  pulledAt: string;
}> {
  const { accessToken, owner, repo, branch, folderPath } = params;
  const cleanFolder = folderPath.replace(/^\/+|\/+$/g, '');
  if (!/^labs\/[a-z0-9-]+$/.test(cleanFolder)) {
    throw new Error('Folder path must follow labs/<slug> format.');
  }
  const headers = {
    Authorization: `Bearer ${accessToken}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'PushkarajLab-GitHubOAuth/1.0',
    'X-GitHub-Api-Version': '2022-11-28',
  };

  const fetchJsonFile = async (relPath: string): Promise<Record<string, unknown> | null> => {
    const apiUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${`${cleanFolder}/${relPath}`
      .split('/')
      .map(encodeURIComponent)
      .join('/')}?ref=${encodeURIComponent(branch)}`;
    const res = await fetch(apiUrl, { headers, signal: AbortSignal.timeout(8000) });
    captureGitHubRateHeaders(res);
    if (!res.ok) return null;
    const fileObj = (await res.json()) as { content?: string; encoding?: string };
    if (!fileObj.content) return null;
    const decoded = Buffer.from(fileObj.content.replace(/\s+/g, ''), 'base64').toString('utf-8');
    try {
      return JSON.parse(decoded) as Record<string, unknown>;
    } catch {
      return null;
    }
  };

  const [metricsDoc, envDoc] = await Promise.all([
    fetchJsonFile('metrics.json'),
    fetchJsonFile('environment.json'),
  ]);

  const now = new Date().toISOString();
  const rawMetrics = Array.isArray(metricsDoc?.metrics)
    ? (metricsDoc!.metrics as Array<Record<string, unknown>>)
    : [];

  const metrics: LabPinnedMetric[] = rawMetrics.slice(0, 24).map((m, i) => ({
    id: `act_${Date.now().toString(36)}_${i}`,
    key: String(m.key || `metric_${i + 1}`).slice(0, 64),
    value: typeof m.value === 'number' ? m.value : String(m.value ?? '').slice(0, 120),
    ...(m.unit ? { unit: String(m.unit).slice(0, 32) } : {}),
    ...(m.baseline !== null && m.baseline !== undefined && m.baseline !== ''
      ? { baseline: typeof m.baseline === 'number' ? m.baseline : String(m.baseline).slice(0, 120) }
      : {}),
    ...(m.delta ? { delta: String(m.delta).slice(0, 64) } : {}),
    source: 'actions',
    capturedAt: typeof m.capturedAt === 'string' ? m.capturedAt : now,
  }));

  const envPatch: Partial<LabReproMetadata> = {};
  if (envDoc) {
    if (typeof envDoc.hardware === 'string') envPatch.hardware = envDoc.hardware.slice(0, 200);
    if (typeof envDoc.runtime === 'string') envPatch.runtime = envDoc.runtime.slice(0, 200);
    if (typeof envDoc.pythonVersion === 'string') envPatch.pythonVersion = envDoc.pythonVersion.slice(0, 32);
  }

  return {
    metrics,
    envPatch,
    pulledAt: now,
  };
}
