import { access, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectBrief } from '../src/brief.js';
import { buildFallbackCopy } from '../src/copy.js';
import type { GitHubRepo } from '../src/github.js';
import {
  DEFAULT_LANG_PLAN,
  parseLangPlan,
  parseSecondWaveDelayHours,
  parseSecondWavePlatforms,
  resolveRunLanguagePlan,
} from '../src/lang-plan.js';
import {
  buildHostedMediaUrl,
  findPrunableMediaRepos,
  syncMediaTreeAndPrune,
} from '../src/media-host.js';
import {
  formatDraftsReadyMessage,
  formatVariantFallbackMessage,
} from '../src/notify.js';
import {
  ALL_PLATFORMS,
  type PlatformName,
  type PlatformPostPayload,
  type PlatformPublisher,
} from '../src/platforms/index.js';
import {
  runPrepare,
  runPublish,
} from '../src/run.js';
import { buildFallbackScript } from '../src/script.js';
import { applyLinkStrategy } from '../src/link-strategy.js';
import { finalizeFeedProject } from '../src/project-feed.js';
import { validateFeedProject } from './fixtures/project-feed/project-feed-schema.js';
import {
  formatVariantKey,
  getDueSecondWaveRepoEntries,
  getRetryableRepoEntries,
  isPlatformFormatSucceeded,
  isPlatformVariantSucceeded,
  loadState,
  mergePublishResultsIntoState,
  saveState,
  type PostedState,
} from '../src/state.js';
import {
  renderLanguageVariants,
  resolvePlatformCaptionForLang,
} from '../src/variants.js';
import {
  BlankFrameCaptureError,
  BUNDLED_URDU_FONT_FAMILY,
  BUNDLED_URDU_FONT_FILE,
  buildMainCompositionArgs,
  checkUrduAssSupport,
  DEFAULT_FONTS_DIR,
  generateAssCaptions,
  renderRepoVideos,
} from '../src/video.js';
import {
  estimateWordTimestamps,
  generateRepoVoiceover,
  createDefaultProviders,
  synthesizeVoiceover,
  TtsCallBudget,
  TtsUnavailableError,
  type CommandRunner,
  type TtsProvider,
} from '../src/voice.js';
import type { SkipRepoList } from '../src/skip-repos.js';

// These suites use the real "wasooli" repo as fixture data; opt out of the permanent skip list.
const NO_SKIP_REPOS: SkipRepoList = { names: new Set(), source: 'test fixture (none)' };

const tempDirs: string[] = [];

async function makeTempDir(prefix = 'sa-multilang-'): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

const SAMPLE_BRIEF: ProjectBrief = {
  oneLiner: 'Create PKR invoices in 60 seconds with Raast QR and WhatsApp reminders.',
  problem: 'Freelancers waste hours manually chasing unpaid PKR invoices across chats.',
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
    { type: 'behind-the-scenes', hook: 'Under the hood', angle: 'Repo layout.' },
    { type: 'tech-deep-dive', hook: 'Stack choices', angle: 'Supabase + Next.js.' },
    { type: 'lesson-learned', hook: 'Shipping lessons', angle: 'Scoping cleanly.' },
    { type: 'demo', hook: 'Quick demo', angle: 'Walkthrough.' },
  ],
  confidenceNote: 'Verified from repo metadata.',
};

function makeGitHubRepo(overrides: Partial<GitHubRepo> = {}): GitHubRepo {
  return {
    id: 701,
    name: 'wasooli',
    full_name: 'WebDesigner786/wasooli',
    html_url: 'https://github.com/WebDesigner786/wasooli',
    description: 'PKR invoicing app with Raast QR and WhatsApp reminders.',
    homepage: 'https://wasooli-gold.vercel.app',
    private: false,
    fork: false,
    archived: false,
    topics: ['typescript', 'nextjs'],
    language: 'TypeScript',
    default_branch: 'main',
    created_at: '2026-11-28T00:00:00Z',
    pushed_at: '2026-11-28T00:00:00Z',
    ...overrides,
  };
}

function makeMockGitHubFetch(repos: GitHubRepo[]): typeof fetch {
  return vi.fn<typeof fetch>(async (input) => {
    const url = String(input);
    if (url.includes('/users/WebDesigner786/repos')) {
      return new Response(JSON.stringify(repos), { status: 200 });
    }
    for (const repo of repos) {
      if (url.endsWith(`/repos/${repo.full_name}`)) {
        return new Response(JSON.stringify(repo), { status: 200 });
      }
      if (url.endsWith(`/repos/${repo.full_name}/readme`)) {
        return new Response(`# ${repo.name}\n\n${repo.description ?? ''}`, { status: 200 });
      }
      if (url.includes(`/repos/${repo.full_name}/git/trees/`)) {
        return new Response(JSON.stringify({ tree: [] }), { status: 200 });
      }
    }
    return new Response('Not Found', { status: 404 });
  });
}

function createMockVideoFfmpegRunner(
  options: {
    versionOutput?: string;
    onCall?: (args: readonly string[]) => void;
    failOnMatch?: string;
    /** When set, tools/align.py "hears" this text (the last TTS input), evenly over 26 s. */
    alignText?: { text: string };
    /** The next N aligner calls "hear" nothing (forces the sync-QA ladder). */
    alignFailures?: { remaining: number };
  } = {},
): CommandRunner {
  return vi.fn(async (_cmd, args) => {
    options.onCall?.(args);
    const joined = args.join(' ');
    if (String(args[0] ?? '').endsWith('align.py') && !options.alignText) {
      throw new Error('mock: caption aligner not available');
    }
    if (options.alignText && String(args[0] ?? '').endsWith('align.py')) {
      if (options.alignFailures && options.alignFailures.remaining > 0) {
        options.alignFailures.remaining -= 1;
        return { stdout: JSON.stringify({ words: [], frameMs: 10, energyDb: [] }), stderr: '' };
      }
      const tokens = options.alignText.text.split(/\s+/).filter(Boolean);
      const step = Math.floor(25_000 / Math.max(1, tokens.length));
      const words = tokens.map((word, i) => ({ word, startMs: 300 + i * step, endMs: 300 + i * step + step - 20 }));
      return { stdout: JSON.stringify({ engine: 'faster-whisper', model: 'small', runtimeMs: 1, words, frameMs: 10, energyDb: [] }), stderr: '' };
    }
    if (options.failOnMatch && joined.includes(options.failOnMatch)) {
      throw new Error(`mock ffmpeg failure on ${options.failOnMatch}`);
    }
    if (args.includes('-version')) {
      return {
        stdout:
          options.versionOutput ??
          'ffmpeg version 7.1\nconfiguration: --enable-libass --enable-libfribidi --enable-libharfbuzz',
        stderr: '',
      };
    }
    if (joined.includes('silencedetect=')) {
      return {
        stdout: '',
        stderr:
          'Duration: 00:00:26.00\n[silencedetect] silence_start: 0.0\n[silencedetect] silence_end: 0.40\n[silencedetect] silence_start: 25.40\n',
      };
    }
    if (args.includes('null')) {
      return {
        stdout: '',
        stderr:
          'Duration: 00:00:26.00\n{ "input_i": "-18.0", "input_tp": "-1.5", "input_lra": "6.0", "input_thresh": "-28.0", "target_offset": "0.1" }',
      };
    }
    const outPath = args[args.length - 1]!;
    await writeFile(outPath, Buffer.from('mock-media-bytes'));
    return { stdout: '', stderr: 'Duration: 00:00:34.00' };
  });
}

function makeMockTtsProvider(
  name: string,
  voice: string,
  opts: {
    fail?: boolean;
    failMessage?: string;
    onCall?: (req: { text: string }) => void;
    durationMs?: number;
  } = {},
): TtsProvider {
  return {
    name,
    supportsWordTimestamps: name === 'edge-tts',
    supportsRomanUrdu: false,
    isAvailable: async () => true,
    synthesize: vi.fn(async (req) => {
      opts.onCall?.(req);
      if (opts.fail) {
        throw new Error(opts.failMessage ?? `${name} synthetic failure`);
      }
      const durationMs = opts.durationMs ?? 26_000;
      return {
        audio: Buffer.from(`ID3-${name}-${req.language}-audio`),
        format: 'mp3' as const,
        provider: name,
        voice,
        language: req.language,
        durationMs,
        words:
          name === 'edge-tts'
            ? estimateWordTimestamps(req.text, durationMs)
            : [],
        timingSource: name === 'edge-tts' ? ('provider' as const) : ('estimated' as const),
      };
    }),
  };
}

describe('LANG_PLAN & second-wave staggering (src/lang-plan.ts)', () => {
  it('uses sane defaults, parses custom JSON plans, and appends alternate wave-2 language for SECOND_WAVE_PLATFORMS', () => {
    expect(parseLangPlan(undefined)).toEqual({
      linkedin: [...DEFAULT_LANG_PLAN.linkedin],
      facebook: [...DEFAULT_LANG_PLAN.facebook],
      instagram: [...DEFAULT_LANG_PLAN.instagram],
      x: [...DEFAULT_LANG_PLAN.x],
      youtube: [...DEFAULT_LANG_PLAN.youtube],
    });

    const custom = parseLangPlan(
      '{"linkedin":["en"],"facebook":["ur"],"instagram":["ur"]}',
      'facebook,instagram',
    );
    expect(custom.linkedin).toEqual(['en']);
    expect(custom.facebook).toEqual(['ur', 'en']);
    expect(custom.instagram).toEqual(['ur', 'en']);
    expect(parseSecondWaveDelayHours(undefined)).toBe(60);
    expect(parseSecondWaveDelayHours('12')).toBe(12);
    expect(parseSecondWavePlatforms('facebook, instagram')).toEqual(['facebook', 'instagram']);
    expect(() => parseLangPlan('{bad json')).toThrow(/Invalid LANG_PLAN JSON/);
    expect(() => parseLangPlan('{"tiktok":["en"]}')).toThrow(/Unknown platform/);
    expect(() => parseSecondWaveDelayHours('0')).toThrow(/Invalid SECOND_WAVE_DELAY_HOURS/);
  });

  it('never assigns two language variants to the same platform in the same run and queues wave 2', () => {
    const plan = parseLangPlan(
      '{"linkedin":["en"],"facebook":["ur","en"],"instagram":["ur","en"]}',
    );
    const resolved = resolveRunLanguagePlan({
      enabledPlatforms: ['linkedin', 'facebook', 'instagram'],
      langPlan: plan,
      secondWaveDelayHours: 24,
      nowIso: '2026-11-29T12:00:00.000Z',
      selectionReason: 'new-candidate',
      isVariantSucceeded: () => false,
    });

    // Exactly 1 assignment per enabled platform in Wave 1
    expect(resolved.activeAssignments.map((a) => `${a.platform}:${a.lang}`)).toEqual([
      'linkedin:en',
      'facebook:ur',
      'instagram:ur',
    ]);
    // Wave 2 queued for facebook:en and instagram:en at +24h
    expect(resolved.queuedWave2).toEqual([
      {
        platform: 'facebook',
        lang: 'en',
        wave: 2,
        notBefore: '2026-11-30T12:00:00.000Z',
        delayHours: 24,
      },
      {
        platform: 'instagram',
        lang: 'en',
        wave: 2,
        notBefore: '2026-11-30T12:00:00.000Z',
        delayHours: 24,
      },
    ]);
    expect(resolved.requiredLanguages).toEqual(['en', 'ur']);
  });
});

describe('Per-platform AND per-language state tracking + backwards compatibility (src/state.ts)', () => {
  it('treats legacy posted.json entries as original en variant without blocking ur', async () => {
    const dir = await makeTempDir();
    const statePath = path.join(dir, 'posted.json');

    const legacyState: PostedState = {
      '1475568599': {
        name: 'wasooli',
        announcedAt: '2026-11-28T16:34:37.428Z',
        platforms: {
          linkedin: 'ok',
          facebook: 'ok',
          instagram: 'ok',
        },
      },
    };
    await saveState(statePath, legacyState);
    const reloaded = await loadState(statePath);
    const rec = reloaded['1475568599'];

    // Legacy entries count as original 'en' variant -> never duplicate en, do NOT block ur
    expect(isPlatformVariantSucceeded(rec, 'linkedin', 'en')).toBe(true);
    expect(isPlatformVariantSucceeded(rec, 'facebook', 'en')).toBe(true);
    expect(isPlatformVariantSucceeded(rec, 'facebook', 'ur')).toBe(false);
    expect(isPlatformVariantSucceeded(rec, 'instagram', 'ur')).toBe(false);

    // Recording Urdu video success on facebook does not overwrite or lose English, and retries never duplicate either
    const withUr = mergePublishResultsIntoState(
      reloaded,
      1475568599,
      'wasooli',
      { facebook: 'ok', instagram: 'failed: transient' },
      '2026-11-29T12:00:00.000Z',
      {},
      {
        facebook: { [formatVariantKey('video', 'ur')]: 'ok' },
        instagram: { [formatVariantKey('video', 'ur')]: 'failed: transient' },
      },
      {
        enqueue: [
          {
            platform: 'facebook',
            lang: 'en',
            notBefore: '2026-11-30T12:00:00.000Z',
            queuedAt: '2026-11-29T12:00:00.000Z',
            wave: 2,
          },
        ],
      },
    );

    const updatedRec = withUr['1475568599'];
    expect(isPlatformVariantSucceeded(updatedRec, 'facebook', 'ur')).toBe(true);
    expect(isPlatformFormatSucceeded(updatedRec, 'facebook', 'video', 'ur')).toBe(true);
    expect(isPlatformVariantSucceeded(updatedRec, 'facebook', 'en')).toBe(false);

    // Retry detector picks up failed instagram:ur even though legacy platforms.instagram was 'ok'
    const retryable = getRetryableRepoEntries(withUr, ['facebook', 'instagram']);
    expect(retryable).toHaveLength(1);
    expect(retryable[0]!.failedVariants).toEqual([{ platform: 'instagram', lang: 'ur' }]);

    // Due second-wave detector respects notBefore timestamp strictly
    expect(getDueSecondWaveRepoEntries(withUr, ['facebook'], '2026-11-30T11:59:59.000Z')).toEqual([]);
    const due = getDueSecondWaveRepoEntries(withUr, ['facebook'], '2026-11-30T12:00:01.000Z');
    expect(due).toHaveLength(1);
    expect(due[0]!.dueItems[0]!.lang).toBe('en');
  });
});

describe('Bundled OFL Urdu font, RTL ASS shaping, and Roman-Urdu fallback (src/video.ts)', () => {
  it('bundles Noto Nastaliq Urdu + Inter OFL fonts, lists licenses in assets/LICENSES.md, and emits RTL ASS captions', async () => {
    const fontPath = path.resolve(DEFAULT_FONTS_DIR, BUNDLED_URDU_FONT_FILE);
    const oflPath = path.resolve(DEFAULT_FONTS_DIR, 'OFL-NotoNastaliqUrdu.txt');
    const licensesMd = await readFile(path.resolve('assets/LICENSES.md'), 'utf8');

    const fontStat = await stat(fontPath);
    expect(fontStat.size).toBeGreaterThan(100_000);
    await expect(access(oflPath)).resolves.toBeUndefined();
    expect(licensesMd).toContain(BUNDLED_URDU_FONT_FILE);
    expect(licensesMd).toContain('Inter-Bold.ttf');
    expect(licensesMd).toContain('SIL Open Font License 1.1');

    const ass = generateAssCaptions(
      [
        { word: 'میں', startMs: 0, endMs: 300 },
        { word: 'نے', startMs: 310, endMs: 550 },
        { word: 'Wasooli', startMs: 560, endMs: 1000 },
        { word: 'بنایا', startMs: 1010, endMs: 1500 },
      ],
      { orientation: 'vertical', rtl: true },
    );

    expect(ass).toContain(`Style: Caption,${BUNDLED_URDU_FONT_FAMILY},`);
    // Encoding = -1 for libass/FriBidi RTL paragraph direction
    expect(ass).toMatch(/Style: Caption,[^\n]+,-1\n/);
    // Unicode RLM + RLI ... PDI isolation and color-only highlight (no \r or \fscx)
    expect(ass).toContain('\u200F\u2067');
    expect(ass).toContain('\u2069');
    // Latin word drawn in Inter with its neighbouring spaces inside the Inter run, then back to Nastaliq
    expect(ass).toContain('نے{\\fnInter\\fs68} {\\c&H0045E6FF&}Wasooli{\\c&H00FFFFFF&}');
    const landscapeAss = generateAssCaptions(
      [
        { word: 'میں', startMs: 0, endMs: 300 },
        { word: 'Wasooli', startMs: 310, endMs: 700 },
        { word: 'بنایا', startMs: 710, endMs: 1000 },
      ],
      { orientation: 'landscape', rtl: true },
    );
    expect(landscapeAss).toContain('میں{\\fnInter\\fs60} {\\c&H0045E6FF&}Wasooli{\\c&H00FFFFFF&} {\\fnNoto Nastaliq Urdu\\fs95}بنایا');
    expect(ass).not.toContain('\\fscx108');

    // buildMainCompositionArgs passes fontsdir when provided
    const args = buildMainCompositionArgs({
      orientation: 'vertical',
      introImagePath: '/tmp/i.png',
      outroImagePath: '/tmp/o.png',
      primaryVideoPath: '/tmp/p.mp4',
      voiceoverPath: '/tmp/v.mp3',
      assSubtitlePath: '/tmp/c.ass',
      fontsDir: '/repo/assets/fonts',
      outputPath: '/tmp/out.mp4',
      totalDurationSec: 32,
    });
    const fc = args[args.indexOf('-filter_complex') + 1]!;
    expect(fc).toContain("ass=filename='/tmp/c.ass':fontsdir='/repo/assets/fonts'");
  });

  it('falls back cleanly to Roman Urdu burned-in captions when ffmpeg lacks libfribidi/libharfbuzz', async () => {
    const dir = await makeTempDir();
    const mediaDir = path.join(dir, 'media');
    const cardsDir = path.join(dir, 'cards');
    const voicePath = path.join(dir, 'voice.mp3');
    await writeFile(voicePath, Buffer.from('ID3-voice'));

    const scriptUr = buildFallbackScript({
      repoName: 'wasooli',
      homepageUrl: null,
      brief: SAMPLE_BRIEF,
      language: 'ur',
    });

    // 1. Unsupported ffmpeg build (missing fribidi/harfbuzz) -> checkUrduAssSupport returns false -> Roman Urdu fallback
    const noBidiRunner = createMockVideoFfmpegRunner({
      versionOutput: 'ffmpeg version 6.0\nconfiguration: --enable-libass',
    });
    const probe = await checkUrduAssSupport({ runCommand: noBidiRunner });
    expect(probe.supported).toBe(false);
    expect(probe.reason).toMatch(/libfribidi/i);

    const resFallback = await renderRepoVideos(
      {
        repoName: 'wasooli',
        homepageUrl: null,
        brief: SAMPLE_BRIEF,
        script: scriptUr,
        voiceoverPath: voicePath,
        durationMs: 32_000,
        words: estimateWordTimestamps(scriptUr.captionScript, 32_000),
        urduCaptionWords: estimateWordTimestamps(scriptUr.spokenScript, 32_000),
      },
      {
        mediaDir,
        variantSubdir: 'ur',
        cardsDir,
        skipCapture: true,
        runCommand: noBidiRunner,
      },
    );

    expect(resFallback.captionScriptMode).toBe('roman-ur-fallback');
    expect(resFallback.captionFallbackReason).toMatch(/libfribidi/i);
    const assFallback = await readFile(resFallback.verticalAssPath, 'utf8');
    expect(assFallback).toContain('Style: Caption,Inter,');
    expect(assFallback).not.toContain('\u2067');

    // 2. Supported ffmpeg build (libass + fribidi + harfbuzz) -> uses Urdu script RTL captions + bundled OFL font
    const bidiRunner = createMockVideoFfmpegRunner();
    const resUrdu = await renderRepoVideos(
      {
        repoName: 'wasooli',
        homepageUrl: null,
        brief: SAMPLE_BRIEF,
        script: scriptUr,
        voiceoverPath: voicePath,
        durationMs: 32_000,
        words: estimateWordTimestamps(scriptUr.captionScript, 32_000),
        urduCaptionWords: estimateWordTimestamps(scriptUr.spokenScript, 32_000),
      },
      {
        mediaDir,
        variantSubdir: 'ur',
        cardsDir,
        skipCapture: true,
        runCommand: bidiRunner,
      },
    );

    expect(resUrdu.captionScriptMode).toBe('urdu-script');
    const assUrdu = await readFile(resUrdu.verticalAssPath, 'utf8');
    expect(assUrdu).toContain(`Style: Caption,${BUNDLED_URDU_FONT_FAMILY},`);
    expect(assUrdu).toContain('\u200F\u2067');
  });
});

describe('Sequential multi-variant rendering, TTS cap, cache reuse & fallbacks (src/variants.ts)', () => {
  it('renders en and ur sequentially into media/<repo>/en/ and media/<repo>/ur/, reuses cache on rerun, and enforces TTS call cap', async () => {
    const dir = await makeTempDir();
    const mediaDir = path.join(dir, 'media');
    const cardsDir = path.join(dir, 'cards');
    const copy = buildFallbackCopy({
      name: 'wasooli',
      description: 'PKR invoicing',
      readme: 'Wasooli README',
      language: 'TypeScript',
      topics: ['nextjs'],
      homepageUrl: 'https://wasooli-gold.vercel.app',
      repoUrl: 'https://github.com/WebDesigner786/wasooli',
      brief: SAMPLE_BRIEF,
    });

    const events: string[] = [];
    const enEdge = makeMockTtsProvider('edge-tts', 'en-US-AndrewNeural', {
      onCall: () => events.push('tts:en'),
    });
    const urGemini = makeMockTtsProvider('gemini-tts', 'gemini-3.8-flash-tts:Charon', {
      onCall: () => events.push('tts:ur'),
    });

    const ffmpegRunner = createMockVideoFfmpegRunner({
      onCall: (args) => {
        const last = args[args.length - 1] ?? '';
        if (path.basename(last) === 'vertical.mp4') {
          events.push(last.includes(`${path.sep}en${path.sep}`) ? 'video:en' : 'video:ur');
        }
      },
    });

    const budget1 = new TtsCallBudget({ maxTotalCalls: 4, maxGeminiCalls: 1 });
    const run1 = await renderLanguageVariants(
      {
        repoName: 'wasooli',
        repoOwner: 'WebDesigner786',
        fullName: 'WebDesigner786/wasooli',
        repoUrl: 'https://github.com/WebDesigner786/wasooli',
        homepageUrl: null,
        primaryLink: 'https://wasooli-gold.vercel.app',
        brief: SAMPLE_BRIEF,
        copy,
        xResolvedText: 'Wasooli https://wasooli-gold.vercel.app',
        languages: ['en', 'ur'],
      },
      {
        mediaDir,
        cardsDir,
        // Isolate from the real committed brand/approved-scripts/wasooli pins
        approvedScriptsDir: path.join(dir, 'approved-scripts'),
        videoBaseUrl: 'https://webdesigner786.github.io/social-autopilot',
        skipCapture: true,
        noAi: true,
        forceTemplateVideo: true,
        ttsBudget: budget1,
        providersByLang: {
          en: [enEdge],
          ur: [urGemini],
        },
        runCommand: ffmpegRunner,
      },
    );

    // Strictly sequential order: en TTS + en video finishes BEFORE ur TTS + ur video starts
    expect(events).toEqual(['tts:en', 'video:en', 'tts:ur', 'video:ur']);
    expect(run1.ttsCallsUsed).toBe(2);
    expect(run1.geminiTtsCallsUsed).toBe(1);
    expect(run1.variants.en?.status).toBe('ready');
    expect(run1.variants.ur?.status).toBe('ready');
    expect(run1.variants.en?.videos?.vertical?.publicUrl).toBe(
      'https://webdesigner786.github.io/social-autopilot/media/wasooli/en/vertical.mp4',
    );
    expect(run1.variants.ur?.videos?.vertical?.publicUrl).toBe(
      'https://webdesigner786.github.io/social-autopilot/media/wasooli/ur/vertical.mp4',
    );
    expect(run1.variants.ur?.captionScriptMode).toBe('urdu-script');
    expect(run1.variants.en?.scriptSource).toBe('template');
    expect(run1.variants.ur?.scriptSource).toBe('template');

    const enVideoManifest = JSON.parse(
      await readFile(path.join(mediaDir, 'wasooli', 'en', 'video.json'), 'utf8'),
    ) as { scriptSource?: string };
    expect(enVideoManifest.scriptSource).toBe('template');

    // Verify self-contained files in media/wasooli/en/ and media/wasooli/ur/
    for (const lang of ['en', 'ur'] as const) {
      for (const file of [
        'voice.mp3',
        'voice.json',
        'captions.srt',
        'captions-vertical.ass',
        'captions-landscape.ass',
        'vertical.mp4',
        'landscape.mp4',
        'teaser-15s.mp4',
        'caption.txt',
        'caption.json',
        'video.json',
      ]) {
        await expect(access(path.join(mediaDir, 'wasooli', lang, file))).resolves.toBeUndefined();
      }
    }

    // Re-run reuses cached voiceovers -> 0 new TTS calls spent!
    const budget2 = new TtsCallBudget({ maxTotalCalls: 1, maxGeminiCalls: 1 });
    const run2 = await renderLanguageVariants(
      {
        repoName: 'wasooli',
        repoOwner: 'WebDesigner786',
        fullName: 'WebDesigner786/wasooli',
        repoUrl: 'https://github.com/WebDesigner786/wasooli',
        homepageUrl: null,
        primaryLink: 'https://wasooli-gold.vercel.app',
        brief: SAMPLE_BRIEF,
        copy,
        xResolvedText: 'Wasooli https://wasooli-gold.vercel.app',
        languages: ['en', 'ur'],
      },
      {
        mediaDir,
        cardsDir,
        // Isolate from the real committed brand/approved-scripts/wasooli pins
        approvedScriptsDir: path.join(dir, 'approved-scripts'),
        videoBaseUrl: 'https://webdesigner786.github.io/social-autopilot',
        skipCapture: true,
        noAi: true,
        forceTemplateVideo: true,
        ttsBudget: budget2,
        providersByLang: { en: [enEdge], ur: [urGemini] },
        runCommand: ffmpegRunner,
      },
    );
    expect(run2.ttsCallsUsed).toBe(0);
    expect(run2.variants.en?.voiceCacheHit).toBe(true);
    expect(run2.variants.ur?.voiceCacheHit).toBe(true);

    // Direct TtsCallBudget cap test on cache miss
    const tightDir = await makeTempDir();
    const tightBudget = new TtsCallBudget({ maxTotalCalls: 1, maxGeminiCalls: 1 });
    const enScript = buildFallbackScript({ repoName: 'wasooli', brief: SAMPLE_BRIEF, language: 'en' });
    const urScript = buildFallbackScript({ repoName: 'wasooli', brief: SAMPLE_BRIEF, language: 'ur' });
    await generateRepoVoiceover('wasooli', enScript, {
      mediaDir: tightDir,
      variantSubdir: 'en',
      ttsBudget: tightBudget,
      providers: [makeMockTtsProvider('edge-tts', 'en-US-AndrewNeural')],
      runCommand: ffmpegRunner,
    });
    expect(tightBudget.totalCalls).toBe(1);
    await expect(
      generateRepoVoiceover('wasooli', urScript, {
        mediaDir: tightDir,
        variantSubdir: 'ur',
        ttsBudget: tightBudget,
        providers: [makeMockTtsProvider('gemini-tts', 'gemini-3.8-flash-tts:Charon')],
        runCommand: ffmpegRunner,
      }),
    ).rejects.toThrow(/Per-run TTS call cap reached/i);
  });

  it('falls back to other language video when one variant fails, and to carousel when both fail, emitting alerts', async () => {
    const dir = await makeTempDir();
    const mediaDir = path.join(dir, 'media');
    const cardsDir = path.join(dir, 'cards');
    const copy = buildFallbackCopy({
      name: 'wasooli',
      description: 'PKR invoicing',
      readme: 'Wasooli README',
      language: 'TypeScript',
      topics: ['nextjs'],
      homepageUrl: null,
      repoUrl: 'https://github.com/WebDesigner786/wasooli',
      brief: SAMPLE_BRIEF,
    });

    // Case 1: en succeeds, ur fails -> ur falls back to en video + alert
    const alerts1: string[] = [];
    const res1 = await renderLanguageVariants(
      {
        repoName: 'wasooli',
        repoOwner: 'WebDesigner786',
        fullName: 'WebDesigner786/wasooli',
        repoUrl: 'https://github.com/WebDesigner786/wasooli',
        homepageUrl: null,
        primaryLink: 'https://github.com/WebDesigner786/wasooli',
        brief: SAMPLE_BRIEF,
        copy,
        xResolvedText: 'Wasooli https://github.com/WebDesigner786/wasooli',
        languages: ['en', 'ur'],
      },
      {
        mediaDir,
        cardsDir,
        videoBaseUrl: 'https://webdesigner786.github.io/social-autopilot',
        skipCapture: true,
        noAi: true,
        forceTemplateVideo: true,
        providersByLang: {
          en: [makeMockTtsProvider('edge-tts', 'en-US-AndrewNeural')],
          ur: [makeMockTtsProvider('gemini-tts', 'Charon', { fail: true })],
        },
        runCommand: createMockVideoFfmpegRunner(),
        onVariantFallback: (alert) => {
          alerts1.push(formatVariantFallbackMessage(alert));
        },
      },
    );

    expect(res1.variants.en?.status).toBe('ready');
    expect(res1.variants.ur?.status).toBe('fallback');
    expect(res1.variants.ur?.fallbackToLang).toBe('en');
    expect(res1.variants.ur?.videos?.vertical?.publicUrl).toContain('/en/vertical.mp4');
    expect(alerts1).toHaveLength(1);
    expect(alerts1[0]).toContain('using "en" video instead');

    // Case 2: both fail (time guard exceeded immediately) -> carousel fallback + alerts
    const dir2 = await makeTempDir();
    const alerts2: string[] = [];
    let fakeClock = 1_000_000;
    const res2 = await renderLanguageVariants(
      {
        repoName: 'wasooli',
        repoOwner: 'WebDesigner786',
        fullName: 'WebDesigner786/wasooli',
        repoUrl: 'https://github.com/WebDesigner786/wasooli',
        homepageUrl: null,
        primaryLink: 'https://github.com/WebDesigner786/wasooli',
        brief: SAMPLE_BRIEF,
        copy,
        xResolvedText: 'Wasooli https://github.com/WebDesigner786/wasooli',
        languages: ['en', 'ur'],
      },
      {
        mediaDir: path.join(dir2, 'media'),
        cardsDir: path.join(dir2, 'cards'),
        videoBaseUrl: 'https://webdesigner786.github.io/social-autopilot',
        skipCapture: true,
        noAi: true,
        maxTotalRenderMs: 1_000,
        nowFn: () => {
          fakeClock += 5_000;
          return fakeClock;
        },
        onVariantFallback: (alert) => {
          alerts2.push(formatVariantFallbackMessage(alert));
        },
      },
    );

    expect(res2.variants.en?.fallbackToCarousel).toBe(true);
    expect(res2.variants.ur?.fallbackToCarousel).toBe(true);
    expect(res2.variants.en?.videos).toBeUndefined();
    expect(alerts2).toHaveLength(2);
    expect(alerts2[0]).toContain('falling back to carousel/cards');
  });
});

describe('End-to-end prepare -> approve-once Telegram/summary -> Wave 1 & Wave 2 publish (src/run.ts)', () => {
  it('posts Wave 1 per LANG_PLAN, queues Wave 2 in posted.json, prevents same-run double-posting, and publishes Wave 2 after delay', async () => {
    const dir = await makeTempDir();
    const alignText = { text: '' };
    const statePath = path.join(dir, 'state', 'posted.json');
    const draftsPath = path.join(dir, 'drafts.json');
    const cardsDir = path.join(dir, 'cards');
    const mediaDir = path.join(dir, 'media');
    const summaryPath = path.join(dir, 'summary.md');

    await saveState(statePath, {
      '100': { name: 'old-repo', announcedAt: '2026-11-01T00:00:00.000Z' },
    });

    const repo = makeGitHubRepo();
    const fetchFn = makeMockGitHubFetch([repo]);

    const telegramMessages: string[] = [];
    const notifyFetchFn = vi.fn<typeof fetch>(async (_url, init) => {
      const parsed = JSON.parse(String(init?.body)) as { text: string };
      telegramMessages.push(parsed.text);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    const env: NodeJS.ProcessEnv = {
      ENABLE_LINKEDIN: 'true',
      ENABLE_FACEBOOK: 'true',
      ENABLE_INSTAGRAM: 'true',
      ENABLE_X: 'false',
      FORCE_TEMPLATE_VIDEO: 'true',
      LANG_PLAN: '{"linkedin":["en"],"facebook":["ur"],"instagram":["ur"]}',
      SECOND_WAVE_PLATFORMS: 'facebook,instagram',
      SECOND_WAVE_DELAY_HOURS: '24',
      TELEGRAM_BOT_TOKEN: '12345:AAFakeBotToken',
      TELEGRAM_CHAT_ID: '99999',
    };

    const wave1Time = '2026-11-29T12:00:00.000Z';

    // 1. Prepare Wave 1 (renders both en & ur sequentially with mocked providers & ffmpeg)
    const prep1 = await runPrepare({
      skipRepos: NO_SKIP_REPOS,
      username: 'WebDesigner786',
      statePath,
      draftsPath,
      cardsDir,
      mediaDir,
      briefsDir: path.join(dir, 'briefs'),
      cardsRepo: 'WebDesigner786/social-autopilot',
      cardsBranch: 'main',
      dryRun: false,
      renderVideos: true,
      skipCapture: true,
      nowIso: wave1Time,
      rng: () => 0,
      env,
      fetchFn,
      notifyFetchFn,
      providersByLang: {
        en: [makeMockTtsProvider('edge-tts', 'en-US-AndrewNeural')],
        ur: [makeMockTtsProvider('gemini-tts', 'gemini-3.8-flash-tts:Charon', { onCall: (req) => (alignText.text = req.text) })],
      },
      runCommand: createMockVideoFfmpegRunner({ alignText }),
      stepSummaryPath: summaryPath,
      logger: () => {},
    });

    expect(prep1.hasDraft).toBe(true);
    const summaryText = await readFile(summaryPath, 'utf8');
    expect(summaryText).toContain('Multi-Language Variants & Plan B Schedule');
    expect(summaryText).toContain('**EN**');
    expect(summaryText).toContain('**UR**');
    // 2026-11-29T12:00Z + 24h = 2026-11-30 17:00 PKT -> snaps into 19:00-21:30 Asia/Karachi window = 14:00Z
    expect(summaryText).toContain('2026-11-30T14:00:00.000Z');

    // Telegram drafts-ready message lists EVERY variant + target platforms + Wave-2 schedule time
    const draftsTelegram = telegramMessages.find((m) => m.includes('Drafts ready'));
    expect(draftsTelegram).toBeDefined();
    expect(draftsTelegram).toContain('Variants & Schedule:');
    expect(draftsTelegram).toContain('EN (ready');
    expect(draftsTelegram).toContain('UR (ready');
    // Decision 19: exact links per post + case-study state, and a feed document the portfolio accepts.
    expect(draftsTelegram).toContain('Links (exact, in caption order):');
    expect(draftsTelegram).toContain('Case study: https://www.m-abdullah.me/projects/wasooli - returns HTTP 200 now');
    expect(draftsTelegram).toContain('- instagram UR wave 1: no URL ("link in bio")');
    const feedDraft = prep1.drafts.items[0]!.feed!;
    const feedDoc = finalizeFeedProject(feedDraft, prep1.drafts.items[0]!.links!.slug, '2026-12-08T14:00:00Z');
    expect(validateFeedProject(JSON.parse(JSON.stringify(feedDoc)), 'wasooli').ok).toBe(true);
    expect(draftsTelegram).toContain('NOW -> linkedin');
    expect(draftsTelegram).toContain('NOW -> facebook, instagram');
    expect(draftsTelegram).toContain('after 2026-11-30T14:00:00.000Z');

    // Approval previews show the exact final caption per platform, linking the video, with the AI voiceover line
    expect(summaryText).toContain('Final Captions To Be Posted Now');
    expect(summaryText).toContain('**facebook** (UR) · format `video`');
    expect(summaryText).toContain('Voiceover: AI-generated (text-to-speech).');
    expect(summaryText).toMatch(/\[media\]\(https:\/\/[^)]+\/media\/[^)]+\/ur\/[^)]+\.mp4\)/);
    expect(draftsTelegram).toContain('Final captions (posted after approval):');
    expect(draftsTelegram).toMatch(/▶ instagram \(UR\) — video\nMedia: https:\/\/\S+\/ur\/vertical\.[0-9a-f]{12}\.mp4/);
    // Every hosted video/card URL in drafts.json is content-addressed (never a reusable fixed path)
    const draftsJson = await readFile(draftsPath, 'utf8');
    expect(draftsJson).not.toMatch(/\/media\/[^"]+\/(?:vertical|landscape)\.mp4"/);
    expect(draftsJson).toMatch(/\/media\/[^"]+\/ur\/vertical\.[0-9a-f]{12}\.mp4"/);

    // 2. Publish Wave 1 -> records formats[platform]["video:<lang>"] = "ok" and queues Wave 2
    const publishedPayloads: Array<{ platform: PlatformName; payload: PlatformPostPayload }> = [];
    const mockPlatforms: PlatformPublisher[] = ALL_PLATFORMS.map((base) => ({
      name: base.name,
      envFlag: base.envFlag,
      isEnabled: (e) => base.isEnabled(e),
      async publish(payload, opts) {
        publishedPayloads.push({ platform: base.name, payload });
        return {
          status: 'ok',
          dryRun: opts.dryRun,
          format: 'video',
          detail: 'mock published video',
          postUrl: `https://example.com/${base.name}/${publishedPayloads.length}`,
        };
      },
    }));

    const pub1 = await runPublish({
      skipRepos: NO_SKIP_REPOS,
      mediaReady: false,
      statePath,
      draftsPath,
      dryRun: false,
      nowIso: wave1Time,
      rng: () => 0,
      env,
      platforms: mockPlatforms,
      notifyFetchFn,
      logger: () => {},
    });

    expect(pub1.hasFailures).toBe(false);
    // Exactly 1 post per enabled platform in Wave 1 (never 2 languages on same platform in same run)
    expect(publishedPayloads.map((p) => p.platform)).toEqual(['linkedin', 'facebook', 'instagram']);

    const liPayload = publishedPayloads.find((p) => p.platform === 'linkedin')!.payload;
    const fbPayload = publishedPayloads.find((p) => p.platform === 'facebook')!.payload;
    const igPayload = publishedPayloads.find((p) => p.platform === 'instagram')!.payload;

    expect(liPayload.landscapeVideo?.publicUrl).toMatch(/\/media\/wasooli\/en\/landscape\.[0-9a-f]{12}\.mp4$/);
    expect(fbPayload.landscapeVideo?.publicUrl).toMatch(/\/media\/wasooli\/ur\/landscape\.[0-9a-f]{12}\.mp4$/);
    expect(igPayload.verticalVideo?.publicUrl).toMatch(/\/media\/wasooli\/ur\/vertical\.[0-9a-f]{12}\.mp4$/);
    // Localized captions: Facebook & Instagram receive Roman-Urdu text for 'ur', LinkedIn receives English for 'en'
    // Decision 19: each caption gets the link block of brand/link-strategy.json for its platform/language.
    const draft1 = prep1.drafts.items[0]!;
    const withLinks = (text: string, platform: 'linkedin' | 'facebook' | 'instagram', lang: 'en' | 'ur') =>
      applyLinkStrategy(text, { platform, wave: 1, lang, links: draft1.links! });
    expect(fbPayload.text).toBe(withLinks(draft1.copy.facebookRomanUrdu!, 'facebook', 'ur'));
    expect(igPayload.text).toBe(withLinks(draft1.copy.instagramRomanUrdu!, 'instagram', 'ur'));
    expect(liPayload.text).toBe(withLinks(draft1.copy.linkedin, 'linkedin', 'en'));
    expect(fbPayload.text.endsWith(
      'Live app: https://wasooli-gold.vercel.app\nCase study: https://www.m-abdullah.me/projects/wasooli?utm_source=facebook&utm_medium=social&utm_campaign=wasooli&utm_content=wave1-ur',
    )).toBe(true);
    expect(liPayload.text).toContain(
      'Case study: https://www.m-abdullah.me/projects/wasooli?utm_source=linkedin&utm_medium=social&utm_campaign=wasooli&utm_content=wave1-en\nTry it live: https://wasooli-gold.vercel.app',
    );
    expect(igPayload.text).not.toContain('https://');

    const stateAfterWave1 = await loadState(statePath);
    const rec1 = stateAfterWave1['701']!;
    expect(rec1.formats?.linkedin?.['video:en']).toBe('ok');
    expect(rec1.formats?.facebook?.['video:ur']).toBe('ok');
    expect(rec1.formats?.instagram?.['video:ur']).toBe('ok');
    expect(rec1.queue?.map((q) => `${q.platform}:${q.lang}@${q.notBefore}`)).toEqual([
      'facebook:en@2026-11-30T14:00:00.000Z',
      'instagram:en@2026-11-30T14:00:00.000Z',
    ]);

    // 3. Before Karachi window slot elapses: prepare does NOT trigger Wave 2 early
    const prepEarly = await runPrepare({
      skipRepos: NO_SKIP_REPOS,
      username: 'WebDesigner786',
      statePath,
      draftsPath,
      cardsDir,
      mediaDir,
      briefsDir: path.join(dir, 'briefs'),
      cardsRepo: 'WebDesigner786/social-autopilot',
      cardsBranch: 'main',
      dryRun: true,
      nowIso: '2026-11-30T13:00:00.000Z',
      env,
      fetchFn,
      notifyFetchFn,
      logger: () => {},
    });
    expect(prepEarly.hasDraft).toBe(false);

    // 4. After Karachi window slot elapses.
    const wave2Time = '2026-11-30T14:30:00.000Z';
    // G1: while state/queue.json holds the pending Wave-2 items, Announce leaves them to the queue
    // processor (no re-render, no second approval).
    const queueJsonPath = path.join(path.dirname(path.resolve(statePath)), 'queue.json');
    const queuedNow = JSON.parse(await readFile(queueJsonPath, 'utf8')) as { items: Array<{ status: string }> };
    expect(queuedNow.items.filter((i) => i.status === 'pending').length).toBeGreaterThan(0);
    const prepDeferred = await runPrepare({
      skipRepos: NO_SKIP_REPOS,
      username: 'WebDesigner786',
      statePath,
      draftsPath,
      cardsDir,
      mediaDir,
      briefsDir: path.join(dir, 'briefs'),
      cardsRepo: 'WebDesigner786/social-autopilot',
      cardsBranch: 'main',
      dryRun: true,
      nowIso: wave2Time,
      env,
      fetchFn,
      notifyFetchFn,
      logger: () => {},
    });
    expect(prepDeferred.hasDraft).toBe(false);

    // Legacy records without queue.json items are still picked up by Announce (`second-wave`)
    // for facebook:en & instagram:en.
    await rm(queueJsonPath, { force: true });
    const prep2 = await runPrepare({
      skipRepos: NO_SKIP_REPOS,
      username: 'WebDesigner786',
      statePath,
      draftsPath,
      cardsDir,
      mediaDir,
      briefsDir: path.join(dir, 'briefs'),
      cardsRepo: 'WebDesigner786/social-autopilot',
      cardsBranch: 'main',
      dryRun: false,
      nowIso: wave2Time,
      env,
      fetchFn,
      notifyFetchFn,
      logger: () => {},
    });
    expect(prep2.hasDraft).toBe(true);
    expect(prep2.drafts.items[0]?.selectionReason).toBe('second-wave');
    expect(
      prep2.drafts.items[0]?.languagePlan?.activeAssignments.map((a) => `${a.platform}:${a.lang}`),
    ).toEqual(['facebook:en', 'instagram:en']);

    publishedPayloads.length = 0;
    const pub2 = await runPublish({
      skipRepos: NO_SKIP_REPOS,
      mediaReady: false,
      statePath,
      draftsPath,
      dryRun: false,
      nowIso: wave2Time,
      env,
      platforms: mockPlatforms,
      notifyFetchFn,
      logger: () => {},
    });

    expect(pub2.hasFailures).toBe(false);
    // LinkedIn is NOT re-posted; Facebook & Instagram post English Wave 2!
    expect(publishedPayloads.map((p) => p.platform)).toEqual(['facebook', 'instagram']);
    expect(publishedPayloads[0]!.payload.text).toBe(
      applyLinkStrategy(prep2.drafts.items[0]!.copy.facebook, { platform: 'facebook', wave: 1, lang: 'en', links: prep2.drafts.items[0]!.links! }),
    );
    expect(publishedPayloads[0]!.payload.text).not.toContain('Check it out here');
    expect(publishedPayloads[0]!.payload.landscapeVideo?.publicUrl).toMatch(
      /\/media\/wasooli\/en\/landscape\.[0-9a-f]{12}\.mp4$/,
    );

    const stateAfterWave2 = await loadState(statePath);
    const rec2 = stateAfterWave2['701']!;
    expect(rec2.formats?.facebook?.['video:ur']).toBe('ok');
    expect(rec2.formats?.facebook?.['video:en']).toBe('ok');
    expect(rec2.formats?.instagram?.['video:ur']).toBe('ok');
    expect(rec2.formats?.instagram?.['video:en']).toBe('ok');
    expect(rec2.queue).toBeUndefined();

    // Re-running publish a third time duplicates NOTHING
    publishedPayloads.length = 0;
    const pub3 = await runPublish({
      skipRepos: NO_SKIP_REPOS,
      mediaReady: false,
      statePath,
      draftsPath,
      dryRun: false,
      nowIso: wave2Time,
      env,
      platforms: mockPlatforms,
      notifyFetchFn,
      logger: () => {},
    });
    expect(publishedPayloads).toHaveLength(0);
    expect(pub3.stateUpdated).toBe(false);
  });
});

describe('Nested variant gh-pages hosting, queue prune guard, caption helper & workflow wiring', () => {
  it('hosts media/<repo>/en/* and media/<repo>/ur/* on gh-pages, skips cache/compare, and protects queued repos from pruning', async () => {
    const dir = await makeTempDir();
    const mediaSrc = path.join(dir, 'src-media', 'wasooli');
    const targetTree = path.join(dir, 'pages');

    await mkdir(path.join(mediaSrc, 'en', 'cache'), { recursive: true });
    await mkdir(path.join(mediaSrc, 'ur'), { recursive: true });
    await mkdir(path.join(mediaSrc, 'compare'), { recursive: true });
    await writeFile(path.join(mediaSrc, 'en', 'vertical.mp4'), Buffer.from('en-mp4'));
    await writeFile(path.join(mediaSrc, 'en', 'voice-cache.json'), '{}');
    await writeFile(path.join(mediaSrc, 'en', 'cache', 'raw.mp3'), Buffer.from('raw'));
    await writeFile(path.join(mediaSrc, 'ur', 'vertical.mp4'), Buffer.from('ur-mp4'));
    await writeFile(path.join(mediaSrc, 'compare', 'sample.mp3'), Buffer.from('cmp'));

    expect(
      buildHostedMediaUrl(
        'https://webdesigner786.github.io/social-autopilot',
        'media',
        'wasooli',
        'ur/vertical.mp4',
      ),
    ).toBe('https://webdesigner786.github.io/social-autopilot/media/wasooli/ur/vertical.mp4');

    const stage = await syncMediaTreeAndPrune({
      targetDir: targetTree,
      repoName: 'wasooli',
      mediaSourceDir: path.join(dir, 'src-media'),
      publicBaseUrl: 'https://webdesigner786.github.io/social-autopilot',
    });

    expect(stage.copiedMedia.sort()).toEqual(['en/vertical.9ac847e42d5c.mp4', 'ur/vertical.7c283f112977.mp4']);
    expect(stage.hostedUrls.media['ur/vertical.7c283f112977.mp4']).toBe(
      'https://webdesigner786.github.io/social-autopilot/media/wasooli/ur/vertical.7c283f112977.mp4',
    );

    // Repos with pending Wave-2 queue items must NOT be pruned even if announced >30 days ago
    const stateWithQueue: PostedState = {
      '1': {
        name: 'old-queued',
        announcedAt: '2026-09-01T00:00:00.000Z',
        platforms: { facebook: 'ok' },
        queue: [
          {
            platform: 'facebook',
            lang: 'en',
            notBefore: '2026-12-01T00:00:00.000Z',
            queuedAt: '2026-09-01T00:00:00.000Z',
            wave: 2,
          },
        ],
      },
    };
    expect(
      findPrunableMediaRepos(stateWithQueue, ['old-queued'], {
        retentionDays: 30,
        nowMs: Date.parse('2026-11-29T12:00:00.000Z'),
      }),
    ).toEqual([]);
  });

  it('formats Telegram variant schedule preview and wires workflow variables under timeout-minutes: 20', async () => {
    const copy = buildFallbackCopy({
      name: 'wasooli',
      description: 'PKR invoicing',
      readme: 'Wasooli README',
      language: 'TypeScript',
      topics: ['nextjs'],
      homepageUrl: 'https://wasooli-gold.vercel.app',
      repoUrl: 'https://github.com/WebDesigner786/wasooli',
    });
    expect(
      resolvePlatformCaptionForLang(copy, 'X text', 'https://wasooli-gold.vercel.app', 'facebook', 'ur'),
    ).toBe(copy.facebookRomanUrdu);
    expect(
      resolvePlatformCaptionForLang(copy, 'X text', 'https://wasooli-gold.vercel.app', 'linkedin', 'en'),
    ).toBe(copy.linkedin);

    const msg = formatDraftsReadyMessage({
      repoFullName: 'WebDesigner786/wasooli',
      cardTitle: 'Wasooli',
      cardTagline: 'PKR invoicing',
      previewText: 'Preview',
      portraitUrl: 'https://example.com/p.jpg',
      landscapeUrl: 'https://example.com/l.jpg',
      dryRun: false,
      variantSchedule: [
        {
          lang: 'en',
          status: 'ready',
          captionMode: 'english',
          targetsNow: ['linkedin'],
          queuedLater: [{ platform: 'facebook', notBefore: '2026-11-30T12:00:00.000Z', wave: 2 }],
          videoUrl: 'https://example.com/media/wasooli/en/landscape.mp4',
        },
      ],
    });
    expect(msg).toContain('EN (ready [english]): NOW -> linkedin');
    expect(msg).toContain('QUEUED -> facebook (wave 2, after 2026-11-30T12:00:00.000Z)');

    const announceYml = await readFile(path.resolve('.github/workflows/announce.yml'), 'utf8');
    expect(announceYml).toContain('LANG_PLAN:');
    expect(announceYml).toContain('SECOND_WAVE_DELAY_HOURS:');
    expect(announceYml).toContain('SECOND_WAVE_PLATFORMS:');
    expect(announceYml).toContain('MAX_TTS_CALLS_PER_RUN:');
    expect(announceYml).toContain('MAX_GEMINI_TTS_CALLS_PER_RUN:');
    expect(announceYml).toContain('URDU_CAPTION_SCRIPT:');
    expect(announceYml).toContain('timeout-minutes: 20');

    const videoYml = await readFile(path.resolve('.github/workflows/video.yml'), 'utf8');
    expect(videoYml).toContain('- all');
    expect(videoYml).toContain('check_models:');
    expect(videoYml).toContain('npm run models:check');
    expect(videoYml).toContain('ffmpeg -hide_banner -buildconf');
    expect(videoYml).toContain('--enable-libass');
    expect(videoYml).toContain('--enable-libfribidi');
    expect(videoYml).toContain('--enable-libharfbuzz');
    expect(videoYml).toContain('npm run -s fonts:check -- --probe-ffmpeg');
    expect(videoYml).toContain('fontsdir=');
    expect(videoYml).toContain('MAX_TTS_CALLS_PER_RUN:');
    expect(videoYml).toContain("MAX_GEMINI_TTS_CALLS_PER_RUN: ${{ vars.MAX_GEMINI_TTS_CALLS_PER_RUN || '2' }}");
    expect(videoYml).toContain('BRAND_AVATAR_PATH:');
    expect(videoYml).toContain('URDU_CAPTION_SCRIPT:');
    expect(videoYml).toContain('timeout-minutes: 30');
    expect(videoYml).toContain('=== Stage Timings ===');
    expect(videoYml).toContain('npm run video:diagnose --');
    expect(videoYml).toContain('continue-on-error: true');
    expect(videoYml).toContain('DRY_RUN=false npm run video:preview --');
    expect(videoYml).toContain("DRY_RUN: 'false'");
    expect(videoYml).toContain('media/${{ inputs.repo }}/preview/*.jpg');
    expect(videoYml).toContain('media/${{ inputs.repo }}/preview/preview.json');
  });

  it('records scriptSource="template" in drafts.json, allows cards, blocks video render/publish without FORCE_TEMPLATE_VIDEO=true, and warns in summary + Telegram', async () => {
    const dir = await makeTempDir();
    const statePath = path.join(dir, 'state', 'posted.json');
    const draftsPath = path.join(dir, 'drafts.json');
    const cardsDir = path.join(dir, 'cards');
    const mediaDir = path.join(dir, 'media');
    const summaryPath = path.join(dir, 'summary.md');

    await saveState(statePath, {
      '100': { name: 'old-repo', announcedAt: '2026-11-01T00:00:00.000Z' },
    });

    const repo = makeGitHubRepo();
    const fetchFn = makeMockGitHubFetch([repo]);

    const telegramMessages: string[] = [];
    const notifyFetchFn = vi.fn<typeof fetch>(async (_url, init) => {
      const parsed = JSON.parse(String(init?.body)) as { text: string };
      telegramMessages.push(parsed.text);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    let ffmpegCalls = 0;
    const ffmpegRunner = createMockVideoFfmpegRunner({
      onCall: () => {
        ffmpegCalls += 1;
      },
    });

    const env: NodeJS.ProcessEnv = {
      ENABLE_LINKEDIN: 'true',
      ENABLE_FACEBOOK: 'true',
      ENABLE_INSTAGRAM: 'false',
      ENABLE_X: 'false',
      LANG_PLAN: '{"linkedin":["en"],"facebook":["ur"]}',
      SECOND_WAVE_PLATFORMS: 'none',
      TELEGRAM_BOT_TOKEN: '12345:AAFakeBotToken',
      TELEGRAM_CHAT_ID: '99999',
    };

    let enTtsCalls = 0;
    let urTtsCalls = 0;
    const baseEnProvider = makeMockTtsProvider('edge-tts', 'en-US-AndrewNeural');
    const baseUrProvider = makeMockTtsProvider('gemini-tts', 'Charon');

    const prep = await runPrepare({
      skipRepos: NO_SKIP_REPOS,
      username: 'WebDesigner786',
      statePath,
      draftsPath,
      cardsDir,
      mediaDir,
      approvedScriptsDir: path.join(dir, 'approved-scripts'),
      briefsDir: path.join(dir, 'briefs'),
      cardsRepo: 'WebDesigner786/social-autopilot',
      cardsBranch: 'main',
      dryRun: false,
      renderVideos: true,
      skipCapture: true,
      nowIso: '2026-11-30T10:00:00.000Z',
      env,
      fetchFn,
      notifyFetchFn,
      providersByLang: {
        en: [
          {
            ...baseEnProvider,
            async synthesize(req) {
              enTtsCalls += 1;
              return baseEnProvider.synthesize(req);
            },
          },
        ],
        ur: [
          {
            ...baseUrProvider,
            async synthesize(req) {
              urTtsCalls += 1;
              return baseUrProvider.synthesize(req);
            },
          },
        ],
      },
      runCommand: ffmpegRunner,
      stepSummaryPath: summaryPath,
      logger: () => {},
    });

    expect(prep.hasDraft).toBe(true);
    // Videos AND TTS must NOT be invoked when scriptSource is "template" and FORCE_TEMPLATE_VIDEO is unset
    expect(enTtsCalls).toBe(0);
    expect(urTtsCalls).toBe(0);
    expect(ffmpegCalls).toBe(0);

    const draftItem = prep.drafts.items[0]!;
    expect(draftItem.scriptSource).toBe('template');
    expect(draftItem.cards.portrait.filePath).toBeTruthy();
    expect(draftItem.videos).toBeUndefined();
    expect(draftItem.languagePlan?.variants.en?.scriptSource).toBe('template');
    expect(draftItem.languagePlan?.variants.en?.status).toBe('cards-only');
    expect(draftItem.languagePlan?.variants.en?.videos).toBeUndefined();

    const summaryText = await readFile(summaryPath, 'utf8');
    expect(summaryText).toContain('TEMPLATE FALLBACK');
    expect(summaryText).toContain('**Script Source:** `template`');

    const draftsTelegram = telegramMessages.find((m) => m.includes('Drafts ready'));
    expect(draftsTelegram).toBeDefined();
    expect(draftsTelegram).toContain('TEMPLATE FALLBACK');

    // Publishing must still allow cards, with zero video payloads attached
    const publishedPayloads: PlatformPostPayload[] = [];
    const mockPlatforms: PlatformPublisher[] = ALL_PLATFORMS.map((base) => ({
      name: base.name,
      envFlag: base.envFlag,
      isEnabled: (e) => base.isEnabled(e),
      async publish(payload, opts) {
        publishedPayloads.push(payload);
        return {
          status: 'ok',
          dryRun: opts.dryRun,
          format: 'image',
          detail: 'mock published card',
        };
      },
    }));

    const pub = await runPublish({
      skipRepos: NO_SKIP_REPOS,
      mediaReady: false,
      statePath,
      draftsPath,
      dryRun: false,
      env,
      platforms: mockPlatforms,
      notifyFetchFn,
      logger: () => {},
    });
    expect(pub.hasFailures).toBe(false);
    expect(publishedPayloads.length).toBeGreaterThanOrEqual(2);
    for (const p of publishedPayloads) {
      expect(p.verticalVideo).toBeUndefined();
      expect(p.landscapeVideo).toBeUndefined();
      expect(p.portraitImageUrl).toBeTruthy();
    }
  });
});

describe('TTS fallback rule: Gemini TTS fails -> skip video, post cards, alert (never Edge/Piper)', () => {
  it('createDefaultProviders(geminiOnly) returns Gemini only, for both languages', () => {
    expect(createDefaultProviders({ language: 'en', geminiOnly: true }).map((p) => p.name)).toEqual(['gemini-tts']);
    expect(createDefaultProviders({ language: 'ur', geminiOnly: true }).map((p) => p.name)).toEqual(['gemini-tts']);
    // local/dev default chain is unchanged
    expect(createDefaultProviders({ language: 'ur', providerMode: 'gemini-tts' }).map((p) => p.name)).toEqual([
      'gemini-tts',
      'edge-tts',
      'piper',
    ]);
  });

  it('synthesizeVoiceover throws TtsUnavailableError when every allowed provider fails', async () => {
    await expect(
      synthesizeVoiceover('hello world', {
        language: 'en',
        providers: [makeMockTtsProvider('gemini-tts', 'Charon', { fail: true })],
        retryAttempts: 0,
      }),
    ).rejects.toBeInstanceOf(TtsUnavailableError);
  });

  it('with geminiOnlyTts both variants fall back to cards, never another voice or the other video, and alert', async () => {
    const dir = await makeTempDir();
    const copy = buildFallbackCopy({
      name: 'autopilot-live-test',
      description: 'test',
      readme: 'README',
      language: 'HTML',
      topics: [],
      homepageUrl: null,
      repoUrl: 'https://github.com/WebDesigner786/autopilot-live-test',
      brief: SAMPLE_BRIEF,
    });
    const alerts: string[] = [];
    const res = await renderLanguageVariants(
      {
        repoName: 'autopilot-live-test',
        repoOwner: 'WebDesigner786',
        fullName: 'WebDesigner786/autopilot-live-test',
        repoUrl: 'https://github.com/WebDesigner786/autopilot-live-test',
        homepageUrl: null,
        primaryLink: 'https://github.com/WebDesigner786/autopilot-live-test',
        brief: SAMPLE_BRIEF,
        copy,
        xResolvedText: 'x',
        languages: ['en', 'ur'],
      },
      {
        mediaDir: path.join(dir, 'media'),
        cardsDir: path.join(dir, 'cards'),
        videoBaseUrl: 'https://webdesigner786.github.io/social-autopilot',
        skipCapture: true,
        noAi: true,
        forceTemplateVideo: true,
        geminiOnlyTts: true,
        providersByLang: {
          en: [
            makeMockTtsProvider('gemini-tts', 'Charon', {
              fail: true,
              failMessage:
                'Gemini TTS failed with HTTP 429: Rate limit exceeded (limit: 10 requests per day on Free Tier). Please retry in 20h10m19s or upgrade your tier.',
            }),
          ],
          ur: [makeMockTtsProvider('gemini-tts', 'Charon', { fail: true })],
        },
        runCommand: createMockVideoFfmpegRunner(),
        onVariantFallback: (alert) => {
          alerts.push(formatVariantFallbackMessage(alert));
        },
      },
    );
    // A 429 carries the reset time and the reject/re-dispatch advice to the alert; other failures do not.
    // (UR here stops at the per-run call cap, which is not a quota 429.)
    expect(res.variants.en?.ttsQuota?.daily).toBe(true);
    expect(res.variants.en?.ttsQuota?.resetAt).toBeDefined();
    expect(res.variants.ur?.ttsQuota).toBeUndefined();
    expect(alerts.find((a) => a.includes('(en)'))).toMatch(/Quota back in about 20h 1\dm .*reject this run at the approval gate, then re-dispatch Announce/s);
    expect(alerts.find((a) => a.includes('(ur)'))).not.toMatch(/re-dispatch/);
    for (const lang of ['en', 'ur'] as const) {
      expect(res.variants[lang]?.status).toBe('fallback');
      expect(res.variants[lang]?.fallbackToCarousel).toBe(true);
      expect(res.variants[lang]?.ttsUnavailable).toBe(true);
      expect(res.variants[lang]?.videos).toBeUndefined();
    }
    expect(alerts).toHaveLength(2);
    expect(alerts[0]).toContain('Video skipped: Gemini TTS unavailable');
    expect(alerts[0]).toContain('No fallback voice was used and no money was spent');
  });

  it('when only one language fails TTS, it posts cards instead of borrowing the other video', async () => {
    const dir = await makeTempDir();
    const copy = buildFallbackCopy({
      name: 'autopilot-live-test',
      description: 'test',
      readme: 'README',
      language: 'HTML',
      topics: [],
      homepageUrl: null,
      repoUrl: 'https://github.com/WebDesigner786/autopilot-live-test',
      brief: SAMPLE_BRIEF,
    });
    const res = await renderLanguageVariants(
      {
        repoName: 'autopilot-live-test',
        repoOwner: 'WebDesigner786',
        fullName: 'WebDesigner786/autopilot-live-test',
        repoUrl: 'https://github.com/WebDesigner786/autopilot-live-test',
        homepageUrl: null,
        primaryLink: 'https://github.com/WebDesigner786/autopilot-live-test',
        brief: SAMPLE_BRIEF,
        copy,
        xResolvedText: 'x',
        languages: ['en', 'ur'],
      },
      {
        mediaDir: path.join(dir, 'media'),
        cardsDir: path.join(dir, 'cards'),
        videoBaseUrl: 'https://webdesigner786.github.io/social-autopilot',
        skipCapture: true,
        noAi: true,
        forceTemplateVideo: true,
        geminiOnlyTts: true,
        providersByLang: {
          en: [makeMockTtsProvider('gemini-tts', 'Charon')],
          ur: [makeMockTtsProvider('gemini-tts', 'Charon', { fail: true })],
        },
        runCommand: createMockVideoFfmpegRunner(),
      },
    );
    expect(res.variants.en?.status).toBe('ready');
    expect(res.variants.ur?.fallbackToCarousel).toBe(true);
    expect(res.variants.ur?.fallbackToLang).toBeUndefined();
    expect(res.variants.ur?.videos).toBeUndefined();
  });
});

describe('G3: a failed shared live-site capture falls back to cards instead of failing prepare', () => {
  it('marks both variants as card fallbacks with alerts when the capture throws (blank frames)', async () => {
    const dir = await makeTempDir();
    const copy = buildFallbackCopy({
      name: 'autopilot-live-test',
      description: 'test',
      readme: 'README',
      language: 'HTML',
      topics: [],
      homepageUrl: 'https://autopilot-live-test.vercel.app',
      repoUrl: 'https://github.com/WebDesigner786/autopilot-live-test',
      brief: SAMPLE_BRIEF,
    });
    const alerts: string[] = [];
    const res = await renderLanguageVariants(
      {
        repoName: 'autopilot-live-test',
        repoOwner: 'WebDesigner786',
        fullName: 'WebDesigner786/autopilot-live-test',
        repoUrl: 'https://github.com/WebDesigner786/autopilot-live-test',
        homepageUrl: 'https://autopilot-live-test.vercel.app',
        primaryLink: 'https://autopilot-live-test.vercel.app',
        brief: SAMPLE_BRIEF,
        copy,
        xResolvedText: 'x',
        languages: ['en', 'ur'],
      },
      {
        mediaDir: path.join(dir, 'media'),
        cardsDir: path.join(dir, 'cards'),
        videoBaseUrl: 'https://webdesigner786.github.io/social-autopilot',
        noAi: true,
        forceTemplateVideo: true,
        geminiOnlyTts: true,
        providersByLang: {
          en: [makeMockTtsProvider('gemini-tts', 'Charon')],
          ur: [makeMockTtsProvider('gemini-tts', 'Charon')],
        },
        runCommand: createMockVideoFfmpegRunner(),
        // robots.txt allowed (404), then every capture attempt is rejected as blank frames, which
        // captureLiveSiteVideos rethrows (ordinary Playwright errors already fall back to Ken Burns).
        fetchFn: (async () => new Response('', { status: 404 })) as never,
        captureFn: (async () => {
          throw new BlankFrameCaptureError('all sampled frames blank after retries');
        }) as never,
        onVariantFallback: (alert) => {
          alerts.push(formatVariantFallbackMessage(alert));
        },
      },
    );
    for (const lang of ['en', 'ur'] as const) {
      expect(res.variants[lang]?.fallbackToCarousel).toBe(true);
      expect(res.variants[lang]?.videos).toBeUndefined();
      expect(res.variants[lang]?.error).toMatch(/Live site capture failed; video skipped, posting cards/);
    }
    expect(alerts).toHaveLength(2);
    expect(alerts[0]).toContain('falling back to carousel/cards');
  });
});

describe('caption sync-QA ladder (decision 18): re-align, one new voice take, then cards', () => {
  const baseInput = () => {
    const copy = buildFallbackCopy({
      name: 'autopilot-live-test',
      description: 'test',
      readme: 'README',
      language: 'HTML',
      topics: [],
      homepageUrl: null,
      repoUrl: 'https://github.com/WebDesigner786/autopilot-live-test',
      brief: SAMPLE_BRIEF,
    });
    return {
      repoName: 'autopilot-live-test',
      repoOwner: 'WebDesigner786',
      fullName: 'WebDesigner786/autopilot-live-test',
      repoUrl: 'https://github.com/WebDesigner786/autopilot-live-test',
      homepageUrl: null,
      primaryLink: 'https://github.com/WebDesigner786/autopilot-live-test',
      brief: SAMPLE_BRIEF,
      copy,
      xResolvedText: 'x',
      languages: ['en'] as Array<'en' | 'ur'>,
    };
  };

  it('full and sentence re-alignment fail, so ONE new voice take is made; it passes and the video is ready', async () => {
    const dir = await makeTempDir();
    const alignText = { text: '' };
    const alignFailures = { remaining: 2 };
    let ttsCalls = 0;
    const alignCalls: string[][] = [];
    const ttsBudget = new TtsCallBudget({ maxGeminiCalls: 1 });
    const res = await renderLanguageVariants(baseInput(), {
      mediaDir: path.join(dir, 'media'),
      cardsDir: path.join(dir, 'cards'),
      videoBaseUrl: 'https://webdesigner786.github.io/social-autopilot',
      skipCapture: true,
      noAi: true,
      forceTemplateVideo: true,
      geminiOnlyTts: true,
      captionAlign: 'aligner',
      ttsBudget,
      providersByLang: {
        en: [makeMockTtsProvider('gemini-tts', 'Charon', { onCall: (req) => { ttsCalls += 1; alignText.text = req.text; } })],
      },
      runCommand: createMockVideoFfmpegRunner({
        alignText,
        alignFailures,
        onCall: (args) => { if (String(args[0] ?? '').endsWith('align.py')) alignCalls.push([...args]); },
      }),
    });
    expect(res.variants.en?.status).toBe('ready');
    expect(ttsCalls).toBe(2); // the original take + exactly one new take
    expect(alignCalls).toHaveLength(3); // full, sentence-by-sentence (--clips), then the new take
    expect(alignCalls[1]).toContain('--clips');
    expect(ttsBudget.geminiCalls).toBe(2);
    expect(ttsBudget.grantSyncRetake('en')).toBe(false); // only one retake per language
  });

  it('when the new take also fails (or the aligner cannot run), the video is skipped, cards are posted and an alert is sent', async () => {
    for (const mode of ['out-of-sync', 'aligner-unavailable'] as const) {
      const dir = await makeTempDir();
      const alignText = { text: '' };
      let ttsCalls = 0;
      const alerts: string[] = [];
      const res = await renderLanguageVariants(baseInput(), {
        mediaDir: path.join(dir, 'media'),
        cardsDir: path.join(dir, 'cards'),
        videoBaseUrl: 'https://webdesigner786.github.io/social-autopilot',
        skipCapture: true,
        noAi: true,
        forceTemplateVideo: true,
        geminiOnlyTts: true,
        captionAlign: 'aligner',
        providersByLang: {
          en: [makeMockTtsProvider('gemini-tts', 'Charon', { onCall: (req) => { ttsCalls += 1; alignText.text = req.text; } })],
        },
        runCommand: createMockVideoFfmpegRunner(
          mode === 'out-of-sync' ? { alignText, alignFailures: { remaining: 99 } } : { failOnMatch: 'align.py' },
        ),
        onVariantFallback: (alert) => {
          alerts.push(formatVariantFallbackMessage(alert));
        },
      });
      const v = res.variants.en!;
      expect(v.status, mode).toBe('fallback');
      expect(v.fallbackToCarousel).toBe(true);
      expect(v.syncQaFailed).toBe(true);
      expect(v.videos).toBeUndefined();
      expect(ttsCalls, mode).toBe(mode === 'out-of-sync' ? 2 : 1); // no retake when the aligner cannot run
      expect(alerts).toHaveLength(1);
      expect(alerts[0]).toContain('Video skipped: captions out of sync (en)');
      expect(alerts[0]).toContain(mode === 'out-of-sync' ? 'one new voice take' : 'aligner (tools/align.py, faster-whisper) could not run');
      expect(alerts[0]).toContain('reject this run at the approval gate');
    }
  });
});
