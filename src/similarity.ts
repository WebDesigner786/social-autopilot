import type { ProjectBrief } from './brief.js';
import { findInstructionPhrasing } from './caption-guard.js';
import type { VariantLang } from './lang-plan.js';
import type { PlatformName } from './platforms/types.js';

export const DEFAULT_CAPTION_SIMILARITY_THRESHOLD = 0.65;

export interface CaptionSimilarityResult {
  score: number;
  tokenJaccard: number;
  trigramJaccard: number;
  isTooSimilar: boolean;
  threshold: number;
}

const URL_RE = /\bhttps?:\/\/\S+|\bwww\.\S+/gi;
const HASHTAG_RE = /#[A-Za-z0-9_]+/g;

/**
 * Normalizes a social caption for overlap comparison by stripping URLs, hashtags,
 * and punctuation so shared links/tags don't artificially inflate or hide body duplication.
 */
export function normalizeCaptionTokens(text: string): string[] {
  return text
    .replace(URL_RE, ' ')
    .replace(HASHTAG_RE, ' ')
    .toLowerCase()
    .split(/\s+/)
    .map((tok) => tok.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''))
    .filter((tok) => tok.length >= 2);
}

function jaccardSimilarity(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const item of a) {
    if (b.has(item)) intersection += 1;
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function buildNgrams(tokens: readonly string[], n: number): Set<string> {
  const out = new Set<string>();
  if (tokens.length < n) {
    if (tokens.length > 0) out.add(tokens.join(' '));
    return out;
  }
  for (let i = 0; i <= tokens.length - n; i += 1) {
    out.add(tokens.slice(i, i + n).join(' '));
  }
  return out;
}

/**
 * Computes normalized overlap in [0, 1] between two captions for the same repo+platform.
 * Uses the maximum of token Jaccard and 3-gram shingle Jaccard so both verbatim repetition
 * and minor rewording are caught reliably.
 */
export function computeCaptionSimilarity(
  firstCaption: string,
  secondCaption: string,
  threshold: number = DEFAULT_CAPTION_SIMILARITY_THRESHOLD,
): CaptionSimilarityResult {
  const tokensA = normalizeCaptionTokens(firstCaption);
  const tokensB = normalizeCaptionTokens(secondCaption);

  const tokenJaccard = jaccardSimilarity(new Set(tokensA), new Set(tokensB));
  const trigramJaccard = jaccardSimilarity(buildNgrams(tokensA, 3), buildNgrams(tokensB, 3));
  const score = Math.round(Math.max(tokenJaccard, trigramJaccard) * 1000) / 1000;

  return {
    score,
    tokenJaccard: Math.round(tokenJaccard * 1000) / 1000,
    trigramJaccard: Math.round(trigramJaccard * 1000) / 1000,
    isTooSimilar: score >= threshold,
    threshold,
  };
}

export interface SecondWaveCaptionContext {
  repoName: string;
  cardTitle: string;
  cardTagline: string;
  primaryLink: string;
  platform: PlatformName;
  language: VariantLang;
  hashtags: readonly string[];
  brief?: ProjectBrief;
}

/**
 * Generates a fresh second-wave caption using an alternate grounded angle (behind-the-scenes,
 * demo, or tech-deep-dive) and a distinct opening hook so Wave 2 never repeats Wave 1 text.
 */
export function buildDistinctSecondWaveCaption(
  ctx: SecondWaveCaptionContext,
  attempt: number = 1,
): { hook: string; caption: string } {
  const angles = ctx.brief?.contentAngles ?? [];
  const preferredTypes =
    attempt <= 1
      ? ['behind-the-scenes', 'demo', 'tech-deep-dive', 'lesson-learned']
      : ['tech-deep-dive', 'lesson-learned', 'demo', 'behind-the-scenes'];
  const pickedAngle =
    preferredTypes
      .map((t) => angles.find((a) => a.type === t))
      .find((a): a is NonNullable<typeof a> => Boolean(a)) ?? angles[1];

  const stackList = (ctx.brief?.techStack ?? []).slice(0, 4).join(', ');
  const featureLine = ctx.brief?.features?.[Math.min(attempt, Math.max(0, (ctx.brief?.features.length ?? 1) - 1))];
  const keyNumber = ctx.brief?.keyNumbers?.[0];
  const tags = ctx.hashtags.slice(0, 7).join(' ');

  if (ctx.language === 'ur') {
    const hook =
      attempt <= 1
        ? `${ctx.cardTitle} ke peeche architecture aur real workflow walkthrough:`
        : `${ctx.cardTitle} banate waqt key engineering lesson aur live breakdown:`;
    const bodyParts: string[] = [hook];
    if (featureLine) {
      bodyParts.push(`Is video mein core highlight dekhein: ${featureLine}`);
    } else {
      bodyParts.push(`${ctx.cardTagline}`);
    }
    if (stackList) {
      bodyParts.push(`Technical setup: ${stackList}${keyNumber ? ` (${keyNumber})` : ''}.`);
    }
    if (ctx.platform === 'instagram') {
      bodyParts.push(`Full demo aur source code dekhne ke liye link in bio check karein.`);
      if (tags) bodyParts.push(tags);
    } else {
      bodyParts.push(`Complete repository aur live walkthrough yahan dekhein: ${ctx.primaryLink}`);
    }
    return { hook, caption: bodyParts.join('\n\n') };
  }

  // English second-wave alternate angle
  const hook =
    attempt <= 1
      ? (pickedAngle?.hook && findInstructionPhrasing(pickedAngle.hook).length === 0 ? pickedAngle.hook : null) ||
        `Inside the build of ${ctx.cardTitle}: architecture & live walkthrough`
      : `Engineering notes from shipping ${ctx.cardTitle} (${stackList || 'full-stack build'})`;

  const bodyParts: string[] = [hook];
  // Never copy pickedAngle.angle: it is an editorial note FOR the writer ("Discuss ...", "Explore
  // ... without mentioning ..."), not post text.
  if (featureLine) {
    bodyParts.push(`Key detail worth inspecting in the repo: ${featureLine}`);
  } else {
    bodyParts.push(`What this focuses on: ${ctx.cardTagline}`);
  }
  if (stackList || keyNumber) {
    const detail = [
      stackList ? `Built with ${stackList}` : null,
      keyNumber ? `repo snapshot: ${keyNumber}` : null,
    ]
      .filter(Boolean)
      .join(' — ');
    bodyParts.push(`${detail}.`);
  }

  if (ctx.platform === 'instagram') {
    bodyParts.push(`See the full build and source code via the link in bio.`);
    if (tags) bodyParts.push(tags);
  } else if (ctx.platform === 'x') {
    const short = `${hook} — ${ctx.primaryLink}`;
    return { hook, caption: short.slice(0, 275) };
  } else {
    bodyParts.push(
      `If you want to inspect the architecture or share feedback on the implementation, check it out below.`,
    );
    bodyParts.push(ctx.primaryLink);
  }

  return { hook, caption: bodyParts.join('\n\n') };
}

export interface AntiDuplicateCheckResult {
  allowed: boolean;
  caption: string;
  hook?: string;
  regenerated: boolean;
  initialSimilarity: CaptionSimilarityResult;
  finalSimilarity: CaptionSimilarityResult;
  blockReason?: string;
}

/**
 * Checks a candidate second-wave caption against the wave-1 caption for the same repo+platform.
 * If overlap >= threshold: regenerates ONCE (via custom `regenerateFn` or grounded alternate-angle
 * generator) and re-checks. If overlap is STILL >= threshold, returns `allowed: false` so the
 * caller blocks posting and alerts via Telegram.
 */
export async function enforceCaptionSimilarityGuard(params: {
  wave1Caption: string | undefined;
  candidateCaption: string;
  candidateHook?: string;
  threshold?: number;
  regenerateOnce: () => Promise<{ caption: string; hook?: string }> | { caption: string; hook?: string };
}): Promise<AntiDuplicateCheckResult> {
  const threshold = params.threshold ?? DEFAULT_CAPTION_SIMILARITY_THRESHOLD;
  if (!params.wave1Caption?.trim()) {
    const zero: CaptionSimilarityResult = {
      score: 0,
      tokenJaccard: 0,
      trigramJaccard: 0,
      isTooSimilar: false,
      threshold,
    };
    return {
      allowed: true,
      caption: params.candidateCaption,
      hook: params.candidateHook,
      regenerated: false,
      initialSimilarity: zero,
      finalSimilarity: zero,
    };
  }

  const initial = computeCaptionSimilarity(params.wave1Caption, params.candidateCaption, threshold);
  if (!initial.isTooSimilar) {
    return {
      allowed: true,
      caption: params.candidateCaption,
      hook: params.candidateHook,
      regenerated: false,
      initialSimilarity: initial,
      finalSimilarity: initial,
    };
  }

  // High overlap detected -> regenerate ONCE and re-verify
  const regenerated = await params.regenerateOnce();
  const afterRegen = computeCaptionSimilarity(params.wave1Caption, regenerated.caption, threshold);
  if (!afterRegen.isTooSimilar) {
    return {
      allowed: true,
      caption: regenerated.caption,
      hook: regenerated.hook ?? params.candidateHook,
      regenerated: true,
      initialSimilarity: initial,
      finalSimilarity: afterRegen,
    };
  }

  return {
    allowed: false,
    caption: regenerated.caption,
    hook: regenerated.hook ?? params.candidateHook,
    regenerated: true,
    initialSimilarity: initial,
    finalSimilarity: afterRegen,
    blockReason: `Caption similarity remained above threshold after regeneration (initial=${initial.score}, regenerated=${afterRegen.score}, threshold=${threshold}).`,
  };
}
