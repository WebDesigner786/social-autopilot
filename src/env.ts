import { readFileSync } from 'node:fs';
import path from 'node:path';

export const DEFAULT_GITHUB_USERNAME = 'WebDesigner786';
export const DEFAULT_STATE_FILE = 'state/posted.json';
export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
export const DEFAULT_CARDS_REPO = 'WebDesigner786/social-autopilot';
export const DEFAULT_CARDS_BRANCH = 'main';
export const DEFAULT_CARDS_DIR = 'cards';
export const DEFAULT_BRIEFS_DIR = 'briefs';
export const DEFAULT_MEDIA_DIR = 'media';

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

export function getMediaDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.resolve(env.MEDIA_DIR?.trim() || DEFAULT_MEDIA_DIR);
}

export function getVoiceLangEnv(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const raw = env.VOICE_LANG?.trim();
  return raw ? raw : undefined;
}

export function getVoiceProviderEnv(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const raw = env.VOICE_PROVIDER?.trim();
  return raw ? raw : undefined;
}

export function getVoiceName(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const raw = env.VOICE_NAME?.trim();
  return raw ? raw : undefined;
}

export function getFfmpegPath(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const raw = env.FFMPEG_PATH?.trim();
  return raw ? raw : undefined;
}

export function getPiperBin(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const raw = env.PIPER_BIN?.trim();
  return raw ? raw : undefined;
}

export function getPiperModelPath(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const raw = env.PIPER_MODEL_PATH?.trim();
  return raw ? raw : undefined;
}

export function getPiperModelPathEn(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const raw = env.PIPER_MODEL_EN?.trim();
  return raw ? raw : undefined;
}

export function getPiperModelPathUr(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const raw = env.PIPER_MODEL_UR?.trim();
  return raw ? raw : undefined;
}

export function getVideoMusicTrack(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const raw = env.VIDEO_MUSIC_TRACK?.trim();
  return raw ? raw : undefined;
}

export function getVideoAvatarClip(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const raw = env.VIDEO_AVATAR_CLIP?.trim();
  return raw ? raw : undefined;
}

export function getMediaPublicBaseUrl(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const raw = env.MEDIA_PUBLIC_BASE_URL?.trim();
  return raw ? raw.replace(/\/+$/, '') : undefined;
}

export function getMediaRetentionDays(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number(env.MEDIA_RETENTION_DAYS);
  return Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : 30;
}

export function getMediaGhPagesBranch(env: NodeJS.ProcessEnv = process.env): string {
  return env.MEDIA_GH_PAGES_BRANCH?.trim() || 'gh-pages';
}

function isErrnoException(error: unknown): error is NodeJS.ErrnoException {
  return typeof error === 'object' && error !== null && 'code' in error;
}
