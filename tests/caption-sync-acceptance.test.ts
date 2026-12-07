/**
 * Acceptance on the 14 recorded videos (tests/fixtures/sync), no TTS and no model:
 *  - negative: the published silencedetect timings fail the 12 bad videos and pass the 2 good ones;
 *  - positive: the new aligner (recorded faster-whisper output + DP alignment) passes every video
 *    against the offline MMS reference (MMS is never part of the pipeline; licence CC-BY-NC 4.0).
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { alignRecognizedToScript, tokenizeSpokenForAlignment, transferTimes, type EnergyEnvelope, type RecognizedWord } from '../src/caption-align.js';
import { driftFailures, evaluateSyncQa, measureDrift } from '../src/sync-qa.js';

const DIR = 'tests/fixtures/sync';

interface SyncCase {
  id: string;
  lang: 'en' | 'ur';
  durationMs: number;
  spokenText: string;
  captionWords: string[];
  lineStartIndices: number[];
  silencedetectStartMs: number[];
  referenceStartMs: Array<number | null>;
}

const cases: SyncCase[] = readdirSync(DIR)
  .filter((d) => existsSync(path.join(DIR, d, 'case.json')))
  .sort()
  .map((d) => JSON.parse(readFileSync(path.join(DIR, d, 'case.json'), 'utf8')) as SyncCase);

const GOOD_SILENCEDETECT = ['nca-64530-en', 'nca-64530-ur'];

function alignCase(c: SyncCase, model: string) {
  const rec = JSON.parse(readFileSync(path.join(DIR, c.id, `recognized-${model}.json`), 'utf8')) as { words: RecognizedWord[] };
  const energy = JSON.parse(readFileSync(path.join(DIR, c.id, 'energy.json'), 'utf8')) as EnergyEnvelope;
  const spoken = alignRecognizedToScript(rec.words, tokenizeSpokenForAlignment(c.spokenText), c.durationMs, energy);
  return transferTimes(spoken, c.captionWords, c.durationMs, energy);
}

describe('sync fixtures', () => {
  it('has the 14 recorded videos', () => {
    expect(cases).toHaveLength(14);
  });
});

describe('negative: the published silencedetect timing', () => {
  for (const c of cases) {
    const good = GOOD_SILENCEDETECT.includes(c.id);
    it(`${c.id} ${good ? 'passes' : 'fails'} the drift limits`, () => {
      const stats = measureDrift(c.silencedetectStartMs, c.referenceStartMs, c.lineStartIndices);
      expect(driftFailures(stats).length === 0, JSON.stringify(stats)).toBe(good);
    });
  }
});

describe('positive: the new aligner (faster-whisper small, recorded) against the MMS reference', () => {
  for (const c of cases) {
    it(`${c.id} passes the sync-QA gate`, () => {
      const words = alignCase(c, 'small');
      expect(words).toHaveLength(c.captionWords.length);
      const qa = evaluateSyncQa({
        words,
        totalDurationMs: c.durationMs,
        reference: { startMs: c.referenceStartMs, lineStartIndices: c.lineStartIndices },
      });
      expect(qa.failures, JSON.stringify(qa.drift)).toEqual([]);
    });
  }
});
