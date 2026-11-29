export const PLATFORM_NAMES = ['linkedin', 'facebook', 'instagram', 'x'] as const;
export type PlatformName = (typeof PLATFORM_NAMES)[number];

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
}

export interface PlatformPublishOptions {
  dryRun: boolean;
  env?: NodeJS.ProcessEnv;
  logger?: (message: string) => void;
}

export type PlatformPublishOutcome =
  | { status: 'ok'; dryRun: boolean; detail: string; postUrl?: string }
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
