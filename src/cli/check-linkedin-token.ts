import { getGitHubToken, isDryRun, loadDotEnv } from '../env.js';
import {
  DEFAULT_EXPIRY_WARN_DAYS,
  ensureLinkedInExpiryIssue,
  evaluateTokenExpiry,
} from '../token-expiry.js';

async function main(): Promise<void> {
  loadDotEnv();

  const expiresIso = process.env.LINKEDIN_TOKEN_EXPIRES;
  const warnDaysRaw = Number(process.env.LINKEDIN_EXPIRY_WARN_DAYS || DEFAULT_EXPIRY_WARN_DAYS);
  const warnDays = Number.isFinite(warnDaysRaw) && warnDaysRaw > 0 ? warnDaysRaw : DEFAULT_EXPIRY_WARN_DAYS;
  const dryRun = isDryRun();

  const evaluation = evaluateTokenExpiry(expiresIso, new Date(), warnDays);

  if (evaluation.status === 'missing') {
    console.log('LINKEDIN_TOKEN_EXPIRES is not set; skipping LinkedIn token expiry check.');
    return;
  }

  console.log(
    `LinkedIn token status: ${evaluation.status}` +
      (evaluation.expiresAt ? ` (expiresAt=${evaluation.expiresAt}, daysRemaining=${evaluation.daysRemaining})` : ''),
  );

  if (!evaluation.shouldAlert) {
    console.log(`Token has more than ${warnDays} day(s) remaining. No reminder issue needed.`);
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

  const result = await ensureLinkedInExpiryIssue({
    repository,
    githubToken,
    evaluation,
    dryRun,
  });

  if (result.action === 'already-open') {
    console.log(
      `An open LinkedIn token expiry reminder issue already exists (#${result.issueNumber}): ${result.issueUrl}`,
    );
  } else if (result.action === 'created') {
    console.log(
      `Opened LinkedIn token expiry reminder issue (#${result.issueNumber}): ${result.issueUrl}`,
    );
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`LinkedIn token expiry check failed: ${message}`);
  process.exitCode = 1;
});
