# HANDOFF — social-autopilot: LIVE since Gate 2 (2026-12-06), approval mode on

Date of handoff: Friday, 2026-12-04 (section 6 top block, sections 8 and 9 updated Sunday, 2026-12-06)
Owner: Muhammad Abdullah (Islamabad, Asia/Karachi UTC+5; Windows 11 + Git Bash; GitHub `WebDesigner786`; portfolio https://m-abdullah.me)
Repo: `WebDesigner786/social-autopilot` — local `D:\social-autopilot\social-autopilot`
Coding agent: Antigravity ("Gemini 4 Neon"). Claude plans, writes the prompts the user pastes into Antigravity, and reads the screenshots/outputs the user brings back.

NOTE ON SECRETS: this file contains no tokens or secrets. Never ask the user to paste tokens, `.env` or `.secrets.local` contents.

This file = NEW state (sections 1-9, from the 2026-11-30 → 2026-12-04 chat) + APPENDIX A (the full earlier handoff of 2026-11-30, verbatim, which still holds all earlier prompts 7.1–7.32, `.env.example`, master checklist, variable commands, and the unpasted Phase 13/14/15 prompts). Where the two disagree, THIS file wins.

---

## 1. HOW TO RESUME (STARTER MESSAGE)

Paste this into the new chat together with this file:

```
I'm continuing a long project from a previous chat. The attached file (handoff-social-autopilot-2026-12-04.md) is a complete handoff of everything we did and decided. Please:
1. Read the ENTIRE attached file (including Appendix A) before replying.
2. Adopt every preference, constraint and standing instruction in sections 3 and 5 (do not re-litigate settled decisions).
3. Reply in 2-3 sentences confirming you're ready and stating where we stopped.
4. Immediately proceed with the first item under "9. NEXT STEPS & LEFTOVER TASKS" - guide me step by step, one checkpoint at a time, tell me exactly what to run/click, and ask me for the specific screenshot or terminal output you need to verify the step.
Important: never ask me to paste tokens, secrets or .env contents. You cannot hear audio, so ask me to describe how voiceovers sound. If I send screenshots, read them carefully. I paste prompts into Antigravity (my coding agent) and bring you its summaries and my screenshots.
```

---

## 2. SESSION OVERVIEW & CORE OBJECTIVE

**Project:** `social-autopilot` — a $0, autonomous GitHub-Actions pipeline. It detects new eligible public repos from m-abdullah.me and publishes announcements to LinkedIn (personal profile), a Facebook Page and Instagram. Copy is written by Gemini (English / Roman Urdu / Urdu). It renders cards + a carousel and EN+UR videos (Gemini TTS voice "Charon", Playwright live-site capture, ffmpeg, burned-in captions). Media is hosted on gh-pages at `media.m-abdullah.me`. Plan B scheduling: Wave 1 now, Wave 2 after ~60 h, window 19:00–21:30 Asia/Karachi, max 1 post/platform/day. Safety: approval gate (GitHub Environment `production`), Telegram alerts, kill switch (`AUTOPILOT_ENABLED`), failure Issues.

**This chat's work (all local, approved by the user):**
- Handoff read; Step 1–4 verifications (config, secrets, media host, preview) done.
- Media hygiene: `media/` is now gitignored and untracked (commit `a9dd906`, "chore: stop tracking rendered media"); `.secrets.local` deleted (user updated the LinkedIn secret); `.env` and `.secrets.local` confirmed gitignored and untracked.
- Fallback model variable set: `GEMINI_FALLBACK_MODEL=gemini-3.6-flash` (repo variable + local `.env`).
- Media host verified: `https://media.m-abdullah.me/...` serves 200 (video/mp4, Accept-Ranges, image/jpeg); http→https 301; github.io → 301 to media domain.
- Large video/voice/script quality overhaul by Antigravity (see 6/7): blank-frame fix, caption/mockup bounds, opaque outro, script validation (3 attempts + fallback model), template-fallback gate, dev-tool filtering of tech stack, Urdu naturalness rules, pace calibration, jitter/shake fix, mobile gray-padding fix, URL pronunciation, reuse-approved-voiceover/`--reuse-script`, caption punctuation, diagnostics (`video:diagnose`, `video:preview`).
- Cloud workflow `video.yml` hardened (not yet committed/pushed at the time of the handoff request — see 6).
- User verdict: "Voices are good enough", "I'm finally ok with voice and video as well in both languages."

**Core objective now (2026-12-06):** Gate 1 live tests, the production reset and the hardening are done (section 6 top block). Next is Gate 2: the user enables the three platforms for real (section 9). Earlier objective, kept for history: prove the hardened `video.yml` on a GitHub runner (done 2026-12-04).

---

## 3. USER PREFERENCES, MEMORIES & CONSTRAINTS

- Warm, direct, concise-but-complete; no flattery. Prompts for Antigravity in fenced code blocks. End every reply with exactly what is needed from the user next (specific screenshot/terminal output).
- One checkpoint at a time; say exactly what to run/click.
- NEVER ask the user to paste tokens, secrets, `.env` or `.secrets.local` contents.
- Claude cannot hear audio → ask the user to describe voices. Read screenshots carefully (the user often sends only screenshots; Git Bash cannot display Urdu correctly — garbled Urdu in terminal is expected).
- Security/ethics standing rules: no auto-like/follow/comment/DM; no scraping; capture only the user's own deployments; Instagram JPEG only; keep approval mode; never hand-edit `state/posted.json`; never force-push; Wasooli must NOT be re-announced (use a throwaway repo for live tests); `.env`/`.secrets.local` stay gitignored.
- Git Bash pitfalls: always use `DRY_RUN=false` for local commands that must actually run (DRY_RUN=true only prints plans); `git pull --rebase` before `git push` (bots commit state); avoid `!!` inside double-quoted echo strings (history expansion); CRLF warnings are harmless.
- User details: Muhammad Abdullah, 20, starting BSCS at NUST SEECS; the red "A" avatar in the outro is his real GitHub profile photo (keep it).
- Network note for Claude's own sandbox: package installs are blocked there; irrelevant to the user's machine.

---

## 4. KEY FACTS, DATA & REFERENCE DETAILS

**Stack:** Node 24 in CI (since 2026-12-06; engines >=20) + TypeScript (ESM, strict), vitest, tsx; GitHub Actions ubuntu-latest; Playwright Chromium; ffmpeg (libass/fribidi/harfbuzz needed for Urdu RTL; bundled caption fonts `assets/fonts/NotoNastaliqUrdu-Bold.ttf` + `assets/fonts/Inter-Bold.ttf` via `fontsdir`, configured in `src/fonts.ts`); satori + resvg + sharp for JPEG cards.

**Models (from Antigravity; NOT independently verified — `npm run models:check` verifies):** text primary `gemini-3.5-flash-lite` (logs show this exact name), fallback `gemini-3.6-flash`, TTS `gemini-3.8-flash-tts`, voice `Charon`.

**Repo variables seen (2026-11-30):** AUTOPILOT_ENABLED=true; ENABLE_FACEBOOK/INSTAGRAM/LINKEDIN/X/YOUTUBE=false; GEMINI_TTS_MODEL=gemini-3.8-flash-tts; GEMINI_TTS_VOICE=Charon; MAX_GEMINI_TTS_CALLS_PER_RUN=2; MEDIA_PUBLIC_BASE_URL=https://media.m-abdullah.me; RENDER_VIDEOS=false; VOICE_PROVIDER_EN=gemini-tts; VOICE_PROVIDER_UR=gemini-tts; GEMINI_FALLBACK_MODEL=gemini-3.6-flash.
**Secrets (names only):** AUTOPILOT_ENABLED*, GEMINI_API_KEY, LINKEDIN_ACCESS_TOKEN, LINKEDIN_PERSON_URN, LINKEDIN_TOKEN_EXPIRES, META_APP_ID, META_APP_SECRET, META_GRAPH_VERSION*, META_IG_USER_ID, META_PAGE_ID, META_PAGE_TOKEN, TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID. (*stray: AUTOPILOT_ENABLED and META_GRAPH_VERSION are read as variables, not secrets — optional cleanup.)
**Workflows referenced:** announce, cancel-queue-item, detect, keepalive, linkedin-token-check, meta-token-check, queue, video. Workflow-referenced vars include LANG_PLAN, MAX_POSTS_PER_PLATFORM_PER_DAY, POSTING_TIMEZONE, POSTING_WINDOW_LOCAL, SECOND_WAVE_DELAY_HOURS, SECOND_WAVE_PLATFORMS, URDU_CAPTION_SCRIPT, CAPTION_ALIGN, FORCE_TEMPLATE_VIDEO, FORCE_VOICE, MEDIA_RETENTION_DAYS, MEDIA_GH_PAGES_BRANCH, QUEUE_PRE_ALERT_MINUTES, QUEUE_RETENTION_SAFETY_DAYS, VOICE_* (LANG/NAME/PITCH/PROVIDER/RATE).

**gh-pages branch** holds cards (`cards/wasooli/*`, `cards/signalmend/*`), media (`media/wasooli/...` incl. public `media/wasooli/compare/` TTS comparison clips — optional cleanup), CNAME, `.nojekyll`, `index.html`, fonts, briefs.

**Measured behavior facts:**
- Gemini TTS ignores numeric rate/pitch (only a text style hint). Paces: EN 129–145 WPM; UR 139–174 WPM.
- Playwright `recordVideo` records CSS pixels and never upscales; if recordVideo.size > viewport the remainder is Playwright gray (128,128,128). Mobile profile: viewport 390×780, DSF 1, record 390×780, one constant lanczos upscale to 548×1096 in the phone mockup. Desktop: viewport 1440×837, DSF 0.75, record 1080×628, 1:1 into the 1080×628 browser mockup.
- Shake cause: sinusoidal fractional crop expressions + 1.06× overscan + zoompan on plates — all removed. Final cuts have constant 33.33 ms frame delta.
- Latest local diagnose (before cloud): Overall PASS; scrollY max stall 0 frames; content coverage maxGray 0.03% / 0.01%; sizes MATCH.
- Latest local renders: EN vertical/landscape 30 s, teaser 15 s; UR 35.97 s. EN pace 145 WPM, UR 158 WPM. Caption sync-check (UR, earlier run): 15 cues, 4 flagged >300 ms, max drift 539 ms — acceptable; `CAPTION_ALIGN=whisper` is the optional upgrade (not installed, ~480 MB).
- Local tests: 21 files, 252/252 pass; typecheck exit 0.

**Approved English script (64 words, spoken = caption; resynth via `--reuse-script` gave 26.5 s @145 WPM):**
"Stop chasing late client payments manually. Freelancers often struggle to track late payments and spend unnecessary time chasing clients on WhatsApp without a structured workflow. Wasooli simplifies receivables by combining fast PKR invoicing, clean payment sharing links with Raast and IBAN details, and a dedicated queue for polite WhatsApp reminders. Built with Next.js, TypeScript, Tailwind CSS, and Supabase. Check out my portfolio at m-abdullah.me."

**Approved Urdu spoken script (Urdu script; caption = Roman Urdu, 1:1 sentence count):**
```
کیا آپ کو فیس لینے میں مشکل پیش آتی ہے؟
پاکستانی فری لانسرز اور کنسلٹنٹس کو تاخیر کا شکار ادایئگیوں کو ٹریک کرنے میں مشکل ہوتی ہے۔
وصولی ایک واٹس ایپ پر مبنی ریسیوی ایبلز کو پائلٹ ہے جو ساٹھ سیکنڈ میں پی کے آر انوائس بناتی ہے اور شیڈولڈ واٹس ایپ ریمائنڈرز کے ذریعے ادایئگیوں کی وصولی آسان بناتی ہے۔
یہ پراجیکٹ نیکسٹ جے ایس، ٹائپ اسکرپٹ، ٹیل ونڈ سی ایس ایس، اور سوپا بیس پر بنایا گیا ہے۔
m-abdullah.me پر میرا مکمل پورٹ فولیو وزٹ کریں۔
```
Roman caption: "kya aap ko fees lene mein mushkil paish aati hai? / pakistani freelancers aur consultants ko dair se milne wali payments ko track karne mein mushkil hoti hai. / wasooli sath second mein PKR invoice banati hai aur scheduled whatsapp reminders ke zariye payments asaan banati hai. / yeh project Next.js, TypeScript, Tailwind CSS, aur Supabase par banaya gaya hai. / m-abdullah.me par mera mukammal portfolio visit karein."
Known nits (user accepted): typo "ادایئگیوں"; "saath second" instead of "60 second" in captions; "ریسیوی ایبلز کو پائلٹ" (copilot) reads oddly.

**TTS-only pronunciation (captions keep literal URL):** EN "m-abdullah.me" → "M Abdullah dot me"; UR → "ایم عبداللہ ڈاٹ ایم ای"; generalized hyphenated-domain respelling; dictionary in `brand/pronunciation.json`. Cache key hashes the post-pronunciation text.

**Key CLI commands (always `DRY_RUN=false` locally):**
```
DRY_RUN=false npm run voice -- wasooli --lang en --force-voice
DRY_RUN=false npm run voice -- wasooli --lang ur --reuse-script
DRY_RUN=false npm run voice:sync-check -- wasooli [--lang ur]
DRY_RUN=false npm run video -- wasooli --lang all      # reuses approved voiceover; --regen / --force-voice override
npm run video:diagnose -- wasooli
DRY_RUN=false npm run video:preview -- wasooli
npm run models:check
npm run typecheck && npm test
```

---

## 5. DECISIONS MADE & RATIONALE (do not re-litigate)

1. Keep all decisions in Appendix A section 5 (Plan B scheduling, approval mode, $0 stack, JPEG-only IG, Gemini TTS "Charon" etc.).
2. Voice: Gemini TTS Charon for EN and UR (user approved after listening). Published videos use Gemini TTS only; on failure the video is skipped and cards are posted (2026-12-05). Edge/Piper remain only for local experiments.
3. Template-fallback gate: if script generation fails validation 5× (or hits `MAX_GEMINI_SCRIPT_CALLS`, default 12 HTTP calls per language), `scriptSource='template'` → video and TTS are skipped unless `FORCE_TEMPLATE_VIDEO=true`. Since 2026-12-05 attempts alternate primary (odd) / `GEMINI_FALLBACK_MODEL` (even), and Urdu guard rejections (Bengali/Devanagari letters, Latin glued to Urdu, Hindi vocabulary) are retried with feedback naming each offending token, its characters, code points and Unicode block ranges (`buildUrduScriptPurityFeedback`, tests reuse the real strings from runs 47521682428 and 47510282762). Every rejection is logged and returned in `rejections`. `brand/approved-scripts/autopilot-live-test/{ur,en}.json` are pinned approved TEST scripts (exact scripts of run 47510282762) so platform live tests are deterministic.
4. English captionScript is derived from spokenScript (single source of truth); Urdu keeps separate Urdu-script spoken + Roman Urdu caption (matching sentence count, ≤18 words/sentence, "یاد دلانا/یاد دہانی" not "یاد کروانا", 5-part structure).
5. Dev tools (Vitest, ESLint, Prettier, Playwright…) are stripped from the displayed tech stack unless the product is itself a developer tool.
6. Rendered `media/` is never committed (gitignored); it travels via workflow artifacts or gh-pages publish.
7. No motion expressions in ffmpeg capture chains (constant frame cadence beats "cinematic" drift). Pixel-duplicate streak is advisory only; the scrollY-timeline stall check is the pass/fail metric.
8. Mobile capture: 390×780 DSF 1 then single lanczos upscale (do not ask Playwright to upscale).
9. Opaque outro ≥2.25 s with fadeblack transition; avatar = GitHub profile photo (red "A") fetched in CI, monogram "MA" only on fetch failure (now logged).
10. Cloud workflow: 30-min timeout, `MAX_GEMINI_TTS_CALLS_PER_RUN` default 2 (1 per language), ffmpeg capability fail-fast, diagnose/preview steps `continue-on-error`, preview contact sheets uploaded as artifacts.
11. Keep `RENDER_VIDEOS=false` until the cloud render is verified.
12. Caption fonts (user-approved 2026-12-05 after a side-by-side preview): **Noto Nastaliq Urdu Bold** for Urdu captions (95 landscape / 108 vertical) and **Inter Bold 4.1** for English (62 / 70) and for Latin words inside Urdu lines (60 / 68). Configured only in `src/fonts.ts` (`CAPTION_FONTS`). Jameel Noori Nastaleeq was rejected: its license ("Free Of Charge For Urdu Lovers", OS/2 fsType=4 restricted embedding, no redistribution grant) does not allow committing it, and the cloud renderer needs the file in the repo. The Nastaliq file is a static wght=700 instance of the official notofonts/nastaliq **v3.007** variable font (fontTools `varLib.instancer`); v4.000 has taller win metrics and renders ~24% smaller at the same size. Both files are the real Bold face, so libass applies no faux bold (ASS Bold=-1 and Bold=0 render identically). Latin runs keep their adjacent spaces inside the Inter run (Nastaliq's space is ~0.13 em and collapses next to Latin). Estimator metrics in `src/fonts.ts` were measured by rendering each real cue of the autopilot-live-test UR/EN scripts plus a tall/long-word stress set with ffmpeg/libass on a black frame and taking the bright-pixel bounding box relative to the line box (PlayResY - MarginV); same-word `\N` pairs gave the line pitch. Re-measure if a font file changes. Workflow fail-fast: `npm run fonts:check -- --probe-ffmpeg` (file checks + libass must select both bundled faces with zero glyph fallback). The vertical phone mockup is 520x1040 (was 548x1096) so the title chip row fits above it.

---

## 6. CURRENT PROGRESS & STATE

**Gate 2 (2026-12-06): DONE - live.** Read-only preflight passed (AUTOPILOT_ENABLED=true, every ENABLE_* false, BACKLOG_ENABLED
unset, `production` environment empty, no open Issues, no active runs, 0 pending queue items; Meta token 84 days with all
permissions and 2/100 IG publishes used, LinkedIn 54 days). `ENABLE_LINKEDIN`, `ENABLE_FACEBOOK`, `ENABLE_INSTAGRAM` set to
`true` at repo level only. Simulation with the real variables: 0 retries, no second wave due (now / +7 d / +30 d), 0 new
candidates (wasooli skipped), backlog off. Approval mode stays on; the user approves every Announce.

**Settled facts of the day** (CLAUDE.md decisions 14-16): (1) queue waiter publishes wave 2 on time, cron is backup, one alert per
item >45 min overdue; (2) safe state save (`state:commit`, merge + retry, rescue branch + `state-push-failed` Issue that pauses
posting); (3) Facebook/Instagram duplicate check before every live post (LinkedIn cannot read its posts); (4) Phase E1 backlog
behind `BACKLOG_ENABLED`.

**Backlog (2026-12-06):** `brand/backlog.json` = `nust-concordia-app`, `hooklabs-ai`; flag still off. Both are recorded, never
announced, not skip-listed and pass eligibility. `hooklabs-ai.vercel.app` returns 200 (README 5.7 kB). nust-concordia-app: README
542 B, but its repo Website field `nust-concordia-app.vercel.app` is a dead Vercel deployment (404 DEPLOYMENT_NOT_FOUND); the
real site is `https://nust-concordia.vercel.app` (200). Eligibility only checks that a URL exists. Planned earliest dates once the
flag is on: nust-concordia-app 2026-12-06 19:00 PKT, hooklabs-ai 2026-12-13 19:00 PKT. Copy and narration of a backlog repo (also
a forced preview of one) say "a project I built earlier", never "new/just launched".

**Updated 2026-12-06 (Claude Code session, before Gate 2).** Everything below the Gate 2 blocks (2026-12-04) is history.

**Gate 1 / Phase D - live tests: DONE.** Throwaway repo `autopilot-live-test`, one platform at a time, temporary overrides
(window 00:00-23:59, wave 2 after 1 h, 3 posts/day). Facebook, LinkedIn and Instagram all passed in English and Urdu; the user
verified each post (Instagram UR and EN Reels with the AI content label, full caption, hashtags, disclosure; EN Reel
https://www.instagram.com/reel/DglETBZCXL7/ via run 47561661123) and then deleted all test posts.

**Settled since 2026-12-04** (CLAUDE.md decisions):
- Fonts final: Noto Nastaliq Urdu Bold + Inter Bold, set only in `src/fonts.ts`; workflows fail fast via `fonts:check -- --probe-ffmpeg` (decision 13).
- Gemini script retries send feedback naming the exact rejected tokens, code points and Unicode ranges (decision 2).
- Published videos use Gemini TTS only; on failure: skip video, post cards, Telegram alert, never spend money (decision 1, commit 345894b).
- Queue waiter (`queue-waiter.yml`, GITHUB_TOKEN only) publishes wave-2 items on time; cron is backup; one Telegram alert per item
  >45 min overdue (decision 14, commits 08c119f; dry-run rehearsal on a throwaway branch: kick -> waiter slept to the due time ->
  dispatched the queue -> next waiter exited; no alert misfire).
- G1-G5 (commit 8a55ade): Announce leaves wave-2 entries that have a queue item to the queue; the publish step re-checks
  `AUTOPILOT_ENABLED` after approval; blank-frame/coverage capture errors fall back to cards; COPY FALLBACK flag in the drafts
  message; a rejected approval gate sends a Telegram note instead of a failure Issue.
- Node 24 and checkout/setup-node/upload-artifact v7, download-artifact v8 in every workflow (commit 999764e).
- Safe state commits (decision 15): `npm run state:commit` replaces `git pull --rebase && git push` in announce, queue, cancel and
  reset workflows (5 attempts, per-record merge; on failure rescue branch + `state-push-failed` Issue that pauses publishing).
  Live Facebook/Instagram posts check the account for the same caption first. Verified on a throwaway branch under checkout@v7
  (plain push, and a push that lost a race: attempt 2 merged by record).
- Phase E1 backlog (decision 16) implemented behind `BACKLOG_ENABLED=false`.

**Production reset (2026-12-06): DONE.** Deleted `POSTING_WINDOW_LOCAL`, `SECOND_WAVE_DELAY_HOURS`,
`MAX_POSTS_PER_PLATFORM_PER_DAY` (code defaults 19:00-21:30, 60 h, 1/day); every `ENABLE_*` false; `production` environment has no
variables and no secrets (its `AUTOPILOT_ENABLED` shadow and `GEMINI_API_KEY` copy deleted; reviewer: the user); stray repo secrets
`AUTOPILOT_ENABLED` and `META_GRAPH_VERSION` deleted. gh-pages pruned (wasooli, signalmend, autopilot-live-test cards/media) and the
stale project copy removed; it now holds only CNAME, .nojekyll and index.html (Pages build OK, old URLs 404).
`autopilot-live-test`: on `brand/skip-repos.json`, repo made private (Vercel site still up; the portfolio already hides it),
`brand/test-repos.json` emptied. Gate 2 read-only simulation: 0 new repos, 0 retries, no second wave due; Meta token 84 days,
LinkedIn 54 days.

**Updated 2026-12-04 (Claude Code session).** Commits on `main` (all pushed): `c459bbc` docs (CLAUDE.md + this handoff), `023ee25` pinned approved scripts + mixed-script Urdu validator, `bdea6a5` media-URL readiness guard, `1300ce1` AI voiceover disclosure, `21660b6` final captions + video links in approval previews. 281/281 tests, typecheck 0.

**Phase A - video readiness: DONE.**
- First cloud render (run 47396757555) passed every pipeline check, but Gemini regenerated the scripts and the Urdu hook contained the mixed-script word "کلients". Fixed by pinning the approved scripts (`brand/approved-scripts/wasooli/{en,ur}.json`, used locally and in CI, bypass with `--regen-script` / `--regen`) and rejecting Latin letters glued to Urdu letters (plus non-whitelisted standalone Latin words) in Urdu spoken text.
- Second cloud render (run 47410398153): `[script:en|ur] using pinned approved script`, 0 Gemini script calls, cloud scripts byte-identical to the pins, 0 mixed tokens in any Urdu caption/spoken file, gemini-tts Charon, Fallback: no, EN 133 WPM / UR 160 WPM, total render 176 s (job 4m56s), avatar github-avatar, diagnose Overall PASS, no Urdu font warnings. Contact sheets: no gray padding, no caption overlap, Urdu RTL correct.
- English outro measured with ffmpeg signalstats: full-brightness outro card for ~2.4 s (28.7-31.1 s), identical to Urdu (33.0-35.4 s); the dim contact-sheet frames were sampling artefacts. No fix needed.
- `RENDER_VIDEOS=true` repo variable set 2026-12-04.

**Phase B - GitHub dry-runs:**
| Check | Result |
|---|---|
| queue:status (local) | PASS - queue empty |
| queue.yml dry_run=true | PASS - dryRun true, 0 executions, no state change |
| cancel_queue_item dry_run=true repo=wasooli | PASS - matched 0 items |
| cancel on a real entry | PASS - tested locally on a scratch QUEUE_FILE (dry-run match + real cancel -> status cancelled); state/queue.json untouched |
| failure Issue + Telegram | PASS - two deliberate harmless failures (cancel_queue_item with neither id nor repo) updated the single "Autopilot failed" Issue #1 with a Recent Failed Runs list; Telegram secrets present (masked) but delivery is not logged - user to confirm receipt; Issue #1 closed afterwards |
| keepalive | PASS - recent activity, no commit |
| linkedin-token-check | PASS - ok, 55 days remaining |
| meta-token-check | PASS - ok, 85 days remaining (expires 2027-02-27) |
| announce.yml dry_run=true repo=wasooli | prepare PASS; publish waits at the `production` approval gate. Only the user approves (Claude Code's approval attempt was correctly blocked). Re-triggered on `21660b6` as run 47418061196 |

**Phase C - pre-publish safety: DONE.**
1. Media-URL guard (`src/media-ready.ts`, wired into `runPublish`): before an enabled Facebook/Instagram/LinkedIn publisher is called (not in dry-run), every hosted media URL in the payload must return 200/206 with an image/* or video/* content type; polls every 15 s up to `MEDIA_READY_TIMEOUT_SECONDS` (default 300). On timeout the API is not called and the platform is recorded as a retryable failure. Previously only the Wave-2 queue did a one-shot check.
2. AI voiceover disclosure (`src/disclosure.ts`): video posts only (FB video, IG Reel, LinkedIn video) end with "Voiceover: AI-generated (text-to-speech)."; variable `AI_VOICEOVER_DISCLOSURE` (true default / false / custom text), passed in announce.yml and queue.yml.
3. Approval previews (`src/final-caption.ts`): the prepare run summary and the Telegram "Drafts ready" message list per Wave-1 platform/lang the primary format, the hosted video/card link, and the exact caption the publisher will send.

**Still open from section 8:** Telegram delivery of failure alerts to be confirmed by the user; caption sync drift numbers only on the run page; `brand/voice.md` personalization; optional cleanup items (stray secrets, gh-pages clutter, Node 24 action bump).

---

## 7. CODE, DRAFTS & ARTIFACTS

### 7.1 Commit + cloud render block (verbatim; run in Git Bash from the repo root)
```bash
R=WebDesigner786/social-autopilot
git add -A
if git diff --cached | grep -qE "^\+.*(AIza[0-9A-Za-z_-]{30,}|ghp_[0-9A-Za-z]{30,}|github_pat_[0-9A-Za-z_]{30,}|EAA[0-9A-Za-z]{40,}|BEGIN [A-Z ]*PRIVATE KEY)"; then
  echo "POSSIBLE SECRET IN DIFF - NOT COMMITTING"; git reset -q
else
  git commit -m "chore: harden cloud video workflow" && git pull --rebase && git push && {
    echo "--- starting cloud render ---"
    gh workflow run video.yml -R $R -f repo=wasooli -f voice_lang=all -f check_models=true
    sleep 15
    RUN=$(gh run list -R $R --workflow video.yml --limit 1 --json databaseId -q '.[0].databaseId')
    echo "run id: $RUN"
    gh run watch $RUN -R $R --exit-status
    gh run view $RUN -R $R
    rm -rf ~/cloud-video && gh run download $RUN -R $R -D ~/cloud-video
    find ~/cloud-video -type f | head -50
    gh run view $RUN -R $R --log > ~/cloud-run.log 2>&1
    grep -nE "generateContent|Script Source|Fallback:|Provider:|avatar|Stage Timings|capture|compose|export|total|ContentCoverage|BlankFrame|Overall diagnostics|attempt [0-9]/" ~/cloud-run.log | head -70
  }
fi
```
Note: the cloud runner has no cached voiceover/scripts, so it regenerates script (Gemini text) + TTS (≤2 Gemini TTS calls). Script validation on the cloud may differ from local approved scripts — compare against section 4. If TTS/script fall back, tune before enabling.

### 7.2 Secret-scan regex used in commit blocks
`^\+.*(AIza[0-9A-Za-z_-]{30,}|ghp_[0-9A-Za-z]{30,}|github_pat_[0-9A-Za-z_]{30,}|EAA[0-9A-Za-z]{40,}|BEGIN [A-Z ]*PRIVATE KEY)`

### 7.3 Voice-then-render sequence used locally (reuse approved script)
```bash
mkdir -p ~/frames
for L in en ur; do
  DRY_RUN=false npm run voice -- wasooli --lang $L --reuse-script 2>&1 | tail -30 | tee ~/frames/voice_$L.log
done
if grep -q "Fallback: yes" ~/frames/voice_en.log ~/frames/voice_ur.log; then
  echo "TTS FELL BACK - STOP, DO NOT RENDER"
else
  DRY_RUN=false npm run video -- wasooli --lang all 2>&1 | tail -45
  npm run video:diagnose -- wasooli 2>&1 | tail -55
  DRY_RUN=false npm run video:preview -- wasooli 2>&1 | tail -14
fi
```
(An earlier version printed a garbled echo because of `!!`; avoid `!` in double-quoted echo strings.)

### 7.4 Media hygiene commands already executed
`printf '\nmedia/\n' >> .gitignore; git rm -r --cached media; git add .gitignore; git commit -m "chore: stop tracking rendered media"; git pull --rebase && git push`
Host check: `curl -sI https://media.m-abdullah.me/media/wasooli/en/vertical.mp4` → 200 video/mp4, Accept-Ranges bytes.
Fallback model: `gh variable set GEMINI_FALLBACK_MODEL -R WebDesigner786/social-autopilot --body "gemini-3.6-flash"` and `grep -q '^GEMINI_FALLBACK_MODEL=' .env || printf '\nGEMINI_FALLBACK_MODEL=gemini-3.6-flash\n' >> .env`.

### 7.5 Antigravity prompts from this chat
The exact prompt texts pasted into Antigravity were only visible truncated in screenshots, so they cannot be reproduced verbatim. Their requirements and outcomes are preserved here as specs:
1. **Visual defects:** wait for load/networkidle/visible heading/fonts before recording; trim leading blank footage; blank-frame detector + up to 2 capture retries (`BlankFrameCaptureError`); mockups moved strictly above caption zones (landscape browser viewport 420,110 1080×628; vertical phone viewport 266,148 548×1096) with `assertMockupClearOfCaptions`; opaque outro (3.2 s default, fadeblack); no mid-list tagline truncation; vertical uses phone capture ~68% / desktop ~32%.
2. **Script validation:** 3 attempts, explicit word-count feedback, per-attempt logging (no secrets), fallback model on last retry, keep template-fallback gate; dev-tool filtering of `techStack`.
3. **Urdu quality + pacing:** Urdu prompt rules (natural Urdu, banned "یاد کروانا", 5-part structure, ≤18-word sentences, faithful Roman caption with equal sentence count), validators (product name in caption, benefit sentence, CTA), Urdu speaking pace 160 WPM, word range 80–120.
4. **Regression + diagnostics:** English single-source captionScript; fallback model on final retry; skip TTS for template scripts; template grammar/dedup; `video:diagnose` tool (frame deltas, duplicate frames, filter-graph scan, capture-vs-mockup size).
5. **Mobile/URL/reuse/punctuation:** mobile profile 390×780 + one lanczos upscale; content-coverage guard; scrollY timeline; URL pronunciation; `--reuse-script`; sentence-end punctuation group breaks.
6. **Cloud hardening:** see video.yml summary in section 6 (+ `models:check`).

### 7.6 Draft: next Antigravity prompt (only if cloud render shows problems)
Write after seeing the cloud log; likely candidates: Urdu captions not rendering on Linux (check fontsdir loads Noto Naskh), avatar `monogram-fallback`, TTS/script fallback, timeout, models:check non-200.

---

## 8. OPEN QUESTIONS, BLOCKERS & LOOSE ENDS

Resolved since 2026-12-04: cloud render, media-URL guard, AI-voice disclosure, approval previews with video links, stray secrets,
gh-pages clutter, Node 24 bump, pinned approved scripts, scheduled-run unreliability (waiter), state-push races (decision 15).

1. GitHub delivers scheduled runs late or not at all on this repo (~10% of queue crons). The waiter covers the queue; Announce and
   detect still rely on their crons (acceptable: new repos are not time-critical).
2. `checkout@v7` state pushes were verified on a throwaway branch; the first production state push happens with the first real post.
3. LinkedIn cannot be checked for an existing post (no r_member_social); a lost LinkedIn record is covered only by the state-push lock.
4. `brand/voice.md` should be edited by the user to reflect his real voice.
5. Phase E1: open question from the plan, whether backlog posts use video or cards only (currently: same as a new repo).
6. Caption drift up to ~0.5-0.9 s on some Urdu cues; Whisper alignment optional.

---

## 9. NEXT STEPS & LEFTOVER TASKS (in order; one checkpoint at a time)

1. ~~GATE 2~~ done 2026-12-06 (section 6).
2. **nust-concordia-app Website field (user):** GitHub repo -> About -> Website = `https://nust-concordia.vercel.app` (the current
   value is a dead deployment). Optionally add a description.
3. **Backlog previews:** forced Announce dry-run `repo=nust-concordia-app` (the user rejects the gate). Note: a dry run generates
   scripts and captions but renders no audio/video; the videos and frames come from a Render Project Video run (no gh-pages
   publish). Report scripts word for word, captions, frames, character check, media links, fallback warnings. After the user
   approves or edits the scripts, pin them in `brand/approved-scripts/nust-concordia-app/{en,ur}.json`; then the same for hooklabs-ai.
4. **Then** set `BACKLOG_ENABLED=true` (user decision). Max 1 per week, approval gate, queued into the window.
5. **First real announcement of a new repo:** approve only after reading the Telegram drafts (COPY FALLBACK flag, captions, video
   links). Watch that the publish job's state push succeeds and a Queue Waiter run starts for wave 2.
6. **Phase E next** (plan order): release posts, weekly digest, veto mode (docs/phase-e-plan.md).
7. Polish: Whisper alignment (optional), Jummah-aware scheduling, `brand/voice.md`.

---

# APPENDIX A — FULL PREVIOUS HANDOFF (2026-11-30), VERBATIM

# HANDOFF — social-autopilot: free autonomous social-media pipeline (LinkedIn / Facebook / Instagram, English + Urdu video)

Date of handoff: Monday, 2026-11-30
Owner: Muhammad Abdullah (GitHub user `WebDesigner786`, portfolio https://m-abdullah.me)
Built with: Antigravity IDE agent ("Gemini 4 Neon") on Windows + Git Bash; Claude acted as planner/guide and wrote the prompts the user pasted into Antigravity.

NOTE ON SECRETS: this file contains no tokens or secrets. Never paste tokens, `.env` contents, `.secrets.local` contents or the Meta/LinkedIn secrets into any chat. Names of secrets/variables are listed; values are not.

---

## 1. HOW TO RESUME (STARTER MESSAGE)

Copy-paste this into a new Claude chat together with this attached file:

```
I'm continuing a long project from a previous chat. The attached file (handoff-social-autopilot-2026-11-30.md) is a complete handoff of everything we did and decided. Please:

1. Read the ENTIRE attached file before replying.
2. Adopt every preference, constraint and standing instruction in sections 3 and 5 (do not re-litigate settled decisions).
3. Reply in 2-3 sentences confirming you're ready and stating where we stopped.
4. Immediately proceed with the first item under "9. NEXT STEPS & LEFTOVER TASKS" — guide me step by step, one checkpoint at a time, tell me exactly what to run/click, and ask me for the specific screenshot or terminal output you need to verify the step.

Important: never ask me to paste tokens, secrets or .env contents. You cannot hear audio, so ask me to describe how voiceovers sound. If I send screenshots, read them carefully. I paste prompts into Antigravity (my coding agent) and bring you its summaries and my screenshots.
```

---

## 2. SESSION OVERVIEW & CORE OBJECTIVE

### What we were working on
Building, entirely on free tiers ($0), an autonomous system called **social-autopilot** (GitHub repo `WebDesigner786/social-autopilot`, public) that:

1. Detects when a new eligible public repo appears on the user's GitHub (the user's portfolio https://m-abdullah.me automatically lists those repos).
2. Generates a project "brief", writes platform-specific posts with Gemini (in the user's voice; English, Roman Urdu and Urdu).
3. Renders branded image cards (live-site screenshots in browser/phone mockups), a 5-slide carousel, story/cover images.
4. Generates a voiceover (Gemini TTS, Urdu + English) and a short video (Playwright live-site recording + ffmpeg, burned-in word-by-word captions, ducked CC0 music).
5. Hosts media publicly via GitHub Pages and publishes to LinkedIn (personal profile), Facebook Page and Instagram (feed + Reels + carousel), with per-platform fallbacks.
6. Uses "Plan B" scheduling: both languages go to every platform but staggered (Wave 1 now, Wave 2 after ~60 hours, inside 19:00–21:30 Asia/Karachi, max 1 post/platform/day).
7. Sends Telegram notifications; opens one GitHub Issue on failures; has a kill switch; requires one approval click (GitHub Environment `production`) per announcement.

Other platforms: X is paid (optional, deferred); WhatsApp has no free official posting API (manual forward via Telegram message); YouTube Shorts module exists but is disabled (unaudited API projects upload as private).

### Overarching goal
"100% free autonomous setup that keeps me socially engaged while I'm not there, so I save my time for building things": automatic posts, stylish dedicated images, voiceovers, and (as far as free tools allow) video per repo.

### Definition of "done"
- A brand-new public repo with a live website URL is detected within hours (cron every 6 h), a draft set (copy in EN/Roman Urdu/Urdu, cards, carousel, EN+UR videos) is produced automatically, the user approves once (or later: auto-publish with a cancel window), and posts appear on LinkedIn, Facebook Page and Instagram exactly once per platform per language, staggered per Plan B, with Telegram alerts and no duplicate posts.
- Verified end to end on a throwaway repo, with all platform flags enabled, then cleaned up.
- Later extras: backfill queue for old repos, weekly build-in-public digest, release-triggered posts, auto-publish mode, extra free platforms (Bluesky/Mastodon/Threads/Dev.to), engagement helper (reply drafts the user approves), analytics report.
- Videos/cards must look good (user was unhappy with early cards and video; fixes were applied but visual re-check is pending).

---

## 3. USER PREFERENCES, MEMORIES & CONSTRAINTS

### Saved memory about this project (user's memory store, file /areas/social-autopilot.md)
- Building a social-media automation repo, WebDesigner786/social-autopilot, with Antigravity, to announce new projects from the m-abdullah.me portfolio automatically.
- Wants it 100% free and autonomous across WhatsApp, Facebook, X, LinkedIn and Instagram, so time is saved for building.
- Has Google AI Pro.
- Phases 1–6 done: repo detection, Gemini copy, image cards, approval gate, LinkedIn, Facebook Page and Instagram posting all working (confirmed live posts).
- Unhappy with the current image cards; wants better designed images, voiceovers and AI-generated humanized videos per repo, at $0.
- Wants the post-Phase-6 phases reworked into something extraordinary built through Antigravity.
- Phase 7 (failure alerts, kill switch, keep-alive, Telegram notifications) built by Antigravity; Telegram and platform secrets added to GitHub.
- Phase 8 (project brief and brand voice) and Phase 9 (card redesign v2 with live-site screenshots and carousel) done; next planned: voiceover, video studio, media hosting and video publishing, scheduling and auto-publish, extra platforms.
- Phases 10–12 built (script and voiceover, video studio, media hosting and video publishing); after comparing voices, picked Gemini TTS as the best Urdu voice.
- Chose plan B for voiceover languages: post both English and Urdu videos on every platform, staggered a few days apart rather than at the same time.
- Set local .env and GitHub variables through the CLI; brief-quality, slideshow-layout and script-resilience fixes applied in Antigravity; moving the work to a fresh chat with a handoff file.

### User profile (relevant parts)
- Full-stack web developer, AI-integrated app builder, aspiring solo SaaS founder. Stack: Next.js, React, TypeScript, Tailwind CSS, Framer Motion. Live portfolio at m-abdullah.me (portfolio screenshot: "BSCS @ NUST SEECS • Pakistan", Islamabad; "Aspiring Software Engineer & SaaS Builder"; has an AI chat widget "Mini Abdullah").
- Location: Islamabad, Pakistan (timezone Asia/Karachi, UTC+5, no DST). Audience includes Urdu/Roman-Urdu speakers.

### Working style / formatting preferences observed
- Wants **step-by-step guidance** and **consecutive, copy-paste prompts for Antigravity** (in code blocks), one phase at a time, each with a "Done when" check. Explicitly asked: "cover everything in detail to avoid issues and ambiguities."
- Communicates tersely, often with screenshots (terminal output, GitHub UI, Antigravity summaries). Wants Claude to read screenshots carefully and say exactly what is wrong / what to do next.
- Wants everything **$0**, automatic, "extraordinary" quality; wants things working "100%", live on GitHub (not on a local server).
- Expects honesty about what is not possible for free (e.g. talking-head AI avatars, X posting, WhatsApp Status API). Accepts "approval mode" for now.
- Windows 11, Git Bash (MINGW64), project folder `D:\social-autopilot\social-autopilot`, GitHub CLI available (`gh`) — user set variables via CLI. Antigravity agent label: "Gemini 4 Neon".
- Style rules for Claude responses in this chat: warm, direct, concise-but-complete; tables/lists fine for multi-part content; prompts in fenced code blocks; end with what Claude needs from the user next (specific screenshot/output). No flattery.

### Technical / safety constraints (standing)
- Never paste tokens/secrets in chat; rotate any token that appears in a screenshot (a LinkedIn access token DID appear in a screenshot earlier in the chat — see Open Loose Ends).
- `.env` and `.secrets.local` must stay gitignored; delete `.secrets.local` after copying values to GitHub.
- Claude **cannot hear audio** — must say so and ask the user to describe voice quality or paste scripts; Claude can read Urdu text. Claude can view image frames/contact sheets the user uploads.
- Antigravity (the coding agent) also cannot hear/see quality; prompts tell it "don't claim anything sounds/looks good; report only what you measured."
- ToS compliance: **no auto-liking, following, commenting or DMs**; no scraping; media/screenshot capture only for the user's OWN deployments (respect robots.txt).
- Facebook API can only post to a **Page**, not a personal profile; Instagram must be Professional and linked to that Page; LinkedIn posts to the personal profile.
- Instagram API accepts **JPEG only** for images (never PNG); media must be at a **public URL**.
- Standing project rules written into `AGENTS.md` (verbatim in section 7, Phase 0).
- Keep approval mode (GitHub Environment `production` required reviewer, "Prevent self-review" OFF) until drafts have been consistently good for a few weeks; then consider auto-publish with a cancel window.
- Platform AI-content disclosure: unverified whether Meta/LinkedIn require labeling AI voice; suggested to check current rules and consider mentioning "AI voiceover" in captions.

---

## 4. KEY FACTS, DATA & REFERENCE DETAILS

### 4.1 Accounts, URLs, paths
| Item | Value |
|---|---|
| GitHub user | `WebDesigner786` |
| Automation repo | https://github.com/WebDesigner786/social-autopilot (public; branch `main`; Pages branch `gh-pages`) |
| Local path | `D:\social-autopilot\social-autopilot` (Git Bash: `/d/social-autopilot/social-autopilot`) |
| Portfolio | https://m-abdullah.me (Vite + React + TypeScript, hosted on **Vercel**; uploaded zip `m-abdullah.zip` was analysed) |
| Portfolio data source | Repos fetched live from GitHub API for `WebDesigner786` (public, non-fork, non-archived); `src/hooks/useGitHubRepositories.ts`, `src/data/portfolioData.ts`, `api/repo-summary.js` (Gemini-powered summaries; env `GEMINI_API_KEY` already used in Vercel) |
| Test project (already announced) | repo `WebDesigner786/wasooli`, live site https://wasooli-gold.vercel.app — "WhatsApp-first receivables copilot for Pakistani freelancers"; stack Next.js, TypeScript, Tailwind CSS, Supabase, Zod, TanStack Query, Lucide Icons |
| Existing repos at baseline | 21 repos recorded without announcing (examples seen: ab-hogi-parhai, python-learning-journey, sundering, signalmend, NUST_SEECS_HMS, wasooli, WebDesigner786.github.io, social-autopilot itself) |
| Baseline recorded | 2026-11-28T16:32:56Z (state/posted.json) |
| Telegram | Bot named "Abdullah Autopilot" (created via @BotFather); messages "Drafts ready (DRY RUN)" and "Published (DRY RUN)" arrived successfully |
| LinkedIn Page (needed for dev app) | "Muhammad Abdullah \| Web Developer", public URL slug `abdullah-pro` |
| LinkedIn developer app | "Abdullah Autopilot"; products: **Share on LinkedIn** + **Sign In with LinkedIn using OpenID Connect**; scopes `openid profile w_member_social`; redirect URI `http://localhost:3000/callback`; Client ID as read from screenshots: `78h7vr90e1xx2s` (not secret; verify) |
| LinkedIn token | First token issued 2026-11-28; expiry printed `2027-01-28T08:16:26.514Z` (~60 days). **Unconfirmed whether the user revoked/re-issued it after it appeared in a screenshot.** |
| Meta developer app | "Abdullah Autopilot", App ID `1876777890174047` (from URL; business_id in URL 1331346488954997), **Development mode / Unpublished**; use cases added: "Manage messaging & content on Instagram", "Manage everything on your Page" (+ unused: Embed content, Threads API, Live Video API). Uses **API setup with Facebook login** (Meta calls it "legacy" but it still works; "Unified login" NOT used) |
| Facebook Page | "Muhammad Abdullah - Web Developer" (posts show "Published by Abdullah Autopilot") |
| Instagram | Professional account `webmasterpro786`, linked to the Page |
| Live posts that exist | Wasooli announced on LinkedIn (personal profile), Facebook Page, Instagram feed (all three recorded `ok` in state/posted.json) — user accepted them as good |
| GitHub Pages | Source: Deploy from branch `gh-pages` / `(root)`. Earlier Pages screen said "Your site is live at http://m-abdullah.me/social-autopilot/" (because custom domain `m-abdullah.me` is attached to the user site `WebDesigner786.github.io`, so project sites are served under that domain, and that domain actually points to Vercel's SPA, returning the portfolio HTML for media paths). **Latest evidence (curl):** `https://webdesigner786.github.io/social-autopilot/cards/wasooli/portrait.jpg` → `HTTP/1.1 301` with `Location: https://media.m-abdullah.me/cards/wasooli/portrait.jpg` → then `HTTP/1.1 200 OK` (headers after that cut off by `head -20`; content-type not yet seen). So it appears a `media.m-abdullah.me` custom domain is now attached to the social-autopilot Pages site. NOT yet confirmed: content-type `image/jpeg`, HTTPS enforcement, that `MEDIA_PUBLIC_BASE_URL` is set, and that a video URL plays. |

### 4.2 Environment / tooling
- Node 20+, TypeScript (ESM, strict), vitest; ffmpeg installed locally via `winget install Gyan.FFmpeg` (needed new terminal); Playwright chromium via `npx playwright install chromium`.
- GitHub Actions (free for public repos), ubuntu-latest runners (ffmpeg pre-installed; workflows install fonts + chromium).
- Dependencies Antigravity reported: typescript, @types/node, tsx, vitest, zod, satori, @resvg/resvg-js, sharp, @fontsource/geist, playwright, node-edge-tts@^1.2.12 (MIT). Bundled assets: `assets/fonts/NotoNaskhArabic.ttf` (SIL OFL 1.1, with OFL.txt), CC0 music `assets/music/soft-horizon.wav`, `assets/music/pulse-minimal.wav` (generated by `scripts/generate-cc0-music.ts`), `assets/LICENSES.md`, `docs/avatar-lane.md`.
- API/model/version names (as reported by Antigravity; **not independently verified by Claude**): Gemini copy/script/brief model `gemini-3.5-flash-lite`; Gemini TTS model `gemini-3.8-flash-tts` with voice `Charon` (called via `POST /v1beta/interactions` per Antigravity); recommended fallback text model `gemini-3.6-flash` (env `GEMINI_FALLBACK_MODEL`); LinkedIn REST `LinkedIn-Version: 202611` (+ `X-Restli-Protocol-Version: 2.0.0`); Meta Graph API `v27.0`.
- Gemini TTS caveats: Urdu is **not** on Google's officially listed supported languages for that model (works well per user's listening test); no word-level timestamps (timing estimated); free tier has rate/day caps and Google says free-tier data may be used to improve its products (fine for public repo text; never send private content).
- Edge TTS (`node-edge-tts`) uses Microsoft's unofficial Read Aloud endpoint (can break/rate-limit); default voices `en-US-AndrewNeural` (English), `ur-PK-AsadNeural` / `ur-PK-UzmaNeural` (Urdu); Piper is an offline fallback (needs binary + models; more robotic; no word timestamps).
- Git Bash cannot render right-to-left Urdu correctly (prints reversed/garbled) — inspect Urdu in an editor (`voice.json`, `captions.srt`).

### 4.3 Repo layout (as reported by Antigravity — verify with `git ls-files`)
- `src/`: github.ts, state.ts, env.ts, copy.ts, brief.ts, script.ts, voice.ts, pronunciation.ts, gemini.ts (retry/backoff/fallback model), card.ts, card-templates.ts, card-palette.ts, screenshot.ts, video.ts, video-slides.ts, video-preview.ts, variants.ts, lang-plan.ts, schedule.ts, queue.ts, similarity.ts, media-host.ts, notify.ts, redact.ts, failure-issue.ts, token-expiry.ts, meta-token-check.ts, run.ts; `src/platforms/`: types.ts, index.ts, linkedin.ts, facebook.ts, instagram.ts, x.ts (stub), youtube.ts (disabled), meta-shared.ts; `src/cli/*` (baseline, detect, copy, card, contact-sheet, brief, voice, voice-compare, voice-sync-check, video, video-preview, media-publish, queue-status, queue-process, queue-cancel, report-failure, check-linkedin-token, check-meta-token).
- `scripts/`: linkedin-auth.ts, meta-token.ts, generate-cc0-music.ts. `brand/`: voice.md, pronunciation.json, (optional avatar.png). `briefs/<repo>.json`, `cards/<repo>/…`, `media/<repo>/{en,ur}/…`, `state/posted.json`, `state/queue.json`, `tests/*`, `AGENTS.md`, `README.md`, `.env.example`.
- npm scripts (reported): baseline, detect, copy, card, contact-sheet, brief, voice, voice:compare, voice:sync-check, video, video:preview, media:publish, queue:status, queue:process, queue:cancel, run:prepare, run:publish, report:failure, check:linkedin-token, check:meta-token, auth:linkedin, auth:meta, typecheck, test.
- Workflows: `detect.yml`, `announce.yml` (jobs: gate → prepare → publish (environment `production`, needs approval) → notify-failure), `video.yml`, `queue.yml` (cron `0 */2 * * *`), `cancel-queue-item.yml` (workflow_dispatch inputs id/repo/dry_run), `linkedin-token-check.yml` (daily 08:00 UTC; opens Issue 7 days before expiry), `meta-token-check.yml` (weekly Mon 09:00 UTC; `/debug_token`; Issue if invalid or expiring within 14 days), `keepalive.yml` (monthly `0 6 1 * *`; empty commit `chore: keepalive [skip ci]` only if no commit in 45 days). All workflows: `gate` honouring `AUTOPILOT_ENABLED`, concurrency groups (`cancel-in-progress: false`), `timeout-minutes: 20`, failure Issue "Autopilot failed" (one issue, updated with last 10 failures).
- `announce.yml` inputs: `repo` (force-announce), `dry_run` (default true), plus voice/video options. `video.yml` input `publish_gh_pages`, `all` language option, `force_voice`.

### 4.4 Secrets and variables (GitHub → Settings → Secrets and variables → Actions)
**Secrets (11, names only):** `GEMINI_API_KEY`, `LINKEDIN_ACCESS_TOKEN`, `LINKEDIN_PERSON_URN`, `LINKEDIN_TOKEN_EXPIRES`, `META_PAGE_ID`, `META_PAGE_TOKEN`, `META_IG_USER_ID`, `META_APP_ID`, `META_APP_SECRET`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`. (`GITHUB_TOKEN` is automatic.) Ignore `YOUTUBE_CLIENT_ID/SECRET/REFRESH_TOKEN` (YouTube disabled). LinkedIn Client ID/Secret are local-only (used by `npm run auth:linkedin`).

**Variables the user was told to set (done via `gh` CLI per the user — verify with `gh variable list -R WebDesigner786/social-autopilot`):**
`AUTOPILOT_ENABLED=true`; `ENABLE_LINKEDIN=false`, `ENABLE_FACEBOOK=false`, `ENABLE_INSTAGRAM=false`, `ENABLE_X=false`, `ENABLE_YOUTUBE=false` (flip to `true` per platform during live tests/go-live); `RENDER_VIDEOS=false` (until videos verified; the code default in announce.yml is "true"); `GEMINI_TTS_MODEL=gemini-3.8-flash-tts`; `GEMINI_TTS_VOICE=Charon`; `VOICE_PROVIDER_EN=gemini-tts`; `VOICE_PROVIDER_UR=gemini-tts`; `MAX_GEMINI_TTS_CALLS_PER_RUN=2`.
**Recommended but NOT confirmed set:** `GEMINI_FALLBACK_MODEL=gemini-3.6-flash` (Antigravity's recommendation), `MEDIA_PUBLIC_BASE_URL=https://media.m-abdullah.me` (if the media subdomain is the final host).
**Defaults left unset (code defaults):** `GEMINI_MODEL`(gemini-3.5-flash-lite), `LANG_PLAN`({"linkedin":["en"],"facebook":["ur"],"instagram":["ur"]} plus x/youtube defaults in code), `SECOND_WAVE_DELAY_HOURS`(60), `SECOND_WAVE_PLATFORMS`(linkedin,facebook,instagram), `POSTING_WINDOW_LOCAL`(19:00-21:30), `POSTING_TIMEZONE`(Asia/Karachi), `MAX_POSTS_PER_PLATFORM_PER_DAY`(1), `QUEUE_PRE_ALERT_MINUTES`(125), `QUEUE_RETENTION_SAFETY_DAYS`(7), `MEDIA_RETENTION_DAYS`(30), `MEDIA_GH_PAGES_BRANCH`(gh-pages), `MAX_TTS_CALLS_PER_RUN`(4), `CAPTION_ALIGN`(silencedetect), `URDU_CAPTION_SCRIPT`(auto), `VOICE_LANG`, `VOICE_PROVIDER`(auto), `VOICE_NAME`/`VOICE_RATE`/`VOICE_PITCH`(leave blank — Edge-only tuning), `LINKEDIN_API_VERSION`(202611), `META_GRAPH_VERSION`(v27.0), `YOUTUBE_API_AUDITED`, `YOUTUBE_PRIVACY_STATUS`.
**Local `.env` (never on GitHub):** see section 7 for the exact block. Keep `DRY_RUN=true` locally and override per command with `DRY_RUN=false npm run …` (with `DRY_RUN=true`, baseline/voice/video/preview commands only print plans and write nothing — this bit the user several times).
**GitHub settings required:** Actions → General → Workflow permissions = Read and write; Environments → `production` with the user as required reviewer and **Prevent self-review OFF**; Issues enabled; Pages = branch `gh-pages` / root; repo public.

### 4.5 Behaviour specs worth remembering
- **Eligibility:** public, non-fork, non-archived, has live website URL (homepage field, or deployment host link in README: vercel.app, netlify.app, github.io, pages.dev, onrender.com, railway.app, fly.dev, web.app, firebaseapp.com, herokuapp.com …) AND (description or README > 300 chars); topic `announce` overrides for any non-fork public repo; `backfill` topic planned. Max 1 candidate per run. State records a repo only after ≥1 enabled platform returns `ok` (all-skipped/dry-run/all-failed = unrecorded, picked up again).
- **State:** `state/posted.json`: repoId → {name, announcedAt, platforms:{linkedin:"ok"|"failed: …"}, formats:{platform:{"video:en"|"video:ur"|"carousel:en"|"image:en"…}}, queue?, originalLang?}. `state/queue.json` (version 1): items {id (`<repo>:<platform>:<lang>:<format>`), repo, platform, language, format, dueAt, status, attempts, createdAt, preAlertSentAt…}. Legacy entries count as original `en` variant. Never edit posted.json by hand for Wasooli (it must stay recorded as posted).
- **Cards:** JPEG only (< 1 MB each): `portrait.jpg` 1080x1350, `landscape.jpg` 1200x630, `story.jpg` 1080x1920, `carousel-1-problem … carousel-5-cta.jpg` 1080x1350. 4 layouts (hero-screenshot, split-text-phone, stat-grid, minimal-typography), deterministic by FNV-1a hash of repo name; WCAG contrast enforced; personal brand strip (Muhammad Abdullah, m-abdullah.me, avatar from BRAND_AVATAR_PATH / brand/avatar.* / GitHub photo / "MA" monogram). Public URL pattern for cards in `main`: `https://raw.githubusercontent.com/WebDesigner786/social-autopilot/main/cards/<repo>/<file>.jpg`; hosted pattern: `<MEDIA_PUBLIC_BASE_URL>/cards/<repo>/<file>` and `<base>/media/<repo>/<lang>/<file>` (verify actual gh-pages tree with `git ls-tree -r --name-only origin/gh-pages`).
- **Video:** per language folder `media/<repo>/<lang>/`: `vertical.mp4` 1080x1920, `landscape.mp4` 1920x1080, `teaser-15s.mp4`, `voice.mp3`, `voice.json`, `captions.srt`, `captions-vertical.ass`, `captions-landscape.ass`, `caption.txt/json`, `video.json`. H.264/AAC, < 100 MB, 30–45 s, -16 LUFS voice, ducked CC0 music, word-by-word highlighted captions, Urdu RTL captions via bundled Noto Naskh Arabic (falls back to Roman Urdu if libass/fribidi/harfbuzz/font missing or `URDU_CAPTION_SCRIPT=roman`). Capture: Playwright records the LIVE site (desktop 1440x900 + mobile 390x844), blocks non-GET requests/forms, only user-owned deployments, respects robots.txt; falls back to a **Ken Burns slideshow of dedicated 1080x1920/1920x1080 slides** (zoom 1.00→1.06 max, caption-safe zones: vertical content x84..996 y150..1220, caption zone x70..990 y1290..1560 (Reels UI below y=1540); landscape content x110..1810 y68..735, caption zone x120..1800 y780..1000; pixel-bounds guard fails render if text intersects caption zone; no "…" ellipses).
- **Voice:** spoken text for ur/roman-ur is Urdu script (pronunciation dictionary `brand/pronunciation.json`, 49 Urdu respellings seeded); Roman Urdu used only for captions. Provider chains: en default `edge-tts → piper` (user set `VOICE_PROVIDER_EN=gemini-tts` → `gemini-tts → edge-tts → piper`); ur `gemini-tts → edge-tts → piper`. Cache validated by 6 fields (provider, voice, model, rate, pitch, spokenTextHash); `--force-voice` bypasses. Caption timing: `silencedetect` anchoring + char-weight distribution (`CAPTION_ALIGN=silencedetect`); optional Whisper aligner (disabled). Urdu defaults rate -8%, pitch +0Hz (Edge only).
- **Script/brief rules:** zod validation; retry/backoff on 503/429/500 (4 attempts, 10s→20s→40s with jitter, 90 s cap, honours Retry-After) then optional `GEMINI_FALLBACK_MODEL`, then deterministic template. `scriptSource` ∈ gemini | gemini-fallback-model | template is recorded; `template` ⇒ **video skipped** unless `FORCE_TEMPLATE_VIDEO=true` (cards still publish; "TEMPLATE FALLBACK" warning in run summary and Telegram). Brief validator rejects file names/dotfiles/“repository layout”/“manifest”/commit messages/raw URLs/ellipses; priority: live homepage → README product sections → package description.
- **Publishers:** LinkedIn: Images API + Posts API, Videos API (init, chunked PUT with ETags, finalize, poll), multiImage; token 401 ⇒ "token expired, re-run npm run auth:linkedin". Facebook: `POST /{page-id}/photos` (url+caption), video via `graph-video.facebook.com/{ver}/{page-id}/videos` (`file_url`). Instagram: image/carousel containers, Reels (`media_type=REELS`, `video_url`, `share_to_feed=true`, 3–90 s, poll up to 180 s), cover images (Wave 1 cover `story.jpg`, Wave 2 `carousel-2-solution.jpg`). Fallback chain video → carousel → image, with Telegram alert. YouTube Shorts module exists, disabled by default.
- **Plan B defaults:** Wave 1: LinkedIn=en, Facebook=ur, Instagram=ur. Wave 2 (+60 h, next time inside 19:00–21:30 Asia/Karachi with jitter): the alternate language on each platform. Max 1 post per platform per local day across all repos (oldest first). One approval covers both waves; Telegram summary at approval, pre-alert ~125 min before each queued item; cancel via workflow `cancel_queue_item` (id or repo); auto-skip if Wave-1 post failed/was deleted or kill switch off; caption similarity guard (Jaccard 3-gram threshold 0.65, one regeneration then block+alert); media retention guard keeps hosted media for pending queue items.
- **Costs/limits:** Pages: 1 GB site, 100 MB/file, ~100 GB/month bandwidth soft, ~10 builds/hour soft. X (if ever enabled): pay-per-use; plain post ≈ $0.015, post containing a URL ≈ $0.20 (from a web search earlier in chat; verify). Gemini free tier caps unknown/changeable. LinkedIn tokens ~60 days (self-serve apps have no refresh); Meta long-lived page token + weekly `/debug_token` check.
- **Test status reported by Antigravity (latest):** `npm run typecheck` 0 errors; `npm test` 18 files, **204/204** tests passed (mocked tests; no real API verification).

### 4.6 Observed evidence from the last session (latest first)
- Antigravity completed: layout fix (dedicated slides, caption zones, no ellipsis, `video:preview`), brief fix (product-first, regenerated `briefs/wasooli.json`: oneLiner "Wasooli is a WhatsApp-first receivables copilot built for Pakistani freelancers, consultants, and micro-agencies to create PKR invoices in 60 seconds and collect payments faster with polite, scheduled reminders."; problem "Freelancers often struggle to track late payments and spend unnecessary time chasing clients on WhatsApp without a structured workflow."; features: 1) Create professional PKR invoices in 60 seconds 2) Share clean payment links featuring Raast QR, IBAN, JazzCash, and EasyPaisa details 3) Manage scheduled WhatsApp payment reminders in English, Roman Urdu, and Urdu 4) Track payment collections and send instant thank-you receipts with one tap 5) Utilize per-invoice pause and auto-stop controls for flexible reminder management; techStack: Next.js, TypeScript, Tailwind CSS, Supabase, Zod, Vitest — **"Vitest" is a dev tool and should be removed from techStack**), and script resilience (retry/backoff, fallback model, template video gate).
- User ran `DRY_RUN=false npm run voice -- wasooli --lang ur --force-voice` → provenance: provider gemini-tts, voice gemini-3.8-flash-tts:Charon, rate -8%, pitch +0Hz, cache miss, Fallback: no; Urdu script source `gemini`, 78 words, actual 32.2 s. An earlier ur run used `fallback` script because Gemini returned HTTP 503 ("high demand").
- User ran `DRY_RUN=false npm run voice -- wasooli --lang en --force-voice` → TTS gemini-tts OK, **but script source `fallback`**: "Validation failed: captionScript: captionScript has 41 words; expected roughly 65-110 words".
- User ran `DRY_RUN=false npm run video -- wasooli --lang all` → English video RENDERED (live-playwright capture, no fallback; voice gemini-tts Charon; `scriptSource: gemini`; vertical 1080x1920 37.23 s 3.68 MB; landscape 1920x1080 3.55 MB; teaser 15 s 1.09 MB; music `pulse-minimal.wav`; avatar clip not used); **Urdu video SKIPPED**: "[video:ur] TEMPLATE FALLBACK: narration script used deterministic template (Validation failed: captionScript: captionScript has 52 words; expected roughly 65-110 words). Skipping video render". Full `media/wasooli/en/video.json` is reproduced in section 7.
- User ran `npm run video:preview -- wasooli` **without `DRY_RUN=false`** → output said `Mode: DRY_RUN … [planned from …]`, so **no contact sheets were created** (visual check of the new video has NOT happened yet).
- User ran `git add -A && git commit -m "chore: script resilience" && git pull --rebase && git push` → commit `374444c` pushed (9ae4239..374444c, 12.71 MiB) and it **included `media/wasooli/**` (mp4s, wavs, voice.json, captions) in `main`** — contrary to the design (media should be hosted on gh-pages, not committed to main).
- Earlier frames (before fixes) showed the slideshow fallback with 4:5 slides cropped into 9:16/16:9, captions overlapping content, and repo-trivia copy ("Organized repository layout including .env.example…", commit message quotes, truncated "…"). Those issues are what the layout and brief fixes target; **re-render not yet visually verified**.
- Earlier the user reported the old voiceover "wasn't Gemini and was really bad": cause was stale-audio reuse + missing config (`GEMINI_TTS_MODEL` unset locally); fixed by the voice provider/cache fix (provenance now proves Gemini TTS).
- Commit hashes seen: `f1df2f1` (feat: facebook and instagram publishers), `a586c2e` (feat: hardening, alerts, telegram notifications), `374444c` (chore: script resilience). Several bot "chore: update state [skip ci]" commits land on `main`, so **always `git pull --rebase` before `git push`**.
- Phase-7 tests that passed: kill switch (gate job reported "Autopilot Paused … AUTOPILOT_ENABLED is '' (must be 'true')" until the variable existed), Telegram dry-run messages, idempotency (Wasooli shows `already-posted` for linkedin/facebook/instagram; x disabled).

### 4.7 Gotchas learned (save time)
- Empty/missing `AUTOPILOT_ENABLED` ⇒ every workflow exits "successfully" doing nothing.
- `DRY_RUN=true` in local `.env` ⇒ baseline/voice/video/preview don't write files; run with `DRY_RUN=false npm run …`.
- LinkedIn auth script on Windows originally truncated the OAuth URL at `&` (`start` quirk) ⇒ fixed with a spawn-based opener; if it recurs, paste the printed URL manually. LinkedIn error "unauthorized_scope_error: openid" = product not yet effective; resolved after both products showed under "Added products" and a retry.
- `git pull --rebase` fails with uncommitted changes (commit first); pushes get rejected when the bot has committed (pull --rebase then push). Never force-push.
- LF/CRLF warnings on Windows are harmless (`git config core.autocrlf false` silences).
- Secrets vs Variables tabs are separate; names are case-sensitive; no quotes/spaces in values.
- Meta console showed permission `instagram_content_publishing`, while Antigravity's `auth:meta` requested `instagram_content_publish`; posting worked live anyway.
- Never put `ENABLE_*`=true for a platform in local `.env` with real tokens (local runs could post).
- The Pages custom-domain trap: project Pages sites inherit the user-site custom domain; verify with `curl -sIL`, not the browser.
- Antigravity occasionally reports ffmpeg missing locally (installed later), and a flaky 30 s test timeout (raised to 60 s).

---

## 5. DECISIONS MADE & RATIONALE (do not re-litigate)

1. **Separate public repo `social-autopilot`**, not inside the portfolio — avoids Vercel redeploys on bot commits; public so `raw.githubusercontent.com` and GitHub Pages URLs are fetchable by Meta/LinkedIn and Actions minutes are free. *Rejected:* building inside the Vite portfolio; Next.js `next/og` approach (initial assumption; portfolio is Vite+React); n8n/Make/Zapier (extra infra/limits); Vercel cron (not suited to approval pauses; limited free cron).
2. **Trigger = new eligible public GitHub repo** polled by cron every 6 h (portfolio pulls repos live from GitHub, so there is no data file to watch). **Baseline** all existing repos first so old projects are never spammed. Eligibility rules in 4.5.
3. **Everything runs on GitHub Actions** (free); local machine is only for one-time logins (`auth:linkedin`, `auth:meta`) and testing.
4. **Approval gate via GitHub Environment `production`** (required reviewer = user, Prevent self-review OFF). Keep for a few weeks of observation; later `PUBLISH_MODE=auto` with validator + cancel window (default stays approval). One approval covers both language waves.
5. **Images are generated deterministically (satori + resvg + sharp → JPEG)**, not AI image generation: free, consistent, no garbled text; real live-site screenshots in browser/phone mockups; 4 layouts; carousel + story variants.
6. **LinkedIn posts to the personal profile** via "Share on LinkedIn" (w_member_social); needs a LinkedIn Page only to create the dev app. Token ~60 days, manual re-auth with reminder Issue. **Facebook: Page only. Instagram: Professional account linked to the Page**; Meta app stays in **Development mode** (no app review for own assets); use Facebook-login flow, not Unified login.
7. **X is optional and last** (pay-per-use; links cost much more); **WhatsApp**: no free official posting API ⇒ Telegram message with ready text/media link to forward manually. **YouTube Shorts**: module built but disabled (unaudited API projects force private).
8. **Telegram** for notifications (drafts ready, published, failed, pre-alerts, fallbacks).
9. **No engagement automation** (likes/follows/comments/DMs/scraping) — ToS and account-safety; instead reply *drafts* sent to Telegram for the user to approve (Phase 14, not built).
10. **State rule:** record a repo only after ≥1 enabled platform returns `ok`; per-platform and per-format (and per-language) state to prevent duplicates; retries only post missing parts.
11. **Voice:** user compared Urdu voices (edge ur-PK-Asad/Uzma, ur-IN-Salman/Gul, Gemini TTS Charon) by ear and chose **Gemini TTS (Charon)** as best; English also routed through Gemini via `VOICE_PROVIDER_EN=gemini-tts`. Chain gemini → edge → piper. Urdu spoken text in Urdu script + pronunciation dictionary; Roman Urdu only for captions (Roman Urdu text fed to an Urdu voice sounds wrong). Caption timing by silencedetect anchoring (Whisper only if drift persists).
12. **Video:** real product footage (Playwright live capture of the user's own deployments) + ffmpeg composition beats AI avatars. **Talking-head "humanized" AI video is NOT viable at $0** (needs GPUs; free SaaS = trials/watermarks/no API); `docs/avatar-lane.md` + `--avatar-clip` hook allow a manually recorded clip later.
13. **Media hosting:** GitHub Pages `gh-pages` branch (keeps binaries off `main`, stable public URLs, auto-prune after 30 days, never prune media for pending queue items). Because the `m-abdullah.me` custom domain is claimed by the user site and served by Vercel, a **media subdomain (`media.m-abdullah.me`)** or removing the custom domain from `WebDesigner786.github.io` were the two fixes offered (Fix A: remove custom domain + CNAME from the user-site repo; Fix B: `media.m-abdullah.me` CNAME → `webdesigner786.github.io` set as custom domain of social-autopilot Pages, plus `MEDIA_PUBLIC_BASE_URL`). Evidence suggests Fix B is in place (see 4.1).
14. **Plan B language strategy (chosen by user):** every platform gets both languages, staggered (never the same day on the same platform). Wave 1: LinkedIn=English, Facebook=Urdu, Instagram=Urdu; Wave 2 after ~60 h: the other language, inside 19:00–21:30 Asia/Karachi, cap 1 post/platform/day. *Rejected:* A (language per platform only), C (both at once on the same platform — duplicates, split engagement), D (single video with English audio + Urdu captions) was kept as a fallback idea only.
15. **Content quality gates:** videos are skipped if the script is a template fallback; briefs must be product-first; slides must never contain file names, commit messages, repo stats, raw URLs or ellipses; captions must not overlap slide text (pixel-bounds guard).
16. **Prompt style for Antigravity:** always include "tests + typecheck + report changes/dependencies"; "don't claim anything sounds or looks good — report only what you measured"; "no secrets in logs"; kill switch/concurrency/timeouts everywhere; DRY_RUN respected.
17. **Gemini free tier is acceptable** (all processed content comes from public repos); fallback model env `GEMINI_FALLBACK_MODEL` recommended.

---

## 6. CURRENT PROGRESS & STATE

### Phase table (Antigravity built; "verified" means the user/Claude saw it work for real)
| Phase | Content | Built | Verified live / by user |
|---|---|---|---|
| 0 | AGENTS.md rules | Yes | n/a |
| 1 | github.ts, baseline, detect, detect.yml | Yes | Yes (baseline recorded 21 repos) |
| 2 | Gemini copy generator + fallback | Yes | Yes |
| 3 | Card renderer v1 | Yes | Superseded by Phase 9 |
| 4 | Pipeline run.ts + announce.yml (prepare/publish, approval, per-platform state) | Yes | Yes |
| (fix) | Record repo only after ≥1 live ok | Yes | tested by unit tests |
| 5 | LinkedIn publisher + auth + expiry alert | Yes | Yes (live post) |
| 6 | Facebook + Instagram + meta token + weekly check | Yes | Yes (live posts) |
| 7 | Failure Issue, concurrency/timeouts, kill switch, keepalive, Telegram, redaction audit, runbook | Yes | Partly: kill switch ✔, Telegram ✔, idempotency ✔; **failure-alert Issue test, keepalive manual run, token-check workflow runs NOT confirmed** |
| 8 | Project brief + brand voice | Yes | Brief regenerated and improved (user to compare against README) |
| 9 | Card system v2 (live screenshots, 4 layouts, story, carousel, contact sheet) | Yes | User said "phase 9 is fine" |
| 10 | Script + voiceover (edge/gemini/piper, LUFS, timing) | Yes | Gemini TTS verified by provenance + user listening |
| 11 | Video studio (Playwright capture + ffmpeg, captions, music, cuts) | Yes | English video rendered locally; **visual review pending** |
| 12 | gh-pages media hosting, IG Reels/carousel, FB video, LinkedIn video/multiImage, YouTube (disabled), fallbacks | Yes | **Not tested against real platforms** |
| Urdu voice improvement | spoken vs caption text, pronunciation.json, voice:compare | Yes | User chose Gemini Charon |
| Gemini TTS robustness | provider chain, cache, silencedetect sync, sync-check | Yes | Partly |
| Multi-language variants | en/ur folders, LANG_PLAN, per-variant state, RTL captions | Yes | Not yet run live |
| Plan B scheduling | queue.json, queue.yml, schedule.ts, cancel workflow, similarity guard | Yes | Not yet run live |
| Voice provider fix | per-language providers, strict cache, provenance, startup check | Yes | Yes (provenance shows Gemini) |
| Slideshow layout fix | dedicated slides, caption zones, no ellipsis, video:preview | Yes | **Not visually verified** |
| Brief quality fix | product-first briefs | Yes | Regenerated brief looks good |
| Script resilience | retry/backoff, fallback model, template-video gate, testTimeout 60 s | Yes | Gate works (Urdu video skipped); **validator too strict (see open issues)** |
| 13 remainder (backfill, digest, release posts, auto mode) | Prompt written | **Not pasted** | — |
| 14 (reach + engagement helper) | Prompt written | **Not pasted** | — |
| 15 (X real publisher) | Prompt written | **Not pasted / optional** | — |

### Where we stopped (exact point)
1. Local repo is on `main` at/after commit `374444c` ("chore: script resilience"), pushed. It accidentally includes `media/wasooli/**` files.
2. Local `.env` and GitHub variables were set via CLI (user statement), including Gemini TTS settings and `RENDER_VIDEOS=false`; `ENABLE_*` platform flags are `false`, so the cloud currently will not post anything.
3. English Wasooli video rendered locally with live capture + Gemini voice; Urdu Wasooli video skipped because Gemini's Roman-Urdu caption script was 52 words (<65 minimum); the same strict check threw away a good English script earlier (41 words). Contact sheets not generated (dry-run mistake). No frames of the new video have been reviewed by Claude yet.
4. Pages: the `github.io` URL now 301-redirects to `media.m-abdullah.me` and returns 200 (headers incomplete).
5. User asked for this handoff to continue in a new chat.

---

## 7. CODE, DRAFTS & ARTIFACTS

Everything below is verbatim what was given to the user (prompts for Antigravity, commands, config). Prompts are labelled with the phase and whether the user pasted them. The user's Antigravity chat contains the resulting code; this chat produced no application source code itself — Antigravity did. (To inspect real code, ask the user to share files or run `git ls-files`.)

NOTE: an initial first-draft architecture prompt (Next.js `next/og` based) was superseded after reading the portfolio zip (Vite + React); it is intentionally not reproduced. An alternate early "Phase 8 hardening" prompt and an early "Telegram + auto-publish" prompt were superseded by the Phase 7 and Phase 13 prompts below.

### 7.0 Order the prompts were used
Phase 0 → 1 → 2 → 3 → 4 → (state fix) → 5 → (Windows opener fix) → 6 → 7 → 9 → 8 (user pasted 8 earlier than I had ordered; fine) → 10 → 11 → 12 → Urdu voice improvement → Gemini TTS robustness → multi-language variants → Plan B scheduling → voice provider fix → slideshow layout fix → brief quality fix → script resilience. NOT yet pasted: media-URL wait prompt (optional), script-validation fix (new, section 9), Phase 13 remainder, Phase 14, Phase 15 (X).

### 7.1 Phase 0 — AGENTS.md (pasted)
```
Create AGENTS.md at the repo root with these permanent rules, then follow them in every later task:

PROJECT: "social-autopilot" — a Node 20 + TypeScript (ESM, strict) automation that detects new public GitHub repos from user WebDesigner786 (my portfolio is m-abdullah.me, a Vite/React site that lists those repos) and announces them on LinkedIn, Facebook Page, Instagram and X.

RULES:
- Runs only in GitHub Actions (cron + workflow_dispatch). No servers, no paid services, no databases.
- State lives in state/posted.json committed by the workflow with message "chore: update state [skip ci]".
- Never hardcode or log secrets. All credentials come from env vars; list every one in .env.example.
- Every platform is a separate module in src/platforms/ with an ENABLE_<PLATFORM> env flag, a dry-run mode, and clear error messages. One platform failing must never block the others or lose state.
- A global DRY_RUN=true mode must print everything it would do and post nothing.
- Add small unit tests (vitest) for pure logic. Run typecheck + tests after each task and fix failures before reporting done.
- Keep a README.md updated with exact manual setup steps for each task.
- Do not add dependencies beyond what a task needs; tell me each one you add and why.
```

### 7.2 Phase 1 — detect new projects (pasted)
```
Scaffold the project (package.json, tsconfig, vitest, src/, state/, .github/workflows/). Then build src/github.ts:

1. Fetch all repos for user WebDesigner786 via the GitHub REST API (paginate, per_page=100, optional GITHUB_TOKEN for rate limits).
2. A repo is ELIGIBLE only if: public, not a fork, not archived, AND has a live website URL (GitHub "homepage" field, or a link to a recognized deployment host found in the README — vercel.app, netlify.app, github.io, pages.dev, onrender.com, etc.), AND has a description or a README over 300 chars. Also allow a manual override: a GitHub topic "announce" makes any non-fork public repo eligible.
3. Compare with state/posted.json (a map of repo id -> {name, announcedAt}). New eligible repos = candidates.
4. IMPORTANT first-run behaviour: add a command `npm run baseline` that records ALL currently existing repos into posted.json without announcing them, so old projects never get posted. Refuse to run the normal pipeline if posted.json doesn't exist yet.
5. Add `npm run detect` that prints candidates as JSON.
6. Add .github/workflows/detect.yml: cron every 6 hours + workflow_dispatch, runs detect in DRY_RUN mode only for now.

Reference: my portfolio already does the same repo filtering and README/deployment-URL detection in my other repo; keep the logic equivalent.
```
Follow-up commands given: `cp .env.example .env`, `git check-ignore .env`, `DRY_RUN=false npm run baseline` (then `git add state/posted.json && git commit -m "chore: baseline state [skip ci]" && git push`).

### 7.3 Phase 2 — Gemini copy (pasted)
```
Build src/copy.ts. Given a repo (name, description, README up to 5000 chars, language, topics, homepage URL, repo URL), call the Gemini API (generativelanguage.googleapis.com v1beta generateContent, model from env GEMINI_MODEL default "gemini-3.5-flash-lite", key from GEMINI_API_KEY) and return structured JSON:
{ linkedin, facebook, instagram, x, hashtags[], cardTitle, cardTagline, techStack[] }

Constraints:
- Use responseMimeType application/json with a responseSchema; validate the result with zod; retry once on invalid output.
- Voice: first person, Muhammad Abdullah, a BSCS student at NUST SEECS and full-stack developer. Confident, specific, no hype words, no emojis spam (max 2), no fake claims.
- ONLY use facts present in the repo data. Never invent features, users, metrics or "live" status beyond what the data supports.
- X text: max 270 chars including the link placeholder. Instagram: caption without clickable links, tell people "link in bio" and include 5-8 hashtags. LinkedIn: 600-1000 chars, short paragraphs, ends with the live link. Facebook: 300-600 chars.
- Add `npm run copy -- <repo-name>` that prints the generated copy for any repo, so I can review quality. Add a fallback template (no AI) if Gemini fails, so the pipeline still produces something sane.
```

### 7.4 Phase 3 — card v1 (pasted; superseded by Phase 9)
```
Build src/card.ts that renders a branded image per project, no AI image generation, no paid APIs. Use satori + @resvg/resvg-js (+ sharp for the final JPEG). Inputs: cardTitle, cardTagline, techStack, repo language, and the project's logo if the repo has one (otherwise generate a monogram from the project name).

Design: dark obsidian background, subtle gradient, my name "Muhammad Abdullah" and "m-abdullah.me" small at the bottom, tech-stack as pill badges, large project title, tagline. Load the Geist font from @fontsource/geist or bundle a .ttf in assets/.

Outputs: 1080x1350 JPEG (4:5) and 1200x630 JPEG (landscape). IMPORTANT: Instagram's API only accepts JPEG, so never output PNG. Keep each file under 1 MB.

Save to cards/<repo-name>/ and commit them in the workflow, because Instagram needs a public image URL: expose them via https://raw.githubusercontent.com/WebDesigner786/social-autopilot/main/cards/<repo>/<file>.jpg.
Add `npm run card -- <repo-name>` and test with 3 different repos including one with a very long title and one with no description.
```

### 7.5 Phase 4 — pipeline + approval (pasted)
```
Wire the full pipeline in src/run.ts, with two GitHub Actions jobs in .github/workflows/announce.yml (cron every 6h + workflow_dispatch):

Job 1 "prepare": detect candidates -> generate copy -> render cards -> commit cards -> write a human-readable preview of ALL drafts and card links into $GITHUB_STEP_SUMMARY and upload drafts.json as an artifact. Process at most 1 candidate per run.
Job 2 "publish": needs prepare, uses `environment: production` (requires my manual approval), downloads drafts.json, calls each enabled platform module, and ONLY THEN writes the repo into state/posted.json. If a platform fails, record per-platform results ({linkedin:"ok", facebook:"failed: reason"}) so a re-run posts only the missing platforms and never duplicates a post.

Add idempotency: before posting, check state for per-platform success. Add a workflow_dispatch input `repo` to force-announce a specific repo, and `dry_run` boolean (default true).
Platform modules should exist as stubs for now that just log what they would post.
```

### 7.6 State-recording fix (pasted)
```
Review the publish step in src/run.ts. A repo must only be recorded in state/posted.json as announced if at least one enabled platform returned "ok". If every platform was skipped (disabled or dry-run), leave the repo unrecorded so it's picked up again later. Add a unit test for the all-skipped case, run typecheck + tests, and tell me what changed.
```

### 7.7 Phase 5 — LinkedIn (pasted)
```
Implement src/platforms/linkedin.ts using LinkedIn's official Posts API + Images API (versioned REST endpoints; use the latest LinkedIn-Version header and tell me which you used). Post to my PERSONAL profile as author urn:li:person:<id> with scope w_member_social (+ openid profile to look up my id).

1. Write scripts/linkedin-auth.ts: a local OAuth 2.0 authorization-code helper (opens the browser, listens on http://localhost:3000/callback, exchanges the code), prints the access token, its expiry date, and my person URN, and tells me exactly which GitHub secrets to set: LINKEDIN_ACCESS_TOKEN, LINKEDIN_PERSON_URN.
2. The module: initialize image upload, upload the 1200x630 JPEG, then create the post with the copy + image + the project link. Handle 401 by failing with a clear "token expired, re-run npm run auth:linkedin" message.
3. Tokens last about 60 days. Add a daily workflow that checks LINKEDIN_TOKEN_EXPIRES (ISO date secret) and opens a GitHub Issue 7 days before expiry so I get an email.
4. README: step-by-step of the developer-portal setup and redirect URL config.
```
LinkedIn manual setup given: create LinkedIn Page (Name "Muhammad Abdullah | Web Developer", slug abdullah-pro, website https://m-abdullah.me/, Industry IT Services and IT Consulting, size 0-1, type Self-employed, logo 300x300+, tagline); developers.linkedin.com → Create app; Products tab: request Share on LinkedIn + Sign In with LinkedIn using OpenID Connect; Settings: verify Page association; Auth: add redirect `http://localhost:3000/callback`; put LINKEDIN_CLIENT_ID / LINKEDIN_CLIENT_SECRET / LINKEDIN_REDIRECT_URI in local `.env` only; after `npm run auth:linkedin` store `LINKEDIN_ACCESS_TOKEN`, `LINKEDIN_PERSON_URN`, `LINKEDIN_TOKEN_EXPIRES` as GitHub Secrets; set `ENABLE_LINKEDIN=true` only after a dry run.

### 7.8 Windows browser-opener fix for linkedin-auth (pasted)
```
In scripts/linkedin-auth.ts, the browser opener breaks on Windows: cmd's `start` treats `&` in the OAuth URL as a command separator, so Chrome only receives the URL up to the first `&` and LinkedIn says "You need to pass the client_id parameter". Fix the opener:
- Windows: use spawn("rundll32", ["url.dll,FileProtocolHandler", url]) or spawn("cmd", ["/c", "start", '""', `"${url}"`]) with proper quoting, whichever works without shell injection.
- macOS: spawn("open", [url]); Linux: spawn("xdg-open", [url]).
- Never build the command by string concatenation with a shell.
Keep the "if it does not open, visit:" fallback print. Add a unit test for the opener's argument building, run typecheck + tests, and tell me what changed.
```

### 7.9 Phase 6 — Facebook Page + Instagram (pasted in this ORIGINAL form; user's Antigravity used `instagram_content_publish`)
```
Implement src/platforms/facebook.ts and src/platforms/instagram.ts with the Meta Graph API (latest stable version; tell me which one you used and make it overridable via META_GRAPH_VERSION).

Facebook: POST /{page-id}/photos with the landscape 1200x630 image URL as `url` and the caption (include the project link in the caption). Use a Page access token.
Instagram: use the Content Publishing flow: POST /{ig-user-id}/media with image_url (the portrait 1080x1350 JPEG raw URL) + caption, poll the container status until FINISHED (timeout 60s, clear error on ERROR/EXPIRED), then POST /{ig-user-id}/media_publish.
Both modules: respect ENABLE_FACEBOOK / ENABLE_INSTAGRAM and DRY_RUN, validate env vars with clear errors, and surface Meta's error code, subcode and message in logs without leaking tokens. Never log or print access tokens in CI.

Also write scripts/meta-token.ts (npm run auth:meta) that guides me through: (1) getting a short-lived user token from Graph API Explorer with permissions pages_show_list, pages_manage_posts, pages_read_engagement, instagram_basic, instagram_content_publish; (2) exchanging it for a long-lived user token using META_APP_ID and META_APP_SECRET; (3) fetching my Page's long-lived Page token and its Page ID, and the linked Instagram Business account id. By default MASK token values in the terminal (show only the first/last 4 characters) and write the full secrets to a gitignored file `.secrets.local` with 0600 permissions, then tell me exactly which GitHub secrets to set: META_PAGE_ID, META_PAGE_TOKEN, META_IG_USER_ID.

Add a weekly workflow that calls /debug_token and opens a GitHub Issue if the token is invalid or expires within 14 days. Surface Meta's error codes and messages in logs clearly (they are cryptic).
Wire the new env vars into announce.yml, update .env.example and the README, add unit tests with mocked fetch, run typecheck + tests, and tell me what changed and any new dependencies.
```
Claude's later recommendation (to match Meta's console) was to change the permission list in the `auth:meta` item to: `pages_show_list, pages_manage_posts, pages_read_engagement, business_management, instagram_basic, instagram_content_publishing`. The user's pasted version kept the original; live posting to Facebook + Instagram nonetheless worked.

Meta manual setup given: Facebook Page; Instagram → Professional and linked to the Page; developers.facebook.com → Create App (use cases in the "Content management" filter; **do not** pick Marketing API/Threads/Instant Games/Facebook Login/WhatsApp in the first screen); add permissions under the Page use case (pages_show_list, pages_manage_posts, pages_read_engagement) and Instagram use case "API setup with Facebook login" (instagram_basic, instagram_content_publishing, pages_read_engagement, business_management, pages_show_list); don't click "Create new configuration" under Unified login; keep app in Development mode; user must be Administrator on app and Page; copy App ID/Secret into local `.env` (`META_APP_ID`, `META_APP_SECRET`); run `npm run auth:meta`; store `META_PAGE_ID`, `META_PAGE_TOKEN`, `META_IG_USER_ID` (+ `META_APP_ID`, `META_APP_SECRET`) as GitHub **Secrets**; delete `.secrets.local` afterwards.

### 7.10 Phase 7 — hardening + notifications (pasted)
```
Hardening + notifications pass for social-autopilot:
1. On any workflow failure, open/update ONE GitHub Issue "Autopilot failed" with the run link (no secrets in it).
2. Concurrency groups so announce runs never overlap; 20-minute job timeouts.
3. Kill switch: repo variable AUTOPILOT_ENABLED must be "true" or every workflow exits and says why.
4. Monthly keep-alive so GitHub doesn't disable scheduled workflows after 60 days of inactivity (least invasive supported method; explain it).
5. Add src/notify.ts using the Telegram Bot API via fetch (TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID): "drafts ready" (repo, preview, run link), "published" (per-platform results + post links), "failed" (redacted). Notifications must never block or fail the pipeline.
6. Audit the repo and workflows for any path where a token or Authorization header could reach logs, error objects, step summaries, artifacts or commits. Fix and add tests.
7. README Runbook: pause, re-run one platform, rotate each token, add a platform.
Run typecheck + tests; list new dependencies and what I must configure manually.
```
Manual: BotFather bot → message it once → chat id → secrets `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`.

### 7.11 Phase 8 — project brief + brand voice (pasted)
```
Build src/brief.ts: a "project brief" generator that all content (posts, cards, scripts, videos) will use. Inputs: repo metadata, README (up to 8000 chars), package.json/requirements (detected stack), repo tree summary, languages, homepage URL, recent commits (titles only), and optionally the live site's <title>/meta description fetched over HTTPS.
Call Gemini (structured JSON + zod validation, retry once, fallback template) to produce: oneLiner, problem, solution, 3-5 features (only what the repo data supports), techStack[], targetAudience, buildStory (2-3 sentences), keyNumbers[] (ONLY numbers present in the data; never invent metrics), contentAngles[] (launch, behind-the-scenes, tech-deep-dive, lesson-learned, demo), and a confidence note listing anything uncertain.
Add brand/voice.md (I'll edit it): my voice rules (first person, BSCS student at NUST SEECS, practical, no hype, max 2 emojis, never claim things not in the data) plus 3 example posts I like, and make src/copy.ts read it. Add an English and a Roman-Urdu caption variant for Facebook/Instagram.
Cache briefs in briefs/<repo>.json so later phases don't re-call Gemini. Add `npm run brief -- <repo>`. Tests, typecheck, report.
```

### 7.12 Phase 9 — card system v2 (pasted)
```
Redesign src/card.ts into a template system (satori + resvg + sharp, still no paid APIs):
1. Real visuals: use Playwright (chromium, headless) to screenshot the project's live homepage (desktop 1440x900 and mobile 390x844) with timeouts and a graceful fallback if it fails. Place the screenshots inside a clean browser-frame or phone-frame mockup on the card. Respect robots/sites only for projects I own (my own repos' homepage URLs).
2. At least 4 distinct layouts (hero-screenshot, split-text/phone, stat-grid, minimal-typography) with palettes derived from the project (dominant colors from its logo/screenshot, WCAG-contrast checked) and a consistent personal brand strip (name, m-abdullah.me, avatar). Pick the layout deterministically from the repo name so posts vary but stay on brand.
3. Output sets: 1080x1350 portrait, 1200x630 landscape, 1080x1920 story/cover, and a 5-slide carousel (problem -> solution -> features -> stack -> call to action) at 1080x1350, all JPEG, each under 1 MB (Instagram rejects PNG).
4. Add `npm run card -- <repo> --layout <name>` and a contact-sheet command that renders all layouts for 3 repos into one preview image so I can compare.
Tests for layout selection, contrast, long titles, missing screenshot, missing logo. Typecheck, tests, report.
```

### 7.13 Phase 10 — script + voiceover (pasted)
```
Build src/script.ts and src/voice.ts for 30-45 second video narration.
1. script.ts: from the project brief, generate a tight spoken script (hook in the first 3 seconds, problem, what it does, one proof detail from the data, call to action pointing to m-abdullah.me) plus a shot list: [{text, startHint, screenAction}]. English by default, optional Urdu/Roman-Urdu variant (env VOICE_LANG). No invented claims; validate with zod.
2. voice.ts: free text-to-speech with a pluggable provider interface. Primary: the `edge-tts` approach (Microsoft Edge neural voices, including English and ur-PK voices). Fallback: Piper (offline). Check current availability/licensing of each and tell me which you used and any risk. Output MP3/WAV plus word-level timestamps (for captions) when the provider supports them; otherwise estimate timing and say so.
3. Write a loudness-normalised voiceover file (-16 LUFS via ffmpeg) to media/<repo>/voice.mp3. Add `npm run voice -- <repo>` that prints the script and saves audio. Tests for script validation and timing logic; typecheck; report dependencies and runner requirements.
```

### 7.14 Phase 11 — video studio (pasted)
```
Build src/video.ts that renders a short vertical video (1080x1920, 30-45s, H.264/AAC, <100 MB) for a repo using only free tools on a GitHub Actions ubuntu runner (Playwright + ffmpeg; no paid APIs):
1. Capture: with Playwright record the project's LIVE site (my own deployments only): scripted scroll through sections, hover/click key elements, 1440x900 desktop run plus a mobile run. Add safe-guards: timeouts, skip cookie banners, never submit forms, never enter data, abort cleanly on errors, and fall back to carousel-slide Ken Burns animation if capture fails.
2. Compose with ffmpeg: animated intro (project name + one-liner), screen recording inside a device frame with smooth zoom on interesting areas, burned-in word-by-word captions (large, high-contrast, safe margins for Reels UI), the voiceover from Phase 10, ducked royalty-free background music (bundle only CC0/public-domain tracks I can legally use and list their licenses in assets/LICENSES.md), and an outro with m-abdullah.me and my avatar.
3. Also export a 1920x1080 landscape cut for LinkedIn/Facebook, and a 15s teaser cut.
4. `npm run video -- <repo>` renders locally; add a workflow job that installs ffmpeg + chromium, renders, and uploads the files as artifacts. Keep total render under ~10 minutes.
5. Document honestly what is NOT possible free: talking-head AI avatars. Add a hook (docs/avatar-lane.md) describing how I could add a manually-made avatar clip later.
Tests for caption timing and ffmpeg argument building (no shell string concatenation). Typecheck, tests, report.
```

### 7.15 Phase 12 — media hosting + video/carousel publishers (pasted)
```
Add public media hosting and publishers for video and carousels, free:
1. Hosting: publish rendered media (cards, carousels, videos) to a gh-pages branch served by GitHub Pages (or another free host if you find a better one; verify limits: Pages file/site size, bandwidth) so Meta can fetch stable public URLs, and keep binary media out of main to avoid repo bloat. Auto-prune media older than N days for repos already announced.
2. Instagram: carousel (child containers -> carousel container -> publish) and Reels (media_type=REELS, video_url, poll status) with the existing token; respect current Reel length/size limits and tell me which you used.
3. Facebook Page: video post (file_url) and photo post as now.
4. LinkedIn: native video via the current Videos API (init upload, chunked PUT, finalize) and multi-image posts where supported; fall back to the single image post if video upload fails.
5. YouTube Shorts as an OPTIONAL module (ENABLE_YOUTUBE=false by default): research the current Data API rules. If unverified/unaudited API projects force uploads to private, say so clearly and leave it disabled with a note.
6. Per-platform fallbacks: if the video fails, publish the carousel/card instead and notify me on Telegram. Never double-post; update state/ per platform and per format.
Mocked-fetch tests, typecheck, tests, and a list of anything I must configure manually.
```
Optional add-on prompt (given to the user; unknown whether pasted):
```
Before any publisher calls Meta or LinkedIn with a media URL, poll that public URL (GET with a Range header, or HEAD) until it returns 200 with the right content-type (image/jpeg or video/mp4), up to 10 minutes with backoff. If it never becomes reachable, skip that format, fall back per the existing chain, and send a Telegram alert with the URL. Add tests, run typecheck + tests, and tell me what changed.
```

### 7.16 Urdu voiceover improvement (pasted)
```
Improve the Urdu voiceover quality. Don't change the English path.

1. Separate "spoken text" from "caption text" in src/script.ts. For VOICE_LANG=ur and roman-ur, generate the spoken text in Urdu script (Nastaliq/Arabic script) written the way a Pakistani developer would actually speak, and keep a Roman Urdu version only for captions. The voice must never be given Roman Urdu text unless a provider explicitly supports it.
2. Add brand/pronunciation.json: a dictionary mapping English tech terms and project names to spoken respellings per language (e.g. Urdu-script transliterations for Next.js, Supabase, TypeScript, PostgreSQL, Wasooli, PKR, Raast, WhatsApp, m-abdullah.me). Apply it to spoken text only, never captions. Seed it with the terms in my existing briefs and make it easy for me to edit.
3. Voice tuning: expose VOICE_RATE and VOICE_PITCH env vars (default: slightly slower than normal for Urdu) and apply them through whatever mechanism the provider actually supports without breaking the ur-PK voices; tell me what worked. Add sentence-level pauses so the narration breathes.
4. Add `npm run voice:compare -- <repo>`: render the same Urdu line with every available voice/provider (ur-PK-AsadNeural, ur-PK-UzmaNeural, Piper if installed, and any other free option you can verify, including Google's Gemini TTS in AI Studio if its current free tier supports Urdu; check the docs and report limits honestly) into media/<repo>/compare/ with filenames that name the voice, so I can listen and pick the best one. Add VOICE_NAME to .env.example if missing.
5. Do not claim a voice sounds good: you cannot hear audio. Report only what you can verify (duration, word-boundary coverage, errors).
6. Add tests, run typecheck + tests, and tell me what changed and any new dependencies.
```
Result (Antigravity): compare rendered edge ur-PK-AsadNeural 31.32 s, ur-PK-UzmaNeural 30.05 s, ur-IN-SalmanNeural 34.22 s, ur-IN-GulNeural 33.50 s (all 100% word boundaries) and gemini-3.8-flash-tts:Charon 31.07 s (no word timings; Urdu not officially listed); piper skipped (not installed). User's verdict: Gemini TTS best.

### 7.17 Gemini TTS robustness + caption sync (pasted)
```
Make Gemini TTS the primary Urdu voice, but robust:
1. Provider chain for ur/roman-ur: gemini-tts -> edge-tts (VOICE_NAME default ur-PK-AsadNeural) -> piper. On quota errors (429), 5xx, timeouts, empty or too-short audio, fall back automatically to the next provider and log which one was used (no secrets). Retry with exponential backoff before falling back. English path stays on edge-tts.
2. Cache audio by hash of (spoken text + provider + voice + rate/pitch) in media/<repo>/ so re-runs never re-spend quota, and never call Gemini more than once per repo per script.
3. Caption sync: Gemini returns no word timings. Improve estimated timing: run ffmpeg silencedetect on the generated audio to find real sentence/pause boundaries, anchor each sentence's caption block to the detected speech segments, and distribute words within each segment by character weight. Add `npm run voice:sync-check -- <repo>` that prints each caption cue's start/end against detected speech segments and flags drift above 300 ms. If drift stays too high, add an optional step (env CAPTION_ALIGN=whisper) that uses a small open-source Whisper model (faster-whisper or whisper.cpp, CPU only, supports Urdu) to get real word timings, and tell me its install size, runtime on a GitHub runner and licence before enabling by default.
4. Wire VOICE_PROVIDER, VOICE_NAME, GEMINI_TTS_VOICE (and any rate/pitch/model vars) through .github/workflows/video.yml and announce.yml as repo variables with sensible defaults, and add GEMINI_API_KEY (already a secret) where the voice job needs it.
5. Respect DRY_RUN, add tests with mocked fetch for fallback, caching and sync anchoring, run typecheck + tests, and tell me what changed. Don't claim anything sounds good: report only what you can measure.
```

### 7.18 Multi-language variants (pasted)
```
Add multi-language variants (en and ur) to the pipeline:

1. Variants: render each language into its own folder (media/<repo>/en/, media/<repo>/ur/) with its own voiceover, captions, vertical/landscape/teaser videos and caption text. English uses edge-tts as now; Urdu uses the Gemini TTS chain with fallbacks. Reuse cached briefs and audio, never re-spend TTS quota for unchanged text.
2. Language plan: a repo variable LANG_PLAN (JSON, with a sane default), e.g. {"linkedin":["en"],"facebook":["ur"],"instagram":["ur"]} where each platform maps to one or more languages, plus SECOND_WAVE_DELAY_HOURS and SECOND_WAVE_PLATFORMS so I can also queue a second-language post later on chosen platforms. By default NEVER post two language variants to the same platform in the same run; stagger them via the queue.
3. State: track success per platform AND per language variant (e.g. formats[platform]["video:ur"]), so an English post doesn't block the Urdu one and retries never duplicate either. Keep backwards compatibility with existing posted.json entries (they count as the original variant).
4. Captions/post text: each variant gets its own caption in its language (Urdu or Roman Urdu for Facebook/Instagram as already generated, English for LinkedIn). Make sure burned-in Urdu captions render correctly (right-to-left shaping, a bundled OFL font with Urdu glyphs such as Noto Naskh/Nastaliq if needed, licence listed in assets/LICENSES.md); if rendering Urdu script is unreliable, fall back to Roman Urdu captions and tell me.
5. Approval/Telegram: the drafts preview and Telegram message must list every variant and its target platforms/time, so I can approve once.
6. Cost/time guards: cap total TTS calls per run, run variant renders in sequence, keep each job under the existing timeout, and fall back to the other language's video or the carousel if one variant fails (with a Telegram alert).
7. Tests (mocked), typecheck, report what changed and any new dependencies, and don't claim anything looks or sounds right: report only what you can measure.
```
Strategy options explained to the user: A = language per platform; **B = both languages on every platform, staggered (CHOSEN)**; C = both at once on same platform (not recommended); D = one video with English audio + Urdu captions (fallback idea).

### 7.19 Plan B scheduling (pasted)
```
Implement "Plan B" scheduling on top of the multi-language variants:

1. Queue: add state/queue.json (committed by the workflow with "[skip ci]") holding scheduled items {id, repo, platform, language, format, dueAt, status, attempts, createdAt}. A scheduled workflow (cron every 2 hours, workflow_dispatch too, honouring the AUTOPILOT_ENABLED kill switch, concurrency group, 20-minute timeout) publishes due items, marks them done/failed, and retries failures at most 3 times with backoff. Never publish an item twice (idempotent per repo+platform+language+format, using the existing per-format state).
2. Plan B config as repo variables with defaults: LANG_PLAN='{"linkedin":["en"],"facebook":["ur"],"instagram":["ur"]}' for wave 1; SECOND_WAVE_PLATFORMS="linkedin,facebook,instagram"; SECOND_WAVE_DELAY_HOURS=60 (the other language for each platform); POSTING_WINDOW_LOCAL="19:00-21:30" with TZ Asia/Karachi (wave items become due at the next time inside that window, with a few minutes of random jitter), and MAX_POSTS_PER_PLATFORM_PER_DAY=1 across ALL repos (items beyond the cap slide to the next day, oldest first).
3. Approval: one approval of the announce run covers BOTH waves (the second-wave items are created at that moment). Send a Telegram message at approval time listing exactly what will post where and when, and another one hour before each queued item with a cancel option: workflow_dispatch "cancel_queue_item" (input: id or repo) that marks it cancelled. Also skip a queued item automatically if the wave-1 post for that platform failed or was deleted, or the kill switch is off.
4. Anti-duplicate content: each variant must have its own caption, hook and (where supported) cover/thumbnail; the second-wave caption must not repeat the first-wave text. Add a similarity check that blocks sending two captions for the same repo+platform with high overlap, regenerating once and then alerting me.
5. Make sure hosted media for second-wave items is NOT auto-pruned before dueAt (+ a safety margin), and re-verify media URLs and token validity just before publishing; fall back per the existing chain and alert on Telegram if something is missing.
6. `npm run queue:status` prints upcoming items and their times (UTC and Asia/Karachi). Dry-run mode must simulate the whole schedule without posting.
7. Tests (mocked, including time zone/DST-free Karachi window logic, caps, cancellation, idempotency, skip-on-failure), typecheck, report what changed and any manual setup. Don't claim anything looks or sounds right.
```
Plan B suggested schedule table: Day 0 → LinkedIn English video, Facebook Urdu video, Instagram Urdu Reel; Day +2–3 → LinkedIn Urdu, Facebook English, Instagram English Reel.

### 7.20 Voice provider selection + stale audio fix (pasted)
```
Fix voice provider selection and stale audio reuse:
1. Add per-language provider settings: VOICE_PROVIDER_EN and VOICE_PROVIDER_UR (each: gemini-tts | edge-tts | piper | auto), keeping current behaviour as the default, so English can use Gemini TTS too when I choose. Each language keeps its fallback chain.
2. Never reuse an existing voiceover unless its recorded provider, voice, model, rate/pitch and spoken-text hash all match the current settings (store them next to the audio). Otherwise regenerate. Add a --force-voice flag that ignores any cache.
3. At the end of every voice and video run, print and store in video.json which provider and voice actually produced each audio file, and whether a fallback was used and why (e.g. 429, missing key, model error, call cap), without printing secrets.
4. Add a startup check that prints the effective voice settings (names only, no keys) and warns if the Gemini TTS key/model is missing.
5. Tests (mocked), typecheck, report what changed. Do not claim anything sounds good.
```

### 7.21 Slideshow-fallback layout fix (pasted)
```
Fix the slideshow-fallback video layout. Do not stretch or crop 4:5 carousel slides into other aspect ratios.
1. Render dedicated slides per output format (1080x1920 and 1920x1080) from the same brief with the card template system, each with safe margins, and use those for the Ken Burns fallback. Limit zoom to about 1.00 -> 1.06 so no content ever leaves the frame.
2. Reserve a caption zone in every slide layout (bottom area in vertical, clear of the Reels UI; lower third in landscape) so burned-in captions never overlap text, cards or the brand strip. Add a check that fails the render if caption bounds intersect text bounds.
3. Add `npm run video:preview -- <repo>`: extract frames every 3 seconds for each cut (vertical, landscape, teaser) into media/<repo>/preview/ as a contact sheet, so I can review quickly.
4. Never print an ellipsis in slide text: shorten the copy or reflow instead of truncating mid-sentence.
5. Tests, typecheck, report. Don't claim anything looks right; report only what you measured.
```

### 7.22 Brief content-quality fix (pasted)
```
Fix project brief content quality. Slides and captions must be about the PRODUCT, not the repository.
1. Prioritise sources in this order: live homepage <title>/meta description/headings, README sections about what it does and who it is for, package description. Use repo structure, dotfiles, config files, file names, "repository manifests", language percentages and commit messages ONLY for the tech-stack field, never in features, problem, solution or buildStory.
2. Add zod rules and a validator that reject features or story text that mention file names or extensions, dotfiles, "repository layout", "manifest", commit messages or quotes, raw URLs, or end with an ellipsis, and regenerate once with the validator feedback before using a clearly-labelled minimal fallback.
3. "Why I built this" must be grounded in the README/site text; if the data doesn't support a reason, use a neutral one-liner about the product instead of a generic sentence.
4. Re-generate briefs/wasooli.json with --refresh-brief and show me the features list so I can check it against my README. Tests, typecheck, report.
```

### 7.23 Script resilience (pasted)
```
Make script generation resilient and stop low-quality fallback scripts from reaching posts:
1. For Gemini script/brief/copy calls: on HTTP 503/429/500/timeouts retry with exponential backoff and jitter (about 4 attempts over ~90 seconds, honouring Retry-After), then try a secondary model from a new optional env GEMINI_FALLBACK_MODEL (default empty = off; check current docs and tell me which model name you recommend) before using the deterministic template. Log which attempt/model succeeded, without secrets.
2. The template fallback for scripts/captions must still read cleanly: never paste raw brief sentences in another language, never cut sentences mid-way (e.g. "Stack mein."), and never mention repo statistics such as tracked files.
3. Record scriptSource (gemini | gemini-fallback-model | template) in video.json and drafts.json. If it is "template", still allow cards, but do NOT render or publish a video for that repo unless FORCE_TEMPLATE_VIDEO=true, and show a clear "TEMPLATE FALLBACK" warning in the run summary and Telegram preview.
4. Raise the vitest testTimeout to 60000 for the ffmpeg render tests, since one flaked at 30s.
5. Tests, typecheck, report what changed. Don't claim anything sounds or looks right: report only what you measured.
```
Antigravity's reported result: retries 503/429/500/502/504, backoff 10s/20s/40s (jitter 0.85–1.15, 90 s cap), 30 s per-attempt timeout; recommended `GEMINI_FALLBACK_MODEL=gemini-3.6-flash`; `FORCE_TEMPLATE_VIDEO` documented; tests 204/204.

### 7.24 NOT YET PASTED — remaining Phase 13 features (backfill, digest, release posts, auto mode)
Give this only after the verification steps in section 9 pass.
```
Add the remaining autopilot features on top of the queue and variant system:
1. Backfill: repos with the GitHub topic "backfill" (or an env BACKFILL_REPOS list) are announced one per week, strongest first (score by README quality, live site reachable, stars, recency), through the same variant/wave/queue path, respecting MAX_POSTS_PER_PLATFORM_PER_DAY across everything and never announcing a repo that's already in state.
2. Weekly build-in-public digest: once a week (Asia/Karachi evening), summarise my GitHub activity (commits, repos created, releases, stars gained, from the public API only) into one card + short caption per platform, in the configured language plan. Skip the week if there's nothing meaningful.
3. Release posts: when one of my announced repos publishes a GitHub Release/tag, queue a short "update" post (card + caption, optional short video if cheap), at most one per repo per 14 days.
4. PUBLISH_MODE=approval|auto. In auto mode add a safety validator (copy passed schema validation and isn't the fallback, media exists and is the right format and size, links only to the repo, its homepage or m-abdullah.me, no numbers absent from the brief, no private data in screenshots such as email-like strings), skip + Telegram alert on failure, and keep the cancel window via the queue and cancel_queue_item. Default to approval.
5. Tests (mocked), typecheck, README updates, and a list of manual setup. Don't claim anything looks or sounds right; report only what you can measure.
```

### 7.25 NOT YET PASTED — Phase 14 (reach expansion + compliant engagement helper)
```
Add free reach and engagement tools, all ToS-compliant (NO auto-liking, following, commenting or DMs):
1. New publishers behind ENABLE_* flags, each with docs on the one-time manual setup: Bluesky (AT Protocol), Mastodon, Threads (Meta Threads API, reusing my Meta app if possible) and a Dev.to/Hashnode "write-up" article auto-drafted from the brief + README with a canonical link to m-abdullah.me (publish as draft by default).
2. Engagement digest: a daily job that reads new comments on my own posts (Instagram/Facebook Graph API where permitted; skip what the API doesn't allow, don't scrape), has Gemini draft suggested replies in my voice, and sends them to Telegram for ME to copy/paste or approve. Nothing is posted automatically.
3. Weekly analytics report to Telegram/email: reach, likes, comments, link clicks where available per platform and per repo, plus which layout/angle/format performed best; store history in state/analytics.json.
4. Self-improvement: feed the analytics summary back into src/copy.ts as guidance for future posts (e.g. best length/format), with a human-editable brand/learnings.md.
Mocked tests, typecheck, report.
```

### 7.26 NOT YET PASTED — Phase 15 (optional; X is paid; WhatsApp = manual forward)
```
Replace the stub in src/platforms/x.ts with a real implementation (ENABLE_X defaults to false). Use the current X API v2: upload the 1200x630 JPEG via the media upload endpoint, then POST /2/tweets with text + media id. Check X's current docs and use whichever auth method self-serve pay-per-use apps support now (OAuth 1.0a user context or OAuth 2.0 with PKCE); tell me which you chose and why, and how to generate the credentials.

Cost safety:
- The post text must be <= 270 chars. Because posts with a URL cost far more than plain posts, add an env switch X_INCLUDE_LINK (default "true") so I can drop the link when I want to save money.
- Enforce a MAX_X_POSTS_PER_MONTH cap (default 10), tracked in state/, and refuse to post past it with a clear message.
- Log an estimated cost per request (configurable via env, not hardcoded) without logging credentials.

Handle X errors clearly (402 or credit-exhausted, 401/403, rate limits) without leaking tokens; one X failure must never block other platforms or lose state. Never retry a post that may have succeeded. Respect DRY_RUN, wire the secrets into announce.yml, update .env.example and README with the exact setup steps, add mocked-fetch unit tests, run typecheck + tests, and list any new dependencies.
```
X manual setup (if ever): console.x.com → project/app with read+write; generate keys/tokens (put in GitHub Secrets; names will be defined by Antigravity, likely along the lines of X_API_KEY, X_API_SECRET, X_ACCESS_TOKEN, X_ACCESS_SECRET); buy a few dollars of credits; `ENABLE_X=true` only after a dry run. WhatsApp: no official free posting API — Telegram "published" message carries text/media link to forward manually.

### 7.27 Local `.env` block (verbatim from the guidance given)
```
GITHUB_USERNAME=WebDesigner786
DRY_RUN=true

GEMINI_API_KEY=<already set>
GEMINI_MODEL=gemini-3.5-flash-lite
GEMINI_TTS_MODEL=gemini-3.8-flash-tts
GEMINI_TTS_VOICE=Charon

VOICE_PROVIDER=auto
VOICE_PROVIDER_EN=gemini-tts
VOICE_PROVIDER_UR=gemini-tts

MAX_TTS_CALLS_PER_RUN=4
MAX_GEMINI_TTS_CALLS_PER_RUN=2
```
Rules: leave `VOICE_NAME`, `VOICE_RATE`, `VOICE_PITCH` unset/commented; do not put platform tokens or TELEGRAM_* in the local `.env`; keep LinkedIn/Meta client/app credentials as they are (local login scripts only); `GITHUB_TOKEN` optional (rate limits); `FFMPEG_PATH` only if ffmpeg is not on PATH. Also (recommended, unconfirmed) add `GEMINI_FALLBACK_MODEL=gemini-3.6-flash` if Antigravity's recommendation is accepted.

### 7.28 GitHub CLI commands for variables (verbatim)
```bash
R=WebDesigner786/social-autopilot
for v in ENABLE_LINKEDIN ENABLE_FACEBOOK ENABLE_INSTAGRAM ENABLE_X ENABLE_YOUTUBE RENDER_VIDEOS; do gh variable set $v --body false -R $R; done
gh variable set AUTOPILOT_ENABLED --body true -R $R
gh variable set GEMINI_TTS_MODEL --body gemini-3.8-flash-tts -R $R
gh variable set GEMINI_TTS_VOICE --body Charon -R $R
gh variable set VOICE_PROVIDER_EN --body gemini-tts -R $R
gh variable set VOICE_PROVIDER_UR --body gemini-tts -R $R
gh variable set MAX_GEMINI_TTS_CALLS_PER_RUN --body 2 -R $R
gh variable list -R $R
```
Check secret names (values never shown): `gh secret list -R WebDesigner786/social-autopilot`. Grep every secret/variable the workflows reference: `grep -rhoE "(secrets|vars)\.[A-Z_0-9]+" .github/workflows | sort -u` (re-run after pulling to catch new names such as VOICE_PROVIDER_EN/UR, FORCE_VOICE, GEMINI_FALLBACK_MODEL, FORCE_TEMPLATE_VIDEO).

### 7.29 Useful commands (verbatim)
```bash
# sync
git add -A && git commit -m "<message>"
git pull --rebase
git push
# check what is tracked / ignored
git check-ignore .env            # must print ".env"
git check-ignore media           # should print "media" (it did NOT, so media got committed)
git ls-files | grep '^media/' | head
# voice / video / preview (note DRY_RUN=false)
DRY_RUN=false npm run voice -- wasooli --lang ur --force-voice
DRY_RUN=false npm run voice -- wasooli --lang en --force-voice
DRY_RUN=false npm run video -- wasooli --lang all
DRY_RUN=false npm run video:preview -- wasooli
grep -iE "capture|fallback" media/wasooli/en/video.json
# queue
npm run queue:status
# pages / media URL checks (use curl, not the browser)
curl -sIL https://webdesigner786.github.io/social-autopilot/cards/wasooli/portrait.jpg | head -20
git fetch origin gh-pages
git ls-tree -r --name-only origin/gh-pages | head -60
# frames from a video (to send to Claude)
mkdir -p ~/frames
ffmpeg -i media/wasooli/en/vertical.mp4 -vf "fps=1/4,scale=540:-1" ~/frames/v_%02d.jpg
ffmpeg -i media/wasooli/en/landscape.mp4 -vf "fps=1/4,scale=640:-1" ~/frames/l_%02d.jpg
# installs
winget install Gyan.FFmpeg ; npm install ; npx playwright install chromium
```
Create the Pages branch from the laptop if needed: `DRY_RUN=false npm run media:publish -- wasooli` (then Settings → Pages → Deploy from a branch → `gh-pages` / `(root)` → Save).

### 7.30 Master checklist given to the user (verbatim, with status notes appended in section 6/9)
**Stage 0: local housekeeping**
- [ ] Delete `.secrets.local`, since you've already copied its values into GitHub.
- [ ] `git status` shows no `.env` or `.secrets.local`. Then `git add -A && git commit`, `git pull --rebase`, `git push`.
- [ ] `npm install`, `npx playwright install chromium`, and `ffmpeg -version` works.
- [ ] `npm run typecheck && npm test` is green.

**Stage 1: GitHub settings**
- [ ] Settings → Actions → General → **Read and write permissions**.
- [ ] Settings → Environments → `production`: you're the reviewer and **Prevent self-review is off**.
- [ ] Settings → General → **Issues** enabled.
- [ ] **Secrets (11):** `GEMINI_API_KEY`, `LINKEDIN_ACCESS_TOKEN`, `LINKEDIN_PERSON_URN`, `LINKEDIN_TOKEN_EXPIRES`, `META_PAGE_ID`, `META_PAGE_TOKEN`, `META_IG_USER_ID`, `META_APP_ID`, `META_APP_SECRET`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`.
- [ ] **Variables:** `AUTOPILOT_ENABLED=true`, `ENABLE_X=false`, `ENABLE_YOUTUBE=false`. For `ENABLE_LINKEDIN/FACEBOOK/INSTAGRAM`, use `false` during testing and flip each to `true` only for its test. For the voice settings, copy what your local `.env` uses (`VOICE_PROVIDER`, `VOICE_NAME`, `GEMINI_TTS_MODEL`, `GEMINI_TTS_VOICE`). Leave the schedule variables unset for now, since the code defaults are fine.
- [ ] `RENDER_VIDEOS` stays at its default until your videos look good. Check what the default is in `announce.yml`. (Later advice: set it to `false` explicitly until videos verified — done per user.)

**Stage 2: media hosting**
- [ ] Fix the custom-domain problem (Fix A or B).
- [ ] The `curl` check returns 200 with the right content type for one card, and for one video once you've published it.
- [ ] If you used Fix B, set `MEDIA_PUBLIC_BASE_URL`.
- [ ] Ask Antigravity (once) to make publishers wait until a media URL returns 200 before calling Meta or LinkedIn, if it doesn't already (prompt in 7.15).

**Stage 3: voice**
- [ ] Voice-fix prompt pasted and regenerate (done; provenance shows Gemini).
- [ ] Listen to Urdu and English. If the English Edge voice is poor, set `VOICE_PROVIDER_EN=gemini-tts` (done).
- [ ] Add any mispronounced words to `brand/pronunciation.json`.
- [ ] Run `npm run voice:sync-check -- wasooli`. If caption drift is above about 300 ms, discuss the Whisper option with Antigravity.

**Stage 4: video**
- [ ] Extract frames and send them to Claude; fix visuals before anything else.
- [ ] Re-render with `DRY_RUN=false npm run video -- wasooli --lang all`.
- [ ] Check English and Urdu verticals and landscapes: captions in sync and readable, Urdu script correct, the right page shown, nothing private visible, audio over music is clear, files under 100 MB.
- [ ] Run **video.yml** on GitHub for `wasooli`, download the artifact, and confirm it matches the local result.

**Stage 5: dry-runs on GitHub**
- [ ] **Announce New Repos** with `dry_run=true` and `repo=wasooli`: green, Telegram message, wave schedule shown.
- [ ] `npm run queue:status`: times fall inside 19:00-21:30 Asia/Karachi.
- [ ] Manual **queue** workflow run with `dry_run=true`: green, nothing posts.
- [ ] Test **cancel_queue_item** on a dry-run item.
- [ ] Phase 7 leftovers: the failure alert (`repo=this-repo-does-not-exist` creates one "Autopilot failed" issue, a second run updates it), **keepalive** makes no commit, and **linkedin-token-check** and **meta-token-check** are green.

**Stage 6: real posts (only after stages 2-5 pass)**
- [ ] Make a throwaway repo with a description, a README over 300 characters, and a Website URL. Don't use Wasooli (already recorded as posted).
- [ ] Temporarily set `POSTING_WINDOW_LOCAL=00:00-23:59`, `SECOND_WAVE_DELAY_HOURS=1` and `MAX_POSTS_PER_PLATFORM_PER_DAY=3`.
- [ ] Enable **one platform at a time** (Facebook first, then LinkedIn, then Instagram), run with `dry_run=false` and `repo=<throwaway>`, approve, and check the post. About an hour later (queue runs every 2 hours so up to 2), check that the second-language post appears from the queue.
- [ ] Each platform posted exactly once per language, a second run does nothing, and you got the approval summary and pre-alert on Telegram.

**Stage 7: cleanup and go-live**
- [ ] Delete test posts (Instagram deletion is manual) and the throwaway repo.
- [ ] Restore the three schedule variables to `19:00-21:30`, `60` and `1` (or remove the overrides).
- [ ] Re-enable all three platforms, set `RENDER_VIDEOS` as wanted, keep approval mode on.
Do NOT edit `state/posted.json` by hand, enable X or YouTube, or paste tokens into any chat.

### 7.31 `.env.example` as uploaded by the user (verbatim; this copy predates later Antigravity additions)
Later additions Antigravity reported but which are NOT in this uploaded copy: `VOICE_PROVIDER_EN`, `VOICE_PROVIDER_UR`, `FORCE_VOICE`, `GEMINI_FALLBACK_MODEL`, `FORCE_TEMPLATE_VIDEO`. Check the current file in the repo.
```
# GitHub username whose public repositories are monitored (defaults to WebDesigner786)
GITHUB_USERNAME=WebDesigner786

# Optional GitHub Personal Access Token (or Actions GITHUB_TOKEN) to raise API rate limits
GITHUB_TOKEN=

# Global dry-run mode: when "true", prints planned actions without posting or mutating state
DRY_RUN=true

# Global kill switch (GitHub Actions repository variable): must be "true" or every workflow exits cleanly
AUTOPILOT_ENABLED=true

# Optional custom path for the posted-repos state file (defaults to state/posted.json)
STATE_FILE=state/posted.json

# Optional custom path for the Plan B scheduled queue file (defaults to state/queue.json)
QUEUE_FILE=state/queue.json

# Gemini API key for generating structured social media copy (falls back to template if unset/unavailable)
GEMINI_API_KEY=

# Gemini model ID for v1beta generateContent (defaults to gemini-3.5-flash-lite)
GEMINI_MODEL=gemini-3.5-flash-lite

# Repository slug and branch used to construct raw.githubusercontent.com public card URLs
CARDS_REPO=WebDesigner786/social-autopilot
CARDS_BRANCH=main

# Local output directory for rendered JPEG cards (defaults to cards)
CARDS_DIR=cards

# Optional path to local personal brand avatar image for card brand strips (defaults to brand/avatar.png if present)
BRAND_AVATAR_PATH=

# Cache directory for generated project briefs (defaults to briefs)
BRIEFS_DIR=briefs

# Output directory for generated video narration audio, metadata, and captions (defaults to media; variants live in media/<repo>/en/ and media/<repo>/ur/)
MEDIA_DIR=media

# Multi-language publishing plan (JSON mapping platform -> ordered language array of "en" and/or "ur").
# Default when unset: {"linkedin":["en"],"facebook":["ur"],"instagram":["ur"],"x":["en"],"youtube":["ur"]}
LANG_PLAN={"linkedin":["en"],"facebook":["ur"],"instagram":["ur"]}

# Plan B second-wave scheduling defaults:
# Hours to wait after Wave 1 before Wave 2 enters the posting window (default 60)
SECOND_WAVE_DELAY_HOURS=60

# Comma-separated platforms that automatically schedule the alternate language as Wave 2 (default linkedin,facebook,instagram; set "none" to disable)
SECOND_WAVE_PLATFORMS=linkedin,facebook,instagram

# Local posting window (24h HH:MM-HH:MM) and IANA timezone for scheduled Wave 2 posts (defaults: 19:00-21:30 in Asia/Karachi, DST-free UTC+5)
POSTING_WINDOW_LOCAL=19:00-21:30
POSTING_TIMEZONE=Asia/Karachi

# Maximum posts per platform per local calendar day across ALL repos (default 1; excess items slide to the next day, oldest first)
MAX_POSTS_PER_PLATFORM_PER_DAY=1

# Minutes before dueAt to send the Telegram pre-post alert with cancel_queue_item instructions (default 125 for 2h cron)
QUEUE_PRE_ALERT_MINUTES=125

# Safety margin in days after a queued item's dueAt before gh-pages media auto-prune can delete its repo media (default 7)
QUEUE_RETENTION_SAFETY_DAYS=7

# Enable sequential variant video rendering during run:prepare (default "true" in announce.yml; "false" locally unless set)
RENDER_VIDEOS=false

# Per-run TTS cost/quota guards (cache hits never consume budget)
MAX_TTS_CALLS_PER_RUN=4
MAX_GEMINI_TTS_CALLS_PER_RUN=1

# Burned-in Urdu video caption script mode: auto (Urdu RTL script via bundled Noto Naskh Arabic OFL font, falling back to Roman Urdu if libass/fribidi/harfbuzz/font unavailable), urdu, or roman
URDU_CAPTION_SCRIPT=auto

# Narration script & voiceover language for single-variant CLI runs: en (default), ur, or roman-ur
VOICE_LANG=en

# TTS provider selection: auto (en: edge-tts->piper; ur/roman-ur: gemini-tts->edge-tts->piper), gemini-tts, edge-tts, or piper
VOICE_PROVIDER=auto

# Optional Edge TTS voice override (defaults: en-US-AndrewNeural for en; ur-PK-AsadNeural for ur/roman-ur; also ur-PK-UzmaNeural)
VOICE_NAME=

# Optional speaking rate adjustment (Edge TTS % e.g. -8%, +0%, default). Defaults: "default" for en, "-8%" for ur/roman-ur
VOICE_RATE=

# Optional pitch adjustment (Edge TTS Hz e.g. +0Hz, -2Hz, default). Defaults: "default" for en, "+0Hz" for ur/roman-ur
VOICE_PITCH=

# Optional pronunciation dictionary override (defaults to brand/pronunciation.json; applied to spoken TTS text only)
PRONUNCIATION_PATH=

# Google Gemini TTS settings (primary Urdu provider under VOICE_PROVIDER=auto when GEMINI_API_KEY is set)
GEMINI_TTS_MODEL=gemini-3.8-flash-tts
GEMINI_TTS_VOICE=Charon

# Caption timing aligner when TTS provider has no word boundaries (e.g. Gemini TTS / Piper):
# silencedetect (default: ffmpeg silencedetect + char-weighted distribution), whisper (optional CPU aligner), or estimated
CAPTION_ALIGN=silencedetect
# Optional Whisper alignment overrides (used ONLY when CAPTION_ALIGN=whisper; disabled by default)
WHISPER_BIN=
WHISPER_MODEL_PATH=
FASTER_WHISPER_MODEL=small
PYTHON_BIN=

# Optional explicit path to ffmpeg binary for -16 LUFS loudness normalization (defaults to ffmpeg on PATH)
FFMPEG_PATH=

# Optional Piper offline TTS fallback configuration (used if Edge TTS fails or VOICE_PROVIDER=piper)
PIPER_BIN=
PIPER_MODEL_PATH=
PIPER_MODEL_EN=
PIPER_MODEL_UR=

# Optional background music track override in assets/music/ (e.g. soft-horizon.wav, pulse-minimal.wav, or "none")
VIDEO_MUSIC_TRACK=

# Optional manually-recorded talking-head avatar clip path for PiP overlay (see docs/avatar-lane.md)
VIDEO_AVATAR_CLIP=

# Public media hosting via GitHub Pages (keeps binary cards/videos off main)
MEDIA_HOST=gh-pages
# Optional override for public media base URL (defaults to https://<owner>.github.io/<repo>)
MEDIA_PUBLIC_BASE_URL=
# Git branch used for GitHub Pages static media hosting (defaults to gh-pages)
MEDIA_GH_PAGES_BRANCH=gh-pages
# Days to retain hosted media for already-announced repos before auto-pruning (defaults to 30)
MEDIA_RETENTION_DAYS=30

# Optional repository name to force-announce during prepare (e.g. my-app or owner/my-app)
FORCE_REPO=

# Platform enable flags (each platform is disabled unless explicitly set to "true")
ENABLE_LINKEDIN=false
ENABLE_FACEBOOK=false
ENABLE_INSTAGRAM=false
ENABLE_X=false
# Optional YouTube Shorts publisher (DISABLED by default — unaudited Google Cloud projects lock uploads to private)
ENABLE_YOUTUBE=false

# LinkedIn OAuth app credentials (used ONLY locally by "npm run auth:linkedin")
LINKEDIN_CLIENT_ID=
LINKEDIN_CLIENT_SECRET=
LINKEDIN_REDIRECT_URI=http://localhost:3000/callback

# LinkedIn runtime credentials (set as GitHub Actions repository secrets)
LINKEDIN_ACCESS_TOKEN=
LINKEDIN_PERSON_URN=
LINKEDIN_TOKEN_EXPIRES=
# LinkedIn REST API LinkedIn-Version header in YYYYMM format (defaults to 202611)
LINKEDIN_API_VERSION=202611

# Meta App credentials (used locally by "npm run auth:meta" and by weekly /debug_token check)
META_APP_ID=
META_APP_SECRET=

# Meta runtime credentials for Facebook Page & Instagram Business publishing (GitHub secrets)
META_PAGE_ID=
META_PAGE_TOKEN=
META_IG_USER_ID=
# Meta Graph API version (defaults to v27.0)
META_GRAPH_VERSION=v27.0

# Optional Telegram Bot notifications (non-blocking; leave unset to disable)
TELEGRAM_BOT_TOKEN=
TELEGRAM_CHAT_ID=

# Optional YouTube Data API v3 Shorts upload credentials (leave ENABLE_YOUTUBE=false unless audited)
YOUTUBE_CLIENT_ID=
YOUTUBE_CLIENT_SECRET=
YOUTUBE_REFRESH_TOKEN=
# Must only be set to "true" after passing a YouTube API Services Compliance Audit (otherwise uploads stay private)
YOUTUBE_API_AUDITED=false
YOUTUBE_PRIVACY_STATUS=private

```

### 7.32 `media/wasooli/en/video.json` as uploaded (verbatim — English video render manifest)
```json
{
  "dryRun": false,
  "repoName": "wasooli",
  "variantSubdir": "en",
  "language": "en",
  "captionScriptMode": "english",
  "captureMode": "live-playwright",
  "voice": {
    "audioPath": "D:\\social-autopilot\\social-autopilot\\media\\wasooli\\en\\voice.mp3",
    "language": "en",
    "requestedMode": "gemini-tts",
    "provider": "gemini-tts",
    "voice": "gemini-3.8-flash-tts:Charon",
    "model": "gemini-3.8-flash-tts",
    "rate": "default",
    "pitch": "default",
    "spokenTextHash": "53c6babc4b189edc566a6db0",
    "cacheHit": false,
    "fallbackUsed": false,
    "fallbackReasons": []
  },
  "scriptSource": "gemini",
  "slideLayouts": {
    "vertical": [
      {
        "slideKey": "intro-vertical",
        "orientation": "vertical",
        "width": 1080,
        "height": 1920,
        "contentBounds": {
          "x": 84,
          "y": 156,
          "width": 912,
          "height": 1057
        },
        "zoomedBounds": {
          "x": 56.64,
          "y": 107.76,
          "width": 966.72,
          "height": 1120.42
        },
        "captionZone": {
          "x": 70,
          "y": 1290,
          "width": 920,
          "height": 270
        },
        "captionClearancePx": 61.8,
        "minEdgeMarginAtMaxZoomPx": 56.6
      },
      {
        "slideKey": "outro-vertical",
        "orientation": "vertical",
        "width": 1080,
        "height": 1920,
        "contentBounds": {
          "x": 256,
          "y": 397,
          "width": 569,
          "height": 572
        },
        "zoomedBounds": {
          "x": 238.96,
          "y": 363.22,
          "width": 603.14,
          "height": 606.32
        },
        "captionZone": {
          "x": 70,
          "y": 1290,
          "width": 920,
          "height": 270
        },
        "captionClearancePx": 320.5,
        "minEdgeMarginAtMaxZoomPx": 237.9
      }
    ],
    "landscape": [
      {
        "slideKey": "intro-landscape",
        "orientation": "landscape",
        "width": 1920,
        "height": 1080,
        "contentBounds": {
          "x": 110,
          "y": 74,
          "width": 1700,
          "height": 655
        },
        "zoomedBounds": {
          "x": 59,
          "y": 46.04,
          "width": 1802,
          "height": 694.3
        },
        "captionZone": {
          "x": 120,
          "y": 780,
          "width": 1680,
          "height": 220
        },
        "captionClearancePx": 39.7,
        "minEdgeMarginAtMaxZoomPx": 46
      },
      {
        "slideKey": "outro-landscape",
        "orientation": "landscape",
        "width": 1920,
        "height": 1080,
        "contentBounds": {
          "x": 725,
          "y": 183,
          "width": 472,
          "height": 434
        },
        "zoomedBounds": {
          "x": 710.9,
          "y": 161.58,
          "width": 500.32,
          "height": 460.04
        },
        "captionZone": {
          "x": 120,
          "y": 780,
          "width": 1680,
          "height": 220
        },
        "captionClearancePx": 158.4,
        "minEdgeMarginAtMaxZoomPx": 161.6
      }
    ]
  },
  "musicTrack": "pulse-minimal.wav",
  "avatarClipUsed": false,
  "vertical": {
    "kind": "vertical",
    "path": "D:\\social-autopilot\\social-autopilot\\media\\wasooli\\en\\vertical.mp4",
    "width": 1080,
    "height": 1920,
    "durationSec": 37.23,
    "bytes": 3681975
  },
  "landscape": {
    "kind": "landscape",
    "path": "D:\\social-autopilot\\social-autopilot\\media\\wasooli\\en\\landscape.mp4",
    "width": 1920,
    "height": 1080,
    "durationSec": 37.23,
    "bytes": 3545864
  },
  "teaser": {
    "kind": "teaser",
    "path": "D:\\social-autopilot\\social-autopilot\\media\\wasooli\\en\\teaser-15s.mp4",
    "width": 1080,
    "height": 1920,
    "durationSec": 15,
    "bytes": 1091739
  },
  "verticalAssPath": "D:\\social-autopilot\\social-autopilot\\media\\wasooli\\en\\captions-vertical.ass",
  "landscapeAssPath": "D:\\social-autopilot\\social-autopilot\\media\\wasooli\\en\\captions-landscape.ass",
  "captionTextPath": "D:\\social-autopilot\\social-autopilot\\media\\wasooli\\en\\caption.txt",
  "captionJsonPath": "D:\\social-autopilot\\social-autopilot\\media\\wasooli\\en\\caption.json",
  "manifestPath": "D:\\social-autopilot\\social-autopilot\\media\\wasooli\\en\\video.json"
}

```

---

## 8. OPEN QUESTIONS, BLOCKERS & LOOSE ENDS

Items marked **[UNCONFIRMED]** need verification — do not guess.

### Blockers / bugs
1. **`media/` was committed to `main`.** Commit `374444c` (and probably the earlier "fix: voice provenance…" commit) tracked `media/wasooli/**` (mp4s, wavs, voice.json, captions; 12.71 MiB pushed). Design intent: binaries live on `gh-pages`, not `main`. `git check-ignore media` was supposed to print `media` before committing; it evidently did not. Need: add `media/` to `.gitignore`, `git rm -r --cached media`, commit and push; also confirm no workflow depends on committed media in `main` (queue Wave-2 items use hosted gh-pages media).
2. **Script validator is too strict.** `captionScript` word-count check ("expected roughly 65-110 words") rejected Gemini output with 41 words (English, voice run) and 52 words (Urdu/Roman-Urdu, video run) and silently fell back to the template. Consequences: the English voice test run used a poor template script; the Urdu video was skipped by the template-video gate. Needs a language-aware range tied to the 30–45 s target and a retry-with-validator-feedback loop (new prompt drafted in section 9, step 5).
3. **Video visual quality is unverified.** `npm run video:preview -- wasooli` was run in DRY_RUN mode (planned only) so no contact sheets exist; the user has not yet shown new frames after the layout/brief fixes. Claude has only seen the OLD (pre-fix) frames: slideshow fallback with cropped 4:5 slides, overlapping captions, repo-trivia copy. The new English video used live capture (`captureMode: live-playwright`) — whether it looks right is unknown.
4. **Urdu video not rendered yet** (skipped), so Urdu RTL caption rendering is unverified. The Roman-Urdu automatic fallback (`captionScriptMode: roman-ur-fallback`) exists if libass/fribidi/harfbuzz or the font are missing.
5. **Pages/media host is not fully verified.** `github.io/social-autopilot/...` 301→`media.m-abdullah.me/cards/wasooli/portrait.jpg` then `200 OK`, but content-type, HTTPS enforcement, a video URL, and the `MEDIA_PUBLIC_BASE_URL` variable are unconfirmed. If publishers use the `github.io` URL, the 301 redirect may break Meta/LinkedIn fetches — set `MEDIA_PUBLIC_BASE_URL=https://media.m-abdullah.me` so URLs are built directly on the media domain. Also unknown: whether the `m-abdullah.me` custom domain was removed from the `WebDesigner786.github.io` user site (Fix A) or the subdomain approach (Fix B) is the one in place; the main portfolio must keep working on Vercel.
6. **Cloud video render never tested** (`video.yml` run on GitHub, artifact check). `RENDER_VIDEOS=false` currently.
7. **Real publishing of video/carousel/Reels/Wave-2 never tested** on any platform; all `ENABLE_*` flags are `false`, so the cloud posts nothing right now (intentional).

### Security / hygiene
8. **[UNCONFIRMED]** LinkedIn access token appeared in a screenshot earlier in the chat. Claude told the user to revoke the app under LinkedIn Settings → Permitted services, re-run `npm run auth:linkedin`, and store new values (`LINKEDIN_ACCESS_TOKEN`, `LINKEDIN_PERSON_URN`, `LINKEDIN_TOKEN_EXPIRES`). The user later said LinkedIn posting works, but never explicitly confirmed the rotation. First-token expiry was 2027-01-28T08:16:26Z. The expiry-alert workflow depends on `LINKEDIN_TOKEN_EXPIRES` being correct.
9. **[UNCONFIRMED]** `.secrets.local` deletion (a folder screenshot showed it still present after the Meta step).
10. Confirm all 11 secrets exist (`gh secret list`) and no values leaked into logs/artifacts (Antigravity added a redaction layer; spot-check a run log and the `drafts.json` artifact).
11. Whether the user has `GITHUB_TOKEN` (PAT) locally is unknown/optional.

### Phase 7 leftovers (never confirmed by the user)
12. Failure alert test (`repo=this-repo-does-not-exist` → exactly one "Autopilot failed" Issue; second run updates it; close it afterwards).
13. `keepalive` manual run (should make no commit while recent commits exist).
14. `linkedin-token-check` and `meta-token-check` manual runs (green, no Issue). Meta check needs `META_APP_ID`/`META_APP_SECRET` secrets.

### Config questions
15. **[UNCONFIRMED]** `GEMINI_FALLBACK_MODEL` (recommended `gemini-3.6-flash`) set locally and in GitHub variables? Model names/versions (`gemini-3.5-flash-lite`, `gemini-3.8-flash-tts`, `gemini-3.6-flash`, Graph `v27.0`, LinkedIn `202611`) come from Antigravity and were not verified by Claude; if an API rejects a version, override via the matching variable (`META_GRAPH_VERSION`, `LINKEDIN_API_VERSION`, `GEMINI_MODEL`, `GEMINI_TTS_MODEL`).
16. **[UNCONFIRMED]** Whether the optional "wait until media URL returns 200 with correct content-type before calling Meta/LinkedIn" prompt (7.15 add-on) was pasted. Pages deployments can lag minutes.
17. `MAX_GEMINI_TTS_CALLS_PER_RUN=2` is enough for 2 languages (one call each) but Gemini free-tier quotas are unknown; 503 "high demand" spikes happen. Cached audio avoids re-spend.
18. Brief content: `techStack` for Wasooli includes "Vitest" (dev tool) — should be removed; the five features should be checked against the user's README (the user has not confirmed).
19. `brand/voice.md` and `brand/pronunciation.json` must be edited/committed by the user (voice should sound like the user); any mispronounced term (e.g. Next.js, Supabase, Wasooli, Raast) must be added to the dictionary after listening. Optional `brand/avatar.png` should be committed so the runner can use it (local `BRAND_AVATAR_PATH` doesn't exist on GitHub).
20. English voice quality: with Gemini Charon via `VOICE_PROVIDER_EN=gemini-tts`, the user hasn't yet reported whether the English voice is acceptable. The audio-quality judgement always comes from the user (Claude can't hear).
21. Caption sync with Gemini (no word timestamps): `silencedetect` anchoring is used; drift unknown until `npm run voice:sync-check -- wasooli` is run; Whisper aligner is optional and unbuilt/disabled (`CAPTION_ALIGN=whisper`; would need install size/runtime/licence review).
22. AI-voice/AI-content disclosure rules on Meta/LinkedIn — unverified; consider a caption note.
23. Free-tier terms: Gemini free tier content may be used to improve Google products; acceptable for public repo content only.
24. Weekend/Jummah-aware scheduling not implemented (user not asked; offered).
25. Posting window (19:00–21:30 Asia/Karachi) is a guess; analytics (Phase 14) should refine it. The queue runs every 2 hours, so actual posting happens at the next cron tick inside the window plus GitHub scheduling delay.
26. Daily cap (1/platform/day) can delay busy weeks; backfill will share it.
27. Instagram deletion of test posts is manual. The existing Wasooli posts on LinkedIn/Facebook/Instagram are real announcements the user accepted (not test posts to delete) — user did not say otherwise.
28. Telegram `DRY RUN` messages are the only notifications seen so far; "published" messages with real post links and pre-alerts are untested live.
29. Wasooli must not be re-announced; to test live posting use a throwaway repo (description, README > 300 chars, Website URL) — create one per platform test or ask Antigravity how to reset a throwaway repo's state; never hand-edit `state/posted.json`.
30. Node deprecation warning in Actions ("Node.js 20 is deprecated… forced to Node 24") is harmless; could bump `actions/checkout`/`setup-node` later.
31. LF/CRLF warnings on Windows are cosmetic.
32. `LANG_PLAN` code default still includes `x` and `youtube` keys (both disabled).
33. X remains unbuilt/paid (optional Phase 15); YouTube Shorts disabled (unaudited projects upload as private); WhatsApp is manual.

---

## 9. NEXT STEPS & LEFTOVER TASKS (do in this order; one checkpoint at a time)

**Step 1 — Stop tracking media in `main`** (then confirm nothing breaks):
```bash
git check-ignore media            # if it prints nothing:
echo "media/" >> .gitignore
git rm -r --cached media
git add .gitignore
git commit -m "chore: stop tracking rendered media"
git pull --rebase && git push
```
Ask Antigravity (only if needed) to confirm no workflow/test depends on `media/` being in `main` and that Wave-2 queue items rely on gh-pages-hosted media.

**Step 2 — Confirm GitHub config state** (names only):
```bash
gh variable list -R WebDesigner786/social-autopilot
gh secret list -R WebDesigner786/social-autopilot
grep -rhoE "(secrets|vars)\.[A-Z_0-9]+" .github/workflows | sort -u
```
Add if missing: `GEMINI_FALLBACK_MODEL=gemini-3.6-flash` (variable, and in local `.env`), and `MEDIA_PUBLIC_BASE_URL=https://media.m-abdullah.me` (variable) once the media host is confirmed.

**Step 3 — Verify the media host:**
```bash
curl -sIL https://webdesigner786.github.io/social-autopilot/cards/wasooli/portrait.jpg | grep -iE "^HTTP|content-type|location"
curl -sI https://media.m-abdullah.me/cards/wasooli/portrait.jpg | grep -iE "^HTTP|content-type"
git fetch origin gh-pages && git ls-tree -r --name-only origin/gh-pages | head -60
```
Want: final `HTTP/…200`, `content-type: image/jpeg`, no redirect chain for the base URL used by the publishers, HTTPS working. Check Settings → Pages (custom domain `media.m-abdullah.me`, Enforce HTTPS if available) and that `m-abdullah.me` (Vercel) still serves the portfolio. After the first media publish, a video URL under `<base>/media/wasooli/en/vertical.mp4` should play in an incognito tab.

**Step 3b — Rotate/confirm LinkedIn token:** confirm with the user that the exposed token was revoked and replaced, `LINKEDIN_TOKEN_EXPIRES` updated, `.secrets.local` deleted.

**Step 4 — Generate and review the new video visuals** (the real check Claude has not seen yet):
```bash
DRY_RUN=false npm run video:preview -- wasooli
```
Ask the user to upload the contact sheets in `media/wasooli/preview/` (and/or frames from the ffmpeg command in 7.29). Check: live capture shows the right page, no cropped content, captions never overlap text, nothing private visible, readable at phone size. Also `grep -iE "capture|fallback" media/wasooli/en/video.json` (earlier result: `captureMode: live-playwright`, `fallbackUsed: false`). Ask the user to describe the English voice and whether captions track speech; run `npm run voice:sync-check -- wasooli` and review drift.

**Step 5 — Fix the script-validation strictness (NEW prompt — drafted in this session, not yet shown to the user):**
```
Fix script validation so Gemini output isn't thrown away for small word-count misses:
1. The captionScript word-count check currently rejects 41-52 words ("expected roughly 65-110"). Make the allowed range depend on the language and the target duration (30-45 s at the measured speaking rate: derive min/max words from the actual pace; for Roman Urdu captions allow a lower minimum than English because Roman Urdu captions are denser), and validate the SPOKEN script's duration estimate rather than the caption word count where they differ.
2. When validation fails, retry the Gemini call up to 2 times with the exact validator feedback (e.g. "your caption script had 52 words; produce 60-100 words"), before using the template. Log each attempt and reason without secrets.
3. Keep the TEMPLATE FALLBACK gate for videos: if all retries fail, skip the video as now.
4. Also remove dev-tool names (Vitest, ESLint, Prettier, etc.) from the brief's techStack unless the product is a developer tool.
5. Tests (mocked) for: too-short output then success on retry, persistent failure -> template, Roman Urdu range, English range, dev-tool filtering. Run typecheck + tests and report what changed. Don't claim anything sounds or reads right; report only what you measured.
```
Then regenerate: `rm -rf media/wasooli`, run voice for en and ur with `--force-voice`, confirm `Script Source: gemini`, `Provider: gemini-tts`, `Fallback: no`; render `DRY_RUN=false npm run video -- wasooli --lang all` and confirm BOTH languages render. Inspect `media/wasooli/ur/voice.json` / `captions.srt` in an editor (Git Bash shows Urdu reversed); paste the Urdu spoken script to Claude for wording review; user listens to both voices and reports; update `brand/pronunciation.json` for mispronounced terms. Check Urdu burned-in captions (RTL shaping) via preview frames; use `URDU_CAPTION_SCRIPT=roman` if unreliable.

**Step 6 — Cloud video render:** commit + `git pull --rebase` + push; set `GEMINI_FALLBACK_MODEL` variable; run **video.yml** for `wasooli` (both languages), download the artifact, compare with local; check duration (target ≤ ~10 min) and that Gemini TTS works from the runner. When it looks right, set `RENDER_VIDEOS=true`.

**Step 7 — Phase 7 leftovers + dry-runs on GitHub (Stage 5 of the checklist):** failure-alert Issue test (create then close the Issue), keepalive manual run, linkedin/meta token-check runs; **Announce New Repos** dry-run for `wasooli` (check run summary shows variants, waves, Telegram message); `npm run queue:status` (times in the 19:00–21:30 Karachi window); manual **queue** workflow with `dry_run=true`; **cancel_queue_item** test.

**Step 8 — Real publishing tests (Stage 6):** throwaway repo; temporarily set `POSTING_WINDOW_LOCAL=00:00-23:59`, `SECOND_WAVE_DELAY_HOURS=1`, `MAX_POSTS_PER_PLATFORM_PER_DAY=3`; enable ONE platform at a time (Facebook → LinkedIn → Instagram) with `dry_run=false` and `repo=<throwaway>`; approve in the `production` environment; verify the post (video/carousel/image as intended), exactly-once behaviour, second run does nothing, Telegram approval summary + pre-alert, Wave 2 posts appear from the queue (up to 2 h later); verify fallback behaviour (video → carousel → image) by observing Telegram alerts if any. Then restore variables and delete test posts and the throwaway repo (Instagram deletion is manual).

**Step 9 — Go-live settings:** restore schedule defaults; set `ENABLE_LINKEDIN/FACEBOOK/INSTAGRAM=true`; keep `ENABLE_X=false`, `ENABLE_YOUTUBE=false`; `RENDER_VIDEOS=true`; keep approval mode; watch 3–5 real announcements (check voice, pronunciation, captions, privacy of screenshots) before considering auto-publish. Calendar the LinkedIn token expiry (~60 days; reminder Issue 7 days before) and the weekly Meta token check.

**Step 10 — Remaining features (paste prompts from 7.24 and 7.25 one at a time, verify each):** backfill queue for the 21 old repos (topic `backfill`; weekly; strongest first) + weekly build-in-public digest + release posts + `PUBLISH_MODE=auto` validator (default stays approval); then Phase 14 (Bluesky/Mastodon/Threads/Dev.to publishers, engagement reply-drafts to Telegram — never auto-reply — analytics report, `brand/learnings.md`); then optional Phase 15 (X, paid) from 7.26.

**Step 11 — Optional polish ideas mentioned but not built:** Whisper-based word alignment, weekend/Jummah-aware scheduling, third wave (short teaser a week later), Urdu/English per-platform tuning from analytics, `.nojekyll` + placeholder `index.html` on `gh-pages`, bumping Actions to Node 24-compatible versions.

---
END OF HANDOFF
