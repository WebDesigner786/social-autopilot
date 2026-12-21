import { getGitHubToken, getGitHubUsername, getStateFilePath, isDryRun, loadDotEnv } from '../env.js';
import { detectCandidates } from '../github.js';
import { checkLiveUrl } from '../live-url.js';
import { loadState } from '../state.js';
import { appendFile } from 'node:fs/promises';
import { formatSkipReport, skipDigestLine, type SkippedRepo } from '../skip-report.js';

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

  const skipped: SkippedRepo[] = [];
  const found = await detectCandidates({
    username,
    token,
    postedState,
    onSkip: (s) => skipped.push(s),
  });
  // Live-URL gate (same rule as Announce): a repo whose live URL does not load is not a candidate yet.
  const candidates = [];
  for (const c of found) {
    if (!c.liveUrl) {
      candidates.push(c);
      continue;
    }
    const r = await checkLiveUrl(c.liveUrl);
    if (r.ok) candidates.push(c);
    else {
      console.error(`[live-url] "${c.fullName}": ${c.liveUrl} is not loading (${r.detail}); not a candidate this run.`);
      skipped.push({ fullName: c.fullName, reasons: [`live URL ${c.liveUrl} is not loading (${r.detail ?? 'not 2xx'})`], kinds: ['url-down'] });
    }
  }

  // Informational only: why public repos were not announced. Never changes what is posted.
  const report = formatSkipReport(skipped);
  if (report) {
    console.error(skipDigestLine(skipped));
    const summaryPath = process.env.GITHUB_STEP_SUMMARY?.trim();
    if (summaryPath) await appendFile(summaryPath, `\n${report}\n`, 'utf8').catch(() => undefined);
  }

  console.error(`Detected ${candidates.length} new eligible candidate(s) for "${username}".`);
  console.log(JSON.stringify(candidates, null, 2));
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Detection failed: ${message}`);
  process.exitCode = 1;
});
