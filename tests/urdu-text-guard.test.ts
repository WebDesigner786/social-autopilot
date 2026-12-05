import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ProjectBrief } from '../src/brief.js';
import {
  buildFallbackScript,
  buildScriptSystemPrompt,
  validateNarrationScript,
  type NarrationScriptInput,
} from '../src/script.js';
import {
  assertRenderableUrduCaptionText,
  findDisallowedRomanUrduChars,
  findDisallowedUrduScriptChars,
  findHindiVocabularyInRomanUrdu,
  findHindiVocabularyInUrduScript,
  findNonLatinLetters,
  findStrayUrduDiacritics,
  HINDI_ONLY_URDU_SCRIPT_WORDS,
} from '../src/urdu-text-guard.js';
import { assertBurnableCaptionWords } from '../src/video.js';
import { describeUrduScriptCorruption, loadApprovedScriptFromVoiceJson } from '../src/voice.js';

// Exact corrupted tokens from live run 47428625837 (UR spokenScript), by code point:
// "آٹومی" + Bengali "টেড", "ڈیپلائ" + Bengali "মেন্ট", and "سکے" + damma + "۔".
const RUN_AUTOMATED = 'آٹومیটেড';
const RUN_DEPLOYMENT = 'ڈیپلائমেন্ট';
const RUN_SAKAY_DAMMA = 'سکےُ۔';
const RUN_HOOK = `کیا آپ کو ${RUN_AUTOMATED} ${RUN_DEPLOYMENT} ٹیسٹ کرنے میں مشکل ہوتی ہے؟`;

const CLEAN_URDU =
  'کیا آپ کو آٹومیٹڈ ڈیپلائمنٹ ٹیسٹ کرنے میں مشکل ہوتی ہے؟ یہ پراجیکٹ HTML اور Next.js پر بنا ہے، فوراً اوّل درجے پر ۲۰۲۶ میں “m-abdullah.me” دیکھیں۔';

const BRIEF: ProjectBrief = {
  oneLiner:
    'Create PKR invoices in 60 seconds, attach your Raast QR, IBAN, JazzCash, or EasyPaisa details, and get paid faster with polite, scheduled WhatsApp reminders.',
  problem:
    'Freelancers in Pakistan spend too much time chasing unpaid PKR invoices manually across spreadsheets and WhatsApp messages.',
  solution:
    'Wasooli generates branded PKR invoices with Raast QR, IBAN, JazzCash, and EasyPaisa payment details and schedules polite WhatsApp follow-ups.',
  features: [
    'Generate PKR invoices in 60 seconds with local payment details.',
    'Schedule polite WhatsApp payment reminders automatically.',
  ],
  techStack: ['TypeScript', 'Next.js', 'Supabase'],
  targetAudience: 'Pakistani freelancers and small agencies billing clients in PKR.',
  buildStory: 'I built Wasooli using TypeScript, Next.js, and Supabase while studying BSCS at NUST SEECS.',
  keyNumbers: [],
  contentAngles: [
    { type: 'launch', hook: 'Introducing Wasooli', angle: 'Launch Wasooli for Pakistani freelancers.' },
  ],
  confidenceNote: 'Grounded in repository metadata.',
};

const UR_INPUT: NarrationScriptInput = {
  repoName: 'wasooli',
  homepageUrl: 'https://wasooli-gold.vercel.app',
  brief: BRIEF,
  language: 'ur',
};

function errorsOf(script: unknown): string {
  const result = validateNarrationScript(script, UR_INPUT);
  return result.success ? '' : result.errors.join('\n');
}

describe('Urdu-script character allow-list (run 47428625837 regression)', () => {
  it('flags the Bengali code points spliced into the run\'s Urdu loanwords', () => {
    const issues = findDisallowedUrduScriptChars(RUN_HOOK);
    expect(new Set(issues.map((i) => i.block))).toEqual(new Set(['Bengali']));
    expect(issues.map((i) => i.codePoint)).toEqual(
      expect.arrayContaining(['U+099F', 'U+09C7', 'U+09A1', 'U+09AE', 'U+09A8', 'U+09CD']),
    );
    expect(new Set(issues.map((i) => i.token))).toEqual(new Set([RUN_AUTOMATED, RUN_DEPLOYMENT]));
  });

  it('accepts clean Urdu with Urdu punctuation, digits, ZWNJ, curly quotes and allowed Latin tokens', () => {
    expect(findDisallowedUrduScriptChars(`${CLEAN_URDU} نئے‌پن`)).toEqual([]);
  });

  it('rejects Devanagari, emoji and bidi control characters', () => {
    const blocks = findDisallowedUrduScriptChars('یہ प्रयोग ہے 🚀 ‫اور⁧').map((i) => i.block);
    expect(blocks).toContain('Devanagari');
    expect(blocks).toContain('emoji/symbol');
    expect(blocks).toContain('bidi embedding control');
    expect(blocks).toContain('bidi isolate control');
  });

  it('flags stray vowel marks on ے but not legitimate tanwin/shadda', () => {
    expect(findStrayUrduDiacritics(`جا ${RUN_SAKAY_DAMMA}`)).toEqual([RUN_SAKAY_DAMMA]);
    expect(findStrayUrduDiacritics('فوراً اوّل تقریباً')).toEqual([]);
  });

  it('throws at render time for the run\'s caption text and passes clean text', () => {
    expect(() => assertRenderableUrduCaptionText(RUN_HOOK)).toThrow(/Bengali/);
    expect(() => assertRenderableUrduCaptionText(CLEAN_URDU)).not.toThrow();
  });
});

describe('Roman Urdu character allow-list', () => {
  it('flags the Urdu-script word that leaked into the run\'s Roman caption', () => {
    const issues = findDisallowedRomanUrduChars('ki tasdeeq ke liye مخصوص testing mahol');
    expect(issues.length).toBeGreaterThan(0);
    expect(issues.every((i) => i.token === 'مخصوص' && i.block === 'Arabic')).toBe(true);
    expect(findDisallowedRomanUrduChars('Kia ap ko “automated” deployment test karne mein mushkil hoti hai?')).toEqual([]);
  });

  it('post captions: allows emoji (incl. variation selectors, skin tones, keycaps) but not non-Latin letters', () => {
    expect(findNonLatinLetters('Zabardast ❤️ 👍🏽 1️⃣ #WebDev')).toEqual([]);
    expect(findNonLatinLetters('Yeh مخصوص hai').map((i) => i.token)).toContain('مخصوص');
    expect(findNonLatinLetters('Yeh प्रयोग hai').map((i) => i.block)).toContain('Devanagari');
  });
});

describe('Hindi-only vocabulary lexicon', () => {
  it('detects Sanskrit-derived words in Urdu script with Urdu suggestions', () => {
    // پریوگ spelled by code point so a typo in the lexicon file cannot hide a miss.
    const prayog = 'پریوگ';
    const hits = findHindiVocabularyInUrduScript(`اس کا ${prayog} آسان ہے، سمسیا کا سمادھان۔`);
    expect(hits).toEqual(
      expect.arrayContaining([
        { word: prayog, suggestion: 'استعمال' },
        { word: 'سمسیا', suggestion: 'مسئلہ' },
        { word: 'سمادھان', suggestion: 'حل' },
      ]),
    );
  });

  it('folds Arabic ي/ك/ه variants and strips diacritics before matching', () => {
    // "پريوگ" with Arabic yeh U+064A
    expect(findHindiVocabularyInUrduScript('پريوگ')).toHaveLength(1);
    // "کیول" with Arabic kaf U+0643
    expect(findHindiVocabularyInUrduScript('كیول')).toHaveLength(1);
  });

  it('does not flag standard Urdu (including the run\'s clean words and the template fallback)', () => {
    expect(findHindiVocabularyInUrduScript(CLEAN_URDU)).toEqual([]);
    expect(
      findHindiVocabularyInUrduScript('مکمل تفصیلات اور میرا پورٹ فولیو دیکھنے کے لیے ملاحظہ کریں۔ سوچنا اتر'),
    ).toEqual([]);
    const fallback = buildFallbackScript(UR_INPUT);
    expect(findHindiVocabularyInUrduScript(fallback.spokenScript)).toEqual([]);
    expect(findHindiVocabularyInRomanUrdu(fallback.captionScript)).toEqual([]);
  });

  it('every lexicon key is pure Urdu script (no stray Latin or Indic letters)', () => {
    for (const key of Object.keys(HINDI_ONLY_URDU_SCRIPT_WORDS)) {
      expect(findDisallowedUrduScriptChars(key), key).toEqual([]);
      expect(/[A-Za-z]/.test(key), key).toBe(false);
    }
  });

  it('detects Roman Hindi words case-insensitively, ignoring punctuation', () => {
    const hits = findHindiVocabularyInRomanUrdu('Is ka Prayog asaan hai, samasya ka samadhan.');
    expect(hits.map((h) => h.word)).toEqual(['prayog', 'samasya', 'samadhan']);
    expect(findHindiVocabularyInRomanUrdu('Is ka istemal asaan hai, masla ka hal.')).toEqual([]);
  });
});

describe('validateNarrationScript rejects (so Gemini regenerates)', () => {
  const valid = buildFallbackScript(UR_INPUT);

  it('accepts the clean Urdu template fallback', () => {
    expect(errorsOf(valid)).toBe('');
  });

  it('Bengali letters in shot spokenText and in beat fields', () => {
    const bad = {
      ...valid,
      hook: RUN_HOOK,
      shots: valid.shots.map((s, i) => (i === 0 ? { ...s, spokenText: `${s.spokenText} ${RUN_DEPLOYMENT}` } : s)),
    };
    const errors = errorsOf(bad);
    expect(errors).toMatch(/shot 1 spokenText contains characters outside Urdu \(Arabic\) script.*Bengali/);
    expect(errors).toMatch(/hook contains characters outside Urdu/);
  });

  it('Hindi vocabulary in Urdu spokenScript', () => {
    const bad = { ...valid, spokenScript: valid.spokenScript.replace('۔', ' سمسیا۔') };
    expect(errorsOf(bad)).toMatch(/spokenScript uses Hindi \(Sanskrit-derived\) words.*"سمسیا" -> "مسئلہ"/);
  });

  it('Urdu-script words or Hindi words inside Roman captions', () => {
    const bad = {
      ...valid,
      captionScript: `${valid.captionScript} مخصوص`,
      shots: valid.shots.map((s, i) => (i === 1 ? { ...s, text: `${s.text} prayog` } : s)),
    };
    const errors = errorsOf(bad);
    expect(errors).toMatch(/captionScript must be pure Roman Urdu/);
    expect(errors).toMatch(/shot 2 text uses Hindi .*"prayog" -> "istemal"/);
  });

  it('stray vowel marks on ے', () => {
    const bad = { ...valid, problem: `${valid.problem} ${RUN_SAKAY_DAMMA}` };
    expect(errorsOf(bad)).toMatch(/problem has stray vowel marks/);
  });
});

describe('Gemini Urdu prompt', () => {
  it('demands standard Persian/Arabic-derived Urdu and script purity, without priming Indic glyphs', () => {
    const prompt = buildScriptSystemPrompt('ur');
    expect(prompt).toMatch(/Standard Urdu vocabulary ONLY/);
    expect(prompt).toMatch(/Persian\/Arabic-derived/);
    expect(prompt).toMatch(/NEVER emit Devanagari, Bengali/);
    expect(/[ऀ-෿]/u.test(prompt)).toBe(false);
    expect(buildScriptSystemPrompt('en')).not.toMatch(/Standard Urdu vocabulary/);
  });
});

describe('render and reuse guards', () => {
  it('assertBurnableCaptionWords blocks bad Urdu-script and Roman captions, skips English', () => {
    const words = (t: string) => t.split(' ').map((word) => ({ word }));
    expect(() => assertBurnableCaptionWords(words(RUN_HOOK), 'urdu-script')).toThrow(/Bengali/);
    expect(() => assertBurnableCaptionWords(words(CLEAN_URDU), 'urdu-script')).not.toThrow();
    expect(() => assertBurnableCaptionWords(words('ke liye مخصوص testing'), 'roman-ur-fallback')).toThrow(
      /non-Latin/,
    );
    expect(() => assertBurnableCaptionWords(words('ke liye makhsoos testing'), 'roman-ur')).not.toThrow();
    expect(() => assertBurnableCaptionWords(words('naïve café'), 'english')).not.toThrow();
  });

  it('refuses to reuse a cached voice.json whose Urdu script is corrupted', async () => {
    const valid = buildFallbackScript(UR_INPUT);
    expect(describeUrduScriptCorruption(valid)).toBeUndefined();

    const corrupted = { ...valid, spokenScript: `${valid.spokenScript} ${RUN_DEPLOYMENT}` };
    expect(describeUrduScriptCorruption(corrupted)).toMatch(/Bengali/);

    const dir = await mkdtemp(path.join(os.tmpdir(), 'urdu-guard-'));
    try {
      await mkdir(path.join(dir, 'wasooli', 'ur'), { recursive: true });
      await writeFile(
        path.join(dir, 'wasooli', 'ur', 'voice.json'),
        JSON.stringify({ version: 1, language: 'ur', script: corrupted }),
      );
      await expect(
        loadApprovedScriptFromVoiceJson({ mediaDir: dir, repoName: 'wasooli', language: 'ur' }),
      ).rejects.toThrow(/Urdu script-purity check/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
