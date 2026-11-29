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

export const INSTAGRAM_ENV_FLAG = 'ENABLE_INSTAGRAM';
export const INSTAGRAM_POLL_TIMEOUT_MS = 60_000;
export const INSTAGRAM_POLL_INTERVAL_MS = 3_000;

export interface InstagramPublishDeps extends PlatformPublishOptions {
  fetchFn?: FetchLike;
  pollIntervalMs?: number;
  timeoutMs?: number;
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

export async function publishToInstagram(
  payload: PlatformPostPayload,
  options: InstagramPublishDeps,
): Promise<PlatformPublishOutcome> {
  const env = options.env ?? process.env;
  const log = options.logger ?? console.log;
  const fetchFn = options.fetchFn ?? fetch;
  const version = getMetaGraphVersion(env);
  const pollIntervalMs = options.pollIntervalMs ?? INSTAGRAM_POLL_INTERVAL_MS;
  const timeoutMs = options.timeoutMs ?? INSTAGRAM_POLL_TIMEOUT_MS;
  const sleepFn = options.sleepFn ?? defaultSleep;
  const nowFn = options.nowFn ?? (() => Date.now());

  if (!isPlatformFlagEnabled(INSTAGRAM_ENV_FLAG, env)) {
    return { status: 'skipped', reason: `${INSTAGRAM_ENV_FLAG} is not enabled` };
  }

  const caption = payload.text.trim();
  if (!caption) {
    throw new Error('Instagram caption is empty; refusing to publish.');
  }

  if (
    !/^https?:\/\//i.test(payload.portraitImageUrl) ||
    (!payload.portraitImageUrl.toLowerCase().endsWith('.jpg') &&
      !payload.portraitImageUrl.toLowerCase().endsWith('.jpeg'))
  ) {
    throw new Error(
      `Instagram requires a public HTTP(S) JPEG image URL, got "${payload.portraitImageUrl}".`,
    );
  }

  const igUserId = env.META_IG_USER_ID?.trim() || '';

  if (options.dryRun) {
    log(
      `[DRY_RUN][instagram] Would create media container at POST /${version}/${igUserId || '<META_IG_USER_ID unset>'}/media ` +
        `(image_url=${payload.portraitImageUrl}), poll status until FINISHED, and POST /media_publish ` +
        `(${caption.length} chars):\n${caption}`,
    );
    return {
      status: 'ok',
      dryRun: true,
      detail: `dry-run (Meta Graph ${version})`,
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

  // 1. Create the media container
  const createUrl = buildMetaGraphUrl(version, `${encodeURIComponent(igUserId)}/media`);
  const createBody = new URLSearchParams({
    image_url: payload.portraitImageUrl,
    caption,
  });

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
      `Meta Instagram media container creation network error: ${redactErrorMessage(error, env, [pageToken])}`,
    );
  }

  if (!createResponse.ok) {
    throw await formatMetaGraphError('Instagram media container creation', createResponse, [
      pageToken,
    ]);
  }

  const createData = (await createResponse.json()) as ContainerCreateResponse;
  const containerId = createData.id?.trim();
  if (!containerId) {
    throw new Error(
      'Meta Instagram media container creation succeeded but response was missing container "id".',
    );
  }

  // 2. Poll container status until FINISHED (timeout 60s, clear error on ERROR/EXPIRED)
  const startMs = nowFn();
  let lastStatusCode = 'UNKNOWN';

  while (true) {
    const statusUrl = buildMetaGraphUrl(version, encodeURIComponent(containerId), {
      fields: 'status_code,status',
    });

    let statusResponse: Response;
    try {
      statusResponse = await fetchFn(statusUrl, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${pageToken}`,
        },
      });
    } catch (error) {
      throw new Error(
        `Meta Instagram container status poll network error: ${redactErrorMessage(error, env, [pageToken])}`,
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
      break;
    }

    if (statusCode === 'ERROR') {
      throw new Error(
        `Instagram media container ${containerId} failed with status ERROR` +
          `${statusDetail ? ` (${statusDetail})` : ''}. Verify that "${payload.portraitImageUrl}" is a publicly reachable JPEG under 1 MB.`,
      );
    }

    if (statusCode === 'EXPIRED') {
      throw new Error(
        `Instagram media container ${containerId} expired (status EXPIRED) before it could be published.`,
      );
    }

    const elapsedMs = nowFn() - startMs;
    if (elapsedMs >= timeoutMs) {
      throw new Error(
        `Instagram media container ${containerId} timed out after ${Math.round(timeoutMs / 1000)}s waiting for FINISHED (last status: ${lastStatusCode}).`,
      );
    }

    const remainingMs = timeoutMs - elapsedMs;
    await sleepFn(Math.min(pollIntervalMs, Math.max(1, remainingMs)));
  }

  // 3. Publish the media container
  const publishUrl = buildMetaGraphUrl(version, `${encodeURIComponent(igUserId)}/media_publish`);
  const publishBody = new URLSearchParams({
    creation_id: containerId,
  });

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
    throw new Error(
      `Meta Instagram media_publish network error: ${redactErrorMessage(error, env, [pageToken])}`,
    );
  }

  if (!publishResponse.ok) {
    throw await formatMetaGraphError('Instagram media_publish', publishResponse, [pageToken]);
  }

  const publishData = (await publishResponse.json()) as MediaPublishResponse;
  const mediaId = publishData.id?.trim();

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
        const permalinkBody = (await permalinkRes.json()) as { permalink?: string };
        if (permalinkBody.permalink && /^https?:\/\//i.test(permalinkBody.permalink)) {
          postUrl = permalinkBody.permalink;
        }
      }
    } catch {
      // Ignore permalink lookup failure
    }
  }

  log(
    `[instagram] Published media for "${payload.fullName}" (id=${mediaId ?? 'created'}, container=${containerId}, Meta Graph ${version}).`,
  );

  return {
    status: 'ok',
    dryRun: false,
    detail: mediaId ? `published (${mediaId})` : 'published',
    postUrl,
  };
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
