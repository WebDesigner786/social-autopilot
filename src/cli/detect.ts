import { getGitHubToken, getGitHubUsername, getStateFilePath, isDryRun, loadDotEnv } from '../env.js';
import { detectCandidates } from '../github.js';
import { loadState } from '../state.js';

async function main(): Promise<void> {
  loadDotEnv();

  const username = getGitHubUsername();
  const token = getGitHubToken();
  const statePath = getStateFilePath();
  const dryRun = isDryRun();

  // Fail fast before hitting the GitHub API if state/posted.json has not been baselined yet.
  const postedState = await loadState(statePath);

  if (dryRun) {
    console.error(
      `[DRY_RUN] Detecting new eligible repositories for "${username}" ` +
        `(loaded ${Object.keys(postedState).length} recorded repo(s) from "${statePath}"; ` +
        `nothing will be posted and state will not be modified).`,
    );
  }

  const candidates = await detectCandidates({
    username,
    token,
    postedState,
  });

  console.error(`Detected ${candidates.length} new eligible candidate(s) for "${username}".`);
  console.log(JSON.stringify(candidates, null, 2));
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Detection failed: ${message}`);
  process.exitCode = 1;
});
