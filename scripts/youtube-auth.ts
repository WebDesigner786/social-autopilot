// One-time YouTube login for social-autopilot (2026-12-10).
//
// The OWNER runs this in his own PowerShell window (never through an AI session):
//   npm run auth:youtube
// 1. It asks for the OAuth Client ID and Client secret of a Google Cloud "Desktop app" client
//    (input is not echoed back).
// 2. It opens Google's consent page; the owner signs in and picks the channel himself.
// 3. It shows which channel was authorised and saves YOUTUBE_CLIENT_ID, YOUTUBE_CLIENT_SECRET and
//    YOUTUBE_REFRESH_TOKEN straight into the repo's GitHub Actions secrets with `gh secret set`
//    (value on stdin). Nothing secret is printed, logged or written to disk.
// Unaudited Google projects can only upload PRIVATE videos (src/platforms/youtube.ts enforces it).
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

export const YOUTUBE_SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  // Read-only: lets the helper show WHICH channel was authorised before anything is saved.
  'https://www.googleapis.com/auth/youtube.readonly',
];
export const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const YOUTUBE_CHANNELS_URL = 'https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true';
export const DEFAULT_REPOSITORY = 'WebDesigner786/social-autopilot';

export function base64Url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function createPkce(): { verifier: string; challenge: string } {
  const verifier = base64Url(randomBytes(48));
  const challenge = base64Url(createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
}

export function buildYouTubeAuthUrl(p: { clientId: string; redirectUri: string; state: string; codeChallenge: string }): string {
  const url = new URL(GOOGLE_AUTH_URL);
  url.searchParams.set('client_id', p.clientId);
  url.searchParams.set('redirect_uri', p.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', YOUTUBE_SCOPES.join(' '));
  url.searchParams.set('access_type', 'offline'); // we need a refresh token
  url.searchParams.set('prompt', 'consent'); // always return a refresh token, and always show the account picker
  url.searchParams.set('include_granted_scopes', 'true');
  url.searchParams.set('state', p.state);
  url.searchParams.set('code_challenge', p.codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  return url.toString();
}

type FetchFn = typeof fetch;

export async function exchangeCodeForTokens(
  p: { code: string; clientId: string; clientSecret: string; redirectUri: string; codeVerifier: string },
  fetchFn: FetchFn = fetch,
): Promise<{ refreshToken: string; accessToken: string }> {
  const res = await fetchFn(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code: p.code,
      client_id: p.clientId,
      client_secret: p.clientSecret,
      redirect_uri: p.redirectUri,
      grant_type: 'authorization_code',
      code_verifier: p.codeVerifier,
    }).toString(),
    signal: AbortSignal.timeout(30_000),
  });
  const body = (await res.json().catch(() => ({}))) as { refresh_token?: string; access_token?: string; error?: string; error_description?: string };
  if (!res.ok || !body.access_token) {
    throw new Error(`Google token exchange failed (HTTP ${res.status}${body.error ? `: ${body.error}` : ''}${body.error_description ? ` - ${body.error_description}` : ''})`);
  }
  if (!body.refresh_token) {
    throw new Error('Google returned no refresh token. Remove the app at https://myaccount.google.com/permissions and run this again.');
  }
  return { refreshToken: body.refresh_token, accessToken: body.access_token };
}

export async function fetchAuthorisedChannel(accessToken: string, fetchFn: FetchFn = fetch): Promise<{ id: string; title: string } | null> {
  const res = await fetchFn(YOUTUBE_CHANNELS_URL, { headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) return null;
  const body = (await res.json().catch(() => ({}))) as { items?: Array<{ id?: string; snippet?: { title?: string } }> };
  const ch = body.items?.[0];
  return ch?.id ? { id: ch.id, title: ch.snippet?.title ?? '(no title)' } : null;
}

export type SecretRunner = (args: string[], stdin: string) => Promise<{ code: number; stderr: string }>;

export const ghSecretRunner: SecretRunner = (args, stdin) =>
  new Promise((resolve) => {
    const child = spawn('gh', args, { stdio: ['pipe', 'ignore', 'pipe'], shell: process.platform === 'win32' });
    let stderr = '';
    child.stderr.on('data', (d) => (stderr += String(d)));
    child.on('close', (code) => resolve({ code: code ?? 1, stderr }));
    child.on('error', (e) => resolve({ code: 1, stderr: e.message }));
    child.stdin.end(stdin);
  });

/** Saves secrets with `gh secret set NAME -R repo` and the value on stdin (never on the command line). */
export async function saveSecrets(repository: string, secrets: Record<string, string>, run: SecretRunner = ghSecretRunner): Promise<string[]> {
  const saved: string[] = [];
  for (const [name, value] of Object.entries(secrets)) {
    if (!/^[A-Z][A-Z0-9_]*$/.test(name)) throw new Error(`Bad secret name ${name}`);
    const r = await run(['secret', 'set', name, '-R', repository], value);
    if (r.code !== 0) throw new Error(`Could not save ${name} (gh exit ${r.code}). Is gh signed in with access to ${repository}?`);
    saved.push(name);
  }
  return saved;
}

/** Starts a one-shot loopback server (random free port) for Google's redirect. */
export async function startCallbackServer(expectedState: string, timeoutMs = 10 * 60_000): Promise<{ redirectUri: string; code: Promise<string> }> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const code = new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => {
      server.close();
      reject(new Error('Timed out after 10 minutes waiting for the Google login.'));
    }, timeoutMs);
    timer.unref();
    server.on('request', (req, res) => {
      const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
      if (url.pathname !== '/') {
        res.writeHead(404).end();
        return;
      }
      const got = url.searchParams.get('code');
      const state = url.searchParams.get('state');
      const err = url.searchParams.get('error');
      const ok = !err && !!got && state === expectedState;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(ok ? '<h2>Done.</h2><p>You can close this tab and go back to PowerShell.</p>' : '<h2>Login failed or was cancelled.</h2><p>Close this tab and run the helper again.</p>');
      clearTimeout(timer);
      server.close();
      if (ok) resolve(got as string);
      else reject(new Error(err ? `Google returned: ${err}` : 'Invalid or missing code/state'));
    });
  });
  return { redirectUri: `http://127.0.0.1:${port}`, code };
}

async function ask(question: string, hidden: boolean): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  if (hidden) {
    const out = rl as unknown as { _writeToOutput?: (s: string) => void };
    let asked = false;
    out._writeToOutput = (s: string) => {
      if (!asked) {
        process.stdout.write(s);
        asked = true;
      }
    };
  }
  const answer = await new Promise<string>((resolve) => rl.question(question, resolve));
  rl.close();
  if (hidden) process.stdout.write('\n');
  return answer.trim();
}

function openBrowser(url: string): void {
  const cmd = process.platform === 'win32' ? 'cmd' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '""', `"${url}"`] : [url];
  spawn(cmd, args, { stdio: 'ignore', detached: true, shell: process.platform === 'win32' }).unref();
}

async function main(): Promise<void> {
  const repository = process.env.GITHUB_REPOSITORY?.trim() || DEFAULT_REPOSITORY;
  console.log('YouTube login for social-autopilot. Nothing secret will be shown or written to disk.\n');
  const clientId = process.env.YOUTUBE_CLIENT_ID?.trim() || (await ask('OAuth Client ID: ', false));
  const clientSecret = process.env.YOUTUBE_CLIENT_SECRET?.trim() || (await ask('OAuth Client secret (hidden): ', true));
  if (!clientId || !clientSecret) throw new Error('Client ID and Client secret are both needed.');

  const state = base64Url(randomBytes(16));
  const pkce = createPkce();
  const { redirectUri, code: codePromise } = await startCallbackServer(state);
  const authUrl = buildYouTubeAuthUrl({ clientId, redirectUri, state, codeChallenge: pkce.challenge });
  console.log('Opening Google in your browser. Sign in, pick the YouTube channel, and allow access.');
  console.log(`If the browser does not open, paste this address into it:\n\n  ${authUrl}\n`);
  openBrowser(authUrl);

  const code = await codePromise;
  const tokens = await exchangeCodeForTokens({ code, clientId, clientSecret, redirectUri, codeVerifier: pkce.verifier });
  const channel = await fetchAuthorisedChannel(tokens.accessToken);
  console.log(channel ? `Authorised channel: "${channel.title}" (${channel.id})` : 'Authorised, but the channel name could not be read (the account may have no channel yet).');
  const confirm = await ask(`Save the YouTube keys to ${repository} GitHub secrets? (yes/no): `, false);
  if (!/^y(es)?$/i.test(confirm)) {
    console.log('Nothing saved.');
    return;
  }
  const saved = await saveSecrets(repository, {
    YOUTUBE_CLIENT_ID: clientId,
    YOUTUBE_CLIENT_SECRET: clientSecret,
    YOUTUBE_REFRESH_TOKEN: tokens.refreshToken,
  });
  console.log(`Saved: ${saved.join(', ')}. Uploads stay PRIVATE until Google audits the app (YOUTUBE_API_AUDITED stays false).`);
  console.log('Turn YouTube on only when ready: repo variable ENABLE_YOUTUBE=true.');
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  main().catch((e: unknown) => {
    console.error(`YouTube login failed: ${e instanceof Error ? e.message : String(e)}`);
    process.exitCode = 1;
  });
}
