import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  decideGateAction,
  formatGateCancelled,
  formatGateReminder,
  loadGateWatchConfig,
  runGateWatch,
  type GateWatchConfig,
} from '../src/gate-watch.js';

const H = 3_600_000;
const cfg: GateWatchConfig = { remindHours: 6, repeatHours: 12, cancelHours: 72, intervalMinutes: 60 };
const since = new Date('2026-12-08T17:09:00Z');
const at = (hours: number) => new Date(since.getTime() + hours * H);

describe('decideGateAction', () => {
  it('does nothing before the first reminder', () => {
    expect(decideGateAction(since, at(0), cfg).kind).toBe('none');
    expect(decideGateAction(since, at(5.9), cfg).kind).toBe('none');
  });
  it('reminds once per window at 6 h, then every 12 h', () => {
    expect(decideGateAction(since, at(6.2), cfg).kind).toBe('remind');
    expect(decideGateAction(since, at(7.1), cfg).kind).toBe('none');
    expect(decideGateAction(since, at(18.5), cfg).kind).toBe('remind');
    expect(decideGateAction(since, at(19.5), cfg).kind).toBe('none');
    expect(decideGateAction(since, at(66.3), cfg).kind).toBe('remind');
  });
  it('an hourly job sends each reminder exactly once', () => {
    let reminders = 0;
    for (let m = 0; m < 72 * 60; m += 60) if (decideGateAction(since, new Date(since.getTime() + m * 60_000 + 7 * 60_000), cfg).kind === 'remind') reminders++;
    expect(reminders).toBe(6); // 6, 18, 30, 42, 54, 66 h
  });
  it('cancels at the cancel threshold', () => {
    const a = decideGateAction(since, at(72), cfg);
    expect(a.kind).toBe('cancel');
    expect(decideGateAction(since, at(200), cfg).kind).toBe('cancel');
  });
  it('ignores a future or invalid start time', () => {
    expect(decideGateAction(at(5), at(0), cfg).kind).toBe('none');
    expect(decideGateAction(new Date('nope'), at(0), cfg).kind).toBe('none');
  });
});

describe('loadGateWatchConfig', () => {
  it('uses defaults and reads variables', () => {
    expect(loadGateWatchConfig({})).toEqual({ remindHours: 6, repeatHours: 12, cancelHours: 72, intervalMinutes: 60 });
    expect(loadGateWatchConfig({ GATE_REMIND_HOURS: '3', GATE_CANCEL_HOURS: '24' }).cancelHours).toBe(24);
  });
  it('never cancels before the first reminder', () => {
    const c = loadGateWatchConfig({ GATE_REMIND_HOURS: '10', GATE_CANCEL_HOURS: '5' });
    expect(c.cancelHours).toBeGreaterThan(c.remindHours);
  });
  it('rejects junk values', () => {
    expect(loadGateWatchConfig({ GATE_REMIND_HOURS: '-1', GATE_CANCEL_HOURS: 'x' }).cancelHours).toBe(72);
  });
});

function fakeGitHub(opts: { waitingSince: string; cancelStatus?: number; listStatus?: number }) {
  const calls: Array<{ method: string; url: string }> = [];
  const fetchFn = (async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    calls.push({ method, url });
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
    if (url.includes('/workflows/announce.yml/runs?status=waiting')) {
      if (opts.listStatus && opts.listStatus !== 200) return json(opts.listStatus, { message: 'nope' });
      return json(200, { workflow_runs: [{ id: 42, html_url: 'https://github.com/o/r/actions/runs/42', created_at: '2026-12-08T17:02:00Z', event: 'workflow_dispatch', display_title: 'Announce' }] });
    }
    if (url.endsWith('/runs/42/jobs?per_page=50')) {
      return json(200, { jobs: [{ status: 'completed' }, { status: 'waiting', created_at: opts.waitingSince }] });
    }
    if (url.endsWith('/runs/42/cancel') && method === 'POST') return json(opts.cancelStatus ?? 202, {});
    return json(404, {});
  }) as typeof fetch;
  return { fetchFn, calls };
}

describe('runGateWatch', () => {
  const api = (fetchFn: typeof fetch) => ({ repository: 'o/r', token: 't', fetchFn });

  it('reminds with the run link and never cancels early', async () => {
    const gh = fakeGitHub({ waitingSince: since.toISOString() });
    const sent: string[] = [];
    const r = await runGateWatch({ api: api(gh.fetchFn), now: at(6.5), cfg, notify: async (t) => sent.push(t), logger: () => {} });
    expect(r[0]?.action).toBe('remind');
    expect(sent[0]).toContain('https://github.com/o/r/actions/runs/42');
    expect(sent[0]).toContain('every later announcement is blocked');
    expect(gh.calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('uses the waiting job time, not the run start time', async () => {
    const gh = fakeGitHub({ waitingSince: at(10).toISOString() }); // gate reached 10 h after `since`
    const r = await runGateWatch({ api: api(gh.fetchFn), now: at(16.5), cfg, notify: async () => {}, logger: () => {} });
    expect(r[0]?.action).toBe('remind'); // 6.5 h of waiting
  });

  it('cancels a stale gate, tells Telegram, and never approves', async () => {
    const gh = fakeGitHub({ waitingSince: since.toISOString() });
    const sent: string[] = [];
    const r = await runGateWatch({ api: api(gh.fetchFn), now: at(73), cfg, notify: async (t) => sent.push(t), logger: () => {} });
    expect(r[0]).toMatchObject({ action: 'cancel', cancelled: true });
    expect(sent[0]).toContain('Nothing was posted');
    const posts = gh.calls.filter((c) => c.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(posts[0]?.url).toMatch(/\/runs\/42\/cancel$/);
    expect(gh.calls.some((c) => /pending_deployments|reviews|approve/.test(c.url))).toBe(false);
  });

  it('reports a failed cancel clearly', async () => {
    const gh = fakeGitHub({ waitingSince: since.toISOString(), cancelStatus: 409 });
    const sent: string[] = [];
    const r = await runGateWatch({ api: api(gh.fetchFn), now: at(80), cfg, notify: async (t) => sent.push(t), logger: () => {} });
    expect(r[0]?.cancelled).toBe(false);
    expect(sent[0]).toContain('Could not cancel');
  });

  it('dry run sends and cancels nothing', async () => {
    const gh = fakeGitHub({ waitingSince: since.toISOString() });
    const sent: string[] = [];
    const r = await runGateWatch({ api: api(gh.fetchFn), now: at(90), cfg, dryRun: true, notify: async (t) => sent.push(t), logger: () => {} });
    expect(r[0]?.action).toBe('cancel');
    expect(sent).toHaveLength(0);
    expect(gh.calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('throws when GitHub cannot be read (the job fails visibly)', async () => {
    const gh = fakeGitHub({ waitingSince: since.toISOString(), listStatus: 403 });
    await expect(runGateWatch({ api: api(gh.fetchFn), now: at(1), cfg, notify: async () => {}, logger: () => {} })).rejects.toThrow('HTTP 403');
  });
});

describe('messages', () => {
  const run = { id: 1, htmlUrl: 'https://x/1', waitingSince: since, event: 'schedule', title: '' };
  it('are plain and say what happens next', () => {
    expect(formatGateReminder(run, { kind: 'remind', waitedHours: 30, cancelInHours: 42 })).toContain('cancelled in about 42 h');
    expect(formatGateCancelled(run, 73, true)).toContain('next Announce picks it up again');
  });
});

describe('workflow', () => {
  const yml = readFileSync('.github/workflows/gate-watch.yml', 'utf8');
  it('runs hourly with only the permissions it needs and no platform secrets', () => {
    expect(yml).toMatch(/cron: '\d+ \* \* \* \*'/);
    expect(yml).toContain('actions: write');
    expect(yml).not.toMatch(/META_|LINKEDIN_|YOUTUBE_|GEMINI_/);
    expect(yml).not.toContain('environment:');
    expect(yml).toContain('npm run gate:watch');
  });
});
