import { execFile as execFileCallback } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { EdgeTTS } from 'node-edge-tts';
import { sanitizeRepoSlug } from './card.js';
import { alignVoiceCaptions } from './caption-align-runner.js';
import type { FetchLike } from './github.js';
import {
  applyPronunciationDictionary,
  DEFAULT_PRONUNCIATION_PATH,
  loadPronunciationDictionary,
  type PronunciationDictionary,
} from './pronunciation.js';
import { redactErrorMessage, redactText } from './redact.js';
import {
  findDisallowedRomanUrduChars,
  findDisallowedUrduScriptChars,
  formatCharIssues,
} from './urdu-text-guard.js';
import {
  countSpokenWords,
  isUrduScriptText,
  isUrduVoiceLanguage,
  type NarrationScript,
  type NarrationShot,
  type ScriptSource,
  type VoiceLanguage,
} from './script.js';
import {
  alignAudioWithWhisper,
  anchorCaptionsToSpeechSegments,
  buildAdaptiveSilenceCandidates,
  buildSilenceDetectArgs,
  buildWhisperCppArgs,
  CAPTION_ALIGN_MODES,
  CAPTION_DRIFT_THRESHOLD_MS,
  countCaptionSentenceBlocks,
  DEFAULT_ADAPTIVE_SILENCE_MAX_ATTEMPTS,
  DEFAULT_SILENCE_MIN_DURATION_SEC,
  DEFAULT_SILENCE_NOISE_DB,
  detectSpeechSegments,
  detectSpeechSegmentsAdaptive,
  distributeWordsByCharWeight,
  evaluateCaptionSync,
  isWhisperAlignerAvailable,
  normalizeCaptionAlignMode,
  parseFasterWhisperJson,
  parseSilenceDetectOutput,
  parseSrtCues,
  parseWhisperCppJson,
  projectWhisperWordsToShots,
  splitTextIntoSentences,
  type AdaptiveSilenceDetectResult,
  type CaptionAlignMode,
  type CaptionSyncCueMetric,
  type CaptionSyncReport,
  type SilenceInterval,
  type SilenceThreshold,
  type SpeechSegment,
  type SrtCue,
  type WhisperAlignOptions,
  type WhisperAlignResult,
} from './voice-sync.js';

export {
  alignAudioWithWhisper,
  anchorCaptionsToSpeechSegments,
  buildAdaptiveSilenceCandidates,
  buildSilenceDetectArgs,
  buildWhisperCppArgs,
  CAPTION_ALIGN_MODES,
  CAPTION_DRIFT_THRESHOLD_MS,
  countCaptionSentenceBlocks,
  DEFAULT_ADAPTIVE_SILENCE_MAX_ATTEMPTS,
  DEFAULT_SILENCE_MIN_DURATION_SEC,
  DEFAULT_SILENCE_NOISE_DB,
  detectSpeechSegments,
  detectSpeechSegmentsAdaptive,
  distributeWordsByCharWeight,
  evaluateCaptionSync,
  isWhisperAlignerAvailable,
  normalizeCaptionAlignMode,
  parseFasterWhisperJson,
  parseSilenceDetectOutput,
  parseSrtCues,
  parseWhisperCppJson,
  projectWhisperWordsToShots,
  splitTextIntoSentences,
  type AdaptiveSilenceDetectResult,
  type CaptionAlignMode,
  type CaptionSyncCueMetric,
  type CaptionSyncReport,
  type SilenceInterval,
  type SilenceThreshold,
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
export type TimingSource = 'provider' | 'silencedetect' | 'whisper' | 'aligner' | 'estimated';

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
  /** Provider model identifier (e.g. gemini-3.8-flash-tts, edge-neural, or Piper .onnx basename) */
  model?: string;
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
  /** Optional human-readable (secret-free) explanation when isAvailable() returns false */
  getUnavailableReason?(language?: VoiceLanguage): Promise<string | null>;
  synthesize(request: TtsSynthesizeRequest): Promise<TtsSynthesizeResult>;
}

export type VoiceFallbackReasonCategory =
  | '429'
  | 'missing-key'
  | 'model-error'
  | 'call-cap'
  | 'unavailable'
  | 'timeout'
  | 'network-error'
  | 'audio-invalid'
  | 'error';

export interface VoiceFallbackDetail {
  provider: string;
  category: VoiceFallbackReasonCategory;
  reason: string;
}

export interface VoiceSettingsFingerprint {
  provider: string;
  voice: string;
  model: string;
  rate: string;
  pitch: string;
  spokenTextHash: string;
}

export interface VoiceProvenance extends VoiceSettingsFingerprint {
  audioPath: string;
  language: VoiceLanguage;
  requestedMode: VoiceProviderMode;
  cacheHit: boolean;
  fallbackUsed: boolean;
  fallbackReasons: VoiceFallbackDetail[];
  /** Clarifies when a provider does not numerically apply rate/pitch (e.g. gemini-tts) */
  prosodyNote?: string;
  /** Measured speaking pace (WPM) derived from durationMs and spoken word count when valid */
  measuredWpm?: number;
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

export function normalizeVoiceProviderMode(
  raw: string | undefined,
  envVarName = 'VOICE_PROVIDER',
): VoiceProviderMode {
  const cleaned = raw?.trim().toLowerCase();
  if (!cleaned || cleaned === 'auto') return 'auto';
  if (cleaned === 'edge-tts' || cleaned === 'edge' || cleaned === 'msedge') return 'edge-tts';
  if (cleaned === 'piper' || cleaned === 'offline') return 'piper';
  if (cleaned === 'gemini-tts' || cleaned === 'gemini') return 'gemini-tts';
  throw new Error(
    `Unsupported ${envVarName} "${raw}". Supported values: auto, edge-tts, piper, gemini-tts.`,
  );
}

/**
 * Resolves the effective VoiceProviderMode for a specific language with strict precedence:
 * 1. Explicit CLI/call override (`explicitMode`)
 * 2. Per-language setting (`VOICE_PROVIDER_EN` for `en`, `VOICE_PROVIDER_UR` for `ur`/`roman-ur`)
 * 3. Global fallback setting (`VOICE_PROVIDER`)
 * 4. Default `'auto'` (en -> edge-tts->piper; ur -> gemini-tts->edge-tts->piper)
 */
export function resolveVoiceProviderModeForLanguage(
  language: VoiceLanguage,
  options: {
    explicitMode?: VoiceProviderMode;
    providerEn?: VoiceProviderMode;
    providerUr?: VoiceProviderMode;
    fallbackMode?: VoiceProviderMode;
  } = {},
): VoiceProviderMode {
  if (options.explicitMode !== undefined) {
    return options.explicitMode;
  }
  if (isUrduVoiceLanguage(language)) {
    if (options.providerUr !== undefined) {
      return options.providerUr;
    }
  } else if (options.providerEn !== undefined) {
    return options.providerEn;
  }
  return options.fallbackMode ?? 'auto';
}

export function classifyVoiceFallbackReason(reason: string): VoiceFallbackReasonCategory {
  if (/\bHTTP\s*429\b|quota|rate.?limit|resource.?exhausted|too many requests/i.test(reason)) {
    return '429';
  }
  if (/missing\s+(?:api\s+)?key|GEMINI_API_KEY|requires\s+GEMINI_API_KEY|no api key/i.test(reason)) {
    return 'missing-key';
  }
  if (/call cap|budget|cap reached|quota guard/i.test(reason)) {
    return 'call-cap';
  }
  if (
    /\bHTTP\s*40[04]\b|missing\s+model|GEMINI_TTS_MODEL|model.*not found|invalid.*model|unsupported.*model|model error|contained no audio/i.test(
      reason,
    )
  ) {
    return 'model-error';
  }
  if (/timeout|timed out|AbortError|TimeoutError/i.test(reason)) {
    return 'timeout';
  }
  if (/empty\s+(?:audio|WAV)|too[- ]short/i.test(reason)) {
    return 'audio-invalid';
  }
  if (/unavailable|not available|not found on PATH|not found at|missing Piper/i.test(reason)) {
    return 'unavailable';
  }
  if (/network error|fetch failed|ECONN|ENOTFOUND|socket|\bHTTP\s*5\d\d\b/i.test(reason)) {
    return 'network-error';
  }
  return 'error';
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

const SENTENCE_END_PUNCT_RE = /[.!?۔؟]$/;
const TRAILING_SENTENCE_PUNCT_RE = /([.!?۔؟])["'”’)\]]*$/;

/**
 * Cleans a raw caption token while preserving trailing sentence-ending punctuation
 * (`.` `?` `!` and Urdu `۔` `؟`) so sentences never run together in captions.
 */
export function cleanCaptionWordToken(raw: string): string {
  const core = raw.replace(/^[^\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, '');
  if (!core) return '';
  const trailing = raw.match(TRAILING_SENTENCE_PUNCT_RE);
  if (trailing?.[1] && !core.endsWith(trailing[1])) {
    return `${core}${trailing[1]}`;
  }
  return core;
}

export function endsWithSentencePunctuation(word: string): boolean {
  return SENTENCE_END_PUNCT_RE.test(word.trim());
}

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

function normalizeMatchToken(word: string): string {
  return word
    .toLowerCase()
    .replace(/^[^\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, '')
    .replace(/['’]/g, '');
}

/**
 * Aligns literal caption tokens (preserving exact URLs like `m-abdullah.me.` and trailing
 * sentence-end punctuation `. ? ! ۔ ؟`) onto provider-supplied word boundaries (e.g. Edge TTS,
 * which strips punctuation and speaks respelled tokens like `"M Abdullah dot me"`).
 */
export function alignCaptionTokensToProviderWords(
  captionText: string,
  providerWords: readonly WordTimestamp[],
  totalDurationMs: number,
  language: VoiceLanguage = 'en',
  dictionary?: PronunciationDictionary,
): WordTimestamp[] {
  const captionTokens = captionText
    .trim()
    .split(/\s+/)
    .map((raw) => cleanCaptionWordToken(raw))
    .filter((token) => token.length > 0);

  if (captionTokens.length === 0) return [];
  if (providerWords.length === 0) {
    return estimateWordTimestamps(captionText, totalDurationMs);
  }

  const safeTotal = Math.max(
    totalDurationMs,
    providerWords[providerWords.length - 1]?.endMs ?? 500,
    500,
  );
  const aligned: WordTimestamp[] = [];
  let pIdx = 0;

  for (let cIdx = 0; cIdx < captionTokens.length; cIdx += 1) {
    const capWord = captionTokens[cIdx]!;
    const capNorm = normalizeMatchToken(capWord);
    const bareForDict = capWord.replace(SENTENCE_END_PUNCT_RE, '');

    if (pIdx >= providerWords.length) {
      const prevEnd = aligned[aligned.length - 1]?.endMs ?? 0;
      const remaining = captionTokens.length - cIdx;
      const step = Math.max(40, Math.floor(Math.max(remaining * 40, safeTotal - prevEnd) / remaining));
      const startMs = Math.min(safeTotal - 1, prevEnd);
      const endMs = cIdx === captionTokens.length - 1 ? safeTotal : Math.min(safeTotal, startMs + step);
      aligned.push({ word: capWord, startMs, endMs: Math.max(startMs + 1, endMs) });
      continue;
    }

    // Check if this literal caption token was expanded by pronunciation respelling (e.g. m-abdullah.me -> "M Abdullah dot me")
    const respelled = dictionary
      ? applyPronunciationDictionary(bareForDict, language, dictionary)
      : bareForDict;
    const expandedParts = tokenizeSpokenWords(respelled).map(normalizeMatchToken).filter(Boolean);

    if (expandedParts.length > 1 && pIdx + expandedParts.length <= providerWords.length) {
      const sliceMatches = expandedParts.every(
        (part, offset) => normalizeMatchToken(providerWords[pIdx + offset]!.word) === part,
      );
      if (sliceMatches) {
        const first = providerWords[pIdx]!;
        const last = providerWords[pIdx + expandedParts.length - 1]!;
        aligned.push({
          word: capWord,
          startMs: first.startMs,
          endMs: Math.max(first.startMs + 20, last.endMs),
        });
        pIdx += expandedParts.length;
        continue;
      }
    }

    // Exact normalized match at current provider cursor
    const currProv = providerWords[pIdx]!;
    if (normalizeMatchToken(currProv.word) === capNorm) {
      aligned.push({
        word: capWord,
        startMs: currProv.startMs,
        endMs: Math.max(currProv.startMs + 20, currProv.endMs),
      });
      pIdx += 1;
      continue;
    }

    // Handle multi-part provider splits (e.g. hyphenated token or contraction split into 2-4 provider events)
    const capSubParts = bareForDict
      .split(/[-.'’/]+/)
      .map(normalizeMatchToken)
      .filter(Boolean);
    if (capSubParts.length > 1 && pIdx + capSubParts.length <= providerWords.length) {
      const subMatches = capSubParts.every(
        (part, offset) => normalizeMatchToken(providerWords[pIdx + offset]!.word) === part,
      );
      if (subMatches) {
        const first = providerWords[pIdx]!;
        const last = providerWords[pIdx + capSubParts.length - 1]!;
        aligned.push({
          word: capWord,
          startMs: first.startMs,
          endMs: Math.max(first.startMs + 20, last.endMs),
        });
        pIdx += capSubParts.length;
        continue;
      }
    }

    // Look ahead up to 4 provider words for resync
    let foundAhead = -1;
    const maxLookahead = Math.min(providerWords.length - 1, pIdx + 4);
    for (let k = pIdx + 1; k <= maxLookahead; k += 1) {
      if (normalizeMatchToken(providerWords[k]!.word) === capNorm) {
        foundAhead = k;
        break;
      }
    }
    if (foundAhead >= 0) {
      const matched = providerWords[foundAhead]!;
      aligned.push({
        word: capWord,
        startMs: matched.startMs,
        endMs: Math.max(matched.startMs + 20, matched.endMs),
      });
      pIdx = foundAhead + 1;
      continue;
    }

    // Default: consume current provider word span for this caption token
    aligned.push({
      word: capWord,
      startMs: currProv.startMs,
      endMs: Math.max(currProv.startMs + 20, currProv.endMs),
    });
    pIdx += 1;
  }

  // Enforce strict monotonicity
  for (let i = 1; i < aligned.length; i += 1) {
    const prev = aligned[i - 1]!;
    const curr = aligned[i]!;
    if (curr.startMs < prev.endMs) {
      curr.startMs = prev.endMs;
      if (curr.endMs <= curr.startMs) {
        curr.endMs = Math.min(safeTotal, curr.startMs + 20);
      }
    }
  }

  return aligned;
}

/**
 * Estimates word-level timestamps proportionally by character length and punctuation pauses,
 * preserving trailing sentence-ending punctuation (`. ? ! ۔ ؟`) on the last word of each sentence.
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
    const cleanWord = cleanCaptionWordToken(raw);
    if (!cleanWord) continue;

    const bareWord = cleanWord.replace(SENTENCE_END_PUNCT_RE, '');
    const charCount = [...(bareWord || cleanWord)].length;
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
    if (endsWithSentencePunctuation(word.word)) {
      flush();
    }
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
      model: 'edge-neural',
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

  async getUnavailableReason(): Promise<string | null> {
    if (!this.apiKey) {
      return 'missing key (GEMINI_API_KEY is not set)';
    }
    if (!this.model) {
      return 'missing model (GEMINI_TTS_MODEL is not set)';
    }
    return null;
  }

  async isAvailable(): Promise<boolean> {
    return (await this.getUnavailableReason()) === null;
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
      model: this.model,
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

  async getUnavailableReason(language: VoiceLanguage = 'en'): Promise<string | null> {
    const model = this.resolveModelPath(language);
    if (!model) {
      return 'missing Piper .onnx model (PIPER_MODEL_PATH/EN/UR not set)';
    }
    try {
      await access(model);
    } catch {
      return `Piper model file not found at "${path.basename(model)}"`;
    }
    try {
      await this.runCommand(this.piperBin, ['--help'], { timeoutMs: 5_000 });
      return null;
    } catch {
      return `piper binary "${this.piperBin}" not found on PATH`;
    }
  }

  async isAvailable(language: VoiceLanguage = 'en'): Promise<boolean> {
    return (await this.getUnavailableReason(language)) === null;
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
        model: path.basename(modelPath),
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

/**
 * Resolves the effective model identifier for a provider so cache fingerprints,
 * `voice.json`, and `video.json` always record an explicit, comparable model value.
 */
export function resolveModelForProvider(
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
    return options.geminiOptions?.model?.trim() || DEFAULT_GEMINI_TTS_MODEL;
  }
  if (providerName === 'edge-tts') {
    return 'edge-neural';
  }
  if (providerName === 'piper') {
    const p = new PiperTtsProvider(options.piperOptions);
    const resolved = p.resolveModelPath(
      language,
      explicit && explicit.endsWith('.onnx') ? explicit : undefined,
    );
    return resolved ? path.basename(resolved) : 'piper';
  }
  return providerName;
}

export function computeScriptHash(spokenText: string): string {
  return createHash('sha256')
    .update(spokenText.trim().replace(/\s+/g, ' '), 'utf8')
    .digest('hex')
    .slice(0, 24);
}

/**
 * Deterministic SHA-256 cache key of (spoken text + provider + voice + model + rate + pitch).
 */
export function computeVoiceCacheKey(params: {
  spokenText: string;
  provider: string;
  voice: string;
  model?: string;
  rate: string;
  pitch: string;
}): string {
  const canonical = JSON.stringify({
    spokenText: params.spokenText.trim(),
    provider: params.provider.trim(),
    voice: params.voice.trim(),
    model: (params.model ?? '').trim(),
    rate: params.rate.trim(),
    pitch: params.pitch.trim(),
  });
  return createHash('sha256').update(canonical, 'utf8').digest('hex').slice(0, 24);
}

/**
 * Strict cache validation: returns `matches: true` ONLY when every recorded field
 * (`provider`, `voice`, `model`, `rate`, `pitch`, and `spokenTextHash`) matches the
 * current effective settings. Missing or legacy fields always force regeneration.
 */
export function doesVoiceMetadataMatchSettings(
  recorded: Partial<VoiceSettingsFingerprint> | null | undefined,
  expected: VoiceSettingsFingerprint,
): { matches: boolean; mismatches: string[] } {
  if (!recorded) {
    return { matches: false, mismatches: ['metadata missing'] };
  }
  const mismatches: string[] = [];
  const fields: ReadonlyArray<keyof VoiceSettingsFingerprint> = [
    'provider',
    'voice',
    'model',
    'rate',
    'pitch',
    'spokenTextHash',
  ];
  for (const field of fields) {
    const recVal = typeof recorded[field] === 'string' ? recorded[field]!.trim() : '';
    const expVal = expected[field].trim();
    if (!recVal || recVal !== expVal) {
      mismatches.push(`${field} (cached="${recVal || '<missing>'}", current="${expVal}")`);
    }
  }
  return { matches: mismatches.length === 0, mismatches };
}

export interface VoiceCacheEntry {
  cacheKey: string;
  scriptHash: string;
  spokenTextHash?: string;
  provider: string;
  voice: string;
  model?: string;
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
  expected: VoiceSettingsFingerprint,
): Promise<TtsSynthesizeResult | null> {
  if (!entry) return null;
  const check = doesVoiceMetadataMatchSettings(
    {
      provider: entry.provider,
      voice: entry.voice,
      model: entry.model,
      rate: entry.rate,
      pitch: entry.pitch,
      spokenTextHash: entry.spokenTextHash ?? entry.scriptHash,
    },
    expected,
  );
  if (!check.matches) {
    return null;
  }
  const audioPath = path.join(repoMediaDir, entry.audioFile);
  try {
    const audio = await readFile(audioPath);
    if (audio.byteLength === 0) return null;
    return {
      audio,
      format: entry.format,
      provider: entry.provider,
      voice: entry.voice,
      model: entry.model,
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
  spokenTextHash: string,
  model: string,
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
    scriptHash: spokenTextHash,
    spokenTextHash,
    provider: result.provider,
    voice: result.voice,
    model,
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

  await saveVoiceCacheIndex(repoMediaDir, index);
}

// ============================================================================
// High-Level Pluggable Synthesis & Repo Voiceover Pipeline
// ============================================================================

/**
 * Thrown when no allowed TTS provider produced audio. For published videos the only allowed
 * provider is Gemini TTS (decision 2026-12-05: if Gemini TTS fails or is no longer free, skip the
 * video and post cards; never fall back to Edge/Piper, never spend money).
 */
export class TtsUnavailableError extends Error {
  readonly failedProviders: string[];
  constructor(message: string, failedProviders: string[]) {
    super(message);
    this.name = 'TtsUnavailableError';
    this.failedProviders = failedProviders;
  }
}

/**
 * Reads Gemini's "Please retry in 20h10m19s" / "retry in 72692.5s" / "retryDelay": "72692s"
 * hint from a 429 error message. Returns milliseconds, or undefined when there is no hint.
 */
export function parseRetryDelayMs(text: string): number | undefined {
  const m =
    /retry in\s+((?:\d+(?:\.\d+)?\s*[hms]\s*)+)/i.exec(text) ?? /"retryDelay"\s*:\s*"((?:\d+(?:\.\d+)?[hms])+)"/i.exec(text);
  if (!m) return undefined;
  let ms = 0;
  for (const part of m[1]!.matchAll(/(\d+(?:\.\d+)?)\s*([hms])/gi)) {
    const n = Number(part[1]);
    const unit = part[2]!.toLowerCase();
    ms += n * (unit === 'h' ? 3_600_000 : unit === 'm' ? 60_000 : 1000);
  }
  return ms > 0 ? Math.round(ms) : undefined;
}

export interface TtsQuotaInfo {
  /** True when Gemini TTS answered HTTP 429 (rate limit / quota). */
  quotaExhausted: boolean;
  /** True when the limit is the daily free-tier quota (10 requests/day), not a per-minute limit. */
  daily: boolean;
  /** Gemini's own retry hint, when it gave one. */
  retryAfterMs?: number;
}

/** Recognises a Gemini TTS 429 in an error message and extracts the reset hint. */
export function detectTtsQuota(text: string): TtsQuotaInfo {
  const quotaExhausted = /\bHTTP\s*429\b|too_many_requests|rate limit exceeded|resource.?exhausted/i.test(text);
  if (!quotaExhausted) return { quotaExhausted: false, daily: false };
  const retryAfterMs = parseRetryDelayMs(text);
  const daily = /per day|daily|PerDay/i.test(text) || (retryAfterMs !== undefined && retryAfterMs >= 3_600_000);
  return { quotaExhausted, daily, ...(retryAfterMs !== undefined ? { retryAfterMs } : {}) };
}

export function isTtsUnavailableError(error: unknown): error is TtsUnavailableError {
  return error instanceof TtsUnavailableError || (error as { name?: string } | null)?.name === 'TtsUnavailableError';
}

export interface SynthesizeVoiceoverOptions {
  /**
   * Published videos: use Gemini TTS only (no Edge/Piper fallback voice). When it fails the
   * caller skips the video and posts cards.
   */
  geminiOnly?: boolean;
  language: VoiceLanguage;
  voice?: string;
  rate?: string;
  pitch?: string;
  format?: TtsAudioFormat;
  /** Global provider mode (`VOICE_PROVIDER`), overridden by `providerEn`/`providerUr` or `explicitProviderMode` */
  providerMode?: VoiceProviderMode;
  /** Per-language provider mode for English (`VOICE_PROVIDER_EN`) */
  providerEn?: VoiceProviderMode;
  /** Per-language provider mode for Urdu (`VOICE_PROVIDER_UR`) */
  providerUr?: VoiceProviderMode;
  /** Highest-priority override (e.g. CLI `--provider`) */
  explicitProviderMode?: VoiceProviderMode;
  providers?: readonly TtsProvider[];
  edgeOptions?: EdgeTtsProviderOptions;
  piperOptions?: PiperTtsProviderOptions;
  geminiOptions?: GeminiTtsProviderOptions;
  ttsBudget?: TtsCallBudget;
  retryAttempts?: number;
  retryBaseDelayMs?: number;
  sleepFn?: SleepFn;
  /** Optional hook called before invoking a provider (can short-circuit via cache or skip) */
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
  fallbackUsed?: boolean;
  fallbackFrom?: string[];
  fallbackReasons?: VoiceFallbackDetail[];
}

export function createDefaultProviders(
  options: {
    language?: VoiceLanguage;
    providerMode?: VoiceProviderMode;
    providerEn?: VoiceProviderMode;
    providerUr?: VoiceProviderMode;
    explicitProviderMode?: VoiceProviderMode;
    edgeOptions?: EdgeTtsProviderOptions;
    piperOptions?: PiperTtsProviderOptions;
    geminiOptions?: GeminiTtsProviderOptions;
    /** Published videos: Gemini TTS only, no fallback voices. */
    geminiOnly?: boolean;
  } = {},
): TtsProvider[] {
  if (options.geminiOnly) {
    return [new GeminiTtsProvider(options.geminiOptions)];
  }
  const language = options.language ?? 'en';
  const mode = resolveVoiceProviderModeForLanguage(language, {
    explicitMode: options.explicitProviderMode,
    providerEn: options.providerEn,
    providerUr: options.providerUr,
    fallbackMode: options.providerMode,
  });
  const edge = new EdgeTtsProvider(options.edgeOptions);
  const piper = new PiperTtsProvider(options.piperOptions);
  const gemini = new GeminiTtsProvider(options.geminiOptions);

  // Every explicit provider mode preserves a fallback chain so a single provider outage,
  // 429, missing key, model error, or call cap falls back cleanly instead of halting.
  if (mode === 'gemini-tts') return [gemini, edge, piper];
  if (mode === 'edge-tts') return [edge, piper];
  if (mode === 'piper') return [piper, edge];

  // Auto chain (current default behaviour):
  // - Urdu (`ur` / `roman-ur`): Gemini TTS -> Edge TTS -> Piper
  // - English (`en`): Edge TTS -> Piper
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
          providerEn: options.providerEn,
          providerUr: options.providerUr,
          explicitProviderMode: options.explicitProviderMode,
          edgeOptions: options.edgeOptions,
          piperOptions: options.piperOptions,
          geminiOptions: options.geminiOptions,
          geminiOnly: options.geminiOnly,
        });

  const maxRetries = Math.max(0, options.retryAttempts ?? DEFAULT_TTS_RETRY_ATTEMPTS);
  const baseDelayMs = Math.max(0, options.retryBaseDelayMs ?? DEFAULT_TTS_RETRY_BASE_DELAY_MS);
  const sleepFn = options.sleepFn ?? defaultSleep;
  const extraSecrets = [options.geminiOptions?.apiKey].filter(
    (s): s is string => typeof s === 'string' && s.trim().length > 0,
  );

  const failures: string[] = [];
  const failedProviders: string[] = [];
  const fallbackReasons: VoiceFallbackDetail[] = [];

  for (let pIdx = 0; pIdx < providers.length; pIdx += 1) {
    const provider = providers[pIdx]!;
    const nextProvider = providers[pIdx + 1];

    // 1. Optional cache/skip hook before hitting provider
    if (options.beforeProvider) {
      const decision = await options.beforeProvider(provider);
      if (decision.action === 'cache-hit') {
        options.onInfo?.(
          `TTS cache hit: ${decision.result.provider} (${decision.result.voice}) — skipped network synthesis.`,
        );
        return {
          ...decision.result,
          cacheHit: true,
          fallbackUsed: failedProviders.length > 0,
          ...(failedProviders.length > 0 ? { fallbackFrom: [...failedProviders] } : {}),
          fallbackReasons: [...fallbackReasons],
        };
      }
      if (decision.action === 'skip') {
        const safeReason = redactText(decision.reason, process.env, extraSecrets);
        failures.push(`${provider.name}: ${safeReason}`);
        failedProviders.push(provider.name);
        fallbackReasons.push({
          provider: provider.name,
          category: classifyVoiceFallbackReason(safeReason),
          reason: safeReason,
        });
        options.onWarning?.(`Skipping TTS provider "${provider.name}": ${safeReason}`);
        continue;
      }
    }

    // 2. Check provider availability before consuming call budget
    let unavailableReason: string | null = null;
    if (provider.getUnavailableReason) {
      try {
        unavailableReason = await provider.getUnavailableReason(options.language);
      } catch (err) {
        unavailableReason = redactErrorMessage(err, process.env, extraSecrets);
      }
    } else {
      let available = false;
      try {
        available = await provider.isAvailable(options.language);
      } catch {
        available = false;
      }
      if (!available) {
        unavailableReason = 'unavailable in current environment';
      }
    }

    if (unavailableReason !== null) {
      const safeReason = redactText(unavailableReason, process.env, extraSecrets);
      failures.push(`${provider.name}: ${safeReason}`);
      failedProviders.push(provider.name);
      fallbackReasons.push({
        provider: provider.name,
        category: classifyVoiceFallbackReason(safeReason),
        reason: safeReason,
      });
      options.onWarning?.(
        `Skipping TTS provider "${provider.name}" (${safeReason})${nextProvider ? `; trying "${nextProvider.name}"` : ''}.`,
      );
      continue;
    }

    // 3. Per-run TTS call budget check (only on cache miss + available provider)
    if (options.ttsBudget) {
      const check = options.ttsBudget.checkAndConsume(provider.name);
      if (!check.allowed) {
        const safeReason = redactText(check.reason, process.env, extraSecrets);
        failures.push(`${provider.name}: ${safeReason}`);
        failedProviders.push(provider.name);
        fallbackReasons.push({
          provider: provider.name,
          category: classifyVoiceFallbackReason(safeReason),
          reason: safeReason,
        });
        options.onWarning?.(
          `Skipping TTS provider "${provider.name}" (${safeReason})${nextProvider ? `; trying "${nextProvider.name}"` : ''}.`,
        );
        continue;
      }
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
          fallbackUsed: failedProviders.length > 0,
          ...(failedProviders.length > 0 ? { fallbackFrom: [...failedProviders] } : {}),
          fallbackReasons: [...fallbackReasons],
        };
      } catch (error) {
        lastErrorReason = redactErrorMessage(error, process.env, extraSecrets);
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
    fallbackReasons.push({
      provider: provider.name,
      category: classifyVoiceFallbackReason(lastErrorReason),
      reason: lastErrorReason,
    });
    await options.onProviderFailed?.(provider, lastErrorReason);
    options.onWarning?.(
      `TTS provider "${provider.name}" failed (${lastErrorReason})${nextProvider ? `; falling back to "${nextProvider.name}"` : ''}.`,
    );
  }

  throw new TtsUnavailableError(
    `All configured TTS providers failed:\n- ${failures.join('\n- ')}`,
    failedProviders,
  );
}

export const DEFAULT_MAX_TTS_CALLS_PER_RUN = 4;
export const DEFAULT_MAX_GEMINI_TTS_CALLS_PER_RUN = 1;

/**
 * Per-run TTS call budget guard shared across sequential multi-language renders.
 * Cache hits never consume budget; only non-cached provider calls increment counters.
 */
export class TtsCallBudget {
  maxTotalCalls: number;
  maxGeminiCalls: number;
  totalCalls = 0;
  geminiCalls = 0;
  /** Languages that already used their one sync-QA retake (decision 18). */
  readonly syncRetakes = new Set<string>();

  constructor(options: { maxTotalCalls?: number; maxGeminiCalls?: number } = {}) {
    this.maxTotalCalls = Math.max(1, Math.floor(options.maxTotalCalls ?? DEFAULT_MAX_TTS_CALLS_PER_RUN));
    this.maxGeminiCalls = Math.max(
      1,
      Math.floor(options.maxGeminiCalls ?? DEFAULT_MAX_GEMINI_TTS_CALLS_PER_RUN),
    );
  }

  /**
   * Decision 18: captions failed the sync-QA gate, so this language may make ONE new voice take.
   * Adds exactly one call to the caps, at most once per language (on top of
   * MAX_GEMINI_TTS_CALLS_PER_RUN, which is left unchanged). Returns false if already used.
   */
  grantSyncRetake(language: string): boolean {
    if (this.syncRetakes.has(language)) return false;
    this.syncRetakes.add(language);
    this.maxTotalCalls += 1;
    this.maxGeminiCalls += 1;
    return true;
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
  model: string;
  language: VoiceLanguage;
  rate: string;
  pitch: string;
  spokenTextHash: string;
  /** Deterministic SHA-256 fingerprint of the ProjectBrief used to generate this script/voiceover */
  briefHash?: string;
  /** Source of the narration script saved alongside voiceover for deterministic video reuse */
  scriptSource?: ScriptSource;
  requestedProviderMode?: VoiceProviderMode;
  loudnessLufs: number;
  twoPassLoudnorm: boolean;
  durationMs: number;
  timingSource: TimingSource;
  timingNote?: string;
  cacheHit?: boolean;
  cacheKey?: string;
  fallbackUsed: boolean;
  fallbackFrom?: string[];
  fallbackReasons: VoiceFallbackDetail[];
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
  /** Published videos: Gemini TTS only (see TtsUnavailableError). */
  geminiOnly?: boolean;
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
  /** Global provider mode (`VOICE_PROVIDER`), overridden by `providerEn`/`providerUr` or `explicitProviderMode` */
  providerMode?: VoiceProviderMode;
  /** Per-language provider mode for English (`VOICE_PROVIDER_EN`) */
  providerEn?: VoiceProviderMode;
  /** Per-language provider mode for Urdu (`VOICE_PROVIDER_UR`) */
  providerUr?: VoiceProviderMode;
  /** Highest-priority override (e.g. CLI `--provider`) */
  explicitProviderMode?: VoiceProviderMode;
  providers?: readonly TtsProvider[];
  edgeOptions?: EdgeTtsProviderOptions;
  piperOptions?: PiperTtsProviderOptions;
  geminiOptions?: GeminiTtsProviderOptions;
  pronunciationPath?: string;
  pronunciationDictionary?: PronunciationDictionary;
  captionAlign?: CaptionAlignMode;
  /** CAPTION_ALIGN=aligner: python binary and faster-whisper model for tools/align.py. */
  alignerOptions?: { pythonBin?: string; model?: string };
  whisperOptions?: Partial<Omit<WhisperAlignOptions, 'language' | 'runCommand'>>;
  retryAttempts?: number;
  retryBaseDelayMs?: number;
  sleepFn?: SleepFn;
  /** Ignore all cached voiceovers (`--force-voice`) and always synthesize fresh audio */
  forceVoice?: boolean;
  disableCache?: boolean;
  /** Deterministic brief fingerprint persisted into voice.json for deterministic `video` reuse */
  briefHash?: string;
  /** Script source persisted into voice.json for deterministic `video` reuse */
  scriptSource?: ScriptSource;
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

/**
 * Computes the expected 6-field voice settings fingerprint for the primary provider
 * that would serve a given script and options. Used for strict cache validation.
 */
export function buildExpectedVoiceFingerprint(params: {
  language: VoiceLanguage;
  ttsSpokenText: string;
  primaryProviderName: string;
  voice?: string;
  rate: string;
  pitch: string;
  edgeOptions?: EdgeTtsProviderOptions;
  piperOptions?: PiperTtsProviderOptions;
  geminiOptions?: GeminiTtsProviderOptions;
}): VoiceSettingsFingerprint {
  const voice = resolveVoiceForProvider(params.primaryProviderName, params.language, {
    voice: params.voice,
    edgeOptions: params.edgeOptions,
    piperOptions: params.piperOptions,
    geminiOptions: params.geminiOptions,
  });
  const model = resolveModelForProvider(params.primaryProviderName, params.language, {
    voice: params.voice,
    edgeOptions: params.edgeOptions,
    piperOptions: params.piperOptions,
    geminiOptions: params.geminiOptions,
  });
  return {
    provider: params.primaryProviderName,
    voice,
    model,
    rate: params.rate,
    pitch: params.pitch,
    spokenTextHash: computeScriptHash(params.ttsSpokenText),
  };
}

export const MIN_MEASURED_WPM = 80;
export const MAX_MEASURED_WPM = 240;

/**
 * Computes actual speaking pace (WPM) from recorded voiceover metadata (`voice.json`).
 * Returns undefined if duration is too short (< 5s) or computed pace is outside [80, 240] WPM.
 */
export function computeMeasuredWpmFromVoiceMetadata(
  meta: Partial<Pick<RepoVoiceoverMetadata, 'durationMs' | 'ttsSpokenText' | 'script'>>,
): number | undefined {
  const durationMs = meta.durationMs;
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 5_000) {
    return undefined;
  }
  const spokenText = meta.script?.spokenScript?.trim() || meta.ttsSpokenText?.trim();
  if (!spokenText) return undefined;
  const wordCount = countSpokenWords(spokenText);
  if (wordCount < 15) return undefined;
  const wpm = Math.round((wordCount / (durationMs / 1000)) * 60);
  if (wpm < MIN_MEASURED_WPM || wpm > MAX_MEASURED_WPM) {
    return undefined;
  }
  return wpm;
}

/**
 * Reads measured speaking pace (WPM) from an existing `voice.json` (or `voice-cache.json`)
 * for the given repo and language variant when available.
 */
export async function readMeasuredSpeakingWpm(
  mediaDir: string,
  repoName: string,
  language: VoiceLanguage,
): Promise<number | undefined> {
  const slug = sanitizeRepoSlug(repoName);
  const subdir = isUrduVoiceLanguage(language) ? 'ur' : 'en';
  const variantDir = path.join(path.resolve(mediaDir), slug, subdir);

  // 1. Check primary sidecar voice.json
  try {
    const raw = await readFile(path.join(variantDir, 'voice.json'), 'utf8');
    const parsed = JSON.parse(raw) as Partial<RepoVoiceoverMetadata>;
    const wpm = computeMeasuredWpmFromVoiceMetadata(parsed);
    if (wpm !== undefined) return wpm;
  } catch {
    // No sidecar voice.json yet
  }

  // 2. Fall back to most recent valid entry in voice-cache.json
  try {
    const raw = await readFile(path.join(variantDir, 'voice-cache.json'), 'utf8');
    const parsed = JSON.parse(raw) as {
      entries?: Record<string, { durationMs?: number; words?: WordTimestamp[]; updatedAt?: string }>;
    };
    const entries = Object.values(parsed.entries ?? {}).sort((a, b) =>
      String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')),
    );
    for (const entry of entries) {
      if (
        typeof entry.durationMs === 'number' &&
        entry.durationMs >= 5_000 &&
        Array.isArray(entry.words) &&
        entry.words.length >= 15
      ) {
        const wpm = Math.round((entry.words.length / (entry.durationMs / 1000)) * 60);
        if (wpm >= MIN_MEASURED_WPM && wpm <= MAX_MEASURED_WPM) {
          return wpm;
        }
      }
    }
  } catch {
    // No voice-cache.json yet
  }

  return undefined;
}

export interface ApprovedVoiceoverCheckOptions {
  mediaDir?: string;
  repoName: string;
  language: VoiceLanguage;
  variantSubdir?: string;
  briefHash: string;
  briefGeneratedAt?: string;
  regen?: boolean;
  forceVoice?: boolean;
  refreshBrief?: boolean;
  explicitProvider?: VoiceProviderMode;
  explicitVoice?: string;
}

export type ApprovedVoiceoverCheckResult =
  | {
      reuse: true;
      audioPath: string;
      metadataPath: string;
      srtPath: string;
      metadata: RepoVoiceoverMetadata;
    }
  | {
      reuse: false;
      reason: string;
    };

/**
 * Checks whether an existing `media/<repo>/<lang>/voice.json` + audio file generated by
 * `npm run voice` (or a prior run) can be deterministically reused by `npm run video`
 * without calling Gemini for a new script or re-synthesizing TTS audio.
 *
 * Reuses the approved script + audio unless `--regen` / `--force-voice` / `--refresh-brief`
 * was requested, the brief changed (hash mismatch or newer brief timestamp), explicit CLI
 * provider/voice overrides conflict, or the sidecar/audio is missing or invalid.
 */
export interface ApprovedScriptLoadResult {
  script: NarrationScript;
  scriptSource?: ScriptSource;
  briefHash?: string;
  metadataPath: string;
}

/**
 * Loads an already-approved NarrationScript from `media/<repo>/<lang>/voice.json` so
 * `npm run voice -- --reuse-script` can re-synthesize audio and re-anchor captions
 * without calling Gemini to generate a new script.
 */
/**
 * Returns a short description of disallowed characters in a cached Urdu script (Urdu-script
 * spoken fields and Roman caption fields), or undefined when it is clean. Used so reuse paths,
 * which skip validateNarrationScript, never reuse a script like run 47428625837's.
 */
export function describeUrduScriptCorruption(script: Partial<NarrationScript>): string | undefined {
  const shots = Array.isArray(script.shots) ? script.shots : [];
  const urduText = [script.spokenScript, ...shots.map((s) => s?.spokenText)]
    .filter((t): t is string => typeof t === 'string')
    .join(' ');
  const romanText = [script.captionScript, ...shots.map((s) => s?.text)]
    .filter((t): t is string => typeof t === 'string')
    .join(' ');
  const issues = [...findDisallowedUrduScriptChars(urduText), ...findDisallowedRomanUrduChars(romanText)];
  return issues.length > 0 ? formatCharIssues(issues.slice(0, 6)) : undefined;
}

export async function loadApprovedScriptFromVoiceJson(options: {
  mediaDir?: string;
  repoName: string;
  language: VoiceLanguage;
  variantSubdir?: string;
}): Promise<ApprovedScriptLoadResult> {
  const slug = sanitizeRepoSlug(options.repoName);
  const subdir = options.variantSubdir?.trim()
    ? sanitizeRepoSlug(options.variantSubdir)
    : isUrduVoiceLanguage(options.language)
      ? 'ur'
      : 'en';
  const metadataPath = path.join(
    path.resolve(options.mediaDir ?? DEFAULT_MEDIA_DIR),
    slug,
    subdir,
    'voice.json',
  );

  let raw: string;
  try {
    raw = await readFile(metadataPath, 'utf8');
  } catch (error) {
    throw new Error(
      `Cannot reuse approved script: failed to read "${metadataPath}" (${redactErrorMessage(error)}). Run "npm run voice -- ${slug} --lang ${subdir}" once first.`,
    );
  }

  let parsed: Partial<RepoVoiceoverMetadata>;
  try {
    parsed = JSON.parse(raw) as Partial<RepoVoiceoverMetadata>;
  } catch {
    throw new Error(`Cannot reuse approved script: "${metadataPath}" is not valid JSON.`);
  }

  const expectsUrdu = isUrduVoiceLanguage(options.language);
  const langMatches =
    typeof parsed.language === 'string' &&
    (expectsUrdu
      ? parsed.language === 'ur' || parsed.language === 'roman-ur'
      : parsed.language === 'en');
  if (parsed.version !== 1 || !langMatches) {
    throw new Error(
      `Cannot reuse approved script: "${metadataPath}" has version=${String(parsed.version)} language=${String(parsed.language)} (expected "${options.language}").`,
    );
  }

  const script = parsed.script;
  if (
    !script ||
    typeof script.fullScript !== 'string' ||
    !script.fullScript.trim() ||
    typeof script.spokenScript !== 'string' ||
    !script.spokenScript.trim() ||
    !Array.isArray(script.shots) ||
    script.shots.length === 0
  ) {
    throw new Error(
      `Cannot reuse approved script: "${metadataPath}" does not contain a valid NarrationScript.`,
    );
  }

  if (expectsUrdu) {
    const corruption = describeUrduScriptCorruption(script);
    if (corruption) {
      throw new Error(
        `Cannot reuse approved script: "${metadataPath}" fails the Urdu script-purity check (${corruption}). Regenerate it with --force-voice.`,
      );
    }
  }

  return {
    script,
    scriptSource: parsed.scriptSource,
    briefHash: typeof parsed.briefHash === 'string' && parsed.briefHash.trim() ? parsed.briefHash : undefined,
    metadataPath,
  };
}

export async function tryReuseApprovedVoiceover(
  options: ApprovedVoiceoverCheckOptions,
): Promise<ApprovedVoiceoverCheckResult> {
  if (options.regen) {
    return { reuse: false, reason: '--regen passed' };
  }
  if (options.forceVoice) {
    return { reuse: false, reason: '--force-voice / FORCE_VOICE enabled' };
  }
  if (options.refreshBrief) {
    return { reuse: false, reason: '--refresh-brief passed' };
  }

  const slug = sanitizeRepoSlug(options.repoName);
  const subdir = options.variantSubdir?.trim()
    ? sanitizeRepoSlug(options.variantSubdir)
    : isUrduVoiceLanguage(options.language)
      ? 'ur'
      : 'en';
  const variantDir = path.join(path.resolve(options.mediaDir ?? DEFAULT_MEDIA_DIR), slug, subdir);
  const metadataPath = path.join(variantDir, 'voice.json');
  const srtPath = path.join(variantDir, 'captions.srt');

  let raw: string;
  try {
    raw = await readFile(metadataPath, 'utf8');
  } catch (error) {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as NodeJS.ErrnoException).code === 'ENOENT'
    ) {
      return { reuse: false, reason: 'no existing voice.json' };
    }
    return { reuse: false, reason: `could not read voice.json (${redactErrorMessage(error)})` };
  }

  let parsed: Partial<RepoVoiceoverMetadata>;
  try {
    parsed = JSON.parse(raw) as Partial<RepoVoiceoverMetadata>;
  } catch {
    return { reuse: false, reason: 'voice.json is invalid JSON' };
  }

  if (parsed.version !== 1) {
    return { reuse: false, reason: 'voice.json version is unsupported or missing' };
  }

  const expectsUrdu = isUrduVoiceLanguage(options.language);
  const langMatches =
    typeof parsed.language === 'string' &&
    (expectsUrdu
      ? parsed.language === 'ur' || parsed.language === 'roman-ur'
      : parsed.language === 'en');
  if (!langMatches) {
    return {
      reuse: false,
      reason: `voice.json language (${String(parsed.language ?? '<missing>')}) does not match requested "${options.language}"`,
    };
  }

  const hasValidScript =
    Boolean(parsed.script) &&
    typeof parsed.script?.fullScript === 'string' &&
    parsed.script.fullScript.trim().length > 0 &&
    typeof parsed.script?.spokenScript === 'string' &&
    parsed.script.spokenScript.trim().length > 0 &&
    Array.isArray(parsed.script?.shots) &&
    parsed.script.shots.length > 0;
  const hasValidTimings =
    typeof parsed.durationMs === 'number' &&
    Number.isFinite(parsed.durationMs) &&
    parsed.durationMs > 0 &&
    Array.isArray(parsed.words) &&
    parsed.words.length > 0;
  const hasProviderMeta =
    typeof parsed.provider === 'string' &&
    parsed.provider.trim().length > 0 &&
    typeof parsed.voice === 'string' &&
    parsed.voice.trim().length > 0;

  if (!hasValidScript || !hasValidTimings || !hasProviderMeta) {
    return { reuse: false, reason: 'existing voice.json is incomplete or missing script/timings' };
  }

  if (expectsUrdu && parsed.script) {
    const corruption = describeUrduScriptCorruption(parsed.script);
    if (corruption) {
      return { reuse: false, reason: `cached Urdu script fails the script-purity check (${corruption})` };
    }
  }

  // Detect brief changes via briefHash (preferred) or brief generatedAt timestamp (legacy voice.json)
  if (typeof parsed.briefHash === 'string' && parsed.briefHash.trim().length > 0) {
    if (parsed.briefHash.trim() !== options.briefHash.trim()) {
      return { reuse: false, reason: 'brief changed' };
    }
  } else if (options.briefGeneratedAt && parsed.generatedAt) {
    const briefMs = Date.parse(options.briefGeneratedAt);
    const voiceMs = Date.parse(parsed.generatedAt);
    if (Number.isFinite(briefMs) && Number.isFinite(voiceMs) && briefMs > voiceMs) {
      return { reuse: false, reason: 'brief changed (updated after voice.json)' };
    }
  }

  if (
    options.explicitProvider &&
    options.explicitProvider !== 'auto' &&
    parsed.provider !== options.explicitProvider
  ) {
    return {
      reuse: false,
      reason: `--provider ${options.explicitProvider} differs from voice.json (${parsed.provider})`,
    };
  }

  if (options.explicitVoice?.trim()) {
    const wanted = options.explicitVoice.trim();
    const recordedVoice = parsed.voice!.trim();
    if (recordedVoice !== wanted && !recordedVoice.endsWith(`:${wanted}`)) {
      return {
        reuse: false,
        reason: `--voice ${wanted} differs from voice.json (${recordedVoice})`,
      };
    }
  }

  // Verify the audio file exists and is non-empty
  const audioCandidates = [
    path.join(variantDir, 'voice.mp3'),
    path.join(variantDir, 'voice.wav'),
    ...(typeof parsed.audioPath === 'string' && parsed.audioPath.trim()
      ? [path.resolve(parsed.audioPath.trim())]
      : []),
  ];

  let foundAudioPath: string | null = null;
  for (const candidate of audioCandidates) {
    try {
      const info = await stat(candidate);
      if (info.isFile() && info.size > 0) {
        foundAudioPath = candidate;
        break;
      }
    } catch {
      // try next candidate
    }
  }

  if (!foundAudioPath) {
    return { reuse: false, reason: 'audio file referenced by voice.json is missing or empty' };
  }

  const reusedMeta: RepoVoiceoverMetadata = {
    ...(parsed as RepoVoiceoverMetadata),
    audioPath: foundAudioPath,
    srtPath,
    model:
      typeof parsed.model === 'string' && parsed.model.trim()
        ? parsed.model
        : parsed.provider!,
    rate: typeof parsed.rate === 'string' && parsed.rate.trim() ? parsed.rate : 'default',
    pitch: typeof parsed.pitch === 'string' && parsed.pitch.trim() ? parsed.pitch : 'default',
    spokenTextHash:
      typeof parsed.spokenTextHash === 'string' && parsed.spokenTextHash.trim()
        ? parsed.spokenTextHash
        : computeScriptHash(parsed.ttsSpokenText || parsed.script!.spokenScript),
    cacheHit: true,
    fallbackUsed: Boolean(parsed.fallbackUsed),
    fallbackReasons: Array.isArray(parsed.fallbackReasons) ? parsed.fallbackReasons : [],
  };

  return {
    reuse: true,
    audioPath: foundAudioPath,
    metadataPath,
    srtPath,
    metadata: reusedMeta,
  };
}

export function buildVoiceProvenance(metadata: RepoVoiceoverMetadata): VoiceProvenance {
  const measuredWpm = computeMeasuredWpmFromVoiceMetadata(metadata);
  const prosodyNote =
    metadata.provider === 'gemini-tts'
      ? 'rate mapped to qualitative style hint only; numeric rate and pitch are not applied by gemini-tts'
      : undefined;

  return {
    audioPath: metadata.audioPath,
    language: metadata.language,
    requestedMode: metadata.requestedProviderMode ?? 'auto',
    provider: metadata.provider,
    voice: metadata.voice,
    model: metadata.model,
    rate: metadata.rate,
    pitch: metadata.pitch,
    spokenTextHash: metadata.spokenTextHash,
    cacheHit: Boolean(metadata.cacheHit),
    fallbackUsed: Boolean(metadata.fallbackUsed || (metadata.fallbackReasons?.length ?? 0) > 0),
    fallbackReasons: (metadata.fallbackReasons ?? []).map((r) => ({
      provider: r.provider,
      category: r.category,
      reason: redactText(r.reason),
    })),
    ...(prosodyNote ? { prosodyNote } : {}),
    ...(measuredWpm !== undefined ? { measuredWpm } : {}),
  };
}

export function formatVoiceProvenanceSummary(entries: readonly VoiceProvenance[]): string {
  if (entries.length === 0) {
    return '=== Voice Provenance Summary ===\n(no voiceover files generated)';
  }
  const lines: string[] = ['=== Voice Provenance Summary ==='];
  for (const entry of entries) {
    const rateDisplay =
      entry.provider === 'gemini-tts'
        ? `${entry.rate} (style hint only; numeric rate not applied)`
        : entry.rate;
    const pitchDisplay =
      entry.provider === 'gemini-tts'
        ? `${entry.pitch} (not applied by gemini-tts)`
        : entry.pitch;
    const paceDisplay = entry.measuredWpm !== undefined ? ` | Pace: ${entry.measuredWpm} WPM` : '';
    lines.push(`- [${entry.language}] ${entry.audioPath}`);
    lines.push(
      `  Provider: ${entry.provider} | Voice: ${entry.voice} | Model: ${entry.model} | Rate: ${rateDisplay} | Pitch: ${pitchDisplay}${paceDisplay} | Cache: ${entry.cacheHit ? 'hit' : 'miss'} | TextHash: ${entry.spokenTextHash}`,
    );
    if (entry.fallbackUsed && entry.fallbackReasons.length > 0) {
      const reasons = entry.fallbackReasons
        .map((r) => `${r.provider} [${r.category}]: ${redactText(r.reason)}`)
        .join('; ');
      lines.push(`  Fallback: YES -> ${reasons}`);
    } else if (entry.fallbackUsed) {
      lines.push('  Fallback: YES');
    } else {
      lines.push('  Fallback: no');
    }
  }
  return lines.join('\n');
}

export interface EffectiveVoiceSettingsSummary {
  providerGlobal: VoiceProviderMode;
  providerEn: VoiceProviderMode;
  providerUr: VoiceProviderMode;
  cliProviderOverride?: VoiceProviderMode;
  chainEn: string[];
  chainUr: string[];
  edgeVoiceEn: string;
  edgeVoiceUr: string;
  geminiModel: string;
  geminiModelExplicitlySet: boolean;
  geminiVoice: string;
  geminiApiKeyConfigured: boolean;
  rateEn: string;
  rateUr: string;
  pitchEn: string;
  pitchUr: string;
  forceVoice: boolean;
  maxTtsCallsPerRun: number;
  maxGeminiTtsCallsPerRun: number;
  warnings: string[];
}

/**
 * Inspects effective voice settings (names only, never secret values) and returns
 * actionable startup warnings when Gemini TTS key or model configuration is missing.
 */
export function inspectEffectiveVoiceSettings(options: {
  providerGlobal?: VoiceProviderMode;
  providerEn?: VoiceProviderMode;
  providerUr?: VoiceProviderMode;
  cliProviderOverride?: VoiceProviderMode;
  voiceOverride?: string;
  rate?: string;
  pitch?: string;
  geminiApiKey?: string;
  geminiModel?: string;
  geminiVoice?: string;
  forceVoice?: boolean;
  maxTtsCallsPerRun?: number;
  maxGeminiTtsCallsPerRun?: number;
  edgeOptions?: EdgeTtsProviderOptions;
  piperOptions?: PiperTtsProviderOptions;
}): EffectiveVoiceSettingsSummary {
  const providerGlobal = options.providerGlobal ?? 'auto';
  const effectiveEn = resolveVoiceProviderModeForLanguage('en', {
    explicitMode: options.cliProviderOverride,
    providerEn: options.providerEn,
    providerUr: options.providerUr,
    fallbackMode: providerGlobal,
  });
  const effectiveUr = resolveVoiceProviderModeForLanguage('ur', {
    explicitMode: options.cliProviderOverride,
    providerEn: options.providerEn,
    providerUr: options.providerUr,
    fallbackMode: providerGlobal,
  });

  const geminiApiKeyConfigured = Boolean(options.geminiApiKey?.trim());
  const rawGeminiModel = options.geminiModel?.trim();
  const geminiModelExplicitlySet = Boolean(rawGeminiModel);
  const geminiModel = rawGeminiModel || DEFAULT_GEMINI_TTS_MODEL;
  const geminiVoice = options.geminiVoice?.trim() || DEFAULT_GEMINI_TTS_VOICE;

  const rateEn = normalizeVoiceRate(options.rate, 'en');
  const rateUr = normalizeVoiceRate(options.rate, 'ur');
  const pitchEn = normalizeVoicePitch(options.pitch, 'en');
  const pitchUr = normalizeVoicePitch(options.pitch, 'ur');

  const edgeVoiceEn = resolveVoiceForProvider('edge-tts', 'en', {
    voice: options.voiceOverride,
    edgeOptions: options.edgeOptions,
  });
  const edgeVoiceUr = resolveVoiceForProvider('edge-tts', 'ur', {
    voice: options.voiceOverride,
    edgeOptions: options.edgeOptions,
  });

  const chainEn = createDefaultProviders({
    language: 'en',
    providerMode: providerGlobal,
    providerEn: options.providerEn,
    providerUr: options.providerUr,
    explicitProviderMode: options.cliProviderOverride,
    edgeOptions: options.edgeOptions,
    piperOptions: options.piperOptions,
    geminiOptions: { model: geminiModel, voice: geminiVoice },
  }).map((p) => p.name);

  const chainUr = createDefaultProviders({
    language: 'ur',
    providerMode: providerGlobal,
    providerEn: options.providerEn,
    providerUr: options.providerUr,
    explicitProviderMode: options.cliProviderOverride,
    edgeOptions: options.edgeOptions,
    piperOptions: options.piperOptions,
    geminiOptions: { model: geminiModel, voice: geminiVoice },
  }).map((p) => p.name);

  const maxTtsCallsPerRun = Math.max(1, Math.floor(options.maxTtsCallsPerRun ?? DEFAULT_MAX_TTS_CALLS_PER_RUN));
  const maxGeminiTtsCallsPerRun = Math.max(
    1,
    Math.floor(options.maxGeminiTtsCallsPerRun ?? DEFAULT_MAX_GEMINI_TTS_CALLS_PER_RUN),
  );

  const warnings: string[] = [];
  const geminiLangs = [
    ...(chainEn[0] === 'gemini-tts' ? ['en'] : []),
    ...(chainUr[0] === 'gemini-tts' ? ['ur'] : []),
  ];

  if (!geminiApiKeyConfigured) {
    if (geminiLangs.length > 0) {
      warnings.push(
        `GEMINI_API_KEY is missing; Gemini TTS is selected for [${geminiLangs.join(', ')}] and will fall back to edge-tts/piper.`,
      );
    } else {
      warnings.push('GEMINI_API_KEY is missing; Gemini TTS is unavailable.');
    }
  }

  if (!geminiModelExplicitlySet) {
    warnings.push(
      `GEMINI_TTS_MODEL is not explicitly set; using default model "${DEFAULT_GEMINI_TTS_MODEL}".`,
    );
  }

  if (geminiLangs.length > 1 && maxGeminiTtsCallsPerRun < geminiLangs.length) {
    warnings.push(
      `Both [${geminiLangs.join(', ')}] select gemini-tts primary, but MAX_GEMINI_TTS_CALLS_PER_RUN=${maxGeminiTtsCallsPerRun}; raise it to ${geminiLangs.length} if rendering both uncached variants in one run.`,
    );
  }

  return {
    providerGlobal,
    providerEn: effectiveEn,
    providerUr: effectiveUr,
    ...(options.cliProviderOverride ? { cliProviderOverride: options.cliProviderOverride } : {}),
    chainEn,
    chainUr,
    edgeVoiceEn,
    edgeVoiceUr,
    geminiModel,
    geminiModelExplicitlySet,
    geminiVoice,
    geminiApiKeyConfigured,
    rateEn,
    rateUr,
    pitchEn,
    pitchUr,
    forceVoice: Boolean(options.forceVoice),
    maxTtsCallsPerRun,
    maxGeminiTtsCallsPerRun,
    warnings,
  };
}

export function formatVoiceStartupCheck(summary: EffectiveVoiceSettingsSummary): string {
  const lines: string[] = [
    '=== Voice Settings Startup Check ===',
    `Providers: en=${summary.providerEn} [${summary.chainEn.join(' -> ')}] | ur=${summary.providerUr} [${summary.chainUr.join(' -> ')}]${summary.cliProviderOverride ? ` (CLI override: ${summary.cliProviderOverride})` : ''}`,
    `Voices:    edge(en)=${summary.edgeVoiceEn}, edge(ur)=${summary.edgeVoiceUr}, gemini=${summary.geminiModel}:${summary.geminiVoice}`,
    `Gemini:    GEMINI_API_KEY=${summary.geminiApiKeyConfigured ? 'configured' : 'MISSING'} | GEMINI_TTS_MODEL=${summary.geminiModel}${summary.geminiModelExplicitlySet ? '' : ' (default)'}`,
    `Prosody:   en(rate=${summary.rateEn}, pitch=${summary.pitchEn}) | ur(rate=${summary.rateUr}, pitch=${summary.pitchUr})`,
    `Cache/Cap: forceVoice=${summary.forceVoice ? 'true' : 'false'} | maxTtsCalls=${summary.maxTtsCallsPerRun} | maxGeminiTtsCalls=${summary.maxGeminiTtsCallsPerRun}`,
  ];
  for (const warning of summary.warnings) {
    lines.push(`WARNING: ${warning}`);
  }
  return lines.join('\n');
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
  const spokenTextHash = computeScriptHash(ttsSpokenText);

  const edgeOptions: EdgeTtsProviderOptions = { ...options.edgeOptions, rate, pitch };
  const piperOptions: PiperTtsProviderOptions = { ...options.piperOptions, rate };
  const geminiOptions: GeminiTtsProviderOptions = { ...options.geminiOptions, rate };

  const requestedProviderMode = resolveVoiceProviderModeForLanguage(script.language, {
    explicitMode: options.explicitProviderMode,
    providerEn: options.providerEn,
    providerUr: options.providerUr,
    fallbackMode: options.providerMode,
  });

  const providerChain =
    options.providers && options.providers.length > 0
      ? [...options.providers]
      : createDefaultProviders({
          language: script.language,
          providerMode: options.providerMode,
          providerEn: options.providerEn,
          providerUr: options.providerUr,
          explicitProviderMode: options.explicitProviderMode,
          edgeOptions,
          piperOptions,
          geminiOptions,
          geminiOnly: options.geminiOnly,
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
    const plannedFingerprint = buildExpectedVoiceFingerprint({
      language: script.language,
      ttsSpokenText,
      primaryProviderName: plannedProvider,
      voice: options.voice,
      rate,
      pitch,
      edgeOptions,
      piperOptions,
      geminiOptions,
    });
    const plannedCacheKey = computeVoiceCacheKey({
      spokenText: ttsSpokenText,
      provider: plannedFingerprint.provider,
      voice: plannedFingerprint.voice,
      model: plannedFingerprint.model,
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
      provider: plannedFingerprint.provider,
      voice: plannedFingerprint.voice,
      model: plannedFingerprint.model,
      language: script.language,
      rate,
      pitch,
      spokenTextHash,
      ...(options.briefHash ? { briefHash: options.briefHash } : {}),
      ...(options.scriptSource ? { scriptSource: options.scriptSource } : {}),
      requestedProviderMode,
      loudnessLufs: TARGET_LOUDNESS_LUFS,
      twoPassLoudnorm: true,
      durationMs: estimatedDurationMs,
      timingSource: 'estimated',
      timingNote:
        'DRY_RUN=true: audio synthesis, cache writes, and ffmpeg normalization/silencedetect were skipped; timings are estimated.',
      cacheHit: false,
      cacheKey: plannedCacheKey,
      fallbackUsed: false,
      fallbackReasons: [],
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

  const forceVoice = Boolean(options.forceVoice);
  const cacheReadEnabled = !options.disableCache && !forceVoice;
  const cacheWriteEnabled = !options.disableCache;
  const cacheIndex = cacheReadEnabled || cacheWriteEnabled ? await loadVoiceCacheIndex(outDir) : null;
  const ttsBudget = options.ttsBudget;

  if (forceVoice) {
    options.onInfo?.('--force-voice enabled: bypassing all cached voiceovers and regenerating fresh audio.');
  } else if (cacheReadEnabled && providerChain[0]) {
    const expectedPrimary = buildExpectedVoiceFingerprint({
      language: script.language,
      ttsSpokenText,
      primaryProviderName: providerChain[0].name,
      voice: options.voice,
      rate,
      pitch,
      edgeOptions,
      piperOptions,
      geminiOptions,
    });
    const expectedPrimaryKey = computeVoiceCacheKey({
      spokenText: ttsSpokenText,
      provider: expectedPrimary.provider,
      voice: expectedPrimary.voice,
      model: expectedPrimary.model,
      rate: expectedPrimary.rate,
      pitch: expectedPrimary.pitch,
    });
    const hasRawCacheEntry = Boolean(cacheIndex?.entries[expectedPrimaryKey]);

    try {
      const existingRaw = await readFile(metadataPath, 'utf8');
      const existingMeta = JSON.parse(existingRaw) as Partial<RepoVoiceoverMetadata>;
      const matchCheck = doesVoiceMetadataMatchSettings(existingMeta, expectedPrimary);
      if (matchCheck.matches && existingMeta.version === 1) {
        if (!hasRawCacheEntry) {
          await access(audioPath);
          await access(srtPath);
          options.onInfo?.(
            `Reusing verified voiceover at ${audioPath} (all 6 settings match: provider=${expectedPrimary.provider}, voice=${expectedPrimary.voice}, model=${expectedPrimary.model}, rate=${expectedPrimary.rate}, pitch=${expectedPrimary.pitch}, hash=${expectedPrimary.spokenTextHash}).`,
          );
          const reusedMeta: RepoVoiceoverMetadata = {
            ...(existingMeta as RepoVoiceoverMetadata),
            audioPath,
            srtPath,
            requestedProviderMode,
            cacheHit: true,
            fallbackUsed: Boolean(existingMeta.fallbackUsed),
            fallbackReasons: Array.isArray(existingMeta.fallbackReasons)
              ? existingMeta.fallbackReasons
              : [],
          };
          return {
            dryRun: false,
            audioPath,
            metadataPath,
            srtPath,
            metadata: reusedMeta,
          };
        }
      } else {
        options.onInfo?.(
          `Existing voiceover at ${metadataPath} is stale (${matchCheck.mismatches.join('; ')}); regenerating.`,
        );
      }
    } catch {
      // No reusable existing voiceover sidecar/audio at target path
    }
  }

  const synth = await synthesizeVoiceover(ttsSpokenText, {
    language: script.language,
    voice: options.voice,
    rate,
    pitch,
    format: ext,
    providerMode: options.providerMode,
    providerEn: options.providerEn,
    providerUr: options.providerUr,
    explicitProviderMode: options.explicitProviderMode,
    providers: providerChain,
    edgeOptions,
    piperOptions,
    geminiOptions,
    ttsBudget,
    retryAttempts: options.retryAttempts,
    retryBaseDelayMs: options.retryBaseDelayMs,
    sleepFn: options.sleepFn,
    onInfo: options.onInfo,
    onWarning: options.onWarning,
    beforeProvider:
      cacheReadEnabled && cacheIndex
        ? async (provider) => {
            const expected = buildExpectedVoiceFingerprint({
              language: script.language,
              ttsSpokenText,
              primaryProviderName: provider.name,
              voice: options.voice,
              rate,
              pitch,
              edgeOptions,
              piperOptions,
              geminiOptions,
            });
            const key = computeVoiceCacheKey({
              spokenText: ttsSpokenText,
              provider: expected.provider,
              voice: expected.voice,
              model: expected.model,
              rate: expected.rate,
              pitch: expected.pitch,
            });

            // Strict 6-field cache match: provider, voice, model, rate, pitch, spokenTextHash
            const exactHit = await tryReadCachedSynthesis(outDir, cacheIndex.entries[key], expected);
            if (exactHit) {
              return { action: 'cache-hit', result: exactHit };
            }

            return { action: 'proceed' };
          }
        : undefined,
  });

  const resolvedModel =
    synth.model?.trim() ||
    resolveModelForProvider(synth.provider, synth.language, {
      voice: options.voice,
      edgeOptions,
      piperOptions,
      geminiOptions,
    });

  const finalCacheKey = computeVoiceCacheKey({
    spokenText: ttsSpokenText,
    provider: synth.provider,
    voice: synth.voice,
    model: resolvedModel,
    rate,
    pitch,
  });

  if (cacheWriteEnabled && cacheIndex && !synth.cacheHit) {
    await persistCachedSynthesis(
      outDir,
      cacheIndex,
      finalCacheKey,
      spokenTextHash,
      resolvedModel,
      rate,
      pitch,
      { ...synth, model: resolvedModel },
    );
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
    : synth.timingSource === 'provider'
      ? alignCaptionTokensToProviderWords(
          captionText,
          spokenWords,
          finalDurationMs,
          script.language,
          dictionary,
        )
      : estimateWordTimestamps(captionText, finalDurationMs);
  let speechSegmentCount: number | undefined;

  // When the TTS provider did not return real word boundaries (e.g. Gemini TTS or Piper),
  // improve caption sync using Whisper (if CAPTION_ALIGN=whisper) or ffmpeg silencedetect (default).
  let alignedUrduCaptionWords: WordTimestamp[] | undefined;
  if (captionAlign === 'aligner' && synth.timingSource !== 'provider') {
    // Decision 18: word timing from tools/align.py (faster-whisper) + the sync-QA gate.
    // Throws SyncQaError (aligner unavailable / out of sync); never falls back to silencedetect.
    const aligned = await alignVoiceCaptions({
      audioPath: normalized.outputPath,
      language: script.language,
      ttsSpokenText,
      shots: script.shots,
      durationMs: finalDurationMs,
      runner: {
        runCommand,
        pythonBin: options.alignerOptions?.pythonBin,
        model: options.alignerOptions?.model,
        ffmpegPath: options.ffmpegPath,
      },
      onInfo: options.onInfo,
    });
    captionWords = aligned.captionWords;
    timedShots = aligned.timedShots;
    alignedUrduCaptionWords = aligned.urduCaptionWords;
    timingSource = 'aligner';
    timingNote = aligned.note;
    options.onInfo?.(timingNote);
  } else if (synth.timingSource !== 'provider') {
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
        const targetBlockCount = countCaptionSentenceBlocks(script.shots);
        const detected = await detectSpeechSegmentsAdaptive(
          normalized.outputPath,
          targetBlockCount,
          {
            ffmpegPath: options.ffmpegPath,
            totalDurationMs: finalDurationMs,
            runCommand,
          },
        );
        speechSegmentCount = detected.speechSegments.length;

        // If adaptive silencedetect retries still did not match block count, try optional Whisper
        // when available; otherwise keep closest silencedetect anchoring and emit a clear warning.
        let resolvedByFallbackWhisper = false;
        if (!detected.matched && captionAlign !== 'whisper') {
          const triedSummary = detected.triedThresholds
            .map((t) => `${t.noiseDb}dB/d=${t.minSilenceSec}->${t.segmentCount}`)
            .join(', ');

          const hasExplicitWhisperConfig = Boolean(
            (options.whisperOptions?.whisperBin && options.whisperOptions?.whisperModelPath) ||
              options.whisperOptions?.pythonBin ||
              options.whisperOptions?.fasterWhisperModel,
          );
          const canProbeWhisper = !options.runCommand || hasExplicitWhisperConfig;

          if (canProbeWhisper) {
            const avail = await isWhisperAlignerAvailable({
              whisperBin: options.whisperOptions?.whisperBin,
              whisperModelPath: options.whisperOptions?.whisperModelPath,
              pythonBin: options.whisperOptions?.pythonBin,
              runCommand,
            });
            if (avail.available) {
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
                  timingNote = `silencedetect remained mismatched after ${detected.attempts} attempts (${triedSummary} for ${targetBlockCount} blocks); aligned ${captionWords.length} caption words via ${whisperRes.engine}.`;
                  options.onInfo?.(timingNote);
                  resolvedByFallbackWhisper = true;
                }
              } catch (whisperErr) {
                options.onWarning?.(
                  `silencedetect segment count mismatch (${detected.speechSegments.length} segments vs ${targetBlockCount} sentence blocks after ${detected.attempts} attempts: ${triedSummary}); optional Whisper fallback failed (${redactErrorMessage(whisperErr)}) — keeping silencedetect anchoring.`,
                );
              }
            } else {
              options.onWarning?.(
                `silencedetect segment count mismatch (${detected.speechSegments.length} segments vs ${targetBlockCount} sentence blocks after ${detected.attempts} attempts: ${triedSummary}); optional Whisper aligner not available — keeping silencedetect anchoring (consider CAPTION_ALIGN=whisper or npm run voice:sync-check).`,
              );
            }
          } else {
            options.onWarning?.(
              `silencedetect segment count mismatch (${detected.speechSegments.length} segments vs ${targetBlockCount} sentence blocks after ${detected.attempts} attempts: ${triedSummary}); optional Whisper aligner not configured — keeping silencedetect anchoring.`,
            );
          }
        }

        if (!resolvedByFallbackWhisper && detected.speechSegments.length > 0) {
          const anchored = anchorCaptionsToSpeechSegments(
            script.shots,
            detected.speechSegments,
            detected.durationMs ?? finalDurationMs,
          );
          if (anchored.words.length > 0) {
            timedShots = anchored.timedShots;
            captionWords = anchored.words;
            timingSource = 'silencedetect';
            const thresholdTag = `${detected.usedThreshold.noiseDb}dB, d=${detected.usedThreshold.minSilenceSec}s`;
            const attemptTag =
              detected.attempts > 1 ? ` after ${detected.attempts} adaptive attempts` : '';
            timingNote = `Anchored ${anchored.unitRanges.length} caption sentence blocks to ${detected.speechSegments.length} ffmpeg silencedetect speech segments (${thresholdTag}${attemptTag}; ${detected.silences.length} silences detected) and distributed words by character weight.`;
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
    ? (alignedUrduCaptionWords ?? buildUrduCaptionWordsFromTimedShots(timedShots))
    : undefined;

  const fallbackReasons = synth.fallbackReasons ?? [];
  const fallbackUsed = Boolean(synth.fallbackUsed || fallbackReasons.length > 0);

  const metadata: RepoVoiceoverMetadata = {
    version: 1,
    repoName: slug,
    ...(variantSubdir ? { variantSubdir } : {}),
    generatedAt: new Date().toISOString(),
    audioPath: normalized.outputPath,
    srtPath,
    provider: synth.provider,
    voice: synth.voice,
    model: resolvedModel,
    language: synth.language,
    rate,
    pitch,
    spokenTextHash,
    ...(options.briefHash ? { briefHash: options.briefHash } : {}),
    ...(options.scriptSource ? { scriptSource: options.scriptSource } : {}),
    requestedProviderMode,
    loudnessLufs: normalized.targetLufs,
    twoPassLoudnorm: normalized.twoPass,
    durationMs: finalDurationMs,
    timingSource,
    timingNote,
    cacheHit: Boolean(synth.cacheHit),
    cacheKey: finalCacheKey,
    fallbackUsed,
    ...(synth.fallbackFrom && synth.fallbackFrom.length > 0
      ? { fallbackFrom: synth.fallbackFrom }
      : {}),
    fallbackReasons,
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
