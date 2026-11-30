import { execFile as execFileCallback } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { Resvg } from '@resvg/resvg-js';
import satori from 'satori';
import sharp from 'sharp';
import type { ProjectBrief } from './brief.js';
import {
  CAROUSEL_SLIDE_SPECS,
  DEFAULT_AUTHOR_NAME,
  DEFAULT_AUTHOR_SUBTITLE,
  DEFAULT_PORTFOLIO_DOMAIN,
  deriveProjectPalette,
  generateMonogram,
  generateProjectCards,
  loadGeistFonts,
  prepareAvatarDataUri,
  sanitizeRepoSlug,
  type CardPalette,
} from './card.js';
import { hashStringFnv1a } from './card-palette.js';
import { clampText, h } from './card-templates.js';
import { redactErrorMessage } from './redact.js';
import {
  checkRobotsTxtAllowed,
  DESKTOP_VIEWPORT,
  loadBrandAvatar,
  MOBILE_VIEWPORT,
  validateOwnedScreenshotTarget,
} from './screenshot.js';
import type { FetchLike } from './github.js';
import type { NarrationScript, VoiceLanguage } from './script.js';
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
export const DEFAULT_OUTRO_DURATION_SEC = 3.0;
export const DEFAULT_TRANSITION_SEC = 0.4;
export const DEFAULT_VOICE_DELAY_MS = 250;

export const DEFAULT_MUSIC_DIR = 'assets/music';
export const BUNDLED_CC0_TRACKS = ['soft-horizon.wav', 'pulse-minimal.wav'] as const;
export const DEFAULT_FONTS_DIR = 'assets/fonts';
export const BUNDLED_URDU_FONT_FILE = 'NotoNaskhArabic.ttf';
export const BUNDLED_URDU_FONT_FAMILY = 'Noto Naskh Arabic';

const UNICODE_RLM = '\u200F';
const UNICODE_RLI = '\u2067';
const UNICODE_PDI = '\u2069';

export type CaptionScriptMode = 'english' | 'urdu-script' | 'roman-ur' | 'roman-ur-fallback';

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
 * 1. Bundled OFL font (`assets/fonts/NotoNaskhArabic.ttf`) exists and is non-empty.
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

  try {
    const info = await stat(fontPath);
    if (!info.isFile() || info.size < 10_000) {
      return {
        supported: false,
        fontFamily: BUNDLED_URDU_FONT_FAMILY,
        reason: `Bundled Urdu OFL font "${fontPath}" is missing or empty.`,
      };
    }
  } catch {
    return {
      supported: false,
      fontFamily: BUNDLED_URDU_FONT_FAMILY,
      reason: `Bundled Urdu OFL font not found at "${fontPath}".`,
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
export const DEFAULT_CAPTURE_DESKTOP_MS = 14_000;
export const DEFAULT_CAPTURE_MOBILE_MS = 10_000;
export const DEFAULT_CAPTURE_OVERALL_TIMEOUT_MS = 45_000;

export const REELS_SAFE_MARGINS = {
  vertical: {
    marginL: 90,
    marginR: 150, // Clears right-side Instagram Reels / Shorts action rail
    marginV: 380, // Clears bottom Reels caption/CTA overlay
    fontSize: 64,
    maxWordsPerGroup: 4,
    maxCharsPerGroup: 24,
  },
  landscape: {
    marginL: 140,
    marginR: 140,
    marginV: 96,
    fontSize: 56,
    maxWordsPerGroup: 6,
    maxCharsPerGroup: 40,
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
  /** Enables RTL Urdu/Arabic bidi shaping (Encoding=-1, Noto Naskh Arabic default, RLM+RLI isolation, color-only highlight) */
  rtl?: boolean;
  /** Optional explicit ASS Encoding field (defaults to -1 when rtl=true, 1 otherwise) */
  encoding?: number;
  /** ASS BGR hex color for the currently spoken word (default warm bright gold &H0045E6FF&) */
  highlightColorAss?: string;
  /** ASS BGR hex color for surrounding words (default crisp white &H00FFFFFF&) */
  primaryColorAss?: string;
  maxWordsPerGroup?: number;
  maxCharsPerGroup?: number;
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
  options: { maxWordsPerGroup?: number; maxCharsPerGroup?: number } = {},
): CaptionPhraseGroup[] {
  const maxWords = Math.max(1, options.maxWordsPerGroup ?? 4);
  const maxChars = Math.max(10, options.maxCharsPerGroup ?? 24);
  const groups: CaptionPhraseGroup[] = [];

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

  for (const w of words) {
    const token = w.word.trim();
    if (!token) continue;
    const nextChars = charCount + (batch.length > 0 ? 1 : 0) + token.length;
    if (batch.length > 0 && (batch.length >= maxWords || nextChars > maxChars)) {
      flush();
    }
    batch.push({ word: token, startMs: w.startMs, endMs: w.endMs });
    charCount += (batch.length > 1 ? 1 : 0) + token.length;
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
  } = {},
): WordByWordCaptionCue[] {
  const offset = Math.round(options.timeOffsetMs ?? 0);
  const maxEndMs = options.maxEndMs !== undefined ? Math.round(options.maxEndMs) : undefined;
  const groups = groupWordsForCaptions(words, {
    maxWordsPerGroup: options.maxWordsPerGroup,
    maxCharsPerGroup: options.maxCharsPerGroup,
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
  const preset = REELS_SAFE_MARGINS[options.orientation];
  const isRtl = Boolean(options.rtl);
  const fontName = options.fontName ?? (isRtl ? BUNDLED_URDU_FONT_FAMILY : 'DejaVu Sans');
  const encoding = options.encoding ?? (isRtl ? -1 : 1);
  const primaryColor = options.primaryColorAss ?? '&H00FFFFFF&';
  const highlightColor = options.highlightColorAss ?? '&H0045E6FF&';

  const cues = buildWordByWordCaptionCues(words, {
    maxWordsPerGroup: options.maxWordsPerGroup ?? preset.maxWordsPerGroup,
    maxCharsPerGroup: options.maxCharsPerGroup ?? preset.maxCharsPerGroup,
    timeOffsetMs: options.timeOffsetMs,
    maxEndMs: options.maxEndMs,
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
    `Style: Caption,${fontName},${preset.fontSize},${primaryColor},${highlightColor},&H00080A0F&,&H96000000&,-1,0,0,0,100,100,0,0,1,${isVertical ? 5 : 4},3,2,${preset.marginL},${preset.marginR},${preset.marginV},${encoding}`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];

  const lines = cues.map((cue) => {
    const renderedWords = cue.words
      .map((w, idx) => {
        const escaped = escapeAssText(w.word);
        if (idx === cue.activeIndex) {
          if (isRtl) {
            // Color-only highlight without \r or \fscx so libass preserves RTL bidi direction and Arabic/Urdu glyph shaping
            return `{\\c${highlightColor}}${escaped}{\\c${primaryColor}}`;
          }
          return `{\\c${highlightColor}\\fscx108\\fscy108}${escaped}{\\r}`;
        }
        return escaped;
      })
      .join(' ');
    const lineText = isRtl ? `${UNICODE_RLM}${UNICODE_RLI}${renderedWords}${UNICODE_PDI}` : renderedWords;
    return `Dialogue: 0,${formatAssTimestamp(cue.startMs)},${formatAssTimestamp(cue.endMs)},Caption,,0,0,0,,${lineText}`;
  });

  return `${[...header, ...lines].join('\n')}\n`;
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

export interface LiveCaptureResult {
  desktopVideoPath: string | null;
  mobileVideoPath: string | null;
  desktopScreenshot: Buffer | null;
  capturedUrl: string | null;
  usedFallback: boolean;
  fallbackReason?: string;
  desktopError?: string;
  mobileError?: string;
}

export interface CaptureLiveSiteOptions {
  workDir: string;
  repoOwner?: string;
  allowedOwner?: string;
  navigationTimeoutMs?: number;
  desktopDurationMs?: number;
  mobileDurationMs?: number;
  overallTimeoutMs?: number;
  fetchFn?: FetchLike;
  /** Injectable capture implementation for unit tests */
  captureFn?: (
    url: string,
    opts: { workDir: string; navigationTimeoutMs: number; desktopDurationMs: number; mobileDurationMs: number },
  ) => Promise<{
    desktopVideoPath: string | null;
    mobileVideoPath: string | null;
    desktopScreenshot: Buffer | null;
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
  },
): Promise<{
  desktopVideoPath: string | null;
  mobileVideoPath: string | null;
  desktopScreenshot: Buffer | null;
  desktopError?: string;
  mobileError?: string;
}> {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
  });

  const recordRun = async (
    label: 'desktop' | 'mobile',
    viewport: { width: number; height: number },
    isMobile: boolean,
    maxDurationMs: number,
  ): Promise<{ videoPath: string | null; screenshot: Buffer | null; error?: string }> => {
    const runDir = path.join(options.workDir, `capture-${label}`);
    await mkdir(runDir, { recursive: true });

    const context = await browser.newContext({
      viewport,
      isMobile,
      hasTouch: isMobile,
      deviceScaleFactor: 1,
      ignoreHTTPSErrors: false,
      recordVideo: {
        dir: runDir,
        size: viewport,
      },
    });

    let page: Awaited<ReturnType<typeof context.newPage>> | undefined;
    let videoHandle: ReturnType<NonNullable<typeof page>['video']> = null;
    let screenshot: Buffer | null = null;

    try {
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

      // Navigate (prefer networkidle, fall back cleanly to domcontentloaded)
      try {
        await page.goto(url, { waitUntil: 'networkidle', timeout: options.navigationTimeoutMs });
      } catch {
        await page.goto(url, {
          waitUntil: 'domcontentloaded',
          timeout: Math.max(4_000, Math.floor(options.navigationTimeoutMs * 0.7)),
        });
      }

      await page.waitForTimeout(700);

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

      await page.waitForTimeout(400);

      // Capture a clean hero screenshot (used to derive palette if needed)
      if (label === 'desktop') {
        const shot = await page.screenshot({ type: 'png', fullPage: false }).catch(() => null);
        if (shot) screenshot = Buffer.from(shot);
      }

      // Scripted smooth scroll + safe hover/click walkthrough within bounded time budget
      const started = Date.now();
      const budgetMs = Math.max(4_000, maxDurationMs);

      const scrollInfo = (await page
        .evaluate(`({
          scrollHeight: document.documentElement.scrollHeight || document.body.scrollHeight || 0,
          viewportHeight: window.innerHeight || 900
        })`)
        .catch(() => ({ scrollHeight: viewport.height, viewportHeight: viewport.height }))) as {
        scrollHeight: number;
        viewportHeight: number;
      };

      const maxScroll = Math.max(0, scrollInfo.scrollHeight - scrollInfo.viewportHeight);
      const steps = maxScroll > 200 ? 5 : 2;
      const stepDelayMs = Math.max(800, Math.min(1800, Math.floor((budgetMs * 0.65) / steps)));

      // Hold hero briefly
      await page.waitForTimeout(1000);

      // Safe hover on up to 2 visible interactive non-form elements on desktop
      if (!isMobile && Date.now() - started < budgetMs - 2000) {
        const hoverTargets = (await page
          .evaluate(`(() => {
            const unsafeText = /\\b(?:sign\\s*in|sign\\s*up|log\\s*in|logout|delete|submit|pay|checkout|buy)\\b/i;
            const nodes = Array.from(document.querySelectorAll('a, button, [role="tab"], article, [class*="card" i]'));
            const rects = [];
            for (const el of nodes) {
              if (el.closest('form')) continue;
              const text = (el.textContent || '').trim();
              if (unsafeText.test(text)) continue;
              const r = el.getBoundingClientRect();
              if (r.width >= 60 && r.height >= 28 && r.top >= 40 && r.bottom <= window.innerHeight - 40) {
                rects.push({ x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) });
                if (rects.length >= 2) break;
              }
            }
            return rects;
          })()`)
          .catch(() => [])) as Array<{ x: number; y: number }>;

        for (const pt of hoverTargets) {
          if (Date.now() - started >= budgetMs - 1500) break;
          await page.mouse.move(pt.x, pt.y, { steps: 12 }).catch(() => {});
          await page.waitForTimeout(450);
        }
      }

      // Smoothly scroll through sections
      for (let step = 1; step <= steps; step += 1) {
        if (Date.now() - started >= budgetMs - 1000) break;
        const targetY = Math.round((maxScroll * step) / steps);
        await page
          .evaluate(`window.scrollTo({ top: ${targetY}, behavior: 'smooth' })`)
          .catch(() => {});
        await page.waitForTimeout(stepDelayMs);

        // Optionally click 1 safe read-only tab or disclosure toggle outside forms mid-scroll
        if (step === 2 && Date.now() - started < budgetMs - 1500) {
          await page
            .evaluate(`(() => {
              const unsafeText = /\\b(?:sign\\s*in|sign\\s*up|log\\s*in|logout|delete|submit|pay|checkout|buy)\\b/i;
              const candidates = Array.from(
                document.querySelectorAll('[role="tab"]:not([aria-selected="true"]), details > summary, button[aria-expanded="false"]')
              );
              for (const el of candidates) {
                if (el.closest('form')) continue;
                const text = (el.textContent || '').trim();
                if (unsafeText.test(text)) continue;
                const r = el.getBoundingClientRect();
                if (r.width > 20 && r.height > 16 && r.top >= 20 && r.bottom <= window.innerHeight - 20) {
                  el.click();
                  break;
                }
              }
            })()`)
            .catch(() => {});
          await page.waitForTimeout(600);
        }
      }

      // Glide smoothly back toward top hero for clean ending frame
      if (maxScroll > 200 && Date.now() - started < budgetMs - 600) {
        await page
          .evaluate(`window.scrollTo({ top: 0, behavior: 'smooth' })`)
          .catch(() => {});
        await page.waitForTimeout(800);
      }

      await page.close();
      await context.close();

      const recordedPath = videoHandle ? await videoHandle.path().catch(() => null) : null;
      if (recordedPath) {
        const info = await stat(recordedPath).catch(() => null);
        if (info && info.size > 1024) {
          return { videoPath: recordedPath, screenshot };
        }
      }
      return { videoPath: null, screenshot, error: `Playwright ${label} recording produced no usable video` };
    } catch (error) {
      const msg = redactErrorMessage(error).slice(0, 220);
      await context.close().catch(() => {});
      return { videoPath: null, screenshot, error: msg };
    }
  };

  try {
    const desktop = await recordRun('desktop', DESKTOP_VIEWPORT, false, options.desktopDurationMs);
    const mobile = await recordRun('mobile', MOBILE_VIEWPORT, true, options.mobileDurationMs);
    return {
      desktopVideoPath: desktop.videoPath,
      mobileVideoPath: mobile.videoPath,
      desktopScreenshot: desktop.screenshot,
      desktopError: desktop.error,
      mobileError: mobile.error,
    };
  } finally {
    await browser.close().catch(() => {});
  }
}

/**
 * Records an owned project's live website with Playwright (1440x900 desktop + 390x844 mobile),
 * enforcing ownership checks, robots.txt, read-only network/form locks, and hard timeouts.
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
  const desktopDurationMs = options.desktopDurationMs ?? DEFAULT_CAPTURE_DESKTOP_MS;
  const mobileDurationMs = options.mobileDurationMs ?? DEFAULT_CAPTURE_MOBILE_MS;
  const overallTimeoutMs = options.overallTimeoutMs ?? DEFAULT_CAPTURE_OVERALL_TIMEOUT_MS;
  const runner = options.captureFn ?? runPlaywrightVideoCapture;

  try {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const res = await Promise.race([
      runner(targetUrl.toString(), {
        workDir: options.workDir,
        navigationTimeoutMs,
        desktopDurationMs,
        mobileDurationMs,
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
    return {
      desktopVideoPath: res.desktopVideoPath,
      mobileVideoPath: res.mobileVideoPath,
      desktopScreenshot: res.desktopScreenshot,
      capturedUrl: hasAnyVideo ? targetUrl.toString() : null,
      usedFallback: !hasAnyVideo,
      fallbackReason: hasAnyVideo
        ? undefined
        : res.desktopError || res.mobileError || 'Playwright capture produced no video files',
      desktopError: res.desktopError,
      mobileError: res.mobileError,
    };
  } catch (error) {
    return {
      desktopVideoPath: null,
      mobileVideoPath: null,
      desktopScreenshot: null,
      capturedUrl: null,
      usedFallback: true,
      fallbackReason: `Playwright capture aborted cleanly: ${redactErrorMessage(error).slice(0, 220)}`,
    };
  }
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
      // Sleek centered mobile frame in vertical 1080x1920 safe zone (above y=1480 Reels UI)
      return { x: 256, y: 248, width: 568, height: 1120, borderRadius: 44 };
    }
    // Browser mockup framed cleanly in upper-middle vertical band (leaves room for large captions below)
    return { x: 56, y: 380, width: 968, height: 644, borderRadius: 20 };
  }

  // Landscape 1920x1080
  if (deviceType === 'phone') {
    return { x: 752, y: 112, width: 416, height: 820, borderRadius: 36 };
  }
  return { x: 210, y: 120, width: 1500, height: 840, borderRadius: 18 };
}

export interface KenBurnsSlideshowOptions {
  slidePaths: readonly string[];
  outputPath: string;
  width: number;
  height: number;
  totalDurationSec: number;
  fps?: number;
  transitionSec?: number;
}

/**
 * Builds strict ffmpeg argv for animating carousel slides with gentle Ken Burns zoom + crossfade
 * as a clean fallback whenever live site capture is unavailable.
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

  const args: string[] = ['-hide_banner', '-y'];
  for (const slidePath of options.slidePaths) {
    args.push('-loop', '1', '-t', perSlideSec.toFixed(2), '-i', slidePath);
  }

  const filterParts: string[] = [];
  for (let i = 0; i < count; i += 1) {
    // Alternate subtle zoom-in and gentle zoom-out across slides for kinetic motion
    const zoomExpr =
      i % 2 === 0
        ? `min(1.0+0.0007*on,1.10)`
        : `max(1.10-0.0007*on,1.0)`;
    filterParts.push(
      `[${i}:v]scale=${options.width * 2}:${options.height * 2}:force_original_aspect_ratio=increase,` +
        `crop=${options.width * 2}:${options.height * 2},` +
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
  /** Primary video clip (desktop Playwright capture OR Ken Burns fallback video) */
  primaryVideoPath: string;
  /** Frame overlay PNG with transparent rounded cutout for primary clip (omit for full-bleed Ken Burns) */
  primaryFrameOverlayPath?: string;
  primaryDeviceType?: 'browser' | 'phone';
  /** Optional secondary mobile Playwright clip + phone frame overlay */
  secondaryVideoPath?: string;
  secondaryFrameOverlayPath?: string;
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
  const outroDur = Math.min(4.0, Math.max(2.2, options.outroDurationSec ?? DEFAULT_OUTRO_DURATION_SEC));
  const voiceDelayMs = Math.max(0, Math.round(options.voiceDelayMs ?? DEFAULT_VOICE_DELAY_MS));
  const musicVol = options.musicVolume ?? 0.22;

  // Body spans everything between intro and outro (accounting for two xfade overlaps)
  const bodyTotalDur = Math.max(4, totalDur - introDur - outroDur + transition * 2);
  const hasSecondary = Boolean(options.secondaryVideoPath);
  const primaryBodyDur = hasSecondary ? Number((bodyTotalDur * 0.58 + transition * 0.5).toFixed(2)) : Number(bodyTotalDur.toFixed(2));
  const secondaryBodyDur = hasSecondary ? Number((bodyTotalDur * 0.42 + transition * 0.5).toFixed(2)) : 0;

  const args: string[] = ['-hide_banner', '-y'];
  let nextIdx = 0;

  // Input 0: Intro plate PNG
  const introIdx = nextIdx++;
  args.push('-loop', '1', '-t', introDur.toFixed(2), '-i', options.introImagePath);

  // Input 1: Primary video (looped seamlessly if shorter than body segment)
  const primaryVidIdx = nextIdx++;
  args.push('-stream_loop', '-1', '-t', primaryBodyDur.toFixed(2), '-i', options.primaryVideoPath);

  // Optional: Primary device frame overlay PNG
  let primaryFrameIdx: number | null = null;
  if (options.primaryFrameOverlayPath) {
    primaryFrameIdx = nextIdx++;
    args.push('-loop', '1', '-t', primaryBodyDur.toFixed(2), '-i', options.primaryFrameOverlayPath);
  }

  // Optional: Secondary mobile video + phone frame overlay PNG
  let secondaryVidIdx: number | null = null;
  let secondaryFrameIdx: number | null = null;
  if (hasSecondary && options.secondaryVideoPath) {
    secondaryVidIdx = nextIdx++;
    args.push('-stream_loop', '-1', '-t', secondaryBodyDur.toFixed(2), '-i', options.secondaryVideoPath);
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

  // 1. Animated Intro: crisp fade-in + subtle smooth zoom-in
  const introFrames = Math.max(fps, Math.round(introDur * fps));
  filters.push(
    `[${introIdx}:v]scale=${W}:${H},setsar=1,fps=${fps},` +
      `zoompan=z='min(1.0+0.0009*on,1.06)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${introFrames}:s=${W}x${H}:fps=${fps},` +
      `fade=t=in:st=0:d=0.45,format=yuv420p[v_intro]`,
  );

  // 2. Primary body segment (inside device frame with smooth subtle zoom, or full-bleed Ken Burns)
  if (primaryFrameIdx !== null) {
    const rect = getDeviceViewportRect(options.orientation, options.primaryDeviceType ?? 'browser');
    const zoomW = Math.round(rect.width * 1.08);
    const zoomH = Math.round(rect.height * 1.08);
    // Smooth sinusoidal slow zoom/pan on interesting areas inside the viewport
    filters.push(
      `color=c=0x090d16:s=${W}x${H}:r=${fps}:d=${primaryBodyDur.toFixed(2)}[p_bg]`,
      `[${primaryVidIdx}:v]fps=${fps},scale=${zoomW}:${zoomH}:force_original_aspect_ratio=increase,` +
        `crop=${rect.width}:${rect.height}:x='(iw-ow)/2+sin(t*0.55)*(iw-ow)*0.35':y='(ih-oh)/2+cos(t*0.4)*(ih-oh)*0.35',setsar=1[p_vid]`,
      `[p_bg][p_vid]overlay=x=${rect.x}:y=${rect.y}:shortest=1[p_comp]`,
      `[${primaryFrameIdx}:v]scale=${W}:${H},format=rgba[p_frame]`,
      `[p_comp][p_frame]overlay=0:0:shortest=1,trim=duration=${primaryBodyDur.toFixed(2)},setpts=PTS-STARTPTS,format=yuv420p[v_body_primary]`,
    );
  } else {
    filters.push(
      `[${primaryVidIdx}:v]fps=${fps},scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1,trim=duration=${primaryBodyDur.toFixed(2)},setpts=PTS-STARTPTS,format=yuv420p[v_body_primary]`,
    );
  }

  // 3. Optional Secondary mobile segment inside phone frame
  let bodyLabel = 'v_body_primary';
  let actualBodyDur = primaryBodyDur;

  if (secondaryVidIdx !== null) {
    const phoneRect = getDeviceViewportRect(options.orientation, 'phone');
    const pZoomW = Math.round(phoneRect.width * 1.06);
    const pZoomH = Math.round(phoneRect.height * 1.06);
    if (secondaryFrameIdx !== null) {
      filters.push(
        `color=c=0x090d16:s=${W}x${H}:r=${fps}:d=${secondaryBodyDur.toFixed(2)}[s_bg]`,
        `[${secondaryVidIdx}:v]fps=${fps},scale=${pZoomW}:${pZoomH}:force_original_aspect_ratio=increase,` +
          `crop=${phoneRect.width}:${phoneRect.height}:x='(iw-ow)/2':y='(ih-oh)/2+sin(t*0.5)*(ih-oh)*0.35',setsar=1[s_vid]`,
        `[s_bg][s_vid]overlay=x=${phoneRect.x}:y=${phoneRect.y}:shortest=1[s_comp]`,
        `[${secondaryFrameIdx}:v]scale=${W}:${H},format=rgba[s_frame]`,
        `[s_comp][s_frame]overlay=0:0:shortest=1,trim=duration=${secondaryBodyDur.toFixed(2)},setpts=PTS-STARTPTS,format=yuv420p[v_body_secondary]`,
      );
    } else {
      filters.push(
        `[${secondaryVidIdx}:v]fps=${fps},scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=0x090d16,setsar=1,trim=duration=${secondaryBodyDur.toFixed(2)},setpts=PTS-STARTPTS,format=yuv420p[v_body_secondary]`,
      );
    }

    const bodyXfadeOffset = Math.max(0.5, primaryBodyDur - transition);
    filters.push(
      `[v_body_primary][v_body_secondary]xfade=transition=slideleft:duration=${transition.toFixed(2)}:offset=${bodyXfadeOffset.toFixed(2)}[v_body_joined]`,
    );
    bodyLabel = 'v_body_joined';
    actualBodyDur = primaryBodyDur + secondaryBodyDur - transition;
  }

  // 4. Animated Outro (m-abdullah.me + avatar) with gentle fade-out at the very end
  const outroFrames = Math.max(fps, Math.round(outroDur * fps));
  const outroFadeOutStart = Math.max(0.5, outroDur - 0.55);
  filters.push(
    `[${outroIdx}:v]scale=${W}:${H},setsar=1,fps=${fps},` +
      `zoompan=z='min(1.0+0.0006*on,1.04)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${outroFrames}:s=${W}x${H}:fps=${fps},` +
      `fade=t=out:st=${outroFadeOutStart.toFixed(2)}:d=0.50,format=yuv420p[v_outro]`,
  );

  // 5. Crossfade Intro -> Body -> Outro
  const introOffset = Math.max(0.5, introDur - transition);
  const outroOffset = Math.max(introOffset + 1.0, introOffset + actualBodyDur - transition);
  filters.push(
    `[v_intro][${bodyLabel}]xfade=transition=fade:duration=${transition.toFixed(2)}:offset=${introOffset.toFixed(2)}[v_ib]`,
    `[v_ib][v_outro]xfade=transition=fade:duration=${transition.toFixed(2)}:offset=${outroOffset.toFixed(2)}[v_seq]`,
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

  const transition = Math.min(0.45, options.transitionSec ?? DEFAULT_TRANSITION_SEC);
  const outroTail = Math.min(3.2, Math.max(2.0, options.outroTailSec ?? 2.8));
  const headDur = Number((targetDur - outroTail + transition).toFixed(2));
  const tailStart = Math.max(headDur, Number((options.sourceDurationSec - outroTail).toFixed(2)));
  const xfadeOffset = Number((headDur - transition).toFixed(2));
  const audioFadeOutStart = Number((targetDur - 1.2).toFixed(2));

  const filterComplex = [
    `[0:v]trim=start=0:duration=${headDur.toFixed(2)},setpts=PTS-STARTPTS[vh]`,
    `[0:v]trim=start=${tailStart.toFixed(2)}:duration=${outroTail.toFixed(2)},setpts=PTS-STARTPTS[vt]`,
    `[vh][vt]xfade=transition=fade:duration=${transition.toFixed(2)}:offset=${xfadeOffset.toFixed(2)},format=yuv420p[v_out]`,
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

async function renderIntroPlatePng(
  orientation: VideoOrientation,
  palette: CardPalette,
  info: {
    title: string;
    oneLiner: string;
    techStack: readonly string[];
    authorName: string;
    portfolioDomain: string;
  },
): Promise<Buffer> {
  const isVertical = orientation === 'vertical';
  const width = isVertical ? VERTICAL_VIDEO_SPEC.width : LANDSCAPE_VIDEO_SPEC.width;
  const height = isVertical ? VERTICAL_VIDEO_SPEC.height : LANDSCAPE_VIDEO_SPEC.height;
  const pills = info.techStack.slice(0, 4);

  const tree = h(
    'div',
    {
      style: {
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        padding: isVertical ? '180px 84px 360px 84px' : '96px 128px',
        background: `linear-gradient(155deg, ${palette.bg} 0%, ${palette.bgAlt} 100%)`,
        fontFamily: 'Geist',
        color: palette.textPrimary,
        position: 'relative',
      },
    },
    h(
      'div',
      { style: { display: 'flex', alignItems: 'center', gap: 14 } },
      h('div', {
        style: {
          width: 14,
          height: 14,
          borderRadius: 999,
          backgroundColor: palette.accent,
        },
      }),
      h(
        'div',
        {
          style: {
            fontSize: isVertical ? 28 : 24,
            fontWeight: 600,
            color: palette.accentText,
            letterSpacing: '0.08em',
          },
        },
        'PROJECT SHOWCASE',
      ),
    ),
    h(
      'div',
      { style: { display: 'flex', flexDirection: 'column', gap: isVertical ? 32 : 24 } },
      h(
        'div',
        {
          style: {
            fontSize: isVertical ? 96 : 88,
            fontWeight: 700,
            lineHeight: 1.06,
            letterSpacing: '-0.03em',
            color: palette.textPrimary,
          },
        },
        clampText(info.title, 34),
      ),
      h(
        'div',
        {
          style: {
            fontSize: isVertical ? 40 : 34,
            fontWeight: 400,
            lineHeight: 1.38,
            color: palette.textSecondary,
            maxWidth: isVertical ? 900 : 1280,
          },
        },
        clampText(info.oneLiner, 150),
      ),
      h(
        'div',
        { style: { display: 'flex', flexWrap: 'wrap', gap: 14, marginTop: 12 } },
        ...pills.map((tech) =>
          h(
            'div',
            {
              style: {
                padding: '12px 24px',
                borderRadius: 999,
                backgroundColor: palette.surfaceElevated,
                border: `2px solid ${palette.borderStrong}`,
                fontSize: isVertical ? 26 : 22,
                fontWeight: 600,
                color: palette.accentText,
              },
            },
            clampText(tech, 22),
          ),
        ),
      ),
    ),
    h(
      'div',
      {
        style: {
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          borderTop: `2px solid ${palette.border}`,
          paddingTop: 28,
        },
      },
      h(
        'div',
        { style: { fontSize: isVertical ? 28 : 24, fontWeight: 600, color: palette.textPrimary } },
        info.authorName,
      ),
      h(
        'div',
        { style: { fontSize: isVertical ? 26 : 22, fontWeight: 500, color: palette.textMuted } },
        info.portfolioDomain,
      ),
    ),
  );

  return renderSatoriPng(tree, width, height);
}

/**
 * Renders a studio frame overlay PNG with an exact rounded-rectangle transparent cutout
 * (`sharp` `dest-out`) so the live Playwright recording shows cleanly inside a browser/phone bezel.
 */
async function renderDeviceFrameOverlayPng(
  orientation: VideoOrientation,
  deviceType: 'browser' | 'phone',
  palette: CardPalette,
  info: { title: string; urlLabel: string },
): Promise<Buffer> {
  const isVertical = orientation === 'vertical';
  const width = isVertical ? VERTICAL_VIDEO_SPEC.width : LANDSCAPE_VIDEO_SPEC.width;
  const height = isVertical ? VERTICAL_VIDEO_SPEC.height : LANDSCAPE_VIDEO_SPEC.height;
  const rect = getDeviceViewportRect(orientation, deviceType);
  const bezelPad = deviceType === 'phone' ? 16 : 12;
  const topChromeH = deviceType === 'browser' ? 48 : 0;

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
              top: 120,
              left: 64,
              right: 64,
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
                padding: '12px 24px',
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
            clampText(info.title, 26),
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
              clampText(info.urlLabel, 42),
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

async function renderOutroPlatePng(
  orientation: VideoOrientation,
  palette: CardPalette,
  info: {
    title: string;
    authorName: string;
    authorSubtitle: string;
    portfolioDomain: string;
    avatarDataUri: string | null;
    monogram: string;
  },
): Promise<Buffer> {
  const isVertical = orientation === 'vertical';
  const width = isVertical ? VERTICAL_VIDEO_SPEC.width : LANDSCAPE_VIDEO_SPEC.width;
  const height = isVertical ? VERTICAL_VIDEO_SPEC.height : LANDSCAPE_VIDEO_SPEC.height;
  const avatarSize = isVertical ? 200 : 176;

  const avatarNode = info.avatarDataUri
    ? h('img', {
        src: info.avatarDataUri,
        width: avatarSize,
        height: avatarSize,
        style: {
          width: avatarSize,
          height: avatarSize,
          borderRadius: 999,
          border: `6px solid ${palette.accent}`,
          objectFit: 'cover',
        },
      })
    : h(
        'div',
        {
          style: {
            width: avatarSize,
            height: avatarSize,
            borderRadius: 999,
            backgroundColor: palette.accent,
            color: palette.onAccent,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: isVertical ? 74 : 64,
            fontWeight: 700,
          },
        },
        info.monogram,
      );

  const tree = h(
    'div',
    {
      style: {
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: isVertical ? 36 : 26,
        padding: isVertical ? '160px 84px 320px 84px' : '80px 120px',
        background: `linear-gradient(155deg, ${palette.bg} 0%, ${palette.bgAlt} 100%)`,
        fontFamily: 'Geist',
        textAlign: 'center',
      },
    },
    avatarNode,
    h(
      'div',
      {
        style: {
          fontSize: isVertical ? 64 : 58,
          fontWeight: 700,
          color: palette.textPrimary,
          letterSpacing: '-0.02em',
        },
      },
      info.authorName,
    ),
    h(
      'div',
      {
        style: {
          fontSize: isVertical ? 32 : 28,
          fontWeight: 500,
          color: palette.textSecondary,
        },
      },
      info.authorSubtitle,
    ),
    h(
      'div',
      {
        style: {
          marginTop: 18,
          padding: isVertical ? '26px 56px' : '22px 52px',
          borderRadius: 999,
          backgroundColor: palette.accent,
          color: palette.onAccent,
          fontSize: isVertical ? 48 : 42,
          fontWeight: 700,
          letterSpacing: '-0.01em',
        },
      },
      info.portfolioDomain,
    ),
    h(
      'div',
      {
        style: {
          marginTop: 12,
          fontSize: isVertical ? 28 : 24,
          fontWeight: 500,
          color: palette.textMuted,
        },
      },
      `Explore ${clampText(info.title, 30)} & more projects`,
    ),
  );

  return renderSatoriPng(tree, width, height);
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

async function ensureCarouselSlides(
  repoName: string,
  repoOwner: string | undefined,
  brief: ProjectBrief,
  homepageUrl: string | null | undefined,
  cardsDir: string,
  avatarPath?: string,
): Promise<string[]> {
  const slug = sanitizeRepoSlug(repoName);
  const repoCardsDir = path.join(path.resolve(cardsDir), slug);
  const existing: string[] = [];

  for (const spec of CAROUSEL_SLIDE_SPECS) {
    const slidePath = path.join(repoCardsDir, spec.fileName);
    try {
      await access(slidePath);
      existing.push(slidePath);
    } catch {
      // Missing slide
    }
  }

  if (existing.length >= 3) {
    return existing;
  }

  // Generate carousel slides cleanly without screenshots (fast, deterministic)
  const generated = await generateProjectCards(
    {
      repoName: slug,
      repoOwner,
      cardTitle: slug
        .replace(/[-_]+/g, ' ')
        .split(/\s+/)
        .filter(Boolean)
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(' '),
      cardTagline: brief.oneLiner,
      techStack: brief.techStack,
      language: brief.techStack[0] ?? null,
      homepageUrl,
      brief,
    },
    {
      outputRootDir: cardsDir,
      captureScreenshots: false,
      skipStory: true,
      avatarPath,
    },
  );

  return generated.carousel.map((slide) => slide.filePath);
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
}

export interface RenderRepoVideosOptions {
  mediaDir?: string;
  /** Optional language variant subdirectory under media/<repo>/ (e.g. "en" or "ur") */
  variantSubdir?: string;
  /** Optional custom fonts directory for RTL Urdu ASS captions (defaults to assets/fonts) */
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
  /** Provenance of the voiceover audio used for this video (stored in video.json, secret-free) */
  voice?: VoiceProvenance;
  musicTrack?: string;
  avatarClipUsed: boolean;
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

export async function renderRepoVideos(
  input: RenderRepoVideosInput,
  options: RenderRepoVideosOptions = {},
): Promise<RenderRepoVideosResult> {
  const slug = sanitizeRepoSlug(input.repoName);
  const title =
    input.title?.trim() ||
    slug
      .replace(/[-_]+/g, ' ')
      .split(/\s+/)
      .filter(Boolean)
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(' ');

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
  let assFontsDir: string | undefined;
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
        assFontsDir = rtlCheck.fontsDir;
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

  const verticalAssText = generateAssCaptions(activeCaptionWords, {
    orientation: 'vertical',
    rtl: useRtlAss,
    timeOffsetMs: DEFAULT_VOICE_DELAY_MS,
    maxEndMs: Math.round((totalDurationSec - DEFAULT_OUTRO_DURATION_SEC + 0.3) * 1000),
  });
  const landscapeAssText = generateAssCaptions(activeCaptionWords, {
    orientation: 'landscape',
    rtl: useRtlAss,
    timeOffsetMs: DEFAULT_VOICE_DELAY_MS,
    maxEndMs: Math.round((totalDurationSec - DEFAULT_OUTRO_DURATION_SEC + 0.3) * 1000),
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
      primaryVideoPath: options.skipCapture ? '<tmp>/ken-burns-vertical.mp4' : '<tmp>/desktop.webm',
      primaryFrameOverlayPath: options.skipCapture ? undefined : '<tmp>/frame-vertical-browser.png',
      primaryDeviceType: 'browser',
      secondaryVideoPath: options.skipCapture ? undefined : '<tmp>/mobile.webm',
      secondaryFrameOverlayPath: options.skipCapture ? undefined : '<tmp>/frame-vertical-phone.png',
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

  try {
    // 1. Live Playwright capture (owned deployments only) or reuse pre-captured recordings / fallback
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
      options.onProgress?.(`Capturing live site recordings (desktop 1440x900 + mobile 390x844)...`);
      capture = await captureLiveSiteVideos(input.homepageUrl, {
        workDir,
        repoOwner: input.repoOwner,
        allowedOwner: options.allowedOwner,
        captureFn: options.captureFn,
        fetchFn: options.fetchFn,
      });
    }

    // 2. Derive project palette & load personal brand avatar
    const [palette, avatarBytes] = await Promise.all([
      deriveProjectPalette({
        repoName: slug,
        language: input.brief.techStack[0] ?? null,
        screenshotBytes: capture.desktopScreenshot,
      }),
      loadBrandAvatar({
        avatarPath: options.avatarPath,
        githubUsername: options.allowedOwner,
        allowNetwork: options.fetchAvatarFromGitHub ?? false,
        fetchFn: options.fetchFn,
      }),
    ]);
    const avatarDataUri = await prepareAvatarDataUri(avatarBytes);
    const monogram = generateMonogram(DEFAULT_AUTHOR_NAME);

    // 3. Render branded intro, outro, and device frame overlays via Satori + Sharp
    options.onProgress?.('Rendering studio intro, outro, and device frame graphics...');
    const urlLabel = (capture.capturedUrl ?? input.homepageUrl ?? DEFAULT_PORTFOLIO_DOMAIN).replace(/^https?:\/\//i, '');
    const introVerticalPath = path.join(workDir, 'intro-vertical.png');
    const introLandscapePath = path.join(workDir, 'intro-landscape.png');
    const outroVerticalPath = path.join(workDir, 'outro-vertical.png');
    const outroLandscapePath = path.join(workDir, 'outro-landscape.png');

    const [introV, introL, outroV, outroL] = await Promise.all([
      renderIntroPlatePng('vertical', palette, {
        title,
        oneLiner: input.brief.oneLiner,
        techStack: input.brief.techStack,
        authorName: DEFAULT_AUTHOR_NAME,
        portfolioDomain: DEFAULT_PORTFOLIO_DOMAIN,
      }),
      renderIntroPlatePng('landscape', palette, {
        title,
        oneLiner: input.brief.oneLiner,
        techStack: input.brief.techStack,
        authorName: DEFAULT_AUTHOR_NAME,
        portfolioDomain: DEFAULT_PORTFOLIO_DOMAIN,
      }),
      renderOutroPlatePng('vertical', palette, {
        title,
        authorName: DEFAULT_AUTHOR_NAME,
        authorSubtitle: DEFAULT_AUTHOR_SUBTITLE,
        portfolioDomain: DEFAULT_PORTFOLIO_DOMAIN,
        avatarDataUri,
        monogram,
      }),
      renderOutroPlatePng('landscape', palette, {
        title,
        authorName: DEFAULT_AUTHOR_NAME,
        authorSubtitle: DEFAULT_AUTHOR_SUBTITLE,
        portfolioDomain: DEFAULT_PORTFOLIO_DOMAIN,
        avatarDataUri,
        monogram,
      }),
    ]);

    await Promise.all([
      writeFile(introVerticalPath, introV),
      writeFile(introLandscapePath, introL),
      writeFile(outroVerticalPath, outroV),
      writeFile(outroLandscapePath, outroL),
    ]);

    let primaryVerticalVideo: string;
    let primaryVerticalFrame: string | undefined;
    let primaryVerticalDevice: 'browser' | 'phone' | undefined;
    let secondaryVerticalVideo: string | undefined;
    let secondaryVerticalFrame: string | undefined;

    let primaryLandscapeVideo: string;
    let primaryLandscapeFrame: string | undefined;
    let primaryLandscapeDevice: 'browser' | 'phone' | undefined;

    if (!capture.usedFallback && (capture.desktopVideoPath || capture.mobileVideoPath)) {
      if (capture.desktopVideoPath) {
        const frameVBrowser = path.join(workDir, 'frame-vertical-browser.png');
        const frameLBrowser = path.join(workDir, 'frame-landscape-browser.png');
        const [fv, fl] = await Promise.all([
          renderDeviceFrameOverlayPng('vertical', 'browser', palette, { title, urlLabel }),
          renderDeviceFrameOverlayPng('landscape', 'browser', palette, { title, urlLabel }),
        ]);
        await Promise.all([writeFile(frameVBrowser, fv), writeFile(frameLBrowser, fl)]);

        primaryVerticalVideo = capture.desktopVideoPath;
        primaryVerticalFrame = frameVBrowser;
        primaryVerticalDevice = 'browser';
        primaryLandscapeVideo = capture.desktopVideoPath;
        primaryLandscapeFrame = frameLBrowser;
        primaryLandscapeDevice = 'browser';

        if (capture.mobileVideoPath) {
          const frameVPhone = path.join(workDir, 'frame-vertical-phone.png');
          await writeFile(
            frameVPhone,
            await renderDeviceFrameOverlayPng('vertical', 'phone', palette, { title, urlLabel }),
          );
          secondaryVerticalVideo = capture.mobileVideoPath;
          secondaryVerticalFrame = frameVPhone;
        }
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
        primaryVerticalFrame = frameVPhone;
        primaryVerticalDevice = 'phone';
        primaryLandscapeVideo = capture.mobileVideoPath!;
        primaryLandscapeFrame = frameLPhone;
        primaryLandscapeDevice = 'phone';
      }
    } else {
      // Fallback: Carousel-slide Ken Burns animation
      options.onProgress?.(
        `Live capture unavailable (${capture.fallbackReason ?? 'fallback'}); rendering carousel Ken Burns montage...`,
      );
      const slides = await ensureCarouselSlides(
        slug,
        input.repoOwner,
        input.brief,
        input.homepageUrl,
        options.cardsDir ?? 'cards',
        options.avatarPath,
      );
      const bodyDur = Math.max(
        6,
        totalDurationSec - DEFAULT_INTRO_DURATION_SEC - DEFAULT_OUTRO_DURATION_SEC + DEFAULT_TRANSITION_SEC * 2,
      );
      const kbVertical = path.join(workDir, 'ken-burns-vertical.mp4');
      const kbLandscape = path.join(workDir, 'ken-burns-landscape.mp4');

      await runFfmpegChecked(
        ffmpegBin,
        buildKenBurnsSlideshowArgs({
          slidePaths: slides,
          outputPath: kbVertical,
          width: VERTICAL_VIDEO_SPEC.width,
          height: VERTICAL_VIDEO_SPEC.height,
          totalDurationSec: bodyDur,
        }),
        'Ken Burns vertical fallback',
        runCommand,
      );
      await runFfmpegChecked(
        ffmpegBin,
        buildKenBurnsSlideshowArgs({
          slidePaths: slides,
          outputPath: kbLandscape,
          width: LANDSCAPE_VIDEO_SPEC.width,
          height: LANDSCAPE_VIDEO_SPEC.height,
          totalDurationSec: bodyDur,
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
      primaryFrameOverlayPath: primaryVerticalFrame,
      primaryDeviceType: primaryVerticalDevice,
      secondaryVideoPath: secondaryVerticalVideo,
      secondaryFrameOverlayPath: secondaryVerticalFrame,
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

    // 6. Export 15-second Teaser Cut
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

    const result: RenderRepoVideosResult = {
      dryRun: false,
      repoName: slug,
      ...(variantSubdir ? { variantSubdir } : {}),
      language: input.script.language,
      captionScriptMode,
      ...(captionFallbackReason ? { captionFallbackReason } : {}),
      captureMode: capture.usedFallback ? 'carousel-ken-burns' : 'live-playwright',
      captureFallbackReason: capture.fallbackReason,
      ...(voiceProvenance ? { voice: voiceProvenance } : {}),
      musicTrack: musicPath ? path.basename(musicPath) : undefined,
      avatarClipUsed: Boolean(avatarClipPath),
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
