import { describe, expect, it } from 'vitest';
import {
  DEFAULT_AI_VOICEOVER_DISCLOSURE,
  getAiVoiceoverDisclosure,
  withVideoDisclosure,
} from '../src/disclosure.js';

describe('AI voiceover disclosure', () => {
  it('is on by default with the standard line', () => {
    expect(getAiVoiceoverDisclosure({})).toBe(DEFAULT_AI_VOICEOVER_DISCLOSURE);
    expect(getAiVoiceoverDisclosure({ AI_VOICEOVER_DISCLOSURE: 'true' })).toBe(DEFAULT_AI_VOICEOVER_DISCLOSURE);
  });

  it('can be disabled or customised via AI_VOICEOVER_DISCLOSURE', () => {
    expect(getAiVoiceoverDisclosure({ AI_VOICEOVER_DISCLOSURE: 'false' })).toBeUndefined();
    expect(getAiVoiceoverDisclosure({ AI_VOICEOVER_DISCLOSURE: 'off' })).toBeUndefined();
    expect(getAiVoiceoverDisclosure({ AI_VOICEOVER_DISCLOSURE: 'AI voice: Gemini TTS' })).toBe('AI voice: Gemini TTS');
  });

  it('appends the line once, on its own paragraph', () => {
    const once = withVideoDisclosure('Wasooli is live.\nhttps://m-abdullah.me', {});
    expect(once).toBe(`Wasooli is live.\nhttps://m-abdullah.me\n\n${DEFAULT_AI_VOICEOVER_DISCLOSURE}`);
    expect(withVideoDisclosure(once, {})).toBe(once);
  });

  it('leaves the caption untouched when disabled or when it would exceed the platform limit', () => {
    expect(withVideoDisclosure('caption', { AI_VOICEOVER_DISCLOSURE: 'false' })).toBe('caption');
    expect(withVideoDisclosure('x'.repeat(2190), {}, 2200)).toBe('x'.repeat(2190));
  });
});
