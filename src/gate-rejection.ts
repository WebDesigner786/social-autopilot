/**
 * G5: when you reject the `production` approval gate, GitHub marks the publish job as failed.
 * That is a decision, not a fault, so the failure reporter sends a plain Telegram note
 * ("rejected, nothing posted") instead of opening an "Autopilot failed" Issue.
 */

export interface RunApproval {
  state: string;
  comment?: string | null;
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export function isGateRejected(approvals: readonly RunApproval[]): boolean {
  return approvals.some((a) => String(a.state).toLowerCase() === 'rejected');
}

export function formatGateRejectedMessage(details: {
  workflow: string;
  runUrl: string;
  comment?: string | null;
}): string {
  return [
    `[social-autopilot] Approval rejected: ${details.workflow}`,
    'The production gate was rejected, so the publish job did not run. Nothing was posted and no state changed.',
    details.comment?.trim() ? `Comment: ${details.comment.trim().slice(0, 300)}` : null,
    `Run: ${details.runUrl}`,
  ]
    .filter((line): line is string => Boolean(line))
    .join('\n');
}

/**
 * Reads the run's deployment reviews (GET /repos/{owner}/{repo}/actions/runs/{run_id}/approvals).
 * Returns null when they cannot be read, so the caller falls back to the normal failure report.
 */
export async function fetchRunApprovals(options: {
  repository: string;
  runId: string;
  token: string;
  fetchFn?: FetchLike;
}): Promise<RunApproval[] | null> {
  const fetchFn = options.fetchFn ?? fetch;
  try {
    const res = await fetchFn(
      `https://api.github.com/repos/${options.repository}/actions/runs/${encodeURIComponent(options.runId)}/approvals`,
      {
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${options.token}`,
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'social-autopilot',
        },
      },
    );
    if (!res.ok) return null;
    const body: unknown = await res.json();
    if (!Array.isArray(body)) return null;
    return body.map((a) => ({
      state: String((a as { state?: unknown }).state ?? ''),
      comment: ((a as { comment?: unknown }).comment as string | null | undefined) ?? null,
    }));
  } catch {
    return null;
  }
}
