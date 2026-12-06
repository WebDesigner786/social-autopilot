import { getProductName } from './product-names.js';
import { z } from 'zod';
import {
  filterDevToolsFromTechStack,
  isDeveloperToolBrief,
  type ProjectBrief,
} from './brief.js';
import { DEFAULT_GEMINI_MODEL, getGeminiFallbackModel, getMaxGeminiScriptCalls } from './env.js';
import { callGeminiWithRetry, DEFAULT_GEMINI_MAX_ATTEMPTS, type GeminiRetryOptions } from './gemini.js';
import type { FetchLike } from './github.js';
import { redactErrorMessage } from './redact.js';
import {
  describeUnicodeBlockRange,
  findDisallowedRomanUrduChars,
  findDisallowedUrduScriptChars,
  findHindiVocabularyInRomanUrdu,
  findHindiVocabularyInUrduScript,
  findStrayUrduDiacritics,
  formatCharIssues,
  formatHindiHits,
} from './urdu-text-guard.js';
import { FALLBACK_VOICE_GUIDE, loadVoiceGuide } from './voice.js';

export const SCRIPT_SOURCES = ['gemini', 'gemini-fallback-model', 'template'] as const;
export type ScriptSource = (typeof SCRIPT_SOURCES)[number];

export function shouldSkipTtsForTemplateScript(
  scriptSource: ScriptSource,
  options: { forceTemplateVideo?: boolean } = {},
): { skip: boolean; reason?: string } {
  if (scriptSource === 'template' && !options.forceTemplateVideo) {
    return {
      skip: true,
      reason:
        'narration script fell back to deterministic template and video rendering skips template scripts (set FORCE_TEMPLATE_VIDEO=true to override)',
    };
  }
  return { skip: false };
}

export const PORTFOLIO_CTA_DOMAIN = 'm-abdullah.me';

export const VOICE_LANGUAGES = ['en', 'ur', 'roman-ur'] as const;
export type VoiceLanguage = (typeof VOICE_LANGUAGES)[number];

export const TARGET_NARRATION_MIN_SECONDS = 30;
export const TARGET_NARRATION_MAX_SECONDS = 45;
export const DEFAULT_SPEAKING_WPM = 135;
/** Calibrated from measured Gemini TTS Charon Urdu runs (~145-174 WPM -> ~160 WPM) */
export const DEFAULT_URDU_SPEAKING_WPM = 160;
export const MIN_ESTIMATED_DURATION_SEC = 24;
export const MAX_ESTIMATED_DURATION_SEC = 50;

export const MIN_SCRIPT_WORDS = 65;
export const MAX_SCRIPT_WORDS = 110;
export const MIN_HOOK_WORDS = 3;
export const MAX_HOOK_WORDS = 12;
export const MIN_SHOTS = 5;
export const MAX_SHOTS = 8;
/** 1 initial attempt + 4 validation retries = 5 attempts, alternating primary / fallback model. */
export const MAX_SCRIPT_VALIDATION_RETRIES = 4;

export interface ScriptWordBounds {
  speakingWpm: number;
  spokenMinWords: number;
  spokenMaxWords: number;
  captionMinWords: number;
  captionMaxWords: number;
  minDurationSec: number;
  maxDurationSec: number;
}

/**
 * Derives allowed spoken & caption word-count ranges from language and actual speaking pace
 * for the 30-45s narration target. Roman Urdu captions are denser than Urdu/English prose,
 * so they allow a lower minimum word count while duration is validated against spokenScript.
 */
export function getScriptWordBounds(
  language: VoiceLanguage,
  speakingWpm?: number,
): ScriptWordBounds {
  const isUrdu = isUrduVoiceLanguage(language);
  const wpm =
    speakingWpm !== undefined && Number.isFinite(speakingWpm) && speakingWpm > 0
      ? speakingWpm
      : isUrdu
        ? DEFAULT_URDU_SPEAKING_WPM
        : DEFAULT_SPEAKING_WPM;

  const targetMinWords = (wpm * TARGET_NARRATION_MIN_SECONDS) / 60;
  const targetMaxWords = (wpm * TARGET_NARRATION_MAX_SECONDS) / 60;

  if (isUrdu) {
    const spokenMinWords = Math.max(30, Math.floor(targetMinWords * 0.82));
    const spokenMaxWords = Math.ceil(targetMaxWords * 1.1);
    // Roman Urdu captions are denser than Urdu script (fewer words per sentence)
    const captionMinWords = Math.max(32, Math.floor(spokenMinWords * 0.7));
    const captionMaxWords = spokenMaxWords + 10;
    return {
      speakingWpm: wpm,
      spokenMinWords,
      spokenMaxWords,
      captionMinWords,
      captionMaxWords,
      minDurationSec: MIN_ESTIMATED_DURATION_SEC,
      maxDurationSec: MAX_ESTIMATED_DURATION_SEC,
    };
  }

  const spokenMinWords = Math.max(35, Math.floor(targetMinWords * 0.88));
  const spokenMaxWords = Math.ceil(targetMaxWords * 1.12);
  return {
    speakingWpm: wpm,
    spokenMinWords,
    spokenMaxWords,
    captionMinWords: spokenMinWords,
    captionMaxWords: spokenMaxWords,
    minDurationSec: MIN_ESTIMATED_DURATION_SEC,
    maxDurationSec: MAX_ESTIMATED_DURATION_SEC,
  };
}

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

export const DISALLOWED_SCRIPT_DEV_TOOLS = [
  'Vitest',
  'Jest',
  'Mocha',
  'Chai',
  'Jasmine',
  'Cypress',
  'Playwright',
  'pytest',
  'Testing Library',
  'React Testing Library',
  'Supertest',
  'Storybook',
  'ESLint',
  'Prettier',
  'Biome',
  'Oxlint',
  'Stylelint',
  'Husky',
  'lint-staged',
  'commitlint',
  'semantic-release',
  'Zod',
  'Yup',
  'Joi',
  'Valibot',
  'AJV',
  'Superstruct',
  'class-validator',
  'nodemon',
  'ts-node',
  'Ruff',
  'Mypy',
  'Flake8',
  'Pylint',
  'Bandit',
] as const;

const URL_PROTOCOL_RE = /\bhttps?:\/\/\S+/i;
const MARKDOWN_SYNTAX_RE = /(?:```|\[[^\]]+\]\([^)]+\)|^#{1,6}\s)/m;
const URDU_SCRIPT_CHAR_RE = /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/g;
const LATIN_LETTER_RE = /[A-Za-z]/g;

/**
 * Dotted tokens masked when counting sentences, and also the standalone Latin tokens
 * allowed inside Urdu-script spoken narration (see `findUrduMixedScriptIssues`).
 */
const PORTFOLIO_DOMAIN_PATTERN = String.raw`\bm-abdullah\.me\b`;
const DOTTED_FRAMEWORK_PATTERN = String.raw`\b(?:Node|Next|React|Vue|Nuxt|Express|Nest|Svelte|Three|D3|Socket)\.(?:js|io)\b`;

/**
 * Standalone Latin brand/tech words allowed inside Urdu-script spokenScript (case-insensitive),
 * in addition to the portfolio domain, dotted framework names and the repo/product name.
 */
export const URDU_ALLOWED_LATIN_TOKENS = [
  'TypeScript',
  'JavaScript',
  'Tailwind',
  'CSS',
  'HTML',
  'Supabase',
  'Firebase',
  'PostgreSQL',
  'Postgres',
  'MongoDB',
  'Prisma',
  'Vite',
  'Vercel',
  'GitHub',
  'Python',
  'WhatsApp',
  'PKR',
  'IBAN',
  'Raast',
  'API',
  'AI',
] as const;

const URDU_LETTER_TEST_RE = /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/;
const LATIN_LETTER_TEST_RE = /[A-Za-z]/;
const TOKEN_EDGE_PUNCTUATION_RE = /^[\s"'\u201C\u201D\u2018\u2019()[\]{}\u00AB\u00BB\u060C\u061B\u06D4\u061F!?.,;:]+|[\s"'\u201C\u201D\u2018\u2019()[\]{}\u00AB\u00BB\u060C\u061B\u06D4\u061F!?.,;:]+$/gu;

export interface UrduMixedScriptIssues {
  /** Tokens where Latin letters are glued to Urdu/Arabic-script letters, e.g. "\u06A9\u0644ients" */
  mixedTokens: string[];
  /** Standalone Latin tokens that are not on the allowed brand/tech whitelist */
  disallowedLatinTokens: string[];
}

/**
 * Scans Urdu-script spoken narration for (a) tokens mixing Latin and Urdu letters and
 * (b) standalone Latin words outside the whitelist. Both break Urdu TTS and RTL captions.
 */
export function findUrduMixedScriptIssues(
  text: string,
  extraAllowedTokens: readonly string[] = [],
): UrduMixedScriptIssues {
  const allowed = new Set(
    [...URDU_ALLOWED_LATIN_TOKENS, ...extraAllowedTokens.flatMap((t) => t.split(/\s+/))]
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean),
  );
  const wholeTokenPatterns = [
    new RegExp(`^${PORTFOLIO_DOMAIN_PATTERN}$`, 'i'),
    new RegExp(`^${DOTTED_FRAMEWORK_PATTERN}$`, 'i'),
  ];
  const mixedTokens: string[] = [];
  const disallowedLatinTokens: string[] = [];

  for (const rawToken of text.split(/\s+/)) {
    const token = rawToken.replace(TOKEN_EDGE_PUNCTUATION_RE, '');
    if (!token || !LATIN_LETTER_TEST_RE.test(token)) continue;
    if (URDU_LETTER_TEST_RE.test(token)) {
      if (!mixedTokens.includes(token)) mixedTokens.push(token);
      continue;
    }
    const isAllowed =
      allowed.has(token.toLowerCase()) || wholeTokenPatterns.some((re) => re.test(token));
    if (!isAllowed && !disallowedLatinTokens.includes(token)) {
      disallowedLatinTokens.push(token);
    }
  }

  return { mixedTokens, disallowedLatinTokens };
}

function formatAllowedLatinTokensHint(extra: readonly string[]): string {
  return ['m-abdullah.me', 'Next.js', ...URDU_ALLOWED_LATIN_TOKENS, ...extra].join(', ');
}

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
  /** Optional measured speaking rate (words per minute) used to derive word-count bounds */
  speakingWpm?: number;
  /** Phase E1 backlog: an older portfolio project, never presented as a new launch. */
  isBacklog?: boolean;
}

export interface GenerateScriptOptions {
  apiKey?: string;
  model?: string;
  fallbackModel?: string;
  voiceGuide?: string;
  voiceGuidePath?: string;
  speakingWpm?: number;
  fetchFn?: FetchLike;
  retryOptions?: GeminiRetryOptions;
  logger?: (message: string) => void;
  /**
   * Cap on Gemini HTTP requests for this script (all attempts + transient retries).
   * Default: MAX_GEMINI_SCRIPT_CALLS env, else 12.
   */
  maxGeminiCalls?: number;
}

export interface ScriptAttemptRejection {
  attempt: number;
  model: string;
  reason: string;
}

export interface GenerateScriptResult {
  script: NarrationScript;
  source: 'gemini' | 'fallback';
  scriptSource: ScriptSource;
  model: string;
  attempts: number;
  fallbackReason?: string;
  /** Every rejected attempt, in order (empty when the first attempt validated). */
  rejections?: ScriptAttemptRejection[];
}

interface PurityOffender {
  token: string;
  fields: string[];
  chars: Array<{ char: string; codePoint: string; blockRange: string }>;
}

function collectOffenders(
  sources: Array<{ label: string; text: string }>,
  scan: (text: string) => Array<{ char: string; codePoint: string; token: string }>,
): PurityOffender[] {
  const byToken = new Map<string, PurityOffender>();
  for (const { label, text } of sources) {
    for (const issue of scan(text)) {
      let entry = byToken.get(issue.token);
      if (!entry) {
        entry = { token: issue.token, fields: [], chars: [] };
        byToken.set(issue.token, entry);
      }
      if (!entry.fields.includes(label)) entry.fields.push(label);
      if (!entry.chars.some((c) => c.char === issue.char)) {
        entry.chars.push({ char: issue.char, codePoint: issue.codePoint, blockRange: describeUnicodeBlockRange(issue.char) });
      }
    }
  }
  return [...byToken.values()];
}

function stringField(obj: Record<string, unknown>, key: string): string {
  const v = obj[key];
  return typeof v === 'string' ? v : '';
}

/**
 * Targeted retry feedback for Urdu script-purity failures (Bengali/Devanagari letters spliced into
 * loanwords, Latin glued to Urdu, Hindi vocabulary). Names each offending token, the exact
 * characters with code points and their Unicode block ranges, and the fields they appear in.
 * Returns null when the attempt has no such issues (or the language is not Urdu).
 */
export function buildUrduScriptPurityFeedback(raw: unknown, language: VoiceLanguage): string | null {
  if (!isUrduVoiceLanguage(language) || typeof raw !== 'object' || raw === null) return null;
  const obj = raw as Record<string, unknown>;
  const shots = Array.isArray(obj.shots) ? (obj.shots as Array<Record<string, unknown>>) : [];
  const urduSources = [
    ...(['hook', 'problem', 'whatItDoes', 'proofDetail', 'callToAction', 'spokenScript'] as const).map((k) => ({
      label: k,
      text: stringField(obj, k),
    })),
    ...shots.map((shot, i) => ({ label: `shots[${i}].spokenText`, text: stringField(shot ?? {}, 'spokenText') })),
  ];
  const romanSources = [
    ...(['captionScript', 'fullScript'] as const).map((k) => ({ label: k, text: stringField(obj, k) })),
    ...shots.map((shot, i) => ({ label: `shots[${i}].text`, text: stringField(shot ?? {}, 'text') })),
  ];

  const urduOffenders = collectOffenders(urduSources, findDisallowedUrduScriptChars);
  const romanOffenders = collectOffenders(romanSources, findDisallowedRomanUrduChars);
  const glued = new Map<string, string[]>();
  const hindi = new Map<string, { suggestion: string; fields: string[] }>();
  for (const { label, text } of urduSources) {
    for (const token of findUrduMixedScriptIssues(text).mixedTokens) {
      glued.set(token, [...new Set([...(glued.get(token) ?? []), label])]);
    }
    for (const hit of findHindiVocabularyInUrduScript(text)) {
      const e = hindi.get(hit.word) ?? { suggestion: hit.suggestion, fields: [] };
      if (!e.fields.includes(label)) e.fields.push(label);
      hindi.set(hit.word, e);
    }
  }
  for (const { label, text } of romanSources) {
    for (const hit of findHindiVocabularyInRomanUrdu(text)) {
      const e = hindi.get(hit.word) ?? { suggestion: hit.suggestion, fields: [] };
      if (!e.fields.includes(label)) e.fields.push(label);
      hindi.set(hit.word, e);
    }
  }
  if (urduOffenders.length === 0 && romanOffenders.length === 0 && glued.size === 0 && hindi.size === 0) {
    return null;
  }

  const describe = (o: PurityOffender) =>
    `- "${o.token}" (in ${o.fields.join(', ')}): ${o.chars.map((c) => `"${c.char}" ${c.codePoint} ${c.blockRange}`).join(', ')}`;
  const ranges = [...new Set([...urduOffenders, ...romanOffenders].flatMap((o) => o.chars.map((c) => c.blockRange)))];
  const lines: string[] = ['SCRIPT PURITY ERRORS: your previous JSON was rejected because these exact words are not plain Urdu.'];
  if (urduOffenders.length > 0) {
    lines.push('Urdu-script fields contain letters from other scripts:', ...urduOffenders.map(describe));
    lines.push(
      `Rewrite each word above COMPLETELY in plain Urdu letters (Arabic script, U+0600–U+06FF only). Do not use any character from ${ranges.join(', ')}. Keep the Urdu letters that were already correct and finish the word in Urdu letters, e.g. "ڈیپلائمنٹ" (deployment), "آٹوپائلٹ" (autopilot), "آٹومیٹڈ" (automated).`,
    );
  }
  if (romanOffenders.length > 0) {
    lines.push('Roman Urdu fields must use only Latin letters but contain:', ...romanOffenders.map(describe));
    lines.push('Transliterate each of those words into Roman Urdu with basic Latin letters (A–Z, a–z) only.');
  }
  if (glued.size > 0) {
    lines.push(
      'Latin letters glued to Urdu letters inside one word:',
      ...[...glued].map(([t, fields]) => `- "${t}" (in ${fields.join(', ')})`),
      'Split the Urdu word from the English word with a space, and write the English word in Urdu letters (e.g. "ورک فلوز").',
    );
  }
  if (hindi.size > 0) {
    lines.push(
      'Hindi (Sanskrit-derived) vocabulary:',
      ...[...hindi].map(([w, e]) => `- "${w}" (in ${e.fields.join(', ')}) -> use "${e.suggestion}"`),
    );
  }
  lines.push(
    'Use standard Urdu vocabulary derived from Persian/Arabic, never Hindi words or Devanagari/Bengali letters. Change only these words; keep the rest of the script, the structure and the word counts.',
  );
  return lines.join('\n');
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

/**
 * Counts sentences in English, Roman Urdu, or Urdu script (handling both `.!?` and `۔؟`
 * while masking dotted domains like `m-abdullah.me` and framework names like `Next.js`).
 */
export function countNarrationSentences(text: string): number {
  const masked = text
    .trim()
    .replace(/https?:\/\/\S+/gi, 'URL')
    .replace(new RegExp(PORTFOLIO_DOMAIN_PATTERN, 'gi'), 'PORTFOLIO')
    .replace(new RegExp(DOTTED_FRAMEWORK_PATTERN, 'gi'), 'FRAMEWORK')
    .replace(/\b\d+\.\d+\b/g, 'NUM');

  if (!masked) return 0;
  return masked
    .split(/[.!?۔؟]+/)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length >= 3).length;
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
 * Finds testing, linting, formatting, and schema-validation dev tools mentioned in spoken
 * or caption narration text. Rejected for non-developer products unless `isDeveloperToolBrief`.
 */
export function findDisallowedScriptDevTools(text: string): string[] {
  const matches: string[] = [];
  for (const tool of DISALLOWED_SCRIPT_DEV_TOOLS) {
    const escaped = tool.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`\\b${escaped}\\b`, 'i');
    if (re.test(text)) {
      matches.push(tool);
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
  const bounds = getScriptWordBounds(expectedLang, input.speakingWpm);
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
        .min(isUrdu ? 100 : 120, 'fullScript is too short for a 30-45 second narration')
        .max(1200, 'fullScript is too long for a 30-45 second narration'),
      spokenScript: z
        .string()
        .trim()
        .min(120, 'spokenScript is too short for a 30-45 second narration')
        .max(1200, 'spokenScript is too long for a 30-45 second narration'),
      captionScript: z
        .string()
        .trim()
        .min(isUrdu ? 100 : 120, 'captionScript is too short for a 30-45 second narration')
        .max(1200, 'captionScript is too long for a 30-45 second narration'),
      estimatedDurationSec: z
        .number()
        .finite()
        .min(bounds.minDurationSec, `estimatedDurationSec is too short for ${TARGET_NARRATION_MIN_SECONDS}-${TARGET_NARRATION_MAX_SECONDS}s target`)
        .max(bounds.maxDurationSec, `estimatedDurationSec exceeds ${TARGET_NARRATION_MIN_SECONDS}-${TARGET_NARRATION_MAX_SECONDS}s target window`),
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
      const spokenDurationSec = estimateSpokenDurationSec(data.spokenScript, bounds.speakingWpm);

      if (spokenWordCount < bounds.spokenMinWords || spokenWordCount > bounds.spokenMaxWords) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['spokenScript'],
          message: `your spoken script had ${spokenWordCount} words (~${spokenDurationSec}s at ${bounds.speakingWpm} WPM); produce ${bounds.spokenMinWords}-${bounds.spokenMaxWords} words for a ${TARGET_NARRATION_MIN_SECONDS}-${TARGET_NARRATION_MAX_SECONDS}s narration`,
        });
      }

      if (spokenDurationSec < bounds.minDurationSec || spokenDurationSec > bounds.maxDurationSec) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['estimatedDurationSec'],
          message: `spokenScript duration is ~${spokenDurationSec}s (${spokenWordCount} words at ${bounds.speakingWpm} WPM); target ${bounds.minDurationSec}-${bounds.maxDurationSec}s`,
        });
      }

      // For English, captionScript is derived directly from spokenScript (single source of truth),
      // so separate caption word-count / CTA checks apply ONLY to Urdu (Roman Urdu vs Nastaliq).
      if (isUrdu) {
        const captionWordCount = countSpokenWords(data.captionScript);
        if (captionWordCount < bounds.captionMinWords || captionWordCount > bounds.captionMaxWords) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['captionScript'],
            message: `your caption script had ${captionWordCount} words; produce ${bounds.captionMinWords}-${bounds.captionMaxWords} words`,
          });
        }

        if (!data.captionScript.toLowerCase().includes(PORTFOLIO_CTA_DOMAIN)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['captionScript'],
            message: `captionScript must include ${PORTFOLIO_CTA_DOMAIN}`,
          });
        }
      }

      if (!data.fullScript.toLowerCase().includes(PORTFOLIO_CTA_DOMAIN)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['fullScript'],
          message: `fullScript must include ${PORTFOLIO_CTA_DOMAIN}`,
        });
      }

      // Urdu / Roman-Urdu strict separation & quality rules (English path untouched)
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
        if (!data.spokenScript.toLowerCase().includes(PORTFOLIO_CTA_DOMAIN)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['spokenScript'],
            message: `spokenScript must include the portfolio CTA (${PORTFOLIO_CTA_DOMAIN})`,
          });
        }
        if (/یاد\s+کروانا/.test(data.spokenScript)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['spokenScript'],
            message: 'use "یاد دلانا" or "یاد دہانی" for remind/reminder, never "یاد کروانا"',
          });
        }

        const productDisplayName = formatRepoDisplayName(input.repoName);
        const productTokens = [input.repoName, productDisplayName, getProductName(input.repoName) ?? ''];
        const mixedSources: Array<{ path: (string | number)[]; label: string; text: string }> = [
          { path: ['spokenScript'], label: 'spokenScript', text: data.spokenScript },
          ...data.shots.map((shot, i) => ({
            path: ['shots', i, 'spokenText'],
            label: `shot ${i + 1} spokenText`,
            text: shot.spokenText,
          })),
        ];
        for (const source of mixedSources) {
          const issues = findUrduMixedScriptIssues(source.text, productTokens);
          if (issues.mixedTokens.length > 0) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: source.path,
              message: `${source.label} has mixed-script words with Latin letters glued to Urdu letters inside one word (${issues.mixedTokens.map((t) => `"${t}"`).join(', ')}). Write every English brand/tech word either fully in Urdu transliteration (e.g. "کلائنٹس" for clients) or as a separate standalone token from the allowed list (${formatAllowedLatinTokensHint([productDisplayName])}); never attach Latin letters to Urdu letters.`,
            });
          }
          if (issues.disallowedLatinTokens.length > 0) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: source.path,
              message: `${source.label} contains Latin words outside the allowed brand/tech list (${issues.disallowedLatinTokens.map((t) => `"${t}"`).join(', ')}). Write them in Urdu transliteration, or use only these standalone Latin tokens: ${formatAllowedLatinTokensHint([productDisplayName])}.`,
            });
          }
        }

        // Character-set + vocabulary guards (run 47428625837: Bengali letters spliced into
        // Urdu loanwords rendered as Indic glyphs in the burned-in captions).
        const urduScriptSources: Array<{ path: (string | number)[]; label: string; text: string }> = [
          ...mixedSources,
          ...(['hook', 'problem', 'whatItDoes', 'proofDetail', 'callToAction'] as const).map((key) => ({
            path: [key],
            label: key,
            text: data[key],
          })),
        ];
        for (const source of urduScriptSources) {
          const badChars = findDisallowedUrduScriptChars(source.text);
          if (badChars.length > 0) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: source.path,
              message: `${source.label} contains characters outside Urdu (Arabic) script: ${formatCharIssues(badChars)}. Write every word only in Urdu script letters (no Devanagari, Bengali or other Indic letters, no emoji); e.g. "ڈیپلائمنٹ", "آٹومیٹڈ".`,
            });
          }
          const strayMarks = findStrayUrduDiacritics(source.text);
          if (strayMarks.length > 0) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: source.path,
              message: `${source.label} has stray vowel marks (${strayMarks.map((t) => `"${t}"`).join(', ')}); write plain Urdu without harakat on ے.`,
            });
          }
          const hindiHits = findHindiVocabularyInUrduScript(source.text);
          if (hindiHits.length > 0) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: source.path,
              message: `${source.label} uses Hindi (Sanskrit-derived) words instead of standard Urdu: ${formatHindiHits(hindiHits)}. Use the standard Urdu (Persian/Arabic-derived) word.`,
            });
          }
        }

        const romanSources: Array<{ path: (string | number)[]; label: string; text: string }> = [
          { path: ['captionScript'], label: 'captionScript', text: data.captionScript },
          { path: ['fullScript'], label: 'fullScript', text: data.fullScript },
          ...data.shots.map((shot, i) => ({
            path: ['shots', i, 'text'],
            label: `shot ${i + 1} text`,
            text: shot.text,
          })),
        ];
        for (const source of romanSources) {
          const badChars = findDisallowedRomanUrduChars(source.text);
          if (badChars.length > 0) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: source.path,
              message: `${source.label} must be pure Roman Urdu (Latin letters only) but contains: ${formatCharIssues(badChars)}. Transliterate those words into Roman Urdu.`,
            });
          }
          const hindiHits = findHindiVocabularyInRomanUrdu(source.text);
          if (hindiHits.length > 0) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: source.path,
              message: `${source.label} uses Hindi (Sanskrit-derived) words instead of standard Urdu: ${formatHindiHits(hindiHits)}.`,
            });
          }
        }

        const captionLower = data.captionScript.toLowerCase();
        const registeredName = getProductName(input.repoName);
        const hasProductName =
          (registeredName ? captionLower.includes(registeredName.toLowerCase()) : false) ||
          captionLower.includes(productDisplayName.toLowerCase()) ||
          captionLower.includes(input.repoName.toLowerCase());
        if (!hasProductName) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['captionScript'],
            message: `Urdu script must mention the product name "${registeredName ?? productDisplayName}"`,
          });
        }

        if (countSpokenWords(data.whatItDoes) < 6) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['whatItDoes'],
            message: 'Urdu script must include a clear benefit sentence describing what the product does',
          });
        }

        const spokenSentenceCount = countNarrationSentences(data.spokenScript);
        const captionSentenceCount = countNarrationSentences(data.captionScript);
        if (spokenSentenceCount !== captionSentenceCount) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['captionScript'],
            message: `captionScript has ${captionSentenceCount} sentences while spokenScript has ${spokenSentenceCount} sentences; Roman Urdu captions must be a faithful sentence-by-sentence transliteration with matching sentence count`,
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

      const isDevTool = isDeveloperToolBrief(input.brief, input.repoName);
      if (!isDevTool) {
        const shotTexts = data.shots.map((s) => `${s.text}\n${s.spokenText}`).join('\n');
        const devToolsFound = findDisallowedScriptDevTools(`${combinedText}\n${shotTexts}`);
        if (devToolsFound.length > 0) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['spokenScript'],
            message: `script mentions dev/testing/linting/validation tools (${devToolsFound.join(', ')}) for a non-developer product; mention at most 4 core app technologies (framework, language, database, styling) and omit testing, linting, or validation tools`,
          });
        }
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

/**
 * English-only Gemini response schema: omits separate `shots[].text` so English captions
 * are always derived from `shots[].spokenText` (single source of truth, zero divergence).
 */
export const GEMINI_SCRIPT_RESPONSE_SCHEMA_EN = {
  type: 'OBJECT',
  properties: {
    language: { type: 'STRING', enum: ['en'] },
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
          spokenText: {
            type: 'STRING',
            description:
              'Spoken English narration for this beat (captions are derived directly from spokenText).',
          },
          startHint: { type: 'NUMBER' },
          screenAction: { type: 'STRING' },
        },
        required: ['spokenText', 'startHint', 'screenAction'],
      },
    },
  },
  required: ['language', 'hook', 'problem', 'whatItDoes', 'proofDetail', 'callToAction', 'shots'],
} as const;

export function getGeminiScriptResponseSchema(language: VoiceLanguage) {
  return isUrduVoiceLanguage(language)
    ? GEMINI_SCRIPT_RESPONSE_SCHEMA
    : GEMINI_SCRIPT_RESPONSE_SCHEMA_EN;
}

export function buildScriptSystemPrompt(
  language: VoiceLanguage,
  voiceGuide: string = FALLBACK_VOICE_GUIDE,
  speakingWpm?: number,
): string {
  const bounds = getScriptWordBounds(language, speakingWpm);
  const languageDirective = isUrduVoiceLanguage(language)
    ? [
        'SEPARATE SPOKEN TEXT FROM CAPTION TEXT (NATURAL URDU RULES):',
        '- Every shot.spokenText MUST be written in natural, conversational Pakistani Urdu in Urdu script (اردو / Nastaliq) — the way a CS developer at NUST actually speaks to peers (NOT formal textbook/news-anchor Urdu).',
        '- Vocabulary rule: ALWAYS use "یاد دلانا" or "یاد دہانی" for "remind" / "reminder" — NEVER use "یاد کروانا".',
        '- Standard Urdu vocabulary ONLY: use Persian/Arabic-derived Urdu words, never Sanskrit-derived Hindi words. E.g. استعمال (not پریوگ/اپیوگ), مسئلہ (not سمسیا), حل (not سمادھان), سہولت (not سویدھا), دستیاب (not اپلبدھ), ضروری (not آوشیک), مقصد (not ادیشیہ), حفاظت (not سرکشا), خاص (not وشیش), وقت (not سمے), کے ذریعے (not دوارا). The same applies to the Roman Urdu captions (istemal, masla, hal, sahulat, not prayog, samasya, samadhan, suvidha).',
        '- Script purity: spokenText must contain ONLY Urdu (Arabic-script) letters, Urdu punctuation (۔ ، ؟), digits and the allowed standalone Latin tokens. NEVER emit Devanagari, Bengali or any other Indic letters, not even inside a transliterated English word (write "ڈیپلائمنٹ", "آٹومیٹڈ" entirely in Urdu letters). Never put vowel marks on ے.',
        '- Roman Urdu captions (shot.text, captionScript, fullScript) must contain ONLY Latin letters: never put Urdu-script words in them.',
        '- Required 5-part narration structure (in order):',
        '  1) Hook question about the user pain point.',
        '  2) Who the product is for + the concrete problem they face (from the brief).',
        '  3) What the product does, stated directly as the product\'s own abilities/benefits (strictly from the brief, e.g. 60-second PKR invoices, polite scheduled WhatsApp reminders, Raast/IBAN/wallet details when present in the brief).',
        '  4) The tech stack in its OWN separate sentence. NEVER use a relative clause ("جو ...") that attaches a product feature to the tech stack.',
        '  5) Closing CTA pointing directly to m-abdullah.me.',
        '- Keep every sentence short for TTS (strictly <= 18 words per sentence), terminated with Urdu full stop (۔) or question mark (؟).',
        '- Never put Roman Urdu in spokenText; keep tech terms and product names clean (pronunciation.json handles spoken respellings automatically).',
        `- Never glue Latin letters onto Urdu letters inside one word (e.g. "کلients" is invalid; write "کلائنٹس"). English words in spokenText must be fully transliterated into Urdu script, or be a separate standalone token from this list: ${formatAllowedLatinTokensHint([])}.`,
        '- Every shot.text (and captionScript / fullScript) MUST be a faithful sentence-by-sentence Roman Urdu transliteration of the spoken Urdu, with the EXACT SAME sentence count as spokenScript.',
        '- Write screenAction in concise English for video editing.',
      ].join('\n')
    : 'Write the spoken narration in shot.spokenText in crisp, conversational first-person English (captions are derived directly from spokenText). Write screenAction values in concise English.';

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
    `- Total spoken length: strictly within ${bounds.spokenMinWords}-${bounds.spokenMaxWords} words (so spoken narration runs ${TARGET_NARRATION_MIN_SECONDS}-${TARGET_NARRATION_MAX_SECONDS} seconds at ~${bounds.speakingWpm} WPM).` +
      (isUrduVoiceLanguage(language)
        ? ` Roman Urdu caption length: ${bounds.captionMinWords}-${bounds.captionMaxWords} words.`
        : ''),
    `- Hook (first 3 seconds): ${MIN_HOOK_WORDS}-${MAX_HOOK_WORDS} punchy, grounded words. No filler greetings like "Hey guys welcome back".`,
    '- Beat order: 1) hook, 2) problem, 3) whatItDoes, 4) proofDetail (exactly one concrete detail from brief keyNumbers, techStack, or verified features), 5) callToAction pointing directly to m-abdullah.me.',
    '- Tech stack rule: mention at most 4 core technologies (framework, language, database, styling). NEVER mention testing, linting, formatting, build, or validation tools (such as Vitest, Jest, Playwright, ESLint, Prettier, Zod, Yup, Joi, pytest, Husky, or Biome) unless the product itself is a developer tool.',
    '- Audience rule: speak strictly to the Target Audience stated in the brief. Do NOT narrow the audience to developers or say "development time" / "developer workflow" unless the brief explicitly says the product is for developers.',
    '- shots: 5 to 7 shots matching the script sequentially. Shot 0 MUST start at startHint: 0 and cover the hook; startHint must strictly increase in seconds (e.g., 0, 3, 10, 22, 33); the final shot must contain the m-abdullah.me CTA.',
    '- Zero invented claims: NEVER invent users, traction, benchmarks, speedups, or numbers not present in the brief. NEVER use hype buzzwords (revolutionary, game-changer, disruptive, groundbreaking, unleash, supercharge, cutting-edge, next-gen).',
    '- Plain prose only: NO http:// or https:// URLs, NO hashtags, NO markdown symbols, NO emojis.',
  ].join('\n');
}

export function buildScriptUserPrompt(input: NarrationScriptInput): string {
  const lang = input.language ?? 'en';
  const { brief } = input;
  const isDevTool = isDeveloperToolBrief(brief, input.repoName);
  const filteredStack = filterDevToolsFromTechStack(brief.techStack, isDevTool);
  const promptStack = isDevTool ? filteredStack.slice(0, 6) : filteredStack.slice(0, 4);

  return [
    `Generate a 30-45 second video narration script (language="${lang}") and shot list using ONLY the grounded brief below.`,
    '',
    `Repository: ${input.fullName ?? input.repoName}`,
    ...(getProductName(input.repoName)
      ? [`Product Name (say it exactly like this in every language, never the repository slug): ${getProductName(input.repoName)}`]
      : []),
    `Live Site: ${input.homepageUrl?.trim() ? input.homepageUrl : 'None (do NOT claim a live deployment)'}`,
    `One-Liner: ${brief.oneLiner}`,
    `Problem: ${brief.problem}`,
    `Solution: ${brief.solution}`,
    `Verified Features: ${brief.features.join(' | ')}`,
    `Tech Stack (mention at most 4 core items): ${promptStack.join(', ')}`,
    `Target Audience: ${brief.targetAudience}`,
    `Build Story: ${brief.buildStory}`,
    `Key Numbers (strictly repo-derived): ${brief.keyNumbers.length > 0 ? brief.keyNumbers.join(' | ') : 'None'}`,
    `Confidence Note: ${brief.confidenceNote}`,
    ...(input.isBacklog
      ? [
          '',
          'Framing: this is a project I built earlier (from my portfolio), not a new launch. Never say or imply "just launched", "just shipped", "new", "today" or "this week" (in any language).',
        ]
      : []),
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

const GERUND_VERB_MAP: Record<string, string> = {
  add: 'adding',
  adds: 'adding',
  analyze: 'analyzing',
  analyzes: 'analyzing',
  attach: 'attaching',
  attaches: 'attaching',
  audit: 'auditing',
  audits: 'auditing',
  automate: 'automating',
  automates: 'automating',
  build: 'building',
  builds: 'building',
  capture: 'capturing',
  captures: 'capturing',
  check: 'checking',
  checks: 'checking',
  collect: 'collecting',
  collects: 'collecting',
  compare: 'comparing',
  compares: 'comparing',
  configure: 'configuring',
  configures: 'configuring',
  connect: 'connecting',
  connects: 'connecting',
  convert: 'converting',
  converts: 'converting',
  create: 'creating',
  creates: 'creating',
  customize: 'customizing',
  customizes: 'customizing',
  deliver: 'delivering',
  delivers: 'delivering',
  detect: 'detecting',
  detects: 'detecting',
  display: 'displaying',
  displays: 'displaying',
  edit: 'editing',
  edits: 'editing',
  enable: 'enabling',
  enables: 'enabling',
  export: 'exporting',
  exports: 'exporting',
  extract: 'extracting',
  extracts: 'extracting',
  filter: 'filtering',
  filters: 'filtering',
  find: 'finding',
  finds: 'finding',
  fix: 'fixing',
  fixes: 'fixing',
  format: 'formatting',
  formats: 'formatting',
  generate: 'generating',
  generates: 'generating',
  handle: 'handling',
  handles: 'handling',
  import: 'importing',
  imports: 'importing',
  inspect: 'inspecting',
  inspects: 'inspecting',
  integrate: 'integrating',
  integrates: 'integrating',
  keep: 'keeping',
  keeps: 'keeping',
  launch: 'launching',
  launches: 'launching',
  list: 'listing',
  lists: 'listing',
  log: 'logging',
  logs: 'logging',
  manage: 'managing',
  manages: 'managing',
  monitor: 'monitoring',
  monitors: 'monitoring',
  notify: 'notifying',
  notifies: 'notifying',
  organize: 'organizing',
  organizes: 'organizing',
  output: 'outputting',
  outputs: 'outputting',
  parse: 'parsing',
  parses: 'parsing',
  pause: 'pausing',
  pauses: 'pausing',
  preview: 'previewing',
  previews: 'previewing',
  process: 'processing',
  processes: 'processing',
  provide: 'providing',
  provides: 'providing',
  publish: 'publishing',
  publishes: 'publishing',
  queue: 'queuing',
  queues: 'queuing',
  record: 'recording',
  records: 'recording',
  render: 'rendering',
  renders: 'rendering',
  route: 'routing',
  routes: 'routing',
  run: 'running',
  runs: 'running',
  save: 'saving',
  saves: 'saving',
  scan: 'scanning',
  scans: 'scanning',
  schedule: 'scheduling',
  schedules: 'scheduling',
  search: 'searching',
  searches: 'searching',
  send: 'sending',
  sends: 'sending',
  share: 'sharing',
  shares: 'sharing',
  show: 'showing',
  shows: 'showing',
  simplify: 'simplifying',
  simplifies: 'simplifying',
  store: 'storing',
  stores: 'storing',
  stream: 'streaming',
  streams: 'streaming',
  streamline: 'streamlining',
  streamlines: 'streamlining',
  summarize: 'summarizing',
  summarizes: 'summarizing',
  support: 'supporting',
  supports: 'supporting',
  sync: 'syncing',
  syncs: 'syncing',
  test: 'testing',
  tests: 'testing',
  track: 'tracking',
  tracks: 'tracking',
  trigger: 'triggering',
  triggers: 'triggering',
  update: 'updating',
  updates: 'updating',
  upload: 'uploading',
  uploads: 'uploading',
  use: 'using',
  uses: 'using',
  utilize: 'utilizing',
  utilizes: 'utilizing',
  validate: 'validating',
  validates: 'validating',
  verify: 'verifying',
  verifies: 'verifying',
  view: 'viewing',
  views: 'viewing',
  visualize: 'visualizing',
  visualizes: 'visualizing',
  watch: 'watching',
  watches: 'watching',
  write: 'writing',
  writes: 'writing',
};

const KNOWN_NOUN_PHRASE_STARTERS = new Set([
  'a',
  'an',
  'the',
  'zero',
  'no',
  'built-in',
  'automated',
  'automatic',
  'scheduled',
  'instant',
  'clean',
  'fast',
  'secure',
  'local',
  'offline',
  'real-time',
  'realtime',
  'multi-language',
  'multilingual',
  'per-invoice',
  'one-click',
  'one-tap',
  'full',
  'custom',
  'flexible',
  'structured',
  'smart',
  'unified',
  'centralized',
  'interactive',
  'live',
  'direct',
  'simple',
  'dedicated',
  'dashboard',
  'redis-backed',
  'prisma',
  'slack',
  'whatsapp',
  'raast',
]);

/**
 * Converts a brief feature bullet (often written as an imperative like "Create professional
 * PKR invoices in 60 seconds") into a grammatical gerund or noun phrase ("creating professional
 * PKR invoices in 60 seconds") suitable after "focuses on" / "supports" / "includes".
 * Returns `null` if the phrase cannot be safely converted (so callers omit it instead of
 * emitting ungrammatical prose like "focuses on create ...").
 */
export function toGerundFeaturePhrase(rawFeature: string): string | null {
  const cleaned = stripTrailingPeriod(cleanSpokenClause(rawFeature));
  if (cleaned.length < 10) return null;

  const match = cleaned.match(/^([A-Za-z][A-Za-z'-]*)([\s\S]*)$/);
  if (!match?.[1]) return null;
  const firstWord = match[1];
  const rest = match[2] ?? '';
  const lowerFirst = firstWord.toLowerCase();

  // 1. Known imperative / 3rd-person singular verb -> convert to gerund
  const gerund = GERUND_VERB_MAP[lowerFirst];
  if (gerund) {
    // Also convert a coordinated second imperative verb after " and " when obvious (e.g. "Track ... and send ...")
    const fixedRest = rest.replace(
      /\band\s+([a-z]+)(?=\s)/i,
      (full, secondVerb: string) => {
        const secondGerund = GERUND_VERB_MAP[secondVerb.toLowerCase()];
        return secondGerund ? `and ${secondGerund}` : full;
      },
    );
    return `${gerund}${fixedRest}`.trim();
  }

  // 2. Already a gerund (-ing)
  if (lowerFirst.endsWith('ing') && lowerFirst.length >= 5) {
    return `${lowerFirst}${rest}`.trim();
  }

  // 3. Clearly a noun/adjective/quantifier phrase starter
  if (KNOWN_NOUN_PHRASE_STARTERS.has(lowerFirst)) {
    const keepCase = /^[A-Z]{2,}$/.test(firstWord) || /^(?:WhatsApp|Slack|Prisma|Raast|GitHub|Next\.js|Supabase)$/.test(firstWord);
    const lead = keepCase ? firstWord : `${firstWord.charAt(0).toLowerCase()}${firstWord.slice(1)}`;
    return `${lead}${rest}`.trim();
  }

  return null;
}

function normalizeFeatureKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isFeatureAlreadyCovered(featureText: string, existingCorpus: string): boolean {
  const fTokens = normalizeFeatureKey(featureText)
    .split(' ')
    .filter((w) => w.length >= 4);
  if (fTokens.length === 0) return false;
  const corpusLower = normalizeFeatureKey(existingCorpus);
  const overlapCount = fTokens.filter((w) => corpusLower.includes(w)).length;
  return overlapCount / fTokens.length >= 0.75;
}

function pickGroundedProof(
  input: NarrationScriptInput,
  usedFeatureIndices: Set<number>,
  existingCorpus = '',
): { proofTextEn: string; proofVisual: string } {
  const { brief } = input;
  const isDevTool = isDeveloperToolBrief(brief, input.repoName);
  const cleanStack = filterDevToolsFromTechStack(brief.techStack, isDevTool);
  const topStack = cleanStack.slice(0, 3).join(', ') || 'modern web tools';

  for (let i = 0; i < brief.features.length; i += 1) {
    if (usedFeatureIndices.has(i)) continue;
    const raw = cleanSpokenClause(brief.features[i] ?? '');
    if (raw.length < 12 || isRepoStatText(raw) || countSpokenWords(raw) > 20) continue;
    if (existingCorpus && isFeatureAlreadyCovered(raw, existingCorpus)) continue;
    const gerund = toGerundFeaturePhrase(raw);
    if (gerund) {
      usedFeatureIndices.add(i);
      return {
        proofTextEn: `Built with ${topStack}, it focuses on ${gerund}.`,
        proofVisual: `Show core product workflow and stack badges (${topStack})`,
      };
    }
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
  const isDevTool = isDeveloperToolBrief(brief, input.repoName);
  const cleanStack = filterDevToolsFromTechStack(brief.techStack, isDevTool);
  const topStack = cleanStack.slice(0, 3).join(', ') || 'TypeScript';
  const hasLiveSite = Boolean(input.homepageUrl?.trim());
  const usedFeatureIndices = new Set<number>();

  // English path — complete sentences only, grammatical gerund/noun feature phrases, zero repeated features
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

    const initialCorpus = `${problemSentence} ${whatItDoesInitial}`;
    const { proofTextEn, proofVisual } = pickGroundedProof(input, usedFeatureIndices, initialCorpus);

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

    const extraSentences: string[] = [];
    for (let i = 0; i < brief.features.length; i += 1) {
      if (usedFeatureIndices.has(i)) continue;
      const raw = cleanSpokenClause(brief.features[i] ?? '');
      if (raw.length < 12 || isRepoStatText(raw) || countSpokenWords(raw) > 18) continue;
      if (isFeatureAlreadyCovered(raw, `${initialCorpus} ${proofTextEn}`)) continue;
      const gerund = toGerundFeaturePhrase(raw);
      if (gerund) {
        usedFeatureIndices.add(i);
        extraSentences.push(`It also supports ${gerund}.`);
        break;
      }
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

  const { proofVisual } = pickGroundedProof(input, usedFeatureIndices);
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

  // Urdu (`ur`) & Roman-Urdu (`roman-ur`):
  // Spoken text is ALWAYS natural Pakistani developer Urdu in Urdu script (Nastaliq/Arabic).
  // Caption text is ALWAYS readable Roman Urdu — NEVER pastes raw English brief sentences,
  // NEVER cuts sentences mid-way, and NEVER mentions repository statistics (e.g. tracked files).
  const shortTitle = title.split(/\s+/).slice(0, 4).join(' ');
  const stackSpoken = cleanStack.slice(0, 3).join('، ') || 'TypeScript';
  const urduWpm =
    input.speakingWpm && Number.isFinite(input.speakingWpm) && input.speakingWpm > 0
      ? input.speakingWpm
      : DEFAULT_URDU_SPEAKING_WPM;

  const romanCaptionBeats = {
    hook: `Kya rozmarra ka manual kaam aap ka waqt zaya karta hai?`,
    problem: `Is workflow mein chhotay kaam aur follow ups bohat waqt le lete hain. Main chahta tha ke yeh poora process seedha aur tez ho jaye.`,
    whatItDoes: `Is liye maine ${shortTitle} banaya. Yeh aap ke main kaam ko aik jagah organize karta hai aur rozmarra ki uljhan kam karta hai.`,
    proofDetail: `Technical buniyad ki baat karein to yeh app ${topStack} ki madad se banayi gayi hai.`,
    callToAction: `Poora project aur mere baaki builds dekhne ke liye ${PORTFOLIO_CTA_DOMAIN} visit karein.`,
  };

  const urduSpokenBeats = [
    `کیا روزمرہ کا دستی کام آپ کا قیمتی وقت ضائع کرتا ہے؟`,
    `اس کام میں چھوٹے مراحل اور فالو اپ بہت وقت لے لیتے ہیں۔ میں چاہتا تھا کہ یہ پورا عمل سادہ اور تیز ہو جائے۔`,
    `اسی لیے میں نے ${shortTitle} تیار کیا۔ یہ آپ کے مرکزی کام کو ایک جگہ منظم کرتا ہے اور روزمرہ کی الجھن کم کرتا ہے۔`,
    `تکنیکی بنیاد کی بات کریں تو یہ ایپ ${stackSpoken} کی مدد سے بنائی گئی ہے۔`,
    `مکمل پروجیکٹ اور میرا باقی کام دیکھنے کے لیے ${PORTFOLIO_CTA_DOMAIN} وزٹ کریں۔`,
  ];

  const captionTexts = [
    romanCaptionBeats.hook,
    romanCaptionBeats.problem,
    romanCaptionBeats.whatItDoes,
    romanCaptionBeats.proofDetail,
    romanCaptionBeats.callToAction,
  ];
  const startHints = computeShotStartHints(urduSpokenBeats, urduWpm);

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
    estimatedDurationSec: estimateSpokenDurationSec(spokenScript, urduWpm),
    shots,
  };
}

function normalizeRawScriptPayload(
  raw: unknown,
  expectedLang: VoiceLanguage,
  speakingWpm?: number,
): unknown {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return raw;
  }

  const record = { ...(raw as Record<string, unknown>) };
  const isUrdu = isUrduVoiceLanguage(expectedLang);

  if (Array.isArray(record.shots) && record.shots.length > 0) {
    const normalizedShots = record.shots.map((item) => {
      if (typeof item !== 'object' || item === null) return item;
      const s = { ...(item as Record<string, unknown>) };
      if (!isUrdu) {
        // For English, spokenText is the single source of truth; derive shot.text from it.
        const spokenStr = typeof s.spokenText === 'string' ? s.spokenText.trim() : '';
        const textStr = typeof s.text === 'string' ? s.text.trim() : '';
        if (spokenStr) {
          s.spokenText = spokenStr;
          s.text = spokenStr;
        } else if (textStr) {
          s.spokenText = textStr;
          s.text = textStr;
        }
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

    if (!isUrdu) {
      if (typeof record.spokenScript !== 'string' || !record.spokenScript.trim()) {
        if (spokenParts.length > 0) {
          record.spokenScript = spokenParts.join(' ');
        } else if (typeof record.fullScript === 'string' && record.fullScript.trim()) {
          record.spokenScript = record.fullScript;
        }
      }
      // Single source of truth for English: always derive captionScript directly from spokenScript.
      if (typeof record.spokenScript === 'string') {
        record.captionScript = record.spokenScript;
        if (typeof record.fullScript !== 'string') {
          record.fullScript = record.spokenScript;
        }
      }
    } else {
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
  }

  if (!isUrdu) {
    if (typeof record.spokenScript !== 'string' && typeof record.fullScript === 'string') {
      record.spokenScript = record.fullScript;
    }
    if (typeof record.spokenScript === 'string') {
      record.captionScript = record.spokenScript;
      if (typeof record.fullScript !== 'string') {
        record.fullScript = record.spokenScript;
      }
    }
  }

  const durationBasis =
    typeof record.spokenScript === 'string'
      ? record.spokenScript
      : typeof record.fullScript === 'string'
        ? record.fullScript
        : null;

  const bounds = getScriptWordBounds(expectedLang, speakingWpm);
  if (durationBasis && typeof record.estimatedDurationSec !== 'number') {
    record.estimatedDurationSec = estimateSpokenDurationSec(durationBasis, bounds.speakingWpm);
  }

  return record;
}

export function formatScriptAttemptWordCounts(
  raw: unknown,
  language: VoiceLanguage,
  speakingWpm?: number,
): string {
  const normalized = normalizeRawScriptPayload(raw, language, speakingWpm);
  const rec =
    typeof normalized === 'object' && normalized !== null && !Array.isArray(normalized)
      ? (normalized as Record<string, unknown>)
      : {};
  const countField = (key: string): number =>
    typeof rec[key] === 'string' ? countSpokenWords(rec[key] as string) : 0;

  return (
    `hook=${countField('hook')} ` +
    `problem=${countField('problem')} ` +
    `whatItDoes=${countField('whatItDoes')} ` +
    `proofDetail=${countField('proofDetail')} ` +
    `callToAction=${countField('callToAction')} ` +
    `spokenScript=${countField('spokenScript')} ` +
    `captionScript=${countField('captionScript')}`
  );
}

export function validateNarrationScript(
  raw: unknown,
  input: NarrationScriptInput,
): { success: true; data: NarrationScript } | { success: false; errors: string[] } {
  const expectedLang = input.language ?? 'en';
  const schema = createNarrationScriptSchema(input);
  const normalized = normalizeRawScriptPayload(raw, expectedLang, input.speakingWpm);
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
  const speakingWpm = options.speakingWpm ?? input.speakingWpm;
  const normalizedInput: NarrationScriptInput = { ...input, language, speakingWpm };
  const model = options.model?.trim() || DEFAULT_GEMINI_MODEL;
  const fallbackModel =
    options.fallbackModel !== undefined ? options.fallbackModel.trim() || undefined : getGeminiFallbackModel();
  const apiKey = options.apiKey?.trim();
  const fetchFn = options.fetchFn ?? fetch;
  const logger =
    options.logger ?? options.retryOptions?.logger ?? ((msg: string) => console.error(msg));

  if (!apiKey) {
    logger(`[script:${language}] GEMINI_API_KEY unset; using template fallback`);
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
  const systemPrompt = buildScriptSystemPrompt(language, voiceGuide, speakingWpm);
  const userPrompt = buildScriptUserPrompt(normalizedInput);
  const generationConfig = {
    temperature: 0.35,
    responseMimeType: 'application/json',
    responseSchema: getGeminiScriptResponseSchema(language),
  };

  const contents: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }> = [
    { role: 'user', parts: [{ text: userPrompt }] },
  ];

  const maxAttempts = MAX_SCRIPT_VALIDATION_RETRIES + 1; // 1 initial + 4 validation retries
  const maxGeminiCalls = Math.max(1, Math.floor(options.maxGeminiCalls ?? getMaxGeminiScriptCalls()));
  const perCallMaxAttempts = Math.max(1, options.retryOptions?.maxAttempts ?? DEFAULT_GEMINI_MAX_ATTEMPTS);
  const alternateModel = fallbackModel && fallbackModel !== model ? fallbackModel : undefined;
  let lastReason = 'Unknown Gemini script error';
  let activeModel = model;
  let httpCallsUsed = 0;
  let attemptsMade = 0;
  const rejections: ScriptAttemptRejection[] = [];

  const templateResult = (reason: string): GenerateScriptResult => ({
    script: buildFallbackScript(normalizedInput),
    source: 'fallback',
    scriptSource: 'template',
    model: activeModel,
    attempts: attemptsMade,
    fallbackReason: reason,
    rejections,
  });

  const reject = (attempt: number, reason: string, feedback: string, rawText: string) => {
    lastReason = reason;
    rejections.push({ attempt, model: activeModel, reason });
    const last = attempt >= maxAttempts;
    logger(
      `[script:${language}] attempt ${attempt}/${maxAttempts} (model=${activeModel}) rejected: ${reason}; ${last ? 'falling back to template' : `retrying with feedback (${attempt}/${MAX_SCRIPT_VALIDATION_RETRIES})`}`,
    );
    if (!last) {
      contents.push({ role: 'model', parts: [{ text: rawText }] });
      contents.push({ role: 'user', parts: [{ text: feedback }] });
    }
  };

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const remainingCalls = maxGeminiCalls - httpCallsUsed;
    if (remainingCalls <= 0) {
      const reason = `Gemini script call cap reached (${httpCallsUsed}/${maxGeminiCalls} HTTP calls, MAX_GEMINI_SCRIPT_CALLS) before attempt ${attempt}/${maxAttempts}; last rejection: ${lastReason}`;
      logger(`[script:${language}] ${reason}; falling back to template`);
      return templateResult(reason);
    }

    // Alternate models between validation attempts: odd = primary, even = GEMINI_FALLBACK_MODEL.
    const plannedModel = alternateModel && attempt % 2 === 0 ? alternateModel : model;
    const backupModel = alternateModel ? (plannedModel === model ? alternateModel : model) : undefined;
    if (attempt > 1 && plannedModel !== activeModel) {
      logger(
        `[script:${language}] switching to ${plannedModel === model ? 'primary' : 'fallback'} model "${plannedModel}" for attempt ${attempt}/${maxAttempts} after "${activeModel}" was rejected`,
      );
    }
    activeModel = plannedModel;
    // Respect the call cap: split the remaining HTTP budget between the planned model and its
    // HTTP-failure backup, never exceeding the per-call retry limit.
    const useBackup = backupModel !== undefined && remainingCalls >= 2;
    const perModelAttempts = Math.max(
      1,
      Math.min(perCallMaxAttempts, useBackup ? Math.floor(remainingCalls / 2) : remainingCalls),
    );

    let callRes: Awaited<ReturnType<typeof callGeminiWithRetry>>;
    attemptsMade = attempt;
    try {
      callRes = await callGeminiWithRetry({
        label: 'script',
        primaryModel: activeModel,
        fallbackModel: useBackup ? backupModel : undefined,
        apiKey,
        systemPrompt,
        contents,
        generationConfig,
        fetchFn,
        retryOptions: {
          ...options.retryOptions,
          maxAttempts: perModelAttempts,
          logger,
        },
      });
    } catch (error) {
      lastReason = redactErrorMessage(error, process.env, [apiKey]);
      rejections.push({ attempt, model: activeModel, reason: lastReason });
      logger(
        `[script:${language}] attempt ${attempt}/${maxAttempts} failed (${lastReason}); falling back to template`,
      );
      return templateResult(lastReason);
    }

    httpCallsUsed += callRes.totalHttpAttempts;
    activeModel = callRes.model;
    const attemptUsedFallbackModel = alternateModel !== undefined && activeModel === alternateModel;

    const rawText = callRes.text;
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawText);
    } catch (error) {
      const parseMsg = redactErrorMessage(error, process.env, [apiKey]);
      reject(
        attempt,
        `Output was not valid JSON: ${parseMsg}`,
        `Your previous response was not valid JSON (${parseMsg}). Return ONLY valid JSON matching the schema.`,
        rawText,
      );
      continue;
    }

    const wordCountsSummary = formatScriptAttemptWordCounts(parsedJson, language, speakingWpm);
    logger(
      `[script:${language}] attempt ${attempt}/${maxAttempts} (model=${activeModel}) words: ${wordCountsSummary}`,
    );

    const validated = validateNarrationScript(parsedJson, normalizedInput);
    if (validated.success) {
      const scriptSource: ScriptSource = attemptUsedFallbackModel ? 'gemini-fallback-model' : 'gemini';
      logger(
        `[script:${language}] validated on attempt ${attempt}/${maxAttempts} (model=${activeModel}, scriptSource=${scriptSource})`,
      );
      return {
        script: validated.data,
        source: 'gemini',
        scriptSource,
        model: activeModel,
        attempts: attempt,
        rejections,
      };
    }

    const purityFeedback = buildUrduScriptPurityFeedback(parsedJson, language);
    const feedback = [
      'Your previous JSON failed strict validation. Fix ONLY these errors while keeping every claim strictly grounded in the brief:',
      ...validated.errors.map((e) => `- ${e}`),
      ...(purityFeedback ? ['', purityFeedback] : []),
    ].join('\n');
    if (purityFeedback) {
      logger(`[script:${language}] attempt ${attempt}/${maxAttempts} guard feedback:\n${purityFeedback}`);
    }
    reject(attempt, `Validation failed: ${validated.errors.join('; ')}`, feedback, rawText);
  }

  return templateResult(lastReason);
}
