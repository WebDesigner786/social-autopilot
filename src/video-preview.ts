import { execFile as execFileCallback } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import sharp, { type OverlayOptions } from 'sharp';
import { sanitizeRepoSlug } from './card.js';
import { VARIANT_LANGS, type VariantLang } from './lang-plan.js';
import { redactErrorMessage } from './redact.js';
import { DEFAULT_MEDIA_DIR, type CommandRunner } from './voice.js';

const execFileAsync = promisify(execFileCallback);

export const DEFAULT_PREVIEW_INTERVAL_SEC = 3;

export type VideoCutKind = 'vertical' | 'landscape' | 'teaser';

export const VIDEO_PREVIEW_CUTS: ReadonlyArray<{ kind: VideoCutKind; fileName: string }> = [
  { kind: 'vertical', fileName: 'vertical.mp4' },
  { kind: 'landscape', fileName: 'landscape.mp4' },
  { kind: 'teaser', fileName: 'teaser-15s.mp4' },
];

export interface DiscoveredVideoCut {
  kind: VideoCutKind;
  lang?: VariantLang;
  label: string;
  fileName: string;
  videoPath: string;
}

export interface VideoPreviewSheetEntry {
  kind: VideoCutKind;
  lang?: VariantLang;
  label: string;
  videoPath: string;
  contactSheetPath: string;
  intervalSec: number;
  frameCount: number;
  width: number;
  height: number;
  bytes: number;
  plannedFfmpegArgs?: string[];
}

export interface GenerateVideoPreviewResult {
  dryRun: boolean;
  repoName: string;
  previewDir: string;
  manifestPath: string;
  intervalSec: number;
  sheets: VideoPreviewSheetEntry[];
}

export interface GenerateVideoPreviewOptions {
  mediaDir?: string;
  lang?: VariantLang | 'all';
  intervalSec?: number;
  ffmpegPath?: string;
  dryRun?: boolean;
  runCommand?: CommandRunner;
  onProgress?: (message: string) => void;
}

function escapeSvgText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatTimestampBadge(seconds: number): string {
  const safe = Math.max(0, Math.round(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

async function fileExistsNonEmpty(filePath: string): Promise<boolean> {
  try {
    const info = await stat(filePath);
    return info.isFile() && info.size > 0;
  } catch {
    return false;
  }
}

async function defaultRunCommand(
  command: string,
  args: readonly string[],
  options: { timeoutMs?: number } = {},
): Promise<{ stdout: string; stderr: string }> {
  const res = await execFileAsync(command, [...args], {
    timeout: options.timeoutMs ?? 120_000,
    maxBuffer: 10 * 1024 * 1024,
  });
  return {
    stdout: String(res.stdout ?? ''),
    stderr: String(res.stderr ?? ''),
  };
}

/**
 * Discovers rendered video cuts (`vertical.mp4`, `landscape.mp4`, `teaser-15s.mp4`)
 * for a repository across variant subfolders (`en/`, `ur/`) and legacy flat `media/<repo>/`.
 */
export async function discoverRepoVideoCuts(
  mediaDir: string,
  repoName: string,
  options: { lang?: VariantLang | 'all' } = {},
): Promise<DiscoveredVideoCut[]> {
  const slug = sanitizeRepoSlug(repoName);
  const repoDir = path.join(path.resolve(mediaDir), slug);
  const cuts: DiscoveredVideoCut[] = [];

  const targetLangs: VariantLang[] =
    options.lang && options.lang !== 'all' ? [options.lang] : [...VARIANT_LANGS];

  for (const lang of targetLangs) {
    const langDir = path.join(repoDir, lang);
    for (const spec of VIDEO_PREVIEW_CUTS) {
      const videoPath = path.join(langDir, spec.fileName);
      if (await fileExistsNonEmpty(videoPath)) {
        cuts.push({
          kind: spec.kind,
          lang,
          label: `${lang}-${spec.kind}`,
          fileName: spec.fileName,
          videoPath,
        });
      }
    }
  }

  // Also check legacy flat media/<repo>/ if no variant-folder cuts were found (or when lang is 'all'/unset)
  if (cuts.length === 0 || !options.lang || options.lang === 'all') {
    for (const spec of VIDEO_PREVIEW_CUTS) {
      const videoPath = path.join(repoDir, spec.fileName);
      if (await fileExistsNonEmpty(videoPath)) {
        cuts.push({
          kind: spec.kind,
          label: spec.kind,
          fileName: spec.fileName,
          videoPath,
        });
      }
    }
  }

  return cuts;
}

/**
 * Builds strict ffmpeg argv to extract 1 frame every `intervalSec` seconds (default 3s).
 */
export function buildFrameExtractArgs(
  videoPath: string,
  outputPattern: string,
  intervalSec: number = DEFAULT_PREVIEW_INTERVAL_SEC,
): string[] {
  const safeInterval = Number.isFinite(intervalSec) && intervalSec > 0 ? intervalSec : DEFAULT_PREVIEW_INTERVAL_SEC;
  const fpsExpr = Number.isInteger(safeInterval) ? `fps=1/${safeInterval}` : `fps=${(1 / safeInterval).toFixed(4)}`;
  return [
    '-hide_banner',
    '-y',
    '-i',
    videoPath,
    '-vf',
    fpsExpr,
    '-q:v',
    '2',
    outputPattern,
  ];
}

/**
 * Composes extracted video frames into a labeled contact sheet JPEG while preserving
 * each frame's exact native aspect ratio (vertical 9:16 vs landscape 16:9).
 */
export async function composePreviewContactSheet(
  framePaths: readonly string[],
  options: {
    title: string;
    subtitle: string;
    intervalSec: number;
    outputPath: string;
  },
): Promise<{ width: number; height: number; bytes: number; frameCount: number }> {
  if (framePaths.length === 0) {
    throw new Error(`No extracted frames available to compose contact sheet for "${options.title}".`);
  }

  const firstMeta = await sharp(framePaths[0]!).metadata();
  const srcW = firstMeta.width ?? 1080;
  const srcH = firstMeta.height ?? 1920;
  const isLandscape = srcW >= srcH;

  // Preserve exact native aspect ratio in thumbnails
  const thumbW = isLandscape ? 480 : 270;
  const thumbH = Math.max(120, Math.round((thumbW * srcH) / srcW));
  const cols = Math.min(framePaths.length, isLandscape ? 4 : 5);
  const rows = Math.ceil(framePaths.length / cols);

  const outerPad = 32;
  const headerH = 74;
  const gapX = 20;
  const gapY = 24;
  const labelH = 30;
  const cellH = thumbH + labelH;

  const sheetW = outerPad * 2 + cols * thumbW + (cols - 1) * gapX;
  const sheetH = outerPad * 2 + headerH + rows * cellH + (rows - 1) * gapY;

  const headerSvg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${sheetW}" height="${sheetH}">
      <rect width="${sheetW}" height="${sheetH}" fill="#0b1020"/>
      <text x="${outerPad}" y="${outerPad + 28}" fill="#f8fafc" font-family="sans-serif" font-size="24" font-weight="700">${escapeSvgText(options.title)}</text>
      <text x="${outerPad}" y="${outerPad + 54}" fill="#94a3b8" font-family="sans-serif" font-size="16" font-weight="500">${escapeSvgText(options.subtitle)}</text>
    </svg>`,
  );

  const composites: OverlayOptions[] = [];

  for (let i = 0; i < framePaths.length; i += 1) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const left = outerPad + col * (thumbW + gapX);
    const top = outerPad + headerH + row * (cellH + gapY);

    const thumbBuf = await sharp(framePaths[i]!)
      .resize(thumbW, thumbH, { fit: 'contain', background: { r: 11, g: 16, b: 32, alpha: 1 } })
      .png()
      .toBuffer();

    const ts = formatTimestampBadge(i * options.intervalSec);
    const labelSvg = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${thumbW}" height="${labelH}">
        <rect width="${thumbW}" height="${labelH}" fill="#131c31"/>
        <text x="10" y="20" fill="#e2e8f0" font-family="monospace" font-size="14" font-weight="700">#${String(i + 1).padStart(2, '0')} · ${ts}</text>
      </svg>`,
    );

    composites.push(
      { input: thumbBuf, left, top },
      { input: labelSvg, left, top: top + thumbH },
    );
  }

  await mkdir(path.dirname(options.outputPath), { recursive: true });
  const jpegBuf = await sharp(headerSvg)
    .composite(composites)
    .jpeg({ quality: 88, mozjpeg: true })
    .toBuffer();

  await writeFile(options.outputPath, jpegBuf);
  return {
    width: sheetW,
    height: sheetH,
    bytes: jpegBuf.byteLength,
    frameCount: framePaths.length,
  };
}

/**
 * Extracts frames every `intervalSec` seconds (default 3s) for each rendered cut
 * (`vertical`, `landscape`, `teaser`) and writes contact sheets into `media/<repo>/preview/`.
 */
export async function generateVideoPreviewContactSheets(
  repoName: string,
  options: GenerateVideoPreviewOptions = {},
): Promise<GenerateVideoPreviewResult> {
  const slug = sanitizeRepoSlug(repoName);
  const mediaRoot = path.resolve(options.mediaDir ?? DEFAULT_MEDIA_DIR);
  const previewDir = path.join(mediaRoot, slug, 'preview');
  const manifestPath = path.join(previewDir, 'preview.json');
  const intervalSec =
    options.intervalSec !== undefined && Number.isFinite(options.intervalSec) && options.intervalSec > 0
      ? options.intervalSec
      : DEFAULT_PREVIEW_INTERVAL_SEC;
  const ffmpegBin = options.ffmpegPath?.trim() || 'ffmpeg';
  const runCommand = options.runCommand ?? defaultRunCommand;

  const cuts = await discoverRepoVideoCuts(mediaRoot, slug, { lang: options.lang });
  if (cuts.length === 0) {
    throw new Error(
      `No rendered video cuts found for "${slug}" under ${path.join(mediaRoot, slug)}. Run "npm run video -- ${slug}" first.`,
    );
  }

  const sheets: VideoPreviewSheetEntry[] = [];

  if (options.dryRun) {
    for (const cut of cuts) {
      const contactSheetPath = path.join(previewDir, `${cut.label}-preview.jpg`);
      sheets.push({
        kind: cut.kind,
        ...(cut.lang ? { lang: cut.lang } : {}),
        label: cut.label,
        videoPath: cut.videoPath,
        contactSheetPath,
        intervalSec,
        frameCount: 0,
        width: 0,
        height: 0,
        bytes: 0,
        plannedFfmpegArgs: buildFrameExtractArgs(cut.videoPath, '<tmp>/frame-%03d.png', intervalSec),
      });
    }
    return {
      dryRun: true,
      repoName: slug,
      previewDir,
      manifestPath,
      intervalSec,
      sheets,
    };
  }

  await mkdir(previewDir, { recursive: true });
  const workDir = await mkdtemp(path.join(os.tmpdir(), 'social-autopilot-preview-'));

  try {
    for (const cut of cuts) {
      const cutFramesDir = path.join(workDir, cut.label);
      await mkdir(cutFramesDir, { recursive: true });
      const outPattern = path.join(cutFramesDir, 'frame-%03d.png');
      const args = buildFrameExtractArgs(cut.videoPath, outPattern, intervalSec);

      options.onProgress?.(`Extracting frames every ${intervalSec}s from ${cut.videoPath}...`);
      try {
        await runCommand(ffmpegBin, args, { timeoutMs: 120_000 });
      } catch (error) {
        const msg = redactErrorMessage(error);
        if (/ENOENT/i.test(msg)) {
          throw new Error(
            `ffmpeg binary "${ffmpegBin}" not found on PATH. Install ffmpeg or set FFMPEG_PATH.`,
          );
        }
        throw new Error(`ffmpeg preview extraction failed for ${cut.label}: ${msg}`);
      }

      const frameFiles = (await readdir(cutFramesDir))
        .filter((f) => /\.(?:png|jpe?g)$/i.test(f))
        .sort()
        .map((f) => path.join(cutFramesDir, f));

      if (frameFiles.length === 0) {
        throw new Error(`ffmpeg extracted 0 frames from "${cut.videoPath}".`);
      }

      const contactSheetPath = path.join(previewDir, `${cut.label}-preview.jpg`);
      const composed = await composePreviewContactSheet(frameFiles, {
        title: `${slug} — ${cut.label}`,
        subtitle: `Extracted ${frameFiles.length} frames (every ${intervalSec}s) from ${path.basename(cut.videoPath)}`,
        intervalSec,
        outputPath: contactSheetPath,
      });

      sheets.push({
        kind: cut.kind,
        ...(cut.lang ? { lang: cut.lang } : {}),
        label: cut.label,
        videoPath: cut.videoPath,
        contactSheetPath,
        intervalSec,
        frameCount: composed.frameCount,
        width: composed.width,
        height: composed.height,
        bytes: composed.bytes,
      });
    }

    const result: GenerateVideoPreviewResult = {
      dryRun: false,
      repoName: slug,
      previewDir,
      manifestPath,
      intervalSec,
      sheets,
    };
    await writeFile(manifestPath, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
    return result;
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}
