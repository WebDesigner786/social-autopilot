import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { VoiceLanguage } from './script.js';

export const DEFAULT_PRONUNCIATION_PATH = 'brand/pronunciation.json';

export type PronunciationMap = Record<string, string>;

export interface PronunciationDictionary {
  ur: PronunciationMap;
  en: PronunciationMap;
  'roman-ur'?: PronunciationMap;
}

export const FALLBACK_PRONUNCIATION_DICTIONARY: PronunciationDictionary = {
  ur: {
    'm-abdullah.me': 'ایم عبداللہ ڈاٹ ایم ای',
    'Next.js': 'نیکسٹ جے ایس',
    Supabase: 'سوپا بیس',
    TypeScript: 'ٹائپ اسکرپٹ',
    PostgreSQL: 'پوسٹ گریس کیو ایل',
    Wasooli: 'وصولی',
    PKR: 'پی کے آر',
    Raast: 'راست',
    WhatsApp: 'واٹس ایپ',
  },
  en: {
    'm-abdullah.me': 'M Abdullah dot me',
  },
};

function sanitizeStringMap(raw: unknown): PronunciationMap {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return {};
  }
  const out: PronunciationMap = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    const cleanKey = key.trim();
    if (!cleanKey || cleanKey.startsWith('_') || typeof val !== 'string') continue;
    const cleanVal = val.trim();
    if (cleanVal) {
      out[cleanKey] = cleanVal;
    }
  }
  return out;
}

/**
 * Loads `brand/pronunciation.json` cleanly, falling back to built-in defaults if missing or invalid.
 */
export async function loadPronunciationDictionary(
  filePath: string = DEFAULT_PRONUNCIATION_PATH,
): Promise<PronunciationDictionary> {
  try {
    const raw = await readFile(path.resolve(filePath), 'utf8');
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return {
      ur: sanitizeStringMap(parsed.ur),
      en: sanitizeStringMap(parsed.en),
      ...(parsed['roman-ur'] ? { 'roman-ur': sanitizeStringMap(parsed['roman-ur']) } : {}),
    };
  } catch {
    return {
      ur: { ...FALLBACK_PRONUNCIATION_DICTIONARY.ur },
      en: { ...FALLBACK_PRONUNCIATION_DICTIONARY.en },
    };
  }
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const HYPHENATED_DOMAIN_RE =
  /(?<![\p{L}\p{N}_/@])(?:https?:\/\/)?(?:www\.)?([a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*\.[a-zA-Z]{2,12})(?![\p{L}\p{N}_-])/gu;

/**
 * Resells any domain containing a hyphen (e.g. `my-app.vercel.app`, `m-abdullah.me` if not
 * explicitly overridden in `pronunciation.json`) into spoken words separated by `"dot"` (or
 * `"ڈاٹ"` for Urdu) so TTS never pronounces hyphens as underscores or collapses labels.
 */
export function respellHyphenatedDomainsForTts(text: string, language: VoiceLanguage): string {
  const dotWord = language === 'en' ? ' dot ' : ' ڈاٹ ';
  return text.replace(HYPHENATED_DOMAIN_RE, (fullMatch, host: string) => {
    if (!host || !host.includes('-')) {
      return fullMatch;
    }
    const labels = host
      .split('.')
      .map((label) =>
        label
          .split('-')
          .map((part) => part.trim())
          .filter(Boolean)
          .join(' '),
      )
      .filter(Boolean);
    if (labels.length < 2) {
      return fullMatch;
    }
    return labels.join(dotWord);
  });
}

/**
 * Applies language-specific spoken respellings to TTS input text ONLY (never captions).
 * Order of operations (longest-key-first within each stage):
 * 1. Explicit dotted/domain dictionary overrides (e.g. `m-abdullah.me`, `Next.js`, `Node.js`)
 *    so custom domain pronunciations always win.
 * 2. Generalized hyphenated-domain respelling (`wasooli-gold.vercel.app` -> words + `dot` / `ڈاٹ`)
 *    BEFORE single-word dictionary keys run, so individual words inside a domain don't leave raw `-`/`.` behind.
 * 3. All remaining dictionary overrides (e.g. `Wasooli` -> `وصولی`, `Vercel` -> `ورسیل`).
 */
export function applyPronunciationDictionary(
  spokenText: string,
  language: VoiceLanguage,
  dictionary: PronunciationDictionary,
): string {
  const entries: PronunciationMap =
    language === 'en'
      ? dictionary.en
      : { ...dictionary.ur, ...(dictionary['roman-ur'] ?? {}) };

  const allKeys = Object.keys(entries)
    .filter((k) => k.trim().length > 0)
    .sort((a, b) => b.length - a.length);

  const dottedKeys = allKeys.filter((k) => k.includes('.'));
  const nonDottedKeys = allKeys.filter((k) => !k.includes('.'));

  const applyKeys = (text: string, keys: readonly string[]): string => {
    let out = text;
    for (const key of keys) {
      const replacement = entries[key];
      if (!replacement) continue;
      const escaped = escapeRegExp(key);
      const re = new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, 'giu');
      out = out.replace(re, replacement);
    }
    return out;
  };

  let output = applyKeys(spokenText, dottedKeys);
  output = respellHyphenatedDomainsForTts(output, language);
  output = applyKeys(output, nonDottedKeys);

  return output;
}
