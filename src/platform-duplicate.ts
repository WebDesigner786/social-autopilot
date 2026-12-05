/**
 * Platform-side duplicate guard (2026-12-06): a backstop that does not depend on our own state.
 *
 * Before a LIVE Facebook or Instagram publish, read the account's recent posts (Graph API, with the
 * permissions the token already has: pages_read_engagement, instagram_basic) and, if one of them
 * already carries this caption, do not publish again: report the existing post as the result so
 * it is recorded as "ok". This catches the case where a post went out but its record was lost
 * (failed state push, crashed job) and the item is retried.
 *
 * LinkedIn: our token has w_member_social only; reading own posts needs r_member_social, which
 * LinkedIn does not grant to this app. LinkedIn relies on the state-push retry/merge and the
 * `state-push-failed` publishing lock instead (src/state-commit.ts). X and YouTube are disabled.
 *
 * Fails open (publishes) when the check cannot run: the state-push lock is the primary protection.
 */
import { getMetaGraphVersion } from './platforms/meta-shared.js';
import type { PlatformName, PlatformPublisher, PlatformPublishOutcome } from './platforms/types.js';

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export const PLATFORM_DUPLICATE_LOOKBACK_DAYS = 14;
const MIN_KEY_CHARS = 40;
const KEY_CHARS = 120;

export function normalizeCaptionForMatch(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/#[\p{L}\p{N}_]+/gu, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

export interface PlatformDuplicateResult {
  duplicate: boolean;
  postUrl?: string;
  reason: string;
}

interface RecentPost {
  text: string;
  createdMs: number;
  url?: string;
}

async function getJson(fetchFn: FetchLike, url: string, token: string): Promise<{ data?: Array<Record<string, unknown>> }> {
  const res = await fetchFn(url, { method: 'GET', headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as { data?: Array<Record<string, unknown>> };
}

async function fetchRecentPosts(
  platform: 'facebook' | 'instagram',
  env: NodeJS.ProcessEnv,
  fetchFn: FetchLike,
): Promise<RecentPost[]> {
  const token = env.META_PAGE_TOKEN!.trim();
  const v = getMetaGraphVersion(env);
  const str = (x: unknown) => (typeof x === 'string' ? x : '');
  if (platform === 'instagram') {
    const id = encodeURIComponent(env.META_IG_USER_ID!.trim());
    const body = await getJson(fetchFn, `https://graph.facebook.com/${v}/${id}/media?fields=caption,timestamp,permalink&limit=25`, token);
    return (body.data ?? []).map((p) => ({ text: str(p.caption), createdMs: Date.parse(str(p.timestamp)), url: str(p.permalink) || undefined }));
  }
  const id = encodeURIComponent(env.META_PAGE_ID!.trim());
  const [posts, videos] = await Promise.all([
    getJson(fetchFn, `https://graph.facebook.com/${v}/${id}/posts?fields=message,created_time,permalink_url&limit=25`, token),
    getJson(fetchFn, `https://graph.facebook.com/${v}/${id}/videos?fields=description,created_time,permalink_url&limit=25`, token),
  ]);
  return [
    ...(posts.data ?? []).map((p) => ({ text: str(p.message), createdMs: Date.parse(str(p.created_time)), url: str(p.permalink_url) || undefined })),
    ...(videos.data ?? []).map((p) => ({ text: str(p.description), createdMs: Date.parse(str(p.created_time)), url: str(p.permalink_url) || undefined })),
  ];
}

export function isPlatformDuplicateCheckSupported(platform: PlatformName, env: NodeJS.ProcessEnv): boolean {
  if (!env.META_PAGE_TOKEN?.trim()) return false;
  if (platform === 'facebook') return Boolean(env.META_PAGE_ID?.trim());
  if (platform === 'instagram') return Boolean(env.META_IG_USER_ID?.trim());
  return false;
}

export async function findRecentPlatformDuplicate(options: {
  platform: PlatformName;
  caption: string;
  env: NodeJS.ProcessEnv;
  fetchFn?: FetchLike;
  nowMs?: number;
  lookbackDays?: number;
}): Promise<PlatformDuplicateResult> {
  const { platform, env } = options;
  if (platform !== 'facebook' && platform !== 'instagram') {
    return { duplicate: false, reason: `${platform}: no read access to own posts; protected by the state-push lock` };
  }
  if (!isPlatformDuplicateCheckSupported(platform, env)) {
    return { duplicate: false, reason: `${platform}: duplicate check skipped (Meta IDs/token not configured)` };
  }
  const key = normalizeCaptionForMatch(options.caption).slice(0, KEY_CHARS);
  if (key.length < MIN_KEY_CHARS) {
    return { duplicate: false, reason: `${platform}: caption too short to match reliably` };
  }
  const nowMs = options.nowMs ?? Date.now();
  const sinceMs = nowMs - (options.lookbackDays ?? PLATFORM_DUPLICATE_LOOKBACK_DAYS) * 86_400_000;
  let recent: RecentPost[];
  try {
    recent = await fetchRecentPosts(platform, env, options.fetchFn ?? fetch);
  } catch (error) {
    return {
      duplicate: false,
      reason: `${platform}: could not read recent posts (${error instanceof Error ? error.message : String(error)}); publishing (state-push lock still applies)`,
    };
  }
  const hit = recent.find(
    (p) => (!Number.isFinite(p.createdMs) || p.createdMs >= sinceMs) && normalizeCaptionForMatch(p.text).includes(key),
  );
  return hit
    ? { duplicate: true, postUrl: hit.url, reason: `${platform}: a post with this caption already exists${hit.url ? ` (${hit.url})` : ''}` }
    : { duplicate: false, reason: `${platform}: no recent post with this caption (${recent.length} checked)` };
}

/**
 * Wraps a publisher: in live mode, a Facebook/Instagram post whose caption is already on the
 * account is not published again; the existing post is returned as the outcome (recorded "ok").
 */
export function withPlatformDuplicateGuard(
  publisher: PlatformPublisher,
  options: { fetchFn?: FetchLike; onDuplicate?: (r: PlatformDuplicateResult) => Promise<void> | void } = {},
): PlatformPublisher {
  if (publisher.name !== 'facebook' && publisher.name !== 'instagram') return publisher;
  return {
    name: publisher.name,
    envFlag: publisher.envFlag,
    isEnabled: (env) => publisher.isEnabled(env),
    async publish(payload, publishOptions): Promise<PlatformPublishOutcome> {
      const env = publishOptions.env ?? process.env;
      if (!publishOptions.dryRun) {
        const check = await findRecentPlatformDuplicate({
          platform: publisher.name,
          caption: payload.text,
          env,
          fetchFn: options.fetchFn,
        });
        publishOptions.logger?.(`[duplicate-guard] ${check.reason}`);
        if (check.duplicate) {
          await options.onDuplicate?.(check);
          return {
            status: 'ok',
            dryRun: false,
            detail: `not published again: ${check.reason} (duplicate prevented)`,
            postUrl: check.postUrl,
            format: payload.preferredFormat,
          };
        }
      }
      return publisher.publish(payload, publishOptions);
    },
  };
}
