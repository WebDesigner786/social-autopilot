import type { FetchLike } from './github.js';
import { redactText } from './redact.js';

/** Logs expire after a while, so a failure issue keeps the failing step and a short redacted excerpt. */
export const LOG_EXCERPT_LINES = 40;
const MAX_LINE_CHARS = 300;

export interface FailureDetailsExtra {
  failingStep?: string;
  logExcerpt?: string[];
}

// eslint-disable-next-line no-control-regex
const ANSI_RE = /\u001b\[[0-9;]*[A-Za-z]/g;
const TIMESTAMP_PREFIX_RE = /^\d{4}-\d{2}-\d{2}T[\d:.]+Z\s?/;

/**
 * Pick LOG_EXCERPT_LINES lines from a raw job log: the lines leading up to (and including) the first
 * `##[error]` marker, or the first lines when there is no marker. Every line is redacted first
 * (env secrets and token patterns, same rules as the rest of the tool), fence-safe and length-capped.
 */
export function buildLogExcerpt(rawLog: string, env: NodeJS.ProcessEnv = process.env, maxLines = LOG_EXCERPT_LINES): string[] {
  const lines = rawLog
    .split(/\r?\n/)
    .map((l) => l.replace(ANSI_RE, '').replace(TIMESTAMP_PREFIX_RE, ''))
    .filter((l, i, all) => !(l === '' && (i === all.length - 1 || all[i - 1] === '')));
  const errorAt = lines.findIndex((l) => l.startsWith('##[error]'));
  const slice = errorAt >= 0 ? lines.slice(Math.max(0, errorAt + 1 - maxLines), errorAt + 1) : lines.slice(0, maxLines);
  return slice.map((l) => {
    const safe = redactText(l, env).replace(/```/g, "'''");
    return safe.length > MAX_LINE_CHARS ? `${safe.slice(0, MAX_LINE_CHARS)}...` : safe;
  });
}

interface JobsResponse {
  jobs?: Array<{ id?: number; name?: string; conclusion?: string | null; steps?: Array<{ name?: string; conclusion?: string | null }> }>;
}

/**
 * Best effort and read-only: finds the failing step and a log excerpt through the Actions API.
 * Never throws; returns {} when the token cannot read Actions or the log is already gone.
 */
export async function fetchFailureDetails(o: {
  repository: string;
  runId: string;
  token: string;
  failedJob?: string;
  env?: NodeJS.ProcessEnv;
  fetchFn?: FetchLike;
}): Promise<FailureDetailsExtra> {
  const env = o.env ?? process.env;
  const fetchFn = o.fetchFn ?? fetch;
  const headers = {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${o.token}`,
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'social-autopilot',
  };
  const base = `https://api.github.com/repos/${o.repository}/actions`;
  try {
    const res = await fetchFn(`${base}/runs/${encodeURIComponent(o.runId)}/jobs?per_page=50`, { headers });
    if (!res.ok) return {};
    const data = (await res.json()) as JobsResponse;
    const failed = (data.jobs ?? []).filter((j) => j.conclusion === 'failure' || (j.steps ?? []).some((s) => s.conclusion === 'failure'));
    const wanted = o.failedJob?.toLowerCase();
    const job = failed.find((j) => wanted && j.name?.toLowerCase().includes(wanted)) ?? failed[0];
    if (!job) return {};
    const step = (job.steps ?? []).find((s) => s.conclusion === 'failure');
    const out: FailureDetailsExtra = {};
    if (step?.name) out.failingStep = redactText(step.name, env);
    if (job.id) {
      const logRes = await fetchFn(`${base}/jobs/${job.id}/logs`, { headers });
      if (logRes.ok) {
        const excerpt = buildLogExcerpt(await logRes.text(), env);
        if (excerpt.length > 0) out.logExcerpt = excerpt;
      }
    }
    return out;
  } catch {
    return {};
  }
}
