import { describe, expect, it, vi } from 'vitest';
import type { ProjectBrief } from '../src/brief.js';
import {
  buildFallbackScript,
  buildScriptSystemPrompt,
  buildScriptUserPrompt,
  countNarrationSentences,
  countSpokenWords,
  DEFAULT_URDU_SPEAKING_WPM,
  extractSignificantNumbers,
  findDisallowedScriptDevTools,
  findUnbackedNumbers,
  formatScriptAttemptWordCounts,
  generateNarrationScript,
  getGeminiScriptResponseSchema,
  getScriptWordBounds,
  isUrduScriptText,
  MAX_HOOK_WORDS,
  MAX_SCRIPT_WORDS,
  MIN_SCRIPT_WORDS,
  normalizeVoiceLang,
  PORTFOLIO_CTA_DOMAIN,
  shouldSkipTtsForTemplateScript,
  toGerundFeaturePhrase,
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

describe('language & pace-aware word bounds + 4 validation retries with feedback', () => {
  it('derives English and Roman Urdu bounds from calibrated speaking pace (160 WPM Urdu, 135 WPM English)', () => {
    const enBounds = getScriptWordBounds('en');
    const urBounds = getScriptWordBounds('ur');
    const slowEnBounds = getScriptWordBounds('en', 105);

    expect(DEFAULT_URDU_SPEAKING_WPM).toBe(160);
    expect(urBounds.speakingWpm).toBe(160);
    expect(urBounds.spokenMinWords).toBe(65);
    expect(urBounds.spokenMaxWords).toBe(132);
    expect(urBounds.captionMinWords).toBe(45);
    expect(urBounds.captionMinWords).toBeLessThan(enBounds.captionMinWords);
    expect(slowEnBounds.spokenMinWords).toBeLessThan(enBounds.spokenMinWords);

    // 48-word Roman Urdu caption + 7-sentence spoken Urdu script (~78 words -> 29.3s at 160 WPM) -> MUST PASS
    const urInput: NarrationScriptInput = {
      repoName: 'wasooli',
      homepageUrl: 'https://wasooli-gold.vercel.app',
      brief: SAMPLE_BRIEF,
      language: 'ur',
    };
    const baseUr = buildFallbackScript(urInput);
    const denseRomanShots = [
      'Kya late payments chase karna mushkil hai?',
      'Freelancers ka waqt unpaid invoices follow up mein zaya hota hai. Yeh roz ka masla hai.',
      'Wasooli 60 seconds mein PKR invoice bana deta hai. Yeh polite WhatsApp reminders bhejta hai.',
      'Is ko Next.js aur Supabase par build kiya gaya hai.',
      'Poora project dekhne ke liye m-abdullah.me visit karein.',
    ];
    const denseCaption = denseRomanShots.join(' ');
    const denseCaptionWords = countSpokenWords(denseCaption);
    expect(denseCaptionWords).toBeGreaterThanOrEqual(45);
    expect(denseCaptionWords).toBeLessThanOrEqual(56);
    expect(countNarrationSentences(denseCaption)).toBe(countNarrationSentences(baseUr.spokenScript));

    const urCandidate = {
      ...baseUr,
      hook: denseRomanShots[0]!,
      problem: denseRomanShots[1]!,
      whatItDoes: denseRomanShots[2]!,
      proofDetail: denseRomanShots[3]!,
      callToAction: denseRomanShots[4]!,
      captionScript: denseCaption,
      fullScript: denseCaption,
      shots: baseUr.shots.map((s, idx) => ({
        ...s,
        text: denseRomanShots[idx] ?? s.text,
      })),
    };
    const urCheck = validateNarrationScript(urCandidate, urInput);
    expect(urCheck.success, JSON.stringify(urCheck.success ? [] : urCheck.errors)).toBe(true);

    // English range: 45-word English script at 135 WPM (~20s) MUST FAIL
    const enInput: NarrationScriptInput = {
      repoName: 'wasooli',
      homepageUrl: 'https://wasooli-gold.vercel.app',
      brief: SAMPLE_BRIEF,
      language: 'en',
    };
    const baseEn = buildFallbackScript(enInput);
    const shortEnText =
      'Here is why I built Wasooli. Freelancers waste hours chasing late PKR invoices on WhatsApp. Wasooli creates invoices in 60 seconds with Raast QR and schedules polite reminders. Explore Wasooli and my other builds at m-abdullah.me.';
    expect(countSpokenWords(shortEnText)).toBeLessThan(enBounds.spokenMinWords);
    const shortEnCheck = validateNarrationScript(
      {
        ...baseEn,
        fullScript: shortEnText,
        spokenScript: shortEnText,
        captionScript: shortEnText,
        estimatedDurationSec: 20,
      },
      enInput,
    );
    expect(shortEnCheck.success).toBe(false);
    if (!shortEnCheck.success) {
      expect(shortEnCheck.errors.join(' ')).toMatch(/produce \d+-\d+ words/i);
    }
  });

  it('enforces Urdu prompt rules and rejects missing product name, missing CTA, forbidden یاد کروانا, or mismatched sentence count', () => {
    const urPrompt = buildScriptSystemPrompt('ur');
    expect(urPrompt).toContain('یاد دلانا');
    expect(urPrompt).toContain('یاد دہانی');
    expect(urPrompt).toContain('یاد کروانا');
    expect(urPrompt).toContain('<= 18 words');
    expect(urPrompt).toContain('جو ...');
    expect(urPrompt).toContain('sentence-by-sentence');

    const enPrompt = buildScriptSystemPrompt('en');
    expect(enPrompt).not.toContain('یاد دلانا');

    const urInput: NarrationScriptInput = {
      repoName: 'wasooli',
      homepageUrl: 'https://wasooli-gold.vercel.app',
      brief: SAMPLE_BRIEF,
      language: 'ur',
    };
    const validUr = buildFallbackScript(urInput);
    expect(validateNarrationScript(validUr, urInput).success).toBe(true);

    // 1. Missing product name in captionScript
    const noName = {
      ...validUr,
      captionScript: validUr.captionScript.replace(/wasooli/gi, 'yeh tool'),
      fullScript: validUr.fullScript.replace(/wasooli/gi, 'yeh tool'),
      whatItDoes: validUr.whatItDoes.replace(/wasooli/gi, 'yeh tool'),
    };
    const noNameCheck = validateNarrationScript(noName, urInput);
    expect(noNameCheck.success).toBe(false);
    if (!noNameCheck.success) {
      expect(noNameCheck.errors.join(' ')).toMatch(/product name/i);
    }

    // 2. Forbidden phrase "یاد کروانا" in spokenScript
    const badVerb = {
      ...validUr,
      spokenScript: validUr.spokenScript.replace('کم کرتا ہے', 'یاد کروانا آسان بناتا ہے'),
    };
    const badVerbCheck = validateNarrationScript(badVerb, urInput);
    expect(badVerbCheck.success).toBe(false);
    if (!badVerbCheck.success) {
      expect(badVerbCheck.errors.join(' ')).toContain('یاد دلانا');
    }

    // 3. Missing CTA in spokenScript
    const noSpokenCta = {
      ...validUr,
      spokenScript: validUr.spokenScript.replace(PORTFOLIO_CTA_DOMAIN, 'میری ویب سائٹ'),
    };
    const noCtaCheck = validateNarrationScript(noSpokenCta, urInput);
    expect(noCtaCheck.success).toBe(false);
    if (!noCtaCheck.success) {
      expect(noCtaCheck.errors.join(' ')).toContain(PORTFOLIO_CTA_DOMAIN);
    }

    // 4. Mismatched sentence count between captionScript and spokenScript
    const mismatchedSentences = {
      ...validUr,
      captionScript: `${validUr.captionScript} Yeh aik extra jumla hai.`,
      fullScript: `${validUr.fullScript} Yeh aik extra jumla hai.`,
    };
    const mismatchCheck = validateNarrationScript(mismatchedSentences, urInput);
    expect(mismatchCheck.success).toBe(false);
    if (!mismatchCheck.success) {
      expect(mismatchCheck.errors.join(' ')).toMatch(/sentences while spokenScript has/i);
    }
  });

  it('retries with exact validator feedback on too-short output and succeeds on attempt 3', async () => {
    const enInput: NarrationScriptInput = {
      repoName: 'wasooli',
      homepageUrl: 'https://wasooli-gold.vercel.app',
      brief: SAMPLE_BRIEF,
      language: 'en',
    };
    const valid = buildFallbackScript(enInput);
    const shortText =
      'Here is why I built Wasooli. Freelancers chase unpaid invoices manually on WhatsApp. Wasooli creates PKR invoices in 60 seconds. Explore Wasooli at m-abdullah.me.';
    const tooShort = {
      ...valid,
      fullScript: shortText,
      spokenScript: shortText,
      captionScript: shortText,
      estimatedDurationSec: 12,
    };

    const geminiOk = (payload: unknown) =>
      new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );

    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(geminiOk(tooShort))
      .mockResolvedValueOnce(geminiOk(tooShort))
      .mockResolvedValueOnce(geminiOk(valid));

    const logs: string[] = [];
    const res = await generateNarrationScript(enInput, {
      apiKey: 'secret-script-key-123',
      voiceGuide: 'First person, factual, no hype.',
      fetchFn,
      logger: (m) => logs.push(m),
    });

    expect(res.source).toBe('gemini');
    expect(res.scriptSource).toBe('gemini');
    expect(res.attempts).toBe(3);
    expect(fetchFn).toHaveBeenCalledTimes(3);

    const retry2Body = JSON.parse(String(fetchFn.mock.calls[2]?.[1]?.body)) as {
      contents: Array<{ parts: Array<{ text: string }> }>;
    };
    const feedbackSent = retry2Body.contents.map((c) => c.parts[0]?.text ?? '').join('\n');
    expect(feedbackSent).toMatch(/your spoken script had \d+ words/i);
    expect(feedbackSent).toMatch(/produce \d+-\d+ words/i);
    expect(logs.some((l) => l.includes('attempt 1/5 (model=') && l.includes('rejected: Validation failed'))).toBe(true);
    expect(logs.some((l) => l.includes('attempt 2/5 (model=') && l.includes('rejected: Validation failed'))).toBe(true);
    expect(logs.some((l) => l.includes('validated on attempt 3/5'))).toBe(true);
    expect(res.rejections).toHaveLength(2);
    expect(logs.join('\n')).not.toContain('secret-script-key-123');
  });

  it('falls back to template after persistent validation failures across all 5 attempts', async () => {
    const enInput: NarrationScriptInput = {
      repoName: 'wasooli',
      homepageUrl: 'https://wasooli-gold.vercel.app',
      brief: SAMPLE_BRIEF,
      language: 'en',
    };
    const valid = buildFallbackScript(enInput);
    const shortText = 'Too short script pointing to m-abdullah.me.';
    const bad = {
      ...valid,
      fullScript: shortText,
      spokenScript: shortText,
      captionScript: shortText,
      estimatedDurationSec: 5,
    };

    const fetchFn = vi.fn<typeof fetch>(async () =>
      new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: JSON.stringify(bad) }] } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const logs: string[] = [];
    const res = await generateNarrationScript(enInput, {
      apiKey: 'secret-script-key-456',
      voiceGuide: 'First person, factual, no hype.',
      fetchFn,
      logger: (m) => logs.push(m),
    });

    expect(res.source).toBe('fallback');
    expect(res.scriptSource).toBe('template');
    expect(res.attempts).toBe(5);
    expect(fetchFn).toHaveBeenCalledTimes(5);
    expect(res.rejections?.map((r) => r.attempt)).toEqual([1, 2, 3, 4, 5]);
    expect(logs.some((l) => l.includes('attempt 5/5') && l.includes('falling back to template'))).toBe(true);
    expect(logs.join('\n')).not.toContain('secret-script-key-456');
  });

  it('rejects dev/testing/linting/validation tools in non-developer scripts via retry-with-feedback while allowing them for dev tools', async () => {
    // 1. Prompt enforces <= 4 technologies, no dev/testing/validation tools, and audience fidelity
    const enPrompt = buildScriptSystemPrompt('en');
    expect(enPrompt).toMatch(/at most 4 core technologies/i);
    expect(enPrompt).toMatch(/NEVER mention testing, linting, formatting, build, or validation tools/i);
    expect(enPrompt).toMatch(/Do NOT narrow the audience to developers/i);

    const briefWithDevTools: ProjectBrief = {
      ...SAMPLE_BRIEF,
      techStack: ['Next.js', 'TypeScript', 'Tailwind CSS', 'Supabase', 'Zod', 'Vitest', 'ESLint'],
    };
    const userPrompt = buildScriptUserPrompt({
      repoName: 'wasooli',
      homepageUrl: 'https://wasooli-gold.vercel.app',
      brief: briefWithDevTools,
      language: 'en',
    });
    expect(userPrompt).toContain('Next.js, TypeScript, Tailwind CSS, Supabase');
    expect(userPrompt).not.toContain('Zod');
    expect(userPrompt).not.toContain('Vitest');
    expect(userPrompt).not.toContain('ESLint');

    // 2. Validator rejects Vitest/Zod/Jest/ESLint/Prettier/Playwright on non-developer product
    expect(findDisallowedScriptDevTools('Built with Next.js, Zod, and Vitest')).toEqual(['Vitest', 'Zod']);
    const nonDevInput: NarrationScriptInput = {
      repoName: 'wasooli',
      homepageUrl: 'https://wasooli-gold.vercel.app',
      brief: briefWithDevTools,
      language: 'en',
    };
    const cleanScript = buildFallbackScript(nonDevInput);
    const badWithDevTools = {
      ...cleanScript,
      proofDetail: 'Built with Next.js, TypeScript, Tailwind CSS, Supabase, Zod, and Vitest.',
      fullScript: cleanScript.fullScript.replace(cleanScript.proofDetail, 'Built with Next.js, TypeScript, Tailwind CSS, Supabase, Zod, and Vitest.'),
      spokenScript: cleanScript.spokenScript.replace(cleanScript.proofDetail, 'Built with Next.js, TypeScript, Tailwind CSS, Supabase, Zod, and Vitest.'),
      captionScript: cleanScript.captionScript.replace(cleanScript.proofDetail, 'Built with Next.js, TypeScript, Tailwind CSS, Supabase, Zod, and Vitest.'),
      shots: cleanScript.shots.map((s, idx) =>
        idx === 3
          ? {
              ...s,
              text: 'Built with Next.js, TypeScript, Tailwind CSS, Supabase, Zod, and Vitest.',
              spokenText: 'Built with Next.js, TypeScript, Tailwind CSS, Supabase, Zod, and Vitest.',
            }
          : s,
      ),
    };
    const badCheck = validateNarrationScript(badWithDevTools, nonDevInput);
    expect(badCheck.success).toBe(false);
    if (!badCheck.success) {
      expect(badCheck.errors.join(' ')).toMatch(/Vitest/);
      expect(badCheck.errors.join(' ')).toMatch(/Zod/);
    }

    // 3. Developer-tool product (CLI utility) IS allowed to mention Vitest/Zod
    const devToolInput: NarrationScriptInput = {
      repoName: 'link-check',
      homepageUrl: null,
      brief: MINIMAL_BRIEF,
      language: 'en',
    };
    const devBase = buildFallbackScript(devToolInput);
    const devWithVitest = {
      ...devBase,
      proofDetail: devBase.proofDetail.replace('TypeScript', 'TypeScript and Vitest'),
      fullScript: devBase.fullScript.replace(devBase.proofDetail, devBase.proofDetail.replace('TypeScript', 'TypeScript and Vitest')),
      spokenScript: devBase.spokenScript.replace(devBase.proofDetail, devBase.proofDetail.replace('TypeScript', 'TypeScript and Vitest')),
      captionScript: devBase.captionScript.replace(devBase.proofDetail, devBase.proofDetail.replace('TypeScript', 'TypeScript and Vitest')),
      shots: devBase.shots.map((s, idx) =>
        idx === 3
          ? {
              ...s,
              text: s.text.replace('TypeScript', 'TypeScript and Vitest'),
              spokenText: s.spokenText.replace('TypeScript', 'TypeScript and Vitest'),
            }
          : s,
      ),
    };
    const devCheck = validateNarrationScript(devWithVitest, devToolInput);
    expect(devCheck.success, devCheck.success ? '' : devCheck.errors.join('; ')).toBe(true);

    // 4. Retry-with-feedback loop catches Zod/Vitest on attempt 1 and succeeds on attempt 2
    const geminiOk = (payload: unknown) =>
      new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );

    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(geminiOk(badWithDevTools))
      .mockResolvedValueOnce(geminiOk(cleanScript));

    const retryRes = await generateNarrationScript(nonDevInput, {
      apiKey: 'fake-key',
      voiceGuide: 'First person, factual.',
      fetchFn,
      logger: () => {},
    });
    expect(retryRes.source).toBe('gemini');
    expect(retryRes.attempts).toBe(2);
    expect(retryRes.script.spokenScript).not.toMatch(/\b(?:Zod|Vitest)\b/i);
    const retryBody = JSON.parse(String(fetchFn.mock.calls[1]?.[1]?.body)) as {
      contents: Array<{ parts: Array<{ text: string }> }>;
    };
    const feedback = retryBody.contents.map((c) => c.parts[0]?.text ?? '').join('\n');
    expect(feedback).toMatch(/Vitest/);
    expect(feedback).toMatch(/Zod/);
  });

  it('derives English captionScript from spokenScript (single source of truth) while keeping Urdu caption validation intact', () => {
    const enSchema = getGeminiScriptResponseSchema('en');
    const enShotProps = enSchema.properties.shots.items.properties as Record<string, unknown>;
    expect(enShotProps.spokenText).toBeDefined();
    expect(enShotProps.text).toBeUndefined();
    expect(enSchema.properties.shots.items.required).not.toContain('text');

    const urSchema = getGeminiScriptResponseSchema('ur');
    const urShotProps = urSchema.properties.shots.items.properties as Record<string, unknown>;
    expect(urShotProps.spokenText).toBeDefined();
    expect(urShotProps.text).toBeDefined();
    expect(urSchema.properties.shots.items.required).toContain('text');

    // Regression repro: Gemini returns valid ~77-word English spokenText in shots,
    // plus an abbreviated 41-word caption text in shots[].text. English must derive
    // captionScript from spokenScript so it never fails on captionScript word count.
    const enInput: NarrationScriptInput = {
      repoName: 'wasooli',
      homepageUrl: 'https://wasooli-gold.vercel.app',
      brief: SAMPLE_BRIEF,
      language: 'en',
    };
    const baseEn = buildFallbackScript(enInput);
    const shortCaptionShots = baseEn.shots.map((shot, idx) => ({
      ...shot,
      text: idx === 4 ? 'Explore Wasooli at m-abdullah.me.' : 'Short on-screen caption summary line.',
    }));
    const rawPayload = {
      language: 'en',
      hook: baseEn.hook,
      problem: baseEn.problem,
      whatItDoes: baseEn.whatItDoes,
      proofDetail: baseEn.proofDetail,
      callToAction: baseEn.callToAction,
      shots: shortCaptionShots,
    };

    const enCheck = validateNarrationScript(rawPayload, enInput);
    expect(enCheck.success, enCheck.success ? '' : enCheck.errors.join('; ')).toBe(true);
    if (enCheck.success) {
      expect(enCheck.data.captionScript).toBe(enCheck.data.spokenScript);
      expect(enCheck.data.fullScript).toBe(enCheck.data.spokenScript);
      for (const shot of enCheck.data.shots) {
        expect(shot.text).toBe(shot.spokenText);
      }
    }

    // Urdu Roman-Urdu caption validation must still catch too-short captionScript
    const urInput: NarrationScriptInput = {
      repoName: 'wasooli',
      homepageUrl: 'https://wasooli-gold.vercel.app',
      brief: SAMPLE_BRIEF,
      language: 'ur',
    };
    const baseUr = buildFallbackScript(urInput);
    const shortUrCaptions = {
      ...baseUr,
      captionScript: 'Wasooli invoices banata hai. Check m-abdullah.me.',
      fullScript: 'Wasooli invoices banata hai. Check m-abdullah.me.',
    };
    const urCheck = validateNarrationScript(shortUrCaptions, urInput);
    expect(urCheck.success).toBe(false);
    if (!urCheck.success) {
      expect(urCheck.errors.join(' ')).toMatch(/captionScript:/i);
    }
  });

  it('logs per-attempt model + beat word counts and alternates primary / GEMINI_FALLBACK_MODEL between attempts', async () => {
    const enInput: NarrationScriptInput = {
      repoName: 'wasooli',
      homepageUrl: 'https://wasooli-gold.vercel.app',
      brief: SAMPLE_BRIEF,
      language: 'en',
    };
    const valid = buildFallbackScript(enInput);
    const shortText =
      'Here is why I built Wasooli. Freelancers chase unpaid invoices manually on WhatsApp. Explore Wasooli at m-abdullah.me.';
    const tooShort = {
      ...valid,
      fullScript: shortText,
      spokenScript: shortText,
      captionScript: shortText,
      shots: valid.shots.map((s, idx) => ({
        ...s,
        spokenText: idx === 4 ? 'Explore Wasooli at m-abdullah.me.' : 'Short line for testing.',
      })),
    };

    const wordSummary = formatScriptAttemptWordCounts(valid, 'en');
    expect(wordSummary).toMatch(
      /^hook=\d+ problem=\d+ whatItDoes=\d+ proofDetail=\d+ callToAction=\d+ spokenScript=\d+ captionScript=\d+$/,
    );

    const geminiOk = (payload: unknown) =>
      new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );

    const requestedUrls: string[] = [];
    const fetchFn = vi.fn<typeof fetch>(async (url) => {
      requestedUrls.push(String(url));
      if (requestedUrls.length <= 3) {
        return geminiOk(tooShort);
      }
      return geminiOk(valid);
    });

    const logs: string[] = [];
    const res = await generateNarrationScript(enInput, {
      apiKey: 'secret-fallback-test-key',
      model: 'gemini-3.5-flash-lite',
      fallbackModel: 'gemini-3.5-flash',
      voiceGuide: 'First person, factual, no hype.',
      fetchFn,
      logger: (m) => logs.push(m),
    });

    expect(res.source).toBe('gemini');
    expect(res.scriptSource).toBe('gemini-fallback-model');
    expect(res.model).toBe('gemini-3.5-flash');
    expect(res.attempts).toBe(4);

    // Attempts alternate: 1 primary, 2 fallback, 3 primary, 4 fallback (validated there)
    expect(requestedUrls[0]).toContain('/models/gemini-3.5-flash-lite:generateContent');
    expect(requestedUrls[1]).toContain('/models/gemini-3.5-flash:generateContent');
    expect(requestedUrls[2]).toContain('/models/gemini-3.5-flash-lite:generateContent');
    expect(requestedUrls[3]).toContain('/models/gemini-3.5-flash:generateContent');

    // Logs include per-attempt model & all beat word counts + fallback switch, without secrets
    const allLogs = logs.join('\n');
    expect(allLogs).not.toContain('secret-fallback-test-key');
    expect(allLogs).toContain('switching to fallback model "gemini-3.5-flash" for attempt 2/5');
    expect(allLogs).toContain('switching to primary model "gemini-3.5-flash-lite" for attempt 3/5');
    const wordLogLines = logs.filter((l) => l.includes(' words: hook='));
    expect(wordLogLines).toHaveLength(4);
    expect(wordLogLines[0]).toContain('model=gemini-3.5-flash-lite');
    expect(wordLogLines[1]).toContain('model=gemini-3.5-flash)');
    expect(wordLogLines[2]).toContain('model=gemini-3.5-flash-lite');
    expect(wordLogLines[3]).toContain('model=gemini-3.5-flash)');
    for (const line of wordLogLines) {
      expect(line).toMatch(
        /hook=\d+ problem=\d+ whatItDoes=\d+ proofDetail=\d+ callToAction=\d+ spokenScript=\d+ captionScript=\d+/,
      );
    }
  });

  it('skips TTS when scriptSource is template unless forceTemplateVideo is enabled', () => {
    const skipped = shouldSkipTtsForTemplateScript('template', { forceTemplateVideo: false });
    expect(skipped.skip).toBe(true);
    expect(skipped.reason).toMatch(/FORCE_TEMPLATE_VIDEO=true/);

    expect(shouldSkipTtsForTemplateScript('template', { forceTemplateVideo: true }).skip).toBe(false);
    expect(shouldSkipTtsForTemplateScript('gemini', { forceTemplateVideo: false }).skip).toBe(false);
    expect(shouldSkipTtsForTemplateScript('gemini-fallback-model', { forceTemplateVideo: false }).skip).toBe(false);
  });

  it('produces grammatical gerund/noun phrases in English template fallback without repeating features', () => {
    expect(toGerundFeaturePhrase('Create professional PKR invoices in 60 seconds.')).toBe(
      'creating professional PKR invoices in 60 seconds',
    );
    expect(toGerundFeaturePhrase('Share clean payment links on WhatsApp')).toBe(
      'sharing clean payment links on WhatsApp',
    );
    expect(toGerundFeaturePhrase('Track unpaid balances cleanly')).toBe('tracking unpaid balances cleanly');
    expect(toGerundFeaturePhrase('Managing recurring client reminders')).toBe(
      'managing recurring client reminders',
    );
    expect(toGerundFeaturePhrase('Automated WhatsApp payment follow-ups')).toBe(
      'automated WhatsApp payment follow-ups',
    );
    expect(toGerundFeaturePhrase('XYZ123 raw token')).toBeNull();

    const wasooliStyleBrief: ProjectBrief = {
      ...SAMPLE_BRIEF,
      oneLiner: 'PKR invoicing and WhatsApp payment reminders built for Pakistani freelancers.',
      problem: 'Freelancers lose hours chasing late PKR invoices over scattered WhatsApp threads.',
      solution: 'Wasooli keeps invoicing and follow-up schedules organized in one workspace.',
      features: [
        'Create professional PKR invoices in 60 seconds.',
        'Create professional PKR invoices in 60 seconds.',
        'Attach Raast QR, IBAN, JazzCash, and EasyPaisa details directly.',
      ],
    };

    const input: NarrationScriptInput = {
      repoName: 'wasooli',
      homepageUrl: 'https://wasooli-gold.vercel.app',
      brief: wasooliStyleBrief,
      language: 'en',
    };
    const fallback = buildFallbackScript(input);
    const check = validateNarrationScript(fallback, input);
    expect(check.success, check.success ? '' : check.errors.join('; ')).toBe(true);

    // Must never output ungrammatical imperative verbs after "focuses on" or "capability is"
    expect(fallback.spokenScript).not.toMatch(/focuses on (?:create|generate|share|attach|schedule|track|build|send)\b/i);
    expect(fallback.spokenScript).not.toMatch(/capability is (?:create|generate|share|attach|schedule|track|build|send)\b/i);
    expect(fallback.spokenScript).toContain('creating professional PKR invoices in 60 seconds');

    // Must never repeat the same feature phrase twice across beats
    const occurrences = fallback.spokenScript
      .toLowerCase()
      .split('creating professional pkr invoices in 60 seconds').length - 1;
    expect(occurrences).toBe(1);

    // When all features are unconvertible, omits them cleanly and still passes validation
    const unconvertibleBrief: ProjectBrief = {
      ...wasooliStyleBrief,
      features: ['Quxify invoices immediately', 'Zorpify reminders automatically'],
    };
    const unconvertibleFallback = buildFallbackScript({
      ...input,
      brief: unconvertibleBrief,
    });
    expect(unconvertibleFallback.spokenScript).not.toMatch(/Quxify|Zorpify/i);
    expect(validateNarrationScript(unconvertibleFallback, { ...input, brief: unconvertibleBrief }).success).toBe(true);
  });
});
