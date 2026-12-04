import { access } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { sanitizeRepoSlug } from '../card.js';
import { getFfmpegPath, getMediaDir, isDryRun, loadDotEnv } from '../env.js';
import { normalizeVariantLang, VARIANT_LANGS, type VariantLang } from '../lang-plan.js';
import { redactErrorMessage } from '../redact.js';
import {
  CAPTION_DRIFT_THRESHOLD_MS,
  DEFAULT_SILENCE_MIN_DURATION_SEC,
  DEFAULT_SILENCE_NOISE_DB,
  runVoiceSyncCheck,
} from '../voice.js';

export interface ParsedSyncCheckCli {
  repoName: string;
  lang?: VariantLang;
  audioPath?: string;
  srtPath?: string;
  thresholdMs: number;
  noiseDb: number;
  minSilenceSec: number;
  json: boolean;
}

export interface SyncCheckTarget {
  label: string;
  lang?: VariantLang;
  mediaDir: string;
  audioPath: string;
  srtPath: string;
}

export function parseSyncCheckCli(argv: readonly string[]): ParsedSyncCheckCli {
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
      'Missing repository name. Usage: npm run voice:sync-check -- <repo-name> [--lang en|ur] [--audio <path>] [--srt <path>] [--threshold 300] [--json]',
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

/**
 * Resolves exact sync-check targets:
 * - When `--lang <en|ur>` is specified, targets ONLY `media/<repo>/<lang>` (never silently falls back to another language).
 * - When explicit `--audio` or `--srt` is provided without `--lang`, checks that single explicit target.
 * - When `--lang` is omitted, discovers ALL existing language variants (`en`, `ur`), falling back to legacy flat `media/<repo>` if none exist.
 */
export async function resolveSyncCheckTargets(
  mediaRoot: string,
  slug: string,
  options: { lang?: VariantLang; audioPath?: string; srtPath?: string } = {},
): Promise<SyncCheckTarget[]> {
  if (options.lang) {
    const dir = path.join(mediaRoot, slug, options.lang);
    return [
      {
        label: `${slug}/${options.lang}`,
        lang: options.lang,
        mediaDir: dir,
        audioPath: options.audioPath ?? (await resolveDefaultAudioPath(dir)),
        srtPath: options.srtPath ?? path.join(dir, 'captions.srt'),
      },
    ];
  }

  if (options.audioPath || options.srtPath) {
    const dir = options.srtPath
      ? path.dirname(options.srtPath)
      : options.audioPath
        ? path.dirname(options.audioPath)
        : path.join(mediaRoot, slug);
    return [
      {
        label: slug,
        mediaDir: dir,
        audioPath: options.audioPath ?? (await resolveDefaultAudioPath(dir)),
        srtPath: options.srtPath ?? path.join(dir, 'captions.srt'),
      },
    ];
  }

  const found: SyncCheckTarget[] = [];
  for (const variant of VARIANT_LANGS) {
    const dir = path.join(mediaRoot, slug, variant);
    const srt = path.join(dir, 'captions.srt');
    try {
      await access(srt);
      found.push({
        label: `${slug}/${variant}`,
        lang: variant,
        mediaDir: dir,
        audioPath: await resolveDefaultAudioPath(dir),
        srtPath: srt,
      });
    } catch {
      // Variant not present
    }
  }

  if (found.length > 0) {
    return found;
  }

  const flatDir = path.join(mediaRoot, slug);
  return [
    {
      label: slug,
      mediaDir: flatDir,
      audioPath: await resolveDefaultAudioPath(flatDir),
      srtPath: path.join(flatDir, 'captions.srt'),
    },
  ];
}

async function main(): Promise<void> {
  loadDotEnv();
  const args = parseSyncCheckCli(process.argv.slice(2));
  const slug = sanitizeRepoSlug(args.repoName);
  const targets = await resolveSyncCheckTargets(getMediaDir(), slug, {
    lang: args.lang,
    audioPath: args.audioPath,
    srtPath: args.srtPath,
  });
  const dryRun = isDryRun();

  if (dryRun) {
    for (const target of targets) {
      console.log(
        `[DRY_RUN=true] [${target.label}] Would run ffmpeg silencedetect (${args.noiseDb}dB, d=${args.minSilenceSec}s) on "${target.audioPath}" and compare cues from "${target.srtPath}" (drift flag threshold: ${args.thresholdMs}ms).`,
      );
    }
    return;
  }

  const reports = [];
  for (const target of targets) {
    const report = await runVoiceSyncCheck({
      audioPath: target.audioPath,
      srtPath: target.srtPath,
      thresholdMs: args.thresholdMs,
      noiseDb: args.noiseDb,
      minSilenceSec: args.minSilenceSec,
      ffmpegPath: getFfmpegPath(),
    });
    reports.push({ target, report });
  }

  if (args.json) {
    console.log(
      JSON.stringify(reports.length === 1 ? reports[0]!.report : reports.map((r) => ({ lang: r.target.lang, ...r.report })), null, 2),
    );
    return;
  }

  for (const { target, report } of reports) {
    console.log(`\n=== Caption Sync Check: ${target.label} ===`);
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
}

const isEntrypoint =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint) {
  main().catch((error: unknown) => {
    console.error(`Voice sync check failed: ${redactErrorMessage(error)}`);
    process.exitCode = 1;
  });
}
