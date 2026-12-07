import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { findInstructionPhrasing, withInstructionCaptionGuard } from '../src/caption-guard.js';
import type { ProjectBrief } from '../src/brief.js';
import type { PlatformPublisher } from '../src/platforms/types.js';
import { buildDistinctSecondWaveCaption } from '../src/similarity.js';

const LEAK = 'Discuss the backend and frontend setup without mentioning restricted layout paths or config files.';
const briefOf = (repo: string): ProjectBrief => {
  const raw = JSON.parse(readFileSync(`briefs/${repo}.json`, 'utf8'));
  return (raw.brief ?? raw) as ProjectBrief;
};

describe('findInstructionPhrasing', () => {
  it('flags the leaked nust-concordia-app note and every content angle in the committed briefs', () => {
    expect(findInstructionPhrasing(`Here is how I structured it.\n\n${LEAK}`).map((h) => h.reason).join(' | ')).toMatch(
      /Discuss.*without mentioning.*layout paths/,
    );
    for (const repo of ['wasooli', 'signalmend']) {
      for (const a of briefOf(repo).contentAngles) {
        // signalmend's launch/tech-deep-dive/demo angles are noun phrases ("Announcing ...", "Deep dive into ...",
        // "A quick walkthrough of ...") that read like post text; the builder no longer copies angles at all.
        if (repo === 'signalmend' && !['behind-the-scenes', 'lesson-learned'].includes(a.type)) continue;
        expect(findInstructionPhrasing(a.angle), `${repo}/${a.type}: ${a.angle}`).not.toEqual([]);
      }
    }
    for (const t of ['Explore how the reminder queue works.', 'Avoid jargon.', 'The caption should be short.', 'Do not mention pricing.']) {
      expect(findInstructionPhrasing(t), t).not.toEqual([]);
    }
  });

  it('passes real first-person post text, including reader CTAs and Roman Urdu', () => {
    const ok = [
      'As a BSCS student at NUST SEECS and full-stack developer, I put together NUST Concordia Central, a platform for cafeteria ordering and anti-scam transaction verification across NUST Concordia 1, 2, and 3.',
      'Explore the live app here: https://nust-concordia.vercel.app',
      'Check the link in bio to explore the project.',
      'See the full build and source code via the link in bio.',
      'If you want to inspect the architecture or share feedback on the implementation, check it out below.',
      'NUST SEECS mein BSCS aur full-stack development ke sath maine NUST Concordia Central build kiya hai.',
      'I built it to make discussing invoices easier, and I explain the setup in the README.',
    ];
    for (const t of ok) expect(findInstructionPhrasing(t), t).toEqual([]);
  });
});

describe('wave-2 captions never contain brief angles', () => {
  it('for every platform, language and attempt, with the real committed briefs', () => {
    for (const repo of ['wasooli', 'signalmend']) {
      const brief = briefOf(repo);
      for (const platform of ['linkedin', 'facebook', 'instagram', 'x'] as const) {
        for (const language of ['en', 'ur'] as const) {
          for (const attempt of [1, 2]) {
            const { caption } = buildDistinctSecondWaveCaption(
              { repoName: repo, cardTitle: repo, cardTagline: brief.oneLiner, primaryLink: 'https://x.app', platform, language, hashtags: ['#A'], brief },
              attempt,
            );
            for (const a of brief.contentAngles) expect(caption).not.toContain(a.angle);
            expect(findInstructionPhrasing(caption), `${repo} ${platform} ${language} ${attempt}: ${caption}`).toEqual([]);
          }
        }
      }
    }
  });

  it('never uses brief angle hooks (they promise explanations the post does not give)', () => {
    const brief = { ...briefOf('wasooli') };
    brief.contentAngles = brief.contentAngles.map((a) => ({ ...a, hook: 'Here is how the reminder queue works under the hood.' }));
    for (const attempt of [1, 2]) {
      const { hook, caption } = buildDistinctSecondWaveCaption(
        { repoName: 'w', cardTitle: 'Wasooli', cardTagline: 't', primaryLink: 'https://x.app', platform: 'facebook', language: 'en', hashtags: [], brief },
        attempt,
      );
      expect(hook).not.toMatch(/under the hood/);
      expect(caption).not.toMatch(/under the hood/);
    }
  });
});

describe('wave-2 wording matches the links', () => {
  const brief = briefOf('wasooli');
  const LIVE = 'https://wasooli.app';
  const REPO = 'https://github.com/WebDesigner786/wasooli';
  const build = (platform: 'linkedin' | 'facebook' | 'instagram' | 'x', language: 'en' | 'ur', primaryLink: string, repoUrl: string | undefined, attempt = 1) =>
    buildDistinctSecondWaveCaption(
      { repoName: 'wasooli', cardTitle: 'Wasooli', cardTagline: brief.oneLiner, primaryLink, repoUrl, platform, language, hashtags: ['#A'], brief },
      attempt,
    ).caption;
  // Phrases that claim the link is a repo, or that a video explains something.
  const MISLEADING = /repositor|inspect|source code|under the hood|walkthrough|is video mein|in this video|full demo|architecture/i;

  it('LinkedIn and Facebook carry both the live link and the repo link, each labelled for what it is', () => {
    for (const platform of ['linkedin', 'facebook'] as const) {
      for (const language of ['en', 'ur'] as const) {
        for (const attempt of [1, 2]) {
          const c = build(platform, language, LIVE, REPO, attempt);
          expect(c, `${platform} ${language} ${attempt}`).toContain(LIVE);
          expect(c).toContain(REPO);
          expect(c).not.toMatch(MISLEADING);
          const liveLine = c.split('\n').find((l) => l.includes(LIVE))!;
          const repoLine = c.split('\n').find((l) => l.includes(REPO))!;
          expect(liveLine).toMatch(/live/i);
          expect(liveLine).not.toMatch(/github|code/i);
          expect(repoLine).toMatch(/GitHub/);
        }
      }
    }
  });

  it('without a live site, only the repo link is used and nothing says "live"', () => {
    for (const language of ['en', 'ur'] as const) {
      const c = build('linkedin', language, REPO, REPO);
      expect(c).toContain(REPO);
      expect(c).not.toMatch(/\blive\b/i);
      expect(c.split(REPO).length - 1).toBe(1);
    }
  });

  it('Instagram uses "link in bio" wording only (no URL, no repo or source-code claim)', () => {
    for (const language of ['en', 'ur'] as const) {
      const c = build('instagram', language, LIVE, REPO);
      expect(c).toMatch(/link in bio/i);
      expect(c).not.toMatch(/https?:\/\//);
      expect(c).not.toMatch(MISLEADING);
    }
  });

  it('the queue and Announce pass the source URL (brief sourceUrl, else the repo URL) to the builder', () => {
    expect(readFileSync('src/run.ts', 'utf8').match(/repoUrl: projectLinks\.sourceUrl,\n\s+hasLicense: copyInput\.hasLicense,\n\s+platform: q\.platform/g)?.length).toBe(2);
    expect(readFileSync('src/queue.ts', 'utf8')).toContain('repoUrl: links.sourceUrl,');
  });
});

describe('publish-time block', () => {
  it('throws before the platform is called and reports the hits; clean captions pass through', async () => {
    const publish = vi.fn(async () => ({ status: 'ok' as const, dryRun: false, detail: 'posted' }));
    const onBlocked = vi.fn();
    const p = withInstructionCaptionGuard({ name: 'facebook', envFlag: 'ENABLE_FACEBOOK', isEnabled: () => true, publish } as PlatformPublisher, { onBlocked });
    await expect(p.publish({ text: `Hello.\n\n${LEAK}` } as never, { dryRun: false } as never)).rejects.toThrow(/Caption blocked before publishing/);
    expect(publish).not.toHaveBeenCalled();
    expect(onBlocked).toHaveBeenCalledTimes(1);
    await p.publish({ text: 'I built NUST Concordia Central. https://nust-concordia.vercel.app' } as never, { dryRun: false } as never);
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it('is wired into Announce publish and the queue', () => {
    expect(readFileSync('src/run.ts', 'utf8')).toContain('withInstructionCaptionGuard(unguardedPublisher');
    expect(readFileSync('src/queue.ts', 'utf8')).toContain('withInstructionCaptionGuard(unguarded');
  });
});
