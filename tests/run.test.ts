import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GitHubRepo } from '../src/github.js';
import {
  ALL_PLATFORMS,
  type PlatformName,
  type PlatformPublisher,
} from '../src/platforms/index.js';
import {
  parseForcedRepoInput,
  resolveXText,
  runPrepare,
  runPublish,
} from '../src/run.js';
import { loadState, saveState, StateNotInitializedError } from '../src/state.js';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'social-autopilot-run-'));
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

function makeGitHubRepo(overrides: Partial<GitHubRepo> = {}): GitHubRepo {
  return {
    id: 501,
    name: 'launch-app',
    full_name: 'WebDesigner786/launch-app',
    html_url: 'https://github.com/WebDesigner786/launch-app',
    description: 'A TypeScript project with a live deployment.',
    homepage: 'https://launch-app.vercel.app',
    private: false,
    fork: false,
    archived: false,
    topics: ['typescript', 'react'],
    language: 'TypeScript',
    default_branch: 'main',
    created_at: '2026-11-28T00:00:00Z',
    pushed_at: '2026-11-28T00:00:00Z',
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

describe('run pure helpers', () => {
  it('resolves {{LINK}} placeholder in X text and parses forced repo inputs', () => {
    expect(resolveXText('Check out my project {{LINK}}', 'https://demo.vercel.app')).toBe(
      'Check out my project https://demo.vercel.app',
    );
    expect(parseForcedRepoInput('my-app', 'WebDesigner786')).toEqual({
      owner: 'WebDesigner786',
      repoName: 'my-app',
    });
    expect(parseForcedRepoInput('other/repo', 'WebDesigner786')).toEqual({
      owner: 'other',
      repoName: 'repo',
    });
  });
});

describe('runPrepare & runPublish pipeline', () => {
  it('prepares at most 1 candidate, writes drafts.json + step summary + outputs, and leaves state untouched', async () => {
    const dir = await makeTempDir();
    const statePath = path.join(dir, 'state', 'posted.json');
    const draftsPath = path.join(dir, 'drafts.json');
    const cardsDir = path.join(dir, 'cards');
    const summaryPath = path.join(dir, 'step-summary.md');
    const outputPath = path.join(dir, 'github-output.txt');

    await saveState(statePath, {
      '100': { name: 'old-repo', announcedAt: '2026-11-01T00:00:00.000Z' },
    });

    const repo1 = makeGitHubRepo({ id: 501, name: 'first-new-app', full_name: 'WebDesigner786/first-new-app' });
    const repo2 = makeGitHubRepo({ id: 502, name: 'second-new-app', full_name: 'WebDesigner786/second-new-app' });
    const fetchFn = makeMockGitHubFetch([repo1, repo2]);

    const prep = await runPrepare({
      username: 'WebDesigner786',
      statePath,
      draftsPath,
      cardsDir,
      briefsDir: path.join(dir, 'briefs'),
      cardsRepo: 'WebDesigner786/social-autopilot',
      cardsBranch: 'main',
      dryRun: false,
      fetchFn,
      stepSummaryPath: summaryPath,
      githubOutputPath: outputPath,
      logger: () => {},
    });

    expect(prep.hasDraft).toBe(true);
    expect(prep.drafts.items).toHaveLength(1);
    expect(prep.drafts.items[0]?.repo.name).toBe('first-new-app');
    expect(prep.drafts.items[0]?.cards.written).toBe(true);

    // State MUST NOT be modified during prepare
    const stateAfterPrepare = await loadState(statePath);
    expect(stateAfterPrepare['501']).toBeUndefined();

    // Summary includes all 4 platform drafts and card links
    const summary = await readFile(summaryPath, 'utf8');
    expect(summary).toContain('LinkedIn Draft');
    expect(summary).toContain('Facebook Draft');
    expect(summary).toContain('Instagram Draft');
    expect(summary).toContain('X Draft');
    expect(summary).toContain('portrait.jpg');
    expect(summary).toContain('landscape.jpg');

    // Outputs set has_draft=true
    const outputs = await readFile(outputPath, 'utf8');
    expect(outputs).toContain('has_draft=true');
    expect(outputs).toContain('repo_name=first-new-app');
  });

  it('isolates platform failures, records per-platform status, and is idempotent on re-run', async () => {
    const dir = await makeTempDir();
    const statePath = path.join(dir, 'state', 'posted.json');
    const draftsPath = path.join(dir, 'drafts.json');
    const cardsDir = path.join(dir, 'cards');

    await saveState(statePath, {
      '100': { name: 'old-repo', announcedAt: '2026-11-01T00:00:00.000Z' },
    });

    const repo = makeGitHubRepo({ id: 777, name: 'resilient-app', full_name: 'WebDesigner786/resilient-app' });
    const fetchFn = makeMockGitHubFetch([repo]);

    await runPrepare({
      username: 'WebDesigner786',
      statePath,
      draftsPath,
      cardsDir,
      briefsDir: path.join(dir, 'briefs'),
      cardsRepo: 'WebDesigner786/social-autopilot',
      cardsBranch: 'main',
      dryRun: true,
      fetchFn,
      logger: () => {},
    });

    let facebookShouldFail = true;
    const callCounts: Record<PlatformName, number> = {
      linkedin: 0,
      facebook: 0,
      instagram: 0,
      x: 0,
      youtube: 0,
    };

    const customPlatforms: PlatformPublisher[] = ALL_PLATFORMS.map((base) => ({
      name: base.name,
      envFlag: base.envFlag,
      isEnabled: (env) => base.isEnabled(env),
      async publish(_payload, opts) {
        callCounts[base.name] += 1;
        if (base.name === 'facebook' && facebookShouldFail) {
          throw new Error('Meta API token expired');
        }
        return {
          status: 'ok',
          dryRun: opts.dryRun,
          detail: opts.dryRun ? 'dry-run' : 'mock published',
        };
      },
    }));

    const env: NodeJS.ProcessEnv = {
      ENABLE_LINKEDIN: 'true',
      ENABLE_FACEBOOK: 'true',
      ENABLE_INSTAGRAM: 'true',
      ENABLE_X: 'false',
    };

    // First publish: Facebook fails, LinkedIn and Instagram succeed, X is disabled
    const firstRun = await runPublish({
      mediaReady: false,
      statePath,
      draftsPath,
      dryRun: false,
      env,
      platforms: customPlatforms,
      logger: () => {},
    });

    expect(firstRun.hasFailures).toBe(true);
    expect(firstRun.stateUpdated).toBe(true);
    expect(callCounts).toEqual({ linkedin: 1, facebook: 1, instagram: 1, x: 0, youtube: 0 });

    const stateAfterFirst = await loadState(statePath);
    expect(stateAfterFirst['777']?.platforms).toEqual({
      linkedin: 'ok',
      facebook: 'failed: Meta API token expired',
      instagram: 'ok',
    });

    // Re-run prepare automatically selects the partially-failed repo for retry
    const retryPrep = await runPrepare({
      username: 'WebDesigner786',
      statePath,
      draftsPath,
      cardsDir,
      briefsDir: path.join(dir, 'briefs'),
      cardsRepo: 'WebDesigner786/social-autopilot',
      cardsBranch: 'main',
      dryRun: true,
      env,
      platforms: customPlatforms,
      fetchFn,
      logger: () => {},
    });

    expect(retryPrep.hasDraft).toBe(true);
    expect(retryPrep.drafts.items[0]?.selectionReason).toBe('retry-failed-platforms');
    expect(retryPrep.drafts.items[0]?.alreadySucceededPlatforms).toEqual(['linkedin', 'instagram']);

    // Second publish: Facebook succeeds now; LinkedIn & Instagram MUST NOT be called again
    facebookShouldFail = false;
    const secondRun = await runPublish({
      mediaReady: false,
      statePath,
      draftsPath,
      dryRun: false,
      env,
      platforms: customPlatforms,
      logger: () => {},
    });

    expect(secondRun.hasFailures).toBe(false);
    expect(callCounts).toEqual({ linkedin: 1, facebook: 2, instagram: 1, x: 0, youtube: 0 });

    const stateAfterSecond = await loadState(statePath);
    expect(stateAfterSecond['777']?.platforms).toEqual({
      linkedin: 'ok',
      facebook: 'ok',
      instagram: 'ok',
    });
  });

  it('supports forcedRepo and keeps state untouched during DRY_RUN=true publish', async () => {
    const dir = await makeTempDir();
    const statePath = path.join(dir, 'state', 'posted.json');
    const draftsPath = path.join(dir, 'drafts.json');
    const cardsDir = path.join(dir, 'cards');

    // Repo is already baselined and has no homepage, yet forcedRepo still prepares it
    await saveState(statePath, {
      '900': { name: 'forced-demo', announcedAt: '2026-11-01T00:00:00.000Z' },
    });

    const repo = makeGitHubRepo({
      id: 900,
      name: 'forced-demo',
      full_name: 'WebDesigner786/forced-demo',
      homepage: null,
    });
    const fetchFn = makeMockGitHubFetch([repo]);

    const prep = await runPrepare({
      username: 'WebDesigner786',
      statePath,
      draftsPath,
      cardsDir,
      briefsDir: path.join(dir, 'briefs'),
      cardsRepo: 'WebDesigner786/social-autopilot',
      cardsBranch: 'main',
      dryRun: true,
      forcedRepo: 'forced-demo',
      fetchFn,
      logger: () => {},
    });

    expect(prep.hasDraft).toBe(true);
    expect(prep.drafts.items[0]?.selectionReason).toBe('forced');

    const logs: string[] = [];
    const pub = await runPublish({
      mediaReady: false,
      statePath,
      draftsPath,
      dryRun: true,
      env: { ENABLE_LINKEDIN: 'true', ENABLE_X: 'true' },
      logger: (m) => logs.push(m),
    });

    expect(pub.hasFailures).toBe(false);
    expect(pub.stateUpdated).toBe(false);
    expect(logs.some((line) => line.includes('[DRY_RUN][linkedin]'))).toBe(true);
    expect(logs.some((line) => line.includes('[DRY_RUN][x]'))).toBe(true);

    // State was not mutated in DRY_RUN mode
    const stateAfterDryRun = await loadState(statePath);
    expect(stateAfterDryRun['900']?.platforms).toBeUndefined();
  });

  it('leaves a repo unrecorded when all platforms are skipped (disabled or dry-run) or none return ok, so it is picked up again later', async () => {
    const dir = await makeTempDir();
    const statePath = path.join(dir, 'state', 'posted.json');
    const draftsPath = path.join(dir, 'drafts.json');
    const cardsDir = path.join(dir, 'cards');

    await saveState(statePath, {
      '100': { name: 'old-repo', announcedAt: '2026-11-01T00:00:00.000Z' },
    });

    const repo = makeGitHubRepo({
      id: 808,
      name: 'unrecorded-candidate',
      full_name: 'WebDesigner786/unrecorded-candidate',
    });
    const fetchFn = makeMockGitHubFetch([repo]);

    await runPrepare({
      username: 'WebDesigner786',
      statePath,
      draftsPath,
      cardsDir,
      briefsDir: path.join(dir, 'briefs'),
      cardsRepo: 'WebDesigner786/social-autopilot',
      cardsBranch: 'main',
      dryRun: true,
      fetchFn,
      logger: () => {},
    });

    // 1) All platforms disabled (live mode): must NOT record repo in state/posted.json
    const allDisabled = await runPublish({
      mediaReady: false,
      statePath,
      draftsPath,
      dryRun: false,
      env: {
        ENABLE_LINKEDIN: 'false',
        ENABLE_FACEBOOK: 'false',
        ENABLE_INSTAGRAM: 'false',
        ENABLE_X: 'false',
      },
      logger: () => {},
    });

    expect(allDisabled.hasFailures).toBe(false);
    expect(allDisabled.stateUpdated).toBe(false);
    expect((await loadState(statePath))['808']).toBeUndefined();

    // 2) Enabled platform returns dryRun: true even when global dryRun is false: must NOT record repo
    const perPlatformDryRun: PlatformPublisher[] = [
      {
        name: 'linkedin',
        envFlag: 'ENABLE_LINKEDIN',
        isEnabled: () => true,
        async publish() {
          return { status: 'ok', dryRun: true, detail: 'platform-level dry-run' };
        },
      },
    ];
    const dryRunPlatformResult = await runPublish({
      mediaReady: false,
      statePath,
      draftsPath,
      dryRun: false,
      env: { ENABLE_LINKEDIN: 'true' },
      platforms: perPlatformDryRun,
      logger: () => {},
    });

    expect(dryRunPlatformResult.hasFailures).toBe(false);
    expect(dryRunPlatformResult.stateUpdated).toBe(false);
    expect(dryRunPlatformResult.reports[0]?.results[0]?.action).toBe('dry-run');
    expect((await loadState(statePath))['808']).toBeUndefined();

    // 3) All enabled platforms fail (zero live "ok"): must NOT record repo as announced
    const allFailingPlatforms: PlatformPublisher[] = [
      {
        name: 'linkedin',
        envFlag: 'ENABLE_LINKEDIN',
        isEnabled: () => true,
        async publish() {
          throw new Error('LinkedIn 503');
        },
      },
    ];
    const allFailedResult = await runPublish({
      mediaReady: false,
      statePath,
      draftsPath,
      dryRun: false,
      env: { ENABLE_LINKEDIN: 'true' },
      platforms: allFailingPlatforms,
      logger: () => {},
    });

    expect(allFailedResult.hasFailures).toBe(true);
    expect(allFailedResult.stateUpdated).toBe(false);
    expect(allFailedResult.reports[0]?.results[0]?.stateStatus).toBeUndefined();
    expect((await loadState(statePath))['808']).toBeUndefined();

    // Subsequent prepare still picks up the unrecorded repo as a new candidate
    const nextPrepare = await runPrepare({
      username: 'WebDesigner786',
      statePath,
      draftsPath,
      cardsDir,
      briefsDir: path.join(dir, 'briefs'),
      cardsRepo: 'WebDesigner786/social-autopilot',
      cardsBranch: 'main',
      dryRun: true,
      fetchFn,
      logger: () => {},
    });

    expect(nextPrepare.hasDraft).toBe(true);
    expect(nextPrepare.drafts.items[0]?.repo.id).toBe(808);
    expect(nextPrepare.drafts.items[0]?.selectionReason).toBe('new-candidate');
  });

  it('refuses to run prepare when state/posted.json does not exist', async () => {
    const dir = await makeTempDir();
    await expect(
      runPrepare({
        statePath: path.join(dir, 'state', 'posted.json'),
        draftsPath: path.join(dir, 'drafts.json'),
        cardsDir: path.join(dir, 'cards'),
        cardsRepo: 'WebDesigner786/social-autopilot',
        cardsBranch: 'main',
        dryRun: true,
      }),
    ).rejects.toBeInstanceOf(StateNotInitializedError);
  });
});
