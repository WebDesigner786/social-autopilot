import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { resolveNarrationScript } from '../src/approved-script.js';
import { loadCachedBrief } from '../src/brief.js';
import { buildFallbackCopy, buildUserPrompt } from '../src/copy.js';
import { getProductName } from '../src/product-names.js';
import { buildScriptUserPrompt, findUrduMixedScriptIssues } from '../src/script.js';

describe('brand/product-names.json', () => {
  it('maps nust-concordia-app to "NUST Concordia Central" (case-insensitive, owner/repo ok); others have no override', () => {
    expect(getProductName('nust-concordia-app')).toBe('NUST Concordia Central');
    expect(getProductName('WebDesigner786/NUST-Concordia-App')).toBe('NUST Concordia Central');
    expect(getProductName('hooklabs-ai')).toBeUndefined();
  });

  it('is used by the copy prompt, the template copy title and the narration prompt', () => {
    const input = { name: 'nust-concordia-app', description: null, readme: '', language: 'TypeScript', topics: [], homepageUrl: 'https://nust-concordia.vercel.app', repoUrl: 'https://github.com/WebDesigner786/nust-concordia-app' };
    expect(buildUserPrompt(input)).toContain('Product Name (use exactly this spelling and capitalisation, never the repository slug): NUST Concordia Central');
    expect(buildFallbackCopy(input).cardTitle).toBe('NUST Concordia Central');
    expect(buildScriptUserPrompt({ repoName: 'nust-concordia-app', brief: { oneLiner: 'x', problem: 'p', solution: 's', features: [], techStack: [], targetAudience: 'a', buildStory: 'b', keyNumbers: [], confidenceNote: 'c' } as never })).toContain(
      'NUST Concordia Central',
    );
  });
});

describe('nust-concordia-app: committed brief and pinned scripts', () => {
  it('the brief never says "official" and names the product correctly', () => {
    const raw = JSON.stringify(JSON.parse(readFileSync('briefs/nust-concordia-app.json', 'utf8')).brief);
    expect(raw).not.toMatch(/official/i);
    expect(raw).toContain('NUST Concordia Central');
  });

  it('both pins load through the pipeline (validated), use the product name and the owner edits', async () => {
    const brief = (await loadCachedBrief('nust-concordia-app', 'briefs'))!.brief;
    const en = await resolveNarrationScript({ repoName: 'nust-concordia-app', brief, language: 'en' }, {}, { logger: () => {} });
    const ur = await resolveNarrationScript({ repoName: 'nust-concordia-app', brief, language: 'ur' }, {}, { logger: () => {} });
    expect(en.pinned && ur.pinned).toBe(true);
    expect(en.script.spokenScript).toContain('A while back I built NUST Concordia Central');
    expect(en.script.spokenScript).not.toMatch(/official|just launched|\bnew\b/i);
    expect(ur.script.spokenScript).toContain('NUST Concordia Central');
    expect(ur.script.spokenScript).not.toContain('Nust Concordia App');
    expect(ur.script.captionScript).toMatch(/^Kya /);
    expect(ur.script.captionScript).toContain('saakht');
    expect(ur.script.captionScript).not.toMatch(/\bsakht\b|\bKia\b/);
    // The registered name's words are allowed Latin tokens in Urdu narration.
    expect(findUrduMixedScriptIssues(ur.script.spokenScript, ['NUST Concordia Central']).disallowedLatinTokens).toEqual([]);
  });
});

describe('ab-hogi-parhai: committed brief and pinned scripts', () => {
  it('pins load (validated), EN is the owner text verbatim with new-project framing, UR uses the fixed React spelling', async () => {
    const brief = (await loadCachedBrief('ab-hogi-parhai', 'briefs'))!.brief;
    expect(JSON.stringify(brief)).not.toMatch(/open-source|in seconds/i);
    const en = await resolveNarrationScript({ repoName: 'ab-hogi-parhai', brief, language: 'en' }, {}, { logger: () => {} });
    const ur = await resolveNarrationScript({ repoName: 'ab-hogi-parhai', brief, language: 'ur' }, {}, { logger: () => {} });
    expect(en.pinned && ur.pinned).toBe(true);
    expect(en.script.spokenScript).toBe(
      "Is your AI study helper making things up? Many AI tools answer from the whole internet, not from your own course. So I built Ab Hogi Parhai: a study workspace where you upload your slides, notes and past papers, then ask questions and take quizzes answered only from your material, with exact page citations. It even reads scanned PDFs, and it's built with React, TypeScript, Vite and Tailwind CSS. Try it live, and see more of my projects at m-abdullah.me.",
    );
    expect(en.script.spokenScript).not.toMatch(/earlier|a while back/i);
    expect(ur.script.spokenScript).toContain('ری ایکٹ'); // "ری ایکٹ"
    expect(ur.script.spokenScript).not.toContain('ریایکٹ'); // old "ریایکٹ"
    const urSentences = ur.script.spokenScript.split(/[۔؟]/).filter((s) => s.trim()).length;
    expect(ur.script.captionScript.split(/(?<=[.?])\s+/).filter((s) => s.trim()).length).toBe(urSentences);
  });
});
