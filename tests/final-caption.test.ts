import { describe, expect, it } from 'vitest';
import { DEFAULT_AI_VOICEOVER_DISCLOSURE } from '../src/disclosure.js';
import { buildFinalCaptionPreview } from '../src/final-caption.js';
import type { PlatformPostPayload } from '../src/platforms/types.js';

const base = {
  repoId: 1,
  repoName: 'demo',
  fullName: 'WebDesigner786/demo',
  repoUrl: 'https://github.com/WebDesigner786/demo',
  liveUrl: 'https://demo.vercel.app',
  primaryLink: 'https://demo.vercel.app',
  text: 'Shipped Demo this week.',
  hashtags: [],
  cardTitle: 'Demo',
  cardTagline: 'Demo',
  portraitImagePath: 'p.jpg',
  portraitImageUrl: 'https://media.m-abdullah.me/cards/demo/portrait.jpg',
  landscapeImagePath: 'l.jpg',
  landscapeImageUrl: 'https://media.m-abdullah.me/cards/demo/landscape.jpg',
} as PlatformPostPayload;

const withVideo = {
  ...base,
  verticalVideo: { filePath: 'v.mp4', publicUrl: 'https://media.m-abdullah.me/media/demo/en/vertical.mp4' },
  landscapeVideo: { filePath: 'l.mp4', publicUrl: 'https://media.m-abdullah.me/media/demo/en/landscape.mp4' },
} as PlatformPostPayload;

describe('final caption previews (approval)', () => {
  it('image posts: link enforced, no AI voiceover line', () => {
    const fb = buildFinalCaptionPreview('facebook', base, {}, true, 'en');
    expect(fb.format).toBe('image');
    expect(fb.caption).toContain('https://demo.vercel.app');
    expect(fb.caption).not.toContain(DEFAULT_AI_VOICEOVER_DISCLOSURE);
    expect(fb.mediaUrl).toBe(base.landscapeImageUrl);
  });

  it('video posts: disclosure added and the video is linked', () => {
    const ig = buildFinalCaptionPreview('instagram', withVideo, {}, false, 'ur');
    expect(ig).toMatchObject({ format: 'video', enabled: false, lang: 'ur' });
    expect(ig.caption.endsWith(DEFAULT_AI_VOICEOVER_DISCLOSURE)).toBe(true);
    expect(ig.mediaUrl).toContain('/vertical.mp4');

    const li = buildFinalCaptionPreview('linkedin', withVideo, { AI_VOICEOVER_DISCLOSURE: 'false' }, true, 'en');
    expect(li.format).toBe('video');
    expect(li.caption).not.toContain(DEFAULT_AI_VOICEOVER_DISCLOSURE);
    expect(li.mediaUrl).toContain('/landscape.mp4');
  });
});
