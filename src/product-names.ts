/**
 * Exact product names per repo (brand/product-names.json), e.g. nust-concordia-app ->
 * "NUST Concordia Central". Used in narration prompts and validation (allowed Latin tokens in Urdu),
 * the copy prompt, card/video titles and template copy. A missing or broken file means "no override".
 */
import { existsSync, readFileSync } from 'node:fs';

export const DEFAULT_PRODUCT_NAMES_FILE = 'brand/product-names.json';

const cache = new Map<string, Record<string, string>>();

export function loadProductNames(file: string = DEFAULT_PRODUCT_NAMES_FILE): Record<string, string> {
  const hit = cache.get(file);
  if (hit) return hit;
  let names: Record<string, string> = {};
  try {
    if (existsSync(file)) {
      const raw = JSON.parse(readFileSync(file, 'utf8')) as { names?: Record<string, unknown> };
      for (const [k, v] of Object.entries(raw.names ?? {})) {
        if (typeof v === 'string' && v.trim()) names[k.trim().toLowerCase()] = v.trim();
      }
    }
  } catch {
    names = {};
  }
  cache.set(file, names);
  return names;
}

export function getProductName(repoName: string, file?: string): string | undefined {
  const key = (repoName.includes('/') ? repoName.split('/').pop()! : repoName).trim().toLowerCase();
  return loadProductNames(file)[key];
}
