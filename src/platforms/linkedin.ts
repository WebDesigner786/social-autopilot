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

export const LINKEDIN_ENV_FLAG = 'ENABLE_LINKEDIN';
export const LINKEDIN_API_BASE = 'https://api.linkedin.com/rest';
export const DEFAULT_LINKEDIN_VERSION = '202611';
export const LINKEDIN_PROTOCOL_VERSION = '2.0.0';

const PERSON_URN_RE = /^urn:li:person:[A-Za-z0-9_-]+$/;

export interface LinkedInPublishDeps extends PlatformPublishOptions {
  fetchFn?: FetchLike;
  readImageFile?: (filePath: string) => Promise<Buffer>;
}

interface InitializeUploadResponse {
  value?: {
    uploadUrl?: string;
    image?: string;
  };
}

export function getLinkedInVersion(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.LINKEDIN_API_VERSION?.trim();
  return configured && /^\d{6}$/.test(configured) ? configured : DEFAULT_LINKEDIN_VERSION;
}

export function buildLinkedInRestHeaders(
  accessToken: string,
  version: string,
  contentType?: string,
): Record<string, string> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${accessToken}`,
    'LinkedIn-Version': version,
    'X-Restli-Protocol-Version': LINKEDIN_PROTOCOL_VERSION,
  };
  if (contentType) {
    headers['Content-Type'] = contentType;
  }
  return headers;
}

export function ensureCommentaryHasLink(text: string, primaryLink: string): string {
  const trimmedText = text.trim();
  const trimmedLink = primaryLink.trim();
  if (!trimmedLink) {
    return trimmedText;
  }
  if (trimmedText.includes(trimmedLink)) {
    return trimmedText;
  }
  return `${trimmedText}\n\n${trimmedLink}`;
}

export function buildLinkedInPostBody(
  authorUrn: string,
  commentary: string,
  imageUrn: string,
  cardTitle: string,
  cardTagline: string,
) {
  const altText = cardTagline.trim()
    ? `${cardTitle.trim()} — ${cardTagline.trim()}`.slice(0, 300)
    : cardTitle.trim().slice(0, 300);

  return {
    author: authorUrn,
    commentary,
    visibility: 'PUBLIC',
    distribution: {
      feedDistribution: 'MAIN_FEED',
      targetEntities: [],
      thirdPartyDistributionChannels: [],
    },
    content: {
      media: {
        title: cardTitle.trim().slice(0, 200),
        altText,
        id: imageUrn,
      },
    },
    lifecycleState: 'PUBLISHED',
    isReshareDisabledByAuthor: false,
  };
}

async function formatLinkedInError(
  step: string,
  response: Response,
  env: NodeJS.ProcessEnv,
  secrets: readonly (string | undefined)[],
): Promise<Error> {
  if (response.status === 401) {
    return new Error(
      `LinkedIn ${step} failed (HTTP 401): token expired, re-run npm run auth:linkedin`,
    );
  }

  let apiMessage = '';
  try {
    const raw = await response.text();
    if (raw.trim()) {
      try {
        const parsed = JSON.parse(raw) as { message?: unknown; errorDetails?: unknown };
        if (typeof parsed.message === 'string' && parsed.message.trim()) {
          apiMessage = `: ${redactText(parsed.message.trim(), env, secrets)}`;
        } else {
          apiMessage = `: ${redactText(raw.trim().slice(0, 200), env, secrets)}`;
        }
      } catch {
        apiMessage = `: ${redactText(raw.trim().slice(0, 200), env, secrets)}`;
      }
    }
  } catch {
    // Ignore body read failures
  }

  return new Error(`LinkedIn ${step} failed with HTTP ${response.status}${apiMessage}`);
}

async function loadLandscapeJpegBytes(
  payload: PlatformPostPayload,
  fetchFn: FetchLike,
  readImageFile: (filePath: string) => Promise<Buffer>,
): Promise<Buffer> {
  try {
    const localBytes = await readImageFile(payload.landscapeImagePath);
    if (localBytes.byteLength > 0) {
      return localBytes;
    }
  } catch {
    // Fall back to public raw GitHub image URL if local file is unavailable
  }

  const response = await fetchFn(payload.landscapeImageUrl);
  if (!response.ok) {
    throw new Error(
      `LinkedIn could not read landscape card from "${payload.landscapeImagePath}" or fetch "${payload.landscapeImageUrl}" (HTTP ${response.status}).`,
    );
  }

  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.byteLength === 0) {
    throw new Error(`LinkedIn landscape card image is empty ("${payload.landscapeImageUrl}").`);
  }
  return bytes;
}

export async function publishToLinkedIn(
  payload: PlatformPostPayload,
  options: LinkedInPublishDeps,
): Promise<PlatformPublishOutcome> {
  const env = options.env ?? process.env;
  const log = options.logger ?? console.log;
  const fetchFn = options.fetchFn ?? fetch;
  const readImageFile = options.readImageFile ?? ((filePath: string) => readFile(filePath));
  const version = getLinkedInVersion(env);

  if (!isPlatformFlagEnabled(LINKEDIN_ENV_FLAG, env)) {
    return { status: 'skipped', reason: `${LINKEDIN_ENV_FLAG} is not enabled` };
  }

  if (!payload.text.trim()) {
    throw new Error('LinkedIn post text is empty; refusing to publish.');
  }

  const commentary = ensureCommentaryHasLink(payload.text, payload.primaryLink);
  const authorUrn = env.LINKEDIN_PERSON_URN?.trim() || '';

  if (options.dryRun) {
    log(
      `[DRY_RUN][linkedin] Would initialize image upload, upload 1200x630 JPEG (${payload.landscapeImagePath}), ` +
        `and create post via /rest/posts (LinkedIn-Version=${version}, author=${authorUrn || '<LINKEDIN_PERSON_URN unset>'}, ` +
        `chars=${commentary.length}):\n${commentary}`,
    );
    return {
      status: 'ok',
      dryRun: true,
      detail: `dry-run (LinkedIn-Version=${version})`,
    };
  }

  const accessToken = env.LINKEDIN_ACCESS_TOKEN?.trim();
  if (!accessToken) {
    throw new Error(
      'LINKEDIN_ACCESS_TOKEN is not set. Run "npm run auth:linkedin" and set the LINKEDIN_ACCESS_TOKEN secret.',
    );
  }
  if (!authorUrn) {
    throw new Error(
      'LINKEDIN_PERSON_URN is not set. Run "npm run auth:linkedin" and set the LINKEDIN_PERSON_URN secret (urn:li:person:<id>).',
    );
  }
  if (!PERSON_URN_RE.test(authorUrn)) {
    throw new Error(
      `Invalid LINKEDIN_PERSON_URN "${authorUrn}". Expected format "urn:li:person:<id>".`,
    );
  }

  // 1. Load 1200x630 JPEG card bytes
  const jpegBytes = await loadLandscapeJpegBytes(payload, fetchFn, readImageFile);

  // 2. Initialize image upload via Images API
  let initResponse: Response;
  try {
    initResponse = await fetchFn(`${LINKEDIN_API_BASE}/images?action=initializeUpload`, {
      method: 'POST',
      headers: buildLinkedInRestHeaders(accessToken, version, 'application/json'),
      body: JSON.stringify({
        initializeUploadRequest: {
          owner: authorUrn,
        },
      }),
    });
  } catch (error) {
    throw new Error(
      `LinkedIn image initializeUpload network error: ${redactErrorMessage(error, env, [accessToken])}`,
    );
  }

  if (!initResponse.ok) {
    throw await formatLinkedInError('image initializeUpload', initResponse, env, [accessToken]);
  }

  const initPayload = (await initResponse.json()) as InitializeUploadResponse;
  const uploadUrl = initPayload.value?.uploadUrl?.trim();
  const imageUrn = initPayload.value?.image?.trim();
  if (!uploadUrl || !imageUrn) {
    throw new Error(
      'LinkedIn image initializeUpload returned an unexpected response missing uploadUrl or image URN.',
    );
  }

  // 3. Upload raw JPEG bytes to LinkedIn's uploadUrl
  let uploadResponse: Response;
  try {
    uploadResponse = await fetchFn(uploadUrl, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'image/jpeg',
      },
      body: new Uint8Array(jpegBytes),
    });
  } catch (error) {
    throw new Error(
      `LinkedIn image binary upload network error: ${redactErrorMessage(error, env, [accessToken])}`,
    );
  }

  if (!uploadResponse.ok) {
    throw await formatLinkedInError('image binary upload', uploadResponse, env, [accessToken]);
  }

  // 4. Create the post via Posts API
  const postBody = buildLinkedInPostBody(
    authorUrn,
    commentary,
    imageUrn,
    payload.cardTitle,
    payload.cardTagline,
  );

  let postResponse: Response;
  try {
    postResponse = await fetchFn(`${LINKEDIN_API_BASE}/posts`, {
      method: 'POST',
      headers: buildLinkedInRestHeaders(accessToken, version, 'application/json'),
      body: JSON.stringify(postBody),
    });
  } catch (error) {
    throw new Error(
      `LinkedIn post creation network error: ${redactErrorMessage(error, env, [accessToken])}`,
    );
  }

  if (!postResponse.ok) {
    throw await formatLinkedInError('post creation', postResponse, env, [accessToken]);
  }

  const postId = postResponse.headers.get('x-restli-id')?.trim();
  const postUrl = postId
    ? `https://www.linkedin.com/feed/update/${encodeURIComponent(postId)}/`
    : undefined;
  log(
    `[linkedin] Published post for "${payload.fullName}" (postId=${postId ?? 'created'}, image=${imageUrn}, LinkedIn-Version=${version}).`,
  );

  return {
    status: 'ok',
    dryRun: false,
    detail: postId ? `published (${postId})` : 'published',
    postUrl,
  };
}

export const linkedinPlatform: PlatformPublisher = {
  name: 'linkedin',
  envFlag: LINKEDIN_ENV_FLAG,

  isEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
    return isPlatformFlagEnabled(LINKEDIN_ENV_FLAG, env);
  },

  async publish(
    payload: PlatformPostPayload,
    options: PlatformPublishOptions,
  ): Promise<PlatformPublishOutcome> {
    return publishToLinkedIn(payload, options);
  },
};
