/** Types for project-feed-schema.js (the media site's project announcement contract). */

export type FeedLanguage = 'en' | 'ur';

/** Video URLs for one language. All https, on the media host. */
export interface FeedMediaSet {
  /** 9:16 announcement video. */
  vertical?: string;
  /** 16:9 announcement video. */
  landscape?: string;
  /** Short clip. */
  teaser?: string;
}

/** https://media.m-abdullah.me/projects/<slug>.json, after validation. */
export interface FeedProject {
  slug: string;
  displayName: string;
  tagline: string;
  summary: string;
  features: string[];
  stack: string[];
  liveUrl?: string;
  sourceUrl?: string;
  /** Full ISO 8601 date-time (UTC). */
  announcedAt: string;
  media: Partial<Record<FeedLanguage, FeedMediaSet>>;
  cards: { portrait?: string; landscape?: string };
}

/** One entry of https://media.m-abdullah.me/projects/index.json, after validation. */
export interface FeedIndexEntry {
  slug: string;
  displayName: string;
  tagline: string;
  announcedAt: string;
  liveUrl?: string;
  sourceUrl?: string;
}

export declare const MEDIA_HOSTS: string[];
export declare const SLUG_PATTERN: RegExp;
export declare const LIMITS: Record<string, number>;

export declare const cleanHttpsUrl: (value: unknown, options?: { mediaOnly?: boolean }) => string | null;

export declare const validateFeedProject: (
  raw: unknown,
  expectedSlug?: string,
) => { ok: true; project: FeedProject } | { ok: false; errors: string[] };

export declare const parseFeedProject: (raw: unknown, expectedSlug?: string) => FeedProject | null;

export declare const validateFeedIndex: (
  raw: unknown,
) => { ok: true; entries: FeedIndexEntry[]; errors: string[] } | { ok: false; errors: string[] };
