import { mkdtemp, readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { loadQueue, processQueue, saveQueue, type QueueItem } from '../src/queue.js';
import {
  decideWaiterStep,
  fetchLatestWorkflowRunStartMs,
  findOverdueItems,
  formatQueueOverdueMessage,
  parseAlertedIds,
  runQueueWaiter,
  WAITER_DUE_MARGIN_MS,
  WAITER_POLL_MS,
  type WaiterItem,
} from '../src/queue-waiter.js';
import { saveState } from '../src/state.js';

const min = 60_000;
const T = (iso: string) => Date.parse(iso);
// The real overdue item of 2026-12-05: due 18:39 UTC (23:39 PKT); last queue run before it 16:33 UTC.
const EN_W2: WaiterItem = {
  id: 'autopilot-live-test-instagram-en-w2-ffbd1b',
  repo: 'autopilot-live-test',
  platform: 'instagram',
  language: 'en',
  status: 'pending',
  dueAt: '2026-12-05T18:39:00.000Z',
};
const LAST_QUEUE_RUN = T('2026-12-05T16:33:34Z');

describe('decideWaiterStep', () => {
  it('sleeps in poll-sized steps until the next item is due', () => {
    const now = T('2026-12-05T17:30:00Z');
    const step = decideWaiterStep({ items: [EN_W2], nowMs: now, lastQueueRunStartedMs: LAST_QUEUE_RUN, jobStartedMs: now });
    expect(step).toMatchObject({ kind: 'sleep', ms: WAITER_POLL_MS, nextItemId: EN_W2.id });
    const close = T('2026-12-05T18:37:00Z');
    expect(
      decideWaiterStep({ items: [EN_W2], nowMs: close, lastQueueRunStartedMs: LAST_QUEUE_RUN, jobStartedMs: now }),
    ).toMatchObject({ kind: 'sleep', ms: 2 * min + WAITER_DUE_MARGIN_MS });
  });

  it('dispatches the queue as soon as an item is due that no queue run has seen', () => {
    const step = decideWaiterStep({
      items: [EN_W2],
      nowMs: T('2026-12-05T18:39:05Z'),
      lastQueueRunStartedMs: LAST_QUEUE_RUN,
      jobStartedMs: T('2026-12-05T17:30:00Z'),
    });
    expect(step).toMatchObject({ kind: 'dispatch-queue', itemIds: [EN_W2.id] });
  });

  it('does not loop on items a queue run already saw (e.g. platform disabled): exits instead', () => {
    const step = decideWaiterStep({
      items: [EN_W2],
      nowMs: T('2026-12-05T19:00:00Z'),
      lastQueueRunStartedMs: T('2026-12-05T18:40:00Z'),
      jobStartedMs: T('2026-12-05T18:45:00Z'),
    });
    expect(step.kind).toBe('exit');
  });

  it('respects nextRetryAt, ignores cancelled/done items, exits when nothing is pending', () => {
    const retry = { ...EN_W2, nextRetryAt: '2026-12-05T19:30:00.000Z' };
    expect(
      decideWaiterStep({ items: [retry], nowMs: T('2026-12-05T19:00:00Z'), lastQueueRunStartedMs: null, jobStartedMs: T('2026-12-05T19:00:00Z') }),
    ).toMatchObject({ kind: 'sleep' });
    for (const status of ['cancelled', 'done', 'skipped', 'failed']) {
      expect(
        decideWaiterStep({ items: [{ ...EN_W2, status }], nowMs: T('2026-12-05T19:00:00Z'), lastQueueRunStartedMs: null, jobStartedMs: 0 }),
      ).toMatchObject({ kind: 'exit', reason: 'no pending queue items' });
    }
  });

  it('re-dispatches itself before the 5h30 job budget runs out', () => {
    const started = T('2026-12-05T10:00:00Z');
    const step = decideWaiterStep({
      items: [{ ...EN_W2, dueAt: '2026-12-06T14:00:00.000Z' }],
      nowMs: started + 328 * min,
      lastQueueRunStartedMs: LAST_QUEUE_RUN,
      jobStartedMs: started,
    });
    expect(step.kind).toBe('redispatch-self');
  });
});

describe('overdue alerts (> 45 min past due, once per item)', () => {
  it('finds items more than 45 min late that were not alerted yet', () => {
    expect(findOverdueItems([EN_W2], T('2026-12-05T19:24:00Z'))).toEqual([]); // 45 min: not yet
    expect(findOverdueItems([EN_W2], T('2026-12-05T19:25:00Z'))).toEqual([{ item: EN_W2, minutesLate: 46 }]);
    expect(findOverdueItems([EN_W2], T('2026-12-05T20:00:00Z'), new Set([EN_W2.id]))).toEqual([]);
    expect(findOverdueItems([{ ...EN_W2, overdueAlertedAt: '2026-12-05T19:30:00Z' }], T('2026-12-05T20:00:00Z'))).toEqual([]);
    expect(findOverdueItems([{ ...EN_W2, status: 'cancelled' }], T('2026-12-05T20:00:00Z'))).toEqual([]);
  });

  it('formats a clear message', () => {
    const msg = formatQueueOverdueMessage(EN_W2, 69, 'https://github.com/x/y/actions/runs/1');
    expect(msg).toContain('Queue item overdue: instagram:en for autopilot-live-test');
    expect(msg).toContain('69 min late');
    expect(parseAlertedIds(' a, ,b ')).toEqual(new Set(['a', 'b']));
  });
});

describe('runQueueWaiter loop', () => {
  function harness(startIso: string, queueStates: WaiterItem[][], lastRun: number | null = LAST_QUEUE_RUN) {
    let now = T(startIso);
    let reads = 0;
    const dispatched: Array<{ file: string; inputs: Record<string, string> }> = [];
    const notified: string[] = [];
    const deps = {
      readQueueItems: async () => queueStates[Math.min(reads++, queueStates.length - 1)]!,
      lastQueueRunStartedMs: async () => lastRun,
      dispatchWorkflow: async (file: string, inputs: Record<string, string>) => {
        dispatched.push({ file, inputs });
      },
      notify: async (t: string) => {
        notified.push(t);
      },
      sleep: async (ms: number) => {
        now += ms;
      },
      now: () => now,
      log: () => {},
      alerted: new Set<string>(),
      dryRun: false,
    };
    return { deps, dispatched, notified };
  }

  it("tonight's scenario: started at 17:30 UTC, dispatches the queue right after 18:39 UTC", async () => {
    const h = harness('2026-12-05T17:30:00Z', [[EN_W2]]);
    const out = await runQueueWaiter(h.deps);
    expect(out.step.kind).toBe('dispatch-queue');
    expect(h.dispatched).toEqual([{ file: 'queue.yml', inputs: { dry_run: 'false', overdue_alerted: '' } }]);
    expect(h.notified).toEqual([]);
  });

  it('sees a cancellation between polls and exits without dispatching', async () => {
    const h = harness('2026-12-05T17:30:00Z', [[EN_W2], [EN_W2], [{ ...EN_W2, status: 'cancelled' }]]);
    const out = await runQueueWaiter(h.deps);
    expect(out.step.kind).toBe('exit');
    expect(h.dispatched).toEqual([]);
  });

  it('alerts once for an overdue item and carries the ID to the queue run', async () => {
    const h = harness('2026-12-05T19:47:00Z', [[EN_W2]]);
    await runQueueWaiter(h.deps);
    expect(h.notified).toHaveLength(1);
    expect(h.notified[0]).toContain('68 min late');
    expect(h.dispatched[0]).toEqual({ file: 'queue.yml', inputs: { dry_run: 'false', overdue_alerted: EN_W2.id } });
  });

  it('dry run decides once and never dispatches, sleeps or alerts', async () => {
    const h = harness('2026-12-05T19:47:00Z', [[EN_W2]]);
    const out = await runQueueWaiter({ ...h.deps, dryRun: true });
    expect(out.iterations).toBe(1);
    expect(h.dispatched).toEqual([]);
    expect(h.notified).toEqual([]);
  });

  it('rehearsal really waits and dispatches, but only a dry-run queue run, and never sends alerts', async () => {
    const h = harness('2026-12-05T17:30:00Z', [[EN_W2]]);
    const logs: string[] = [];
    const out = await runQueueWaiter({ ...h.deps, rehearsal: true, log: (m: string) => logs.push(m) });
    expect(out.step.kind).toBe('dispatch-queue');
    expect(out.iterations).toBeGreaterThan(1);
    expect(h.dispatched).toEqual([
      { file: 'queue.yml', inputs: { dry_run: 'true', rehearse_waiter: 'true', overdue_alerted: '' } },
    ]);
    const late = harness('2026-12-05T19:47:00Z', [[EN_W2]]);
    await runQueueWaiter({ ...late.deps, rehearsal: true, log: (m: string) => logs.push(m) });
    expect(late.notified).toEqual([]);
    expect(logs.some((l) => l.startsWith('[REHEARSAL][queue-waiter] Would send overdue alert'))).toBe(true);
    expect(late.dispatched[0]!.inputs.dry_run).toBe('true');
  });

  it('rehearsal re-dispatches itself as a rehearsal', async () => {
    const far: WaiterItem = { ...EN_W2, dueAt: '2026-12-06T05:00:00.000Z' };
    const h = harness('2026-12-05T17:30:00Z', [[far]]);
    const out = await runQueueWaiter({ ...h.deps, rehearsal: true });
    expect(out.step.kind).toBe('redispatch-self');
    expect(h.dispatched).toEqual([{ file: 'queue-waiter.yml', inputs: { alerted: '', rehearsal: 'true' } }]);
  });
});

describe('fetchLatestWorkflowRunStartMs', () => {
  it('filters by the waiter branch so runs on other branches never count as seen', async () => {
    const urls: string[] = [];
    const ms = await fetchLatestWorkflowRunStartMs({
      repository: 'o/r',
      token: 't',
      workflowFile: 'queue.yml',
      branch: 'e2e/waiter',
      fetchFn: async (url: string) => {
        urls.push(url);
        return new Response(JSON.stringify({ workflow_runs: [{ created_at: '2026-12-05T16:33:34Z' }] }), {
          status: 200,
        });
      },
    });
    expect(urls[0]).toContain('runs?per_page=1&branch=e2e%2Fwaiter');
    expect(ms).toBe(T('2026-12-05T16:33:34Z'));
  });
});

describe('queue processor overdue alert is persisted once per item', () => {
  it('alerts once, records overdueAlertedAt, and does not re-send for waiter-alerted IDs', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'sa-overdue-'));
    const queuePath = path.join(dir, 'queue.json');
    const statePath = path.join(dir, 'posted.json');
    await saveState(statePath, {
      '1483990471': { name: 'autopilot-live-test', announcedAt: '2026-12-05T17:28:00.000Z', platforms: { instagram: 'ok' } },
    });
    const base = {
      repo: 'autopilot-live-test',
      repoId: 1483990471,
      fullName: 'WebDesigner786/autopilot-live-test',
      platform: 'instagram',
      language: 'en',
      format: 'video',
      dueAt: '2026-12-05T18:39:00.000Z',
      status: 'pending',
      attempts: 0,
      createdAt: '2026-12-05T17:28:00.000Z',
      wave: 2,
      caption: 'x',
    };
    await saveQueue(queuePath, {
      version: 1,
      items: [
        { ...base, id: 'a-overdue' },
        { ...base, id: 'b-waiter-alerted', language: 'ur' },
      ] as unknown as QueueItem[],
    });
    const sent: string[] = [];
    const notifyFetchFn = (async (_u: string, init?: RequestInit) => {
      sent.push(String(JSON.parse(String(init?.body)).text));
      return new Response('{"ok":true}', { status: 200 });
    }) as never;
    const publish = vi.fn();
    const env = {
      ENABLE_INSTAGRAM: 'false', // platform disabled: items stay pending (the "stuck" case)
      POSTING_WINDOW_LOCAL: '00:00-23:59',
      TELEGRAM_BOT_TOKEN: 'test-bot',
      TELEGRAM_CHAT_ID: '1',
      QUEUE_OVERDUE_ALERTED_IDS: 'b-waiter-alerted',
    };
    const platforms = [{ name: 'instagram', envFlag: 'ENABLE_INSTAGRAM', isEnabled: () => false, publish }] as never;
    for (const nowIso of ['2026-12-05T19:47:00.000Z', '2026-12-05T20:47:00.000Z']) {
      await processQueue({ queuePath, statePath, dryRun: false, nowIso, env, platforms, notifyFetchFn, skipRepos: { names: new Set<string>(), source: 'test' }, logger: () => {} });
    }
    const overdueAlerts = sent.filter((t) => t.includes('Queue item overdue'));
    expect(overdueAlerts).toHaveLength(1);
    expect(overdueAlerts[0]).toContain('"a-overdue"');
    const q = await loadQueue(queuePath);
    expect(q.items.every((i) => i.overdueAlertedAt === '2026-12-05T19:47:00.000Z')).toBe(true);
    expect(publish).not.toHaveBeenCalled();
    expect(JSON.parse(await readFile(queuePath, 'utf8')).items[0].status).toBe('pending');
  });
});

describe('workflow wiring', () => {
  const waiter = readFileSync('.github/workflows/queue-waiter.yml', 'utf8');
  const queue = readFileSync('.github/workflows/queue.yml', 'utf8');
  const announce = readFileSync('.github/workflows/announce.yml', 'utf8');

  it('waiter: GITHUB_TOKEN only, kill switch gate, single instance, under the 6h job limit', () => {
    expect(waiter).toContain('actions: write');
    expect(waiter).toContain('GITHUB_TOKEN: ${{ github.token }}');
    expect(waiter).toMatch(/group: social-autopilot-queue-waiter-\$\{\{ github\.ref_name \}\}\s+cancel-in-progress: true/);
    expect(waiter).toContain("needs.gate.outputs.enabled == 'true'");
    expect(waiter).toContain('timeout-minutes: 345');
    expect(waiter).not.toContain('schedule:');
    expect(waiter.match(/secrets\.[A-Z_]+/g)?.sort()).toEqual(
      ['secrets.GITHUB_TOKEN', 'secrets.TELEGRAM_BOT_TOKEN', 'secrets.TELEGRAM_BOT_TOKEN', 'secrets.TELEGRAM_CHAT_ID', 'secrets.TELEGRAM_CHAT_ID'].sort(),
    );
  });

  it('queue runs and Announce start the waiter; the queue cron stays as backup', () => {
    expect(queue).toContain("- cron: '17,47 * * * *'");
    expect(queue).toContain('npm run -s queue:kick-waiter');
    expect(queue).toContain('QUEUE_OVERDUE_ALERTED_IDS: ${{ inputs.overdue_alerted');
    // A dry run starts the waiter only when explicitly rehearsing it.
    expect(queue).toContain("(steps.mode.outputs.dry_run != 'true' || inputs.rehearse_waiter)");
    expect(waiter).toContain("WAITER_REHEARSAL: ${{ inputs.rehearsal && 'true' || 'false' }}");
    expect(announce).toContain('npm run -s queue:kick-waiter');
    const publishJob = announce.slice(announce.indexOf('\n  publish:'), announce.indexOf('\n  notify-failure:'));
    expect(publishJob).toContain('actions: write');
  });
});
