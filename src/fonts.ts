import { stat } from 'node:fs/promises';
import path from 'node:path';

/**
 * Single source of truth for burned-in caption fonts: which bundled font each caption language
 * uses, at which size per orientation, and the measured layout metrics the caption-zone
 * estimator relies on. ffmpeg libass loads these files via `fontsdir=assets/fonts`; no system
 * font is relied on for captions.
 *
 * Both fonts are SIL OFL 1.1 (license text alongside each file in assets/fonts/):
 * - Noto Nastaliq Urdu Bold: static wght=700 instance of the official notofonts/nastaliq v3.007
 *   variable font, built with fontTools `instancer` (v3.007's vertical metrics are the ones the
 *   approved sizes were previewed with; v4.000 has taller win metrics and renders ~24% smaller).
 * - Inter Bold 4.1 (rsms/inter release `extras/ttf/Inter-Bold.ttf`), for English captions and
 *   for every non-Arabic-script run inside Urdu lines (Latin words, ASCII digits/punctuation).
 *
 * Both files ARE the bold face, so libass selects them for ASS Bold=-1 without synthesizing
 * extra emboldening (verified: Bold=-1 and Bold=0 render pixel-identically).
 */
export const DEFAULT_FONTS_DIR = 'assets/fonts';

export type CaptionOrientation = 'landscape' | 'vertical';

/**
 * libass layout metrics as fractions of the ASS Fontsize, measured by rendering the committed
 * file with ffmpeg/libass (method in docs/handoff.md; re-measure whenever a font file changes):
 * - linePitchEm: distance between wrapped lines.
 * - inkAboveEm / inkBelowEm: how far ink can reach above / below the bottom of a line's box
 *   (libass bottom-aligns the last line box at PlayResY - MarginV), worst case over tall
 *   Nastaliq stacks and deep descenders.
 * - avgCharWidthEm / spaceWidthEm: upper bounds on the advance of a visible character / space.
 */
export interface CaptionFontMetrics {
  linePitchEm: number;
  inkAboveEm: number;
  inkBelowEm: number;
  avgCharWidthEm: number;
  spaceWidthEm: number;
}

export interface BundledCaptionFont {
  /** Name-table family (ID 1); used verbatim as the ASS Fontname / `\fn` value. */
  family: string;
  /** Name-table PostScript name (ID 6); libass logs it when it selects the face. */
  postscriptName: string;
  file: string;
  licenseFile: string;
  metrics: CaptionFontMetrics;
}

export const NOTO_NASTALIQ_URDU_BOLD: BundledCaptionFont = {
  family: 'Noto Nastaliq Urdu',
  postscriptName: 'NotoNastaliqUrdu-Bold',
  file: 'NotoNastaliqUrdu-Bold.ttf',
  licenseFile: 'OFL-NotoNastaliqUrdu.txt',
  // Measured: pitch 1.00 (1.04 when an Inter run shares the line), ink above <= 1.194, below <= 0.035,
  // <= 0.293 em per character incl. spaces over the real cues + a stress set of tall/long words.
  metrics: { linePitchEm: 1.06, inkAboveEm: 1.22, inkBelowEm: 0.05, avgCharWidthEm: 0.32, spaceWidthEm: 0.14 },
};

export const INTER_BOLD: BundledCaptionFont = {
  family: 'Inter',
  postscriptName: 'Inter-Bold',
  file: 'Inter-Bold.ttf',
  licenseFile: 'OFL-Inter.txt',
  // Measured: pitch 1.00, ink above <= 0.903, below <= 0 (descenders stay in the box), <= 0.511 em per char.
  metrics: { linePitchEm: 1.0, inkAboveEm: 0.95, inkBelowEm: 0.02, avgCharWidthEm: 0.55, spaceWidthEm: 0.25 },
};

export const BUNDLED_CAPTION_FONTS: readonly BundledCaptionFont[] = [NOTO_NASTALIQ_URDU_BOLD, INTER_BOLD];

export interface CaptionFontConfig {
  /** Font of the ASS Caption style (the line's base script). */
  font: BundledCaptionFont;
  fontSize: Record<CaptionOrientation, number>;
  /** Font + size for non-Arabic-script runs inside the line (same as `font` for Latin captions). */
  latinFont: BundledCaptionFont;
  latinFontSize: Record<CaptionOrientation, number>;
}

/**
 * Per-language caption fonts and sizes. `latin` covers English and Roman Urdu captions;
 * `urdu` covers Urdu-script (RTL) captions.
 */
export const CAPTION_FONTS: Record<'latin' | 'urdu', CaptionFontConfig> = {
  latin: {
    font: INTER_BOLD,
    fontSize: { landscape: 62, vertical: 70 },
    latinFont: INTER_BOLD,
    latinFontSize: { landscape: 62, vertical: 70 },
  },
  urdu: {
    font: NOTO_NASTALIQ_URDU_BOLD,
    fontSize: { landscape: 95, vertical: 108 },
    latinFont: INTER_BOLD,
    latinFontSize: { landscape: 60, vertical: 68 },
  },
};

export function findBundledCaptionFont(family: string): BundledCaptionFont | undefined {
  const wanted = family.trim().toLowerCase();
  return BUNDLED_CAPTION_FONTS.find((f) => f.family.toLowerCase() === wanted);
}

export function bundledFontPath(font: BundledCaptionFont, fontsDir: string = DEFAULT_FONTS_DIR): string {
  return path.resolve(fontsDir, font.file);
}

/** Smallest plausible size of a real font file; guards against empty/LFS-pointer files. */
const MIN_FONT_BYTES = 50_000;

/**
 * Returns a human-readable problem for every required caption font (and its license file) that
 * is missing or implausibly small in `fontsDir`; empty when all are present.
 */
export async function findMissingCaptionFonts(
  fonts: readonly BundledCaptionFont[] = BUNDLED_CAPTION_FONTS,
  fontsDir: string = DEFAULT_FONTS_DIR,
): Promise<string[]> {
  const problems: string[] = [];
  for (const font of fonts) {
    const fontPath = bundledFontPath(font, fontsDir);
    try {
      const info = await stat(fontPath);
      if (!info.isFile() || info.size < MIN_FONT_BYTES) {
        problems.push(`${font.family}: "${fontPath}" is empty or truncated (${info.size} bytes).`);
      }
    } catch {
      problems.push(`${font.family}: "${fontPath}" not found.`);
    }
    try {
      await stat(path.resolve(fontsDir, font.licenseFile));
    } catch {
      problems.push(`${font.family}: license file "${font.licenseFile}" missing next to the font.`);
    }
  }
  return problems;
}

// ----------------------------------------------------------------------------
// Script runs: which characters of an Urdu line are drawn with which font
// ----------------------------------------------------------------------------

/** Arabic-script blocks drawn by the Urdu font (letters, marks, Urdu digits, ، ؛ ؟ ۔). */
const ARABIC_SCRIPT_RE = /[؀-ۿݐ-ݿࢠ-ࣿﭐ-﷿ﹰ-﻿]/;
/** Invisible format controls that belong to whichever run surrounds them. */
const FORMAT_CONTROL_RE = /[​-‏⁠-⁯︀-️]/;

export type ScriptRunKind = 'arabic' | 'latin';

export interface ScriptRun {
  kind: ScriptRunKind;
  text: string;
}

/**
 * Splits text into runs for the Urdu caption font vs the Latin font. Every visible character
 * that is not Arabic script (Latin letters, ASCII digits, ASCII/typographic punctuation) is a
 * Latin run. Whitespace that touches a Latin run is put INSIDE that run: Noto Nastaliq's space is
 * ~0.13 em, so a Nastaliq space next to a Latin word visually collapses (the ے swash overlaps it).
 * Whitespace between two Arabic-script runs stays Arabic.
 */
export function splitScriptRuns(text: string): ScriptRun[] {
  type Cls = ScriptRunKind | 'space' | 'format';
  const chars = [...text];
  const cls: Cls[] = chars.map((ch) => {
    if (/\s/.test(ch)) return 'space';
    if (FORMAT_CONTROL_RE.test(ch)) return 'format';
    return ARABIC_SCRIPT_RE.test(ch) ? 'arabic' : 'latin';
  });

  const resolved: ScriptRunKind[] = new Array(chars.length);
  const nearest = (from: number, step: 1 | -1): ScriptRunKind | undefined => {
    for (let j = from; j >= 0 && j < chars.length; j += step) {
      const c = cls[j]!;
      if (c === 'arabic' || c === 'latin') return c;
    }
    return undefined;
  };
  for (let i = 0; i < chars.length; i += 1) {
    const c = cls[i]!;
    if (c === 'arabic' || c === 'latin') {
      resolved[i] = c;
      continue;
    }
    const prev = nearest(i - 1, -1);
    const next = nearest(i + 1, 1);
    if (c === 'space') {
      resolved[i] = prev === 'latin' || next === 'latin' ? 'latin' : 'arabic';
    } else {
      resolved[i] = prev ?? next ?? 'arabic';
    }
  }

  const runs: ScriptRun[] = [];
  chars.forEach((ch, i) => {
    const kind = resolved[i]!;
    const last = runs[runs.length - 1];
    if (last && last.kind === kind) last.text += ch;
    else runs.push({ kind, text: ch });
  });
  return runs;
}

// ----------------------------------------------------------------------------
// Minimal sfnt (TrueType/OpenType) reader: enough to prove a bundled file is the font we expect
// (family, weight, static, embeddable) and covers the characters captions need.
// ----------------------------------------------------------------------------

export interface SfntFontInfo {
  family: string;
  postscriptName: string;
  subfamily: string;
  weightClass: number;
  /** OS/2 fsType; 0 = installable embedding (no restrictions). */
  fsType: number;
  isVariable: boolean;
  hasCodePoint(cp: number): boolean;
}

export function readSfntFontInfo(buf: Buffer): SfntFontInfo {
  const tag = buf.toString('latin1', 0, 4);
  if (tag !== '\u0000\u0001\u0000\u0000' && tag !== 'OTTO' && tag !== 'true') {
    throw new Error(`Not a TrueType/OpenType font (sfnt version "${JSON.stringify(tag)}").`);
  }
  const numTables = buf.readUInt16BE(4);
  const tables = new Map<string, { offset: number; length: number }>();
  for (let i = 0; i < numTables; i += 1) {
    const rec = 12 + i * 16;
    tables.set(buf.toString('latin1', rec, rec + 4), {
      offset: buf.readUInt32BE(rec + 8),
      length: buf.readUInt32BE(rec + 12),
    });
  }
  const need = (name: string) => {
    const t = tables.get(name);
    if (!t || t.offset + t.length > buf.length) throw new Error(`Font has no valid "${name}" table.`);
    return t;
  };

  // name table: prefer Windows/Unicode/en-US records
  const nameT = need('name');
  const count = buf.readUInt16BE(nameT.offset + 2);
  const strings = nameT.offset + buf.readUInt16BE(nameT.offset + 4);
  const names = new Map<number, string>();
  for (let i = 0; i < count; i += 1) {
    const r = nameT.offset + 6 + i * 12;
    const platform = buf.readUInt16BE(r);
    const encoding = buf.readUInt16BE(r + 2);
    const language = buf.readUInt16BE(r + 4);
    const nameId = buf.readUInt16BE(r + 6);
    const len = buf.readUInt16BE(r + 8);
    const off = strings + buf.readUInt16BE(r + 10);
    if (platform === 3 && encoding === 1 && language === 0x409 && !names.has(nameId)) {
      let value = '';
      for (let c = 0; c + 1 < len; c += 2) value += String.fromCharCode(buf.readUInt16BE(off + c));
      names.set(nameId, value);
    }
  }

  const os2 = need('OS/2');
  const weightClass = buf.readUInt16BE(os2.offset + 4);
  const fsType = buf.readUInt16BE(os2.offset + 8);

  // cmap: Windows Unicode BMP (3,1) format 4 and/or full repertoire (3,10) format 12
  const cmapT = need('cmap');
  const subtables = buf.readUInt16BE(cmapT.offset + 2);
  const ranges: Array<[number, number]> = [];
  const format4Lookups: Array<(cp: number) => boolean> = [];
  for (let i = 0; i < subtables; i += 1) {
    const r = cmapT.offset + 4 + i * 8;
    const platform = buf.readUInt16BE(r);
    const encoding = buf.readUInt16BE(r + 2);
    if (platform !== 3 || (encoding !== 1 && encoding !== 10)) continue;
    const st = cmapT.offset + buf.readUInt32BE(r + 4);
    const format = buf.readUInt16BE(st);
    if (format === 12) {
      const groups = buf.readUInt32BE(st + 12);
      for (let g = 0; g < groups; g += 1) {
        const gr = st + 16 + g * 12;
        if (buf.readUInt32BE(gr + 8) !== 0) ranges.push([buf.readUInt32BE(gr), buf.readUInt32BE(gr + 4)]);
      }
    } else if (format === 4) {
      const segX2 = buf.readUInt16BE(st + 6);
      const ends = st + 14;
      const starts = ends + segX2 + 2;
      const deltas = starts + segX2;
      const rangeOffsets = deltas + segX2;
      format4Lookups.push((cp) => {
        if (cp > 0xffff) return false;
        for (let s = 0; s < segX2 / 2; s += 1) {
          const end = buf.readUInt16BE(ends + s * 2);
          if (cp > end) continue;
          const start = buf.readUInt16BE(starts + s * 2);
          if (cp < start) return false;
          const delta = buf.readUInt16BE(deltas + s * 2);
          const ro = buf.readUInt16BE(rangeOffsets + s * 2);
          if (ro === 0) return ((cp + delta) & 0xffff) !== 0;
          const glyphAt = rangeOffsets + s * 2 + ro + (cp - start) * 2;
          const glyph = buf.readUInt16BE(glyphAt);
          return glyph !== 0 && ((glyph + delta) & 0xffff) !== 0;
        }
        return false;
      });
    }
  }

  return {
    family: names.get(1) ?? '',
    postscriptName: names.get(6) ?? '',
    subfamily: names.get(2) ?? '',
    weightClass,
    fsType,
    isVariable: tables.has('fvar'),
    hasCodePoint: (cp) => ranges.some(([a, b]) => cp >= a && cp <= b) || format4Lookups.some((f) => f(cp)),
  };
}

/** Code points every Urdu caption needs from the Urdu font: letters, marks, Urdu digits, punctuation. */
export const REQUIRED_URDU_CODE_POINTS: readonly number[] = [
  ...'ءآأؤإئابةتثجحخدذرزسشصضطظعغفقكلمنهوىيٹپچڈڑژکگںھہۂۃیےۓ',
  ...'ًٌٍَُِّْٰٔ',
  ...'۰۱۲۳۴۵۶۷۸۹',
  ...'،؛؟۔',
].map((ch) => ch.codePointAt(0)!);

/** Code points the Latin font must cover: ASCII printable + the typographic marks the Urdu guard allows. */
export const REQUIRED_LATIN_CODE_POINTS: readonly number[] = [
  ...Array.from({ length: 0x7e - 0x20 + 1 }, (_, i) => 0x20 + i),
  ...' “”‘’–—…«»'.split('').map((ch) => ch.codePointAt(0)!),
];

/**
 * Checks a bundled font file is the face src/fonts.ts expects: matching family, Bold (700),
 * static (not variable), unrestricted embedding (fsType 0), and full coverage of `required`.
 */
export function verifyBundledFontFile(
  font: BundledCaptionFont,
  buf: Buffer,
  required: readonly number[],
): string[] {
  const problems: string[] = [];
  let info: SfntFontInfo;
  try {
    info = readSfntFontInfo(buf);
  } catch (error) {
    return [`${font.file}: unreadable (${(error as Error).message})`];
  }
  if (info.family !== font.family) problems.push(`${font.file}: family "${info.family}", expected "${font.family}".`);
  if (info.postscriptName !== font.postscriptName) {
    problems.push(`${font.file}: PostScript name "${info.postscriptName}", expected "${font.postscriptName}".`);
  }
  if (info.weightClass !== 700) problems.push(`${font.file}: weight ${info.weightClass}, expected 700 (Bold).`);
  if (info.isVariable) problems.push(`${font.file}: is a variable font; a static Bold instance is required.`);
  if (info.fsType !== 0) problems.push(`${font.file}: fsType ${info.fsType} restricts embedding.`);
  const missing = required.filter((cp) => !info.hasCodePoint(cp));
  if (missing.length > 0) {
    problems.push(
      `${font.file}: missing glyphs for ${missing.map((cp) => `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`).join(' ')}.`,
    );
  }
  return problems;
}

export const REQUIRED_CODE_POINTS_BY_FONT = new Map<BundledCaptionFont, readonly number[]>([
  [NOTO_NASTALIQ_URDU_BOLD, REQUIRED_URDU_CODE_POINTS],
  [INTER_BOLD, REQUIRED_LATIN_CODE_POINTS],
]);
