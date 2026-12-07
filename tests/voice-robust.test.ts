import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { computeBriefHash, type ProjectBrief } from '../src/brief.js';
import { buildFallbackScript } from '../src/script.js';
import {
  anchorCaptionsToSpeechSegments,
  buildAdaptiveSilenceCandidates,
  buildExpectedVoiceFingerprint,
  buildSilenceDetectArgs,
  buildVoiceProvenance,
  buildWhisperCppArgs,
  CAPTION_DRIFT_THRESHOLD_MS,
  classifyVoiceFallbackReason,
  computeMeasuredWpmFromVoiceMetadata,
  computeVoiceCacheKey,
  createDefaultProviders,
  detectSpeechSegmentsAdaptive,
  doesVoiceMetadataMatchSettings,
  evaluateCaptionSync,
  formatSrtFromWords,
  formatVoiceProvenanceSummary,
  formatVoiceStartupCheck,
  GeminiTtsProvider,
  generateRepoVoiceover,
  inspectEffectiveVoiceSettings,
  isRetryableTtsError,
  normalizeCaptionAlignMode,
  normalizeVoiceProviderMode,
  parseFasterWhisperJson,
  parseSilenceDetectOutput,
  parseSrtCues,
  parseWhisperCppJson,
  readMeasuredSpeakingWpm,
  resolveVoiceForProvider,
  resolveVoiceProviderModeForLanguage,
  runVoiceSyncCheck,
  synthesizeVoiceover,
  tryReuseApprovedVoiceover,
  TtsCallBudget,
  type CommandRunner,
  type TtsProvider,
} from '../src/voice.js';
import { tryLoadExistingVariantVoiceover } from '../src/variants.js';
import { renderRepoVideos } from '../src/video.js';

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

describe('strict 6-field audio caching & --force-voice invalidation', () => {
  it('computes distinct hashes when text, provider, voice, model, rate, or pitch changes', () => {
    const base = {
      spokenText: 'میں نے وصولی بنایا ہے۔',
      provider: 'gemini-tts',
      voice: 'gemini-3.8-flash-tts:Charon',
      model: 'gemini-3.8-flash-tts',
      rate: '-8%',
      pitch: '+0Hz',
    };
    const hBase = computeVoiceCacheKey(base);
    expect(hBase).toBe(computeVoiceCacheKey({ ...base }));
    expect(computeVoiceCacheKey({ ...base, spokenText: 'مختلف ٹیکسٹ۔' })).not.toBe(hBase);
    expect(computeVoiceCacheKey({ ...base, provider: 'edge-tts' })).not.toBe(hBase);
    expect(computeVoiceCacheKey({ ...base, voice: 'gemini-3.8-flash-tts:Kore' })).not.toBe(hBase);
    expect(computeVoiceCacheKey({ ...base, model: 'gemini-3.9-flash-tts' })).not.toBe(hBase);
    expect(computeVoiceCacheKey({ ...base, rate: '-10%' })).not.toBe(hBase);
    expect(computeVoiceCacheKey({ ...base, pitch: '-2Hz' })).not.toBe(hBase);
  });

  it('reuses cached audio ONLY when provider, voice, model, rate, pitch, and spoken-text hash all match; regenerates on any mismatch or --force-voice', async () => {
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
    expect(dryRes.metadata.model).toBe('gemini-3.8-flash-tts');
    expect(dryRes.metadata.spokenTextHash).toBeTruthy();
    expect(geminiFetch).toHaveBeenCalledTimes(0);
    await expect(readFile(path.join(dir, 'wasooli', 'voice-cache.json'))).rejects.toThrow();

    // 2) First real run calls Gemini once, writes voice.json + cache, and anchors captions via silencedetect
    const run1 = await generateRepoVoiceover('wasooli', script, {
      mediaDir: dir,
      dryRun: false,
      geminiOptions: { apiKey: 'test-key', fetchFn: geminiFetch },
      retryAttempts: 0,
      runCommand: ffmpegRunner,
    });
    expect(geminiFetch).toHaveBeenCalledTimes(1);
    expect(run1.metadata.provider).toBe('gemini-tts');
    expect(run1.metadata.model).toBe('gemini-3.8-flash-tts');
    expect(run1.metadata.spokenTextHash).toMatch(/^[0-9a-f]{24}$/);
    expect(run1.metadata.cacheHit).toBe(false);
    expect(run1.metadata.fallbackUsed).toBe(false);
    expect(run1.metadata.fallbackReasons).toEqual([]);
    expect(run1.metadata.timingSource).toBe('silencedetect');
    expect(run1.metadata.speechSegmentCount).toBe(5);

    // 3) Re-run with exact same 6 fields hits cache -> 0 new Gemini calls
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

    // 4) Changing rate MUST regenerate instead of reusing stale audio
    const run3 = await generateRepoVoiceover('wasooli', script, {
      mediaDir: dir,
      dryRun: false,
      rate: '-10%',
      geminiOptions: { apiKey: 'test-key', fetchFn: geminiFetch },
      retryAttempts: 0,
      runCommand: ffmpegRunner,
    });
    expect(geminiFetch).toHaveBeenCalledTimes(2);
    expect(run3.metadata.cacheHit).toBe(false);
    expect(run3.metadata.rate).toBe('-10%');

    // 5) Changing Gemini voice MUST regenerate
    const run4 = await generateRepoVoiceover('wasooli', script, {
      mediaDir: dir,
      dryRun: false,
      rate: '-10%',
      geminiOptions: { apiKey: 'test-key', voice: 'Kore', fetchFn: geminiFetch },
      retryAttempts: 0,
      runCommand: ffmpegRunner,
    });
    expect(geminiFetch).toHaveBeenCalledTimes(3);
    expect(run4.metadata.cacheHit).toBe(false);
    expect(run4.metadata.voice).toBe('gemini-3.8-flash-tts:Kore');

    // 6) Changing Gemini model MUST regenerate
    const run5 = await generateRepoVoiceover('wasooli', script, {
      mediaDir: dir,
      dryRun: false,
      rate: '-10%',
      geminiOptions: { apiKey: 'test-key', voice: 'Kore', model: 'gemini-3.9-flash-tts', fetchFn: geminiFetch },
      retryAttempts: 0,
      runCommand: ffmpegRunner,
    });
    expect(geminiFetch).toHaveBeenCalledTimes(4);
    expect(run5.metadata.cacheHit).toBe(false);
    expect(run5.metadata.model).toBe('gemini-3.9-flash-tts');

    // 7) --force-voice (`forceVoice: true`) ignores cache even when all 6 fields match
    const run6 = await generateRepoVoiceover('wasooli', script, {
      mediaDir: dir,
      dryRun: false,
      forceVoice: true,
      rate: '-10%',
      geminiOptions: { apiKey: 'test-key', voice: 'Kore', model: 'gemini-3.9-flash-tts', fetchFn: geminiFetch },
      retryAttempts: 0,
      runCommand: ffmpegRunner,
    });
    expect(geminiFetch).toHaveBeenCalledTimes(5);
    expect(run6.metadata.cacheHit).toBe(false);
  });

  it('refuses stale sidecar voice.json reuse on any setting mismatch (including legacy missing fields) and retries primary after prior fallback', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'sa-voice-stale-sidecar-'));
    tempDirs.push(dir);

    const script = buildFallbackScript({
      repoName: 'wasooli',
      homepageUrl: 'https://wasooli-gold.vercel.app',
      brief: SAMPLE_BRIEF,
      language: 'en',
    });

    const mockEdge: TtsProvider = {
      name: 'edge-tts',
      supportsWordTimestamps: true,
      supportsRomanUrdu: false,
      isAvailable: async () => true,
      synthesize: async () => ({
        audio: Buffer.from('edge-mp3'),
        format: 'mp3',
        provider: 'edge-tts',
        voice: 'en-US-AndrewNeural',
        model: 'edge-neural',
        language: 'en',
        durationMs: 26_000,
        words: [{ word: 'Wasooli', startMs: 0, endMs: 26_000 }],
        rawProviderWordCount: 1,
        timingSource: 'provider',
      }),
    };
    const ffmpegRunner = createMockFfmpegRunner();

    // Generate English voiceover with edge-tts into media/wasooli/en/
    const rEdge = await generateRepoVoiceover('wasooli', script, {
      mediaDir: dir,
      variantSubdir: 'en',
      providers: [mockEdge],
      retryAttempts: 0,
      runCommand: ffmpegRunner,
    });

    // Strict sidecar loader accepts exact 6-field match
    const exactExpected = buildExpectedVoiceFingerprint({
      language: 'en',
      ttsSpokenText: rEdge.metadata.ttsSpokenText,
      primaryProviderName: 'edge-tts',
      rate: 'default',
      pitch: 'default',
    });
    const reused = await tryLoadExistingVariantVoiceover(dir, 'wasooli', 'en', exactExpected);
    expect(reused).not.toBeNull();
    expect(reused?.metadata.provider).toBe('edge-tts');

    // Switching English provider to gemini-tts MUST reject the stale edge-tts sidecar
    const geminiExpected = buildExpectedVoiceFingerprint({
      language: 'en',
      ttsSpokenText: rEdge.metadata.ttsSpokenText,
      primaryProviderName: 'gemini-tts',
      rate: 'default',
      pitch: 'default',
    });
    const rejected = await tryLoadExistingVariantVoiceover(dir, 'wasooli', 'en', geminiExpected);
    expect(rejected).toBeNull();

    // Missing legacy fields (e.g. model or spokenTextHash) MUST also fail match check
    const legacyCheck = doesVoiceMetadataMatchSettings(
      { provider: 'edge-tts', voice: 'en-US-AndrewNeural', rate: 'default', pitch: 'default' },
      exactExpected,
    );
    expect(legacyCheck.matches).toBe(false);
    expect(legacyCheck.mismatches.join(' ')).toMatch(/model|spokenTextHash/);

    // Switching VOICE_PROVIDER_EN=gemini-tts regenerates via Gemini instead of reusing edge-tts audio
    const geminiFetch = vi.fn<typeof fetch>(async () => makeGeminiAudioResponse(26.0));
    const rGemini = await generateRepoVoiceover('wasooli', script, {
      mediaDir: dir,
      variantSubdir: 'en',
      providerEn: 'gemini-tts',
      geminiOptions: { apiKey: 'test-key', fetchFn: geminiFetch },
      retryAttempts: 0,
      runCommand: ffmpegRunner,
    });
    expect(geminiFetch).toHaveBeenCalledTimes(1);
    expect(rGemini.metadata.provider).toBe('gemini-tts');
    expect(rGemini.metadata.voice).toBe('gemini-3.8-flash-tts:Charon');
    expect(rGemini.metadata.cacheHit).toBe(false);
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
    expect(normalizeCaptionAlignMode(undefined)).toBe('aligner'); // decision 18
    expect(normalizeCaptionAlignMode('silencedetect')).toBe('silencedetect');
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

describe('per-language providers, startup check, fallback classification & video.json provenance', () => {
  it('resolves VOICE_PROVIDER_EN and VOICE_PROVIDER_UR independently while preserving fallback chains', () => {
    // Defaults keep current behaviour
    expect(resolveVoiceProviderModeForLanguage('en', {})).toBe('auto');
    expect(resolveVoiceProviderModeForLanguage('ur', {})).toBe('auto');
    expect(createDefaultProviders({ language: 'en' }).map((p) => p.name)).toEqual(['edge-tts', 'piper']);
    expect(createDefaultProviders({ language: 'ur' }).map((p) => p.name)).toEqual([
      'gemini-tts',
      'edge-tts',
      'piper',
    ]);

    // VOICE_PROVIDER_EN=gemini-tts enables Gemini TTS for English WITH edge-tts -> piper fallback
    expect(
      createDefaultProviders({
        language: 'en',
        providerMode: 'auto',
        providerEn: 'gemini-tts',
      }).map((p) => p.name),
    ).toEqual(['gemini-tts', 'edge-tts', 'piper']);

    // VOICE_PROVIDER_UR=edge-tts switches Urdu to edge-tts -> piper without changing English
    expect(
      createDefaultProviders({
        language: 'ur',
        providerMode: 'auto',
        providerEn: 'gemini-tts',
        providerUr: 'edge-tts',
      }).map((p) => p.name),
    ).toEqual(['edge-tts', 'piper']);

    // Piper mode still preserves edge-tts fallback
    expect(
      createDefaultProviders({ language: 'en', providerEn: 'piper' }).map((p) => p.name),
    ).toEqual(['piper', 'edge-tts']);

    // CLI explicitProviderMode overrides per-language env vars
    expect(
      createDefaultProviders({
        language: 'en',
        providerEn: 'gemini-tts',
        explicitProviderMode: 'edge-tts',
      }).map((p) => p.name),
    ).toEqual(['edge-tts', 'piper']);

    expect(() => normalizeVoiceProviderMode('invalid-tts', 'VOICE_PROVIDER_EN')).toThrow(
      /Unsupported VOICE_PROVIDER_EN/i,
    );
  });

  it('classifies fallback reasons (429, missing-key, model-error, call-cap), stores provenance in video.json, and redacts secrets', async () => {
    expect(classifyVoiceFallbackReason('Gemini TTS failed with HTTP 429: RESOURCE_EXHAUSTED')).toBe('429');
    expect(classifyVoiceFallbackReason('missing key (GEMINI_API_KEY is not set)')).toBe('missing-key');
    expect(classifyVoiceFallbackReason('Gemini TTS (bad-model) failed with HTTP 404: model not found')).toBe(
      'model-error',
    );
    expect(classifyVoiceFallbackReason('Per-run Gemini TTS call cap reached (1/1 calls).')).toBe('call-cap');

    const dir = await mkdtemp(path.join(os.tmpdir(), 'sa-voice-provenance-'));
    tempDirs.push(dir);
    const cardsDir = path.join(dir, 'cards');

    const scriptEn = buildFallbackScript({
      repoName: 'wasooli',
      homepageUrl: null,
      brief: SAMPLE_BRIEF,
      language: 'en',
    });

    const mockEdgeEn: TtsProvider = {
      name: 'edge-tts',
      supportsWordTimestamps: true,
      supportsRomanUrdu: false,
      isAvailable: async () => true,
      synthesize: async () => ({
        audio: Buffer.from('edge-en-mp3'),
        format: 'mp3',
        provider: 'edge-tts',
        voice: 'en-US-AndrewNeural',
        model: 'edge-neural',
        language: 'en',
        durationMs: 26_000,
        words: [{ word: 'Wasooli', startMs: 0, endMs: 26_000 }],
        rawProviderWordCount: 1,
        timingSource: 'provider',
      }),
    };

    const secretKey = 'AIzaSyProvenanceSecretDoNotLeak999';

    // Case A: missing key -> falls back to edge-tts with category 'missing-key'
    const missingKeyGemini = new GeminiTtsProvider({ apiKey: undefined });
    const resMissingKey = await generateRepoVoiceover('wasooli', scriptEn, {
      mediaDir: dir,
      variantSubdir: 'en',
      providerEn: 'gemini-tts',
      providers: [missingKeyGemini, mockEdgeEn],
      disableCache: true,
      retryAttempts: 0,
      runCommand: createMockFfmpegRunner(),
    });
    expect(resMissingKey.metadata.provider).toBe('edge-tts');
    expect(resMissingKey.metadata.fallbackUsed).toBe(true);
    expect(resMissingKey.metadata.fallbackReasons).toHaveLength(1);
    expect(resMissingKey.metadata.fallbackReasons[0]!.category).toBe('missing-key');

    // Case B: model error (HTTP 404) with secret in response body -> redacted + category 'model-error'
    const modelErrGemini = new GeminiTtsProvider({
      apiKey: secretKey,
      model: 'gemini-nonexistent-tts',
      fetchFn: async () => new Response(`Model not found for key ${secretKey}`, { status: 404 }),
    });
    const resModelErr = await generateRepoVoiceover('wasooli', scriptEn, {
      mediaDir: dir,
      variantSubdir: 'en',
      providerEn: 'gemini-tts',
      providers: [modelErrGemini, mockEdgeEn],
      disableCache: true,
      retryAttempts: 0,
      runCommand: createMockFfmpegRunner(),
    });
    expect(resModelErr.metadata.fallbackUsed).toBe(true);
    expect(resModelErr.metadata.fallbackReasons[0]!.category).toBe('model-error');
    expect(resModelErr.metadata.fallbackReasons[0]!.reason).not.toContain(secretKey);

    // Case C: call cap reached -> category 'call-cap' without calling Gemini network
    const capFetch = vi.fn<typeof fetch>(async () => makeGeminiAudioResponse(26.0));
    const cappedGemini = new GeminiTtsProvider({ apiKey: secretKey, fetchFn: capFetch });
    const spentBudget = new TtsCallBudget({ maxTotalCalls: 4, maxGeminiCalls: 1 });
    spentBudget.checkAndConsume('gemini-tts'); // already spent 1/1
    const resCallCap = await generateRepoVoiceover('wasooli', scriptEn, {
      mediaDir: dir,
      variantSubdir: 'en',
      providerEn: 'gemini-tts',
      providers: [cappedGemini, mockEdgeEn],
      ttsBudget: spentBudget,
      disableCache: true,
      retryAttempts: 0,
      runCommand: createMockFfmpegRunner(),
    });
    expect(capFetch).toHaveBeenCalledTimes(0);
    expect(resCallCap.metadata.fallbackUsed).toBe(true);
    expect(resCallCap.metadata.fallbackReasons[0]!.category).toBe('call-cap');

    // Verify provenance is persisted into video.json and formatted cleanly without leaking secrets
    const provenance = buildVoiceProvenance(resModelErr.metadata);
    const mockVideoRunner: CommandRunner = vi.fn(async (_cmd, args) => {
      const target = args[args.length - 1] ?? '';
      if (target.endsWith('.mp4')) {
        await writeFile(target, Buffer.from('mp4-bytes'));
      }
      return { stdout: '', stderr: 'Duration: 00:00:32.00' };
    });
    const videoRes = await renderRepoVideos(
      {
        repoName: 'wasooli',
        homepageUrl: null,
        brief: SAMPLE_BRIEF,
        script: scriptEn,
        voiceoverPath: resModelErr.audioPath,
        durationMs: resModelErr.metadata.durationMs,
        words: resModelErr.metadata.words,
        voice: provenance,
      },
      {
        mediaDir: dir,
        variantSubdir: 'en',
        cardsDir,
        skipCapture: true,
        runCommand: mockVideoRunner,
      },
    );

    const videoJsonRaw = await readFile(videoRes.manifestPath, 'utf8');
    const videoJson = JSON.parse(videoJsonRaw) as { voice?: typeof provenance };
    expect(videoJson.voice?.provider).toBe('edge-tts');
    expect(videoJson.voice?.voice).toBe('en-US-AndrewNeural');
    expect(videoJson.voice?.fallbackUsed).toBe(true);
    expect(videoJson.voice?.fallbackReasons[0]?.category).toBe('model-error');
    expect(videoJsonRaw).not.toContain(secretKey);

    const printed = formatVoiceProvenanceSummary([provenance]);
    expect(printed).toContain('edge-tts');
    expect(printed).toContain('en-US-AndrewNeural');
    expect(printed).toContain('Fallback: YES');
    expect(printed).toContain('[model-error]');
    expect(printed).not.toContain(secretKey);
  });

  it('prints startup check with effective voice settings (names only, no keys) and warns when Gemini key/model is missing', () => {
    const secretKey = 'AIzaSyStartupSecretNeverPrint777';

    // Missing key & unset model -> warns for both
    const missingSummary = inspectEffectiveVoiceSettings({
      providerGlobal: 'auto',
      providerEn: 'gemini-tts',
      geminiApiKey: undefined,
      geminiModel: undefined,
      maxGeminiTtsCallsPerRun: 1,
    });
    expect(missingSummary.geminiApiKeyConfigured).toBe(false);
    expect(missingSummary.geminiModelExplicitlySet).toBe(false);
    expect(missingSummary.chainEn).toEqual(['gemini-tts', 'edge-tts', 'piper']);
    expect(missingSummary.chainUr).toEqual(['gemini-tts', 'edge-tts', 'piper']);
    expect(missingSummary.warnings.some((w) => /GEMINI_API_KEY is missing/i.test(w))).toBe(true);
    expect(missingSummary.warnings.some((w) => /GEMINI_TTS_MODEL is not explicitly set/i.test(w))).toBe(true);
    expect(missingSummary.warnings.some((w) => /MAX_GEMINI_TTS_CALLS_PER_RUN=1/i.test(w))).toBe(true);

    const missingText = formatVoiceStartupCheck(missingSummary);
    expect(missingText).toContain('GEMINI_API_KEY=MISSING');
    expect(missingText).toContain('WARNING:');

    // Configured key & explicit model -> never prints key value and emits 0 warnings
    const okSummary = inspectEffectiveVoiceSettings({
      providerGlobal: 'auto',
      providerEn: 'gemini-tts',
      providerUr: 'auto',
      geminiApiKey: secretKey,
      geminiModel: 'gemini-3.8-flash-tts',
      geminiVoice: 'Charon',
      maxGeminiTtsCallsPerRun: 2,
    });
    expect(okSummary.geminiApiKeyConfigured).toBe(true);
    expect(okSummary.warnings).toEqual([]);
    const okText = formatVoiceStartupCheck(okSummary);
    expect(okText).toContain('GEMINI_API_KEY=configured');
    expect(okText).toContain('gemini-3.8-flash-tts:Charon');
    expect(okText).not.toContain(secretKey);
  });
});

describe('workflow voice & Gemini TTS variable wiring', () => {
  it('wires VOICE_PROVIDER, VOICE_PROVIDER_EN, VOICE_PROVIDER_UR, FORCE_VOICE, VOICE_NAME, GEMINI_TTS_VOICE, rate/pitch/model, CAPTION_ALIGN, and GEMINI_API_KEY in video.yml and announce.yml', async () => {
    for (const file of ['.github/workflows/video.yml', '.github/workflows/announce.yml']) {
      const content = await readFile(path.resolve(file), 'utf8');
      expect(content, `${file} missing GEMINI_API_KEY`).toContain('GEMINI_API_KEY: ${{ secrets.GEMINI_API_KEY }}');
      expect(content, `${file} missing VOICE_PROVIDER`).toContain('VOICE_PROVIDER:');
      expect(content, `${file} missing VOICE_PROVIDER_EN`).toContain('VOICE_PROVIDER_EN:');
      expect(content, `${file} missing VOICE_PROVIDER_UR`).toContain('VOICE_PROVIDER_UR:');
      expect(content, `${file} missing FORCE_VOICE`).toContain('FORCE_VOICE:');
      expect(content, `${file} missing VOICE_NAME`).toContain('VOICE_NAME:');
      expect(content, `${file} missing GEMINI_TTS_VOICE`).toContain('GEMINI_TTS_VOICE:');
      expect(content, `${file} missing GEMINI_TTS_MODEL`).toContain('GEMINI_TTS_MODEL:');
      expect(content, `${file} missing VOICE_RATE`).toContain('VOICE_RATE:');
      expect(content, `${file} missing VOICE_PITCH`).toContain('VOICE_PITCH:');
      expect(content, `${file} missing CAPTION_ALIGN`).toContain('CAPTION_ALIGN:');
    }
  });

  it('reads measured WPM from voice.json and clarifies that gemini-tts does not numerically apply rate/pitch in provenance', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'sa-voice-pace-'));
    tempDirs.push(dir);
    const urDir = path.join(dir, 'wasooli', 'ur');
    const { mkdir } = await import('node:fs/promises');
    await mkdir(urDir, { recursive: true });

    // 78 words in 26.9s -> ~174 WPM
    const sampleSpoken = Array.from({ length: 78 }, (_, i) => `لفظ${i}`).join(' ');
    await writeFile(
      path.join(urDir, 'voice.json'),
      JSON.stringify({
        version: 1,
        language: 'ur',
        provider: 'gemini-tts',
        voice: 'Charon',
        model: 'gemini-3.8-flash-tts',
        rate: '-8%',
        pitch: '+0Hz',
        durationMs: 26_900,
        ttsSpokenText: sampleSpoken,
        spokenTextHash: 'abc123',
        audioPath: path.join(urDir, 'voice.mp3'),
      }),
      'utf8',
    );

    expect(computeMeasuredWpmFromVoiceMetadata({ durationMs: 26_900, ttsSpokenText: sampleSpoken })).toBe(174);
    expect(await readMeasuredSpeakingWpm(dir, 'wasooli', 'ur')).toBe(174);
    expect(await readMeasuredSpeakingWpm(dir, 'nonexistent', 'ur')).toBeUndefined();

    const geminiProv = buildVoiceProvenance({
      version: 1,
      repoName: 'wasooli',
      language: 'ur',
      provider: 'gemini-tts',
      voice: 'Charon',
      model: 'gemini-3.8-flash-tts',
      rate: '-8%',
      pitch: '+0Hz',
      spokenTextHash: 'abc123',
      requestedProviderMode: 'auto',
      audioPath: path.join(urDir, 'voice.mp3'),
      srtPath: path.join(urDir, 'captions.srt'),
      durationMs: 26_900,
      loudnessLufs: -16,
      twoPassLoudnorm: true,
      fallbackUsed: false,
      fallbackReasons: [],
      timingSource: 'silencedetect',
      ttsSpokenText: sampleSpoken,
      script: buildFallbackScript({
        repoName: 'wasooli',
        brief: SAMPLE_BRIEF,
        language: 'ur',
      }),
      timedShots: [],
      words: [],
      generatedAt: new Date().toISOString(),
    });
    expect(geminiProv.prosodyNote).toMatch(/style hint only.*not applied by gemini-tts/i);
    const summary = formatVoiceProvenanceSummary([geminiProv]);
    expect(summary).toContain('Rate: -8% (style hint only; numeric rate not applied)');
    expect(summary).toContain('Pitch: +0Hz (not applied by gemini-tts)');
  });
});

describe('deterministic review flow (tryReuseApprovedVoiceover) & adaptive silencedetect retries', () => {
  it('reuses approved media/<repo>/<lang>/voice.json unless --regen, brief changed, or missing (CI)', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'sa-approved-reuse-'));
    tempDirs.push(dir);
    const briefHash = computeBriefHash(SAMPLE_BRIEF, 'wasooli');

    // 1. CI case: no existing voice.json -> must regenerate
    const ciCheck = await tryReuseApprovedVoiceover({
      mediaDir: dir,
      repoName: 'wasooli',
      language: 'en',
      briefHash,
    });
    expect(ciCheck.reuse).toBe(false);
    if (!ciCheck.reuse) {
      expect(ciCheck.reason).toMatch(/no existing voice\.json/i);
    }

    // Generate & save an approved voiceover via generateRepoVoiceover (persists briefHash)
    const scriptEn = buildFallbackScript({
      repoName: 'wasooli',
      homepageUrl: 'https://wasooli-gold.vercel.app',
      brief: SAMPLE_BRIEF,
      language: 'en',
    });
    const geminiFetch = vi.fn<typeof fetch>(async () => makeGeminiAudioResponse(26.0));
    await generateRepoVoiceover('wasooli', scriptEn, {
      mediaDir: dir,
      variantSubdir: 'en',
      providerEn: 'gemini-tts',
      briefHash,
      scriptSource: 'gemini',
      geminiOptions: { apiKey: 'test-key', fetchFn: geminiFetch },
      retryAttempts: 0,
      runCommand: createMockFfmpegRunner(),
    });

    // 2. Approved voice.json exists and brief unchanged -> MUST reuse script + audio
    const reused = await tryReuseApprovedVoiceover({
      mediaDir: dir,
      repoName: 'wasooli',
      language: 'en',
      briefHash,
    });
    expect(reused.reuse).toBe(true);
    if (reused.reuse) {
      expect(reused.metadata.script.fullScript).toBe(scriptEn.fullScript);
      expect(reused.metadata.scriptSource).toBe('gemini');
      expect(reused.metadata.cacheHit).toBe(true);
    }

    // 3. --regen flag forces regeneration
    const regenCheck = await tryReuseApprovedVoiceover({
      mediaDir: dir,
      repoName: 'wasooli',
      language: 'en',
      briefHash,
      regen: true,
    });
    expect(regenCheck.reuse).toBe(false);
    if (!regenCheck.reuse) {
      expect(regenCheck.reason).toContain('--regen');
    }

    // 4. Changed brief hash forces regeneration
    const changedBriefHash = computeBriefHash(
      { ...SAMPLE_BRIEF, oneLiner: 'Completely revised Wasooli product description.' },
      'wasooli',
    );
    const briefChangedCheck = await tryReuseApprovedVoiceover({
      mediaDir: dir,
      repoName: 'wasooli',
      language: 'en',
      briefHash: changedBriefHash,
    });
    expect(briefChangedCheck.reuse).toBe(false);
    if (!briefChangedCheck.reuse) {
      expect(briefChangedCheck.reason).toMatch(/brief changed/i);
    }

    // 5. Legacy voice.json without briefHash: reuses if brief is older, regenerates if brief is newer
    const metaPath = path.join(dir, 'wasooli', 'en', 'voice.json');
    const rawMeta = JSON.parse(await readFile(metaPath, 'utf8')) as Record<string, unknown>;
    delete rawMeta.briefHash;
    rawMeta.generatedAt = '2026-12-01T08:00:00.000Z';
    await writeFile(metaPath, JSON.stringify(rawMeta, null, 2), 'utf8');

    const legacyReuse = await tryReuseApprovedVoiceover({
      mediaDir: dir,
      repoName: 'wasooli',
      language: 'en',
      briefHash,
      briefGeneratedAt: '2026-11-30T10:00:00.000Z',
    });
    expect(legacyReuse.reuse).toBe(true);

    const legacyStale = await tryReuseApprovedVoiceover({
      mediaDir: dir,
      repoName: 'wasooli',
      language: 'en',
      briefHash,
      briefGeneratedAt: '2026-12-01T09:00:00.000Z',
    });
    expect(legacyStale.reuse).toBe(false);
    if (!legacyStale.reuse) {
      expect(legacyStale.reason).toMatch(/brief changed/i);
    }
  });

  it('retries silencedetect with adaptive thresholds for too-few (3->5) and too-many (13->5) speech segments', async () => {
    expect(buildAdaptiveSilenceCandidates(3, 5).some((c) => c.minSilenceSec === 0.15)).toBe(true);
    expect(buildAdaptiveSilenceCandidates(13, 5).some((c) => c.noiseDb === -40)).toBe(true);

    // Helper producing synthetic silencedetect stderr with exactly N speech segments in 26s
    const makeSegmentsStderr = (count: number): string => {
      const lines = ['Duration: 00:00:26.00'];
      const slot = 25 / count;
      lines.push('silence_start: 0.0', 'silence_end: 0.20 | silence_duration: 0.20');
      for (let i = 1; i < count; i += 1) {
        const sStart = (0.2 + i * slot - 0.3).toFixed(2);
        const sEnd = (0.2 + i * slot).toFixed(2);
        lines.push(`silence_start: ${sStart}`, `silence_end: ${sEnd} | silence_duration: 0.30`);
      }
      lines.push('silence_start: 25.60');
      return lines.join('\n');
    };

    // Case 1: English too-few (initial -35dB/d=0.25 -> 3 segments; -30dB/d=0.15 -> 5 segments)
    const triedEn: string[] = [];
    const enRunner: CommandRunner = vi.fn(async (_cmd, args) => {
      const af = args[args.indexOf('-af') + 1] ?? '';
      triedEn.push(af);
      if (af.includes('noise=-30dB:d=0.15')) {
        return { stdout: '', stderr: makeSegmentsStderr(5) };
      }
      return { stdout: '', stderr: makeSegmentsStderr(3) };
    });

    const enRes = await detectSpeechSegmentsAdaptive('/tmp/en.mp3', 5, {
      runCommand: enRunner,
      totalDurationMs: 26_000,
    });
    expect(enRes.matched).toBe(true);
    expect(enRes.speechSegments).toHaveLength(5);
    expect(enRes.usedThreshold).toEqual({ noiseDb: -30, minSilenceSec: 0.15 });
    expect(enRes.attempts).toBe(3); // -35/0.25 -> -35/0.15 -> -30/0.15
    expect(triedEn[0]).toContain('noise=-35dB:d=0.25');

    // Case 2: Urdu too-many (initial -35dB/d=0.25 -> 13 segments; -40dB/d=0.35 -> 5 segments)
    const urRunner: CommandRunner = vi.fn(async (_cmd, args) => {
      const af = args[args.indexOf('-af') + 1] ?? '';
      if (af.includes('noise=-40dB:d=0.35')) {
        return { stdout: '', stderr: makeSegmentsStderr(5) };
      }
      if (af.includes('noise=-40dB:d=0.25')) {
        return { stdout: '', stderr: makeSegmentsStderr(9) };
      }
      return { stdout: '', stderr: makeSegmentsStderr(13) };
    });

    const urRes = await detectSpeechSegmentsAdaptive('/tmp/ur.mp3', 5, {
      runCommand: urRunner,
      totalDurationMs: 26_000,
    });
    expect(urRes.matched).toBe(true);
    expect(urRes.speechSegments).toHaveLength(5);
    expect(urRes.usedThreshold).toEqual({ noiseDb: -40, minSilenceSec: 0.35 });
    expect(urRes.attempts).toBe(3);
  });

  it('falls back to optional Whisper when adaptive silencedetect stays mismatched, or logs a clear warning if Whisper is unavailable', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'sa-adaptive-fallback-'));
    tempDirs.push(dir);
    const scriptUr = buildFallbackScript({
      repoName: 'wasooli',
      homepageUrl: 'https://wasooli-gold.vercel.app',
      brief: SAMPLE_BRIEF,
      language: 'ur',
    });

    const alwaysMismatchedStderr =
      'Duration: 00:00:26.00\nsilence_start: 0.0\nsilence_end: 0.30\nsilence_start: 12.0\nsilence_end: 12.40\nsilence_start: 25.50\n';

    // Case A: Whisper available -> automatic fallback to Whisper after adaptive silencedetect retries exhaust
    const runnerWithWhisper: CommandRunner = vi.fn(async (cmd, args) => {
      if (cmd === 'python3') {
        if (args[1] === 'import faster_whisper') {
          return { stdout: '', stderr: '' };
        }
        return {
          stdout: JSON.stringify({
            words: Array.from({ length: 24 }, (_, i) => ({
              word: `w${i}`,
              startMs: 300 + i * 950,
              endMs: 1100 + i * 950,
            })),
          }),
          stderr: '',
        };
      }
      return createMockFfmpegRunner('00:00:26.00', alwaysMismatchedStderr)(cmd, args);
    });

    const resWhisper = await generateRepoVoiceover('wasooli', scriptUr, {
      mediaDir: dir,
      variantSubdir: 'ur',
      disableCache: true,
      captionAlign: 'silencedetect',
      whisperOptions: { pythonBin: 'python3', fasterWhisperModel: 'small' },
      geminiOptions: { apiKey: 'test-key', fetchFn: async () => makeGeminiAudioResponse(26.0) },
      runCommand: runnerWithWhisper,
    });
    expect(resWhisper.metadata.timingSource).toBe('whisper');
    expect(resWhisper.metadata.timingNote).toMatch(/mismatched after \d+ attempts.*faster-whisper/i);

    // Case B: Whisper unavailable -> keeps closest silencedetect anchoring and logs a clear warning
    const warnings: string[] = [];
    const runnerNoWhisper: CommandRunner = vi.fn(async (cmd, args) => {
      if (cmd === 'python3') {
        throw new Error('ModuleNotFoundError: No module named faster_whisper');
      }
      return createMockFfmpegRunner('00:00:26.00', alwaysMismatchedStderr)(cmd, args);
    });

    const resWarn = await generateRepoVoiceover('wasooli', scriptUr, {
      mediaDir: dir,
      variantSubdir: 'ur',
      disableCache: true,
      captionAlign: 'silencedetect',
      whisperOptions: { pythonBin: 'python3', fasterWhisperModel: 'small' },
      geminiOptions: { apiKey: 'test-key', fetchFn: async () => makeGeminiAudioResponse(26.0) },
      runCommand: runnerNoWhisper,
      onWarning: (w) => warnings.push(w),
    });
    expect(resWarn.metadata.timingSource).toBe('silencedetect');
    expect(
      warnings.some((w) => /silencedetect segment count mismatch.*Whisper aligner not available/i.test(w)),
    ).toBe(true);
  });
});
