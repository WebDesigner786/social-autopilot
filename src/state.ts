import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PLATFORM_NAMES, type PlatformName } from './platforms/types.js';
import { redactText } from './redact.js';

export type PlatformStatuses = Partial<Record<PlatformName, string>>;

export interface PostedRepoRecord {
  name: string;
  announcedAt: string;
  platforms?: PlatformStatuses;
}

export type PostedState = Record<string, PostedRepoRecord>;

const VALID_PLATFORM_SET = new Set<string>(PLATFORM_NAMES);

export class StateNotInitializedError extends Error {
  readonly statePath: string;

  constructor(statePath: string) {
    super(
      `State file not found at "${statePath}". Refusing to run the normal pipeline before baseline initialization. ` +
        `Run "npm run baseline" first and commit state/posted.json so existing repositories are never announced.`,
    );
    this.name = 'StateNotInitializedError';
    this.statePath = statePath;
  }
}

export function validatePostedState(data: unknown, sourceLabel: string): PostedState {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw new Error(`Invalid state file "${sourceLabel}": expected a JSON object mapping repo IDs to records.`);
  }

  const state: PostedState = {};
  for (const [repoId, value] of Object.entries(data)) {
    if (
      typeof value !== 'object' ||
      value === null ||
      Array.isArray(value) ||
      typeof (value as Record<string, unknown>).name !== 'string' ||
      typeof (value as Record<string, unknown>).announcedAt !== 'string'
    ) {
      throw new Error(
        `Invalid state entry for repo ID "${repoId}" in "${sourceLabel}": expected { name: string, announcedAt: string }.`,
      );
    }

    const record = value as Record<string, unknown>;
    const entry: PostedRepoRecord = {
      name: record.name as string,
      announcedAt: record.announcedAt as string,
    };

    if (record.platforms !== undefined) {
      if (
        typeof record.platforms !== 'object' ||
        record.platforms === null ||
        Array.isArray(record.platforms)
      ) {
        throw new Error(
          `Invalid "platforms" field for repo ID "${repoId}" in "${sourceLabel}": expected an object mapping platform names to status strings.`,
        );
      }

      const platforms: PlatformStatuses = {};
      for (const [platformKey, statusVal] of Object.entries(record.platforms as Record<string, unknown>)) {
        if (!VALID_PLATFORM_SET.has(platformKey) || typeof statusVal !== 'string') {
          throw new Error(
            `Invalid platform status "${platformKey}" for repo ID "${repoId}" in "${sourceLabel}".`,
          );
        }
        platforms[platformKey as PlatformName] = statusVal;
      }
      entry.platforms = platforms;
    }

    state[repoId] = entry;
  }

  return state;
}

export function sortStateKeys(state: PostedState): PostedState {
  const sortedKeys = Object.keys(state).sort((a, b) => {
    const aNum = Number(a);
    const bNum = Number(b);
    if (Number.isInteger(aNum) && Number.isInteger(bNum) && String(aNum) === a && String(bNum) === b) {
      return aNum - bNum;
    }
    return a.localeCompare(b);
  });

  const sorted: PostedState = {};
  for (const key of sortedKeys) {
    const entry = state[key];
    if (entry) {
      sorted[key] = entry;
    }
  }
  return sorted;
}

export async function loadState(filePath: string): Promise<PostedState> {
  let raw: string;
  try {
    raw = await readFile(filePath, 'utf8');
  } catch (error) {
    if (isErrnoException(error) && error.code === 'ENOENT') {
      throw new StateNotInitializedError(filePath);
    }
    throw error;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to parse state file "${filePath}" as JSON: ${message}`);
  }

  return validatePostedState(parsed, filePath);
}

export async function loadStateIfExists(filePath: string): Promise<PostedState | null> {
  try {
    return await loadState(filePath);
  } catch (error) {
    if (error instanceof StateNotInitializedError) {
      return null;
    }
    throw error;
  }
}

export async function saveState(filePath: string, state: PostedState): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const serialized = `${JSON.stringify(sortStateKeys(state), null, 2)}\n`;
  await writeFile(filePath, serialized, 'utf8');
}

export interface BaselineMergeResult {
  state: PostedState;
  addedCount: number;
  preservedCount: number;
  totalCount: number;
}

export function buildBaselineState(
  repos: ReadonlyArray<{ id: number; name: string }>,
  existing: PostedState | null,
  timestamp: string,
): BaselineMergeResult {
  const nextState: PostedState = existing ? { ...existing } : {};
  const preservedCount = Object.keys(nextState).length;
  let addedCount = 0;

  for (const repo of repos) {
    const key = String(repo.id);
    if (!nextState[key]) {
      nextState[key] = {
        name: repo.name,
        announcedAt: timestamp,
      };
      addedCount += 1;
    }
  }

  const sorted = sortStateKeys(nextState);
  return {
    state: sorted,
    addedCount,
    preservedCount,
    totalCount: Object.keys(sorted).length,
  };
}

export function isPlatformSucceeded(
  record: PostedRepoRecord | undefined,
  platform: PlatformName,
): boolean {
  return record?.platforms?.[platform] === 'ok';
}

export interface RetryableRepoEntry {
  repoId: string;
  record: PostedRepoRecord;
  failedPlatforms: PlatformName[];
}

/**
 * Returns repositories that were previously partially published with at least one
 * non-"ok" platform entry that matches a currently enabled platform.
 * Baselined repos (without a `platforms` map) are never returned.
 */
export function getRetryableRepoEntries(
  state: PostedState,
  enabledPlatforms: readonly PlatformName[],
): RetryableRepoEntry[] {
  if (enabledPlatforms.length === 0) {
    return [];
  }

  const enabledSet = new Set<PlatformName>(enabledPlatforms);
  const results: RetryableRepoEntry[] = [];

  for (const [repoId, record] of Object.entries(state)) {
    if (!record.platforms) {
      continue;
    }

    const failedPlatforms: PlatformName[] = [];
    for (const [platformKey, status] of Object.entries(record.platforms)) {
      const platform = platformKey as PlatformName;
      if (enabledSet.has(platform) && status !== 'ok') {
        failedPlatforms.push(platform);
      }
    }

    if (failedPlatforms.length > 0) {
      results.push({ repoId, record, failedPlatforms });
    }
  }

  return results;
}

export function mergePublishResultsIntoState(
  state: PostedState,
  repoId: number,
  repoName: string,
  attemptedResults: PlatformStatuses,
  timestamp: string,
  env: NodeJS.ProcessEnv = process.env,
): PostedState {
  const key = String(repoId);
  const existing = state[key];
  const mergedPlatforms: PlatformStatuses = { ...(existing?.platforms ?? {}) };

  for (const [platformKey, status] of Object.entries(attemptedResults)) {
    const platform = platformKey as PlatformName;
    if (status === undefined) continue;
    // Never overwrite an already-succeeded platform status.
    if (mergedPlatforms[platform] === 'ok') {
      continue;
    }
    mergedPlatforms[platform] = redactText(status, env);
  }

  const nextState: PostedState = {
    ...state,
    [key]: {
      name: repoName,
      announcedAt: existing?.announcedAt ?? timestamp,
      platforms: mergedPlatforms,
    },
  };

  return sortStateKeys(nextState);
}

function isErrnoException(error: unknown): error is NodeJS.ErrnoException {
  return typeof error === 'object' && error !== null && 'code' in error;
}
