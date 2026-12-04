import { describe, expect, it, vi } from 'vitest';
import {
  checkConfiguredGeminiModels,
  checkSingleGeminiModel,
  formatGeminiModelsCheckReport,
} from '../src/models-check.js';

describe('Gemini models.get availability check (src/models-check.ts)', () => {
  it('calls v1beta/models/<id> with x-goog-api-key header (never in URL) and reports generateContent', async () => {
    const calls: Array<{ url: string; headers: Record<string, string> | undefined }> = [];
    const fakeKey = 'AIzaSyFakeSecretKey1234567890';
    const fetchFn = vi.fn<typeof fetch>(async (url, init) => {
      calls.push({ url: String(url), headers: init?.headers as Record<string, string> | undefined });
      return new Response(
        JSON.stringify({
          name: 'models/gemini-3.5-flash-lite',
          displayName: 'Gemini 3.5 Flash Lite',
          supportedGenerationMethods: ['generateContent', 'countTokens'],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    const result = await checkSingleGeminiModel('GEMINI_MODEL', 'gemini-3.5-flash-lite', {
      apiKey: fakeKey,
      fetchFn,
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite');
    expect(calls[0]!.url).not.toContain(fakeKey);
    expect(calls[0]!.headers?.['x-goog-api-key']).toBe(fakeKey);
    expect(result).toMatchObject({
      label: 'GEMINI_MODEL',
      requestedModel: 'gemini-3.5-flash-lite',
      resolvedName: 'models/gemini-3.5-flash-lite',
      httpStatus: 200,
      supportsGenerateContent: true,
      supportedGenerationMethods: ['generateContent', 'countTokens'],
      ok: true,
      skipped: false,
    });
  });

  it('reports supportsGenerateContent=false when HTTP 200 response lacks generateContent', async () => {
    const fetchFn = vi.fn<typeof fetch>(async () =>
      new Response(
        JSON.stringify({
          name: 'models/text-embedding-004',
          supportedGenerationMethods: ['embedContent'],
        }),
        { status: 200 },
      ),
    );

    const result = await checkSingleGeminiModel('GEMINI_MODEL', 'text-embedding-004', {
      apiKey: 'secret-key-xyz',
      fetchFn,
    });

    expect(result.httpStatus).toBe(200);
    expect(result.supportsGenerateContent).toBe(false);
    expect(result.ok).toBe(true);
  });

  it('redacts GEMINI_API_KEY in HTTP error messages and network exception errors', async () => {
    const secretKey = 'AIzaSyVerySensitiveTestKey999';
    const fetch404 = vi.fn<typeof fetch>(async () =>
      new Response(
        JSON.stringify({
          error: { message: `Model not found for key ${secretKey}` },
        }),
        { status: 404 },
      ),
    );

    const r404 = await checkSingleGeminiModel('GEMINI_TTS_MODEL', 'gemini-unknown-tts', {
      apiKey: secretKey,
      fetchFn: fetch404,
    });

    expect(r404.ok).toBe(false);
    expect(r404.httpStatus).toBe(404);
    expect(r404.error).not.toContain(secretKey);
    expect(r404.error).toContain('[REDACTED]');

    const fetchNetErr = vi.fn<typeof fetch>(async () => {
      throw new Error(`connect ETIMEDOUT with key=${secretKey}`);
    });
    const rNet = await checkSingleGeminiModel('GEMINI_MODEL', 'gemini-3.5-flash-lite', {
      apiKey: secretKey,
      fetchFn: fetchNetErr,
    });
    expect(rNet.ok).toBe(false);
    expect(rNet.httpStatus).toBeNull();
    expect(rNet.error).not.toContain(secretKey);
    expect(rNet.error).toContain('[REDACTED]');
  });

  it('skips unset GEMINI_FALLBACK_MODEL, checks GEMINI_MODEL + GEMINI_TTS_MODEL, and formats report without secrets', async () => {
    const secretKey = 'AIzaSySecretForReportTest777';
    const requestedUrls: string[] = [];
    const fetchFn = vi.fn<typeof fetch>(async (url) => {
      const s = String(url);
      requestedUrls.push(s);
      if (s.endsWith('/gemini-3.5-flash-lite')) {
        return new Response(
          JSON.stringify({
            name: 'models/gemini-3.5-flash-lite',
            supportedGenerationMethods: ['generateContent'],
          }),
          { status: 200 },
        );
      }
      if (s.endsWith('/gemini-3.8-flash-tts')) {
        return new Response(
          JSON.stringify({
            name: 'models/gemini-3.8-flash-tts',
            supportedGenerationMethods: ['generateContent', 'streamGenerateContent'],
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    });

    const report = await checkConfiguredGeminiModels({
      apiKey: secretKey,
      geminiModel: 'gemini-3.5-flash-lite',
      geminiFallbackModel: '',
      geminiTtsModel: 'gemini-3.8-flash-tts',
      fetchFn,
    });

    expect(requestedUrls).toHaveLength(2);
    expect(report.allOk).toBe(true);
    expect(report.results.map((r) => [r.label, r.skipped, r.ok])).toEqual([
      ['GEMINI_MODEL', false, true],
      ['GEMINI_FALLBACK_MODEL', true, true],
      ['GEMINI_TTS_MODEL', false, true],
    ]);

    const formatted = formatGeminiModelsCheckReport(report);
    expect(formatted).toContain(
      'GEMINI_MODEL: gemini-3.5-flash-lite (models/gemini-3.5-flash-lite) | HTTP 200 | generateContent=yes',
    );
    expect(formatted).toContain('GEMINI_FALLBACK_MODEL: (unset - skipped)');
    expect(formatted).toContain(
      'GEMINI_TTS_MODEL: gemini-3.8-flash-tts (models/gemini-3.8-flash-tts) | HTTP 200 | generateContent=yes',
    );
    expect(formatted).not.toContain(secretKey);
  });

  it('checks all 3 models when GEMINI_FALLBACK_MODEL is configured and fails when any model returns non-2xx', async () => {
    const fetchFn = vi.fn<typeof fetch>(async (url) => {
      const s = String(url);
      if (s.endsWith('/gemini-3.5-flash')) {
        return new Response(JSON.stringify({ error: { message: 'Not found' } }), { status: 404 });
      }
      return new Response(
        JSON.stringify({
          name: `models/${s.split('/').pop()}`,
          supportedGenerationMethods: ['generateContent'],
        }),
        { status: 200 },
      );
    });

    const report = await checkConfiguredGeminiModels({
      apiKey: 'test-key-123',
      geminiModel: 'gemini-3.5-flash-lite',
      geminiFallbackModel: 'gemini-3.5-flash',
      geminiTtsModel: 'gemini-3.8-flash-tts',
      fetchFn,
    });

    expect(fetchFn).toHaveBeenCalledTimes(3);
    expect(report.allOk).toBe(false);
    expect(report.results[1]).toMatchObject({
      label: 'GEMINI_FALLBACK_MODEL',
      httpStatus: 404,
      supportsGenerateContent: false,
      ok: false,
    });
  });

  it('throws a clear error when GEMINI_API_KEY is missing', async () => {
    await expect(
      checkConfiguredGeminiModels({
        apiKey: '',
        fetchFn: vi.fn<typeof fetch>(),
      }),
    ).rejects.toThrow(/GEMINI_API_KEY is not set/);
  });
});
