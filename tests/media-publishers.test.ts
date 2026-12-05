import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildGitHubPagesBaseUrl,
  buildHostedMediaUrl,
  findPrunableMediaRepos,
  publishMediaToGhPages,
  resolveMediaPublicBaseUrl,
  syncMediaTreeAndPrune,
} from '../src/media-host.js';
import { publishToFacebook } from '../src/platforms/facebook.js';
import {
  INSTAGRAM_REEL_LIMITS,
  publishToInstagram,
  validateInstagramReelAsset,
} from '../src/platforms/instagram.js';
import { publishToLinkedIn } from '../src/platforms/linkedin.js';
import type {
  FormatFallbackEvent,
  PlatformPostPayload,
  PlatformPublisher,
} from '../src/platforms/types.js';
import {
  publishToYouTube,
  resolveYouTubePrivacyStatus,
  youtubePlatform,
} from '../src/platforms/youtube.js';
import { runPublish, type DraftsFile } from '../src/run.js';
import {
  isPlatformFormatSucceeded,
  isPlatformSucceeded,
  loadState,
  mergePublishResultsIntoState,
  saveState,
  type PostedState,
} from '../src/state.js';
import type { CommandRunner } from '../src/voice.js';
import type { SkipRepoList } from '../src/skip-repos.js';

// These suites use the real "wasooli" repo as fixture data; opt out of the permanent skip list.
const NO_SKIP_REPOS: SkipRepoList = { names: new Set(), source: 'test fixture (none)' };

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

const BASE_PAYLOAD: PlatformPostPayload = {
  repoId: 101,
  repoName: 'wasooli',
  fullName: 'WebDesigner786/wasooli',
  repoUrl: 'https://github.com/WebDesigner786/wasooli',
  liveUrl: 'https://wasooli-gold.vercel.app',
  primaryLink: 'https://wasooli-gold.vercel.app',
  text: 'I built Wasooli for PKR invoicing.\n\nLink in bio #TypeScript #NextJS #Supabase #WebDev #OpenSource',
  hashtags: ['#TypeScript', '#NextJS', '#Supabase', '#WebDev', '#OpenSource'],
  cardTitle: 'Wasooli',
  cardTagline: 'PKR invoicing with Raast QR and WhatsApp reminders.',
  portraitImagePath: '/tmp/cards/wasooli/portrait.jpg',
  portraitImageUrl: 'https://webdesigner786.github.io/social-autopilot/cards/wasooli/portrait.jpg',
  landscapeImagePath: '/tmp/cards/wasooli/landscape.jpg',
  landscapeImageUrl: 'https://webdesigner786.github.io/social-autopilot/cards/wasooli/landscape.jpg',
};

describe('GitHub Pages media hosting & auto-prune (src/media-host.ts)', () => {
  it('builds GitHub Pages URLs and supports custom MEDIA_PUBLIC_BASE_URL override', () => {
    expect(buildGitHubPagesBaseUrl('WebDesigner786/social-autopilot')).toBe(
      'https://webdesigner786.github.io/social-autopilot',
    );
    expect(buildGitHubPagesBaseUrl('WebDesigner786/webdesigner786.github.io')).toBe(
      'https://webdesigner786.github.io',
    );
    expect(
      resolveMediaPublicBaseUrl({
        env: { MEDIA_PUBLIC_BASE_URL: 'https://cdn.m-abdullah.me/' },
      }),
    ).toBe('https://cdn.m-abdullah.me');
    expect(
      buildHostedMediaUrl(
        'https://webdesigner786.github.io/social-autopilot',
        'media',
        'wasooli',
        'vertical.mp4',
      ),
    ).toBe('https://webdesigner786.github.io/social-autopilot/media/wasooli/vertical.mp4');
  });

  it('prunes only already-announced repos older than retentionDays with no pending failed platforms', () => {
    const nowMs = Date.parse('2026-11-29T12:00:00.000Z');
    const state: PostedState = {
      '1': {
        name: 'old-complete',
        announcedAt: '2026-10-01T00:00:00.000Z', // 59d old, all ok -> PRUNE
        platforms: { linkedin: 'ok', instagram: 'ok' },
      },
      '2': {
        name: 'old-failed',
        announcedAt: '2026-10-01T00:00:00.000Z', // 59d old, instagram failed -> KEEP
        platforms: { linkedin: 'ok', instagram: 'failed: timeout' },
      },
      '3': {
        name: 'recent-complete',
        announcedAt: '2026-11-20T00:00:00.000Z', // 9d old -> KEEP
        platforms: { linkedin: 'ok' },
      },
      '4': {
        name: 'active-repo',
        announcedAt: '2026-09-01T00:00:00.000Z', // explicitly kept -> KEEP
        platforms: { linkedin: 'ok' },
      },
    };

    const prunable = findPrunableMediaRepos(
      state,
      ['old-complete', 'old-failed', 'recent-complete', 'active-repo', 'unannounced-draft'],
      { retentionDays: 30, nowMs, keepSlugs: ['active-repo'] },
    );

    expect(prunable.map((p) => p.slug)).toEqual(['old-complete']);
    expect(prunable[0]!.ageDays).toBeGreaterThanOrEqual(59);
  });

  it('syncs cards + videos into gh-pages tree, writes .nojekyll, prunes stale repos, and runs git worktree publish', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'sa-ghpages-'));
    tempDirs.push(dir);
    const cardsSrc = path.join(dir, 'src-cards', 'wasooli');
    const mediaSrc = path.join(dir, 'src-media', 'wasooli');
    const targetTree = path.join(dir, 'pages-tree');
    await mkdir(cardsSrc, { recursive: true });
    await mkdir(mediaSrc, { recursive: true });
    await mkdir(path.join(targetTree, 'cards', 'old-repo'), { recursive: true });
    await mkdir(path.join(targetTree, 'media', 'old-repo'), { recursive: true });

    await writeFile(path.join(cardsSrc, 'portrait.jpg'), Buffer.from('jpg-bytes'));
    await writeFile(path.join(mediaSrc, 'vertical.mp4'), Buffer.from('mp4-bytes'));
    await writeFile(path.join(targetTree, 'cards', 'old-repo', 'portrait.jpg'), Buffer.from('old'));

    const state: PostedState = {
      '99': {
        name: 'old-repo',
        announcedAt: '2026-09-01T00:00:00.000Z',
        platforms: { instagram: 'ok' },
      },
    };

    const stage = await syncMediaTreeAndPrune({
      targetDir: targetTree,
      repoName: 'wasooli',
      cardsSourceDir: path.join(dir, 'src-cards'),
      mediaSourceDir: path.join(dir, 'src-media'),
      postedState: state,
      retentionDays: 30,
      nowMs: Date.parse('2026-11-29T12:00:00.000Z'),
      publicBaseUrl: 'https://webdesigner786.github.io/social-autopilot',
    });

    // Videos/images are published content-addressed: <stem>.<sha256[0:12]><ext>
    expect(stage.copiedCards).toEqual(['portrait.e3b1eab3adc6.jpg']);
    expect(stage.copiedMedia).toEqual(['vertical.225e2e71f696.mp4']);
    expect(stage.prunedRepos.map((r) => r.slug)).toEqual(['old-repo']);
    expect(stage.hostedUrls.media['vertical.225e2e71f696.mp4']).toBe(
      'https://webdesigner786.github.io/social-autopilot/media/wasooli/vertical.225e2e71f696.mp4',
    );
    await expect(access(path.join(targetTree, '.nojekyll'))).resolves.toBeUndefined();
    await expect(access(path.join(targetTree, 'cards', 'old-repo'))).rejects.toThrow();

    // Verify publishMediaToGhPages with mocked git runner (orphan creation path)
    const gitCalls: string[][] = [];
    const mockGit: CommandRunner = vi.fn(async (_cmd, args) => {
      gitCalls.push([...args]);
      if (args[0] === 'ls-remote') return { stdout: '', stderr: '' };
      if (args.includes('status')) return { stdout: 'A  cards/wasooli/portrait.jpg\n', stderr: '' };
      return { stdout: '', stderr: '' };
    });

    const pub = await publishMediaToGhPages({
      repoName: 'wasooli',
      cardsSourceDir: path.join(dir, 'src-cards'),
      mediaSourceDir: path.join(dir, 'src-media'),
      postedState: state,
      runCommand: mockGit,
      logger: () => {},
    });

    expect(pub.pushed).toBe(true);
    expect(gitCalls.some((c) => c.includes('--orphan') && c.includes('gh-pages'))).toBe(true);
    expect(gitCalls.some((c) => c.includes('push') && c.includes('HEAD:refs/heads/gh-pages'))).toBe(
      true,
    );
  });
});

describe('Instagram Reels, Carousel, and fallback (src/platforms/instagram.ts)', () => {
  const env: NodeJS.ProcessEnv = {
    ENABLE_INSTAGRAM: 'true',
    META_IG_USER_ID: '178414000001',
    META_PAGE_TOKEN: 'EAA_test_token',
    META_GRAPH_VERSION: 'v27.0',
  };

  it('publishes an Instagram Reel (media_type=REELS, video_url, poll until FINISHED, publish)', async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      // 1. Create REELS container
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'reel_c1' }), { status: 200 }))
      // 2. Poll IN_PROGRESS -> FINISHED
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 'reel_c1', status_code: 'IN_PROGRESS' }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 'reel_c1', status_code: 'FINISHED' }), { status: 200 }),
      )
      // 3. media_publish
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'ig_reel_99' }), { status: 200 }))
      // 4. permalink lookup
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ permalink: 'https://www.instagram.com/reel/abc123/' }), {
          status: 200,
        }),
      );

    const outcome = await publishToInstagram(
      {
        ...BASE_PAYLOAD,
        verticalVideo: {
          filePath: '/tmp/vertical.mp4',
          publicUrl: 'https://webdesigner786.github.io/social-autopilot/media/wasooli/vertical.mp4',
          durationSec: 36,
          bytes: 12_000_000,
        },
      },
      { env, dryRun: false, fetchFn, sleepFn: async () => {}, logger: () => {} },
    );

    expect(outcome.status).toBe('ok');
    if (outcome.status === 'ok') {
      expect(outcome.format).toBe('video');
      expect(outcome.postUrl).toBe('https://www.instagram.com/reel/abc123/');
    }

    const firstBody = String(fetchFn.mock.calls[0]?.[1]?.body);
    expect(firstBody).toContain('media_type=REELS');
    expect(firstBody).toContain('share_to_feed=true');
    expect(firstBody).toContain(
      encodeURIComponent('https://webdesigner786.github.io/social-autopilot/media/wasooli/vertical.mp4'),
    );
  });

  it('validates Reel length/size limits and falls back from Reel -> Carousel on Reel ERROR', async () => {
    expect(() =>
      validateInstagramReelAsset({
        filePath: '/tmp/v.mp4',
        publicUrl: 'https://example.com/v.mp4',
        durationSec: 120, // > 90s Reels tab max
      }),
    ).toThrow(/3-90s/i);
    expect(() =>
      validateInstagramReelAsset({
        filePath: '/tmp/v.mp4',
        publicUrl: 'https://example.com/v.mp4',
        durationSec: 30,
        bytes: INSTAGRAM_REEL_LIMITS.maxFileBytes + 1,
      }),
    ).toThrow(/300 MB/i);

    const fallbacks: FormatFallbackEvent[] = [];
    const fetchFn = vi
      .fn<typeof fetch>()
      // Reel container creation fails
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { message: 'Video codec rejected', code: 352 } }), {
          status: 400,
        }),
      )
      // Carousel child 1 create + poll
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'child_1' }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ status_code: 'FINISHED' }), { status: 200 }))
      // Carousel child 2 create + poll
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'child_2' }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ status_code: 'FINISHED' }), { status: 200 }))
      // Parent CAROUSEL create + poll
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'parent_car' }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ status_code: 'FINISHED' }), { status: 200 }))
      // Publish parent carousel + permalink
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'ig_car_77' }), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ permalink: 'https://www.instagram.com/p/car77/' }), {
          status: 200,
        }),
      );

    const outcome = await publishToInstagram(
      {
        ...BASE_PAYLOAD,
        verticalVideo: {
          filePath: '/tmp/vertical.mp4',
          publicUrl: 'https://webdesigner786.github.io/social-autopilot/media/wasooli/vertical.mp4',
          durationSec: 36,
        },
        carouselSlides: [
          {
            filePath: '/tmp/s1.jpg',
            publicUrl: 'https://webdesigner786.github.io/social-autopilot/cards/wasooli/carousel-1-problem.jpg',
          },
          {
            filePath: '/tmp/s2.jpg',
            publicUrl: 'https://webdesigner786.github.io/social-autopilot/cards/wasooli/carousel-2-solution.jpg',
          },
        ],
        onFallback: (evt) => {
          fallbacks.push(evt);
        },
      },
      { env, dryRun: false, fetchFn, sleepFn: async () => {}, logger: () => {} },
    );

    expect(outcome.status).toBe('ok');
    if (outcome.status === 'ok') {
      expect(outcome.format).toBe('carousel');
      expect(outcome.fallbackFrom?.format).toBe('video');
      expect(outcome.postUrl).toBe('https://www.instagram.com/p/car77/');
    }
    expect(fallbacks.length).toBe(1);
    expect(fallbacks[0]!.fromFormat).toBe('video');
    expect(fallbacks[0]!.toFormat).toBe('carousel');

    // Verify parent carousel creation body contains media_type=CAROUSEL & children=child_1,child_2
    const parentBody = String(fetchFn.mock.calls[5]?.[1]?.body);
    expect(parentBody).toContain('media_type=CAROUSEL');
    expect(parentBody).toContain('children=child_1%2Cchild_2');
  });
});

describe('Facebook Page Video (file_url) & photo fallback (src/platforms/facebook.ts)', () => {
  const env: NodeJS.ProcessEnv = {
    ENABLE_FACEBOOK: 'true',
    META_PAGE_ID: '123456789',
    META_PAGE_TOKEN: 'EAA_fb_token',
    META_GRAPH_VERSION: 'v27.0',
  };

  it('publishes a video post via graph-video.facebook.com using file_url', async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'fb_vid_55' }), { status: 200 }));

    const outcome = await publishToFacebook(
      {
        ...BASE_PAYLOAD,
        landscapeVideo: {
          filePath: '/tmp/landscape.mp4',
          publicUrl: 'https://webdesigner786.github.io/social-autopilot/media/wasooli/landscape.mp4',
        },
      },
      { env, dryRun: false, fetchFn, logger: () => {} },
    );

    expect(outcome.status).toBe('ok');
    if (outcome.status === 'ok') {
      expect(outcome.format).toBe('video');
      expect(outcome.postUrl).toBe('https://www.facebook.com/123456789/videos/fb_vid_55');
    }
    expect(String(fetchFn.mock.calls[0]?.[0])).toBe(
      'https://graph-video.facebook.com/v27.0/123456789/videos',
    );
    expect(String(fetchFn.mock.calls[0]?.[1]?.body)).toContain('file_url=');
    // AI voiceover disclosure is on by default for video posts
    expect(decodeURIComponent(String(fetchFn.mock.calls[0]?.[1]?.body)).replace(/\+/g, ' ')).toContain(
      'Voiceover: AI-generated (text-to-speech).',
    );
  });

  it('falls back to photo post when Facebook video ingestion fails', async () => {
    const fallbacks: FormatFallbackEvent[] = [];
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { message: 'Could not download file_url', code: 389 } }), {
          status: 400,
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 'photo_1', post_id: '123456789_999' }), { status: 200 }),
      );

    const outcome = await publishToFacebook(
      {
        ...BASE_PAYLOAD,
        landscapeVideo: {
          filePath: '/tmp/landscape.mp4',
          publicUrl: 'https://webdesigner786.github.io/social-autopilot/media/wasooli/landscape.mp4',
        },
        onFallback: (e) => {
          fallbacks.push(e);
        },
      },
      { env, dryRun: false, fetchFn, logger: () => {} },
    );

    expect(outcome.status).toBe('ok');
    if (outcome.status === 'ok') {
      expect(outcome.format).toBe('image');
      expect(outcome.fallbackFrom?.format).toBe('video');
    }
    expect(String(fetchFn.mock.calls[1]?.[0])).toBe('https://graph.facebook.com/v27.0/123456789/photos');
    expect(fallbacks.length).toBe(1);
    expect(fallbacks[0]!.toFormat).toBe('image');
    // The photo fallback has no voiceover, so it must not carry the disclosure line
    expect(String(fetchFn.mock.calls[1]?.[1]?.body)).not.toContain('Voiceover');
  });
});

describe('LinkedIn Native Video, Multi-Image, and fallback (src/platforms/linkedin.ts)', () => {
  const env: NodeJS.ProcessEnv = {
    ENABLE_LINKEDIN: 'true',
    LINKEDIN_ACCESS_TOKEN: 'li_test_tok',
    LINKEDIN_PERSON_URN: 'urn:li:person:abc123',
    LINKEDIN_API_VERSION: '202611',
  };

  it('uploads native video via chunked PUT + finalize + poll + /rest/posts', async () => {
    const fakeMp4 = Buffer.from('0123456789abcdefghij'); // 20 bytes split into 2 chunks of 10
    const fetchFn = vi
      .fn<typeof fetch>()
      // 1. initializeUpload
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            value: {
              video: 'urn:li:video:v123',
              uploadToken: 'tok_abc',
              uploadInstructions: [
                { uploadUrl: 'https://upload.linkedin.com/part1', firstByte: 0, lastByte: 9 },
                { uploadUrl: 'https://upload.linkedin.com/part2', firstByte: 10, lastByte: 19 },
              ],
            },
          }),
          { status: 200 },
        ),
      )
      // 2. PUT part 1 & part 2 returning ETags
      .mockResolvedValueOnce(new Response(null, { status: 200, headers: { etag: '"etag-1"' } }))
      .mockResolvedValueOnce(new Response(null, { status: 200, headers: { etag: '"etag-2"' } }))
      // 3. finalizeUpload
      .mockResolvedValueOnce(new Response(JSON.stringify({}), { status: 200 }))
      // 4. Poll PROCESSING -> AVAILABLE
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: 'PROCESSING' }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: 'AVAILABLE' }), { status: 200 }))
      // 5. POST /rest/posts
      .mockResolvedValueOnce(
        new Response(null, { status: 201, headers: { 'x-restli-id': 'urn:li:share:555' } }),
      );

    const outcome = await publishToLinkedIn(
      {
        ...BASE_PAYLOAD,
        landscapeVideo: {
          filePath: '/tmp/landscape.mp4',
          publicUrl: 'https://webdesigner786.github.io/social-autopilot/media/wasooli/landscape.mp4',
        },
      },
      {
        env,
        dryRun: false,
        fetchFn,
        readVideoFile: async () => fakeMp4,
        sleepFn: async () => {},
        logger: () => {},
      },
    );

    expect(outcome.status).toBe('ok');
    if (outcome.status === 'ok') {
      expect(outcome.format).toBe('video');
      expect(outcome.postUrl).toBe('https://www.linkedin.com/feed/update/urn%3Ali%3Ashare%3A555/');
    }

    const finalizeBody = JSON.parse(String(fetchFn.mock.calls[3]?.[1]?.body));
    expect(finalizeBody.finalizeUploadRequest.uploadedPartIds).toEqual(['"etag-1"', '"etag-2"']);
    const postBody = JSON.parse(String(fetchFn.mock.calls[6]?.[1]?.body));
    expect(postBody.content.media.id).toBe('urn:li:video:v123');
  });

  it('publishes multi-image posts and falls back to single image if video upload fails', async () => {
    const fallbacks: FormatFallbackEvent[] = [];
    const fetchFn = vi
      .fn<typeof fetch>()
      // Video init fails (500)
      .mockResolvedValueOnce(new Response(JSON.stringify({ message: 'Video backend busy' }), { status: 500 }))
      // Falls back to multiImage: slide 1 init + PUT, slide 2 init + PUT, then /rest/posts
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ value: { uploadUrl: 'https://upload.linkedin.com/img1', image: 'urn:li:image:1' } }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response(null, { status: 201 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ value: { uploadUrl: 'https://upload.linkedin.com/img2', image: 'urn:li:image:2' } }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response(null, { status: 201 }))
      .mockResolvedValueOnce(
        new Response(null, { status: 201, headers: { 'x-restli-id': 'urn:li:share:777' } }),
      );

    const outcome = await publishToLinkedIn(
      {
        ...BASE_PAYLOAD,
        landscapeVideo: {
          filePath: '/tmp/landscape.mp4',
          publicUrl: 'https://webdesigner786.github.io/social-autopilot/media/wasooli/landscape.mp4',
        },
        carouselSlides: [
          { filePath: '/tmp/s1.jpg', publicUrl: 'https://example.com/s1.jpg', altText: 'Slide 1' },
          { filePath: '/tmp/s2.jpg', publicUrl: 'https://example.com/s2.jpg', altText: 'Slide 2' },
        ],
        onFallback: (e) => {
          fallbacks.push(e);
        },
      },
      {
        env,
        dryRun: false,
        fetchFn,
        readVideoFile: async () => Buffer.from('mp4'),
        readImageFile: async () => Buffer.from('jpg'),
        logger: () => {},
      },
    );

    expect(outcome.status).toBe('ok');
    if (outcome.status === 'ok') {
      expect(outcome.format).toBe('carousel');
      expect(outcome.fallbackFrom?.format).toBe('video');
    }
    expect(fallbacks.length).toBe(1);
    const postBody = JSON.parse(String(fetchFn.mock.calls[5]?.[1]?.body));
    expect(postBody.content.multiImage.images).toEqual([
      { id: 'urn:li:image:1', altText: 'Slide 1' },
      { id: 'urn:li:image:2', altText: 'Slide 2' },
    ]);
  });
});

describe('Optional YouTube Shorts module (src/platforms/youtube.ts)', () => {
  it('is disabled by default and forces private privacyStatus when project is unaudited', async () => {
    expect(youtubePlatform.isEnabled({})).toBe(false);
    const skipped = await publishToYouTube(BASE_PAYLOAD, { dryRun: false, env: {} });
    expect(skipped.status).toBe('skipped');

    const unaudited = resolveYouTubePrivacyStatus({
      YOUTUBE_API_AUDITED: 'false',
      YOUTUBE_PRIVACY_STATUS: 'public',
    });
    expect(unaudited.privacyStatus).toBe('private');
    expect(unaudited.forcedPrivateByAuditGuard).toBe(true);

    const audited = resolveYouTubePrivacyStatus({
      YOUTUBE_API_AUDITED: 'true',
      YOUTUBE_PRIVACY_STATUS: 'public',
    });
    expect(audited.privacyStatus).toBe('public');
    expect(audited.forcedPrivateByAuditGuard).toBe(false);
  });

  it('refreshes OAuth token and uploads a YouTube Short via resumable upload', async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      // 1. OAuth token refresh
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ access_token: 'ya29_short_tok' }), { status: 200 }),
      )
      // 2. Resumable upload init
      .mockResolvedValueOnce(
        new Response(null, {
          status: 200,
          headers: { location: 'https://www.googleapis.com/upload/youtube/v3/videos?upload_id=xyz' },
        }),
      )
      // 3. Binary PUT
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ id: 'yt_short_88', status: { privacyStatus: 'private' } }),
          { status: 200 },
        ),
      );

    const outcome = await publishToYouTube(
      {
        ...BASE_PAYLOAD,
        verticalVideo: {
          filePath: '/tmp/vertical.mp4',
          publicUrl: 'https://webdesigner786.github.io/social-autopilot/media/wasooli/vertical.mp4',
          durationSec: 38,
        },
      },
      {
        env: {
          ENABLE_YOUTUBE: 'true',
          YOUTUBE_CLIENT_ID: 'cid',
          YOUTUBE_CLIENT_SECRET: 'csec',
          YOUTUBE_REFRESH_TOKEN: 'rtok',
          YOUTUBE_API_AUDITED: 'false',
          YOUTUBE_PRIVACY_STATUS: 'public',
        },
        dryRun: false,
        fetchFn,
        readVideoFile: async () => Buffer.from('mp4-bytes'),
        logger: () => {},
      },
    );

    expect(outcome.status).toBe('ok');
    if (outcome.status === 'ok') {
      expect(outcome.format).toBe('video');
      expect(outcome.postUrl).toBe('https://youtube.com/shorts/yt_short_88');
      expect(outcome.detail).toContain('privacy=private');
    }
    const initMeta = JSON.parse(String(fetchFn.mock.calls[1]?.[1]?.body));
    expect(initMeta.snippet.title).toContain('#Shorts');
    expect(initMeta.status.privacyStatus).toBe('private');
  });
});

describe('Per-platform & per-format state tracking + Telegram fallback notice (src/run.ts, src/state.ts)', () => {
  it('records per-format fallback status, sends Telegram fallback alert, and prevents double-posting on re-run', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'sa-fmt-state-'));
    tempDirs.push(dir);
    const statePath = path.join(dir, 'posted.json');
    const draftsPath = path.join(dir, 'drafts.json');

    await saveState(statePath, {});
    const drafts: DraftsFile = {
      version: 1,
      generatedAt: '2026-11-29T12:00:00.000Z',
      dryRun: false,
      forcedRepo: null,
      items: [
        {
          selectionReason: 'new-candidate',
          repo: {
            id: 505,
            name: 'wasooli',
            fullName: 'WebDesigner786/wasooli',
            htmlUrl: 'https://github.com/WebDesigner786/wasooli',
            description: 'PKR invoicing',
            liveUrl: 'https://wasooli-gold.vercel.app',
            primaryLink: 'https://wasooli-gold.vercel.app',
            language: 'TypeScript',
            topics: ['nextjs'],
          },
          copySource: 'fallback',
          copyModel: 'gemini-3.5-flash-lite',
          copy: {
            linkedin: 'LinkedIn copy',
            facebook: 'Facebook copy',
            instagram: 'Instagram copy',
            x: 'X copy {{LINK}}',
            hashtags: ['#TS', '#NextJS', '#WebDev', '#OSS', '#GH'],
            cardTitle: 'Wasooli',
            cardTagline: 'PKR invoicing app',
            techStack: ['TypeScript'],
          },
          xResolvedText: 'X copy https://wasooli-gold.vercel.app',
          cards: {
            usedLogo: false,
            logoPath: null,
            monogram: 'WA',
            written: true,
            portrait: {
              fileName: 'portrait.jpg',
              width: 1080,
              height: 1350,
              bytes: 12000,
              filePath: '/tmp/portrait.jpg',
              publicUrl: 'https://webdesigner786.github.io/social-autopilot/cards/wasooli/portrait.jpg',
            },
            landscape: {
              fileName: 'landscape.jpg',
              width: 1200,
              height: 630,
              bytes: 12000,
              filePath: '/tmp/landscape.jpg',
              publicUrl: 'https://webdesigner786.github.io/social-autopilot/cards/wasooli/landscape.jpg',
            },
          },
          alreadySucceededPlatforms: [],
        },
      ],
    };
    await writeFile(draftsPath, JSON.stringify(drafts, null, 2), 'utf8');

    const igPublisher: PlatformPublisher = {
      name: 'instagram',
      envFlag: 'ENABLE_INSTAGRAM',
      isEnabled: () => true,
      publish: vi.fn(async (payload) => {
        await payload.onFallback?.({
          platform: 'instagram',
          fromFormat: 'video',
          toFormat: 'carousel',
          reason: 'Reel container ERROR',
        });
        return {
          status: 'ok' as const,
          dryRun: false,
          format: 'carousel' as const,
          fallbackFrom: { format: 'video' as const, reason: 'Reel container ERROR' },
          detail: 'published carousel (ig_123)',
          postUrl: 'https://www.instagram.com/p/ig_123/',
        };
      }),
    };

    const telegramMessages: string[] = [];
    const notifyFetchFn = vi.fn<typeof fetch>(async (_url, init) => {
      const parsed = JSON.parse(String(init?.body)) as { text: string };
      telegramMessages.push(parsed.text);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    const env: NodeJS.ProcessEnv = {
      ENABLE_INSTAGRAM: 'true',
      TELEGRAM_BOT_TOKEN: '12345:AAFakeBot',
      TELEGRAM_CHAT_ID: '999',
    };

    // First publish -> falls back from video -> carousel, notifies Telegram, writes per-format state
    const run1 = await runPublish({
      skipRepos: NO_SKIP_REPOS,
      mediaReady: false,
      statePath,
      draftsPath,
      dryRun: false,
      env,
      platforms: [igPublisher],
      notifyFetchFn,
      logger: () => {},
    });

    expect(run1.stateUpdated).toBe(true);
    expect(telegramMessages.some((m) => m.includes('Format fallback on instagram'))).toBe(true);
    expect(telegramMessages.some((m) => m.includes('video failed -> published carousel'))).toBe(true);

    const saved = await loadState(statePath);
    const rec = saved['505'];
    expect(rec?.platforms?.instagram).toBe('ok');
    expect(rec?.formats?.instagram?.carousel).toBe('ok');
    expect(rec?.formats?.instagram?.video).toMatch(/failed: Reel container ERROR/);
    expect(isPlatformSucceeded(rec, 'instagram')).toBe(true);
    expect(isPlatformFormatSucceeded(rec, 'instagram', 'carousel')).toBe(true);
    expect(isPlatformFormatSucceeded(rec, 'instagram', 'video')).toBe(false);

    // Second publish -> idempotency skips Instagram so it is NEVER double-posted
    const run2 = await runPublish({
      skipRepos: NO_SKIP_REPOS,
      mediaReady: false,
      statePath,
      draftsPath,
      dryRun: false,
      env,
      platforms: [igPublisher],
      notifyFetchFn,
      logger: () => {},
    });
    expect(run2.reports[0]!.results[0]!.action).toBe('already-posted');
    expect(igPublisher.publish).toHaveBeenCalledTimes(1);

    // Direct state merge check: never overwrites an existing 'ok' format
    const merged = mergePublishResultsIntoState(
      saved,
      505,
      'wasooli',
      { instagram: 'failed: transient' },
      '2026-11-30T00:00:00.000Z',
      env,
      { instagram: { carousel: 'failed: transient' } },
    );
    expect(merged['505']?.platforms?.instagram).toBe('ok');
    expect(merged['505']?.formats?.instagram?.carousel).toBe('ok');
  });
});

describe('Platforms enabled at publish time but absent from the prepared language plan (run 47428625837)', () => {
  async function setup(initialState: Parameters<typeof saveState>[1]) {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'sa-not-planned-'));
    tempDirs.push(dir);
    const statePath = path.join(dir, 'posted.json');
    const draftsPath = path.join(dir, 'drafts.json');
    await saveState(statePath, initialState);
    const drafts: DraftsFile = {
      version: 1,
      generatedAt: '2026-12-04T21:28:12.965Z',
      dryRun: false,
      forcedRepo: 'autopilot-live-test',
      items: [
        {
          selectionReason: 'forced',
          repo: {
            id: 1483990471,
            name: 'autopilot-live-test',
            fullName: 'WebDesigner786/autopilot-live-test',
            htmlUrl: 'https://github.com/WebDesigner786/autopilot-live-test',
            description: 'Throwaway test repository',
            liveUrl: 'https://autopilot-live-test.vercel.app',
            primaryLink: 'https://autopilot-live-test.vercel.app',
            language: 'HTML',
            topics: [],
          },
          copySource: 'fallback',
          copyModel: 'gemini-3.5-flash-lite',
          copy: {
            linkedin: 'LinkedIn copy',
            facebook: 'Facebook copy',
            instagram: 'Instagram copy',
            x: 'X copy {{LINK}}',
            hashtags: ['#HTML', '#Vercel', '#WebDev', '#OSS', '#Testing'],
            cardTitle: 'Autopilot Live Test',
            cardTagline: 'Throwaway test repo',
            techStack: ['HTML'],
          },
          xResolvedText: 'X copy https://autopilot-live-test.vercel.app',
          cards: {
            usedLogo: false,
            logoPath: null,
            monogram: 'AL',
            written: true,
            portrait: {
              fileName: 'portrait.jpg',
              width: 1080,
              height: 1350,
              bytes: 12000,
              filePath: '/tmp/portrait.jpg',
              publicUrl: 'https://media.m-abdullah.me/cards/autopilot-live-test/portrait.jpg',
            },
            landscape: {
              fileName: 'landscape.jpg',
              width: 1200,
              height: 630,
              bytes: 12000,
              filePath: '/tmp/landscape.jpg',
              publicUrl: 'https://media.m-abdullah.me/cards/autopilot-live-test/landscape.jpg',
            },
          },
          // Prepared while only ENABLE_FACEBOOK was true: no linkedin assignment at all.
          languagePlan: {
            secondWaveDelayHours: 1,
            activeAssignments: [],
            queuedWave2: [],
            variants: {},
          },
          alreadySucceededPlatforms: [],
        },
      ],
    };
    await writeFile(draftsPath, JSON.stringify(drafts, null, 2), 'utf8');
    const liPublisher: PlatformPublisher = {
      name: 'linkedin',
      envFlag: 'ENABLE_LINKEDIN',
      isEnabled: () => true,
      publish: vi.fn(async () => ({ status: 'ok' as const, dryRun: false, detail: 'should not be called' })),
    };
    const run = () =>
      runPublish({
        skipRepos: NO_SKIP_REPOS,
        mediaReady: false,
        statePath,
        draftsPath,
        dryRun: false,
        env: { ENABLE_LINKEDIN: 'true' },
        platforms: [liPublisher],
        logger: () => {},
      });
    return { statePath, liPublisher, run };
  }

  it('reports "not-planned" (not "already-posted"), never publishes and never writes state', async () => {
    const { statePath, liPublisher, run } = await setup({});
    const result = await run();
    const row = result.reports[0]!.results.find((r) => r.platform === 'linkedin')!;
    expect(row.action).toBe('not-planned');
    expect(row.stateStatus).toBeUndefined();
    expect(row.detail).toMatch(/ENABLE_LINKEDIN was not enabled at prepare time/);
    expect(liPublisher.publish).not.toHaveBeenCalled();
    expect(result.stateUpdated).toBe(false);
    expect(await loadState(statePath)).toEqual({});
  });

  it('still reports "already-posted" when state really holds an ok record for the platform', async () => {
    const { liPublisher, run } = await setup({
      '1483990471': {
        name: 'autopilot-live-test',
        announcedAt: '2026-12-04T21:33:44.901Z',
        platforms: { linkedin: 'ok' },
      },
    });
    const result = await run();
    const row = result.reports[0]!.results.find((r) => r.platform === 'linkedin')!;
    expect(row.action).toBe('already-posted');
    expect(row.stateStatus).toBe('ok');
    expect(liPublisher.publish).not.toHaveBeenCalled();
  });
});
