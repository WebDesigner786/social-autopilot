import {
  isPlatformFlagEnabled,
  type PlatformPostPayload,
  type PlatformPublishOptions,
  type PlatformPublishOutcome,
  type PlatformPublisher,
} from './types.js';

export const INSTAGRAM_ENV_FLAG = 'ENABLE_INSTAGRAM';

export const instagramPlatform: PlatformPublisher = {
  name: 'instagram',
  envFlag: INSTAGRAM_ENV_FLAG,

  isEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
    return isPlatformFlagEnabled(INSTAGRAM_ENV_FLAG, env);
  },

  async publish(
    payload: PlatformPostPayload,
    options: PlatformPublishOptions,
  ): Promise<PlatformPublishOutcome> {
    const env = options.env ?? process.env;
    const log = options.logger ?? console.log;

    if (!this.isEnabled(env)) {
      return { status: 'skipped', reason: `${INSTAGRAM_ENV_FLAG} is not enabled` };
    }

    if (!payload.text.trim()) {
      throw new Error('Instagram caption is empty; refusing to publish.');
    }
    if (!payload.portraitImageUrl.endsWith('.jpg') && !payload.portraitImageUrl.endsWith('.jpeg')) {
      throw new Error(
        `Instagram requires a JPEG image URL, got "${payload.portraitImageUrl}".`,
      );
    }

    const prefix = options.dryRun ? '[DRY_RUN][instagram]' : '[STUB][instagram]';
    log(
      `${prefix} Would publish Instagram post for "${payload.fullName}" ` +
        `(${payload.text.length} chars, image=${payload.portraitImageUrl}):\n${payload.text}`,
    );

    return {
      status: 'ok',
      dryRun: options.dryRun,
      detail: options.dryRun ? 'dry-run' : 'stub logged',
    };
  },
};
