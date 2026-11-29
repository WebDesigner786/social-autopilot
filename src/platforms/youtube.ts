import { readFile } from 'node:fs/promises';
import type { FetchLike } from '../github.js';
import { redactErrorMessage, redactText } from '../redact.js';
import {
  isPlatformFlagEnabled,
  type PlatformPostPayload,
  type PlatformPublishOptions,
  type PlatformPublishOutcome,
  type PlatformPublisher,
} from './types.js';

export const YOUTUBE_ENV_FLAG = 'ENABLE_YOUTUBE';
export const GOOGLE_OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const YOUTUBE_UPLOAD_API_URL =
  'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status';

/**
 * YouTube Data API v3 compliance rule (in effect for projects created after July 28, 2020):
 * - All videos uploaded via `videos.insert` from unverified / unaudited Google Cloud API projects
 *   are automatically forced to `private` viewing mode by YouTube, even if `privacyStatus="public"`
 *   is requested.
 * - Lifting the private lock requires passing the YouTube API Services Compliance Audit.
 * - Therefore, this module is OPTIONAL and DISABLED by default (`ENABLE_YOUTUBE=false`),
 *   and defaults uploaded Shorts to `private` unless both `YOUTUBE_API_AUDITED=true` and
 *   `YOUTUBE_PRIVACY_STATUS=public` (or `unlisted`) are explicitly configured.
 */
export const YOUTUBE_UNAUDITED_PRIVATE_NOTE =
  'YouTube Data API v3 locks uploads from unaudited Google Cloud projects (created after July 28, 2020) to private viewing mode until a YouTube API Services Compliance Audit is passed.';

export const YOUTUBE_SHORTS_LIMITS = {
  maxDurationSec: 180, // YouTube expanded Shorts up to 3 min; <= 60s recommended for cross-platform parity
  recommendedMaxDurationSec: 60,
  maxTitleChars: 100,
  maxDescriptionChars: 5000,
  scienceAndTechCategoryId: '28',
} as const;

export type YouTubePrivacyStatus = 'private' | 'unlisted' | 'public';

export interface YouTubePublishDeps extends PlatformPublishOptions {
  fetchFn?: FetchLike;
  readVideoFile?: (filePath: string) => Promise<Buffer>;
}

interface OAuthTokenResponse {
  access_token?: string;
  error?: string;
  error_description?: string;
}

interface YouTubeInsertResponse {
  id?: string;
  status?: {
    privacyStatus?: string;
  };
}

export function resolveYouTubePrivacyStatus(env: NodeJS.ProcessEnv = process.env): {
  privacyStatus: YouTubePrivacyStatus;
  forcedPrivateByAuditGuard: boolean;
} {
  const audited = env.YOUTUBE_API_AUDITED?.trim().toLowerCase() === 'true';
  const requested = env.YOUTUBE_PRIVACY_STATUS?.trim().toLowerCase();

  if (!audited) {
    return {
      privacyStatus: 'private',
      forcedPrivateByAuditGuard: requested === 'public' || requested === 'unlisted',
    };
  }
  if (requested === 'public' || requested === 'unlisted' || requested === 'private') {
    return { privacyStatus: requested, forcedPrivateByAuditGuard: false };
  }
  return { privacyStatus: 'public', forcedPrivateByAuditGuard: false };
}

export function buildYouTubeShortsMetadata(
  payload: PlatformPostPayload,
  privacyStatus: YouTubePrivacyStatus,
) {
  const rawTitle = payload.cardTitle.trim() || payload.repoName;
  const titleWithTag = /#shorts\b/i.test(rawTitle) ? rawTitle : `${rawTitle} #Shorts`;
  const title = titleWithTag.slice(0, YOUTUBE_SHORTS_LIMITS.maxTitleChars).trim();

  const descParts = [payload.text.trim()];
  if (payload.primaryLink && !payload.text.includes(payload.primaryLink)) {
    descParts.push(payload.primaryLink);
  }
  if (!/#shorts\b/i.test(payload.text)) {
    descParts.push('#Shorts');
  }
  const description = descParts
    .filter(Boolean)
    .join('\n\n')
    .slice(0, YOUTUBE_SHORTS_LIMITS.maxDescriptionChars);

  const tags = [
    'Shorts',
    ...payload.hashtags.map((h) => h.replace(/^#+/, '').trim()).filter(Boolean),
  ].slice(0, 15);

  return {
    snippet: {
      title,
      description,
      tags,
      categoryId: YOUTUBE_SHORTS_LIMITS.scienceAndTechCategoryId,
    },
    status: {
      privacyStatus,
      selfDeclaredMadeForKids: false,
    },
  };
}

async function exchangeYouTubeRefreshToken(
  clientId: string,
  clientSecret: string,
  refreshToken: string,
  fetchFn: FetchLike,
  env: NodeJS.ProcessEnv,
): Promise<string> {
  const secrets = [clientId, clientSecret, refreshToken];
  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
  });

  let response: Response;
  try {
    response = await fetchFn(GOOGLE_OAUTH_TOKEN_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
    });
  } catch (error) {
    throw new Error(
      `YouTube OAuth token refresh network error: ${redactErrorMessage(error, env, secrets)}`,
    );
  }

  if (!response.ok) {
    const raw = await response.text().catch(() => '');
    throw new Error(
      `YouTube OAuth token refresh failed with HTTP ${response.status}${raw ? `: ${redactText(raw.slice(0, 200), env, secrets)}` : ''}`,
    );
  }

  const parsed = (await response.json()) as OAuthTokenResponse;
  const accessToken = parsed.access_token?.trim();
  if (!accessToken) {
    throw new Error('YouTube OAuth token refresh response was missing access_token.');
  }
  return accessToken;
}

async function loadVerticalVideoBytes(
  payload: PlatformPostPayload,
  fetchFn: FetchLike,
  readVideoFile: (filePath: string) => Promise<Buffer>,
): Promise<Buffer> {
  const video = payload.verticalVideo;
  if (!video) {
    throw new Error(
      'YouTube Shorts requires a 9:16 vertical MP4 video (payload.verticalVideo is missing).',
    );
  }
  if (
    video.durationSec !== undefined &&
    video.durationSec > YOUTUBE_SHORTS_LIMITS.maxDurationSec
  ) {
    throw new Error(
      `Video duration (${video.durationSec}s) exceeds the ${YOUTUBE_SHORTS_LIMITS.maxDurationSec}s YouTube Shorts limit.`,
    );
  }

  try {
    const localBytes = await readVideoFile(video.filePath);
    if (localBytes.byteLength > 0) return localBytes;
  } catch {
    // Fall back to hosted video URL
  }

  const res = await fetchFn(video.publicUrl);
  if (!res.ok) {
    throw new Error(
      `YouTube Shorts could not read "${video.filePath}" or fetch "${video.publicUrl}" (HTTP ${res.status}).`,
    );
  }
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.byteLength === 0) {
    throw new Error(`YouTube Shorts video file is empty ("${video.publicUrl}").`);
  }
  return bytes;
}

export async function publishToYouTube(
  payload: PlatformPostPayload,
  options: YouTubePublishDeps,
): Promise<PlatformPublishOutcome> {
  const env = options.env ?? process.env;
  const log = options.logger ?? console.log;
  const fetchFn = options.fetchFn ?? fetch;
  const readVideoFile = options.readVideoFile ?? ((filePath: string) => readFile(filePath));

  if (!isPlatformFlagEnabled(YOUTUBE_ENV_FLAG, env)) {
    return { status: 'skipped', reason: `${YOUTUBE_ENV_FLAG} is not enabled` };
  }

  if (!payload.verticalVideo) {
    return {
      status: 'skipped',
      reason: 'no vertical MP4 video available for YouTube Shorts',
    };
  }

  const { privacyStatus, forcedPrivateByAuditGuard } = resolveYouTubePrivacyStatus(env);
  if (forcedPrivateByAuditGuard) {
    log(
      `[youtube] Warning: ${YOUTUBE_UNAUDITED_PRIVATE_NOTE} Forcing privacyStatus="private" because YOUTUBE_API_AUDITED is not set to "true".`,
    );
  }

  const metadata = buildYouTubeShortsMetadata(payload, privacyStatus);

  if (options.dryRun) {
    log(
      `[DRY_RUN][youtube] Would upload YouTube Short (${payload.verticalVideo.filePath}, privacy=${privacyStatus}, title="${metadata.snippet.title}"). ` +
        `Note: ${YOUTUBE_UNAUDITED_PRIVATE_NOTE}`,
    );
    return {
      status: 'ok',
      dryRun: true,
      format: 'video',
      detail: `dry-run short (privacy=${privacyStatus})`,
    };
  }

  const clientId = env.YOUTUBE_CLIENT_ID?.trim();
  const clientSecret = env.YOUTUBE_CLIENT_SECRET?.trim();
  const refreshToken = env.YOUTUBE_REFRESH_TOKEN?.trim();

  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error(
      'YouTube OAuth credentials missing. Set YOUTUBE_CLIENT_ID, YOUTUBE_CLIENT_SECRET, and YOUTUBE_REFRESH_TOKEN secrets (and complete a YouTube API Compliance Audit for public uploads).',
    );
  }

  const mp4Bytes = await loadVerticalVideoBytes(payload, fetchFn, readVideoFile);
  const accessToken = await exchangeYouTubeRefreshToken(
    clientId,
    clientSecret,
    refreshToken,
    fetchFn,
    env,
  );
  const secrets = [clientId, clientSecret, refreshToken, accessToken];

  // 1. Initiate resumable upload session
  let initRes: Response;
  try {
    initRes = await fetchFn(YOUTUBE_UPLOAD_API_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Length': String(mp4Bytes.byteLength),
        'X-Upload-Content-Type': 'video/mp4',
      },
      body: JSON.stringify(metadata),
    });
  } catch (error) {
    throw new Error(
      `YouTube resumable upload init network error: ${redactErrorMessage(error, env, secrets)}`,
    );
  }

  if (!initRes.ok) {
    const raw = await initRes.text().catch(() => '');
    throw new Error(
      `YouTube resumable upload init failed with HTTP ${initRes.status}${raw ? `: ${redactText(raw.slice(0, 220), env, secrets)}` : ''}`,
    );
  }

  const uploadLocation = initRes.headers.get('location')?.trim();
  if (!uploadLocation) {
    throw new Error('YouTube resumable upload init succeeded but response was missing Location header.');
  }

  // 2. Upload binary MP4 bytes
  let putRes: Response;
  try {
    putRes = await fetchFn(uploadLocation, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'video/mp4',
        'Content-Length': String(mp4Bytes.byteLength),
      },
      body: new Uint8Array(mp4Bytes),
    });
  } catch (error) {
    throw new Error(
      `YouTube video binary PUT network error: ${redactErrorMessage(error, env, secrets)}`,
    );
  }

  if (!putRes.ok) {
    const raw = await putRes.text().catch(() => '');
    throw new Error(
      `YouTube video upload failed with HTTP ${putRes.status}${raw ? `: ${redactText(raw.slice(0, 220), env, secrets)}` : ''}`,
    );
  }

  const created = (await putRes.json()) as YouTubeInsertResponse;
  const videoId = created.id?.trim();
  const actualPrivacy = created.status?.privacyStatus ?? privacyStatus;
  const postUrl = videoId ? `https://youtube.com/shorts/${encodeURIComponent(videoId)}` : undefined;

  log(
    `[youtube] Uploaded Short for "${payload.fullName}" (id=${videoId ?? 'created'}, privacy=${actualPrivacy}).`,
  );

  return {
    status: 'ok',
    dryRun: false,
    format: 'video',
    detail: videoId
      ? `uploaded short (${videoId}, privacy=${actualPrivacy})`
      : `uploaded short (privacy=${actualPrivacy})`,
    postUrl,
  };
}

export const youtubePlatform: PlatformPublisher = {
  name: 'youtube',
  envFlag: YOUTUBE_ENV_FLAG,

  isEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
    return isPlatformFlagEnabled(YOUTUBE_ENV_FLAG, env);
  },

  async publish(
    payload: PlatformPostPayload,
    options: PlatformPublishOptions,
  ): Promise<PlatformPublishOutcome> {
    return publishToYouTube(payload, options);
  },
};
