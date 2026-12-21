import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectBrief } from '../src/brief.js';
import type { GitHubRepo } from '../src/github.js';
import { findPrunableMediaRepos } from '../src/media-host.js';
import { publishToInstagram } from '../src/platforms/instagram.js';
import {
  ALL_PLATFORMS,
  type PlatformName,
  type PlatformPostPayload,
  type PlatformPublisher,
} from '../src/platforms/index.js';
import {
  buildScheduledQueueItems,
  cancelQueueItems,
  createEmptyQueue,
  formatQueueStatusTable,
  loadQueue,
  MAX_QUEUE_ATTEMPTS,
  processQueue,
  saveQueue,
  type QueueItem,
} from '../src/queue.js';
import { runPrepare, runPublish } from '../src/run.js';
import {
  computeNextWindowSlotUtc,
  DEFAULT_POSTING_TIMEZONE,
  formatLocalDateTime,
  getLocalDateTimeParts,
  parseMaxPostsPerPlatformPerDay,
  parsePostingWindow,
  scheduleDueTimesWithDailyCap,
} from '../src/schedule.js';
import {
  buildDistinctSecondWaveCaption,
  computeCaptionSimilarity,
  enforceCaptionSimilarityGuard,
} from '../src/similarity.js';
import { loadState, saveState, type PostedState } from '../src/state.js';
import type { SkipRepoList } from '../src/skip-repos.js';

// These suites use the real "wasooli" repo as fixture data; opt out of the permanent skip list.
const NO_SKIP_REPOS: SkipRepoList = { names: new Set(), source: 'test fixture (none)' };

const tempDirs: string[] = [];

async function makeTempDir(prefix = 'sa-planb-'): Promise<string> {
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
  buildStory: 'Built with Next.js and Supabase at NUST SEECS.',
  keyNumbers: ['169 tracked files in the repository'],
  contentAngles: [
    { type: 'launch', hook: 'Launching Wasooli', angle: 'PKR invoicing built for freelancers.' },
    {
      type: 'behind-the-scenes',
      hook: 'How I wired Raast QR & Supabase reminders inside Wasooli',
      angle: 'Walking through the database schema and reminder scheduler.',
    },
    {
      type: 'tech-deep-dive',
      hook: 'Inside the Next.js + Supabase billing pipeline',
      angle: 'Zero-server invoice state transitions and PDF generation.',
    },
    { type: 'lesson-learned', hook: 'Shipping lessons', angle: 'Keep billing flows under 60s.' },
    { type: 'demo', hook: 'Quick 30s walkthrough', angle: 'Create an invoice live.' },
  ],
  confidenceNote: 'Verified from repo metadata.',
};

function makeQueueItem(overrides: Partial<QueueItem> = {}): QueueItem {
  return {
    id: 'wasooli-facebook-en-w2-abc123',
    repo: 'wasooli',
    repoId: 701,
    fullName: 'WebDesigner786/wasooli',
    platform: 'facebook',
    language: 'en',
    format: 'video',
    dueAt: '2026-12-02T14:05:00.000Z', // 19:05 PKT
    status: 'pending',
    attempts: 0,
    createdAt: '2026-11-29T14:00:00.000Z',
    wave: 2,
    wave1Language: 'ur',
    wave1PostUrl: 'https://www.facebook.com/123456/videos/987654321',
    wave1Caption: 'Maine abhi Wasooli share kiya hai PKR invoicing ke liye.',
    hook: 'How I wired Raast QR & Supabase reminders inside Wasooli',
    caption:
      'How I wired Raast QR & Supabase reminders inside Wasooli.\n\nInspect the full architecture and TypeScript modules on GitHub: https://wasooli-gold.vercel.app',
    coverImageUrl: 'https://webdesigner786.github.io/social-autopilot/cards/wasooli/carousel-2-solution.jpg',
    primaryLink: 'https://wasooli-gold.vercel.app',
    repoUrl: 'https://github.com/WebDesigner786/wasooli',
    liveUrl: 'https://wasooli-gold.vercel.app',
    cardTitle: 'Wasooli',
    cardTagline: 'PKR invoicing with Raast QR',
    hashtags: ['#TypeScript', '#NextJS', '#Supabase', '#WebDev', '#OpenSource'],
    portraitImageUrl: 'https://webdesigner786.github.io/social-autopilot/cards/wasooli/portrait.jpg',
    landscapeImageUrl: 'https://webdesigner786.github.io/social-autopilot/cards/wasooli/landscape.jpg',
    carouselSlideUrls: [
      'https://webdesigner786.github.io/social-autopilot/cards/wasooli/carousel-1-problem.jpg',
      'https://webdesigner786.github.io/social-autopilot/cards/wasooli/carousel-2-solution.jpg',
    ],
    landscapeVideoUrl: 'https://webdesigner786.github.io/social-autopilot/media/wasooli/en/landscape.mp4',
    verticalVideoUrl: 'https://webdesigner786.github.io/social-autopilot/media/wasooli/en/vertical.mp4',
    verticalVideoDurationSec: 36,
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

describe('Asia/Karachi DST-free posting window, jitter & cross-repo daily cap (src/schedule.ts)', () => {
  it('places due times inside 19:00-21:30 Asia/Karachi (UTC+5) in both winter and summer with bounded jitter', () => {
    const win = parsePostingWindow('19:00-21:30');
    expect(win.raw).toBe('19:00-21:30');
    expect(parseMaxPostsPerPlatformPerDay(undefined)).toBe(1);

    // 1. Before window (10:00 PKT = 05:00 UTC in December) -> same day 19:00 PKT + jitter
    const beforeWin = computeNextWindowSlotUtc({
      earliestIso: '2026-12-02T05:00:00.000Z',
      window: win,
      timeZone: DEFAULT_POSTING_TIMEZONE,
      rng: () => 0.5, // jitter = floor(0.5 * 16) = 8 min
    });
    expect(beforeWin.dueAt).toBe('2026-12-02T14:08:00.000Z'); // 19:08 PKT
    expect(formatLocalDateTime(beforeWin.dueAt, 'Asia/Karachi')).toBe('2026-12-02 19:08 PKT');

    // 2. Inside window (20:10 PKT = 15:10 UTC in July — DST-free UTC+5!) -> same day inside window
    const inWin = computeNextWindowSlotUtc({
      earliestIso: '2026-07-15T15:10:00.000Z',
      window: win,
      timeZone: DEFAULT_POSTING_TIMEZONE,
      rng: () => 0.25, // jitter = 4 min -> 20:14 PKT = 15:14 UTC
    });
    expect(inWin.dueAt).toBe('2026-07-15T15:14:00.000Z');
    const summerParts = getLocalDateTimeParts(Date.parse(inWin.dueAt), 'Asia/Karachi');
    expect(summerParts.hour).toBe(20);
    expect(summerParts.minute).toBe(14);

    // 3. After window (22:00 PKT = 17:00 UTC) -> rolls to NEXT Karachi calendar day 19:00+jitter
    const afterWin = computeNextWindowSlotUtc({
      earliestIso: '2026-12-02T17:00:00.000Z',
      window: win,
      timeZone: DEFAULT_POSTING_TIMEZONE,
      rng: () => 0, // 0 min jitter -> 19:00 PKT = 14:00 UTC next day
    });
    expect(afterWin.dueAt).toBe('2026-12-03T14:00:00.000Z');
    expect(afterWin.localDateKey).toBe('2026-12-03');
  });

  it('enforces MAX_POSTS_PER_PLATFORM_PER_DAY=1 across ALL repos, sliding newer items to subsequent days oldest-first', () => {
    const win = parsePostingWindow('19:00-21:30');
    const scheduled = scheduleDueTimesWithDailyCap(
      [
        // Newer repo submitted first in array, older repo submitted second -> older MUST win the earlier day!
        {
          repo: 'repo-new',
          platform: 'instagram' as PlatformName,
          earliestIso: '2026-12-02T10:00:00.000Z',
          createdAt: '2026-11-30T10:00:00.000Z',
        },
        {
          repo: 'repo-old',
          platform: 'instagram' as PlatformName,
          earliestIso: '2026-12-02T10:00:00.000Z',
          createdAt: '2026-11-29T10:00:00.000Z',
        },
        // Different platform on the same day is independent
        {
          repo: 'repo-new',
          platform: 'linkedin' as PlatformName,
          earliestIso: '2026-12-02T10:00:00.000Z',
          createdAt: '2026-11-30T10:00:00.000Z',
        },
      ],
      [
        // Existing repo already occupying 2026-12-02 on instagram!
        { platform: 'instagram', dueAt: '2026-12-02T14:05:00.000Z' },
      ],
      {
        window: win,
        timeZone: 'Asia/Karachi',
        maxPostsPerPlatformPerDay: 1,
        rng: () => 0,
      },
    );

    const oldIg = scheduled.find((s) => s.repo === 'repo-old' && s.platform === 'instagram')!;
    const newIg = scheduled.find((s) => s.repo === 'repo-new' && s.platform === 'instagram')!;
    const newLi = scheduled.find((s) => s.repo === 'repo-new' && s.platform === 'linkedin')!;

    // 2026-12-02 already occupied on instagram -> repo-old gets 12-03, repo-new slides to 12-04!
    expect(oldIg.localDateKey).toBe('2026-12-03');
    expect(oldIg.slidDays).toBe(1);
    expect(newIg.localDateKey).toBe('2026-12-04');
    expect(newIg.slidDays).toBe(2);
    // LinkedIn has no post on 12-02 -> stays on 12-02
    expect(newLi.localDateKey).toBe('2026-12-02');
    expect(newLi.slidDays).toBe(0);
  });
});

describe('Anti-duplicate caption similarity guard & distinct Reels cover (src/similarity.ts, src/platforms/instagram.ts)', () => {
  it('blocks high-overlap captions after regenerating once, and accepts distinct regenerated captions', async () => {
    const wave1 = 'I built Wasooli to generate PKR invoices in 60 seconds with Raast QR and WhatsApp reminders.';
    const nearCopy = 'I built Wasooli to generate PKR invoices in 60 seconds with Raast QR and WhatsApp reminders!';
    const sim = computeCaptionSimilarity(wave1, nearCopy);
    expect(sim.isTooSimilar).toBe(true);
    expect(sim.score).toBeGreaterThanOrEqual(0.9);

    // 1. Regenerate once produces a distinct angle -> allowed!
    const distinctWave2 = buildDistinctSecondWaveCaption(
      {
        repoName: 'wasooli',
        cardTitle: 'Wasooli',
        cardTagline: 'PKR invoicing',
        primaryLink: 'https://wasooli-gold.vercel.app',
        platform: 'linkedin',
        language: 'en',
        hashtags: ['#TypeScript', '#NextJS', '#Supabase', '#WebDev', '#OpenSource'],
        brief: SAMPLE_BRIEF,
      },
      1,
    );
    const recovered = await enforceCaptionSimilarityGuard({
      wave1Caption: wave1,
      candidateCaption: nearCopy,
      regenerateOnce: () => distinctWave2,
    });
    expect(recovered.allowed).toBe(true);
    expect(recovered.regenerated).toBe(true);
    expect(recovered.finalSimilarity.isTooSimilar).toBe(false);

    // 2. Regenerate once STILL overlaps -> blocked!
    const blocked = await enforceCaptionSimilarityGuard({
      wave1Caption: wave1,
      candidateCaption: nearCopy,
      regenerateOnce: () => ({ caption: nearCopy }),
    });
    expect(blocked.allowed).toBe(false);
    expect(blocked.regenerated).toBe(true);
    expect(blocked.blockReason).toMatch(/similarity remained above threshold/i);
  });

  it('passes distinct cover_url to Instagram Reels container when coverImageUrl is provided', async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'reel_1' }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ status_code: 'FINISHED' }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'ig_pub_1' }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ permalink: 'https://instagram.com/reel/1/' }), { status: 200 }));

    const outcome = await publishToInstagram(
      {
        repoId: 701,
        repoName: 'wasooli',
        fullName: 'WebDesigner786/wasooli',
        repoUrl: 'https://github.com/WebDesigner786/wasooli',
        liveUrl: 'https://wasooli-gold.vercel.app',
        primaryLink: 'https://wasooli-gold.vercel.app',
        text: 'Walkthrough of Wasooli. Link in bio #TypeScript #NextJS #Supabase #WebDev #OpenSource',
        hashtags: ['#TypeScript', '#NextJS', '#Supabase', '#WebDev', '#OpenSource'],
        cardTitle: 'Wasooli',
        cardTagline: 'PKR invoicing',
        portraitImagePath: '/tmp/p.jpg',
        portraitImageUrl: 'https://webdesigner786.github.io/social-autopilot/cards/wasooli/portrait.jpg',
        landscapeImagePath: '/tmp/l.jpg',
        landscapeImageUrl: 'https://webdesigner786.github.io/social-autopilot/cards/wasooli/landscape.jpg',
        coverImageUrl: 'https://webdesigner786.github.io/social-autopilot/cards/wasooli/carousel-2-solution.jpg',
        verticalVideo: {
          filePath: '/tmp/v.mp4',
          publicUrl: 'https://webdesigner786.github.io/social-autopilot/media/wasooli/en/vertical.mp4',
          durationSec: 35,
        },
      },
      {
        dryRun: false,
        env: {
          ENABLE_INSTAGRAM: 'true',
          META_IG_USER_ID: '178414000001',
          META_PAGE_TOKEN: 'EAA_tok',
        },
        fetchFn,
        sleepFn: async () => {},
        logger: () => {},
      },
    );

    expect(outcome.status).toBe('ok');
    const body = String(fetchFn.mock.calls[0]?.[1]?.body);
    expect(body).toContain('media_type=REELS');
    expect(body).toContain(
      `cover_url=${encodeURIComponent('https://webdesigner786.github.io/social-autopilot/cards/wasooli/carousel-2-solution.jpg')}`,
    );
  });
});

describe('Queue processing: retries/backoff, idempotency, cancel, skip-on-failure/deleted, pre-alert, media/token verification (src/queue.ts)', () => {
  it('sends 1h pre-post Telegram alert once, cancels by id or repo, and respects AUTOPILOT_ENABLED kill switch', async () => {
    const dir = await makeTempDir();
    const statePath = path.join(dir, 'posted.json');
    const queuePath = path.join(dir, 'queue.json');
    await saveState(statePath, {
      '701': {
        name: 'wasooli',
        announcedAt: '2026-11-29T14:00:00.000Z',
        platforms: { facebook: 'ok' },
        formats: { facebook: { 'video:ur': 'ok' } },
      },
    });
    const item = makeQueueItem({ dueAt: '2026-12-02T14:05:00.000Z' });
    await saveQueue(queuePath, { version: 1, items: [item] });

    const telegrams: string[] = [];
    const notifyFetchFn = vi.fn<typeof fetch>(async (_u, init) => {
      telegrams.push((JSON.parse(String(init?.body)) as { text: string }).text);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    const env: NodeJS.ProcessEnv = {
      AUTOPILOT_ENABLED: 'false',
      ENABLE_FACEBOOK: 'true',
      TELEGRAM_BOT_TOKEN: '12345:AAFake',
      TELEGRAM_CHAT_ID: '999',
    };

    // 1. Kill switch OFF -> exits cleanly with 0 alerts and 0 posts
    const blocked = await processQueue({
      skipRepos: NO_SKIP_REPOS,
      queuePath,
      statePath,
      dryRun: false,
      nowIso: '2026-12-02T13:05:00.000Z',
      requireAutopilotEnabled: true,
      env,
      notifyFetchFn,
      logger: () => {},
    });
    expect(blocked.killSwitchBlocked).toBe(true);
    expect(telegrams).toHaveLength(0);

    // 2. Kill switch ON, 60 min before dueAt -> sends pre-alert ONCE with cancel_queue_item instructions
    env.AUTOPILOT_ENABLED = 'true';
    const pre1 = await processQueue({
      skipRepos: NO_SKIP_REPOS,
      queuePath,
      statePath,
      dryRun: false,
      nowIso: '2026-12-02T13:05:00.000Z',
      requireAutopilotEnabled: true,
      env,
      notifyFetchFn,
      logger: () => {},
    });
    expect(pre1.preAlertsSent).toEqual([item.id]);
    expect(telegrams[0]).toContain('Upcoming queued post');
    expect(telegrams[0]).toContain('cancel_queue_item');
    expect(telegrams[0]).toContain(item.id);
    expect(telegrams[0]).toContain('2026-12-02 19:05 PKT');

    // Second run 30 min later does NOT duplicate the pre-alert
    const pre2 = await processQueue({
      skipRepos: NO_SKIP_REPOS,
      queuePath,
      statePath,
      dryRun: false,
      nowIso: '2026-12-02T13:35:00.000Z',
      requireAutopilotEnabled: true,
      env,
      notifyFetchFn,
      logger: () => {},
    });
    expect(pre2.preAlertsSent).toEqual([]);

    // 3. Cancel by id marks it cancelled so it will never publish
    const cancelled = await cancelQueueItems({
      queuePath,
      id: item.id,
      env,
      notifyFetchFn,
      logger: () => {},
    });
    expect(cancelled.cancelledIds).toEqual([item.id]);
    const loadedAfterCancel = await loadQueue(queuePath);
    expect(loadedAfterCancel.items[0]!.status).toBe('cancelled');

    // 4. Cancel by repo cancels all pending items for that repo
    const item2 = makeQueueItem({ id: 'wasooli-instagram-en-w2-zzz', platform: 'instagram' });
    await saveQueue(queuePath, { version: 1, items: [loadedAfterCancel.items[0]!, item2] });
    const cancelledByRepo = await cancelQueueItems({
      queuePath,
      repo: 'wasooli',
      env,
      notifyFetchFn,
      logger: () => {},
    });
    expect(cancelledByRepo.cancelledIds).toEqual(['wasooli-instagram-en-w2-zzz']);
  });

  it('retries failures up to 3 times with backoff, then marks permanently failed; never double-posts idempotent items', async () => {
    const dir = await makeTempDir();
    const statePath = path.join(dir, 'posted.json');
    const queuePath = path.join(dir, 'queue.json');
    await saveState(statePath, {
      '701': {
        name: 'wasooli',
        announcedAt: '2026-11-29T14:00:00.000Z',
        platforms: { facebook: 'ok', linkedin: 'ok' },
        formats: {
          facebook: { 'video:ur': 'ok' },
          linkedin: { 'video:en': 'ok', 'video:ur': 'ok' }, // already posted!
        },
      },
    });

    const failingItem = makeQueueItem({
      id: 'fb-retry-1',
      platform: 'facebook',
      language: 'en',
      dueAt: '2026-12-02T14:00:00.000Z',
    });
    const alreadyDoneItem = makeQueueItem({
      id: 'li-already-done',
      platform: 'linkedin',
      language: 'ur',
      wave1Language: 'en',
      dueAt: '2026-12-02T14:00:00.000Z',
    });
    await saveQueue(queuePath, { version: 1, items: [failingItem, alreadyDoneItem] });

    const env: NodeJS.ProcessEnv = {
      AUTOPILOT_ENABLED: 'true',
      ENABLE_FACEBOOK: 'true',
      ENABLE_LINKEDIN: 'true',
      META_PAGE_ID: '123',
      META_PAGE_TOKEN: 'tok',
      LINKEDIN_ACCESS_TOKEN: 'li_tok',
      LINKEDIN_PERSON_URN: 'urn:li:person:1',
    };

    const okMediaFetch = vi.fn<typeof fetch>(
      async (url) =>
        new Response(null, {
          status: 200,
          headers: { 'content-type': String(url).endsWith('.mp4') ? 'video/mp4' : 'image/jpeg' },
        }),
    );
    let fbCalls = 0;
    let liCalls = 0;
    const mockPlatforms: PlatformPublisher[] = [
      {
        name: 'facebook',
        envFlag: 'ENABLE_FACEBOOK',
        isEnabled: () => true,
        async publish() {
          fbCalls += 1;
          throw new Error('HTTP 503 temporary outage');
        },
      },
      {
        name: 'linkedin',
        envFlag: 'ENABLE_LINKEDIN',
        isEnabled: () => true,
        async publish() {
          liCalls += 1;
          return { status: 'ok', dryRun: false, format: 'video', detail: 'ok' };
        },
      },
    ];

    // Attempt 1 -> li skipped as already-posted (0 calls!); fb fails -> retry scheduled (+30m)
    const r1 = await processQueue({
      skipRepos: NO_SKIP_REPOS,
      queuePath,
      statePath,
      dryRun: false,
      nowIso: '2026-12-02T14:05:00.000Z',
      env,
      platforms: mockPlatforms,
      fetchFn: okMediaFetch,
      checkWave1Exists: async () => ({ exists: true }),
      logger: () => {},
    });
    expect(liCalls).toBe(0);
    expect(fbCalls).toBe(1);
    expect(r1.executions.find((e) => e.id === 'li-already-done')?.action).toBe('already-posted');
    expect(r1.executions.find((e) => e.id === 'fb-retry-1')?.action).toBe('retry-scheduled');

    // Too early (10m later, inside 30m backoff) -> does NOT retry yet
    const rTooEarly = await processQueue({
      skipRepos: NO_SKIP_REPOS,
      queuePath,
      statePath,
      dryRun: false,
      nowIso: '2026-12-02T14:15:00.000Z',
      env,
      platforms: mockPlatforms,
      fetchFn: okMediaFetch,
      checkWave1Exists: async () => ({ exists: true }),
      logger: () => {},
    });
    expect(fbCalls).toBe(1);
    expect(rTooEarly.executions).toHaveLength(0);

    // Attempt 2 (40m later) -> fails -> retry scheduled (+120m)
    await processQueue({
      skipRepos: NO_SKIP_REPOS,
      queuePath,
      statePath,
      dryRun: false,
      nowIso: '2026-12-02T14:45:00.000Z',
      env,
      platforms: mockPlatforms,
      fetchFn: okMediaFetch,
      checkWave1Exists: async () => ({ exists: true }),
      logger: () => {},
    });
    expect(fbCalls).toBe(2);

    // Attempt 3 (3 hours later) -> permanently marked 'failed' (attempts = 3)
    const r3 = await processQueue({
      skipRepos: NO_SKIP_REPOS,
      queuePath,
      statePath,
      dryRun: false,
      nowIso: '2026-12-02T17:00:00.000Z',
      env,
      platforms: mockPlatforms,
      fetchFn: okMediaFetch,
      checkWave1Exists: async () => ({ exists: true }),
      logger: () => {},
    });
    expect(fbCalls).toBe(3);
    expect(r3.executions[0]!.action).toBe('failed');
    const finalQueue = await loadQueue(queuePath);
    const fbFinal = finalQueue.items.find((i) => i.id === 'fb-retry-1')!;
    expect(fbFinal.status).toBe('failed');
    expect(fbFinal.attempts).toBe(MAX_QUEUE_ATTEMPTS);
  });

  it('auto-skips when Wave-1 failed or was deleted, blocks duplicate captions, and falls back when video URL is 404', async () => {
    const dir = await makeTempDir();
    const statePath = path.join(dir, 'posted.json');
    const queuePath = path.join(dir, 'queue.json');
    await saveState(statePath, {
      '701': {
        name: 'wasooli',
        announcedAt: '2026-11-29T14:00:00.000Z',
        platforms: { facebook: 'failed: timeout', instagram: 'ok', linkedin: 'ok' },
        formats: {
          facebook: { 'video:ur': 'failed: timeout' },
          instagram: { 'video:ur': 'ok' },
          linkedin: { 'video:en': 'ok' },
        },
      },
    });

    const wave1FailedItem = makeQueueItem({
      id: 'skip-w1-failed',
      platform: 'facebook',
      language: 'en',
      wave1Language: 'ur',
      createdAt: '2026-12-01T00:00:00.000Z',
      dueAt: '2026-12-02T14:00:00.000Z',
    });
    const wave1DeletedItem = makeQueueItem({
      id: 'skip-w1-deleted',
      platform: 'instagram',
      language: 'en',
      wave1Language: 'ur',
      createdAt: '2026-12-01T00:01:00.000Z',
      dueAt: '2026-12-02T14:00:00.000Z',
    });
    const dupCaptionItem = makeQueueItem({
      id: 'skip-dup-caption',
      platform: 'linkedin',
      language: 'ur',
      wave1Language: 'en',
      wave1Caption: 'Exact same caption text describing Wasooli PKR invoices and reminders.',
      caption: 'Exact same caption text describing Wasooli PKR invoices and reminders.',
      createdAt: '2026-12-01T00:02:00.000Z',
      dueAt: '2026-12-02T14:00:00.000Z',
    });
    await saveQueue(queuePath, {
      version: 1,
      items: [wave1FailedItem, wave1DeletedItem, dupCaptionItem],
    });

    const telegrams: string[] = [];
    const notifyFetchFn = vi.fn<typeof fetch>(async (_u, init) => {
      telegrams.push((JSON.parse(String(init?.body)) as { text: string }).text);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    const env: NodeJS.ProcessEnv = {
      AUTOPILOT_ENABLED: 'true',
      ENABLE_FACEBOOK: 'true',
      ENABLE_INSTAGRAM: 'true',
      ENABLE_LINKEDIN: 'true',
      META_PAGE_ID: '123',
      META_IG_USER_ID: '456',
      META_PAGE_TOKEN: 'tok',
      LINKEDIN_ACCESS_TOKEN: 'li_tok',
      LINKEDIN_PERSON_URN: 'urn:li:person:1',
      TELEGRAM_BOT_TOKEN: '12345:AAFake',
      TELEGRAM_CHAT_ID: '999',
    };

    const res = await processQueue({
      skipRepos: NO_SKIP_REPOS,
      queuePath,
      statePath,
      dryRun: false,
      nowIso: '2026-12-02T14:10:00.000Z',
      env,
      notifyFetchFn,
      checkWave1Exists: async (it) =>
        it.id === 'skip-w1-deleted' ? { exists: false, reason: 'HTTP 404 (deleted)' } : { exists: true },
      regenerateCaption: async (it) => ({ caption: it.caption! }), // Still duplicate -> MUST block!
      logger: () => {},
    });

    expect(res.executions.map((e) => `${e.id}:${e.action}`)).toEqual([
      'skip-w1-failed:skipped',
      'skip-w1-deleted:skipped',
      'skip-dup-caption:skipped',
    ]);
    expect(telegrams.some((m) => m.includes('wave1-failed'))).toBe(true);
    expect(telegrams.some((m) => m.includes('wave1-deleted'))).toBe(true);
    expect(telegrams.some((m) => m.includes('Blocked duplicate second-wave caption'))).toBe(true);

    // Media 404 fallback test: missing video -> strips video -> publishes carousel/image + sends Telegram alert
    const video404Item = makeQueueItem({
      id: 'ig-video-404',
      platform: 'instagram',
      language: 'en',
      wave1Language: 'ur',
      dueAt: '2026-12-02T14:00:00.000Z',
    });
    await saveQueue(queuePath, { version: 1, items: [video404Item] });
    const receivedPayloads: PlatformPostPayload[] = [];
    const igMock: PlatformPublisher = {
      name: 'instagram',
      envFlag: 'ENABLE_INSTAGRAM',
      isEnabled: () => true,
      async publish(payload) {
        receivedPayloads.push(payload);
        return { status: 'ok', dryRun: false, format: 'carousel', detail: 'published carousel' };
      },
    };
    const mediaFetch = vi.fn<typeof fetch>(async (url) => {
      if (String(url).endsWith('.mp4')) return new Response('Not Found', { status: 404 });
      return new Response(null, { status: 200, headers: { 'content-type': 'image/jpeg' } });
    });

    telegrams.length = 0;
    const resFallback = await processQueue({
      skipRepos: NO_SKIP_REPOS,
      queuePath,
      statePath,
      dryRun: false,
      nowIso: '2026-12-02T14:10:00.000Z',
      env,
      platforms: [igMock],
      fetchFn: mediaFetch,
      notifyFetchFn,
      checkWave1Exists: async () => ({ exists: true }),
      logger: () => {},
    });

    expect(resFallback.executions[0]!.action).toBe('posted');
    expect(receivedPayloads[0]!.verticalVideo).toBeUndefined();
    expect(receivedPayloads[0]!.preferredFormat).toBe('carousel');
    expect(telegrams.some((m) => m.includes('Video URL unreachable') && m.includes('falling back to carousel'))).toBe(
      true,
    );
  });

  it('protects queued repo media from auto-pruning before dueAt + safetyMarginDays', () => {
    const state: PostedState = {
      '701': {
        name: 'wasooli',
        announcedAt: '2026-10-01T00:00:00.000Z', // >30d ago
        platforms: { facebook: 'ok' },
      },
    };
    const queueItems = [
      makeQueueItem({ repo: 'wasooli', status: 'done', dueAt: '2026-11-28T14:00:00.000Z' }),
    ];

    // 2 days after dueAt (< 7d safety margin) -> NOT prunable
    expect(
      findPrunableMediaRepos(state, ['wasooli'], {
        retentionDays: 30,
        nowMs: Date.parse('2026-11-30T14:00:00.000Z'),
        queueItems,
        queueSafetyMarginDays: 7,
      }),
    ).toEqual([]);

    // 10 days after dueAt (> 7d safety margin, and status=done) -> prunable
    expect(
      findPrunableMediaRepos(state, ['wasooli'], {
        retentionDays: 30,
        nowMs: Date.parse('2026-12-08T15:00:00.000Z'),
        queueItems,
        queueSafetyMarginDays: 7,
      }).map((p) => p.slug),
    ).toEqual(['wasooli']);

    // Pending item -> NEVER prunable regardless of age
    expect(
      findPrunableMediaRepos(state, ['wasooli'], {
        retentionDays: 30,
        nowMs: Date.parse('2027-06-01T00:00:00.000Z'),
        queueItems: [makeQueueItem({ repo: 'wasooli', status: 'pending', dueAt: '2026-11-28T14:00:00.000Z' })],
        queueSafetyMarginDays: 7,
      }),
    ).toEqual([]);
  });
});

describe('Single-approval Plan B end-to-end, dry-run simulation, queue:status & workflows', () => {
  it('simulates full Plan B schedule in DRY_RUN=true without posting or writing state/queue.json, and writes queue.json on live approval', async () => {
    const dir = await makeTempDir();
    const statePath = path.join(dir, 'state', 'posted.json');
    const queuePath = path.join(dir, 'state', 'queue.json');
    const draftsPath = path.join(dir, 'drafts.json');
    const cardsDir = path.join(dir, 'cards');
    const mediaDir = path.join(dir, 'media');
    await saveState(statePath, {
      '100': { name: 'baseline-repo', announcedAt: '2026-11-01T00:00:00.000Z' },
    });

    const repo: GitHubRepo = {
      id: 801,
      name: 'wasooli',
      full_name: 'WebDesigner786/wasooli',
      html_url: 'https://github.com/WebDesigner786/wasooli',
      description: 'PKR invoicing app with Raast QR.',
      homepage: 'https://wasooli-gold.vercel.app',
      private: false,
      fork: false,
      archived: false,
      topics: ['typescript', 'nextjs'],
      language: 'TypeScript',
      default_branch: 'main',
      created_at: '2026-11-29T00:00:00Z',
      pushed_at: '2026-11-29T00:00:00Z',
    };
    const fetchFn = makeMockGitHubFetch([repo]);
    const telegrams: string[] = [];
    const notifyFetchFn = vi.fn<typeof fetch>(async (_u, init) => {
      telegrams.push((JSON.parse(String(init?.body)) as { text: string }).text);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    const env: NodeJS.ProcessEnv = {
      ENABLE_LINKEDIN: 'true',
      ENABLE_FACEBOOK: 'true',
      ENABLE_INSTAGRAM: 'true',
      ENABLE_X: 'false',
      // Use Plan B defaults: LANG_PLAN default, SECOND_WAVE_PLATFORMS default (linkedin,facebook,instagram), 60h, 19:00-21:30 Asia/Karachi
      TELEGRAM_BOT_TOKEN: '12345:AAFake',
      TELEGRAM_CHAT_ID: '999',
    };

    const nowIso = '2026-11-29T12:00:00.000Z'; // 17:00 PKT -> +60h = 2026-12-02 05:00 PKT -> 2026-12-02 19:00 PKT (14:00Z)

    await runPrepare({
      skipRepos: NO_SKIP_REPOS,
      username: 'WebDesigner786',
      statePath,
      queuePath,
      draftsPath,
      cardsDir,
      mediaDir,
      briefsDir: path.join(dir, 'briefs'),
      cardsRepo: 'WebDesigner786/social-autopilot',
      cardsBranch: 'main',
      dryRun: true,
      nowIso,
      rng: () => 0,
      env,
      fetchFn,
      notifyFetchFn,
      logger: () => {},
    });

    // 1. DRY_RUN publish simulates entire Plan B Wave 1 + Wave 2 schedule without posting or mutating queue.json
    const dryPub = await runPublish({
      skipRepos: NO_SKIP_REPOS,
      mediaReady: false,
      statePath,
      queuePath,
      draftsPath,
      dryRun: true,
      nowIso,
      rng: () => 0,
      env,
      notifyFetchFn,
      logger: () => {},
    });
    expect(dryPub.stateUpdated).toBe(false);
    expect(dryPub.queueUpdated).toBe(false);
    expect(dryPub.queuedItems).toHaveLength(3);
    expect(dryPub.queuedItems.map((q) => `${q.platform}:${q.language}@${q.dueAt}`)).toEqual([
      'linkedin:ur@2026-12-02T14:00:00.000Z',
      'facebook:en@2026-12-02T14:00:00.000Z',
      'instagram:en@2026-12-02T14:00:00.000Z',
    ]);
    expect((await loadQueue(queuePath)).items).toHaveLength(0);

    // 2. Live single approval posts Wave 1, writes 3 Wave-2 items to state/queue.json, sends Plan B Telegram schedule
    const mockPlatforms: PlatformPublisher[] = ALL_PLATFORMS.map((base) => ({
      name: base.name,
      envFlag: base.envFlag,
      isEnabled: (e) => base.isEnabled(e),
      async publish(_payload, opts) {
        return {
          status: 'ok',
          dryRun: opts.dryRun,
          format: 'image',
          detail: 'mock posted',
          postUrl: `https://example.com/${base.name}/1`,
        };
      },
    }));

    telegrams.length = 0;
    const livePub = await runPublish({
      skipRepos: NO_SKIP_REPOS,
      mediaReady: false,
      statePath,
      queuePath,
      draftsPath,
      dryRun: false,
      nowIso,
      rng: () => 0,
      env,
      platforms: mockPlatforms,
      notifyFetchFn,
      logger: () => {},
    });

    expect(livePub.stateUpdated).toBe(true);
    expect(livePub.queueUpdated).toBe(true);
    expect(livePub.queuedItems).toHaveLength(3);

    const savedQueue = await loadQueue(queuePath);
    expect(savedQueue.items).toHaveLength(3);
    expect(telegrams.some((m) => m.includes('Plan B approved & scheduled'))).toBe(true);
    expect(telegrams.some((m) => m.includes('2026-12-02 19:00 PKT'))).toBe(true);
    expect(telegrams.some((m) => m.includes('cancel_queue_item'))).toBe(true);

    // 3. queue:status table shows BOTH Asia/Karachi and UTC timestamps
    const statusText = formatQueueStatusTable(savedQueue, { timeZone: 'Asia/Karachi' });
    expect(statusText).toContain('2026-12-02 19:00 PKT');
    expect(statusText).toContain('2026-12-02T14:00:00.000Z');
    expect(statusText).toContain('linkedin | ur');
    expect(statusText).toContain('facebook | en');
    expect(statusText).toContain('instagram | en');

    // Verify workflows exist with required cron, kill switch, concurrency, timeout, and cancel_queue_item inputs
    const queueYml = await readFile(path.resolve('.github/workflows/queue.yml'), 'utf8');
    expect(queueYml).toContain("cron: '17,47 * * * *'");
    expect(queueYml).toContain('workflow_dispatch:');
    expect(queueYml).toContain('AUTOPILOT_ENABLED');
    expect(queueYml).toContain('group: social-autopilot-queue');
    expect(queueYml).toContain('timeout-minutes: 20');
    expect(queueYml).toContain('[skip ci]');

    const cancelYml = await readFile(path.resolve('.github/workflows/cancel-queue-item.yml'), 'utf8');
    expect(cancelYml).toContain('name: cancel_queue_item');
    expect(cancelYml).toContain('id:');
    expect(cancelYml).toContain('repo:');
    expect(cancelYml).toContain('timeout-minutes: 20');
    expect(cancelYml).toContain('[skip ci]');

    // Also verify buildScheduledQueueItems deduplicates existing items
    const dedupCheck = buildScheduledQueueItems(
      savedQueue,
      [
        {
          repo: 'wasooli',
          repoId: 801,
          fullName: 'WebDesigner786/wasooli',
          platform: 'facebook',
          language: 'en',
          format: 'video',
          earliestIso: '2026-12-02T14:00:00.000Z',
          createdAt: nowIso,
        },
      ],
      { window: parsePostingWindow('19:00-21:30'), timeZone: 'Asia/Karachi', rng: () => 0 },
    );
    expect(dedupCheck.added).toHaveLength(0);
    expect(createEmptyQueue()).toEqual({ version: 1, items: [] });
  });
});

describe('announce second-wave selection defers to queue.json (run 47482451795)', () => {
  it('does not re-select a record.queue entry that has any queue.json item (G1: pending included)', async () => {
    const { excludeSecondWaveResolvedInQueue } = await import('../src/run.js');
    const { getDueSecondWaveRepoEntries } = await import('../src/state.js');
    const state = {
      '1483990471': {
        name: 'autopilot-live-test',
        announcedAt: '2026-12-04T21:33:44.901Z',
        platforms: { facebook: 'ok' },
        formats: { facebook: { 'video:ur': 'ok' } },
        queue: [
          {
            platform: 'facebook' as const,
            lang: 'en' as const,
            notBefore: '2026-12-04T22:43:00.000Z',
            queuedAt: '2026-12-04T21:33:44.901Z',
            wave: 2,
          },
        ],
      },
    };
    const due = getDueSecondWaveRepoEntries(state, ['facebook'], '2026-12-05T05:10:00.000Z');
    expect(due).toHaveLength(1);

    const queueItem = {
      id: 'autopilot-live-test-facebook-en-w2-693eff',
      repo: 'autopilot-live-test',
      repoId: 1483990471,
      fullName: 'WebDesigner786/autopilot-live-test',
      platform: 'facebook' as const,
      language: 'en' as const,
      format: 'video' as const,
      dueAt: '2026-12-04T22:43:00.000Z',
      attempts: 0,
      createdAt: '2026-12-04T21:33:44.901Z',
      wave: 2,
    };
    const logs: string[] = [];
    const skipped = excludeSecondWaveResolvedInQueue(
      due,
      {
        version: 1,
        items: [
          {
            ...queueItem,
            status: 'skipped',
            skipReason: 'Wave-1 post 1787569092307682 no longer exists on facebook.',
          },
        ],
      },
      (m) => logs.push(m),
    );
    expect(skipped).toEqual([]);
    expect(logs.join('\n')).toMatch(/already skipped \(Wave-1 post 1787569092307682 no longer exists/);

    for (const status of ['cancelled', 'done', 'failed'] as const) {
      expect(excludeSecondWaveResolvedInQueue(due, { version: 1, items: [{ ...queueItem, status }] })).toEqual([]);
    }
    // G1: the overdue instagram:en wave-2 of 2026-12-05 was pending in queue.json while posted.json
    // also listed it as due; Announce must leave it to the queue processor.
    const pendingLogs: string[] = [];
    expect(
      excludeSecondWaveResolvedInQueue(
        due,
        { version: 1, items: [{ ...queueItem, status: 'pending' }] },
        (m) => pendingLogs.push(m),
      ),
    ).toEqual([]);
    expect(pendingLogs.join(' ')).toMatch(/is pending; the queue processor will publish it/);
    // A different wave or language in the queue does not hide this entry
    expect(
      excludeSecondWaveResolvedInQueue(due, { version: 1, items: [{ ...queueItem, language: 'ur' as const, status: 'pending' }] }),
    ).toHaveLength(1);
    // Legacy record with no queue.json item at all is still selected
    expect(excludeSecondWaveResolvedInQueue(due, { version: 1, items: [] })).toHaveLength(1);
  });
});

describe('cancel_queue_item with empty inputs', () => {
  it('is detected up front (the CLI exits 0 with a notice) while the library still refuses to guess', async () => {
    const { cancelInputsMissing, CANCEL_NO_INPUT_NOTICE } = await import('../src/queue.js');
    expect(cancelInputsMissing(undefined, undefined)).toBe(true);
    expect(cancelInputsMissing('  ', '')).toBe(true);
    expect(cancelInputsMissing('x', undefined)).toBe(false);
    expect(cancelInputsMissing(undefined, 'repo')).toBe(false);
    expect(CANCEL_NO_INPUT_NOTICE).toContain('Nothing to cancel');
    await expect(cancelQueueItems({ queuePath: 'unused.json', dryRun: true })).rejects.toThrow(/requires either/);
  });
});
