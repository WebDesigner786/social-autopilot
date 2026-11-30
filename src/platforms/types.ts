export const PLATFORM_NAMES = ['linkedin', 'facebook', 'instagram', 'x', 'youtube'] as const;
export type PlatformName = (typeof PLATFORM_NAMES)[number];

export const POST_MEDIA_FORMATS = ['video', 'carousel', 'image'] as const;
export type PostMediaFormat = (typeof POST_MEDIA_FORMATS)[number];

export interface CarouselSlideAsset {
  filePath: string;
  publicUrl: string;
  altText?: string;
}

export interface VideoAssetRef {
  filePath: string;
  publicUrl: string;
  durationSec?: number;
  bytes?: number;
  width?: number;
  height?: number;
}

export interface FormatFallbackEvent {
  platform: PlatformName;
  fromFormat: PostMediaFormat;
  toFormat: PostMediaFormat;
  reason: string;
}

export interface PlatformPostPayload {
  repoId: number;
  repoName: string;
  fullName: string;
  repoUrl: string;
  liveUrl: string | null;
  primaryLink: string;
  text: string;
  hashtags: string[];
  cardTitle: string;
  cardTagline: string;
  portraitImagePath: string;
  portraitImageUrl: string;
  landscapeImagePath: string;
  landscapeImageUrl: string;
  /** Optional distinct cover/thumbnail URL for Reels/video posts where supported */
  coverImageUrl?: string;
  /** Optional preferred format override for multi-format publishers */
  preferredFormat?: PostMediaFormat;
  /** Optional carousel/multi-image slides (2-10 JPEG slides) */
  carouselSlides?: CarouselSlideAsset[];
  /** Optional 9:16 vertical video asset (Instagram Reels / YouTube Shorts) */
  verticalVideo?: VideoAssetRef;
  /** Optional 16:9 landscape video asset (Facebook Page / LinkedIn native video) */
  landscapeVideo?: VideoAssetRef;
  /** Optional callback fired whenever a publisher falls back from video -> carousel/image */
  onFallback?: (event: FormatFallbackEvent) => void | Promise<void>;
}

export interface PlatformPublishOptions {
  dryRun: boolean;
  env?: NodeJS.ProcessEnv;
  logger?: (message: string) => void;
}

export type PlatformPublishOutcome =
  | {
      status: 'ok';
      dryRun: boolean;
      detail: string;
      postUrl?: string;
      /** Format actually published (video | carousel | image) */
      format?: PostMediaFormat;
      /** Set when a higher-priority format (e.g. video) failed and fell back cleanly */
      fallbackFrom?: { format: PostMediaFormat; reason: string };
    }
  | { status: 'skipped'; reason: string };

export interface PlatformPublisher {
  readonly name: PlatformName;
  readonly envFlag: string;
  isEnabled(env?: NodeJS.ProcessEnv): boolean;
  publish(payload: PlatformPostPayload, options: PlatformPublishOptions): Promise<PlatformPublishOutcome>;
}

export function isPlatformFlagEnabled(envFlag: string, env: NodeJS.ProcessEnv = process.env): boolean {
  return env[envFlag]?.trim().toLowerCase() === 'true';
}
