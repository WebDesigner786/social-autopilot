import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Resvg } from '@resvg/resvg-js';
import satori from 'satori';
import sharp from 'sharp';
import type { ProjectBrief } from './brief.js';
import {
  DEFAULT_AUTHOR_NAME,
  DEFAULT_AUTHOR_SUBTITLE,
  DEFAULT_PORTFOLIO_DOMAIN,
  loadGeistFonts,
  type CardPalette,
} from './card.js';
import { hexToRgba } from './card-palette.js';
import {
  buildBadgeList,
  buildBrandStrip,
  CAROUSEL_SLIDE_KEYS,
  h,
  type BrandStripConfig,
  type CarouselSlideKey,
  type SatoriElement,
} from './card-templates.js';

export type SlideOrientation = 'vertical' | 'landscape';

/** Maximum Ken Burns zoom factor (1.00 -> 1.06) so no slide content ever leaves the frame. */
export const MAX_KEN_BURNS_ZOOM = 1.06;

export interface LayoutRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface VideoSlideSafeZones {
  orientation: SlideOrientation;
  canvasWidth: number;
  canvasHeight: number;
  /** Safe box where all slide header, cards, text, and brand strip must remain. */
  contentSafeZone: LayoutRect;
  /** Reserved burned-in caption zone that must NEVER intersect slide text/cards/brand strip. */
  captionZone: LayoutRect;
  /** Maximum Ken Burns zoom used when projecting content bounds. */
  maxZoom: number;
}

export interface MeasuredSlideLayout {
  slideKey: string;
  orientation: SlideOrientation;
  width: number;
  height: number;
  contentBounds: LayoutRect;
  zoomedBounds: LayoutRect;
  captionZone: LayoutRect;
  /** Vertical clearance in pixels between zoomed content bottom and caption zone top. */
  captionClearancePx: number;
  /** Minimum margin in pixels from any canvas edge at max zoom. */
  minEdgeMarginAtMaxZoomPx: number;
}

export interface DedicatedSlideDeckResult {
  orientation: SlideOrientation;
  width: number;
  height: number;
  slidePaths: string[];
  measurements: MeasuredSlideLayout[];
}

export const VIDEO_SLIDE_SAFE_ZONES: Record<SlideOrientation, VideoSlideSafeZones> = {
  vertical: {
    orientation: 'vertical',
    canvasWidth: 1080,
    canvasHeight: 1920,
    // Leaves generous margin for 1.06x center zoom and keeps all content + brand strip above y=1220
    // (zoomed max bottom y=1235.6), leaving >=54px clearance before the reserved caption zone at y=1290.
    contentSafeZone: { x: 84, y: 150, width: 912, height: 1070 },
    // Burned-in ASS captions sit at bottom-center with MarginV=380 (bottom y=1540), clear of Reels UI.
    captionZone: { x: 70, y: 1290, width: 920, height: 270 },
    maxZoom: MAX_KEN_BURNS_ZOOM,
  },
  landscape: {
    orientation: 'landscape',
    canvasWidth: 1920,
    canvasHeight: 1080,
    // Leaves safe margins for 1.06x center zoom and keeps all content + brand strip above y=735
    // (zoomed max bottom y=746.7), leaving >=33px clearance before the lower-third caption zone at y=780.
    contentSafeZone: { x: 110, y: 68, width: 1700, height: 667 },
    // Lower-third caption zone for 16:9 LinkedIn / Facebook video (ASS MarginV=96 -> bottom y=984).
    captionZone: { x: 120, y: 780, width: 1680, height: 220 },
    maxZoom: MAX_KEN_BURNS_ZOOM,
  },
};

export function getVideoSlideSafeZones(orientation: SlideOrientation): VideoSlideSafeZones {
  return VIDEO_SLIDE_SAFE_ZONES[orientation];
}

// ============================================================================
// Pure Geometry & Caption-Intersection Guard
// ============================================================================

export function rectsIntersect(a: LayoutRect, b: LayoutRect): boolean {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

/**
 * Projects a rectangle on a canvas through ffmpeg `zoompan` centered at (canvasWidth/2, canvasHeight/2).
 */
export function projectRectUnderCenterZoom(
  rect: LayoutRect,
  canvasWidth: number,
  canvasHeight: number,
  zoom: number,
): LayoutRect {
  const cx = canvasWidth / 2;
  const cy = canvasHeight / 2;
  const x1 = cx + (rect.x - cx) * zoom;
  const y1 = cy + (rect.y - cy) * zoom;
  const x2 = cx + (rect.x + rect.width - cx) * zoom;
  const y2 = cy + (rect.y + rect.height - cy) * zoom;
  return {
    x: Number(x1.toFixed(2)),
    y: Number(y1.toFixed(2)),
    width: Number((x2 - x1).toFixed(2)),
    height: Number((y2 - y1).toFixed(2)),
  };
}

/**
 * Validates that rendered slide content bounds (at both 1.00x and max Ken Burns zoom):
 * 1. Never leave the canvas frame (`[0..W, 0..H]`).
 * 2. Never intersect the reserved caption zone.
 * Throws an actionable error to FAIL the render if any overlap or out-of-frame clipping occurs.
 */
export function assertSlideBoundsClearOfCaptions(params: {
  slideId: string;
  orientation: SlideOrientation;
  contentBounds: LayoutRect;
  captionZone?: LayoutRect;
  maxZoom?: number;
}): {
  zoomedBounds: LayoutRect;
  captionZone: LayoutRect;
  captionClearancePx: number;
  minEdgeMarginAtMaxZoomPx: number;
} {
  const zones = getVideoSlideSafeZones(params.orientation);
  const captionZone = params.captionZone ?? zones.captionZone;
  const maxZoom = params.maxZoom ?? zones.maxZoom;
  const W = zones.canvasWidth;
  const H = zones.canvasHeight;
  const content = params.contentBounds;
  const zoomed = projectRectUnderCenterZoom(content, W, H, maxZoom);

  if (
    content.x < 0 ||
    content.y < 0 ||
    content.x + content.width > W ||
    content.y + content.height > H
  ) {
    throw new Error(
      `Slide layout violation in "${params.slideId}" (${params.orientation}): content bounds ` +
        `[x=${content.x}..${content.x + content.width}, y=${content.y}..${content.y + content.height}] ` +
        `exceed canvas ${W}x${H}.`,
    );
  }

  if (
    zoomed.x < 0 ||
    zoomed.y < 0 ||
    zoomed.x + zoomed.width > W ||
    zoomed.y + zoomed.height > H
  ) {
    throw new Error(
      `Slide layout violation in "${params.slideId}" (${params.orientation}): content bounds at ${maxZoom.toFixed(2)}x zoom ` +
        `[x=${zoomed.x}..${(zoomed.x + zoomed.width).toFixed(1)}, y=${zoomed.y}..${(zoomed.y + zoomed.height).toFixed(1)}] ` +
        `leave canvas ${W}x${H}.`,
    );
  }

  if (rectsIntersect(content, captionZone)) {
    throw new Error(
      `Caption zone overlap in "${params.slideId}" (${params.orientation}): ` +
        `slide text/card bounds [x=${content.x}..${content.x + content.width}, y=${content.y}..${content.y + content.height}] ` +
        `intersect reserved caption zone [x=${captionZone.x}..${captionZone.x + captionZone.width}, y=${captionZone.y}..${captionZone.y + captionZone.height}].`,
    );
  }

  if (rectsIntersect(zoomed, captionZone)) {
    throw new Error(
      `Caption zone overlap at ${maxZoom.toFixed(2)}x zoom in "${params.slideId}" (${params.orientation}): ` +
        `zoomed slide bounds [x=${zoomed.x}..${(zoomed.x + zoomed.width).toFixed(1)}, y=${zoomed.y}..${(zoomed.y + zoomed.height).toFixed(1)}] ` +
        `intersect reserved caption zone [x=${captionZone.x}..${captionZone.x + captionZone.width}, y=${captionZone.y}..${captionZone.y + captionZone.height}].`,
    );
  }

  const captionClearancePx = Number((captionZone.y - (zoomed.y + zoomed.height)).toFixed(1));
  const minEdgeMarginAtMaxZoomPx = Number(
    Math.min(zoomed.x, zoomed.y, W - (zoomed.x + zoomed.width), H - (zoomed.y + zoomed.height)).toFixed(1),
  );

  return {
    zoomedBounds: zoomed,
    captionZone,
    captionClearancePx,
    minEdgeMarginAtMaxZoomPx,
  };
}

/**
 * Scans an RGBA PNG foreground layer (rendered over transparent background) to measure
 * the exact pixel bounding box of all rendered glyphs, cards, borders, and brand strips.
 */
export async function measureForegroundInkBounds(
  rgbaPngBuffer: Buffer,
  alphaThreshold = 10,
): Promise<LayoutRect | null> {
  const { data, info } = await sharp(rgbaPngBuffer)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const { width, height, channels } = info;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y += 1) {
    const rowOffset = y * width * channels;
    for (let x = 0; x < width; x += 1) {
      const alpha = data[rowOffset + x * channels + 3] ?? 0;
      if (alpha > alphaThreshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return null;
  }

  return {
    x: minX,
    y: minY,
    width: maxX - minX + 1,
    height: maxY - minY + 1,
  };
}

// ============================================================================
// Zero-Ellipsis Copy Shortening & Reflow Helpers
// ============================================================================

const DANGLING_END_WORDS = new Set([
  'a',
  'an',
  'the',
  'and',
  'or',
  'but',
  'with',
  'without',
  'for',
  'to',
  'of',
  'in',
  'on',
  'at',
  'by',
  'from',
  'into',
  'via',
  'using',
  'that',
  'which',
  'who',
  'as',
]);

const ELLIPSIS_RE = /\u2026|\.{3}/;

function stripTrailingDanglingWords(phrase: string): string {
  const words = phrase
    .replace(/[,;:\-—–\s]+$/, '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);

  while (words.length > 2) {
    const last = words[words.length - 1]!.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (DANGLING_END_WORDS.has(last)) {
      words.pop();
    } else {
      break;
    }
  }

  return words.join(' ').replace(/[,;:\-—–\s]+$/, '').trim();
}

/**
 * Returns true if cutting `fullText` at `cutIndex` would slice right through the middle
 * of a comma-separated list (e.g. "...freelancers, consultants," before "and micro-agencies").
 */
function isMidListCut(fullText: string, cutIndex: number): boolean {
  const after = fullText.slice(cutIndex).replace(/^[,;:\s]+/, '');
  if (/^(?:and|or|&|plus|as\s+well\s+as)\b/i.test(after)) {
    return true;
  }

  // Check if we're cutting inside an "A, B, C, and D" enumeration
  const beforeTail = fullText.slice(Math.max(0, cutIndex - 45), cutIndex);
  const afterHead = fullText.slice(cutIndex, Math.min(fullText.length, cutIndex + 70));
  if (/,/.test(beforeTail) && /,\s*(?:and|or)\b/i.test(afterHead)) {
    return true;
  }

  // Avoid ending on a trailing comma-separated list item where the next token is another noun item before "and/or"
  if (fullText[cutIndex] === ',' && /^,\s+[A-Za-z0-9-]+(?:\s+[A-Za-z0-9-]+){0,2},?\s+(?:and|or)\b/i.test(afterHead)) {
    return true;
  }

  return false;
}

/**
 * Shortens slide copy cleanly WITHOUT ever emitting an ellipsis (`...` or `…`)
 * and WITHOUT ever cutting a sentence in the middle of a list:
 * 1. Returns full text unchanged if it already fits within `maxChars`.
 * 2. Keeps as many complete sentences as fit within `maxChars`.
 * 3. Falls back to the longest clean non-list clause boundary <= `maxChars`.
 * 4. Falls back to whole-word boundary while removing trailing dangling connectors and unfinished lists.
 */
export function shortenCopyNoEllipsis(text: string, maxChars: number): string {
  const cleaned = text
    .replace(/\u2026|\.{3}/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return '';
  if (cleaned.length <= maxChars) return cleaned;

  // 1. Try complete sentences
  const sentences = cleaned
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (sentences.length > 1) {
    let acc = '';
    for (const sentence of sentences) {
      const candidate = acc ? `${acc} ${sentence}` : sentence;
      if (candidate.length <= maxChars) {
        acc = candidate;
      } else {
        break;
      }
    }
    if (acc && (acc.length >= Math.min(24, Math.floor(maxChars * 0.35)) || sentences[0]!.length <= maxChars)) {
      return acc;
    }
  }

  // 2. Try clause boundaries (comma, semicolon, em-dash, en-dash, hyphen separator) — skipping mid-list commas
  const slice = cleaned.slice(0, maxChars + 1);
  const clauseMatchIndices: number[] = [];
  for (const m of slice.matchAll(/(?:[,;:]|\s[—–-]\s)/g)) {
    if (
      m.index !== undefined &&
      m.index >= Math.floor(maxChars * 0.38) &&
      !isMidListCut(cleaned, m.index)
    ) {
      clauseMatchIndices.push(m.index);
    }
  }
  if (clauseMatchIndices.length > 0) {
    const bestIdx = clauseMatchIndices[clauseMatchIndices.length - 1]!;
    const clause = stripTrailingDanglingWords(cleaned.slice(0, bestIdx));
    if (clause.length > 0 && clause.length <= maxChars) {
      return /[.!?]$/.test(cleaned) && !/[.!?]$/.test(clause) && clause.length + 1 <= maxChars
        ? `${clause}.`
        : clause;
    }
  }

  // 3. Whole-word shortening (never cutting mid-word, never mid-list, never appending ellipsis)
  const words = cleaned.split(/\s+/);
  const kept: string[] = [];
  for (const word of words) {
    const candidate = kept.length > 0 ? `${kept.join(' ')} ${word}` : word;
    if (candidate.length <= maxChars) {
      kept.push(word);
    } else {
      break;
    }
  }

  if (kept.length === 0) {
    // Single token longer than maxChars (e.g. a very long identifier/URL)
    return cleaned.slice(0, Math.max(1, maxChars));
  }

  // If the word cut landed inside a comma-separated list, walk back before the list's intro preposition
  while (kept.length > 3) {
    const joinedSoFar = kept.join(' ');
    const cutPos = joinedSoFar.length;
    if (isMidListCut(cleaned, cutPos) || /,\s*$/.test(joinedSoFar)) {
      kept.pop();
    } else {
      break;
    }
  }

  const joined = stripTrailingDanglingWords(kept.join(' '));
  if (!joined) return kept[0]!;
  if (/[.!?]$/.test(cleaned) && !/[.!?]$/.test(joined) && joined.length + 1 <= maxChars) {
    return `${joined}.`;
  }
  return joined;
}

/**
 * Formats a URL or domain cleanly for display without ever inserting an ellipsis.
 */
export function formatSlideUrlNoEllipsis(url: string | null | undefined, repoName: string): string {
  if (url?.trim()) {
    try {
      const parsed = new URL(url.trim());
      const pathPart = parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/, '');
      const full = `${parsed.hostname}${pathPart}`;
      return full.length <= 42 ? full : parsed.hostname;
    } catch {
      const stripped = url.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
      return stripped.length <= 42 ? stripped : stripped.split('/')[0] || stripped;
    }
  }
  const gh = `github.com/WebDesigner786/${repoName}`;
  return gh.length <= 44 ? gh : `github.com/WebDesigner786`;
}

/**
 * Verifies that none of the provided rendered slide strings contain `...` or `…`.
 */
export function assertNoEllipsis(texts: readonly string[], context: string): void {
  for (const text of texts) {
    if (ELLIPSIS_RE.test(text)) {
      throw new Error(
        `Ellipsis detected in ${context}: "${text}". Slide text must be shortened cleanly or reflowed without ellipsis.`,
      );
    }
  }
}

function pickAdaptiveFontSize(
  text: string,
  steps: ReadonlyArray<{ maxChars: number; fontSize: number }>,
  fallbackMin: number,
): number {
  for (const step of steps) {
    if (text.length <= step.maxChars) {
      return step.fontSize;
    }
  }
  return fallbackMin;
}

// ============================================================================
// Dedicated Background + Verified Foreground Slide Compositor
// ============================================================================

const gradientBgCache = new Map<string, Promise<Buffer>>();

async function renderGradientBackgroundPng(
  width: number,
  height: number,
  palette: CardPalette,
): Promise<Buffer> {
  const key = `${width}x${height}:${palette.bg}:${palette.bgAlt}:${palette.accent}`;
  const cached = gradientBgCache.get(key);
  if (cached) {
    return cached;
  }

  const glowX = Math.round(width * 0.82);
  const glowY = Math.round(height * 0.16);
  const glowR = Math.round(Math.max(width, height) * 0.42);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
    <defs>
      <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="${palette.bg}"/>
        <stop offset="100%" stop-color="${palette.bgAlt}"/>
      </linearGradient>
      <radialGradient id="glow" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stop-color="${palette.accent}" stop-opacity="0.16"/>
        <stop offset="100%" stop-color="${palette.accent}" stop-opacity="0"/>
      </radialGradient>
    </defs>
    <rect width="${width}" height="${height}" fill="url(#bg)"/>
    <circle cx="${glowX}" cy="${glowY}" r="${glowR}" fill="url(#glow)"/>
  </svg>`;

  const pending = sharp(Buffer.from(svg)).png({ compressionLevel: 1 }).toBuffer();
  if (gradientBgCache.size > 24) {
    gradientBgCache.clear();
  }
  gradientBgCache.set(key, pending);
  return pending;
}

function scanAlphaBoundsFromRawRgba(
  data: Buffer,
  width: number,
  height: number,
  channels: number,
  alphaThreshold = 10,
): LayoutRect | null {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y += 1) {
    const rowOffset = y * width * channels;
    for (let x = 0; x < width; x += 1) {
      const alpha = data[rowOffset + x * channels + 3] ?? 0;
      if (alpha > alphaThreshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return null;
  }

  return {
    x: minX,
    y: minY,
    width: maxX - minX + 1,
    height: maxY - minY + 1,
  };
}

async function renderVerifiedSlidePng(params: {
  slideId: string;
  orientation: SlideOrientation;
  palette: CardPalette;
  foregroundTree: SatoriElement;
  textsToAudit: readonly string[];
}): Promise<{ png: Buffer; measurement: MeasuredSlideLayout }> {
  assertNoEllipsis(params.textsToAudit, params.slideId);

  const zones = getVideoSlideSafeZones(params.orientation);
  const { canvasWidth: W, canvasHeight: H } = zones;
  const fonts = await loadGeistFonts();

  const fgSvg = await satori(params.foregroundTree as Parameters<typeof satori>[0], {
    width: W,
    height: H,
    fonts,
  });
  const renderedFg = new Resvg(fgSvg, { fitTo: { mode: 'width', value: W } }).render();
  const fgRawPixels = Buffer.from(renderedFg.pixels);
  const fgW = renderedFg.width;
  const fgH = renderedFg.height;

  const measuredBounds = scanAlphaBoundsFromRawRgba(fgRawPixels, fgW, fgH, 4);
  if (!measuredBounds) {
    throw new Error(`Slide "${params.slideId}" rendered empty foreground pixels.`);
  }

  const check = assertSlideBoundsClearOfCaptions({
    slideId: params.slideId,
    orientation: params.orientation,
    contentBounds: measuredBounds,
    captionZone: zones.captionZone,
    maxZoom: zones.maxZoom,
  });

  const bgPng = await renderGradientBackgroundPng(W, H, params.palette);
  const { data: composited, info: outInfo } = await sharp(bgPng)
    .composite([{ input: fgRawPixels, raw: { width: fgW, height: fgH, channels: 4 }, left: 0, top: 0 }])
    .png({ compressionLevel: 1 })
    .toBuffer({ resolveWithObject: true });

  if (outInfo.width !== W || outInfo.height !== H) {
    throw new Error(
      `Slide "${params.slideId}" rendered at ${outInfo.width}x${outInfo.height}; expected exact ${W}x${H}.`,
    );
  }

  return {
    png: composited,
    measurement: {
      slideKey: params.slideId,
      orientation: params.orientation,
      width: W,
      height: H,
      contentBounds: measuredBounds,
      zoomedBounds: check.zoomedBounds,
      captionZone: check.captionZone,
      captionClearancePx: check.captionClearancePx,
      minEdgeMarginAtMaxZoomPx: check.minEdgeMarginAtMaxZoomPx,
    },
  };
}

// ============================================================================
// Dedicated Intro & Outro Plates (Caption-Safe, Zero Ellipsis)
// ============================================================================

export async function renderCaptionSafeIntroPlate(params: {
  orientation: SlideOrientation;
  palette: CardPalette;
  title: string;
  oneLiner: string;
  techStack: readonly string[];
  authorName?: string;
  portfolioDomain?: string;
}): Promise<{ png: Buffer; measurement: MeasuredSlideLayout }> {
  const zones = getVideoSlideSafeZones(params.orientation);
  const isVertical = params.orientation === 'vertical';
  const safe = zones.contentSafeZone;
  const { palette } = params;

  const displayTitle = shortenCopyNoEllipsis(params.title, isVertical ? 32 : 42);
  // Allow full complete one-liner to wrap cleanly with adaptive font sizing instead of truncating mid-list
  const displayOneLiner = shortenCopyNoEllipsis(params.oneLiner, 240);
  const pills = params.techStack
    .slice(0, 4)
    .map((t) => shortenCopyNoEllipsis(t, 20))
    .filter(Boolean);
  const authorName = params.authorName ?? DEFAULT_AUTHOR_NAME;
  const portfolioDomain = params.portfolioDomain ?? DEFAULT_PORTFOLIO_DOMAIN;

  const titleFontSize = isVertical
    ? pickAdaptiveFontSize(displayTitle, [
        { maxChars: 14, fontSize: 88 },
        { maxChars: 24, fontSize: 74 },
      ], 62)
    : pickAdaptiveFontSize(displayTitle, [
        { maxChars: 18, fontSize: 78 },
        { maxChars: 30, fontSize: 66 },
      ], 54);

  const oneLinerFontSize = isVertical
    ? pickAdaptiveFontSize(displayOneLiner, [
        { maxChars: 75, fontSize: 38 },
        { maxChars: 115, fontSize: 33 },
        { maxChars: 165, fontSize: 28 },
        { maxChars: 215, fontSize: 24 },
      ], 22)
    : pickAdaptiveFontSize(displayOneLiner, [
        { maxChars: 90, fontSize: 32 },
        { maxChars: 135, fontSize: 28 },
        { maxChars: 185, fontSize: 24 },
        { maxChars: 225, fontSize: 21 },
      ], 19);

  const foregroundTree = h(
    'div',
    {
      style: {
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        fontFamily: 'Geist',
        color: palette.textPrimary,
        paddingTop: safe.y,
        paddingLeft: safe.x,
        paddingRight: zones.canvasWidth - (safe.x + safe.width),
      },
    },
    h(
      'div',
      {
        style: {
          width: safe.width,
          height: safe.height,
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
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
              fontSize: isVertical ? 26 : 22,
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
        { style: { display: 'flex', flexDirection: 'column', gap: isVertical ? 28 : 20 } },
        h(
          'div',
          {
            style: {
              fontSize: titleFontSize,
              fontWeight: 700,
              lineHeight: 1.06,
              letterSpacing: '-0.03em',
              color: palette.textPrimary,
            },
          },
          displayTitle,
        ),
        h(
          'div',
          {
            style: {
              fontSize: oneLinerFontSize,
              fontWeight: 400,
              lineHeight: 1.38,
              color: palette.textSecondary,
              maxWidth: isVertical ? 880 : 1280,
            },
          },
          displayOneLiner,
        ),
        h(
          'div',
          { style: { display: 'flex', flexWrap: 'wrap', gap: 14, marginTop: 8 } },
          ...pills.map((tech) =>
            h(
              'div',
              {
                style: {
                  padding: isVertical ? '10px 22px' : '9px 20px',
                  borderRadius: 999,
                  backgroundColor: palette.surfaceElevated,
                  border: `2px solid ${palette.borderStrong}`,
                  fontSize: isVertical ? 24 : 20,
                  fontWeight: 600,
                  color: palette.accentText,
                },
              },
              tech,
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
            paddingTop: 22,
          },
        },
        h(
          'div',
          { style: { fontSize: isVertical ? 26 : 22, fontWeight: 600, color: palette.textPrimary } },
          authorName,
        ),
        h(
          'div',
          { style: { fontSize: isVertical ? 24 : 20, fontWeight: 500, color: palette.textMuted } },
          portfolioDomain,
        ),
      ),
    ),
  );

  return renderVerifiedSlidePng({
    slideId: `intro-${params.orientation}`,
    orientation: params.orientation,
    palette,
    foregroundTree,
    textsToAudit: ['PROJECT SHOWCASE', displayTitle, displayOneLiner, ...pills, authorName, portfolioDomain],
  });
}

export async function renderCaptionSafeOutroPlate(params: {
  orientation: SlideOrientation;
  palette: CardPalette;
  title: string;
  authorName?: string;
  authorSubtitle?: string;
  portfolioDomain?: string;
  avatarDataUri: string | null;
  monogram: string;
}): Promise<{ png: Buffer; measurement: MeasuredSlideLayout }> {
  const zones = getVideoSlideSafeZones(params.orientation);
  const isVertical = params.orientation === 'vertical';
  const safe = zones.contentSafeZone;
  const { palette } = params;

  const displayTitle = shortenCopyNoEllipsis(params.title, 28);
  const authorName = params.authorName ?? DEFAULT_AUTHOR_NAME;
  const authorSubtitle = params.authorSubtitle ?? DEFAULT_AUTHOR_SUBTITLE;
  const portfolioDomain = params.portfolioDomain ?? DEFAULT_PORTFOLIO_DOMAIN;
  const exploreLine = `Explore ${displayTitle} and more projects`;
  const avatarSize = isVertical ? 184 : 138;

  const avatarNode = params.avatarDataUri
    ? h('img', {
        src: params.avatarDataUri,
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
            fontSize: isVertical ? 68 : 54,
            fontWeight: 700,
          },
        },
        params.monogram,
      );

  const foregroundTree = h(
    'div',
    {
      style: {
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        fontFamily: 'Geist',
        paddingTop: safe.y,
        paddingLeft: safe.x,
        paddingRight: zones.canvasWidth - (safe.x + safe.width),
      },
    },
    h(
      'div',
      {
        style: {
          width: safe.width,
          height: safe.height,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: isVertical ? 28 : 18,
          textAlign: 'center',
        },
      },
      avatarNode,
      h(
        'div',
        {
          style: {
            fontSize: isVertical ? 58 : 48,
            fontWeight: 700,
            color: palette.textPrimary,
            letterSpacing: '-0.02em',
          },
        },
        authorName,
      ),
      h(
        'div',
        {
          style: {
            fontSize: isVertical ? 30 : 24,
            fontWeight: 500,
            color: palette.textSecondary,
          },
        },
        authorSubtitle,
      ),
      h(
        'div',
        {
          style: {
            marginTop: isVertical ? 14 : 8,
            padding: isVertical ? '22px 52px' : '16px 44px',
            borderRadius: 999,
            backgroundColor: palette.accent,
            color: palette.onAccent,
            fontSize: isVertical ? 44 : 36,
            fontWeight: 700,
            letterSpacing: '-0.01em',
          },
        },
        portfolioDomain,
      ),
      h(
        'div',
        {
          style: {
            marginTop: 6,
            fontSize: isVertical ? 26 : 22,
            fontWeight: 500,
            color: palette.textMuted,
          },
        },
        exploreLine,
      ),
    ),
  );

  return renderVerifiedSlidePng({
    slideId: `outro-${params.orientation}`,
    orientation: params.orientation,
    palette,
    foregroundTree,
    textsToAudit: [authorName, authorSubtitle, portfolioDomain, exploreLine],
  });
}

// ============================================================================
// Dedicated 5-Slide Fallback Deck (Native 1080x1920 Vertical & 1920x1080 Landscape)
// ============================================================================

const SLIDE_META: Record<
  CarouselSlideKey,
  { step: string; label: string; badge: string }
> = {
  problem: { step: '01 / 05', label: 'THE PROBLEM', badge: 'Slide 1 of 5' },
  solution: { step: '02 / 05', label: 'THE SOLUTION', badge: 'Slide 2 of 5' },
  features: { step: '03 / 05', label: 'KEY FEATURES', badge: 'Slide 3 of 5' },
  stack: { step: '04 / 05', label: 'TECH STACK', badge: 'Slide 4 of 5' },
  cta: { step: '05 / 05', label: 'TRY IT LIVE', badge: 'Slide 5 of 5' },
};

function buildSlideHeader(
  slideKey: CarouselSlideKey,
  slideIndex: number,
  palette: CardPalette,
  isVertical: boolean,
): SatoriElement {
  const meta = SLIDE_META[slideKey];
  return h(
    'div',
    {
      style: {
        display: 'flex',
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
        width: '100%',
      },
    },
    h(
      'div',
      {
        style: {
          display: 'flex',
          flexDirection: 'row',
          alignItems: 'center',
          gap: 12,
        },
      },
      h('div', {
        style: {
          display: 'flex',
          width: 12,
          height: 12,
          borderRadius: 999,
          backgroundColor: palette.accent,
        },
      }),
      h(
        'div',
        {
          style: {
            display: 'flex',
            fontSize: isVertical ? 22 : 18,
            fontWeight: 700,
            letterSpacing: '0.1em',
            color: palette.accentText,
          },
        },
        `${meta.step} · ${meta.label}`,
      ),
    ),
    h(
      'div',
      {
        style: {
          display: 'flex',
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
        },
      },
      ...CAROUSEL_SLIDE_KEYS.map((_, idx) =>
        h('div', {
          style: {
            display: 'flex',
            width: idx === slideIndex ? 32 : 10,
            height: 8,
            borderRadius: 999,
            backgroundColor: idx === slideIndex ? palette.accent : palette.borderStrong,
          },
        }),
      ),
    ),
  );
}

export interface DedicatedFallbackSlidesInput {
  repoName: string;
  title: string;
  homepageUrl?: string | null;
  brief: ProjectBrief;
  palette: CardPalette;
  brand: BrandStripConfig;
  monogram: string;
}

function buildDedicatedSlideContent(
  input: DedicatedFallbackSlidesInput,
  slideKey: CarouselSlideKey,
  orientation: SlideOrientation,
): { bodyNode: SatoriElement; texts: string[] } {
  const isVertical = orientation === 'vertical';
  const { palette, brief } = input;
  const texts: string[] = [SLIDE_META[slideKey].step, SLIDE_META[slideKey].label, SLIDE_META[slideKey].badge];

  const displayTitle = shortenCopyNoEllipsis(input.title, isVertical ? 28 : 38);
  const badges = brief.techStack
    .map((s) => shortenCopyNoEllipsis(s, 22))
    .filter(Boolean)
    .slice(0, 6);

  if (slideKey === 'problem') {
    const problemText = shortenCopyNoEllipsis(brief.problem || brief.oneLiner, isVertical ? 145 : 165);
    const audienceText = shortenCopyNoEllipsis(brief.targetAudience, isVertical ? 76 : 95);
    texts.push(displayTitle, problemText, audienceText, 'BUILT FOR');

    const titleSize = isVertical
      ? pickAdaptiveFontSize(displayTitle, [{ maxChars: 16, fontSize: 64 }, { maxChars: 24, fontSize: 54 }], 46)
      : pickAdaptiveFontSize(displayTitle, [{ maxChars: 20, fontSize: 56 }, { maxChars: 30, fontSize: 48 }], 42);

    const problemSize = isVertical
      ? pickAdaptiveFontSize(problemText, [{ maxChars: 80, fontSize: 38 }, { maxChars: 120, fontSize: 33 }], 29)
      : pickAdaptiveFontSize(problemText, [{ maxChars: 95, fontSize: 34 }, { maxChars: 135, fontSize: 29 }], 26);

    const bodyNode = isVertical
      ? h(
          'div',
          {
            style: {
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'center',
              flexGrow: 1,
              gap: 28,
            },
          },
          h(
            'div',
            {
              style: {
                display: 'flex',
                fontSize: titleSize,
                fontWeight: 700,
                lineHeight: 1.08,
                letterSpacing: '-0.03em',
                color: palette.textPrimary,
              },
            },
            displayTitle,
          ),
          h(
            'div',
            {
              style: {
                display: 'flex',
                flexDirection: 'column',
                padding: '32px 34px',
                borderRadius: 24,
                backgroundColor: palette.surfaceElevated,
                border: `2px solid ${palette.borderStrong}`,
              },
            },
            h(
              'div',
              {
                style: {
                  display: 'flex',
                  fontSize: problemSize,
                  fontWeight: 500,
                  lineHeight: 1.38,
                  color: palette.textPrimary,
                },
              },
              problemText,
            ),
          ),
          audienceText
            ? h(
                'div',
                {
                  style: {
                    display: 'flex',
                    flexDirection: 'column',
                    padding: '20px 26px',
                    borderRadius: 18,
                    backgroundColor: palette.surface,
                    border: `1.5px solid ${palette.border}`,
                    gap: 6,
                  },
                },
                h(
                  'div',
                  {
                    style: {
                      display: 'flex',
                      fontSize: 15,
                      fontWeight: 700,
                      letterSpacing: '0.1em',
                      color: palette.accentText,
                    },
                  },
                  'BUILT FOR',
                ),
                h(
                  'div',
                  {
                    style: {
                      display: 'flex',
                      fontSize: 23,
                      fontWeight: 500,
                      lineHeight: 1.34,
                      color: palette.textSecondary,
                    },
                  },
                  audienceText,
                ),
              )
            : null,
        )
      : h(
          'div',
          {
            style: {
              display: 'flex',
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexGrow: 1,
              gap: 44,
            },
          },
          h(
            'div',
            {
              style: {
                display: 'flex',
                flexDirection: 'column',
                width: '44%',
                gap: 20,
              },
            },
            h(
              'div',
              {
                style: {
                  display: 'flex',
                  fontSize: titleSize,
                  fontWeight: 700,
                  lineHeight: 1.08,
                  letterSpacing: '-0.03em',
                  color: palette.textPrimary,
                },
              },
              displayTitle,
            ),
            audienceText
              ? h(
                  'div',
                  {
                    style: {
                      display: 'flex',
                      flexDirection: 'column',
                      padding: '18px 22px',
                      borderRadius: 16,
                      backgroundColor: palette.surface,
                      border: `1.5px solid ${palette.border}`,
                      gap: 6,
                    },
                  },
                  h(
                    'div',
                    {
                      style: {
                        display: 'flex',
                        fontSize: 14,
                        fontWeight: 700,
                        letterSpacing: '0.1em',
                        color: palette.accentText,
                      },
                    },
                    'BUILT FOR',
                  ),
                  h(
                    'div',
                    {
                      style: {
                        display: 'flex',
                        fontSize: 21,
                        fontWeight: 500,
                        lineHeight: 1.35,
                        color: palette.textSecondary,
                      },
                    },
                    audienceText,
                  ),
                )
              : null,
          ),
          h(
            'div',
            {
              style: {
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'center',
                width: '53%',
                padding: '32px 36px',
                borderRadius: 24,
                backgroundColor: palette.surfaceElevated,
                border: `2px solid ${palette.borderStrong}`,
              },
            },
            h(
              'div',
              {
                style: {
                  display: 'flex',
                  fontSize: problemSize,
                  fontWeight: 500,
                  lineHeight: 1.38,
                  color: palette.textPrimary,
                },
              },
              problemText,
            ),
          ),
        );

    return { bodyNode, texts };
  }

  if (slideKey === 'solution') {
    const solutionText = shortenCopyNoEllipsis(brief.solution || brief.oneLiner, isVertical ? 140 : 160);
    const oneLinerText = shortenCopyNoEllipsis(brief.oneLiner, isVertical ? 115 : 130);
    texts.push(displayTitle, solutionText, oneLinerText, ...badges);

    const solSize = isVertical
      ? pickAdaptiveFontSize(solutionText, [{ maxChars: 80, fontSize: 38 }, { maxChars: 120, fontSize: 33 }], 29)
      : pickAdaptiveFontSize(solutionText, [{ maxChars: 95, fontSize: 34 }, { maxChars: 135, fontSize: 29 }], 26);

    const bodyNode = h(
      'div',
      {
        style: {
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          flexGrow: 1,
          gap: isVertical ? 26 : 18,
        },
      },
      h(
        'div',
        {
          style: {
            display: 'flex',
            fontSize: isVertical ? 54 : 46,
            fontWeight: 700,
            lineHeight: 1.08,
            letterSpacing: '-0.03em',
            color: palette.textPrimary,
          },
        },
        `How ${displayTitle} solves it`,
      ),
      h(
        'div',
        {
          style: {
            display: 'flex',
            flexDirection: 'column',
            padding: isVertical ? '30px 34px' : '24px 32px',
            borderRadius: 22,
            backgroundColor: palette.surfaceElevated,
            border: `2px solid ${palette.borderStrong}`,
            gap: 14,
          },
        },
        h(
          'div',
          {
            style: {
              display: 'flex',
              fontSize: solSize,
              fontWeight: 600,
              lineHeight: 1.36,
              color: palette.textPrimary,
            },
          },
          solutionText,
        ),
        oneLinerText && oneLinerText !== solutionText
          ? h(
              'div',
              {
                style: {
                  display: 'flex',
                  fontSize: isVertical ? 24 : 21,
                  fontWeight: 400,
                  lineHeight: 1.4,
                  color: palette.textSecondary,
                },
              },
              oneLinerText,
            )
          : null,
      ),
      badges.length > 0
        ? buildBadgeList(badges, palette, { compact: !isVertical, maxItems: isVertical ? 4 : 6 })
        : null,
    );

    return { bodyNode, texts };
  }

  if (slideKey === 'features') {
    const rawFeatures = brief.features.length > 0 ? brief.features : [brief.solution, brief.oneLiner];
    const featureList = rawFeatures
      .slice(0, 3)
      .map((f) => shortenCopyNoEllipsis(f, isVertical ? 88 : 96))
      .filter(Boolean);
    const heading = 'What it ships with';
    texts.push(heading, ...featureList);

    const featFontSize = isVertical
      ? pickAdaptiveFontSize(
          featureList.reduce((a, b) => (a.length > b.length ? a : b), ''),
          [{ maxChars: 58, fontSize: 28 }, { maxChars: 76, fontSize: 25 }],
          22,
        )
      : pickAdaptiveFontSize(
          featureList.reduce((a, b) => (a.length > b.length ? a : b), ''),
          [{ maxChars: 60, fontSize: 24 }, { maxChars: 80, fontSize: 21 }],
          19,
        );

    const cards = featureList.map((feat, idx) =>
      h(
        'div',
        {
          style: {
            display: 'flex',
            flexDirection: isVertical ? 'row' : 'column',
            alignItems: isVertical ? 'center' : 'flex-start',
            ...(isVertical ? {} : { flex: 1, minWidth: 0 }),
            padding: isVertical ? '22px 26px' : '24px 24px',
            borderRadius: 20,
            backgroundColor: idx === 0 ? palette.surfaceElevated : palette.surface,
            border: `1.5px solid ${idx === 0 ? palette.borderStrong : palette.border}`,
            gap: isVertical ? 20 : 14,
          },
        },
        h(
          'div',
          {
            style: {
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: isVertical ? 52 : 44,
              height: isVertical ? 52 : 44,
              borderRadius: 14,
              backgroundColor: palette.accent,
              color: palette.onAccent,
              fontSize: isVertical ? 22 : 19,
              fontWeight: 700,
              flexShrink: 0,
            },
          },
          `0${idx + 1}`,
        ),
        h(
          'div',
          {
            style: {
              display: 'flex',
              flex: 1,
              minWidth: 0,
              fontSize: featFontSize,
              fontWeight: 500,
              lineHeight: 1.36,
              color: palette.textPrimary,
            },
          },
          feat,
        ),
      ),
    );

    const bodyNode = h(
      'div',
      {
        style: {
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          flexGrow: 1,
          gap: isVertical ? 24 : 22,
        },
      },
      h(
        'div',
        {
          style: {
            display: 'flex',
            fontSize: isVertical ? 54 : 46,
            fontWeight: 700,
            lineHeight: 1.08,
            letterSpacing: '-0.03em',
            color: palette.textPrimary,
          },
        },
        heading,
      ),
      h(
        'div',
        {
          style: {
            display: 'flex',
            flexDirection: isVertical ? 'column' : 'row',
            justifyContent: 'space-between',
            alignItems: 'stretch',
            gap: isVertical ? 18 : 24,
            width: '100%',
          },
        },
        ...cards,
      ),
    );

    return { bodyNode, texts };
  }

  if (slideKey === 'stack') {
    const stackItems = (badges.length > 0 ? badges : ['Open Source']).slice(0, 6);
    const keyNums = brief.keyNumbers
      .slice(0, 2)
      .map((n) => shortenCopyNoEllipsis(n, isVertical ? 64 : 72))
      .filter(Boolean);
    const heading = 'Under the hood';
    const subline = `Primary stack for ${displayTitle}`;
    texts.push(heading, subline, ...stackItems, ...keyNums, 'REPO SNAPSHOT');

    const cols = isVertical ? 2 : 3;
    const rows: string[][] = [];
    for (let i = 0; i < stackItems.length; i += cols) {
      rows.push(stackItems.slice(i, i + cols));
    }

    const tileWidth = isVertical ? 444 : 550;

    const bodyNode = h(
      'div',
      {
        style: {
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          flexGrow: 1,
          gap: isVertical ? 20 : 16,
        },
      },
      h(
        'div',
        {
          style: {
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          },
        },
        h(
          'div',
          {
            style: {
              display: 'flex',
              fontSize: isVertical ? 54 : 46,
              fontWeight: 700,
              lineHeight: 1.08,
              letterSpacing: '-0.03em',
              color: palette.textPrimary,
            },
          },
          heading,
        ),
        h(
          'div',
          {
            style: {
              display: 'flex',
              fontSize: isVertical ? 24 : 21,
              color: palette.textSecondary,
            },
          },
          subline,
        ),
      ),
      ...rows.map((row, rowIdx) =>
        h(
          'div',
          {
            style: {
              display: 'flex',
              flexDirection: 'row',
              gap: 20,
              width: '100%',
            },
          },
          ...row.map((tech, colIdx) =>
            h(
              'div',
              {
                style: {
                  display: 'flex',
                  flexDirection: 'row',
                  alignItems: 'center',
                  width: tileWidth,
                  padding: isVertical ? '20px 24px' : '18px 22px',
                  borderRadius: 18,
                  backgroundColor: rowIdx === 0 && colIdx === 0 ? palette.surfaceElevated : palette.surface,
                  border: `1.5px solid ${rowIdx === 0 && colIdx === 0 ? palette.borderStrong : palette.border}`,
                  gap: 14,
                },
              },
              h('div', {
                style: {
                  display: 'flex',
                  width: 12,
                  height: 12,
                  borderRadius: 999,
                  backgroundColor: colIdx % 2 === 0 ? palette.accent : palette.accentSecondary,
                  flexShrink: 0,
                },
              }),
              h(
                'div',
                {
                  style: {
                    display: 'flex',
                    flex: 1,
                    minWidth: 0,
                    fontSize: isVertical ? 24 : 22,
                    fontWeight: 600,
                    color: palette.textPrimary,
                  },
                },
                tech,
              ),
            ),
          ),
        ),
      ),
      keyNums.length > 0
        ? h(
            'div',
            {
              style: {
                display: 'flex',
                flexDirection: 'column',
                padding: isVertical ? '20px 24px' : '16px 22px',
                borderRadius: 18,
                backgroundColor: palette.surfaceElevated,
                border: `1.5px solid ${palette.border}`,
                gap: 6,
              },
            },
            h(
              'div',
              {
                style: {
                  display: 'flex',
                  fontSize: 13,
                  fontWeight: 700,
                  letterSpacing: '0.1em',
                  color: palette.accentText,
                },
              },
              'REPO SNAPSHOT',
            ),
            ...keyNums.map((num) =>
              h(
                'div',
                {
                  style: {
                    display: 'flex',
                    fontSize: isVertical ? 20 : 18,
                    color: palette.textSecondary,
                  },
                },
                `• ${num}`,
              ),
            ),
          )
        : null,
    );

    return { bodyNode, texts };
  }

  // Slide 5: Call to Action
  const ctaHeadline = shortenCopyNoEllipsis(`Explore ${displayTitle}`, isVertical ? 34 : 44);
  const tagline = shortenCopyNoEllipsis(brief.oneLiner, isVertical ? 110 : 125);
  const urlDisplay = formatSlideUrlNoEllipsis(input.homepageUrl, input.repoName);
  const ctaSublabel = input.homepageUrl ? 'TRY IT LIVE' : 'OPEN SOURCE REPOSITORY';
  const portfolioLine = `More projects at ${input.brand.portfolioDomain}`;
  texts.push(ctaHeadline, tagline, urlDisplay, ctaSublabel, portfolioLine);

  const bodyNode = h(
    'div',
    {
      style: {
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        flexGrow: 1,
        gap: isVertical ? 26 : 16,
        textAlign: 'center',
      },
    },
    h(
      'div',
      {
        style: {
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: isVertical ? 98 : 78,
          height: isVertical ? 98 : 78,
          borderRadius: 24,
          background: `linear-gradient(135deg, ${palette.accentSoftBg} 0%, ${palette.surfaceElevated} 100%)`,
          border: `2px solid ${palette.borderStrong}`,
          fontSize: isVertical ? 38 : 30,
          fontWeight: 700,
          color: palette.textPrimary,
        },
      },
      input.monogram,
    ),
    h(
      'div',
      {
        style: {
          display: 'flex',
          fontSize: isVertical ? 58 : 48,
          fontWeight: 700,
          lineHeight: 1.08,
          letterSpacing: '-0.03em',
          color: palette.textPrimary,
        },
      },
      ctaHeadline,
    ),
    h(
      'div',
      {
        style: {
          display: 'flex',
          fontSize: isVertical ? 26 : 22,
          lineHeight: 1.4,
          color: palette.textSecondary,
          maxWidth: isVertical ? '92%' : '76%',
        },
      },
      tagline,
    ),
    h(
      'div',
      {
        style: {
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          padding: isVertical ? '22px 42px' : '16px 38px',
          borderRadius: 22,
          backgroundColor: palette.accent,
          color: palette.onAccent,
          gap: 4,
        },
      },
      h(
        'div',
        {
          style: {
            display: 'flex',
            fontSize: 14,
            fontWeight: 700,
            letterSpacing: '0.12em',
            opacity: 0.9,
          },
        },
        ctaSublabel,
      ),
      h(
        'div',
        {
          style: {
            display: 'flex',
            fontSize: isVertical ? 28 : 26,
            fontWeight: 700,
            letterSpacing: '-0.015em',
          },
        },
        urlDisplay,
      ),
    ),
    h(
      'div',
      {
        style: {
          display: 'flex',
          padding: isVertical ? '12px 24px' : '10px 22px',
          borderRadius: 14,
          backgroundColor: hexToRgba(palette.surface, 0.9),
          border: `1px solid ${palette.border}`,
          fontSize: isVertical ? 20 : 18,
          fontWeight: 500,
          color: palette.textSecondary,
        },
      },
      portfolioLine,
    ),
  );

  return { bodyNode, texts };
}

/**
 * Renders 5 dedicated native-aspect-ratio slides (`1080x1920` for vertical or
 * `1920x1080` for landscape) directly from `ProjectBrief` using the card template system.
 *
 * Guarantees:
 * - Zero stretching or cropping of 4:5 carousel slides.
 * - Zero ellipsis (`...` / `…`) in any slide copy.
 * - Measured foreground ink bounds checked against the reserved caption zone at 1.00x and 1.06x zoom.
 */
export async function renderDedicatedFallbackSlides(
  input: DedicatedFallbackSlidesInput,
  options: {
    orientation: SlideOrientation;
    outputDir: string;
  },
): Promise<DedicatedSlideDeckResult> {
  const zones = getVideoSlideSafeZones(options.orientation);
  const isVertical = options.orientation === 'vertical';
  const safe = zones.contentSafeZone;

  const slidePaths: string[] = [];
  const measurements: MeasuredSlideLayout[] = [];

  for (let i = 0; i < CAROUSEL_SLIDE_KEYS.length; i += 1) {
    const slideKey = CAROUSEL_SLIDE_KEYS[i]!;
    const meta = SLIDE_META[slideKey];
    const { bodyNode, texts } = buildDedicatedSlideContent(input, slideKey, options.orientation);

    const foregroundTree = h(
      'div',
      {
        style: {
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          fontFamily: 'Geist',
          color: input.palette.textPrimary,
          paddingTop: safe.y,
          paddingLeft: safe.x,
          paddingRight: zones.canvasWidth - (safe.x + safe.width),
        },
      },
      h(
        'div',
        {
          style: {
            width: safe.width,
            height: safe.height,
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            gap: isVertical ? 24 : 18,
          },
        },
        buildSlideHeader(slideKey, i, input.palette, isVertical),
        bodyNode,
        buildBrandStrip(input.brand, input.palette, {
          compact: !isVertical,
          rightBadge: meta.badge,
        }),
      ),
    );

    const slideId = `${options.orientation}-slide-${i + 1}-${slideKey}`;
    const rendered = await renderVerifiedSlidePng({
      slideId,
      orientation: options.orientation,
      palette: input.palette,
      foregroundTree,
      textsToAudit: [...texts, input.brand.authorName, input.brand.portfolioDomain],
    });

    const outPath = path.join(options.outputDir, `${slideId}.png`);
    await writeFile(outPath, rendered.png);
    slidePaths.push(outPath);
    measurements.push(rendered.measurement);
  }

  return {
    orientation: options.orientation,
    width: zones.canvasWidth,
    height: zones.canvasHeight,
    slidePaths,
    measurements,
  };
}
