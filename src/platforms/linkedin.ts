import {
  isPlatformFlagEnabled,
  type PlatformPostPayload,
  type PlatformPublishOptions,
  type PlatformPublishOutcome,
  type PlatformPublisher,
} from './types.js';

export const LINKEDIN_ENV_FLAG = 'ENABLE_LINKEDIN';

export const linkedinPlatform: PlatformPublisher = {
  name: 'linkedin',
  envFlag: LINKEDIN_ENV_FLAG,

  isEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
    return isPlatformFlagEnabled(LINKEDIN_ENV_FLAG, env);
  },

  async publish(
    payload: PlatformPostPayload,
    options: PlatformPublishOptions,
  ): Promise<PlatformPublishOutcome> {
    const env = options.env ?? process.env;
    const log = options.logger ?? console.log;

    if (!this.isEnabled(env)) {
      return { status: 'skipped', reason: `${LINKEDIN_ENV_FLAG} is not enabled` };
    }

    if (!payload.text.trim()) {
      throw new Error('LinkedIn post text is empty; refusing to publish.');
    }

    const prefix = options.dryRun ? '[DRY_RUN][linkedin]' : '[STUB][linkedin]';
    log(
      `${prefix} Would publish LinkedIn post for "${payload.fullName}" ` +
        `(${payload.text.length} chars, image=${payload.landscapeImageUrl}, link=${payload.primaryLink}):\n${payload.text}`,
    );

    return {
      status: 'ok',
      dryRun: options.dryRun,
      detail: options.dryRun ? 'dry-run' : 'stub logged',
    };
  },
};
