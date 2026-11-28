import { facebookPlatform } from './facebook.js';
import { instagramPlatform } from './instagram.js';
import { linkedinPlatform } from './linkedin.js';
import type { PlatformName, PlatformPublisher } from './types.js';
import { xPlatform } from './x.js';

export { facebookPlatform, FACEBOOK_ENV_FLAG } from './facebook.js';
export { instagramPlatform, INSTAGRAM_ENV_FLAG } from './instagram.js';
export { linkedinPlatform, LINKEDIN_ENV_FLAG } from './linkedin.js';
export { xPlatform, X_ENV_FLAG } from './x.js';
export {
  isPlatformFlagEnabled,
  PLATFORM_NAMES,
  type PlatformName,
  type PlatformPostPayload,
  type PlatformPublisher,
  type PlatformPublishOptions,
  type PlatformPublishOutcome,
} from './types.js';

export const ALL_PLATFORMS: readonly PlatformPublisher[] = [
  linkedinPlatform,
  facebookPlatform,
  instagramPlatform,
  xPlatform,
];

export const PLATFORM_MAP: Record<PlatformName, PlatformPublisher> = {
  linkedin: linkedinPlatform,
  facebook: facebookPlatform,
  instagram: instagramPlatform,
  x: xPlatform,
};
