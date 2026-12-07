import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { redactErrorMessage } from './redact.js';
import type { NarrationShot, VoiceLanguage } from './script.js';
import {
  cleanCaptionWordToken,
  type CommandRunner,
  type TimedNarrationShot,
  type WordTimestamp,
} from './voice.js';

export const DEFAULT_SILENCE_NOISE_DB = -35;
export const DEFAULT_SILENCE_MIN_DURATION_SEC = 0.25;
export const DEFAULT_ADAPTIVE_SILENCE_MAX_ATTEMPTS = 6;
export const CAPTION_DRIFT_THRESHOLD_MS = 300;
export const MIN_SPEECH_SEGMENT_MS = 80;

export interface SilenceThreshold {
  noiseDb: number;
  minSilenceSec: number;
}

export interface AdaptiveSilenceDetectResult {
  silences: SilenceInterval[];
  durationMs: number | null;
  speechSegments: SpeechSegment[];
  matched: boolean;
  targetBlockCount: number;
  attempts: number;
  usedThreshold: SilenceThreshold;
  triedThresholds: Array<SilenceThreshold & { segmentCount: number }>;
}

export const CAPTION_ALIGN_MODES = ['aligner', 'silencedetect', 'whisper', 'estimated'] as const;
export type CaptionAlignMode = (typeof CAPTION_ALIGN_MODES)[number];

export interface SilenceInterval {
  startMs: number;
  endMs: number;
  durationMs: number;
}

export interface SpeechSegment {
  index: number;
  startMs: number;
  endMs: number;
  durationMs: number;
}

export interface SrtCue {
  index: number;
  startMs: number;
  endMs: number;
  text: string;
}

export interface CaptionSyncCueMetric {
  index: number;
  text: string;
  startMs: number;
  endMs: number;
  matchedSegmentIndex: number | null;
  matchedSegmentStartMs: number | null;
  matchedSegmentEndMs: number | null;
  leadingSilenceMs: number;
  trailingSilenceMs: number;
  boundaryDriftMs: number;
  driftMs: number;
  flagged: boolean;
}

export interface CaptionSyncReport {
  audioPath: string;
  srtPath: string;
  thresholdMs: number;
  totalDurationMs: number;
  speechSegmentCount: number;
  silenceIntervalCount: number;
  totalCues: number;
  flaggedCount: number;
  maxDriftMs: number;
  avgDriftMs: number;
  recommendWhisper: boolean;
  speechSegments: SpeechSegment[];
  cues: CaptionSyncCueMetric[];
}

export function normalizeCaptionAlignMode(raw: string | undefined): CaptionAlignMode {
  const cleaned = raw?.trim().toLowerCase();
  // Decision 18: the default is the faster-whisper aligner with the sync-QA gate.
  if (!cleaned || cleaned === 'aligner' || cleaned === 'align' || cleaned === 'faster-whisper') {
    return 'aligner';
  }
  if (cleaned === 'silencedetect' || cleaned === 'silence' || cleaned === 'ffmpeg') {
    return 'silencedetect';
  }
  if (cleaned === 'whisper') {
    return 'whisper';
  }
  if (cleaned === 'estimated' || cleaned === 'none' || cleaned === 'off') {
    return 'estimated';
  }
  throw new Error(
    `Unsupported CAPTION_ALIGN "${raw}". Supported values: aligner (default), silencedetect, whisper, estimated.`,
  );
}

// ============================================================================
// FFmpeg silencedetect Argument Builder & Parser (No Shell String Concatenation)
// ============================================================================

export function buildSilenceDetectArgs(
  audioPath: string,
  options: { noiseDb?: number; minSilenceSec?: number } = {},
): string[] {
  const noiseDb = options.noiseDb ?? DEFAULT_SILENCE_NOISE_DB;
  const minSilenceSec = options.minSilenceSec ?? DEFAULT_SILENCE_MIN_DURATION_SEC;
  return [
    '-hide_banner',
    '-nostats',
    '-i',
    audioPath,
    '-af',
    `silencedetect=noise=${noiseDb}dB:d=${minSilenceSec}`,
    '-f',
    'null',
    '-',
  ];
}

function parseDurationFromFfmpegStderr(stderr: string): number | null {
  const match = stderr.match(/Duration:\s*(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)/);
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  const s = Number(match[3]);
  if (![h, m, s].every(Number.isFinite)) return null;
  return Math.round((h * 3600 + m * 60 + s) * 1000);
}

/**
 * Parses `ffmpeg silencedetect` stderr output into silence intervals and complementary speech segments.
 */
export function parseSilenceDetectOutput(
  stderr: string,
  totalDurationMsHint?: number,
): {
  silences: SilenceInterval[];
  durationMs: number | null;
  speechSegments: SpeechSegment[];
} {
  const parsedDur = parseDurationFromFfmpegStderr(stderr);
  const silences: SilenceInterval[] = [];

  let openStartMs: number | null = null;
  const lines = stderr.split(/\r?\n/);

  for (const line of lines) {
    const startMatch = line.match(/silence_start:\s*(-?\d+(?:\.\d+)?)/);
    if (startMatch?.[1]) {
      const sec = Number(startMatch[1]);
      if (Number.isFinite(sec)) {
        openStartMs = Math.max(0, Math.round(sec * 1000));
      }
      continue;
    }

    const endMatch = line.match(
      /silence_end:\s*(\d+(?:\.\d+)?)(?:\s*\|\s*silence_duration:\s*(\d+(?:\.\d+)?))?/,
    );
    if (endMatch?.[1]) {
      const endSec = Number(endMatch[1]);
      const durSec = endMatch[2] ? Number(endMatch[2]) : NaN;
      if (Number.isFinite(endSec)) {
        const endMs = Math.max(0, Math.round(endSec * 1000));
        const startMs =
          openStartMs !== null
            ? openStartMs
            : Number.isFinite(durSec)
              ? Math.max(0, Math.round((endSec - durSec) * 1000))
              : endMs;
        const clampedStart = Math.min(startMs, endMs);
        silences.push({
          startMs: clampedStart,
          endMs,
          durationMs: Math.max(0, endMs - clampedStart),
        });
        openStartMs = null;
      }
    }
  }

  const maxSilenceEndMs = silences.reduce((m, s) => Math.max(m, s.endMs), 0);
  const durationMs =
    parsedDur ??
    totalDurationMsHint ??
    (openStartMs !== null ? Math.max(openStartMs + 250, maxSilenceEndMs) : maxSilenceEndMs || null);

  // Close trailing open silence_start at end of file
  if (openStartMs !== null && durationMs !== null && durationMs > openStartMs) {
    silences.push({
      startMs: openStartMs,
      endMs: durationMs,
      durationMs: durationMs - openStartMs,
    });
  }

  // Merge overlapping/adjacent silences in sorted order
  const sortedSilences = [...silences].sort((a, b) => a.startMs - b.startMs);
  const mergedSilences: SilenceInterval[] = [];
  for (const interval of sortedSilences) {
    const prev = mergedSilences[mergedSilences.length - 1];
    if (prev && interval.startMs <= prev.endMs) {
      prev.endMs = Math.max(prev.endMs, interval.endMs);
      prev.durationMs = prev.endMs - prev.startMs;
    } else {
      mergedSilences.push({ ...interval });
    }
  }

  const speechSegments: SpeechSegment[] = [];
  if (durationMs !== null && durationMs > 0) {
    let cursor = 0;
    for (const silence of mergedSilences) {
      const segStart = Math.max(0, cursor);
      const segEnd = Math.min(durationMs, silence.startMs);
      if (segEnd - segStart >= MIN_SPEECH_SEGMENT_MS) {
        speechSegments.push({
          index: speechSegments.length,
          startMs: segStart,
          endMs: segEnd,
          durationMs: segEnd - segStart,
        });
      }
      cursor = Math.max(cursor, silence.endMs);
    }

    if (durationMs - cursor >= MIN_SPEECH_SEGMENT_MS) {
      speechSegments.push({
        index: speechSegments.length,
        startMs: cursor,
        endMs: durationMs,
        durationMs: durationMs - cursor,
      });
    }

    // If audio has no detected silences at all, the entire clip is one speech segment
    if (speechSegments.length === 0 && mergedSilences.length === 0) {
      speechSegments.push({
        index: 0,
        startMs: 0,
        endMs: durationMs,
        durationMs,
      });
    }
  }

  return {
    silences: mergedSilences,
    durationMs,
    speechSegments,
  };
}

export async function detectSpeechSegments(
  audioPath: string,
  options: {
    ffmpegPath?: string;
    noiseDb?: number;
    minSilenceSec?: number;
    totalDurationMs?: number;
    runCommand: CommandRunner;
  },
): Promise<{
  silences: SilenceInterval[];
  durationMs: number | null;
  speechSegments: SpeechSegment[];
}> {
  const ffmpegBin = options.ffmpegPath?.trim() || 'ffmpeg';
  const args = buildSilenceDetectArgs(audioPath, {
    noiseDb: options.noiseDb,
    minSilenceSec: options.minSilenceSec,
  });
  const res = await options.runCommand(ffmpegBin, args, { timeoutMs: 60_000 });
  return parseSilenceDetectOutput(res.stderr, options.totalDurationMs);
}

/**
 * Builds an ordered ladder of adaptive silencedetect thresholds based on whether the
 * initial pass found too few segments (needs shorter `d` and/or higher dB threshold)
 * or too many segments (needs quieter dB threshold and/or longer `d`).
 */
export function buildAdaptiveSilenceCandidates(
  initialCount: number,
  targetBlockCount: number,
): SilenceThreshold[] {
  if (initialCount < targetBlockCount) {
    return [
      { noiseDb: -35, minSilenceSec: 0.15 },
      { noiseDb: -30, minSilenceSec: 0.15 },
      { noiseDb: -30, minSilenceSec: 0.2 },
      { noiseDb: -35, minSilenceSec: 0.1 },
      { noiseDb: -28, minSilenceSec: 0.12 },
      { noiseDb: -40, minSilenceSec: 0.15 },
    ];
  }
  return [
    { noiseDb: -40, minSilenceSec: 0.25 },
    { noiseDb: -40, minSilenceSec: 0.35 },
    { noiseDb: -35, minSilenceSec: 0.4 },
    { noiseDb: -40, minSilenceSec: 0.45 },
    { noiseDb: -45, minSilenceSec: 0.35 },
    { noiseDb: -30, minSilenceSec: 0.35 },
  ];
}

/**
 * Runs ffmpeg `silencedetect` starting at the default threshold (-35 dB, d=0.25s).
 * Whenever the detected speech segment count does not match `targetBlockCount`, retries
 * with adaptive thresholds (e.g. d=0.15, -30/-40 dB) until counts match or `maxAttempts`
 * tries are exhausted, returning the exact match or the closest attempt.
 */
export async function detectSpeechSegmentsAdaptive(
  audioPath: string,
  targetBlockCount: number,
  options: {
    ffmpegPath?: string;
    initialNoiseDb?: number;
    initialMinSilenceSec?: number;
    maxAttempts?: number;
    totalDurationMs?: number;
    runCommand: CommandRunner;
  },
): Promise<AdaptiveSilenceDetectResult> {
  const maxAttempts = Math.max(1, Math.floor(options.maxAttempts ?? DEFAULT_ADAPTIVE_SILENCE_MAX_ATTEMPTS));
  const initialThreshold: SilenceThreshold = {
    noiseDb: options.initialNoiseDb ?? DEFAULT_SILENCE_NOISE_DB,
    minSilenceSec: options.initialMinSilenceSec ?? DEFAULT_SILENCE_MIN_DURATION_SEC,
  };

  const first = await detectSpeechSegments(audioPath, {
    ffmpegPath: options.ffmpegPath,
    noiseDb: initialThreshold.noiseDb,
    minSilenceSec: initialThreshold.minSilenceSec,
    totalDurationMs: options.totalDurationMs,
    runCommand: options.runCommand,
  });

  const triedThresholds: Array<SilenceThreshold & { segmentCount: number }> = [
    { ...initialThreshold, segmentCount: first.speechSegments.length },
  ];

  if (
    targetBlockCount <= 0 ||
    first.speechSegments.length === targetBlockCount ||
    maxAttempts === 1
  ) {
    return {
      ...first,
      matched: targetBlockCount > 0 && first.speechSegments.length === targetBlockCount,
      targetBlockCount,
      attempts: 1,
      usedThreshold: initialThreshold,
      triedThresholds,
    };
  }

  let best = {
    result: first,
    threshold: initialThreshold,
    distance: Math.abs(first.speechSegments.length - targetBlockCount),
  };

  const candidates = buildAdaptiveSilenceCandidates(first.speechSegments.length, targetBlockCount);
  const seenKeys = new Set<string>([
    `${initialThreshold.noiseDb}:${initialThreshold.minSilenceSec}`,
  ]);

  for (const candidate of candidates) {
    if (triedThresholds.length >= maxAttempts) break;
    const key = `${candidate.noiseDb}:${candidate.minSilenceSec}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);

    const attemptRes = await detectSpeechSegments(audioPath, {
      ffmpegPath: options.ffmpegPath,
      noiseDb: candidate.noiseDb,
      minSilenceSec: candidate.minSilenceSec,
      totalDurationMs: options.totalDurationMs,
      runCommand: options.runCommand,
    });
    const segCount = attemptRes.speechSegments.length;
    triedThresholds.push({ ...candidate, segmentCount: segCount });

    const dist = Math.abs(segCount - targetBlockCount);
    const isBetter =
      (segCount > 0 && best.result.speechSegments.length === 0) ||
      (segCount > 0 && dist < best.distance);
    if (isBetter) {
      best = { result: attemptRes, threshold: candidate, distance: dist };
    }

    if (segCount === targetBlockCount) {
      return {
        ...attemptRes,
        matched: true,
        targetBlockCount,
        attempts: triedThresholds.length,
        usedThreshold: candidate,
        triedThresholds,
      };
    }
  }

  return {
    ...best.result,
    matched: best.result.speechSegments.length === targetBlockCount,
    targetBlockCount,
    attempts: triedThresholds.length,
    usedThreshold: best.threshold,
    triedThresholds,
  };
}

// ============================================================================
// Sentence-to-Segment Anchoring & Character-Weighted Word Distribution
// ============================================================================

export function splitTextIntoSentences(text: string): string[] {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return [];

  const parts: string[] = [];
  let current = '';

  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i]!;
    current += ch;

    const isEndPunct = ch === '۔' || ch === '؟' || ch === '!' || ch === '?' || ch === '.';
    if (!isEndPunct) continue;

    // Avoid splitting inside decimal numbers or domain names like m-abdullah.me / Next.js
    if (ch === '.') {
      const prev = cleaned[i - 1] ?? '';
      const next = cleaned[i + 1] ?? '';
      if (next && !/\s/.test(next)) continue;
      if (/\d/.test(prev) && /\d/.test(next)) continue;
    }

    const trimmed = current.trim();
    if (trimmed) parts.push(trimmed);
    current = '';
  }

  const tail = current.trim();
  if (tail) parts.push(tail);
  return parts;
}

function tokenizeCaptionWords(text: string): string[] {
  return text
    .trim()
    .split(/\s+/)
    .map((raw) => raw.replace(/^[^\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, ''))
    .filter((token) => token.length > 0);
}

/**
 * Distributes words across [startMs, endMs] proportionally by character weight
 * (with small punctuation pause weights so phrasing feels natural inside each speech block).
 */
export function distributeWordsByCharWeight(
  text: string,
  startMs: number,
  endMs: number,
): WordTimestamp[] {
  const rawTokens = text
    .trim()
    .split(/\s+/)
    .filter((t) => t.length > 0);

  const items = rawTokens
    .map((raw) => {
      const clean = cleanCaptionWordToken(raw);
      const bare = clean.replace(/[.!?۔؟]$/, '');
      const hasMajorPause = /[.!?۔؟]+["'”’)\]]*$/.test(raw);
      const hasMinorPause = /[,;:،]+["'”’)\]]*$/.test(raw);
      return {
        word: clean,
        charWeight: Math.max(2, (bare || clean).length),
        pauseWeight: hasMajorPause ? 2.5 : hasMinorPause ? 1.2 : 0.4,
      };
    })
    .filter((item) => item.word.length > 0);

  if (items.length === 0) return [];

  const safeStart = Math.max(0, Math.round(startMs));
  const safeEnd = Math.max(safeStart + items.length * 40, Math.round(endMs));
  const span = safeEnd - safeStart;

  const totalWeight = items.reduce(
    (sum, item, idx) => sum + item.charWeight + (idx < items.length - 1 ? item.pauseWeight : 0),
    0,
  );

  let cursor = safeStart;
  const result: WordTimestamp[] = [];

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]!;
    const wordMs = Math.max(30, Math.round((item.charWeight / totalWeight) * span));
    const pauseMs =
      i < items.length - 1 ? Math.max(0, Math.round((item.pauseWeight / totalWeight) * span)) : 0;

    const wStart = i === 0 ? safeStart : Math.min(cursor, safeEnd - 30);
    const wEnd = i === items.length - 1 ? safeEnd : Math.min(safeEnd, Math.max(wStart + 30, wStart + wordMs));

    result.push({ word: item.word, startMs: wStart, endMs: wEnd });
    cursor = Math.min(safeEnd, wEnd + pauseMs);
  }

  return result;
}

interface CaptionUnit {
  shotIndex: number;
  captionText: string;
  weight: number;
}

function buildCaptionUnitsFromShots(shots: readonly NarrationShot[]): CaptionUnit[] {
  const units: CaptionUnit[] = [];

  shots.forEach((shot, shotIndex) => {
    const captionSentences = splitTextIntoSentences(shot.text);
    const spokenSentences = splitTextIntoSentences(shot.spokenText || shot.text);

    if (captionSentences.length > 1 && captionSentences.length === spokenSentences.length) {
      for (let i = 0; i < captionSentences.length; i += 1) {
        const cap = captionSentences[i]!;
        const spk = spokenSentences[i]!;
        units.push({
          shotIndex,
          captionText: cap,
          weight: Math.max(4, spk.replace(/\s+/g, '').length),
        });
      }
    } else {
      const basis = shot.spokenText || shot.text;
      units.push({
        shotIndex,
        captionText: shot.text,
        weight: Math.max(4, basis.replace(/\s+/g, '').length),
      });
    }
  });

  return units;
}

export function countCaptionSentenceBlocks(shots: readonly NarrationShot[]): number {
  return buildCaptionUnitsFromShots(shots).length;
}

/**
 * Optimal contiguous partition of `M` speech segments into `N` groups (M >= N),
 * minimizing squared proportion error between spoken character weight and segment duration.
 */
function partitionSegmentsToUnits(
  segments: readonly SpeechSegment[],
  units: readonly CaptionUnit[],
): Array<{ startMs: number; endMs: number }> {
  const M = segments.length;
  const N = units.length;

  const totalSpeechMs = Math.max(
    1,
    segments.reduce((s, seg) => s + seg.durationMs, 0),
  );
  const totalWeight = Math.max(
    1,
    units.reduce((s, u) => s + u.weight, 0),
  );

  // Prefix sum of segment speech durations
  const prefixDur: number[] = [0];
  for (let i = 0; i < M; i += 1) {
    prefixDur.push(prefixDur[i]! + segments[i]!.durationMs);
  }

  // dp[n][m] = min cost to assign first n units to first m segments
  const INF = Number.POSITIVE_INFINITY;
  const dp: number[][] = Array.from({ length: N + 1 }, () => Array(M + 1).fill(INF));
  const back: number[][] = Array.from({ length: N + 1 }, () => Array(M + 1).fill(0));
  dp[0]![0] = 0;

  for (let n = 1; n <= N; n += 1) {
    const targetFrac = units[n - 1]!.weight / totalWeight;
    for (let m = n; m <= M - (N - n); m += 1) {
      for (let prev = n - 1; prev < m; prev += 1) {
        const prevCost = dp[n - 1]![prev]!;
        if (!Number.isFinite(prevCost)) continue;
        const groupDur = prefixDur[m]! - prefixDur[prev]!;
        const actualFrac = groupDur / totalSpeechMs;
        const diff = actualFrac - targetFrac;
        const cost = prevCost + diff * diff;
        if (cost < dp[n]![m]!) {
          dp[n]![m] = cost;
          back[n]![m] = prev;
        }
      }
    }
  }

  // Backtrack boundaries
  const ranges: Array<{ startMs: number; endMs: number }> = new Array(N);
  let curM = M;
  for (let n = N; n >= 1; n -= 1) {
    const prevM = back[n]![curM]!;
    const firstSeg = segments[prevM]!;
    const lastSeg = segments[curM - 1]!;
    ranges[n - 1] = {
      startMs: firstSeg.startMs,
      endMs: lastSeg.endMs,
    };
    curM = prevM;
  }

  return ranges;
}

/**
 * Maps `N` caption units onto `M` speech segments when `M < N`:
 * partitions the N units into M contiguous groups matching each segment's share of total speech,
 * then slices each segment proportionally by unit character weight so every unit stays inside speech.
 */
function distributeUnitsAcrossSegments(
  segments: readonly SpeechSegment[],
  units: readonly CaptionUnit[],
): Array<{ startMs: number; endMs: number }> {
  const M = segments.length;
  const N = units.length;

  const totalSpeechMs = Math.max(
    1,
    segments.reduce((s, seg) => s + seg.durationMs, 0),
  );
  const totalWeight = Math.max(
    1,
    units.reduce((s, u) => s + u.weight, 0),
  );

  const prefixWeight: number[] = [0];
  for (let i = 0; i < N; i += 1) {
    prefixWeight.push(prefixWeight[i]! + units[i]!.weight);
  }

  const INF = Number.POSITIVE_INFINITY;
  const dp: number[][] = Array.from({ length: M + 1 }, () => Array(N + 1).fill(INF));
  const back: number[][] = Array.from({ length: M + 1 }, () => Array(N + 1).fill(0));
  dp[0]![0] = 0;

  for (let m = 1; m <= M; m += 1) {
    const segFrac = segments[m - 1]!.durationMs / totalSpeechMs;
    for (let n = m; n <= N - (M - m); n += 1) {
      for (let prev = m - 1; prev < n; prev += 1) {
        const prevCost = dp[m - 1]![prev]!;
        if (!Number.isFinite(prevCost)) continue;
        const groupWeight = prefixWeight[n]! - prefixWeight[prev]!;
        const actualFrac = groupWeight / totalWeight;
        const diff = actualFrac - segFrac;
        const cost = prevCost + diff * diff;
        if (cost < dp[m]![n]!) {
          dp[m]![n] = cost;
          back[m]![n] = prev;
        }
      }
    }
  }

  const ranges: Array<{ startMs: number; endMs: number }> = new Array(N);
  let curN = N;
  for (let m = M; m >= 1; m -= 1) {
    const prevN = back[m]![curN]!;
    const seg = segments[m - 1]!;
    const groupWeight = Math.max(1, prefixWeight[curN]! - prefixWeight[prevN]!);
    let cursor = seg.startMs;

    for (let u = prevN; u < curN; u += 1) {
      const unitWeight = units[u]!.weight;
      const sliceMs =
        u === curN - 1
          ? Math.max(100, seg.endMs - cursor)
          : Math.max(100, Math.round((unitWeight / groupWeight) * seg.durationMs));
      const uEnd = u === curN - 1 ? seg.endMs : Math.min(seg.endMs, cursor + sliceMs);
      ranges[u] = { startMs: cursor, endMs: Math.max(cursor + 50, uEnd) };
      cursor = ranges[u]!.endMs;
    }
    curN = prevN;
  }

  return ranges;
}

/**
 * Anchors caption sentence blocks onto real speech segments detected by `ffmpeg silencedetect`
 * and distributes words inside each anchored window by character weight.
 */
export function anchorCaptionsToSpeechSegments(
  shots: readonly NarrationShot[],
  speechSegments: readonly SpeechSegment[],
  totalDurationMs: number,
): {
  words: WordTimestamp[];
  timedShots: TimedNarrationShot[];
  unitRanges: Array<{ shotIndex: number; text: string; startMs: number; endMs: number }>;
} {
  const safeTotal = Math.max(500, Math.round(totalDurationMs));
  const units = buildCaptionUnitsFromShots(shots);

  if (units.length === 0) {
    return { words: [], timedShots: [], unitRanges: [] };
  }

  const effectiveSegments: SpeechSegment[] =
    speechSegments.length > 0
      ? [...speechSegments]
      : [{ index: 0, startMs: 0, endMs: safeTotal, durationMs: safeTotal }];

  let ranges: Array<{ startMs: number; endMs: number }>;
  if (effectiveSegments.length >= units.length) {
    ranges = partitionSegmentsToUnits(effectiveSegments, units);
  } else {
    ranges = distributeUnitsAcrossSegments(effectiveSegments, units);
  }

  const words: WordTimestamp[] = [];
  const unitRanges: Array<{ shotIndex: number; text: string; startMs: number; endMs: number }> = [];

  for (let i = 0; i < units.length; i += 1) {
    const unit = units[i]!;
    const range = ranges[i]!;
    unitRanges.push({
      shotIndex: unit.shotIndex,
      text: unit.captionText,
      startMs: range.startMs,
      endMs: range.endMs,
    });
    const unitWords = distributeWordsByCharWeight(unit.captionText, range.startMs, range.endMs);
    words.push(...unitWords);
  }

  // Build timedShots by grouping unitRanges per shotIndex
  const timedShots: TimedNarrationShot[] = shots.map((shot, idx) => {
    const shotUnits = unitRanges.filter((u) => u.shotIndex === idx);
    const startMs = shotUnits[0]?.startMs ?? 0;
    const endMs = shotUnits[shotUnits.length - 1]?.endMs ?? safeTotal;
    return {
      ...shot,
      startMs,
      endMs: Math.max(startMs + 100, endMs),
      startSec: Number((startMs / 1000).toFixed(2)),
      endSec: Number((Math.max(startMs + 100, endMs) / 1000).toFixed(2)),
    };
  });

  return { words, timedShots, unitRanges };
}

// ============================================================================
// SRT Parser & Caption Sync Drift Checker (`npm run voice:sync-check`)
// ============================================================================

function parseSrtTimestampMs(raw: string): number | null {
  const match = raw.trim().match(/^(\d{2}):(\d{2}):(\d{2})[,.](\d{3})$/);
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  const s = Number(match[3]);
  const ms = Number(match[4]);
  if (![h, m, s, ms].every(Number.isFinite)) return null;
  return ((h * 60 + m) * 60 + s) * 1000 + ms;
}

export function parseSrtCues(srtText: string): SrtCue[] {
  const blocks = srtText
    .replace(/^\uFEFF/, '')
    .trim()
    .split(/\r?\n\s*\r?\n/);

  const cues: SrtCue[] = [];
  for (const block of blocks) {
    const lines = block
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    if (lines.length < 2) continue;

    const timingLineIdx = lines.findIndex((l) => l.includes('-->'));
    if (timingLineIdx < 0) continue;

    const [startRaw, endRaw] = lines[timingLineIdx]!.split('-->');
    if (!startRaw || !endRaw) continue;

    const startMs = parseSrtTimestampMs(startRaw);
    const endMs = parseSrtTimestampMs(endRaw);
    if (startMs === null || endMs === null) continue;

    const text = lines
      .slice(timingLineIdx + 1)
      .join(' ')
      .trim();
    if (!text) continue;

    cues.push({
      index: cues.length + 1,
      startMs,
      endMs,
      text,
    });
  }
  return cues;
}

/**
 * Evaluates each caption cue against detected speech segments and flags cues
 * with silence overhang or speech-boundary drift exceeding `thresholdMs` (default 300ms).
 */
export function evaluateCaptionSync(
  cues: readonly SrtCue[],
  speechSegments: readonly SpeechSegment[],
  options: {
    audioPath: string;
    srtPath: string;
    totalDurationMs: number;
    silenceIntervalCount?: number;
    thresholdMs?: number;
  },
): CaptionSyncReport {
  const thresholdMs = options.thresholdMs ?? CAPTION_DRIFT_THRESHOLD_MS;

  const cueMetrics: CaptionSyncCueMetric[] = cues.map((cue, idx) => {
    if (speechSegments.length === 0) {
      return {
        index: cue.index,
        text: cue.text,
        startMs: cue.startMs,
        endMs: cue.endMs,
        matchedSegmentIndex: null,
        matchedSegmentStartMs: null,
        matchedSegmentEndMs: null,
        leadingSilenceMs: 0,
        trailingSilenceMs: 0,
        boundaryDriftMs: 0,
        driftMs: 0,
        flagged: false,
      };
    }

    // Find overlapping segments first; if none overlap (cue lies wholly in silence), pick nearest
    const overlapping = speechSegments.filter(
      (seg) => seg.endMs > cue.startMs && seg.startMs < cue.endMs,
    );

    if (overlapping.length === 0) {
      let nearest = speechSegments[0]!;
      let minDist = Number.POSITIVE_INFINITY;
      for (const seg of speechSegments) {
        const dist =
          cue.endMs <= seg.startMs
            ? seg.startMs - cue.endMs
            : cue.startMs >= seg.endMs
              ? cue.startMs - seg.endMs
              : 0;
        if (dist < minDist) {
          minDist = dist;
          nearest = seg;
        }
      }
      const cueDur = Math.max(0, cue.endMs - cue.startMs);
      const driftMs = Math.max(minDist, cueDur);
      return {
        index: cue.index,
        text: cue.text,
        startMs: cue.startMs,
        endMs: cue.endMs,
        matchedSegmentIndex: nearest.index,
        matchedSegmentStartMs: nearest.startMs,
        matchedSegmentEndMs: nearest.endMs,
        leadingSilenceMs: cueDur,
        trailingSilenceMs: 0,
        boundaryDriftMs: minDist,
        driftMs,
        flagged: driftMs > thresholdMs,
      };
    }

    const firstSeg = overlapping[0]!;
    const lastSeg = overlapping[overlapping.length - 1]!;
    const leadingSilenceMs = Math.max(0, firstSeg.startMs - cue.startMs);
    const trailingSilenceMs = Math.max(0, cue.endMs - lastSeg.endMs);

    // Check internal silence gaps if a cue spans across multiple speech segments
    let internalSilenceMs = 0;
    for (let s = 1; s < overlapping.length; s += 1) {
      internalSilenceMs = Math.max(
        internalSilenceMs,
        Math.max(0, overlapping[s]!.startMs - overlapping[s - 1]!.endMs),
      );
    }

    // Also measure boundary drift for the first cue of a speech segment / overall start & end
    let boundaryDriftMs = internalSilenceMs;
    if (idx === 0) {
      boundaryDriftMs = Math.max(boundaryDriftMs, Math.abs(cue.startMs - firstSeg.startMs));
    }
    if (idx === cues.length - 1) {
      boundaryDriftMs = Math.max(boundaryDriftMs, Math.abs(cue.endMs - lastSeg.endMs));
    }

    const driftMs = Math.max(leadingSilenceMs, trailingSilenceMs, boundaryDriftMs);
    return {
      index: cue.index,
      text: cue.text,
      startMs: cue.startMs,
      endMs: cue.endMs,
      matchedSegmentIndex: firstSeg.index,
      matchedSegmentStartMs: firstSeg.startMs,
      matchedSegmentEndMs: lastSeg.endMs,
      leadingSilenceMs,
      trailingSilenceMs,
      boundaryDriftMs,
      driftMs,
      flagged: driftMs > thresholdMs,
    };
  });

  const flaggedCount = cueMetrics.filter((c) => c.flagged).length;
  const maxDriftMs = cueMetrics.reduce((m, c) => Math.max(m, c.driftMs), 0);
  const avgDriftMs =
    cueMetrics.length > 0
      ? Math.round(cueMetrics.reduce((sum, c) => sum + c.driftMs, 0) / cueMetrics.length)
      : 0;

  return {
    audioPath: options.audioPath,
    srtPath: options.srtPath,
    thresholdMs,
    totalDurationMs: options.totalDurationMs,
    speechSegmentCount: speechSegments.length,
    silenceIntervalCount: options.silenceIntervalCount ?? 0,
    totalCues: cueMetrics.length,
    flaggedCount,
    maxDriftMs,
    avgDriftMs,
    recommendWhisper: flaggedCount > 0 || maxDriftMs > thresholdMs,
    speechSegments: [...speechSegments],
    cues: cueMetrics,
  };
}

// ============================================================================
// Optional Whisper Word-Level Aligner (`CAPTION_ALIGN=whisper`, CPU-only, MIT)
// ============================================================================

export interface WhisperAlignOptions {
  language: VoiceLanguage;
  whisperBin?: string;
  whisperModelPath?: string;
  pythonBin?: string;
  fasterWhisperModel?: string;
  runCommand: CommandRunner;
}

export interface WhisperAlignResult {
  engine: 'whisper.cpp' | 'faster-whisper';
  words: WordTimestamp[];
}

export function buildWhisperCppArgs(
  modelPath: string,
  audioPath: string,
  outputPrefix: string,
  language: VoiceLanguage,
): string[] {
  const langCode = language === 'en' ? 'en' : 'ur';
  return [
    '-m',
    modelPath,
    '-f',
    audioPath,
    '-l',
    langCode,
    '-ojf',
    '-ml',
    '1',
    '-of',
    outputPrefix,
  ];
}

export function parseWhisperCppJson(rawJson: string): WordTimestamp[] {
  const parsed = JSON.parse(rawJson) as {
    transcription?: Array<{
      offsets?: { from?: number; to?: number };
      text?: string;
      tokens?: Array<{
        text?: string;
        offsets?: { from?: number; to?: number };
      }>;
    }>;
  };

  const words: WordTimestamp[] = [];
  for (const seg of parsed.transcription ?? []) {
    if (seg.tokens && seg.tokens.length > 0) {
      for (const tok of seg.tokens) {
        const clean = (tok.text ?? '').replace(/\[_[^\]]+\]/g, '').trim();
        const from = tok.offsets?.from;
        const to = tok.offsets?.to;
        if (!clean || typeof from !== 'number' || typeof to !== 'number') continue;
        words.push({
          word: clean,
          startMs: Math.max(0, Math.round(from)),
          endMs: Math.max(Math.round(from) + 20, Math.round(to)),
        });
      }
    } else if (seg.text && seg.offsets && typeof seg.offsets.from === 'number' && typeof seg.offsets.to === 'number') {
      const sub = distributeWordsByCharWeight(seg.text, seg.offsets.from, seg.offsets.to);
      words.push(...sub);
    }
  }
  return words;
}

export function parseFasterWhisperJson(stdout: string): WordTimestamp[] {
  const parsed = JSON.parse(stdout.trim()) as {
    words?: Array<{ word?: string; startMs?: number; endMs?: number }>;
  };
  const out: WordTimestamp[] = [];
  for (const item of parsed.words ?? []) {
    const clean = (item.word ?? '').trim();
    if (!clean || typeof item.startMs !== 'number' || typeof item.endMs !== 'number') continue;
    out.push({
      word: clean,
      startMs: Math.max(0, Math.round(item.startMs)),
      endMs: Math.max(Math.round(item.startMs) + 20, Math.round(item.endMs)),
    });
  }
  return out;
}

const FASTER_WHISPER_SNIPPET = [
  'import json, sys',
  'from faster_whisper import WhisperModel',
  'audio_path, model_name, lang = sys.argv[1], sys.argv[2], sys.argv[3]',
  'model = WhisperModel(model_name, device="cpu", compute_type="int8")',
  'segments, _ = model.transcribe(audio_path, language=lang, word_timestamps=True, beam_size=5)',
  'words = []',
  'for seg in segments:',
  '    for w in (seg.words or []):',
  '        t = (w.word or "").strip()',
  '        if t:',
  '            words.append({"word": t, "startMs": int(round(w.start * 1000)), "endMs": int(round(w.end * 1000))})',
  'print(json.dumps({"words": words}, ensure_ascii=False))',
].join('\n');

/**
 * Lightweight probe checking whether an optional CPU Whisper aligner (`whisper.cpp` or
 * Python `faster-whisper`) is installed and ready, without installing or downloading anything.
 */
export async function isWhisperAlignerAvailable(options: {
  whisperBin?: string;
  whisperModelPath?: string;
  pythonBin?: string;
  runCommand: CommandRunner;
}): Promise<{ available: boolean; engine?: 'whisper.cpp' | 'faster-whisper' }> {
  if (options.whisperBin && options.whisperModelPath) {
    try {
      await access(options.whisperModelPath);
      return { available: true, engine: 'whisper.cpp' };
    } catch {
      // Model file not present
    }
  }

  const pythonBin = options.pythonBin?.trim() || 'python3';
  try {
    await options.runCommand(pythonBin, ['-c', 'import faster_whisper'], { timeoutMs: 5_000 });
    return { available: true, engine: 'faster-whisper' };
  } catch {
    return { available: false };
  }
}

/**
 * Optional CPU-only Whisper word alignment (enabled ONLY when CAPTION_ALIGN=whisper
 * or when silencedetect segment count remains mismatched after adaptive retries).
 * Tries whisper.cpp first if WHISPER_BIN + WHISPER_MODEL_PATH are provided, then faster-whisper via Python.
 */
export async function alignAudioWithWhisper(
  audioPath: string,
  options: WhisperAlignOptions,
): Promise<WhisperAlignResult> {
  const errors: string[] = [];

  // 1. Try whisper.cpp CLI if configured
  if (options.whisperBin && options.whisperModelPath) {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'social-autopilot-whisper-'));
    const outPrefix = path.join(tmpDir, 'whisper-out');
    try {
      const args = buildWhisperCppArgs(
        options.whisperModelPath,
        audioPath,
        outPrefix,
        options.language,
      );
      await options.runCommand(options.whisperBin, args, { timeoutMs: 180_000 });
      const jsonRaw = await readFile(`${outPrefix}.json`, 'utf8');
      const words = parseWhisperCppJson(jsonRaw);
      if (words.length > 0) {
        return { engine: 'whisper.cpp', words };
      }
      errors.push('whisper.cpp returned 0 word timestamps');
    } catch (error) {
      errors.push(`whisper.cpp: ${redactErrorMessage(error)}`);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  }

  // 2. Try faster-whisper (Python CPU int8)
  const pythonBin = options.pythonBin?.trim() || 'python3';
  const modelName = options.fasterWhisperModel?.trim() || 'small';
  const langCode = options.language === 'en' ? 'en' : 'ur';
  try {
    const res = await options.runCommand(
      pythonBin,
      ['-c', FASTER_WHISPER_SNIPPET, audioPath, modelName, langCode],
      { timeoutMs: 180_000 },
    );
    const words = parseFasterWhisperJson(res.stdout);
    if (words.length > 0) {
      return { engine: 'faster-whisper', words };
    }
    errors.push('faster-whisper returned 0 word timestamps');
  } catch (error) {
    errors.push(`faster-whisper (${pythonBin}): ${redactErrorMessage(error)}`);
  }

  throw new Error(
    `CAPTION_ALIGN=whisper failed (${errors.join('; ')}). Install faster-whisper ("pip install faster-whisper") or configure WHISPER_BIN + WHISPER_MODEL_PATH for whisper.cpp.`,
  );
}

/**
 * Projects Whisper's real spoken word timeline onto the Roman Urdu (or English) caption shots
 * by proportionally mapping each shot's spoken word share onto Whisper's real word spans.
 */
export function projectWhisperWordsToShots(
  shots: readonly NarrationShot[],
  whisperWords: readonly WordTimestamp[],
  totalDurationMs: number,
): { words: WordTimestamp[]; timedShots: TimedNarrationShot[] } {
  const safeTotal = Math.max(500, Math.round(totalDurationMs));
  if (shots.length === 0 || whisperWords.length === 0) {
    return { words: [], timedShots: [] };
  }

  const spokenCounts = shots.map((shot) => Math.max(1, tokenizeCaptionWords(shot.spokenText || shot.text).length));
  const totalSpoken = spokenCounts.reduce((a, b) => a + b, 0);

  const timedShots: TimedNarrationShot[] = [];
  const captionWords: WordTimestamp[] = [];

  let wCursor = 0;
  for (let i = 0; i < shots.length; i += 1) {
    const shot = shots[i]!;
    const share = Math.max(1, Math.round((spokenCounts[i]! / totalSpoken) * whisperWords.length));
    const endIdx = i === shots.length - 1 ? whisperWords.length - 1 : Math.min(whisperWords.length - 1, wCursor + share - 1);
    const startIdx = Math.min(wCursor, endIdx);

    const startMs = whisperWords[startIdx]!.startMs;
    const endMs = Math.max(startMs + 100, whisperWords[endIdx]!.endMs);

    timedShots.push({
      ...shot,
      startMs,
      endMs: Math.min(safeTotal, endMs),
      startSec: Number((startMs / 1000).toFixed(2)),
      endSec: Number((Math.min(safeTotal, endMs) / 1000).toFixed(2)),
    });
    captionWords.push(...distributeWordsByCharWeight(shot.text, startMs, Math.min(safeTotal, endMs)));
    wCursor = Math.min(whisperWords.length - 1, endIdx + 1);
  }

  return { words: captionWords, timedShots };
}
