import { access, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { computeBriefHash, type ProjectBrief } from './brief.js';
import { isSyncQaError } from './sync-qa.js';
import { sanitizeRepoSlug } from './card.js';
import type { GeneratedCopy } from './copy.js';
import type { GeminiRetryOptions } from './gemini.js';
import type { FetchLike } from './github.js';
import {
  getAlternateVariantLang,
  type VariantLang,
} from './lang-plan.js';
import { buildHostedMediaUrl } from './media-host.js';
import type { PlatformName } from './platforms/types.js';
import { redactErrorMessage } from './redact.js';
import { resolveNarrationScript } from './approved-script.js';
import {
  isUrduVoiceLanguage,
  shouldSkipTtsForTemplateScript,
  type NarrationScript,
  type ScriptSource,
} from './script.js';
import {
  captureLiveSiteVideos,
  renderRepoVideos,
  type CaptionScriptMode,
  type CaptureLiveSiteOptions,
  type LiveCaptureResult,
  type RenderRepoVideosResult,
} from './video.js';
import {
  buildVoiceProvenance,
  DEFAULT_MEDIA_DIR,
  doesVoiceMetadataMatchSettings,
  formatVoiceProvenanceSummary,
  generateRepoVoiceover,
  readMeasuredSpeakingWpm,
  TtsCallBudget,
  type CaptionAlignMode,
  isTtsUnavailableError,
  detectTtsQuota,
  type CommandRunner,
  type EdgeTtsProviderOptions,
  type GeminiTtsProviderOptions,
  type PiperTtsProviderOptions,
  type RepoVoiceoverMetadata,
  type TtsProvider,
  type VoiceFallbackDetail,
  type VoiceProviderMode,
  type VoiceProvenance,
  type VoiceSettingsFingerprint,
  type WordTimestamp,
} from './voice.js';

export const DEFAULT_MAX_VARIANT_RENDER_MS = 12 * 60 * 1000; // 12m guard inside 20m CI job timeout

export interface DiscoveredVideoAsset {
  fileName: string;
  filePath: string;
  publicUrl: string;
  bytes?: number;
  durationSec?: number;
  width?: number;
  height?: number;
}

export interface VariantVideoSet {
  vertical?: DiscoveredVideoAsset;
  landscape?: DiscoveredVideoAsset;
  teaser?: DiscoveredVideoAsset;
}

export interface VariantRenderArtifact {
  lang: VariantLang;
  status: 'ready' | 'fallback' | 'failed' | 'cards-only';
  scriptSource?: ScriptSource;
  scriptFallbackReason?: string;
  captionScriptMode?: CaptionScriptMode;
  captionFallbackReason?: string;
  voiceProvider?: string;
  voiceName?: string;
  voiceModel?: string;
  voiceCacheHit?: boolean;
  voiceFallbackUsed?: boolean;
  voiceFallbackReasons?: VoiceFallbackDetail[];
  voiceProvenance?: VoiceProvenance;
  captionTextPath?: string;
  videos?: VariantVideoSet;
  captionsByPlatform: Record<PlatformName, string>;
  fallbackToLang?: VariantLang;
  fallbackToCarousel?: boolean;
  /** Gemini TTS failed or is no longer free: video skipped, cards posted (never another voice). */
  ttsUnavailable?: boolean;
  /** Gemini TTS answered HTTP 429: whether it is the daily quota and when it should be back. */
  ttsQuota?: { daily: boolean; resetAt?: string };
  /** Captions failed the sync-QA gate (or the aligner could not run): video skipped, cards posted. */
  syncQaFailed?: boolean;
  error?: string;
}

export interface VariantFallbackAlert {
  repoFullName: string;
  failedLang: VariantLang;
  fallbackMode: 'other-language-video' | 'carousel';
  fallbackLang?: VariantLang;
  reason: string;
  /** True when the video was skipped because Gemini TTS was unavailable. */
  ttsUnavailable?: boolean;
  /** Set when the TTS failure was an HTTP 429 (quota): when the quota should be back (ISO time). */
  ttsQuota?: { daily: boolean; resetAt?: string };
  /** Video skipped because the captions failed the sync-QA gate or the aligner could not run. */
  syncQaFailed?: boolean;
}

export function resolvePlatformCaptionForLang(
  copy: Pick<
    GeneratedCopy,
    'linkedin' | 'facebook' | 'instagram' | 'x' | 'cardTitle' | 'cardTagline'
  > & {
    facebookRomanUrdu?: string;
    instagramRomanUrdu?: string;
  },
  xResolvedText: string,
  primaryLink: string,
  platform: PlatformName,
  lang: VariantLang,
): string {
  if (lang === 'en') {
    switch (platform) {
      case 'linkedin':
        return copy.linkedin;
      case 'facebook':
        return copy.facebook;
      case 'instagram':
        return copy.instagram;
      case 'x':
        return xResolvedText;
      case 'youtube':
        return copy.facebook;
    }
  }

  // Urdu / Roman-Urdu variant captions
  switch (platform) {
    case 'facebook':
      return copy.facebookRomanUrdu?.trim() || copy.facebook;
    case 'instagram':
      return copy.instagramRomanUrdu?.trim() || copy.instagram;
    case 'youtube':
      return copy.facebookRomanUrdu?.trim() || copy.facebook;
    case 'linkedin': {
      const roman = copy.facebookRomanUrdu?.trim();
      if (!roman) return copy.linkedin;
      return roman.includes(primaryLink) ? roman : `${roman}\n\n${primaryLink}`;
    }
    case 'x': {
      const roman = copy.facebookRomanUrdu?.trim();
      if (!roman) return xResolvedText;
      const cleaned = roman.replace(/https?:\/\/\S+/gi, '').replace(/\s+/g, ' ').trim();
      const maxSummary = Math.max(20, 275 - primaryLink.length - 1);
      const snippet =
        cleaned.length > maxSummary ? `${cleaned.slice(0, maxSummary - 3).trimEnd()}...` : cleaned;
      return `${snippet} ${primaryLink}`;
    }
  }
}

export function buildPlatformCaptionsForLang(
  copy: Parameters<typeof resolvePlatformCaptionForLang>[0],
  xResolvedText: string,
  primaryLink: string,
  lang: VariantLang,
): Record<PlatformName, string> {
  return {
    linkedin: resolvePlatformCaptionForLang(copy, xResolvedText, primaryLink, 'linkedin', lang),
    facebook: resolvePlatformCaptionForLang(copy, xResolvedText, primaryLink, 'facebook', lang),
    instagram: resolvePlatformCaptionForLang(copy, xResolvedText, primaryLink, 'instagram', lang),
    x: resolvePlatformCaptionForLang(copy, xResolvedText, primaryLink, 'x', lang),
    youtube: resolvePlatformCaptionForLang(copy, xResolvedText, primaryLink, 'youtube', lang),
  };
}

async function statVideoAsset(
  filePath: string,
  hostedRelativeFile: string,
  repoName: string,
  videoBaseUrl: string,
  defaultWidth: number,
  defaultHeight: number,
  durationSec?: number,
): Promise<DiscoveredVideoAsset | undefined> {
  try {
    const info = await stat(filePath);
    if (info.isFile() && info.size > 0) {
      return {
        fileName: path.basename(filePath),
        filePath,
        publicUrl: buildHostedMediaUrl(videoBaseUrl, 'media', repoName, hostedRelativeFile),
        bytes: info.size,
        width: defaultWidth,
        height: defaultHeight,
        ...(durationSec !== undefined ? { durationSec } : {}),
      };
    }
  } catch {
    // Video not present
  }
  return undefined;
}

/**
 * Discovers rendered videos for a specific language variant under `media/<repo>/<lang>/`,
 * with backwards-compatible fallback to legacy flat `media/<repo>/` when `lang === 'en'`
 * (or when `media/<repo>/video.json` explicitly matches `lang`).
 */
export async function discoverVariantVideos(
  mediaRoot: string,
  repoName: string,
  lang: VariantLang,
  videoBaseUrl: string,
): Promise<{
  videos?: VariantVideoSet;
  scriptSource?: ScriptSource;
  captionScriptMode?: CaptionScriptMode;
  captionFallbackReason?: string;
  captionTextPath?: string;
}> {
  const slug = sanitizeRepoSlug(repoName);
  const variantDir = path.join(path.resolve(mediaRoot), slug, lang);

  let manifest: Partial<RenderRepoVideosResult> | null = null;
  try {
    manifest = JSON.parse(await readFile(path.join(variantDir, 'video.json'), 'utf8')) as Partial<RenderRepoVideosResult>;
  } catch {
    // No manifest in variant dir
  }

  const [v, l, t] = await Promise.all([
    statVideoAsset(
      path.join(variantDir, 'vertical.mp4'),
      `${lang}/vertical.mp4`,
      repoName,
      videoBaseUrl,
      1080,
      1920,
      manifest?.vertical?.durationSec,
    ),
    statVideoAsset(
      path.join(variantDir, 'landscape.mp4'),
      `${lang}/landscape.mp4`,
      repoName,
      videoBaseUrl,
      1920,
      1080,
      manifest?.landscape?.durationSec,
    ),
    statVideoAsset(
      path.join(variantDir, 'teaser-15s.mp4'),
      `${lang}/teaser-15s.mp4`,
      repoName,
      videoBaseUrl,
      1080,
      1920,
      manifest?.teaser?.durationSec,
    ),
  ]);

  if (v || l || t) {
    let captionTextPath: string | undefined;
    try {
      await access(path.join(variantDir, 'caption.txt'));
      captionTextPath = path.join(variantDir, 'caption.txt');
    } catch {
      // Optional
    }
    return {
      videos: {
        ...(v ? { vertical: v } : {}),
        ...(l ? { landscape: l } : {}),
        ...(t ? { teaser: t } : {}),
      },
      scriptSource: manifest?.scriptSource,
      captionScriptMode: manifest?.captionScriptMode,
      captionFallbackReason: manifest?.captionFallbackReason,
      captionTextPath,
    };
  }

  // Backwards-compatible fallback: check legacy flat media/<repo>/
  const legacyDir = path.join(path.resolve(mediaRoot), slug);
  let legacyMatches = lang === 'en';
  try {
    const legacyManifest = JSON.parse(
      await readFile(path.join(legacyDir, 'video.json'), 'utf8'),
    ) as Partial<RenderRepoVideosResult>;
    if (legacyManifest.language) {
      legacyMatches =
        (legacyManifest.language === 'en' && lang === 'en') ||
        (legacyManifest.language !== 'en' && lang === 'ur');
    }
  } catch {
    // No legacy manifest; default legacy flat files to original 'en' variant
  }

  if (!legacyMatches) {
    return {};
  }

  const [lv, ll, lt] = await Promise.all([
    statVideoAsset(path.join(legacyDir, 'vertical.mp4'), 'vertical.mp4', repoName, videoBaseUrl, 1080, 1920),
    statVideoAsset(path.join(legacyDir, 'landscape.mp4'), 'landscape.mp4', repoName, videoBaseUrl, 1920, 1080),
    statVideoAsset(path.join(legacyDir, 'teaser-15s.mp4'), 'teaser-15s.mp4', repoName, videoBaseUrl, 1080, 1920),
  ]);

  if (lv || ll || lt) {
    return {
      videos: {
        ...(lv ? { vertical: lv } : {}),
        ...(ll ? { landscape: ll } : {}),
        ...(lt ? { teaser: lt } : {}),
      },
    };
  }

  return {};
}

/**
 * Loads an existing variant voiceover ONLY when its recorded sidecar metadata (`voice.json`
 * next to the audio) strictly matches ALL 6 current voice settings:
 * `provider`, `voice`, `model`, `rate`, `pitch`, and `spokenTextHash`.
 * Any mismatch or missing field returns `null` so the caller regenerates fresh audio.
 */
export async function tryLoadExistingVariantVoiceover(
  mediaDir: string,
  repoSlug: string,
  lang: VariantLang,
  expected: VoiceSettingsFingerprint,
): Promise<{ voiceoverPath: string; metadata: RepoVoiceoverMetadata } | null> {
  const dir = path.join(path.resolve(mediaDir), repoSlug, lang);
  const metaPath = path.join(dir, 'voice.json');
  const mp3Path = path.join(dir, 'voice.mp3');
  const wavPath = path.join(dir, 'voice.wav');
  try {
    const raw = await readFile(metaPath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<RepoVoiceoverMetadata>;
    const langMatches =
      parsed.version === 1 &&
      Boolean(parsed.script?.fullScript) &&
      ((lang === 'en' && parsed.language === 'en') ||
        (lang === 'ur' && (parsed.language === 'ur' || parsed.language === 'roman-ur')));
    if (!langMatches) return null;

    const fingerprintCheck = doesVoiceMetadataMatchSettings(parsed, expected);
    if (!fingerprintCheck.matches) {
      return null;
    }

    for (const audioCandidate of [mp3Path, wavPath]) {
      try {
        await access(audioCandidate);
        return { voiceoverPath: audioCandidate, metadata: parsed as RepoVoiceoverMetadata };
      } catch {
        // try next audio format
      }
    }
  } catch {
    // not cached in this dir
  }
  return null;
}

export interface RenderLanguageVariantsInput {
  repoName: string;
  repoOwner: string;
  fullName: string;
  repoUrl: string;
  homepageUrl: string | null;
  primaryLink: string;
  brief: ProjectBrief;
  copy: Pick<
    GeneratedCopy,
    'linkedin' | 'facebook' | 'instagram' | 'x' | 'cardTitle' | 'cardTagline'
  > & {
    facebookRomanUrdu?: string;
    instagramRomanUrdu?: string;
  };
  xResolvedText: string;
  languages: readonly VariantLang[];
  /** Phase E1: narrate as an older project (see isBacklogFramed). */
  isBacklog?: boolean;
}

export interface RenderLanguageVariantsOptions {
  mediaDir?: string;
  cardsDir?: string;
  fontsDir?: string;
  videoBaseUrl: string;
  dryRun?: boolean;
  skipCapture?: boolean;
  forceVoice?: boolean;
  refreshVoice?: boolean;
  /** Ignore committed brand/approved-scripts/<repo>/<lang>.json and generate a new script */
  regenScript?: boolean;
  /** Override for the approved-scripts directory (tests) */
  approvedScriptsDir?: string;
  noAi?: boolean;
  geminiApiKey?: string;
  geminiModel?: string;
  geminiFallbackModel?: string;
  geminiRetryOptions?: GeminiRetryOptions;
  /** When true, allows rendering video even when narration script fell back to deterministic template */
  forceTemplateVideo?: boolean;
  providerMode?: VoiceProviderMode;
  providerEn?: VoiceProviderMode;
  providerUr?: VoiceProviderMode;
  explicitProviderMode?: VoiceProviderMode;
  providersByLang?: Partial<Record<VariantLang, readonly TtsProvider[]>>;
  /**
   * Published videos (Announce): voice with Gemini TTS only. If it fails, the variant skips the
   * video and falls back to cards (not another language's video, not Edge/Piper).
   */
  geminiOnlyTts?: boolean;
  voiceOverride?: string;
  voiceRate?: string;
  voicePitch?: string;
  pronunciationPath?: string;
  captionAlign?: CaptionAlignMode;
  /** CAPTION_ALIGN=aligner: python binary and faster-whisper model for tools/align.py. */
  alignerOptions?: { pythonBin?: string; model?: string };
  urduCaptionScriptMode?: 'auto' | 'urdu' | 'roman';
  edgeOptions?: EdgeTtsProviderOptions;
  piperOptions?: PiperTtsProviderOptions;
  geminiTtsOptions?: GeminiTtsProviderOptions;
  musicTrack?: string;
  avatarPath?: string;
  avatarClipPath?: string;
  allowedOwner?: string;
  ffmpegPath?: string;
  ttsBudget?: TtsCallBudget;
  maxTotalRenderMs?: number;
  nowFn?: () => number;
  fetchFn?: FetchLike;
  runCommand?: CommandRunner;
  captureFn?: CaptureLiveSiteOptions['captureFn'];
  onProgress?: (message: string) => void;
  onVariantFallback?: (alert: VariantFallbackAlert) => void | Promise<void>;
}

export interface RenderLanguageVariantsResult {
  variants: Partial<Record<VariantLang, VariantRenderArtifact>>;
  ttsCallsUsed: number;
  geminiTtsCallsUsed: number;
  fallbackAlerts: VariantFallbackAlert[];
}

/**
 * Renders requested language variants (`en`, `ur`) strictly SEQUENTIALLY into
 * `media/<repo>/<lang>/`, sharing cached briefs, cached audio, a single live Playwright
 * capture, a per-run TTS call cap, and a total render time guard.
 *
 * If one variant fails, falls back cleanly to the other rendered language's video (if
 * available) or to the carousel/branded cards, emitting a fallback alert.
 */
export async function renderLanguageVariants(
  input: RenderLanguageVariantsInput,
  options: RenderLanguageVariantsOptions,
): Promise<RenderLanguageVariantsResult> {
  const slug = sanitizeRepoSlug(input.repoName);
  const mediaDir = path.resolve(options.mediaDir ?? DEFAULT_MEDIA_DIR);
  const ttsBudget = options.ttsBudget ?? new TtsCallBudget();
  const maxTotalRenderMs = options.maxTotalRenderMs ?? DEFAULT_MAX_VARIANT_RENDER_MS;
  const nowFn = options.nowFn ?? (() => Date.now());
  const startedAt = nowFn();

  const orderedLangs: VariantLang[] = [];
  for (const lang of input.languages) {
    if (!orderedLangs.includes(lang)) {
      orderedLangs.push(lang);
    }
  }

  const variants: Partial<Record<VariantLang, VariantRenderArtifact>> = {};
  const fallbackAlerts: VariantFallbackAlert[] = [];

  if (orderedLangs.length === 0) {
    return {
      variants,
      ttsCallsUsed: ttsBudget.totalCalls,
      geminiTtsCallsUsed: ttsBudget.geminiCalls,
      fallbackAlerts,
    };
  }

  // Share a single Playwright live site capture across sequential variant renders
  let sharedCaptureWorkDir: string | null = null;
  let preCapturedLiveSite: LiveCaptureResult | undefined;
  // G3: a failed shared capture no longer fails the whole prepare; every variant falls back to
  // cards (with the usual Telegram variant-fallback alert) instead.
  let sharedCaptureError: string | undefined;

  if (!options.dryRun && !options.skipCapture && input.homepageUrl && orderedLangs.length > 1) {
    sharedCaptureWorkDir = await mkdtemp(path.join(os.tmpdir(), 'social-autopilot-shared-capture-'));
    options.onProgress?.(
      `Capturing shared live site walkthrough once for ${orderedLangs.join(', ')} variants...`,
    );
    try {
      preCapturedLiveSite = await captureLiveSiteVideos(input.homepageUrl, {
        workDir: sharedCaptureWorkDir,
        repoOwner: input.repoOwner,
        allowedOwner: options.allowedOwner ?? input.repoOwner,
        targetDurationSec: 46,
        ffmpegPath: options.ffmpegPath,
        runCommand: options.runCommand,
        captureFn: options.captureFn,
        fetchFn: options.fetchFn,
        onProgress: options.onProgress,
      });
    } catch (error) {
      sharedCaptureError = `Live site capture failed; video skipped, posting cards (${redactErrorMessage(error).slice(0, 220)})`;
      options.onProgress?.(`[capture error] ${sharedCaptureError}`);
    }
  }

  try {
    // Strictly sequential loop — never run ffmpeg or TTS concurrently across variants
    for (const lang of orderedLangs) {
      const captionsByPlatform = buildPlatformCaptionsForLang(
        input.copy,
        input.xResolvedText,
        input.primaryLink,
        lang,
      );

      if (sharedCaptureError) {
        variants[lang] = { lang, status: 'failed', captionsByPlatform, error: sharedCaptureError };
        continue;
      }

      const elapsedMs = nowFn() - startedAt;
      if (elapsedMs > maxTotalRenderMs) {
        variants[lang] = {
          lang,
          status: 'failed',
          captionsByPlatform,
          error: `Variant render time guard exceeded (${Math.round(elapsedMs / 1000)}s > ${Math.round(maxTotalRenderMs / 1000)}s cap); skipped "${lang}" to stay under job timeout.`,
        };
        continue;
      }

      try {
        options.onProgress?.(`Rendering "${lang}" variant into media/${slug}/${lang}/...`);

        const forceVoice = Boolean(options.forceVoice || options.refreshVoice);
        const measuredSpeakingWpm = isUrduVoiceLanguage(lang)
          ? await readMeasuredSpeakingWpm(mediaDir, input.repoName, lang)
          : undefined;
        const briefHash = computeBriefHash(input.brief, input.repoName);
        const scriptRes = await resolveNarrationScript(
          {
            repoName: input.repoName,
            fullName: input.fullName,
            repoUrl: input.repoUrl,
            homepageUrl: input.homepageUrl,
            brief: input.brief,
            language: lang,
            ...(measuredSpeakingWpm !== undefined ? { speakingWpm: measuredSpeakingWpm } : {}),
            ...(input.isBacklog ? { isBacklog: true } : {}),
          },
          {
            apiKey: options.noAi ? undefined : options.geminiApiKey,
            model: options.geminiModel,
            fallbackModel: options.geminiFallbackModel,
            fetchFn: options.fetchFn,
            retryOptions: options.geminiRetryOptions,
          },
          {
            bypassPinned: options.regenScript,
            approvedScriptsDir: options.approvedScriptsDir,
            briefHash,
            logger: (msg) => options.onProgress?.(msg),
          },
        );

        const templateSkip = shouldSkipTtsForTemplateScript(scriptRes.scriptSource, {
          forceTemplateVideo: options.forceTemplateVideo,
        });
        if (templateSkip.skip) {
          const reason =
            scriptRes.fallbackReason ?? 'Gemini unavailable; narration fell back to template.';
          options.onProgress?.(
            `[variant:${lang}] TEMPLATE FALLBACK: skipping TTS synthesis and video render (${reason}). Set FORCE_TEMPLATE_VIDEO=true to override; cards remain enabled.`,
          );
          variants[lang] = {
            lang,
            status: 'cards-only',
            scriptSource: 'template',
            scriptFallbackReason: reason,
            fallbackToCarousel: true,
            captionsByPlatform,
            error: `TEMPLATE FALLBACK: TTS and video skipped because narration script used deterministic template (${reason})`,
          };
          continue;
        }

        const voiceTake = (forceThisTake: boolean) =>
          generateRepoVoiceover(input.repoName, scriptRes.script, {
          mediaDir,
          variantSubdir: lang,
          ttsBudget,
          dryRun: options.dryRun,
          forceVoice: forceThisTake,
          briefHash,
          scriptSource: scriptRes.scriptSource,
          voice: options.voiceOverride,
          rate: options.voiceRate,
          pitch: options.voicePitch,
          providerMode: options.providerMode,
          providerEn: options.providerEn,
          providerUr: options.providerUr,
          explicitProviderMode: options.explicitProviderMode,
          providers: options.providersByLang?.[lang],
          geminiOnly: options.geminiOnlyTts,
          pronunciationPath: options.pronunciationPath,
          captionAlign: options.captionAlign ?? 'silencedetect',
          alignerOptions: options.alignerOptions,
          edgeOptions: options.edgeOptions,
          piperOptions: options.piperOptions,
          geminiOptions: options.geminiTtsOptions,
          ffmpegPath: options.ffmpegPath,
          runCommand: options.runCommand,
          onInfo: (msg) => options.onProgress?.(`[voice:${lang}] ${msg}`),
          onWarning: (msg) => options.onProgress?.(`[voice:${lang} warn] ${msg}`),
          });
        let voiceRes: Awaited<ReturnType<typeof voiceTake>>;
        try {
          voiceRes = await voiceTake(forceVoice);
        } catch (error) {
          // Decision 18 ladder: captions out of sync after full + sentence re-alignment -> one new voice take.
          if (!isSyncQaError(error) || error.kind !== 'out-of-sync' || options.dryRun) throw error;
          options.onProgress?.(`[variant:${lang}] ${error.message}; trying one new voice take.`);
          if (!ttsBudget.grantSyncRetake(lang)) throw error;
          voiceRes = await voiceTake(true);
        }

        const script: NarrationScript = scriptRes.script;
        const voiceoverPath: string = voiceRes.audioPath;
        const durationMs: number = voiceRes.metadata.durationMs;
        const words: WordTimestamp[] = voiceRes.metadata.words;
        const urduCaptionWords: WordTimestamp[] | undefined = voiceRes.metadata.urduCaptionWords;
        const voiceProvenance = buildVoiceProvenance(voiceRes.metadata);
        const voiceProvider: string = voiceProvenance.provider;
        const voiceName: string = voiceProvenance.voice;
        const voiceCacheHit: boolean = voiceProvenance.cacheHit;

        const videoRes = await renderRepoVideos(
          {
            repoName: input.repoName,
            repoOwner: input.repoOwner,
            title: input.copy.cardTitle,
            homepageUrl: input.homepageUrl,
            brief: input.brief,
            script,
            voiceoverPath,
            durationMs,
            words,
            urduCaptionWords,
            captionTextByPlatform: captionsByPlatform,
            voice: voiceProvenance,
            scriptSource: scriptRes.scriptSource,
          },
          {
            mediaDir,
            variantSubdir: lang,
            fontsDir: options.fontsDir,
            urduCaptionScriptMode: options.urduCaptionScriptMode,
            preCapturedLiveSite,
            cardsDir: options.cardsDir,
            musicTrack: options.musicTrack,
            avatarPath: options.avatarPath,
            avatarClipPath: options.avatarClipPath,
            allowedOwner: options.allowedOwner ?? input.repoOwner,
            ffmpegPath: options.ffmpegPath,
            dryRun: options.dryRun,
            skipCapture: options.skipCapture,
            fetchAvatarFromGitHub: !options.fetchFn,
            runCommand: options.runCommand,
            captureFn: options.captureFn,
            fetchFn: options.fetchFn,
            onProgress: (msg) => options.onProgress?.(`[video:${lang}] ${msg}`),
          },
        );

        const hostedVideos: VariantVideoSet = {
          vertical: {
            fileName: path.basename(videoRes.vertical.path),
            filePath: videoRes.vertical.path,
            publicUrl: buildHostedMediaUrl(options.videoBaseUrl, 'media', input.repoName, `${lang}/vertical.mp4`),
            bytes: videoRes.vertical.bytes,
            durationSec: videoRes.vertical.durationSec,
            width: videoRes.vertical.width,
            height: videoRes.vertical.height,
          },
          landscape: {
            fileName: path.basename(videoRes.landscape.path),
            filePath: videoRes.landscape.path,
            publicUrl: buildHostedMediaUrl(options.videoBaseUrl, 'media', input.repoName, `${lang}/landscape.mp4`),
            bytes: videoRes.landscape.bytes,
            durationSec: videoRes.landscape.durationSec,
            width: videoRes.landscape.width,
            height: videoRes.landscape.height,
          },
          teaser: {
            fileName: path.basename(videoRes.teaser.path),
            filePath: videoRes.teaser.path,
            publicUrl: buildHostedMediaUrl(options.videoBaseUrl, 'media', input.repoName, `${lang}/teaser-15s.mp4`),
            bytes: videoRes.teaser.bytes,
            durationSec: videoRes.teaser.durationSec,
            width: videoRes.teaser.width,
            height: videoRes.teaser.height,
          },
        };

        variants[lang] = {
          lang,
          status: 'ready',
          scriptSource: scriptRes.scriptSource,
          ...(scriptRes.fallbackReason ? { scriptFallbackReason: scriptRes.fallbackReason } : {}),
          captionScriptMode: videoRes.captionScriptMode,
          ...(videoRes.captionFallbackReason ? { captionFallbackReason: videoRes.captionFallbackReason } : {}),
          voiceProvider,
          voiceName,
          voiceModel: voiceProvenance.model,
          voiceCacheHit,
          voiceFallbackUsed: voiceProvenance.fallbackUsed,
          voiceFallbackReasons: voiceProvenance.fallbackReasons,
          voiceProvenance,
          captionTextPath: videoRes.captionTextPath,
          videos: hostedVideos,
          captionsByPlatform,
        };
      } catch (error) {
        const reason = redactErrorMessage(error).slice(0, 260);
        options.onProgress?.(`[variant:${lang} error] ${reason}`);
        const ttsUnavailable = Boolean(options.geminiOnlyTts) && isTtsUnavailableError(error);
        const syncQaFailed = isSyncQaError(error);
        // The full message (not the 260-char log excerpt) carries Gemini's "retry in 20h10m19s" hint.
        const quota = ttsUnavailable ? detectTtsQuota(redactErrorMessage(error)) : undefined;
        const ttsQuota = quota?.quotaExhausted
          ? {
              daily: quota.daily,
              ...(quota.retryAfterMs !== undefined ? { resetAt: new Date(Date.now() + quota.retryAfterMs).toISOString() } : {}),
            }
          : undefined;
        variants[lang] = {
          lang,
          status: 'failed',
          captionsByPlatform,
          ...(ttsUnavailable ? { ttsUnavailable: true } : {}),
          ...(ttsQuota ? { ttsQuota } : {}),
          ...(syncQaFailed ? { syncQaFailed: true } : {}),
          error: ttsUnavailable
            ? `Gemini TTS unavailable; video skipped (${reason})`
            : syncQaFailed
              ? `Captions out of sync; video skipped (${reason})`
              : reason,
        };
      }
    }

    // Resolve fallbacks for any failed variants: prefer the other language's rendered video, else carousel/cards
    for (const lang of orderedLangs) {
      const entry = variants[lang];
      if (!entry || entry.status !== 'failed') continue;

      const otherLang = getAlternateVariantLang(lang);
      const otherEntry = variants[otherLang];
      // TTS unavailable: decided rule is "skip video, post cards" (no other-language video).
      const noBorrow = Boolean(entry.ttsUnavailable || entry.syncQaFailed);
      let fallbackVideos = !noBorrow && otherEntry?.status === 'ready' ? otherEntry.videos : undefined;

      // Also check if the other language was already pre-rendered on disk from an earlier run
      if (!fallbackVideos && !noBorrow) {
        const discoveredOther = await discoverVariantVideos(
          mediaDir,
          input.repoName,
          otherLang,
          options.videoBaseUrl,
        );
        if (discoveredOther.videos) {
          fallbackVideos = discoveredOther.videos;
        }
      }

      if (fallbackVideos) {
        entry.status = 'fallback';
        entry.fallbackToLang = otherLang;
        entry.videos = fallbackVideos;
        const alert: VariantFallbackAlert = {
          repoFullName: input.fullName,
          failedLang: lang,
          fallbackMode: 'other-language-video',
          fallbackLang: otherLang,
          reason: entry.error ?? 'variant render failed',
        };
        fallbackAlerts.push(alert);
        await options.onVariantFallback?.(alert);
      } else {
        entry.status = 'fallback';
        entry.fallbackToCarousel = true;
        const alert: VariantFallbackAlert = {
          repoFullName: input.fullName,
          failedLang: lang,
          fallbackMode: 'carousel',
          reason: entry.error ?? 'variant render failed',
          ...(entry.ttsUnavailable ? { ttsUnavailable: true } : {}),
          ...(entry.ttsQuota ? { ttsQuota: entry.ttsQuota } : {}),
          ...(entry.syncQaFailed ? { syncQaFailed: true } : {}),
        };
        fallbackAlerts.push(alert);
        await options.onVariantFallback?.(alert);
      }
    }
  } finally {
    if (sharedCaptureWorkDir) {
      await rm(sharedCaptureWorkDir, { recursive: true, force: true });
    }
  }

  const provenances: VoiceProvenance[] = [];
  for (const lang of orderedLangs) {
    const p = variants[lang]?.voiceProvenance;
    if (p) provenances.push(p);
  }
  if (provenances.length > 0) {
    options.onProgress?.(formatVoiceProvenanceSummary(provenances));
  }

  return {
    variants,
    ttsCallsUsed: ttsBudget.totalCalls,
    geminiTtsCallsUsed: ttsBudget.geminiCalls,
    fallbackAlerts,
  };
}
