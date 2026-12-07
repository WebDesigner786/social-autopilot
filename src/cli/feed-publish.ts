/**
 * npm run feed:publish -- --drafts drafts.json
 *
 * Decision 19: runs in the Announce publish job (after the production approval, before Wave 1 posts).
 * Writes projects/<slug>.json and the merged projects/index.json to gh-pages for each newly announced
 * draft item, then waits until media.m-abdullah.me serves exactly those bytes (sha256).
 * Never publishes for a skip-listed repo, when the kill switch is off, or in a dry run (stage only).
 * A failure is reported (Telegram) and only means the case-study link is dropped at post time if the
 * page does not load; it never blocks posting (the workflow step is continue-on-error).
 */
import { readFile } from 'node:fs/promises';
import { getMediaReadyTimeoutSeconds, isAutopilotEnabled, isDryRun, loadDotEnv } from '../env.js';
import { loadLinkStrategy } from '../link-strategy.js';
import { sendTelegramMessage, buildGitHubActionsRunUrl } from '../notify.js';
import { publishFeedToGhPages, verifyFeedFiles } from '../project-feed.js';
import { redactErrorMessage } from '../redact.js';
import { draftsFileSchema } from '../run.js';
import { isRepoSkipped, loadSkipRepos } from '../skip-repos.js';

export const FEED_SELECTION_REASONS = ['new-candidate', 'forced', 'backlog'] as const;

async function main(): Promise<void> {
  loadDotEnv();
  const argv = process.argv.slice(2);
  const at = argv.indexOf('--drafts');
  const draftsPath = at >= 0 && argv[at + 1] ? argv[at + 1]! : 'drafts.json';
  const dryRun = isDryRun();
  const strategy = loadLinkStrategy();
  if (!strategy.feed.enabled) {
    console.error('[feed] feed.enabled is false in brand/link-strategy.json; nothing to publish.');
    return;
  }
  if (!dryRun && !isAutopilotEnabled()) {
    console.error('[feed] AUTOPILOT_ENABLED is not "true"; the project feed is not published.');
    return;
  }
  const drafts = draftsFileSchema.parse(JSON.parse(await readFile(draftsPath, 'utf8')));
  const skip = loadSkipRepos();
  const projects = drafts.items
    .filter((item) => (FEED_SELECTION_REASONS as readonly string[]).includes(item.selectionReason))
    .filter((item) => {
      if (isRepoSkipped(skip, item.repo.name)) {
        console.error(`[feed] "${item.repo.name}" is skip-listed; never published.`);
        return false;
      }
      return Boolean(item.feed && item.links);
    })
    .map((item) => ({ slug: item.links!.slug, draft: item.feed!, fullName: item.repo.fullName }));
  if (projects.length === 0) {
    console.error('[feed] No newly announced project in the drafts; nothing to publish.');
    return;
  }
  const result = await publishFeedToGhPages({
    projects,
    feedBaseUrl: strategy.feed.baseUrl,
    dryRun: dryRun || drafts.dryRun,
    branch: process.env.MEDIA_GH_PAGES_BRANCH?.trim() || 'gh-pages',
  });
  console.log(JSON.stringify({ pushed: result.pushed, dryRun: result.dryRun, files: result.files }, null, 2));
  if (result.dryRun) return;

  // The project page needs <slug>.json; index.json is best effort (GitHub Pages may serve the old
  // index for a few minutes; the portfolio's project page does not depend on it).
  const timeoutMs = getMediaReadyTimeoutSeconds() * 1000;
  const projectFiles = result.files.filter((f) => !f.path.endsWith('/index.json'));
  const indexFiles = result.files.filter((f) => f.path.endsWith('/index.json'));
  const ready = await verifyFeedFiles(projectFiles, { timeoutMs, logger: (m) => console.error(m) });
  if (!ready.ok) {
    throw new Error(`project file not served after ${Math.round(ready.waitedMs / 1000)} s: ${ready.pending.map((p) => `${p.url} (${p.reason})`).join('; ')}`);
  }
  const index = await verifyFeedFiles(indexFiles, { timeoutMs: Math.min(timeoutMs, 120_000), logger: (m) => console.error(m) });
  console.error(
    `[feed] ${projectFiles.map((f) => f.url).join(', ')} live with matching sha256 after ${Math.round(ready.waitedMs / 1000)} s.` +
      (index.ok ? ' index.json matches too.' : ` index.json not updated yet (${index.pending.map((p) => p.reason).join('; ')}); the project page works without it.`),
  );
}

main().catch(async (error: unknown) => {
  const reason = redactErrorMessage(error);
  console.error(`Project feed publish failed: ${reason}`);
  await sendTelegramMessage(
    [
      '[social-autopilot] Project feed not published',
      `Reason: ${reason}`,
      'Posting continues. Each case-study link is checked just before posting and dropped if the page does not return HTTP 200 (runbook section 14).',
      ...(buildGitHubActionsRunUrl() ? [`Run: ${buildGitHubActionsRunUrl()}`] : []),
    ].join('\n'),
  );
  process.exitCode = 1;
});
