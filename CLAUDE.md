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
   diagnose/preview steps `continue-on-error`.
10. Keep `RENDER_VIDEOS=false` until a cloud render is verified.
11. Plan B scheduling: Wave 1 now, Wave 2 about 60 h later, window 19:00–21:30 Asia/Karachi, max 1 post per platform per day.
12. Cards are deterministic (satori + resvg + sharp → JPEG). No AI images. No talking-head AI video.
13. Caption fonts: Noto Nastaliq Urdu Bold (Urdu, 95/108) + Inter Bold (English 62/70, Latin words in Urdu lines 60/68), OFL, set only in `src/fonts.ts`. Jameel Noori Nastaleeq is not committable (license). Workflow fail-fast: `npm run fonts:check -- --probe-ffmpeg`.
14. Queue timing does not rely on GitHub cron: `queue-waiter.yml` (GITHUB_TOKEN, no new secrets) sleeps until items are due and
    dispatches `queue.yml`; the cron is backup only; one Telegram alert per item >45 min overdue. External scheduler = documented fallback only.

Everything else (model IDs, variables and secret names, approved scripts, measured facts, open questions, the full
go-live checklist) is in **docs/handoff.md**. Sections 1-9 are the current state and win over Appendix A.

## Current state / next step
As of 2026-12-04: cloud video render verified (pinned approved scripts in `brand/approved-scripts/`, no mixed-script Urdu),
`RENDER_VIDEOS=true` set. Phase B GitHub dry-runs passed (queue, cancel, failure Issue, keepalive, token checks) except the
announce dry-run, which waits at the `production` approval gate (only the user approves). Phase C done: media-URL readiness
guard (`src/media-ready.ts`), AI voiceover disclosure (`AI_VOICEOVER_DISCLOSURE`), final captions + video links in approval
previews. Permanent skip list `brand/skip-repos.json` (wasooli) added. **Next: GATE 1** - user creates a throwaway repo, then live tests one platform at a time
(Facebook -> LinkedIn -> Instagram) with temporary `POSTING_WINDOW_LOCAL=00:00-23:59`, `SECOND_WAVE_DELAY_HOURS=1`,
`MAX_POSTS_PER_PLATFORM_PER_DAY=3`. See docs/handoff.md section 9.
