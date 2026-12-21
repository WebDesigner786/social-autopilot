import type { FetchLike } from './github.js';
import { redactText } from './redact.js';

export const FAILURE_ISSUE_TITLE = 'Autopilot failed';
const MAX_HISTORY_ENTRIES = 10;

export interface WorkflowFailureDetails {
  workflow: string;
  job: string;
  event: string;
  ref: string;
  runUrl: string;
  timestampIso: string;
  summary?: string;
  /** Name of the step that failed (from the Actions API; best effort). */
  failingStep?: string;
  /** Redacted log lines around the first error; logs expire, the issue keeps them. */
  logExcerpt?: string[];
}

export interface ReportFailureIssueOptions {
  repository: string;
  githubToken: string;
  details: WorkflowFailureDetails;
  env?: NodeJS.ProcessEnv;
  fetchFn?: FetchLike;
}

export interface ReportFailureIssueResult {
  action: 'created' | 'updated';
  issueNumber?: number;
  issueUrl?: string;
}

function buildFailureEntryLine(details: WorkflowFailureDetails, env: NodeJS.ProcessEnv): string {
  const safeWorkflow = redactText(details.workflow, env);
  const safeJob = redactText(details.job, env);
  const safeEvent = redactText(details.event, env);
  const safeRef = redactText(details.ref, env);
  const safeSummary = details.summary ? ` — ${redactText(details.summary, env)}` : '';
  return `- \`${details.timestampIso}\` | **${safeWorkflow}** / \`${safeJob}\` (\`${safeEvent}\` on \`${safeRef}\`) — [View run](${details.runUrl})${safeSummary}`;
}

export function buildFailureIssueBody(
  details: WorkflowFailureDetails,
  existingBody: string | null,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const newEntry = buildFailureEntryLine(details, env);

  const priorEntries: string[] = [];
  if (existingBody) {
    for (const line of existingBody.split(/\r?\n/)) {
      if (line.startsWith('- `') && line.includes('[View run](')) {
        priorEntries.push(line);
      }
    }
  }

  const dedupedHistory = [
    newEntry,
    ...priorEntries.filter((line) => !line.includes(details.runUrl)),
  ].slice(0, MAX_HISTORY_ENTRIES);

  const safeWorkflow = redactText(details.workflow, env);
  const safeJob = redactText(details.job, env);
  const safeEvent = redactText(details.event, env);
  const safeRef = redactText(details.ref, env);

  return [
    'A **social-autopilot** GitHub Actions workflow failed.',
    '',
    '### Latest Failure',
    `- **Workflow:** ${safeWorkflow}`,
    `- **Job:** \`${safeJob}\``,
    `- **Trigger:** \`${safeEvent}\` (\`${safeRef}\`)`,
    `- **Time (UTC):** \`${details.timestampIso}\``,
    `- **Workflow Run:** ${details.runUrl}`,
    details.failingStep ? `- **Failing step:** ${redactText(details.failingStep, env)}` : null,
    details.summary ? `- **Summary:** ${redactText(details.summary, env)}` : null,
    '',
    ...(details.logExcerpt && details.logExcerpt.length > 0
      ? [
          '### Log excerpt (redacted)',
          '```text',
          // Redact again here so a caller can never skip it, and keep a stray fence from closing the block.
          ...details.logExcerpt.map((l) => redactText(l, env).replace(/```/g, "'''")),
          '```',
          '',
        ]
      : []),
    '### Recent Failed Runs',
    ...dedupedHistory,
    '',
    '_Close this issue after resolving the root cause. Subsequent failures while this issue is open will update this issue in place rather than opening duplicates._',
  ]
    .filter((line): line is string => line !== null)
    .join('\n');
}

export async function reportWorkflowFailureIssue(
  options: ReportFailureIssueOptions,
): Promise<ReportFailureIssueResult> {
  const env = options.env ?? process.env;
  const fetchFn = options.fetchFn ?? fetch;
  const repoSlug = options.repository.trim();
  const [owner, repo] = repoSlug.split('/');
  if (!owner || !repo) {
    throw new Error(`Invalid GITHUB_REPOSITORY "${repoSlug}". Expected "owner/repo".`);
  }

  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${options.githubToken}`,
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'social-autopilot',
  };

  const listUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues?state=open&per_page=100`;
  const listResponse = await fetchFn(listUrl, { headers });
  if (!listResponse.ok) {
    throw new Error(
      `Failed to search open issues for "${repoSlug}" (HTTP ${listResponse.status}).`,
    );
  }

  const openIssues = (await listResponse.json()) as Array<{
    number?: number;
    title?: string;
    body?: string | null;
    html_url?: string;
    pull_request?: unknown;
  }>;

  const existing = openIssues.find(
    (issue) => !issue.pull_request && issue.title === FAILURE_ISSUE_TITLE,
  );

  const nextBody = buildFailureIssueBody(options.details, existing?.body ?? null, env);

  if (existing?.number) {
    const updateUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${existing.number}`;
    const updateResponse = await fetchFn(updateUrl, {
      method: 'PATCH',
      headers: {
        ...headers,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        title: FAILURE_ISSUE_TITLE,
        body: nextBody,
      }),
    });

    if (!updateResponse.ok) {
      throw new Error(
        `Failed to update "${FAILURE_ISSUE_TITLE}" issue #${existing.number} (HTTP ${updateResponse.status}).`,
      );
    }

    const updated = (await updateResponse.json()) as { number?: number; html_url?: string };
    return {
      action: 'updated',
      issueNumber: updated.number ?? existing.number,
      issueUrl: updated.html_url ?? existing.html_url,
    };
  }

  const createUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues`;
  const createResponse = await fetchFn(createUrl, {
    method: 'POST',
    headers: {
      ...headers,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      title: FAILURE_ISSUE_TITLE,
      body: nextBody,
    }),
  });

  if (!createResponse.ok) {
    throw new Error(
      `Failed to create "${FAILURE_ISSUE_TITLE}" issue (HTTP ${createResponse.status}).`,
    );
  }

  const created = (await createResponse.json()) as { number?: number; html_url?: string };
  return {
    action: 'created',
    issueNumber: created.number,
    issueUrl: created.html_url,
  };
}
