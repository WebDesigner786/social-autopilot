import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { fetchRunApprovals, formatGateRejectedMessage, isGateRejected } from '../src/gate-rejection.js';
import { formatDraftsReadyMessage } from '../src/notify.js';
import { runPublish } from '../src/run.js';

describe('G2: publish re-checks the kill switch after approval', () => {
  it('stops before reading drafts or posting when AUTOPILOT_ENABLED is not true, and alerts', async () => {
    const sent: string[] = [];
    const notifyFetchFn = (async (_url: string, init?: RequestInit) => {
      sent.push(String(JSON.parse(String(init?.body)).text));
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as never;
    for (const value of ['false', undefined]) {
      sent.length = 0;
      const result = await runPublish({
        statePath: 'state/does-not-matter.json',
        draftsPath: 'drafts/does-not-exist.json', // would throw if it were read
        dryRun: false,
        requireAutopilotEnabled: true,
        env: {
          ...(value === undefined ? {} : { AUTOPILOT_ENABLED: value }),
          TELEGRAM_BOT_TOKEN: 'test-bot',
          TELEGRAM_CHAT_ID: '1',
          GITHUB_SERVER_URL: 'https://github.com',
          GITHUB_REPOSITORY: 'WebDesigner786/social-autopilot',
          GITHUB_RUN_ID: '1',
        },
        notifyFetchFn,
        logger: () => {},
      });
      expect(result.killSwitchBlocked).toBe(true);
      expect(result.reports).toEqual([]);
      expect(result.stateUpdated).toBe(false);
      expect(sent.join('\n')).toMatch(/Publish stopped by kill switch[\s\S]*nothing was posted/);
    }
  });

  it('announce.yml passes the repo kill switch into the publish step', () => {
    const yml = readFileSync('.github/workflows/announce.yml', 'utf8');
    const step = yml.slice(yml.indexOf('run: npm run run:publish'), yml.indexOf('ENABLE_LINKEDIN', yml.indexOf('run: npm run run:publish')));
    expect(step).toContain('AUTOPILOT_ENABLED: ${{ vars.AUTOPILOT_ENABLED }}');
    expect(step).toContain("REQUIRE_AUTOPILOT_ENABLED: 'true'");
  });
});

describe('G4: copy fallback is visible in the Telegram approval message', () => {
  const base = {
    repoFullName: 'WebDesigner786/example',
    cardTitle: 'Example',
    cardTagline: 'Tagline',
    previewText: 'Caption',
    dryRun: false,
  } as Parameters<typeof formatDraftsReadyMessage>[0];

  it('adds a COPY FALLBACK warning with the reason', () => {
    const msg = formatDraftsReadyMessage({ ...base, copyFallbackReason: 'HTTP 429 quota exceeded' });
    expect(msg).toContain('⚠️ COPY FALLBACK');
    expect(msg).toContain('HTTP 429 quota exceeded');
  });

  it('shows nothing extra when Gemini wrote the copy', () => {
    expect(formatDraftsReadyMessage(base)).not.toContain('COPY FALLBACK');
  });
});

describe('G5: a rejected gate is reported as a decision, not a failure', () => {
  it('detects rejection from the run approvals', () => {
    expect(isGateRejected([{ state: 'rejected', comment: 'not today' }])).toBe(true);
    expect(isGateRejected([{ state: 'approved' }])).toBe(false);
    expect(isGateRejected([])).toBe(false);
  });

  it('formats a calm message that says nothing was posted', () => {
    const msg = formatGateRejectedMessage({
      workflow: 'Announce New Repos',
      runUrl: 'https://github.com/x/y/actions/runs/1',
      comment: 'not today',
    });
    expect(msg).toContain('Approval rejected');
    expect(msg).toContain('Nothing was posted');
    expect(msg).toContain('Comment: not today');
  });

  it('reads approvals via the API and returns null on errors (normal failure path then applies)', async () => {
    const calls: string[] = [];
    const ok = (async (url: string) => {
      calls.push(url);
      return new Response(JSON.stringify([{ state: 'rejected', comment: null }]), { status: 200 });
    }) as never;
    expect(await fetchRunApprovals({ repository: 'o/r', runId: '42', token: 't', fetchFn: ok })).toEqual([
      { state: 'rejected', comment: null },
    ]);
    expect(calls[0]).toBe('https://api.github.com/repos/o/r/actions/runs/42/approvals');
    const forbidden = (async () => new Response('{}', { status: 403 })) as never;
    expect(await fetchRunApprovals({ repository: 'o/r', runId: '42', token: 't', fetchFn: forbidden })).toBeNull();
    const boom = (async () => {
      throw new Error('network');
    }) as never;
    expect(await fetchRunApprovals({ repository: 'o/r', runId: '42', token: 't', fetchFn: boom })).toBeNull();
  });

  it('announce notify-failure job can read approvals', () => {
    const yml = readFileSync('.github/workflows/announce.yml', 'utf8');
    const job = yml.slice(yml.indexOf('\n  notify-failure:'));
    expect(job).toContain('actions: read');
  });
});
