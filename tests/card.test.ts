import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildCardPublicUrl,
  buildPaletteFromAccent,
  captureHomepageScreenshots,
  CARD_LAYOUTS,
  CAROUSEL_SLIDE_SPECS,
  computeTitleFontSize,
  contrastRatio,
  deriveProjectPalette,
  ensureWcagContrast,
  extractDominantColors,
  generateMonogram,
  generateProjectCards,
  isAllowedByRobotsTxt,
  LANDSCAPE_SPEC,
  MAX_CARD_BYTES,
  normalizeBadges,
  parseLayoutName,
  PORTRAIT_SPEC,
  relativeLuminance,
  renderCardVariant,
  renderContactSheet,
  sanitizeRepoSlug,
  selectCardLayout,
  STORY_SPEC,
  validateOwnedScreenshotTarget,
  type CardInput,
  type CardLayout,
} from '../src/card.js';
import { findRepoLogoPath } from '../src/github.js';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'social-autopilot-cards-'));
  tempDirs.push(dir);
  return dir;
}

async function makeSolidPng(
  width: number,
  height: number,
  rgba: { r: number; g: number; b: number; alpha: number },
): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 4, background: rgba },
  })
    .png()
    .toBuffer();
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe('layout selection', () => {
  it('selects layouts deterministically from repo names and distributes across all 4 layouts', () => {
    const first = selectCardLayout('wasooli');
    const second = selectCardLayout('wasooli');
    const caseInsensitive = selectCardLayout('  WASOOLI  ');

    expect(first).toBe(second);
    expect(first).toBe(caseInsensitive);
    expect(CARD_LAYOUTS).toContain(first);

    const sampleRepos = [
      'wasooli',
      'ab-hogi-parhai',
      'signalmend',
      'hooklabs-ai',
      'findost-ai',
      'sky-pulse',
      'online-shop',
      'sundering',
      'nust-concordia-app',
      'social-autopilot',
      'my-portfolio',
      'alpha-one',
      'beta-two',
      'gamma-three',
    ];
    const observed = new Set(sampleRepos.map((name) => selectCardLayout(name)));
    expect(observed.size).toBe(CARD_LAYOUTS.length);
  });

  it('supports explicit layout overrides including split-text/phone alias and rejects invalid layouts', () => {
    expect(parseLayoutName('hero-screenshot')).toBe('hero-screenshot');
    expect(parseLayoutName('split-text/phone')).toBe('split-text-phone');
    expect(parseLayoutName('split-text-phone')).toBe('split-text-phone');
    expect(parseLayoutName('stat-grid')).toBe('stat-grid');
    expect(parseLayoutName('minimal-typography')).toBe('minimal-typography');

    expect(selectCardLayout('wasooli', 'stat-grid')).toBe('stat-grid');
    expect(selectCardLayout('wasooli', 'split-text/phone')).toBe('split-text-phone');
    expect(() => parseLayoutName('nonexistent-layout')).toThrow(/Unknown card layout/i);
  });
});

describe('WCAG contrast and project-derived palettes', () => {
  it('computes accurate WCAG 2.1 luminance and contrast ratios', () => {
    expect(relativeLuminance('#000000')).toBeCloseTo(0, 5);
    expect(relativeLuminance('#ffffff')).toBeCloseTo(1, 5);
    expect(contrastRatio('#ffffff', '#000000')).toBeCloseTo(21, 2);
    expect(contrastRatio('#38bdf8', '#38bdf8')).toBeCloseTo(1, 5);
  });

  it('adjusts low-contrast foreground colors to meet WCAG AA (>= 4.5:1)', () => {
    const adjustedOnLight = ensureWcagContrast('#facc15', '#ffffff', 4.5);
    expect(contrastRatio(adjustedOnLight, '#ffffff')).toBeGreaterThanOrEqual(4.5);

    const adjustedOnDark = ensureWcagContrast('#1e1b4b', '#09090b', 4.5);
    expect(contrastRatio(adjustedOnDark, '#09090b')).toBeGreaterThanOrEqual(4.5);

    const adjustedGrayOnGray = ensureWcagContrast('#777777', '#666666', 4.5);
    expect(contrastRatio(adjustedGrayOnGray, '#666666')).toBeGreaterThanOrEqual(4.5);
  });

  it('extracts dominant colors from logos/screenshots and guarantees WCAG contrast on every derived palette', async () => {
    const emeraldLogo = await makeSolidPng(96, 96, { r: 16, g: 185, b: 129, alpha: 1 });
    const neonYellowLogo = await makeSolidPng(96, 96, { r: 254, g: 240, b: 138, alpha: 1 });
    const deepNavyScreenshot = await makeSolidPng(160, 100, { r: 29, g: 78, b: 216, alpha: 1 });

    const extracted = await extractDominantColors(emeraldLogo);
    expect(extracted?.primary).toBe('#10b981');

    const palettes = [
      await deriveProjectPalette({ repoName: 'emerald-app', logoBytes: emeraldLogo }),
      await deriveProjectPalette({ repoName: 'yellow-app', logoBytes: neonYellowLogo }),
      await deriveProjectPalette({
        repoName: 'yellow-light-mode',
        logoBytes: neonYellowLogo,
        preferredMode: 'light',
      }),
      await deriveProjectPalette({
        repoName: 'navy-screenshot-app',
        logoBytes: null,
        screenshotBytes: deepNavyScreenshot,
      }),
      await deriveProjectPalette({ repoName: 'python-fallback', language: 'Python' }),
      await deriveProjectPalette({ repoName: 'hash-fallback', language: null }),
      buildPaletteFromAccent('#111827', '#1f2937', 'logo', 'dark'),
      buildPaletteFromAccent('#fef9c3', '#fde047', 'logo', 'light'),
    ];

    expect(palettes[0]?.source).toBe('logo');
    expect(palettes[3]?.source).toBe('screenshot');
    expect(palettes[4]?.source).toBe('language');
    expect(palettes[5]?.source).toBe('hash');

    for (const p of palettes) {
      for (const surface of [p.bg, p.bgAlt, p.surface, p.surfaceElevated]) {
        expect(contrastRatio(p.textPrimary, surface)).toBeGreaterThanOrEqual(7.0);
        expect(contrastRatio(p.textSecondary, surface)).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(p.textMuted, surface)).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(p.accentText, surface)).toBeGreaterThanOrEqual(4.5);
      }
      expect(contrastRatio(p.onAccent, p.accent)).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe('ownership, robots.txt, and screenshot fallbacks', () => {
  it('allows screenshots only for owned repos and public non-GitHub homepage URLs', () => {
    expect(
      validateOwnedScreenshotTarget('https://wasooli.vercel.app', {
        repoOwner: 'WebDesigner786',
        allowedOwner: 'WebDesigner786',
      }).ok,
    ).toBe(true);

    const foreign = validateOwnedScreenshotTarget('https://example.com', {
      repoOwner: 'some-other-user',
      allowedOwner: 'WebDesigner786',
    });
    expect(foreign.ok).toBe(false);

    expect(
      validateOwnedScreenshotTarget('http://localhost:3000', { repoOwner: 'WebDesigner786' }).ok,
    ).toBe(false);
    expect(
      validateOwnedScreenshotTarget('https://192.168.1.10', { repoOwner: 'WebDesigner786' }).ok,
    ).toBe(false);
    expect(
      validateOwnedScreenshotTarget('https://github.com/WebDesigner786/wasooli', {
        repoOwner: 'WebDesigner786',
      }).ok,
    ).toBe(false);
  });

  it('respects robots.txt rules for wildcard and social-autopilot user-agents', () => {
    expect(isAllowedByRobotsTxt('User-agent: *\nDisallow: /\n', '/')).toBe(false);
    expect(isAllowedByRobotsTxt('User-agent: *\nDisallow:\n', '/')).toBe(true);
    expect(
      isAllowedByRobotsTxt('User-agent: *\nDisallow: /admin\nAllow: /\n', '/'),
    ).toBe(true);
    expect(
      isAllowedByRobotsTxt(
        'User-agent: *\nAllow: /\n\nUser-agent: social-autopilot\nDisallow: /\n',
        '/',
      ),
    ).toBe(false);
  });

  it('falls back gracefully without throwing when robots.txt disallows or Playwright fails', async () => {
    const robotsDisallowFetch = vi.fn<typeof fetch>(async () => {
      return new Response('User-agent: *\nDisallow: /\n', {
        status: 200,
        headers: { 'content-type': 'text/plain' },
      });
    });

    const blocked = await captureHomepageScreenshots('https://wasooli.vercel.app', {
      repoOwner: 'WebDesigner786',
      allowedOwner: 'WebDesigner786',
      fetchFn: robotsDisallowFetch,
    });
    expect(blocked.desktop).toBeNull();
    expect(blocked.mobile).toBeNull();
    expect(blocked.skippedReason).toMatch(/robots\.txt/i);

    const robotsAllowFetch = vi.fn<typeof fetch>(async () => new Response('', { status: 404 }));
    const failingCapturer = vi.fn(async () => {
      throw new Error('Chromium executable missing');
    });

    const failed = await captureHomepageScreenshots('https://wasooli.vercel.app', {
      repoOwner: 'WebDesigner786',
      allowedOwner: 'WebDesigner786',
      fetchFn: robotsAllowFetch,
      captureFn: failingCapturer,
    });
    expect(failed.desktop).toBeNull();
    expect(failed.mobile).toBeNull();
    expect(failed.skippedReason).toMatch(/Chromium executable missing/i);
  });
});

describe('card pure helpers and long titles', () => {
  it('generates crisp 1-2 character monograms from project names', () => {
    expect(generateMonogram('portfolio-tracker')).toBe('PT');
    expect(generateMonogram('WebDesigner786')).toBe('WD');
    expect(generateMonogram('sundering')).toBe('SU');
    expect(generateMonogram('x')).toBe('X');
    expect(generateMonogram('   ')).toBe('PR');
  });

  it('validates repo slugs and builds raw.githubusercontent.com URLs', () => {
    expect(sanitizeRepoSlug('online-shop')).toBe('online-shop');
    expect(() => sanitizeRepoSlug('../escape')).toThrow();
    expect(() => sanitizeRepoSlug('a/b')).toThrow();

    expect(buildCardPublicUrl('online-shop', 'portrait.jpg')).toBe(
      'https://raw.githubusercontent.com/WebDesigner786/social-autopilot/main/cards/online-shop/portrait.jpg',
    );
    expect(buildCardPublicUrl('online-shop', 'story.jpg')).toBe(
      'https://raw.githubusercontent.com/WebDesigner786/social-autopilot/main/cards/online-shop/story.jpg',
    );
  });

  it('deduplicates badges and scales title font size down for long titles across all variants', () => {
    expect(normalizeBadges(['TypeScript', 'React', 'announce', 'react'], 'TypeScript')).toEqual([
      'TypeScript',
      'React',
    ]);
    expect(normalizeBadges([], null)).toEqual(['Open Source']);

    const longTitle = 'Enterprise Distributed Observability Telemetry Control Plane Dashboard';
    expect(computeTitleFontSize('Short App', 'portrait')).toBeGreaterThan(
      computeTitleFontSize(longTitle, 'portrait'),
    );
    expect(computeTitleFontSize('Short App', 'landscape')).toBeGreaterThan(
      computeTitleFontSize(longTitle, 'landscape'),
    );
    expect(computeTitleFontSize('Short App', 'story')).toBeGreaterThan(
      computeTitleFontSize(longTitle, 'story'),
    );
    // Single ultra-long word also scales down cleanly
    expect(computeTitleFontSize('Short', 'portrait')).toBeGreaterThan(
      computeTitleFontSize('SupercalifragilisticWorkbench', 'portrait'),
    );
  });

  it('finds preferred logo paths while ignoring build/dependency directories', () => {
    expect(
      findRepoLogoPath([
        'node_modules/pkg/logo.png',
        'public/favicon.png',
        'public/logo.svg',
        'README.md',
      ]),
    ).toBe('public/logo.svg');
    expect(findRepoLogoPath(['README.md', 'src/index.ts'])).toBeNull();
  });
});

describe('generateProjectCards full output set & edge cases', () => {
  it('renders portrait, landscape, story, and 5-slide carousel JPEGs under 1 MB with real visuals', async () => {
    const outDir = await makeTempDir();
    const [logoPng, avatarPng, desktopPng, mobilePng] = await Promise.all([
      makeSolidPng(96, 96, { r: 56, g: 189, b: 248, alpha: 1 }),
      makeSolidPng(96, 96, { r: 99, g: 102, b: 241, alpha: 1 }),
      makeSolidPng(1440, 900, { r: 15, g: 23, b: 42, alpha: 1 }),
      makeSolidPng(390, 844, { r: 30, g: 41, b: 59, alpha: 1 }),
    ]);

    const result = await generateProjectCards(
      {
        repoName: 'wasooli-suite',
        repoOwner: 'WebDesigner786',
        cardTitle: 'Wasooli Suite',
        cardTagline: 'Invoice, ledger, and payment tracking for freelancers and small teams.',
        techStack: ['TypeScript', 'React', 'Vite', 'Tailwind CSS', 'Supabase'],
        language: 'TypeScript',
        homepageUrl: 'https://wasooli.vercel.app',
        repoUrl: 'https://github.com/WebDesigner786/wasooli-suite',
        logoBytes: logoPng,
        avatarBytes: avatarPng,
        screenshots: { desktop: desktopPng, mobile: mobilePng },
      },
      { outputRootDir: outDir, layout: 'hero-screenshot' },
    );

    expect(result.layout).toBe('hero-screenshot');
    expect(result.usedLogo).toBe(true);
    expect(result.usedAvatar).toBe(true);
    expect(result.screenshots.desktop).toBe(true);
    expect(result.screenshots.mobile).toBe(true);
    expect(result.written).toBe(true);
    expect(result.carousel).toHaveLength(5);

    const expectedAssets = [
      { asset: result.portrait, width: PORTRAIT_SPEC.width, height: PORTRAIT_SPEC.height },
      { asset: result.landscape, width: LANDSCAPE_SPEC.width, height: LANDSCAPE_SPEC.height },
      { asset: result.story, width: STORY_SPEC.width, height: STORY_SPEC.height },
      ...result.carousel.map((slide, idx) => ({
        asset: slide,
        width: CAROUSEL_SLIDE_SPECS[idx]!.width,
        height: CAROUSEL_SLIDE_SPECS[idx]!.height,
      })),
    ];

    for (const { asset, width, height } of expectedAssets) {
      expect(asset.fileName.endsWith('.jpg')).toBe(true);
      expect(asset.bytes).toBeGreaterThan(0);
      expect(asset.bytes).toBeLessThan(MAX_CARD_BYTES);

      const diskBytes = await readFile(asset.filePath);
      expect(diskBytes.byteLength).toBe(asset.bytes);
      // Verify JPEG magic header (FF D8 FF)
      expect(diskBytes[0]).toBe(0xff);
      expect(diskBytes[1]).toBe(0xd8);
      expect(diskBytes[2]).toBe(0xff);

      const meta = await sharp(diskBytes).metadata();
      expect(meta.format).toBe('jpeg');
      expect(meta.width).toBe(width);
      expect(meta.height).toBe(height);
    }
  }, 25_000);

  it('handles missing screenshot, missing/corrupt logo, and extremely long titles across all 4 layouts', async () => {
    const outDir = await makeTempDir();

    const baseInput: CardInput = {
      repoName: 'extremely-long-title-project',
      repoOwner: 'WebDesigner786',
      cardTitle:
        'Full-Stack Autonomous Multi-Platform Repository Announcement and Analytics Workbench Platform',
      cardTagline:
        'Automates project discovery, grounded brief generation, structured social copy, and multi-layout JPEG card rendering directly inside GitHub Actions.',
      techStack: ['TypeScript', 'Node.js', 'Satori', 'Sharp', 'GitHub Actions', 'Zod'],
      language: 'TypeScript',
      homepageUrl: 'https://broken-preview.vercel.app',
      logoBytes: Buffer.from('not-a-valid-image'),
      avatarBytes: null,
    };

    const failingCapturer = vi.fn(async () => ({
      desktop: null,
      mobile: null,
      capturedUrl: null,
      skippedReason: 'navigation timeout after 15000ms',
    }));

    const fullResult = await generateProjectCards(baseInput, {
      outputRootDir: outDir,
      dryRun: true,
      layout: 'split-text/phone',
      screenshotCapturer: failingCapturer,
    });

    expect(failingCapturer).toHaveBeenCalledTimes(1);
    expect(fullResult.layout).toBe('split-text-phone');
    expect(fullResult.usedLogo).toBe(false);
    expect(fullResult.usedAvatar).toBe(false);
    expect(fullResult.screenshots.desktop).toBe(false);
    expect(fullResult.screenshots.mobile).toBe(false);
    expect(fullResult.screenshots.fallbackReason).toContain('timeout');
    expect(fullResult.written).toBe(false);
    await expect(stat(fullResult.portrait.filePath)).rejects.toThrow();

    // Render portrait across every single one of the 4 layouts without logo or screenshot
    const noMediaInput: CardInput = {
      ...baseInput,
      logoBytes: null,
      screenshots: { desktop: null, mobile: null },
    };

    for (const layout of CARD_LAYOUTS as readonly CardLayout[]) {
      const rendered = await renderCardVariant(noMediaInput, PORTRAIT_SPEC, { layout });
      expect(rendered.layout).toBe(layout);
      expect(rendered.usedLogo).toBe(false);
      expect(rendered.buffer.byteLength).toBeLessThan(MAX_CARD_BYTES);
      const meta = await sharp(rendered.buffer).metadata();
      expect(meta.format).toBe('jpeg');
      expect(meta.width).toBe(PORTRAIT_SPEC.width);
      expect(meta.height).toBe(PORTRAIT_SPEC.height);
    }
  }, 25_000);

  it('renders a 3-repo x 4-layout comparison contact sheet JPEG', async () => {
    const outDir = await makeTempDir();
    const sheetPath = path.join(outDir, 'contact-sheet.jpg');
    const logoA = await makeSolidPng(96, 96, { r: 34, g: 197, b: 94, alpha: 1 });
    const shotB = await makeSolidPng(640, 400, { r: 99, g: 102, b: 241, alpha: 1 });

    const inputs: CardInput[] = [
      {
        repoName: 'wasooli',
        cardTitle: 'Wasooli',
        cardTagline: 'Invoice and client ledger tracker.',
        techStack: ['TypeScript', 'React', 'Vite'],
        language: 'TypeScript',
        logoBytes: logoA,
        screenshots: { desktop: null, mobile: null },
      },
      {
        repoName: 'ab-hogi-parhai',
        cardTitle: 'Ab Hogi Parhai',
        cardTagline: 'Study planner for exam preparation.',
        techStack: ['Next.js', 'Prisma'],
        language: 'TypeScript',
        logoBytes: null,
        screenshots: { desktop: shotB, mobile: null },
      },
      {
        repoName: 'signalmend',
        cardTitle: 'SignalMend',
        cardTagline: 'Network signal diagnostics CLI.',
        techStack: ['Python', 'FastAPI'],
        language: 'Python',
        logoBytes: null,
        screenshots: { desktop: null, mobile: null },
      },
    ];

    const sheet = await renderContactSheet(inputs, {
      variant: 'portrait',
      outputPath: sheetPath,
    });

    expect(sheet.written).toBe(true);
    expect(sheet.repoCount).toBe(3);
    expect(sheet.layoutCount).toBe(4);
    expect(sheet.bytes).toBeGreaterThan(0);

    const diskBytes = await readFile(sheet.filePath);
    const meta = await sharp(diskBytes).metadata();
    expect(meta.format).toBe('jpeg');
    expect(meta.width).toBe(sheet.width);
    expect(meta.height).toBe(sheet.height);
  }, 30_000);
});
