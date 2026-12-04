import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectBrief } from '../src/brief.js';
import { deriveProjectPalette } from '../src/card.js';
import { loadBrandAvatarWithSource } from '../src/screenshot.js';
import { buildFallbackScript } from '../src/script.js';
import {
  analyzeFrameBufferForBlank,
  analyzeFrameBufferForContentCoverage,
  assertAssCaptionsWithinZoneAndClearOfMockup,
  assertMockupClearOfCaptions,
  assertNoEllipsis,
  assertSlideBoundsClearOfCaptions,
  BlankFrameCaptureError,
  buildKenBurnsSlideshowArgs,
  buildMainCompositionArgs,
  buildTeaserCutArgs,
  buildWordByWordCaptionCues,
  captureLiveSiteVideos,
  computeWalkthroughScrollTimeline,
  computeWalkthroughScrollY,
  ContentCoverageError,
  escapeAssText,
  escapeFfmpegFilterPath,
  estimateAssCaptionBounds,
  findLeadingBlankTrimSec,
  formatAssTimestamp,
  formatSlideUrlNoEllipsis,
  generateAssCaptions,
  getDeviceMockupOuterBounds,
  getDeviceViewportRect,
  getVideoSlideSafeZones,
  groupWordsForCaptions,
  hexToAssColor,
  isCookieDismissLabel,
  isSafeInteractiveElement,
  LIVE_CAPTURE_PROFILES,
  MAX_KEN_BURNS_ZOOM,
  parseFfmpegVideoDimensions,
  projectRectUnderCenterZoom,
  rectsIntersect,
  REELS_SAFE_MARGINS,
  renderCaptionSafeIntroPlate,
  renderDedicatedFallbackSlides,
  renderRepoVideos,
  resolveBundledMusicTrack,
  shortenCopyNoEllipsis,
  URDU_RTL_CAPTION_PRESETS,
} from '../src/video.js';
import {
  buildFrameExtractArgs,
  discoverRepoVideoCuts,
  generateVideoPreviewContactSheets,
} from '../src/video-preview.js';
import { estimateWordTimestamps, type CommandRunner, type WordTimestamp } from '../src/voice.js';

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

const SAMPLE_BRIEF: ProjectBrief = {
  oneLiner:
    'Create PKR invoices in 60 seconds with Raast QR, IBAN, JazzCash, and polite WhatsApp reminders.',
  problem: 'Freelancers waste hours manually chasing unpaid PKR invoices across chats.',
  solution: 'Wasooli creates PKR invoices with Raast QR and schedules polite reminders.',
  features: [
    'Generate PKR invoices in 60 seconds.',
    'Attach Raast QR and IBAN payment details.',
    'Track invoice status cleanly with Supabase.',
  ],
  techStack: ['TypeScript', 'Next.js', 'Supabase'],
  targetAudience: 'Pakistani freelancers billing clients in PKR.',
  buildStory:
    'I built Wasooli using TypeScript, Next.js, and Supabase while studying BSCS at NUST SEECS. Source code is open on GitHub.',
  keyNumbers: ['169 tracked files in the repository', 'TypeScript (93%)'],
  contentAngles: [
    { type: 'launch', hook: 'Launching Wasooli', angle: 'Share Wasooli.' },
    { type: 'behind-the-scenes', hook: 'Under the hood', angle: 'Repo layout.' },
    { type: 'tech-deep-dive', hook: 'Stack choices', angle: 'Supabase + Next.js.' },
    { type: 'lesson-learned', hook: 'Shipping lessons', angle: 'Scoping cleanly.' },
    { type: 'demo', hook: 'Quick demo', angle: 'Walkthrough.' },
  ],
  confidenceNote: 'Verified from repo metadata.',
};

describe('ASS word-by-word caption timing & formatting', () => {
  it('formats ASS timestamps, escapes override chars, and converts hex to ASS BGR', () => {
    expect(formatAssTimestamp(0)).toBe('0:00:00.00');
    expect(formatAssTimestamp(1250)).toBe('0:00:01.25');
    expect(formatAssTimestamp(65_432)).toBe('0:01:05.43');
    expect(escapeAssText('Use {braces} & \\slash\nnow')).toBe('Use \\{braces\\} & \\\\slash now');
    expect(hexToAssColor('#ffaa11')).toBe('&H0011AAFF&');
  });

  it('groups words respecting maxWordsPerGroup and maxCharsPerGroup', () => {
    const words: WordTimestamp[] = [
      { word: 'Built', startMs: 0, endMs: 300 },
      { word: 'Wasooli', startMs: 320, endMs: 700 },
      { word: 'for', startMs: 720, endMs: 900 },
      { word: 'Pakistani', startMs: 920, endMs: 1400 },
      { word: 'freelancers', startMs: 1420, endMs: 2100 },
    ];
    const groups = groupWordsForCaptions(words, { maxWordsPerGroup: 3, maxCharsPerGroup: 18 });
    expect(groups.length).toBe(3);
    expect(groups[0]!.words.map((w) => w.word)).toEqual(['Built', 'Wasooli', 'for']);
    expect(groups[1]!.words.map((w) => w.word)).toEqual(['Pakistani']);
    expect(groups[2]!.words.map((w) => w.word)).toEqual(['freelancers']);
  });

  it('builds strictly monotonic non-overlapping word-by-word cues with offset and maxEndMs clamp', () => {
    const words: WordTimestamp[] = [
      { word: 'Here', startMs: 0, endMs: 200 },
      { word: 'is', startMs: 210, endMs: 350 },
      { word: 'Wasooli', startMs: 360, endMs: 900 },
      { word: 'live', startMs: 950, endMs: 1400 },
      { word: 'today', startMs: 1500, endMs: 2000 },
    ];
    const cues = buildWordByWordCaptionCues(words, {
      maxWordsPerGroup: 3,
      maxCharsPerGroup: 30,
      timeOffsetMs: 250,
      maxEndMs: 1500,
    });

    // "today" starts at 1750ms > 1500ms so it must be omitted; "live" clamps endMs to 1500
    expect(cues.length).toBe(4);
    expect(cues[0]!.startMs).toBe(250);
    expect(cues[0]!.activeIndex).toBe(0);
    expect(cues[3]!.endMs).toBe(1500);

    for (let i = 1; i < cues.length; i += 1) {
      expect(cues[i]!.startMs).toBeGreaterThanOrEqual(cues[i - 1]!.endMs);
      expect(cues[i]!.endMs).toBeGreaterThan(cues[i]!.startMs);
    }
  });

  it('renders ASS document with Reels safe margins and active-word highlight tags', () => {
    const words: WordTimestamp[] = [
      { word: 'Ship', startMs: 0, endMs: 300 },
      { word: 'faster', startMs: 320, endMs: 800 },
    ];
    const assVertical = generateAssCaptions(words, {
      orientation: 'vertical',
      timeOffsetMs: 200,
    });
    expect(assVertical).toContain('PlayResX: 1080');
    expect(assVertical).toContain('PlayResY: 1920');
    expect(assVertical).toContain(
      `,${REELS_SAFE_MARGINS.vertical.marginL},${REELS_SAFE_MARGINS.vertical.marginR},${REELS_SAFE_MARGINS.vertical.marginV},1`,
    );
    expect(assVertical).toContain('{\\c&H0045E6FF&\\fscx108\\fscy108}Ship{\\r} faster');
    expect(assVertical).toContain('Ship {\\c&H0045E6FF&\\fscx108\\fscy108}faster{\\r}');

    const assLandscape = generateAssCaptions(words, { orientation: 'landscape' });
    expect(assLandscape).toContain('PlayResX: 1920');
    expect(assLandscape).toContain('PlayResY: 1080');
  });
});

describe('live site capture safeguards', () => {
  it('blocks form elements, inputs, submits, and auth/payment actions while allowing read-only tabs', () => {
    expect(
      isSafeInteractiveElement({ tagName: 'button', text: 'Submit', insideForm: true }, 'click'),
    ).toBe(false);
    expect(
      isSafeInteractiveElement({ tagName: 'input', type: 'text', insideForm: false }, 'hover'),
    ).toBe(false);
    expect(
      isSafeInteractiveElement({ tagName: 'a', href: '/login', text: 'Sign in', insideForm: false }, 'hover'),
    ).toBe(false);
    expect(
      isSafeInteractiveElement({ tagName: 'button', text: 'Delete account', insideForm: false }, 'click'),
    ).toBe(false);
    expect(
      isSafeInteractiveElement({ tagName: 'button', role: 'tab', text: 'Features', insideForm: false }, 'click'),
    ).toBe(true);
    expect(
      isSafeInteractiveElement({ tagName: 'summary', text: 'FAQ', insideForm: false }, 'click'),
    ).toBe(true);
    expect(
      isSafeInteractiveElement({ tagName: 'article', text: 'Invoice Preview', insideForm: false }, 'hover'),
    ).toBe(true);
    // Normal links are hover-safe but NOT click-safe (avoid unexpected page navigation)
    expect(
      isSafeInteractiveElement({ tagName: 'a', href: '/features', text: 'Features', insideForm: false }, 'click'),
    ).toBe(false);
  });

  it('distinguishes benign cookie dismiss labels from unsafe form/auth labels', () => {
    expect(isCookieDismissLabel('Accept all')).toBe(true);
    expect(isCookieDismissLabel('Reject all')).toBe(true);
    expect(isCookieDismissLabel('Got it')).toBe(true);
    expect(isCookieDismissLabel('Sign up and accept')).toBe(false);
  });

  it('refuses non-owned repo targets and falls back cleanly on capture errors', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'sa-cap-'));
    tempDirs.push(dir);
    const captureFn = vi.fn();

    const nonOwned = await captureLiveSiteVideos('https://example.com', {
      workDir: dir,
      repoOwner: 'someone-else',
      allowedOwner: 'WebDesigner786',
      captureFn,
    });
    expect(nonOwned.usedFallback).toBe(true);
    expect(nonOwned.fallbackReason).toMatch(/does not match owned account/i);
    expect(captureFn).not.toHaveBeenCalled();

    const failedRun = await captureLiveSiteVideos('https://wasooli-gold.vercel.app', {
      workDir: dir,
      repoOwner: 'WebDesigner786',
      allowedOwner: 'WebDesigner786',
      fetchFn: vi.fn(async () => new Response('User-agent: *\nAllow: /', { status: 200 })),
      captureFn: vi.fn(async () => {
        throw new Error('net::ERR_CONNECTION_TIMED_OUT');
      }),
    });
    expect(failedRun.usedFallback).toBe(true);
    expect(failedRun.fallbackReason).toMatch(/ERR_CONNECTION_TIMED_OUT/i);
  });
});

describe('ffmpeg argument building (strict argv array, no shell concatenation)', () => {
  it('escapes Windows and POSIX paths cleanly for ffmpeg ass filter', () => {
    expect(escapeFfmpegFilterPath("C:\\Users\\demo\\media\\wasooli\\captions.ass")).toBe(
      "C\\:/Users/demo/media/wasooli/captions.ass",
    );
    expect(escapeFfmpegFilterPath("/tmp/work/it's [1].ass")).toBe("/tmp/work/it\\'s \\[1\\].ass");
  });

  it('builds Ken Burns slideshow argv with zoom capped at 1.00 -> 1.06 and zero aspect crop', () => {
    const args = buildKenBurnsSlideshowArgs({
      slidePaths: ['/tmp/s1.png', '/tmp/s2.png', '/tmp/s3.png'],
      outputPath: '/tmp/kb.mp4',
      width: 1080,
      height: 1920,
      totalDurationSec: 28,
      maxZoom: 1.25, // Must clamp down to MAX_KEN_BURNS_ZOOM (1.06)
    });

    expect(Array.isArray(args)).toBe(true);
    expect(args).toContain('-filter_complex');
    const fc = args[args.indexOf('-filter_complex') + 1]!;
    expect(fc).toContain('zoompan=');
    expect(fc).toContain('1.06');
    expect(fc).not.toContain('1.10');
    expect(fc).not.toContain('1.25');
    expect(fc).not.toContain('force_original_aspect_ratio=increase');
    expect(fc).not.toContain(',crop=');
    expect(fc).toContain('xfade=transition=fade');
    expect(args).toContain('libx264');
    expect(args).toContain('yuv420p');
    expect(args[args.length - 1]).toBe('/tmp/kb.mp4');

    expect(() =>
      buildKenBurnsSlideshowArgs({
        slidePaths: [],
        outputPath: '/tmp/kb.mp4',
        width: 1080,
        height: 1920,
        totalDurationSec: 20,
      }),
    ).toThrow(/at least one slide/i);
  });

  it('builds vertical & landscape composition argv with device frames, zoom, captions, ducked music, and optional avatar PiP', () => {
    const args = buildMainCompositionArgs({
      orientation: 'vertical',
      introImagePath: '/tmp/intro.png',
      outroImagePath: '/tmp/outro.png',
      primaryVideoPath: '/tmp/desktop.webm',
      primaryFrameOverlayPath: '/tmp/frame-browser.png',
      primaryDeviceType: 'browser',
      secondaryVideoPath: '/tmp/mobile.webm',
      secondaryFrameOverlayPath: '/tmp/frame-phone.png',
      voiceoverPath: '/tmp/voice.mp3',
      musicPath: '/repo/assets/music/soft-horizon.wav',
      assSubtitlePath: '/tmp/captions-vertical.ass',
      avatarClipPath: '/tmp/avatar.mp4',
      outputPath: '/tmp/vertical.mp4',
      totalDurationSec: 38,
    });

    // Every input path is passed as an individual argv element (no shell quoting or command string)
    expect(args).toContain('/tmp/intro.png');
    expect(args).toContain('/tmp/desktop.webm');
    expect(args).toContain('/tmp/mobile.webm');
    expect(args).toContain('/tmp/voice.mp3');
    expect(args).toContain('/repo/assets/music/soft-horizon.wav');
    expect(args).toContain('/tmp/avatar.mp4');
    expect(args[args.length - 1]).toBe('/tmp/vertical.mp4');

    // Encoding settings keep MP4 H.264/AAC faststart cleanly under 100 MB
    expect(args).toContain('libx264');
    expect(args).toContain('veryfast');
    expect(args).toContain('6M');
    expect(args).toContain('aac');
    expect(args).toContain('+faststart');

    const fc = args[args.indexOf('-filter_complex') + 1]!;
    expect(fc).toContain('scale=1080:1920');
    expect(fc).toContain('xfade=transition=slideleft');
    expect(fc).toContain("ass=filename='/tmp/captions-vertical.ass'");
    expect(fc).toContain('sidechaincompress=');
    expect(fc).toContain('amix=inputs=2');
    expect(fc).toContain('v_avatar_pip');
  });

  it('builds 15-second teaser cut argv combining hook+highlight and closing outro', () => {
    const args = buildTeaserCutArgs({
      sourceVerticalPath: '/tmp/vertical.mp4',
      sourceDurationSec: 38,
      outputPath: '/tmp/teaser-15s.mp4',
    });

    expect(args).toContain('/tmp/vertical.mp4');
    expect(args).toContain('15.00');
    expect(args[args.length - 1]).toBe('/tmp/teaser-15s.mp4');
    const fc = args[args.indexOf('-filter_complex') + 1]!;
    expect(fc).toContain('xfade=transition=fade');
    expect(fc).toContain('acrossfade=');
    expect(fc).toContain('afade=t=out');
  });
});

describe('bundled CC0 music resolution & full renderRepoVideos pipeline', () => {
  it('resolves bundled CC0 tracks deterministically and honors "none"', async () => {
    const track = await resolveBundledMusicTrack('wasooli');
    expect(track).toBeDefined();
    expect(track!).toMatch(/(?:soft-horizon|pulse-minimal)\.wav$/);
    expect(await resolveBundledMusicTrack('wasooli', { musicTrack: 'none' })).toBeUndefined();
  });

  it('supports DRY_RUN without spawning ffmpeg or writing files, and falls back to carousel Ken Burns on capture failure', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'sa-video-e2e-'));
    tempDirs.push(dir);
    const mediaDir = path.join(dir, 'media');
    const cardsDir = path.join(dir, 'cards');

    const script = buildFallbackScript({
      repoName: 'wasooli',
      homepageUrl: 'https://wasooli-gold.vercel.app',
      brief: SAMPLE_BRIEF,
      language: 'en',
    });
    const words = estimateWordTimestamps(script.fullScript, 35_000);

    // 1. DRY_RUN returns planned ffmpeg argv without writing anything
    const dryRes = await renderRepoVideos(
      {
        repoName: 'wasooli',
        repoOwner: 'WebDesigner786',
        homepageUrl: 'https://wasooli-gold.vercel.app',
        brief: SAMPLE_BRIEF,
        script,
        voiceoverPath: path.join(mediaDir, 'wasooli', 'voice.mp3'),
        durationMs: 35_000,
        words,
      },
      {
        mediaDir,
        cardsDir,
        dryRun: true,
      },
    );
    expect(dryRes.dryRun).toBe(true);
    expect(dryRes.plannedFfmpegArgs?.vertical.length).toBeGreaterThan(10);
    expect(dryRes.plannedFfmpegArgs?.landscape.length).toBeGreaterThan(10);
    expect(dryRes.plannedFfmpegArgs?.teaser.length).toBeGreaterThan(10);
    await expect(readFile(dryRes.vertical.path)).rejects.toThrow();

    // 2. Full render with mocked capture failure -> carousel Ken Burns fallback + mocked ffmpeg
    const voicePath = path.join(dir, 'voice.mp3');
    await writeFile(voicePath, Buffer.from('ID3-voice'));

    const ffmpegCalls: string[][] = [];
    const mockFfmpeg: CommandRunner = vi.fn(async (_cmd, args) => {
      ffmpegCalls.push([...args]);
      const outPath = args[args.length - 1]!;
      await writeFile(outPath, Buffer.from('ftypmp4-mock-video-bytes'));
      return { stdout: '', stderr: 'Duration: 00:00:37.65' };
    });

    const liveRes = await renderRepoVideos(
      {
        repoName: 'wasooli',
        repoOwner: 'WebDesigner786',
        homepageUrl: null, // Triggers clean carousel Ken Burns fallback
        brief: SAMPLE_BRIEF,
        script,
        voiceoverPath: voicePath,
        durationMs: 35_000,
        words,
      },
      {
        mediaDir,
        cardsDir,
        dryRun: false,
        runCommand: mockFfmpeg,
      },
    );

    expect(liveRes.dryRun).toBe(false);
    expect(liveRes.captureMode).toBe('carousel-ken-burns');
    expect(liveRes.musicTrack).toMatch(/\.wav$/);
    // 2 Ken Burns fallback renders (vertical + landscape) + vertical + landscape + teaser = 5 ffmpeg calls
    expect(ffmpegCalls.length).toBe(5);
    expect((await readFile(liveRes.vertical.path)).toString()).toBe('ftypmp4-mock-video-bytes');
    expect((await readFile(liveRes.landscape.path)).toString()).toBe('ftypmp4-mock-video-bytes');
    expect((await readFile(liveRes.teaser.path)).toString()).toBe('ftypmp4-mock-video-bytes');
    expect(await readFile(liveRes.verticalAssPath, 'utf8')).toContain('[Events]');
    const manifest = JSON.parse(await readFile(liveRes.manifestPath, 'utf8'));
    expect(manifest.captureMode).toBe('carousel-ken-burns');
  });

  it('renders transparent browser & phone device frame overlays when live desktop + mobile captures succeed', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'sa-video-live-'));
    tempDirs.push(dir);
    const mediaDir = path.join(dir, 'media');
    const voicePath = path.join(dir, 'voice.mp3');
    const desktopWebm = path.join(dir, 'desktop.webm');
    const mobileWebm = path.join(dir, 'mobile.webm');
    await Promise.all([
      writeFile(voicePath, Buffer.from('ID3-voice')),
      writeFile(desktopWebm, Buffer.from('webm-desktop')),
      writeFile(mobileWebm, Buffer.from('webm-mobile')),
    ]);

    const script = buildFallbackScript({
      repoName: 'wasooli',
      homepageUrl: 'https://wasooli-gold.vercel.app',
      brief: SAMPLE_BRIEF,
      language: 'en',
    });
    const words = estimateWordTimestamps(script.fullScript, 34_000);

    const ffmpegCalls: string[][] = [];
    const mockFfmpeg: CommandRunner = vi.fn(async (_cmd, args) => {
      ffmpegCalls.push([...args]);
      await writeFile(args[args.length - 1]!, Buffer.from('ftypmp4-live-cut'));
      return { stdout: '', stderr: 'Duration: 00:00:36.50' };
    });

    const res = await renderRepoVideos(
      {
        repoName: 'wasooli',
        repoOwner: 'WebDesigner786',
        homepageUrl: 'https://wasooli-gold.vercel.app',
        brief: SAMPLE_BRIEF,
        script,
        voiceoverPath: voicePath,
        durationMs: 34_000,
        words,
      },
      {
        mediaDir,
        allowedOwner: 'WebDesigner786',
        fetchFn: vi.fn(async () => new Response('User-agent: *\nAllow: /', { status: 200 })),
        captureFn: vi.fn(async () => ({
          desktopVideoPath: desktopWebm,
          mobileVideoPath: mobileWebm,
          desktopScreenshot: null,
        })),
        runCommand: mockFfmpeg,
      },
    );

    expect(res.captureMode).toBe('live-playwright');
    // vertical + landscape + teaser = 3 composition ffmpeg calls (plus blank-frame/duration/coverage probes)
    const compositionCalls = ffmpegCalls.filter((args) => args[args.length - 1]?.endsWith('.mp4'));
    expect(compositionCalls.length).toBe(3);
    // Vertical uses readable phone-frame capture for the full vertical video; landscape uses desktop capture
    expect(compositionCalls[0]).toContain(mobileWebm);
    expect(compositionCalls[0]).not.toContain(desktopWebm);
    expect(compositionCalls[1]).toContain(desktopWebm);
    expect(res.vertical.bytes).toBeGreaterThan(0);
    expect(res.landscape.bytes).toBeGreaterThan(0);
    expect(res.teaser.bytes).toBeGreaterThan(0);
  });
});

describe('dedicated 1080x1920 & 1920x1080 fallback slides, caption-zone guard & zero ellipsis', () => {
  it('shortens verbose copy cleanly at sentence/clause/word boundaries with zero ellipsis', () => {
    const longCopy =
      'Freelancers waste hours manually chasing unpaid PKR invoices across WhatsApp chats. They also lose track of Raast IBAN receipts and follow-up schedules every single week.';
    const shortened = shortenCopyNoEllipsis(longCopy, 95);
    expect(shortened.length).toBeLessThanOrEqual(95);
    expect(shortened).not.toMatch(/\u2026|\.{3}/);
    // Keeps the full first sentence cleanly instead of cutting mid-sentence
    expect(shortened).toBe('Freelancers waste hours manually chasing unpaid PKR invoices across WhatsApp chats.');

    const singleLongSentence =
      'Wasooli generates branded PKR invoices with Raast QR codes, IBAN banking details, and automated WhatsApp follow-up reminders for Pakistani freelancers';
    const clauseShort = shortenCopyNoEllipsis(singleLongSentence, 78);
    expect(clauseShort.length).toBeLessThanOrEqual(78);
    expect(clauseShort).not.toMatch(/\u2026|\.{3}/);
    expect(clauseShort).not.toMatch(/\b(?:and|with|for|to|of|the)$/i);

    // Strips pre-existing ellipses and URL formatting never adds ellipsis
    expect(shortenCopyNoEllipsis('Already truncated... text… here', 40)).not.toMatch(/\u2026|\.{3}/);
    expect(
      formatSlideUrlNoEllipsis(
        'https://very-long-deployment-preview-subdomain.vercel.app/extremely/long/nested/path/that/exceeds/limit',
        'wasooli',
      ),
    ).not.toMatch(/\u2026|\.{3}/);

    expect(() => assertNoEllipsis(['Clean sentence.'], 'test')).not.toThrow();
    expect(() => assertNoEllipsis(['Bad cut…'], 'test')).toThrow(/Ellipsis detected/i);
    expect(() => assertNoEllipsis(['Bad cut...'], 'test')).toThrow(/Ellipsis detected/i);
  });

  it('fails the render whenever slide bounds intersect the reserved caption zone or leave the frame at 1.06x zoom', () => {
    const vZones = getVideoSlideSafeZones('vertical');
    const lZones = getVideoSlideSafeZones('landscape');

    expect(rectsIntersect({ x: 0, y: 0, width: 100, height: 100 }, { x: 50, y: 50, width: 100, height: 100 })).toBe(
      true,
    );
    expect(rectsIntersect({ x: 0, y: 0, width: 100, height: 100 }, { x: 100, y: 0, width: 100, height: 100 })).toBe(
      false,
    );

    // Safe vertical content box passes both 1.00x and 1.06x zoom checks
    const okV = assertSlideBoundsClearOfCaptions({
      slideId: 'v-ok',
      orientation: 'vertical',
      contentBounds: vZones.contentSafeZone,
      maxZoom: MAX_KEN_BURNS_ZOOM,
    });
    expect(okV.captionClearancePx).toBeGreaterThan(40);
    expect(okV.minEdgeMarginAtMaxZoomPx).toBeGreaterThan(40);

    // Direct vertical caption zone intersection MUST throw
    expect(() =>
      assertSlideBoundsClearOfCaptions({
        slideId: 'v-overlap',
        orientation: 'vertical',
        contentBounds: { x: 84, y: 150, width: 912, height: 1200 }, // bottom y=1350 > captionZone.y=1290
      }),
    ).toThrow(/Caption zone overlap/i);

    // Landscape content entering lower-third caption zone at 1.06x zoom MUST throw
    expect(() =>
      assertSlideBoundsClearOfCaptions({
        slideId: 'l-zoom-overlap',
        orientation: 'landscape',
        contentBounds: { x: 110, y: 68, width: 1700, height: 705 }, // bottom=773 -> zoomed=786.98 > 780!
      }),
    ).toThrow(/Caption zone overlap at 1\.06x zoom/i);

    // Content too close to frame edge that leaves frame at 1.06x zoom MUST throw
    const edgeZoomed = projectRectUnderCenterZoom(
      { x: 10, y: 100, width: 1060, height: 500 },
      lZones.canvasWidth,
      lZones.canvasHeight,
      MAX_KEN_BURNS_ZOOM,
    );
    expect(edgeZoomed.x).toBeLessThan(0);
    expect(() =>
      assertSlideBoundsClearOfCaptions({
        slideId: 'v-edge-clip',
        orientation: 'vertical',
        contentBounds: { x: 10, y: 200, width: 1060, height: 800 },
      }),
    ).toThrow(/leave canvas/i);
  });

  it('renders dedicated 1080x1920 and 1920x1080 slide decks with verified pixel bounds clear of captions even on verbose briefs', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'sa-dedicated-slides-'));
    tempDirs.push(dir);

    const verboseBrief: ProjectBrief = {
      ...SAMPLE_BRIEF,
      oneLiner:
        'Generate bilingual PKR invoices in sixty seconds with Raast QR codes, IBAN payment blocks, JazzCash options, and scheduled WhatsApp reminders for Pakistani freelancers and agencies.',
      problem:
        'Pakistani freelancers and small agencies lose hours every week manually creating PDFs, re-typing IBAN numbers, and chasing overdue PKR payments across scattered WhatsApp threads.',
      solution:
        'Wasooli creates clean PKR invoices with embedded Raast QR codes and automates polite scheduled WhatsApp reminders with zero spreadsheet friction.',
      features: [
        'Generate branded PKR invoices in under sixty seconds with live PDF preview and client history tracking.',
        'Attach Raast QR codes, IBAN bank transfers, JazzCash, and EasyPaisa details automatically on every invoice.',
        'Schedule polite WhatsApp follow-up reminders and track paid versus overdue balances cleanly in Supabase.',
      ],
      techStack: ['TypeScript', 'Next.js', 'Supabase', 'Tailwind CSS', 'PostgreSQL', 'Vercel'],
    };

    const palette = await deriveProjectPalette({ repoName: 'wasooli', language: 'TypeScript' });
    const slideInput = {
      repoName: 'wasooli',
      title: 'Wasooli Invoice Studio Pro',
      homepageUrl: 'https://wasooli-gold.vercel.app',
      brief: verboseBrief,
      palette,
      brand: {
        authorName: 'Muhammad Abdullah',
        portfolioDomain: 'm-abdullah.me',
        avatarDataUri: null,
        authorInitials: 'MA',
      },
      monogram: 'W',
    };

    const [vDeck, lDeck] = await Promise.all([
      renderDedicatedFallbackSlides(slideInput, { orientation: 'vertical', outputDir: dir }),
      renderDedicatedFallbackSlides(slideInput, { orientation: 'landscape', outputDir: dir }),
    ]);

    expect(vDeck.slidePaths).toHaveLength(5);
    expect(lDeck.slidePaths).toHaveLength(5);

    for (let i = 0; i < 5; i += 1) {
      const vMeta = await sharp(vDeck.slidePaths[i]!).metadata();
      expect(vMeta.width).toBe(1080);
      expect(vMeta.height).toBe(1920);
      expect(vDeck.measurements[i]!.captionClearancePx).toBeGreaterThan(0);
      expect(vDeck.measurements[i]!.minEdgeMarginAtMaxZoomPx).toBeGreaterThan(0);

      const lMeta = await sharp(lDeck.slidePaths[i]!).metadata();
      expect(lMeta.width).toBe(1920);
      expect(lMeta.height).toBe(1080);
      expect(lDeck.measurements[i]!.captionClearancePx).toBeGreaterThan(0);
      expect(lDeck.measurements[i]!.minEdgeMarginAtMaxZoomPx).toBeGreaterThan(0);
    }
  });
});

describe('video:preview 3-second frame extraction & contact sheet generator (src/video-preview.ts)', () => {
  it('builds fps=1/3 extraction args, discovers cuts, and writes contact sheets into media/<repo>/preview/', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'sa-video-preview-'));
    tempDirs.push(dir);
    const mediaDir = path.join(dir, 'media');
    const enDir = path.join(mediaDir, 'wasooli', 'en');
    await mkdir(enDir, { recursive: true });
    await Promise.all([
      writeFile(path.join(enDir, 'vertical.mp4'), Buffer.from('mp4-v')),
      writeFile(path.join(enDir, 'landscape.mp4'), Buffer.from('mp4-l')),
      writeFile(path.join(enDir, 'teaser-15s.mp4'), Buffer.from('mp4-t')),
    ]);

    const extractArgs = buildFrameExtractArgs('/tmp/vertical.mp4', '/tmp/frame-%03d.png', 3);
    expect(extractArgs).toContain('fps=1/3');
    expect(extractArgs).toContain('/tmp/vertical.mp4');
    expect(extractArgs[extractArgs.length - 1]).toBe('/tmp/frame-%03d.png');

    const cuts = await discoverRepoVideoCuts(mediaDir, 'wasooli');
    expect(cuts.map((c) => c.label)).toEqual(['en-vertical', 'en-landscape', 'en-teaser']);

    // Dry-run plans all 3 contact sheets without spawning ffmpeg or writing files
    const dryRes = await generateVideoPreviewContactSheets('wasooli', {
      mediaDir,
      dryRun: true,
    });
    expect(dryRes.dryRun).toBe(true);
    expect(dryRes.sheets).toHaveLength(3);
    expect(dryRes.previewDir).toBe(path.join(mediaDir, 'wasooli', 'preview'));

    // Live run with mocked ffmpeg emitting real PNG frames at exact aspect ratios
    const verticalFramePng = await sharp({
      create: { width: 108, height: 192, channels: 3, background: { r: 15, g: 23, b: 42 } },
    })
      .png()
      .toBuffer();
    const landscapeFramePng = await sharp({
      create: { width: 192, height: 108, channels: 3, background: { r: 15, g: 23, b: 42 } },
    })
      .png()
      .toBuffer();

    const mockExtract: CommandRunner = vi.fn(async (_cmd, args) => {
      const inPath = args[args.indexOf('-i') + 1]!;
      const outPattern = args[args.length - 1]!;
      const isLandscape = path.basename(inPath) === 'landscape.mp4';
      const frameCount = path.basename(inPath) === 'teaser-15s.mp4' ? 5 : 6;
      const frameBuf = isLandscape ? landscapeFramePng : verticalFramePng;
      for (let i = 1; i <= frameCount; i += 1) {
        const framePath = outPattern.replace('%03d', String(i).padStart(3, '0'));
        await writeFile(framePath, frameBuf);
      }
      return { stdout: '', stderr: '' };
    });

    const liveRes = await generateVideoPreviewContactSheets('wasooli', {
      mediaDir,
      intervalSec: 3,
      runCommand: mockExtract,
    });

    expect(liveRes.dryRun).toBe(false);
    expect(liveRes.sheets).toHaveLength(3);
    expect(mockExtract).toHaveBeenCalledTimes(3);

    for (const sheet of liveRes.sheets) {
      expect(path.dirname(sheet.contactSheetPath)).toBe(path.join(mediaDir, 'wasooli', 'preview'));
      const meta = await sharp(sheet.contactSheetPath).metadata();
      expect(meta.format).toBe('jpeg');
      expect(meta.width).toBe(sheet.width);
      expect(meta.height).toBe(sheet.height);
      expect(sheet.bytes).toBeGreaterThan(1000);
    }
    expect(liveRes.sheets.find((s) => s.kind === 'teaser')?.frameCount).toBe(5);
    const previewManifest = JSON.parse(await readFile(liveRes.manifestPath, 'utf8'));
    expect(previewManifest.sheets).toHaveLength(3);
  });
});

describe('visual defect guards: blank-frame detector, caption/mockup guard, opaque outro & mid-list tagline', () => {
  it('detects blank white / near-white frames vs normal UI images (including inside a mockup crop rect)', async () => {
    const whiteImg = await sharp({
      create: { width: 400, height: 300, channels: 3, background: { r: 254, g: 254, b: 255 } },
    })
      .png()
      .toBuffer();

    const blankRes = await analyzeFrameBufferForBlank(whiteImg);
    expect(blankRes.isBlank).toBe(true);
    expect(blankRes.whitePixelRatio).toBeGreaterThanOrEqual(0.96);
    expect(blankRes.stdDevLuma).toBeLessThan(10);

    // Normal UI image with dark background, colorful header, and text-like stripes
    const uiSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300">
      <rect width="400" height="300" fill="#0f172a"/>
      <rect x="24" y="24" width="352" height="60" rx="12" fill="#2563eb"/>
      <rect x="24" y="108" width="220" height="28" rx="6" fill="#f8fafc"/>
      <rect x="24" y="152" width="300" height="100" rx="10" fill="#1e293b"/>
    </svg>`;
    const normalImg = await sharp(Buffer.from(uiSvg)).png().toBuffer();
    const normalRes = await analyzeFrameBufferForBlank(normalImg);
    expect(normalRes.isBlank).toBe(false);
    expect(normalRes.stdDevLuma).toBeGreaterThan(20);

    // Dark canvas with a pure white mockup rectangle inside -> blank when cropped to mockup rect
    const darkWithWhiteMockupSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300">
      <rect width="400" height="300" fill="#090d16"/>
      <rect x="80" y="40" width="240" height="160" fill="#ffffff"/>
    </svg>`;
    const compositeImg = await sharp(Buffer.from(darkWithWhiteMockupSvg)).png().toBuffer();
    const croppedBlank = await analyzeFrameBufferForBlank(compositeImg, {
      x: 80,
      y: 40,
      width: 240,
      height: 160,
    });
    expect(croppedBlank.isBlank).toBe(true);
  });

  it('retries live capture up to 2 times on blank frames and throws BlankFrameCaptureError if still blank', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'sa-blank-retry-'));
    tempDirs.push(dir);
    const fakeDesktop = path.join(dir, 'desktop.webm');
    await writeFile(fakeDesktop, Buffer.alloc(4096, 1));

    const robotsOkFetch = vi.fn<typeof fetch>(async () => new Response('User-agent: *\nAllow: /', { status: 200 }));

    // Case 1: Blank on attempt 1, non-blank on attempt 2 -> succeeds on retry
    let captureCalls1 = 0;
    let checkCalls1 = 0;
    const recovered = await captureLiveSiteVideos('https://wasooli-gold.vercel.app', {
      workDir: dir,
      repoOwner: 'WebDesigner786',
      allowedOwner: 'WebDesigner786',
      fetchFn: robotsOkFetch,
      maxCaptureRetries: 2,
      captureFn: async () => {
        captureCalls1 += 1;
        return { desktopVideoPath: fakeDesktop, mobileVideoPath: null, desktopScreenshot: null };
      },
      blankFrameChecker: async () => {
        checkCalls1 += 1;
        return checkCalls1 === 1
          ? {
              hasBlankFrames: true,
              blankFrameCount: 2,
              sampledFrameCount: 4,
              blankIndices: [0, 1],
              worstAnalysis: { isBlank: true, meanLuma: 255, stdDevLuma: 0, whitePixelRatio: 1 },
            }
          : { hasBlankFrames: false, blankFrameCount: 0, sampledFrameCount: 4, blankIndices: [] };
      },
    });
    expect(captureCalls1).toBe(2);
    expect(recovered.usedFallback).toBe(false);
    expect(recovered.captureAttempts).toBe(2);

    // Case 2: Blank on all 3 attempts (initial + 2 retries) -> throws BlankFrameCaptureError
    let captureCalls2 = 0;
    await expect(
      captureLiveSiteVideos('https://wasooli-gold.vercel.app', {
        workDir: dir,
        repoOwner: 'WebDesigner786',
        allowedOwner: 'WebDesigner786',
        fetchFn: robotsOkFetch,
        maxCaptureRetries: 2,
        captureFn: async () => {
          captureCalls2 += 1;
          return { desktopVideoPath: fakeDesktop, mobileVideoPath: null, desktopScreenshot: null };
        },
        blankFrameChecker: async () => ({
          hasBlankFrames: true,
          blankFrameCount: 3,
          sampledFrameCount: 4,
          blankIndices: [0, 1, 2],
          worstAnalysis: { isBlank: true, meanLuma: 254, stdDevLuma: 0.4, whitePixelRatio: 0.998 },
        }),
      }),
    ).rejects.toThrow(BlankFrameCaptureError);
    expect(captureCalls2).toBe(3);
  });

  it('enforces caption/mockup non-intersection in both vertical and landscape orientations', () => {
    for (const orientation of ['vertical', 'landscape'] as const) {
      for (const deviceType of ['browser', 'phone'] as const) {
        const res = assertMockupClearOfCaptions(orientation, deviceType);
        expect(res.captionClearancePx).toBeGreaterThanOrEqual(24);
        expect(rectsIntersect(res.outerBounds, res.captionZone)).toBe(false);
      }
    }

    // Old overlapping landscape browser rect (bottom y=972 > captionZone.y=780) MUST throw
    expect(() =>
      assertMockupClearOfCaptions('landscape', 'browser', {
        x: 210,
        y: 120,
        width: 1500,
        height: 840,
        borderRadius: 18,
      }),
    ).toThrow(/Caption zone overlap/i);

    // Overlapping vertical phone rect (bottom > captionZone.y=1290) MUST throw
    expect(() =>
      assertMockupClearOfCaptions('vertical', 'phone', {
        x: 256,
        y: 248,
        width: 568,
        height: 1120,
        borderRadius: 44,
      }),
    ).toThrow(/Caption zone overlap/i);

    // Outer bounds include bezel + chrome
    const lbOuter = getDeviceMockupOuterBounds('landscape', 'browser');
    const lZones = getVideoSlideSafeZones('landscape');
    expect(lbOuter.y + lbOuter.height).toBeLessThan(lZones.captionZone.y);
    expect(getDeviceViewportRect('landscape', 'browser').width).toBe(1080);
  });

  it('uses fadeblack into opaque outro, never loops video clips (slows via setpts instead), and removes vertical horizontal crop', () => {
    // 1. Desktop-only vertical fallback scales to fit full frame width with ZERO horizontal crop
    const argsDesktopV = buildMainCompositionArgs({
      orientation: 'vertical',
      introImagePath: '/tmp/intro.png',
      outroImagePath: '/tmp/outro.png',
      primaryVideoPath: '/tmp/desktop.mp4',
      primaryVideoDurationSec: 18,
      primaryFrameOverlayPath: '/tmp/frame-browser.png',
      primaryDeviceType: 'browser',
      voiceoverPath: '/tmp/voice.mp3',
      assSubtitlePath: '/tmp/captions.ass',
      outputPath: '/tmp/vertical.mp4',
      totalDurationSec: 36,
    });
    const fcDesktopV = argsDesktopV[argsDesktopV.indexOf('-filter_complex') + 1] ?? '';
    expect(fcDesktopV).toContain('xfade=transition=fadeblack');
    expect(fcDesktopV).not.toContain('crop=iw*0.72:ih*0.92');
    expect(fcDesktopV).toContain('force_original_aspect_ratio=decrease');
    expect(fcDesktopV).toContain('pad=1000:860:');
    // Video clip is NEVER looped with -stream_loop -1; shorter clip is slowed with setpts instead
    expect(argsDesktopV).not.toContain('-stream_loop');
    expect(fcDesktopV).toMatch(/setpts=1\.\d+\*PTS/);

    // 2. Phone-frame full vertical video with sufficient clip length has no looping and no setpts slowdown
    const argsPhoneV = buildMainCompositionArgs({
      orientation: 'vertical',
      introImagePath: '/tmp/intro.png',
      outroImagePath: '/tmp/outro.png',
      primaryVideoPath: '/tmp/mobile.mp4',
      primaryVideoDurationSec: 44,
      primaryFrameOverlayPath: '/tmp/frame-phone.png',
      primaryDeviceType: 'phone',
      voiceoverPath: '/tmp/voice.mp3',
      musicPath: '/repo/assets/music/soft-horizon.wav',
      assSubtitlePath: '/tmp/captions.ass',
      outputPath: '/tmp/vertical-phone.mp4',
      totalDurationSec: 36,
    });
    const fcPhoneV = argsPhoneV[argsPhoneV.indexOf('-filter_complex') + 1] ?? '';
    // -stream_loop -1 appears ONLY for background music, never before primaryVideoPath
    const vidInputIdx = argsPhoneV.indexOf('/tmp/mobile.mp4');
    expect(argsPhoneV.slice(0, vidInputIdx)).not.toContain('-stream_loop');
    expect(fcPhoneV).not.toMatch(/setpts=\d+\.\d+\*PTS/);

    // Teaser cut also transitions through fadeblack with >= 2.6s outro tail
    const teaserArgs = buildTeaserCutArgs({
      sourceVerticalPath: '/tmp/vertical.mp4',
      sourceDurationSec: 36,
      outputPath: '/tmp/teaser.mp4',
    });
    const fcT = teaserArgs[teaserArgs.indexOf('-filter_complex') + 1] ?? '';
    expect(fcT).toContain('xfade=transition=fadeblack');
  });

  it('trims only verified leading blank frames (never deleting the painted hero) and sizes capture >= narration + outro', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'sa-leadtrim-'));
    tempDirs.push(dir);

    const whitePng = await sharp({
      create: { width: 120, height: 80, channels: 3, background: { r: 255, g: 255, b: 255 } },
    })
      .png()
      .toBuffer();
    const heroPng = await sharp(
      Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80">
          <rect width="120" height="80" fill="#0f172a"/>
          <rect x="10" y="16" width="100" height="18" fill="#22c55e"/>
          <rect x="10" y="42" width="80" height="14" fill="#f8fafc"/>
        </svg>`,
      ),
    )
      .png()
      .toBuffer();

    // Case 1: t=0 is already painted hero -> returns 0 (no trim even if wall-clock readyOffsetSec was huge)
    const alreadyPaintedRunner: CommandRunner = vi.fn(async (_cmd, args) => {
      const pattern = args[args.length - 1]!;
      await writeFile(pattern.replace('%03d', '001'), heroPng);
      await writeFile(pattern.replace('%03d', '002'), heroPng);
      return { stdout: '', stderr: '' };
    });
    expect(await findLeadingBlankTrimSec('/tmp/raw.webm', { runCommand: alreadyPaintedRunner })).toBe(0);

    // Case 2: first 2 frames (0.00s, 0.25s) are blank white, frame 3 (0.50s) is hero -> trims exactly 0.50s
    const twoBlankRunner: CommandRunner = vi.fn(async (_cmd, args) => {
      const pattern = args[args.length - 1]!;
      await writeFile(pattern.replace('%03d', '001'), whitePng);
      await writeFile(pattern.replace('%03d', '002'), whitePng);
      await writeFile(pattern.replace('%03d', '003'), heroPng);
      return { stdout: '', stderr: '' };
    });
    expect(
      await findLeadingBlankTrimSec('/tmp/raw.webm', {
        sampleIntervalSec: 0.25,
        runCommand: twoBlankRunner,
      }),
    ).toBe(0.5);

    // captureLiveSiteVideos passes targetDurationSec (>= narration + outro) into captureFn
    const fakeVid = path.join(dir, 'clip.webm');
    await writeFile(fakeVid, Buffer.alloc(2048, 1));
    let seenDesktopMs = 0;
    let seenMobileMs = 0;
    const capRes = await captureLiveSiteVideos('https://wasooli-gold.vercel.app', {
      workDir: dir,
      repoOwner: 'WebDesigner786',
      allowedOwner: 'WebDesigner786',
      targetDurationSec: 45,
      fetchFn: vi.fn(async () => new Response('User-agent: *\nAllow: /', { status: 200 })),
      leadingBlankTrimDetector: async () => 0,
      blankFrameChecker: async () => ({
        hasBlankFrames: false,
        blankFrameCount: 0,
        sampledFrameCount: 4,
        blankIndices: [],
      }),
      runCommand: vi.fn(async (_cmd, args) => {
        await writeFile(args[args.length - 1]!, heroPng);
        return { stdout: '', stderr: 'Duration: 00:00:45.00' };
      }),
      captureFn: async (_url, opts) => {
        seenDesktopMs = opts.desktopDurationMs;
        seenMobileMs = opts.mobileDurationMs;
        return {
          desktopVideoPath: fakeVid,
          mobileVideoPath: fakeVid,
          desktopScreenshot: null,
          desktopReadyOffsetSec: 5.5,
          mobileReadyOffsetSec: 5.5,
        };
      },
    });
    expect(seenDesktopMs).toBe(45_000);
    expect(seenMobileMs).toBe(45_000);
    expect(capRes.desktopDurationSec).toBe(45);
    expect(capRes.mobileDurationSec).toBe(45);
  });

  it('renders bolder, ~35% larger Urdu RTL ASS captions and enforces caption/mockup bounds guard on Urdu ASS', () => {
    // Size bump is within ~30-40% over English in both orientations
    const verticalRatio = URDU_RTL_CAPTION_PRESETS.vertical.fontSize / REELS_SAFE_MARGINS.vertical.fontSize;
    const landscapeRatio = URDU_RTL_CAPTION_PRESETS.landscape.fontSize / REELS_SAFE_MARGINS.landscape.fontSize;
    expect(verticalRatio).toBeGreaterThanOrEqual(1.3);
    expect(verticalRatio).toBeLessThanOrEqual(1.4);
    expect(landscapeRatio).toBeGreaterThanOrEqual(1.3);
    expect(landscapeRatio).toBeLessThanOrEqual(1.4);

    const sampleUrduWords: WordTimestamp[] = [
      'وصولی',
      'پاکستانی',
      'فری',
      'لانسرز',
      'کے',
      'لیے',
      'ساٹھ',
      'سیکنڈ',
      'میں',
      'انوائس',
      'اور',
      'واٹس',
      'ایپ',
      'یاد',
      'دہانی',
      'm-abdullah.me',
    ].map((word, idx) => ({ word, startMs: idx * 350, endMs: idx * 350 + 300 }));

    const urVerticalAss = generateAssCaptions(sampleUrduWords, { orientation: 'vertical', rtl: true });
    const urLandscapeAss = generateAssCaptions(sampleUrduWords, { orientation: 'landscape', rtl: true });

    // Stronger bold (\b700 + Bold=-1) + outline + shadow
    expect(urVerticalAss).toContain(`Style: Caption,Noto Naskh Arabic,${URDU_RTL_CAPTION_PRESETS.vertical.fontSize},`);
    expect(urVerticalAss).toContain('{\\b700}\u200F\u2067');
    expect(urLandscapeAss).toContain(`Style: Caption,Noto Naskh Arabic,${URDU_RTL_CAPTION_PRESETS.landscape.fontSize},`);

    // Bounds guard passes for both vertical & landscape Urdu ASS and stays clear of both browser and phone mockups
    const vBounds = assertAssCaptionsWithinZoneAndClearOfMockup({
      assText: urVerticalAss,
      orientation: 'vertical',
      deviceTypes: ['browser', 'phone'],
    });
    expect(vBounds.isRtl).toBe(true);
    expect(vBounds.fontSize).toBe(URDU_RTL_CAPTION_PRESETS.vertical.fontSize);
    expect(vBounds.minMockupClearancePx).toBeGreaterThan(20);

    const lBounds = assertAssCaptionsWithinZoneAndClearOfMockup({
      assText: urLandscapeAss,
      orientation: 'landscape',
      deviceTypes: ['browser', 'phone'],
    });
    expect(lBounds.isRtl).toBe(true);
    expect(lBounds.fontSize).toBe(URDU_RTL_CAPTION_PRESETS.landscape.fontSize);
    expect(lBounds.minMockupClearancePx).toBeGreaterThan(15);

    // Oversized Urdu ASS that spills outside captionZone / into mockup MUST fail the bounds guard
    const badOversizedUrduAss = urVerticalAss.replace(
      `Noto Naskh Arabic,${URDU_RTL_CAPTION_PRESETS.vertical.fontSize},`,
      'Noto Naskh Arabic,160,',
    );
    expect(estimateAssCaptionBounds(badOversizedUrduAss, 'vertical').fontSize).toBe(160);
    expect(() =>
      assertAssCaptionsWithinZoneAndClearOfMockup({
        assText: badOversizedUrduAss,
        orientation: 'vertical',
        deviceTypes: ['phone'],
      }),
    ).toThrow(/Caption zone violation.*Urdu RTL ASS/i);
  });

  it('never cuts a tagline mid-list and renders the full Wasooli one-liner cleanly on intro plates', async () => {
    const wasooliOneLiner =
      'Wasooli is a WhatsApp-first receivables copilot built for Pakistani freelancers, consultants, and micro-agencies to create PKR invoices in 60 seconds and collect payments faster with polite, scheduled reminders.';

    // Even when forced to a tight maxChars, shortenCopyNoEllipsis MUST NOT cut mid-list to "...freelancers, consultants."
    const shortened = shortenCopyNoEllipsis(wasooliOneLiner, 115);
    expect(shortened).not.toMatch(/freelancers,\s*consultants\.?$/i);
    expect(shortened).not.toMatch(/[,;]\s*$/);
    expect(shortened).not.toMatch(/\u2026|\.{3}/);

    // Intro plates wrap & adaptively size the full 208-char one-liner intact without intersecting captions
    const palette = await deriveProjectPalette({ repoName: 'wasooli', language: 'TypeScript' });
    const [introV, introL] = await Promise.all([
      renderCaptionSafeIntroPlate({
        orientation: 'vertical',
        palette,
        title: 'Wasooli',
        oneLiner: wasooliOneLiner,
        techStack: ['Next.js', 'TypeScript', 'Supabase', 'Tailwind CSS'],
      }),
      renderCaptionSafeIntroPlate({
        orientation: 'landscape',
        palette,
        title: 'Wasooli',
        oneLiner: wasooliOneLiner,
        techStack: ['Next.js', 'TypeScript', 'Supabase', 'Tailwind CSS'],
      }),
    ]);

    expect(introV.measurement.captionClearancePx).toBeGreaterThan(0);
    expect(introL.measurement.captionClearancePx).toBeGreaterThan(0);
  });

  it('keeps mobile recordVideo.size equal to CSS viewport (390x780) with one uniform lanczos upscale to 548x1096, keeps desktop 1:1, removes all capture/plate motion expressions, and scrolls continuously', () => {
    // 1. Mobile records at 390x780 (exact viewport, exact 1:2 aspect ratio, DSF 1 -> zero Playwright gray padding);
    //    Desktop records at 1080x628 (scales DOWN from 1440x837@0.75 -> 1:1 match to browser mockup)
    const phoneRect = getDeviceViewportRect('vertical', 'phone');
    const browserRect = getDeviceViewportRect('landscape', 'browser');
    const mProf = LIVE_CAPTURE_PROFILES.mobile;
    const dProf = LIVE_CAPTURE_PROFILES.desktop;

    expect(mProf.viewport).toEqual({ width: 390, height: 780 });
    expect(mProf.recordSize).toEqual({ width: 390, height: 780 });
    expect(mProf.deviceScaleFactor).toBe(1);
    expect(mProf.recordSize.width).toBeLessThanOrEqual(mProf.viewport.width);
    expect(mProf.recordSize.height).toBeLessThanOrEqual(mProf.viewport.height);
    expect(mProf.recordSize.width / mProf.recordSize.height).toBeCloseTo(
      phoneRect.width / phoneRect.height,
      4,
    );

    expect(dProf.recordSize).toEqual({ width: browserRect.width, height: browserRect.height });
    expect(dProf.recordSize.width).toBeLessThanOrEqual(dProf.viewport.width);
    expect(dProf.recordSize.height).toBeLessThanOrEqual(dProf.viewport.height);
    expect(Math.round(dProf.viewport.width * dProf.deviceScaleFactor)).toBe(browserRect.width);
    expect(Math.round(dProf.viewport.height * dProf.deviceScaleFactor)).toBe(browserRect.height);

    // 2. Vertical phone uses ONE constant uniform lanczos upscale 390x780 -> 548x1096 (no crop, no motion);
    //    Landscape browser passes through 1080x628 1:1 with zero scale/crop; intro/outro plates are static
    const verticalArgs = buildMainCompositionArgs({
      orientation: 'vertical',
      introImagePath: '/tmp/intro.png',
      outroImagePath: '/tmp/outro.png',
      primaryVideoPath: '/tmp/mobile.webm',
      primaryVideoSize: mProf.recordSize,
      primaryFrameOverlayPath: '/tmp/frame-phone.png',
      primaryDeviceType: 'phone',
      voiceoverPath: '/tmp/voice.mp3',
      assSubtitlePath: '/tmp/captions-v.ass',
      outputPath: '/tmp/vertical.mp4',
      totalDurationSec: 36,
    });
    const landscapeArgs = buildMainCompositionArgs({
      orientation: 'landscape',
      introImagePath: '/tmp/intro.png',
      outroImagePath: '/tmp/outro.png',
      primaryVideoPath: '/tmp/desktop.webm',
      primaryVideoSize: dProf.recordSize,
      primaryFrameOverlayPath: '/tmp/frame-browser.png',
      primaryDeviceType: 'browser',
      voiceoverPath: '/tmp/voice.mp3',
      assSubtitlePath: '/tmp/captions-l.ass',
      outputPath: '/tmp/landscape.mp4',
      totalDurationSec: 36,
    });

    const fcVert = verticalArgs[verticalArgs.indexOf('-filter_complex') + 1] ?? '';
    const fcLand = landscapeArgs[landscapeArgs.indexOf('-filter_complex') + 1] ?? '';
    for (const fc of [fcVert, fcLand]) {
      expect(fc).not.toContain('zoompan=');
      expect(fc).not.toContain('sin(');
      expect(fc).not.toContain('cos(');
      expect(fc).not.toContain('force_original_aspect_ratio=increase');
      expect(fc).not.toContain('crop=');
    }
    expect(fcVert).toContain(
      '[1:v]fps=30,scale=548:1096:flags=lanczos,setsar=1,tpad=stop_mode=clone:stop_duration=2[p_vid]',
    );
    expect(fcLand).toContain('[1:v]fps=30,setsar=1,tpad=stop_mode=clone:stop_duration=2[p_vid]');

    // 3. Mismatched fallback size (e.g. desktop 1080x628 inside vertical browser 1000x860) scales uniformly with lanczos + pad, never crops
    const fallbackArgs = buildMainCompositionArgs({
      orientation: 'vertical',
      introImagePath: '/tmp/intro.png',
      outroImagePath: '/tmp/outro.png',
      primaryVideoPath: '/tmp/desktop.webm',
      primaryVideoSize: dProf.recordSize,
      primaryFrameOverlayPath: '/tmp/frame-browser.png',
      primaryDeviceType: 'browser',
      voiceoverPath: '/tmp/voice.mp3',
      assSubtitlePath: '/tmp/captions-v.ass',
      outputPath: '/tmp/vertical-fallback.mp4',
      totalDurationSec: 36,
    });
    const fcFallback = fallbackArgs[fallbackArgs.indexOf('-filter_complex') + 1] ?? '';
    expect(fcFallback).toContain('scale=1000:860:force_original_aspect_ratio=decrease:flags=lanczos');
    expect(fcFallback).toContain('pad=1000:860:');
    expect(fcFallback).not.toContain('crop=');
    expect(fcFallback).not.toContain('force_original_aspect_ratio=increase');

    // 4. Continuous scroll timeline: exact 4s hero hold, strictly monotonic linear scroll (0 mid-scroll pauses), exact 1.5s bottom hold
    const timeline = computeWalkthroughScrollTimeline({
      budgetMs: 40_000,
      heroHoldMs: 4_000,
      endHoldMs: 1_500,
    });
    expect(timeline.heroHoldMs).toBe(4_000);
    expect(timeline.endHoldMs).toBe(1_500);
    expect(timeline.scrollDurationMs).toBe(34_500);
    expect(timeline.totalMs).toBe(40_000);

    const maxScroll = 3500;
    expect(computeWalkthroughScrollY(0, maxScroll, timeline)).toBe(0);
    expect(computeWalkthroughScrollY(3_999, maxScroll, timeline)).toBe(0);
    expect(computeWalkthroughScrollY(4_000, maxScroll, timeline)).toBe(0);
    expect(computeWalkthroughScrollY(38_500, maxScroll, timeline)).toBe(maxScroll);
    expect(computeWalkthroughScrollY(40_000, maxScroll, timeline)).toBe(maxScroll);

    // At 30fps across the entire mid-scroll window (4.1s..38.4s), y increases every single frame (0 duplicate frames)
    let prevY = -1;
    let duplicateSteps = 0;
    for (let ms = 4_100; ms <= 38_400; ms += 34) {
      const y = computeWalkthroughScrollY(ms, maxScroll, timeline);
      expect(y).toBeGreaterThanOrEqual(prevY);
      if (y === prevY) duplicateSteps += 1;
      prevY = y;
    }
    expect(duplicateSteps).toBe(0);

    // 5. Video dimension parser handles real ffmpeg stream lines
    expect(
      parseFfmpegVideoDimensions(
        '  Stream #0:0(eng): Video: vp8, yuv420p(tv, progressive), 548x1096, SAR 1:1 DAR 1:2, 25 tbr',
      ),
    ).toEqual({ width: 548, height: 1096 });
    expect(
      parseFfmpegVideoDimensions(
        '  Stream #0:0: Video: h264 (High), yuv420p, 1080x628 [SAR 1:1 DAR 270:157], 30 fps',
      ),
    ).toEqual({ width: 1080, height: 628 });
  });

  it('detects Playwright gray background (>1% or uniform right/bottom 8px edge) and throws ContentCoverageError during capture', async () => {
    // 1. Clean full-bleed UI frame passes coverage check
    const cleanSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="400">
      <rect width="200" height="400" fill="#0f172a"/>
      <rect x="12" y="20" width="176" height="60" fill="#2563eb"/>
      <rect x="12" y="100" width="176" height="280" fill="#1e293b"/>
    </svg>`;
    const cleanBuf = await sharp(Buffer.from(cleanSvg)).png().toBuffer();
    const cleanCov = await analyzeFrameBufferForContentCoverage(cleanBuf);
    expect(cleanCov.failed).toBe(false);
    expect(cleanCov.grayPixelRatio).toBe(0);
    expect(cleanCov.rightEdgeUniformGray).toBe(false);
    expect(cleanCov.bottomEdgeUniformGray).toBe(false);

    // 2. Broken Playwright upscaled mobile frame: content in top-left 142x284, rest is rgb(128,128,128) gray
    const grayCanvasSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="400">
      <rect width="200" height="400" fill="#808080"/>
      <rect x="0" y="0" width="142" height="284" fill="#0f172a"/>
      <rect x="10" y="16" width="120" height="40" fill="#22c55e"/>
    </svg>`;
    const grayCanvasBuf = await sharp(Buffer.from(grayCanvasSvg)).png().toBuffer();
    const grayCov = await analyzeFrameBufferForContentCoverage(grayCanvasBuf);
    expect(grayCov.failed).toBe(true);
    expect(grayCov.grayPixelRatio).toBeGreaterThan(0.4);
    expect(grayCov.rightEdgeUniformGray).toBe(true);
    expect(grayCov.bottomEdgeUniformGray).toBe(true);

    // 3. Render-time guard in captureLiveSiteVideos throws ContentCoverageError with a clear message
    const dir = await mkdtemp(path.join(os.tmpdir(), 'sa-cov-guard-'));
    tempDirs.push(dir);
    const fakeMobile = path.join(dir, 'mobile.webm');
    await writeFile(fakeMobile, Buffer.alloc(2048, 1));

    await expect(
      captureLiveSiteVideos('https://wasooli-gold.vercel.app', {
        workDir: dir,
        repoOwner: 'WebDesigner786',
        allowedOwner: 'WebDesigner786',
        fetchFn: vi.fn(async () => new Response('User-agent: *\nAllow: /', { status: 200 })),
        leadingBlankTrimDetector: async () => 0,
        blankFrameChecker: async () => ({
          hasBlankFrames: false,
          blankFrameCount: 0,
          sampledFrameCount: 4,
          blankIndices: [],
        }),
        contentCoverageChecker: async () => ({
          failed: true,
          sampledFrameCount: 6,
          failedFrameCount: 6,
          failedIndices: [0, 1, 2, 3, 4, 5],
          sampleTimestampsSec: [2, 6, 10, 14, 18, 22],
          maxGrayPixelRatio: 0.49,
          rightEdgeUniformGrayCount: 6,
          bottomEdgeUniformGrayCount: 6,
          reasons: ['Playwright background gray (128,128,128) covers 49.00% of viewport (> 1.0% limit)'],
        }),
        captureFn: async () => ({
          desktopVideoPath: null,
          mobileVideoPath: fakeMobile,
          desktopScreenshot: null,
        }),
      }),
    ).rejects.toThrow(ContentCoverageError);
  });

  it('keeps sentence-end punctuation and forces ASS caption-group breaks in English and Urdu within caption zone bounds', () => {
    const enWords = estimateWordTimestamps(
      'Stop chasing invoices manually. Freelancers need clarity! Built with Supabase. Check out m-abdullah.me.',
      12_000,
    );
    const enGroups = groupWordsForCaptions(enWords, { maxWordsPerGroup: 4, maxCharsPerGroup: 28 });
    const enGroupTexts = enGroups.map((g) => g.words.map((w) => w.word).join(' '));
    expect(enGroupTexts.some((t) => t.endsWith('manually.'))).toBe(true);
    expect(enGroupTexts.some((t) => t.endsWith('clarity!'))).toBe(true);
    expect(enGroupTexts.some((t) => t.endsWith('Supabase.'))).toBe(true);
    expect(enGroupTexts.some((t) => /manually\.?\s+Freelancers/i.test(t))).toBe(false);
    expect(enGroupTexts.some((t) => /Supabase\.?\s+Check/i.test(t))).toBe(false);

    const enAss = generateAssCaptions(enWords, { orientation: 'vertical' });
    expect(enAss).toContain('manually.');
    expect(enAss).toContain('m-abdullah.me.');
    expect(() =>
      assertAssCaptionsWithinZoneAndClearOfMockup({
        assText: enAss,
        orientation: 'vertical',
        deviceTypes: ['phone'],
      }),
    ).not.toThrow();

    const urWords = estimateWordTimestamps('میں نے وصولی بنایا ہے۔ کیا آپ وقت بچانا چاہتے ہیں؟', 8_000);
    const urGroups = groupWordsForCaptions(urWords, { maxWordsPerGroup: 4, maxCharsPerGroup: 28 });
    const urGroupTexts = urGroups.map((g) => g.words.map((w) => w.word).join(' '));
    expect(urGroupTexts.some((t) => t.endsWith('ہے۔'))).toBe(true);
    expect(urGroupTexts.some((t) => t.endsWith('ہیں؟'))).toBe(true);
    expect(urGroupTexts.some((t) => /ہے۔\s+کیا/.test(t))).toBe(false);

    const urAss = generateAssCaptions(urWords, { orientation: 'vertical', rtl: true });
    expect(urAss).toContain('ہے۔');
    expect(urAss).toContain('ہیں؟');
    expect(() =>
      assertAssCaptionsWithinZoneAndClearOfMockup({
        assText: urAss,
        orientation: 'vertical',
        deviceTypes: ['phone'],
      }),
    ).not.toThrow();
  });

  it('resolves outro avatar explicitly across local file, GitHub avatar fetch, and monogram fallback with clear reasons', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'sa-avatar-res-'));
    tempDirs.push(dir);
    const avatarPng = await sharp({
      create: { width: 32, height: 32, channels: 4, background: { r: 20, g: 120, b: 220, alpha: 1 } },
    })
      .png()
      .toBuffer();
    const localAvatarPath = path.join(dir, 'avatar.png');
    await writeFile(localAvatarPath, avatarPng);

    // 1. Explicit BRAND_AVATAR_PATH -> local-file
    const fromLocal = await loadBrandAvatarWithSource({
      avatarPath: localAvatarPath,
      allowNetwork: false,
    });
    expect(fromLocal.source).toBe('local-file');
    expect(fromLocal.bytes).toBeTruthy();
    expect(fromLocal.detail).toContain('avatar.png');

    // 2. No local file + GitHub fetch enabled (200 image) -> github-avatar
    const fromGitHub = await loadBrandAvatarWithSource({
      avatarPath: path.join(dir, 'missing.png'),
      githubUsername: 'WebDesigner786',
      allowNetwork: true,
      fetchFn: vi.fn<typeof fetch>(async () =>
        new Response(new Uint8Array(avatarPng), {
          status: 200,
          headers: { 'content-type': 'image/png' },
        }),
      ),
    });
    expect(fromGitHub.source).toBe('github-avatar');
    expect(fromGitHub.bytes).toBeTruthy();
    expect(fromGitHub.detail).toContain('avatars.githubusercontent.com/WebDesigner786');

    // 3. GitHub fetch HTTP error -> monogram-fallback with explicit reason
    const fromHttpFailure = await loadBrandAvatarWithSource({
      avatarPath: path.join(dir, 'missing.png'),
      githubUsername: 'WebDesigner786',
      allowNetwork: true,
      fetchFn: vi.fn<typeof fetch>(async () => new Response('not found', { status: 404 })),
    });
    expect(fromHttpFailure.source).toBe('monogram-fallback');
    expect(fromHttpFailure.bytes).toBeNull();
    expect(fromHttpFailure.reason).toContain('HTTP 404');

    // 4. GitHub fetch disabled -> monogram-fallback explaining why
    const fromDisabled = await loadBrandAvatarWithSource({
      avatarPath: path.join(dir, 'missing.png'),
      githubUsername: 'WebDesigner786',
      allowNetwork: false,
    });
    expect(fromDisabled.source).toBe('monogram-fallback');
    expect(fromDisabled.bytes).toBeNull();
    expect(fromDisabled.reason).toContain('fetch disabled');
  });

  it('logs explicit outro avatar fallback and records stageTimings in renderRepoVideos output and video.json', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'sa-stage-timings-'));
    tempDirs.push(dir);
    const mediaDir = path.join(dir, 'media');
    const cardsDir = path.join(dir, 'cards');
    const audioPath = path.join(dir, 'voice.mp3');
    await writeFile(audioPath, Buffer.from('ID3-fake-mp3'));
    const script = buildFallbackScript({
      repoName: 'wasooli',
      homepageUrl: 'https://wasooli-gold.vercel.app',
      brief: SAMPLE_BRIEF,
      language: 'en',
    });
    const words = estimateWordTimestamps(script.spokenScript, 32_000);
    const logs: string[] = [];
    const mockFfmpeg: CommandRunner = vi.fn(async (_cmd, args) => {
      const outPath = args[args.length - 1]!;
      await writeFile(outPath, Buffer.from('ftypmp4-mock-video-bytes'));
      return { stdout: '', stderr: 'Duration: 00:00:34.65' };
    });

    const result = await renderRepoVideos(
      {
        repoName: 'wasooli',
        repoOwner: 'WebDesigner786',
        homepageUrl: null,
        brief: SAMPLE_BRIEF,
        script,
        voiceoverPath: audioPath,
        durationMs: 32_000,
        words,
      },
      {
        mediaDir,
        cardsDir,
        dryRun: false,
        skipCapture: true,
        fetchAvatarFromGitHub: false,
        runCommand: mockFfmpeg,
        onProgress: (msg) => logs.push(msg),
      },
    );

    expect(result.avatarSource).toBe('monogram-fallback');
    expect(result.stageTimings).toBeDefined();
    expect(result.stageTimings!.captureMs).toBeGreaterThanOrEqual(0);
    expect(result.stageTimings!.composeMs).toBeGreaterThanOrEqual(0);
    expect(result.stageTimings!.exportMs).toBeGreaterThanOrEqual(0);
    expect(result.stageTimings!.totalMs).toBeGreaterThanOrEqual(0);
    expect(logs.some((line) => line.includes('Outro avatar: falling back to monogram "MA"'))).toBe(true);
    expect(logs.some((line) => line.includes('Stage timings: capture='))).toBe(true);

    const manifest = JSON.parse(await readFile(result.manifestPath, 'utf8'));
    expect(manifest.avatarSource).toBe('monogram-fallback');
    expect(manifest.stageTimings).toEqual(result.stageTimings);
  });
});
