import {
  isPlatformFlagEnabled,
  type PlatformPostPayload,
  type PlatformPublishOptions,
  type PlatformPublishOutcome,
  type PlatformPublisher,
} from './types.js';

export const FACEBOOK_ENV_FLAG = 'ENABLE_FACEBOOK';

export const facebookPlatform: PlatformPublisher = {
  name: 'facebook',
  envFlag: FACEBOOK_ENV_FLAG,

  isEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
    return isPlatformFlagEnabled(FACEBOOK_ENV_FLAG, env);
  },

  async publish(
    payload: PlatformPostPayload,
    options: PlatformPublishOptions,
  ): Promise<PlatformPublishOutcome> {
    const env = options.env ?? process.env;
    const log = options.logger ?? console.log;

    if (!this.isEnabled(env)) {
      return { status: 'skipped', reason: `${FACEBOOK_ENV_FLAG} is not enabled` };
    }

    if (!payload.text.trim()) {
      throw new Error('Facebook post text is empty; refusing to publish.');
    }

    const prefix = options.dryRun ? '[DRY_RUN][facebook]' : '[STUB][facebook]';
    log(
      `${prefix} Would publish Facebook Page post for "${payload.fullName}" ` +
        `(${payload.text.length} chars, image=${payload.landscapeImageUrl}, link=${payload.primaryLink}):\n${payload.text}`,
    );

    return {
      status: 'ok',
      dryRun: options.dryRun,
      detail: options.dryRun ? 'dry-run' : 'stub logged',
    };
  },
};
