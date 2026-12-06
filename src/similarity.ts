import type { ProjectBrief } from './brief.js';
import { factsFromBrief, filterSupportedHashtags, findUnsupportedClaims } from './claim-guard.js';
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
  /** The post's main link: the live site when there is one, otherwise the GitHub repo. */
  primaryLink: string;
  /** The public GitHub repository URL. LinkedIn/Facebook wave-2 posts link it next to the live site. */
  repoUrl?: string;
  /** GitHub detected a licence. Unknown counts as no licence (no "open source" claims). */
  hasLicense?: boolean;
  platform: PlatformName;
  language: VariantLang;
  hashtags: readonly string[];
  brief?: ProjectBrief;
}

const isGitHubUrl = (url: string | undefined): boolean => /^https?:\/\/(?:www\.)?github\.com\//i.test(url?.trim() ?? '');

/** Live link and repo link of a wave-2 post, each only when it exists. */
export function resolveSecondWaveLinks(ctx: Pick<SecondWaveCaptionContext, 'primaryLink' | 'repoUrl'>): {
  liveLink?: string;
  repoLink?: string;
} {
  const primary = ctx.primaryLink?.trim() || undefined;
  const repo = ctx.repoUrl?.trim() || undefined;
  const liveLink = primary && !isGitHubUrl(primary) ? primary : undefined;
  const repoLink = repo && isGitHubUrl(repo) ? repo : primary && isGitHubUrl(primary) ? primary : undefined;
  return { ...(liveLink ? { liveLink } : {}), ...(repoLink ? { repoLink } : {}) };
}

/**
 * Generates a fresh second-wave caption (a different feature and opening than Wave 1) so Wave 2
 * never repeats Wave 1 text.
 *
 * Wording rules (2026-12-06):
 * - Never copy brief content angles or their hooks: angles are notes for the writer, and hooks
 *   like "Here is how X works under the hood" promise an explanation the post or video does not give.
 * - Every link is labelled for what it is: "live" only for the live site, "code/GitHub" only for
 *   the repository. LinkedIn/Facebook carry both links when the repo has a live site; Instagram
 *   only says "link in bio".
 * - No claim about what a video shows: wave 2 may be a card or a video.
 */
export function buildDistinctSecondWaveCaption(
  ctx: SecondWaveCaptionContext,
  attempt: number = 1,
): { hook: string; caption: string } {
  const facts = factsFromBrief(ctx.brief, ctx.hasLicense);
  const stackList = (ctx.brief?.techStack ?? []).slice(0, 4).join(', ');
  const rawFeature = ctx.brief?.features?.[Math.min(attempt, Math.max(0, (ctx.brief?.features.length ?? 1) - 1))];
  // A brief feature that makes an unsupported claim is never posted; the tagline is used instead.
  const featureLine = rawFeature && findUnsupportedClaims(rawFeature, facts).length === 0 ? rawFeature : undefined;
  const keyNumber = ctx.brief?.keyNumbers?.[0];
  const tags = filterSupportedHashtags(ctx.hashtags, facts).slice(0, 7).join(' ');
  const { liveLink, repoLink } = resolveSecondWaveLinks(ctx);

  if (ctx.language === 'ur') {
    const hook =
      attempt <= 1
        ? `${ctx.cardTitle} par ek nazar: yeh kya karta hai aur kaise bana hai.`
        : `${ctx.cardTitle}: aik khaas feature aur iska tech stack.`;
    const bodyParts: string[] = [hook];
    bodyParts.push(featureLine ? `Khaas feature: ${featureLine}` : ctx.cardTagline);
    if (stackList) {
      bodyParts.push(`Tech stack: ${stackList}${keyNumber ? ` (${keyNumber})` : ''}.`);
    }
    if (ctx.platform === 'instagram') {
      bodyParts.push(`Link in bio se dekhein.`);
      if (tags) bodyParts.push(tags);
    } else if (ctx.platform === 'x') {
      const short = `${hook} ${liveLink ?? repoLink ?? ctx.primaryLink}`;
      return { hook, caption: short.slice(0, 275) };
    } else {
      if (liveLink) bodyParts.push(`Live app: ${liveLink}`);
      if (repoLink) bodyParts.push(`GitHub par code: ${repoLink}`);
      if (!liveLink && !repoLink) bodyParts.push(ctx.primaryLink);
    }
    return { hook, caption: bodyParts.join('\n\n') };
  }

  const hook =
    attempt <= 1
      ? `A closer look at ${ctx.cardTitle}: what it does and how it is built.`
      : `${ctx.cardTitle}: one key feature and the stack behind it.`;

  const bodyParts: string[] = [hook];
  bodyParts.push(featureLine ? `Key feature: ${featureLine}` : ctx.cardTagline);
  if (stackList || keyNumber) {
    const detail = [stackList ? `Built with ${stackList}` : null, keyNumber ? `Key number: ${keyNumber}` : null]
      .filter(Boolean)
      .join(' | ');
    bodyParts.push(`${detail}.`);
  }

  if (ctx.platform === 'instagram') {
    bodyParts.push(`Find it via the link in bio.`);
    if (tags) bodyParts.push(tags);
  } else if (ctx.platform === 'x') {
    const short = `${hook} ${liveLink ?? repoLink ?? ctx.primaryLink}`;
    return { hook, caption: short.slice(0, 275) };
  } else {
    if (liveLink) bodyParts.push(`Try it live: ${liveLink}`);
    if (repoLink) bodyParts.push(`Code on GitHub: ${repoLink}`);
    if (!liveLink && !repoLink) bodyParts.push(ctx.primaryLink);
    bodyParts.push(`Feedback is welcome.`);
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
