# social-autopilot runbook

Short, practical answers for when something needs you. Read the heading that matches your
problem and follow the steps in order. Every step happens either on github.com (repo
**WebDesigner786/social-autopilot**, tab **Actions** or **Settings**) or in a terminal opened in
the project folder.

Golden rules, always:

- Never paste a token into chat, an Issue, a commit, or a Telegram message. Tokens go only into
  GitHub secrets (and your local `.secrets.local` / `.env`, which are never committed).
- Never edit `state/posted.json` by hand. Only the workflows write it.
- Never remove `wasooli` from `brand/skip-repos.json`.
- Never force-push. Run `git pull --rebase` before every `git push`, because bots commit state.
- When unsure, **pause first** (kill switch, section 3), think later. Pausing is always safe.

---

## 1. Renewing tokens

You get a warning before a token expires:

- **LinkedIn:** the daily workflow "Check LinkedIn Token Expiry" opens a GitHub Issue (you get an
  email) 7 days before `LINKEDIN_TOKEN_EXPIRES`. LinkedIn tokens last about 60 days.
- **Meta (Facebook Page + Instagram):** the weekly workflow "Check Meta Token Health" (Mondays)
  opens an Issue when the Page token is close to expiry or invalid.
- A publish that fails with HTTP 401 or Meta error code 190 also means "token expired or revoked".

### 1a. LinkedIn

1. On your own computer, in the project folder, run `npm run auth:linkedin`.
2. A browser opens on LinkedIn. Log in as yourself and click **Allow**.
   If the browser does not open, copy the printed URL into the browser yourself.
3. The terminal prints three values: `LINKEDIN_ACCESS_TOKEN`, `LINKEDIN_PERSON_URN` and
   `LINKEDIN_TOKEN_EXPIRES`.
4. Save each one as a GitHub secret. Either:
   - github.com → repo → **Settings → Secrets and variables → Actions → Secrets** → click the
     secret name → **Update**, paste, save; or
   - in a terminal: `gh secret set LINKEDIN_ACCESS_TOKEN -R WebDesigner786/social-autopilot`
     (it asks you to paste the value; it is not shown on screen). Repeat for the other two.
5. Clear the terminal window (the token was printed there).
6. Check it: Actions → **Check LinkedIn Token Expiry** → **Run workflow**. It should go green and
   say how many days are left. Close the reminder Issue.

### 1b. Meta (Facebook Page + Instagram)

1. Run `npm run auth:meta`.
2. It tells you to open Graph API Explorer. There: pick your app (top right), choose
   **User Token**, add every permission the script lists, click **Generate Access Token**, and
   approve your Facebook Page **and** the linked Instagram account. Copy the token.
3. Paste it into the terminal when asked. The script swaps it for a long-lived token, lists your
   Pages, and asks you to pick the right one. Tokens are masked on screen.
4. It tells you which secrets to update: `META_PAGE_TOKEN` (always), and `META_PAGE_ID` /
   `META_IG_USER_ID` only if they changed. Set them the same way as in 1a step 4.
5. Check it: Actions → **Check Meta Token Health** → **Run workflow**. It must say
   `Meta token status: ok`. Close the reminder Issue.

If Instagram fails with "permission" errors after renewing, the most likely cause is that you
did not tick the Instagram account when approving in step 2. Repeat 1b.

---

## 2. What each Telegram message means

Every message starts with `[social-autopilot]`.

| Message | What it means | What to do |
| --- | --- | --- |
| **Drafts ready — approval needed** | A new repo was prepared. Cards, videos and the exact final captions are ready, and the run is waiting at the `production` gate. Long previews arrive as several numbered parts (1/2, 2/2). | Read every caption and open the video links. If all is good: Actions → the run → **Review deployments** → `production` → **Approve**. If anything is wrong: **Reject**. Nothing posts until you approve. |
| **Drafts ready (DRY RUN)** | A test run. Nothing will be posted. | Nothing. |
| **Plan B approved & scheduled** | You approved; wave 1 is posting now and wave 2 items are queued with their times. | Nothing, unless you want to cancel a wave 2 item (section 4). |
| **Published** | Posts went out. Links are in the message. | Open each link once and check the text and video. |
| **Upcoming queued post (~N min)** | A wave 2 post publishes in about N minutes. | Nothing if you are happy. To stop it, cancel it now (section 4). |
| **Queue pre-publish alert (media / token)** | Before a queued post, the media URL was not reachable or the token looked bad. | Media: wait for the next queue run, then check section 6. Token: renew it (section 1). |
| **Format fallback on <platform>** | The video post failed, so the carousel or image went out instead. The post is live, just not as a video. | Read the reason. If it was a one-off (timeout), ignore it. If it repeats, open an Issue for yourself and check the video specs. |
| **Language variant fallback** | One language's video failed to render, so that language used cards or the other video. | Check the render log (section 7). |
| **Blocked duplicate second-wave caption** | Wave 2 would have repeated wave 1's caption, so it was blocked on purpose. | Nothing. This is the safety check working. |
| **Queue cancellation** | A queued item was cancelled (by you or by a workflow). | Check that the IDs listed are the ones you meant. |
| **Failure alert** | A workflow failed. A GitHub Issue "Autopilot failed" is also opened or updated. | Go to section 7. |
| **Queue item overdue** | A queued post is more than 45 min past its time (sent once per item). Scheduled runs are late, the waiter stopped, or the item is blocked (e.g. its platform is off). | Actions → **Publish Scheduled Queue** → Run workflow (dry_run off), once. If it is still pending afterwards, read that run's summary. See section 10. |
| **Approval rejected** | You rejected the `production` gate. Nothing was posted; no Issue is opened. | Nothing. |
| **STATE PUSH FAILED: publishing is paused** | A run posted or changed queue items but could not save `state/` to GitHub after 5 tries. An Issue labelled `state-push-failed` is open, and Announce and the queue refuse to post until it is closed. | Section 11. |
| **Publish stopped: state push lock** | You approved a post while a `state-push-failed` Issue was open. Nothing was posted. | Section 11, then run Announce again. |
| **not announced: live URL not loading** | A new, forced or backlog repo's live URL did not return HTTP 2xx (3 tries, 15 s timeout each). It was skipped, not recorded, and every Announce run checks it again; this note comes at most once per repo per day (ledger `state/alerts.json`). | Make the site load, or fix the repo's Website field. Nothing else. |
| **Duplicate prevented** | Facebook or Instagram already had a post with this caption (a lost record), so it was not posted again; it is now recorded as posted. | Nothing. Check why the record was lost (a `state-push-failed` Issue?). |
| **Publish stopped by kill switch** | You approved a run while `AUTOPILOT_ENABLED` was not `true`; it stopped before posting. | Nothing. Resume (section 3) and re-run Announce if you still want the post. |
| **Video skipped: Gemini TTS unavailable** | Gemini TTS failed or is not free; that language's video is skipped and its posts use cards instead. On a quota error (HTTP 429) the message also says how long until the quota is back and that rejecting and re-dispatching after that gets the video back. | Section 9a: approve (cards) or reject and re-dispatch after the reset. |
| **Video skipped: captions out of sync** | That language's captions failed the sync check (section 13) after a full re-alignment, a sentence-by-sentence re-alignment and one new voice take, or the caption aligner could not run in the job. Its video is skipped and its posts use cards; the other language's video is never borrowed. | Approve (cards) or reject and re-dispatch Announce (costs Gemini TTS requests, section 9a). If it says the aligner could not run, check the "Install the caption aligner" step log. |
| **Case-study link dropped** | Just before a post, its case-study page (`https://www.m-abdullah.me/projects/<slug>`) did not return HTTP 200 (3 tries), so the post went out with the live/source link only. Nothing dead was posted. | Section 14: check the portfolio deploy and the "Publish the project feed" step. |
| **Project feed not published** | The publish job could not write or verify `projects/<slug>.json` on gh-pages. Posting continued; the case-study link is still checked before each post. | Section 14. Re-running is not needed for the posts; fix the cause before the next announcement. |
| **⚠️ COPY FALLBACK** (inside Drafts ready) | Gemini could not write the captions; template captions are used. | Read them carefully before approving, or Reject and retry later. |

If a message is missing entirely, Telegram may be down or the bot token was changed. Posting
still works; check the Actions tab directly.

---

## 3. The kill switch (pause everything)

The repo variable `AUTOPILOT_ENABLED` controls every scheduled run.

- **Pause:** Settings → Secrets and variables → Actions → **Variables** → `AUTOPILOT_ENABLED` →
  set to `false`. Or: `gh variable set AUTOPILOT_ENABLED -R WebDesigner786/social-autopilot --body false`
- **Resume:** set it back to `true`.

While paused, runs start and then exit cleanly with "Autopilot is paused". This covers Announce
(including retries and second waves), the queue, the queue waiter, detect, video and the token
checks. A run already **waiting for approval** also stops if you approve it while paused: the
publish step re-checks the switch and posts nothing (Telegram "Publish stopped by kill switch").
Rejecting it is still the cleaner choice. Queued wave 2 items stay queued and publish after you
resume, if still due; cancel them if you don't want that (section 4). After resuming, the queue
waiter restarts with the next queue run or Announce; to restart it at once, run **Queue Waiter**
manually.

The `production` environment must not have its own `AUTOPILOT_ENABLED` variable: it would
shadow the repo variable inside the publish job.

To stop only one platform, set its `ENABLE_<PLATFORM>` repo variable to `false` (for example
`ENABLE_INSTAGRAM=false`). Platform flags live only at repo level; do not create them in the
`production` environment.

---

## 4. Cancelling a queued post

1. Find the item ID. It is in the Telegram "Upcoming queued post" or "Plan B approved"
   message, or run `npm run queue:status` locally (after `git pull`). IDs look like
   `autopilot-live-test-linkedin-ur-w2-62af89`.
2. Actions → **cancel_queue_item** → **Run workflow**. Then either:
   - `id`: the exact ID (cancels one item), or
   - `repo`: a repo name (cancels **all** pending items for that repo).
3. Tick `dry_run` first if you want a preview of what would be cancelled.
4. Run it. You get a "Queue cancellation" Telegram message listing the cancelled IDs.

Cancelled items never publish. Already published posts are not touched; delete those on the
platform itself.

---

## 5. Resetting a test repo

Only for throwaway repos listed in `brand/test-repos.json` (empty now: `autopilot-live-test` was retired to the skip list on 2026-12-06; add a new throwaway repo there before a future live test).
Wasooli and anything in `brand/skip-repos.json` is always refused.

1. Delete the test post on the platform first (if you want to post it again).
2. Actions → **reset_test_repo_state** → **Run workflow**:
   - `repo`: `autopilot-live-test`
   - `platforms`: for example `linkedin` or `linkedin,facebook,instagram,x,youtube`
   - `dry_run`: **ticked** the first time.
3. Read the log. It lists exactly what it would remove.
4. Run again with `dry_run` unticked. A bot commit `chore: update state [skip ci]` appears.
5. Run `git pull --rebase` locally before your next push.

---

## 6. Rolling back a bad media publish

Media (cards and videos) is served from the `gh-pages` branch at `https://media.m-abdullah.me`.
Every file name has a content hash (for example `landscape.70aafa6614ab.mp4`), so a new render
never overwrites an old file.

**Bad media, not posted yet** (you saw it in the "Drafts ready" preview):

1. **Reject** the run at the approval gate. Nothing is posted.
2. Cancel any queued items for that repo (section 4).
3. Fix the cause, then re-run Announce for that repo when ready. The new files get new hashes.
4. The old files can stay; they are harmless and are pruned automatically after announcement.
   If you must remove them now: on github.com open the `gh-pages` branch, find the commit
   "chore(media): publish media for <repo> [skip ci]" that added them, and use `git revert <commit>` on a local checkout of `gh-pages`,
   then `git pull --rebase` and `git push` (never force-push).

**Bad media, already posted:**

1. Delete or edit the post on the platform. LinkedIn and Facebook keep their own copy of the
   video, so changing `gh-pages` does **not** change a live post.
2. Cancel the repo's remaining queued items (section 4) so wave 2 does not repeat the mistake.
3. Fix the cause before reposting.

---

## 7. A workflow failed — what to check

You get a "Failure alert" on Telegram and the GitHub Issue "Autopilot failed" is opened or
updated.

1. Open the run link. Find the red step and read the last 30 lines of its log.
2. Match the message:

| You see | Meaning | Fix |
| --- | --- | --- |
| `HTTP 401`, `token expired`, Meta `code=190` | Token expired or revoked | Section 1, then re-run the failed job |
| `publish` failed right after you clicked **Reject** | You rejected the run; this is expected | Close the Issue with a short note |
| `Autopilot is paused` | Kill switch is off | Nothing, or section 3 to resume |
| `HTTP 429`, `rate limit`, Meta `2207042` | Daily limit hit | Wait 24 h. Queued items retry with backoff a limited number of times, then show as `failed` in `npm run queue:status`; decide then whether to post that one by hand |
| `media URL(s) not ready` / `HTTP 404` on media.m-abdullah.me | GitHub Pages had not deployed yet | Re-run the failed job after 5 minutes |
| `Video skipped: Gemini TTS unavailable` | Gemini TTS quota/billing problem | Sections 9 and 9a. Do not enable billing |
| `TEMPLATE FALLBACK` warning | Gemini scripts failed validation 5 times; video was skipped on purpose | Nothing posts a bad video. Pin an approved script or re-run later |
| `fonts:check` / `ffmpeg` capability error | The runner's ffmpeg or fonts are broken | Re-run once; if it repeats, open an Issue for a code fix |
| `Pinned approved script ... failed validation` | A file in `brand/approved-scripts/` no longer passes the rules | Fix that file locally, run tests, push |
| `Caption zone violation` | Captions would overlap the mockup | Code fix needed; do not post |

3. Re-run: on the run page → **Re-run jobs → Re-run failed jobs**.
4. When it is fixed, close the "Autopilot failed" Issue with one line on the cause.
   Later failures reopen or update it automatically.

---

## 8. Monthly health check (15 minutes, first weekend of the month)

1. **Actions tab:** no red runs you don't understand in the last month.
2. **Tokens:** run "Check LinkedIn Token Expiry" and "Check Meta Token Health". If either has less
   than 14 days left, renew now (section 1) rather than at midnight later.
3. **Queue:** `git pull --rebase`, then `npm run queue:status`. No item should be `pending` with a
   `dueAt` in the past.
4. **Variables:** Settings → Variables. `AUTOPILOT_ENABLED=true`; only the platforms you want have
   `ENABLE_*=true`; the `production` environment has **no** `ENABLE_*` variables.
5. **Skip list:** `brand/skip-repos.json` still contains `wasooli` and `autopilot-live-test`.
6. **Gemini models:** `npm run models:check` passes. Model names change; if it fails, update the
   model variable before the next new repo.
7. **Local sanity:** `npm run typecheck` and `npm test` both pass on `main`.
8. **Keep-alive:** the "Monthly Keep-Alive" workflow ran on the 1st (it stops GitHub from disabling
   scheduled workflows after 60 days of inactivity).
9. Look at your last real post on each enabled platform: captions complete (nothing cut off),
   video plays, AI voiceover line present on video posts.

---

## 9. If Gemini TTS stops being free

Decided 2026-12-05: **never spend money.** If Gemini TTS (the voiceover) becomes paid, hits its
free quota, or is unavailable:

- The video is skipped, the post goes out with the cards/carousel instead, and you get a
  Telegram alert "Video skipped: Gemini TTS unavailable". Nothing else is needed from you.
- **Never** enable billing in Google AI Studio or Google Cloud to "fix" this, and never switch the
  TTS model variable to a paid model.
- To get videos back later: wait for the quota to reset (daily limits reset after 24 h), or check
  `npm run models:check` for a free TTS model, then re-render with the Render Project Video
  workflow.

This is implemented (2026-12-05): Announce voices published videos with Gemini TTS only
(`geminiOnlyTts` in `src/run.ts`). Any Gemini TTS failure (quota, billing, 429/403, missing
key, the per-run call cap) skips that language's video and posts cards; it never borrows the
other language's video and never uses the Edge/Piper voice. Edge/Piper remain only for local
`npm run voice` experiments.


### 9a. Gemini TTS free-tier budget

- **10 requests per day** on the free tier (`gemini-3.8-flash-tts`; Gemini's own 429 message
  says "limit: 10 requests per day on Free Tier").
- **Every video render uses at least one request per language**: an Announce with EN and UR
  uses at least 2, and so does each Render Project Video run with `--lang all`. Retries use more
  (the voice step tries up to 3 times per language), and so does every re-render or preview.
  If a language's captions fail the sync check (section 13), that language gets **one** new voice
  take: +1 request, granted once per language on top of `MAX_GEMINI_TTS_CALLS_PER_RUN` (the
  variable itself is unchanged). Worst case for EN+UR: 2 more requests.
- **The quota resets about 13:00 PKT** (midnight US Pacific; about 12:00 PKT while the US is
  on summer time). Gemini's 429 message gives the exact wait ("Please retry in 20h10m19s").
- **On an announce day, run no preview or test renders before the real Announce is dispatched.**
  Do the test renders the day before, or after the Announce has been approved and published.
  (On 2026-12-06 the test renders used up the day's quota, so the Announce got no UR video.)
- **What the pipeline does on a 429:** it skips that language's video only (it never borrows
  the other language's video and never uses another voice), posts that language's posts as
  cards/carousel, spends nothing, and sends the Telegram alert "Video skipped: Gemini TTS
  unavailable". On a 429 the alert also says how long until the quota is back (with the time
  in PKT) and that rejecting the run and re-dispatching after the reset gets the video back.
- **To get the video back:** reject the run at the approval gate (nothing is posted), wait
  until the quota is back, then dispatch Announce again (with the same `forcedRepo` if it was a
  forced run). If you approve instead, the cards are posted and the video is not
  posted later.

---

## 10. How queued posts get published on time (queue waiter)

GitHub's scheduled triggers are unreliable on this repo: in Nov–Dec 2026 the queue cron ran about
10% of its slots, often hours late (the 2026-12-05 Instagram wave-2 post was 69 min late until it was
dispatched by hand). So publishing does not depend on the cron any more:

- **Queue Waiter** (`queue-waiter.yml`) is started automatically by every Publish Scheduled Queue
  run and by Announce after it schedules wave 2. It uses the built-in `GITHUB_TOKEN` only.
- It re-reads `state/queue.json` every 5 minutes (so cancellations and new items are seen), sleeps
  until the next item is due, then starts **Publish Scheduled Queue**, which applies every guard
  (kill switch, one-at-a-time, duplicate checks, posting window, daily cap).
- One waiter runs at a time (per branch); a newer one replaces an older one. A waiter job lasts at most about
  5h30, then hands over to a fresh one.
- It never posts or changes state itself. If nothing is pending, it exits.
- The queue cron (`17,47 * * * *`) stays on as a backup.
- If any item is more than 45 minutes past due, you get one **Queue item overdue** Telegram alert
  for that item.

**Check it is alive:** Actions → **Queue Waiter**: while a wave 2 item is pending there should be one
run in progress. To start one by hand: Run workflow (leave dry_run off). `dry_run=true` only prints
what it would do.

**End-to-end rehearsal (no posting):** on a throwaway branch whose `state/queue.json` holds a test
item, run **Publish Scheduled Queue** on that branch with `dry_run=true` and `rehearse_waiter=true`.
Its kick step starts a waiter in rehearsal mode, which really sleeps and dispatches, but the queue run
it starts is a dry run and alerts are only logged. Waiters are per branch, so a rehearsal never
replaces the production waiter on `main`. Delete the branch afterwards.

**If the waiter keeps failing** (Issue "Autopilot failed", job `wait`): publish due items by running
**Publish Scheduled Queue** once by hand; posts are never duplicated.

### Fallback only: an external scheduler

Not used. If GitHub ever stops running dispatched workflows reliably as well, a free external
cron (Cloudflare Workers cron or cron-job.org) could call the GitHub API every 15 minutes to start
**Publish Scheduled Queue**. That needs a new fine-grained token limited to this one repo with
Actions read/write, stored only in that scheduler. Do this only after deciding it explicitly.

## 11. "STATE PUSH FAILED": restoring state

Every workflow saves `state/posted.json` and `state/queue.json` with `npm run state:commit`: up to 5 tries; if someone else pushed
in between, it merges record by record (a successful post or a finished queue item is never lost). Only if all 5 fail:

1. The run pushes what it recorded to a branch `state-rescue/<run id>`, keeps it as the run artifact `state-rescue`, opens an
   Issue labelled `state-push-failed` (it lists exactly which posts and queue items are missing) and sends Telegram.
2. While that Issue is open, **Announce publish and the queue post nothing** (so a post whose record was lost cannot go out twice).
   Facebook and Instagram additionally check the account for the same caption before every post; LinkedIn cannot.
3. To restore: open a pull request from `state-rescue/<run id>` into `main` and merge it (it only touches `state/`). If the rescue
   branch is missing, ask Claude Code to restore the files from the run artifact through the same `state:commit` path; never
   hand-edit `state/posted.json`.
4. Close the Issue. Publishing resumes on the next queue or Announce run. Delete the rescue branch.

## 12. Backlog posts for older repos (Phase E1, off by default)

- `npm run backlog:plan` (read-only) lists which recorded repos were announced, which never were, which of those are eligible
  (ranked: live URL, screenshots, recently pushed, stars), and the earliest dates at 1 per week.
- To use it: put the repos you approve into `brand/backlog.json` (`"repos": [...]`, in posting order) and set the repository
  variable `BACKLOG_ENABLED=true`. Skip-listed repos (wasooli, autopilot-live-test) are refused: Announce fails if one is listed.
- Announce picks a backlog repo only when there is no retry, no wave 2 due and no new repo; at most 1 per 7 days; never on a day
  a new repo was announced. You get the normal Telegram drafts message marked **BACKLOG** and approve as usual.
- Copy and narration present a backlog repo as "a project I built earlier" (also in a forced Announce preview of a repo that is
  on the list and never announced). Pinned scripts in `brand/approved-scripts/<repo>/` are used as they are.
- Approving does not post anything: both waves go into the queue inside 19:00-21:30 PKT. The queue re-checks the flag and moves a
  backlog post to the next day if a new repo was announced that day. Captions say "a project I built earlier".
- To stop: set `BACKLOG_ENABLED=false` (queued backlog items then stay pending; cancel them with **cancel_queue_item** if needed).

## 13. Caption sync (decision 18): aligner, sync check, failure ladder

**Why:** in December 2026, 12 of 14 published videos had captions off by more than the limits (worst lines 2-9 s
late or early). The old timing came from `ffmpeg silencedetect` pauses matched to sentences by count, which picks the
wrong pause even when the counts match.

**What runs now (every Announce render; `CAPTION_ALIGN` is ignored there):**
1. `tools/align.py` runs faster-whisper (`ALIGN_MODEL`, default `small`, CPU int8) on the voiceover and returns the words
   it heard with their times, plus a 10 ms loudness envelope. Code and weights are MIT-licensed.
2. `src/caption-align.ts` matches those words to the known script with a monotonic fuzzy alignment (dynamic programming,
   split/merged words allowed, Urdu script matched to Roman Urdu by consonant skeleton). Words not heard are spread
   between matched anchors over speech only, never over a pause; word starts Whisper put inside a pause move forward to
   the speech onset.
3. `src/sync-qa.ts` gates the words viewers see. In the cloud there is no reference timing, so the gate is structural:
   every word timed, times in order, every word 40 ms-2.5 s long, at least 50% of words heard by the aligner, no unheard
   stretch longer than 4 s, at most 10% of words starting inside a pause. With a reference (the acceptance test) it also
   checks median drift <= 350 ms, 95th percentile <= 600 ms and every on-screen line start <= 600 ms.
4. **Failure ladder:** gate fails -> re-align sentence by sentence (`--clips`) -> still fails -> **one** new voice take
   (+1 Gemini TTS request for that language) -> still fails -> that language's video is skipped, its posts use cards and
   Telegram says "Video skipped: captions out of sync". If the aligner cannot run at all (install failed, model missing),
   the video is skipped the same way (no new take).
5. silencedetect is never used for published timing. It stays available only for local experiments
   (`CAPTION_ALIGN=silencedetect npm run video -- ...`).

**Workflow cost:** the jobs install `faster-whisper==1.2.1` (`tools/requirements-align.txt`, pip cache) and cache the model
in `~/.cache/huggingface` (key `faster-whisper-<model>-v1`; first run downloads about 460 MB for `small`). Alignment
takes about 20-90 s per language on a 4-thread laptop (runner time not yet measured). No secrets, no paid service.

**What the cloud gate cannot do:** without a reference, the structural checks cannot measure drift directly. On the 14
recorded videos they pass the aligner (no false failures) but would also have passed 13 of the 14 silencedetect timings.
Accuracy comes from the method, which is measured offline: `npm test` (tests/caption-sync-acceptance.test.ts) and
`npm run sync:acceptance` compare the aligner against a reference on `tests/fixtures/sync/` (14 recorded voiceovers,
16 kHz Opus, scripts, recorded faster-whisper output, no TTS, no model needed).

**The reference (MMS) is offline only.** The reference times in the fixtures were made once, locally, with torchaudio's
MMS forced aligner. Its weights are CC-BY-NC 4.0 (non-commercial), so MMS is never used in a workflow, never in
`package.json` or `tools/requirements-align.txt`, and never ships (a test enforces this).

**Re-recording the fixtures after an aligner change (local, optional):**
`python tools/align.py --audio tests/fixtures/sync/<id>/audio.opus --lang en|ur --model small > tests/fixtures/sync/<id>/recognized-small.json`,
then `npm run sync:acceptance`.

## 14. Case-study links and the project feed (decision 19)

**Links in captions** (`brand/link-strategy.json`, applied to wave 1 and wave 2):

| Platform | Order |
| --- | --- |
| LinkedIn | `Case study: <case-study link>`, then `Try it live: <live app>` (UR: `Live app:`) |
| Facebook | live app first, then the case study |
| Instagram | no URL at all, only "link in bio" wording |

- Wave 2 also gets `Code on GitHub: <source>` (UR: `GitHub par code:`). Without a live app, wave 1 links the source instead.
- Case-study link: `https://www.m-abdullah.me/projects/<slug>?utm_source=<platform>&utm_medium=social&utm_campaign=<slug>&utm_content=<wave1|wave2>-<lang>`.
  Only case-study links get tracking tags; live-app and source links stay plain.
- Per-repo overrides go at the **top level** of `briefs/<repo>.json` (outside `brief`, so pinned scripts stay valid):
  `"sourceUrl"` (e.g. ab-hogi-parhai -> `https://github.com/itxmeabdullah/abhogiparhai`, because the WebDesigner786 copy is
  archived), `"linkOrder": { "linkedin": ["live", "caseStudy"] }`, `"caseStudySlug"` (e.g. nust-concordia-app ->
  `nust-concordia`, the portfolio's hand-written page). They survive a brief refresh.

**The project feed** (what makes `/projects/<slug>` exist for a new repo):
- After you approve, before Wave 1 posts, the publish job runs `npm run feed:publish`. It writes
  `projects/<slug>.json` and merges `projects/index.json` on gh-pages (served at `https://media.m-abdullah.me/projects/`),
  in the portfolio's exact schema. Index entries are merged, never lost; a re-announce keeps the first `announcedAt`.
- It then waits until GitHub Pages serves exactly those bytes (sha256), like the media check. The project file must match;
  `index.json` is best effort (the project page does not need it).
- A hand-written case study with the same slug always wins on the portfolio; the feed file is then only a backup.
- It never runs for a skip-listed repo, never when `AUTOPILOT_ENABLED` is not `true`, and only stages in a dry run.
- When retention pruning removes a repo's media, the dead video/card links are also removed from its project file
  (the page stays).
- The step is `continue-on-error`: a failure sends "Project feed not published" and posting goes on.

**The 200 fail-safe:** just before every post (wave 1 in Announce, wave 2 in the queue), a caption's case-study link is
fetched (3 tries, 10 s and 20 s apart, only HTTP 200 counts). If it fails, that link line is removed and the post goes out
with the live/source link only, plus the Telegram note "Case-study link dropped". A dead link is never posted.

**The drafts message** shows "Links (exact, in caption order)" for every wave-1 and wave-2 post and the case-study state:
"returns HTTP 200 now", "will exist after approval (feed page)" (a new repo; its page appears after `feed:publish`), or
"NOT loading" (it will be dropped unless it loads by posting time).

**If links keep being dropped:** open the case-study URL yourself. A 404 for a new repo means the portfolio deployment does
not read the feed yet (the portfolio's project-feed change must be deployed), or the "Publish the project feed" step failed
(read its log). The portfolio caches a missing page for about 60 s, so a check right after publishing can still see 404;
the 3 tries cover about 30 s.

## 15. Stale approvals: the gate watchdog (decision 20)
**Why:** an Announce run waiting at the `production` gate holds the `social-autopilot-announce` concurrency group. Every
later Announce sits "pending" and GitHub replaces older pending runs, so a forgotten approval blocks all announcements
(2026-12-08 to 2026-12-10: run 48113425715 waited two days; scheduled runs 48118295618 and 48217729053 were cancelled
by GitHub while pending).

**What runs:** `.github/workflows/gate-watch.yml`, hourly at :23 and on dispatch (dispatch defaults to dry run),
`npm run gate:watch` (`src/gate-watch.ts`). Permissions: `actions: write` (cancel) and `issues: write` (failure report);
no platform secrets, no environment. It runs even when `AUTOPILOT_ENABLED` is off, because it never posts.
- After `GATE_REMIND_HOURS` (default 6) of waiting, and then every `GATE_REPEAT_HOURS` (12): Telegram
  "[social-autopilot] Approval waiting" with the run link.
- After `GATE_CANCEL_HOURS` (72): the run is cancelled (nothing is posted) and Telegram says
  "Unapproved announcement cancelled". The repo stays eligible; the next Announce renders fresh media.
- If cancelling fails: Telegram "Could not cancel a stale approval" and the job fails (failure report).
- Waiting time is measured from the gated job's `created_at`, not the run start.
- It never approves or rejects a deployment (a test checks that it calls no review endpoint).

**Tune:** repo variables `GATE_REMIND_HOURS`, `GATE_REPEAT_HOURS`, `GATE_CANCEL_HOURS` (positive numbers; a cancel time at or
below the first reminder is raised so at least one reminder is sent).

## 16. YouTube Shorts setup (owner-only steps; `npm run auth:youtube`)
The publisher (`src/platforms/youtube.ts`) uploads the vertical video as a Short. It needs three secrets, which only the
owner can create (Google sign-in and consent are human steps).
1. **Channel:** sign in to youtube.com with the account that should own the channel and create the channel there.
2. **Google Cloud project** (console.cloud.google.com, same account): create a project, enable **YouTube Data API v3**.
3. **OAuth consent screen:** User type External; app name e.g. "social-autopilot"; your email as support and developer
   contact; add yourself as a test user; then **Publish app** (status "In production"). In "Testing" status Google expires
   refresh tokens after 7 days. An unverified app shows a warning screen to you only; continue as the owner.
4. **Credentials:** Create credentials, OAuth client ID, type **Desktop app**. Keep the window open.
5. In **your own PowerShell window** (not an AI session): `cd D:\social-autopilot\social-autopilot` then
   `npm run auth:youtube`. Paste the Client ID and secret (the secret is hidden), sign in, pick the channel, allow access,
   check the channel name it prints, answer `yes`. It saves YOUTUBE_CLIENT_ID, YOUTUBE_CLIENT_SECRET and
   YOUTUBE_REFRESH_TOKEN straight into GitHub secrets (needs `gh` signed in). Nothing is printed or saved on disk.
6. Turn it on: repo variable `ENABLE_YOUTUBE=true` (repo level, never in the production environment).

**Private until audited:** Google locks uploads from unaudited API projects to `private`. Until the YouTube API Services
audit passes (then set `YOUTUBE_API_AUDITED=true` and `YOUTUBE_PRIVACY_STATUS=public`), each Short arrives private: open
YouTube Studio and switch it to Public by hand (10 seconds). `LANG_PLAN` sends YouTube the Urdu video by default.
