import { execFile as execFileCallback } from 'node:child_process';
import { access, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { EdgeTTS } from 'node-edge-tts';
import { sanitizeRepoSlug } from './card.js';
import { redactErrorMessage } from './redact.js';
import type { NarrationScript, NarrationShot, VoiceLanguage } from './script.js';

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

export const DEFAULT_EDGE_VOICES: Record<VoiceLanguage, { voice: string; locale: string }> = {
  en: { voice: 'en-US-AndrewNeural', locale: 'en-US' },
  ur: { voice: 'ur-PK-AsadNeural', locale: 'ur-PK' },
  'roman-ur': { voice: 'ur-PK-AsadNeural', locale: 'ur-PK' },
};

export const VOICE_PROVIDER_MODES = ['auto', 'edge-tts', 'piper'] as const;
export type VoiceProviderMode = (typeof VOICE_PROVIDER_MODES)[number];
export type TtsAudioFormat = 'mp3' | 'wav';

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
  timingSource: 'provider' | 'estimated';
  timingNote?: string;
}

export interface TtsProvider {
  readonly name: string;
  readonly supportsWordTimestamps: boolean;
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
  throw new Error(
    `Unsupported VOICE_PROVIDER "${raw}". Supported values: auto, edge-tts, piper.`,
  );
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

    // Weight by character length (bounded so short/long tokens remain realistic)
    const charCount = [...cleanWord].length;
    const baseWeight = Math.max(2, Math.min(14, charCount));

    let pauseWeight = 0.5; // standard inter-word breath
    if (/[.!?۔]+["'”’)]*$/.test(raw)) {
      pauseWeight = 3.2; // sentence boundary pause
    } else if (/[,;:،]+["'”’)]*$/.test(raw)) {
      pauseWeight = 1.8; // clause pause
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

  // Enforce strict monotonic ordering across adjacent cues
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

  // Repair zero-duration or inverted intervals (common on mixed-script Urdu/English voices)
  for (let i = 0; i < cleaned.length; i += 1) {
    const curr = cleaned[i]!;
    const next = cleaned[i + 1];
    if (curr.endMs <= curr.startMs) {
      const ceiling = next ? Math.max(curr.startMs + 20, next.startMs - 10) : safeDurationMs;
      curr.endMs = Math.min(safeDurationMs, Math.max(curr.startMs + 20, Math.min(curr.startMs + 240, ceiling)));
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
 * the synthesized word timeline (or proportional word-count fractions if needed).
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

  const shotWordCounts = shots.map((s) => Math.max(1, tokenizeSpokenWords(s.text).length));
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
            Math.max(startWordIdx, Math.floor(((wordOffset + count) / totalShotWords) * words.length) - 1),
          );

      startMs = isFirst ? 0 : (timed[i - 1]?.endMs ?? words[startWordIdx]!.startMs);
      endMs = isLast
        ? safeTotalMs
        : Math.max(startMs + 200, words[endWordIdx]!.endMs);
    } else {
      startMs = isFirst ? 0 : Math.round((wordOffset / totalShotWords) * safeTotalMs);
      endMs = isLast ? safeTotalMs : Math.round(((wordOffset + count) / totalShotWords) * safeTotalMs);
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
  options: { maxWordsPerCue?: number; maxCharsPerCue?: number } = {},
): string {
  const maxWords = Math.max(1, options.maxWordsPerCue ?? 5);
  const maxChars = Math.max(12, options.maxCharsPerCue ?? 34);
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
    const nextChars = charCount + (batch.length > 0 ? 1 : 0) + word.word.length;
    if (batch.length > 0 && (batch.length >= maxWords || nextChars > maxChars)) {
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
  timeoutMs?: number;
  proxy?: string;
}

export class EdgeTtsProvider implements TtsProvider {
  readonly name = 'edge-tts';
  readonly supportsWordTimestamps = true;

  private readonly defaultVoiceEn: string;
  private readonly defaultVoiceUr: string;
  private readonly voiceOverride?: string;
  private readonly timeoutMs: number;
  private readonly proxy?: string;

  constructor(options: EdgeTtsProviderOptions = {}) {
    this.defaultVoiceEn = options.defaultVoiceEn?.trim() || DEFAULT_EDGE_VOICES.en.voice;
    this.defaultVoiceUr = options.defaultVoiceUr?.trim() || DEFAULT_EDGE_VOICES.ur.voice;
    this.voiceOverride = options.voiceOverride?.trim() || undefined;
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.proxy = options.proxy?.trim() || undefined;
  }

  resolveVoiceAndLocale(language: VoiceLanguage, explicitVoice?: string): { voice: string; locale: string } {
    const chosen =
      explicitVoice?.trim() ||
      this.voiceOverride ||
      (language === 'en' ? this.defaultVoiceEn : this.defaultVoiceUr);

    const localeMatch = chosen.match(/^([a-z]{2,3}-[A-Z]{2})-/);
    const locale = localeMatch?.[1] ?? DEFAULT_EDGE_VOICES[language].locale;
    return { voice: chosen, locale };
  }

  async isAvailable(): Promise<boolean> {
    // Pure Node.js WebSocket client; available whenever outbound HTTPS/WSS is permitted
    return true;
  }

  async synthesize(request: TtsSynthesizeRequest): Promise<TtsSynthesizeResult> {
    const trimmedText = request.text.trim();
    if (!trimmedText) {
      throw new Error('EdgeTtsProvider: narration text must not be empty.');
    }

    const { voice, locale } = this.resolveVoiceAndLocale(request.language, request.voice);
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
      rate: request.rate ?? 'default',
      pitch: request.pitch ?? 'default',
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
        `Edge TTS synthesis failed for voice "${voice}": ${redactErrorMessage(error)}`,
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
      timingSource: normalizedTiming.timingSource,
      timingNote: normalizedTiming.timingNote,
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

  private readonly piperBin: string;
  private readonly modelPath?: string;
  private readonly modelPathEn?: string;
  private readonly modelPathUr?: string;
  private readonly timeoutMs: number;
  private readonly runCommand: CommandRunner;

  constructor(options: PiperTtsProviderOptions = {}) {
    this.piperBin = options.piperBin?.trim() || 'piper';
    this.modelPath = options.modelPath?.trim() || undefined;
    this.modelPathEn = options.modelPathEn?.trim() || undefined;
    this.modelPathUr = options.modelPathUr?.trim() || undefined;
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
    if ((language === 'ur' || language === 'roman-ur') && this.modelPathUr) {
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

    const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'social-autopilot-piper-'));
    const outWav = path.join(tmpDir, 'piper.wav');

    try {
      try {
        await this.runCommand(
          this.piperBin,
          ['--model', modelPath, '--output_file', outWav],
          { input: `${trimmedText}\n`, timeoutMs: this.timeoutMs },
        );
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
        Math.round((tokenizeSpokenWords(trimmedText).length / 150) * 60 * 1000),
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

/**
 * Extracts the JSON summary block emitted by ffmpeg's `loudnorm=print_format=json` pass.
 */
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
    // Reject non-finite values like "-inf" (e.g., silent audio)
    if ([inputI, inputTp, inputLra, inputThresh, targetOffset].some((v) => !Number.isFinite(Number(v)))) {
      return null;
    }

    return { inputI, inputTp, inputLra, inputThresh, targetOffset };
  } catch {
    return null;
  }
}

/**
 * Parses duration (e.g., `Duration: 00:00:36.42` or `time=00:00:36.42`) from ffmpeg stderr.
 */
export function parseFfmpegDurationMs(stderr: string): number | null {
  const match = stderr.match(/Duration:\s*(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)/);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  if (![hours, minutes, seconds].every(Number.isFinite)) return null;
  return Math.round(((hours * 3600) + (minutes * 60) + seconds) * 1000);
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
    format === 'wav'
      ? ['-c:a', 'pcm_s16le']
      : ['-c:a', 'libmp3lame', '-b:a', audioBitrate];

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
// High-Level Pluggable Synthesis & Repo Voiceover Pipeline
// ============================================================================

export interface SynthesizeVoiceoverOptions {
  language: VoiceLanguage;
  voice?: string;
  format?: TtsAudioFormat;
  providerMode?: VoiceProviderMode;
  providers?: readonly TtsProvider[];
  edgeOptions?: EdgeTtsProviderOptions;
  piperOptions?: PiperTtsProviderOptions;
  onWarning?: (message: string) => void;
}

export function createDefaultProviders(options: {
  providerMode?: VoiceProviderMode;
  edgeOptions?: EdgeTtsProviderOptions;
  piperOptions?: PiperTtsProviderOptions;
} = {}): TtsProvider[] {
  const mode = options.providerMode ?? 'auto';
  const edge = new EdgeTtsProvider(options.edgeOptions);
  const piper = new PiperTtsProvider(options.piperOptions);

  if (mode === 'edge-tts') return [edge];
  if (mode === 'piper') return [piper];
  return [edge, piper];
}

export async function synthesizeVoiceover(
  text: string,
  options: SynthesizeVoiceoverOptions,
): Promise<TtsSynthesizeResult> {
  const providers =
    options.providers && options.providers.length > 0
      ? [...options.providers]
      : createDefaultProviders({
          providerMode: options.providerMode,
          edgeOptions: options.edgeOptions,
          piperOptions: options.piperOptions,
        });

  const failures: string[] = [];

  for (const provider of providers) {
    try {
      const available = await provider.isAvailable(options.language);
      if (!available) {
        const reason = `${provider.name}: unavailable in current environment`;
        failures.push(reason);
        options.onWarning?.(`Skipping TTS provider ${provider.name} (not available).`);
        continue;
      }

      return await provider.synthesize({
        text,
        language: options.language,
        voice: options.voice,
        format: options.format,
      });
    } catch (error) {
      const reason = `${provider.name}: ${redactErrorMessage(error)}`;
      failures.push(reason);
      options.onWarning?.(`TTS provider "${provider.name}" failed; trying fallback if configured. (${reason})`);
    }
  }

  throw new Error(`All configured TTS providers failed:\n- ${failures.join('\n- ')}`);
}

export interface RepoVoiceoverMetadata {
  version: 1;
  repoName: string;
  generatedAt: string;
  audioPath: string;
  srtPath: string;
  provider: string;
  voice: string;
  language: VoiceLanguage;
  loudnessLufs: number;
  twoPassLoudnorm: boolean;
  durationMs: number;
  timingSource: 'provider' | 'estimated';
  timingNote?: string;
  script: NarrationScript;
  timedShots: TimedNarrationShot[];
  words: WordTimestamp[];
}

export interface GenerateRepoVoiceoverOptions {
  mediaDir?: string;
  dryRun?: boolean;
  voice?: string;
  format?: TtsAudioFormat;
  providerMode?: VoiceProviderMode;
  providers?: readonly TtsProvider[];
  edgeOptions?: EdgeTtsProviderOptions;
  piperOptions?: PiperTtsProviderOptions;
  ffmpegPath?: string;
  runCommand?: CommandRunner;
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
  const outDir = path.join(mediaRoot, slug);
  const ext: TtsAudioFormat = options.format ?? 'mp3';
  const audioPath = path.join(outDir, `voice.${ext}`);
  const metadataPath = path.join(outDir, 'voice.json');
  const srtPath = path.join(outDir, 'captions.srt');

  if (options.dryRun) {
    const estimatedDurationMs = Math.round(script.estimatedDurationSec * 1000);
    const words = estimateWordTimestamps(script.fullScript, estimatedDurationMs);
    const timedShots = alignShotTimings(script.shots, words, estimatedDurationMs);
    const defaultEdge = DEFAULT_EDGE_VOICES[script.language];
    const metadata: RepoVoiceoverMetadata = {
      version: 1,
      repoName: slug,
      generatedAt: new Date().toISOString(),
      audioPath,
      srtPath,
      provider: options.providerMode === 'piper' ? 'piper' : 'edge-tts',
      voice: options.voice?.trim() || defaultEdge.voice,
      language: script.language,
      loudnessLufs: TARGET_LOUDNESS_LUFS,
      twoPassLoudnorm: true,
      durationMs: estimatedDurationMs,
      timingSource: 'estimated',
      timingNote: 'DRY_RUN=true: audio synthesis and ffmpeg normalization were skipped; timings are estimated.',
      script,
      timedShots,
      words,
    };

    return {
      dryRun: true,
      audioPath,
      metadataPath,
      srtPath,
      metadata,
    };
  }

  const synth = await synthesizeVoiceover(script.fullScript, {
    language: script.language,
    voice: options.voice,
    format: ext,
    providerMode: options.providerMode,
    providers: options.providers,
    edgeOptions: options.edgeOptions,
    piperOptions: options.piperOptions,
    onWarning: options.onWarning,
  });

  const normalized = await normalizeAudioLoudness(synth.audio, synth.format, audioPath, {
    ffmpegPath: options.ffmpegPath,
    targetLufs: TARGET_LOUDNESS_LUFS,
    truePeakDb: TARGET_TRUE_PEAK_DB,
    lraLu: TARGET_LRA_LU,
    runCommand: options.runCommand,
  });

  const finalDurationMs = normalized.durationMs ?? synth.durationMs;
  const words =
    synth.timingSource === 'estimated' && normalized.durationMs && normalized.durationMs !== synth.durationMs
      ? estimateWordTimestamps(script.fullScript, finalDurationMs)
      : synth.words;
  const timedShots = alignShotTimings(script.shots, words, finalDurationMs);

  const metadata: RepoVoiceoverMetadata = {
    version: 1,
    repoName: slug,
    generatedAt: new Date().toISOString(),
    audioPath: normalized.outputPath,
    srtPath,
    provider: synth.provider,
    voice: synth.voice,
    language: synth.language,
    loudnessLufs: normalized.targetLufs,
    twoPassLoudnorm: normalized.twoPass,
    durationMs: finalDurationMs,
    timingSource: synth.timingSource,
    timingNote: synth.timingNote,
    script,
    timedShots,
    words,
  };

  await mkdir(outDir, { recursive: true });
  await writeFile(metadataPath, `${JSON.stringify(metadata, null, 2)}\n`, 'utf8');
  await writeFile(srtPath, formatSrtFromWords(words), 'utf8');

  return {
    dryRun: false,
    audioPath: normalized.outputPath,
    metadataPath,
    srtPath,
    metadata,
  };
}
