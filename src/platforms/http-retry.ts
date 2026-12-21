/**
 * Small, conservative retry wrapper for platform HTTP calls (QA audit 2026-12-22, fix 2).
 *
 * Rules (never risk a double post):
 * - Safe methods (GET, HEAD, OPTIONS, PUT: idempotent) are retried on a network error or on
 *   408/425/429/500/502/503/504.
 * - Everything else (POST: creates posts, containers, uploads) is retried ONLY on 429, which means
 *   the platform refused the request before doing anything. A POST that timed out, threw, or got a
 *   5xx is never retried here: it may have succeeded, and the queue-level retry plus the
 *   platform duplicate guard handle it as before.
 * - A request whose caller-provided AbortSignal fired is never retried.
 * - A request with a one-shot stream body is never retried.
 * - Retry-After (seconds or HTTP date) is honoured up to MAX_WAIT_MS; a longer wait returns the
 *   original response unchanged so the queue-level backoff takes over.
 * - At most 3 attempts in total. Logs never include query strings (Meta tokens live there).
 * - PLATFORM_HTTP_RETRY=false turns it off.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type RetryFetch = (input: any, init?: RequestInit) => Promise<Response>;

export interface HttpRetryOptions {
  env?: NodeJS.ProcessEnv;
  log?: (message: string) => void;
  sleepFn?: (ms: number) => Promise<void>;
  nowFn?: () => number;
  /** Delay before retry n (0-based). Defaults to [1000, 3000]. Its length + 1 = max attempts. */
  backoffMs?: readonly number[];
}

export const DEFAULT_BACKOFF_MS = [1000, 3000] as const;
export const MAX_WAIT_MS = 30_000;

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS', 'PUT']);
const SAFE_RETRY_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function isRetryDisabled(env: NodeJS.ProcessEnv): boolean {
  const v = env.PLATFORM_HTTP_RETRY?.trim().toLowerCase();
  return v === 'false' || v === '0' || v === 'off';
}

export function describeUrl(input: unknown): string {
  try {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : (input as { url?: string })?.url ?? '';
    const u = new URL(raw);
    return `${u.origin}${u.pathname}`;
  } catch {
    return '<url>';
  }
}

/** Parses Retry-After; returns ms to wait, or undefined when absent or unparsable. */
export function parseRetryAfterMs(value: string | null, nowMs: number): number | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
  const at = Date.parse(trimmed);
  if (Number.isNaN(at)) return undefined;
  return Math.max(0, at - nowMs);
}

function hasReplayableBody(init: RequestInit | undefined): boolean {
  const body = init?.body;
  if (body === undefined || body === null) return true;
  if (typeof body === 'string') return true;
  if (body instanceof URLSearchParams) return true;
  if (typeof FormData !== 'undefined' && body instanceof FormData) return true;
  if (typeof Blob !== 'undefined' && body instanceof Blob) return true;
  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return true;
  return false; // ReadableStream or unknown: one-shot
}

async function discard(res: Response): Promise<void> {
  try {
    await res.body?.cancel();
  } catch {
    /* ignore */
  }
}

export function withHttpRetry<F extends RetryFetch>(fetchFn: F, options: HttpRetryOptions = {}): F {
  const env = options.env ?? process.env;
  if (isRetryDisabled(env)) return fetchFn;
  const log = options.log ?? (() => {});
  const sleep = options.sleepFn ?? defaultSleep;
  const now = options.nowFn ?? (() => Date.now());
  const backoff = options.backoffMs ?? DEFAULT_BACKOFF_MS;

  const wrapped = async (input: Parameters<F>[0], init?: RequestInit): Promise<Response> => {
    const method = (init?.method ?? 'GET').toUpperCase();
    const safe = SAFE_METHODS.has(method);
    const replayable = hasReplayableBody(init);
    const where = `${method} ${describeUrl(input)}`;

    for (let attempt = 0; ; attempt += 1) {
      const canRetryMore = attempt < backoff.length && replayable;
      let res: Response;
      try {
        res = await fetchFn(input, init);
      } catch (error) {
        if (init?.signal?.aborted) throw error;
        if (!safe || !canRetryMore) throw error;
        const wait = backoff[attempt]!;
        log(`[http-retry] ${where} network error, retry ${attempt + 1}/${backoff.length} in ${wait}ms`);
        await sleep(wait);
        continue;
      }

      const retryable = safe ? SAFE_RETRY_STATUSES.has(res.status) : res.status === 429;
      if (!retryable || !canRetryMore || init?.signal?.aborted) return res;

      const hinted = parseRetryAfterMs(res.headers.get('retry-after'), now());
      if (hinted !== undefined && hinted > MAX_WAIT_MS) {
        log(`[http-retry] ${where} -> ${res.status}, Retry-After ${hinted}ms is too long; leaving it to the queue retry`);
        return res;
      }
      const wait = Math.max(hinted ?? 0, backoff[attempt]!);
      log(`[http-retry] ${where} -> ${res.status}, retry ${attempt + 1}/${backoff.length} in ${wait}ms`);
      await discard(res);
      await sleep(wait);
    }
  };
  return wrapped as unknown as F;
}
