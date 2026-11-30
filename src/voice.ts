import { execFile as execFileCallback } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { EdgeTTS } from 'node-edge-tts';
import { sanitizeRepoSlug } from './card.js';
import type { FetchLike } from './github.js';
import {
  applyPronunciationDictionary,
  DEFAULT_PRONUNCIATION_PATH,
  loadPronunciationDictionary,
  type PronunciationDictionary,
} from './pronunciation.js';
import { redactErrorMessage, redactText } from './redact.js';
import {
  isUrduScriptText,
  isUrduVoiceLanguage,
  type NarrationScript,
  type NarrationShot,
  type VoiceLanguage,
} from './script.js';
import {
  alignAudioWithWhisper,
  anchorCaptionsToSpeechSegments,
  buildSilenceDetectArgs,
  buildWhisperCppArgs,
  CAPTION_ALIGN_MODES,
  CAPTION_DRIFT_THRESHOLD_MS,
  DEFAULT_SILENCE_MIN_DURATION_SEC,
  DEFAULT_SILENCE_NOISE_DB,
  detectSpeechSegments,
  distributeWordsByCharWeight,
  evaluateCaptionSync,
  normalizeCaptionAlignMode,
  parseFasterWhisperJson,
  parseSilenceDetectOutput,
  parseSrtCues,
  parseWhisperCppJson,
  projectWhisperWordsToShots,
  splitTextIntoSentences,
  type CaptionAlignMode,
  type CaptionSyncCueMetric,
  type CaptionSyncReport,
  type SilenceInterval,
  type SpeechSegment,
  type SrtCue,
  type WhisperAlignOptions,
  type WhisperAlignResult,
} from './voice-sync.js';

export {
  alignAudioWithWhisper,
  anchorCaptionsToSpeechSegments,
  buildSilenceDetectArgs,
  buildWhisperCppArgs,
  CAPTION_ALIGN_MODES,
  CAPTION_DRIFT_THRESHOLD_MS,
  DEFAULT_SILENCE_MIN_DURATION_SEC,
  DEFAULT_SILENCE_NOISE_DB,
  detectSpeechSegments,
  distributeWordsByCharWeight,
  evaluateCaptionSync,
  normalizeCaptionAlignMode,
  parseFasterWhisperJson,
  parseSilenceDetectOutput,
  parseSrtCues,
  parseWhisperCppJson,
  projectWhisperWordsToShots,
  splitTextIntoSentences,
  type CaptionAlignMode,
  type CaptionSyncCueMetric,
  type CaptionSyncReport,
  type SilenceInterval,
  type SpeechSegment,
  type SrtCue,
  type WhisperAlignOptions,
  type WhisperAlignResult,
};

const execFileAsync = promisify(execFileCallback);

// ============================================================================
// Brand Voice Guide (preserved for src/copy.ts, src/brief.ts, src/script.ts)
// ============================================================================

export const DEFAULT_VOICE_GUIDE_PATH = 'brand/voice.md';

export const FALLBACK_VOICE_GUIDE = [
  'Author: Muhammad Abdullah, a BSCS student at NUST SEECS and full-stack developer.',
  '- Write in first person ("I built...", "I shipped...", "I put together...").',
  '- Sound confident, practical, and specific.',
  '- No hype words or buzzword fluff (never use revolutionary, game-changer, disruptive, groundbreaking, unleash, supercharge, elevate, cutting-edge, next-gen).',
  '- Max 2 emojis per post (0 or 1 preferred).',
  '- Strictly factual: ONLY use facts explicitly present in the repository data or project brief. Never invent features, users, metrics, or live status.',
  '- For Roman-Urdu variants: use natural everyday Pakistani developer Roman-Urdu while keeping technical terms in English.',
].join('\n');

export async function loadVoiceGuide(
  filePath: string = DEFAULT_VOICE_GUIDE_PATH,
): Promise<string> {
  try {
    const raw = await readFile(path.resolve(filePath), 'utf8');
    const trimmed = raw.trim();
    return trimmed || FALLBACK_VOICE_GUIDE;
  } catch {
    return FALLBACK_VOICE_GUIDE;
  }
}

// ============================================================================
// TTS Provider Interfaces & Constants
// ============================================================================

export const DEFAULT_MEDIA_DIR = 'media';
export const TARGET_LOUDNESS_LUFS = -16;
export const TARGET_TRUE_PEAK_DB = -1.5;
export const TARGET_LRA_LU = 11;

export const DEFAULT_URDU_VOICE_RATE = '-8%';
export const DEFAULT_URDU_VOICE_PITCH = '+0Hz';

export const DEFAULT_EDGE_VOICES: Record<VoiceLanguage, { voice: string; locale: string }> = {
  en: { voice: 'en-US-AndrewNeural', locale: 'en-US' },
  ur: { voice: 'ur-PK-AsadNeural', locale: 'ur-PK' },
  'roman-ur': { voice: 'ur-PK-AsadNeural', locale: 'ur-PK' },
};

export const URDU_COMPARE_EDGE_VOICES = [
  { voice: 'ur-PK-AsadNeural', locale: 'ur-PK' },
  { voice: 'ur-PK-UzmaNeural', locale: 'ur-PK' },
  { voice: 'ur-IN-SalmanNeural', locale: 'ur-IN' },
  { voice: 'ur-IN-GulNeural', locale: 'ur-IN' },
] as const;

export const DEFAULT_GEMINI_TTS_MODEL = 'gemini-3.8-flash-tts';
export const DEFAULT_GEMINI_TTS_VOICE = 'Charon';
export const GEMINI_INTERACTIONS_URL = 'https://generativelanguage.googleapis.com/v1beta/interactions';

export const VOICE_PROVIDER_MODES = ['auto', 'edge-tts', 'piper', 'gemini-tts'] as const;
export type VoiceProviderMode = (typeof VOICE_PROVIDER_MODES)[number];
export type TtsAudioFormat = 'mp3' | 'wav';
export type TimingSource = 'provider' | 'silencedetect' | 'whisper' | 'estimated';

export const DEFAULT_TTS_RETRY_ATTEMPTS = 2;
export const DEFAULT_TTS_RETRY_BASE_DELAY_MS = 1_000;
export type SleepFn = (ms: number) => Promise<void>;

export interface WordTimestamp {
  word: string;
  startMs: number;
  endMs: number;
}

export interface TimedNarrationShot extends NarrationShot {
  startMs: number;
  endMs: number;
  startSec: number;
  endSec: number;
}

export interface TtsSynthesizeRequest {
  text: string;
  language: VoiceLanguage;
  voice?: string;
  format?: TtsAudioFormat;
  rate?: string;
  pitch?: string;
  volume?: string;
}

export interface TtsSynthesizeResult {
  audio: Buffer;
  format: TtsAudioFormat;
  provider: string;
  voice: string;
  language: VoiceLanguage;
  durationMs: number;
  words: WordTimestamp[];
  /** Raw count of WordBoundary events returned directly by the provider before fallback */
  rawProviderWordCount?: number;
  timingSource: 'provider' | 'estimated';
  timingNote?: string;
}

export interface TtsProvider {
  readonly name: string;
  readonly supportsWordTimestamps: boolean;
  /** Unless explicitly true, Urdu requests MUST be Urdu script (never Roman Urdu) */
  readonly supportsRomanUrdu?: boolean;
  isAvailable(language?: VoiceLanguage): Promise<boolean>;
  synthesize(request: TtsSynthesizeRequest): Promise<TtsSynthesizeResult>;
}

export interface ExecFileResult {
  stdout: string;
  stderr: string;
}

export type CommandRunner = (
  command: string,
  args: readonly string[],
  options?: { input?: string; timeoutMs?: number },
) => Promise<ExecFileResult>;

export function normalizeVoiceProviderMode(raw: string | undefined): VoiceProviderMode {
  const cleaned = raw?.trim().toLowerCase();
  if (!cleaned || cleaned === 'auto') return 'auto';
  if (cleaned === 'edge-tts' || cleaned === 'edge' || cleaned === 'msedge') return 'edge-tts';
  if (cleaned === 'piper' || cleaned === 'offline') return 'piper';
  if (cleaned === 'gemini-tts' || cleaned === 'gemini') return 'gemini-tts';
  throw new Error(
    `Unsupported VOICE_PROVIDER "${raw}". Supported values: auto, edge-tts, piper, gemini-tts.`,
  );
}

// ============================================================================
// Prosody Tuning (VOICE_RATE / VOICE_PITCH), Sentence Pauses & Script Guard
// ============================================================================

const RATE_PERCENT_RE = /^[+-]?\d{1,2}%$/;
const PITCH_HZ_RE = /^[+-]?\d{1,2}Hz$/i;

export function normalizeVoiceRate(raw: string | undefined, language: VoiceLanguage): string {
  const trimmed = raw?.trim();
  if (!trimmed) {
    // English path stays untouched ('default'); Urdu defaults slightly slower (-8%)
    return isUrduVoiceLanguage(language) ? DEFAULT_URDU_VOICE_RATE : 'default';
  }
  if (trimmed.toLowerCase() === 'default') {
    return 'default';
  }
  if (!RATE_PERCENT_RE.test(trimmed)) {
    throw new Error(
      `Invalid VOICE_RATE "${raw}". Expected "default" or signed percentage like "-8%", "-10%", "+5%".`,
    );
  }
  const num = Number.parseInt(trimmed.replace('%', ''), 10);
  if (num < -50 || num > 50) {
    throw new Error(`VOICE_RATE "${raw}" out of safe range (-50% to +50%).`);
  }
  return num >= 0 && !trimmed.startsWith('+') ? `+${num}%` : `${num}%`;
}

export function normalizeVoicePitch(raw: string | undefined, language: VoiceLanguage): string {
  const trimmed = raw?.trim();
  if (!trimmed) {
    return isUrduVoiceLanguage(language) ? DEFAULT_URDU_VOICE_PITCH : 'default';
  }
  if (trimmed.toLowerCase() === 'default') {
    return 'default';
  }
  if (!PITCH_HZ_RE.test(trimmed)) {
    throw new Error(
      `Invalid VOICE_PITCH "${raw}". Expected "default" or Hz offset like "+0Hz", "-2Hz", "+3Hz".`,
    );
  }
  const num = Number.parseInt(trimmed.replace(/Hz$/i, ''), 10);
  if (num < -30 || num > 30) {
    throw new Error(`VOICE_PITCH "${raw}" out of safe range (-30Hz to +30Hz).`);
  }
  return num >= 0 && !trimmed.startsWith('+') ? `+${num}Hz` : `${num}Hz`;
}

/**
 * Converts a VOICE_RATE string (e.g. "-8%") into Piper's `--length_scale` multiplier
 * (> 1.0 slows down speech, < 1.0 speeds up speech).
 */
export function rateToPiperLengthScale(rate: string | undefined): number | null {
  if (!rate || rate.toLowerCase() === 'default') return null;
  const match = rate.trim().match(/^([+-]?\d{1,2})%$/);
  if (!match?.[1]) return null;
  const pct = Number.parseInt(match[1], 10);
  const speed = Math.max(0.5, Math.min(1.5, 1 + pct / 100));
  return Number((1 / speed).toFixed(3));
}

/**
 * Ensures Urdu narration has crisp sentence boundaries (`۔`, `؟`, `!`) with breathing room
 * between sentences. Empirically verified on Edge `ur-PK-AsadNeural`: `۔` inserts ~1030ms pause
 * whereas commas only pause ~27ms. Leaves English text completely untouched.
 */
export function addSentencePausesForSpeech(
  text: string,
  language: VoiceLanguage,
  options: { insertGeminiTags?: boolean } = {},
): string {
  const trimmed = text.trim();
  if (!trimmed || !isUrduVoiceLanguage(language)) {
    return trimmed;
  }

  // Convert ASCII sentence periods (not inside numbers like 1.5 or domains) into Urdu full stop `۔`
  let normalized = trimmed
    .replace(/(?<!\d)\.(?=\s|$)/g, '۔')
    .replace(/\?(?=\s|$)/g, '؟')
    .replace(/\s+/g, ' ');

  // Ensure every sentence boundary has clean breathing separation
  if (options.insertGeminiTags) {
    normalized = normalized.replace(/([۔؟!])\s+(?=\S)/g, '$1 <short pause> ');
  } else {
    normalized = normalized.replace(/([۔؟!])\s+(?=\S)/g, '$1\n');
  }

  if (!/[۔؟!.]$/.test(normalized)) {
    normalized = `${normalized}۔`;
  }

  return normalized.trim();
}

/**
 * Prepares final TTS input text:
 * - English (`en`): returns text unchanged unless explicit `en` overrides exist in pronunciation.json.
 * - Urdu (`ur` / `roman-ur`): applies `brand/pronunciation.json` transliterations (spoken-only, never captions)
 *   and adds sentence-level pauses.
 */
export function prepareSpokenTextForTts(
  rawSpokenText: string,
  language: VoiceLanguage,
  dictionary?: PronunciationDictionary,
  options: { insertGeminiTags?: boolean } = {},
): string {
  const respelled = dictionary
    ? applyPronunciationDictionary(rawSpokenText, language, dictionary)
    : rawSpokenText;
  return addSentencePausesForSpeech(respelled, language, options);
}

/**
 * Enforces the rule that Urdu TTS providers must NEVER receive Roman Urdu text
 * unless the provider explicitly declares `supportsRomanUrdu = true`.
 */
export function assertSpokenScriptSupported(
  spokenText: string,
  language: VoiceLanguage,
  provider: Pick<TtsProvider, 'name' | 'supportsRomanUrdu'>,
): void {
  if (!isUrduVoiceLanguage(language)) {
    return;
  }
  if (provider.supportsRomanUrdu) {
    return;
  }
  if (!isUrduScriptText(spokenText)) {
    throw new Error(
      `Refusing to send Roman Urdu text to TTS provider "${provider.name}" (supportsRomanUrdu=false). ` +
        `Provide Urdu (Nastaliq/Arabic) script in spokenScript and keep Roman Urdu for captions only.`,
    );
  }
}

// ============================================================================
// Pure Audio Duration & Word-Level Timing Utilities
// ============================================================================

/**
 * Splits narration text into spoken word tokens (preserving Unicode letters/marks for Urdu,
 * contractions, hyphenated terms, and domains like m-abdullah.me).
 */
export function tokenizeSpokenWords(text: string): string[] {
  return text
    .trim()
    .split(/\s+/)
    .map((raw) => raw.replace(/^[^\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, ''))
    .filter((token) => token.length > 0);
}

/**
 * Estimates word-level timestamps proportionally by character length and punctuation pauses.
 * Always produces strictly monotonic non-overlapping ranges spanning [0, totalDurationMs].
 */
export function estimateWordTimestamps(
  text: string,
  totalDurationMs?: number,
  wpm = 150,
): WordTimestamp[] {
  const rawTokens = text
    .trim()
    .split(/\s+/)
    .filter((t) => t.length > 0);

  const items: Array<{ word: string; weight: number; pauseWeight: number }> = [];
  for (const raw of rawTokens) {
    const cleanWord = raw.replace(/^[^\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, '');
    if (!cleanWord) continue;

    const charCount = [...cleanWord].length;
    const baseWeight = Math.max(2, Math.min(14, charCount));

    let pauseWeight = 0.5;
    if (/[.!?۔؟]+["'”’)]*$/.test(raw)) {
      pauseWeight = 3.2;
    } else if (/[,;:،]+["'”’)]*$/.test(raw)) {
      pauseWeight = 1.8;
    }

    items.push({ word: cleanWord, weight: baseWeight, pauseWeight });
  }

  if (items.length === 0) {
    return [];
  }

  const safeWpm = wpm > 0 ? wpm : 150;
  const computedTotalMs =
    totalDurationMs !== undefined && Number.isFinite(totalDurationMs) && totalDurationMs > 0
      ? Math.round(totalDurationMs)
      : Math.max(500, Math.round((items.length / safeWpm) * 60 * 1000));

  const totalUnits = items.reduce(
    (sum, item, idx) => sum + item.weight + (idx < items.length - 1 ? item.pauseWeight : 0),
    0,
  );
  const msPerUnit = computedTotalMs / Math.max(1, totalUnits);

  const result: WordTimestamp[] = [];
  let cursor = 0;

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]!;
    const startMs = Math.min(computedTotalMs - 1, Math.max(0, Math.round(cursor)));
    const wordDurMs = Math.max(40, Math.round(item.weight * msPerUnit));
    const isLast = i === items.length - 1;
    const rawEndMs = isLast ? computedTotalMs : startMs + wordDurMs;
    const endMs = Math.min(computedTotalMs, Math.max(startMs + 1, rawEndMs));

    result.push({
      word: item.word,
      startMs,
      endMs,
    });

    cursor = startMs + item.weight * msPerUnit + (isLast ? 0 : item.pauseWeight * msPerUnit);
  }

  for (let i = 1; i < result.length; i += 1) {
    const prev = result[i - 1]!;
    const curr = result[i]!;
    if (curr.startMs < prev.endMs) {
      curr.startMs = prev.endMs;
      if (curr.endMs <= curr.startMs) {
        curr.endMs = Math.min(computedTotalMs, curr.startMs + 1);
      }
    }
  }

  return result;
}

/**
 * Cleans provider-emitted word boundaries, fixes zero-duration glitches, and falls back
 * transparently to proportional estimation if the provider omitted >= 50% of spoken tokens.
 */
export function normalizeProviderWordTimestamps(
  rawWords: readonly WordTimestamp[],
  fallbackText: string,
  durationMs: number,
): {
  words: WordTimestamp[];
  timingSource: 'provider' | 'estimated';
  timingNote?: string;
} {
  const expectedCount = tokenizeSpokenWords(fallbackText).length;
  const cleaned = rawWords
    .map((w) => ({
      word: w.word.trim(),
      startMs: Math.max(0, Math.round(w.startMs)),
      endMs: Math.max(0, Math.round(w.endMs)),
    }))
    .filter((w) => w.word.length > 0)
    .sort((a, b) => a.startMs - b.startMs);

  const safeDurationMs = Math.max(
    durationMs,
    cleaned.reduce((max, w) => Math.max(max, w.endMs), 0),
    500,
  );

  if (cleaned.length === 0) {
    return {
      words: estimateWordTimestamps(fallbackText, safeDurationMs),
      timingSource: 'estimated',
      timingNote:
        'TTS provider returned no word-level boundary events; word timestamps were estimated proportionally from audio duration.',
    };
  }

  if (expectedCount >= 4 && cleaned.length < Math.ceil(expectedCount * 0.5)) {
    return {
      words: estimateWordTimestamps(fallbackText, safeDurationMs),
      timingSource: 'estimated',
      timingNote: `TTS provider returned partial word boundaries (${cleaned.length}/${expectedCount} words); word timestamps were estimated proportionally from audio duration for complete captions.`,
    };
  }

  for (let i = 0; i < cleaned.length; i += 1) {
    const curr = cleaned[i]!;
    const next = cleaned[i + 1];
    if (curr.endMs <= curr.startMs) {
      const ceiling = next ? Math.max(curr.startMs + 20, next.startMs - 10) : safeDurationMs;
      curr.endMs = Math.min(
        safeDurationMs,
        Math.max(curr.startMs + 20, Math.min(curr.startMs + 240, ceiling)),
      );
    }
    if (next && curr.endMs > next.startMs && next.startMs > curr.startMs) {
      curr.endMs = next.startMs;
    }
  }

  return {
    words: cleaned,
    timingSource: 'provider',
  };
}

/**
 * Aligns each narration shot to concrete start/end millisecond timestamps derived from
 * the synthesized word timeline (using `shot.spokenText` word counts when available).
 */
export function alignShotTimings(
  shots: readonly NarrationShot[],
  words: readonly WordTimestamp[],
  totalDurationMs: number,
): TimedNarrationShot[] {
  if (shots.length === 0) return [];

  const safeTotalMs = Math.max(
    totalDurationMs,
    words[words.length - 1]?.endMs ?? 0,
    shots.length * 1000,
  );

  const shotWordCounts = shots.map((s) =>
    Math.max(1, tokenizeSpokenWords(s.spokenText || s.text).length),
  );
  const totalShotWords = shotWordCounts.reduce((a, b) => a + b, 0);

  const timed: TimedNarrationShot[] = [];
  let wordOffset = 0;

  for (let i = 0; i < shots.length; i += 1) {
    const shot = shots[i]!;
    const count = shotWordCounts[i]!;
    const isFirst = i === 0;
    const isLast = i === shots.length - 1;

    let startMs: number;
    let endMs: number;

    if (words.length >= shots.length) {
      const startWordIdx = Math.min(
        words.length - 1,
        Math.floor((wordOffset / totalShotWords) * words.length),
      );
      const endWordIdx = isLast
        ? words.length - 1
        : Math.min(
            words.length - 1,
            Math.max(
              startWordIdx,
              Math.floor(((wordOffset + count) / totalShotWords) * words.length) - 1,
            ),
          );

      startMs = isFirst ? 0 : (timed[i - 1]?.endMs ?? words[startWordIdx]!.startMs);
      endMs = isLast ? safeTotalMs : Math.max(startMs + 200, words[endWordIdx]!.endMs);
    } else {
      startMs = isFirst ? 0 : Math.round((wordOffset / totalShotWords) * safeTotalMs);
      endMs = isLast
        ? safeTotalMs
        : Math.round(((wordOffset + count) / totalShotWords) * safeTotalMs);
    }

    endMs = Math.min(safeTotalMs, Math.max(startMs + 100, endMs));
    timed.push({
      ...shot,
      startMs,
      endMs,
      startSec: Math.round((startMs / 1000) * 100) / 100,
      endSec: Math.round((endMs / 1000) * 100) / 100,
    });

    wordOffset += count;
  }

  return timed;
}

/**
 * Projects separated caption words (e.g. Roman Urdu shot captions) onto the measured
 * shot intervals derived from Urdu-script spoken audio boundaries so captions stay
 * tightly synced to each beat while displaying clean Roman Urdu text.
 */
export function buildCaptionWordsFromTimedShots(
  timedShots: readonly TimedNarrationShot[],
): WordTimestamp[] {
  const allWords: WordTimestamp[] = [];
  for (const shot of timedShots) {
    const spanMs = Math.max(200, shot.endMs - shot.startMs);
    const localWords = estimateWordTimestamps(shot.text, spanMs);
    for (const w of localWords) {
      const startMs = shot.startMs + w.startMs;
      const endMs = Math.min(shot.endMs, Math.max(startMs + 1, shot.startMs + w.endMs));
      allWords.push({ word: w.word, startMs, endMs });
    }
  }
  return allWords;
}

/**
 * Projects Urdu-script shot text (`shot.spokenText`, without phonetic pronunciation respellings)
 * onto the measured shot intervals so burned-in RTL Urdu captions align with the same audio beats.
 */
export function buildUrduCaptionWordsFromTimedShots(
  timedShots: readonly TimedNarrationShot[],
): WordTimestamp[] {
  const allWords: WordTimestamp[] = [];
  for (const shot of timedShots) {
    const spanMs = Math.max(200, shot.endMs - shot.startMs);
    const sourceText = shot.spokenText || shot.text;
    const localWords = estimateWordTimestamps(sourceText, spanMs);
    for (const w of localWords) {
      const startMs = shot.startMs + w.startMs;
      const endMs = Math.min(shot.endMs, Math.max(startMs + 1, shot.startMs + w.endMs));
      allWords.push({ word: w.word, startMs, endMs });
    }
  }
  return allWords;
}

/**
 * Parses exact duration in milliseconds from a standard PCM RIFF/WAVE buffer.
 */
export function parseWavDurationMs(buffer: Buffer): number | null {
  if (buffer.length < 44) return null;
  if (buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') {
    return null;
  }

  let offset = 12;
  let byteRate = 0;
  let dataSize = 0;

  while (offset + 8 <= buffer.length) {
    const chunkId = buffer.toString('ascii', offset, offset + 4);
    const chunkSize = buffer.readUInt32LE(offset + 4);
    const bodyStart = offset + 8;

    if (chunkId === 'fmt ' && bodyStart + 16 <= buffer.length) {
      byteRate = buffer.readUInt32LE(bodyStart + 8);
    } else if (chunkId === 'data') {
      dataSize = Math.min(chunkSize, Math.max(0, buffer.length - bodyStart));
      break;
    }

    offset = bodyStart + chunkSize + (chunkSize % 2);
  }

  if (byteRate <= 0 || dataSize <= 0) {
    return null;
  }

  return Math.round((dataSize / byteRate) * 1000);
}

/**
 * Estimates duration in milliseconds for constant-bitrate MP3 streams (e.g. Edge TTS 48kbps).
 */
export function estimateCbrMp3DurationMs(byteLength: number, bitrateKbps = 48): number {
  if (byteLength <= 0 || bitrateKbps <= 0) return 0;
  return Math.round((byteLength * 8) / bitrateKbps);
}

function formatSrtTimestamp(ms: number): string {
  const clamped = Math.max(0, Math.round(ms));
  const hours = Math.floor(clamped / 3_600_000);
  const minutes = Math.floor((clamped % 3_600_000) / 60_000);
  const seconds = Math.floor((clamped % 60_000) / 1000);
  const millis = clamped % 1000;
  return (
    `${String(hours).padStart(2, '0')}:` +
    `${String(minutes).padStart(2, '0')}:` +
    `${String(seconds).padStart(2, '0')},` +
    `${String(millis).padStart(3, '0')}`
  );
}

/**
 * Groups word-level timestamps into readable short-form caption cues in SRT format.
 */
export function formatSrtFromWords(
  words: readonly WordTimestamp[],
  options: { maxWordsPerCue?: number; maxCharsPerCue?: number; maxGapMs?: number } = {},
): string {
  const maxWords = Math.max(1, options.maxWordsPerCue ?? 5);
  const maxChars = Math.max(12, options.maxCharsPerCue ?? 34);
  const maxGapMs = Math.max(50, options.maxGapMs ?? 250);
  if (words.length === 0) return '';

  const cues: Array<{ startMs: number; endMs: number; text: string }> = [];
  let batch: WordTimestamp[] = [];
  let charCount = 0;

  const flush = () => {
    if (batch.length === 0) return;
    cues.push({
      startMs: batch[0]!.startMs,
      endMs: batch[batch.length - 1]!.endMs,
      text: batch.map((w) => w.word).join(' '),
    });
    batch = [];
    charCount = 0;
  };

  for (const word of words) {
    const prevWord = batch[batch.length - 1];
    const gapMs = prevWord ? word.startMs - prevWord.endMs : 0;
    const nextChars = charCount + (batch.length > 0 ? 1 : 0) + word.word.length;
    if (
      batch.length > 0 &&
      (batch.length >= maxWords || nextChars > maxChars || gapMs > maxGapMs)
    ) {
      flush();
    }
    batch.push(word);
    charCount += (batch.length > 1 ? 1 : 0) + word.word.length;
  }
  flush();

  return cues
    .map(
      (cue, idx) =>
        `${idx + 1}\n${formatSrtTimestamp(cue.startMs)} --> ${formatSrtTimestamp(cue.endMs)}\n${cue.text}`,
    )
    .join('\n\n')
    .concat('\n');
}

// ============================================================================
// Primary Provider: Microsoft Edge Neural Voices (via node-edge-tts, MIT)
// ============================================================================

export interface EdgeTtsProviderOptions {
  defaultVoiceEn?: string;
  defaultVoiceUr?: string;
  voiceOverride?: string;
  rate?: string;
  pitch?: string;
  timeoutMs?: number;
  proxy?: string;
}

export class EdgeTtsProvider implements TtsProvider {
  readonly name = 'edge-tts';
  readonly supportsWordTimestamps = true;
  readonly supportsRomanUrdu = false;

  private readonly defaultVoiceEn: string;
  private readonly defaultVoiceUr: string;
  private readonly voiceOverride?: string;
  private readonly defaultRate?: string;
  private readonly defaultPitch?: string;
  private readonly timeoutMs: number;
  private readonly proxy?: string;

  constructor(options: EdgeTtsProviderOptions = {}) {
    this.defaultVoiceEn = options.defaultVoiceEn?.trim() || DEFAULT_EDGE_VOICES.en.voice;
    this.defaultVoiceUr = options.defaultVoiceUr?.trim() || DEFAULT_EDGE_VOICES.ur.voice;
    this.voiceOverride = options.voiceOverride?.trim() || undefined;
    this.defaultRate = options.rate?.trim() || undefined;
    this.defaultPitch = options.pitch?.trim() || undefined;
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.proxy = options.proxy?.trim() || undefined;
  }

  resolveVoiceAndLocale(
    language: VoiceLanguage,
    explicitVoice?: string,
  ): { voice: string; locale: string } {
    const chosen =
      explicitVoice?.trim() ||
      this.voiceOverride ||
      (language === 'en' ? this.defaultVoiceEn : this.defaultVoiceUr);

    const localeMatch = chosen.match(/^([a-z]{2,3}-[A-Z]{2})-/);
    const locale = localeMatch?.[1] ?? DEFAULT_EDGE_VOICES[language].locale;
    return { voice: chosen, locale };
  }

  async isAvailable(): Promise<boolean> {
    return true;
  }

  async synthesize(request: TtsSynthesizeRequest): Promise<TtsSynthesizeResult> {
    const trimmedText = request.text.trim();
    if (!trimmedText) {
      throw new Error('EdgeTtsProvider: narration text must not be empty.');
    }
    assertSpokenScriptSupported(trimmedText, request.language, this);

    const { voice, locale } = this.resolveVoiceAndLocale(request.language, request.voice);
    const rate = normalizeVoiceRate(request.rate ?? this.defaultRate, request.language);
    const pitch = normalizeVoicePitch(request.pitch ?? this.defaultPitch, request.language);
    const wantsWav = request.format === 'wav';
    const outputFormat = wantsWav
      ? 'riff-24khz-16bit-mono-pcm'
      : 'audio-24khz-48kbitrate-mono-mp3';

    const tts = new EdgeTTS({
      voice,
      lang: locale,
      outputFormat,
      saveSubtitles: true,
      proxy: this.proxy,
      rate,
      pitch,
      volume: request.volume ?? 'default',
      timeout: this.timeoutMs,
    });

    const audioChunks: Buffer[] = [];
    const rawWords: WordTimestamp[] = [];

    try {
      for await (const chunk of tts.streamAudio(trimmedText)) {
        if (Buffer.isBuffer(chunk)) {
          audioChunks.push(chunk);
        } else if (chunk && typeof chunk.part === 'string') {
          rawWords.push({
            word: chunk.part,
            startMs: chunk.start,
            endMs: chunk.end,
          });
        }
      }
    } catch (error) {
      throw new Error(
        `Edge TTS synthesis failed for voice "${voice}" (rate=${rate}, pitch=${pitch}): ${redactErrorMessage(error)}`,
      );
    }

    const audio = Buffer.concat(audioChunks);
    if (audio.length === 0) {
      throw new Error(`Edge TTS returned empty audio stream for voice "${voice}".`);
    }

    const format: TtsAudioFormat = wantsWav ? 'wav' : 'mp3';
    const maxWordEndMs = rawWords.reduce((max, w) => Math.max(max, w.endMs), 0);
    const headerDurationMs = wantsWav
      ? parseWavDurationMs(audio)
      : estimateCbrMp3DurationMs(audio.length, 48);
    const durationMs = Math.max(headerDurationMs ?? 0, maxWordEndMs, 500);

    const normalizedTiming = normalizeProviderWordTimestamps(rawWords, trimmedText, durationMs);

    return {
      audio,
      format,
      provider: this.name,
      voice,
      language: request.language,
      durationMs,
      words: normalizedTiming.words,
      rawProviderWordCount: rawWords.length,
      timingSource: normalizedTiming.timingSource,
      timingNote: normalizedTiming.timingNote,
    };
  }
}

// ============================================================================
// Optional Provider: Google Gemini TTS (AI Studio / Interactions API v1beta)
// ============================================================================

export interface GeminiTtsProviderOptions {
  apiKey?: string;
  model?: string;
  voice?: string;
  rate?: string;
  fetchFn?: FetchLike;
  timeoutMs?: number;
}

interface GeminiInteractionResponse {
  output_audio?: { data?: string };
  steps?: Array<{
    type?: string;
    content?: Array<{
      type?: string;
      data?: string;
      mime_type?: string;
    }>;
  }>;
  error?: { message?: string };
}

export function extractGeminiTtsAudioBase64(payload: GeminiInteractionResponse): string | null {
  if (payload.output_audio?.data) {
    return payload.output_audio.data;
  }
  const steps = payload.steps ?? [];
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const step = steps[i];
    if (!step?.content) continue;
    for (let j = step.content.length - 1; j >= 0; j -= 1) {
      const part = step.content[j];
      if (part?.type === 'audio' && typeof part.data === 'string' && part.data.length > 0) {
        return part.data;
      }
    }
  }
  return null;
}

/**
 * Google Gemini 3.8 TTS provider (`gemini-3.8-flash-tts` via `/v1beta/interactions`).
 * Notes from official Google Gemini API docs:
 * - Free Tier: "Free of charge" on Standard tier (data used to improve Google products;
 *   subject to strict AI Studio free-tier RPM/RPD rate limits).
 * - Urdu status: Urdu is NOT officially listed in the Gemini 3.8 Flash TTS supported
 *   languages table (Hindi, Punjabi, Sindhi, Kashmiri Arabic script, and Persian are listed),
 *   so Urdu output is experimental and should be verified via `npm run voice:compare`.
 */
export class GeminiTtsProvider implements TtsProvider {
  readonly name = 'gemini-tts';
  readonly supportsWordTimestamps = false;
  readonly supportsRomanUrdu = false;

  private readonly apiKey?: string;
  private readonly model: string;
  private readonly defaultVoice: string;
  private readonly defaultRate?: string;
  private readonly fetchFn: FetchLike;
  private readonly timeoutMs: number;

  constructor(options: GeminiTtsProviderOptions = {}) {
    this.apiKey = options.apiKey?.trim() || undefined;
    this.model = options.model?.trim() || DEFAULT_GEMINI_TTS_MODEL;
    this.defaultVoice = options.voice?.trim() || DEFAULT_GEMINI_TTS_VOICE;
    this.defaultRate = options.rate?.trim() || undefined;
    this.fetchFn = options.fetchFn ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 45_000;
  }

  async isAvailable(): Promise<boolean> {
    return Boolean(this.apiKey);
  }

  async synthesize(request: TtsSynthesizeRequest): Promise<TtsSynthesizeResult> {
    const trimmedText = request.text.trim();
    if (!trimmedText) {
      throw new Error('GeminiTtsProvider: narration text must not be empty.');
    }
    assertSpokenScriptSupported(trimmedText, request.language, this);

    if (!this.apiKey) {
      throw new Error('GeminiTtsProvider requires GEMINI_API_KEY to be set.');
    }

    const voice = request.voice?.trim() || this.defaultVoice;
    const rate = normalizeVoiceRate(request.rate ?? this.defaultRate, request.language);
    const paceHint =
      rate.startsWith('-')
        ? 'slightly slower, measured pace with clear pauses between sentences'
        : rate.startsWith('+')
          ? 'brisk, clear pace'
          : 'natural conversational pace';
    const style = isUrduVoiceLanguage(request.language)
      ? `Pakistani Urdu developer narration, ${paceHint}`
      : `clear developer narration, ${paceHint}`;

    const textWithPauses = isUrduVoiceLanguage(request.language)
      ? addSentencePausesForSpeech(trimmedText, request.language, { insertGeminiTags: true })
      : trimmedText;

    let response: Response;
    try {
      response = await this.fetchFn(GEMINI_INTERACTIONS_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': this.apiKey,
        },
        body: JSON.stringify({
          model: this.model,
          input: [
            {
              type: 'user_input',
              content: [
                {
                  type: 'text',
                  text: textWithPauses,
                  annotations: [
                    {
                      type: 'speech_metadata',
                      style,
                    },
                  ],
                },
              ],
            },
          ],
          response_format: {
            type: 'audio',
            mime_type: 'audio/wav',
            sample_rate: 24000,
          },
          generation_config: {
            speech_config: [{ voice }],
          },
        }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      throw new Error(
        `Gemini TTS network error: ${redactErrorMessage(error, process.env, [this.apiKey])}`,
      );
    }

    if (!response.ok) {
      const raw = await response.text().catch(() => '');
      throw new Error(
        `Gemini TTS (${this.model}) failed with HTTP ${response.status}${raw ? `: ${redactText(raw.slice(0, 220), process.env, [this.apiKey])}` : ''}`,
      );
    }

    const payload = (await response.json()) as GeminiInteractionResponse;
    const b64 = extractGeminiTtsAudioBase64(payload);
    if (!b64) {
      throw new Error(`Gemini TTS (${this.model}) response contained no audio data.`);
    }

    const audio = Buffer.from(b64, 'base64');
    if (audio.length <= 44) {
      throw new Error(`Gemini TTS (${this.model}) returned empty WAV payload.`);
    }

    const parsedDurationMs = parseWavDurationMs(audio);
    const fallbackDurationMs = Math.max(
      500,
      Math.round((tokenizeSpokenWords(trimmedText).length / 135) * 60 * 1000),
    );
    const durationMs = parsedDurationMs ?? fallbackDurationMs;
    const words = estimateWordTimestamps(trimmedText, durationMs);

    return {
      audio,
      format: 'wav',
      provider: this.name,
      voice: `${this.model}:${voice}`,
      language: request.language,
      durationMs,
      words,
      rawProviderWordCount: 0,
      timingSource: 'estimated',
      timingNote:
        'Gemini TTS does not emit word-level timestamps; timings are estimated proportionally from WAV duration.',
    };
  }
}

// ============================================================================
// Fallback Provider: Piper Offline Neural TTS (CLI)
// ============================================================================

export interface PiperTtsProviderOptions {
  piperBin?: string;
  modelPath?: string;
  modelPathEn?: string;
  modelPathUr?: string;
  rate?: string;
  timeoutMs?: number;
  runCommand?: CommandRunner;
}

async function defaultRunCommand(
  command: string,
  args: readonly string[],
  options: { input?: string; timeoutMs?: number } = {},
): Promise<ExecFileResult> {
  if (options.input !== undefined) {
    const { spawn } = await import('node:child_process');
    return new Promise<ExecFileResult>((resolve, reject) => {
      const child = spawn(command, [...args], { stdio: ['pipe', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      let timedOut = false;

      const timer = options.timeoutMs
        ? setTimeout(() => {
            timedOut = true;
            child.kill('SIGKILL');
          }, options.timeoutMs)
        : undefined;

      child.stdout.on('data', (d: Buffer) => {
        stdout += d.toString('utf8');
      });
      child.stderr.on('data', (d: Buffer) => {
        stderr += d.toString('utf8');
      });
      child.on('error', (err) => {
        if (timer) clearTimeout(timer);
        reject(err);
      });
      child.on('close', (code) => {
        if (timer) clearTimeout(timer);
        if (timedOut) {
          reject(new Error(`Command "${command}" timed out after ${options.timeoutMs}ms.`));
          return;
        }
        if (code !== 0) {
          reject(
            new Error(
              `Command "${command}" exited with code ${code ?? 'unknown'}: ${stderr.trim() || stdout.trim()}`,
            ),
          );
          return;
        }
        resolve({ stdout, stderr });
      });

      child.stdin.write(options.input, 'utf8');
      child.stdin.end();
    });
  }

  const res = await execFileAsync(command, [...args], {
    timeout: options.timeoutMs ?? 60_000,
    maxBuffer: 10 * 1024 * 1024,
  });
  return {
    stdout: String(res.stdout ?? ''),
    stderr: String(res.stderr ?? ''),
  };
}

export class PiperTtsProvider implements TtsProvider {
  readonly name = 'piper';
  readonly supportsWordTimestamps = false;
  readonly supportsRomanUrdu = false;

  private readonly piperBin: string;
  private readonly modelPath?: string;
  private readonly modelPathEn?: string;
  private readonly modelPathUr?: string;
  private readonly defaultRate?: string;
  private readonly timeoutMs: number;
  private readonly runCommand: CommandRunner;

  constructor(options: PiperTtsProviderOptions = {}) {
    this.piperBin = options.piperBin?.trim() || 'piper';
    this.modelPath = options.modelPath?.trim() || undefined;
    this.modelPathEn = options.modelPathEn?.trim() || undefined;
    this.modelPathUr = options.modelPathUr?.trim() || undefined;
    this.defaultRate = options.rate?.trim() || undefined;
    this.timeoutMs = options.timeoutMs ?? 60_000;
    this.runCommand = options.runCommand ?? defaultRunCommand;
  }

  resolveModelPath(language: VoiceLanguage, explicitVoice?: string): string | undefined {
    if (explicitVoice?.trim() && explicitVoice.trim().endsWith('.onnx')) {
      return path.resolve(explicitVoice.trim());
    }
    if (language === 'en' && this.modelPathEn) {
      return path.resolve(this.modelPathEn);
    }
    if (isUrduVoiceLanguage(language) && this.modelPathUr) {
      return path.resolve(this.modelPathUr);
    }
    return this.modelPath ? path.resolve(this.modelPath) : undefined;
  }

  async isAvailable(language: VoiceLanguage = 'en'): Promise<boolean> {
    const model = this.resolveModelPath(language);
    if (!model) {
      return false;
    }
    try {
      await access(model);
    } catch {
      return false;
    }
    try {
      await this.runCommand(this.piperBin, ['--help'], { timeoutMs: 5_000 });
      return true;
    } catch {
      return false;
    }
  }

  async synthesize(request: TtsSynthesizeRequest): Promise<TtsSynthesizeResult> {
    const trimmedText = request.text.trim();
    if (!trimmedText) {
      throw new Error('PiperTtsProvider: narration text must not be empty.');
    }
    assertSpokenScriptSupported(trimmedText, request.language, this);

    const modelPath = this.resolveModelPath(request.language, request.voice);
    if (!modelPath) {
      throw new Error(
        `Piper offline TTS requires a local .onnx voice model (set PIPER_MODEL_PATH, PIPER_MODEL_EN, or PIPER_MODEL_UR).`,
      );
    }

    try {
      await access(modelPath);
    } catch {
      throw new Error(
        `Piper voice model not found at "${modelPath}". Download a Piper .onnx + .onnx.json voice (e.g. en_US-lessac-medium.onnx or ur_PK-fasih-medium.onnx) from huggingface.co/rhasspy/piper-voices.`,
      );
    }

    const rate = normalizeVoiceRate(request.rate ?? this.defaultRate, request.language);
    const lengthScale = rateToPiperLengthScale(rate);
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'social-autopilot-piper-'));
    const outWav = path.join(tmpDir, 'piper.wav');

    try {
      const piperArgs = ['--model', modelPath, '--output_file', outWav];
      if (lengthScale !== null) {
        piperArgs.push('--length_scale', String(lengthScale));
      }
      if (isUrduVoiceLanguage(request.language)) {
        piperArgs.push('--sentence_silence', '0.35');
      }

      try {
        await this.runCommand(this.piperBin, piperArgs, {
          input: `${trimmedText}\n`,
          timeoutMs: this.timeoutMs,
        });
      } catch (error) {
        const message = redactErrorMessage(error);
        if (/ENOENT/i.test(message)) {
          throw new Error(
            `Piper binary "${this.piperBin}" not found on PATH. Install piper-tts (pip install piper-tts) or set PIPER_BIN.`,
          );
        }
        throw new Error(`Piper offline synthesis failed: ${message}`);
      }

      const audio = await readFile(outWav);
      if (audio.length <= 44) {
        throw new Error('Piper produced an empty WAV file.');
      }

      const parsedDurationMs = parseWavDurationMs(audio);
      const fallbackDurationMs = Math.max(
        500,
        Math.round((tokenizeSpokenWords(trimmedText).length / 135) * 60 * 1000),
      );
      const durationMs = parsedDurationMs ?? fallbackDurationMs;
      const words = estimateWordTimestamps(trimmedText, durationMs);

      return {
        audio,
        format: 'wav',
        provider: this.name,
        voice: path.basename(modelPath),
        language: request.language,
        durationMs,
        words,
        rawProviderWordCount: 0,
        timingSource: 'estimated',
        timingNote:
          'Piper offline TTS does not emit word-level timestamps; timings are estimated proportionally by spoken word length and punctuation pauses.',
      };
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  }
}

// ============================================================================
// FFmpeg Loudness Normalization (-16 LUFS, Two-Pass loudnorm)
// ============================================================================

export interface LoudnormMeasuredStats {
  inputI: string;
  inputTp: string;
  inputLra: string;
  inputThresh: string;
  targetOffset: string;
}

export interface LoudnessNormalizeOptions {
  ffmpegPath?: string;
  targetLufs?: number;
  truePeakDb?: number;
  lraLu?: number;
  audioBitrate?: string;
  sampleRate?: number;
  runCommand?: CommandRunner;
}

export interface LoudnessNormalizeResult {
  outputPath: string;
  outputFormat: TtsAudioFormat;
  targetLufs: number;
  twoPass: boolean;
  measuredInputI?: string;
  durationMs?: number;
}

export function parseLoudnormStats(stderr: string): LoudnormMeasuredStats | null {
  const jsonBlocks = stderr.match(/\{[\s\S]*?"input_i"[\s\S]*?\}/g);
  if (!jsonBlocks || jsonBlocks.length === 0) {
    return null;
  }

  const lastBlock = jsonBlocks[jsonBlocks.length - 1]!;
  try {
    const parsed = JSON.parse(lastBlock) as Record<string, unknown>;
    const inputI = typeof parsed.input_i === 'string' ? parsed.input_i : null;
    const inputTp = typeof parsed.input_tp === 'string' ? parsed.input_tp : null;
    const inputLra = typeof parsed.input_lra === 'string' ? parsed.input_lra : null;
    const inputThresh = typeof parsed.input_thresh === 'string' ? parsed.input_thresh : null;
    const targetOffset = typeof parsed.target_offset === 'string' ? parsed.target_offset : null;

    if (!inputI || !inputTp || !inputLra || !inputThresh || !targetOffset) {
      return null;
    }
    if (
      [inputI, inputTp, inputLra, inputThresh, targetOffset].some(
        (v) => !Number.isFinite(Number(v)),
      )
    ) {
      return null;
    }

    return { inputI, inputTp, inputLra, inputThresh, targetOffset };
  } catch {
    return null;
  }
}

export function parseFfmpegDurationMs(stderr: string): number | null {
  const match = stderr.match(/Duration:\s*(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)/);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  if (![hours, minutes, seconds].every(Number.isFinite)) return null;
  return Math.round((hours * 3600 + minutes * 60 + seconds) * 1000);
}

export function buildLoudnormPass1Args(
  inputPath: string,
  targetLufs = TARGET_LOUDNESS_LUFS,
  truePeakDb = TARGET_TRUE_PEAK_DB,
  lraLu = TARGET_LRA_LU,
): string[] {
  return [
    '-hide_banner',
    '-nostats',
    '-i',
    inputPath,
    '-af',
    `loudnorm=I=${targetLufs}:TP=${truePeakDb}:LRA=${lraLu}:print_format=json`,
    '-f',
    'null',
    '-',
  ];
}

export function buildLoudnormPass2Args(
  inputPath: string,
  outputPath: string,
  stats: LoudnormMeasuredStats | null,
  options: {
    targetLufs?: number;
    truePeakDb?: number;
    lraLu?: number;
    audioBitrate?: string;
    sampleRate?: number;
    outputFormat?: TtsAudioFormat;
  } = {},
): string[] {
  const targetLufs = options.targetLufs ?? TARGET_LOUDNESS_LUFS;
  const truePeakDb = options.truePeakDb ?? TARGET_TRUE_PEAK_DB;
  const lraLu = options.lraLu ?? TARGET_LRA_LU;
  const sampleRate = options.sampleRate ?? 44_100;
  const audioBitrate = options.audioBitrate ?? '128k';
  const format: TtsAudioFormat =
    options.outputFormat ?? (outputPath.toLowerCase().endsWith('.wav') ? 'wav' : 'mp3');

  const filter = stats
    ? `loudnorm=I=${targetLufs}:TP=${truePeakDb}:LRA=${lraLu}:measured_I=${stats.inputI}:measured_TP=${stats.inputTp}:measured_LRA=${stats.inputLra}:measured_thresh=${stats.inputThresh}:offset=${stats.targetOffset}:linear=true:print_format=summary`
    : `loudnorm=I=${targetLufs}:TP=${truePeakDb}:LRA=${lraLu}`;

  const codecArgs =
    format === 'wav' ? ['-c:a', 'pcm_s16le'] : ['-c:a', 'libmp3lame', '-b:a', audioBitrate];

  return [
    '-hide_banner',
    '-y',
    '-i',
    inputPath,
    '-af',
    filter,
    '-ar',
    String(sampleRate),
    '-ac',
    '1',
    ...codecArgs,
    outputPath,
  ];
}

export async function normalizeAudioLoudness(
  inputBuffer: Buffer,
  inputFormat: TtsAudioFormat,
  outputPath: string,
  options: LoudnessNormalizeOptions = {},
): Promise<LoudnessNormalizeResult> {
  const ffmpegBin = options.ffmpegPath?.trim() || 'ffmpeg';
  const targetLufs = options.targetLufs ?? TARGET_LOUDNESS_LUFS;
  const truePeakDb = options.truePeakDb ?? TARGET_TRUE_PEAK_DB;
  const lraLu = options.lraLu ?? TARGET_LRA_LU;
  const runCommand = options.runCommand ?? defaultRunCommand;
  const resolvedOut = path.resolve(outputPath);
  const outputFormat: TtsAudioFormat = resolvedOut.toLowerCase().endsWith('.wav') ? 'wav' : 'mp3';

  await mkdir(path.dirname(resolvedOut), { recursive: true });

  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'social-autopilot-ffmpeg-'));
  const tmpInput = path.join(tmpDir, `raw.${inputFormat}`);

  try {
    await writeFile(tmpInput, inputBuffer);

    let pass1Stderr = '';
    try {
      const pass1 = await runCommand(
        ffmpegBin,
        buildLoudnormPass1Args(tmpInput, targetLufs, truePeakDb, lraLu),
        { timeoutMs: 60_000 },
      );
      pass1Stderr = pass1.stderr;
    } catch (error) {
      const msg = redactErrorMessage(error);
      if (/ENOENT/i.test(msg)) {
        throw new Error(
          `ffmpeg binary "${ffmpegBin}" not found on PATH. Install ffmpeg (Ubuntu/CI: "sudo apt-get install -y ffmpeg", Windows: "winget install Gyan.FFmpeg", macOS: "brew install ffmpeg") or set FFMPEG_PATH.`,
        );
      }
      throw new Error(`ffmpeg loudness analysis (pass 1) failed: ${msg}`);
    }

    const stats = parseLoudnormStats(pass1Stderr);
    const measuredDurationMs = parseFfmpegDurationMs(pass1Stderr) ?? undefined;

    try {
      await runCommand(
        ffmpegBin,
        buildLoudnormPass2Args(tmpInput, resolvedOut, stats, {
          targetLufs,
          truePeakDb,
          lraLu,
          audioBitrate: options.audioBitrate,
          sampleRate: options.sampleRate,
          outputFormat,
        }),
        { timeoutMs: 60_000 },
      );
    } catch (error) {
      throw new Error(`ffmpeg loudness normalization (pass 2) failed: ${redactErrorMessage(error)}`);
    }

    return {
      outputPath: resolvedOut,
      outputFormat,
      targetLufs,
      twoPass: stats !== null,
      measuredInputI: stats?.inputI,
      durationMs: measuredDurationMs,
    };
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
}

// ============================================================================
// Audio Sanity Checks, Retryable Error Classification & Hash-Based Voice Cache
// ============================================================================

const defaultSleep: SleepFn = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const EDGE_VOICE_LOCALE_RE = /^[a-z]{2,3}-[A-Z]{2}-/;

/**
 * Classifies whether a TTS failure should be retried with exponential backoff
 * before falling back to the next provider (429 quota, 5xx, timeouts, network,
 * empty or too-short audio).
 */
export function isRetryableTtsError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error);
  // Script guard / invalid input / missing binary / auth errors fail fast (no pointless retry)
  if (/Refusing to send Roman Urdu|must not be empty|Invalid VOICE_|not found on PATH|not found at/i.test(msg)) {
    return false;
  }
  if (/\bHTTP\s*40[0134]\b/i.test(msg)) {
    return false;
  }
  return (
    /\bHTTP\s*(?:429|5\d\d)\b/i.test(msg) ||
    /quota|rate.?limit|resource.?exhausted|too many requests|service unavailable|bad gateway|gateway timeout/i.test(
      msg,
    ) ||
    /timeout|timed out|AbortError|TimeoutError|ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENOTFOUND|network error|fetch failed|socket/i.test(
      msg,
    ) ||
    /empty\s+(?:audio|WAV)|too[- ]short|no audio data/i.test(msg)
  );
}

/**
 * Computes the minimum plausible audio duration (ms) for a spoken text string
 * to catch truncated, empty, or corrupted TTS responses before accepting them.
 */
export function computeMinPlausibleDurationMs(spokenText: string): number {
  const words = tokenizeSpokenWords(spokenText).length;
  if (words <= 1) return 200;
  if (words < 5) return 350;
  return Math.max(1_000, Math.round(words * 110));
}

export function validateSynthesizedAudio(result: TtsSynthesizeResult, spokenText: string): void {
  if (!result.audio || result.audio.byteLength === 0) {
    throw new Error(`${result.provider} returned empty audio buffer.`);
  }
  if (result.format === 'wav' && result.audio.byteLength <= 44) {
    throw new Error(`${result.provider} returned empty WAV payload (${result.audio.byteLength} bytes).`);
  }
  const minMs = computeMinPlausibleDurationMs(spokenText);
  if (!Number.isFinite(result.durationMs) || result.durationMs < minMs) {
    const words = tokenizeSpokenWords(spokenText).length;
    throw new Error(
      `${result.provider} returned too-short audio (${result.durationMs}ms < minimum ${minMs}ms for ${words} spoken words).`,
    );
  }
}

/**
 * Resolves the appropriate voice identifier for each provider in a multi-provider chain
 * so an Edge voice (e.g. `ur-PK-AsadNeural`) is not accidentally sent to Gemini TTS
 * and a Gemini voice (e.g. `Charon`) is not accidentally sent to Edge TTS.
 */
export function resolveVoiceForProvider(
  providerName: string,
  language: VoiceLanguage,
  options: {
    voice?: string;
    edgeOptions?: EdgeTtsProviderOptions;
    piperOptions?: PiperTtsProviderOptions;
    geminiOptions?: GeminiTtsProviderOptions;
  } = {},
): string {
  const explicit = options.voice?.trim() || undefined;
  if (providerName === 'gemini-tts') {
    const model = options.geminiOptions?.model?.trim() || DEFAULT_GEMINI_TTS_MODEL;
    const explicitGeminiVoice =
      options.geminiOptions?.voice?.trim() ||
      (explicit && !EDGE_VOICE_LOCALE_RE.test(explicit) && !explicit.endsWith('.onnx')
        ? explicit
        : undefined) ||
      DEFAULT_GEMINI_TTS_VOICE;
    return `${model}:${explicitGeminiVoice}`;
  }
  if (providerName === 'edge-tts') {
    const edgeVoice =
      options.edgeOptions?.voiceOverride?.trim() ||
      (explicit && EDGE_VOICE_LOCALE_RE.test(explicit) ? explicit : undefined) ||
      (language === 'en'
        ? options.edgeOptions?.defaultVoiceEn?.trim() || DEFAULT_EDGE_VOICES.en.voice
        : options.edgeOptions?.defaultVoiceUr?.trim() || DEFAULT_EDGE_VOICES.ur.voice);
    return edgeVoice;
  }
  if (providerName === 'piper') {
    const p = new PiperTtsProvider(options.piperOptions);
    const resolved = p.resolveModelPath(
      language,
      explicit && explicit.endsWith('.onnx') ? explicit : undefined,
    );
    return resolved ? path.basename(resolved) : 'piper';
  }
  return explicit || providerName;
}

export function computeScriptHash(spokenText: string): string {
  return createHash('sha256')
    .update(spokenText.trim().replace(/\s+/g, ' '), 'utf8')
    .digest('hex')
    .slice(0, 24);
}

/**
 * Deterministic SHA-256 cache key of (spoken text + provider + voice + rate + pitch).
 */
export function computeVoiceCacheKey(params: {
  spokenText: string;
  provider: string;
  voice: string;
  rate: string;
  pitch: string;
}): string {
  const canonical = JSON.stringify({
    spokenText: params.spokenText.trim(),
    provider: params.provider.trim(),
    voice: params.voice.trim(),
    rate: params.rate.trim(),
    pitch: params.pitch.trim(),
  });
  return createHash('sha256').update(canonical, 'utf8').digest('hex').slice(0, 24);
}

export interface VoiceCacheEntry {
  cacheKey: string;
  scriptHash: string;
  provider: string;
  voice: string;
  language: VoiceLanguage;
  rate: string;
  pitch: string;
  format: TtsAudioFormat;
  audioFile: string;
  durationMs: number;
  words: WordTimestamp[];
  rawProviderWordCount?: number;
  timingSource: 'provider' | 'estimated';
  timingNote?: string;
  createdAt: string;
}

export interface GeminiScriptLedgerEntry {
  scriptHash: string;
  calledAt: string;
  status: 'ok' | 'failed';
  cacheKey?: string;
  voice?: string;
  error?: string;
}

export interface VoiceCacheIndex {
  version: 1;
  entries: Record<string, VoiceCacheEntry>;
  geminiScriptLedger: Record<string, GeminiScriptLedgerEntry>;
}

const VOICE_CACHE_INDEX_FILE = 'voice-cache.json';
const VOICE_CACHE_SUBDIR = 'cache';

export async function loadVoiceCacheIndex(repoMediaDir: string): Promise<VoiceCacheIndex> {
  const indexPath = path.join(repoMediaDir, VOICE_CACHE_INDEX_FILE);
  try {
    const raw = await readFile(indexPath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<VoiceCacheIndex>;
    if (parsed && parsed.version === 1) {
      return {
        version: 1,
        entries: parsed.entries && typeof parsed.entries === 'object' ? parsed.entries : {},
        geminiScriptLedger:
          parsed.geminiScriptLedger && typeof parsed.geminiScriptLedger === 'object'
            ? parsed.geminiScriptLedger
            : {},
      };
    }
  } catch {
    // No cache yet or unreadable
  }
  return { version: 1, entries: {}, geminiScriptLedger: {} };
}

export async function saveVoiceCacheIndex(
  repoMediaDir: string,
  index: VoiceCacheIndex,
): Promise<void> {
  await mkdir(repoMediaDir, { recursive: true });
  const indexPath = path.join(repoMediaDir, VOICE_CACHE_INDEX_FILE);
  await writeFile(indexPath, `${JSON.stringify(index, null, 2)}\n`, 'utf8');
}

async function tryReadCachedSynthesis(
  repoMediaDir: string,
  entry: VoiceCacheEntry | undefined,
): Promise<TtsSynthesizeResult | null> {
  if (!entry) return null;
  const audioPath = path.join(repoMediaDir, entry.audioFile);
  try {
    const audio = await readFile(audioPath);
    if (audio.byteLength === 0) return null;
    return {
      audio,
      format: entry.format,
      provider: entry.provider,
      voice: entry.voice,
      language: entry.language,
      durationMs: entry.durationMs,
      words: entry.words,
      rawProviderWordCount: entry.rawProviderWordCount,
      timingSource: entry.timingSource,
      timingNote: entry.timingNote,
    };
  } catch {
    return null;
  }
}

async function persistCachedSynthesis(
  repoMediaDir: string,
  index: VoiceCacheIndex,
  cacheKey: string,
  scriptHash: string,
  rate: string,
  pitch: string,
  result: TtsSynthesizeResult,
): Promise<void> {
  const cacheDir = path.join(repoMediaDir, VOICE_CACHE_SUBDIR);
  await mkdir(cacheDir, { recursive: true });
  const audioFile = path.posix.join(VOICE_CACHE_SUBDIR, `${cacheKey}.${result.format}`);
  await writeFile(path.join(repoMediaDir, audioFile), result.audio);

  index.entries[cacheKey] = {
    cacheKey,
    scriptHash,
    provider: result.provider,
    voice: result.voice,
    language: result.language,
    rate,
    pitch,
    format: result.format,
    audioFile,
    durationMs: result.durationMs,
    words: result.words,
    rawProviderWordCount: result.rawProviderWordCount,
    timingSource: result.timingSource,
    timingNote: result.timingNote,
    createdAt: new Date().toISOString(),
  };

  if (result.provider === 'gemini-tts') {
    index.geminiScriptLedger[scriptHash] = {
      scriptHash,
      calledAt: new Date().toISOString(),
      status: 'ok',
      cacheKey,
      voice: result.voice,
    };
  }

  await saveVoiceCacheIndex(repoMediaDir, index);
}

// ============================================================================
// High-Level Pluggable Synthesis & Repo Voiceover Pipeline
// ============================================================================

export interface SynthesizeVoiceoverOptions {
  language: VoiceLanguage;
  voice?: string;
  rate?: string;
  pitch?: string;
  format?: TtsAudioFormat;
  providerMode?: VoiceProviderMode;
  providers?: readonly TtsProvider[];
  edgeOptions?: EdgeTtsProviderOptions;
  piperOptions?: PiperTtsProviderOptions;
  geminiOptions?: GeminiTtsProviderOptions;
  retryAttempts?: number;
  retryBaseDelayMs?: number;
  sleepFn?: SleepFn;
  /** Optional hook called before invoking a provider (can short-circuit via cache or quota guard) */
  beforeProvider?: (provider: TtsProvider) => Promise<
    | { action: 'proceed' }
    | { action: 'cache-hit'; result: TtsSynthesizeResult }
    | { action: 'skip'; reason: string }
  >;
  /** Optional hook called after a provider fails all retry attempts */
  onProviderFailed?: (provider: TtsProvider, redactedReason: string) => Promise<void> | void;
  onInfo?: (message: string) => void;
  onWarning?: (message: string) => void;
}

export interface SynthesizeVoiceoverWithMetaResult extends TtsSynthesizeResult {
  cacheHit?: boolean;
  fallbackFrom?: string[];
}

export function createDefaultProviders(
  options: {
    language?: VoiceLanguage;
    providerMode?: VoiceProviderMode;
    edgeOptions?: EdgeTtsProviderOptions;
    piperOptions?: PiperTtsProviderOptions;
    geminiOptions?: GeminiTtsProviderOptions;
  } = {},
): TtsProvider[] {
  const mode = options.providerMode ?? 'auto';
  const language = options.language ?? 'en';
  const edge = new EdgeTtsProvider(options.edgeOptions);
  const piper = new PiperTtsProvider(options.piperOptions);
  const gemini = new GeminiTtsProvider(options.geminiOptions);

  if (mode === 'edge-tts') return [edge];
  if (mode === 'piper') return [piper];
  if (mode === 'gemini-tts') return [gemini];

  // Auto chain: Urdu uses Gemini TTS primary -> Edge TTS (ur-PK-AsadNeural) -> Piper.
  // English path stays strictly on Edge TTS -> Piper.
  if (isUrduVoiceLanguage(language)) {
    return [gemini, edge, piper];
  }
  return [edge, piper];
}

export async function synthesizeVoiceover(
  text: string,
  options: SynthesizeVoiceoverOptions,
): Promise<SynthesizeVoiceoverWithMetaResult> {
  const providers =
    options.providers && options.providers.length > 0
      ? [...options.providers]
      : createDefaultProviders({
          language: options.language,
          providerMode: options.providerMode,
          edgeOptions: options.edgeOptions,
          piperOptions: options.piperOptions,
          geminiOptions: options.geminiOptions,
        });

  const maxRetries = Math.max(0, options.retryAttempts ?? DEFAULT_TTS_RETRY_ATTEMPTS);
  const baseDelayMs = Math.max(0, options.retryBaseDelayMs ?? DEFAULT_TTS_RETRY_BASE_DELAY_MS);
  const sleepFn = options.sleepFn ?? defaultSleep;

  const failures: string[] = [];
  const failedProviders: string[] = [];

  for (let pIdx = 0; pIdx < providers.length; pIdx += 1) {
    const provider = providers[pIdx]!;
    const nextProvider = providers[pIdx + 1];

    // Check optional cache / per-repo quota guard hook before hitting provider
    if (options.beforeProvider) {
      const decision = await options.beforeProvider(provider);
      if (decision.action === 'cache-hit') {
        options.onInfo?.(
          `TTS cache hit: ${decision.result.provider} (${decision.result.voice}) — skipped network synthesis.`,
        );
        return {
          ...decision.result,
          cacheHit: true,
          ...(failedProviders.length > 0 ? { fallbackFrom: [...failedProviders] } : {}),
        };
      }
      if (decision.action === 'skip') {
        failures.push(`${provider.name}: ${decision.reason}`);
        failedProviders.push(provider.name);
        options.onWarning?.(`Skipping TTS provider "${provider.name}": ${decision.reason}`);
        continue;
      }
    }

    let available = false;
    try {
      available = await provider.isAvailable(options.language);
    } catch {
      available = false;
    }

    if (!available) {
      const reason = `${provider.name}: unavailable in current environment`;
      failures.push(reason);
      failedProviders.push(provider.name);
      options.onWarning?.(
        `Skipping TTS provider "${provider.name}" (not available)${nextProvider ? `; trying "${nextProvider.name}"` : ''}.`,
      );
      continue;
    }

    // Pass provider-appropriate voice override (never send Edge voice to Gemini or vice versa)
    const providerVoiceArg =
      provider.name === 'gemini-tts'
        ? options.geminiOptions?.voice ||
          (options.voice &&
          !EDGE_VOICE_LOCALE_RE.test(options.voice) &&
          !options.voice.endsWith('.onnx')
            ? options.voice
            : undefined)
        : provider.name === 'edge-tts'
          ? options.edgeOptions?.voiceOverride ||
            (options.voice && EDGE_VOICE_LOCALE_RE.test(options.voice) ? options.voice : undefined)
          : options.voice;

    let lastErrorReason = '';
    const totalAttempts = maxRetries + 1;

    for (let attempt = 1; attempt <= totalAttempts; attempt += 1) {
      try {
        const result = await provider.synthesize({
          text,
          language: options.language,
          voice: providerVoiceArg,
          rate: options.rate,
          pitch: options.pitch,
          format: options.format,
        });

        validateSynthesizedAudio(result, text);

        if (failedProviders.length > 0) {
          options.onInfo?.(
            `TTS provider used: ${result.provider} (${result.voice}) [fallback after ${failedProviders.join(' -> ')}].`,
          );
        } else {
          options.onInfo?.(`TTS provider used: ${result.provider} (${result.voice}).`);
        }

        return {
          ...result,
          cacheHit: false,
          ...(failedProviders.length > 0 ? { fallbackFrom: [...failedProviders] } : {}),
        };
      } catch (error) {
        lastErrorReason = redactErrorMessage(error);
        const retryable = isRetryableTtsError(error);
        if (retryable && attempt < totalAttempts) {
          const delayMs = baseDelayMs * 2 ** (attempt - 1);
          options.onWarning?.(
            `TTS provider "${provider.name}" attempt ${attempt}/${totalAttempts} failed (${lastErrorReason}); retrying in ${delayMs}ms.`,
          );
          if (delayMs > 0) {
            await sleepFn(delayMs);
          }
          continue;
        }
        break;
      }
    }

    const reason = `${provider.name}: ${lastErrorReason}`;
    failures.push(reason);
    failedProviders.push(provider.name);
    await options.onProviderFailed?.(provider, lastErrorReason);
    options.onWarning?.(
      `TTS provider "${provider.name}" failed (${lastErrorReason})${nextProvider ? `; falling back to "${nextProvider.name}"` : ''}.`,
    );
  }

  throw new Error(`All configured TTS providers failed:\n- ${failures.join('\n- ')}`);
}

export const DEFAULT_MAX_TTS_CALLS_PER_RUN = 4;
export const DEFAULT_MAX_GEMINI_TTS_CALLS_PER_RUN = 1;

/**
 * Per-run TTS call budget guard shared across sequential multi-language renders.
 * Cache hits never consume budget; only non-cached provider calls increment counters.
 */
export class TtsCallBudget {
  readonly maxTotalCalls: number;
  readonly maxGeminiCalls: number;
  totalCalls = 0;
  geminiCalls = 0;

  constructor(options: { maxTotalCalls?: number; maxGeminiCalls?: number } = {}) {
    this.maxTotalCalls = Math.max(1, Math.floor(options.maxTotalCalls ?? DEFAULT_MAX_TTS_CALLS_PER_RUN));
    this.maxGeminiCalls = Math.max(
      1,
      Math.floor(options.maxGeminiCalls ?? DEFAULT_MAX_GEMINI_TTS_CALLS_PER_RUN),
    );
  }

  checkAndConsume(providerName: string): { allowed: true } | { allowed: false; reason: string } {
    if (this.totalCalls >= this.maxTotalCalls) {
      return {
        allowed: false,
        reason: `Per-run TTS call cap reached (${this.totalCalls}/${this.maxTotalCalls} calls).`,
      };
    }
    if (providerName === 'gemini-tts' && this.geminiCalls >= this.maxGeminiCalls) {
      return {
        allowed: false,
        reason: `Per-run Gemini TTS call cap reached (${this.geminiCalls}/${this.maxGeminiCalls} calls).`,
      };
    }
    this.totalCalls += 1;
    if (providerName === 'gemini-tts') {
      this.geminiCalls += 1;
    }
    return { allowed: true };
  }
}

export interface RepoVoiceoverMetadata {
  version: 1;
  repoName: string;
  variantSubdir?: string;
  generatedAt: string;
  audioPath: string;
  srtPath: string;
  provider: string;
  voice: string;
  language: VoiceLanguage;
  rate: string;
  pitch: string;
  loudnessLufs: number;
  twoPassLoudnorm: boolean;
  durationMs: number;
  timingSource: TimingSource;
  timingNote?: string;
  cacheHit?: boolean;
  cacheKey?: string;
  fallbackFrom?: string[];
  speechSegmentCount?: number;
  /** Spoken text actually sent to TTS after pronunciation.json & sentence-pause preparation */
  ttsSpokenText: string;
  script: NarrationScript;
  timedShots: TimedNarrationShot[];
  /** Caption word timings (Roman Urdu for `ur`/`roman-ur`, English for `en`) */
  words: WordTimestamp[];
  /** Urdu-script word timings aligned to the same timed shots (for RTL Urdu burned-in captions) */
  urduCaptionWords?: WordTimestamp[];
  /** Provider spoken-word boundaries (Urdu script for `ur`/`roman-ur`) */
  spokenWords?: WordTimestamp[];
}

export interface GenerateRepoVoiceoverOptions {
  mediaDir?: string;
  /** Optional language variant subdirectory under media/<repo>/ (e.g. "en" or "ur") */
  variantSubdir?: string;
  /** Optional per-run TTS call budget guard (cache hits do not consume budget) */
  ttsBudget?: TtsCallBudget;
  dryRun?: boolean;
  voice?: string;
  rate?: string;
  pitch?: string;
  format?: TtsAudioFormat;
  providerMode?: VoiceProviderMode;
  providers?: readonly TtsProvider[];
  edgeOptions?: EdgeTtsProviderOptions;
  piperOptions?: PiperTtsProviderOptions;
  geminiOptions?: GeminiTtsProviderOptions;
  pronunciationPath?: string;
  pronunciationDictionary?: PronunciationDictionary;
  captionAlign?: CaptionAlignMode;
  whisperOptions?: Partial<Omit<WhisperAlignOptions, 'language' | 'runCommand'>>;
  retryAttempts?: number;
  retryBaseDelayMs?: number;
  sleepFn?: SleepFn;
  disableCache?: boolean;
  ffmpegPath?: string;
  runCommand?: CommandRunner;
  onInfo?: (message: string) => void;
  onWarning?: (message: string) => void;
}

export interface GenerateRepoVoiceoverResult {
  dryRun: boolean;
  audioPath: string;
  metadataPath: string;
  srtPath: string;
  metadata: RepoVoiceoverMetadata;
}

export async function generateRepoVoiceover(
  repoName: string,
  script: NarrationScript,
  options: GenerateRepoVoiceoverOptions = {},
): Promise<GenerateRepoVoiceoverResult> {
  const slug = sanitizeRepoSlug(repoName);
  const mediaRoot = path.resolve(options.mediaDir ?? DEFAULT_MEDIA_DIR);
  const variantSubdir = options.variantSubdir?.trim()
    ? sanitizeRepoSlug(options.variantSubdir)
    : undefined;
  const outDir = variantSubdir ? path.join(mediaRoot, slug, variantSubdir) : path.join(mediaRoot, slug);
  const ext: TtsAudioFormat = options.format ?? 'mp3';
  const audioPath = path.join(outDir, `voice.${ext}`);
  const metadataPath = path.join(outDir, 'voice.json');
  const srtPath = path.join(outDir, 'captions.srt');

  const rate = normalizeVoiceRate(options.rate, script.language);
  const pitch = normalizeVoicePitch(options.pitch, script.language);
  const captionAlign: CaptionAlignMode = options.captionAlign ?? 'silencedetect';
  const dictionary =
    options.pronunciationDictionary ??
    (await loadPronunciationDictionary(options.pronunciationPath ?? DEFAULT_PRONUNCIATION_PATH));

  const rawSpoken = script.spokenScript || script.fullScript;
  const captionText = script.captionScript || script.fullScript;
  const ttsSpokenText = prepareSpokenTextForTts(rawSpoken, script.language, dictionary);
  const separateCaptions = isUrduVoiceLanguage(script.language) && rawSpoken !== captionText;
  const scriptHash = computeScriptHash(ttsSpokenText);

  const edgeOptions: EdgeTtsProviderOptions = { ...options.edgeOptions, rate, pitch };
  const piperOptions: PiperTtsProviderOptions = { ...options.piperOptions, rate };
  const geminiOptions: GeminiTtsProviderOptions = { ...options.geminiOptions, rate };

  const providerChain =
    options.providers && options.providers.length > 0
      ? [...options.providers]
      : createDefaultProviders({
          language: script.language,
          providerMode: options.providerMode,
          edgeOptions,
          piperOptions,
          geminiOptions,
        });

  if (options.dryRun) {
    const estimatedDurationMs = Math.round(script.estimatedDurationSec * 1000);
    const spokenWords = estimateWordTimestamps(ttsSpokenText, estimatedDurationMs);
    const timedShots = alignShotTimings(script.shots, spokenWords, estimatedDurationMs);
    const captionWords = separateCaptions
      ? buildCaptionWordsFromTimedShots(timedShots)
      : estimateWordTimestamps(captionText, estimatedDurationMs);
    const urduCaptionWords = isUrduVoiceLanguage(script.language)
      ? buildUrduCaptionWordsFromTimedShots(timedShots)
      : undefined;
    const plannedProvider = providerChain[0]?.name ?? 'edge-tts';
    const plannedVoice = resolveVoiceForProvider(plannedProvider, script.language, {
      voice: options.voice,
      edgeOptions,
      piperOptions,
      geminiOptions,
    });
    const plannedCacheKey = computeVoiceCacheKey({
      spokenText: ttsSpokenText,
      provider: plannedProvider,
      voice: plannedVoice,
      rate,
      pitch,
    });

    const metadata: RepoVoiceoverMetadata = {
      version: 1,
      repoName: slug,
      ...(variantSubdir ? { variantSubdir } : {}),
      generatedAt: new Date().toISOString(),
      audioPath,
      srtPath,
      provider: plannedProvider,
      voice: plannedVoice,
      language: script.language,
      rate,
      pitch,
      loudnessLufs: TARGET_LOUDNESS_LUFS,
      twoPassLoudnorm: true,
      durationMs: estimatedDurationMs,
      timingSource: 'estimated',
      timingNote:
        'DRY_RUN=true: audio synthesis, cache writes, and ffmpeg normalization/silencedetect were skipped; timings are estimated.',
      cacheHit: false,
      cacheKey: plannedCacheKey,
      ttsSpokenText,
      script,
      timedShots,
      words: captionWords,
      ...(urduCaptionWords && urduCaptionWords.length > 0 ? { urduCaptionWords } : {}),
      ...(separateCaptions ? { spokenWords } : {}),
    };

    return {
      dryRun: true,
      audioPath,
      metadataPath,
      srtPath,
      metadata,
    };
  }

  const cacheEnabled = !options.disableCache;
  const cacheIndex = cacheEnabled ? await loadVoiceCacheIndex(outDir) : null;
  const ttsBudget = options.ttsBudget;

  const synth = await synthesizeVoiceover(ttsSpokenText, {
    language: script.language,
    voice: options.voice,
    rate,
    pitch,
    format: ext,
    providerMode: options.providerMode,
    providers: providerChain,
    edgeOptions,
    piperOptions,
    geminiOptions,
    retryAttempts: options.retryAttempts,
    retryBaseDelayMs: options.retryBaseDelayMs,
    sleepFn: options.sleepFn,
    onInfo: options.onInfo,
    onWarning: options.onWarning,
    beforeProvider:
      cacheIndex || ttsBudget
        ? async (provider) => {
            if (cacheIndex) {
              const expectedVoice = resolveVoiceForProvider(provider.name, script.language, {
                voice: options.voice,
                edgeOptions,
                piperOptions,
                geminiOptions,
              });
              const key = computeVoiceCacheKey({
                spokenText: ttsSpokenText,
                provider: provider.name,
                voice: expectedVoice,
                rate,
                pitch,
              });

              // 1. Exact hash hit for (spokenText + provider + voice + rate + pitch)
              const exactHit = await tryReadCachedSynthesis(outDir, cacheIndex.entries[key]);
              if (exactHit) {
                return { action: 'cache-hit', result: exactHit };
              }

              // 2. Per-repo single-call guard for Gemini TTS: never call Gemini >1 time per repo per script
              if (provider.name === 'gemini-tts') {
                const ledger = cacheIndex.geminiScriptLedger[scriptHash];
                if (ledger) {
                  if (ledger.cacheKey) {
                    const scriptHit = await tryReadCachedSynthesis(
                      outDir,
                      cacheIndex.entries[ledger.cacheKey],
                    );
                    if (scriptHit) {
                      options.onInfo?.(
                        `Reusing cached Gemini TTS audio for repo "${slug}" script ${scriptHash} (quota guard: at most 1 Gemini call per repo per script).`,
                      );
                      return { action: 'cache-hit', result: scriptHit };
                    }
                  }
                  return {
                    action: 'skip',
                    reason: `Gemini TTS was already attempted for repo "${slug}" script ${scriptHash} (status=${ledger.status}); skipping duplicate Gemini call to protect quota.`,
                  };
                }
              }
            }

            // 3. Per-run TTS call cap (only checked on cache miss before real synthesis)
            if (ttsBudget) {
              const check = ttsBudget.checkAndConsume(provider.name);
              if (!check.allowed) {
                return { action: 'skip', reason: check.reason };
              }
            }

            return { action: 'proceed' };
          }
        : undefined,
    onProviderFailed: cacheIndex
      ? async (provider, redactedReason) => {
          if (provider.name === 'gemini-tts') {
            cacheIndex.geminiScriptLedger[scriptHash] = {
              scriptHash,
              calledAt: new Date().toISOString(),
              status: 'failed',
              error: redactedReason,
            };
            await saveVoiceCacheIndex(outDir, cacheIndex);
          }
        }
      : undefined,
  });

  const finalCacheKey = computeVoiceCacheKey({
    spokenText: ttsSpokenText,
    provider: synth.provider,
    voice: synth.voice,
    rate,
    pitch,
  });

  if (cacheIndex && !synth.cacheHit) {
    await persistCachedSynthesis(outDir, cacheIndex, finalCacheKey, scriptHash, rate, pitch, synth);
  }

  const normalized = await normalizeAudioLoudness(synth.audio, synth.format, audioPath, {
    ffmpegPath: options.ffmpegPath,
    targetLufs: TARGET_LOUDNESS_LUFS,
    truePeakDb: TARGET_TRUE_PEAK_DB,
    lraLu: TARGET_LRA_LU,
    runCommand: options.runCommand,
  });

  const finalDurationMs = normalized.durationMs ?? synth.durationMs;
  const runCommand = options.runCommand ?? defaultRunCommand;

  let timingSource: TimingSource = synth.timingSource;
  let timingNote: string | undefined = synth.timingNote;
  let spokenWords: WordTimestamp[] =
    synth.timingSource === 'estimated' &&
    normalized.durationMs &&
    normalized.durationMs !== synth.durationMs
      ? estimateWordTimestamps(ttsSpokenText, finalDurationMs)
      : synth.words;
  let timedShots: TimedNarrationShot[] = alignShotTimings(script.shots, spokenWords, finalDurationMs);
  let captionWords: WordTimestamp[] = separateCaptions
    ? buildCaptionWordsFromTimedShots(timedShots)
    : spokenWords;
  let speechSegmentCount: number | undefined;

  // When the TTS provider did not return real word boundaries (e.g. Gemini TTS or Piper),
  // improve caption sync using Whisper (if CAPTION_ALIGN=whisper) or ffmpeg silencedetect (default).
  if (synth.timingSource !== 'provider') {
    let alignedByWhisper = false;

    if (captionAlign === 'whisper') {
      try {
        const whisperRes = await alignAudioWithWhisper(normalized.outputPath, {
          language: script.language,
          whisperBin: options.whisperOptions?.whisperBin,
          whisperModelPath: options.whisperOptions?.whisperModelPath,
          pythonBin: options.whisperOptions?.pythonBin,
          fasterWhisperModel: options.whisperOptions?.fasterWhisperModel,
          runCommand,
        });
        const projected = projectWhisperWordsToShots(
          script.shots,
          whisperRes.words,
          finalDurationMs,
        );
        if (projected.words.length > 0) {
          spokenWords = whisperRes.words;
          timedShots = projected.timedShots;
          captionWords = projected.words;
          timingSource = 'whisper';
          timingNote = `Aligned ${captionWords.length} caption words via ${whisperRes.engine} (${whisperRes.words.length} detected spoken words).`;
          alignedByWhisper = true;
          options.onInfo?.(timingNote);
        }
      } catch (error) {
        options.onWarning?.(
          `Whisper alignment unavailable (${redactErrorMessage(error)}); falling back to ffmpeg silencedetect.`,
        );
      }
    }

    if (!alignedByWhisper && captionAlign !== 'estimated') {
      try {
        const detected = await detectSpeechSegments(normalized.outputPath, {
          ffmpegPath: options.ffmpegPath,
          totalDurationMs: finalDurationMs,
          runCommand,
        });
        speechSegmentCount = detected.speechSegments.length;
        if (detected.speechSegments.length > 0) {
          const anchored = anchorCaptionsToSpeechSegments(
            script.shots,
            detected.speechSegments,
            detected.durationMs ?? finalDurationMs,
          );
          if (anchored.words.length > 0) {
            timedShots = anchored.timedShots;
            captionWords = anchored.words;
            timingSource = 'silencedetect';
            timingNote = `Anchored ${anchored.unitRanges.length} caption sentence blocks to ${detected.speechSegments.length} ffmpeg silencedetect speech segments (${detected.silences.length} silences detected) and distributed words by character weight.`;
            options.onInfo?.(timingNote);
          }
        }
      } catch (error) {
        options.onWarning?.(
          `ffmpeg silencedetect alignment skipped (${redactErrorMessage(error)}); keeping estimated timings.`,
        );
      }
    }
  }

  const urduCaptionWords = isUrduVoiceLanguage(script.language)
    ? buildUrduCaptionWordsFromTimedShots(timedShots)
    : undefined;

  const metadata: RepoVoiceoverMetadata = {
    version: 1,
    repoName: slug,
    ...(variantSubdir ? { variantSubdir } : {}),
    generatedAt: new Date().toISOString(),
    audioPath: normalized.outputPath,
    srtPath,
    provider: synth.provider,
    voice: synth.voice,
    language: synth.language,
    rate,
    pitch,
    loudnessLufs: normalized.targetLufs,
    twoPassLoudnorm: normalized.twoPass,
    durationMs: finalDurationMs,
    timingSource,
    timingNote,
    cacheHit: Boolean(synth.cacheHit),
    cacheKey: finalCacheKey,
    ...(synth.fallbackFrom && synth.fallbackFrom.length > 0
      ? { fallbackFrom: synth.fallbackFrom }
      : {}),
    ...(speechSegmentCount !== undefined ? { speechSegmentCount } : {}),
    ttsSpokenText,
    script,
    timedShots,
    words: captionWords,
    ...(urduCaptionWords && urduCaptionWords.length > 0 ? { urduCaptionWords } : {}),
    ...(separateCaptions ? { spokenWords } : {}),
  };

  await mkdir(outDir, { recursive: true });
  await writeFile(metadataPath, `${JSON.stringify(metadata, null, 2)}\n`, 'utf8');
  await writeFile(srtPath, formatSrtFromWords(captionWords), 'utf8');

  return {
    dryRun: false,
    audioPath: normalized.outputPath,
    metadataPath,
    srtPath,
    metadata,
  };
}

export async function runVoiceSyncCheck(options: {
  audioPath: string;
  srtPath: string;
  thresholdMs?: number;
  noiseDb?: number;
  minSilenceSec?: number;
  ffmpegPath?: string;
  runCommand?: CommandRunner;
}): Promise<CaptionSyncReport> {
  const srtRaw = await readFile(options.srtPath, 'utf8');
  const cues = parseSrtCues(srtRaw);
  const runCommand = options.runCommand ?? defaultRunCommand;
  const detected = await detectSpeechSegments(options.audioPath, {
    ffmpegPath: options.ffmpegPath,
    noiseDb: options.noiseDb,
    minSilenceSec: options.minSilenceSec,
    runCommand,
  });

  const maxCueEnd = cues.reduce((m, c) => Math.max(m, c.endMs), 0);
  const totalDurationMs = detected.durationMs ?? maxCueEnd;

  return evaluateCaptionSync(cues, detected.speechSegments, {
    audioPath: options.audioPath,
    srtPath: options.srtPath,
    totalDurationMs,
    silenceIntervalCount: detected.silences.length,
    thresholdMs: options.thresholdMs ?? CAPTION_DRIFT_THRESHOLD_MS,
  });
}

// ============================================================================
// Urdu Voice Comparison Runner (`npm run voice:compare -- <repo>`)
// ============================================================================

export interface VoiceCompareEntry {
  id: string;
  provider: string;
  voice: string;
  status: 'ok' | 'skipped' | 'failed';
  filePath?: string;
  bytes?: number;
  durationMs?: number;
  expectedWords: number;
  providerWordBoundaries: number;
  wordBoundaryCoveragePct: number;
  timingSource?: 'provider' | 'estimated';
  rate: string;
  pitch: string;
  note?: string;
  error?: string;
}

export interface CompareUrduVoicesOptions {
  mediaDir?: string;
  rate?: string;
  pitch?: string;
  dryRun?: boolean;
  pronunciationPath?: string;
  pronunciationDictionary?: PronunciationDictionary;
  piperOptions?: PiperTtsProviderOptions;
  geminiOptions?: GeminiTtsProviderOptions;
  /** Optional custom candidate list for tests */
  candidates?: ReadonlyArray<{
    id: string;
    fileName: string;
    provider: TtsProvider;
    voice?: string;
    note?: string;
  }>;
}

export interface CompareUrduVoicesResult {
  repoName: string;
  compareDir: string;
  reportPath: string;
  sampleCaptionText: string;
  sampleSpokenText: string;
  rate: string;
  pitch: string;
  entries: VoiceCompareEntry[];
}

export async function compareUrduVoices(
  repoName: string,
  sampleSpokenUrdu: string,
  sampleCaptionRomanUrdu: string,
  options: CompareUrduVoicesOptions = {},
): Promise<CompareUrduVoicesResult> {
  const slug = sanitizeRepoSlug(repoName);
  const compareDir = path.join(path.resolve(options.mediaDir ?? DEFAULT_MEDIA_DIR), slug, 'compare');
  const reportPath = path.join(compareDir, 'report.json');
  const rate = normalizeVoiceRate(options.rate, 'ur');
  const pitch = normalizeVoicePitch(options.pitch, 'ur');
  const dictionary =
    options.pronunciationDictionary ??
    (await loadPronunciationDictionary(options.pronunciationPath ?? DEFAULT_PRONUNCIATION_PATH));

  const ttsText = prepareSpokenTextForTts(sampleSpokenUrdu, 'ur', dictionary);
  const expectedWords = tokenizeSpokenWords(ttsText).length;

  const candidates: ReadonlyArray<{
    id: string;
    fileName: string;
    provider: TtsProvider;
    voice?: string;
    note?: string;
  }> =
    options.candidates ?? [
      ...URDU_COMPARE_EDGE_VOICES.map((v) => ({
        id: `edge-${v.voice}`,
        fileName: `edge-${v.voice}.mp3`,
        provider: new EdgeTtsProvider({ voiceOverride: v.voice, rate, pitch }),
        voice: v.voice,
      })),
      {
        id: 'piper-ur',
        fileName: 'piper-urdu.wav',
        provider: new PiperTtsProvider({ ...options.piperOptions, rate }),
        note: 'Offline neural TTS (requires local piper binary + PIPER_MODEL_UR .onnx file)',
      },
      {
        id: `gemini-${options.geminiOptions?.voice ?? DEFAULT_GEMINI_TTS_VOICE}`,
        fileName: `gemini-${options.geminiOptions?.voice ?? DEFAULT_GEMINI_TTS_VOICE}.wav`,
        provider: new GeminiTtsProvider({ ...options.geminiOptions, rate }),
        voice: options.geminiOptions?.voice ?? DEFAULT_GEMINI_TTS_VOICE,
        note: 'Google AI Studio Free Tier (Standard free of charge with RPM/RPD caps; Urdu not officially listed in Gemini 3.8 TTS language table)',
      },
    ];

  if (!options.dryRun) {
    await mkdir(compareDir, { recursive: true });
  }

  const entries: VoiceCompareEntry[] = [];

  for (const cand of candidates) {
    const outPath = path.join(compareDir, cand.fileName);

    if (options.dryRun) {
      const available = await cand.provider.isAvailable('ur').catch(() => false);
      entries.push({
        id: cand.id,
        provider: cand.provider.name,
        voice: cand.voice ?? cand.id,
        status: available ? 'ok' : 'skipped',
        filePath: available ? outPath : undefined,
        expectedWords,
        providerWordBoundaries: 0,
        wordBoundaryCoveragePct: 0,
        rate,
        pitch,
        note: available
          ? `DRY_RUN=true: would render to ${outPath}`
          : cand.note ?? `${cand.provider.name} is not configured/installed in this environment`,
      });
      continue;
    }

    const available = await cand.provider.isAvailable('ur').catch(() => false);
    if (!available) {
      entries.push({
        id: cand.id,
        provider: cand.provider.name,
        voice: cand.voice ?? cand.id,
        status: 'skipped',
        expectedWords,
        providerWordBoundaries: 0,
        wordBoundaryCoveragePct: 0,
        rate,
        pitch,
        note: cand.note ?? `${cand.provider.name} is not configured/installed in this environment`,
      });
      continue;
    }

    try {
      const res = await cand.provider.synthesize({
        text: ttsText,
        language: 'ur',
        voice: cand.voice,
        rate,
        pitch,
      });
      const ext = res.format === 'wav' ? '.wav' : '.mp3';
      const finalName = cand.fileName.replace(/\.(?:mp3|wav)$/i, ext);
      const finalPath = path.join(compareDir, finalName);
      await writeFile(finalPath, res.audio);

      const rawCount = res.rawProviderWordCount ?? (res.timingSource === 'provider' ? res.words.length : 0);
      const coverage =
        expectedWords > 0 ? Math.min(100, Math.round((rawCount / expectedWords) * 100)) : 0;

      entries.push({
        id: cand.id,
        provider: res.provider,
        voice: res.voice,
        status: 'ok',
        filePath: finalPath,
        bytes: res.audio.byteLength,
        durationMs: res.durationMs,
        expectedWords,
        providerWordBoundaries: rawCount,
        wordBoundaryCoveragePct: coverage,
        timingSource: res.timingSource,
        rate,
        pitch,
        note: cand.note ?? res.timingNote,
      });
    } catch (error) {
      entries.push({
        id: cand.id,
        provider: cand.provider.name,
        voice: cand.voice ?? cand.id,
        status: 'failed',
        expectedWords,
        providerWordBoundaries: 0,
        wordBoundaryCoveragePct: 0,
        rate,
        pitch,
        note: cand.note,
        error: redactErrorMessage(error),
      });
    }
  }

  const result: CompareUrduVoicesResult = {
    repoName: slug,
    compareDir,
    reportPath,
    sampleCaptionText: sampleCaptionRomanUrdu,
    sampleSpokenText: ttsText,
    rate,
    pitch,
    entries,
  };

  if (!options.dryRun) {
    await writeFile(reportPath, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  }

  return result;
}
