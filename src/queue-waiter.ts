/**
 * Queue waiter (2026-12-06): makes wave-2 publishing independent of GitHub's scheduled triggers,
 * which delivered ~10% of queue cron runs on this repo, hours late.
 *
 * `.github/workflows/queue-waiter.yml` runs this loop with GITHUB_TOKEN (no new secrets):
 *   - every poll it re-reads state/queue.json from origin (so cancellations and new items are seen),
 *   - sends a one-time Telegram alert for any item more than 45 min past due,
 *   - when an item becomes due that no queue run has seen yet, it dispatches queue.yml (which keeps
 *     every guard: kill switch, concurrency group, duplicate checks, posting window, daily cap),
 *   - otherwise it sleeps until the next item is due, and re-dispatches itself before the ~5h30
 *     job budget runs out.
 * It is started by every queue run and by Announce when it schedules wave-2 items; the queue cron
 * stays as a backup. It never writes state and never posts anything itself.
 */
import { effectiveDueMs } from './queue-wait.js';

export const OVERDUE_ALERT_MINUTES = 45;
export const WAITER_MAX_JOB_MINUTES = 330; // 5h30; the job timeout is 345 min
export const WAITER_POLL_MS = 5 * 60_000;
export const WAITER_DUE_MARGIN_MS = 5_000;

export interface WaiterItem {
  id: string;
  repo: string;
  platform: string;
  language: string;
  status: string;
  dueAt: string;
  nextRetryAt?: string;
  overdueAlertedAt?: string;
}

export type WaiterStep =
  | { kind: 'exit'; reason: string }
  | { kind: 'dispatch-queue'; itemIds: string[]; reason: string }
  | { kind: 'sleep'; ms: number; nextItemId: string; reason: string }
  | { kind: 'redispatch-self'; reason: string };

export interface WaiterStepInput {
  items: readonly WaiterItem[];
  nowMs: number;
  /** Start of the newest queue.yml run (any status), or null when none is known. */
  lastQueueRunStartedMs: number | null;
  jobStartedMs: number;
  maxJobMs?: number;
  pollMs?: number;
}

function pendingWithDue(items: readonly WaiterItem[]): Array<{ item: WaiterItem; due: number }> {
  return items
    .filter((i) => i.status === 'pending')
    .map((i) => ({ item: i, due: effectiveDueMs(i) }))
    .filter((x): x is { item: WaiterItem; due: number } => x.due !== null);
}

export function decideWaiterStep(input: WaiterStepInput): WaiterStep {
  const maxJobMs = input.maxJobMs ?? WAITER_MAX_JOB_MINUTES * 60_000;
  const pollMs = input.pollMs ?? WAITER_POLL_MS;
  const pending = pendingWithDue(input.items);
  if (pending.length === 0) return { kind: 'exit', reason: 'no pending queue items' };

  // Due items that no queue run has had a chance to process yet. Items that were already due when
  // the latest queue run started were seen by it and left pending on purpose (platform disabled,
  // blocked, ...): re-dispatching for them would loop, so they are left to the overdue alert.
  const unseenDue = pending.filter(
    (x) => x.due <= input.nowMs && (input.lastQueueRunStartedMs === null || x.due > input.lastQueueRunStartedMs),
  );
  if (unseenDue.length > 0) {
    return {
      kind: 'dispatch-queue',
      itemIds: unseenDue.map((x) => x.item.id),
      reason: `${unseenDue.length} item(s) due and not yet seen by a queue run: ${unseenDue.map((x) => x.item.id).join(', ')}`,
    };
  }

  const future = pending.filter((x) => x.due > input.nowMs);
  if (future.length === 0) {
    return {
      kind: 'exit',
      reason: 'only items that a queue run already saw remain pending (left to the overdue alert and the cron backup)',
    };
  }
  const next = future.reduce((a, b) => (b.due < a.due ? b : a));
  const sleepMs = Math.min(pollMs, next.due - input.nowMs + WAITER_DUE_MARGIN_MS);
  const elapsed = input.nowMs - input.jobStartedMs;
  if (elapsed + sleepMs > maxJobMs) {
    return {
      kind: 'redispatch-self',
      reason: `job budget (${Math.round(maxJobMs / 60_000)} min) reached; next item ${next.item.id} is due ${new Date(next.due).toISOString()}`,
    };
  }
  return {
    kind: 'sleep',
    ms: sleepMs,
    nextItemId: next.item.id,
    reason: `next item ${next.item.id} due ${new Date(next.due).toISOString()} (in ${Math.ceil((next.due - input.nowMs) / 60_000)} min); sleeping ${Math.round(sleepMs / 1000)}s`,
  };
}

/** Pending items more than `thresholdMinutes` past due that have not been alerted yet. */
export function findOverdueItems(
  items: readonly WaiterItem[],
  nowMs: number,
  alreadyAlerted: ReadonlySet<string> = new Set(),
  thresholdMinutes: number = OVERDUE_ALERT_MINUTES,
): Array<{ item: WaiterItem; minutesLate: number }> {
  return pendingWithDue(items)
    .filter((x) => !x.item.overdueAlertedAt && !alreadyAlerted.has(x.item.id))
    .map((x) => ({ item: x.item, minutesLate: Math.floor((nowMs - x.due) / 60_000) }))
    .filter((x) => x.minutesLate > thresholdMinutes);
}

export function formatQueueOverdueMessage(
  item: Pick<WaiterItem, 'id' | 'repo' | 'platform' | 'language' | 'dueAt'>,
  minutesLate: number,
  runUrl?: string,
): string {
  return [
    `[social-autopilot] Queue item overdue: ${item.platform}:${item.language} for ${item.repo}`,
    `"${item.id}" was due ${item.dueAt} and is ${minutesLate} min late (alert threshold ${OVERDUE_ALERT_MINUTES} min).`,
    'Scheduled runs are late or the item is blocked. Check the run below; to publish now, dispatch "Publish Scheduled Queue" once.',
    runUrl ? `Run: ${runUrl}` : null,
  ]
    .filter((l): l is string => Boolean(l))
    .join('\n');
}

export function parseAlertedIds(raw: string | undefined): Set<string> {
  return new Set(
    (raw ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );
}

export interface QueueWaiterDeps {
  readQueueItems: () => Promise<WaiterItem[]>;
  lastQueueRunStartedMs: () => Promise<number | null>;
  dispatchWorkflow: (workflowFile: string, inputs: Record<string, string>) => Promise<void>;
  notify: (text: string) => Promise<void>;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  log: (message: string) => void;
  alerted: Set<string>;
  dryRun: boolean;
  /**
   * Rehearsal (end-to-end test on a throwaway branch): the loop really sleeps and dispatches, but
   * alerts are only logged and the queue run it starts is a dry run (no posting, no platform calls).
   */
  rehearsal?: boolean;
  runUrl?: string;
  maxJobMs?: number;
  pollMs?: number;
  /** Safety cap on loop iterations (tests). */
  maxIterations?: number;
}

export interface QueueWaiterOutcome {
  step: WaiterStep;
  alerted: string[];
  iterations: number;
}

export const QUEUE_WORKFLOW_FILE = 'queue.yml';
export const WAITER_WORKFLOW_FILE = 'queue-waiter.yml';

export async function runQueueWaiter(deps: QueueWaiterDeps): Promise<QueueWaiterOutcome> {
  const jobStartedMs = deps.now();
  const maxIterations = deps.maxIterations ?? 1000;
  let iterations = 0;
  for (;;) {
    iterations += 1;
    const items = await deps.readQueueItems();
    const nowMs = deps.now();

    for (const { item, minutesLate } of findOverdueItems(items, nowMs, deps.alerted)) {
      deps.alerted.add(item.id);
      const text = formatQueueOverdueMessage(item, minutesLate, deps.runUrl);
      if (deps.dryRun) deps.log(`[DRY_RUN][queue-waiter] Would send overdue alert: ${text}`);
      else if (deps.rehearsal) deps.log(`[REHEARSAL][queue-waiter] Would send overdue alert: ${text}`);
      else await deps.notify(text);
    }

    const step = decideWaiterStep({
      items,
      nowMs,
      lastQueueRunStartedMs: await deps.lastQueueRunStartedMs(),
      jobStartedMs,
      maxJobMs: deps.maxJobMs,
      pollMs: deps.pollMs,
    });
    deps.log(`[queue-waiter] ${step.kind}: ${step.reason}`);
    const alertedCsv = [...deps.alerted].join(',');

    if (step.kind === 'sleep') {
      if (deps.dryRun || iterations >= maxIterations) {
        return { step, alerted: [...deps.alerted], iterations };
      }
      await deps.sleep(step.ms);
      continue;
    }
    if (step.kind === 'dispatch-queue') {
      if (deps.dryRun) deps.log('[DRY_RUN][queue-waiter] Would dispatch queue.yml now.');
      else if (deps.rehearsal) {
        deps.log('[REHEARSAL][queue-waiter] Dispatching queue.yml as a dry run.');
        await deps.dispatchWorkflow(QUEUE_WORKFLOW_FILE, {
          dry_run: 'true',
          rehearse_waiter: 'true',
          overdue_alerted: alertedCsv,
        });
      } else await deps.dispatchWorkflow(QUEUE_WORKFLOW_FILE, { dry_run: 'false', overdue_alerted: alertedCsv });
    } else if (step.kind === 'redispatch-self') {
      if (deps.dryRun) deps.log('[DRY_RUN][queue-waiter] Would re-dispatch queue-waiter.yml.');
      else
        await deps.dispatchWorkflow(
          WAITER_WORKFLOW_FILE,
          deps.rehearsal ? { alerted: alertedCsv, rehearsal: 'true' } : { alerted: alertedCsv },
        );
    }
    return { step, alerted: [...deps.alerted], iterations };
  }
}

/** Minimal GitHub REST helpers for the waiter (GITHUB_TOKEN with actions: write). */
type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

function ghHeaders(token: string): Record<string, string> {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'social-autopilot',
  };
}

export async function dispatchGitHubWorkflow(options: {
  repository: string;
  token: string;
  workflowFile: string;
  ref: string;
  inputs: Record<string, string>;
  fetchFn?: FetchLike;
}): Promise<void> {
  const fetchFn = options.fetchFn ?? fetch;
  const res = await fetchFn(
    `https://api.github.com/repos/${options.repository}/actions/workflows/${options.workflowFile}/dispatches`,
    {
      method: 'POST',
      headers: { ...ghHeaders(options.token), 'Content-Type': 'application/json' },
      body: JSON.stringify({ ref: options.ref, inputs: options.inputs }),
    },
  );
  if (res.status !== 204 && !res.ok) {
    throw new Error(`Dispatching ${options.workflowFile} failed: HTTP ${res.status}`);
  }
}

export async function fetchLatestWorkflowRunStartMs(options: {
  repository: string;
  token: string;
  workflowFile: string;
  /** Only runs on this branch (the waiter's own ref), so runs on other branches never count. */
  branch?: string;
  fetchFn?: FetchLike;
}): Promise<number | null> {
  const fetchFn = options.fetchFn ?? fetch;
  const branchQuery = options.branch ? `&branch=${encodeURIComponent(options.branch)}` : '';
  const res = await fetchFn(
    `https://api.github.com/repos/${options.repository}/actions/workflows/${options.workflowFile}/runs?per_page=1${branchQuery}`,
    { headers: ghHeaders(options.token) },
  );
  if (!res.ok) throw new Error(`Listing ${options.workflowFile} runs failed: HTTP ${res.status}`);
  const body = (await res.json()) as { workflow_runs?: Array<{ created_at?: string; run_started_at?: string }> };
  const run = body.workflow_runs?.[0];
  const ms = Date.parse(run?.created_at ?? '');
  return Number.isFinite(ms) ? ms : null;
}
