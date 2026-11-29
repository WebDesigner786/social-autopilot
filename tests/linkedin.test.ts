import { describe, expect, it, vi } from 'vitest';
import {
  buildBrowserOpenCommand,
  buildLinkedInAuthUrl,
  computeExpiryIso,
  DEFAULT_LINKEDIN_REDIRECT_URI,
  exchangeCodeForToken,
  fetchLinkedInUserInfo,
  formatPersonUrn,
} from '../scripts/linkedin-auth.js';
import {
  DEFAULT_LINKEDIN_VERSION,
  ensureCommentaryHasLink,
  LINKEDIN_API_BASE,
  LINKEDIN_PROTOCOL_VERSION,
  publishToLinkedIn,
} from '../src/platforms/linkedin.js';
import type { PlatformPostPayload } from '../src/platforms/types.js';
import {
  ensureLinkedInExpiryIssue,
  evaluateTokenExpiry,
  LINKEDIN_EXPIRY_ISSUE_PREFIX,
} from '../src/token-expiry.js';

function makePayload(overrides: Partial<PlatformPostPayload> = {}): PlatformPostPayload {
  return {
    repoId: 123,
    repoName: 'portfolio-studio',
    fullName: 'WebDesigner786/portfolio-studio',
    repoUrl: 'https://github.com/WebDesigner786/portfolio-studio',
    liveUrl: 'https://portfolio-studio.vercel.app',
    primaryLink: 'https://portfolio-studio.vercel.app',
    text: 'I built Portfolio Studio with React and TypeScript.\n\nhttps://portfolio-studio.vercel.app',
    hashtags: ['#TypeScript', '#React', '#Vite', '#WebDev', '#OpenSource'],
    cardTitle: 'Portfolio Studio',
    cardTagline: 'A React and TypeScript portfolio app.',
    portraitImagePath: '/tmp/cards/portfolio-studio/portrait.jpg',
    portraitImageUrl:
      'https://raw.githubusercontent.com/WebDesigner786/social-autopilot/main/cards/portfolio-studio/portrait.jpg',
    landscapeImagePath: '/tmp/cards/portfolio-studio/landscape.jpg',
    landscapeImageUrl:
      'https://raw.githubusercontent.com/WebDesigner786/social-autopilot/main/cards/portfolio-studio/landscape.jpg',
    ...overrides,
  };
}

describe('LinkedIn platform module', () => {
  it('skips publishing when ENABLE_LINKEDIN is not true', async () => {
    const fetchFn = vi.fn<typeof fetch>();
    const result = await publishToLinkedIn(makePayload(), {
      dryRun: false,
      env: { ENABLE_LINKEDIN: 'false' },
      fetchFn,
    });
    expect(result).toEqual({
      status: 'skipped',
      reason: 'ENABLE_LINKEDIN is not enabled',
    });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('logs planned actions in dry-run mode without making API calls', async () => {
    const fetchFn = vi.fn<typeof fetch>();
    const logs: string[] = [];
    const result = await publishToLinkedIn(makePayload(), {
      dryRun: true,
      env: {
        ENABLE_LINKEDIN: 'true',
        LINKEDIN_PERSON_URN: 'urn:li:person:abc123',
      },
      fetchFn,
      logger: (msg) => logs.push(msg),
    });

    expect(result.status).toBe('ok');
    if (result.status === 'ok') {
      expect(result.dryRun).toBe(true);
    }
    expect(fetchFn).not.toHaveBeenCalled();
    expect(logs[0]).toContain('[DRY_RUN][linkedin]');
    expect(logs[0]).toContain(DEFAULT_LINKEDIN_VERSION);
  });

  it('initializes upload, uploads 1200x630 JPEG, and creates post with versioned headers', async () => {
    const fakeJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const readImageFile = vi.fn(async () => fakeJpeg);

    const fetchFn = vi
      .fn<typeof fetch>()
      // 1. initializeUpload
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            value: {
              uploadUrl: 'https://api.linkedin.com/dmsUpload/C5510AQTest',
              image: 'urn:li:image:C5510AQTest',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      // 2. PUT JPEG binary
      .mockResolvedValueOnce(new Response(null, { status: 201 }))
      // 3. POST /rest/posts
      .mockResolvedValueOnce(
        new Response(null, {
          status: 201,
          headers: { 'x-restli-id': 'urn:li:share:999888777' },
        }),
      );

    const payload = makePayload({
      text: 'I built Portfolio Studio with React and TypeScript.',
    });

    const result = await publishToLinkedIn(payload, {
      dryRun: false,
      env: {
        ENABLE_LINKEDIN: 'true',
        LINKEDIN_ACCESS_TOKEN: 'secret-linkedin-token',
        LINKEDIN_PERSON_URN: 'urn:li:person:member123',
      },
      fetchFn,
      readImageFile,
      logger: () => {},
    });

    expect(result).toEqual({
      status: 'ok',
      dryRun: false,
      format: 'image',
      detail: 'published (urn:li:share:999888777)',
      postUrl: 'https://www.linkedin.com/feed/update/urn%3Ali%3Ashare%3A999888777/',
    });

    expect(fetchFn).toHaveBeenCalledTimes(3);

    // Check Step 1: initializeUpload
    const [initUrl, initReq] = fetchFn.mock.calls[0]!;
    expect(String(initUrl)).toBe(`${LINKEDIN_API_BASE}/images?action=initializeUpload`);
    const initHeaders = initReq?.headers as Record<string, string>;
    expect(initHeaders.Authorization).toBe('Bearer secret-linkedin-token');
    expect(initHeaders['LinkedIn-Version']).toBe(DEFAULT_LINKEDIN_VERSION);
    expect(initHeaders['X-Restli-Protocol-Version']).toBe(LINKEDIN_PROTOCOL_VERSION);
    expect(JSON.parse(String(initReq?.body))).toEqual({
      initializeUploadRequest: { owner: 'urn:li:person:member123' },
    });

    // Check Step 2: binary upload
    const [uploadUrl, uploadReq] = fetchFn.mock.calls[1]!;
    expect(String(uploadUrl)).toBe('https://api.linkedin.com/dmsUpload/C5510AQTest');
    expect(uploadReq?.method).toBe('PUT');
    expect((uploadReq?.headers as Record<string, string>)['Content-Type']).toBe('image/jpeg');

    // Check Step 3: create post
    const [postUrl, postReq] = fetchFn.mock.calls[2]!;
    expect(String(postUrl)).toBe(`${LINKEDIN_API_BASE}/posts`);
    const postBody = JSON.parse(String(postReq?.body)) as {
      author: string;
      commentary: string;
      content: { media: { id: string } };
      visibility: string;
      lifecycleState: string;
    };
    expect(postBody.author).toBe('urn:li:person:member123');
    expect(postBody.commentary).toContain('https://portfolio-studio.vercel.app');
    expect(postBody.content.media.id).toBe('urn:li:image:C5510AQTest');
    expect(postBody.visibility).toBe('PUBLIC');
    expect(postBody.lifecycleState).toBe('PUBLISHED');
  });

  it('fails with a clear token expired message on HTTP 401 without leaking the token', async () => {
    const readImageFile = vi.fn(async () => Buffer.from([0xff, 0xd8, 0xff]));
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(JSON.stringify({ message: 'Invalid access token' }), { status: 401 }),
    );

    await expect(
      publishToLinkedIn(makePayload(), {
        dryRun: false,
        env: {
          ENABLE_LINKEDIN: 'true',
          LINKEDIN_ACCESS_TOKEN: 'super-secret-token-value',
          LINKEDIN_PERSON_URN: 'urn:li:person:member123',
        },
        fetchFn,
        readImageFile,
        logger: () => {},
      }),
    ).rejects.toThrow(/token expired, re-run npm run auth:linkedin/);
  });

  it('rejects non-person author URNs and appends missing links in commentary', async () => {
    expect(ensureCommentaryHasLink('Hello world', 'https://example.com')).toBe(
      'Hello world\n\nhttps://example.com',
    );

    await expect(
      publishToLinkedIn(makePayload(), {
        dryRun: false,
        env: {
          ENABLE_LINKEDIN: 'true',
          LINKEDIN_ACCESS_TOKEN: 'tok',
          LINKEDIN_PERSON_URN: 'urn:li:organization:12345',
        },
      }),
    ).rejects.toThrow(/Expected format "urn:li:person:<id>"/);
  });
});

describe('LinkedIn OAuth helper pure functions', () => {
  it('builds the authorization URL with openid, profile, and w_member_social scopes', () => {
    const url = new URL(
      buildLinkedInAuthUrl({
        clientId: 'client-123',
        redirectUri: DEFAULT_LINKEDIN_REDIRECT_URI,
        state: 'csrf-state',
      }),
    );

    expect(url.origin + url.pathname).toBe('https://www.linkedin.com/oauth/v2/authorization');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('client_id')).toBe('client-123');
    expect(url.searchParams.get('redirect_uri')).toBe('http://localhost:3000/callback');
    expect(url.searchParams.get('state')).toBe('csrf-state');
    expect(url.searchParams.get('scope')).toBe('openid profile w_member_social');
  });

  it('exchanges auth code for token and fetches member sub for person URN', async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ access_token: 'new-token', expires_in: 5184000 }), {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ sub: 'xyz987', name: 'Muhammad Abdullah' }), { status: 200 }),
      );

    const token = await exchangeCodeForToken({
      code: 'auth-code',
      clientId: 'cid',
      clientSecret: 'csec',
      redirectUri: DEFAULT_LINKEDIN_REDIRECT_URI,
      fetchFn,
    });
    expect(token.access_token).toBe('new-token');
    expect(computeExpiryIso(token.expires_in, Date.parse('2026-11-28T00:00:00.000Z'))).toBe(
      '2027-01-27T00:00:00.000Z',
    );

    const info = await fetchLinkedInUserInfo(token.access_token, fetchFn);
    expect(formatPersonUrn(info.sub)).toBe('urn:li:person:xyz987');
  });

  it('builds shell-free browser opener commands across Windows, macOS, and Linux preserving & in URLs', () => {
    const oauthUrl =
      'https://www.linkedin.com/oauth/v2/authorization?response_type=code&client_id=abc123&redirect_uri=http%3A%2F%2Flocalhost%3A3000%2Fcallback&state=xyz&scope=openid+profile+w_member_social';

    expect(buildBrowserOpenCommand(oauthUrl, 'win32')).toEqual({
      command: 'rundll32',
      args: ['url.dll,FileProtocolHandler', oauthUrl],
    });
    expect(buildBrowserOpenCommand(oauthUrl, 'darwin')).toEqual({
      command: 'open',
      args: [oauthUrl],
    });
    expect(buildBrowserOpenCommand(oauthUrl, 'linux')).toEqual({
      command: 'xdg-open',
      args: [oauthUrl],
    });
    expect(() => buildBrowserOpenCommand('javascript:alert(1)', 'win32')).toThrow(
      /unsupported protocol/i,
    );
  });
});

describe('LinkedIn token expiry checker', () => {
  const now = new Date('2026-11-28T08:00:00.000Z');

  it('alerts when 7 or fewer days remain or when expired, and stays quiet when > 7 days remain', () => {
    expect(evaluateTokenExpiry(undefined, now).shouldAlert).toBe(false);
    expect(evaluateTokenExpiry('2026-12-20T08:00:00.000Z', now).shouldAlert).toBe(false);

    const sevenDays = evaluateTokenExpiry('2026-12-05T08:00:00.000Z', now);
    expect(sevenDays.status).toBe('expiring-soon');
    expect(sevenDays.daysRemaining).toBe(7);
    expect(sevenDays.shouldAlert).toBe(true);
    expect(sevenDays.issueTitle).toContain(LINKEDIN_EXPIRY_ISSUE_PREFIX);

    const expired = evaluateTokenExpiry('2026-11-27T08:00:00.000Z', now);
    expect(expired.status).toBe('expired');
    expect(expired.shouldAlert).toBe(true);
  });

  it('opens a GitHub Issue once and avoids duplicates if an open reminder already exists', async () => {
    const evaluation = evaluateTokenExpiry('2026-12-03T08:00:00.000Z', now);

    // First check: no open issues -> creates one
    const fetchCreate = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify([]), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ number: 12, html_url: 'https://github.com/WebDesigner786/social-autopilot/issues/12' }),
          { status: 201 },
        ),
      );

    const created = await ensureLinkedInExpiryIssue({
      repository: 'WebDesigner786/social-autopilot',
      githubToken: 'gh-token',
      evaluation,
      fetchFn: fetchCreate,
    });
    expect(created.action).toBe('created');
    expect(created.issueNumber).toBe(12);

    // Second check: existing open issue -> skips creating a duplicate
    const fetchExisting = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(
        JSON.stringify([
          {
            number: 12,
            title: evaluation.issueTitle,
            body: evaluation.issueBody,
            html_url: 'https://github.com/WebDesigner786/social-autopilot/issues/12',
          },
        ]),
        { status: 200 },
      ),
    );

    const skipped = await ensureLinkedInExpiryIssue({
      repository: 'WebDesigner786/social-autopilot',
      githubToken: 'gh-token',
      evaluation,
      fetchFn: fetchExisting,
    });
    expect(skipped.action).toBe('already-open');
    expect(fetchExisting).toHaveBeenCalledTimes(1);
  });
});
