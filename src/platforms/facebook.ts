import type { FetchLike } from '../github.js';
import { redactErrorMessage } from '../redact.js';
import {
  buildMetaGraphUrl,
  formatMetaGraphError,
  getMetaGraphVersion,
} from './meta-shared.js';
import {
  isPlatformFlagEnabled,
  type PlatformPostPayload,
  type PlatformPublishOptions,
  type PlatformPublishOutcome,
  type PlatformPublisher,
} from './types.js';

export const FACEBOOK_ENV_FLAG = 'ENABLE_FACEBOOK';

export interface FacebookPublishDeps extends PlatformPublishOptions {
  fetchFn?: FetchLike;
}

interface FacebookPhotoPostResponse {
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

export async function publishToFacebook(
  payload: PlatformPostPayload,
  options: FacebookPublishDeps,
): Promise<PlatformPublishOutcome> {
  const env = options.env ?? process.env;
  const log = options.logger ?? console.log;
  const fetchFn = options.fetchFn ?? fetch;
  const version = getMetaGraphVersion(env);

  if (!isPlatformFlagEnabled(FACEBOOK_ENV_FLAG, env)) {
    return { status: 'skipped', reason: `${FACEBOOK_ENV_FLAG} is not enabled` };
  }

  if (!payload.text.trim()) {
    throw new Error('Facebook post caption is empty; refusing to publish.');
  }

  if (!/^https?:\/\//i.test(payload.landscapeImageUrl)) {
    throw new Error(
      `Facebook requires a public HTTP(S) landscape image URL, got "${payload.landscapeImageUrl}".`,
    );
  }

  const caption = ensureFacebookCaptionHasLink(payload.text, payload.primaryLink);
  const pageId = env.META_PAGE_ID?.trim() || '';

  if (options.dryRun) {
    log(
      `[DRY_RUN][facebook] Would POST /${version}/${pageId || '<META_PAGE_ID unset>'}/photos ` +
        `(url=${payload.landscapeImageUrl}, chars=${caption.length}):\n${caption}`,
    );
    return {
      status: 'ok',
      dryRun: true,
      detail: `dry-run (Meta Graph ${version})`,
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

  const endpoint = buildMetaGraphUrl(version, `${encodeURIComponent(pageId)}/photos`);
  const body = new URLSearchParams({
    url: payload.landscapeImageUrl,
    caption,
    published: 'true',
  });

  let response: Response;
  try {
    response = await fetchFn(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${pageToken}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
    });
  } catch (error) {
    throw new Error(
      `Meta Facebook photo post network error: ${redactErrorMessage(error, env, [pageToken])}`,
    );
  }

  if (!response.ok) {
    throw await formatMetaGraphError('Facebook photo post', response, [pageToken]);
  }

  const data = (await response.json()) as FacebookPhotoPostResponse;
  const postId = data.post_id?.trim() || data.id?.trim();
  const postUrl = postId ? `https://www.facebook.com/${encodeURIComponent(postId)}` : undefined;

  log(
    `[facebook] Published photo post for "${payload.fullName}" (id=${postId ?? 'created'}, Meta Graph ${version}).`,
  );

  return {
    status: 'ok',
    dryRun: false,
    detail: postId ? `published (${postId})` : 'published',
    postUrl,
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
