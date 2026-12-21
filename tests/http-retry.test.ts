import { describe, expect, it, vi } from 'vitest';
import {
  describeUrl,
  MAX_WAIT_MS,
  parseRetryAfterMs,
  withHttpRetry,
} from '../src/platforms/http-retry.js';

function res(status: number, headers: Record<string, string> = {}): Response {
  return new Response(status === 204 ? null : 'body', { status, headers });
}

function setup(responses: Array<Response | Error>, env: NodeJS.ProcessEnv = {}) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const queue = [...responses];
  const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const next = queue.shift();
    if (!next) throw new Error('no more responses');
    if (next instanceof Error) throw next;
    return next;
  });
  const sleeps: number[] = [];
  const logs: string[] = [];
  const wrapped = withHttpRetry(fetchFn, {
    env,
    log: (m) => logs.push(m),
    sleepFn: async (ms) => {
      sleeps.push(ms);
    },
    nowFn: () => Date.parse('2026-12-22T00:00:00Z'),
  });
  return { wrapped, calls, sleeps, logs };
}

describe('withHttpRetry: safe methods', () => {
  it('retries a GET on 503 and returns the later success', async () => {
    const t = setup([res(503), res(200)]);
    const out = await t.wrapped('https://graph.facebook.com/v1/123?access_token=SECRET');
    expect(out.status).toBe(200);
    expect(t.calls).toHaveLength(2);
    expect(t.sleeps).toEqual([1000]);
  });

  it('gives up after 3 attempts and returns the last response', async () => {
    const t = setup([res(502), res(502), res(502), res(200)]);
    const out = await t.wrapped('https://api.linkedin.com/rest/videos/x');
    expect(out.status).toBe(502);
    expect(t.calls).toHaveLength(3);
    expect(t.sleeps).toEqual([1000, 3000]);
  });

  it('retries a GET network error, then succeeds', async () => {
    const t = setup([new TypeError('fetch failed'), res(200)]);
    const out = await t.wrapped('https://api.linkedin.com/rest/videos/x');
    expect(out.status).toBe(200);
  });

  it('rethrows a GET network error after the last attempt', async () => {
    const t = setup([new TypeError('a'), new TypeError('b'), new TypeError('c')]);
    await expect(t.wrapped('https://x.test/a')).rejects.toThrow('c');
    expect(t.calls).toHaveLength(3);
  });

  it('retries an idempotent PUT with a buffer body', async () => {
    const t = setup([res(500), res(201)]);
    const out = await t.wrapped('https://upload.test/part', { method: 'PUT', body: new Uint8Array([1, 2]) });
    expect(out.status).toBe(201);
    expect(t.calls).toHaveLength(2);
  });

  it('does not retry 4xx other than 408/425/429', async () => {
    const t = setup([res(400), res(200)]);
    const out = await t.wrapped('https://x.test/a');
    expect(out.status).toBe(400);
    expect(t.calls).toHaveLength(1);
  });
});

describe('withHttpRetry: never risks a double post', () => {
  it('does NOT retry a POST on 500/502/503/504', async () => {
    for (const status of [500, 502, 503, 504]) {
      const t = setup([res(status), res(200)]);
      const out = await t.wrapped('https://api.linkedin.com/rest/posts', { method: 'POST', body: '{}' });
      expect(out.status).toBe(status);
      expect(t.calls).toHaveLength(1);
    }
  });

  it('does NOT retry a POST network error or timeout', async () => {
    const t = setup([new TypeError('socket hang up'), res(200)]);
    await expect(
      t.wrapped('https://graph.facebook.com/v1/me/media_publish', { method: 'POST', body: 'x' }),
    ).rejects.toThrow('socket hang up');
    expect(t.calls).toHaveLength(1);
  });

  it('retries a POST only on 429 (refused before processing)', async () => {
    const t = setup([res(429), res(201)]);
    const out = await t.wrapped('https://api.linkedin.com/rest/posts', { method: 'POST', body: '{}' });
    expect(out.status).toBe(201);
    expect(t.calls).toHaveLength(2);
  });

  it('does not retry a one-shot stream body', async () => {
    const body = new ReadableStream({ start: (c) => c.close() });
    const t = setup([res(503), res(200)]);
    const out = await t.wrapped('https://upload.test/part', { method: 'PUT', body });
    expect(out.status).toBe(503);
    expect(t.calls).toHaveLength(1);
  });

  it('never retries after the caller aborted', async () => {
    const ac = new AbortController();
    ac.abort();
    const t = setup([new DOMException('aborted', 'AbortError'), res(200)]);
    await expect(t.wrapped('https://x.test/a', { signal: ac.signal })).rejects.toThrow('aborted');
    expect(t.calls).toHaveLength(1);
  });
});

describe('withHttpRetry: Retry-After and switches', () => {
  it('honours a short Retry-After', async () => {
    const t = setup([res(429, { 'retry-after': '7' }), res(200)]);
    await t.wrapped('https://x.test/a');
    expect(t.sleeps).toEqual([7000]);
  });

  it('leaves a long Retry-After to the queue retry', async () => {
    const t = setup([res(429, { 'retry-after': String(MAX_WAIT_MS / 1000 + 1) }), res(200)]);
    const out = await t.wrapped('https://x.test/a');
    expect(out.status).toBe(429);
    expect(t.calls).toHaveLength(1);
  });

  it('PLATFORM_HTTP_RETRY=false returns the original fetch', async () => {
    const t = setup([res(503), res(200)], { PLATFORM_HTTP_RETRY: 'false' });
    const out = await t.wrapped('https://x.test/a');
    expect(out.status).toBe(503);
    expect(t.calls).toHaveLength(1);
  });

  it('logs never contain the query string (tokens)', async () => {
    const t = setup([res(503), res(200)]);
    await t.wrapped('https://graph.facebook.com/v1/123?access_token=SECRET123&fields=id');
    expect(t.logs.join('\n')).not.toContain('SECRET123');
    expect(t.logs.join('\n')).toContain('https://graph.facebook.com/v1/123');
  });
});

describe('helpers', () => {
  it('parseRetryAfterMs handles seconds, dates and junk', () => {
    const now = Date.parse('2026-12-22T00:00:00Z');
    expect(parseRetryAfterMs('3', now)).toBe(3000);
    expect(parseRetryAfterMs('Tue, 22 Dec 2026 00:00:05 GMT', now)).toBe(5000);
    expect(parseRetryAfterMs('soon', now)).toBeUndefined();
    expect(parseRetryAfterMs(null, now)).toBeUndefined();
  });

  it('describeUrl drops the query', () => {
    expect(describeUrl('https://a.test/p?q=1')).toBe('https://a.test/p');
    expect(describeUrl('not a url')).toBe('<url>');
  });
});

import { redactText } from '../src/redact.js';

describe('redactText: JSON token fields (QA 2026-12-22)', () => {
  it('hides access_token and refresh_token values in JSON bodies', () => {
    const out = redactText('{"access_token":"EAAB123secret","refresh_token": "r-456", "id":"ok"}');
    expect(out).not.toContain('EAAB123secret');
    expect(out).not.toContain('r-456');
    expect(out).toContain('"id":"ok"');
  });
});
