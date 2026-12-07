/**
 * npm run sync:acceptance [-- --model small|medium]
 *
 * Prints the caption-sync table for the 14 recorded videos in tests/fixtures/sync: the published
 * silencedetect timing and the new aligner (recorded faster-whisper words + DP alignment), both
 * measured against the offline MMS reference. No TTS, no model, no network. ASCII output only.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  alignRecognizedToScript,
  anchoredShare,
  type EnergyEnvelope,
  tokenizeSpokenForAlignment,
  transferTimes,
  type RecognizedWord,
} from '../caption-align.js';
import { driftFailures, measureDrift, type DriftStats } from '../sync-qa.js';

const DIR = 'tests/fixtures/sync';
const models = process.argv.includes('--model')
  ? [process.argv[process.argv.indexOf('--model') + 1]!]
  : ['small', 'medium'];

function row(label: string, s: DriftStats, extra = ''): string {
  const verdict = driftFailures(s).length === 0 ? 'PASS' : 'FAIL';
  return `${label.padEnd(30)}${String(s.measured).padStart(5)}${String(s.medianMs).padStart(7)}${String(s.p95Ms).padStart(7)}${String(s.maxMs).padStart(7)}${String(s.over300).padStart(6)}${String(s.over500).padStart(6)}${String(s.worstLineStartMs).padStart(7)}  ${verdict}${extra}`;
}

console.log(`${'video / method'.padEnd(30)}${'cues'.padStart(5)}${'med'.padStart(7)}${'p95'.padStart(7)}${'max'.padStart(7)}${'>300'.padStart(6)}${'>500'.padStart(6)}${'line'.padStart(7)}  gate`);
for (const id of readdirSync(DIR).sort()) {
  const casePath = path.join(DIR, id, 'case.json');
  if (!existsSync(casePath)) continue;
  const c = JSON.parse(readFileSync(casePath, 'utf8'));
  console.log(row(`${id} silencedetect`, measureDrift(c.silencedetectStartMs, c.referenceStartMs, c.lineStartIndices)));
  for (const model of models) {
    const recPath = path.join(DIR, id, `recognized-${model}.json`);
    if (!existsSync(recPath)) continue;
    const rec = JSON.parse(readFileSync(recPath, 'utf8')) as { words: RecognizedWord[]; runtimeMs: number };
    const energy = JSON.parse(readFileSync(path.join(DIR, id, 'energy.json'), 'utf8')) as EnergyEnvelope;
    const spoken = alignRecognizedToScript(rec.words, tokenizeSpokenForAlignment(c.spokenText), c.durationMs, energy);
    const words = transferTimes(spoken, c.captionWords, c.durationMs, energy);
    const stats = measureDrift(words.map((w) => w.startMs), c.referenceStartMs, c.lineStartIndices);
    console.log(row(`${id} whisper-${model}`, stats, `  heard ${Math.round(anchoredShare(spoken) * 100)}%  ${(rec.runtimeMs / 1000).toFixed(1)} s`));
  }
}
