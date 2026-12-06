/**
 * Claim guard: captions and hashtags must not claim facts the repo does not support.
 *
 * - Licence claims ("open source", "open-sourced", FOSS, "MIT licensed", #OpenSource, #OSS, #FOSS)
 *   are allowed only when GitHub detected a licence for the repo (an SPDX id other than NOASSERTION).
 * - "Official" (an affiliation the pipeline cannot verify) is never allowed.
 * - Adoption claims ("used by ...", "trusted by ...", "500 students") are allowed only when the
 *   number appears in the brief's key numbers.
 *
 * Unknown facts count as unsupported (a missing licence field means "no licence").
 */
import type { ProjectBrief } from './brief.js';

export interface RepoFacts {
  /** True only when GitHub detected a licence (SPDX id, not NOASSERTION). */
  hasLicense?: boolean;
  /** Brief key numbers: adoption claims must match one of these. */
  keyNumbers?: readonly string[];
}

export interface UnsupportedClaimHit {
  reason: string;
  excerpt: string;
}

/** GitHub's repo.license object: { key, spdx_id, ... } or null. */
export function hasDetectedLicense(license: { spdx_id?: string | null; key?: string | null } | null | undefined): boolean {
  const id = license?.spdx_id?.trim();
  return Boolean(id && id.toUpperCase() !== 'NOASSERTION');
}

const LICENSE_CLAIMS = /\bopen[- ]?sourced?\b|\bFOSS\b|\bOSS\b|\b(?:MIT|Apache|GPL|BSD)[- ]licen[cs]ed\b|\bfree software\b/i;
const OFFICIAL_CLAIM = /\bofficial(?:ly)?\b/i;
const ADOPTION_PHRASE = /\b(?:used|trusted|loved|relied on) by\b/i;
const ADOPTION_COUNT = /\b(\d[\d,.]*\s*(?:k|K)?\+?)\s+(?:active\s+)?(?:users|students|customers|downloads|installs|people|members)\b/;

const LICENSE_HASHTAG = /^#(?:open_?source\w*|oss|foss|freesoftware|floss)$/i;
const OFFICIAL_HASHTAG = /^#official\w*$/i;

function excerptAt(text: string, index: number): string {
  return text.slice(Math.max(0, index - 20), index + 50).replace(/\s+/g, ' ').trim();
}

export function findUnsupportedClaims(text: string, facts: RepoFacts = {}): UnsupportedClaimHit[] {
  const hits: UnsupportedClaimHit[] = [];
  if (!facts.hasLicense) {
    const m = LICENSE_CLAIMS.exec(text);
    if (m) hits.push({ reason: `licence claim "${m[0]}" but the repo has no detected licence`, excerpt: excerptAt(text, m.index) });
  }
  const off = OFFICIAL_CLAIM.exec(text);
  if (off) hits.push({ reason: `"${off[0]}" claims an affiliation that cannot be verified`, excerpt: excerptAt(text, off.index) });
  const keyText = (facts.keyNumbers ?? []).join(' ').toLowerCase();
  const adoption = ADOPTION_PHRASE.exec(text);
  if (adoption) hits.push({ reason: `adoption claim "${adoption[0]}" is not backed by the repo facts`, excerpt: excerptAt(text, adoption.index) });
  const count = ADOPTION_COUNT.exec(text);
  if (count && !keyText.includes(count[1]!.replace(/\s+/g, '').toLowerCase())) {
    hits.push({ reason: `adoption number "${count[0]}" is not in the brief's key numbers`, excerpt: excerptAt(text, count.index) });
  }
  return hits;
}

export function isUnsupportedHashtag(tag: string, facts: RepoFacts = {}): boolean {
  const t = tag.trim();
  if (OFFICIAL_HASHTAG.test(t)) return true;
  return !facts.hasLicense && LICENSE_HASHTAG.test(t);
}

/** Drops hashtags that claim unsupported facts (e.g. #OpenSource without a licence). */
export function filterSupportedHashtags(tags: readonly string[], facts: RepoFacts = {}): string[] {
  return tags.filter((t) => !isUnsupportedHashtag(t, facts));
}

/** Removes unsupported inline hashtags from a caption (Instagram captions carry hashtags in the text). */
export function stripUnsupportedInlineHashtags(text: string, facts: RepoFacts = {}): string {
  return text
    .replace(/(^|\s)(#[A-Za-z0-9_]+)/g, (whole, lead: string, tag: string) => (isUnsupportedHashtag(tag, facts) ? lead : whole))
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+$/gm, '');
}

export function formatClaimHits(hits: readonly UnsupportedClaimHit[]): string {
  return hits.map((h) => `${h.reason}: "${h.excerpt}"`).join('; ');
}

export function factsFromBrief(brief: ProjectBrief | undefined, hasLicense: boolean | undefined): RepoFacts {
  return { hasLicense: Boolean(hasLicense), keyNumbers: brief?.keyNumbers ?? [] };
}
