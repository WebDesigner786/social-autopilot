/**
 * Instagram caption fitting (Meta IG User Media reference: caption "Maximum 2200 characters,
 * 30 hashtags, and 20 @ tags"; over-limit captions fail container creation with error 36004).
 *
 * Shared by the publisher and the approval preview so both show the same text. Order of
 * sacrifice when the caption is too long: trailing hashtags first, then the body is shortened at a
 * word boundary. The AI voiceover disclosure (video posts) is never the thing that gets dropped.
 */

export const INSTAGRAM_CAPTION_MAX = 2200;
export const INSTAGRAM_HASHTAG_MAX = 30;
export const INSTAGRAM_MENTION_MAX = 20;

const HASHTAG_RE = /(^|\s)#[\p{L}\p{N}_]+/gu;
const MENTION_RE = /(^|\s)@[\p{L}\p{N}._]+/gu;

export interface FittedInstagramCaption {
  caption: string;
  /** True when a disclosure was requested and is present in `caption`. */
  disclosureIncluded: boolean;
  /** Human-readable notes about every change made (empty when the caption was untouched). */
  adjustments: string[];
}

function countMatches(text: string, re: RegExp): number {
  return [...text.matchAll(re)].length;
}

/** Removes the last hashtag token (and the whitespace before it). Returns null if none. */
function removeLastHashtag(text: string): string | null {
  const matches = [...text.matchAll(HASHTAG_RE)];
  const last = matches.at(-1);
  if (!last || last.index === undefined) return null;
  return (text.slice(0, last.index) + text.slice(last.index + last[0].length))
    .replace(/[ \t]+$/gm, '')
    .trimEnd();
}

export function fitInstagramCaption(
  raw: string,
  options: { disclosure?: string; maxLength?: number } = {},
): FittedInstagramCaption {
  const maxLength = options.maxLength ?? INSTAGRAM_CAPTION_MAX;
  const adjustments: string[] = [];
  let text = raw.trim();

  const hashtags = countMatches(text, HASHTAG_RE);
  if (hashtags > INSTAGRAM_HASHTAG_MAX) {
    const removed = hashtags - INSTAGRAM_HASHTAG_MAX;
    for (let i = 0; i < removed; i += 1) text = removeLastHashtag(text) ?? text;
    adjustments.push(`removed ${removed} hashtag(s) over the ${INSTAGRAM_HASHTAG_MAX}-hashtag limit`);
  }

  const mentions = [...text.matchAll(MENTION_RE)];
  if (mentions.length > INSTAGRAM_MENTION_MAX) {
    let seen = 0;
    text = text.replace(MENTION_RE, (m, lead: string) => {
      seen += 1;
      return seen > INSTAGRAM_MENTION_MAX ? `${lead}${m.slice(lead.length + 1)}` : m;
    });
    adjustments.push(
      `unlinked ${mentions.length - INSTAGRAM_MENTION_MAX} @mention(s) over the ${INSTAGRAM_MENTION_MAX}-tag limit`,
    );
  }

  const disclosure = options.disclosure?.trim();
  const alreadyHasDisclosure = Boolean(disclosure && text.includes(disclosure));
  const suffix = disclosure && !alreadyHasDisclosure ? `\n\n${disclosure}` : '';
  if (suffix.length >= maxLength) {
    // Pathological disclosure text; keep the caption and report it.
    adjustments.push('disclosure longer than the caption limit; omitted');
    return { caption: text.slice(0, maxLength), disclosureIncluded: false, adjustments };
  }
  const budget = maxLength - suffix.length;

  let droppedTags = 0;
  while (text.length > budget) {
    const next = removeLastHashtag(text);
    if (next === null) break;
    text = next;
    droppedTags += 1;
  }
  if (droppedTags > 0) {
    adjustments.push(`removed ${droppedTags} trailing hashtag(s) to fit ${maxLength} chars`);
  }

  if (text.length > budget) {
    const cut = text.slice(0, budget - 1);
    const lastSpace = cut.search(/\s\S*$/);
    text = `${(lastSpace > budget * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
    adjustments.push(`shortened the caption body to fit ${maxLength} chars`);
  }

  return {
    caption: `${text}${suffix}`,
    disclosureIncluded: Boolean(disclosure) && (alreadyHasDisclosure || suffix.length > 0),
    adjustments,
  };
}
