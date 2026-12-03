import { describe, expect, it } from 'vitest';
import {
  applyPronunciationDictionary,
  DEFAULT_PRONUNCIATION_PATH,
  loadPronunciationDictionary,
  respellHyphenatedDomainsForTts,
  type PronunciationDictionary,
} from '../src/pronunciation.js';

describe('brand/pronunciation.json & applyPronunciationDictionary', () => {
  it('loads brand/pronunciation.json with seeded Urdu and English URL entries', async () => {
    const dict = await loadPronunciationDictionary(DEFAULT_PRONUNCIATION_PATH);

    const requiredTerms = [
      'm-abdullah.me',
      'Next.js',
      'Supabase',
      'TypeScript',
      'PostgreSQL',
      'Wasooli',
      'PKR',
      'Raast',
      'WhatsApp',
      'SignalMend',
      'Prisma',
      'Fastify',
      'Redis',
      'HMAC-SHA256',
      'AES-256-GCM',
    ];
    for (const term of requiredTerms) {
      expect(dict.ur[term], `missing Urdu pronunciation entry for "${term}"`).toBeTruthy();
    }
    expect(dict.ur['m-abdullah.me']).toBe('ایم عبداللہ ڈاٹ ایم ای');
    expect(dict.en['m-abdullah.me']).toBe('M Abdullah dot me');
  });

  it('replaces English tech terms and URLs with Urdu spoken transliterations longest-key-first', async () => {
    const dict = await loadPronunciationDictionary(DEFAULT_PRONUNCIATION_PATH);
    const input =
      'میں نے Wasooli کو Next.js، Supabase، TypeScript اور PostgreSQL کے ساتھ بنایا ہے۔ Raast QR اور WhatsApp یاد دہانیوں کے ساتھ PKR میں بلنگ کریں اور m-abdullah.me وزٹ کریں۔';

    const spoken = applyPronunciationDictionary(input, 'ur', dict);

    expect(spoken).not.toContain('Next.js');
    expect(spoken).not.toContain('Supabase');
    expect(spoken).not.toContain('TypeScript');
    expect(spoken).not.toContain('PostgreSQL');
    expect(spoken).not.toContain('Wasooli');
    expect(spoken).not.toContain('Raast QR');
    expect(spoken).not.toContain('WhatsApp');
    expect(spoken).not.toContain('m-abdullah.me');

    expect(spoken).toContain('وصولی');
    expect(spoken).toContain('نیکسٹ جے ایس');
    expect(spoken).toContain('سوپا بیس');
    expect(spoken).toContain('ٹائپ اسکرپٹ');
    expect(spoken).toContain('پوسٹ گریس کیو ایل');
    expect(spoken).toContain('راست کیو آر');
    expect(spoken).toContain('واٹس ایپ');
    expect(spoken).toContain('ایم عبداللہ ڈاٹ ایم ای');
  });

  it('respells m-abdullah.me and generalizes any hyphenated domain into words + dot for TTS', async () => {
    const dict = await loadPronunciationDictionary(DEFAULT_PRONUNCIATION_PATH);

    const enText = 'Check out Wasooli at wasooli-gold.vercel.app and m-abdullah.me.';
    const enSpoken = applyPronunciationDictionary(enText, 'en', dict);
    expect(enSpoken).toBe('Check out Wasooli at wasooli gold dot vercel dot app and M Abdullah dot me.');

    const urText = 'آپ wasooli-gold.vercel.app اور m-abdullah.me دیکھیں۔';
    const urSpoken = applyPronunciationDictionary(urText, 'ur', dict);
    expect(urSpoken).toContain('وصولی gold ڈاٹ ورسیل ڈاٹ app');
    expect(urSpoken).toContain('ایم عبداللہ ڈاٹ ایم ای');
    expect(urSpoken).not.toContain('wasooli-gold.vercel.app');
    expect(urSpoken).not.toContain('-');

    // Direct helper works for arbitrary hyphenated domains without touching non-hyphenated domains or hyphenated prose
    expect(respellHyphenatedDomainsForTts('Try my-open-tool.dev and Next.js with full-stack code.', 'en')).toBe(
      'Try my open tool dot dev and Next.js with full-stack code.',
    );
  });

  it('respects token boundaries and leaves non-domain English prose untouched', () => {
    const dict: PronunciationDictionary = {
      en: {},
      ur: {
        PKR: 'پاکستانی روپے',
        AI: 'اے آئی',
        'Next.js': 'نیکسٹ جے ایس',
      },
    };

    const english = 'Built Wasooli with Next.js for PKR billing and AI workflows.';
    expect(applyPronunciationDictionary(english, 'en', dict)).toBe(english);

    // Token boundary: "AI" inside "email" must NOT be corrupted
    const urduWithSubstring = 'یہ AI اور email دونوں کے لیے ہے۔';
    const respelt = applyPronunciationDictionary(urduWithSubstring, 'ur', dict);
    expect(respelt).toContain('اے آئی');
    expect(respelt).toContain('email');
  });

  it('falls back cleanly when a custom pronunciation file does not exist', async () => {
    const dict = await loadPronunciationDictionary('brand/does-not-exist-pronunciation.json');
    expect(dict.ur['Next.js']).toBeTruthy();
    expect(dict.ur['m-abdullah.me']).toBe('ایم عبداللہ ڈاٹ ایم ای');
    expect(dict.en['m-abdullah.me']).toBe('M Abdullah dot me');
  });
});
