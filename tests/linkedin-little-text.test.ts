import { describe, expect, it, vi } from 'vitest';
import { formatDraftsReadyMessage, sendTelegramMessage, splitTelegramText, TELEGRAM_MAX_MESSAGE_CHARS } from '../src/notify.js';
import {
  buildLinkedInMultiImagePostBody,
  buildLinkedInPostBody,
  buildLinkedInVideoPostBody,
  escapeLinkedInLittleText,
} from '../src/platforms/linkedin.js';

/** Reverses little-text escaping: what LinkedIn renders for plain text. */
function unescape(text: string): string {
  return text.replace(/\\([|{}@[\]()<>#\\*_~])/g, '$1');
}

/** Every reserved char in the output is either escaped or a hashtag "#". */
function hasUnescapedReserved(text: string): boolean {
  const chars = [...text];
  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i]!;
    if (ch === '\\') {
      i += 1; // skip escaped char
      continue;
    }
    if (ch === '#' && /[\p{L}\p{N}]/u.test(chars[i + 1] ?? '')) continue;
    if ('|{}@[]()<>#*_~'.includes(ch)) return true;
  }
  return false;
}

// Exact caption that LinkedIn truncated to "...Voiceover: AI-generated" in the 2026-12-05 live test.
const LIVE_TEST_CAPTION = `I built a temporary throwaway test repository to verify automated deployment workflows, repository metadata checks, and live URL integration.

As a BSCS student at NUST SEECS and full-stack developer, I often need dedicated testing environments to ensure CI/CD pipelines and automated deployment workflows function correctly before pushing production code.

The project consists of a minimal static HTML landing page deployed via Vercel and project documentation designed to satisfy repository validation requirements. It serves purely as a testing ground for automated deployments.

Everything is set up and deployed live at https://autopilot-live-test.vercel.app

Voiceover: AI-generated (text-to-speech).`;

describe('LinkedIn little text format escaping', () => {
  it('escapes the parentheses that truncated the live post', () => {
    const out = escapeLinkedInLittleText(LIVE_TEST_CAPTION);
    expect(out.endsWith('Voiceover: AI-generated \\(text-to-speech\\).')).toBe(true);
    expect(unescape(out)).toBe(LIVE_TEST_CAPTION);
    expect(hasUnescapedReserved(out)).toBe(false);
    // CI/CD, URLs and full stops are not reserved and stay untouched.
    expect(out).toContain('CI/CD pipelines');
    expect(out).toContain('https://autopilot-live-test.vercel.app');
  });

  it('keeps intentional hashtags as hashtags and escapes stray "#"', () => {
    const tags = '#HTML #WebDevelopment #Vercel #NUSTSEECS #CI';
    expect(escapeLinkedInLittleText(tags)).toBe(tags);
    expect(escapeLinkedInLittleText('Step # 2 and C#')).toBe('Step \\# 2 and C\\#');
    expect(escapeLinkedInLittleText('(#HTML)')).toBe('\\(#HTML\\)');
  });

  it('escapes "@", "_" and "*" in repo names and handles, and every other reserved char', () => {
    expect(escapeLinkedInLittleText('NUST_SEECS_HMS by @WebDesigner786 *new*')).toBe(
      'NUST\\_SEECS\\_HMS by \\@WebDesigner786 \\*new\\*',
    );
    const all = '| { } @ [ ] ( ) < > \\ * _ ~';
    const out = escapeLinkedInLittleText(all);
    expect(hasUnescapedReserved(out)).toBe(false);
    expect(unescape(out)).toBe(all);
  });

  it('leaves URLs (including underscores in paths, which must be escaped), Urdu text and emoji intact after rendering', () => {
    const s =
      'Live: https://example.com/my_repo?a=1&b=(2) 🚀✅ Wasooli 👇 m-abdullah.me — یاد دہانی\nRoman: Maine ek tool banaya (beta)';
    const out = escapeLinkedInLittleText(s);
    expect(unescape(out)).toBe(s);
    expect(hasUnescapedReserved(out)).toBe(false);
    expect(out).toContain('🚀✅');
    expect(out).toContain('https://example.com/my\\_repo?a=1&b=\\(2\\)');
  });

  it('is applied in every post body builder (video, image, multi-image)', () => {
    const urn = 'urn:li:person:abc';
    const video = buildLinkedInVideoPostBody(urn, LIVE_TEST_CAPTION, 'urn:li:video:1', 'Autopilot Live Test');
    const image = buildLinkedInPostBody(urn, LIVE_TEST_CAPTION, 'urn:li:image:1', 'T', 'tag');
    const multi = buildLinkedInMultiImagePostBody(urn, LIVE_TEST_CAPTION, [
      { id: 'urn:li:image:1', altText: 'a' },
      { id: 'urn:li:image:2', altText: 'b' },
    ]);
    for (const body of [video, image, multi]) {
      expect(body.commentary).toContain('\\(text-to-speech\\)');
      expect(unescape(body.commentary)).toBe(LIVE_TEST_CAPTION);
    }
  });
});

describe('Telegram Drafts-ready preview shows the full caption', () => {
  const notice = {
    repoName: 'autopilot-live-test',
    repoFullName: 'WebDesigner786/autopilot-live-test',
    cardTitle: 'Autopilot Live Test',
    cardTagline: 'Throwaway test repo',
    previewText: 'x',
    portraitUrl: 'https://media.m-abdullah.me/p.jpg',
    landscapeUrl: 'https://media.m-abdullah.me/l.jpg',
    dryRun: false,
    finalCaptions: [
      {
        platform: 'linkedin' as const,
        lang: 'en',
        format: 'video' as const,
        caption: LIVE_TEST_CAPTION,
        mediaUrl: 'https://media.m-abdullah.me/media/autopilot-live-test/en/landscape.70aafa6614ab.mp4',
        enabled: true,
      },
    ],
  };

  it('includes the whole 707-char caption (was cut at "(text-t...")', () => {
    const msg = formatDraftsReadyMessage(notice);
    expect(msg).toContain('Voiceover: AI-generated (text-to-speech).');
    expect(msg).toContain(`Caption (${LIVE_TEST_CAPTION.length} chars, full text):`);
    expect(msg).not.toContain('(text-t...');
  });

  it('splits long messages into numbered parts without dropping text', () => {
    const lines = Array.from({ length: 300 }, (_, i) => `line ${i} ${'x'.repeat(40)}`);
    lines.push('y'.repeat(9000)); // a single over-long line is hard-split
    const text = lines.join('\n');
    const parts = splitTelegramText(text);
    expect(parts.length).toBeGreaterThan(2);
    for (const [i, p] of parts.entries()) {
      expect(p.length).toBeLessThanOrEqual(TELEGRAM_MAX_MESSAGE_CHARS);
      expect(p.startsWith(`(${i + 1}/${parts.length})\n`)).toBe(true);
    }
    const rejoined = parts.map((p) => p.replace(/^\(\d+\/\d+\)\n/, '')).join('');
    expect(rejoined.replace(/\n/g, '')).toBe(text.replace(/\n/g, ''));
    expect(splitTelegramText('short')).toEqual(['short']);
  });

  it('sends every part, in order', async () => {
    const fetchFn = vi.fn<typeof fetch>(async () => new Response('{}', { status: 200 }));
    const long = Array.from({ length: 200 }, (_, i) => `row ${i} ${'z'.repeat(50)}`).join('\n');
    const r = await sendTelegramMessage(long, {
      env: { TELEGRAM_BOT_TOKEN: 't', TELEGRAM_CHAT_ID: 'c' } as NodeJS.ProcessEnv,
      fetchFn,
    });
    expect(r.sent).toBe(true);
    const sent = fetchFn.mock.calls.map((c) => (JSON.parse(String(c[1]?.body)) as { text: string }).text);
    expect(sent.length).toBe(splitTelegramText(long).length);
    expect(sent.length).toBeGreaterThan(1);
    expect(sent.at(-1)).toContain('row 199');
  });
});
