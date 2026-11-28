import { getGitHubToken, getGitHubUsername, getStateFilePath, isDryRun, loadDotEnv } from '../env.js';
import { fetchUserRepos } from '../github.js';
import { buildBaselineState, loadStateIfExists, saveState } from '../state.js';

async function main(): Promise<void> {
  loadDotEnv();

  const username = getGitHubUsername();
  const token = getGitHubToken();
  const statePath = getStateFilePath();
  const dryRun = isDryRun();

  const existingState = await loadStateIfExists(statePath);
  const repos = await fetchUserRepos({ username, token });
  const timestamp = new Date().toISOString();
  const result = buildBaselineState(repos, existingState, timestamp);

  if (dryRun) {
    console.error(
      `[DRY_RUN] Would write baseline state to "${statePath}" for "${username}" ` +
        `(${result.totalCount} total repo(s): ${result.addedCount} added, ${result.preservedCount} preserved).`,
    );
    console.log(JSON.stringify(result.state, null, 2));
    return;
  }

  await saveState(statePath, result.state);
  console.log(
    `Baseline saved to "${statePath}" for "${username}": ` +
      `${result.totalCount} total repo(s) recorded (${result.addedCount} added, ${result.preservedCount} preserved).`,
  );
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Baseline failed: ${message}`);
  process.exitCode = 1;
});
