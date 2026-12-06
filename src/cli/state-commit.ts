import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { loadDotEnv } from '../env.js';
import { buildGitHubActionsRunUrl, sendTelegramMessage } from '../notify.js';
import { redactErrorMessage } from '../redact.js';
import { saveQueue, type QueueFile } from '../queue.js';
import { saveState, type PostedState } from '../state.js';
import {
  ALERTS_STATE_FILES,
  commitStateWithRetry,
  DEFAULT_STATE_FILES,
  formatStatePushFailedIssue,
  STATE_PUSH_FAILED_LABEL,
} from '../state-commit.js';

const execFileAsync = promisify(execFile);

async function git(args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { maxBuffer: 64 * 1024 * 1024 });
  return stdout;
}

async function githubApi(path: string, body: unknown): Promise<Response> {
  return fetch(`https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}${path}`, {
    method: 'POST',
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'social-autopilot',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
}

/**
 * npm run state:commit [-- --message "..."]: commits state/posted.json + state/queue.json with
 * retries and a per-record merge (see src/state-commit.ts). Used by every workflow that writes state.
 */
async function main(): Promise<void> {
  loadDotEnv();
  const argv = process.argv.slice(2);
  const msgIdx = argv.indexOf('--message');
  const message = (msgIdx >= 0 ? argv[msgIdx + 1] : undefined) ?? 'chore: update state [skip ci]';
  const ref = process.env.GITHUB_REF_NAME?.trim() || (await git(['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
  // --alerts-only: the live-URL alert ledger. A failure only means a repeated Telegram note, so it
  // warns and exits 0 (no rescue branch, no state-push-failed lock).
  const alertsOnly = argv.includes('--alerts-only');

  const outcome = await commitStateWithRetry({
    git,
    readFile: (p) => readFile(p, 'utf8'),
    writeFile: async (p, json) => {
      // Same on-disk format as every other writer.
      if (p.endsWith('queue.json')) await saveQueue(p, json as QueueFile);
      else if (p.endsWith('posted.json')) await saveState(p, json as PostedState);
      else await writeFile(p, `${JSON.stringify(json, null, 2)}\n`, 'utf8');
    },
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    log: (m) => console.log(m),
    ref,
    message,
    files: alertsOnly ? ALERTS_STATE_FILES : DEFAULT_STATE_FILES,
  });
  if (outcome.status !== 'failed') return;
  if (alertsOnly) {
    console.error(`[state:commit] WARNING: alert ledger not saved after ${outcome.attempts} attempts (a live-URL note may repeat today).`);
    return;
  }

  // Every attempt failed: rescue branch, Issue (pauses publishing), Telegram. Then fail the job.
  const runUrl = buildGitHubActionsRunUrl(process.env);
  let rescueBranch: string | undefined = `state-rescue/${process.env.GITHUB_RUN_ID ?? Date.now()}`;
  try {
    await git(['add', ...outcome.merged.keys()]);
    await git(['commit', '--quiet', '-m', `${message} (rescue)`]).catch(() => '');
    await git(['push', '--quiet', 'origin', `HEAD:refs/heads/${rescueBranch}`]);
  } catch (error) {
    console.error(`[state:commit] rescue branch push failed too: ${redactErrorMessage(error)}`);
    rescueBranch = undefined;
  }
  const issue = formatStatePushFailedIssue({ ref, runUrl, rescueBranch, changes: outcome.changes, lastError: outcome.lastError });
  if (process.env.GITHUB_REPOSITORY && process.env.GITHUB_TOKEN) {
    try {
      await githubApi('/labels', { name: STATE_PUSH_FAILED_LABEL, color: 'b60205', description: 'Publishing paused until state is restored' });
      const res = await githubApi('/issues', { title: issue.title, body: issue.body, labels: [STATE_PUSH_FAILED_LABEL] });
      console.error(`[state:commit] opened "${STATE_PUSH_FAILED_LABEL}" Issue: HTTP ${res.status}`);
    } catch (error) {
      console.error(`[state:commit] could not open the Issue: ${redactErrorMessage(error)}`);
    }
  }
  await sendTelegramMessage(
    [
      '[social-autopilot] STATE PUSH FAILED: publishing is paused',
      `Posts or queue changes from this run are not recorded on ${ref} (${outcome.attempts} attempts).`,
      ...outcome.changes.slice(0, 8),
      rescueBranch ? `Rescue branch: ${rescueBranch}` : 'Rescue: see the run artifact "state-rescue".',
      `Close the "${STATE_PUSH_FAILED_LABEL}" Issue after restoring state to resume publishing.`,
      runUrl ? `Run: ${runUrl}` : null,
    ]
      .filter((l): l is string => Boolean(l))
      .join('\n'),
  ).catch(() => undefined);
  console.error(`[state:commit] FAILED after ${outcome.attempts} attempts: ${outcome.lastError.split('\n')[0]}`);
  process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(`[state:commit] failed: ${redactErrorMessage(error)}`);
  process.exitCode = 1;
});
