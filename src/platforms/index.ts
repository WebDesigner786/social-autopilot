import { facebookPlatform } from './facebook.js';
import { instagramPlatform } from './instagram.js';
import { linkedinPlatform } from './linkedin.js';
import type { PlatformName, PlatformPublisher } from './types.js';
import { xPlatform } from './x.js';
import { youtubePlatform } from './youtube.js';

export { facebookPlatform, FACEBOOK_ENV_FLAG } from './facebook.js';
export { instagramPlatform, INSTAGRAM_ENV_FLAG } from './instagram.js';
export { linkedinPlatform, LINKEDIN_ENV_FLAG } from './linkedin.js';
export { xPlatform, X_ENV_FLAG } from './x.js';
export {
  youtubePlatform,
  YOUTUBE_ENV_FLAG,
  YOUTUBE_UNAUDITED_PRIVATE_NOTE,
} from './youtube.js';
export {
  isPlatformFlagEnabled,
  PLATFORM_NAMES,
  POST_MEDIA_FORMATS,
  type CarouselSlideAsset,
  type FormatFallbackEvent,
  type PlatformName,
  type PlatformPostPayload,
  type PlatformPublisher,
  type PlatformPublishOptions,
  type PlatformPublishOutcome,
  type PostMediaFormat,
  type VideoAssetRef,
} from './types.js';

export const ALL_PLATFORMS: readonly PlatformPublisher[] = [
  linkedinPlatform,
  facebookPlatform,
  instagramPlatform,
  xPlatform,
  youtubePlatform,
];

export const PLATFORM_MAP: Record<PlatformName, PlatformPublisher> = {
  linkedin: linkedinPlatform,
  facebook: facebookPlatform,
  instagram: instagramPlatform,
  x: xPlatform,
  youtube: youtubePlatform,
};
