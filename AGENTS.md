# AGENTS.md

Permanent project context and rules for **social-autopilot**. Follow these instructions in every task.

## Project Overview

- **Name:** `social-autopilot`
- **Stack:** Node.js 24 (CI; engines >=20) + TypeScript (ESM, `strict` mode)
- **Purpose:** Automatically detects new public GitHub repositories from user `WebDesigner786` (listed on portfolio [m-abdullah.me](https://m-abdullah.me), a Vite/React site) and announces them on **LinkedIn**, **Facebook Page**, **Instagram**, and **X**.

## Permanent Rules

1. **GitHub Actions Only (Zero Infrastructure)**
   - Runs exclusively in GitHub Actions (`cron` schedule + `workflow_dispatch`).
   - No external servers, no paid services, and no databases.

2. **Git-Backed State**
   - Persistent state lives in `state/posted.json`.
   - The GitHub Actions workflow commits state updates with the exact commit message:
     `chore: update state [skip ci]`

3. **Secrets & Configuration Hygiene**
   - Never hardcode or log secrets, tokens, or credentials.
   - All credentials and configuration values come from environment variables.
   - Document every environment variable in `.env.example`.

4. **Isolated Platform Modules**
   - Every social platform lives in its own module under `src/platforms/`.
   - Each platform module must support:
     - An `ENABLE_<PLATFORM>` environment flag.
     - Dry-run mode.
     - Clear, actionable error messages.
   - Fault isolation: a failure in one platform must never block other platforms or cause state loss.

5. **Global Dry-Run Mode**
   - Support a global `DRY_RUN=true` mode that logs/prints everything it would do without posting anything to any platform.

6. **Testing & Verification**
   - Add focused unit tests with `vitest` for pure logic.
   - Run typecheck and unit tests after every task, and fix any failures before reporting the task as done.

7. **Documentation**
   - Keep `README.md` updated with exact manual setup steps for each task.

8. **Minimal Dependencies**
   - Do not add dependencies beyond what the current task strictly requires.
   - Explicitly report every added dependency and why it is needed.
