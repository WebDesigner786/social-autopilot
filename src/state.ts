import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { VARIANT_LANGS, type QueuedVariantRef, type VariantLang } from './lang-plan.js';
import {
  PLATFORM_NAMES,
  POST_MEDIA_FORMATS,
  type PlatformName,
  type PostMediaFormat,
} from './platforms/types.js';
import { redactText } from './redact.js';

export type FormatVariantKey = PostMediaFormat | `${PostMediaFormat}:${VariantLang}`;
export type PlatformStatuses = Partial<Record<PlatformName, string>>;
export type FormatStatusMap = Partial<Record<FormatVariantKey, string>>;
export type PlatformFormatStatuses = Partial<Record<PlatformName, FormatStatusMap>>;
export type QueuedVariantPost = QueuedVariantRef;

export interface PostedRepoRecord {
  name: string;
  announcedAt: string;
  /** Optional language tag for legacy unscoped entries (defaults to 'en' when omitted). */
  originalLang?: VariantLang;
  platforms?: PlatformStatuses;
  formats?: PlatformFormatStatuses;
  /** Staggered second-wave language posts waiting until `notBefore` (ISO UTC). */
  queue?: QueuedVariantPost[];
  /** Phase E1: when this older repo was approved and queued as a backlog announcement (ISO UTC). */
  backlogQueuedAt?: string;
  /**
   * The original baseline date, kept when a repo that only had a baseline record ({name, announcedAt},
   * no successful post) is published for the first time: announcedAt then moves to that real
   * announcement time.
   */
  baselineAt?: string;
  /**
   * When each platform first succeeded (ISO UTC). Written by mergePublishResultsIntoState on the first
   * 'ok' per platform; lets the queue count direct wave-1 posts against the daily cap.
   * Optional: older records have none and are never rewritten (see countStatePostsOnDay in queue.ts).
   */
  postedAt?: Partial<Record<PlatformName, string>>;
}

export type PostedState = Record<string, PostedRepoRecord>;

const VALID_PLATFORM_SET = new Set<string>(PLATFORM_NAMES);
const VALID_LANG_SET = new Set<string>(VARIANT_LANGS);
const VALID_FORMAT_SET = new Set<string>([
  ...POST_MEDIA_FORMATS,
  ...POST_MEDIA_FORMATS.flatMap((fmt) => VARIANT_LANGS.map((lang) => `${fmt}:${lang}`)),
]);

export function formatVariantKey(
  format: PostMediaFormat,
  lang?: VariantLang,
): FormatVariantKey {
  return lang ? `${format}:${lang}` : format;
}

export function parseFormatVariantKey(
  key: string,
): { format: PostMediaFormat; lang?: VariantLang } | null {
  const parts = key.split(':');
  if (parts.length === 1) {
    if ((POST_MEDIA_FORMATS as readonly string[]).includes(parts[0]!)) {
      return { format: parts[0] as PostMediaFormat };
    }
    return null;
  }
  if (parts.length === 2) {
    const [fmt, lang] = parts;
    if (
      (POST_MEDIA_FORMATS as readonly string[]).includes(fmt!) &&
      VALID_LANG_SET.has(lang!)
    ) {
      return { format: fmt as PostMediaFormat, lang: lang as VariantLang };
    }
  }
  return null;
}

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

    if (record.backlogQueuedAt !== undefined) {
      if (typeof record.backlogQueuedAt !== 'string' || !Number.isFinite(Date.parse(record.backlogQueuedAt))) {
        throw new Error(`Invalid "backlogQueuedAt" field for repo ID "${repoId}" in "${sourceLabel}".`);
      }
      entry.backlogQueuedAt = record.backlogQueuedAt;
    }

    if (record.baselineAt !== undefined) {
      if (typeof record.baselineAt !== 'string' || !Number.isFinite(Date.parse(record.baselineAt))) {
        throw new Error(`Invalid "baselineAt" field for repo ID "${repoId}" in "${sourceLabel}".`);
      }
      entry.baselineAt = record.baselineAt;
    }

    if (record.postedAt !== undefined) {
      if (typeof record.postedAt !== 'object' || record.postedAt === null || Array.isArray(record.postedAt)) {
        throw new Error(`Invalid "postedAt" field for repo ID "${repoId}" in "${sourceLabel}": expected an object mapping platform names to ISO times.`);
      }
      const postedAt: Partial<Record<PlatformName, string>> = {};
      for (const [platformKey, at] of Object.entries(record.postedAt as Record<string, unknown>)) {
        if (!VALID_PLATFORM_SET.has(platformKey) || typeof at !== 'string' || !Number.isFinite(Date.parse(at))) {
          throw new Error(`Invalid "postedAt.${platformKey}" for repo ID "${repoId}" in "${sourceLabel}".`);
        }
        postedAt[platformKey as PlatformName] = at;
      }
      if (Object.keys(postedAt).length > 0) entry.postedAt = postedAt;
    }

    if (record.originalLang !== undefined) {
      if (typeof record.originalLang !== 'string' || !VALID_LANG_SET.has(record.originalLang)) {
        throw new Error(
          `Invalid "originalLang" field for repo ID "${repoId}" in "${sourceLabel}".`,
        );
      }
      entry.originalLang = record.originalLang as VariantLang;
    }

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

    if (record.formats !== undefined) {
      if (
        typeof record.formats !== 'object' ||
        record.formats === null ||
        Array.isArray(record.formats)
      ) {
        throw new Error(
          `Invalid "formats" field for repo ID "${repoId}" in "${sourceLabel}": expected an object mapping platforms to format status maps.`,
        );
      }

      const formats: PlatformFormatStatuses = {};
      for (const [platformKey, formatMapVal] of Object.entries(record.formats as Record<string, unknown>)) {
        if (
          !VALID_PLATFORM_SET.has(platformKey) ||
          typeof formatMapVal !== 'object' ||
          formatMapVal === null ||
          Array.isArray(formatMapVal)
        ) {
          throw new Error(
            `Invalid format map for platform "${platformKey}" on repo ID "${repoId}" in "${sourceLabel}".`,
          );
        }
        const cleanedFormats: FormatStatusMap = {};
        for (const [formatKey, statusVal] of Object.entries(formatMapVal as Record<string, unknown>)) {
          if (!VALID_FORMAT_SET.has(formatKey) || typeof statusVal !== 'string') {
            throw new Error(
              `Invalid format status "${platformKey}.${formatKey}" for repo ID "${repoId}" in "${sourceLabel}".`,
            );
          }
          cleanedFormats[formatKey as FormatVariantKey] = statusVal;
        }
        formats[platformKey as PlatformName] = cleanedFormats;
      }
      entry.formats = formats;
    }

    if (record.queue !== undefined) {
      if (!Array.isArray(record.queue)) {
        throw new Error(
          `Invalid "queue" field for repo ID "${repoId}" in "${sourceLabel}": expected an array of queued variant posts.`,
        );
      }
      const cleanedQueue: QueuedVariantPost[] = [];
      for (const item of record.queue) {
        if (typeof item !== 'object' || item === null || Array.isArray(item)) {
          throw new Error(`Invalid queue entry for repo ID "${repoId}" in "${sourceLabel}".`);
        }
        const q = item as Record<string, unknown>;
        if (
          typeof q.platform !== 'string' ||
          !VALID_PLATFORM_SET.has(q.platform) ||
          typeof q.lang !== 'string' ||
          !VALID_LANG_SET.has(q.lang) ||
          typeof q.notBefore !== 'string' ||
          typeof q.queuedAt !== 'string' ||
          typeof q.wave !== 'number' ||
          !Number.isInteger(q.wave) ||
          q.wave < 1
        ) {
          throw new Error(
            `Invalid queue item for repo ID "${repoId}" in "${sourceLabel}": expected { platform, lang, notBefore, queuedAt, wave }.`,
          );
        }
        cleanedQueue.push({
          platform: q.platform as PlatformName,
          lang: q.lang as VariantLang,
          notBefore: q.notBefore,
          queuedAt: q.queuedAt,
          wave: q.wave,
        });
      }
      if (cleanedQueue.length > 0) {
        entry.queue = cleanedQueue;
      }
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

export function isPlatformFormatSucceeded(
  record: PostedRepoRecord | undefined,
  platform: PlatformName,
  format: PostMediaFormat,
  lang?: VariantLang,
): boolean {
  const formatMap = record?.formats?.[platform];
  if (!formatMap) {
    return false;
  }
  if (lang) {
    const scopedKey = formatVariantKey(format, lang);
    if (formatMap[scopedKey] === 'ok') {
      return true;
    }
    // Legacy unscoped format entry counts as original variant (default 'en')
    const hasAnyScoped = Object.keys(formatMap).some((k) => k.includes(':'));
    if (!hasAnyScoped && lang === (record?.originalLang ?? 'en')) {
      return formatMap[format] === 'ok';
    }
    return false;
  }
  if (formatMap[format] === 'ok') {
    return true;
  }
  return VARIANT_LANGS.some((v) => formatMap[formatVariantKey(format, v)] === 'ok');
}

/**
 * Checks whether a specific `(platform, lang)` variant has already succeeded.
 * Backwards-compatible: legacy `posted.json` entries (only `platforms[p] = "ok"` or
 * unscoped `formats[p][fmt] = "ok"`) count as `record.originalLang ?? "en"` so they
 * never duplicate the original English post and never block a new Urdu post.
 */
export function isPlatformVariantSucceeded(
  record: PostedRepoRecord | undefined,
  platform: PlatformName,
  lang: VariantLang,
  originalLang: VariantLang = 'en',
): boolean {
  const effectiveOriginal = record?.originalLang ?? originalLang;
  const formatMap = record?.formats?.[platform];

  if (formatMap) {
    const suffix = `:${lang}`;
    if (
      Object.entries(formatMap).some(
        ([key, status]) => key.endsWith(suffix) && status === 'ok',
      )
    ) {
      return true;
    }
    const hasAnyScoped = Object.keys(formatMap).some((k) => k.includes(':'));
    if (hasAnyScoped) {
      return false;
    }
    if (lang === effectiveOriginal) {
      return Object.values(formatMap).some((status) => status === 'ok');
    }
    return false;
  }

  if (record?.platforms?.[platform] === 'ok') {
    return lang === effectiveOriginal;
  }
  return false;
}

export function isPlatformSucceeded(
  record: PostedRepoRecord | undefined,
  platform: PlatformName,
): boolean {
  if (record?.platforms?.[platform] === 'ok') {
    return true;
  }
  const formatMap = record?.formats?.[platform];
  if (!formatMap) {
    return false;
  }
  return Object.values(formatMap).some((status) => status === 'ok');
}

export interface FailedVariantRef {
  platform: PlatformName;
  lang: VariantLang;
}

export interface RetryableRepoEntry {
  repoId: string;
  record: PostedRepoRecord;
  failedPlatforms: PlatformName[];
  failedVariants?: FailedVariantRef[];
}

/**
 * Returns repositories that were previously partially published with at least one
 * non-"ok" platform or language-variant entry that matches a currently enabled platform.
 * Baselined repos (without `platforms` or `formats`) are never returned.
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
    if (!record.platforms && !record.formats) {
      continue;
    }

    const failedPlatformSet = new Set<PlatformName>();
    const failedVariants: FailedVariantRef[] = [];
    const failedVariantKeys = new Set<string>();

    // 1. Check language-scoped format failures (even when another language already succeeded on the same platform!)
    for (const [platformKey, fmtMap] of Object.entries(record.formats ?? {})) {
      const platform = platformKey as PlatformName;
      if (!enabledSet.has(platform) || !fmtMap) continue;
      for (const [fmtKey, status] of Object.entries(fmtMap)) {
        if (!status || status === 'ok') continue;
        const parsed = parseFormatVariantKey(fmtKey);
        if (parsed?.lang) {
          if (!isPlatformVariantSucceeded(record, platform, parsed.lang)) {
            const vk = `${platform}:${parsed.lang}`;
            if (!failedVariantKeys.has(vk)) {
              failedVariantKeys.add(vk);
              failedVariants.push({ platform, lang: parsed.lang });
            }
            failedPlatformSet.add(platform);
          }
        }
      }
    }

    // 2. Check legacy platform-level failures
    for (const [platformKey, status] of Object.entries(record.platforms ?? {})) {
      const platform = platformKey as PlatformName;
      if (enabledSet.has(platform) && status !== 'ok' && !isPlatformSucceeded(record, platform)) {
        failedPlatformSet.add(platform);
      }
    }

    if (failedPlatformSet.size > 0) {
      const entry: RetryableRepoEntry = {
        repoId,
        record,
        failedPlatforms: [...failedPlatformSet],
        ...(failedVariants.length > 0 ? { failedVariants } : {}),
      };
      results.push(entry);
    }
  }

  return results;
}

export interface DueSecondWaveEntry {
  repoId: string;
  record: PostedRepoRecord;
  dueItems: QueuedVariantPost[];
}

/**
 * Returns repositories that have at least one queued second-wave post whose `notBefore <= nowIso`
 * on an enabled platform and is not yet marked succeeded.
 */
export function getDueSecondWaveRepoEntries(
  state: PostedState,
  enabledPlatforms: readonly PlatformName[],
  nowIso: string = new Date().toISOString(),
): DueSecondWaveEntry[] {
  if (enabledPlatforms.length === 0) {
    return [];
  }
  const enabledSet = new Set<PlatformName>(enabledPlatforms);
  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(nowMs)) {
    return [];
  }

  const results: DueSecondWaveEntry[] = [];
  for (const [repoId, record] of Object.entries(state)) {
    if (!record.queue || record.queue.length === 0) continue;
    const dueItems = record.queue.filter((item) => {
      if (!enabledSet.has(item.platform)) return false;
      if (isPlatformVariantSucceeded(record, item.platform, item.lang)) return false;
      const dueMs = Date.parse(item.notBefore);
      return Number.isFinite(dueMs) && dueMs <= nowMs;
    });
    if (dueItems.length > 0) {
      results.push({ repoId, record, dueItems });
    }
  }
  return results;
}

export interface QueueStateUpdates {
  enqueue?: readonly QueuedVariantPost[];
  complete?: ReadonlyArray<{ platform: PlatformName; lang: VariantLang }>;
}

export function mergePublishResultsIntoState(
  state: PostedState,
  repoId: number,
  repoName: string,
  attemptedResults: PlatformStatuses,
  timestamp: string,
  env: NodeJS.ProcessEnv = process.env,
  attemptedFormats?: PlatformFormatStatuses,
  queueUpdates?: QueueStateUpdates,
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

  let mergedFormats: PlatformFormatStatuses | undefined;
  if (existing?.formats || (attemptedFormats && Object.keys(attemptedFormats).length > 0)) {
    mergedFormats = {};
    for (const [pKey, fmtMap] of Object.entries(existing?.formats ?? {})) {
      if (fmtMap) {
        mergedFormats[pKey as PlatformName] = { ...fmtMap };
      }
    }
    for (const [pKey, fmtMap] of Object.entries(attemptedFormats ?? {})) {
      if (!fmtMap) continue;
      const platform = pKey as PlatformName;
      const current = { ...(mergedFormats[platform] ?? {}) };
      for (const [fKey, fStatus] of Object.entries(fmtMap)) {
        if (fStatus === undefined) continue;
        const fmt = fKey as FormatVariantKey;
        // Never overwrite an already-succeeded format/variant status.
        if (current[fmt] === 'ok') {
          continue;
        }
        current[fmt] = redactText(fStatus, env);
      }
      mergedFormats[platform] = current;
    }
  }

  // First successful post of a repo that only had a baseline record: announcedAt becomes the real
  // announcement time and the baseline date is kept in baselineAt.
  // Per-platform first-success time (never overwritten, never invented for old successes).
  const postedAt: Partial<Record<PlatformName, string>> = { ...(existing?.postedAt ?? {}) };
  for (const [platformKey, status] of Object.entries(attemptedResults)) {
    const platform = platformKey as PlatformName;
    if (status === 'ok' && existing?.platforms?.[platform] !== 'ok' && !postedAt[platform]) {
      postedAt[platform] = timestamp;
    }
  }
  const hadLiveSuccess = Object.values(existing?.platforms ?? {}).some((s) => s === 'ok');
  const firstLiveSuccess = Boolean(existing) && !hadLiveSuccess && Object.values(attemptedResults).some((s) => s === 'ok');
  const baselineAt = existing?.baselineAt ?? (firstLiveSuccess ? existing?.announcedAt : undefined);
  const provisionalRecord: PostedRepoRecord = {
    name: repoName,
    announcedAt: firstLiveSuccess ? timestamp : (existing?.announcedAt ?? timestamp),
    ...(existing?.originalLang ? { originalLang: existing.originalLang } : {}),
    ...(existing?.backlogQueuedAt ? { backlogQueuedAt: existing.backlogQueuedAt } : {}),
    ...(baselineAt ? { baselineAt } : {}),
    ...(Object.keys(postedAt).length > 0 ? { postedAt } : {}),
    platforms: mergedPlatforms,
    ...(mergedFormats ? { formats: mergedFormats } : {}),
  };

  // Merge staggered second-wave queue items (drop completed/succeeded items, deduplicate by platform+lang)
  let mergedQueue: QueuedVariantPost[] | undefined;
  if (existing?.queue || queueUpdates?.enqueue?.length || queueUpdates?.complete?.length) {
    const completedSet = new Set(
      (queueUpdates?.complete ?? []).map((c) => `${c.platform}:${c.lang}`),
    );
    const byKey = new Map<string, QueuedVariantPost>();

    for (const item of existing?.queue ?? []) {
      const k = `${item.platform}:${item.lang}`;
      if (completedSet.has(k)) continue;
      if (isPlatformVariantSucceeded(provisionalRecord, item.platform, item.lang)) continue;
      byKey.set(k, item);
    }

    for (const item of queueUpdates?.enqueue ?? []) {
      const k = `${item.platform}:${item.lang}`;
      if (completedSet.has(k)) continue;
      if (isPlatformVariantSucceeded(provisionalRecord, item.platform, item.lang)) continue;
      if (!byKey.has(k)) {
        byKey.set(k, item);
      }
    }

    const list = [...byKey.values()].sort(
      (a, b) => Date.parse(a.notBefore) - Date.parse(b.notBefore),
    );
    if (list.length > 0) {
      mergedQueue = list;
    }
  }

  const nextRecord: PostedRepoRecord = {
    ...provisionalRecord,
    ...(mergedQueue ? { queue: mergedQueue } : {}),
  };

  const nextState: PostedState = {
    ...state,
    [key]: nextRecord,
  };

  return sortStateKeys(nextState);
}

function isErrnoException(error: unknown): error is NodeJS.ErrnoException {
  return typeof error === 'object' && error !== null && 'code' in error;
}
