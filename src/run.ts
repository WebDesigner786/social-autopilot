import { appendFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { collectProjectBriefInput, getOrGenerateBrief } from './brief.js';
import { generateProjectCards, getLayoutDisplayLabel, sanitizeRepoSlug } from './card.js';
import {
  generateCopy,
  getPrimaryLink,
  truncateReadme,
  X_LINK_PLACEHOLDER,
  type RepoCopyInput,
} from './copy.js';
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
  getMediaDir,
  getMediaPublicBaseUrl,
  getStateFilePath,
  isDryRun,
  loadDotEnv,
} from './env.js';
import {
  detectCandidates,
  fetchRepoByName,
  fetchRepoLogo,
  fetchRepoReadme,
  resolveLiveUrl,
  type FetchLike,
} from './github.js';
import { buildHostedMediaUrl, resolveMediaPublicBaseUrl } from './media-host.js';
import {
  ALL_PLATFORMS,
  PLATFORM_NAMES,
  type PlatformName,
  type PlatformPostPayload,
  type PlatformPublisher,
  type PostMediaFormat,
} from './platforms/index.js';
import {
  buildGitHubActionsRunUrl,
  notifyDraftsReady,
  notifyFailed,
  notifyFormatFallback,
  notifyPublished,
} from './notify.js';
import { redactErrorMessage, redactText } from './redact.js';
import {
  getRetryableRepoEntries,
  isPlatformSucceeded,
  loadState,
  mergePublishResultsIntoState,
  saveState,
  type PlatformFormatStatuses,
  type PlatformStatuses,
} from './state.js';

export const DEFAULT_DRAFTS_FILE = 'drafts.json';
export const MAX_CANDIDATES_PER_RUN = 1;

export type SelectionReason = 'new-candidate' | 'retry-failed-platforms' | 'forced';

const cardAssetMetaSchema = z.object({
  fileName: z.string().min(1),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  bytes: z.number().int().nonnegative(),
  filePath: z.string().min(1),
  publicUrl: z.string().url(),
});

const videoAssetMetaSchema = z.object({
  fileName: z.string().min(1),
  filePath: z.string().min(1),
  publicUrl: z.string().url(),
  bytes: z.number().int().nonnegative().optional(),
  durationSec: z.number().positive().optional(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
});

const draftItemSchema = z.object({
  selectionReason: z.enum(['new-candidate', 'retry-failed-platforms', 'forced']),
  repo: z.object({
    id: z.number().int().positive(),
    name: z.string().min(1),
    fullName: z.string().min(1),
    htmlUrl: z.string().url(),
    description: z.string().nullable(),
    liveUrl: z.string().nullable(),
    primaryLink: z.string().url(),
    language: z.string().nullable(),
    topics: z.array(z.string()),
  }),
  copySource: z.enum(['gemini', 'fallback']),
  copyModel: z.string().min(1),
  copyFallbackReason: z.string().optional(),
  copy: z.object({
    linkedin: z.string().min(1),
    facebook: z.string().min(1),
    facebookRomanUrdu: z.string().min(1).optional(),
    instagram: z.string().min(1),
    instagramRomanUrdu: z.string().min(1).optional(),
    x: z.string().min(1),
    hashtags: z.array(z.string()),
    cardTitle: z.string().min(1),
    cardTagline: z.string().min(1),
    techStack: z.array(z.string()),
  }),
  xResolvedText: z.string().min(1),
  cards: z.object({
    layout: z.string().min(1).optional(),
    usedLogo: z.boolean(),
    logoPath: z.string().nullable(),
    monogram: z.string().min(1),
    written: z.boolean(),
    portrait: cardAssetMetaSchema,
    landscape: cardAssetMetaSchema,
    story: cardAssetMetaSchema.optional(),
    carousel: z.array(cardAssetMetaSchema).optional(),
  }),
  videos: z
    .object({
      vertical: videoAssetMetaSchema.optional(),
      landscape: videoAssetMetaSchema.optional(),
      teaser: videoAssetMetaSchema.optional(),
    })
    .optional(),
  alreadySucceededPlatforms: z.array(z.enum(PLATFORM_NAMES)),
});

export const draftsFileSchema = z.object({
  version: z.literal(1),
  generatedAt: z.string().min(1),
  dryRun: z.boolean(),
  forcedRepo: z.string().nullable(),
  items: z.array(draftItemSchema).max(MAX_CANDIDATES_PER_RUN),
});

export type DraftItem = z.infer<typeof draftItemSchema>;
export type DraftsFile = z.infer<typeof draftsFileSchema>;

export interface PrepareOptions {
  username?: string;
  githubToken?: string;
  geminiApiKey?: string;
  geminiModel?: string;
  statePath: string;
  draftsPath: string;
  cardsDir: string;
  briefsDir?: string;
  mediaDir?: string;
  mediaPublicBaseUrl?: string;
  cardsRepo: string;
  cardsBranch: string;
  dryRun: boolean;
  forcedRepo?: string;
  env?: NodeJS.ProcessEnv;
  platforms?: readonly PlatformPublisher[];
  fetchFn?: FetchLike;
  notifyFetchFn?: FetchLike;
  stepSummaryPath?: string;
  githubOutputPath?: string;
  logger?: (message: string) => void;
}

export interface PrepareResult {
  drafts: DraftsFile;
  hasDraft: boolean;
  summaryMarkdown: string;
}

export interface PlatformExecutionRecord {
  platform: PlatformName;
  action: 'posted' | 'dry-run' | 'already-posted' | 'disabled' | 'failed';
  format?: PostMediaFormat;
  fallbackFrom?: { format: PostMediaFormat; reason: string };
  stateStatus?: string;
  detail: string;
  postUrl?: string;
}

export interface RepoPublishReport {
  repoId: number;
  repoName: string;
  fullName: string;
  results: PlatformExecutionRecord[];
  stateUpdated: boolean;
}

export interface PublishOptions {
  statePath: string;
  draftsPath: string;
  dryRun: boolean;
  env?: NodeJS.ProcessEnv;
  platforms?: readonly PlatformPublisher[];
  notifyFetchFn?: FetchLike;
  stepSummaryPath?: string;
  logger?: (message: string) => void;
}

export interface PublishResult {
  reports: RepoPublishReport[];
  hasFailures: boolean;
  stateUpdated: boolean;
  summaryMarkdown: string;
}

export function resolveXText(templateText: string, primaryLink: string): string {
  return templateText.split(X_LINK_PLACEHOLDER).join(primaryLink);
}

export function parseForcedRepoInput(
  rawRepo: string,
  defaultOwner: string,
): { owner: string; repoName: string } {
  const trimmed = rawRepo.trim();
  if (!trimmed) {
    throw new Error('Forced repo input cannot be empty.');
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

export function formatPrepareStepSummary(drafts: DraftsFile): string {
  const modeBadge = drafts.dryRun ? 'DRY RUN (no cards committed, publish will not post)' : 'LIVE (awaiting production approval)';
  const lines: string[] = [
    '## Social Autopilot — Prepare Summary',
    '',
    `- **Mode:** ${modeBadge}`,
    `- **Generated at:** \`${drafts.generatedAt}\``,
  ];

  if (drafts.forcedRepo) {
    lines.push(`- **Forced repository:** \`${drafts.forcedRepo}\``);
  }

  if (drafts.items.length === 0) {
    lines.push('', 'No new eligible repositories or pending platform retries found. Publish job will be skipped.');
    return `${lines.join('\n')}\n`;
  }

  for (const item of drafts.items) {
    lines.push(
      '',
      `### Candidate: \`${item.repo.fullName}\``,
      '',
      `- **Selection reason:** \`${item.selectionReason}\``,
      `- **Repository:** ${item.repo.htmlUrl}`,
      `- **Live URL:** ${item.repo.liveUrl ?? '_None (using GitHub repository URL)_'}`,
      `- **Primary Link:** ${item.repo.primaryLink}`,
      `- **Copy Source:** \`${item.copySource}\` (\`${item.copyModel}\`)${item.copyFallbackReason ? ` — _${item.copyFallbackReason}_` : ''}`,
      `- **Card Title:** ${item.copy.cardTitle}`,
      `- **Card Tagline:** ${item.copy.cardTagline}`,
      `- **Tech Stack:** ${item.copy.techStack.map((t) => `\`${t}\``).join(', ')}`,
      `- **Hashtags:** ${item.copy.hashtags.join(' ')}`,
    );

    if (item.alreadySucceededPlatforms.length > 0) {
      lines.push(
        `- **Already posted (will skip for idempotency):** ${item.alreadySucceededPlatforms.map((p) => `\`${p}\``).join(', ')}`,
      );
    }

    lines.push(
      '',
      '#### Branded Cards (JPEG)',
      '',
      '| Variant | Dimensions | Size | Public URL |',
      '| --- | --- | --- | --- |',
      `| Portrait (4:5) | ${item.cards.portrait.width}×${item.cards.portrait.height} | ${(item.cards.portrait.bytes / 1024).toFixed(1)} KB | [portrait.jpg](${item.cards.portrait.publicUrl}) |`,
      `| Landscape | ${item.cards.landscape.width}×${item.cards.landscape.height} | ${(item.cards.landscape.bytes / 1024).toFixed(1)} KB | [landscape.jpg](${item.cards.landscape.publicUrl}) |`,
      ...(item.cards.story
        ? [
            `| Story / Cover (9:16) | ${item.cards.story.width}×${item.cards.story.height} | ${(item.cards.story.bytes / 1024).toFixed(1)} KB | [story.jpg](${item.cards.story.publicUrl}) |`,
          ]
        : []),
      ...((item.cards.carousel ?? []).map(
        (slide, idx) =>
          `| Carousel ${idx + 1}/5 | ${slide.width}×${slide.height} | ${(slide.bytes / 1024).toFixed(1)} KB | [${slide.fileName}](${slide.publicUrl}) |`,
      )),
      '',
      `> Layout: \`${item.cards.layout ?? 'auto'}\` · Logo source: ${item.cards.usedLogo ? `repo asset (\`${item.cards.logoPath ?? 'logo'}\`)` : `monogram (\`${item.cards.monogram}\`)`}`,
      '',
      `#### LinkedIn Draft (${item.copy.linkedin.length} chars)`,
      '',
      '```text',
      item.copy.linkedin,
      '```',
      '',
      `#### Facebook Draft — English (${item.copy.facebook.length} chars)`,
      '',
      '```text',
      item.copy.facebook,
      '```',
      ...(item.copy.facebookRomanUrdu
        ? [
            '',
            `#### Facebook Draft — Roman-Urdu (${item.copy.facebookRomanUrdu.length} chars)`,
            '',
            '```text',
            item.copy.facebookRomanUrdu,
            '```',
          ]
        : []),
      '',
      `#### Instagram Draft — English (${item.copy.instagram.length} chars)`,
      '',
      '```text',
      item.copy.instagram,
      '```',
      ...(item.copy.instagramRomanUrdu
        ? [
            '',
            `#### Instagram Draft — Roman-Urdu (${item.copy.instagramRomanUrdu.length} chars)`,
            '',
            '```text',
            item.copy.instagramRomanUrdu,
            '```',
          ]
        : []),
      '',
      `#### X Draft (${item.copy.x.length} chars with placeholder / ${item.xResolvedText.length} chars resolved)`,
      '',
      '```text',
      item.xResolvedText,
      '```',
    );
  }

  return `${lines.join('\n')}\n`;
}

export function formatPublishStepSummary(reports: readonly RepoPublishReport[], dryRun: boolean): string {
  const lines: string[] = [
    '## Social Autopilot — Publish Summary',
    '',
    `- **Mode:** ${dryRun ? 'DRY RUN (no posts sent, state/posted.json unchanged)' : 'LIVE'}`,
  ];

  if (reports.length === 0) {
    lines.push('', 'No draft items to publish.');
    return `${lines.join('\n')}\n`;
  }

  for (const report of reports) {
    lines.push(
      '',
      `### \`${report.fullName}\` (state updated: \`${report.stateUpdated}\`)`,
      '',
      '| Platform | Action | Recorded Status | Detail |',
      '| --- | --- | --- | --- |',
    );

    for (const row of report.results) {
      const linkPart = row.postUrl ? ` ([post](${row.postUrl}))` : '';
      lines.push(
        `| ${row.platform} | \`${row.action}\` | ${row.stateStatus ? `\`${row.stateStatus}\`` : '—'} | ${row.detail}${linkPart} |`,
      );
    }
  }

  return `${lines.join('\n')}\n`;
}

async function appendStepSummary(markdown: string, summaryPath?: string): Promise<void> {
  if (!summaryPath) return;
  await appendFile(summaryPath, `\n${markdown}\n`, 'utf8');
}

async function writeGitHubOutputs(
  outputs: Record<string, string>,
  outputPath?: string,
): Promise<void> {
  if (!outputPath) return;
  const lines = Object.entries(outputs).map(([key, value]) => `${key}=${value}`);
  await appendFile(outputPath, `${lines.join('\n')}\n`, 'utf8');
}

interface SelectedRepoTarget {
  selectionReason: SelectionReason;
  owner: string;
  repoName: string;
  defaultBranch?: string;
}

export async function runPrepare(options: PrepareOptions): Promise<PrepareResult> {
  const env = options.env ?? process.env;
  const log = options.logger ?? ((msg: string) => console.error(msg));
  const platforms = options.platforms ?? ALL_PLATFORMS;
  const username = options.username?.trim() || getGitHubUsername(env);

  // Refuse to run if state/posted.json does not exist yet.
  const postedState = await loadState(options.statePath);

  const enabledPlatformNames = platforms
    .filter((platform) => platform.isEnabled(env))
    .map((platform) => platform.name);

  let target: SelectedRepoTarget | null = null;
  const forcedRepo = options.forcedRepo?.trim() || null;

  if (forcedRepo) {
    const parsed = parseForcedRepoInput(forcedRepo, username);
    target = {
      selectionReason: 'forced',
      owner: parsed.owner,
      repoName: parsed.repoName,
    };
  } else {
    const retryable = getRetryableRepoEntries(postedState, enabledPlatformNames);
    const firstRetry = retryable[0];
    if (firstRetry) {
      log(
        `Found partially-failed repo "${firstRetry.record.name}" needing retry for: ${firstRetry.failedPlatforms.join(', ')}.`,
      );
      target = {
        selectionReason: 'retry-failed-platforms',
        owner: username,
        repoName: firstRetry.record.name,
      };
    } else {
      const candidates = await detectCandidates({
        username,
        token: options.githubToken,
        postedState,
        fetchFn: options.fetchFn,
      });
      const firstCandidate = candidates[0];
      if (firstCandidate) {
        const [owner, repoName] = firstCandidate.fullName.split('/');
        target = {
          selectionReason: 'new-candidate',
          owner: owner || username,
          repoName: repoName || firstCandidate.name,
        };
      }
    }
  }

  const items: DraftItem[] = [];

  if (target) {
    const repo = await fetchRepoByName(target.owner, target.repoName, {
      token: options.githubToken,
      fetchFn: options.fetchFn,
    });
    const [readme, logoAsset] = await Promise.all([
      fetchRepoReadme(target.owner, repo.name, {
        token: options.githubToken,
        fetchFn: options.fetchFn,
      }),
      fetchRepoLogo(target.owner, repo.name, repo.default_branch ?? 'main', {
        token: options.githubToken,
        fetchFn: options.fetchFn,
      }),
    ]);

    const liveUrl = resolveLiveUrl(repo.homepage, readme);

    // Load or generate cached project brief so downstream copy/cards/scripts reuse it without re-calling Gemini.
    let projectBrief = undefined;
    try {
      const briefInput = await collectProjectBriefInput(target.owner, repo.name, {
        token: options.githubToken,
        fetchFn: options.fetchFn,
        includeLiveSite: !options.fetchFn,
      });
      const briefResult = await getOrGenerateBrief(briefInput, {
        apiKey: options.geminiApiKey,
        model: options.geminiModel,
        briefsDir: options.briefsDir ?? getBriefsDir(env),
        dryRun: options.dryRun,
        fetchFn: options.fetchFn,
      });
      projectBrief = briefResult.cached.brief;
    } catch {
      // Non-fatal: copy generation can still proceed from raw repo metadata + README
    }

    const copyInput: RepoCopyInput = {
      name: repo.name,
      description: repo.description,
      readme: truncateReadme(readme),
      language: repo.language,
      topics: repo.topics ?? [],
      homepageUrl: liveUrl,
      repoUrl: repo.html_url,
      brief: projectBrief,
    };

    const copyResult = await generateCopy(copyInput, {
      apiKey: options.geminiApiKey,
      model: options.geminiModel,
      fetchFn: options.fetchFn,
    });

    const cardsResult = await generateProjectCards(
      {
        repoName: repo.name,
        repoOwner: target.owner,
        cardTitle: copyResult.copy.cardTitle,
        cardTagline: copyResult.copy.cardTagline,
        techStack: copyResult.copy.techStack,
        language: repo.language,
        homepageUrl: liveUrl,
        repoUrl: repo.html_url,
        logoBytes: logoAsset?.bytes ?? null,
        brief: projectBrief,
      },
      {
        outputRootDir: options.cardsDir,
        cardsRepo: options.cardsRepo,
        cardsBranch: options.cardsBranch,
        dryRun: options.dryRun,
        captureScreenshots: !options.fetchFn,
        allowedOwner: username,
        avatarPath: getBrandAvatarPath(env),
        fetchAvatarFromGitHub: !options.fetchFn,
      },
    );

    const primaryLink = getPrimaryLink({ homepageUrl: liveUrl, repoUrl: repo.html_url });
    const existingRecord = postedState[String(repo.id)];
    const alreadySucceededPlatforms = PLATFORM_NAMES.filter((platform) =>
      isPlatformSucceeded(existingRecord, platform),
    );

    // Resolve GitHub Pages public base URL when MEDIA_PUBLIC_BASE_URL or gh-pages hosting is active
    const useGhPagesUrls = Boolean(
      options.mediaPublicBaseUrl?.trim() ||
        getMediaPublicBaseUrl(env) ||
        env.MEDIA_HOST?.trim().toLowerCase() === 'gh-pages',
    );
    const hostedBaseUrl = useGhPagesUrls
      ? resolveMediaPublicBaseUrl({
          publicBaseUrl: options.mediaPublicBaseUrl,
          repoSlug: options.cardsRepo,
          env,
        })
      : null;

    const resolveCardUrl = (fileName: string, fallbackUrl: string) =>
      hostedBaseUrl ? buildHostedMediaUrl(hostedBaseUrl, 'cards', repo.name, fileName) : fallbackUrl;

    // Auto-discover rendered videos under media/<repo>/ (if generated via npm run video)
    const slug = sanitizeRepoSlug(repo.name);
    const mediaRoot = path.resolve(options.mediaDir ?? getMediaDir(env));
    const repoMediaDir = path.join(mediaRoot, slug);
    const videoBaseUrl =
      hostedBaseUrl ??
      resolveMediaPublicBaseUrl({ repoSlug: options.cardsRepo, env });

    const discoverVideo = async (
      fileName: 'vertical.mp4' | 'landscape.mp4' | 'teaser-15s.mp4',
      defaultWidth: number,
      defaultHeight: number,
    ) => {
      const fullPath = path.join(repoMediaDir, fileName);
      try {
        const info = await stat(fullPath);
        if (info.isFile() && info.size > 0) {
          return {
            fileName,
            filePath: fullPath,
            publicUrl: buildHostedMediaUrl(videoBaseUrl, 'media', repo.name, fileName),
            bytes: info.size,
            width: defaultWidth,
            height: defaultHeight,
          };
        }
      } catch {
        // Video not rendered yet
      }
      return undefined;
    };

    const [verticalVid, landscapeVid, teaserVid] = await Promise.all([
      discoverVideo('vertical.mp4', 1080, 1920),
      discoverVideo('landscape.mp4', 1920, 1080),
      discoverVideo('teaser-15s.mp4', 1080, 1920),
    ]);
    const discoveredVideos =
      verticalVid || landscapeVid || teaserVid
        ? {
            ...(verticalVid ? { vertical: verticalVid } : {}),
            ...(landscapeVid ? { landscape: landscapeVid } : {}),
            ...(teaserVid ? { teaser: teaserVid } : {}),
          }
        : undefined;

    items.push({
      selectionReason: target.selectionReason,
      repo: {
        id: repo.id,
        name: repo.name,
        fullName: repo.full_name,
        htmlUrl: repo.html_url,
        description: repo.description?.trim() || null,
        liveUrl,
        primaryLink,
        language: repo.language,
        topics: [...(repo.topics ?? [])],
      },
      copySource: copyResult.source,
      copyModel: copyResult.model,
      copyFallbackReason: copyResult.fallbackReason
        ? redactText(copyResult.fallbackReason, env, [options.geminiApiKey])
        : undefined,
      copy: copyResult.copy,
      xResolvedText: resolveXText(copyResult.copy.x, primaryLink),
      cards: {
        layout: getLayoutDisplayLabel(cardsResult.layout),
        usedLogo: cardsResult.usedLogo,
        logoPath: logoAsset?.path ?? null,
        monogram: cardsResult.monogram,
        written: cardsResult.written,
        portrait: {
          fileName: cardsResult.portrait.fileName,
          width: cardsResult.portrait.width,
          height: cardsResult.portrait.height,
          bytes: cardsResult.portrait.bytes,
          filePath: cardsResult.portrait.filePath,
          publicUrl: resolveCardUrl(cardsResult.portrait.fileName, cardsResult.portrait.publicUrl),
        },
        landscape: {
          fileName: cardsResult.landscape.fileName,
          width: cardsResult.landscape.width,
          height: cardsResult.landscape.height,
          bytes: cardsResult.landscape.bytes,
          filePath: cardsResult.landscape.filePath,
          publicUrl: resolveCardUrl(cardsResult.landscape.fileName, cardsResult.landscape.publicUrl),
        },
        story: {
          fileName: cardsResult.story.fileName,
          width: cardsResult.story.width,
          height: cardsResult.story.height,
          bytes: cardsResult.story.bytes,
          filePath: cardsResult.story.filePath,
          publicUrl: resolveCardUrl(cardsResult.story.fileName, cardsResult.story.publicUrl),
        },
        carousel: cardsResult.carousel.map((slide) => ({
          fileName: slide.fileName,
          width: slide.width,
          height: slide.height,
          bytes: slide.bytes,
          filePath: slide.filePath,
          publicUrl: resolveCardUrl(slide.fileName, slide.publicUrl),
        })),
      },
      ...(discoveredVideos ? { videos: discoveredVideos } : {}),
      alreadySucceededPlatforms,
    });
  }

  const drafts: DraftsFile = {
    version: 1,
    generatedAt: new Date().toISOString(),
    dryRun: options.dryRun,
    forcedRepo,
    items,
  };

  await mkdir(path.dirname(path.resolve(options.draftsPath)), { recursive: true });
  await writeFile(options.draftsPath, `${JSON.stringify(drafts, null, 2)}\n`, 'utf8');

  const summaryMarkdown = formatPrepareStepSummary(drafts);
  await appendStepSummary(summaryMarkdown, options.stepSummaryPath);
  await writeGitHubOutputs(
    {
      has_draft: items.length > 0 ? 'true' : 'false',
      repo_name: items[0]?.repo.name ?? '',
    },
    options.githubOutputPath,
  );

  const firstItem = items[0];
  if (firstItem) {
    await notifyDraftsReady(
      {
        repoFullName: firstItem.repo.fullName,
        cardTitle: firstItem.copy.cardTitle,
        cardTagline: firstItem.copy.cardTagline,
        previewText: firstItem.xResolvedText,
        portraitUrl: firstItem.cards.portrait.publicUrl,
        landscapeUrl: firstItem.cards.landscape.publicUrl,
        runUrl: buildGitHubActionsRunUrl(env),
        dryRun: options.dryRun,
      },
      { env, fetchFn: options.notifyFetchFn, logger: log },
    );
  }

  log(
    items.length > 0
      ? `Prepared draft for "${items[0]!.repo.fullName}" (dryRun=${options.dryRun}, written to ${options.draftsPath}).`
      : `No candidates to prepare (dryRun=${options.dryRun}, empty drafts written to ${options.draftsPath}).`,
  );

  return {
    drafts,
    hasDraft: items.length > 0,
    summaryMarkdown,
  };
}

function buildPayloadForPlatform(
  item: DraftItem,
  platform: PlatformName,
  onFallback?: PlatformPostPayload['onFallback'],
): PlatformPostPayload {
  const { copy } = item;
  const textByPlatform: Record<PlatformName, string> = {
    linkedin: copy.linkedin,
    facebook: copy.facebook,
    instagram: copy.instagram,
    x: item.xResolvedText,
    youtube: copy.facebook,
  };

  return {
    repoId: item.repo.id,
    repoName: item.repo.name,
    fullName: item.repo.fullName,
    repoUrl: item.repo.htmlUrl,
    liveUrl: item.repo.liveUrl,
    primaryLink: item.repo.primaryLink,
    text: textByPlatform[platform],
    hashtags: copy.hashtags,
    cardTitle: copy.cardTitle,
    cardTagline: copy.cardTagline,
    portraitImagePath: item.cards.portrait.filePath,
    portraitImageUrl: item.cards.portrait.publicUrl,
    landscapeImagePath: item.cards.landscape.filePath,
    landscapeImageUrl: item.cards.landscape.publicUrl,
    carouselSlides: item.cards.carousel?.map((slide, idx) => ({
      filePath: slide.filePath,
      publicUrl: slide.publicUrl,
      altText: `${copy.cardTitle} — Slide ${idx + 1}`,
    })),
    verticalVideo: item.videos?.vertical
      ? {
          filePath: item.videos.vertical.filePath,
          publicUrl: item.videos.vertical.publicUrl,
          bytes: item.videos.vertical.bytes,
          durationSec: item.videos.vertical.durationSec,
          width: item.videos.vertical.width,
          height: item.videos.vertical.height,
        }
      : undefined,
    landscapeVideo: item.videos?.landscape
      ? {
          filePath: item.videos.landscape.filePath,
          publicUrl: item.videos.landscape.publicUrl,
          bytes: item.videos.landscape.bytes,
          durationSec: item.videos.landscape.durationSec,
          width: item.videos.landscape.width,
          height: item.videos.landscape.height,
        }
      : undefined,
    onFallback,
  };
}

function formatPlatformFailureReason(error: unknown, env: NodeJS.ProcessEnv): string {
  const raw = redactErrorMessage(error, env);
  const cleaned = raw.replace(/\s+/g, ' ').trim() || 'unknown error';
  return `failed: ${cleaned.slice(0, 240)}`;
}

export async function runPublish(options: PublishOptions): Promise<PublishResult> {
  const env = options.env ?? process.env;
  const log = options.logger ?? ((msg: string) => console.log(msg));
  const platforms = options.platforms ?? ALL_PLATFORMS;

  let rawDrafts: string;
  try {
    rawDrafts = await readFile(options.draftsPath, 'utf8');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Could not read drafts artifact at "${options.draftsPath}": ${message}`);
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawDrafts);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid JSON in drafts artifact "${options.draftsPath}": ${message}`);
  }

  const parsedDrafts = draftsFileSchema.safeParse(parsedJson);
  if (!parsedDrafts.success) {
    const issues = parsedDrafts.error.issues
      .map((issue) => `${issue.path.join('.') || 'root'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Drafts artifact "${options.draftsPath}" failed validation: ${issues}`);
  }

  // Refuse to publish if state/posted.json does not exist yet.
  let postedState = await loadState(options.statePath);
  const reports: RepoPublishReport[] = [];
  let hasFailures = false;
  let anyStateUpdated = false;

  for (const item of parsedDrafts.data.items) {
    const existingRecord = postedState[String(item.repo.id)];
    const results: PlatformExecutionRecord[] = [];
    const attemptedStatuses: PlatformStatuses = {};
    const attemptedFormats: PlatformFormatStatuses = {};
    const runUrl = buildGitHubActionsRunUrl(env);

    for (const publisher of platforms) {
      if (!publisher.isEnabled(env)) {
        results.push({
          platform: publisher.name,
          action: 'disabled',
          detail: `${publisher.envFlag} is not set to "true"`,
        });
        continue;
      }

      if (isPlatformSucceeded(existingRecord, publisher.name)) {
        log(
          `[IDEMPOTENT][${publisher.name}] Skipping "${item.repo.fullName}" — already marked "ok" in state.`,
        );
        results.push({
          platform: publisher.name,
          action: 'already-posted',
          stateStatus: 'ok',
          detail: 'already recorded as ok in state/posted.json',
        });
        continue;
      }

      const payload = buildPayloadForPlatform(item, publisher.name, async (fallbackEvent) => {
        if (!options.dryRun) {
          await notifyFormatFallback(
            {
              repoFullName: item.repo.fullName,
              platform: fallbackEvent.platform,
              fromFormat: fallbackEvent.fromFormat,
              toFormat: fallbackEvent.toFormat,
              reason: fallbackEvent.reason,
              runUrl,
            },
            { env, fetchFn: options.notifyFetchFn, logger: log },
          );
        }
      });
      try {
        const outcome = await publisher.publish(payload, {
          dryRun: options.dryRun,
          env,
          logger: log,
        });

        if (outcome.status === 'skipped') {
          results.push({
            platform: publisher.name,
            action: 'disabled',
            detail: outcome.reason,
          });
        } else if (options.dryRun || outcome.dryRun) {
          results.push({
            platform: publisher.name,
            action: 'dry-run',
            format: outcome.format,
            detail: outcome.detail,
          });
        } else {
          attemptedStatuses[publisher.name] = 'ok';
          const publishedFormat: PostMediaFormat = outcome.format ?? 'image';
          const formatRecord: Partial<Record<PostMediaFormat, string>> = {
            [publishedFormat]: 'ok',
          };
          if (outcome.fallbackFrom) {
            formatRecord[outcome.fallbackFrom.format] = `failed: ${redactText(
              outcome.fallbackFrom.reason,
              env,
            ).slice(0, 200)}`;
          }
          attemptedFormats[publisher.name] = formatRecord;
          results.push({
            platform: publisher.name,
            action: 'posted',
            format: publishedFormat,
            fallbackFrom: outcome.fallbackFrom,
            stateStatus: 'ok',
            detail: outcome.fallbackFrom
              ? `${outcome.detail} (fallback from ${outcome.fallbackFrom.format})`
              : outcome.detail,
            postUrl: outcome.postUrl,
          });
        }
      } catch (error) {
        const failureStatus = formatPlatformFailureReason(error, env);
        hasFailures = true;
        if (!options.dryRun) {
          attemptedStatuses[publisher.name] = failureStatus;
          const failedFormat: PostMediaFormat =
            payload.verticalVideo || payload.landscapeVideo
              ? 'video'
              : payload.carouselSlides && payload.carouselSlides.length >= 2
                ? 'carousel'
                : 'image';
          attemptedFormats[publisher.name] = { [failedFormat]: failureStatus };
        }
        log(`[ERROR][${publisher.name}] Failed for "${item.repo.fullName}": ${failureStatus}`);
        results.push({
          platform: publisher.name,
          action: 'failed',
          stateStatus: options.dryRun ? undefined : failureStatus,
          detail: failureStatus,
        });
      }
    }

    const attemptedCount = Object.keys(attemptedStatuses).length;
    const hasNewLiveSuccess = Object.values(attemptedStatuses).some((status) => status === 'ok');
    const alreadyHasLiveSuccess = Object.values(existingRecord?.platforms ?? {}).some(
      (status) => status === 'ok',
    );
    const shouldPersistState =
      !options.dryRun && attemptedCount > 0 && (hasNewLiveSuccess || alreadyHasLiveSuccess);
    let itemStateUpdated = false;

    if (shouldPersistState) {
      postedState = mergePublishResultsIntoState(
        postedState,
        item.repo.id,
        item.repo.name,
        attemptedStatuses,
        new Date().toISOString(),
        env,
        attemptedFormats,
      );
      await saveState(options.statePath, postedState);
      itemStateUpdated = true;
      anyStateUpdated = true;
    } else {
      for (const row of results) {
        if (row.action !== 'already-posted') {
          row.stateStatus = undefined;
        }
      }
      if (!options.dryRun) {
        log(
          attemptedCount === 0
            ? `All platforms were skipped (disabled or dry-run) for "${item.repo.fullName}"; leaving state/posted.json unchanged so it will be picked up again later.`
            : `No enabled platform returned "ok" for "${item.repo.fullName}"; leaving state/posted.json unchanged so it will be picked up again later.`,
        );
      }
    }

    const report: RepoPublishReport = {
      repoId: item.repo.id,
      repoName: item.repo.name,
      fullName: item.repo.fullName,
      results,
      stateUpdated: itemStateUpdated,
    };
    reports.push(report);

    await notifyPublished(
      {
        repoFullName: report.fullName,
        dryRun: options.dryRun,
        results: report.results.map((row) => ({
          platform: row.platform,
          action: row.action,
          detail: row.detail,
          postUrl: row.postUrl,
        })),
        runUrl,
      },
      { env, fetchFn: options.notifyFetchFn, logger: log },
    );

    const failedRows = report.results.filter((row) => row.action === 'failed');
    if (failedRows.length > 0) {
      await notifyFailed(
        {
          workflow: env.GITHUB_WORKFLOW?.trim() || 'Announce New Repos',
          job: env.GITHUB_JOB?.trim() || 'publish',
          reason: failedRows.map((row) => `${row.platform}: ${row.detail}`).join('; '),
          runUrl,
        },
        { env, fetchFn: options.notifyFetchFn, logger: log },
      );
    }
  }

  const summaryMarkdown = formatPublishStepSummary(reports, options.dryRun);
  await appendStepSummary(summaryMarkdown, options.stepSummaryPath);

  return {
    reports,
    hasFailures,
    stateUpdated: anyStateUpdated,
    summaryMarkdown,
  };
}

interface ParsedRunCli {
  command: 'prepare' | 'publish';
  draftsPath: string;
  forcedRepo?: string;
}

function parseRunCli(argv: readonly string[]): ParsedRunCli {
  const command = argv[0];
  if (command !== 'prepare' && command !== 'publish') {
    throw new Error(
      'Usage: tsx src/run.ts <prepare|publish> [--drafts drafts.json] [--repo <repo-name>]',
    );
  }

  let draftsPath = DEFAULT_DRAFTS_FILE;
  let forcedRepo: string | undefined;

  for (let i = 1; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--drafts' && argv[i + 1]) {
      draftsPath = argv[i + 1]!;
      i += 1;
    } else if (token === '--repo' && argv[i + 1]) {
      forcedRepo = argv[i + 1]!;
      i += 1;
    }
  }

  return { command, draftsPath, forcedRepo };
}

async function main(): Promise<void> {
  loadDotEnv();

  const cli = parseRunCli(process.argv.slice(2));
  const dryRun = isDryRun();
  const statePath = getStateFilePath();
  const stepSummaryPath = process.env.GITHUB_STEP_SUMMARY?.trim() || undefined;
  const githubOutputPath = process.env.GITHUB_OUTPUT?.trim() || undefined;

  if (cli.command === 'prepare') {
    const forcedRepo = cli.forcedRepo ?? (process.env.FORCE_REPO?.trim() || undefined);
    const result = await runPrepare({
      username: getGitHubUsername(),
      githubToken: getGitHubToken(),
      geminiApiKey: getGeminiApiKey(),
      geminiModel: getGeminiModel(),
      statePath,
      draftsPath: cli.draftsPath,
      cardsDir: getCardsDir(),
      briefsDir: getBriefsDir(),
      mediaDir: getMediaDir(),
      mediaPublicBaseUrl: getMediaPublicBaseUrl(),
      cardsRepo: getCardsRepo(),
      cardsBranch: getCardsBranch(),
      dryRun,
      forcedRepo,
      stepSummaryPath,
      githubOutputPath,
    });
    console.log(JSON.stringify(result.drafts, null, 2));
    return;
  }

  const result = await runPublish({
    statePath,
    draftsPath: cli.draftsPath,
    dryRun,
    stepSummaryPath,
  });

  console.log(JSON.stringify(result.reports, null, 2));
  if (result.hasFailures) {
    console.error('One or more platforms failed during publish. Per-platform state has been recorded for retry.');
    process.exitCode = 1;
  }
}

function isDirectCliRun(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return path.resolve(entry) === path.resolve(fileURLToPath(import.meta.url));
}

if (isDirectCliRun()) {
  main().catch((error: unknown) => {
    const message = redactErrorMessage(error);
    console.error(`Pipeline failed: ${message}`);
    process.exitCode = 1;
  });
}
