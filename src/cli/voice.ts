import {
  collectProjectBriefInput,
  getOrGenerateBrief,
  loadCachedBrief,
  type ProjectBrief,
} from '../brief.js';
import {
  getBriefsDir,
  getFfmpegPath,
  getGeminiApiKey,
  getGeminiModel,
  getGitHubToken,
  getGitHubUsername,
  getMediaDir,
  getPiperBin,
  getPiperModelPath,
  getPiperModelPathEn,
  getPiperModelPathUr,
  getVoiceLangEnv,
  getVoiceName,
  getVoiceProviderEnv,
  isDryRun,
  loadDotEnv,
} from '../env.js';
import { redactErrorMessage } from '../redact.js';
import {
  countSpokenWords,
  generateNarrationScript,
  normalizeVoiceLang,
  type NarrationScript,
  type VoiceLanguage,
} from '../script.js';
import {
  generateRepoVoiceover,
  normalizeVoiceProviderMode,
  type TimedNarrationShot,
  type TtsAudioFormat,
  type VoiceProviderMode,
} from '../voice.js';

interface ParsedVoiceCli {
  owner: string;
  repoName: string;
  language?: VoiceLanguage;
  provider?: VoiceProviderMode;
  voice?: string;
  format: TtsAudioFormat;
  noAi: boolean;
  refreshBrief: boolean;
  includeLiveSite: boolean;
}

function parseVoiceCli(argv: readonly string[], defaultOwner: string): ParsedVoiceCli {
  let repoArg: string | undefined;
  let language: VoiceLanguage | undefined;
  let provider: VoiceProviderMode | undefined;
  let voice: string | undefined;
  let format: TtsAudioFormat = 'mp3';
  let noAi = false;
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
      if (!val) throw new Error('--provider requires a value (auto | edge-tts | piper).');
      provider = normalizeVoiceProviderMode(val);
      i += 1;
    } else if (token === '--voice') {
      const val = argv[i + 1];
      if (!val) throw new Error('--voice requires a voice name or Piper .onnx path.');
      voice = val.trim();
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
      'Missing repository name. Usage: npm run voice -- <repo-name> [--lang en|ur|roman-ur] [--provider auto|edge-tts|piper] [--voice <name>] [--format mp3|wav] [--no-ai] [--refresh-brief]',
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
      format,
      noAi,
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
    format,
    noAi,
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
    durationMs: number;
    timingSource: 'provider' | 'estimated';
    timingNote?: string;
    loudnessLufs: number;
    audioPath: string;
    metadataPath: string;
    srtPath: string;
    dryRun: boolean;
  },
): void {
  const words = countSpokenWords(script.fullScript);
  console.log(`\n=== Video Narration Script: ${repoFullName} ===`);
  console.log(
    `Language: ${script.language} | Words: ${words} | Est: ${script.estimatedDurationSec}s | Actual: ${(meta.durationMs / 1000).toFixed(1)}s`,
  );
  console.log(
    `Script Source: ${meta.scriptSource} | TTS: ${meta.provider} (${meta.voice}) | Timing: ${meta.timingSource} | Loudness: ${meta.loudnessLufs} LUFS`,
  );
  if (meta.timingNote) {
    console.log(`Timing Note: ${meta.timingNote}`);
  }
  console.log('\n--- Spoken Script ---');
  console.log(script.fullScript);

  console.log('\n--- Shot List ---');
  timedShots.forEach((shot, index) => {
    console.log(
      `${index + 1}. [${formatClock(shot.startSec)} -> ${formatClock(shot.endSec)}] (hint ${shot.startHint}s)`,
    );
    console.log(`   Spoken: ${shot.text}`);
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
  const providerMode = args.provider ?? normalizeVoiceProviderMode(getVoiceProviderEnv());
  const voiceOverride = args.voice ?? getVoiceName();

  let fullName = `${args.owner}/${args.repoName}`;
  let repoUrl = `https://github.com/${fullName}`;
  let homepageUrl: string | null = null;
  let brief: ProjectBrief;

  const cached = args.refreshBrief ? null : await loadCachedBrief(args.repoName, briefsDir);
  if (cached) {
    fullName = cached.fullName;
    repoUrl = `https://github.com/${cached.fullName}`;
    homepageUrl = extractHomepageFromBrief(cached.brief);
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

  const scriptResult = await generateNarrationScript(
    {
      repoName: args.repoName,
      fullName,
      repoUrl,
      homepageUrl,
      brief,
      language,
    },
    {
      apiKey: args.noAi ? undefined : geminiApiKey,
      model: geminiModel,
    },
  );

  if (scriptResult.source === 'fallback' && scriptResult.fallbackReason) {
    console.error(`Script fallback: ${scriptResult.fallbackReason}`);
  }

  const voiceResult = await generateRepoVoiceover(args.repoName, scriptResult.script, {
    mediaDir,
    dryRun,
    voice: voiceOverride,
    format: args.format,
    providerMode,
    edgeOptions: { voiceOverride },
    piperOptions: {
      piperBin: getPiperBin(),
      modelPath: getPiperModelPath(),
      modelPathEn: getPiperModelPathEn(),
      modelPathUr: getPiperModelPathUr(),
    },
    ffmpegPath: getFfmpegPath(),
    onWarning: (msg) => console.error(`Warning: ${msg}`),
  });

  printScriptAndShots(fullName, scriptResult.script, voiceResult.metadata.timedShots, {
    scriptSource: scriptResult.source,
    provider: voiceResult.metadata.provider,
    voice: voiceResult.metadata.voice,
    durationMs: voiceResult.metadata.durationMs,
    timingSource: voiceResult.metadata.timingSource,
    timingNote: voiceResult.metadata.timingNote,
    loudnessLufs: voiceResult.metadata.loudnessLufs,
    audioPath: voiceResult.audioPath,
    metadataPath: voiceResult.metadataPath,
    srtPath: voiceResult.srtPath,
    dryRun: voiceResult.dryRun,
  });
}

main().catch((error: unknown) => {
  console.error(`Voice generation failed: ${redactErrorMessage(error)}`);
  process.exitCode = 1;
});
