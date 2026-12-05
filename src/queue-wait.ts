/**
 * "Sleep until due" for the Publish Scheduled Queue workflow.
 *
 * GitHub's scheduled triggers are best-effort: on this repo they fired 5-55 min late and many runs
 * were dropped. The queue cron now runs every 30 minutes at odd minutes, and when a pending item
 * becomes due within the next hour, the run waits in a separate job (which does NOT hold the
 * queue concurrency group, so cancel_queue_item still works meanwhile) and then processes the
 * queue from a fresh checkout. Duplicate protection is unchanged: queue processing is idempotent
 * per item and serialized by the `social-autopilot-queue` concurrency group.
 */

export const DEFAULT_QUEUE_WAIT_MAX_MINUTES = 60;
/** Small margin so the item is strictly due when processing starts. */
export const QUEUE_WAIT_MARGIN_MS = 5_000;

export interface QueueWaitItem {
  id: string;
  status: string;
  dueAt: string;
  nextRetryAt?: string;
}

export interface QueueWaitDecision {
  /** Milliseconds to sleep before processing (0 = process now). */
  waitMs: number;
  /** Item whose due time we wait for, when waitMs > 0. */
  itemId?: string;
  reason: string;
}

/** Same rule as queue processing: due when dueAt (and nextRetryAt, if set) are not in the future. */
export function effectiveDueMs(item: QueueWaitItem): number | null {
  const dueMs = Date.parse(item.dueAt);
  if (!Number.isFinite(dueMs)) return null;
  const retryMs = item.nextRetryAt ? Date.parse(item.nextRetryAt) : Number.NaN;
  return Number.isFinite(retryMs) ? Math.max(dueMs, retryMs) : dueMs;
}

export function computeQueueWait(
  items: readonly QueueWaitItem[],
  nowMs: number,
  maxWaitMs: number = DEFAULT_QUEUE_WAIT_MAX_MINUTES * 60_000,
): QueueWaitDecision {
  const pending = items
    .filter((i) => i.status === 'pending')
    .map((i) => ({ item: i, due: effectiveDueMs(i) }))
    .filter((x): x is { item: QueueWaitItem; due: number } => x.due !== null);

  if (pending.length === 0) return { waitMs: 0, reason: 'no pending items' };

  const alreadyDue = pending.filter((x) => x.due <= nowMs);
  if (alreadyDue.length > 0) {
    return { waitMs: 0, reason: `${alreadyDue.length} item(s) already due; processing now` };
  }

  const next = pending.reduce((a, b) => (b.due < a.due ? b : a));
  const untilDue = next.due - nowMs;
  if (untilDue > maxWaitMs) {
    return {
      waitMs: 0,
      reason: `next item ${next.item.id} is due in ${Math.round(untilDue / 60_000)} min (beyond the ${Math.round(maxWaitMs / 60_000)}-min wait window); a later run will handle it`,
    };
  }
  return {
    waitMs: untilDue + QUEUE_WAIT_MARGIN_MS,
    itemId: next.item.id,
    reason: `waiting ${Math.ceil((untilDue + QUEUE_WAIT_MARGIN_MS) / 1000)}s until ${next.item.id} is due (${new Date(next.due).toISOString()})`,
  };
}
