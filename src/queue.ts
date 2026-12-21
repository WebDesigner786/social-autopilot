import { probeMediaUrl } from './media-ready.js';
import { formatSkipLog, isRepoSkipped, loadSkipRepos, type SkipRepoList } from './skip-repos.js';
import { formatInstructionHits, withInstructionCaptionGuard } from './caption-guard.js';
import { checkStatePushLock, type StatePushLock } from './state-commit.js';
import { isBacklogEnabled, newRepoAnnouncedOnLocalDay } from './backlog.js';
import { withPlatformDuplicateGuard } from './platform-duplicate.js';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { loadCachedBrief } from './brief.js';
import {
  applyCaseStudyFailSafe,
  applyLinkStrategy,
  checkCaseStudyUrl,
  DEFAULT_LINK_STRATEGY,
  formatCaseStudyDroppedMessage,
  loadLinkStrategy,
  resolveProjectLinks,
  type CaseStudyChecker,
} from './link-strategy.js';
import { sanitizeRepoSlug } from './card.js';
import {
  getBriefsDir,
  getMaxPostsPerPlatformPerDayEnv,
  getPostingTimeZoneEnv,
  getPostingWindowLocalEnv,
  getQueuePreAlertMinutes,
  isAutopilotEnabled,
} from './env.js';
import type { FetchLike } from './github.js';
import { VARIANT_LANGS, type VariantLang } from './lang-plan.js';
import { debugMetaToken, evaluateMetaDebugToken } from './meta-token-check.js';
import {
  buildGitHubActionsRunUrl,
  notifyDuplicateCaptionBlocked,
  notifyFailed,
  notifyFormatFallback,
  notifyPublished,
  notifyQueueCancelled,
  notifyQueueMediaOrTokenAlert,
  notifyQueuePreAlert,
  sendTelegramMessage,
} from './notify.js';
import { findOverdueItems, formatQueueOverdueMessage, parseAlertedIds } from './queue-waiter.js';
import {
  ALL_PLATFORMS,
  PLATFORM_NAMES,
  POST_MEDIA_FORMATS,
  type PlatformName,
  type PlatformPostPayload,
  type PlatformPublisher,
  type PostMediaFormat,
} from './platforms/index.js';
import { getMetaGraphVersion } from './platforms/meta-shared.js';
import { redactErrorMessage, redactText } from './redact.js';
import {
  addCalendarDays,
  DEFAULT_POSTING_TIMEZONE,
  formatLocalDateTime,
  getLocalDateTimeParts,
  localDateTimeToUtcMs,
  parseMaxPostsPerPlatformPerDay,
  parsePostingWindow,
  scheduleDueTimesWithDailyCap,
  validateTimeZone,
  type ExistingScheduledSlot,
  type PostingWindow,
} from './schedule.js';
import {
  buildDistinctSecondWaveCaption,
  DEFAULT_CAPTION_SIMILARITY_THRESHOLD,
  enforceCaptionSimilarityGuard,
} from './similarity.js';
import {
  formatVariantKey,
  isPlatformFormatSucceeded,
  isPlatformVariantSucceeded,
  loadState,
  mergePublishResultsIntoState,
  saveState,
  type FormatStatusMap,
  type PlatformFormatStatuses,
  type PlatformStatuses,
  type PostedState,
} from './state.js';
import { evaluateTokenExpiry } from './token-expiry.js';

export const MAX_QUEUE_ATTEMPTS = 3;
export const DEFAULT_QUEUE_RETENTION_SAFETY_DAYS = 7;

export const QUEUE_ITEM_STATUSES = [
  'pending',
  'done',
  'failed',
  'cancelled',
  'skipped',
] as const;
export type QueueItemStatus = (typeof QUEUE_ITEM_STATUSES)[number];

export const queueItemSchema = z.object({
  id: z.string().min(1),
  repo: z.string().min(1),
  repoId: z.number().int().positive(),
  fullName: z.string().min(1),
  platform: z.enum(PLATFORM_NAMES),
  language: z.enum(VARIANT_LANGS),
  format: z.enum(POST_MEDIA_FORMATS),
  dueAt: z.string().min(1),
  status: z.enum(QUEUE_ITEM_STATUSES),
  attempts: z.number().int().min(0),
  createdAt: z.string().min(1),
  wave: z.number().int().min(1).default(2),
  wave1Language: z.enum(VARIANT_LANGS).optional(),
  /** Phase E1: 'backlog' items stay pending while BACKLOG_ENABLED is not "true". */
  source: z.enum(['backlog']).optional(),
  wave1PostUrl: z.string().optional(),
  wave1Caption: z.string().optional(),
  hook: z.string().optional(),
  caption: z.string().optional(),
  coverImageUrl: z.string().optional(),
  primaryLink: z.string().optional(),
  repoUrl: z.string().optional(),
  liveUrl: z.string().nullable().optional(),
  cardTitle: z.string().optional(),
  cardTagline: z.string().optional(),
  hashtags: z.array(z.string()).optional(),
  portraitImagePath: z.string().optional(),
  portraitImageUrl: z.string().optional(),
  landscapeImagePath: z.string().optional(),
  landscapeImageUrl: z.string().optional(),
  carouselSlideUrls: z.array(z.string()).optional(),
  verticalVideoPath: z.string().optional(),
  verticalVideoUrl: z.string().optional(),
  verticalVideoDurationSec: z.number().positive().optional(),
  verticalVideoBytes: z.number().int().nonnegative().optional(),
  landscapeVideoPath: z.string().optional(),
  landscapeVideoUrl: z.string().optional(),
  landscapeVideoDurationSec: z.number().positive().optional(),
  landscapeVideoBytes: z.number().int().nonnegative().optional(),
  nextRetryAt: z.string().optional(),
  preAlertSentAt: z.string().optional(),
  /** One-time 'more than 45 min past due' Telegram alert (queue processor or waiter). */
  overdueAlertedAt: z.string().optional(),
  completedAt: z.string().optional(),
  postUrl: z.string().optional(),
  lastError: z.string().optional(),
  skipReason: z.string().optional(),
  cancelledAt: z.string().optional(),
  cancelledBy: z.string().optional(),
});

export const queueFileSchema = z.object({
  version: z.literal(1),
  items: z.array(queueItemSchema),
});

export type QueueItem = z.infer<typeof queueItemSchema>;
export type QueueFile = z.infer<typeof queueFileSchema>;

export function createEmptyQueue(): QueueFile {
  return { version: 1, items: [] };
}

export function buildQueueItemId(
  repo: string,
  platform: PlatformName,
  language: VariantLang,
  wave: number,
  seed: string,
): string {
  const slug = sanitizeRepoSlug(repo).slice(0, 20);
  const hash = createHash('sha256')
    .update(`${slug}:${platform}:${language}:w${wave}:${seed}`, 'utf8')
    .digest('hex')
    .slice(0, 6);
  return `${slug}-${platform}-${language}-w${wave}-${hash}`;
}

export function getRetryBackoffMinutes(attemptNumber: number): number {
  if (attemptNumber <= 1) return 30;
  if (attemptNumber === 2) return 120;
  return 240;
}

export async function loadQueue(filePath: string): Promise<QueueFile> {
  let raw: string;
  try {
    raw = await readFile(filePath, 'utf8');
  } catch (error) {
    if (isErrnoException(error) && error.code === 'ENOENT') {
      return createEmptyQueue();
    }
    throw error;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to parse queue file "${filePath}" as JSON: ${msg}`);
  }

  const res = queueFileSchema.safeParse(parsed);
  if (!res.success) {
    const issues = res.error.issues
      .map((i) => `${i.path.join('.') || 'root'}: ${i.message}`)
      .join('; ');
    throw new Error(`Invalid queue file "${filePath}": ${issues}`);
  }
  return res.data;
}

export async function saveQueue(filePath: string, queue: QueueFile): Promise<void> {
  await mkdir(path.dirname(path.resolve(filePath)), { recursive: true });
  const sorted: QueueFile = {
    version: 1,
    items: [...queue.items].sort((a, b) => {
      const diff = Date.parse(a.dueAt) - Date.parse(b.dueAt);
      if (Number.isFinite(diff) && diff !== 0) return diff;
      return a.id.localeCompare(b.id);
    }),
  };
  await writeFile(filePath, `${JSON.stringify(sorted, null, 2)}\n`, 'utf8');
}

export interface NewQueueItemSeed {
  repo: string;
  repoId: number;
  fullName: string;
  platform: PlatformName;
  language: VariantLang;
  format: PostMediaFormat;
  earliestIso: string;
  createdAt: string;
  wave?: number;
  wave1Language?: VariantLang;
  /** 'backlog' for Phase E1 items (re-checked against BACKLOG_ENABLED when due). */
  source?: 'backlog';
  wave1PostUrl?: string;
  wave1Caption?: string;
  hook?: string;
  caption?: string;
  coverImageUrl?: string;
  primaryLink?: string;
  repoUrl?: string;
  liveUrl?: string | null;
  cardTitle?: string;
  cardTagline?: string;
  hashtags?: string[];
  portraitImagePath?: string;
  portraitImageUrl?: string;
  landscapeImagePath?: string;
  landscapeImageUrl?: string;
  carouselSlideUrls?: string[];
  verticalVideoPath?: string;
  verticalVideoUrl?: string;
  verticalVideoDurationSec?: number;
  verticalVideoBytes?: number;
  landscapeVideoPath?: string;
  landscapeVideoUrl?: string;
  landscapeVideoDurationSec?: number;
  landscapeVideoBytes?: number;
}

/**
 * Computes Plan B scheduled queue items from seeds, respecting:
 * - Asia/Karachi posting window (`POSTING_WINDOW_LOCAL`) + small random jitter
 * - `MAX_POSTS_PER_PLATFORM_PER_DAY` across ALL repos (existing pending/done queue items + extra occupied slots), oldest first
 * - Deduplication by `(repoId, platform, language)` so already-queued or done items are never duplicated
 */
export function buildScheduledQueueItems(
  existingQueue: QueueFile,
  seeds: readonly NewQueueItemSeed[],
  options: {
    window: PostingWindow;
    timeZone?: string;
    maxPostsPerPlatformPerDay?: number;
    extraOccupiedSlots?: readonly ExistingScheduledSlot[];
    rng?: () => number;
    maxJitterMinutes?: number;
  },
): { nextQueue: QueueFile; added: QueueItem[] } {
  const existingKeys = new Set<string>();
  const occupied: ExistingScheduledSlot[] = [...(options.extraOccupiedSlots ?? [])];

  for (const item of existingQueue.items) {
    if (item.status === 'pending' || item.status === 'done') {
      existingKeys.add(`${item.repoId}:${item.platform}:${item.language}`);
      occupied.push({
        platform: item.platform,
        dueAt: item.completedAt ?? item.dueAt,
      });
    }
  }

  const dedupedSeeds = seeds.filter((seed) => {
    const k = `${seed.repoId}:${seed.platform}:${seed.language}`;
    if (existingKeys.has(k)) return false;
    existingKeys.add(k);
    return true;
  });

  if (dedupedSeeds.length === 0) {
    return { nextQueue: existingQueue, added: [] };
  }

  const scheduled = scheduleDueTimesWithDailyCap(dedupedSeeds, occupied, {
    window: options.window,
    timeZone: options.timeZone,
    maxPostsPerPlatformPerDay: options.maxPostsPerPlatformPerDay,
    rng: options.rng,
    maxJitterMinutes: options.maxJitterMinutes,
  });

  const added: QueueItem[] = scheduled.map((s) => {
    const wave = s.wave ?? 2;
    const id = buildQueueItemId(s.repo, s.platform, s.language, wave, `${s.createdAt}:${s.dueAt}`);
    return {
      id,
      repo: s.repo,
      repoId: s.repoId,
      fullName: s.fullName,
      platform: s.platform,
      language: s.language,
      format: s.format,
      dueAt: s.dueAt,
      status: 'pending',
      attempts: 0,
      createdAt: s.createdAt,
      wave,
      ...(s.wave1Language ? { wave1Language: s.wave1Language } : {}),
      ...(s.source ? { source: s.source } : {}),
      ...(s.wave1PostUrl ? { wave1PostUrl: s.wave1PostUrl } : {}),
      ...(s.wave1Caption ? { wave1Caption: s.wave1Caption } : {}),
      ...(s.hook ? { hook: s.hook } : {}),
      ...(s.caption ? { caption: s.caption } : {}),
      ...(s.coverImageUrl ? { coverImageUrl: s.coverImageUrl } : {}),
      ...(s.primaryLink ? { primaryLink: s.primaryLink } : {}),
      ...(s.repoUrl ? { repoUrl: s.repoUrl } : {}),
      ...(s.liveUrl !== undefined ? { liveUrl: s.liveUrl } : {}),
      ...(s.cardTitle ? { cardTitle: s.cardTitle } : {}),
      ...(s.cardTagline ? { cardTagline: s.cardTagline } : {}),
      ...(s.hashtags ? { hashtags: [...s.hashtags] } : {}),
      ...(s.portraitImagePath ? { portraitImagePath: s.portraitImagePath } : {}),
      ...(s.portraitImageUrl ? { portraitImageUrl: s.portraitImageUrl } : {}),
      ...(s.landscapeImagePath ? { landscapeImagePath: s.landscapeImagePath } : {}),
      ...(s.landscapeImageUrl ? { landscapeImageUrl: s.landscapeImageUrl } : {}),
      ...(s.carouselSlideUrls ? { carouselSlideUrls: [...s.carouselSlideUrls] } : {}),
      ...(s.verticalVideoPath ? { verticalVideoPath: s.verticalVideoPath } : {}),
      ...(s.verticalVideoUrl ? { verticalVideoUrl: s.verticalVideoUrl } : {}),
      ...(s.verticalVideoDurationSec !== undefined
        ? { verticalVideoDurationSec: s.verticalVideoDurationSec }
        : {}),
      ...(s.verticalVideoBytes !== undefined ? { verticalVideoBytes: s.verticalVideoBytes } : {}),
      ...(s.landscapeVideoPath ? { landscapeVideoPath: s.landscapeVideoPath } : {}),
      ...(s.landscapeVideoUrl ? { landscapeVideoUrl: s.landscapeVideoUrl } : {}),
      ...(s.landscapeVideoDurationSec !== undefined
        ? { landscapeVideoDurationSec: s.landscapeVideoDurationSec }
        : {}),
      ...(s.landscapeVideoBytes !== undefined ? { landscapeVideoBytes: s.landscapeVideoBytes } : {}),
    };
  });

  return {
    nextQueue: {
      version: 1,
      items: [...existingQueue.items, ...added],
    },
    added,
  };
}

export interface CancelQueueOptions {
  queuePath: string;
  id?: string;
  repo?: string;
  cancelledBy?: string;
  dryRun?: boolean;
  nowIso?: string;
  env?: NodeJS.ProcessEnv;
  notifyFetchFn?: FetchLike;
  logger?: (msg: string) => void;
}

export interface CancelQueueResult {
  dryRun: boolean;
  cancelledIds: string[];
  queue: QueueFile;
}

/** A manual run with both inputs empty has nothing to cancel: a clear notice, not a red run. */
export const CANCEL_NO_INPUT_NOTICE =
  'Nothing to cancel: run "cancel_queue_item" again with an item "id" (see state/queue.json) or a "repo" name. No queue item was changed.';

export function cancelInputsMissing(id?: string, repo?: string): boolean {
  return !id?.trim() && !repo?.trim();
}

/**
 * Direct (wave-1) posts never become queue items, so the queue cannot see them. This reads them from
 * state/posted.json instead: one entry per (repo, platform) whose first success happened on `dateKey`
 * (local day in `timeZone`). Read-only, so it can never cause or repeat a post; it can only make the
 * daily cap slide a queue item later.
 * - Uses `postedAt[platform]`; records written before that field existed fall back to `announcedAt`
 *   (the first success time), so nothing has to be migrated.
 * - A (repo, platform) that already has a queue item done on that day is not counted twice.
 */
export function countStatePostsOnDay(
  state: PostedState,
  queueItems: readonly QueueItem[],
  dateKey: string,
  timeZone: string,
): PlatformName[] {
  const countedByQueue = new Set<string>();
  for (const item of queueItems) {
    if (item.status !== 'done' || !item.completedAt) continue;
    const ms = Date.parse(item.completedAt);
    if (Number.isFinite(ms) && getLocalDateTimeParts(ms, timeZone).dateKey === dateKey) {
      countedByQueue.add(`${item.repoId}:${item.platform}`);
    }
  }
  const out: PlatformName[] = [];
  for (const [repoId, record] of Object.entries(state)) {
    for (const [platformKey, status] of Object.entries(record.platforms ?? {})) {
      if (status !== 'ok') continue;
      const platform = platformKey as PlatformName;
      const at = record.postedAt?.[platform] ?? record.announcedAt;
      const ms = Date.parse(at);
      if (!Number.isFinite(ms) || getLocalDateTimeParts(ms, timeZone).dateKey !== dateKey) continue;
      if (countedByQueue.has(`${repoId}:${platform}`)) continue;
      out.push(platform);
    }
  }
  return out;
}

export async function cancelQueueItems(options: CancelQueueOptions): Promise<CancelQueueResult> {
  const env = options.env ?? process.env;
  const log = options.logger ?? ((m: string) => console.log(m));
  const targetId = options.id?.trim();
  const targetRepo = options.repo?.trim().toLowerCase();

  if (!targetId && !targetRepo) {
    throw new Error('cancel_queue_item requires either "id" or "repo" input.');
  }

  const queue = await loadQueue(options.queuePath);
  const nowIso = options.nowIso ?? new Date().toISOString();
  const cancelledIds: string[] = [];

  for (const item of queue.items) {
    if (item.status !== 'pending') continue;
    const idMatch = targetId ? item.id === targetId : false;
    const repoMatch = targetRepo
      ? item.repo.toLowerCase() === targetRepo ||
        item.fullName.toLowerCase() === targetRepo ||
        sanitizeRepoSlug(item.repo).toLowerCase() === sanitizeRepoSlug(targetRepo).toLowerCase()
      : false;
    if (idMatch || repoMatch) {
      cancelledIds.push(item.id);
      if (!options.dryRun) {
        item.status = 'cancelled';
        item.cancelledAt = nowIso;
        item.cancelledBy = options.cancelledBy ?? 'workflow_dispatch:cancel_queue_item';
      }
    }
  }

  if (!options.dryRun && cancelledIds.length > 0) {
    await saveQueue(options.queuePath, queue);
  }

  const targetDesc = [targetId ? `id=${targetId}` : null, targetRepo ? `repo=${targetRepo}` : null]
    .filter(Boolean)
    .join(', ');

  await notifyQueueCancelled(
    {
      cancelledIds,
      target: targetDesc,
      dryRun: options.dryRun,
      runUrl: buildGitHubActionsRunUrl(env),
    },
    { env, fetchFn: options.notifyFetchFn, logger: log },
  );

  log(
    `[queue:cancel]${options.dryRun ? ' [DRY_RUN]' : ''} Matched ${cancelledIds.length} pending item(s) for ${targetDesc}: ${cancelledIds.join(', ') || 'none'}.`,
  );

  return {
    dryRun: Boolean(options.dryRun),
    cancelledIds,
    queue,
  };
}

export async function verifyPlatformTokenBeforePublish(
  platform: PlatformName,
  env: NodeJS.ProcessEnv,
  options: { fetchFn?: FetchLike; now?: Date } = {},
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const now = options.now ?? new Date();

  if (platform === 'facebook' || platform === 'instagram') {
    const token = env.META_PAGE_TOKEN?.trim();
    if (!token) {
      return { ok: false, reason: 'META_PAGE_TOKEN is not configured.' };
    }
    if (platform === 'facebook' && !env.META_PAGE_ID?.trim()) {
      return { ok: false, reason: 'META_PAGE_ID is not configured.' };
    }
    if (platform === 'instagram' && !env.META_IG_USER_ID?.trim()) {
      return { ok: false, reason: 'META_IG_USER_ID is not configured.' };
    }

    const appId = env.META_APP_ID?.trim();
    const appSecret = env.META_APP_SECRET?.trim();
    if (appId && appSecret) {
      try {
        const data = await debugMetaToken({
          pageToken: token,
          appId,
          appSecret,
          version: getMetaGraphVersion(env),
          fetchFn: options.fetchFn,
        });
        const evaluation = evaluateMetaDebugToken(data, now);
        if (evaluation.status === 'invalid' || evaluation.status === 'expired') {
          return { ok: false, reason: `Meta token ${evaluation.status}: ${evaluation.reason}` };
        }
      } catch (error) {
        return {
          ok: false,
          reason: `Meta token validation failed: ${redactErrorMessage(error, env)}`,
        };
      }
    }
    return { ok: true };
  }

  if (platform === 'linkedin') {
    if (!env.LINKEDIN_ACCESS_TOKEN?.trim() || !env.LINKEDIN_PERSON_URN?.trim()) {
      return {
        ok: false,
        reason: 'LINKEDIN_ACCESS_TOKEN or LINKEDIN_PERSON_URN is not configured.',
      };
    }
    const expires = env.LINKEDIN_TOKEN_EXPIRES?.trim();
    if (expires) {
      const evaluation = evaluateTokenExpiry(expires, now);
      if (evaluation.status === 'expired' || evaluation.status === 'invalid') {
        return {
          ok: false,
          reason: `LinkedIn token ${evaluation.status} (${evaluation.expiresAt ?? 'invalid date'}). Re-run npm run auth:linkedin.`,
        };
      }
    }
    return { ok: true };
  }

  return { ok: true };
}

export async function checkMediaUrlReachable(
  url: string,
  fetchFn: FetchLike = fetch,
): Promise<{ ok: boolean; status?: number; reason?: string }> {
  // Same probe as the Wave-1 guard: HTTP 200, content type, and sha256 for content-addressed URLs
  const probe = await probeMediaUrl(url, fetchFn);
  if (probe.ok) return { ok: true, status: probe.status };
  return { ok: false, status: probe.status, reason: `${probe.reason ?? 'not ready'} for ${url}` };
}

export async function checkWave1PostStillExists(
  item: QueueItem,
  env: NodeJS.ProcessEnv,
  fetchFn: FetchLike = fetch,
): Promise<{ exists: boolean; reason?: string }> {
  const postUrl = item.wave1PostUrl?.trim();
  if (!postUrl) {
    return { exists: true };
  }

  // Meta Graph API check when token & recognizable numeric post ID are available
  if (
    (item.platform === 'facebook' || item.platform === 'instagram') &&
    env.META_PAGE_TOKEN?.trim()
  ) {
    const fbMatch = postUrl.match(/facebook\.com\/[^/]+\/(?:videos|posts)\/([^/?#]+)/i);
    const objectId = fbMatch?.[1];
    if (objectId && /^[0-9_]+$/.test(objectId)) {
      try {
        const version = getMetaGraphVersion(env);
        const checkUrl = `https://graph.facebook.com/${version}/${encodeURIComponent(objectId)}?fields=id`;
        const res = await fetchFn(checkUrl, {
          method: 'GET',
          headers: { Authorization: `Bearer ${env.META_PAGE_TOKEN.trim()}` },
        });
        if (res.status === 404) {
          return { exists: false, reason: `Wave-1 post ${objectId} returned HTTP 404 (deleted).` };
        }
        if (res.status === 400) {
          const text = await res.text().catch(() => '');
          if (/"code"\s*:\s*100\b|does not exist|deleted/i.test(text)) {
            return {
              exists: false,
              reason: `Wave-1 post ${objectId} no longer exists on ${item.platform}.`,
            };
          }
        }
      } catch {
        // Conservative on network hiccup: assume post exists
      }
      return { exists: true };
    }
  }

  // Generic HTTP HEAD check: only treat explicit 404/410 as confirmed deleted
  try {
    const res = await fetchFn(postUrl, { method: 'HEAD' });
    if (res.status === 404 || res.status === 410) {
      return { exists: false, reason: `Wave-1 post URL returned HTTP ${res.status} (deleted).` };
    }
  } catch {
    // Conservative on transient network error
  }
  return { exists: true };
}

function buildPayloadFromQueueItem(item: QueueItem, caption: string): PlatformPostPayload {
  const primaryLink =
    item.primaryLink || item.liveUrl || item.repoUrl || `https://github.com/${item.fullName}`;
  const repoUrl = item.repoUrl || `https://github.com/${item.fullName}`;
  const portraitUrl = item.portraitImageUrl ?? '';
  const landscapeUrl = item.landscapeImageUrl ?? portraitUrl;

  return {
    repoId: item.repoId,
    repoName: item.repo,
    fullName: item.fullName,
    repoUrl,
    liveUrl: item.liveUrl ?? null,
    primaryLink,
    text: caption,
    hashtags: item.hashtags ?? [],
    cardTitle: item.cardTitle ?? item.repo,
    cardTagline: item.cardTagline ?? '',
    portraitImagePath: item.portraitImagePath ?? `cards/${sanitizeRepoSlug(item.repo)}/portrait.jpg`,
    portraitImageUrl: portraitUrl,
    landscapeImagePath:
      item.landscapeImagePath ?? `cards/${sanitizeRepoSlug(item.repo)}/landscape.jpg`,
    landscapeImageUrl: landscapeUrl,
    ...(item.coverImageUrl ? { coverImageUrl: item.coverImageUrl } : {}),
    preferredFormat: item.format,
    ...(item.carouselSlideUrls && item.carouselSlideUrls.length >= 2
      ? {
          carouselSlides: item.carouselSlideUrls.map((url, idx) => ({
            filePath: `cards/${sanitizeRepoSlug(item.repo)}/carousel-${idx + 1}.jpg`,
            publicUrl: url,
            altText: `${item.cardTitle ?? item.repo} — Slide ${idx + 1}`,
          })),
        }
      : {}),
    ...(item.verticalVideoUrl
      ? {
          verticalVideo: {
            filePath:
              item.verticalVideoPath ??
              `media/${sanitizeRepoSlug(item.repo)}/${item.language}/vertical.mp4`,
            publicUrl: item.verticalVideoUrl,
            durationSec: item.verticalVideoDurationSec,
            bytes: item.verticalVideoBytes,
            width: 1080,
            height: 1920,
          },
        }
      : {}),
    ...(item.landscapeVideoUrl
      ? {
          landscapeVideo: {
            filePath:
              item.landscapeVideoPath ??
              `media/${sanitizeRepoSlug(item.repo)}/${item.language}/landscape.mp4`,
            publicUrl: item.landscapeVideoUrl,
            durationSec: item.landscapeVideoDurationSec,
            bytes: item.landscapeVideoBytes,
            width: 1920,
            height: 1080,
          },
        }
      : {}),
  };
}

export interface ProcessQueueOptions {
  /** Permanent skip list (default: brand/skip-repos.json + SKIP_REPOS) */
  skipRepos?: SkipRepoList;
  queuePath: string;
  statePath: string;
  briefsDir?: string;
  dryRun: boolean;
  nowIso?: string;
  requireAutopilotEnabled?: boolean;
  env?: NodeJS.ProcessEnv;
  platforms?: readonly PlatformPublisher[];
  fetchFn?: FetchLike;
  notifyFetchFn?: FetchLike;
  /** Decision 19: brand/link-strategy.json override (tests). */
  linkStrategyFile?: string;
  /** Decision 19: case-study HTTP 200 check override (tests; default: 3 tries with fetchFn). */
  caseStudyCheck?: CaseStudyChecker;
  /** Optional override for Wave-1 post existence check (used in tests) */
  checkWave1Exists?: (item: QueueItem) => Promise<{ exists: boolean; reason?: string }>;
  /** Optional override for caption regeneration on high similarity */
  regenerateCaption?: (item: QueueItem) => Promise<{ caption: string; hook?: string }>;
  similarityThreshold?: number;
  rng?: () => number;
  logger?: (msg: string) => void;
  /** Override for the state-push lock (tests). Default: open `state-push-failed` Issue check. */
  checkStateLock?: () => Promise<StatePushLock>;
  /** Live Facebook/Instagram posts check the account for the same caption first (CLI: on). */
  platformDuplicateGuard?: boolean;
  platformDuplicateFetchFn?: FetchLike;
}

export interface QueueItemExecution {
  id: string;
  repo: string;
  platform: PlatformName;
  language: VariantLang;
  action:
    | 'posted'
    | 'dry-run'
    | 'already-posted'
    | 'skipped'
    | 'slid-daily-cap'
    | 'retry-scheduled'
    | 'failed'
    | 'disabled';
  detail: string;
  postUrl?: string;
}

export interface ProcessQueueResult {
  dryRun: boolean;
  killSwitchBlocked: boolean;
  /** True when an open `state-push-failed` Issue paused publishing (nothing was processed). */
  statePushLocked?: boolean;
  preAlertsSent: string[];
  executions: QueueItemExecution[];
  queueUpdated: boolean;
  stateUpdated: boolean;
  hasFailures: boolean;
}

/**
 * Processes `state/queue.json`:
 * 1. Honors `AUTOPILOT_ENABLED` kill switch (exits cleanly when disabled).
 * 2. Sends ~1h pre-post Telegram warning with `cancel_queue_item` instructions (once per item).
 * 3. Publishes due items oldest-first enforcing `MAX_POSTS_PER_PLATFORM_PER_DAY` across ALL repos,
 *    idempotency against `state/posted.json`, Wave-1 failure/deletion auto-skip, anti-duplicate
 *    caption similarity guard, pre-publish token & media URL verification, and up to 3 retries with backoff.
 */
export async function processQueue(options: ProcessQueueOptions): Promise<ProcessQueueResult> {
  const env = options.env ?? process.env;
  const log = options.logger ?? ((m: string) => console.log(m));
  const platforms = options.platforms ?? ALL_PLATFORMS;
  const fetchFn = options.fetchFn ?? fetch;
  // Decision 19: case-study links are checked (HTTP 200) just before posting and dropped if dead.
  let linkStrategy = DEFAULT_LINK_STRATEGY;
  try {
    linkStrategy = loadLinkStrategy(options.linkStrategyFile);
  } catch (error) {
    log(`[case-study] ${redactErrorMessage(error)}; using the default case-study URL for the link check.`);
  }
  const caseStudyChecks = new Map<string, ReturnType<typeof checkCaseStudyUrl>>();
  const nowIso = options.nowIso ?? new Date().toISOString();
  const nowMs = Date.parse(nowIso);
  const runUrl = buildGitHubActionsRunUrl(env);

  if (options.requireAutopilotEnabled && !isAutopilotEnabled(env)) {
    log(
      `[queue] Kill switch active: AUTOPILOT_ENABLED is "${env.AUTOPILOT_ENABLED ?? '<unset>'}" (must be "true"). Skipping queue processing cleanly.`,
    );
    return {
      dryRun: options.dryRun,
      killSwitchBlocked: true,
      preAlertsSent: [],
      executions: [],
      queueUpdated: false,
      stateUpdated: false,
      hasFailures: false,
    };
  }

  // A previous run published but could not push its records: never risk posting it twice.
  if (!options.dryRun) {
    const lock = await (options.checkStateLock ?? (() => checkStatePushLock({ env, fetchFn: options.fetchFn })))();
    if (lock.locked) {
      log(`[queue] Publishing paused: ${lock.reason}${lock.issueUrl ? ` (${lock.issueUrl})` : ''}. Nothing processed.`);
      return {
        dryRun: options.dryRun,
        killSwitchBlocked: false,
        statePushLocked: true,
        preAlertsSent: [],
        executions: [],
        queueUpdated: false,
        stateUpdated: false,
        hasFailures: false,
      };
    }
  }

  const timeZone = validateTimeZone(getPostingTimeZoneEnv(env));
  const window = parsePostingWindow(getPostingWindowLocalEnv(env));
  const dailyCap = parseMaxPostsPerPlatformPerDay(getMaxPostsPerPlatformPerDayEnv(env));
  const preAlertLeadMs = getQueuePreAlertMinutes(env) * 60_000;

  const queue = await loadQueue(options.queuePath);
  let postedState: PostedState = await loadState(options.statePath);
  const platformByName = new Map<PlatformName, PlatformPublisher>(
    platforms
      .map((unguarded) =>
        // Never publish a caption that contains a writer note (blocked = recorded as a failure).
        withInstructionCaptionGuard(unguarded, {
          onBlocked: async (hits) => {
            await sendTelegramMessage(
              `[social-autopilot] Caption blocked (${unguarded.name}, queue): instruction-style phrasing, nothing was posted. ${formatInstructionHits(hits)}`,
              { env, fetchFn: options.notifyFetchFn, logger: log },
            ).catch(() => undefined);
          },
        }),
      )
      .map((p) => [
      p.name,
      options.platformDuplicateGuard
        ? withPlatformDuplicateGuard(p, {
            fetchFn: options.platformDuplicateFetchFn,
            onDuplicate: async (r) => {
              await sendTelegramMessage(
                `[social-autopilot] Duplicate prevented (${p.name}): ${r.reason}. Recorded as posted; nothing new was published.`,
                { env, fetchFn: options.notifyFetchFn, logger: log },
              );
            },
          })
        : p,
    ]),
  );

  const preAlertsSent: string[] = [];
  const executions: QueueItemExecution[] = [];
  const skipRepos = options.skipRepos ?? loadSkipRepos({ env });
  const skippedIds = new Set<string>();
  for (const item of queue.items) {
    if (item.status === 'pending' && isRepoSkipped(skipRepos, item.repo)) {
      skippedIds.add(item.id);
      log(formatSkipLog(`queue item ${item.id} (${item.platform}:${item.language})`, item.repo, skipRepos));
      executions.push({
        id: item.id,
        repo: item.repo,
        platform: item.platform,
        language: item.language,
        action: 'skipped',
        detail: 'repo is on the permanent skip list (brand/skip-repos.json / SKIP_REPOS)',
      });
    }
  }
  let queueDirty = false;
  let stateDirty = false;
  let hasFailures = false;

  // 1. Send ~1-hour pre-post Telegram warnings for upcoming pending items
  for (const item of queue.items) {
    if (item.status !== 'pending' || item.preAlertSentAt || skippedIds.has(item.id)) continue;
    const dueMs = Date.parse(item.dueAt);
    if (!Number.isFinite(dueMs)) continue;
    const untilDueMs = dueMs - nowMs;
    if (untilDueMs > 0 && untilDueMs <= preAlertLeadMs) {
      const minutesUntilDue = untilDueMs / 60_000;
      if (options.dryRun) {
        log(
          `[DRY_RUN][queue:pre-alert] Would send Telegram pre-alert for "${item.id}" (${item.platform}:${item.language}) due in ~${Math.round(minutesUntilDue)}m (${formatLocalDateTime(item.dueAt, timeZone)}).`,
        );
      } else {
        await notifyQueuePreAlert(
          {
            id: item.id,
            repo: item.repo,
            platform: item.platform,
            language: item.language,
            format: item.format,
            dueAt: item.dueAt,
            minutesUntilDue,
            timeZone,
            hook: item.hook,
            captionSnippet: item.caption,
            runUrl,
          },
          { env, fetchFn: options.notifyFetchFn, logger: log },
        );
        item.preAlertSentAt = nowIso;
        queueDirty = true;
      }
      preAlertsSent.push(item.id);
    }
  }

  // 1b. One-time alert for items more than 45 min past due (scheduled runs late or item blocked).
  //     Items the waiter already alerted (QUEUE_OVERDUE_ALERTED_IDS) are only recorded, not re-sent.
  const alertedByWaiter = parseAlertedIds(env.QUEUE_OVERDUE_ALERTED_IDS);
  for (const { item: overdue, minutesLate } of findOverdueItems(
    queue.items.filter((i) => !skippedIds.has(i.id)),
    nowMs,
  )) {
    const item = queue.items.find((i) => i.id === overdue.id);
    if (!item) continue;
    if (options.dryRun) {
      log(`[DRY_RUN][queue:overdue] Would alert: "${item.id}" is ${minutesLate} min past due.`);
      continue;
    }
    if (!alertedByWaiter.has(item.id)) {
      await sendTelegramMessage(formatQueueOverdueMessage(item, minutesLate, runUrl), {
        env,
        fetchFn: options.notifyFetchFn,
        logger: log,
      });
    }
    item.overdueAlertedAt = nowIso;
    queueDirty = true;
  }

  // Count already-published posts on today's local date in `timeZone` across ALL repos (for daily cap)
  // (queue items done today, plus direct wave-1 posts recorded in state/posted.json)
  const todayLocal = getLocalDateTimeParts(nowMs, timeZone);
  const publishedTodayCount = new Map<PlatformName, number>();
  const bumpToday = (p: PlatformName) =>
    publishedTodayCount.set(p, (publishedTodayCount.get(p) ?? 0) + 1);
  const getTodayCount = (p: PlatformName) => publishedTodayCount.get(p) ?? 0;

  for (const item of queue.items) {
    if (item.status === 'done' && item.completedAt) {
      const cMs = Date.parse(item.completedAt);
      if (Number.isFinite(cMs) && getLocalDateTimeParts(cMs, timeZone).dateKey === todayLocal.dateKey) {
        bumpToday(item.platform);
      }
    }
  }
  for (const platform of countStatePostsOnDay(postedState, queue.items, todayLocal.dateKey, timeZone)) {
    bumpToday(platform);
  }

  // 2. Collect due pending items oldest-first
  const dueItems = queue.items
    .filter((item) => {
      if (item.status !== 'pending' || skippedIds.has(item.id)) return false;
      const dueMs = Date.parse(item.dueAt);
      if (!Number.isFinite(dueMs) || dueMs > nowMs) return false;
      if (item.nextRetryAt) {
        const retryMs = Date.parse(item.nextRetryAt);
        if (Number.isFinite(retryMs) && retryMs > nowMs) return false;
      }
      return true;
    })
    .sort((a, b) => {
      const cDiff = Date.parse(a.createdAt) - Date.parse(b.createdAt);
      if (Number.isFinite(cDiff) && cDiff !== 0) return cDiff;
      return Date.parse(a.dueAt) - Date.parse(b.dueAt);
    });

  for (const item of dueItems) {
    const publisher = platformByName.get(item.platform);
    if (!publisher || !publisher.isEnabled(env)) {
      executions.push({
        id: item.id,
        repo: item.repo,
        platform: item.platform,
        language: item.language,
        action: 'disabled',
        detail: publisher ? `${publisher.envFlag} is not set to "true"` : 'unknown platform',
      });
      continue;
    }

    const existingRecord = postedState[String(item.repoId)];

    // 2a. Idempotency: NEVER publish an item twice (per repo+platform+language+format)
    if (
      isPlatformVariantSucceeded(existingRecord, item.platform, item.language) ||
      isPlatformFormatSucceeded(existingRecord, item.platform, item.format, item.language)
    ) {
      log(
        `[IDEMPOTENT][queue] Skipping "${item.id}" — ${item.repo} ${item.platform}:${item.language} already recorded ok in state/posted.json.`,
      );
      if (!options.dryRun) {
        item.status = 'done';
        item.completedAt = item.completedAt ?? nowIso;
        queueDirty = true;
      }
      executions.push({
        id: item.id,
        repo: item.repo,
        platform: item.platform,
        language: item.language,
        action: 'already-posted',
        detail: 'already recorded as ok in state/posted.json',
      });
      continue;
    }

    // 2a'. Phase E1 backlog items and staggered waves.
    if (item.source === 'backlog' && !isBacklogEnabled(env)) {
      executions.push({
        id: item.id,
        repo: item.repo,
        platform: item.platform,
        language: item.language,
        action: 'disabled',
        detail: 'backlog item: BACKLOG_ENABLED is not "true"; left pending, nothing posted',
      });
      continue;
    }
    const waitReason =
      item.source === 'backlog' && newRepoAnnouncedOnLocalDay(postedState, nowMs, timeZone)
        ? 'a new repo was announced today; backlog posts never share its day'
        : item.wave >= 2 &&
            queue.items.some(
              (o) =>
                o.id !== item.id &&
                o.status === 'pending' &&
                o.repoId === item.repoId &&
                o.platform === item.platform &&
                o.wave < item.wave,
            )
          ? `wave ${item.wave} waits until the earlier wave on ${item.platform} is published`
          : null;
    if (waitReason) {
      const nextDay = addCalendarDays(todayLocal.year, todayLocal.month, todayLocal.day, 1);
      const targetMin = window.startMinutes + Math.floor(Math.max(0, Math.min(0.999999, (options.rng ?? Math.random)())) * 15);
      const nextUtcIso = new Date(
        localDateTimeToUtcMs(nextDay.year, nextDay.month, nextDay.day, Math.floor(targetMin / 60), targetMin % 60, timeZone),
      ).toISOString();
      if (!options.dryRun) {
        item.dueAt = nextUtcIso;
        item.preAlertSentAt = undefined;
        queueDirty = true;
      }
      executions.push({
        id: item.id,
        repo: item.repo,
        platform: item.platform,
        language: item.language,
        action: 'slid-daily-cap',
        detail: `${waitReason}; moved to ${formatLocalDateTime(nextUtcIso, timeZone)}`,
      });
      continue;
    }

    // 2b. Daily cap across ALL repos: slide excess items to next day in Asia/Karachi window
    if (getTodayCount(item.platform) >= dailyCap) {
      const nextDay = addCalendarDays(todayLocal.year, todayLocal.month, todayLocal.day, 1);
      const rngVal = Math.max(0, Math.min(0.999999, (options.rng ?? Math.random)()));
      const jitter = Math.floor(rngVal * 15);
      const targetMin = Math.min(window.endMinutes - 1, window.startMinutes + jitter);
      const nextUtcIso = new Date(
        localDateTimeToUtcMs(
          nextDay.year,
          nextDay.month,
          nextDay.day,
          Math.floor(targetMin / 60),
          targetMin % 60,
          timeZone,
        ),
      ).toISOString();
      if (!options.dryRun) {
        item.dueAt = nextUtcIso;
        item.preAlertSentAt = undefined;
        queueDirty = true;
      }
      executions.push({
        id: item.id,
        repo: item.repo,
        platform: item.platform,
        language: item.language,
        action: 'slid-daily-cap',
        detail: `daily cap (${dailyCap}/day) reached for ${item.platform}; slid to ${formatLocalDateTime(nextUtcIso, timeZone)}`,
      });
      continue;
    }

    // 2c. Auto-skip if Wave-1 failed on this platform
    if (item.wave >= 2 && item.wave1Language) {
      const wave1Ok = isPlatformVariantSucceeded(existingRecord, item.platform, item.wave1Language);
      if (!wave1Ok) {
        const reason = `Wave-1 post (${item.platform}:${item.wave1Language}) did not succeed in state/posted.json`;
        if (!options.dryRun) {
          item.status = 'skipped';
          item.skipReason = reason;
          queueDirty = true;
          await notifyQueueMediaOrTokenAlert(
            {
              id: item.id,
              repo: item.repo,
              platform: item.platform,
              language: item.language,
              kind: 'wave1-failed',
              detail: reason,
              runUrl,
            },
            { env, fetchFn: options.notifyFetchFn, logger: log },
          );
        }
        executions.push({
          id: item.id,
          repo: item.repo,
          platform: item.platform,
          language: item.language,
          action: 'skipped',
          detail: reason,
        });
        continue;
      }

      // 2d. Auto-skip if Wave-1 post was deleted
      const wave1Check = options.checkWave1Exists
        ? await options.checkWave1Exists(item)
        : await checkWave1PostStillExists(item, env, fetchFn);
      if (!wave1Check.exists) {
        const reason = wave1Check.reason ?? `Wave-1 post was deleted on ${item.platform}`;
        if (!options.dryRun) {
          item.status = 'skipped';
          item.skipReason = reason;
          queueDirty = true;
          await notifyQueueMediaOrTokenAlert(
            {
              id: item.id,
              repo: item.repo,
              platform: item.platform,
              language: item.language,
              kind: 'wave1-deleted',
              detail: reason,
              runUrl,
            },
            { env, fetchFn: options.notifyFetchFn, logger: log },
          );
        }
        executions.push({
          id: item.id,
          repo: item.repo,
          platform: item.platform,
          language: item.language,
          action: 'skipped',
          detail: reason,
        });
        continue;
      }
    }

    // 2e. Anti-duplicate caption similarity check (regenerate ONCE, then block + Telegram alert)
    const baseCaption = item.caption?.trim() || `${item.cardTitle ?? item.repo} — ${item.primaryLink ?? ''}`.trim();
    const simResult = await enforceCaptionSimilarityGuard({
      wave1Caption: item.wave1Caption,
      candidateCaption: baseCaption,
      candidateHook: item.hook,
      threshold: options.similarityThreshold ?? DEFAULT_CAPTION_SIMILARITY_THRESHOLD,
      regenerateOnce: async () => {
        if (options.regenerateCaption) {
          return options.regenerateCaption(item);
        }
        const cachedBrief = await loadCachedBrief(
          item.repo,
          options.briefsDir ?? getBriefsDir(env),
        ).catch(() => null);
        const repoUrl = item.repoUrl ?? `https://github.com/${item.fullName}`;
        const links = resolveProjectLinks({
          repoName: item.repo,
          liveUrl: item.liveUrl,
          repoUrl,
          overrides: cachedBrief,
          strategy: linkStrategy,
        });
        const regenerated = buildDistinctSecondWaveCaption(
          {
            repoName: item.repo,
            cardTitle: item.cardTitle ?? item.repo,
            cardTagline: item.cardTagline ?? item.repo,
            primaryLink: item.primaryLink ?? item.liveUrl ?? links.sourceUrl,
            repoUrl: links.sourceUrl,
            platform: item.platform,
            language: item.language,
            hashtags: item.hashtags ?? [],
            brief: cachedBrief?.brief,
          },
          2,
        );
        return {
          ...regenerated,
          caption: applyLinkStrategy(regenerated.caption, {
            platform: item.platform,
            wave: item.wave === 1 ? 1 : 2,
            lang: item.language,
            links,
          }),
        };
      },
    });

    if (!simResult.allowed) {
      const reason = simResult.blockReason ?? 'Blocked duplicate second-wave caption';
      if (!options.dryRun) {
        item.status = 'skipped';
        item.skipReason = reason;
        queueDirty = true;
        await notifyDuplicateCaptionBlocked(
          {
            repoFullName: item.fullName,
            platform: item.platform,
            language: item.language,
            initialScore: simResult.initialSimilarity.score,
            finalScore: simResult.finalSimilarity.score,
            threshold: simResult.finalSimilarity.threshold,
            runUrl,
          },
          { env, fetchFn: options.notifyFetchFn, logger: log },
        );
      }
      executions.push({
        id: item.id,
        repo: item.repo,
        platform: item.platform,
        language: item.language,
        action: 'skipped',
        detail: reason,
      });
      continue;
    }

    const finalCaption = simResult.caption;
    if (simResult.regenerated && !options.dryRun) {
      item.caption = finalCaption;
      if (simResult.hook) item.hook = simResult.hook;
      queueDirty = true;
    }

    // 2f. Pre-publish token validity & hosted media URL checks (in live mode)
    const payload = buildPayloadFromQueueItem(item, finalCaption);
    payload.onFallback = async (fallbackEvent) => {
      if (!options.dryRun) {
        await notifyFormatFallback(
          {
            repoFullName: item.fullName,
            platform: fallbackEvent.platform,
            fromFormat: `${fallbackEvent.fromFormat}:${item.language}`,
            toFormat: `${fallbackEvent.toFormat}:${item.language}`,
            reason: fallbackEvent.reason,
            runUrl,
          },
          { env, fetchFn: options.notifyFetchFn, logger: log },
        );
      }
    };

    try {
      if (!options.dryRun) {
        const tokenCheck = await verifyPlatformTokenBeforePublish(item.platform, env, {
          fetchFn,
          now: new Date(nowMs),
        });
        if (!tokenCheck.ok) {
          await notifyQueueMediaOrTokenAlert(
            {
              id: item.id,
              repo: item.repo,
              platform: item.platform,
              language: item.language,
              kind: 'token',
              detail: tokenCheck.reason,
              runUrl,
            },
            { env, fetchFn: options.notifyFetchFn, logger: log },
          );
          throw new Error(tokenCheck.reason);
        }

        // Re-verify preferred video URL -> strip & fall back to carousel/card if missing
        const videoRef =
          item.platform === 'instagram' || item.platform === 'youtube'
            ? payload.verticalVideo
            : payload.landscapeVideo ?? payload.verticalVideo;
        if (videoRef?.publicUrl) {
          const check = await checkMediaUrlReachable(videoRef.publicUrl, fetchFn);
          if (!check.ok) {
            payload.verticalVideo = undefined;
            payload.landscapeVideo = undefined;
            if (payload.preferredFormat === 'video') {
              payload.preferredFormat =
                payload.carouselSlides && payload.carouselSlides.length >= 2 ? 'carousel' : 'image';
            }
            await notifyQueueMediaOrTokenAlert(
              {
                id: item.id,
                repo: item.repo,
                platform: item.platform,
                language: item.language,
                kind: 'media',
                detail: `Video URL unreachable (${check.reason}); falling back to ${payload.preferredFormat}.`,
                runUrl,
              },
              { env, fetchFn: options.notifyFetchFn, logger: log },
            );
          }
        }

        // Re-verify cover URL -> drop cover if missing
        if (payload.coverImageUrl) {
          const coverCheck = await checkMediaUrlReachable(payload.coverImageUrl, fetchFn);
          if (!coverCheck.ok) {
            payload.coverImageUrl = undefined;
            await notifyQueueMediaOrTokenAlert(
              {
                id: item.id,
                repo: item.repo,
                platform: item.platform,
                language: item.language,
                kind: 'media',
                detail: `Cover image URL unreachable (${coverCheck.reason}); continuing without custom cover_url.`,
                runUrl,
              },
              { env, fetchFn: options.notifyFetchFn, logger: log },
            );
          }
        }

        // Decision 19: a case-study link that does not return HTTP 200 is dropped (live/source link stays).
        const safe = await applyCaseStudyFailSafe(payload.text, {
          caseStudyBaseUrl: linkStrategy.caseStudyBaseUrl,
          check: options.caseStudyCheck ?? ((url) => checkCaseStudyUrl(url, { fetchFn })),
          cache: caseStudyChecks,
        });
        if (safe.dropped) {
          payload.text = safe.text;
          log(`[case-study][${item.platform}:${item.language}] ${safe.dropped.url} did not return 200; link dropped.`);
          await sendTelegramMessage(
            formatCaseStudyDroppedMessage({
              repoFullName: item.fullName,
              platform: item.platform,
              lang: item.language,
              wave: item.wave ?? 2,
              url: safe.dropped.url,
              result: safe.dropped.result,
              runUrl,
            }),
            { env, fetchFn: options.notifyFetchFn, logger: log },
          );
        }

        // Re-verify carousel slides if video is unavailable -> drop carousel to single image if any slide is 404
        if (!payload.verticalVideo && !payload.landscapeVideo && payload.carouselSlides?.length) {
          const slideChecks = await Promise.all(
            payload.carouselSlides.map((s) => checkMediaUrlReachable(s.publicUrl, fetchFn)),
          );
          if (slideChecks.some((c) => !c.ok)) {
            payload.carouselSlides = undefined;
            payload.preferredFormat = 'image';
            await notifyQueueMediaOrTokenAlert(
              {
                id: item.id,
                repo: item.repo,
                platform: item.platform,
                language: item.language,
                kind: 'media',
                detail: `One or more carousel slide URLs were unreachable; falling back to single card image.`,
                runUrl,
              },
              { env, fetchFn: options.notifyFetchFn, logger: log },
            );
          }
        }

        // Re-verify fallback image URL when neither video nor carousel remains
        if (!payload.verticalVideo && !payload.landscapeVideo && !payload.carouselSlides?.length) {
          const cardUrl =
            item.platform === 'instagram' ? payload.portraitImageUrl : payload.landscapeImageUrl;
          if (cardUrl) {
            const cardCheck = await checkMediaUrlReachable(cardUrl, fetchFn);
            if (!cardCheck.ok) {
              await notifyQueueMediaOrTokenAlert(
                {
                  id: item.id,
                  repo: item.repo,
                  platform: item.platform,
                  language: item.language,
                  kind: 'media',
                  detail: `Fallback card URL unreachable (${cardCheck.reason}); cannot publish.`,
                  runUrl,
                },
                { env, fetchFn: options.notifyFetchFn, logger: log },
              );
              throw new Error(`Hosted fallback card URL unreachable (${cardCheck.reason})`);
            }
          }
        }
      }

      const outcome = await publisher.publish(payload, {
        dryRun: options.dryRun,
        env,
        logger: log,
      });

      if (outcome.status === 'skipped') {
        executions.push({
          id: item.id,
          repo: item.repo,
          platform: item.platform,
          language: item.language,
          action: 'disabled',
          detail: outcome.reason,
        });
        continue;
      }

      if (options.dryRun || outcome.dryRun) {
        bumpToday(item.platform);
        executions.push({
          id: item.id,
          repo: item.repo,
          platform: item.platform,
          language: item.language,
          action: 'dry-run',
          detail: outcome.detail,
        });
        continue;
      }

      const publishedFormat: PostMediaFormat = outcome.format ?? item.format;
      const attemptedStatuses: PlatformStatuses = { [item.platform]: 'ok' };
      const formatMap: FormatStatusMap = {
        [formatVariantKey(publishedFormat, item.language)]: 'ok',
      };
      if (outcome.fallbackFrom) {
        formatMap[formatVariantKey(outcome.fallbackFrom.format, item.language)] = `failed: ${redactText(
          outcome.fallbackFrom.reason,
          env,
        ).slice(0, 200)}`;
      }
      const attemptedFormats: PlatformFormatStatuses = { [item.platform]: formatMap };

      postedState = mergePublishResultsIntoState(
        postedState,
        item.repoId,
        item.repo,
        attemptedStatuses,
        nowIso,
        env,
        attemptedFormats,
        { complete: [{ platform: item.platform, lang: item.language }] },
      );
      stateDirty = true;

      item.status = 'done';
      item.attempts += 1;
      item.completedAt = nowIso;
      item.postUrl = outcome.postUrl;
      item.lastError = undefined;
      item.nextRetryAt = undefined;
      queueDirty = true;
      bumpToday(item.platform);

      executions.push({
        id: item.id,
        repo: item.repo,
        platform: item.platform,
        language: item.language,
        action: 'posted',
        detail: outcome.detail,
        postUrl: outcome.postUrl,
      });

      await notifyPublished(
        {
          repoFullName: item.fullName,
          dryRun: false,
          results: [
            {
              platform: item.platform,
              lang: item.language,
              action: 'posted',
              detail: `${outcome.detail} [queue:${item.id}]`,
              postUrl: outcome.postUrl,
            },
          ],
          runUrl,
        },
        { env, fetchFn: options.notifyFetchFn, logger: log },
      );
    } catch (error) {
      const reason = redactErrorMessage(error, env).replace(/\s+/g, ' ').trim().slice(0, 240);
      hasFailures = true;

      if (options.dryRun) {
        executions.push({
          id: item.id,
          repo: item.repo,
          platform: item.platform,
          language: item.language,
          action: 'failed',
          detail: reason,
        });
        continue;
      }

      item.attempts += 1;
      item.lastError = reason;
      queueDirty = true;

      if (item.attempts >= MAX_QUEUE_ATTEMPTS) {
        item.status = 'failed';
        item.nextRetryAt = undefined;
        executions.push({
          id: item.id,
          repo: item.repo,
          platform: item.platform,
          language: item.language,
          action: 'failed',
          detail: `failed permanently after ${item.attempts}/${MAX_QUEUE_ATTEMPTS} attempts: ${reason}`,
        });
        await notifyFailed(
          {
            workflow: env.GITHUB_WORKFLOW?.trim() || 'Publish Scheduled Queue',
            job: env.GITHUB_JOB?.trim() || 'process-queue',
            reason: `[queue:${item.id}] ${item.repo} ${item.platform}:${item.language} permanently failed after ${item.attempts} attempts: ${reason}`,
            runUrl,
          },
          { env, fetchFn: options.notifyFetchFn, logger: log },
        );
      } else {
        const backoffMin = getRetryBackoffMinutes(item.attempts);
        item.nextRetryAt = new Date(nowMs + backoffMin * 60_000).toISOString();
        executions.push({
          id: item.id,
          repo: item.repo,
          platform: item.platform,
          language: item.language,
          action: 'retry-scheduled',
          detail: `attempt ${item.attempts}/${MAX_QUEUE_ATTEMPTS} failed (${reason}); retry after ${item.nextRetryAt}`,
        });
      }
    }
  }

  if (!options.dryRun) {
    if (stateDirty) {
      await saveState(options.statePath, postedState);
    }
    if (queueDirty) {
      await saveQueue(options.queuePath, queue);
    }
  }

  return {
    dryRun: options.dryRun,
    killSwitchBlocked: false,
    preAlertsSent,
    executions,
    queueUpdated: !options.dryRun && queueDirty,
    stateUpdated: !options.dryRun && stateDirty,
    hasFailures,
  };
}

export function formatQueueStatusTable(
  queue: QueueFile,
  options: { timeZone?: string; includeAll?: boolean } = {},
): string {
  const tz = validateTimeZone(options.timeZone ?? DEFAULT_POSTING_TIMEZONE);
  const items = options.includeAll
    ? queue.items
    : queue.items.filter((i) => i.status === 'pending' || i.status === 'failed');

  if (items.length === 0) {
    return `No ${options.includeAll ? '' : 'upcoming/pending '}queued items in state/queue.json (TZ: ${tz}).\n`;
  }

  const lines: string[] = [
    `Scheduled Queue (${items.length} item(s), local TZ: ${tz}):`,
    '',
    'ID | Repo | Platform | Lang | Format | Status | Attempts | Due (Asia/Karachi) | Due (UTC) | Pre-Alert',
    '--- | --- | --- | --- | --- | --- | --- | --- | --- | ---',
  ];

  for (const item of items) {
    const localDue = formatLocalDateTime(item.dueAt, tz);
    const alertState = item.preAlertSentAt ? 'sent' : 'pending';
    lines.push(
      `${item.id} | ${item.repo} | ${item.platform} | ${item.language} | ${item.format} | ${item.status} | ${item.attempts}/${MAX_QUEUE_ATTEMPTS} | ${localDue} | ${item.dueAt} | ${alertState}`,
    );
  }
  return `${lines.join('\n')}\n`;
}

function isErrnoException(error: unknown): error is NodeJS.ErrnoException {
  return typeof error === 'object' && error !== null && 'code' in error;
}
