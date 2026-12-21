/**
 * A forced Announce of a repo that already has a baseline record in state/posted.json
 * ({ name, announcedAt } with no platforms), e.g. ab-hogi-parhai (baselined 2026-11-28).
 * Live publish with mocked platforms: what is posted, what is recorded, how wave 2 is scheduled.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GitHubRepo } from '../src/github.js';
import type { PlatformPublisher } from '../src/platforms/types.js';
import { loadQueue, processQueue, saveQueue, type QueueItem } from '../src/queue.js';
import { runPrepare, runPublish } from '../src/run.js';
import { getLocalDateTimeParts } from '../src/schedule.js';
import { loadSkipRepos } from '../src/skip-repos.js';
import { loadState, mergePublishResultsIntoState, saveState } from '../src/state.js';

const tempDirs: string[] = [];
afterEach(async () => {
  while (tempDirs.length) await rm(tempDirs.pop()!, { recursive: true, force: true });
});

const TZ = 'Asia/Karachi';
const SKIP = loadSkipRepos({ env: {} });
const BASELINE = '2026-11-28T16:34:37.428Z';
const localDay = (iso: string) => getLocalDateTimeParts(Date.parse(iso), TZ).dateKey;

function repo(name: string, id: number): GitHubRepo {
  return {
    id,
    name,
    full_name: `WebDesigner786/${name}`,
    html_url: `https://github.com/WebDesigner786/${name}`,
    description: 'A TypeScript study app with a live deployment for real users.',
    homepage: `https://${name}.netlify.app`,
    private: false,
    fork: false,
    archived: false,
    topics: ['typescript'],
    language: 'TypeScript',
    default_branch: 'main',
    created_at: '2025-05-01T00:00:00Z',
    pushed_at: '2026-12-01T00:00:00Z',
  };
}

function githubFetch(repos: GitHubRepo[]): typeof fetch {
  return vi.fn<typeof fetch>(async (input) => {
    const url = String(input);
    if (url.includes('/users/WebDesigner786/repos')) return new Response(JSON.stringify(repos));
    for (const r of repos) {
      if (url.endsWith(`/repos/${r.full_name}`)) return new Response(JSON.stringify(r));
      if (url.endsWith(`/repos/${r.full_name}/readme`)) {
        return new Response(`# ${r.name}\n\n${r.description}\n\n${'Feature details and setup notes. '.repeat(12)}`);
      }
      if (url.includes(`/repos/${r.full_name}/git/trees/`)) return new Response(JSON.stringify({ tree: [] }));
    }
    return new Response('Not Found', { status: 404 });
  });
}

const otherItem = (over: Partial<QueueItem>): QueueItem =>
  ({
    id: 'other-app-x',
    repo: 'other-app',
    repoId: 901,
    fullName: 'WebDesigner786/other-app',
    platform: 'linkedin',
    language: 'ur',
    format: 'image',
    dueAt: '2026-12-12T14:30:00.000Z',
    status: 'pending',
    attempts: 0,
    createdAt: '2026-12-09T14:00:00.000Z',
    wave: 2,
    caption: 'other-app wave 2. https://other-app.netlify.app',
    portraitImageUrl: 'https://media.example/cards/other-app/portrait.jpg',
    landscapeImageUrl: 'https://media.example/cards/other-app/landscape.jpg',
    ...over,
  }) as QueueItem;

async function announce(queueItems: QueueItem[]) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'sa-forced-'));
  tempDirs.push(dir);
  const statePath = path.join(dir, 'posted.json');
  const queuePath = path.join(dir, 'queue.json');
  const draftsPath = path.join(dir, 'drafts.json');
  const backlogFile = path.join(dir, 'backlog.json');
  await saveState(statePath, {
    '801': { name: 'study-app', announcedAt: BASELINE },
    '901': { name: 'other-app', announcedAt: '2026-12-09T14:00:00.000Z', platforms: { linkedin: 'ok', facebook: 'ok', instagram: 'ok' } },
  });
  await saveQueue(queuePath, { version: 1, items: queueItems });
  await writeFile(backlogFile, JSON.stringify({ repos: [] }));
  const env: NodeJS.ProcessEnv = { ENABLE_FACEBOOK: 'true', ENABLE_LINKEDIN: 'true', ENABLE_INSTAGRAM: 'true' };

  const prep = await runPrepare({
    username: 'WebDesigner786',
    statePath,
    queuePath,
    draftsPath,
    backlogFile,
    cardsDir: path.join(dir, 'cards'),
    briefsDir: path.join(dir, 'briefs'),
    cardsRepo: 'WebDesigner786/social-autopilot',
    cardsBranch: 'main',
    dryRun: true,
    forcedRepo: 'study-app',
    nowIso: '2026-12-10T01:30:00.000Z',
    env,
    fetchFn: githubFetch([repo('study-app', 801), repo('other-app', 901)]),
    skipRepos: SKIP,
    logger: () => {},
  } as never);

  const publish = vi.fn(async () => ({ status: 'ok' as const, dryRun: false, detail: 'posted', postUrl: 'https://p/1', format: 'image' as const }));
  const platforms: PlatformPublisher[] = (['facebook', 'linkedin', 'instagram'] as const).map((name) => ({
    name,
    envFlag: `ENABLE_${name.toUpperCase()}`,
    isEnabled: () => true,
    publish,
  }));
  // Approval at 07:00 PKT on 2026-12-10 (outside the 19:00-21:30 window).
  const publishedAt = '2026-12-10T02:00:00.000Z';
  const res = await runPublish({
    statePath,
    queuePath,
    draftsPath,
    dryRun: false,
    mediaReady: false,
    nowIso: publishedAt,
    env,
    platforms,
    skipRepos: SKIP,
    rng: () => 0,
    logger: () => {},
  } as never);
  return { prep, res, publish, publishedAt, statePath, queuePath, env };
}

describe('forced Announce of a repo with a baseline record (no successful post)', () => {
  it('is planned like a new repo, posts wave 1 at approval time, records it, and queues wave 2 >= 60 h later in the window', async () => {
    const r = await announce([]);
    const item = r.prep.drafts.items[0]!;
    expect(item.selectionReason).toBe('forced');
    expect(item.copy.facebook).not.toMatch(/built earlier/i);
    expect(item.languagePlan!.activeAssignments.map((a) => `${a.platform}:${a.wave}`).sort()).toEqual([
      'facebook:1',
      'instagram:1',
      'linkedin:1',
    ]);

    // Wave 1 posts immediately at approval time (even outside the posting window).
    expect(r.publish).toHaveBeenCalledTimes(3);

    const st = await loadState(r.statePath);
    expect(st['801']!.platforms).toEqual({ facebook: 'ok', linkedin: 'ok', instagram: 'ok' });
    // announcedAt becomes the real announcement time; the baseline date is kept in baselineAt.
    expect(st['801']!.announcedAt).toBe(r.publishedAt);
    expect(st['801']!.baselineAt).toBe(BASELINE);
    // The other repo's record is untouched.
    expect(st['901']!.announcedAt).toBe('2026-12-09T14:00:00.000Z');
    expect(st['901']!.baselineAt).toBeUndefined();

    const q = await loadQueue(r.queuePath);
    const wave2 = q.items.filter((i) => i.repo === 'study-app');
    expect(wave2.map((i) => i.platform).sort()).toEqual(['facebook', 'instagram', 'linkedin']);
    for (const i of wave2) {
      expect(i.wave).toBe(2);
      expect(i.language).not.toBe(item.languagePlan!.activeAssignments.find((a) => a.platform === i.platform)!.lang);
      expect(Date.parse(i.dueAt) - Date.parse(r.publishedAt)).toBeGreaterThanOrEqual(60 * 3600 * 1000);
      const t = getLocalDateTimeParts(Date.parse(i.dueAt), TZ);
      expect(t.hour * 60 + t.minute).toBeGreaterThanOrEqual(19 * 60);
      expect(t.hour * 60 + t.minute).toBeLessThan(21 * 60 + 30);
    }
    // The wave-2 captions follow the new link wording.
    const li = wave2.find((i) => i.platform === 'linkedin')!;
    expect(li.caption).toContain('https://study-app.netlify.app');
    expect(li.caption).toContain('https://github.com/WebDesigner786/study-app');
  });

  it('wave 2 never lands on a day another repo already has a queued post on that platform', async () => {
    // other-app's LinkedIn post is queued for 19:30 PKT on 2026-12-12, the day study-app's wave 2 would be due.
    const r = await announce([otherItem({})]);
    const q = await loadQueue(r.queuePath);
    const li = q.items.find((i) => i.repo === 'study-app' && i.platform === 'linkedin')!;
    expect(localDay(li.dueAt)).not.toBe('2026-12-12');
    const fb = q.items.find((i) => i.repo === 'study-app' && i.platform === 'facebook')!;
    expect(localDay(fb.dueAt)).toBe('2026-12-12');
  });

  it('daily cap: a queue item due on the wave-1 day slides to the next day (direct wave-1 posts count against the cap)', async () => {
    // other-app's Facebook wave 2 is queued for 19:00 PKT on 2026-12-10, the same local day as study-app's wave 1.
    const r = await announce([otherItem({ id: 'other-app-fb', platform: 'facebook', dueAt: '2026-12-10T14:00:00.000Z' })]);
    const publish = vi.fn(async () => ({ status: 'ok' as const, dryRun: false, detail: 'posted', postUrl: 'https://fb/2', format: 'image' as const }));
    const res = await processQueue({
      queuePath: r.queuePath,
      statePath: r.statePath,
      dryRun: false,
      nowIso: '2026-12-10T14:10:00.000Z',
      env: { ...r.env, META_PAGE_TOKEN: 'test-token', META_PAGE_ID: '1' },
      platforms: [{ name: 'facebook', envFlag: 'ENABLE_FACEBOOK', isEnabled: () => true, publish }],
      skipRepos: SKIP,
      fetchFn: (async () => new Response(null, { status: 200, headers: { 'content-type': 'image/jpeg' } })) as never,
      checkStateLock: async () => ({ locked: false, reason: 'none' }),
      rng: () => 0,
      logger: () => {},
    } as never);
    // The wave-1 Facebook post of this local day is in state (postedAt), so the queue item slides: never dropped, never doubled.
    expect(res.executions.find((e: { itemId?: string; id?: string }) => (e.itemId ?? e.id) === 'other-app-fb')).toMatchObject({ action: 'slid-daily-cap' });
    expect(publish).not.toHaveBeenCalled();
    const q = await loadQueue(r.queuePath);
    const slid = q.items.find((i) => i.id === 'other-app-fb')!;
    expect(slid.status).toBe('pending');
    expect(localDay(slid.dueAt)).toBe('2026-12-11');
    expect((await loadState(r.statePath))['801']!.postedAt?.facebook).toBe(r.publishedAt);
  });
});

describe('mergePublishResultsIntoState: announcedAt on the first successful post', () => {
  const T = '2026-12-10T02:00:00.000Z';
  it('baseline-only record: announcedAt moves to the publish time, baselineAt keeps the old date; reload keeps both', async () => {
    const st = mergePublishResultsIntoState({ '1': { name: 'a', announcedAt: BASELINE } }, 1, 'a', { linkedin: 'ok' }, T, {});
    expect(st['1']).toMatchObject({ announcedAt: T, baselineAt: BASELINE, platforms: { linkedin: 'ok' } });
    const dir = await mkdtemp(path.join(os.tmpdir(), 'sa-forced-'));
    tempDirs.push(dir);
    await saveState(path.join(dir, 's.json'), st);
    expect((await loadState(path.join(dir, 's.json')))['1']).toMatchObject({ announcedAt: T, baselineAt: BASELINE });
  });

  it('only failures: nothing moves', () => {
    const st = mergePublishResultsIntoState({ '1': { name: 'a', announcedAt: BASELINE } }, 1, 'a', { linkedin: 'failed: x' }, T, {});
    expect(st['1']!.announcedAt).toBe(BASELINE);
    expect(st['1']!.baselineAt).toBeUndefined();
  });

  it('already announced (an ok exists): later posts never move announcedAt again', () => {
    const before = { '1': { name: 'a', announcedAt: '2026-12-01T00:00:00.000Z', baselineAt: BASELINE, platforms: { linkedin: 'ok' as const } } };
    const st = mergePublishResultsIntoState(before, 1, 'a', { facebook: 'ok' }, T, {});
    expect(st['1']).toMatchObject({ announcedAt: '2026-12-01T00:00:00.000Z', baselineAt: BASELINE });
  });

  it('a brand-new repo (no record) gets announcedAt = publish time and no baselineAt', () => {
    const st = mergePublishResultsIntoState({}, 2, 'b', { linkedin: 'ok' }, T, {});
    expect(st['2']!.announcedAt).toBe(T);
    expect(st['2']!.baselineAt).toBeUndefined();
  });
});
