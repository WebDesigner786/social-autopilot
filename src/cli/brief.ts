import { collectProjectBriefInput, getOrGenerateBrief } from '../brief.js';
import {
  getBriefsDir,
  getGeminiApiKey,
  getGeminiModel,
  getGitHubToken,
  getGitHubUsername,
  isDryRun,
  loadDotEnv,
} from '../env.js';
import { redactErrorMessage } from '../redact.js';

interface ParsedBriefCli {
  owner: string;
  repoName: string;
  refresh: boolean;
  includeLiveSite: boolean;
}

function parseBriefCli(argv: readonly string[], defaultOwner: string): ParsedBriefCli {
  let repoArg: string | undefined;
  let refresh = false;
  let includeLiveSite = true;

  for (const token of argv) {
    if (token === '--refresh' || token === '--refresh-brief') {
      refresh = true;
    } else if (token === '--no-live-site') {
      includeLiveSite = false;
    } else if (!token.startsWith('--') && !repoArg) {
      repoArg = token;
    }
  }

  const trimmed = repoArg?.trim();
  if (!trimmed) {
    throw new Error(
      'Missing repository name. Usage: npm run brief -- <repo-name> [--refresh|--refresh-brief] [--no-live-site]',
    );
  }

  if (trimmed.includes('/')) {
    const [owner, repoName, ...rest] = trimmed.split('/');
    if (!owner || !repoName || rest.length > 0) {
      throw new Error(
        `Invalid repository identifier "${trimmed}". Expected <repo-name> or <owner>/<repo-name>.`,
      );
    }
    return { owner, repoName, refresh, includeLiveSite };
  }

  return { owner: defaultOwner, repoName: trimmed, refresh, includeLiveSite };
}

async function main(): Promise<void> {
  loadDotEnv();

  const defaultOwner = getGitHubUsername();
  const githubToken = getGitHubToken();
  const geminiApiKey = getGeminiApiKey();
  const geminiModel = getGeminiModel();
  const briefsDir = getBriefsDir();
  const dryRun = isDryRun();

  const args = parseBriefCli(process.argv.slice(2), defaultOwner);

  const briefInput = await collectProjectBriefInput(args.owner, args.repoName, {
    token: githubToken,
    includeLiveSite: args.includeLiveSite,
  });

  const result = await getOrGenerateBrief(briefInput, {
    apiKey: geminiApiKey,
    model: geminiModel,
    briefsDir,
    forceRefresh: args.refresh,
    dryRun,
  });

  if (result.fromCache) {
    console.error(`Loaded cached project brief for "${result.cached.fullName}" from ${result.cachePath}`);
  } else if (result.cached.source === 'gemini') {
    console.error(
      `Generated project brief for "${result.cached.fullName}" via Gemini (${result.cached.model})` +
        (dryRun ? ' [DRY_RUN: not written to disk]' : ` -> cached at ${result.cachePath}`),
    );
  } else {
    console.error(
      `Generated fallback project brief for "${result.cached.fullName}" (${result.cached.fallbackReason})` +
        (dryRun ? ' [DRY_RUN: not written to disk]' : ` -> cached at ${result.cachePath}`),
    );
  }

  console.log(JSON.stringify(result.cached, null, 2));
}

main().catch((error: unknown) => {
  console.error(`Brief generation failed: ${redactErrorMessage(error)}`);
  process.exitCode = 1;
});
