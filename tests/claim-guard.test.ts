import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ProjectBrief } from '../src/brief.js';
import {
  filterSupportedHashtags,
  findUnsupportedClaims,
  hasDetectedLicense,
  stripUnsupportedInlineHashtags,
} from '../src/claim-guard.js';
import { buildDistinctSecondWaveCaption } from '../src/similarity.js';

const NO = { hasLicense: false };
const YES = { hasLicense: true };

describe('licence detection', () => {
  it('only an identified SPDX licence counts', () => {
    expect(hasDetectedLicense({ key: 'mit', spdx_id: 'MIT' })).toBe(true);
    expect(hasDetectedLicense({ key: 'other', spdx_id: 'NOASSERTION' })).toBe(false);
    expect(hasDetectedLicense(null)).toBe(false);
    expect(hasDetectedLicense(undefined)).toBe(false);
  });
});

describe('unsupported claims in text', () => {
  it('licence claims need a detected licence', () => {
    for (const t of ['It is open source.', 'An open-source tool', 'I open-sourced it', 'Fully FOSS', 'MIT-licensed code', 'Proudly #OpenSource']) {
      expect(findUnsupportedClaims(t, NO), t).not.toEqual([]);
      expect(findUnsupportedClaims(t, YES), t).toEqual([]);
    }
  });

  it('"official" is never allowed; adoption claims need a matching key number', () => {
    expect(findUnsupportedClaims('The official cafeteria portal', YES)).not.toEqual([]);
    expect(findUnsupportedClaims('Used by students across campus', YES)).not.toEqual([]);
    expect(findUnsupportedClaims('Already 500 students use it', YES)).not.toEqual([]);
    expect(findUnsupportedClaims('Already 500 students use it', { hasLicense: true, keyNumbers: ['500 students onboarded'] })).toEqual([]);
  });

  it('the real drafted captions of the rejected run pass (except the #OpenSource hashtag)', () => {
    const ok = [
      'I built Ab Hogi Parhai, a citation-backed study workspace where students can upload course PDFs, ask grounded questions, and take quizzes directly from their own lecture slides and notes.',
      'Maine Ab Hogi Parhai build kiya hai jo aik citation-backed study workspace hai.',
      'Students apne course PDFs upload karke page citations ke sath exact answers aur quizzes generate kar saktay hain. Link in bio check karein. #TypeScript #ReactJS #NUST',
      'Try it live: https://ab-hogiparhai.netlify.app\n\nCode on GitHub: https://github.com/WebDesigner786/ab-hogi-parhai',
    ];
    for (const t of ok) expect(findUnsupportedClaims(t, NO), t).toEqual([]);
  });
});

describe('hashtags', () => {
  it('#OpenSource / #OSS / #FOSS are dropped without a licence; #Official always', () => {
    const tags = ['#TypeScript', '#OpenSource', '#OSS', '#FOSS', '#OpenSourceProject', '#Official', '#NUST'];
    expect(filterSupportedHashtags(tags, NO)).toEqual(['#TypeScript', '#NUST']);
    expect(filterSupportedHashtags(tags, YES)).toEqual(['#TypeScript', '#OpenSource', '#OSS', '#FOSS', '#OpenSourceProject', '#NUST']);
    expect(stripUnsupportedInlineHashtags('Link in bio. #TypeScript #OpenSource #NUST', NO)).toBe('Link in bio. #TypeScript #NUST');
  });
});

describe('wave-2 captions', () => {
  const brief = JSON.parse(readFileSync('briefs/ab-hogi-parhai.json', 'utf8')).brief as ProjectBrief;
  const build = (hasLicense: boolean | undefined, b: ProjectBrief = brief) =>
    buildDistinctSecondWaveCaption(
      {
        repoName: 'ab-hogi-parhai',
        cardTitle: 'Ab Hogi Parhai',
        cardTagline: 'Study answers and quizzes from your own PDFs.',
        primaryLink: 'https://ab-hogiparhai.netlify.app',
        repoUrl: 'https://github.com/WebDesigner786/ab-hogi-parhai',
        hasLicense,
        platform: 'instagram',
        language: 'en',
        hashtags: ['#TypeScript', '#ReactJS', '#OpenSource'],
        brief: b,
      },
      1,
    ).caption;

  it('drop #OpenSource unless licensed (unknown = not licensed)', () => {
    expect(build(undefined)).not.toContain('#OpenSource');
    expect(build(false)).not.toContain('#OpenSource');
    expect(build(true)).toContain('#OpenSource');
  });

  it('a brief feature with an unsupported claim is replaced by the tagline', () => {
    const b = { ...brief, features: brief.features.map(() => 'An open-source tool used by 500 students') };
    const caption = build(false, b);
    expect(caption).not.toMatch(/open-source|500 students/);
    expect(caption).toContain('Study answers and quizzes from your own PDFs.');
  });
});

describe('cards and video slides never fall back to an "Open Source" label', () => {
  it('no hard-coded open-source wording in card, template or slide sources', () => {
    for (const f of ['src/card.ts', 'src/card-templates.ts', 'src/video-slides.ts']) {
      expect(readFileSync(f, 'utf8'), f).not.toMatch(/open[- ]?source/i);
    }
  });
});

describe('committed briefs: plain-language features, no unsupported claims', () => {
  it('ab-hogi-parhai, nust-concordia-app and hooklabs-ai (none has a licence)', () => {
    const JARGON = /\bchunks?\b|embedding|vector|\bRAG\b|row-level|\bRLS\b|pipeline|grounded|viral|scroll-stopping|surgical/i;
    for (const repo of ['ab-hogi-parhai', 'nust-concordia-app', 'hooklabs-ai']) {
      const b = JSON.parse(readFileSync(`briefs/${repo}.json`, 'utf8')).brief as ProjectBrief;
      for (const t of [b.oneLiner, ...b.features]) {
        expect(t, `${repo}: ${t}`).not.toMatch(JARGON);
        expect(findUnsupportedClaims(t, { hasLicense: false, keyNumbers: b.keyNumbers }), `${repo}: ${t}`).toEqual([]);
      }
      for (const a of b.contentAngles) expect(findUnsupportedClaims(`${a.hook} ${a.angle}`, { hasLicense: false, keyNumbers: b.keyNumbers }), `${repo}: ${a.hook}`).toEqual([]);
    }
    const ab = JSON.parse(readFileSync('briefs/ab-hogi-parhai.json', 'utf8')).brief as ProjectBrief;
    expect(ab.features[1]).toBe('Ask questions and get answers with exact page citations, only from your own PDFs.');
  });
});
