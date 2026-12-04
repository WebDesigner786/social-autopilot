import type { FetchLike } from './github.js';
import type { PlatformName, PlatformPostPayload } from './platforms/types.js';
import { redactErrorMessage } from './redact.js';

/** Platforms whose APIs (or our LinkedIn fallback) fetch media from the public URL. */
export const URL_FETCHING_PLATFORMS: readonly PlatformName[] = ['facebook', 'instagram', 'linkedin'];

export const DEFAULT_MEDIA_READY_TIMEOUT_SECONDS = 300;
export const DEFAULT_MEDIA_READY_INTERVAL_SECONDS = 15;

export interface MediaProbeResult {
  url: string;
  ok: boolean;
  status?: number;
  contentType?: string;
  reason?: string;
}

export interface WaitForMediaOptions {
  fetchFn?: FetchLike;
  timeoutMs?: number;
  intervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  logger?: (message: string) => void;
}

export interface WaitForMediaResult {
  ok: boolean;
  waitedMs: number;
  attempts: number;
  notReady: MediaProbeResult[];
}

/** Expected MIME family for a media URL, from its file extension. */
export function expectedMediaType(url: string): 'image' | 'video' | undefined {
  const pathname = (() => {
    try {
      return new URL(url).pathname.toLowerCase();
    } catch {
      return url.toLowerCase();
    }
  })();
  if (/\.(?:jpe?g|png|webp)$/.test(pathname)) return 'image';
  if (/\.(?:mp4|mov|m4v)$/.test(pathname)) return 'video';
  return undefined;
}

/**
 * One readiness probe: HEAD (falling back to a 1-byte ranged GET when HEAD is not allowed).
 * Ready means HTTP 200/206 and, when the extension is known, a matching image/* or video/* type.
 */
export async function probeMediaUrl(url: string, fetchFn: FetchLike = fetch): Promise<MediaProbeResult> {
  if (!/^https?:\/\//i.test(url.trim())) {
    return { url, ok: false, reason: `not a public HTTP(S) URL` };
  }
  try {
    let res = await fetchFn(url, { method: 'HEAD' });
    if (res.status === 405 || res.status === 501) {
      res = await fetchFn(url, { method: 'GET', headers: { Range: 'bytes=0-0' } });
    }
    const contentType = res.headers.get('content-type')?.toLowerCase().trim() ?? '';
    if (res.status !== 200 && res.status !== 206) {
      return { url, ok: false, status: res.status, contentType, reason: `HTTP ${res.status}` };
    }
    const expected = expectedMediaType(url);
    if (expected && !contentType.startsWith(`${expected}/`)) {
      return {
        url,
        ok: false,
        status: res.status,
        contentType,
        reason: `content-type "${contentType || 'missing'}" is not ${expected}/*`,
      };
    }
    return { url, ok: true, status: res.status, contentType };
  } catch (error) {
    return { url, ok: false, reason: `network error: ${redactErrorMessage(error)}` };
  }
}

/** All public media URLs a payload may hand to a platform (deduplicated, in payload order). */
export function collectPayloadMediaUrls(payload: PlatformPostPayload): string[] {
  const urls = [
    payload.verticalVideo?.publicUrl,
    payload.landscapeVideo?.publicUrl,
    payload.coverImageUrl,
    payload.portraitImageUrl,
    payload.landscapeImageUrl,
    ...(payload.carouselSlides?.map((s) => s.publicUrl) ?? []),
  ];
  return [...new Set(urls.filter((u): u is string => typeof u === 'string' && /^https?:\/\//i.test(u)))];
}

/**
 * Polls until every URL is ready or the timeout elapses. GitHub Pages deploys can lag minutes
 * behind the gh-pages push, and Meta rejects (or caches a failure for) URLs that are not live yet.
 */
export async function waitForMediaUrls(
  urls: readonly string[],
  options: WaitForMediaOptions = {},
): Promise<WaitForMediaResult> {
  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_MEDIA_READY_TIMEOUT_SECONDS * 1000;
  const intervalMs = options.intervalMs ?? DEFAULT_MEDIA_READY_INTERVAL_SECONDS * 1000;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = options.now ?? (() => Date.now());
  const start = now();

  let pending = [...new Set(urls)];
  let lastResults: MediaProbeResult[] = [];
  let attempts = 0;

  while (pending.length > 0) {
    attempts += 1;
    lastResults = await Promise.all(pending.map((u) => probeMediaUrl(u, fetchFn)));
    pending = lastResults.filter((r) => !r.ok).map((r) => r.url);
    if (pending.length === 0) break;

    const waited = now() - start;
    if (waited + intervalMs > timeoutMs) {
      return {
        ok: false,
        waitedMs: waited,
        attempts,
        notReady: lastResults.filter((r) => !r.ok),
      };
    }
    options.logger?.(
      `[media-ready] ${pending.length} media URL(s) not ready yet (attempt ${attempts}, ${Math.round(waited / 1000)}s elapsed): ${lastResults
        .filter((r) => !r.ok)
        .map((r) => `${r.url} (${r.reason})`)
        .join('; ')}`,
    );
    await sleep(intervalMs);
  }

  return { ok: true, waitedMs: now() - start, attempts, notReady: [] };
}

export function formatMediaNotReadyError(platform: string, result: WaitForMediaResult): string {
  const list = result.notReady.map((r) => `${r.url} (${r.reason})`).join('; ');
  return `${platform}: hosted media not reachable after ${Math.round(result.waitedMs / 1000)}s (${result.attempts} checks), so the API was not called: ${list}. Check that the gh-pages publish step succeeded and GitHub Pages finished deploying, then re-run this platform.`;
}
