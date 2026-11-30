import { describe, expect, it, vi } from 'vitest';
import type { ProjectBrief } from '../src/brief.js';
import {
  buildFallbackScript,
  countSpokenWords,
  extractSignificantNumbers,
  findUnbackedNumbers,
  generateNarrationScript,
  isUrduScriptText,
  MAX_HOOK_WORDS,
  MAX_SCRIPT_WORDS,
  MIN_SCRIPT_WORDS,
  normalizeVoiceLang,
  PORTFOLIO_CTA_DOMAIN,
  validateNarrationScript,
  type NarrationScriptInput,
} from '../src/script.js';

const SAMPLE_BRIEF: ProjectBrief = {
  oneLiner:
    'Create PKR invoices in 60 seconds, attach your Raast QR, IBAN, JazzCash, or EasyPaisa details, and get paid faster with polite, scheduled WhatsApp reminders.',
  problem:
    'Freelancers in Pakistan spend too much time chasing unpaid PKR invoices manually across spreadsheets and WhatsApp messages.',
  solution:
    'Wasooli generates branded PKR invoices with Raast QR, IBAN, JazzCash, and EasyPaisa payment details and schedules polite WhatsApp follow-ups.',
  features: [
    'Generate PKR invoices in 60 seconds with local payment details.',
    'Attach Raast QR, IBAN, JazzCash, and EasyPaisa accounts directly.',
    'Schedule polite WhatsApp payment reminders automatically.',
    'Track invoice status in a Supabase-backed Next.js dashboard.',
  ],
  techStack: ['TypeScript', 'Next.js', 'Supabase', 'TanStack Query', 'Tailwind CSS'],
  targetAudience: 'Pakistani freelancers and small agencies billing clients in PKR.',
  buildStory:
    'I built Wasooli using TypeScript, Next.js, and Supabase while studying BSCS at NUST SEECS. The codebase is tracked publicly and deployed to Vercel.',
  keyNumbers: [
    '169 tracked files in the repository',
    'Language breakdown: TypeScript (93%), PLpgSQL (6%), JavaScript (1%)',
    '15 recent commit titles inspected',
  ],
  contentAngles: [
    { type: 'launch', hook: 'Introducing Wasooli', angle: 'Launch Wasooli for Pakistani freelancers.' },
    { type: 'behind-the-scenes', hook: 'Inside Wasooli', angle: 'Walk through the repo structure.' },
    { type: 'tech-deep-dive', hook: 'Stack choices', angle: 'Explain Next.js and Supabase architecture.' },
    { type: 'lesson-learned', hook: 'Shipping lessons', angle: 'Scoping MVP cleanly.' },
    { type: 'demo', hook: 'Quick demo', angle: 'Show invoice creation flow.' },
  ],
  confidenceNote: 'Grounded in repository metadata, README, and live deployment.',
};

const MINIMAL_BRIEF: ProjectBrief = {
  oneLiner: 'A lightweight TypeScript CLI utility for checking project links cleanly.',
  problem: 'Developers manually check broken links across documentation files.',
  solution: 'Scans markdown files locally using TypeScript and prints broken links.',
  features: [
    'Scans local markdown files for broken URLs.',
    'Outputs clean terminal summary with exit codes.',
    'Zero external database or server setup required.',
  ],
  techStack: ['TypeScript', 'Node.js'],
  targetAudience: 'Developers maintaining technical documentation repositories.',
  buildStory:
    'I put together LinkCheck in TypeScript to verify docs before merging. It runs locally with minimal dependencies.',
  keyNumbers: [],
  contentAngles: [
    { type: 'launch', hook: 'Introducing LinkCheck', angle: 'Share the CLI.' },
    { type: 'behind-the-scenes', hook: 'Inside LinkCheck', angle: 'Code layout.' },
    { type: 'tech-deep-dive', hook: 'TypeScript CLI', angle: 'Parser logic.' },
    { type: 'lesson-learned', hook: 'Lessons learned', angle: 'Keeping CLIs fast.' },
    { type: 'demo', hook: 'Quick demo', angle: 'Run in terminal.' },
  ],
  confidenceNote: 'No live homepage URL; CLI-only repository.',
};

describe('normalizeVoiceLang', () => {
  it('defaults to en and normalizes aliases', () => {
    expect(normalizeVoiceLang(undefined)).toBe('en');
    expect(normalizeVoiceLang('')).toBe('en');
    expect(normalizeVoiceLang('EN')).toBe('en');
    expect(normalizeVoiceLang('english')).toBe('en');
    expect(normalizeVoiceLang('ur')).toBe('ur');
    expect(normalizeVoiceLang('ur-PK')).toBe('ur');
    expect(normalizeVoiceLang('roman-ur')).toBe('roman-ur');
    expect(normalizeVoiceLang('Roman-Urdu')).toBe('roman-ur');
  });

  it('throws on unsupported language codes', () => {
    expect(() => normalizeVoiceLang('fr')).toThrow(/Unsupported VOICE_LANG/i);
  });
});

describe('buildFallbackScript & Zod validation', () => {
  it.each(['en', 'roman-ur', 'ur'] as const)(
    'generates a valid 30-45s script and shot list for language=%s on rich brief',
    (language) => {
      const input: NarrationScriptInput = {
        repoName: 'wasooli',
        fullName: 'WebDesigner786/wasooli',
        repoUrl: 'https://github.com/WebDesigner786/wasooli',
        homepageUrl: 'https://wasooli-gold.vercel.app',
        brief: SAMPLE_BRIEF,
        language,
      };

      const script = buildFallbackScript(input);
      const check = validateNarrationScript(script, input);

      expect(check.success, check.success ? '' : check.errors.join('; ')).toBe(true);
      expect(script.language).toBe(language);
      expect(countSpokenWords(script.hook)).toBeLessThanOrEqual(MAX_HOOK_WORDS);
      const totalWords = countSpokenWords(script.fullScript);
      expect(totalWords).toBeGreaterThanOrEqual(MIN_SCRIPT_WORDS);
      expect(totalWords).toBeLessThanOrEqual(MAX_SCRIPT_WORDS);
      expect(script.fullScript.toLowerCase()).toContain(PORTFOLIO_CTA_DOMAIN);
      expect(script.shots.length).toBeGreaterThanOrEqual(5);
      expect(script.shots[0]?.startHint).toBe(0);
      for (let i = 1; i < script.shots.length; i += 1) {
        expect(script.shots[i]!.startHint).toBeGreaterThan(script.shots[i - 1]!.startHint);
      }
    },
  );

  it.each(['en', 'roman-ur', 'ur'] as const)(
    'generates a valid script for language=%s even on a minimal brief with empty keyNumbers',
    (language) => {
      const input: NarrationScriptInput = {
        repoName: 'link-check',
        brief: MINIMAL_BRIEF,
        homepageUrl: null,
        language,
      };
      const script = buildFallbackScript(input);
      const check = validateNarrationScript(script, input);
      expect(check.success, check.success ? '' : check.errors.join('; ')).toBe(true);
    },
  );
});

describe('validateNarrationScript anti-hallucination & structure guardrails', () => {
  const baseInput: NarrationScriptInput = {
    repoName: 'wasooli',
    homepageUrl: 'https://wasooli-gold.vercel.app',
    brief: SAMPLE_BRIEF,
    language: 'en',
  };

  it('rejects hype buzzwords', () => {
    const script = buildFallbackScript(baseInput);
    const bad = {
      ...script,
      fullScript: script.fullScript.replace('Wasooli', 'revolutionary game-changer Wasooli'),
    };
    const check = validateNarrationScript(bad, baseInput);
    expect(check.success).toBe(false);
    if (!check.success) {
      expect(check.errors.join(' ')).toMatch(/hype buzzwords/i);
    }
  });

  it('rejects invented numeric claims not present in the brief', () => {
    expect(extractSignificantNumbers('Used by 10,000 users with 99% uptime')).toEqual([
      '10000',
      '99%',
    ]);
    expect(findUnbackedNumbers('Built with 169 files and 93% TypeScript', baseInput)).toEqual([]);
    expect(findUnbackedNumbers('Trusted by 5000 freelancers worldwide', baseInput)).toEqual(['5000']);

    const script = buildFallbackScript(baseInput);
    const bad = {
      ...script,
      fullScript: `${script.fullScript.replace(/\.$/, '')}, trusted by 5000 freelancers.`,
    };
    const check = validateNarrationScript(bad, baseInput);
    expect(check.success).toBe(false);
    if (!check.success) {
      expect(check.errors.join(' ')).toMatch(/numeric claims not present/i);
    }
  });

  it('rejects missing m-abdullah.me CTA, raw URLs, and non-monotonic startHint', () => {
    const script = buildFallbackScript(baseInput);
    const bad = {
      ...script,
      callToAction: 'Check out my GitHub profile for the source code.',
      fullScript: script.fullScript.replace(PORTFOLIO_CTA_DOMAIN, 'https://example.com'),
      shots: script.shots.map((shot, i) =>
        i === 2
          ? { ...shot, startHint: script.shots[1]!.startHint }
          : i === script.shots.length - 1
            ? { ...shot, text: 'Check out my GitHub profile for the source code.' }
            : shot,
      ),
    };
    const check = validateNarrationScript(bad, baseInput);
    expect(check.success).toBe(false);
    if (!check.success) {
      const joined = check.errors.join('\n');
      expect(joined).toMatch(/m-abdullah\.me/i);
      expect(joined).toMatch(/http:\/\/ or https:\/\//i);
      expect(joined).toMatch(/strictly greater/i);
    }
  });

  it('rejects hooks longer than 12 spoken words', () => {
    const script = buildFallbackScript(baseInput);
    const bad = {
      ...script,
      hook: 'This opening hook has way too many words to fit comfortably inside the first three seconds of video.',
    };
    const check = validateNarrationScript(bad, baseInput);
    expect(check.success).toBe(false);
    if (!check.success) {
      expect(check.errors.join(' ')).toMatch(/first 3 seconds/i);
    }
  });

  it('rejects live deployment claims when no homepage exists', () => {
    const cliInput: NarrationScriptInput = {
      repoName: 'link-check',
      homepageUrl: null,
      brief: MINIMAL_BRIEF,
      language: 'en',
    };
    const script = buildFallbackScript(cliInput);
    const bad = {
      ...script,
      fullScript: `${script.fullScript.replace(/\.$/, '')} and it is live right now.`,
    };
    const check = validateNarrationScript(bad, cliInput);
    expect(check.success).toBe(false);
    if (!check.success) {
      expect(check.errors.join(' ')).toMatch(/live deployment/i);
    }
  });
});

describe('generateNarrationScript with Gemini & retry', () => {
  const input: NarrationScriptInput = {
    repoName: 'wasooli',
    fullName: 'WebDesigner786/wasooli',
    homepageUrl: 'https://wasooli-gold.vercel.app',
    brief: SAMPLE_BRIEF,
    language: 'en',
  };

  it('retries once on validation failure and succeeds when Gemini fixes the script', async () => {
    const valid = buildFallbackScript(input);
    const invalidFirst = {
      ...valid,
      callToAction: 'Check out the repository today.',
      shots: valid.shots.map((s, idx) =>
        idx === valid.shots.length - 1 ? { ...s, text: 'Check out the repository today.' } : s,
      ),
    };
    // Omit fullScript and estimatedDurationSec to verify normalization derives them from shots
    const { fullScript: _f1, estimatedDurationSec: _d1, ...invalidPayload } = invalidFirst;
    const { fullScript: _f2, estimatedDurationSec: _d2, ...validPayload } = valid;

    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: JSON.stringify(invalidPayload) }] } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: JSON.stringify(validPayload) }] } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );

    const result = await generateNarrationScript(input, {
      apiKey: 'fake-gemini-key',
      voiceGuide: 'First person, factual, no hype.',
      fetchFn,
    });

    expect(result.source).toBe('gemini');
    expect(result.scriptSource).toBe('gemini');
    expect(result.attempts).toBe(2);
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(result.script.fullScript).toContain(PORTFOLIO_CTA_DOMAIN);
  });

  it('falls back cleanly when GEMINI_API_KEY is unset and records scriptSource="template"', async () => {
    const result = await generateNarrationScript(input);
    expect(result.source).toBe('fallback');
    expect(result.scriptSource).toBe('template');
    expect(result.attempts).toBe(0);
    expect(result.script.shots.length).toBeGreaterThanOrEqual(5);
  });

  it('records scriptSource="gemini-fallback-model" when secondary model succeeds after primary 503s', async () => {
    const valid = buildFallbackScript(input);
    const { fullScript: _f, estimatedDurationSec: _d, ...validPayload } = valid;
    let calls = 0;
    const fetchFn = vi.fn<typeof fetch>(async () => {
      calls += 1;
      if (calls <= 2) {
        return new Response(JSON.stringify({ error: { message: 'Overloaded' } }), { status: 503 });
      }
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: JSON.stringify(validPayload) }] } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const result = await generateNarrationScript(input, {
      apiKey: 'fake-key',
      model: 'gemini-3.5-flash-lite',
      fallbackModel: 'gemini-3.6-flash',
      voiceGuide: 'First person, factual, no hype.',
      fetchFn,
      retryOptions: { maxAttempts: 2, sleepFn: async () => {}, logger: () => {} },
    });

    expect(result.source).toBe('gemini');
    expect(result.scriptSource).toBe('gemini-fallback-model');
    expect(result.model).toBe('gemini-3.6-flash');
  });

  it('keeps template fallback scripts clean: no cross-language pasting, no mid-sentence cuts, and no repo stats', () => {
    const briefWithRepoStats = {
      ...SAMPLE_BRIEF,
      oneLiner: 'Create PKR invoices in 60 seconds and send polite WhatsApp reminders to clients.',
      problem: 'Freelancers waste hours manually chasing overdue client invoices across chat threads.',
      keyNumbers: ['169 tracked files in the repository', 'Language breakdown: TypeScript (93%)'],
    };

    const enScript = buildFallbackScript({
      repoName: 'wasooli',
      homepageUrl: 'https://wasooli-gold.vercel.app',
      brief: briefWithRepoStats,
      language: 'en',
    });
    expect(enScript.fullScript).not.toMatch(/tracked files|169|repository data|language breakdown/i);
    expect(validateNarrationScript(enScript, { repoName: 'wasooli', homepageUrl: 'https://wasooli-gold.vercel.app', brief: briefWithRepoStats, language: 'en' }).success).toBe(true);

    const urScript = buildFallbackScript({
      repoName: 'wasooli',
      homepageUrl: 'https://wasooli-gold.vercel.app',
      brief: briefWithRepoStats,
      language: 'ur',
    });
    // Must never paste raw English brief sentences into Roman Urdu or Urdu script
    expect(urScript.captionScript).not.toContain('Create PKR invoices in 60 seconds');
    expect(urScript.captionScript).not.toContain('Freelancers waste hours');
    expect(urScript.spokenScript).not.toContain('Create PKR invoices');
    // Must never cut sentences mid-way (e.g. "Stack mein.")
    expect(urScript.captionScript).not.toMatch(/\bStack mein\./i);
    // Must never mention repo statistics (tracked files / فائلز)
    expect(urScript.captionScript).not.toMatch(/tracked files|169|repo data/i);
    expect(urScript.spokenScript).not.toMatch(/169|فائلز/);
    expect(validateNarrationScript(urScript, { repoName: 'wasooli', homepageUrl: 'https://wasooli-gold.vercel.app', brief: briefWithRepoStats, language: 'ur' }).success).toBe(true);
  });
});

describe('Urdu spoken-vs-caption separation (English path unchanged)', () => {
  it('keeps English spokenScript identical to captionScript and fullScript', () => {
    const input: NarrationScriptInput = {
      repoName: 'wasooli',
      homepageUrl: 'https://wasooli-gold.vercel.app',
      brief: SAMPLE_BRIEF,
      language: 'en',
    };
    const script = buildFallbackScript(input);
    expect(script.spokenScript).toBe(script.captionScript);
    expect(script.fullScript).toBe(script.captionScript);
    for (const shot of script.shots) {
      expect(shot.spokenText).toBe(shot.text);
    }
  });

  it.each(['ur', 'roman-ur'] as const)(
    'generates Urdu-script spokenScript and Roman-Urdu captionScript for language=%s',
    (language) => {
      const input: NarrationScriptInput = {
        repoName: 'wasooli',
        homepageUrl: 'https://wasooli-gold.vercel.app',
        brief: SAMPLE_BRIEF,
        language,
      };
      const script = buildFallbackScript(input);
      const check = validateNarrationScript(script, input);
      expect(check.success, check.success ? '' : check.errors.join('; ')).toBe(true);

      // Spoken text MUST be Urdu script (Nastaliq/Arabic script)
      expect(isUrduScriptText(script.spokenScript)).toBe(true);
      for (const shot of script.shots) {
        expect(isUrduScriptText(shot.spokenText)).toBe(true);
      }

      // Caption text stays Roman Urdu (Latin script) with m-abdullah.me CTA
      expect(isUrduScriptText(script.captionScript)).toBe(false);
      expect(script.captionScript.toLowerCase()).toContain(PORTFOLIO_CTA_DOMAIN);
      expect(script.spokenScript).not.toBe(script.captionScript);
    },
  );

  it.each(['ur', 'roman-ur'] as const)(
    'rejects Roman Urdu inside spokenScript or shot.spokenText for language=%s',
    (language) => {
      const input: NarrationScriptInput = {
        repoName: 'wasooli',
        homepageUrl: 'https://wasooli-gold.vercel.app',
        brief: SAMPLE_BRIEF,
        language,
      };
      const valid = buildFallbackScript(input);
      const badRomanSpoken = {
        ...valid,
        spokenScript: valid.captionScript,
        shots: valid.shots.map((shot) => ({ ...shot, spokenText: shot.text })),
      };

      const check = validateNarrationScript(badRomanSpoken, input);
      expect(check.success).toBe(false);
      if (!check.success) {
        expect(check.errors.join('\n')).toMatch(/Urdu script/i);
      }
    },
  );
});
