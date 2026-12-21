# Phase E plan

Status: decisions recorded 2026-12-05 (see "Decisions" at the end). Nothing here is implemented. Every feature below must keep
the existing guarantees: approval gate or explicit veto window, `brand/skip-repos.json` (Wasooli
is never announced again), max posts per platform per day, posting window 19:00–21:30
Asia/Karachi, no auto-like, follow, comment or DM, Instagram JPEG only, `$0` running cost.

Facts this plan builds on:

- The repo is **public**, so GitHub-hosted Actions minutes on standard runners are free and
  unmetered. Waiting at an approval gate uses no runner minutes.
- Measured run times: Announce ≈ 5–8 min of runner time (video render included; the 27 min
  average in the run list is mostly time spent waiting for approval), queue run ≈ 0.3 min,
  detect ≈ 0.2 min, token checks ≈ 0.2–0.3 min.
- Gemini calls per announced repo today: brief 1, copy 1, narration script 1–5 per language
  (hard cap `MAX_GEMINI_SCRIPT_CALLS`, default 12 HTTP calls per language), TTS 1 per language
  (`MAX_GEMINI_TTS_CALLS_PER_RUN`). Typical total: about 6–8 requests; worst case about 30.
  A pinned approved script removes the script calls.
- At baseline (2026-11-28) 21 existing repos were recorded in `state/posted.json` without
  posts, so the pipeline treats them as "already seen". Only `signalmend` and `wasooli` were
  actually posted.

---

## Fix before BACKLOG_ENABLED and before ab-hogi-parhai wave 2 (open, recorded 2026-12-06)

**Gap: the "max 1 post per platform per day" rule has two separate counters that do not see each other.**

- Wave 1 of an Announce (new or forced repo) is posted directly when the gate is approved
  (`runPublish` in `src/run.ts`). Before posting, it does not check `state/queue.json` for items
  due on the same local day (Asia/Karachi) on that platform.
- The queue (`processQueue` in `src/queue.ts`) counts only queue items that are `done` today.
  It does not count direct wave-1 posts recorded in `state/posted.json`.
- Result: when another repo's queued post is due on the same local day as an approved Announce,
  that platform gets two posts that day. This is reproduced in `tests/forced-baseline.test.ts`
  ("daily cap gap"); the test documents current behaviour and must be flipped by the fix.
- Scheduling new wave-2 items already avoids days that hold a queued or wave-1 post
  (`buildScheduledQueueItems` with `extraOccupiedSlots`), so only these two run-time checks are missing.

**Status 2026-12-22 (kaizen/2026-12-22): half 2 is done, half 1 is still open.**
`state/posted.json` records a per-platform `postedAt` (first success), and `processQueue` counts direct wave-1 posts
(`countStatePostsOnDay`, `src/queue.ts`); records written before the field fall back to `announcedAt`, nothing is migrated or
rewritten. A due queue item on a platform that already had a direct post today slides to the next window slot. The gap test in
`tests/forced-baseline.test.ts` now expects the slide. Still open: item 1 below (an Announce wave 1 does not look at queue items
already done or due today); it changes what an approved Announce posts, so it stays a Boss decision before `BACKLOG_ENABLED=true`.

**Required fix:**

1. Wave-1 direct posts count queue items for that platform that are due, or already done, on the
   same local day. If the cap is reached: do not post that platform now. Queue its wave 1 into the
   next free window slot instead (never drop it) and report it in the run summary.
2. The queue counts direct wave-1 posts. Use the per-platform post time from `state/posted.json`
   (this needs a per-platform `postedAt` timestamp; `announcedAt` alone is not enough). A due item
   whose platform already had a direct post today slides to the next free day, the same way
   capped items slide today.
3. Tests: both directions (Announce after a queue post today; queue run after an Announce today),
   plus the `tests/forced-baseline.test.ts` gap test flipped to expect a slide instead of a post.

Must be done before `BACKLOG_ENABLED=true` is set (backlog waves share the same queue), and
before ab-hogi-parhai's wave 2 can be queued, which only happens after its wave 1 is approved.

---

## (a) Backlog queue for existing eligible repos

**Implemented 2026-12-06 (behind `BACKLOG_ENABLED=false`).** `src/backlog.ts`, `npm run backlog:plan`, `brand/backlog.json`
(empty). Differences from the sketch below: the read-only scan is the `backlog:plan` command (no workflow, no Telegram); after
approval both waves are queued into the posting window instead of wave 1 posting at approval time. Runbook section 12.

Goal: slowly announce older repos that are good enough, without flooding followers.

**Selection**

1. A new manual workflow `backlog_scan` (dispatch only, read-only, dry run by default) lists every
   baseline repo, runs the existing `evaluateRepoEligibility` (public, not a fork, not archived,
   live URL, description or a README over the minimum length; or the `announce` topic), and
   writes a ranked proposal to the run summary and Telegram. It does **not** queue anything.
2. Ranking: has a live URL > has screenshots in the README > most recently pushed > stars.
3. You approve the list by adding repo names to a committed file `brand/backlog.json`
   (an explicit allow-list, ordered). Nothing outside that file is ever backlog-posted.

**Never touches Wasooli**

- `brand/skip-repos.json` is checked at scan, at queue insert, and again at publish time
  (the same `isRepoSkipped` guard already used by detect, announce, publish and queue).
- A unit test asserts that `wasooli` in `brand/backlog.json` is rejected at load time
  (fails closed), and the scan never proposes repos with existing platform records.

**Flood protection**

- **Decided:** at most **1 backlog announcement per week** (`BACKLOG_PER_WEEK`, default and maximum 1),
  and never on a day when a new (non-backlog) repo was announced or is waiting for approval.
- New repos always take priority; a backlog item is postponed if a new repo appears.
- Existing per-platform daily cap and the 19:00–21:30 window still apply. Wave 2 (Urdu) follows
  the normal Plan B rule.
- Each backlog item still goes through the normal `production` approval gate (or veto mode,
  section d, once that exists).
- Captions say "a project I built earlier" instead of "I just launched" (prompt flag
  `isBacklog`), so older work is not presented as new.

Cost: same as one normal announcement per week. With 1 per week, about 6–8 Gemini requests
per week and about 5–8 Actions minutes per week.

---

## (b) Weekly digest

Goal: one summary post per week ("What I shipped this week") instead of many small posts.

- **Decided:** scheduled workflow on **Sundays, 19:00–21:30 PKT** (inside the posting window). It collects: repos announced this week,
  release posts (section c) and notable pushes (commit count per public repo from the GitHub API,
  no scraping).
- Only posts if there is something real: at least 1 announcement or release, or at least 10
  commits across eligible repos. Otherwise it sends a Telegram note "no digest this week".
- One Gemini call for the text (with the same template fallback), one deterministic card (no
  video, no TTS). **Decided platforms: LinkedIn and Facebook only.** Not Instagram, X or YouTube.
- Goes through the approval gate. Counts against the daily cap.
- Skip list applies: Wasooli and skipped repos are never listed.

Cost: 1–2 Gemini requests per week, about 2 Actions minutes per week.

---

## (c) Release posts

Goal: post when a repo publishes a GitHub Release (a real new version), not on every push.

- Trigger: the existing 6-hourly detect run also reads `GET /repos/{owner}/{repo}/releases/latest`
  for repos already announced. A new, non-draft, non-prerelease release whose tag is not yet in
  state creates a release candidate.
- Content comes from the release notes only (grounded): one Gemini call for copy, one card with
  the version number. No video by default (keeps it cheap and fast); optional 15 s teaser later.
- Rules: at most 1 release post per repo per 14 days. **Decided: only major (`X.0.0`) and minor
  (`x.Y.0`) releases are posted; patch releases (`x.y.Z` with Z > 0) are never posted**, with no
  override. Tags that are not semver are skipped. Skip list applies (Wasooli releases are never
  posted).
- State: a new `releases` field per repo in `state/posted.json`, written only by the workflow.
- Approval gate as usual (or veto mode).

Cost: 1–2 Gemini requests per release, about 2–3 Actions minutes per release.

---

## (d) Veto mode (opt-in, per feature)

Goal: fewer clicks. Instead of approving every post, you get a preview and the post goes out
automatically after 3 hours unless you cancel it.

**Flow**

1. Prepare runs as today and produces the exact final captions and media.
2. Instead of waiting at the `production` gate, items are written to `state/queue.json` with
   `dueAt = now + 3 h` (clamped into the posting window) and `mode: "veto"`.
3. Telegram "Veto preview" message: full captions (split into numbered parts if long), media
   links, the due time in PKT, the item IDs, and two links: "Cancel this item" and
   "Cancel all for this repo". The links open the existing `cancel_queue_item` workflow page;
   you press **Run workflow** with the ID pre-filled in the message.
4. Reminder 30 minutes before due (the existing queue pre-alert).
5. The queue run publishes when due, unless cancelled.

**Conditions that force manual approval (the normal gate), even with veto mode on**

- First post ever for a repo on a platform that has never posted before (first-run check).
- `scriptSource` is `template` or `gemini-fallback-model`, or any Urdu guard rejection happened
  during generation.
- Any caption changed by a safety fix in the last 7 days (for example new escaping rules), or
  a caption is over 90% of a platform's limit.
- The media readiness check or the sha256 check had to retry or failed.
- The repo has no live URL, or the brief came from README only.
- More than 1 item would publish on the same platform on the same day.
- Telegram send failed (you never got the preview). No preview means no auto-post.
- A token expires within 7 days.
- Backlog items for the first 4 weeks after the feature is enabled.

**Safety**

- Veto mode is off by default (`VETO_MODE=false`) and enabled per feature: digest first, then
  releases.
- **Decided:** new-repo announcements may move to veto mode **only later**, after a clean watch
  period (veto mode used for digest and release posts with no wrong, truncated or duplicate post
  and no unexplained failure) **and** only when every guard above passes for that item. Any
  forced-manual condition puts the item back on the normal gate.
- The kill switch pauses veto items like everything else.

Cost: no extra Gemini calls. A few extra queue runs (each about 0.3 min).

---

## (e) Usage and cost estimate

| Feature | Gemini requests | Actions minutes | Paid anything? |
| --- | --- | --- | --- |
| Today (new repo announcements, assumed ~2–4 per month) | ~6–8 each, worst case ~30 | ~5–8 each | No |
| (a) Backlog, 1 per week | ~6–8 per week | ~5–8 per week | No |
| (b) Weekly digest | 1–2 per week | ~2 per week | No |
| (c) Release posts, ~2 per month | 1–2 each | ~2–3 each | No |
| (d) Veto mode | 0 | small (queue runs) | No |
| **Total, busy month** | **roughly 60–100** | **roughly 80–120** (free: public repo) | **No** |

Everything stays within free tiers on these assumptions. Things to check or decide:

- **Gemini free tier limits change.** The text model, the fallback model and the TTS model each
  have their own per-minute and per-day limits on the free tier. The busy-month total is well
  under any daily limit I would expect, but check the current numbers on the Google AI Studio
  rate-limit page before enabling backlog + digest together. If a model leaves the free tier,
  `npm run models:check` and the template fallback keep the pipeline safe but videos stop.
- **Gemini TTS** is the most likely thing to become paid or rate-limited. **Decided: if Gemini TTS
  stops being free (or is unavailable), skip the video, post the cards, and send a Telegram alert.
  Never spend money; never enable billing.** This replaces the Edge/Piper fallback voice for
  posting. Needs a code change (see "TTS fallback rule" below) and an update to CLAUDE.md settled
  decision 1 when implemented.
- **X (Twitter):** posting through the X API may require a paid plan or very low free limits.
  X stays disabled. **Flag: likely paid.** Do not enable without checking.
- **YouTube:** upload quota (10,000 units per day by default; one upload costs about 1,600 units)
  is free. Fine for these volumes.
- **Meta and LinkedIn APIs:** free. Instagram allows 50–100 API posts per 24 h (Meta's docs
  disagree; query `content_publishing_limit`). We post far fewer.
- **GitHub Pages:** free for public repos; soft limit 100 GB bandwidth per month and a 1 GB site
  size. The auto-prune of old media keeps the size down. Worth a monthly size check.

---

## Recommended order

1. **Instagram hardening first** (from the 2026-12-05 audit; implemented locally 2026-12-05, pending push): caption and hashtag pre-check, keep
   the disclosure by trimming hashtags, Reel polling per Meta's guidance, no fallback after an
   uncertain `media_publish`. Needed before Instagram goes live, independent of Phase E.
2. **(c) Release posts**: small, grounded in release notes, low risk, real news.
3. **(b) Weekly digest**: cheap, LinkedIn only, good test bed for veto mode.
4. **(d) Veto mode**, enabled for the digest only at first, then for release posts.
5. **(a) Backlog**: last, because it needs your manual curation of `brand/backlog.json` and is
   the feature most likely to feel like flooding if mis-tuned.

## Decisions (2026-12-05)

- **Weekly digest:** Sundays 19:00–21:30 PKT, LinkedIn + Facebook only.
- **Release posts:** major and minor releases only, never patches.
- **Veto mode:** may later cover new-repo announcements, but only after the watch period is
  clean and every guard passes; otherwise the manual gate.
- **Backlog:** max 1 per week.
- **Gemini TTS no longer free:** skip video, post cards, Telegram alert. Never spend money.

Still open (not blocking): whether backlog posts use video or cards only.

## TTS fallback rule (implemented 2026-12-05)

Implemented: `geminiOnlyTts` (Announce) -> `TtsUnavailableError` -> variant `ttsUnavailable` -> cards +
Telegram "Video skipped: Gemini TTS unavailable". Any Gemini TTS failure counts (not only billing).
Rule from 2026-12-05:

1. Detect "not free / unavailable": HTTP 429 with a quota or billing message, HTTP 403 billing
   or permission errors, the model missing from `npm run models:check`, or the
   `MAX_GEMINI_TTS_CALLS_PER_RUN` cap reached.
2. Then: no Edge/Piper voice for posting, no video render. The variant is marked
   `video skipped: tts-unavailable`; the post uses the cards/carousel path that already exists.
3. Telegram alert "[social-autopilot] Video skipped: Gemini TTS unavailable (<reason>). Posted
   cards instead. No money was spent." plus the run link.
4. Nothing in the pipeline may enable billing or switch to a paid model. A test asserts that the
   TTS path never selects a paid tier and never falls back to another provider when posting.
