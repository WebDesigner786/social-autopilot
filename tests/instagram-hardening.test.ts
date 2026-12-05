import { describe, expect, it, vi } from 'vitest';
import { buildFinalCaptionPreview } from '../src/final-caption.js';
import {
  evaluateMetaDebugToken,
  formatMetaReadinessReport,
  inspectMetaPublishingSetup,
  REQUIRED_META_SCOPES,
} from '../src/meta-token-check.js';
import {
  fitInstagramCaption,
  INSTAGRAM_CAPTION_MAX,
  INSTAGRAM_HASHTAG_MAX,
} from '../src/platforms/instagram-caption.js';
import {
  InstagramPublishUncertainError,
  isAiLabelRejection,
  publishToInstagram,
} from '../src/platforms/instagram.js';
import type { PlatformPostPayload } from '../src/platforms/types.js';

const DISCLOSURE = 'Voiceover: AI-generated (text-to-speech).';

const ENV: NodeJS.ProcessEnv = {
  ENABLE_INSTAGRAM: 'true',
  META_IG_USER_ID: '178414000001',
  META_PAGE_TOKEN: 'EAA_secret_page_token',
  META_GRAPH_VERSION: 'v27.0',
  AI_VOICEOVER_DISCLOSURE: 'true',
};

const PAYLOAD: PlatformPostPayload = {
  repoId: 1,
  repoName: 'autopilot-live-test',
  fullName: 'WebDesigner786/autopilot-live-test',
  repoUrl: 'https://github.com/WebDesigner786/autopilot-live-test',
  liveUrl: 'https://autopilot-live-test.vercel.app',
  primaryLink: 'https://autopilot-live-test.vercel.app',
  text: 'I built a temporary throwaway test repository to verify automated deployment workflows.\n\n#HTML #WebDevelopment #Vercel',
  hashtags: ['#HTML'],
  cardTitle: 'Autopilot Live Test',
  cardTagline: 'Throwaway test repo',
  portraitImagePath: '/tmp/portrait.jpg',
  portraitImageUrl: 'https://media.m-abdullah.me/cards/autopilot-live-test/portrait.422e78d8a59c.jpg',
  landscapeImagePath: '/tmp/landscape.jpg',
  landscapeImageUrl: 'https://media.m-abdullah.me/cards/autopilot-live-test/landscape.ea17c3cf21d3.jpg',
  verticalVideo: {
    filePath: '/tmp/vertical.mp4',
    publicUrl: 'https://media.m-abdullah.me/media/autopilot-live-test/en/vertical.ef21389078aa.mp4',
    durationSec: 31.7,
    bytes: 1_198_670,
  },
  carouselSlides: [
    { filePath: '/tmp/1.jpg', publicUrl: 'https://media.m-abdullah.me/cards/a/carousel-1.jpg' },
    { filePath: '/tmp/2.jpg', publicUrl: 'https://media.m-abdullah.me/cards/a/carousel-2.jpg' },
  ] as PlatformPostPayload['carouselSlides'],
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const metaError = (code: number, subcode: number, message: string, status = 400) =>
  json({ error: { code, error_subcode: subcode, message } }, status);

type Handler = (url: string, init: RequestInit | undefined, n: number) => Response | Promise<Response>;

/** Routes calls by kind: create (POST /media), status (GET container), publish, permalink. */
function graph(handlers: { create?: Handler; status?: Handler; publish?: Handler }) {
  const counts = { create: 0, status: 0, publish: 0 };
  const calls: Array<{ kind: string; url: string; body: string }> = [];
  const fetchFn = vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input);
    const body = String(init?.body ?? '');
    if (init?.method === 'POST' && url.includes('/media_publish')) {
      calls.push({ kind: 'publish', url, body });
      return handlers.publish ? handlers.publish(url, init, ++counts.publish) : json({ id: 'ig_media_1' });
    }
    if (init?.method === 'POST' && url.includes('/media')) {
      calls.push({ kind: 'create', url, body });
      return handlers.create ? handlers.create(url, init, ++counts.create) : json({ id: `c${counts.create + 1}` });
    }
    if (url.includes('fields=permalink')) {
      calls.push({ kind: 'permalink', url, body });
      return json({ permalink: 'https://www.instagram.com/reel/xyz/' });
    }
    calls.push({ kind: 'status', url, body });
    return handlers.status ? handlers.status(url, init, ++counts.status) : json({ status_code: 'FINISHED' });
  });
  return { fetchFn, calls };
}

const fast = { sleepFn: async () => {}, logger: () => {} };

describe('fitInstagramCaption (fixes 1 + 2)', () => {
  it('always keeps the disclosure: trims trailing hashtags first', () => {
    const body = 'x'.repeat(2150);
    const caption = `${body}\n\n#HTML #WebDevelopment #Vercel #Automation`;
    const fitted = fitInstagramCaption(caption, { disclosure: DISCLOSURE });
    expect(fitted.caption.length).toBeLessThanOrEqual(INSTAGRAM_CAPTION_MAX);
    expect(fitted.caption.endsWith(DISCLOSURE)).toBe(true);
    expect(fitted.disclosureIncluded).toBe(true);
    expect(fitted.adjustments.join(' ')).toMatch(/removed \d+ trailing hashtag/);
  });

  it('shortens the body at a word boundary when hashtags are not enough', () => {
    const caption = 'word '.repeat(600).trim();
    const fitted = fitInstagramCaption(caption, { disclosure: DISCLOSURE });
    expect(fitted.caption.length).toBeLessThanOrEqual(INSTAGRAM_CAPTION_MAX);
    expect(fitted.caption).toContain(`…\n\n${DISCLOSURE}`);
    expect(fitted.adjustments.join(' ')).toMatch(/shortened the caption body/);
  });

  it('caps hashtags at 30 and unlinks @mentions beyond 20', () => {
    const tags = Array.from({ length: 35 }, (_, i) => `#tag${i}`).join(' ');
    const mentions = Array.from({ length: 22 }, (_, i) => `@user${i}`).join(' ');
    const fitted = fitInstagramCaption(`Text ${mentions}\n\n${tags}`);
    expect([...fitted.caption.matchAll(/(^|\s)#\w+/g)].length).toBe(INSTAGRAM_HASHTAG_MAX);
    expect([...fitted.caption.matchAll(/(^|\s)@\w+/g)].length).toBe(20);
    expect(fitted.caption).toContain(' user21');
  });

  it('leaves a normal caption untouched and does not duplicate an existing disclosure', () => {
    expect(fitInstagramCaption(PAYLOAD.text)).toEqual({
      caption: PAYLOAD.text,
      disclosureIncluded: false,
      adjustments: [],
    });
    const withDisc = `${PAYLOAD.text}\n\n${DISCLOSURE}`;
    expect(fitInstagramCaption(withDisc, { disclosure: DISCLOSURE }).caption).toBe(withDisc);
  });

  it('the approval preview shows the same fitted caption the publisher sends', () => {
    const longPayload = { ...PAYLOAD, text: `${'y'.repeat(2190)} #HTML` };
    const preview = buildFinalCaptionPreview('instagram', longPayload, ENV, true);
    expect(preview.format).toBe('video');
    expect(preview.caption.endsWith(DISCLOSURE)).toBe(true);
    expect(preview.caption.length).toBeLessThanOrEqual(INSTAGRAM_CAPTION_MAX);
  });
});

describe('publishToInstagram hardening', () => {
  it('sends is_ai_generated=true and the fitted caption with disclosure on Reels', async () => {
    const { fetchFn, calls } = graph({});
    const out = await publishToInstagram(PAYLOAD, { env: ENV, dryRun: false, fetchFn, ...fast });
    expect(out.status).toBe('ok');
    const create = new URLSearchParams(calls.find((c) => c.kind === 'create')!.body);
    expect(create.get('media_type')).toBe('REELS');
    expect(create.get('is_ai_generated')).toBe('true');
    expect(create.get('caption')?.endsWith(DISCLOSURE)).toBe(true);
  });

  it('falls back to caption-only when Meta rejects is_ai_generated, never failing the post (fix 3)', async () => {
    const logs: string[] = [];
    const { fetchFn, calls } = graph({
      create: (_u, init, n) =>
        n === 1 && String(init?.body).includes('is_ai_generated')
          ? metaError(100, 0, 'Invalid parameter: is_ai_generated')
          : json({ id: 'reel_c2' }),
    });
    const out = await publishToInstagram(PAYLOAD, {
      env: ENV,
      dryRun: false,
      fetchFn,
      sleepFn: async () => {},
      logger: (m) => logs.push(m),
    });
    expect(out.status).toBe('ok');
    if (out.status === 'ok') expect(out.format).toBe('video');
    const creates = calls.filter((c) => c.kind === 'create').map((c) => new URLSearchParams(c.body));
    expect(creates).toHaveLength(2);
    expect(creates[1]!.get('is_ai_generated')).toBeNull();
    expect(creates[1]!.get('caption')?.endsWith(DISCLOSURE)).toBe(true);
    expect(logs.some((l) => l.includes('rejected is_ai_generated'))).toBe(true);
    expect(logs.join('\n')).not.toContain('EAA_secret_page_token');
  });

  it('isAiLabelRejection only matches parameter errors', () => {
    expect(isAiLabelRejection(new Error('Meta x failed (HTTP 400, code=100, subcode=none): Invalid parameter'))).toBe(true);
    expect(isAiLabelRejection(new Error('unknown field is_ai_generated'))).toBe(true);
    expect(isAiLabelRejection(new Error('Meta x failed (HTTP 400, code=9004, subcode=2207052): fetch failed'))).toBe(false);
  });

  it('does NOT fall back to carousel when media_publish times out and the post may be live (fix 3)', async () => {
    const { fetchFn, calls } = graph({
      publish: () => {
        throw new TypeError('fetch failed: socket hang up');
      },
      status: (url) => (url.includes('fields=status_code%2Cstatus') ? json({ status_code: 'FINISHED' }) : json({ status_code: 'FINISHED' })),
    });
    await expect(
      publishToInstagram(PAYLOAD, { env: ENV, dryRun: false, fetchFn, ...fast }),
    ).rejects.toBeInstanceOf(InstagramPublishUncertainError);
    // only the Reel was attempted: no carousel child containers
    expect(calls.filter((c) => c.kind === 'create')).toHaveLength(1);
  });

  it('treats an HTTP 5xx publish as success when the container reports PUBLISHED', async () => {
    let statusCalls = 0;
    const { fetchFn, calls } = graph({
      publish: () => json({ error: { message: 'Service unavailable' } }, 503),
      status: () => {
        statusCalls += 1;
        return json({ status_code: statusCalls === 1 ? 'FINISHED' : 'PUBLISHED' });
      },
    });
    const out = await publishToInstagram(PAYLOAD, { env: ENV, dryRun: false, fetchFn, ...fast });
    expect(out.status).toBe('ok');
    if (out.status === 'ok') expect(out.format).toBe('video');
    expect(calls.filter((c) => c.kind === 'create')).toHaveLength(1);
  });

  it('polls Reels every 15 s for up to 5 minutes by default (fix 4)', async () => {
    const sleeps: number[] = [];
    let now = 0;
    const { fetchFn } = graph({ status: (_u, _i, n) => json({ status_code: n < 4 ? 'IN_PROGRESS' : 'FINISHED' }) });
    await publishToInstagram(PAYLOAD, {
      env: ENV,
      dryRun: false,
      fetchFn,
      logger: () => {},
      nowFn: () => now,
      sleepFn: async (ms) => {
        sleeps.push(ms);
        now += ms;
      },
    });
    expect(sleeps.slice(0, 3)).toEqual([15_000, 15_000, 15_000]);

    // A Reel still IN_PROGRESS at 300 s times out (then falls back to carousel).
    now = 0;
    const logs: string[] = [];
    const slow = graph({
      status: (url) =>
        url.includes('reel') || url.includes('/c1') ? json({ status_code: 'IN_PROGRESS' }) : json({ status_code: 'FINISHED' }),
      create: (_u, _i, n) => json({ id: n === 1 ? 'reel' : `child${n}` }),
    });
    const out = await publishToInstagram(PAYLOAD, {
      env: ENV,
      dryRun: false,
      fetchFn: slow.fetchFn,
      logger: (m) => logs.push(m),
      nowFn: () => now,
      sleepFn: async (ms) => {
        now += ms;
      },
    });
    expect(logs.some((l) => l.includes('timed out after 300s'))).toBe(true);
    if (out.status === 'ok') expect(out.format).toBe('carousel');
  });

  it('retries once on documented transient errors (fix 5): create 2207003, publish 9007', async () => {
    const logs: string[] = [];
    const { fetchFn, calls } = graph({
      create: (_u, _i, n) => (n === 1 ? metaError(-2, 2207003, 'Download timed out') : json({ id: 'reel_ok' })),
      publish: (_u, _i, n) => (n === 1 ? metaError(9007, 2207027, 'Media not ready') : json({ id: 'ig_1' })),
    });
    const out = await publishToInstagram(PAYLOAD, {
      env: ENV,
      dryRun: false,
      fetchFn,
      sleepFn: async () => {},
      logger: (m) => logs.push(m),
    });
    expect(out.status).toBe('ok');
    if (out.status === 'ok') expect(out.format).toBe('video');
    expect(calls.filter((c) => c.kind === 'create')).toHaveLength(2);
    expect(calls.filter((c) => c.kind === 'publish')).toHaveLength(2);
    expect(logs.some((l) => l.includes('subcode 2207003; retrying once'))).toBe(true);
    expect(logs.some((l) => l.includes('media_publish not ready'))).toBe(true);
  });

  it('does not retry non-transient errors', async () => {
    const { fetchFn, calls } = graph({
      create: () => metaError(190, 463, 'Session has expired'),
    });
    await expect(publishToInstagram(PAYLOAD, { env: ENV, dryRun: false, fetchFn, ...fast })).rejects.toThrow(/code=190/);
    // one attempt per format (video, carousel child 1, image), no retries
    expect(calls.filter((c) => c.kind === 'create')).toHaveLength(3);
  });
});

describe('Meta token scope check and read-only readiness report (fix 6)', () => {
  const now = new Date('2026-12-05T00:00:00Z');
  const far = Math.floor(now.getTime() / 1000) + 80 * 86400;

  it('requires instagram_basic and instagram_content_publish', () => {
    expect(REQUIRED_META_SCOPES).toEqual(['instagram_basic', 'instagram_content_publish']);
    const missing = evaluateMetaDebugToken(
      { is_valid: true, expires_at: far, scopes: ['pages_show_list', 'instagram_basic'] },
      now,
    );
    expect(missing.status).toBe('missing-scopes');
    expect(missing.shouldAlert).toBe(true);
    expect(missing.reason).toContain('instagram_content_publish');
    expect(evaluateMetaDebugToken({ is_valid: true, expires_at: far }, now).status).toBe('missing-scopes');
    const ok = evaluateMetaDebugToken(
      { is_valid: true, expires_at: far, scopes: ['instagram_basic', 'instagram_content_publish', 'pages_show_list'] },
      now,
    );
    expect(ok.status).toBe('ok');
  });

  it('inspects link + quota with GET calls only and prints no ids or tokens', async () => {
    const fetchFn = vi.fn<typeof fetch>(async (input, init) => {
      expect(init?.method).toBe('GET');
      const url = String(input);
      if (url.includes('content_publishing_limit')) {
        return json({ data: [{ quota_usage: 3, config: { quota_total: 50, quota_duration: 86400 } }] });
      }
      return json({ instagram_business_account: { id: '178414000001' }, id: '1122334455' });
    });
    const setup = await inspectMetaPublishingSetup({
      pageToken: 'EAA_secret_page_token',
      pageId: '1122334455',
      igUserId: '178414000001',
      version: 'v27.0',
      fetchFn,
    });
    expect(setup.linkStatus).toBe('linked');
    expect(setup.quota).toEqual({ usage: 3, total: 50, durationSec: 86400 });
    const lines = formatMetaReadinessReport(['pages_show_list', 'instagram_content_publish', 'instagram_basic'], setup).join('\n');
    expect(lines).toContain('Permissions granted: instagram_basic, instagram_content_publish, pages_show_list');
    expect(lines).toContain('all present');
    expect(lines).toContain('linked to the Page: yes');
    expect(lines).toContain('Publishing quota: 3 used of 50 per 24h');
    for (const secret of ['EAA_secret_page_token', '1122334455', '178414000001']) expect(lines).not.toContain(secret);
  });

  it('reports a Page linked to a different account, and redacts ids from errors', async () => {
    const fetchFn = vi.fn<typeof fetch>(async (input) =>
      String(input).includes('content_publishing_limit')
        ? metaError(10, 0, 'Permission denied for 178414000001')
        : json({ instagram_business_account: { id: '999' } }),
    );
    const setup = await inspectMetaPublishingSetup({
      pageToken: 'EAA_secret_page_token',
      pageId: '1122334455',
      igUserId: '178414000001',
      version: 'v27.0',
      fetchFn,
    });
    expect(setup.linkStatus).toBe('linked-to-different-account');
    const lines = formatMetaReadinessReport([], setup).join('\n');
    expect(lines).toContain('MISSING instagram_basic, instagram_content_publish');
    expect(lines).toContain('Publishing quota: unavailable');
    expect(lines).not.toContain('178414000001');
  });
});
