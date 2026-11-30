import { describe, expect, it, vi } from 'vitest';
import {
  callGeminiWithRetry,
  computeGeminiBackoffMs,
  isRetryableGeminiStatus,
  parseRetryAfterMs,
} from '../src/gemini.js';

function okGeminiResponse(text: string): Response {
  return new Response(
    JSON.stringify({
      candidates: [{ content: { parts: [{ text }] } }],
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

describe('Gemini retry, exponential backoff, Retry-After & fallback model (src/gemini.ts)', () => {
  it('parses Retry-After seconds and HTTP dates, and classifies retryable statuses', () => {
    expect(isRetryableGeminiStatus(503)).toBe(true);
    expect(isRetryableGeminiStatus(429)).toBe(true);
    expect(isRetryableGeminiStatus(500)).toBe(true);
    expect(isRetryableGeminiStatus(400)).toBe(false);
    expect(isRetryableGeminiStatus(401)).toBe(false);

    expect(parseRetryAfterMs('12')).toBe(12_000);
    expect(parseRetryAfterMs('0')).toBe(0);
    expect(parseRetryAfterMs(null)).toBeNull();

    const now = Date.UTC(2026, 10, 30, 10, 0, 0);
    const future = new Date(now + 25_000).toUTCString();
    expect(parseRetryAfterMs(future, now)).toBe(25_000);

    // Honours Retry-After capped by remaining budget
    expect(
      computeGeminiBackoffMs({
        attempt: 1,
        baseDelayMs: 10_000,
        remainingBudgetMs: 90_000,
        retryAfterMs: 17_000,
      }),
    ).toBe(17_000);
    expect(
      computeGeminiBackoffMs({
        attempt: 2,
        baseDelayMs: 10_000,
        remainingBudgetMs: 12_000,
        retryAfterMs: 45_000,
      }),
    ).toBe(12_000);
  });

  it('retries 503/429/timeout with exponential backoff + jitter, honours Retry-After, and logs without secrets', async () => {
    const sleeps: number[] = [];
    const logs: string[] = [];
    const timeoutErr = new Error('The operation timed out');
    timeoutErr.name = 'TimeoutError';

    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { message: 'Overloaded' } }), {
          status: 503,
          headers: { 'Retry-After': '7' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { message: 'Rate limited' } }), { status: 429 }),
      )
      .mockRejectedValueOnce(timeoutErr)
      .mockResolvedValueOnce(okGeminiResponse('{"ok":true}'));

    const res = await callGeminiWithRetry({
      label: 'script',
      primaryModel: 'gemini-3.5-flash-lite',
      apiKey: 'super-secret-api-key-999',
      systemPrompt: 'sys',
      contents: [{ role: 'user', parts: [{ text: 'hello' }] }],
      generationConfig: { responseMimeType: 'application/json' },
      fetchFn,
      retryOptions: {
        maxAttempts: 4,
        baseDelayMs: 10_000,
        maxTotalDelayMs: 90_000,
        sleepFn: async (ms) => {
          sleeps.push(ms);
        },
        rng: () => 0.5, // jitterFactor = 1.0
        logger: (msg) => logs.push(msg),
      },
    });

    expect(res.text).toBe('{"ok":true}');
    expect(res.model).toBe('gemini-3.5-flash-lite');
    expect(res.source).toBe('gemini');
    expect(res.attempt).toBe(4);
    expect(fetchFn).toHaveBeenCalledTimes(4);

    // Attempt 1 honoured Retry-After=7s; attempt 2 = 20s; attempt 3 = 40s
    expect(sleeps).toEqual([7_000, 20_000, 40_000]);
    expect(logs.some((l) => l.includes('succeeded with model=gemini-3.5-flash-lite (primary) on attempt 4/4'))).toBe(
      true,
    );
    expect(logs.join('\n')).not.toContain('super-secret-api-key-999');
  });

  it('tries GEMINI_FALLBACK_MODEL after primary retries exhaust and returns gemini-fallback-model', async () => {
    const logs: string[] = [];
    const urls: string[] = [];
    let callCount = 0;

    const fetchFn = vi.fn<typeof fetch>(async (input) => {
      urls.push(String(input));
      callCount += 1;
      if (callCount <= 4) {
        return new Response(JSON.stringify({ error: { message: 'Unavailable' } }), { status: 503 });
      }
      return okGeminiResponse('{"ok":"from-fallback"}');
    });

    const res = await callGeminiWithRetry({
      label: 'script',
      primaryModel: 'gemini-3.5-flash-lite',
      fallbackModel: 'gemini-3.6-flash',
      apiKey: 'secret-key-xyz',
      systemPrompt: 'sys',
      contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
      generationConfig: { responseMimeType: 'application/json' },
      fetchFn,
      retryOptions: {
        maxAttempts: 4,
        baseDelayMs: 100,
        sleepFn: async () => {},
        logger: (msg) => logs.push(msg),
      },
    });

    expect(res.text).toBe('{"ok":"from-fallback"}');
    expect(res.model).toBe('gemini-3.6-flash');
    expect(res.source).toBe('gemini-fallback-model');
    expect(res.attempt).toBe(1);
    expect(res.totalHttpAttempts).toBe(5);
    expect(urls.slice(0, 4).every((u) => u.includes('gemini-3.5-flash-lite'))).toBe(true);
    expect(urls[4]).toContain('gemini-3.6-flash');
    expect(logs.some((l) => l.includes('succeeded with model=gemini-3.6-flash (fallback-model) on attempt 1/4'))).toBe(
      true,
    );
    expect(logs.join('\n')).not.toContain('secret-key-xyz');
  });
});
