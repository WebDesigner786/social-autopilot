import { access } from 'node:fs/promises';
import path from 'node:path';
import { sanitizeRepoSlug } from '../card.js';
import { getFfmpegPath, getMediaDir, isDryRun, loadDotEnv } from '../env.js';
import { normalizeVariantLang, type VariantLang } from '../lang-plan.js';
import { redactErrorMessage } from '../redact.js';
import {
  CAPTION_DRIFT_THRESHOLD_MS,
  DEFAULT_SILENCE_MIN_DURATION_SEC,
  DEFAULT_SILENCE_NOISE_DB,
  runVoiceSyncCheck,
} from '../voice.js';

interface ParsedSyncCheckCli {
  repoName: string;
  lang?: VariantLang;
  audioPath?: string;
  srtPath?: string;
  thresholdMs: number;
  noiseDb: number;
  minSilenceSec: number;
  json: boolean;
}

function parseSyncCheckCli(argv: readonly string[]): ParsedSyncCheckCli {
  let repoArg: string | undefined;
  let lang: VariantLang | undefined;
  let audioPath: string | undefined;
  let srtPath: string | undefined;
  let thresholdMs = CAPTION_DRIFT_THRESHOLD_MS;
  let noiseDb = DEFAULT_SILENCE_NOISE_DB;
  let minSilenceSec = DEFAULT_SILENCE_MIN_DURATION_SEC;
  let json = false;

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    if (token === '--lang' || token === '--language') {
      const val = argv[i + 1];
      if (!val) throw new Error(`${token} requires a value (en | ur).`);
      lang = normalizeVariantLang(val);
      i += 1;
    } else if (token === '--audio') {
      const val = argv[i + 1];
      if (!val) throw new Error('--audio requires a file path.');
      audioPath = path.resolve(val);
      i += 1;
    } else if (token === '--srt') {
      const val = argv[i + 1];
      if (!val) throw new Error('--srt requires a file path.');
      srtPath = path.resolve(val);
      i += 1;
    } else if (token === '--threshold') {
      const val = Number(argv[i + 1]);
      if (!Number.isFinite(val) || val < 0) {
        throw new Error('--threshold requires a non-negative number of milliseconds.');
      }
      thresholdMs = Math.round(val);
      i += 1;
    } else if (token === '--noise-db') {
      const val = Number(argv[i + 1]);
      if (!Number.isFinite(val)) throw new Error('--noise-db requires a numeric dB value (e.g. -35).');
      noiseDb = val;
      i += 1;
    } else if (token === '--min-silence') {
      const val = Number(argv[i + 1]);
      if (!Number.isFinite(val) || val <= 0) {
        throw new Error('--min-silence requires a positive number of seconds (e.g. 0.25).');
      }
      minSilenceSec = val;
      i += 1;
    } else if (token === '--json') {
      json = true;
    } else if (!token.startsWith('--') && !repoArg) {
      repoArg = token;
    }
  }

  const trimmed = repoArg?.trim();
  if (!trimmed) {
    throw new Error(
      'Missing repository name. Usage: npm run voice:sync-check -- <repo-name> [--audio <path>] [--srt <path>] [--threshold 300] [--json]',
    );
  }

  const repoName = trimmed.includes('/') ? trimmed.split('/')[1] ?? trimmed : trimmed;
  return { repoName, lang, audioPath, srtPath, thresholdMs, noiseDb, minSilenceSec, json };
}

function fmtSec(ms: number | null): string {
  if (ms === null) return '-';
  return `${(ms / 1000).toFixed(2)}s`;
}

async function resolveDefaultAudioPath(repoMediaDir: string): Promise<string> {
  const candidates = [path.join(repoMediaDir, 'voice.mp3'), path.join(repoMediaDir, 'voice.wav')];
  for (const candidate of candidates) {
    try {
      await access(candidate);
      return candidate;
    } catch {
      // try next
    }
  }
  return candidates[0]!;
}

async function resolveMediaTargetDir(mediaRoot: string, slug: string, lang?: VariantLang): Promise<string> {
  if (lang) {
    return path.join(mediaRoot, slug, lang);
  }
  // Prefer language variant subdir if present, else legacy flat folder
  for (const candidate of [
    path.join(mediaRoot, slug, 'ur'),
    path.join(mediaRoot, slug, 'en'),
    path.join(mediaRoot, slug),
  ]) {
    try {
      await access(path.join(candidate, 'captions.srt'));
      return candidate;
    } catch {
      // try next
    }
  }
  return path.join(mediaRoot, slug);
}

async function main(): Promise<void> {
  loadDotEnv();
  const args = parseSyncCheckCli(process.argv.slice(2));
  const slug = sanitizeRepoSlug(args.repoName);
  const repoMediaDir = await resolveMediaTargetDir(getMediaDir(), slug, args.lang);
  const audioPath = args.audioPath ?? (await resolveDefaultAudioPath(repoMediaDir));
  const srtPath = args.srtPath ?? path.join(repoMediaDir, 'captions.srt');
  const dryRun = isDryRun();

  if (dryRun) {
    console.log(
      `[DRY_RUN=true] Would run ffmpeg silencedetect (${args.noiseDb}dB, d=${args.minSilenceSec}s) on "${audioPath}" and compare cues from "${srtPath}" (drift flag threshold: ${args.thresholdMs}ms).`,
    );
    return;
  }

  const report = await runVoiceSyncCheck({
    audioPath,
    srtPath,
    thresholdMs: args.thresholdMs,
    noiseDb: args.noiseDb,
    minSilenceSec: args.minSilenceSec,
    ffmpegPath: getFfmpegPath(),
  });

  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  console.log(`\n=== Caption Sync Check: ${slug} ===`);
  console.log(`Audio: ${report.audioPath}`);
  console.log(`SRT:   ${report.srtPath}`);
  console.log(
    `Duration: ${fmtSec(report.totalDurationMs)} | Speech Segments: ${report.speechSegmentCount} | Silences: ${report.silenceIntervalCount} | Drift Threshold: ${report.thresholdMs}ms`,
  );

  console.log('\n--- Detected Speech Segments ---');
  for (const seg of report.speechSegments) {
    console.log(
      `  seg#${seg.index}: ${fmtSec(seg.startMs)} -> ${fmtSec(seg.endMs)} (${seg.durationMs}ms)`,
    );
  }

  console.log('\n--- Caption Cues vs Speech Segments ---');
  for (const cue of report.cues) {
    const status = cue.flagged ? `[DRIFT > ${report.thresholdMs}ms]` : '[OK]';
    const segRange =
      cue.matchedSegmentIndex !== null
        ? `seg#${cue.matchedSegmentIndex} [${fmtSec(cue.matchedSegmentStartMs)}..${fmtSec(cue.matchedSegmentEndMs)}]`
        : 'none';
    console.log(
      `  #${String(cue.index).padStart(2, '0')} ${status.padEnd(16)} cue=[${fmtSec(cue.startMs)}..${fmtSec(cue.endMs)}] | ${segRange} | drift=${cue.driftMs}ms (lead=${cue.leadingSilenceMs}ms, trail=${cue.trailingSilenceMs}ms, edge=${cue.boundaryDriftMs}ms) | "${cue.text}"`,
    );
  }

  console.log('\n--- Summary ---');
  console.log(
    `Cues: ${report.totalCues} | Flagged (>${report.thresholdMs}ms): ${report.flaggedCount} | Max Drift: ${report.maxDriftMs}ms | Avg Drift: ${report.avgDriftMs}ms`,
  );
  if (report.recommendWhisper) {
    console.log(
      `Recommendation: ${report.flaggedCount} cue(s) exceeded ${report.thresholdMs}ms drift. Consider running with CAPTION_ALIGN=whisper (optional CPU Whisper aligner) if tighter word sync is needed.`,
    );
  } else {
    console.log(`All ${report.totalCues} caption cues are within the ${report.thresholdMs}ms drift threshold.`);
  }
}

main().catch((error: unknown) => {
  console.error(`Voice sync check failed: ${redactErrorMessage(error)}`);
  process.exitCode = 1;
});
