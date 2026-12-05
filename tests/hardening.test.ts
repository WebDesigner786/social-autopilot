import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { exchangeForLongLivedUserToken } from '../scripts/meta-token.js';
import { generateCopy } from '../src/copy.js';
import {
  FAILURE_ISSUE_TITLE,
  reportWorkflowFailureIssue,
} from '../src/failure-issue.js';
import {
  notifyDraftsReady,
  notifyFailed,
  notifyPublished,
  sendTelegramMessage,
} from '../src/notify.js';
import { publishToLinkedIn } from '../src/platforms/linkedin.js';
import type { PlatformPostPayload } from '../src/platforms/types.js';
import { redactErrorMessage, redactText } from '../src/redact.js';
import { mergePublishResultsIntoState } from '../src/state.js';

describe('secret redaction (src/redact.ts)', () => {
  it('scrubs env secrets, Authorization headers, API keys, Telegram bot URLs, and query tokens', () => {
    const env: NodeJS.ProcessEnv = {
      LINKEDIN_ACCESS_TOKEN: 'li_secret_token_987654321',
      META_PAGE_TOKEN: 'EAAJ9876543210ABCDEFGH12345',
      TELEGRAM_BOT_TOKEN: '123456789:AAH_super_secret_bot_token',
      GEMINI_API_KEY: 'AIzaSyFakeKeyValue12345678901234',
    };

    const dirty = [
      'Failed calling https://api.telegram.org/bot123456789:AAH_super_secret_bot_token/sendMessage',
      'Authorization: Bearer li_secret_token_987654321',
      'x-goog-api-key: AIzaSyFakeKeyValue12345678901234',
      'url=https://graph.facebook.com/v27.0/debug_token?input_token=EAAJ9876543210ABCDEFGH12345&client_secret=mysecret123',
      'ghp_1234567890abcdefghijklmnop',
    ].join('\n');

    const cleaned = redactText(dirty, env);
    expect(cleaned).not.toContain('li_secret_token_987654321');
    expect(cleaned).not.toContain('EAAJ9876543210ABCDEFGH12345');
    expect(cleaned).not.toContain('123456789:AAH_super_secret_bot_token');
    expect(cleaned).not.toContain('AIzaSyFakeKeyValue12345678901234');
    expect(cleaned).not.toContain('mysecret123');
    expect(cleaned).not.toContain('ghp_1234567890abcdefghijklmnop');
    expect(cleaned).toContain('[REDACTED]');
  });

  it('prevents leaked tokens from entering LinkedIn errors, Gemini fallback reasons, or state/posted.json', async () => {
    // 1) LinkedIn HTTP 500 echoing Bearer token
    const liToken = 'li_super_secret_token_xyz';
    const payload: PlatformPostPayload = {
      repoId: 1,
      repoName: 'demo',
      fullName: 'WebDesigner786/demo',
      repoUrl: 'https://github.com/WebDesigner786/demo',
      liveUrl: 'https://demo.vercel.app',
      primaryLink: 'https://demo.vercel.app',
      text: 'Built demo\n\nhttps://demo.vercel.app',
      hashtags: ['#TS', '#Web', '#Dev', '#OSS', '#GH'],
      cardTitle: 'Demo',
      cardTagline: 'A demo app',
      portraitImagePath: '/tmp/p.jpg',
      portraitImageUrl: 'https://example.com/p.jpg',
      landscapeImagePath: '/tmp/l.jpg',
      landscapeImageUrl: 'https://example.com/l.jpg',
    };

    const liFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(JSON.stringify({ message: `Upstream error with Authorization: Bearer ${liToken}` }), {
        status: 500,
      }),
    );

    let liError: Error | null = null;
    try {
      await publishToLinkedIn(payload, {
        dryRun: false,
        env: {
          ENABLE_LINKEDIN: 'true',
          LINKEDIN_ACCESS_TOKEN: liToken,
          LINKEDIN_PERSON_URN: 'urn:li:person:abc',
        },
        fetchFn: liFetch,
        readImageFile: async () => Buffer.from([0xff, 0xd8, 0xff]),
        logger: () => {},
      });
    } catch (err) {
      liError = err as Error;
    }
    expect(liError?.message).not.toContain(liToken);
    expect(liError?.message).toContain('[REDACTED]');

    // 2) Gemini error echoing API key never leaks into fallbackReason (drafts.json)
    const geminiKey = 'AIzaSySecretGeminiKey987654321000';
    const geminiFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { message: `Invalid key ${geminiKey}` } }), { status: 400 }),
    );
    const copyRes = await generateCopy(
      {
        name: 'demo',
        description: 'Demo project',
        readme: '# Demo',
        language: 'TypeScript',
        topics: ['ts'],
        homepageUrl: 'https://demo.vercel.app',
        repoUrl: 'https://github.com/WebDesigner786/demo',
      },
      { apiKey: geminiKey, fetchFn: geminiFetch },
    );
    expect(copyRes.source).toBe('fallback');
    expect(copyRes.fallbackReason).not.toContain(geminiKey);
    expect(copyRes.fallbackReason).toContain('[REDACTED]');

    // 3) State persistence redacts any secret accidentally embedded in status string
    const nextState = mergePublishResultsIntoState(
      {},
      42,
      'demo',
      { facebook: 'failed: Authorization: Bearer super_secret_token_999' },
      '2026-11-29T00:00:00.000Z',
      { META_PAGE_TOKEN: 'super_secret_token_999' },
    );
    expect(nextState['42']?.platforms?.facebook).not.toContain('super_secret_token_999');
    expect(nextState['42']?.platforms?.facebook).toContain('[REDACTED]');

    // 4) Meta token exchange uses POST body so client_secret is never placed in URL
    const metaFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(JSON.stringify({ access_token: 'long_tok', expires_in: 5184000 }), { status: 200 }),
    );
    await exchangeForLongLivedUserToken({
      shortLivedToken: 'short_secret_tok',
      appId: 'app123',
      appSecret: 'very_secret_app_secret',
      version: 'v27.0',
      fetchFn: metaFetch,
    });
    const [metaUrl, metaInit] = metaFetch.mock.calls[0]!;
    expect(metaInit?.method).toBe('POST');
    expect(String(metaUrl)).not.toContain('very_secret_app_secret');
    expect(String(metaUrl)).not.toContain('short_secret_tok');
  });
});

describe('Telegram notifications (src/notify.ts)', () => {
  it('sends drafts ready, published (with post links), and redacted failed notifications', async () => {
    const fetchFn = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    const env: NodeJS.ProcessEnv = {
      TELEGRAM_BOT_TOKEN: '987654:AAFakeTelegramTokenXYZ',
      TELEGRAM_CHAT_ID: '11223344',
      META_PAGE_TOKEN: 'EAAJ_SECRET_TOKEN_XYZ123456',
    };

    const r1 = await notifyDraftsReady(
      {
        repoFullName: 'WebDesigner786/demo',
        cardTitle: 'Demo',
        cardTagline: 'A demo app',
        previewText: 'Built Demo https://demo.vercel.app',
        portraitUrl: 'https://raw.githubusercontent.com/WebDesigner786/social-autopilot/main/cards/demo/portrait.jpg',
        landscapeUrl: 'https://raw.githubusercontent.com/WebDesigner786/social-autopilot/main/cards/demo/landscape.jpg',
        runUrl: 'https://github.com/WebDesigner786/social-autopilot/actions/runs/42',
        dryRun: false,
      },
      { env, fetchFn },
    );
    expect(r1.sent).toBe(true);

    const r2 = await notifyPublished(
      {
        repoFullName: 'WebDesigner786/demo',
        dryRun: false,
        results: [
          {
            platform: 'linkedin',
            action: 'posted',
            detail: 'published',
            postUrl: 'https://www.linkedin.com/feed/update/urn%3Ali%3Ashare%3A1/',
          },
        ],
        runUrl: 'https://github.com/WebDesigner786/social-autopilot/actions/runs/42',
      },
      { env, fetchFn },
    );
    expect(r2.sent).toBe(true);
    const pubBody = JSON.parse(String(fetchFn.mock.calls[1]?.[1]?.body)) as { text: string };
    expect(pubBody.text).toContain('https://www.linkedin.com/feed/update/urn%3Ali%3Ashare%3A1/');

    const r3 = await notifyFailed(
      {
        workflow: 'Announce New Repos',
        job: 'publish',
        reason: 'Meta failed with token EAAJ_SECRET_TOKEN_XYZ123456',
        runUrl: 'https://github.com/WebDesigner786/social-autopilot/actions/runs/42',
      },
      { env, fetchFn },
    );
    expect(r3.sent).toBe(true);
    const failBody = JSON.parse(String(fetchFn.mock.calls[2]?.[1]?.body)) as { text: string };
    expect(failBody.text).not.toContain('EAAJ_SECRET_TOKEN_XYZ123456');
    expect(failBody.text).toContain('[REDACTED]');
  });

  it('never throws on Telegram API/network errors and redacts bot token in warning logs', async () => {
    const botToken = '111222333:AAH_SECRET_BOT_TOKEN_XYZ';
    const logs: string[] = [];
    const failingFetch = vi.fn<typeof fetch>(async () => {
      throw new Error(`connect ETIMEDOUT https://api.telegram.org/bot${botToken}/sendMessage`);
    });

    const result = await sendTelegramMessage('Hello', {
      env: { TELEGRAM_BOT_TOKEN: botToken, TELEGRAM_CHAT_ID: '999' },
      fetchFn: failingFetch,
      logger: (m) => logs.push(m),
    });

    expect(result.sent).toBe(false);
    expect(result.reason).not.toContain(botToken);
    expect(logs[0]).not.toContain(botToken);
    expect(logs[0]).toContain('[REDACTED]');

    // Also silently skips when unconfigured
    const unconfigured = await sendTelegramMessage('Hello', { env: {} });
    expect(unconfigured.sent).toBe(false);
  });
});

describe('single "Autopilot failed" issue reporter (src/failure-issue.ts)', () => {
  it('creates one issue when none exists and updates the same issue on subsequent failures without leaking secrets', async () => {
    const secret = 'li_super_secret_token_99999';
    const env: NodeJS.ProcessEnv = { LINKEDIN_ACCESS_TOKEN: secret };

    // First failure -> creates new issue
    const fetchCreate = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify([]), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ number: 5, html_url: 'https://github.com/WebDesigner786/social-autopilot/issues/5' }),
          { status: 201 },
        ),
      );

    const created = await reportWorkflowFailureIssue({
      repository: 'WebDesigner786/social-autopilot',
      githubToken: 'gh_tok',
      env,
      details: {
        workflow: 'Announce New Repos',
        job: 'publish',
        event: 'schedule',
        ref: 'main',
        runUrl: 'https://github.com/WebDesigner786/social-autopilot/actions/runs/100',
        timestampIso: '2026-11-29T10:00:00.000Z',
        summary: `Failed with ${secret}`,
      },
      fetchFn: fetchCreate,
    });
    expect(created.action).toBe('created');
    expect(created.issueNumber).toBe(5);
    const createdPayload = JSON.parse(String(fetchCreate.mock.calls[1]?.[1]?.body)) as {
      title: string;
      body: string;
    };
    expect(createdPayload.title).toBe(FAILURE_ISSUE_TITLE);
    expect(createdPayload.body).toContain('/actions/runs/100');
    expect(createdPayload.body).not.toContain(secret);

    // Second failure -> updates existing issue #5 instead of opening a duplicate
    const fetchUpdate = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify([
            {
              number: 5,
              title: FAILURE_ISSUE_TITLE,
              body: createdPayload.body,
              html_url: 'https://github.com/WebDesigner786/social-autopilot/issues/5',
            },
          ]),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ number: 5, html_url: 'https://github.com/WebDesigner786/social-autopilot/issues/5' }),
          { status: 200 },
        ),
      );

    const updated = await reportWorkflowFailureIssue({
      repository: 'WebDesigner786/social-autopilot',
      githubToken: 'gh_tok',
      env,
      details: {
        workflow: 'Announce New Repos',
        job: 'prepare',
        event: 'schedule',
        ref: 'main',
        runUrl: 'https://github.com/WebDesigner786/social-autopilot/actions/runs/101',
        timestampIso: '2026-11-29T16:00:00.000Z',
      },
      fetchFn: fetchUpdate,
    });

    expect(updated.action).toBe('updated');
    expect(updated.issueNumber).toBe(5);
    expect(fetchUpdate.mock.calls[1]?.[1]?.method).toBe('PATCH');
    const updatedPayload = JSON.parse(String(fetchUpdate.mock.calls[1]?.[1]?.body)) as { body: string };
    expect(updatedPayload.body).toContain('/actions/runs/101');
    expect(updatedPayload.body).toContain('/actions/runs/100');
  });
});

describe('workflow hardening audit (.github/workflows/*.yml)', () => {
  it('ensures every workflow enforces AUTOPILOT_ENABLED, concurrency, 20-minute timeout, failure reporting, and safe git staging', async () => {
    const workflowsDir = path.resolve('.github/workflows');
    const files = (await readdir(workflowsDir)).filter((f) => f.endsWith('.yml') || f.endsWith('.yaml'));
    expect(files.length).toBeGreaterThanOrEqual(5);

    for (const file of files) {
      const content = await readFile(path.join(workflowsDir, file), 'utf8');
      const expectedTimeout =
        file === 'video.yml'
          ? 'timeout-minutes: 30'
          : file === 'queue-waiter.yml'
            ? 'timeout-minutes: 345' // long-running waiter (stays under the 6 h job limit)
            : 'timeout-minutes: 20';
      expect(content, `${file} missing AUTOPILOT_ENABLED kill switch`).toContain('AUTOPILOT_ENABLED');
      expect(content, `${file} missing concurrency group`).toContain('concurrency:');
      expect(content, `${file} missing ${expectedTimeout}`).toContain(expectedTimeout);
      expect(content, `${file} missing failure issue reporter`).toContain('npm run report:failure');
      expect(content, `${file} must not use broad git add -A or git add .`).not.toMatch(/git add\s+(?:-A|--all|\.)\b/);
    }

    expect(redactErrorMessage(new Error('Authorization: Bearer abcdefgh123456'))).toContain('[REDACTED]');
  });
});
