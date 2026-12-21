import { formatSkipLog, isRepoSkipped, loadSkipRepos, type SkipRepoList } from './skip-repos.js';
import { DEFAULT_GITHUB_USERNAME } from './env.js';
import { redactText } from './redact.js';
import type { PostedState } from './state.js';
import { countReadmeMedia, skipKindsFromReasons, type SkippedRepo } from './skip-report.js';

export const GITHUB_API_BASE = 'https://api.github.com';
export const MIN_README_LENGTH = 300;
export const ANNOUNCE_TOPIC = 'announce';

export const RECOGNIZED_DEPLOYMENT_HOSTS = [
  'vercel.app',
  'netlify.app',
  'github.io',
  'pages.dev',
  'onrender.com',
  'railway.app',
  'fly.dev',
  'web.app',
  'firebaseapp.com',
  'herokuapp.com',
  'surge.sh',
  'replit.app',
  'repl.co',
  'streamlit.app',
  'hf.space',
  'glitch.me',
  'deno.dev',
  'workers.dev',
  'azurestaticapps.net',
  'amplifyapp.com',
  'pythonanywhere.com',
  'koyeb.app',
  'zeabur.app',
  'itch.io',
] as const;

const DISALLOWED_HOMEPAGE_HOSTS = new Set([
  'github.com',
  'www.github.com',
  'localhost',
  '127.0.0.1',
  '0.0.0.0',
]);

const PLACEHOLDER_SUBDOMAINS = new Set([
  'your-app',
  'your-site',
  'your-project',
  'your-domain',
  'your-username',
  'username',
]);

const ASSET_EXTENSION_RE = /\.(?:png|jpe?g|gif|svg|webp|ico|avif|mp4|webm|mov|pdf)$/i;
const URL_IN_TEXT_RE = /https?:\/\/[^\s<>"{}|\\^`[\]()]+/gi;

export interface GitHubRepo {
  id: number;
  name: string;
  full_name: string;
  html_url: string;
  description: string | null;
  homepage: string | null;
  private: boolean;
  fork: boolean;
  archived: boolean;
  topics?: string[];
  language: string | null;
  default_branch?: string;
  stargazers_count?: number;
  forks_count?: number;
  created_at: string;
  pushed_at: string | null;
  /** GitHub's detected licence ({ key, spdx_id }); null/absent when none was detected. */
  license?: { key?: string | null; spdx_id?: string | null } | null;
}

export type EligibilityReason = 'standard' | 'announce-topic';

export interface EligibilityEvaluation {
  eligible: boolean;
  reason: EligibilityReason | null;
  liveUrl: string | null;
  readmeLength: number;
  rejectionReasons: string[];
}

export interface RepoCandidate {
  id: number;
  name: string;
  fullName: string;
  htmlUrl: string;
  description: string | null;
  liveUrl: string | null;
  topics: string[];
  language: string | null;
  createdAt: string;
  pushedAt: string | null;
  readmeLength: number;
  eligibilityReason: EligibilityReason;
}

export type FetchLike = typeof fetch;

export interface GitHubRequestOptions {
  token?: string;
  fetchFn?: FetchLike;
}

export interface FetchReposOptions extends GitHubRequestOptions {
  username?: string;
  perPage?: number;
}

export interface DetectCandidatesOptions extends FetchReposOptions {
  postedState: PostedState;
  /** Permanent skip list (default: brand/skip-repos.json + SKIP_REPOS) */
  skipRepos?: SkipRepoList;
  logger?: (message: string) => void;
  /** Informational only: called for each public repo that was left out and why (never changes selection). */
  onSkip?: (skipped: SkippedRepo) => void;
}

function cleanUrlForDisplay(url: URL): string {
  if (url.pathname === '/' && !url.search && !url.hash) {
    return url.origin;
  }
  return url.toString();
}

export function normalizeHomepageUrl(homepage: string | null | undefined): string | null {
  const trimmed = homepage?.trim();
  if (!trimmed) {
    return null;
  }

  let candidate = trimmed;
  if (!/^https?:\/\//i.test(candidate)) {
    // Reject non-http(s) explicit schemes such as mailto:, javascript:, etc.
    if (/^[a-z][a-z0-9+.-]*:/i.test(candidate)) {
      return null;
    }
    candidate = `https://${candidate}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  if (!host.includes('.') || DISALLOWED_HOMEPAGE_HOSTS.has(host)) {
    return null;
  }

  return cleanUrlForDisplay(parsed);
}

export function isRecognizedDeploymentHost(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase().replace(/\.$/, '');
  if (!normalized) {
    return false;
  }

  for (const deploymentHost of RECOGNIZED_DEPLOYMENT_HOSTS) {
    if (normalized.endsWith(`.${deploymentHost}`)) {
      const subdomain = normalized.slice(0, -(deploymentHost.length + 1));
      if (!subdomain || PLACEHOLDER_SUBDOMAINS.has(subdomain)) {
        return false;
      }
      return true;
    }
  }

  return false;
}

export function extractDeploymentUrlFromReadme(readme: string): string | null {
  if (!readme) {
    return null;
  }

  const matches = readme.match(URL_IN_TEXT_RE);
  if (!matches) {
    return null;
  }

  for (const rawMatch of matches) {
    const cleaned = rawMatch.replace(/[.,;:!?]+$/, '');
    if (!cleaned) {
      continue;
    }

    let parsed: URL;
    try {
      parsed = new URL(cleaned);
    } catch {
      continue;
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      continue;
    }

    if (ASSET_EXTENSION_RE.test(parsed.pathname)) {
      continue;
    }

    if (isRecognizedDeploymentHost(parsed.hostname)) {
      return cleanUrlForDisplay(parsed);
    }
  }

  return null;
}

export function resolveLiveUrl(homepage: string | null | undefined, readme = ''): string | null {
  return normalizeHomepageUrl(homepage) ?? extractDeploymentUrlFromReadme(readme);
}

export function hasAnnounceTopic(topics: readonly string[] | undefined): boolean {
  if (!topics || topics.length === 0) {
    return false;
  }
  return topics.some((topic) => topic.trim().toLowerCase() === ANNOUNCE_TOPIC);
}

export function evaluateRepoEligibility(repo: GitHubRepo, readme = ''): EligibilityEvaluation {
  const readmeLength = readme.trim().length;
  const liveUrl = resolveLiveUrl(repo.homepage, readme);

  if (repo.private || repo.fork) {
    const rejectionReasons: string[] = [];
    if (repo.private) rejectionReasons.push('repository is private');
    if (repo.fork) rejectionReasons.push('repository is a fork');
    return {
      eligible: false,
      reason: null,
      liveUrl,
      readmeLength,
      rejectionReasons,
    };
  }

  if (hasAnnounceTopic(repo.topics)) {
    return {
      eligible: true,
      reason: 'announce-topic',
      liveUrl,
      readmeLength,
      rejectionReasons: [],
    };
  }

  const rejectionReasons: string[] = [];
  if (repo.archived) {
    rejectionReasons.push('repository is archived');
  }
  if (!liveUrl) {
    rejectionReasons.push('no live website URL in homepage or README');
  }

  const hasDescription = Boolean(repo.description && repo.description.trim().length > 0);
  const hasLongReadme = readmeLength > MIN_README_LENGTH;
  if (!hasDescription && !hasLongReadme) {
    rejectionReasons.push(`missing description and README is not over ${MIN_README_LENGTH} chars`);
  }

  return {
    eligible: rejectionReasons.length === 0,
    reason: rejectionReasons.length === 0 ? 'standard' : null,
    liveUrl,
    readmeLength,
    rejectionReasons,
  };
}

export function toRepoCandidate(repo: GitHubRepo, evaluation: EligibilityEvaluation): RepoCandidate {
  if (!evaluation.eligible || !evaluation.reason) {
    throw new Error(`Cannot convert ineligible repository "${repo.full_name}" into a candidate.`);
  }

  return {
    id: repo.id,
    name: repo.name,
    fullName: repo.full_name,
    htmlUrl: repo.html_url,
    description: repo.description?.trim() ? repo.description.trim() : null,
    liveUrl: evaluation.liveUrl,
    topics: [...(repo.topics ?? [])],
    language: repo.language,
    createdAt: repo.created_at,
    pushedAt: repo.pushed_at,
    readmeLength: evaluation.readmeLength,
    eligibilityReason: evaluation.reason,
  };
}

export function parseNextLink(linkHeader: string | null): string | null {
  if (!linkHeader) {
    return null;
  }

  for (const part of linkHeader.split(',')) {
    const match = part.trim().match(/^<([^>]+)>;\s*rel="next"$/i);
    if (match?.[1]) {
      return match[1];
    }
  }

  return null;
}

function buildGitHubHeaders(accept: string, token?: string): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: accept,
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'social-autopilot',
  };

  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  return headers;
}

async function formatGitHubHttpError(
  context: string,
  response: Response,
  token?: string,
): Promise<Error> {
  let details = '';
  try {
    const body = (await response.json()) as { message?: unknown };
    if (typeof body.message === 'string' && body.message.trim()) {
      details = `: ${redactText(body.message.trim(), process.env, [token])}`;
    }
  } catch {
    // Ignore non-JSON error bodies
  }

  const remaining = response.headers.get('x-ratelimit-remaining');
  const reset = response.headers.get('x-ratelimit-reset');
  let rateLimitHint = '';
  if ((response.status === 403 || response.status === 429) && remaining === '0') {
    const resetIso = reset ? new Date(Number(reset) * 1000).toISOString() : 'unknown';
    rateLimitHint = ` (GitHub API rate limit exhausted; resets at ${resetIso}. Set GITHUB_TOKEN to increase limits.)`;
  }

  return new Error(`${context} failed with HTTP ${response.status}${details}${rateLimitHint}`);
}

export async function fetchUserRepos(options: FetchReposOptions = {}): Promise<GitHubRepo[]> {
  const username = options.username?.trim() || DEFAULT_GITHUB_USERNAME;
  const perPage = options.perPage ?? 100;
  const fetchFn = options.fetchFn ?? fetch;

  const repos: GitHubRepo[] = [];
  let page = 1;
  let nextUrl: string | null =
    `${GITHUB_API_BASE}/users/${encodeURIComponent(username)}/repos?per_page=${perPage}&sort=created&direction=desc&page=${page}`;

  while (nextUrl) {
    const response = await fetchFn(nextUrl, {
      headers: buildGitHubHeaders('application/vnd.github+json', options.token),
    });

    if (!response.ok) {
      throw await formatGitHubHttpError(
        `Fetching repos for "${username}" (page ${page})`,
        response,
        options.token,
      );
    }

    const batch = (await response.json()) as unknown;
    if (!Array.isArray(batch)) {
      throw new Error(`Unexpected GitHub API response when fetching repos for "${username}": expected an array.`);
    }

    const typedBatch = batch as GitHubRepo[];
    repos.push(...typedBatch);

    const linkHeader = response.headers.get('link');
    if (linkHeader !== null) {
      nextUrl = parseNextLink(linkHeader);
    } else if (typedBatch.length === perPage) {
      page += 1;
      nextUrl = `${GITHUB_API_BASE}/users/${encodeURIComponent(username)}/repos?per_page=${perPage}&sort=created&direction=desc&page=${page}`;
    } else {
      nextUrl = null;
    }

    if (nextUrl && linkHeader !== null) {
      page += 1;
    }
  }

  return repos;
}

export async function fetchRepoByName(
  owner: string,
  repoName: string,
  options: GitHubRequestOptions = {},
): Promise<GitHubRepo> {
  const fetchFn = options.fetchFn ?? fetch;
  const url = `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}`;

  const response = await fetchFn(url, {
    headers: buildGitHubHeaders('application/vnd.github+json', options.token),
  });

  if (!response.ok) {
    throw await formatGitHubHttpError(`Fetching repo "${owner}/${repoName}"`, response, options.token);
  }

  return (await response.json()) as GitHubRepo;
}

export async function fetchRepoReadme(
  owner: string,
  repoName: string,
  options: GitHubRequestOptions = {},
): Promise<string> {
  const fetchFn = options.fetchFn ?? fetch;
  const url = `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}/readme`;

  const response = await fetchFn(url, {
    headers: buildGitHubHeaders('application/vnd.github.raw+json', options.token),
  });

  if (response.status === 404) {
    return '';
  }

  if (!response.ok) {
    throw await formatGitHubHttpError(`Fetching README for "${owner}/${repoName}"`, response, options.token);
  }

  return await response.text();
}

const IGNORED_LOGO_PATH_RE = /(?:^|\/)(?:node_modules|dist|build|coverage|\.git|\.next|vendor)\//i;
const LOGO_EXTENSIONS = '(?:png|svg|webp|jpe?g)';
const LOGO_PRIORITY_PATTERNS: ReadonlyArray<{ pattern: RegExp; baseScore: number }> = [
  { pattern: new RegExp(`^logo\\.${LOGO_EXTENSIONS}$`, 'i'), baseScore: 100 },
  { pattern: new RegExp(`^(?:app[-_]?logo|brand[-_]?logo|project[-_]?logo|site[-_]?logo)\\.${LOGO_EXTENSIONS}$`, 'i'), baseScore: 90 },
  { pattern: new RegExp(`^(?:logo[-_](?:dark|light|mark|icon)|mark)\\.${LOGO_EXTENSIONS}$`, 'i'), baseScore: 80 },
  { pattern: new RegExp(`^(?:app[-_]?icon|apple-touch-icon|icon)\\.${LOGO_EXTENSIONS}$`, 'i'), baseScore: 70 },
  { pattern: /^favicon\.(?:png|svg|webp)$/i, baseScore: 60 },
];

export function findRepoLogoPath(paths: readonly string[]): string | null {
  let bestPath: string | null = null;
  let bestScore = -1;

  for (const rawPath of paths) {
    const normalized = rawPath.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!normalized || IGNORED_LOGO_PATH_RE.test(normalized)) {
      continue;
    }

    const segments = normalized.split('/');
    const fileName = segments[segments.length - 1] ?? '';
    const depth = segments.length - 1;

    for (const { pattern, baseScore } of LOGO_PRIORITY_PATTERNS) {
      if (!pattern.test(fileName)) {
        continue;
      }

      let score = baseScore - depth * 4;
      const lower = normalized.toLowerCase();
      if (lower.startsWith('public/') || lower.startsWith('assets/') || lower.startsWith('src/assets/')) {
        score += 6;
      }
      // Prefer crisp raster/SVG over JPEG for logos
      if (lower.endsWith('.png') || lower.endsWith('.svg')) {
        score += 3;
      }

      if (score > bestScore) {
        bestScore = score;
        bestPath = normalized;
      }
      break;
    }
  }

  return bestPath;
}

export async function fetchRepoTreePaths(
  owner: string,
  repoName: string,
  defaultBranch = 'main',
  options: GitHubRequestOptions = {},
): Promise<string[]> {
  const fetchFn = options.fetchFn ?? fetch;
  const treeUrl =
    `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}` +
    `/git/trees/${encodeURIComponent(defaultBranch)}?recursive=1`;

  let treeResponse: Response;
  try {
    treeResponse = await fetchFn(treeUrl, {
      headers: buildGitHubHeaders('application/vnd.github+json', options.token),
    });
  } catch {
    return [];
  }

  if (!treeResponse.ok) {
    return [];
  }

  const treeData = (await treeResponse.json()) as {
    tree?: Array<{ path?: string; type?: string }>;
  };

  return (treeData.tree ?? [])
    .filter((entry) => entry.type === 'blob' && typeof entry.path === 'string')
    .map((entry) => entry.path as string);
}

export async function fetchRepoFileText(
  owner: string,
  repoName: string,
  filePath: string,
  options: GitHubRequestOptions = {},
): Promise<string | null> {
  const fetchFn = options.fetchFn ?? fetch;
  const encodedPath = filePath.split('/').map(encodeURIComponent).join('/');
  const url = `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}/contents/${encodedPath}`;

  try {
    const response = await fetchFn(url, {
      headers: buildGitHubHeaders('application/vnd.github.raw+json', options.token),
    });
    if (!response.ok) {
      return null;
    }
    return await response.text();
  } catch {
    return null;
  }
}

export async function fetchRepoLanguages(
  owner: string,
  repoName: string,
  options: GitHubRequestOptions = {},
): Promise<Record<string, number>> {
  const fetchFn = options.fetchFn ?? fetch;
  const url = `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}/languages`;

  try {
    const response = await fetchFn(url, {
      headers: buildGitHubHeaders('application/vnd.github+json', options.token),
    });
    if (!response.ok) {
      return {};
    }
    const raw = (await response.json()) as Record<string, unknown>;
    const languages: Record<string, number> = {};
    for (const [lang, bytes] of Object.entries(raw)) {
      if (typeof bytes === 'number' && Number.isFinite(bytes) && bytes > 0) {
        languages[lang] = bytes;
      }
    }
    return languages;
  } catch {
    return {};
  }
}

export async function fetchRepoRecentCommitTitles(
  owner: string,
  repoName: string,
  limit = 15,
  options: GitHubRequestOptions = {},
): Promise<string[]> {
  const fetchFn = options.fetchFn ?? fetch;
  const url = `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}/commits?per_page=${limit}`;

  try {
    const response = await fetchFn(url, {
      headers: buildGitHubHeaders('application/vnd.github+json', options.token),
    });
    if (!response.ok) {
      return [];
    }
    const raw = (await response.json()) as unknown;
    if (!Array.isArray(raw)) {
      return [];
    }
    const titles: string[] = [];
    for (const entry of raw) {
      const msg = (entry as { commit?: { message?: unknown } })?.commit?.message;
      if (typeof msg === 'string') {
        const firstLine = msg.split(/\r?\n/)[0]?.trim();
        if (firstLine) {
          titles.push(firstLine.slice(0, 140));
        }
      }
    }
    return titles;
  } catch {
    return [];
  }
}

export async function fetchRepoLogo(
  owner: string,
  repoName: string,
  defaultBranch = 'main',
  options: GitHubRequestOptions = {},
): Promise<{ path: string; bytes: Buffer } | null> {
  const fetchFn = options.fetchFn ?? fetch;
  const blobPaths = await fetchRepoTreePaths(owner, repoName, defaultBranch, options);
  const logoPath = findRepoLogoPath(blobPaths);
  if (!logoPath) {
    return null;
  }

  const encodedPath = logoPath.split('/').map(encodeURIComponent).join('/');
  const rawUrl = `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}/${encodeURIComponent(defaultBranch)}/${encodedPath}`;

  try {
    const assetResponse = await fetchFn(rawUrl, {
      headers: { 'User-Agent': 'social-autopilot' },
    });
    if (!assetResponse.ok) {
      return null;
    }
    const bytes = Buffer.from(await assetResponse.arrayBuffer());
    if (bytes.byteLength === 0) {
      return null;
    }
    return { path: logoPath, bytes };
  } catch {
    return null;
  }
}

export async function detectCandidates(options: DetectCandidatesOptions): Promise<RepoCandidate[]> {
  const username = options.username?.trim() || DEFAULT_GITHUB_USERNAME;
  const allRepos = await fetchUserRepos(options);
  const candidates: RepoCandidate[] = [];
  const skipRepos = options.skipRepos ?? loadSkipRepos();
  const log = options.logger ?? ((m: string) => console.error(m));

  for (const repo of allRepos) {
    if (isRepoSkipped(skipRepos, repo.full_name)) {
      log(formatSkipLog('detect', repo.full_name, skipRepos));
      continue;
    }
    if (options.postedState[String(repo.id)]) {
      continue;
    }

    // Never fetch READMEs for private, forked, or archived repos without the announce override.
    if (repo.private) {
      continue;
    }
    if (repo.fork) {
      options.onSkip?.({ fullName: repo.full_name, reasons: ['repository is a fork'], kinds: ['fork'] });
      continue;
    }
    if (repo.archived && !hasAnnounceTopic(repo.topics)) {
      options.onSkip?.({ fullName: repo.full_name, reasons: ['repository is archived'], kinds: ['archived'] });
      continue;
    }

    const owner = repo.full_name.split('/')[0] || username;
    const readme = await fetchRepoReadme(owner, repo.name, {
      token: options.token,
      fetchFn: options.fetchFn,
    });

    const evaluation = evaluateRepoEligibility(repo, readme);
    if (evaluation.eligible) {
      candidates.push(toRepoCandidate(repo, evaluation));
    } else {
      const reasons = evaluation.rejectionReasons ?? [];
      options.onSkip?.({ fullName: repo.full_name, reasons, kinds: skipKindsFromReasons(reasons), readmeMedia: countReadmeMedia(readme) });
    }
  }

  return candidates;
}
