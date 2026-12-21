import { describe, expect, it, vi } from 'vitest';
import { buildFailureIssueBody } from '../src/failure-issue.js';
import { buildLogExcerpt, fetchFailureDetails, LOG_EXCERPT_LINES } from '../src/failure-details.js';

const SECRET = 'li_super_secret_token_99999';
const env: NodeJS.ProcessEnv = { LINKEDIN_ACCESS_TOKEN: SECRET };

describe('failure log excerpt', () => {
  it('keeps at most 40 lines ending at the first error and redacts secrets, bearer tokens and Telegram URLs', () => {
    const raw = [
      ...Array.from({ length: 60 }, (_, i) => `2026-12-22T10:00:${String(i % 60).padStart(2, '0')}.000Z line ${i}`),
      `2026-12-22T10:01:00.000Z posting with ${SECRET} now`,
      '2026-12-22T10:01:01.000Z Authorization: Bearer abcdefghijklmnop12345',
      '2026-12-22T10:01:02.000Z GET https://api.telegram.org/bot123456:ABCDEFGHIJKLMNOP_qrs/sendMessage?access_token=EAAxxxxxxxxxxxxxxxxxxxx',
      '2026-12-22T10:01:03.000Z ##[error]Process completed with exit code 1.',
      '2026-12-22T10:01:04.000Z later noise',
    ].join('\n');
    const lines = buildLogExcerpt(raw, env);
    expect(lines.length).toBe(LOG_EXCERPT_LINES);
    expect(lines[lines.length - 1]).toBe('##[error]Process completed with exit code 1.');
    const text = lines.join('\n');
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain('abcdefghijklmnop12345');
    expect(text).not.toContain('ABCDEFGHIJKLMNOP_qrs');
    expect(text).not.toContain('EAAxxxxxxxxxxxxxxxxxxxx');
    expect(text).not.toContain('later noise');
    expect(text).toContain('[REDACTED]');
  });

  it('uses the first 40 lines when there is no error marker, and cannot break out of the code fence', () => {
    const raw = Array.from({ length: 100 }, (_, i) => (i === 3 ? 'evil ``` fence' : `l${i}`)).join('\n');
    const lines = buildLogExcerpt(raw, env);
    expect(lines).toHaveLength(40);
    expect(lines[0]).toBe('l0');
    expect(lines.join('\n')).not.toContain('```');
  });
});

describe('failure issue body', () => {
  const details = {
    workflow: 'Announce',
    job: 'publish',
    event: 'schedule',
    ref: 'main',
    runUrl: 'https://github.com/o/r/actions/runs/1',
    timestampIso: '2026-12-22T10:00:00.000Z',
  };

  it('shows the failing step and the log excerpt, and re-redacts even pre-built lines', () => {
    const body = buildFailureIssueBody({ ...details, failingStep: 'Publish approved drafts', logExcerpt: [`token ${SECRET}`, '##[error]boom'] }, null, env);
    expect(body).toContain('- **Failing step:** Publish approved drafts');
    expect(body).toContain('### Log excerpt (redacted)');
    expect(body).toContain('##[error]boom');
    expect(body).not.toContain(SECRET);
  });

  it('is unchanged when there are no extra details', () => {
    const body = buildFailureIssueBody(details, null, env);
    expect(body).not.toContain('Failing step');
    expect(body).not.toContain('Log excerpt');
  });
});

describe('fetchFailureDetails', () => {
  const jobs = { jobs: [{ id: 7, name: 'publish', conclusion: 'failure', steps: [{ name: 'Checkout', conclusion: 'success' }, { name: 'Publish approved drafts', conclusion: 'failure' }] }] };

  it('reads the failing step and the redacted log excerpt', async () => {
    const fetchFn = vi.fn(async (url: string) =>
      url.endsWith('/logs') ? new Response(`a\nb ${SECRET}\n##[error]fail`, { status: 200 }) : new Response(JSON.stringify(jobs), { status: 200 }),
    );
    const r = await fetchFailureDetails({ repository: 'o/r', runId: '1', token: 't', failedJob: 'publish', env, fetchFn: fetchFn as never });
    expect(r.failingStep).toBe('Publish approved drafts');
    expect(r.logExcerpt?.join('\n')).not.toContain(SECRET);
    expect(r.logExcerpt?.at(-1)).toBe('##[error]fail');
  });

  it('never throws: API errors, missing logs and network faults give an empty result or just the step', async () => {
    expect(await fetchFailureDetails({ repository: 'o/r', runId: '1', token: 't', fetchFn: (async () => new Response('no', { status: 403 })) as never })).toEqual({});
    expect(await fetchFailureDetails({ repository: 'o/r', runId: '1', token: 't', fetchFn: (async () => { throw new Error('net'); }) as never })).toEqual({});
    const noLog = vi.fn(async (url: string) => (url.endsWith('/logs') ? new Response('gone', { status: 404 }) : new Response(JSON.stringify(jobs), { status: 200 })));
    expect(await fetchFailureDetails({ repository: 'o/r', runId: '1', token: 't', fetchFn: noLog as never })).toEqual({ failingStep: 'Publish approved drafts' });
  });
});
