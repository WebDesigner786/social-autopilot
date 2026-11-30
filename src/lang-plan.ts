import { PLATFORM_NAMES, type PlatformName } from './platforms/types.js';

export const VARIANT_LANGS = ['en', 'ur'] as const;
export type VariantLang = (typeof VARIANT_LANGS)[number];

export type LanguagePlan = Record<PlatformName, VariantLang[]>;

export const DEFAULT_LANG_PLAN: Readonly<Record<PlatformName, readonly VariantLang[]>> = {
  linkedin: ['en'],
  facebook: ['ur'],
  instagram: ['ur'],
  x: ['en'],
  youtube: ['ur'],
};

export const DEFAULT_SECOND_WAVE_DELAY_HOURS = 60;
export const DEFAULT_SECOND_WAVE_PLATFORMS = 'linkedin,facebook,instagram';

const VALID_PLATFORM_SET = new Set<string>(PLATFORM_NAMES);

export function normalizeVariantLang(raw: string): VariantLang {
  const cleaned = raw.trim().toLowerCase();
  if (cleaned === 'en' || cleaned === 'english' || cleaned === 'en-us' || cleaned === 'en-gb') {
    return 'en';
  }
  if (
    cleaned === 'ur' ||
    cleaned === 'urdu' ||
    cleaned === 'ur-pk' ||
    cleaned === 'roman-ur' ||
    cleaned === 'roman-urdu'
  ) {
    return 'ur';
  }
  throw new Error(`Unsupported variant language "${raw}". Supported languages: en, ur.`);
}

export function getAlternateVariantLang(lang: VariantLang): VariantLang {
  return lang === 'en' ? 'ur' : 'en';
}

export function parseSecondWaveDelayHours(raw: string | undefined): number {
  const trimmed = raw?.trim();
  if (!trimmed) {
    return DEFAULT_SECOND_WAVE_DELAY_HOURS;
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(
      `Invalid SECOND_WAVE_DELAY_HOURS "${raw}". Expected a positive number of hours (e.g. 24).`,
    );
  }
  return value;
}

export function parseSecondWavePlatforms(raw: string | undefined): PlatformName[] {
  const trimmed = raw?.trim();
  if (!trimmed || trimmed.toLowerCase() === 'none' || trimmed.toLowerCase() === 'off') {
    return [];
  }
  if (trimmed.toLowerCase() === 'all') {
    return [...PLATFORM_NAMES];
  }

  const out: PlatformName[] = [];
  const seen = new Set<PlatformName>();
  for (const part of trimmed.split(',')) {
    const token = part.trim().toLowerCase();
    if (!token) continue;
    if (!VALID_PLATFORM_SET.has(token)) {
      throw new Error(
        `Unsupported platform "${part.trim()}" in SECOND_WAVE_PLATFORMS. Supported platforms: ${PLATFORM_NAMES.join(', ')}.`,
      );
    }
    const platform = token as PlatformName;
    if (!seen.has(platform)) {
      seen.add(platform);
      out.push(platform);
    }
  }
  return out;
}

export function cloneDefaultLangPlan(): LanguagePlan {
  return {
    linkedin: [...DEFAULT_LANG_PLAN.linkedin],
    facebook: [...DEFAULT_LANG_PLAN.facebook],
    instagram: [...DEFAULT_LANG_PLAN.instagram],
    x: [...DEFAULT_LANG_PLAN.x],
    youtube: [...DEFAULT_LANG_PLAN.youtube],
  };
}

/**
 * Parses `LANG_PLAN` JSON (with sane defaults) and optionally merges `SECOND_WAVE_PLATFORMS`
 * by appending the alternate language as Wave 2 for any listed platform that only has 1 language.
 */
export function parseLangPlan(
  rawJson: string | undefined,
  secondWavePlatformsRaw?: string,
): LanguagePlan {
  const plan = cloneDefaultLangPlan();
  const trimmed = rawJson?.trim();

  if (trimmed) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      throw new Error(`Invalid LANG_PLAN JSON: ${msg}`);
    }

    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new Error(
        'Invalid LANG_PLAN: expected a JSON object mapping platform names to language arrays, e.g. {"linkedin":["en"],"facebook":["ur"],"instagram":["ur"]}.',
      );
    }

    for (const [rawPlatform, rawLangs] of Object.entries(parsed as Record<string, unknown>)) {
      const platformKey = rawPlatform.trim().toLowerCase();
      if (!VALID_PLATFORM_SET.has(platformKey)) {
        throw new Error(
          `Unknown platform "${rawPlatform}" in LANG_PLAN. Supported platforms: ${PLATFORM_NAMES.join(', ')}.`,
        );
      }
      const list = Array.isArray(rawLangs)
        ? rawLangs
        : typeof rawLangs === 'string'
          ? [rawLangs]
          : null;
      if (!list || list.length === 0) {
        throw new Error(
          `Invalid language list for "${rawPlatform}" in LANG_PLAN: expected a non-empty array of "en" and/or "ur".`,
        );
      }

      const deduped: VariantLang[] = [];
      for (const item of list) {
        if (typeof item !== 'string') {
          throw new Error(`Invalid language entry for "${rawPlatform}" in LANG_PLAN: expected string.`);
        }
        const normalized = normalizeVariantLang(item);
        if (!deduped.includes(normalized)) {
          deduped.push(normalized);
        }
      }
      plan[platformKey as PlatformName] = deduped;
    }
  }

  const secondWavePlatforms = parseSecondWavePlatforms(secondWavePlatformsRaw);
  for (const platform of secondWavePlatforms) {
    const existing = plan[platform];
    if (existing.length === 1) {
      const alt = getAlternateVariantLang(existing[0]!);
      if (!existing.includes(alt)) {
        existing.push(alt);
      }
    }
  }

  return plan;
}

export function addHoursIso(baseIso: string, hours: number): string {
  const baseMs = Date.parse(baseIso);
  const safeBaseMs = Number.isFinite(baseMs) ? baseMs : Date.now();
  return new Date(safeBaseMs + Math.round(hours * 60 * 60 * 1000)).toISOString();
}

export interface ActivePlatformVariantAssignment {
  platform: PlatformName;
  lang: VariantLang;
  wave: number;
  scheduledFor: 'now';
  source: 'wave-1' | 'retry' | 'second-wave';
}

export interface PlannedWave2QueueItem {
  platform: PlatformName;
  lang: VariantLang;
  wave: number;
  notBefore: string;
  delayHours: number;
}

export interface ResolvedRunLanguagePlan {
  plan: LanguagePlan;
  secondWaveDelayHours: number;
  /** At most ONE variant per platform will ever be active in a single run. */
  activeAssignments: ActivePlatformVariantAssignment[];
  /** Second-wave posts that will be queued (or are already queued) for a later run. */
  queuedWave2: PlannedWave2QueueItem[];
  /** Ordered distinct variant languages required for this run's activeAssignments. */
  requiredLanguages: VariantLang[];
}

export interface QueuedVariantRef {
  platform: PlatformName;
  lang: VariantLang;
  notBefore: string;
  queuedAt: string;
  wave: number;
}

/**
 * Resolves which (platform, lang) assignments run NOW vs which get queued for a later wave.
 * Enforces the safety invariant: NEVER schedules two language variants to the same platform
 * in the same run.
 */
export function resolveRunLanguagePlan(options: {
  enabledPlatforms: readonly PlatformName[];
  langPlan: LanguagePlan;
  secondWaveDelayHours: number;
  nowIso: string;
  selectionReason: 'new-candidate' | 'retry-failed-platforms' | 'second-wave' | 'forced';
  existingQueue?: readonly QueuedVariantRef[];
  failedVariants?: ReadonlyArray<{ platform: PlatformName; lang: VariantLang }>;
  isVariantSucceeded: (platform: PlatformName, lang: VariantLang) => boolean;
}): ResolvedRunLanguagePlan {
  const {
    enabledPlatforms,
    langPlan,
    secondWaveDelayHours,
    nowIso,
    selectionReason,
    existingQueue = [],
    failedVariants = [],
    isVariantSucceeded,
  } = options;

  const nowMs = Date.parse(nowIso);
  const activeAssignments: ActivePlatformVariantAssignment[] = [];
  const queuedWave2: PlannedWave2QueueItem[] = [];
  const activePlatforms = new Set<PlatformName>();

  const queueByPlatform = new Map<PlatformName, QueuedVariantRef[]>();
  for (const q of existingQueue) {
    if (isVariantSucceeded(q.platform, q.lang)) continue;
    const list = queueByPlatform.get(q.platform) ?? [];
    list.push(q);
    queueByPlatform.set(q.platform, list);
  }

  const failedByPlatform = new Map<PlatformName, VariantLang[]>();
  for (const f of failedVariants) {
    if (isVariantSucceeded(f.platform, f.lang)) continue;
    const list = failedByPlatform.get(f.platform) ?? [];
    if (!list.includes(f.lang)) list.push(f.lang);
    failedByPlatform.set(f.platform, list);
  }

  for (const platform of enabledPlatforms) {
    const plannedLangs = langPlan[platform] ?? DEFAULT_LANG_PLAN[platform];
    const pendingQueued = (queueByPlatform.get(platform) ?? []).sort(
      (a, b) => Date.parse(a.notBefore) - Date.parse(b.notBefore),
    );
    const failedLangs = failedByPlatform.get(platform) ?? [];

    if (selectionReason === 'second-wave') {
      const dueItem = pendingQueued.find((q) => {
        const ts = Date.parse(q.notBefore);
        return Number.isFinite(ts) && ts <= nowMs;
      });
      if (dueItem) {
        activeAssignments.push({
          platform,
          lang: dueItem.lang,
          wave: dueItem.wave,
          scheduledFor: 'now',
          source: 'second-wave',
        });
        activePlatforms.add(platform);
        const langIdx = plannedLangs.indexOf(dueItem.lang);
        const nextLang = langIdx >= 0 ? plannedLangs[langIdx + 1] : undefined;
        if (nextLang && !isVariantSucceeded(platform, nextLang)) {
          queuedWave2.push({
            platform,
            lang: nextLang,
            wave: dueItem.wave + 1,
            notBefore: addHoursIso(nowIso, secondWaveDelayHours),
            delayHours: secondWaveDelayHours,
          });
        }
      }
      // Preserve any not-yet-due queued entries for visibility
      for (const futureItem of pendingQueued) {
        if (activePlatforms.has(platform) && futureItem.lang === activeAssignments.find((a) => a.platform === platform)?.lang) {
          continue;
        }
        const ts = Date.parse(futureItem.notBefore);
        if (Number.isFinite(ts) && ts > nowMs) {
          queuedWave2.push({
            platform,
            lang: futureItem.lang,
            wave: futureItem.wave,
            notBefore: futureItem.notBefore,
            delayHours: secondWaveDelayHours,
          });
        }
      }
      continue;
    }

    if (selectionReason === 'retry-failed-platforms') {
      const retryLang = failedLangs[0];
      if (retryLang) {
        const waveIdx = plannedLangs.indexOf(retryLang);
        const wave = waveIdx >= 0 ? waveIdx + 1 : 1;
        activeAssignments.push({
          platform,
          lang: retryLang,
          wave,
          scheduledFor: 'now',
          source: 'retry',
        });
        activePlatforms.add(platform);
        const nextLang = waveIdx >= 0 ? plannedLangs[waveIdx + 1] : undefined;
        if (
          nextLang &&
          !isVariantSucceeded(platform, nextLang) &&
          !pendingQueued.some((q) => q.lang === nextLang)
        ) {
          queuedWave2.push({
            platform,
            lang: nextLang,
            wave: wave + 1,
            notBefore: addHoursIso(nowIso, secondWaveDelayHours),
            delayHours: secondWaveDelayHours,
          });
        }
      }
      for (const futureItem of pendingQueued) {
        queuedWave2.push({
          platform,
          lang: futureItem.lang,
          wave: futureItem.wave,
          notBefore: futureItem.notBefore,
          delayHours: secondWaveDelayHours,
        });
      }
      continue;
    }

    // new-candidate or forced:
    // 1. Prefer any failed variant first, then any due queued item, then first unsucceeded planned wave.
    const failedFirst = failedLangs[0];
    if (failedFirst) {
      const idx = plannedLangs.indexOf(failedFirst);
      const wave = idx >= 0 ? idx + 1 : 1;
      activeAssignments.push({
        platform,
        lang: failedFirst,
        wave,
        scheduledFor: 'now',
        source: 'retry',
      });
      activePlatforms.add(platform);
      const nextLang = idx >= 0 ? plannedLangs[idx + 1] : undefined;
      if (nextLang && !isVariantSucceeded(platform, nextLang)) {
        queuedWave2.push({
          platform,
          lang: nextLang,
          wave: wave + 1,
          notBefore: addHoursIso(nowIso, secondWaveDelayHours),
          delayHours: secondWaveDelayHours,
        });
      }
      continue;
    }

    const dueItem = pendingQueued.find((q) => {
      const ts = Date.parse(q.notBefore);
      return Number.isFinite(ts) && ts <= nowMs;
    });
    if (dueItem) {
      activeAssignments.push({
        platform,
        lang: dueItem.lang,
        wave: dueItem.wave,
        scheduledFor: 'now',
        source: 'second-wave',
      });
      activePlatforms.add(platform);
      continue;
    }

    // Find first planned language not yet succeeded
    let pickedIdx = -1;
    for (let i = 0; i < plannedLangs.length; i += 1) {
      const lang = plannedLangs[i]!;
      if (!isVariantSucceeded(platform, lang)) {
        // Check if this language is already queued for the future
        const queuedFuture = pendingQueued.find((q) => q.lang === lang);
        if (queuedFuture && Date.parse(queuedFuture.notBefore) > nowMs && selectionReason !== 'forced') {
          queuedWave2.push({
            platform,
            lang: queuedFuture.lang,
            wave: queuedFuture.wave,
            notBefore: queuedFuture.notBefore,
            delayHours: secondWaveDelayHours,
          });
          break;
        }
        pickedIdx = i;
        break;
      }
    }

    if (pickedIdx >= 0) {
      const activeLang = plannedLangs[pickedIdx]!;
      activeAssignments.push({
        platform,
        lang: activeLang,
        wave: pickedIdx + 1,
        scheduledFor: 'now',
        source: pickedIdx === 0 ? 'wave-1' : 'second-wave',
      });
      activePlatforms.add(platform);

      // Queue ONLY the next unsucceeded language (never post two variants to same platform in one run)
      for (let j = pickedIdx + 1; j < plannedLangs.length; j += 1) {
        const laterLang = plannedLangs[j]!;
        if (isVariantSucceeded(platform, laterLang)) continue;
        const existingFuture = pendingQueued.find((q) => q.lang === laterLang);
        queuedWave2.push({
          platform,
          lang: laterLang,
          wave: j + 1,
          notBefore: existingFuture?.notBefore ?? addHoursIso(nowIso, secondWaveDelayHours * (j - pickedIdx)),
          delayHours: secondWaveDelayHours * (j - pickedIdx),
        });
      }
    }
  }

  // Deduplicate requiredLanguages preserving stable order (en before ur if both, or order of appearance)
  const requiredLanguages: VariantLang[] = [];
  for (const a of activeAssignments) {
    if (!requiredLanguages.includes(a.lang)) {
      requiredLanguages.push(a.lang);
    }
  }

  return {
    plan: langPlan,
    secondWaveDelayHours,
    activeAssignments,
    queuedWave2,
    requiredLanguages,
  };
}
