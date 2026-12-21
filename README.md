# social-autopilot

GitHub Actions-only automation (Node.js 24 + TypeScript ESM, `strict` mode) that detects new public GitHub repositories from `WebDesigner786` (listed on [m-abdullah.me](https://m-abdullah.me)) and prepares announcements for LinkedIn, Facebook Page, Instagram, and X.

## Repository Eligibility Rules

A repository is detected as a candidate if it is **not** already recorded in `state/posted.json` and meets either:

1. **Standard eligibility** (all required):
   - Public (`private === false`)
   - Not a fork (`fork === false`)
   - Not archived (`archived === false`)
   - Has a live website URL — either in the GitHub `homepage` field or as a link in the README pointing to a recognized deployment host (`vercel.app`, `netlify.app`, `github.io`, `pages.dev`, `onrender.com`, `railway.app`, `fly.dev`, `web.app`, `firebaseapp.com`, `herokuapp.com`, `surge.sh`, etc.)
   - Has a non-empty GitHub description **or** a README longer than 300 characters

2. **Manual override**:
   - Any public, non-fork repository with the GitHub topic `announce` is eligible regardless of archived status, live URL, description, or README length.

## Manual Setup Steps

### 1. Install Dependencies

Requires **Node.js 24+** (what CI runs; `.nvmrc` pins it).

```bash
npm install
```

### 2. Configure Local Environment Variables (Optional)

Copy `.env.example` to `.env` if you want to customize settings or raise GitHub API rate limits locally:

```bash
cp .env.example .env
```

Environment variables (see `.env.example`):

| Variable | Default | Purpose |
| --- | --- | --- |
| `GITHUB_USERNAME` | `WebDesigner786` | GitHub account to monitor |
| `GITHUB_TOKEN` | _(unset)_ | Optional PAT / Actions token to raise GitHub API rate limits (60/hr unauthenticated → 5,000/hr authenticated) |
| `DRY_RUN` | `false` | When `true`, prints planned actions without posting or modifying state |
| `AUTOPILOT_ENABLED` | _(unset)_ | Global kill switch (GitHub repo variable); must be `"true"` or every workflow exits cleanly with a notice |
| `STATE_FILE` | `state/posted.json` | Path to the Git-backed posted state file |
| `QUEUE_FILE` | `state/queue.json` | Path to the Git-backed Plan B scheduled queue file |
| `GEMINI_API_KEY` | _(unset)_ | Gemini API key from Google AI Studio for generating social copy (falls back to a deterministic template if unset or unavailable) |
| `GEMINI_MODEL` | `gemini-3.5-flash-lite` | Gemini model ID called via `v1beta generateContent` (retried ~4x with exponential backoff + jitter on HTTP 503/429/500/timeouts, honouring `Retry-After`) |
| `GEMINI_FALLBACK_MODEL` | _(unset / off)_ | Optional secondary Gemini model tried after primary retries exhaust (recommended: `gemini-3.6-flash`) |
| `FORCE_TEMPLATE_VIDEO` | `false` | Set `true` to allow rendering/publishing video when `scriptSource` is `template` (by default cards remain enabled while video is skipped with a `TEMPLATE FALLBACK` warning) |
| `CARDS_REPO` | `WebDesigner786/social-autopilot` | GitHub `owner/repo` slug used to construct public `raw.githubusercontent.com` URLs for Instagram/social cards |
| `CARDS_BRANCH` | `main` | Branch name used in public card URLs |
| `CARDS_DIR` | `cards` | Directory where rendered JPEG cards are saved (`cards/<repo-name>/`) |
| `BRAND_AVATAR_PATH` | _(unset)_ | Optional local avatar image path for the personal brand strip (falls back to `brand/avatar.*`, GitHub profile avatar, or `MA` monogram) |
| `BRIEFS_DIR` | `briefs` | Cache directory for structured project briefs (`briefs/<repo-name>.json`) |
| `MEDIA_DIR` | `media` | Output directory for per-language variant voiceovers, captions, and videos (`media/<repo-name>/en/`, `media/<repo-name>/ur/`) |
| `LANG_PLAN` | `{"linkedin":["en"],"facebook":["ur"],"instagram":["ur"],"x":["en"],"youtube":["ur"]}` | JSON mapping each platform to one or more language variants (`"en"`, `"ur"`). First language posts in Wave 1; any second language is staggered into Wave 2. |
| `SECOND_WAVE_DELAY_HOURS` | `60` | Hours to wait after Wave 1 before a queued second-language post enters the posting window |
| `SECOND_WAVE_PLATFORMS` | `linkedin,facebook,instagram` | Comma-separated platforms that automatically schedule the alternate language as Wave 2 (set `none` to disable) |
| `POSTING_WINDOW_LOCAL` | `19:00-21:30` | Local 24h posting window for scheduled Wave-2 items (with 0–15 min random jitter inside the window) |
| `POSTING_TIMEZONE` | `Asia/Karachi` | IANA time zone for `POSTING_WINDOW_LOCAL` and daily caps (DST-free UTC+5 for `Asia/Karachi`) |
| `MAX_POSTS_PER_PLATFORM_PER_DAY` | `1` | Daily post cap per platform across **all** repositories (excess items slide to the next day, oldest first) |
| `QUEUE_PRE_ALERT_MINUTES` | `125` | Lead window in minutes before `dueAt` to send the one-time Telegram pre-post alert with `cancel_queue_item` instructions |
| `QUEUE_RETENTION_SAFETY_DAYS` | `7` | Safety margin in days after a queued item's `dueAt` before `gh-pages` auto-prune can remove that repo's hosted media |
| `RENDER_VIDEOS` | `false` (`true` in `announce.yml`) | Render required language variant videos sequentially during `run:prepare` |
| `MAX_TTS_CALLS_PER_RUN` | `4` | Per-run cap on non-cached TTS calls across all variants (cache hits consume `0`) |
| `MAX_GEMINI_TTS_CALLS_PER_RUN` | `1` | Per-run cap on non-cached Gemini TTS calls |
| `URDU_CAPTION_SCRIPT` | `auto` | Burned-in Urdu caption script mode: `auto` (RTL Urdu script via bundled OFL `Noto Nastaliq Urdu` Bold with Latin words in `Inter` Bold, auto-falling back to Roman Urdu if shaping/font unavailable), `urdu`, or `roman` |
| `VOICE_LANG` | `en` | Narration language for single-variant CLI runs: `en` (English), `ur` (Urdu script), or `roman-ur` (Roman-Urdu) |
| `VOICE_PROVIDER` | `auto` | Global TTS provider fallback mode: `auto`, `gemini-tts`, `edge-tts`, or `piper` (each keeps its fallback chain) |
| `VOICE_PROVIDER_EN` | _(inherits `VOICE_PROVIDER`)_ | Per-language English TTS provider (`auto` \| `gemini-tts` \| `edge-tts` \| `piper`); set `gemini-tts` to use Gemini TTS for English too |
| `VOICE_PROVIDER_UR` | _(inherits `VOICE_PROVIDER`)_ | Per-language Urdu TTS provider (`auto` \| `gemini-tts` \| `edge-tts` \| `piper`) |
| `FORCE_VOICE` | `false` | Ignore all cached voiceovers and regenerate fresh TTS audio (same as `--force-voice` CLI flag) |
| `VOICE_NAME` | _(auto)_ | Optional Edge TTS voice override (defaults to `en-US-AndrewNeural` for `en`, `ur-PK-AsadNeural` for `ur` / `roman-ur`) |
| `FFMPEG_PATH` | `ffmpeg` | Optional explicit path to `ffmpeg` for `-16 LUFS` loudness normalization |
| `PIPER_BIN` | `piper` | Optional path to local `piper` binary for offline TTS fallback |
| `PIPER_MODEL_PATH` | _(unset)_ | Optional default Piper `.onnx` voice model path (or language-specific `PIPER_MODEL_EN` / `PIPER_MODEL_UR`) |
| `VIDEO_MUSIC_TRACK` | _(auto)_ | Optional CC0 background music filename/path in `assets/music/` (or `"none"` to mute music) |
| `VIDEO_AVATAR_CLIP` | _(unset)_ | Optional local talking-head clip path for circular PiP overlay (see [docs/avatar-lane.md](docs/avatar-lane.md)) |
| `MEDIA_HOST` | `gh-pages` | Set to `gh-pages` to serve cards/carousels/videos from GitHub Pages (`https://<owner>.github.io/<repo>`) |
| `MEDIA_PUBLIC_BASE_URL` | _(auto)_ | Optional public HTTPS base URL override for hosted media |
| `MEDIA_GH_PAGES_BRANCH` | `gh-pages` | Branch receiving hosted binary cards & videos (keeps `main` free of binary bloat) |
| `MEDIA_RETENTION_DAYS` | `30` | Days to keep hosted media for already-announced repos before auto-pruning on `gh-pages` |
| `FORCE_REPO` | _(unset)_ | Optional repo name to force-announce in `prepare` (bypasses eligibility checks; still idempotent per platform) |
| `ENABLE_LINKEDIN` | `false` | Enable LinkedIn publisher module (`true` / `false`) |
| `ENABLE_FACEBOOK` | `false` | Enable Facebook Page publisher module (`true` / `false`) |
| `ENABLE_INSTAGRAM` | `false` | Enable Instagram publisher module (`true` / `false`) |
| `ENABLE_X` | `false` | Enable X publisher module (`true` / `false`) |
| `ENABLE_YOUTUBE` | `false` | Optional YouTube Shorts module (`false` by default — unaudited API projects lock uploads to `private`) |
| `YOUTUBE_CLIENT_ID` | _(unset)_ | Optional Google OAuth Client ID for YouTube Data API v3 (`ENABLE_YOUTUBE=true` only) |
| `YOUTUBE_CLIENT_SECRET` | _(unset)_ | Optional Google OAuth Client Secret for YouTube Data API v3 |
| `YOUTUBE_REFRESH_TOKEN` | _(unset)_ | Optional OAuth refresh token with `youtube.upload` scope |
| `YOUTUBE_API_AUDITED` | `false` | Set `"true"` ONLY after passing a YouTube API Services Compliance Audit (otherwise uploads stay `private`) |
| `YOUTUBE_PRIVACY_STATUS` | `private` | Desired YouTube Short visibility (`private`, `unlisted`, or `public` once audited) |
| `LINKEDIN_CLIENT_ID` | _(unset)_ | LinkedIn app Client ID (local only, used by `npm run auth:linkedin`) |
| `LINKEDIN_CLIENT_SECRET` | _(unset)_ | LinkedIn app Client Secret (local only, used by `npm run auth:linkedin`) |
| `LINKEDIN_REDIRECT_URI` | `http://localhost:3000/callback` | Local OAuth callback URL registered in LinkedIn Developer Portal |
| `LINKEDIN_ACCESS_TOKEN` | _(unset)_ | LinkedIn OAuth 2.0 access token (~60-day lifetime; GitHub secret) |
| `LINKEDIN_PERSON_URN` | _(unset)_ | Personal author URN in `urn:li:person:<id>` format (GitHub secret) |
| `LINKEDIN_TOKEN_EXPIRES` | _(unset)_ | ISO expiry timestamp for the daily token reminder workflow (GitHub secret) |
| `LINKEDIN_API_VERSION` | `202611` | `LinkedIn-Version` REST header (`YYYYMM`) |
| `META_APP_ID` | _(unset)_ | Meta App ID (used by `npm run auth:meta` and the weekly `/debug_token` check) |
| `META_APP_SECRET` | _(unset)_ | Meta App Secret (used by `npm run auth:meta` and the weekly `/debug_token` check) |
| `META_PAGE_ID` | _(unset)_ | Facebook Page ID for `POST /{page-id}/photos` (GitHub secret) |
| `META_PAGE_TOKEN` | _(unset)_ | Long-lived Facebook Page access token used by Facebook and Instagram (GitHub secret) |
| `META_IG_USER_ID` | _(unset)_ | Linked Instagram Business/Creator Account ID (GitHub secret) |
| `META_GRAPH_VERSION` | `v27.0` | Meta Graph API version (overridable via repo variable or env) |
| `TELEGRAM_BOT_TOKEN` | _(unset)_ | Optional Telegram Bot API token for non-blocking draft/publish/failure notifications (GitHub secret) |
| `TELEGRAM_CHAT_ID` | _(unset)_ | Optional Telegram chat ID receiving autopilot notifications (GitHub secret) |

> Never commit `.env` or any secrets to Git.

### 2b. Set Up Gemini Copy Generation

1. Create an API key in [Google AI Studio](https://aistudio.google.com/apikey).
2. For local testing, add `GEMINI_API_KEY=<your-key>` to your local `.env` file (never commit `.env`).
3. For GitHub Actions, add `GEMINI_API_KEY` under **Settings → Secrets and variables → Actions → Repository secrets**.
4. Preview generated copy for any repository without posting anything:
   ```bash
   npm run copy -- <repo-name>
   ```
   (Or `<owner>/<repo-name>` for another account. Generates English + Roman-Urdu variants for Facebook and Instagram, reads [brand/voice.md](brand/voice.md), and falls back automatically if `GEMINI_API_KEY` is omitted or Gemini fails.)

### 2b-ii. Project Briefs & Brand Voice Guide

- **Brand Voice ([brand/voice.md](brand/voice.md)):** Edit this file anytime to adjust tone rules, Roman-Urdu phrasing, and example posts. `src/copy.ts` and `src/brief.ts` read it automatically.
- **Cached Project Briefs (`briefs/<repo>.json`):** `src/brief.ts` aggregates repo metadata, README (up to 8,000 chars), `package.json`/`requirements.txt`/`pyproject.toml`, repo tree summary, languages, recent commit titles, and optional HTTPS live-site `<title>`/`<meta description>`, then generates a Zod-validated brief (`oneLiner`, `problem`, `solution`, 3–5 verified `features`, `techStack`, `targetAudience`, 2–3 sentence `buildStory`, repo-only `keyNumbers`, all 5 `contentAngles`, and a `confidenceNote`).
- Generate or inspect a cached brief locally:
  ```bash
  npm run brief -- <repo-name>
  ```
  (Subsequent runs reuse `briefs/<repo-name>.json` without re-calling Gemini; pass `--refresh-brief` or `--refresh` to regenerate, or `DRY_RUN=true` to preview without writing. Product fields prioritize live homepage metadata/headings, README product sections, and package description, and are validated to exclude repo-internal jargon, dotfiles, file names, commit messages, raw URLs, and trailing ellipses.)

### 2c. Render Branded Social Cards & Contact Sheet (JPEG Only)

Cards are rendered deterministically with `satori` + `@resvg/resvg-js` + `sharp` using the bundled Geist font (`@fontsource/geist`), paired with headless Chromium (`playwright`) for live homepage screenshots — zero paid APIs.

- **Real Visuals (Playwright Chromium):**
  - Captures live homepage screenshots at **desktop `1440×900`** and **mobile `390×844`** with timeouts and graceful fallback if a site fails, times out, or has no live URL.
  - Strictly limited to repositories owned by `GITHUB_USERNAME` (`WebDesigner786`), and checks `robots.txt` before navigating.
  - Screenshots are framed inside clean browser-frame or phone-frame mockups (with stylized fallback UI previews when no screenshot is available).
  - Local setup for Playwright Chromium (run once after `npm install`; `.github/workflows/announce.yml` runs this automatically in CI):
    ```bash
    npx playwright install chromium
    ```
- **4 Distinct Layouts (Deterministic per Repo):**
  - `hero-screenshot`: Large browser-frame showcase + title, tagline, stack pills.
  - `split-text/phone` (`split-text-phone`): Editorial split with highlights and a mobile phone-frame mockup.
  - `stat-grid`: Bento metrics grid built from factual repo/brief numbers, stack, and live preview.
  - `minimal-typography`: Swiss editorial typography poster with architectural accent rail and monogram watermark.
  - Layout is chosen deterministically by hashing the repo name (override anytime with `--layout`).
  - Palettes are derived from the project's logo or live screenshot via `sharp` dominant-color extraction and **WCAG 2.1 contrast-checked** (`>= 4.5:1` AA normal text, `>= 7:1` headings).
  - Every card includes a consistent personal brand strip (`Muhammad Abdullah`, `m-abdullah.me`, and avatar from `BRAND_AVATAR_PATH`, `brand/avatar.*`, GitHub avatar, or `MA` initials fallback).
- **Output Set per Repository (`cards/<repo-name>/`, all JPEG, each strictly `< 1 MB`):**
  - `portrait.jpg` (`1080×1350`, 4:5 Instagram feed)
  - `landscape.jpg` (`1200×630`, LinkedIn / Facebook / X)
  - `story.jpg` (`1080×1920`, 9:16 Instagram Story / Reels cover with safe zones)
  - 5-slide carousel (`1080×1350` each): `carousel-1-problem.jpg`, `carousel-2-solution.jpg`, `carousel-3-features.jpg`, `carousel-4-stack.jpg`, `carousel-5-cta.jpg`
- **Generate cards locally (with optional layout override):**
  ```bash
  npm run card -- <repo-name>
  npm run card -- <repo-name> --layout hero-screenshot
  npm run card -- <repo-name> --layout split-text/phone --no-ai
  ```
  (Pass `DRY_RUN=true` to render in memory without writing files, `--no-ai` to skip Gemini, or `--no-screenshot` to skip Playwright.)
- **Generate a 3-repo × 4-layout comparison contact sheet:**
  ```bash
  npm run contact-sheet
  npm run contact-sheet -- wasooli ab-hogi-parhai signalmend
  npm run contact-sheet -- --demo --variant portrait
  ```
  Outputs a single labeled grid image at `cards/contact-sheet.jpg` highlighting each repo's deterministic default layout and derived palette swatches.

### 2c-ii. Video Narration Script & Voiceover (`src/script.ts` & `src/voice.ts`)

Generates a grounded 30–45 second spoken video narration script + shot list (`[{ text, startHint, screenAction }]`) from a project's cached brief and synthesizes a loudness-normalized (**-16 LUFS** via two-pass `ffmpeg loudnorm`) voiceover to `media/<repo-name>/voice.mp3`, along with word-level caption timings (`media/<repo-name>/voice.json` and `media/<repo-name>/captions.srt`).

- **Script Structure & Guardrails (`src/script.ts`):**
  - Strictly follows 5 beats: opening **hook** (first 3 seconds, 3–12 words), **problem**, **what it does**, **one concrete proof detail** from the brief data, and a **call to action** pointing to `m-abdullah.me`.
  - Validated with **Zod** to block hype buzzwords, raw URLs/markdown, missing `m-abdullah.me` CTA, non-monotonic shot hints, and numeric claims absent from the brief.
  - **English (`VOICE_LANG=en`, default):** Unchanged — single English script drives both TTS and captions.
  - **Urdu Spoken vs. Roman-Urdu Captions (`VOICE_LANG=ur` or `VOICE_LANG=roman-ur`):** Spoken narration (`spokenScript` / `shot.spokenText`) is generated strictly in **Urdu script** (Nastaliq/Arabic script) written in natural Pakistani developer cadence, while on-screen captions (`captionScript` / `shot.text`) stay in **Roman Urdu**. A hard runtime guard (`assertSpokenScriptSupported`) blocks Roman Urdu from ever being passed to any TTS provider unless the provider explicitly sets `supportsRomanUrdu = true`.
- **Pronunciation Dictionary ([brand/pronunciation.json](brand/pronunciation.json)):**
  - Maps English tech terms and project names (`Next.js`, `Supabase`, `TypeScript`, `PostgreSQL`, `Wasooli`, `PKR`, `Raast`, `WhatsApp`, `m-abdullah.me`, `SignalMend`, etc.) to Urdu-script spoken transliterations.
  - Applied **only to spoken TTS text** (never to captions or SRT/ASS overlays). Edit `brand/pronunciation.json` anytime or override via `PRONUNCIATION_PATH`.
- **Voice Tuning & Sentence Pauses (`VOICE_RATE`, `VOICE_PITCH`, `VOICE_NAME`):**
  - Urdu defaults to a slightly slower rate (`VOICE_RATE=-8%`, `VOICE_PITCH=+0Hz`) applied natively via Edge TTS `<prosody rate="..." pitch="...">` (verified on all four `ur-PK`/`ur-IN` neural voices without breaking synthesis), Piper `--length_scale` + `--sentence_silence 0.35`, and Gemini TTS style hints + `<short pause>` tags. English defaults remain `default` / `default`.
  - Urdu sentence boundaries are normalized to `۔` / `؟` with line breaks so TTS pauses naturally between sentences.
- **Per-Language TTS Provider Chains, Strict Cache Validation & Provenance (`src/voice.ts`):**
  - **Per-language selection (`VOICE_PROVIDER_EN`, `VOICE_PROVIDER_UR`, fallback `VOICE_PROVIDER`):** each accepts `auto | gemini-tts | edge-tts | piper`.
    - Default (`auto`): English uses **`edge-tts` (`en-US-AndrewNeural`) → `piper`**; Urdu (`ur`/`roman-ur`) uses **`gemini-tts` (`gemini-3.8-flash-tts`, voice `Charon`) → `edge-tts` (`ur-PK-AsadNeural`) → `piper`**.
    - Selecting `VOICE_PROVIDER_EN=gemini-tts` routes English through **`gemini-tts → edge-tts → piper`** (each explicit mode preserves its fallback chain; raise `MAX_GEMINI_TTS_CALLS_PER_RUN=2` when rendering both uncached languages with Gemini in one run).
  - **Startup Check:** Every `voice`, `video`, and `run:prepare` video render prints effective voice settings (provider modes, fallback chains, voice/model names, prosody, call caps — never secrets) and warns when `GEMINI_API_KEY` or `GEMINI_TTS_MODEL` is missing.
  - **Pinned Approved Scripts (`brand/approved-scripts/<repo>/<lang>.json`):** When a committed approved script exists for a repo + language, `npm run voice`, `npm run video` and `run:prepare` use it instead of calling Gemini, locally and in GitHub Actions (log: `[script:<lang>] using pinned approved script`). The pinned script still goes through Zod validation (a failure stops that variant with a clear error), the pronunciation dictionary and the TTS cache. If its `briefHash` no longer matches the current brief, only a warning is logged. Pass `--regen-script` (or `--regen` for `npm run video`) to ignore it and generate a fresh script. To pin a new approved script, copy the `script` object from the approved `media/<repo>/<lang>/voice.json` into `brand/approved-scripts/<repo>/<lang>.json` as `{ "repo", "language", "approvedAt", "scriptSource", "briefHash", "script": { ... } }` and commit it. `npm run video` also skips reusing a local `voice.json` whose spoken script differs from the pinned one.
  - **Urdu Mixed-Script Guard:** Generated Urdu `spokenScript` / shot `spokenText` is rejected (and retried with explicit feedback) when Latin letters are glued to Urdu letters inside one word (e.g. `کلients`), or when a standalone Latin word is not on the allowed brand/tech list (`m-abdullah.me`, `Next.js`-style framework names, TypeScript, Tailwind, CSS, Supabase, WhatsApp, PKR, … plus the product name).
  - **Deterministic Review Flow (`npm run voice` → `npm run video`) + `--regen`:** Once you generate and approve `media/<repo>/<lang>/voice.json` + audio with `npm run voice`, `npm run video` reuses that exact approved script and audio (logging `reusing approved voiceover`) unless you pass `--regen` (or `--force-voice` / `--refresh-brief`), change the brief, or no `voice.json` exists yet (CI behavior unchanged).
  - **Strict 6-Field Cache Validation + `--force-voice`:** When regenerating TTS, existing cached entries (`voice.json` / `voice-cache.json`) are **never** reused unless all six recorded fields (`provider`, `voice`, `model`, `rate`, `pitch`, and `spokenTextHash`) match the current settings. Changing any of them regenerates automatically; `--force-voice` (or `FORCE_VOICE=true`) ignores all caches.
  - **Automatic Retry, Fallback & End-of-Run Provenance:** Retries transient errors (`429`, `5xx`, timeouts, empty/short audio) with exponential backoff before falling back, records structured secret-free provenance (`provider`, `voice`, `model`, `cacheHit`, `fallbackUsed`, `fallbackReasons` such as `429`, `missing-key`, `model-error`, `call-cap`) in both `voice.json` and `video.json`, and prints a Voice Provenance Summary at the end of every voice and video run.
  - **Provider Licensing & Free-Tier Notes:**
    - `gemini-tts` (`gemini-3.8-flash-tts` via `/v1beta/interactions`): Standard tier is listed as **free of charge** on Google AI Studio Free Tier (data used to improve Google products; strict RPM/RPD caps apply; Urdu is not officially listed in Gemini 3.8 TTS language table; no word timestamps returned).
    - `edge-tts` (`node-edge-tts`, MIT): Free Microsoft Edge neural voices with native `WordBoundary` timestamps. *Risk:* unofficial Edge Read Aloud WebSocket endpoint.
    - `piper` (offline CLI, `OHF-Voice/piper1-gpl` GPLv3 / archived `rhasspy/piper` MIT): Local `.onnx` neural fallback without word timestamps.
- **Caption Sync Anchoring (`src/voice-sync.ts`) & Optional Whisper Alignment:**
  - When a TTS provider returns no word timings (Gemini TTS or Piper), `CAPTION_ALIGN=silencedetect` (default) runs `ffmpeg silencedetect` (`-35 dB`, `0.25s`) on the rendered audio to detect speech segments, automatically retrying with adaptive thresholds (e.g. `d=0.15`, `-30/-40 dB`) if segment count does not match sentence-block count. If still mismatched after retries, it uses the optional Whisper aligner when installed, or keeps the closest silencedetect anchoring with a clear warning.
  - Run `npm run voice:sync-check -- <repo>` to inspect every caption cue against detected speech segments and flag any cue with **> 300 ms** drift.
  - **Optional `CAPTION_ALIGN=whisper` (disabled by default):** Supports CPU-only **MIT-licensed** `faster-whisper` (`small` `int8`, ~150–250 MB pip packages + ~450 MB weights, ~10–25s per 30–45s clip on GitHub Actions 4-vCPU `ubuntu-latest`) or `whisper.cpp` (`ggml-small.bin` ~466 MB / `ggml-base.bin` ~142 MB, ~10–25s CPU inference). Falls back cleanly to `silencedetect` if not installed.
- **Runner Requirements & GitHub Actions Variables:**
  - **`ffmpeg`** with `loudnorm`, `silencedetect`, and `libmp3lame` (pre-installed on `ubuntu-latest`, or install locally via `winget install Gyan.FFmpeg` / `brew install ffmpeg` / `sudo apt-get install -y ffmpeg`). Set `FFMPEG_PATH` if not on `PATH`.
  - `.github/workflows/video.yml` and `.github/workflows/announce.yml` wire `VOICE_LANG`, `VOICE_PROVIDER`, `VOICE_PROVIDER_EN`, `VOICE_PROVIDER_UR`, `FORCE_VOICE`, `VOICE_NAME`, `VOICE_RATE`, `VOICE_PITCH`, `GEMINI_TTS_MODEL`, `GEMINI_TTS_VOICE`, and `CAPTION_ALIGN` from repository variables (with sensible defaults) plus `GEMINI_API_KEY` from repository secrets.
- **Compare Urdu voices, check caption sync & generate voiceover locally:**
  ```bash
  # Render the same Urdu sample across every available voice into media/wasooli/compare/
  npm run voice:compare -- wasooli --no-ai

  # English (default) — prints script + shot list and saves media/wasooli/voice.mp3
  npm run voice -- wasooli

  # Urdu voiceover (Gemini TTS primary -> Edge ur-PK-AsadNeural -> Piper, cached by hash)
  VOICE_LANG=ur npm run voice -- wasooli

  # Re-synthesize audio and re-anchor captions from the approved script in media/wasooli/<lang>/voice.json without calling Gemini for a script
  npm run voice -- wasooli --lang ur --reuse-script

  # Measure caption cue drift against ffmpeg silencedetect speech segments (flags > 300ms); pass --lang en or --lang ur to target a single variant
  DRY_RUN=false npm run voice:sync-check -- wasooli --lang en
  DRY_RUN=false npm run voice:sync-check -- wasooli --lang ur

  # Preflight-check GEMINI_MODEL, GEMINI_FALLBACK_MODEL, and GEMINI_TTS_MODEL via models.get (never logs GEMINI_API_KEY)
  npm run models:check

  # Preview script and estimated shot timings without calling TTS, writing cache, or running ffmpeg
  DRY_RUN=true npm run voice -- wasooli
  ```

### 2c-iii. Automated Short Video Rendering (`src/video.ts` & `.github/workflows/video.yml`)

Renders ready-to-upload H.264/AAC videos (`< 100 MB`) entirely with free tools (**Playwright Chromium** + **Satori/Sharp** + **ffmpeg**) — zero paid video APIs:

- **Outputs (`media/<repo-name>/`):**
  - `vertical.mp4` (`1080×1920`, 30–45s, 9:16 Reels / Shorts / TikTok with safe margins for Reels UI)
  - `landscape.mp4` (`1920×1080`, 30–45s, 16:9 LinkedIn / Facebook)
  - `teaser-15s.mp4` (`1080×1920`, 15s punchy hook + highlight + `m-abdullah.me` outro)
  - `captions-vertical.ass`, `captions-landscape.ass`, and `video.json` manifest
- **Safe Live Capture + Automatic Fallback:**
  - Captures owned deployments only (`GITHUB_USERNAME` + `robots.txt` check) with desktop `1440×837` @ DSF `0.75` → **`1080×628`** (1:1 browser mockup fit) and mobile `390×780` @ DSF `1` → **`390×780`** (equal to CSS viewport so Playwright never pads gray background; ffmpeg applies one constant uniform `lanczos` upscale to `548×1096`), single uninterrupted constant-velocity scroll (4s hero hold → linear scroll → 1.5s bottom hold, per-frame `scrollY` timeline persisted in `video.json`), render-time blank-frame & Playwright-gray content-coverage guards, read-only HTTP blocking (`POST`/`PUT`/`PATCH`/`DELETE` aborted), form-submission locks, cookie-banner dismissal, zero text entry, and hard timeouts.
  - Automatically falls back to **dedicated native-aspect-ratio slides (`1080×1920` vertical and `1920×1080` landscape)** rendered from the same `ProjectBrief` via the card template system (never stretching or cropping 4:5 carousel slides), with Ken Burns zoom capped at **`1.00 → 1.06`**, zero ellipsis truncation, and a measured foreground-pixel check that fails the render if slide text/cards/brand strip intersect the reserved caption zone.
- **Composition & CC0 Music:**
  - Static studio intro (project title + one-liner) and opaque branded outro (`m-abdullah.me` + avatar) with clean fades (no `zoompan` jitter), 1:1 live screen recordings inside rounded browser/phone frames (zero ffmpeg overscan/crop/motion expressions; uniform `lanczos` fit+pad if a fallback clip size differs), large high-contrast word-by-word ASS captions, `-16 LUFS` voiceover, sidechain-ducked **CC0 1.0** background music ([assets/LICENSES.md](assets/LICENSES.md)), and optional avatar PiP hook.
- **Render & Preview locally or via GitHub Actions:**
  ```bash
  # Render all 3 cuts locally (reuses approved media/<repo>/<lang>/voice.json unless --regen or brief changed)
  npm run video -- wasooli --lang all

  # Force regenerating both script and voiceover before rendering
  npm run video -- wasooli --lang all --regen

  # Force dedicated slideshow fallback or preview ffmpeg plan without encoding
  npm run video -- wasooli --no-capture
  DRY_RUN=true npm run video -- wasooli --no-ai

  # Extract frames every 3 seconds from vertical/landscape/teaser cuts into media/<repo>/preview/ contact sheets
  npm run video:preview -- wasooli

  # Diagnose mockup-screen jitter & coverage: frame-timestamp deltas, scrollY timeline stall check (advisory pixel streak), capture filter-graph motion check (expect 0), capture vs mockup size match, and Playwright-gray content-coverage guard
  npm run video:diagnose -- wasooli
  ```
  - **Template-fallback TTS guard & final-retry model switch:** On the final script validation retry, `generateNarrationScript` switches to `GEMINI_FALLBACK_MODEL` (`gemini-3.5-flash` by default). If a language script still falls back to `template` and `FORCE_TEMPLATE_VIDEO` is not `true`, both `npm run voice` and `npm run video` skip TTS synthesis and video rendering for that language rather than spending TTS quota on a skipped video.
  - On GitHub Actions, trigger **Actions → Render Project Video → Run workflow** (`.github/workflows/video.yml`), which optionally preflight-checks Gemini models (`check_models=true` → `npm run models:check`), verifies `ffmpeg` was built with `libass`/`libfribidi`/`libharfbuzz` and that libass selects the bundled caption fonts (`npm run fonts:check -- --probe-ffmpeg`), installs Playwright Chromium, renders all 3 cuts (`timeout-minutes: 30`, default `MAX_GEMINI_TTS_CALLS_PER_RUN=2`), runs `video:diagnose` (summary), `video:preview`, and `DRY_RUN=false voice:sync-check`, appends per-stage elapsed timings (`capture`, `voice`, `compose`, `export`) to the job summary, and uploads videos, captions, and `media/<repo>/preview/*.jpg` + `preview.json` as downloadable workflow artifacts (7-day retention).
- **Honest Limit — Talking-Head AI Avatars:**
  - Free CPU-only GitHub Actions runners cannot generate photorealistic AI talking-head avatars. See [docs/avatar-lane.md](docs/avatar-lane.md) for the full explanation and how to drop a manually-recorded clip (`media/<repo>/avatar.mp4` or `--avatar-clip`) into the built-in PiP hook later.

### 2c-iv. Public Media Hosting (`gh-pages`), Video & Carousel Publishers, and YouTube Shorts

- **Free Media Hosting on `gh-pages` (`src/media-host.ts`):**
  - Rendered JPEG cards, 5-slide carousels, and MP4 videos are published to a dedicated **`gh-pages`** branch via `npm run media:publish -- <repo-name>` (and automatically in `.github/workflows/announce.yml`) so binary assets stay **off `main`**.
  - **GitHub Pages Verified Limits:** **1 GB** published site size (hard limit), **100 MB** max file size (hard limit — enforced pre-push), **100 GB/month** bandwidth (soft limit), **10 builds/hour** (soft limit).
  - **Auto-Prune:** Every publish automatically deletes `cards/<repo>/` and `media/<repo>/` directories on `gh-pages` for repos already recorded in `state/posted.json` older than `MEDIA_RETENTION_DAYS` (default `30` days) with no pending failed platforms.
  - **One-time Manual Setup:** In GitHub **Settings → Pages → Build and deployment**, set **Source** to **Deploy from a branch**, select branch **`gh-pages`** / folder **`/ (root)`**, and click **Save** (after the first `npm run media:publish` creates the branch). Your assets will be publicly reachable for Meta/LinkedIn at `https://webdesigner786.github.io/social-autopilot/cards/<repo>/...` and `.../media/<repo>/...`.
- **Media-URL Readiness Guard (`src/media-ready.ts`):** Before `run:publish` calls an enabled Facebook, Instagram or LinkedIn publisher (not in dry-run), it polls every hosted media URL in the payload (videos, cover, cards, carousel slides) with `HEAD` (falling back to a 1-byte ranged `GET`) until each returns HTTP 200/206 with an `image/*` or `video/*` content type matching its extension. It retries every 15 s for up to `MEDIA_READY_TIMEOUT_SECONDS` (default `300`). If the media never becomes reachable, the platform API is **not called** and the platform is recorded as a retryable failure with the list of unreachable URLs. Wave-2 queue items keep their existing one-shot reachability check. Optional repo variable: `gh variable set MEDIA_READY_TIMEOUT_SECONDS -R WebDesigner786/social-autopilot --body 300`.
- **Content-Addressed Media URLs (`src/media-version.ts`):** Every hosted video and image is published as `<name>.<sha256[0:12]><ext>` (e.g. `media/<repo>/ur/vertical.3f9a0c1d2e4b.mp4`). Prepare computes the same name from the same rendered bytes, so a draft link can only ever resolve to the file rendered in that run: it is a 404 until published, never an older file at a reused path, and the GitHub Pages CDN cache (max-age 600) cannot serve a stale copy. After pushing to gh-pages, `media:publish` waits until Pages serves every new file with a matching sha256 (fails the prepare job otherwise). The pre-publish guard and the Wave-2 queue check download content-addressed files and require sha256 and Content-Length to match. Dry-run Telegram/approval pages label all media links as *placeholders, not published*.
- **Permanent Skip List (`brand/skip-repos.json`, `src/skip-repos.ts`):** Repos listed there (currently `wasooli`) are never planned or announced again, in any language, by any path: `detect`, scheduled/manual announce (including `repo=` forced runs), retries, second waves, `runPublish` of an existing drafts artifact, and the Wave-2 queue (items are reported as `skipped`, never pre-alerted or posted). Each skip logs a `[skip-repos] ...` line. The optional repo variable `SKIP_REPOS` (comma-separated) adds names but cannot remove committed ones. A malformed file fails the run instead of silently allowing a skipped repo.
- **Approval Previews Show Final Captions + Video Links (`src/final-caption.ts`):** The prepare job's run summary (the page where you approve the `production` deployment) and the Telegram "Drafts ready" message both list, for every Wave-1 platform/language, the primary format, a link to the hosted video (or card), and the exact caption text the publisher will send (link enforcement and AI-voiceover line included). Disabled platforms are marked `platform disabled`.
- **AI Voiceover Disclosure (`src/disclosure.ts`):** Video posts (Facebook video, Instagram Reel, LinkedIn native video) get a final caption line `Voiceover: AI-generated (text-to-speech).` by default, because the narration is synthesized with Gemini TTS. Image/carousel fallbacks keep the plain caption. Set the repo variable `AI_VOICEOVER_DISCLOSURE` to `false` to turn it off, or to custom text to replace the line: `gh variable set AI_VOICEOVER_DISCLOSURE -R WebDesigner786/social-autopilot --body "AI voiceover"`.
- **Multi-Format Publishing & Per-Platform Fallbacks (with Telegram Alerts + Per-Format State):**
  - **Instagram (`src/platforms/instagram.ts`):** Prefers **Reels** (`media_type=REELS`, `video_url`, polled until `FINISHED`, validated against **3–90s** Reels-tab duration and **<= 300 MB** size) → falls back to **Carousel** (`is_carousel_item=true` child containers → `media_type=CAROUSEL` parent → publish, 2–10 JPEGs) → falls back to single **Portrait JPEG**.
  - **Facebook Page (`src/platforms/facebook.ts`):** Prefers **Video Post** (`POST https://graph-video.facebook.com/{version}/{page-id}/videos` with `file_url`) → falls back to **Landscape Photo Post** (`/{page-id}/photos`).
  - **LinkedIn (`src/platforms/linkedin.ts`):** Prefers **Native Video** (`/rest/videos?action=initializeUpload` → chunked `PUT` capturing `ETag` per part → `finalizeUpload` → poll until `AVAILABLE` → `/rest/posts`) → falls back to **Multi-Image** (`content.multiImage.images`, 2–20 slides) → falls back to single **Landscape JPEG**.
  - Whenever any platform falls back from video to carousel/card, `src/run.ts` sends a non-blocking **Telegram fallback notice** and records both per-platform (`platforms.<p> = "ok"`) and per-format (`formats.<p>.video = "failed: ..."`, `formats.<p>.carousel = "ok"`) statuses in `state/posted.json` so repos are never double-posted.
- **Optional YouTube Shorts (`src/platforms/youtube.ts`, `ENABLE_YOUTUBE=false` by default):**
  - **Important Google API Rule:** Under YouTube Data API v3, all videos uploaded via `videos.insert` from **unaudited / unverified** Google Cloud projects (created after July 28, 2020) are **automatically locked to `private` viewing mode** even if `"public"` is requested. Lifting this lock requires passing Google's **YouTube API Services Compliance Audit** (verified domain, privacy policy, OAuth consent branding, and app demo video).
  - Left **disabled by default** (`ENABLE_YOUTUBE=false`) and guarded to default to `privacyStatus="private"` unless `YOUTUBE_API_AUDITED=true` is explicitly set after audit approval.

### 2c-v. Multi-Language Variants (`en` & `ur`), Staggered Wave-2 Queue, and RTL Urdu Captions

The pipeline renders and tracks independent **English (`en`)** and **Urdu (`ur`)** variants under `media/<repo>/en/` and `media/<repo>/ur/`:

- **Self-Contained Variant Folders:** Each variant folder contains its own voiceover (`voice.mp3`, `voice.json`, hash cache `voice-cache.json`), subtitles (`captions.srt`, `captions-vertical.ass`, `captions-landscape.ass`), rendered cuts (`vertical.mp4`, `landscape.mp4`, `teaser-15s.mp4`, `video.json`), and platform caption texts (`caption.txt`, `caption.json`).
  - **English (`en`):** `edge-tts` (`en-US-AndrewNeural`) → `piper`.
  - **Urdu (`ur`):** `gemini-tts` (`gemini-3.8-flash-tts`, `Charon`) → `edge-tts` (`ur-PK-AsadNeural`) → `piper`.
  - Cached briefs (`briefs/<repo>.json`) and cached audio (`voice-cache.json` / existing `voice.mp3`) are always reused across runs so unchanged text never re-spends TTS quota.
- **Language Plan & Staggered Wave-2 Queue (`src/lang-plan.ts`):**
  - Configure repository variable `LANG_PLAN` (JSON), e.g. `{"linkedin":["en"],"facebook":["ur"],"instagram":["ur"]}` (or give a platform two languages like `{"facebook":["ur","en"]}`), plus optional `SECOND_WAVE_PLATFORMS` (e.g. `facebook,instagram`) and `SECOND_WAVE_DELAY_HOURS` (default `24`).
  - **Safety Invariant:** Two language variants are **never** posted to the same platform in the same run. Wave 1 posts on approval; Wave 2 is written to `state/posted.json` under `queue` with `notBefore = publishedAt + SECOND_WAVE_DELAY_HOURS` and picked up automatically by a future scheduled run of `announce.yml`.
- **Per-Platform AND Per-Language State (`src/state.ts`):**
  - Records language-scoped keys under `formats[platform]` (e.g. `formats.instagram["video:ur"] = "ok"`, `formats.linkedin["video:en"] = "ok"`), so an English post never blocks an Urdu post and retries never duplicate either.
  - **Backwards Compatibility:** Existing legacy entries in `state/posted.json` (which only record `platforms[p] = "ok"` or unscoped `formats[p].video = "ok"`) count as the original `'en'` variant — preventing duplicate English posts while still allowing new `'ur'` posts.
- **RTL Urdu Burned-In Captions & Bundled OFL Font:**
  - Bundles **Noto Nastaliq Urdu Bold** (`assets/fonts/NotoNastaliqUrdu-Bold.ttf`) for Urdu and **Inter Bold** (`assets/fonts/Inter-Bold.ttf`) for English and Latin words inside Urdu lines (both SIL Open Font License 1.1; see [assets/LICENSES.md](assets/LICENSES.md); fonts and sizes per language in `src/fonts.ts`) and passes `fontsdir=assets/fonts`, `Encoding=-1`, Unicode `RLM`+`RLI`…`PDI` isolation, and color-only highlight tags to `ffmpeg` `libass` (`FriBidi` + `HarfBuzz`).
  - Before rendering Urdu captions, `checkUrduAssSupport` verifies the bundled font and `ffmpeg` `libass`/`libfribidi`/`libharfbuzz` support; if unavailable (or if `URDU_CAPTION_SCRIPT=roman`), it automatically falls back to **Roman Urdu** burned-in captions and logs the reason in `video.json`, `$GITHUB_STEP_SUMMARY`, and Telegram.
- **Cost/Time Guards & Variant Fallbacks:**
  - Variants render **strictly sequentially** (sharing a single Playwright live capture when both `en` and `ur` are rendered), stay under the existing `timeout-minutes: 20` job cap (with an internal 12-minute render time guard), and enforce `MAX_TTS_CALLS_PER_RUN` (default `4`) and `MAX_GEMINI_TTS_CALLS_PER_RUN` (default `1`).
  - If one language variant fails to render, the pipeline falls back to the **other language's rendered video** (keeping the target platform's localized post text) or to the **carousel/branded cards** if no video is available, sending a Telegram fallback alert.
- **Single-Approval Preview:** Both `$GITHUB_STEP_SUMMARY` and the Telegram "Drafts ready" message list every variant, its caption mode, its target platforms for this approval (`NOW`), and any queued Wave-2 platforms with exact UTC `notBefore` times.
- **Manual Setup Steps (GitHub Actions Variables):**
  1. Under **Settings → Secrets and variables → Actions → Variables**, optionally set:
     - `LANG_PLAN` — e.g. `{"linkedin":["en"],"facebook":["ur"],"instagram":["ur"]}`
     - `SECOND_WAVE_PLATFORMS` — e.g. `facebook,instagram` (leave empty to post only 1 wave per platform)
     - `SECOND_WAVE_DELAY_HOURS` — e.g. `24`
     - `MAX_TTS_CALLS_PER_RUN` — default `4`, `MAX_GEMINI_TTS_CALLS_PER_RUN` — default `1`
     - `URDU_CAPTION_SCRIPT` — `auto` (default), `urdu`, or `roman`
     - `RENDER_VIDEOS` — `true` (default in `announce.yml`)
  2. Render both variants locally in one command:
     ```bash
     npm run video -- wasooli --lang all --no-capture
     ```

### 2c-vi. Plan B Scheduled Queue (`state/queue.json`, `.github/workflows/queue.yml`, `cancel_queue_item`)

Plan B schedules the complementary second-language wave automatically under **one** approval of `announce.yml`:

- **Git-Backed Queue (`state/queue.json`):** Stores `{ id, repo, repoId, platform, language, format, dueAt, status, attempts, createdAt, ... }`. Committed by `announce.yml`, `queue.yml`, and `cancel-queue-item.yml` with `[skip ci]`.
- **Plan B Defaults (Repository Variables):**
  - `LANG_PLAN='{"linkedin":["en"],"facebook":["ur"],"instagram":["ur"]}'` (Wave 1)
  - `SECOND_WAVE_PLATFORMS="linkedin,facebook,instagram"` (queues the other language on each platform: `linkedin:ur`, `facebook:en`, `instagram:en`)
  - `SECOND_WAVE_DELAY_HOURS=60`
  - `POSTING_WINDOW_LOCAL="19:00-21:30"` in `POSTING_TIMEZONE="Asia/Karachi"` (UTC+5, DST-free; lands inside the next window with random 0–15 min jitter)
  - `MAX_POSTS_PER_PLATFORM_PER_DAY=1` across **all** repos (items beyond the daily cap slide to the next day, oldest first)
- **Single Approval, Pre-Post Alert & Cancellation:**
  - Approving `announce.yml` once publishes Wave 1 and writes Wave-2 items to `state/queue.json`, sending an approval-time Telegram summary listing exact Wave-1 results and every scheduled Wave-2 item (UTC + `Asia/Karachi`).
  - `.github/workflows/queue.yml` runs every 2 hours (`0 */2 * * *`) + `workflow_dispatch` (with `AUTOPILOT_ENABLED` kill switch, concurrency group `social-autopilot-queue`, `timeout-minutes: 20`).
  - Sends a one-time Telegram pre-post alert (~1 hour before `dueAt`) with item `id`, times, and cancel instructions.
  - Cancel any pending item anytime via **Actions → `cancel_queue_item` → Run workflow** (inputs: `id` or `repo`) or locally via `npm run queue:cancel -- --id <id>`.
- **Automatic Skip, Anti-Duplicate Guard & Pre-Publish Checks:**
  - Automatically skips a queued item if Wave 1 failed or was deleted, or if `AUTOPILOT_ENABLED` is off.
  - Every Wave-2 item gets its own hook, distinct caption, and distinct cover/thumbnail (`cover_url` on Instagram Reels where supported). `enforceCaptionSimilarityGuard` checks overlap against Wave 1, regenerates once if overlap >= `0.65`, and blocks + alerts on Telegram if still too similar.
  - Retries transient failures up to **3 attempts** with backoff (`30m`, `120m`) and never double-posts (idempotent against `state/posted.json`).
  - Hosted media on `gh-pages` is never pruned while a repo has pending queue items or before `dueAt + QUEUE_RETENTION_SAFETY_DAYS` (default `7` days). Just before publishing, `queue.ts` re-verifies token validity and hosted media URLs (falling back via the existing video → carousel → card chain and alerting Telegram if anything is missing).
- **Local Queue Commands:**
  ```bash
  # Inspect upcoming queued items in UTC and Asia/Karachi
  npm run queue:status

  # Simulate queue processing without posting or modifying state
  DRY_RUN=true npm run queue:process

  # Cancel a pending item by ID or repo name
  npm run queue:cancel -- --id <item-id>
  npm run queue:cancel -- --repo wasooli
  ```

### 2d. LinkedIn Developer Portal & OAuth Setup (Personal Profile)

LinkedIn publishing uses the official versioned **Images API** (`/rest/images?action=initializeUpload`) and **Posts API** (`/rest/posts`) with `LinkedIn-Version: 202611` and `X-Restli-Protocol-Version: 2.0.0`, posting to your personal profile (`urn:li:person:<id>`).

1. **Create a LinkedIn Developer App:**
   - Open [LinkedIn Developers](https://www.linkedin.com/developers/apps) and click **Create app**.
   - Enter an app name (e.g. `social-autopilot`), associate a LinkedIn Page (LinkedIn requires this even when posting to a personal profile), upload any square logo, accept the terms, and create the app.
2. **Enable Required Products:**
   - Open the **Products** tab in your app and request access to both:
     - **Share on LinkedIn** (grants the `w_member_social` scope).
     - **Sign In with LinkedIn using OpenID Connect** (grants `openid` and `profile` scopes to fetch your member `sub` ID from `/v2/userinfo`).
   - Confirm both show under **Added products** (both are instant-approved).
3. **Configure the Redirect URL:**
   - Open the **Auth** tab → **OAuth 2.0 settings** → **Authorized redirect URLs for your app**.
   - Add the exact URL:
     ```text
     http://localhost:3000/callback
     ```
   - Click **Update**.
4. **Add Local App Credentials to `.env`:**
   - Copy **Client ID** and **Primary Client Secret** from the **Auth** tab into your local `.env` (never commit `.env`):
     ```env
     LINKEDIN_CLIENT_ID=your_client_id
     LINKEDIN_CLIENT_SECRET=your_client_secret
     ```
5. **Run the Local OAuth Helper:**
   ```bash
   npm run auth:linkedin
   ```
   - Your browser will open LinkedIn's consent screen for `openid profile w_member_social`.
   - Approve access; the local server on `http://localhost:3000/callback` exchanges the code, queries `/v2/userinfo`, and prints your token, expiry date, and `urn:li:person:<id>`.
6. **Set GitHub Actions Secrets & Variable:**
   - In **Settings → Secrets and variables → Actions → Secrets**, add:
     - `LINKEDIN_ACCESS_TOKEN`
     - `LINKEDIN_PERSON_URN`
     - `LINKEDIN_TOKEN_EXPIRES` (ISO date printed by the helper)
   - In **Settings → Secrets and variables → Actions → Variables**, set `ENABLE_LINKEDIN` to `true` when you are ready to publish live.
7. **Token Expiry Alerts (~60 Days):**
   - `.github/workflows/linkedin-token-check.yml` runs daily at 08:00 UTC (`0 8 * * *`) and opens a GitHub Issue (which emails you via GitHub notifications) 7 days before `LINKEDIN_TOKEN_EXPIRES`. Duplicate open issues are skipped automatically.
   - If a token expires mid-run (HTTP `401`), publishing fails cleanly with `token expired, re-run npm run auth:linkedin` without blocking other platforms or losing state.

### 2e. Meta (Facebook Page & Instagram Business) Setup

Facebook Page (`POST /{page-id}/photos` with the `1200x630` landscape JPEG) and Instagram Content Publishing (`POST /{ig-user-id}/media` with the `1080x1350` portrait JPEG → poll container until `FINISHED` → `POST /{ig-user-id}/media_publish`) both use **Meta Graph API `v27.0`** (overridable via `META_GRAPH_VERSION`).

1. **Prerequisites:**
   - Ensure your Instagram account is switched to a **Professional (Business or Creator)** account and linked to your **Facebook Page** (**Page Settings → Linked Accounts → Instagram**).
2. **Create a Meta App:**
   - Open [Meta for Developers](https://developers.facebook.com/apps) and create a **Business** app.
   - Add the **Facebook Login for Business** / **Instagram** products so Graph API Explorer can request Page + Instagram publishing permissions.
   - Copy **App ID** and **App Secret** from **App Settings → Basic** into your local `.env` (never commit `.env`):
     ```env
     META_APP_ID=your_app_id
     META_APP_SECRET=your_app_secret
     ```
3. **Run the Interactive Meta Token Helper:**
   ```bash
   npm run auth:meta
   ```
   - The helper walks you through opening [Graph API Explorer](https://developers.facebook.com/tools/explorer/), selecting your app, generating a short-lived User Token with `pages_show_list`, `pages_manage_posts`, `pages_read_engagement`, `instagram_basic`, and `instagram_content_publish`, and pasting it in.
   - It exchanges the short-lived token for a long-lived User Token, fetches your long-lived **Page Access Token**, **Page ID**, and linked **Instagram Business Account ID**.
   - Tokens are **masked in the terminal** (first/last 4 chars only) and written in full to a gitignored `.secrets.local` file with `0600` permissions.
4. **Set GitHub Actions Secrets & Variables:**
   - Under **Settings → Secrets and variables → Actions → Secrets**, add from `.secrets.local`:
     - `META_PAGE_ID`
     - `META_PAGE_TOKEN`
     - `META_IG_USER_ID`
     - `META_APP_ID` & `META_APP_SECRET` (required for the weekly `/debug_token` health check)
   - Under **Variables**, set `ENABLE_FACEBOOK=true` and/or `ENABLE_INSTAGRAM=true` when ready (optional: `META_GRAPH_VERSION`, defaults to `v27.0`).
   - Delete `.secrets.local` once copied if you no longer need it locally.
5. **Weekly Token Health Check:**
   - `.github/workflows/meta-token-check.yml` runs every Monday at 09:00 UTC (`0 9 * * 1`) + `workflow_dispatch`.
   - Calls `GET /{version}/debug_token` and opens a GitHub Issue if the token is invalid or expires (token or data access) within **14 days**, skipping duplicates if an alert issue is already open.

### 2f. Telegram Notifications Setup (Optional, Non-Blocking)

`src/notify.ts` sends Telegram Bot API messages via `fetch` for **drafts ready** (repo, preview, card links, run link), **published** (per-platform status + post links), and **failed** (redacted error + run link). Failures to reach Telegram are logged as redacted warnings and never block or fail the pipeline.

1. Message `@BotFather` on Telegram, run `/newbot`, and copy the bot token.
2. Start a chat with your new bot and send any message, then fetch your chat ID by visiting `https://api.telegram.org/bot<YOUR_TOKEN>/getUpdates` (read `result[0].message.chat.id`).
3. Add `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` under **Settings → Secrets and variables → Actions → Secrets**.

### 2g. Safety Guardrails & Monthly Keep-Alive

- **Global Kill Switch (`AUTOPILOT_ENABLED`):** Every workflow checks repository variable `AUTOPILOT_ENABLED`. Unless it is set to `"true"`, the workflow exits cleanly (exit 0, no failure alert) and logs why in both job logs and `$GITHUB_STEP_SUMMARY`.
- **Concurrency & Timeouts:** Every workflow has a dedicated `concurrency` group (`cancel-in-progress: false`) so runs never overlap, and every operational job has a `timeout-minutes: 20` cap.
- **Single Failure Issue:** On any workflow failure, `npm run report:failure` opens (or updates in place) **one** GitHub Issue titled `"Autopilot failed"` containing the run link and a rolling history of recent failed runs (all secrets/tokens redacted).
- **Monthly Keep-Alive (`.github/workflows/keepalive.yml`):** GitHub automatically disables `on: schedule` workflows on public repositories after 60 days without repository commits (and this repository must remain public so Instagram can fetch `raw.githubusercontent.com/.../portrait.jpg`). On the 1st of every month, `keepalive.yml` checks `git log -1 --format=%ct`: if any real commit occurred within the last 45 days, it does nothing; only if `>= 45` days have elapsed with zero commits does it push a single empty commit `chore: keepalive [skip ci]` (no files touched, no CI re-triggered).

### 3. First-Run Baseline (Required Before Normal Runs)

`npm run detect` intentionally refuses to run until `state/posted.json` exists so old repositories are never announced by mistake.

1. Preview what will be recorded without writing anything:
   ```bash
   DRY_RUN=true npm run baseline
   ```
   (PowerShell: `$env:DRY_RUN='true'; npm run baseline; Remove-Item Env:DRY_RUN`)
2. Record all currently existing repositories into `state/posted.json`:
   ```bash
   npm run baseline
   ```
3. Commit and push the baseline state file to GitHub:
   ```bash
   git add state/posted.json
   git commit -m "chore: update state [skip ci]"
   git push
   ```

### 4. Run Candidate Detection Locally

Once `state/posted.json` exists, run detection in dry-run mode to print eligible new candidates as JSON:

```bash
DRY_RUN=true npm run detect
```

### 5. GitHub Actions Workflows

#### A. Full Two-Job Announcement Pipeline (`.github/workflows/announce.yml`)

Runs every 6 hours (`0 */6 * * *`) and supports manual runs via **Actions → Announce New Repos → Run workflow** (`workflow_dispatch`) with two inputs:
- `repo` _(optional string)_: force-announce a specific repository (e.g., `ab-hogi-parhai`).
- `dry_run` _(boolean, default `true`)_: preview everything without posting or mutating `state/posted.json`.

**Exact Manual Setup Steps for Approval Gate & Platform Flags:**
1. Create the `production` GitHub Environment so Job 2 (`publish`) requires your manual approval before posting:
   - Go to **Settings → Environments → New environment**.
   - Name it exactly `production`.
   - Enable **Required reviewers**, add your GitHub user (`WebDesigner786`), and click **Save protection rules**.
2. Add your Gemini API key under **Settings → Secrets and variables → Actions → Repository secrets**:
   - `GEMINI_API_KEY`
3. Configure platform enable flags under **Settings → Secrets and variables → Actions → Variables** (defaults to `false`):
   - `ENABLE_LINKEDIN`, `ENABLE_FACEBOOK`, `ENABLE_INSTAGRAM`, `ENABLE_X` (set each to `true` when ready).
   - Optional: `GEMINI_MODEL` (defaults to `gemini-3.5-flash-lite`).
4. Ensure `state/posted.json` has been baselined and committed (Step 3).

**How the Two Jobs Work:**
- **Job 1 (`prepare`):** Detects at most **1** candidate per run (either `repo` input, a repo with previously failed platforms to retry, or the newest unseen eligible repo), generates copy, renders `1080x1350` & `1200x630` JPEG cards, commits `cards/<repo>/` (when not in dry-run), writes a complete preview of all 4 drafts and card links to `$GITHUB_STEP_SUMMARY`, and uploads `drafts.json` as an artifact. If 0 candidates are found, Job 2 is skipped.
- **Job 2 (`publish`):** Waits for manual approval in the `production` environment, downloads `drafts.json`, checks `state/posted.json` per-platform for idempotency (skipping any platform already marked `"ok"`), runs each enabled platform module in isolation, and records per-platform results (`{ linkedin: "ok", facebook: "failed: <reason>" }`) into `state/posted.json` committed with `chore: update state [skip ci]`.

#### B. Dry-Run Detection Workflow (`.github/workflows/detect.yml`)

Lightweight dry-run detection workflow running every 6 hours (`0 */6 * * *`) + `workflow_dispatch` with `DRY_RUN=true`.

## Scripts

| Command | Description |
| --- | --- |
| `npm run typecheck` | Run TypeScript strict type checking (`tsc --noEmit`) |
| `npm test` | Run unit tests with Vitest |
| `npm run baseline` | Record all existing repos into `state/posted.json` (respects `DRY_RUN=true`) |
| `npm run detect` | Detect new eligible candidates and print them as JSON |
| `npm run brief -- <repo-name>` | Generate or load cached structured project brief under `briefs/<repo-name>.json` |
| `npm run copy -- <repo-name>` | Generate and print structured social copy JSON (incl. Roman-Urdu variants) for a repository |
| `npm run card -- <repo-name> [--layout <name>]` | Render full JPEG card set (`portrait`, `landscape`, `story`, 5-slide carousel) under `cards/<repo-name>/` |
| `npm run contact-sheet` | Render all 4 layouts across 3 repos into a single comparison image (`cards/contact-sheet.jpg`) |
| `npm run voice -- <repo-name>` | Generate 30–45s video script, shot list, captions, and `-16 LUFS` voiceover at `media/<repo-name>/voice.mp3` |
| `npm run voice:compare -- <repo-name>` | Render the same Urdu sample across all available voices/providers into `media/<repo-name>/compare/` with objective metrics |
| `npm run voice:sync-check -- <repo-name>` | Compare caption cues against `ffmpeg silencedetect` speech segments and flag drift > 300 ms |
| `npm run video -- <repo-name>` | Capture live site (or Ken Burns fallback) and render `vertical.mp4`, `landscape.mp4`, and `teaser-15s.mp4` under `media/<repo-name>/` |
| `npm run video:preview -- <repo-name>` | Extract frames every 3s from rendered cuts into `media/<repo-name>/preview/` contact sheets |
| `npm run video:diagnose -- <repo-name>` | Report frame-timestamp deltas, consecutive duplicate frames in the mockup region, and fractional/non-integer ffmpeg filter expressions |
| `npm run media:publish -- <repo-name>` | Publish rendered cards/carousels/videos to `gh-pages` and auto-prune media older than `MEDIA_RETENTION_DAYS` |
| `npm run run:prepare` | Run Job 1 (`prepare`) locally and write `drafts.json` (supports `--repo`, `--drafts`, `DRY_RUN=true`) |
| `npm run run:publish` | Run Job 2 (`publish`) locally from `drafts.json` and enqueue Wave 2 into `state/queue.json` (supports `--drafts`, `DRY_RUN=true`) |
| `npm run queue:status` | Print upcoming scheduled items from `state/queue.json` with UTC and `Asia/Karachi` times (`--all`, `--json`) |
| `npm run queue:process` | Process due items and pre-alerts from `state/queue.json` (respects `DRY_RUN=true`) |
| `npm run queue:cancel -- --id <id> \| --repo <name>` | Mark matching pending items in `state/queue.json` as `cancelled` |
| `npm run auth:linkedin` | Interactive local OAuth 2.0 helper to obtain LinkedIn access token, expiry, and `urn:li:person:<id>` |
| `npm run check:linkedin-token` | Check `LINKEDIN_TOKEN_EXPIRES` and open a GitHub Issue if <= 7 days remain |
| `npm run auth:meta` | Interactive Meta token exchange helper (writes masked output + `0600` `.secrets.local`) |
| `npm run check:meta-token` | Call Meta `/debug_token` and open a GitHub Issue if invalid or expiring within 14 days |
| `npm run report:failure` | Open or update the single `"Autopilot failed"` GitHub Issue and send a redacted Telegram alert |

## Operations Runbook

### 1. Pause or Resume Autopilot
- **Pause immediately:** Go to **Settings → Secrets and variables → Actions → Variables** and set `AUTOPILOT_ENABLED` to `false` (or delete it). Every scheduled and manual workflow will exit cleanly on its kill-switch step and explain why.
- **Resume:** Set `AUTOPILOT_ENABLED` back to `true`.

### 2. Re-Run One Platform (Without Duplicating Others)
`state/posted.json` stores per-platform outcomes (`{ "linkedin": "ok", "facebook": "failed: ..." }`).
- **If a platform failed:** Fix the credential/issue, then either wait for the next 6-hour run (auto-detects repos with failed enabled platforms) or trigger **Actions → Announce New Repos → Run workflow** with `repo: <repo-name>` and `dry_run: false`. Platforms already marked `"ok"` are skipped automatically for idempotency.
- **To force re-post a single platform that already succeeded:** Remove ONLY that platform's key from that repo's `platforms` object in `state/posted.json`, commit with `chore: update state [skip ci]`, and run **Announce New Repos** with `repo: <repo-name>` and `dry_run: false`.

### 3. Rotate Each Token / Credential
- **LinkedIn (`LINKEDIN_ACCESS_TOKEN`, `LINKEDIN_PERSON_URN`, `LINKEDIN_TOKEN_EXPIRES`):**
  1. Ensure `LINKEDIN_CLIENT_ID` and `LINKEDIN_CLIENT_SECRET` are in your local `.env`.
  2. Run `npm run auth:linkedin` and approve in the browser.
  3. Update `LINKEDIN_ACCESS_TOKEN`, `LINKEDIN_PERSON_URN`, and `LINKEDIN_TOKEN_EXPIRES` in **Repository secrets**, then close any open expiry reminder issue.
- **Meta (`META_PAGE_TOKEN`, `META_PAGE_ID`, `META_IG_USER_ID`):**
  1. Ensure `META_APP_ID` and `META_APP_SECRET` are in your local `.env`.
  2. Run `npm run auth:meta`, paste a fresh short-lived User Token from Graph API Explorer, and copy the new values from gitignored `.secrets.local` into **Repository secrets**.
  3. Delete `.secrets.local` if no longer needed locally and close any open Meta token alert issue.
- **Gemini (`GEMINI_API_KEY`):**
  1. Create a new key in [Google AI Studio](https://aistudio.google.com/apikey) and revoke the old one.
  2. Update `GEMINI_API_KEY` in **Repository secrets**.
- **Telegram (`TELEGRAM_BOT_TOKEN`):**
  1. Message `@BotFather` → `/revoke` → select your bot to issue a new token.
  2. Update `TELEGRAM_BOT_TOKEN` in **Repository secrets**.
- **GitHub (`GITHUB_TOKEN`):** Built-in per-run Actions token rotates automatically (no manual rotation needed unless you added a custom PAT locally in `.env`).

### 4. Add a New Platform
1. Add the platform identifier to `PLATFORM_NAMES` in `src/platforms/types.ts`.
2. Create an isolated module `src/platforms/<platform>.ts` implementing `PlatformPublisher` (`ENABLE_<PLATFORM>` env flag, `dryRun` mode, clear actionable errors, and `redactText` / `redactErrorMessage` on all error paths).
3. Export and register the module in `src/platforms/index.ts` (`ALL_PLATFORMS` and `PLATFORM_MAP`).
4. If the platform needs dedicated copy formatting, add the field and Zod rules in `src/copy.ts` and map its payload text in `src/run.ts` (`buildPayloadForPlatform`).
5. Wire `ENABLE_<PLATFORM>` (repo variable) and any new credential secrets into `.github/workflows/announce.yml` (never log them!).
6. Document every new env var in `.env.example` and manual setup steps in `README.md`.
7. Add mocked-`fetch` unit tests in `tests/<platform>.test.ts` and verify `npm run typecheck && npm test`.
