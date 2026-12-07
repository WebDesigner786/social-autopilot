/**
 * Caption link strategy (decision 19). Configured in brand/link-strategy.json:
 *  - LinkedIn: case study first, then the live app; Facebook: live app first, then the case study;
 *    Instagram: "link in bio" wording only, never a URL.
 *  - Case-study URL: <caseStudyBaseUrl><slug> with tracking tags
 *    utm_source=<platform>&utm_medium=social&utm_campaign=<slug>&utm_content=<wave1|wave2>-<lang>.
 *    Live-app and source links stay plain.
 *  - Wave 2 also links the source code (brief sourceUrl overrides the repo URL).
 *  - Per-repo overrides live at the top level of briefs/<repo>.json: sourceUrl, linkOrder, caseStudySlug.
 * The case-study link is checked (HTTP 200, 3 tries) just before posting; if it does not load it is
 * dropped from the caption (dropCaseStudyLinks), so a dead link is never posted.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { checkLiveUrl, type LiveUrlResult } from './live-url.js';
import type { PlatformName } from './platforms/types.js';

export const LINK_KINDS = ['caseStudy', 'live'] as const;
export type LinkKind = (typeof LINK_KINDS)[number];
export type LinkPlatform = 'linkedin' | 'facebook';
export type LinkLang = 'en' | 'ur';

const orderSchema = z
  .array(z.enum(LINK_KINDS))
  .min(1)
  .max(2)
  .refine((o) => new Set(o).size === o.length, 'order must not repeat a link kind');

export const linkStrategySchema = z.object({
  caseStudyBaseUrl: z
    .string()
    .url()
    .refine((u) => u.startsWith('https://') && u.endsWith('/'), 'caseStudyBaseUrl must be https and end with "/"'),
  utmMedium: z.string().regex(/^[a-z0-9_-]{1,32}$/).default('social'),
  platforms: z.object({
    linkedin: z.object({ order: orderSchema }),
    facebook: z.object({ order: orderSchema }),
    instagram: z.object({ mode: z.literal('link-in-bio') }),
  }),
  feed: z
    .object({
      enabled: z.boolean(),
      baseUrl: z.string().url(),
    })
    .default({ enabled: true, baseUrl: 'https://media.m-abdullah.me/projects' }),
});
export type LinkStrategy = z.infer<typeof linkStrategySchema>;

export const DEFAULT_LINK_STRATEGY_FILE = 'brand/link-strategy.json';

export const DEFAULT_LINK_STRATEGY: LinkStrategy = {
  caseStudyBaseUrl: 'https://www.m-abdullah.me/projects/',
  utmMedium: 'social',
  platforms: {
    linkedin: { order: ['caseStudy', 'live'] },
    facebook: { order: ['live', 'caseStudy'] },
    instagram: { mode: 'link-in-bio' },
  },
  feed: { enabled: true, baseUrl: 'https://media.m-abdullah.me/projects' },
};

/** Loads brand/link-strategy.json. A missing file gives the defaults; an invalid file throws (fail closed). */
export function loadLinkStrategy(file: string = DEFAULT_LINK_STRATEGY_FILE): LinkStrategy {
  let raw: string;
  try {
    raw = readFileSync(path.resolve(file), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return DEFAULT_LINK_STRATEGY;
    throw error;
  }
  const parsed = linkStrategySchema.safeParse(JSON.parse(raw));
  if (!parsed.success) {
    throw new Error(`${file} is invalid: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  }
  return parsed.data;
}

/** Per-repo overrides (top level of briefs/<repo>.json). */
export const linkOverridesSchema = z.object({
  sourceUrl: z
    .string()
    .url()
    .refine((u) => u.startsWith('https://'), 'sourceUrl must be https')
    .optional(),
  linkOrder: z
    .object({ linkedin: orderSchema.optional(), facebook: orderSchema.optional() })
    .optional(),
  caseStudySlug: z
    .string()
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
    .max(60)
    .optional(),
});
export type LinkOverrides = z.infer<typeof linkOverridesSchema>;

/** Portfolio slug rules: lowercase letters, digits and single hyphens. */
export function toCaseStudySlug(repoName: string): string {
  const slug = repoName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
  if (!slug) throw new Error(`Cannot derive a case-study slug from "${repoName}".`);
  return slug;
}

/** Everything a caption needs to place its links; stored on the draft item. */
export interface ProjectLinks {
  slug: string;
  /** Case-study page without tracking tags. */
  caseStudyUrl: string;
  liveUrl?: string;
  /** Source code link (brief sourceUrl, else the repo URL). */
  sourceUrl: string;
  /** Repo URL as GitHub reports it (stripped from captions when sourceUrl overrides it). */
  repoUrl: string;
  order: Record<LinkPlatform, LinkKind[]>;
  utmMedium: string;
}

export function resolveProjectLinks(input: {
  repoName: string;
  liveUrl?: string | null;
  repoUrl: string;
  overrides?: LinkOverrides | null;
  strategy?: LinkStrategy;
}): ProjectLinks {
  const strategy = input.strategy ?? DEFAULT_LINK_STRATEGY;
  const slug = input.overrides?.caseStudySlug ?? toCaseStudySlug(input.repoName);
  const live = input.liveUrl?.trim() || undefined;
  return {
    slug,
    caseStudyUrl: `${strategy.caseStudyBaseUrl}${slug}`,
    ...(live ? { liveUrl: live } : {}),
    sourceUrl: input.overrides?.sourceUrl?.trim() || input.repoUrl.trim(),
    repoUrl: input.repoUrl.trim(),
    order: {
      linkedin: [...(input.overrides?.linkOrder?.linkedin ?? strategy.platforms.linkedin.order)],
      facebook: [...(input.overrides?.linkOrder?.facebook ?? strategy.platforms.facebook.order)],
    },
    utmMedium: strategy.utmMedium,
  };
}

/** Case-study URL with tracking tags (case-study links only). */
export function caseStudyUrlFor(
  links: Pick<ProjectLinks, 'caseStudyUrl' | 'slug' | 'utmMedium'>,
  platform: PlatformName,
  wave: 1 | 2,
  lang: LinkLang,
): string {
  const params = new URLSearchParams({
    utm_source: platform,
    utm_medium: links.utmMedium,
    utm_campaign: links.slug,
    utm_content: `wave${wave}-${lang}`,
  });
  return `${links.caseStudyUrl}?${params.toString()}`;
}

const URL_RE = /https?:\/\/[^\s<>"')\]]+/gi;
const TRAILING_PUNCT_RE = /[.,;:!?]+$/;

function normalizeUrl(url: string): string {
  return url.trim().replace(TRAILING_PUNCT_RE, '').replace(/\/+$/, '').toLowerCase();
}

/** All http(s) URLs in a text, in order (trailing sentence punctuation removed). */
export function extractUrls(text: string): string[] {
  return [...text.matchAll(URL_RE)].map((m) => m[0].replace(TRAILING_PUNCT_RE, ''));
}

const LABEL_ONLY_RE = /^[\s\-–—:→👉🔗|•*]*$/u;

/**
 * Removes the given links (exact URL, or with a query string for `prefixUrls`) from a caption. A line
 * that is only a label for the link ("Try it live:", "Check it out here:") goes with it; a label
 * at the end of a longer line ("... Stack: X. Check it out here:") is cut back to the last sentence.
 */
export function stripLinks(text: string, urls: readonly (string | undefined)[], prefixUrls: readonly string[] = []): string {
  const exact = new Set(urls.filter((u): u is string => Boolean(u?.trim())).map(normalizeUrl));
  const prefixes = prefixUrls.map(normalizeUrl);
  const isKnown = (url: string) => {
    const n = normalizeUrl(url);
    const base = n.split(/[?#]/)[0]!.replace(/\/+$/, '');
    return exact.has(n) || exact.has(base) || prefixes.some((p) => base === p);
  };
  const out: string[] = [];
  for (const line of text.split('\n')) {
    const found = extractUrls(line);
    if (!found.some(isKnown)) {
      out.push(line);
      continue;
    }
    let rest = line.replace(URL_RE, (m) => (isKnown(m.replace(TRAILING_PUNCT_RE, '')) ? '' : m));
    rest = rest.replace(/[ \t]+$/g, '').replace(/[ \t]{2,}/g, ' ');
    if (LABEL_ONLY_RE.test(rest)) continue;
    if (/[:\-–—→👉🔗]\s*$/u.test(rest)) {
      // A trailing label ("Check it out here:"): drop it, keep the sentences before it.
      const cut = rest.replace(/[:\-–—→👉🔗\s]+$/u, '');
      const lastStop = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
      if (lastStop >= 0) rest = cut.slice(0, lastStop + 1);
      else if (cut.length <= 60) continue;
      else rest = `${cut}.`;
    }
    if (rest.trim()) out.push(rest.trimEnd());
  }
  return out
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const HASHTAG_PARAGRAPH_RE = /^(?:\s*#[\p{L}\p{N}_]+)+\s*$/u;

function insertBeforeHashtags(text: string, block: string): string {
  const paragraphs = text.trim().split(/\n{2,}/);
  const last = paragraphs.at(-1) ?? '';
  if (paragraphs.length > 1 && HASHTAG_PARAGRAPH_RE.test(last)) {
    return [...paragraphs.slice(0, -1), block, last].join('\n\n');
  }
  return `${text.trim()}\n\n${block}`;
}

const LABELS: Record<LinkLang, { caseStudy: string; live: string; source: string; bio: string }> = {
  en: { caseStudy: 'Case study', live: 'Try it live', source: 'Code on GitHub', bio: 'Link in bio.' },
  ur: { caseStudy: 'Case study', live: 'Live app', source: 'GitHub par code', bio: 'Link in bio se dekhein.' },
};

export interface LinkPlacement {
  platform: PlatformName;
  wave: 1 | 2;
  lang: LinkLang;
  links: ProjectLinks;
}

/** The exact link lines a caption gets, in order (empty for Instagram and other platforms). */
export function linkLinesFor(ctx: LinkPlacement): string[] {
  if (ctx.platform !== 'linkedin' && ctx.platform !== 'facebook') return [];
  const labels = LABELS[ctx.lang];
  const lines: string[] = [];
  for (const kind of ctx.links.order[ctx.platform]) {
    if (kind === 'caseStudy') {
      lines.push(`${labels.caseStudy}: ${caseStudyUrlFor(ctx.links, ctx.platform, ctx.wave, ctx.lang)}`);
    } else if (ctx.links.liveUrl) {
      lines.push(`${labels.live}: ${ctx.links.liveUrl}`);
    } else if (ctx.wave === 1) {
      // No live app: wave 1 links the source code in the live link's place.
      lines.push(`${labels.source}: ${ctx.links.sourceUrl}`);
    }
  }
  if (ctx.wave === 2 && !lines.some((l) => l.endsWith(ctx.links.sourceUrl))) {
    lines.push(`${labels.source}: ${ctx.links.sourceUrl}`);
  }
  return lines;
}

/**
 * Rewrites a caption's links to the strategy: every known link (live, repo, source, case study) is
 * removed from the text and the configured link block is added at the end (before a closing hashtag
 * paragraph). Instagram gets no URL, only the "link in bio" wording. Other platforms are unchanged.
 */
export function applyLinkStrategy(caption: string, ctx: LinkPlacement): string {
  const { links } = ctx;
  const known = [links.liveUrl, links.repoUrl, links.sourceUrl, links.caseStudyUrl];
  if (ctx.platform === 'instagram') {
    const stripped = stripLinks(caption, known, [links.caseStudyUrl]);
    return /link in bio/i.test(stripped) ? stripped : insertBeforeHashtags(stripped, LABELS[ctx.lang].bio);
  }
  if (ctx.platform !== 'linkedin' && ctx.platform !== 'facebook') return caption;
  const stripped = stripLinks(caption, known, [links.caseStudyUrl]);
  const block = linkLinesFor(ctx).join('\n');
  return block ? insertBeforeHashtags(stripped, block) : stripped;
}

/** Case-study links (with or without tracking tags) in a caption. */
export function findCaseStudyUrls(text: string, caseStudyBaseUrl: string): string[] {
  const base = caseStudyBaseUrl.toLowerCase();
  return extractUrls(text).filter((u) => u.toLowerCase().startsWith(base));
}

/** Removes every case-study link (and its "Case study:" label line) from a caption. */
export function dropCaseStudyLinks(text: string, caseStudyBaseUrl: string): string {
  const urls = findCaseStudyUrls(text, caseStudyBaseUrl);
  if (urls.length === 0) return text;
  const bases = [...new Set(urls.map((u) => u.split(/[?#]/)[0]!))];
  return stripLinks(text, urls, bases);
}

export const CASE_STUDY_ATTEMPTS = 3;
export const CASE_STUDY_BACKOFF_MS = [10_000, 20_000];

/** HTTP 200 check for a case-study page: 3 tries, exactly 200 (a redirect to a 404 page fails). */
export async function checkCaseStudyUrl(
  url: string,
  options: { fetchFn?: typeof fetch; sleep?: (ms: number) => Promise<void>; backoffMs?: readonly number[] } = {},
): Promise<LiveUrlResult> {
  return checkLiveUrl(url, {
    attempts: CASE_STUDY_ATTEMPTS,
    backoffMs: options.backoffMs ?? CASE_STUDY_BACKOFF_MS,
    acceptStatus: (s) => s === 200,
    ...(options.fetchFn ? { fetchFn: options.fetchFn } : {}),
    ...(options.sleep ? { sleep: options.sleep } : {}),
  });
}

export type CaseStudyChecker = (url: string) => Promise<LiveUrlResult>;

export interface CaseStudyFailSafeResult {
  text: string;
  /** Set when the caption had a case-study link that did not return HTTP 200 (it was removed). */
  dropped?: { url: string; result: LiveUrlResult };
}

/**
 * Just before posting: if the caption links a case study, check it returns HTTP 200. If not, drop the
 * link so the post goes out with the live/source link only. Results are cached per page per run.
 */
export async function applyCaseStudyFailSafe(
  text: string,
  options: { caseStudyBaseUrl: string; check: CaseStudyChecker; cache?: Map<string, Promise<LiveUrlResult>> },
): Promise<CaseStudyFailSafeResult> {
  const urls = findCaseStudyUrls(text, options.caseStudyBaseUrl);
  if (urls.length === 0) return { text };
  const page = urls[0]!.split(/[?#]/)[0]!;
  const cache = options.cache;
  let pending = cache?.get(page);
  if (!pending) {
    pending = options.check(page);
    cache?.set(page, pending);
  }
  const result = await pending;
  if (result.ok) return { text };
  return { text: dropCaseStudyLinks(text, options.caseStudyBaseUrl), dropped: { url: page, result } };
}

export function formatCaseStudyDroppedMessage(o: {
  repoFullName: string;
  platform: PlatformName;
  lang?: string;
  wave: number;
  url: string;
  result: LiveUrlResult;
  runUrl?: string | null;
}): string {
  return [
    `[social-autopilot] Case-study link dropped (${o.platform}${o.lang ? ` ${o.lang.toUpperCase()}` : ''}, wave ${o.wave})`,
    `Repo: ${o.repoFullName}`,
    `${o.url} did not return HTTP 200 (${o.result.detail ?? `HTTP ${o.result.status ?? '?'}`}, ${o.result.attempts} tries), so the post went out with the live/source link only. No dead link was posted.`,
    'Check that the portfolio is deployed with the project feed and that the "Publish the project feed" step succeeded (runbook section 14).',
    ...(o.runUrl ? [`Run: ${o.runUrl}`] : []),
  ].join('\n');
}
