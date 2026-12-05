import { appendFile } from 'node:fs/promises';
import {
  getBriefsDir,
  getQueueFilePath,
  getStateFilePath,
  isDryRun,
  loadDotEnv,
} from '../env.js';
import { processQueue } from '../queue.js';
import { redactErrorMessage } from '../redact.js';

async function main(): Promise<void> {
  loadDotEnv();
  const dryRun = isDryRun();
  const requireAutopilot = process.env.REQUIRE_AUTOPILOT_ENABLED?.trim().toLowerCase() === 'true';

  const result = await processQueue({
    queuePath: getQueueFilePath(),
    statePath: getStateFilePath(),
    briefsDir: getBriefsDir(),
    dryRun,
    requireAutopilotEnabled: requireAutopilot,
    platformDuplicateGuard: true,
  });

  const summaryPath = process.env.GITHUB_STEP_SUMMARY?.trim();
  if (summaryPath) {
    const lines = [
      '## Social Autopilot — Queue Processor Summary',
      '',
      `- **Mode:** ${dryRun ? 'DRY RUN' : 'LIVE'}`,
      `- **Pre-alerts sent:** ${result.preAlertsSent.length > 0 ? result.preAlertsSent.join(', ') : 'none'}`,
      `- **Items processed:** ${result.executions.length}`,
      '',
      ...(result.executions.length > 0
        ? [
            '| ID | Repo | Platform | Lang | Action | Detail |',
            '| --- | --- | --- | --- | --- | --- |',
            ...result.executions.map(
              (e) =>
                `| \`${e.id}\` | \`${e.repo}\` | ${e.platform} | \`${e.language}\` | \`${e.action}\` | ${e.detail} |`,
            ),
          ]
        : ['No due queue items processed in this run.']),
    ];
    await appendFile(summaryPath, `\n${lines.join('\n')}\n`, 'utf8');
  }

  console.log(JSON.stringify(result, null, 2));
  if (result.hasFailures) {
    process.exitCode = 1;
  }
}

main().catch((error: unknown) => {
  console.error(`Queue processor failed: ${redactErrorMessage(error)}`);
  process.exitCode = 1;
});
