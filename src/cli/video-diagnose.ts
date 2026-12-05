import { getFfmpegPath, getMediaDir, loadDotEnv } from '../env.js';
import { normalizeVariantLang, type VariantLang } from '../lang-plan.js';
import { redactErrorMessage } from '../redact.js';
import {
  diagnoseRepoVideos,
  formatVideoDiagnoseReport,
} from '../video-diagnose.js';

interface ParsedDiagnoseCli {
  repoName: string;
  lang: VariantLang | 'all';
  rawCapturePaths: string[];
  mockupRectOverride?: { x: number; y: number; width: number; height: number };
  madThreshold?: number;
  json: boolean;
}

function parseRectArg(raw: string): { x: number; y: number; width: number; height: number } {
  const parts = raw.split(',').map((p) => Number(p.trim()));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n) || n < 0)) {
    throw new Error(`Invalid --mockup-rect "${raw}". Expected "x,y,width,height" (e.g. 280,204,520,1040).`);
  }
  return { x: parts[0]!, y: parts[1]!, width: parts[2]!, height: parts[3]! };
}

function parseDiagnoseCli(argv: readonly string[]): ParsedDiagnoseCli {
  let repoArg: string | undefined;
  let lang: VariantLang | 'all' = 'all';
  const rawCapturePaths: string[] = [];
  let mockupRectOverride: { x: number; y: number; width: number; height: number } | undefined;
  let madThreshold: number | undefined;
  let json = false;

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    if (token === '--lang' || token === '--language') {
      const val = argv[i + 1]?.trim().toLowerCase();
      if (!val) throw new Error(`${token} requires a value (en | ur | all).`);
      lang = val === 'all' || val === 'both' ? 'all' : normalizeVariantLang(val);
      i += 1;
    } else if (token === '--raw' || token === '--raw-capture') {
      const val = argv[i + 1]?.trim();
      if (!val) throw new Error(`${token} requires a path to a raw .webm or .mp4 capture file.`);
      rawCapturePaths.push(val);
      i += 1;
    } else if (token === '--mockup-rect') {
      const val = argv[i + 1]?.trim();
      if (!val) throw new Error('--mockup-rect requires x,y,width,height.');
      mockupRectOverride = parseRectArg(val);
      i += 1;
    } else if (token === '--mad-threshold') {
      const val = Number(argv[i + 1]);
      if (!Number.isFinite(val) || val < 0) {
        throw new Error('--mad-threshold requires a non-negative number (e.g. 0.35).');
      }
      madThreshold = val;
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
      'Missing repository name. Usage: npm run video:diagnose -- <repo-name> [--lang en|ur|all] [--raw <capture.webm>] [--mockup-rect x,y,w,h] [--mad-threshold 0.35] [--json]',
    );
  }

  const repoName = trimmed.includes('/') ? trimmed.split('/').pop()! : trimmed;
  return {
    repoName,
    lang,
    rawCapturePaths,
    mockupRectOverride,
    madThreshold,
    json,
  };
}

async function main(): Promise<void> {
  loadDotEnv();
  const args = parseDiagnoseCli(process.argv.slice(2));
  const report = await diagnoseRepoVideos(args.repoName, {
    mediaDir: getMediaDir(),
    lang: args.lang,
    rawCapturePaths: args.rawCapturePaths,
    mockupRectOverride: args.mockupRectOverride,
    nearIdenticalMadThreshold: args.madThreshold,
    ffmpegPath: getFfmpegPath(),
  });

  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatVideoDiagnoseReport(report));
  }

  if (!report.checks.passed) {
    process.exitCode = 1;
  }
}

main().catch((error: unknown) => {
  console.error(`Video diagnostics failed: ${redactErrorMessage(error)}`);
  process.exitCode = 1;
});
