import { getQueueFilePath, loadDotEnv } from '../env.js';
import { loadQueue } from '../queue.js';
import { computeQueueWait, DEFAULT_QUEUE_WAIT_MAX_MINUTES } from '../queue-wait.js';

/**
 * npm run queue:wait — sleeps until the next pending queue item is due when that is within
 * QUEUE_WAIT_MAX_MINUTES (default 60), so a late or early cron run still publishes on time.
 * Read-only: never writes state. Used by the `wait` job in .github/workflows/queue.yml.
 */
async function main(): Promise<void> {
  loadDotEnv();
  const raw = Number(process.env.QUEUE_WAIT_MAX_MINUTES);
  const maxMinutes = Number.isFinite(raw) && raw >= 0 ? Math.min(raw, 120) : DEFAULT_QUEUE_WAIT_MAX_MINUTES;
  const queue = await loadQueue(getQueueFilePath());
  const decision = computeQueueWait(queue.items, Date.now(), maxMinutes * 60_000);
  console.log(`[queue:wait] ${decision.reason}`);
  if (decision.waitMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, decision.waitMs));
    console.log('[queue:wait] done waiting; processing the queue from a fresh checkout next.');
  }
}

main().catch((error: unknown) => {
  // Waiting is an optimisation: never block processing because of it.
  console.error(`[queue:wait] skipped: ${(error as Error).message}`);
});
