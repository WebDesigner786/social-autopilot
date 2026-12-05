import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { computeQueueWait, effectiveDueMs, QUEUE_WAIT_MARGIN_MS } from '../src/queue-wait.js';

const NOW = Date.parse('2026-12-05T15:00:00.000Z');
const min = 60_000;
const item = (id: string, dueAt: string, status = 'pending', nextRetryAt?: string) => ({
  id,
  status,
  dueAt,
  ...(nextRetryAt ? { nextRetryAt } : {}),
});

describe('computeQueueWait (sleep until due)', () => {
  it('waits until the next pending item is due when it is within the hour', () => {
    // The real wave-2 item from 2026-12-05: due 15:06 UTC (20:06 PKT).
    const d = computeQueueWait([item('autopilot-live-test-linkedin-ur-w2-62af89', '2026-12-05T15:06:00.000Z')], NOW);
    expect(d.waitMs).toBe(6 * min + QUEUE_WAIT_MARGIN_MS);
    expect(d.itemId).toBe('autopilot-live-test-linkedin-ur-w2-62af89');
  });

  it('processes immediately when something is already due', () => {
    const d = computeQueueWait(
      [item('a', '2026-12-05T14:59:00.000Z'), item('b', '2026-12-05T15:10:00.000Z')],
      NOW,
    );
    expect(d.waitMs).toBe(0);
    expect(d.reason).toMatch(/already due/);
  });

  it('does not wait for items beyond the window, or for non-pending items', () => {
    expect(computeQueueWait([item('far', '2026-12-05T16:30:00.000Z')], NOW).waitMs).toBe(0);
    expect(
      computeQueueWait(
        [
          item('done', '2026-12-05T15:05:00.000Z', 'done'),
          item('cancelled', '2026-12-05T15:05:00.000Z', 'cancelled'),
          item('skipped', '2026-12-05T15:05:00.000Z', 'skipped'),
        ],
        NOW,
      ).waitMs,
    ).toBe(0);
    expect(computeQueueWait([], NOW).reason).toBe('no pending items');
    // max wait 0 (manual dispatch) never waits
    expect(computeQueueWait([item('soon', '2026-12-05T15:01:00.000Z')], NOW, 0).waitMs).toBe(0);
  });

  it('uses the later of dueAt and nextRetryAt, like queue processing', () => {
    const retry = item('r', '2026-12-05T14:00:00.000Z', 'pending', '2026-12-05T15:20:00.000Z');
    expect(effectiveDueMs(retry)).toBe(Date.parse('2026-12-05T15:20:00.000Z'));
    const d = computeQueueWait([retry], NOW);
    expect(d.waitMs).toBe(20 * min + QUEUE_WAIT_MARGIN_MS);
  });

  it('picks the earliest of several upcoming items and ignores unparseable dates', () => {
    const d = computeQueueWait(
      [item('x', 'not-a-date'), item('late', '2026-12-05T15:40:00.000Z'), item('early', '2026-12-05T15:12:00.000Z')],
      NOW,
    );
    expect(d.itemId).toBe('early');
  });
});

describe('queue.yml scheduling', () => {
  const yml = readFileSync('.github/workflows/queue.yml', 'utf8');

  it('runs every 30 minutes at odd minutes', () => {
    expect(yml).toContain("- cron: '17,47 * * * *'");
    expect(yml).not.toContain("cron: '0 */2 * * *'");
  });

  it('waits in a job that does not hold the queue concurrency group', () => {
    const waitJob = yml.slice(yml.indexOf('\n  wait:'), yml.indexOf('\n  process-queue:'));
    expect(waitJob).toContain('npm run -s queue:wait');
    expect(waitJob).not.toContain('concurrency');
    expect(waitJob).toContain('contents: read');
    // manual dispatch never waits
    expect(waitJob).toContain("github.event_name == 'workflow_dispatch' && '0' || '60'");
  });

  it('keeps the concurrency guard on the publishing job, after the wait', () => {
    const proc = yml.slice(yml.indexOf('\n  process-queue:'), yml.indexOf('\n  notify-failure:'));
    expect(proc).toContain('needs: [gate, wait]');
    expect(proc).toMatch(/concurrency:\s+group: social-autopilot-queue\s+cancel-in-progress: false/);
    // the checkout happens inside process-queue, i.e. after waiting, so cancellations are seen
    expect(proc).toContain('uses: actions/checkout@v4');
  });
});
