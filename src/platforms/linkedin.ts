import { withVideoDisclosure } from "../disclosure.js";

import { readFile } from "node:fs/promises";
import type { FetchLike } from "../github.js";
import { redactErrorMessage, redactText } from "../redact.js";
import {
  isPlatformFlagEnabled,
  type CarouselSlideAsset,
  type PlatformPostPayload,
  type PlatformPublishOptions,
  type PlatformPublishOutcome,
  type PlatformPublisher,
  type PostMediaFormat,
  type VideoAssetRef,
} from "./types.js";

/** LinkedIn post commentary limit (characters). */
export const LINKEDIN_COMMENTARY_MAX = 3000;

export const LINKEDIN_ENV_FLAG = "ENABLE_LINKEDIN";
export const LINKEDIN_API_BASE = "https://api.linkedin.com/rest";
export const DEFAULT_LINKEDIN_VERSION = "202611";
export const LINKEDIN_PROTOCOL_VERSION = "2.0.0";
export const LINKEDIN_VIDEO_POLL_INTERVAL_MS = 3_000;
export const LINKEDIN_VIDEO_POLL_TIMEOUT_MS = 120_000;
export const LINKEDIN_MULTI_IMAGE_MIN = 2;
export const LINKEDIN_MULTI_IMAGE_MAX = 20;

const PERSON_URN_RE = /^urn:li:person:[A-Za-z0-9_-]+$/;

export interface LinkedInPublishDeps extends PlatformPublishOptions {
  fetchFn?: FetchLike;
  readImageFile?: (filePath: string) => Promise<Buffer>;
  readVideoFile?: (filePath: string) => Promise<Buffer>;
  pollIntervalMs?: number;
  videoTimeoutMs?: number;
  sleepFn?: (ms: number) => Promise<void>;
  nowFn?: () => number;
}

interface InitializeImageUploadResponse {
  value?: {
    uploadUrl?: string;
    image?: string;
  };
}

interface VideoUploadInstruction {
  uploadUrl?: string;
  firstByte?: number;
  lastByte?: number;
}

interface InitializeVideoUploadResponse {
  value?: {
    video?: string;
    uploadToken?: string;
    uploadInstructions?: VideoUploadInstruction[];
  };
}

interface VideoStatusResponse {
  status?: string;
  processingFailureReason?: string;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function getLinkedInVersion(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const configured = env.LINKEDIN_API_VERSION?.trim();
  return configured && /^\d{6}$/.test(configured)
    ? configured
    : DEFAULT_LINKEDIN_VERSION;
}

export function buildLinkedInRestHeaders(
  accessToken: string,
  version: string,
  contentType?: string,
): Record<string, string> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${accessToken}`,
    "LinkedIn-Version": version,
    "X-Restli-Protocol-Version": LINKEDIN_PROTOCOL_VERSION,
  };
  if (contentType) {
    headers["Content-Type"] = contentType;
  }
  return headers;
}

/**
 * LinkedIn Posts API `commentary` is parsed as "little text format"
 * (https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/little-text-format):
 * the characters | { } @ [ ] ( ) < > #  * _ ~ are reserved and "need to be escaped with a backslash,
 * even if those characters are not used in one of the supported elements or templates".
 * Unescaped, LinkedIn drops text: live test 2026-12-05 posted "Voiceover: AI-generated" and lost
 * " (text-to-speech)." onward.
 *
 * Everything reserved is escaped, except a "#" that starts a hashtag (start of text or after
 * whitespace/opening punctuation, followed by letters/digits), which is kept as a HashtagElement
 * ("#" SINGLE_WORD) so intentional hashtags stay clickable. The pipeline never emits mentions,
 * so "@" is always escaped. Apply exactly once, to the final plain-text caption.
 */
const LITTLE_TEXT_RESERVED = new Set([
  "|",
  "{",
  "}",
  "@",
  "[",
  "]",
  "(",
  ")",
  "<",
  ">",
  "#",
  "\\",
  "*",
  "_",
  "~",
]);

export function escapeLinkedInLittleText(text: string): string {
  const chars = [...text];
  let out = "";
  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i]!;
    if (ch === "#") {
      const prev = chars[i - 1];
      const next = chars[i + 1];
      const atWordStart = prev === undefined || /[\s([{"'“‘]/u.test(prev);
      if (atWordStart && next !== undefined && /[\p{L}\p{N}]/u.test(next)) {
        out += ch;
        continue;
      }
    }
    out += LITTLE_TEXT_RESERVED.has(ch) ? `\\${ch}` : ch;
  }
  return out;
}

export function ensureCommentaryHasLink(
  text: string,
  primaryLink: string,
): string {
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
    commentary: escapeLinkedInLittleText(commentary),
    visibility: "PUBLIC",
    distribution: {
      feedDistribution: "MAIN_FEED",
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
    lifecycleState: "PUBLISHED",
    isReshareDisabledByAuthor: false,
  };
}

export function buildLinkedInVideoPostBody(
  authorUrn: string,
  commentary: string,
  videoUrn: string,
  cardTitle: string,
) {
  return {
    author: authorUrn,
    commentary: escapeLinkedInLittleText(commentary),
    visibility: "PUBLIC",
    distribution: {
      feedDistribution: "MAIN_FEED",
      targetEntities: [],
      thirdPartyDistributionChannels: [],
    },
    content: {
      media: {
        title: cardTitle.trim().slice(0, 200),
        id: videoUrn,
      },
    },
    lifecycleState: "PUBLISHED",
    isReshareDisabledByAuthor: false,
  };
}

export function buildLinkedInMultiImagePostBody(
  authorUrn: string,
  commentary: string,
  images: ReadonlyArray<{ id: string; altText: string }>,
) {
  return {
    author: authorUrn,
    commentary: escapeLinkedInLittleText(commentary),
    visibility: "PUBLIC",
    distribution: {
      feedDistribution: "MAIN_FEED",
      targetEntities: [],
      thirdPartyDistributionChannels: [],
    },
    content: {
      multiImage: {
        images: images.map((img) => ({
          id: img.id,
          altText: img.altText.slice(0, 300),
        })),
      },
    },
    lifecycleState: "PUBLISHED",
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

  let apiMessage = "";
  try {
    const raw = await response.text();
    if (raw.trim()) {
      try {
        const parsed = JSON.parse(raw) as {
          message?: unknown;
          errorDetails?: unknown;
        };
        if (typeof parsed.message === "string" && parsed.message.trim()) {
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

  return new Error(
    `LinkedIn ${step} failed with HTTP ${response.status}${apiMessage}`,
  );
}

async function loadBinaryAsset(
  localPath: string,
  publicUrl: string,
  label: string,
  fetchFn: FetchLike,
  readLocalFile: (filePath: string) => Promise<Buffer>,
): Promise<Buffer> {
  try {
    const localBytes = await readLocalFile(localPath);
    if (localBytes.byteLength > 0) {
      return localBytes;
    }
  } catch {
    // Fall back to public hosted URL if local file is unavailable
  }

  const response = await fetchFn(publicUrl);
  if (!response.ok) {
    throw new Error(
      `LinkedIn could not read ${label} from "${localPath}" or fetch "${publicUrl}" (HTTP ${response.status}).`,
    );
  }

  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.byteLength === 0) {
    throw new Error(`LinkedIn ${label} is empty ("${publicUrl}").`);
  }
  return bytes;
}

async function uploadSingleLinkedInImage(
  jpegBytes: Buffer,
  authorUrn: string,
  accessToken: string,
  version: string,
  fetchFn: FetchLike,
  env: NodeJS.ProcessEnv,
): Promise<string> {
  let initResponse: Response;
  try {
    initResponse = await fetchFn(
      `${LINKEDIN_API_BASE}/images?action=initializeUpload`,
      {
        method: "POST",
        headers: buildLinkedInRestHeaders(
          accessToken,
          version,
          "application/json",
        ),
        body: JSON.stringify({
          initializeUploadRequest: {
            owner: authorUrn,
          },
        }),
      },
    );
  } catch (error) {
    throw new Error(
      `LinkedIn image initializeUpload network error: ${redactErrorMessage(error, env, [accessToken])}`,
    );
  }

  if (!initResponse.ok) {
    throw await formatLinkedInError(
      "image initializeUpload",
      initResponse,
      env,
      [accessToken],
    );
  }

  const initPayload =
    (await initResponse.json()) as InitializeImageUploadResponse;
  const uploadUrl = initPayload.value?.uploadUrl?.trim();
  const imageUrn = initPayload.value?.image?.trim();
  if (!uploadUrl || !imageUrn) {
    throw new Error(
      "LinkedIn image initializeUpload returned an unexpected response missing uploadUrl or image URN.",
    );
  }

  let uploadResponse: Response;
  try {
    uploadResponse = await fetchFn(uploadUrl, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "image/jpeg",
      },
      body: new Uint8Array(jpegBytes),
    });
  } catch (error) {
    throw new Error(
      `LinkedIn image binary upload network error: ${redactErrorMessage(error, env, [accessToken])}`,
    );
  }

  if (!uploadResponse.ok) {
    throw await formatLinkedInError(
      "image binary upload",
      uploadResponse,
      env,
      [accessToken],
    );
  }

  return imageUrn;
}

async function uploadLinkedInNativeVideo(
  mp4Bytes: Buffer,
  authorUrn: string,
  accessToken: string,
  version: string,
  ctx: {
    fetchFn: FetchLike;
    env: NodeJS.ProcessEnv;
    pollIntervalMs: number;
    videoTimeoutMs: number;
    sleepFn: (ms: number) => Promise<void>;
    nowFn: () => number;
  },
): Promise<string> {
  // 1. Initialize chunked video upload
  let initRes: Response;
  try {
    initRes = await ctx.fetchFn(
      `${LINKEDIN_API_BASE}/videos?action=initializeUpload`,
      {
        method: "POST",
        headers: buildLinkedInRestHeaders(
          accessToken,
          version,
          "application/json",
        ),
        body: JSON.stringify({
          initializeUploadRequest: {
            owner: authorUrn,
            fileSizeBytes: mp4Bytes.byteLength,
            uploadCaptions: false,
            uploadThumbnail: false,
          },
        }),
      },
    );
  } catch (error) {
    throw new Error(
      `LinkedIn video initializeUpload network error: ${redactErrorMessage(error, ctx.env, [accessToken])}`,
    );
  }

  if (!initRes.ok) {
    throw await formatLinkedInError(
      "video initializeUpload",
      initRes,
      ctx.env,
      [accessToken],
    );
  }

  const initData = (await initRes.json()) as InitializeVideoUploadResponse;
  const videoUrn = initData.value?.video?.trim();
  const uploadToken = initData.value?.uploadToken ?? "";
  const instructions = initData.value?.uploadInstructions ?? [];
  if (!videoUrn || instructions.length === 0) {
    throw new Error(
      "LinkedIn video initializeUpload response missing video URN or uploadInstructions.",
    );
  }

  // 2. Chunked PUT per uploadInstruction, collecting ETags in exact order
  const uploadedPartIds: string[] = [];
  for (let i = 0; i < instructions.length; i += 1) {
    const instr = instructions[i]!;
    const partUrl = instr.uploadUrl?.trim();
    const firstByte = instr.firstByte ?? 0;
    const lastByte = instr.lastByte ?? mp4Bytes.byteLength - 1;
    if (
      !partUrl ||
      firstByte < 0 ||
      lastByte < firstByte ||
      firstByte >= mp4Bytes.byteLength
    ) {
      throw new Error(
        `LinkedIn video upload instruction ${i + 1} has invalid URL or byte range.`,
      );
    }

    const sliceEnd = Math.min(mp4Bytes.byteLength, lastByte + 1);
    const chunk = mp4Bytes.subarray(firstByte, sliceEnd);

    let putRes: Response;
    try {
      putRes = await ctx.fetchFn(partUrl, {
        method: "PUT",
        headers: {
          "Content-Type": "application/octet-stream",
        },
        body: new Uint8Array(chunk),
      });
    } catch (error) {
      throw new Error(
        `LinkedIn video chunk ${i + 1}/${instructions.length} PUT network error: ${redactErrorMessage(error, ctx.env, [accessToken])}`,
      );
    }

    if (!putRes.ok) {
      throw await formatLinkedInError(
        `video chunk ${i + 1}/${instructions.length} upload`,
        putRes,
        ctx.env,
        [accessToken],
      );
    }

    const etag =
      putRes.headers.get("etag")?.trim() || putRes.headers.get("ETag")?.trim();
    if (!etag) {
      throw new Error(
        `LinkedIn video chunk ${i + 1}/${instructions.length} PUT succeeded without returning an ETag header.`,
      );
    }
    uploadedPartIds.push(etag);
  }

  // 3. Finalize upload
  let finalizeRes: Response;
  try {
    finalizeRes = await ctx.fetchFn(
      `${LINKEDIN_API_BASE}/videos?action=finalizeUpload`,
      {
        method: "POST",
        headers: buildLinkedInRestHeaders(
          accessToken,
          version,
          "application/json",
        ),
        body: JSON.stringify({
          finalizeUploadRequest: {
            video: videoUrn,
            uploadToken,
            uploadedPartIds,
          },
        }),
      },
    );
  } catch (error) {
    throw new Error(
      `LinkedIn video finalizeUpload network error: ${redactErrorMessage(error, ctx.env, [accessToken])}`,
    );
  }

  if (!finalizeRes.ok) {
    throw await formatLinkedInError(
      "video finalizeUpload",
      finalizeRes,
      ctx.env,
      [accessToken],
    );
  }

  // 4. Poll GET /rest/videos/{encodedUrn} until AVAILABLE
  const startMs = ctx.nowFn();
  let lastStatus = "WAITING_UPLOAD";
  while (true) {
    let statusRes: Response;
    try {
      statusRes = await ctx.fetchFn(
        `${LINKEDIN_API_BASE}/videos/${encodeURIComponent(videoUrn)}`,
        {
          method: "GET",
          headers: buildLinkedInRestHeaders(accessToken, version),
        },
      );
    } catch (error) {
      throw new Error(
        `LinkedIn video status poll network error: ${redactErrorMessage(error, ctx.env, [accessToken])}`,
      );
    }

    if (!statusRes.ok) {
      throw await formatLinkedInError("video status poll", statusRes, ctx.env, [
        accessToken,
      ]);
    }

    const statusData = (await statusRes.json()) as VideoStatusResponse;
    const status = statusData.status?.trim().toUpperCase() || "";
    if (status) lastStatus = status;

    if (status === "AVAILABLE") {
      return videoUrn;
    }
    if (status === "PROCESSING_FAILED" || status === "FAILED") {
      throw new Error(
        `LinkedIn video ${videoUrn} processing failed (${statusData.processingFailureReason ?? status}).`,
      );
    }

    const elapsedMs = ctx.nowFn() - startMs;
    if (elapsedMs >= ctx.videoTimeoutMs) {
      throw new Error(
        `LinkedIn video ${videoUrn} timed out after ${Math.round(ctx.videoTimeoutMs / 1000)}s waiting for AVAILABLE (last status: ${lastStatus}).`,
      );
    }

    const remaining = ctx.videoTimeoutMs - elapsedMs;
    await ctx.sleepFn(Math.min(ctx.pollIntervalMs, Math.max(1, remaining)));
  }
}

async function createLinkedInPost(
  postBody: Record<string, unknown>,
  accessToken: string,
  version: string,
  fetchFn: FetchLike,
  env: NodeJS.ProcessEnv,
): Promise<{ postId?: string; postUrl?: string }> {
  let postResponse: Response;
  try {
    postResponse = await fetchFn(`${LINKEDIN_API_BASE}/posts`, {
      method: "POST",
      headers: buildLinkedInRestHeaders(
        accessToken,
        version,
        "application/json",
      ),
      body: JSON.stringify(postBody),
    });
  } catch (error) {
    throw new Error(
      `LinkedIn post creation network error: ${redactErrorMessage(error, env, [accessToken])}`,
    );
  }

  if (!postResponse.ok) {
    throw await formatLinkedInError("post creation", postResponse, env, [
      accessToken,
    ]);
  }

  const postId = postResponse.headers.get("x-restli-id")?.trim();
  const postUrl = postId
    ? `https://www.linkedin.com/feed/update/${encodeURIComponent(postId)}/`
    : undefined;
  return { postId, postUrl };
}

export function resolveLinkedInFormatPlan(
  payload: PlatformPostPayload,
): PostMediaFormat[] {
  const hasVideo = Boolean(payload.landscapeVideo || payload.verticalVideo);
  const hasMultiImage =
    Array.isArray(payload.carouselSlides) &&
    payload.carouselSlides.length >= LINKEDIN_MULTI_IMAGE_MIN;

  if (payload.preferredFormat === "image") {
    return ["image"];
  }
  if (payload.preferredFormat === "carousel") {
    return hasMultiImage ? ["carousel", "image"] : ["image"];
  }

  const plan: PostMediaFormat[] = [];
  if (hasVideo) plan.push("video");
  if (hasMultiImage) plan.push("carousel");
  plan.push("image");
  return plan;
}

export async function publishToLinkedIn(
  payload: PlatformPostPayload,
  options: LinkedInPublishDeps,
): Promise<PlatformPublishOutcome> {
  const env = options.env ?? process.env;
  const log = options.logger ?? console.log;
  const fetchFn = options.fetchFn ?? fetch;
  const readImageFile =
    options.readImageFile ?? ((filePath: string) => readFile(filePath));
  const readVideoFile =
    options.readVideoFile ?? ((filePath: string) => readFile(filePath));
  const pollIntervalMs =
    options.pollIntervalMs ?? LINKEDIN_VIDEO_POLL_INTERVAL_MS;
  const videoTimeoutMs =
    options.videoTimeoutMs ?? LINKEDIN_VIDEO_POLL_TIMEOUT_MS;
  const sleepFn = options.sleepFn ?? defaultSleep;
  const nowFn = options.nowFn ?? (() => Date.now());
  const version = getLinkedInVersion(env);

  if (!isPlatformFlagEnabled(LINKEDIN_ENV_FLAG, env)) {
    return { status: "skipped", reason: `${LINKEDIN_ENV_FLAG} is not enabled` };
  }

  if (!payload.text.trim()) {
    throw new Error("LinkedIn post text is empty; refusing to publish.");
  }

  const commentary = ensureCommentaryHasLink(payload.text, payload.primaryLink);
  const authorUrn = env.LINKEDIN_PERSON_URN?.trim() || "";
  const plan = resolveLinkedInFormatPlan(payload);
  const primaryFormat = plan[0]!;

  if (options.dryRun) {
    const dryRunCommentary =
      primaryFormat === "video"
        ? withVideoDisclosure(commentary, env, LINKEDIN_COMMENTARY_MAX)
        : commentary;
    const desc =
      primaryFormat === "video"
        ? `initialize chunked video upload (${(payload.landscapeVideo ?? payload.verticalVideo)?.filePath})`
        : primaryFormat === "carousel"
          ? `upload ${payload.carouselSlides?.length ?? 0} images for multiImage post`
          : `initialize image upload, upload 1200x630 JPEG (${payload.landscapeImagePath})`;
    log(
      `[DRY_RUN][linkedin] Would ${desc}, and create post via /rest/posts ` +
        `(LinkedIn-Version=${version}, author=${authorUrn || "<LINKEDIN_PERSON_URN unset>"}, chars=${dryRunCommentary.length}):\n${dryRunCommentary}`,
    );
    return {
      status: "ok",
      dryRun: true,
      format: primaryFormat,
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

  let firstFailure: { format: PostMediaFormat; reason: string } | undefined;
  let lastError: unknown;

  for (const format of plan) {
    try {
      if (format === "video") {
        const videoAsset: VideoAssetRef | undefined =
          payload.landscapeVideo ?? payload.verticalVideo;
        if (!videoAsset) continue;
        const mp4Bytes = await loadBinaryAsset(
          videoAsset.filePath,
          videoAsset.publicUrl,
          "video MP4",
          fetchFn,
          readVideoFile,
        );
        const videoUrn = await uploadLinkedInNativeVideo(
          mp4Bytes,
          authorUrn,
          accessToken,
          version,
          {
            fetchFn,
            env,
            pollIntervalMs,
            videoTimeoutMs,
            sleepFn,
            nowFn,
          },
        );
        const postBody = buildLinkedInVideoPostBody(
          authorUrn,
          withVideoDisclosure(commentary, env, LINKEDIN_COMMENTARY_MAX),
          videoUrn,
          payload.cardTitle,
        );
        const { postId, postUrl } = await createLinkedInPost(
          postBody,
          accessToken,
          version,
          fetchFn,
          env,
        );
        log(
          `[linkedin] Published native video post for "${payload.fullName}" (postId=${postId ?? "created"}, video=${videoUrn}, LinkedIn-Version=${version}).`,
        );
        return {
          status: "ok",
          dryRun: false,
          format: "video",
          detail: postId ? `published video (${postId})` : "published video",
          postUrl,
        };
      }

      if (format === "carousel") {
        const slides: CarouselSlideAsset[] = (
          payload.carouselSlides ?? []
        ).slice(0, LINKEDIN_MULTI_IMAGE_MAX);
        if (slides.length < LINKEDIN_MULTI_IMAGE_MIN) continue;

        const uploadedImages: Array<{ id: string; altText: string }> = [];
        for (let i = 0; i < slides.length; i += 1) {
          const slide = slides[i]!;
          const bytes = await loadBinaryAsset(
            slide.filePath,
            slide.publicUrl,
            `carousel image ${i + 1}`,
            fetchFn,
            readImageFile,
          );
          const imageUrn = await uploadSingleLinkedInImage(
            bytes,
            authorUrn,
            accessToken,
            version,
            fetchFn,
            env,
          );
          uploadedImages.push({
            id: imageUrn,
            altText:
              slide.altText?.trim() || `${payload.cardTitle} — Slide ${i + 1}`,
          });
        }

        const postBody = buildLinkedInMultiImagePostBody(
          authorUrn,
          commentary,
          uploadedImages,
        );
        const { postId, postUrl } = await createLinkedInPost(
          postBody,
          accessToken,
          version,
          fetchFn,
          env,
        );
        if (firstFailure) {
          await payload.onFallback?.({
            platform: "linkedin",
            fromFormat: firstFailure.format,
            toFormat: "carousel",
            reason: firstFailure.reason,
          });
        }
        log(
          `[linkedin] Published ${uploadedImages.length}-image post for "${payload.fullName}" (postId=${postId ?? "created"}, LinkedIn-Version=${version}).`,
        );
        return {
          status: "ok",
          dryRun: false,
          format: "carousel",
          ...(firstFailure ? { fallbackFrom: firstFailure } : {}),
          detail: postId
            ? `published multi-image (${postId})`
            : `published multi-image (${uploadedImages.length} images)`,
          postUrl,
        };
      }

      // Single 1200x630 JPEG card (default & ultimate fallback)
      const jpegBytes = await loadBinaryAsset(
        payload.landscapeImagePath,
        payload.landscapeImageUrl,
        "landscape card",
        fetchFn,
        readImageFile,
      );
      const imageUrn = await uploadSingleLinkedInImage(
        jpegBytes,
        authorUrn,
        accessToken,
        version,
        fetchFn,
        env,
      );
      const postBody = buildLinkedInPostBody(
        authorUrn,
        commentary,
        imageUrn,
        payload.cardTitle,
        payload.cardTagline,
      );
      const { postId, postUrl } = await createLinkedInPost(
        postBody,
        accessToken,
        version,
        fetchFn,
        env,
      );
      if (firstFailure) {
        await payload.onFallback?.({
          platform: "linkedin",
          fromFormat: firstFailure.format,
          toFormat: "image",
          reason: firstFailure.reason,
        });
      }
      log(
        `[linkedin] Published post for "${payload.fullName}" (postId=${postId ?? "created"}, image=${imageUrn}, LinkedIn-Version=${version}).`,
      );
      return {
        status: "ok",
        dryRun: false,
        format: "image",
        ...(firstFailure ? { fallbackFrom: firstFailure } : {}),
        detail: postId ? `published (${postId})` : "published",
        postUrl,
      };
    } catch (error) {
      lastError = error;
      const reason = redactErrorMessage(error, env, [accessToken]);
      if (!firstFailure) {
        firstFailure = { format, reason };
      }
      const hasMore = plan.indexOf(format) < plan.length - 1;
      if (hasMore) {
        log(
          `[linkedin] Format "${format}" failed (${reason}); falling back to next format...`,
        );
      }
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

export const linkedinPlatform: PlatformPublisher = {
  name: "linkedin",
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
