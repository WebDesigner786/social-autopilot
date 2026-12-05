import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { checkBundledCaptionFontFiles, probeLibassCaptionFonts } from '../caption-font-probe.js';
import { BUNDLED_CAPTION_FONTS, DEFAULT_FONTS_DIR } from '../fonts.js';

const execFileAsync = promisify(execFile);

/**
 * Fail-fast check for burned-in caption fonts (used by the Render Project Video workflow):
 *   npm run fonts:check                   static checks of assets/fonts (family, Bold, static, OFL, glyphs)
 *   npm run fonts:check -- --probe-ffmpeg also renders a probe frame through ffmpeg/libass and requires
 *                                         the bundled faces to be selected with no glyph fallback
 * Exit code 1 on any problem.
 */
async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const probe = args.includes('--probe-ffmpeg');
  const fontsDirArg = args.find((a) => a.startsWith('--fonts-dir='));
  const fontsDir = fontsDirArg ? fontsDirArg.slice('--fonts-dir='.length) : DEFAULT_FONTS_DIR;

  const problems = await checkBundledCaptionFontFiles(fontsDir);
  console.log(`Caption fonts in ${fontsDir}: ${BUNDLED_CAPTION_FONTS.map((f) => `${f.file} (${f.family} Bold)`).join(', ')}`);

  if (probe && problems.length === 0) {
    const result = await probeLibassCaptionFonts({
      fontsDir,
      ffmpegPath: process.env.FFMPEG_PATH,
      runCommand: async (file, argv, opts) => {
        try {
          return await execFileAsync(file, [...argv], { cwd: opts.cwd, maxBuffer: 16 * 1024 * 1024 });
        } catch (error) {
          const e = error as { stdout?: string; stderr?: string; message: string };
          throw new Error(`${file} failed: ${(e.stderr || e.message).slice(-2000)}`);
        }
      },
    });
    for (const s of result.selections) console.log(`  libass ${s}`);
    problems.push(...result.problems);
  }

  if (problems.length > 0) {
    for (const p of problems) console.error(`::error::${p}`);
    process.exitCode = 1;
    return;
  }
  console.log(probe ? 'OK: files valid and libass selects the bundled Bold faces with no glyph fallback.' : 'OK: files valid.');
}

main().catch((error: unknown) => {
  console.error(`::error::fonts:check failed: ${(error as Error).message}`);
  process.exitCode = 1;
});
