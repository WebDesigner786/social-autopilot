import type { FinalCaptionPreview } from './final-caption.js';
import type { FetchLike } from './github.js';
import type { VariantLang } from './lang-plan.js';
import type { PlatformName } from './platforms/types.js';
import { redactErrorMessage, redactText } from './redact.js';
import { DEFAULT_POSTING_TIMEZONE, formatLocalDateTime } from './schedule.js';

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

export interface VariantScheduleSummary {
  lang: VariantLang;
  status: 'ready' | 'fallback' | 'failed' | 'cards-only';
  captionMode?: string;
  targetsNow: PlatformName[];
  queuedLater: Array<{
    platform: PlatformName;
    notBefore: string;
    wave: number;
  }>;
  videoUrl?: string;
  fallbackNote?: string;
}

export interface DraftsReadyNotice {
  repoFullName: string;
  cardTitle: string;
  cardTagline: string;
  previewText: string;
  portraitUrl: string;
  landscapeUrl: string;
  scriptSource?: 'gemini' | 'gemini-fallback-model' | 'template';
  templateFallbackWarning?: boolean;
  /** G4: Gemini copy failed; captions come from the deterministic template. */
  copyFallbackReason?: string;
  /** Phase E1: an older repo; approving queues it into the posting window (not posted now). */
  backlog?: boolean;
  variantSchedule?: readonly VariantScheduleSummary[];
  /** Exact captions each platform will post now (Wave 1), with the media it will use */
  finalCaptions?: readonly FinalCaptionPreview[];
  /** Decision 19: exact links per post and whether the case-study page loads. */
  links?: DraftLinksSummary;
  runUrl?: string;
  dryRun: boolean;
}

export interface DraftLinksSummary {
  caseStudyUrl: string;
  /** ok = HTTP 200 now; after-approval = feed page published after approval; not-loading = would be dropped. */
  caseStudyState: 'ok' | 'after-approval' | 'not-loading';
  caseStudyDetail?: string;
  posts: ReadonlyArray<{ platform: PlatformName; lang?: string; wave: number; urls: readonly string[] }>;
}

export function formatDraftLinksLines(links: DraftLinksSummary): string[] {
  const state =
    links.caseStudyState === 'ok'
      ? 'returns HTTP 200 now'
      : links.caseStudyState === 'after-approval'
        ? `not live yet (${links.caseStudyDetail ?? 'not loading'}): will exist after approval (feed page); checked again just before each post`
        : `NOT loading (${links.caseStudyDetail ?? 'not loading'}): checked again just before each post and dropped if it still does not return 200`;
  const lines = ['', 'Links (exact, in caption order):', `Case study: ${links.caseStudyUrl} - ${state}`];
  for (const p of links.posts) {
    const label = `- ${p.platform}${p.lang ? ` ${p.lang.toUpperCase()}` : ''} wave ${p.wave}:`;
    if (p.urls.length === 0) {
      lines.push(`${label} no URL${p.platform === 'instagram' ? ' ("link in bio")' : ''}`);
    } else {
      lines.push(label, ...p.urls.map((u, i) => `  ${i + 1}. ${u}`));
    }
  }
  return lines;
}

export interface PublishedPlatformSummary {
  platform: PlatformName;
  lang?: VariantLang;
  action: 'posted' | 'dry-run' | 'already-posted' | 'not-planned' | 'disabled' | 'failed' | 'queued';
  detail: string;
  postUrl?: string;
  queuedNext?: { lang: VariantLang; notBefore: string };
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

export interface VariantFallbackNotice {
  repoFullName: string;
  failedLang: VariantLang;
  fallbackMode: 'other-language-video' | 'carousel';
  fallbackLang?: VariantLang;
  reason: string;
  runUrl?: string;
  /** Video skipped because Gemini TTS failed or is no longer free. */
  ttsUnavailable?: boolean;
  /** Set when the TTS failure was an HTTP 429 (quota): whether it is the daily quota and when it is back. */
  ttsQuota?: { daily: boolean; resetAt?: string };
  /** Video skipped because the captions failed the sync-QA gate or the caption aligner could not run. */
  syncQaFailed?: boolean;
}

/**
 * When the Gemini free-tier daily quota resets if Gemini gave no retry hint: midnight US Pacific,
 * i.e. the next 08:00 UTC (13:00 PKT). In US summer time it is 07:00 UTC (12:00 PKT), so this is "about".
 */
export function estimateGeminiDailyQuotaReset(now: Date): Date {
  const reset = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 8, 0, 0));
  if (reset.getTime() <= now.getTime()) reset.setUTCDate(reset.getUTCDate() + 1);
  return reset;
}

function formatDurationHm(ms: number): string {
  const totalMin = Math.max(1, Math.round(ms / 60_000));
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return h > 0 ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m`;
}

/** Plain-language lines for a Gemini TTS 429: how long until the quota is back, and how to get the video. */
export function formatTtsQuotaLines(notice: VariantFallbackNotice, now: Date = new Date()): string[] {
  const quota = notice.ttsQuota;
  if (!quota) return [];
  const hinted = quota.resetAt ? Date.parse(quota.resetAt) : NaN;
  const resetMs = Number.isFinite(hinted)
    ? hinted
    : quota.daily
      ? estimateGeminiDailyQuotaReset(now).getTime()
      : NaN;
  const lang = notice.failedLang.toUpperCase();
  const cause = quota.daily
    ? 'Cause: the Gemini TTS free-tier daily quota is used up (10 requests per day; every render uses at least one per language).'
    : 'Cause: Gemini TTS rate limit (HTTP 429).';
  const when = Number.isFinite(resetMs)
    ? `Quota back in about ${formatDurationHm(resetMs - now.getTime())} (around ${formatLocalDateTime(resetMs, 'Asia/Karachi')}${Number.isFinite(hinted) ? '' : ', estimated'}).`
    : 'Quota reset time: unknown (Gemini gave no retry time).';
  return [
    cause,
    when,
    `If you approve this run, the ${lang} posts go out as cards/carousel, without the ${lang} video.`,
    `To get the ${lang} video back: reject this run at the approval gate, then re-dispatch Announce after the quota is back.`,
  ];
}

export interface PlanBScheduledItemNotice {
  id: string;
  repo: string;
  platform: PlatformName;
  language: VariantLang;
  format: string;
  dueAt: string;
  hook?: string;
}

export interface PlanBApprovedNotice {
  repoFullName: string;
  dryRun: boolean;
  timeZone?: string;
  wave1Results: readonly PublishedPlatformSummary[];
  wave2Queued: readonly PlanBScheduledItemNotice[];
  runUrl?: string;
}

export interface QueuePreAlertNotice {
  id: string;
  repo: string;
  platform: PlatformName;
  language: VariantLang;
  format: string;
  dueAt: string;
  minutesUntilDue: number;
  timeZone?: string;
  hook?: string;
  captionSnippet?: string;
  runUrl?: string;
}

export interface DuplicateCaptionBlockedNotice {
  repoFullName: string;
  platform: PlatformName;
  language: VariantLang;
  initialScore: number;
  finalScore: number;
  threshold: number;
  runUrl?: string;
}

export interface QueueMediaOrTokenAlertNotice {
  id: string;
  repo: string;
  platform: PlatformName;
  language: VariantLang;
  kind: 'token' | 'media' | 'wave1-deleted' | 'wave1-failed';
  detail: string;
  runUrl?: string;
}

export interface QueueCancelledNotice {
  cancelledIds: readonly string[];
  target: string;
  dryRun?: boolean;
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

/**
 * Splits a long message into Telegram-sized parts on line boundaries (hard-splitting only a single
 * line longer than the limit), each prefixed "(i/n)". Nothing is dropped.
 */
export function splitTelegramText(
  text: string,
  max: number = TELEGRAM_MAX_MESSAGE_CHARS,
): string[] {
  const trimmed = text.trim();
  if (trimmed.length <= max) return [trimmed];
  const budget = max - 12; // room for the "(i/n)\n" prefix
  const pieces = trimmed.split('\n').flatMap((line) => {
    if (line.length <= budget) return [line];
    const out: string[] = [];
    for (let i = 0; i < line.length; i += budget) out.push(line.slice(i, i + budget));
    return out;
  });
  const parts: string[] = [];
  let current = '';
  for (const piece of pieces) {
    const candidate = current ? `${current}\n${piece}` : piece;
    if (candidate.length > budget && current) {
      parts.push(current);
      current = piece;
    } else {
      current = candidate;
    }
  }
  if (current) parts.push(current);
  return parts.map((p, i) => `(${i + 1}/${parts.length})\n${p.trim()}`);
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
    ...(notice.templateFallbackWarning || notice.scriptSource === 'template'
      ? [
          '⚠️ TEMPLATE FALLBACK: Narration script used deterministic template (cards allowed; video skipped unless FORCE_TEMPLATE_VIDEO=true).',
        ]
      : []),
    ...(notice.copyFallbackReason !== undefined
      ? [
          `⚠️ COPY FALLBACK: Gemini copy failed, captions use the deterministic template (${redactText(notice.copyFallbackReason || 'no reason given')}). Read them before approving.`,
        ]
      : []),
    ...(notice.backlog
      ? ['BACKLOG (older project): approving queues it into the 19:00-21:30 PKT window; nothing is posted at approval time.']
      : []),
    `Repo: ${notice.repoFullName}`,
    `Title: ${notice.cardTitle}`,
    `Tagline: ${notice.cardTagline}`,
    '',
    notice.dryRun
      ? '⚠️ DRY RUN: media was rendered but NOT published. Every media link below is a placeholder for the file this run WOULD publish and will not open (404). It is never an older video.'
      : 'Media links point to the exact files rendered in this run (content-hashed). They are published to gh-pages right after this message and open within a few minutes.',
  ];
  const mediaLabel = notice.dryRun ? 'Media (placeholder, not published)' : 'Media';

  if (notice.variantSchedule && notice.variantSchedule.length > 0) {
    lines.push('', 'Variants & Schedule:');
    for (const v of notice.variantSchedule) {
      const nowPart =
        v.targetsNow.length > 0 ? `NOW -> ${v.targetsNow.join(', ')}` : 'NOW -> (none)';
      const laterPart =
        v.queuedLater.length > 0
          ? ` | QUEUED -> ${v.queuedLater.map((q) => `${q.platform} (wave ${q.wave}, after ${q.notBefore})`).join(', ')}`
          : '';
      const modePart = v.captionMode ? ` [${v.captionMode}]` : '';
      const fbPart = v.fallbackNote ? ` — ${v.fallbackNote}` : '';
      lines.push(`- ${v.lang.toUpperCase()} (${v.status}${modePart}): ${nowPart}${laterPart}${fbPart}`);
      if (v.videoUrl) {
        lines.push(`  ${notice.dryRun ? 'Video (placeholder, not published)' : 'Video'}: ${v.videoUrl}`);
      }
    }
  }

  if (notice.finalCaptions && notice.finalCaptions.length > 0) {
    lines.push('', 'Final captions (posted after approval):');
    for (const c of notice.finalCaptions) {
      lines.push(
        '',
        `▶ ${c.platform}${c.lang ? ` (${c.lang.toUpperCase()})` : ''} — ${c.format}${c.enabled ? '' : ' [platform disabled]'}`,
        ...(c.mediaUrl ? [`${mediaLabel}: ${c.mediaUrl}`] : []),
        `Caption (${c.caption.length} chars, full text):`,
        c.caption,
      );
    }
  } else {
    lines.push('', 'Preview:', previewSnippet);
  }

  if (notice.links) lines.push(...formatDraftLinksLines(notice.links));

  lines.push(
    '',
    `${notice.dryRun ? 'Portrait card (placeholder)' : 'Portrait card'}: ${notice.portraitUrl}`,
    `${notice.dryRun ? 'Landscape card (placeholder)' : 'Landscape card'}: ${notice.landscapeUrl}`,
  );

  if (notice.runUrl) {
    lines.push('', `Review & approve run: ${notice.runUrl}`);
  }

  // Not clamped: sendTelegramMessage splits long previews into numbered parts.
  return lines.join('\n').trim();
}

export function formatPublishedMessage(notice: PublishedNotice): string {
  const lines = [
    `[social-autopilot] Published${notice.dryRun ? ' (DRY RUN)' : ''}`,
    `Repo: ${notice.repoFullName}`,
    '',
    'Results:',
  ];

  for (const row of notice.results) {
    const langTag = row.lang ? `[${row.lang}]` : '';
    const linkPart = row.postUrl ? ` — ${row.postUrl}` : '';
    const queuePart = row.queuedNext
      ? ` (queued ${row.queuedNext.lang} after ${row.queuedNext.notBefore})`
      : '';
    lines.push(`- ${row.platform}${langTag}: ${row.action} (${row.detail})${linkPart}${queuePart}`);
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

export function formatVariantFallbackMessage(
  notice: VariantFallbackNotice,
  env: NodeJS.ProcessEnv = process.env,
  now: Date = new Date(),
): string {
  const safeReason = redactText(notice.reason, env);
  if (notice.ttsUnavailable) {
    return clampTelegramText(
      [
        `[social-autopilot] Video skipped: Gemini TTS unavailable (${notice.failedLang})`,
        `Repo: ${notice.repoFullName}`,
        'Posting cards/carousel instead of the video. No fallback voice was used and no money was spent.',
        ...formatTtsQuotaLines(notice, now),
        `Reason: ${safeReason}`,
        notice.runUrl ? `Run: ${notice.runUrl}` : null,
      ]
        .filter((line): line is string => Boolean(line))
        .join('\n'),
    );
  }
  if (notice.syncQaFailed) {
    const lang = notice.failedLang.toUpperCase();
    return clampTelegramText(
      [
        `[social-autopilot] Video skipped: captions out of sync (${notice.failedLang})`,
        `Repo: ${notice.repoFullName}`,
        `Posting cards/carousel instead of the ${lang} video, so no out-of-sync captions go out.`,
        /aligner could not run/i.test(notice.reason)
          ? 'Cause: the caption aligner (tools/align.py, faster-whisper) could not run in this job.'
          : `Cause: the ${lang} captions failed the sync check after a full re-alignment, a sentence-by-sentence re-alignment and one new voice take.`,
        `To get the ${lang} video: reject this run at the approval gate, then re-dispatch Announce (each try uses Gemini TTS requests).`,
        `Reason: ${safeReason}`,
        notice.runUrl ? `Run: ${notice.runUrl}` : null,
      ]
        .filter((line): line is string => Boolean(line))
        .join('\n'),
    );
  }
  const targetDesc =
    notice.fallbackMode === 'other-language-video' && notice.fallbackLang
      ? `using "${notice.fallbackLang}" video instead`
      : 'falling back to carousel/cards instead of video';
  const lines = [
    `[social-autopilot] Language variant fallback (${notice.failedLang})`,
    `Repo: ${notice.repoFullName}`,
    `Fallback: "${notice.failedLang}" video render failed -> ${targetDesc}`,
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

  const parts = splitTelegramText(redactText(rawText, env, [botToken]));

  try {
    for (const safeText of parts) {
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

export async function notifyVariantFallback(
  notice: VariantFallbackNotice,
  options: NotifyOptions = {},
): Promise<NotifyResult> {
  const env = options.env ?? process.env;
  return sendTelegramMessage(formatVariantFallbackMessage(notice, env), options);
}

export function formatPlanBApprovedMessage(notice: PlanBApprovedNotice): string {
  const tz = notice.timeZone ?? DEFAULT_POSTING_TIMEZONE;
  const lines: string[] = [
    `[social-autopilot] Plan B approved & scheduled${notice.dryRun ? ' (DRY RUN)' : ''}`,
    `Repo: ${notice.repoFullName}`,
    '',
    'Wave 1 (posted now):',
  ];

  for (const row of notice.wave1Results) {
    const langTag = row.lang ? `[${row.lang}]` : '';
    const linkPart = row.postUrl ? ` — ${row.postUrl}` : '';
    lines.push(`- ${row.platform}${langTag}: ${row.action} (${row.detail})${linkPart}`);
  }

  lines.push('', 'Wave 2 (scheduled in state/queue.json — covered by this approval):');
  if (notice.wave2Queued.length === 0) {
    lines.push('- (none queued)');
  } else {
    for (const item of notice.wave2Queued) {
      const localStr = formatLocalDateTime(item.dueAt, tz);
      lines.push(
        `- [${item.id}] ${item.platform} (${item.language}, ${item.format}) -> ${localStr} | UTC: ${item.dueAt}`,
      );
      if (item.hook) {
        lines.push(`  Hook: ${item.hook.slice(0, 120)}`);
      }
    }
    lines.push(
      '',
      'Cancel any queued item anytime via Actions -> "cancel_queue_item" (input: id or repo).',
    );
  }

  if (notice.runUrl) {
    lines.push('', `Run: ${notice.runUrl}`);
  }

  return clampTelegramText(lines.join('\n'));
}

export function formatQueuePreAlertMessage(notice: QueuePreAlertNotice): string {
  const tz = notice.timeZone ?? DEFAULT_POSTING_TIMEZONE;
  const localStr = formatLocalDateTime(notice.dueAt, tz);
  const lines = [
    `[social-autopilot] Upcoming queued post (~${Math.max(1, Math.round(notice.minutesUntilDue))} min)`,
    `ID: ${notice.id}`,
    `Repo: ${notice.repo}`,
    `Target: ${notice.platform} (${notice.language}, ${notice.format})`,
    `Due: ${localStr} | UTC: ${notice.dueAt}`,
  ];
  if (notice.hook) {
    lines.push(`Hook: ${notice.hook.slice(0, 140)}`);
  }
  if (notice.captionSnippet) {
    const snippet =
      notice.captionSnippet.length > 220
        ? `${notice.captionSnippet.slice(0, 217).trimEnd()}...`
        : notice.captionSnippet;
    lines.push('', 'Caption preview:', snippet);
  }
  lines.push(
    '',
    `To cancel before publishing: run Actions workflow "cancel_queue_item" with id="${notice.id}" or repo="${notice.repo}".`,
  );
  if (notice.runUrl) {
    lines.push(`Run: ${notice.runUrl}`);
  }
  return clampTelegramText(lines.join('\n'));
}

export function formatDuplicateCaptionBlockedMessage(
  notice: DuplicateCaptionBlockedNotice,
): string {
  const lines = [
    `[social-autopilot] Blocked duplicate second-wave caption`,
    `Repo: ${notice.repoFullName}`,
    `Target: ${notice.platform} (${notice.language})`,
    `Similarity: initial=${notice.initialScore}, after 1 regeneration=${notice.finalScore} (threshold=${notice.threshold})`,
    'Action: Second-wave post was NOT sent. Update copy/brief or re-queue manually if desired.',
    notice.runUrl ? `Run: ${notice.runUrl}` : null,
  ].filter((l): l is string => Boolean(l));
  return clampTelegramText(lines.join('\n'));
}

export function formatQueueMediaOrTokenAlertMessage(
  notice: QueueMediaOrTokenAlertNotice,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const safeDetail = redactText(notice.detail, env);
  const lines = [
    `[social-autopilot] Queue pre-publish alert (${notice.kind})`,
    `ID: ${notice.id}`,
    `Repo: ${notice.repo} | Target: ${notice.platform} (${notice.language})`,
    `Detail: ${safeDetail}`,
    notice.runUrl ? `Run: ${notice.runUrl}` : null,
  ].filter((l): l is string => Boolean(l));
  return clampTelegramText(lines.join('\n'));
}

export function formatQueueCancelledMessage(notice: QueueCancelledNotice): string {
  const lines = [
    `[social-autopilot] Queue cancellation${notice.dryRun ? ' (DRY RUN)' : ''}`,
    `Target: ${notice.target}`,
    `Cancelled (${notice.cancelledIds.length}): ${notice.cancelledIds.length > 0 ? notice.cancelledIds.join(', ') : 'none matched'}`,
    notice.runUrl ? `Run: ${notice.runUrl}` : null,
  ].filter((l): l is string => Boolean(l));
  return clampTelegramText(lines.join('\n'));
}

export async function notifyPlanBApproved(
  notice: PlanBApprovedNotice,
  options: NotifyOptions = {},
): Promise<NotifyResult> {
  return sendTelegramMessage(formatPlanBApprovedMessage(notice), options);
}

export async function notifyQueuePreAlert(
  notice: QueuePreAlertNotice,
  options: NotifyOptions = {},
): Promise<NotifyResult> {
  return sendTelegramMessage(formatQueuePreAlertMessage(notice), options);
}

export async function notifyDuplicateCaptionBlocked(
  notice: DuplicateCaptionBlockedNotice,
  options: NotifyOptions = {},
): Promise<NotifyResult> {
  return sendTelegramMessage(formatDuplicateCaptionBlockedMessage(notice), options);
}

export async function notifyQueueMediaOrTokenAlert(
  notice: QueueMediaOrTokenAlertNotice,
  options: NotifyOptions = {},
): Promise<NotifyResult> {
  const env = options.env ?? process.env;
  return sendTelegramMessage(formatQueueMediaOrTokenAlertMessage(notice, env), options);
}

export async function notifyQueueCancelled(
  notice: QueueCancelledNotice,
  options: NotifyOptions = {},
): Promise<NotifyResult> {
  return sendTelegramMessage(formatQueueCancelledMessage(notice), options);
}
