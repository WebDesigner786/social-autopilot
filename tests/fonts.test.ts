import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { checkBundledCaptionFontFiles, probeLibassCaptionFonts } from '../src/caption-font-probe.js';
import { deriveProjectPalette } from '../src/card-palette.js';
import {
  BUNDLED_CAPTION_FONTS,
  bundledFontPath,
  CAPTION_FONTS,
  DEFAULT_FONTS_DIR,
  findMissingCaptionFonts,
  INTER_BOLD,
  NOTO_NASTALIQ_URDU_BOLD,
  readSfntFontInfo,
  REQUIRED_CODE_POINTS_BY_FONT,
  REQUIRED_URDU_CODE_POINTS,
  splitScriptRuns,
  verifyBundledFontFile,
} from '../src/fonts.js';
import {
  assertAssCaptionsWithinZoneAndClearOfMockup,
  assertBurnableCaptionWords,
  estimateAssCaptionBounds,
  generateAssCaptions,
  getDeviceMockupOuterBounds,
  getVerticalTitleChipRow,
  REELS_SAFE_MARGINS,
  renderDeviceFrameOverlayPng,
  URDU_RTL_CAPTION_PRESETS,
} from '../src/video.js';

const words = (list: string[]) => list.map((word, i) => ({ word, startMs: i * 400, endMs: i * 400 + 350 }));

describe('bundled caption fonts (src/fonts.ts)', () => {
  it('ships exactly the configured OFL fonts as loadable static Bold faces with their license texts', async () => {
    expect(BUNDLED_CAPTION_FONTS.map((f) => f.file).sort()).toEqual(['Inter-Bold.ttf', 'NotoNastaliqUrdu-Bold.ttf']);
    expect(await findMissingCaptionFonts()).toEqual([]);
    expect(await checkBundledCaptionFontFiles()).toEqual([]);
    for (const font of BUNDLED_CAPTION_FONTS) {
      const info = readSfntFontInfo(readFileSync(bundledFontPath(font)));
      expect(info).toMatchObject({ family: font.family, postscriptName: font.postscriptName, weightClass: 700, fsType: 0, isVariable: false });
      const license = readFileSync(path.resolve(DEFAULT_FONTS_DIR, font.licenseFile), 'utf8');
      expect(license).toContain('SIL Open Font License, Version 1.1');
      expect(license).toMatch(/Copyright (\(c\) )?\d{4} The (Noto|Inter) Project Authors/);
    }
    // The old Naskh caption font is gone
    expect(() => readFileSync(path.resolve(DEFAULT_FONTS_DIR, 'NotoNaskhArabic.ttf'))).toThrow();
  });

  it('committed Noto Nastaliq Urdu covers every Urdu letter, mark, Urdu digit and Urdu punctuation', () => {
    const info = readSfntFontInfo(readFileSync(bundledFontPath(NOTO_NASTALIQ_URDU_BOLD)));
    const missing = REQUIRED_URDU_CODE_POINTS.filter((cp) => !info.hasCodePoint(cp));
    expect(missing).toEqual([]);
    for (const ch of 'ٹڈڑںھہےۓ۰۱۲۳۴۵۶۷۸۹۔؟،') expect(info.hasCodePoint(ch.codePointAt(0)!)).toBe(true);
    // Latin is NOT in Nastaliq, which is why Latin runs are switched to Inter
    expect(info.hasCodePoint('A'.codePointAt(0)!)).toBe(false);
    // Bengali/Devanagari are in neither font
    const inter = readSfntFontInfo(readFileSync(bundledFontPath(INTER_BOLD)));
    for (const ch of 'অআকহি') {
      expect(info.hasCodePoint(ch.codePointAt(0)!)).toBe(false);
      expect(inter.hasCodePoint(ch.codePointAt(0)!)).toBe(false);
    }
  });

  it('verifyBundledFontFile rejects a wrong, truncated or under-covering font', () => {
    const inter = readFileSync(bundledFontPath(INTER_BOLD));
    expect(verifyBundledFontFile(INTER_BOLD, inter, REQUIRED_CODE_POINTS_BY_FONT.get(INTER_BOLD)!)).toEqual([]);
    // Inter presented as the Urdu font: wrong family + no Urdu glyphs
    const asUrdu = verifyBundledFontFile(NOTO_NASTALIQ_URDU_BOLD, inter, REQUIRED_URDU_CODE_POINTS).join('\n');
    expect(asUrdu).toMatch(/family "Inter", expected "Noto Nastaliq Urdu"/);
    expect(asUrdu).toMatch(/missing glyphs for U\+0621/);
    expect(verifyBundledFontFile(INTER_BOLD, Buffer.from('not a font'), [])[0]).toMatch(/unreadable/);
  });

  it('fails closed when a font or its license is missing', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'fonts-missing-'));
    try {
      await writeFile(path.join(dir, INTER_BOLD.file), readFileSync(bundledFontPath(INTER_BOLD)));
      const problems = await findMissingCaptionFonts(BUNDLED_CAPTION_FONTS, dir);
      expect(problems.join('\n')).toMatch(/Noto Nastaliq Urdu: ".*NotoNastaliqUrdu-Bold.ttf" not found/);
      expect(problems.join('\n')).toMatch(/Inter: license file "OFL-Inter.txt" missing/);
      expect((await checkBundledCaptionFontFiles(dir)).length).toBeGreaterThan(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('sizes per language are configured in one place and used by the ASS styles', () => {
    expect(CAPTION_FONTS.urdu).toMatchObject({
      font: { family: 'Noto Nastaliq Urdu' },
      fontSize: { landscape: 95, vertical: 108 },
      latinFont: { family: 'Inter' },
      latinFontSize: { landscape: 60, vertical: 68 },
    });
    expect(CAPTION_FONTS.latin).toMatchObject({ font: { family: 'Inter' }, fontSize: { landscape: 62, vertical: 70 } });
    expect(URDU_RTL_CAPTION_PRESETS.landscape.fontSize).toBe(95);
    expect(URDU_RTL_CAPTION_PRESETS.vertical.fontSize).toBe(108);
    expect(REELS_SAFE_MARGINS.landscape.fontSize).toBe(62);
    expect(REELS_SAFE_MARGINS.vertical.fontSize).toBe(70);

    const en = words(['Testing', 'automated', 'deployment']);
    expect(generateAssCaptions(en, { orientation: 'landscape' })).toMatch(/^Style: Caption,Inter,62,.*,-1,0,0,0,/m);
    expect(generateAssCaptions(en, { orientation: 'vertical' })).toMatch(/^Style: Caption,Inter,70,/m);
    const ur = words(['ڈیپلائمنٹ', 'چیک']);
    expect(generateAssCaptions(ur, { orientation: 'landscape', rtl: true })).toMatch(/^Style: Caption,Noto Nastaliq Urdu,95,.*,-1,0,0,0,.*,-1$/m);
    expect(generateAssCaptions(ur, { orientation: 'vertical', rtl: true })).toMatch(/^Style: Caption,Noto Nastaliq Urdu,108,/m);
  });
});

describe('Latin runs inside Urdu caption lines', () => {
  it('puts the spaces next to a Latin word inside the Latin run, keeps Urdu-Urdu spaces Arabic', () => {
    expect(splitScriptRuns('Autopilot Live Test ریپوزیٹری ایک')).toEqual([
      { kind: 'latin', text: 'Autopilot Live Test ' },
      { kind: 'arabic', text: 'ریپوزیٹری ایک' },
    ]);
    expect(splitScriptRuns('لیے m-abdullah.me وزٹ کریں۔')).toEqual([
      { kind: 'arabic', text: 'لیے' },
      { kind: 'latin', text: ' m-abdullah.me ' },
      { kind: 'arabic', text: 'وزٹ کریں۔' },
    ]);
    // ASCII digits / punctuation are Latin (Nastaliq lacks ? @ % ; ' "), Urdu digits and ۔ ؟ stay Urdu
    expect(splitScriptRuns('سال 2026؟ ۲۰۲۶')).toEqual([
      { kind: 'arabic', text: 'سال' },
      { kind: 'latin', text: ' 2026' },
      { kind: 'arabic', text: '؟ ۲۰۲۶' },
    ]);
    // ZWNJ stays with its Arabic run
    expect(splitScriptRuns('نئی‌بات')).toEqual([{ kind: 'arabic', text: 'نئی‌بات' }]);
  });

  it('emits Inter / Nastaliq font switches with the spaces inside the Inter run and a color-only highlight', () => {
    const ass = generateAssCaptions(words(['اس', 'Autopilot', 'Live', 'Test', 'ریپوزیٹری']), {
      orientation: 'landscape',
      rtl: true,
    });
    const cues = ass.split('\n').filter((l) => l.startsWith('Dialogue:'));
    expect(cues[0]).toContain(
      '{\\b700}‏⁧{\\c&H0045E6FF&}اس{\\fnInter\\fs60}{\\c&H00FFFFFF&} Autopilot Live Test {\\fnNoto Nastaliq Urdu\\fs95}ریپوزیٹری⁩',
    );
    expect(cues[2]).toContain('{\\fnInter\\fs60} Autopilot {\\c&H0045E6FF&}Live{\\c&H00FFFFFF&} Test {\\fnNoto Nastaliq Urdu\\fs95}');
    for (const cue of cues) {
      expect(cue).not.toMatch(/\\r|\\fscx/);
      // a space next to a Latin word is never drawn in Nastaliq: no space right before switching to
      // Inter, none right after switching back to Nastaliq
      expect(cue).not.toMatch(/ \{\\fnInter/);
      expect(cue).not.toMatch(/\{\\fnNoto Nastaliq Urdu\\fs95\} /);
    }
    // Pure Urdu cues carry no font switches; English cues never switch fonts either
    expect(generateAssCaptions(words(['کیا', 'آپ']), { orientation: 'vertical', rtl: true })).not.toContain('\\fn');
    expect(generateAssCaptions(words(['Testing', 'm-abdullah.me']), { orientation: 'vertical' })).not.toContain('\\fn');
  });

  it('escapes ASS braces/backslashes inside runs exactly once', () => {
    const ass = generateAssCaptions(words(['کوڈ', '{x}', 'a\\b']), { orientation: 'landscape', rtl: true });
    expect(ass).toContain('\\{x\\} a\\\\b');
    expect(ass).not.toContain('\\\\{');
  });
});

describe('Urdu/Bengali text guard stays in front of the new fonts', () => {
  it('still rejects Bengali, Devanagari and other non-Urdu scripts before any ASS is burned', () => {
    expect(() => assertBurnableCaptionWords(words(['আমি', 'ভালো']), 'urdu-script')).toThrow();
    expect(() => assertBurnableCaptionWords(words(['ڈیپلائمنٹ', 'অ']), 'urdu-script')).toThrow();
    expect(() => assertBurnableCaptionWords(words(['परीक्षण']), 'urdu-script')).toThrow();
    expect(() => assertBurnableCaptionWords(words(['ব্যবহার']), 'roman-ur')).toThrow();
    expect(() => assertBurnableCaptionWords(words(['Autopilot', 'Live', 'Test', 'ریپوزیٹری', '2026']), 'urdu-script')).not.toThrow();
  });
});

describe('caption-height estimator for Nastaliq lines', () => {
  it('uses per-font metrics: mixed and wrapped Urdu cues stay inside the caption zone', () => {
    const mixed = generateAssCaptions(words(['Autopilot', 'Live', 'Test', 'ریپوزیٹری', 'ایک']), { orientation: 'landscape', rtl: true });
    const est = assertAssCaptionsWithinZoneAndClearOfMockup({ assText: mixed, orientation: 'landscape' });
    expect(est.maxWrappedLines).toBe(1);
    // Tall Nastaliq ink reaches ~1.2 em above the line box (measured), plus outline
    expect(est.captionBounds.y).toBeLessThanOrEqual(1080 - 92 - Math.round(1.2 * 95) - 6);
    expect(est.captionBounds.y + est.captionBounds.height).toBeLessThanOrEqual(1000);

    // A real 2-line vertical Urdu wrap fits; the estimator counts both lines
    const longV = generateAssCaptions(words(['ڈیپلائمنٹ', 'ٹیسٹنگ', 'ڈاکومنٹیشن', 'انٹیگریشن']), {
      orientation: 'vertical',
      rtl: true,
      maxWordsPerGroup: 4,
      maxCharsPerGroup: 60,
    });
    const v = assertAssCaptionsWithinZoneAndClearOfMockup({ assText: longV, orientation: 'vertical' });
    expect(v.maxWrappedLines).toBe(2);
    expect(v.captionBounds.y).toBeGreaterThanOrEqual(1290);

    // Explicit \N line counting and Inter-only widths
    const enV = generateAssCaptions(words(['deployment', 'pipelines', 'and', 'documentation']), { orientation: 'vertical', maxCharsPerGroup: 60 });
    expect(estimateAssCaptionBounds(enV, 'vertical').maxWrappedLines).toBe(2);
  });

  it('a cue too tall for the landscape zone still fails the guard', () => {
    const huge = generateAssCaptions(words(['ڈیپلائمنٹ', 'ٹیسٹنگ']), { orientation: 'landscape', rtl: true }).replace(
      'Noto Nastaliq Urdu,95,',
      'Noto Nastaliq Urdu,180,',
    );
    expect(() => assertAssCaptionsWithinZoneAndClearOfMockup({ assText: huge, orientation: 'landscape' })).toThrow(/Caption zone violation/);
  });
});

describe('vertical title chip vs device mockup', () => {
  it('title chip row ends above the phone and browser mockups and stays on canvas', () => {
    for (const device of ['phone', 'browser'] as const) {
      const row = getVerticalTitleChipRow(device);
      const mockup = getDeviceMockupOuterBounds('vertical', device);
      expect(row.y).toBeGreaterThanOrEqual(100);
      expect(row.y + row.height).toBeLessThanOrEqual(mockup.y - 10);
      expect(row.x + row.width).toBeLessThanOrEqual(1080 - 64);
    }
    expect(getDeviceMockupOuterBounds('vertical', 'phone')).toEqual({ x: 264, y: 188, width: 552, height: 1072 });
  });

  it('renders the full project title in the chip without the bezel covering it', async () => {
    const palette = await deriveProjectPalette({ repoName: 'autopilot-live-test', language: 'HTML', screenshotBytes: undefined });
    const png = await renderDeviceFrameOverlayPng('vertical', 'phone', palette, {
      title: 'Autopilot Live Test',
      urlLabel: 'autopilot-live-test.vercel.app',
    });
    const row = getVerticalTitleChipRow('phone');
    const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    // Rightmost bright (text) pixel of the chip, left half of the canvas only (the label sits on the right)
    let maxTextX = -1;
    for (let y = row.y; y < row.y + row.height; y += 1) {
      for (let x = 0; x < info.width / 2; x += 1) {
        const i = (y * info.width + x) * 4;
        if (data[i]! > 200 && data[i + 1]! > 200 && data[i + 2]! > 200 && data[i + 3]! > 200) maxTextX = Math.max(maxTextX, x);
      }
    }
    // "Autopilot Live Test" at 28px bold runs well past the phone's left bezel (x=264), which used to cover it
    expect(maxTextX).toBeGreaterThan(330);
    // And the row is fully above the phone bezel
    expect(row.y + row.height).toBeLessThan(getDeviceMockupOuterBounds('vertical', 'phone').y);
  });
});

describe('libass font probe (fonts:check --probe-ffmpeg)', () => {
  const okLog = [
    '[Parsed_ass_0 @ 1] fontselect: (Noto Nastaliq Urdu, 700, 0) -> NotoNastaliqUrdu-Bold, 0, NotoNastaliqUrdu-Bold',
    '[Parsed_ass_0 @ 1] fontselect: (Inter, 700, 0) -> Inter-Bold, 0, Inter-Bold',
  ].join('\n');

  it('passes when libass selects both bundled Bold faces with no glyph fallback', async () => {
    const calls: string[][] = [];
    const res = await probeLibassCaptionFonts({
      runCommand: async (_file, args) => {
        calls.push([...args]);
        return { stdout: '', stderr: okLog };
      },
    });
    expect(res).toMatchObject({ ok: true, problems: [] });
    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain('ass=filename=urdu.ass:fontsdir=fonts');
  });

  it('fails on a system-font substitution or a glyph fallback', async () => {
    const res = await probeLibassCaptionFonts({
      runCommand: async () => ({
        stdout: '',
        stderr:
          '[x] fontselect: (Noto Nastaliq Urdu, 700, 0) -> NotoNastaliqUrdu-Bold, 0, NotoNastaliqUrdu-Bold\n' +
          '[x] fontselect: (Inter, 700, 0) -> DejaVuSans-Bold, 0, DejaVuSans-Bold\n' +
          '[x] Glyph 0x9BE not found, selecting one more font for (Noto Nastaliq Urdu, 700, 0)',
      }),
    });
    expect(res.ok).toBe(false);
    expect(res.problems.join('\n')).toMatch(/did not select bundled Inter-Bold.ttf/);
    expect(res.problems.join('\n')).toMatch(/Glyph 0x9BE not found/);
  });
});
