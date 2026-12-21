import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildBaselineState,
  getRetryableRepoEntries,
  isPlatformSucceeded,
  loadState,
  loadStateIfExists,
  mergePublishResultsIntoState,
  saveState,
  StateNotInitializedError,
} from '../src/state.js';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'social-autopilot-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe('state persistence', () => {
  it('refuses to load when state/posted.json does not exist', async () => {
    const dir = await makeTempDir();
    const missingPath = path.join(dir, 'state', 'posted.json');

    await expect(loadState(missingPath)).rejects.toBeInstanceOf(StateNotInitializedError);
    await expect(loadStateIfExists(missingPath)).resolves.toBeNull();
  });

  it('saves and reloads state with deterministically sorted repo IDs', async () => {
    const dir = await makeTempDir();
    const statePath = path.join(dir, 'state', 'posted.json');

    await saveState(statePath, {
      '200': { name: 'second', announcedAt: '2026-11-28T00:00:00.000Z' },
      '10': { name: 'first', announcedAt: '2026-11-27T00:00:00.000Z' },
    });

    const loaded = await loadState(statePath);
    expect(Object.keys(loaded)).toEqual(['10', '200']);
    expect(loaded['10']).toEqual({ name: 'first', announcedAt: '2026-11-27T00:00:00.000Z' });
  });

  it('rejects malformed state files', async () => {
    const dir = await makeTempDir();
    const badPath = path.join(dir, 'posted.json');

    await writeFile(badPath, JSON.stringify({ '123': { name: 'only-name' } }), 'utf8');
    await expect(loadState(badPath)).rejects.toThrow(/Invalid state entry/);
  });
});

describe('buildBaselineState', () => {
  it('records all existing repos and preserves prior timestamps on re-run', () => {
    const initial = buildBaselineState(
      [
        { id: 2, name: 'beta' },
        { id: 1, name: 'alpha' },
      ],
      null,
      '2026-11-28T10:00:00.000Z',
    );

    expect(initial.addedCount).toBe(2);
    expect(initial.preservedCount).toBe(0);
    expect(Object.keys(initial.state)).toEqual(['1', '2']);

    const merged = buildBaselineState(
      [
        { id: 1, name: 'alpha-renamed' },
        { id: 3, name: 'gamma' },
      ],
      initial.state,
      '2026-11-29T10:00:00.000Z',
    );

    expect(merged.addedCount).toBe(1);
    expect(merged.preservedCount).toBe(2);
    expect(merged.totalCount).toBe(3);
    expect(merged.state['1']).toEqual({
      name: 'alpha',
      announcedAt: '2026-11-28T10:00:00.000Z',
    });
    expect(merged.state['3']).toEqual({
      name: 'gamma',
      announcedAt: '2026-11-29T10:00:00.000Z',
    });
  });
});

describe('per-platform idempotency helpers', () => {
  it('identifies only repos with failed entries among currently enabled platforms', () => {
    const state = {
      '1': { name: 'baselined-repo', announcedAt: '2026-11-01T00:00:00.000Z' },
      '2': {
        name: 'fully-posted',
        announcedAt: '2026-11-02T00:00:00.000Z',
        platforms: { linkedin: 'ok', facebook: 'ok' },
      },
      '3': {
        name: 'partial-failure',
        announcedAt: '2026-11-03T00:00:00.000Z',
        platforms: { linkedin: 'ok', facebook: 'failed: HTTP 500' },
      },
    };

    expect(isPlatformSucceeded(state['3'], 'linkedin')).toBe(true);
    expect(isPlatformSucceeded(state['3'], 'facebook')).toBe(false);
    expect(getRetryableRepoEntries(state, ['linkedin'])).toEqual([]);
    expect(getRetryableRepoEntries(state, ['linkedin', 'facebook'])).toEqual([
      {
        repoId: '3',
        record: state['3'],
        failedPlatforms: ['facebook'],
      },
    ]);
  });

  it('merges platform results without downgrading previously succeeded platforms', () => {
    const initial = mergePublishResultsIntoState(
      {},
      42,
      'cool-app',
      { linkedin: 'ok', facebook: 'failed: rate limited' },
      '2026-11-28T10:00:00.000Z',
    );

    expect(initial['42']).toEqual({
      name: 'cool-app',
      announcedAt: '2026-11-28T10:00:00.000Z',
      postedAt: { linkedin: '2026-11-28T10:00:00.000Z' },
      platforms: { linkedin: 'ok', facebook: 'failed: rate limited' },
    });

    const retried = mergePublishResultsIntoState(
      initial,
      42,
      'cool-app',
      { linkedin: 'failed: should be ignored', facebook: 'ok' },
      '2026-11-28T16:00:00.000Z',
    );

    expect(retried['42']).toEqual({
      name: 'cool-app',
      announcedAt: '2026-11-28T10:00:00.000Z',
      postedAt: { linkedin: '2026-11-28T10:00:00.000Z', facebook: '2026-11-28T16:00:00.000Z' },
      platforms: { linkedin: 'ok', facebook: 'ok' },
    });
  });
});
