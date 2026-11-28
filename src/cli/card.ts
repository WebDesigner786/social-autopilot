import { generateProjectCards } from '../card.js';
import { buildFallbackCopy, generateCopy, truncateReadme, type RepoCopyInput } from '../copy.js';
import {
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
  titleOverride?: string;
  taglineOverride?: string;
  noAi: boolean;
}

function parseCliArgs(argv: readonly string[], defaultOwner: string): ParsedCliArgs {
  let repoArg: string | undefined;
  let titleOverride: string | undefined;
  let taglineOverride: string | undefined;
  let noAi = false;

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token) continue;

    if (token === '--no-ai') {
      noAi = true;
    } else if (token === '--title') {
      titleOverride = argv[i + 1];
      i += 1;
    } else if (token === '--tagline') {
      taglineOverride = argv[i + 1];
      i += 1;
    } else if (!token.startsWith('--') && !repoArg) {
      repoArg = token;
    }
  }

  const trimmed = repoArg?.trim();
  if (!trimmed) {
    throw new Error(
      'Missing repository name. Usage: npm run card -- <repo-name> [--title "..."] [--tagline "..."] [--no-ai]',
    );
  }

  if (trimmed.includes('/')) {
    const [owner, repoName, ...rest] = trimmed.split('/');
    if (!owner || !repoName || rest.length > 0) {
      throw new Error(`Invalid repository identifier "${trimmed}". Expected <repo-name> or <owner>/<repo-name>.`);
    }
    return { owner, repoName, titleOverride, taglineOverride, noAi };
  }

  return { owner: defaultOwner, repoName: trimmed, titleOverride, taglineOverride, noAi };
}

async function main(): Promise<void> {
  loadDotEnv();

  const defaultOwner = getGitHubUsername();
  const githubToken = getGitHubToken();
  const geminiApiKey = getGeminiApiKey();
  const geminiModel = getGeminiModel();
  const cardsDir = getCardsDir();
  const cardsRepo = getCardsRepo();
  const cardsBranch = getCardsBranch();
  const dryRun = isDryRun();

  const args = parseCliArgs(process.argv.slice(2), defaultOwner);

  const repo = await fetchRepoByName(args.owner, args.repoName, { token: githubToken });
  const [readme, logoAsset] = await Promise.all([
    fetchRepoReadme(args.owner, repo.name, { token: githubToken }),
    fetchRepoLogo(args.owner, repo.name, repo.default_branch ?? 'main', { token: githubToken }),
  ]);

  const homepageUrl = resolveLiveUrl(repo.homepage, readme);
  const copyInput: RepoCopyInput = {
    name: repo.name,
    description: repo.description,
    readme: truncateReadme(readme),
    language: repo.language,
    topics: repo.topics ?? [],
    homepageUrl,
    repoUrl: repo.html_url,
  };

  const copy = args.noAi
    ? buildFallbackCopy(copyInput)
    : (await generateCopy(copyInput, { apiKey: geminiApiKey, model: geminiModel })).copy;

  const result = await generateProjectCards(
    {
      repoName: repo.name,
      cardTitle: args.titleOverride?.trim() || copy.cardTitle,
      cardTagline: args.taglineOverride !== undefined ? args.taglineOverride : copy.cardTagline,
      techStack: copy.techStack,
      language: repo.language,
      logoBytes: logoAsset?.bytes ?? null,
    },
    {
      outputRootDir: cardsDir,
      cardsRepo,
      cardsBranch,
      dryRun,
    },
  );

  if (dryRun) {
    console.error(
      `[DRY_RUN] Rendered cards in memory for "${repo.full_name}" (no files written; logo=${result.usedLogo ? logoAsset?.path : `monogram:${result.monogram}`}).`,
    );
  } else {
    console.error(
      `Rendered cards for "${repo.full_name}" (logo=${result.usedLogo ? logoAsset?.path : `monogram:${result.monogram}`}).`,
    );
  }

  console.log(
    JSON.stringify(
      {
        repoName: result.repoName,
        usedLogo: result.usedLogo,
        logoPath: logoAsset?.path ?? null,
        monogram: result.monogram,
        written: result.written,
        portrait: {
          fileName: result.portrait.fileName,
          width: result.portrait.width,
          height: result.portrait.height,
          bytes: result.portrait.bytes,
          quality: result.portrait.quality,
          filePath: result.portrait.filePath,
          publicUrl: result.portrait.publicUrl,
        },
        landscape: {
          fileName: result.landscape.fileName,
          width: result.landscape.width,
          height: result.landscape.height,
          bytes: result.landscape.bytes,
          quality: result.landscape.quality,
          filePath: result.landscape.filePath,
          publicUrl: result.landscape.publicUrl,
        },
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
