import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GitHubRepo } from '../src/github.js';
import { checkLiveUrl, claimDailyAlert, loadAlerts, type LiveUrlChecker } from '../src/live-url.js';
import { runPrepare } from '../src/run.js';
import { loadSkipRepos } from '../src/skip-repos.js';
import { mergeStateFile } from '../src/state-commit.js';
import { loadState, saveState } from '../src/state.js';

const tempDirs: string[] = [];
async function tmp(): Promise<string> {
  const d = await mkdtemp(path.join(os.tmpdir(), 'sa-live-'));
  tempDirs.push(d);
  return d;
}
afterEach(async () => {
  while (tempDirs.length) await rm(tempDirs.pop()!, { recursive: true, force: true });
});

const COMMITTED = loadSkipRepos({ env: {} });
const noSleep = async () => {};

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
    created_at: '2026-12-01T00:00:00Z',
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

describe('checkLiveUrl (HTTP 2xx, timeout, retries)', () => {
  it('2xx on the first try is OK', async () => {
    const f = vi.fn<typeof fetch>(async () => new Response('<html>', { status: 200 }));
    expect(await checkLiveUrl('https://a.app', { fetchFn: f, sleep: noSleep })).toMatchObject({ ok: true, attempts: 1, status: 200 });
    expect(f.mock.calls[0]![1]).toMatchObject({ method: 'GET', redirect: 'follow' });
  });

  it('retries: a transient failure followed by 200 is OK', async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(new Response('', { status: 503 }))
      .mockResolvedValueOnce(new Response('', { status: 200 }));
    expect(await checkLiveUrl('https://a.app', { fetchFn: f, sleep: noSleep })).toMatchObject({ ok: true, attempts: 3 });
  });

  it('a dead Vercel deployment fails after 3 attempts with the reason', async () => {
    const f = vi.fn<typeof fetch>(async () => new Response('gone', { status: 404, headers: { 'x-vercel-error': 'DEPLOYMENT_NOT_FOUND' } }));
    const r = await checkLiveUrl('https://dead.vercel.app', { fetchFn: f, sleep: noSleep });
    expect(r).toMatchObject({ ok: false, attempts: 3, status: 404, detail: 'HTTP 404 (DEPLOYMENT_NOT_FOUND)' });
    expect(f).toHaveBeenCalledTimes(3);
  });

  it('timeouts count as failures', async () => {
    const f = vi.fn<typeof fetch>(async () => {
      throw Object.assign(new Error('timed out'), { name: 'TimeoutError' });
    });
    const r = await checkLiveUrl('https://slow.app', { fetchFn: f, sleep: noSleep, timeoutMs: 15_000, attempts: 2 });
    expect(r).toMatchObject({ ok: false, attempts: 2, detail: 'timeout after 15 s' });
  });
});

describe('daily alert ledger', () => {
  it('claims once per repo per local day', () => {
    const ledger = { liveUrlNotLoading: {} as Record<string, string> };
    expect(claimDailyAlert(ledger, 'Old-App', '2026-12-06')).toBe(true);
    expect(claimDailyAlert(ledger, 'old-app', '2026-12-06')).toBe(false);
    expect(claimDailyAlert(ledger, 'old-app', '2026-12-07')).toBe(true);
  });

  it('state:commit merges the ledger per repo', () => {
    const base = { liveUrlNotLoading: { a: '2026-12-05' } };
    const ours = { liveUrlNotLoading: { a: '2026-12-05', b: '2026-12-06' } };
    const theirs = { liveUrlNotLoading: { a: '2026-12-06' } };
    expect(mergeStateFile('alerts', base, ours, theirs)).toEqual({ liveUrlNotLoading: { a: '2026-12-06', b: '2026-12-06' } });
    expect(mergeStateFile('alerts', null, ours, null)).toEqual(ours);
  });
});

describe('Announce: a repo whose live URL does not load is not announced', () => {
  async function setup(repos: GitHubRepo[]) {
    const dir = await tmp();
    const statePath = path.join(dir, 'posted.json');
    await saveState(statePath, { '701': { name: 'wasooli', announcedAt: '2026-11-28T00:00:00.000Z', platforms: { linkedin: 'ok' } } });
    const telegram: string[] = [];
    const notifyFetchFn = vi.fn<typeof fetch>(async (_u, init) => {
      telegram.push(String(JSON.parse(String(init?.body ?? '{}')).text ?? ''));
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    const base = {
      username: 'WebDesigner786',
      statePath,
      queuePath: path.join(dir, 'queue.json'),
      draftsPath: path.join(dir, 'drafts.json'),
      cardsDir: path.join(dir, 'cards'),
      briefsDir: path.join(dir, 'briefs'),
      cardsRepo: 'WebDesigner786/social-autopilot',
      cardsBranch: 'main',
      env: { ENABLE_LINKEDIN: 'true', TELEGRAM_BOT_TOKEN: 'x', TELEGRAM_CHAT_ID: '1' } as NodeJS.ProcessEnv,
      fetchFn: githubFetch(repos),
      notifyFetchFn,
      skipRepos: COMMITTED,
      logger: () => {},
    };
    return { dir, statePath, telegram, base, alertsPath: path.join(dir, 'alerts.json') };
  }
  const down = (host: string): LiveUrlChecker => async (url) =>
    url.includes(host) ? { ok: false, url, attempts: 3, status: 404, detail: 'HTTP 404 (DEPLOYMENT_NOT_FOUND)' } : { ok: true, url, attempts: 1, status: 200 };

  it('skips it, sends one Telegram note per day, never records it, and re-checks next run', async () => {
    const s = await setup([repo('new-app', 901)]);
    const run = (nowIso: string, logs: string[] = []) =>
      runPrepare({ ...s.base, dryRun: false, nowIso, liveUrlCheck: down('new-app'), logger: (m) => logs.push(m) });

    const logs: string[] = [];
    const first = await run('2026-12-06T05:00:00.000Z', logs);
    expect(first.hasDraft).toBe(false);
    expect(logs.join('\n')).toContain('[live-url] Not announcing "WebDesigner786/new-app"');
    const notes = s.telegram.filter((t) => t.includes('not announced: live URL not loading'));
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain('https://new-app.vercel.app');
    expect(notes[0]).toContain('DEPLOYMENT_NOT_FOUND');
    expect((await loadState(s.statePath))['901']).toBeUndefined();
    expect((await loadAlerts(s.alertsPath)).liveUrlNotLoading).toEqual({ 'new-app': '2026-12-06' });

    await run('2026-12-06T11:00:00.000Z'); // same PKT day
    expect(s.telegram.filter((t) => t.includes('live URL not loading'))).toHaveLength(1);
    await run('2026-12-06T20:00:00.000Z'); // 01:00 PKT next day
    expect(s.telegram.filter((t) => t.includes('live URL not loading'))).toHaveLength(2);
    expect((await loadState(s.statePath))['901']).toBeUndefined();
  });

  it('the next candidate whose URL loads is announced instead', async () => {
    const s = await setup([repo('dead-app', 901), repo('good-app', 902)]);
    const prep = await runPrepare({ ...s.base, dryRun: true, nowIso: '2026-12-06T05:00:00.000Z', liveUrlCheck: down('dead-app') });
    expect(prep.drafts.items.map((i) => i.repo.name)).toEqual(['good-app']);
  });

  it('dry run: skipped and logged, but no Telegram note and no ledger write', async () => {
    const s = await setup([repo('new-app', 901)]);
    const prep = await runPrepare({ ...s.base, dryRun: true, nowIso: '2026-12-06T05:00:00.000Z', liveUrlCheck: down('new-app') });
    expect(prep.hasDraft).toBe(false);
    expect(s.telegram.filter((t) => t.includes('live URL not loading'))).toHaveLength(0);
    await expect(readFile(s.alertsPath, 'utf8')).rejects.toThrow();
  });

  it('a forced repo with a dead URL is not prepared either', async () => {
    const s = await setup([repo('new-app', 901)]);
    const prep = await runPrepare({ ...s.base, dryRun: true, forcedRepo: 'new-app', nowIso: '2026-12-06T05:00:00.000Z', liveUrlCheck: down('new-app') });
    expect(prep.hasDraft).toBe(false);
  });

  it('a backlog repo with a dead URL is skipped and the next backlog repo is chosen', async () => {
    const s = await setup([repo('old-dead', 801), repo('old-good', 802)]);
    await saveState(s.statePath, {
      '801': { name: 'old-dead', announcedAt: '2026-11-28T00:00:00.000Z' },
      '802': { name: 'old-good', announcedAt: '2026-11-28T00:00:00.000Z' },
    });
    const backlogFile = path.join(s.dir, 'backlog.json');
    await writeFile(backlogFile, JSON.stringify({ repos: ['old-dead', 'old-good'] }));
    const prep = await runPrepare({
      ...s.base,
      env: { ...s.base.env, BACKLOG_ENABLED: 'true' },
      backlogFile,
      dryRun: true,
      nowIso: '2026-12-06T05:00:00.000Z',
      liveUrlCheck: down('old-dead'),
    });
    expect(prep.drafts.items.map((i) => [i.repo.name, i.selectionReason])).toEqual([['old-good', 'backlog']]);
  });

  it('workflow saves the ledger without the state-push lock, only on live runs', async () => {
    const yml = await readFile(path.resolve('.github/workflows/announce.yml'), 'utf8');
    expect(yml).toContain('npm run -s state:commit -- --alerts-only --message "chore: update alerts [skip ci]"');
    expect(yml).toMatch(/Save the live-URL alert ledger[\s\S]*?dry_run != 'true'[\s\S]*?continue-on-error: true/);
  });
});
