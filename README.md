# social-autopilot

GitHub Actions-only automation (Node.js 20 + TypeScript ESM, `strict` mode) that detects new public GitHub repositories from `WebDesigner786` (listed on [m-abdullah.me](https://m-abdullah.me)) and prepares announcements for LinkedIn, Facebook Page, Instagram, and X.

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

Requires **Node.js 20+**.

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
| `STATE_FILE` | `state/posted.json` | Path to the Git-backed state file |
| `GEMINI_API_KEY` | _(unset)_ | Gemini API key from Google AI Studio for generating social copy (falls back to a deterministic template if unset or unavailable) |
| `GEMINI_MODEL` | `gemini-3.5-flash-lite` | Gemini model ID called via `v1beta generateContent` |
| `CARDS_REPO` | `WebDesigner786/social-autopilot` | GitHub `owner/repo` slug used to construct public `raw.githubusercontent.com` URLs for Instagram/social cards |
| `CARDS_BRANCH` | `main` | Branch name used in public card URLs |
| `CARDS_DIR` | `cards` | Directory where rendered JPEG cards are saved (`cards/<repo-name>/`) |
| `FORCE_REPO` | _(unset)_ | Optional repo name to force-announce in `prepare` (bypasses eligibility checks; still idempotent per platform) |
| `ENABLE_LINKEDIN` | `false` | Enable LinkedIn publisher module (`true` / `false`) |
| `ENABLE_FACEBOOK` | `false` | Enable Facebook Page publisher module (`true` / `false`) |
| `ENABLE_INSTAGRAM` | `false` | Enable Instagram publisher module (`true` / `false`) |
| `ENABLE_X` | `false` | Enable X publisher module (`true` / `false`) |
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

> Never commit `.env` or any secrets to Git.

### 2b. Set Up Gemini Copy Generation

1. Create an API key in [Google AI Studio](https://aistudio.google.com/apikey).
2. For local testing, add `GEMINI_API_KEY=<your-key>` to your local `.env` file (never commit `.env`).
3. For GitHub Actions, add `GEMINI_API_KEY` under **Settings → Secrets and variables → Actions → Repository secrets**.
4. Preview generated copy for any repository without posting anything:
   ```bash
   npm run copy -- <repo-name>
   ```
   (Or `<owner>/<repo-name>` for another account. If `GEMINI_API_KEY` is omitted or Gemini fails, the fallback template runs automatically.)

### 2c. Render Branded Social Cards (JPEG Only)

Cards are rendered deterministically with `satori` + `@resvg/resvg-js` + `sharp` using the bundled Geist font (`@fontsource/geist`) — no AI image APIs or paid services.

- Outputs two JPEGs per repository under `cards/<repo-name>/` (each guaranteed `< 1 MB`, never PNG, because Instagram requires JPEG):
  - `portrait.jpg` (`1080x1350`, 4:5 for Instagram)
  - `landscape.jpg` (`1200x630`, for LinkedIn / Facebook / X)
- Automatically checks the repo for a project logo (`logo.svg`/`logo.png`, `icon.*`, `favicon.*`) and falls back to a generated 2-letter monogram.
- Public URLs (once committed to `main`):
  - `https://raw.githubusercontent.com/WebDesigner786/social-autopilot/main/cards/<repo-name>/portrait.jpg`
  - `https://raw.githubusercontent.com/WebDesigner786/social-autopilot/main/cards/<repo-name>/landscape.jpg`
- Generate cards locally for any repository:
  ```bash
  npm run card -- <repo-name>
  ```
  (Pass `DRY_RUN=true` to render in memory and print sizes/URLs without writing files, or `--no-ai` to skip Gemini and use the deterministic fallback copy.)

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
| `npm run copy -- <repo-name>` | Generate and print structured social copy JSON for a repository |
| `npm run card -- <repo-name>` | Render `1080x1350` and `1200x630` JPEG cards under `cards/<repo-name>/` |
| `npm run run:prepare` | Run Job 1 (`prepare`) locally and write `drafts.json` (supports `--repo`, `--drafts`, `DRY_RUN=true`) |
| `npm run run:publish` | Run Job 2 (`publish`) locally from `drafts.json` (supports `--drafts`, `DRY_RUN=true`) |
| `npm run auth:linkedin` | Interactive local OAuth 2.0 helper to obtain LinkedIn access token, expiry, and `urn:li:person:<id>` |
| `npm run check:linkedin-token` | Check `LINKEDIN_TOKEN_EXPIRES` and open a GitHub Issue if <= 7 days remain |
| `npm run auth:meta` | Interactive Meta token exchange helper (writes masked output + `0600` `.secrets.local`) |
| `npm run check:meta-token` | Call Meta `/debug_token` and open a GitHub Issue if invalid or expiring within 14 days |
