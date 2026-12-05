import { getGitHubToken, isDryRun, loadDotEnv } from '../env.js';
import {
  debugMetaToken,
  DEFAULT_META_WARN_DAYS,
  ensureMetaTokenIssue,
  evaluateMetaDebugToken,
  formatMetaReadinessReport,
  inspectMetaPublishingSetup,
} from '../meta-token-check.js';
import { getMetaGraphVersion } from '../platforms/meta-shared.js';

async function main(): Promise<void> {
  loadDotEnv();

  const pageToken = process.env.META_PAGE_TOKEN?.trim();
  const appId = process.env.META_APP_ID?.trim();
  const appSecret = process.env.META_APP_SECRET?.trim();
  const version = getMetaGraphVersion();
  const dryRun = isDryRun();

  const warnDaysRaw = Number(process.env.META_EXPIRY_WARN_DAYS || DEFAULT_META_WARN_DAYS);
  const warnDays = Number.isFinite(warnDaysRaw) && warnDaysRaw > 0 ? warnDaysRaw : DEFAULT_META_WARN_DAYS;

  if (!pageToken || !appId || !appSecret) {
    console.log(
      'META_PAGE_TOKEN, META_APP_ID, or META_APP_SECRET is not configured; skipping Meta /debug_token check.',
    );
    return;
  }

  const debugData = await debugMetaToken({
    pageToken,
    appId,
    appSecret,
    version,
  });

  const evaluation = evaluateMetaDebugToken(debugData, new Date(), warnDays);
  console.log(`Meta token status: ${evaluation.status} — ${evaluation.reason}`);

  // Read-only Instagram readiness: permission names, account link and quota numbers only
  // (Actions logs of this public repo are public: never print ids or tokens).
  const pageId = process.env.META_PAGE_ID?.trim();
  const igUserId = process.env.META_IG_USER_ID?.trim();
  if (debugData.is_valid && pageId && igUserId) {
    const setup = await inspectMetaPublishingSetup({ pageToken, pageId, igUserId, version });
    for (const line of formatMetaReadinessReport(debugData.scopes ?? [], setup)) {
      console.log(line);
    }
    if (setup.linkStatus === 'not-linked' || setup.linkStatus === 'linked-to-different-account') {
      console.log('::warning::Instagram account is not linked to the Page as configured; Instagram posts will fail.');
    }
  } else if (debugData.is_valid) {
    console.log('META_PAGE_ID or META_IG_USER_ID not set; skipping Instagram link and quota check.');
  }

  if (!evaluation.shouldAlert) {
    return;
  }

  const repository = process.env.GITHUB_REPOSITORY?.trim();
  const githubToken = getGitHubToken();

  if (dryRun || !repository || !githubToken) {
    console.log(
      `[${dryRun ? 'DRY_RUN' : 'LOCAL'}] Would open GitHub Issue:\nTitle: ${evaluation.issueTitle}\n\n${evaluation.issueBody}`,
    );
    return;
  }

  const result = await ensureMetaTokenIssue({
    repository,
    githubToken,
    evaluation,
    dryRun,
  });

  if (result.action === 'already-open') {
    console.log(
      `An open Meta token alert issue already exists (#${result.issueNumber}): ${result.issueUrl}`,
    );
  } else if (result.action === 'created') {
    console.log(`Opened Meta token alert issue (#${result.issueNumber}): ${result.issueUrl}`);
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Meta token health check failed: ${message}`);
  process.exitCode = 1;
});
