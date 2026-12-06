import { describe, expect, it } from 'vitest';
import { estimateGeminiDailyQuotaReset, formatVariantFallbackMessage } from '../src/notify.js';
import { detectTtsQuota, parseRetryDelayMs } from '../src/voice.js';

// The real error text from Announce run 47645563584 (UR variant, 2026-12-06).
const REAL_429 =
  'All configured TTS providers failed:\n- gemini-tts: Gemini TTS (gemini-3.8-flash-tts) failed with HTTP 429: {"error":{"message":"Rate limit exceeded for model gemini-3.8-flash-tts (limit: 10 requests per day on Free Tier). Please retry in 20h10m19s or upgrade your tier at https://ai.dev/rate-limit.","code":"too_many_requests"}}';

describe('Gemini TTS 429 detection', () => {
  it('reads the retry hint in every format Gemini uses', () => {
    expect(parseRetryDelayMs(REAL_429)).toBe((20 * 3600 + 10 * 60 + 19) * 1000);
    expect(parseRetryDelayMs('Please retry in 72.5s.')).toBe(72_500);
    expect(parseRetryDelayMs('"retryDelay": "73000s"')).toBe(73_000_000);
    expect(parseRetryDelayMs('Please retry in a moment.')).toBeUndefined();
  });

  it('tells the daily quota from a per-minute limit and from other failures', () => {
    expect(detectTtsQuota(REAL_429)).toEqual({ quotaExhausted: true, daily: true, retryAfterMs: 72_619_000 });
    expect(detectTtsQuota('HTTP 429: per minute limit. Please retry in 30s.')).toEqual({ quotaExhausted: true, daily: false, retryAfterMs: 30_000 });
    expect(detectTtsQuota('HTTP 500: internal error').quotaExhausted).toBe(false);
  });

  it('estimates the daily reset at the next 08:00 UTC (13:00 PKT) when Gemini gives no hint', () => {
    expect(estimateGeminiDailyQuotaReset(new Date('2026-12-06T17:00:00Z')).toISOString()).toBe('2026-12-07T08:00:00.000Z');
    expect(estimateGeminiDailyQuotaReset(new Date('2026-12-06T07:00:00Z')).toISOString()).toBe('2026-12-06T08:00:00.000Z');
  });
});

describe('Telegram alert on a TTS 429', () => {
  const now = new Date('2026-12-06T11:51:00Z');
  const base = {
    repoFullName: 'WebDesigner786/ab-hogi-parhai',
    failedLang: 'ur' as const,
    fallbackMode: 'carousel' as const,
    reason: `Gemini TTS unavailable; video skipped (${REAL_429.slice(0, 260)})`,
    ttsUnavailable: true,
    runUrl: 'https://github.com/WebDesigner786/social-autopilot/actions/runs/1',
  };

  it('says plainly how long until the quota is back and that reject + re-dispatch gets the video back', () => {
    const msg = formatVariantFallbackMessage(
      { ...base, ttsQuota: { daily: true, resetAt: new Date(now.getTime() + 72_619_000).toISOString() } },
      {},
      now,
    );
    expect(msg).toContain('Gemini TTS free-tier daily quota is used up (10 requests per day');
    expect(msg).toContain('Quota back in about 20h 10m (around 2026-12-07 13:01 PKT).');
    expect(msg).toContain('If you approve this run, the UR posts go out as cards/carousel, without the UR video.');
    expect(msg).toContain('To get the UR video back: reject this run at the approval gate, then re-dispatch Announce after the quota is back.');
    expect(msg).toContain('No fallback voice was used and no money was spent.');
  });

  it('falls back to an estimated 13:00 PKT reset when Gemini gave no retry time', () => {
    const msg = formatVariantFallbackMessage({ ...base, ttsQuota: { daily: true } }, {}, now);
    expect(msg).toContain('Quota back in about 20h 09m (around 2026-12-07 13:00 PKT, estimated).');
  });

  it('a non-quota TTS failure keeps the short message', () => {
    const msg = formatVariantFallbackMessage({ ...base, reason: 'HTTP 500' }, {}, now);
    expect(msg).not.toMatch(/quota|re-dispatch/i);
  });
});
