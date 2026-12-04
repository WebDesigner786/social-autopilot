# CLAUDE.md

## What this is
`social-autopilot`: a $0, GitHub-Actions-only pipeline (Node 20 + TypeScript ESM strict, vitest, tsx). It detects new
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
- Never re-announce Wasooli. Live publishing tests use a throwaway repo.
- Keep approval mode (GitHub Environment `production`).
- No auto-like, follow, comment or DM. No scraping. Capture only the user's own deployments.
- Instagram gets JPEG only.
- Don't run workflows, commit or push unless the user asks for it in that turn.

## Settled decisions (do not re-litigate; detail in docs/handoff.md section 5 and Appendix A section 5)
1. Voice: Gemini TTS "Charon" for EN and UR. Edge/Piper are only fallbacks.
2. Template-fallback gate: 3 failed script validations mean `scriptSource='template'`, and then video and TTS are skipped
   unless `FORCE_TEMPLATE_VIDEO=true`. The final retry uses `GEMINI_FALLBACK_MODEL`.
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

Everything else (model IDs, variables and secret names, approved scripts, measured facts, open questions, the full
go-live checklist) is in **docs/handoff.md**. Sections 1-9 are the current state and win over Appendix A.

## Current state / next step
`main` is at `9fcf112` ("chore: harden cloud video workflow"), pushed. **Next: the first cloud render of `video.yml`**
(wasooli, `voice_lang=all`, `check_models=true`). It is still pending. Then review its artifacts against the
checks in handoff section 8.1 before setting `RENDER_VIDEOS=true`.
