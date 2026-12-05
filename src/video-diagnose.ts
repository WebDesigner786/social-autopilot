import { execFile as execFileCallback } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { sanitizeRepoSlug } from './card.js';
import { VARIANT_LANGS, type VariantLang } from './lang-plan.js';
import { redactErrorMessage } from './redact.js';
import {
  buildMainCompositionArgs,
  DEFAULT_INTRO_DURATION_SEC,
  DEFAULT_OUTRO_DURATION_SEC,
  detectContentCoverageInVideo,
  getDeviceViewportRect,
  LIVE_CAPTURE_PROFILES,
  parseFfmpegVideoDimensions,
  type CaptureScrollTimeline,
  type ContentCoverageCheckResult,
  type VideoOrientation,
  type ViewportRect,
} from './video.js';
import { DEFAULT_MEDIA_DIR, parseFfmpegDurationMs, type CommandRunner } from './voice.js';

const execFileAsync = promisify(execFileCallback);

export const DEFAULT_DUPLICATE_MAD_THRESHOLD = 0.35;
export const DEFAULT_DIAGNOSE_GRID_SIZE = 160;
export const DEFAULT_GAP_MEDIAN_MULTIPLIER = 1.5;
export const DEFAULT_MAX_MID_SCROLL_DUP_STREAK = 45;
export const DEFAULT_HERO_HOLD_EXCLUSION_SEC = 4.2;
export const DEFAULT_BOTTOM_HOLD_EXCLUSION_SEC = 1.7;

export interface FrameTimestampGap {
  frameIndex: number;
  ptsSec: number;
  deltaMs: number;
}

export interface FrameTimestampDeltaStats {
  videoPath: string;
  label: string;
  width?: number;
  height?: number;
  frameCount: number;
  deltaCount: number;
  meanMs: number;
  stddevMs: number;
  medianMs: number;
  minMs: number;
  maxMs: number;
  gapThresholdMs: number;
  largeGapCount: number;
  sampleLargeGaps: FrameTimestampGap[];
}

export interface ConsecutiveFrameDuplicateStats {
  videoPath: string;
  label: string;
  orientation: VideoOrientation;
  mockupRect: { x: number; y: number; width: number; height: number };
  windowStartSec: number;
  windowEndSec: number | null;
  fps: number;
  gridWidth: number;
  gridHeight: number;
  madThreshold: number;
  totalFrames: number;
  comparedPairs: number;
  exactDuplicateCount: number;
  nearIdenticalCount: number;
  nearIdenticalPct: number;
  movingFramePairs: number;
  maxDuplicateRun: number;
  midScrollStartSec: number;
  midScrollEndSec: number;
  midScrollComparedPairs: number;
  midScrollMaxDuplicateRun: number;
  maxAllowedMidScrollDupStreak: number;
  midScrollStreakExceeded: boolean;
  meanMad: number;
  medianMad: number;
}

export type FilterJitterIssueKind = 'fractional-scale' | 'non-integer-xy' | 'motion-expression';

export interface FilterGraphJitterFinding {
  graphLabel: string;
  target: 'capture' | 'plate';
  filterName: 'scale' | 'zoompan' | 'crop' | 'overlay' | 'pad';
  kind: FilterJitterIssueKind;
  expression: string;
  chain: string;
  reason: string;
}

export interface CaptureDimensionCheck {
  label: string;
  source: 'profile' | 'raw-file' | 'manifest';
  orientation: VideoOrientation;
  deviceType: 'browser' | 'phone';
  captureWidth: number;
  captureHeight: number;
  mockupWidth: number;
  mockupHeight: number;
  matches: boolean;
  detail?: string;
}

export interface ScrollTimelineStallStats {
  label: string;
  available: boolean;
  scrollable: boolean;
  maxScroll: number;
  sampleCount: number;
  midScrollSampleCount: number;
  midScrollStartSec: number;
  midScrollEndSec: number;
  maxStallMs: number;
  maxStallFramesAt30Fps: number;
  maxAllowedFramesAt30Fps: number;
  stalled: boolean;
  maxBackwardJumpPx: number;
  reachedBottom: boolean;
  note?: string;
}

export interface RawCaptureCoverageReport {
  label: string;
  videoPath: string;
  coverage: ContentCoverageCheckResult;
}

export interface VideoDiagnoseCutReport {
  lang?: VariantLang;
  orientation: VideoOrientation;
  label: string;
  videoPath: string;
  frameDeltas: FrameTimestampDeltaStats;
  mockupDuplicates: ConsecutiveFrameDuplicateStats;
  contentCoverage: ContentCoverageCheckResult;
  scrollTimelineCheck?: ScrollTimelineStallStats;
}

export interface VideoDiagnoseChecks {
  passed: boolean;
  captureMotionFindingCount: number;
  dimensionMismatchCount: number;
  contentCoverageFailureCount: number;
  scrollStallFailureCount: number;
  /** Advisory only (pixel-based duplicate streak can fire on whitespace between sections) */
  advisoryPixelStreakWarningCount: number;
  failures: string[];
}

export interface VideoDiagnoseReport {
  repoName: string;
  mediaDir: string;
  rawCaptures: FrameTimestampDeltaStats[];
  rawCaptureCoverage: RawCaptureCoverageReport[];
  cuts: VideoDiagnoseCutReport[];
  filterFindings: FilterGraphJitterFinding[];
  captureDimensionChecks: CaptureDimensionCheck[];
  checks: VideoDiagnoseChecks;
}

export interface DiagnoseRepoVideosOptions {
  mediaDir?: string;
  lang?: VariantLang | 'all';
  rawCapturePaths?: readonly string[];
  mockupRectOverride?: { x: number; y: number; width: number; height: number };
  nearIdenticalMadThreshold?: number;
  maxMidScrollDuplicateStreak?: number;
  ffmpegPath?: string;
  ffprobePath?: string;
  runCommand?: CommandRunner;
}

async function defaultRunCommand(
  command: string,
  args: readonly string[],
  options: { timeoutMs?: number } = {},
): Promise<{ stdout: string; stderr: string }> {
  const res = await execFileAsync(command, [...args], {
    timeout: options.timeoutMs ?? 120_000,
    maxBuffer: 25 * 1024 * 1024,
  });
  return {
    stdout: String(res.stdout ?? ''),
    stderr: String(res.stderr ?? ''),
  };
}

export function resolveFfprobePath(ffmpegPath?: string, explicitFfprobe?: string): string {
  if (explicitFfprobe?.trim()) {
    return explicitFfprobe.trim();
  }
  const ff = ffmpegPath?.trim();
  if (ff && /(?:^|[\\/])ffmpeg(?:\.exe)?$/i.test(ff)) {
    return ff.replace(/ffmpeg(\.exe)?$/i, 'ffprobe$1');
  }
  return 'ffprobe';
}

// ============================================================================
// (a) Frame-Timestamp Delta Analysis
// ============================================================================

export function parseFfprobePtsCsv(stdout: string): number[] {
  const pts: number[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const firstToken = trimmed.split(',')[0]?.trim();
    if (!firstToken || firstToken === 'N/A') continue;
    const val = Number(firstToken);
    if (Number.isFinite(val)) {
      pts.push(val);
    }
  }
  return pts;
}

export function parseFfmpegShowinfoPts(stderr: string): number[] {
  const pts: number[] = [];
  for (const match of stderr.matchAll(/pts_time:\s*(-?\d+(?:\.\d+)?)/g)) {
    const val = Number(match[1]);
    if (Number.isFinite(val)) {
      pts.push(val);
    }
  }
  return pts;
}

export function computeFrameTimestampDeltaStats(
  ptsSecList: readonly number[],
  meta: { videoPath: string; label: string; gapMultiplier?: number },
): FrameTimestampDeltaStats {
  const mult = meta.gapMultiplier ?? DEFAULT_GAP_MEDIAN_MULTIPLIER;
  const deltas: Array<{ frameIndex: number; ptsSec: number; deltaMs: number }> = [];

  for (let i = 1; i < ptsSecList.length; i += 1) {
    const prev = ptsSecList[i - 1]!;
    const curr = ptsSecList[i]!;
    const dtMs = (curr - prev) * 1000;
    if (Number.isFinite(dtMs) && dtMs >= 0) {
      deltas.push({ frameIndex: i, ptsSec: curr, deltaMs: dtMs });
    }
  }

  if (deltas.length === 0) {
    return {
      videoPath: meta.videoPath,
      label: meta.label,
      frameCount: ptsSecList.length,
      deltaCount: 0,
      meanMs: 0,
      stddevMs: 0,
      medianMs: 0,
      minMs: 0,
      maxMs: 0,
      gapThresholdMs: 0,
      largeGapCount: 0,
      sampleLargeGaps: [],
    };
  }

  const values = deltas.map((d) => d.deltaMs);
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const medianMs =
    sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;

  const sum = values.reduce((acc, v) => acc + v, 0);
  const meanMs = sum / values.length;
  const variance = values.reduce((acc, v) => acc + (v - meanMs) ** 2, 0) / values.length;
  const stddevMs = Math.sqrt(variance);
  const minMs = sorted[0]!;
  const maxMs = sorted[sorted.length - 1]!;
  const gapThresholdMs = medianMs * mult;

  const largeGaps = deltas.filter((d) => d.deltaMs > gapThresholdMs);
  const topGaps = [...largeGaps]
    .sort((a, b) => b.deltaMs - a.deltaMs)
    .slice(0, 8)
    .map((g) => ({
      frameIndex: g.frameIndex,
      ptsSec: Number(g.ptsSec.toFixed(3)),
      deltaMs: Number(g.deltaMs.toFixed(2)),
    }));

  return {
    videoPath: meta.videoPath,
    label: meta.label,
    frameCount: ptsSecList.length,
    deltaCount: deltas.length,
    meanMs: Number(meanMs.toFixed(2)),
    stddevMs: Number(stddevMs.toFixed(2)),
    medianMs: Number(medianMs.toFixed(2)),
    minMs: Number(minMs.toFixed(2)),
    maxMs: Number(maxMs.toFixed(2)),
    gapThresholdMs: Number(gapThresholdMs.toFixed(2)),
    largeGapCount: largeGaps.length,
    sampleLargeGaps: topGaps,
  };
}

export async function extractVideoFrameTimestampsSec(
  videoPath: string,
  options: { ffmpegPath?: string; ffprobePath?: string; runCommand?: CommandRunner } = {},
): Promise<number[]> {
  const runCommand = options.runCommand ?? defaultRunCommand;
  const ffprobeBin = resolveFfprobePath(options.ffmpegPath, options.ffprobePath);

  try {
    const probeRes = await runCommand(
      ffprobeBin,
      [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'frame=best_effort_timestamp_time',
        '-of',
        'csv=p=0',
        videoPath,
      ],
      { timeoutMs: 120_000 },
    );
    const parsed = parseFfprobePtsCsv(probeRes.stdout);
    if (parsed.length > 0) {
      return parsed;
    }
  } catch {
    // Fall back to ffmpeg showinfo if ffprobe is unavailable
  }

  const ffmpegBin = options.ffmpegPath?.trim() || 'ffmpeg';
  const showRes = await runCommand(
    ffmpegBin,
    ['-hide_banner', '-i', videoPath, '-vf', 'showinfo', '-f', 'null', '-'],
    { timeoutMs: 120_000 },
  );
  return parseFfmpegShowinfoPts(showRes.stderr);
}

// ============================================================================
// (b) Consecutive Duplicate / Near-Identical Frames in Mockup Region
// ============================================================================

export function analyzeConsecutiveGrayFrames(
  rawBuffer: Buffer,
  gridWidth: number,
  gridHeight: number,
  meta: {
    videoPath: string;
    label: string;
    orientation: VideoOrientation;
    mockupRect: { x: number; y: number; width: number; height: number };
    windowStartSec: number;
    windowEndSec: number | null;
    fps?: number;
    nearIdenticalMadThreshold?: number;
    heroHoldExclusionSec?: number;
    bottomHoldExclusionSec?: number;
    maxMidScrollDuplicateStreak?: number;
  },
): ConsecutiveFrameDuplicateStats {
  const frameSize = Math.max(1, gridWidth * gridHeight);
  const totalFrames = Math.floor(rawBuffer.byteLength / frameSize);
  const madThreshold = meta.nearIdenticalMadThreshold ?? DEFAULT_DUPLICATE_MAD_THRESHOLD;
  const fps = meta.fps && Number.isFinite(meta.fps) && meta.fps > 0 ? meta.fps : 30;
  const heroExclSec = meta.heroHoldExclusionSec ?? DEFAULT_HERO_HOLD_EXCLUSION_SEC;
  const bottomExclSec = meta.bottomHoldExclusionSec ?? DEFAULT_BOTTOM_HOLD_EXCLUSION_SEC;
  const maxAllowedStreak = meta.maxMidScrollDuplicateStreak ?? DEFAULT_MAX_MID_SCROLL_DUP_STREAK;

  if (totalFrames < 2) {
    return {
      videoPath: meta.videoPath,
      label: meta.label,
      orientation: meta.orientation,
      mockupRect: meta.mockupRect,
      windowStartSec: meta.windowStartSec,
      windowEndSec: meta.windowEndSec,
      fps,
      gridWidth,
      gridHeight,
      madThreshold,
      totalFrames,
      comparedPairs: 0,
      exactDuplicateCount: 0,
      nearIdenticalCount: 0,
      nearIdenticalPct: 0,
      movingFramePairs: 0,
      maxDuplicateRun: 0,
      midScrollStartSec: heroExclSec,
      midScrollEndSec: heroExclSec,
      midScrollComparedPairs: 0,
      midScrollMaxDuplicateRun: 0,
      maxAllowedMidScrollDupStreak: maxAllowedStreak,
      midScrollStreakExceeded: false,
      meanMad: 0,
      medianMad: 0,
    };
  }

  const clipDurSec = (totalFrames - 1) / fps;
  const midScrollEndSec = Number(Math.max(heroExclSec, clipDurSec - bottomExclSec).toFixed(2));
  const hasMidScrollWindow = clipDurSec > heroExclSec + bottomExclSec;

  const mads: number[] = [];
  let exactDuplicateCount = 0;
  let nearIdenticalCount = 0;
  let currentRun = 0;
  let maxDuplicateRun = 0;
  let midScrollComparedPairs = 0;
  let midScrollCurrentRun = 0;
  let midScrollMaxDuplicateRun = 0;

  for (let f = 1; f < totalFrames; f += 1) {
    const prevOff = (f - 1) * frameSize;
    const currOff = f * frameSize;
    let absDiffSum = 0;
    for (let p = 0; p < frameSize; p += 1) {
      absDiffSum += Math.abs(rawBuffer[currOff + p]! - rawBuffer[prevOff + p]!);
    }
    const mad = absDiffSum / frameSize;
    mads.push(mad);
    if (absDiffSum === 0) {
      exactDuplicateCount += 1;
    }

    const tSec = f / fps;
    const inMidScroll = hasMidScrollWindow && tSec >= heroExclSec && tSec <= clipDurSec - bottomExclSec;
    if (inMidScroll) {
      midScrollComparedPairs += 1;
    }

    if (mad <= madThreshold) {
      nearIdenticalCount += 1;
      currentRun += 1;
      if (currentRun > maxDuplicateRun) {
        maxDuplicateRun = currentRun;
      }
      if (inMidScroll) {
        midScrollCurrentRun += 1;
        if (midScrollCurrentRun > midScrollMaxDuplicateRun) {
          midScrollMaxDuplicateRun = midScrollCurrentRun;
        }
      } else {
        midScrollCurrentRun = 0;
      }
    } else {
      currentRun = 0;
      midScrollCurrentRun = 0;
    }
  }

  const comparedPairs = mads.length;
  const sortedMads = [...mads].sort((a, b) => a - b);
  const mid = Math.floor(sortedMads.length / 2);
  const medianMad =
    sortedMads.length % 2 === 1 ? sortedMads[mid]! : (sortedMads[mid - 1]! + sortedMads[mid]!) / 2;
  const meanMad = mads.reduce((acc, v) => acc + v, 0) / comparedPairs;

  return {
    videoPath: meta.videoPath,
    label: meta.label,
    orientation: meta.orientation,
    mockupRect: meta.mockupRect,
    windowStartSec: meta.windowStartSec,
    windowEndSec: meta.windowEndSec,
    fps,
    gridWidth,
    gridHeight,
    madThreshold,
    totalFrames,
    comparedPairs,
    exactDuplicateCount,
    nearIdenticalCount,
    nearIdenticalPct: Number(((nearIdenticalCount / comparedPairs) * 100).toFixed(1)),
    movingFramePairs: comparedPairs - nearIdenticalCount,
    maxDuplicateRun,
    midScrollStartSec: heroExclSec,
    midScrollEndSec,
    midScrollComparedPairs,
    midScrollMaxDuplicateRun,
    maxAllowedMidScrollDupStreak: maxAllowedStreak,
    midScrollStreakExceeded: midScrollMaxDuplicateRun > maxAllowedStreak,
    meanMad: Number(meanMad.toFixed(3)),
    medianMad: Number(medianMad.toFixed(3)),
  };
}

export async function measureMockupDuplicateFrames(
  videoPath: string,
  orientation: VideoOrientation,
  options: {
    label: string;
    mockupRect?: { x: number; y: number; width: number; height: number };
    totalDurationSec?: number;
    fps?: number;
    gridSize?: number;
    nearIdenticalMadThreshold?: number;
    maxMidScrollDuplicateStreak?: number;
    ffmpegPath?: string;
    runCommand?: CommandRunner;
  },
): Promise<ConsecutiveFrameDuplicateStats> {
  const defaultRect: ViewportRect = getDeviceViewportRect(
    orientation,
    orientation === 'vertical' ? 'phone' : 'browser',
  );
  const mockupRect = options.mockupRect ?? {
    x: defaultRect.x,
    y: defaultRect.y,
    width: defaultRect.width,
    height: defaultRect.height,
  };
  const grid = Math.max(32, options.gridSize ?? DEFAULT_DIAGNOSE_GRID_SIZE);
  const ffmpegBin = options.ffmpegPath?.trim() || 'ffmpeg';
  const runCommand = options.runCommand ?? defaultRunCommand;

  // Analyze the exact live-preview mockup window (from intro end to outro start)
  const totalDur = options.totalDurationSec;
  const skipIntro = totalDur && totalDur > DEFAULT_INTRO_DURATION_SEC + DEFAULT_OUTRO_DURATION_SEC + 4;
  const windowStartSec = skipIntro ? Number(DEFAULT_INTRO_DURATION_SEC.toFixed(2)) : 0;
  const windowEndSec = skipIntro
    ? Number(Math.max(windowStartSec + 1, totalDur - DEFAULT_OUTRO_DURATION_SEC).toFixed(2))
    : null;
  const windowDurationSec = windowEndSec !== null ? Number((windowEndSec - windowStartSec).toFixed(2)) : null;

  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'social-autopilot-diagnose-'));
  const rawOutPath = path.join(tmpDir, 'mockup-gray.raw');

  try {
    const args: string[] = ['-hide_banner', '-y'];
    if (windowStartSec > 0) {
      args.push('-ss', windowStartSec.toFixed(2));
    }
    args.push('-i', videoPath);
    if (windowDurationSec !== null && windowDurationSec > 0) {
      args.push('-t', windowDurationSec.toFixed(2));
    }
    args.push(
      '-vf',
      `crop=${mockupRect.width}:${mockupRect.height}:${mockupRect.x}:${mockupRect.y},scale=${grid}:${grid},format=gray`,
      '-fps_mode',
      'passthrough',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'gray',
      rawOutPath,
    );

    await runCommand(ffmpegBin, args, { timeoutMs: 120_000 });
    const rawBuffer = await readFile(rawOutPath);
    return analyzeConsecutiveGrayFrames(rawBuffer, grid, grid, {
      videoPath,
      label: options.label,
      orientation,
      mockupRect,
      windowStartSec,
      windowEndSec,
      fps: options.fps,
      nearIdenticalMadThreshold: options.nearIdenticalMadThreshold,
      maxMidScrollDuplicateStreak: options.maxMidScrollDuplicateStreak,
    });
  } finally {
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

// ============================================================================
// (c) FFmpeg Filter Graph Jitter Expression Inspector
// ============================================================================

const INTEGER_LITERAL_RE = /^-?\d+$/;
const MOTION_EXPR_RE = /\b(?:sin|cos|tan)\s*\(|\b(?:t|on|n)\b/;

function hasMotionExpression(val: string | null): boolean {
  if (!val) return false;
  return MOTION_EXPR_RE.test(val);
}

/**
 * Splits a single ffmpeg filter chain into top-level filters by comma `,` while ignoring
 * commas inside single-quoted expressions or parentheses (e.g. `min(1.0+0.0009*on,1.06)`).
 */
function splitFilterChain(chain: string): string[] {
  const parts: string[] = [];
  let cur = '';
  let depth = 0;
  let inSingleQuote = false;

  for (let i = 0; i < chain.length; i += 1) {
    const ch = chain[i]!;
    if (ch === "'" && chain[i - 1] !== '\\') {
      inSingleQuote = !inSingleQuote;
      cur += ch;
      continue;
    }
    if (!inSingleQuote) {
      if (ch === '(') depth += 1;
      else if (ch === ')') depth = Math.max(0, depth - 1);
      else if (ch === ',' && depth === 0) {
        if (cur.trim()) parts.push(cur.trim());
        cur = '';
        continue;
      }
    }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

function stripFilterPadLabels(filterToken: string): string {
  return filterToken
    .replace(/^(?:\[[^\]]+\])+/, '')
    .replace(/(?:\[[^\]]+\])+$/, '')
    .trim();
}

function extractNamedParam(expr: string, paramName: string): string | null {
  const re = new RegExp(`(?:^|:)${paramName}=(?:'([^']*)'|([^:]+))`);
  const m = expr.match(re);
  return (m?.[1] ?? m?.[2] ?? null)?.trim() || null;
}

function isNonIntegerExpression(val: string | null): boolean {
  if (!val) return false;
  if (INTEGER_LITERAL_RE.test(val)) return false;
  return true;
}

/**
 * Inspects an ffmpeg `-filter_complex` string and flags every `scale`, `zoompan`, `crop`,
 * or `overlay` expression with fractional scale or non-integer `x`/`y` coordinates.
 */
export function inspectFilterGraphForJitter(
  filterComplex: string,
  graphLabel: string,
): FilterGraphJitterFinding[] {
  const findings: FilterGraphJitterFinding[] = [];
  const chains = filterComplex
    .split(';')
    .map((c) => c.trim())
    .filter(Boolean);

  for (const chain of chains) {
    const isPlateChain = /\[v_(?:intro|outro)\]/.test(chain);
    const target: 'capture' | 'plate' = isPlateChain ? 'plate' : 'capture';
    const filters = splitFilterChain(chain);

    // Detect `scale=W:H:force_original_aspect_ratio=increase` feeding a dynamic `crop` (e.g. 1.06x overscan zoom)
    const hasOverscanCrop = filters.some((f) => {
      const bare = stripFilterPadLabels(f);
      if (!bare.startsWith('crop=')) return false;
      const xExpr = extractNamedParam(bare.slice(5), 'x');
      const yExpr = extractNamedParam(bare.slice(5), 'y');
      return isNonIntegerExpression(xExpr) || isNonIntegerExpression(yExpr);
    });

    for (const rawFilter of filters) {
      const bare = stripFilterPadLabels(rawFilter);

      if (bare.startsWith('scale=')) {
        const body = bare.slice(6);
        const hasFractionalMath = /\d+\.\d+|[/*]/.test(body);
        const hasIncrease = body.includes('force_original_aspect_ratio=increase');
        const hasMotion = hasMotionExpression(body);
        if (hasFractionalMath || hasIncrease || hasMotion) {
          findings.push({
            graphLabel,
            target,
            filterName: 'scale',
            kind: hasMotion ? 'motion-expression' : 'fractional-scale',
            expression: bare,
            chain,
            reason: hasMotion
              ? 'time-varying motion expression inside scale filter'
              : hasIncrease
                ? hasOverscanCrop
                  ? 'overscan fractional scale (e.g. 1.06x) paired with animated sub-pixel crop on capture'
                  : 'force_original_aspect_ratio=increase overscan scale crops page edges'
                : 'fractional or computed scale expression',
          });
        }
      } else if (bare.startsWith('zoompan=')) {
        const body = bare.slice(8);
        const zExpr = extractNamedParam(body, 'z');
        const xExpr = extractNamedParam(body, 'x');
        const yExpr = extractNamedParam(body, 'y');
        if (zExpr && !INTEGER_LITERAL_RE.test(zExpr)) {
          findings.push({
            graphLabel,
            target,
            filterName: 'zoompan',
            kind: 'fractional-scale',
            expression: bare,
            chain,
            reason: `fractional/animated zoompan scale z='${zExpr}'`,
          });
        }
        if (isNonIntegerExpression(xExpr) || isNonIntegerExpression(yExpr)) {
          findings.push({
            graphLabel,
            target,
            filterName: 'zoompan',
            kind: 'non-integer-xy',
            expression: bare,
            chain,
            reason: `non-integer zoompan coordinates x='${xExpr ?? ''}', y='${yExpr ?? ''}'`,
          });
        }
      } else if (bare.startsWith('crop=')) {
        const body = bare.slice(5);
        const [wPart = '', hPart = ''] = body.split(':');
        const xExpr = extractNamedParam(body, 'x');
        const yExpr = extractNamedParam(body, 'y');
        if (/\d+\.\d+/.test(wPart) || /\d+\.\d+/.test(hPart)) {
          findings.push({
            graphLabel,
            target,
            filterName: 'crop',
            kind: 'fractional-scale',
            expression: bare,
            chain,
            reason: `fractional crop dimensions (${wPart}x${hPart})`,
          });
        }
        if (hasMotionExpression(xExpr) || hasMotionExpression(yExpr) || hasMotionExpression(body)) {
          findings.push({
            graphLabel,
            target,
            filterName: 'crop',
            kind: 'motion-expression',
            expression: bare,
            chain,
            reason: `animated motion crop coordinates x='${xExpr ?? ''}', y='${yExpr ?? ''}' (integer pixel truncation per frame causes 1px trembling)`,
          });
        } else if (isNonIntegerExpression(xExpr) || isNonIntegerExpression(yExpr)) {
          findings.push({
            graphLabel,
            target,
            filterName: 'crop',
            kind: 'non-integer-xy',
            expression: bare,
            chain,
            reason: `non-integer crop coordinates x='${xExpr ?? ''}', y='${yExpr ?? ''}'`,
          });
        }
      } else if (bare.startsWith('overlay=')) {
        const body = bare.slice(8);
        const xExpr = extractNamedParam(body, 'x');
        const yExpr = extractNamedParam(body, 'y');
        const positionalParts = body.split(':');
        const posX = !xExpr && positionalParts[0] && !positionalParts[0].includes('=') ? positionalParts[0] : null;
        const posY = !yExpr && positionalParts[1] && !positionalParts[1].includes('=') ? positionalParts[1] : null;
        const effX = xExpr ?? posX;
        const effY = yExpr ?? posY;
        if (hasMotionExpression(effX) || hasMotionExpression(effY)) {
          findings.push({
            graphLabel,
            target,
            filterName: 'overlay',
            kind: 'motion-expression',
            expression: bare,
            chain,
            reason: `animated motion overlay coordinates x='${effX ?? ''}', y='${effY ?? ''}'`,
          });
        } else if (isNonIntegerExpression(effX) || isNonIntegerExpression(effY)) {
          findings.push({
            graphLabel,
            target,
            filterName: 'overlay',
            kind: 'non-integer-xy',
            expression: bare,
            chain,
            reason: `non-integer overlay coordinates x='${effX ?? ''}', y='${effY ?? ''}'`,
          });
        }
      } else if (bare.startsWith('pad=')) {
        const body = bare.slice(4);
        if (hasMotionExpression(body)) {
          findings.push({
            graphLabel,
            target,
            filterName: 'pad',
            kind: 'motion-expression',
            expression: bare,
            chain,
            reason: 'time-varying motion expression inside pad filter',
          });
        }
      }
    }
  }

  return findings;
}

export function inspectCurrentCompositionFilterGraphs(): FilterGraphJitterFinding[] {
  const configs: Array<{ label: string; args: string[] }> = [
    {
      label: 'vertical (phone live capture)',
      args: buildMainCompositionArgs({
        orientation: 'vertical',
        introImagePath: '<intro>',
        outroImagePath: '<outro>',
        primaryVideoPath: '<mobile-capture>',
        primaryVideoSize: LIVE_CAPTURE_PROFILES.mobile.recordSize,
        primaryFrameOverlayPath: '<frame-vertical-phone>',
        primaryDeviceType: 'phone',
        voiceoverPath: '<voice>',
        assSubtitlePath: '<captions-vertical.ass>',
        outputPath: '<vertical.mp4>',
        totalDurationSec: 36,
      }),
    },
    {
      label: 'vertical (browser desktop fallback)',
      args: buildMainCompositionArgs({
        orientation: 'vertical',
        introImagePath: '<intro>',
        outroImagePath: '<outro>',
        primaryVideoPath: '<desktop-capture>',
        primaryVideoSize: LIVE_CAPTURE_PROFILES.desktop.recordSize,
        primaryFrameOverlayPath: '<frame-vertical-browser>',
        primaryDeviceType: 'browser',
        voiceoverPath: '<voice>',
        assSubtitlePath: '<captions-vertical.ass>',
        outputPath: '<vertical-desktop.mp4>',
        totalDurationSec: 36,
      }),
    },
    {
      label: 'landscape (browser live capture)',
      args: buildMainCompositionArgs({
        orientation: 'landscape',
        introImagePath: '<intro>',
        outroImagePath: '<outro>',
        primaryVideoPath: '<desktop-capture>',
        primaryVideoSize: LIVE_CAPTURE_PROFILES.desktop.recordSize,
        primaryFrameOverlayPath: '<frame-landscape-browser>',
        primaryDeviceType: 'browser',
        voiceoverPath: '<voice>',
        assSubtitlePath: '<captions-landscape.ass>',
        outputPath: '<landscape.mp4>',
        totalDurationSec: 36,
      }),
    },
  ];

  const all: FilterGraphJitterFinding[] = [];
  for (const cfg of configs) {
    const fcIdx = cfg.args.indexOf('-filter_complex');
    if (fcIdx >= 0 && cfg.args[fcIdx + 1]) {
      all.push(...inspectFilterGraphForJitter(cfg.args[fcIdx + 1]!, cfg.label));
    }
  }
  return all;
}

/**
 * Analyzes a persisted per-frame `scrollY` capture timeline (from `video.json`) for stalls
 * outside the designed hero hold (first 4.2s) and bottom hold (last 1.7s).
 * Immune to false positives from blank whitespace between page sections.
 */
export function analyzeScrollTimelineForStalls(
  timeline: CaptureScrollTimeline,
  options: {
    label: string;
    heroHoldExclusionSec?: number;
    bottomHoldExclusionSec?: number;
    maxAllowedFramesAt30Fps?: number;
  },
): ScrollTimelineStallStats {
  const heroExclSec = options.heroHoldExclusionSec ?? DEFAULT_HERO_HOLD_EXCLUSION_SEC;
  const bottomExclSec = options.bottomHoldExclusionSec ?? DEFAULT_BOTTOM_HOLD_EXCLUSION_SEC;
  const maxAllowedFrames = options.maxAllowedFramesAt30Fps ?? DEFAULT_MAX_MID_SCROLL_DUP_STREAK;
  const samples = Array.isArray(timeline.samples) ? timeline.samples : [];
  const totalMs =
    timeline.totalMs > 0
      ? timeline.totalMs
      : samples.length > 0
        ? samples[samples.length - 1]![0]
        : 0;
  const totalSec = totalMs / 1000;
  const midStartMs = heroExclSec * 1000;
  const midEndMs = Math.max(midStartMs, totalMs - bottomExclSec * 1000);

  if (samples.length < 2) {
    return {
      label: options.label,
      available: true,
      scrollable: timeline.maxScroll > 0,
      maxScroll: timeline.maxScroll,
      sampleCount: samples.length,
      midScrollSampleCount: 0,
      midScrollStartSec: heroExclSec,
      midScrollEndSec: Number((midEndMs / 1000).toFixed(2)),
      maxStallMs: 0,
      maxStallFramesAt30Fps: 0,
      maxAllowedFramesAt30Fps: maxAllowedFrames,
      stalled: false,
      maxBackwardJumpPx: 0,
      reachedBottom: false,
      note: 'fewer than 2 scrollY samples recorded',
    };
  }

  if (timeline.maxScroll <= 0) {
    return {
      label: options.label,
      available: true,
      scrollable: false,
      maxScroll: 0,
      sampleCount: samples.length,
      midScrollSampleCount: 0,
      midScrollStartSec: heroExclSec,
      midScrollEndSec: Number((midEndMs / 1000).toFixed(2)),
      maxStallMs: 0,
      maxStallFramesAt30Fps: 0,
      maxAllowedFramesAt30Fps: maxAllowedFrames,
      stalled: false,
      maxBackwardJumpPx: 0,
      reachedBottom: true,
      note: 'page height <= viewport (no vertical scroll range)',
    };
  }

  const midSamples = samples.filter(([tMs]) => tMs >= midStartMs && tMs <= midEndMs);
  let maxStallMs = 0;
  let stallAnchorMs: number | null = null;
  let prevY: number | null = null;
  let maxBackwardJumpPx = 0;

  for (const [tMs, y] of midSamples) {
    if (prevY !== null) {
      if (y < prevY) {
        maxBackwardJumpPx = Math.max(maxBackwardJumpPx, prevY - y);
      }
      if (y === prevY && y < timeline.maxScroll) {
        if (stallAnchorMs === null) {
          stallAnchorMs = tMs;
        }
        const span = Math.max(0, tMs - stallAnchorMs);
        if (span > maxStallMs) {
          maxStallMs = span;
        }
      } else {
        stallAnchorMs = tMs;
      }
    } else {
      stallAnchorMs = tMs;
    }
    prevY = y;
  }

  const maxStallFramesAt30Fps = Math.round((maxStallMs / 1000) * 30);
  const lastY = samples[samples.length - 1]![1];
  const reachedBottom = lastY >= Math.max(0, timeline.maxScroll - 4);
  const stalled = totalSec > heroExclSec + bottomExclSec && maxStallFramesAt30Fps > maxAllowedFrames;

  return {
    label: options.label,
    available: true,
    scrollable: true,
    maxScroll: timeline.maxScroll,
    sampleCount: samples.length,
    midScrollSampleCount: midSamples.length,
    midScrollStartSec: heroExclSec,
    midScrollEndSec: Number((midEndMs / 1000).toFixed(2)),
    maxStallMs: Math.round(maxStallMs),
    maxStallFramesAt30Fps,
    maxAllowedFramesAt30Fps: maxAllowedFrames,
    stalled,
    maxBackwardJumpPx,
    reachedBottom,
  };
}

function doesCaptureDimensionMatchMockup(
  captureW: number,
  captureH: number,
  mockupW: number,
  mockupH: number,
  deviceType: 'browser' | 'phone',
): { matches: boolean; detail: string } {
  if (captureW === mockupW && captureH === mockupH) {
    return { matches: true, detail: '1:1 exact pixel match (zero ffmpeg scale)' };
  }
  const capAspect = captureW / Math.max(1, captureH);
  const mockAspect = mockupW / Math.max(1, mockupH);
  const aspectDelta = Math.abs(capAspect - mockAspect);
  // For mobile phone captures, Playwright records in CSS viewport pixels (390x780, exact 1:2 aspect)
  // and ffmpeg applies one constant uniform lanczos upscale to the phone viewport (520x1040) with zero crop.
  if (deviceType === 'phone' && captureW <= mockupW && captureH <= mockupH && aspectDelta < 0.005) {
    return {
      matches: true,
      detail: `exact aspect match (${capAspect.toFixed(3)} == ${mockAspect.toFixed(3)}); 1x uniform lanczos upscale in ffmpeg, no Playwright upscale`,
    };
  }
  return {
    matches: false,
    detail: `aspect=${capAspect.toFixed(3)} vs mockup=${mockAspect.toFixed(3)}`,
  };
}

export function checkConfiguredCaptureProfileDimensions(): CaptureDimensionCheck[] {
  const checks: CaptureDimensionCheck[] = [];
  for (const profile of [LIVE_CAPTURE_PROFILES.mobile, LIVE_CAPTURE_PROFILES.desktop]) {
    const mockup = getDeviceViewportRect(profile.orientation, profile.deviceType);
    const neverPlaywrightUpscaled =
      profile.recordSize.width <= profile.viewport.width &&
      profile.recordSize.height <= profile.viewport.height;
    const fit = doesCaptureDimensionMatchMockup(
      profile.recordSize.width,
      profile.recordSize.height,
      mockup.width,
      mockup.height,
      profile.deviceType,
    );
    const matches = neverPlaywrightUpscaled && fit.matches;
    checks.push({
      label: `${profile.label} -> ${profile.orientation}/${profile.deviceType}`,
      source: 'profile',
      orientation: profile.orientation,
      deviceType: profile.deviceType,
      captureWidth: profile.recordSize.width,
      captureHeight: profile.recordSize.height,
      mockupWidth: mockup.width,
      mockupHeight: mockup.height,
      matches,
      detail:
        `viewport ${profile.viewport.width}x${profile.viewport.height} @ DSF ${profile.deviceScaleFactor}; ` +
        (neverPlaywrightUpscaled
          ? fit.detail
          : `INVALID: recordSize (${profile.recordSize.width}x${profile.recordSize.height}) > viewport (${profile.viewport.width}x${profile.viewport.height}) causes Playwright gray canvas`),
    });
  }
  return checks;
}

export async function probeVideoPixelDimensions(
  videoPath: string,
  options: { ffmpegPath?: string; ffprobePath?: string; runCommand?: CommandRunner } = {},
): Promise<{ width: number; height: number } | undefined> {
  const runCommand = options.runCommand ?? defaultRunCommand;
  const ffprobeBin = resolveFfprobePath(options.ffmpegPath, options.ffprobePath);

  try {
    const res = await runCommand(
      ffprobeBin,
      [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=width,height',
        '-of',
        'csv=p=0:s=x',
        videoPath,
      ],
      { timeoutMs: 30_000 },
    );
    const m = res.stdout.trim().match(/(\d{2,5})x(\d{2,5})/);
    if (m) {
      const width = Number(m[1]);
      const height = Number(m[2]);
      if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
        return { width, height };
      }
    }
  } catch {
    // Fall back to ffmpeg stderr parsing
  }

  try {
    const ffmpegBin = options.ffmpegPath?.trim() || 'ffmpeg';
    const res = await runCommand(
      ffmpegBin,
      ['-hide_banner', '-i', videoPath, '-t', '0.01', '-f', 'null', '-'],
      { timeoutMs: 30_000 },
    );
    return parseFfmpegVideoDimensions(res.stderr);
  } catch (err) {
    return parseFfmpegVideoDimensions(redactErrorMessage(err));
  }
}

// ============================================================================
// Repo Discovery & End-to-End Diagnostic Runner
// ============================================================================

async function fileExistsNonEmpty(filePath: string): Promise<boolean> {
  try {
    const info = await stat(filePath);
    return info.isFile() && info.size > 0;
  } catch {
    return false;
  }
}

async function discoverRawCaptureFiles(
  repoDir: string,
  targetLangs: readonly VariantLang[],
  explicitPaths: readonly string[] = [],
): Promise<Array<{ label: string; videoPath: string }>> {
  const found: Array<{ label: string; videoPath: string }> = [];
  const seen = new Set<string>();

  const pushIfValid = async (label: string, filePath: string) => {
    const resolved = path.resolve(filePath);
    if (seen.has(resolved)) return;
    if (await fileExistsNonEmpty(resolved)) {
      seen.add(resolved);
      found.push({ label, videoPath: resolved });
    }
  };

  for (const rawPath of explicitPaths) {
    await pushIfValid(`raw:${path.basename(rawPath)}`, rawPath);
  }

  const scanDirs = [
    path.join(repoDir, 'capture'),
    ...targetLangs.map((lang) => path.join(repoDir, lang, 'capture')),
  ];
  for (const dir of scanDirs) {
    try {
      const entries = (await readdir(dir)).sort();
      for (const name of entries) {
        if (/\.(?:webm|mp4|mkv)$/i.test(name)) {
          await pushIfValid(`raw:${path.relative(repoDir, path.join(dir, name))}`, path.join(dir, name));
        }
      }
    } catch {
      // Directory does not exist
    }
  }

  // Also check for any .webm or raw-*.mp4 sitting directly in repoDir or lang dirs
  for (const dir of [repoDir, ...targetLangs.map((l) => path.join(repoDir, l))]) {
    try {
      const entries = (await readdir(dir)).sort();
      for (const name of entries) {
        if (/\.webm$/i.test(name) || /^raw-.*\.(?:mp4|webm)$/i.test(name)) {
          await pushIfValid(`raw:${path.relative(repoDir, path.join(dir, name))}`, path.join(dir, name));
        }
      }
    } catch {
      // Directory does not exist
    }
  }

  return found;
}

export async function diagnoseRepoVideos(
  repoName: string,
  options: DiagnoseRepoVideosOptions = {},
): Promise<VideoDiagnoseReport> {
  const slug = sanitizeRepoSlug(repoName);
  const mediaRoot = path.resolve(options.mediaDir ?? DEFAULT_MEDIA_DIR);
  const repoDir = path.join(mediaRoot, slug);
  const targetLangs: VariantLang[] =
    options.lang && options.lang !== 'all' ? [options.lang] : [...VARIANT_LANGS];

  const runCommand = options.runCommand ?? defaultRunCommand;
  const ffmpegPath = options.ffmpegPath;
  const ffprobePath = options.ffprobePath;

  // (a) Discover and analyze any raw capture clips (timestamps + pixel dimensions + content coverage)
  const rawFiles = await discoverRawCaptureFiles(repoDir, targetLangs, options.rawCapturePaths);
  const rawCaptures: FrameTimestampDeltaStats[] = [];
  const rawCaptureCoverage: RawCaptureCoverageReport[] = [];
  const captureDimensionChecks: CaptureDimensionCheck[] = checkConfiguredCaptureProfileDimensions();

  for (const raw of rawFiles) {
    const [pts, dims] = await Promise.all([
      extractVideoFrameTimestampsSec(raw.videoPath, {
        ffmpegPath,
        ffprobePath,
        runCommand,
      }),
      probeVideoPixelDimensions(raw.videoPath, {
        ffmpegPath,
        ffprobePath,
        runCommand,
      }),
    ]);
    const stats = computeFrameTimestampDeltaStats(pts, {
      videoPath: raw.videoPath,
      label: raw.label,
    });
    const rawDurationSec = pts.length > 0 ? pts[pts.length - 1]! : undefined;
    const rawCoverage = await detectContentCoverageInVideo(raw.videoPath, {
      totalDurationSec: rawDurationSec,
      ffmpegPath,
      runCommand,
    });
    rawCaptureCoverage.push({
      label: raw.label,
      videoPath: raw.videoPath,
      coverage: rawCoverage,
    });
    if (dims) {
      stats.width = dims.width;
      stats.height = dims.height;
      const isPortrait =
        /mobile|phone/i.test(raw.label) || (!/desktop|browser/i.test(raw.label) && dims.height > dims.width);
      const orientation: VideoOrientation = isPortrait ? 'vertical' : 'landscape';
      const deviceType: 'phone' | 'browser' = isPortrait ? 'phone' : 'browser';
      const mockup = getDeviceViewportRect(orientation, deviceType);
      const fit = doesCaptureDimensionMatchMockup(dims.width, dims.height, mockup.width, mockup.height, deviceType);
      captureDimensionChecks.push({
        label: `${raw.label} -> ${orientation}/${deviceType}`,
        source: 'raw-file',
        orientation,
        deviceType,
        captureWidth: dims.width,
        captureHeight: dims.height,
        mockupWidth: mockup.width,
        mockupHeight: mockup.height,
        matches: fit.matches,
        detail: fit.detail,
      });
    }
    rawCaptures.push(stats);
  }

  // Load any captureDimensions & captureScrollTimelines persisted in media/<repo>/<lang>/video.json
  const scrollTimelinesByLang = new Map<
    string,
    { desktop?: CaptureScrollTimeline; mobile?: CaptureScrollTimeline }
  >();
  for (const lang of targetLangs) {
    const manifestPath = path.join(repoDir, lang, 'video.json');
    try {
      const rawJson = await readFile(manifestPath, 'utf8');
      const parsed = JSON.parse(rawJson) as {
        captureDimensions?: {
          desktop?: { width: number; height: number };
          mobile?: { width: number; height: number };
        };
        captureScrollTimelines?: {
          desktop?: CaptureScrollTimeline;
          mobile?: CaptureScrollTimeline;
        };
      };
      if (parsed.captureScrollTimelines) {
        scrollTimelinesByLang.set(lang, parsed.captureScrollTimelines);
      }
      if (parsed.captureDimensions?.mobile) {
        const m = parsed.captureDimensions.mobile;
        const mockup = getDeviceViewportRect('vertical', 'phone');
        const fit = doesCaptureDimensionMatchMockup(m.width, m.height, mockup.width, mockup.height, 'phone');
        captureDimensionChecks.push({
          label: `${lang}/video.json mobile -> vertical/phone`,
          source: 'manifest',
          orientation: 'vertical',
          deviceType: 'phone',
          captureWidth: m.width,
          captureHeight: m.height,
          mockupWidth: mockup.width,
          mockupHeight: mockup.height,
          matches: fit.matches,
          detail: fit.detail,
        });
      }
      if (parsed.captureDimensions?.desktop) {
        const d = parsed.captureDimensions.desktop;
        const mockup = getDeviceViewportRect('landscape', 'browser');
        const fit = doesCaptureDimensionMatchMockup(d.width, d.height, mockup.width, mockup.height, 'browser');
        captureDimensionChecks.push({
          label: `${lang}/video.json desktop -> landscape/browser`,
          source: 'manifest',
          orientation: 'landscape',
          deviceType: 'browser',
          captureWidth: d.width,
          captureHeight: d.height,
          mockupWidth: mockup.width,
          mockupHeight: mockup.height,
          matches: fit.matches,
          detail: fit.detail,
        });
      }
    } catch {
      // No manifest or no captureDimensions recorded yet
    }
  }

  // Discover media/<repo>/<lang>/vertical.mp4 & landscape.mp4 (and legacy flat media/<repo>/)
  const cutTargets: Array<{
    lang?: VariantLang;
    orientation: VideoOrientation;
    label: string;
    videoPath: string;
  }> = [];

  for (const lang of targetLangs) {
    for (const orientation of ['vertical', 'landscape'] as const) {
      const candidate = path.join(repoDir, lang, `${orientation}.mp4`);
      if (await fileExistsNonEmpty(candidate)) {
        cutTargets.push({
          lang,
          orientation,
          label: `${lang}/${orientation}.mp4`,
          videoPath: candidate,
        });
      }
    }
  }

  if (cutTargets.length === 0) {
    for (const orientation of ['vertical', 'landscape'] as const) {
      const candidate = path.join(repoDir, `${orientation}.mp4`);
      if (await fileExistsNonEmpty(candidate)) {
        cutTargets.push({
          orientation,
          label: `${orientation}.mp4`,
          videoPath: candidate,
        });
      }
    }
  }

  // (a)+(b) Analyze each rendered vertical.mp4 and landscape.mp4
  const cuts: VideoDiagnoseCutReport[] = [];
  for (const cut of cutTargets) {
    const pts = await extractVideoFrameTimestampsSec(cut.videoPath, {
      ffmpegPath,
      ffprobePath,
      runCommand,
    });
    const frameDeltas = computeFrameTimestampDeltaStats(pts, {
      videoPath: cut.videoPath,
      label: cut.label,
    });

    // Derive totalDurationSec from last PTS (or ffmpeg probe fallback)
    let totalDurationSec = pts.length > 0 ? pts[pts.length - 1]! : undefined;
    if (!totalDurationSec) {
      try {
        const probeRes = await runCommand(
          ffmpegPath?.trim() || 'ffmpeg',
          ['-hide_banner', '-i', cut.videoPath, '-t', '0.01', '-f', 'null', '-'],
          { timeoutMs: 30_000 },
        );
        const ms = parseFfmpegDurationMs(probeRes.stderr);
        if (ms) totalDurationSec = ms / 1000;
      } catch (err) {
        const ms = parseFfmpegDurationMs(redactErrorMessage(err));
        if (ms) totalDurationSec = ms / 1000;
      }
    }

    const detectedFps =
      frameDeltas.medianMs > 0 ? Math.max(1, Math.round(1000 / frameDeltas.medianMs)) : 30;
    const mockupDuplicates = await measureMockupDuplicateFrames(cut.videoPath, cut.orientation, {
      label: cut.label,
      mockupRect: options.mockupRectOverride,
      totalDurationSec,
      fps: detectedFps,
      nearIdenticalMadThreshold: options.nearIdenticalMadThreshold,
      maxMidScrollDuplicateStreak: options.maxMidScrollDuplicateStreak,
      ffmpegPath,
      runCommand,
    });

    const contentCoverage = await detectContentCoverageInVideo(cut.videoPath, {
      cropRect: mockupDuplicates.mockupRect,
      windowStartSec: mockupDuplicates.windowStartSec,
      windowEndSec: mockupDuplicates.windowEndSec ?? undefined,
      totalDurationSec,
      ffmpegPath,
      runCommand,
    });

    const langTimelines = cut.lang ? scrollTimelinesByLang.get(cut.lang) : undefined;
    const matchingTimeline =
      cut.orientation === 'vertical' ? langTimelines?.mobile : langTimelines?.desktop;
    const scrollTimelineCheck = matchingTimeline
      ? analyzeScrollTimelineForStalls(matchingTimeline, {
          label: cut.label,
          maxAllowedFramesAt30Fps: options.maxMidScrollDuplicateStreak,
        })
      : undefined;

    cuts.push({
      lang: cut.lang,
      orientation: cut.orientation,
      label: cut.label,
      videoPath: cut.videoPath,
      frameDeltas,
      mockupDuplicates,
      contentCoverage,
      ...(scrollTimelineCheck ? { scrollTimelineCheck } : {}),
    });
  }

  // (c) Inspect composition ffmpeg filter graphs
  const filterFindings = inspectCurrentCompositionFilterGraphs();
  const captureFindings = filterFindings.filter((f) => f.target === 'capture');

  // Evaluate hard diagnostic checks (pixel-based duplicate streak is advisory only)
  const failures: string[] = [];
  if (captureFindings.length > 0) {
    failures.push(
      `capture filter graph has ${captureFindings.length} non-integer/motion/overscan finding(s) (expected 0)`,
    );
  }
  const dimMismatches = captureDimensionChecks.filter((c) => !c.matches);
  for (const m of dimMismatches) {
    failures.push(
      `capture size mismatch (${m.label}): capture=${m.captureWidth}x${m.captureHeight} vs mockup=${m.mockupWidth}x${m.mockupHeight}${m.detail ? ` (${m.detail})` : ''}`,
    );
  }
  const cutCoverageFailures = cuts.filter((c) => c.contentCoverage.failed);
  for (const c of cutCoverageFailures) {
    failures.push(
      `content-coverage failed on ${c.label}: ${c.contentCoverage.failedFrameCount}/${c.contentCoverage.sampledFrameCount} sampled frames failed (${c.contentCoverage.reasons.join('; ')})`,
    );
  }
  const rawCoverageFailures = rawCaptureCoverage.filter((r) => r.coverage.failed);
  for (const r of rawCoverageFailures) {
    failures.push(
      `content-coverage failed on ${r.label}: ${r.coverage.failedFrameCount}/${r.coverage.sampledFrameCount} sampled frames failed (${r.coverage.reasons.join('; ')})`,
    );
  }
  const scrollStallFailures = cuts.filter((c) => c.scrollTimelineCheck?.stalled);
  for (const c of scrollStallFailures) {
    const s = c.scrollTimelineCheck!;
    failures.push(
      `scrollY timeline stalled on ${c.label}: ${s.maxStallFramesAt30Fps} frames (${s.maxStallMs}ms) > limit ${s.maxAllowedFramesAt30Fps} frames outside holds [${s.midScrollStartSec}s..${s.midScrollEndSec}s]`,
    );
  }
  const advisoryPixelWarnings = cuts.filter((c) => c.mockupDuplicates.midScrollStreakExceeded).length;

  return {
    repoName: slug,
    mediaDir: mediaRoot,
    rawCaptures,
    rawCaptureCoverage,
    cuts,
    filterFindings,
    captureDimensionChecks,
    checks: {
      passed: failures.length === 0,
      captureMotionFindingCount: captureFindings.length,
      dimensionMismatchCount: dimMismatches.length,
      contentCoverageFailureCount: cutCoverageFailures.length + rawCoverageFailures.length,
      scrollStallFailureCount: scrollStallFailures.length,
      advisoryPixelStreakWarningCount: advisoryPixelWarnings,
      failures,
    },
  };
}

export function formatVideoDiagnoseReport(report: VideoDiagnoseReport): string {
  const lines: string[] = [
    `=== Video Jitter Diagnostics: ${report.repoName} ===`,
    '',
    '--- (a) Frame-Timestamp Deltas (Raw Captures & Rendered Cuts) ---',
  ];

  if (report.rawCaptures.length === 0) {
    lines.push(
      'Raw capture clips: none found on disk (Playwright captures run in a temp dir during render; pass --raw <path> to analyze a saved .webm/.mp4 clip).',
    );
  } else {
    for (const raw of report.rawCaptures) {
      const sizeStr = raw.width && raw.height ? ` size=${raw.width}x${raw.height}` : '';
      lines.push(
        `[RAW] ${raw.label}:${sizeStr} frames=${raw.frameCount}, mean=${raw.meanMs}ms, stddev=${raw.stddevMs}ms, median=${raw.medianMs}ms, max=${raw.maxMs}ms, gaps(>1.5x median ${raw.gapThresholdMs}ms)=${raw.largeGapCount}`,
      );
      if (raw.sampleLargeGaps.length > 0) {
        const gapStr = raw.sampleLargeGaps
          .map((g) => `f#${g.frameIndex}@${g.ptsSec}s:${g.deltaMs}ms`)
          .join(', ');
        lines.push(`      largest gaps: ${gapStr}`);
      }
    }
  }

  if (report.cuts.length === 0) {
    lines.push('Rendered cuts: none found under media/<repo>/<lang>/{vertical,landscape}.mp4.');
  } else {
    for (const cut of report.cuts) {
      const d = cut.frameDeltas;
      lines.push(
        `[CUT] ${cut.label}: frames=${d.frameCount}, mean=${d.meanMs}ms, stddev=${d.stddevMs}ms, median=${d.medianMs}ms, max=${d.maxMs}ms, gaps(>1.5x median ${d.gapThresholdMs}ms)=${d.largeGapCount}`,
      );
    }
  }

  lines.push('', '--- (b) Scroll Continuity (scrollY Timeline Check + Advisory Pixel Duplicate Telemetry) ---');
  if (report.cuts.length === 0) {
    lines.push('(no rendered cuts to analyze)');
  } else {
    for (const cut of report.cuts) {
      const dup = cut.mockupDuplicates;
      const winLabel =
        dup.windowEndSec !== null
          ? `${dup.windowStartSec}s..${dup.windowEndSec}s`
          : `${dup.windowStartSec}s..end`;
      lines.push(
        `[${cut.label}] rect=(${dup.mockupRect.x},${dup.mockupRect.y},${dup.mockupRect.width}x${dup.mockupRect.height}) window=${winLabel} frames=${dup.totalFrames} pairs=${dup.comparedPairs} fps=${dup.fps}`,
      );
      if (cut.scrollTimelineCheck) {
        const s = cut.scrollTimelineCheck;
        const stStatus = s.stalled ? 'FAIL' : 'PASS';
        const noteStr = s.note ? ` (${s.note})` : '';
        lines.push(
          `   scrollY timeline (outside first ${s.midScrollStartSec}s & last ${DEFAULT_BOTTOM_HOLD_EXCLUSION_SEC}s; ${s.midScrollSampleCount}/${s.sampleCount} samples, maxScroll=${s.maxScroll}px): max stall=${s.maxStallFramesAt30Fps} frames (${s.maxStallMs}ms, limit <= ${s.maxAllowedFramesAt30Fps} frames)${noteStr} [${stStatus}]`,
        );
      } else {
        lines.push(
          '   scrollY timeline: not present in video.json (re-render to persist per-frame scrollY) [ADVISORY]',
        );
      }
      lines.push(
        `   pixel duplicates [ADVISORY]: exact=${dup.exactDuplicateCount} | near-identical (MAD <= ${dup.madThreshold}): ${dup.nearIdenticalCount}/${dup.comparedPairs} (${dup.nearIdenticalPct}%) | moving=${dup.movingFramePairs} | max streak full=${dup.maxDuplicateRun}, mid-scroll=${dup.midScrollMaxDuplicateRun} | MAD mean=${dup.meanMad}, median=${dup.medianMad}`,
      );
    }
  }

  lines.push('', '--- (c) FFmpeg Filter Graph Non-Integer / Motion Expression Check ---');
  const captureFindings = report.filterFindings.filter((f) => f.target === 'capture');
  const plateFindings = report.filterFindings.filter((f) => f.target === 'plate');

  if (captureFindings.length === 0) {
    lines.push('Capture chains: 0 non-integer / motion / overscan findings (expected 0) [PASS]');
  } else {
    lines.push(`Capture chains: ${captureFindings.length} finding(s) (expected 0) [FAIL]`);
    for (const f of captureFindings) {
      lines.push(`  • [${f.graphLabel}] (${f.filterName} / ${f.kind}): ${f.reason}`);
      lines.push(`    expr: ${f.expression}`);
    }
  }

  if (plateFindings.length === 0) {
    lines.push('Intro/Outro plate chains: 0 findings (static plates) [PASS]');
  } else {
    lines.push(`Intro/Outro plate chains (${plateFindings.length} finding(s)):`);
    for (const f of plateFindings) {
      lines.push(`  • [${f.graphLabel}] (${f.filterName} / ${f.kind}): ${f.reason}`);
      lines.push(`    expr: ${f.expression}`);
    }
  }

  lines.push('', '--- (d) Capture Pixel Size vs Mockup Viewport Size ---');
  for (const dim of report.captureDimensionChecks) {
    const status = dim.matches ? 'MATCH' : 'MISMATCH';
    const extra = dim.detail ? ` (${dim.detail})` : '';
    lines.push(
      `[${dim.source.toUpperCase()}] ${dim.label}: capture=${dim.captureWidth}x${dim.captureHeight} vs mockup=${dim.mockupWidth}x${dim.mockupHeight}${extra} [${status}]`,
    );
  }

  lines.push('', '--- (e) Content-Coverage Check (Playwright Gray 128,128,128 & Edge Strips) ---');
  if (report.rawCaptureCoverage.length === 0 && report.cuts.length === 0) {
    lines.push('(no raw captures or rendered cuts to check)');
  } else {
    for (const r of report.rawCaptureCoverage) {
      const c = r.coverage;
      const status = c.failed ? 'FAIL' : 'PASS';
      lines.push(
        `[RAW] ${r.label}: sampled=${c.sampledFrameCount}, maxGray=${(c.maxGrayPixelRatio * 100).toFixed(2)}%, right8pxGrayFrames=${c.rightEdgeUniformGrayCount}, bottom8pxGrayFrames=${c.bottomEdgeUniformGrayCount} [${status}]`,
      );
      if (c.failed && c.reasons.length > 0) {
        lines.push(`      reasons: ${c.reasons.join('; ')}`);
      }
    }
    for (const cut of report.cuts) {
      const c = cut.contentCoverage;
      const status = c.failed ? 'FAIL' : 'PASS';
      lines.push(
        `[CUT] ${cut.label}: sampled=${c.sampledFrameCount}, maxGray=${(c.maxGrayPixelRatio * 100).toFixed(2)}%, right8pxGrayFrames=${c.rightEdgeUniformGrayCount}, bottom8pxGrayFrames=${c.bottomEdgeUniformGrayCount} [${status}]`,
      );
      if (c.failed && c.reasons.length > 0) {
        lines.push(`      reasons: ${c.reasons.join('; ')}`);
      }
    }
  }

  lines.push('', '--- Summary ---');
  if (report.checks.passed) {
    lines.push('Overall diagnostics: PASS');
  } else {
    lines.push(`Overall diagnostics: FAIL (${report.checks.failures.length} issue(s))`);
    for (const fail of report.checks.failures) {
      lines.push(`  - ${fail}`);
    }
  }

  return `${lines.join('\n')}\n`;
}
