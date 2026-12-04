import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { DEFAULT_GITHUB_USERNAME } from './env.js';
import type { FetchLike } from './github.js';

export const DESKTOP_VIEWPORT = { width: 1440, height: 900 } as const;
export const MOBILE_VIEWPORT = { width: 390, height: 844 } as const;

export const DEFAULT_NAVIGATION_TIMEOUT_MS = 15_000;
export const DEFAULT_ROBOTS_TIMEOUT_MS = 4_000;
export const DEFAULT_OVERALL_CAPTURE_TIMEOUT_MS = 30_000;

const USER_AGENT = 'social-autopilot/1.0 (+https://m-abdullah.me)';

export interface HomepageScreenshots {
  desktop: Buffer | null;
  mobile: Buffer | null;
  capturedUrl: string | null;
  skippedReason?: string;
  desktopError?: string;
  mobileError?: string;
}

export interface CaptureScreenshotsOptions {
  /** Repository owner (must match allowedOwner so only owned repos' sites are screenshotted) */
  repoOwner?: string;
  /** Owned GitHub username allowed for screenshotting (defaults to GITHUB_USERNAME / WebDesigner786) */
  allowedOwner?: string;
  navigationTimeoutMs?: number;
  robotsTimeoutMs?: number;
  overallTimeoutMs?: number;
  settleDelayMs?: number;
  fetchFn?: FetchLike;
  /** Optional injectable capture runner for tests */
  captureFn?: (
    url: string,
    opts: { navigationTimeoutMs: number; settleDelayMs: number },
  ) => Promise<{ desktop: Buffer | null; mobile: Buffer | null; desktopError?: string; mobileError?: string }>;
}

const DISALLOWED_SCREENSHOT_HOSTS = new Set([
  'github.com',
  'www.github.com',
  'localhost',
  '127.0.0.1',
  '0.0.0.0',
  '::1',
]);

function isPrivateOrDisallowedHost(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase();
  if (!lower || !lower.includes('.')) {
    return true;
  }
  if (
    DISALLOWED_SCREENSHOT_HOSTS.has(lower) ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal')
  ) {
    return true;
  }
  if (/^(?:10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(lower)) {
    return true;
  }
  return false;
}

/**
 * Validates that a target homepage URL is safe to screenshot AND belongs to a
 * repository owned by the configured user (so we only screenshot projects the user owns).
 */
export function validateOwnedScreenshotTarget(
  homepageUrl: string | null | undefined,
  options: { repoOwner?: string; allowedOwner?: string } = {},
): { ok: true; url: URL } | { ok: false; reason: string } {
  const trimmed = homepageUrl?.trim();
  if (!trimmed) {
    return { ok: false, reason: 'no homepage URL configured' };
  }

  const allowedOwner = (options.allowedOwner?.trim() || DEFAULT_GITHUB_USERNAME).toLowerCase();
  const repoOwner = options.repoOwner?.trim().toLowerCase();
  if (repoOwner && repoOwner !== allowedOwner) {
    return {
      ok: false,
      reason: `repository owner "${options.repoOwner}" does not match owned account "${allowedOwner}"`,
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: `invalid homepage URL "${trimmed}"` };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, reason: `unsupported URL protocol "${parsed.protocol}"` };
  }

  if (isPrivateOrDisallowedHost(parsed.hostname)) {
    return { ok: false, reason: `disallowed or non-public host "${parsed.hostname}"` };
  }

  return { ok: true, url: parsed };
}

interface RobotsGroup {
  agents: string[];
  rules: Array<{ type: 'allow' | 'disallow'; pattern: string }>;
}

function matchRobotsPattern(pathname: string, pattern: string): boolean {
  if (!pattern) return false;
  const endsWithAnchor = pattern.endsWith('$');
  const raw = endsWithAnchor ? pattern.slice(0, -1) : pattern;
  const escaped = raw
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*');
  const regex = new RegExp(`^${escaped}${endsWithAnchor ? '$' : ''}`);
  return regex.test(pathname);
}

/**
 * Parses robots.txt according to RFC 9309 (longest matching Allow/Disallow rule wins)
 * for `social-autopilot` or `*` user-agents.
 */
export function isAllowedByRobotsTxt(
  robotsTxt: string,
  targetPath = '/',
  userAgentToken = 'social-autopilot',
): boolean {
  const groups: RobotsGroup[] = [];
  let currentGroup: RobotsGroup | null = null;
  let seenRuleInGroup = false;

  for (const rawLine of robotsTxt.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;

    const colonIdx = line.indexOf(':');
    if (colonIdx <= 0) continue;

    const directive = line.slice(0, colonIdx).trim().toLowerCase();
    const value = line.slice(colonIdx + 1).trim();

    if (directive === 'user-agent') {
      if (!currentGroup || seenRuleInGroup) {
        currentGroup = { agents: [], rules: [] };
        groups.push(currentGroup);
        seenRuleInGroup = false;
      }
      if (value) {
        currentGroup.agents.push(value.toLowerCase());
      }
    } else if ((directive === 'allow' || directive === 'disallow') && currentGroup) {
      seenRuleInGroup = true;
      currentGroup.rules.push({ type: directive, pattern: value });
    }
  }

  const uaLower = userAgentToken.toLowerCase();
  const specificGroups = groups.filter((g) => g.agents.some((a) => a === uaLower));
  const wildcardGroups = groups.filter((g) => g.agents.includes('*'));
  const activeGroups = specificGroups.length > 0 ? specificGroups : wildcardGroups;

  if (activeGroups.length === 0) {
    return true;
  }

  const normalizedPath = targetPath.startsWith('/') ? targetPath : `/${targetPath}`;
  let bestRule: { type: 'allow' | 'disallow'; length: number } | null = null;

  for (const group of activeGroups) {
    for (const rule of group.rules) {
      // Empty Disallow means allow everything
      if (rule.type === 'disallow' && rule.pattern === '') {
        continue;
      }
      if (matchRobotsPattern(normalizedPath, rule.pattern)) {
        const len = rule.pattern.length;
        if (
          !bestRule ||
          len > bestRule.length ||
          (len === bestRule.length && rule.type === 'allow')
        ) {
          bestRule = { type: rule.type, length: len };
        }
      }
    }
  }

  return bestRule ? bestRule.type === 'allow' : true;
}

export async function checkRobotsTxtAllowed(
  targetUrl: URL,
  options: { fetchFn?: FetchLike; timeoutMs?: number } = {},
): Promise<{ allowed: boolean; reason?: string }> {
  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_ROBOTS_TIMEOUT_MS;
  const robotsUrl = `${targetUrl.origin}/robots.txt`;

  try {
    const response = await fetchFn(robotsUrl, {
      method: 'GET',
      headers: { 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (response.status === 404 || response.status === 410) {
      return { allowed: true };
    }

    if (!response.ok) {
      // Treat 401/403 as disallowed; treat 5xx gracefully as allowed for owned projects
      if (response.status === 401 || response.status === 403) {
        return { allowed: false, reason: `robots.txt returned HTTP ${response.status}` };
      }
      return { allowed: true };
    }

    const contentType = response.headers.get('content-type') ?? '';
    if (contentType && /text\/html/i.test(contentType)) {
      // SPA catch-all returning index.html instead of robots.txt
      return { allowed: true };
    }

    const body = (await response.text()).slice(0, 65_536);
    const allowed = isAllowedByRobotsTxt(body, targetUrl.pathname || '/');
    return allowed
      ? { allowed: true }
      : { allowed: false, reason: `disallowed by ${robotsUrl}` };
  } catch {
    // If robots.txt cannot be reached on an owned deployment, let Playwright attempt the page with its own timeout
    return { allowed: true };
  }
}

async function runPlaywrightCapture(
  url: string,
  options: { navigationTimeoutMs: number; settleDelayMs: number },
): Promise<{
  desktop: Buffer | null;
  mobile: Buffer | null;
  desktopError?: string;
  mobileError?: string;
}> {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
  });

  const captureSingle = async (
    viewport: { width: number; height: number },
    isMobile: boolean,
  ): Promise<{ buffer: Buffer | null; error?: string }> => {
    const context = await browser.newContext({
      viewport,
      deviceScaleFactor: isMobile ? 2 : 1,
      isMobile,
      hasTouch: isMobile,
      userAgent: isMobile
        ? undefined
        : `${USER_AGENT} AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36`,
      ignoreHTTPSErrors: false,
    });

    try {
      const page = await context.newPage();
      page.setDefaultNavigationTimeout(options.navigationTimeoutMs);
      page.setDefaultTimeout(options.navigationTimeoutMs);

      // Prefer networkidle for settled SPAs, fall back gracefully to domcontentloaded on streaming/polling pages
      try {
        await page.goto(url, {
          waitUntil: 'networkidle',
          timeout: options.navigationTimeoutMs,
        });
      } catch {
        await page.goto(url, {
          waitUntil: 'domcontentloaded',
          timeout: Math.max(4_000, Math.floor(options.navigationTimeoutMs * 0.7)),
        });
      }

      if (options.settleDelayMs > 0) {
        await page.waitForTimeout(options.settleDelayMs);
      }

      const raw = await page.screenshot({
        type: 'png',
        fullPage: false,
        animations: 'disabled',
      });
      return { buffer: Buffer.from(raw) };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { buffer: null, error: message.slice(0, 220) };
    } finally {
      await context.close().catch(() => {});
    }
  };

  try {
    const desktopResult = await captureSingle(DESKTOP_VIEWPORT, false);
    const mobileResult = await captureSingle(MOBILE_VIEWPORT, true);
    return {
      desktop: desktopResult.buffer,
      mobile: mobileResult.buffer,
      desktopError: desktopResult.error,
      mobileError: mobileResult.error,
    };
  } finally {
    await browser.close().catch(() => {});
  }
}

/**
 * Captures headless Chromium desktop (1440x900) and mobile (390x844) screenshots
 * of an owned project's live homepage, with robots.txt check, timeouts, and graceful fallback.
 */
export async function captureHomepageScreenshots(
  homepageUrl: string | null | undefined,
  options: CaptureScreenshotsOptions = {},
): Promise<HomepageScreenshots> {
  const validation = validateOwnedScreenshotTarget(homepageUrl, {
    repoOwner: options.repoOwner,
    allowedOwner: options.allowedOwner,
  });

  if (!validation.ok) {
    return {
      desktop: null,
      mobile: null,
      capturedUrl: null,
      skippedReason: validation.reason,
    };
  }

  const targetUrl = validation.url;
  const robots = await checkRobotsTxtAllowed(targetUrl, {
    fetchFn: options.fetchFn,
    timeoutMs: options.robotsTimeoutMs ?? DEFAULT_ROBOTS_TIMEOUT_MS,
  });

  if (!robots.allowed) {
    return {
      desktop: null,
      mobile: null,
      capturedUrl: null,
      skippedReason: robots.reason ?? 'disallowed by robots.txt',
    };
  }

  const navigationTimeoutMs = options.navigationTimeoutMs ?? DEFAULT_NAVIGATION_TIMEOUT_MS;
  const overallTimeoutMs = options.overallTimeoutMs ?? DEFAULT_OVERALL_CAPTURE_TIMEOUT_MS;
  const settleDelayMs = options.settleDelayMs ?? 700;
  const runner = options.captureFn ?? runPlaywrightCapture;

  try {
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    const result = await Promise.race([
      runner(targetUrl.toString(), { navigationTimeoutMs, settleDelayMs }),
      new Promise<never>((_, reject) => {
        timeoutHandle = setTimeout(() => {
          reject(new Error(`Screenshot capture timed out after ${overallTimeoutMs}ms`));
        }, overallTimeoutMs);
      }),
    ]).finally(() => {
      if (timeoutHandle) clearTimeout(timeoutHandle);
    });

    return {
      desktop: result.desktop,
      mobile: result.mobile,
      capturedUrl: result.desktop || result.mobile ? targetUrl.toString() : null,
      desktopError: result.desktopError,
      mobileError: result.mobileError,
      skippedReason:
        !result.desktop && !result.mobile
          ? result.desktopError || result.mobileError || 'screenshot capture failed'
          : undefined,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      desktop: null,
      mobile: null,
      capturedUrl: null,
      skippedReason: `Playwright fallback: ${message.slice(0, 220)}`,
    };
  }
}

const DEFAULT_AVATAR_CANDIDATES = [
  'brand/avatar.png',
  'brand/avatar.jpg',
  'brand/avatar.jpeg',
  'brand/avatar.webp',
] as const;

export interface BrandAvatarResolution {
  bytes: Buffer | null;
  source: 'local-file' | 'github-avatar' | 'monogram-fallback';
  /** Resolved local path or GitHub avatar URL when loaded */
  detail?: string;
  /** Clear explanation when falling back to monogram initials */
  reason?: string;
}

/**
 * Loads the personal brand avatar from a local file (`BRAND_AVATAR_PATH` or `brand/avatar.{png,jpg,jpeg,webp}`),
 * or fetches the GitHub profile avatar when `allowNetwork` is true, returning exact provenance and
 * a clear fallback reason whenever it falls back to monogram initials.
 */
export async function loadBrandAvatarWithSource(options: {
  avatarPath?: string;
  githubUsername?: string;
  allowNetwork?: boolean;
  fetchFn?: FetchLike;
} = {}): Promise<BrandAvatarResolution> {
  const candidates = options.avatarPath
    ? [options.avatarPath, ...DEFAULT_AVATAR_CANDIDATES]
    : [...DEFAULT_AVATAR_CANDIDATES];

  for (const candidate of candidates) {
    try {
      const resolved = path.resolve(candidate);
      const bytes = await readFile(resolved);
      if (bytes.byteLength > 0) {
        return { bytes, source: 'local-file', detail: resolved };
      }
    } catch {
      // Try next candidate
    }
  }

  let networkFailureReason: string | undefined;
  if (options.allowNetwork) {
    const username = options.githubUsername?.trim() || DEFAULT_GITHUB_USERNAME;
    const url = `https://avatars.githubusercontent.com/${encodeURIComponent(username)}?s=160`;
    const fetchFn = options.fetchFn ?? fetch;
    try {
      const response = await fetchFn(url, {
        headers: { 'User-Agent': USER_AGENT },
        signal: AbortSignal.timeout(5_000),
      });
      if (response.ok) {
        const bytes = Buffer.from(await response.arrayBuffer());
        if (bytes.byteLength > 0) {
          return { bytes, source: 'github-avatar', detail: url };
        }
        networkFailureReason = `GitHub avatar fetch (${url}) returned empty body`;
      } else {
        networkFailureReason = `GitHub avatar fetch (${url}) returned HTTP ${response.status}`;
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      networkFailureReason = `GitHub avatar fetch (${url}) failed (${msg.slice(0, 140)})`;
    }
  }

  const localHint = options.avatarPath
    ? `BRAND_AVATAR_PATH="${options.avatarPath}" and default brand/avatar.* not found`
    : 'BRAND_AVATAR_PATH unset and no brand/avatar.{png,jpg,jpeg,webp} found';
  const reason = options.allowNetwork
    ? `${localHint}; ${networkFailureReason ?? 'GitHub avatar unavailable'}`
    : `${localHint}; GitHub avatar fetch disabled (allowNetwork=false)`;

  return { bytes: null, source: 'monogram-fallback', reason };
}

/**
 * Loads the personal brand avatar from a local file (if present) or optionally
 * fetches the GitHub profile avatar for the brand owner. Returns null cleanly on miss.
 */
export async function loadBrandAvatar(options: {
  avatarPath?: string;
  githubUsername?: string;
  allowNetwork?: boolean;
  fetchFn?: FetchLike;
} = {}): Promise<Buffer | null> {
  const res = await loadBrandAvatarWithSource(options);
  return res.bytes;
}
