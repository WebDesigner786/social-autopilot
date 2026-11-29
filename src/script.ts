import { z } from 'zod';
import type { ProjectBrief } from './brief.js';
import { GEMINI_API_BASE } from './copy.js';
import { DEFAULT_GEMINI_MODEL } from './env.js';
import type { FetchLike } from './github.js';
import { redactErrorMessage, redactText } from './redact.js';
import { FALLBACK_VOICE_GUIDE, loadVoiceGuide } from './voice.js';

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

export interface NarrationShot {
  text: string;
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
  fullScript: string;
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
  voiceGuide?: string;
  voiceGuidePath?: string;
  fetchFn?: FetchLike;
}

export interface GenerateScriptResult {
  script: NarrationScript;
  source: 'gemini' | 'fallback';
  model: string;
  attempts: number;
  fallbackReason?: string;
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
  const masked = text
    // Ignore domain names or version-like single tokens only if needed; keep real numbers
    .replace(/\b(?:es2022|es2023|node\.?js\s*20|utf-?8)\b/gi, '');
  const found = new Set<string>();

  for (const match of masked.matchAll(/\b(\d+(?:[.,]\d+)?)(?:\s*(%)|\s*(percent|k|m|million|thousand|x)\b)?/gi)) {
    const rawNum = match[1]?.replace(/,/g, '');
    const suffix = (match[2] ?? match[3] ?? '').toLowerCase();
    if (!rawNum) continue;
    const value = Number.parseFloat(rawNum);
    if (!Number.isFinite(value)) continue;
    // Flag any percentage, multiplied/large unit, or multi-digit number >= 10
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
  startHint: z
    .number()
    .finite('startHint must be a finite number')
    .min(0, 'startHint must be >= 0')
    .max(TARGET_NARRATION_MAX_SECONDS, `startHint must be <= ${TARGET_NARRATION_MAX_SECONDS} seconds`),
  screenAction: z
    .string()
    .trim()
    .min(8, 'screenAction must describe a concrete visual action')
    .max(240, 'screenAction is too long'),
});

export function createNarrationScriptSchema(input: NarrationScriptInput) {
  const expectedLang = input.language ?? 'en';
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
      estimatedDurationSec: z
        .number()
        .finite()
        .min(24, 'estimatedDurationSec is too short for 30-45s target')
        .max(50, 'estimatedDurationSec exceeds 30-45s target window'),
      shots: z
        .array(narrationShotSchema)
        .min(MIN_SHOTS, `shots must include at least ${MIN_SHOTS} beats (hook, problem, what it does, proof, CTA)`)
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

      const wordCount = countSpokenWords(data.fullScript);
      if (wordCount < MIN_SCRIPT_WORDS || wordCount > MAX_SCRIPT_WORDS) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['fullScript'],
          message: `fullScript has ${wordCount} words; expected ${MIN_SCRIPT_WORDS}-${MAX_SCRIPT_WORDS} words for a 30-45s narration`,
        });
      }

      if (!data.fullScript.toLowerCase().includes(PORTFOLIO_CTA_DOMAIN)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['fullScript'],
          message: `fullScript must include ${PORTFOLIO_CTA_DOMAIN}`,
        });
      }

      if (URL_PROTOCOL_RE.test(data.fullScript)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['fullScript'],
          message: 'fullScript must not contain raw http:// or https:// URLs (speak domain names cleanly instead)',
        });
      }

      if (MARKDOWN_SYNTAX_RE.test(data.fullScript)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['fullScript'],
          message: 'fullScript must be plain spoken narration without markdown formatting',
        });
      }

      const hype = findHypeBuzzwords(data.fullScript);
      if (hype.length > 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['fullScript'],
          message: `fullScript contains disallowed hype buzzwords: ${hype.join(', ')}`,
        });
      }

      const unbackedNumbers = findUnbackedNumbers(data.fullScript, input);
      if (unbackedNumbers.length > 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['fullScript'],
          message: `fullScript contains numeric claims not present in the project brief: ${unbackedNumbers.join(', ')}`,
        });
      }

      if (!hasLiveSite && /\b(?:live right now|deployed in production|live demo is up)\b/i.test(data.fullScript)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['fullScript'],
          message: 'fullScript claims a live deployment even though no homepage URL exists in the brief',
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
        const firstShotWords = countSpokenWords(firstShot.text);
        if (firstShotWords > MAX_HOOK_WORDS + 2) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['shots', 0, 'text'],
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
      description: 'One concrete proof detail taken directly from the brief data (keyNumbers, stack, or verified feature).',
    },
    callToAction: {
      type: 'STRING',
      description: `Short spoken call to action pointing viewers to ${PORTFOLIO_CTA_DOMAIN}.`,
    },
    shots: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          text: { type: 'STRING' },
          startHint: { type: 'NUMBER' },
          screenAction: { type: 'STRING' },
        },
        required: ['text', 'startHint', 'screenAction'],
      },
    },
  },
  required: ['language', 'hook', 'problem', 'whatItDoes', 'proofDetail', 'callToAction', 'shots'],
} as const;

export function buildScriptSystemPrompt(
  language: VoiceLanguage,
  voiceGuide: string = FALLBACK_VOICE_GUIDE,
): string {
  const languageDirective =
    language === 'ur'
      ? 'Write the spoken narration in natural, conversational Pakistani Urdu script (اردو), keeping technical terms (TypeScript, Next.js, Supabase, GitHub, m-abdullah.me) clear and natural. Write screenAction values in concise English for video editing.'
      : language === 'roman-ur'
        ? 'Write the spoken narration in natural everyday Pakistani developer Roman-Urdu (keeping technical terms in clean English). Write screenAction values in concise English for video editing.'
        : 'Write the spoken narration in crisp, conversational first-person English. Write screenAction values in concise English.';

  return [
    'You write tight 30-to-45-second spoken video narration scripts and synchronized shot lists for Muhammad Abdullah (BSCS student at NUST SEECS, full-stack developer).',
    '',
    'Brand Voice Guide:',
    voiceGuide.trim(),
    '',
    'Language Directive:',
    `- Target language code: "${language}"`,
    `- ${languageDirective}`,
    '',
    'Strict Narration & Structure Rules:',
    `- Total spoken length: 75 to 95 words (strictly within ${MIN_SCRIPT_WORDS}-${MAX_SCRIPT_WORDS} words so technical narration runs 30-45 seconds at ~${DEFAULT_SPEAKING_WPM} WPM).`,
    `- Hook (first 3 seconds): ${MIN_HOOK_WORDS}-${MAX_HOOK_WORDS} punchy, grounded words. No filler greetings like "Hey guys welcome back".`,
    '- Beat order: 1) hook, 2) problem, 3) whatItDoes, 4) proofDetail (exactly one concrete detail from brief keyNumbers, techStack, or verified features), 5) callToAction pointing directly to m-abdullah.me.',
    '- shots: 5 to 7 shots matching the spoken script sequentially. Shot 0 MUST start at startHint: 0 and cover the hook; startHint must strictly increase in seconds (e.g., 0, 3, 10, 22, 33); the final shot must contain the m-abdullah.me CTA.',
    '- Zero invented claims: NEVER invent users, traction, benchmarks, speedups, or numbers not present in the brief. NEVER use hype buzzwords (revolutionary, game-changer, disruptive, groundbreaking, unleash, supercharge, cutting-edge, next-gen).',
    '- Plain spoken prose only: NO http:// or https:// URLs, NO hashtags, NO markdown symbols, NO emojis.',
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
  return text.replace(/[.!?۔]+$/, '').trim();
}

function limitWords(text: string, maxWords: number): string {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length <= maxWords) return text.trim();
  return words.slice(0, maxWords).join(' ').replace(/[,;:\-]+$/, '').trim();
}

function pickGroundedProof(input: NarrationScriptInput): { proofTextEn: string; proofVisual: string } {
  const { brief } = input;
  const topStack = brief.techStack.slice(0, 3).join(', ');
  const firstNumber = brief.keyNumbers[0]?.trim();

  if (firstNumber) {
    return {
      proofTextEn: `From the repository data, it tracks ${cleanSpokenClause(stripTrailingPeriod(firstNumber))}, built with ${topStack}.`,
      proofVisual: `Overlay repo stats (${firstNumber}) and stack badges (${topStack})`,
    };
  }
  return {
    proofTextEn: `Under the hood, it is built with ${topStack} and published publicly so you can inspect the architecture.`,
    proofVisual: `Show repository tree and stack summary (${topStack})`,
  };
}

function computeShotStartHints(shotTexts: readonly string[], wpm: number = DEFAULT_SPEAKING_WPM): number[] {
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

function padOrTrimBeatsForWindow(
  beats: {
    hook: string;
    problem: string;
    whatItDoes: string;
    proofDetail: string;
    callToAction: string;
  },
  extraFactualSentence: string,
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
      [result.hook, result.problem, result.whatItDoes, result.proofDetail, result.callToAction].join(' '),
    );

  // If under 72 words, append the extra factual sentence to whatItDoes
  if (totalWords() < 72 && extraFactualSentence.trim()) {
    result.whatItDoes = `${result.whatItDoes} ${extraFactualSentence.trim()}`.trim();
  }

  // Keep total word count tight (<= 92 words) so real neural speech lands squarely inside 30-45s
  if (totalWords() > 92) {
    const excess = totalWords() - 88;
    const whatWords = countSpokenWords(result.whatItDoes);
    if (whatWords > 20) {
      const targetWhat = Math.max(18, whatWords - excess);
      result.whatItDoes = `${limitWords(stripTrailingPeriod(result.whatItDoes), targetWhat)}.`;
    }
  }
  if (totalWords() > 94) {
    const excess = totalWords() - 90;
    const probWords = countSpokenWords(result.problem);
    if (probWords > 14) {
      const targetProb = Math.max(12, probWords - excess);
      result.problem = `${limitWords(stripTrailingPeriod(result.problem), targetProb)}.`;
    }
  }
  if (totalWords() > 98) {
    const excess = totalWords() - 92;
    const proofWords = countSpokenWords(result.proofDetail);
    if (proofWords > 12) {
      const targetProof = Math.max(10, proofWords - excess);
      result.proofDetail = `${limitWords(stripTrailingPeriod(result.proofDetail), targetProof)}.`;
    }
  }

  return result;
}

export function buildFallbackScript(input: NarrationScriptInput): NarrationScript {
  const language = input.language ?? 'en';
  const title = formatRepoDisplayName(input.repoName);
  const { brief } = input;
  const topStack = brief.techStack.slice(0, 4).join(', ');
  const cleanOneLiner = cleanSpokenClause(stripTrailingPeriod(brief.oneLiner));
  const cleanProblem = cleanSpokenClause(stripTrailingPeriod(brief.problem));
  const cleanSolution = cleanSpokenClause(stripTrailingPeriod(brief.solution));
  const cleanFeature = cleanSpokenClause(stripTrailingPeriod(brief.features[0] ?? ''));
  const firstNumber = brief.keyNumbers[0] ? cleanSpokenClause(stripTrailingPeriod(brief.keyNumbers[0])) : null;
  const { proofTextEn, proofVisual } = pickGroundedProof(input);
  const hasLiveSite = Boolean(input.homepageUrl?.trim());

  let beats: {
    hook: string;
    problem: string;
    whatItDoes: string;
    proofDetail: string;
    callToAction: string;
  };
  let extraSentence: string;

  if (language === 'roman-ur') {
    beats = {
      hook: `Maine ${title} kyun build kiya?`,
      problem: `Aksar is workflow mein manual kaam aur setup time waste hota hai: ${limitWords(cleanProblem, 20)}.`,
      whatItDoes: `Is liye maine ${title} banaya. ${limitWords(cleanOneLiner, 26)}. ${limitWords(cleanSolution, 22)}.`,
      proofDetail: firstNumber
        ? `Codebase ki baat karein to is repo mein ${limitWords(firstNumber, 14)} aur stack mein ${topStack} use hua hai.`
        : `Poora project ${topStack} ke sath clean structure mein build kiya gaya hai aur source code GitHub par open hai.`,
      callToAction: `Poora project, code aur mere baaki projects dekhne ke liye ${PORTFOLIO_CTA_DOMAIN} visit karein.`,
    };
    extraSentence = cleanFeature
      ? `Is mein ${limitWords(cleanFeature, 16)} bhi shamil hai.`
      : `Yeh maine NUST SEECS mein apni BSCS aur full-stack work ke sath build kiya.`;
  } else if (language === 'ur') {
    beats = {
      hook: `میں نے ${title} کیوں بنایا؟`,
      problem: `روزمرہ کے اس کام میں دستی محنت اور وقت ضائع ہوتا ہے، اور ${title} اسی مسئلے کو سادہ طریقے سے حل کرتا ہے۔`,
      whatItDoes: `${title} ایک پریکٹیکل سافٹ ویئر پروجیکٹ ہے جو ${limitWords(cleanOneLiner, 22)}۔ اس کی بنیاد ${topStack} پر رکھی گئی ہے۔`,
      proofDetail: firstNumber
        ? `ریپوزٹری ڈیٹا کے مطابق اس میں ${limitWords(firstNumber, 12)} شامل ہیں اور پورا سورس کوڈ گٹ ہب پر موجود ہے۔`
        : `یہ پورا پروجیکٹ ${topStack} کے ساتھ صاف اسٹرکچر میں بنایا گیا ہے اور کوڈ گٹ ہب پر اوپن سورس ہے۔`,
      callToAction: `مکمل پروجیکٹ اور میرے باقی کام دیکھنے کے لیے ${PORTFOLIO_CTA_DOMAIN} وزٹ کریں۔`,
    };
    extraSentence = `میں نے یہ پروجیکٹ نسٹ سیکس میں اپنی فل اسٹیک ڈویلپمنٹ کے دوران تیار کیا تاکہ اسے آسانی سے استعمال اور ریویو کیا جا سکے۔`;
  } else {
    beats = {
      hook: `Here is how I built ${title} to cut manual work.`,
      problem: `Most teams run into the same friction here: ${limitWords(cleanProblem, 22)}.`,
      whatItDoes: `So I built ${title}. ${limitWords(cleanOneLiner, 26)}. ${limitWords(cleanSolution, 22)}.`,
      proofDetail: proofTextEn,
      callToAction: `Explore ${title}, inspect the source code, and see my other builds at ${PORTFOLIO_CTA_DOMAIN}.`,
    };
    extraSentence = cleanFeature
      ? `One core focus in the repo is ${limitWords(cleanFeature, 18)}.`
      : `I put this together as part of my full-stack engineering work at NUST SEECS.`;
  }

  // Ensure hook strictly stays within MIN_HOOK_WORDS..MAX_HOOK_WORDS
  if (countSpokenWords(beats.hook) > MAX_HOOK_WORDS) {
    beats.hook = `${limitWords(stripTrailingPeriod(beats.hook), MAX_HOOK_WORDS)}.`;
  }

  beats = padOrTrimBeatsForWindow(beats, extraSentence);

  const shotTexts = [
    beats.hook,
    beats.problem,
    beats.whatItDoes,
    beats.proofDetail,
    beats.callToAction,
  ];
  const startHints = computeShotStartHints(shotTexts, DEFAULT_SPEAKING_WPM);

  const screenActions = [
    hasLiveSite
      ? `Open on ${title} live hero screen with bold title kinetic caption`
      : `Open on ${title} repository overview and branded title card`,
    `Highlight the workflow friction described in the brief with subtle callout text`,
    hasLiveSite
      ? `Walk through the primary user flow live on ${title} showing core features`
      : `Scroll through ${title} README and key source modules illustrating core features`,
    proofVisual,
    `Show closing end card with Muhammad Abdullah branding and ${PORTFOLIO_CTA_DOMAIN}`,
  ];

  const shots: NarrationShot[] = shotTexts.map((text, index) => ({
    text,
    startHint: startHints[index] ?? index * 6,
    screenAction: screenActions[index] ?? `Show ${title} showcase frame`,
  }));

  const fullScript = shots.map((s) => s.text).join(' ');
  const estimatedDurationSec = estimateSpokenDurationSec(fullScript, DEFAULT_SPEAKING_WPM);

  return {
    language,
    hook: beats.hook,
    problem: beats.problem,
    whatItDoes: beats.whatItDoes,
    proofDetail: beats.proofDetail,
    callToAction: beats.callToAction,
    fullScript,
    estimatedDurationSec,
    shots,
  };
}

interface GeminiResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{ text?: string }>;
    };
  }>;
  error?: { message?: string };
}

async function callGeminiScriptApi(
  model: string,
  apiKey: string,
  systemPrompt: string,
  contents: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }>,
  fetchFn: FetchLike,
): Promise<string> {
  const url = `${GEMINI_API_BASE}/models/${encodeURIComponent(model)}:generateContent`;

  let response: Response;
  try {
    response = await fetchFn(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: systemPrompt }],
        },
        contents,
        generationConfig: {
          temperature: 0.35,
          responseMimeType: 'application/json',
          responseSchema: GEMINI_SCRIPT_RESPONSE_SCHEMA,
        },
      }),
    });
  } catch (error) {
    throw new Error(`Gemini script API network error: ${redactErrorMessage(error, process.env, [apiKey])}`);
  }

  if (!response.ok) {
    let details = '';
    try {
      const body = (await response.json()) as GeminiResponse;
      if (body.error?.message) {
        details = `: ${redactText(body.error.message, process.env, [apiKey])}`;
      }
    } catch {
      // Ignore non-JSON errors
    }
    throw new Error(`Gemini script API failed with HTTP ${response.status}${details}`);
  }

  const payload = (await response.json()) as GeminiResponse;
  const text = (payload.candidates?.[0]?.content?.parts ?? [])
    .map((p) => (typeof p.text === 'string' ? p.text : ''))
    .join('')
    .trim();
  if (!text) {
    throw new Error('Gemini script API returned empty text.');
  }
  return text;
}

function normalizeRawScriptPayload(raw: unknown): unknown {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return raw;
  }

  const record = { ...(raw as Record<string, unknown>) };

  // Derive fullScript from shots (or beats) if Gemini omitted it, ensuring shots and script stay synchronized
  if (Array.isArray(record.shots) && record.shots.length > 0) {
    const shotTexts = record.shots
      .map((item) =>
        typeof item === 'object' && item !== null && 'text' in item && typeof item.text === 'string'
          ? item.text.trim()
          : '',
      )
      .filter(Boolean);
    if (shotTexts.length > 0 && typeof record.fullScript !== 'string') {
      record.fullScript = shotTexts.join(' ');
    }
  }

  if (typeof record.fullScript === 'string' && typeof record.estimatedDurationSec !== 'number') {
    record.estimatedDurationSec = estimateSpokenDurationSec(record.fullScript, DEFAULT_SPEAKING_WPM);
  }

  return record;
}

export function validateNarrationScript(
  raw: unknown,
  input: NarrationScriptInput,
): { success: true; data: NarrationScript } | { success: false; errors: string[] } {
  const schema = createNarrationScriptSchema(input);
  const normalized = normalizeRawScriptPayload(raw);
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
  const apiKey = options.apiKey?.trim();
  const fetchFn = options.fetchFn ?? fetch;

  if (!apiKey) {
    return {
      script: buildFallbackScript(normalizedInput),
      source: 'fallback',
      model,
      attempts: 0,
      fallbackReason: 'GEMINI_API_KEY is not set; using deterministic fallback narration script.',
    };
  }

  const voiceGuide = options.voiceGuide ?? (await loadVoiceGuide(options.voiceGuidePath));
  const systemPrompt = buildScriptSystemPrompt(language, voiceGuide);
  const userPrompt = buildScriptUserPrompt(normalizedInput);

  const contents: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }> = [
    { role: 'user', parts: [{ text: userPrompt }] },
  ];

  let lastReason = 'Unknown Gemini script error';

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    let rawText: string;
    try {
      rawText = await callGeminiScriptApi(model, apiKey, systemPrompt, contents, fetchFn);
    } catch (error) {
      lastReason = redactErrorMessage(error, process.env, [apiKey]);
      return {
        script: buildFallbackScript(normalizedInput),
        source: 'fallback',
        model,
        attempts: attempt,
        fallbackReason: lastReason,
      };
    }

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
          parts: [{ text: `Your previous response was not valid JSON (${parseMsg}). Return ONLY valid JSON matching the schema.` }],
        });
      }
      continue;
    }

    const validated = validateNarrationScript(parsedJson, normalizedInput);
    if (validated.success) {
      return {
        script: validated.data,
        source: 'gemini',
        model,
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
    model,
    attempts: 2,
    fallbackReason: lastReason,
  };
}
