import { contentAddressedFileName, isContentAddressable, sha256File } from './media-version.js';
import { pruneFeedMediaForSlugs } from './project-feed.js';
import { execFile as execFileCallback } from 'node:child_process';
import {
  access,
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { sanitizeRepoSlug } from './card.js';
import { DEFAULT_CARDS_REPO } from './env.js';
import type { QueueItem } from './queue.js';
import { redactErrorMessage } from './redact.js';
import type { PostedRepoRecord, PostedState } from './state.js';
import type { CommandRunner } from './voice.js';

const execFileAsync = promisify(execFileCallback);

export const DEFAULT_GH_PAGES_BRANCH = 'gh-pages';
export const DEFAULT_MEDIA_RETENTION_DAYS = 30;
export const DEFAULT_QUEUE_SAFETY_MARGIN_DAYS = 7;

/**
 * Verified GitHub Pages limits (used to guard staged assets before pushing):
 * - Published site size: 1 GB hard limit
 * - Per-file GitHub push limit: 100 MB hard limit
 * - Bandwidth: 100 GB/month soft limit
 */
export const GITHUB_PAGES_LIMITS = {
  maxSiteBytes: 1024 * 1024 * 1024, // 1 GB
  maxFileBytes: 100 * 1024 * 1024, // 100 MB
  softBandwidthBytesPerMonth: 100 * 1024 * 1024 * 1024, // 100 GB/month
  softBuildsPerHour: 10,
} as const;

export type HostedMediaCategory = 'cards' | 'media';

/**
 * Constructs the default GitHub Pages HTTPS origin for an `owner/repo` slug:
 * e.g. `WebDesigner786/social-autopilot` -> `https://webdesigner786.github.io/social-autopilot`
 */
export function buildGitHubPagesBaseUrl(repoSlug: string = DEFAULT_CARDS_REPO): string {
  const cleaned = repoSlug.trim().replace(/^\/+|\/+$/g, '');
  const parts = cleaned.split('/').filter(Boolean);
  if (parts.length !== 2) {
    throw new Error(
      `Invalid repository slug "${repoSlug}" for GitHub Pages URL. Expected "<owner>/<repo>".`,
    );
  }
  const owner = parts[0]!.toLowerCase();
  const repo = parts[1]!;
  if (repo.toLowerCase() === `${owner}.github.io`) {
    return `https://${owner}.github.io`;
  }
  return `https://${owner}.github.io/${encodeURIComponent(repo)}`;
}

/**
 * Resolves the public HTTPS base URL used to host rendered cards, carousels, and videos.
 * Prefers explicit `MEDIA_PUBLIC_BASE_URL` if configured, otherwise derives the GitHub Pages URL.
 */
export function resolveMediaPublicBaseUrl(options: {
  publicBaseUrl?: string;
  repoSlug?: string;
  env?: NodeJS.ProcessEnv;
} = {}): string {
  const env = options.env ?? process.env;
  const configured = options.publicBaseUrl?.trim() || env.MEDIA_PUBLIC_BASE_URL?.trim();
  if (configured) {
    let parsed: URL;
    try {
      parsed = new URL(configured);
    } catch {
      throw new Error(`Invalid MEDIA_PUBLIC_BASE_URL "${configured}". Expected a valid HTTPS URL.`);
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error(
        `MEDIA_PUBLIC_BASE_URL must use https:// (or http://), got "${parsed.protocol}".`,
      );
    }
    return configured.replace(/\/+$/, '');
  }

  const slug = options.repoSlug?.trim() || env.CARDS_REPO?.trim() || DEFAULT_CARDS_REPO;
  return buildGitHubPagesBaseUrl(slug);
}

/**
 * Builds a stable public HTTPS URL for a hosted card/carousel image or rendered video.
 * Supports both flat filenames (`vertical.mp4`) and variant subpaths (`en/vertical.mp4`, `ur/landscape.mp4`).
 */
export function buildHostedMediaUrl(
  baseUrl: string,
  category: HostedMediaCategory,
  repoName: string,
  fileName: string,
): string {
  const slug = sanitizeRepoSlug(repoName);
  const cleanBase = baseUrl.trim().replace(/\/+$/, '');
  const segments = fileName
    .trim()
    .replace(/\\/g, '/')
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean);
  if (segments.length === 0 || segments.some((s) => s === '.' || s === '..')) {
    throw new Error('Hosted media fileName cannot be empty or contain path traversal.');
  }
  const encodedPath = segments.map((s) => encodeURIComponent(s)).join('/');
  return `${cleanBase}/${category}/${encodeURIComponent(slug)}/${encodedPath}`;
}

export interface PruneCandidate {
  slug: string;
  announcedAt: string;
  ageDays: number;
  reason: string;
}

function hasPendingWorkOrFailure(record: PostedRepoRecord): boolean {
  if (record.queue && record.queue.length > 0) {
    return true;
  }
  if (record.platforms) {
    if (Object.values(record.platforms).some((status) => status !== undefined && status !== 'ok')) {
      return true;
    }
  }
  if (record.formats) {
    for (const fmtMap of Object.values(record.formats)) {
      if (!fmtMap) continue;
      if (Object.values(fmtMap).some((status) => status !== undefined && status !== 'ok')) {
        // Only treat as pending failure if no other format for that same platform+lang succeeded
        const hasOk = Object.values(fmtMap).some((s) => s === 'ok');
        if (!hasOk) return true;
      }
    }
  }
  return false;
}

/**
 * Pure helper determining which hosted repo slugs (`cards/<slug>` and `media/<slug>`)
 * are safe to auto-prune because the repo was already announced more than `retentionDays` ago,
 * has no pending failed platform retries, and has no queued second-wave items whose
 * `dueAt + queueSafetyMarginDays` is still in the future (or still pending).
 */
export function findPrunableMediaRepos(
  postedState: PostedState,
  hostedSlugs: readonly string[],
  options: {
    retentionDays?: number;
    nowMs?: number;
    keepSlugs?: readonly string[];
    queueItems?: readonly Pick<QueueItem, 'repo' | 'status' | 'dueAt'>[];
    queueSafetyMarginDays?: number;
  } = {},
): PruneCandidate[] {
  const retentionDays = Math.max(1, options.retentionDays ?? DEFAULT_MEDIA_RETENTION_DAYS);
  const nowMs = options.nowMs ?? Date.now();
  const keepSet = new Set((options.keepSlugs ?? []).map((s) => s.trim().toLowerCase()));
  const retentionMs = retentionDays * 24 * 60 * 60 * 1000;
  const safetyMarginMs =
    Math.max(0, options.queueSafetyMarginDays ?? DEFAULT_QUEUE_SAFETY_MARGIN_DAYS) *
    24 *
    60 *
    60 *
    1000;

  // Protect any repo that has a pending queue item OR a queue item whose dueAt + safety margin > now
  for (const q of options.queueItems ?? []) {
    const qSlug = sanitizeRepoSlug(q.repo).toLowerCase();
    const rawKey = q.repo.trim().toLowerCase();
    if (q.status === 'pending') {
      keepSet.add(qSlug);
      keepSet.add(rawKey);
      continue;
    }
    if (q.status !== 'cancelled' && q.status !== 'skipped') {
      const dueMs = Date.parse(q.dueAt);
      if (Number.isFinite(dueMs) && dueMs + safetyMarginMs > nowMs) {
        keepSet.add(qSlug);
        keepSet.add(rawKey);
      }
    }
  }

  // Map repo slug (lowercase) -> newest posted record matching that name
  const byName = new Map<string, PostedRepoRecord>();
  for (const record of Object.values(postedState)) {
    const key = record.name.trim().toLowerCase();
    const existing = byName.get(key);
    if (!existing) {
      byName.set(key, record);
      continue;
    }
    const existingTs = Date.parse(existing.announcedAt);
    const currentTs = Date.parse(record.announcedAt);
    if (Number.isFinite(currentTs) && (!Number.isFinite(existingTs) || currentTs > existingTs)) {
      byName.set(key, record);
    }
  }

  const prunable: PruneCandidate[] = [];
  const seen = new Set<string>();

  for (const rawSlug of hostedSlugs) {
    const slug = rawSlug.trim();
    const key = slug.toLowerCase();
    if (!slug || seen.has(key) || keepSet.has(key)) continue;
    seen.add(key);

    const record = byName.get(key);
    if (!record) {
      // Never prune media for repos not yet recorded in posted.json
      continue;
    }
    if (hasPendingWorkOrFailure(record)) {
      // Keep media hosted while a platform retry or second-wave queued post is still pending
      continue;
    }

    const announcedMs = Date.parse(record.announcedAt);
    if (!Number.isFinite(announcedMs)) {
      continue;
    }

    const ageMs = nowMs - announcedMs;
    if (ageMs >= retentionMs) {
      const ageDays = Math.floor(ageMs / (24 * 60 * 60 * 1000));
      prunable.push({
        slug,
        announcedAt: record.announcedAt,
        ageDays,
        reason: `announced ${ageDays}d ago (>= ${retentionDays}d retention, no failed platforms)`,
      });
    }
  }

  return prunable.sort((a, b) => a.slug.localeCompare(b.slug));
}

const HOSTABLE_MEDIA_EXTENSIONS = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.mp4',
  '.srt',
  '.ass',
  '.json',
  '.txt',
]);

const SKIPPED_MEDIA_SUBDIRS = new Set(['cache', 'compare', '.git']);

async function listSubdirectories(dirPath: string): Promise<string[]> {
  try {
    const entries = await readdir(dirPath, { withFileTypes: true });
    return entries.filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return [];
  }
}

async function copyDirectoryChecked(
  sourceDir: string,
  destDir: string,
  maxFileBytes: number,
  relPrefix = '',
): Promise<{ filesCopied: string[]; totalBytes: number }> {
  let entries;
  try {
    entries = await readdir(sourceDir, { withFileTypes: true });
  } catch {
    return { filesCopied: [], totalBytes: 0 };
  }

  const filesCopied: string[] = [];
  let totalBytes = 0;

  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (SKIPPED_MEDIA_SUBDIRS.has(entry.name.toLowerCase())) {
        continue;
      }
      const nextRel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      const nested = await copyDirectoryChecked(
        path.join(sourceDir, entry.name),
        path.join(destDir, entry.name),
        maxFileBytes,
        nextRel,
      );
      filesCopied.push(...nested.filesCopied);
      totalBytes += nested.totalBytes;
      continue;
    }
    if (!entry.isFile()) continue;
    const ext = path.extname(entry.name).toLowerCase();
    if (!HOSTABLE_MEDIA_EXTENSIONS.has(ext)) continue;
    // Skip raw voiceover wav/mp3 and voice-cache index (only host final videos, captions, manifests, and JPEG cards)
    if (entry.name.toLowerCase() === 'voice-cache.json') continue;
    const srcFile = path.join(sourceDir, entry.name);
    const info = await stat(srcFile);
    if (info.size > maxFileBytes) {
      throw new Error(
        `Media file "${srcFile}" is ${(info.size / (1024 * 1024)).toFixed(1)} MB, exceeding GitHub Pages' 100 MB per-file hard limit.`,
      );
    }
    await mkdir(destDir, { recursive: true });
    // Videos/images are published content-addressed (`vertical.<sha12>.mp4`), matching the URLs prepare wrote
    const hostedName = isContentAddressable(entry.name)
      ? contentAddressedFileName(entry.name, await sha256File(srcFile))
      : entry.name;
    await copyFile(srcFile, path.join(destDir, hostedName));
    const relPath = relPrefix ? `${relPrefix}/${hostedName}` : hostedName;
    filesCopied.push(relPath);
    totalBytes += info.size;
  }

  return { filesCopied, totalBytes };
}

async function computeDirectoryBytes(rootDir: string): Promise<number> {
  let total = 0;
  let entries;
  try {
    entries = await readdir(rootDir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    if (entry.name === '.git') continue;
    const full = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      total += await computeDirectoryBytes(full);
    } else if (entry.isFile()) {
      const info = await stat(full);
      total += info.size;
    }
  }
  return total;
}

export interface StageMediaOptions {
  targetDir: string;
  repoName?: string;
  cardsSourceDir?: string;
  mediaSourceDir?: string;
  postedState?: PostedState;
  queueItems?: readonly Pick<QueueItem, 'repo' | 'status' | 'dueAt'>[];
  queueSafetyMarginDays?: number;
  retentionDays?: number;
  nowMs?: number;
  publicBaseUrl?: string;
}

export interface StageMediaResult {
  repoSlug?: string;
  copiedCards: string[];
  copiedMedia: string[];
  prunedRepos: PruneCandidate[];
  /** projects/<slug>.json files whose dead media links were removed (decision 19). */
  feedFilesChanged: string[];
  totalSiteBytes: number;
  hostedUrls: {
    cards: Record<string, string>;
    media: Record<string, string>;
  };
}

/**
 * Copies rendered cards and videos for `repoName` into a GitHub Pages target tree,
 * auto-prunes stale media older than `retentionDays` for already-announced repos,
 * writes `.nojekyll` and a clean `index.html`, and verifies the 1 GB GitHub Pages site limit.
 */
export async function syncMediaTreeAndPrune(options: StageMediaOptions): Promise<StageMediaResult> {
  const targetDir = path.resolve(options.targetDir);
  const cardsTargetRoot = path.join(targetDir, 'cards');
  const mediaTargetRoot = path.join(targetDir, 'media');
  await mkdir(cardsTargetRoot, { recursive: true });
  await mkdir(mediaTargetRoot, { recursive: true });

  const slug = options.repoName ? sanitizeRepoSlug(options.repoName) : undefined;
  const copiedCards: string[] = [];
  const copiedMedia: string[] = [];

  if (slug && options.cardsSourceDir) {
    const srcCards = path.join(path.resolve(options.cardsSourceDir), slug);
    const copied = await copyDirectoryChecked(
      srcCards,
      path.join(cardsTargetRoot, slug),
      GITHUB_PAGES_LIMITS.maxFileBytes,
    );
    copiedCards.push(...copied.filesCopied);
  }

  if (slug && options.mediaSourceDir) {
    const srcMedia = path.join(path.resolve(options.mediaSourceDir), slug);
    const copied = await copyDirectoryChecked(
      srcMedia,
      path.join(mediaTargetRoot, slug),
      GITHUB_PAGES_LIMITS.maxFileBytes,
    );
    copiedMedia.push(...copied.filesCopied);
  }

  // Auto-prune stale media directories from gh-pages for already-announced repos
  const existingSlugs = [
    ...(await listSubdirectories(cardsTargetRoot)),
    ...(await listSubdirectories(mediaTargetRoot)),
  ];
  const prunedRepos = options.postedState
    ? findPrunableMediaRepos(options.postedState, existingSlugs, {
        retentionDays: options.retentionDays,
        nowMs: options.nowMs,
        keepSlugs: slug ? [slug] : [],
        queueItems: options.queueItems,
        queueSafetyMarginDays: options.queueSafetyMarginDays,
      })
    : [];

  for (const pruned of prunedRepos) {
    await rm(path.join(cardsTargetRoot, pruned.slug), { recursive: true, force: true });
    await rm(path.join(mediaTargetRoot, pruned.slug), { recursive: true, force: true });
  }
  // Decision 19: the portfolio's project files must not keep links to media that was just pruned.
  const feedFilesChanged = await pruneFeedMediaForSlugs(
    path.join(targetDir, 'projects'),
    prunedRepos.map((p) => p.slug),
  );

  // Write .nojekyll so GitHub Pages serves static assets directly without Jekyll processing
  await writeFile(path.join(targetDir, '.nojekyll'), '', 'utf8');
  await writeFile(
    path.join(targetDir, 'index.html'),
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>social-autopilot media</title></head>` +
      `<body><h1>social-autopilot public media host</h1><p>Static media assets for <a href="https://m-abdullah.me">m-abdullah.me</a>.</p></body></html>\n`,
    'utf8',
  );

  const totalSiteBytes = await computeDirectoryBytes(targetDir);
  if (totalSiteBytes > GITHUB_PAGES_LIMITS.maxSiteBytes) {
    throw new Error(
      `Staged gh-pages site size (${(totalSiteBytes / (1024 * 1024)).toFixed(1)} MB) exceeds GitHub Pages' 1 GB hard limit. Lower MEDIA_RETENTION_DAYS to prune older media.`,
    );
  }

  const baseUrl = options.publicBaseUrl?.trim() || buildGitHubPagesBaseUrl();
  const hostedUrls: StageMediaResult['hostedUrls'] = { cards: {}, media: {} };
  if (slug) {
    for (const file of copiedCards) {
      hostedUrls.cards[file] = buildHostedMediaUrl(baseUrl, 'cards', slug, file);
    }
    for (const file of copiedMedia) {
      hostedUrls.media[file] = buildHostedMediaUrl(baseUrl, 'media', slug, file);
    }
  }

  return {
    repoSlug: slug,
    copiedCards,
    copiedMedia,
    prunedRepos,
    feedFilesChanged,
    totalSiteBytes,
    hostedUrls,
  };
}

async function defaultGitRunner(
  command: string,
  args: readonly string[],
  options?: { timeoutMs?: number },
): Promise<{ stdout: string; stderr: string }> {
  const res = await execFileAsync(command, [...args], {
    timeout: options?.timeoutMs ?? 120_000,
    maxBuffer: 10 * 1024 * 1024,
  });
  return {
    stdout: String(res.stdout ?? ''),
    stderr: String(res.stderr ?? ''),
  };
}

export interface PublishGhPagesOptions {
  repoName?: string;
  cardsSourceDir?: string;
  mediaSourceDir?: string;
  postedState?: PostedState;
  queueItems?: readonly Pick<QueueItem, 'repo' | 'status' | 'dueAt'>[];
  queueSafetyMarginDays?: number;
  retentionDays?: number;
  branch?: string;
  remote?: string;
  publicBaseUrl?: string;
  dryRun?: boolean;
  runCommand?: CommandRunner;
  logger?: (msg: string) => void;
}

export interface PublishGhPagesResult {
  dryRun: boolean;
  branch: string;
  pushed: boolean;
  commitMessage?: string;
  stage: StageMediaResult;
}

/**
 * Publishes rendered media (cards, carousels, videos) onto a dedicated `gh-pages` branch
 * via an isolated temporary git worktree so binary assets never bloat `main`.
 * Auto-prunes stale announced repo folders older than `retentionDays`.
 */
export async function publishMediaToGhPages(
  options: PublishGhPagesOptions,
): Promise<PublishGhPagesResult> {
  const branch = options.branch?.trim() || DEFAULT_GH_PAGES_BRANCH;
  const remote = options.remote?.trim() || 'origin';
  const runCommand = options.runCommand ?? defaultGitRunner;
  const log = options.logger ?? ((m: string) => console.error(m));

  const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'social-autopilot-ghpages-'));
  const worktreeDir = path.join(tmpRoot, 'tree');

  if (options.dryRun) {
    try {
      const stage = await syncMediaTreeAndPrune({
        targetDir: worktreeDir,
        repoName: options.repoName,
        cardsSourceDir: options.cardsSourceDir,
        mediaSourceDir: options.mediaSourceDir,
        postedState: options.postedState,
        queueItems: options.queueItems,
        queueSafetyMarginDays: options.queueSafetyMarginDays,
        retentionDays: options.retentionDays,
        publicBaseUrl: options.publicBaseUrl,
      });
      log(
        `[DRY_RUN][gh-pages] Would sync ${stage.copiedCards.length} card(s) and ${stage.copiedMedia.length} media file(s) ` +
          `to branch "${branch}" (pruning ${stage.prunedRepos.length} repo(s), staged ${(stage.totalSiteBytes / (1024 * 1024)).toFixed(2)} MB).`,
      );
      return {
        dryRun: true,
        branch,
        pushed: false,
        stage,
      };
    } finally {
      await rm(tmpRoot, { recursive: true, force: true });
    }
  }

  let worktreeAttached = false;
  try {
    // Check if remote gh-pages branch already exists
    let remoteHasBranch = false;
    try {
      const lsRemote = await runCommand('git', ['ls-remote', '--heads', remote, branch]);
      remoteHasBranch = lsRemote.stdout.trim().length > 0;
    } catch {
      remoteHasBranch = false;
    }

    if (remoteHasBranch) {
      await runCommand('git', ['fetch', '--depth=1', remote, branch]);
      await runCommand('git', ['worktree', 'add', '--detach', worktreeDir, 'FETCH_HEAD']);
      worktreeAttached = true;
    } else {
      await runCommand('git', ['worktree', 'add', '--orphan', '-b', branch, worktreeDir]);
      worktreeAttached = true;
    }

    const stage = await syncMediaTreeAndPrune({
      targetDir: worktreeDir,
      repoName: options.repoName,
      cardsSourceDir: options.cardsSourceDir,
      mediaSourceDir: options.mediaSourceDir,
      postedState: options.postedState,
      queueItems: options.queueItems,
      queueSafetyMarginDays: options.queueSafetyMarginDays,
      retentionDays: options.retentionDays,
      publicBaseUrl: options.publicBaseUrl,
    });

    await runCommand('git', [
      '-C',
      worktreeDir,
      'add',
      '--all',
      'cards',
      'media',
      '.nojekyll',
      'index.html',
      ...(stage.feedFilesChanged.length > 0 ? ['projects'] : []),
    ]);

    const statusOut = await runCommand('git', ['-C', worktreeDir, 'status', '--porcelain']);
    if (!statusOut.stdout.trim()) {
      log(`[gh-pages] No media changes to publish on branch "${branch}".`);
      return { dryRun: false, branch, pushed: false, stage };
    }

    const parts: string[] = [];
    if (stage.repoSlug) parts.push(`publish media for ${stage.repoSlug}`);
    if (stage.prunedRepos.length > 0) parts.push(`prune ${stage.prunedRepos.length} old repo(s)`);
    const commitMessage = `chore(media): ${parts.join(', ') || 'sync media'} [skip ci]`;

    // Configure committer identity inside worktree if not set globally (safe for CI runners)
    await runCommand('git', ['-C', worktreeDir, 'config', 'user.name', 'github-actions[bot]']).catch(() => {});
    await runCommand('git', [
      '-C',
      worktreeDir,
      'config',
      'user.email',
      '41898282+github-actions[bot]@users.noreply.github.com',
    ]).catch(() => {});

    await runCommand('git', ['-C', worktreeDir, 'commit', '-m', commitMessage]);
    await runCommand('git', ['-C', worktreeDir, 'push', remote, `HEAD:refs/heads/${branch}`]);

    log(
      `[gh-pages] Pushed ${stage.copiedCards.length} card(s), ${stage.copiedMedia.length} video/media file(s), ` +
        `pruned ${stage.prunedRepos.length} repo(s) -> ${remote}/${branch} (${(stage.totalSiteBytes / (1024 * 1024)).toFixed(2)} MB total).`,
    );

    return {
      dryRun: false,
      branch,
      pushed: true,
      commitMessage,
      stage,
    };
  } catch (error) {
    throw new Error(`Failed publishing media to "${branch}": ${redactErrorMessage(error)}`);
  } finally {
    if (worktreeAttached) {
      await runCommand('git', ['worktree', 'remove', '--force', worktreeDir]).catch(() => {});
    }
    await rm(tmpRoot, { recursive: true, force: true });
  }
}

export async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}
