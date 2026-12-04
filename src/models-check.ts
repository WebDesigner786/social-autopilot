import { DEFAULT_GEMINI_MODEL } from './env.js';
import { GEMINI_API_BASE } from './gemini.js';
import type { FetchLike } from './github.js';
import { redactErrorMessage, redactText } from './redact.js';
import { DEFAULT_GEMINI_TTS_MODEL } from './voice.js';

export type GeminiModelEnvLabel = 'GEMINI_MODEL' | 'GEMINI_FALLBACK_MODEL' | 'GEMINI_TTS_MODEL';

export interface GeminiModelCheckItem {
  label: GeminiModelEnvLabel;
  requestedModel: string | null;
  resolvedName?: string;
  skipped: boolean;
  httpStatus: number | null;
  ok: boolean;
  supportsGenerateContent: boolean | null;
  supportedGenerationMethods: string[];
  error?: string;
}

export interface GeminiModelsCheckReport {
  allOk: boolean;
  results: GeminiModelCheckItem[];
}

interface RawGeminiModelGetResponse {
  name?: string;
  displayName?: string;
  supportedGenerationMethods?: unknown;
  error?: { message?: string };
}

function normalizeModelId(model: string): string {
  return model.trim().replace(/^models\//i, '');
}

/**
 * Calls Gemini `models.get` (`GET /v1beta/models/<model>`) with `x-goog-api-key` header
 * (never placing the API key in the URL) and redacts any error text before returning.
 */
export async function checkSingleGeminiModel(
  label: GeminiModelEnvLabel,
  model: string | undefined,
  options: {
    apiKey: string;
    fetchFn?: FetchLike;
    timeoutMs?: number;
  },
): Promise<GeminiModelCheckItem> {
  const trimmed = model?.trim();
  if (!trimmed) {
    return {
      label,
      requestedModel: null,
      skipped: true,
      httpStatus: null,
      ok: true,
      supportsGenerateContent: null,
      supportedGenerationMethods: [],
    };
  }

  const bareId = normalizeModelId(trimmed);
  const url = `${GEMINI_API_BASE}/models/${encodeURIComponent(bareId)}`;
  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const extraSecrets = [options.apiKey];

  try {
    const response = await fetchFn(url, {
      method: 'GET',
      headers: {
        'x-goog-api-key': options.apiKey,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(timeoutMs),
    });

    const rawText = await response.text().catch(() => '');
    let parsed: RawGeminiModelGetResponse | null = null;
    if (rawText) {
      try {
        parsed = JSON.parse(rawText) as RawGeminiModelGetResponse;
      } catch {
        parsed = null;
      }
    }

    if (!response.ok) {
      const apiMsg = parsed?.error?.message || rawText.slice(0, 200) || response.statusText || 'HTTP error';
      return {
        label,
        requestedModel: bareId,
        skipped: false,
        httpStatus: response.status,
        ok: false,
        supportsGenerateContent: false,
        supportedGenerationMethods: [],
        error: redactText(apiMsg, process.env, extraSecrets),
      };
    }

    const methods = Array.isArray(parsed?.supportedGenerationMethods)
      ? parsed!.supportedGenerationMethods.filter((m): m is string => typeof m === 'string')
      : [];
    const supportsGenerateContent = methods.includes('generateContent');

    return {
      label,
      requestedModel: bareId,
      resolvedName: typeof parsed?.name === 'string' ? parsed.name : `models/${bareId}`,
      skipped: false,
      httpStatus: response.status,
      ok: true,
      supportsGenerateContent,
      supportedGenerationMethods: methods,
    };
  } catch (error) {
    return {
      label,
      requestedModel: bareId,
      skipped: false,
      httpStatus: null,
      ok: false,
      supportsGenerateContent: false,
      supportedGenerationMethods: [],
      error: redactErrorMessage(error, process.env, extraSecrets),
    };
  }
}

export async function checkConfiguredGeminiModels(options: {
  apiKey?: string;
  geminiModel?: string;
  geminiFallbackModel?: string;
  geminiTtsModel?: string;
  fetchFn?: FetchLike;
  timeoutMs?: number;
}): Promise<GeminiModelsCheckReport> {
  const apiKey = options.apiKey?.trim();
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not set in environment; cannot query Gemini models.get.');
  }

  const targets: Array<{ label: GeminiModelEnvLabel; model?: string }> = [
    { label: 'GEMINI_MODEL', model: options.geminiModel?.trim() || DEFAULT_GEMINI_MODEL },
    { label: 'GEMINI_FALLBACK_MODEL', model: options.geminiFallbackModel?.trim() || undefined },
    { label: 'GEMINI_TTS_MODEL', model: options.geminiTtsModel?.trim() || DEFAULT_GEMINI_TTS_MODEL },
  ];

  const results: GeminiModelCheckItem[] = [];
  for (const target of targets) {
    results.push(
      await checkSingleGeminiModel(target.label, target.model, {
        apiKey,
        fetchFn: options.fetchFn,
        timeoutMs: options.timeoutMs,
      }),
    );
  }

  const allOk = results.every((r) => r.skipped || r.ok);
  return { allOk, results };
}

export function formatGeminiModelsCheckReport(report: GeminiModelsCheckReport): string {
  const lines: string[] = ['=== Gemini Models Check (models.get) ==='];
  for (const item of report.results) {
    if (item.skipped) {
      lines.push(`- ${item.label}: (unset - skipped)`);
      continue;
    }
    const statusText = item.httpStatus !== null ? `HTTP ${item.httpStatus}` : 'NETWORK_ERROR';
    const genContentText = item.supportsGenerateContent ? 'yes' : 'no';
    const nameDisplay = item.resolvedName ? `${item.requestedModel} (${item.resolvedName})` : item.requestedModel;
    const methodsDisplay =
      item.supportedGenerationMethods.length > 0
        ? ` | methods=[${item.supportedGenerationMethods.join(', ')}]`
        : '';
    const errDisplay = item.error ? ` | error=${item.error}` : '';
    lines.push(
      `- ${item.label}: ${nameDisplay} | ${statusText} | generateContent=${genContentText}${methodsDisplay}${errDisplay}`,
    );
  }
  lines.push(`Overall: ${report.allOk ? 'OK' : 'FAILED'}`);
  return `${lines.join('\n')}\n`;
}
