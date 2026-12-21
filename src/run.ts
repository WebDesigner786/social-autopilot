import { factsFromBrief, filterSupportedHashtags, findUnsupportedClaims, formatClaimHits, hasDetectedLicense, stripUnsupportedInlineHashtags } from './claim-guard.js';
import { getProductName } from './product-names.js';
import { NOT_RENDERED_MARKER, versionHostedMediaUrls } from './media-version.js';
import { formatSkipLog, isRepoSkipped, loadSkipRepos, type SkipRepoList } from './skip-repos.js';
import { buildFinalCaptionPreview, type FinalCaptionPreview } from './final-caption.js';
import { checkStatePushLock, type StatePushLock } from './state-commit.js';
import { withPlatformDuplicateGuard } from './platform-duplicate.js';
import { backlogCandidates, backlogGate, isBacklogEnabled, isBacklogFramed, loadBacklogList } from './backlog.js';
import {
  collectPayloadMediaUrls,
  formatMediaNotReadyError,
  URL_FETCHING_PLATFORMS,
  waitForMediaUrls,
  type WaitForMediaOptions,
} from './media-ready.js';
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
  getAlignModel,
  getAlignPython,
  getCardsBranch,
  getCardsDir,
  getCardsRepo,
  getFfmpegPath,
  getGeminiApiKey,
  getGeminiFallbackModel,
  getGeminiModel,
  getGeminiTtsModel,
  getGeminiTtsVoice,
  getGitHubToken,
  getGitHubUsername,
  getLangPlanEnv,
  getMaxGeminiTtsCallsPerRun,
  getMaxPostsPerPlatformPerDayEnv,
  getMaxTtsCallsPerRun,
  getMediaDir,
  getMediaPublicBaseUrl,
  getPiperBin,
  getPiperModelPath,
  getPiperModelPathEn,
  getPiperModelPathUr,
  getPostingTimeZoneEnv,
  getPostingWindowLocalEnv,
  getPronunciationPath,
  getQueueFilePath,
  getSecondWaveDelayHoursEnv,
  getSecondWavePlatformsEnv,
  getStateFilePath,
  isAutopilotEnabled,
  getUrduCaptionScriptMode,
  getVideoAvatarClip,
  getVideoMusicTrack,
  getVoiceName,
  getVoicePitch,
  getVoiceProviderEnEnv,
  getVoiceProviderEnv,
  getVoiceProviderUrEnv,
  getVoiceRate,
  isDryRun,
  isForceTemplateVideo,
  isForceVoice,
  isRenderVideosEnabled,
  loadDotEnv,
  getMediaReadyTimeoutSeconds,
} from './env.js';
import {
  detectCandidates,
  fetchRepoByName,
  fetchRepoLogo,
  fetchRepoReadme,
  evaluateRepoEligibility,
  resolveLiveUrl,
  type FetchLike,
} from './github.js';
import { formatSkipReport, skipDigestLine, type SkippedRepo } from './skip-report.js';
import {
  addHoursIso,
  DEFAULT_SECOND_WAVE_PLATFORMS,
  parseLangPlan,
  parseSecondWaveDelayHours,
  resolveRunLanguagePlan,
  VARIANT_LANGS,
  type VariantLang,
} from './lang-plan.js';
import { buildHostedMediaUrl, resolveMediaPublicBaseUrl } from './media-host.js';
import {
  buildGitHubActionsRunUrl,
  notifyDraftsReady,
  notifyDuplicateCaptionBlocked,
  notifyFailed,
  notifyFormatFallback,
  notifyPlanBApproved,
  notifyPublished,
  sendTelegramMessage,
  notifyVariantFallback,
  type VariantScheduleSummary,
  type DraftLinksSummary,
} from './notify.js';
import {
  ALL_PLATFORMS,
  PLATFORM_NAMES,
  POST_MEDIA_FORMATS,
  type PlatformName,
  type PlatformPostPayload,
  type PlatformPublisher,
  type PostMediaFormat,
} from './platforms/index.js';
import {
  buildScheduledQueueItems,
  loadQueue,
  saveQueue,
  type NewQueueItemSeed,
  type QueueFile,
  type QueueItem,
} from './queue.js';
import { redactErrorMessage, redactText } from './redact.js';
import { formatInstructionHits, withInstructionCaptionGuard } from './caption-guard.js';
import {
  alertsPathFor,
  claimDailyAlert,
  defaultLiveUrlChecker,
  formatLiveUrlNotLoadingMessage,
  loadAlerts,
  saveAlerts,
  type LiveUrlChecker,
  type LiveUrlResult,
} from './live-url.js';
import { SCRIPT_SOURCES, type ScriptSource } from './script.js';
import {
  applyCaseStudyFailSafe,
  applyLinkStrategy,
  checkCaseStudyUrl,
  extractUrls,
  formatCaseStudyDroppedMessage,
  LINK_KINDS,
  loadLinkStrategy,
  resolveProjectLinks,
  type CaseStudyChecker,
  type LinkOverrides,
  type ProjectLinks,
} from './link-strategy.js';
import { buildFeedProjectDraft, type FeedProjectDraft } from './project-feed.js';
import {
  DEFAULT_POSTING_TIMEZONE,
  formatLocalDateTime,
  getLocalDateTimeParts,
  parseMaxPostsPerPlatformPerDay,
  parsePostingWindow,
  scheduleDueTimesWithDailyCap,
  validateTimeZone,
  type ExistingScheduledSlot,
} from './schedule.js';
import {
  buildDistinctSecondWaveCaption,
  enforceCaptionSimilarityGuard,
} from './similarity.js';
import {
  formatVariantKey,
  getDueSecondWaveRepoEntries,
  getRetryableRepoEntries,
  isPlatformSucceeded,
  isPlatformVariantSucceeded,
  loadState,
  mergePublishResultsIntoState,
  saveState,
  type DueSecondWaveEntry,
  type FormatStatusMap,
  type PlatformFormatStatuses,
  type PlatformStatuses,
  type PostedState,
  type QueuedVariantPost,
} from './state.js';
import {
  discoverVariantVideos,
  renderLanguageVariants,
  resolvePlatformCaptionForLang,
  type RenderLanguageVariantsOptions,
} from './variants.js';
import {
  formatVoiceStartupCheck,
  inspectEffectiveVoiceSettings,
  normalizeVoiceProviderMode,
  TtsCallBudget,
  type CommandRunner,
  type TtsProvider,
} from './voice.js';

export const DEFAULT_DRAFTS_FILE = 'drafts.json';
export const MAX_CANDIDATES_PER_RUN = 1;

export type SelectionReason =
  | 'new-candidate'
  | 'retry-failed-platforms'
  | 'second-wave'
  | 'forced'
  | 'backlog';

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

const variantVideoSetSchema = z.object({
  vertical: videoAssetMetaSchema.optional(),
  landscape: videoAssetMetaSchema.optional(),
  teaser: videoAssetMetaSchema.optional(),
});

const variantDraftMetaSchema = z.object({
  lang: z.enum(VARIANT_LANGS),
  status: z.enum(['ready', 'fallback', 'failed', 'cards-only']),
  scriptSource: z.enum(SCRIPT_SOURCES).optional(),
  scriptFallbackReason: z.string().optional(),
  captionScriptMode: z.enum(['english', 'urdu-script', 'roman-ur', 'roman-ur-fallback']).optional(),
  captionFallbackReason: z.string().optional(),
  voiceProvider: z.string().optional(),
  voiceName: z.string().optional(),
  voiceCacheHit: z.boolean().optional(),
  captionTextPath: z.string().optional(),
  fallbackToLang: z.enum(VARIANT_LANGS).optional(),
  fallbackToCarousel: z.boolean().optional(),
  error: z.string().optional(),
  videos: variantVideoSetSchema.optional(),
});

const draftLanguagePlanSchema = z.object({
  secondWaveDelayHours: z.number().positive(),
  postingWindowLocal: z.string().min(1).optional(),
  timeZone: z.string().min(1).optional(),
  maxPostsPerPlatformPerDay: z.number().int().min(1).optional(),
  activeAssignments: z.array(
    z.object({
      platform: z.enum(PLATFORM_NAMES),
      lang: z.enum(VARIANT_LANGS),
      wave: z.number().int().min(1),
      scheduledFor: z.literal('now'),
      source: z.enum(['wave-1', 'retry', 'second-wave']),
      coverImageUrl: z.string().optional(),
    }),
  ),
  queuedWave2: z.array(
    z.object({
      platform: z.enum(PLATFORM_NAMES),
      lang: z.enum(VARIANT_LANGS),
      wave: z.number().int().min(1),
      notBefore: z.string().min(1),
      delayHours: z.number().positive(),
      format: z.enum(POST_MEDIA_FORMATS).optional(),
      hook: z.string().optional(),
      caption: z.string().optional(),
      coverImageUrl: z.string().optional(),
    }),
  ),
  variants: z.object({
    en: variantDraftMetaSchema.optional(),
    ur: variantDraftMetaSchema.optional(),
  }),
});

const linkOrderSchema = z.array(z.enum(LINK_KINDS)).min(1).max(2);
const projectLinksSchema = z.object({
  slug: z.string().min(1),
  caseStudyUrl: z.string().url(),
  liveUrl: z.string().optional(),
  sourceUrl: z.string().url(),
  repoUrl: z.string().url(),
  order: z.object({ linkedin: linkOrderSchema, facebook: linkOrderSchema }),
  utmMedium: z.string().min(1),
  caseStudyStatus: z
    .object({
      checkedAt: z.string(),
      ok: z.boolean(),
      status: z.number().optional(),
      detail: z.string().optional(),
      /** The feed page is published after approval (so a 404 now is expected for a new project). */
      willPublishFeed: z.boolean(),
    })
    .optional(),
});
const feedMediaSetSchema = z.object({
  vertical: z.string().optional(),
  landscape: z.string().optional(),
  teaser: z.string().optional(),
});
const feedProjectDraftSchema = z.object({
  displayName: z.string().min(1),
  tagline: z.string().min(1),
  summary: z.string().min(1),
  features: z.array(z.string()),
  stack: z.array(z.string()),
  liveUrl: z.string().optional(),
  sourceUrl: z.string().optional(),
  media: z.object({ en: feedMediaSetSchema.optional(), ur: feedMediaSetSchema.optional() }),
  cards: z.object({ portrait: z.string().optional(), landscape: z.string().optional() }),
});

const draftItemSchema = z.object({
  selectionReason: z.enum(['new-candidate', 'retry-failed-platforms', 'second-wave', 'forced', 'backlog']),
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
  scriptSource: z.enum(SCRIPT_SOURCES).optional(),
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
  videos: variantVideoSetSchema.optional(),
  languagePlan: draftLanguagePlanSchema.optional(),
  alreadySucceededPlatforms: z.array(z.enum(PLATFORM_NAMES)),
  /** Decision 19: caption links (case study, live app, source) and the case-study check at prepare time. */
  links: projectLinksSchema.optional(),
  /** Decision 19: portfolio feed fields; published to gh-pages by `feed:publish` after approval. */
  feed: feedProjectDraftSchema.optional(),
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
  /** Phase E1 allow-list (default brand/backlog.json). */
  backlogFile?: string;
  /** Live-URL gate (default: real HTTP check; assumed OK when fetchFn mocks GitHub). */
  liveUrlCheck?: LiveUrlChecker;
  /** Decision 19: brand/link-strategy.json override (tests). */
  linkStrategyFile?: string;
  /** Decision 19: case-study page check for the drafts message (tests). */
  caseStudyCheck?: CaseStudyChecker;
  /** Daily dedupe ledger for "live URL not loading" notes (default: alerts.json next to statePath). */
  alertsPath?: string;
  /** Permanent skip list (default: brand/skip-repos.json + SKIP_REPOS) */
  skipRepos?: SkipRepoList;
  username?: string;
  githubToken?: string;
  geminiApiKey?: string;
  geminiModel?: string;
  statePath: string;
  queuePath?: string;
  draftsPath: string;
  cardsDir: string;
  briefsDir?: string;
  mediaDir?: string;
  fontsDir?: string;
  mediaPublicBaseUrl?: string;
  cardsRepo: string;
  cardsBranch: string;
  dryRun: boolean;
  forcedRepo?: string;
  /** Override whether prepare actively renders language variant videos (defaults to env RENDER_VIDEOS=true when not mocked) */
  renderVideos?: boolean;
  skipCapture?: boolean;
  /** Override for brand/approved-scripts (tests) */
  approvedScriptsDir?: string;
  providersByLang?: Partial<Record<VariantLang, readonly TtsProvider[]>>;
  runCommand?: CommandRunner;
  captureFn?: RenderLanguageVariantsOptions['captureFn'];
  maxTotalRenderMs?: number;
  nowIso?: string;
  rng?: () => number;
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
  lang?: VariantLang;
  action: 'posted' | 'dry-run' | 'already-posted' | 'not-planned' | 'disabled' | 'failed' | 'queued';
  format?: PostMediaFormat;
  fallbackFrom?: { format: PostMediaFormat; reason: string };
  queuedNext?: { lang: VariantLang; notBefore: string };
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
  /** Permanent skip list (default: brand/skip-repos.json + SKIP_REPOS) */
  skipRepos?: SkipRepoList;
  statePath: string;
  queuePath?: string;
  draftsPath: string;
  dryRun: boolean;
  nowIso?: string;
  rng?: () => number;
  env?: NodeJS.ProcessEnv;
  platforms?: readonly PlatformPublisher[];
  notifyFetchFn?: FetchLike;
  stepSummaryPath?: string;
  logger?: (message: string) => void;
  /** Media-URL readiness guard options; `false` disables it (tests with fake URLs). */
  mediaReady?: WaitForMediaOptions | false;
  /** Decision 19: HTTP 200 check of a caption's case-study link just before posting (tests). */
  caseStudyCheck?: CaseStudyChecker;
  /**
   * G2: re-check the AUTOPILOT_ENABLED kill switch at publish time (after the production approval),
   * so pausing while a run waits at the gate stops it even if it is then approved.
   */
  requireAutopilotEnabled?: boolean;
  /** Override for the state-push lock (tests). Default: open `state-push-failed` Issue check. */
  checkStateLock?: () => Promise<StatePushLock>;
  /** Live Facebook/Instagram posts check the account for the same caption first (CLI: on). */
  platformDuplicateGuard?: boolean;
  platformDuplicateFetchFn?: FetchLike;
}

export interface PublishResult {
  /** True when the kill switch stopped publishing after approval (nothing posted). */
  killSwitchBlocked?: boolean;
  /** True when an open `state-push-failed` Issue stopped publishing (nothing posted). */
  statePushLocked?: boolean;
  reports: RepoPublishReport[];
  hasFailures: boolean;
  stateUpdated: boolean;
  queueUpdated: boolean;
  queuedItems: QueueItem[];
  summaryMarkdown: string;
}

function resolveQueuePathForRun(
  explicitQueuePath: string | undefined,
  statePath: string,
  env: NodeJS.ProcessEnv,
): string {
  if (explicitQueuePath?.trim()) {
    return path.resolve(explicitQueuePath);
  }
  if (env.QUEUE_FILE?.trim()) {
    return path.resolve(env.QUEUE_FILE.trim());
  }
  return path.join(path.dirname(path.resolve(statePath)), 'queue.json');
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

export function buildVariantScheduleSummaries(item: DraftItem): VariantScheduleSummary[] {
  const lp = item.languagePlan;
  if (!lp) return [];

  const langs = new Set<VariantLang>();
  for (const a of lp.activeAssignments) langs.add(a.lang);
  for (const q of lp.queuedWave2) langs.add(q.lang);
  for (const key of Object.keys(lp.variants)) {
    if (key === 'en' || key === 'ur') langs.add(key);
  }

  const summaries: VariantScheduleSummary[] = [];
  for (const lang of langs) {
    const meta = lp.variants[lang];
    const targetsNow = lp.activeAssignments
      .filter((a) => a.lang === lang)
      .map((a) => a.platform);
    const queuedLater = lp.queuedWave2
      .filter((q) => q.lang === lang)
      .map((q) => ({ platform: q.platform, notBefore: q.notBefore, wave: q.wave }));

    let fallbackNote: string | undefined;
    if (meta?.fallbackToLang) {
      fallbackNote = `fallback -> using ${meta.fallbackToLang} video (${meta.error ?? 'render failed'})`;
    } else if (meta?.fallbackToCarousel) {
      fallbackNote = `fallback -> carousel/cards (${meta.error ?? 'render failed'})`;
    } else if (meta?.captionFallbackReason) {
      fallbackNote = `captions -> Roman Urdu (${meta.captionFallbackReason})`;
    }

    summaries.push({
      lang,
      status: meta?.status ?? 'cards-only',
      captionMode: meta?.captionScriptMode,
      targetsNow,
      queuedLater,
      videoUrl: meta?.videos?.vertical?.publicUrl ?? meta?.videos?.landscape?.publicUrl,
      fallbackNote,
    });
  }

  return summaries;
}

/** Decision 19: the feed fields for the portfolio, from the versioned draft (media host URLs only). */
export function buildDraftFeed(
  item: DraftItem,
  brief: { oneLiner?: string; solution?: string; features?: readonly string[]; techStack?: readonly string[] } | undefined,
  feedBaseUrl: string,
): FeedProjectDraft {
  const draft = buildFeedProjectDraft({
    displayName: item.copy.cardTitle,
    tagline: item.copy.cardTagline,
    brief: brief ?? { features: [], techStack: item.copy.techStack },
    liveUrl: item.links?.liveUrl ?? item.repo.liveUrl,
    sourceUrl: item.links?.sourceUrl ?? item.repo.htmlUrl,
    variants: item.languagePlan?.variants,
    cards: item.cards,
    mediaHost: new URL(feedBaseUrl).hostname,
  });
  // A file not rendered in this run (placeholder URL) is never put in the feed.
  for (const lang of ['en', 'ur'] as const) {
    const set = draft.media[lang];
    if (!set) continue;
    for (const kind of Object.keys(set) as Array<keyof typeof set>) {
      if (set[kind]?.includes(NOT_RENDERED_MARKER)) delete set[kind];
    }
    if (Object.keys(set).length === 0) delete draft.media[lang];
  }
  for (const kind of ['portrait', 'landscape'] as const) {
    if (draft.cards[kind]?.includes(NOT_RENDERED_MARKER)) delete draft.cards[kind];
  }
  if (!brief?.features?.length && draft.stack.length === 0) draft.stack = item.copy.techStack.slice(0, 20);
  return draft;
}

/** Decision 19: the exact links per post (wave 1 now, wave 2 later) and the case-study page state. */
export function buildDraftLinksSummary(item: DraftItem, env: NodeJS.ProcessEnv = process.env): DraftLinksSummary {
  const links = item.links!;
  const st = links.caseStudyStatus;
  const caseStudyState: DraftLinksSummary['caseStudyState'] = st?.ok
    ? 'ok'
    : st?.willPublishFeed
      ? 'after-approval'
      : 'not-loading';
  const posts: DraftLinksSummary['posts'] = [
    ...buildFinalCaptionPreviews(item, env).map((c) => ({
      platform: c.platform,
      ...(c.lang ? { lang: c.lang } : {}),
      wave: 1,
      urls: extractUrls(c.caption),
    })),
    ...(item.languagePlan?.queuedWave2 ?? []).map((q) => ({
      platform: q.platform,
      lang: q.lang,
      wave: q.wave,
      urls: extractUrls(q.caption ?? ''),
    })),
  ];
  return {
    caseStudyUrl: links.caseStudyUrl,
    caseStudyState,
    ...(st && !st.ok ? { caseStudyDetail: st.detail ?? (st.status ? `HTTP ${st.status}` : 'not loading') } : {}),
    posts,
  };
}

/** Exact Wave-1 captions per platform/language, as the publishers will send them. */
export function buildFinalCaptionPreviews(
  item: DraftItem,
  env: NodeJS.ProcessEnv = process.env,
): FinalCaptionPreview[] {
  const lp = item.languagePlan;
  if (!lp) return [];
  return lp.activeAssignments.map((a) => {
    const publisher = ALL_PLATFORMS.find((p) => p.name === a.platform);
    const payload = buildPayloadForPlatform(item, a.platform, {
      lang: a.lang,
      coverImageUrl: a.coverImageUrl,
      forceTemplateVideo: isForceTemplateVideo(env),
    });
    return buildFinalCaptionPreview(
      a.platform,
      payload,
      env,
      publisher?.isEnabled(env) ?? false,
      a.lang,
    );
  });
}

export function formatPrepareStepSummary(
  drafts: DraftsFile,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const modeBadge = drafts.dryRun
    ? 'DRY RUN (no cards committed, publish will not post)'
    : 'LIVE (awaiting production approval)';
  const lines: string[] = [
    '## Social Autopilot — Prepare Summary',
    '',
    `- **Mode:** ${modeBadge}`,
    `- **Generated at:** \`${drafts.generatedAt}\``,
  ];

  if (drafts.forcedRepo) {
    lines.push(`- **Forced repository:** \`${drafts.forcedRepo}\``);
  }
  lines.push(
    '',
    drafts.dryRun
      ? '> ⚠️ **DRY RUN: media was rendered but NOT published.** Every video/card link on this page is a placeholder for the content-hashed file this run *would* publish and will return 404. It can never show an older render.'
      : '> Media links are content-hashed (`name.<sha256-12>.ext`) and point to exactly the files rendered in this run. The prepare job publishes them to gh-pages and waits until GitHub Pages serves matching sha256 before you approve.',
  );

  if (drafts.items.length === 0) {
    lines.push('', 'No new eligible repositories, pending retries, or due second-wave posts found. Publish job will be skipped.');
    return `${lines.join('\n')}\n`;
  }

  for (const item of drafts.items) {
    const hasTemplateFallback =
      item.scriptSource === 'template' ||
      Object.values(item.languagePlan?.variants ?? {}).some((v) => v?.scriptSource === 'template');
    const hasAnyVideo =
      Boolean(item.videos?.vertical || item.videos?.landscape || item.videos?.teaser) ||
      Object.values(item.languagePlan?.variants ?? {}).some((v) =>
        Boolean(v?.videos?.vertical || v?.videos?.landscape || v?.videos?.teaser),
      );

    lines.push(
      '',
      `### Candidate: \`${item.repo.fullName}\``,
      '',
      ...(hasTemplateFallback
        ? [
            hasAnyVideo
              ? '> **WARNING — TEMPLATE FALLBACK:** Narration script used the deterministic template (`FORCE_TEMPLATE_VIDEO=true` override active).'
              : '> **WARNING — TEMPLATE FALLBACK:** Narration script fell back to the deterministic template. Branded cards remain enabled, and video rendering/publishing is skipped unless `FORCE_TEMPLATE_VIDEO=true` is set.',
            '',
          ]
        : []),
      `- **Selection reason:** \`${item.selectionReason}\``,
      `- **Repository:** ${item.repo.htmlUrl}`,
      `- **Live URL:** ${item.repo.liveUrl ?? '_None (using GitHub repository URL)_'}`,
      `- **Primary Link:** ${item.repo.primaryLink}`,
      `- **Copy Source:** \`${item.copySource}\` (\`${item.copyModel}\`)${item.copyFallbackReason ? ` — _${item.copyFallbackReason}_` : ''}`,
      ...(item.scriptSource ? [`- **Script Source:** \`${item.scriptSource}\``] : []),
      `- **Card Title:** ${item.copy.cardTitle}`,
      `- **Card Tagline:** ${item.copy.cardTagline}`,
      `- **Tech Stack:** ${item.copy.techStack.map((t) => `\`${t}\``).join(', ')}`,
      `- **Hashtags:** ${item.copy.hashtags.join(' ')}`,
    );

    if (item.alreadySucceededPlatforms.length > 0) {
      lines.push(
        `- **Already posted (legacy/all-waves check):** ${item.alreadySucceededPlatforms.map((p) => `\`${p}\``).join(', ')}`,
      );
    }

    const schedule = buildVariantScheduleSummaries(item);
    if (schedule.length > 0) {
      const tz = item.languagePlan?.timeZone ?? DEFAULT_POSTING_TIMEZONE;
      const winLabel = item.languagePlan?.postingWindowLocal ?? '19:00-21:30';
      const capLabel = item.languagePlan?.maxPostsPerPlatformPerDay ?? 1;
      lines.push(
        '',
        '#### Multi-Language Variants & Plan B Schedule (Approve Once for Both Waves)',
        '',
        `> Posting window: \`${winLabel}\` (\`${tz}\`) · Daily cap across all repos: \`${capLabel}/platform/day\``,
        '',
        `| Variant | Status / Captions | Target Platforms (Wave 1 — NOW) | Queued Wave 2 (${tz} / UTC) | Video / Notes |`,
        '| --- | --- | --- | --- | --- |',
      );
      for (const s of schedule) {
        const meta = item.languagePlan?.variants[s.lang];
        const statusCell = `\`${s.status}\`${s.captionMode ? ` (\`${s.captionMode}\`)` : ''}`;
        const nowCell =
          s.targetsNow.length > 0 ? s.targetsNow.map((p) => `\`${p}\``).join(', ') : '_None this run_';
        const laterCell =
          s.queuedLater.length > 0
            ? s.queuedLater
                .map(
                  (q) =>
                    `\`${q.platform}\` (wave ${q.wave}, ${formatLocalDateTime(q.notBefore, tz)} / \`${q.notBefore}\`)`,
                )
                .join('<br>')
            : '_None_';
        const links: string[] = [];
        if (meta?.videos?.vertical) links.push(`[vertical](${meta.videos.vertical.publicUrl})`);
        if (meta?.videos?.landscape) links.push(`[landscape](${meta.videos.landscape.publicUrl})`);
        if (meta?.videos?.teaser) links.push(`[teaser](${meta.videos.teaser.publicUrl})`);
        const noteStr = s.fallbackNote ? `_${s.fallbackNote}_` : '';
        const videoCell =
          [...links, ...(links.length > 0 && drafts.dryRun ? ['_placeholder links, not published (dry run)_'] : []), noteStr]
            .filter(Boolean)
            .join(' · ') || '_Cards / Carousel_';
        lines.push(`| **${s.lang.toUpperCase()}** | ${statusCell} | ${nowCell} | ${laterCell} | ${videoCell} |`);
      }
    }

    const finalCaptions = buildFinalCaptionPreviews(item, env);
    if (finalCaptions.length > 0) {
      lines.push(
        '',
        '#### Final Captions To Be Posted Now (Wave 1, exactly as sent)',
        '',
        '> Video posts fall back to carousel/image at post time if the video upload fails; the AI voiceover line is only added to video posts.',
      );
      for (const c of finalCaptions) {
        lines.push(
          '',
          `**${c.platform}** (${c.lang?.toUpperCase() ?? '—'}) · format \`${c.format}\`${c.enabled ? '' : ' · _platform disabled (ENABLE flag false)_'}${c.mediaUrl ? ` · [${drafts.dryRun ? 'media placeholder, not published' : 'media'}](${c.mediaUrl})` : ''} · ${c.caption.length} chars`,
          '',
          '```text',
          c.caption,
          '```',
        );
      }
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
      '| Platform | Variant | Action | Recorded Status | Detail |',
      '| --- | --- | --- | --- | --- |',
    );

    for (const row of report.results) {
      const linkPart = row.postUrl ? ` ([post](${row.postUrl}))` : '';
      const queuePart = row.queuedNext
        ? ` · queued \`${row.queuedNext.lang}\` after \`${row.queuedNext.notBefore}\``
        : '';
      lines.push(
        `| ${row.platform} | ${row.lang ? `\`${row.lang}\`` : '—'} | \`${row.action}\` | ${row.stateStatus ? `\`${row.stateStatus}\`` : '—'} | ${row.detail}${linkPart}${queuePart} |`,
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
  failedVariants?: Array<{ platform: PlatformName; lang: VariantLang }>;
}

/**
 * state/queue.json is authoritative for second-wave posts once it holds a matching item (any status,
 * including pending: the queue processor publishes it, Announce must not re-render it; G1 2026-12-06). If the
 * queue processor already skipped (e.g. Wave-1 post deleted), cancelled, failed or completed it,
 * the announce path must not re-select the stale `record.queue` entry in state/posted.json.
 * (Run 47482451795 re-selected a facebook:en wave-2 item that queue.yml had skipped because the
 * Wave-1 post was deleted.)
 */
export function excludeSecondWaveResolvedInQueue(
  entries: DueSecondWaveEntry[],
  queueFile: QueueFile,
  log: (message: string) => void = () => {},
): DueSecondWaveEntry[] {
  const result: DueSecondWaveEntry[] = [];
  for (const entry of entries) {
    const dueItems = entry.dueItems.filter((due) => {
      const resolved = queueFile.items.find(
        (q) =>
          (q.repoId === Number(entry.repoId) || q.repo === entry.record.name) &&
          q.platform === due.platform &&
          q.language === due.lang &&
          q.wave === due.wave,
      );
      if (resolved) {
        log(
          resolved.status === 'pending'
            ? `Not re-selecting second-wave ${entry.record.name} ${due.platform}:${due.lang}: queue item "${resolved.id}" is pending; the queue processor will publish it.`
            : `Not re-selecting second-wave ${entry.record.name} ${due.platform}:${due.lang}: queue item "${resolved.id}" is already ${resolved.status}${resolved.skipReason ? ` (${resolved.skipReason})` : ''}.`,
        );
        return false;
      }
      return true;
    });
    if (dueItems.length > 0) result.push({ ...entry, dueItems });
  }
  return result;
}

/** Phase E1: first allow-listed, never-announced, still-eligible repo, if the weekly gate allows. */
async function selectBacklogTarget(o: {
  postedState: PostedState;
  queueFile: QueueFile;
  skipRepos: SkipRepoList;
  username: string;
  nowIso: string;
  timeZone: string;
  token?: string;
  fetchFn?: FetchLike;
  backlogFile?: string;
  liveUrlLoads: (fullName: string, repoName: string, url: string | null) => Promise<boolean>;
  log: (m: string) => void;
}): Promise<SelectedRepoTarget | null> {
  const gate = backlogGate(o.postedState, Date.parse(o.nowIso), o.timeZone);
  if (!gate.allowed) {
    o.log(`[backlog] Not selecting a backlog repo: ${gate.reason}.`);
    return null;
  }
  const list = loadBacklogList(o.skipRepos, o.backlogFile); // throws on a skip-listed name
  const pending = new Set(o.queueFile.items.filter((i) => i.status === 'pending').map((i) => i.repo.toLowerCase()));
  for (const c of backlogCandidates({ state: o.postedState, backlogList: list, skipRepos: o.skipRepos, pendingQueueRepos: pending })) {
    try {
      const repo = await fetchRepoByName(o.username, c.name, { token: o.token, fetchFn: o.fetchFn });
      const readme = await fetchRepoReadme(o.username, repo.name, { token: o.token, fetchFn: o.fetchFn });
      const ev = evaluateRepoEligibility(repo, readme);
      if (!ev.eligible || repo.archived) {
        o.log(`[backlog] Skipping "${c.name}": ${repo.archived ? 'archived' : (ev.rejectionReasons ?? []).join('; ') || 'not eligible'}.`);
        continue;
      }
      if (!(await o.liveUrlLoads(repo.full_name, repo.name, ev.liveUrl))) continue;
      o.log(`[backlog] Selected backlog repo "${repo.name}" (allow-listed in brand/backlog.json, never announced).`);
      return { selectionReason: 'backlog', owner: o.username, repoName: repo.name };
    } catch (error) {
      o.log(`[backlog] Skipping "${c.name}": ${error instanceof Error ? error.message : String(error)}.`);
    }
  }
  o.log(`[backlog] No backlog repo to announce (brand/backlog.json has ${list.length} name(s); none is pending, eligible and never announced).`);
  return null;
}

export async function runPrepare(options: PrepareOptions): Promise<PrepareResult> {
  const env = options.env ?? process.env;
  const log = options.logger ?? ((msg: string) => console.error(msg));
  const platforms = options.platforms ?? ALL_PLATFORMS;
  const username = options.username?.trim() || getGitHubUsername(env);
  const nowIso = options.nowIso ?? new Date().toISOString();

  // Refuse to run if state/posted.json does not exist yet.
  const postedState = await loadState(options.statePath);

  const enabledPlatformNames = platforms
    .filter((platform) => platform.isEnabled(env))
    .map((platform) => platform.name);

  const secondWavePlatformsRaw = getSecondWavePlatformsEnv(env) ?? DEFAULT_SECOND_WAVE_PLATFORMS;
  const langPlan = parseLangPlan(getLangPlanEnv(env), secondWavePlatformsRaw);
  const secondWaveDelayHours = parseSecondWaveDelayHours(getSecondWaveDelayHoursEnv(env));
  const postingWindow = parsePostingWindow(getPostingWindowLocalEnv(env));
  const postingTimeZone = validateTimeZone(getPostingTimeZoneEnv(env));
  const maxPostsPerPlatformPerDay = parseMaxPostsPerPlatformPerDay(
    getMaxPostsPerPlatformPerDayEnv(env),
  );
  const queuePath = resolveQueuePathForRun(options.queuePath, options.statePath, env);
  const existingQueueFile = await loadQueue(queuePath);

  let target: SelectedRepoTarget | null = null;
  const skippedRepos: SkippedRepo[] = [];
  const forcedRepo = options.forcedRepo?.trim() || null;
  const skipRepos = options.skipRepos ?? loadSkipRepos({ env });

  // Live-URL gate: never announce a repo whose live URL does not load (skipped, not recorded,
  // re-checked next run; one Telegram note per repo per day).
  const liveUrlCheck = options.liveUrlCheck ?? defaultLiveUrlChecker(options.fetchFn);
  const liveUrlDown: Array<{ fullName: string; repoName: string; result: LiveUrlResult }> = [];
  const liveUrlLoads = async (fullName: string, repoName: string, url: string | null): Promise<boolean> => {
    if (!url) return true; // no URL (announce-topic repos): the eligibility rules already decided
    const result = await liveUrlCheck(url);
    if (result.ok) return true;
    log(
      `[live-url] Not announcing "${fullName}": ${url} is not loading (${result.detail ?? 'not 2xx'}, ${result.attempts} attempt(s)). Not recorded; checked again next run.`,
    );
    liveUrlDown.push({ fullName, repoName, result });
    return false;
  };

  if (forcedRepo) {
    const parsed = parseForcedRepoInput(forcedRepo, username);
    if (isRepoSkipped(skipRepos, parsed.repoName)) {
      log(formatSkipLog('announce (forced repo)', `${parsed.owner}/${parsed.repoName}`, skipRepos));
    } else {
      const forcedRepoInfo = await fetchRepoByName(parsed.owner, parsed.repoName, {
        token: options.githubToken,
        fetchFn: options.fetchFn,
      });
      const forcedReadme = await fetchRepoReadme(parsed.owner, forcedRepoInfo.name, {
        token: options.githubToken,
        fetchFn: options.fetchFn,
      });
      if (await liveUrlLoads(forcedRepoInfo.full_name, forcedRepoInfo.name, resolveLiveUrl(forcedRepoInfo.homepage, forcedReadme))) {
        target = {
          selectionReason: 'forced',
          owner: parsed.owner,
          repoName: parsed.repoName,
        };
      }
    }
  } else {
    const notSkipped = <T extends { record: { name: string } }>(entries: T[], where: string): T[] =>
      entries.filter((e) => {
        if (!isRepoSkipped(skipRepos, e.record.name)) return true;
        log(formatSkipLog(where, e.record.name, skipRepos));
        return false;
      });
    const retryable = notSkipped(
      getRetryableRepoEntries(postedState, enabledPlatformNames),
      'announce (retry)',
    );
    const firstRetry = retryable[0];
    if (firstRetry) {
      log(
        `Found partially-failed repo "${firstRetry.record.name}" needing retry for: ${firstRetry.failedPlatforms.join(', ')}.`,
      );
      target = {
        selectionReason: 'retry-failed-platforms',
        owner: username,
        repoName: firstRetry.record.name,
        failedVariants: firstRetry.failedVariants,
      };
    } else {
      const dueSecondWave = notSkipped(
        excludeSecondWaveResolvedInQueue(
          getDueSecondWaveRepoEntries(postedState, enabledPlatformNames, nowIso),
          existingQueueFile,
          log,
        ),
        'announce (second wave)',
      );
      const firstDue = dueSecondWave[0];
      if (firstDue) {
        log(
          `Found due second-wave repo "${firstDue.record.name}" (${firstDue.dueItems.map((d) => `${d.platform}:${d.lang}`).join(', ')}).`,
        );
        target = {
          selectionReason: 'second-wave',
          owner: username,
          repoName: firstDue.record.name,
        };
      } else {
        const candidates = await detectCandidates({
          username,
          token: options.githubToken,
          postedState,
          fetchFn: options.fetchFn,
          skipRepos,
          logger: log,
          onSkip: (s) => skippedRepos.push(s),
        });
        // Informational only: tell the owner why public repos were left out (changes nothing about posting).
        const skipReport = formatSkipReport(skippedRepos);
        if (skipReport) {
          log(skipDigestLine(skippedRepos));
          await appendStepSummary(skipReport, options.stepSummaryPath).catch(() => undefined);
        }
        let firstCandidate: (typeof candidates)[number] | undefined;
        for (const c of candidates) {
          if (await liveUrlLoads(c.fullName, c.name, c.liveUrl)) {
            firstCandidate = c;
            break;
          }
        }
        if (firstCandidate) {
          const [owner, repoName] = firstCandidate.fullName.split('/');
          target = {
            selectionReason: 'new-candidate',
            owner: owner || username,
            repoName: repoName || firstCandidate.name,
          };
        } else if (isBacklogEnabled(env)) {
          // Phase E1: only when there is no retry, no second wave and no new repo.
          target = await selectBacklogTarget({
            postedState,
            queueFile: existingQueueFile,
            skipRepos,
            username,
            nowIso,
            timeZone: postingTimeZone,
            token: options.githubToken,
            fetchFn: options.fetchFn,
            backlogFile: options.backlogFile,
            liveUrlLoads,
            log,
          });
        }
      }
    }
  }

  if (liveUrlDown.length > 0) {
    if (options.dryRun) {
      log(`[live-url] DRY RUN: no Telegram note and no alert ledger update for ${liveUrlDown.length} repo(s) with a URL that is not loading.`);
    } else {
      const alertsPath = options.alertsPath ?? alertsPathFor(options.statePath);
      const ledger = await loadAlerts(alertsPath);
      const dateKey = getLocalDateTimeParts(Date.parse(nowIso), postingTimeZone).dateKey;
      let ledgerChanged = false;
      for (const d of liveUrlDown) {
        if (!claimDailyAlert(ledger, d.repoName, dateKey)) {
          log(`[live-url] "${d.fullName}": already noted on Telegram today (${dateKey}).`);
          continue;
        }
        ledgerChanged = true;
        await sendTelegramMessage(
          formatLiveUrlNotLoadingMessage({ fullName: d.fullName, result: d.result, runUrl: buildGitHubActionsRunUrl(env) }),
          { env, fetchFn: options.notifyFetchFn, logger: log },
        ).catch(() => undefined);
      }
      if (ledgerChanged) await saveAlerts(alertsPath, ledger);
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
    let briefLinkOverrides: LinkOverrides | undefined;
    try {
      const briefInput = await collectProjectBriefInput(target.owner, repo.name, {
        token: options.githubToken,
        fetchFn: options.fetchFn,
        includeLiveSite: !options.fetchFn,
      });
      const briefResult = await getOrGenerateBrief(briefInput, {
        apiKey: options.geminiApiKey,
        model: options.geminiModel,
        fallbackModel: getGeminiFallbackModel(env),
        briefsDir: options.briefsDir ?? getBriefsDir(env),
        dryRun: options.dryRun,
        fetchFn: options.fetchFn,
      });
      projectBrief = briefResult.cached.brief;
      briefLinkOverrides = {
        ...(briefResult.cached.sourceUrl ? { sourceUrl: briefResult.cached.sourceUrl } : {}),
        ...(briefResult.cached.linkOrder ? { linkOrder: briefResult.cached.linkOrder } : {}),
        ...(briefResult.cached.caseStudySlug ? { caseStudySlug: briefResult.cached.caseStudySlug } : {}),
      };
    } catch {
      // Non-fatal: copy generation can still proceed from raw repo metadata + README
    }

    // Backlog framing ("a project I built earlier"): a selected backlog repo, or a forced preview of
    // a repo that is on brand/backlog.json and was never announced.
    const presentAsBacklog =
      target.selectionReason === 'backlog' ||
      (target.selectionReason === 'forced' && isBacklogFramed(repo.name, postedState, skipRepos, options.backlogFile));
    if (presentAsBacklog && target.selectionReason === 'forced') {
      log(`[backlog] "${repo.name}" is on the backlog list and was never announced: copy and narration use "a project I built earlier" framing.`);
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
      ...(presentAsBacklog ? { isBacklog: true } : {}),
      hasLicense: hasDetectedLicense(repo.license),
    };

    const copyResult = await generateCopy(copyInput, {
      apiKey: options.geminiApiKey,
      model: options.geminiModel,
      fallbackModel: getGeminiFallbackModel(env),
      fetchFn: options.fetchFn,
    });
    // brand/product-names.json: the exact product name always wins for card and video titles.
    const productName = getProductName(repo.name);
    if (productName) copyResult.copy.cardTitle = productName;
    // Claim guard (also covers the template copy): drop unsupported hashtags such as #OpenSource
    // without a licence, and warn at the gate about any unsupported claim left in the text.
    const repoFacts = factsFromBrief(projectBrief, copyInput.hasLicense);
    copyResult.copy.hashtags = filterSupportedHashtags(copyResult.copy.hashtags, repoFacts);
    copyResult.copy.instagram = stripUnsupportedInlineHashtags(copyResult.copy.instagram, repoFacts);
    copyResult.copy.instagramRomanUrdu = stripUnsupportedInlineHashtags(copyResult.copy.instagramRomanUrdu, repoFacts);
    for (const field of ['linkedin', 'facebook', 'facebookRomanUrdu', 'instagram', 'instagramRomanUrdu', 'x', 'cardTagline'] as const) {
      const hits = findUnsupportedClaims(copyResult.copy[field], repoFacts);
      if (hits.length > 0) log(`[claims] WARNING ${field}: ${formatClaimHits(hits)}`);
    }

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

    // Decision 19: caption links follow brand/link-strategy.json; a brief sourceUrl overrides the repo URL.
    const linkStrategy = loadLinkStrategy(options.linkStrategyFile);
    const projectLinks: ProjectLinks = resolveProjectLinks({
      repoName: repo.name,
      liveUrl,
      repoUrl: repo.html_url,
      overrides: briefLinkOverrides,
      strategy: linkStrategy,
    });
    const primaryLink = getPrimaryLink({ homepageUrl: liveUrl, repoUrl: projectLinks.sourceUrl });
    const willPublishFeed =
      linkStrategy.feed.enabled && ['new-candidate', 'forced', 'backlog'].includes(target.selectionReason);
    const caseStudyCheck: CaseStudyChecker =
      options.caseStudyCheck ??
      (options.fetchFn
        ? async (url) => ({ ok: true, url, attempts: 0, status: 200 })
        : (url) => checkCaseStudyUrl(url, { backoffMs: [2_000, 5_000] }));
    const checkCaseStudyForDraft = async (url: string, feed: boolean) => {
      const r = await caseStudyCheck(url);
      return {
        checkedAt: new Date().toISOString(),
        ok: r.ok,
        ...(r.status !== undefined ? { status: r.status } : {}),
        ...(r.detail ? { detail: r.detail } : {}),
        willPublishFeed: feed,
      };
    };
    const xResolvedText = resolveXText(copyResult.copy.x, primaryLink);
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

    const mediaRoot = path.resolve(options.mediaDir ?? getMediaDir(env));
    const videoBaseUrl =
      hostedBaseUrl ?? resolveMediaPublicBaseUrl({ repoSlug: options.cardsRepo, env });

    // Resolve active language assignments + Wave-2 queue plan for this run
    const planningPlatforms = enabledPlatformNames.length > 0 ? enabledPlatformNames : PLATFORM_NAMES;
    const failedVariantsForPlan =
      target.failedVariants ??
      (existingRecord?.platforms
        ? (Object.entries(existingRecord.platforms)
            .filter(([, status]) => status && status !== 'ok')
            .map(([p]) => ({
              platform: p as PlatformName,
              lang: (langPlan[p as PlatformName]?.[0] ?? 'en') as VariantLang,
            })) as Array<{ platform: PlatformName; lang: VariantLang }>)
        : []);

    const resolvedPlan = resolveRunLanguagePlan({
      enabledPlatforms: planningPlatforms,
      langPlan,
      secondWaveDelayHours,
      nowIso,
      // A backlog repo is planned exactly like a new repo (it was never announced).
      selectionReason: target.selectionReason === 'backlog' ? 'new-candidate' : target.selectionReason,
      existingQueue: existingRecord?.queue,
      failedVariants: failedVariantsForPlan,
      isVariantSucceeded: (platform, lang) =>
        isPlatformVariantSucceeded(existingRecord, platform, lang),
    });

    const runUrl = buildGitHubActionsRunUrl(env);
    const shouldRenderVideos =
      options.renderVideos !== undefined
        ? options.renderVideos
        : isRenderVideosEnabled(env) && !options.fetchFn;

    // Render languages needed for BOTH Wave 1 and planned Wave 2 so single approval covers both waves
    const languagesToRender: VariantLang[] = [];
    for (const l of [
      ...resolvedPlan.requiredLanguages,
      ...resolvedPlan.queuedWave2.map((q) => q.lang),
    ]) {
      if (!languagesToRender.includes(l)) languagesToRender.push(l);
    }

    const variantMetaMap: Record<string, z.infer<typeof variantDraftMetaSchema>> = {};

    if (shouldRenderVideos && projectBrief && languagesToRender.length > 0) {
      const providerGlobal = normalizeVoiceProviderMode(getVoiceProviderEnv(env), 'VOICE_PROVIDER');
      const rawProviderEn = getVoiceProviderEnEnv(env);
      const rawProviderUr = getVoiceProviderUrEnv(env);
      const providerEn = rawProviderEn
        ? normalizeVoiceProviderMode(rawProviderEn, 'VOICE_PROVIDER_EN')
        : undefined;
      const providerUr = rawProviderUr
        ? normalizeVoiceProviderMode(rawProviderUr, 'VOICE_PROVIDER_UR')
        : undefined;
      const forceVoice = isForceVoice(env);
      const maxTotalCalls = getMaxTtsCallsPerRun(env);
      const maxGeminiCalls = getMaxGeminiTtsCallsPerRun(env);
      const geminiTtsModel = getGeminiTtsModel(env);
      const geminiTtsVoice = getGeminiTtsVoice(env);

      log(
        formatVoiceStartupCheck(
          inspectEffectiveVoiceSettings({
            providerGlobal,
            providerEn,
            providerUr,
            voiceOverride: getVoiceName(env),
            rate: getVoiceRate(env),
            pitch: getVoicePitch(env),
            geminiApiKey: options.geminiApiKey,
            geminiModel: geminiTtsModel,
            geminiVoice: geminiTtsVoice,
            forceVoice,
            maxTtsCallsPerRun: maxTotalCalls,
            maxGeminiTtsCallsPerRun: maxGeminiCalls,
            edgeOptions: {
              voiceOverride: getVoiceName(env),
              rate: getVoiceRate(env),
              pitch: getVoicePitch(env),
            },
            piperOptions: {
              piperBin: getPiperBin(env),
              modelPath: getPiperModelPath(env),
              modelPathEn: getPiperModelPathEn(env),
              modelPathUr: getPiperModelPathUr(env),
              rate: getVoiceRate(env),
            },
          }),
        ),
      );

      const ttsBudget = new TtsCallBudget({
        maxTotalCalls,
        maxGeminiCalls,
      });

      const rendered = await renderLanguageVariants(
        {
          repoName: repo.name,
          repoOwner: target.owner,
          fullName: repo.full_name,
          repoUrl: repo.html_url,
          homepageUrl: liveUrl,
          primaryLink,
          brief: projectBrief,
          copy: copyResult.copy,
          xResolvedText,
          languages: languagesToRender,
          ...(presentAsBacklog ? { isBacklog: true } : {}),
        },
        {
          mediaDir: mediaRoot,
          cardsDir: options.cardsDir,
          fontsDir: options.fontsDir,
          videoBaseUrl,
          dryRun: options.dryRun,
          skipCapture: options.skipCapture,
          approvedScriptsDir: options.approvedScriptsDir,
          forceVoice,
          geminiApiKey: options.geminiApiKey,
          geminiModel: options.geminiModel,
          geminiFallbackModel: getGeminiFallbackModel(env),
          forceTemplateVideo: isForceTemplateVideo(env),
          providerMode: providerGlobal,
          providerEn,
          providerUr,
          providersByLang: options.providersByLang,
          voiceOverride: getVoiceName(env),
          voiceRate: getVoiceRate(env),
          voicePitch: getVoicePitch(env),
          pronunciationPath: getPronunciationPath(env),
          // Decision 18: published videos always use the aligner + sync-QA gate (CAPTION_ALIGN is ignored here).
          captionAlign: 'aligner',
          alignerOptions: { pythonBin: getAlignPython(env), model: getAlignModel(env) },
          urduCaptionScriptMode: getUrduCaptionScriptMode(env),
          edgeOptions: {
            voiceOverride: getVoiceName(env),
            rate: getVoiceRate(env),
            pitch: getVoicePitch(env),
          },
          piperOptions: {
            piperBin: getPiperBin(env),
            modelPath: getPiperModelPath(env),
            modelPathEn: getPiperModelPathEn(env),
            modelPathUr: getPiperModelPathUr(env),
            rate: getVoiceRate(env),
          },
          geminiTtsOptions: {
            apiKey: options.geminiApiKey,
            model: geminiTtsModel,
            voice: geminiTtsVoice,
            rate: getVoiceRate(env),
          },
          musicTrack: getVideoMusicTrack(env),
          avatarPath: getBrandAvatarPath(env),
          avatarClipPath: getVideoAvatarClip(env),
          allowedOwner: username,
          ffmpegPath: getFfmpegPath(env),
          ttsBudget,
          maxTotalRenderMs: options.maxTotalRenderMs,
          fetchFn: options.fetchFn,
          runCommand: options.runCommand,
          captureFn: options.captureFn,
          onProgress: log,
          // Published videos: Gemini TTS only. If it fails, skip the video and post cards.
          geminiOnlyTts: true,
          onVariantFallback: async (alert) => {
            if (!options.dryRun) {
              await notifyVariantFallback(
                {
                  ...alert,
                  runUrl,
                },
                { env, fetchFn: options.notifyFetchFn, logger: log },
              );
            }
          },
        },
      );

      for (const [langKey, v] of Object.entries(rendered.variants)) {
        if (!v) continue;
        variantMetaMap[langKey] = {
          lang: v.lang,
          status: v.status,
          ...(v.scriptSource ? { scriptSource: v.scriptSource } : {}),
          ...(v.scriptFallbackReason ? { scriptFallbackReason: v.scriptFallbackReason } : {}),
          ...(v.captionScriptMode ? { captionScriptMode: v.captionScriptMode } : {}),
          ...(v.captionFallbackReason ? { captionFallbackReason: v.captionFallbackReason } : {}),
          ...(v.voiceProvider ? { voiceProvider: v.voiceProvider } : {}),
          ...(v.voiceName ? { voiceName: v.voiceName } : {}),
          ...(v.voiceCacheHit !== undefined ? { voiceCacheHit: v.voiceCacheHit } : {}),
          ...(v.captionTextPath ? { captionTextPath: v.captionTextPath } : {}),
          ...(v.fallbackToLang ? { fallbackToLang: v.fallbackToLang } : {}),
          ...(v.fallbackToCarousel ? { fallbackToCarousel: v.fallbackToCarousel } : {}),
          ...(v.error ? { error: v.error } : {}),
          ...(v.videos ? { videos: v.videos } : {}),
        };
      }
    } else {
      // Discover any pre-rendered variant videos under media/<repo>/<lang>/ (or legacy media/<repo>/)
      const forceTemplateVideo = isForceTemplateVideo(env);
      const langsToCheck = new Set<VariantLang>([
        ...resolvedPlan.requiredLanguages,
        ...resolvedPlan.queuedWave2.map((q) => q.lang),
      ]);
      for (const lang of langsToCheck) {
        const discovered = await discoverVariantVideos(mediaRoot, repo.name, lang, videoBaseUrl);
        const blockedByTemplate =
          discovered.scriptSource === 'template' && !forceTemplateVideo;
        variantMetaMap[lang] = {
          lang,
          status: discovered.videos && !blockedByTemplate ? 'ready' : 'cards-only',
          ...(discovered.scriptSource ? { scriptSource: discovered.scriptSource } : {}),
          ...(discovered.captionScriptMode ? { captionScriptMode: discovered.captionScriptMode } : {}),
          ...(discovered.captionFallbackReason
            ? { captionFallbackReason: discovered.captionFallbackReason }
            : {}),
          ...(discovered.captionTextPath ? { captionTextPath: discovered.captionTextPath } : {}),
          ...(blockedByTemplate
            ? {
                fallbackToCarousel: true,
                error:
                  'TEMPLATE FALLBACK: pre-rendered video skipped because scriptSource is template (set FORCE_TEMPLATE_VIDEO=true to override)',
              }
            : discovered.videos
              ? { videos: discovered.videos }
              : {}),
        };
      }
    }

    // Backwards-compatible top-level `videos` (points to first active variant with videos, or legacy folder)
    let topLevelVideos: z.infer<typeof variantVideoSetSchema> | undefined;
    for (const lang of resolvedPlan.requiredLanguages) {
      const v = variantMetaMap[lang]?.videos;
      if (v) {
        topLevelVideos = v;
        break;
      }
    }
    if (!topLevelVideos) {
      const slug = sanitizeRepoSlug(repo.name);
      const repoMediaDir = path.join(mediaRoot, slug);
      const discoverLegacy = async (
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
          // Not rendered
        }
        return undefined;
      };
      const [verticalVid, landscapeVid, teaserVid] = await Promise.all([
        discoverLegacy('vertical.mp4', 1080, 1920),
        discoverLegacy('landscape.mp4', 1920, 1080),
        discoverLegacy('teaser-15s.mp4', 1080, 1920),
      ]);
      if (verticalVid || landscapeVid || teaserVid) {
        topLevelVideos = {
          ...(verticalVid ? { vertical: verticalVid } : {}),
          ...(landscapeVid ? { landscape: landscapeVid } : {}),
          ...(teaserVid ? { teaser: teaserVid } : {}),
        };
      }
    }

    // Compute distinct covers (Wave 1 vs Wave 2), Plan B Asia/Karachi scheduled times with daily cap,
    // and distinct Wave-2 captions/hooks passing the anti-duplicate similarity guard.
    const storyPublicUrl = resolveCardUrl(cardsResult.story.fileName, cardsResult.story.publicUrl);
    const carouselPublicUrls = cardsResult.carousel.map((slide) =>
      resolveCardUrl(slide.fileName, slide.publicUrl),
    );
    const portraitPublicUrl = resolveCardUrl(
      cardsResult.portrait.fileName,
      cardsResult.portrait.publicUrl,
    );
    const wave1CoverUrl = storyPublicUrl || carouselPublicUrls[0] || portraitPublicUrl;
    const wave2CoverUrl =
      carouselPublicUrls[1] || carouselPublicUrls[2] || portraitPublicUrl || storyPublicUrl;

    const activeAssignmentsWithCover = resolvedPlan.activeAssignments.map((a) => ({
      ...a,
      coverImageUrl: a.wave === 1 ? wave1CoverUrl : wave2CoverUrl,
    }));

    const occupiedSlots: ExistingScheduledSlot[] = [
      ...existingQueueFile.items
        .filter((i) => i.status === 'pending' || i.status === 'done')
        .map((i) => ({ platform: i.platform, dueAt: i.completedAt ?? i.dueAt })),
      ...resolvedPlan.activeAssignments.map((a) => ({
        platform: a.platform,
        dueAt: nowIso,
      })),
    ];

    const scheduledWave2Raw = scheduleDueTimesWithDailyCap(
      resolvedPlan.queuedWave2.map((q) => ({
        ...q,
        earliestIso: addHoursIso(nowIso, q.delayHours),
        createdAt: nowIso,
      })),
      occupiedSlots,
      {
        window: postingWindow,
        timeZone: postingTimeZone,
        maxPostsPerPlatformPerDay,
        rng: options.rng,
      },
    );

    const plannedWave2Detailed: z.infer<typeof draftLanguagePlanSchema>['queuedWave2'] = [];
    for (const q of scheduledWave2Raw) {
      const wave1Assignment = resolvedPlan.activeAssignments.find(
        (a) => a.platform === q.platform,
      );
      const wave1Caption = wave1Assignment
        ? resolvePlatformCaptionForLang(
            copyResult.copy,
            xResolvedText,
            primaryLink,
            q.platform,
            wave1Assignment.lang,
          )
        : undefined;

      const distinctWave2 = buildDistinctSecondWaveCaption(
        {
          repoName: repo.name,
          cardTitle: copyResult.copy.cardTitle,
          cardTagline: copyResult.copy.cardTagline,
          primaryLink,
          repoUrl: projectLinks.sourceUrl,
          hasLicense: copyInput.hasLicense,
          platform: q.platform,
          language: q.lang,
          hashtags: copyResult.copy.hashtags,
          brief: projectBrief,
        },
        1,
      );

      const guard = await enforceCaptionSimilarityGuard({
        wave1Caption,
        candidateCaption: distinctWave2.caption,
        candidateHook: distinctWave2.hook,
        regenerateOnce: () =>
          buildDistinctSecondWaveCaption(
            {
              repoName: repo.name,
              cardTitle: copyResult.copy.cardTitle,
              cardTagline: copyResult.copy.cardTagline,
              primaryLink,
              repoUrl: projectLinks.sourceUrl,
              hasLicense: copyInput.hasLicense,
              platform: q.platform,
              language: q.lang,
              hashtags: copyResult.copy.hashtags,
              brief: projectBrief,
            },
            2,
          ),
      });

      if (!guard.allowed && !options.dryRun) {
        await notifyDuplicateCaptionBlocked(
          {
            repoFullName: repo.full_name,
            platform: q.platform,
            language: q.lang,
            initialScore: guard.initialSimilarity.score,
            finalScore: guard.finalSimilarity.score,
            threshold: guard.finalSimilarity.threshold,
            runUrl,
          },
          { env, fetchFn: options.notifyFetchFn, logger: log },
        );
      }

      const vMeta = variantMetaMap[q.lang];
      const preferredFmt: PostMediaFormat =
        vMeta?.videos && !vMeta.fallbackToCarousel
          ? 'video'
          : carouselPublicUrls.length >= 2 && q.platform !== 'facebook' && q.platform !== 'x'
            ? 'carousel'
            : 'image';

      plannedWave2Detailed.push({
        platform: q.platform,
        lang: q.lang,
        wave: q.wave,
        notBefore: q.dueAt,
        delayHours: q.delayHours,
        format: preferredFmt,
        hook: guard.hook ?? distinctWave2.hook,
        caption: applyLinkStrategy(guard.caption, { platform: q.platform, wave: 2, lang: q.lang, links: projectLinks }),
        coverImageUrl: wave2CoverUrl,
      });
    }

    const variantScriptSources = Object.values(variantMetaMap)
      .map((v) => v?.scriptSource)
      .filter((s): s is ScriptSource => Boolean(s));
    const aggregateScriptSource: ScriptSource | undefined = variantScriptSources.includes('template')
      ? 'template'
      : variantScriptSources.includes('gemini-fallback-model')
        ? 'gemini-fallback-model'
        : variantScriptSources.includes('gemini')
          ? 'gemini'
          : undefined;

    const draftItem: DraftItem = {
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
      ...(aggregateScriptSource ? { scriptSource: aggregateScriptSource } : {}),
      copy: copyResult.copy,
      xResolvedText,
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
          publicUrl: portraitPublicUrl,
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
          publicUrl: storyPublicUrl,
        },
        carousel: cardsResult.carousel.map((slide, idx) => ({
          fileName: slide.fileName,
          width: slide.width,
          height: slide.height,
          bytes: slide.bytes,
          filePath: slide.filePath,
          publicUrl: carouselPublicUrls[idx]!,
        })),
      },
      ...(topLevelVideos ? { videos: topLevelVideos } : {}),
      languagePlan: {
        secondWaveDelayHours: resolvedPlan.secondWaveDelayHours,
        postingWindowLocal: postingWindow.raw,
        timeZone: postingTimeZone,
        maxPostsPerPlatformPerDay,
        activeAssignments: activeAssignmentsWithCover,
        queuedWave2: plannedWave2Detailed,
        variants: variantMetaMap,
      },
      alreadySucceededPlatforms,
      links: { ...projectLinks, caseStudyStatus: await checkCaseStudyForDraft(projectLinks.caseStudyUrl, willPublishFeed) },
    };
    // Content-addressed media URLs: each link can only resolve to the file rendered in THIS run
    // (404 until published, never an older file at the same path, and no stale CDN cache).
    const versioned = await versionHostedMediaUrls(draftItem, videoBaseUrl);
    if (versioned.rewritten.size > 0) {
      const placeholders = [...versioned.rewritten.values()].filter((u) => u.includes(NOT_RENDERED_MARKER)).length;
      log(
        `[media-version] "${repo.name}": ${versioned.rewritten.size - placeholders} hosted media URL(s) pinned to content hashes, ${placeholders} placeholder(s) for files not rendered in this run${options.dryRun ? ' (dry run renders nothing)' : ''}.`,
      );
    }
    if (willPublishFeed) {
      // After versioning, so the feed links only the exact files rendered in this run.
      versioned.item.feed = buildDraftFeed(versioned.item, projectBrief, linkStrategy.feed.baseUrl);
    }
    items.push(versioned.item);
  }

  const drafts: DraftsFile = {
    version: 1,
    generatedAt: nowIso,
    dryRun: options.dryRun,
    forcedRepo,
    items,
  };

  await mkdir(path.dirname(path.resolve(options.draftsPath)), { recursive: true });
  await writeFile(options.draftsPath, `${JSON.stringify(drafts, null, 2)}\n`, 'utf8');

  const summaryMarkdown = formatPrepareStepSummary(drafts, env);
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
    const hasTemplateFallback =
      firstItem.scriptSource === 'template' ||
      Object.values(firstItem.languagePlan?.variants ?? {}).some((v) => v?.scriptSource === 'template');
    await notifyDraftsReady(
      {
        repoFullName: firstItem.repo.fullName,
        cardTitle: firstItem.copy.cardTitle,
        cardTagline: firstItem.copy.cardTagline,
        previewText: firstItem.xResolvedText,
        portraitUrl: firstItem.cards.portrait.publicUrl,
        landscapeUrl: firstItem.cards.landscape.publicUrl,
        ...(firstItem.scriptSource ? { scriptSource: firstItem.scriptSource } : {}),
        ...(hasTemplateFallback ? { templateFallbackWarning: true } : {}),
        ...(firstItem.copySource === 'fallback'
          ? { copyFallbackReason: firstItem.copyFallbackReason ?? '' }
          : {}),
        ...(firstItem.selectionReason === 'backlog' ? { backlog: true } : {}),
        variantSchedule: buildVariantScheduleSummaries(firstItem),
        finalCaptions: buildFinalCaptionPreviews(firstItem, env),
        ...(firstItem.links ? { links: buildDraftLinksSummary(firstItem, env) } : {}),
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
  options: {
    lang?: VariantLang;
    coverImageUrl?: string;
    forceTemplateVideo?: boolean;
    onFallback?: PlatformPostPayload['onFallback'];
  } = {},
): PlatformPostPayload {
  const { copy } = item;
  const lang = options.lang;

  const baseText = lang
    ? resolvePlatformCaptionForLang(copy, item.xResolvedText, item.repo.primaryLink, platform, lang)
    : ({
        linkedin: copy.linkedin,
        facebook: copy.facebook,
        instagram: copy.instagram,
        x: item.xResolvedText,
        youtube: copy.facebook,
      } satisfies Record<PlatformName, string>)[platform];
  // Decision 19: wave-1 link block (case study / live / source) per brand/link-strategy.json.
  const text = item.links
    ? applyLinkStrategy(baseText, { platform, wave: 1, lang: lang ?? 'en', links: item.links })
    : baseText;

  const variantMeta = lang ? item.languagePlan?.variants[lang] : undefined;
  const blockedByTemplate =
    !options.forceTemplateVideo &&
    (variantMeta?.scriptSource === 'template' || item.scriptSource === 'template');
  const selectedVideos = blockedByTemplate
    ? undefined
    : lang
      ? variantMeta?.fallbackToCarousel
        ? undefined
        : variantMeta?.videos
      : item.videos;

  return {
    repoId: item.repo.id,
    repoName: item.repo.name,
    fullName: item.repo.fullName,
    repoUrl: item.repo.htmlUrl,
    liveUrl: item.repo.liveUrl,
    primaryLink: item.repo.primaryLink,
    text,
    hashtags: copy.hashtags,
    cardTitle: copy.cardTitle,
    cardTagline: copy.cardTagline,
    portraitImagePath: item.cards.portrait.filePath,
    portraitImageUrl: item.cards.portrait.publicUrl,
    landscapeImagePath: item.cards.landscape.filePath,
    landscapeImageUrl: item.cards.landscape.publicUrl,
    ...(options.coverImageUrl ? { coverImageUrl: options.coverImageUrl } : {}),
    carouselSlides: item.cards.carousel?.map((slide, idx) => ({
      filePath: slide.filePath,
      publicUrl: slide.publicUrl,
      altText: `${copy.cardTitle} — Slide ${idx + 1}`,
    })),
    verticalVideo: selectedVideos?.vertical
      ? {
          filePath: selectedVideos.vertical.filePath,
          publicUrl: selectedVideos.vertical.publicUrl,
          bytes: selectedVideos.vertical.bytes,
          durationSec: selectedVideos.vertical.durationSec,
          width: selectedVideos.vertical.width,
          height: selectedVideos.vertical.height,
        }
      : undefined,
    landscapeVideo: selectedVideos?.landscape
      ? {
          filePath: selectedVideos.landscape.filePath,
          publicUrl: selectedVideos.landscape.publicUrl,
          bytes: selectedVideos.landscape.bytes,
          durationSec: selectedVideos.landscape.durationSec,
          width: selectedVideos.landscape.width,
          height: selectedVideos.landscape.height,
        }
      : undefined,
    onFallback: options.onFallback,
  };
}

function formatPlatformFailureReason(error: unknown, env: NodeJS.ProcessEnv): string {
  const raw = redactErrorMessage(error, env);
  const cleaned = raw.replace(/\s+/g, ' ').trim() || 'unknown error';
  return `failed: ${cleaned.slice(0, 240)}`;
}

/**
 * Waits until every hosted media URL in the payload returns HTTP 200 with the right content type
 * before an enabled URL-fetching platform (Facebook, Instagram, LinkedIn fallback) is called.
 * Throws (-> recorded as a platform failure, retryable) when media never becomes reachable.
 */
export async function ensureHostedMediaReady(
  publisher: PlatformPublisher,
  payload: PlatformPostPayload,
  options: PublishOptions,
  env: NodeJS.ProcessEnv,
  log: (message: string) => void,
): Promise<void> {
  if (options.dryRun || options.mediaReady === false) return;
  if (!URL_FETCHING_PLATFORMS.includes(publisher.name) || !publisher.isEnabled(env)) return;
  const urls = collectPayloadMediaUrls(payload);
  if (urls.length === 0) return;
  const result = await waitForMediaUrls(urls, {
    timeoutMs: getMediaReadyTimeoutSeconds(env) * 1000,
    logger: log,
    ...(options.mediaReady ?? {}),
  });
  if (!result.ok) {
    throw new Error(formatMediaNotReadyError(publisher.name, result));
  }
  log(
    `[media-ready][${publisher.name}] ${urls.length} hosted media URL(s) returned 200 with the expected content type (${result.attempts} check(s), ${Math.round(result.waitedMs / 1000)}s).`,
  );
}

export async function runPublish(options: PublishOptions): Promise<PublishResult> {
  const env = options.env ?? process.env;
  const log = options.logger ?? ((msg: string) => console.log(msg));
  const platforms = options.platforms ?? ALL_PLATFORMS;
  const nowIso = options.nowIso ?? new Date().toISOString();
  const caseStudyCheck: CaseStudyChecker = options.caseStudyCheck ?? ((url) => checkCaseStudyUrl(url));
  const caseStudyChecks = new Map<string, ReturnType<CaseStudyChecker>>();

  if (options.requireAutopilotEnabled && !isAutopilotEnabled(env)) {
    const msg = `Kill switch active: AUTOPILOT_ENABLED is "${env.AUTOPILOT_ENABLED ?? '<unset>'}" (must be "true"). Approved run stopped before publishing; nothing was posted.`;
    log(`[publish] ${msg}`);
    const summaryMarkdown = `## Social Autopilot — Publish\n\n**Paused:** ${msg}\n`;
    await appendStepSummary(summaryMarkdown, options.stepSummaryPath);
    if (!options.dryRun) {
      const runUrl = buildGitHubActionsRunUrl(env);
      await sendTelegramMessage(
        [`[social-autopilot] Publish stopped by kill switch`, msg, runUrl ? `Run: ${runUrl}` : null]
          .filter((l): l is string => Boolean(l))
          .join('\n'),
        { env, fetchFn: options.notifyFetchFn, logger: log },
      );
    }
    return {
      killSwitchBlocked: true,
      reports: [],
      hasFailures: false,
      stateUpdated: false,
      queueUpdated: false,
      queuedItems: [],
      summaryMarkdown,
    };
  }

  // A previous run published but could not push its records: never risk posting it twice.
  if (!options.dryRun) {
    const lock = await (options.checkStateLock ?? (() => checkStatePushLock({ env })))();
    if (lock.locked) {
      const msg = `Publishing paused: ${lock.reason}. Approved run stopped before publishing; nothing was posted.`;
      log(`[publish] ${msg}`);
      const summaryMarkdown = `## Social Autopilot — Publish\n\n**Paused:** ${msg}\n`;
      await appendStepSummary(summaryMarkdown, options.stepSummaryPath);
      const runUrl = buildGitHubActionsRunUrl(env);
      await sendTelegramMessage(
        [`[social-autopilot] Publish stopped: state push lock`, msg, lock.issueUrl ? `Issue: ${lock.issueUrl}` : null, runUrl ? `Run: ${runUrl}` : null]
          .filter((l): l is string => Boolean(l))
          .join('\n'),
        { env, fetchFn: options.notifyFetchFn, logger: log },
      );
      return {
        statePushLocked: true,
        reports: [],
        hasFailures: false,
        stateUpdated: false,
        queueUpdated: false,
        queuedItems: [],
        summaryMarkdown,
      };
    }
  }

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
  const queuePath = resolveQueuePathForRun(options.queuePath, options.statePath, env);
  let queueFile = await loadQueue(queuePath);
  const reports: RepoPublishReport[] = [];
  const allQueuedItems: QueueItem[] = [];
  let hasFailures = false;
  let anyStateUpdated = false;
  let anyQueueUpdated = false;

  const skipRepos = options.skipRepos ?? loadSkipRepos({ env });
  for (const item of parsedDrafts.data.items) {
    // Defence in depth: a drafts artifact can never publish a permanently skipped repo
    if (isRepoSkipped(skipRepos, item.repo.fullName)) {
      log(formatSkipLog('publish', item.repo.fullName, skipRepos));
      continue;
    }
    const existingRecord = postedState[String(item.repo.id)];
    const results: PlatformExecutionRecord[] = [];
    const attemptedStatuses: PlatformStatuses = {};
    const attemptedFormats: PlatformFormatStatuses = {};
    const enqueueItems: QueuedVariantPost[] = [];
    const completeItems: Array<{ platform: PlatformName; lang: VariantLang }> = [];
    const planBQueueSeeds: NewQueueItemSeed[] = [];
    const wave1OccupiedSlots: ExistingScheduledSlot[] = [];
    const runUrl = buildGitHubActionsRunUrl(env);
    const hasLanguagePlan = Boolean(item.languagePlan);
    const postingWindow = parsePostingWindow(
      item.languagePlan?.postingWindowLocal ?? getPostingWindowLocalEnv(env),
    );
    const postingTimeZone = validateTimeZone(
      item.languagePlan?.timeZone ?? getPostingTimeZoneEnv(env),
    );
    const maxPostsPerDay =
      item.languagePlan?.maxPostsPerPlatformPerDay ??
      parseMaxPostsPerPlatformPerDay(getMaxPostsPerPlatformPerDayEnv(env));

    // Enforce max 1 language variant per platform in this run
    const activeByPlatform = new Map<
      PlatformName,
      NonNullable<DraftItem['languagePlan']>['activeAssignments'][number]
    >();
    for (const assignment of item.languagePlan?.activeAssignments ?? []) {
      if (!activeByPlatform.has(assignment.platform)) {
        activeByPlatform.set(assignment.platform, assignment);
      }
    }

    const buildWave2Seed = (
      platform: PlatformName,
      wave1Lang: VariantLang,
      wave1Caption: string,
      wave1PostUrl: string | undefined,
      nextWave: NonNullable<DraftItem['languagePlan']>['queuedWave2'][number],
    ): NewQueueItemSeed => {
      const vMeta = item.languagePlan?.variants[nextWave.lang];
      const useVideos = vMeta?.videos && !vMeta.fallbackToCarousel ? vMeta.videos : undefined;
      const preferredFmt: PostMediaFormat =
        nextWave.format ??
        (useVideos
          ? 'video'
          : item.cards.carousel && item.cards.carousel.length >= 2 && platform !== 'facebook' && platform !== 'x'
            ? 'carousel'
            : 'image');
      const fallbackCaption =
        nextWave.caption?.trim() ||
        resolvePlatformCaptionForLang(
          item.copy,
          item.xResolvedText,
          item.repo.primaryLink,
          platform,
          nextWave.lang,
        );
      return {
        repo: item.repo.name,
        repoId: item.repo.id,
        fullName: item.repo.fullName,
        platform,
        language: nextWave.lang,
        format: preferredFmt,
        earliestIso: addHoursIso(nowIso, nextWave.delayHours),
        createdAt: nowIso,
        wave: nextWave.wave,
        wave1Language: wave1Lang,
        wave1PostUrl,
        wave1Caption,
        hook: nextWave.hook,
        caption: fallbackCaption,
        coverImageUrl:
          nextWave.coverImageUrl ??
          item.cards.carousel?.[1]?.publicUrl ??
          item.cards.portrait.publicUrl,
        primaryLink: item.repo.primaryLink,
        repoUrl: item.repo.htmlUrl,
        liveUrl: item.repo.liveUrl,
        cardTitle: item.copy.cardTitle,
        cardTagline: item.copy.cardTagline,
        hashtags: item.copy.hashtags,
        portraitImagePath: item.cards.portrait.filePath,
        portraitImageUrl: item.cards.portrait.publicUrl,
        landscapeImagePath: item.cards.landscape.filePath,
        landscapeImageUrl: item.cards.landscape.publicUrl,
        carouselSlideUrls: item.cards.carousel?.map((s) => s.publicUrl),
        verticalVideoPath: useVideos?.vertical?.filePath,
        verticalVideoUrl: useVideos?.vertical?.publicUrl,
        verticalVideoDurationSec: useVideos?.vertical?.durationSec,
        verticalVideoBytes: useVideos?.vertical?.bytes,
        landscapeVideoPath: useVideos?.landscape?.filePath,
        landscapeVideoUrl: useVideos?.landscape?.publicUrl,
        landscapeVideoDurationSec: useVideos?.landscape?.durationSec,
        landscapeVideoBytes: useVideos?.landscape?.bytes,
      };
    };

    for (const unguardedPublisher of platforms) {
      // Never publish a caption that contains a writer note (blocked = recorded as a failure).
      const rawPublisher = withInstructionCaptionGuard(unguardedPublisher, {
        onBlocked: async (hits) => {
          await sendTelegramMessage(
            `[social-autopilot] Caption blocked (${unguardedPublisher.name}, ${item.repo.fullName}): instruction-style phrasing, nothing was posted. ${formatInstructionHits(hits)}`,
            { env, fetchFn: options.notifyFetchFn, logger: log },
          ).catch(() => undefined);
        },
      });
      const publisher = options.platformDuplicateGuard
        ? withPlatformDuplicateGuard(rawPublisher, {
            fetchFn: options.platformDuplicateFetchFn,
            onDuplicate: async (r) => {
              await sendTelegramMessage(
                `[social-autopilot] Duplicate prevented (${rawPublisher.name}, ${item.repo.fullName}): ${r.reason}. Recorded as posted; nothing new was published.`,
                { env, fetchFn: options.notifyFetchFn, logger: log },
              );
            },
          })
        : rawPublisher;
      if (!publisher.isEnabled(env)) {
        results.push({
          platform: publisher.name,
          action: 'disabled',
          detail: `${publisher.envFlag} is not set to "true"`,
        });
        continue;
      }

      if (hasLanguagePlan) {
        const assignment = activeByPlatform.get(publisher.name);
        if (!assignment) {
          // Only claim "already-posted" when state really holds an ok record for this platform.
          // Otherwise the platform was simply not in this run's language plan (e.g. its ENABLE_*
          // flag was false in the prepare job but true in the publish job's environment).
          const stateHasOk = existingRecord?.platforms?.[publisher.name] === 'ok';
          const pendingFuture = item.languagePlan?.queuedWave2.find(
            (q) => q.platform === publisher.name,
          );
          if (stateHasOk) {
            results.push({
              platform: publisher.name,
              action: 'already-posted',
              stateStatus: 'ok',
              detail: pendingFuture
                ? `current wave already posted; wave ${pendingFuture.wave} (${pendingFuture.lang}) queued after ${pendingFuture.notBefore}`
                : 'all planned language variants already recorded as ok in state/posted.json',
            });
          } else {
            log(
              `[${publisher.name}] ${publisher.envFlag}=true in this job, but "${item.repo.fullName}" has no ${publisher.name} assignment in the prepared language plan (it was not enabled when the plan was prepared); nothing posted or recorded.`,
            );
            results.push({
              platform: publisher.name,
              action: 'not-planned',
              detail: `not in this run's language plan (${publisher.envFlag} was not enabled at prepare time); nothing posted, nothing recorded in state/posted.json`,
            });
          }
          continue;
        }

        const lang = assignment.lang;
        if (isPlatformVariantSucceeded(existingRecord, publisher.name, lang)) {
          log(
            `[IDEMPOTENT][${publisher.name}:${lang}] Skipping "${item.repo.fullName}" — variant "${lang}" already marked "ok" in state.`,
          );
          results.push({
            platform: publisher.name,
            lang,
            action: 'already-posted',
            stateStatus: 'ok',
            detail: `variant "${lang}" already recorded as ok in state/posted.json`,
          });
          continue;
        }

        const payload = buildPayloadForPlatform(item, publisher.name, {
          lang,
          coverImageUrl: assignment.coverImageUrl,
          forceTemplateVideo: isForceTemplateVideo(env),
          onFallback: async (fallbackEvent) => {
            if (!options.dryRun) {
              await notifyFormatFallback(
                {
                  repoFullName: item.repo.fullName,
                  platform: fallbackEvent.platform,
                  fromFormat: `${fallbackEvent.fromFormat}:${lang}`,
                  toFormat: `${fallbackEvent.toFormat}:${lang}`,
                  reason: fallbackEvent.reason,
                  runUrl,
                },
                { env, fetchFn: options.notifyFetchFn, logger: log },
              );
            }
          },
        });

        if (item.selectionReason === 'backlog') {
          // Phase E1: never posted at approval time. Both waves go into the queue, inside the
          // posting window; the queue re-checks BACKLOG_ENABLED and the "new repo today" rule.
          if (!isBacklogEnabled(env)) {
            results.push({
              platform: publisher.name,
              lang,
              action: 'not-planned',
              detail: 'backlog item: BACKLOG_ENABLED is not "true"; nothing queued or posted',
            });
            continue;
          }
          const wave1Seed = buildWave2Seed(publisher.name, lang, payload.text, undefined, {
            platform: publisher.name,
            lang,
            wave: 1,
            notBefore: nowIso,
            delayHours: 1,
            caption: payload.text,
            coverImageUrl: assignment.coverImageUrl,
          });
          planBQueueSeeds.push({
            ...wave1Seed,
            earliestIso: nowIso,
            wave1Language: undefined,
            wave1Caption: undefined,
            wave1PostUrl: undefined,
            source: 'backlog',
          });
          const backlogWave2 = item.languagePlan?.queuedWave2.find(
            (q) => q.platform === publisher.name && q.lang !== lang,
          );
          if (backlogWave2 && !isPlatformVariantSucceeded(existingRecord, publisher.name, backlogWave2.lang)) {
            planBQueueSeeds.push({
              ...buildWave2Seed(publisher.name, lang, payload.text, undefined, backlogWave2),
              source: 'backlog',
            });
          }
          results.push({
            platform: publisher.name,
            lang,
            action: 'queued',
            detail: 'backlog: queued into the posting window (not posted at approval time)',
          });
          continue;
        }

        try {
          // Decision 19: never post a dead case-study link; drop it and keep the live/source link.
          if (!options.dryRun && item.links) {
            const safe = await applyCaseStudyFailSafe(payload.text, {
              caseStudyBaseUrl: item.links.caseStudyUrl,
              check: caseStudyCheck,
              cache: caseStudyChecks,
            });
            if (safe.dropped) {
              payload.text = safe.text;
              log(`[case-study][${publisher.name}:${lang}] ${safe.dropped.url} did not return 200 (${safe.dropped.result.detail ?? ''}); link dropped.`);
              await sendTelegramMessage(
                formatCaseStudyDroppedMessage({
                  repoFullName: item.repo.fullName,
                  platform: publisher.name,
                  lang,
                  wave: 1,
                  url: safe.dropped.url,
                  result: safe.dropped.result,
                  runUrl,
                }),
                { env, fetchFn: options.notifyFetchFn, logger: log },
              );
            }
          }
          await ensureHostedMediaReady(publisher, payload, options, env, log);
          const outcome = await publisher.publish(payload, {
            dryRun: options.dryRun,
            env,
            logger: log,
          });

          if (outcome.status === 'skipped') {
            results.push({
              platform: publisher.name,
              lang,
              action: 'disabled',
              detail: outcome.reason,
            });
          } else if (options.dryRun || outcome.dryRun) {
            wave1OccupiedSlots.push({ platform: publisher.name, dueAt: nowIso });
            const nextQueued = item.languagePlan?.queuedWave2.find(
              (q) => q.platform === publisher.name && q.lang !== lang,
            );
            if (
              nextQueued &&
              !isPlatformVariantSucceeded(existingRecord, publisher.name, nextQueued.lang)
            ) {
              planBQueueSeeds.push(
                buildWave2Seed(publisher.name, lang, payload.text, undefined, nextQueued),
              );
            }
            results.push({
              platform: publisher.name,
              lang,
              action: 'dry-run',
              format: outcome.format,
              detail: outcome.detail,
              ...(nextQueued
                ? { queuedNext: { lang: nextQueued.lang, notBefore: nextQueued.notBefore } }
                : {}),
            });
          } else {
            attemptedStatuses[publisher.name] = 'ok';
            wave1OccupiedSlots.push({ platform: publisher.name, dueAt: nowIso });
            const publishedFormat: PostMediaFormat = outcome.format ?? 'image';
            const formatRecord: FormatStatusMap = {
              ...(attemptedFormats[publisher.name] ?? {}),
              [formatVariantKey(publishedFormat, lang)]: 'ok',
            };
            if (outcome.fallbackFrom) {
              formatRecord[formatVariantKey(outcome.fallbackFrom.format, lang)] = `failed: ${redactText(
                outcome.fallbackFrom.reason,
                env,
              ).slice(0, 200)}`;
            }
            attemptedFormats[publisher.name] = formatRecord;
            completeItems.push({ platform: publisher.name, lang });

            // Queue Wave 2 for this platform ONLY after current wave succeeded (staggered, never same-run)
            const nextWave = item.languagePlan?.queuedWave2.find(
              (q) => q.platform === publisher.name && q.lang !== lang,
            );
            if (
              nextWave &&
              !isPlatformVariantSucceeded(existingRecord, publisher.name, nextWave.lang)
            ) {
              planBQueueSeeds.push(
                buildWave2Seed(publisher.name, lang, payload.text, outcome.postUrl, nextWave),
              );
            }

            results.push({
              platform: publisher.name,
              lang,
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
            attemptedFormats[publisher.name] = {
              ...(attemptedFormats[publisher.name] ?? {}),
              [formatVariantKey(failedFormat, lang)]: failureStatus,
            };
          }
          log(
            `[ERROR][${publisher.name}:${lang}] Failed for "${item.repo.fullName}": ${failureStatus}`,
          );
          results.push({
            platform: publisher.name,
            lang,
            action: 'failed',
            stateStatus: options.dryRun ? undefined : failureStatus,
            detail: failureStatus,
          });
        }
        continue;
      }

      // Legacy path (for drafts.json without `languagePlan`, keeping full backwards compatibility)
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

      const payload = buildPayloadForPlatform(item, publisher.name, {
        forceTemplateVideo: isForceTemplateVideo(env),
        onFallback: async (fallbackEvent) => {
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
        },
      });
      try {
        await ensureHostedMediaReady(publisher, payload, options, env, log);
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
          const formatRecord: FormatStatusMap = {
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

    // Schedule Plan B Wave-2 queue items (Asia/Karachi window + jitter + daily cap across all repos)
    const scheduledPlanB = buildScheduledQueueItems(queueFile, planBQueueSeeds, {
      window: postingWindow,
      timeZone: postingTimeZone,
      maxPostsPerPlatformPerDay: maxPostsPerDay,
      extraOccupiedSlots: wave1OccupiedSlots,
      rng: options.rng,
    });
    const itemQueuedWave2 = scheduledPlanB.added;
    allQueuedItems.push(...itemQueuedWave2);

    const isBacklogItem = item.selectionReason === 'backlog';
    for (const qItem of itemQueuedWave2) {
      // Backlog items live only in state/queue.json (never in the legacy record.queue).
      if (!isBacklogItem) {
        enqueueItems.push({
          platform: qItem.platform,
          lang: qItem.language,
          notBefore: qItem.dueAt,
          queuedAt: qItem.createdAt,
          wave: qItem.wave,
        });
      }
      const row = results.find((r) => r.platform === qItem.platform);
      if (row) {
        row.queuedNext = { lang: qItem.language, notBefore: qItem.dueAt };
      }
      if (options.dryRun) {
        log(
          `[DRY_RUN][queue] Would schedule "${qItem.id}" (${qItem.platform}:${qItem.language}, ${qItem.format}) for ${formatLocalDateTime(qItem.dueAt, postingTimeZone)} | UTC: ${qItem.dueAt}`,
        );
      }
    }

    const attemptedCount = Object.keys(attemptedStatuses).length;
    const hasNewLiveSuccess = Object.values(attemptedStatuses).some((status) => status === 'ok');
    const alreadyHasLiveSuccess = Object.values(existingRecord?.platforms ?? {}).some(
      (status) => status === 'ok',
    );
    const backlogQueued = isBacklogItem && !options.dryRun && itemQueuedWave2.length > 0;
    const shouldPersistState =
      (!options.dryRun && attemptedCount > 0 && (hasNewLiveSuccess || alreadyHasLiveSuccess)) || backlogQueued;
    let itemStateUpdated = false;

    if (shouldPersistState) {
      postedState = mergePublishResultsIntoState(
        postedState,
        item.repo.id,
        item.repo.name,
        attemptedStatuses,
        nowIso,
        env,
        attemptedFormats,
        enqueueItems.length > 0 || completeItems.length > 0
          ? { enqueue: enqueueItems, complete: completeItems }
          : undefined,
      );
      if (backlogQueued) {
        const key = String(item.repo.id);
        postedState = { ...postedState, [key]: { ...postedState[key]!, backlogQueuedAt: nowIso } };
      }
      await saveState(options.statePath, postedState);
      itemStateUpdated = true;
      anyStateUpdated = true;

      if (itemQueuedWave2.length > 0) {
        queueFile = scheduledPlanB.nextQueue;
        await saveQueue(queuePath, queueFile);
        anyQueueUpdated = true;
      }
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

    if (itemQueuedWave2.length > 0) {
      await notifyPlanBApproved(
        {
          repoFullName: report.fullName,
          dryRun: options.dryRun,
          timeZone: postingTimeZone,
          wave1Results: report.results.map((row) => ({
            platform: row.platform,
            lang: row.lang,
            action: row.action,
            detail: row.detail,
            postUrl: row.postUrl,
            queuedNext: row.queuedNext,
          })),
          wave2Queued: itemQueuedWave2.map((q) => ({
            id: q.id,
            repo: q.repo,
            platform: q.platform,
            language: q.language,
            format: q.format,
            dueAt: q.dueAt,
            hook: q.hook,
          })),
          runUrl,
        },
        { env, fetchFn: options.notifyFetchFn, logger: log },
      );
    } else {
      await notifyPublished(
        {
          repoFullName: report.fullName,
          dryRun: options.dryRun,
          results: report.results.map((row) => ({
            platform: row.platform,
            lang: row.lang,
            action: row.action,
            detail: row.detail,
            postUrl: row.postUrl,
            queuedNext: row.queuedNext,
          })),
          runUrl,
        },
        { env, fetchFn: options.notifyFetchFn, logger: log },
      );
    }

    const failedRows = report.results.filter((row) => row.action === 'failed');
    if (failedRows.length > 0) {
      await notifyFailed(
        {
          workflow: env.GITHUB_WORKFLOW?.trim() || 'Announce New Repos',
          job: env.GITHUB_JOB?.trim() || 'publish',
          reason: failedRows
            .map((row) => `${row.platform}${row.lang ? `:${row.lang}` : ''}: ${row.detail}`)
            .join('; '),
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
    queueUpdated: anyQueueUpdated,
    queuedItems: allQueuedItems,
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
  const queuePath = getQueueFilePath();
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
      queuePath,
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
    queuePath,
    draftsPath: cli.draftsPath,
    dryRun,
    stepSummaryPath,
    requireAutopilotEnabled:
      process.env.REQUIRE_AUTOPILOT_ENABLED?.trim().toLowerCase() === 'true',
    platformDuplicateGuard: true,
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
