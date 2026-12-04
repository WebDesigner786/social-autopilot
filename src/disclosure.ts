/**
 * AI voiceover disclosure for video posts (Meta and LinkedIn ask creators to label realistic
 * AI-generated audio). Controlled by AI_VOICEOVER_DISCLOSURE:
 *   unset / "true"  -> default line below (on by default for video posts)
 *   "false" / "off" -> disabled
 *   any other text  -> used verbatim as the disclosure line
 * Only video posts get the line; image/carousel fallbacks keep the plain caption.
 */
export const DEFAULT_AI_VOICEOVER_DISCLOSURE = 'Voiceover: AI-generated (text-to-speech).';

export function getAiVoiceoverDisclosure(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const raw = env.AI_VOICEOVER_DISCLOSURE?.trim();
  if (!raw || raw.toLowerCase() === 'true' || raw.toLowerCase() === 'on') {
    return DEFAULT_AI_VOICEOVER_DISCLOSURE;
  }
  if (['false', 'off', '0', 'no', 'none'].includes(raw.toLowerCase())) {
    return undefined;
  }
  return raw;
}

/** Appends the disclosure on its own line (idempotent; respects an optional max length). */
export function withVideoDisclosure(
  caption: string,
  env: NodeJS.ProcessEnv = process.env,
  maxLength?: number,
): string {
  const disclosure = getAiVoiceoverDisclosure(env);
  if (!disclosure || caption.includes(disclosure)) return caption;
  const combined = `${caption.trimEnd()}\n\n${disclosure}`;
  if (maxLength !== undefined && combined.length > maxLength) return caption;
  return combined;
}
