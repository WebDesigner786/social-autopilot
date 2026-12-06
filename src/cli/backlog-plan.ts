import { getPostingTimeZoneEnv, getPostingWindowLocalEnv, getQueueFilePath, getStateFilePath, loadDotEnv } from '../env.js';
import { evaluateRepoEligibility, fetchRepoReadme, fetchUserRepos, type GitHubRepo } from '../github.js';
import { checkLiveUrl } from '../live-url.js';
import { loadQueue } from '../queue.js';
import { formatLocalDateTime, parsePostingWindow, validateTimeZone } from '../schedule.js';
import { loadSkipRepos } from '../skip-repos.js';
import { loadState } from '../state.js';
import {
  backlogCandidates,
  backlogGate,
  BACKLOG_MIN_GAP_DAYS,
  BACKLOG_PER_WEEK,
  classifyRecordedRepos,
  DEFAULT_BACKLOG_FILE,
  isBacklogEnabled,
  lastBacklogQueuedMs,
  loadBacklogList,
  projectBacklogDates,
  rankBacklogCandidates,
  readmeHasScreenshots,
} from '../backlog.js';

/**
 * npm run backlog:plan: READ-ONLY dry run of Phase E1 against the real state/posted.json.
 * Prints which recorded repos were announced or never announced, which never-announced repos are
 * eligible (ranked), what brand/backlog.json approves, and the order and earliest dates they would
 * be queued at 1 per week. Never writes anything, never calls Gemini or any social platform.
 * Uses GITHUB_TOKEN when set (read-only), otherwise the unauthenticated GitHub API.
 */
async function main(): Promise<void> {
  loadDotEnv();
  const env = process.env;
  const username = env.GITHUB_USERNAME?.trim() || 'WebDesigner786';
  const token = env.GITHUB_TOKEN?.trim() || undefined;
  const nowMs = Date.now();
  const timeZone = validateTimeZone(getPostingTimeZoneEnv(env));
  const window = parsePostingWindow(getPostingWindowLocalEnv(env));
  const state = await loadState(getStateFilePath());
  const queue = await loadQueue(getQueueFilePath());
  const skip = loadSkipRepos({ env });
  const list = loadBacklogList(skip);
  const out: string[] = [];
  const p = (s = '') => out.push(s);

  p('# Phase E1 backlog plan (dry run, read-only)');
  p(`BACKLOG_ENABLED=${isBacklogEnabled(env) ? 'true' : 'false'} (flag off: nothing is ever selected or posted)`);
  p(`Rules: max ${BACKLOG_PER_WEEK} per ${BACKLOG_MIN_GAP_DAYS} days; never on a day a new repo is announced; approval gate; queued into ${window.raw} ${timeZone}; skip list always applies.`);
  p();

  const classes = classifyRecordedRepos(state, skip);
  p(`## Recorded in state/posted.json: ${Object.keys(state).length}`);
  p(`Already announced (${classes.announced.length}): ${classes.announced.join(', ') || '-'}`);
  p(`Skip-listed, never again (${classes.skipListed.length}): ${classes.skipListed.join(', ') || '-'}`);
  p(`Never announced (${classes.neverAnnounced.length}): ${classes.neverAnnounced.join(', ') || '-'}`);
  p();

  const repos = await fetchUserRepos({ username, token });
  const byName = new Map(repos.map((r) => [r.name.toLowerCase(), r]));
  type Row = { name: string; repo?: GitHubRepo; liveUrl: string | null; readme: string; pushedAt?: string | null; stars?: number; eligible: boolean; why: string };
  const rows: Row[] = [];
  for (const name of classes.neverAnnounced) {
    const repo = byName.get(name.toLowerCase());
    if (!repo) {
      rows.push({ name, liveUrl: null, readme: '', eligible: false, why: 'not in the public repo list (private, deleted or renamed)' });
      continue;
    }
    const readme = await fetchRepoReadme(username, repo.name, { token }).catch(() => '');
    const ev = evaluateRepoEligibility(repo, readme);
    const live = ev.eligible && !repo.archived && ev.liveUrl ? await checkLiveUrl(ev.liveUrl) : null;
    const eligible = ev.eligible && !repo.archived && (live === null || live.ok);
    rows.push({
      name: repo.name,
      repo,
      liveUrl: ev.liveUrl ?? null,
      readme,
      pushedAt: repo.pushed_at,
      stars: repo.stargazers_count ?? 0,
      eligible,
      why: eligible
        ? (ev.reason ?? 'eligible')
        : repo.archived
          ? 'archived'
          : live && !live.ok
            ? `live URL not loading: ${live.url} (${live.detail})`
            : (ev.rejectionReasons ?? []).join('; ') || 'not eligible',
    });
  }
  const ranked = rankBacklogCandidates(rows.filter((r) => r.eligible));
  p(`## Never announced and eligible (${ranked.length}), ranked: live URL > screenshots > recently pushed > stars`);
  ranked.forEach((r, i) =>
    p(`${String(i + 1).padStart(2)}. ${r.name.padEnd(28)} live=${r.liveUrl ? 'loads' : 'no   '} screenshots=${readmeHasScreenshots(r.readme) ? 'yes' : 'no '} pushed=${(r.pushedAt ?? '-').slice(0, 10)} stars=${r.stars ?? 0}`),
  );
  const notEligible = rows.filter((r) => !r.eligible);
  p();
  p(`## Never announced but NOT eligible (${notEligible.length})`);
  for (const r of notEligible) p(`- ${r.name}: ${r.why}`);
  p();

  const last = lastBacklogQueuedMs(state);
  const gate = backlogGate(state, nowMs, timeZone);
  p(`## Approved list (${DEFAULT_BACKLOG_FILE}): ${list.length ? list.join(', ') : 'EMPTY'}`);
  p(`Last backlog queued: ${last ? new Date(last).toISOString() : 'never'}; gate now: ${gate.allowed ? 'open' : gate.reason}`);
  const pending = new Set(queue.items.filter((i) => i.status === 'pending').map((i) => i.repo.toLowerCase()));
  const approved = backlogCandidates({ state, backlogList: list, skipRepos: skip, pendingQueueRepos: pending })
    .map((c) => rows.find((r) => r.name.toLowerCase() === c.name.toLowerCase()))
    .filter((r): r is Row => Boolean(r?.eligible));
  const showSchedule = (title: string, names: string[]) => {
    const dates = projectBacklogDates({ count: names.length, nowMs, lastBacklogMs: last, window, timeZone });
    p(title);
    names.forEach((n, i) => p(`${String(i + 1).padStart(2)}. ${formatLocalDateTime(dates[i]!, timeZone)} (earliest)  ${n}`));
  };
  p();
  if (approved.length > 0) {
    showSchedule(`## Would be queued (flag on), in this order (${approved.length}):`, approved.map((r) => r.name));
  } else {
    p('## Would be queued (flag on): NOTHING (no approved, eligible, never-announced repo in brand/backlog.json)');
    if (ranked.length > 0) {
      p();
      showSchedule(`## Proposal only: if you approved every eligible repo in ranked order (${ranked.length}):`, ranked.map((r) => r.name));
    }
  }
  p();
  p('Dates are the earliest possible: Announce selects the next one only after 7 days, it then waits for your approval, the queue');
  p('picks a slot in the window, and a day with a new-repo announcement (or a full daily cap) moves it to the next day.');
  console.log(out.join('\n'));
}

main().catch((error: unknown) => {
  console.error(`[backlog:plan] failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
