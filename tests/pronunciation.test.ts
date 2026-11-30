import { describe, expect, it } from 'vitest';
import {
  applyPronunciationDictionary,
  DEFAULT_PRONUNCIATION_PATH,
  loadPronunciationDictionary,
  type PronunciationDictionary,
} from '../src/pronunciation.js';

describe('brand/pronunciation.json & applyPronunciationDictionary', () => {
  it('loads brand/pronunciation.json with seeded terms from existing briefs', async () => {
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
    expect(Object.keys(dict.en)).toHaveLength(0);
  });

  it('replaces English tech terms with Urdu spoken transliterations longest-key-first', async () => {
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
    expect(spoken).toContain('ایم ڈیش عبداللہ ڈاٹ می');
  });

  it('respects token boundaries and leaves English text untouched', () => {
    const dict: PronunciationDictionary = {
      en: {},
      ur: {
        PKR: 'پاکستانی روپے',
        AI: 'اے آئی',
        'Next.js': 'نیکسٹ جے ایس',
      },
    };

    // English path must never be altered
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
    expect(dict.ur['m-abdullah.me']).toBeTruthy();
  });
});
