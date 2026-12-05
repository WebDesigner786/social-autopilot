import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  BUNDLED_CAPTION_FONTS,
  bundledFontPath,
  CAPTION_FONTS,
  DEFAULT_FONTS_DIR,
  REQUIRED_CODE_POINTS_BY_FONT,
  verifyBundledFontFile,
} from './fonts.js';
import { generateAssCaptions } from './video.js';
import type { WordTimestamp } from './voice.js';

export type ProbeCommandRunner = (
  file: string,
  args: readonly string[],
  options: { cwd: string },
) => Promise<{ stdout: string; stderr: string }>;

/** Static checks of every bundled caption font file (family, Bold, static, embeddable, coverage). */
export async function checkBundledCaptionFontFiles(fontsDir: string = DEFAULT_FONTS_DIR): Promise<string[]> {
  const problems: string[] = [];
  for (const font of BUNDLED_CAPTION_FONTS) {
    let buf: Buffer;
    try {
      buf = await readFile(bundledFontPath(font, fontsDir));
    } catch {
      problems.push(`${font.file}: not found in ${path.resolve(fontsDir)}.`);
      continue;
    }
    problems.push(...verifyBundledFontFile(font, buf, REQUIRED_CODE_POINTS_BY_FONT.get(font) ?? []));
    try {
      await readFile(path.resolve(fontsDir, font.licenseFile));
    } catch {
      problems.push(`${font.licenseFile}: OFL license text missing next to ${font.file}.`);
    }
  }
  return problems;
}

/** One cue (only the last token ends a sentence) exercising every Urdu letter, mark, Urdu digit, Urdu punctuation and a mixed Latin run. */
export const PROBE_URDU_WORDS = [
  'ریپوزیٹری', 'آپ', 'ءآأؤإئ', 'ابةتثج', 'حخدذرز', 'سشصضطظ', 'عغفقكل', 'منهوىي', 'ٹپچڈڑژ',
  'کگںھہۂ', 'ۃیےۓ', 'کتابِ', 'فوراً', 'اوّل', '۰۱۲۳۴۵۶۷۸۹،', 'Autopilot', 'Live', 'Test',
  '2026', 'm-abdullah.me', 'ہے؛', 'کیا؟',
];
export const PROBE_LATIN_WORDS = ['Autopilot', 'Live', 'Test', '2026:', 'm-abdullah.me', '“quoted”', '—', '…'];

function probeWords(words: readonly string[]): WordTimestamp[] {
  return words.map((word, i) => ({ word, startMs: i * 10, endMs: i * 10 + 10 }));
}

export interface LibassFontProbeResult {
  ok: boolean;
  problems: string[];
  selections: string[];
}

/**
 * Renders one frame of a real generated caption cue (Urdu RTL with a Latin run, and English)
 * through ffmpeg/libass with `fontsdir` and reads libass's verbose log: each expected family must
 * resolve to the bundled Bold face (`fontselect: (Inter, 700, 0) -> Inter-Bold`), and no glyph
 * may fall back to another font (`Glyph 0x.. not found, selecting one more font`).
 */
export async function probeLibassCaptionFonts(options: {
  runCommand: ProbeCommandRunner;
  ffmpegPath?: string;
  fontsDir?: string;
}): Promise<LibassFontProbeResult> {
  const fontsDir = path.resolve(options.fontsDir ?? DEFAULT_FONTS_DIR);
  const ffmpeg = options.ffmpegPath?.trim() || 'ffmpeg';
  const workDir = await mkdtemp(path.join(os.tmpdir(), 'caption-font-probe-'));
  const problems: string[] = [];
  const selections: string[] = [];
  try {
    const cases = [
      {
        label: 'urdu',
        ass: generateAssCaptions(probeWords(PROBE_URDU_WORDS), {
          orientation: 'landscape',
          rtl: true,
          maxWordsPerGroup: 100,
          maxCharsPerGroup: 10_000,
        }),
        expect: [CAPTION_FONTS.urdu.font, CAPTION_FONTS.urdu.latinFont],
      },
      {
        label: 'english',
        ass: generateAssCaptions(probeWords(PROBE_LATIN_WORDS), {
          orientation: 'landscape',
          maxWordsPerGroup: 100,
          maxCharsPerGroup: 10_000,
        }),
        expect: [CAPTION_FONTS.latin.font],
      },
    ];
    // Copies of exactly the bundled files, addressed relative to cwd=workDir, keep the filter
    // string free of drive letters and escaping on every OS.
    await mkdir(path.join(workDir, 'fonts'));
    for (const font of BUNDLED_CAPTION_FONTS) {
      await copyFile(bundledFontPath(font, fontsDir), path.join(workDir, 'fonts', font.file));
    }
    for (const c of cases) {
      await writeFile(path.join(workDir, `${c.label}.ass`), c.ass, 'utf8');
      const { stdout, stderr } = await options.runCommand(ffmpeg, [
        '-hide_banner',
        '-nostdin',
        '-v',
        'verbose',
        '-f',
        'lavfi',
        '-i',
        'color=c=black:s=1920x1080:d=0.1',
        '-vf',
        `ass=filename=${c.label}.ass:fontsdir=fonts`,
        '-frames:v',
        '1',
        '-f',
        'null',
        '-',
      ], { cwd: workDir });
      const log = `${stdout}\n${stderr}`;
      const lines = log.split(/\r?\n/);
      selections.push(...lines.filter((l) => l.includes('fontselect:')).map((l) => `${c.label}: ${l.replace(/^.*fontselect:\s*/, '')}`));
      for (const font of c.expect) {
        const wanted = `fontselect: (${font.family}, 700, 0) -> ${font.postscriptName},`;
        if (!log.includes(wanted)) {
          problems.push(`${c.label}: libass did not select bundled ${font.file} for "${font.family}" (bold).`);
        }
      }
      for (const l of lines.filter((x) => /Glyph 0x[0-9A-F]+ not found/i.test(x))) {
        problems.push(`${c.label}: ${l.replace(/^\[[^\]]*\]\s*/, '')}`);
      }
    }
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
  return { ok: problems.length === 0, problems, selections };
}
