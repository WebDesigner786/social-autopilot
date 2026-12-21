import { getQueueFilePath, isDryRun, loadDotEnv } from '../env.js';
import { CANCEL_NO_INPUT_NOTICE, cancelInputsMissing, cancelQueueItems } from '../queue.js';
import { redactErrorMessage } from '../redact.js';

function parseCancelCli(argv: readonly string[]): { id?: string; repo?: string } {
  let id: string | undefined;
  let repo: string | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i]!;
    if (tok === '--id' && argv[i + 1]) {
      id = argv[i + 1]!.trim();
      i += 1;
    } else if (tok === '--repo' && argv[i + 1]) {
      repo = argv[i + 1]!.trim();
      i += 1;
    }
  }
  return {
    id: id || process.env.CANCEL_ITEM_ID?.trim() || undefined,
    repo: repo || process.env.CANCEL_REPO?.trim() || undefined,
  };
}

async function main(): Promise<void> {
  loadDotEnv();
  const { id, repo } = parseCancelCli(process.argv.slice(2));
  if (cancelInputsMissing(id, repo)) {
    console.log(`::notice::${CANCEL_NO_INPUT_NOTICE}`);
    console.log(JSON.stringify({ dryRun: isDryRun(), cancelledIds: [], notice: CANCEL_NO_INPUT_NOTICE }, null, 2));
    return;
  }
  const result = await cancelQueueItems({
    queuePath: getQueueFilePath(),
    id,
    repo,
    cancelledBy: process.env.GITHUB_ACTOR?.trim()
      ? `workflow_dispatch:${process.env.GITHUB_ACTOR.trim()}`
      : 'cli:queue:cancel',
    dryRun: isDryRun(),
  });
  console.log(JSON.stringify({ dryRun: result.dryRun, cancelledIds: result.cancelledIds }, null, 2));
}

main().catch((error: unknown) => {
  console.error(`Queue cancel failed: ${redactErrorMessage(error)}`);
  process.exitCode = 1;
});
