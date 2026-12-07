/**
 * Data contract for project announcements published by the media site:
 *
 *   https://media.m-abdullah.me/projects/<slug>.json   one project
 *   https://media.m-abdullah.me/projects/index.json    list of projects
 *
 * Everything in these files is UNTRUSTED. The validators below return a fresh,
 * clean object that contains only known fields, or `null` (or a list of
 * errors). Rules:
 *   - text is trimmed, control characters removed, whitespace collapsed and
 *     length-capped; it is never treated as HTML (React escapes it; the head
 *     and JSON-LD writers escape it again);
 *   - every link must be https:// with no credentials; media and card images
 *     must also come from the media host (the page's CSP allows only that host);
 *   - the slug must match the file it came from.
 *
 * Isomorphic (no Node or DOM APIs): used by the browser bundle, the build and
 * the API functions. Types: project-feed-schema.d.ts.
 */

export const MEDIA_HOSTS = ['media.m-abdullah.me'];
export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const LIMITS = {
  slug: 60,
  displayName: 80,
  tagline: 200,
  summary: 1200,
  feature: 300,
  features: 12,
  stackItem: 40,
  stack: 20,
  url: 500,
  indexEntries: 200,
};

const CONTROL = /[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/g;

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Clean text, or an error string. */
const cleanText = (value, field, max, { required = true } = {}) => {
  if (value === undefined || value === null || value === '') {
    return required ? { error: `${field} is required` } : { value: undefined };
  }
  if (typeof value !== 'string') return { error: `${field} must be a string` };
  const text = value.normalize('NFC').replace(CONTROL, ' ').replace(/\s+/g, ' ').trim();
  if (!text) return required ? { error: `${field} is empty` } : { value: undefined };
  if (text.length > max) return { error: `${field} is longer than ${max} characters` };
  return { value: text };
};

/** https URL without credentials; optionally restricted to the media host. */
export const cleanHttpsUrl = (value, { mediaOnly = false } = {}) => {
  if (typeof value !== 'string' || value.length > LIMITS.url) return null;
  let url;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || !url.hostname.includes('.')) return null;
  if (mediaOnly && !MEDIA_HOSTS.includes(url.hostname.toLowerCase())) return null;
  return url.href;
};

const cleanUrlField = (value, field, options) => {
  if (value === undefined || value === null || value === '') return { value: undefined };
  const url = cleanHttpsUrl(value, options);
  return url
    ? { value: url }
    : { error: `${field} must be an https URL${options?.mediaOnly ? ` on ${MEDIA_HOSTS.join(' or ')}` : ''}` };
};

const cleanList = (value, field, maxItems, maxLength) => {
  if (value === undefined || value === null) return { value: [] };
  if (!Array.isArray(value)) return { error: `${field} must be an array` };
  if (value.length > maxItems) return { error: `${field} has more than ${maxItems} items` };
  const items = [];
  for (let i = 0; i < value.length; i += 1) {
    const item = cleanText(value[i], `${field}[${i}]`, maxLength);
    if (item.error) return item;
    if (!items.includes(item.value)) items.push(item.value);
  }
  return { value: items };
};

/** ISO 8601 date or date-time between 2020 and 2100, returned as a full ISO string. */
const cleanDate = (value, field) => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}([T ][\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/.test(value.trim())) {
    return { error: `${field} must be an ISO 8601 date` };
  }
  const time = Date.parse(value.trim());
  if (!Number.isFinite(time)) return { error: `${field} is not a valid date` };
  const year = new Date(time).getUTCFullYear();
  if (year < 2020 || year > 2100) return { error: `${field} is out of range` };
  return { value: new Date(time).toISOString() };
};

const cleanSlug = (value) => {
  if (typeof value !== 'string' || value.length > LIMITS.slug || !SLUG_PATTERN.test(value)) {
    return { error: 'slug must be lowercase letters, digits and single hyphens' };
  }
  return { value };
};

const MEDIA_KINDS = ['vertical', 'landscape', 'teaser'];

const cleanMedia = (value) => {
  if (value === undefined || value === null) return { value: {} };
  if (!isPlainObject(value)) return { error: 'media must be an object' };
  const media = {};
  for (const lang of ['en', 'ur']) {
    if (value[lang] === undefined || value[lang] === null) continue;
    if (!isPlainObject(value[lang])) return { error: `media.${lang} must be an object` };
    const set = {};
    for (const kind of MEDIA_KINDS) {
      const url = cleanUrlField(value[lang][kind], `media.${lang}.${kind}`, { mediaOnly: true });
      if (url.error) return url;
      if (url.value) set[kind] = url.value;
    }
    if (Object.keys(set).length) media[lang] = set;
  }
  return { value: media };
};

const cleanCards = (value) => {
  if (value === undefined || value === null) return { value: {} };
  if (!isPlainObject(value)) return { error: 'cards must be an object' };
  const cards = {};
  for (const kind of ['portrait', 'landscape']) {
    const url = cleanUrlField(value[kind], `cards.${kind}`, { mediaOnly: true });
    if (url.error) return url;
    if (url.value) cards[kind] = url.value;
  }
  return { value: cards };
};

/**
 * Validates one project document. `expectedSlug` (the slug in the URL or file
 * name) must match the document's own slug when given.
 * @returns {{ ok: true, project: object } | { ok: false, errors: string[] }}
 */
export const validateFeedProject = (raw, expectedSlug) => {
  if (!isPlainObject(raw)) return { ok: false, errors: ['document must be a JSON object'] };
  const errors = [];
  const take = (result) => {
    if (result.error) errors.push(result.error);
    return result.value;
  };

  const project = {
    slug: take(cleanSlug(raw.slug)),
    displayName: take(cleanText(raw.displayName, 'displayName', LIMITS.displayName)),
    tagline: take(cleanText(raw.tagline, 'tagline', LIMITS.tagline)),
    summary: take(cleanText(raw.summary, 'summary', LIMITS.summary)),
    features: take(cleanList(raw.features, 'features', LIMITS.features, LIMITS.feature)),
    stack: take(cleanList(raw.stack, 'stack', LIMITS.stack, LIMITS.stackItem)),
    liveUrl: take(cleanUrlField(raw.liveUrl, 'liveUrl')),
    sourceUrl: take(cleanUrlField(raw.sourceUrl, 'sourceUrl')),
    announcedAt: take(cleanDate(raw.announcedAt, 'announcedAt')),
    media: take(cleanMedia(raw.media)),
    cards: take(cleanCards(raw.cards)),
  };
  if (expectedSlug !== undefined && project.slug && project.slug !== expectedSlug) {
    errors.push(`slug "${project.slug}" does not match "${expectedSlug}"`);
  }
  if (errors.length) return { ok: false, errors };
  if (!project.liveUrl) delete project.liveUrl;
  if (!project.sourceUrl) delete project.sourceUrl;
  return { ok: true, project };
};

/** The project, or null when invalid. */
export const parseFeedProject = (raw, expectedSlug) => {
  const result = validateFeedProject(raw, expectedSlug);
  return result.ok ? result.project : null;
};

/**
 * Validates index.json: `{ "projects": [ ... ] }` or a bare array. Each entry
 * needs slug, displayName, tagline and announcedAt; liveUrl/sourceUrl are
 * optional. Invalid entries are dropped one by one (with errors reported), so
 * one bad entry never hides the rest. Duplicate slugs keep the newest entry.
 * Entries come back newest first.
 * @returns {{ ok: true, entries: object[], errors: string[] } | { ok: false, errors: string[] }}
 */
export const validateFeedIndex = (raw) => {
  const list = Array.isArray(raw) ? raw : isPlainObject(raw) && Array.isArray(raw.projects) ? raw.projects : null;
  if (!list) return { ok: false, errors: ['index must be an array or { "projects": [...] }'] };

  const errors = [];
  const bySlug = new Map();
  for (const [i, item] of list.slice(0, LIMITS.indexEntries).entries()) {
    if (!isPlainObject(item)) {
      errors.push(`projects[${i}] is not an object`);
      continue;
    }
    const entryErrors = [];
    const take = (result) => {
      if (result.error) entryErrors.push(result.error);
      return result.value;
    };
    const entry = {
      slug: take(cleanSlug(item.slug)),
      displayName: take(cleanText(item.displayName, 'displayName', LIMITS.displayName)),
      tagline: take(cleanText(item.tagline, 'tagline', LIMITS.tagline)),
      announcedAt: take(cleanDate(item.announcedAt, 'announcedAt')),
      liveUrl: take(cleanUrlField(item.liveUrl, 'liveUrl')),
      sourceUrl: take(cleanUrlField(item.sourceUrl, 'sourceUrl')),
    };
    if (entryErrors.length) {
      errors.push(`projects[${i}]: ${entryErrors.join('; ')}`);
      continue;
    }
    if (!entry.liveUrl) delete entry.liveUrl;
    if (!entry.sourceUrl) delete entry.sourceUrl;
    const existing = bySlug.get(entry.slug);
    if (!existing || existing.announcedAt < entry.announcedAt) bySlug.set(entry.slug, entry);
  }
  if (list.length > LIMITS.indexEntries) errors.push(`only the first ${LIMITS.indexEntries} entries were read`);

  const entries = [...bySlug.values()].sort((a, b) =>
    a.announcedAt === b.announcedAt ? a.slug.localeCompare(b.slug) : a.announcedAt < b.announcedAt ? 1 : -1,
  );
  return { ok: true, entries, errors };
};
