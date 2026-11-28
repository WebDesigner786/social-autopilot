import { describe, expect, it, vi } from 'vitest';
import {
  detectCandidates,
  evaluateRepoEligibility,
  extractDeploymentUrlFromReadme,
  fetchUserRepos,
  isRecognizedDeploymentHost,
  MIN_README_LENGTH,
  normalizeHomepageUrl,
  parseNextLink,
  type GitHubRepo,
} from '../src/github.js';

function makeRepo(overrides: Partial<GitHubRepo> = {}): GitHubRepo {
  return {
    id: 101,
    name: 'awesome-app',
    full_name: 'WebDesigner786/awesome-app',
    html_url: 'https://github.com/WebDesigner786/awesome-app',
    description: 'An awesome web application.',
    homepage: 'https://awesome-app.vercel.app',
    private: false,
    fork: false,
    archived: false,
    topics: ['react', 'vite'],
    language: 'TypeScript',
    created_at: '2026-11-01T00:00:00Z',
    pushed_at: '2026-11-20T00:00:00Z',
    ...overrides,
  };
}

describe('normalizeHomepageUrl', () => {
  it('accepts valid https/http URLs and strips a bare trailing slash', () => {
    expect(normalizeHomepageUrl('https://m-abdullah.me/')).toBe('https://m-abdullah.me');
    expect(normalizeHomepageUrl('https://demo.vercel.app/app?tab=1')).toBe('https://demo.vercel.app/app?tab=1');
  });

  it('adds https:// when scheme is omitted', () => {
    expect(normalizeHomepageUrl('my-project.netlify.app')).toBe('https://my-project.netlify.app');
  });

  it('rejects empty, invalid, non-http, localhost, and github.com URLs', () => {
    expect(normalizeHomepageUrl('')).toBeNull();
    expect(normalizeHomepageUrl('   ')).toBeNull();
    expect(normalizeHomepageUrl(null)).toBeNull();
    expect(normalizeHomepageUrl('mailto:test@example.com')).toBeNull();
    expect(normalizeHomepageUrl('javascript:alert(1)')).toBeNull();
    expect(normalizeHomepageUrl('http://localhost:3000')).toBeNull();
    expect(normalizeHomepageUrl('https://github.com/WebDesigner786/awesome-app')).toBeNull();
    expect(normalizeHomepageUrl('not-a-domain')).toBeNull();
  });

  it('allows github.io project pages in homepage', () => {
    expect(normalizeHomepageUrl('https://webdesigner786.github.io/demo')).toBe(
      'https://webdesigner786.github.io/demo',
    );
  });
});

describe('isRecognizedDeploymentHost', () => {
  it('matches recognized deployment subdomains', () => {
    expect(isRecognizedDeploymentHost('my-app.vercel.app')).toBe(true);
    expect(isRecognizedDeploymentHost('portfolio.netlify.app')).toBe(true);
    expect(isRecognizedDeploymentHost('webdesigner786.github.io')).toBe(true);
    expect(isRecognizedDeploymentHost('site.pages.dev')).toBe(true);
    expect(isRecognizedDeploymentHost('api.onrender.com')).toBe(true);
    expect(isRecognizedDeploymentHost('app.up.railway.app')).toBe(true);
  });

  it('rejects bare deployment domains, placeholder subdomains, and unknown hosts', () => {
    expect(isRecognizedDeploymentHost('vercel.app')).toBe(false);
    expect(isRecognizedDeploymentHost('your-app.vercel.app')).toBe(false);
    expect(isRecognizedDeploymentHost('example.com')).toBe(false);
    expect(isRecognizedDeploymentHost('github.com')).toBe(false);
  });
});

describe('extractDeploymentUrlFromReadme', () => {
  it('extracts a recognized deployment link from markdown text and cleans trailing punctuation', () => {
    const readme = `
# Project
Check out the live demo at [Live Site](https://cool-demo.netlify.app/dashboard)!
Also see https://docs.example.com.
`;
    expect(extractDeploymentUrlFromReadme(readme)).toBe('https://cool-demo.netlify.app/dashboard');
  });

  it('supports clickable badge links and ignores image asset URLs', () => {
    const readme = `
![Screenshot](https://webdesigner786.github.io/assets/preview.png)
[![Live](https://img.shields.io/badge/demo-live-green)](https://live-app.pages.dev/)
`;
    expect(extractDeploymentUrlFromReadme(readme)).toBe('https://live-app.pages.dev');
  });

  it('returns null when no recognized deployment host is present', () => {
    const readme = 'Visit https://github.com/WebDesigner786/repo or https://example.com for info.';
    expect(extractDeploymentUrlFromReadme(readme)).toBeNull();
  });
});

describe('evaluateRepoEligibility', () => {
  it('marks a public non-fork non-archived repo with homepage and description as eligible', () => {
    const result = evaluateRepoEligibility(makeRepo());
    expect(result.eligible).toBe(true);
    expect(result.reason).toBe('standard');
    expect(result.liveUrl).toBe('https://awesome-app.vercel.app');
  });

  it('accepts a repo without homepage/description when README has a deployment URL and > 300 chars', () => {
    const longReadme = `Live demo: https://my-tool.onrender.com\n${'a'.repeat(MIN_README_LENGTH)}`;
    const result = evaluateRepoEligibility(
      makeRepo({ homepage: null, description: null }),
      longReadme,
    );
    expect(result.eligible).toBe(true);
    expect(result.reason).toBe('standard');
    expect(result.liveUrl).toBe('https://my-tool.onrender.com');
  });

  it('requires README strictly over 300 chars when description is absent', () => {
    const exact300 = 'x'.repeat(MIN_README_LENGTH);
    const over300 = 'x'.repeat(MIN_README_LENGTH + 1);

    expect(
      evaluateRepoEligibility(makeRepo({ description: '' }), exact300).eligible,
    ).toBe(false);
    expect(
      evaluateRepoEligibility(makeRepo({ description: '' }), over300).eligible,
    ).toBe(true);
  });

  it('rejects forks, private repos, archived repos, and repos without live URLs', () => {
    expect(evaluateRepoEligibility(makeRepo({ fork: true })).eligible).toBe(false);
    expect(evaluateRepoEligibility(makeRepo({ private: true })).eligible).toBe(false);
    expect(evaluateRepoEligibility(makeRepo({ archived: true })).eligible).toBe(false);
    expect(evaluateRepoEligibility(makeRepo({ homepage: null }), 'short readme').eligible).toBe(false);
  });

  it('allows manual override via the "announce" topic for any non-fork public repo', () => {
    const result = evaluateRepoEligibility(
      makeRepo({
        archived: true,
        homepage: null,
        description: null,
        topics: ['Announce'],
      }),
      '',
    );
    expect(result.eligible).toBe(true);
    expect(result.reason).toBe('announce-topic');
    expect(result.liveUrl).toBeNull();
  });

  it('does not allow "announce" topic to override forks or private repos', () => {
    expect(evaluateRepoEligibility(makeRepo({ fork: true, topics: ['announce'] })).eligible).toBe(false);
    expect(evaluateRepoEligibility(makeRepo({ private: true, topics: ['announce'] })).eligible).toBe(false);
  });
});

describe('parseNextLink', () => {
  it('extracts the next URL from a GitHub Link header', () => {
    const header =
      '<https://api.github.com/user/1/repos?per_page=100&page=2>; rel="next", ' +
      '<https://api.github.com/user/1/repos?per_page=100&page=3>; rel="last"';
    expect(parseNextLink(header)).toBe('https://api.github.com/user/1/repos?per_page=100&page=2');
  });

  it('returns null when rel="next" is absent', () => {
    const header = '<https://api.github.com/user/1/repos?per_page=100&page=1>; rel="prev"';
    expect(parseNextLink(header)).toBeNull();
    expect(parseNextLink(null)).toBeNull();
  });
});

describe('fetchUserRepos', () => {
  it('paginates via Link header and includes Authorization header when token is set', async () => {
    const page1 = [makeRepo({ id: 1, name: 'repo-1' })];
    const page2 = [makeRepo({ id: 2, name: 'repo-2' })];

    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify(page1), {
          status: 200,
          headers: {
            link: '<https://api.github.com/users/WebDesigner786/repos?per_page=100&page=2>; rel="next"',
          },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify(page2), {
          status: 200,
          headers: { link: '' },
        }),
      );

    const repos = await fetchUserRepos({
      username: 'WebDesigner786',
      token: 'secret-token',
      fetchFn,
    });

    expect(repos.map((r) => r.id)).toEqual([1, 2]);
    expect(fetchFn).toHaveBeenCalledTimes(2);
    const firstCallInit = fetchFn.mock.calls[0]?.[1];
    const headers = firstCallInit?.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer secret-token');
  });

  it('surfaces a helpful rate-limit error without leaking tokens', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(JSON.stringify({ message: 'API rate limit exceeded' }), {
        status: 403,
        headers: {
          'x-ratelimit-remaining': '0',
          'x-ratelimit-reset': '1800000000',
        },
      }),
    );

    await expect(
      fetchUserRepos({ username: 'WebDesigner786', token: 'top-secret', fetchFn }),
    ).rejects.toThrow(/rate limit exhausted/i);
  });
});

describe('detectCandidates', () => {
  it('filters out already-posted, forked, and ineligible repos and only fetches READMEs when needed', async () => {
    const repos: GitHubRepo[] = [
      makeRepo({ id: 1, name: 'already-posted' }),
      makeRepo({ id: 2, name: 'forked-repo', fork: true }),
      makeRepo({ id: 3, name: 'no-site', homepage: null, description: 'Has desc only' }),
      makeRepo({ id: 4, name: 'readme-deploy', homepage: null, description: null }),
      makeRepo({ id: 5, name: 'manual-override', homepage: null, description: null, topics: ['announce'] }),
    ];

    const fetchFn = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.includes('/users/WebDesigner786/repos')) {
        return new Response(JSON.stringify(repos), { status: 200 });
      }
      if (url.endsWith('/no-site/readme')) {
        return new Response('# No live URL here', { status: 200 });
      }
      if (url.endsWith('/readme-deploy/readme')) {
        return new Response(`Demo: https://readme-deploy.vercel.app\n${'z'.repeat(320)}`, {
          status: 200,
        });
      }
      if (url.endsWith('/manual-override/readme')) {
        return new Response('Not Found', { status: 404 });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });

    const candidates = await detectCandidates({
      username: 'WebDesigner786',
      postedState: {
        '1': { name: 'already-posted', announcedAt: '2026-11-01T00:00:00.000Z' },
      },
      fetchFn,
    });

    expect(candidates.map((c) => ({ id: c.id, liveUrl: c.liveUrl, reason: c.eligibilityReason }))).toEqual([
      { id: 4, liveUrl: 'https://readme-deploy.vercel.app', reason: 'standard' },
      { id: 5, liveUrl: null, reason: 'announce-topic' },
    ]);

    // Ensure README was never fetched for already-posted or forked repos
    const fetchedUrls = fetchFn.mock.calls.map((call) => String(call[0]));
    expect(fetchedUrls.some((u) => u.includes('/already-posted/readme'))).toBe(false);
    expect(fetchedUrls.some((u) => u.includes('/forked-repo/readme'))).toBe(false);
  });
});
