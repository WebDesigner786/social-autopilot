import { execFile } from 'node:child_process';
import { mkdtemp, readFile, writeFile, mkdir } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import { loadQueue, processQueue, saveQueue, type QueueFile, type QueueItem } from '../src/queue.js';
import { loadState, saveState, type PostedState } from '../src/state.js';
import {
  checkStatePushLock,
  commitStateWithRetry,
  mergePostedState3,
  mergeQueue3,
  STATE_PUSH_FAILED_LABEL,
  type GitRunner,
} from '../src/state-commit.js';
import { findRecentPlatformDuplicate, normalizeCaptionForMatch } from '../src/platform-duplicate.js';
import { runPublish } from '../src/run.js';
import type { PlatformPublisher } from '../src/platforms/types.js';

const exec = promisify(execFile);
const NO_SKIP = { names: new Set<string>(), source: 'test' };

const q = (id: string, status: string, extra: Record<string, unknown> = {}) =>
  ({
    id,
    repo: 'r',
    repoId: 1,
    fullName: 'o/r',
    platform: 'instagram',
    language: 'en',
    format: 'image',
    dueAt: '2026-12-06T14:00:00.000Z',
    status,
    attempts: 0,
    createdAt: '2026-12-06T10:00:00.000Z',
    wave: 2,
    ...extra,
  }) as unknown as QueueItem;

describe('3-way state merge (Announce and the queue write state concurrently)', () => {
  it('keeps both jobs\' records and never loses a recorded success', () => {
    const base: PostedState = { '1': { name: 'a', announcedAt: 't0', platforms: { linkedin: 'ok' } } };
    const ours: PostedState = { '1': { name: 'a', announcedAt: 't0', platforms: { linkedin: 'ok', instagram: 'ok' } } };
    const theirs: PostedState = {
      '1': { name: 'a', announcedAt: 't0', platforms: { linkedin: 'ok', facebook: 'ok' } },
      '2': { name: 'b', announcedAt: 't1', platforms: { linkedin: 'ok' } },
    };
    expect(mergePostedState3(base, ours, theirs)).toEqual({
      '1': { name: 'a', announcedAt: 't0', platforms: { linkedin: 'ok', facebook: 'ok', instagram: 'ok' } },
      '2': { name: 'b', announcedAt: 't1', platforms: { linkedin: 'ok' } },
    });
    // Same leaf changed on both sides: a success wins over a failure, whichever side has it.
    const b2: PostedState = { '1': { name: 'a', announcedAt: 't0', platforms: {} } };
    const o2: PostedState = { '1': { name: 'a', announcedAt: 't0', platforms: { instagram: 'failed: x' } } };
    const t2: PostedState = { '1': { name: 'a', announcedAt: 't0', platforms: { instagram: 'ok' } } };
    expect(mergePostedState3(b2, o2, t2)['1']!.platforms!.instagram).toBe('ok');
  });

  it('queue: items from both sides are kept, a "done" item stays done', () => {
    const base: QueueFile = { version: 1, items: [q('q1', 'pending')] };
    const ours: QueueFile = { version: 1, items: [q('q1', 'done', { postUrl: 'https://p/1', completedAt: 't' })] };
    const theirs: QueueFile = { version: 1, items: [q('q1', 'pending', { preAlertSentAt: 't' }), q('q2', 'pending')] };
    const m = mergeQueue3(base, ours, theirs);
    expect(m.items.map((i) => `${i.id}:${i.status}`)).toEqual(['q1:done', 'q2:pending']);
    expect(m.items[0]!.postUrl).toBe('https://p/1');
    const t2: QueueFile = { version: 1, items: [q('q1', 'cancelled')] };
    expect(mergeQueue3(base, ours, t2).items[0]!.status).toBe('done');
  });
});

async function gitIn(dir: string, ...args: string[]): Promise<string> {
  const { stdout } = await exec('git', args, { cwd: dir });
  return stdout;
}

async function setupRepos() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sa-state-push-'));
  const remote = path.join(root, 'remote.git');
  await exec('git', ['init', '--quiet', '--bare', '--initial-branch=main', remote]);
  const seed = path.join(root, 'seed');
  await exec('git', ['clone', '--quiet', remote, seed]);
  for (const d of [seed]) {
    await gitIn(d, 'config', 'user.email', 't@t');
    await gitIn(d, 'config', 'user.name', 't');
  }
  await mkdir(path.join(seed, 'state'));
  await saveState(path.join(seed, 'state/posted.json'), { '1': { name: 'a', announcedAt: '2026-12-01T00:00:00.000Z', platforms: { linkedin: 'ok' } } });
  await saveQueue(path.join(seed, 'state/queue.json'), { version: 1, items: [q('q1', 'pending')] });
  await gitIn(seed, 'add', '.');
  await gitIn(seed, 'commit', '--quiet', '-m', 'seed');
  await gitIn(seed, 'push', '--quiet', 'origin', 'HEAD:main');
  const clone = async (name: string) => {
    const d = path.join(root, name);
    await exec('git', ['clone', '--quiet', remote, d]);
    await gitIn(d, 'config', 'user.email', 't@t');
    await gitIn(d, 'config', 'user.name', 't');
    return d;
  };
  return { remote, job: await clone('job'), other: await clone('other'), root };
}

function deps(dir: string, git: GitRunner, sleeps: number[] = []) {
  return {
    git,
    readFile: (p: string) => readFile(path.join(dir, p), 'utf8'),
    writeFile: (p: string, json: unknown) => writeFile(path.join(dir, p), `${JSON.stringify(json, null, 2)}\n`),
    sleep: async (ms: number) => {
      sleeps.push(ms);
    },
    log: () => {},
    ref: 'main',
    message: 'chore: update state [skip ci]',
  };
}

describe('state:commit against a real git remote', () => {
  it('remote moved (Announce pushed meanwhile): merges by record and pushes both changes', async () => {
    const { job, other, remote, root } = await setupRepos();
    // Announce (other) records a new repo and queues its wave 2, and pushes first.
    const st = await loadState(path.join(other, 'state/posted.json'));
    st['2'] = { name: 'b', announcedAt: '2026-12-06T10:00:00.000Z', platforms: { linkedin: 'ok' } };
    await saveState(path.join(other, 'state/posted.json'), st);
    const oq = await loadQueue(path.join(other, 'state/queue.json'));
    oq.items.push(q('q2', 'pending'));
    await saveQueue(path.join(other, 'state/queue.json'), oq);
    await gitIn(other, 'commit', '--quiet', '-am', 'announce state');
    await gitIn(other, 'push', '--quiet', 'origin', 'HEAD:main');

    // The queue job (started earlier) posted q1 and records it.
    const js = await loadState(path.join(job, 'state/posted.json'));
    js['1']!.platforms = { linkedin: 'ok', instagram: 'ok' };
    await saveState(path.join(job, 'state/posted.json'), js);
    const jq = await loadQueue(path.join(job, 'state/queue.json'));
    jq.items[0]!.status = 'done';
    jq.items[0]!.postUrl = 'https://instagram.com/p/1';
    await saveQueue(path.join(job, 'state/queue.json'), jq);

    const out = await commitStateWithRetry(deps(job, (args) => gitIn(job, ...args)));
    expect(out.status).toBe('pushed');

    const check = path.join(root, 'check');
    await exec('git', ['clone', '--quiet', remote, check]);
    const finalState = await loadState(path.join(check, 'state/posted.json'));
    const finalQueue = await loadQueue(path.join(check, 'state/queue.json'));
    expect(finalState['1']!.platforms).toEqual({ linkedin: 'ok', instagram: 'ok' });
    expect(finalState['2']!.platforms).toEqual({ linkedin: 'ok' });
    expect(finalQueue.items.map((i) => `${i.id}:${i.status}`)).toEqual(['q1:done', 'q2:pending']);
    expect(await gitIn(check, 'log', '--format=%s', '-1')).toContain('chore: update state [skip ci]');
  }, 60_000);

  it('retries a rejected push with backoff, then succeeds', async () => {
    const { job } = await setupRepos();
    const js = await loadState(path.join(job, 'state/posted.json'));
    js['1']!.platforms = { linkedin: 'ok', facebook: 'ok' };
    await saveState(path.join(job, 'state/posted.json'), js);
    let pushes = 0;
    const sleeps: number[] = [];
    const flaky: GitRunner = async (args) => {
      if (args[0] === 'push' && ++pushes === 1) throw new Error('! [rejected] main -> main (fetch first)');
      return gitIn(job, ...args);
    };
    const out = await commitStateWithRetry(deps(job, flaky, sleeps));
    expect(out).toMatchObject({ status: 'pushed', attempts: 2 });
    expect(sleeps).toEqual([2_000]);
  }, 60_000);

  it('after 5 failed attempts reports failed with what was not recorded', async () => {
    const { job } = await setupRepos();
    const jq = await loadQueue(path.join(job, 'state/queue.json'));
    jq.items[0]!.status = 'done';
    await saveQueue(path.join(job, 'state/queue.json'), jq);
    const broken: GitRunner = async (args) => {
      if (args[0] === 'push') throw new Error('unable to access: Could not resolve host: github.com');
      return gitIn(job, ...args);
    };
    const out = await commitStateWithRetry(deps(job, broken));
    expect(out.status).toBe('failed');
    if (out.status === 'failed') {
      expect(out.attempts).toBe(5);
      expect(out.changes.join('\n')).toContain('queue.json: q1 status=done');
    }
  }, 60_000);
});

describe('state-push-failed lock', () => {
  const env = { GITHUB_REPOSITORY: 'o/r', GITHUB_TOKEN: 't' };
  it('locks while a state-push-failed Issue is open, fails closed on API errors, skips locally', async () => {
    const urls: string[] = [];
    const open = await checkStatePushLock({
      env,
      fetchFn: async (u) => {
        urls.push(u);
        return new Response(JSON.stringify([{ number: 7, html_url: 'https://github.com/o/r/issues/7' }]), { status: 200 });
      },
    });
    expect(open).toMatchObject({ locked: true, issueUrl: 'https://github.com/o/r/issues/7' });
    expect(urls[0]).toContain(`labels=${STATE_PUSH_FAILED_LABEL}`);
    expect((await checkStatePushLock({ env, fetchFn: async () => new Response('[]', { status: 200 }) })).locked).toBe(false);
    expect((await checkStatePushLock({ env, fetchFn: async () => new Response('', { status: 502 }) })).locked).toBe(true);
    expect((await checkStatePushLock({ env: {} })).locked).toBe(false);
  });

  it('Announce publish stops before reading drafts when locked', async () => {
    const sent: string[] = [];
    const res = await runPublish({
      statePath: 'does-not-matter.json',
      draftsPath: 'does-not-exist.json',
      dryRun: false,
      env: { TELEGRAM_BOT_TOKEN: 'b', TELEGRAM_CHAT_ID: '1' },
      checkStateLock: async () => ({ locked: true, reason: 'Issue #7 open', issueUrl: 'https://github.com/o/r/issues/7' }),
      notifyFetchFn: (async (_u: string, init?: RequestInit) => {
        sent.push(String(JSON.parse(String(init?.body)).text));
        return new Response('{"ok":true}');
      }) as never,
      logger: () => {},
    } as never);
    expect(res.statePushLocked).toBe(true);
    expect(sent[0]).toContain('Publish stopped: state push lock');
  });
});

describe('a post whose state push failed is never published twice (queue retry)', () => {
  async function scenario() {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'sa-dup-'));
    const statePath = path.join(dir, 'posted.json');
    const queuePath = path.join(dir, 'queue.json');
    await saveState(statePath, { '1': { name: 'r', announcedAt: '2026-12-04T10:00:00.000Z', platforms: { instagram: 'ok' }, formats: { instagram: { 'video:ur': 'ok' } } } });
    const caption = 'How I built the retry-safe state store for my social autopilot, with per-record merges and a publishing lock.';
    await saveQueue(queuePath, { version: 1, items: [q('ig-en', 'pending', { wave1Language: 'ur', caption })] });
    const before = { state: await readFile(statePath, 'utf8'), queue: await readFile(queuePath, 'utf8') };
    const publish = vi.fn(async () => ({ status: 'ok' as const, dryRun: false, detail: 'published', postUrl: 'https://www.instagram.com/reel/NEW/', format: 'image' as const }));
    const ig: PlatformPublisher = { name: 'instagram', envFlag: 'ENABLE_INSTAGRAM', isEnabled: () => true, publish };
    const env = { ENABLE_INSTAGRAM: 'true', POSTING_WINDOW_LOCAL: '00:00-23:59', META_PAGE_TOKEN: 'tok', META_IG_USER_ID: '178', META_PAGE_ID: '99' };
    const common = {
      queuePath,
      statePath,
      dryRun: false,
      nowIso: '2026-12-06T14:30:00.000Z',
      env,
      platforms: [ig],
      skipRepos: NO_SKIP,
      fetchFn: (async () => new Response(null, { status: 200, headers: { 'content-type': 'image/jpeg' } })) as never,
      checkWave1Exists: async () => ({ exists: true }),
      logger: () => {},
    };
    return { statePath, queuePath, before, caption, publish, common };
  }

  it('run 1 posts; the push fails; the retry is blocked by the lock (all platforms)', async () => {
    const s = await scenario();
    await processQueue({ ...s.common, checkStateLock: async () => ({ locked: false, reason: 'none' }) });
    expect(s.publish).toHaveBeenCalledTimes(1);
    // Push failed: the branch still has the old files (simulate by restoring them).
    await writeFile(s.statePath, s.before.state);
    await writeFile(s.queuePath, s.before.queue);
    const res = await processQueue({ ...s.common, checkStateLock: async () => ({ locked: true, reason: 'Issue #7 open' }) });
    expect(res.statePushLocked).toBe(true);
    expect(s.publish).toHaveBeenCalledTimes(1);
    expect((await loadQueue(s.queuePath)).items[0]!.status).toBe('pending');
  });

  it('even without the lock, Instagram/Facebook see the existing post and record it instead of re-posting', async () => {
    // The duplicate guard reads the wall clock; pin it to the scenario's own date so this test never rots.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-06T14:31:00.000Z'));
    try {
    const s = await scenario();
    await processQueue({ ...s.common, checkStateLock: async () => ({ locked: false, reason: 'none' }) });
    await writeFile(s.statePath, s.before.state);
    await writeFile(s.queuePath, s.before.queue);
    const graph = vi.fn(async (url: string) => {
      expect(url).toContain('/178/media?fields=caption,timestamp,permalink');
      return new Response(
        JSON.stringify({
          data: [{ caption: `${s.caption}\n\n#TypeScript #WebDev\n\nVoiceover: AI-generated (text-to-speech).`, timestamp: '2026-12-06T14:30:05+0000', permalink: 'https://www.instagram.com/reel/NEW/' }],
        }),
        { status: 200 },
      );
    });
    const res = await processQueue({
      ...s.common,
      checkStateLock: async () => ({ locked: false, reason: 'none' }),
      platformDuplicateGuard: true,
      platformDuplicateFetchFn: graph as never,
    });
    expect(s.publish).toHaveBeenCalledTimes(1); // not called again
    expect(res.executions[0]).toMatchObject({ action: 'posted', postUrl: 'https://www.instagram.com/reel/NEW/' });
    expect(res.executions[0]!.detail).toContain('duplicate prevented');
    const item = (await loadQueue(s.queuePath)).items[0]!;
    expect(item.status).toBe('done');
    expect((await loadState(s.statePath))['1']!.formats?.instagram).toMatchObject({ 'image:en': 'ok' });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('platform duplicate check', () => {
  const env = { META_PAGE_TOKEN: 't', META_PAGE_ID: '99', META_IG_USER_ID: '178' };
  const caption = 'A long enough caption about my project that is clearly unique for matching purposes here.';
  it('facebook: matches posts and videos within 14 days; ignores older ones; fails open', async () => {
    const fb = (created: string) =>
      (async (u: string) =>
        new Response(
          JSON.stringify({ data: u.includes('/videos?') ? [{ description: caption, created_time: created, permalink_url: 'https://fb/v/1' }] : [] }),
          { status: 200 },
        )) as never;
    expect(
      await findRecentPlatformDuplicate({ platform: 'facebook', caption, env, fetchFn: fb('2026-12-05T10:00:00+0000'), nowMs: Date.parse('2026-12-06T10:00:00Z') }),
    ).toMatchObject({ duplicate: true, postUrl: 'https://fb/v/1' });
    expect(
      (await findRecentPlatformDuplicate({ platform: 'facebook', caption, env, fetchFn: fb('2026-11-01T10:00:00+0000'), nowMs: Date.parse('2026-12-06T10:00:00Z') })).duplicate,
    ).toBe(false);
    const down = (async () => new Response('', { status: 500 })) as never;
    expect((await findRecentPlatformDuplicate({ platform: 'instagram', caption, env, fetchFn: down })).duplicate).toBe(false);
  });
  it('linkedin has no read access: reported, never blocks', async () => {
    const r = await findRecentPlatformDuplicate({ platform: 'linkedin', caption, env });
    expect(r).toMatchObject({ duplicate: false });
    expect(r.reason).toContain('state-push lock');
  });
  it('normalizes hashtags, links and punctuation away', () => {
    expect(normalizeCaptionForMatch('Hello, World! #Tag https://x.y/z  ok')).toBe('hello world ok');
  });
});

describe('workflow wiring: every state writer uses the safe commit', () => {
  for (const f of ['announce.yml', 'queue.yml', 'cancel-queue-item.yml', 'reset-test-repo-state.yml']) {
    it(f, () => {
      const y = readFileSync(`.github/workflows/${f}`, 'utf8');
      expect(y).toContain('npm run -s state:commit');
      expect(y).not.toContain('git add state/'); // no inline state commits left
      expect(y).toContain('issues: write');
      expect(y).toContain('name: state-rescue');
    });
  }
  it('publish and queue steps can read the lock', () => {
    for (const f of ['announce.yml', 'queue.yml']) {
      expect(readFileSync(`.github/workflows/${f}`, 'utf8')).toContain('GITHUB_TOKEN: ${{ github.token }} # state-push-failed lock check only');
    }
  });
});
