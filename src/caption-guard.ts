/**
 * Instruction-phrasing guard: a public caption must never contain a note written FOR the writer
 * (e.g. a brief's content angle "Discuss the backend and frontend setup without mentioning
 * restricted layout paths or config files.").
 *
 * Used in three places:
 *  1. Gemini copy validation (src/copy.ts): such output is rejected and retried, then the template.
 *  2. The wave-2 caption builder (src/similarity.ts) never copies brief angles into captions and
 *     drops an angle hook that reads like an instruction.
 *  3. Right before every publish (Announce and the queue): the post is blocked (the publisher
 *     throws, so it is recorded as a failure and nothing reaches the platform).
 */
import type { PlatformPublisher } from './platforms/types.js';

/** Writer-note verbs at the start of a sentence (never how a first-person post sentence starts). */
const NOTE_VERBS =
  /(?:^|[.!?]\s+|\n\s*)(?:Discuss|Introduce|Reflect on|Walk (?:through|the (?:viewer|audience|reader))|Highlight|Emphasi[sz]e|Mention|Describe|Explain|Showcase|Focus on|Talk about|Outline|Touch on|Avoid|Do not|Don't|Never mention|Discussing|Reflecting on|Highlighting|Showcasing|Walking through|Exploring (?:the|how|why))\b/g;
/** "Explore" is fine as a reader CTA ("Explore the live app"), not as a note about internals. */
const EXPLORE_NOTE =
  /(?:^|[.!?]\s+|\n\s*)Explore (?:how|why|the (?:backend|frontend|architecture|design|decisions?|trade-?offs?|schema|implementation|data model|pipeline|mechanism|reasoning|engineering|technical|core value|challenges?|lessons?))\b/g;
/** Phrases that only appear in briefs/prompts, anywhere in the text. */
const NOTE_PHRASES: Array<[RegExp, string]> = [
  [/\bwithout mentioning\b/i, '"without mentioning"'],
  [/\b(?:do not|don't|avoid|never) (?:mention|say|use|include|reveal)\b/i, 'a do-not instruction'],
  [/\blayout paths?\b|\bconfig(?:uration)? files?\b|\brestricted (?:layout|paths?|files?)\b/i, 'layout paths / config files'],
  [/\b(?:the|this) (?:post|caption|video|hook) should\b/i, '"the post/caption should"'],
  [/\b(?:target audience|content angle|call to action|CTA)\s*:/i, 'a brief/prompt label'],
  [/\bthe (?:viewer|audience|reader)s? (?:should|will learn)\b/i, 'audience-directed note'],
];

export interface InstructionPhrasingHit {
  reason: string;
  excerpt: string;
}

export function findInstructionPhrasing(text: string): InstructionPhrasingHit[] {
  const hits: InstructionPhrasingHit[] = [];
  const excerpt = (index: number) => text.slice(Math.max(0, index), index + 70).replace(/\s+/g, ' ').trim();
  for (const re of [NOTE_VERBS, EXPLORE_NOTE]) {
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) {
      const start = (m.index ?? 0) + m[0].search(/[A-Za-z]/);
      hits.push({ reason: `sentence starts like a writer note ("${m[0].trim().replace(/^[.!?\s]+/, '')}")`, excerpt: excerpt(start) });
    }
  }
  for (const [re, reason] of NOTE_PHRASES) {
    const m = re.exec(text);
    if (m) hits.push({ reason, excerpt: excerpt(m.index) });
  }
  return hits;
}

export function formatInstructionHits(hits: readonly InstructionPhrasingHit[]): string {
  return hits.map((h) => `${h.reason}: "${h.excerpt}"`).join('; ');
}

/** Wraps a publisher: a caption with instruction phrasing is never sent (the publish throws). */
export function withInstructionCaptionGuard(
  publisher: PlatformPublisher,
  options: { onBlocked?: (hits: InstructionPhrasingHit[]) => Promise<void> | void } = {},
): PlatformPublisher {
  return {
    name: publisher.name,
    envFlag: publisher.envFlag,
    isEnabled: (env) => publisher.isEnabled(env),
    async publish(payload, publishOptions) {
      const hits = findInstructionPhrasing(payload.text ?? '');
      if (hits.length > 0) {
        await options.onBlocked?.(hits);
        throw new Error(
          `Caption blocked before publishing: it contains instruction-style phrasing (${formatInstructionHits(hits)}). Nothing was sent to ${publisher.name}.`,
        );
      }
      return publisher.publish(payload, publishOptions);
    },
  };
}
