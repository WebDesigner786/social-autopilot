import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { Resvg } from '@resvg/resvg-js';
import satori, { type Font } from 'satori';
import sharp from 'sharp';
import type { ProjectBrief } from './brief.js';
import {
  buildPaletteFromAccent,
  contrastRatio,
  deriveProjectPalette,
  ensureWcagContrast,
  ensureWcagContrastAgainstAll,
  extractDominantColors,
  hashStringFnv1a,
  relativeLuminance,
  type CardPalette,
} from './card-palette.js';
import {
  buildCardTemplateElement,
  buildCarouselSlideElement,
  CARD_LAYOUTS,
  CAROUSEL_SLIDE_KEYS,
  clampText,
  computeTitleFontSize,
  h,
  type BrandStripConfig,
  type CardFormatVariant,
  type CardLayout,
  type CarouselSlideKey,
  type TemplateRenderContext,
} from './card-templates.js';
import { DEFAULT_CARDS_BRANCH, DEFAULT_CARDS_DIR, DEFAULT_CARDS_REPO } from './env.js';
import {
  captureHomepageScreenshots,
  checkRobotsTxtAllowed,
  DESKTOP_VIEWPORT,
  isAllowedByRobotsTxt,
  loadBrandAvatar,
  MOBILE_VIEWPORT,
  validateOwnedScreenshotTarget,
  type CaptureScreenshotsOptions,
  type HomepageScreenshots,
} from './screenshot.js';

export {
  buildPaletteFromAccent,
  CARD_LAYOUTS,
  CAROUSEL_SLIDE_KEYS,
  captureHomepageScreenshots,
  checkRobotsTxtAllowed,
  computeTitleFontSize,
  contrastRatio,
  deriveProjectPalette,
  DESKTOP_VIEWPORT,
  ensureWcagContrast,
  ensureWcagContrastAgainstAll,
  extractDominantColors,
  isAllowedByRobotsTxt,
  loadBrandAvatar,
  MOBILE_VIEWPORT,
  relativeLuminance,
  validateOwnedScreenshotTarget,
  type CardFormatVariant,
  type CardLayout,
  type CardPalette,
  type CarouselSlideKey,
  type CaptureScreenshotsOptions,
  type HomepageScreenshots,
};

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

export const STORY_SPEC = {
  variant: 'story',
  fileName: 'story.jpg',
  width: 1080,
  height: 1920,
} as const;

export interface CarouselSlideSpec {
  readonly variant: `carousel-${CarouselSlideKey}`;
  readonly slideKey: CarouselSlideKey;
  readonly slideIndex: number;
  readonly fileName: string;
  readonly width: number;
  readonly height: number;
}

export const CAROUSEL_SLIDE_SPECS: readonly CarouselSlideSpec[] = [
  { variant: 'carousel-problem', slideKey: 'problem', slideIndex: 0, fileName: 'carousel-1-problem.jpg', width: 1080, height: 1350 },
  { variant: 'carousel-solution', slideKey: 'solution', slideIndex: 1, fileName: 'carousel-2-solution.jpg', width: 1080, height: 1350 },
  { variant: 'carousel-features', slideKey: 'features', slideIndex: 2, fileName: 'carousel-3-features.jpg', width: 1080, height: 1350 },
  { variant: 'carousel-stack', slideKey: 'stack', slideIndex: 3, fileName: 'carousel-4-stack.jpg', width: 1080, height: 1350 },
  { variant: 'carousel-cta', slideKey: 'cta', slideIndex: 4, fileName: 'carousel-5-cta.jpg', width: 1080, height: 1350 },
] as const;

export const MAX_CARD_BYTES = 1_000_000; // Strictly under 1 MB (Instagram rejects PNG)
const JPEG_QUALITY_STEPS = [86, 80, 74, 68, 60, 52, 44, 36] as const;

export const DEFAULT_AUTHOR_NAME = 'Muhammad Abdullah';
export const DEFAULT_PORTFOLIO_DOMAIN = 'm-abdullah.me';
export const DEFAULT_AUTHOR_SUBTITLE = 'Full-Stack Developer';

const LAYOUT_ALIASES: Record<string, CardLayout> = {
  'hero-screenshot': 'hero-screenshot',
  'split-text-phone': 'split-text-phone',
  'split-text/phone': 'split-text-phone',
  'stat-grid': 'stat-grid',
  'minimal-typography': 'minimal-typography',
};

export function getLayoutDisplayLabel(layout: CardLayout): string {
  return layout === 'split-text-phone' ? 'split-text/phone' : layout;
}

export type CardVariant = CardFormatVariant | `carousel-${CarouselSlideKey}`;

export interface CardSpec {
  readonly variant: CardFormatVariant;
  readonly fileName: string;
  readonly width: number;
  readonly height: number;
}

export interface CardInput {
  repoName: string;
  repoOwner?: string;
  cardTitle: string;
  cardTagline: string;
  techStack: string[];
  language: string | null;
  homepageUrl?: string | null;
  repoUrl?: string | null;
  logoBytes?: Buffer | null;
  avatarBytes?: Buffer | null;
  screenshots?: {
    desktop?: Buffer | null;
    mobile?: Buffer | null;
  };
  brief?: ProjectBrief;
  layout?: string;
  authorName?: string;
  portfolioDomain?: string;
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
  /** Override layout instead of deterministic repo-name selection */
  layout?: string;
  /** Whether to capture live screenshots via Playwright when homepageUrl is set and screenshots aren't pre-supplied (default: true) */
  captureScreenshots?: boolean;
  /** Owned GitHub username allowed for screenshotting */
  allowedOwner?: string;
  /** Injectable screenshot capturer for testing or custom timeouts */
  screenshotCapturer?: (
    homepageUrl: string | null | undefined,
    options?: CaptureScreenshotsOptions,
  ) => Promise<HomepageScreenshots>;
  /** Optional local avatar file path */
  avatarPath?: string;
  /** Whether to try loading GitHub avatar over network if no local avatar exists (default: false) */
  fetchAvatarFromGitHub?: boolean;
  /** Skip generating 5-slide carousel (default: false — generates full set) */
  skipCarousel?: boolean;
  /** Skip generating 1080x1920 story/cover (default: false — generates full set) */
  skipStory?: boolean;
}

export interface GenerateCardsResult {
  repoName: string;
  layout: CardLayout;
  palette: CardPalette;
  usedLogo: boolean;
  usedAvatar: boolean;
  screenshots: {
    desktop: boolean;
    mobile: boolean;
    fallbackReason?: string;
  };
  monogram: string;
  written: boolean;
  portrait: RenderedCardAsset;
  landscape: RenderedCardAsset;
  story: RenderedCardAsset;
  carousel: RenderedCardAsset[];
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

export function parseLayoutName(raw: string): CardLayout {
  const normalized = raw.trim().toLowerCase();
  const mapped = LAYOUT_ALIASES[normalized];
  if (!mapped) {
    throw new Error(
      `Unknown card layout "${raw}". Valid layouts: ${CARD_LAYOUTS.map(getLayoutDisplayLabel).join(', ')} (or split-text-phone).`,
    );
  }
  return mapped;
}

/**
 * Deterministically picks one of the 4 card layouts from the repository name
 * so posts stay varied across projects while remaining reproducible.
 * An explicit `layoutOverride` takes precedence after validation.
 */
export function selectCardLayout(repoName: string, layoutOverride?: string): CardLayout {
  if (layoutOverride && layoutOverride.trim()) {
    return parseLayoutName(layoutOverride);
  }
  const normalized = repoName.trim().toLowerCase();
  const index = hashStringFnv1a(normalized) % CARD_LAYOUTS.length;
  return CARD_LAYOUTS[index] ?? CARD_LAYOUTS[0];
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

export function normalizeBadges(
  techStack: readonly string[],
  language: string | null,
  maxBadges = 6,
): string[] {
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

export async function prepareLogoDataUri(
  logoBytes: Buffer | null | undefined,
): Promise<string | null> {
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

export async function prepareAvatarDataUri(
  avatarBytes: Buffer | null | undefined,
): Promise<string | null> {
  if (!avatarBytes || avatarBytes.byteLength === 0) {
    return null;
  }

  try {
    const jpegBuffer = await sharp(avatarBytes)
      .resize(112, 112, { fit: 'cover', position: 'centre' })
      .jpeg({ quality: 86, mozjpeg: true })
      .toBuffer();
    return `data:image/jpeg;base64,${jpegBuffer.toString('base64')}`;
  } catch {
    return null;
  }
}

export async function prepareScreenshotDataUri(
  screenshotBytes: Buffer | null | undefined,
  width: number,
  height: number,
): Promise<string | null> {
  if (!screenshotBytes || screenshotBytes.byteLength === 0) {
    return null;
  }

  try {
    const jpegBuffer = await sharp(screenshotBytes)
      .resize(width, height, {
        fit: 'cover',
        position: 'top',
      })
      .jpeg({ quality: 84, mozjpeg: true })
      .toBuffer();

    return `data:image/jpeg;base64,${jpegBuffer.toString('base64')}`;
  } catch {
    return null;
  }
}

async function encodeJpegUnderLimit(
  pngBuffer: Buffer,
  maxBytes = MAX_CARD_BYTES,
): Promise<{ buffer: Buffer; quality: number }> {
  let lastBuffer: Buffer | null = null;
  let lastQuality = JPEG_QUALITY_STEPS[JPEG_QUALITY_STEPS.length - 1] ?? 36;

  for (const quality of JPEG_QUALITY_STEPS) {
    const jpegBuffer = await sharp(pngBuffer)
      .jpeg({
        quality,
        progressive: true,
        mozjpeg: quality <= 68,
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

async function renderSatoriElementToPng(
  element: ReturnType<typeof h>,
  width: number,
  height: number,
  fonts: Font[],
  renderWidth = width,
): Promise<Buffer> {
  const svg = await satori(element as unknown as Parameters<typeof satori>[0], {
    width,
    height,
    fonts,
  });

  // Satori outlines all text as SVG paths, so disabling system font scanning avoids costly OS font enumeration.
  const resvg = new Resvg(svg, {
    fitTo: {
      mode: 'width',
      value: renderWidth,
    },
    font: {
      loadSystemFonts: false,
    },
  });
  return Buffer.from(resvg.render().asPng());
}

async function renderSatoriElementToJpeg(
  element: ReturnType<typeof h>,
  width: number,
  height: number,
  fonts: Font[],
  maxBytes = MAX_CARD_BYTES,
): Promise<{ buffer: Buffer; quality: number }> {
  const pngBuffer = await renderSatoriElementToPng(element, width, height, fonts, width);
  return encodeJpegUnderLimit(pngBuffer, maxBytes);
}

export interface PrecomputedRenderAssets {
  fonts?: Font[];
  layout?: CardLayout;
  palette?: CardPalette;
  logoDataUri?: string | null;
  avatarDataUri?: string | null;
  desktopScreenshotDataUri?: string | null;
  mobileScreenshotDataUri?: string | null;
  monogram?: string;
}

function buildRenderContext(
  input: CardInput,
  spec: { width: number; height: number; variant: CardFormatVariant },
  assets: {
    palette: CardPalette;
    logoDataUri: string | null;
    avatarDataUri: string | null;
    desktopScreenshotDataUri: string | null;
    mobileScreenshotDataUri: string | null;
    monogram: string;
  },
): TemplateRenderContext {
  const authorName = input.authorName?.trim() || DEFAULT_AUTHOR_NAME;
  const portfolioDomain = input.portfolioDomain?.trim() || DEFAULT_PORTFOLIO_DOMAIN;

  const fallbackTagline = input.language
    ? `Built with ${input.language} and published on GitHub.`
    : 'Open-source software project published on GitHub.';

  const displayTitle = clampText(
    input.cardTitle.trim() || input.repoName,
    spec.variant === 'landscape' ? 76 : 86,
  );
  const displayTagline = clampText(
    input.cardTagline.trim() || input.brief?.oneLiner || fallbackTagline,
    spec.variant === 'landscape' ? 140 : 175,
  );
  const badges = normalizeBadges(
    input.techStack.length > 0 ? input.techStack : (input.brief?.techStack ?? []),
    input.language,
    8,
  );

  const brand: BrandStripConfig = {
    authorName,
    portfolioDomain,
    avatarDataUri: assets.avatarDataUri,
    authorInitials: generateMonogram(authorName),
    subtitle: spec.variant === 'landscape' ? undefined : DEFAULT_AUTHOR_SUBTITLE,
  };

  return {
    repoName: input.repoName,
    displayTitle,
    displayTagline,
    language: input.language,
    badges,
    homepageUrl: input.homepageUrl?.trim() || null,
    repoUrl: input.repoUrl?.trim() || null,
    monogram: assets.monogram,
    logoDataUri: assets.logoDataUri,
    desktopScreenshotDataUri: assets.desktopScreenshotDataUri,
    mobileScreenshotDataUri: assets.mobileScreenshotDataUri,
    palette: assets.palette,
    brand,
    brief: input.brief,
    width: spec.width,
    height: spec.height,
    variant: spec.variant,
  };
}

export async function renderCardVariant(
  input: CardInput,
  spec: CardSpec,
  precomputed?: PrecomputedRenderAssets,
): Promise<{
  buffer: Buffer;
  quality: number;
  usedLogo: boolean;
  monogram: string;
  layout: CardLayout;
  palette: CardPalette;
}> {
  const fonts = precomputed?.fonts ?? (await loadGeistFonts());
  const layout = precomputed?.layout ?? selectCardLayout(input.repoName, input.layout);
  const monogram = precomputed?.monogram ?? generateMonogram(input.repoName || input.cardTitle);

  const logoDataUri =
    precomputed && 'logoDataUri' in precomputed
      ? (precomputed.logoDataUri ?? null)
      : await prepareLogoDataUri(input.logoBytes);

  const avatarDataUri =
    precomputed && 'avatarDataUri' in precomputed
      ? (precomputed.avatarDataUri ?? null)
      : await prepareAvatarDataUri(input.avatarBytes);

  const desktopScreenshotDataUri =
    precomputed && 'desktopScreenshotDataUri' in precomputed
      ? (precomputed.desktopScreenshotDataUri ?? null)
      : await prepareScreenshotDataUri(input.screenshots?.desktop, 960, 600);

  const mobileScreenshotDataUri =
    precomputed && 'mobileScreenshotDataUri' in precomputed
      ? (precomputed.mobileScreenshotDataUri ?? null)
      : await prepareScreenshotDataUri(input.screenshots?.mobile, 420, 880);

  const palette =
    precomputed?.palette ??
    (await deriveProjectPalette({
      repoName: input.repoName,
      language: input.language,
      logoBytes: input.logoBytes,
      screenshotBytes: input.screenshots?.desktop ?? input.screenshots?.mobile ?? null,
    }));

  const ctx = buildRenderContext(input, spec, {
    palette,
    logoDataUri,
    avatarDataUri,
    desktopScreenshotDataUri,
    mobileScreenshotDataUri,
    monogram,
  });

  const element = buildCardTemplateElement(layout, ctx);
  const { buffer, quality } = await renderSatoriElementToJpeg(
    element,
    spec.width,
    spec.height,
    fonts,
  );

  return {
    buffer,
    quality,
    usedLogo: logoDataUri !== null,
    monogram,
    layout,
    palette,
  };
}

export async function renderCarouselSlide(
  input: CardInput,
  slideSpec: CarouselSlideSpec,
  precomputed?: PrecomputedRenderAssets,
): Promise<{ buffer: Buffer; quality: number }> {
  const fonts = precomputed?.fonts ?? (await loadGeistFonts());
  const monogram = precomputed?.monogram ?? generateMonogram(input.repoName || input.cardTitle);
  const logoDataUri =
    precomputed && 'logoDataUri' in precomputed
      ? (precomputed.logoDataUri ?? null)
      : await prepareLogoDataUri(input.logoBytes);
  const avatarDataUri =
    precomputed && 'avatarDataUri' in precomputed
      ? (precomputed.avatarDataUri ?? null)
      : await prepareAvatarDataUri(input.avatarBytes);
  const desktopScreenshotDataUri =
    precomputed && 'desktopScreenshotDataUri' in precomputed
      ? (precomputed.desktopScreenshotDataUri ?? null)
      : await prepareScreenshotDataUri(input.screenshots?.desktop, 960, 600);
  const mobileScreenshotDataUri =
    precomputed && 'mobileScreenshotDataUri' in precomputed
      ? (precomputed.mobileScreenshotDataUri ?? null)
      : await prepareScreenshotDataUri(input.screenshots?.mobile, 420, 880);
  const palette =
    precomputed?.palette ??
    (await deriveProjectPalette({
      repoName: input.repoName,
      language: input.language,
      logoBytes: input.logoBytes,
      screenshotBytes: input.screenshots?.desktop ?? input.screenshots?.mobile ?? null,
    }));

  const baseCtx = buildRenderContext(
    input,
    { width: slideSpec.width, height: slideSpec.height, variant: 'portrait' },
    {
      palette,
      logoDataUri,
      avatarDataUri,
      desktopScreenshotDataUri,
      mobileScreenshotDataUri,
      monogram,
    },
  );

  const element = buildCarouselSlideElement({
    ...baseCtx,
    slideKey: slideSpec.slideKey,
    slideIndex: slideSpec.slideIndex,
    slideTotal: CAROUSEL_SLIDE_SPECS.length,
  });

  return renderSatoriElementToJpeg(element, slideSpec.width, slideSpec.height, fonts);
}

/**
 * Generates the complete JPEG card suite for a repository:
 * - portrait.jpg (1080x1350)
 * - landscape.jpg (1200x630)
 * - story.jpg (1080x1920)
 * - 5-slide carousel (1080x1350 each): problem -> solution -> features -> stack -> cta
 * Every asset is strictly JPEG and strictly under 1 MB.
 */
export async function generateProjectCards(
  input: CardInput,
  options: GenerateCardsOptions = {},
): Promise<GenerateCardsResult> {
  const repoSlug = sanitizeRepoSlug(input.repoName);
  const outputRootDir = path.resolve(options.outputRootDir || DEFAULT_CARDS_DIR);
  const repoDir = path.join(outputRootDir, repoSlug);
  const dryRun = options.dryRun === true;
  const layout = selectCardLayout(repoSlug, options.layout ?? input.layout);

  // Resolve screenshots: use pre-supplied buffers if provided, else capture via Playwright when enabled
  let desktopBytes: Buffer | null = input.screenshots?.desktop ?? null;
  let mobileBytes: Buffer | null = input.screenshots?.mobile ?? null;
  let screenshotFallbackReason: string | undefined;

  const hasPreSuppliedScreenshots = input.screenshots !== undefined;
  const shouldCapture =
    !hasPreSuppliedScreenshots &&
    options.captureScreenshots !== false &&
    Boolean(input.homepageUrl?.trim());

  if (shouldCapture) {
    const capturer = options.screenshotCapturer ?? captureHomepageScreenshots;
    const captured = await capturer(input.homepageUrl, {
      repoOwner: input.repoOwner,
      allowedOwner: options.allowedOwner,
    });
    desktopBytes = captured.desktop;
    mobileBytes = captured.mobile;
    screenshotFallbackReason = captured.skippedReason;
  } else if (!desktopBytes && !mobileBytes && !input.homepageUrl?.trim()) {
    screenshotFallbackReason = 'no homepage URL configured';
  }

  // Resolve avatar: explicit input -> local brand/avatar.* -> optional GitHub profile photo
  const rawAvatarBytes =
    input.avatarBytes !== undefined
      ? input.avatarBytes
      : await loadBrandAvatar({
          avatarPath: options.avatarPath,
          githubUsername: options.allowedOwner ?? input.repoOwner,
          allowNetwork: options.fetchAvatarFromGitHub === true,
        });

  const [fonts, logoDataUri, avatarDataUri, desktopScreenshotDataUri, mobileScreenshotDataUri, palette] =
    await Promise.all([
      loadGeistFonts(),
      prepareLogoDataUri(input.logoBytes),
      prepareAvatarDataUri(rawAvatarBytes),
      prepareScreenshotDataUri(desktopBytes, 960, 600),
      prepareScreenshotDataUri(mobileBytes, 420, 880),
      deriveProjectPalette({
        repoName: repoSlug,
        language: input.language,
        logoBytes: input.logoBytes,
        screenshotBytes: desktopBytes ?? mobileBytes,
      }),
    ]);

  const monogram = generateMonogram(repoSlug || input.cardTitle);

  const precomputed: PrecomputedRenderAssets = {
    fonts,
    layout,
    palette,
    logoDataUri,
    avatarDataUri,
    desktopScreenshotDataUri,
    mobileScreenshotDataUri,
    monogram,
  };

  const [portraitRendered, landscapeRendered, storyRendered, carouselRendered] = await Promise.all([
    renderCardVariant(input, PORTRAIT_SPEC, precomputed),
    renderCardVariant(input, LANDSCAPE_SPEC, precomputed),
    renderCardVariant(input, STORY_SPEC, precomputed),
    Promise.all(CAROUSEL_SLIDE_SPECS.map((slideSpec) => renderCarouselSlide(input, slideSpec, precomputed))),
  ]);

  const toAsset = (
    spec: { variant: CardVariant; fileName: string; width: number; height: number },
    rendered: { buffer: Buffer; quality: number },
  ): RenderedCardAsset => ({
    variant: spec.variant,
    fileName: spec.fileName,
    width: spec.width,
    height: spec.height,
    bytes: rendered.buffer.byteLength,
    quality: rendered.quality,
    filePath: path.join(repoDir, spec.fileName),
    publicUrl: buildCardPublicUrl(repoSlug, spec.fileName, options),
    buffer: rendered.buffer,
  });

  const portrait = toAsset(PORTRAIT_SPEC, portraitRendered);
  const landscape = toAsset(LANDSCAPE_SPEC, landscapeRendered);
  const story = toAsset(STORY_SPEC, storyRendered);
  const carousel = CAROUSEL_SLIDE_SPECS.map((slideSpec, idx) =>
    toAsset(slideSpec, carouselRendered[idx]!),
  );

  if (!dryRun) {
    await mkdir(repoDir, { recursive: true });
    const filesToWrite = [
      writeFile(portrait.filePath, portrait.buffer),
      writeFile(landscape.filePath, landscape.buffer),
      ...(options.skipStory ? [] : [writeFile(story.filePath, story.buffer)]),
      ...(options.skipCarousel ? [] : carousel.map((slide) => writeFile(slide.filePath, slide.buffer))),
    ];
    await Promise.all(filesToWrite);
  }

  return {
    repoName: repoSlug,
    layout,
    palette,
    usedLogo: logoDataUri !== null,
    usedAvatar: avatarDataUri !== null,
    screenshots: {
      desktop: desktopScreenshotDataUri !== null,
      mobile: mobileScreenshotDataUri !== null,
      fallbackReason: screenshotFallbackReason,
    },
    monogram,
    written: !dryRun,
    portrait,
    landscape,
    story,
    carousel,
  };
}

export interface ContactSheetOptions {
  variant?: CardFormatVariant;
  outputPath?: string;
  dryRun?: boolean;
}

export interface ContactSheetResult {
  filePath: string;
  width: number;
  height: number;
  bytes: number;
  written: boolean;
  repoCount: number;
  layoutCount: number;
  buffer: Buffer;
}

/**
 * Renders all 4 layouts across the provided repositories (typically 3 repos)
 * and composites them into a single labeled comparison contact-sheet JPEG.
 */
export async function renderContactSheet(
  inputs: readonly CardInput[],
  options: ContactSheetOptions = {},
): Promise<ContactSheetResult> {
  if (inputs.length === 0) {
    throw new Error('renderContactSheet requires at least one repository input.');
  }

  const variant = options.variant ?? 'portrait';
  const spec: CardSpec =
    variant === 'landscape'
      ? LANDSCAPE_SPEC
      : variant === 'story'
        ? STORY_SPEC
        : PORTRAIT_SPEC;

  const fonts = await loadGeistFonts();
  const layouts = [...CARD_LAYOUTS];

  // Thumbnail dimensions keeping the final grid sharp and fast to inspect
  const thumbW = variant === 'landscape' ? 420 : variant === 'story' ? 270 : 340;
  const thumbH = Math.round((thumbW * spec.height) / spec.width);

  const outerPad = 40;
  const headerH = 112;
  const headerGap = 14;
  const colHeaderH = 44;
  const rowLabelW = 240;
  const gapX = 24;
  const gapY = 28;

  const innerSheetW = rowLabelW + gapX + layouts.length * thumbW + (layouts.length - 1) * gapX;
  const innerSheetH =
    headerH + headerGap + colHeaderH + inputs.length * thumbH + (inputs.length - 1) * gapY;
  const sheetW = outerPad * 2 + innerSheetW;
  const sheetH = outerPad * 2 + innerSheetH;

  // Render every (repo x layout) card and resize to thumbnail
  const renderedRows: Array<{
    input: CardInput;
    defaultLayout: CardLayout;
    palette: CardPalette;
    thumbs: Array<{ layout: CardLayout; buffer: Buffer; inset: number }>;
  }> = [];

  for (const input of inputs) {
    const defaultLayout = selectCardLayout(input.repoName);
    const [logoDataUri, avatarDataUri, desktopUri, mobileUri, palette] = await Promise.all([
      prepareLogoDataUri(input.logoBytes),
      prepareAvatarDataUri(input.avatarBytes),
      prepareScreenshotDataUri(input.screenshots?.desktop, 960, 600),
      prepareScreenshotDataUri(input.screenshots?.mobile, 420, 880),
      deriveProjectPalette({
        repoName: input.repoName,
        language: input.language,
        logoBytes: input.logoBytes,
        screenshotBytes: input.screenshots?.desktop ?? input.screenshots?.mobile ?? null,
      }),
    ]);

    const monogram = generateMonogram(input.repoName || input.cardTitle);

    const thumbs = await Promise.all(
      layouts.map(async (layout) => {
        const isDefault = layout === defaultLayout;
        const inset = isDefault ? 4 : 1;
        const innerW = Math.max(10, thumbW - inset * 2);
        const innerH = Math.max(10, thumbH - inset * 2);
        const ctx = buildRenderContext(input, spec, {
          palette,
          logoDataUri,
          avatarDataUri,
          desktopScreenshotDataUri: desktopUri,
          mobileScreenshotDataUri: mobileUri,
          monogram,
        });
        const element = buildCardTemplateElement(layout, ctx);
        const png = await renderSatoriElementToPng(element, spec.width, spec.height, fonts, innerW);
        const fitted = await sharp(png)
          .resize(innerW, innerH, { fit: 'cover' })
          .png()
          .toBuffer();
        return { layout, buffer: fitted, inset };
      }),
    );

    renderedRows.push({ input, defaultLayout, palette, thumbs });
  }

  // Render crisp vector header, column headers, and row labels via satori
  const backdropElement = h(
    'div',
    {
      style: {
        display: 'flex',
        width: sheetW,
        height: sheetH,
        backgroundColor: '#09090b',
        fontFamily: 'Geist',
        color: '#f8fafc',
      },
    },
    h(
      'div',
      {
        style: {
          display: 'flex',
          flexDirection: 'column',
          width: innerSheetW,
          height: innerSheetH,
          marginTop: outerPad,
          marginLeft: outerPad,
        },
      },
      // Title banner
      h(
        'div',
        {
          style: {
            display: 'flex',
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            width: '100%',
            height: headerH,
            boxSizing: 'border-box',
            borderBottom: '1px solid #27272a',
            paddingBottom: 20,
            marginBottom: headerGap,
          },
        },
        h(
          'div',
          { style: { display: 'flex', flexDirection: 'column' } },
          h(
            'div',
            {
              style: {
                display: 'flex',
                fontSize: 34,
                fontWeight: 700,
                letterSpacing: '-0.03em',
                color: '#fafafa',
              },
            },
            'Social Autopilot — Card Template Contact Sheet',
          ),
          h(
            'div',
            {
              style: {
                display: 'flex',
                fontSize: 17,
                color: '#a1a1aa',
                marginTop: 6,
              },
            },
            `${inputs.length} repositories × ${layouts.length} layouts (${spec.variant} ${spec.width}×${spec.height}) · Highlighted border = deterministic default layout`,
          ),
        ),
        h(
          'div',
          {
            style: {
              display: 'flex',
              fontSize: 18,
              fontWeight: 600,
              color: '#38bdf8',
            },
          },
          DEFAULT_PORTFOLIO_DOMAIN,
        ),
      ),
      // Column headers
      h(
        'div',
        {
          style: {
            display: 'flex',
            flexDirection: 'row',
            alignItems: 'center',
            height: colHeaderH,
            width: '100%',
          },
        },
        h(
          'div',
          {
            style: {
              display: 'flex',
              width: rowLabelW,
              marginRight: gapX,
              fontSize: 14,
              fontWeight: 700,
              letterSpacing: '0.1em',
              color: '#a1a1aa',
            },
          },
          'REPOSITORY & PALETTE',
        ),
        ...layouts.map((layout, idx) =>
          h(
            'div',
            {
              style: {
                display: 'flex',
                width: thumbW,
                marginRight: idx < layouts.length - 1 ? gapX : 0,
                fontSize: 15,
                fontWeight: 700,
                letterSpacing: '0.06em',
                color: '#e4e4e7',
              },
            },
            getLayoutDisplayLabel(layout).toUpperCase(),
          ),
        ),
      ),
      // Rows with metadata on left and placeholder borders on right
      ...renderedRows.map((row, rowIdx) =>
        h(
          'div',
          {
            style: {
              display: 'flex',
              flexDirection: 'row',
              alignItems: 'flex-start',
              width: '100%',
              height: thumbH,
              marginBottom: rowIdx < renderedRows.length - 1 ? gapY : 0,
            },
          },
          // Repo metadata sidebar cell
          h(
            'div',
            {
              style: {
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                width: rowLabelW,
                height: thumbH,
                boxSizing: 'border-box',
                marginRight: gapX,
                padding: 18,
                borderRadius: 16,
                backgroundColor: '#111115',
                border: '1px solid #27272a',
              },
            },
            h(
              'div',
              { style: { display: 'flex', flexDirection: 'column' } },
              h(
                'div',
                {
                  style: {
                    display: 'flex',
                    fontSize: 20,
                    fontWeight: 700,
                    color: '#fafafa',
                    wordBreak: 'break-word',
                  },
                },
                clampText(row.input.repoName, 26),
              ),
              h(
                'div',
                {
                  style: {
                    display: 'flex',
                    fontSize: 14,
                    color: '#a1a1aa',
                    marginTop: 6,
                  },
                },
                clampText(row.input.cardTitle, 32),
              ),
              h(
                'div',
                {
                  style: {
                    display: 'flex',
                    fontSize: 13,
                    color: row.palette.accentText,
                    fontWeight: 600,
                    marginTop: 14,
                  },
                },
                `Default: ${getLayoutDisplayLabel(row.defaultLayout)}`,
              ),
              h(
                'div',
                {
                  style: {
                    display: 'flex',
                    fontSize: 12,
                    color: '#a1a1aa',
                    marginTop: 6,
                  },
                },
                `Palette source: ${row.palette.source}`,
              ),
            ),
            // Palette swatches
            h(
              'div',
              { style: { display: 'flex', flexDirection: 'column' } },
              h(
                'div',
                {
                  style: {
                    display: 'flex',
                    fontSize: 11,
                    fontWeight: 700,
                    letterSpacing: '0.1em',
                    color: '#71717a',
                    marginBottom: 8,
                  },
                },
                'DERIVED SWATCHES',
              ),
              h(
                'div',
                { style: { display: 'flex', flexDirection: 'row' } },
                ...[row.palette.bg, row.palette.surfaceElevated, row.palette.accent, row.palette.accentSecondary].map(
                  (swatch) =>
                    h('div', {
                      style: {
                        display: 'flex',
                        width: 34,
                        height: 24,
                        borderRadius: 6,
                        backgroundColor: swatch,
                        border: '1px solid #3f3f46',
                        marginRight: 8,
                      },
                    }),
                ),
              ),
            ),
          ),
          // Highlight frames behind each card thumbnail
          ...layouts.map((layout, colIdx) => {
            const isDefault = layout === row.defaultLayout;
            return h('div', {
              style: {
                display: 'flex',
                width: thumbW,
                height: thumbH,
                boxSizing: 'border-box',
                marginRight: colIdx < layouts.length - 1 ? gapX : 0,
                borderRadius: 10,
                border: isDefault ? `4px solid ${row.palette.accent}` : '1px solid #27272a',
              },
            });
          }),
        ),
      ),
    ),
  );

  const backdropPng = await renderSatoriElementToPng(backdropElement, sheetW, sheetH, fonts, sheetW);

  // Composite thumbnails cleanly inside each grid cell (inset slightly so default layout accent border stays visible)
  const startY = outerPad + headerH + headerGap + colHeaderH;
  const startX = outerPad + rowLabelW + gapX;

  const finalComposites = renderedRows.flatMap((row, rowIdx) =>
    row.thumbs.map((thumb, colIdx) => ({
      input: thumb.buffer,
      left: startX + colIdx * (thumbW + gapX) + thumb.inset,
      top: startY + rowIdx * (thumbH + gapY) + thumb.inset,
    })),
  );

  const jpegBuffer = await sharp(backdropPng)
    .composite(finalComposites)
    .jpeg({ quality: 86, progressive: true })
    .toBuffer();

  const filePath = path.resolve(options.outputPath || path.join(DEFAULT_CARDS_DIR, 'contact-sheet.jpg'));
  const dryRun = options.dryRun === true;

  if (!dryRun) {
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, jpegBuffer);
  }

  return {
    filePath,
    width: sheetW,
    height: sheetH,
    bytes: jpegBuffer.byteLength,
    written: !dryRun,
    repoCount: inputs.length,
    layoutCount: layouts.length,
    buffer: jpegBuffer,
  };
}
