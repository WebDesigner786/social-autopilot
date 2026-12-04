import { readFileSync } from 'node:fs';
import { z } from 'zod';

/** Committed list of repos that must never be announced again (any workflow, any language). */
export const DEFAULT_SKIP_REPOS_FILE = 'brand/skip-repos.json';

const skipReposFileSchema = z.object({
  note: z.string().optional(),
  repos: z.array(z.string().min(1)),
});

export interface SkipRepoList {
  /** Lower-cased repo names (owner prefix stripped) */
  names: ReadonlySet<string>;
  source: string;
}

function normalize(repo: string): string {
  const trimmed = repo.trim().toLowerCase();
  const slash = trimmed.lastIndexOf('/');
  return slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
}

/**
 * Loads the committed skip list plus optional `SKIP_REPOS` (comma-separated) from env.
 * A missing file means "nothing skipped beyond SKIP_REPOS"; a malformed file throws (fail closed),
 * so a broken config can never silently re-enable a skipped repo.
 */
export function loadSkipRepos(
  options: { file?: string; env?: NodeJS.ProcessEnv } = {},
): SkipRepoList {
  const env = options.env ?? process.env;
  const file = options.file ?? (env.SKIP_REPOS_FILE?.trim() || DEFAULT_SKIP_REPOS_FILE);
  const names = new Set<string>();

  let raw: string | undefined;
  try {
    raw = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  if (raw !== undefined) {
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch (error) {
      throw new Error(`Skip-repos file "${file}" is not valid JSON: ${(error as Error).message}`);
    }
    const parsed = skipReposFileSchema.safeParse(json);
    if (!parsed.success) {
      throw new Error(`Skip-repos file "${file}" must look like {"repos": ["name", ...]}.`);
    }
    for (const r of parsed.data.repos) names.add(normalize(r));
  }

  for (const r of (env.SKIP_REPOS ?? '').split(',')) {
    if (r.trim()) names.add(normalize(r));
  }

  return { names, source: env.SKIP_REPOS?.trim() ? `${file} + SKIP_REPOS` : file };
}

export function isRepoSkipped(list: SkipRepoList, repo: string): boolean {
  return list.names.has(normalize(repo));
}

export function formatSkipLog(where: string, repo: string, list: SkipRepoList): string {
  return `[skip-repos] ${where}: "${repo}" is on the permanent skip list (${list.source}); it will not be planned or announced.`;
}
