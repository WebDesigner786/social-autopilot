import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectBrief } from '../src/brief.js';
import { deriveProjectPalette } from '../src/card.js';
import { buildFallbackScript } from '../src/script.js';
import {
  assertNoEllipsis,
  assertSlideBoundsClearOfCaptions,
  buildKenBurnsSlideshowArgs,
  buildMainCompositionArgs,
  buildTeaserCutArgs,
  buildWordByWordCaptionCues,
  captureLiveSiteVideos,
  escapeAssText,
  escapeFfmpegFilterPath,
  formatAssTimestamp,
  formatSlideUrlNoEllipsis,
  generateAssCaptions,
  getVideoSlideSafeZones,
  groupWordsForCaptions,
  hexToAssColor,
  isCookieDismissLabel,
  isSafeInteractiveElement,
  MAX_KEN_BURNS_ZOOM,
  projectRectUnderCenterZoom,
  rectsIntersect,
  REELS_SAFE_MARGINS,
  renderDedicatedFallbackSlides,
  renderRepoVideos,
  resolveBundledMusicTrack,
  shortenCopyNoEllipsis,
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
    // vertical + landscape + teaser = 3 ffmpeg calls (no Ken Burns fallback needed)
    expect(ffmpegCalls.length).toBe(3);
    expect(ffmpegCalls[0]).toContain(desktopWebm);
    expect(ffmpegCalls[0]).toContain(mobileWebm);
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
