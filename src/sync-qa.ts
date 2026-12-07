/**
 * Caption sync-QA gate (decision 18). A video is published only when its caption timing passes.
 *
 * Structural checks (always): every word timed, monotonic starts, plausible word lengths, enough
 * words actually heard by the aligner (not interpolated), no long stretch of interpolated words,
 * and words not placed inside long silences (silencedetect is used here as a hint only).
 *
 * Drift limits (whenever a reference timing is available, e.g. tests against the recorded MMS
 * reference, or the final caption words against the aligner's heard words):
 *   median <= 350 ms, 95th percentile of words <= 600 ms, every on-screen line start <= 600 ms.
 */
import type { AlignedWord } from './caption-align.js';

export const SYNC_QA_LIMITS = {
  medianMs: 350,
  p95Ms: 600,
  lineStartMs: 600,
  minWordMs: 40,
  maxWordMs: 2500,
  minAnchoredShare: 0.5,
  maxInterpolatedRunMs: 4000,
  /** A word starting this deep inside a detected silence counts as misplaced. */
  silenceIntrusionMs: 250,
  maxWordsInSilenceShare: 0.1,
} as const;

export interface DriftStats {
  measured: number;
  medianMs: number;
  p95Ms: number;
  maxMs: number;
  over300: number;
  over500: number;
  worstLineStartMs: number;
}

/** |actual - reference| per word (null references are skipped). */
export function measureDrift(
  actualStartMs: ReadonlyArray<number>,
  referenceStartMs: ReadonlyArray<number | null>,
  lineStartIndices: readonly number[] = [],
): DriftStats {
  const errs: number[] = [];
  actualStartMs.forEach((a, i) => {
    const r = referenceStartMs[i];
    if (r !== null && r !== undefined && Number.isFinite(a)) errs.push(Math.abs(a - r));
  });
  const sorted = [...errs].sort((x, y) => x - y);
  const pick = (q: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]! : 0);
  const median = sorted.length
    ? sorted.length % 2
      ? sorted[(sorted.length - 1) / 2]!
      : (sorted[sorted.length / 2 - 1]! + sorted[sorted.length / 2]!) / 2
    : 0;
  let worstLine = 0;
  for (const i of lineStartIndices) {
    const r = referenceStartMs[i];
    const a = actualStartMs[i];
    if (r !== null && r !== undefined && a !== undefined) worstLine = Math.max(worstLine, Math.abs(a - r));
  }
  return {
    measured: errs.length,
    medianMs: Math.round(median),
    p95Ms: Math.round(pick(0.95)),
    maxMs: Math.round(sorted.at(-1) ?? 0),
    over300: errs.filter((e) => e > 300).length,
    over500: errs.filter((e) => e > 500).length,
    worstLineStartMs: Math.round(worstLine),
  };
}

export function driftFailures(stats: DriftStats): string[] {
  const out: string[] = [];
  if (stats.medianMs > SYNC_QA_LIMITS.medianMs) out.push(`median drift ${stats.medianMs} ms > ${SYNC_QA_LIMITS.medianMs} ms`);
  if (stats.p95Ms > SYNC_QA_LIMITS.p95Ms) out.push(`95th percentile drift ${stats.p95Ms} ms > ${SYNC_QA_LIMITS.p95Ms} ms`);
  if (stats.worstLineStartMs > SYNC_QA_LIMITS.lineStartMs) {
    out.push(`an on-screen line starts ${stats.worstLineStartMs} ms off (> ${SYNC_QA_LIMITS.lineStartMs} ms)`);
  }
  return out;
}

export interface SyncQaInput {
  words: readonly AlignedWord[];
  totalDurationMs: number;
  /** Silences from ffmpeg silencedetect (hint only). */
  silences?: ReadonlyArray<{ startMs: number; endMs: number }>;
  /** Optional reference timing per word, with on-screen line starts, for the drift limits. */
  reference?: { startMs: ReadonlyArray<number | null>; lineStartIndices?: readonly number[] };
}

export interface SyncQaResult {
  pass: boolean;
  failures: string[];
  anchoredShare: number;
  drift?: DriftStats;
}

export function evaluateSyncQa(input: SyncQaInput): SyncQaResult {
  const { words } = input;
  const L = SYNC_QA_LIMITS;
  const failures: string[] = [];
  if (words.length === 0) return { pass: false, failures: ['no caption words'], anchoredShare: 0 };

  const untimed = words.filter((w) => !Number.isFinite(w.startMs) || !Number.isFinite(w.endMs)).length;
  if (untimed > 0) failures.push(`${untimed} word(s) without a time`);

  let backwards = 0;
  for (let i = 1; i < words.length; i += 1) if (words[i]!.startMs < words[i - 1]!.startMs) backwards += 1;
  if (backwards > 0) failures.push(`${backwards} word(s) out of order`);

  const tooShort = words.filter((w) => w.endMs - w.startMs < L.minWordMs).length;
  const tooLong = words.filter((w) => w.endMs - w.startMs > L.maxWordMs).length;
  if (tooShort > Math.max(1, Math.floor(words.length * 0.05))) failures.push(`${tooShort} word(s) shorter than ${L.minWordMs} ms`);
  if (tooLong > 0) failures.push(`${tooLong} word(s) longer than ${L.maxWordMs} ms`);

  const outside = words.filter((w) => w.startMs < 0 || w.startMs > input.totalDurationMs).length;
  if (outside > 0) failures.push(`${outside} word(s) outside the audio`);

  const share = words.filter((w) => w.anchored).length / words.length;
  if (share < L.minAnchoredShare) {
    failures.push(`only ${Math.round(share * 100)}% of words were heard by the aligner (< ${L.minAnchoredShare * 100}%)`);
  }

  let runStart: number | null = null;
  let worstRun = 0;
  for (const w of words) {
    if (w.anchored) {
      if (runStart !== null) worstRun = Math.max(worstRun, w.startMs - runStart);
      runStart = null;
    } else if (runStart === null) runStart = w.startMs;
  }
  if (runStart !== null) worstRun = Math.max(worstRun, input.totalDurationMs - runStart);
  if (worstRun > L.maxInterpolatedRunMs) failures.push(`${Math.round(worstRun)} ms of consecutive words were not heard (> ${L.maxInterpolatedRunMs} ms)`);

  if (input.silences && input.silences.length > 0) {
    const inSilence = words.filter((w) =>
      input.silences!.some((s) => w.startMs >= s.startMs + L.silenceIntrusionMs && w.startMs <= s.endMs - L.silenceIntrusionMs),
    ).length;
    if (inSilence > Math.floor(words.length * L.maxWordsInSilenceShare)) {
      failures.push(`${inSilence} word(s) start inside a silence`);
    }
  }

  let drift: DriftStats | undefined;
  if (input.reference) {
    drift = measureDrift(words.map((w) => w.startMs), input.reference.startMs, input.reference.lineStartIndices ?? []);
    failures.push(...driftFailures(drift));
  }

  return { pass: failures.length === 0, failures, anchoredShare: share, ...(drift ? { drift } : {}) };
}

export class SyncQaError extends Error {
  readonly failures: string[];
  readonly kind: 'aligner-unavailable' | 'out-of-sync';
  constructor(kind: 'aligner-unavailable' | 'out-of-sync', message: string, failures: string[] = []) {
    super(message);
    this.name = 'SyncQaError';
    this.kind = kind;
    this.failures = failures;
  }
}

export function isSyncQaError(error: unknown): error is SyncQaError {
  return error instanceof SyncQaError || (error as { name?: string } | null)?.name === 'SyncQaError';
}
