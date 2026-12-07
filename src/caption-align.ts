/**
 * Caption word timing from recognised speech (decision 18).
 *
 * tools/align.py (faster-whisper, MIT) returns the words Whisper heard, with times. This module
 * maps them onto the KNOWN narration text with a monotonic fuzzy alignment (dynamic programming,
 * 1:1, 1:2 and 2:1 word matches, so "Abhogi" can match "Ab Hogi"), and interpolates the words
 * that did not match between the matched anchors. Urdu and Roman Urdu are compared on a
 * consonant skeleton, so script and spelling differences ("کیا" / "kya") still match.
 *
 * Pure functions only (no I/O), so the whole path is testable against recorded Whisper output.
 */
import type { WordTimestamp } from './voice.js';

export interface RecognizedWord {
  word: string;
  startMs: number;
  endMs: number;
  probability?: number;
}

export interface AlignedWord extends WordTimestamp {
  /** True when this word matched a recognised word (or an anchored source word); false = interpolated. */
  anchored: boolean;
}

// ---------------------------------------------------------------------------
// Normalisation
// ---------------------------------------------------------------------------

/** Arabic-script (Urdu) letters -> Latin consonant approximations; long vowels as y/w, alif/ain dropped. */
const URDU_TO_LATIN: Record<string, string> = {
  'ا': '', 'آ': '', 'أ': '', 'إ': '', 'ٱ': '', 'ع': '', 'ء': '', 'ئ': 'y', 'ؤ': 'w',
  'ب': 'b', 'پ': 'p', 'ت': 't', 'ٹ': 't', 'ث': 's', 'ج': 'j', 'چ': 'ch', 'ح': 'h', 'خ': 'kh',
  'د': 'd', 'ڈ': 'd', 'ذ': 'z', 'ر': 'r', 'ڑ': 'r', 'ز': 'z', 'ژ': 'zh', 'س': 's', 'ش': 'sh',
  'ص': 's', 'ض': 'z', 'ط': 't', 'ظ': 'z', 'غ': 'gh', 'ف': 'f', 'ق': 'q', 'ک': 'k', 'ك': 'k',
  'گ': 'g', 'ل': 'l', 'م': 'm', 'ن': 'n', 'ں': 'n', 'و': 'w', 'ہ': 'h', 'ۂ': 'h', 'ھ': 'h',
  'ة': 'h', 'ه': 'h', 'ی': 'y', 'ي': 'y', 'ى': 'y', 'ے': 'y', 'ۓ': 'y',
  '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4', '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9',
};

/** Lowercase Latin form: Urdu letters transliterated, everything except a-z0-9 removed. */
export function normalizeAlignToken(raw: string): string {
  let out = '';
  for (const ch of raw.normalize('NFC')) {
    const mapped = URDU_TO_LATIN[ch];
    if (mapped !== undefined) out += mapped;
    else out += ch;
  }
  return out
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

/** Consonant skeleton: vowels and h/y/w glides removed, doubled letters collapsed ("kya" ~ "kia" ~ "کیا"). */
export function skeletonOf(normalized: string): string {
  return normalized.replace(/[aeiouhyw]/g, '').replace(/(.)\1+/g, '$1');
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const cur = [i];
    for (let j = 1; j <= b.length; j += 1) {
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length]!;
}

function ratio(a: string, b: string): number {
  const len = Math.max(a.length, b.length);
  return len === 0 ? 0 : 1 - levenshtein(a, b) / len;
}

/** 0..1 similarity of two normalised tokens (full form, or consonant skeleton when both are long enough). */
export function tokenSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const full = ratio(a, b);
  const sa = skeletonOf(a);
  const sb = skeletonOf(b);
  const skel = sa.length >= 2 && sb.length >= 2 ? ratio(sa, sb) * 0.95 : 0;
  return Math.max(full, skel);
}

// ---------------------------------------------------------------------------
// Monotonic fuzzy alignment (DP)
// ---------------------------------------------------------------------------

export const MIN_MATCH_SIMILARITY = 0.6;
/** A two-word merge ("Abhogi" = "Ab Hogi") must be near-exact, or a 1:1 match plus a skip wins. */
export const MIN_MERGE_SIMILARITY = 0.8;
const mergeScore = (s: number) => 2 * s - 0.8;

type Move = { kind: 'm11' | 'm12' | 'm21' | 'skipA' | 'skipB'; score: number };

/**
 * Aligns two token sequences monotonically. Returns, for every B index, the matched A index range
 * (or null). Moves: 1:1, A->two B tokens (1:2), two A tokens->one B (2:1), and skips.
 */
export function alignSequences(a: readonly string[], b: readonly string[], minSim = MIN_MATCH_SIMILARITY): Array<{ aIndex: number; part: 0 | 1; of: 1 | 2 } | null> {
  const n = a.length;
  const m = b.length;
  const best: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  const move: (Move | null)[][] = Array.from({ length: n + 1 }, () => new Array<Move | null>(m + 1).fill(null));
  const SKIP = -0.01;
  for (let i = 0; i <= n; i += 1) {
    for (let j = 0; j <= m; j += 1) {
      if (i === 0 && j === 0) continue;
      let top = Number.NEGATIVE_INFINITY;
      let mv: Move | null = null;
      const consider = (score: number, kind: Move['kind']) => {
        if (score > top) {
          top = score;
          mv = { kind, score };
        }
      };
      if (i > 0) consider(best[i - 1]![j]! + SKIP, 'skipA');
      if (j > 0) consider(best[i]![j - 1]! + SKIP, 'skipB');
      if (i > 0 && j > 0) {
        const s = tokenSimilarity(a[i - 1]!, b[j - 1]!);
        if (s >= minSim) consider(best[i - 1]![j - 1]! + s, 'm11');
      }
      if (i > 0 && j > 1) {
        const s = tokenSimilarity(a[i - 1]!, b[j - 2]! + b[j - 1]!);
        if (s >= MIN_MERGE_SIMILARITY) consider(best[i - 1]![j - 2]! + mergeScore(s), 'm12');
      }
      if (i > 1 && j > 0) {
        const s = tokenSimilarity(a[i - 2]! + a[i - 1]!, b[j - 1]!);
        if (s >= MIN_MERGE_SIMILARITY) consider(best[i - 2]![j - 1]! + mergeScore(s), 'm21');
      }
      best[i]![j] = top;
      move[i]![j] = mv;
    }
  }
  const out: Array<{ aIndex: number; part: 0 | 1; of: 1 | 2 } | null> = new Array(m).fill(null);
  let i = n;
  let j = m;
  while (i > 0 || j > 0) {
    const mv = move[i]![j]!;
    if (mv.kind === 'skipA') i -= 1;
    else if (mv.kind === 'skipB') j -= 1;
    else if (mv.kind === 'm11') {
      out[j - 1] = { aIndex: i - 1, part: 0, of: 1 };
      i -= 1;
      j -= 1;
    } else if (mv.kind === 'm12') {
      out[j - 2] = { aIndex: i - 1, part: 0, of: 2 };
      out[j - 1] = { aIndex: i - 1, part: 1, of: 2 };
      i -= 1;
      j -= 2;
    } else {
      out[j - 1] = { aIndex: i - 2, part: 0, of: 1 };
      i -= 2;
      j -= 1;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Timing transfer + interpolation
// ---------------------------------------------------------------------------

function weightOf(token: string): number {
  return Math.max(2, normalizeAlignToken(token).length || token.length);
}

/**
 * Gives every target token a time: matched tokens take the source token's time, the rest are
 * spread by character weight between the surrounding anchors.
 */
export function transferTimes(
  source: ReadonlyArray<{ word: string; startMs: number; endMs: number; anchored?: boolean }>,
  targetTokens: readonly string[],
  totalDurationMs: number,
  env?: EnergyEnvelope,
): AlignedWord[] {
  const srcNorm = source.map((s) => normalizeAlignToken(s.word));
  const tgtNorm = targetTokens.map((t) => normalizeAlignToken(t));
  const map = alignSequences(srcNorm, tgtNorm);

  const starts: Array<number | null> = new Array(targetTokens.length).fill(null);
  const ends: Array<number | null> = new Array(targetTokens.length).fill(null);
  const anchored: boolean[] = new Array(targetTokens.length).fill(false);
  map.forEach((hit, k) => {
    if (!hit) return;
    const src = source[hit.aIndex]!;
    const span = Math.max(1, src.endMs - src.startMs);
    starts[k] = Math.round(src.startMs + (hit.part * span) / hit.of);
    ends[k] = Math.round(src.startMs + ((hit.part + 1) * span) / hit.of);
    // A word timed from an interpolated source word keeps that time but is not counted as heard.
    anchored[k] = src.anchored !== false;
  });

  // Keep anchors strictly monotonic (drop any that would go backwards).
  let last = -1;
  for (let k = 0; k < starts.length; k += 1) {
    if (starts[k] === null) continue;
    if (starts[k]! < last) {
      starts[k] = null;
      ends[k] = null;
      anchored[k] = false;
      continue;
    }
    last = starts[k]!;
  }

  const anchorIdx = starts.map((s, k) => (s === null ? -1 : k)).filter((k) => k >= 0);
  const msPerWeight = (() => {
    const rates: number[] = [];
    for (const k of anchorIdx) rates.push(Math.max(20, (ends[k]! - starts[k]!) / weightOf(targetTokens[k]!)));
    rates.sort((x, y) => x - y);
    return rates.length ? rates[Math.floor(rates.length / 2)]! * 1.15 : 60;
  })();

  const fill = (from: number, to: number, startMs: number, endMs: number) => {
    // tokens from..to-1 spread over [startMs, endMs]
    if (to <= from) return;
    const weights = targetTokens.slice(from, to).map(weightOf);
    const total = weights.reduce((x, y) => x + y, 0);
    const span = Math.max((to - from) * 40, endMs - startMs);
    // With a loudness envelope, spread the words over speech frames only (never over a pause).
    const speech = env ? speechFramesIn(env, startMs, startMs + span) : [];
    if (env && speech.length * env.frameMs >= (to - from) * 40) {
      let acc = 0;
      for (let k = from; k < to; k += 1) {
        const a = Math.floor((acc / total) * speech.length);
        acc += weights[k - from]!;
        const b = Math.max(a + 1, Math.floor((acc / total) * speech.length));
        starts[k] = speech[Math.min(a, speech.length - 1)]!;
        ends[k] = speech[Math.min(b, speech.length) - 1]! + env.frameMs;
      }
      return;
    }
    let cursor = startMs;
    for (let k = from; k < to; k += 1) {
      const d = (weights[k - from]! / total) * span;
      starts[k] = Math.round(cursor);
      ends[k] = Math.round(cursor + d);
      cursor += d;
    }
  };

  if (anchorIdx.length === 0) {
    fill(0, targetTokens.length, 0, totalDurationMs);
  } else {
    const first = anchorIdx[0]!;
    const lead = targetTokens.slice(0, first).map(weightOf).reduce((x, y) => x + y, 0) * msPerWeight;
    fill(0, first, Math.max(0, starts[first]! - lead), starts[first]!);
    for (let a = 0; a < anchorIdx.length - 1; a += 1) {
      const p = anchorIdx[a]!;
      const q = anchorIdx[a + 1]!;
      if (q > p + 1) fill(p + 1, q, Math.min(ends[p]!, starts[q]!), starts[q]!);
    }
    const lastA = anchorIdx[anchorIdx.length - 1]!;
    const tail = targetTokens.slice(lastA + 1).map(weightOf).reduce((x, y) => x + y, 0) * msPerWeight;
    fill(lastA + 1, targetTokens.length, ends[lastA]!, Math.min(totalDurationMs, ends[lastA]! + tail));
  }

  // End = min(own end, next start); never before own start + 30 ms.
  return targetTokens.map((word, k) => {
    const startMs = starts[k]!;
    const next = k + 1 < targetTokens.length ? starts[k + 1]! : totalDurationMs;
    const endMs = Math.max(startMs + 30, Math.min(ends[k]!, next));
    return { word, startMs, endMs, anchored: anchored[k]! };
  });
}

/** Recognised Whisper words -> times for the known spoken tokens (anchored where matched). */
export function alignRecognizedToScript(
  recognized: readonly RecognizedWord[],
  spokenTokens: readonly string[],
  totalDurationMs: number,
  env?: EnergyEnvelope,
): AlignedWord[] {
  const usable = recognized.filter((w) => normalizeAlignToken(w.word).length > 0);
  const aligned = transferTimes(usable.map((w) => ({ ...w, anchored: true })), spokenTokens, totalDurationMs, env);
  return env ? snapStartsToSpeechOnsets(aligned, env) : aligned;
}

/** Start times (ms) of the loud (speech) frames in [startMs, endMs). */
function speechFramesIn(env: EnergyEnvelope, startMs: number, endMs: number): number[] {
  const thr = quietThresholdDb(env);
  const out: number[] = [];
  const a = Math.max(0, Math.floor(startMs / env.frameMs));
  const b = Math.min(env.energyDb.length, Math.ceil(endMs / env.frameMs));
  for (let k = a; k < b; k += 1) if (env.energyDb[k]! >= thr) out.push(k * env.frameMs);
  return out;
}

/** Share of words that matched a recognised word (the rest were interpolated). */
export function anchoredShare(words: readonly AlignedWord[]): number {
  return words.length ? words.filter((w) => w.anchored).length / words.length : 0;
}

/** Spoken-text tokens used for alignment (whitespace split; pure punctuation dropped). */
export function tokenizeSpokenForAlignment(text: string): string[] {
  return text.split(/\s+/).filter((t) => normalizeAlignToken(t).length > 0);
}

// ---------------------------------------------------------------------------
// Speech-onset refinement (loudness envelope from tools/align.py)
// ---------------------------------------------------------------------------

export interface EnergyEnvelope {
  frameMs: number;
  energyDb: readonly number[];
}

function percentile(values: readonly number[], q: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!;
}

/** Loudness below which a frame counts as a pause: 20 dB under the speech level (90th percentile). */
export function quietThresholdDb(env: EnergyEnvelope): number {
  return percentile(env.energyDb, 0.9) - 20;
}

/** Pauses (runs of quiet frames) of at least `minMs`, from the loudness envelope. Hint only. */
export function silencesFromEnergy(env: EnergyEnvelope, minMs = 300): Array<{ startMs: number; endMs: number }> {
  const thr = quietThresholdDb(env);
  const out: Array<{ startMs: number; endMs: number }> = [];
  let runStart = -1;
  env.energyDb.forEach((e, i) => {
    if (e < thr) {
      if (runStart < 0) runStart = i;
    } else if (runStart >= 0) {
      if ((i - runStart) * env.frameMs >= minMs) out.push({ startMs: runStart * env.frameMs, endMs: i * env.frameMs });
      runStart = -1;
    }
  });
  if (runStart >= 0 && (env.energyDb.length - runStart) * env.frameMs >= minMs) {
    out.push({ startMs: runStart * env.frameMs, endMs: env.energyDb.length * env.frameMs });
  }
  return out;
}

export const ONSET_QUIET_WINDOW_MS = 80;
export const ONSET_MAX_SHIFT_MS = 1500;
export const ONSET_LEAD_MS = 20;

/**
 * Whisper tends to start the first word after a pause too early (the start absorbs the pause).
 * When a word starts in a quiet stretch (the first 80 ms all below the pause threshold), move its
 * start forward to the first two loud frames, at most 1.5 s and never past its own end or the next
 * word's start. Words are never moved backwards.
 */
export function snapStartsToSpeechOnsets<T extends WordTimestamp>(words: readonly T[], env: EnergyEnvelope): T[] {
  const { frameMs, energyDb } = env;
  if (energyDb.length === 0 || frameMs <= 0) return [...words];
  const thr = quietThresholdDb(env);
  const quietFrames = Math.max(1, Math.round(ONSET_QUIET_WINDOW_MS / frameMs));
  return words.map((w, i) => {
    const s = Math.floor(w.startMs / frameMs);
    if (s < 0 || s + quietFrames >= energyDb.length) return w;
    for (let k = s; k < s + quietFrames; k += 1) if (energyDb[k]! >= thr) return w;
    const nextStart = i + 1 < words.length ? words[i + 1]!.startMs : Number.POSITIVE_INFINITY;
    const limitMs = Math.min(w.endMs - 30, nextStart - 30, w.startMs + ONSET_MAX_SHIFT_MS);
    for (let k = s + quietFrames; k + 1 < energyDb.length && k * frameMs <= limitMs; k += 1) {
      if (energyDb[k]! >= thr && energyDb[k + 1]! >= thr) {
        const startMs = Math.max(w.startMs, k * frameMs - ONSET_LEAD_MS);
        return { ...w, startMs };
      }
    }
    return w;
  });
}
