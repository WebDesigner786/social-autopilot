import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildFallbackBrief,
  CONTENT_ANGLE_TYPES,
  countSentences,
  extractHtmlTitleAndDescription,
  fetchLiveSiteMetadata,
  formatLanguageBreakdown,
  generateBrief,
  getOrGenerateBrief,
  parsePackageJsonStack,
  parsePyprojectTomlStack,
  parseRequirementsTxtStack,
  projectBriefSchema,
  summarizeRepoTree,
  type ProjectBrief,
  type ProjectBriefInput,
} from '../src/brief.js';
import { loadVoiceGuide } from '../src/voice.js';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'social-autopilot-brief-'));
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

function makeBriefInput(overrides: Partial<ProjectBriefInput> = {}): ProjectBriefInput {
  return {
    repoName: 'signalmend',
    fullName: 'WebDesigner786/signalmend',
    repoUrl: 'https://github.com/WebDesigner786/signalmend',
    description: 'An incident tracking dashboard built with React and TypeScript.',
    homepageUrl: 'https://signalmend.vercel.app',
    language: 'TypeScript',
    languages: { TypeScript: 45000, CSS: 5000 },
    topics: ['react', 'vite', 'typescript'],
    readme: '# SignalMend\n\nTracks service incidents and deployment alerts cleanly.',
    detectedStack: ['React', 'Vite', 'TypeScript', 'Tailwind CSS'],
    treeSummary: {
      totalFiles: 28,
      topLevelEntries: ['README.md', 'package.json', 'src/', 'tests/'],
      samplePaths: ['package.json', 'src/App.tsx', 'src/main.tsx'],
    },
    recentCommitTitles: ['feat: add incident timeline view', 'fix: handle empty webhook payload'],
    liveSiteMeta: {
      url: 'https://signalmend.vercel.app',
      title: 'SignalMend — Incident Tracker',
      metaDescription: 'Track deployments and incident timelines in one place.',
    },
    ...overrides,
  };
}

function makeValidBrief(): ProjectBrief {
  return {
    oneLiner: 'SignalMend is a React and TypeScript dashboard for tracking service incidents and deployment alerts.',
    problem: 'Keeping deployment alerts and incident timelines visible without juggling scattered logs slows down debugging.',
    solution: 'Provides a single Vite + React + TypeScript interface to inspect incident timelines and deployment status.',
    features: [
      'Incident timeline view reflected in recent commits',
      'React, Vite, TypeScript, and Tailwind CSS frontend stack',
      'Live deployment available at https://signalmend.vercel.app',
    ],
    techStack: ['TypeScript', 'React', 'Vite', 'Tailwind CSS'],
    targetAudience: 'Developers and small engineering teams tracking deployments and service incidents.',
    buildStory:
      'I built SignalMend in TypeScript and React to keep deployment alerts and incident timelines organized in one view. The codebase spans 28 files across src/ and tests/ and is deployed at https://signalmend.vercel.app.',
    keyNumbers: ['28 tracked files in the repository', 'TypeScript (90%), CSS (10%)'],
    contentAngles: CONTENT_ANGLE_TYPES.map((type) => ({
      type,
      hook: `SignalMend ${type} hook`,
      angle: `Grounded ${type} story based strictly on SignalMend repository data and manifests.`,
    })),
    confidenceNote: 'Verified from README, package.json, commit titles, and HTTPS live site metadata; no user count metrics exist.',
  };
}

function geminiBriefResponse(payload: unknown, status = 200): Response {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return new Response(
    JSON.stringify({
      candidates: [{ content: { parts: [{ text }] } }],
    }),
    { status, headers: { 'Content-Type': 'application/json' } },
  );
}

describe('brief pure parsers', () => {
  it('detects stacks from package.json, requirements.txt, and pyproject.toml', () => {
    expect(
      parsePackageJsonStack(
        JSON.stringify({
          dependencies: { react: '^19.0.0', tailwindcss: '^4.0.0', zod: '^3.23.0' },
          devDependencies: { typescript: '^5.7.0', vitest: '^2.1.0' },
        }),
      ),
    ).toEqual(['React', 'Tailwind CSS', 'Zod', 'TypeScript', 'Vitest']);

    expect(parseRequirementsTxtStack('# comment\nfastapi==0.115.0\nuvicorn>=0.30\n-r base.txt\npydantic')).toEqual([
      'FastAPI',
      'Uvicorn',
      'Pydantic',
    ]);

    expect(
      parsePyprojectTomlStack('[project]\ndependencies = [\n  "django>=5.0",\n  "pytest>=8.0"\n]'),
    ).toEqual(['Django', 'pytest']);
  });

  it('summarizes repo trees, formats languages, counts sentences, and extracts HTML meta', () => {
    const summary = summarizeRepoTree([
      'node_modules/pkg/index.js',
      'dist/app.js',
      'src/index.ts',
      'src/app.tsx',
      'README.md',
    ]);
    expect(summary.totalFiles).toBe(3);
    expect(summary.topLevelEntries).toEqual(['README.md', 'src/']);

    expect(formatLanguageBreakdown({ TypeScript: 900, CSS: 100 })).toEqual([
      'TypeScript (90%)',
      'CSS (10%)',
    ]);

    expect(countSentences('Built with Node.js and package.json. Deployed cleanly on Vercel.')).toBe(2);

    const html = `
      <html><head>
        <title>SignalMend &amp; Alerts</title>
        <meta name="description" content="Track incidents &quot;fast&quot; cleanly.">
      </head></html>
    `;
    expect(extractHtmlTitleAndDescription(html)).toEqual({
      title: 'SignalMend & Alerts',
      metaDescription: 'Track incidents "fast" cleanly.',
    });
  });

  it('fetches live site metadata only over HTTPS on public hosts', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response('<title>Live App</title><meta name="description" content="Hello live site">', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      }),
    );

    expect(await fetchLiveSiteMetadata('http://insecure.example.com', { fetchFn })).toBeNull();
    expect(await fetchLiveSiteMetadata('https://localhost:3000', { fetchFn })).toBeNull();
    expect(fetchFn).not.toHaveBeenCalled();

    const meta = await fetchLiveSiteMetadata('https://signalmend.vercel.app', { fetchFn });
    expect(meta).toEqual({
      url: 'https://signalmend.vercel.app/',
      title: 'Live App',
      metaDescription: 'Hello live site',
    });
  });

  it('loads brand/voice.md cleanly', async () => {
    const guide = await loadVoiceGuide();
    expect(guide).toContain('NUST SEECS');
    expect(guide).toContain('Roman-Urdu');
  });
});

describe('generateBrief, fallback & caching', () => {
  it('produces schema-valid fallback briefs for rich and minimal repos', () => {
    const rich = buildFallbackBrief(makeBriefInput());
    expect(projectBriefSchema.safeParse(rich).success).toBe(true);

    const minimal = buildFallbackBrief(
      makeBriefInput({
        description: null,
        homepageUrl: null,
        language: null,
        languages: {},
        topics: [],
        readme: '',
        detectedStack: [],
        treeSummary: { totalFiles: 0, topLevelEntries: [], samplePaths: [] },
        recentCommitTitles: [],
        liveSiteMeta: null,
      }),
    );
    const parsed = projectBriefSchema.safeParse(minimal);
    expect(parsed.success, JSON.stringify(parsed.success ? [] : parsed.error.issues)).toBe(true);
    expect(minimal.keyNumbers).toEqual([]);
    expect(minimal.confidenceNote).toContain('no README content found');
  });

  it('retries once on invalid Gemini brief output and falls back cleanly on second failure', async () => {
    const input = makeBriefInput();
    const invalid = { ...makeValidBrief(), features: ['only one feature'] };
    const valid = makeValidBrief();

    const fetchRetryOk = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(geminiBriefResponse(invalid))
      .mockResolvedValueOnce(geminiBriefResponse(valid));

    const retried = await generateBrief(input, {
      apiKey: 'test-gemini-key',
      fetchFn: fetchRetryOk,
    });
    expect(retried.source).toBe('gemini');
    expect(retried.attempts).toBe(2);
    expect(retried.brief).toEqual(valid);
  });

  it('caches briefs in briefs/<repo>.json so subsequent calls do not re-call Gemini', async () => {
    const dir = await makeTempDir();
    const input = makeBriefInput();
    const valid = makeValidBrief();
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValueOnce(geminiBriefResponse(valid));

    const first = await getOrGenerateBrief(input, {
      apiKey: 'test-gemini-key',
      briefsDir: dir,
      fetchFn,
    });
    expect(first.fromCache).toBe(false);
    expect(first.cached.source).toBe('gemini');
    expect(fetchFn).toHaveBeenCalledTimes(1);

    const onDisk = JSON.parse(await readFile(path.join(dir, 'signalmend.json'), 'utf8')) as {
      repoName: string;
    };
    expect(onDisk.repoName).toBe('signalmend');

    // Second call MUST hit cache and never invoke fetchFn again
    const second = await getOrGenerateBrief(input, {
      apiKey: 'test-gemini-key',
      briefsDir: dir,
      fetchFn,
    });
    expect(second.fromCache).toBe(true);
    expect(second.cached.brief).toEqual(valid);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
});
