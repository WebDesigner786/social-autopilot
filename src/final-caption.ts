import { getAiVoiceoverDisclosure, withVideoDisclosure } from './disclosure.js';
import { ensureFacebookCaptionHasLink, selectFacebookVideoAsset } from './platforms/facebook.js';
import { resolveInstagramFormatPlan } from './platforms/instagram.js';
import { fitInstagramCaption } from './platforms/instagram-caption.js';
import {
  ensureCommentaryHasLink,
  LINKEDIN_COMMENTARY_MAX,
  resolveLinkedInFormatPlan,
} from './platforms/linkedin.js';
import type { PlatformName, PlatformPostPayload, PostMediaFormat } from './platforms/types.js';

export interface FinalCaptionPreview {
  platform: PlatformName;
  lang?: string;
  /** Primary format the publisher will try first (video falls back to carousel/image at post time) */
  format: PostMediaFormat;
  /** Exact caption text the publisher sends for that primary format */
  caption: string;
  /** Hosted media the platform will fetch for the primary format */
  mediaUrl?: string;
  enabled: boolean;
}

/**
 * Mirrors each publisher's caption shaping (link enforcement, AI voiceover disclosure on video)
 * using the publishers' own helpers, so the approval preview shows the text that will be posted.
 */
export function buildFinalCaptionPreview(
  platform: PlatformName,
  payload: PlatformPostPayload,
  env: NodeJS.ProcessEnv,
  enabled: boolean,
  lang?: string,
): FinalCaptionPreview {
  const base = { platform, enabled, ...(lang ? { lang } : {}) };

  if (platform === 'facebook') {
    const video = selectFacebookVideoAsset(payload);
    const caption = ensureFacebookCaptionHasLink(payload.text, payload.primaryLink);
    return video
      ? { ...base, format: 'video', caption: withVideoDisclosure(caption, env), mediaUrl: video.publicUrl }
      : {
          ...base,
          format: 'image',
          caption,
          mediaUrl: payload.landscapeImageUrl,
        };
  }

  if (platform === 'instagram') {
    const format = resolveInstagramFormatPlan(payload)[0] ?? 'image';
    // Same fitting as the publisher (limits + disclosure always kept on Reels).
    if (format === 'video') {
      return {
        ...base,
        format,
        caption: fitInstagramCaption(payload.text, {
          disclosure: getAiVoiceoverDisclosure(env),
        }).caption,
        mediaUrl: payload.verticalVideo?.publicUrl,
      };
    }
    return {
      ...base,
      format,
      caption: fitInstagramCaption(payload.text).caption,
      mediaUrl: format === 'carousel' ? payload.carouselSlides?.[0]?.publicUrl : payload.portraitImageUrl,
    };
  }

  if (platform === 'linkedin') {
    const format = resolveLinkedInFormatPlan(payload)[0] ?? 'image';
    const commentary = ensureCommentaryHasLink(payload.text, payload.primaryLink);
    if (format === 'video') {
      return {
        ...base,
        format,
        caption: withVideoDisclosure(commentary, env, LINKEDIN_COMMENTARY_MAX),
        mediaUrl: (payload.landscapeVideo ?? payload.verticalVideo)?.publicUrl,
      };
    }
    return {
      ...base,
      format,
      caption: commentary,
      mediaUrl: format === 'carousel' ? payload.carouselSlides?.[0]?.publicUrl : payload.landscapeImageUrl,
    };
  }

  return { ...base, format: 'image', caption: payload.text.trim(), mediaUrl: payload.landscapeImageUrl };
}
