import { getAiVoiceoverDisclosure } from '../disclosure.js';

import type { FetchLike } from '../github.js';
import { fitInstagramCaption, INSTAGRAM_CAPTION_MAX } from './instagram-caption.js';
import { redactErrorMessage } from '../redact.js';
import {
  buildMetaGraphUrl,
  formatMetaGraphError,
  getMetaGraphVersion,
} from './meta-shared.js';
import { withHttpRetry } from './http-retry.js';
import {
  isPlatformFlagEnabled,
  type CarouselSlideAsset,
  type PlatformPostPayload,
  type PlatformPublishOptions,
  type PlatformPublishOutcome,
  type PlatformPublisher,
  type PostMediaFormat,
  type VideoAssetRef,
} from './types.js';

export { INSTAGRAM_CAPTION_MAX } from './instagram-caption.js';

export const INSTAGRAM_ENV_FLAG = 'ENABLE_INSTAGRAM';
export const INSTAGRAM_POLL_TIMEOUT_MS = 60_000;
export const INSTAGRAM_POLL_INTERVAL_MS = 3_000;
/** Meta: "We recommend querying a container's status once per minute, for no more than 5 minutes." */
export const INSTAGRAM_REEL_POLL_TIMEOUT_MS = 300_000;
export const INSTAGRAM_REEL_POLL_INTERVAL_MS = 15_000;
/** Delay before the single retry of a transient Meta error (2207003, 2207032, 2207053, 9007, 2207008). */
export const INSTAGRAM_TRANSIENT_RETRY_DELAY_MS = 30_000;

/** Meta error subcodes/codes that Meta documents as "retry" (IG Graph API error-codes reference). */
const RETRYABLE_CREATE_SUBCODES = new Set(['2207003', '2207032', '2207053']);
const RETRYABLE_PUBLISH_SUBCODES = new Set(['2207027', '2207008']);
const RETRYABLE_PUBLISH_CODES = new Set(['9007']);

/**
 * The media_publish call may have succeeded on Meta's side even though we got no clean answer
 * (network error, timeout, HTTP 5xx). Falling back to another format would risk a duplicate post,
 * so the publisher stops instead.
 */
export class InstagramPublishUncertainError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InstagramPublishUncertainError';
  }
}

export function parseMetaErrorCodes(error: unknown): {
  code?: string;
  subcode?: string;
} {
  const msg = error instanceof Error ? error.message : String(error);
  const m = /code=(-?\d+), subcode=([\w-]+)/.exec(msg);
  return m ? { code: m[1], subcode: m[2] } : {};
}

export interface InstagramCtx {
  version: string;
  igUserId: string;
  pageToken: string;
  fetchFn: FetchLike;
  env: NodeJS.ProcessEnv;
  pollIntervalMs: number;
  timeoutMs: number;
  reelPollIntervalMs: number;
  reelTimeoutMs: number;
  sleepFn: (ms: number) => Promise<void>;
  nowFn: () => number;
  log: (message: string) => void;
  retryDelayMs: number;
}

interface RetryCtx {
  sleepFn: (ms: number) => Promise<void>;
  log: (message: string) => void;
  retryDelayMs: number;
}

/**
 * Current Instagram Reels API & Reels Tab limits (Meta Graph API):
 * - Duration: 3s minimum (5s recommended for Reels tab) to 90s max for Reels tab eligibility
 *   (API accepts up to 15 min, but >90s does not surface natively in the Reels tab).
 * - File size: 300 MB max (GitHub Pages hosting also enforces <= 100 MB per file).
 * - Container: MP4/MOV, H.264, AAC <= 48 kHz, faststart moov atom, 9:16 recommended.
 */
export const INSTAGRAM_REEL_LIMITS = {
  minDurationSec: 3,
  recommendedMinDurationSec: 5,
  maxReelsTabDurationSec: 90,
  maxFileBytes: 300 * 1024 * 1024, // 300 MB
} as const;

export const INSTAGRAM_CAROUSEL_LIMITS = {
  minItems: 2,
  maxItems: 10,
} as const;

export interface InstagramPublishDeps extends PlatformPublishOptions {
  fetchFn?: FetchLike;
  pollIntervalMs?: number;
  timeoutMs?: number;
  reelTimeoutMs?: number;
  reelPollIntervalMs?: number;
  retryDelayMs?: number;
  sleepFn?: (ms: number) => Promise<void>;
  nowFn?: () => number;
}

interface ContainerCreateResponse {
  id?: string;
}

interface ContainerStatusResponse {
  id?: string;
  status_code?: string;
  status?: string;
}

interface MediaPublishResponse {
  id?: string;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isValidPublicJpegUrl(url: string): boolean {
  const lower = url.trim().toLowerCase();
  return /^https?:\/\//i.test(lower) && (lower.endsWith('.jpg') || lower.endsWith('.jpeg'));
}

/**
 * True when container creation failed because of the `is_ai_generated` parameter (unknown or
 * invalid parameter). Any other error is a real failure and is not retried here.
 */
export function isAiLabelRejection(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error);
  if (/is_ai_generated/i.test(msg)) return true;
  const { code } = parseMetaErrorCodes(error);
  return code === '100' && /param/i.test(msg);
}

export function validateInstagramReelAsset(video: VideoAssetRef): void {
  if (!/^https?:\/\//i.test(video.publicUrl.trim())) {
    throw new Error(
      `Instagram Reels requires a public HTTP(S) video_url, got "${video.publicUrl}".`,
    );
  }
  if (
    video.durationSec !== undefined &&
    (video.durationSec < INSTAGRAM_REEL_LIMITS.minDurationSec ||
      video.durationSec > INSTAGRAM_REEL_LIMITS.maxReelsTabDurationSec)
  ) {
    throw new Error(
      `Instagram Reel duration (${video.durationSec}s) is outside the ${INSTAGRAM_REEL_LIMITS.minDurationSec}-${INSTAGRAM_REEL_LIMITS.maxReelsTabDurationSec}s Reels-eligible range.`,
    );
  }
  if (video.bytes !== undefined && video.bytes > INSTAGRAM_REEL_LIMITS.maxFileBytes) {
    throw new Error(
      `Instagram Reel size (${(video.bytes / (1024 * 1024)).toFixed(1)} MB) exceeds the 300 MB Meta Reels limit.`,
    );
  }
}

async function createIgContainer(
  version: string,
  igUserId: string,
  pageToken: string,
  params: Record<string, string>,
  stepLabel: string,
  fetchFn: FetchLike,
  env: NodeJS.ProcessEnv,
  retry?: RetryCtx,
): Promise<string> {
  try {
    return await createIgContainerOnce(
      version,
      igUserId,
      pageToken,
      params,
      stepLabel,
      fetchFn,
      env,
    );
  } catch (error) {
    const { subcode } = parseMetaErrorCodes(error);
    if (!retry || !subcode || !RETRYABLE_CREATE_SUBCODES.has(subcode)) throw error;
    retry.log(
      `[instagram] ${stepLabel} hit transient Meta error subcode ${subcode}; retrying once in ${Math.round(retry.retryDelayMs / 1000)}s`,
    );
    await retry.sleepFn(retry.retryDelayMs);
    return createIgContainerOnce(version, igUserId, pageToken, params, stepLabel, fetchFn, env);
  }
}

async function createIgContainerOnce(
  version: string,
  igUserId: string,
  pageToken: string,
  params: Record<string, string>,
  stepLabel: string,
  fetchFn: FetchLike,
  env: NodeJS.ProcessEnv,
): Promise<string> {
  const createUrl = buildMetaGraphUrl(version, `${encodeURIComponent(igUserId)}/media`);
  const createBody = new URLSearchParams(params);

  let createResponse: Response;
  try {
    createResponse = await fetchFn(createUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${pageToken}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: createBody.toString(),
    });
  } catch (error) {
    throw new Error(
      `Meta ${stepLabel} network error: ${redactErrorMessage(error, env, [pageToken])}`,
    );
  }

  if (!createResponse.ok) {
    throw await formatMetaGraphError(stepLabel, createResponse, [pageToken]);
  }

  const createData = (await createResponse.json()) as ContainerCreateResponse;
  const containerId = createData.id?.trim();
  if (!containerId) {
    throw new Error(`Meta ${stepLabel} succeeded but response was missing container "id".`);
  }
  return containerId;
}

async function pollIgContainerUntilFinished(
  version: string,
  containerId: string,
  pageToken: string,
  sourceUrlForError: string,
  opts: {
    fetchFn: FetchLike;
    env: NodeJS.ProcessEnv;
    pollIntervalMs: number;
    timeoutMs: number;
    sleepFn: (ms: number) => Promise<void>;
    nowFn: () => number;
  },
): Promise<void> {
  const startMs = opts.nowFn();
  let lastStatusCode = 'UNKNOWN';

  while (true) {
    const statusUrl = buildMetaGraphUrl(version, encodeURIComponent(containerId), {
      fields: 'status_code,status',
    });

    let statusResponse: Response;
    try {
      statusResponse = await opts.fetchFn(statusUrl, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${pageToken}`,
        },
      });
    } catch (error) {
      throw new Error(
        `Meta Instagram container status poll network error: ${redactErrorMessage(error, opts.env, [pageToken])}`,
      );
    }

    if (!statusResponse.ok) {
      throw await formatMetaGraphError('Instagram container status poll', statusResponse, [
        pageToken,
      ]);
    }

    const statusData = (await statusResponse.json()) as ContainerStatusResponse;
    const statusCode = statusData.status_code?.trim().toUpperCase() || '';
    const statusDetail = statusData.status?.trim() || '';
    if (statusCode) {
      lastStatusCode = statusCode;
    }

    if (statusCode === 'FINISHED' || statusCode === 'PUBLISHED') {
      return;
    }

    if (statusCode === 'ERROR') {
      throw new Error(
        `Instagram media container ${containerId} failed with status ERROR` +
          `${statusDetail ? ` (${statusDetail})` : ''}. Verify that "${sourceUrlForError}" is publicly reachable and meets Meta format specs.`,
      );
    }

    if (statusCode === 'EXPIRED') {
      throw new Error(
        `Instagram media container ${containerId} expired (status EXPIRED) before it could be published.`,
      );
    }

    const elapsedMs = opts.nowFn() - startMs;
    if (elapsedMs >= opts.timeoutMs) {
      throw new Error(
        `Instagram media container ${containerId} timed out after ${Math.round(opts.timeoutMs / 1000)}s waiting for FINISHED (last status: ${lastStatusCode}).`,
      );
    }

    const remainingMs = opts.timeoutMs - elapsedMs;
    await opts.sleepFn(Math.min(opts.pollIntervalMs, Math.max(1, remainingMs)));
  }
}

async function publishIgContainer(
  version: string,
  igUserId: string,
  containerId: string,
  pageToken: string,
  fetchFn: FetchLike,
  env: NodeJS.ProcessEnv,
  retry?: RetryCtx,
): Promise<{ mediaId?: string; postUrl?: string }> {
  const publishUrl = buildMetaGraphUrl(version, `${encodeURIComponent(igUserId)}/media_publish`);
  const publishBody = new URLSearchParams({
    creation_id: containerId,
  });

  /** After an unclear outcome, ask Meta whether the container got published. */
  const confirmPublishedOrThrow = async (why: string): Promise<void> => {
    try {
      const statusRes = await fetchFn(
        buildMetaGraphUrl(version, encodeURIComponent(containerId), {
          fields: 'status_code',
        }),
        { method: 'GET', headers: { Authorization: `Bearer ${pageToken}` } },
      );
      if (statusRes.ok) {
        const body = (await statusRes.json()) as ContainerStatusResponse;
        if (body.status_code?.trim().toUpperCase() === 'PUBLISHED') return;
      }
    } catch {
      // fall through: still uncertain
    }
    throw new InstagramPublishUncertainError(
      `Instagram media_publish outcome is uncertain for container ${containerId} (${why}); not falling back to another format to avoid a duplicate post. Check the Instagram profile before retrying.`,
    );
  };

  let publishData: MediaPublishResponse | undefined;
  for (let attempt = 1; attempt <= 2 && !publishData; attempt += 1) {
    let publishResponse: Response;
    try {
      publishResponse = await fetchFn(publishUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${pageToken}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: publishBody.toString(),
      });
    } catch (error) {
      await confirmPublishedOrThrow(
        `network error: ${redactErrorMessage(error, env, [pageToken])}`,
      );
      return { mediaId: undefined };
    }

    if (publishResponse.status >= 500) {
      await confirmPublishedOrThrow(`HTTP ${publishResponse.status}`);
      return { mediaId: undefined };
    }

    if (!publishResponse.ok) {
      const error = await formatMetaGraphError('Instagram media_publish', publishResponse, [
        pageToken,
      ]);
      const { code, subcode } = parseMetaErrorCodes(error);
      const retryable =
        (code !== undefined && RETRYABLE_PUBLISH_CODES.has(code)) ||
        (subcode !== undefined && RETRYABLE_PUBLISH_SUBCODES.has(subcode));
      if (attempt === 1 && retry && retryable) {
        retry.log(
          `[instagram] media_publish not ready (code ${code}, subcode ${subcode}); retrying once in ${Math.round(retry.retryDelayMs / 1000)}s`,
        );
        await retry.sleepFn(retry.retryDelayMs);
        continue;
      }
      throw error;
    }

    publishData = (await publishResponse.json()) as MediaPublishResponse;
  }

  const mediaId = publishData?.id?.trim();

  // Best-effort permalink lookup for notifications (never fails an already-published post).
  let postUrl: string | undefined;
  if (mediaId) {
    try {
      const permalinkUrl = buildMetaGraphUrl(version, encodeURIComponent(mediaId), {
        fields: 'permalink',
      });
      const permalinkRes = await fetchFn(permalinkUrl, {
        method: 'GET',
        headers: { Authorization: `Bearer ${pageToken}` },
      });
      if (permalinkRes.ok) {
        const permalinkBody = (await permalinkRes.json()) as {
          permalink?: string;
        };
        if (permalinkBody.permalink && /^https?:\/\//i.test(permalinkBody.permalink)) {
          postUrl = permalinkBody.permalink;
        }
      }
    } catch {
      // Ignore permalink lookup failure
    }
  }

  return { mediaId, postUrl };
}

async function publishInstagramReel(
  video: VideoAssetRef,
  caption: string,
  coverImageUrl: string | undefined,
  ctx: InstagramCtx,
): Promise<{ containerId: string; mediaId?: string; postUrl?: string }> {
  validateInstagramReelAsset(video);

  const containerParams: Record<string, string> = {
    media_type: 'REELS',
    video_url: video.publicUrl,
    caption,
    share_to_feed: 'true',
  };
  if (coverImageUrl && isValidPublicJpegUrl(coverImageUrl)) {
    containerParams.cover_url = coverImageUrl;
  }

  let containerId: string;
  try {
    containerId = await createIgContainer(
      ctx.version,
      ctx.igUserId,
      ctx.pageToken,
      { ...containerParams, is_ai_generated: 'true' },
      'Instagram Reels container creation',
      ctx.fetchFn,
      ctx.env,
      ctx,
    );
  } catch (error) {
    if (!isAiLabelRejection(error)) throw error;
    ctx.log(
      `[instagram] Meta rejected is_ai_generated (${redactErrorMessage(error, ctx.env, [ctx.pageToken])}); retrying with the caption disclosure only.`,
    );
    containerId = await createIgContainer(
      ctx.version,
      ctx.igUserId,
      ctx.pageToken,
      containerParams,
      'Instagram Reels container creation',
      ctx.fetchFn,
      ctx.env,
      ctx,
    );
  }

  await pollIgContainerUntilFinished(
    ctx.version,
    containerId,
    ctx.pageToken,
    video.publicUrl,
    {
      fetchFn: ctx.fetchFn,
      env: ctx.env,
      pollIntervalMs: ctx.reelPollIntervalMs,
      timeoutMs: ctx.reelTimeoutMs,
      sleepFn: ctx.sleepFn,
      nowFn: ctx.nowFn,
    },
  );

  const { mediaId, postUrl } = await publishIgContainer(
    ctx.version,
    ctx.igUserId,
    containerId,
    ctx.pageToken,
    ctx.fetchFn,
    ctx.env,
    ctx,
  );
  return { containerId, mediaId, postUrl };
}

async function publishInstagramCarousel(
  slides: readonly CarouselSlideAsset[],
  caption: string,
  ctx: InstagramCtx,
): Promise<{
  containerId: string;
  childIds: string[];
  mediaId?: string;
  postUrl?: string;
}> {
  const usable = slides.slice(0, INSTAGRAM_CAROUSEL_LIMITS.maxItems);
  if (usable.length < INSTAGRAM_CAROUSEL_LIMITS.minItems) {
    throw new Error(
      `Instagram Carousel requires ${INSTAGRAM_CAROUSEL_LIMITS.minItems}-${INSTAGRAM_CAROUSEL_LIMITS.maxItems} slides, got ${usable.length}.`,
    );
  }
  for (const slide of usable) {
    if (!isValidPublicJpegUrl(slide.publicUrl)) {
      throw new Error(
        `Instagram Carousel child requires a public HTTP(S) JPEG URL, got "${slide.publicUrl}".`,
      );
    }
  }

  // 1. Create and poll child containers (`is_carousel_item=true`)
  const childIds: string[] = [];
  for (let i = 0; i < usable.length; i += 1) {
    const slide = usable[i]!;
    const childId = await createIgContainer(
      ctx.version,
      ctx.igUserId,
      ctx.pageToken,
      {
        image_url: slide.publicUrl,
        is_carousel_item: 'true',
      },
      `Instagram carousel child ${i + 1}/${usable.length} creation`,
      ctx.fetchFn,
      ctx.env,
      ctx,
    );
    await pollIgContainerUntilFinished(ctx.version, childId, ctx.pageToken, slide.publicUrl, {
      fetchFn: ctx.fetchFn,
      env: ctx.env,
      pollIntervalMs: ctx.pollIntervalMs,
      timeoutMs: ctx.timeoutMs,
      sleepFn: ctx.sleepFn,
      nowFn: ctx.nowFn,
    });
    childIds.push(childId);
  }

  // 2. Create and poll parent carousel container (`media_type=CAROUSEL`)
  const parentId = await createIgContainer(
    ctx.version,
    ctx.igUserId,
    ctx.pageToken,
    {
      media_type: 'CAROUSEL',
      children: childIds.join(','),
      caption,
    },
    'Instagram carousel container creation',
    ctx.fetchFn,
    ctx.env,
    ctx,
  );
  await pollIgContainerUntilFinished(ctx.version, parentId, ctx.pageToken, usable[0]!.publicUrl, {
    fetchFn: ctx.fetchFn,
    env: ctx.env,
    pollIntervalMs: ctx.pollIntervalMs,
    timeoutMs: ctx.timeoutMs,
    sleepFn: ctx.sleepFn,
    nowFn: ctx.nowFn,
  });

  // 3. Publish parent container
  const { mediaId, postUrl } = await publishIgContainer(
    ctx.version,
    ctx.igUserId,
    parentId,
    ctx.pageToken,
    ctx.fetchFn,
    ctx.env,
    ctx,
  );
  return { containerId: parentId, childIds, mediaId, postUrl };
}

async function publishInstagramSingleImage(
  imageUrl: string,
  caption: string,
  ctx: InstagramCtx,
): Promise<{ containerId: string; mediaId?: string; postUrl?: string }> {
  const containerId = await createIgContainer(
    ctx.version,
    ctx.igUserId,
    ctx.pageToken,
    {
      image_url: imageUrl,
      caption,
    },
    'Instagram media container creation',
    ctx.fetchFn,
    ctx.env,
    ctx,
  );
  await pollIgContainerUntilFinished(ctx.version, containerId, ctx.pageToken, imageUrl, {
    fetchFn: ctx.fetchFn,
    env: ctx.env,
    pollIntervalMs: ctx.pollIntervalMs,
    timeoutMs: ctx.timeoutMs,
    sleepFn: ctx.sleepFn,
    nowFn: ctx.nowFn,
  });
  const { mediaId, postUrl } = await publishIgContainer(
    ctx.version,
    ctx.igUserId,
    containerId,
    ctx.pageToken,
    ctx.fetchFn,
    ctx.env,
    ctx,
  );
  return { containerId, mediaId, postUrl };
}

export function resolveInstagramFormatPlan(payload: PlatformPostPayload): PostMediaFormat[] {
  const hasVideo = Boolean(payload.verticalVideo?.publicUrl);
  const hasCarousel =
    Array.isArray(payload.carouselSlides) &&
    payload.carouselSlides.length >= INSTAGRAM_CAROUSEL_LIMITS.minItems;

  if (payload.preferredFormat === 'image') {
    return ['image'];
  }
  if (payload.preferredFormat === 'carousel') {
    return hasCarousel ? ['carousel', 'image'] : ['image'];
  }
  const chain: PostMediaFormat[] = [];
  if (hasVideo) chain.push('video');
  if (hasCarousel) chain.push('carousel');
  chain.push('image');
  return chain;
}

export async function publishToInstagram(
  payload: PlatformPostPayload,
  options: InstagramPublishDeps,
): Promise<PlatformPublishOutcome> {
  const env = options.env ?? process.env;
  const log = options.logger ?? console.log;
  const fetchFn = options.fetchFn ?? withHttpRetry(fetch, { env, log });
  const version = getMetaGraphVersion(env);
  const pollIntervalMs = options.pollIntervalMs ?? INSTAGRAM_POLL_INTERVAL_MS;
  const timeoutMs = options.timeoutMs ?? INSTAGRAM_POLL_TIMEOUT_MS;
  const reelTimeoutMs = options.reelTimeoutMs ?? INSTAGRAM_REEL_POLL_TIMEOUT_MS;
  const reelPollIntervalMs =
    options.reelPollIntervalMs ?? options.pollIntervalMs ?? INSTAGRAM_REEL_POLL_INTERVAL_MS;
  const retryDelayMs = options.retryDelayMs ?? INSTAGRAM_TRANSIENT_RETRY_DELAY_MS;
  const sleepFn = options.sleepFn ?? defaultSleep;
  const nowFn = options.nowFn ?? (() => Date.now());

  if (!isPlatformFlagEnabled(INSTAGRAM_ENV_FLAG, env)) {
    return {
      status: 'skipped',
      reason: `${INSTAGRAM_ENV_FLAG} is not enabled`,
    };
  }

  const caption = payload.text.trim();
  if (!caption) {
    throw new Error('Instagram caption is empty; refusing to publish.');
  }
  // Fit to Meta's caption rules up front: an over-limit caption fails every format (error 36004).
  const fitCaption = (forVideo: boolean): string => {
    const fitted = fitInstagramCaption(caption, {
      disclosure: forVideo ? getAiVoiceoverDisclosure(env) : undefined,
    });
    if (fitted.adjustments.length > 0) {
      log(
        `[instagram] Caption adjusted for ${forVideo ? 'Reel' : 'post'}: ${fitted.adjustments.join('; ')}`,
      );
    }
    return fitted.caption;
  };

  const plan = resolveInstagramFormatPlan(payload);
  const primaryFormat = plan[0]!;

  if (primaryFormat === 'image' && !isValidPublicJpegUrl(payload.portraitImageUrl)) {
    throw new Error(
      `Instagram requires a public HTTP(S) JPEG image URL, got "${payload.portraitImageUrl}".`,
    );
  }

  const igUserId = env.META_IG_USER_ID?.trim() || '';

  if (options.dryRun) {
    const dryRunCaption = fitCaption(primaryFormat === 'video');
    const mediaDesc =
      primaryFormat === 'video'
        ? `media_type=REELS, video_url=${payload.verticalVideo?.publicUrl}`
        : primaryFormat === 'carousel'
          ? `media_type=CAROUSEL (${payload.carouselSlides?.length ?? 0} slides)`
          : `image_url=${payload.portraitImageUrl}`;
    log(
      `[DRY_RUN][instagram] Would create media container at POST /${version}/${igUserId || '<META_IG_USER_ID unset>'}/media ` +
        `(${mediaDesc}), poll status until FINISHED, and POST /media_publish (${dryRunCaption.length} chars):\n${dryRunCaption}`,
    );
    return {
      status: 'ok',
      dryRun: true,
      format: primaryFormat,
      detail: `dry-run ${primaryFormat} (Meta Graph ${version})`,
    };
  }

  const pageToken = env.META_PAGE_TOKEN?.trim();
  if (!igUserId) {
    throw new Error(
      'META_IG_USER_ID is not set. Run "npm run auth:meta" and configure the META_IG_USER_ID GitHub secret.',
    );
  }
  if (!pageToken) {
    throw new Error(
      'META_PAGE_TOKEN is not set. Run "npm run auth:meta" and configure the META_PAGE_TOKEN GitHub secret.',
    );
  }

  const ctx: InstagramCtx = {
    version,
    igUserId,
    pageToken,
    fetchFn,
    env,
    pollIntervalMs,
    timeoutMs,
    reelPollIntervalMs,
    reelTimeoutMs,
    sleepFn,
    nowFn,
    log,
    retryDelayMs,
  };

  let firstFailure: { format: PostMediaFormat; reason: string } | undefined;
  let lastError: unknown;

  for (const format of plan) {
    try {
      if (format === 'video' && payload.verticalVideo) {
        const res = await publishInstagramReel(
          payload.verticalVideo,
          fitCaption(true),
          payload.coverImageUrl,
          ctx,
        );
        log(
          `[instagram] Published Reel for "${payload.fullName}" (id=${res.mediaId ?? 'created'}, container=${res.containerId}, Meta Graph ${version}).`,
        );
        return {
          status: 'ok',
          dryRun: false,
          format: 'video',
          detail: res.mediaId ? `published reel (${res.mediaId})` : 'published reel',
          postUrl: res.postUrl,
        };
      }

      if (format === 'carousel' && payload.carouselSlides) {
        const res = await publishInstagramCarousel(payload.carouselSlides, fitCaption(false), ctx);
        if (firstFailure) {
          await payload.onFallback?.({
            platform: 'instagram',
            fromFormat: firstFailure.format,
            toFormat: 'carousel',
            reason: firstFailure.reason,
          });
        }
        log(
          `[instagram] Published ${res.childIds.length}-slide Carousel for "${payload.fullName}" (id=${res.mediaId ?? 'created'}, container=${res.containerId}, Meta Graph ${version}).`,
        );
        return {
          status: 'ok',
          dryRun: false,
          format: 'carousel',
          ...(firstFailure ? { fallbackFrom: firstFailure } : {}),
          detail: res.mediaId
            ? `published carousel (${res.mediaId})`
            : `published carousel (${res.childIds.length} slides)`,
          postUrl: res.postUrl,
        };
      }

      // Single portrait JPEG fallback/default
      if (!isValidPublicJpegUrl(payload.portraitImageUrl)) {
        throw new Error(
          `Instagram requires a public HTTP(S) JPEG image URL, got "${payload.portraitImageUrl}".`,
        );
      }
      const res = await publishInstagramSingleImage(
        payload.portraitImageUrl,
        fitCaption(false),
        ctx,
      );
      if (firstFailure) {
        await payload.onFallback?.({
          platform: 'instagram',
          fromFormat: firstFailure.format,
          toFormat: 'image',
          reason: firstFailure.reason,
        });
      }
      log(
        `[instagram] Published media for "${payload.fullName}" (id=${res.mediaId ?? 'created'}, container=${res.containerId}, Meta Graph ${version}).`,
      );
      return {
        status: 'ok',
        dryRun: false,
        format: 'image',
        ...(firstFailure ? { fallbackFrom: firstFailure } : {}),
        detail: res.mediaId ? `published (${res.mediaId})` : 'published',
        postUrl: res.postUrl,
      };
    } catch (error) {
      if (error instanceof InstagramPublishUncertainError) {
        // The post may already be live: never fall back to another format (duplicate risk).
        log(`[instagram] ${redactErrorMessage(error, env, [pageToken])}`);
        throw error;
      }
      lastError = error;
      const reason = redactErrorMessage(error, env, [pageToken]);
      if (!firstFailure) {
        firstFailure = { format, reason };
      }
      const hasMore = plan.indexOf(format) < plan.length - 1;
      if (hasMore) {
        log(`[instagram] Format "${format}" failed (${reason}); falling back to next format...`);
      }
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

export const instagramPlatform: PlatformPublisher = {
  name: 'instagram',
  envFlag: INSTAGRAM_ENV_FLAG,

  isEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
    return isPlatformFlagEnabled(INSTAGRAM_ENV_FLAG, env);
  },

  async publish(
    payload: PlatformPostPayload,
    options: PlatformPublishOptions,
  ): Promise<PlatformPublishOutcome> {
    return publishToInstagram(payload, options);
  },
};
