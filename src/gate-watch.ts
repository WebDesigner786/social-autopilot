// Gate watchdog (2026-12-10).
//
// Problem: an Announce run waiting at the `production` approval gate holds the
// `social-autopilot-announce` concurrency group. Every later scheduled Announce then sits
// "pending" and GitHub replaces (cancels) older pending runs, so a forgotten approval
// silently blocks all announcements (seen 2026-12-08 -> 2026-12-10).
//
// Fix: an hourly check. It never approves and never posts. It only
//   - reminds on Telegram when a run has waited >= remindHours, then every repeatHours, and
//   - cancels the run at >= cancelHours (a cancelled run posts nothing) and says so.
// Cancelling frees the queue; the repo is picked up again by the next Announce.

export const DEFAULT_GATE_REMIND_HOURS = 6;
export const DEFAULT_GATE_REPEAT_HOURS = 12;
export const DEFAULT_GATE_CANCEL_HOURS = 72;
/** How often the workflow runs; a reminder fires once per window. */
export const DEFAULT_GATE_CHECK_INTERVAL_MINUTES = 60;

const HOUR_MS = 3_600_000;

export interface GateWatchConfig {
  remindHours: number;
  repeatHours: number;
  cancelHours: number;
  intervalMinutes: number;
}

export type GateAction =
  | { kind: 'none' }
  | { kind: 'remind'; waitedHours: number; cancelInHours: number }
  | { kind: 'cancel'; waitedHours: number };

function positive(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function loadGateWatchConfig(env: NodeJS.ProcessEnv = process.env): GateWatchConfig {
  const cfg: GateWatchConfig = {
    remindHours: positive(env.GATE_REMIND_HOURS, DEFAULT_GATE_REMIND_HOURS),
    repeatHours: positive(env.GATE_REPEAT_HOURS, DEFAULT_GATE_REPEAT_HOURS),
    cancelHours: positive(env.GATE_CANCEL_HOURS, DEFAULT_GATE_CANCEL_HOURS),
    intervalMinutes: positive(env.GATE_CHECK_INTERVAL_MINUTES, DEFAULT_GATE_CHECK_INTERVAL_MINUTES),
  };
  // A cancel before the first reminder would surprise the owner: keep at least one reminder.
  if (cfg.cancelHours <= cfg.remindHours) cfg.cancelHours = cfg.remindHours + cfg.repeatHours;
  return cfg;
}

/**
 * Decide what to do for one waiting run. Stateless: a reminder fires when the waited time
 * crosses remindHours + k*repeatHours within the last check interval, so an hourly job
 * sends each reminder once.
 */
export function decideGateAction(waitingSince: Date, now: Date, cfg: GateWatchConfig): GateAction {
  const waitedMs = now.getTime() - waitingSince.getTime();
  if (!Number.isFinite(waitedMs) || waitedMs < 0) return { kind: 'none' };
  const waitedHours = waitedMs / HOUR_MS;
  if (waitedHours >= cfg.cancelHours) return { kind: 'cancel', waitedHours };
  if (waitedHours < cfg.remindHours) return { kind: 'none' };
  const sinceFirst = waitedMs - cfg.remindHours * HOUR_MS;
  const intoPeriod = sinceFirst % (cfg.repeatHours * HOUR_MS);
  if (intoPeriod < cfg.intervalMinutes * 60_000) {
    return { kind: 'remind', waitedHours, cancelInHours: cfg.cancelHours - waitedHours };
  }
  return { kind: 'none' };
}

export interface WaitingRun {
  id: number;
  htmlUrl: string;
  /** When the gated job started waiting (job created_at), else the run's created_at. */
  waitingSince: Date;
  event: string;
  title: string;
}

function hoursText(h: number): string {
  if (h >= 48) return `${Math.round(h / 24)} days`;
  return `${Math.round(h)} h`;
}

export function formatGateReminder(run: WaitingRun, action: Extract<GateAction, { kind: 'remind' }>): string {
  return [
    '[social-autopilot] Approval waiting',
    `An Announce run has waited ${hoursText(action.waitedHours)} for your approval. While it waits, every later announcement is blocked.`,
    `Approve or reject: ${run.htmlUrl}`,
    `If nobody decides, it is cancelled in about ${hoursText(Math.max(1, action.cancelInHours))} (nothing is posted) so the queue moves again.`,
  ].join('\n');
}

export function formatGateCancelled(run: WaitingRun, waitedHours: number, ok: boolean, detail?: string): string {
  return ok
    ? [
        '[social-autopilot] Unapproved announcement cancelled',
        `Run ${run.htmlUrl} waited ${hoursText(waitedHours)} with no decision, so it was cancelled. Nothing was posted.`,
        'The repo stays eligible: the next Announce picks it up again with fresh media.',
      ].join('\n')
    : [
        '[social-autopilot] Could not cancel a stale approval',
        `Run ${run.htmlUrl} has waited ${hoursText(waitedHours)}. Cancelling failed${detail ? `: ${detail}` : ''}.`,
        'Please approve or reject it by hand; until then announcements stay blocked.',
      ].join('\n');
}

type FetchFn = typeof fetch;

export interface GitHubApiOptions {
  repository: string; // owner/name
  token: string;
  fetchFn?: FetchFn;
  apiBase?: string;
}

async function gh<T>(opts: GitHubApiOptions, method: string, path: string): Promise<{ status: number; body: T | null }> {
  const res = await (opts.fetchFn ?? fetch)(`${opts.apiBase ?? 'https://api.github.com'}${path}`, {
    method,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${opts.token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'social-autopilot-gate-watch',
    },
    signal: AbortSignal.timeout(20_000),
  });
  let body: T | null = null;
  try {
    body = (await res.json()) as T;
  } catch {
    body = null;
  }
  return { status: res.status, body };
}

interface RunsBody {
  workflow_runs?: Array<{ id: number; html_url: string; created_at: string; event: string; display_title?: string }>;
}
interface JobsBody {
  jobs?: Array<{ status: string; created_at?: string; started_at?: string }>;
}

/** Announce runs currently waiting at an approval gate, with when they started waiting. */
export async function listWaitingRuns(opts: GitHubApiOptions, workflowFile = 'announce.yml'): Promise<WaitingRun[]> {
  const runs = await gh<RunsBody>(opts, 'GET', `/repos/${opts.repository}/actions/workflows/${workflowFile}/runs?status=waiting&per_page=20`);
  if (runs.status !== 200) throw new Error(`GitHub API returned HTTP ${runs.status} listing waiting runs`);
  const out: WaitingRun[] = [];
  for (const r of runs.body?.workflow_runs ?? []) {
    let since = new Date(r.created_at);
    const jobs = await gh<JobsBody>(opts, 'GET', `/repos/${opts.repository}/actions/runs/${r.id}/jobs?per_page=50`);
    const waiting = (jobs.body?.jobs ?? []).find((j) => j.status === 'waiting');
    const ts = waiting?.created_at ?? waiting?.started_at;
    if (ts && !Number.isNaN(Date.parse(ts))) since = new Date(ts);
    out.push({ id: r.id, htmlUrl: r.html_url, waitingSince: since, event: r.event, title: r.display_title ?? '' });
  }
  return out;
}

export async function cancelRun(opts: GitHubApiOptions, runId: number): Promise<{ ok: boolean; detail?: string }> {
  const res = await gh<{ message?: string }>(opts, 'POST', `/repos/${opts.repository}/actions/runs/${runId}/cancel`);
  if (res.status === 202) return { ok: true };
  return { ok: false, detail: `HTTP ${res.status}${res.body?.message ? ` ${res.body.message}` : ''}` };
}

export interface GateWatchResult {
  runId: number;
  action: GateAction['kind'];
  cancelled?: boolean;
  message?: string;
}

/** One watchdog pass. `notify` sends Telegram; in dry run nothing is cancelled or sent. */
export async function runGateWatch(args: {
  api: GitHubApiOptions;
  now?: Date;
  cfg?: GateWatchConfig;
  dryRun?: boolean;
  notify: (text: string) => Promise<unknown>;
  logger?: (msg: string) => void;
}): Promise<GateWatchResult[]> {
  const now = args.now ?? new Date();
  const cfg = args.cfg ?? loadGateWatchConfig();
  const log = args.logger ?? ((m: string) => console.log(m));
  const results: GateWatchResult[] = [];
  for (const run of await listWaitingRuns(args.api)) {
    const action = decideGateAction(run.waitingSince, now, cfg);
    log(`[gate-watch] run ${run.id} waiting since ${run.waitingSince.toISOString()} -> ${action.kind}`);
    if (action.kind === 'remind') {
      const message = formatGateReminder(run, action);
      if (!args.dryRun) await args.notify(message);
      results.push({ runId: run.id, action: 'remind', message });
    } else if (action.kind === 'cancel') {
      if (args.dryRun) {
        results.push({ runId: run.id, action: 'cancel', cancelled: false, message: `[DRY_RUN] would cancel ${run.htmlUrl}` });
        continue;
      }
      const c = await cancelRun(args.api, run.id);
      const message = formatGateCancelled(run, action.waitedHours, c.ok, c.detail);
      await args.notify(message);
      results.push({ runId: run.id, action: 'cancel', cancelled: c.ok, message });
    } else {
      results.push({ runId: run.id, action: 'none' });
    }
  }
  return results;
}
