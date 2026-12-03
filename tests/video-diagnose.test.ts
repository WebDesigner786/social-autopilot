import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CaptureScrollTimeline } from '../src/video.js';
import {
  analyzeConsecutiveGrayFrames,
  analyzeScrollTimelineForStalls,
  checkConfiguredCaptureProfileDimensions,
  computeFrameTimestampDeltaStats,
  diagnoseRepoVideos,
  formatVideoDiagnoseReport,
  inspectCurrentCompositionFilterGraphs,
  inspectFilterGraphForJitter,
  parseFfmpegShowinfoPts,
  parseFfprobePtsCsv,
} from '../src/video-diagnose.js';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'social-autopilot-diagnose-'));
  tempDirs.push(dir);
  return dir;
}

async function makeCleanFramePng(width = 200, height = 400): Promise<Buffer> {
  return sharp(
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
        <rect width="${width}" height="${height}" fill="#0f172a"/>
        <rect x="8" y="8" width="${width - 16}" height="48" fill="#2563eb"/>
        <rect x="8" y="72" width="${width - 16}" height="${height - 84}" fill="#1e293b"/>
      </svg>`,
    ),
  )
    .png()
    .toBuffer();
}

async function makeGrayPaddedFramePng(width = 200, height = 400): Promise<Buffer> {
  return sharp(
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
        <rect width="${width}" height="${height}" fill="#808080"/>
        <rect x="0" y="0" width="${Math.floor(width * 0.7)}" height="${Math.floor(height * 0.7)}" fill="#0f172a"/>
      </svg>`,
    ),
  )
    .png()
    .toBuffer();
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe('video:diagnose frame-timestamp delta analysis', () => {
  it('parses ffprobe CSV and ffmpeg showinfo PTS output accurately', () => {
    const csv = ['0.000000', '0.033333', 'N/A', '0.066667', '0.166667,extra'].join('\n');
    expect(parseFfprobePtsCsv(csv)).toEqual([0, 0.033333, 0.066667, 0.166667]);

    const showinfo = [
      '[Parsed_showinfo_0 @ 0x1] n:   0 pts:      0 pts_time:0       pos:     100',
      '[Parsed_showinfo_0 @ 0x1] n:   1 pts:    512 pts_time:0.033333 pos:    200',
      '[Parsed_showinfo_0 @ 0x1] n:   2 pts:   1024 pts_time:0.066667 pos:    300',
      '[Parsed_showinfo_0 @ 0x1] n:   3 pts:   2560 pts_time:0.166667 pos:    400',
    ].join('\n');
    expect(parseFfmpegShowinfoPts(showinfo)).toEqual([0, 0.033333, 0.066667, 0.166667]);
  });

  it('computes mean, stddev, median, max, and gaps > 1.5x median', () => {
    const ptsSec = [0, 0.04, 0.08, 0.12, 0.16, 0.2, 0.24, 0.28, 0.32, 0.36, 0.48];
    const stats = computeFrameTimestampDeltaStats(ptsSec, {
      videoPath: '/tmp/raw-mobile.webm',
      label: 'raw-mobile.webm',
    });

    expect(stats.frameCount).toBe(11);
    expect(stats.deltaCount).toBe(10);
    expect(stats.medianMs).toBe(40);
    expect(stats.gapThresholdMs).toBe(60);
    expect(stats.meanMs).toBe(48);
    expect(stats.maxMs).toBe(120);
    expect(stats.stddevMs).toBeCloseTo(24, 1);
    expect(stats.largeGapCount).toBe(1);
    expect(stats.sampleLargeGaps).toHaveLength(1);
    expect(stats.sampleLargeGaps[0]).toEqual({
      frameIndex: 10,
      ptsSec: 0.48,
      deltaMs: 120,
    });
  });
});

describe('video:diagnose scrollY timeline stall check & advisory pixel duplicate telemetry', () => {
  it('passes continuous scrollY timeline (allowing 4s hero hold & 1.5s bottom hold) and fails mid-scroll >45-frame stalls', () => {
    const smoothSamples: Array<[number, number]> = [];
    for (let ms = 0; ms <= 30_000; ms += 33) {
      let y = 0;
      if (ms <= 4_000) y = 0;
      else if (ms < 28_500) y = Math.round(((ms - 4_000) / 24_500) * 3000);
      else y = 3000;
      smoothSamples.push([ms, y]);
    }
    const smoothTimeline: CaptureScrollTimeline = {
      heroHoldMs: 4_000,
      scrollDurationMs: 24_500,
      endHoldMs: 1_500,
      totalMs: 30_000,
      maxScroll: 3000,
      samples: smoothSamples,
    };

    const smoothStats = analyzeScrollTimelineForStalls(smoothTimeline, { label: 'en/vertical.mp4' });
    expect(smoothStats.stalled).toBe(false);
    expect(smoothStats.maxStallFramesAt30Fps).toBeLessThanOrEqual(2);
    expect(smoothStats.reachedBottom).toBe(true);

    // Freeze scrollY for 2.0s (60 frames > 45 limit) from 10s to 12s
    const stalledSamples = smoothSamples.map<[number, number]>(([ms, y]) =>
      ms >= 10_000 && ms <= 12_000 ? [ms, 735] : [ms, y],
    );
    const stalledStats = analyzeScrollTimelineForStalls(
      { ...smoothTimeline, samples: stalledSamples },
      { label: 'en/vertical.mp4' },
    );
    expect(stalledStats.stalled).toBe(true);
    expect(stalledStats.maxStallFramesAt30Fps).toBeGreaterThan(45);
  });

  it('computes advisory pixel duplicate metrics accurately', () => {
    const raw = Buffer.from([
      10, 10, 10, 10,
      10, 10, 10, 10,
      10, 10, 10, 11,
      50, 50, 50, 50,
      50, 50, 50, 50,
    ]);

    const stats = analyzeConsecutiveGrayFrames(raw, 2, 2, {
      videoPath: '/tmp/vertical.mp4',
      label: 'en/vertical.mp4',
      orientation: 'vertical',
      mockupRect: { x: 266, y: 148, width: 548, height: 1096 },
      windowStartSec: 2.6,
      windowEndSec: 30,
      nearIdenticalMadThreshold: 0.35,
    });

    expect(stats.totalFrames).toBe(5);
    expect(stats.comparedPairs).toBe(4);
    expect(stats.exactDuplicateCount).toBe(2);
    expect(stats.nearIdenticalCount).toBe(3);
    expect(stats.nearIdenticalPct).toBe(75);
    expect(stats.movingFramePairs).toBe(1);
    expect(stats.maxDuplicateRun).toBe(2);
  });
});

describe('video:diagnose ffmpeg filter graph & capture dimension checks', () => {
  it('reports 0 capture motion/non-integer findings, 0 plate findings, and valid mobile 390x780 & desktop 1080x628 profile matches', () => {
    const findings = inspectCurrentCompositionFilterGraphs();
    expect(findings.filter((f) => f.target === 'capture')).toEqual([]);
    expect(findings.filter((f) => f.target === 'plate')).toEqual([]);

    const dimChecks = checkConfiguredCaptureProfileDimensions();
    expect(dimChecks).toHaveLength(2);
    expect(dimChecks.every((c) => c.matches)).toBe(true);
    expect(dimChecks[0]).toMatchObject({
      captureWidth: 390,
      captureHeight: 780,
      mockupWidth: 548,
      mockupHeight: 1096,
      matches: true,
    });
    expect(dimChecks[1]).toMatchObject({
      captureWidth: 1080,
      captureHeight: 628,
      mockupWidth: 1080,
      mockupHeight: 628,
      matches: true,
    });
  });

  it('still catches legacy/synthetic overscan scales, sinusoidal crops, motion overlays, and plate zoompan', () => {
    const badGraph =
      `[0:v]scale=1080:1920,zoompan=z='min(1.0+0.0009*on,1.06)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=78:s=1080x1920:fps=30[v_intro];` +
      `[1:v]fps=30,scale=581:1162:force_original_aspect_ratio=increase,crop=548:1096:x='(iw-ow)/2+sin(t*0.45)*(iw-ow)*0.25':y='(ih-oh)/2+cos(t*0.35)*(ih-oh)*0.25'[p_vid];` +
      `[p_bg][p_vid]overlay=x='266+sin(t)':y=148[p_comp]`;

    const findings = inspectFilterGraphForJitter(badGraph, 'bad-legacy-test');
    const captureFindings = findings.filter((f) => f.target === 'capture');
    const plateFindings = findings.filter((f) => f.target === 'plate');

    expect(captureFindings.some((f) => f.filterName === 'scale' && f.kind === 'fractional-scale')).toBe(true);
    expect(captureFindings.some((f) => f.filterName === 'crop' && f.kind === 'motion-expression')).toBe(true);
    expect(captureFindings.some((f) => f.filterName === 'overlay' && f.kind === 'motion-expression')).toBe(true);
    expect(plateFindings.some((f) => f.filterName === 'zoompan')).toBe(true);
  });
});

describe('diagnoseRepoVideos end-to-end with mocked ffprobe/ffmpeg', () => {
  it('passes when scrollY is continuous and coverage is clean even if advisory pixel streak > 45 frames (whitespace)', async () => {
    const dir = await makeTempDir();
    const mediaDir = path.join(dir, 'media');
    const enDir = path.join(mediaDir, 'wasooli', 'en');
    await mkdir(enDir, { recursive: true });
    await writeFile(path.join(enDir, 'vertical.mp4'), Buffer.from('fake-mp4-v'));

    // Smooth scrollY timeline persisted in video.json
    const smoothSamples: Array<[number, number]> = [];
    for (let ms = 0; ms <= 20_000; ms += 33) {
      const y = ms <= 4_000 ? 0 : ms >= 18_500 ? 2500 : Math.round(((ms - 4_000) / 14_500) * 2500);
      smoothSamples.push([ms, y]);
    }
    await writeFile(
      path.join(enDir, 'video.json'),
      JSON.stringify({
        captureDimensions: { mobile: { width: 390, height: 780 } },
        captureScrollTimelines: {
          mobile: {
            heroHoldMs: 4_000,
            scrollDurationMs: 14_500,
            endHoldMs: 1_500,
            totalMs: 20_000,
            maxScroll: 2500,
            samples: smoothSamples,
          },
        },
      }),
    );

    const rawClipPath = path.join(dir, 'raw-mobile.webm');
    await writeFile(rawClipPath, Buffer.from('fake-raw-webm'));

    const cleanPng = await makeCleanFramePng(1080, 1920);
    // Simulate identical whitespace pixels across 300 frames -> triggers advisory pixel warning ONLY
    const framePixels = 160 * 160;
    const whitespaceFrames = Buffer.alloc(framePixels * 300, 250);
    const ptsLines = Array.from({ length: 300 }, (_, i) => (i / 30).toFixed(6)).join('\n');

    const runCommand = vi.fn(async (cmd: string, args: readonly string[]) => {
      if (cmd.includes('ffprobe')) {
        if (args.includes('stream=width,height')) {
          return { stdout: '390x780\n', stderr: '' };
        }
        return { stdout: ptsLines, stderr: '' };
      }
      const outPath = args[args.length - 1]!;
      if (outPath.endsWith('.png')) {
        await writeFile(outPath, cleanPng);
      } else {
        await writeFile(outPath, whitespaceFrames);
      }
      return { stdout: '', stderr: '' };
    });

    const report = await diagnoseRepoVideos('wasooli', {
      mediaDir,
      lang: 'en',
      rawCapturePaths: [rawClipPath],
      runCommand,
    });

    // Advisory pixel streak fires, but hard checks PASS because scrollY timeline is continuous & coverage is clean
    expect(report.checks.passed).toBe(true);
    expect(report.checks.advisoryPixelStreakWarningCount).toBe(1);
    expect(report.checks.scrollStallFailureCount).toBe(0);
    expect(report.checks.contentCoverageFailureCount).toBe(0);
    expect(report.checks.dimensionMismatchCount).toBe(0);

    const formatted = formatVideoDiagnoseReport(report);
    expect(formatted).toContain('pixel duplicates [ADVISORY]:');
    expect(formatted).toContain('Content-Coverage Check');
    expect(formatted).toContain('Overall diagnostics: PASS');
  });

  it('fails diagnostics on Playwright gray canvas coverage, mismatched raw aspect ratio, and stalled scrollY timeline', async () => {
    const dir = await makeTempDir();
    const mediaDir = path.join(dir, 'media');
    const enDir = path.join(mediaDir, 'wasooli', 'en');
    await mkdir(enDir, { recursive: true });
    await writeFile(path.join(enDir, 'vertical.mp4'), Buffer.from('fake-mp4-v'));

    // Stalled scrollY timeline: freezes at y=500 for 2.5s (75 frames > 45 limit)
    const stalledSamples: Array<[number, number]> = [];
    for (let ms = 0; ms <= 20_000; ms += 33) {
      let y: number;
      if (ms <= 4_000) y = 0;
      else if (ms >= 8_000 && ms <= 10_500) y = 500;
      else if (ms >= 18_500) y = 2500;
      else y = Math.round(((ms - 4_000) / 14_500) * 2500);
      stalledSamples.push([ms, y]);
    }
    await writeFile(
      path.join(enDir, 'video.json'),
      JSON.stringify({
        captureScrollTimelines: {
          mobile: {
            heroHoldMs: 4_000,
            scrollDurationMs: 14_500,
            endHoldMs: 1_500,
            totalMs: 20_000,
            maxScroll: 2500,
            samples: stalledSamples,
          },
        },
      }),
    );

    const badRawPath = path.join(dir, 'raw-mobile.webm');
    await writeFile(badRawPath, Buffer.from('fake-raw-webm'));

    const grayPng = await makeGrayPaddedFramePng(1080, 1920);
    const framePixels = 160 * 160;
    const frames = Buffer.alloc(framePixels * 10, 42);
    const ptsLines = Array.from({ length: 300 }, (_, i) => (i / 30).toFixed(6)).join('\n');

    const runCommand = vi.fn(async (cmd: string, args: readonly string[]) => {
      if (cmd.includes('ffprobe')) {
        if (args.includes('stream=width,height')) {
          return { stdout: '390x844\n', stderr: '' }; // Wrong aspect ratio vs 548x1096 (1:2)!
        }
        return { stdout: ptsLines, stderr: '' };
      }
      const outPath = args[args.length - 1]!;
      if (outPath.endsWith('.png')) {
        await writeFile(outPath, grayPng);
      } else {
        await writeFile(outPath, frames);
      }
      return { stdout: '', stderr: '' };
    });

    const report = await diagnoseRepoVideos('wasooli', {
      mediaDir,
      lang: 'en',
      rawCapturePaths: [badRawPath],
      runCommand,
    });

    expect(report.checks.passed).toBe(false);
    expect(report.checks.dimensionMismatchCount).toBe(1);
    expect(report.checks.contentCoverageFailureCount).toBe(2); // raw + cut
    expect(report.checks.scrollStallFailureCount).toBe(1);
    expect(report.checks.failures.join('\n')).toContain('content-coverage failed');
    expect(report.checks.failures.join('\n')).toContain('scrollY timeline stalled');

    const formatted = formatVideoDiagnoseReport(report);
    expect(formatted).toContain('Overall diagnostics: FAIL');
  });
});
