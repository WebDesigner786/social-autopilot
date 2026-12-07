/**
 * Runs the caption aligner (tools/align.py, faster-whisper, MIT) for one voiceover and applies the
 * sync-QA gate (decision 18). Ladder: full-audio alignment -> re-align sentence by sentence -> throw
 * SyncQaError('out-of-sync') so the caller can try one new voice take, then skip the video.
 * If the aligner cannot run at all: SyncQaError('aligner-unavailable') (skip the video, post cards).
 * silencedetect is never used for published timing.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  alignRecognizedToScript,
  anchoredShare,
  silencesFromEnergy,
  tokenizeSpokenForAlignment,
  transferTimes,
  type AlignedWord,
  type EnergyEnvelope,
  type RecognizedWord,
} from './caption-align.js';
import { redactErrorMessage } from './redact.js';
import type { NarrationShot, VoiceLanguage } from './script.js';
import { evaluateSyncQa, SyncQaError, type SyncQaResult } from './sync-qa.js';
import { cleanCaptionWordToken, type CommandRunner, type TimedNarrationShot, type WordTimestamp } from './voice.js';

export const DEFAULT_ALIGN_MODEL = 'small';
export const ALIGN_TIMEOUT_MS = 300_000;

const ALIGN_SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'tools', 'align.py');

export interface AlignerOutput {
  words: RecognizedWord[];
  envelope: EnergyEnvelope;
  runtimeMs: number;
  model: string;
}

export interface AlignerRunOptions {
  runCommand: CommandRunner;
  pythonBin?: string;
  model?: string;
  ffmpegPath?: string;
}

export function defaultAlignPython(): string {
  return process.platform === 'win32' ? 'python' : 'python3';
}

export function parseAlignerOutput(stdout: string): AlignerOutput {
  const parsed = JSON.parse(stdout) as {
    words?: RecognizedWord[];
    frameMs?: number;
    energyDb?: number[];
    runtimeMs?: number;
    model?: string;
  };
  if (!Array.isArray(parsed.words)) throw new Error('aligner output has no words');
  return {
    words: parsed.words.filter((w) => typeof w.word === 'string' && Number.isFinite(w.startMs) && Number.isFinite(w.endMs)),
    envelope: { frameMs: parsed.frameMs ?? 10, energyDb: parsed.energyDb ?? [] },
    runtimeMs: parsed.runtimeMs ?? 0,
    model: parsed.model ?? 'unknown',
  };
}

export async function runAligner(
  audioPath: string,
  language: 'en' | 'ur',
  options: AlignerRunOptions,
  clips?: ReadonlyArray<{ startMs: number; endMs: number }>,
): Promise<AlignerOutput> {
  const args = [ALIGN_SCRIPT, '--audio', audioPath, '--lang', language, '--model', options.model || DEFAULT_ALIGN_MODEL];
  if (clips && clips.length > 0) args.push('--clips', clips.map((c) => `${Math.round(c.startMs)}-${Math.round(c.endMs)}`).join(','));
  const res = await options.runCommand(options.pythonBin || defaultAlignPython(), args, { timeoutMs: ALIGN_TIMEOUT_MS });
  return parseAlignerOutput(res.stdout);
}

/** Display tokens exactly as the renderer tokenises them (whitespace split + cleanCaptionWordToken). */
export function displayTokens(text: string): string[] {
  return text
    .trim()
    .split(/\s+/)
    .map((raw) => cleanCaptionWordToken(raw))
    .filter((t) => t.length > 0);
}

export interface AlignedCaptions {
  captionWords: WordTimestamp[];
  urduCaptionWords?: WordTimestamp[];
  timedShots: TimedNarrationShot[];
  qa: SyncQaResult;
  heardShare: number;
  realigned: boolean;
  note: string;
}

function strip(words: readonly AlignedWord[]): WordTimestamp[] {
  return words.map(({ word, startMs, endMs }) => ({ word, startMs, endMs }));
}

function buildFromRecognized(
  recognized: readonly RecognizedWord[],
  envelope: EnergyEnvelope,
  ttsSpokenText: string,
  shots: readonly NarrationShot[],
  durationMs: number,
  isUrdu: boolean,
) {
  const env = envelope.energyDb.length > 0 ? envelope : undefined;
  const spoken = alignRecognizedToScript(recognized, tokenizeSpokenForAlignment(ttsSpokenText), durationMs, env);
  const perShotCaption = shots.map((s) => displayTokens(s.text));
  const captionAligned = transferTimes(spoken, perShotCaption.flat(), durationMs, env);
  const urduAligned = isUrdu ? transferTimes(spoken, shots.flatMap((s) => displayTokens(s.spokenText || s.text)), durationMs, env) : undefined;

  const timedShots: TimedNarrationShot[] = [];
  let k = 0;
  shots.forEach((shot, i) => {
    const n = perShotCaption[i]!.length;
    const first = captionAligned[k];
    const last = captionAligned[k + n - 1];
    const prevEnd = timedShots.at(-1)?.endMs ?? 0;
    const startMs = first ? first.startMs : prevEnd;
    const endMs = Math.max(startMs + 100, last ? last.endMs : startMs + 100);
    timedShots.push({ ...shot, startMs, endMs, startSec: Number((startMs / 1000).toFixed(2)), endSec: Number((endMs / 1000).toFixed(2)) });
    k += n;
  });

  // Gate the words viewers see: Urdu script for Urdu, otherwise the caption text.
  const shown = urduAligned ?? captionAligned;
  const qa = evaluateSyncQa({ words: shown, totalDurationMs: durationMs, ...(env ? { silences: silencesFromEnergy(env) } : {}) });
  return { spoken, captionAligned, urduAligned, timedShots, qa };
}

/**
 * Aligns one voiceover. Throws SyncQaError: 'aligner-unavailable' when tools/align.py cannot run,
 * 'out-of-sync' when both the full and the sentence-by-sentence alignment fail the gate.
 */
export async function alignVoiceCaptions(input: {
  audioPath: string;
  language: VoiceLanguage;
  ttsSpokenText: string;
  shots: readonly NarrationShot[];
  durationMs: number;
  runner: AlignerRunOptions;
  onInfo?: (msg: string) => void;
}): Promise<AlignedCaptions> {
  const lang: 'en' | 'ur' = input.language === 'en' ? 'en' : 'ur';
  const isUrdu = lang === 'ur';
  let first: AlignerOutput;
  try {
    first = await runAligner(input.audioPath, lang, input.runner);
  } catch (error) {
    throw new SyncQaError('aligner-unavailable', `Caption aligner could not run: ${redactErrorMessage(error)}`);
  }
  let result = buildFromRecognized(first.words, first.envelope, input.ttsSpokenText, input.shots, input.durationMs, isUrdu);
  let realigned = false;
  if (!result.qa.pass) {
    input.onInfo?.(`Caption sync-QA failed on the full alignment (${result.qa.failures.join('; ')}); re-aligning sentence by sentence.`);
    // Clip boundaries halfway between consecutive sentences.
    const shotsT = result.timedShots;
    const clips = shotsT.map((s, i) => ({
      startMs: i === 0 ? 0 : Math.round((shotsT[i - 1]!.endMs + s.startMs) / 2),
      endMs: i === shotsT.length - 1 ? input.durationMs : Math.round((s.endMs + shotsT[i + 1]!.startMs) / 2),
    }));
    try {
      const second = await runAligner(input.audioPath, lang, input.runner, clips);
      result = buildFromRecognized(second.words, first.envelope, input.ttsSpokenText, input.shots, input.durationMs, isUrdu);
      realigned = true;
    } catch (error) {
      input.onInfo?.(`Sentence-by-sentence re-alignment could not run: ${redactErrorMessage(error)}`);
    }
  }
  if (!result.qa.pass) {
    throw new SyncQaError('out-of-sync', `Captions failed the sync-QA gate: ${result.qa.failures.join('; ')}`, result.qa.failures);
  }
  const heardShare = anchoredShare(result.spoken);
  const note = `Aligned ${result.captionAligned.length} caption words with faster-whisper ${first.model} (${Math.round(heardShare * 100)}% of spoken words heard${realigned ? ', re-aligned sentence by sentence' : ''}); sync-QA passed.`;
  return {
    captionWords: strip(result.captionAligned),
    ...(result.urduAligned ? { urduCaptionWords: strip(result.urduAligned) } : {}),
    timedShots: result.timedShots,
    qa: result.qa,
    heardShare,
    realigned,
    note,
  };
}
