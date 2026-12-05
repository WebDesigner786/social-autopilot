import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { PLATFORM_NAMES, type PlatformName } from './platforms/types.js';
import type { QueueFile } from './queue.js';
import { isRepoSkipped, type SkipRepoList } from './skip-repos.js';
import type { PostedState } from './state.js';

/**
 * Supported path for clearing publish records of THROWAWAY test repos only, so a live test can be
 * repeated after its post was deleted. state/posted.json is never hand-edited; this runs in the
 * `reset-test-repo-state` workflow, which commits "chore: update state [skip ci]".
 *
 * Safety: the repo must be listed in brand/test-repos.json (fail closed when the file is missing)
 * and must NOT be on the permanent skip list (brand/skip-repos.json, e.g. wasooli), even if someone
 * adds it to the test list. The record itself is kept as {name, announcedAt} so detect still treats
 * the repo as known (it is never re-picked as a new candidate); only per-platform statuses,
 * per-format statuses and record-level queue entries for the chosen platforms are removed, and
 * matching *pending* queue.json items are cancelled (history is kept).
 */
export const DEFAULT_TEST_REPOS_FILE = 'brand/test-repos.json';

const testReposFileSchema = z.object({
  note: z.string().optional(),
  repos: z.array(z.string().min(1)),
});

function normalizeRepo(repo: string): string {
  const trimmed = repo.trim().toLowerCase();
  const slash = trimmed.lastIndexOf('/');
  return slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
}

export function loadTestRepos(file: string = DEFAULT_TEST_REPOS_FILE): ReadonlySet<string> {
  let raw: string;
  try {
    raw = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new Set();
    throw error;
  }
  const parsed = testReposFileSchema.safeParse(JSON.parse(raw));
  if (!parsed.success) {
    throw new Error(`Test-repos file "${file}" must look like {"repos": ["name", ...]}.`);
  }
  return new Set(parsed.data.repos.map(normalizeRepo));
}

export function parseResetPlatforms(raw: string | undefined): PlatformName[] {
  const tokens = (raw ?? '')
    .split(',')
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);
  if (tokens.length === 0) {
    throw new Error(`No platforms given; pass a comma-separated subset of ${PLATFORM_NAMES.join(', ')}.`);
  }
  const unknown = tokens.filter((t) => !(PLATFORM_NAMES as readonly string[]).includes(t));
  if (unknown.length > 0) {
    throw new Error(`Unknown platform(s): ${unknown.join(', ')}. Allowed: ${PLATFORM_NAMES.join(', ')}.`);
  }
  return [...new Set(tokens)] as PlatformName[];
}

export interface ResetTestRepoOptions {
  state: PostedState;
  queue: QueueFile;
  repo: string;
  platforms: readonly PlatformName[];
  testRepos: ReadonlySet<string>;
  skipRepos: SkipRepoList;
  actor: string;
  nowIso: string;
}

export interface ResetTestRepoResult {
  state: PostedState;
  queue: QueueFile;
  changes: string[];
}

export function resetTestRepoState(options: ResetTestRepoOptions): ResetTestRepoResult {
  const repo = normalizeRepo(options.repo);
  if (!repo) throw new Error('No repo given.');
  if (isRepoSkipped(options.skipRepos, repo)) {
    throw new Error(`Refusing: "${repo}" is on the permanent skip list (${options.skipRepos.source}).`);
  }
  if (!options.testRepos.has(repo)) {
    throw new Error(
      `Refusing: "${repo}" is not listed in ${DEFAULT_TEST_REPOS_FILE}; only throwaway test repos can be reset.`,
    );
  }

  const platformSet = new Set<PlatformName>(options.platforms);
  const state: PostedState = structuredClone(options.state);
  const queue: QueueFile = structuredClone(options.queue);
  const changes: string[] = [];

  for (const [repoId, record] of Object.entries(state)) {
    if (normalizeRepo(record.name) !== repo) continue;
    for (const platform of platformSet) {
      if (record.platforms && platform in record.platforms) {
        changes.push(`posted.json[${repoId}].platforms.${platform} (was "${record.platforms[platform]}") removed`);
        delete record.platforms[platform];
      }
      if (record.formats && platform in record.formats) {
        changes.push(
          `posted.json[${repoId}].formats.${platform} (was ${JSON.stringify(record.formats[platform])}) removed`,
        );
        delete record.formats[platform];
      }
    }
    if (record.queue) {
      const kept = record.queue.filter((q) => !platformSet.has(q.platform));
      for (const q of record.queue.filter((x) => platformSet.has(x.platform))) {
        changes.push(`posted.json[${repoId}].queue entry ${q.platform}:${q.lang} wave ${q.wave} removed`);
      }
      record.queue = kept;
      if (record.queue.length === 0) delete record.queue;
    }
    if (record.platforms && Object.keys(record.platforms).length === 0) delete record.platforms;
    if (record.formats && Object.keys(record.formats).length === 0) delete record.formats;
  }

  for (const item of queue.items) {
    if (normalizeRepo(item.repo) !== repo || !platformSet.has(item.platform) || item.status !== 'pending') {
      continue;
    }
    item.status = 'cancelled';
    item.cancelledAt = options.nowIso;
    item.cancelledBy = options.actor;
    changes.push(`queue.json item "${item.id}" cancelled`);
  }

  return { state, queue, changes };
}
