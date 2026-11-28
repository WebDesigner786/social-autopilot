import { generateCopy, truncateReadme, type RepoCopyInput } from '../copy.js';
import {
  getGeminiApiKey,
  getGeminiModel,
  getGitHubToken,
  getGitHubUsername,
  loadDotEnv,
} from '../env.js';
import { fetchRepoByName, fetchRepoReadme, resolveLiveUrl } from '../github.js';

function parseRepoArgument(arg: string | undefined, defaultOwner: string): { owner: string; repoName: string } {
  const trimmed = arg?.trim();
  if (!trimmed) {
    throw new Error('Missing repository name. Usage: npm run copy -- <repo-name> (or <owner>/<repo-name>).');
  }

  if (trimmed.includes('/')) {
    const [owner, repoName, ...rest] = trimmed.split('/');
    if (!owner || !repoName || rest.length > 0) {
      throw new Error(`Invalid repository identifier "${trimmed}". Expected <repo-name> or <owner>/<repo-name>.`);
    }
    return { owner, repoName };
  }

  return { owner: defaultOwner, repoName: trimmed };
}

async function main(): Promise<void> {
  loadDotEnv();

  const defaultOwner = getGitHubUsername();
  const githubToken = getGitHubToken();
  const geminiApiKey = getGeminiApiKey();
  const geminiModel = getGeminiModel();

  const { owner, repoName } = parseRepoArgument(process.argv[2], defaultOwner);

  const repo = await fetchRepoByName(owner, repoName, { token: githubToken });
  const readme = await fetchRepoReadme(owner, repo.name, { token: githubToken });
  const homepageUrl = resolveLiveUrl(repo.homepage, readme);

  const input: RepoCopyInput = {
    name: repo.name,
    description: repo.description,
    readme: truncateReadme(readme),
    language: repo.language,
    topics: repo.topics ?? [],
    homepageUrl,
    repoUrl: repo.html_url,
  };

  const result = await generateCopy(input, {
    apiKey: geminiApiKey,
    model: geminiModel,
  });

  if (result.source === 'gemini') {
    console.error(
      `Generated copy for "${repo.full_name}" via Gemini (${result.model}, attempts=${result.attempts}).`,
    );
  } else {
    console.error(
      `Generated copy for "${repo.full_name}" via fallback template (attempts=${result.attempts}): ${result.fallbackReason}`,
    );
  }

  console.log(JSON.stringify(result.copy, null, 2));
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Copy generation failed: ${message}`);
  process.exitCode = 1;
});
