import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildCardPublicUrl,
  computeTitleFontSize,
  generateMonogram,
  generateProjectCards,
  LANDSCAPE_SPEC,
  MAX_CARD_BYTES,
  normalizeBadges,
  PORTRAIT_SPEC,
  sanitizeRepoSlug,
} from '../src/card.js';
import { findRepoLogoPath } from '../src/github.js';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'social-autopilot-cards-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe('card pure helpers', () => {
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
    expect(
      buildCardPublicUrl('online-shop', 'landscape.jpg', {
        cardsRepo: 'WebDesigner786/social-autopilot',
        cardsBranch: 'main',
      }),
    ).toBe(
      'https://raw.githubusercontent.com/WebDesigner786/social-autopilot/main/cards/online-shop/landscape.jpg',
    );
  });

  it('deduplicates badges and scales title font size down for long titles', () => {
    expect(normalizeBadges(['TypeScript', 'React', 'announce', 'react'], 'TypeScript')).toEqual([
      'TypeScript',
      'React',
    ]);
    expect(normalizeBadges([], null)).toEqual(['Open Source']);

    expect(computeTitleFontSize('Short App', 'portrait')).toBeGreaterThan(
      computeTitleFontSize('Enterprise Distributed Observability Telemetry Control Plane Dashboard', 'portrait'),
    );
    expect(computeTitleFontSize('Short App', 'landscape')).toBeGreaterThan(
      computeTitleFontSize('Enterprise Distributed Observability Telemetry Control Plane Dashboard', 'landscape'),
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

describe('generateProjectCards', () => {
  it('renders 1080x1350 and 1200x630 JPEGs under 1 MB for logo, long-title, and no-description repos', async () => {
    const outDir = await makeTempDir();

    const syntheticLogoPng = await sharp({
      create: {
        width: 96,
        height: 96,
        channels: 4,
        background: { r: 56, g: 189, b: 248, alpha: 1 },
      },
    })
      .png()
      .toBuffer();

    const cases = [
      {
        repoName: 'standard-with-logo',
        cardTitle: 'Portfolio Studio',
        cardTagline: 'A Vite and React portfolio highlighting live full-stack web projects.',
        techStack: ['React', 'Vite', 'TypeScript', 'Tailwind CSS'],
        language: 'TypeScript',
        logoBytes: syntheticLogoPng,
        expectLogo: true,
      },
      {
        repoName: 'extremely-long-title-project',
        cardTitle: 'Full-Stack Autonomous Multi-Platform Repository Announcement and Analytics Workbench',
        cardTagline:
          'Automates project discovery, structured copy generation, and branded social card rendering directly inside GitHub Actions.',
        techStack: ['TypeScript', 'Node.js', 'Satori', 'Sharp', 'GitHub Actions', 'Zod'],
        language: 'TypeScript',
        logoBytes: null,
        expectLogo: false,
      },
      {
        repoName: 'minimal-no-desc',
        cardTitle: 'Minimal No Desc',
        cardTagline: '',
        techStack: [],
        language: null,
        logoBytes: null,
        expectLogo: false,
      },
    ];

    for (const testCase of cases) {
      const result = await generateProjectCards(testCase, { outputRootDir: outDir });

      expect(result.usedLogo).toBe(testCase.expectLogo);
      expect(result.written).toBe(true);

      for (const asset of [result.portrait, result.landscape]) {
        expect(asset.fileName.endsWith('.jpg')).toBe(true);
        expect(asset.bytes).toBeGreaterThan(0);
        expect(asset.bytes).toBeLessThan(MAX_CARD_BYTES);

        const diskBytes = await readFile(asset.filePath);
        expect(diskBytes.byteLength).toBe(asset.bytes);

        // Verify JPEG magic header (FF D8 FF) and exact dimensions via sharp
        expect(diskBytes[0]).toBe(0xff);
        expect(diskBytes[1]).toBe(0xd8);
        expect(diskBytes[2]).toBe(0xff);

        const meta = await sharp(diskBytes).metadata();
        expect(meta.format).toBe('jpeg');
        expect(meta.width).toBe(asset.variant === 'portrait' ? PORTRAIT_SPEC.width : LANDSCAPE_SPEC.width);
        expect(meta.height).toBe(asset.variant === 'portrait' ? PORTRAIT_SPEC.height : LANDSCAPE_SPEC.height);
      }
    }
  }, 15_000);

  it('does not write files to disk when dryRun is true', async () => {
    const outDir = await makeTempDir();
    const result = await generateProjectCards(
      {
        repoName: 'dry-run-demo',
        cardTitle: 'Dry Run Demo',
        cardTagline: 'Verifies in-memory rendering without touching disk.',
        techStack: ['TypeScript'],
        language: 'TypeScript',
      },
      { outputRootDir: outDir, dryRun: true },
    );

    expect(result.written).toBe(false);
    expect(result.portrait.bytes).toBeGreaterThan(0);
    expect(result.landscape.bytes).toBeGreaterThan(0);
    await expect(stat(result.portrait.filePath)).rejects.toThrow();
    await expect(stat(result.landscape.filePath)).rejects.toThrow();
  });
});
