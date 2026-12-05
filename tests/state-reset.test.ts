import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { PlatformName } from '../src/platforms/types.js';
import type { QueueFile } from '../src/queue.js';
import { loadSkipRepos } from '../src/skip-repos.js';
import {
  loadTestRepos,
  parseResetPlatforms,
  resetTestRepoState,
} from '../src/state-reset.js';
import { isPlatformVariantSucceeded, type PostedState } from '../src/state.js';

// Mirrors state/posted.json after live run 47428625837 (FB UR posted, then deleted by the user).
const STATE: PostedState = {
  '517563608': { name: 'WebDesigner786', announcedAt: '2026-11-28T16:34:37.428Z' },
  '999': { name: 'wasooli', announcedAt: '2026-11-29T00:00:00.000Z', platforms: { facebook: 'ok' } },
  '1483990471': {
    name: 'autopilot-live-test',
    announcedAt: '2026-12-04T21:33:44.901Z',
    platforms: { facebook: 'ok' },
    formats: { facebook: { 'video:ur': 'ok' } },
    queue: [
      {
        platform: 'facebook',
        lang: 'en',
        notBefore: '2026-12-04T22:43:00.000Z',
        queuedAt: '2026-12-04T21:33:44.901Z',
        wave: 2,
      },
    ],
  },
};

const BASE_ITEM = {
  repo: 'autopilot-live-test',
  repoId: 1483990471,
  fullName: 'WebDesigner786/autopilot-live-test',
  platform: 'facebook' as const,
  language: 'en' as const,
  format: 'video' as const,
  dueAt: '2026-12-04T22:43:00.000Z',
  attempts: 0,
  createdAt: '2026-12-04T21:33:44.901Z',
  wave: 2,
};
const QUEUE: QueueFile = {
  version: 1,
  items: [
    { ...BASE_ITEM, id: 'w2-skipped', status: 'skipped', skipReason: 'Wave-1 post deleted' },
    { ...BASE_ITEM, id: 'w2-pending', status: 'pending' },
    { ...BASE_ITEM, id: 'li-pending', platform: 'linkedin', status: 'pending' },
  ],
};

const SKIP = { names: new Set(['wasooli']), source: 'brand/skip-repos.json' };
const TEST_REPOS = new Set(['autopilot-live-test', 'wasooli']);

function reset(repo: string, platforms: PlatformName[] = ['facebook']) {
  return resetTestRepoState({
    state: STATE,
    queue: QUEUE,
    repo,
    platforms,
    testRepos: TEST_REPOS,
    skipRepos: SKIP,
    actor: 'test',
    nowIso: '2026-12-05T10:00:00.000Z',
  });
}

describe('resetTestRepoState (supported path to clear throwaway test-repo records)', () => {
  it('clears only the chosen platform for the test repo, keeps the record, cancels only pending matching items', () => {
    const result = reset('WebDesigner786/autopilot-live-test');
    const rec = result.state['1483990471']!;
    expect(rec).toEqual({ name: 'autopilot-live-test', announcedAt: '2026-12-04T21:33:44.901Z' });
    expect(isPlatformVariantSucceeded(rec, 'facebook', 'ur')).toBe(false);

    // Other repos untouched, inputs not mutated
    expect(result.state['999']).toEqual(STATE['999']);
    expect(result.state['517563608']).toEqual(STATE['517563608']);
    expect(STATE['1483990471']!.platforms).toEqual({ facebook: 'ok' });

    const byId = Object.fromEntries(result.queue.items.map((i) => [i.id, i]));
    expect(byId['w2-skipped']!.status).toBe('skipped');
    expect(byId['w2-pending']!.status).toBe('cancelled');
    expect(byId['w2-pending']!.cancelledBy).toBe('test');
    expect(byId['li-pending']!.status).toBe('pending');
    expect(result.changes.join('\n')).toMatch(/platforms\.facebook \(was "ok"\) removed/);
  });

  it('refuses repos on the permanent skip list even if allow-listed, and repos not allow-listed', () => {
    expect(() => reset('wasooli')).toThrow(/permanent skip list/);
    expect(() => reset('some-real-project')).toThrow(/not listed in brand\/test-repos.json/);
  });

  it('is a no-op for platforms with no records', () => {
    const result = reset('autopilot-live-test', ['instagram']);
    expect(result.changes).toEqual([]);
    expect(result.state).toEqual(STATE);
  });

  it('parses platform lists strictly', () => {
    expect(parseResetPlatforms('facebook, LinkedIn,facebook')).toEqual(['facebook', 'linkedin']);
    expect(() => parseResetPlatforms('')).toThrow(/No platforms/);
    expect(() => parseResetPlatforms('tiktok')).toThrow(/Unknown platform/);
  });

  it('committed allow-list contains only the throwaway repo and never a skip-listed repo', () => {
    const testRepos = loadTestRepos();
    expect([...testRepos]).toEqual(['autopilot-live-test']);
    const skip = loadSkipRepos({ env: {} });
    for (const r of testRepos) expect(skip.names.has(r)).toBe(false);
  });

  it('fails closed when the allow-list file is missing', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'test-repos-'));
    try {
      expect(loadTestRepos(path.join(dir, 'missing.json')).size).toBe(0);
      const bad = path.join(dir, 'bad.json');
      await writeFile(bad, JSON.stringify({ nope: [] }));
      expect(() => loadTestRepos(bad)).toThrow(/must look like/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('reset workflow defaults to dry run, is dispatch-only, and commits state the supported way', async () => {
    const yml = await readFile(path.resolve('.github/workflows/reset-test-repo-state.yml'), 'utf8');
    expect(yml).toMatch(/on:\r?\n  workflow_dispatch:/);
    expect(yml).not.toMatch(/schedule:|push:|pull_request:/);
    expect(yml).toMatch(/dry_run:[\s\S]*?default: true/);
    expect(yml).toContain('npm run state:reset-test-repo');
    expect(yml).toContain('git commit -m "chore: update state [skip ci]"');
    expect(yml).toContain('git pull --rebase origin');
    expect(yml).not.toMatch(/push\s+(?:-f|--force)/);
    expect(yml).toContain('git add state/posted.json state/queue.json');
  });
});
