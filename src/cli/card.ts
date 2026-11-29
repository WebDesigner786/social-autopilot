import { collectProjectBriefInput, getOrGenerateBrief } from '../brief.js';
import {
  CARD_LAYOUTS,
  generateProjectCards,
  getLayoutDisplayLabel,
  parseLayoutName,
} from '../card.js';
import { buildFallbackCopy, generateCopy, truncateReadme, type RepoCopyInput } from '../copy.js';
import {
  getBrandAvatarPath,
  getBriefsDir,
  getCardsBranch,
  getCardsDir,
  getCardsRepo,
  getGeminiApiKey,
  getGeminiModel,
  getGitHubToken,
  getGitHubUsername,
  isDryRun,
  loadDotEnv,
} from '../env.js';
import { fetchRepoByName, fetchRepoLogo, fetchRepoReadme, resolveLiveUrl } from '../github.js';

interface ParsedCliArgs {
  owner: string;
  repoName: string;
  layoutOverride?: string;
  titleOverride?: string;
  taglineOverride?: string;
  outputDirOverride?: string;
  noAi: boolean;
  noScreenshot: boolean;
}

function parseCliArgs(argv: readonly string[], defaultOwner: string): ParsedCliArgs {
  let repoArg: string | undefined;
  let layoutOverride: string | undefined;
  let titleOverride: string | undefined;
  let taglineOverride: string | undefined;
  let outputDirOverride: string | undefined;
  let noAi = false;
  let noScreenshot = false;

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token) continue;

    if (token === '--no-ai') {
      noAi = true;
    } else if (token === '--no-screenshot' || token === '--no-screenshots') {
      noScreenshot = true;
    } else if (token === '--layout') {
      layoutOverride = argv[i + 1];
      i += 1;
    } else if (token.startsWith('--layout=')) {
      layoutOverride = token.slice('--layout='.length);
    } else if (token === '--title') {
      titleOverride = argv[i + 1];
      i += 1;
    } else if (token === '--tagline') {
      taglineOverride = argv[i + 1];
      i += 1;
    } else if (token === '--out') {
      outputDirOverride = argv[i + 1];
      i += 1;
    } else if (!token.startsWith('--') && !repoArg) {
      repoArg = token;
    }
  }

  const trimmed = repoArg?.trim();
  if (!trimmed) {
    const validLayouts = CARD_LAYOUTS.map(getLayoutDisplayLabel).join(' | ');
    throw new Error(
      `Missing repository name. Usage: npm run card -- <repo-name> [--layout ${validLayouts}] [--title "..."] [--tagline "..."] [--no-ai] [--no-screenshot]`,
    );
  }

  if (layoutOverride !== undefined) {
    // Validate early so invalid layout names fail before network calls
    parseLayoutName(layoutOverride);
  }

  if (trimmed.includes('/')) {
    const [owner, repoName, ...rest] = trimmed.split('/');
    if (!owner || !repoName || rest.length > 0) {
      throw new Error(`Invalid repository identifier "${trimmed}". Expected <repo-name> or <owner>/<repo-name>.`);
    }
    return {
      owner,
      repoName,
      layoutOverride,
      titleOverride,
      taglineOverride,
      outputDirOverride,
      noAi,
      noScreenshot,
    };
  }

  return {
    owner: defaultOwner,
    repoName: trimmed,
    layoutOverride,
    titleOverride,
    taglineOverride,
    outputDirOverride,
    noAi,
    noScreenshot,
  };
}

async function main(): Promise<void> {
  loadDotEnv();

  const defaultOwner = getGitHubUsername();
  const githubToken = getGitHubToken();
  const geminiApiKey = getGeminiApiKey();
  const geminiModel = getGeminiModel();
  const cardsDir = getCardsDir();
  const briefsDir = getBriefsDir();
  const cardsRepo = getCardsRepo();
  const cardsBranch = getCardsBranch();
  const avatarPath = getBrandAvatarPath();
  const dryRun = isDryRun();

  const args = parseCliArgs(process.argv.slice(2), defaultOwner);

  const repo = await fetchRepoByName(args.owner, args.repoName, { token: githubToken });
  const [readme, logoAsset] = await Promise.all([
    fetchRepoReadme(args.owner, repo.name, { token: githubToken }),
    fetchRepoLogo(args.owner, repo.name, repo.default_branch ?? 'main', { token: githubToken }),
  ]);

  const homepageUrl = resolveLiveUrl(repo.homepage, readme);

  // Best-effort project brief so carousel slides and stat-grid have grounded details
  let projectBrief = undefined;
  try {
    const briefInput = await collectProjectBriefInput(args.owner, repo.name, {
      token: githubToken,
      includeLiveSite: true,
    });
    const briefResult = await getOrGenerateBrief(briefInput, {
      apiKey: args.noAi ? undefined : geminiApiKey,
      model: geminiModel,
      briefsDir,
      dryRun,
    });
    projectBrief = briefResult.cached.brief;
  } catch {
    // Non-fatal: cards derive carousel and stats cleanly from repo metadata
  }

  const copyInput: RepoCopyInput = {
    name: repo.name,
    description: repo.description,
    readme: truncateReadme(readme),
    language: repo.language,
    topics: repo.topics ?? [],
    homepageUrl,
    repoUrl: repo.html_url,
    brief: projectBrief,
  };

  const copy = args.noAi
    ? buildFallbackCopy(copyInput)
    : (await generateCopy(copyInput, { apiKey: geminiApiKey, model: geminiModel })).copy;

  const result = await generateProjectCards(
    {
      repoName: repo.name,
      repoOwner: args.owner,
      cardTitle: args.titleOverride?.trim() || copy.cardTitle,
      cardTagline: args.taglineOverride !== undefined ? args.taglineOverride : copy.cardTagline,
      techStack: copy.techStack,
      language: repo.language,
      homepageUrl,
      repoUrl: repo.html_url,
      logoBytes: logoAsset?.bytes ?? null,
      brief: projectBrief,
      layout: args.layoutOverride,
    },
    {
      outputRootDir: args.outputDirOverride || cardsDir,
      cardsRepo,
      cardsBranch,
      dryRun,
      layout: args.layoutOverride,
      captureScreenshots: !args.noScreenshot,
      allowedOwner: defaultOwner,
      avatarPath,
      fetchAvatarFromGitHub: true,
    },
  );

  const prefix = dryRun ? '[DRY_RUN] ' : '';
  console.error(
    `${prefix}Rendered card set for "${repo.full_name}" (layout=${getLayoutDisplayLabel(result.layout)}, ` +
      `palette=${result.palette.source}:${result.palette.accent}, ` +
      `logo=${result.usedLogo ? logoAsset?.path : `monogram:${result.monogram}`}, ` +
      `screenshots=desktop:${result.screenshots.desktop}/mobile:${result.screenshots.mobile}` +
      `${result.screenshots.fallbackReason ? ` [${result.screenshots.fallbackReason}]` : ''}).`,
  );

  const summarizeAsset = (asset: typeof result.portrait) => ({
    fileName: asset.fileName,
    width: asset.width,
    height: asset.height,
    bytes: asset.bytes,
    quality: asset.quality,
    filePath: asset.filePath,
    publicUrl: asset.publicUrl,
  });

  console.log(
    JSON.stringify(
      {
        repoName: result.repoName,
        layout: getLayoutDisplayLabel(result.layout),
        paletteSource: result.palette.source,
        accent: result.palette.accent,
        usedLogo: result.usedLogo,
        usedAvatar: result.usedAvatar,
        logoPath: logoAsset?.path ?? null,
        monogram: result.monogram,
        screenshots: result.screenshots,
        written: result.written,
        portrait: summarizeAsset(result.portrait),
        landscape: summarizeAsset(result.landscape),
        story: summarizeAsset(result.story),
        carousel: result.carousel.map(summarizeAsset),
      },
      null,
      2,
    ),
  );
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Card generation failed: ${message}`);
  process.exitCode = 1;
});
