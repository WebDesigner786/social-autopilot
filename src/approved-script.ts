import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  generateNarrationScript,
  SCRIPT_SOURCES,
  validateNarrationScript,
  type GenerateScriptOptions,
  type GenerateScriptResult,
  type NarrationScript,
  type NarrationScriptInput,
  type ScriptSource,
  type VoiceLanguage,
} from './script.js';

/**
 * Committed, human-approved narration scripts: brand/approved-scripts/<repo>/<lang>.json.
 * Part of the repo (not gitignored) so GitHub Actions runners use the same approved text.
 */
export const DEFAULT_APPROVED_SCRIPTS_DIR = 'brand/approved-scripts';

const SAFE_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;

export interface PinnedScriptFile {
  repo?: string;
  language?: string;
  approvedAt?: string;
  scriptSource?: string;
  briefHash?: string;
  script: unknown;
}

export interface LoadedPinnedScript {
  path: string;
  file: PinnedScriptFile;
}

export function getPinnedScriptPath(
  repoName: string,
  language: VoiceLanguage,
  dir: string = DEFAULT_APPROVED_SCRIPTS_DIR,
): string {
  const repo = repoName.trim().toLowerCase();
  if (!SAFE_SEGMENT_RE.test(repo) || repo === '.' || repo === '..') {
    throw new Error(`Invalid repository name "${repoName}" for approved script lookup.`);
  }
  return path.join(dir, repo, `${language}.json`);
}

/** Returns the pinned approved script file for repo+lang, or null when none is committed. */
export async function loadPinnedApprovedScript(
  repoName: string,
  language: VoiceLanguage,
  dir: string = DEFAULT_APPROVED_SCRIPTS_DIR,
): Promise<LoadedPinnedScript | null> {
  const filePath = getPinnedScriptPath(repoName, language, dir);
  let raw: string;
  try {
    raw = await readFile(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new Error(`Could not read pinned approved script ${filePath}: ${(error as Error).message}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`Pinned approved script ${filePath} is not valid JSON: ${(error as Error).message}`);
  }
  if (typeof parsed !== 'object' || parsed === null || !('script' in parsed)) {
    throw new Error(`Pinned approved script ${filePath} must be an object with a "script" field.`);
  }
  return { path: filePath, file: parsed as PinnedScriptFile };
}

export interface ResolveNarrationScriptOptions {
  /** Skip the pinned approved script and generate a fresh one (--regen-script / --regen). */
  bypassPinned?: boolean;
  approvedScriptsDir?: string;
  /** Current brief hash; a mismatch with the pinned file only logs a warning. */
  briefHash?: string;
  logger?: (message: string) => void;
}

export type ResolvedNarrationScript = GenerateScriptResult & {
  pinned: boolean;
  pinnedPath?: string;
};

function toScriptSource(raw: string | undefined): ScriptSource {
  return (SCRIPT_SOURCES as readonly string[]).includes(raw ?? '') ? (raw as ScriptSource) : 'gemini';
}

/**
 * Uses the committed approved script for repo+lang when present (zero Gemini calls), otherwise
 * generates one with Gemini. The pinned script still runs through `validateNarrationScript`;
 * a validation failure throws instead of silently regenerating.
 */
export async function resolveNarrationScript(
  input: NarrationScriptInput,
  generateOptions: GenerateScriptOptions,
  options: ResolveNarrationScriptOptions = {},
): Promise<ResolvedNarrationScript> {
  const language = input.language ?? 'en';
  const logger = options.logger ?? ((msg: string) => console.error(msg));
  const pinned = await loadPinnedApprovedScript(input.repoName, language, options.approvedScriptsDir);

  if (pinned && options.bypassPinned) {
    logger(`[script:${language}] ignoring pinned approved script ${pinned.path} (--regen-script/--regen); generating a new script`);
  }

  if (pinned && !options.bypassPinned) {
    const speakingWpm = generateOptions.speakingWpm ?? input.speakingWpm;
    const validated = validateNarrationScript(pinned.file.script, { ...input, language, speakingWpm });
    if (!validated.success) {
      throw new Error(
        `Pinned approved script ${pinned.path} failed validation: ${validated.errors.join('; ')}. Fix the file, or pass --regen-script to generate a new script.`,
      );
    }
    logger(`[script:${language}] using pinned approved script (${pinned.path})`);
    if (options.briefHash && pinned.file.briefHash && pinned.file.briefHash !== options.briefHash) {
      logger(
        `[script:${language}] WARNING: pinned approved script briefHash ${pinned.file.briefHash} differs from the current brief (${options.briefHash}); using the pinned script anyway. Review it, or pass --regen-script to regenerate.`,
      );
    }
    const script: NarrationScript = validated.data;
    return {
      script,
      source: 'gemini',
      scriptSource: toScriptSource(pinned.file.scriptSource),
      model: 'pinned-approved-script',
      attempts: 0,
      pinned: true,
      pinnedPath: pinned.path,
    };
  }

  const generated = await generateNarrationScript(input, generateOptions);
  return { ...generated, pinned: false };
}
