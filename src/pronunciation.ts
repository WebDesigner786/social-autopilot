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
    'm-abdullah.me': 'ایم ڈیش عبداللہ ڈاٹ می',
    'Next.js': 'نیکسٹ جے ایس',
    Supabase: 'سوپا بیس',
    TypeScript: 'ٹائپ اسکرپٹ',
    PostgreSQL: 'پوسٹ گریس کیو ایل',
    Wasooli: 'وصولی',
    PKR: 'پی کے آر',
    Raast: 'راست',
    WhatsApp: 'واٹس ایپ',
  },
  en: {},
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

/**
 * Applies language-specific spoken respellings to TTS input text ONLY (never captions).
 * - For English (`en`), returns text unchanged unless custom `en` entries are configured.
 * - For Urdu (`ur` and `roman-ur`, both spoken in Urdu script), applies `dictionary.ur`
 *   (plus any optional `dictionary['roman-ur']` overrides), longest-term-first.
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

  const keys = Object.keys(entries)
    .filter((k) => k.trim().length > 0)
    .sort((a, b) => b.length - a.length);

  if (keys.length === 0) {
    return spokenText;
  }

  let output = spokenText;
  for (const key of keys) {
    const replacement = entries[key];
    if (!replacement) continue;
    const escaped = escapeRegExp(key);
    const re = new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, 'giu');
    output = output.replace(re, replacement);
  }

  return output;
}
