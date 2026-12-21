import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { detectCandidates, type GitHubRepo } from '../src/github.js';
import { countStatePostsOnDay, type QueueItem } from '../src/queue.js';
import { loadState, mergePublishResultsIntoState, validatePostedState, type PostedState } from '../src/state.js';

const TZ = 'Asia/Karachi';
const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true });
});

const T1 = '2026-12-10T14:00:00.000Z'; // 19:00 PKT, 2026-12-10
const T2 = '2026-12-12T14:00:00.000Z';

describe('per-platform postedAt', () => {
  it('is set on the first success of each platform and never overwritten or invented', () => {
    let st: PostedState = { '1': { name: 'a', announcedAt: '2026-11-28T00:00:00.000Z' } };
    st = mergePublishResultsIntoState(st, 1, 'a', { facebook: 'ok', linkedin: 'failed: x' }, T1, {});
    expect(st['1']!.postedAt).toEqual({ facebook: T1 });
    st = mergePublishResultsIntoState(st, 1, 'a', { facebook: 'ok', linkedin: 'ok' }, T2, {});
    expect(st['1']!.postedAt).toEqual({ facebook: T1, linkedin: T2 });
  });

  it('records with an older success but no postedAt get none (no invented times)', () => {
    const old: PostedState = { '1': { name: 'a', announcedAt: '2026-12-01T00:00:00.000Z', platforms: { facebook: 'ok' } } };
    const st = mergePublishResultsIntoState(old, 1, 'a', { facebook: 'ok' }, T2, {});
    expect(st['1']!.postedAt).toBeUndefined();
    expect(st['1']!.announcedAt).toBe('2026-12-01T00:00:00.000Z');
  });

  it('validates the field on load', () => {
    expect(validatePostedState({ '1': { name: 'a', announcedAt: T1, postedAt: { facebook: T1 } } }, 't')['1']!.postedAt).toEqual({ facebook: T1 });
    expect(() => validatePostedState({ '1': { name: 'a', announcedAt: T1, postedAt: { facebook: 'nope' } } }, 't')).toThrow(/postedAt/);
    expect(() => validatePostedState({ '1': { name: 'a', announcedAt: T1, postedAt: { myspace: T1 } } }, 't')).toThrow(/postedAt/);
  });
});

describe('countStatePostsOnDay', () => {
  const item = (over: Partial<QueueItem>): QueueItem => ({ id: 'q', repo: 'a', repoId: 1, status: 'done', platform: 'facebook', completedAt: T1, ...over }) as QueueItem;

  it('counts a direct post by postedAt on that local day only', () => {
    const st: PostedState = { '1': { name: 'a', announcedAt: '2026-11-28T00:00:00.000Z', platforms: { facebook: 'ok', linkedin: 'ok' }, postedAt: { facebook: T1, linkedin: T2 } } };
    expect(countStatePostsOnDay(st, [], '2026-12-10', TZ)).toEqual(['facebook']);
    expect(countStatePostsOnDay(st, [], '2026-12-12', TZ)).toEqual(['linkedin']);
    expect(countStatePostsOnDay(st, [], '2026-12-11', TZ)).toEqual([]);
  });

  it('old records without postedAt fall back to announcedAt, and failed platforms never count', () => {
    const st: PostedState = { '1': { name: 'a', announcedAt: T1, platforms: { facebook: 'ok', linkedin: 'failed: x' } } };
    expect(countStatePostsOnDay(st, [], '2026-12-10', TZ)).toEqual(['facebook']);
  });

  it('does not double count a post a done queue item already represents', () => {
    const st: PostedState = { '1': { name: 'a', announcedAt: T1, platforms: { facebook: 'ok' }, postedAt: { facebook: T1 } } };
    expect(countStatePostsOnDay(st, [item({})], '2026-12-10', TZ)).toEqual([]);
    expect(countStatePostsOnDay(st, [item({ repoId: 2 })], '2026-12-10', TZ)).toEqual(['facebook']);
  });
});

describe('existing state entries are never touched or re-announced', () => {
  const OLD: PostedState = {
    '10': { name: 'wasooli', announcedAt: '2026-12-02T14:00:00.000Z', platforms: { linkedin: 'ok', facebook: 'ok', instagram: 'failed: x' }, formats: { linkedin: { image: 'ok' } } },
    '11': { name: 'baselined-only', announcedAt: '2026-11-28T16:34:37.428Z' },
  };

  it('loading and saving an old file reads back identical, with no postedAt added', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'sa-old-'));
    dirs.push(dir);
    const file = path.join(dir, 'posted.json');
    await writeFile(file, JSON.stringify(OLD, null, 2));
    const loaded = await loadState(file);
    expect(loaded).toEqual(OLD);
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(OLD);
  });

  it('detection still treats every old entry as already announced (even with the cap counting them)', async () => {
    const repo = (id: number, name: string): GitHubRepo =>
      ({ id, name, full_name: `WebDesigner786/${name}`, html_url: 'https://github.com/x', description: 'd', homepage: `https://${name}.vercel.app`, private: false, fork: false, archived: false, topics: [], language: 'TS', created_at: '2026-01-01T00:00:00Z', pushed_at: '2026-12-01T00:00:00Z' }) as GitHubRepo;
    const repos = [repo(10, 'wasooli'), repo(11, 'baselined-only')];
    const fetchFn = (async (url: unknown) => (String(url).includes('/repos?') || String(url).includes('/users/') ? new Response(JSON.stringify(repos)) : new Response('# r'))) as typeof fetch;
    const found = await detectCandidates({ username: 'WebDesigner786', postedState: OLD, fetchFn, skipRepos: { names: new Set(), source: 't' }, logger: () => {} });
    expect(found).toEqual([]);
  });

  it('a later post on an old record keeps its statuses and announcedAt, and failed items still retry only as before', () => {
    const st = mergePublishResultsIntoState(OLD, 10, 'wasooli', { instagram: 'ok' }, T2, {});
    expect(st['10']).toMatchObject({ announcedAt: '2026-12-02T14:00:00.000Z', platforms: { linkedin: 'ok', facebook: 'ok', instagram: 'ok' }, postedAt: { instagram: T2 } });
    expect(st['11']).toEqual(OLD['11']);
  });
});
