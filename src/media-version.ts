import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Content-addressed hosting for rendered media.
 *
 * Problem this solves: media used to be hosted at fixed paths (`media/<repo>/<lang>/vertical.mp4`,
 * `cards/<repo>/portrait.jpg`). A link could then show an OLD file that was published earlier, and
 * the GitHub Pages CDN (max-age=600) could keep serving an old copy after a new push.
 *
 * Now every hosted video/image is published as `<stem>.<sha256[0:12]><ext>` (e.g. `vertical.3f9a0c1d2e4b.mp4`).
 * Prepare computes the same name from the same local bytes, so the URL in drafts.json can only ever
 * resolve to exactly the file rendered in that run: before it is published it is a 404, never a stale file.
 */
export const CONTENT_ADDRESSED_EXTENSIONS: ReadonlySet<string> = new Set(['.mp4', '.jpg', '.jpeg', '.png', '.webp']);

export const CONTENT_HASH_LENGTH = 12;

/**
 * Marker used instead of a hash when the file was not rendered in this run (dry runs render nothing).
 * `vertical.placeholder-not-rendered.mp4` never exists on gh-pages, so such a link can never open an older file.
 */
export const NOT_RENDERED_MARKER = 'placeholder-not-rendered';

const CONTENT_ADDRESS_RE = /\.([0-9a-f]{12})\.(?:mp4|jpe?g|png|webp)$/i;

export function sha256Hex(data: Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

export async function sha256File(filePath: string): Promise<string> {
  return sha256Hex(await readFile(filePath));
}

export function isContentAddressable(fileName: string): boolean {
  return CONTENT_ADDRESSED_EXTENSIONS.has(path.extname(fileName).toLowerCase());
}

/** `vertical.mp4` + sha -> `vertical.<sha12>.mp4`; non-media files keep their name. Idempotent. */
export function contentAddressedFileName(fileName: string, sha256: string): string {
  if (!isContentAddressable(fileName) || CONTENT_ADDRESS_RE.test(fileName)) return fileName;
  const ext = path.extname(fileName);
  return `${fileName.slice(0, -ext.length)}.${sha256.slice(0, CONTENT_HASH_LENGTH).toLowerCase()}${ext}`;
}

/** The 12-hex content hash embedded in a content-addressed URL or file name, if any. */
export function parseContentHash(urlOrName: string): string | undefined {
  let pathname = urlOrName;
  try {
    pathname = new URL(urlOrName).pathname;
  } catch {
    // plain file name
  }
  return CONTENT_ADDRESS_RE.exec(decodeURIComponent(pathname))?.[1]?.toLowerCase();
}

interface HostedAssetRef {
  filePath: string;
  publicUrl: string;
}

function collectHostedAssets(value: unknown, base: string, out: HostedAssetRef[]): void {
  if (Array.isArray(value)) {
    for (const v of value) collectHostedAssets(v, base, out);
    return;
  }
  if (!value || typeof value !== 'object') return;
  const rec = value as Record<string, unknown>;
  if (
    typeof rec.filePath === 'string' &&
    typeof rec.publicUrl === 'string' &&
    rec.publicUrl.startsWith(`${base}/`) &&
    isContentAddressable(rec.publicUrl.split('?')[0]!)
  ) {
    out.push({ filePath: rec.filePath, publicUrl: rec.publicUrl });
  }
  for (const v of Object.values(rec)) collectHostedAssets(v, base, out);
}

function replaceStrings(value: unknown, map: ReadonlyMap<string, string>): unknown {
  if (typeof value === 'string') return map.get(value) ?? value;
  if (Array.isArray(value)) return value.map((v) => replaceStrings(v, map));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, replaceStrings(v, map)]),
    );
  }
  return value;
}

/**
 * Rewrites every hosted media URL in a draft (cards, carousel, story/cover, all language videos, and any
 * other field that repeats the same URL, e.g. activeAssignments[].coverImageUrl) to its content-addressed
 * name, hashing the locally rendered file. URLs not under `hostedBaseUrl` (e.g. raw.githubusercontent) are
 * left untouched. Assets with no rendered local file (dry run, failed render) get the NOT_RENDERED_MARKER name
 * instead of their old fixed path, so the link 404s instead of showing a previously published file.
 */
export async function versionHostedMediaUrls<T>(
  item: T,
  hostedBaseUrl: string | null | undefined,
): Promise<{ item: T; rewritten: Map<string, string> }> {
  const rewritten = new Map<string, string>();
  const base = hostedBaseUrl?.trim().replace(/\/+$/, '');
  if (!base) return { item, rewritten };

  const assets: HostedAssetRef[] = [];
  collectHostedAssets(item, base, assets);
  for (const asset of assets) {
    if (rewritten.has(asset.publicUrl)) continue;
    let sha: string | undefined;
    try {
      const data = await readFile(asset.filePath);
      if (data.byteLength > 0) sha = sha256Hex(data);
    } catch {
      sha = undefined;
    }
    const url = new URL(asset.publicUrl);
    const segments = url.pathname.split('/');
    const last = decodeURIComponent(segments.pop()!);
    if (CONTENT_ADDRESS_RE.test(last) || last.includes(`.${NOT_RENDERED_MARKER}.`)) continue;
    const ext = path.extname(last);
    const hostedName = sha
      ? contentAddressedFileName(last, sha)
      : `${last.slice(0, -ext.length)}.${NOT_RENDERED_MARKER}${ext}`;
    segments.push(encodeURIComponent(hostedName));
    url.pathname = segments.join('/');
    rewritten.set(asset.publicUrl, url.toString());
  }
  return { item: rewritten.size > 0 ? (replaceStrings(item, rewritten) as T) : item, rewritten };
}
