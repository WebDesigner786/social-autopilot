/**
 * Phase E1: backlog queue for existing repos (docs/phase-e-plan.md section a, decisions 2026-12-05).
 *
 * Off unless BACKLOG_ENABLED=true. With the flag off, Announce never selects a backlog repo and
 * the queue leaves backlog items pending (nothing is posted).
 *
 * Rules:
 *  - Only repos named in brand/backlog.json (your ordered, explicit allow-list) are ever
 *    backlog-posted. A skip-listed name in that file (e.g. wasooli) makes loading FAIL (closed).
 *  - Only repos recorded in state/posted.json that were never announced (no platform "ok").
 *  - At most 1 backlog announcement per 7 days (BACKLOG_PER_WEEK, default and maximum 1).
 *  - Never on a local day (Asia/Karachi) when a new repo was announced; new repos always win
 *    (Announce only looks at the backlog when there is no retry, second wave or new repo).
 *  - Normal approval gate. After approval nothing is posted immediately: wave 1 and wave 2 become
 *    queue items in the posting window (19:00–21:30 PKT), subject to the daily cap, the kill
 *    switch and every queue guard; the queue re-checks the flag and the "new repo today" rule.
 */
import { existsSync, readFileSync } from 'node:fs';
import { z } from 'zod';
import { getLocalDateTimeParts, localDateTimeToUtcMs, addCalendarDays, type PostingWindow } from './schedule.js';
import { isRepoSkipped, type SkipRepoList } from './skip-repos.js';
import type { PostedRepoRecord, PostedState } from './state.js';

export const DEFAULT_BACKLOG_FILE = 'brand/backlog.json';
export const BACKLOG_PER_WEEK = 1;
export const BACKLOG_MIN_GAP_DAYS = 7;

export function isBacklogEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.BACKLOG_ENABLED?.trim().toLowerCase() === 'true';
}

const backlogFileSchema = z.object({ note: z.string().optional(), repos: z.array(z.string().min(1)) });

const norm = (name: string) => (name.includes('/') ? name.split('/').pop()! : name).trim().toLowerCase();

/** Ordered allow-list. Throws (fails closed) on a malformed file or a skip-listed name. */
export function loadBacklogList(skipRepos: SkipRepoList, file: string = DEFAULT_BACKLOG_FILE): string[] {
  if (!existsSync(file)) return [];
  let parsed: z.infer<typeof backlogFileSchema>;
  try {
    parsed = backlogFileSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
  } catch (error) {
    throw new Error(`Backlog file "${file}" must look like {"repos": ["name", ...]}: ${error instanceof Error ? error.message : String(error)}`);
  }
  const names = parsed.repos.map(norm);
  const skipped = names.filter((n) => isRepoSkipped(skipRepos, n));
  if (skipped.length > 0) {
    throw new Error(`Backlog file "${file}" lists skip-listed repo(s) ${skipped.join(', ')}; remove them (they are never announced again).`);
  }
  return [...new Set(names)];
}

export function hasLiveSuccess(record: PostedRepoRecord | undefined): boolean {
  return Object.values(record?.platforms ?? {}).some((s) => s === 'ok');
}

export interface RecordedRepoClasses {
  announced: string[];
  neverAnnounced: string[];
  skipListed: string[];
}

export function classifyRecordedRepos(state: PostedState, skipRepos: SkipRepoList): RecordedRepoClasses {
  const out: RecordedRepoClasses = { announced: [], neverAnnounced: [], skipListed: [] };
  for (const record of Object.values(state)) {
    if (isRepoSkipped(skipRepos, record.name)) out.skipListed.push(record.name);
    else if (hasLiveSuccess(record) || record.backlogQueuedAt) out.announced.push(record.name);
    else out.neverAnnounced.push(record.name);
  }
  for (const k of Object.keys(out) as Array<keyof RecordedRepoClasses>) out[k].sort((a, b) => a.localeCompare(b));
  return out;
}

/** Most recent backlog start (ms), from state records. */
export function lastBacklogQueuedMs(state: PostedState): number | null {
  let best: number | null = null;
  for (const r of Object.values(state)) {
    const ms = r.backlogQueuedAt ? Date.parse(r.backlogQueuedAt) : NaN;
    if (Number.isFinite(ms) && (best === null || ms > best)) best = ms;
  }
  return best;
}

/** True when a new (non-backlog) repo was announced on this local day. */
export function newRepoAnnouncedOnLocalDay(state: PostedState, nowMs: number, timeZone: string): boolean {
  const day = getLocalDateTimeParts(nowMs, timeZone).dateKey;
  return Object.values(state).some((r) => {
    if (r.backlogQueuedAt || !hasLiveSuccess(r)) return false;
    const ms = Date.parse(r.announcedAt);
    return Number.isFinite(ms) && getLocalDateTimeParts(ms, timeZone).dateKey === day;
  });
}

/**
 * True when a repo should be presented as an older project ("a project I built earlier"): it is on
 * the backlog allow-list, not skip-listed and never announced. Used for copy and narration framing
 * (also for a forced preview of a backlog repo). Never throws: a broken list means "not framed".
 */
export function isBacklogFramed(
  repoName: string,
  state: PostedState,
  skipRepos: SkipRepoList,
  file: string = DEFAULT_BACKLOG_FILE,
): boolean {
  const name = norm(repoName);
  if (isRepoSkipped(skipRepos, name)) return false;
  let list: string[];
  try {
    list = loadBacklogList(skipRepos, file);
  } catch {
    return false;
  }
  if (!list.includes(name)) return false;
  const record = Object.values(state).find((r) => r.name.toLowerCase() === name);
  return !hasLiveSuccess(record);
}

export type BacklogGate = { allowed: true } | { allowed: false; reason: string };

/** Weekly cap + new-repo-day rule, evaluated at prepare time (and again by the queue). */
export function backlogGate(state: PostedState, nowMs: number, timeZone: string): BacklogGate {
  const last = lastBacklogQueuedMs(state);
  if (last !== null && nowMs - last < BACKLOG_MIN_GAP_DAYS * 86_400_000) {
    return {
      allowed: false,
      reason: `weekly cap: last backlog repo was queued ${new Date(last).toISOString()} (max ${BACKLOG_PER_WEEK} per ${BACKLOG_MIN_GAP_DAYS} days)`,
    };
  }
  if (newRepoAnnouncedOnLocalDay(state, nowMs, timeZone)) {
    return { allowed: false, reason: 'a new repo was announced today; backlog waits' };
  }
  return { allowed: true };
}

/**
 * Ordered backlog candidates: allow-listed, recorded, never announced, not skip-listed and with
 * no pending queue items. Eligibility (public, live URL/README...) is checked by the caller.
 */
export function backlogCandidates(options: {
  state: PostedState;
  backlogList: readonly string[];
  skipRepos: SkipRepoList;
  pendingQueueRepos?: ReadonlySet<string>;
}): Array<{ repoId: string; name: string }> {
  const byName = new Map(Object.entries(options.state).map(([id, r]) => [r.name.toLowerCase(), { id, r }]));
  const out: Array<{ repoId: string; name: string }> = [];
  for (const n of options.backlogList) {
    const hit = byName.get(n);
    if (!hit) continue;
    if (isRepoSkipped(options.skipRepos, hit.r.name)) continue;
    if (hasLiveSuccess(hit.r) || hit.r.backlogQueuedAt) continue;
    if (options.pendingQueueRepos?.has(hit.r.name.toLowerCase())) continue;
    out.push({ repoId: hit.id, name: hit.r.name });
  }
  return out;
}

export interface BacklogRankInput {
  name: string;
  liveUrl: string | null;
  readme: string;
  pushedAt?: string | null;
  stars?: number;
}

export function readmeHasScreenshots(readme: string): boolean {
  return /!\[[^\]]*\]\([^)]+\)|<img\s/i.test(readme);
}

/** Ranking from the plan: live URL > screenshots in README > most recently pushed > stars. */
export function rankBacklogCandidates<T extends BacklogRankInput>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => {
    const live = Number(Boolean(b.liveUrl)) - Number(Boolean(a.liveUrl));
    if (live) return live;
    const shots = Number(readmeHasScreenshots(b.readme)) - Number(readmeHasScreenshots(a.readme));
    if (shots) return shots;
    const pushed = (Date.parse(b.pushedAt ?? '') || 0) - (Date.parse(a.pushedAt ?? '') || 0);
    if (pushed) return pushed;
    return (b.stars ?? 0) - (a.stars ?? 0);
  });
}

/**
 * Earliest dates, one per 7 days, at the start of the posting window. The real time is the queue
 * slot after your approval; a day with a new-repo announcement moves it to the next day.
 */
export function projectBacklogDates(options: {
  count: number;
  nowMs: number;
  lastBacklogMs: number | null;
  window: PostingWindow;
  timeZone: string;
}): string[] {
  const firstMs = Math.max(options.nowMs, (options.lastBacklogMs ?? -Infinity) + BACKLOG_MIN_GAP_DAYS * 86_400_000);
  const first = getLocalDateTimeParts(firstMs, options.timeZone);
  const startH = Math.floor(options.window.startMinutes / 60);
  const startM = options.window.startMinutes % 60;
  // If today's window has already started, the earliest slot is tomorrow.
  let base = { year: first.year, month: first.month, day: first.day };
  if (first.hour * 60 + first.minute >= options.window.startMinutes) base = addCalendarDays(base.year, base.month, base.day, 1);
  const out: string[] = [];
  for (let i = 0; i < options.count; i++) {
    const d = addCalendarDays(base.year, base.month, base.day, i * BACKLOG_MIN_GAP_DAYS);
    out.push(new Date(localDateTimeToUtcMs(d.year, d.month, d.day, startH, startM, options.timeZone)).toISOString());
  }
  return out;
}
