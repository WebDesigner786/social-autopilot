import { getGitHubToken, isDryRun, loadDotEnv } from '../env.js';
import { loadGateWatchConfig, runGateWatch } from '../gate-watch.js';
import { sendTelegramMessage } from '../notify.js';

async function main(): Promise<void> {
  loadDotEnv();
  const repository = process.env.GITHUB_REPOSITORY?.trim();
  const token = getGitHubToken();
  if (!repository || !token) {
    console.log('GITHUB_REPOSITORY or GITHUB_TOKEN is not set; skipping the gate watchdog.');
    return;
  }
  const cfg = loadGateWatchConfig();
  const dryRun = isDryRun();
  console.log(
    `Gate watchdog: remind after ${cfg.remindHours} h (then every ${cfg.repeatHours} h), cancel after ${cfg.cancelHours} h${dryRun ? ' [DRY_RUN]' : ''}.`,
  );
  const results = await runGateWatch({
    api: { repository, token },
    cfg,
    dryRun,
    notify: (text) => sendTelegramMessage(text),
  });
  if (!results.length) console.log('No Announce run is waiting at an approval gate.');
  for (const r of results) if (r.message) console.log(r.message);
  if (results.some((r) => r.action === 'cancel' && r.cancelled === false && !dryRun)) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(`Gate watchdog failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
