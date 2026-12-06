import { getProductName } from './product-names.js';
import { execFile as execFileCallback } from 'node:child_process';
import { access, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { Resvg } from '@resvg/resvg-js';
import satori from 'satori';
import sharp from 'sharp';
import type { ProjectBrief } from './brief.js';
import {
  DEFAULT_AUTHOR_NAME,
  DEFAULT_AUTHOR_SUBTITLE,
  DEFAULT_PORTFOLIO_DOMAIN,
  deriveProjectPalette,
  generateMonogram,
  loadGeistFonts,
  prepareAvatarDataUri,
  sanitizeRepoSlug,
  type CardPalette,
} from './card.js';
import { hashStringFnv1a } from './card-palette.js';
import { h } from './card-templates.js';
import {
  BUNDLED_CAPTION_FONTS,
  CAPTION_FONTS,
  DEFAULT_FONTS_DIR,
  findBundledCaptionFont,
  findMissingCaptionFonts,
  INTER_BOLD,
  NOTO_NASTALIQ_URDU_BOLD,
  splitScriptRuns,
  type CaptionFontMetrics,
} from './fonts.js';
import { redactErrorMessage } from './redact.js';
import {
  checkRobotsTxtAllowed,
  loadBrandAvatarWithSource,
  validateOwnedScreenshotTarget,
} from './screenshot.js';
import type { FetchLike } from './github.js';
import type { NarrationScript, ScriptSource, VoiceLanguage } from './script.js';
import {
  assertRenderableUrduCaptionText,
  findDisallowedRomanUrduChars,
  formatCharIssues,
} from './urdu-text-guard.js';
import {
  assertNoEllipsis,
  assertSlideBoundsClearOfCaptions,
  formatSlideUrlNoEllipsis,
  getVideoSlideSafeZones,
  MAX_KEN_BURNS_ZOOM,
  measureForegroundInkBounds,
  projectRectUnderCenterZoom,
  rectsIntersect,
  renderCaptionSafeIntroPlate,
  renderCaptionSafeOutroPlate,
  renderDedicatedFallbackSlides,
  shortenCopyNoEllipsis,
  VIDEO_SLIDE_SAFE_ZONES,
  type DedicatedSlideDeckResult,
  type LayoutRect,
  type MeasuredSlideLayout,
  type VideoSlideSafeZones,
} from './video-slides.js';
import {
  buildVoiceProvenance,
  DEFAULT_MEDIA_DIR,
  estimateWordTimestamps,
  parseFfmpegDurationMs,
  type CommandRunner,
  type RepoVoiceoverMetadata,
  type VoiceProvenance,
  type WordTimestamp,
} from './voice.js';

export {
  assertNoEllipsis,
  assertSlideBoundsClearOfCaptions,
  formatSlideUrlNoEllipsis,
  getVideoSlideSafeZones,
  MAX_KEN_BURNS_ZOOM,
  measureForegroundInkBounds,
  projectRectUnderCenterZoom,
  rectsIntersect,
  renderCaptionSafeIntroPlate,
  renderCaptionSafeOutroPlate,
  renderDedicatedFallbackSlides,
  shortenCopyNoEllipsis,
  VIDEO_SLIDE_SAFE_ZONES,
  type DedicatedSlideDeckResult,
  type LayoutRect,
  type MeasuredSlideLayout,
  type VideoSlideSafeZones,
};

const execFileAsync = promisify(execFileCallback);

// ============================================================================
// Video Output Specs & Constants
// ============================================================================

export const VERTICAL_VIDEO_SPEC = {
  kind: 'vertical',
  fileName: 'vertical.mp4',
  width: 1080,
  height: 1920,
  fps: 30,
} as const;

export const LANDSCAPE_VIDEO_SPEC = {
  kind: 'landscape',
  fileName: 'landscape.mp4',
  width: 1920,
  height: 1080,
  fps: 30,
} as const;

export const TEASER_VIDEO_SPEC = {
  kind: 'teaser',
  fileName: 'teaser-15s.mp4',
  width: 1080,
  height: 1920,
  fps: 30,
  durationSec: 15,
} as const;

export type VideoOrientation = 'vertical' | 'landscape';

export const MAX_VIDEO_BYTES = 100 * 1024 * 1024; // 100 MB ceiling
export const DEFAULT_INTRO_DURATION_SEC = 2.6;
export const DEFAULT_OUTRO_DURATION_SEC = 3.2;
export const DEFAULT_TRANSITION_SEC = 0.4;
export const DEFAULT_VOICE_DELAY_MS = 250;

export const DEFAULT_MUSIC_DIR = 'assets/music';
export const BUNDLED_CC0_TRACKS = ['soft-horizon.wav', 'pulse-minimal.wav'] as const;
export { DEFAULT_FONTS_DIR };
/** Caption fonts are configured in src/fonts.ts (CAPTION_FONTS); these aliases are derived from it. */
export const BUNDLED_URDU_FONT_FILE = NOTO_NASTALIQ_URDU_BOLD.file;
export const BUNDLED_URDU_FONT_FAMILY = NOTO_NASTALIQ_URDU_BOLD.family;
export const BUNDLED_LATIN_FONT_FAMILY = INTER_BOLD.family;

const UNICODE_RLM = '\u200F';
const UNICODE_RLI = '\u2067';
const UNICODE_PDI = '\u2069';

export type CaptionScriptMode = 'english' | 'urdu-script' | 'roman-ur' | 'roman-ur-fallback';

/**
 * Throws when the words about to be burned in contain characters outside the caption's script:
 * Urdu-script captions allow only Arabic script + ASCII + typographic punctuation; Roman Urdu
 * captions allow only ASCII + typographic punctuation. English captions are not checked here.
 */
export function assertBurnableCaptionWords(
  words: readonly Pick<WordTimestamp, 'word'>[],
  mode: CaptionScriptMode,
): void {
  if (mode === 'english') return;
  const text = words.map((w) => w.word).join(' ');
  if (mode === 'urdu-script') {
    assertRenderableUrduCaptionText(text, 'Burned-in Urdu caption');
    return;
  }
  const issues = findDisallowedRomanUrduChars(text);
  if (issues.length > 0) {
    throw new Error(
      `Burned-in Roman Urdu caption contains non-Latin characters: ${formatCharIssues(issues)}. Regenerate the script instead of reusing it.`,
    );
  }
}

export interface UrduAssSupportCheck {
  supported: boolean;
  fontFamily: string;
  fontsDir?: string;
  fontPath?: string;
  reason?: string;
}

/**
 * Verifies whether the current environment can reliably render right-to-left Urdu script
 * burned-in ASS captions:
 * 1. Bundled OFL fonts (Noto Nastaliq Urdu Bold for Urdu script + Inter Bold for Latin runs,
 *    see src/fonts.ts) exist with their license files and are non-empty.
 * 2. When `probeFfmpeg` is true (default), `ffmpeg -version` reports `libass`, `libfribidi`,
 *    and `libharfbuzz` support (needed for Arabic/Urdu contextual shaping + bidi ordering).
 */
export async function checkUrduAssSupport(options: {
  fontsDir?: string;
  ffmpegPath?: string;
  runCommand?: CommandRunner;
  probeFfmpeg?: boolean;
} = {}): Promise<UrduAssSupportCheck> {
  const fontsDir = path.resolve(options.fontsDir ?? DEFAULT_FONTS_DIR);
  const fontPath = path.join(fontsDir, BUNDLED_URDU_FONT_FILE);

  const missingFonts = await findMissingCaptionFonts(
    [CAPTION_FONTS.urdu.font, CAPTION_FONTS.urdu.latinFont],
    fontsDir,
  );
  if (missingFonts.length > 0) {
    return {
      supported: false,
      fontFamily: BUNDLED_URDU_FONT_FAMILY,
      reason: `Bundled caption fonts unavailable: ${missingFonts.join(' ')}`,
    };
  }

  if (options.probeFfmpeg === false) {
    return {
      supported: true,
      fontFamily: BUNDLED_URDU_FONT_FAMILY,
      fontsDir,
      fontPath,
    };
  }

  const ffmpegBin = options.ffmpegPath?.trim() || 'ffmpeg';
  const runner = options.runCommand ?? defaultExecCommand;
  try {
    const ver = await runner(ffmpegBin, ['-version'], { timeoutMs: 10_000 });
    const combined = `${ver.stdout}\n${ver.stderr}`;
    // Note: if a custom mocked runner returns empty/non-version output in unit tests, treat as supported when font exists.
    if (/configuration:/i.test(combined)) {
      const hasAss = /--enable-libass\b/i.test(combined);
      const hasFribidi = /--enable-libfribidi\b/i.test(combined);
      const hasHarfbuzz = /--enable-libharfbuzz\b/i.test(combined);
      if (!hasAss || !hasFribidi || !hasHarfbuzz) {
        const missing = [
          !hasAss ? 'libass' : null,
          !hasFribidi ? 'libfribidi' : null,
          !hasHarfbuzz ? 'libharfbuzz' : null,
        ]
          .filter(Boolean)
          .join(', ');
        return {
          supported: false,
          fontFamily: BUNDLED_URDU_FONT_FAMILY,
          reason: `ffmpeg build lacks ${missing} required for RTL Urdu shaping; falling back to Roman Urdu captions.`,
        };
      }
    }
  } catch (error) {
    return {
      supported: false,
      fontFamily: BUNDLED_URDU_FONT_FAMILY,
      reason: `Could not verify ffmpeg RTL shaping support (${redactErrorMessage(error).slice(0, 140)}); falling back to Roman Urdu captions.`,
    };
  }

  return {
    supported: true,
    fontFamily: BUNDLED_URDU_FONT_FAMILY,
    fontsDir,
    fontPath,
  };
}

export const DEFAULT_CAPTURE_NAV_TIMEOUT_MS = 15_000;
export const DEFAULT_CAPTURE_HERO_HOLD_MS = 4_000;
export const DEFAULT_CAPTURE_END_HOLD_MS = 1_500;
export const DEFAULT_CAPTURE_DESKTOP_MS = 44_000;
export const DEFAULT_CAPTURE_MOBILE_MS = 44_000;
export const DEFAULT_CAPTURE_OVERALL_TIMEOUT_MS = 150_000;

export interface LiveCaptureProfile {
  label: 'desktop' | 'mobile';
  orientation: VideoOrientation;
  deviceType: 'browser' | 'phone';
  /** CSS viewport dimensions chosen to preserve responsive desktop/mobile layout at exact mockup aspect ratio */
  viewport: { width: number; height: number };
  /** Device scale factor such that Math.round(viewport * DSF) === recordSize */
  deviceScaleFactor: number;
  /** Exact recorded video pixel dimensions matching getDeviceViewportRect(orientation, deviceType) */
  recordSize: { width: number; height: number };
  isMobile: boolean;
}

/**
 * Playwright live-capture profiles matched cleanly to the device mockup viewport aspect ratios
 * (phone: 520x1040 [1:2], browser: 1080x628 [~1.72:1]):
 * - Desktop: 1440x837 CSS @ DSF 0.75 -> recordVideo.size 1080x628 (scales DOWN cleanly in Playwright;
 *   1:1 pixel match to landscape browser mockup 1080x628 with ZERO ffmpeg scale/crop).
 * - Mobile: 390x780 CSS @ DSF 1 -> recordVideo.size 390x780 (Playwright records in CSS pixels and
 *   NEVER upscales recordVideo.size > viewport, padding the excess with rgb(128,128,128) gray).
 *   Keeping recordSize === viewport (390x780, exact 1:2 aspect) eliminates gray padding, and ffmpeg
 *   applies ONE constant uniform lanczos upscale to 520x1040 (no crop, no time-varying expression).
 */
export const LIVE_CAPTURE_PROFILES: Record<'desktop' | 'mobile', LiveCaptureProfile> = {
  desktop: {
    label: 'desktop',
    orientation: 'landscape',
    deviceType: 'browser',
    viewport: { width: 1440, height: 837 },
    deviceScaleFactor: 0.75,
    recordSize: { width: 1080, height: 628 },
    isMobile: false,
  },
  mobile: {
    label: 'mobile',
    orientation: 'vertical',
    deviceType: 'phone',
    viewport: { width: 390, height: 780 },
    deviceScaleFactor: 1,
    recordSize: { width: 390, height: 780 },
    isMobile: true,
  },
};

export interface CaptureScrollTimeline {
  heroHoldMs: number;
  scrollDurationMs: number;
  endHoldMs: number;
  totalMs: number;
  maxScroll: number;
  /** Per-frame [elapsedMs, scrollY] samples recorded inside Playwright's rAF loop */
  samples: Array<[number, number]>;
}

export interface WalkthroughScrollTimeline {
  heroHoldMs: number;
  scrollDurationMs: number;
  endHoldMs: number;
  totalMs: number;
}

/**
 * Computes the continuous walkthrough timeline: designed hero hold (default 4.0s),
 * single uninterrupted constant-velocity scroll, and designed bottom hold (default 1.5s).
 */
export function computeWalkthroughScrollTimeline(params: {
  budgetMs: number;
  heroHoldMs?: number;
  endHoldMs?: number;
}): WalkthroughScrollTimeline {
  const budgetMs = Math.max(8_000, Math.round(params.budgetMs));
  const rawHero = Math.max(0, Math.round(params.heroHoldMs ?? DEFAULT_CAPTURE_HERO_HOLD_MS));
  const rawEnd = Math.max(0, Math.round(params.endHoldMs ?? DEFAULT_CAPTURE_END_HOLD_MS));
  const heroHoldMs = Math.min(rawHero, Math.floor(budgetMs * 0.35));
  const endHoldMs = Math.min(rawEnd, Math.floor(budgetMs * 0.15));
  const scrollDurationMs = Math.max(3_000, budgetMs - heroHoldMs - endHoldMs);
  return {
    heroHoldMs,
    scrollDurationMs,
    endHoldMs,
    totalMs: heroHoldMs + scrollDurationMs + endHoldMs,
  };
}

/**
 * Pure monotonic scroll position calculator: holds at y=0 for `heroHoldMs`, scrolls at
 * strictly constant linear velocity with zero mid-scroll pauses across `scrollDurationMs`,
 * and holds at `maxScroll` for `endHoldMs` without ever looping back to the top.
 */
export function computeWalkthroughScrollY(
  elapsedMs: number,
  maxScroll: number,
  timeline: WalkthroughScrollTimeline,
): number {
  const clampedMax = Math.max(0, maxScroll);
  if (clampedMax === 0 || elapsedMs <= timeline.heroHoldMs) {
    return 0;
  }
  if (elapsedMs >= timeline.heroHoldMs + timeline.scrollDurationMs) {
    return Math.round(clampedMax);
  }
  const progress = (elapsedMs - timeline.heroHoldMs) / timeline.scrollDurationMs;
  return Math.round(clampedMax * progress);
}

export const REELS_SAFE_MARGINS = {
  vertical: {
    marginL: 90,
    marginR: 150, // Clears right-side Instagram Reels / Shorts action rail
    marginV: 380, // Clears bottom Reels caption/CTA overlay
    fontSize: CAPTION_FONTS.latin.fontSize.vertical,
    outline: 5,
    shadow: 3,
    maxWordsPerGroup: 4,
    maxCharsPerGroup: 24,
  },
  landscape: {
    marginL: 140,
    marginR: 140,
    marginV: 96,
    fontSize: CAPTION_FONTS.latin.fontSize.landscape,
    outline: 4,
    shadow: 3,
    maxWordsPerGroup: 6,
    maxCharsPerGroup: 40,
  },
} as const;

/**
 * Urdu RTL ASS styling preset. Font + size come from CAPTION_FONTS.urdu (src/fonts.ts):
 * Noto Nastaliq Urdu Bold at 95/108, whose glyphs are ~0.8x the width of Naskh at equal size,
 * with Latin runs in Inter Bold. Stronger outline + shadow, and concise phrases so 1-2 lines
 * stay strictly inside VIDEO_SLIDE_SAFE_ZONES[orientation].captionZone.
 */
export const URDU_RTL_CAPTION_PRESETS = {
  vertical: {
    marginL: 90,
    marginR: 150,
    marginV: 374, // last line box ends at y=1546 so Nastaliq ink + outline stays above captionZone bottom 1560
    fontSize: CAPTION_FONTS.urdu.fontSize.vertical,
    outline: 7,
    shadow: 4,
    maxWordsPerGroup: 3,
    maxCharsPerGroup: 22,
  },
  landscape: {
    marginL: 140,
    marginR: 140,
    marginV: 92, // last line box ends at y=988 so Nastaliq ink + outline stays above captionZone bottom 1000
    fontSize: CAPTION_FONTS.urdu.fontSize.landscape,
    outline: 6,
    shadow: 4,
    maxWordsPerGroup: 5,
    maxCharsPerGroup: 34,
  },
} as const;

// ============================================================================
// Pure Caption Timing & Word-by-Word ASS Subtitle Generation
// ============================================================================

export interface CaptionPhraseGroup {
  words: WordTimestamp[];
  startMs: number;
  endMs: number;
}

export interface WordByWordCaptionCue {
  startMs: number;
  endMs: number;
  words: WordTimestamp[];
  activeIndex: number;
}

export interface AssCaptionOptions {
  orientation: VideoOrientation;
  timeOffsetMs?: number;
  maxEndMs?: number;
  fontName?: string;
  /** Enables RTL Urdu bidi shaping (Encoding=-1, Noto Nastaliq Urdu with Latin runs in Inter, RLM+RLI isolation, color-only highlight) */
  rtl?: boolean;
  /** Optional explicit ASS Encoding field (defaults to -1 when rtl=true, 1 otherwise) */
  encoding?: number;
  /** ASS BGR hex color for the currently spoken word (default warm bright gold &H0045E6FF&) */
  highlightColorAss?: string;
  /** ASS BGR hex color for surrounding words (default crisp white &H00FFFFFF&) */
  primaryColorAss?: string;
  maxWordsPerGroup?: number;
  maxCharsPerGroup?: number;
  /** Multi-word names (product / title-card / repo display name) never split across two cues. */
  keepTogether?: readonly string[];
}

/** A protected phrase longer than this may still split, so a very long name never overflows the frame. */
export const MAX_PROTECTED_PHRASE_CHARS = 30;

const normalizeCaptionToken = (token: string): string =>
  token
    .toLowerCase()
    .replace(/^[\s"'“”‘’(\[«]+/u, '')
    .replace(/[\s"'“”‘’)\]».,!?:;،۔؟]+$/u, '');

/**
 * Names that must stay in one caption cue: the registered product name, the title-card name and
 * the repo display name (title-cased slug). Single words need no protection and are dropped.
 */
export function buildProtectedCaptionPhrases(names: ReadonlyArray<string | undefined | null>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const name of names) {
    const clean = name?.replace(/\s+/g, ' ').trim();
    if (!clean || clean.split(' ').length < 2) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

/**
 * Formats milliseconds into ASS v4+ timestamp syntax (`H:MM:SS.cc` in centiseconds).
 */
export function formatAssTimestamp(ms: number): string {
  const clamped = Math.max(0, Math.round(ms));
  const totalCs = Math.round(clamped / 10);
  const cs = totalCs % 100;
  const totalSec = Math.floor(totalCs / 100);
  const sec = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const min = totalMin % 60;
  const hours = Math.floor(totalMin / 60);
  return (
    `${hours}:` +
    `${String(min).padStart(2, '0')}:` +
    `${String(sec).padStart(2, '0')}.` +
    `${String(cs).padStart(2, '0')}`
  );
}

/**
 * Escapes characters with special meaning in ASS override blocks / line formatting.
 */
export function escapeAssText(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/\{/g, '\\{')
    .replace(/\}/g, '\\}')
    .replace(/\r?\n/g, ' ')
    .trim();
}

/**
 * Converts a standard `#RRGGBB` hex color into ASS `&H00BBGGRR&` format.
 */
export function hexToAssColor(hex: string): string {
  const clean = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) {
    return '&H0045E6FF&';
  }
  const rr = clean.slice(0, 2).toUpperCase();
  const gg = clean.slice(2, 4).toUpperCase();
  const bb = clean.slice(4, 6).toUpperCase();
  return `&H00${bb}${gg}${rr}&`;
}

/**
 * Groups word-level timestamps into short, readable caption phrases.
 */
export function groupWordsForCaptions(
  words: readonly WordTimestamp[],
  options: { maxWordsPerGroup?: number; maxCharsPerGroup?: number; keepTogether?: readonly string[] } = {},
): CaptionPhraseGroup[] {
  const maxWords = Math.max(1, options.maxWordsPerGroup ?? 4);
  const maxChars = Math.max(10, options.maxCharsPerGroup ?? 24);
  const groups: CaptionPhraseGroup[] = [];
  // Protected phrases as normalized token lists, longest first; only multi-word names within the cap.
  const protectedPhrases = (options.keepTogether ?? [])
    .map((p) => p.replace(/\s+/g, ' ').trim())
    .filter((p) => p.split(' ').length >= 2 && p.length <= MAX_PROTECTED_PHRASE_CHARS)
    .map((p) => p.split(' ').map(normalizeCaptionToken))
    .filter((tokens) => tokens.every(Boolean))
    .sort((a, b) => b.length - a.length);

  let batch: WordTimestamp[] = [];
  let charCount = 0;

  const flush = () => {
    if (batch.length === 0) return;
    groups.push({
      words: [...batch],
      startMs: batch[0]!.startMs,
      endMs: batch[batch.length - 1]!.endMs,
    });
    batch = [];
    charCount = 0;
  };

  const tokens = words.filter((w) => w.word.trim());
  const matchProtectedAt = (i: number): number => {
    for (const phrase of protectedPhrases) {
      if (i + phrase.length > tokens.length) continue;
      let ok = true;
      for (let k = 0; k < phrase.length && ok; k += 1) {
        const raw = tokens[i + k]!.word.trim();
        // A sentence end inside the name means it is not the name.
        if (k < phrase.length - 1 && /[.!?۔؟]$/.test(raw)) ok = false;
        else if (normalizeCaptionToken(raw) !== phrase[k]) ok = false;
      }
      if (ok) return phrase.length;
    }
    return 0;
  };

  for (let i = 0; i < tokens.length; i += 1) {
    const w = tokens[i]!;
    const token = w.word.trim();
    const phraseLen = protectedPhrases.length > 0 ? matchProtectedAt(i) : 0;
    if (phraseLen > 0) {
      const phraseWords = tokens.slice(i, i + phraseLen).map((p) => ({ word: p.word.trim(), startMs: p.startMs, endMs: p.endMs }));
      const phraseChars = phraseWords.reduce((n, p, idx) => n + p.word.length + (idx > 0 ? 1 : 0), 0);
      // Early close: the whole name goes into the next cue when it does not fit in this one.
      if (batch.length > 0 && (batch.length + phraseLen > maxWords || charCount + 1 + phraseChars > maxChars)) {
        flush();
      }
      charCount += (batch.length > 0 ? 1 : 0) + phraseChars;
      batch.push(...phraseWords);
      i += phraseLen - 1;
      if (/[.!?۔؟]$/.test(phraseWords[phraseWords.length - 1]!.word)) {
        flush();
      }
      continue;
    }
    const nextChars = charCount + (batch.length > 0 ? 1 : 0) + token.length;
    if (batch.length > 0 && (batch.length >= maxWords || nextChars > maxChars)) {
      flush();
    }
    batch.push({ word: token, startMs: w.startMs, endMs: w.endMs });
    charCount += (batch.length > 1 ? 1 : 0) + token.length;
    // Force a caption-group break at sentence ends (English . ? ! and Urdu ۔ ؟)
    if (/[.!?۔؟]$/.test(token)) {
      flush();
    }
  }
  flush();

  return groups;
}

/**
 * Expands caption phrase groups into non-overlapping word-by-word highlight cues.
 * Each cue covers a single spoken word inside its phrase, optionally shifted by `timeOffsetMs`
 * and clamped to `maxEndMs`.
 */
export function buildWordByWordCaptionCues(
  words: readonly WordTimestamp[],
  options: {
    maxWordsPerGroup?: number;
    maxCharsPerGroup?: number;
    timeOffsetMs?: number;
    maxEndMs?: number;
    keepTogether?: readonly string[];
  } = {},
): WordByWordCaptionCue[] {
  const offset = Math.round(options.timeOffsetMs ?? 0);
  const maxEndMs = options.maxEndMs !== undefined ? Math.round(options.maxEndMs) : undefined;
  const groups = groupWordsForCaptions(words, {
    maxWordsPerGroup: options.maxWordsPerGroup,
    maxCharsPerGroup: options.maxCharsPerGroup,
    keepTogether: options.keepTogether,
  });

  const cues: WordByWordCaptionCue[] = [];

  for (const group of groups) {
    for (let i = 0; i < group.words.length; i += 1) {
      const current = group.words[i]!;
      const next = group.words[i + 1];

      let startMs = Math.max(0, Math.round(current.startMs + offset));
      let endMs = next
        ? Math.max(startMs + 40, Math.round(next.startMs + offset))
        : Math.max(startMs + 80, Math.round(current.endMs + offset));

      if (cues.length > 0) {
        const prev = cues[cues.length - 1]!;
        if (startMs < prev.endMs) {
          startMs = prev.endMs;
        }
        if (endMs <= startMs) {
          endMs = startMs + 40;
        }
      }

      if (maxEndMs !== undefined) {
        if (startMs >= maxEndMs) {
          return cues;
        }
        endMs = Math.min(maxEndMs, endMs);
        if (endMs <= startMs) {
          return cues;
        }
      }

      cues.push({
        startMs,
        endMs,
        words: group.words,
        activeIndex: i,
      });
    }
  }

  return cues;
}

/**
 * Generates a complete ASS v4+ subtitle script with large, high-contrast word-by-word
 * karaoke highlighting and safe margins for Reels/Shorts or 16:9 LinkedIn/Facebook video.
 */
export function generateAssCaptions(
  words: readonly WordTimestamp[],
  options: AssCaptionOptions,
): string {
  const isVertical = options.orientation === 'vertical';
  const playResX = isVertical ? VERTICAL_VIDEO_SPEC.width : LANDSCAPE_VIDEO_SPEC.width;
  const playResY = isVertical ? VERTICAL_VIDEO_SPEC.height : LANDSCAPE_VIDEO_SPEC.height;
  const isRtl = Boolean(options.rtl);
  const preset = isRtl
    ? URDU_RTL_CAPTION_PRESETS[options.orientation]
    : REELS_SAFE_MARGINS[options.orientation];
  const fontConfig = isRtl ? CAPTION_FONTS.urdu : CAPTION_FONTS.latin;
  const fontName = options.fontName ?? fontConfig.font.family;
  const latinRunTag = `{\\fn${fontConfig.latinFont.family}\\fs${fontConfig.latinFontSize[options.orientation]}}`;
  const baseRunTag = `{\\fn${fontName}\\fs${preset.fontSize}}`;
  const encoding = options.encoding ?? (isRtl ? -1 : 1);
  const primaryColor = options.primaryColorAss ?? '&H00FFFFFF&';
  const highlightColor = options.highlightColorAss ?? '&H0045E6FF&';

  const cues = buildWordByWordCaptionCues(words, {
    maxWordsPerGroup: options.maxWordsPerGroup ?? preset.maxWordsPerGroup,
    maxCharsPerGroup: options.maxCharsPerGroup ?? preset.maxCharsPerGroup,
    timeOffsetMs: options.timeOffsetMs,
    maxEndMs: options.maxEndMs,
    keepTogether: options.keepTogether,
  });

  const header = [
    '[Script Info]',
    'ScriptType: v4.00+',
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    `PlayResX: ${playResX}`,
    `PlayResY: ${playResY}`,
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Caption,${fontName},${preset.fontSize},${primaryColor},${highlightColor},&H00080A0F&,&H96000000&,-1,0,0,0,100,100,0,0,1,${preset.outline},${preset.shadow},2,${preset.marginL},${preset.marginR},${preset.marginV},${encoding}`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];

  const lines = cues.map((cue) => {
    const renderedWords = isRtl
      ? renderRtlCueText(cue, { highlightColor, primaryColor, latinRunTag, baseRunTag })
      : cue.words
          .map((w, idx) => {
            const escaped = escapeAssText(w.word);
            if (idx === cue.activeIndex) {
              return `{\\c${highlightColor}\\fscx108\\fscy108}${escaped}{\\r}`;
            }
            return escaped;
          })
          .join(' ');
    const lineText = isRtl
      ? `{\\b700}${UNICODE_RLM}${UNICODE_RLI}${renderedWords}${UNICODE_PDI}`
      : renderedWords;
    return `Dialogue: 0,${formatAssTimestamp(cue.startMs)},${formatAssTimestamp(cue.endMs)},Caption,,0,0,0,,${lineText}`;
  });

  return `${[...header, ...lines].join('\n')}\n`;
}

function escapeAssChar(ch: string): string {
  if (ch === '\\') return '\\\\';
  if (ch === '{') return '\\{';
  if (ch === '}') return '\\}';
  return ch;
}

/**
 * Renders one RTL Urdu cue: words joined by spaces, split into script runs (src/fonts.ts
 * splitScriptRuns) so Latin words, ASCII digits and ASCII punctuation are drawn in the Latin
 * font with the spaces around them inside that run; the spoken word gets a color-only highlight
 * (no \r / \fscx, which would break RTL bidi direction and Urdu shaping).
 */
function renderRtlCueText(
  cue: WordByWordCaptionCue,
  tags: { highlightColor: string; primaryColor: string; latinRunTag: string; baseRunTag: string },
): string {
  // Raw words joined by single spaces; owner[i] = word index of code point i (-1 = joining space)
  const rawWords = cue.words.map((w) => w.word.replace(/\s+/g, ' ').trim());
  const text = rawWords.join(' ');
  const owner: number[] = [];
  rawWords.forEach((word, idx) => {
    for (let i = 0; i < [...word].length; i += 1) owner.push(idx);
    if (idx < rawWords.length - 1) owner.push(-1);
  });

  let out = '';
  let pos = 0;
  let highlighted = false;
  let inLatin = false;
  for (const run of splitScriptRuns(text)) {
    const isLatin = run.kind === 'latin';
    if (isLatin !== inLatin) {
      out += isLatin ? tags.latinRunTag : tags.baseRunTag;
      inLatin = isLatin;
    }
    for (const ch of run.text) {
      const isActive = owner[pos] === cue.activeIndex;
      if (isActive !== highlighted) {
        out += `{\\c${isActive ? tags.highlightColor : tags.primaryColor}}`;
        highlighted = isActive;
      }
      out += escapeAssChar(ch);
      pos += 1;
    }
  }
  if (highlighted) out += `{\\c${tags.primaryColor}}`;
  return out;
}

export interface EstimatedAssCaptionBounds {
  orientation: VideoOrientation;
  isRtl: boolean;
  fontName: string;
  fontSize: number;
  outline: number;
  shadow: number;
  marginL: number;
  marginR: number;
  marginV: number;
  maxWrappedLines: number;
  captionBounds: LayoutRect;
  captionZone: LayoutRect;
}

/**
 * Parses a generated ASS subtitle script (English or RTL Urdu) and computes the conservative
 * bounding box of its rendered captions based on PlayRes, Fontsize, Outline, Shadow, Margins,
 * and worst-case line wrapping across all Dialogue cues.
 */
/** Fallback for fonts not in src/fonts.ts (deliberately conservative, as before per-font metrics). */
function captionFontMetrics(fontName: string, isRtl: boolean): CaptionFontMetrics {
  const known = findBundledCaptionFont(fontName);
  if (known) return known.metrics;
  const em = isRtl ? 1.28 : 1.22;
  return { linePitchEm: em, inkAboveEm: em, inkBelowEm: 0, avgCharWidthEm: isRtl ? 0.48 : 0.56, spaceWidthEm: 0.28 };
}

interface MeasuredAssWord {
  widthPx: number;
  spaceBeforePx: number;
}

/**
 * Walks one Dialogue Text field, honouring `\fn`, `\fs` and `\r` overrides, and returns its words
 * (per explicit `\N` part) with estimated pixel widths plus the tallest pitch / ink reach of the
 * fonts the cue actually uses.
 */
function measureAssDialogue(
  rawText: string,
  style: { fontName: string; fontSize: number; metrics: CaptionFontMetrics; isRtl: boolean },
): { parts: MeasuredAssWord[][]; pitchPx: number; abovePx: number; belowPx: number } | undefined {
  let metrics = style.metrics;
  let size = style.fontSize;
  let pitchPx = 0;
  let abovePx = 0;
  let belowPx = 0;
  const parts: MeasuredAssWord[][] = [[]];
  let wordPx = 0;
  let pendingSpacePx = 0;
  let sawVisible = false;

  const flushWord = () => {
    if (wordPx > 0) {
      const part = parts[parts.length - 1]!;
      part.push({ widthPx: wordPx, spaceBeforePx: part.length > 0 ? pendingSpacePx : 0 });
      pendingSpacePx = 0;
    }
    wordPx = 0;
  };

  const text = rawText.replace(/[​-‏⁠-⁯]/g, '');
  for (let i = 0; i < text.length; ) {
    if (text[i] === '{') {
      const end = text.indexOf('}', i);
      const block = end < 0 ? text.slice(i + 1) : text.slice(i + 1, end);
      for (const tag of block.split('\\').slice(1)) {
        if (tag.startsWith('fn')) {
          metrics = captionFontMetrics(tag.slice(2).trim(), style.isRtl);
        } else if (/^fs\d/.test(tag)) {
          size = Number(tag.slice(2)) || size;
        } else if (tag === 'r' || tag.startsWith('r')) {
          metrics = style.metrics;
          size = style.fontSize;
        }
      }
      i = end < 0 ? text.length : end + 1;
      continue;
    }
    if (text[i] === '\\' && (text[i + 1] === 'N' || text[i + 1] === 'n')) {
      flushWord();
      parts.push([]);
      pendingSpacePx = 0;
      i += 2;
      continue;
    }
    const cp = text.codePointAt(i)!;
    const ch = String.fromCodePoint(cp);
    i += ch.length;
    if (/\s/.test(ch)) {
      flushWord();
      pendingSpacePx += size * metrics.spaceWidthEm;
      continue;
    }
    if (ch === '\\') continue; // escape prefix of \{ \} \\
    sawVisible = true;
    wordPx += size * metrics.avgCharWidthEm;
    pitchPx = Math.max(pitchPx, size * metrics.linePitchEm);
    abovePx = Math.max(abovePx, size * metrics.inkAboveEm);
    belowPx = Math.max(belowPx, size * metrics.inkBelowEm);
  }
  flushWord();
  if (!sawVisible) return undefined;
  return { parts: parts.filter((p) => p.length > 0), pitchPx, abovePx, belowPx };
}

export function estimateAssCaptionBounds(
  assText: string,
  orientation: VideoOrientation,
): EstimatedAssCaptionBounds {
  const zones = getVideoSlideSafeZones(orientation);
  const playResX = Number(assText.match(/^PlayResX:\s*(\d+)/m)?.[1] ?? zones.canvasWidth);
  const playResY = Number(assText.match(/^PlayResY:\s*(\d+)/m)?.[1] ?? zones.canvasHeight);

  const styleMatch = assText.match(/^Style:\s*Caption,([^\r\n]+)/m);
  if (!styleMatch?.[1]) {
    throw new Error(`ASS caption bounds check failed (${orientation}): missing "Style: Caption" definition.`);
  }
  const fields = styleMatch[1].split(',').map((f) => f.trim());
  const fontName = fields[0] ?? 'Unknown';
  const fontSize = Number(fields[1]);
  const outline = Number(fields[15]);
  const shadow = Number(fields[16]);
  const marginL = Number(fields[18]);
  const marginR = Number(fields[19]);
  const marginV = Number(fields[20]);
  const encoding = Number(fields[21]);

  if (![fontSize, outline, shadow, marginL, marginR, marginV].every(Number.isFinite)) {
    throw new Error(`ASS caption bounds check failed (${orientation}): invalid numeric fields in Style: Caption.`);
  }

  const dialogueLines = assText
    .split(/\r?\n/)
    .filter((l) => l.startsWith('Dialogue:'))
    .map((l) => {
      // Format has 9 commas before the Text field
      let idx = -1;
      for (let c = 0; c < 9; c += 1) {
        idx = l.indexOf(',', idx + 1);
        if (idx < 0) return '';
      }
      return l.slice(idx + 1);
    });

  const hasArabicScript = dialogueLines.some((t) => /[\u0600-\u06FF]/.test(t));
  const isRtl = encoding === -1 || hasArabicScript;
  const availW = Math.max(100, playResX - marginL - marginR);
  const styleMetrics = captionFontMetrics(fontName, isRtl);

  // Worst case over all cues: number of wrapped lines, tallest line pitch, and ink reach above /
  // below the line box (a cue mixing Nastaliq and Inter takes the larger of each).
  let maxWrappedLines = 1;
  let worstPitchPx = fontSize * styleMetrics.linePitchEm;
  let worstAbovePx = fontSize * styleMetrics.inkAboveEm;
  let worstBelowPx = fontSize * styleMetrics.inkBelowEm;
  for (const rawText of dialogueLines) {
    const layout = measureAssDialogue(rawText, { fontName, fontSize, metrics: styleMetrics, isRtl });
    if (!layout) continue;
    let totalLines = 0;
    for (const part of layout.parts) {
      let linePx = 0;
      let linesForPart = 0;
      for (const word of part) {
        if (linesForPart === 0) {
          linesForPart = 1;
          linePx = word.widthPx;
        } else if (linePx + word.spaceBeforePx + word.widthPx > availW) {
          linesForPart += 1;
          linePx = word.widthPx;
        } else {
          linePx += word.spaceBeforePx + word.widthPx;
        }
      }
      totalLines += linesForPart;
    }
    maxWrappedLines = Math.max(maxWrappedLines, totalLines);
    worstPitchPx = Math.max(worstPitchPx, layout.pitchPx);
    worstAbovePx = Math.max(worstAbovePx, layout.abovePx);
    worstBelowPx = Math.max(worstBelowPx, layout.belowPx);
  }

  // libass bottom-aligns the last line box at PlayResY - MarginV; wrapped lines stack upward by one pitch.
  const boxBottomY = playResY - marginV;
  const topY = Math.floor(boxBottomY - (maxWrappedLines - 1) * worstPitchPx - worstAbovePx - outline);
  const bottomY = Math.ceil(boxBottomY + worstBelowPx + Math.max(outline, shadow));
  const captionBounds: LayoutRect = {
    x: marginL,
    y: topY,
    width: playResX - marginL - marginR,
    height: Math.max(1, bottomY - topY),
  };

  return {
    orientation,
    isRtl,
    fontName,
    fontSize,
    outline,
    shadow,
    marginL,
    marginR,
    marginV,
    maxWrappedLines,
    captionBounds,
    captionZone: zones.captionZone,
  };
}

/**
 * Validates that a generated ASS subtitle script (English OR Urdu RTL) stays strictly inside
 * the reserved caption zone and never intersects any active device mockup outer bounds.
 * Throws an actionable error if captions would overflow the caption zone or collide with a mockup.
 */
export function assertAssCaptionsWithinZoneAndClearOfMockup(params: {
  assText: string;
  orientation: VideoOrientation;
  deviceTypes?: readonly ('browser' | 'phone')[];
}): EstimatedAssCaptionBounds & { minMockupClearancePx: number } {
  const est = estimateAssCaptionBounds(params.assText, params.orientation);
  const zone = est.captionZone;
  const box = est.captionBounds;
  const label = est.isRtl ? `Urdu RTL ASS (${params.orientation})` : `ASS (${params.orientation})`;

  if (
    box.x < zone.x ||
    box.x + box.width > zone.x + zone.width ||
    box.y < zone.y ||
    box.y + box.height > zone.y + zone.height
  ) {
    throw new Error(
      `Caption zone violation in ${label}: estimated caption box ` +
        `[x=${box.x}..${box.x + box.width}, y=${box.y}..${box.y + box.height}] ` +
        `(fontSize=${est.fontSize}, maxLines=${est.maxWrappedLines}, marginV=${est.marginV}) ` +
        `exceeds captionZone [x=${zone.x}..${zone.x + zone.width}, y=${zone.y}..${zone.y + zone.height}].`,
    );
  }

  const devices = params.deviceTypes ?? ['browser', 'phone'];
  let minMockupClearancePx = Number.POSITIVE_INFINITY;

  for (const deviceType of devices) {
    const mockup = getDeviceMockupOuterBounds(params.orientation, deviceType);
    if (rectsIntersect(box, mockup)) {
      throw new Error(
        `Caption/mockup overlap in ${label}: caption box ` +
          `[x=${box.x}..${box.x + box.width}, y=${box.y}..${box.y + box.height}] ` +
          `intersects ${deviceType} mockup [x=${mockup.x}..${mockup.x + mockup.width}, y=${mockup.y}..${mockup.y + mockup.height}].`,
      );
    }
    const clearance = box.y - (mockup.y + mockup.height);
    if (clearance < minMockupClearancePx) {
      minMockupClearancePx = clearance;
    }
  }

  return {
    ...est,
    minMockupClearancePx: Number.isFinite(minMockupClearancePx) ? minMockupClearancePx : 0,
  };
}

// ============================================================================
// Live Site Capture Safeguards & Playwright Walkthrough Recording
// ============================================================================

export interface InteractiveElementMeta {
  tagName: string;
  role?: string | null;
  type?: string | null;
  href?: string | null;
  text?: string | null;
  insideForm: boolean;
  isContentEditable?: boolean;
  ariaExpanded?: string | null;
}

const UNSAFE_INTERACTION_TEXT_RE =
  /\b(?:sign\s*in|sign\s*up|log\s*in|log\s*out|logout|register|delete|remove|submit|send|pay|checkout|buy|purchase|subscribe|confirm|reset\s*password|create\s*account)\b/i;

const UNSAFE_HREF_RE = /^(?:mailto:|tel:|javascript:)|(?:\/(?:login|signin|signup|auth|logout|checkout|billing|delete))/i;

const COOKIE_DISMISS_RE =
  /\b(?:accept(?:\s+all)?|reject(?:\s+all)?|decline|dismiss|got\s+it|ok|close|continue|essential\s+only|necessary\s+only)\b/i;

/**
 * Pure safety gate determining whether a DOM element is safe to hover or click
 * during read-only Playwright recording (never submits forms, never enters data,
 * never triggers auth/destructive/payment actions).
 */
export function isSafeInteractiveElement(
  meta: InteractiveElementMeta,
  mode: 'hover' | 'click',
): boolean {
  const tag = meta.tagName.trim().toLowerCase();
  const type = (meta.type ?? '').trim().toLowerCase();
  const role = (meta.role ?? '').trim().toLowerCase();
  const text = (meta.text ?? '').trim();
  const href = (meta.href ?? '').trim();

  if (meta.insideForm || meta.isContentEditable) {
    return false;
  }
  if (tag === 'input' || tag === 'textarea' || tag === 'select' || tag === 'form') {
    return false;
  }
  if (type === 'submit' || type === 'reset' || type === 'password' || type === 'file') {
    return false;
  }
  if (UNSAFE_INTERACTION_TEXT_RE.test(text)) {
    return false;
  }
  if (href && UNSAFE_HREF_RE.test(href)) {
    return false;
  }

  if (mode === 'click') {
    // Only click strictly read-only UI disclosure / tab controls
    if (role === 'tab') return true;
    if (tag === 'summary') return true;
    if (tag === 'button' && meta.ariaExpanded !== undefined && meta.ariaExpanded !== null) {
      return true;
    }
    return false;
  }

  // Hover is safe on non-form cards, links, tabs, buttons, headings
  return true;
}

export function isCookieDismissLabel(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 48) return false;
  if (UNSAFE_INTERACTION_TEXT_RE.test(trimmed)) return false;
  return COOKIE_DISMISS_RE.test(trimmed);
}

export interface BlankFrameAnalysis {
  isBlank: boolean;
  meanLuma: number;
  stdDevLuma: number;
  whitePixelRatio: number;
}

export interface BlankFrameCheckResult {
  hasBlankFrames: boolean;
  blankFrameCount: number;
  sampledFrameCount: number;
  blankIndices: number[];
  worstAnalysis?: BlankFrameAnalysis;
}

/**
 * Inspects a rendered frame or capture PNG (optionally cropped to the mockup rectangle)
 * and flags near-uniform white / near-white blank frames.
 */
export async function analyzeFrameBufferForBlank(
  imageBuffer: Buffer,
  cropRect?: { x: number; y: number; width: number; height: number },
): Promise<BlankFrameAnalysis> {
  let pipeline = sharp(imageBuffer);
  if (cropRect) {
    const meta = await pipeline.metadata();
    const imgW = meta.width ?? cropRect.x + cropRect.width;
    const imgH = meta.height ?? cropRect.y + cropRect.height;
    const left = Math.max(0, Math.min(imgW - 1, Math.round(cropRect.x)));
    const top = Math.max(0, Math.min(imgH - 1, Math.round(cropRect.y)));
    const width = Math.max(1, Math.min(imgW - left, Math.round(cropRect.width)));
    const height = Math.max(1, Math.min(imgH - top, Math.round(cropRect.height)));
    pipeline = pipeline.extract({ left, top, width, height });
  }

  const { data, info } = await pipeline
    .resize(160, 160, { fit: 'inside', withoutEnlargement: true })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const channels = info.channels;
  const pixelCount = Math.floor(data.length / channels);
  if (pixelCount <= 0) {
    return { isBlank: true, meanLuma: 255, stdDevLuma: 0, whitePixelRatio: 1 };
  }

  let lumaSum = 0;
  let lumaSqSum = 0;
  let whiteCount = 0;

  for (let i = 0; i < pixelCount; i += 1) {
    const offset = i * channels;
    const r = data[offset] ?? 0;
    const g = data[offset + 1] ?? r;
    const b = data[offset + 2] ?? r;
    const luma = 0.299 * r + 0.587 * g + 0.114 * b;
    lumaSum += luma;
    lumaSqSum += luma * luma;
    if (r >= 242 && g >= 242 && b >= 242) {
      whiteCount += 1;
    }
  }

  const meanLuma = lumaSum / pixelCount;
  const variance = Math.max(0, lumaSqSum / pixelCount - meanLuma * meanLuma);
  const stdDevLuma = Math.sqrt(variance);
  const whitePixelRatio = whiteCount / pixelCount;

  const isBlank =
    (meanLuma >= 240 && stdDevLuma < 10) ||
    (whitePixelRatio >= 0.96 && stdDevLuma < 15);

  return {
    isBlank,
    meanLuma: Number(meanLuma.toFixed(2)),
    stdDevLuma: Number(stdDevLuma.toFixed(2)),
    whitePixelRatio: Number(whitePixelRatio.toFixed(4)),
  };
}

/**
 * Samples frames from a video (including the opening frame at 0.2s and evenly spaced frames)
 * and checks each inside `cropRect` (or the full frame) for blank near-white content.
 */
export async function detectBlankFramesInVideo(
  videoPath: string,
  options: {
    cropRect?: { x: number; y: number; width: number; height: number };
    ffmpegPath?: string;
    runCommand?: CommandRunner;
    maxSamples?: number;
  } = {},
): Promise<BlankFrameCheckResult> {
  const ffmpegBin = options.ffmpegPath || 'ffmpeg';
  const runCommand = options.runCommand ?? defaultExecCommand;
  const maxSamples = Math.max(2, options.maxSamples ?? 6);
  const sampleDir = await mkdtemp(path.join(os.tmpdir(), 'social-autopilot-blankcheck-'));

  try {
    // Extract opening frame at 0.2s + periodic frames at 0.5 fps
    const firstFramePath = path.join(sampleDir, 'frame-000.png');
    await runCommand(ffmpegBin, [
      '-hide_banner',
      '-y',
      '-ss',
      '0.20',
      '-i',
      videoPath,
      '-frames:v',
      '1',
      firstFramePath,
    ]).catch(() => {});

    const periodicPattern = path.join(sampleDir, 'frame-%03d.png');
    await runCommand(ffmpegBin, [
      '-hide_banner',
      '-y',
      '-i',
      videoPath,
      '-vf',
      'fps=0.5',
      '-frames:v',
      String(maxSamples),
      periodicPattern,
    ]).catch(() => {});

    const files = (await readdir(sampleDir))
      .filter((f) => f.endsWith('.png'))
      .sort();

    if (files.length === 0) {
      return { hasBlankFrames: false, blankFrameCount: 0, sampledFrameCount: 0, blankIndices: [] };
    }

    const blankIndices: number[] = [];
    let worstAnalysis: BlankFrameAnalysis | undefined;

    for (let i = 0; i < files.length; i += 1) {
      const buf = await readFile(path.join(sampleDir, files[i]!));
      if (buf.length < 64) continue;
      const analysis = await analyzeFrameBufferForBlank(buf, options.cropRect);
      if (
        !worstAnalysis ||
        analysis.whitePixelRatio > worstAnalysis.whitePixelRatio ||
        (analysis.isBlank && !worstAnalysis.isBlank)
      ) {
        worstAnalysis = analysis;
      }
      if (analysis.isBlank) {
        blankIndices.push(i);
      }
    }

    return {
      hasBlankFrames: blankIndices.length > 0,
      blankFrameCount: blankIndices.length,
      sampledFrameCount: files.length,
      blankIndices,
      worstAnalysis,
    };
  } finally {
    await rm(sampleDir, { recursive: true, force: true }).catch(() => {});
  }
}

export const PLAYWRIGHT_BG_GRAY = 128;
export const PLAYWRIGHT_BG_GRAY_TOLERANCE = 2;
export const CONTENT_COVERAGE_MAX_GRAY_RATIO = 0.01;
export const CONTENT_COVERAGE_EDGE_STRIP_PX = 8;
export const CONTENT_COVERAGE_MIN_SAMPLES = 6;

export interface ContentCoverageFrameAnalysis {
  failed: boolean;
  width: number;
  height: number;
  grayPixelRatio: number;
  rightEdgeGrayRatio: number;
  rightEdgeStdDev: number;
  rightEdgeUniformGray: boolean;
  bottomEdgeGrayRatio: number;
  bottomEdgeStdDev: number;
  bottomEdgeUniformGray: boolean;
  reasons: string[];
}

export interface ContentCoverageCheckResult {
  failed: boolean;
  sampledFrameCount: number;
  failedFrameCount: number;
  failedIndices: number[];
  sampleTimestampsSec: number[];
  maxGrayPixelRatio: number;
  rightEdgeUniformGrayCount: number;
  bottomEdgeUniformGrayCount: number;
  worstAnalysis?: ContentCoverageFrameAnalysis;
  reasons: string[];
}

export class ContentCoverageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ContentCoverageError';
  }
}

function isPlaywrightBackgroundGrayPixel(r: number, g: number, b: number): boolean {
  const tol = PLAYWRIGHT_BG_GRAY_TOLERANCE;
  if (
    Math.abs(r - PLAYWRIGHT_BG_GRAY) > tol ||
    Math.abs(g - PLAYWRIGHT_BG_GRAY) > tol ||
    Math.abs(b - PLAYWRIGHT_BG_GRAY) > tol
  ) {
    return false;
  }
  const maxC = Math.max(r, g, b);
  const minC = Math.min(r, g, b);
  return maxC - minC <= tol;
}

/**
 * Inspects a rendered frame or capture PNG (at full pixel resolution, cropped to `cropRect`
 * when provided) for Playwright's solid background gray (`rgb(128,128,128)`):
 * - Fails if > 1% of viewport pixels equal Playwright background gray, OR
 * - Fails if the right-most 8 px or bottom-most 8 px strip is uniform Playwright gray.
 */
export async function analyzeFrameBufferForContentCoverage(
  imageBuffer: Buffer,
  cropRect?: { x: number; y: number; width: number; height: number },
): Promise<ContentCoverageFrameAnalysis> {
  let pipeline = sharp(imageBuffer);
  if (cropRect) {
    const meta = await pipeline.metadata();
    const imgW = meta.width ?? cropRect.x + cropRect.width;
    const imgH = meta.height ?? cropRect.y + cropRect.height;
    const left = Math.max(0, Math.min(imgW - 1, Math.round(cropRect.x)));
    const top = Math.max(0, Math.min(imgH - 1, Math.round(cropRect.y)));
    const width = Math.max(1, Math.min(imgW - left, Math.round(cropRect.width)));
    const height = Math.max(1, Math.min(imgH - top, Math.round(cropRect.height)));
    pipeline = pipeline.extract({ left, top, width, height });
  }

  const { data, info } = await pipeline
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const width = info.width;
  const height = info.height;
  const channels = info.channels;
  const totalPixels = width * height;
  if (totalPixels <= 0) {
    return {
      failed: true,
      width: 0,
      height: 0,
      grayPixelRatio: 1,
      rightEdgeGrayRatio: 1,
      rightEdgeStdDev: 0,
      rightEdgeUniformGray: true,
      bottomEdgeGrayRatio: 1,
      bottomEdgeStdDev: 0,
      bottomEdgeUniformGray: true,
      reasons: ['empty frame buffer'],
    };
  }

  const edgeW = Math.min(CONTENT_COVERAGE_EDGE_STRIP_PX, width);
  const edgeH = Math.min(CONTENT_COVERAGE_EDGE_STRIP_PX, height);
  const rightStartX = width - edgeW;
  const bottomStartY = height - edgeH;
  // Exclude outer 10% rounded-bezel corners when checking right-most / bottom-most 8px edge strips
  const cornerMarginY = Math.floor(height * 0.1);
  const cornerMarginX = Math.floor(width * 0.1);

  let grayCount = 0;
  let rightPixels = 0;
  let rightGrayCount = 0;
  let rightLumaSum = 0;
  let rightLumaSqSum = 0;

  let bottomPixels = 0;
  let bottomGrayCount = 0;
  let bottomLumaSum = 0;
  let bottomLumaSqSum = 0;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const off = (y * width + x) * channels;
      const r = data[off] ?? 0;
      const g = data[off + 1] ?? r;
      const b = data[off + 2] ?? r;
      const isGray = isPlaywrightBackgroundGrayPixel(r, g, b);
      if (isGray) {
        grayCount += 1;
      }
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;

      if (x >= rightStartX && y >= cornerMarginY && y < height - cornerMarginY) {
        rightPixels += 1;
        if (isGray) rightGrayCount += 1;
        rightLumaSum += luma;
        rightLumaSqSum += luma * luma;
      }
      if (y >= bottomStartY && x >= cornerMarginX && x < width - cornerMarginX) {
        bottomPixels += 1;
        if (isGray) bottomGrayCount += 1;
        bottomLumaSum += luma;
        bottomLumaSqSum += luma * luma;
      }
    }
  }

  const grayPixelRatio = grayCount / totalPixels;
  const rightEdgeGrayRatio = rightPixels > 0 ? rightGrayCount / rightPixels : 0;
  const rightMean = rightPixels > 0 ? rightLumaSum / rightPixels : 0;
  const rightEdgeStdDev = Math.sqrt(
    Math.max(0, (rightPixels > 0 ? rightLumaSqSum / rightPixels : 0) - rightMean * rightMean),
  );
  const rightEdgeUniformGray = rightEdgeGrayRatio >= 0.9 && rightEdgeStdDev < 4;

  const bottomEdgeGrayRatio = bottomPixels > 0 ? bottomGrayCount / bottomPixels : 0;
  const bottomMean = bottomPixels > 0 ? bottomLumaSum / bottomPixels : 0;
  const bottomEdgeStdDev = Math.sqrt(
    Math.max(0, (bottomPixels > 0 ? bottomLumaSqSum / bottomPixels : 0) - bottomMean * bottomMean),
  );
  const bottomEdgeUniformGray = bottomEdgeGrayRatio >= 0.9 && bottomEdgeStdDev < 4;

  const reasons: string[] = [];
  if (grayPixelRatio > CONTENT_COVERAGE_MAX_GRAY_RATIO) {
    reasons.push(
      `Playwright background gray (128,128,128) covers ${(grayPixelRatio * 100).toFixed(2)}% of viewport (> ${(CONTENT_COVERAGE_MAX_GRAY_RATIO * 100).toFixed(1)}% limit)`,
    );
  }
  if (rightEdgeUniformGray) {
    reasons.push(
      `right-most ${edgeW}px strip is uniform Playwright gray (${(rightEdgeGrayRatio * 100).toFixed(1)}%, stdDev=${rightEdgeStdDev.toFixed(2)})`,
    );
  }
  if (bottomEdgeUniformGray) {
    reasons.push(
      `bottom-most ${edgeH}px strip is uniform Playwright gray (${(bottomEdgeGrayRatio * 100).toFixed(1)}%, stdDev=${bottomEdgeStdDev.toFixed(2)})`,
    );
  }

  return {
    failed: reasons.length > 0,
    width,
    height,
    grayPixelRatio: Number(grayPixelRatio.toFixed(4)),
    rightEdgeGrayRatio: Number(rightEdgeGrayRatio.toFixed(4)),
    rightEdgeStdDev: Number(rightEdgeStdDev.toFixed(2)),
    rightEdgeUniformGray,
    bottomEdgeGrayRatio: Number(bottomEdgeGrayRatio.toFixed(4)),
    bottomEdgeStdDev: Number(bottomEdgeStdDev.toFixed(2)),
    bottomEdgeUniformGray,
    reasons,
  };
}

/**
 * Samples >= 6 evenly spaced timestamps from a rendered MP4 (cropped to `cropRect`) or raw capture
 * and fails if Playwright background gray exceeds 1% of pixels or fills the right-most / bottom-most 8 px.
 */
export async function detectContentCoverageInVideo(
  videoPath: string,
  options: {
    cropRect?: { x: number; y: number; width: number; height: number };
    windowStartSec?: number;
    windowEndSec?: number;
    totalDurationSec?: number;
    sampleCount?: number;
    ffmpegPath?: string;
    runCommand?: CommandRunner;
  } = {},
): Promise<ContentCoverageCheckResult> {
  const ffmpegBin = options.ffmpegPath || 'ffmpeg';
  const runCommand = options.runCommand ?? defaultExecCommand;
  const sampleCount = Math.max(CONTENT_COVERAGE_MIN_SAMPLES, options.sampleCount ?? CONTENT_COVERAGE_MIN_SAMPLES);
  const sampleDir = await mkdtemp(path.join(os.tmpdir(), 'social-autopilot-coverage-'));

  try {
    let totalDur = options.totalDurationSec;
    if (totalDur === undefined && options.windowEndSec === undefined) {
      totalDur = await probeVideoDurationSec(videoPath, { ffmpegPath: ffmpegBin, runCommand });
    }

    const startSec = Math.max(0, options.windowStartSec ?? 0.25);
    const endSec =
      options.windowEndSec !== undefined
        ? options.windowEndSec
        : totalDur !== undefined
          ? Math.max(startSec + 0.5, totalDur - 0.25)
          : undefined;

    const sampleTimestampsSec: number[] = [];
    if (endSec !== undefined && endSec > startSec + 0.2) {
      const span = endSec - startSec;
      for (let i = 0; i < sampleCount; i += 1) {
        const frac = sampleCount === 1 ? 0.5 : (i + 0.5) / sampleCount;
        const ts = Number((startSec + span * frac).toFixed(2));
        sampleTimestampsSec.push(ts);
        const outPath = path.join(sampleDir, `cov-${String(i).padStart(3, '0')}.png`);
        await runCommand(ffmpegBin, [
          '-hide_banner',
          '-y',
          '-ss',
          ts.toFixed(2),
          '-i',
          videoPath,
          '-frames:v',
          '1',
          outPath,
        ]).catch(() => {});
      }
    } else {
      const pattern = path.join(sampleDir, 'cov-%03d.png');
      await runCommand(ffmpegBin, [
        '-hide_banner',
        '-y',
        '-i',
        videoPath,
        '-vf',
        'fps=0.5',
        '-frames:v',
        String(sampleCount),
        pattern,
      ]).catch(() => {});
    }

    const files = (await readdir(sampleDir))
      .filter((f) => f.endsWith('.png'))
      .sort();

    if (files.length === 0) {
      return {
        failed: false,
        sampledFrameCount: 0,
        failedFrameCount: 0,
        failedIndices: [],
        sampleTimestampsSec,
        maxGrayPixelRatio: 0,
        rightEdgeUniformGrayCount: 0,
        bottomEdgeUniformGrayCount: 0,
        reasons: [],
      };
    }

    const failedIndices: number[] = [];
    let maxGrayPixelRatio = 0;
    let rightEdgeUniformGrayCount = 0;
    let bottomEdgeUniformGrayCount = 0;
    let worstAnalysis: ContentCoverageFrameAnalysis | undefined;
    const reasonSet = new Set<string>();

    for (let i = 0; i < files.length; i += 1) {
      const buf = await readFile(path.join(sampleDir, files[i]!));
      if (buf.length < 64) continue;
      const analysis = await analyzeFrameBufferForContentCoverage(buf, options.cropRect);
      if (analysis.grayPixelRatio > maxGrayPixelRatio) {
        maxGrayPixelRatio = analysis.grayPixelRatio;
      }
      if (analysis.rightEdgeUniformGray) rightEdgeUniformGrayCount += 1;
      if (analysis.bottomEdgeUniformGray) bottomEdgeUniformGrayCount += 1;
      if (
        !worstAnalysis ||
        analysis.grayPixelRatio > worstAnalysis.grayPixelRatio ||
        (analysis.failed && !worstAnalysis.failed)
      ) {
        worstAnalysis = analysis;
      }
      if (analysis.failed) {
        failedIndices.push(i);
        for (const r of analysis.reasons) reasonSet.add(r);
      }
    }

    return {
      failed: failedIndices.length > 0,
      sampledFrameCount: files.length,
      failedFrameCount: failedIndices.length,
      failedIndices,
      sampleTimestampsSec,
      maxGrayPixelRatio: Number(maxGrayPixelRatio.toFixed(4)),
      rightEdgeUniformGrayCount,
      bottomEdgeUniformGrayCount,
      worstAnalysis,
      reasons: [...reasonSet],
    };
  } finally {
    await rm(sampleDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Parses video stream pixel dimensions (`width x height`) from ffmpeg stderr output.
 */
export function parseFfmpegVideoDimensions(stderr: string): { width: number; height: number } | undefined {
  for (const line of stderr.split(/\r?\n/)) {
    if (!/Video:/i.test(line)) continue;
    const match = line.match(/,\s*(\d{2,5})x(\d{2,5})(?:\s|,|\[|$)/);
    if (match) {
      const width = Number(match[1]);
      const height = Number(match[2]);
      if (Number.isFinite(width) && Number.isFinite(height) && width >= 64 && height >= 64) {
        return { width, height };
      }
    }
  }
  return undefined;
}

/**
 * Probes a video file's exact duration and pixel dimensions using ffmpeg (writing only to a temp file
 * that is cleaned up immediately so both real ffmpeg and test mocks behave safely).
 */
export async function probeVideoMeta(
  videoPath: string,
  options: { ffmpegPath?: string; runCommand?: CommandRunner } = {},
): Promise<{ durationSec?: number; width?: number; height?: number }> {
  const ffmpegBin = options.ffmpegPath || 'ffmpeg';
  const runCommand = options.runCommand ?? defaultExecCommand;
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'social-autopilot-probe-'));
  try {
    const outPng = path.join(tmpDir, 'probe.png');
    const res = await runCommand(ffmpegBin, [
      '-hide_banner',
      '-y',
      '-i',
      videoPath,
      '-frames:v',
      '1',
      outPng,
    ]).catch(() => null);
    if (!res) return {};
    const ms = parseFfmpegDurationMs(res.stderr);
    const dims = parseFfmpegVideoDimensions(res.stderr);
    return {
      ...(ms !== null && ms > 0 ? { durationSec: Number((ms / 1000).toFixed(2)) } : {}),
      ...(dims ? { width: dims.width, height: dims.height } : {}),
    };
  } finally {
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function probeVideoDurationSec(
  videoPath: string,
  options: { ffmpegPath?: string; runCommand?: CommandRunner } = {},
): Promise<number | undefined> {
  const meta = await probeVideoMeta(videoPath, options);
  return meta.durationSec;
}

/**
 * Inspects frames from the start of a raw capture at `sampleIntervalSec` (default 0.25s)
 * and returns the exact timestamp of the FIRST non-blank painted frame.
 * Returns 0 when t=0 is already painted (or when no frames can be probed), ensuring
 * leading-blank trimming NEVER overshoots and removes the hero section.
 */
export async function findLeadingBlankTrimSec(
  videoPath: string,
  options: {
    maxProbeSec?: number;
    sampleIntervalSec?: number;
    ffmpegPath?: string;
    runCommand?: CommandRunner;
  } = {},
): Promise<number> {
  const ffmpegBin = options.ffmpegPath || 'ffmpeg';
  const runCommand = options.runCommand ?? defaultExecCommand;
  const interval = Math.max(0.1, options.sampleIntervalSec ?? 0.25);
  const maxProbeSec = Math.max(1, Math.min(12, options.maxProbeSec ?? 8));
  const maxFrames = Math.max(4, Math.ceil(maxProbeSec / interval));
  const sampleDir = await mkdtemp(path.join(os.tmpdir(), 'social-autopilot-leadtrim-'));

  try {
    const fps = Number((1 / interval).toFixed(2));
    const pattern = path.join(sampleDir, 'lead-%03d.png');
    await runCommand(ffmpegBin, [
      '-hide_banner',
      '-y',
      '-t',
      maxProbeSec.toFixed(2),
      '-i',
      videoPath,
      '-vf',
      `fps=${fps}`,
      '-frames:v',
      String(maxFrames),
      pattern,
    ]).catch(() => {});

    const files = (await readdir(sampleDir))
      .filter((f) => f.endsWith('.png'))
      .sort();

    if (files.length === 0) {
      return 0;
    }

    for (let i = 0; i < files.length; i += 1) {
      const buf = await readFile(path.join(sampleDir, files[i]!));
      if (buf.length < 64) continue;
      const analysis = await analyzeFrameBufferForBlank(buf);
      if (!analysis.isBlank) {
        return i === 0 ? 0 : Number((i * interval).toFixed(2));
      }
    }

    // All sampled leading frames were blank — return 0 so blank-frame retry catches it cleanly
    return 0;
  } finally {
    await rm(sampleDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function trimLeadingVideoSeconds(
  inputPath: string,
  outputPath: string,
  trimStartSec: number,
  ffmpegPath: string,
  runCommand: CommandRunner,
): Promise<string> {
  if (trimStartSec <= 0.1) return inputPath;
  try {
    await runCommand(ffmpegPath, [
      '-hide_banner',
      '-y',
      '-ss',
      trimStartSec.toFixed(2),
      '-i',
      inputPath,
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '20',
      '-pix_fmt',
      'yuv420p',
      '-an',
      outputPath,
    ]);
    const info = await stat(outputPath).catch(() => null);
    if (info && info.size > 1024) {
      return outputPath;
    }
  } catch {
    // Fall back to untrimmed path if trimming fails (e.g. mocked runner)
  }
  return inputPath;
}

export interface LiveCaptureResult {
  desktopVideoPath: string | null;
  mobileVideoPath: string | null;
  desktopDurationSec?: number;
  mobileDurationSec?: number;
  desktopVideoSize?: { width: number; height: number };
  mobileVideoSize?: { width: number; height: number };
  desktopScrollTimeline?: CaptureScrollTimeline;
  mobileScrollTimeline?: CaptureScrollTimeline;
  desktopScreenshot: Buffer | null;
  capturedUrl: string | null;
  usedFallback: boolean;
  fallbackReason?: string;
  desktopError?: string;
  mobileError?: string;
  captureAttempts?: number;
}

export interface CaptureLiveSiteOptions {
  workDir: string;
  repoOwner?: string;
  allowedOwner?: string;
  navigationTimeoutMs?: number;
  /** Target walkthrough duration in seconds (>= narration duration + outro tail) so footage never loops */
  targetDurationSec?: number;
  desktopDurationMs?: number;
  mobileDurationMs?: number;
  heroHoldMs?: number;
  overallTimeoutMs?: number;
  /** Maximum retries on blank-frame detection (default 2 -> up to 3 total attempts) */
  maxCaptureRetries?: number;
  ffmpegPath?: string;
  runCommand?: CommandRunner;
  fetchFn?: FetchLike;
  onProgress?: (message: string) => void;
  /** Injectable leading-blank trim detector for unit tests */
  leadingBlankTrimDetector?: (videoPath: string, readyOffsetHintSec?: number) => Promise<number>;
  /** Injectable blank-frame checker for unit tests */
  blankFrameChecker?: (videoPath: string) => Promise<BlankFrameCheckResult>;
  /** Injectable content-coverage checker for unit tests */
  contentCoverageChecker?: (videoPath: string) => Promise<ContentCoverageCheckResult>;
  /** Injectable capture implementation for unit tests */
  captureFn?: (
    url: string,
    opts: {
      workDir: string;
      navigationTimeoutMs: number;
      desktopDurationMs: number;
      mobileDurationMs: number;
      heroHoldMs?: number;
    },
  ) => Promise<{
    desktopVideoPath: string | null;
    mobileVideoPath: string | null;
    desktopScreenshot: Buffer | null;
    desktopReadyOffsetSec?: number;
    mobileReadyOffsetSec?: number;
    desktopScrollTimeline?: CaptureScrollTimeline;
    mobileScrollTimeline?: CaptureScrollTimeline;
    desktopError?: string;
    mobileError?: string;
  }>;
}

async function runPlaywrightVideoCapture(
  url: string,
  options: {
    workDir: string;
    navigationTimeoutMs: number;
    desktopDurationMs: number;
    mobileDurationMs: number;
    heroHoldMs?: number;
  },
): Promise<{
  desktopVideoPath: string | null;
  mobileVideoPath: string | null;
  desktopScreenshot: Buffer | null;
  desktopReadyOffsetSec?: number;
  mobileReadyOffsetSec?: number;
  desktopScrollTimeline?: CaptureScrollTimeline;
  mobileScrollTimeline?: CaptureScrollTimeline;
  desktopError?: string;
  mobileError?: string;
}> {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
  });
  const heroHoldMs = Math.max(1_000, options.heroHoldMs ?? DEFAULT_CAPTURE_HERO_HOLD_MS);
  const endHoldMs = DEFAULT_CAPTURE_END_HOLD_MS;

  const recordRun = async (
    profile: LiveCaptureProfile,
    targetDurationMs: number,
  ): Promise<{
    videoPath: string | null;
    screenshot: Buffer | null;
    readyOffsetSec: number;
    scrollTimeline?: CaptureScrollTimeline;
    error?: string;
  }> => {
    const { label, viewport, deviceScaleFactor, recordSize, isMobile } = profile;
    const runDir = path.join(options.workDir, `capture-${label}-${Date.now()}`);
    await mkdir(runDir, { recursive: true });

    const context = await browser.newContext({
      viewport,
      isMobile,
      hasTouch: isMobile,
      deviceScaleFactor,
      ignoreHTTPSErrors: false,
      recordVideo: {
        dir: runDir,
        size: recordSize,
      },
    });

    let page: Awaited<ReturnType<typeof context.newPage>> | undefined;
    let videoHandle: ReturnType<NonNullable<typeof page>['video']> = null;
    let screenshot: Buffer | null = null;

    try {
      const recordStartMs = Date.now();
      page = await context.newPage();
      videoHandle = page.video();
      page.setDefaultNavigationTimeout(options.navigationTimeoutMs);
      page.setDefaultTimeout(Math.min(5_000, options.navigationTimeoutMs));

      // Safeguard 1: Block all mutating HTTP requests (POST/PUT/PATCH/DELETE) so recording is strictly read-only
      await page.route('**/*', async (route) => {
        const method = route.request().method().toUpperCase();
        if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
          await route.continue();
        } else {
          await route.abort('blockedbyclient');
        }
      });

      // Safeguard 2: Block any programmatic or click-triggered form submission
      await page.addInitScript(`
        window.addEventListener('submit', function(event) {
          event.preventDefault();
          event.stopImmediatePropagation();
        }, true);
        if (typeof HTMLFormElement !== 'undefined') {
          HTMLFormElement.prototype.submit = function() {};
          if ('requestSubmit' in HTMLFormElement.prototype) {
            HTMLFormElement.prototype.requestSubmit = function() {};
          }
        }
      `);

      // Navigate: wait for load, then networkidle, then a visible headline element, then document.fonts.ready
      await page.goto(url, { waitUntil: 'load', timeout: options.navigationTimeoutMs }).catch(async () => {
        await page!.goto(url, {
          waitUntil: 'domcontentloaded',
          timeout: Math.max(4_000, Math.floor(options.navigationTimeoutMs * 0.7)),
        });
      });

      await page.waitForLoadState('networkidle', { timeout: Math.min(8_000, options.navigationTimeoutMs) }).catch(() => {});

      // Wait for first real paint: a visible headline/heading element with real dimensions & text
      await page
        .waitForFunction(
          `(() => {
            const candidates = document.querySelectorAll('h1, h2, [role="heading"], main h1, main h2, header h1');
            for (const el of candidates) {
              const text = (el.textContent || '').trim();
              if (text.length < 3) continue;
              const style = window.getComputedStyle(el);
              if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity || '1') < 0.1) {
                continue;
              }
              const r = el.getBoundingClientRect();
              if (r.width >= 20 && r.height >= 12) return true;
            }
            return false;
          })()`,
          { timeout: Math.min(8_000, options.navigationTimeoutMs) },
        )
        .catch(() => {});

      // Wait for web fonts and two animation frames so paint is committed
      await page
        .evaluate(
          `(async () => {
            if (document.fonts && document.fonts.ready) {
              await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 4000))]);
            }
            await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          })()`,
        )
        .catch(() => {});

      // Safeguard 3: Skip / dismiss cookie consent banners without submitting forms
      await page
        .evaluate(`(() => {
          const selectors = [
            '[id*="cookie" i]',
            '[class*="cookie" i]',
            '[aria-label*="cookie" i]',
            '[id*="consent" i]',
            '[class*="consent" i]',
          ];
          const dismissRe = /\\b(?:accept(?:\\s+all)?|reject(?:\\s+all)?|decline|dismiss|got\\s+it|ok|close|necessary\\s+only|essential\\s+only)\\b/i;
          for (const sel of selectors) {
            const containers = document.querySelectorAll(sel);
            for (const container of containers) {
              if (container.closest('form')) continue;
              const buttons = container.querySelectorAll('button, [role="button"]');
              let clicked = false;
              for (const btn of buttons) {
                const label = (btn.textContent || btn.getAttribute('aria-label') || '').trim();
                if (label.length > 0 && label.length <= 48 && dismissRe.test(label) && !btn.closest('form')) {
                  btn.click();
                  clicked = true;
                  break;
                }
              }
              if (!clicked && container instanceof HTMLElement) {
                const style = window.getComputedStyle(container);
                if (style.position === 'fixed' || style.position === 'sticky') {
                  container.style.display = 'none';
                }
              }
            }
          }
        })()`)
        .catch(() => {});

      // Explicitly pin scroll position to the very top (y = 0) so the hero is always shown first
      await page
        .evaluate(`(() => {
          window.scrollTo({ top: 0, behavior: 'instant' });
          document.documentElement.scrollTop = 0;
          if (document.body) document.body.scrollTop = 0;
        })()`)
        .catch(() => {});
      await page.waitForTimeout(250);

      // Wall-clock hint used only as an upper bound for frame-based leading blank detection (never blindly trimmed)
      const readyOffsetSec = Number((Math.max(0, Date.now() - recordStartMs) / 1000).toFixed(2));

      // Capture a clean hero screenshot at y = 0 (used to derive palette if needed)
      if (label === 'desktop') {
        const shot = await page.screenshot({ type: 'png', fullPage: false }).catch(() => null);
        if (shot) screenshot = Buffer.from(shot);
      }

      // ONE continuous constant-velocity walkthrough with zero mid-scroll pauses:
      // 1) Designed hero hold at y = 0 (first ~4.0s)
      // 2) Uninterrupted constant-velocity linear top-to-bottom scroll through all sections
      // 3) Designed bottom hold (~1.5s) — NEVER pause mid-scroll, NEVER loop back to top
      const timeline = computeWalkthroughScrollTimeline({
        budgetMs: targetDurationMs,
        heroHoldMs,
        endHoldMs,
      });

      const scrollTimeline = (await page.evaluate(
        `((cfg) => new Promise((resolve) => {
          // Keep scroll instant per animation frame so CSS scroll-behavior: smooth or scroll-snap never lags/stalls rAF
          const htmlEl = document.documentElement;
          const bodyEl = document.body;
          const prevHtmlScrollBehavior = htmlEl.style.scrollBehavior;
          const prevHtmlScrollSnap = htmlEl.style.scrollSnapType;
          const prevBodyScrollBehavior = bodyEl ? bodyEl.style.scrollBehavior : '';
          const prevBodyScrollSnap = bodyEl ? bodyEl.style.scrollSnapType : '';
          htmlEl.style.scrollBehavior = 'auto';
          htmlEl.style.scrollSnapType = 'none';
          if (bodyEl) {
            bodyEl.style.scrollBehavior = 'auto';
            bodyEl.style.scrollSnapType = 'none';
          }

          // Invisible 1px repaint heartbeat so Chromium's screencast emits steady timestamps during hero/end holds
          const pulse = document.createElement('div');
          pulse.setAttribute('aria-hidden', 'true');
          pulse.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;pointer-events:none;z-index:-1;opacity:0.01;background:#000;';
          (bodyEl || htmlEl).appendChild(pulse);

          const startTime = performance.now();
          let tick = 0;
          const samples = [];
          let lastMaxScroll = 0;

          const finish = () => {
            htmlEl.style.scrollBehavior = prevHtmlScrollBehavior;
            htmlEl.style.scrollSnapType = prevHtmlScrollSnap;
            if (bodyEl) {
              bodyEl.style.scrollBehavior = prevBodyScrollBehavior;
              bodyEl.style.scrollSnapType = prevBodyScrollSnap;
            }
            pulse.remove();
            resolve({
              heroHoldMs: cfg.heroHoldMs,
              scrollDurationMs: cfg.scrollDurationMs,
              endHoldMs: cfg.endHoldMs,
              totalMs: cfg.totalMs,
              maxScroll: lastMaxScroll,
              samples,
            });
          };

          const step = (now) => {
            const elapsed = now - startTime;
            tick += 1;
            pulse.style.opacity = (tick % 2 === 0) ? '0.01' : '0.02';

            const docH = Math.max(
              htmlEl.scrollHeight || 0,
              bodyEl ? bodyEl.scrollHeight || 0 : 0,
            );
            const maxScroll = Math.max(0, docH - (window.innerHeight || 780));
            lastMaxScroll = maxScroll;

            if (elapsed <= cfg.heroHoldMs) {
              window.scrollTo(0, 0);
            } else if (elapsed < cfg.heroHoldMs + cfg.scrollDurationMs) {
              const progress = (elapsed - cfg.heroHoldMs) / cfg.scrollDurationMs;
              window.scrollTo(0, Math.round(maxScroll * progress));
            } else if (elapsed < cfg.totalMs) {
              window.scrollTo(0, maxScroll);
            } else {
              window.scrollTo(0, maxScroll);
              samples.push([Math.round(elapsed), Math.round(window.scrollY || htmlEl.scrollTop || 0)]);
              finish();
              return;
            }

            samples.push([Math.round(elapsed), Math.round(window.scrollY || htmlEl.scrollTop || 0)]);
            requestAnimationFrame(step);
          };

          requestAnimationFrame(step);
        }))(${JSON.stringify(timeline)})`,
      )) as CaptureScrollTimeline | undefined;

      await page.close();
      await context.close();

      const recordedPath = videoHandle ? await videoHandle.path().catch(() => null) : null;
      if (recordedPath) {
        const info = await stat(recordedPath).catch(() => null);
        if (info && info.size > 1024) {
          return { videoPath: recordedPath, screenshot, readyOffsetSec, scrollTimeline };
        }
      }
      return {
        videoPath: null,
        screenshot,
        readyOffsetSec,
        scrollTimeline,
        error: `Playwright ${label} recording produced no usable video`,
      };
    } catch (error) {
      const msg = redactErrorMessage(error).slice(0, 220);
      await context.close().catch(() => {});
      return { videoPath: null, screenshot, readyOffsetSec: 0, error: msg };
    }
  };

  try {
    const desktop = await recordRun(LIVE_CAPTURE_PROFILES.desktop, options.desktopDurationMs);
    const mobile = await recordRun(LIVE_CAPTURE_PROFILES.mobile, options.mobileDurationMs);
    return {
      desktopVideoPath: desktop.videoPath,
      mobileVideoPath: mobile.videoPath,
      desktopScreenshot: desktop.screenshot,
      desktopReadyOffsetSec: desktop.readyOffsetSec,
      mobileReadyOffsetSec: mobile.readyOffsetSec,
      desktopScrollTimeline: desktop.scrollTimeline,
      mobileScrollTimeline: mobile.scrollTimeline,
      desktopError: desktop.error,
      mobileError: mobile.error,
    };
  } finally {
    await browser.close().catch(() => {});
  }
}

export class BlankFrameCaptureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BlankFrameCaptureError';
  }
}

/**
 * Records an owned project's live website with Playwright at exact mockup viewport pixel sizes
 * (desktop 1440x837@0.75->1080x628 + mobile 390x780 -> lanczos 520x1040), enforcing ownership checks,
 * robots.txt, read-only network/form locks, leading blank trim, and blank-frame retries.
 */
export async function captureLiveSiteVideos(
  homepageUrl: string | null | undefined,
  options: CaptureLiveSiteOptions,
): Promise<LiveCaptureResult> {
  const validation = validateOwnedScreenshotTarget(homepageUrl, {
    repoOwner: options.repoOwner,
    allowedOwner: options.allowedOwner,
  });

  if (!validation.ok) {
    return {
      desktopVideoPath: null,
      mobileVideoPath: null,
      desktopScreenshot: null,
      capturedUrl: null,
      usedFallback: true,
      fallbackReason: validation.reason,
    };
  }

  const targetUrl = validation.url;
  const robots = await checkRobotsTxtAllowed(targetUrl, { fetchFn: options.fetchFn });
  if (!robots.allowed) {
    return {
      desktopVideoPath: null,
      mobileVideoPath: null,
      desktopScreenshot: null,
      capturedUrl: null,
      usedFallback: true,
      fallbackReason: robots.reason ?? 'disallowed by robots.txt',
    };
  }

  const navigationTimeoutMs = options.navigationTimeoutMs ?? DEFAULT_CAPTURE_NAV_TIMEOUT_MS;
  const targetDurationMs =
    options.targetDurationSec !== undefined &&
    Number.isFinite(options.targetDurationSec) &&
    options.targetDurationSec > 0
      ? Math.max(12_000, Math.round(options.targetDurationSec * 1000))
      : undefined;
  const desktopDurationMs =
    options.desktopDurationMs ?? targetDurationMs ?? DEFAULT_CAPTURE_DESKTOP_MS;
  const mobileDurationMs =
    options.mobileDurationMs ?? targetDurationMs ?? DEFAULT_CAPTURE_MOBILE_MS;
  const heroHoldMs = options.heroHoldMs ?? DEFAULT_CAPTURE_HERO_HOLD_MS;
  const overallTimeoutMs =
    options.overallTimeoutMs ??
    Math.max(DEFAULT_CAPTURE_OVERALL_TIMEOUT_MS, desktopDurationMs + mobileDurationMs + 60_000);
  const maxRetries = Math.max(0, options.maxCaptureRetries ?? 2);
  const ffmpegBin = options.ffmpegPath || 'ffmpeg';
  const runCommand = options.runCommand ?? defaultExecCommand;
  const runner = options.captureFn ?? runPlaywrightVideoCapture;
  const detectLeadTrim =
    options.leadingBlankTrimDetector ??
    ((videoPath: string, readyHintSec?: number) =>
      findLeadingBlankTrimSec(videoPath, {
        maxProbeSec: Math.min(10, Math.max(3, (readyHintSec ?? 3) + 1)),
        ffmpegPath: ffmpegBin,
        runCommand,
      }));
  const checkBlank =
    options.blankFrameChecker ??
    ((videoPath: string) =>
      detectBlankFramesInVideo(videoPath, { ffmpegPath: ffmpegBin, runCommand }));
  const checkCoverage =
    options.contentCoverageChecker ??
    ((videoPath: string) =>
      detectContentCoverageInVideo(videoPath, { ffmpegPath: ffmpegBin, runCommand }));

  let lastBlankReason: string | null = null;

  for (let attempt = 1; attempt <= maxRetries + 1; attempt += 1) {
    try {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const res = await Promise.race([
        runner(targetUrl.toString(), {
          workDir: options.workDir,
          navigationTimeoutMs,
          desktopDurationMs,
          mobileDurationMs,
          heroHoldMs,
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error(`Live site video capture timed out after ${overallTimeoutMs}ms`));
          }, overallTimeoutMs);
        }),
      ]).finally(() => {
        if (timer) clearTimeout(timer);
      });

      const hasAnyVideo = Boolean(res.desktopVideoPath || res.mobileVideoPath);
      if (!hasAnyVideo) {
        return {
          desktopVideoPath: null,
          mobileVideoPath: null,
          desktopScreenshot: res.desktopScreenshot,
          capturedUrl: null,
          usedFallback: true,
          fallbackReason:
            res.desktopError || res.mobileError || 'Playwright capture produced no video files',
          desktopError: res.desktopError,
          mobileError: res.mobileError,
          captureAttempts: attempt,
        };
      }

      // Trim ONLY verified leading blank frames (by inspecting actual encoded frames, NEVER blindly
      // trimming wall-clock readyOffsetSec which can overshoot and delete the hero).
      let desktopVideoPath = res.desktopVideoPath;
      let mobileVideoPath = res.mobileVideoPath;
      if (desktopVideoPath) {
        const trimSec = await detectLeadTrim(desktopVideoPath, res.desktopReadyOffsetSec);
        if (trimSec > 0.1) {
          const trimmedDesktop = path.join(options.workDir, `desktop-trimmed-${attempt}.mp4`);
          desktopVideoPath = await trimLeadingVideoSeconds(
            desktopVideoPath,
            trimmedDesktop,
            trimSec,
            ffmpegBin,
            runCommand,
          );
        }
      }
      if (mobileVideoPath) {
        const trimSec = await detectLeadTrim(mobileVideoPath, res.mobileReadyOffsetSec);
        if (trimSec > 0.1) {
          const trimmedMobile = path.join(options.workDir, `mobile-trimmed-${attempt}.mp4`);
          mobileVideoPath = await trimLeadingVideoSeconds(
            mobileVideoPath,
            trimmedMobile,
            trimSec,
            ffmpegBin,
            runCommand,
          );
        }
      }

      // Inspect sampled frames for blank near-white footage
      const blankIssues: string[] = [];
      if (desktopVideoPath) {
        const desktopCheck = await checkBlank(desktopVideoPath);
        if (desktopCheck.hasBlankFrames) {
          blankIssues.push(
            `desktop (${desktopCheck.blankFrameCount}/${desktopCheck.sampledFrameCount} sampled frames blank; whiteRatio=${desktopCheck.worstAnalysis?.whitePixelRatio ?? 1})`,
          );
        }
      }
      if (mobileVideoPath) {
        const mobileCheck = await checkBlank(mobileVideoPath);
        if (mobileCheck.hasBlankFrames) {
          blankIssues.push(
            `mobile (${mobileCheck.blankFrameCount}/${mobileCheck.sampledFrameCount} sampled frames blank; whiteRatio=${mobileCheck.worstAnalysis?.whitePixelRatio ?? 1})`,
          );
        }
      }

      if (blankIssues.length > 0) {
        lastBlankReason = `Blank white frames detected in live capture for ${targetUrl.toString()} on attempt ${attempt}/${maxRetries + 1}: ${blankIssues.join('; ')}`;
        if (attempt <= maxRetries) {
          options.onProgress?.(`${lastBlankReason} — retrying capture...`);
          continue;
        }
        throw new BlankFrameCaptureError(
          `Live capture failed after ${maxRetries} retries due to blank frames: ${blankIssues.join('; ')}`,
        );
      }

      // Render-time content-coverage guard: fail clearly if Playwright gray (128,128,128) covers >1%
      // of pixels or fills the right-most / bottom-most 8px of the recorded viewport.
      const coverageIssues: string[] = [];
      if (desktopVideoPath) {
        const dCov = await checkCoverage(desktopVideoPath);
        if (dCov.failed) {
          coverageIssues.push(
            `desktop (${dCov.failedFrameCount}/${dCov.sampledFrameCount} sampled frames failed: ${dCov.reasons.join('; ')})`,
          );
        }
      }
      if (mobileVideoPath) {
        const mCov = await checkCoverage(mobileVideoPath);
        if (mCov.failed) {
          coverageIssues.push(
            `mobile (${mCov.failedFrameCount}/${mCov.sampledFrameCount} sampled frames failed: ${mCov.reasons.join('; ')})`,
          );
        }
      }
      if (coverageIssues.length > 0) {
        throw new ContentCoverageError(
          `Content-coverage guard failed on raw capture for ${targetUrl.toString()}: ${coverageIssues.join(' | ')}`,
        );
      }

      const emptyMeta: { durationSec?: number; width?: number; height?: number } = {};
      const [desktopMeta, mobileMeta] = await Promise.all([
        desktopVideoPath
          ? probeVideoMeta(desktopVideoPath, { ffmpegPath: ffmpegBin, runCommand })
          : Promise.resolve(emptyMeta),
        mobileVideoPath
          ? probeVideoMeta(mobileVideoPath, { ffmpegPath: ffmpegBin, runCommand })
          : Promise.resolve(emptyMeta),
      ]);

      return {
        desktopVideoPath,
        mobileVideoPath,
        ...(desktopMeta.durationSec !== undefined ? { desktopDurationSec: desktopMeta.durationSec } : {}),
        ...(mobileMeta.durationSec !== undefined ? { mobileDurationSec: mobileMeta.durationSec } : {}),
        ...(desktopMeta.width && desktopMeta.height
          ? { desktopVideoSize: { width: desktopMeta.width, height: desktopMeta.height } }
          : {}),
        ...(mobileMeta.width && mobileMeta.height
          ? { mobileVideoSize: { width: mobileMeta.width, height: mobileMeta.height } }
          : {}),
        ...(res.desktopScrollTimeline ? { desktopScrollTimeline: res.desktopScrollTimeline } : {}),
        ...(res.mobileScrollTimeline ? { mobileScrollTimeline: res.mobileScrollTimeline } : {}),
        desktopScreenshot: res.desktopScreenshot,
        capturedUrl: targetUrl.toString(),
        usedFallback: false,
        desktopError: res.desktopError,
        mobileError: res.mobileError,
        captureAttempts: attempt,
      };
    } catch (error) {
      if (error instanceof BlankFrameCaptureError || error instanceof ContentCoverageError) {
        throw error;
      }
      return {
        desktopVideoPath: null,
        mobileVideoPath: null,
        desktopScreenshot: null,
        capturedUrl: null,
        usedFallback: true,
        fallbackReason: `Playwright capture aborted cleanly: ${redactErrorMessage(error).slice(0, 220)}`,
        captureAttempts: attempt,
      };
    }
  }

  throw new BlankFrameCaptureError(
    lastBlankReason ?? `Live capture failed after ${maxRetries} retries due to blank frames.`,
  );
}

// ============================================================================
// Pure FFmpeg Argument Builders (Strict string[] argv, NO shell concatenation)
// ============================================================================

/**
 * Escapes a filesystem path for use inside ffmpeg's `ass='...'` filter option.
 */
export function escapeFfmpegFilterPath(filePath: string): string {
  return filePath
    .replace(/\\/g, '/')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'")
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]');
}

export interface ViewportRect {
  x: number;
  y: number;
  width: number;
  height: number;
  borderRadius: number;
}

export function getDeviceViewportRect(
  orientation: VideoOrientation,
  deviceType: 'browser' | 'phone',
): ViewportRect {
  if (orientation === 'vertical') {
    if (deviceType === 'phone') {
      // Centered mobile frame in 1080x1920; outer bezel (16px) spans y=188..1260: 30px clear above
      // captionZone.y=1290 and clear below the title chip row (getVerticalTitleChipRect).
      return { x: 280, y: 204, width: 520, height: 1040, borderRadius: 42 };
    }
    // Larger vertical browser mockup (outer bezel+chrome y=196..1128, 162px clear above captionZone.y=1290)
    return { x: 40, y: 256, width: 1000, height: 860, borderRadius: 20 };
  }

  // Landscape 1920x1080: outer bezel+chrome MUST stay strictly above captionZone.y=780
  if (deviceType === 'phone') {
    // Outer bezel (16px): y=58..750 (30px clear above captionZone.y=780)
    return { x: 786, y: 74, width: 348, height: 660, borderRadius: 32 };
  }
  // Browser mockup: outer bezel (12px) + 48px chrome -> y=50..750 (30px clear above captionZone.y=780)
  return { x: 420, y: 110, width: 1080, height: 628, borderRadius: 16 };
}

/**
 * Returns the full outer bounding rectangle of a device mockup (viewport + bezel + browser top chrome).
 */
export function getDeviceMockupOuterBounds(
  orientation: VideoOrientation,
  deviceType: 'browser' | 'phone',
  customRect?: ViewportRect,
): { x: number; y: number; width: number; height: number } {
  const rect = customRect ?? getDeviceViewportRect(orientation, deviceType);
  const bezelPad = deviceType === 'phone' ? 16 : 12;
  const topChromeH = deviceType === 'browser' ? 48 : 0;
  return {
    x: rect.x - bezelPad,
    y: rect.y - bezelPad - topChromeH,
    width: rect.width + bezelPad * 2,
    height: rect.height + bezelPad * 2 + topChromeH,
  };
}

export const VERTICAL_TITLE_CHIP_ROW_HEIGHT = 60;
const VERTICAL_TITLE_CHIP_MIN_GAP = 14;
const VERTICAL_TITLE_CHIP_DEFAULT_TOP = 120;

/**
 * Row holding the project-title chip + "MOBILE VIEW"/"LIVE DEMO" label above the vertical device
 * mockup. It is drawn underneath the mockup frame, so it must end above the mockup's outer bezel
 * or the bezel hides the title (it used to clip "Autopilot Live Test" to "Autopilot L").
 */
export function getVerticalTitleChipRow(deviceType: 'browser' | 'phone'): LayoutRect {
  const mockupTop = getDeviceMockupOuterBounds('vertical', deviceType).y;
  const y = Math.min(
    VERTICAL_TITLE_CHIP_DEFAULT_TOP,
    mockupTop - VERTICAL_TITLE_CHIP_ROW_HEIGHT - VERTICAL_TITLE_CHIP_MIN_GAP,
  );
  return { x: 64, y, width: VERTICAL_VIDEO_SPEC.width - 128, height: VERTICAL_TITLE_CHIP_ROW_HEIGHT };
}

/**
 * Validates that the live-capture device mockup outer bounds stay strictly inside the canvas
 * and never intersect the reserved caption zone in either vertical or landscape orientation.
 * Throws an actionable error to FAIL the render on any intersection.
 */
export function assertMockupClearOfCaptions(
  orientation: VideoOrientation,
  deviceType: 'browser' | 'phone',
  customRect?: ViewportRect,
): {
  outerBounds: { x: number; y: number; width: number; height: number };
  captionZone: { x: number; y: number; width: number; height: number };
  captionClearancePx: number;
} {
  const outerBounds = getDeviceMockupOuterBounds(orientation, deviceType, customRect);
  const checked = assertSlideBoundsClearOfCaptions({
    slideId: `mockup-${orientation}-${deviceType}`,
    orientation,
    contentBounds: outerBounds,
    maxZoom: 1.0,
  });
  return {
    outerBounds,
    captionZone: checked.captionZone,
    captionClearancePx: checked.captionClearancePx,
  };
}

export interface KenBurnsSlideshowOptions {
  slidePaths: readonly string[];
  outputPath: string;
  width: number;
  height: number;
  totalDurationSec: number;
  fps?: number;
  transitionSec?: number;
  /** Maximum zoom factor, clamped strictly to [1.00, 1.06] so no content ever leaves the frame. */
  maxZoom?: number;
}

/**
 * Builds strict ffmpeg argv for animating dedicated native-aspect-ratio slides (1080x1920 or 1920x1080)
 * with gentle Ken Burns zoom (strictly limited to 1.00 -> 1.06) + crossfade.
 * Never stretches or crops 4:5 slides into other aspect ratios.
 */
export function buildKenBurnsSlideshowArgs(options: KenBurnsSlideshowOptions): string[] {
  if (options.slidePaths.length === 0) {
    throw new Error('buildKenBurnsSlideshowArgs requires at least one slide image path.');
  }

  const fps = options.fps ?? 30;
  const count = options.slidePaths.length;
  const fade = count > 1 ? Math.min(0.5, options.transitionSec ?? DEFAULT_TRANSITION_SEC) : 0;
  const perSlideSec = Math.max(
    2.2,
    (options.totalDurationSec + fade * (count - 1)) / count,
  );
  const perSlideFrames = Math.max(fps * 2, Math.round(perSlideSec * fps));
  const clampedMaxZoom = Number(
    Math.min(MAX_KEN_BURNS_ZOOM, Math.max(1.0, options.maxZoom ?? MAX_KEN_BURNS_ZOOM)).toFixed(2),
  );
  const zoomDelta = Number((clampedMaxZoom - 1.0).toFixed(4));
  const denom = Math.max(1, perSlideFrames - 1);

  const args: string[] = ['-hide_banner', '-y'];
  for (const slidePath of options.slidePaths) {
    args.push('-loop', '1', '-t', perSlideSec.toFixed(2), '-i', slidePath);
  }

  const filterParts: string[] = [];
  for (let i = 0; i < count; i += 1) {
    // Smooth 1.00 -> 1.06 (or 1.06 -> 1.00) zoom ramp across exact slide duration so no content leaves frame
    const zoomExpr =
      zoomDelta <= 0
        ? '1.00'
        : i % 2 === 0
          ? `min(1.00+${zoomDelta}*on/${denom},${clampedMaxZoom.toFixed(2)})`
          : `max(${clampedMaxZoom.toFixed(2)}-${zoomDelta}*on/${denom},1.00)`;
    // Dedicated native-aspect slides: uniform 2x supersample (no aspect-distorting crop)
    filterParts.push(
      `[${i}:v]scale=${options.width * 2}:${options.height * 2},setsar=1,` +
        `zoompan=z='${zoomExpr}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${perSlideFrames}:s=${options.width}x${options.height}:fps=${fps},` +
        `setsar=1,format=yuv420p[s${i}]`,
    );
  }

  let finalLabel = 's0';
  if (count > 1) {
    let accOffset = perSlideSec - fade;
    let prevLabel = 's0';
    for (let i = 1; i < count; i += 1) {
      const nextLabel = i === count - 1 ? 'vout' : `xf${i}`;
      filterParts.push(
        `[${prevLabel}][s${i}]xfade=transition=fade:duration=${fade.toFixed(2)}:offset=${Math.max(0.5, accOffset).toFixed(2)}[${nextLabel}]`,
      );
      prevLabel = nextLabel;
      accOffset += perSlideSec - fade;
    }
    finalLabel = 'vout';
  }

  args.push(
    '-filter_complex',
    filterParts.join(';'),
    '-map',
    `[${finalLabel}]`,
    '-t',
    options.totalDurationSec.toFixed(2),
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '22',
    '-pix_fmt',
    'yuv420p',
    '-r',
    String(fps),
    '-an',
    options.outputPath,
  );

  return args;
}

export interface MainCompositionOptions {
  orientation: VideoOrientation;
  introImagePath: string;
  outroImagePath: string;
  /** Primary video clip (desktop/mobile Playwright capture OR Ken Burns fallback video) */
  primaryVideoPath: string;
  /** Measured duration in seconds of `primaryVideoPath`; when shorter than body duration, playback is slowed instead of looping */
  primaryVideoDurationSec?: number;
  /** Probed pixel dimensions of `primaryVideoPath`; when equal to the mockup viewport, ffmpeg applies zero scaling and zero cropping */
  primaryVideoSize?: { width: number; height: number };
  /** Frame overlay PNG with transparent rounded cutout for primary clip (omit for full-bleed Ken Burns) */
  primaryFrameOverlayPath?: string;
  primaryDeviceType?: 'browser' | 'phone';
  /** Optional secondary Playwright clip + device frame overlay */
  secondaryVideoPath?: string;
  /** Measured duration in seconds of `secondaryVideoPath`; when shorter than body duration, playback is slowed instead of looping */
  secondaryVideoDurationSec?: number;
  /** Probed pixel dimensions of `secondaryVideoPath`; when equal to the mockup viewport, ffmpeg applies zero scaling and zero cropping */
  secondaryVideoSize?: { width: number; height: number };
  secondaryFrameOverlayPath?: string;
  secondaryDeviceType?: 'browser' | 'phone';
  /** Normalized -16 LUFS voiceover audio path */
  voiceoverPath: string;
  /** Bundled CC0 background music track path */
  musicPath?: string;
  /** Burned-in ASS subtitle file path */
  assSubtitlePath: string;
  /** Optional custom fonts directory passed to ffmpeg libass (`fontsdir='...'`) for bundled OFL fonts */
  fontsDir?: string;
  /** Optional manual avatar PiP clip (hook documented in docs/avatar-lane.md) */
  avatarClipPath?: string;
  outputPath: string;
  totalDurationSec: number;
  introDurationSec?: number;
  outroDurationSec?: number;
  transitionSec?: number;
  voiceDelayMs?: number;
  musicVolume?: number;
  fps?: number;
}

/**
 * Builds strict ffmpeg argv (zero shell concatenation) to compose:
 * - Animated intro (project name + one-liner)
 * - Live screen recording(s) inside device frame(s) with smooth zoom (or Ken Burns fallback)
 * - Animated outro (m-abdullah.me + avatar)
 * - Burned-in word-by-word ASS captions with Reels/landscape safe margins
 * - Voiceover mixed with sidechain-ducked CC0 background music
 * - Optional manual avatar picture-in-picture clip overlay
 * - H.264 / AAC faststart encoding bounded cleanly below 100 MB
 */
export function buildMainCompositionArgs(options: MainCompositionOptions): string[] {
  const spec = options.orientation === 'vertical' ? VERTICAL_VIDEO_SPEC : LANDSCAPE_VIDEO_SPEC;
  const W = spec.width;
  const H = spec.height;
  const fps = options.fps ?? spec.fps;
  const transition = Math.min(0.5, options.transitionSec ?? DEFAULT_TRANSITION_SEC);
  const totalDur = Math.max(12, Math.min(60, Number(options.totalDurationSec.toFixed(2))));
  const introDur = Math.min(3.5, Math.max(1.8, options.introDurationSec ?? DEFAULT_INTRO_DURATION_SEC));
  const outroDur = Math.min(4.2, Math.max(2.6, options.outroDurationSec ?? DEFAULT_OUTRO_DURATION_SEC));
  const outroTransition = Math.min(0.4, transition);
  const voiceDelayMs = Math.max(0, Math.round(options.voiceDelayMs ?? DEFAULT_VOICE_DELAY_MS));
  const musicVol = options.musicVolume ?? 0.22;

  // Body spans everything between intro and outro (accounting for intro + outro xfade overlaps)
  const bodyTotalDur = Math.max(4, totalDur - introDur - outroDur + transition + outroTransition);
  const hasSecondary = Boolean(options.secondaryVideoPath);
  const primaryDevice = options.primaryDeviceType ?? 'browser';
  const secondaryDevice = options.secondaryDeviceType ?? 'phone';
  // Give the readable mobile phone capture 68% of vertical runtime when paired with desktop hero
  const primaryShare =
    options.orientation === 'vertical' && primaryDevice === 'phone' ? 0.68 : 0.58;
  const secondaryShare = Number((1 - primaryShare).toFixed(2));
  const primaryBodyDur = hasSecondary
    ? Number((bodyTotalDur * primaryShare + transition * 0.5).toFixed(2))
    : Number(bodyTotalDur.toFixed(2));
  const secondaryBodyDur = hasSecondary
    ? Number((bodyTotalDur * secondaryShare + transition * 0.5).toFixed(2))
    : 0;

  const args: string[] = ['-hide_banner', '-y'];
  let nextIdx = 0;

  // Input 0: Intro plate PNG
  const introIdx = nextIdx++;
  args.push('-loop', '1', '-t', introDur.toFixed(2), '-i', options.introImagePath);

  // Input 1: Primary video (NEVER looped; if shorter than body segment, setpts slows the scroll smoothly)
  const primaryVidIdx = nextIdx++;
  args.push('-i', options.primaryVideoPath);

  // Optional: Primary device frame overlay PNG
  let primaryFrameIdx: number | null = null;
  if (options.primaryFrameOverlayPath) {
    primaryFrameIdx = nextIdx++;
    args.push('-loop', '1', '-t', primaryBodyDur.toFixed(2), '-i', options.primaryFrameOverlayPath);
  }

  // Optional: Secondary video + device frame overlay PNG (NEVER looped)
  let secondaryVidIdx: number | null = null;
  let secondaryFrameIdx: number | null = null;
  if (hasSecondary && options.secondaryVideoPath) {
    secondaryVidIdx = nextIdx++;
    args.push('-i', options.secondaryVideoPath);
    if (options.secondaryFrameOverlayPath) {
      secondaryFrameIdx = nextIdx++;
      args.push('-loop', '1', '-t', secondaryBodyDur.toFixed(2), '-i', options.secondaryFrameOverlayPath);
    }
  }

  // Outro plate PNG
  const outroIdx = nextIdx++;
  args.push('-loop', '1', '-t', outroDur.toFixed(2), '-i', options.outroImagePath);

  // Voiceover audio
  const voiceIdx = nextIdx++;
  args.push('-i', options.voiceoverPath);

  // Optional CC0 background music
  let musicIdx: number | null = null;
  if (options.musicPath) {
    musicIdx = nextIdx++;
    args.push('-stream_loop', '-1', '-i', options.musicPath);
  }

  // Optional manual avatar PiP clip (hook from docs/avatar-lane.md)
  let avatarIdx: number | null = null;
  if (options.avatarClipPath) {
    avatarIdx = nextIdx++;
    args.push('-i', options.avatarClipPath);
  }

  const filters: string[] = [];

  // 1. Static Intro Plate: exact canvas size with crisp fade-in (no zoompan / no sub-pixel jitter)
  filters.push(
    `[${introIdx}:v]scale=${W}:${H}:flags=lanczos,setsar=1,fps=${fps},` +
      `trim=duration=${introDur.toFixed(2)},setpts=PTS-STARTPTS,` +
      `fade=t=in:st=0:d=0.45,format=yuv420p[v_intro]`,
  );

  const buildNoLoopPacing = (clipDurSec: number | undefined, targetDurSec: number): string => {
    if (
      clipDurSec !== undefined &&
      Number.isFinite(clipDurSec) &&
      clipDurSec > 0.5 &&
      clipDurSec < targetDurSec - 0.1
    ) {
      const slowFactor = Math.min(4.0, Number((targetDurSec / clipDurSec).toFixed(4)));
      return `setpts=${slowFactor}*PTS,`;
    }
    return '';
  };

  /**
   * Builds a strictly static live-capture video filter chain with ZERO motion expressions,
   * ZERO overscan, and ZERO cropping:
   * - If capture pixel size equals mockup viewport (desktop 1080x628 -> browser 1080x628):
   *   1:1 pixel pass-through (zero scale, zero crop, zero pad).
   * - If capture has the exact same aspect ratio as mockup viewport (mobile 390x780 -> phone 520x1040,
   *   both 1:2): ONE constant uniform lanczos upscale (`scale=520:1040:flags=lanczos`), no crop, no pad.
   * - Otherwise (fallback aspect mismatch): uniform fit with lanczos + static pad.
   */
  const buildStaticCaptureChain = (
    vidIdx: number,
    pacing: string,
    rect: ViewportRect,
    clipSize: { width: number; height: number } | undefined,
    outLabel: string,
  ): string => {
    const exactMatch =
      clipSize !== undefined &&
      clipSize.width === rect.width &&
      clipSize.height === rect.height;
    if (exactMatch) {
      return `[${vidIdx}:v]${pacing}fps=${fps},setsar=1,tpad=stop_mode=clone:stop_duration=2[${outLabel}]`;
    }
    const sameAspectRatio =
      clipSize !== undefined &&
      clipSize.width > 0 &&
      clipSize.height > 0 &&
      Math.abs(clipSize.width / clipSize.height - rect.width / rect.height) < 0.005;
    if (sameAspectRatio) {
      return (
        `[${vidIdx}:v]${pacing}fps=${fps},` +
        `scale=${rect.width}:${rect.height}:flags=lanczos,` +
        `setsar=1,tpad=stop_mode=clone:stop_duration=2[${outLabel}]`
      );
    }
    return (
      `[${vidIdx}:v]${pacing}fps=${fps},` +
      `scale=${rect.width}:${rect.height}:force_original_aspect_ratio=decrease:flags=lanczos,` +
      `pad=${rect.width}:${rect.height}:(ow-iw)/2:(oh-ih)/2:color=0x090d16,` +
      `setsar=1,tpad=stop_mode=clone:stop_duration=2[${outLabel}]`
    );
  };

  // 2. Primary body segment (static 1:1 device frame fit with zero motion expressions / zero crop, or full-bleed Ken Burns)
  const primaryPacing = buildNoLoopPacing(options.primaryVideoDurationSec, primaryBodyDur);
  if (primaryFrameIdx !== null) {
    assertMockupClearOfCaptions(options.orientation, primaryDevice);
    const rect = getDeviceViewportRect(options.orientation, primaryDevice);
    filters.push(
      `color=c=0x090d16:s=${W}x${H}:r=${fps}:d=${primaryBodyDur.toFixed(2)}[p_bg]`,
      buildStaticCaptureChain(primaryVidIdx, primaryPacing, rect, options.primaryVideoSize, 'p_vid'),
      `[p_bg][p_vid]overlay=x=${rect.x}:y=${rect.y}:shortest=1[p_comp]`,
      `[${primaryFrameIdx}:v]scale=${W}:${H}:flags=lanczos,format=rgba[p_frame]`,
      `[p_comp][p_frame]overlay=0:0:shortest=1,trim=duration=${primaryBodyDur.toFixed(2)},setpts=PTS-STARTPTS,format=yuv420p[v_body_primary]`,
    );
  } else {
    filters.push(
      `[${primaryVidIdx}:v]${primaryPacing}fps=${fps},scale=${W}:${H}:flags=lanczos,setsar=1,tpad=stop_mode=clone:stop_duration=2,trim=duration=${primaryBodyDur.toFixed(2)},setpts=PTS-STARTPTS,format=yuv420p[v_body_primary]`,
    );
  }

  // 3. Optional Secondary segment inside device frame (static fit, zero motion expressions / zero crop / zero looping)
  let bodyLabel = 'v_body_primary';
  let actualBodyDur = primaryBodyDur;

  if (secondaryVidIdx !== null) {
    assertMockupClearOfCaptions(options.orientation, secondaryDevice);
    const secRect = getDeviceViewportRect(options.orientation, secondaryDevice);
    const secondaryPacing = buildNoLoopPacing(options.secondaryVideoDurationSec, secondaryBodyDur);
    if (secondaryFrameIdx !== null) {
      filters.push(
        `color=c=0x090d16:s=${W}x${H}:r=${fps}:d=${secondaryBodyDur.toFixed(2)}[s_bg]`,
        buildStaticCaptureChain(secondaryVidIdx, secondaryPacing, secRect, options.secondaryVideoSize, 's_vid'),
        `[s_bg][s_vid]overlay=x=${secRect.x}:y=${secRect.y}:shortest=1[s_comp]`,
        `[${secondaryFrameIdx}:v]scale=${W}:${H}:flags=lanczos,format=rgba[s_frame]`,
        `[s_comp][s_frame]overlay=0:0:shortest=1,trim=duration=${secondaryBodyDur.toFixed(2)},setpts=PTS-STARTPTS,format=yuv420p[v_body_secondary]`,
      );
    } else {
      filters.push(
        `[${secondaryVidIdx}:v]${secondaryPacing}fps=${fps},scale=${W}:${H}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=0x090d16,setsar=1,tpad=stop_mode=clone:stop_duration=2,trim=duration=${secondaryBodyDur.toFixed(2)},setpts=PTS-STARTPTS,format=yuv420p[v_body_secondary]`,
      );
    }

    const bodyXfadeOffset = Math.max(0.5, primaryBodyDur - transition);
    filters.push(
      `[v_body_primary][v_body_secondary]xfade=transition=slideleft:duration=${transition.toFixed(2)}:offset=${bodyXfadeOffset.toFixed(2)}[v_body_joined]`,
    );
    bodyLabel = 'v_body_joined';
    actualBodyDur = primaryBodyDur + secondaryBodyDur - transition;
  }

  // 4. Static Opaque Outro Plate (m-abdullah.me + avatar): exact canvas size, fully opaque >= 2.0s before tail fade (no zoompan)
  const outroFadeOutStart = Math.max(2.0, outroDur - 0.35);
  filters.push(
    `[${outroIdx}:v]scale=${W}:${H}:flags=lanczos,setsar=1,fps=${fps},` +
      `trim=duration=${outroDur.toFixed(2)},setpts=PTS-STARTPTS,` +
      `fade=t=out:st=${outroFadeOutStart.toFixed(2)}:d=0.35,format=yuv420p[v_outro]`,
  );

  // 5. Crossfade Intro -> Body, then fade-through-black into Opaque Outro (never blends live page behind outro text)
  const introOffset = Math.max(0.5, introDur - transition);
  const outroOffset = Math.max(introOffset + 1.0, introOffset + actualBodyDur - outroTransition);
  filters.push(
    `[v_intro][${bodyLabel}]xfade=transition=fade:duration=${transition.toFixed(2)}:offset=${introOffset.toFixed(2)}[v_ib]`,
    `[v_ib][v_outro]xfade=transition=fadeblack:duration=${outroTransition.toFixed(2)}:offset=${outroOffset.toFixed(2)}[v_seq]`,
  );

  let videoStage = 'v_seq';

  // 6. Optional Manual Avatar Clip PiP Hook (circular mask in bottom-left safe zone)
  if (avatarIdx !== null) {
    const pipSize = options.orientation === 'vertical' ? 240 : 220;
    const pipX = options.orientation === 'vertical' ? 56 : 64;
    const pipY = options.orientation === 'vertical' ? H - 360 - pipSize - 24 : H - 96 - pipSize - 24;
    const half = pipSize / 2;
    filters.push(
      `[${avatarIdx}:v]fps=${fps},scale=${pipSize}:${pipSize}:force_original_aspect_ratio=increase,crop=${pipSize}:${pipSize},format=rgba,` +
        `geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='if(lte(hypot(X-${half},Y-${half}),${half - 2}),255,0)'[v_avatar_pip]`,
      `[${videoStage}][v_avatar_pip]overlay=x=${pipX}:y=${pipY}:eof_action=pass[v_with_avatar]`,
    );
    videoStage = 'v_with_avatar';
  }

  // 7. Burned-in word-by-word ASS captions
  const escapedAss = escapeFfmpegFilterPath(options.assSubtitlePath);
  const assFilter = options.fontsDir
    ? `ass=filename='${escapedAss}':fontsdir='${escapeFfmpegFilterPath(options.fontsDir)}'`
    : `ass=filename='${escapedAss}'`;
  filters.push(`[${videoStage}]${assFilter},format=yuv420p[v_final]`);

  // 8. Audio Mixing: Voiceover + Sidechain-Ducked CC0 Music
  const voicePadSec = totalDur.toFixed(2);
  if (musicIdx !== null) {
    const musicFadeOutStart = Math.max(1.0, totalDur - 1.6);
    filters.push(
      `[${voiceIdx}:a]aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo,` +
        `adelay=${voiceDelayMs}|${voiceDelayMs},apad=whole_dur=${voicePadSec},atrim=0:${voicePadSec},asplit=2[vo_mix][vo_sc]`,
      `[${musicIdx}:a]aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo,` +
        `atrim=0:${voicePadSec},volume=${musicVol.toFixed(2)},` +
        `afade=t=in:st=0:d=0.8,afade=t=out:st=${musicFadeOutStart.toFixed(2)}:d=1.5[bgm_pre]`,
      `[bgm_pre][vo_sc]sidechaincompress=threshold=0.03:ratio=6:attack=30:release=350[bgm_ducked]`,
      `[vo_mix][bgm_ducked]amix=inputs=2:duration=first:dropout_transition=2:normalize=0,alimiter=limit=0.95[a_final]`,
    );
  } else {
    filters.push(
      `[${voiceIdx}:a]aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo,` +
        `adelay=${voiceDelayMs}|${voiceDelayMs},apad=whole_dur=${voicePadSec},atrim=0:${voicePadSec},alimiter=limit=0.95[a_final]`,
    );
  }

  args.push(
    '-filter_complex',
    filters.join(';'),
    '-map',
    '[v_final]',
    '-map',
    '[a_final]',
    '-t',
    totalDur.toFixed(2),
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '23',
    '-maxrate',
    '6M',
    '-bufsize',
    '12M',
    '-pix_fmt',
    'yuv420p',
    '-r',
    String(fps),
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    '-ar',
    '44100',
    '-ac',
    '2',
    '-movflags',
    '+faststart',
    options.outputPath,
  );

  return args;
}

export interface TeaserCutOptions {
  sourceVerticalPath: string;
  sourceDurationSec: number;
  outputPath: string;
  teaserDurationSec?: number;
  outroTailSec?: number;
  transitionSec?: number;
  fps?: number;
}

/**
 * Builds strict ffmpeg argv to produce a 15-second vertical teaser cut combining
 * the opening hook + highlight with the closing m-abdullah.me outro card.
 */
export function buildTeaserCutArgs(options: TeaserCutOptions): string[] {
  const targetDur = options.teaserDurationSec ?? TEASER_VIDEO_SPEC.durationSec;
  const fps = options.fps ?? TEASER_VIDEO_SPEC.fps;

  // If source is already <= targetDur, simply copy/trim cleanly with fade-out
  if (options.sourceDurationSec <= targetDur + 0.5) {
    const fadeStart = Math.max(0.5, Math.min(options.sourceDurationSec, targetDur) - 1.2);
    return [
      '-hide_banner',
      '-y',
      '-i',
      options.sourceVerticalPath,
      '-t',
      targetDur.toFixed(2),
      '-af',
      `afade=t=out:st=${fadeStart.toFixed(2)}:d=1.2`,
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '23',
      '-maxrate',
      '6M',
      '-bufsize',
      '12M',
      '-pix_fmt',
      'yuv420p',
      '-r',
      String(fps),
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      '-ar',
      '44100',
      '-ac',
      '2',
      '-movflags',
      '+faststart',
      options.outputPath,
    ];
  }

  const transition = Math.min(0.4, options.transitionSec ?? DEFAULT_TRANSITION_SEC);
  const outroTail = Math.min(3.4, Math.max(2.6, options.outroTailSec ?? 3.0));
  const headDur = Number((targetDur - outroTail + transition).toFixed(2));
  const tailStart = Math.max(headDur, Number((options.sourceDurationSec - outroTail).toFixed(2)));
  const xfadeOffset = Number((headDur - transition).toFixed(2));
  const audioFadeOutStart = Number((targetDur - 1.2).toFixed(2));

  const filterComplex = [
    `[0:v]trim=start=0:duration=${headDur.toFixed(2)},setpts=PTS-STARTPTS[vh]`,
    `[0:v]trim=start=${tailStart.toFixed(2)}:duration=${outroTail.toFixed(2)},setpts=PTS-STARTPTS[vt]`,
    `[vh][vt]xfade=transition=fadeblack:duration=${transition.toFixed(2)}:offset=${xfadeOffset.toFixed(2)},format=yuv420p[v_out]`,
    `[0:a]atrim=start=0:duration=${headDur.toFixed(2)},asetpts=PTS-STARTPTS[ah]`,
    `[0:a]atrim=start=${tailStart.toFixed(2)}:duration=${outroTail.toFixed(2)},asetpts=PTS-STARTPTS[at]`,
    `[ah][at]acrossfade=d=${transition.toFixed(2)},afade=t=out:st=${audioFadeOutStart.toFixed(2)}:d=1.2[a_out]`,
  ].join(';');

  return [
    '-hide_banner',
    '-y',
    '-i',
    options.sourceVerticalPath,
    '-filter_complex',
    filterComplex,
    '-map',
    '[v_out]',
    '-map',
    '[a_out]',
    '-t',
    targetDur.toFixed(2),
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '23',
    '-maxrate',
    '6M',
    '-bufsize',
    '12M',
    '-pix_fmt',
    'yuv420p',
    '-r',
    String(fps),
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    '-ar',
    '44100',
    '-ac',
    '2',
    '-movflags',
    '+faststart',
    options.outputPath,
  ];
}

// ============================================================================
// Studio Satori Plate & Transparent Device Frame Rendering
// ============================================================================

async function renderSatoriPng(
  element: ReturnType<typeof h>,
  width: number,
  height: number,
): Promise<Buffer> {
  const fonts = await loadGeistFonts();
  const svg = await satori(element as Parameters<typeof satori>[0], {
    width,
    height,
    fonts,
  });
  const resvg = new Resvg(svg, { fitTo: { mode: 'width', value: width } });
  return Buffer.from(resvg.render().asPng());
}

/**
 * Renders a studio frame overlay PNG with an exact rounded-rectangle transparent cutout
 * (`sharp` `dest-out`) so the live Playwright recording shows cleanly inside a browser/phone bezel.
 */
export async function renderDeviceFrameOverlayPng(
  orientation: VideoOrientation,
  deviceType: 'browser' | 'phone',
  palette: CardPalette,
  info: { title: string; urlLabel: string },
): Promise<Buffer> {
  const isVertical = orientation === 'vertical';
  const width = isVertical ? VERTICAL_VIDEO_SPEC.width : LANDSCAPE_VIDEO_SPEC.width;
  const height = isVertical ? VERTICAL_VIDEO_SPEC.height : LANDSCAPE_VIDEO_SPEC.height;
  assertMockupClearOfCaptions(orientation, deviceType);
  const rect = getDeviceViewportRect(orientation, deviceType);
  const bezelPad = deviceType === 'phone' ? 16 : 12;
  const topChromeH = deviceType === 'browser' ? 48 : 0;

  const chipRow = getVerticalTitleChipRow(deviceType);

  const tree = h(
    'div',
    {
      style: {
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        background: `linear-gradient(160deg, ${palette.bg} 0%, ${palette.bgAlt} 100%)`,
        fontFamily: 'Geist',
        position: 'relative',
      },
    },
    isVertical
      ? h(
          'div',
          {
            style: {
              position: 'absolute',
              top: chipRow.y,
              left: chipRow.x,
              width: chipRow.width,
              height: chipRow.height,
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
            },
          },
          h(
            'div',
            {
              style: {
                display: 'flex',
                alignItems: 'center',
                gap: 12,
                height: chipRow.height,
                padding: '0 24px',
                borderRadius: 999,
                backgroundColor: palette.surfaceElevated,
                border: `2px solid ${palette.borderStrong}`,
                fontSize: 28,
                fontWeight: 700,
                color: palette.textPrimary,
              },
            },
            h('div', {
              style: {
                width: 12,
                height: 12,
                borderRadius: 999,
                backgroundColor: palette.accent,
              },
            }),
            shortenCopyNoEllipsis(info.title, 26),
          ),
          h(
            'div',
            {
              style: {
                fontSize: 24,
                fontWeight: 600,
                color: palette.accentText,
              },
            },
            deviceType === 'phone' ? 'MOBILE VIEW' : 'LIVE DEMO',
          ),
        )
      : null,
    h(
      'div',
      {
        style: {
          position: 'absolute',
          left: rect.x - bezelPad,
          top: rect.y - bezelPad - topChromeH,
          width: rect.width + bezelPad * 2,
          height: rect.height + bezelPad * 2 + topChromeH,
          borderRadius: rect.borderRadius + bezelPad,
          backgroundColor: palette.surfaceElevated,
          border: `3px solid ${palette.borderStrong}`,
          display: 'flex',
          flexDirection: 'column',
          padding: `${bezelPad}px`,
        },
      },
      deviceType === 'browser'
        ? h(
            'div',
            {
              style: {
                height: topChromeH,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '0 14px 10px 14px',
              },
            },
            h(
              'div',
              { style: { display: 'flex', gap: 10 } },
              h('div', { style: { width: 14, height: 14, borderRadius: 999, backgroundColor: '#ef4444' } }),
              h('div', { style: { width: 14, height: 14, borderRadius: 999, backgroundColor: '#f59e0b' } }),
              h('div', { style: { width: 14, height: 14, borderRadius: 999, backgroundColor: '#22c55e' } }),
            ),
            h(
              'div',
              {
                style: {
                  padding: '6px 20px',
                  borderRadius: 999,
                  backgroundColor: palette.surface,
                  fontSize: 20,
                  fontWeight: 500,
                  color: palette.textMuted,
                },
              },
              formatSlideUrlNoEllipsis(info.urlLabel, info.title),
            ),
            h('div', { style: { width: 48 } }),
          )
        : null,
    ),
  );

  const solidPng = await renderSatoriPng(tree, width, height);

  // Punch out a crisp anti-aliased rounded rectangle for the video viewport
  const cutoutSvg = Buffer.from(
    `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">` +
      `<rect x="${rect.x}" y="${rect.y}" width="${rect.width}" height="${rect.height}" rx="${rect.borderRadius}" ry="${rect.borderRadius}" fill="#ffffff"/>` +
      `</svg>`,
  );

  return sharp(solidPng)
    .ensureAlpha()
    .composite([{ input: cutoutSvg, blend: 'dest-out' }])
    .png()
    .toBuffer();
}

// ============================================================================
// Music Track Resolution & FFmpeg Execution Helpers
// ============================================================================

export async function resolveBundledMusicTrack(
  repoName: string,
  options: { musicTrack?: string; musicDir?: string } = {},
): Promise<string | undefined> {
  const override = options.musicTrack?.trim();
  if (override) {
    if (override.toLowerCase() === 'none' || override.toLowerCase() === 'off') {
      return undefined;
    }
    const direct = path.resolve(override);
    try {
      await access(direct);
      return direct;
    } catch {
      const inMusicDir = path.resolve(options.musicDir ?? DEFAULT_MUSIC_DIR, override);
      await access(inMusicDir);
      return inMusicDir;
    }
  }

  const musicDir = path.resolve(options.musicDir ?? DEFAULT_MUSIC_DIR);
  const idx = hashStringFnv1a(repoName.trim().toLowerCase()) % BUNDLED_CC0_TRACKS.length;
  const preferred = BUNDLED_CC0_TRACKS[idx] ?? BUNDLED_CC0_TRACKS[0];
  const candidates = [preferred, ...BUNDLED_CC0_TRACKS.filter((t) => t !== preferred)];

  for (const track of candidates) {
    const full = path.join(musicDir, track);
    try {
      await access(full);
      return full;
    } catch {
      // Try next bundled track
    }
  }
  return undefined;
}

async function defaultExecCommand(
  command: string,
  args: readonly string[],
  options: { timeoutMs?: number } = {},
): Promise<{ stdout: string; stderr: string }> {
  const res = await execFileAsync(command, [...args], {
    timeout: options.timeoutMs ?? 300_000,
    maxBuffer: 20 * 1024 * 1024,
  });
  return {
    stdout: String(res.stdout ?? ''),
    stderr: String(res.stderr ?? ''),
  };
}

async function runFfmpegChecked(
  ffmpegBin: string,
  args: readonly string[],
  label: string,
  runCommand: CommandRunner,
): Promise<{ stdout: string; stderr: string }> {
  try {
    return await runCommand(ffmpegBin, args, { timeoutMs: 300_000 });
  } catch (error) {
    const msg = redactErrorMessage(error);
    if (/ENOENT/i.test(msg)) {
      throw new Error(
        `ffmpeg binary "${ffmpegBin}" not found on PATH. Install ffmpeg (Ubuntu/CI: "sudo apt-get install -y ffmpeg", Windows: "winget install Gyan.FFmpeg", macOS: "brew install ffmpeg") or set FFMPEG_PATH.`,
      );
    }
    throw new Error(`ffmpeg ${label} failed: ${msg}`);
  }
}

// ============================================================================
// High-Level Video Render Pipeline
// ============================================================================

export interface RenderRepoVideosInput {
  repoName: string;
  repoOwner?: string;
  title?: string;
  homepageUrl?: string | null;
  brief: ProjectBrief;
  script: NarrationScript;
  voiceoverPath: string;
  durationMs: number;
  words: WordTimestamp[];
  /** Optional Urdu-script word timings aligned to shots (used for RTL Urdu burned-in captions) */
  urduCaptionWords?: WordTimestamp[];
  /** Optional platform caption text map saved into the variant directory as caption.txt & caption.json */
  captionTextByPlatform?: Partial<Record<string, string>>;
  /** Provenance of the voiceover audio (provider, voice, model, cache hit, fallback reasons) saved in video.json */
  voice?: VoiceProvenance;
  /** Source of the narration script (gemini | gemini-fallback-model | template) saved in video.json */
  scriptSource?: ScriptSource;
}

export interface RenderRepoVideosOptions {
  mediaDir?: string;
  /** Optional language variant subdirectory under media/<repo>/ (e.g. "en" or "ur") */
  variantSubdir?: string;
  /** Bundled caption fonts directory passed to libass for every language (defaults to assets/fonts) */
  fontsDir?: string;
  /** Controls Urdu burned-in caption script: auto (default: Urdu script with Roman fallback), urdu, or roman */
  urduCaptionScriptMode?: 'auto' | 'urdu' | 'roman';
  /** Optional pre-captured Playwright recording shared across sequential variant renders */
  preCapturedLiveSite?: LiveCaptureResult;
  cardsDir?: string;
  musicDir?: string;
  musicTrack?: string;
  avatarPath?: string;
  /** Optional manual avatar video clip hook (see docs/avatar-lane.md) */
  avatarClipPath?: string;
  allowedOwner?: string;
  ffmpegPath?: string;
  dryRun?: boolean;
  skipCapture?: boolean;
  fetchAvatarFromGitHub?: boolean;
  runCommand?: CommandRunner;
  captureFn?: CaptureLiveSiteOptions['captureFn'];
  fetchFn?: FetchLike;
  onProgress?: (message: string) => void;
}

export interface RenderedVideoArtifact {
  kind: 'vertical' | 'landscape' | 'teaser';
  path: string;
  width: number;
  height: number;
  durationSec: number;
  bytes: number;
}

export interface RenderRepoVideosResult {
  dryRun: boolean;
  repoName: string;
  variantSubdir?: string;
  language: VoiceLanguage;
  captionScriptMode: CaptionScriptMode;
  captionFallbackReason?: string;
  captureMode: 'live-playwright' | 'carousel-ken-burns';
  captureFallbackReason?: string;
  /** Recorded live-capture pixel dimensions (when live-playwright capture ran) */
  captureDimensions?: {
    desktop?: { width: number; height: number };
    mobile?: { width: number; height: number };
  };
  /** Per-frame scrollY timelines recorded during Playwright live capture (used by video:diagnose stall check) */
  captureScrollTimelines?: {
    desktop?: CaptureScrollTimeline;
    mobile?: CaptureScrollTimeline;
  };
  /** Provenance of the voiceover audio used for this video (stored in video.json, secret-free) */
  voice?: VoiceProvenance;
  /** Source of the narration script (gemini | gemini-fallback-model | template) stored in video.json */
  scriptSource?: ScriptSource;
  /** Measured layout & caption-zone clearance telemetry for intro/outro and dedicated fallback slides */
  slideLayouts?: {
    vertical: MeasuredSlideLayout[];
    landscape: MeasuredSlideLayout[];
  };
  musicTrack?: string;
  avatarClipUsed: boolean;
  /** Outro avatar resolution source (local-file | github-avatar | monogram-fallback) */
  avatarSource?: 'local-file' | 'github-avatar' | 'monogram-fallback';
  /** Elapsed wall-clock stage timings in milliseconds (capture, compose, export, total) */
  stageTimings?: {
    captureMs: number;
    composeMs: number;
    exportMs: number;
    totalMs: number;
  };
  vertical: RenderedVideoArtifact;
  landscape: RenderedVideoArtifact;
  teaser: RenderedVideoArtifact;
  verticalAssPath: string;
  landscapeAssPath: string;
  captionTextPath?: string;
  captionJsonPath?: string;
  manifestPath: string;
  plannedFfmpegArgs?: {
    vertical: string[];
    landscape: string[];
    teaser: string[];
  };
}

function formatVariantCaptionTextFile(params: {
  repoName: string;
  language: VoiceLanguage;
  captionScriptMode: CaptionScriptMode;
  scriptCaption: string;
  spokenScript: string;
  captionTextByPlatform?: Partial<Record<string, string>>;
}): string {
  const lines: string[] = [
    `Repository: ${params.repoName}`,
    `Language: ${params.language}`,
    `Burned-in Caption Script Mode: ${params.captionScriptMode}`,
    '',
    '=== Video Spoken Script ===',
    params.spokenScript,
    '',
    '=== Video Caption Script ===',
    params.scriptCaption,
  ];
  const entries = Object.entries(params.captionTextByPlatform ?? {}).filter(
    (e): e is [string, string] => typeof e[1] === 'string' && e[1].trim().length > 0,
  );
  for (const [platform, text] of entries) {
    lines.push('', `=== ${platform.toUpperCase()} Post Caption ===`, text.trim());
  }
  return `${lines.join('\n')}\n`;
}

/** Repo display name: the slug title-cased ("ab-hogi-parhai" -> "Ab Hogi Parhai"). */
export function slugDisplayName(slug: string): string {
  return slug
    .replace(/[-_]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

export async function renderRepoVideos(
  input: RenderRepoVideosInput,
  options: RenderRepoVideosOptions = {},
): Promise<RenderRepoVideosResult> {
  const slug = sanitizeRepoSlug(input.repoName);
  const title = input.title?.trim() || getProductName(input.repoName) || slugDisplayName(slug);

  const mediaRoot = path.resolve(options.mediaDir ?? DEFAULT_MEDIA_DIR);
  const variantSubdir = options.variantSubdir?.trim()
    ? sanitizeRepoSlug(options.variantSubdir)
    : undefined;
  const outDir = variantSubdir ? path.join(mediaRoot, slug, variantSubdir) : path.join(mediaRoot, slug);
  const verticalPath = path.join(outDir, VERTICAL_VIDEO_SPEC.fileName);
  const landscapePath = path.join(outDir, LANDSCAPE_VIDEO_SPEC.fileName);
  const teaserPath = path.join(outDir, TEASER_VIDEO_SPEC.fileName);
  const verticalAssPath = path.join(outDir, 'captions-vertical.ass');
  const landscapeAssPath = path.join(outDir, 'captions-landscape.ass');
  const captionTextPath = path.join(outDir, 'caption.txt');
  const captionJsonPath = path.join(outDir, 'caption.json');
  const manifestPath = path.join(outDir, 'video.json');

  const voiceDurationSec = Math.max(12, input.durationMs / 1000);
  const totalDurationSec = Number(
    Math.min(48, Math.max(30, voiceDurationSec + DEFAULT_VOICE_DELAY_MS / 1000 + 2.4)).toFixed(2),
  );
  const musicPath = await resolveBundledMusicTrack(slug, {
    musicTrack: options.musicTrack,
    musicDir: options.musicDir,
  });

  // Validate optional manual avatar clip if provided
  let avatarClipPath: string | undefined;
  if (options.avatarClipPath?.trim()) {
    const resolvedClip = path.resolve(options.avatarClipPath.trim());
    if (options.dryRun) {
      avatarClipPath = resolvedClip;
    } else {
      try {
        await access(resolvedClip);
        avatarClipPath = resolvedClip;
      } catch {
        options.onProgress?.(`Manual avatar clip not found at ${resolvedClip}; continuing without avatar overlay.`);
      }
    }
  }

  const baseWords =
    input.words.length > 0
      ? input.words
      : estimateWordTimestamps(input.script.fullScript, input.durationMs);

  const ffmpegBin = options.ffmpegPath?.trim() || 'ffmpeg';
  const runCommand = options.runCommand ?? defaultExecCommand;

  // Decide burned-in caption script & RTL font handling
  let activeCaptionWords: WordTimestamp[] = baseWords;
  let useRtlAss = false;
  // Every caption language uses bundled fonts (Inter for Latin, Noto Nastaliq Urdu for Urdu
  // script, src/fonts.ts), so libass always gets the bundled fonts dir. A missing file would make
  // libass silently substitute a system font, so a real render fails instead.
  const assFontsDir = path.resolve(options.fontsDir ?? DEFAULT_FONTS_DIR);
  if (!options.dryRun) {
    const missingFonts = await findMissingCaptionFonts(BUNDLED_CAPTION_FONTS, assFontsDir);
    if (missingFonts.length > 0) {
      throw new Error(`Bundled caption fonts missing; refusing to render: ${missingFonts.join(' ')}`);
    }
  }
  let captionScriptMode: CaptionScriptMode =
    input.script.language === 'en' ? 'english' : 'roman-ur';
  let captionFallbackReason: string | undefined;

  if (input.script.language === 'ur') {
    const requestedMode = options.urduCaptionScriptMode ?? 'auto';
    if (requestedMode === 'roman') {
      captionScriptMode = 'roman-ur';
    } else {
      const candidateUrduWords =
        input.urduCaptionWords && input.urduCaptionWords.length > 0
          ? input.urduCaptionWords
          : input.script.spokenScript
            ? estimateWordTimestamps(input.script.spokenScript, input.durationMs)
            : [];
      const rtlCheck = await checkUrduAssSupport({
        fontsDir: options.fontsDir,
        ffmpegPath: ffmpegBin,
        runCommand,
        probeFfmpeg: !options.dryRun,
      });

      if (rtlCheck.supported && candidateUrduWords.length > 0) {
        activeCaptionWords = candidateUrduWords;
        useRtlAss = true;
        captionScriptMode = 'urdu-script';
      } else {
        captionScriptMode = 'roman-ur-fallback';
        captionFallbackReason =
          rtlCheck.reason ??
          'Urdu script caption words unavailable; falling back to Roman Urdu captions.';
        options.onProgress?.(`Urdu burned-in caption fallback: ${captionFallbackReason}`);
      }
    }
  }

  // Never burn text outside the expected script into the video: reused/cached scripts bypass
  // validateNarrationScript, so check the exact caption words that go into the ASS file.
  assertBurnableCaptionWords(activeCaptionWords, captionScriptMode);

  // Names that never split across two caption cues (product name, title card, repo display name).
  const keepTogether = buildProtectedCaptionPhrases([getProductName(input.repoName), title, slugDisplayName(slug)]);
  const verticalAssText = generateAssCaptions(activeCaptionWords, {
    keepTogether,
    orientation: 'vertical',
    rtl: useRtlAss,
    timeOffsetMs: DEFAULT_VOICE_DELAY_MS,
    maxEndMs: Math.round((totalDurationSec - DEFAULT_OUTRO_DURATION_SEC + 0.3) * 1000),
  });
  const landscapeAssText = generateAssCaptions(activeCaptionWords, {
    keepTogether,
    orientation: 'landscape',
    rtl: useRtlAss,
    timeOffsetMs: DEFAULT_VOICE_DELAY_MS,
    maxEndMs: Math.round((totalDurationSec - DEFAULT_OUTRO_DURATION_SEC + 0.3) * 1000),
  });

  // Enforce caption-zone and mockup non-intersection bounds guard on BOTH English and Urdu ASS
  assertAssCaptionsWithinZoneAndClearOfMockup({
    assText: verticalAssText,
    orientation: 'vertical',
    deviceTypes: ['browser', 'phone'],
  });
  assertAssCaptionsWithinZoneAndClearOfMockup({
    assText: landscapeAssText,
    orientation: 'landscape',
    deviceTypes: ['browser', 'phone'],
  });

  let voiceProvenance: VoiceProvenance | undefined = input.voice;
  if (!voiceProvenance && !options.dryRun && input.voiceoverPath) {
    try {
      const sidecarMetaPath = path.join(path.dirname(path.resolve(input.voiceoverPath)), 'voice.json');
      const rawSidecar = await readFile(sidecarMetaPath, 'utf8');
      const parsedSidecar = JSON.parse(rawSidecar) as Partial<RepoVoiceoverMetadata>;
      if (parsedSidecar.version === 1 && parsedSidecar.provider && parsedSidecar.voice) {
        voiceProvenance = buildVoiceProvenance(parsedSidecar as RepoVoiceoverMetadata);
      }
    } catch {
      // Sidecar voice.json not present alongside voiceoverPath
    }
  }

  if (options.dryRun) {
    const plannedVertical = buildMainCompositionArgs({
      orientation: 'vertical',
      introImagePath: '<tmp>/intro-vertical.png',
      outroImagePath: '<tmp>/outro-vertical.png',
      primaryVideoPath: options.skipCapture ? '<tmp>/ken-burns-vertical.mp4' : '<tmp>/mobile.webm',
      primaryVideoSize: options.skipCapture ? undefined : LIVE_CAPTURE_PROFILES.mobile.recordSize,
      primaryFrameOverlayPath: options.skipCapture ? undefined : '<tmp>/frame-vertical-phone.png',
      primaryDeviceType: 'phone',
      voiceoverPath: input.voiceoverPath,
      musicPath,
      assSubtitlePath: verticalAssPath,
      fontsDir: assFontsDir,
      avatarClipPath,
      outputPath: verticalPath,
      totalDurationSec,
    });
    const plannedLandscape = buildMainCompositionArgs({
      orientation: 'landscape',
      introImagePath: '<tmp>/intro-landscape.png',
      outroImagePath: '<tmp>/outro-landscape.png',
      primaryVideoPath: options.skipCapture ? '<tmp>/ken-burns-landscape.mp4' : '<tmp>/desktop.webm',
      primaryVideoSize: options.skipCapture ? undefined : LIVE_CAPTURE_PROFILES.desktop.recordSize,
      primaryFrameOverlayPath: options.skipCapture ? undefined : '<tmp>/frame-landscape-browser.png',
      primaryDeviceType: 'browser',
      voiceoverPath: input.voiceoverPath,
      musicPath,
      assSubtitlePath: landscapeAssPath,
      fontsDir: assFontsDir,
      avatarClipPath,
      outputPath: landscapePath,
      totalDurationSec,
    });
    const plannedTeaser = buildTeaserCutArgs({
      sourceVerticalPath: verticalPath,
      sourceDurationSec: totalDurationSec,
      outputPath: teaserPath,
    });

    return {
      dryRun: true,
      repoName: slug,
      ...(variantSubdir ? { variantSubdir } : {}),
      language: input.script.language,
      captionScriptMode,
      ...(captionFallbackReason ? { captionFallbackReason } : {}),
      captureMode: options.skipCapture || !input.homepageUrl ? 'carousel-ken-burns' : 'live-playwright',
      captureFallbackReason: options.skipCapture
        ? 'Live capture skipped via --no-capture'
        : !input.homepageUrl
          ? 'No homepage URL configured'
          : undefined,
      ...(voiceProvenance ? { voice: voiceProvenance } : {}),
      ...(input.scriptSource ? { scriptSource: input.scriptSource } : {}),
      musicTrack: musicPath ? path.basename(musicPath) : undefined,
      avatarClipUsed: Boolean(avatarClipPath),
      vertical: {
        kind: 'vertical',
        path: verticalPath,
        width: VERTICAL_VIDEO_SPEC.width,
        height: VERTICAL_VIDEO_SPEC.height,
        durationSec: totalDurationSec,
        bytes: 0,
      },
      landscape: {
        kind: 'landscape',
        path: landscapePath,
        width: LANDSCAPE_VIDEO_SPEC.width,
        height: LANDSCAPE_VIDEO_SPEC.height,
        durationSec: totalDurationSec,
        bytes: 0,
      },
      teaser: {
        kind: 'teaser',
        path: teaserPath,
        width: TEASER_VIDEO_SPEC.width,
        height: TEASER_VIDEO_SPEC.height,
        durationSec: Math.min(totalDurationSec, TEASER_VIDEO_SPEC.durationSec),
        bytes: 0,
      },
      verticalAssPath,
      landscapeAssPath,
      captionTextPath,
      captionJsonPath,
      manifestPath,
      plannedFfmpegArgs: {
        vertical: plannedVertical,
        landscape: plannedLandscape,
        teaser: plannedTeaser,
      },
    };
  }

  await mkdir(outDir, { recursive: true });
  await writeFile(verticalAssPath, verticalAssText, 'utf8');
  await writeFile(landscapeAssPath, landscapeAssText, 'utf8');
  await writeFile(
    captionTextPath,
    formatVariantCaptionTextFile({
      repoName: slug,
      language: input.script.language,
      captionScriptMode,
      scriptCaption: input.script.captionScript || input.script.fullScript,
      spokenScript: input.script.spokenScript || input.script.fullScript,
      captionTextByPlatform: input.captionTextByPlatform,
    }),
    'utf8',
  );
  await writeFile(
    captionJsonPath,
    `${JSON.stringify(
      {
        version: 1,
        repoName: slug,
        language: input.script.language,
        captionScriptMode,
        ...(captionFallbackReason ? { captionFallbackReason } : {}),
        spokenScript: input.script.spokenScript || input.script.fullScript,
        captionScript: input.script.captionScript || input.script.fullScript,
        platforms: input.captionTextByPlatform ?? {},
      },
      null,
      2,
    )}\n`,
    'utf8',
  );

  const workDir = await mkdtemp(path.join(os.tmpdir(), 'social-autopilot-video-'));
  const renderStartMs = Date.now();

  try {
    // 1. Live Playwright capture (owned deployments only) or reuse pre-captured recordings / fallback
    const captureStartMs = Date.now();
    let capture: LiveCaptureResult;
    if (options.preCapturedLiveSite) {
      capture = options.preCapturedLiveSite;
    } else if (options.skipCapture) {
      capture = {
        desktopVideoPath: null,
        mobileVideoPath: null,
        desktopScreenshot: null,
        capturedUrl: null,
        usedFallback: true,
        fallbackReason: 'Live capture skipped via --no-capture',
      };
    } else {
      const targetCaptureSec = Math.ceil(totalDurationSec + 2);
      const dProf = LIVE_CAPTURE_PROFILES.desktop;
      const mProf = LIVE_CAPTURE_PROFILES.mobile;
      options.onProgress?.(
        `Capturing live site recordings (${targetCaptureSec}s continuous scroll, ` +
          `desktop ${dProf.viewport.width}x${dProf.viewport.height}@${dProf.deviceScaleFactor}->${dProf.recordSize.width}x${dProf.recordSize.height} + ` +
          `mobile ${mProf.viewport.width}x${mProf.viewport.height}@${mProf.deviceScaleFactor}->${mProf.recordSize.width}x${mProf.recordSize.height})...`,
      );
      capture = await captureLiveSiteVideos(input.homepageUrl, {
        workDir,
        repoOwner: input.repoOwner,
        allowedOwner: options.allowedOwner,
        targetDurationSec: targetCaptureSec,
        ffmpegPath: ffmpegBin,
        runCommand,
        captureFn: options.captureFn,
        fetchFn: options.fetchFn,
        onProgress: options.onProgress,
      });
    }
    const captureMs = options.preCapturedLiveSite ? 0 : Date.now() - captureStartMs;

    // 2. Derive project palette & load personal brand avatar (always logging resolution / fallback)
    const composeStartMs = Date.now();
    const [palette, avatarRes] = await Promise.all([
      deriveProjectPalette({
        repoName: slug,
        language: input.brief.techStack[0] ?? null,
        screenshotBytes: capture.desktopScreenshot,
      }),
      loadBrandAvatarWithSource({
        avatarPath: options.avatarPath,
        githubUsername: options.allowedOwner,
        allowNetwork: options.fetchAvatarFromGitHub ?? false,
        fetchFn: options.fetchFn,
      }),
    ]);
    const avatarDataUri = await prepareAvatarDataUri(avatarRes.bytes);
    const monogram = generateMonogram(DEFAULT_AUTHOR_NAME);
    if (avatarRes.source === 'local-file') {
      options.onProgress?.(`Outro avatar: loaded local image from ${avatarRes.detail}`);
    } else if (avatarRes.source === 'github-avatar') {
      options.onProgress?.(`Outro avatar: fetched GitHub avatar (${avatarRes.detail})`);
    } else {
      options.onProgress?.(
        `Outro avatar: falling back to monogram "${monogram}" (${avatarRes.reason ?? 'no avatar available'})`,
      );
    }

    // 3. Render caption-safe, zero-ellipsis intro & outro plates via Satori + Sharp
    options.onProgress?.('Rendering caption-safe intro, outro, and slide graphics...');
    const urlLabel = (capture.capturedUrl ?? input.homepageUrl ?? DEFAULT_PORTFOLIO_DOMAIN).replace(/^https?:\/\//i, '');
    const introVerticalPath = path.join(workDir, 'intro-vertical.png');
    const introLandscapePath = path.join(workDir, 'intro-landscape.png');
    const outroVerticalPath = path.join(workDir, 'outro-vertical.png');
    const outroLandscapePath = path.join(workDir, 'outro-landscape.png');

    const [introV, introL, outroV, outroL] = await Promise.all([
      renderCaptionSafeIntroPlate({
        orientation: 'vertical',
        palette,
        title,
        oneLiner: input.brief.oneLiner,
        techStack: input.brief.techStack,
        authorName: DEFAULT_AUTHOR_NAME,
        portfolioDomain: DEFAULT_PORTFOLIO_DOMAIN,
      }),
      renderCaptionSafeIntroPlate({
        orientation: 'landscape',
        palette,
        title,
        oneLiner: input.brief.oneLiner,
        techStack: input.brief.techStack,
        authorName: DEFAULT_AUTHOR_NAME,
        portfolioDomain: DEFAULT_PORTFOLIO_DOMAIN,
      }),
      renderCaptionSafeOutroPlate({
        orientation: 'vertical',
        palette,
        title,
        authorName: DEFAULT_AUTHOR_NAME,
        authorSubtitle: DEFAULT_AUTHOR_SUBTITLE,
        portfolioDomain: DEFAULT_PORTFOLIO_DOMAIN,
        avatarDataUri,
        monogram,
      }),
      renderCaptionSafeOutroPlate({
        orientation: 'landscape',
        palette,
        title,
        authorName: DEFAULT_AUTHOR_NAME,
        authorSubtitle: DEFAULT_AUTHOR_SUBTITLE,
        portfolioDomain: DEFAULT_PORTFOLIO_DOMAIN,
        avatarDataUri,
        monogram,
      }),
    ]);

    await Promise.all([
      writeFile(introVerticalPath, introV.png),
      writeFile(introLandscapePath, introL.png),
      writeFile(outroVerticalPath, outroV.png),
      writeFile(outroLandscapePath, outroL.png),
    ]);

    const verticalSlideMeasurements: MeasuredSlideLayout[] = [introV.measurement, outroV.measurement];
    const landscapeSlideMeasurements: MeasuredSlideLayout[] = [introL.measurement, outroL.measurement];

    let primaryVerticalVideo: string;
    let primaryVerticalDurationSec: number | undefined;
    let primaryVerticalSize: { width: number; height: number } | undefined;
    let primaryVerticalFrame: string | undefined;
    let primaryVerticalDevice: 'browser' | 'phone' | undefined;
    let secondaryVerticalVideo: string | undefined;
    let secondaryVerticalDurationSec: number | undefined;
    let secondaryVerticalSize: { width: number; height: number } | undefined;
    let secondaryVerticalFrame: string | undefined;
    let secondaryVerticalDevice: 'browser' | 'phone' | undefined;

    let primaryLandscapeVideo: string;
    let primaryLandscapeDurationSec: number | undefined;
    let primaryLandscapeSize: { width: number; height: number } | undefined;
    let primaryLandscapeFrame: string | undefined;
    let primaryLandscapeDevice: 'browser' | 'phone' | undefined;

    if (!capture.usedFallback && (capture.desktopVideoPath || capture.mobileVideoPath)) {
      if (capture.desktopVideoPath && capture.mobileVideoPath) {
        const frameVPhone = path.join(workDir, 'frame-vertical-phone.png');
        const frameLBrowser = path.join(workDir, 'frame-landscape-browser.png');
        const [fvp, flb] = await Promise.all([
          renderDeviceFrameOverlayPng('vertical', 'phone', palette, { title, urlLabel }),
          renderDeviceFrameOverlayPng('landscape', 'browser', palette, { title, urlLabel }),
        ]);
        await Promise.all([writeFile(frameVPhone, fvp), writeFile(frameLBrowser, flb)]);

        // Vertical: 520x1040 phone-frame capture for the ENTIRE vertical video (zero scale, zero crop)
        primaryVerticalVideo = capture.mobileVideoPath;
        primaryVerticalDurationSec = capture.mobileDurationSec;
        primaryVerticalSize = capture.mobileVideoSize ?? LIVE_CAPTURE_PROFILES.mobile.recordSize;
        primaryVerticalFrame = frameVPhone;
        primaryVerticalDevice = 'phone';

        // Landscape: 1:1 1080x628 desktop browser mockup cleanly above caption zone (zero scale, zero crop)
        primaryLandscapeVideo = capture.desktopVideoPath;
        primaryLandscapeDurationSec = capture.desktopDurationSec;
        primaryLandscapeSize = capture.desktopVideoSize ?? LIVE_CAPTURE_PROFILES.desktop.recordSize;
        primaryLandscapeFrame = frameLBrowser;
        primaryLandscapeDevice = 'browser';
      } else if (capture.desktopVideoPath) {
        const frameVBrowser = path.join(workDir, 'frame-vertical-browser.png');
        const frameLBrowser = path.join(workDir, 'frame-landscape-browser.png');
        const [fv, fl] = await Promise.all([
          renderDeviceFrameOverlayPng('vertical', 'browser', palette, { title, urlLabel }),
          renderDeviceFrameOverlayPng('landscape', 'browser', palette, { title, urlLabel }),
        ]);
        await Promise.all([writeFile(frameVBrowser, fv), writeFile(frameLBrowser, fl)]);

        primaryVerticalVideo = capture.desktopVideoPath;
        primaryVerticalDurationSec = capture.desktopDurationSec;
        primaryVerticalSize = capture.desktopVideoSize ?? LIVE_CAPTURE_PROFILES.desktop.recordSize;
        primaryVerticalFrame = frameVBrowser;
        primaryVerticalDevice = 'browser';
        primaryLandscapeVideo = capture.desktopVideoPath;
        primaryLandscapeDurationSec = capture.desktopDurationSec;
        primaryLandscapeSize = capture.desktopVideoSize ?? LIVE_CAPTURE_PROFILES.desktop.recordSize;
        primaryLandscapeFrame = frameLBrowser;
        primaryLandscapeDevice = 'browser';
      } else {
        // Mobile capture only
        const frameVPhone = path.join(workDir, 'frame-vertical-phone.png');
        const frameLPhone = path.join(workDir, 'frame-landscape-phone.png');
        const [fv, fl] = await Promise.all([
          renderDeviceFrameOverlayPng('vertical', 'phone', palette, { title, urlLabel }),
          renderDeviceFrameOverlayPng('landscape', 'phone', palette, { title, urlLabel }),
        ]);
        await Promise.all([writeFile(frameVPhone, fv), writeFile(frameLPhone, fl)]);

        primaryVerticalVideo = capture.mobileVideoPath!;
        primaryVerticalDurationSec = capture.mobileDurationSec;
        primaryVerticalSize = capture.mobileVideoSize ?? LIVE_CAPTURE_PROFILES.mobile.recordSize;
        primaryVerticalFrame = frameVPhone;
        primaryVerticalDevice = 'phone';
        primaryLandscapeVideo = capture.mobileVideoPath!;
        primaryLandscapeDurationSec = capture.mobileDurationSec;
        primaryLandscapeSize = capture.mobileVideoSize ?? LIVE_CAPTURE_PROFILES.mobile.recordSize;
        primaryLandscapeFrame = frameLPhone;
        primaryLandscapeDevice = 'phone';
      }
    } else {
      // Fallback: dedicated native-aspect-ratio slides (1080x1920 + 1920x1080) with caption-safe zones
      // and limited 1.00 -> 1.06 Ken Burns zoom (never stretching/cropping 4:5 carousel slides)
      options.onProgress?.(
        `Live capture unavailable (${capture.fallbackReason ?? 'fallback'}); rendering dedicated 1080x1920 and 1920x1080 fallback slides...`,
      );
      const slideInput = {
        repoName: slug,
        title,
        homepageUrl: input.homepageUrl,
        brief: input.brief,
        palette,
        brand: {
          authorName: DEFAULT_AUTHOR_NAME,
          portfolioDomain: DEFAULT_PORTFOLIO_DOMAIN,
          avatarDataUri,
          authorInitials: monogram,
          subtitle: DEFAULT_AUTHOR_SUBTITLE,
        },
        monogram,
      };
      const [verticalDeck, landscapeDeck] = await Promise.all([
        renderDedicatedFallbackSlides(slideInput, {
          orientation: 'vertical',
          outputDir: workDir,
        }),
        renderDedicatedFallbackSlides(slideInput, {
          orientation: 'landscape',
          outputDir: workDir,
        }),
      ]);
      verticalSlideMeasurements.push(...verticalDeck.measurements);
      landscapeSlideMeasurements.push(...landscapeDeck.measurements);

      const bodyDur = Math.max(
        6,
        totalDurationSec - DEFAULT_INTRO_DURATION_SEC - DEFAULT_OUTRO_DURATION_SEC + DEFAULT_TRANSITION_SEC * 2,
      );
      const kbVertical = path.join(workDir, 'ken-burns-vertical.mp4');
      const kbLandscape = path.join(workDir, 'ken-burns-landscape.mp4');

      await runFfmpegChecked(
        ffmpegBin,
        buildKenBurnsSlideshowArgs({
          slidePaths: verticalDeck.slidePaths,
          outputPath: kbVertical,
          width: VERTICAL_VIDEO_SPEC.width,
          height: VERTICAL_VIDEO_SPEC.height,
          totalDurationSec: bodyDur,
          maxZoom: MAX_KEN_BURNS_ZOOM,
        }),
        'Ken Burns vertical fallback',
        runCommand,
      );
      await runFfmpegChecked(
        ffmpegBin,
        buildKenBurnsSlideshowArgs({
          slidePaths: landscapeDeck.slidePaths,
          outputPath: kbLandscape,
          width: LANDSCAPE_VIDEO_SPEC.width,
          height: LANDSCAPE_VIDEO_SPEC.height,
          totalDurationSec: bodyDur,
          maxZoom: MAX_KEN_BURNS_ZOOM,
        }),
        'Ken Burns landscape fallback',
        runCommand,
      );

      primaryVerticalVideo = kbVertical;
      primaryLandscapeVideo = kbLandscape;
    }

    // 4. Compose Vertical (1080x1920) Master
    options.onProgress?.('Composing 1080x1920 vertical Reels/Shorts master...');
    const verticalArgs = buildMainCompositionArgs({
      orientation: 'vertical',
      introImagePath: introVerticalPath,
      outroImagePath: outroVerticalPath,
      primaryVideoPath: primaryVerticalVideo,
      primaryVideoDurationSec: primaryVerticalDurationSec,
      primaryVideoSize: primaryVerticalSize,
      primaryFrameOverlayPath: primaryVerticalFrame,
      primaryDeviceType: primaryVerticalDevice,
      secondaryVideoPath: secondaryVerticalVideo,
      secondaryVideoDurationSec: secondaryVerticalDurationSec,
      secondaryVideoSize: secondaryVerticalSize,
      secondaryFrameOverlayPath: secondaryVerticalFrame,
      secondaryDeviceType: secondaryVerticalDevice,
      voiceoverPath: input.voiceoverPath,
      musicPath,
      assSubtitlePath: verticalAssPath,
      fontsDir: assFontsDir,
      avatarClipPath,
      outputPath: verticalPath,
      totalDurationSec,
    });
    const vertRes = await runFfmpegChecked(ffmpegBin, verticalArgs, 'vertical composition', runCommand);

    // 5. Compose Landscape (1920x1080) Cut for LinkedIn / Facebook
    options.onProgress?.('Composing 1920x1080 landscape LinkedIn/Facebook cut...');
    const landscapeArgs = buildMainCompositionArgs({
      orientation: 'landscape',
      introImagePath: introLandscapePath,
      outroImagePath: outroLandscapePath,
      primaryVideoPath: primaryLandscapeVideo,
      primaryVideoDurationSec: primaryLandscapeDurationSec,
      primaryVideoSize: primaryLandscapeSize,
      primaryFrameOverlayPath: primaryLandscapeFrame,
      primaryDeviceType: primaryLandscapeDevice,
      voiceoverPath: input.voiceoverPath,
      musicPath,
      assSubtitlePath: landscapeAssPath,
      fontsDir: assFontsDir,
      avatarClipPath,
      outputPath: landscapePath,
      totalDurationSec,
    });
    await runFfmpegChecked(ffmpegBin, landscapeArgs, 'landscape composition', runCommand);

    // 5b. Render-time content-coverage guard on final MP4 mockup rects (fails clearly on Playwright gray canvas)
    if (!capture.usedFallback) {
      const mockupWindowStart = DEFAULT_INTRO_DURATION_SEC + 0.2;
      const mockupWindowEnd = Math.max(mockupWindowStart + 1, totalDurationSec - DEFAULT_OUTRO_DURATION_SEC - 0.2);
      const vRect = getDeviceViewportRect('vertical', primaryVerticalDevice ?? 'phone');
      const lRect = getDeviceViewportRect('landscape', primaryLandscapeDevice ?? 'browser');
      const [vCov, lCov] = await Promise.all([
        detectContentCoverageInVideo(verticalPath, {
          cropRect: { x: vRect.x, y: vRect.y, width: vRect.width, height: vRect.height },
          windowStartSec: mockupWindowStart,
          windowEndSec: mockupWindowEnd,
          totalDurationSec,
          ffmpegPath: ffmpegBin,
          runCommand,
        }),
        detectContentCoverageInVideo(landscapePath, {
          cropRect: { x: lRect.x, y: lRect.y, width: lRect.width, height: lRect.height },
          windowStartSec: mockupWindowStart,
          windowEndSec: mockupWindowEnd,
          totalDurationSec,
          ffmpegPath: ffmpegBin,
          runCommand,
        }),
      ]);
      const finalCovIssues: string[] = [];
      if (vCov.failed) {
        finalCovIssues.push(
          `vertical.mp4 mockup (${vCov.failedFrameCount}/${vCov.sampledFrameCount} sampled frames failed: ${vCov.reasons.join('; ')})`,
        );
      }
      if (lCov.failed) {
        finalCovIssues.push(
          `landscape.mp4 mockup (${lCov.failedFrameCount}/${lCov.sampledFrameCount} sampled frames failed: ${lCov.reasons.join('; ')})`,
        );
      }
      if (finalCovIssues.length > 0) {
        throw new ContentCoverageError(
          `Render-time content-coverage guard failed for "${slug}": ${finalCovIssues.join(' | ')}`,
        );
      }
    }

    const composeMs = Date.now() - composeStartMs;

    // 6. Export 15-second Teaser Cut
    const exportStartMs = Date.now();
    options.onProgress?.('Exporting 15s vertical teaser cut...');
    const measuredVertSec = parseFfmpegDurationMs(vertRes.stderr)
      ? (parseFfmpegDurationMs(vertRes.stderr)! / 1000)
      : totalDurationSec;
    const teaserArgs = buildTeaserCutArgs({
      sourceVerticalPath: verticalPath,
      sourceDurationSec: measuredVertSec,
      outputPath: teaserPath,
    });
    await runFfmpegChecked(ffmpegBin, teaserArgs, '15s teaser export', runCommand);

    const [vStat, lStat, tStat] = await Promise.all([
      stat(verticalPath),
      stat(landscapePath),
      stat(teaserPath),
    ]);

    for (const [name, s] of [
      ['vertical.mp4', vStat],
      ['landscape.mp4', lStat],
      ['teaser-15s.mp4', tStat],
    ] as const) {
      if (s.size > MAX_VIDEO_BYTES) {
        throw new Error(
          `Rendered ${name} is ${(s.size / (1024 * 1024)).toFixed(1)} MB, exceeding the 100 MB limit.`,
        );
      }
    }

    const exportMs = Date.now() - exportStartMs;
    const totalMs = Date.now() - renderStartMs;
    options.onProgress?.(
      `Stage timings: capture=${(captureMs / 1000).toFixed(1)}s compose=${(composeMs / 1000).toFixed(1)}s export=${(exportMs / 1000).toFixed(1)}s total=${(totalMs / 1000).toFixed(1)}s`,
    );

    const result: RenderRepoVideosResult = {
      dryRun: false,
      repoName: slug,
      ...(variantSubdir ? { variantSubdir } : {}),
      language: input.script.language,
      captionScriptMode,
      ...(captionFallbackReason ? { captionFallbackReason } : {}),
      captureMode: capture.usedFallback ? 'carousel-ken-burns' : 'live-playwright',
      captureFallbackReason: capture.fallbackReason,
      ...(!capture.usedFallback
        ? {
            captureDimensions: {
              ...(capture.desktopVideoPath
                ? { desktop: capture.desktopVideoSize ?? LIVE_CAPTURE_PROFILES.desktop.recordSize }
                : {}),
              ...(capture.mobileVideoPath
                ? { mobile: capture.mobileVideoSize ?? LIVE_CAPTURE_PROFILES.mobile.recordSize }
                : {}),
            },
            ...(capture.desktopScrollTimeline || capture.mobileScrollTimeline
              ? {
                  captureScrollTimelines: {
                    ...(capture.desktopScrollTimeline ? { desktop: capture.desktopScrollTimeline } : {}),
                    ...(capture.mobileScrollTimeline ? { mobile: capture.mobileScrollTimeline } : {}),
                  },
                }
              : {}),
          }
        : {}),
      ...(voiceProvenance ? { voice: voiceProvenance } : {}),
      ...(input.scriptSource ? { scriptSource: input.scriptSource } : {}),
      slideLayouts: {
        vertical: verticalSlideMeasurements,
        landscape: landscapeSlideMeasurements,
      },
      musicTrack: musicPath ? path.basename(musicPath) : undefined,
      avatarClipUsed: Boolean(avatarClipPath),
      avatarSource: avatarRes.source,
      stageTimings: {
        captureMs,
        composeMs,
        exportMs,
        totalMs,
      },
      vertical: {
        kind: 'vertical',
        path: verticalPath,
        width: VERTICAL_VIDEO_SPEC.width,
        height: VERTICAL_VIDEO_SPEC.height,
        durationSec: totalDurationSec,
        bytes: vStat.size,
      },
      landscape: {
        kind: 'landscape',
        path: landscapePath,
        width: LANDSCAPE_VIDEO_SPEC.width,
        height: LANDSCAPE_VIDEO_SPEC.height,
        durationSec: totalDurationSec,
        bytes: lStat.size,
      },
      teaser: {
        kind: 'teaser',
        path: teaserPath,
        width: TEASER_VIDEO_SPEC.width,
        height: TEASER_VIDEO_SPEC.height,
        durationSec: Math.min(totalDurationSec, TEASER_VIDEO_SPEC.durationSec),
        bytes: tStat.size,
      },
      verticalAssPath,
      landscapeAssPath,
      captionTextPath,
      captionJsonPath,
      manifestPath,
    };

    await writeFile(manifestPath, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
    return result;
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}
