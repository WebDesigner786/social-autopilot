import path from 'node:path';
import {
  collectProjectBriefInput,
  getOrGenerateBrief,
  loadCachedBrief,
  type ProjectBrief,
} from '../brief.js';
import {
  getBriefsDir,
  getGeminiApiKey,
  getGeminiModel,
  getGeminiTtsModel,
  getGeminiTtsVoice,
  getGitHubToken,
  getGitHubUsername,
  getMediaDir,
  getPiperBin,
  getPiperModelPath,
  getPiperModelPathEn,
  getPiperModelPathUr,
  getPronunciationPath,
  getVoicePitch,
  getVoiceRate,
  isDryRun,
  loadDotEnv,
} from '../env.js';
import { redactErrorMessage } from '../redact.js';
import { generateNarrationScript } from '../script.js';
import { compareUrduVoices } from '../voice.js';

interface ParsedCompareCli {
  owner: string;
  repoName: string;
  rate?: string;
  pitch?: string;
  customText?: string;
  noAi: boolean;
  refreshBrief: boolean;
  includeLiveSite: boolean;
}

function parseCompareCli(argv: readonly string[], defaultOwner: string): ParsedCompareCli {
  let repoArg: string | undefined;
  let rate: string | undefined;
  let pitch: string | undefined;
  let customText: string | undefined;
  let noAi = false;
  let refreshBrief = false;
  let includeLiveSite = true;

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    if (token === '--rate') {
      const val = argv[i + 1];
      if (!val) throw new Error('--rate requires a value (e.g. -8%, +0%, default).');
      rate = val.trim();
      i += 1;
    } else if (token === '--pitch') {
      const val = argv[i + 1];
      if (!val) throw new Error('--pitch requires a value (e.g. +0Hz, -2Hz, default).');
      pitch = val.trim();
      i += 1;
    } else if (token === '--text') {
      const val = argv[i + 1];
      if (!val) throw new Error('--text requires an Urdu-script line to render.');
      customText = val.trim();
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
      'Missing repository name. Usage: npm run voice:compare -- <repo-name> [--rate -8%] [--pitch +0Hz] [--no-ai] [--text "<Urdu script line>"]',
    );
  }

  if (trimmed.includes('/')) {
    const [owner, repoName, ...rest] = trimmed.split('/');
    if (!owner || !repoName || rest.length > 0) {
      throw new Error(
        `Invalid repository identifier "${trimmed}". Expected <repo-name> or <owner>/<repo-name>.`,
      );
    }
    return { owner, repoName, rate, pitch, customText, noAi, refreshBrief, includeLiveSite };
  }

  return {
    owner: defaultOwner,
    repoName: trimmed,
    rate,
    pitch,
    customText,
    noAi,
    refreshBrief,
    includeLiveSite,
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

async function main(): Promise<void> {
  loadDotEnv();

  const defaultOwner = getGitHubUsername();
  const githubToken = getGitHubToken();
  const geminiApiKey = getGeminiApiKey();
  const geminiModel = getGeminiModel();
  const briefsDir = getBriefsDir();
  const mediaDir = getMediaDir();
  const dryRun = isDryRun();

  const args = parseCompareCli(process.argv.slice(2), defaultOwner);

  let sampleSpokenUrdu: string;
  let sampleCaptionRomanUrdu: string;

  if (args.customText) {
    sampleSpokenUrdu = args.customText;
    sampleCaptionRomanUrdu = args.customText;
  } else {
    let fullName = `${args.owner}/${args.repoName}`;
    let repoUrl = `https://github.com/${fullName}`;
    let homepageUrl: string | null = null;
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

    const scriptResult = await generateNarrationScript(
      {
        repoName: args.repoName,
        fullName,
        repoUrl,
        homepageUrl,
        brief,
        language: 'ur',
      },
      {
        apiKey: args.noAi ? undefined : geminiApiKey,
        model: geminiModel,
      },
    );

    // Take the first 3 shots (hook + problem + solution) so the sample is crisp (~12-18s)
    // and exercises the project name + tech terms through brand/pronunciation.json.
    const sampleShots = scriptResult.script.shots.slice(0, 3);
    sampleSpokenUrdu = sampleShots.map((s) => s.spokenText).join(' ');
    sampleCaptionRomanUrdu = sampleShots.map((s) => s.text).join(' ');
  }

  const comparison = await compareUrduVoices(
    args.repoName,
    sampleSpokenUrdu,
    sampleCaptionRomanUrdu,
    {
      mediaDir,
      rate: args.rate ?? getVoiceRate(),
      pitch: args.pitch ?? getVoicePitch(),
      dryRun,
      pronunciationPath: getPronunciationPath(),
      piperOptions: {
        piperBin: getPiperBin(),
        modelPath: getPiperModelPath(),
        modelPathEn: getPiperModelPathEn(),
        modelPathUr: getPiperModelPathUr(),
      },
      geminiOptions: {
        apiKey: geminiApiKey,
        model: getGeminiTtsModel(),
        voice: getGeminiTtsVoice(),
      },
    },
  );

  console.log(`\n=== Urdu Voice Comparison: ${comparison.repoName} ===`);
  console.log(`Directory: ${comparison.compareDir}`);
  console.log(`Tuning:    rate=${comparison.rate} | pitch=${comparison.pitch}`);
  console.log('\n--- Spoken Urdu (sent to TTS after pronunciation.json + pauses) ---');
  console.log(comparison.sampleSpokenText);
  console.log('\n--- Roman Urdu Captions (never sent to TTS) ---');
  console.log(comparison.sampleCaptionText);

  console.log('\n--- Verifiable Metrics ---');
  for (const entry of comparison.entries) {
    const fileLabel = entry.filePath ? path.basename(entry.filePath) : '-';
    if (entry.status === 'ok') {
      const durationSec = entry.durationMs ? `${(entry.durationMs / 1000).toFixed(2)}s` : '-';
      const kb = entry.bytes ? `${(entry.bytes / 1024).toFixed(1)} KB` : '-';
      console.log(
        `[OK]      ${entry.provider} | ${entry.voice} | file=${fileLabel} | duration=${durationSec} | size=${kb} | wordBoundaries=${entry.providerWordBoundaries}/${entry.expectedWords} (${entry.wordBoundaryCoveragePct}%, ${entry.timingSource ?? 'n/a'})`,
      );
      if (entry.note) {
        console.log(`          note: ${entry.note}`);
      }
    } else if (entry.status === 'skipped') {
      console.log(`[SKIPPED] ${entry.provider} | ${entry.voice} | ${entry.note ?? 'unavailable'}`);
    } else {
      console.log(
        `[FAILED]  ${entry.provider} | ${entry.voice} | error=${entry.error ?? 'unknown'}`,
      );
    }
  }

  console.log(`\nReport JSON: ${comparison.reportPath}`);
  console.log(
    'Listen to the files above and set VOICE_NAME=<chosen-voice> (and optionally VOICE_PROVIDER / VOICE_RATE / VOICE_PITCH) in .env.',
  );
}

main().catch((error: unknown) => {
  console.error(`Voice comparison failed: ${redactErrorMessage(error)}`);
  process.exitCode = 1;
});
