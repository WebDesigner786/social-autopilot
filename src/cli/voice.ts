import {
  collectProjectBriefInput,
  computeBriefHash,
  getOrGenerateBrief,
  loadCachedBrief,
  type ProjectBrief,
} from '../brief.js';
import {
  getBriefsDir,
  getAlignModel,
  getAlignPython,
  getCaptionAlignEnv,
  getFasterWhisperModel,
  getFfmpegPath,
  getGeminiApiKey,
  getGeminiFallbackModel,
  getGeminiModel,
  getGeminiTtsModel,
  getGeminiTtsVoice,
  getGitHubToken,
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
import { normalizeVariantLang } from '../lang-plan.js';
import { redactErrorMessage } from '../redact.js';
import {
  countSpokenWords,
  isUrduVoiceLanguage,
  normalizeVoiceLang,
  shouldSkipTtsForTemplateScript,
  type NarrationScript,
  type VoiceLanguage,
} from '../script.js';
import {
  buildVoiceProvenance,
  formatVoiceProvenanceSummary,
  formatVoiceStartupCheck,
  generateRepoVoiceover,
  inspectEffectiveVoiceSettings,
  loadApprovedScriptFromVoiceJson,
  normalizeCaptionAlignMode,
  normalizeVoiceProviderMode,
  readMeasuredSpeakingWpm,
  TtsCallBudget,
  type TimedNarrationShot,
  type TimingSource,
  type TtsAudioFormat,
  type VoiceProviderMode,
} from '../voice.js';

import { resolveNarrationScript } from '../approved-script.js';

interface ParsedVoiceCli {
  owner: string;
  repoName: string;
  language?: VoiceLanguage;
  provider?: VoiceProviderMode;
  voice?: string;
  rate?: string;
  pitch?: string;
  format: TtsAudioFormat;
  noAi: boolean;
  forceVoice: boolean;
  reuseScript: boolean;
  regenScript: boolean;
  refreshBrief: boolean;
  includeLiveSite: boolean;
}

function parseVoiceCli(argv: readonly string[], defaultOwner: string): ParsedVoiceCli {
  let repoArg: string | undefined;
  let language: VoiceLanguage | undefined;
  let provider: VoiceProviderMode | undefined;
  let voice: string | undefined;
  let rate: string | undefined;
  let pitch: string | undefined;
  let format: TtsAudioFormat = 'mp3';
  let noAi = false;
  let forceVoice = false;
  let reuseScript = false;
  let regenScript = false;
  let refreshBrief = false;
  let includeLiveSite = true;

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    if (token === '--lang' || token === '--language') {
      const val = argv[i + 1];
      if (!val) throw new Error(`${token} requires a value (en | ur | roman-ur).`);
      language = normalizeVoiceLang(val);
      i += 1;
    } else if (token === '--provider') {
      const val = argv[i + 1];
      if (!val) throw new Error('--provider requires a value (auto | edge-tts | piper | gemini-tts).');
      provider = normalizeVoiceProviderMode(val);
      i += 1;
    } else if (token === '--voice') {
      const val = argv[i + 1];
      if (!val) throw new Error('--voice requires a voice name or Piper .onnx path.');
      voice = val.trim();
      i += 1;
    } else if (token === '--rate') {
      const val = argv[i + 1];
      if (!val) throw new Error('--rate requires a value (e.g. -8%, +0%, default).');
      rate = val.trim();
      i += 1;
    } else if (token === '--pitch') {
      const val = argv[i + 1];
      if (!val) throw new Error('--pitch requires a value (e.g. +0Hz, -2Hz, default).');
      pitch = val.trim();
      i += 1;
    } else if (token === '--format') {
      const val = argv[i + 1]?.trim().toLowerCase();
      if (val !== 'mp3' && val !== 'wav') {
        throw new Error(`Invalid --format "${val ?? ''}". Expected "mp3" or "wav".`);
      }
      format = val;
      i += 1;
    } else if (token === '--no-ai') {
      noAi = true;
    } else if (token === '--force-voice' || token === '--refresh-voice') {
      forceVoice = true;
    } else if (token === '--reuse-script') {
      reuseScript = true;
    } else if (token === '--regen-script' || token === '--regen') {
      regenScript = true;
    } else if (token === '--refresh-brief') {
      refreshBrief = true;
    } else if (token === '--no-live-site') {
      includeLiveSite = false;
    } else if (!token.startsWith('--') && !repoArg) {
      repoArg = token;
    }
  }

  const trimmed = repoArg?.trim();
  if (!trimmed) {
    throw new Error(
      'Missing repository name. Usage: npm run voice -- <repo-name> [--lang en|ur|roman-ur] [--provider auto|edge-tts|piper|gemini-tts] [--voice <name>] [--rate -8%] [--pitch +0Hz] [--format mp3|wav] [--reuse-script] [--regen-script] [--force-voice] [--no-ai] [--refresh-brief]',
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
      language,
      provider,
      voice,
      rate,
      pitch,
      format,
      noAi,
      forceVoice,
      reuseScript,
      regenScript,
      refreshBrief,
      includeLiveSite,
    };
  }

  return {
    owner: defaultOwner,
    repoName: trimmed,
    language,
    provider,
    voice,
    rate,
    pitch,
    format,
    noAi,
    forceVoice,
    reuseScript,
    regenScript,
    refreshBrief,
    includeLiveSite,
  };
}

function formatClock(sec: number): string {
  const safe = Math.max(0, Math.round(sec * 10) / 10);
  const mins = Math.floor(safe / 60);
  const rem = (safe % 60).toFixed(1).padStart(4, '0');
  return `${String(mins).padStart(2, '0')}:${rem}`;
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

function printScriptAndShots(
  repoFullName: string,
  script: NarrationScript,
  timedShots: readonly TimedNarrationShot[],
  meta: {
    scriptSource: string;
    provider: string;
    voice: string;
    rate: string;
    pitch: string;
    durationMs: number;
    timingSource: TimingSource;
    timingNote?: string;
    cacheHit?: boolean;
    fallbackFrom?: string[];
    loudnessLufs: number;
    ttsSpokenText: string;
    audioPath: string;
    metadataPath: string;
    srtPath: string;
    dryRun: boolean;
  },
): void {
  const separateSpokenAndCaptions =
    isUrduVoiceLanguage(script.language) && script.spokenScript !== script.captionScript;
  const words = countSpokenWords(separateSpokenAndCaptions ? script.spokenScript : script.fullScript);
  console.log(`\n=== Video Narration Script: ${repoFullName} ===`);
  console.log(
    `Language: ${script.language} | Words: ${words} | Est: ${script.estimatedDurationSec}s | Actual: ${(meta.durationMs / 1000).toFixed(1)}s`,
  );
  console.log(
    `Script Source: ${meta.scriptSource} | TTS: ${meta.provider} (${meta.voice}, rate=${meta.rate}, pitch=${meta.pitch})${meta.cacheHit ? ' [CACHED]' : ''}${meta.fallbackFrom?.length ? ` [fallback from ${meta.fallbackFrom.join(' -> ')}]` : ''} | Timing: ${meta.timingSource} | Loudness: ${meta.loudnessLufs} LUFS`,
  );
  if (meta.timingNote) {
    console.log(`Timing Note: ${meta.timingNote}`);
  }
  if (separateSpokenAndCaptions) {
    console.log('\n--- Spoken Script (Urdu Script -> TTS, after pronunciation.json) ---');
    console.log(meta.ttsSpokenText);
    console.log('\n--- Caption Script (Roman Urdu -> Captions only, never TTS) ---');
    console.log(script.captionScript);
  } else {
    console.log('\n--- Spoken Script ---');
    console.log(script.fullScript);
  }

  console.log('\n--- Shot List ---');
  timedShots.forEach((shot, index) => {
    console.log(
      `${index + 1}. [${formatClock(shot.startSec)} -> ${formatClock(shot.endSec)}] (hint ${shot.startHint}s)`,
    );
    if (separateSpokenAndCaptions) {
      console.log(`   Spoken (UR): ${shot.spokenText}`);
      console.log(`   Caption:     ${shot.text}`);
    } else {
      console.log(`   Spoken: ${shot.text}`);
    }
    console.log(`   Screen: ${shot.screenAction}`);
  });

  console.log('\n--- Output ---');
  if (meta.dryRun) {
    console.log(`[DRY_RUN=true] Planned audio path: ${meta.audioPath}`);
    console.log(`[DRY_RUN=true] Planned metadata path: ${meta.metadataPath}`);
    console.log(`[DRY_RUN=true] Planned captions path: ${meta.srtPath}`);
  } else {
    console.log(`Audio:    ${meta.audioPath}`);
    console.log(`Metadata: ${meta.metadataPath}`);
    console.log(`Captions: ${meta.srtPath}`);
  }
}

async function main(): Promise<void> {
  loadDotEnv();

  const defaultOwner = getGitHubUsername();
  const githubToken = getGitHubToken();
  const geminiApiKey = getGeminiApiKey();
  const geminiModel = getGeminiModel();
  const briefsDir = getBriefsDir();
  const mediaDir = getMediaDir();
  const dryRun = isDryRun();

  const args = parseVoiceCli(process.argv.slice(2), defaultOwner);
  const language = args.language ?? normalizeVoiceLang(getVoiceLangEnv());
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
  const voiceRate = args.rate ?? getVoiceRate();
  const voicePitch = args.pitch ?? getVoicePitch();
  const forceVoice = args.forceVoice || isForceVoice();
  const pronunciationPath = getPronunciationPath();
  const captionAlign = normalizeCaptionAlignMode(getCaptionAlignEnv());
  const geminiTtsModel = getGeminiTtsModel();
  const geminiTtsVoice = getGeminiTtsVoice();
  const maxTotalCalls = getMaxTtsCallsPerRun();
  const maxGeminiCalls = getMaxGeminiTtsCallsPerRun();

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

  let fullName = `${args.owner}/${args.repoName}`;
  let repoUrl = `https://github.com/${fullName}`;
  let homepageUrl: string | null = null;
  let briefHash: string | undefined;
  const variantSubdir = normalizeVariantLang(language);

  let script: NarrationScript;
  let scriptSource: 'gemini' | 'gemini-fallback-model' | 'template';
  let scriptDisplaySource: string;

  if (args.reuseScript) {
    const approved = await loadApprovedScriptFromVoiceJson({
      mediaDir,
      repoName: args.repoName,
      language,
      variantSubdir,
    });
    const cached = await loadCachedBrief(args.repoName, briefsDir);
    if (cached) {
      fullName = cached.fullName;
      briefHash = computeBriefHash(cached.brief, args.repoName);
    } else {
      briefHash = approved.briefHash;
    }
    script = approved.script;
    scriptSource = approved.scriptSource ?? 'gemini';
    scriptDisplaySource = `approved-voice-json (${scriptSource})`;
    console.error(
      `[voice:${variantSubdir}] re-synthesizing from approved script (${approved.metadataPath})`,
    );
  } else {
    let brief: ProjectBrief;
    const cached = args.refreshBrief ? null : await loadCachedBrief(args.repoName, briefsDir);
    if (cached) {
      fullName = cached.fullName;
      repoUrl = `https://github.com/${cached.fullName}`;
      homepageUrl = cached.homepageUrl ?? extractHomepageFromBrief(cached.brief);
      brief = cached.brief;
      console.error(`Using cached project brief for "${cached.fullName}" from ${briefsDir}.`);
    } else {
      const briefInput = await collectProjectBriefInput(args.owner, args.repoName, {
        token: githubToken,
        includeLiveSite: args.includeLiveSite,
      });
      const briefResult = await getOrGenerateBrief(briefInput, {
        apiKey: args.noAi ? undefined : geminiApiKey,
        model: geminiModel,
        briefsDir,
        forceRefresh: args.refreshBrief,
        dryRun,
      });
      fullName = briefInput.fullName;
      repoUrl = briefInput.repoUrl;
      homepageUrl = briefInput.homepageUrl;
      brief = briefResult.cached.brief;
    }

    const measuredSpeakingWpm = isUrduVoiceLanguage(language)
      ? await readMeasuredSpeakingWpm(mediaDir, args.repoName, language)
      : undefined;
    const currentBriefHash = computeBriefHash(brief, args.repoName);
    const scriptResult = await resolveNarrationScript(
      {
        repoName: args.repoName,
        fullName,
        repoUrl,
        homepageUrl,
        brief,
        language,
        ...(measuredSpeakingWpm !== undefined ? { speakingWpm: measuredSpeakingWpm } : {}),
      },
      {
        apiKey: args.noAi ? undefined : geminiApiKey,
        model: geminiModel,
        fallbackModel: getGeminiFallbackModel(),
      },
      {
        bypassPinned: args.regenScript,
        briefHash: currentBriefHash,
        logger: (msg) => console.error(msg),
      },
    );

    if (scriptResult.source === 'fallback' && scriptResult.fallbackReason) {
      console.error(`Script fallback: ${scriptResult.fallbackReason}`);
    }

    script = scriptResult.script;
    scriptSource = scriptResult.scriptSource;
    scriptDisplaySource = scriptResult.pinned
      ? `pinned-approved (${scriptResult.pinnedPath})`
      : scriptResult.source;
    briefHash = currentBriefHash;

    const templateSkip = shouldSkipTtsForTemplateScript(scriptResult.scriptSource, {
      forceTemplateVideo: isForceTemplateVideo(),
    });
    if (templateSkip.skip) {
      console.error(
        `[voice:${variantSubdir}] TEMPLATE FALLBACK: skipping TTS synthesis (${scriptResult.fallbackReason ?? templateSkip.reason}). Video rendering skips template scripts unless FORCE_TEMPLATE_VIDEO=true.`,
      );
      return;
    }
  }

  const ttsBudget = new TtsCallBudget({
    maxTotalCalls,
    maxGeminiCalls,
  });

  const voiceResult = await generateRepoVoiceover(args.repoName, script, {
    mediaDir,
    variantSubdir,
    ttsBudget,
    dryRun,
    forceVoice,
    briefHash,
    scriptSource,
    voice: voiceOverride,
    rate: voiceRate,
    pitch: voicePitch,
    format: args.format,
    providerMode: providerGlobal,
    providerEn,
    providerUr,
    explicitProviderMode: args.provider,
    pronunciationPath,
    captionAlign,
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
    ffmpegPath: getFfmpegPath(),
    onInfo: (msg) => console.error(`Info: ${msg}`),
    onWarning: (msg) => console.error(`Warning: ${msg}`),
  });

  printScriptAndShots(fullName, script, voiceResult.metadata.timedShots, {
    scriptSource: scriptDisplaySource,
    provider: voiceResult.metadata.provider,
    voice: voiceResult.metadata.voice,
    rate: voiceResult.metadata.rate,
    pitch: voiceResult.metadata.pitch,
    durationMs: voiceResult.metadata.durationMs,
    timingSource: voiceResult.metadata.timingSource,
    timingNote: voiceResult.metadata.timingNote,
    cacheHit: voiceResult.metadata.cacheHit,
    fallbackFrom: voiceResult.metadata.fallbackFrom,
    loudnessLufs: voiceResult.metadata.loudnessLufs,
    ttsSpokenText: voiceResult.metadata.ttsSpokenText,
    audioPath: voiceResult.audioPath,
    metadataPath: voiceResult.metadataPath,
    srtPath: voiceResult.srtPath,
    dryRun: voiceResult.dryRun,
  });

  console.log(`\n${formatVoiceProvenanceSummary([buildVoiceProvenance(voiceResult.metadata)])}`);
}

main().catch((error: unknown) => {
  console.error(`Voice generation failed: ${redactErrorMessage(error)}`);
  process.exitCode = 1;
});
