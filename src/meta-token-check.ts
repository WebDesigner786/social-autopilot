import type { FetchLike } from './github.js';
import {
  buildMetaGraphUrl,
  formatMetaGraphError,
} from './platforms/meta-shared.js';
import { redactErrorMessage, redactText } from './redact.js';

export const DEFAULT_META_WARN_DAYS = 14;
export const META_TOKEN_ISSUE_PREFIX = '[social-autopilot] Meta token';

/** Permissions Instagram publishing needs (Meta content-publishing docs, Facebook Login flow). */
export const REQUIRED_META_SCOPES = ['instagram_basic', 'instagram_content_publish'] as const;

export interface MetaDebugTokenData {
  app_id?: string;
  type?: string;
  is_valid?: boolean;
  expires_at?: number;
  data_access_expires_at?: number;
  scopes?: string[];
  error?: {
    code?: number;
    subcode?: number;
    message?: string;
  };
}

export interface MetaTokenEvaluation {
  status: 'invalid' | 'missing-scopes' | 'expired' | 'expiring-soon' | 'ok';
  isValid: boolean;
  expiresAt: string | null;
  dataAccessExpiresAt: string | null;
  daysRemaining: number | null;
  shouldAlert: boolean;
  reason: string;
  issueTitle: string;
  issueBody: string;
}

export async function debugMetaToken(params: {
  pageToken: string;
  appId: string;
  appSecret: string;
  version: string;
  fetchFn?: FetchLike;
}): Promise<MetaDebugTokenData> {
  const fetchFn = params.fetchFn ?? fetch;
  const appAccessToken = `${params.appId}|${params.appSecret}`;
  const url = buildMetaGraphUrl(params.version, 'debug_token', {
    input_token: params.pageToken,
  });

  let response: Response;
  try {
    response = await fetchFn(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${appAccessToken}`,
      },
    });
  } catch (error) {
    throw new Error(
      `Meta token debug (/debug_token) network error: ${redactErrorMessage(error, process.env, [
        params.pageToken,
        params.appSecret,
        appAccessToken,
      ])}`,
    );
  }

  if (!response.ok) {
    throw await formatMetaGraphError('token debug (/debug_token)', response, [
      params.pageToken,
      params.appSecret,
      appAccessToken,
    ]);
  }

  const body = (await response.json()) as { data?: MetaDebugTokenData };
  if (!body.data) {
    throw new Error('Meta /debug_token returned an unexpected response missing "data".');
  }

  return body.data;
}

function unixSecondsToIso(seconds: number | undefined): string | null {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) {
    return null;
  }
  return new Date(seconds * 1000).toISOString();
}

function buildMetaReminderBody(params: {
  headline: string;
  details: string[];
  markerKey: string;
}): string {
  return [
    params.headline,
    '',
    ...params.details,
    '',
    '### Refresh Steps',
    '1. Run the local Meta token helper:',
    '   ```bash',
    '   npm run auth:meta',
    '   ```',
    '2. Update these GitHub Actions repository secrets (**Settings → Secrets and variables → Actions**):',
    '   - `META_PAGE_ID`',
    '   - `META_PAGE_TOKEN`',
    '   - `META_IG_USER_ID`',
    '3. Close this issue once the secrets are updated.',
    '',
    `<!-- meta-token-alert:${params.markerKey} -->`,
  ].join('\n');
}

export function evaluateMetaDebugToken(
  data: MetaDebugTokenData,
  now: Date = new Date(),
  warnDays = DEFAULT_META_WARN_DAYS,
): MetaTokenEvaluation {
  const expiresAt = unixSecondsToIso(data.expires_at);
  const dataAccessExpiresAt = unixSecondsToIso(data.data_access_expires_at);

  if (!data.is_valid) {
    const errCode = data.error?.code !== undefined ? `code=${data.error.code}` : '';
    const errSub = data.error?.subcode !== undefined ? `subcode=${data.error.subcode}` : '';
    const errMeta = [errCode, errSub].filter(Boolean).join(', ');
    const errMsg = data.error?.message
      ? redactText(data.error.message)
      : 'token is invalid or revoked';
    const reason = errMeta ? `${errMsg} (${errMeta})` : errMsg;

    return {
      status: 'invalid',
      isValid: false,
      expiresAt,
      dataAccessExpiresAt,
      daysRemaining: null,
      shouldAlert: true,
      reason,
      issueTitle: `${META_TOKEN_ISSUE_PREFIX} is invalid`,
      issueBody: buildMetaReminderBody({
        headline: `Your Meta Page access token failed \`/debug_token\` validation (**invalid**).`,
        details: [`- **Meta diagnostic:** ${reason}`],
        markerKey: `invalid:${data.error?.code ?? 'unknown'}`,
      }),
    };
  }

  const granted = data.scopes ?? [];
  const missingScopes = REQUIRED_META_SCOPES.filter((scope) => !granted.includes(scope));
  if (missingScopes.length > 0) {
    const reason = `Token is missing required permission(s): ${missingScopes.join(', ')}`;
    return {
      status: 'missing-scopes',
      isValid: true,
      expiresAt,
      dataAccessExpiresAt,
      daysRemaining: null,
      shouldAlert: true,
      reason,
      issueTitle: `${META_TOKEN_ISSUE_PREFIX} is missing permissions`,
      issueBody: buildMetaReminderBody({
        headline: `Your Meta Page token is valid but lacks permissions Instagram publishing needs: **${missingScopes.join(', ')}**.`,
        details: [
          `- **Granted:** ${granted.length > 0 ? granted.join(', ') : '(none reported)'}`,
          '- When running `npm run auth:meta`, add every listed permission and approve the linked Instagram account.',
        ],
        markerKey: `missing-scopes:${missingScopes.join(',')}`,
      }),
    };
  }

  const nowMs = now.getTime();
  const candidates: Array<{ label: string; iso: string; ms: number }> = [];
  if (expiresAt) {
    candidates.push({ label: 'Token', iso: expiresAt, ms: Date.parse(expiresAt) });
  }
  if (dataAccessExpiresAt) {
    candidates.push({
      label: 'Data access',
      iso: dataAccessExpiresAt,
      ms: Date.parse(dataAccessExpiresAt),
    });
  }

  candidates.sort((a, b) => a.ms - b.ms);
  const soonest = candidates[0];

  if (!soonest) {
    return {
      status: 'ok',
      isValid: true,
      expiresAt: null,
      dataAccessExpiresAt: null,
      daysRemaining: null,
      shouldAlert: false,
      reason: 'Token is valid with no scheduled expiration (expires_at=0).',
      issueTitle: '',
      issueBody: '',
    };
  }

  const diffMs = soonest.ms - nowMs;
  const daysRemaining = Math.ceil(diffMs / (24 * 60 * 60 * 1000));
  const dateOnly = soonest.iso.slice(0, 10);

  if (diffMs <= 0) {
    const reason = `${soonest.label} expired on ${soonest.iso}`;
    return {
      status: 'expired',
      isValid: true,
      expiresAt,
      dataAccessExpiresAt,
      daysRemaining,
      shouldAlert: true,
      reason,
      issueTitle: `${META_TOKEN_ISSUE_PREFIX} expired (${dateOnly})`,
      issueBody: buildMetaReminderBody({
        headline: `Your Meta Page token (${soonest.label.toLowerCase()}) **expired** on \`${soonest.iso}\`.`,
        details: [
          `- **Token expires_at:** \`${expiresAt ?? 'never (0)'}\``,
          `- **Data access expires_at:** \`${dataAccessExpiresAt ?? 'none (0)'}\``,
        ],
        markerKey: soonest.iso,
      }),
    };
  }

  if (daysRemaining <= warnDays) {
    const reason = `${soonest.label} expires in ${daysRemaining} day(s) on ${soonest.iso}`;
    return {
      status: 'expiring-soon',
      isValid: true,
      expiresAt,
      dataAccessExpiresAt,
      daysRemaining,
      shouldAlert: true,
      reason,
      issueTitle: `${META_TOKEN_ISSUE_PREFIX} expires in ${daysRemaining} day${daysRemaining === 1 ? '' : 's'} (${dateOnly})`,
      issueBody: buildMetaReminderBody({
        headline: `Your Meta Page token (${soonest.label.toLowerCase()}) will expire in **${daysRemaining} day${daysRemaining === 1 ? '' : 's'}** on \`${soonest.iso}\`.`,
        details: [
          `- **Token expires_at:** \`${expiresAt ?? 'never (0)'}\``,
          `- **Data access expires_at:** \`${dataAccessExpiresAt ?? 'none (0)'}\``,
        ],
        markerKey: soonest.iso,
      }),
    };
  }

  return {
    status: 'ok',
    isValid: true,
    expiresAt,
    dataAccessExpiresAt,
    daysRemaining,
    shouldAlert: false,
    reason: `Token is valid (${daysRemaining} day(s) remaining until ${soonest.iso}).`,
    issueTitle: '',
    issueBody: '',
  };
}

export interface EnsureMetaIssueOptions {
  repository: string;
  githubToken: string;
  evaluation: MetaTokenEvaluation;
  dryRun?: boolean;
  fetchFn?: FetchLike;
}

export interface EnsureMetaIssueResult {
  action: 'none' | 'already-open' | 'dry-run' | 'created';
  issueNumber?: number;
  issueUrl?: string;
}

export async function ensureMetaTokenIssue(
  options: EnsureMetaIssueOptions,
): Promise<EnsureMetaIssueResult> {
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

  const duplicate = openIssues.find(
    (issue) =>
      !issue.pull_request &&
      typeof issue.title === 'string' &&
      issue.title.startsWith(META_TOKEN_ISSUE_PREFIX),
  );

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
    throw new Error(`Failed to open Meta token health issue (HTTP ${createResponse.status}).`);
  }

  const created = (await createResponse.json()) as { number?: number; html_url?: string };
  return {
    action: 'created',
    issueNumber: created.number,
    issueUrl: created.html_url,
  };
}

export type InstagramLinkStatus = 'linked' | 'linked-to-different-account' | 'not-linked' | 'unknown';

export interface MetaPublishingSetup {
  linkStatus: InstagramLinkStatus;
  /** Human-readable reason for unknown status (never contains ids or tokens). */
  linkDetail?: string;
  quota?: { usage: number; total: number | null; durationSec: number | null };
  quotaError?: string;
}

/**
 * Read-only checks for the Instagram publishing setup: is a Professional Instagram account linked
 * to the Page (and is it the one in META_IG_USER_ID), and how much of the rolling 24h publishing
 * quota is used. Two GET calls; nothing is created or published. Output never includes ids or tokens.
 */
export async function inspectMetaPublishingSetup(params: {
  pageToken: string;
  pageId: string;
  igUserId: string;
  version: string;
  fetchFn?: FetchLike;
}): Promise<MetaPublishingSetup> {
  const fetchFn = params.fetchFn ?? fetch;
  const secrets = [params.pageToken, params.pageId, params.igUserId];
  const get = (path: string, query: Record<string, string>) =>
    fetchFn(buildMetaGraphUrl(params.version, path, query), {
      method: 'GET',
      headers: { Authorization: `Bearer ${params.pageToken}` },
    });

  const result: MetaPublishingSetup = { linkStatus: 'unknown' };

  try {
    const res = await get(encodeURIComponent(params.pageId), { fields: 'instagram_business_account' });
    if (res.ok) {
      const body = (await res.json()) as { instagram_business_account?: { id?: string } };
      const linkedId = body.instagram_business_account?.id?.trim();
      result.linkStatus = !linkedId
        ? 'not-linked'
        : linkedId === params.igUserId.trim()
          ? 'linked'
          : 'linked-to-different-account';
    } else {
      result.linkDetail = redactText((await formatMetaGraphError('Page lookup', res, secrets)).message, process.env, secrets);
    }
  } catch (error) {
    result.linkDetail = redactErrorMessage(error, process.env, secrets);
  }

  try {
    const res = await get(`${encodeURIComponent(params.igUserId)}/content_publishing_limit`, {
      fields: 'quota_usage,config',
    });
    if (res.ok) {
      const body = (await res.json()) as {
        data?: Array<{ quota_usage?: number; config?: { quota_total?: number; quota_duration?: number } }>;
      };
      const row = body.data?.[0];
      result.quota = {
        usage: typeof row?.quota_usage === 'number' ? row.quota_usage : 0,
        total: typeof row?.config?.quota_total === 'number' ? row.config.quota_total : null,
        durationSec: typeof row?.config?.quota_duration === 'number' ? row.config.quota_duration : null,
      };
    } else {
      result.quotaError = redactText((await formatMetaGraphError('content_publishing_limit', res, secrets)).message, process.env, secrets);
    }
  } catch (error) {
    result.quotaError = redactErrorMessage(error, process.env, secrets);
  }

  return result;
}

/** Lines safe to print in public Actions logs: permission names, link status, quota numbers only. */
export function formatMetaReadinessReport(scopes: readonly string[], setup: MetaPublishingSetup): string[] {
  const missing = REQUIRED_META_SCOPES.filter((s) => !scopes.includes(s));
  const linkText: Record<InstagramLinkStatus, string> = {
    linked: 'yes (matches META_IG_USER_ID)',
    'linked-to-different-account': 'NO: the Page is linked to a different Instagram account than META_IG_USER_ID',
    'not-linked': 'NO: no Professional Instagram account is linked to the Page',
    unknown: `unknown (${setup.linkDetail ?? 'lookup failed'})`,
  };
  return [
    `Permissions granted: ${scopes.length > 0 ? [...scopes].sort().join(', ') : '(none reported)'}`,
    `Required for Instagram (${REQUIRED_META_SCOPES.join(', ')}): ${missing.length === 0 ? 'all present' : `MISSING ${missing.join(', ')}`}`,
    `Instagram Professional account linked to the Page: ${linkText[setup.linkStatus]}`,
    setup.quota
      ? `Publishing quota: ${setup.quota.usage} used of ${setup.quota.total ?? 'unknown'} per ${setup.quota.durationSec ? `${Math.round(setup.quota.durationSec / 3600)}h` : '24h'} (rolling)`
      : `Publishing quota: unavailable (${setup.quotaError ?? 'no data'})`,
  ];
}
