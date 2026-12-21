# CLAUDE.md

## What this is
`social-autopilot`: a $0, GitHub-Actions-only pipeline (Node 24 + TypeScript ESM strict, vitest, tsx). It detects new
eligible public repos from `WebDesigner786` (portfolio m-abdullah.me) and announces them on LinkedIn, a Facebook Page
and Instagram. Gemini writes the copy (EN / Urdu / Roman Urdu); it renders JPEG cards and EN+UR videos, and media is hosted on gh-pages (`media.m-abdullah.me`).
Project rules live in `AGENTS.md` (read it too). Full history and context live in `docs/handoff.md`.

## Key commands
Local commands that must actually execute need `DRY_RUN=false`. With `DRY_RUN=true` they only print the plan.
```bash
npm run typecheck                                        # tsc --noEmit
npm test                                                 # vitest run (run both after every change)
DRY_RUN=false npm run voice -- wasooli --lang en --force-voice
DRY_RUN=false npm run voice -- wasooli --lang ur --reuse-script
DRY_RUN=false npm run video -- wasooli --lang all        # reuses approved voiceover; --regen / --force-voice override
npm run video:diagnose -- wasooli
DRY_RUN=false npm run video:preview -- wasooli
npm run models:check                                     # verifies Gemini text/fallback/TTS model IDs
npm run sync:acceptance                                  # caption aligner vs offline reference on tests/fixtures/sync (no TTS)
DRY_RUN=true npm run feed:publish -- --drafts drafts.json  # stage the portfolio project feed only (publish job runs it live)
```
Other scripts (`voice:sync-check`, `queue:*`, `run:prepare`, `run:publish`, `auth:*`, `check:*`) are listed in `package.json`.

## Standing rules (never break these)
- Never ask the user to paste tokens, secrets or `.env` / `.secrets.local` contents.
- Never read, print or commit `.env` or `.secrets.local`.
- `media/` stays gitignored. Rendered media travels only through workflow artifacts or the gh-pages publish.
- Never hand-edit `state/posted.json`. Only the workflow writes it (`chore: update state [skip ci]`).
- Never force-push. Always run `git pull --rebase` before `git push`, because bots commit state.
- Never re-announce Wasooli. It is in `brand/skip-repos.json` (enforced in detect, announce, publish and queue); never remove it.
  Live publishing tests use a throwaway repo.
- Keep approval mode (GitHub Environment `production`).
- No auto-like, follow, comment or DM. No scraping. Capture only the user's own deployments.
- Instagram gets JPEG only.
- Don't run workflows, commit or push unless the user asks for it in that turn.

## Settled decisions (do not re-litigate; detail in docs/handoff.md section 5 and Appendix A section 5)
1. Voice: Gemini TTS "Charon" for EN and UR. Published videos use Gemini only: if it fails or is no longer free,
   skip the video, post cards, Telegram alert, never spend money. Edge/Piper only for local experiments.
   Caption timing comes from the aligner (decision 18), never from silencedetect.
2. Template-fallback gate: 5 failed script validations (or the `MAX_GEMINI_SCRIPT_CALLS` cap, default 12 HTTP calls) mean
   `scriptSource='template'`, and then video and TTS are skipped unless `FORCE_TEMPLATE_VIDEO=true`. Attempts alternate
   primary / `GEMINI_FALLBACK_MODEL`; Urdu guard rejections are retried with feedback naming the exact tokens, code points and Unicode ranges.
3. The English caption is derived from the spoken script. Urdu uses an Urdu-script spoken text plus a Roman Urdu caption with the same
   sentence count (≤18 words per sentence, 5-part structure, "یاد دلانا/یاد دہانی" rather than "یاد کروانا").
4. Dev tools (Vitest, ESLint, Prettier, Playwright…) are removed from the displayed tech stack unless the product is a dev tool.
5. Rendered `media/` is never committed.
6. No motion expressions in the ffmpeg capture chains. The scrollY stall check is the pass/fail metric. The pixel-duplicate check is advisory only.
7. Mobile capture is 390×780 at DSF 1, then one lanczos upscale. Never make Playwright upscale.
8. The outro is opaque, at least 2.25 s, with a fadeblack transition. The avatar is the GitHub profile photo, with the "MA" monogram only if fetching it fails.
9. Cloud `video.yml`: 30-min timeout, `MAX_GEMINI_TTS_CALLS_PER_RUN` default 2, ffmpeg capability fail-fast,
   diagnose/preview steps `continue-on-error`. `video.yml` and `announce.yml` install the caption aligner
   (`tools/requirements-align.txt`, pip + model cache); that step is `continue-on-error` (failure = cards, decision 18).
10. Keep `RENDER_VIDEOS=false` until a cloud render is verified.
11. Plan B scheduling: Wave 1 now, Wave 2 about 60 h later, window 19:00–21:30 Asia/Karachi, max 1 post per platform per day.
12. Cards are deterministic (satori + resvg + sharp → JPEG). No AI images. No talking-head AI video.
13. Caption fonts: Noto Nastaliq Urdu Bold (Urdu, 95/108) + Inter Bold (English 62/70, Latin words in Urdu lines 60/68), OFL, set only in `src/fonts.ts`. Jameel Noori Nastaleeq is not committable (license). Workflow fail-fast: `npm run fonts:check -- --probe-ffmpeg`.
14. Queue timing does not rely on GitHub cron: `queue-waiter.yml` (GITHUB_TOKEN, no new secrets) sleeps until items are due and
    dispatches `queue.yml`; the cron is backup only; one Telegram alert per item >45 min overdue. External scheduler = documented fallback only.
15. State writes go through `npm run state:commit` (`src/state-commit.ts`): 5 attempts, per-record 3-way merge of posted.json/queue.json
    ("ok" and "done" are never lost). If all fail: rescue branch + Issue labelled `state-push-failed` + Telegram; while that Issue is
    open, Announce publish and the queue refuse to post. Live Facebook/Instagram posts first check the account for the same caption
    (`src/platform-duplicate.ts`); LinkedIn cannot read own posts and relies on the lock.
16. Phase E1 backlog (`src/backlog.ts`) is off unless `BACKLOG_ENABLED=true`: only repos in `brand/backlog.json` (ordered; a
    skip-listed name fails closed), never-announced only, max 1 per 7 days, never on a day a new repo is announced, approval gate,
    then both waves are queued into the posting window (never posted at approval time). Preview: `npm run backlog:plan`.
17. Live-URL gate (`src/live-url.ts`): a new, forced or backlog repo is announced only if its live URL returns HTTP 2xx (3 tries,
    15 s timeout). Otherwise: skipped, not recorded (re-checked next run), one Telegram note per repo per day (ledger
    `state/alerts.json`, saved with `state:commit --alerts-only`, which never sets the state-push lock).
18. Caption sync (`src/caption-align.ts`, `src/caption-align-runner.ts`, `src/sync-qa.ts`, `tools/align.py`; runbook section 13):
   published captions are timed by faster-whisper (MIT code and weights, `ALIGN_MODEL` default `small`) plus a monotonic
   fuzzy DP alignment to the known script, interpolation between anchors over speech only, and onset snapping. Announce
   always uses it (`CAPTION_ALIGN` is ignored there). silencedetect is never published (local experiments only). Sync-QA
   gate: structural in the cloud (all words timed, monotonic, 40 ms-2.5 s words, >=50% heard, no unheard run >4 s,
   <=10% of words in pauses); with a reference also median <=350 ms, p95 and every line start <=600 ms. Ladder: re-align
   sentence by sentence -> one new voice take (+1 Gemini TTS call for that language, granted once; the variable is not
   changed) -> skip that language's video, post cards (never the other video), Telegram "Video skipped: captions out of
   sync". Aligner cannot run -> same skip, no retake. MMS (torchaudio, CC-BY-NC 4.0) is NON-COMMERCIAL: offline reference
   only for `tests/fixtures/sync`, never in workflows or dependencies (a test enforces it). Acceptance (no TTS): the
   aligner passes all 14 recorded videos vs the MMS reference; silencedetect fails 12 and passes 2.
19. Case-study links + project feed (`src/link-strategy.ts`, `src/project-feed.ts`, `brand/link-strategy.json`; runbook 14):
   LinkedIn = case study then live app; Facebook = live app then case study; Instagram = "link in bio" wording only, no URL.
   Wave 2 adds the source link. Case-study URL https://www.m-abdullah.me/projects/<slug> carries
   utm_source=<platform>&utm_medium=social&utm_campaign=<slug>&utm_content=<wave1|wave2>-<lang>; live/source links stay plain.
   Per-repo overrides at the TOP LEVEL of briefs/<repo>.json (never inside `brief`, so the pinned brief hash is unchanged):
   sourceUrl (ab-hogi-parhai -> github.com/itxmeabdullah/abhogiparhai), linkOrder, caseStudySlug (nust-concordia-app ->
   nust-concordia). After approval and before Wave 1, `feed:publish` (continue-on-error) writes projects/<slug>.json and merges
   projects/index.json on gh-pages in the portfolio's exact schema (vendored validator: tests/fixtures/project-feed/), then
   verifies sha256 like media; never for skip-listed repos or with the kill switch off. Just before every post the case-study
   link must return HTTP 200 (3 tries) or it is dropped and Telegram says "Case-study link dropped"; never a dead link.
   Retention pruning also removes dead media links from project files. Tests stub www.m-abdullah.me/projects/* (tests/setup-network.ts).

20. Gate watchdog (`src/gate-watch.ts`, `.github/workflows/gate-watch.yml`, runbook 15): a run waiting at the `production`
   gate blocks every later Announce (shared concurrency group). Hourly: Telegram reminder after 6 h then every 12 h; cancel
   after 72 h (nothing posted, repo stays eligible). Never approves or rejects. Variables GATE_REMIND/REPEAT/CANCEL_HOURS.
21. Platform HTTP retry (`src/platforms/http-retry.ts`, QA audit 2026-12-22 fix 2): LinkedIn/Facebook/Instagram calls made
   with the default fetch are retried at most 3 attempts (1 s, 3 s; Retry-After honoured up to 30 s). GET/HEAD/OPTIONS/PUT
   retry on network errors and 408/425/429/5xx; POST retries ONLY on 429 (never on a 5xx, timeout or network error, which
   may have posted). Aborted requests and stream bodies are never retried; logs drop query strings. Off switch:
   `PLATFORM_HTTP_RETRY=false`. The queue-level 30 min / 2 h retry and duplicate guard are unchanged.

## Gemini TTS free-tier budget (details: docs/runbook.md section 9a)
- 10 requests per day on the free tier. Each video render uses at least one request per language (EN+UR = at least 2);
  retries (up to 3 per language), re-renders and previews use more.
- The quota resets about 13:00 PKT (midnight US Pacific; about 12:00 PKT in US summer time).
- On an announce day, run no preview or test render before the real Announce is dispatched.
- A sync-QA failure (decision 18) costs one more request for that language (at most +2 for EN+UR).
- On a 429 the pipeline skips that language's video, posts its cards/carousel, spends nothing and sends the Telegram alert
  "Video skipped: Gemini TTS unavailable", which says how long until the quota is back and that rejecting the run and
  re-dispatching Announce after the reset gets the video back.

Everything else (model IDs, variables and secret names, approved scripts, measured facts, open questions, the full
go-live checklist) is in **docs/handoff.md**. Sections 1-9 are the current state and win over Appendix A.

## Current state / next step
As of 2026-12-06: **Gate 2 is done - the autopilot is live.** `ENABLE_LINKEDIN/FACEBOOK/INSTAGRAM=true` at repo level (never in
the `production` environment, which has no variables or secrets); `AUTOPILOT_ENABLED=true`; approval mode on (the user is the
only reviewer). Gate 1 live tests passed on all three platforms in EN and UR; the production reset is done (window 19:00-21:30,
wave 2 after 60 h, 1 post/platform/day; gh-pages holds only CNAME/.nojekyll/index.html; `autopilot-live-test` retired).
Settled today: queue waiter + overdue alert (decision 14), safe state save + `state-push-failed` lock and the Facebook/Instagram
duplicate check (decision 15), Phase E1 backlog (decision 16). Token checks at Gate 2: Meta 84 days, LinkedIn 54 days.
**Backlog:** `brand/backlog.json` = nust-concordia-app, hooklabs-ai (in that order); `BACKLOG_ENABLED` unset (off). A forced
Announce of a backlog-listed, never-announced repo uses the "a project I built earlier" framing in copy and narration.
nust-concordia-app's repo Website field is dead (Vercel DEPLOYMENT_NOT_FOUND); the live site is https://nust-concordia.vercel.app.
**Next:** the user fixes that Website field, then a forced Announce dry-run preview of nust-concordia-app (user rejects the gate),
the user approves the scripts, Claude pins them in `brand/approved-scripts/`, then the same for hooklabs-ai. The first real
announcement waits for a new eligible repo (approval gate). See docs/handoff.md section 9 and docs/runbook.md.
**2026-12-07 (caption sync, decision 18):** the aligner, sync-QA gate and failure ladder are built and tested offline but NOT yet
run in the cloud. Run 47822363431 (forced Announce ab-hogi-parhai, silencedetect captions) was waiting at the gate; the user decides
it. Next: the user says when to run a cloud test (it costs Gemini TTS requests only); check the aligner install step, the
per-language align time and the sync-QA notes in the run log. Don't dispatch or approve anything before that.
**2026-12-10 (decision 20):** gate watchdog added after run 48113425715 (ab-hogi-parhai) waited two days at the gate and
blocked every scheduled Announce. Work now also happens from the AI-Office session (clone at D:\AI-Office\products\social-autopilot).
**2026-12-08 (decision 19):** case-study links + project feed built and tested offline; not run in the cloud. Live check today:
/projects/{ab-hogi-parhai,nust-concordia,hooklabs-ai,wasooli} return 200 (hand-written); a new slug returns 404 until its feed file
exists AND the portfolio deploy reads the feed (the portfolio's feat/project-feed branch must be live), otherwise links are dropped.
Queue items created before this change keep their old captions (no case-study link).
