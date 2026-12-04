import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { syncMediaTreeAndPrune } from '../src/media-host.js';
import { probeMediaUrl, waitForMediaUrls } from '../src/media-ready.js';
import {
  contentAddressedFileName,
  parseContentHash,
  sha256Hex,
  versionHostedMediaUrls,
} from '../src/media-version.js';
import { formatDraftsReadyMessage } from '../src/notify.js';
import { checkMediaUrlReachable } from '../src/queue.js';
import { formatPrepareStepSummary } from '../src/run.js';

const BASE = 'https://media.m-abdullah.me';
const tempDirs: string[] = [];
async function tmp(): Promise<string> {
  const d = await mkdtemp(path.join(os.tmpdir(), 'sa-mv-'));
  tempDirs.push(d);
  return d;
}
afterEach(async () => {
  while (tempDirs.length) await rm(tempDirs.pop()!, { recursive: true, force: true });
});

const NEW = Buffer.from('fresh render bytes for vertical.mp4');
const OLD = Buffer.from('stale render from 2026-11-30');
const H = sha256Hex(NEW);

/** Fake GitHub Pages: serves `body` for every URL (HEAD returns headers only). */
function pagesServing(body: Buffer, opts: { contentLength?: number } = {}): typeof fetch {
  return vi.fn<typeof fetch>(async (url, init) => {
    const headers = {
      'content-type': String(url).endsWith('.mp4') ? 'video/mp4' : 'image/jpeg',
      'content-length': String(opts.contentLength ?? body.byteLength),
    };
    return new Response(init?.method === 'HEAD' ? null : new Uint8Array(body), { status: 200, headers });
  });
}

describe('content-addressed media hosting', () => {
  it('names files <stem>.<sha12><ext> (idempotent) and parses the hash back from URLs', () => {
    const name = contentAddressedFileName('vertical.mp4', H);
    expect(name).toBe(`vertical.${H.slice(0, 12)}.mp4`);
    expect(contentAddressedFileName(name, H)).toBe(name);
    expect(contentAddressedFileName('captions.srt', H)).toBe('captions.srt');
    expect(parseContentHash(`${BASE}/media/demo/ur/${name}`)).toBe(H.slice(0, 12));
    expect(parseContentHash(`${BASE}/media/demo/ur/vertical.mp4`)).toBeUndefined();
  });

  it('rewrites every hosted URL in a draft (incl. repeated cover URLs); leaves non-hosted or unrendered assets', async () => {
    const dir = await tmp();
    await writeFile(path.join(dir, 'vertical.mp4'), NEW);
    await writeFile(path.join(dir, 'portrait.jpg'), OLD);
    const coverUrl = `${BASE}/cards/demo/portrait.jpg`;
    const draft = {
      cards: {
        portrait: { filePath: path.join(dir, 'portrait.jpg'), publicUrl: coverUrl },
        raw: { filePath: path.join(dir, 'portrait.jpg'), publicUrl: 'https://raw.githubusercontent.com/x/y/main/cards/demo/portrait.jpg' },
      },
      languagePlan: {
        activeAssignments: [{ platform: 'instagram', coverImageUrl: coverUrl }],
        variants: {
          ur: {
            videos: {
              vertical: { filePath: path.join(dir, 'vertical.mp4'), publicUrl: `${BASE}/media/demo/ur/vertical.mp4` },
              landscape: { filePath: path.join(dir, 'missing.mp4'), publicUrl: `${BASE}/media/demo/ur/landscape.mp4` },
            },
          },
        },
      },
    };
    const { item, rewritten } = await versionHostedMediaUrls(draft, `${BASE}/`);
    const coverNew = `${BASE}/cards/demo/portrait.${sha256Hex(OLD).slice(0, 12)}.jpg`;
    expect(item.cards.portrait.publicUrl).toBe(coverNew);
    expect(item.languagePlan.activeAssignments[0]!.coverImageUrl).toBe(coverNew);
    expect(item.languagePlan.variants.ur.videos.vertical.publicUrl).toBe(
      `${BASE}/media/demo/ur/vertical.${H.slice(0, 12)}.mp4`,
    );
    expect(item.cards.raw.publicUrl).toContain('raw.githubusercontent.com'); // not on the media host
    // Not rendered in this run (dry run / failed render): explicit placeholder, never the old fixed path
    expect(item.languagePlan.variants.ur.videos.landscape.publicUrl).toBe(
      `${BASE}/media/demo/ur/landscape.placeholder-not-rendered.mp4`,
    );
    expect(rewritten.size).toBe(3);
  });

  it('dry run (nothing rendered, 0-byte files): no link can point at a previously published file', async () => {
    const dir = await tmp();
    await writeFile(path.join(dir, 'vertical.mp4'), Buffer.alloc(0));
    const draft = {
      a: { filePath: path.join(dir, 'vertical.mp4'), publicUrl: `${BASE}/media/wasooli/ur/vertical.mp4` },
      b: { filePath: path.join(dir, 'portrait.jpg'), publicUrl: `${BASE}/cards/wasooli/portrait.jpg` },
    };
    const { item } = await versionHostedMediaUrls(draft, BASE);
    expect(item.a.publicUrl).toBe(`${BASE}/media/wasooli/ur/vertical.placeholder-not-rendered.mp4`);
    expect(item.b.publicUrl).toBe(`${BASE}/cards/wasooli/portrait.placeholder-not-rendered.jpg`);
    // idempotent
    expect((await versionHostedMediaUrls(item, BASE)).rewritten.size).toBe(0);
  });

  it('prepare and the gh-pages publish step compute the SAME url for the same rendered file', async () => {
    const dir = await tmp();
    const src = path.join(dir, 'media', 'demo', 'ur');
    await mkdir(src, { recursive: true });
    await writeFile(path.join(src, 'vertical.mp4'), NEW);
    const draft = { v: { filePath: path.join(src, 'vertical.mp4'), publicUrl: `${BASE}/media/demo/ur/vertical.mp4` } };
    const { item } = await versionHostedMediaUrls(draft, BASE);
    const stage = await syncMediaTreeAndPrune({
      targetDir: path.join(dir, 'pages'),
      repoName: 'demo',
      mediaSourceDir: path.join(dir, 'media'),
      publicBaseUrl: BASE,
    });
    expect(Object.values(stage.hostedUrls.media)).toEqual([item.v.publicUrl]);
  });
});

describe('media-ready integrity check (sha256 + size)', () => {
  const url = `${BASE}/media/demo/ur/vertical.${H.slice(0, 12)}.mp4`;

  it('passes only when the hosted bytes match the hash in the URL', async () => {
    const ok = await probeMediaUrl(url, pagesServing(NEW));
    expect(ok).toMatchObject({ ok: true, bytes: NEW.byteLength, sha256: H });
  });

  it('rejects a stale/different file served at the URL (old deploy, CDN cache)', async () => {
    const stale = await probeMediaUrl(url, pagesServing(OLD));
    expect(stale.ok).toBe(false);
    expect(stale.reason).toMatch(/does not match the rendered file/);
    // The Wave-2 queue check uses the same probe
    expect((await checkMediaUrlReachable(url, pagesServing(OLD))).ok).toBe(false);
  });

  it('rejects a truncated download (size != Content-Length)', async () => {
    const res = await probeMediaUrl(url, pagesServing(NEW, { contentLength: NEW.byteLength + 100 }));
    expect(res.ok).toBe(false);
    expect(res.reason).toMatch(/Content-Length/);
  });

  it('keeps polling while Pages still serves the old file, then succeeds once the new one is live', async () => {
    let calls = 0;
    const fetchFn = vi.fn<typeof fetch>(async (u, init) => {
      calls += 1;
      return pagesServing(calls <= 2 ? OLD : NEW)(u, init);
    });
    const res = await waitForMediaUrls([url], { fetchFn, intervalMs: 1, timeoutMs: 1000, sleep: async () => {} });
    expect(res.ok).toBe(true);
    expect(res.attempts).toBe(2);
  });
});

describe('dry-run media links are labelled as unpublished placeholders', () => {
  const notice = {
    repoFullName: 'WebDesigner786/autopilot-live-test',
    cardTitle: 'T',
    cardTagline: 't',
    previewText: 'p',
    portraitUrl: `${BASE}/cards/x/portrait.abcdefabcdef.jpg`,
    landscapeUrl: `${BASE}/cards/x/landscape.abcdefabcdef.jpg`,
    finalCaptions: [
      { platform: 'facebook' as const, lang: 'ur', format: 'video' as const, caption: 'c', mediaUrl: url(), enabled: false },
    ],
  };
  function url() {
    return `${BASE}/media/x/ur/landscape.abcdefabcdef.mp4`;
  }

  it('Telegram', () => {
    const dry = formatDraftsReadyMessage({ ...notice, dryRun: true });
    expect(dry).toContain('DRY RUN: media was rendered but NOT published');
    expect(dry).toContain(`Media (placeholder, not published): ${url()}`);
    expect(dry).toContain('Portrait card (placeholder)');
    const live = formatDraftsReadyMessage({ ...notice, dryRun: false });
    expect(live).not.toContain('placeholder');
    expect(live).toContain(`Media: ${url()}`);
  });

  it('approval page (step summary)', () => {
    const base = { version: 1 as const, generatedAt: '2026-12-05T00:00:00.000Z', forcedRepo: null, items: [] };
    expect(formatPrepareStepSummary({ ...base, dryRun: true }, {})).toContain('DRY RUN: media was rendered but NOT published');
    expect(formatPrepareStepSummary({ ...base, dryRun: false }, {})).toContain('content-hashed');
  });
});
