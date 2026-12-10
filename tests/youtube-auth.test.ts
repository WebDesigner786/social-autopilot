import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  base64Url,
  buildYouTubeAuthUrl,
  createPkce,
  exchangeCodeForTokens,
  fetchAuthorisedChannel,
  saveSecrets,
  startCallbackServer,
  YOUTUBE_SCOPES,
} from '../scripts/youtube-auth.js';

describe('YouTube auth URL', () => {
  const url = new URL(buildYouTubeAuthUrl({ clientId: 'cid', redirectUri: 'http://127.0.0.1:5555', state: 'st', codeChallenge: 'ch' }));
  it('asks only for upload + read-only scopes, offline access, consent and PKCE S256', () => {
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(url.searchParams.get('scope')?.split(' ')).toEqual(YOUTUBE_SCOPES);
    expect(YOUTUBE_SCOPES.join(' ')).not.toMatch(/youtube(\s|$)|force-ssl|youtubepartner/);
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('prompt')).toBe('consent');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('state')).toBe('st');
    expect(url.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:5555');
  });
  it('PKCE challenge is the S256 of the verifier', () => {
    const p = createPkce();
    expect(p.challenge).toBe(base64Url(createHash('sha256').update(p.verifier).digest()));
    expect(p.verifier.length).toBeGreaterThanOrEqual(43);
  });
});

describe('token exchange', () => {
  const args = { code: 'c', clientId: 'id', clientSecret: 'sec', redirectUri: 'http://127.0.0.1:1', codeVerifier: 'v' };
  it('returns the refresh token and sends the verifier', async () => {
    let sent = '';
    const fetchFn = (async (_u: string, init?: RequestInit) => {
      sent = String(init?.body);
      return new Response(JSON.stringify({ access_token: 'at', refresh_token: 'rt' }), { status: 200 });
    }) as typeof fetch;
    await expect(exchangeCodeForTokens(args, fetchFn)).resolves.toEqual({ refreshToken: 'rt', accessToken: 'at' });
    expect(new URLSearchParams(sent).get('code_verifier')).toBe('v');
    expect(new URLSearchParams(sent).get('grant_type')).toBe('authorization_code');
  });
  it('explains a missing refresh token', async () => {
    const fetchFn = (async () => new Response(JSON.stringify({ access_token: 'at' }), { status: 200 })) as unknown as typeof fetch;
    await expect(exchangeCodeForTokens(args, fetchFn)).rejects.toThrow('no refresh token');
  });
  it('reports Google errors without echoing secrets', async () => {
    const fetchFn = (async () => new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 })) as unknown as typeof fetch;
    const err = await exchangeCodeForTokens(args, fetchFn).catch((e: Error) => e);
    expect(String(err)).toContain('invalid_grant');
    expect(String(err)).not.toContain('sec');
  });
});

describe('channel check', () => {
  it('reads the authorised channel name', async () => {
    const fetchFn = (async () => new Response(JSON.stringify({ items: [{ id: 'UC1', snippet: { title: 'Abdullah' } }] }), { status: 200 })) as unknown as typeof fetch;
    await expect(fetchAuthorisedChannel('at', fetchFn)).resolves.toEqual({ id: 'UC1', title: 'Abdullah' });
  });
  it('returns null when the account has no channel', async () => {
    const fetchFn = (async () => new Response(JSON.stringify({ items: [] }), { status: 200 })) as unknown as typeof fetch;
    await expect(fetchAuthorisedChannel('at', fetchFn)).resolves.toBeNull();
  });
});

describe('saving secrets', () => {
  it('passes each value on stdin, never in the arguments', async () => {
    const calls: Array<{ args: string[]; stdin: string }> = [];
    const saved = await saveSecrets('o/r', { YOUTUBE_CLIENT_ID: 'id-value', YOUTUBE_REFRESH_TOKEN: 'rt-value' }, async (args, stdin) => {
      calls.push({ args, stdin });
      return { code: 0, stderr: '' };
    });
    expect(saved).toEqual(['YOUTUBE_CLIENT_ID', 'YOUTUBE_REFRESH_TOKEN']);
    expect(calls[0]?.args).toEqual(['secret', 'set', 'YOUTUBE_CLIENT_ID', '-R', 'o/r']);
    for (const c of calls) expect(c.args.join(' ')).not.toMatch(/value/);
    expect(calls.map((c) => c.stdin)).toEqual(['id-value', 'rt-value']);
  });
  it('stops on a failed save and rejects odd names', async () => {
    await expect(saveSecrets('o/r', { YOUTUBE_CLIENT_ID: 'x' }, async () => ({ code: 1, stderr: 'no' }))).rejects.toThrow('Could not save');
    await expect(saveSecrets('o/r', { 'bad name': 'x' }, async () => ({ code: 0, stderr: '' }))).rejects.toThrow('Bad secret name');
  });
});

describe('loopback callback server', () => {
  it('accepts only the matching state', async () => {
    const ok = await startCallbackServer('good');
    await fetch(`${ok.redirectUri}/?code=abc&state=good`);
    await expect(ok.code).resolves.toBe('abc');

    const bad = await startCallbackServer('good');
    const rejected = bad.code.catch((e: Error) => e.message);
    await fetch(`${bad.redirectUri}/?code=abc&state=evil`);
    await expect(rejected).resolves.toContain('Invalid');
  });
});

describe('the helper never prints or stores secrets', () => {
  const src = readFileSync('scripts/youtube-auth.ts', 'utf8');
  it('has no console output of secret variables and no file writes', () => {
    expect(src).not.toMatch(/console\.\w+\([^)]*(clientSecret|refreshToken|accessToken|tokens\.)/);
    expect(src).not.toMatch(/writeFile|appendFile/);
  });
});
