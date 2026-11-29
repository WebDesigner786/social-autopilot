import { redactText } from '../redact.js';

export const META_GRAPH_BASE = 'https://graph.facebook.com';
export const META_GRAPH_VIDEO_BASE = 'https://graph-video.facebook.com';
export const DEFAULT_META_GRAPH_VERSION = 'v27.0';

export interface MetaGraphApiErrorBody {
  error?: {
    message?: string;
    type?: string;
    code?: number;
    error_subcode?: number;
    error_user_title?: string;
    error_user_msg?: string;
    fbtrace_id?: string;
  };
}

export function getMetaGraphVersion(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.META_GRAPH_VERSION?.trim();
  if (!raw) {
    return DEFAULT_META_GRAPH_VERSION;
  }
  if (/^v\d+\.\d+$/.test(raw)) {
    return raw;
  }
  if (/^\d+\.\d+$/.test(raw)) {
    return `v${raw}`;
  }
  return DEFAULT_META_GRAPH_VERSION;
}

export function buildMetaGraphUrl(
  version: string,
  endpointPath: string,
  query?: Record<string, string>,
): string {
  const cleanPath = endpointPath.replace(/^\/+/, '');
  const url = new URL(`${META_GRAPH_BASE}/${version}/${cleanPath}`);
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      url.searchParams.set(key, value);
    }
  }
  return url.toString();
}

export function buildMetaGraphVideoUrl(
  version: string,
  endpointPath: string,
  query?: Record<string, string>,
): string {
  const cleanPath = endpointPath.replace(/^\/+/, '');
  const url = new URL(`${META_GRAPH_VIDEO_BASE}/${version}/${cleanPath}`);
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      url.searchParams.set(key, value);
    }
  }
  return url.toString();
}

export function maskSecret(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length <= 8) {
    return '****';
  }
  return `${trimmed.slice(0, 4)}...${trimmed.slice(-4)}`;
}

export function redactSecrets(
  text: string,
  secrets: readonly (string | undefined)[],
  env: NodeJS.ProcessEnv = process.env,
): string {
  return redactText(text, env, secrets);
}

export function extractMetaErrorDetails(
  parsed: MetaGraphApiErrorBody,
  secrets: readonly (string | undefined)[] = [],
): { code: string; subcode: string; message: string } | null {
  const err = parsed.error;
  if (!err) {
    return null;
  }

  const code = err.code !== undefined ? String(err.code) : 'unknown';
  const subcode = err.error_subcode !== undefined ? String(err.error_subcode) : 'none';
  const parts = [err.message, err.error_user_title, err.error_user_msg]
    .filter((part): part is string => typeof part === 'string' && part.trim().length > 0)
    .map((part) => part.trim());

  const combined = parts.length > 0 ? parts.join(' — ') : 'Unknown Meta Graph API error';
  return {
    code,
    subcode,
    message: redactSecrets(combined, secrets),
  };
}

export async function formatMetaGraphError(
  step: string,
  response: Response,
  secrets: readonly (string | undefined)[] = [],
): Promise<Error> {
  let rawBody = '';
  try {
    rawBody = await response.text();
  } catch {
    // Ignore body read error
  }

  if (rawBody.trim()) {
    try {
      const parsed = JSON.parse(rawBody) as MetaGraphApiErrorBody;
      const details = extractMetaErrorDetails(parsed, secrets);
      if (details) {
        return new Error(
          `Meta ${step} failed (HTTP ${response.status}, code=${details.code}, subcode=${details.subcode}): ${details.message}`,
        );
      }
    } catch {
      // Non-JSON response body
    }

    const safeSnippet = redactSecrets(rawBody.trim().slice(0, 200), secrets);
    return new Error(`Meta ${step} failed with HTTP ${response.status}: ${safeSnippet}`);
  }

  return new Error(`Meta ${step} failed with HTTP ${response.status}.`);
}
