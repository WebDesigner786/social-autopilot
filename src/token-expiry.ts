import type { FetchLike } from './github.js';

export const DEFAULT_EXPIRY_WARN_DAYS = 7;
export const LINKEDIN_EXPIRY_ISSUE_PREFIX = '[social-autopilot] LinkedIn token';

export interface TokenExpiryEvaluation {
  status: 'missing' | 'invalid' | 'expired' | 'expiring-soon' | 'ok';
  expiresAt: string | null;
  daysRemaining: number | null;
  shouldAlert: boolean;
  issueTitle: string;
  issueBody: string;
}

export function evaluateTokenExpiry(
  expiresIso: string | undefined,
  now: Date = new Date(),
  warnDays = DEFAULT_EXPIRY_WARN_DAYS,
): TokenExpiryEvaluation {
  const raw = expiresIso?.trim();
  if (!raw) {
    return {
      status: 'missing',
      expiresAt: null,
      daysRemaining: null,
      shouldAlert: false,
      issueTitle: '',
      issueBody: '',
    };
  }

  const parsedMs = Date.parse(raw);
  if (Number.isNaN(parsedMs)) {
    return {
      status: 'invalid',
      expiresAt: null,
      daysRemaining: null,
      shouldAlert: true,
      issueTitle: `${LINKEDIN_EXPIRY_ISSUE_PREFIX} expiry secret is invalid`,
      issueBody: [
        'The `LINKEDIN_TOKEN_EXPIRES` repository secret could not be parsed as a valid ISO date.',
        '',
        '### How to fix',
        '1. Run `npm run auth:linkedin` locally to obtain a fresh token and ISO expiry timestamp.',
        '2. Update these GitHub Actions repository secrets:',
        '   - `LINKEDIN_ACCESS_TOKEN`',
        '   - `LINKEDIN_PERSON_URN`',
        '   - `LINKEDIN_TOKEN_EXPIRES`',
      ].join('\n'),
    };
  }

  const normalizedIso = new Date(parsedMs).toISOString();
  const dateOnly = normalizedIso.slice(0, 10);
  const diffMs = parsedMs - now.getTime();
  const daysRemaining = Math.ceil(diffMs / (24 * 60 * 60 * 1000));

  if (diffMs <= 0) {
    return {
      status: 'expired',
      expiresAt: normalizedIso,
      daysRemaining,
      shouldAlert: true,
      issueTitle: `${LINKEDIN_EXPIRY_ISSUE_PREFIX} expired (${dateOnly})`,
      issueBody: buildReminderIssueBody(normalizedIso, daysRemaining, true),
    };
  }

  if (daysRemaining <= warnDays) {
    return {
      status: 'expiring-soon',
      expiresAt: normalizedIso,
      daysRemaining,
      shouldAlert: true,
      issueTitle: `${LINKEDIN_EXPIRY_ISSUE_PREFIX} expires in ${daysRemaining} day${daysRemaining === 1 ? '' : 's'} (${dateOnly})`,
      issueBody: buildReminderIssueBody(normalizedIso, daysRemaining, false),
    };
  }

  return {
    status: 'ok',
    expiresAt: normalizedIso,
    daysRemaining,
    shouldAlert: false,
    issueTitle: '',
    issueBody: '',
  };
}

function buildReminderIssueBody(expiresIso: string, daysRemaining: number, expired: boolean): string {
  const headline = expired
    ? `Your LinkedIn OAuth access token **expired** on \`${expiresIso}\`.`
    : `Your LinkedIn OAuth access token will expire in **${daysRemaining} day${daysRemaining === 1 ? '' : 's'}** on \`${expiresIso}\`.`;

  return [
    headline,
    '',
    'LinkedIn member OAuth tokens last ~60 days. Refresh it before the next announcement run so LinkedIn publishing keeps working.',
    '',
    '### Refresh Steps',
    '1. Run the local OAuth helper:',
    '   ```bash',
    '   npm run auth:linkedin',
    '   ```',
    '2. Update these GitHub Actions repository secrets (**Settings → Secrets and variables → Actions**):',
    '   - `LINKEDIN_ACCESS_TOKEN`',
    '   - `LINKEDIN_PERSON_URN`',
    '   - `LINKEDIN_TOKEN_EXPIRES`',
    '3. Close this issue once the secrets are updated.',
    '',
    `<!-- linkedin-token-expires:${expiresIso} -->`,
  ].join('\n');
}

export interface EnsureExpiryIssueOptions {
  repository: string;
  githubToken: string;
  evaluation: TokenExpiryEvaluation;
  dryRun?: boolean;
  fetchFn?: FetchLike;
}

export interface EnsureExpiryIssueResult {
  action: 'none' | 'already-open' | 'dry-run' | 'created';
  issueUrl?: string;
  issueNumber?: number;
}

export async function ensureLinkedInExpiryIssue(
  options: EnsureExpiryIssueOptions,
): Promise<EnsureExpiryIssueResult> {
  if (!options.evaluation.shouldAlert) {
    return { action: 'none' };
  }

  const fetchFn = options.fetchFn ?? fetch;
  const repoSlug = options.repository.trim();
  const [owner, repo] = repoSlug.split('/');
  if (!owner || !repo) {
    throw new Error(`Invalid GITHUB_REPOSITORY "${repoSlug}". Expected "owner/repo".`);
  }

  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${options.githubToken}`,
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'social-autopilot',
  };

  // Avoid creating duplicate open reminder issues for the same expiry window.
  const listUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues?state=open&per_page=50`;
  const listResponse = await fetchFn(listUrl, { headers });
  if (!listResponse.ok) {
    throw new Error(`Failed to list open issues for "${repoSlug}" (HTTP ${listResponse.status}).`);
  }

  const openIssues = (await listResponse.json()) as Array<{
    number?: number;
    title?: string;
    body?: string | null;
    html_url?: string;
    pull_request?: unknown;
  }>;

  const marker = options.evaluation.expiresAt
    ? `<!-- linkedin-token-expires:${options.evaluation.expiresAt} -->`
    : null;

  const duplicate = openIssues.find((issue) => {
    if (issue.pull_request) return false;
    if (marker && issue.body?.includes(marker)) return true;
    return typeof issue.title === 'string' && issue.title.startsWith(LINKEDIN_EXPIRY_ISSUE_PREFIX);
  });

  if (duplicate) {
    return {
      action: 'already-open',
      issueNumber: duplicate.number,
      issueUrl: duplicate.html_url,
    };
  }

  if (options.dryRun) {
    return { action: 'dry-run' };
  }

  const createUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues`;
  const createResponse = await fetchFn(createUrl, {
    method: 'POST',
    headers: {
      ...headers,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      title: options.evaluation.issueTitle,
      body: options.evaluation.issueBody,
    }),
  });

  if (!createResponse.ok) {
    throw new Error(`Failed to open LinkedIn token expiry issue (HTTP ${createResponse.status}).`);
  }

  const created = (await createResponse.json()) as { number?: number; html_url?: string };
  return {
    action: 'created',
    issueNumber: created.number,
    issueUrl: created.html_url,
  };
}
