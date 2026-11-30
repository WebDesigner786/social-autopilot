import type { FetchLike } from './github.js';
import { redactErrorMessage, redactText } from './redact.js';

export const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta';

export const DEFAULT_GEMINI_MAX_ATTEMPTS = 4;
/** Base delay for exponential backoff: 10s -> 20s -> 40s (+ jitter) ≈ 70–88s across 4 attempts */
export const DEFAULT_GEMINI_BASE_DELAY_MS = 10_000;
export const DEFAULT_GEMINI_MAX_TOTAL_DELAY_MS = 90_000;
export const DEFAULT_GEMINI_REQUEST_TIMEOUT_MS = 30_000;

export type GeminiModelSource = 'gemini' | 'gemini-fallback-model';

export interface GeminiRetryOptions {
  maxAttempts?: number;
  baseDelayMs?: number;
  maxTotalDelayMs?: number;
  requestTimeoutMs?: number;
  sleepFn?: (ms: number) => Promise<void>;
  rng?: () => number;
  logger?: (message: string) => void;
}

export interface GeminiContentMessage {
  role: 'user' | 'model';
  parts: Array<{ text: string }>;
}

export interface CallGeminiWithRetryParams {
  label: 'script' | 'brief' | 'copy';
  primaryModel: string;
  fallbackModel?: string;
  apiKey: string;
  systemPrompt: string;
  contents: GeminiContentMessage[];
  generationConfig: Record<string, unknown>;
  fetchFn?: FetchLike;
  retryOptions?: GeminiRetryOptions;
}

export interface CallGeminiWithRetryResult {
  text: string;
  model: string;
  source: GeminiModelSource;
  attempt: number;
  totalHttpAttempts: number;
}

interface GeminiRawResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{ text?: string }>;
    };
  }>;
  error?: { message?: string };
}

export function isRetryableGeminiStatus(status: number): boolean {
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

/**
 * Parses an HTTP Retry-After header (seconds or HTTP-date) into milliseconds.
 * Returns null if missing or unparseable.
 */
export function parseRetryAfterMs(
  headerValue: string | null | undefined,
  nowMs: number = Date.now(),
): number | null {
  const trimmed = headerValue?.trim();
  if (!trimmed) return null;

  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.round(seconds * 1000);
    }
    return null;
  }

  const parsedDate = Date.parse(trimmed);
  if (Number.isFinite(parsedDate)) {
    return Math.max(0, parsedDate - nowMs);
  }

  return null;
}

/**
 * Computes exponential backoff with jitter, honouring Retry-After when present
 * and respecting the remaining total backoff budget (~90s default).
 */
export function computeGeminiBackoffMs(params: {
  attempt: number;
  baseDelayMs: number;
  remainingBudgetMs: number;
  retryAfterMs?: number | null;
  rng?: () => number;
}): number {
  const { attempt, baseDelayMs, remainingBudgetMs, retryAfterMs, rng = Math.random } = params;
  if (remainingBudgetMs <= 0) return 0;

  if (retryAfterMs !== null && retryAfterMs !== undefined && Number.isFinite(retryAfterMs)) {
    return Math.min(Math.max(0, Math.round(retryAfterMs)), remainingBudgetMs);
  }

  const exponential = baseDelayMs * Math.pow(2, Math.max(0, attempt - 1));
  // Jitter in [0.85, 1.15] so retries spread out without starving the budget
  const jitterFactor = 0.85 + Math.min(1, Math.max(0, rng())) * 0.3;
  return Math.min(Math.round(exponential * jitterFactor), remainingBudgetMs);
}

function defaultSleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isTimeoutOrNetworkError(error: unknown): boolean {
  if (!(error instanceof Error)) return true;
  if (error.name === 'AbortError' || error.name === 'TimeoutError') return true;
  // Node fetch network errors are TypeError or carry a cause / code
  return true;
}

interface SingleModelAttemptResult {
  ok: true;
  text: string;
  attempt: number;
  httpAttempts: number;
}

interface SingleModelFailureResult {
  ok: false;
  errorMessage: string;
  httpAttempts: number;
}

async function callSingleModelWithBackoff(params: {
  label: string;
  model: string;
  roleTag: 'primary' | 'fallback-model';
  apiKey: string;
  systemPrompt: string;
  contents: GeminiContentMessage[];
  generationConfig: Record<string, unknown>;
  fetchFn: FetchLike;
  maxAttempts: number;
  baseDelayMs: number;
  maxTotalDelayMs: number;
  requestTimeoutMs: number;
  sleepFn: (ms: number) => Promise<void>;
  rng: () => number;
  logger: (message: string) => void;
}): Promise<SingleModelAttemptResult | SingleModelFailureResult> {
  const {
    label,
    model,
    roleTag,
    apiKey,
    systemPrompt,
    contents,
    generationConfig,
    fetchFn,
    maxAttempts,
    baseDelayMs,
    maxTotalDelayMs,
    requestTimeoutMs,
    sleepFn,
    rng,
    logger,
  } = params;

  const url = `${GEMINI_API_BASE}/models/${encodeURIComponent(model)}:generateContent`;
  let totalDelaySpentMs = 0;
  let lastError = `Gemini ${label} API failed on model ${model}`;
  let httpAttempts = 0;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    httpAttempts = attempt;
    let response: Response;
    try {
      response = await fetchFn(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({
          systemInstruction: {
            parts: [{ text: systemPrompt }],
          },
          contents,
          generationConfig,
        }),
        ...(requestTimeoutMs > 0 ? { signal: AbortSignal.timeout(requestTimeoutMs) } : {}),
      });
    } catch (error) {
      const safeErr = redactErrorMessage(error, process.env, [apiKey]);
      lastError = `Gemini ${label} API network/timeout error on ${model}: ${safeErr}`;
      if (attempt < maxAttempts && isTimeoutOrNetworkError(error)) {
        const remaining = maxTotalDelayMs - totalDelaySpentMs;
        const delayMs = computeGeminiBackoffMs({
          attempt,
          baseDelayMs,
          remainingBudgetMs: remaining,
          rng,
        });
        logger(
          `[gemini:${label}] model=${model} (${roleTag}) attempt ${attempt}/${maxAttempts} failed (${safeErr}); retrying in ${delayMs}ms`,
        );
        totalDelaySpentMs += delayMs;
        await sleepFn(delayMs);
        continue;
      }
      return { ok: false, errorMessage: lastError, httpAttempts };
    }

    if (!response.ok) {
      let details = '';
      try {
        const errBody = (await response.json()) as GeminiRawResponse;
        if (errBody.error?.message) {
          details = `: ${redactText(errBody.error.message, process.env, [apiKey])}`;
        }
      } catch {
        // Ignore non-JSON error body
      }
      lastError = `Gemini ${label} API failed with HTTP ${response.status} on ${model}${details}`;

      if (attempt < maxAttempts && isRetryableGeminiStatus(response.status)) {
        const retryAfterMs = parseRetryAfterMs(response.headers?.get?.('retry-after'));
        const remaining = maxTotalDelayMs - totalDelaySpentMs;
        const delayMs = computeGeminiBackoffMs({
          attempt,
          baseDelayMs,
          remainingBudgetMs: remaining,
          retryAfterMs,
          rng,
        });
        const retryAfterNote =
          retryAfterMs !== null ? ` (honouring Retry-After=${retryAfterMs}ms)` : '';
        logger(
          `[gemini:${label}] model=${model} (${roleTag}) attempt ${attempt}/${maxAttempts} returned HTTP ${response.status}; retrying in ${delayMs}ms${retryAfterNote}`,
        );
        totalDelaySpentMs += delayMs;
        await sleepFn(delayMs);
        continue;
      }

      return { ok: false, errorMessage: lastError, httpAttempts };
    }

    const payload = (await response.json()) as GeminiRawResponse;
    const text = (payload.candidates?.[0]?.content?.parts ?? [])
      .map((p) => (typeof p.text === 'string' ? p.text : ''))
      .join('')
      .trim();

    if (!text) {
      lastError = `Gemini ${label} API returned empty text on ${model}.`;
      return { ok: false, errorMessage: lastError, httpAttempts };
    }

    logger(
      `[gemini:${label}] succeeded with model=${model} (${roleTag}) on attempt ${attempt}/${maxAttempts}`,
    );
    return { ok: true, text, attempt, httpAttempts };
  }

  return { ok: false, errorMessage: lastError, httpAttempts };
}

/**
 * Calls the Gemini generateContent endpoint with exponential backoff + jitter on
 * HTTP 503/429/500/timeouts (honouring Retry-After), and optionally falls back
 * to a secondary model (`GEMINI_FALLBACK_MODEL`) before throwing.
 */
export async function callGeminiWithRetry(
  params: CallGeminiWithRetryParams,
): Promise<CallGeminiWithRetryResult> {
  const fetchFn = params.fetchFn ?? fetch;
  const opts = params.retryOptions ?? {};
  const maxAttempts = Math.max(1, opts.maxAttempts ?? DEFAULT_GEMINI_MAX_ATTEMPTS);
  const baseDelayMs = Math.max(0, opts.baseDelayMs ?? DEFAULT_GEMINI_BASE_DELAY_MS);
  const maxTotalDelayMs = Math.max(0, opts.maxTotalDelayMs ?? DEFAULT_GEMINI_MAX_TOTAL_DELAY_MS);
  const requestTimeoutMs = opts.requestTimeoutMs ?? DEFAULT_GEMINI_REQUEST_TIMEOUT_MS;
  const sleepFn = opts.sleepFn ?? defaultSleep;
  const rng = opts.rng ?? Math.random;
  const logger = opts.logger ?? ((msg: string) => console.error(msg));

  const primaryModel = params.primaryModel.trim();
  const fallbackModel = params.fallbackModel?.trim() || undefined;

  const primaryRes = await callSingleModelWithBackoff({
    label: params.label,
    model: primaryModel,
    roleTag: 'primary',
    apiKey: params.apiKey,
    systemPrompt: params.systemPrompt,
    contents: params.contents,
    generationConfig: params.generationConfig,
    fetchFn,
    maxAttempts,
    baseDelayMs,
    maxTotalDelayMs,
    requestTimeoutMs,
    sleepFn,
    rng,
    logger,
  });

  if (primaryRes.ok) {
    return {
      text: primaryRes.text,
      model: primaryModel,
      source: 'gemini',
      attempt: primaryRes.attempt,
      totalHttpAttempts: primaryRes.httpAttempts,
    };
  }

  if (fallbackModel && fallbackModel !== primaryModel) {
    logger(
      `[gemini:${params.label}] primary model=${primaryModel} failed after ${primaryRes.httpAttempts} attempt(s); trying fallback model=${fallbackModel}`,
    );
    const fallbackRes = await callSingleModelWithBackoff({
      label: params.label,
      model: fallbackModel,
      roleTag: 'fallback-model',
      apiKey: params.apiKey,
      systemPrompt: params.systemPrompt,
      contents: params.contents,
      generationConfig: params.generationConfig,
      fetchFn,
      maxAttempts,
      baseDelayMs,
      maxTotalDelayMs,
      requestTimeoutMs,
      sleepFn,
      rng,
      logger,
    });

    if (fallbackRes.ok) {
      return {
        text: fallbackRes.text,
        model: fallbackModel,
        source: 'gemini-fallback-model',
        attempt: fallbackRes.attempt,
        totalHttpAttempts: primaryRes.httpAttempts + fallbackRes.httpAttempts,
      };
    }

    throw new Error(
      `${primaryRes.errorMessage}; fallback model ${fallbackModel} also failed: ${fallbackRes.errorMessage}`,
    );
  }

  throw new Error(primaryRes.errorMessage);
}
