import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Generates warm, non-distracting, seamlessly looping ambient instrumental WAV beds
 * dedicated to CC0 1.0 Universal (Public Domain) for social-autopilot video narration.
 * Uses pure additive/warm-pad synthesis with gentle low-pass smoothing and seamless crossfade.
 */

const SAMPLE_RATE = 22050; // Compact repo footprint (~700 KB for 16s loop) while crisp for ducked background music

function encodeMonoWav(samples: Float32Array, sampleRate: number): Buffer {
  const numSamples = samples.length;
  const dataSize = numSamples * 2;
  const buffer = Buffer.alloc(44 + dataSize);

  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(1, 22); // Mono
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataSize, 40);

  for (let i = 0; i < numSamples; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i] ?? 0));
    buffer.writeInt16LE(Math.round(clamped * 32767), 44 + i * 2);
  }
  return buffer;
}

function lowPassFilter(input: Float32Array, sampleRate: number, cutoffHz: number): Float32Array {
  const out = new Float32Array(input.length);
  const rc = 1 / (2 * Math.PI * cutoffHz);
  const dt = 1 / sampleRate;
  const alpha = dt / (rc + dt);
  let prev = 0;
  for (let i = 0; i < input.length; i += 1) {
    prev = prev + alpha * ((input[i] ?? 0) - prev);
    out[i] = prev;
  }
  return out;
}

function normalizePeak(samples: Float32Array, targetPeak = 0.25): Float32Array {
  let peak = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const abs = Math.abs(samples[i] ?? 0);
    if (abs > peak) peak = abs;
  }
  if (peak <= 1e-6) return samples;
  const gain = targetPeak / peak;
  const out = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i += 1) {
    out[i] = (samples[i] ?? 0) * gain;
  }
  return out;
}

function midiToHz(midi: number): number {
  return 440 * 2 ** ((midi - 69) / 12);
}

/**
 * Track 1: "Soft Horizon" — 16s seamless loop @ 90 BPM (4 bars of 4s)
 * Warm Rhodes/pad progression in Cmaj7 -> Am9 -> Fmaj7 -> G6, low-passed for voice clarity.
 */
function renderSoftHorizon(): Float32Array {
  const durationSec = 16;
  const totalSamples = SAMPLE_RATE * durationSec;
  const raw = new Float32Array(totalSamples);

  const chords = [
    [48, 55, 59, 64, 67], // Cmaj7
    [45, 52, 57, 60, 64], // Am7
    [41, 48, 53, 57, 64], // Fmaj7
    [43, 50, 55, 59, 64], // G6
  ];
  const barSec = 4;

  for (let i = 0; i < totalSamples; i += 1) {
    const t = i / SAMPLE_RATE;
    const barIdx = Math.floor(t / barSec) % chords.length;
    const barT = t % barSec;
    const chord = chords[barIdx]!;

    // Smooth envelope across each bar (gentle swell, zero clicks)
    const env = Math.sin(Math.PI * (barT / barSec)) ** 0.45 * 0.72 + 0.28;
    // Soft Rhodes-like bell attack on beat 1 and beat 3
    const halfBarT = barT % 2;
    const chimeEnv = Math.exp(-halfBarT * 1.9) * Math.min(1, halfBarT / 0.03);

    let val = 0;
    for (let n = 0; n < chord.length; n += 1) {
      const f = midiToHz(chord[n]!);
      // Warm detuned pad pair
      val += (Math.sin(2 * Math.PI * f * t) + 0.45 * Math.sin(2 * Math.PI * (f * 1.003) * t)) * 0.14 * env;
      // Gentle second harmonic bell on top voices
      if (n >= 2) {
        val += Math.sin(2 * Math.PI * f * 2 * t) * 0.045 * chimeEnv;
      }
    }

    // Subtle warm sub pulse on quarter notes
    const beatT = t % 1;
    const pulseEnv = Math.exp(-beatT * 4.5) * Math.min(1, beatT / 0.02);
    const rootHz = midiToHz(chord[0]! - 12);
    val += Math.sin(2 * Math.PI * rootHz * t) * 0.16 * pulseEnv;

    // Crossfade last 0.25s into start for mathematically click-free looping
    raw[i] = val;
  }

  const fadeSamples = Math.floor(SAMPLE_RATE * 0.25);
  for (let i = 0; i < fadeSamples; i += 1) {
    const ratio = i / fadeSamples;
    const tailIdx = totalSamples - fadeSamples + i;
    raw[tailIdx] = (raw[tailIdx] ?? 0) * (1 - ratio) + (raw[i] ?? 0) * ratio;
  }

  const smoothed = lowPassFilter(raw, SAMPLE_RATE, 1400);
  return normalizePeak(smoothed, 0.22);
}

/**
 * Track 2: "Pulse Minimal" — 12s seamless loop @ 100 BPM (4 bars of 3s)
 * Clean modern tech pluck + warm bass bed in D minor9 -> Bbmaj7 -> Fmaj7 -> Csus2.
 */
function renderPulseMinimal(): Float32Array {
  const durationSec = 12;
  const totalSamples = SAMPLE_RATE * durationSec;
  const raw = new Float32Array(totalSamples);

  const chords = [
    [50, 57, 60, 64, 69], // Dm9
    [46, 53, 57, 62, 65], // Bbmaj7
    [41, 48, 53, 57, 60], // Fmaj7
    [48, 55, 60, 62, 67], // Csus2
  ];
  const barSec = 3;
  const stepSec = 0.375; // 8th-note gentle arpeggio feel

  for (let i = 0; i < totalSamples; i += 1) {
    const t = i / SAMPLE_RATE;
    const barIdx = Math.floor(t / barSec) % chords.length;
    const barT = t % barSec;
    const chord = chords[barIdx]!;

    const padEnv = Math.sin(Math.PI * (barT / barSec)) ** 0.4 * 0.65 + 0.35;
    let val = 0;

    // Warm root + fifth bed
    const rootHz = midiToHz(chord[0]! - 12);
    const fifthHz = midiToHz(chord[1]! - 12);
    val += (Math.sin(2 * Math.PI * rootHz * t) * 0.22 + Math.sin(2 * Math.PI * fifthHz * t) * 0.12) * padEnv;

    // Soft muted tech pluck arpeggio cycling through upper chord notes
    const stepIdx = Math.floor(barT / stepSec);
    const stepT = barT % stepSec;
    const pluckMidi = chord[1 + (stepIdx % (chord.length - 1))]!;
    const pluckHz = midiToHz(pluckMidi);
    const pluckEnv = Math.exp(-stepT * 7.5) * Math.min(1, stepT / 0.012);
    val += (Math.sin(2 * Math.PI * pluckHz * t) + 0.3 * Math.sin(2 * Math.PI * pluckHz * 2 * t)) * 0.14 * pluckEnv;

    raw[i] = val;
  }

  const fadeSamples = Math.floor(SAMPLE_RATE * 0.2);
  for (let i = 0; i < fadeSamples; i += 1) {
    const ratio = i / fadeSamples;
    const tailIdx = totalSamples - fadeSamples + i;
    raw[tailIdx] = (raw[tailIdx] ?? 0) * (1 - ratio) + (raw[i] ?? 0) * ratio;
  }

  const smoothed = lowPassFilter(raw, SAMPLE_RATE, 1600);
  return normalizePeak(smoothed, 0.22);
}

async function main() {
  const outDir = path.resolve('assets/music');
  await mkdir(outDir, { recursive: true });

  const softHorizon = encodeMonoWav(renderSoftHorizon(), SAMPLE_RATE);
  await writeFile(path.join(outDir, 'soft-horizon.wav'), softHorizon);

  const pulseMinimal = encodeMonoWav(renderPulseMinimal(), SAMPLE_RATE);
  await writeFile(path.join(outDir, 'pulse-minimal.wav'), pulseMinimal);

  console.log('Generated CC0 music beds:', {
    'soft-horizon.wav': softHorizon.byteLength,
    'pulse-minimal.wav': pulseMinimal.byteLength,
  });
}

main();
