import path from 'node:path';
import sharp from 'sharp';
import {
  captureHomepageScreenshots,
  loadBrandAvatar,
  renderContactSheet,
  type CardFormatVariant,
  type CardInput,
} from '../card.js';
import { buildFallbackCopy, truncateReadme } from '../copy.js';
import {
  getBrandAvatarPath,
  getCardsDir,
  getGitHubToken,
  getGitHubUsername,
  isDryRun,
  loadDotEnv,
} from '../env.js';
import { fetchRepoByName, fetchRepoLogo, fetchRepoReadme, resolveLiveUrl } from '../github.js';

const DEFAULT_SAMPLE_REPOS = ['wasooli', 'ab-hogi-parhai', 'signalmend'] as const;

interface ParsedContactSheetArgs {
  repos: string[];
  variant: CardFormatVariant;
  outputPath?: string;
  demo: boolean;
  noScreenshot: boolean;
}

function parseArgs(argv: readonly string[]): ParsedContactSheetArgs {
  const repos: string[] = [];
  let variant: CardFormatVariant = 'portrait';
  let outputPath: string | undefined;
  let demo = false;
  let noScreenshot = false;

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token) continue;

    if (token === '--demo') {
      demo = true;
    } else if (token === '--no-screenshot' || token === '--no-screenshots') {
      noScreenshot = true;
    } else if (token === '--variant') {
      const next = argv[i + 1]?.trim().toLowerCase();
      if (next !== 'portrait' && next !== 'landscape' && next !== 'story') {
        throw new Error(`Invalid --variant "${next ?? ''}". Expected portrait, landscape, or story.`);
      }
      variant = next;
      i += 1;
    } else if (token === '--out') {
      outputPath = argv[i + 1];
      i += 1;
    } else if (!token.startsWith('--')) {
      repos.push(token);
    }
  }

  return { repos, variant, outputPath, demo, noScreenshot };
}

async function makeSyntheticImage(
  width: number,
  height: number,
  bgHex: string,
  accentHex: string,
): Promise<Buffer> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
    <defs>
      <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="${bgHex}"/>
        <stop offset="100%" stop-color="#0b1020"/>
      </linearGradient>
    </defs>
    <rect width="${width}" height="${height}" fill="url(#g)"/>
    <circle cx="${Math.round(width * 0.8)}" cy="${Math.round(height * 0.22)}" r="${Math.round(Math.min(width, height) * 0.35)}" fill="${accentHex}" fill-opacity="0.28"/>
    <rect x="${Math.round(width * 0.08)}" y="${Math.round(height * 0.14)}" width="${Math.round(width * 0.42)}" height="${Math.round(height * 0.08)}" rx="10" fill="${accentHex}"/>
    <rect x="${Math.round(width * 0.08)}" y="${Math.round(height * 0.28)}" width="${Math.round(width * 0.84)}" height="${Math.round(height * 0.26)}" rx="16" fill="#ffffff" fill-opacity="0.09"/>
    <rect x="${Math.round(width * 0.08)}" y="${Math.round(height * 0.60)}" width="${Math.round(width * 0.40)}" height="${Math.round(height * 0.26)}" rx="16" fill="#ffffff" fill-opacity="0.07"/>
    <rect x="${Math.round(width * 0.52)}" y="${Math.round(height * 0.60)}" width="${Math.round(width * 0.40)}" height="${Math.round(height * 0.26)}" rx="16" fill="${accentHex}" fill-opacity="0.16"/>
  </svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

async function makeDemoInputs(avatarBytes: Buffer | null): Promise<CardInput[]> {
  const [wasooliLogo, wasooliDesktop, wasooliMobile, parhaiDesktop, parhaiMobile, signalLogo] =
    await Promise.all([
      makeSyntheticImage(160, 160, '#052e16', '#22c55e'),
      makeSyntheticImage(1440, 900, '#062c1c', '#22c55e'),
      makeSyntheticImage(390, 844, '#062c1c', '#22c55e'),
      makeSyntheticImage(1440, 900, '#1e1b4b', '#818cf8'),
      makeSyntheticImage(390, 844, '#1e1b4b', '#818cf8'),
      makeSyntheticImage(160, 160, '#2e1065', '#f97316'),
    ]);

  return [
    {
      repoName: 'wasooli',
      repoOwner: 'WebDesigner786',
      cardTitle: 'Wasooli',
      cardTagline: 'Clean invoice, payment, and client ledger tracking built for freelancers and small teams.',
      techStack: ['TypeScript', 'React', 'Vite', 'Tailwind CSS', 'Supabase'],
      language: 'TypeScript',
      homepageUrl: 'https://wasooli.vercel.app',
      repoUrl: 'https://github.com/WebDesigner786/wasooli',
      logoBytes: wasooliLogo,
      avatarBytes,
      screenshots: { desktop: wasooliDesktop, mobile: wasooliMobile },
    },
    {
      repoName: 'ab-hogi-parhai',
      repoOwner: 'WebDesigner786',
      cardTitle: 'Ab Hogi Parhai',
      cardTagline: 'Focused study planner and revision workspace built for university exam prep.',
      techStack: ['Next.js', 'TypeScript', 'Prisma', 'PostgreSQL', 'Tailwind CSS'],
      language: 'TypeScript',
      homepageUrl: 'https://ab-hogi-parhai.vercel.app',
      repoUrl: 'https://github.com/WebDesigner786/ab-hogi-parhai',
      logoBytes: null,
      avatarBytes,
      screenshots: { desktop: parhaiDesktop, mobile: parhaiMobile },
    },
    {
      repoName: 'signalmend',
      repoOwner: 'WebDesigner786',
      cardTitle: 'SignalMend Telemetry Workbench',
      cardTagline: 'Lightweight signal inspection and diagnostics utility for debugging noisy network endpoints.',
      techStack: ['Python', 'FastAPI', 'React', 'Docker'],
      language: 'Python',
      homepageUrl: null,
      repoUrl: 'https://github.com/WebDesigner786/signalmend',
      logoBytes: signalLogo,
      avatarBytes,
      screenshots: { desktop: null, mobile: null },
    },
  ];
}

async function loadLiveRepoInputs(
  repoIdentifiers: readonly string[],
  options: {
    defaultOwner: string;
    githubToken?: string;
    noScreenshot: boolean;
    avatarBytes: Buffer | null;
  },
): Promise<CardInput[]> {
  const inputs: CardInput[] = [];

  for (const identifier of repoIdentifiers) {
    const trimmed = identifier.trim();
    if (!trimmed) continue;

    const [owner, repoName] = trimmed.includes('/')
      ? (trimmed.split('/') as [string, string])
      : [options.defaultOwner, trimmed];

    const repo = await fetchRepoByName(owner, repoName, { token: options.githubToken });
    const [readme, logoAsset] = await Promise.all([
      fetchRepoReadme(owner, repo.name, { token: options.githubToken }),
      fetchRepoLogo(owner, repo.name, repo.default_branch ?? 'main', { token: options.githubToken }),
    ]);

    const homepageUrl = resolveLiveUrl(repo.homepage, readme);
    const copy = buildFallbackCopy({
      name: repo.name,
      description: repo.description,
      readme: truncateReadme(readme),
      language: repo.language,
      topics: repo.topics ?? [],
      homepageUrl,
      repoUrl: repo.html_url,
    });

    const screenshots =
      !options.noScreenshot && homepageUrl
        ? await captureHomepageScreenshots(homepageUrl, {
            repoOwner: owner,
            allowedOwner: options.defaultOwner,
          })
        : { desktop: null, mobile: null, capturedUrl: null };

    inputs.push({
      repoName: repo.name,
      repoOwner: owner,
      cardTitle: copy.cardTitle,
      cardTagline: copy.cardTagline,
      techStack: copy.techStack,
      language: repo.language,
      homepageUrl,
      repoUrl: repo.html_url,
      logoBytes: logoAsset?.bytes ?? null,
      avatarBytes: options.avatarBytes,
      screenshots: {
        desktop: screenshots.desktop,
        mobile: screenshots.mobile,
      },
    });
  }

  return inputs;
}

async function main(): Promise<void> {
  loadDotEnv();

  const defaultOwner = getGitHubUsername();
  const githubToken = getGitHubToken();
  const cardsDir = getCardsDir();
  const avatarPath = getBrandAvatarPath();
  const dryRun = isDryRun();

  const args = parseArgs(process.argv.slice(2));
  const targetRepos =
    args.repos.length > 0 ? args.repos.slice(0, 3) : [...DEFAULT_SAMPLE_REPOS];

  const avatarBytes = await loadBrandAvatar({
    avatarPath,
    githubUsername: defaultOwner,
    allowNetwork: !args.demo,
  });

  let inputs: CardInput[];
  let sourceMode: 'github' | 'demo' = args.demo ? 'demo' : 'github';

  if (args.demo) {
    inputs = await makeDemoInputs(avatarBytes);
  } else {
    try {
      inputs = await loadLiveRepoInputs(targetRepos, {
        defaultOwner,
        githubToken,
        noScreenshot: args.noScreenshot,
        avatarBytes,
      });
    } catch (error) {
      if (args.repos.length > 0) {
        throw error;
      }
      const message = error instanceof Error ? error.message : String(error);
      console.error(`GitHub fetch failed (${message}); falling back to offline demo repos for contact sheet.`);
      sourceMode = 'demo';
      inputs = await makeDemoInputs(avatarBytes);
    }
  }

  const outputPath = args.outputPath || path.join(cardsDir, 'contact-sheet.jpg');
  const result = await renderContactSheet(inputs, {
    variant: args.variant,
    outputPath,
    dryRun,
  });

  const prefix = dryRun ? '[DRY_RUN] ' : '';
  console.error(
    `${prefix}Rendered contact sheet (${sourceMode}, ${result.repoCount} repos × ${result.layoutCount} layouts, ${result.width}x${result.height}, ${(result.bytes / 1024).toFixed(1)} KB) -> ${result.filePath}`,
  );

  console.log(
    JSON.stringify(
      {
        mode: sourceMode,
        variant: args.variant,
        repos: inputs.map((r) => r.repoName),
        repoCount: result.repoCount,
        layoutCount: result.layoutCount,
        width: result.width,
        height: result.height,
        bytes: result.bytes,
        written: result.written,
        filePath: result.filePath,
      },
      null,
      2,
    ),
  );
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Contact sheet generation failed: ${message}`);
  process.exitCode = 1;
});
