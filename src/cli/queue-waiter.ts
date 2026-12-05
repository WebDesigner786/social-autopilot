import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { isDryRun, loadDotEnv } from '../env.js';
import { buildGitHubActionsRunUrl, sendTelegramMessage } from '../notify.js';
import { queueFileSchema } from '../queue.js';
import {
  dispatchGitHubWorkflow,
  fetchLatestWorkflowRunStartMs,
  parseAlertedIds,
  QUEUE_WORKFLOW_FILE,
  runQueueWaiter,
  type WaiterItem,
} from '../queue-waiter.js';
import { redactErrorMessage } from '../redact.js';

const execFileAsync = promisify(execFile);

/**
 * npm run queue:waiter: the long-running loop of .github/workflows/queue-waiter.yml.
 * Reads state/queue.json from origin on every poll (never from the stale checkout), never writes.
 */
async function main(): Promise<void> {
  loadDotEnv();
  const repository = process.env.GITHUB_REPOSITORY?.trim();
  const token = process.env.GITHUB_TOKEN?.trim();
  const ref = process.env.GITHUB_REF_NAME?.trim() || 'main';
  if (!repository || !token) throw new Error('GITHUB_REPOSITORY and GITHUB_TOKEN are required.');
  const queuePath = process.env.QUEUE_FILE?.trim() || 'state/queue.json';

  const readQueueItems = async (): Promise<WaiterItem[]> => {
    await execFileAsync('git', ['fetch', '--quiet', '--depth=1', 'origin', ref]);
    const { stdout } = await execFileAsync('git', ['show', `FETCH_HEAD:${queuePath}`], {
      maxBuffer: 32 * 1024 * 1024,
    });
    return queueFileSchema.parse(JSON.parse(stdout)).items;
  };

  const outcome = await runQueueWaiter({
    readQueueItems,
    lastQueueRunStartedMs: () =>
      fetchLatestWorkflowRunStartMs({ repository, token, workflowFile: QUEUE_WORKFLOW_FILE, branch: ref }),
    dispatchWorkflow: (workflowFile, inputs) =>
      dispatchGitHubWorkflow({ repository, token, workflowFile, ref, inputs }),
    notify: async (text) => {
      await sendTelegramMessage(text);
    },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => Date.now(),
    log: (m) => console.log(m),
    alerted: parseAlertedIds(process.env.QUEUE_WAITER_ALERTED),
    dryRun: isDryRun(),
    rehearsal: process.env.WAITER_REHEARSAL?.trim().toLowerCase() === 'true',
    runUrl: buildGitHubActionsRunUrl(process.env),
  });
  console.log(`[queue-waiter] finished after ${outcome.iterations} poll(s): ${outcome.step.kind}`);
}

main().catch((error: unknown) => {
  console.error(`[queue-waiter] failed: ${redactErrorMessage(error)}`);
  process.exitCode = 1;
});
