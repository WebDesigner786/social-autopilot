import { getProductName } from './product-names.js';
import { z } from 'zod';
import type { ProjectBrief } from './brief.js';
import { findInstructionPhrasing, formatInstructionHits } from './caption-guard.js';
import { factsFromBrief, filterSupportedHashtags, findUnsupportedClaims, formatClaimHits, stripUnsupportedInlineHashtags } from './claim-guard.js';
import { DEFAULT_GEMINI_MODEL, getGeminiFallbackModel } from './env.js';
import {
  callGeminiWithRetry,
  GEMINI_API_BASE,
  type GeminiRetryOptions,
} from './gemini.js';
import type { FetchLike } from './github.js';
import { redactErrorMessage } from './redact.js';
import { FALLBACK_VOICE_GUIDE, loadVoiceGuide } from './voice.js';
import { findHindiVocabularyInRomanUrdu, findNonLatinLetters } from './urdu-text-guard.js';

export { GEMINI_API_BASE };
export const MAX_README_CHARS = 5000;
export const X_LINK_PLACEHOLDER = '{{LINK}}';
export const MAX_EMOJIS_PER_POST = 2;

export const LINKEDIN_MIN_CHARS = 600;
export const LINKEDIN_MAX_CHARS = 1000;
export const FACEBOOK_MIN_CHARS = 300;
export const FACEBOOK_MAX_CHARS = 600;
export const X_MAX_CHARS = 270;
export const MIN_HASHTAGS = 5;
export const MAX_HASHTAGS = 8;

const EMOJI_RE = /\p{Extended_Pictographic}/gu;
const HASHTAG_TOKEN_RE = /#[A-Za-z0-9_]+/g;
const CLICKABLE_LINK_RE = /(?:https?:\/\/|\bwww\.)/i;

export interface RepoCopyInput {
  name: string;
  description: string | null;
  readme: string;
  language: string | null;
  topics: string[];
  homepageUrl: string | null;
  repoUrl: string;
  brief?: ProjectBrief;
  /** Phase E1 backlog: an older project, never presented as newly launched. */
  isBacklog?: boolean;
  /** True only when GitHub detected a licence; otherwise "open source" claims are rejected. */
  hasLicense?: boolean;
}

export interface GeneratedCopy {
  linkedin: string;
  facebook: string;
  facebookRomanUrdu: string;
  instagram: string;
  instagramRomanUrdu: string;
  x: string;
  hashtags: string[];
  cardTitle: string;
  cardTagline: string;
  techStack: string[];
}

export interface GenerateCopyOptions {
  apiKey?: string;
  model?: string;
  fallbackModel?: string;
  voiceGuide?: string;
  voiceGuidePath?: string;
  fetchFn?: FetchLike;
  retryOptions?: GeminiRetryOptions;
}

export interface GenerateCopyResult {
  copy: GeneratedCopy;
  source: 'gemini' | 'fallback';
  model: string;
  usedFallbackModel?: boolean;
  attempts: number;
  fallbackReason?: string;
}

export const GEMINI_COPY_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    linkedin: {
      type: 'STRING',
      description: 'LinkedIn post (600-1000 chars, short paragraphs, ends with the primary link, max 2 emojis).',
    },
    facebook: {
      type: 'STRING',
      description: 'Facebook Page post in English (300-600 chars, first person, factual, max 2 emojis).',
    },
    facebookRomanUrdu: {
      type: 'STRING',
      description:
        'Facebook Page post in natural everyday Roman-Urdu with English tech terms (300-600 chars, first person, factual, max 2 emojis).',
    },
    instagram: {
      type: 'STRING',
      description:
        'Instagram caption in English with no clickable URLs, includes "link in bio", 5-8 hashtags, max 2 emojis.',
    },
    instagramRomanUrdu: {
      type: 'STRING',
      description:
        'Instagram caption in natural everyday Roman-Urdu with English tech terms, no clickable URLs, includes "link in bio", 5-8 hashtags, max 2 emojis.',
    },
    x: {
      type: 'STRING',
      description: `X post with max 270 chars including the ${X_LINK_PLACEHOLDER} link placeholder, max 2 emojis.`,
    },
    hashtags: {
      type: 'ARRAY',
      items: { type: 'STRING' },
      description: '5 to 8 relevant hashtags formatted like #TypeScript.',
    },
    cardTitle: {
      type: 'STRING',
      description: 'Short, clean project title for a social preview card.',
    },
    cardTagline: {
      type: 'STRING',
      description: 'Concise factual one-line tagline describing what the repo does.',
    },
    techStack: {
      type: 'ARRAY',
      items: { type: 'STRING' },
      description: 'Technologies strictly present in the repository metadata or README.',
    },
  },
  required: [
    'linkedin',
    'facebook',
    'facebookRomanUrdu',
    'instagram',
    'instagramRomanUrdu',
    'x',
    'hashtags',
    'cardTitle',
    'cardTagline',
    'techStack',
  ],
} as const;

export function countEmojis(text: string): number {
  return text.match(EMOJI_RE)?.length ?? 0;
}

export function extractHashtagsFromText(text: string): string[] {
  return text.match(HASHTAG_TOKEN_RE) ?? [];
}

export function truncateReadme(readme: string, maxChars = MAX_README_CHARS): string {
  const trimmed = readme.trim();
  if (trimmed.length <= maxChars) {
    return trimmed;
  }
  return trimmed.slice(0, maxChars).trimEnd();
}

export function getPrimaryLink(input: Pick<RepoCopyInput, 'homepageUrl' | 'repoUrl'>): string {
  return input.homepageUrl?.trim() || input.repoUrl.trim();
}

function normalizeLinkForEndingCheck(link: string): string {
  return link.trim().replace(/\/+$/, '');
}

function textEndsWithLink(text: string, expectedLink: string): boolean {
  const normalizedText = text.trim().replace(/\/+$/, '');
  const normalizedExpected = normalizeLinkForEndingCheck(expectedLink);
  return normalizedText.endsWith(normalizedExpected);
}

export function normalizeHashtag(raw: string): string | null {
  const cleaned = raw.trim().replace(/^#+/, '').replace(/[^A-Za-z0-9_]/g, '');
  if (!cleaned) {
    return null;
  }
  return `#${cleaned}`;
}

export function createCopySchema(input: Pick<RepoCopyInput, 'homepageUrl' | 'repoUrl'>) {
  const expectedLink = getPrimaryLink(input);

  return z.object({
    linkedin: z
      .string()
      .trim()
      .min(LINKEDIN_MIN_CHARS, `linkedin must be at least ${LINKEDIN_MIN_CHARS} characters`)
      .max(LINKEDIN_MAX_CHARS, `linkedin must be at most ${LINKEDIN_MAX_CHARS} characters`)
      .refine((val) => /\n\s*\n/.test(val), 'linkedin must use short paragraphs separated by blank lines')
      .refine((val) => textEndsWithLink(val, expectedLink), `linkedin must end with "${expectedLink}"`)
      .refine(
        (val) => countEmojis(val) <= MAX_EMOJIS_PER_POST,
        `linkedin must contain at most ${MAX_EMOJIS_PER_POST} emojis`,
      ),
    facebook: z
      .string()
      .trim()
      .min(FACEBOOK_MIN_CHARS, `facebook must be at least ${FACEBOOK_MIN_CHARS} characters`)
      .max(FACEBOOK_MAX_CHARS, `facebook must be at most ${FACEBOOK_MAX_CHARS} characters`)
      .refine(
        (val) => countEmojis(val) <= MAX_EMOJIS_PER_POST,
        `facebook must contain at most ${MAX_EMOJIS_PER_POST} emojis`,
      ),
    facebookRomanUrdu: z
      .string()
      .trim()
      .min(FACEBOOK_MIN_CHARS, `facebookRomanUrdu must be at least ${FACEBOOK_MIN_CHARS} characters`)
      .max(FACEBOOK_MAX_CHARS, `facebookRomanUrdu must be at most ${FACEBOOK_MAX_CHARS} characters`)
      .refine(
        (val) => countEmojis(val) <= MAX_EMOJIS_PER_POST,
        `facebookRomanUrdu must contain at most ${MAX_EMOJIS_PER_POST} emojis`,
      )
      .refine(
        (val) => findNonLatinLetters(val).length === 0,
        'facebookRomanUrdu must be Roman Urdu in Latin letters only (no Urdu, Devanagari or other non-Latin script)',
      )
      .refine(
        (val) => findHindiVocabularyInRomanUrdu(val).length === 0,
        'facebookRomanUrdu must use standard Urdu words, not Sanskrit-derived Hindi (e.g. istemal not prayog, masla not samasya)',
      ),
    instagram: z
      .string()
      .trim()
      .min(60, 'instagram caption is too short')
      .max(2200, 'instagram caption exceeds platform limit')
      .refine((val) => !CLICKABLE_LINK_RE.test(val), 'instagram must not contain clickable URLs (http/https/www)')
      .refine((val) => /link in bio/i.test(val), 'instagram must mention "link in bio"')
      .refine((val) => {
        const count = extractHashtagsFromText(val).length;
        return count >= MIN_HASHTAGS && count <= MAX_HASHTAGS;
      }, `instagram must include ${MIN_HASHTAGS}-${MAX_HASHTAGS} hashtags`)
      .refine(
        (val) => countEmojis(val) <= MAX_EMOJIS_PER_POST,
        `instagram must contain at most ${MAX_EMOJIS_PER_POST} emojis`,
      ),
    instagramRomanUrdu: z
      .string()
      .trim()
      .min(60, 'instagramRomanUrdu caption is too short')
      .max(2200, 'instagramRomanUrdu caption exceeds platform limit')
      .refine(
        (val) => !CLICKABLE_LINK_RE.test(val),
        'instagramRomanUrdu must not contain clickable URLs (http/https/www)',
      )
      .refine((val) => /link in bio/i.test(val), 'instagramRomanUrdu must mention "link in bio"')
      .refine((val) => {
        const count = extractHashtagsFromText(val).length;
        return count >= MIN_HASHTAGS && count <= MAX_HASHTAGS;
      }, `instagramRomanUrdu must include ${MIN_HASHTAGS}-${MAX_HASHTAGS} hashtags`)
      .refine(
        (val) => countEmojis(val) <= MAX_EMOJIS_PER_POST,
        `instagramRomanUrdu must contain at most ${MAX_EMOJIS_PER_POST} emojis`,
      )
      .refine(
        (val) => findNonLatinLetters(val).length === 0,
        'instagramRomanUrdu must be Roman Urdu in Latin letters only (no Urdu, Devanagari or other non-Latin script)',
      )
      .refine(
        (val) => findHindiVocabularyInRomanUrdu(val).length === 0,
        'instagramRomanUrdu must use standard Urdu words, not Sanskrit-derived Hindi (e.g. istemal not prayog, masla not samasya)',
      ),
    x: z
      .string()
      .trim()
      .min(20, 'x post is too short')
      .max(X_MAX_CHARS, `x must be at most ${X_MAX_CHARS} characters including ${X_LINK_PLACEHOLDER}`)
      .refine(
        (val) => val.includes(X_LINK_PLACEHOLDER),
        `x must include the ${X_LINK_PLACEHOLDER} link placeholder`,
      )
      .refine(
        (val) => countEmojis(val) <= MAX_EMOJIS_PER_POST,
        `x must contain at most ${MAX_EMOJIS_PER_POST} emojis`,
      ),
    hashtags: z
      .array(z.string().trim().regex(/^#[A-Za-z0-9_]+$/, 'hashtags must be formatted like #Tag'))
      .min(MIN_HASHTAGS, `hashtags must contain at least ${MIN_HASHTAGS} items`)
      .max(MAX_HASHTAGS, `hashtags must contain at most ${MAX_HASHTAGS} items`),
    cardTitle: z.string().trim().min(2, 'cardTitle is required').max(70, 'cardTitle is too long'),
    cardTagline: z.string().trim().min(10, 'cardTagline is required').max(150, 'cardTagline is too long'),
    techStack: z
      .array(z.string().trim().min(1).max(40))
      .min(1, 'techStack must contain at least 1 item')
      .max(10, 'techStack must contain at most 10 items'),
  });
}

function normalizeRawCopyPayload(raw: unknown): unknown {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return raw;
  }

  const record = { ...(raw as Record<string, unknown>) };

  if (Array.isArray(record.hashtags)) {
    const deduped: string[] = [];
    const seen = new Set<string>();
    for (const item of record.hashtags) {
      if (typeof item !== 'string') continue;
      const normalized = normalizeHashtag(item);
      if (!normalized) continue;
      const key = normalized.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        deduped.push(normalized);
      }
    }
    record.hashtags = deduped;
  }

  if (Array.isArray(record.techStack)) {
    const deduped: string[] = [];
    const seen = new Set<string>();
    for (const item of record.techStack) {
      if (typeof item !== 'string') continue;
      const trimmed = item.trim();
      if (!trimmed) continue;
      const key = trimmed.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        deduped.push(trimmed);
      }
    }
    record.techStack = deduped;
  }

  return record;
}

export function buildSystemPrompt(voiceGuide: string = FALLBACK_VOICE_GUIDE): string {
  return [
    'You write grounded, concise social media announcements for Muhammad Abdullah, a BSCS student at NUST SEECS and full-stack developer.',
    '',
    'Brand Voice Guide (from brand/voice.md — follow closely):',
    voiceGuide.trim(),
    '',
    'Output Format Constraints:',
    `- linkedin: ${LINKEDIN_MIN_CHARS}-${LINKEDIN_MAX_CHARS} characters, short paragraphs separated by blank lines (\\n\\n), and MUST end with the exact primary link provided.`,
    `- facebook: ${FACEBOOK_MIN_CHARS}-${FACEBOOK_MAX_CHARS} characters in English, clear and conversational, may include the primary link.`,
    `- facebookRomanUrdu: ${FACEBOOK_MIN_CHARS}-${FACEBOOK_MAX_CHARS} characters in natural everyday Roman-Urdu (keeping technical terms in English), clear and grounded, may include the primary link.`,
    `- instagram: English caption with NO clickable URLs (no http://, https://, or www.), explicitly tell readers "link in bio", and include ${MIN_HASHTAGS}-${MAX_HASHTAGS} hashtags.`,
    `- instagramRomanUrdu: Natural Roman-Urdu caption (keeping technical terms in English) with NO clickable URLs (no http://, https://, or www.), explicitly include "link in bio", and include ${MIN_HASHTAGS}-${MAX_HASHTAGS} hashtags.`,
    '- Roman-Urdu fields (facebookRomanUrdu, instagramRomanUrdu) must use Latin letters only and standard Urdu (Persian/Arabic-derived) vocabulary, never Sanskrit-derived Hindi words (write istemal, masla, hal, sahulat, zaroori, maqsad, waqt; never prayog, upyog, samasya, samadhan, suvidha, aavashyak, uddeshya, samay).',
    `- x: maximum ${X_MAX_CHARS} characters TOTAL including the literal link placeholder ${X_LINK_PLACEHOLDER}. Always include ${X_LINK_PLACEHOLDER} instead of a raw URL.`,
    `- hashtags: array of ${MIN_HASHTAGS}-${MAX_HASHTAGS} relevant hashtags formatted with a leading # (e.g. "#TypeScript").`,
    '- cardTitle: concise display title for the project.',
    '- cardTagline: single factual sentence summarizing what the project does (10-140 chars).',
    '- techStack: array of technologies strictly supported by the repository language, topics, brief, or README.',
  ].join('\n');
}

export function buildUserPrompt(input: RepoCopyInput): string {
  const primaryLink = getPrimaryLink(input);
  const readmeSnippet = truncateReadme(input.readme, MAX_README_CHARS);
  const hasLiveSite = Boolean(input.homepageUrl?.trim());

  const lines = [
    'Generate structured social media copy for this GitHub repository using ONLY the facts below.',
    '',
    `Repository Name: ${input.name}`,
    ...(getProductName(input.name)
      ? [`Product Name (use exactly this spelling and capitalisation, never the repository slug): ${getProductName(input.name)}`]
      : []),
    `Repository URL: ${input.repoUrl}`,
    `Live Homepage URL: ${hasLiveSite ? input.homepageUrl : 'None (do NOT claim the project is live or deployed)'}`,
    `Primary Link (must appear at the very end of linkedin): ${primaryLink}`,
    `Primary Language: ${input.language ?? 'Not specified'}`,
    `Topics: ${input.topics.length > 0 ? input.topics.join(', ') : 'None'}`,
    `Description: ${input.description?.trim() || 'None provided'}`,
    `Licence: ${input.hasLicense ? 'detected' : 'NONE detected (never call it open source / open-sourced, never use #OpenSource, #OSS or #FOSS)'}`,
    'Never call the project "official" and never claim adoption ("used by", user/student counts) unless it is in Key Numbers.',
  ];
  if (input.isBacklog) {
    lines.push(
      '',
      'IMPORTANT: this is a project I built earlier, not a new launch. Present it as "a project I built earlier" / "from my portfolio".',
      'Never say "just launched", "just shipped", "just published", "new", "today" or similar.',
    );
  }

  if (input.brief) {
    lines.push(
      '',
      'Grounded Project Brief (use as primary factual source):',
      `- One-liner: ${input.brief.oneLiner}`,
      `- Problem: ${input.brief.problem}`,
      `- Solution: ${input.brief.solution}`,
      `- Verified Features: ${input.brief.features.join(' | ')}`,
      `- Tech Stack: ${input.brief.techStack.join(', ')}`,
      `- Target Audience: ${input.brief.targetAudience}`,
      `- Build Story: ${input.brief.buildStory}`,
      `- Key Numbers: ${input.brief.keyNumbers.length > 0 ? input.brief.keyNumbers.join(' | ') : 'None'}`,
      `- Confidence Note: ${input.brief.confidenceNote}`,
    );
  }

  lines.push(
    '',
    `README (truncated to ${MAX_README_CHARS} chars):`,
    '```markdown',
    readmeSnippet || '(No README content provided)',
    '```',
  );

  return lines.join('\n');
}

function buildRetryPrompt(previousRawText: string, validationErrors: string[]): string {
  return [
    'Your previous JSON output failed validation. Fix ONLY the issues below while keeping all facts strictly grounded in the repository data and returning valid JSON matching the schema.',
    '',
    'Validation errors to fix:',
    ...validationErrors.map((err) => `- ${err}`),
    '',
    'Previous output:',
    previousRawText,
  ].join('\n');
}

function formatRepoDisplayTitle(repoName: string): string {
  const words = repoName
    .replace(/[-_]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1));
  const title = words.join(' ') || repoName;
  return title.slice(0, 60).trim();
}

function extractPlainSummaryFromReadme(readme: string): string | null {
  const lines = readme.split(/\r?\n/);
  const candidateLines: string[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      if (candidateLines.length > 0) break;
      continue;
    }
    if (
      line.startsWith('#') ||
      line.startsWith('![') ||
      line.startsWith('[![') ||
      line.startsWith('```') ||
      line.startsWith('<') ||
      line.startsWith('>') ||
      /^[-*]\s/.test(line)
    ) {
      continue;
    }

    const cleaned = line
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/\*([^*]+)\*/g, '$1')
      .replace(/https?:\/\/\S+/gi, '')
      .replace(/\s+/g, ' ')
      .trim();

    if (cleaned.length >= 25) {
      candidateLines.push(cleaned);
    }
  }

  const joined = candidateLines.join(' ').trim();
  return joined.length >= 25 ? joined : null;
}

function truncateAtWordBoundary(text: string, maxLen: number, suffix = '...'): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxLen) {
    return trimmed;
  }
  const budget = Math.max(1, maxLen - suffix.length);
  const sliced = trimmed.slice(0, budget);
  const lastSpace = sliced.lastIndexOf(' ');
  const cut = lastSpace > Math.floor(budget * 0.5) ? sliced.slice(0, lastSpace) : sliced;
  return `${cut.replace(/[.,;:\s]+$/, '')}${suffix}`;
}

function deriveFallbackTechStack(input: RepoCopyInput): string[] {
  const stack: string[] = [];
  const seen = new Set<string>();

  const pushItem = (raw: string | null | undefined) => {
    const trimmed = raw?.trim();
    if (!trimmed) return;
    if (trimmed.toLowerCase() === 'announce') return;
    const key = trimmed.toLowerCase();
    if (!seen.has(key) && stack.length < 6) {
      seen.add(key);
      stack.push(trimmed);
    }
  };

  pushItem(input.language);
  for (const topic of input.topics) {
    pushItem(topic);
  }

  if (stack.length === 0) {
    stack.push('Software Development');
  }

  return stack;
}

function deriveFallbackHashtags(input: RepoCopyInput, techStack: string[]): string[] {
  const tags: string[] = [];
  const seen = new Set<string>();

  const pushTag = (raw: string) => {
    const normalized = normalizeHashtag(raw);
    if (!normalized) return;
    const key = normalized.toLowerCase();
    if (!seen.has(key) && tags.length < 7) {
      seen.add(key);
      tags.push(normalized);
    }
  };

  for (const tech of techStack) {
    pushTag(tech.replace(/[^A-Za-z0-9_]/g, ''));
  }
  for (const topic of input.topics) {
    if (topic.trim().toLowerCase() !== 'announce') {
      pushTag(topic);
    }
  }

  const defaults = [
    'SoftwareEngineering',
    'FullStackDevelopment',
    'GitHub',
    'WebDevelopment',
    'BuildInPublic',
  ];
  for (const fallbackTag of defaults) {
    if (tags.length >= 6) break;
    pushTag(fallbackTag);
  }

  return tags.slice(0, MAX_HASHTAGS);
}

function fitTextWithSuffix(
  paragraphs: string[],
  paddingParagraphs: string[],
  suffix: string | null,
  minChars: number,
  maxChars: number,
): string {
  const joinParts = (parts: string[]): string => {
    const body = parts.filter(Boolean).join('\n\n');
    return suffix ? `${body}\n\n${suffix}` : body;
  };

  const working = [...paragraphs];
  let result = joinParts(working);

  // Add factual padding paragraphs if under minChars.
  for (const pad of paddingParagraphs) {
    if (result.length >= minChars) break;
    const candidate = joinParts([...working, pad]);
    if (candidate.length <= maxChars) {
      working.push(pad);
      result = candidate;
    } else {
      const overhead = result.length + 2; // "\n\n"
      const remaining = maxChars - overhead;
      if (remaining >= 20) {
        working.push(truncateAtWordBoundary(pad, remaining, '.'));
        result = joinParts(working);
      }
      break;
    }
  }

  // Trim longest body paragraphs if over maxChars while keeping the suffix intact.
  while (result.length > maxChars && working.length > 0) {
    const excess = result.length - maxChars;
    let longestIdx = 0;
    for (let i = 1; i < working.length; i += 1) {
      if ((working[i]?.length ?? 0) > (working[longestIdx]?.length ?? 0)) {
        longestIdx = i;
      }
    }
    const target = working[longestIdx] ?? '';
    if (target.length <= 24 && working.length > 1) {
      working.splice(longestIdx, 1);
    } else {
      const nextMax = Math.max(16, target.length - excess);
      working[longestIdx] = truncateAtWordBoundary(target, nextMax);
    }
    result = joinParts(working);
  }

  return result;
}

export function buildFallbackCopy(input: RepoCopyInput): GeneratedCopy {
  const cardTitle = getProductName(input.name) ?? formatRepoDisplayTitle(input.name);
  const techStack = deriveFallbackTechStack(input);
  const hashtags = deriveFallbackHashtags(input, techStack);
  const primaryLink = getPrimaryLink(input);
  const hasLiveSite = Boolean(input.homepageUrl?.trim());

  const cleanDescription = input.description?.replace(/https?:\/\/\S+/gi, '').trim() || null;
  const readmeSummary = extractPlainSummaryFromReadme(input.readme);
  const factualSummary =
    cleanDescription ||
    readmeSummary ||
    (input.language
      ? `Built with ${input.language}, with the full source code tracked in the ${input.name} repository.`
      : `The ${input.name} repository contains the full source code and project files.`);

  const cardTagline = truncateAtWordBoundary(factualSummary, 130);
  const stackSentence = `Tech stack from the repository: ${techStack.join(', ')}.`;

  const linkedinOpening = hasLiveSite
    ? `I recently published ${cardTitle}, a project I worked on and shared along with its live site. ${truncateAtWordBoundary(factualSummary, 240)}`
    : `I recently published ${cardTitle} as a public repository on GitHub. ${truncateAtWordBoundary(factualSummary, 240)}`;

  const linkedinContext =
    `As a BSCS student at NUST SEECS and full-stack developer, I focus on building clean, practical software and documenting each project clearly. ${stackSentence}`;

  const linkedinClosing = hasLiveSite
    ? `The source code is available on GitHub (${input.repoUrl}), and you can check out the project directly at the link below. Feedback, issues, and code reviews are always welcome.`
    : `The repository includes the source code and documentation on GitHub. If you work with similar tools, I would appreciate any feedback or suggestions on the implementation.`;

  const linkedinPadding = [
    `Building projects like ${cardTitle} in public helps me refine architecture decisions, keep documentation readable, and learn from real developer feedback.`,
    `Feel free to inspect the codebase, review how the components fit together, or open an issue if you notice anything that can be improved.`,
  ];

  const linkedin = fitTextWithSuffix(
    [linkedinOpening, linkedinContext, linkedinClosing],
    linkedinPadding,
    primaryLink,
    LINKEDIN_MIN_CHARS,
    LINKEDIN_MAX_CHARS,
  );

  const facebookIntro = input.isBacklog
    ? `A project I built earlier: ${cardTitle}. ${truncateAtWordBoundary(factualSummary, 180)}`
    : hasLiveSite
    ? `I just shared ${cardTitle} along with its live site. ${truncateAtWordBoundary(factualSummary, 180)}`
    : `I just published ${cardTitle} on GitHub. ${truncateAtWordBoundary(factualSummary, 180)}`;

  const facebookBody = `Built while studying BSCS at NUST SEECS and working on full-stack projects. ${stackSentence} Check it out here: ${primaryLink}`;

  const facebookPadding = [
    `The repository is open for anyone who wants to explore the code or share practical feedback on the implementation.`,
  ];

  const facebook = fitTextWithSuffix(
    [facebookIntro, facebookBody],
    facebookPadding,
    null,
    FACEBOOK_MIN_CHARS,
    FACEBOOK_MAX_CHARS,
  );

  const facebookRomanUrduIntro = hasLiveSite
    ? `Maine abhi ${cardTitle} share kiya hai aur iska live version bhi available hai. Yeh tool rozmarra ke workflow ko simple aur fast banane ke liye design kiya gaya hai.`
    : `Maine abhi ${cardTitle} GitHub par public repository ke taur par publish kiya hai. Yeh tool rozmarra ke workflow ko simple aur fast banane ke liye design kiya gaya hai.`;

  const facebookRomanUrduBody = `NUST SEECS mein BSCS aur full-stack development ke sath yeh project build kiya hai. Stack: ${techStack.join(', ')}. Yahan dekh sakte hain: ${primaryLink}`;

  const facebookRomanUrduPadding = [
    `Agar aap project dekhna chahein ya koi practical feedback dena chahein to zaroor batayein.`,
  ];

  const facebookRomanUrdu = fitTextWithSuffix(
    [facebookRomanUrduIntro, facebookRomanUrduBody],
    facebookRomanUrduPadding,
    null,
    FACEBOOK_MIN_CHARS,
    FACEBOOK_MAX_CHARS,
  );

  const instagram = [
    hasLiveSite
      ? `Just shared ${cardTitle} along with its live site.`
      : `Just published ${cardTitle} on GitHub.`,
    truncateAtWordBoundary(factualSummary, 220),
    `Built as part of my full-stack work while studying BSCS at NUST SEECS. ${stackSentence}`,
    `Check the link in bio to explore ${cardTitle} and my other projects.`,
    hashtags.join(' '),
  ].join('\n\n');

  const instagramRomanUrdu = [
    hasLiveSite
      ? `Maine abhi ${cardTitle} aur iski live site share ki hai.`
      : `Maine abhi ${cardTitle} GitHub par publish kiya hai.`,
    `Yeh tool core workflow ko aik jagah clean aur practical tarike se handle karne ke liye banaya gaya hai.`,
    `NUST SEECS mein BSCS aur full-stack projects ke sath is par kaam kiya. Stack: ${techStack.join(', ')}.`,
    `Project aur details dekhne ke liye link in bio check karein.`,
    hashtags.join(' '),
  ].join('\n\n');

  const xPrefix = hasLiveSite
    ? `Published ${cardTitle}: `
    : `Published ${cardTitle} on GitHub: `;
  const xSuffix = ` ${X_LINK_PLACEHOLDER}`;
  const xSummaryBudget = Math.max(20, X_MAX_CHARS - xPrefix.length - xSuffix.length);
  const x = `${xPrefix}${truncateAtWordBoundary(factualSummary, xSummaryBudget)}${xSuffix}`;

  return {
    linkedin,
    facebook,
    facebookRomanUrdu,
    instagram,
    instagramRomanUrdu,
    x,
    hashtags,
    cardTitle,
    cardTagline,
    techStack,
  };
}

function validateCopyPayload(
  rawText: string,
  schema: ReturnType<typeof createCopySchema>,
  input?: RepoCopyInput,
): { success: true; data: GeneratedCopy } | { success: false; errors: string[] } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { success: false, errors: [`Output was not valid JSON: ${message}`] };
  }

  const normalized = normalizeRawCopyPayload(parsed);
  const result = schema.safeParse(normalized);
  if (result.success) {
    // Captions must never contain notes written for the writer (brief angles, prompt rules).
    const noteErrors: string[] = [];
    for (const field of ['linkedin', 'facebook', 'facebookRomanUrdu', 'instagram', 'instagramRomanUrdu', 'x', 'cardTagline'] as const) {
      const value = (result.data as Record<string, unknown>)[field];
      if (typeof value !== 'string') continue;
      const hits = findInstructionPhrasing(value);
      if (hits.length > 0) {
        noteErrors.push(`${field}: contains instruction-style phrasing, which is a note for the writer and must never be published (${formatInstructionHits(hits)}). Rewrite it as first-person post text.`);
      }
    }
    if (noteErrors.length > 0) return { success: false, errors: noteErrors };
    // Claims the repo facts do not support: unsupported hashtags are dropped, unsupported text is
    // rejected (retried with feedback, then the template).
    const facts = factsFromBrief(input?.brief, input?.hasLicense);
    const data = { ...result.data } as GeneratedCopy;
    data.hashtags = filterSupportedHashtags(data.hashtags, facts);
    data.instagram = stripUnsupportedInlineHashtags(data.instagram, facts);
    data.instagramRomanUrdu = stripUnsupportedInlineHashtags(data.instagramRomanUrdu, facts);
    const claimErrors: string[] = [];
    for (const field of ['linkedin', 'facebook', 'facebookRomanUrdu', 'instagram', 'instagramRomanUrdu', 'x', 'cardTitle', 'cardTagline'] as const) {
      const value = (data as unknown as Record<string, unknown>)[field];
      if (typeof value !== 'string') continue;
      const hits = findUnsupportedClaims(value, facts);
      if (hits.length > 0) {
        claimErrors.push(`${field}: makes a claim the repository facts do not support (${formatClaimHits(hits)}). Remove it.`);
      }
    }
    if (claimErrors.length > 0) return { success: false, errors: claimErrors };
    return { success: true, data };
  }

  const errors = result.error.issues.map((issue) => {
    const field = issue.path.length > 0 ? issue.path.join('.') : 'root';
    return `${field}: ${issue.message}`;
  });
  return { success: false, errors };
}

export async function generateCopy(
  input: RepoCopyInput,
  options: GenerateCopyOptions = {},
): Promise<GenerateCopyResult> {
  const model = options.model?.trim() || DEFAULT_GEMINI_MODEL;
  const fallbackModel =
    options.fallbackModel !== undefined ? options.fallbackModel.trim() || undefined : getGeminiFallbackModel();
  const apiKey = options.apiKey?.trim();
  const fetchFn = options.fetchFn ?? fetch;

  if (!apiKey) {
    return {
      copy: buildFallbackCopy(input),
      source: 'fallback',
      model,
      attempts: 0,
      fallbackReason: 'GEMINI_API_KEY is not set; using deterministic fallback template.',
    };
  }

  const schema = createCopySchema(input);
  const voiceGuide = options.voiceGuide ?? (await loadVoiceGuide(options.voiceGuidePath));
  const systemPrompt = buildSystemPrompt(voiceGuide);
  const userPrompt = buildUserPrompt(input);
  const generationConfig = {
    temperature: 0.4,
    responseMimeType: 'application/json',
    responseSchema: GEMINI_COPY_RESPONSE_SCHEMA,
  };

  let firstCall: Awaited<ReturnType<typeof callGeminiWithRetry>>;
  try {
    firstCall = await callGeminiWithRetry({
      label: 'copy',
      primaryModel: model,
      fallbackModel,
      apiKey,
      systemPrompt,
      contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
      generationConfig,
      fetchFn,
      retryOptions: options.retryOptions,
    });
  } catch (error) {
    const reason = redactErrorMessage(error, process.env, [apiKey]);
    return {
      copy: buildFallbackCopy(input),
      source: 'fallback',
      model,
      attempts: 1,
      fallbackReason: reason,
    };
  }

  const firstRawText = firstCall.text;
  const firstValidation = validateCopyPayload(firstRawText, schema, input);
  if (firstValidation.success) {
    return {
      copy: firstValidation.data,
      source: 'gemini',
      model: firstCall.model,
      usedFallbackModel: firstCall.source === 'gemini-fallback-model',
      attempts: 1,
    };
  }

  // Retry once with the exact Zod/JSON validation feedback.
  let retryCall: Awaited<ReturnType<typeof callGeminiWithRetry>>;
  try {
    retryCall = await callGeminiWithRetry({
      label: 'copy',
      primaryModel: firstCall.model,
      fallbackModel: firstCall.source === 'gemini' ? fallbackModel : undefined,
      apiKey,
      systemPrompt,
      contents: [
        { role: 'user', parts: [{ text: userPrompt }] },
        { role: 'model', parts: [{ text: firstRawText }] },
        { role: 'user', parts: [{ text: buildRetryPrompt(firstRawText, firstValidation.errors) }] },
      ],
      generationConfig,
      fetchFn,
      retryOptions: options.retryOptions,
    });
  } catch (error) {
    const reason = redactErrorMessage(error, process.env, [apiKey]);
    return {
      copy: buildFallbackCopy(input),
      source: 'fallback',
      model: firstCall.model,
      attempts: 2,
      fallbackReason: `Retry failed after invalid output (${firstValidation.errors.join('; ')}): ${reason}`,
    };
  }

  const retryValidation = validateCopyPayload(retryCall.text, schema, input);
  if (retryValidation.success) {
    return {
      copy: retryValidation.data,
      source: 'gemini',
      model: retryCall.model,
      usedFallbackModel:
        firstCall.source === 'gemini-fallback-model' || retryCall.source === 'gemini-fallback-model',
      attempts: 2,
    };
  }

  return {
    copy: buildFallbackCopy(input),
    source: 'fallback',
    model: retryCall.model,
    attempts: 2,
    fallbackReason: `Gemini output failed validation after retry: ${retryValidation.errors.join('; ')}`,
  };
}
