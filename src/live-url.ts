/**
 * Live-URL gate: a repo is announced only when its live URL actually loads (HTTP 2xx).
 *
 * Used by Announce (new repo, forced repo, backlog repo), detect and backlog:plan. A repo whose
 * URL does not load is skipped and NOT recorded in state/posted.json, so the next run checks it
 * again. One Telegram note per repo per local day; the dedupe ledger is state/alerts.json
 * (saved by the Announce prepare job with `state:commit --alerts-only`; losing it only means a
 * repeated note, never a post).
 */
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const LIVE_URL_TIMEOUT_MS = 15_000;
export const LIVE_URL_ATTEMPTS = 3; // 1 try + 2 retries
export const LIVE_URL_BACKOFF_MS = [2_000, 5_000];

export interface LiveUrlResult {
  ok: boolean;
  url: string;
  attempts: number;
  /** Last HTTP status, if any response arrived. */
  status?: number;
  /** Short human reason when not ok (status or network error). */
  detail?: string;
}

export type LiveUrlChecker = (url: string) => Promise<LiveUrlResult>;

export async function checkLiveUrl(
  url: string,
  options: {
    fetchFn?: typeof fetch;
    timeoutMs?: number;
    attempts?: number;
    backoffMs?: readonly number[];
    sleep?: (ms: number) => Promise<void>;
    /** Which final HTTP statuses count as loading (default: any 2xx). */
    acceptStatus?: (status: number) => boolean;
  } = {},
): Promise<LiveUrlResult> {
  const accept = options.acceptStatus ?? ((s: number) => s >= 200 && s < 300);
  const fetchFn = options.fetchFn ?? fetch;
  const attempts = Math.max(1, options.attempts ?? LIVE_URL_ATTEMPTS);
  const backoff = options.backoffMs ?? LIVE_URL_BACKOFF_MS;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let status: number | undefined;
  let detail = 'not checked';
  for (let i = 1; i <= attempts; i++) {
    try {
      const res = await fetchFn(url, {
        method: 'GET',
        redirect: 'follow',
        headers: { 'User-Agent': 'social-autopilot-link-check', Accept: 'text/html,*/*' },
        signal: AbortSignal.timeout(options.timeoutMs ?? LIVE_URL_TIMEOUT_MS),
      });
      status = res.status;
      await res.body?.cancel().catch(() => undefined);
      if (accept(res.status)) return { ok: true, url, attempts: i, status };
      const vercel = res.headers.get('x-vercel-error');
      detail = `HTTP ${res.status}${vercel ? ` (${vercel})` : ''}`;
    } catch (error) {
      status = undefined;
      const name = error instanceof Error ? error.name : '';
      detail = name === 'TimeoutError' || name === 'AbortError' ? `timeout after ${Math.round((options.timeoutMs ?? LIVE_URL_TIMEOUT_MS) / 1000)} s` : `network error: ${error instanceof Error ? error.message : String(error)}`;
    }
    if (i < attempts) await sleep(backoff[Math.min(i - 1, backoff.length - 1)] ?? 2_000);
  }
  return { ok: false, url, attempts, ...(status !== undefined ? { status } : {}), detail };
}

/** Real check unless the caller runs against mocked GitHub (tests), where URLs are assumed to load. */
export function defaultLiveUrlChecker(mockedFetch: unknown): LiveUrlChecker {
  return mockedFetch ? async (url) => ({ ok: true, url, attempts: 0 }) : (url) => checkLiveUrl(url);
}

// ---------------------------------------------------------------------------------------------
// Alert ledger: state/alerts.json = { "liveUrlNotLoading": { "<repo>": "YYYY-MM-DD" } }
// ---------------------------------------------------------------------------------------------

export interface AlertsLedger {
  liveUrlNotLoading: Record<string, string>;
}

export const DEFAULT_ALERTS_FILE = 'state/alerts.json';

export function alertsPathFor(statePath: string): string {
  return path.join(path.dirname(statePath), 'alerts.json');
}

export async function loadAlerts(file: string): Promise<AlertsLedger> {
  if (!existsSync(file)) return { liveUrlNotLoading: {} };
  try {
    const raw = JSON.parse(await readFile(file, 'utf8')) as Partial<AlertsLedger>;
    const map = raw && typeof raw.liveUrlNotLoading === 'object' && raw.liveUrlNotLoading ? raw.liveUrlNotLoading : {};
    return { liveUrlNotLoading: Object.fromEntries(Object.entries(map).filter(([, v]) => typeof v === 'string')) };
  } catch {
    return { liveUrlNotLoading: {} };
  }
}

export async function saveAlerts(file: string, ledger: AlertsLedger): Promise<void> {
  const sorted = Object.fromEntries(Object.entries(ledger.liveUrlNotLoading).sort(([a], [b]) => a.localeCompare(b)));
  await writeFile(file, `${JSON.stringify({ liveUrlNotLoading: sorted }, null, 2)}\n`, 'utf8');
}

/** True (and the ledger is updated) when this repo has not been alerted on this local day yet. */
export function claimDailyAlert(ledger: AlertsLedger, repoName: string, dateKey: string): boolean {
  const key = repoName.toLowerCase();
  if (ledger.liveUrlNotLoading[key] === dateKey) return false;
  ledger.liveUrlNotLoading[key] = dateKey;
  return true;
}

export function formatLiveUrlNotLoadingMessage(o: { fullName: string; result: LiveUrlResult; runUrl?: string | null }): string {
  return [
    `[social-autopilot] not announced: live URL not loading`,
    `Repo: ${o.fullName}`,
    `URL: ${o.result.url}`,
    `Result: ${o.result.detail ?? 'not 2xx'} (${o.result.attempts} attempt(s))`,
    'Nothing was posted and it is not marked as announced; every Announce run checks it again (this note: once per day).',
    'Fix: make the site load, or correct the repo Website field (or add the GitHub topic `announce` to post it with the repo link instead).',
    o.runUrl ? `Run: ${o.runUrl}` : null,
  ]
    .filter((l): l is string => Boolean(l))
    .join('\n');
}
