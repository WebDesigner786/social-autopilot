import {
  isPlatformFlagEnabled,
  type PlatformPostPayload,
  type PlatformPublishOptions,
  type PlatformPublishOutcome,
  type PlatformPublisher,
} from './types.js';

export const X_ENV_FLAG = 'ENABLE_X';

export const xPlatform: PlatformPublisher = {
  name: 'x',
  envFlag: X_ENV_FLAG,

  isEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
    return isPlatformFlagEnabled(X_ENV_FLAG, env);
  },

  async publish(
    payload: PlatformPostPayload,
    options: PlatformPublishOptions,
  ): Promise<PlatformPublishOutcome> {
    const env = options.env ?? process.env;
    const log = options.logger ?? console.log;

    if (!this.isEnabled(env)) {
      return { status: 'skipped', reason: `${X_ENV_FLAG} is not enabled` };
    }

    if (!payload.text.trim()) {
      throw new Error('X post text is empty; refusing to publish.');
    }

    const prefix = options.dryRun ? '[DRY_RUN][x]' : '[STUB][x]';
    log(
      `${prefix} Would publish X post for "${payload.fullName}" ` +
        `(${payload.text.length} chars, image=${payload.landscapeImageUrl}):\n${payload.text}`,
    );

    return {
      status: 'ok',
      dryRun: options.dryRun,
      detail: options.dryRun ? 'dry-run' : 'stub logged',
    };
  },
};
