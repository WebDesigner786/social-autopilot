import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectBrief } from '../src/brief.js';
import { buildFallbackScript } from '../src/script.js';
import {
  anchorCaptionsToSpeechSegments,
  buildSilenceDetectArgs,
  buildWhisperCppArgs,
  CAPTION_DRIFT_THRESHOLD_MS,
  computeVoiceCacheKey,
  createDefaultProviders,
  evaluateCaptionSync,
  formatSrtFromWords,
  GeminiTtsProvider,
  generateRepoVoiceover,
  isRetryableTtsError,
  normalizeCaptionAlignMode,
  parseFasterWhisperJson,
  parseSilenceDetectOutput,
  parseSrtCues,
  parseWhisperCppJson,
  resolveVoiceForProvider,
  runVoiceSyncCheck,
  synthesizeVoiceover,
  type CommandRunner,
  type TtsProvider,
} from '../src/voice.js';

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

function createMinimalWavBuffer(durationSec: number, sampleRate = 24000): Buffer {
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
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(numChannels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(byteRate, 28);
  buf.writeUInt16LE(blockAlign, 32);
  buf.writeUInt16LE(bitsPerSample, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);
  return buf;
}

function makeGeminiAudioResponse(durationSec: number): Response {
  const wav = createMinimalWavBuffer(durationSec, 24000);
  return new Response(
    JSON.stringify({
      steps: [
        {
          type: 'model',
          content: [{ type: 'audio', mime_type: 'audio/wav', data: wav.toString('base64') }],
        },
      ],
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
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
    'I built Wasooli using TypeScript, Next.js, and Supabase while studying BSCS at NUST SEECS.',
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

const SAMPLE_SILENCEDETECT_STDERR = `
Input #0, mp3, from 'voice.mp3':
  Duration: 00:00:26.00, start: 0.000000, bitrate: 128 kb/s
[silencedetect @ 0x55] silence_start: 0.0
[silencedetect @ 0x55] silence_end: 0.40 | silence_duration: 0.40
[silencedetect @ 0x55] silence_start: 3.10
[silencedetect @ 0x55] silence_end: 3.80 | silence_duration: 0.70
[silencedetect @ 0x55] silence_start: 8.20
[silencedetect @ 0x55] silence_end: 9.00 | silence_duration: 0.80
[silencedetect @ 0x55] silence_start: 14.50
[silencedetect @ 0x55] silence_end: 15.20 | silence_duration: 0.70
[silencedetect @ 0x55] silence_start: 20.10
[silencedetect @ 0x55] silence_end: 20.90 | silence_duration: 0.80
[silencedetect @ 0x55] silence_start: 25.40
`;

function createMockFfmpegRunner(
  durationStr = '00:00:26.00',
  silenceStderr = SAMPLE_SILENCEDETECT_STDERR,
): CommandRunner {
  return vi.fn(async (_cmd, args) => {
    const joined = args.join(' ');
    if (joined.includes('silencedetect=')) {
      return { stdout: '', stderr: silenceStderr };
    }
    if (args.includes('null')) {
      return {
        stdout: '',
        stderr: `Duration: ${durationStr}\n{ "input_i": "-19.5", "input_tp": "-1.9", "input_lra": "5.4", "input_thresh": "-29.5", "target_offset": "0.15" }`,
      };
    }
    await writeFile(args[args.length - 1]!, Buffer.from('ID3-normalized-mp3'));
    return { stdout: '', stderr: '' };
  });
}

describe('Urdu primary provider chain & retry with exponential backoff', () => {
  it('uses gemini-tts -> edge-tts -> piper for ur/roman-ur and keeps English on edge-tts -> piper', () => {
    expect(createDefaultProviders({ language: 'en', providerMode: 'auto' }).map((p) => p.name)).toEqual([
      'edge-tts',
      'piper',
    ]);
    expect(createDefaultProviders({ language: 'ur', providerMode: 'auto' }).map((p) => p.name)).toEqual([
      'gemini-tts',
      'edge-tts',
      'piper',
    ]);
    expect(
      createDefaultProviders({ language: 'roman-ur', providerMode: 'auto' }).map((p) => p.name),
    ).toEqual(['gemini-tts', 'edge-tts', 'piper']);

    expect(resolveVoiceForProvider('edge-tts', 'ur')).toBe('ur-PK-AsadNeural');
    expect(resolveVoiceForProvider('edge-tts', 'en')).toBe('en-US-AndrewNeural');
    expect(
      resolveVoiceForProvider('gemini-tts', 'ur', {
        voice: 'ur-PK-UzmaNeural',
        geminiOptions: { voice: 'Charon' },
      }),
    ).toBe('gemini-3.8-flash-tts:Charon');
  });

  it('retries Gemini TTS on 429 and 503 with exponential backoff before succeeding', async () => {
    const secretKey = 'AIzaSyTestSecretKey9876543210000';
    const delays: number[] = [];
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { message: `429 quota hit for ${secretKey}` } }), {
          status: 429,
        }),
      )
      .mockResolvedValueOnce(new Response('Service Unavailable', { status: 503 }))
      .mockResolvedValueOnce(makeGeminiAudioResponse(8.0));

    const gemini = new GeminiTtsProvider({ apiKey: secretKey, fetchFn });
    const warnings: string[] = [];
    const infos: string[] = [];

    const result = await synthesizeVoiceover(
      'میں نے وصولی بنایا ہے۔ یہ فری لانسرز کے لیے بلنگ آسان بناتا ہے۔',
      {
        language: 'ur',
        providers: [gemini],
        retryAttempts: 2,
        retryBaseDelayMs: 500,
        sleepFn: async (ms) => {
          delays.push(ms);
        },
        onInfo: (m) => infos.push(m),
        onWarning: (m) => warnings.push(m),
      },
    );

    expect(result.provider).toBe('gemini-tts');
    expect(result.durationMs).toBe(8000);
    expect(fetchFn).toHaveBeenCalledTimes(3);
    expect(delays).toEqual([500, 1000]);
    expect(warnings.join('\n')).not.toContain(secretKey);
    expect(infos.some((m) => m.includes('gemini-tts'))).toBe(true);
  });

  it('falls back from Gemini (429 / timeout / too-short audio) to Edge TTS and logs redacted reason', async () => {
    const secretKey = 'AIzaSySecretLeakCheck1234567890';
    const delays: number[] = [];

    // 1) Persistent 429 quota error -> retries -> falls back to Edge TTS
    const quotaFetch = vi.fn<typeof fetch>(async () => {
      return new Response(`Quota exceeded for key ${secretKey}`, { status: 429 });
    });
    const geminiQuota = new GeminiTtsProvider({ apiKey: secretKey, fetchFn: quotaFetch });

    const mockEdge: TtsProvider = {
      name: 'edge-tts',
      supportsWordTimestamps: true,
      supportsRomanUrdu: false,
      isAvailable: async () => true,
      synthesize: async () => ({
        audio: Buffer.from('edge-mp3-data'),
        format: 'mp3',
        provider: 'edge-tts',
        voice: 'ur-PK-AsadNeural',
        language: 'ur',
        durationMs: 7500,
        words: [{ word: 'وصولی', startMs: 0, endMs: 7500 }],
        rawProviderWordCount: 1,
        timingSource: 'provider',
      }),
    };

    const warnings: string[] = [];
    const infos: string[] = [];
    const res1 = await synthesizeVoiceover(
      'میں نے وصولی بنایا ہے۔ یہ پاکستانی فری لانسرز کے لیے بلنگ تیز بناتا ہے۔',
      {
        language: 'ur',
        providers: [geminiQuota, mockEdge],
        retryAttempts: 2,
        retryBaseDelayMs: 250,
        sleepFn: async (ms) => {
          delays.push(ms);
        },
        onInfo: (m) => infos.push(m),
        onWarning: (m) => warnings.push(m),
      },
    );

    expect(quotaFetch).toHaveBeenCalledTimes(3);
    expect(delays).toEqual([250, 500]);
    expect(res1.provider).toBe('edge-tts');
    expect(res1.voice).toBe('ur-PK-AsadNeural');
    expect(res1.fallbackFrom).toEqual(['gemini-tts']);
    expect(warnings.join('\n')).not.toContain(secretKey);
    expect(infos.some((m) => m.includes('edge-tts') && m.includes('fallback'))).toBe(true);

    // 2) Too-short audio from Gemini (0.2s for 14-word script) -> rejected & retried -> falls back to Edge TTS
    const shortFetch = vi.fn<typeof fetch>(async () => makeGeminiAudioResponse(0.2));
    const geminiShort = new GeminiTtsProvider({ apiKey: secretKey, fetchFn: shortFetch });
    const res2 = await synthesizeVoiceover(
      'میں نے وصولی بنایا ہے۔ یہ پاکستانی فری لانسرز کے لیے بلنگ اور یاد دہانیاں آسان بناتا ہے۔',
      {
        language: 'ur',
        providers: [geminiShort, mockEdge],
        retryAttempts: 1,
        retryBaseDelayMs: 10,
        sleepFn: async () => {},
      },
    );
    expect(shortFetch).toHaveBeenCalledTimes(2);
    expect(res2.provider).toBe('edge-tts');
    expect(isRetryableTtsError(new Error('Request TimeoutError after 45000ms'))).toBe(true);
    expect(isRetryableTtsError(new Error('Refusing to send Roman Urdu text'))).toBe(false);
  });
});

describe('hash-based audio caching & single-call Gemini guard', () => {
  it('computes distinct hashes when text, provider, voice, rate, or pitch changes', () => {
    const base = {
      spokenText: 'میں نے وصولی بنایا ہے۔',
      provider: 'gemini-tts',
      voice: 'gemini-3.8-flash-tts:Charon',
      rate: '-8%',
      pitch: '+0Hz',
    };
    const hBase = computeVoiceCacheKey(base);
    expect(hBase).toBe(computeVoiceCacheKey({ ...base }));
    expect(computeVoiceCacheKey({ ...base, spokenText: 'مختلف ٹیکسٹ۔' })).not.toBe(hBase);
    expect(computeVoiceCacheKey({ ...base, provider: 'edge-tts' })).not.toBe(hBase);
    expect(computeVoiceCacheKey({ ...base, voice: 'gemini-3.8-flash-tts:Kore' })).not.toBe(hBase);
    expect(computeVoiceCacheKey({ ...base, rate: '-10%' })).not.toBe(hBase);
    expect(computeVoiceCacheKey({ ...base, pitch: '-2Hz' })).not.toBe(hBase);
  });

  it('caches Gemini audio in media/<repo>/ and never calls Gemini more than once per repo per script', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'sa-voice-cache-'));
    tempDirs.push(dir);

    const script = buildFallbackScript({
      repoName: 'wasooli',
      homepageUrl: 'https://wasooli-gold.vercel.app',
      brief: SAMPLE_BRIEF,
      language: 'ur',
    });

    const geminiFetch = vi.fn<typeof fetch>(async () => makeGeminiAudioResponse(26.0));
    const ffmpegRunner = createMockFfmpegRunner();

    // 1) DRY_RUN=true makes 0 fetch calls and writes 0 files
    const dryRes = await generateRepoVoiceover('wasooli', script, {
      mediaDir: dir,
      dryRun: true,
      geminiOptions: { apiKey: 'test-key', fetchFn: geminiFetch },
      runCommand: ffmpegRunner,
    });
    expect(dryRes.dryRun).toBe(true);
    expect(dryRes.metadata.provider).toBe('gemini-tts');
    expect(geminiFetch).toHaveBeenCalledTimes(0);
    await expect(readFile(path.join(dir, 'wasooli', 'voice-cache.json'))).rejects.toThrow();

    // 2) First real run calls Gemini once, writes cache, and anchors captions via silencedetect
    const run1 = await generateRepoVoiceover('wasooli', script, {
      mediaDir: dir,
      dryRun: false,
      geminiOptions: { apiKey: 'test-key', fetchFn: geminiFetch },
      retryAttempts: 0,
      runCommand: ffmpegRunner,
    });
    expect(geminiFetch).toHaveBeenCalledTimes(1);
    expect(run1.metadata.provider).toBe('gemini-tts');
    expect(run1.metadata.cacheHit).toBe(false);
    expect(run1.metadata.timingSource).toBe('silencedetect');
    expect(run1.metadata.speechSegmentCount).toBe(5);

    // 3) Re-run with exact same params hits hash cache -> 0 new Gemini calls
    const run2 = await generateRepoVoiceover('wasooli', script, {
      mediaDir: dir,
      dryRun: false,
      geminiOptions: { apiKey: 'test-key', fetchFn: geminiFetch },
      retryAttempts: 0,
      runCommand: ffmpegRunner,
    });
    expect(geminiFetch).toHaveBeenCalledTimes(1);
    expect(run2.metadata.cacheHit).toBe(true);
    expect(run2.metadata.provider).toBe('gemini-tts');

    // 4) Re-run for same repo + same script with changed rate -> per-repo Gemini ledger still prevents a 2nd Gemini call
    const run3 = await generateRepoVoiceover('wasooli', script, {
      mediaDir: dir,
      dryRun: false,
      rate: '-10%',
      geminiOptions: { apiKey: 'test-key', fetchFn: geminiFetch },
      retryAttempts: 0,
      runCommand: ffmpegRunner,
    });
    expect(geminiFetch).toHaveBeenCalledTimes(1);
    expect(run3.metadata.cacheHit).toBe(true);
  });

  it('skips duplicate Gemini calls on re-run after an initial Gemini failure for the same repo+script', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'sa-voice-ledger-fail-'));
    tempDirs.push(dir);

    const script = buildFallbackScript({
      repoName: 'wasooli',
      homepageUrl: 'https://wasooli-gold.vercel.app',
      brief: SAMPLE_BRIEF,
      language: 'ur',
    });

    const failingGeminiFetch = vi.fn<typeof fetch>(async () => new Response('quota', { status: 429 }));
    const gemini = new GeminiTtsProvider({ apiKey: 'test-key', fetchFn: failingGeminiFetch });
    const mockEdge: TtsProvider = {
      name: 'edge-tts',
      supportsWordTimestamps: true,
      supportsRomanUrdu: false,
      isAvailable: async () => true,
      synthesize: async () => ({
        audio: Buffer.from('edge-mp3'),
        format: 'mp3',
        provider: 'edge-tts',
        voice: 'ur-PK-AsadNeural',
        language: 'ur',
        durationMs: 26_000,
        words: [{ word: 'وصولی', startMs: 0, endMs: 26_000 }],
        rawProviderWordCount: 1,
        timingSource: 'provider',
      }),
    };
    const ffmpegRunner = createMockFfmpegRunner();

    // Run 1: Gemini fails -> recorded in geminiScriptLedger -> falls back to Edge TTS
    const r1 = await generateRepoVoiceover('wasooli', script, {
      mediaDir: dir,
      providers: [gemini, mockEdge],
      retryAttempts: 0,
      runCommand: ffmpegRunner,
    });
    expect(failingGeminiFetch).toHaveBeenCalledTimes(1);
    expect(r1.metadata.provider).toBe('edge-tts');

    // Run 2 (even with changed rate so Edge cache misses): Gemini is NOT called a 2nd time!
    const r2 = await generateRepoVoiceover('wasooli', script, {
      mediaDir: dir,
      rate: '-10%',
      providers: [gemini, mockEdge],
      retryAttempts: 0,
      runCommand: ffmpegRunner,
    });
    expect(failingGeminiFetch).toHaveBeenCalledTimes(1);
    expect(r2.metadata.provider).toBe('edge-tts');
  });
});

describe('ffmpeg silencedetect anchoring, sync-check (>300ms drift), and optional Whisper', () => {
  it('builds safe ffmpeg silencedetect args and parses silences + speech segments', () => {
    const args = buildSilenceDetectArgs('/tmp/voice.mp3', { noiseDb: -35, minSilenceSec: 0.25 });
    expect(args).toEqual([
      '-hide_banner',
      '-nostats',
      '-i',
      '/tmp/voice.mp3',
      '-af',
      'silencedetect=noise=-35dB:d=0.25',
      '-f',
      'null',
      '-',
    ]);

    const parsed = parseSilenceDetectOutput(SAMPLE_SILENCEDETECT_STDERR);
    expect(parsed.durationMs).toBe(26_000);
    expect(parsed.silences).toHaveLength(6);
    expect(parsed.speechSegments.map((s) => [s.startMs, s.endMs])).toEqual([
      [400, 3100],
      [3800, 8200],
      [9000, 14500],
      [15200, 20100],
      [20900, 25400],
    ]);
  });

  it('anchors sentence captions to speech segments with low drift and flags >300ms drift in sync-check', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'sa-sync-check-'));
    tempDirs.push(dir);

    const script = buildFallbackScript({
      repoName: 'wasooli',
      homepageUrl: 'https://wasooli-gold.vercel.app',
      brief: SAMPLE_BRIEF,
      language: 'ur',
    });

    const parsed = parseSilenceDetectOutput(SAMPLE_SILENCEDETECT_STDERR);
    const anchored = anchorCaptionsToSpeechSegments(
      script.shots,
      parsed.speechSegments,
      parsed.durationMs!,
    );

    // Every word must stay inside the detected speech span [400ms, 25400ms]
    expect(anchored.words.length).toBeGreaterThan(10);
    expect(anchored.words[0]!.startMs).toBe(400);
    expect(anchored.words[anchored.words.length - 1]!.endMs).toBe(25_400);

    // Build SRT from anchored words -> sync check should report 0 cues exceeding 300ms
    const anchoredSrt = formatSrtFromWords(anchored.words);
    const srtPath = path.join(dir, 'captions.srt');
    const audioPath = path.join(dir, 'voice.mp3');
    await writeFile(srtPath, anchoredSrt, 'utf8');
    await writeFile(audioPath, Buffer.from('mp3'));

    const cleanReport = await runVoiceSyncCheck({
      audioPath,
      srtPath,
      thresholdMs: CAPTION_DRIFT_THRESHOLD_MS,
      runCommand: createMockFfmpegRunner(),
    });
    expect(cleanReport.speechSegmentCount).toBe(5);
    expect(cleanReport.flaggedCount).toBe(0);
    expect(cleanReport.maxDriftMs).toBeLessThanOrEqual(CAPTION_DRIFT_THRESHOLD_MS);
    expect(cleanReport.recommendWhisper).toBe(false);

    // Intentionally drifted SRT cues (>300ms inside silence) MUST be flagged
    const driftedSrt = [
      '1',
      '00:00:00,000 --> 00:00:03,650',
      'Maine Wasooli kyun banaya',
      '',
      '2',
      '00:00:08,300 --> 00:00:08,950',
      'Cue sitting inside silence gap',
      '',
    ].join('\n');
    const driftedCues = parseSrtCues(driftedSrt);
    const driftedReport = evaluateCaptionSync(driftedCues, parsed.speechSegments, {
      audioPath,
      srtPath,
      totalDurationMs: 26_000,
      silenceIntervalCount: parsed.silences.length,
    });
    expect(driftedReport.flaggedCount).toBe(2);
    expect(driftedReport.maxDriftMs).toBeGreaterThan(CAPTION_DRIFT_THRESHOLD_MS);
    expect(driftedReport.recommendWhisper).toBe(true);
  });

  it('supports optional CAPTION_ALIGN=whisper (mocked faster-whisper + whisper.cpp parser) and falls back cleanly', async () => {
    expect(normalizeCaptionAlignMode(undefined)).toBe('silencedetect');
    expect(normalizeCaptionAlignMode('whisper')).toBe('whisper');
    expect(normalizeCaptionAlignMode('estimated')).toBe('estimated');
    expect(() => normalizeCaptionAlignMode('invalid')).toThrow(/Unsupported CAPTION_ALIGN/i);

    expect(buildWhisperCppArgs('/models/ggml-small.bin', '/tmp/v.wav', '/tmp/out', 'ur')).toEqual([
      '-m',
      '/models/ggml-small.bin',
      '-f',
      '/tmp/v.wav',
      '-l',
      'ur',
      '-ojf',
      '-ml',
      '1',
      '-of',
      '/tmp/out',
    ]);

    const cppWords = parseWhisperCppJson(
      JSON.stringify({
        transcription: [
          {
            tokens: [
              { text: 'وصولی', offsets: { from: 400, to: 1100 } },
              { text: '[_EOT_]', offsets: { from: 1100, to: 1200 } },
              { text: 'تیار', offsets: { from: 1200, to: 1700 } },
            ],
          },
        ],
      }),
    );
    expect(cppWords).toEqual([
      { word: 'وصولی', startMs: 400, endMs: 1100 },
      { word: 'تیار', startMs: 1200, endMs: 1700 },
    ]);

    const fwWords = parseFasterWhisperJson(
      JSON.stringify({
        words: [
          { word: 'وصولی', startMs: 420, endMs: 1050 },
          { word: 'بنایا', startMs: 1100, endMs: 1800 },
        ],
      }),
    );
    expect(fwWords).toHaveLength(2);

    // End-to-end CAPTION_ALIGN=whisper inside generateRepoVoiceover using mocked python3 faster-whisper
    const dir = await mkdtemp(path.join(os.tmpdir(), 'sa-whisper-'));
    tempDirs.push(dir);
    const script = buildFallbackScript({
      repoName: 'wasooli',
      homepageUrl: 'https://wasooli-gold.vercel.app',
      brief: SAMPLE_BRIEF,
      language: 'ur',
    });

    const whisperRunner: CommandRunner = vi.fn(async (cmd, args) => {
      if (cmd === 'python3') {
        return {
          stdout: JSON.stringify({
            words: Array.from({ length: 20 }, (_, i) => ({
              word: `w${i}`,
              startMs: 400 + i * 1100,
              endMs: 1300 + i * 1100,
            })),
          }),
          stderr: '',
        };
      }
      return createMockFfmpegRunner()(cmd, args);
    });

    const whisperRes = await generateRepoVoiceover('wasooli', script, {
      mediaDir: dir,
      captionAlign: 'whisper',
      geminiOptions: { apiKey: 'test-key', fetchFn: async () => makeGeminiAudioResponse(26.0) },
      runCommand: whisperRunner,
    });
    expect(whisperRes.metadata.timingSource).toBe('whisper');
    expect(whisperRes.metadata.timingNote).toMatch(/faster-whisper/i);

    // When Whisper is unavailable, gracefully falls back to silencedetect
    const warnings: string[] = [];
    const fallbackRunner: CommandRunner = vi.fn(async (cmd, args) => {
      if (cmd === 'python3') {
        throw new Error('ModuleNotFoundError: No module named faster_whisper');
      }
      return createMockFfmpegRunner()(cmd, args);
    });

    const fallbackRes = await generateRepoVoiceover('wasooli', script, {
      mediaDir: dir,
      captionAlign: 'whisper',
      runCommand: fallbackRunner,
      onWarning: (m) => warnings.push(m),
    });
    expect(fallbackRes.metadata.cacheHit).toBe(true);
    expect(fallbackRes.metadata.timingSource).toBe('silencedetect');
    expect(warnings.some((w) => /falling back to ffmpeg silencedetect/i.test(w))).toBe(true);
  });
});

describe('workflow voice & Gemini TTS variable wiring', () => {
  it('wires VOICE_PROVIDER, VOICE_NAME, GEMINI_TTS_VOICE, rate/pitch/model, CAPTION_ALIGN, and GEMINI_API_KEY in video.yml and announce.yml', async () => {
    for (const file of ['.github/workflows/video.yml', '.github/workflows/announce.yml']) {
      const content = await readFile(path.resolve(file), 'utf8');
      expect(content, `${file} missing GEMINI_API_KEY`).toContain('GEMINI_API_KEY: ${{ secrets.GEMINI_API_KEY }}');
      expect(content, `${file} missing VOICE_PROVIDER`).toContain('VOICE_PROVIDER:');
      expect(content, `${file} missing VOICE_NAME`).toContain('VOICE_NAME:');
      expect(content, `${file} missing GEMINI_TTS_VOICE`).toContain('GEMINI_TTS_VOICE:');
      expect(content, `${file} missing GEMINI_TTS_MODEL`).toContain('GEMINI_TTS_MODEL:');
      expect(content, `${file} missing VOICE_RATE`).toContain('VOICE_RATE:');
      expect(content, `${file} missing VOICE_PITCH`).toContain('VOICE_PITCH:');
      expect(content, `${file} missing CAPTION_ALIGN`).toContain('CAPTION_ALIGN:');
    }
  });
});
