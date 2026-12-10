import type { ProjectBrief } from './brief.js';
import type { CardPalette } from './card-palette.js';
import { hexToRgba, LANGUAGE_COLORS } from './card-palette.js';

export const CARD_LAYOUTS = [
  'hero-screenshot',
  'split-text-phone',
  'stat-grid',
  'minimal-typography',
] as const;

export type CardLayout = (typeof CARD_LAYOUTS)[number];

export type CardFormatVariant = 'portrait' | 'landscape' | 'story';

export const CAROUSEL_SLIDE_KEYS = [
  'problem',
  'solution',
  'features',
  'stack',
  'cta',
] as const;

export type CarouselSlideKey = (typeof CAROUSEL_SLIDE_KEYS)[number];

export interface SatoriElement {
  type: string;
  props: {
    style?: Record<string, string | number>;
    src?: string;
    width?: number;
    height?: number;
    children?: SatoriNode | SatoriNode[];
  };
}

export type SatoriNode = SatoriElement | string | number | null | undefined | false;

export function h(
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

export interface BrandStripConfig {
  authorName: string;
  portfolioDomain: string;
  avatarDataUri: string | null;
  authorInitials: string;
  subtitle?: string;
}

export interface TemplateRenderContext {
  repoName: string;
  displayTitle: string;
  displayTagline: string;
  language: string | null;
  badges: string[];
  homepageUrl: string | null;
  repoUrl: string | null;
  monogram: string;
  logoDataUri: string | null;
  desktopScreenshotDataUri: string | null;
  mobileScreenshotDataUri: string | null;
  palette: CardPalette;
  brand: BrandStripConfig;
  brief?: ProjectBrief;
  width: number;
  height: number;
  variant: CardFormatVariant;
}

export interface CarouselRenderContext extends Omit<TemplateRenderContext, 'variant'> {
  slideKey: CarouselSlideKey;
  slideIndex: number; // 0..4
  slideTotal: number; // 5
}

export function clampText(text: string, maxChars: number): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxChars) {
    return normalized;
  }
  const sliced = normalized.slice(0, Math.max(1, maxChars - 1));
  const lastSpace = sliced.lastIndexOf(' ');
  const cut = lastSpace > Math.floor(maxChars * 0.55) ? sliced.slice(0, lastSpace) : sliced;
  return `${cut.replace(/[.,;:\s]+$/, '')}…`;
}

export function computeTitleFontSize(
  title: string,
  variant: CardFormatVariant,
  scale: 'normal' | 'large' | 'compact' = 'normal',
): number {
  const len = title.length;
  const longestWord = title
    .split(/\s+/)
    .reduce((max, word) => Math.max(max, word.length), 0);

  let size: number;
  if (variant === 'portrait') {
    size = 76;
    if (len > 54) size = 44;
    else if (len > 36) size = 54;
    else if (len > 22) size = 64;

    if (longestWord > 18) size = Math.min(size, 46);
    else if (longestWord > 14) size = Math.min(size, 56);
  } else if (variant === 'story') {
    size = 86;
    if (len > 54) size = 50;
    else if (len > 36) size = 62;
    else if (len > 22) size = 72;

    if (longestWord > 18) size = Math.min(size, 50);
    else if (longestWord > 14) size = Math.min(size, 62);
  } else {
    size = 54;
    if (len > 54) size = 34;
    else if (len > 38) size = 40;
    else if (len > 24) size = 46;

    if (longestWord > 18) size = Math.min(size, 36);
    else if (longestWord > 14) size = Math.min(size, 44);
  }

  if (scale === 'large') {
    return Math.round(size * 1.18);
  }
  if (scale === 'compact') {
    return Math.round(size * 0.84);
  }
  return size;
}

function getLanguageDotColor(language: string | null, fallbackAccent: string): string {
  if (!language) return fallbackAccent;
  return LANGUAGE_COLORS[language.trim().toLowerCase()] ?? fallbackAccent;
}

function formatDisplayUrl(url: string | null, repoName: string): string {
  if (url) {
    try {
      const parsed = new URL(url);
      const pathPart = parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/, '');
      return clampText(`${parsed.hostname}${pathPart}`, 38);
    } catch {
      return clampText(url.replace(/^https?:\/\//i, ''), 38);
    }
  }
  return clampText(`github.com/WebDesigner786/${repoName}`, 38);
}

function buildLogoTile(
  ctx: Pick<TemplateRenderContext, 'logoDataUri' | 'monogram' | 'palette'>,
  tileSize: number,
  radius: number,
): SatoriElement {
  const imgSize = Math.round(tileSize * 0.68);
  const content = ctx.logoDataUri
    ? h('img', {
        src: ctx.logoDataUri,
        width: imgSize,
        height: imgSize,
        style: { objectFit: 'contain' },
      })
    : h(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: Math.round(tileSize * 0.38),
            fontWeight: 700,
            letterSpacing: '-0.03em',
            color: ctx.palette.textPrimary,
          },
        },
        ctx.monogram,
      );

  return h(
    'div',
    {
      style: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: tileSize,
        height: tileSize,
        borderRadius: radius,
        background: ctx.logoDataUri
          ? ctx.palette.surfaceElevated
          : `linear-gradient(135deg, ${ctx.palette.accentSoftBg} 0%, ${ctx.palette.surfaceElevated} 100%)`,
        border: `1.5px solid ${ctx.palette.borderStrong}`,
        flexShrink: 0,
      },
    },
    content,
  );
}

function buildLanguagePill(
  language: string | null,
  homepageUrl: string | null,
  palette: CardPalette,
  compact: boolean,
): SatoriElement {
  const label = language?.trim() || (homepageUrl ? 'Live Web App' : 'Public Repo');
  const dotColor = getLanguageDotColor(language, palette.accent);

  return h(
    'div',
    {
      style: {
        display: 'flex',
        flexDirection: 'row',
        alignItems: 'center',
        padding: compact ? '7px 14px' : '10px 18px',
        borderRadius: 999,
        backgroundColor: palette.surfaceElevated,
        border: `1px solid ${palette.border}`,
      },
    },
    h('div', {
      style: {
        display: 'flex',
        width: compact ? 8 : 10,
        height: compact ? 8 : 10,
        borderRadius: 999,
        backgroundColor: dotColor,
        marginRight: compact ? 8 : 10,
      },
    }),
    h(
      'div',
      {
        style: {
          display: 'flex',
          fontSize: compact ? 15 : 18,
          fontWeight: 600,
          color: palette.textSecondary,
        },
      },
      label,
    ),
  );
}

export function buildBadgeList(
  badges: readonly string[],
  palette: CardPalette,
  options: { compact?: boolean; maxItems?: number } = {},
): SatoriElement {
  const compact = options.compact === true;
  const shown = badges.slice(0, options.maxItems ?? 5);

  return h(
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
    ...shown.map((badge, idx) =>
      h(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'center',
            padding: compact ? '6px 13px' : '9px 16px',
            borderRadius: 999,
            backgroundColor: idx === 0 ? palette.accentSoftBg : palette.surfaceElevated,
            border: `1px solid ${idx === 0 ? palette.borderStrong : palette.border}`,
            color: idx === 0 ? palette.accentText : palette.textSecondary,
            fontSize: compact ? 15 : 18,
            fontWeight: idx === 0 ? 600 : 500,
            marginRight: compact ? 8 : 10,
            marginBottom: compact ? 8 : 10,
          },
        },
        badge,
      ),
    ),
  );
}

/**
 * Consistent personal brand strip pinned on every card layout and carousel slide:
 * avatar (photo or styled initials) + author name + m-abdullah.me domain.
 */
export function buildBrandStrip(
  brand: BrandStripConfig,
  palette: CardPalette,
  options: { compact?: boolean; rightBadge?: string } = {},
): SatoriElement {
  const compact = options.compact === true;
  const avatarSize = compact ? 36 : 46;

  const avatarNode = brand.avatarDataUri
    ? h('img', {
        src: brand.avatarDataUri,
        width: avatarSize,
        height: avatarSize,
        style: {
          borderRadius: 999,
          objectFit: 'cover',
        },
      })
    : h(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: avatarSize,
            height: avatarSize,
            borderRadius: 999,
            backgroundColor: palette.accent,
            color: palette.onAccent,
            fontSize: compact ? 15 : 18,
            fontWeight: 700,
            letterSpacing: '-0.02em',
          },
        },
        brand.authorInitials,
      );

  return h(
    'div',
    {
      style: {
        display: 'flex',
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        width: '100%',
        paddingTop: compact ? 14 : 20,
        borderTop: `1px solid ${palette.border}`,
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
      h(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: avatarSize + 4,
            height: avatarSize + 4,
            borderRadius: 999,
            border: `2px solid ${palette.accent}`,
            marginRight: compact ? 11 : 14,
            overflow: 'hidden',
            flexShrink: 0,
          },
        },
        avatarNode,
      ),
      h(
        'div',
        {
          style: {
            display: 'flex',
            flexDirection: 'column',
          },
        },
        h(
          'div',
          {
            style: {
              display: 'flex',
              fontSize: compact ? 18 : 22,
              fontWeight: 600,
              color: palette.textPrimary,
              letterSpacing: '-0.015em',
            },
          },
          brand.authorName,
        ),
        brand.subtitle
          ? h(
              'div',
              {
                style: {
                  display: 'flex',
                  fontSize: compact ? 13 : 15,
                  fontWeight: 400,
                  color: palette.textMuted,
                  marginTop: 1,
                },
              },
              brand.subtitle,
            )
          : null,
      ),
    ),
    h(
      'div',
      {
        style: {
          display: 'flex',
          flexDirection: 'row',
          alignItems: 'center',
        },
      },
      options.rightBadge
        ? h(
            'div',
            {
              style: {
                display: 'flex',
                padding: compact ? '5px 10px' : '6px 14px',
                borderRadius: 999,
                backgroundColor: palette.accentSoftBg,
                color: palette.accentText,
                fontSize: compact ? 13 : 15,
                fontWeight: 600,
                marginRight: compact ? 10 : 14,
              },
            },
            options.rightBadge,
          )
        : null,
      h(
        'div',
        {
          style: {
            display: 'flex',
            fontSize: compact ? 17 : 20,
            fontWeight: 600,
            color: palette.accentText,
            letterSpacing: '0.01em',
          },
        },
        brand.portfolioDomain,
      ),
    ),
  );
}

/**
 * Clean macOS-inspired browser frame mockup wrapping either the real desktop
 * screenshot or a structured, on-brand fallback preview surface.
 */
function buildBrowserFrameMockup(
  ctx: Pick<
    TemplateRenderContext,
    'desktopScreenshotDataUri' | 'displayTitle' | 'displayTagline' | 'badges' | 'homepageUrl' | 'repoName' | 'monogram' | 'logoDataUri' | 'palette'
  >,
  frameWidth: number,
  frameHeight: number,
  compact = false,
): SatoriElement {
  const chromeHeight = compact ? 34 : 42;
  const viewportHeight = Math.max(80, frameHeight - chromeHeight);
  const urlText = formatDisplayUrl(ctx.homepageUrl, ctx.repoName);

  const viewportContent = ctx.desktopScreenshotDataUri
    ? h('img', {
        src: ctx.desktopScreenshotDataUri,
        width: frameWidth,
        height: viewportHeight,
        style: {
          objectFit: 'cover',
        },
      })
    : buildBrowserFallbackCanvas(ctx, frameWidth, viewportHeight, compact);

  return h(
    'div',
    {
      style: {
        display: 'flex',
        flexDirection: 'column',
        width: frameWidth,
        height: frameHeight,
        borderRadius: compact ? 16 : 22,
        backgroundColor: ctx.palette.surfaceElevated,
        border: `2px solid ${ctx.palette.borderStrong}`,
        overflow: 'hidden',
      },
    },
    // Top browser bar
    h(
      'div',
      {
        style: {
          display: 'flex',
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          width: '100%',
          height: chromeHeight,
          paddingLeft: compact ? 14 : 18,
          paddingRight: compact ? 14 : 18,
          backgroundColor: ctx.palette.surface,
          borderBottom: `1px solid ${ctx.palette.border}`,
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
        ...(['#ff5f56', '#ffbd2e', '#27c93f'] as const).map((dot) =>
          h('div', {
            style: {
              display: 'flex',
              width: compact ? 9 : 11,
              height: compact ? 9 : 11,
              borderRadius: 999,
              backgroundColor: dot,
              marginRight: compact ? 6 : 8,
            },
          }),
        ),
      ),
      h(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: compact ? '3px 14px' : '4px 20px',
            borderRadius: 999,
            backgroundColor: ctx.palette.bg,
            border: `1px solid ${ctx.palette.border}`,
            fontSize: compact ? 12 : 14,
            fontWeight: 500,
            color: ctx.palette.textMuted,
          },
        },
        urlText,
      ),
      h('div', {
        style: {
          display: 'flex',
          width: compact ? 38 : 48,
        },
      }),
    ),
    // Viewport
    h(
      'div',
      {
        style: {
          display: 'flex',
          width: frameWidth,
          height: viewportHeight,
          overflow: 'hidden',
          backgroundColor: ctx.palette.bg,
        },
      },
      viewportContent,
    ),
  );
}

function buildBrowserFallbackCanvas(
  ctx: Pick<
    TemplateRenderContext,
    'displayTitle' | 'displayTagline' | 'badges' | 'monogram' | 'logoDataUri' | 'palette' | 'repoName'
  >,
  width: number,
  height: number,
  compact: boolean,
): SatoriElement {
  const pad = compact ? 22 : 34;
  return h(
    'div',
    {
      style: {
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        width,
        height,
        padding: pad,
        boxSizing: 'border-box',
        backgroundImage: `radial-gradient(circle at 88% 18%, ${ctx.palette.accentGlow} 0%, rgba(0,0,0,0) 56%), linear-gradient(150deg, ${ctx.palette.bg} 0%, ${ctx.palette.bgAlt} 100%)`,
      },
    },
    h(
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
            flexDirection: 'row',
            alignItems: 'center',
          },
        },
        buildLogoTile(ctx, compact ? 42 : 54, compact ? 10 : 14),
        h(
          'div',
          {
            style: {
              display: 'flex',
              flexDirection: 'column',
              marginLeft: compact ? 12 : 16,
            },
          },
          h(
            'div',
            {
              style: {
                display: 'flex',
                fontSize: compact ? 18 : 24,
                fontWeight: 700,
                color: ctx.palette.textPrimary,
              },
            },
            clampText(ctx.displayTitle, 32),
          ),
          h(
            'div',
            {
              style: {
                display: 'flex',
                fontSize: compact ? 13 : 15,
                color: ctx.palette.textMuted,
              },
            },
            ctx.repoName,
          ),
        ),
      ),
      h(
        'div',
        {
          style: {
            display: 'flex',
            padding: compact ? '5px 10px' : '6px 14px',
            borderRadius: 999,
            backgroundColor: ctx.palette.accent,
            color: ctx.palette.onAccent,
            fontSize: compact ? 12 : 14,
            fontWeight: 700,
          },
        },
        'ON GITHUB',
      ),
    ),
    h(
      'div',
      {
        style: {
          display: 'flex',
          flexDirection: 'column',
          padding: compact ? 16 : 22,
          borderRadius: compact ? 12 : 16,
          backgroundColor: ctx.palette.surface,
          border: `1px solid ${ctx.palette.border}`,
        },
      },
      h(
        'div',
        {
          style: {
            display: 'flex',
            fontSize: compact ? 13 : 15,
            fontWeight: 600,
            color: ctx.palette.accentText,
            marginBottom: compact ? 6 : 10,
          },
        },
        'PROJECT OVERVIEW',
      ),
      h(
        'div',
        {
          style: {
            display: 'flex',
            fontSize: compact ? 16 : 20,
            lineHeight: 1.4,
            color: ctx.palette.textSecondary,
          },
        },
        clampText(ctx.displayTagline, compact ? 95 : 140),
      ),
    ),
    buildBadgeList(ctx.badges, ctx.palette, { compact: true, maxItems: 4 }),
  );
}

/**
 * Clean iOS-style phone frame mockup wrapping either the real mobile 390x844
 * screenshot or a tailored mobile card preview fallback.
 */
function buildPhoneFrameMockup(
  ctx: Pick<
    TemplateRenderContext,
    'mobileScreenshotDataUri' | 'displayTitle' | 'displayTagline' | 'badges' | 'homepageUrl' | 'repoName' | 'monogram' | 'logoDataUri' | 'palette'
  >,
  frameWidth: number,
  frameHeight: number,
  compact = false,
): SatoriElement {
  const bezel = compact ? 8 : 11;
  const screenWidth = frameWidth - bezel * 2;
  const screenHeight = frameHeight - bezel * 2;
  const outerRadius = compact ? 30 : 40;
  const innerRadius = Math.max(16, outerRadius - bezel);

  const screenContent = ctx.mobileScreenshotDataUri
    ? h('img', {
        src: ctx.mobileScreenshotDataUri,
        width: screenWidth,
        height: screenHeight,
        style: { objectFit: 'cover' },
      })
    : buildPhoneFallbackCanvas(ctx, screenWidth, screenHeight, compact);

  return h(
    'div',
    {
      style: {
        display: 'flex',
        position: 'relative',
        alignItems: 'center',
        justifyContent: 'center',
        width: frameWidth,
        height: frameHeight,
        boxSizing: 'border-box',
        borderRadius: outerRadius,
        backgroundColor: '#121318',
        border: `2.5px solid ${ctx.palette.borderStrong}`,
        flexShrink: 0,
      },
    },
    h(
      'div',
      {
        style: {
          display: 'flex',
          position: 'relative',
          width: screenWidth,
          height: screenHeight,
          borderRadius: innerRadius,
          overflow: 'hidden',
          backgroundColor: ctx.palette.bg,
        },
      },
      screenContent,
      // Dynamic island pill
      h('div', {
        style: {
          display: 'flex',
          position: 'absolute',
          top: compact ? 8 : 11,
          left: Math.round((screenWidth - (compact ? 58 : 82)) / 2),
          width: compact ? 58 : 82,
          height: compact ? 15 : 21,
          borderRadius: 999,
          backgroundColor: '#09090b',
        },
      }),
      // Home indicator bar
      h('div', {
        style: {
          display: 'flex',
          position: 'absolute',
          bottom: compact ? 7 : 10,
          left: Math.round((screenWidth - (compact ? 72 : 104)) / 2),
          width: compact ? 72 : 104,
          height: 4,
          borderRadius: 999,
          backgroundColor: hexToRgba('#ffffff', 0.55),
        },
      }),
    ),
  );
}

function buildPhoneFallbackCanvas(
  ctx: Pick<
    TemplateRenderContext,
    'displayTitle' | 'displayTagline' | 'badges' | 'monogram' | 'logoDataUri' | 'palette' | 'homepageUrl' | 'repoName'
  >,
  width: number,
  height: number,
  compact: boolean,
): SatoriElement {
  return h(
    'div',
    {
      style: {
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        width,
        height,
        paddingTop: compact ? 38 : 54,
        paddingBottom: compact ? 22 : 30,
        paddingLeft: compact ? 16 : 22,
        paddingRight: compact ? 16 : 22,
        boxSizing: 'border-box',
        backgroundImage: `radial-gradient(circle at 50% 15%, ${ctx.palette.accentGlow} 0%, rgba(0,0,0,0) 60%), linear-gradient(175deg, ${ctx.palette.bg} 0%, ${ctx.palette.bgAlt} 100%)`,
      },
    },
    h(
      'div',
      {
        style: {
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'flex-start',
        },
      },
      buildLogoTile(ctx, compact ? 44 : 58, compact ? 12 : 16),
      h(
        'div',
        {
          style: {
            display: 'flex',
            fontSize: compact ? 18 : 25,
            fontWeight: 700,
            lineHeight: 1.15,
            color: ctx.palette.textPrimary,
            marginTop: compact ? 14 : 18,
          },
        },
        clampText(ctx.displayTitle, 32),
      ),
      h(
        'div',
        {
          style: {
            display: 'flex',
            fontSize: compact ? 13 : 16,
            lineHeight: 1.4,
            color: ctx.palette.textSecondary,
            marginTop: compact ? 8 : 12,
          },
        },
        clampText(ctx.displayTagline, compact ? 80 : 125),
      ),
    ),
    h(
      'div',
      {
        style: {
          display: 'flex',
          flexDirection: 'column',
          width: '100%',
        },
      },
      ...ctx.badges.slice(0, 3).map((badge) =>
        h(
          'div',
          {
            style: {
              display: 'flex',
              alignItems: 'center',
              padding: compact ? '7px 10px' : '10px 14px',
              borderRadius: 10,
              backgroundColor: ctx.palette.surface,
              border: `1px solid ${ctx.palette.border}`,
              fontSize: compact ? 12 : 15,
              fontWeight: 600,
              color: ctx.palette.textPrimary,
              marginBottom: compact ? 6 : 8,
            },
          },
          h('div', {
            style: {
              display: 'flex',
              width: 7,
              height: 7,
              borderRadius: 999,
              backgroundColor: ctx.palette.accent,
              marginRight: 8,
            },
          }),
          badge,
        ),
      ),
      h(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: compact ? '8px 12px' : '11px 16px',
            borderRadius: 12,
            backgroundColor: ctx.palette.accent,
            color: ctx.palette.onAccent,
            fontSize: compact ? 12 : 15,
            fontWeight: 700,
            marginTop: 4,
          },
        },
        ctx.homepageUrl ? 'Open Live App' : 'View Repository',
      ),
    ),
  );
}

interface StatTileData {
  label: string;
  value: string;
  sublabel: string;
}

function buildFactualStatTiles(ctx: TemplateRenderContext): StatTileData[] {
  const tiles: StatTileData[] = [];

  if (ctx.brief && ctx.brief.keyNumbers.length > 0) {
    for (const rawNum of ctx.brief.keyNumbers.slice(0, 2)) {
      const match = rawNum.match(/(\d[\d.,%+]*)/);
      if (match?.[1]) {
        const value = match[1];
        const rest = rawNum.replace(value, '').replace(/^[\s:,-]+|[\s:,-]+$/g, '');
        tiles.push({
          label: 'REPO METRIC',
          value: clampText(value, 12),
          sublabel: clampText(rest || rawNum, 46),
        });
      }
    }
  }

  tiles.push({
    label: 'PRIMARY LANGUAGE',
    value: clampText(ctx.language?.trim() || ctx.badges[0] || 'On GitHub', 16),
    sublabel: ctx.badges.length > 1 ? clampText(ctx.badges.slice(0, 3).join(' · '), 42) : 'Core repository language',
  });

  tiles.push({
    label: 'TECH STACK',
    value: `${ctx.badges.length} ${ctx.badges.length === 1 ? 'Tool' : 'Tools'}`,
    sublabel: clampText(ctx.badges.slice(0, 4).join(', '), 44),
  });

  tiles.push({
    label: 'DEPLOYMENT',
    value: ctx.homepageUrl ? 'Live' : 'GitHub',
    sublabel: formatDisplayUrl(ctx.homepageUrl, ctx.repoName),
  });

  if (tiles.length < 4) {
    tiles.push({
      label: 'REPOSITORY',
      value: ctx.monogram,
      sublabel: clampText(`WebDesigner786/${ctx.repoName}`, 42),
    });
  }

  return tiles.slice(0, 4);
}

function deriveBulletPoints(ctx: TemplateRenderContext, maxItems = 3): string[] {
  if (ctx.brief && ctx.brief.features.length > 0) {
    return ctx.brief.features.slice(0, maxItems).map((f) => clampText(f, 76));
  }

  const bullets: string[] = [];
  if (ctx.displayTagline) {
    bullets.push(clampText(ctx.displayTagline, 76));
  }
  if (ctx.badges.length > 0) {
    bullets.push(`Built with ${ctx.badges.slice(0, 4).join(', ')}`);
  }
  if (ctx.homepageUrl) {
    bullets.push(`Live preview at ${formatDisplayUrl(ctx.homepageUrl, ctx.repoName)}`);
  } else {
    bullets.push(`Full source code on GitHub (${ctx.repoName})`);
  }

  return bullets.slice(0, maxItems);
}

function buildCanvasShell(
  ctx: Pick<TemplateRenderContext, 'width' | 'height' | 'palette'>,
  padding: { top: number; right: number; bottom: number; left: number },
  innerChildren: SatoriNode[],
  extraBackground?: string,
  overlayChildren: SatoriNode[] = [],
): SatoriElement {
  const innerWidth = ctx.width - padding.left - padding.right;
  const innerHeight = ctx.height - padding.top - padding.bottom;

  return h(
    'div',
    {
      style: {
        display: 'flex',
        position: 'relative',
        width: ctx.width,
        height: ctx.height,
        backgroundColor: ctx.palette.bg,
        backgroundImage:
          extraBackground ??
          `radial-gradient(circle at 86% 10%, ${ctx.palette.accentGlow} 0%, rgba(0,0,0,0) 44%), radial-gradient(circle at 12% 90%, ${ctx.palette.secondaryGlow} 0%, rgba(0,0,0,0) 48%), linear-gradient(155deg, ${ctx.palette.bg} 0%, ${ctx.palette.bgAlt} 100%)`,
        fontFamily: 'Geist',
        color: ctx.palette.textPrimary,
        overflow: 'hidden',
      },
    },
    ...overlayChildren,
    h(
      'div',
      {
        style: {
          display: 'flex',
          position: 'relative',
          flexDirection: 'column',
          justifyContent: 'space-between',
          width: innerWidth,
          height: innerHeight,
          marginTop: padding.top,
          marginLeft: padding.left,
        },
      },
      ...innerChildren,
    ),
  );
}

/* ============================================================================
 * LAYOUT 1: hero-screenshot
 * ============================================================================ */

function buildHeroScreenshotLayout(ctx: TemplateRenderContext): SatoriElement {
  const { palette, variant } = ctx;

  if (variant === 'landscape') {
    const titleSize = computeTitleFontSize(ctx.displayTitle, 'landscape', 'compact');
    return buildCanvasShell(
      ctx,
      { top: 36, right: 44, bottom: 28, left: 44 },
      [
        h(
          'div',
          {
            style: {
              display: 'flex',
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              width: '100%',
              flexGrow: 1,
            },
          },
          // Left text column
          h(
            'div',
            {
              style: {
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'center',
                width: 495,
                paddingRight: 28,
              },
            },
            h(
              'div',
              {
                style: {
                  display: 'flex',
                  flexDirection: 'row',
                  alignItems: 'center',
                  marginBottom: 20,
                },
              },
              buildLogoTile(ctx, 56, 14),
              h(
                'div',
                { style: { display: 'flex', marginLeft: 14 } },
                buildLanguagePill(ctx.language, ctx.homepageUrl, palette, true),
              ),
            ),
            h(
              'div',
              {
                style: {
                  display: 'flex',
                  fontSize: titleSize,
                  fontWeight: 700,
                  lineHeight: 1.08,
                  letterSpacing: '-0.035em',
                  color: palette.textPrimary,
                  marginBottom: 14,
                  wordBreak: 'break-word',
                },
              },
              clampText(ctx.displayTitle, 64),
            ),
            h(
              'div',
              {
                style: {
                  display: 'flex',
                  fontSize: 20,
                  lineHeight: 1.42,
                  color: palette.textSecondary,
                  marginBottom: 20,
                },
              },
              clampText(ctx.displayTagline, 115),
            ),
            buildBadgeList(ctx.badges, palette, { compact: true, maxItems: 4 }),
          ),
          // Right browser mockup
          buildBrowserFrameMockup(ctx, 590, 445, true),
        ),
        buildBrandStrip(ctx.brand, palette, {
          compact: true,
          rightBadge: ctx.homepageUrl ? 'LIVE DEMO' : 'GITHUB',
        }),
      ],
    );
  }

  if (variant === 'story') {
    const titleSize = computeTitleFontSize(ctx.displayTitle, 'story');
    return buildCanvasShell(
      ctx,
      { top: 150, right: 64, bottom: 165, left: 64 },
      [
        h(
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
          buildLogoTile(ctx, 84, 20),
          buildLanguagePill(ctx.language, ctx.homepageUrl, palette, false),
        ),
        h(
          'div',
          {
            style: {
              display: 'flex',
              flexDirection: 'column',
              width: '100%',
              marginTop: 28,
            },
          },
          h(
            'div',
            {
              style: {
                display: 'flex',
                fontSize: titleSize,
                fontWeight: 700,
                lineHeight: 1.06,
                letterSpacing: '-0.035em',
                color: palette.textPrimary,
                marginBottom: 20,
                wordBreak: 'break-word',
              },
            },
            clampText(ctx.displayTitle, 76),
          ),
          h(
            'div',
            {
              style: {
                display: 'flex',
                fontSize: 30,
                lineHeight: 1.42,
                color: palette.textSecondary,
                marginBottom: 34,
              },
            },
            clampText(ctx.displayTagline, 145),
          ),
          buildBrowserFrameMockup(ctx, 952, 640, false),
          h(
            'div',
            { style: { display: 'flex', marginTop: 32, width: '100%' } },
            buildBadgeList(ctx.badges, palette, { compact: false, maxItems: 5 }),
          ),
        ),
        buildBrandStrip(ctx.brand, palette, {
          rightBadge: ctx.homepageUrl ? 'LINK IN BIO' : 'ON GITHUB',
        }),
      ],
    );
  }

  // Portrait (1080x1350)
  const titleSize = computeTitleFontSize(ctx.displayTitle, 'portrait');
  return buildCanvasShell(
    ctx,
    { top: 56, right: 64, bottom: 48, left: 64 },
    [
      h(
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
        buildLogoTile(ctx, 76, 18),
        buildLanguagePill(ctx.language, ctx.homepageUrl, palette, false),
      ),
      h(
        'div',
        {
          style: {
            display: 'flex',
            flexDirection: 'column',
            width: '100%',
            flexGrow: 1,
            justifyContent: 'center',
          },
        },
        h(
          'div',
          {
            style: {
              display: 'flex',
              fontSize: titleSize,
              fontWeight: 700,
              lineHeight: 1.06,
              letterSpacing: '-0.035em',
              color: palette.textPrimary,
              marginBottom: 16,
              wordBreak: 'break-word',
            },
          },
          clampText(ctx.displayTitle, 74),
        ),
        h(
          'div',
          {
            style: {
              display: 'flex',
              fontSize: 25,
              lineHeight: 1.4,
              color: palette.textSecondary,
              marginBottom: 24,
            },
          },
          clampText(ctx.displayTagline, 130),
        ),
        buildBrowserFrameMockup(ctx, 952, 560, false),
        h(
          'div',
          { style: { display: 'flex', marginTop: 22, width: '100%' } },
          buildBadgeList(ctx.badges, palette, { compact: true, maxItems: 5 }),
        ),
      ),
      buildBrandStrip(ctx.brand, palette, {
        rightBadge: ctx.homepageUrl ? 'LIVE SITE' : 'GITHUB',
      }),
    ],
  );
}

/* ============================================================================
 * LAYOUT 2: split-text-phone (alias: split-text/phone)
 * ============================================================================ */

function buildSplitTextPhoneLayout(ctx: TemplateRenderContext): SatoriElement {
  const { palette, variant } = ctx;
  const bullets = deriveBulletPoints(ctx, 3);

  if (variant === 'landscape') {
    const titleSize = computeTitleFontSize(ctx.displayTitle, 'landscape');
    return buildCanvasShell(
      ctx,
      { top: 34, right: 48, bottom: 26, left: 48 },
      [
        h(
          'div',
          {
            style: {
              display: 'flex',
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              width: '100%',
              flexGrow: 1,
            },
          },
          h(
            'div',
            {
              style: {
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'center',
                width: 730,
                paddingRight: 36,
              },
            },
            h(
              'div',
              {
                style: {
                  display: 'flex',
                  flexDirection: 'row',
                  alignItems: 'center',
                  marginBottom: 18,
                },
              },
              buildLogoTile(ctx, 56, 14),
              h(
                'div',
                { style: { display: 'flex', marginLeft: 14 } },
                buildLanguagePill(ctx.language, ctx.homepageUrl, palette, true),
              ),
            ),
            h(
              'div',
              {
                style: {
                  display: 'flex',
                  fontSize: titleSize,
                  fontWeight: 700,
                  lineHeight: 1.07,
                  letterSpacing: '-0.035em',
                  color: palette.textPrimary,
                  marginBottom: 14,
                  wordBreak: 'break-word',
                },
              },
              clampText(ctx.displayTitle, 72),
            ),
            h(
              'div',
              {
                style: {
                  display: 'flex',
                  fontSize: 21,
                  lineHeight: 1.42,
                  color: palette.textSecondary,
                  marginBottom: 22,
                },
              },
              clampText(ctx.displayTagline, 130),
            ),
            buildBadgeList(ctx.badges, palette, { compact: true, maxItems: 5 }),
          ),
          h(
            'div',
            {
              style: {
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: 320,
              },
            },
            buildPhoneFrameMockup(ctx, 232, 466, true),
          ),
        ),
        buildBrandStrip(ctx.brand, palette, { compact: true }),
      ],
    );
  }

  if (variant === 'story') {
    const titleSize = computeTitleFontSize(ctx.displayTitle, 'story');
    return buildCanvasShell(
      ctx,
      { top: 145, right: 64, bottom: 165, left: 64 },
      [
        h(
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
          buildLogoTile(ctx, 80, 20),
          buildLanguagePill(ctx.language, ctx.homepageUrl, palette, false),
        ),
        h(
          'div',
          {
            style: {
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              width: '100%',
              flexGrow: 1,
              justifyContent: 'center',
            },
          },
          h(
            'div',
            {
              style: {
                display: 'flex',
                width: '100%',
                fontSize: titleSize,
                fontWeight: 700,
                lineHeight: 1.06,
                letterSpacing: '-0.035em',
                color: palette.textPrimary,
                marginBottom: 16,
                wordBreak: 'break-word',
              },
            },
            clampText(ctx.displayTitle, 72),
          ),
          h(
            'div',
            {
              style: {
                display: 'flex',
                width: '100%',
                fontSize: 27,
                lineHeight: 1.4,
                color: palette.textSecondary,
                marginBottom: 34,
              },
            },
            clampText(ctx.displayTagline, 135),
          ),
          buildPhoneFrameMockup(ctx, 430, 860, false),
          h(
            'div',
            { style: { display: 'flex', marginTop: 28, width: '100%' } },
            buildBadgeList(ctx.badges, palette, { compact: true, maxItems: 5 }),
          ),
        ),
        buildBrandStrip(ctx.brand, palette, { rightBadge: 'MOBILE VIEW' }),
      ],
    );
  }

  // Portrait (1080x1350): Left editorial text + bullets, Right sleek phone frame
  const titleSize = computeTitleFontSize(ctx.displayTitle, 'portrait', 'compact');
  return buildCanvasShell(
    ctx,
    { top: 58, right: 56, bottom: 48, left: 60 },
    [
      h(
        'div',
        {
          style: {
            display: 'flex',
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            width: '100%',
            flexGrow: 1,
          },
        },
        // Left text column
        h(
          'div',
          {
            style: {
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'center',
              width: 530,
              paddingRight: 28,
            },
          },
          h(
            'div',
            {
              style: {
                display: 'flex',
                flexDirection: 'row',
                alignItems: 'center',
                marginBottom: 28,
              },
            },
            buildLogoTile(ctx, 74, 18),
            h(
              'div',
              { style: { display: 'flex', marginLeft: 14 } },
              buildLanguagePill(ctx.language, ctx.homepageUrl, palette, true),
            ),
          ),
          h(
            'div',
            {
              style: {
                display: 'flex',
                fontSize: titleSize,
                fontWeight: 700,
                lineHeight: 1.07,
                letterSpacing: '-0.035em',
                color: palette.textPrimary,
                marginBottom: 20,
                wordBreak: 'break-word',
              },
            },
            clampText(ctx.displayTitle, 72),
          ),
          h(
            'div',
            {
              style: {
                display: 'flex',
                fontSize: 24,
                lineHeight: 1.44,
                color: palette.textSecondary,
                marginBottom: 32,
              },
            },
            clampText(ctx.displayTagline, 130),
          ),
          // Verified highlight bullets
          h(
            'div',
            {
              style: {
                display: 'flex',
                flexDirection: 'column',
                marginBottom: 28,
              },
            },
            ...bullets.map((item) =>
              h(
                'div',
                {
                  style: {
                    display: 'flex',
                    flexDirection: 'row',
                    alignItems: 'flex-start',
                    marginBottom: 14,
                  },
                },
                h('div', {
                  style: {
                    display: 'flex',
                    width: 10,
                    height: 10,
                    borderRadius: 999,
                    backgroundColor: palette.accent,
                    marginTop: 9,
                    marginRight: 14,
                    flexShrink: 0,
                  },
                }),
                h(
                  'div',
                  {
                    style: {
                      display: 'flex',
                      fontSize: 20,
                      lineHeight: 1.38,
                      color: palette.textPrimary,
                    },
                  },
                  item,
                ),
              ),
            ),
          ),
          buildBadgeList(ctx.badges, palette, { compact: true, maxItems: 4 }),
        ),
        // Right phone column
        h(
          'div',
          {
            style: {
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 424,
            },
          },
          buildPhoneFrameMockup(ctx, 404, 836, false),
        ),
      ),
      buildBrandStrip(ctx.brand, palette),
    ],
  );
}

/* ============================================================================
 * LAYOUT 3: stat-grid (Bento Metrics & Highlights)
 * ============================================================================ */

function buildStatTile(
  tile: StatTileData,
  palette: CardPalette,
  options: { width: number; height: number; compact?: boolean; highlight?: boolean },
): SatoriElement {
  const compact = options.compact === true;
  return h(
    'div',
    {
      style: {
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        width: options.width,
        height: options.height,
        padding: compact ? 18 : 24,
        boxSizing: 'border-box',
        borderRadius: compact ? 16 : 22,
        backgroundColor: options.highlight ? palette.surfaceElevated : palette.surface,
        border: `1.5px solid ${options.highlight ? palette.borderStrong : palette.border}`,
      },
    },
    h(
      'div',
      {
        style: {
          display: 'flex',
          fontSize: compact ? 12 : 14,
          fontWeight: 700,
          letterSpacing: '0.09em',
          color: palette.textMuted,
        },
      },
      tile.label,
    ),
    h(
      'div',
      {
        style: {
          display: 'flex',
          fontSize: compact ? 30 : 42,
          fontWeight: 700,
          letterSpacing: '-0.03em',
          color: options.highlight ? palette.accentText : palette.textPrimary,
          lineHeight: 1.08,
        },
      },
      tile.value,
    ),
    h(
      'div',
      {
        style: {
          display: 'flex',
          fontSize: compact ? 14 : 17,
          lineHeight: 1.35,
          color: palette.textSecondary,
        },
      },
      tile.sublabel,
    ),
  );
}

function buildStatGridLayout(ctx: TemplateRenderContext): SatoriElement {
  const { palette, variant } = ctx;
  const tiles = buildFactualStatTiles(ctx);
  const t0 = tiles[0]!;
  const t1 = tiles[1]!;
  const t2 = tiles[2]!;
  const t3 = tiles[3]!;

  if (variant === 'landscape') {
    const titleSize = computeTitleFontSize(ctx.displayTitle, 'landscape', 'compact');
    return buildCanvasShell(
      ctx,
      { top: 34, right: 44, bottom: 26, left: 44 },
      [
        h(
          'div',
          {
            style: {
              display: 'flex',
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              width: '100%',
              flexGrow: 1,
            },
          },
          // Left title block
          h(
            'div',
            {
              style: {
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'center',
                width: 500,
                paddingRight: 28,
              },
            },
            h(
              'div',
              {
                style: {
                  display: 'flex',
                  flexDirection: 'row',
                  alignItems: 'center',
                  marginBottom: 18,
                },
              },
              buildLogoTile(ctx, 56, 14),
              h(
                'div',
                { style: { display: 'flex', marginLeft: 14 } },
                buildLanguagePill(ctx.language, ctx.homepageUrl, palette, true),
              ),
            ),
            h(
              'div',
              {
                style: {
                  display: 'flex',
                  fontSize: titleSize,
                  fontWeight: 700,
                  lineHeight: 1.07,
                  letterSpacing: '-0.035em',
                  color: palette.textPrimary,
                  marginBottom: 14,
                  wordBreak: 'break-word',
                },
              },
              clampText(ctx.displayTitle, 64),
            ),
            h(
              'div',
              {
                style: {
                  display: 'flex',
                  fontSize: 20,
                  lineHeight: 1.42,
                  color: palette.textSecondary,
                  marginBottom: 18,
                },
              },
              clampText(ctx.displayTagline, 120),
            ),
            buildBadgeList(ctx.badges, palette, { compact: true, maxItems: 4 }),
          ),
          // Right 2x2 stat grid
          h(
            'div',
            {
              style: {
                display: 'flex',
                flexDirection: 'column',
                width: 590,
              },
            },
            h(
              'div',
              {
                style: {
                  display: 'flex',
                  flexDirection: 'row',
                  justifyContent: 'space-between',
                  marginBottom: 16,
                },
              },
              buildStatTile(t0, palette, { width: 287, height: 204, compact: true, highlight: true }),
              buildStatTile(t1, palette, { width: 287, height: 204, compact: true }),
            ),
            h(
              'div',
              {
                style: {
                  display: 'flex',
                  flexDirection: 'row',
                  justifyContent: 'space-between',
                },
              },
              buildStatTile(t2, palette, { width: 287, height: 204, compact: true }),
              buildStatTile(t3, palette, { width: 287, height: 204, compact: true, highlight: true }),
            ),
          ),
        ),
        buildBrandStrip(ctx.brand, palette, { compact: true }),
      ],
    );
  }

  if (variant === 'story') {
    const titleSize = computeTitleFontSize(ctx.displayTitle, 'story', 'compact');
    return buildCanvasShell(
      ctx,
      { top: 145, right: 64, bottom: 165, left: 64 },
      [
        // Header bento banner
        h(
          'div',
          {
            style: {
              display: 'flex',
              flexDirection: 'column',
              padding: 36,
              borderRadius: 28,
              backgroundColor: palette.surface,
              border: `1.5px solid ${palette.borderStrong}`,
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
                justifyContent: 'space-between',
                marginBottom: 22,
              },
            },
            buildLogoTile(ctx, 76, 18),
            buildLanguagePill(ctx.language, ctx.homepageUrl, palette, false),
          ),
          h(
            'div',
            {
              style: {
                display: 'flex',
                fontSize: titleSize,
                fontWeight: 700,
                lineHeight: 1.07,
                letterSpacing: '-0.035em',
                color: palette.textPrimary,
                marginBottom: 14,
                wordBreak: 'break-word',
              },
            },
            clampText(ctx.displayTitle, 74),
          ),
          h(
            'div',
            {
              style: {
                display: 'flex',
                fontSize: 25,
                lineHeight: 1.42,
                color: palette.textSecondary,
              },
            },
            clampText(ctx.displayTagline, 145),
          ),
        ),
        // 2x2 stat grid
        h(
          'div',
          {
            style: {
              display: 'flex',
              flexDirection: 'column',
              width: '100%',
              marginTop: 22,
            },
          },
          h(
            'div',
            {
              style: {
                display: 'flex',
                flexDirection: 'row',
                justifyContent: 'space-between',
                marginBottom: 20,
              },
            },
            buildStatTile(t0, palette, { width: 466, height: 250, highlight: true }),
            buildStatTile(t1, palette, { width: 466, height: 250 }),
          ),
          h(
            'div',
            {
              style: {
                display: 'flex',
                flexDirection: 'row',
                justifyContent: 'space-between',
              },
            },
            buildStatTile(t2, palette, { width: 466, height: 250 }),
            buildStatTile(t3, palette, { width: 466, height: 250, highlight: true }),
          ),
        ),
        // Bottom screenshot or stack tile
        h(
          'div',
          {
            style: {
              display: 'flex',
              marginTop: 22,
              width: '100%',
            },
          },
          buildBrowserFrameMockup(ctx, 952, 420, true),
        ),
        buildBrandStrip(ctx.brand, palette),
      ],
    );
  }

  // Portrait (1080x1350)
  const titleSize = computeTitleFontSize(ctx.displayTitle, 'portrait', 'compact');
  return buildCanvasShell(
    ctx,
    { top: 54, right: 60, bottom: 46, left: 60 },
    [
      // Top header card
      h(
        'div',
        {
          style: {
            display: 'flex',
            flexDirection: 'column',
            padding: 32,
            borderRadius: 24,
            backgroundColor: palette.surface,
            border: `1.5px solid ${palette.borderStrong}`,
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
              justifyContent: 'space-between',
              marginBottom: 18,
            },
          },
          buildLogoTile(ctx, 70, 16),
          buildLanguagePill(ctx.language, ctx.homepageUrl, palette, false),
        ),
        h(
          'div',
          {
            style: {
              display: 'flex',
              fontSize: titleSize,
              fontWeight: 700,
              lineHeight: 1.07,
              letterSpacing: '-0.035em',
              color: palette.textPrimary,
              marginBottom: 12,
              wordBreak: 'break-word',
            },
          },
          clampText(ctx.displayTitle, 74),
        ),
        h(
          'div',
          {
            style: {
              display: 'flex',
              fontSize: 23,
              lineHeight: 1.4,
              color: palette.textSecondary,
            },
          },
          clampText(ctx.displayTagline, 130),
        ),
      ),
      // 2x2 Bento Stat Grid
      h(
        'div',
        {
          style: {
            display: 'flex',
            flexDirection: 'column',
            width: '100%',
            marginTop: 20,
          },
        },
        h(
          'div',
          {
            style: {
              display: 'flex',
              flexDirection: 'row',
              justifyContent: 'space-between',
              marginBottom: 18,
            },
          },
          buildStatTile(t0, palette, { width: 470, height: 210, highlight: true }),
          buildStatTile(t1, palette, { width: 470, height: 210 }),
        ),
        h(
          'div',
          {
            style: {
              display: 'flex',
              flexDirection: 'row',
              justifyContent: 'space-between',
            },
          },
          buildStatTile(t2, palette, { width: 470, height: 210 }),
          buildStatTile(t3, palette, { width: 470, height: 210, highlight: true }),
        ),
      ),
      // Bottom bento strip: compact screenshot thumbnail or feature card + stack
      h(
        'div',
        {
          style: {
            display: 'flex',
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            width: '100%',
            marginTop: 18,
            marginBottom: 10,
          },
        },
        ctx.desktopScreenshotDataUri
          ? buildBrowserFrameMockup(ctx, 470, 256, true)
          : h(
              'div',
              {
                style: {
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                  width: 470,
                  height: 256,
                  padding: 22,
                  boxSizing: 'border-box',
                  borderRadius: 20,
                  backgroundColor: palette.surface,
                  border: `1px solid ${palette.border}`,
                },
              },
              h(
                'div',
                {
                  style: {
                    display: 'flex',
                    fontSize: 13,
                    fontWeight: 700,
                    letterSpacing: '0.09em',
                    color: palette.accentText,
                  },
                },
                'HIGHLIGHTS',
              ),
              ...deriveBulletPoints(ctx, 3).map((b) =>
                h(
                  'div',
                  {
                    style: {
                      display: 'flex',
                      fontSize: 17,
                      lineHeight: 1.35,
                      color: palette.textSecondary,
                    },
                  },
                  `• ${clampText(b, 56)}`,
                ),
              ),
            ),
        h(
          'div',
          {
            style: {
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'space-between',
              width: 470,
              height: 256,
              padding: 22,
              boxSizing: 'border-box',
              borderRadius: 20,
              backgroundColor: palette.surface,
              border: `1px solid ${palette.border}`,
            },
          },
          h(
            'div',
            {
              style: {
                display: 'flex',
                fontSize: 13,
                fontWeight: 700,
                letterSpacing: '0.09em',
                color: palette.textMuted,
              },
            },
            'BUILT WITH',
          ),
          buildBadgeList(ctx.badges, palette, { compact: true, maxItems: 6 }),
          h(
            'div',
            {
              style: {
                display: 'flex',
                fontSize: 16,
                fontWeight: 600,
                color: palette.accentText,
              },
            },
            formatDisplayUrl(ctx.homepageUrl, ctx.repoName),
          ),
        ),
      ),
      buildBrandStrip(ctx.brand, palette),
    ],
  );
}

/* ============================================================================
 * LAYOUT 4: minimal-typography (Swiss Editorial Poster)
 * ============================================================================ */

function buildMinimalTypographyLayout(ctx: TemplateRenderContext): SatoriElement {
  const { palette, variant } = ctx;
  const isLandscape = variant === 'landscape';
  const isStory = variant === 'story';

  const titleSize = computeTitleFontSize(ctx.displayTitle, variant, 'large');
  const padding = isLandscape
    ? { top: 40, right: 56, bottom: 32, left: 68 }
    : isStory
      ? { top: 165, right: 72, bottom: 175, left: 86 }
      : { top: 72, right: 72, bottom: 56, left: 86 };

  return buildCanvasShell(
    ctx,
    padding,
    [
      // Top editorial index header
      h(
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
              flexDirection: 'row',
              alignItems: 'center',
            },
          },
          buildLogoTile(ctx, isLandscape ? 58 : 78, isLandscape ? 14 : 18),
          h(
            'div',
            {
              style: {
                display: 'flex',
                flexDirection: 'column',
                marginLeft: 18,
              },
            },
            h(
              'div',
              {
                style: {
                  display: 'flex',
                  fontSize: isLandscape ? 14 : 16,
                  fontWeight: 700,
                  letterSpacing: '0.14em',
                  color: palette.accentText,
                },
              },
              `PROJECT // ${(ctx.language?.trim() || 'GITHUB').toUpperCase()}`,
            ),
            h(
              'div',
              {
                style: {
                  display: 'flex',
                  fontSize: isLandscape ? 16 : 19,
                  fontWeight: 500,
                  color: palette.textMuted,
                  marginTop: 2,
                },
              },
              formatDisplayUrl(ctx.homepageUrl, ctx.repoName),
            ),
          ),
        ),
        buildLanguagePill(ctx.language, ctx.homepageUrl, palette, isLandscape),
      ),
      // Hero typography block
      h(
        'div',
        {
          style: {
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'center',
            flexGrow: 1,
            width: '100%',
            paddingTop: isLandscape ? 14 : 28,
            paddingBottom: isLandscape ? 14 : 28,
          },
        },
        h(
          'div',
          {
            style: {
              display: 'flex',
              fontSize: titleSize,
              fontWeight: 700,
              lineHeight: 1.03,
              letterSpacing: '-0.045em',
              color: palette.textPrimary,
              maxWidth: '96%',
              wordBreak: 'break-word',
            },
          },
          clampText(ctx.displayTitle, isLandscape ? 66 : 82),
        ),
        h('div', {
          style: {
            display: 'flex',
            width: isLandscape ? 96 : 132,
            height: isLandscape ? 5 : 6,
            borderRadius: 999,
            backgroundColor: palette.accent,
            marginTop: isLandscape ? 20 : 34,
            marginBottom: isLandscape ? 20 : 34,
          },
        }),
        h(
          'div',
          {
            style: {
              display: 'flex',
              fontSize: isLandscape ? 24 : isStory ? 36 : 32,
              fontWeight: 400,
              lineHeight: 1.44,
              color: palette.textSecondary,
              maxWidth: '90%',
              marginBottom: isLandscape ? 22 : 42,
            },
          },
          clampText(ctx.displayTagline, isLandscape ? 135 : 175),
        ),
        buildBadgeList(ctx.badges, palette, {
          compact: isLandscape,
          maxItems: isLandscape ? 5 : 6,
        }),
      ),
      buildBrandStrip(ctx.brand, palette, { compact: isLandscape }),
    ],
    `radial-gradient(circle at 92% 8%, ${palette.accentGlow} 0%, rgba(0,0,0,0) 42%), linear-gradient(160deg, ${palette.bg} 0%, ${palette.bgAlt} 100%)`,
    [
      // Left architectural accent rail (full canvas height)
      h('div', {
        style: {
          display: 'flex',
          position: 'absolute',
          top: 0,
          left: 0,
          width: isLandscape ? 14 : 18,
          height: ctx.height,
          backgroundImage: `linear-gradient(180deg, ${palette.accent} 0%, ${palette.accentSecondary} 100%)`,
        },
      }),
      // Faint oversized geometric monogram watermark
      h(
        'div',
        {
          style: {
            display: 'flex',
            position: 'absolute',
            right: isLandscape ? 32 : 40,
            bottom: isLandscape ? 58 : isStory ? 240 : 120,
            fontSize: isLandscape ? 230 : 340,
            fontWeight: 700,
            letterSpacing: '-0.06em',
            color: hexToRgba(palette.accent, 0.08),
            lineHeight: 0.85,
          },
        },
        ctx.monogram,
      ),
    ],
  );
}

export function buildCardTemplateElement(
  layout: CardLayout,
  ctx: TemplateRenderContext,
): SatoriElement {
  switch (layout) {
    case 'hero-screenshot':
      return buildHeroScreenshotLayout(ctx);
    case 'split-text-phone':
      return buildSplitTextPhoneLayout(ctx);
    case 'stat-grid':
      return buildStatGridLayout(ctx);
    case 'minimal-typography':
      return buildMinimalTypographyLayout(ctx);
  }
}

/* ============================================================================
 * 5-SLIDE CAROUSEL (1080x1350): problem -> solution -> features -> stack -> cta
 * ============================================================================ */

const SLIDE_META: Record<CarouselSlideKey, { eyebrow: string; title: string; badge: string }> = {
  problem: { eyebrow: '01 · THE PROBLEM', title: 'Why I Built This', badge: 'SWIPE >>' },
  solution: { eyebrow: '02 · THE SOLUTION', title: 'How It Works', badge: 'SWIPE >>' },
  features: { eyebrow: '03 · KEY FEATURES', title: 'What It Does', badge: 'SWIPE >>' },
  stack: { eyebrow: '04 · TECH STACK', title: 'Under the Hood', badge: 'SWIPE >>' },
  cta: { eyebrow: '05 · CHECK IT OUT', title: 'Explore the Project', badge: 'LINK IN BIO' },
};

function buildCarouselProgressHeader(ctx: CarouselRenderContext): SatoriElement {
  const { palette, slideIndex, slideTotal, slideKey } = ctx;
  const meta = SLIDE_META[slideKey];

  return h(
    'div',
    {
      style: {
        display: 'flex',
        flexDirection: 'column',
        width: '100%',
      },
    },
    // 5-segment progress indicator
    h(
      'div',
      {
        style: {
          display: 'flex',
          flexDirection: 'row',
          justifyContent: 'space-between',
          width: '100%',
          marginBottom: 28,
        },
      },
      ...Array.from({ length: slideTotal }, (_, idx) =>
        h('div', {
          style: {
            display: 'flex',
            height: 6,
            width: 178,
            borderRadius: 999,
            backgroundColor: idx <= slideIndex ? palette.accent : palette.border,
          },
        }),
      ),
    ),
    // Project pill + slide counter
    h(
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
            flexDirection: 'row',
            alignItems: 'center',
          },
        },
        buildLogoTile(ctx, 56, 14),
        h(
          'div',
          {
            style: {
              display: 'flex',
              flexDirection: 'column',
              marginLeft: 16,
            },
          },
          h(
            'div',
            {
              style: {
                display: 'flex',
                fontSize: 15,
                fontWeight: 700,
                letterSpacing: '0.12em',
                color: palette.accentText,
              },
            },
            meta.eyebrow,
          ),
          h(
            'div',
            {
              style: {
                display: 'flex',
                fontSize: 22,
                fontWeight: 600,
                color: palette.textPrimary,
                marginTop: 2,
              },
            },
            clampText(ctx.displayTitle, 38),
          ),
        ),
      ),
      h(
        'div',
        {
          style: {
            display: 'flex',
            padding: '8px 18px',
            borderRadius: 999,
            backgroundColor: palette.surfaceElevated,
            border: `1px solid ${palette.border}`,
            fontSize: 18,
            fontWeight: 700,
            color: palette.textSecondary,
          },
        },
        `0${slideIndex + 1} / 0${slideTotal}`,
      ),
    ),
  );
}

export function buildCarouselSlideElement(ctx: CarouselRenderContext): SatoriElement {
  const { palette, slideKey } = ctx;
  const meta = SLIDE_META[slideKey];

  let bodyNode: SatoriElement;

  if (slideKey === 'problem') {
    const problemText = ctx.brief?.problem || ctx.displayTagline;
    const audienceText =
      ctx.brief?.targetAudience ||
      `Users looking for ${ctx.displayTitle} to handle this workflow cleanly.`;

    bodyNode = h(
      'div',
      {
        style: {
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          flexGrow: 1,
          width: '100%',
        },
      },
      h(
        'div',
        {
          style: {
            display: 'flex',
            fontSize: 66,
            fontWeight: 700,
            lineHeight: 1.06,
            letterSpacing: '-0.04em',
            color: palette.textPrimary,
            marginBottom: 28,
          },
        },
        meta.title,
      ),
      h(
        'div',
        {
          style: {
            display: 'flex',
            flexDirection: 'column',
            padding: 38,
            borderRadius: 26,
            backgroundColor: palette.surface,
            border: `1.5px solid ${palette.borderStrong}`,
            marginBottom: 28,
          },
        },
        h('div', {
          style: {
            display: 'flex',
            width: 72,
            height: 5,
            borderRadius: 999,
            backgroundColor: palette.accent,
            marginBottom: 24,
          },
        }),
        h(
          'div',
          {
            style: {
              display: 'flex',
              fontSize: 34,
              fontWeight: 500,
              lineHeight: 1.42,
              color: palette.textPrimary,
            },
          },
          clampText(problemText, 240),
        ),
      ),
      h(
        'div',
        {
          style: {
            display: 'flex',
            flexDirection: 'column',
            padding: 26,
            borderRadius: 20,
            backgroundColor: palette.surfaceElevated,
            border: `1px solid ${palette.border}`,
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
              marginBottom: 8,
            },
          },
          'WHO IT HELPS',
        ),
        h(
          'div',
          {
            style: {
              display: 'flex',
              fontSize: 22,
              lineHeight: 1.4,
              color: palette.textSecondary,
            },
          },
          clampText(audienceText, 160),
        ),
      ),
    );
  } else if (slideKey === 'solution') {
    const solutionText =
      ctx.brief?.solution ||
      `${ctx.displayTitle} addresses this with ${ctx.badges.slice(0, 4).join(', ')} — ${ctx.displayTagline}`;

    bodyNode = h(
      'div',
      {
        style: {
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          flexGrow: 1,
          width: '100%',
        },
      },
      h(
        'div',
        {
          style: {
            display: 'flex',
            fontSize: 56,
            fontWeight: 700,
            lineHeight: 1.07,
            letterSpacing: '-0.035em',
            color: palette.textPrimary,
            marginBottom: 18,
          },
        },
        meta.title,
      ),
      h(
        'div',
        {
          style: {
            display: 'flex',
            fontSize: 26,
            lineHeight: 1.42,
            color: palette.textSecondary,
            marginBottom: 30,
          },
        },
        clampText(solutionText, 185),
      ),
      buildBrowserFrameMockup(ctx, 952, 560, false),
    );
  } else if (slideKey === 'features') {
    const features =
      ctx.brief && ctx.brief.features.length > 0
        ? ctx.brief.features.slice(0, 4)
        : [
            ctx.displayTagline,
            `Built with ${ctx.badges.slice(0, 4).join(', ')}.`,
            ctx.homepageUrl
              ? `Deployed live at ${formatDisplayUrl(ctx.homepageUrl, ctx.repoName)}.`
              : `Public repository at github.com/WebDesigner786/${ctx.repoName}.`,
          ];

    bodyNode = h(
      'div',
      {
        style: {
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          flexGrow: 1,
          width: '100%',
        },
      },
      h(
        'div',
        {
          style: {
            display: 'flex',
            fontSize: 58,
            fontWeight: 700,
            lineHeight: 1.07,
            letterSpacing: '-0.035em',
            color: palette.textPrimary,
            marginBottom: 30,
          },
        },
        meta.title,
      ),
      ...features.map((feat, idx) =>
        h(
          'div',
          {
            style: {
              display: 'flex',
              flexDirection: 'row',
              alignItems: 'center',
              // Stretch to the column instead of width: '100%': satori adds padding and border
              // outside a 100% width, which pushed each row ~57 px past the right margin.
              alignSelf: 'stretch',
              padding: '24px 28px',
              borderRadius: 22,
              backgroundColor: idx === 0 ? palette.surfaceElevated : palette.surface,
              border: `1.5px solid ${idx === 0 ? palette.borderStrong : palette.border}`,
              marginBottom: 18,
            },
          },
          h(
            'div',
            {
              style: {
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: 52,
                height: 52,
                borderRadius: 14,
                backgroundColor: palette.accent,
                color: palette.onAccent,
                fontSize: 22,
                fontWeight: 700,
                marginRight: 22,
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
                fontSize: 24,
                fontWeight: 500,
                lineHeight: 1.38,
                color: palette.textPrimary,
              },
            },
            clampText(feat, 118),
          ),
        ),
      ),
    );
  } else if (slideKey === 'stack') {
    const stackItems = ctx.badges.slice(0, 8);
    const keyNums = ctx.brief?.keyNumbers.slice(0, 2) ?? [];

    // Pair stack items into rows of 2
    const rows: Array<[string, string | undefined]> = [];
    for (let i = 0; i < stackItems.length; i += 2) {
      rows.push([stackItems[i]!, stackItems[i + 1]]);
    }

    bodyNode = h(
      'div',
      {
        style: {
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          flexGrow: 1,
          width: '100%',
        },
      },
      h(
        'div',
        {
          style: {
            display: 'flex',
            fontSize: 58,
            fontWeight: 700,
            lineHeight: 1.07,
            letterSpacing: '-0.035em',
            color: palette.textPrimary,
            marginBottom: 14,
          },
        },
        meta.title,
      ),
      h(
        'div',
        {
          style: {
            display: 'flex',
            fontSize: 24,
            color: palette.textSecondary,
            marginBottom: 30,
          },
        },
        `Primary language: ${ctx.language?.trim() || stackItems[0] || 'see GitHub'}`,
      ),
      ...rows.map(([left, right], rowIdx) =>
        h(
          'div',
          {
            style: {
              display: 'flex',
              flexDirection: 'row',
              justifyContent: 'space-between',
              width: '100%',
              marginBottom: 16,
            },
          },
          h(
            'div',
            {
              style: {
                display: 'flex',
                flexDirection: 'row',
                alignItems: 'center',
                width: 466,
                padding: '22px 26px',
                borderRadius: 20,
                backgroundColor: rowIdx === 0 ? palette.surfaceElevated : palette.surface,
                border: `1.5px solid ${rowIdx === 0 ? palette.borderStrong : palette.border}`,
              },
            },
            h('div', {
              style: {
                display: 'flex',
                width: 14,
                height: 14,
                borderRadius: 999,
                backgroundColor: palette.accent,
                marginRight: 16,
              },
            }),
            h(
              'div',
              {
                style: {
                  display: 'flex',
                  fontSize: 25,
                  fontWeight: 600,
                  color: palette.textPrimary,
                },
              },
              left,
            ),
          ),
          right
            ? h(
                'div',
                {
                  style: {
                    display: 'flex',
                    flexDirection: 'row',
                    alignItems: 'center',
                    width: 466,
                    padding: '22px 26px',
                    borderRadius: 20,
                    backgroundColor: palette.surface,
                    border: `1.5px solid ${palette.border}`,
                  },
                },
                h('div', {
                  style: {
                    display: 'flex',
                    width: 14,
                    height: 14,
                    borderRadius: 999,
                    backgroundColor: palette.accentSecondary,
                    marginRight: 16,
                  },
                }),
                h(
                  'div',
                  {
                    style: {
                      display: 'flex',
                      fontSize: 25,
                      fontWeight: 600,
                      color: palette.textPrimary,
                    },
                  },
                  right,
                ),
              )
            : h('div', { style: { display: 'flex', width: 466 } }),
        ),
      ),
      keyNums.length > 0
        ? h(
            'div',
            {
              style: {
                display: 'flex',
                flexDirection: 'column',
                padding: '20px 26px',
                borderRadius: 20,
                backgroundColor: palette.surfaceElevated,
                border: `1px solid ${palette.border}`,
                marginTop: 12,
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
                  marginBottom: 8,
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
                    fontSize: 19,
                    color: palette.textSecondary,
                    marginBottom: 4,
                  },
                },
                `• ${clampText(num, 85)}`,
              ),
            ),
          )
        : null,
    );
  } else {
    // Slide 5: Call to Action
    const primaryDisplay = formatDisplayUrl(ctx.homepageUrl, ctx.repoName);
    const ctaHeadline = clampText(`Explore ${ctx.displayTitle}`, 48);

    bodyNode = h(
      'div',
      {
        style: {
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          flexGrow: 1,
          width: '100%',
        },
      },
      buildLogoTile(ctx, 116, 28),
      h(
        'div',
        {
          style: {
            display: 'flex',
            fontSize: 64,
            fontWeight: 700,
            lineHeight: 1.07,
            letterSpacing: '-0.04em',
            color: palette.textPrimary,
            marginTop: 32,
            marginBottom: 18,
            textAlign: 'center',
          },
        },
        ctaHeadline,
      ),
      h(
        'div',
        {
          style: {
            display: 'flex',
            fontSize: 27,
            lineHeight: 1.44,
            color: palette.textSecondary,
            marginBottom: 38,
            maxWidth: '86%',
            textAlign: 'center',
          },
        },
        clampText(ctx.displayTagline, 130),
      ),
      // Highlighted CTA URL pill
      h(
        'div',
        {
          style: {
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            padding: '26px 46px',
            borderRadius: 24,
            backgroundColor: palette.accent,
            color: palette.onAccent,
            marginBottom: 34,
          },
        },
        h(
          'div',
          {
            style: {
              display: 'flex',
              fontSize: 16,
              fontWeight: 700,
              letterSpacing: '0.12em',
              opacity: 0.9,
              marginBottom: 6,
            },
          },
          ctx.homepageUrl ? 'TRY IT LIVE · LINK IN BIO' : 'ON GITHUB · LINK IN BIO',
        ),
        h(
          'div',
          {
            style: {
              display: 'flex',
              fontSize: 30,
              fontWeight: 700,
              letterSpacing: '-0.02em',
            },
          },
          primaryDisplay,
        ),
      ),
      // Secondary portfolio callout
      h(
        'div',
        {
          style: {
            display: 'flex',
            padding: '16px 28px',
            borderRadius: 16,
            backgroundColor: palette.surface,
            border: `1px solid ${palette.border}`,
            fontSize: 21,
            fontWeight: 500,
            color: palette.textSecondary,
          },
        },
        `More projects at ${ctx.brand.portfolioDomain}`,
      ),
    );
  }

  return buildCanvasShell(
    ctx,
    { top: 52, right: 64, bottom: 48, left: 64 },
    [
      buildCarouselProgressHeader(ctx),
      bodyNode,
      buildBrandStrip(ctx.brand, palette, { rightBadge: meta.badge }),
    ],
  );
}
