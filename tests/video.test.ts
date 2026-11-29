import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectBrief } from '../src/brief.js';
import { buildFallbackScript } from '../src/script.js';
import {
  buildKenBurnsSlideshowArgs,
  buildMainCompositionArgs,
  buildTeaserCutArgs,
  buildWordByWordCaptionCues,
  captureLiveSiteVideos,
  escapeAssText,
  escapeFfmpegFilterPath,
  formatAssTimestamp,
  generateAssCaptions,
  groupWordsForCaptions,
  hexToAssColor,
  isCookieDismissLabel,
  isSafeInteractiveElement,
  REELS_SAFE_MARGINS,
  renderRepoVideos,
  resolveBundledMusicTrack,
} from '../src/video.js';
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

  it('builds Ken Burns carousel slideshow argv cleanly', () => {
    const args = buildKenBurnsSlideshowArgs({
      slidePaths: ['/tmp/s1.jpg', '/tmp/s2.jpg', '/tmp/s3.jpg'],
      outputPath: '/tmp/kb.mp4',
      width: 1080,
      height: 1920,
      totalDurationSec: 28,
    });

    expect(Array.isArray(args)).toBe(true);
    expect(args).toContain('-filter_complex');
    const fc = args[args.indexOf('-filter_complex') + 1]!;
    expect(fc).toContain('zoompan=');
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
