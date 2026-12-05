import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { detectCandidates, type GitHubRepo } from '../src/github.js';
import type { PlatformPublisher } from '../src/platforms/types.js';
import { processQueue, saveQueue, type QueueItem } from '../src/queue.js';
import { runPrepare, runPublish } from '../src/run.js';
import { isRepoSkipped, loadSkipRepos, type SkipRepoList } from '../src/skip-repos.js';
import { saveState } from '../src/state.js';

const tempDirs: string[] = [];
async function tmp(): Promise<string> {
  const d = await mkdtemp(path.join(os.tmpdir(), 'sa-skip-'));
  tempDirs.push(d);
  return d;
}
afterEach(async () => {
  while (tempDirs.length) await rm(tempDirs.pop()!, { recursive: true, force: true });
});

/** The REAL committed config: these tests fail if wasooli is ever removed from it. */
const COMMITTED = loadSkipRepos({ env: {} });
const NONE: SkipRepoList = { names: new Set(), source: 'none' };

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
    created_at: '2026-11-28T00:00:00Z',
    pushed_at: '2026-11-28T00:00:00Z',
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

const fetchedUrls = (f: typeof fetch) =>
  (f as unknown as { mock: { calls: unknown[][] } }).mock.calls.map((c) => String(c[0]));

describe('permanent skip list (brand/skip-repos.json + SKIP_REPOS)', () => {
  it('committed config contains wasooli; matching is case- and owner-insensitive; SKIP_REPOS adds names', () => {
    expect(isRepoSkipped(COMMITTED, 'wasooli')).toBe(true);
    expect(isRepoSkipped(COMMITTED, 'WebDesigner786/Wasooli')).toBe(true);
    // The Gate 1 throwaway repo is retired (2026-12-06): never announced again.
    expect(isRepoSkipped(COMMITTED, 'autopilot-live-test')).toBe(true);
    expect(isRepoSkipped(COMMITTED, 'signalmend')).toBe(false);
    const extra = loadSkipRepos({ env: { SKIP_REPOS: 'old-demo, Other/Thing' } });
    expect(isRepoSkipped(extra, 'wasooli')).toBe(true);
    expect(isRepoSkipped(extra, 'old-demo')).toBe(true);
    expect(isRepoSkipped(extra, 'thing')).toBe(true);
  });

  it('fails closed on a malformed config file', async () => {
    const dir = await tmp();
    const bad = path.join(dir, 'skip.json');
    await writeFile(bad, '{"repos": "wasooli"}');
    expect(() => loadSkipRepos({ file: bad, env: {} })).toThrow(/must look like/);
    await writeFile(bad, '{not json');
    expect(() => loadSkipRepos({ file: bad, env: {} })).toThrow(/not valid JSON/);
  });

  it('detect: a skipped repo is never a candidate (its README is not even fetched) and is logged', async () => {
    const fetchFn = githubFetch([repo('wasooli', 701), repo('fresh-app', 702)]);
    const logs: string[] = [];
    const candidates = await detectCandidates({
      username: 'WebDesigner786',
      postedState: {},
      fetchFn,
      skipRepos: COMMITTED,
      logger: (m) => logs.push(m),
    });
    expect(candidates.map((c) => c.name)).toEqual(['fresh-app']);
    expect(fetchedUrls(fetchFn).some((u) => u.includes('/wasooli/readme'))).toBe(false);
    expect(logs.join('\n')).toContain('[skip-repos] detect: "WebDesigner786/wasooli" is on the permanent skip list');
  });

  it('announce: forced repo, retry and second-wave paths never plan a skipped repo, in any language', async () => {
    const dir = await tmp();
    const statePath = path.join(dir, 'posted.json');
    const draftsPath = path.join(dir, 'drafts.json');
    // State that would otherwise make wasooli due for a retry (failed facebook) and a second wave (ur variants)
    await saveState(statePath, {
      '701': {
        name: 'wasooli',
        announcedAt: '2026-11-29T14:00:00.000Z',
        platforms: { linkedin: 'ok', facebook: 'failed', instagram: 'ok' },
        formats: { facebook: { 'video:ur': 'failed' }, linkedin: { 'video:en': 'ok' } },
      },
    });
    const fetchFn = githubFetch([repo('wasooli', 701)]);
    const env: NodeJS.ProcessEnv = {
      ENABLE_FACEBOOK: 'true',
      ENABLE_LINKEDIN: 'true',
      ENABLE_INSTAGRAM: 'true',
      SECOND_WAVE_DELAY_HOURS: '1',
    };
    const base = {
      username: 'WebDesigner786',
      statePath,
      queuePath: path.join(dir, 'queue.json'),
      draftsPath,
      cardsDir: path.join(dir, 'cards'),
      briefsDir: path.join(dir, 'briefs'),
      cardsRepo: 'WebDesigner786/social-autopilot',
      cardsBranch: 'main',
      dryRun: true,
      nowIso: '2026-12-05T15:00:00.000Z',
      env,
      fetchFn,
      skipRepos: COMMITTED,
    };

    for (const forcedRepo of ['wasooli', 'WebDesigner786/wasooli', undefined]) {
      const logs: string[] = [];
      const prep = await runPrepare({ ...base, forcedRepo, logger: (m) => logs.push(m) });
      expect(prep.hasDraft).toBe(false);
      expect(prep.drafts.items).toHaveLength(0);
      expect(logs.join('\n')).toMatch(/\[skip-repos\] announce \((forced repo|retry)\): ".*wasooli"/);
      const written = JSON.parse(await readFile(draftsPath, 'utf8')) as { items: unknown[] };
      expect(written.items).toHaveLength(0);
    }
    // Nothing for wasooli was fetched beyond the repo listing used by detect
    expect(fetchedUrls(fetchFn).some((u) => u.endsWith('/repos/WebDesigner786/wasooli'))).toBe(false);

    // Control: with an empty skip list the same state DOES plan wasooli (proves the skip list is what blocks it)
    const control = await runPrepare({ ...base, skipRepos: NONE, forcedRepo: 'wasooli', logger: () => {} });
    expect(control.drafts.items[0]?.repo.name).toBe('wasooli');

    // publish: even a drafts artifact that contains wasooli is refused
    const publishLogs: string[] = [];
    const publish = vi.fn();
    const platforms: PlatformPublisher[] = (['facebook', 'linkedin', 'instagram'] as const).map((name) => ({
      name,
      envFlag: `ENABLE_${name.toUpperCase()}`,
      isEnabled: () => true,
      publish,
    }));
    const result = await runPublish({
      statePath,
      queuePath: path.join(dir, 'queue.json'),
      draftsPath,
      dryRun: false,
      mediaReady: false,
      env,
      platforms,
      skipRepos: COMMITTED,
      logger: (m) => publishLogs.push(m),
    });
    expect(publish).not.toHaveBeenCalled();
    expect(result.hasFailures).toBe(false);
    expect(publishLogs.join('\n')).toContain('[skip-repos] publish: "WebDesigner786/wasooli"');
  });

  it('queue: due Wave-2 items of a skipped repo are never pre-alerted or published', async () => {
    const dir = await tmp();
    const statePath = path.join(dir, 'posted.json');
    const queuePath = path.join(dir, 'queue.json');
    await saveState(statePath, {
      '701': { name: 'wasooli', announcedAt: '2026-11-29T14:00:00.000Z', platforms: { facebook: 'ok' } },
    });
    const item = {
      id: 'wasooli-facebook-en-w2-abc123',
      repo: 'wasooli',
      repoId: 701,
      fullName: 'WebDesigner786/wasooli',
      platform: 'facebook',
      language: 'en',
      format: 'image',
      dueAt: '2026-12-02T14:05:00.000Z',
      status: 'pending',
      attempts: 0,
      createdAt: '2026-11-29T14:00:00.000Z',
      wave: 2,
      caption: 'Wasooli again',
      primaryLink: 'https://wasooli-gold.vercel.app',
      repoUrl: 'https://github.com/WebDesigner786/wasooli',
      cardTitle: 'Wasooli',
      cardTagline: 'PKR invoicing',
      hashtags: [],
      portraitImageUrl: 'https://media.m-abdullah.me/cards/wasooli/portrait.jpg',
      landscapeImageUrl: 'https://media.m-abdullah.me/cards/wasooli/landscape.jpg',
    } as unknown as QueueItem;
    await saveQueue(queuePath, { version: 1, items: [item] });
    const publish = vi.fn();
    const logs: string[] = [];

    for (const nowIso of ['2026-12-02T13:30:00.000Z', '2026-12-02T15:00:00.000Z']) {
      const res = await processQueue({
        queuePath,
        statePath,
        dryRun: false,
        nowIso,
        env: { ENABLE_FACEBOOK: 'true', POSTING_WINDOW_LOCAL: '00:00-23:59' },
        platforms: [{ name: 'facebook', envFlag: 'ENABLE_FACEBOOK', isEnabled: () => true, publish }],
        skipRepos: COMMITTED,
        logger: (m) => logs.push(m),
      });
      expect(res.preAlertsSent).toEqual([]);
      expect(res.executions).toEqual([expect.objectContaining({ id: item.id, action: 'skipped' })]);
    }
    expect(publish).not.toHaveBeenCalled();
    expect(logs.join('\n')).toContain('[skip-repos] queue item wasooli-facebook-en-w2-abc123 (facebook:en): "wasooli"');
  });
});
