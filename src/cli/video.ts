import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  collectProjectBriefInput,
  getOrGenerateBrief,
  loadCachedBrief,
  type ProjectBrief,
} from '../brief.js';
import { sanitizeRepoSlug } from '../card.js';
import {
  getBrandAvatarPath,
  getBriefsDir,
  getCardsDir,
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
  getVideoAvatarClip,
  getVideoMusicTrack,
  getVoiceLangEnv,
  getVoiceName,
  getVoiceProviderEnv,
  isDryRun,
  loadDotEnv,
} from '../env.js';
import { redactErrorMessage } from '../redact.js';
import {
  generateNarrationScript,
  normalizeVoiceLang,
  type NarrationScript,
  type VoiceLanguage,
} from '../script.js';
import { renderRepoVideos } from '../video.js';
import {
  generateRepoVoiceover,
  normalizeVoiceProviderMode,
  type RepoVoiceoverMetadata,
  type VoiceProviderMode,
  type WordTimestamp,
} from '../voice.js';

interface ParsedVideoCli {
  owner: string;
  repoName: string;
  language?: VoiceLanguage;
  provider?: VoiceProviderMode;
  voice?: string;
  music?: string;
  avatarClip?: string;
  noAi: boolean;
  skipCapture: boolean;
  refreshVoice: boolean;
  refreshBrief: boolean;
}

function parseVideoCli(argv: readonly string[], defaultOwner: string): ParsedVideoCli {
  let repoArg: string | undefined;
  let language: VoiceLanguage | undefined;
  let provider: VoiceProviderMode | undefined;
  let voice: string | undefined;
  let music: string | undefined;
  let avatarClip: string | undefined;
  let noAi = false;
  let skipCapture = false;
  let refreshVoice = false;
  let refreshBrief = false;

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
    } else if (token === '--refresh-voice') {
      refreshVoice = true;
    } else if (token === '--refresh-brief') {
      refreshBrief = true;
    } else if (!token.startsWith('--') && !repoArg) {
      repoArg = token;
    }
  }

  const trimmed = repoArg?.trim();
  if (!trimmed) {
    throw new Error(
      'Missing repository name. Usage: npm run video -- <repo-name> [--lang en|ur|roman-ur] [--no-capture] [--no-ai] [--music <track|none>] [--avatar-clip <path>] [--refresh-voice]',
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
      music,
      avatarClip,
      noAi,
      skipCapture,
      refreshVoice,
      refreshBrief,
    };
  }

  return {
    owner: defaultOwner,
    repoName: trimmed,
    language,
    provider,
    voice,
    music,
    avatarClip,
    noAi,
    skipCapture,
    refreshVoice,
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

async function tryLoadExistingVoiceover(
  mediaDir: string,
  repoSlug: string,
  language: VoiceLanguage,
): Promise<{ voiceoverPath: string; metadata: RepoVoiceoverMetadata } | null> {
  const dir = path.join(path.resolve(mediaDir), repoSlug);
  const metaPath = path.join(dir, 'voice.json');
  const mp3Path = path.join(dir, 'voice.mp3');

  try {
    await access(mp3Path);
    const raw = await readFile(metaPath, 'utf8');
    const parsed = JSON.parse(raw) as RepoVoiceoverMetadata;
    if (parsed.version === 1 && parsed.language === language && parsed.script?.fullScript) {
      return { voiceoverPath: mp3Path, metadata: parsed };
    }
  } catch {
    // Voiceover not cached yet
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
  const language = args.language ?? normalizeVoiceLang(getVoiceLangEnv());
  const providerMode = args.provider ?? normalizeVoiceProviderMode(getVoiceProviderEnv());
  const voiceOverride = args.voice ?? getVoiceName();
  const musicTrack = args.music ?? getVideoMusicTrack();
  const avatarClipPath =
    args.avatarClip ??
    getVideoAvatarClip() ??
    (await tryResolveDefaultAvatarClip(mediaDir, slug));

  // 1. Load or generate project brief
  let fullName = `${args.owner}/${args.repoName}`;
  let repoUrl = `https://github.com/${fullName}`;
  let homepageUrl: string | null = null;
  let brief: ProjectBrief;

  const cachedBrief = args.refreshBrief ? null : await loadCachedBrief(args.repoName, briefsDir);
  if (cachedBrief) {
    fullName = cachedBrief.fullName;
    repoUrl = `https://github.com/${cachedBrief.fullName}`;
    homepageUrl = extractHomepageFromBrief(cachedBrief.brief);
    brief = cachedBrief.brief;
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
  }

  // 2. Reuse existing voiceover or generate it automatically (Phase 10)
  let script: NarrationScript;
  let voiceoverPath: string;
  let durationMs: number;
  let words: WordTimestamp[];

  const existingVoice =
    args.refreshVoice || dryRun
      ? null
      : await tryLoadExistingVoiceover(mediaDir, slug, language);

  if (existingVoice) {
    console.error(`Reusing existing voiceover at ${existingVoice.voiceoverPath}.`);
    script = existingVoice.metadata.script;
    voiceoverPath = existingVoice.voiceoverPath;
    durationMs = existingVoice.metadata.durationMs;
    words = existingVoice.metadata.words;
  } else {
    const scriptRes = await generateNarrationScript(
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
    const voiceRes = await generateRepoVoiceover(args.repoName, scriptRes.script, {
      mediaDir,
      dryRun,
      voice: voiceOverride,
      providerMode,
      edgeOptions: { voiceOverride },
      piperOptions: {
        piperBin: getPiperBin(),
        modelPath: getPiperModelPath(),
        modelPathEn: getPiperModelPathEn(),
        modelPathUr: getPiperModelPathUr(),
      },
      ffmpegPath,
      onWarning: (msg) => console.error(`Warning: ${msg}`),
    });
    script = scriptRes.script;
    voiceoverPath = voiceRes.audioPath;
    durationMs = voiceRes.metadata.durationMs;
    words = voiceRes.metadata.words;
  }

  // 3. Render vertical (1080x1920), landscape (1920x1080), and 15s teaser cuts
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
    },
    {
      mediaDir,
      cardsDir,
      musicTrack,
      avatarPath,
      avatarClipPath,
      allowedOwner: defaultOwner,
      ffmpegPath,
      dryRun,
      skipCapture: args.skipCapture,
      fetchAvatarFromGitHub: true,
      onProgress: (msg) => console.error(`[video] ${msg}`),
    },
  );

  console.log(`\n=== Video Render Summary: ${fullName} ===`);
  console.log(
    `Mode: ${videoRes.dryRun ? 'DRY_RUN' : 'RENDERED'} | Capture: ${videoRes.captureMode} | Music: ${videoRes.musicTrack ?? 'none'} | Avatar Clip: ${videoRes.avatarClipUsed ? 'yes' : 'no'}`,
  );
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

main().catch((error: unknown) => {
  console.error(`Video render failed: ${redactErrorMessage(error)}`);
  process.exitCode = 1;
});
