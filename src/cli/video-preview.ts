import { getFfmpegPath, getMediaDir, isDryRun, loadDotEnv } from '../env.js';
import { normalizeVariantLang, type VariantLang } from '../lang-plan.js';
import { redactErrorMessage } from '../redact.js';
import {
  DEFAULT_PREVIEW_INTERVAL_SEC,
  generateVideoPreviewContactSheets,
} from '../video-preview.js';

interface ParsedPreviewCli {
  repoName: string;
  lang: VariantLang | 'all';
  intervalSec: number;
}

function parsePreviewCli(argv: readonly string[]): ParsedPreviewCli {
  let repoArg: string | undefined;
  let lang: VariantLang | 'all' = 'all';
  let intervalSec = DEFAULT_PREVIEW_INTERVAL_SEC;

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    if (token === '--lang' || token === '--language') {
      const val = argv[i + 1]?.trim().toLowerCase();
      if (!val) throw new Error(`${token} requires a value (en | ur | all).`);
      lang = val === 'all' || val === 'both' ? 'all' : normalizeVariantLang(val);
      i += 1;
    } else if (token === '--interval' || token === '--every') {
      const val = Number(argv[i + 1]);
      if (!Number.isFinite(val) || val <= 0) {
        throw new Error(`${token} requires a positive number of seconds (default ${DEFAULT_PREVIEW_INTERVAL_SEC}).`);
      }
      intervalSec = val;
      i += 1;
    } else if (!token.startsWith('--') && !repoArg) {
      repoArg = token;
    }
  }

  const trimmed = repoArg?.trim();
  if (!trimmed) {
    throw new Error(
      'Missing repository name. Usage: npm run video:preview -- <repo-name> [--lang en|ur|all] [--interval 3]',
    );
  }

  const repoName = trimmed.includes('/') ? trimmed.split('/').pop()! : trimmed;
  return { repoName, lang, intervalSec };
}

async function main(): Promise<void> {
  loadDotEnv();

  const args = parsePreviewCli(process.argv.slice(2));
  const mediaDir = getMediaDir();
  const ffmpegPath = getFfmpegPath();
  const dryRun = isDryRun();

  const res = await generateVideoPreviewContactSheets(args.repoName, {
    mediaDir,
    lang: args.lang,
    intervalSec: args.intervalSec,
    ffmpegPath,
    dryRun,
    onProgress: (msg) => console.error(msg),
  });

  console.log(`\n=== Video Preview Contact Sheets: ${res.repoName} ===`);
  console.log(`Mode: ${res.dryRun ? 'DRY_RUN' : 'GENERATED'} | Interval: every ${res.intervalSec}s | Output: ${res.previewDir}`);
  for (const sheet of res.sheets) {
    if (res.dryRun) {
      console.log(`- [${sheet.label}] ${sheet.contactSheetPath} [planned from ${sheet.videoPath}]`);
    } else {
      const kb = (sheet.bytes / 1024).toFixed(1);
      console.log(
        `- [${sheet.label}] ${sheet.contactSheetPath} (${sheet.frameCount} frames, ${sheet.width}x${sheet.height}, ${kb} KB)`,
      );
    }
  }
  if (!res.dryRun) {
    console.log(`Manifest: ${res.manifestPath}`);
  }
}

main().catch((error: unknown) => {
  console.error(`Video preview failed: ${redactErrorMessage(error)}`);
  process.exitCode = 1;
});
