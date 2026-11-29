import sharp from 'sharp';

export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

export interface HslColor {
  h: number; // 0..360
  s: number; // 0..1
  l: number; // 0..1
}

export interface CardPalette {
  /** Source of the derived accent hue */
  source: 'logo' | 'screenshot' | 'language' | 'hash';
  /** Dark or light surface polarity */
  mode: 'dark' | 'light';
  /** Outer canvas background */
  bg: string;
  /** Secondary gradient stop for outer canvas */
  bgAlt: string;
  /** Elevated card/panel surface */
  surface: string;
  /** Stronger elevated surface (stat tiles, browser chrome) */
  surfaceElevated: string;
  /** Subtle border color */
  border: string;
  /** Stronger accent-tinted border */
  borderStrong: string;
  /** Primary accent color (vibrant brand color) */
  accent: string;
  /** WCAG AA text-safe accent color on bg/surface (>= 4.5:1) */
  accentText: string;
  /** Secondary complementary accent */
  accentSecondary: string;
  /** Soft translucent glow derived from primary accent */
  accentGlow: string;
  /** Soft translucent glow derived from secondary accent */
  secondaryGlow: string;
  /** Soft tinted pill background */
  accentSoftBg: string;
  /** Text color for content placed directly on `accent` (>= 4.5:1) */
  onAccent: string;
  /** Primary heading/body text (>= 7:1 on bg & surface) */
  textPrimary: string;
  /** Secondary description text (>= 4.5:1 on bg & surface) */
  textSecondary: string;
  /** Muted metadata text (>= 4.5:1 on bg & surface) */
  textMuted: string;
  /** Primary brand swatches extracted or derived */
  swatches: string[];
}

export const LANGUAGE_COLORS: Record<string, string> = {
  typescript: '#3178c6',
  javascript: '#eab308',
  python: '#3b82f6',
  html: '#f97316',
  css: '#a855f7',
  rust: '#ea580c',
  go: '#06b6d4',
  java: '#ef4444',
  'c++': '#ec4899',
  c: '#64748b',
  'c#': '#22c55e',
  php: '#818cf8',
  ruby: '#f43f5e',
  swift: '#fb7185',
  kotlin: '#a855f7',
  dart: '#38bdf8',
  shell: '#4ade80',
};

const FALLBACK_ACCENT_HEXES = [
  '#38bdf8', // sky
  '#818cf8', // indigo
  '#34d399', // emerald
  '#a78bfa', // violet
  '#22d3ee', // cyan
  '#fb923c', // orange
  '#f472b6', // pink
  '#60a5fa', // blue
] as const;

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function hashStringFnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

export function hexToRgb(hex: string): RgbColor {
  const normalized = hex.trim().replace(/^#/, '');
  const full =
    normalized.length === 3
      ? normalized
          .split('')
          .map((ch) => `${ch}${ch}`)
          .join('')
      : normalized;

  if (!/^[0-9a-fA-F]{6}$/.test(full)) {
    throw new Error(`Invalid hex color: "${hex}"`);
  }

  return {
    r: Number.parseInt(full.slice(0, 2), 16),
    g: Number.parseInt(full.slice(2, 4), 16),
    b: Number.parseInt(full.slice(4, 6), 16),
  };
}

export function rgbToHex({ r, g, b }: RgbColor): string {
  const toByte = (v: number) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0');
  return `#${toByte(r)}${toByte(g)}${toByte(b)}`;
}

export function hexToRgba(hex: string, alpha: number): string {
  const { r, g, b } = hexToRgb(hex);
  const a = clamp(alpha, 0, 1);
  return `rgba(${r}, ${g}, ${b}, ${Number(a.toFixed(3))})`;
}

export function rgbToHsl({ r, g, b }: RgbColor): HslColor {
  const rn = clamp(r, 0, 255) / 255;
  const gn = clamp(g, 0, 255) / 255;
  const bn = clamp(b, 0, 255) / 255;

  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;

  if (max === min) {
    return { h: 0, s: 0, l };
  }

  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);

  let h = 0;
  if (max === rn) {
    h = (gn - bn) / d + (gn < bn ? 6 : 0);
  } else if (max === gn) {
    h = (bn - rn) / d + 2;
  } else {
    h = (rn - gn) / d + 4;
  }
  h *= 60;

  return { h: ((h % 360) + 360) % 360, s, l };
}

export function hslToRgb({ h, s, l }: HslColor): RgbColor {
  const hue = ((h % 360) + 360) % 360;
  const sat = clamp(s, 0, 1);
  const lig = clamp(l, 0, 1);

  if (sat === 0) {
    const gray = Math.round(lig * 255);
    return { r: gray, g: gray, b: gray };
  }

  const c = (1 - Math.abs(2 * lig - 1)) * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = lig - c / 2;

  let rp = 0;
  let gp = 0;
  let bp = 0;

  if (hue < 60) {
    rp = c;
    gp = x;
  } else if (hue < 120) {
    rp = x;
    gp = c;
  } else if (hue < 180) {
    gp = c;
    bp = x;
  } else if (hue < 240) {
    gp = x;
    bp = c;
  } else if (hue < 300) {
    rp = x;
    bp = c;
  } else {
    rp = c;
    bp = x;
  }

  return {
    r: Math.round((rp + m) * 255),
    g: Math.round((gp + m) * 255),
    b: Math.round((bp + m) * 255),
  };
}

export function hslToHex(hsl: HslColor): string {
  return rgbToHex(hslToRgb(hsl));
}

function linearizeChannel(channel255: number): number {
  const srgb = clamp(channel255, 0, 255) / 255;
  return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
}

/**
 * WCAG 2.1 relative luminance in [0, 1].
 */
export function relativeLuminance(color: string | RgbColor): number {
  const rgb = typeof color === 'string' ? hexToRgb(color) : color;
  const r = linearizeChannel(rgb.r);
  const g = linearizeChannel(rgb.g);
  const b = linearizeChannel(rgb.b);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * WCAG 2.1 contrast ratio in [1, 21].
 */
export function contrastRatio(foreground: string | RgbColor, background: string | RgbColor): number {
  const l1 = relativeLuminance(foreground);
  const l2 = relativeLuminance(background);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * Adjusts `fgHex` lightness (preserving hue and saturation as much as possible)
 * until its WCAG contrast ratio against `bgHex` is >= `minRatio`.
 * Falls back to crisp white (#fafafa) or near-black (#09090b) if needed.
 */
export function ensureWcagContrast(
  fgHex: string,
  bgHex: string,
  minRatio = 4.5,
): string {
  const currentRatio = contrastRatio(fgHex, bgHex);
  if (currentRatio >= minRatio) {
    return rgbToHex(hexToRgb(fgHex));
  }

  const bgLum = relativeLuminance(bgHex);
  const fgHsl = rgbToHsl(hexToRgb(fgHex));

  // Try moving toward lighter first on dark backgrounds, darker first on light backgrounds.
  const directions: Array<1 | -1> = bgLum < 0.35 ? [1, -1] : [-1, 1];

  for (const dir of directions) {
    let bestHex: string | null = null;
    for (let step = 1; step <= 40; step += 1) {
      const candidateL = clamp(fgHsl.l + dir * (step * 0.025), 0.02, 0.98);
      // Slightly relax extreme saturation near white/black so readability stays clean
      const candidateS =
        candidateL > 0.88 || candidateL < 0.14 ? Math.min(fgHsl.s, 0.75) : fgHsl.s;
      const candidateHex = hslToHex({ h: fgHsl.h, s: candidateS, l: candidateL });
      if (contrastRatio(candidateHex, bgHex) >= minRatio) {
        bestHex = candidateHex;
        break;
      }
    }
    if (bestHex) {
      return bestHex;
    }
  }

  const whiteRatio = contrastRatio('#fafafa', bgHex);
  const blackRatio = contrastRatio('#09090b', bgHex);
  return whiteRatio >= blackRatio ? '#fafafa' : '#09090b';
}

/**
 * Ensures `fgHex` meets `minRatio` against ALL provided background hexes.
 */
export function ensureWcagContrastAgainstAll(
  fgHex: string,
  bgHexes: readonly string[],
  minRatio = 4.5,
): string {
  const uniqueBgs = [...new Set(bgHexes)];
  if (uniqueBgs.length === 0) {
    return rgbToHex(hexToRgb(fgHex));
  }

  const satisfiesAll = (candidate: string) =>
    uniqueBgs.every((bg) => contrastRatio(candidate, bg) >= minRatio);

  if (satisfiesAll(fgHex)) {
    return rgbToHex(hexToRgb(fgHex));
  }

  const avgLum =
    uniqueBgs.reduce((acc, bg) => acc + relativeLuminance(bg), 0) / uniqueBgs.length;
  const fgHsl = rgbToHsl(hexToRgb(fgHex));
  const directions: Array<1 | -1> = avgLum < 0.35 ? [1, -1] : [-1, 1];

  for (const dir of directions) {
    for (let step = 1; step <= 48; step += 1) {
      const candidateL = clamp(fgHsl.l + dir * (step * 0.02), 0.02, 0.98);
      const candidateS =
        candidateL > 0.9 || candidateL < 0.12 ? Math.min(fgHsl.s, 0.65) : fgHsl.s;
      const candidateHex = hslToHex({ h: fgHsl.h, s: candidateS, l: candidateL });
      if (satisfiesAll(candidateHex)) {
        return candidateHex;
      }
    }
  }

  const whiteMin = Math.min(...uniqueBgs.map((bg) => contrastRatio('#ffffff', bg)));
  const blackMin = Math.min(...uniqueBgs.map((bg) => contrastRatio('#000000', bg)));
  return whiteMin >= blackMin ? '#ffffff' : '#000000';
}

export interface ExtractedColors {
  primary: string | null;
  secondary: string | null;
  swatches: string[];
  averageLuminance: number;
}

function hueDistance(h1: number, h2: number): number {
  const diff = Math.abs(h1 - h2) % 360;
  return diff > 180 ? 360 - diff : diff;
}

/**
 * Extracts dominant brand colors from an image buffer (logo or screenshot) using sharp.
 * Ignores transparent pixels and weights vibrant hues over neutral backgrounds.
 */
export async function extractDominantColors(
  imageBytes: Buffer | null | undefined,
): Promise<ExtractedColors | null> {
  if (!imageBytes || imageBytes.byteLength === 0) {
    return null;
  }

  try {
    const { data, info } = await sharp(imageBytes)
      .ensureAlpha()
      .resize(48, 48, { fit: 'inside', withoutEnlargement: true })
      .raw()
      .toBuffer({ resolveWithObject: true });

    const channels = info.channels;
    if (channels < 4 || data.length === 0) {
      return null;
    }

    interface Bucket {
      rSum: number;
      gSum: number;
      bSum: number;
      count: number;
      satSum: number;
      lumSum: number;
    }

    const buckets = new Map<number, Bucket>();
    let totalOpaque = 0;
    let totalLum = 0;

    for (let i = 0; i < data.length; i += channels) {
      const r = data[i] ?? 0;
      const g = data[i + 1] ?? 0;
      const b = data[i + 2] ?? 0;
      const a = data[i + 3] ?? 255;

      if (a < 128) continue;

      totalOpaque += 1;
      const lum = relativeLuminance({ r, g, b });
      totalLum += lum;

      const hsl = rgbToHsl({ r, g, b });
      // Quantize to 5-bit per channel (32 levels) for accurate brand color clustering
      const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
      const existing = buckets.get(key);
      if (existing) {
        existing.rSum += r;
        existing.gSum += g;
        existing.bSum += b;
        existing.count += 1;
        existing.satSum += hsl.s;
        existing.lumSum += hsl.l;
      } else {
        buckets.set(key, {
          rSum: r,
          gSum: g,
          bSum: b,
          count: 1,
          satSum: hsl.s,
          lumSum: hsl.l,
        });
      }
    }

    if (totalOpaque === 0 || buckets.size === 0) {
      return null;
    }

    const candidates = [...buckets.values()].map((bucket) => {
      const avgRgb: RgbColor = {
        r: Math.round(bucket.rSum / bucket.count),
        g: Math.round(bucket.gSum / bucket.count),
        b: Math.round(bucket.bSum / bucket.count),
      };
      const hsl = rgbToHsl(avgRgb);
      const isNearWhiteOrBlack = hsl.l > 0.92 || hsl.l < 0.08;
      const isNeutral = hsl.s < 0.14;

      // Strongly prefer saturated, mid-lightness brand tones over white/dark page backdrops
      const vibrancyWeight = isNearWhiteOrBlack
        ? 0.05
        : isNeutral
          ? 0.18
          : 0.55 + hsl.s * 2.2 * (1 - Math.abs(hsl.l - 0.52));

      return {
        hex: rgbToHex(avgRgb),
        hsl,
        count: bucket.count,
        score: bucket.count * vibrancyWeight,
        vibrant: !isNearWhiteOrBlack && !isNeutral,
      };
    });

    candidates.sort((a, b) => b.score - a.score);

    const vibrantCandidates = candidates.filter((c) => c.vibrant);
    const primaryCandidate = vibrantCandidates[0] ?? null;

    let secondaryCandidate: (typeof candidates)[number] | null = null;
    if (primaryCandidate) {
      secondaryCandidate =
        vibrantCandidates.find(
          (c) => hueDistance(c.hsl.h, primaryCandidate.hsl.h) >= 35,
        ) ?? null;
    }

    const swatches: string[] = [];
    for (const c of vibrantCandidates) {
      if (swatches.length >= 4) break;
      const tooClose = swatches.some((existingHex) => {
        const existingHsl = rgbToHsl(hexToRgb(existingHex));
        return hueDistance(existingHsl.h, c.hsl.h) < 22 && Math.abs(existingHsl.l - c.hsl.l) < 0.18;
      });
      if (!tooClose) {
        swatches.push(c.hex);
      }
    }

    return {
      primary: primaryCandidate?.hex ?? null,
      secondary: secondaryCandidate?.hex ?? null,
      swatches,
      averageLuminance: totalLum / totalOpaque,
    };
  } catch {
    return null;
  }
}

export interface DerivePaletteInput {
  repoName: string;
  language?: string | null;
  logoBytes?: Buffer | null;
  screenshotBytes?: Buffer | null;
  preferredMode?: 'dark' | 'light';
}

export function buildPaletteFromAccent(
  accentHex: string,
  secondaryHex: string | null,
  source: CardPalette['source'],
  mode: 'dark' | 'light' = 'dark',
  extraSwatches: readonly string[] = [],
): CardPalette {
  const baseHsl = rgbToHsl(hexToRgb(accentHex));
  const primaryHue = baseHsl.h;
  const primarySat = clamp(baseHsl.s < 0.25 ? 0.65 : baseHsl.s, 0.45, 0.88);
  const secondaryHsl = secondaryHex
    ? rgbToHsl(hexToRgb(secondaryHex))
    : { h: (primaryHue + 36) % 360, s: clamp(primarySat * 0.9, 0.45, 0.85), l: 0.6 };

  // Build refined studio background & elevated surfaces subtly tinted with the project hue
  const bg =
    mode === 'dark'
      ? hslToHex({ h: primaryHue, s: 0.22, l: 0.055 })
      : hslToHex({ h: primaryHue, s: 0.18, l: 0.965 });
  const bgAlt =
    mode === 'dark'
      ? hslToHex({ h: (primaryHue + 18) % 360, s: 0.25, l: 0.09 })
      : hslToHex({ h: (primaryHue + 18) % 360, s: 0.22, l: 0.925 });
  const surface =
    mode === 'dark'
      ? hslToHex({ h: primaryHue, s: 0.18, l: 0.095 })
      : hslToHex({ h: primaryHue, s: 0.12, l: 0.995 });
  const surfaceElevated =
    mode === 'dark'
      ? hslToHex({ h: primaryHue, s: 0.17, l: 0.135 })
      : hslToHex({ h: primaryHue, s: 0.16, l: 0.945 });

  const accentL = mode === 'dark' ? clamp(baseHsl.l, 0.54, 0.68) : clamp(baseHsl.l, 0.34, 0.48);
  const accent = hslToHex({ h: primaryHue, s: primarySat, l: accentL });
  const accentSecondary = hslToHex({
    h: secondaryHsl.h,
    s: clamp(secondaryHsl.s, 0.45, 0.85),
    l: mode === 'dark' ? clamp(secondaryHsl.l, 0.54, 0.7) : clamp(secondaryHsl.l, 0.34, 0.5),
  });

  const allTextSurfaces = [bg, bgAlt, surface, surfaceElevated];

  const textPrimaryRaw = mode === 'dark' ? '#f8fafc' : '#0f172a';
  const textSecondaryRaw =
    mode === 'dark'
      ? hslToHex({ h: primaryHue, s: 0.12, l: 0.78 })
      : hslToHex({ h: primaryHue, s: 0.16, l: 0.28 });
  const textMutedRaw =
    mode === 'dark'
      ? hslToHex({ h: primaryHue, s: 0.1, l: 0.66 })
      : hslToHex({ h: primaryHue, s: 0.14, l: 0.38 });

  const textPrimary = ensureWcagContrastAgainstAll(textPrimaryRaw, allTextSurfaces, 7.0);
  const textSecondary = ensureWcagContrastAgainstAll(textSecondaryRaw, allTextSurfaces, 4.5);
  const textMuted = ensureWcagContrastAgainstAll(textMutedRaw, allTextSurfaces, 4.5);
  const accentText = ensureWcagContrastAgainstAll(accent, allTextSurfaces, 4.5);
  const onAccent = ensureWcagContrast('#ffffff', accent, 4.5);

  const border =
    mode === 'dark'
      ? hslToHex({ h: primaryHue, s: 0.18, l: 0.22 })
      : hslToHex({ h: primaryHue, s: 0.16, l: 0.84 });
  const borderStrong =
    mode === 'dark'
      ? hslToHex({ h: primaryHue, s: 0.45, l: 0.36 })
      : hslToHex({ h: primaryHue, s: 0.38, l: 0.65 });

  const swatches = [accent, accentSecondary, ...extraSwatches]
    .filter((hex, idx, arr) => arr.indexOf(hex) === idx)
    .slice(0, 4);

  return {
    source,
    mode,
    bg,
    bgAlt,
    surface,
    surfaceElevated,
    border,
    borderStrong,
    accent,
    accentText,
    accentSecondary,
    accentGlow: hexToRgba(accent, mode === 'dark' ? 0.22 : 0.14),
    secondaryGlow: hexToRgba(accentSecondary, mode === 'dark' ? 0.16 : 0.1),
    accentSoftBg: hexToRgba(accent, mode === 'dark' ? 0.16 : 0.12),
    onAccent,
    textPrimary,
    textSecondary,
    textMuted,
    swatches,
  };
}

/**
 * Derives a cohesive, WCAG-contrast-checked palette for a project from its
 * logo and/or live homepage screenshot, falling back to language color or repo hash.
 */
export async function deriveProjectPalette(input: DerivePaletteInput): Promise<CardPalette> {
  const mode = input.preferredMode ?? 'dark';

  const logoColors = await extractDominantColors(input.logoBytes);
  if (logoColors?.primary) {
    return buildPaletteFromAccent(
      logoColors.primary,
      logoColors.secondary,
      'logo',
      mode,
      logoColors.swatches,
    );
  }

  const screenshotColors = await extractDominantColors(input.screenshotBytes);
  if (screenshotColors?.primary) {
    return buildPaletteFromAccent(
      screenshotColors.primary,
      screenshotColors.secondary,
      'screenshot',
      mode,
      screenshotColors.swatches,
    );
  }

  const langKey = input.language?.trim().toLowerCase() ?? '';
  const langHex = langKey ? LANGUAGE_COLORS[langKey] : undefined;
  if (langHex) {
    return buildPaletteFromAccent(langHex, null, 'language', mode);
  }

  const hashIndex = hashStringFnv1a(input.repoName.trim().toLowerCase()) % FALLBACK_ACCENT_HEXES.length;
  const fallbackHex = FALLBACK_ACCENT_HEXES[hashIndex] ?? FALLBACK_ACCENT_HEXES[0];
  return buildPaletteFromAccent(fallbackHex, null, 'hash', mode);
}
