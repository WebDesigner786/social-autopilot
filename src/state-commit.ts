/**
 * Safe state commit (2026-12-06).
 *
 * Every workflow that changes state/posted.json or state/queue.json ends with this instead of a
 * single `git pull --rebase && git push`:
 *   - up to 5 attempts with backoff;
 *   - each attempt fetches the branch tip and does a 3-way JSON merge (base = the commit the job
 *     started from, ours = the job's files, theirs = the remote tip), so Announce and the queue
 *     (different concurrency groups) can never lose each other's records to a rebase conflict;
 *   - a recorded success ("ok") is never overwritten by a non-success, and a queue item that is
 *     "done" on either side stays done;
 *   - if every attempt fails, the job's state is pushed to a rescue branch, an Issue labelled
 *     `state-push-failed` is opened and Telegram is alerted. While that Issue is open, Announce
 *     publish and the queue refuse to post (see `checkStatePushLock`), so a post whose record was
 *     lost can never be published a second time.
 */
import type { PostedState } from './state.js';
import type { QueueFile } from './queue.js';

export const STATE_PUSH_FAILED_LABEL = 'state-push-failed';
export const STATE_COMMIT_MAX_ATTEMPTS = 5;
export const STATE_COMMIT_BACKOFF_MS = [2_000, 5_000, 10_000, 20_000];

type Json = unknown;

function isPlainObject(v: Json): v is Record<string, Json> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function deepEqual(a: Json, b: Json): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const ka = Object.keys(a).filter((k) => a[k] !== undefined);
    const kb = Object.keys(b).filter((k) => b[k] !== undefined);
    return ka.length === kb.length && ka.every((k) => deepEqual(a[k], b[k]));
  }
  return false;
}

/** Leaf conflict (both sides changed the same value differently). A success is never lost. */
function resolveLeafConflict(ours: Json, theirs: Json): Json {
  if (theirs === 'ok' && ours !== 'ok') return theirs;
  return ours;
}

/** Generic 3-way merge of JSON values: unchanged side takes the other; objects merge per key. */
export function merge3(base: Json, ours: Json, theirs: Json): Json {
  if (deepEqual(ours, theirs)) return ours;
  if (deepEqual(ours, base)) return theirs;
  if (deepEqual(theirs, base)) return ours;
  if (isPlainObject(ours) && isPlainObject(theirs)) {
    const b = isPlainObject(base) ? base : {};
    const out: Record<string, Json> = {};
    const keys = [...new Set([...Object.keys(theirs), ...Object.keys(ours)])];
    for (const k of keys) {
      const v = merge3(b[k], ours[k], theirs[k]);
      if (v !== undefined) out[k] = v;
    }
    return out;
  }
  return resolveLeafConflict(ours, theirs);
}

export function mergePostedState3(
  base: PostedState | null,
  ours: PostedState,
  theirs: PostedState | null,
): PostedState {
  return merge3(base ?? {}, ours, theirs ?? {}) as PostedState;
}

type QueueItemLike = { id: string; status: string } & Record<string, Json>;

function mergeQueueItem3(base: QueueItemLike | undefined, ours: QueueItemLike, theirs: QueueItemLike): QueueItemLike {
  if (!deepEqual(ours, base) && !deepEqual(theirs, base) && !deepEqual(ours, theirs)) {
    // Both sides changed this item. A published item must stay published.
    if (ours.status === 'done' && theirs.status !== 'done') return ours;
    if (theirs.status === 'done' && ours.status !== 'done') return theirs;
  }
  return merge3(base, ours, theirs) as QueueItemLike;
}

export function mergeQueue3(base: QueueFile | null, ours: QueueFile, theirs: QueueFile | null): QueueFile {
  const byId = (q: QueueFile | null) =>
    new Map((q?.items ?? []).map((i) => [i.id, i as unknown as QueueItemLike]));
  const b = byId(base);
  const o = byId(ours);
  const t = byId(theirs);
  const order = [
    ...(theirs?.items ?? []).map((i) => i.id),
    ...ours.items.map((i) => i.id).filter((id) => !t.has(id)),
  ];
  const items: QueueItemLike[] = [];
  for (const id of order) {
    const bi = b.get(id);
    const oi = o.get(id);
    const ti = t.get(id);
    if (oi && ti) items.push(mergeQueueItem3(bi, oi, ti));
    else if (oi && !ti) {
      // Theirs deleted an item we did not change -> deleted; otherwise keep ours.
      if (bi && deepEqual(oi, bi)) continue;
      items.push(oi);
    } else if (ti && !oi) {
      if (bi && deepEqual(ti, bi)) continue; // we deleted it and they did not change it
      items.push(ti);
    }
  }
  return { version: 1, items } as unknown as QueueFile;
}

export interface StateFileSpec {
  path: string;
  kind: 'posted' | 'queue' | 'alerts';
}

export const DEFAULT_STATE_FILES: StateFileSpec[] = [
  { path: 'state/posted.json', kind: 'posted' },
  { path: 'state/queue.json', kind: 'queue' },
];

/** The live-URL alert ledger (src/live-url.ts). Committed on its own; never part of the lock. */
export const ALERTS_STATE_FILES: StateFileSpec[] = [{ path: 'state/alerts.json', kind: 'alerts' }];

export function mergeStateFile(kind: StateFileSpec['kind'], base: Json | null, ours: Json, theirs: Json | null): Json {
  if (kind === 'alerts') return merge3(base ?? {}, ours, theirs ?? {});
  return kind === 'posted'
    ? mergePostedState3(base as PostedState | null, ours as PostedState, theirs as PostedState | null)
    : mergeQueue3(base as QueueFile | null, ours as QueueFile, theirs as QueueFile | null);
}

/** Short human summary of what this job changed, for the rescue Issue / Telegram. */
export function describeStateChanges(kind: StateFileSpec['kind'], base: Json | null, ours: Json): string[] {
  const lines: string[] = [];
  if (kind === 'alerts') {
    const b = ((base ?? {}) as { liveUrlNotLoading?: Record<string, string> }).liveUrlNotLoading ?? {};
    const o = ((ours ?? {}) as { liveUrlNotLoading?: Record<string, string> }).liveUrlNotLoading ?? {};
    for (const [repo, day] of Object.entries(o)) if (b[repo] !== day) lines.push(`alerts: ${repo} live URL not loading (noted ${day})`);
    return lines;
  }
  if (kind === 'posted') {
    const b = (base ?? {}) as Record<string, { name?: string; platforms?: Record<string, string> }>;
    for (const [id, rec] of Object.entries((ours ?? {}) as Record<string, { name?: string; platforms?: Record<string, string> }>)) {
      if (deepEqual(rec, b[id])) continue;
      const st = Object.entries(rec.platforms ?? {}).map(([p, s]) => `${p}=${s}`).join(', ');
      lines.push(`posted.json: ${rec.name ?? id} (${id}) ${st || '(no platform statuses)'}`);
    }
  } else {
    const bItems = new Map(((base as QueueFile | null)?.items ?? []).map((i) => [i.id, i]));
    for (const item of (ours as QueueFile).items) {
      if (deepEqual(item, bItems.get(item.id))) continue;
      lines.push(`queue.json: ${item.id} status=${item.status}${item.postUrl ? ` postUrl=${item.postUrl}` : ''}`);
    }
  }
  return lines;
}

export interface GitRunner {
  /** Runs git with args; resolves stdout; rejects on non-zero exit. */
  (args: string[]): Promise<string>;
}

export interface StateCommitDeps {
  git: GitRunner;
  readFile: (path: string) => Promise<string>;
  writeFile: (path: string, json: Json) => Promise<void>;
  sleep: (ms: number) => Promise<void>;
  log: (m: string) => void;
  ref: string;
  message: string;
  files?: StateFileSpec[];
  maxAttempts?: number;
  backoffMs?: number[];
}

export type StateCommitOutcome =
  | { status: 'no-changes' }
  | { status: 'already-on-remote'; attempts: number }
  | { status: 'pushed'; attempts: number; commit: string }
  | { status: 'failed'; attempts: number; lastError: string; changes: string[]; merged: Map<string, Json> };

async function gitShowJson(git: GitRunner, rev: string, path: string): Promise<Json | null> {
  try {
    return JSON.parse(await git(['show', `${rev}:${path}`]));
  } catch {
    return null;
  }
}

export async function commitStateWithRetry(deps: StateCommitDeps): Promise<StateCommitOutcome> {
  const files = deps.files ?? DEFAULT_STATE_FILES;
  const maxAttempts = deps.maxAttempts ?? STATE_COMMIT_MAX_ATTEMPTS;
  const backoff = deps.backoffMs ?? STATE_COMMIT_BACKOFF_MS;
  const startHead = (await deps.git(['rev-parse', 'HEAD'])).trim();

  const base = new Map<string, Json | null>();
  const ours = new Map<string, Json>();
  const changes: string[] = [];
  for (const f of files) {
    const b = await gitShowJson(deps.git, startHead, f.path);
    let o: Json;
    try {
      o = JSON.parse(await deps.readFile(f.path));
    } catch {
      continue; // file absent in the working tree: nothing of ours to commit
    }
    base.set(f.path, b);
    ours.set(f.path, o);
    if (!deepEqual(b, o)) changes.push(...describeStateChanges(f.kind, b, o));
  }
  if (changes.length === 0) {
    deps.log('[state:commit] no state changes to commit.');
    return { status: 'no-changes' };
  }
  deps.log(`[state:commit] ${changes.length} change(s) to record:\n  ${changes.join('\n  ')}`);

  let lastError = '';
  const merged = new Map<string, Json>();
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await deps.git(['fetch', '--quiet', 'origin', deps.ref]);
      const tip = (await deps.git(['rev-parse', 'FETCH_HEAD'])).trim();
      let differsFromRemote = false;
      for (const f of files) {
        if (!ours.has(f.path)) continue;
        const theirs = await gitShowJson(deps.git, tip, f.path);
        const m = mergeStateFile(f.kind, base.get(f.path) ?? null, ours.get(f.path), theirs);
        merged.set(f.path, m);
        if (!deepEqual(m, theirs)) differsFromRemote = true;
      }
      // Put the merged files on top of the remote tip (only the state files are staged).
      await deps.git(['reset', '--quiet', '--mixed', tip]);
      for (const [path, json] of merged) await deps.writeFile(path, json);
      if (!differsFromRemote) {
        deps.log(`[state:commit] attempt ${attempt}: the remote already contains these state changes.`);
        return { status: 'already-on-remote', attempts: attempt };
      }
      if (tip !== startHead) {
        deps.log(`[state:commit] attempt ${attempt}: remote moved (${startHead.slice(0, 7)} -> ${tip.slice(0, 7)}); merged by record.`);
      }
      await deps.git(['add', ...merged.keys()]);
      await deps.git(['commit', '--quiet', '-m', deps.message]);
      await deps.git(['push', '--quiet', 'origin', `HEAD:${deps.ref}`]);
      const commit = (await deps.git(['rev-parse', 'HEAD'])).trim();
      deps.log(`[state:commit] pushed ${commit.slice(0, 7)} to ${deps.ref} (attempt ${attempt}).`);
      return { status: 'pushed', attempts: attempt, commit };
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
      deps.log(`[state:commit] attempt ${attempt}/${maxAttempts} failed: ${lastError.split('\n')[0]}`);
      if (attempt < maxAttempts) await deps.sleep(backoff[Math.min(attempt - 1, backoff.length - 1)] ?? 5_000);
    }
  }
  return { status: 'failed', attempts: maxAttempts, lastError, changes, merged };
}

export function formatStatePushFailedIssue(options: {
  ref: string;
  runUrl?: string;
  rescueBranch?: string;
  changes: string[];
  lastError: string;
}): { title: string; body: string } {
  return {
    title: 'State push failed: publishing is paused',
    body: [
      'A workflow published or changed queue items but could not push `state/posted.json` / `state/queue.json`',
      `to \`${options.ref}\` after ${STATE_COMMIT_MAX_ATTEMPTS} attempts.`,
      '',
      '**While this Issue is open (label `' + STATE_PUSH_FAILED_LABEL + '`), Announce publish and the queue refuse to post,**',
      'so nothing whose record was lost can be published twice.',
      '',
      '### What this run recorded (not on the branch yet)',
      ...options.changes.map((c) => `- ${c}`),
      '',
      options.rescueBranch
        ? `### Rescue\nThe job's merged state was pushed to branch \`${options.rescueBranch}\`. Merge it into \`${options.ref}\` (pull request), then close this Issue.`
        : '### Rescue\nThe rescue branch could not be pushed either. The merged state is in the run\'s `state-rescue` artifact. Restore it to the branch, then close this Issue.',
      '',
      `Last error: \`${options.lastError.split('\n')[0]?.slice(0, 300) ?? ''}\``,
      options.runUrl ? `Run: ${options.runUrl}` : '',
    ].join('\n'),
  };
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface StatePushLock {
  locked: boolean;
  reason: string;
  issueUrl?: string;
}

/**
 * Publishing guard: true when an open `state-push-failed` Issue exists (a previous run's records
 * may be missing). Fails closed on API errors. Skipped (unlocked) only when no token/repository is
 * configured, i.e. local runs.
 */
export async function checkStatePushLock(options: {
  env: NodeJS.ProcessEnv;
  fetchFn?: FetchLike;
}): Promise<StatePushLock> {
  const repository = options.env.GITHUB_REPOSITORY?.trim();
  const token = options.env.GITHUB_TOKEN?.trim();
  if (!repository || !token) {
    return { locked: false, reason: 'state-push lock check skipped (no GITHUB_REPOSITORY/GITHUB_TOKEN; local run)' };
  }
  const fetchFn = options.fetchFn ?? fetch;
  try {
    const res = await fetchFn(
      `https://api.github.com/repos/${repository}/issues?state=open&labels=${STATE_PUSH_FAILED_LABEL}&per_page=1`,
      {
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${token}`,
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'social-autopilot',
        },
      },
    );
    if (!res.ok) {
      return { locked: true, reason: `could not check for open "${STATE_PUSH_FAILED_LABEL}" Issues (HTTP ${res.status}); refusing to post (fail closed)` };
    }
    const issues = (await res.json()) as Array<{ html_url?: string; number?: number }>;
    const open = Array.isArray(issues) ? issues[0] : undefined;
    if (open) {
      return {
        locked: true,
        reason: `Issue #${open.number} "${STATE_PUSH_FAILED_LABEL}" is open: a previous run's state was not pushed; close it after restoring state`,
        issueUrl: open.html_url,
      };
    }
    return { locked: false, reason: 'no open state-push-failed Issue' };
  } catch (error) {
    return {
      locked: true,
      reason: `could not check for open "${STATE_PUSH_FAILED_LABEL}" Issues (${error instanceof Error ? error.message : String(error)}); refusing to post (fail closed)`,
    };
  }
}
