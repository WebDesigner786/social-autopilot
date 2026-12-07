import { readFileSync } from 'node:fs';
import path from 'node:path';

export const DEFAULT_GITHUB_USERNAME = 'WebDesigner786';
export const DEFAULT_STATE_FILE = 'state/posted.json';
export const DEFAULT_QUEUE_FILE = 'state/queue.json';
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

export function getQueueFilePath(env: NodeJS.ProcessEnv = process.env): string {
  return path.resolve(env.QUEUE_FILE?.trim() || DEFAULT_QUEUE_FILE);
}

export function getGeminiApiKey(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const key = env.GEMINI_API_KEY?.trim();
  return key ? key : undefined;
}

export function getGeminiModel(env: NodeJS.ProcessEnv = process.env): string {
  return env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
}

export function getGeminiFallbackModel(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const raw = env.GEMINI_FALLBACK_MODEL?.trim();
  return raw ? raw : undefined;
}

export function isForceTemplateVideo(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.FORCE_TEMPLATE_VIDEO?.trim().toLowerCase() === 'true';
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

export function getVoiceProviderEnEnv(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const raw = env.VOICE_PROVIDER_EN?.trim();
  return raw ? raw : undefined;
}

export function getVoiceProviderUrEnv(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const raw = env.VOICE_PROVIDER_UR?.trim();
  return raw ? raw : undefined;
}

export function isForceVoice(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.FORCE_VOICE?.trim().toLowerCase() === 'true';
}

export function getVoiceName(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const raw = env.VOICE_NAME?.trim();
  return raw ? raw : undefined;
}

export function getVoiceRate(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const raw = env.VOICE_RATE?.trim();
  return raw ? raw : undefined;
}

export function getVoicePitch(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const raw = env.VOICE_PITCH?.trim();
  return raw ? raw : undefined;
}

export function getGeminiTtsModel(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const raw = env.GEMINI_TTS_MODEL?.trim();
  return raw ? raw : undefined;
}

export function getGeminiTtsVoice(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const raw = env.GEMINI_TTS_VOICE?.trim();
  return raw ? raw : undefined;
}

export function getPronunciationPath(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const raw = env.PRONUNCIATION_PATH?.trim();
  return raw ? path.resolve(raw) : undefined;
}

export function getCaptionAlignEnv(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const raw = env.CAPTION_ALIGN?.trim();
  return raw ? raw : undefined;
}

/** Python binary for tools/align.py (decision 18). Default: python3 (python on Windows). */
export function getAlignPython(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const raw = env.ALIGN_PYTHON?.trim();
  return raw ? raw : undefined;
}

/** faster-whisper model for tools/align.py. Default: small (measured on the 14 recorded videos). */
export function getAlignModel(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const raw = env.ALIGN_MODEL?.trim();
  return raw ? raw : undefined;
}

export function getWhisperBin(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const raw = env.WHISPER_BIN?.trim();
  return raw ? raw : undefined;
}

export function getWhisperModelPath(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const raw = env.WHISPER_MODEL_PATH?.trim();
  return raw ? path.resolve(raw) : undefined;
}

export function getFasterWhisperModel(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const raw = env.FASTER_WHISPER_MODEL?.trim();
  return raw ? raw : undefined;
}

export function getPythonBin(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const raw = env.PYTHON_BIN?.trim();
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

/** Max seconds to wait for hosted media URLs to return 200 before calling Meta/LinkedIn (default 300). */
export function getMediaReadyTimeoutSeconds(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number(env.MEDIA_READY_TIMEOUT_SECONDS);
  return Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : 300;
}

export function getMediaGhPagesBranch(env: NodeJS.ProcessEnv = process.env): string {
  return env.MEDIA_GH_PAGES_BRANCH?.trim() || 'gh-pages';
}

export function getLangPlanEnv(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const raw = env.LANG_PLAN?.trim();
  return raw ? raw : undefined;
}

export function getSecondWaveDelayHoursEnv(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const raw = env.SECOND_WAVE_DELAY_HOURS?.trim();
  return raw ? raw : undefined;
}

export function getSecondWavePlatformsEnv(env: NodeJS.ProcessEnv = process.env): string | undefined {
  // Distinguish explicit empty/none (disables Wave 2) from unset (uses Plan B default)
  if (env.SECOND_WAVE_PLATFORMS !== undefined) {
    return env.SECOND_WAVE_PLATFORMS.trim();
  }
  return undefined;
}

export function getPostingWindowLocalEnv(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const raw = env.POSTING_WINDOW_LOCAL?.trim();
  return raw ? raw : undefined;
}

export function getPostingTimeZoneEnv(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const raw = env.POSTING_TIMEZONE?.trim() || env.TZ?.trim();
  return raw ? raw : undefined;
}

export function getMaxPostsPerPlatformPerDayEnv(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const raw = env.MAX_POSTS_PER_PLATFORM_PER_DAY?.trim();
  return raw ? raw : undefined;
}

export function getQueuePreAlertMinutes(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number(env.QUEUE_PRE_ALERT_MINUTES);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 125;
}

export function getQueueRetentionSafetyDays(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number(env.QUEUE_RETENTION_SAFETY_DAYS);
  return Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : 7;
}

export function getMaxTtsCallsPerRun(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number(env.MAX_TTS_CALLS_PER_RUN);
  return Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : 4;
}

/**
 * Total Gemini HTTP requests allowed for one narration-script generation (one language), across all
 * validation attempts and their transient-error retries. Default 12.
 */
export const DEFAULT_MAX_GEMINI_SCRIPT_CALLS = 12;

export function getMaxGeminiScriptCalls(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number(env.MAX_GEMINI_SCRIPT_CALLS);
  return Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : DEFAULT_MAX_GEMINI_SCRIPT_CALLS;
}

export function getMaxGeminiTtsCallsPerRun(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number(env.MAX_GEMINI_TTS_CALLS_PER_RUN);
  return Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : 1;
}

export type UrduCaptionScriptMode = 'auto' | 'urdu' | 'roman';

export function getUrduCaptionScriptMode(
  env: NodeJS.ProcessEnv = process.env,
): UrduCaptionScriptMode {
  const raw = env.URDU_CAPTION_SCRIPT?.trim().toLowerCase();
  if (raw === 'urdu' || raw === 'script' || raw === 'ur') return 'urdu';
  if (raw === 'roman' || raw === 'roman-ur' || raw === 'roman-urdu') return 'roman';
  return 'auto';
}

export function isRenderVideosEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.RENDER_VIDEOS?.trim().toLowerCase() === 'true';
}

function isErrnoException(error: unknown): error is NodeJS.ErrnoException {
  return typeof error === 'object' && error !== null && 'code' in error;
}
