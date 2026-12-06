import { describe, expect, it } from 'vitest';
import {
  buildProtectedCaptionPhrases,
  generateAssCaptions,
  groupWordsForCaptions,
  slugDisplayName,
} from '../src/video.js';
import type { WordTimestamp } from '../src/voice.js';

const words = (list: string[]): WordTimestamp[] => list.map((word, i) => ({ word, startMs: i * 400, endMs: i * 400 + 350 }));
const groupsOf = (list: string[], keepTogether?: string[], max = { maxWordsPerGroup: 3, maxCharsPerGroup: 22 }) =>
  groupWordsForCaptions(words(list), { ...max, keepTogether }).map((g) => g.words.map((w) => w.word).join(' '));

// Urdu UR preset is 3 words / 22 chars; this is the sentence that split as "اسی لیے Ab | Hogi Parhai".
const UR = ['اسی', 'لیے', 'Ab', 'Hogi', 'Parhai', 'میں', 'آپ', 'اپنے', 'کورس', 'کے', 'مواد'];
const EN = 'So I built Ab Hogi Parhai: a study workspace where you upload your slides.'.split(' ');

describe('protected caption phrases', () => {
  it('the Urdu sentence keeps "Ab Hogi Parhai" in one cue (early close before the name)', () => {
    expect(groupsOf(UR)).toContain('اسی لیے Ab');
    const fixed = groupsOf(UR, ['Ab Hogi Parhai']);
    expect(fixed[0]).toBe('اسی لیے');
    expect(fixed[1]).toBe('Ab Hogi Parhai');
    expect(fixed.slice(2).join(' ')).toBe('میں آپ اپنے کورس کے مواد');
  });

  it('English: the name with trailing punctuation still matches and stays whole', () => {
    const fixed = groupsOf(EN, ['Ab Hogi Parhai'], { maxWordsPerGroup: 4, maxCharsPerGroup: 24 });
    expect(fixed.some((g) => g.includes('Ab Hogi Parhai:'))).toBe(true);
    expect(fixed.some((g) => /Hogi/.test(g) && !/Ab Hogi Parhai/.test(g))).toBe(false);
  });

  it('a name at a sentence end stays whole and still ends the cue; matching ignores case', () => {
    const fixed = groupsOf(['Try', 'it', 'now', 'with', 'nust', 'concordia', 'central.', 'Next', 'one'], ['NUST Concordia Central']);
    expect(fixed).toEqual(['Try it now', 'with', 'nust concordia central.', 'Next one']);
  });

  it('may exceed the word/char limit to stay together, but a name over the ~30 char cap may still split', () => {
    expect(groupsOf(['NUST', 'Concordia', 'Central', 'Portal'], ['NUST Concordia Central Portal'], { maxWordsPerGroup: 3, maxCharsPerGroup: 22 })).toEqual([
      'NUST Concordia Central Portal',
    ]);
    const long = 'Extremely Longwinded Product Name Here';
    expect(long.length).toBeGreaterThan(30);
    expect(groupsOf(long.split(' '), [long])).toEqual(groupsOf(long.split(' ')));
  });

  it('a sentence end inside the phrase is not the name', () => {
    expect(groupsOf(['Ab', 'Hogi.', 'Parhai', 'x'], ['Ab Hogi Parhai'])).toEqual(groupsOf(['Ab', 'Hogi.', 'Parhai', 'x']));
  });

  it('without a protected phrase (or with one that never occurs) the ASS output is byte-identical to today', () => {
    for (const [list, rtl] of [
      [UR, true],
      [EN, false],
    ] as const) {
      for (const orientation of ['vertical', 'landscape'] as const) {
        const base = generateAssCaptions(words([...list]), { orientation, rtl, timeOffsetMs: 300 });
        expect(generateAssCaptions(words([...list]), { orientation, rtl, timeOffsetMs: 300, keepTogether: [] })).toBe(base);
        expect(generateAssCaptions(words([...list]), { orientation, rtl, timeOffsetMs: 300, keepTogether: ['Signal Mend'] })).toBe(base);
      }
    }
  });

  it('highlight and timing: one cue per spoken word, same start times; only a cue-final word ends at its own end', () => {
    const plain = generateAssCaptions(words(UR), { orientation: 'vertical', rtl: true });
    const kept = generateAssCaptions(words(UR), { orientation: 'vertical', rtl: true, keepTogether: ['Ab Hogi Parhai'] });
    const times = (ass: string) =>
      ass
        .split('\n')
        .filter((l) => l.startsWith('Dialogue:'))
        .map((l) => l.split(',').slice(1, 3));
    const a = times(plain);
    const b = times(kept);
    expect(b.length).toBe(a.length);
    expect(b.map((t) => t[0])).toEqual(a.map((t) => t[0]));
    // End times differ only where a cue break moved, by at most the pause between two words (50 ms here).
    const ms = (t: string) => {
      const [h, m, sec] = t.split(':');
      return (Number(h) * 3600 + Number(m) * 60 + Number(sec)) * 1000;
    };
    b.forEach((t, i) => expect(Math.abs(ms(t[1]!) - ms(a[i]![1]!))).toBeLessThanOrEqual(80));
  });

  it('phrase list: product name, title card, repo display name; multi-word only, deduplicated', () => {
    expect(slugDisplayName('ab-hogi-parhai')).toBe('Ab Hogi Parhai');
    expect(buildProtectedCaptionPhrases(['NUST Concordia Central', 'NUST Concordia Central', slugDisplayName('nust-concordia-app')])).toEqual([
      'NUST Concordia Central',
      'Nust Concordia App',
    ]);
    expect(buildProtectedCaptionPhrases([undefined, 'Wasooli', 'Ab Hogi Parhai', 'ab hogi parhai'])).toEqual(['Ab Hogi Parhai']);
  });
});
