import type { PlatformName } from './platforms/types.js';

export const DEFAULT_POSTING_WINDOW_LOCAL = '19:00-21:30';
export const DEFAULT_POSTING_TIMEZONE = 'Asia/Karachi';
export const DEFAULT_MAX_POSTS_PER_PLATFORM_PER_DAY = 1;
export const DEFAULT_JITTER_MAX_MINUTES = 15;

export interface PostingWindow {
  raw: string;
  startHour: number;
  startMinute: number;
  endHour: number;
  endMinute: number;
  startMinutes: number;
  endMinutes: number;
}

export interface LocalDateTimeParts {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
  hour: number; // 0-23
  minute: number; // 0-59
  second: number; // 0-59
  dateKey: string; // YYYY-MM-DD
}

const WINDOW_RE = /^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/;

export function parsePostingWindow(raw: string | undefined): PostingWindow {
  const trimmed = raw?.trim() || DEFAULT_POSTING_WINDOW_LOCAL;
  const match = trimmed.match(WINDOW_RE);
  if (!match) {
    throw new Error(
      `Invalid POSTING_WINDOW_LOCAL "${trimmed}". Expected 24h range "HH:MM-HH:MM" (e.g. "19:00-21:30").`,
    );
  }
  const startHour = Number(match[1]);
  const startMinute = Number(match[2]);
  const endHour = Number(match[3]);
  const endMinute = Number(match[4]);

  if (
    startHour < 0 ||
    startHour > 23 ||
    endHour < 0 ||
    endHour > 23 ||
    startMinute < 0 ||
    startMinute > 59 ||
    endMinute < 0 ||
    endMinute > 59
  ) {
    throw new Error(`Out-of-range time in POSTING_WINDOW_LOCAL "${trimmed}".`);
  }

  const startMinutes = startHour * 60 + startMinute;
  const endMinutes = endHour * 60 + endMinute;
  if (endMinutes <= startMinutes) {
    throw new Error(
      `Invalid POSTING_WINDOW_LOCAL "${trimmed}": end time must be after start time on the same local day.`,
    );
  }

  return {
    raw: `${String(startHour).padStart(2, '0')}:${String(startMinute).padStart(2, '0')}-${String(endHour).padStart(2, '0')}:${String(endMinute).padStart(2, '0')}`,
    startHour,
    startMinute,
    endHour,
    endMinute,
    startMinutes,
    endMinutes,
  };
}

export function validateTimeZone(raw: string | undefined): string {
  const tz = raw?.trim() || DEFAULT_POSTING_TIMEZONE;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(new Date(0));
    return tz;
  } catch {
    throw new Error(`Invalid IANA time zone "${tz}". Expected e.g. "Asia/Karachi".`);
  }
}

export function parseMaxPostsPerPlatformPerDay(raw: string | undefined): number {
  const trimmed = raw?.trim();
  if (!trimmed) return DEFAULT_MAX_POSTS_PER_PLATFORM_PER_DAY;
  const val = Number(trimmed);
  if (!Number.isInteger(val) || val < 1) {
    throw new Error(
      `Invalid MAX_POSTS_PER_PLATFORM_PER_DAY "${raw}". Expected a positive integer (e.g. 1).`,
    );
  }
  return val;
}

/**
 * Extracts wall-clock date/time components in any IANA time zone (default `Asia/Karachi`,
 * permanently UTC+5, DST-free) independently of the host OS timezone.
 */
export function getLocalDateTimeParts(
  utcMs: number,
  timeZone: string = DEFAULT_POSTING_TIMEZONE,
): LocalDateTimeParts {
  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const parts = fmt.formatToParts(new Date(utcMs));
  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== 'literal') {
      map[p.type] = p.value;
    }
  }
  const year = Number(map.year);
  const month = Number(map.month);
  const day = Number(map.day);
  const hour = Number(map.hour) % 24;
  const minute = Number(map.minute);
  const second = Number(map.second);
  const dateKey = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return { year, month, day, hour, minute, second, dateKey };
}

/**
 * Formats a UTC ISO timestamp in the given local time zone (e.g. `2026-12-02 19:08 PKT (Asia/Karachi)`).
 */
export function formatLocalDateTime(
  isoOrMs: string | number,
  timeZone: string = DEFAULT_POSTING_TIMEZONE,
): string {
  const ms = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(isoOrMs);
  if (!Number.isFinite(ms)) return String(isoOrMs);
  const p = getLocalDateTimeParts(ms, timeZone);
  const label = timeZone === 'Asia/Karachi' ? 'PKT' : timeZone;
  return `${p.dateKey} ${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')} ${label}`;
}

/**
 * Converts a local wall-clock date+time in `timeZone` into exact UTC epoch milliseconds.
 * Uses iterative offset refinement against `Intl.DateTimeFormat` so it is exact in
 * DST-free `Asia/Karachi` (UTC+5) and across DST zones regardless of host TZ.
 */
export function localDateTimeToUtcMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string = DEFAULT_POSTING_TIMEZONE,
): number {
  const targetAsUtc = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  let guess = targetAsUtc;
  for (let i = 0; i < 3; i += 1) {
    const local = getLocalDateTimeParts(guess, timeZone);
    const localAsUtc = Date.UTC(
      local.year,
      local.month - 1,
      local.day,
      local.hour,
      local.minute,
      local.second,
      0,
    );
    const diff = targetAsUtc - localAsUtc;
    if (diff === 0) break;
    guess += diff;
  }
  return guess;
}

export function addCalendarDays(
  year: number,
  month: number,
  day: number,
  deltaDays: number,
): { year: number; month: number; day: number; dateKey: string } {
  const d = new Date(Date.UTC(year, month - 1, day + deltaDays, 12, 0, 0));
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + 1;
  const dd = d.getUTCDate();
  return {
    year: y,
    month: m,
    day: dd,
    dateKey: `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(dd).padStart(2, '0')}`,
  };
}

export interface ComputeDueAtOptions {
  earliestIso: string;
  window: PostingWindow;
  timeZone?: string;
  /** Random number generator in [0, 1); injectable for deterministic tests */
  rng?: () => number;
  maxJitterMinutes?: number;
}

/**
 * Computes the next valid UTC timestamp inside `window` in `timeZone` at or after `earliestIso`,
 * adding small random jitter (default 0..15 min) while staying strictly inside the posting window.
 */
export function computeNextWindowSlotUtc(options: ComputeDueAtOptions): {
  dueAt: string;
  localDateKey: string;
  jitterMinutes: number;
} {
  const tz = validateTimeZone(options.timeZone);
  const earliestMs = Date.parse(options.earliestIso);
  if (!Number.isFinite(earliestMs)) {
    throw new Error(`Invalid earliestIso "${options.earliestIso}".`);
  }

  const windowSpan = options.window.endMinutes - options.window.startMinutes;
  const maxJitter = Math.max(
    0,
    Math.min(options.maxJitterMinutes ?? DEFAULT_JITTER_MAX_MINUTES, Math.max(0, windowSpan - 1)),
  );
  const rngVal = Math.max(0, Math.min(0.999999, (options.rng ?? Math.random)()));
  const rawJitter = maxJitter > 0 ? Math.floor(rngVal * (maxJitter + 1)) : 0;

  const local = getLocalDateTimeParts(earliestMs, tz);
  const localMinutes = local.hour * 60 + local.minute + local.second / 60;

  let targetYear = local.year;
  let targetMonth = local.month;
  let targetDay = local.day;
  let targetMinutes: number;
  let appliedJitter = rawJitter;

  if (localMinutes < options.window.startMinutes) {
    // Same local day at window start + jitter
    targetMinutes = Math.min(options.window.endMinutes - 1, options.window.startMinutes + rawJitter);
  } else if (localMinutes < options.window.endMinutes) {
    // Already inside the window: stay on same day >= earliestMs, clamped inside window
    const ceilMin = Math.ceil(localMinutes);
    const remaining = Math.max(0, options.window.endMinutes - 1 - ceilMin);
    appliedJitter = Math.min(rawJitter, remaining);
    targetMinutes = Math.min(options.window.endMinutes - 1, ceilMin + appliedJitter);
  } else {
    // Past window end -> next local day at window start + jitter
    const nextDay = addCalendarDays(local.year, local.month, local.day, 1);
    targetYear = nextDay.year;
    targetMonth = nextDay.month;
    targetDay = nextDay.day;
    targetMinutes = Math.min(options.window.endMinutes - 1, options.window.startMinutes + rawJitter);
  }

  const hour = Math.floor(targetMinutes / 60);
  const minute = targetMinutes % 60;
  let utcMs = localDateTimeToUtcMs(targetYear, targetMonth, targetDay, hour, minute, tz);

  // Guarantee utcMs >= earliestMs (handles sub-minute rounding)
  if (utcMs < earliestMs) {
    const nextMin = targetMinutes + 1;
    if (nextMin < options.window.endMinutes) {
      utcMs = localDateTimeToUtcMs(
        targetYear,
        targetMonth,
        targetDay,
        Math.floor(nextMin / 60),
        nextMin % 60,
        tz,
      );
    } else {
      const nextDay = addCalendarDays(targetYear, targetMonth, targetDay, 1);
      const rolledMin = Math.min(options.window.endMinutes - 1, options.window.startMinutes + rawJitter);
      utcMs = localDateTimeToUtcMs(
        nextDay.year,
        nextDay.month,
        nextDay.day,
        Math.floor(rolledMin / 60),
        rolledMin % 60,
        tz,
      );
      targetYear = nextDay.year;
      targetMonth = nextDay.month;
      targetDay = nextDay.day;
    }
  }

  return {
    dueAt: new Date(utcMs).toISOString(),
    localDateKey: `${String(targetYear).padStart(4, '0')}-${String(targetMonth).padStart(2, '0')}-${String(targetDay).padStart(2, '0')}`,
    jitterMinutes: appliedJitter,
  };
}

export interface ExistingScheduledSlot {
  platform: PlatformName;
  dueAt: string;
}

export interface PendingSlotRequest {
  platform: PlatformName;
  earliestIso: string;
  createdAt: string;
}

/**
 * Schedules a batch of candidate items oldest-first while enforcing:
 * 1. Each item lands inside `window` in `timeZone` (`Asia/Karachi`) with small random jitter.
 * 2. At most `maxPostsPerPlatformPerDay` items per `(platform, localDateKey)` across ALL repos
 *    (existing scheduled/published items + new items). Excess items slide to the next day.
 */
export function scheduleDueTimesWithDailyCap<T extends PendingSlotRequest>(
  requests: readonly T[],
  existingSlots: readonly ExistingScheduledSlot[],
  options: {
    window: PostingWindow;
    timeZone?: string;
    maxPostsPerPlatformPerDay?: number;
    rng?: () => number;
    maxJitterMinutes?: number;
  },
): Array<T & { dueAt: string; localDateKey: string; slidDays: number }> {
  const tz = validateTimeZone(options.timeZone);
  const cap = Math.max(1, options.maxPostsPerPlatformPerDay ?? DEFAULT_MAX_POSTS_PER_PLATFORM_PER_DAY);

  // Track occupied count per `${platform}|${localDateKey}` across ALL repos
  const counts = new Map<string, number>();
  const bump = (platform: PlatformName, dateKey: string) => {
    const k = `${platform}|${dateKey}`;
    counts.set(k, (counts.get(k) ?? 0) + 1);
  };
  const getCount = (platform: PlatformName, dateKey: string) =>
    counts.get(`${platform}|${dateKey}`) ?? 0;

  for (const slot of existingSlots) {
    const ms = Date.parse(slot.dueAt);
    if (!Number.isFinite(ms)) continue;
    const local = getLocalDateTimeParts(ms, tz);
    bump(slot.platform, local.dateKey);
  }

  // Sort oldest-first by createdAt, then earliestIso
  const indexed = requests.map((req, originalIndex) => ({ req, originalIndex }));
  indexed.sort((a, b) => {
    const cDiff = Date.parse(a.req.createdAt) - Date.parse(b.req.createdAt);
    if (Number.isFinite(cDiff) && cDiff !== 0) return cDiff;
    const eDiff = Date.parse(a.req.earliestIso) - Date.parse(b.req.earliestIso);
    if (Number.isFinite(eDiff) && eDiff !== 0) return eDiff;
    return a.originalIndex - b.originalIndex;
  });

  const results = new Array<T & { dueAt: string; localDateKey: string; slidDays: number }>(
    requests.length,
  );

  for (const { req, originalIndex } of indexed) {
    const initial = computeNextWindowSlotUtc({
      earliestIso: req.earliestIso,
      window: options.window,
      timeZone: tz,
      rng: options.rng,
      maxJitterMinutes: options.maxJitterMinutes,
    });

    let candidateDateKey = initial.localDateKey;
    let candidateDueAt = initial.dueAt;
    let slidDays = 0;

    while (getCount(req.platform, candidateDateKey) >= cap) {
      slidDays += 1;
      const [yStr, mStr, dStr] = candidateDateKey.split('-');
      const nextDay = addCalendarDays(Number(yStr), Number(mStr), Number(dStr), 1);
      const windowSpan = options.window.endMinutes - options.window.startMinutes;
      const maxJitter = Math.max(
        0,
        Math.min(options.maxJitterMinutes ?? DEFAULT_JITTER_MAX_MINUTES, Math.max(0, windowSpan - 1)),
      );
      const rngVal = Math.max(0, Math.min(0.999999, (options.rng ?? Math.random)()));
      const jitter = maxJitter > 0 ? Math.floor(rngVal * (maxJitter + 1)) : 0;
      const targetMin = Math.min(options.window.endMinutes - 1, options.window.startMinutes + jitter);
      const utcMs = localDateTimeToUtcMs(
        nextDay.year,
        nextDay.month,
        nextDay.day,
        Math.floor(targetMin / 60),
        targetMin % 60,
        tz,
      );
      candidateDateKey = nextDay.dateKey;
      candidateDueAt = new Date(utcMs).toISOString();
    }

    bump(req.platform, candidateDateKey);
    results[originalIndex] = {
      ...req,
      dueAt: candidateDueAt,
      localDateKey: candidateDateKey,
      slidDays,
    };
  }

  return results;
}
