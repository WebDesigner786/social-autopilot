import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadDotEnv } from '../src/env.js';
import type { FetchLike } from '../src/github.js';
import { redactText } from '../src/redact.js';

export const LINKEDIN_AUTH_ENDPOINT = 'https://www.linkedin.com/oauth/v2/authorization';
export const LINKEDIN_TOKEN_ENDPOINT = 'https://www.linkedin.com/oauth/v2/accessToken';
export const LINKEDIN_USERINFO_ENDPOINT = 'https://api.linkedin.com/v2/userinfo';
export const DEFAULT_LINKEDIN_REDIRECT_URI = 'http://localhost:3000/callback';
export const LINKEDIN_OAUTH_SCOPES = ['openid', 'profile', 'w_member_social'] as const;

export interface LinkedInTokenResponse {
  access_token: string;
  expires_in: number;
  scope?: string;
}

export interface LinkedInUserInfo {
  sub: string;
  name?: string;
  given_name?: string;
  family_name?: string;
}

export function buildLinkedInAuthUrl(params: {
  clientId: string;
  redirectUri: string;
  state: string;
}): string {
  const url = new URL(LINKEDIN_AUTH_ENDPOINT);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', params.clientId);
  url.searchParams.set('redirect_uri', params.redirectUri);
  url.searchParams.set('state', params.state);
  url.searchParams.set('scope', LINKEDIN_OAUTH_SCOPES.join(' '));
  return url.toString();
}

export function computeExpiryIso(expiresInSeconds: number, nowMs = Date.now()): string {
  return new Date(nowMs + expiresInSeconds * 1000).toISOString();
}

export function formatPersonUrn(sub: string): string {
  const trimmed = sub.trim();
  if (!trimmed) {
    throw new Error('LinkedIn userinfo response did not include a valid "sub" member ID.');
  }
  return trimmed.startsWith('urn:li:person:') ? trimmed : `urn:li:person:${trimmed}`;
}

export async function exchangeCodeForToken(params: {
  code: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  fetchFn?: FetchLike;
}): Promise<LinkedInTokenResponse> {
  const fetchFn = params.fetchFn ?? fetch;
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code: params.code,
    redirect_uri: params.redirectUri,
    client_id: params.clientId,
    client_secret: params.clientSecret,
  });

  const response = await fetchFn(LINKEDIN_TOKEN_ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: body.toString(),
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    const safeErr = redactText(errText.slice(0, 200), process.env, [params.clientSecret, params.code]);
    throw new Error(
      `LinkedIn token exchange failed with HTTP ${response.status}${safeErr ? `: ${safeErr}` : ''}`,
    );
  }

  const data = (await response.json()) as Partial<LinkedInTokenResponse>;
  if (!data.access_token || typeof data.expires_in !== 'number') {
    throw new Error('LinkedIn token exchange response was missing access_token or expires_in.');
  }

  return {
    access_token: data.access_token,
    expires_in: data.expires_in,
    scope: data.scope,
  };
}

export async function fetchLinkedInUserInfo(
  accessToken: string,
  fetchFn: FetchLike = fetch,
): Promise<LinkedInUserInfo> {
  const response = await fetchFn(LINKEDIN_USERINFO_ENDPOINT, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    const safeErr = redactText(errText.slice(0, 200), process.env, [accessToken]);
    throw new Error(
      `LinkedIn /v2/userinfo lookup failed with HTTP ${response.status}${safeErr ? `: ${safeErr}` : ''}`,
    );
  }

  const info = (await response.json()) as Partial<LinkedInUserInfo>;
  if (!info.sub || typeof info.sub !== 'string') {
    throw new Error(
      'LinkedIn /v2/userinfo did not return a "sub" field. Ensure "Sign In with LinkedIn using OpenID Connect" is enabled on your app.',
    );
  }

  return {
    sub: info.sub,
    name: info.name,
    given_name: info.given_name,
    family_name: info.family_name,
  };
}

export interface BrowserOpenCommand {
  command: string;
  args: string[];
}

export function buildBrowserOpenCommand(
  url: string,
  platform: NodeJS.Platform = process.platform,
): BrowserOpenCommand {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`Refusing to open invalid URL "${url}".`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Refusing to open URL with unsupported protocol "${parsed.protocol}".`);
  }

  if (platform === 'win32') {
    return {
      command: 'rundll32',
      args: ['url.dll,FileProtocolHandler', url],
    };
  }
  if (platform === 'darwin') {
    return {
      command: 'open',
      args: [url],
    };
  }
  return {
    command: 'xdg-open',
    args: [url],
  };
}

export function openBrowser(url: string, platform: NodeJS.Platform = process.platform): void {
  const { command, args } = buildBrowserOpenCommand(url, platform);
  const child = spawn(command, args, {
    detached: true,
    stdio: 'ignore',
    shell: false,
    windowsHide: true,
  });
  child.on('error', () => {
    // Fallback URL is already printed to the terminal.
  });
  child.unref();
}

function waitForOAuthCallback(redirectUri: string, expectedState: string): Promise<string> {
  const parsed = new URL(redirectUri);
  const port = Number(parsed.port || 3000);
  const host = parsed.hostname || 'localhost';
  const callbackPath = parsed.pathname || '/callback';

  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      if (!req.url) {
        res.writeHead(400, { 'Content-Type': 'text/plain' });
        res.end('Bad request');
        return;
      }

      const incomingUrl = new URL(req.url, `http://${host}:${port}`);
      if (incomingUrl.pathname !== callbackPath) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('Not found');
        return;
      }

      const error = incomingUrl.searchParams.get('error');
      const errorDescription = incomingUrl.searchParams.get('error_description');
      if (error) {
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(
          `<h1>LinkedIn Authorization Failed</h1><p>${error}: ${errorDescription ?? ''}</p><p>You can close this tab.</p>`,
        );
        server.close();
        reject(new Error(`LinkedIn OAuth error "${error}": ${errorDescription ?? 'user denied or misconfigured app'}`));
        return;
      }

      const state = incomingUrl.searchParams.get('state');
      const code = incomingUrl.searchParams.get('code');

      if (!state || state !== expectedState) {
        res.writeHead(400, { 'Content-Type': 'text/plain' });
        res.end('Invalid OAuth state parameter.');
        server.close();
        reject(new Error('OAuth state mismatch; aborting token exchange for safety.'));
        return;
      }

      if (!code) {
        res.writeHead(400, { 'Content-Type': 'text/plain' });
        res.end('Missing authorization code.');
        server.close();
        reject(new Error('Callback did not include an authorization code.'));
        return;
      }

      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(
        '<h1>LinkedIn Connected</h1><p>Authorization code received. You can close this tab and return to your terminal.</p>',
      );
      server.close();
      resolve(code);
    });

    server.on('error', (err) => {
      reject(new Error(`Could not start local callback server on ${host}:${port}: ${err.message}`));
    });

    server.listen(port, host);
  });
}

async function main(): Promise<void> {
  if (process.env.CI?.trim().toLowerCase() === 'true') {
    throw new Error('scripts/linkedin-auth.ts is a local interactive helper and must never run in CI.');
  }
  loadDotEnv();

  const clientId = process.env.LINKEDIN_CLIENT_ID?.trim();
  const clientSecret = process.env.LINKEDIN_CLIENT_SECRET?.trim();
  const redirectUri = process.env.LINKEDIN_REDIRECT_URI?.trim() || DEFAULT_LINKEDIN_REDIRECT_URI;

  if (!clientId || !clientSecret) {
    throw new Error(
      'Missing LINKEDIN_CLIENT_ID or LINKEDIN_CLIENT_SECRET. ' +
        'Add both to your local .env file from the LinkedIn Developer Portal, then re-run "npm run auth:linkedin".',
    );
  }

  const state = randomBytes(24).toString('hex');
  const authUrl = buildLinkedInAuthUrl({ clientId, redirectUri, state });

  console.log(`Listening for LinkedIn OAuth callback on ${redirectUri} ...`);
  console.log('Opening your browser for LinkedIn authorization. If it does not open, visit:\n');
  console.log(`  ${authUrl}\n`);

  const codePromise = waitForOAuthCallback(redirectUri, state);
  openBrowser(authUrl);

  const code = await codePromise;
  console.log('Authorization code received. Exchanging for access token...');

  const tokenData = await exchangeCodeForToken({
    code,
    clientId,
    clientSecret,
    redirectUri,
  });

  const expiresAt = computeExpiryIso(tokenData.expires_in);
  const daysValid = Math.round(tokenData.expires_in / (24 * 60 * 60));

  const userInfo = await fetchLinkedInUserInfo(tokenData.access_token);
  const personUrn = formatPersonUrn(userInfo.sub);

  console.log('\n=== LinkedIn OAuth Success ===');
  if (userInfo.name) {
    console.log(`Account:     ${userInfo.name}`);
  }
  console.log(`Person URN:  ${personUrn}`);
  console.log(`Expires At:  ${expiresAt} (~${daysValid} days)`);
  console.log(`AccessToken: ${tokenData.access_token}`);
  console.log('\nSet these GitHub Actions repository secrets (Settings -> Secrets and variables -> Actions):');
  console.log(`  1. LINKEDIN_ACCESS_TOKEN  = ${tokenData.access_token}`);
  console.log(`  2. LINKEDIN_PERSON_URN    = ${personUrn}`);
  console.log(`  3. LINKEDIN_TOKEN_EXPIRES = ${expiresAt}  (used by the daily expiry alert workflow)`);
  console.log('\nReminder: never commit these values to git.');
}

function isDirectCliRun(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return path.resolve(entry) === path.resolve(fileURLToPath(import.meta.url));
}

if (isDirectCliRun()) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`LinkedIn OAuth helper failed: ${message}`);
    process.exitCode = 1;
  });
}
