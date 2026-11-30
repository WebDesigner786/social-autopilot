import {
  getCardsDir,
  getCardsRepo,
  getMediaDir,
  getQueueFilePath,
  getQueueRetentionSafetyDays,
  getStateFilePath,
  isDryRun,
  loadDotEnv,
} from '../env.js';
import {
  DEFAULT_GH_PAGES_BRANCH,
  DEFAULT_MEDIA_RETENTION_DAYS,
  publishMediaToGhPages,
  resolveMediaPublicBaseUrl,
} from '../media-host.js';
import { loadQueue } from '../queue.js';
import { redactErrorMessage } from '../redact.js';
import { loadStateIfExists } from '../state.js';

function parseArgs(argv: readonly string[]): {
  repoName?: string;
  retentionDays?: number;
  branch?: string;
} {
  let repoName: string | undefined;
  let retentionDays: number | undefined;
  let branch: string | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i]!;
    if (tok === '--retention-days') {
      const val = Number(argv[i + 1]);
      if (!Number.isFinite(val) || val < 1) {
        throw new Error('--retention-days must be a positive number.');
      }
      retentionDays = Math.floor(val);
      i += 1;
    } else if (tok === '--branch') {
      branch = argv[i + 1]?.trim();
      i += 1;
    } else if (!tok.startsWith('--') && !repoName) {
      repoName = tok.trim();
    }
  }

  return { repoName, retentionDays, branch };
}

async function main(): Promise<void> {
  loadDotEnv();
  const args = parseArgs(process.argv.slice(2));
  const envRetention = Number(process.env.MEDIA_RETENTION_DAYS);
  const retentionDays =
    args.retentionDays ??
    (Number.isFinite(envRetention) && envRetention >= 1
      ? Math.floor(envRetention)
      : DEFAULT_MEDIA_RETENTION_DAYS);
  const branch = args.branch || process.env.MEDIA_GH_PAGES_BRANCH?.trim() || DEFAULT_GH_PAGES_BRANCH;
  const statePath = getStateFilePath();
  const postedState = (await loadStateIfExists(statePath)) ?? undefined;
  const queue = await loadQueue(getQueueFilePath());
  const publicBaseUrl = resolveMediaPublicBaseUrl({ repoSlug: getCardsRepo() });

  const result = await publishMediaToGhPages({
    repoName: args.repoName,
    cardsSourceDir: getCardsDir(),
    mediaSourceDir: getMediaDir(),
    postedState,
    queueItems: queue.items,
    queueSafetyMarginDays: getQueueRetentionSafetyDays(),
    retentionDays,
    branch,
    publicBaseUrl,
    dryRun: isDryRun(),
  });

  console.log(JSON.stringify(result, null, 2));
}

main().catch((error: unknown) => {
  console.error(`Media publish failed: ${redactErrorMessage(error)}`);
  process.exitCode = 1;
});
