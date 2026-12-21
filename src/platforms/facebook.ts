import { withVideoDisclosure } from '../disclosure.js';
import type { FetchLike } from '../github.js';
import { redactErrorMessage } from '../redact.js';
import {
  buildMetaGraphUrl,
  buildMetaGraphVideoUrl,
  formatMetaGraphError,
  getMetaGraphVersion,
} from './meta-shared.js';
import { withHttpRetry } from './http-retry.js';
import {
  isPlatformFlagEnabled,
  type PlatformPostPayload,
  type PlatformPublishOptions,
  type PlatformPublishOutcome,
  type PlatformPublisher,
  type PostMediaFormat,
  type VideoAssetRef,
} from './types.js';

export const FACEBOOK_ENV_FLAG = 'ENABLE_FACEBOOK';

export interface FacebookPublishDeps extends PlatformPublishOptions {
  fetchFn?: FetchLike;
}

interface FacebookMediaPostResponse {
  id?: string;
  post_id?: string;
}

export function ensureFacebookCaptionHasLink(text: string, primaryLink: string): string {
  const trimmedText = text.trim();
  const trimmedLink = primaryLink.trim();
  if (!trimmedLink || trimmedText.includes(trimmedLink)) {
    return trimmedText;
  }
  return `${trimmedText}\n\n${trimmedLink}`;
}

export function selectFacebookVideoAsset(payload: PlatformPostPayload): VideoAssetRef | undefined {
  if (payload.preferredFormat === 'image') return undefined;
  return payload.landscapeVideo ?? payload.verticalVideo;
}

async function publishFacebookVideo(
  video: VideoAssetRef,
  title: string,
  description: string,
  ctx: {
    version: string;
    pageId: string;
    pageToken: string;
    fetchFn: FetchLike;
    env: NodeJS.ProcessEnv;
  },
): Promise<{ postId?: string; postUrl?: string }> {
  if (!/^https?:\/\//i.test(video.publicUrl.trim())) {
    throw new Error(
      `Facebook video post requires a public HTTP(S) file_url, got "${video.publicUrl}".`,
    );
  }

  const endpoint = buildMetaGraphVideoUrl(ctx.version, `${encodeURIComponent(ctx.pageId)}/videos`);
  const body = new URLSearchParams({
    file_url: video.publicUrl,
    title: title.trim().slice(0, 255),
    description,
    published: 'true',
  });

  let response: Response;
  try {
    response = await ctx.fetchFn(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ctx.pageToken}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
    });
  } catch (error) {
    throw new Error(
      `Meta Facebook video post network error: ${redactErrorMessage(error, ctx.env, [ctx.pageToken])}`,
    );
  }

  if (!response.ok) {
    throw await formatMetaGraphError('Facebook video post', response, [ctx.pageToken]);
  }

  const data = (await response.json()) as FacebookMediaPostResponse;
  const postId = data.post_id?.trim() || data.id?.trim();
  const postUrl = postId
    ? `https://www.facebook.com/${encodeURIComponent(ctx.pageId)}/videos/${encodeURIComponent(postId)}`
    : undefined;
  return { postId, postUrl };
}

async function publishFacebookPhoto(
  imageUrl: string,
  caption: string,
  ctx: {
    version: string;
    pageId: string;
    pageToken: string;
    fetchFn: FetchLike;
    env: NodeJS.ProcessEnv;
  },
): Promise<{ postId?: string; postUrl?: string }> {
  if (!/^https?:\/\//i.test(imageUrl)) {
    throw new Error(
      `Facebook requires a public HTTP(S) landscape image URL, got "${imageUrl}".`,
    );
  }

  const endpoint = buildMetaGraphUrl(ctx.version, `${encodeURIComponent(ctx.pageId)}/photos`);
  const body = new URLSearchParams({
    url: imageUrl,
    caption,
    published: 'true',
  });

  let response: Response;
  try {
    response = await ctx.fetchFn(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ctx.pageToken}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
    });
  } catch (error) {
    throw new Error(
      `Meta Facebook photo post network error: ${redactErrorMessage(error, ctx.env, [ctx.pageToken])}`,
    );
  }

  if (!response.ok) {
    throw await formatMetaGraphError('Facebook photo post', response, [ctx.pageToken]);
  }

  const data = (await response.json()) as FacebookMediaPostResponse;
  const postId = data.post_id?.trim() || data.id?.trim();
  const postUrl = postId ? `https://www.facebook.com/${encodeURIComponent(postId)}` : undefined;
  return { postId, postUrl };
}

export async function publishToFacebook(
  payload: PlatformPostPayload,
  options: FacebookPublishDeps,
): Promise<PlatformPublishOutcome> {
  const env = options.env ?? process.env;
  const log = options.logger ?? console.log;
  const fetchFn = options.fetchFn ?? withHttpRetry(fetch, { env, log });
  const version = getMetaGraphVersion(env);

  if (!isPlatformFlagEnabled(FACEBOOK_ENV_FLAG, env)) {
    return { status: 'skipped', reason: `${FACEBOOK_ENV_FLAG} is not enabled` };
  }

  if (!payload.text.trim()) {
    throw new Error('Facebook post caption is empty; refusing to publish.');
  }

  const videoAsset = selectFacebookVideoAsset(payload);
  if (!videoAsset && !/^https?:\/\//i.test(payload.landscapeImageUrl)) {
    throw new Error(
      `Facebook requires a public HTTP(S) landscape image URL, got "${payload.landscapeImageUrl}".`,
    );
  }

  const caption = ensureFacebookCaptionHasLink(payload.text, payload.primaryLink);
  const pageId = env.META_PAGE_ID?.trim() || '';

  if (options.dryRun) {
    const primaryFormat: PostMediaFormat = videoAsset ? 'video' : 'image';
    if (videoAsset) {
      log(
        `[DRY_RUN][facebook] Would POST /${version}/${pageId || '<META_PAGE_ID unset>'}/videos ` +
          `(file_url=${videoAsset.publicUrl}, chars=${withVideoDisclosure(caption, env).length}):\n${withVideoDisclosure(caption, env)}`,
      );
    } else {
      log(
        `[DRY_RUN][facebook] Would POST /${version}/${pageId || '<META_PAGE_ID unset>'}/photos ` +
          `(url=${payload.landscapeImageUrl}, chars=${caption.length}):\n${caption}`,
      );
    }
    return {
      status: 'ok',
      dryRun: true,
      format: primaryFormat,
      detail: `dry-run ${primaryFormat} (Meta Graph ${version})`,
    };
  }

  const pageToken = env.META_PAGE_TOKEN?.trim();
  if (!pageId) {
    throw new Error(
      'META_PAGE_ID is not set. Run "npm run auth:meta" and configure the META_PAGE_ID GitHub secret.',
    );
  }
  if (!pageToken) {
    throw new Error(
      'META_PAGE_TOKEN is not set. Run "npm run auth:meta" and configure the META_PAGE_TOKEN GitHub secret.',
    );
  }

  const ctx = { version, pageId, pageToken, fetchFn, env };
  let videoFailureReason: string | undefined;

  if (videoAsset) {
    try {
      const res = await publishFacebookVideo(
        videoAsset,
        payload.cardTitle,
        withVideoDisclosure(caption, env),
        ctx,
      );
      log(
        `[facebook] Published video post for "${payload.fullName}" (id=${res.postId ?? 'created'}, Meta Graph ${version}).`,
      );
      return {
        status: 'ok',
        dryRun: false,
        format: 'video',
        detail: res.postId ? `published video (${res.postId})` : 'published video',
        postUrl: res.postUrl,
      };
    } catch (error) {
      videoFailureReason = redactErrorMessage(error, env, [pageToken]);
      log(`[facebook] Video post failed (${videoFailureReason}); falling back to landscape photo post...`);
    }
  }

  const photoRes = await publishFacebookPhoto(payload.landscapeImageUrl, caption, ctx);
  if (videoFailureReason) {
    await payload.onFallback?.({
      platform: 'facebook',
      fromFormat: 'video',
      toFormat: 'image',
      reason: videoFailureReason,
    });
  }

  log(
    `[facebook] Published photo post for "${payload.fullName}" (id=${photoRes.postId ?? 'created'}, Meta Graph ${version}).`,
  );

  return {
    status: 'ok',
    dryRun: false,
    format: 'image',
    ...(videoFailureReason
      ? { fallbackFrom: { format: 'video' as const, reason: videoFailureReason } }
      : {}),
    detail: photoRes.postId ? `published (${photoRes.postId})` : 'published',
    postUrl: photoRes.postUrl,
  };
}

export const facebookPlatform: PlatformPublisher = {
  name: 'facebook',
  envFlag: FACEBOOK_ENV_FLAG,

  isEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
    return isPlatformFlagEnabled(FACEBOOK_ENV_FLAG, env);
  },

  async publish(
    payload: PlatformPostPayload,
    options: PlatformPublishOptions,
  ): Promise<PlatformPublishOutcome> {
    return publishToFacebook(payload, options);
  },
};
