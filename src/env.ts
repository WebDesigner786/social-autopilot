import { readFileSync } from 'node:fs';
import path from 'node:path';

export const DEFAULT_GITHUB_USERNAME = 'WebDesigner786';
export const DEFAULT_STATE_FILE = 'state/posted.json';
export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
export const DEFAULT_CARDS_REPO = 'WebDesigner786/social-autopilot';
export const DEFAULT_CARDS_BRANCH = 'main';
export const DEFAULT_CARDS_DIR = 'cards';
export const DEFAULT_BRIEFS_DIR = 'briefs';

/**
 * Loads key=value pairs from a local .env file without overriding existing
 * process.env values and without logging secret contents.
 */
export function loadDotEnv(filePath = '.env'): void {
  let raw: string;
  try {
    raw = readFileSync(filePath, 'utf8');
  } catch (error) {
    if (isErrnoException(error) && error.code === 'ENOENT') {
      return;
    }
    throw error;
  }

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }

    const eqIndex = trimmed.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }

    const key = trimmed.slice(0, eqIndex).trim();
    if (!key || process.env[key] !== undefined) {
      continue;
    }

    let value = trimmed.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }

    process.env[key] = value;
  }
}

export function isDryRun(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.DRY_RUN?.trim().toLowerCase() === 'true';
}

export function isAutopilotEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.AUTOPILOT_ENABLED?.trim().toLowerCase() === 'true';
}

export function getGitHubUsername(env: NodeJS.ProcessEnv = process.env): string {
  return env.GITHUB_USERNAME?.trim() || DEFAULT_GITHUB_USERNAME;
}

export function getGitHubToken(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const token = env.GITHUB_TOKEN?.trim();
  return token ? token : undefined;
}

export function getStateFilePath(env: NodeJS.ProcessEnv = process.env): string {
  return path.resolve(env.STATE_FILE?.trim() || DEFAULT_STATE_FILE);
}

export function getGeminiApiKey(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const key = env.GEMINI_API_KEY?.trim();
  return key ? key : undefined;
}

export function getGeminiModel(env: NodeJS.ProcessEnv = process.env): string {
  return env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
}

export function getCardsRepo(env: NodeJS.ProcessEnv = process.env): string {
  return env.CARDS_REPO?.trim() || DEFAULT_CARDS_REPO;
}

export function getCardsBranch(env: NodeJS.ProcessEnv = process.env): string {
  return env.CARDS_BRANCH?.trim() || DEFAULT_CARDS_BRANCH;
}

export function getCardsDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.resolve(env.CARDS_DIR?.trim() || DEFAULT_CARDS_DIR);
}

export function getBriefsDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.resolve(env.BRIEFS_DIR?.trim() || DEFAULT_BRIEFS_DIR);
}

export function getBrandAvatarPath(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const raw = env.BRAND_AVATAR_PATH?.trim();
  return raw ? path.resolve(raw) : undefined;
}

function isErrnoException(error: unknown): error is NodeJS.ErrnoException {
  return typeof error === 'object' && error !== null && 'code' in error;
}
