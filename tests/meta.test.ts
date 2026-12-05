import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  exchangeForLongLivedUserToken,
  fetchManagedPagesWithInstagram,
  formatSecretsLocalContent,
  writeSecretsLocalFile,
} from '../scripts/meta-token.js';
import {
  debugMetaToken,
  ensureMetaTokenIssue,
  evaluateMetaDebugToken,
  META_TOKEN_ISSUE_PREFIX,
} from '../src/meta-token-check.js';
import { ensureFacebookCaptionHasLink, publishToFacebook } from '../src/platforms/facebook.js';
import { publishToInstagram } from '../src/platforms/instagram.js';
import {
  DEFAULT_META_GRAPH_VERSION,
  getMetaGraphVersion,
  maskSecret,
} from '../src/platforms/meta-shared.js';
import type { PlatformPostPayload } from '../src/platforms/types.js';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'social-autopilot-meta-'));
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

function makePayload(overrides: Partial<PlatformPostPayload> = {}): PlatformPostPayload {
  return {
    repoId: 321,
    repoName: 'signalmend',
    fullName: 'WebDesigner786/signalmend',
    repoUrl: 'https://github.com/WebDesigner786/signalmend',
    liveUrl: 'https://signalmend.vercel.app',
    primaryLink: 'https://signalmend.vercel.app',
    text: 'I built SignalMend to monitor deployments and track incidents.',
    hashtags: ['#TypeScript', '#WebDev', '#OpenSource', '#FullStack', '#GitHub'],
    cardTitle: 'SignalMend',
    cardTagline: 'Incident monitoring dashboard.',
    portraitImagePath: '/tmp/cards/signalmend/portrait.jpg',
    portraitImageUrl:
      'https://raw.githubusercontent.com/WebDesigner786/social-autopilot/main/cards/signalmend/portrait.jpg',
    landscapeImagePath: '/tmp/cards/signalmend/landscape.jpg',
    landscapeImageUrl:
      'https://raw.githubusercontent.com/WebDesigner786/social-autopilot/main/cards/signalmend/landscape.jpg',
    ...overrides,
  };
}

describe('Meta shared helpers', () => {
  it('resolves default and overridden META_GRAPH_VERSION and masks secrets safely', () => {
    expect(getMetaGraphVersion({})).toBe(DEFAULT_META_GRAPH_VERSION);
    expect(getMetaGraphVersion({ META_GRAPH_VERSION: 'v26.0' })).toBe('v26.0');
    expect(getMetaGraphVersion({ META_GRAPH_VERSION: '28.0' })).toBe('v28.0');
    expect(getMetaGraphVersion({ META_GRAPH_VERSION: 'invalid' })).toBe(DEFAULT_META_GRAPH_VERSION);

    expect(maskSecret('EAAJ1234567890wXyZ')).toBe('EAAJ...wXyZ');
    expect(maskSecret('short')).toBe('****');
  });
});

describe('Facebook platform module', () => {
  it('skips when disabled and logs planned POST in dry-run without calling fetch', async () => {
    const fetchFn = vi.fn<typeof fetch>();
    expect(
      await publishToFacebook(makePayload(), {
        dryRun: false,
        env: { ENABLE_FACEBOOK: 'false' },
        fetchFn,
      }),
    ).toEqual({ status: 'skipped', reason: 'ENABLE_FACEBOOK is not enabled' });

    const logs: string[] = [];
    const dryRes = await publishToFacebook(makePayload(), {
      dryRun: true,
      env: { ENABLE_FACEBOOK: 'true', META_PAGE_ID: '123456789' },
      fetchFn,
      logger: (m) => logs.push(m),
    });
    expect(dryRes.status).toBe('ok');
    if (dryRes.status === 'ok') expect(dryRes.dryRun).toBe(true);
    expect(fetchFn).not.toHaveBeenCalled();
    expect(logs[0]).toContain('/v27.0/123456789/photos');
  });

  it('posts landscape JPEG URL and caption with link to /{page-id}/photos using Bearer token', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(JSON.stringify({ id: '9911', post_id: '123456789_9911' }), { status: 200 }),
    );

    const result = await publishToFacebook(makePayload(), {
      dryRun: false,
      env: {
        ENABLE_FACEBOOK: 'true',
        META_PAGE_ID: '123456789',
        META_PAGE_TOKEN: 'EAAJ_SECRET_PAGE_TOKEN_XYZ',
        META_GRAPH_VERSION: 'v26.0',
      },
      fetchFn,
      logger: () => {},
    });

    expect(result).toEqual({
      status: 'ok',
      dryRun: false,
      format: 'image',
      detail: 'published (123456789_9911)',
      postUrl: 'https://www.facebook.com/123456789_9911',
    });

    const [url, init] = fetchFn.mock.calls[0]!;
    expect(String(url)).toBe('https://graph.facebook.com/v26.0/123456789/photos');
    expect(String(url)).not.toContain('EAAJ_SECRET_PAGE_TOKEN_XYZ');
    expect((init?.headers as Record<string, string>).Authorization).toBe(
      'Bearer EAAJ_SECRET_PAGE_TOKEN_XYZ',
    );

    const sentBody = new URLSearchParams(String(init?.body));
    expect(sentBody.get('url')).toBe(makePayload().landscapeImageUrl);
    expect(sentBody.get('caption')).toContain('https://signalmend.vercel.app');
    expect(ensureFacebookCaptionHasLink('Hi', 'https://a.com')).toBe('Hi\n\nhttps://a.com');
  });

  it('surfaces Meta error code, subcode, and message without leaking tokens', async () => {
    const secretToken = 'EAAJ_VERY_SECRET_TOKEN_9999';
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: {
            message: `Invalid OAuth access token ${secretToken}`,
            code: 190,
            error_subcode: 463,
          },
        }),
        { status: 400 },
      ),
    );

    let caughtError: Error | null = null;
    try {
      await publishToFacebook(makePayload(), {
        dryRun: false,
        env: {
          ENABLE_FACEBOOK: 'true',
          META_PAGE_ID: '123456789',
          META_PAGE_TOKEN: secretToken,
        },
        fetchFn,
        logger: () => {},
      });
    } catch (err) {
      caughtError = err as Error;
    }

    expect(caughtError).not.toBeNull();
    expect(caughtError?.message).toContain('code=190');
    expect(caughtError?.message).toContain('subcode=463');
    expect(caughtError?.message).toContain('[REDACTED]');
    expect(caughtError?.message).not.toContain(secretToken);
  });
});

describe('Instagram platform module', () => {
  it('runs the full Content Publishing flow: create container -> poll IN_PROGRESS to FINISHED -> media_publish', async () => {
    let clockMs = 1000;
    const sleepFn = vi.fn(async (ms: number) => {
      clockMs += ms;
    });

    const fetchFn = vi
      .fn<typeof fetch>()
      // 1. POST /{ig-user-id}/media
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'container_101' }), { status: 200 }))
      // 2. Poll 1: IN_PROGRESS
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 'container_101', status_code: 'IN_PROGRESS' }), {
          status: 200,
        }),
      )
      // 3. Poll 2: FINISHED
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 'container_101', status_code: 'FINISHED' }), {
          status: 200,
        }),
      )
      // 4. POST /{ig-user-id}/media_publish
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'ig_media_555' }), { status: 200 }))
      // 5. Best-effort permalink lookup
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ permalink: 'https://www.instagram.com/p/SignalMend1/' }), {
          status: 200,
        }),
      );

    const result = await publishToInstagram(
      makePayload({
        text: 'Built SignalMend with TypeScript. Link in bio! #TypeScript #WebDev #GitHub #OpenSource #FullStack',
      }),
      {
        dryRun: false,
        env: {
          ENABLE_INSTAGRAM: 'true',
          META_IG_USER_ID: '1784140000123',
          META_PAGE_TOKEN: 'EAAJ_IG_SECRET_TOKEN',
        },
        fetchFn,
        pollIntervalMs: 3000,
        timeoutMs: 60000,
        sleepFn,
        nowFn: () => clockMs,
        logger: () => {},
      },
    );

    expect(result).toEqual({
      status: 'ok',
      dryRun: false,
      format: 'image',
      detail: 'published (ig_media_555)',
      postUrl: 'https://www.instagram.com/p/SignalMend1/',
    });

    expect(fetchFn).toHaveBeenCalledTimes(5);
    expect(sleepFn).toHaveBeenCalledTimes(1);

    const [createUrl, createInit] = fetchFn.mock.calls[0]!;
    expect(String(createUrl)).toBe(
      `https://graph.facebook.com/${DEFAULT_META_GRAPH_VERSION}/1784140000123/media`,
    );
    const createParams = new URLSearchParams(String(createInit?.body));
    expect(createParams.get('image_url')).toBe(makePayload().portraitImageUrl);

    const [publishUrl, publishInit] = fetchFn.mock.calls[3]!;
    expect(String(publishUrl)).toBe(
      `https://graph.facebook.com/${DEFAULT_META_GRAPH_VERSION}/1784140000123/media_publish`,
    );
    expect(new URLSearchParams(String(publishInit?.body)).get('creation_id')).toBe('container_101');
  });

  it('fails clearly on ERROR, EXPIRED, and 60s polling timeout', async () => {
    const baseEnv = {
      ENABLE_INSTAGRAM: 'true',
      META_IG_USER_ID: '1784140000123',
      META_PAGE_TOKEN: 'EAAJ_IG_SECRET_TOKEN',
    };

    // ERROR status
    const fetchErr = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'c_err' }), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ status_code: 'ERROR', status: 'Image download failed' }), {
          status: 200,
        }),
      );
    await expect(
      publishToInstagram(makePayload(), { dryRun: false, env: baseEnv, fetchFn: fetchErr }),
    ).rejects.toThrow(/status ERROR.*Image download failed/);

    // EXPIRED status
    const fetchExp = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'c_exp' }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ status_code: 'EXPIRED' }), { status: 200 }));
    await expect(
      publishToInstagram(makePayload(), { dryRun: false, env: baseEnv, fetchFn: fetchExp }),
    ).rejects.toThrow(/status EXPIRED/);

    // 60s Timeout
    let nowMs = 0;
    const fetchTimeout = vi.fn<typeof fetch>(async (url) => {
      if (String(url).endsWith('/media')) {
        return new Response(JSON.stringify({ id: 'c_slow' }), { status: 200 });
      }
      return new Response(JSON.stringify({ status_code: 'IN_PROGRESS' }), { status: 200 });
    });
    await expect(
      publishToInstagram(makePayload(), {
        dryRun: false,
        env: baseEnv,
        fetchFn: fetchTimeout,
        pollIntervalMs: 20_000,
        timeoutMs: 60_000,
        nowFn: () => nowMs,
        sleepFn: async (ms) => {
          nowMs += ms;
        },
      }),
    ).rejects.toThrow(/timed out after 60s/);
  });
});

describe('Meta token helper & weekly /debug_token health check', () => {
  it('exchanges short-lived token, fetches managed Page + IG account, and writes .secrets.local', async () => {
    const dir = await makeTempDir();
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ access_token: 'long_user_tok_1234', expires_in: 5184000 }), {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: [
              {
                id: 'page_111',
                name: 'Muhammad Abdullah Dev',
                access_token: 'page_tok_987654321',
                instagram_business_account: { id: 'ig_222', username: 'm_abdullah_dev' },
              },
            ],
          }),
          { status: 200 },
        ),
      );

    const longLived = await exchangeForLongLivedUserToken({
      shortLivedToken: 'short_tok',
      appId: 'app_1',
      appSecret: 'app_sec',
      version: 'v27.0',
      fetchFn,
    });
    expect(longLived.accessToken).toBe('long_user_tok_1234');

    const pages = await fetchManagedPagesWithInstagram({
      longLivedUserToken: longLived.accessToken,
      version: 'v27.0',
      fetchFn,
    });
    expect(pages).toEqual([
      {
        id: 'page_111',
        name: 'Muhammad Abdullah Dev',
        accessToken: 'page_tok_987654321',
        instagramBusinessAccountId: 'ig_222',
        instagramUsername: 'm_abdullah_dev',
      },
    ]);

    const filePath = path.join(dir, '.secrets.local');
    const content = formatSecretsLocalContent({
      pageId: 'page_111',
      pageToken: 'page_tok_987654321',
      igUserId: 'ig_222',
      version: 'v27.0',
    });
    await writeSecretsLocalFile(filePath, content);
    const written = await readFile(filePath, 'utf8');
    expect(written).toContain('META_PAGE_ID=page_111');
    expect(written).toContain('META_PAGE_TOKEN=page_tok_987654321');
    expect(written).toContain('META_IG_USER_ID=ig_222');
  });

  it('calls /debug_token, alerts when invalid or expiring within 14 days, and avoids duplicate issues', async () => {
    const now = new Date('2026-11-29T09:00:00.000Z');
    const tenDaysUnix = Math.floor((now.getTime() + 10 * 24 * 60 * 60 * 1000) / 1000);
    const thirtyDaysUnix = Math.floor((now.getTime() + 30 * 24 * 60 * 60 * 1000) / 1000);

    // debugMetaToken uses appId|appSecret Bearer header
    const fetchDebug = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: { is_valid: true, expires_at: 0, data_access_expires_at: tenDaysUnix, scopes: ['instagram_basic', 'instagram_content_publish'] },
        }),
        { status: 200 },
      ),
    );
    const debugData = await debugMetaToken({
      pageToken: 'page_tok_secret',
      appId: 'my_app_id',
      appSecret: 'my_app_secret',
      version: 'v27.0',
      fetchFn: fetchDebug,
    });
    expect((fetchDebug.mock.calls[0]?.[1]?.headers as Record<string, string>).Authorization).toBe(
      'Bearer my_app_id|my_app_secret',
    );

    const expiringEval = evaluateMetaDebugToken(debugData, now, 14);
    expect(expiringEval.status).toBe('expiring-soon');
    expect(expiringEval.shouldAlert).toBe(true);
    expect(expiringEval.issueTitle).toContain(META_TOKEN_ISSUE_PREFIX);

    expect(
      evaluateMetaDebugToken({ is_valid: true, expires_at: 0, data_access_expires_at: 0, scopes: ['instagram_basic', 'instagram_content_publish'] }, now, 14)
        .shouldAlert,
    ).toBe(false);
    expect(
      evaluateMetaDebugToken({ is_valid: true, expires_at: thirtyDaysUnix, scopes: ['instagram_basic', 'instagram_content_publish'] }, now, 14).shouldAlert,
    ).toBe(false);

    const invalidEval = evaluateMetaDebugToken(
      { is_valid: false, error: { code: 190, subcode: 463, message: 'Session has expired' } },
      now,
      14,
    );
    expect(invalidEval.status).toBe('invalid');
    expect(invalidEval.shouldAlert).toBe(true);
    expect(invalidEval.reason).toContain('code=190');

    // Issue creation + duplicate suppression
    const fetchIssue = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify([]), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ number: 21, html_url: 'https://github.com/WebDesigner786/social-autopilot/issues/21' }),
          { status: 201 },
        ),
      );
    const created = await ensureMetaTokenIssue({
      repository: 'WebDesigner786/social-autopilot',
      githubToken: 'gh_tok',
      evaluation: invalidEval,
      fetchFn: fetchIssue,
    });
    expect(created.action).toBe('created');
    expect(created.issueNumber).toBe(21);
  });
});
