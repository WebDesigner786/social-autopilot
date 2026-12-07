/**
 * Decision 19: project feed for the portfolio + caption link strategy.
 * The portfolio's own validator and fixture are vendored (unchanged copies) in tests/fixtures/project-feed/
 * from m-abdullah-project-feed (api/_lib/project-feed-schema.js, tests/fixtures/projects/ab-hogi-parhai.json).
 */
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { computeBriefHash, loadCachedBrief } from '../src/brief.js';
import {
  applyCaseStudyFailSafe,
  applyLinkStrategy,
  caseStudyUrlFor,
  checkCaseStudyUrl,
  DEFAULT_LINK_STRATEGY,
  dropCaseStudyLinks,
  extractUrls,
  loadLinkStrategy,
  resolveProjectLinks,
  stripLinks,
  toCaseStudySlug,
  type ProjectLinks,
} from '../src/link-strategy.js';
import { formatDraftLinksLines } from '../src/notify.js';
import {
  buildFeedProjectDraft,
  finalizeFeedProject,
  mergeFeedIndex,
  pruneFeedMediaForSlugs,
  publishFeedToGhPages,
  sha256Hex,
  stageFeedFiles,
  verifyFeedFiles,
} from '../src/project-feed.js';
import { processQueue, saveQueue, type QueueItem } from '../src/queue.js';
import { saveState } from '../src/state.js';
import type { PlatformPostPayload, PlatformPublisher } from '../src/platforms/types.js';
import type { SkipRepoList } from '../src/skip-repos.js';
import { validateFeedIndex, validateFeedProject } from './fixtures/project-feed/project-feed-schema.js';

const FIXTURE = JSON.parse(readFileSync('tests/fixtures/project-feed/ab-hogi-parhai.json', 'utf8'));
const MEDIA_HOST = 'media.m-abdullah.me';

const AHP_LINKS: ProjectLinks = resolveProjectLinks({
  repoName: 'ab-hogi-parhai',
  liveUrl: 'https://ab-hogiparhai.netlify.app',
  repoUrl: 'https://github.com/WebDesigner786/ab-hogi-parhai',
  overrides: { sourceUrl: 'https://github.com/itxmeabdullah/abhogiparhai' },
  strategy: loadLinkStrategy(),
});
const CASE = 'https://www.m-abdullah.me/projects/ab-hogi-parhai';
const LIVE = 'https://ab-hogiparhai.netlify.app';
const SOURCE = 'https://github.com/itxmeabdullah/abhogiparhai';
const OLD_REPO = 'https://github.com/WebDesigner786/ab-hogi-parhai';
const utm = (platform: string, wave: number, lang: string) =>
  `${CASE}?utm_source=${platform}&utm_medium=social&utm_campaign=ab-hogi-parhai&utm_content=wave${wave}-${lang}`;

describe('feed documents match the portfolio schema', () => {
  const fromFixture = () =>
    buildFeedProjectDraft({
      displayName: FIXTURE.displayName,
      tagline: FIXTURE.tagline,
      brief: { oneLiner: FIXTURE.summary, features: FIXTURE.features, techStack: FIXTURE.stack },
      liveUrl: FIXTURE.liveUrl,
      sourceUrl: FIXTURE.sourceUrl,
      variants: {
        en: { status: 'ready', videos: Object.fromEntries(Object.entries(FIXTURE.media.en).map(([k, v]) => [k, { publicUrl: v }])) },
        ur: { status: 'ready', videos: Object.fromEntries(Object.entries(FIXTURE.media.ur).map(([k, v]) => [k, { publicUrl: v }])) },
      },
      cards: { portrait: { publicUrl: FIXTURE.cards.portrait }, landscape: { publicUrl: FIXTURE.cards.landscape } },
      mediaHost: MEDIA_HOST,
    });

  it('a project built from the fixture data equals the fixture (same keys, same order, same validated values)', () => {
    const doc = finalizeFeedProject(fromFixture(), 'ab-hogi-parhai', FIXTURE.announcedAt);
    expect(Object.keys(doc)).toEqual(Object.keys(FIXTURE));
    const ours = validateFeedProject(JSON.parse(JSON.stringify(doc)), 'ab-hogi-parhai');
    const theirs = validateFeedProject(FIXTURE, 'ab-hogi-parhai');
    expect(ours.ok, JSON.stringify(ours)).toBe(true);
    expect(ours).toEqual(theirs);
  });

  it('long or messy text is cleaned and clipped to the portfolio limits; non-media-host and skipped videos are left out', () => {
    const draft = buildFeedProjectDraft({
      displayName: 'A'.repeat(120),
      tagline: `Line one\u0007\n  line two ${'x'.repeat(300)}`,
      brief: { oneLiner: 'One liner here', solution: 'S'.repeat(1500), features: Array.from({ length: 20 }, (_, i) => `Feature ${i}`), techStack: ['React', 'React', 'TypeScript'] },
      liveUrl: 'http://insecure.example.com',
      sourceUrl: 'https://user:pw@github.com/x/y',
      variants: {
        en: { status: 'ready', videos: { vertical: { publicUrl: 'https://webdesigner786.github.io/social-autopilot/media/x/en/vertical.mp4' } } },
        ur: { status: 'fallback', videos: { vertical: { publicUrl: `https://${MEDIA_HOST}/media/x/ur/vertical.mp4` } } },
      },
      mediaHost: MEDIA_HOST,
    });
    const doc = finalizeFeedProject(draft, 'messy', '2026-12-08T10:00:00Z');
    const res = validateFeedProject(JSON.parse(JSON.stringify(doc)), 'messy');
    expect(res.ok, JSON.stringify(res)).toBe(true);
    expect(doc.displayName.length).toBeLessThanOrEqual(80);
    expect(doc.tagline.length).toBeLessThanOrEqual(200);
    expect(doc.summary.length).toBeLessThanOrEqual(1200);
    expect(doc.features).toHaveLength(12);
    expect(doc.stack).toEqual(['React', 'TypeScript']);
    expect(doc.liveUrl).toBeUndefined();
    expect(doc.sourceUrl).toBeUndefined();
    expect(doc.media).toEqual({});
  });
});

describe('index.json merge', () => {
  const entry = (slug: string, announcedAt: string) => ({ slug, displayName: slug, tagline: `${slug} tagline`, announcedAt });

  it('keeps every other entry (even unreadable ones), replaces the same slug, newest first, and validates', () => {
    const existing = {
      projects: [entry('old-one', '2026-11-01T00:00:00.000Z'), { slug: 'broken', note: 'hand-edited' }, entry('ab-hogi-parhai', '2026-12-05T09:00:00.000Z')],
    };
    const merged = mergeFeedIndex(existing, { ...entry('ab-hogi-parhai', '2026-12-05T09:00:00.000Z'), liveUrl: LIVE, sourceUrl: SOURCE });
    const slugs = merged.projects.map((p) => (p as { slug: string }).slug);
    expect(slugs).toEqual(['ab-hogi-parhai', 'old-one', 'broken']);
    expect(merged.projects).toContainEqual({ slug: 'broken', note: 'hand-edited' });
    const v = validateFeedIndex(merged);
    expect(v.ok).toBe(true);
    expect(v.ok && v.entries.map((e: { slug: string }) => e.slug)).toEqual(['ab-hogi-parhai', 'old-one']);
    const added = mergeFeedIndex(merged, entry('new-app', '2026-12-08T15:00:00.000Z'));
    expect(added.projects.map((p) => (p as { slug: string }).slug)).toEqual(['new-app', 'ab-hogi-parhai', 'old-one', 'broken']);
    expect(mergeFeedIndex([entry('bare-array', '2026-01-01T00:00:00.000Z')], entry('x', '2026-02-01T00:00:00.000Z')).projects).toHaveLength(2);
  });

  it('staging writes <slug>.json and the merged index, keeps the first announcedAt on a re-announce, and refuses a corrupt index', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'sa-feed-'));
    await mkdir(path.join(dir, 'projects'), { recursive: true });
    await writeFile(path.join(dir, 'projects', 'index.json'), JSON.stringify({ projects: [entry('ab-hogi-parhai', '2026-12-05T09:00:00.000Z'), entry('other', '2026-10-01T00:00:00.000Z')] }));
    const draft = buildFeedProjectDraft({ displayName: 'Ab Hogi Parhai', tagline: 'Study workspace.', brief: { oneLiner: 'Answers from your own material.' }, liveUrl: LIVE, sourceUrl: SOURCE, mediaHost: MEDIA_HOST });
    const res = await stageFeedFiles(dir, { projects: [{ slug: 'ab-hogi-parhai', draft }], feedBaseUrl: `https://${MEDIA_HOST}/projects`, nowIso: '2026-12-08T15:00:00.000Z' });
    const doc = JSON.parse(await readFile(path.join(dir, 'projects', 'ab-hogi-parhai.json'), 'utf8'));
    expect(doc.announcedAt).toBe('2026-12-05T09:00:00.000Z');
    expect(validateFeedProject(doc, 'ab-hogi-parhai').ok).toBe(true);
    const idx = JSON.parse(await readFile(path.join(dir, 'projects', 'index.json'), 'utf8'));
    expect(idx.projects.map((p: { slug: string }) => p.slug)).toEqual(['ab-hogi-parhai', 'other']);
    expect(res.files.map((f) => f.url)).toEqual([`https://${MEDIA_HOST}/projects/ab-hogi-parhai.json`, `https://${MEDIA_HOST}/projects/index.json`]);
    expect(res.files[0]!.sha256).toBe(sha256Hex(await readFile(path.join(dir, 'projects', 'ab-hogi-parhai.json'), 'utf8')));

    await writeFile(path.join(dir, 'projects', 'index.json'), '{ not json');
    await expect(stageFeedFiles(dir, { projects: [{ slug: 'ab-hogi-parhai', draft }], feedBaseUrl: `https://${MEDIA_HOST}/projects` })).rejects.toThrow(/refusing to overwrite/);
  });
});

describe('gh-pages publish and checksum verification', () => {
  const draft = buildFeedProjectDraft({ displayName: 'Demo', tagline: 'A demo.', brief: { oneLiner: 'Demo app summary.' }, mediaHost: MEDIA_HOST });

  it('uses a gh-pages worktree, adds only projects/, pushes, and retries once a concurrent push wins', async () => {
    const calls: string[] = [];
    let pushes = 0;
    const runCommand = vi.fn(async (_cmd: string, args: readonly string[]) => {
      calls.push(args.join(' '));
      if (args[0] === 'ls-remote') return { stdout: 'abc refs/heads/gh-pages\n', stderr: '' };
      if (args[0] === 'worktree' && args[1] === 'add') await mkdir(String(args[3]), { recursive: true });
      if (args.includes('status')) return { stdout: '?? projects/demo.json\n', stderr: '' };
      if (args.includes('push') && ++pushes === 1) throw new Error('rejected: fetch first');
      return { stdout: '', stderr: '' };
    });
    const res = await publishFeedToGhPages({ projects: [{ slug: 'demo', draft }], feedBaseUrl: `https://${MEDIA_HOST}/projects`, runCommand, logger: () => {} });
    expect(res.pushed).toBe(true);
    expect(pushes).toBe(2);
    expect(calls.filter((c) => c.includes(' add --all projects'))).toHaveLength(2);
    expect(calls.some((c) => / add --all (cards|media)/.test(c))).toBe(false);
    expect(calls.filter((c) => c.startsWith('worktree remove'))).toHaveLength(2);
    expect(calls.find((c) => c.includes('commit -m'))).toContain('chore(feed): publish project page data for demo [skip ci]');
  });

  it('a dry run only stages; verification waits until the served bytes match the sha256', async () => {
    const runCommand = vi.fn();
    const dry = await publishFeedToGhPages({ projects: [{ slug: 'demo', draft }], feedBaseUrl: `https://${MEDIA_HOST}/projects`, dryRun: true, runCommand, logger: () => {} });
    expect(dry.dryRun).toBe(true);
    expect(runCommand).not.toHaveBeenCalled();

    const body = '{"slug":"demo"}\n';
    let served = 0;
    const fetchFn = vi.fn(async () => (++served < 3 ? new Response('{"slug":"old"}', { status: 200 }) : new Response(body, { status: 200 })));
    const ok = await verifyFeedFiles([{ path: 'projects/demo.json', url: `https://${MEDIA_HOST}/projects/demo.json`, sha256: sha256Hex(body) }], {
      fetchFn: fetchFn as unknown as typeof fetch,
      sleep: async () => {},
      intervalMs: 1,
    });
    expect(ok.ok).toBe(true);
    expect(fetchFn).toHaveBeenCalledTimes(3);

    let t = 0;
    const never = await verifyFeedFiles([{ path: 'p', url: 'https://x.test/p.json', sha256: 'f'.repeat(64) }], {
      fetchFn: (async () => new Response('nope', { status: 404 })) as unknown as typeof fetch,
      sleep: async () => {},
      now: () => (t += 60_000),
      timeoutMs: 120_000,
    });
    expect(never.ok).toBe(false);
    expect(never.pending[0]!.reason).toBe('HTTP 404');
  });

  it('retention pruning removes dead media/card links from project files but keeps the page', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'sa-feed-prune-'));
    const doc = finalizeFeedProject(
      { ...draft, media: { en: { vertical: `https://${MEDIA_HOST}/media/demo/en/vertical.abc.mp4` } }, cards: { portrait: `https://${MEDIA_HOST}/cards/demo/portrait.jpg` } },
      'demo',
      '2026-10-01T00:00:00Z',
    );
    await mkdir(path.join(dir, 'projects'));
    await writeFile(path.join(dir, 'projects', 'demo.json'), JSON.stringify(doc));
    await writeFile(path.join(dir, 'projects', 'index.json'), JSON.stringify({ projects: [] }));
    expect(await pruneFeedMediaForSlugs(path.join(dir, 'projects'), ['demo'])).toEqual(['demo.json']);
    const after = JSON.parse(await readFile(path.join(dir, 'projects', 'demo.json'), 'utf8'));
    expect(after.media).toEqual({});
    expect(after.cards).toEqual({});
    expect(validateFeedProject(after, 'demo').ok).toBe(true);
  });
});

describe('caption link strategy', () => {
  const linkedinBody = `I built Ab Hogi Parhai.\n\nIt answers from your own slides.\n\n${LIVE}`;
  const facebookUr = `Maine Ab Hogi Parhai banaya hai. Stack: React, Supabase. Yahan dekh sakte hain: ${LIVE}`;

  it('LinkedIn: case study first, then the live app; tracking tags on the case study only', () => {
    const out = applyLinkStrategy(linkedinBody, { platform: 'linkedin', wave: 1, lang: 'en', links: AHP_LINKS });
    expect(out).toBe(`I built Ab Hogi Parhai.\n\nIt answers from your own slides.\n\nCase study: ${utm('linkedin', 1, 'en')}\nTry it live: ${LIVE}`);
    expect(extractUrls(out)).toEqual([utm('linkedin', 1, 'en'), LIVE]);
  });

  it('Facebook: live app first, then the case study; a trailing "here:" label is removed with its link', () => {
    const out = applyLinkStrategy(facebookUr, { platform: 'facebook', wave: 1, lang: 'ur', links: AHP_LINKS });
    expect(out).toBe(`Maine Ab Hogi Parhai banaya hai. Stack: React, Supabase.\n\nLive app: ${LIVE}\nCase study: ${utm('facebook', 1, 'ur')}`);
  });

  it('Instagram: "link in bio" wording only, never a URL (added before the hashtags when missing)', () => {
    const out = applyLinkStrategy(`Study smarter. ${LIVE}\n\n#React #Supabase`, { platform: 'instagram', wave: 1, lang: 'en', links: AHP_LINKS });
    expect(out).toBe('Study smarter.\n\nLink in bio.\n\n#React #Supabase');
    expect(applyLinkStrategy('Dekhein link in bio.', { platform: 'instagram', wave: 2, lang: 'ur', links: AHP_LINKS })).toBe('Dekhein link in bio.');
  });

  it('wave 2 adds the source link from the brief sourceUrl; the archived repo URL never appears', () => {
    const wave2 = `A closer look.\n\nTry it live: ${LIVE}\n\nCode on GitHub: ${OLD_REPO}\n\nFeedback is welcome.`;
    const out = applyLinkStrategy(wave2, { platform: 'linkedin', wave: 2, lang: 'en', links: AHP_LINKS });
    expect(out).toBe(`A closer look.\n\nFeedback is welcome.\n\nCase study: ${utm('linkedin', 2, 'en')}\nTry it live: ${LIVE}\nCode on GitHub: ${SOURCE}`);
    expect(out).not.toContain(OLD_REPO);
    const fb = applyLinkStrategy(wave2, { platform: 'facebook', wave: 2, lang: 'ur', links: AHP_LINKS });
    expect(extractUrls(fb)).toEqual([LIVE, utm('facebook', 2, 'ur'), SOURCE]);
  });

  it('applying the strategy twice changes nothing (no duplicated links)', () => {
    const once = applyLinkStrategy(linkedinBody, { platform: 'linkedin', wave: 1, lang: 'en', links: AHP_LINKS });
    expect(applyLinkStrategy(once, { platform: 'linkedin', wave: 1, lang: 'en', links: AHP_LINKS })).toBe(once);
  });

  it('per-repo brief overrides: link order, source link and case-study slug; no live app -> wave 1 links the source', () => {
    const links = resolveProjectLinks({
      repoName: 'nust-concordia-app',
      liveUrl: null,
      repoUrl: 'https://github.com/WebDesigner786/nust-concordia-app',
      overrides: { linkOrder: { linkedin: ['live', 'caseStudy'] }, caseStudySlug: 'nust-concordia', sourceUrl: 'https://github.com/someone/nc' },
      strategy: DEFAULT_LINK_STRATEGY,
    });
    expect(links.caseStudyUrl).toBe('https://www.m-abdullah.me/projects/nust-concordia');
    expect(links.order).toEqual({ linkedin: ['live', 'caseStudy'], facebook: ['live', 'caseStudy'] });
    const out = applyLinkStrategy('Built it.', { platform: 'linkedin', wave: 1, lang: 'en', links });
    expect(extractUrls(out)).toEqual([
      'https://github.com/someone/nc',
      caseStudyUrlFor(links, 'linkedin', 1, 'en'),
    ]);
    expect(toCaseStudySlug('My_App.v2')).toBe('my-app-v2');
  });

  it('the ab-hogi-parhai brief carries sourceUrl at the top level, so the pinned brief hash is unchanged', async () => {
    const cached = await loadCachedBrief('ab-hogi-parhai');
    expect(cached?.sourceUrl).toBe(SOURCE);
    const pinned = JSON.parse(readFileSync('brand/approved-scripts/ab-hogi-parhai/en.json', 'utf8')) as { briefHash: string };
    expect(computeBriefHash(cached!.brief, 'ab-hogi-parhai')).toBe(pinned.briefHash);
  });

  it('brand/link-strategy.json is valid and says LinkedIn case-study-first, Facebook live-first, Instagram link-in-bio', () => {
    const s = loadLinkStrategy();
    expect(s.caseStudyBaseUrl).toBe('https://www.m-abdullah.me/projects/');
    expect(s.platforms.linkedin.order).toEqual(['caseStudy', 'live']);
    expect(s.platforms.facebook.order).toEqual(['live', 'caseStudy']);
    expect(s.platforms.instagram.mode).toBe('link-in-bio');
    expect(s.feed.baseUrl).toBe('https://media.m-abdullah.me/projects');
  });

  it('stripLinks leaves unknown links and normal sentences alone', () => {
    expect(stripLinks('See https://example.com/docs for more.', [LIVE])).toBe('See https://example.com/docs for more.');
  });
});

describe('case-study fail-safe (HTTP 200 just before posting)', () => {
  const caption = applyLinkStrategy('Built it.', { platform: 'facebook', wave: 1, lang: 'en', links: AHP_LINKS });

  it('a page that does not return 200 is dropped from the caption; the live link stays; results are cached per page', async () => {
    const check = vi.fn(async (url: string) => ({ ok: false, url, attempts: 3, status: 404, detail: 'HTTP 404' }));
    const cache = new Map();
    const res = await applyCaseStudyFailSafe(caption, { caseStudyBaseUrl: CASE, check, cache });
    expect(res.dropped?.url).toBe(CASE);
    expect(res.text).toBe(`Built it.\n\nTry it live: ${LIVE}`);
    await applyCaseStudyFailSafe(caption, { caseStudyBaseUrl: CASE, check, cache });
    expect(check).toHaveBeenCalledTimes(1);
    const ok = await applyCaseStudyFailSafe(caption, { caseStudyBaseUrl: CASE, check: async (url) => ({ ok: true, url, attempts: 1, status: 200 }) });
    expect(ok).toEqual({ text: caption });
    expect(dropCaseStudyLinks('No links here.', CASE)).toBe('No links here.');
  });

  it('checkCaseStudyUrl: 3 tries, only HTTP 200 counts', async () => {
    const statuses = [503, 404, 200];
    const fetchFn = vi.fn(async () => new Response('x', { status: statuses.shift()! }));
    const r = await checkCaseStudyUrl(CASE, { fetchFn: fetchFn as unknown as typeof fetch, sleep: async () => {} });
    expect(r).toMatchObject({ ok: true, attempts: 3, status: 200 });
    const r2 = await checkCaseStudyUrl(CASE, { fetchFn: (async () => new Response(null, { status: 204 })) as unknown as typeof fetch, sleep: async () => {} });
    expect(r2).toMatchObject({ ok: false, attempts: 3, status: 204 });
  });

  it('a queued wave-2 post with a dead case-study page goes out with the live link only and Telegram says so', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'sa-cs-queue-'));
    const statePath = path.join(dir, 'posted.json');
    const queuePath = path.join(dir, 'queue.json');
    await saveState(statePath, { '9': { name: 'ab-hogi-parhai', announcedAt: '2026-12-05T14:00:00.000Z', platforms: { facebook: 'ok' }, formats: { facebook: { 'image:ur': 'ok' } } } });
    const wave2Caption = applyLinkStrategy(`A closer look.\n\nTry it live: ${LIVE}`, { platform: 'facebook', wave: 2, lang: 'en', links: AHP_LINKS });
    const item: QueueItem = {
      id: 'ahp-facebook-en-w2',
      repo: 'ab-hogi-parhai',
      repoId: 9,
      fullName: 'WebDesigner786/ab-hogi-parhai',
      platform: 'facebook',
      language: 'en',
      format: 'image',
      dueAt: '2026-12-08T14:05:00.000Z',
      status: 'pending',
      attempts: 0,
      createdAt: '2026-12-05T14:00:00.000Z',
      wave: 2,
      wave1Language: 'ur',
      wave1Caption: 'Maine Ab Hogi Parhai banaya hai.',
      caption: wave2Caption,
      primaryLink: LIVE,
      repoUrl: OLD_REPO,
      liveUrl: LIVE,
      cardTitle: 'Ab Hogi Parhai',
      cardTagline: 'Study workspace',
      portraitImageUrl: `https://${MEDIA_HOST}/cards/ab-hogi-parhai/portrait.jpg`,
      landscapeImageUrl: `https://${MEDIA_HOST}/cards/ab-hogi-parhai/landscape.jpg`,
    };
    await saveQueue(queuePath, { version: 1, items: [item] });
    const posted: PlatformPostPayload[] = [];
    const fb: PlatformPublisher = {
      name: 'facebook',
      envFlag: 'ENABLE_FACEBOOK',
      isEnabled: () => true,
      async publish(payload) {
        posted.push(payload);
        return { status: 'ok', dryRun: false, format: 'image', detail: 'posted' };
      },
    };
    const telegrams: string[] = [];
    const notifyFetchFn = vi.fn<typeof fetch>(async (_u, init) => {
      telegrams.push((JSON.parse(String(init?.body)) as { text: string }).text);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    const caseFetch = vi.fn(async () => new Response('Not found', { status: 404 }));
    const res = await processQueue({
      skipRepos: { names: new Set(), source: 'test' } as SkipRepoList,
      queuePath,
      statePath,
      dryRun: false,
      nowIso: '2026-12-08T14:10:00.000Z',
      env: { AUTOPILOT_ENABLED: 'true', ENABLE_FACEBOOK: 'true', META_PAGE_TOKEN: 'fake-page-token', META_PAGE_ID: '123', TELEGRAM_BOT_TOKEN: '1:A', TELEGRAM_CHAT_ID: '2' },
      platforms: [fb],
      fetchFn: (async () => new Response(null, { status: 200, headers: { 'content-type': 'image/jpeg' } })) as unknown as typeof fetch,
      caseStudyCheck: (url) => checkCaseStudyUrl(url, { fetchFn: caseFetch as unknown as typeof fetch, sleep: async () => {} }),
      notifyFetchFn,
      checkWave1Exists: async () => ({ exists: true }),
      logger: () => {},
    });
    expect(res.executions[0]?.action, JSON.stringify(res.executions[0])).toBe('posted');
    expect(caseFetch).toHaveBeenCalledTimes(3);
    expect(posted[0]!.text).not.toContain('m-abdullah.me/projects');
    expect(posted[0]!.text).toContain(`Try it live: ${LIVE}`);
    expect(posted[0]!.text).toContain(`Code on GitHub: ${SOURCE}`);
    expect(telegrams.some((t) => t.includes('Case-study link dropped (facebook EN, wave 2)') && t.includes('No dead link was posted'))).toBe(true);
  });
});

describe('Telegram draft links and workflow wiring', () => {
  it('shows the exact links per post and the case-study state', () => {
    const lines = formatDraftLinksLines({
      caseStudyUrl: CASE,
      caseStudyState: 'after-approval',
      caseStudyDetail: 'HTTP 404',
      posts: [
        { platform: 'linkedin', lang: 'en', wave: 1, urls: [utm('linkedin', 1, 'en'), LIVE] },
        { platform: 'instagram', lang: 'ur', wave: 1, urls: [] },
      ],
    }).join('\n');
    expect(lines).toContain(`Case study: ${CASE} - not live yet (HTTP 404): will exist after approval (feed page)`);
    expect(lines).toContain(`- linkedin EN wave 1:\n  1. ${utm('linkedin', 1, 'en')}\n  2. ${LIVE}`);
    expect(lines).toContain('- instagram UR wave 1: no URL ("link in bio")');
    expect(formatDraftLinksLines({ caseStudyUrl: CASE, caseStudyState: 'ok', posts: [] }).join('\n')).toContain('returns HTTP 200 now');
  });

  it('Announce publish checks the case-study link right before each Wave-1 post (live mode only)', () => {
    const run = readFileSync('src/run.ts', 'utf8');
    const check = run.indexOf('const safe = await applyCaseStudyFailSafe(payload.text');
    expect(check).toBeGreaterThan(0);
    expect(check).toBeLessThan(run.indexOf('await ensureHostedMediaReady(publisher, payload, options, env, log);\n          const outcome = await publisher.publish(payload'));
    expect(run.slice(check - 200, check)).toContain('if (!options.dryRun && item.links)');
  });

  it('the feed is published after approval, before Wave 1, and its failure never blocks posting', () => {
    const wf = readFileSync('.github/workflows/announce.yml', 'utf8');
    const feed = wf.indexOf('npm run feed:publish');
    expect(feed).toBeGreaterThan(wf.indexOf('environment: production'));
    expect(feed).toBeLessThan(wf.indexOf('npm run run:publish'));
    expect(wf.slice(wf.lastIndexOf('- name:', feed), feed)).toContain('continue-on-error: true');
  });
});
