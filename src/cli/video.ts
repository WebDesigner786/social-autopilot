import { access, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  collectProjectBriefInput,
  computeBriefHash,
  getOrGenerateBrief,
  loadCachedBrief,
  type ProjectBrief,
} from '../brief.js';
import { sanitizeRepoSlug } from '../card.js';
import { isBacklogFramed } from '../backlog.js';
import { loadSkipRepos } from '../skip-repos.js';
import { loadState } from '../state.js';
import {
  getBrandAvatarPath,
  getBriefsDir,
  getAlignModel,
  getAlignPython,
  getCaptionAlignEnv,
  getCardsDir,
  getFasterWhisperModel,
  getFfmpegPath,
  getGeminiApiKey,
  getGeminiFallbackModel,
  getGeminiModel,
  getGeminiTtsModel,
  getGeminiTtsVoice,
  getGitHubToken,
  getStateFilePath,
  getGitHubUsername,
  getMaxGeminiTtsCallsPerRun,
  getMaxTtsCallsPerRun,
  getMediaDir,
  getPiperBin,
  getPiperModelPath,
  getPiperModelPathEn,
  getPiperModelPathUr,
  getPronunciationPath,
  getPythonBin,
  getUrduCaptionScriptMode,
  getVideoAvatarClip,
  getVideoMusicTrack,
  getVoiceLangEnv,
  getVoiceName,
  getVoicePitch,
  getVoiceProviderEnEnv,
  getVoiceProviderEnv,
  getVoiceProviderUrEnv,
  getVoiceRate,
  getWhisperBin,
  getWhisperModelPath,
  isDryRun,
  isForceTemplateVideo,
  isForceVoice,
  loadDotEnv,
} from '../env.js';
import { normalizeVariantLang, VARIANT_LANGS, type VariantLang } from '../lang-plan.js';
import { redactErrorMessage } from '../redact.js';
import {
  isUrduVoiceLanguage,
  normalizeVoiceLang,
  shouldSkipTtsForTemplateScript,
  type NarrationScript,
  type ScriptSource,
  type VoiceLanguage,
} from '../script.js';
import {
  captureLiveSiteVideos,
  DEFAULT_OUTRO_DURATION_SEC,
  renderRepoVideos,
  type LiveCaptureResult,
} from '../video.js';
import {
  buildVoiceProvenance,
  formatVoiceProvenanceSummary,
  formatVoiceStartupCheck,
  generateRepoVoiceover,
  inspectEffectiveVoiceSettings,
  normalizeCaptionAlignMode,
  normalizeVoiceProviderMode,
  readMeasuredSpeakingWpm,
  tryReuseApprovedVoiceover,
  TtsCallBudget,
  type VoiceProviderMode,
  type VoiceProvenance,
  type WordTimestamp,
} from '../voice.js';

import { loadPinnedApprovedScript, resolveNarrationScript } from '../approved-script.js';

interface ParsedVideoCli {
  owner: string;
  repoName: string;
  languages?: VoiceLanguage[];
  provider?: VoiceProviderMode;
  voice?: string;
  music?: string;
  avatarClip?: string;
  noAi: boolean;
  skipCapture: boolean;
  regen: boolean;
  regenScript: boolean;
  forceVoice: boolean;
  refreshBrief: boolean;
}

function parseLanguageListArg(raw: string): VoiceLanguage[] {
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === 'all' || trimmed === 'both') {
    return [...VARIANT_LANGS];
  }
  const out: VoiceLanguage[] = [];
  for (const part of trimmed.split(',')) {
    const tok = part.trim();
    if (!tok) continue;
    const normalized = normalizeVoiceLang(tok);
    if (!out.includes(normalized)) {
      out.push(normalized);
    }
  }
  if (out.length === 0) {
    throw new Error('Language list cannot be empty. Use en, ur, roman-ur, or all.');
  }
  return out;
}

function parseVideoCli(argv: readonly string[], defaultOwner: string): ParsedVideoCli {
  let repoArg: string | undefined;
  let languages: VoiceLanguage[] | undefined;
  let provider: VoiceProviderMode | undefined;
  let voice: string | undefined;
  let music: string | undefined;
  let avatarClip: string | undefined;
  let noAi = false;
  let skipCapture = false;
  let regen = false;
  let regenScript = false;
  let forceVoice = false;
  let refreshBrief = false;

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    if (token === '--lang' || token === '--language' || token === '--langs') {
      const val = argv[i + 1];
      if (!val) throw new Error(`${token} requires a value (en | ur | roman-ur | all | en,ur).`);
      languages = parseLanguageListArg(val);
      i += 1;
    } else if (token === '--provider') {
      const val = argv[i + 1];
      if (!val) throw new Error('--provider requires a value (auto | gemini-tts | edge-tts | piper).');
      provider = normalizeVoiceProviderMode(val);
      i += 1;
    } else if (token === '--voice') {
      const val = argv[i + 1];
      if (!val) throw new Error('--voice requires a voice name or Piper .onnx path.');
      voice = val.trim();
      i += 1;
    } else if (token === '--music') {
      const val = argv[i + 1];
      if (!val) throw new Error('--music requires a track filename, path, or "none".');
      music = val.trim();
      i += 1;
    } else if (token === '--avatar-clip') {
      const val = argv[i + 1];
      if (!val) throw new Error('--avatar-clip requires a video file path.');
      avatarClip = val.trim();
      i += 1;
    } else if (token === '--no-ai') {
      noAi = true;
    } else if (token === '--no-capture' || token === '--skip-capture') {
      skipCapture = true;
    } else if (token === '--regen') {
      regen = true;
    } else if (token === '--regen-script') {
      regenScript = true;
    } else if (token === '--force-voice' || token === '--refresh-voice') {
      forceVoice = true;
    } else if (token === '--refresh-brief') {
      refreshBrief = true;
    } else if (!token.startsWith('--') && !repoArg) {
      repoArg = token;
    }
  }

  const trimmed = repoArg?.trim();
  if (!trimmed) {
    throw new Error(
      'Missing repository name. Usage: npm run video -- <repo-name> [--lang en|ur|roman-ur|all] [--provider auto|gemini-tts|edge-tts|piper] [--no-capture] [--no-ai] [--music <track|none>] [--avatar-clip <path>] [--regen] [--regen-script] [--force-voice]',
    );
  }

  if (trimmed.includes('/')) {
    const [owner, repoName, ...rest] = trimmed.split('/');
    if (!owner || !repoName || rest.length > 0) {
      throw new Error(
        `Invalid repository identifier "${trimmed}". Expected <repo-name> or <owner>/<repo-name>.`,
      );
    }
    return {
      owner,
      repoName,
      languages,
      provider,
      voice,
      music,
      avatarClip,
      noAi,
      skipCapture,
      regen,
      regenScript,
      forceVoice,
      refreshBrief,
    };
  }

  return {
    owner: defaultOwner,
    repoName: trimmed,
    languages,
    provider,
    voice,
    music,
    avatarClip,
    noAi,
    skipCapture,
    regen,
    regenScript,
    forceVoice,
    refreshBrief,
  };
}

function extractHomepageFromBrief(brief: ProjectBrief): string | null {
  const haystacks = [brief.solution, ...brief.features, brief.buildStory];
  for (const text of haystacks) {
    const match = text.match(/https:\/\/[^\s),."']+/i);
    if (match?.[0] && !/github\.com/i.test(match[0])) {
      return match[0].replace(/[.]+$/, '');
    }
  }
  return null;
}

async function tryResolveDefaultAvatarClip(mediaDir: string, repoSlug: string): Promise<string | undefined> {
  const candidates = [
    path.join(path.resolve(mediaDir), repoSlug, 'avatar.mp4'),
    path.resolve('brand/avatar-clip.mp4'),
  ];
  for (const candidate of candidates) {
    try {
      await access(candidate);
      return candidate;
    } catch {
      // Optional hook not present
    }
  }
  return undefined;
}

async function main(): Promise<void> {
  loadDotEnv();

  const defaultOwner = getGitHubUsername();
  const githubToken = getGitHubToken();
  const geminiApiKey = getGeminiApiKey();
  const geminiModel = getGeminiModel();
  const briefsDir = getBriefsDir();
  const cardsDir = getCardsDir();
  const mediaDir = getMediaDir();
  const ffmpegPath = getFfmpegPath();
  const avatarPath = getBrandAvatarPath();
  const dryRun = isDryRun();

  const args = parseVideoCli(process.argv.slice(2), defaultOwner);
  const slug = sanitizeRepoSlug(args.repoName);
  const languages: VoiceLanguage[] = args.languages ?? [normalizeVoiceLang(getVoiceLangEnv())];
  const providerGlobal = normalizeVoiceProviderMode(getVoiceProviderEnv(), 'VOICE_PROVIDER');
  const rawProviderEn = getVoiceProviderEnEnv();
  const rawProviderUr = getVoiceProviderUrEnv();
  const providerEn = rawProviderEn
    ? normalizeVoiceProviderMode(rawProviderEn, 'VOICE_PROVIDER_EN')
    : undefined;
  const providerUr = rawProviderUr
    ? normalizeVoiceProviderMode(rawProviderUr, 'VOICE_PROVIDER_UR')
    : undefined;
  const voiceOverride = args.voice ?? getVoiceName();
  const voiceRate = getVoiceRate();
  const voicePitch = getVoicePitch();
  const forceVoice = args.forceVoice || isForceVoice();
  const pronunciationPath = getPronunciationPath();
  const musicTrack = args.music ?? getVideoMusicTrack();
  const urduCaptionScriptMode = getUrduCaptionScriptMode();
  const geminiTtsModel = getGeminiTtsModel();
  const geminiTtsVoice = getGeminiTtsVoice();
  const maxTotalCalls = getMaxTtsCallsPerRun();
  const maxGeminiCalls = getMaxGeminiTtsCallsPerRun();
  const avatarClipPath =
    args.avatarClip ??
    getVideoAvatarClip() ??
    (await tryResolveDefaultAvatarClip(mediaDir, slug));

  const startupSummary = inspectEffectiveVoiceSettings({
    providerGlobal,
    providerEn,
    providerUr,
    cliProviderOverride: args.provider,
    voiceOverride,
    rate: voiceRate,
    pitch: voicePitch,
    geminiApiKey,
    geminiModel: geminiTtsModel,
    geminiVoice: geminiTtsVoice,
    forceVoice,
    maxTtsCallsPerRun: maxTotalCalls,
    maxGeminiTtsCallsPerRun: maxGeminiCalls,
    edgeOptions: { voiceOverride, rate: voiceRate, pitch: voicePitch },
    piperOptions: {
      piperBin: getPiperBin(),
      modelPath: getPiperModelPath(),
      modelPathEn: getPiperModelPathEn(),
      modelPathUr: getPiperModelPathUr(),
      rate: voiceRate,
    },
  });
  console.error(formatVoiceStartupCheck(startupSummary));

  // 1. Load or generate project brief (cached and reused across all variants)
  let fullName = `${args.owner}/${args.repoName}`;
  let repoUrl = `https://github.com/${fullName}`;
  let homepageUrl: string | null = null;
  let brief: ProjectBrief;
  let briefGeneratedAt: string | undefined;

  const cachedBrief = args.refreshBrief ? null : await loadCachedBrief(args.repoName, briefsDir);
  if (cachedBrief) {
    fullName = cachedBrief.fullName;
    repoUrl = `https://github.com/${cachedBrief.fullName}`;
    homepageUrl = cachedBrief.homepageUrl ?? extractHomepageFromBrief(cachedBrief.brief);
    brief = cachedBrief.brief;
    briefGeneratedAt = cachedBrief.generatedAt;
    console.error(`Using cached brief for "${cachedBrief.fullName}".`);
  } else {
    const briefInput = await collectProjectBriefInput(args.owner, args.repoName, {
      token: githubToken,
    });
    const briefRes = await getOrGenerateBrief(briefInput, {
      apiKey: args.noAi ? undefined : geminiApiKey,
      model: geminiModel,
      briefsDir,
      forceRefresh: args.refreshBrief,
      dryRun,
    });
    fullName = briefInput.fullName;
    repoUrl = briefInput.repoUrl;
    homepageUrl = briefInput.homepageUrl;
    brief = briefRes.cached.brief;
    briefGeneratedAt = briefRes.cached.generatedAt;
  }

  const briefHash = computeBriefHash(brief, args.repoName);
  const ttsBudget = new TtsCallBudget({
    maxTotalCalls,
    maxGeminiCalls,
  });

  // 2. Resolve each language variant's script + voiceover sequentially first:
  //    Reuse approved media/<repo>/<lang>/voice.json unless --regen / --force-voice / brief changed.
  interface PreparedVariant {
    language: VoiceLanguage;
    variantSubdir: VariantLang;
    script: NarrationScript;
    scriptSource?: ScriptSource;
    voiceoverPath: string;
    durationMs: number;
    words: WordTimestamp[];
    urduCaptionWords?: WordTimestamp[];
    voiceProvenance: VoiceProvenance;
  }

  const preparedVariants: PreparedVariant[] = [];
  const runVoiceProvenances: VoiceProvenance[] = [];
  const cliStartMs = Date.now();
  let totalVoiceMs = 0;
  let totalCaptureMs = 0;
  let totalComposeMs = 0;
  let totalExportMs = 0;

  for (const language of languages) {
    const variantVoiceStartMs = Date.now();
    const variantSubdir: VariantLang = normalizeVariantLang(language);
    const approvedCheck = await tryReuseApprovedVoiceover({
      mediaDir,
      repoName: args.repoName,
      language,
      variantSubdir,
      briefHash,
      briefGeneratedAt,
      regen: args.regen,
      forceVoice,
      refreshBrief: args.refreshBrief,
      explicitProvider: args.provider,
      explicitVoice: args.voice,
    });

    const bypassPinnedScript = args.regen || args.regenScript;
    let reuseApproved = approvedCheck.reuse;
    let regenerateReason = approvedCheck.reuse ? '' : approvedCheck.reason;
    if (approvedCheck.reuse && !bypassPinnedScript) {
      // A committed pinned script wins over a local voice.json made from a different script.
      const pinned = await loadPinnedApprovedScript(args.repoName, language);
      const pinnedSpoken = (pinned?.file.script as { spokenScript?: unknown } | undefined)?.spokenScript;
      if (pinned && pinnedSpoken !== approvedCheck.metadata.script.spokenScript) {
        reuseApproved = false;
        regenerateReason = `local voiceover script differs from pinned approved script ${pinned.path}`;
      }
    }

    if (approvedCheck.reuse && reuseApproved) {
      const meta = approvedCheck.metadata;
      const elapsedVoiceMs = Date.now() - variantVoiceStartMs;
      totalVoiceMs += elapsedVoiceMs;
      console.error(
        `[video:${variantSubdir}] reusing approved voiceover (${approvedCheck.audioPath}, provider=${meta.provider}, voice=${meta.voice}, duration=${(meta.durationMs / 1000).toFixed(1)}s, elapsed=${(elapsedVoiceMs / 1000).toFixed(1)}s)`,
      );
      const voiceProvenance = buildVoiceProvenance(meta);
      runVoiceProvenances.push(voiceProvenance);
      preparedVariants.push({
        language,
        variantSubdir,
        script: meta.script,
        scriptSource: meta.scriptSource,
        voiceoverPath: approvedCheck.audioPath,
        durationMs: meta.durationMs,
        words: meta.words,
        urduCaptionWords: meta.urduCaptionWords,
        voiceProvenance,
      });
      continue;
    }

    console.error(`[video:${variantSubdir}] regenerating (${regenerateReason})`);

    const measuredSpeakingWpm = isUrduVoiceLanguage(language)
      ? await readMeasuredSpeakingWpm(mediaDir, args.repoName, language)
      : undefined;
    const scriptRes = await resolveNarrationScript(
      {
        repoName: args.repoName,
        fullName,
        repoUrl,
        homepageUrl,
        brief,
        language,
        ...(measuredSpeakingWpm !== undefined ? { speakingWpm: measuredSpeakingWpm } : {}),
        ...((await isBacklogFramedForVideo(args.repoName)) ? { isBacklog: true } : {}),
      },
      {
        apiKey: args.noAi ? undefined : geminiApiKey,
        model: geminiModel,
        fallbackModel: getGeminiFallbackModel(),
      },
      {
        bypassPinned: bypassPinnedScript,
        briefHash,
        logger: (msg) => console.error(msg),
      },
    );

    const templateSkip = shouldSkipTtsForTemplateScript(scriptRes.scriptSource, {
      forceTemplateVideo: isForceTemplateVideo(),
    });
    if (templateSkip.skip) {
      console.error(
        `[video:${variantSubdir}] TEMPLATE FALLBACK: narration script used deterministic template (${scriptRes.fallbackReason ?? 'Gemini unavailable'}). Skipping TTS synthesis and video render (set FORCE_TEMPLATE_VIDEO=true to override).`,
      );
      continue;
    }

    const voiceRes = await generateRepoVoiceover(args.repoName, scriptRes.script, {
      mediaDir,
      variantSubdir,
      ttsBudget,
      dryRun,
      forceVoice: forceVoice || args.regen,
      briefHash,
      scriptSource: scriptRes.scriptSource,
      voice: voiceOverride,
      rate: voiceRate,
      pitch: voicePitch,
      providerMode: providerGlobal,
      providerEn,
      providerUr,
      explicitProviderMode: args.provider,
      pronunciationPath,
      captionAlign: normalizeCaptionAlignMode(getCaptionAlignEnv()),
      alignerOptions: { pythonBin: getAlignPython(), model: getAlignModel() },
      whisperOptions: {
        whisperBin: getWhisperBin(),
        whisperModelPath: getWhisperModelPath(),
        pythonBin: getPythonBin(),
        fasterWhisperModel: getFasterWhisperModel(),
      },
      edgeOptions: { voiceOverride, rate: voiceRate, pitch: voicePitch },
      piperOptions: {
        piperBin: getPiperBin(),
        modelPath: getPiperModelPath(),
        modelPathEn: getPiperModelPathEn(),
        modelPathUr: getPiperModelPathUr(),
        rate: voiceRate,
      },
      geminiOptions: {
        apiKey: geminiApiKey,
        model: geminiTtsModel,
        voice: geminiTtsVoice,
        rate: voiceRate,
      },
      ffmpegPath,
      onInfo: (msg) => console.error(`[voice:${variantSubdir}] ${msg}`),
      onWarning: (msg) => console.error(`Warning [${variantSubdir}]: ${msg}`),
    });

    const voiceProvenance = buildVoiceProvenance(voiceRes.metadata);
    const elapsedVoiceMs = Date.now() - variantVoiceStartMs;
    totalVoiceMs += elapsedVoiceMs;
    console.error(`[video:${variantSubdir}] voice stage completed in ${(elapsedVoiceMs / 1000).toFixed(1)}s`);
    runVoiceProvenances.push(voiceProvenance);
    preparedVariants.push({
      language,
      variantSubdir,
      script: scriptRes.script,
      scriptSource: scriptRes.scriptSource,
      voiceoverPath: voiceRes.audioPath,
      durationMs: voiceRes.metadata.durationMs,
      words: voiceRes.metadata.words,
      urduCaptionWords: voiceRes.metadata.urduCaptionWords,
      voiceProvenance,
    });
  }

  // Share a single Playwright live site capture when rendering multiple language variants sequentially,
  // sized >= max narration duration + outro tail so footage never loops.
  let sharedCaptureDir: string | null = null;
  let preCapturedLiveSite: LiveCaptureResult | undefined;
  if (!dryRun && !args.skipCapture && homepageUrl && preparedVariants.length > 1) {
    const sharedCaptureStartMs = Date.now();
    const maxNarrationSec = preparedVariants.reduce(
      (max, v) => Math.max(max, v.durationMs / 1000),
      30,
    );
    const targetDurationSec = Math.ceil(maxNarrationSec + DEFAULT_OUTRO_DURATION_SEC + 2);
    sharedCaptureDir = await mkdtemp(path.join(os.tmpdir(), 'social-autopilot-video-cli-capture-'));
    console.error(
      `Capturing live site once (${targetDurationSec}s continuous walkthrough) for ${preparedVariants.map((v) => v.variantSubdir).join(', ')} variants...`,
    );
    preCapturedLiveSite = await captureLiveSiteVideos(homepageUrl, {
      workDir: sharedCaptureDir,
      repoOwner: args.owner,
      allowedOwner: defaultOwner,
      targetDurationSec,
      ffmpegPath,
      onProgress: (msg) => console.error(`[capture] ${msg}`),
    });
    const sharedCaptureMs = Date.now() - sharedCaptureStartMs;
    totalCaptureMs += sharedCaptureMs;
    console.error(`[capture] shared capture stage completed in ${(sharedCaptureMs / 1000).toFixed(1)}s`);
  }

  try {
    // 3. Render each language variant strictly SEQUENTIALLY into media/<repo>/<lang>/
    for (const variant of preparedVariants) {
      const {
        language,
        variantSubdir,
        script,
        scriptSource,
        voiceoverPath,
        durationMs,
        words,
        urduCaptionWords,
        voiceProvenance,
      } = variant;

      const videoRes = await renderRepoVideos(
        {
          repoName: args.repoName,
          repoOwner: args.owner,
          homepageUrl,
          brief,
          script,
          voiceoverPath,
          durationMs,
          words,
          urduCaptionWords,
          voice: voiceProvenance,
          scriptSource,
        },
        {
          mediaDir,
          variantSubdir,
          urduCaptionScriptMode: language === 'roman-ur' ? 'roman' : urduCaptionScriptMode,
          preCapturedLiveSite,
          cardsDir,
          musicTrack,
          avatarPath,
          avatarClipPath,
          allowedOwner: defaultOwner,
          ffmpegPath,
          dryRun,
          skipCapture: args.skipCapture,
          fetchAvatarFromGitHub: true,
          onProgress: (msg) => console.error(`[video:${variantSubdir}] ${msg}`),
        },
      );

      if (videoRes.stageTimings) {
        totalCaptureMs += videoRes.stageTimings.captureMs;
        totalComposeMs += videoRes.stageTimings.composeMs;
        totalExportMs += videoRes.stageTimings.exportMs;
      }

      console.log(`\n=== Video Render Summary: ${fullName} [${variantSubdir}] ===`);
      console.log(
        `Mode: ${videoRes.dryRun ? 'DRY_RUN' : 'RENDERED'} | Language: ${videoRes.language} | Captions: ${videoRes.captionScriptMode} | Capture: ${videoRes.captureMode} | Music: ${videoRes.musicTrack ?? 'none'} | Avatar: ${videoRes.avatarSource ?? 'n/a'} | Avatar Clip: ${videoRes.avatarClipUsed ? 'yes' : 'no'}`,
      );
      if (videoRes.captionFallbackReason) {
        console.log(`Caption Note: ${videoRes.captionFallbackReason}`);
      }
      if (videoRes.captureFallbackReason) {
        console.log(`Capture Note: ${videoRes.captureFallbackReason}`);
      }
      const formatMb = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
      console.log(
        `1. Vertical  (1080x1920, ${videoRes.vertical.durationSec}s): ${videoRes.vertical.path}${videoRes.dryRun ? ' [planned]' : ` (${formatMb(videoRes.vertical.bytes)})`}`,
      );
      console.log(
        `2. Landscape (1920x1080, ${videoRes.landscape.durationSec}s): ${videoRes.landscape.path}${videoRes.dryRun ? ' [planned]' : ` (${formatMb(videoRes.landscape.bytes)})`}`,
      );
      console.log(
        `3. Teaser    (1080x1920, ${videoRes.teaser.durationSec}s): ${videoRes.teaser.path}${videoRes.dryRun ? ' [planned]' : ` (${formatMb(videoRes.teaser.bytes)})`}`,
      );
      console.log(`Captions: ${videoRes.verticalAssPath} | ${videoRes.landscapeAssPath}`);
      console.log(`Manifest: ${videoRes.manifestPath}`);
    }

    const totalWallMs = Date.now() - cliStartMs;
    console.log('\n=== Stage Timings ===');
    console.log(`- capture: ${(totalCaptureMs / 1000).toFixed(1)}s`);
    console.log(`- voice:   ${(totalVoiceMs / 1000).toFixed(1)}s`);
    console.log(`- compose: ${(totalComposeMs / 1000).toFixed(1)}s`);
    console.log(`- export:  ${(totalExportMs / 1000).toFixed(1)}s`);
    console.log(`- total:   ${(totalWallMs / 1000).toFixed(1)}s`);

    console.log(`\n${formatVoiceProvenanceSummary(runVoiceProvenances)}`);
  } finally {
    if (sharedCaptureDir) {
      await rm(sharedCaptureDir, { recursive: true, force: true });
    }
  }
}

main().catch((error: unknown) => {
  console.error(`Video render failed: ${redactErrorMessage(error)}`);
  process.exitCode = 1;
});

/** Phase E1: a repo on brand/backlog.json that was never announced is narrated as an older project. */
async function isBacklogFramedForVideo(repoName: string): Promise<boolean> {
  try {
    const framed = isBacklogFramed(repoName, await loadState(getStateFilePath()), loadSkipRepos({ env: process.env }));
    if (framed) console.error(`[backlog] "${repoName}" is on the backlog list and was never announced: narration uses "a project I built earlier" framing.`);
    return framed;
  } catch {
    return false;
  }
}
