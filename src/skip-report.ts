/**
 * "Why not announced": a purely informational report of public repos the autopilot skipped.
 * It changes nothing about what gets posted; it only tells the owner why a repo was left out.
 */

export type SkipKind = 'no-live-url' | 'no-description' | 'archived' | 'fork' | 'url-down';

export interface SkippedRepo {
  fullName: string;
  /** Plain-English reasons, one per rule that failed. */
  reasons: string[];
  kinds: SkipKind[];
  /** Number of images/GIFs/videos found in the README (informational: a no-URL repo with some is a good showcase candidate). */
  readmeMedia?: number;
}

const README_MEDIA_RE = /!\[[^\]]*\]\(\s*<?([^)\s>]+)|<img\b[^>]*\bsrc=["']([^"']+)["']/gi;
const MEDIA_EXT_RE = /\.(?:png|jpe?g|gif|webp|mp4|webm)(?:[?#].*)?$/i;

/** Counts distinct demo media (images, GIFs, short videos) a README embeds. Badges (shields.io etc.) are ignored. */
export function countReadmeMedia(readme: string): number {
  const urls = new Set<string>();
  for (const m of readme.matchAll(README_MEDIA_RE)) {
    const url = (m[1] ?? m[2] ?? '').trim();
    if (!url || /shields\.io|badge|img\.shields|github\.com\/.*\/workflows\//i.test(url)) continue;
    if (MEDIA_EXT_RE.test(url) || /user-attachments\/assets\//.test(url)) urls.add(url);
  }
  return urls.size;
}

/** Map eligibility rejection strings (src/github.ts) to a stable kind. Unknown text is ignored. */
export function skipKindsFromReasons(reasons: readonly string[]): SkipKind[] {
  const kinds = new Set<SkipKind>();
  for (const r of reasons) {
    if (/no live website URL/i.test(r)) kinds.add('no-live-url');
    else if (/missing description/i.test(r)) kinds.add('no-description');
    else if (/archived/i.test(r)) kinds.add('archived');
    else if (/fork/i.test(r)) kinds.add('fork');
  }
  return [...kinds];
}

export const SKIP_HINT =
  'To announce one of these, add the GitHub topic `announce` (it overrides the live-URL rule) or set a live URL in the repo homepage. Nothing is posted without your approval at the `production` gate.';

/** Markdown for $GITHUB_STEP_SUMMARY. Returns '' when there is nothing to report. */
export function formatSkipReport(skipped: readonly SkippedRepo[]): string {
  if (skipped.length === 0) return '';
  const sorted = [...skipped].sort((a, b) => a.fullName.localeCompare(b.fullName));
  const noUrl = sorted.filter((s) => s.kinds.includes('no-live-url')).length;
  const lines = [
    '### Why not announced',
    '',
    `${sorted.length} public repo(s) were left out of this run (${noUrl} with no live URL).`,
    '',
    '| Repo | Why not | README media |',
    '| --- | --- | --- |',
    ...sorted.map((s) => `| ${s.fullName} | ${s.reasons.join('; ').replace(/\|/g, '/')} | ${s.readmeMedia ? `${s.readmeMedia} (good showcase candidate)` : '-'} |`),
    '',
    SKIP_HINT,
  ];
  return lines.join('\n');
}

/** One short line for an existing digest (e.g. the daily live-URL note); '' when nothing is skipped. */
export function skipDigestLine(skipped: readonly SkippedRepo[]): string {
  if (skipped.length === 0) return '';
  return `${skipped.length} public repo(s) not announced (see the run summary: "Why not announced"). Add topic \`announce\` or a live URL to include one.`;
}
