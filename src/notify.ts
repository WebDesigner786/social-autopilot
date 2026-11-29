import type { FetchLike } from './github.js';
import type { PlatformName } from './platforms/types.js';
import { redactErrorMessage, redactText } from './redact.js';

export const TELEGRAM_API_BASE = 'https://api.telegram.org';
export const TELEGRAM_MAX_MESSAGE_CHARS = 4000;
const TELEGRAM_TIMEOUT_MS = 10_000;

export interface NotifyOptions {
  env?: NodeJS.ProcessEnv;
  fetchFn?: FetchLike;
  logger?: (message: string) => void;
  timeoutMs?: number;
}

export interface NotifyResult {
  sent: boolean;
  reason?: string;
}

export interface DraftsReadyNotice {
  repoFullName: string;
  cardTitle: string;
  cardTagline: string;
  previewText: string;
  portraitUrl: string;
  landscapeUrl: string;
  runUrl?: string;
  dryRun: boolean;
}

export interface PublishedPlatformSummary {
  platform: PlatformName;
  action: 'posted' | 'dry-run' | 'already-posted' | 'disabled' | 'failed';
  detail: string;
  postUrl?: string;
}

export interface PublishedNotice {
  repoFullName: string;
  dryRun: boolean;
  results: readonly PublishedPlatformSummary[];
  runUrl?: string;
}

export interface FailedNotice {
  workflow?: string;
  job?: string;
  reason: string;
  runUrl?: string;
}

export interface FormatFallbackNotice {
  repoFullName: string;
  platform: PlatformName;
  fromFormat: string;
  toFormat: string;
  reason: string;
  runUrl?: string;
}

export function buildGitHubActionsRunUrl(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const server = (env.GITHUB_SERVER_URL?.trim() || 'https://github.com').replace(/\/+$/, '');
  const repo = env.GITHUB_REPOSITORY?.trim();
  const runId = env.GITHUB_RUN_ID?.trim();
  if (!repo || !runId) {
    return undefined;
  }
  return `${server}/${repo}/actions/runs/${runId}`;
}

function clampTelegramText(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length <= TELEGRAM_MAX_MESSAGE_CHARS) {
    return trimmed;
  }
  return `${trimmed.slice(0, TELEGRAM_MAX_MESSAGE_CHARS - 18).trimEnd()}\n…(truncated)`;
}

export function formatDraftsReadyMessage(notice: DraftsReadyNotice): string {
  const previewSnippet =
    notice.previewText.trim().length > 420
      ? `${notice.previewText.trim().slice(0, 417).trimEnd()}...`
      : notice.previewText.trim();

  const lines = [
    `[social-autopilot] Drafts ready${notice.dryRun ? ' (DRY RUN)' : ' — approval needed'}`,
    `Repo: ${notice.repoFullName}`,
    `Title: ${notice.cardTitle}`,
    `Tagline: ${notice.cardTagline}`,
    '',
    'Preview:',
    previewSnippet,
    '',
    `Portrait card: ${notice.portraitUrl}`,
    `Landscape card: ${notice.landscapeUrl}`,
  ];

  if (notice.runUrl) {
    lines.push('', `Review & approve run: ${notice.runUrl}`);
  }

  return clampTelegramText(lines.join('\n'));
}

export function formatPublishedMessage(notice: PublishedNotice): string {
  const lines = [
    `[social-autopilot] Published${notice.dryRun ? ' (DRY RUN)' : ''}`,
    `Repo: ${notice.repoFullName}`,
    '',
    'Results:',
  ];

  for (const row of notice.results) {
    const linkPart = row.postUrl ? ` — ${row.postUrl}` : '';
    lines.push(`- ${row.platform}: ${row.action} (${row.detail})${linkPart}`);
  }

  if (notice.runUrl) {
    lines.push('', `Run: ${notice.runUrl}`);
  }

  return clampTelegramText(lines.join('\n'));
}

export function formatFailedMessage(
  notice: FailedNotice,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const safeReason = redactText(notice.reason, env);
  const lines = [
    '[social-autopilot] Failure alert',
    notice.workflow ? `Workflow: ${notice.workflow}` : null,
    notice.job ? `Job: ${notice.job}` : null,
    `Reason: ${safeReason}`,
    notice.runUrl ? `Run: ${notice.runUrl}` : null,
  ].filter((line): line is string => Boolean(line));

  return clampTelegramText(lines.join('\n'));
}

export function formatFallbackMessage(
  notice: FormatFallbackNotice,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const safeReason = redactText(notice.reason, env);
  const lines = [
    `[social-autopilot] Format fallback on ${notice.platform}`,
    `Repo: ${notice.repoFullName}`,
    `Fallback: ${notice.fromFormat} failed -> published ${notice.toFormat} instead`,
    `Reason: ${safeReason}`,
    notice.runUrl ? `Run: ${notice.runUrl}` : null,
  ].filter((line): line is string => Boolean(line));

  return clampTelegramText(lines.join('\n'));
}

/**
 * Sends a Telegram message via the Bot API. Never throws so notifications
 * can never block or fail the automation pipeline.
 */
export async function sendTelegramMessage(
  rawText: string,
  options: NotifyOptions = {},
): Promise<NotifyResult> {
  const env = options.env ?? process.env;
  const fetchFn = options.fetchFn ?? fetch;
  const log = options.logger ?? ((msg: string) => console.error(msg));
  const timeoutMs = options.timeoutMs ?? TELEGRAM_TIMEOUT_MS;

  const botToken = env.TELEGRAM_BOT_TOKEN?.trim();
  const chatId = env.TELEGRAM_CHAT_ID?.trim();

  if (!botToken || !chatId) {
    return {
      sent: false,
      reason: 'TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID is not configured',
    };
  }

  const safeText = clampTelegramText(redactText(rawText, env, [botToken]));

  try {
    const url = `${TELEGRAM_API_BASE}/bot${botToken}/sendMessage`;
    const response = await fetchFn(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        chat_id: chatId,
        text: safeText,
        disable_web_page_preview: false,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!response.ok) {
      let description = '';
      try {
        const body = (await response.json()) as { description?: unknown };
        if (typeof body.description === 'string') {
          description = `: ${redactText(body.description, env, [botToken])}`;
        }
      } catch {
        // Ignore non-JSON bodies
      }
      const reason = `Telegram API returned HTTP ${response.status}${description}`;
      log(`[notify] Warning (non-blocking): ${reason}`);
      return { sent: false, reason };
    }

    return { sent: true };
  } catch (error) {
    const reason = `Telegram request error: ${redactErrorMessage(error, env, [botToken])}`;
    log(`[notify] Warning (non-blocking): ${reason}`);
    return { sent: false, reason };
  }
}

export async function notifyDraftsReady(
  notice: DraftsReadyNotice,
  options: NotifyOptions = {},
): Promise<NotifyResult> {
  return sendTelegramMessage(formatDraftsReadyMessage(notice), options);
}

export async function notifyPublished(
  notice: PublishedNotice,
  options: NotifyOptions = {},
): Promise<NotifyResult> {
  return sendTelegramMessage(formatPublishedMessage(notice), options);
}

export async function notifyFailed(
  notice: FailedNotice,
  options: NotifyOptions = {},
): Promise<NotifyResult> {
  const env = options.env ?? process.env;
  return sendTelegramMessage(formatFailedMessage(notice, env), options);
}

export async function notifyFormatFallback(
  notice: FormatFallbackNotice,
  options: NotifyOptions = {},
): Promise<NotifyResult> {
  const env = options.env ?? process.env;
  return sendTelegramMessage(formatFallbackMessage(notice, env), options);
}
