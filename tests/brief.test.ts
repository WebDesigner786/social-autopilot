import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildBriefUserPrompt,
  buildFallbackBrief,
  computeBriefHash,
  CONTENT_ANGLE_TYPES,
  countSentences,
  extractHtmlHeadings,
  extractHtmlTitleAndDescription,
  extractReadmeProductSections,
  fetchLiveSiteMetadata,
  filterDevToolsFromTechStack,
  formatLanguageBreakdown,
  generateBrief,
  getOrGenerateBrief,
  isDeveloperToolBrief,
  isDeveloperToolProduct,
  loadCachedBrief,
  parsePackageJsonDescription,
  parsePackageJsonStack,
  parsePyprojectTomlDescription,
  parsePyprojectTomlStack,
  parseRequirementsTxtStack,
  projectBriefSchema,
  saveCachedBrief,
  summarizeRepoTree,
  validateBriefProductQuality,
  validateProductBriefText,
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
    oneLiner: 'SignalMend turns service webhooks into verified, actionable incident timelines and team alerts.',
    problem: 'Keeping deployment alerts and incident timelines visible without juggling scattered logs slows down debugging.',
    solution: 'Provides a single interface to inspect incident timelines, verify webhook signatures, and route deployment alerts.',
    features: [
      'Real-time incident timeline view for tracking active and resolved outages',
      'HMAC signature verification for incoming application and infrastructure webhooks',
      'Automated team alert routing with configurable severity thresholds',
    ],
    techStack: ['TypeScript', 'React', 'Vite', 'Tailwind CSS'],
    targetAudience: 'Developers and small engineering teams tracking deployments and service incidents.',
    buildStory:
      'I built SignalMend to keep deployment alerts and incident timelines organized in one view. It verifies incoming webhooks and routes actionable alerts without requiring teams to dig through raw logs.',
    keyNumbers: ['60 second alert verification window'],
    contentAngles: CONTENT_ANGLE_TYPES.map((type) => ({
      type,
      hook: `SignalMend ${type} hook`,
      angle: `Grounded ${type} story focused on how SignalMend helps teams manage incidents.`,
    })),
    confidenceNote: 'Verified from live site metadata, README product sections, and package description; no user count metrics exist.',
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

describe('product-first brief quality rules, source prioritization & regeneration', () => {
  it('extracts live site headings, package descriptions, and README product sections while skipping setup/dotfiles', () => {
    const html = `
      <html><head>
        <title>Wasooli — PKR Invoicing</title>
        <meta name="description" content="Create PKR invoices in 60 seconds with Raast QR.">
      </head><body>
        <script><h1>Ignore Script Heading</h1></script>
        <h1>Get Paid Faster in Pakistan</h1>
        <h2><span>Attach Raast QR &amp; IBAN</span></h2>
        <h3>Scheduled WhatsApp Reminders</h3>
      </body></html>
    `;
    expect(extractHtmlHeadings(html)).toEqual([
      'Get Paid Faster in Pakistan',
      'Attach Raast QR & IBAN',
      'Scheduled WhatsApp Reminders',
    ]);

    expect(
      parsePackageJsonDescription(JSON.stringify({ name: 'wasooli', description: 'PKR invoicing and WhatsApp reminders' })),
    ).toBe('PKR invoicing and WhatsApp reminders');
    expect(parsePyprojectTomlDescription('[project]\ndescription = "Fast invoice CLI"')).toBe('Fast invoice CLI');

    const readme = [
      '# Wasooli',
      '',
      'Create PKR invoices in 60 seconds and send polite WhatsApp payment reminders.',
      '',
      '## Why I Built This',
      'Freelancers in Pakistan waste hours chasing late payments manually across WhatsApp and bank screenshots.',
      '',
      '## Features',
      '- **Instant PKR Invoices**: Generate clean invoices with Raast QR, IBAN, JazzCash, and EasyPaisa.',
      '- **Scheduled WhatsApp Reminders**: Follow up automatically before and after due dates.',
      '- **Client Ledger**: Track paid, pending, and overdue balances at a glance.',
      '',
      '## Who It Is For',
      'Pakistani freelancers, small agencies, and independent consultants billing local clients.',
      '',
      '## Project Structure',
      '- `.env.example`, `.eslintrc.json`, `src/app.tsx`',
      '',
      '## Installation',
      '```bash',
      'npm install && npm run dev',
      '```',
    ].join('\n');

    const sections = extractReadmeProductSections(readme);
    expect(sections.summary).toContain('Create PKR invoices in 60 seconds');
    expect(sections.problemOrWhy).toContain('Freelancers in Pakistan waste hours chasing late payments');
    expect(sections.audience).toContain('Pakistani freelancers');
    expect(sections.features).toHaveLength(3);
    expect(sections.features.join(' ')).not.toContain('.env.example');
    expect(sections.features.join(' ')).not.toContain('npm install');
  });

  it('rejects file names, dotfiles, repository layout, manifests, commits/quotes, raw URLs, ellipses, and language percentages', () => {
    expect(validateProductBriefText('Configured via package.json and src/app.tsx', 'features.0').map((v) => v.rule)).toContain('file-name');
    expect(validateProductBriefText('Includes .env.example and .eslintrc.json', 'features.0').map((v) => v.rule)).toContain('dotfile');
    expect(validateProductBriefText('Organized repository layout across modules', 'features.0').map((v) => v.rule)).toContain('repo-layout');
    expect(validateProductBriefText('Detected from repository manifests cleanly', 'features.0').map((v) => v.rule)).toContain('manifest');
    expect(validateProductBriefText('Recent commits such as "checkpoint: T-8.8 dry run"', 'features.0').map((v) => v.rule)).toContain('commit-or-quote');
    expect(validateProductBriefText('Live deployment at https://wasooli-gold.vercel.app', 'features.0').map((v) => v.rule)).toContain('raw-url');
    expect(validateProductBriefText('Create invoices quickly and easily...', 'features.0').map((v) => v.rule)).toContain('trailing-ellipsis');
    expect(validateProductBriefText('Built with TypeScript (93%) and PLpgSQL (6%)', 'features.0').map((v) => v.rule)).toContain('language-percentage');

    // Legitimate framework names like Next.js / Node.js must NOT be rejected
    expect(validateProductBriefText('Fast server-rendered Next.js invoicing built on Node.js', 'solution')).toEqual([]);

    const badBrief: ProjectBrief = {
      ...makeValidBrief(),
      features: [
        'Organized repository layout including .env.example, .eslintrc.json, .github/',
        'Built with TypeScript based on repository manifests',
        'Includes a linked deployment at https://wasooli-gold.vercel.app',
      ],
    };
    const parsed = projectBriefSchema.safeParse(badBrief);
    expect(parsed.success).toBe(false);
    expect(validateBriefProductQuality(badBrief).length).toBeGreaterThanOrEqual(4);
  });

  it('prioritizes live site > README > package description and keeps repo metadata in techStack only', () => {
    const input = makeBriefInput({
      description: 'Repo description fallback',
      packageDescription: 'Package description for SignalMend',
      liveSiteMeta: {
        url: 'https://signalmend.vercel.app',
        title: 'SignalMend',
        metaDescription: 'Turn webhooks into verified incidents in seconds.',
        headings: ['Verify Every Webhook Signature', 'Route Alerts Straight to Slack'],
      },
      readme: '# SignalMend\n\n## Features\n- Instant webhook signature verification\n- Smart Slack alert routing\n- Incident severity tracking',
      treeSummary: {
        totalFiles: 169,
        topLevelEntries: ['.env.example', '.eslintrc.json', '.github/', '.gitignore', '.prettierrc'],
        samplePaths: ['src/index.ts'],
      },
      recentCommitTitles: ['checkpoint: T-8.8 end-to-end dry run'],
    });

    const prompt = buildBriefUserPrompt(input);
    expect(prompt.indexOf('PRIORITY 1: LIVE HOMEPAGE')).toBeLessThan(prompt.indexOf('PRIORITY 2: README PRODUCT SECTIONS'));
    expect(prompt.indexOf('PRIORITY 2: README PRODUCT SECTIONS')).toBeLessThan(prompt.indexOf('PRIORITY 3: PACKAGE & REPO DESCRIPTION'));
    expect(prompt).toContain('TECH STACK ONLY');
    expect(prompt).not.toContain('.env.example');
    expect(prompt).not.toContain('checkpoint: T-8.8');

    const fallback = buildFallbackBrief(input);
    expect(projectBriefSchema.safeParse(fallback).success).toBe(true);
    expect(fallback.oneLiner).toBe('Turn webhooks into verified incidents in seconds.');
    // No explicit Why section in README -> problem falls back to neutral product one-liner
    expect(fallback.problem).toBe(fallback.oneLiner);
    expect(fallback.confidenceNote).toContain('Minimal fallback brief');

    const productText = [fallback.oneLiner, fallback.problem, fallback.solution, fallback.buildStory, ...fallback.features].join(' ');
    expect(productText).not.toContain('.env.example');
    expect(productText).not.toContain('manifest');
    expect(productText).not.toContain('repository layout');
    expect(productText).not.toContain('checkpoint:');
    expect(productText).not.toContain('https://');
    expect(fallback.techStack).toContain('TypeScript');
  });

  it('grounds "Why I built this" in README text when present and uses neutral one-liner when absent', () => {
    const withWhy = buildFallbackBrief(
      makeBriefInput({
        readme: '# Wasooli\n\n## Why I Built This\nFreelancers lose hours every month chasing unpaid invoices manually across chats.\n\n## Features\n- One-click PKR invoices\n- Raast QR payment links\n- Scheduled WhatsApp reminders',
      }),
    );
    expect(withWhy.problem).toContain('Freelancers lose hours every month');
    expect(projectBriefSchema.safeParse(withWhy).success).toBe(true);

    const withoutWhy = buildFallbackBrief(
      makeBriefInput({
        readme: '# Wasooli\n\n## Features\n- One-click PKR invoices\n- Raast QR payment links\n- Scheduled WhatsApp reminders',
        liveSiteMeta: {
          url: 'https://wasooli-gold.vercel.app',
          title: 'Wasooli',
          metaDescription: 'Create PKR invoices in 60 seconds with scheduled WhatsApp reminders.',
        },
      }),
    );
    expect(withoutWhy.problem).toBe('Create PKR invoices in 60 seconds with scheduled WhatsApp reminders.');
    expect(withoutWhy.problem).not.toContain('structured codebase');
    expect(projectBriefSchema.safeParse(withoutWhy).success).toBe(true);
  });

  it('regenerates once with validator feedback when Gemini leaks repo jargon, and uses clearly-labelled minimal fallback if retry also fails', async () => {
    const input = makeBriefInput();
    const repoCentricBad: ProjectBrief = {
      ...makeValidBrief(),
      features: [
        'Organized repository layout including .env.example and .gitignore',
        'Built with TypeScript based on repository manifests',
        'Recent commits such as "feat: add dashboard"...',
      ],
    };

    // Case 1: Retry fixes violations after receiving feedback
    const fetchRetrySucceeds = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(geminiBriefResponse(repoCentricBad))
      .mockResolvedValueOnce(geminiBriefResponse(makeValidBrief()));

    const fixed = await generateBrief(input, {
      apiKey: 'test-key',
      fetchFn: fetchRetrySucceeds,
    });
    expect(fixed.source).toBe('gemini');
    expect(fixed.attempts).toBe(2);
    const secondCallBody = JSON.parse(String(fetchRetrySucceeds.mock.calls[1]?.[1]?.body)) as {
      contents: Array<{ parts: Array<{ text: string }> }>;
    };
    const feedbackText = secondCallBody.contents[2]?.parts[0]?.text ?? '';
    expect(feedbackText).toContain('dotfile');
    expect(feedbackText).toContain('manifest');
    expect(feedbackText).toContain('ellipsis');

    // Case 2: Retry also fails -> clearly-labelled minimal fallback
    const fetchRetryFails = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(geminiBriefResponse(repoCentricBad))
      .mockResolvedValueOnce(geminiBriefResponse(repoCentricBad));

    const fellBack = await generateBrief(input, {
      apiKey: 'test-key',
      fetchFn: fetchRetryFails,
    });
    expect(fellBack.source).toBe('fallback');
    expect(fellBack.attempts).toBe(2);
    expect(fellBack.fallbackReason).toContain('minimal product fallback brief');
    expect(fellBack.brief.confidenceNote).toContain('Minimal fallback brief');
    expect(projectBriefSchema.safeParse(fellBack.brief).success).toBe(true);
  });

  it('removes dev-tool names (Vitest, ESLint, Prettier, Playwright, etc.) from techStack unless the product is a developer tool', async () => {
    const consumerInput = makeBriefInput({
      repoName: 'wasooli',
      fullName: 'WebDesigner786/wasooli',
      description: 'WhatsApp-first PKR invoicing and payment reminders for Pakistani freelancers.',
      packageDescription: 'PKR invoicing and scheduled WhatsApp reminders',
      topics: ['invoicing', 'fintech', 'nextjs'],
      readme: '# Wasooli\n\nCreate PKR invoices in 60 seconds and send polite WhatsApp payment reminders.',
      detectedStack: ['Next.js', 'TypeScript', 'Supabase', 'Tailwind CSS', 'Vitest', 'ESLint', 'Prettier', 'Playwright'],
      liveSiteMeta: {
        url: 'https://wasooli-gold.vercel.app',
        title: 'Wasooli — PKR Invoicing',
        metaDescription: 'Create PKR invoices in 60 seconds with Raast QR and WhatsApp reminders.',
      },
    });

    expect(isDeveloperToolProduct(consumerInput)).toBe(false);
    expect(
      filterDevToolsFromTechStack(['Next.js', 'TypeScript', 'Vitest', 'ESLint', 'Prettier'], false),
    ).toEqual(['Next.js', 'TypeScript']);

    const consumerFallback = buildFallbackBrief(consumerInput);
    expect(consumerFallback.techStack).toContain('Next.js');
    expect(consumerFallback.techStack).not.toContain('Vitest');
    expect(consumerFallback.techStack).not.toContain('ESLint');
    expect(consumerFallback.techStack).not.toContain('Prettier');
    expect(consumerFallback.techStack).not.toContain('Playwright');

    // Gemini output also gets dev-tools stripped for non-developer products
    const geminiWithDevTools: ProjectBrief = {
      ...makeValidBrief(),
      techStack: ['Next.js', 'TypeScript', 'Supabase', 'Vitest', 'ESLint', 'Prettier'],
    };
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValueOnce(geminiBriefResponse(geminiWithDevTools));
    const generated = await generateBrief(consumerInput, { apiKey: 'test-key', fetchFn });
    expect(generated.source).toBe('gemini');
    expect(generated.brief.techStack).toEqual(['Next.js', 'TypeScript', 'Supabase']);

    // Developer tool product keeps Vitest/ESLint/Playwright
    const devToolInput = makeBriefInput({
      repoName: 'lint-buddy',
      description: 'A fast CLI linter and test runner for TypeScript developer tools.',
      topics: ['cli', 'devtools', 'linter'],
      detectedStack: ['TypeScript', 'Vitest', 'ESLint', 'Prettier'],
      liveSiteMeta: null,
    });
    expect(isDeveloperToolProduct(devToolInput)).toBe(true);
    const devToolFallback = buildFallbackBrief(devToolInput);
    expect(devToolFallback.techStack).toContain('Vitest');
    expect(devToolFallback.techStack).toContain('ESLint');
  });

  it('applies filterDevToolsFromTechStack when loading cached briefs (strips Zod/Vitest for Wasooli, keeps for dev tools) and computes stable briefHash', async () => {
    const dir = await makeTempDir();

    // Cached non-developer product brief (e.g. legacy briefs/wasooli.json still containing Zod & Vitest)
    const wasooliBrief: ProjectBrief = {
      ...makeValidBrief(),
      oneLiner:
        'Wasooli is a WhatsApp-first receivables copilot built for Pakistani freelancers, consultants, and micro-agencies.',
      problem: 'Freelancers struggle to track late payments and chase clients manually on WhatsApp.',
      solution: 'Wasooli creates PKR invoices in 60 seconds and queues polite WhatsApp reminders.',
      targetAudience: 'Pakistani freelancers, consultants, and micro-agencies',
      buildStory:
        'I built Wasooli to remove the friction of tracking late PKR payments on WhatsApp. It brings invoicing and follow-ups into one simple workflow.',
      techStack: ['Next.js', 'TypeScript', 'Tailwind CSS', 'Supabase', 'Zod', 'Vitest'],
    };

    expect(isDeveloperToolBrief(wasooliBrief, 'wasooli')).toBe(false);

    await saveCachedBrief(
      {
        version: 1,
        repoName: 'wasooli',
        fullName: 'WebDesigner786/wasooli',
        homepageUrl: 'https://wasooli-gold.vercel.app',
        generatedAt: '2026-11-30T10:02:51.014Z',
        source: 'gemini',
        model: 'gemini-3.5-flash-lite',
        brief: wasooliBrief,
      },
      dir,
    );

    const loadedWasooli = await loadCachedBrief('wasooli', dir);
    expect(loadedWasooli).not.toBeNull();
    expect(loadedWasooli!.brief.techStack).toEqual([
      'Next.js',
      'TypeScript',
      'Tailwind CSS',
      'Supabase',
    ]);
    expect(loadedWasooli!.brief.techStack).not.toContain('Zod');
    expect(loadedWasooli!.brief.techStack).not.toContain('Vitest');

    // Brief hash is deterministic and changes when brief content changes
    const h1 = computeBriefHash(wasooliBrief, 'wasooli');
    const h2 = computeBriefHash(loadedWasooli!.brief, 'wasooli');
    expect(h1).toBe(h2);
    expect(
      computeBriefHash({ ...wasooliBrief, oneLiner: 'Updated one-liner for Wasooli PKR invoices.' }, 'wasooli'),
    ).not.toBe(h1);

    // Cached developer-tool brief keeps Zod & Vitest
    const devBrief: ProjectBrief = {
      ...makeValidBrief(),
      oneLiner: 'SignalMend is a developer-first incident response and webhook pipeline for engineering teams.',
      problem: 'Developers struggle to parse noisy infrastructure webhooks into actionable alerts.',
      solution: 'SignalMend validates webhook signatures and routes incident alerts to Slack.',
      targetAudience: 'Developers and engineering teams running incident response pipelines.',
      buildStory:
        'I built SignalMend as a self-hosted webhook pipeline for developer teams. It tracks incidents and alerts cleanly.',
      techStack: ['Next.js', 'TypeScript', 'Prisma', 'Zod', 'Vitest'],
    };
    expect(isDeveloperToolBrief(devBrief, 'signalmend')).toBe(true);

    await writeFile(
      path.join(dir, 'signalmend.json'),
      JSON.stringify({
        version: 1,
        repoName: 'signalmend',
        fullName: 'WebDesigner786/signalmend',
        generatedAt: '2026-11-29T14:15:27.988Z',
        source: 'gemini',
        model: 'gemini-3.5-flash-lite',
        brief: devBrief,
      }),
      'utf8',
    );
    const loadedDev = await loadCachedBrief('signalmend', dir);
    expect(loadedDev?.brief.techStack).toContain('Zod');
    expect(loadedDev?.brief.techStack).toContain('Vitest');
  });
});
