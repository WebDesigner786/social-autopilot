import { describe, expect, it, vi } from 'vitest';
import {
  buildFallbackCopy,
  buildSystemPrompt,
  countEmojis,
  createCopySchema,
  GEMINI_COPY_RESPONSE_SCHEMA,
  generateCopy,
  MAX_README_CHARS,
  truncateReadme,
  X_LINK_PLACEHOLDER,
  type GeneratedCopy,
  type RepoCopyInput,
} from '../src/copy.js';

function makeInput(overrides: Partial<RepoCopyInput> = {}): RepoCopyInput {
  return {
    name: 'portfolio-tracker',
    description: 'A React and TypeScript dashboard for tracking GitHub projects and live deployments.',
    readme:
      '# Portfolio Tracker\n\nA dashboard built with React, Vite, and TypeScript to organize public GitHub repositories and surface live deployments.',
    language: 'TypeScript',
    topics: ['react', 'vite', 'tailwindcss'],
    homepageUrl: 'https://portfolio-tracker.vercel.app',
    repoUrl: 'https://github.com/WebDesigner786/portfolio-tracker',
    ...overrides,
  };
}

function makeValidCopy(input: RepoCopyInput): GeneratedCopy {
  const primaryLink = input.homepageUrl ?? input.repoUrl;
  const linkedinBody =
    `I built Portfolio Tracker to keep track of my public GitHub repositories and their live deployments in one dashboard.\n\n` +
    `As a BSCS student at NUST SEECS and full-stack developer, I wanted a clean workflow that pulls repository metadata automatically without manual spreadsheets. The app uses React, Vite, TypeScript, and Tailwind CSS so I can filter projects quickly and verify every deployment link.\n\n` +
    `Everything in the repository is open for inspection, from the GitHub API utilities to the responsive dashboard views. If you manage multiple side projects and have thoughts on what metadata matters most, I would value your feedback.\n\n` +
    primaryLink;

  return {
    linkedin: linkedinBody,
    facebook:
      `I just shipped Portfolio Tracker, a React and TypeScript dashboard I built to organize my public GitHub projects and live deployment links in one place.\n\n` +
      `Built with React, Vite, TypeScript, and Tailwind CSS while working on my full-stack projects at NUST SEECS. Take a look here: ${primaryLink}`,
    facebookRomanUrdu:
      `Maine abhi Portfolio Tracker share kiya hai, ek React aur TypeScript dashboard jo public GitHub projects aur unke live deployment links ek jagah organize karta hai.\n\n` +
      `NUST SEECS mein BSCS aur full-stack development ke sath React, Vite, aur Tailwind CSS mein build kiya hai. Yahan dekh sakte hain: ${primaryLink}`,
    instagram:
      `Just shipped Portfolio Tracker, a dashboard built with React, Vite, and TypeScript to organize my public GitHub repositories and live deployments.\n\n` +
      `Check the link in bio to explore the project.\n\n` +
      `#TypeScript #React #Vite #TailwindCSS #FullStack #GitHub`,
    instagramRomanUrdu:
      `Maine abhi Portfolio Tracker share kiya hai, jo React, Vite, aur TypeScript mein built hai aur public GitHub repos aur deployment links ko ek dashboard mein rakhta hai.\n\n` +
      `Project dekhne ke liye link in bio check karein.\n\n` +
      `#TypeScript #React #Vite #TailwindCSS #FullStack #GitHub`,
    x: `I built Portfolio Tracker with React, Vite, and TypeScript to organize my public GitHub repos and deployment links in one dashboard. ${X_LINK_PLACEHOLDER}`,
    hashtags: ['#TypeScript', '#React', '#Vite', '#TailwindCSS', '#FullStack', '#GitHub'],
    cardTitle: 'Portfolio Tracker',
    cardTagline: 'A React and TypeScript dashboard for tracking GitHub projects and live deployments.',
    techStack: ['TypeScript', 'React', 'Vite', 'Tailwind CSS'],
  };
}

function geminiJsonResponse(payload: unknown, status = 200): Response {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return new Response(
    JSON.stringify({
      candidates: [
        {
          content: {
            parts: [{ text }],
          },
        },
      ],
    }),
    { status, headers: { 'Content-Type': 'application/json' } },
  );
}

describe('truncateReadme & countEmojis', () => {
  it('truncates README text to 5000 characters max', () => {
    const longText = 'a'.repeat(MAX_README_CHARS + 500);
    expect(truncateReadme(longText).length).toBe(MAX_README_CHARS);
  });

  it('counts emojis accurately', () => {
    expect(countEmojis('No emojis here')).toBe(0);
    expect(countEmojis('Built a tool 🚀✨')).toBe(2);
    expect(countEmojis('Too many 🔥🚀🎉')).toBe(3);
  });
});

describe('createCopySchema', () => {
  it('accepts valid structured copy meeting all platform constraints', () => {
    const input = makeInput();
    const copy = makeValidCopy(input);
    const parsed = createCopySchema(input).safeParse(copy);
    expect(parsed.success).toBe(true);
  });

  it('rejects X text over 270 chars or missing link placeholder', () => {
    const input = makeInput();
    const schema = createCopySchema(input);

    const tooLong = { ...makeValidCopy(input), x: `${'a'.repeat(265)} ${X_LINK_PLACEHOLDER}` };
    expect(schema.safeParse(tooLong).success).toBe(false);

    const missingPlaceholder = { ...makeValidCopy(input), x: 'Short post without placeholder link' };
    expect(schema.safeParse(missingPlaceholder).success).toBe(false);
  });

  it('rejects Instagram captions with clickable links, missing link in bio, or wrong hashtag count', () => {
    const input = makeInput();
    const schema = createCopySchema(input);

    expect(
      schema.safeParse({
        ...makeValidCopy(input),
        instagram: 'Visit https://example.com or link in bio #a #b #c #d #e',
      }).success,
    ).toBe(false);

    expect(
      schema.safeParse({
        ...makeValidCopy(input),
        instagram: 'Check out my new TypeScript project built with React and Vite! #a #b #c #d #e',
      }).success,
    ).toBe(false);

    expect(
      schema.safeParse({
        ...makeValidCopy(input),
        instagram: 'New React and TypeScript project. Check the link in bio! #React #TypeScript #Vite',
      }).success,
    ).toBe(false);
  });

  it('rejects LinkedIn posts outside 600-1000 chars, missing live link at end, or excessive emojis', () => {
    const input = makeInput();
    const schema = createCopySchema(input);

    expect(
      schema.safeParse({
        ...makeValidCopy(input),
        linkedin: `Too short.\n\n${input.homepageUrl}`,
      }).success,
    ).toBe(false);

    expect(
      schema.safeParse({
        ...makeValidCopy(input),
        linkedin: makeValidCopy(input).linkedin.replace(input.homepageUrl!, 'https://wrong-link.example'),
      }).success,
    ).toBe(false);

    expect(
      schema.safeParse({
        ...makeValidCopy(input),
        linkedin: `🚀🔥✨ ${makeValidCopy(input).linkedin.slice(6)}`,
      }).success,
    ).toBe(false);
  });
});

describe('buildFallbackCopy', () => {
  it('always produces schema-valid copy for rich repos, minimal repos, and repos without a live URL', () => {
    const cases: RepoCopyInput[] = [
      makeInput(),
      makeInput({
        name: 'tiny',
        description: null,
        readme: '',
        language: null,
        topics: [],
        homepageUrl: null,
        repoUrl: 'https://github.com/WebDesigner786/tiny',
      }),
      makeInput({
        name: 'super-long-description-project',
        description: 'A detailed utility tool. '.repeat(30),
        readme: '# Heading\n\n'.concat('Detailed docs about building web apps. '.repeat(120)),
        topics: ['typescript', 'node', 'react', 'vite', 'graphql', 'docker', 'announce'],
      }),
    ];

    for (const repoInput of cases) {
      const fallback = buildFallbackCopy(repoInput);
      const result = createCopySchema(repoInput).safeParse(fallback);
      expect(result.success, JSON.stringify(result.success ? [] : result.error.issues)).toBe(true);
      if (!repoInput.homepageUrl) {
        expect(fallback.linkedin.toLowerCase()).not.toContain('live site');
        expect(fallback.facebook.toLowerCase()).not.toContain('live site');
        expect(fallback.instagram.toLowerCase()).not.toContain('live site');
      }
    }
  });
});

describe('generateCopy', () => {
  it('calls Gemini v1beta generateContent with responseSchema and x-goog-api-key header', async () => {
    const input = makeInput();
    const valid = makeValidCopy(input);

    const fetchFn = vi.fn<typeof fetch>().mockResolvedValueOnce(geminiJsonResponse(valid));

    const result = await generateCopy(input, {
      apiKey: 'test-gemini-key',
      model: 'gemini-3.5-flash-lite',
      fetchFn,
    });

    expect(result.source).toBe('gemini');
    expect(result.attempts).toBe(1);
    expect(result.copy).toEqual(valid);

    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0]!;
    expect(String(url)).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent',
    );
    expect(String(url)).not.toContain('test-gemini-key');
    expect((init?.headers as Record<string, string>)['x-goog-api-key']).toBe('test-gemini-key');

    const body = JSON.parse(String(init?.body)) as {
      systemInstruction: { parts: Array<{ text: string }> };
      generationConfig: { responseMimeType: string; responseSchema: unknown };
    };
    expect(body.systemInstruction.parts[0]?.text).toContain('Brand Voice Guide');
    expect(body.systemInstruction.parts[0]?.text).toContain('NUST SEECS');
    expect(body.generationConfig.responseMimeType).toBe('application/json');
    expect(body.generationConfig.responseSchema).toEqual(GEMINI_COPY_RESPONSE_SCHEMA);
  });

  it('retries once on invalid Zod output and succeeds when the retry is valid', async () => {
    const input = makeInput();
    const invalid = { ...makeValidCopy(input), x: 'missing link placeholder' };
    const valid = makeValidCopy(input);

    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(geminiJsonResponse(invalid))
      .mockResolvedValueOnce(geminiJsonResponse(valid));

    const result = await generateCopy(input, {
      apiKey: 'test-gemini-key',
      fetchFn,
    });

    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(result.source).toBe('gemini');
    expect(result.attempts).toBe(2);
    expect(result.copy).toEqual(valid);
  });

  it('falls back to the deterministic template when retry also fails validation', async () => {
    const input = makeInput();
    const invalid = { ...makeValidCopy(input), linkedin: 'way too short' };

    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(geminiJsonResponse(invalid))
      .mockResolvedValueOnce(geminiJsonResponse(invalid));

    const result = await generateCopy(input, {
      apiKey: 'test-gemini-key',
      fetchFn,
    });

    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(result.source).toBe('fallback');
    expect(result.attempts).toBe(2);
    expect(result.fallbackReason).toMatch(/failed validation after retry/i);
    expect(createCopySchema(input).safeParse(result.copy).success).toBe(true);
  });

  it('falls back cleanly when GEMINI_API_KEY is missing or Gemini returns an HTTP error', async () => {
    const input = makeInput();

    const noKeyResult = await generateCopy(input, { apiKey: undefined });
    expect(noKeyResult.source).toBe('fallback');
    expect(noKeyResult.attempts).toBe(0);
    expect(createCopySchema(input).safeParse(noKeyResult.copy).success).toBe(true);

    const fetchFn = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { message: 'Service unavailable' } }), { status: 503 }),
    );
    const httpErrResult = await generateCopy(input, {
      apiKey: 'secret-key',
      fetchFn,
      retryOptions: { maxAttempts: 1, sleepFn: async () => {}, logger: () => {} },
    });
    expect(httpErrResult.source).toBe('fallback');
    expect(httpErrResult.attempts).toBe(1);
    expect(httpErrResult.fallbackReason).toContain('HTTP 503');
    expect(httpErrResult.fallbackReason).not.toContain('secret-key');
    expect(httpErrResult.copy.facebookRomanUrdu).not.toContain(input.description!);
    expect(httpErrResult.copy.instagramRomanUrdu).not.toContain(input.description!);
  });
});

describe('Roman Urdu post captions: script purity and standard Urdu vocabulary', () => {
  it('rejects non-Latin letters or Hindi-only words in facebookRomanUrdu / instagramRomanUrdu, allows emoji', () => {
    const input = makeInput();
    const schema = createCopySchema(input);
    const valid = makeValidCopy(input);

    expect(schema.safeParse(valid).success).toBe(true);
    expect(
      schema.safeParse({ ...valid, facebookRomanUrdu: `${valid.facebookRomanUrdu} 👍🏽` }).success,
    ).toBe(true);
    expect(
      schema.safeParse({ ...valid, facebookRomanUrdu: `${valid.facebookRomanUrdu} مخصوص` }).success,
    ).toBe(false);
    expect(
      schema.safeParse({
        ...valid,
        instagramRomanUrdu: valid.instagramRomanUrdu.replace('link in bio', 'link in bio, prayog karein'),
      }).success,
    ).toBe(false);
  });

  it('copy prompt demands standard Urdu vocabulary for Roman Urdu fields', () => {
    expect(buildSystemPrompt()).toMatch(/standard Urdu \(Persian\/Arabic-derived\) vocabulary/);
  });
});

describe('writer notes are never accepted as copy', () => {
  it('rejects Gemini copy with instruction-style phrasing and retries with the exact feedback', async () => {
    const input = makeInput();
    const bad = {
      ...makeValidCopy(input),
      linkedin: makeValidCopy(input).linkedin.replace(
        'Everything in the repository is open for inspection, from the GitHub API utilities to the responsive dashboard views.',
        'Discuss the backend setup without mentioning config files.',
      ),
    };
    const prompts: string[] = [];
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(async () => geminiJsonResponse(bad))
      .mockImplementationOnce(async (_u, init) => {
        prompts.push(String(init?.body ?? ''));
        return geminiJsonResponse(makeValidCopy(input));
      });
    const result = await generateCopy(input, { apiKey: 'k', fetchFn, fallbackModel: '', voiceGuide: 'v' });
    expect(result.source).toBe('gemini');
    expect(result.attempts).toBe(2);
    expect(result.copy.linkedin).not.toContain('Discuss');
    expect(prompts[0]).toContain('instruction-style phrasing');
    expect(prompts[0]).toContain('without mentioning');
  });
});

describe('claims the repo facts do not support', () => {
  it('without a licence: #OpenSource is dropped from hashtags and Instagram text; "open-source" in text is rejected and retried', async () => {
    const input = makeInput();
    const good = makeValidCopy(input);
    const bad = {
      ...good,
      hashtags: [...good.hashtags.slice(0, 5), '#OpenSource'],
      instagram: `${good.instagram} #OpenSource`,
      facebook: `${good.facebook} It is an open-source tool.`,
    };
    const prompts: string[] = [];
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(async (_u, init) => {
        prompts.push(String(init?.body ?? ''));
        return geminiJsonResponse(bad);
      })
      .mockImplementationOnce(async (_u, init) => {
        prompts.push(String(init?.body ?? ''));
        return geminiJsonResponse({ ...good, hashtags: [...good.hashtags.slice(0, 5), '#OpenSource'], instagram: `${good.instagram} #OpenSource` });
      });
    const result = await generateCopy(input, { apiKey: 'k', fetchFn, fallbackModel: '', voiceGuide: 'v' });
    expect(result.source).toBe('gemini');
    expect(result.attempts).toBe(2);
    expect(prompts[0]).toContain('Licence: NONE detected');
    expect(prompts[1]).toMatch(/licence claim .{1,3}open-source/);
    expect(result.copy.hashtags).not.toContain('#OpenSource');
    expect(result.copy.instagram).not.toContain('#OpenSource');
    expect(result.copy.facebook).not.toMatch(/open-source/i);
  });

  it('with a detected licence the same hashtag and wording are allowed', async () => {
    const input = makeInput({ hasLicense: true });
    const good = makeValidCopy(input);
    const ok = { ...good, hashtags: [...good.hashtags.slice(0, 5), '#OpenSource'], facebook: `${good.facebook} It is open source.` };
    const fetchFn = vi.fn<typeof fetch>().mockImplementationOnce(async () => geminiJsonResponse(ok));
    const result = await generateCopy(input, { apiKey: 'k', fetchFn, fallbackModel: '', voiceGuide: 'v' });
    expect(result.attempts).toBe(1);
    expect(result.copy.hashtags).toContain('#OpenSource');
  });

  it('the template copy never claims open source and never uses #OpenSource', () => {
    for (const homepageUrl of [null, 'https://x.app']) {
      const copy = buildFallbackCopy(makeInput({ homepageUrl }));
      const all = [copy.linkedin, copy.facebook, copy.facebookRomanUrdu, copy.instagram, copy.instagramRomanUrdu, copy.x, copy.cardTagline, copy.hashtags.join(' ')].join('\n');
      expect(all).not.toMatch(/open[- ]?source/i);
    }
  });
});
