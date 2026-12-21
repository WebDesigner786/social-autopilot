import { getGitHubToken, loadDotEnv } from '../env.js';
import { fetchFailureDetails } from '../failure-details.js';
import { reportWorkflowFailureIssue } from '../failure-issue.js';
import { fetchRunApprovals, formatGateRejectedMessage, isGateRejected } from '../gate-rejection.js';
import { buildGitHubActionsRunUrl, notifyFailed, sendTelegramMessage } from '../notify.js';
import { redactErrorMessage } from '../redact.js';

async function main(): Promise<void> {
  loadDotEnv();

  const repository = process.env.GITHUB_REPOSITORY?.trim();
  const githubToken = getGitHubToken();
  const workflow = process.env.GITHUB_WORKFLOW?.trim() || 'social-autopilot';
  const job = process.env.FAILED_JOB?.trim() || process.env.GITHUB_JOB?.trim() || 'workflow';
  const event = process.env.GITHUB_EVENT_NAME?.trim() || 'unknown';
  const ref = process.env.GITHUB_REF_NAME?.trim() || 'main';
  const runUrl =
    buildGitHubActionsRunUrl(process.env) ||
    (repository ? `https://github.com/${repository}/actions` : 'https://github.com');
  const summary = process.env.FAILURE_SUMMARY?.trim() || undefined;
  const timestampIso = new Date().toISOString();

  // G5: a rejected production gate is your decision, not a fault: Telegram note, no Issue.
  const runId = process.env.GITHUB_RUN_ID?.trim();
  if (job === 'publish' && repository && githubToken && runId) {
    const approvals = await fetchRunApprovals({ repository, runId, token: githubToken });
    if (approvals && isGateRejected(approvals)) {
      const rejected = approvals.find((a) => a.state.toLowerCase() === 'rejected');
      console.log('Production gate was rejected: nothing was posted; not opening an "Autopilot failed" issue.');
      await sendTelegramMessage(formatGateRejectedMessage({ workflow, runUrl, comment: rejected?.comment }));
      return;
    }
  }

  if (repository && githubToken) {
    const extra = runId
      ? await fetchFailureDetails({ repository, runId, token: githubToken, failedJob: job, env: process.env })
      : {};
    const issueResult = await reportWorkflowFailureIssue({
      repository,
      githubToken,
      details: {
        workflow,
        job,
        event,
        ref,
        runUrl,
        timestampIso,
        summary,
        ...extra,
      },
      env: process.env,
    });
    console.log(
      `${issueResult.action === 'created' ? 'Opened' : 'Updated'} "Autopilot failed" issue` +
        `${issueResult.issueNumber ? ` (#${issueResult.issueNumber})` : ''}: ${issueResult.issueUrl ?? ''}`,
    );
  } else {
    console.log(
      `Skipping GitHub Issue creation (GITHUB_REPOSITORY or GITHUB_TOKEN not set): ${workflow} / ${job} — ${runUrl}`,
    );
  }

  // Non-blocking Telegram failure notification (already redacted internally)
  await notifyFailed({
    workflow,
    job,
    reason: summary || `Workflow "${workflow}" failed in job "${job}".`,
    runUrl,
  });
}

main().catch((error: unknown) => {
  console.error(`Failure reporter error: ${redactErrorMessage(error)}`);
  process.exitCode = 1;
});
