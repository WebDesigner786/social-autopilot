/**
 * Project feed for the portfolio (decision 19): when a repo is announced, the publish job writes
 *   https://media.m-abdullah.me/projects/<slug>.json   (one project)
 *   https://media.m-abdullah.me/projects/index.json    ({ "projects": [ ... ] }, merged, never loses entries)
 * on the gh-pages branch (same worktree mechanism as media), then waits until GitHub Pages serves
 * exactly the written bytes (sha256). The documents follow the portfolio's validator
 * (m-abdullah-project-feed: api/_lib/project-feed-schema.js) field for field; a hand-written case study
 * with the same slug wins on the portfolio. Media and card URLs are only ever on the media host.
 */
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { FetchLike } from './github.js';
import { redactErrorMessage } from './redact.js';

const execFileAsync = promisify(execFile);

/** Same limits as the portfolio validator. */
export const FEED_LIMITS = {
  slug: 60,
  displayName: 80,
  tagline: 200,
  summary: 1200,
  feature: 300,
  features: 12,
  stackItem: 40,
  stack: 20,
  url: 500,
} as const;
export const FEED_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MEDIA_KINDS = ['vertical', 'landscape', 'teaser'] as const;
type MediaKind = (typeof MEDIA_KINDS)[number];
export type FeedMediaSet = Partial<Record<MediaKind, string>>;

/** Everything except slug and announcedAt (stored on the draft at prepare time). */
export interface FeedProjectDraft {
  displayName: string;
  tagline: string;
  summary: string;
  features: string[];
  stack: string[];
  liveUrl?: string;
  sourceUrl?: string;
  media: { en?: FeedMediaSet; ur?: FeedMediaSet };
  cards: { portrait?: string; landscape?: string };
}

export interface FeedProjectDoc {
  slug: string;
  displayName: string;
  tagline: string;
  summary: string;
  features: string[];
  stack: string[];
  liveUrl?: string;
  sourceUrl?: string;
  announcedAt: string;
  media: { en?: FeedMediaSet; ur?: FeedMediaSet };
  cards: { portrait?: string; landscape?: string };
}

export interface FeedIndexEntry {
  slug: string;
  displayName: string;
  tagline: string;
  announcedAt: string;
  liveUrl?: string;
  sourceUrl?: string;
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/g;

/** Portfolio text rules (NFC, no control characters, collapsed whitespace), clipped to `max`. */
export function cleanFeedText(value: string | undefined | null, max: number): string {
  const text = (value ?? '').normalize('NFC').replace(CONTROL, ' ').replace(/\s+/g, ' ').trim();
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:.-]+$/, '')}…`;
}

/** https URL without credentials (portfolio rule); optionally only on `mediaHost`. */
export function cleanFeedUrl(value: string | undefined | null, mediaHost?: string): string | undefined {
  if (!value || value.length > FEED_LIMITS.url) return undefined;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'https:' || url.username || url.password || !url.hostname.includes('.')) return undefined;
    if (mediaHost && url.hostname.toLowerCase() !== mediaHost.toLowerCase()) return undefined;
    return url.href;
  } catch {
    return undefined;
  }
}

function cleanList(values: readonly string[] | undefined, maxItems: number, maxLength: number): string[] {
  const out: string[] = [];
  for (const v of values ?? []) {
    const text = cleanFeedText(v, maxLength);
    if (text && !out.includes(text)) out.push(text);
    if (out.length >= maxItems) break;
  }
  return out;
}

function joinSummary(parts: readonly (string | undefined)[]): string {
  const out: string[] = [];
  for (const raw of parts) {
    const p = cleanFeedText(raw, FEED_LIMITS.summary);
    if (!p) continue;
    const sentence = /[.!?…]$/.test(p) ? p : `${p}.`;
    if (!out.some((o) => o.toLowerCase().includes(p.toLowerCase().slice(0, 40)))) out.push(sentence);
  }
  return cleanFeedText(out.join(' '), FEED_LIMITS.summary);
}

export interface VariantVideosLike {
  status?: string;
  fallbackToCarousel?: boolean;
  videos?: Partial<Record<MediaKind, { publicUrl: string } | undefined>>;
}

/** Builds the feed fields at prepare time from the copy, the brief and the rendered media. */
export function buildFeedProjectDraft(input: {
  displayName: string;
  tagline: string;
  brief?: { oneLiner?: string; solution?: string; features?: readonly string[]; techStack?: readonly string[] } | null;
  liveUrl?: string | null;
  sourceUrl?: string | null;
  variants?: Partial<Record<'en' | 'ur', VariantVideosLike | undefined>>;
  cards?: { portrait?: { publicUrl: string }; landscape?: { publicUrl: string } };
  mediaHost: string;
}): FeedProjectDraft {
  const media: FeedProjectDraft['media'] = {};
  for (const lang of ['en', 'ur'] as const) {
    const v = input.variants?.[lang];
    // Only a language's own rendered video (never a borrowed or skipped one).
    if (!v?.videos || v.status !== 'ready' || v.fallbackToCarousel) continue;
    const set: FeedMediaSet = {};
    for (const kind of MEDIA_KINDS) {
      const url = cleanFeedUrl(v.videos[kind]?.publicUrl, input.mediaHost);
      if (url) set[kind] = url;
    }
    if (Object.keys(set).length > 0) media[lang] = set;
  }
  const cards: FeedProjectDraft['cards'] = {};
  const portrait = cleanFeedUrl(input.cards?.portrait?.publicUrl, input.mediaHost);
  const landscape = cleanFeedUrl(input.cards?.landscape?.publicUrl, input.mediaHost);
  if (portrait) cards.portrait = portrait;
  if (landscape) cards.landscape = landscape;
  const liveUrl = cleanFeedUrl(input.liveUrl);
  const sourceUrl = cleanFeedUrl(input.sourceUrl);
  return {
    displayName: cleanFeedText(input.displayName, FEED_LIMITS.displayName),
    tagline: cleanFeedText(input.tagline, FEED_LIMITS.tagline),
    summary: joinSummary([input.brief?.oneLiner, input.brief?.solution]) || cleanFeedText(input.tagline, FEED_LIMITS.summary),
    features: cleanList(input.brief?.features, FEED_LIMITS.features, FEED_LIMITS.feature),
    stack: cleanList(input.brief?.techStack, FEED_LIMITS.stack, FEED_LIMITS.stackItem),
    ...(liveUrl ? { liveUrl } : {}),
    ...(sourceUrl ? { sourceUrl } : {}),
    media,
    cards,
  };
}

/** The project document, keys in the portfolio fixture's order. */
export function finalizeFeedProject(draft: FeedProjectDraft, slug: string, announcedAt: string): FeedProjectDoc {
  if (!FEED_SLUG_PATTERN.test(slug) || slug.length > FEED_LIMITS.slug) throw new Error(`Invalid feed slug "${slug}".`);
  const time = Date.parse(announcedAt);
  if (!Number.isFinite(time)) throw new Error(`Invalid announcedAt "${announcedAt}".`);
  if (!draft.displayName || !draft.tagline || !draft.summary) {
    throw new Error(`Feed project "${slug}" needs displayName, tagline and summary.`);
  }
  return {
    slug,
    displayName: draft.displayName,
    tagline: draft.tagline,
    summary: draft.summary,
    features: [...draft.features],
    stack: [...draft.stack],
    ...(draft.liveUrl ? { liveUrl: draft.liveUrl } : {}),
    ...(draft.sourceUrl ? { sourceUrl: draft.sourceUrl } : {}),
    announcedAt: new Date(time).toISOString(),
    media: draft.media,
    cards: draft.cards,
  };
}

export function feedIndexEntryOf(doc: FeedProjectDoc): FeedIndexEntry {
  return {
    slug: doc.slug,
    displayName: doc.displayName,
    tagline: doc.tagline,
    announcedAt: doc.announcedAt,
    ...(doc.liveUrl ? { liveUrl: doc.liveUrl } : {}),
    ...(doc.sourceUrl ? { sourceUrl: doc.sourceUrl } : {}),
  };
}

function indexList(existing: unknown): unknown[] {
  if (Array.isArray(existing)) return existing;
  if (existing && typeof existing === 'object' && Array.isArray((existing as { projects?: unknown }).projects)) {
    return (existing as { projects: unknown[] }).projects;
  }
  return [];
}

const slugOf = (item: unknown): string | undefined =>
  item && typeof item === 'object' && typeof (item as { slug?: unknown }).slug === 'string'
    ? (item as { slug: string }).slug
    : undefined;

/** The announcedAt already in the index for this slug (a re-announce keeps the first date). */
export function existingAnnouncedAt(existing: unknown, slug: string): string | undefined {
  const hit = indexList(existing).find((item) => slugOf(item) === slug) as { announcedAt?: unknown } | undefined;
  return typeof hit?.announcedAt === 'string' && Number.isFinite(Date.parse(hit.announcedAt)) ? hit.announcedAt : undefined;
}

/**
 * Merges one entry into index.json. Every other entry is kept exactly as it was (never lost, even
 * one this code cannot read); the same slug is replaced. Newest first.
 */
export function mergeFeedIndex(existing: unknown, entry: FeedIndexEntry): { projects: unknown[] } {
  const others = indexList(existing).filter((item) => slugOf(item) !== entry.slug);
  const time = (item: unknown) => {
    const t = Date.parse(String((item as { announcedAt?: unknown })?.announcedAt ?? ''));
    return Number.isFinite(t) ? t : -Infinity;
  };
  const projects = [...others, entry].sort((a, b) => time(b) - time(a) || String(slugOf(a)).localeCompare(String(slugOf(b))));
  return { projects };
}

/**
 * Retention pruning (media-host.ts) removes a repo's media folder after its retention time; this drops
 * the then-dead media/card URLs from that repo's project file so the portfolio never shows a broken
 * video. The project page itself stays.
 */
export async function pruneFeedMediaForSlugs(projectsDir: string, prunedMediaSlugs: readonly string[]): Promise<string[]> {
  if (prunedMediaSlugs.length === 0) return [];
  let files: string[];
  try {
    files = (await readdir(projectsDir)).filter((f) => f.endsWith('.json') && f !== 'index.json');
  } catch {
    return [];
  }
  const dead = (url: unknown) =>
    typeof url === 'string' && prunedMediaSlugs.some((s) => url.includes(`/media/${s}/`) || url.includes(`/cards/${s}/`));
  const changed: string[] = [];
  for (const file of files) {
    const full = path.join(projectsDir, file);
    let doc: { media?: Record<string, Record<string, unknown>>; cards?: Record<string, unknown> };
    try {
      doc = JSON.parse(await readFile(full, 'utf8'));
    } catch {
      continue;
    }
    let touched = false;
    for (const lang of Object.keys(doc.media ?? {})) {
      const set = doc.media![lang]!;
      for (const kind of Object.keys(set)) if (dead(set[kind])) (delete set[kind], (touched = true));
      if (Object.keys(set).length === 0) delete doc.media![lang];
    }
    for (const kind of Object.keys(doc.cards ?? {})) if (dead(doc.cards![kind])) (delete doc.cards![kind], (touched = true));
    if (touched) {
      await writeFile(full, `${JSON.stringify(doc, null, 2)}\n`, 'utf8');
      changed.push(file);
    }
  }
  return changed;
}

export const sha256Hex = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');

type GitRunner = (command: string, args: readonly string[], options?: { timeoutMs?: number }) => Promise<{ stdout: string; stderr: string }>;

const defaultRunner: GitRunner = async (command, args, options) => {
  const res = await execFileAsync(command, [...args], { timeout: options?.timeoutMs ?? 120_000, maxBuffer: 10 * 1024 * 1024 });
  return { stdout: String(res.stdout ?? ''), stderr: String(res.stderr ?? '') };
};

export interface FeedPublishFile {
  path: string;
  url: string;
  sha256: string;
}

export interface PublishFeedOptions {
  projects: ReadonlyArray<{ slug: string; draft: FeedProjectDraft }>;
  feedBaseUrl: string;
  nowIso?: string;
  branch?: string;
  remote?: string;
  dryRun?: boolean;
  runCommand?: GitRunner;
  logger?: (msg: string) => void;
  /** Push attempts (a concurrent gh-pages push makes ours fail; we re-fetch and redo). */
  attempts?: number;
}

export interface PublishFeedResult {
  dryRun: boolean;
  pushed: boolean;
  files: FeedPublishFile[];
  docs: FeedProjectDoc[];
  index: { projects: unknown[] };
}

/** Writes the project files and the merged index into a gh-pages tree (no git). */
export async function stageFeedFiles(
  targetDir: string,
  options: Pick<PublishFeedOptions, 'projects' | 'feedBaseUrl' | 'nowIso'>,
): Promise<Omit<PublishFeedResult, 'dryRun' | 'pushed'>> {
  const projectsDir = path.join(targetDir, 'projects');
  await mkdir(projectsDir, { recursive: true });
  const indexPath = path.join(projectsDir, 'index.json');
  let index: unknown = { projects: [] };
  try {
    index = JSON.parse(await readFile(indexPath, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      throw new Error(`projects/index.json on gh-pages is not valid JSON; refusing to overwrite it (${redactErrorMessage(error)}).`);
    }
  }
  const base = options.feedBaseUrl.replace(/\/+$/, '');
  const nowIso = options.nowIso ?? new Date().toISOString();
  const files: FeedPublishFile[] = [];
  const docs: FeedProjectDoc[] = [];
  let merged = { projects: indexList(index) };
  for (const p of options.projects) {
    const doc = finalizeFeedProject(p.draft, p.slug, existingAnnouncedAt(merged, p.slug) ?? nowIso);
    const body = `${JSON.stringify(doc, null, 2)}\n`;
    await writeFile(path.join(projectsDir, `${doc.slug}.json`), body, 'utf8');
    files.push({ path: `projects/${doc.slug}.json`, url: `${base}/${doc.slug}.json`, sha256: sha256Hex(body) });
    docs.push(doc);
    merged = mergeFeedIndex(merged, feedIndexEntryOf(doc));
  }
  const indexBody = `${JSON.stringify(merged, null, 2)}\n`;
  await writeFile(indexPath, indexBody, 'utf8');
  files.push({ path: 'projects/index.json', url: `${base}/index.json`, sha256: sha256Hex(indexBody) });
  return { files, docs, index: merged };
}

/** Publishes the feed files on gh-pages through a temporary worktree (like publishMediaToGhPages). */
export async function publishFeedToGhPages(options: PublishFeedOptions): Promise<PublishFeedResult> {
  const branch = options.branch?.trim() || 'gh-pages';
  const remote = options.remote?.trim() || 'origin';
  const run = options.runCommand ?? defaultRunner;
  const log = options.logger ?? ((m: string) => console.error(m));
  const attempts = Math.max(1, options.attempts ?? 3);
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'social-autopilot-feed-'));
    const tree = path.join(tmpRoot, 'tree');
    let attached = false;
    try {
      if (options.dryRun) {
        const staged = await stageFeedFiles(tree, options);
        log(`[DRY_RUN][feed] Would publish ${staged.files.map((f) => f.path).join(', ')} to "${branch}".`);
        return { dryRun: true, pushed: false, ...staged };
      }
      const ls = await run('git', ['ls-remote', '--heads', remote, branch]);
      if (!ls.stdout.trim()) throw new Error(`branch "${branch}" does not exist on ${remote}; publish media first`);
      await run('git', ['fetch', '--depth=1', remote, branch]);
      await run('git', ['worktree', 'add', '--detach', tree, 'FETCH_HEAD']);
      attached = true;
      const staged = await stageFeedFiles(tree, options);
      await run('git', ['-C', tree, 'add', '--all', 'projects']);
      const status = await run('git', ['-C', tree, 'status', '--porcelain']);
      if (!status.stdout.trim()) {
        log(`[feed] Project feed already up to date on "${branch}".`);
        return { dryRun: false, pushed: false, ...staged };
      }
      await run('git', ['-C', tree, 'config', 'user.name', 'github-actions[bot]']).catch(() => undefined);
      await run('git', ['-C', tree, 'config', 'user.email', '41898282+github-actions[bot]@users.noreply.github.com']).catch(
        () => undefined,
      );
      const slugs = staged.docs.map((d) => d.slug).join(', ');
      await run('git', ['-C', tree, 'commit', '-m', `chore(feed): publish project page data for ${slugs} [skip ci]`]);
      await run('git', ['-C', tree, 'push', remote, `HEAD:refs/heads/${branch}`]);
      log(`[feed] Pushed ${staged.files.map((f) => f.path).join(', ')} -> ${remote}/${branch}.`);
      return { dryRun: false, pushed: true, ...staged };
    } catch (error) {
      lastError = error;
      log(`[feed] Attempt ${attempt}/${attempts} failed: ${redactErrorMessage(error)}`);
    } finally {
      if (attached) await run('git', ['worktree', 'remove', '--force', tree]).catch(() => undefined);
      await rm(tmpRoot, { recursive: true, force: true });
    }
  }
  throw new Error(`Failed publishing the project feed to "${branch}": ${redactErrorMessage(lastError)}`);
}

export interface VerifyFeedResult {
  ok: boolean;
  waitedMs: number;
  pending: Array<{ url: string; reason: string }>;
}

/**
 * Waits until every URL serves exactly the bytes written (sha256), like the media readiness check.
 */
export async function verifyFeedFiles(
  files: readonly FeedPublishFile[],
  options: {
    fetchFn?: FetchLike;
    timeoutMs?: number;
    intervalMs?: number;
    sleep?: (ms: number) => Promise<void>;
    now?: () => number;
    logger?: (msg: string) => void;
  } = {},
): Promise<VerifyFeedResult> {
  const fetchFn = options.fetchFn ?? (fetch as unknown as FetchLike);
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = options.now ?? Date.now;
  const start = now();
  const deadline = start + (options.timeoutMs ?? 300_000);
  let pending = [...files];
  let reasons: Array<{ url: string; reason: string }> = [];
  for (;;) {
    reasons = [];
    const still: FeedPublishFile[] = [];
    for (const f of pending) {
      try {
        const res = await fetchFn(f.url, { method: 'GET', headers: { Accept: 'application/json', 'Cache-Control': 'no-cache' } });
        if (res.status !== 200) {
          still.push(f);
          reasons.push({ url: f.url, reason: `HTTP ${res.status}` });
          continue;
        }
        const body = await res.text();
        const got = sha256Hex(body);
        if (got !== f.sha256) {
          still.push(f);
          reasons.push({ url: f.url, reason: `sha256 ${got.slice(0, 12)} != ${f.sha256.slice(0, 12)} (old copy still served)` });
        }
      } catch (error) {
        still.push(f);
        reasons.push({ url: f.url, reason: `network error: ${redactErrorMessage(error)}` });
      }
    }
    pending = still;
    if (pending.length === 0) return { ok: true, waitedMs: now() - start, pending: [] };
    if (now() >= deadline) return { ok: false, waitedMs: now() - start, pending: reasons };
    options.logger?.(`[feed] Waiting for ${pending.length} file(s): ${reasons.map((r) => `${r.url} (${r.reason})`).join('; ')}`);
    await sleep(options.intervalMs ?? 15_000);
  }
}
