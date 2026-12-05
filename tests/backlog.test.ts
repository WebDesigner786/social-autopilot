import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  backlogCandidates,
  backlogGate,
  isBacklogFramed,
  classifyRecordedRepos,
  loadBacklogList,
  newRepoAnnouncedOnLocalDay,
  projectBacklogDates,
  rankBacklogCandidates,
} from '../src/backlog.js';
import type { GitHubRepo } from '../src/github.js';
import type { PlatformPublisher } from '../src/platforms/types.js';
import { loadQueue, processQueue, saveQueue, type QueueItem } from '../src/queue.js';
import { runPrepare, runPublish } from '../src/run.js';
import { buildScriptUserPrompt } from '../src/script.js';
import { getLocalDateTimeParts, parsePostingWindow } from '../src/schedule.js';
import { loadSkipRepos, type SkipRepoList } from '../src/skip-repos.js';
import { loadState, saveState, type PostedState } from '../src/state.js';

const tempDirs: string[] = [];
async function tmp(): Promise<string> {
  const d = await mkdtemp(path.join(os.tmpdir(), 'sa-backlog-'));
  tempDirs.push(d);
  return d;
}
afterEach(async () => {
  while (tempDirs.length) await rm(tempDirs.pop()!, { recursive: true, force: true });
});

const COMMITTED = loadSkipRepos({ env: {} });
const NONE: SkipRepoList = { names: new Set(), source: 'none' };
const TZ = 'Asia/Karachi';
const WINDOW = parsePostingWindow('19:00-21:30');

function repo(name: string, id: number): GitHubRepo {
  return {
    id,
    name,
    full_name: `WebDesigner786/${name}`,
    html_url: `https://github.com/WebDesigner786/${name}`,
    description: 'A TypeScript project with a live deployment for real users.',
    homepage: `https://${name}.vercel.app`,
    private: false,
    fork: false,
    archived: false,
    topics: ['typescript'],
    language: 'TypeScript',
    default_branch: 'main',
    created_at: '2025-05-01T00:00:00Z',
    pushed_at: '2025-06-01T00:00:00Z',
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

const BASELINE = '2026-11-28T00:00:00.000Z';

describe('backlog allow-list (brand/backlog.json)', () => {
  it('committed file loads, is your approved order, and never contains a skip-listed repo', () => {
    const list = loadBacklogList(COMMITTED);
    expect(list).toEqual(['nust-concordia-app', 'hooklabs-ai']);
    for (const n of list) expect(COMMITTED.names.has(n)).toBe(false);
  });

  it('fails closed when a skip-listed repo (wasooli, autopilot-live-test) is listed', async () => {
    const d = await tmp();
    const f = path.join(d, 'b.json');
    await writeFile(f, JSON.stringify({ repos: ['old-app', 'WebDesigner786/Wasooli'] }));
    expect(() => loadBacklogList(COMMITTED, f)).toThrow(/skip-listed repo\(s\) wasooli/);
    await writeFile(f, JSON.stringify({ repos: ['autopilot-live-test'] }));
    expect(() => loadBacklogList(COMMITTED, f)).toThrow(/skip-listed/);
    await writeFile(f, JSON.stringify({ repos: 'old-app' }));
    expect(() => loadBacklogList(NONE, f)).toThrow(/must look like/);
    await writeFile(f, JSON.stringify({ repos: ['WebDesigner786/Old-App', 'old-app', 'second'] }));
    expect(loadBacklogList(NONE, f)).toEqual(['old-app', 'second']);
  });
});

describe('selection rules', () => {
  const state: PostedState = {
    '1': { name: 'signalmend', announcedAt: BASELINE, platforms: { linkedin: 'ok' } },
    '2': { name: 'wasooli', announcedAt: BASELINE, platforms: { linkedin: 'ok' } },
    '3': { name: 'old-app', announcedAt: BASELINE },
    '4': { name: 'second', announcedAt: BASELINE, platforms: {} },
    '5': { name: 'queued-one', announcedAt: BASELINE },
  };

  it('classifies announced / never announced / skip-listed', () => {
    expect(classifyRecordedRepos(state, COMMITTED)).toEqual({
      announced: ['signalmend'],
      neverAnnounced: ['old-app', 'queued-one', 'second'],
      skipListed: ['wasooli'],
    });
  });

  it('candidates follow list order; never announced only; skip list and pending queue items excluded', () => {
    const list = ['second', 'signalmend', 'wasooli', 'queued-one', 'old-app', 'unknown'];
    expect(
      backlogCandidates({ state, backlogList: list, skipRepos: COMMITTED, pendingQueueRepos: new Set(['queued-one']) }).map((c) => c.name),
    ).toEqual(['second', 'old-app']);
  });

  it('max 1 per 7 days, and never on a day a new repo was announced', () => {
    const now = Date.parse('2026-12-10T10:00:00Z');
    expect(backlogGate(state, now, TZ)).toEqual({ allowed: true });
    const recent: PostedState = { ...state, '3': { ...state['3']!, backlogQueuedAt: '2026-12-05T10:00:00.000Z' } };
    expect(backlogGate(recent, now, TZ)).toMatchObject({ allowed: false, reason: expect.stringContaining('weekly cap') });
    const eightDays: PostedState = { ...state, '3': { ...state['3']!, backlogQueuedAt: '2026-12-02T09:00:00.000Z' } };
    expect(backlogGate(eightDays, now, TZ)).toEqual({ allowed: true });
    // A new repo announced at 09:30 PKT today (04:30 UTC) blocks the whole local day.
    const newToday: PostedState = { ...state, '9': { name: 'brand-new', announcedAt: '2026-12-10T04:30:00.000Z', platforms: { linkedin: 'ok' } } };
    expect(newRepoAnnouncedOnLocalDay(newToday, now, TZ)).toBe(true);
    expect(backlogGate(newToday, now, TZ)).toMatchObject({ allowed: false, reason: expect.stringContaining('new repo') });
    // Baseline records (no successful post) never count as "announced today".
    expect(newRepoAnnouncedOnLocalDay({ '3': { name: 'x', announcedAt: '2026-12-10T04:30:00.000Z' } }, now, TZ)).toBe(false);
  });

  it('ranking: live URL > screenshots > recently pushed > stars', () => {
    const r = rankBacklogCandidates([
      { name: 'no-live', liveUrl: null, readme: '![s](a.png)', pushedAt: '2026-12-01', stars: 9 },
      { name: 'live-old', liveUrl: 'x', readme: '', pushedAt: '2025-01-01', stars: 0 },
      { name: 'live-shots', liveUrl: 'x', readme: '<img src="a.png">', pushedAt: '2024-01-01', stars: 0 },
      { name: 'live-new', liveUrl: 'x', readme: '', pushedAt: '2026-11-01', stars: 0 },
    ]);
    expect(r.map((x) => x.name)).toEqual(['live-shots', 'live-new', 'live-old', 'no-live']);
  });

  it('projected dates: one per 7 days at the window start; after the window opens, from tomorrow', () => {
    const before = projectBacklogDates({ count: 3, nowMs: Date.parse('2026-12-06T08:00:00Z'), lastBacklogMs: null, window: WINDOW, timeZone: TZ });
    expect(before).toEqual(['2026-12-06T14:00:00.000Z', '2026-12-13T14:00:00.000Z', '2026-12-20T14:00:00.000Z']);
    const after = projectBacklogDates({ count: 1, nowMs: Date.parse('2026-12-06T15:00:00Z'), lastBacklogMs: null, window: WINDOW, timeZone: TZ });
    expect(after).toEqual(['2026-12-07T14:00:00.000Z']);
    const capped = projectBacklogDates({ count: 1, nowMs: Date.parse('2026-12-06T08:00:00Z'), lastBacklogMs: Date.parse('2026-12-04T15:00:00Z'), window: WINDOW, timeZone: TZ });
    expect(capped).toEqual(['2026-12-12T14:00:00.000Z']);
  });
});

describe('end to end: prepare -> approval -> queue (flag on) and nothing at all with the flag off', () => {
  async function setup() {
    const dir = await tmp();
    const statePath = path.join(dir, 'posted.json');
    const queuePath = path.join(dir, 'queue.json');
    const draftsPath = path.join(dir, 'drafts.json');
    const backlogFile = path.join(dir, 'backlog.json');
    await saveState(statePath, {
      '701': { name: 'wasooli', announcedAt: BASELINE, platforms: { linkedin: 'ok', facebook: 'ok', instagram: 'ok' } },
      '801': { name: 'old-app', announcedAt: BASELINE },
    });
    await saveQueue(queuePath, { version: 1, items: [] });
    await writeFile(backlogFile, JSON.stringify({ repos: ['old-app'] }));
    const env: NodeJS.ProcessEnv = { ENABLE_FACEBOOK: 'true', ENABLE_LINKEDIN: 'true', ENABLE_INSTAGRAM: 'true', BACKLOG_ENABLED: 'true' };
    const base = {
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
      nowIso: '2026-12-10T05:00:00.000Z', // 10:00 PKT
      env,
      fetchFn: githubFetch([repo('wasooli', 701), repo('old-app', 801)]),
      skipRepos: COMMITTED,
    };
    return { dir, statePath, queuePath, draftsPath, backlogFile, env, base };
  }

  it('flag off: Announce selects nothing (no draft)', async () => {
    const s = await setup();
    const logs: string[] = [];
    const prep = await runPrepare({ ...s.base, env: { ...s.env, BACKLOG_ENABLED: 'false' }, logger: (m) => logs.push(m) });
    expect(prep.hasDraft).toBe(false);
    expect(logs.join('\n')).not.toContain('[backlog]');
  });

  it('flag on: selects the allow-listed repo, approval queues both waves in the window, nothing posted at approval', async () => {
    const s = await setup();
    const logs: string[] = [];
    const prep = await runPrepare({ ...s.base, logger: (m) => logs.push(m) });
    expect(prep.hasDraft).toBe(true);
    const item = prep.drafts.items[0]!;
    expect(item.selectionReason).toBe('backlog');
    expect(item.repo.name).toBe('old-app');
    expect(logs.join('\n')).toContain('[backlog] Selected backlog repo "old-app"');
    expect(item.copy.facebook).toContain('A project I built earlier');

    const publish = vi.fn();
    const platforms: PlatformPublisher[] = (['facebook', 'linkedin', 'instagram'] as const).map((name) => ({
      name,
      envFlag: `ENABLE_${name.toUpperCase()}`,
      isEnabled: () => true,
      publish,
    }));
    const res = await runPublish({
      statePath: s.statePath,
      queuePath: s.queuePath,
      draftsPath: s.draftsPath,
      dryRun: false,
      mediaReady: false,
      nowIso: '2026-12-10T05:30:00.000Z',
      env: s.env,
      platforms,
      skipRepos: COMMITTED,
      logger: () => {},
    } as never);
    expect(publish).not.toHaveBeenCalled();
    expect(res.reports[0]!.results.every((r: { action: string }) => r.action === 'queued')).toBe(true);
    const q = await loadQueue(s.queuePath);
    expect(q.items.length).toBeGreaterThanOrEqual(3);
    expect(q.items.every((i) => i.source === 'backlog' && i.status === 'pending')).toBe(true);
    expect(q.items.filter((i) => i.wave === 1).map((i) => i.platform).sort()).toEqual(['facebook', 'instagram', 'linkedin']);
    for (const i of q.items) {
      const local = getLocalDateTimeParts(Date.parse(i.dueAt), TZ);
      const minutes = local.hour * 60 + local.minute;
      expect(minutes).toBeGreaterThanOrEqual(19 * 60);
      expect(minutes).toBeLessThan(21 * 60 + 30);
      expect(Date.parse(i.dueAt)).toBeGreaterThan(Date.parse('2026-12-10T05:30:00.000Z'));
    }
    expect(q.items.filter((i) => i.wave >= 2).length).toBeGreaterThan(0);
    const wave1 = q.items.filter((i) => i.wave === 1);
    for (const w2 of q.items.filter((i) => i.wave >= 2)) {
      const w1 = wave1.find((w) => w.platform === w2.platform)!;
      expect(Date.parse(w2.dueAt)).toBeGreaterThan(Date.parse(w1.dueAt));
    }
    const st = await loadState(s.statePath);
    expect(st['801']!.backlogQueuedAt).toBe('2026-12-10T05:30:00.000Z');
    expect(st['801']!.platforms ?? {}).toEqual({});
    expect(st['801']!.queue).toBeUndefined();

    // A week has not passed: the next Announce selects nothing more from the backlog.
    const again: string[] = [];
    await writeFile(s.backlogFile, JSON.stringify({ repos: ['old-app', 'other-app'] }));
    const prep2 = await runPrepare({ ...s.base, nowIso: '2026-12-12T05:00:00.000Z', logger: (m) => again.push(m) });
    expect(prep2.hasDraft).toBe(false);
    expect(again.join('\n')).toContain('weekly cap');
  });

  it('approval with the flag turned off in the meantime queues nothing', async () => {
    const s = await setup();
    await runPrepare({ ...s.base, logger: () => {} });
    const publish = vi.fn();
    const platforms: PlatformPublisher[] = [{ name: 'linkedin', envFlag: 'ENABLE_LINKEDIN', isEnabled: () => true, publish }];
    await runPublish({
      statePath: s.statePath,
      queuePath: s.queuePath,
      draftsPath: s.draftsPath,
      dryRun: false,
      mediaReady: false,
      env: { ...s.env, BACKLOG_ENABLED: 'false' },
      platforms,
      skipRepos: COMMITTED,
      logger: () => {},
    } as never);
    expect(publish).not.toHaveBeenCalled();
    expect((await loadQueue(s.queuePath)).items).toEqual([]);
    expect((await loadState(s.statePath))['801']!.backlogQueuedAt).toBeUndefined();
  });

  it('a skip-listed name in the allow-list makes Announce fail closed', async () => {
    const s = await setup();
    await writeFile(s.backlogFile, JSON.stringify({ repos: ['wasooli'] }));
    await expect(runPrepare({ ...s.base, logger: () => {} })).rejects.toThrow(/skip-listed/);
  });
});

describe('queue guards for backlog items', () => {
  const item = (over: Partial<QueueItem>): QueueItem =>
    ({
      id: 'old-app-linkedin-en-w1',
      repo: 'old-app',
      repoId: 801,
      fullName: 'WebDesigner786/old-app',
      platform: 'linkedin',
      language: 'en',
      format: 'image',
      dueAt: '2026-12-10T14:05:00.000Z',
      status: 'pending',
      attempts: 0,
      createdAt: '2026-12-10T05:30:00.000Z',
      wave: 1,
      source: 'backlog',
      caption: 'A project I built earlier: old-app. It helps people do a real thing; details and code on GitHub.',
      portraitImageUrl: 'https://media.example/cards/old-app/portrait.jpg',
      landscapeImageUrl: 'https://media.example/cards/old-app/landscape.jpg',
      ...over,
    }) as QueueItem;

  async function run(items: QueueItem[], state: PostedState, env: NodeJS.ProcessEnv) {
    const dir = await tmp();
    const queuePath = path.join(dir, 'queue.json');
    const statePath = path.join(dir, 'posted.json');
    await saveQueue(queuePath, { version: 1, items });
    await saveState(statePath, state);
    const publish = vi.fn(async () => ({ status: 'ok' as const, dryRun: false, detail: 'posted', postUrl: 'https://li/1', format: 'image' as const }));
    const res = await processQueue({
      queuePath,
      statePath,
      dryRun: false,
      nowIso: '2026-12-10T14:10:00.000Z',
      env: { ENABLE_LINKEDIN: 'true', LINKEDIN_ACCESS_TOKEN: 't', LINKEDIN_PERSON_URN: 'urn:li:person:x', ...env },
      platforms: [{ name: 'linkedin', envFlag: 'ENABLE_LINKEDIN', isEnabled: () => true, publish }],
      skipRepos: COMMITTED,
      fetchFn: (async () => new Response(null, { status: 200, headers: { 'content-type': 'image/jpeg' } })) as never,
      checkStateLock: async () => ({ locked: false, reason: 'none' }),
      rng: () => 0,
      logger: () => {},
    });
    return { res, publish, queue: await loadQueue(queuePath), state: await loadState(statePath) };
  }
  const baseState: PostedState = { '801': { name: 'old-app', announcedAt: BASELINE, backlogQueuedAt: '2026-12-10T05:30:00.000Z' } };

  it('flag off: left pending, nothing posted', async () => {
    const r = await run([item({})], baseState, { BACKLOG_ENABLED: 'false' });
    expect(r.publish).not.toHaveBeenCalled();
    expect(r.res.executions[0]).toMatchObject({ action: 'disabled' });
    expect(r.queue.items[0]!.status).toBe('pending');
  });

  it('a new repo announced today moves the backlog post to the next day', async () => {
    const state: PostedState = { ...baseState, '901': { name: 'brand-new', announcedAt: '2026-12-10T06:00:00.000Z', platforms: { linkedin: 'ok' } } };
    const r = await run([item({})], state, { BACKLOG_ENABLED: 'true' });
    expect(r.publish).not.toHaveBeenCalled();
    expect(r.res.executions[0]!.detail).toContain('a new repo was announced today');
    expect(r.queue.items[0]!.dueAt).toBe('2026-12-11T14:00:00.000Z');
  });

  it('flag on, normal day: published by the queue and recorded; the record keeps backlogQueuedAt', async () => {
    const r = await run([item({})], baseState, { BACKLOG_ENABLED: 'true' });
    expect(r.publish).toHaveBeenCalledTimes(1);
    expect(r.queue.items[0]!.status).toBe('done');
    expect(r.state['801']!.platforms).toEqual({ linkedin: 'ok' });
    expect(r.state['801']!.backlogQueuedAt).toBe('2026-12-10T05:30:00.000Z');
  });

  it('wave 2 waits while its wave 1 is still pending (never skipped as "wave 1 failed")', async () => {
    const w1 = item({ dueAt: '2026-12-11T14:05:00.000Z' });
    const w2 = item({ id: 'old-app-linkedin-ur-w2', language: 'ur', wave: 2, wave1Language: 'en', dueAt: '2026-12-10T14:00:00.000Z' });
    const r = await run([w1, w2], baseState, { BACKLOG_ENABLED: 'true' });
    expect(r.publish).not.toHaveBeenCalled();
    const after = r.queue.items.find((i) => i.id === w2.id)!;
    expect(after.status).toBe('pending');
    expect(after.dueAt).toBe('2026-12-11T14:00:00.000Z');
  });
});

describe('"a project I built earlier" framing (copy + narration)', () => {
  const state: PostedState = {
    '1': { name: 'old-app', announcedAt: BASELINE },
    '2': { name: 'signalmend', announcedAt: BASELINE, platforms: { linkedin: 'ok' } },
  };

  it('isBacklogFramed: listed + never announced only; skip-listed, announced, unlisted and broken lists are not framed', async () => {
    const d = await tmp();
    const f = path.join(d, 'b.json');
    await writeFile(f, JSON.stringify({ repos: ['old-app', 'signalmend'] }));
    expect(isBacklogFramed('old-app', state, COMMITTED, f)).toBe(true);
    expect(isBacklogFramed('WebDesigner786/Old-App', state, COMMITTED, f)).toBe(true);
    expect(isBacklogFramed('signalmend', state, COMMITTED, f)).toBe(false);
    expect(isBacklogFramed('other', state, COMMITTED, f)).toBe(false);
    expect(isBacklogFramed('wasooli', state, COMMITTED, f)).toBe(false);
    await writeFile(f, JSON.stringify({ repos: ['old-app', 'wasooli'] }));
    expect(isBacklogFramed('old-app', state, COMMITTED, f)).toBe(false);
  });

  it('the narration prompt carries the framing only for backlog repos', () => {
    const brief = {
      oneLiner: 'x', problem: 'p', solution: 's', features: ['f'], techStack: ['TypeScript'], targetAudience: 'a',
      buildStory: 'b', keyNumbers: [], confidenceNote: 'c',
    } as never;
    expect(buildScriptUserPrompt({ repoName: 'old-app', brief, isBacklog: true })).toContain('a project I built earlier');
    expect(buildScriptUserPrompt({ repoName: 'old-app', brief })).not.toContain('built earlier');
  });

  it('a forced preview of a backlog-listed, never-announced repo uses the framing even with the flag off', async () => {
    const dir = await tmp();
    const statePath = path.join(dir, 'posted.json');
    const backlogFile = path.join(dir, 'backlog.json');
    await saveState(statePath, { '801': { name: 'old-app', announcedAt: BASELINE } });
    await writeFile(backlogFile, JSON.stringify({ repos: ['old-app'] }));
    const logs: string[] = [];
    const prep = await runPrepare({
      username: 'WebDesigner786',
      statePath,
      queuePath: path.join(dir, 'queue.json'),
      draftsPath: path.join(dir, 'drafts.json'),
      backlogFile,
      cardsDir: path.join(dir, 'cards'),
      briefsDir: path.join(dir, 'briefs'),
      cardsRepo: 'WebDesigner786/social-autopilot',
      cardsBranch: 'main',
      dryRun: true,
      forcedRepo: 'old-app',
      nowIso: '2026-12-10T05:00:00.000Z',
      env: { ENABLE_FACEBOOK: 'true' },
      fetchFn: githubFetch([repo('old-app', 801)]),
      skipRepos: COMMITTED,
      logger: (m) => logs.push(m),
    });
    expect(prep.drafts.items[0]!.selectionReason).toBe('forced');
    expect(logs.join('\n')).toContain('"a project I built earlier" framing');
    expect(prep.drafts.items[0]!.copy.facebook).toContain('A project I built earlier');
  });
});
