import { readFile } from 'node:fs/promises';
import path from 'node:path';

export const DEFAULT_VOICE_GUIDE_PATH = 'brand/voice.md';

export const FALLBACK_VOICE_GUIDE = [
  'Author: Muhammad Abdullah, a BSCS student at NUST SEECS and full-stack developer.',
  '- Write in first person ("I built...", "I shipped...", "I put together...").',
  '- Sound confident, practical, and specific.',
  '- No hype words or buzzword fluff (never use revolutionary, game-changer, disruptive, groundbreaking, unleash, supercharge, elevate, cutting-edge, next-gen).',
  '- Max 2 emojis per post (0 or 1 preferred).',
  '- Strictly factual: ONLY use facts explicitly present in the repository data or project brief. Never invent features, users, metrics, or live status.',
  '- For Roman-Urdu variants: use natural everyday Pakistani developer Roman-Urdu while keeping technical terms in English.',
].join('\n');

export async function loadVoiceGuide(
  filePath: string = DEFAULT_VOICE_GUIDE_PATH,
): Promise<string> {
  try {
    const raw = await readFile(path.resolve(filePath), 'utf8');
    const trimmed = raw.trim();
    return trimmed || FALLBACK_VOICE_GUIDE;
  } catch {
    return FALLBACK_VOICE_GUIDE;
  }
}
