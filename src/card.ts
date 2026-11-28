import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { Resvg } from '@resvg/resvg-js';
import satori, { type Font } from 'satori';
import sharp from 'sharp';
import { DEFAULT_CARDS_BRANCH, DEFAULT_CARDS_DIR, DEFAULT_CARDS_REPO } from './env.js';

export const PORTRAIT_SPEC = {
  variant: 'portrait',
  fileName: 'portrait.jpg',
  width: 1080,
  height: 1350,
} as const;

export const LANDSCAPE_SPEC = {
  variant: 'landscape',
  fileName: 'landscape.jpg',
  width: 1200,
  height: 630,
} as const;

export const MAX_CARD_BYTES = 1_000_000; // Strictly under 1 MB
const JPEG_QUALITY_STEPS = [88, 82, 76, 70, 62, 54] as const;

const AUTHOR_NAME = 'Muhammad Abdullah';
const PORTFOLIO_DOMAIN = 'm-abdullah.me';

const LANGUAGE_COLORS: Record<string, string> = {
  typescript: '#3178c6',
  javascript: '#facc15',
  python: '#3b82f6',
  html: '#f97316',
  css: '#a855f7',
  rust: '#fb923c',
  go: '#22d3ee',
  java: '#ef4444',
  'c++': '#ec4899',
  c: '#94a3b8',
  'c#': '#22c55e',
  php: '#818cf8',
  ruby: '#f43f5e',
  swift: '#fb7185',
  kotlin: '#c084fc',
  dart: '#38bdf8',
  shell: '#4ade80',
};

const ACCENT_PALETTES = [
  { primary: '#38bdf8', glow: 'rgba(56, 189, 248, 0.16)', secondaryGlow: 'rgba(99, 102, 241, 0.12)' },
  { primary: '#818cf8', glow: 'rgba(129, 140, 248, 0.17)', secondaryGlow: 'rgba(14, 165, 233, 0.11)' },
  { primary: '#34d399', glow: 'rgba(52, 211, 153, 0.15)', secondaryGlow: 'rgba(56, 189, 248, 0.11)' },
  { primary: '#a78bfa', glow: 'rgba(167, 139, 250, 0.16)', secondaryGlow: 'rgba(236, 72, 153, 0.10)' },
  { primary: '#22d3ee', glow: 'rgba(34, 211, 238, 0.15)', secondaryGlow: 'rgba(99, 102, 241, 0.12)' },
] as const;

export type CardVariant = 'portrait' | 'landscape';

export interface CardSpec {
  readonly variant: CardVariant;
  readonly fileName: string;
  readonly width: number;
  readonly height: number;
}

export interface CardInput {
  repoName: string;
  cardTitle: string;
  cardTagline: string;
  techStack: string[];
  language: string | null;
  logoBytes?: Buffer | null;
}

export interface RenderedCardAsset {
  variant: CardVariant;
  fileName: string;
  width: number;
  height: number;
  bytes: number;
  quality: number;
  filePath: string;
  publicUrl: string;
  buffer: Buffer;
}

export interface GenerateCardsOptions {
  outputRootDir?: string;
  cardsRepo?: string;
  cardsBranch?: string;
  dryRun?: boolean;
}

export interface GenerateCardsResult {
  repoName: string;
  usedLogo: boolean;
  monogram: string;
  written: boolean;
  portrait: RenderedCardAsset;
  landscape: RenderedCardAsset;
}

interface SatoriElement {
  type: string;
  props: {
    style?: Record<string, string | number>;
    src?: string;
    width?: number;
    height?: number;
    children?: SatoriNode | SatoriNode[];
  };
}

type SatoriNode = SatoriElement | string | number | null | undefined | false;

function h(
  type: string,
  props: Omit<SatoriElement['props'], 'children'>,
  ...children: SatoriNode[]
): SatoriElement {
  const flatChildren = children.filter(
    (child): child is SatoriElement | string | number =>
      child !== null && child !== undefined && child !== false,
  );
  return {
    type,
    props: {
      ...props,
      children: flatChildren.length === 1 ? flatChildren[0] : flatChildren,
    },
  };
}

let cachedGeistFontsPromise: Promise<Font[]> | null = null;

export async function loadGeistFonts(): Promise<Font[]> {
  if (!cachedGeistFontsPromise) {
    cachedGeistFontsPromise = (async () => {
      const require = createRequire(import.meta.url);
      const weights: Array<{ weight: 400 | 500 | 600 | 700; file: string }> = [
        { weight: 400, file: '@fontsource/geist/files/geist-latin-400-normal.woff' },
        { weight: 500, file: '@fontsource/geist/files/geist-latin-500-normal.woff' },
        { weight: 600, file: '@fontsource/geist/files/geist-latin-600-normal.woff' },
        { weight: 700, file: '@fontsource/geist/files/geist-latin-700-normal.woff' },
      ];

      return Promise.all(
        weights.map(async ({ weight, file }) => {
          const resolvedPath = require.resolve(file);
          const data = await readFile(resolvedPath);
          return {
            name: 'Geist',
            data,
            weight,
            style: 'normal' as const,
          };
        }),
      );
    })();
  }
  return cachedGeistFontsPromise;
}

export function sanitizeRepoSlug(repoName: string): string {
  const trimmed = repoName.trim();
  if (!trimmed || trimmed === '.' || trimmed === '..' || /[\\/]/.test(trimmed)) {
    throw new Error(`Invalid repository name "${repoName}" for card path.`);
  }
  if (!/^[A-Za-z0-9._-]+$/.test(trimmed)) {
    throw new Error(`Repository name "${repoName}" contains unsupported characters for card paths.`);
  }
  return trimmed;
}

export function buildCardPublicUrl(
  repoName: string,
  fileName: string,
  options: { cardsRepo?: string; cardsBranch?: string } = {},
): string {
  const slug = sanitizeRepoSlug(repoName);
  const cardsRepo = (options.cardsRepo?.trim() || DEFAULT_CARDS_REPO).replace(/^\/+|\/+$/g, '');
  const cardsBranch = (options.cardsBranch?.trim() || DEFAULT_CARDS_BRANCH).replace(/^\/+|\/+$/g, '');
  return `https://raw.githubusercontent.com/${cardsRepo}/${cardsBranch}/cards/${encodeURIComponent(slug)}/${encodeURIComponent(fileName)}`;
}

export function generateMonogram(projectName: string): string {
  const cleaned = projectName.trim();
  if (!cleaned) {
    return 'PR';
  }

  // Split on separators and camelCase boundaries
  const tokens = cleaned
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[^A-Za-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);

  if (tokens.length >= 2) {
    const first = tokens[0]?.[0] ?? '';
    const second = tokens[1]?.[0] ?? '';
    const combined = `${first}${second}`.toUpperCase();
    if (combined.length > 0) {
      return combined;
    }
  }

  const single = (tokens[0] ?? cleaned.replace(/[^A-Za-z0-9]/g, '')).toUpperCase();
  if (single.length >= 2) {
    return single.slice(0, 2);
  }
  return single || 'PR';
}

function hashString(text: string): number {
  let hash = 0;
  for (let i = 0; i < text.length; i += 1) {
    hash = (hash * 31 + text.charCodeAt(i)) >>> 0;
  }
  return hash;
}

function pickAccentPalette(seed: string) {
  const index = hashString(seed) % ACCENT_PALETTES.length;
  return ACCENT_PALETTES[index] ?? ACCENT_PALETTES[0];
}

function getLanguageDotColor(language: string | null): string {
  if (!language) {
    return '#38bdf8';
  }
  return LANGUAGE_COLORS[language.trim().toLowerCase()] ?? '#38bdf8';
}

export function normalizeBadges(techStack: readonly string[], language: string | null, maxBadges = 6): string[] {
  const badges: string[] = [];
  const seen = new Set<string>();

  const pushBadge = (raw: string | null | undefined) => {
    const trimmed = raw?.trim();
    if (!trimmed) return;
    if (trimmed.toLowerCase() === 'announce') return;
    const key = trimmed.toLowerCase();
    if (!seen.has(key) && badges.length < maxBadges) {
      seen.add(key);
      badges.push(trimmed.slice(0, 28));
    }
  };

  pushBadge(language);
  for (const item of techStack) {
    pushBadge(item);
  }

  if (badges.length === 0) {
    badges.push('Open Source');
  }

  return badges;
}

function clampText(text: string, maxChars: number): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxChars) {
    return normalized;
  }
  const sliced = normalized.slice(0, Math.max(1, maxChars - 1));
  const lastSpace = sliced.lastIndexOf(' ');
  const cut = lastSpace > Math.floor(maxChars * 0.55) ? sliced.slice(0, lastSpace) : sliced;
  return `${cut.replace(/[.,;:\s]+$/, '')}…`;
}

export function computeTitleFontSize(title: string, variant: CardVariant): number {
  const len = title.length;
  const longestWord = title
    .split(/\s+/)
    .reduce((max, word) => Math.max(max, word.length), 0);

  if (variant === 'portrait') {
    let size = 86;
    if (len > 54) size = 50;
    else if (len > 36) size = 60;
    else if (len > 22) size = 72;

    if (longestWord > 18) size = Math.min(size, 52);
    else if (longestWord > 14) size = Math.min(size, 64);
    return size;
  }

  let size = 66;
  if (len > 54) size = 38;
  else if (len > 38) size = 44;
  else if (len > 24) size = 54;

  if (longestWord > 18) size = Math.min(size, 42);
  else if (longestWord > 14) size = Math.min(size, 52);
  return size;
}

export async function prepareLogoDataUri(logoBytes: Buffer | null | undefined): Promise<string | null> {
  if (!logoBytes || logoBytes.byteLength === 0) {
    return null;
  }

  try {
    const pngBuffer = await sharp(logoBytes)
      .resize(160, 160, {
        fit: 'contain',
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      })
      .png()
      .toBuffer();

    return `data:image/png;base64,${pngBuffer.toString('base64')}`;
  } catch {
    return null;
  }
}

function buildCardElement(
  input: CardInput,
  spec: CardSpec,
  logoDataUri: string | null,
  monogram: string,
): SatoriElement {
  const isPortrait = spec.variant === 'portrait';
  const accent = pickAccentPalette(input.repoName || input.cardTitle);

  const displayTitle = clampText(
    input.cardTitle.trim() || input.repoName,
    isPortrait ? 84 : 76,
  );
  const titleFontSize = computeTitleFontSize(displayTitle, spec.variant);

  const fallbackTagline = input.language
    ? `Built with ${input.language} and published on GitHub.`
    : 'Open-source software project published on GitHub.';
  const displayTagline = clampText(
    input.cardTagline.trim() || fallbackTagline,
    isPortrait ? 165 : 135,
  );

  const badges = normalizeBadges(input.techStack, input.language, isPortrait ? 6 : 5);
  const langLabel = input.language?.trim() || 'Open Source';
  const langDotColor = getLanguageDotColor(input.language);

  const outerPadding = isPortrait ? 56 : 38;
  const innerWidth = spec.width - outerPadding * 2;
  const innerHeight = spec.height - outerPadding * 2;
  const innerPaddingX = isPortrait ? 60 : 48;
  const innerPaddingY = isPortrait ? 56 : 38;
  const contentWidth = innerWidth - innerPaddingX * 2;
  const contentHeight = innerHeight - innerPaddingY * 2;
  const logoTileSize = isPortrait ? 104 : 74;
  const logoImageSize = isPortrait ? 72 : 50;

  const logoElement = logoDataUri
    ? h('img', {
        src: logoDataUri,
        width: logoImageSize,
        height: logoImageSize,
        style: {
          objectFit: 'contain',
        },
      })
    : h(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: isPortrait ? 40 : 30,
            fontWeight: 700,
            letterSpacing: '-0.03em',
            color: '#fafafa',
          },
        },
        monogram,
      );

  const headerRow = h(
    'div',
    {
      style: {
        display: 'flex',
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        width: '100%',
      },
    },
    h(
      'div',
      {
        style: {
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: logoTileSize,
          height: logoTileSize,
          borderRadius: isPortrait ? 24 : 18,
          background: logoDataUri
            ? 'rgba(255, 255, 255, 0.05)'
            : `linear-gradient(135deg, ${accent.glow} 0%, rgba(255, 255, 255, 0.05) 100%)`,
          border: '1px solid rgba(255, 255, 255, 0.14)',
        },
      },
      logoElement,
    ),
    h(
      'div',
      {
        style: {
          display: 'flex',
          flexDirection: 'row',
          alignItems: 'center',
          padding: isPortrait ? '12px 22px' : '9px 18px',
          borderRadius: 999,
          background: 'rgba(255, 255, 255, 0.04)',
          border: '1px solid rgba(255, 255, 255, 0.11)',
        },
      },
      h('div', {
        style: {
          display: 'flex',
          width: isPortrait ? 12 : 10,
          height: isPortrait ? 12 : 10,
          borderRadius: 999,
          backgroundColor: langDotColor,
          marginRight: isPortrait ? 12 : 10,
        },
      }),
      h(
        'div',
        {
          style: {
            display: 'flex',
            fontSize: isPortrait ? 22 : 18,
            fontWeight: 500,
            color: '#d4d4d8',
            letterSpacing: '0.01em',
          },
        },
        langLabel,
      ),
    ),
  );

  const badgeElements = badges.map((badge) =>
    h(
      'div',
      {
        style: {
          display: 'flex',
          alignItems: 'center',
          padding: isPortrait ? '11px 22px' : '8px 18px',
          borderRadius: 999,
          background: 'rgba(255, 255, 255, 0.055)',
          border: '1px solid rgba(255, 255, 255, 0.12)',
          color: '#e4e4e7',
          fontSize: isPortrait ? 22 : 17,
          fontWeight: 500,
          marginRight: isPortrait ? 14 : 10,
          marginBottom: isPortrait ? 14 : 10,
        },
      },
      badge,
    ),
  );

  const centerSection = h(
    'div',
    {
      style: {
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        width: '100%',
        flexGrow: 1,
        paddingTop: isPortrait ? 32 : 16,
        paddingBottom: isPortrait ? 32 : 14,
      },
    },
    h(
      'div',
      {
        style: {
          display: 'flex',
          fontSize: titleFontSize,
          fontWeight: 700,
          lineHeight: 1.08,
          letterSpacing: '-0.035em',
          color: '#fafafa',
          marginBottom: isPortrait ? 28 : 16,
          wordBreak: 'break-word',
        },
      },
      displayTitle,
    ),
    h(
      'div',
      {
        style: {
          display: 'flex',
          fontSize: isPortrait ? 31 : 23,
          fontWeight: 400,
          lineHeight: 1.45,
          color: '#a1a1aa',
          marginBottom: isPortrait ? 44 : 24,
          maxWidth: isPortrait ? '96%' : '92%',
        },
      },
      displayTagline,
    ),
    h(
      'div',
      {
        style: {
          display: 'flex',
          flexDirection: 'row',
          flexWrap: 'wrap',
          alignItems: 'center',
          width: '100%',
        },
      },
      ...badgeElements,
    ),
  );

  const footerRow = h(
    'div',
    {
      style: {
        display: 'flex',
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        width: '100%',
        paddingTop: isPortrait ? 28 : 20,
        borderTop: '1px solid rgba(255, 255, 255, 0.09)',
      },
    },
    h(
      'div',
      {
        style: {
          display: 'flex',
          flexDirection: 'row',
          alignItems: 'center',
        },
      },
      h('div', {
        style: {
          display: 'flex',
          width: isPortrait ? 10 : 8,
          height: isPortrait ? 10 : 8,
          borderRadius: 999,
          backgroundColor: accent.primary,
          marginRight: 12,
        },
      }),
      h(
        'div',
        {
          style: {
            display: 'flex',
            fontSize: isPortrait ? 23 : 18,
            fontWeight: 600,
            color: '#e4e4e7',
            letterSpacing: '-0.01em',
          },
        },
        AUTHOR_NAME,
      ),
    ),
    h(
      'div',
      {
        style: {
          display: 'flex',
          fontSize: isPortrait ? 22 : 18,
          fontWeight: 400,
          color: '#71717a',
          letterSpacing: '0.01em',
        },
      },
      PORTFOLIO_DOMAIN,
    ),
  );

  return h(
    'div',
    {
      style: {
        display: 'flex',
        position: 'relative',
        alignItems: 'center',
        justifyContent: 'center',
        width: spec.width,
        height: spec.height,
        backgroundColor: '#09090b',
        backgroundImage: `radial-gradient(circle at 86% 12%, ${accent.glow} 0%, rgba(9, 9, 11, 0) 46%), radial-gradient(circle at 12% 88%, ${accent.secondaryGlow} 0%, rgba(9, 9, 11, 0) 48%), linear-gradient(155deg, #09090b 0%, #0f1117 52%, #09090c 100%)`,
        fontFamily: 'Geist',
        color: '#fafafa',
      },
    },
    h(
      'div',
      {
        style: {
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: innerWidth,
          height: innerHeight,
          borderRadius: isPortrait ? 32 : 26,
          background: 'linear-gradient(180deg, rgba(255, 255, 255, 0.032) 0%, rgba(255, 255, 255, 0.012) 100%)',
          border: '1px solid rgba(255, 255, 255, 0.09)',
        },
      },
      h(
        'div',
        {
          style: {
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            width: contentWidth,
            height: contentHeight,
          },
        },
        headerRow,
        centerSection,
        footerRow,
      ),
    ),
  );
}

async function encodeJpegUnderLimit(
  pngBuffer: Buffer,
  maxBytes = MAX_CARD_BYTES,
): Promise<{ buffer: Buffer; quality: number }> {
  let lastBuffer: Buffer | null = null;
  let lastQuality = 54;

  for (const quality of JPEG_QUALITY_STEPS) {
    const jpegBuffer = await sharp(pngBuffer)
      .jpeg({
        quality,
        mozjpeg: true,
        progressive: true,
      })
      .toBuffer();

    lastBuffer = jpegBuffer;
    lastQuality = quality;

    if (jpegBuffer.byteLength < maxBytes) {
      return { buffer: jpegBuffer, quality };
    }
  }

  throw new Error(
    `Rendered JPEG exceeded ${maxBytes} byte limit even at quality ${lastQuality} (got ${lastBuffer?.byteLength ?? 0} bytes).`,
  );
}

export async function renderCardVariant(
  input: CardInput,
  spec: CardSpec,
  precomputed?: { fonts?: Font[]; logoDataUri?: string | null; monogram?: string },
): Promise<{ buffer: Buffer; quality: number; usedLogo: boolean; monogram: string }> {
  const fonts = precomputed?.fonts ?? (await loadGeistFonts());
  const logoDataUri =
    precomputed && 'logoDataUri' in precomputed
      ? (precomputed.logoDataUri ?? null)
      : await prepareLogoDataUri(input.logoBytes);
  const monogram = precomputed?.monogram ?? generateMonogram(input.repoName || input.cardTitle);

  const element = buildCardElement(input, spec, logoDataUri, monogram);
  const svg = await satori(element as unknown as Parameters<typeof satori>[0], {
    width: spec.width,
    height: spec.height,
    fonts,
  });

  const resvg = new Resvg(svg, {
    fitTo: {
      mode: 'width',
      value: spec.width,
    },
  });
  const pngBuffer = resvg.render().asPng();
  const { buffer, quality } = await encodeJpegUnderLimit(pngBuffer);

  return {
    buffer,
    quality,
    usedLogo: logoDataUri !== null,
    monogram,
  };
}

export async function generateProjectCards(
  input: CardInput,
  options: GenerateCardsOptions = {},
): Promise<GenerateCardsResult> {
  const repoSlug = sanitizeRepoSlug(input.repoName);
  const outputRootDir = path.resolve(options.outputRootDir || DEFAULT_CARDS_DIR);
  const repoDir = path.join(outputRootDir, repoSlug);
  const dryRun = options.dryRun === true;

  const fonts = await loadGeistFonts();
  const logoDataUri = await prepareLogoDataUri(input.logoBytes);
  const monogram = generateMonogram(repoSlug || input.cardTitle);

  const [portraitRendered, landscapeRendered] = await Promise.all([
    renderCardVariant(input, PORTRAIT_SPEC, { fonts, logoDataUri, monogram }),
    renderCardVariant(input, LANDSCAPE_SPEC, { fonts, logoDataUri, monogram }),
  ]);

  const portraitPath = path.join(repoDir, PORTRAIT_SPEC.fileName);
  const landscapePath = path.join(repoDir, LANDSCAPE_SPEC.fileName);

  if (!dryRun) {
    await mkdir(repoDir, { recursive: true });
    await Promise.all([
      writeFile(portraitPath, portraitRendered.buffer),
      writeFile(landscapePath, landscapeRendered.buffer),
    ]);
  }

  return {
    repoName: repoSlug,
    usedLogo: logoDataUri !== null,
    monogram,
    written: !dryRun,
    portrait: {
      variant: PORTRAIT_SPEC.variant,
      fileName: PORTRAIT_SPEC.fileName,
      width: PORTRAIT_SPEC.width,
      height: PORTRAIT_SPEC.height,
      bytes: portraitRendered.buffer.byteLength,
      quality: portraitRendered.quality,
      filePath: portraitPath,
      publicUrl: buildCardPublicUrl(repoSlug, PORTRAIT_SPEC.fileName, options),
      buffer: portraitRendered.buffer,
    },
    landscape: {
      variant: LANDSCAPE_SPEC.variant,
      fileName: LANDSCAPE_SPEC.fileName,
      width: LANDSCAPE_SPEC.width,
      height: LANDSCAPE_SPEC.height,
      bytes: landscapeRendered.buffer.byteLength,
      quality: landscapeRendered.quality,
      filePath: landscapePath,
      publicUrl: buildCardPublicUrl(repoSlug, LANDSCAPE_SPEC.fileName, options),
      buffer: landscapeRendered.buffer,
    },
  };
}
