import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  alignRecognizedToScript,
  alignSequences,
  normalizeAlignToken,
  silencesFromEnergy,
  snapStartsToSpeechOnsets,
  tokenSimilarity,
  transferTimes,
  type EnergyEnvelope,
} from '../src/caption-align.js';
import { displayTokens, parseAlignerOutput } from '../src/caption-align-runner.js';
import { evaluateSyncQa, measureDrift, SYNC_QA_LIMITS } from '../src/sync-qa.js';
import { normalizeCaptionAlignMode } from '../src/voice-sync.js';

/** 10 ms frames: loud (-12 dB) except the given quiet ranges (-50 dB). */
function envelope(totalMs: number, quiet: Array<[number, number]>): EnergyEnvelope {
  const energyDb = Array.from({ length: totalMs / 10 }, (_, i) => (quiet.some(([a, b]) => i * 10 >= a && i * 10 < b) ? -50 : -12));
  return { frameMs: 10, energyDb };
}

describe('token matching', () => {
  it('Urdu script and Roman Urdu match on the consonant skeleton; unrelated words do not', () => {
    expect(tokenSimilarity(normalizeAlignToken('کیا'), normalizeAlignToken('kya'))).toBeGreaterThanOrEqual(0.6);
    expect(tokenSimilarity(normalizeAlignToken('پڑھائی'), normalizeAlignToken('parhai'))).toBeGreaterThanOrEqual(0.6);
    expect(tokenSimilarity('react', 'supabase')).toBeLessThan(0.6);
  });

  it('merges a split word ("Abhogi" = "Ab Hogi") but never swallows a following word ("TypeScript" != "TypeScript Vite")', () => {
    const merged = alignSequences(['abhogi', 'parhai'], ['ab', 'hogi', 'parhai']);
    expect(merged.map((m) => m?.aIndex ?? null)).toEqual([0, 0, 1]);
    const noSwallow = alignSequences(['typescript', 'try'], ['typescript', 'vite', 'try']);
    expect(noSwallow.map((m) => m?.aIndex ?? null)).toEqual([0, null, 1]);
  });

  it('display tokens match the renderer tokenisation; aligner JSON is parsed defensively', () => {
    expect(displayTokens('  Try it live, at m-abdullah.me. ')).toEqual(['Try', 'it', 'live', 'at', 'm-abdullah.me.']);
    const out = parseAlignerOutput(JSON.stringify({ words: [{ word: 'a', startMs: 1, endMs: 2 }, { word: 'b' }], frameMs: 10, energyDb: [-20] }));
    expect(out.words).toHaveLength(1);
    expect(out.envelope.energyDb).toEqual([-20]);
    expect(() => parseAlignerOutput('{}')).toThrow(/no words/);
  });
});

describe('timing', () => {
  it('words Whisper missed are spread over speech only, never over a pause', () => {
    // "one two three four": Whisper heard "one" (0-400) and "four" (2600-3000); 1000-2000 is a pause.
    const env = envelope(3000, [[1000, 2000]]);
    const words = alignRecognizedToScript(
      [
        { word: 'one', startMs: 0, endMs: 400 },
        { word: 'four', startMs: 2600, endMs: 3000 },
      ],
      ['one', 'two', 'three', 'four'],
      3000,
      env,
    );
    expect(words.map((w) => w.anchored)).toEqual([true, false, false, true]);
    for (const w of words.slice(1, 3)) expect(w.startMs < 1000 || w.startMs >= 2000, `${w.word}@${w.startMs}`).toBe(true);
  });

  it('a word Whisper started inside a pause moves forward to the speech onset (never backwards, at most 1.5 s)', () => {
    const env = envelope(4000, [[1000, 1800]]);
    const [a, b] = snapStartsToSpeechOnsets(
      [
        { word: 'before', startMs: 500, endMs: 1000 },
        { word: 'after', startMs: 1000, endMs: 2400 },
      ],
      env,
    );
    expect(a!.startMs).toBe(500);
    expect(b!.startMs).toBe(1780); // onset at 1800 minus a 20 ms lead
    expect(silencesFromEnergy(env)).toEqual([{ startMs: 1000, endMs: 1800 }]);
  });

  it('transfers times to caption words that differ from the spoken text (URL read out loud)', () => {
    const spoken = [
      { word: 'at', startMs: 0, endMs: 200, anchored: true },
      { word: 'M', startMs: 200, endMs: 400, anchored: true },
      { word: 'Abdullah', startMs: 400, endMs: 900, anchored: true },
      { word: 'dot', startMs: 900, endMs: 1100, anchored: true },
      { word: 'me', startMs: 1100, endMs: 1300, anchored: true },
    ];
    const caption = transferTimes(spoken, ['at', 'm-abdullah.me.'], 1300);
    expect(caption[0]!.startMs).toBe(0);
    expect(caption[1]!.startMs).toBeGreaterThanOrEqual(200);
    expect(caption[1]!.startMs).toBeLessThan(900);
  });
});

describe('sync-QA gate', () => {
  const ok = Array.from({ length: 20 }, (_, i) => ({ word: `w${i}`, startMs: i * 300, endMs: i * 300 + 280, anchored: true }));

  it('passes clean timing and fails out-of-order, absurd lengths, too little heard, long unheard stretches', () => {
    expect(evaluateSyncQa({ words: ok, totalDurationMs: 6000 }).pass).toBe(true);
    const swapped = ok.map((w, i) => (i === 5 ? { ...w, startMs: 100 } : w));
    expect(evaluateSyncQa({ words: swapped, totalDurationMs: 6000 }).failures.join()).toMatch(/out of order/);
    const long = ok.map((w, i) => (i === 3 ? { ...w, endMs: w.startMs + 4000 } : w));
    expect(evaluateSyncQa({ words: long, totalDurationMs: 6000 }).failures.join()).toMatch(/longer than/);
    const unheard = ok.map((w, i) => ({ ...w, anchored: i < 5 }));
    const res = evaluateSyncQa({ words: unheard, totalDurationMs: 6000 });
    expect(res.failures.join()).toMatch(/heard by the aligner/);
    expect(res.failures.join()).toMatch(/not heard/);
  });

  it('drift limits: median 350 ms, 95th percentile 600 ms, every line start 600 ms', () => {
    expect(SYNC_QA_LIMITS).toMatchObject({ medianMs: 350, p95Ms: 600, lineStartMs: 600 });
    const ref = ok.map((w) => w.startMs);
    expect(evaluateSyncQa({ words: ok, totalDurationMs: 6000, reference: { startMs: ref, lineStartIndices: [0, 10] } }).pass).toBe(true);
    const lateLine = ref.map((t, i) => (i === 10 ? t - 700 : t));
    expect(evaluateSyncQa({ words: ok, totalDurationMs: 6000, reference: { startMs: lateLine, lineStartIndices: [0, 10] } }).failures.join()).toMatch(/line starts 700 ms off/);
    expect(measureDrift([0, 100], [null, 0]).measured).toBe(1);
  });
});

describe('licensing and wiring (decision 18)', () => {
  it('MMS (CC-BY-NC weights) is never in a workflow or a dependency; the aligner is faster-whisper', () => {
    const files = [
      'package.json',
      ...readdirSync('.github/workflows').map((f) => `.github/workflows/${f}`),
      'tools/align.py',
    ];
    for (const f of files) expect(readFileSync(f, 'utf8'), f).not.toMatch(/MMS_FA|torchaudio|ctc_alignment_mling|\bmms\b/i);
    expect(readFileSync('tools/align.py', 'utf8')).toContain('from faster_whisper import WhisperModel');
  });

  it('the default caption alignment is the aligner, and Announce always uses it', () => {
    expect(normalizeCaptionAlignMode(undefined)).toBe('aligner');
    expect(readFileSync('src/run.ts', 'utf8')).toContain("captionAlign: 'aligner',");
  });
});
