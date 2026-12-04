import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  getPinnedScriptPath,
  loadPinnedApprovedScript,
  resolveNarrationScript,
} from '../src/approved-script.js';
import { computeBriefHash, loadCachedBrief, type ProjectBrief } from '../src/brief.js';
import {
  countNarrationSentences,
  countSpokenWords,
  findUrduMixedScriptIssues,
  validateNarrationScript,
  type NarrationScript,
  type NarrationScriptInput,
  type VoiceLanguage,
} from '../src/script.js';

async function loadWasooliBrief(): Promise<{ brief: ProjectBrief; homepageUrl: string | null }> {
  const cached = await loadCachedBrief('wasooli', 'briefs');
  if (!cached) throw new Error('briefs/wasooli.json missing');
  return { brief: cached.brief, homepageUrl: cached.homepageUrl ?? null };
}

async function wasooliInput(language: VoiceLanguage): Promise<NarrationScriptInput> {
  const { brief, homepageUrl } = await loadWasooliBrief();
  return { repoName: 'wasooli', fullName: 'WebDesigner786/wasooli', homepageUrl, brief, language };
}

async function pinnedScript(language: VoiceLanguage): Promise<NarrationScript> {
  const pinned = await loadPinnedApprovedScript('wasooli', language);
  if (!pinned) throw new Error(`pinned ${language} script missing`);
  return pinned.file.script as NarrationScript;
}

describe('Urdu mixed-script validator', () => {
  it('flags Latin letters glued to Urdu letters ("کلients")', () => {
    const issues = findUrduMixedScriptIssues('کیا پاکستانی کلients سے پیمنٹ میں تاخیر ہوتی ہے؟');
    expect(issues.mixedTokens).toEqual(['کلients']);
  });

  it('accepts a standalone whitelisted domain token', () => {
    const issues = findUrduMixedScriptIssues('m-abdullah.me پر وزٹ کریں۔');
    expect(issues).toEqual({ mixedTokens: [], disallowedLatinTokens: [] });
  });

  it('accepts whitelisted tech tokens and the product name, rejects other standalone Latin words', () => {
    const issues = findUrduMixedScriptIssues(
      'Wasooli میں Next.js، TypeScript اور Supabase ہیں، clients خوش ہیں۔',
      ['wasooli'],
    );
    expect(issues.mixedTokens).toEqual([]);
    expect(issues.disallowedLatinTokens).toEqual(['clients']);
  });

  it('rejects a generated Urdu script containing "کلients" with explicit retry feedback', async () => {
    const input = await wasooliInput('ur');
    const approved = await pinnedScript('ur');
    expect(approved.spokenScript).toContain('پاکستانی فری لانسرز');
    const broken = {
      ...approved,
      spokenScript: approved.spokenScript.replace('پاکستانی فری لانسرز', 'پاکستانی کلients'),
    };
    const result = validateNarrationScript(broken, input);
    expect(result.success).toBe(false);
    if (!result.success) {
      const msg = result.errors.find((e) => e.startsWith('spokenScript:') && e.includes('کلients'));
      expect(msg).toBeDefined();
      expect(msg).toContain('mixed-script');
      expect(msg).toContain('Urdu transliteration');
      expect(msg).toContain('m-abdullah.me');
    }
  });

  it('accepts the approved Urdu script', async () => {
    const result = validateNarrationScript(await pinnedScript('ur'), await wasooliInput('ur'));
    expect(result.success).toBe(true);
  });
});

describe('pinned approved scripts (brand/approved-scripts)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('keeps the approved texts from docs/handoff.md section 4', async () => {
    const en = await pinnedScript('en');
    const ur = await pinnedScript('ur');
    expect(countSpokenWords(en.spokenScript)).toBe(64);
    expect(en.spokenScript.startsWith('Stop chasing late client payments manually.')).toBe(true);
    expect(countNarrationSentences(ur.spokenScript)).toBe(5);
    expect(countNarrationSentences(ur.captionScript)).toBe(5);
    expect(ur.spokenScript).toContain('ادایئگیوں'); // known typo kept verbatim
    expect(ur.captionScript.startsWith('kya aap ko fees lene mein mushkil paish aati hai?')).toBe(true);
  });

  it('rejects path traversal in repo names', () => {
    expect(() => getPinnedScriptPath('../secrets', 'en')).toThrow(/Invalid repository name/);
  });

  for (const mode of ['local', 'ci'] as const) {
    it(`uses the pinned script with zero Gemini script calls (${mode} mode)`, async () => {
      if (mode === 'ci') {
        vi.stubEnv('CI', 'true');
        vi.stubEnv('GITHUB_ACTIONS', 'true');
      } else {
        vi.stubEnv('CI', '');
        vi.stubEnv('GITHUB_ACTIONS', '');
      }
      for (const language of ['en', 'ur'] as const) {
        const fetchFn = vi.fn<typeof fetch>(async () => {
          throw new Error('Gemini must not be called when a pinned script exists');
        });
        const logs: string[] = [];
        const input = await wasooliInput(language);
        const res = await resolveNarrationScript(
          input,
          { apiKey: 'test-key-not-real', model: 'gemini-test', fetchFn },
          { briefHash: computeBriefHash(input.brief, 'wasooli'), logger: (m) => logs.push(m) },
        );
        expect(fetchFn).not.toHaveBeenCalled();
        expect(res.pinned).toBe(true);
        expect(res.attempts).toBe(0);
        expect(res.scriptSource).toBe('gemini');
        expect(res.script.spokenScript).toBe((await pinnedScript(language)).spokenScript);
        expect(logs.some((l) => l.startsWith(`[script:${language}] using pinned approved script`))).toBe(true);
        expect(logs.some((l) => l.includes('WARNING'))).toBe(false);
      }
    });
  }

  it('only warns (never regenerates) when the pinned briefHash is stale', async () => {
    const fetchFn = vi.fn<typeof fetch>();
    const logs: string[] = [];
    const res = await resolveNarrationScript(
      await wasooliInput('en'),
      { apiKey: 'test-key-not-real', fetchFn },
      { briefHash: 'different-brief-hash', logger: (m) => logs.push(m) },
    );
    expect(res.pinned).toBe(true);
    expect(fetchFn).not.toHaveBeenCalled();
    expect(logs.some((l) => l.includes('WARNING') && l.includes('different-brief-hash'))).toBe(true);
  });

  it('bypasses the pinned script with --regen-script', async () => {
    const logs: string[] = [];
    // No API key: generation falls back to the template without any network call.
    const res = await resolveNarrationScript(
      await wasooliInput('en'),
      {},
      { bypassPinned: true, logger: (m) => logs.push(m) },
    );
    expect(res.pinned).toBe(false);
    expect(res.scriptSource).toBe('template');
    expect(logs.some((l) => l.includes('ignoring pinned approved script'))).toBe(true);
  });

  it('generates normally when no pinned script exists for the repo', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'approved-scripts-'));
    try {
      const res = await resolveNarrationScript(await wasooliInput('en'), {}, {
        approvedScriptsDir: dir,
        logger: () => {},
      });
      expect(res.pinned).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('throws a clear error when a pinned script fails validation', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'approved-scripts-'));
    try {
      const approved = await pinnedScript('ur');
      await mkdir(path.join(dir, 'wasooli'), { recursive: true });
      await writeFile(
        path.join(dir, 'wasooli', 'ur.json'),
        JSON.stringify({ script: { ...approved, spokenScript: `${approved.spokenScript} کلients` } }),
      );
      const fetchFn = vi.fn<typeof fetch>();
      await expect(
        resolveNarrationScript(await wasooliInput('ur'), { apiKey: 'x', fetchFn }, {
          approvedScriptsDir: dir,
          logger: () => {},
        }),
      ).rejects.toThrow(/failed validation.*--regen-script/s);
      expect(fetchFn).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
