import { z } from 'zod';
import type { ProjectBrief } from './brief.js';
import { DEFAULT_GEMINI_MODEL, getGeminiFallbackModel } from './env.js';
import { callGeminiWithRetry, type GeminiRetryOptions } from './gemini.js';
import type { FetchLike } from './github.js';
import { redactErrorMessage } from './redact.js';
import { FALLBACK_VOICE_GUIDE, loadVoiceGuide } from './voice.js';

export const SCRIPT_SOURCES = ['gemini', 'gemini-fallback-model', 'template'] as const;
export type ScriptSource = (typeof SCRIPT_SOURCES)[number];

export const PORTFOLIO_CTA_DOMAIN = 'm-abdullah.me';

export const VOICE_LANGUAGES = ['en', 'ur', 'roman-ur'] as const;
export type VoiceLanguage = (typeof VOICE_LANGUAGES)[number];

export const TARGET_NARRATION_MIN_SECONDS = 30;
export const TARGET_NARRATION_MAX_SECONDS = 45;
export const DEFAULT_SPEAKING_WPM = 135;

export const MIN_SCRIPT_WORDS = 65;
export const MAX_SCRIPT_WORDS = 110;
export const MIN_HOOK_WORDS = 3;
export const MAX_HOOK_WORDS = 12;
export const MIN_SHOTS = 5;
export const MAX_SHOTS = 8;

const HYPE_BUZZWORDS = [
  'revolutionary',
  'game-changer',
  'game changer',
  'disruptive',
  'groundbreaking',
  'unleash',
  'supercharge',
  'cutting-edge',
  'cutting edge',
  'next-gen',
  'next gen',
  'millions of users',
  'thousands of users',
  'guaranteed results',
] as const;

const URL_PROTOCOL_RE = /\bhttps?:\/\/\S+/i;
const MARKDOWN_SYNTAX_RE = /(?:```|\[[^\]]+\]\([^)]+\)|^#{1,6}\s)/m;
const URDU_SCRIPT_CHAR_RE = /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/g;
const LATIN_LETTER_RE = /[A-Za-z]/g;

export interface NarrationShot {
  /** On-screen caption text (English for `en`; Roman Urdu for `ur` and `roman-ur`) */
  text: string;
  /** Spoken TTS text (English for `en`; Urdu Nastaliq/Arabic script for `ur` and `roman-ur`) */
  spokenText: string;
  startHint: number;
  screenAction: string;
}

export interface NarrationScript {
  language: VoiceLanguage;
  hook: string;
  problem: string;
  whatItDoes: string;
  proofDetail: string;
  callToAction: string;
  /** Caption text (kept in sync with `captionScript` for backwards compatibility) */
  fullScript: string;
  /** Spoken narration sent to TTS (Urdu script for `ur`/`roman-ur`, English for `en`) */
  spokenScript: string;
  /** Caption text displayed on screen (Roman Urdu for `ur`/`roman-ur`, English for `en`) */
  captionScript: string;
  estimatedDurationSec: number;
  shots: NarrationShot[];
}

export interface NarrationScriptInput {
  repoName: string;
  fullName?: string;
  repoUrl?: string;
  homepageUrl?: string | null;
  brief: ProjectBrief;
  language?: VoiceLanguage;
}

export interface GenerateScriptOptions {
  apiKey?: string;
  model?: string;
  fallbackModel?: string;
  voiceGuide?: string;
  voiceGuidePath?: string;
  fetchFn?: FetchLike;
  retryOptions?: GeminiRetryOptions;
}

export interface GenerateScriptResult {
  script: NarrationScript;
  source: 'gemini' | 'fallback';
  scriptSource: ScriptSource;
  model: string;
  attempts: number;
  fallbackReason?: string;
}

export function isUrduVoiceLanguage(language: VoiceLanguage): boolean {
  return language === 'ur' || language === 'roman-ur';
}

export function countUrduScriptChars(text: string): number {
  return text.match(URDU_SCRIPT_CHAR_RE)?.length ?? 0;
}

export function countLatinChars(text: string): number {
  return text.match(LATIN_LETTER_RE)?.length ?? 0;
}

/**
 * Returns true when `text` is predominantly written in Urdu (Arabic/Nastaliq) script
 * rather than Roman Urdu (Latin letters), allowing embedded English tech terms / repo names.
 */
export function isUrduScriptText(text: string): boolean {
  const urduChars = countUrduScriptChars(text);
  const latinChars = countLatinChars(text);
  if (urduChars < 6) {
    return false;
  }
  const total = urduChars + latinChars;
  return total > 0 && urduChars / total >= 0.45;
}

export function normalizeVoiceLang(raw: string | undefined): VoiceLanguage {
  const cleaned = raw?.trim().toLowerCase();
  if (!cleaned || cleaned === 'en' || cleaned === 'english' || cleaned === 'en-us' || cleaned === 'en-gb') {
    return 'en';
  }
  if (cleaned === 'ur' || cleaned === 'urdu' || cleaned === 'ur-pk') {
    return 'ur';
  }
  if (
    cleaned === 'roman-ur' ||
    cleaned === 'roman-urdu' ||
    cleaned === 'roman_urdu' ||
    cleaned === 'roman_ur' ||
    cleaned === 'ur-roman' ||
    cleaned === 'urdu-roman'
  ) {
    return 'roman-ur';
  }
  throw new Error(
    `Unsupported VOICE_LANG "${raw}". Supported values: en (English), ur (Urdu), roman-ur (Roman-Urdu).`,
  );
}

export function countSpokenWords(text: string): number {
  const tokens = text
    .trim()
    .split(/\s+/)
    .map((token) => token.replace(/^[^\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, ''))
    .filter((token) => token.length > 0);
  return tokens.length;
}

export function estimateSpokenDurationSec(text: string, wpm: number = DEFAULT_SPEAKING_WPM): number {
  const words = countSpokenWords(text);
  if (words === 0) return 0;
  const safeWpm = wpm > 0 ? wpm : DEFAULT_SPEAKING_WPM;
  return Math.round((words / safeWpm) * 60 * 10) / 10;
}

export function findHypeBuzzwords(text: string): string[] {
  const lower = text.toLowerCase();
  const matches: string[] = [];
  for (const term of HYPE_BUZZWORDS) {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`\\b${escaped}\\b`, 'i');
    if (re.test(lower)) {
      matches.push(term);
    }
  }
  return matches;
}

/**
 * Extracts significant numeric tokens (multi-digit numbers, percentages, or decimal metrics)
 * from a text block so we can verify that the script does not invent statistics absent from
 * the project brief.
 */
export function extractSignificantNumbers(text: string): string[] {
  const masked = text.replace(/\b(?:es2022|es2023|node\.?js\s*20|utf-?8)\b/gi, '');
  const found = new Set<string>();

  for (const match of masked.matchAll(
    /\b(\d+(?:[.,]\d+)?)(?:\s*(%)|\s*(percent|k|m|million|thousand|x)\b)?/gi,
  )) {
    const rawNum = match[1]?.replace(/,/g, '');
    const suffix = (match[2] ?? match[3] ?? '').toLowerCase();
    if (!rawNum) continue;
    const value = Number.parseFloat(rawNum);
    if (!Number.isFinite(value)) continue;
    if (suffix || value >= 10) {
      found.add(suffix ? `${rawNum}${suffix}` : rawNum);
    }
  }

  return [...found];
}

function buildBriefCorpus(input: NarrationScriptInput): string {
  const { brief } = input;
  return [
    input.repoName,
    input.fullName ?? '',
    input.repoUrl ?? '',
    input.homepageUrl ?? '',
    brief.oneLiner,
    brief.problem,
    brief.solution,
    ...brief.features,
    ...brief.techStack,
    brief.targetAudience,
    brief.buildStory,
    ...brief.keyNumbers,
    ...brief.contentAngles.map((a) => `${a.hook} ${a.angle}`),
    brief.confidenceNote,
  ].join('\n');
}

export function findUnbackedNumbers(scriptText: string, input: NarrationScriptInput): string[] {
  const corpus = buildBriefCorpus(input);
  const allowedDigits = new Set<string>();
  for (const match of corpus.matchAll(/\d+(?:[.,]\d+)?/g)) {
    allowedDigits.add(match[0].replace(/,/g, ''));
  }

  const unbacked: string[] = [];
  for (const token of extractSignificantNumbers(scriptText)) {
    const numericPart = token.match(/\d+(?:\.\d+)?/)?.[0];
    if (!numericPart) continue;
    if (!allowedDigits.has(numericPart)) {
      unbacked.push(token);
    }
  }
  return unbacked;
}

export const narrationShotSchema = z.object({
  text: z.string().trim().min(6, 'shot text is too short').max(320, 'shot text is too long'),
  spokenText: z
    .string()
    .trim()
    .min(6, 'shot spokenText is too short')
    .max(360, 'shot spokenText is too long'),
  startHint: z
    .number()
    .finite('startHint must be a finite number')
    .min(0, 'startHint must be >= 0')
    .max(
      TARGET_NARRATION_MAX_SECONDS,
      `startHint must be <= ${TARGET_NARRATION_MAX_SECONDS} seconds`,
    ),
  screenAction: z
    .string()
    .trim()
    .min(8, 'screenAction must describe a concrete visual action')
    .max(240, 'screenAction is too long'),
});

export function createNarrationScriptSchema(input: NarrationScriptInput) {
  const expectedLang = input.language ?? 'en';
  const isUrdu = isUrduVoiceLanguage(expectedLang);
  const hasLiveSite = Boolean(
    input.homepageUrl?.trim() ||
      /\bhttps?:\/\/(?!github\.com)\S+/i.test(
        [input.brief.solution, ...input.brief.features, input.brief.buildStory].join(' '),
      ),
  );

  return z
    .object({
      language: z.enum(VOICE_LANGUAGES),
      hook: z
        .string()
        .trim()
        .min(12, 'hook is too short')
        .max(140, 'hook is too long for the first 3 seconds')
        .refine((val) => {
          const words = countSpokenWords(val);
          return words >= MIN_HOOK_WORDS && words <= MAX_HOOK_WORDS;
        }, `hook must be ${MIN_HOOK_WORDS}-${MAX_HOOK_WORDS} spoken words so it lands within the first 3 seconds`),
      problem: z.string().trim().min(18, 'problem beat is too short').max(320),
      whatItDoes: z.string().trim().min(20, 'whatItDoes beat is too short').max(420),
      proofDetail: z.string().trim().min(12, 'proofDetail beat is too short').max(280),
      callToAction: z
        .string()
        .trim()
        .min(12, 'callToAction is too short')
        .max(220)
        .refine(
          (val) => val.toLowerCase().includes(PORTFOLIO_CTA_DOMAIN),
          `callToAction must point viewers to ${PORTFOLIO_CTA_DOMAIN}`,
        ),
      fullScript: z
        .string()
        .trim()
        .min(180, 'fullScript is too short for a 30-45 second narration')
        .max(1100, 'fullScript is too long for a 30-45 second narration'),
      spokenScript: z
        .string()
        .trim()
        .min(140, 'spokenScript is too short for a 30-45 second narration')
        .max(1200, 'spokenScript is too long for a 30-45 second narration'),
      captionScript: z
        .string()
        .trim()
        .min(140, 'captionScript is too short for a 30-45 second narration')
        .max(1100, 'captionScript is too long for a 30-45 second narration'),
      estimatedDurationSec: z
        .number()
        .finite()
        .min(24, 'estimatedDurationSec is too short for 30-45s target')
        .max(50, 'estimatedDurationSec exceeds 30-45s target window'),
      shots: z
        .array(narrationShotSchema)
        .min(
          MIN_SHOTS,
          `shots must include at least ${MIN_SHOTS} beats (hook, problem, what it does, proof, CTA)`,
        )
        .max(MAX_SHOTS, `shots must include at most ${MAX_SHOTS} items`),
    })
    .superRefine((data, ctx) => {
      if (data.language !== expectedLang) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['language'],
          message: `language must be "${expectedLang}"`,
        });
      }

      const spokenWordCount = countSpokenWords(data.spokenScript);
      if (spokenWordCount < MIN_SCRIPT_WORDS || spokenWordCount > MAX_SCRIPT_WORDS) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['spokenScript'],
          message: `spokenScript has ${spokenWordCount} words; expected ${MIN_SCRIPT_WORDS}-${MAX_SCRIPT_WORDS} words for a 30-45s narration`,
        });
      }

      const captionWordCount = countSpokenWords(data.captionScript);
      if (captionWordCount < MIN_SCRIPT_WORDS - 10 || captionWordCount > MAX_SCRIPT_WORDS + 10) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['captionScript'],
          message: `captionScript has ${captionWordCount} words; expected roughly ${MIN_SCRIPT_WORDS}-${MAX_SCRIPT_WORDS} words`,
        });
      }

      if (!data.captionScript.toLowerCase().includes(PORTFOLIO_CTA_DOMAIN)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['captionScript'],
          message: `captionScript must include ${PORTFOLIO_CTA_DOMAIN}`,
        });
      }

      if (!data.fullScript.toLowerCase().includes(PORTFOLIO_CTA_DOMAIN)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['fullScript'],
          message: `fullScript must include ${PORTFOLIO_CTA_DOMAIN}`,
        });
      }

      // Urdu / Roman-Urdu strict separation: spoken text MUST be Urdu script, captions MUST be Roman Urdu
      if (isUrdu) {
        if (!isUrduScriptText(data.spokenScript)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['spokenScript'],
            message:
              'For VOICE_LANG=ur and roman-ur, spokenScript MUST be written in Urdu (Nastaliq/Arabic) script, never Roman Urdu.',
          });
        }
        if (countLatinChars(data.captionScript) < 40) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['captionScript'],
            message:
              'For VOICE_LANG=ur and roman-ur, captionScript must be a Roman Urdu caption version.',
          });
        }
        for (let i = 0; i < data.shots.length; i += 1) {
          const shot = data.shots[i]!;
          if (!isUrduScriptText(shot.spokenText)) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['shots', i, 'spokenText'],
              message: `shot ${i + 1} spokenText must be written in Urdu script (not Roman Urdu)`,
            });
          }
        }
      }

      const combinedText = `${data.fullScript}\n${data.spokenScript}\n${data.captionScript}`;

      if (URL_PROTOCOL_RE.test(combinedText)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['fullScript'],
          message:
            'script must not contain raw http:// or https:// URLs (speak domain names cleanly instead)',
        });
      }

      if (MARKDOWN_SYNTAX_RE.test(combinedText)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['fullScript'],
          message: 'script must be plain spoken narration without markdown formatting',
        });
      }

      const hype = findHypeBuzzwords(combinedText);
      if (hype.length > 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['fullScript'],
          message: `script contains disallowed hype buzzwords: ${hype.join(', ')}`,
        });
      }

      const unbackedNumbers = findUnbackedNumbers(combinedText, input);
      if (unbackedNumbers.length > 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['fullScript'],
          message: `script contains numeric claims not present in the project brief: ${unbackedNumbers.join(', ')}`,
        });
      }

      if (
        !hasLiveSite &&
        /\b(?:live right now|deployed in production|live demo is up)\b/i.test(combinedText)
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['fullScript'],
          message: 'script claims a live deployment even though no homepage URL exists in the brief',
        });
      }

      // Shot timing checks
      const firstShot = data.shots[0];
      if (firstShot) {
        if (firstShot.startHint !== 0) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['shots', 0, 'startHint'],
            message: 'first shot (hook) must have startHint = 0',
          });
        }
        const firstShotWords = countSpokenWords(firstShot.spokenText);
        if (firstShotWords > MAX_HOOK_WORDS + 2) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['shots', 0, 'spokenText'],
            message: `first shot has ${firstShotWords} words; keep it under ${MAX_HOOK_WORDS + 2} words to fit the opening 3 seconds`,
          });
        }
      }

      for (let i = 1; i < data.shots.length; i += 1) {
        const prev = data.shots[i - 1]!;
        const curr = data.shots[i]!;
        if (curr.startHint <= prev.startHint) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['shots', i, 'startHint'],
            message: `startHint (${curr.startHint}s) must be strictly greater than previous shot (${prev.startHint}s)`,
          });
        }
      }

      const lastShot = data.shots[data.shots.length - 1];
      if (lastShot && !lastShot.text.toLowerCase().includes(PORTFOLIO_CTA_DOMAIN)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['shots', data.shots.length - 1, 'text'],
          message: `final shot must include the call to action pointing to ${PORTFOLIO_CTA_DOMAIN}`,
        });
      }
    });
}

export const GEMINI_SCRIPT_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    language: { type: 'STRING', enum: [...VOICE_LANGUAGES] },
    hook: { type: 'STRING', description: 'Opening hook (3-12 words) spoken in the first 3 seconds.' },
    problem: { type: 'STRING', description: 'Concrete problem statement strictly grounded in the brief.' },
    whatItDoes: { type: 'STRING', description: 'Clear, tight explanation of what the project does.' },
    proofDetail: {
      type: 'STRING',
      description:
        'One concrete proof detail taken directly from the brief data (keyNumbers, stack, or verified feature).',
    },
    callToAction: {
      type: 'STRING',
      description: `Short call to action pointing viewers to ${PORTFOLIO_CTA_DOMAIN}.`,
    },
    shots: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          text: {
            type: 'STRING',
            description:
              'On-screen caption text (English for en; natural Roman Urdu for ur and roman-ur).',
          },
          spokenText: {
            type: 'STRING',
            description:
              'Spoken TTS narration (identical to text for en; conversational Pakistani Urdu in Urdu Nastaliq/Arabic script for ur and roman-ur).',
          },
          startHint: { type: 'NUMBER' },
          screenAction: { type: 'STRING' },
        },
        required: ['text', 'spokenText', 'startHint', 'screenAction'],
      },
    },
  },
  required: ['language', 'hook', 'problem', 'whatItDoes', 'proofDetail', 'callToAction', 'shots'],
} as const;

export function buildScriptSystemPrompt(
  language: VoiceLanguage,
  voiceGuide: string = FALLBACK_VOICE_GUIDE,
): string {
  const languageDirective = isUrduVoiceLanguage(language)
    ? [
        'SEPARATE SPOKEN TEXT FROM CAPTION TEXT:',
        '- Every shot.spokenText MUST be written in natural, conversational Pakistani Urdu in Urdu script (اردو / Nastaliq) — the way a CS developer at NUST actually speaks to peers (NOT formal textbook/news-anchor Urdu).',
        '- Use short, punchy Urdu sentences terminated with Urdu full stop (۔) or question mark (؟) so the TTS voice pauses cleanly between thoughts.',
        '- Never put Roman Urdu in spokenText; keep tech terms/project names clean (pronunciation.json handles spoken respellings automatically).',
        '- Every shot.text (and hook/problem/whatItDoes/proofDetail/callToAction) MUST be the matching Roman Urdu caption version (readable everyday Pakistani Roman Urdu with English tech terms and m-abdullah.me) for on-screen Reels/Shorts captions.',
        '- Write screenAction in concise English for video editing.',
      ].join('\n')
    : 'Write the spoken narration (shot.spokenText) and captions (shot.text) in crisp, conversational first-person English (they should match for English). Write screenAction values in concise English.';

  return [
    'You write tight 30-to-45-second spoken video narration scripts and synchronized shot lists for Muhammad Abdullah (BSCS student at NUST SEECS, full-stack developer).',
    '',
    'Brand Voice Guide:',
    voiceGuide.trim(),
    '',
    'Language Directive:',
    `- Target language code: "${language}"`,
    languageDirective,
    '',
    'Strict Narration & Structure Rules:',
    `- Total spoken length: 75 to 95 words (strictly within ${MIN_SCRIPT_WORDS}-${MAX_SCRIPT_WORDS} words so technical narration runs 30-45 seconds at ~${DEFAULT_SPEAKING_WPM} WPM).`,
    `- Hook (first 3 seconds): ${MIN_HOOK_WORDS}-${MAX_HOOK_WORDS} punchy, grounded words. No filler greetings like "Hey guys welcome back".`,
    '- Beat order: 1) hook, 2) problem, 3) whatItDoes, 4) proofDetail (exactly one concrete detail from brief keyNumbers, techStack, or verified features), 5) callToAction pointing directly to m-abdullah.me.',
    '- shots: 5 to 7 shots matching the script sequentially. Shot 0 MUST start at startHint: 0 and cover the hook; startHint must strictly increase in seconds (e.g., 0, 3, 10, 22, 33); the final shot must contain the m-abdullah.me CTA.',
    '- Zero invented claims: NEVER invent users, traction, benchmarks, speedups, or numbers not present in the brief. NEVER use hype buzzwords (revolutionary, game-changer, disruptive, groundbreaking, unleash, supercharge, cutting-edge, next-gen).',
    '- Plain prose only: NO http:// or https:// URLs, NO hashtags, NO markdown symbols, NO emojis.',
  ].join('\n');
}

export function buildScriptUserPrompt(input: NarrationScriptInput): string {
  const lang = input.language ?? 'en';
  const { brief } = input;

  return [
    `Generate a 30-45 second video narration script (language="${lang}") and shot list using ONLY the grounded brief below.`,
    '',
    `Repository: ${input.fullName ?? input.repoName}`,
    `Live Site: ${input.homepageUrl?.trim() ? input.homepageUrl : 'None (do NOT claim a live deployment)'}`,
    `One-Liner: ${brief.oneLiner}`,
    `Problem: ${brief.problem}`,
    `Solution: ${brief.solution}`,
    `Verified Features: ${brief.features.join(' | ')}`,
    `Tech Stack: ${brief.techStack.join(', ')}`,
    `Target Audience: ${brief.targetAudience}`,
    `Build Story: ${brief.buildStory}`,
    `Key Numbers (strictly repo-derived): ${brief.keyNumbers.length > 0 ? brief.keyNumbers.join(' | ') : 'None'}`,
    `Confidence Note: ${brief.confidenceNote}`,
  ].join('\n');
}

function formatRepoDisplayName(repoName: string): string {
  return (
    repoName
      .replace(/[-_]+/g, ' ')
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(' ') || repoName
  );
}

function cleanSpokenClause(text: string): string {
  return text
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/[`*_#]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s+([.,!?;:])/g, '$1')
    .trim();
}

function stripTrailingPeriod(text: string): string {
  return text.replace(/[.!?۔؟]+$/, '').trim();
}

const REPO_STAT_RE =
  /\b(?:tracked\s+files?|files?\s+in\s+the\s+repo(?:sitory)?|recent\s+commits?|commit\s+(?:titles?|messages?|count)|language\s+(?:breakdown|metadata|percentages?)|repository\s+(?:data|layout|manifests?)|repo\s+stats?|\d+\s+files\b|\(\d{1,3}%\))/i;

function isRepoStatText(text: string): boolean {
  return REPO_STAT_RE.test(text);
}

function ensureSentencePunctuation(text: string): string {
  const cleaned = cleanSpokenClause(text).replace(/(?:\.{3}|…)\s*$/, '').trim();
  if (!cleaned) return '';
  return /[.!?۔؟]$/.test(cleaned) ? cleaned : `${cleaned}.`;
}

function splitCompleteSentences(text: string): string[] {
  const cleaned = cleanSpokenClause(text).replace(/(?:\.{3}|…)\s*$/, '').trim();
  if (!cleaned) return [];
  return cleaned
    .split(/(?<=[.!?])\s+/)
    .map((s) => ensureSentencePunctuation(s))
    .filter((s) => countSpokenWords(s) >= 3);
}

/**
 * Picks whole, grammatical sentences that fit within `maxWords` — NEVER cuts a sentence mid-way.
 */
function pickCompleteSentences(text: string, maxWords: number): string | null {
  const sentences = splitCompleteSentences(text);
  if (sentences.length === 0) return null;

  const kept: string[] = [];
  let words = 0;
  for (const s of sentences) {
    const w = countSpokenWords(s);
    if (words + w <= maxWords) {
      kept.push(s);
      words += w;
    } else {
      break;
    }
  }
  return kept.length > 0 ? kept.join(' ') : null;
}

function pickGroundedProof(input: NarrationScriptInput): { proofTextEn: string; proofVisual: string } {
  const { brief } = input;
  const topStack = brief.techStack.slice(0, 3).join(', ') || 'modern web tools';
  const productFeature = brief.features
    .map((f) => cleanSpokenClause(f))
    .find((f) => f.length >= 12 && !isRepoStatText(f));

  if (productFeature && countSpokenWords(productFeature) <= 22) {
    const cleanFeat = stripTrailingPeriod(productFeature);
    return {
      proofTextEn: `Built with ${topStack}, it focuses on ${cleanFeat.charAt(0).toLowerCase()}${cleanFeat.slice(1)}.`,
      proofVisual: `Show core product workflow and stack badges (${topStack})`,
    };
  }
  return {
    proofTextEn: `Under the hood, it is built with ${topStack} to keep the workflow fast, structured, and reliable.`,
    proofVisual: `Show product highlights and stack summary (${topStack})`,
  };
}

function computeShotStartHints(
  shotTexts: readonly string[],
  wpm: number = DEFAULT_SPEAKING_WPM,
): number[] {
  const hints: number[] = [];
  let cursorSec = 0;

  for (let i = 0; i < shotTexts.length; i += 1) {
    if (i === 0) {
      hints.push(0);
    } else {
      const prevHint = hints[i - 1] ?? 0;
      const rounded = Math.max(prevHint + 1, Math.round(cursorSec));
      hints.push(Math.min(TARGET_NARRATION_MAX_SECONDS - (shotTexts.length - 1 - i), rounded));
    }
    const words = countSpokenWords(shotTexts[i] ?? '');
    const dur = Math.max(2.5, (words / wpm) * 60);
    cursorSec += dur;
  }

  return hints;
}

/**
 * Fits beat lengths strictly by adding or dropping WHOLE sentences — never slices a sentence mid-way.
 */
function fitCompleteBeatWindow(
  beats: {
    hook: string;
    problem: string;
    whatItDoes: string;
    proofDetail: string;
    callToAction: string;
  },
  extraWholeSentences: readonly string[],
  fallbackCompact: {
    problem: string;
    whatItDoes: string;
    proofDetail: string;
  },
): {
  hook: string;
  problem: string;
  whatItDoes: string;
  proofDetail: string;
  callToAction: string;
} {
  const result = { ...beats };
  const totalWords = () =>
    countSpokenWords(
      [result.hook, result.problem, result.whatItDoes, result.proofDetail, result.callToAction].join(
        ' ',
      ),
    );

  // If too short, append whole factual sentences that fit under MAX_SCRIPT_WORDS
  for (const extra of extraWholeSentences) {
    if (totalWords() >= 72) break;
    const sentence = ensureSentencePunctuation(extra);
    if (!sentence) continue;
    if (totalWords() + countSpokenWords(sentence) <= 98) {
      result.whatItDoes = `${result.whatItDoes} ${sentence}`.trim();
    }
  }

  // If too long, drop trailing whole sentences from whatItDoes, or swap to compact whole-sentence fallbacks
  if (totalWords() > 100) {
    const sentences = splitCompleteSentences(result.whatItDoes);
    while (sentences.length > 1 && totalWords() > 96) {
      sentences.pop();
      result.whatItDoes = sentences.join(' ');
    }
  }
  if (totalWords() > 102) {
    result.problem = fallbackCompact.problem;
  }
  if (totalWords() > 104) {
    result.whatItDoes = fallbackCompact.whatItDoes;
  }
  if (totalWords() > 106) {
    result.proofDetail = fallbackCompact.proofDetail;
  }

  return result;
}

export function buildFallbackScript(input: NarrationScriptInput): NarrationScript {
  const language = input.language ?? 'en';
  const title = formatRepoDisplayName(input.repoName);
  const { brief } = input;
  const topStack = brief.techStack.slice(0, 3).join(', ') || 'TypeScript';
  const { proofTextEn, proofVisual } = pickGroundedProof(input);
  const hasLiveSite = Boolean(input.homepageUrl?.trim());

  const screenActions = [
    hasLiveSite
      ? `Open on ${title} live hero screen with bold title kinetic caption`
      : `Open on ${title} product overview and branded title card`,
    `Highlight the workflow friction described in the brief with subtle callout text`,
    hasLiveSite
      ? `Walk through the primary user flow live on ${title} showing core features`
      : `Walk through ${title} key product capabilities and user workflow`,
    proofVisual,
    `Show closing end card with Muhammad Abdullah branding and ${PORTFOLIO_CTA_DOMAIN}`,
  ];

  // English path — complete sentences only, zero repo stats, never cut mid-sentence
  if (language === 'en') {
    const problemSentence =
      (!isRepoStatText(brief.problem) ? pickCompleteSentences(brief.problem, 24) : null) ??
      `Manual steps in this workflow slow down everyday work and make tracking harder than it needs to be.`;

    const oneLinerSentence =
      (!isRepoStatText(brief.oneLiner) ? pickCompleteSentences(brief.oneLiner, 26) : null) ??
      `${title} brings this workflow into one clean, focused product.`;

    const solutionSentence =
      !isRepoStatText(brief.solution) &&
      brief.solution.trim().toLowerCase() !== brief.oneLiner.trim().toLowerCase()
        ? pickCompleteSentences(brief.solution, 24)
        : null;

    const whatItDoesInitial = solutionSentence
      ? `So I built ${title}. ${oneLinerSentence} ${solutionSentence}`
      : `So I built ${title}. ${oneLinerSentence}`;

    const safeFeature = brief.features
      .map((f) => cleanSpokenClause(f))
      .find((f) => f.length >= 12 && !isRepoStatText(f) && countSpokenWords(f) <= 20);

    const extraSentences: string[] = [];
    if (safeFeature) {
      const cleaned = stripTrailingPeriod(safeFeature);
      extraSentences.push(`A core capability is ${cleaned.charAt(0).toLowerCase()}${cleaned.slice(1)}.`);
    }
    extraSentences.push(`Everything stays focused on getting the core job done without clutter.`);

    const rawHook = `Here is how ${title} streamlines this workflow.`;
    const hook =
      countSpokenWords(rawHook) <= MAX_HOOK_WORDS
        ? rawHook
        : `Meet ${title.split(/\s+/).slice(0, 4).join(' ')}.`;

    const beats = fitCompleteBeatWindow(
      {
        hook,
        problem: problemSentence,
        whatItDoes: whatItDoesInitial,
        proofDetail: proofTextEn,
        callToAction: `Explore ${title} and see my other builds at ${PORTFOLIO_CTA_DOMAIN}.`,
      },
      extraSentences,
      {
        problem: `Manual steps in this workflow waste time and add unnecessary friction every week.`,
        whatItDoes: `So I built ${title}. ${oneLinerSentence}`,
        proofDetail: `Under the hood, it runs on ${topStack} for a fast and dependable experience.`,
      },
    );

    const shotTexts = [
      beats.hook,
      beats.problem,
      beats.whatItDoes,
      beats.proofDetail,
      beats.callToAction,
    ];
    const startHints = computeShotStartHints(shotTexts, DEFAULT_SPEAKING_WPM);
    const shots: NarrationShot[] = shotTexts.map((text, index) => ({
      text,
      spokenText: text,
      startHint: startHints[index] ?? index * 6,
      screenAction: screenActions[index] ?? `Show ${title} showcase frame`,
    }));

    const fullScript = shots.map((s) => s.text).join(' ');
    return {
      language,
      hook: beats.hook,
      problem: beats.problem,
      whatItDoes: beats.whatItDoes,
      proofDetail: beats.proofDetail,
      callToAction: beats.callToAction,
      fullScript,
      spokenScript: fullScript,
      captionScript: fullScript,
      estimatedDurationSec: estimateSpokenDurationSec(fullScript, DEFAULT_SPEAKING_WPM),
      shots,
    };
  }

  // Urdu (`ur`) & Roman-Urdu (`roman-ur`):
  // Spoken text is ALWAYS natural Pakistani developer Urdu in Urdu script (Nastaliq/Arabic).
  // Caption text is ALWAYS readable Roman Urdu — NEVER pastes raw English brief sentences,
  // NEVER cuts sentences mid-way, and NEVER mentions repository statistics (e.g. tracked files).
  const shortTitle = title.split(/\s+/).slice(0, 4).join(' ');
  const stackSpoken = brief.techStack.slice(0, 3).join('، ') || 'TypeScript';

  const romanCaptionBeats = {
    hook: `Maine ${shortTitle} kyun build kiya?`,
    problem: `Rozmarra ke is workflow mein manual kaam aur waqt dono zaya hote hain. Main chahta tha ke yeh poora process seedha aur tez ho jaye.`,
    whatItDoes: `Is liye maine ${shortTitle} banaya. Yeh ${topStack} par bana hua practical tool hai jo main workflow ko aik jagah organize karta hai.`,
    proofDetail: `Is ka poora design ${topStack} ke sath clean aur reliable experience dene ke liye banaya gaya hai.`,
    callToAction: `Poora project aur mere baaki builds dekhne ke liye ${PORTFOLIO_CTA_DOMAIN} visit karein.`,
  };

  const urduSpokenBeats = [
    `میں نے ${shortTitle} آخر کیوں بنایا؟`,
    `روزمرہ کے اس کام میں دستی محنت اور وقت دونوں ضائع ہوتے ہیں۔ میں چاہتا تھا کہ یہ پورا عمل سادہ اور تیز ہو جائے۔`,
    `اسی لیے میں نے ${shortTitle} تیار کیا۔ یہ پروجیکٹ ${stackSpoken} پر بنایا گیا ہے تاکہ روزمرہ کا کام ایک جگہ صاف اور منظم طریقے سے ہو سکے۔`,
    `اس کا پورا ڈھانچہ ${stackSpoken} کے ساتھ صاف اور عملی انداز میں ترتیب دیا گیا ہے۔`,
    `مکمل پروجیکٹ اور میرا باقی کام دیکھنے کے لیے ${PORTFOLIO_CTA_DOMAIN} وزٹ کریں۔`,
  ];

  const captionTexts = [
    romanCaptionBeats.hook,
    romanCaptionBeats.problem,
    romanCaptionBeats.whatItDoes,
    romanCaptionBeats.proofDetail,
    romanCaptionBeats.callToAction,
  ];
  const startHints = computeShotStartHints(urduSpokenBeats, DEFAULT_SPEAKING_WPM);

  const shots: NarrationShot[] = captionTexts.map((captionText, index) => ({
    text: captionText,
    spokenText: urduSpokenBeats[index]!,
    startHint: startHints[index] ?? index * 6,
    screenAction: screenActions[index] ?? `Show ${title} showcase frame`,
  }));

  const captionScript = shots.map((s) => s.text).join(' ');
  const spokenScript = shots.map((s) => s.spokenText).join(' ');

  return {
    language,
    hook: romanCaptionBeats.hook,
    problem: romanCaptionBeats.problem,
    whatItDoes: romanCaptionBeats.whatItDoes,
    proofDetail: romanCaptionBeats.proofDetail,
    callToAction: romanCaptionBeats.callToAction,
    fullScript: captionScript,
    spokenScript,
    captionScript,
    estimatedDurationSec: estimateSpokenDurationSec(spokenScript, DEFAULT_SPEAKING_WPM),
    shots,
  };
}

function normalizeRawScriptPayload(raw: unknown, expectedLang: VoiceLanguage): unknown {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return raw;
  }

  const record = { ...(raw as Record<string, unknown>) };
  const isUrdu = isUrduVoiceLanguage(expectedLang);

  if (Array.isArray(record.shots) && record.shots.length > 0) {
    const normalizedShots = record.shots.map((item) => {
      if (typeof item !== 'object' || item === null) return item;
      const s = { ...(item as Record<string, unknown>) };
      // For English, spokenText defaults to text for full backwards compatibility
      if (!isUrdu && typeof s.text === 'string' && typeof s.spokenText !== 'string') {
        s.spokenText = s.text;
      }
      return s;
    });
    record.shots = normalizedShots;

    const captionParts = normalizedShots
      .map((item) =>
        typeof item === 'object' && item !== null && 'text' in item && typeof item.text === 'string'
          ? item.text.trim()
          : '',
      )
      .filter(Boolean);

    const spokenParts = normalizedShots
      .map((item) =>
        typeof item === 'object' &&
        item !== null &&
        'spokenText' in item &&
        typeof item.spokenText === 'string'
          ? item.spokenText.trim()
          : '',
      )
      .filter(Boolean);

    if (captionParts.length > 0) {
      if (typeof record.captionScript !== 'string') {
        record.captionScript = captionParts.join(' ');
      }
      if (typeof record.fullScript !== 'string') {
        record.fullScript = captionParts.join(' ');
      }
    }
    if (spokenParts.length > 0 && typeof record.spokenScript !== 'string') {
      record.spokenScript = spokenParts.join(' ');
    }
  }

  if (!isUrdu && typeof record.fullScript === 'string') {
    if (typeof record.captionScript !== 'string') record.captionScript = record.fullScript;
    if (typeof record.spokenScript !== 'string') record.spokenScript = record.fullScript;
  }

  const durationBasis =
    typeof record.spokenScript === 'string'
      ? record.spokenScript
      : typeof record.fullScript === 'string'
        ? record.fullScript
        : null;

  if (durationBasis && typeof record.estimatedDurationSec !== 'number') {
    record.estimatedDurationSec = estimateSpokenDurationSec(durationBasis, DEFAULT_SPEAKING_WPM);
  }

  return record;
}

export function validateNarrationScript(
  raw: unknown,
  input: NarrationScriptInput,
): { success: true; data: NarrationScript } | { success: false; errors: string[] } {
  const expectedLang = input.language ?? 'en';
  const schema = createNarrationScriptSchema(input);
  const normalized = normalizeRawScriptPayload(raw, expectedLang);
  const parsed = schema.safeParse(normalized);
  if (parsed.success) {
    return { success: true, data: parsed.data };
  }

  const errors = parsed.error.issues.map((issue) => {
    const field = issue.path.length > 0 ? issue.path.join('.') : 'root';
    return `${field}: ${issue.message}`;
  });
  return { success: false, errors };
}

export async function generateNarrationScript(
  input: NarrationScriptInput,
  options: GenerateScriptOptions = {},
): Promise<GenerateScriptResult> {
  const language = input.language ?? 'en';
  const normalizedInput: NarrationScriptInput = { ...input, language };
  const model = options.model?.trim() || DEFAULT_GEMINI_MODEL;
  const fallbackModel =
    options.fallbackModel !== undefined ? options.fallbackModel.trim() || undefined : getGeminiFallbackModel();
  const apiKey = options.apiKey?.trim();
  const fetchFn = options.fetchFn ?? fetch;

  if (!apiKey) {
    return {
      script: buildFallbackScript(normalizedInput),
      source: 'fallback',
      scriptSource: 'template',
      model,
      attempts: 0,
      fallbackReason: 'GEMINI_API_KEY is not set; using deterministic fallback narration script.',
    };
  }

  const voiceGuide = options.voiceGuide ?? (await loadVoiceGuide(options.voiceGuidePath));
  const systemPrompt = buildScriptSystemPrompt(language, voiceGuide);
  const userPrompt = buildScriptUserPrompt(normalizedInput);
  const generationConfig = {
    temperature: 0.35,
    responseMimeType: 'application/json',
    responseSchema: GEMINI_SCRIPT_RESPONSE_SCHEMA,
  };

  const contents: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }> = [
    { role: 'user', parts: [{ text: userPrompt }] },
  ];

  let lastReason = 'Unknown Gemini script error';
  let activeModel = model;
  let usedFallbackModel = false;

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    let callRes: Awaited<ReturnType<typeof callGeminiWithRetry>>;
    try {
      callRes = await callGeminiWithRetry({
        label: 'script',
        primaryModel: activeModel,
        fallbackModel: usedFallbackModel ? undefined : fallbackModel,
        apiKey,
        systemPrompt,
        contents,
        generationConfig,
        fetchFn,
        retryOptions: options.retryOptions,
      });
    } catch (error) {
      lastReason = redactErrorMessage(error, process.env, [apiKey]);
      return {
        script: buildFallbackScript(normalizedInput),
        source: 'fallback',
        scriptSource: 'template',
        model: activeModel,
        attempts: attempt,
        fallbackReason: lastReason,
      };
    }

    activeModel = callRes.model;
    if (callRes.source === 'gemini-fallback-model') {
      usedFallbackModel = true;
    }

    const rawText = callRes.text;
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawText);
    } catch (error) {
      const parseMsg = error instanceof Error ? error.message : String(error);
      lastReason = `Output was not valid JSON: ${parseMsg}`;
      if (attempt < 2) {
        contents.push({ role: 'model', parts: [{ text: rawText }] });
        contents.push({
          role: 'user',
          parts: [
            {
              text: `Your previous response was not valid JSON (${parseMsg}). Return ONLY valid JSON matching the schema.`,
            },
          ],
        });
      }
      continue;
    }

    const validated = validateNarrationScript(parsedJson, normalizedInput);
    if (validated.success) {
      return {
        script: validated.data,
        source: 'gemini',
        scriptSource: usedFallbackModel ? 'gemini-fallback-model' : 'gemini',
        model: activeModel,
        attempts: attempt,
      };
    }

    lastReason = `Validation failed: ${validated.errors.join('; ')}`;
    if (attempt < 2) {
      contents.push({ role: 'model', parts: [{ text: rawText }] });
      contents.push({
        role: 'user',
        parts: [
          {
            text: [
              'Your previous JSON failed strict validation. Fix ONLY these errors while keeping every claim strictly grounded in the brief:',
              ...validated.errors.map((e) => `- ${e}`),
            ].join('\n'),
          },
        ],
      });
    }
  }

  return {
    script: buildFallbackScript(normalizedInput),
    source: 'fallback',
    scriptSource: 'template',
    model: activeModel,
    attempts: 2,
    fallbackReason: lastReason,
  };
}
