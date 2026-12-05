import { getQueueFilePath, getStateFilePath, loadDotEnv } from '../env.js';
import { loadQueue, saveQueue } from '../queue.js';
import { redactErrorMessage } from '../redact.js';
import { loadSkipRepos } from '../skip-repos.js';
import { loadTestRepos, parseResetPlatforms, resetTestRepoState } from '../state-reset.js';
import { loadState, saveState } from '../state.js';

/**
 * Clears publish records for a throwaway test repo (allow-listed in brand/test-repos.json).
 * Writes only when DRY_RUN is explicitly "false"; otherwise prints the plan.
 *   DRY_RUN=false npm run state:reset-test-repo -- --repo autopilot-live-test --platforms facebook
 */
function parseArgs(argv: readonly string[]): { repo?: string; platforms?: string } {
  let repo: string | undefined;
  let platforms: string | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i]!;
    if (tok === '--repo' && argv[i + 1]) {
      repo = argv[i + 1]!.trim();
      i += 1;
    } else if (tok === '--platforms' && argv[i + 1]) {
      platforms = argv[i + 1]!.trim();
      i += 1;
    }
  }
  return {
    repo: repo || process.env.RESET_REPO?.trim() || undefined,
    platforms: platforms || process.env.RESET_PLATFORMS?.trim() || undefined,
  };
}

async function main(): Promise<void> {
  loadDotEnv();
  const { repo, platforms } = parseArgs(process.argv.slice(2));
  if (!repo) throw new Error('Missing --repo (or RESET_REPO).');
  const dryRun = process.env.DRY_RUN?.trim().toLowerCase() !== 'false';
  const statePath = getStateFilePath();
  const queuePath = getQueueFilePath();

  const result = resetTestRepoState({
    state: await loadState(statePath),
    queue: await loadQueue(queuePath),
    repo,
    platforms: parseResetPlatforms(platforms),
    testRepos: loadTestRepos(),
    skipRepos: loadSkipRepos(),
    actor: process.env.GITHUB_ACTOR?.trim()
      ? `workflow_dispatch:${process.env.GITHUB_ACTOR.trim()}`
      : 'cli:state:reset-test-repo',
    nowIso: new Date().toISOString(),
  });

  if (!dryRun && result.changes.length > 0) {
    await saveState(statePath, result.state);
    await saveQueue(queuePath, result.queue);
  }
  console.log(JSON.stringify({ dryRun, repo, written: !dryRun && result.changes.length > 0, changes: result.changes }, null, 2));
}

main().catch((error: unknown) => {
  console.error(`State reset failed: ${redactErrorMessage(error)}`);
  process.exitCode = 1;
});
