import { getQueueFilePath, isDryRun, loadDotEnv } from '../env.js';
import { loadQueue } from '../queue.js';
import { dispatchGitHubWorkflow, WAITER_WORKFLOW_FILE } from '../queue-waiter.js';
import { redactErrorMessage } from '../redact.js';

/**
 * npm run queue:kick-waiter: starts queue-waiter.yml when state/queue.json has pending items.
 * Called at the end of every queue run and after Announce schedules wave-2 items. Never fails the
 * calling job: the queue cron remains the backup.
 */
async function main(): Promise<void> {
  loadDotEnv();
  const queue = await loadQueue(getQueueFilePath());
  const pending = queue.items.filter((i) => i.status === 'pending');
  if (pending.length === 0) {
    console.log('[queue:kick-waiter] no pending queue items; waiter not started.');
    return;
  }
  const repository = process.env.GITHUB_REPOSITORY?.trim();
  const token = process.env.GITHUB_TOKEN?.trim();
  const rehearsal = process.env.WAITER_REHEARSAL?.trim().toLowerCase() === 'true';
  if ((isDryRun() && !rehearsal) || !repository || !token) {
    console.log(`[queue:kick-waiter] would start ${WAITER_WORKFLOW_FILE} for ${pending.length} pending item(s) (dry run or no token).`);
    return;
  }
  await dispatchGitHubWorkflow({
    repository,
    token,
    workflowFile: WAITER_WORKFLOW_FILE,
    ref: process.env.GITHUB_REF_NAME?.trim() || 'main',
    inputs: rehearsal ? { alerted: '', rehearsal: 'true' } : { alerted: '' },
  });
  console.log(
    `[queue:kick-waiter] started ${WAITER_WORKFLOW_FILE}${rehearsal ? ' (rehearsal)' : ''} for ${pending.length} pending item(s).`,
  );
}

main().catch((error: unknown) => {
  console.error(`[queue:kick-waiter] could not start the waiter (cron backup still applies): ${redactErrorMessage(error)}`);
});
