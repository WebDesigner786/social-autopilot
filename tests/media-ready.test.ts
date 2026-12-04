import { describe, expect, it, vi } from 'vitest';
import {
  collectPayloadMediaUrls,
  expectedMediaType,
  probeMediaUrl,
  waitForMediaUrls,
} from '../src/media-ready.js';
import { ensureHostedMediaReady, type PublishOptions } from '../src/run.js';
import type { PlatformPostPayload, PlatformPublisher } from '../src/platforms/types.js';

const JPG = 'https://media.m-abdullah.me/cards/demo/portrait.jpg';
const MP4 = 'https://media.m-abdullah.me/media/demo/en/vertical.mp4';

function res(status: number, contentType?: string): Response {
  return new Response(null, {
    status,
    headers: contentType ? { 'content-type': contentType } : {},
  });
}

function fakeClock() {
  let t = 0;
  return {
    now: () => t,
    sleep: vi.fn(async (ms: number) => {
      t += ms;
    }),
  };
}

const payload: PlatformPostPayload = {
  repoId: 1,
  repoName: 'demo',
  fullName: 'WebDesigner786/demo',
  repoUrl: 'https://github.com/WebDesigner786/demo',
  liveUrl: 'https://demo.vercel.app',
  primaryLink: 'https://demo.vercel.app',
  text: 'Demo post',
  hashtags: [],
  cardTitle: 'Demo',
  cardTagline: 'Demo',
  portraitImagePath: 'cards/demo/portrait.jpg',
  portraitImageUrl: JPG,
  landscapeImagePath: 'cards/demo/landscape.jpg',
  landscapeImageUrl: JPG,
  verticalVideo: { filePath: 'media/demo/en/vertical.mp4', publicUrl: MP4 },
} as PlatformPostPayload;

function publisher(name: 'facebook' | 'x', enabled = true): PlatformPublisher {
  return {
    name,
    envFlag: `ENABLE_${name.toUpperCase()}`,
    isEnabled: () => enabled,
    publish: vi.fn(),
  } as unknown as PlatformPublisher;
}

describe('media URL readiness probe', () => {
  it('maps extensions to expected media types', () => {
    expect(expectedMediaType(JPG)).toBe('image');
    expect(expectedMediaType(MP4)).toBe('video');
    expect(expectedMediaType('https://x.dev/file.json')).toBeUndefined();
  });

  it('accepts 200 with a matching content type', async () => {
    const r = await probeMediaUrl(JPG, vi.fn(async () => res(200, 'image/jpeg')));
    expect(r.ok).toBe(true);
  });

  it('rejects 404 and a wrong content type (e.g. a Pages HTML error page)', async () => {
    expect((await probeMediaUrl(JPG, vi.fn(async () => res(404, 'text/html')))).ok).toBe(false);
    const html = await probeMediaUrl(JPG, vi.fn(async () => res(200, 'text/html')));
    expect(html.ok).toBe(false);
    expect(html.reason).toContain('not image/*');
  });

  it('falls back to a ranged GET when HEAD is not allowed', async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(res(405))
      .mockResolvedValueOnce(res(206, 'video/mp4'));
    const r = await probeMediaUrl(MP4, fetchFn);
    expect(r.ok).toBe(true);
    expect(fetchFn.mock.calls[1]?.[1]).toMatchObject({ method: 'GET', headers: { Range: 'bytes=0-0' } });
  });

  it('collects and dedupes payload media URLs', () => {
    expect(collectPayloadMediaUrls(payload)).toEqual([MP4, JPG]);
  });
});

describe('waitForMediaUrls', () => {
  it('keeps polling until GitHub Pages serves the file', async () => {
    const clock = fakeClock();
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(res(404, 'text/html'))
      .mockResolvedValueOnce(res(404, 'text/html'))
      .mockResolvedValue(res(200, 'image/jpeg'));
    const r = await waitForMediaUrls([JPG], { fetchFn, ...clock, intervalMs: 15_000, timeoutMs: 300_000 });
    expect(r.ok).toBe(true);
    expect(r.attempts).toBe(3);
    expect(clock.sleep).toHaveBeenCalledTimes(2);
  });

  it('gives up after the timeout and reports which URLs are not ready', async () => {
    const clock = fakeClock();
    const fetchFn = vi.fn<typeof fetch>(async () => res(404, 'text/html'));
    const r = await waitForMediaUrls([JPG], { fetchFn, ...clock, intervalMs: 15_000, timeoutMs: 60_000 });
    expect(r.ok).toBe(false);
    expect(r.notReady[0]?.reason).toBe('HTTP 404');
    expect(r.waitedMs).toBeLessThanOrEqual(60_000);
  });
});

describe('ensureHostedMediaReady (runPublish guard)', () => {
  const base = { statePath: 's', draftsPath: 'd', dryRun: false } as PublishOptions;
  const log = () => {};

  it('throws before the platform API is called when media never becomes reachable', async () => {
    const clock = fakeClock();
    const pub = publisher('facebook');
    await expect(
      ensureHostedMediaReady(
        pub,
        payload,
        { ...base, mediaReady: { fetchFn: vi.fn(async () => res(404)), ...clock, timeoutMs: 30_000, intervalMs: 15_000 } },
        {},
        log,
      ),
    ).rejects.toThrow(/hosted media not reachable.*API was not called/);
    expect(pub.publish).not.toHaveBeenCalled();
  });

  it('passes when every URL returns 200 with the right content type', async () => {
    const fetchFn = vi.fn<typeof fetch>(async (url) =>
      String(url).endsWith('.mp4') ? res(200, 'video/mp4') : res(200, 'image/jpeg'),
    );
    await expect(
      ensureHostedMediaReady(publisher('facebook'), payload, { ...base, mediaReady: { fetchFn } }, {}, log),
    ).resolves.toBeUndefined();
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('does nothing in dry-run, for disabled platforms, or for platforms that do not fetch URLs', async () => {
    const fetchFn = vi.fn<typeof fetch>();
    await ensureHostedMediaReady(publisher('facebook'), payload, { ...base, dryRun: true, mediaReady: { fetchFn } }, {}, log);
    await ensureHostedMediaReady(publisher('facebook', false), payload, { ...base, mediaReady: { fetchFn } }, {}, log);
    await ensureHostedMediaReady(publisher('x'), payload, { ...base, mediaReady: { fetchFn } }, {}, log);
    expect(fetchFn).not.toHaveBeenCalled();
  });
});
