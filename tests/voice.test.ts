import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectBrief } from '../src/brief.js';
import { buildFallbackScript } from '../src/script.js';
import {
  alignShotTimings,
  buildLoudnormPass1Args,
  buildLoudnormPass2Args,
  estimateCbrMp3DurationMs,
  estimateWordTimestamps,
  FALLBACK_VOICE_GUIDE,
  formatSrtFromWords,
  generateRepoVoiceover,
  loadVoiceGuide,
  normalizeAudioLoudness,
  normalizeProviderWordTimestamps,
  normalizeVoiceProviderMode,
  parseFfmpegDurationMs,
  parseLoudnormStats,
  parseWavDurationMs,
  PiperTtsProvider,
  synthesizeVoiceover,
  TARGET_LOUDNESS_LUFS,
  tokenizeSpokenWords,
  type CommandRunner,
  type TtsProvider,
  type WordTimestamp,
} from '../src/voice.js';

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

function createMinimalWavBuffer(durationSec: number, sampleRate = 22050): Buffer {
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = sampleRate * numChannels * (bitsPerSample / 8);
  const blockAlign = numChannels * (bitsPerSample / 8);
  const dataSize = Math.round(durationSec * byteRate);
  const buf = Buffer.alloc(44 + dataSize);

  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16); // PCM chunk size
  buf.writeUInt16LE(1, 20); // PCM format
  buf.writeUInt16LE(numChannels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(byteRate, 28);
  buf.writeUInt16LE(blockAlign, 32);
  buf.writeUInt16LE(bitsPerSample, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);
  return buf;
}

const SAMPLE_BRIEF: ProjectBrief = {
  oneLiner: 'Create PKR invoices in 60 seconds with Raast QR and scheduled WhatsApp reminders.',
  problem: 'Freelancers waste time manually chasing unpaid PKR invoices across chats.',
  solution: 'Wasooli creates PKR invoices with Raast QR and schedules polite reminders.',
  features: [
    'Generate PKR invoices in 60 seconds.',
    'Attach Raast QR and IBAN payment details.',
    'Track invoice status cleanly with Supabase.',
  ],
  techStack: ['TypeScript', 'Next.js', 'Supabase'],
  targetAudience: 'Pakistani freelancers billing clients in PKR.',
  buildStory:
    'I built Wasooli using TypeScript, Next.js, and Supabase while studying BSCS at NUST SEECS. The source code is open on GitHub.',
  keyNumbers: ['169 tracked files in the repository', 'TypeScript (93%)'],
  contentAngles: [
    { type: 'launch', hook: 'Launching Wasooli', angle: 'Share Wasooli.' },
    { type: 'behind-the-scenes', hook: 'Under the hood', angle: 'Repo structure.' },
    { type: 'tech-deep-dive', hook: 'Stack choices', angle: 'Supabase + Next.js.' },
    { type: 'lesson-learned', hook: 'Shipping lessons', angle: 'Scoping cleanly.' },
    { type: 'demo', hook: 'Quick demo', angle: 'Walkthrough.' },
  ],
  confidenceNote: 'Verified from repo metadata.',
};

describe('voice guide compatibility & provider mode parsing', () => {
  it('preserves loadVoiceGuide and FALLBACK_VOICE_GUIDE exports', async () => {
    expect(FALLBACK_VOICE_GUIDE).toContain('Muhammad Abdullah');
    const guide = await loadVoiceGuide('non-existent-voice-guide.md');
    expect(guide).toBe(FALLBACK_VOICE_GUIDE);
  });

  it('normalizes VOICE_PROVIDER values and rejects invalid ones', () => {
    expect(normalizeVoiceProviderMode(undefined)).toBe('auto');
    expect(normalizeVoiceProviderMode('edge-tts')).toBe('edge-tts');
    expect(normalizeVoiceProviderMode('piper')).toBe('piper');
    expect(() => normalizeVoiceProviderMode('elevenlabs')).toThrow(/Unsupported VOICE_PROVIDER/i);
  });
});

describe('word-level timing & caption utilities', () => {
  it('tokenizes English, domain names, and Urdu script cleanly', () => {
    expect(tokenizeSpokenWords('Visit m-abdullah.me today!')).toEqual([
      'Visit',
      'm-abdullah.me',
      'today',
    ]);
    expect(tokenizeSpokenWords('السلام علیکم، یہ ٹیسٹ ہے۔')).toEqual([
      'السلام',
      'علیکم',
      'یہ',
      'ٹیسٹ',
      'ہے',
    ]);
  });

  it('estimates monotonic non-overlapping timestamps spanning exact totalDurationMs', () => {
    const text = 'Here is how I built Wasooli. It cuts manual work, and runs cleanly at m-abdullah.me.';
    const words = estimateWordTimestamps(text, 10_000);

    expect(words.length).toBe(tokenizeSpokenWords(text).length);
    expect(words[0]!.startMs).toBe(0);
    expect(words[words.length - 1]!.endMs).toBe(10_000);

    for (let i = 0; i < words.length; i += 1) {
      expect(words[i]!.endMs).toBeGreaterThan(words[i]!.startMs);
      if (i > 0) {
        expect(words[i]!.startMs).toBeGreaterThanOrEqual(words[i - 1]!.endMs);
      }
    }

    // Sentence boundary after "Wasooli." should create a larger gap than normal inter-word gap
    const wasooliIdx = words.findIndex((w) => w.word === 'Wasooli');
    const sentenceGap = words[wasooliIdx + 1]!.startMs - words[wasooliIdx]!.endMs;
    const normalGap = words[1]!.startMs - words[0]!.endMs;
    expect(sentenceGap).toBeGreaterThan(normalGap);
  });

  it('repairs provider zero-duration words and falls back to estimation on sparse boundaries', () => {
    const raw: WordTimestamp[] = [
      { word: 'Testing', startMs: 100, endMs: 400 },
      { word: 'zero', startMs: 450, endMs: 450 },
      { word: 'edge', startMs: 800, endMs: 1100 },
      { word: 'cases', startMs: 1120, endMs: 1500 },
    ];
    const repaired = normalizeProviderWordTimestamps(raw, 'Testing zero edge cases', 1600);
    expect(repaired.timingSource).toBe('provider');
    expect(repaired.words[1]!.endMs).toBeGreaterThan(repaired.words[1]!.startMs);
    expect(repaired.words[1]!.endMs).toBeLessThanOrEqual(repaired.words[2]!.startMs);

    // Sparse provider output (<50% coverage) triggers transparent estimation fallback
    const sparse = normalizeProviderWordTimestamps(
      [{ word: 'Only', startMs: 0, endMs: 300 }],
      'Only one word came back out of ten spoken words',
      5000,
    );
    expect(sparse.timingSource).toBe('estimated');
    expect(sparse.timingNote).toMatch(/partial word boundaries/i);
    expect(sparse.words.length).toBe(10);
  });

  it('aligns narration shots onto the synthesized timeline cleanly', () => {
    const script = buildFallbackScript({
      repoName: 'wasooli',
      homepageUrl: 'https://wasooli-gold.vercel.app',
      brief: SAMPLE_BRIEF,
      language: 'en',
    });
    const words = estimateWordTimestamps(script.fullScript, 36_000);
    const aligned = alignShotTimings(script.shots, words, 36_000);

    expect(aligned.length).toBe(script.shots.length);
    expect(aligned[0]!.startMs).toBe(0);
    expect(aligned[aligned.length - 1]!.endMs).toBe(36_000);
    for (let i = 1; i < aligned.length; i += 1) {
      expect(aligned[i]!.startMs).toBeGreaterThanOrEqual(aligned[i - 1]!.endMs);
      expect(aligned[i]!.endMs).toBeGreaterThan(aligned[i]!.startMs);
    }
  });

  it('parses WAV RIFF duration, estimates CBR MP3 duration, and formats SRT cues', () => {
    const wav = createMinimalWavBuffer(3.5, 22050);
    expect(parseWavDurationMs(wav)).toBe(3500);
    expect(parseWavDurationMs(Buffer.from('not a wav'))).toBeNull();
    expect(estimateCbrMp3DurationMs(60_000, 48)).toBe(10_000);

    const srt = formatSrtFromWords(
      [
        { word: 'Built', startMs: 0, endMs: 300 },
        { word: 'Wasooli', startMs: 350, endMs: 800 },
        { word: 'at', startMs: 850, endMs: 1000 },
        { word: 'm-abdullah.me', startMs: 1050, endMs: 1900 },
      ],
      { maxWordsPerCue: 2 },
    );
    expect(srt).toContain('00:00:00,000 --> 00:00:00,800\nBuilt Wasooli');
    expect(srt).toContain('00:00:00,850 --> 00:00:01,900\nat m-abdullah.me');
  });
});

describe('ffmpeg -16 LUFS loudnorm parsing & execution', () => {
  const SAMPLE_FFMPEG_STDERR = `
Input #0, mp3, from 'raw.mp3':
  Duration: 00:00:36.42, start: 0.000000, bitrate: 48 kb/s
[Parsed_loudnorm_0 @ 0x55]
{
  "input_i" : "-21.45",
  "input_tp" : "-3.12",
  "input_lra" : "5.80",
  "input_thresh" : "-32.10",
  "output_i" : "-16.00",
  "output_tp" : "-1.50",
  "output_lra" : "5.40",
  "output_thresh" : "-26.50",
  "normalization_type" : "dynamic",
  "target_offset" : "0.42"
}
`;

  it('parses loudnorm JSON stats and duration from ffmpeg stderr', () => {
    const stats = parseLoudnormStats(SAMPLE_FFMPEG_STDERR);
    expect(stats).toEqual({
      inputI: '-21.45',
      inputTp: '-3.12',
      inputLra: '5.80',
      inputThresh: '-32.10',
      targetOffset: '0.42',
    });
    expect(parseFfmpegDurationMs(SAMPLE_FFMPEG_STDERR)).toBe(36_420);
    expect(parseLoudnormStats('{ "input_i": "-inf" }')).toBeNull();
  });

  it('builds two-pass -16 LUFS loudnorm arguments for MP3 and WAV', () => {
    const pass1 = buildLoudnormPass1Args('/tmp/in.mp3');
    expect(pass1).toContain('loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json');

    const stats = parseLoudnormStats(SAMPLE_FFMPEG_STDERR);
    const pass2Mp3 = buildLoudnormPass2Args('/tmp/in.mp3', '/tmp/voice.mp3', stats);
    expect(pass2Mp3.join(' ')).toContain('measured_I=-21.45');
    expect(pass2Mp3.join(' ')).toContain('linear=true');
    expect(pass2Mp3).toContain('libmp3lame');

    const pass2Wav = buildLoudnormPass2Args('/tmp/in.wav', '/tmp/voice.wav', null);
    expect(pass2Wav).toContain('pcm_s16le');
  });

  it('runs two-pass normalization and surfaces actionable ENOENT errors', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'sa-voice-ffmpeg-'));
    tempDirs.push(dir);
    const outPath = path.join(dir, 'voice.mp3');

    const runner: CommandRunner = vi.fn(async (_cmd, args) => {
      if (args.includes('null')) {
        return { stdout: '', stderr: SAMPLE_FFMPEG_STDERR };
      }
      const target = args[args.length - 1]!;
      await writeFile(target, Buffer.from('ID3-normalized-mp3'));
      return { stdout: '', stderr: '' };
    });

    const result = await normalizeAudioLoudness(Buffer.from('raw-mp3'), 'mp3', outPath, {
      runCommand: runner,
    });

    expect(result.twoPass).toBe(true);
    expect(result.targetLufs).toBe(TARGET_LOUDNESS_LUFS);
    expect(result.measuredInputI).toBe('-21.45');
    expect(result.durationMs).toBe(36_420);
    expect(runner).toHaveBeenCalledTimes(2);
    expect((await readFile(outPath)).toString()).toBe('ID3-normalized-mp3');

    const missingRunner: CommandRunner = vi.fn(async () => {
      throw Object.assign(new Error('spawn ffmpeg ENOENT'), { code: 'ENOENT' });
    });
    await expect(
      normalizeAudioLoudness(Buffer.from('raw-mp3'), 'mp3', outPath, {
        runCommand: missingRunner,
      }),
    ).rejects.toThrow(/Install ffmpeg/i);
  });
});

describe('provider failover, Piper fallback, and repo voiceover pipeline', () => {
  it('falls back to Piper when primary Edge TTS provider fails', async () => {
    const failingEdge: TtsProvider = {
      name: 'edge-tts',
      supportsWordTimestamps: true,
      isAvailable: async () => true,
      synthesize: async () => {
        throw new Error('HTTP 403 WebSocket handshake rejected');
      },
    };

    const dir = await mkdtemp(path.join(os.tmpdir(), 'sa-piper-'));
    tempDirs.push(dir);
    const fakeModel = path.join(dir, 'en_US-lessac-medium.onnx');
    await writeFile(fakeModel, Buffer.from('onnx-placeholder'));

    const piperRunner: CommandRunner = vi.fn(async (_cmd, args) => {
      if (args.includes('--help')) {
        return { stdout: 'usage: piper', stderr: '' };
      }
      const outIdx = args.indexOf('--output_file');
      const outFile = args[outIdx + 1]!;
      await writeFile(outFile, createMinimalWavBuffer(4.0, 22050));
      return { stdout: '', stderr: '' };
    });

    const piper = new PiperTtsProvider({
      modelPathEn: fakeModel,
      runCommand: piperRunner,
    });

    const warnings: string[] = [];
    const result = await synthesizeVoiceover('Testing Piper offline fallback narration.', {
      language: 'en',
      providers: [failingEdge, piper],
      onWarning: (msg) => warnings.push(msg),
    });

    expect(result.provider).toBe('piper');
    expect(result.format).toBe('wav');
    expect(result.durationMs).toBe(4000);
    expect(result.timingSource).toBe('estimated');
    expect(result.timingNote).toMatch(/Piper offline TTS does not emit word-level timestamps/i);
    expect(result.words.length).toBe(5);
    expect(warnings.some((w) => w.includes('edge-tts'))).toBe(true);
  });

  it('writes media/<repo>/voice.mp3, voice.json, and captions.srt, and skips writes on DRY_RUN', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'sa-media-'));
    tempDirs.push(dir);

    const script = buildFallbackScript({
      repoName: 'wasooli',
      homepageUrl: 'https://wasooli-gold.vercel.app',
      brief: SAMPLE_BRIEF,
      language: 'en',
    });

    // 1. DRY_RUN skips provider & ffmpeg and writes nothing
    const dryRes = await generateRepoVoiceover('wasooli', script, {
      mediaDir: dir,
      dryRun: true,
    });
    expect(dryRes.dryRun).toBe(true);
    expect(dryRes.audioPath).toBe(path.join(dir, 'wasooli', 'voice.mp3'));
    expect(dryRes.metadata.timingSource).toBe('estimated');
    expect(dryRes.metadata.timedShots.length).toBe(script.shots.length);
    await expect(readFile(dryRes.audioPath)).rejects.toThrow();

    // 2. Real run (with mocked provider + ffmpeg) writes voice.mp3, voice.json, captions.srt
    const mockWords = estimateWordTimestamps(script.fullScript, 34_000);
    const mockProvider: TtsProvider = {
      name: 'edge-tts',
      supportsWordTimestamps: true,
      isAvailable: async () => true,
      synthesize: async () => ({
        audio: Buffer.from('raw-edge-mp3'),
        format: 'mp3',
        provider: 'edge-tts',
        voice: 'en-US-AndrewNeural',
        language: 'en',
        durationMs: 34_000,
        words: mockWords,
        timingSource: 'provider',
      }),
    };

    const mockFfmpeg: CommandRunner = vi.fn(async (_cmd, args) => {
      if (args.includes('null')) {
        return {
          stdout: '',
          stderr:
            'Duration: 00:00:34.10\n{ "input_i": "-20.0", "input_tp": "-2.0", "input_lra": "6.0", "input_thresh": "-30.0", "target_offset": "0.1" }',
        };
      }
      await writeFile(args[args.length - 1]!, Buffer.from('ID3-final-voice-mp3'));
      return { stdout: '', stderr: '' };
    });

    const liveRes = await generateRepoVoiceover('wasooli', script, {
      mediaDir: dir,
      dryRun: false,
      providers: [mockProvider],
      runCommand: mockFfmpeg,
    });

    expect(liveRes.dryRun).toBe(false);
    expect(liveRes.audioPath).toBe(path.join(dir, 'wasooli', 'voice.mp3'));
    expect((await readFile(liveRes.audioPath)).toString()).toBe('ID3-final-voice-mp3');
    const savedMeta = JSON.parse(await readFile(liveRes.metadataPath, 'utf8'));
    expect(savedMeta.loudnessLufs).toBe(-16);
    expect(savedMeta.twoPassLoudnorm).toBe(true);
    expect(savedMeta.timingSource).toBe('provider');
    expect(savedMeta.timedShots.length).toBe(script.shots.length);
    const srtText = await readFile(liveRes.srtPath, 'utf8');
    expect(srtText).toContain('-->');
  });
});
