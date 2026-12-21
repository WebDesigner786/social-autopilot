import { describe, expect, it, vi } from 'vitest';
import { detectCandidates, type GitHubRepo } from '../src/github.js';
import { formatSkipReport, skipDigestLine, skipKindsFromReasons, type SkippedRepo } from '../src/skip-report.js';

const NO_SKIP = { names: new Set<string>(), source: 'test' };

function repo(over: Partial<GitHubRepo> & { id: number; name: string }): GitHubRepo {
  return {
    full_name: `WebDesigner786/${over.name}`,
    html_url: `https://github.com/WebDesigner786/${over.name}`,
    description: 'desc',
    homepage: null,
    private: false,
    fork: false,
    archived: false,
    topics: [],
    language: 'C++',
    created_at: '2026-12-01T00:00:00Z',
    pushed_at: '2026-12-02T00:00:00Z',
    ...over,
  } as GitHubRepo;
}

describe('skip report', () => {
  it('maps rejection text to kinds', () => {
    expect(skipKindsFromReasons(['no live website URL in homepage or README', 'repository is archived'])).toEqual(['no-live-url', 'archived']);
    expect(skipKindsFromReasons(['missing description and README is not over 300 chars'])).toEqual(['no-description']);
  });

  it('formats a table with the announce hint and is empty when nothing was skipped', () => {
    expect(formatSkipReport([])).toBe('');
    expect(skipDigestLine([])).toBe('');
    const skipped: SkippedRepo[] = [{ fullName: 'o/SafarExpress', reasons: ['no live website URL in homepage or README'], kinds: ['no-live-url'] }];
    const md = formatSkipReport(skipped);
    expect(md).toContain('### Why not announced');
    expect(md).toContain('| o/SafarExpress | no live website URL in homepage or README |');
    expect(md).toContain('topic `announce`');
    expect(skipDigestLine(skipped)).toContain('1 public repo(s) not announced');
  });

  it('detectCandidates reports skipped public repos (fork, archived, no URL) but never private ones, and the candidates are unchanged', async () => {
    const repos = [
      repo({ id: 1, name: 'SafarExpress' }),
      repo({ id: 2, name: 'forked', fork: true }),
      repo({ id: 3, name: 'old', archived: true }),
      repo({ id: 4, name: 'secret', private: true }),
      repo({ id: 5, name: 'live', homepage: 'https://live.vercel.app' }),
    ];
    const fetchFn = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.includes('/repos?') || url.includes('/users/')) return new Response(JSON.stringify(repos), { status: 200 });
      return new Response('# readme', { status: 200 });
    });
    const skipped: SkippedRepo[] = [];
    const candidates = await detectCandidates({ username: 'WebDesigner786', postedState: {}, fetchFn, skipRepos: NO_SKIP, logger: () => {}, onSkip: (s) => skipped.push(s) });
    expect(candidates.map((c) => c.name)).toEqual(['live']);
    expect(skipped.map((s) => [s.fullName.split('/')[1], s.kinds[0]])).toEqual([
      ['SafarExpress', 'no-live-url'],
      ['forked', 'fork'],
      ['old', 'archived'],
    ]);
  });
});

describe('README media (showcase candidates)', () => {
  it('counts demo images, GIFs and videos but not badges', async () => {
    const { countReadmeMedia } = await import('../src/skip-report.js');
    const md = [
      '![build](https://img.shields.io/badge/build-passing-green.svg)',
      '![demo](docs/demo.gif)',
      '<img src="https://example.com/shot.PNG?raw=true" width="300">',
      '![same](docs/demo.gif)',
      '![vid](https://github.com/user-attachments/assets/abc-123)',
      '[link](https://example.com/page)',
    ].join('\n');
    expect(countReadmeMedia(md)).toBe(3);
    expect(countReadmeMedia('# no pictures')).toBe(0);
  });

  it('shows the count in the report', () => {
    const md = formatSkipReport([{ fullName: 'o/a', reasons: ['no live website URL in homepage or README'], kinds: ['no-live-url'], readmeMedia: 2 }]);
    expect(md).toContain('2 (good showcase candidate)');
  });
});
