/**
 * Character-set and vocabulary guards for Urdu narration.
 *
 * Why this exists: in live run 47428625837 Gemini returned Urdu-script spokenText with Bengali
 * code points spliced into loanwords ("آٹومیটেড", "ڈیپلائমেন্ট"). The old validator only policed
 * Latin-vs-Arabic mixing, so the Bengali letters reached TTS and the burned-in ASS captions, where
 * libass fell back to an Indic font and the captions looked "Urdu mixed with Hindi".
 *
 * Policy:
 *  - Urdu-script text (spokenScript, shot.spokenText, beat fields) may contain ONLY Arabic-script
 *    letters/marks, ASCII (Latin tokens are policed separately by `findUrduMixedScriptIssues`),
 *    and a small set of typographic punctuation. Everything else (Devanagari, Bengali, other
 *    scripts, emoji, bidi control characters) is rejected.
 *  - Roman Urdu caption text may contain ONLY ASCII plus the same typographic punctuation.
 *  - Common Sanskrit-derived Hindi words (in Urdu script or Roman spelling) are rejected so the
 *    script is regenerated with standard Persian/Arabic-derived Urdu vocabulary.
 */

/** Arabic-script ranges used by Urdu (base block, supplement, presentation forms A/B). */
const ARABIC_SCRIPT_CHAR_RE = /[؀-ۿݐ-ݿﭐ-﷿ﹰ-﻿]/u;
const ASCII_PRINTABLE_OR_WS_RE = /[\t\n\r -~]/u;

/**
 * Non-ASCII punctuation allowed in both Urdu-script and Roman Urdu text:
 * NBSP, ZWNJ (legitimate in Urdu orthography), curly quotes, en/em dash, ellipsis, guillemets.
 */
const ALLOWED_EXTRA_PUNCTUATION = new Set([
  ' ',
  '‌',
  '‘',
  '’',
  '“',
  '”',
  '–',
  '—',
  '…',
  '«',
  '»',
]);

/** Arabic vowel marks (fathatan..sukun). Urdu ے/ۓ never carries them. */
const ARABIC_HARAKAT_RE = /[ً-ْ]/u;
const YE_BARREE_RE = /[ےۓ]/u;

const NAMED_BLOCKS: Array<{ from: number; to: number; name: string }> = [
  { from: 0x0900, to: 0x097f, name: 'Devanagari' },
  { from: 0x0980, to: 0x09ff, name: 'Bengali' },
  { from: 0x0a00, to: 0x0a7f, name: 'Gurmukhi' },
  { from: 0x0a80, to: 0x0aff, name: 'Gujarati' },
  { from: 0x0b00, to: 0x0b7f, name: 'Oriya' },
  { from: 0x0b80, to: 0x0bff, name: 'Tamil' },
  { from: 0x0c00, to: 0x0c7f, name: 'Telugu' },
  { from: 0x0c80, to: 0x0cff, name: 'Kannada' },
  { from: 0x0d00, to: 0x0d7f, name: 'Malayalam' },
  { from: 0x0600, to: 0x06ff, name: 'Arabic' },
  { from: 0x0750, to: 0x077f, name: 'Arabic Supplement' },
  { from: 0x08a0, to: 0x08ff, name: 'Arabic Extended-A' },
  { from: 0x0590, to: 0x05ff, name: 'Hebrew' },
  { from: 0x0400, to: 0x04ff, name: 'Cyrillic' },
  { from: 0x0080, to: 0x024f, name: 'Latin-1/Extended Latin' },
  { from: 0x200b, to: 0x200f, name: 'zero-width/bidi mark' },
  { from: 0x202a, to: 0x202e, name: 'bidi embedding control' },
  { from: 0x2066, to: 0x2069, name: 'bidi isolate control' },
  { from: 0x1f000, to: 0x1faff, name: 'emoji/symbol' },
  { from: 0x2600, to: 0x27bf, name: 'emoji/symbol' },
];

export interface DisallowedCharIssue {
  char: string;
  /** e.g. "U+09AE" */
  codePoint: string;
  /** Unicode block name, e.g. "Bengali" */
  block: string;
  /** The whitespace-delimited token the character was found in */
  token: string;
}

export function formatCodePoint(char: string): string {
  const cp = char.codePointAt(0) ?? 0;
  return `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`;
}

export function describeUnicodeBlock(char: string): string {
  const cp = char.codePointAt(0) ?? 0;
  return NAMED_BLOCKS.find((b) => cp >= b.from && cp <= b.to)?.name ?? 'other';
}

function formatHex(cp: number): string {
  return `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`;
}

/** Block name plus its code-point range, e.g. "Bengali (U+0980–U+09FF)". */
export function describeUnicodeBlockRange(char: string): string {
  const cp = char.codePointAt(0) ?? 0;
  const block = NAMED_BLOCKS.find((b) => cp >= b.from && cp <= b.to);
  return block ? `${block.name} (${formatHex(block.from)}–${formatHex(block.to)})` : `other (${formatHex(cp)})`;
}

function scanChars(text: string, isAllowed: (ch: string) => boolean): DisallowedCharIssue[] {
  const issues: DisallowedCharIssue[] = [];
  const seen = new Set<string>();
  for (const token of text.split(/\s+/u)) {
    for (const ch of token) {
      if (isAllowed(ch)) continue;
      const key = `${ch}\u0000${token}`;
      if (seen.has(key)) continue;
      seen.add(key);
      issues.push({ char: ch, codePoint: formatCodePoint(ch), block: describeUnicodeBlock(ch), token });
    }
  }
  return issues;
}

function isAllowedUrduScriptChar(ch: string): boolean {
  return (
    ARABIC_SCRIPT_CHAR_RE.test(ch) ||
    ASCII_PRINTABLE_OR_WS_RE.test(ch) ||
    ALLOWED_EXTRA_PUNCTUATION.has(ch)
  );
}

function isAllowedRomanUrduChar(ch: string): boolean {
  return ASCII_PRINTABLE_OR_WS_RE.test(ch) || ALLOWED_EXTRA_PUNCTUATION.has(ch);
}

/**
 * Characters outside the Urdu-script allow-list (Arabic script + ASCII + typographic punctuation).
 * Latin *words* are allowed here at the character level; the Latin brand/tech whitelist is enforced
 * by `findUrduMixedScriptIssues` in script.ts.
 */
export function findDisallowedUrduScriptChars(text: string): DisallowedCharIssue[] {
  return scanChars(text, isAllowedUrduScriptChar);
}

/** Characters outside the Roman Urdu allow-list (ASCII + typographic punctuation only). */
export function findDisallowedRomanUrduChars(text: string): DisallowedCharIssue[] {
  return scanChars(text, isAllowedRomanUrduChar);
}

/**
 * Letters (or combining marks) from any script other than basic Latin. Used for social post
 * captions, which may legitimately contain emoji and symbols but must stay Roman Urdu.
 */
export function findNonLatinLetters(text: string): DisallowedCharIssue[] {
  // Emoji variation selectors and the keycap mark are combining marks, but belong to emoji.
  return scanChars(
    text,
    (ch) => !/[\p{L}\p{M}]/u.test(ch) || /[A-Za-z︀-️⃣]/u.test(ch),
  );
}

/** Tokens where an Arabic vowel mark sits on ے/ۓ or has no base letter (e.g. "سکےُ"). */
export function findStrayUrduDiacritics(text: string): string[] {
  const tokens: string[] = [];
  for (const token of text.split(/\s+/u)) {
    const chars = [...token];
    const stray = chars.some((ch, i) => {
      if (!ARABIC_HARAKAT_RE.test(ch)) return false;
      const prev = chars[i - 1];
      return prev === undefined || YE_BARREE_RE.test(prev) || !ARABIC_SCRIPT_CHAR_RE.test(prev);
    });
    if (stray && !tokens.includes(token)) tokens.push(token);
  }
  return tokens;
}

export function formatCharIssues(issues: readonly DisallowedCharIssue[]): string {
  return issues
    .map((i) => `"${i.char}" ${i.codePoint} ${i.block} in "${i.token}"`)
    .join(', ');
}

// ---------------------------------------------------------------------------
// Hindi-only (Sanskrit-derived) vocabulary
// ---------------------------------------------------------------------------

/**
 * Sanskrit-derived Hindi words, as Gemini tends to transliterate them into Urdu script, mapped to
 * the standard Urdu (Persian/Arabic-derived) word. Keys are matched as whole tokens after
 * normalization (diacritics stripped, Arabic ي/ك/ه folded to Urdu ی/ک/ہ). Words that are also
 * ordinary Urdu (e.g. سوچنا "to think", اتر "get down") are deliberately excluded.
 */
export const HINDI_ONLY_URDU_SCRIPT_WORDS: Readonly<Record<string, string>> = {
  'پریوگ': 'استعمال', // prayog
  'اپیوگ': 'استعمال', // upyog
  'اپیوگکرتا': 'صارف', // upyogkarta
  'سمسیا': 'مسئلہ', // samasya
  'سمسیائیں': 'مسائل',
  'سمادھان': 'حل', // samadhan
  'سویدھا': 'سہولت', // suvidha
  'سویدھائیں': 'سہولیات',
  'ویوستھا': 'انتظام', // vyavastha
  'اپلبدھ': 'دستیاب', // uplabdh
  'آوشیک': 'ضروری', // aavashyak
  'آوشیکتا': 'ضرورت', // aavashyakta
  'پرکریا': 'طریقۂ کار', // prakriya
  'سرکشا': 'حفاظت', // suraksha
  'سورکشا': 'حفاظت',
  'سرکشت': 'محفوظ', // surakshit
  'ادیشیہ': 'مقصد', // uddeshya
  'ادیشیا': 'مقصد',
  'لکشیہ': 'ہدف', // lakshya
  'لکشیا': 'ہدف',
  'وشیش': 'خاص', // vishesh
  'وشواس': 'اعتماد', // vishwas
  'پرشن': 'سوال', // prashn
  'کاریہ': 'کام', // karya
  'پرنالی': 'نظام', // pranali
  'دھنیواد': 'شکریہ', // dhanyavaad
  'نمسکار': 'السلام علیکم',
  'نمستے': 'السلام علیکم',
  'شکشا': 'تعلیم', // shiksha
  'ودیارتھی': 'طالب علم', // vidyarthi
  'بھاشا': 'زبان', // bhasha
  'پرستت': 'پیش', // prastut
  'نرمان': 'تعمیر', // nirmaan
  'وشلیشن': 'تجزیہ', // vishleshan
  'سرل': 'آسان', // saral
  'پورن': 'مکمل', // poorn
  'اتھوا': 'یا', // athva
  'کیول': 'صرف', // keval
  'پرنتو': 'لیکن', // parantu
  'کنتو': 'مگر', // kintu
  'ایوم': 'اور', // evam
  'دوارا': 'کے ذریعے', // dwara
  'ہیتو': 'کے لیے', // hetu
  'انوسار': 'کے مطابق', // anusaar
  'سہایتا': 'مدد', // sahayta
  'پریاس': 'کوشش', // prayas
  'سمبھو': 'ممکن', // sambhav
  'سنبھو': 'ممکن',
  'ستھتی': 'صورتحال', // sthiti
  'آدھونک': 'جدید', // aadhunik
  'ویاپار': 'کاروبار', // vyapar
  'گراہک': 'گاہک', // grahak
  'اتپاد': 'پروڈکٹ', // utpad
  'سمے': 'وقت', // samay
};

/** Roman spellings of the same Hindi-only words (matched case-insensitively as whole tokens). */
export const HINDI_ONLY_ROMAN_WORDS: Readonly<Record<string, string>> = {
  prayog: 'istemal',
  upyog: 'istemal',
  upyogkarta: 'sarif / user',
  samasya: 'masla',
  samasyayen: 'masail',
  samadhan: 'hal',
  suvidha: 'sahulat',
  vyavastha: 'intezam',
  uplabdh: 'dastiyab',
  aavashyak: 'zaroori',
  avashyak: 'zaroori',
  aavashyakta: 'zaroorat',
  avashyakta: 'zaroorat',
  prakriya: 'tareeqa-e-kaar',
  suraksha: 'hifazat',
  surakshit: 'mehfooz',
  uddeshya: 'maqsad',
  lakshya: 'hadaf',
  vishesh: 'khaas',
  vishwas: 'aitmaad',
  prashn: 'sawal',
  karya: 'kaam',
  pranali: 'nizaam',
  dhanyavaad: 'shukriya',
  dhanyavad: 'shukriya',
  namaskar: 'assalam o alaikum',
  namaste: 'assalam o alaikum',
  shiksha: 'taleem',
  vidyarthi: 'talib-e-ilm',
  bhasha: 'zaban',
  prastut: 'pesh',
  nirmaan: 'tameer',
  nirman: 'tameer',
  vishleshan: 'tajziya',
  saral: 'aasaan',
  athva: 'ya',
  athwa: 'ya',
  keval: 'sirf',
  kewal: 'sirf',
  parantu: 'lekin',
  kintu: 'magar',
  evam: 'aur',
  dwara: 'ke zariye',
  anusaar: 'ke mutabiq',
  anusar: 'ke mutabiq',
  sahayta: 'madad',
  prayas: 'koshish',
  sambhav: 'mumkin',
  sthiti: 'surat-e-haal',
  aadhunik: 'jadeed',
  vyapar: 'karobar',
  grahak: 'gahak',
  samay: 'waqt',
};

const URDU_FOLD_MAP: Record<string, string> = {
  'ي': 'ی', // ي -> ی
  'ى': 'ی', // ى -> ی
  'ك': 'ک', // ك -> ک
  'ه': 'ہ', // ه -> ہ
};

/** Strips diacritics / ZWNJ / edge punctuation and folds Arabic letter variants to Urdu ones. */
export function normalizeUrduToken(token: string): string {
  return [...token.normalize('NFC')]
    .filter((ch) => !/[ً-ٰٟ‌‍]/u.test(ch))
    .map((ch) => URDU_FOLD_MAP[ch] ?? ch)
    .join('')
    .replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '');
}

const NORMALIZED_HINDI_URDU_SCRIPT = new Map(
  Object.entries(HINDI_ONLY_URDU_SCRIPT_WORDS).map(([k, v]) => [normalizeUrduToken(k), v]),
);

export interface HindiVocabularyHit {
  /** The word as it appeared in the text */
  word: string;
  /** Standard Urdu replacement to suggest */
  suggestion: string;
}

export function findHindiVocabularyInUrduScript(text: string): HindiVocabularyHit[] {
  const hits: HindiVocabularyHit[] = [];
  for (const raw of text.split(/\s+/u)) {
    const key = normalizeUrduToken(raw);
    const suggestion = key ? NORMALIZED_HINDI_URDU_SCRIPT.get(key) : undefined;
    if (suggestion && !hits.some((h) => h.word === key)) hits.push({ word: key, suggestion });
  }
  return hits;
}

export function findHindiVocabularyInRomanUrdu(text: string): HindiVocabularyHit[] {
  const hits: HindiVocabularyHit[] = [];
  for (const raw of text.split(/[^A-Za-z]+/)) {
    const key = raw.toLowerCase();
    const suggestion = key ? HINDI_ONLY_ROMAN_WORDS[key] : undefined;
    if (suggestion && !hits.some((h) => h.word === key)) hits.push({ word: key, suggestion });
  }
  return hits;
}

export function formatHindiHits(hits: readonly HindiVocabularyHit[]): string {
  return hits.map((h) => `"${h.word}" -> "${h.suggestion}"`).join(', ');
}

/**
 * Render-time guard for burned-in Urdu-script captions. Throws when the caption text contains
 * characters outside the Urdu-script allow-list, so a bad cached or reused script can never be
 * burned into a video (the validator only runs on freshly generated or pinned scripts).
 */
export function assertRenderableUrduCaptionText(text: string, context = 'Urdu caption'): void {
  const issues = findDisallowedUrduScriptChars(text);
  if (issues.length > 0) {
    throw new Error(
      `${context} contains characters outside the Urdu-script allow-list: ${formatCharIssues(issues)}. ` +
        'Regenerate the script (npm run voice -- <repo> --lang ur --force-voice) instead of reusing it.',
    );
  }
}
