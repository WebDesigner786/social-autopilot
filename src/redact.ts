const SECRET_ENV_KEY_RE = /(?:TOKEN|SECRET|API_KEY|PASSWORD|PASSWD|CREDENTIAL|AUTH|PRIVATE_KEY)/i;

const REDACTION_PATTERNS: ReadonlyArray<{ pattern: RegExp; replacement: string }> = [
  // Authorization headers and Bearer tokens
  {
    pattern: /(authorization\s*[:=]\s*)(?:bearer|basic|token)\s+[^\s"',;}\]]+/gi,
    replacement: '$1[REDACTED]',
  },
  {
    pattern: /\b(Bearer\s+)[A-Za-z0-9._~+|/=-]{8,}/gi,
    replacement: '$1[REDACTED]',
  },
  // Gemini API key header
  {
    pattern: /(x-goog-api-key\s*[:=]\s*['"]?)[^\s"',;}\]]+/gi,
    replacement: '$1[REDACTED]',
  },
  // Telegram Bot API URLs and raw bot tokens
  {
    pattern: /(https?:\/\/api\.telegram\.org\/)bot[^/\s"'<>]+/gi,
    replacement: '$1bot[REDACTED]',
  },
  {
    pattern: /\bbot\d+:[A-Za-z0-9_-]{10,}\b/g,
    replacement: 'bot[REDACTED]',
  },
  // Sensitive query-string parameters
  {
    pattern:
      /([?&](?:access_token|input_token|fb_exchange_token|client_secret|key|api_key|token|auth)=)[^&\s"'<>]+/gi,
    replacement: '$1[REDACTED]',
  },
  // Sensitive JSON fields, e.g. {"access_token":"..."} in an API error body (QA 2026-12-22)
  {
    pattern:
      /("(?:access_token|refresh_token|id_token|client_secret|api_key|token)"\s*:\s*")[^"]*"/gi,
    replacement: '$1[REDACTED]"',
  },
  // Common provider token prefixes (GitHub, Google AI, Meta)
  {
    pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{16,}\b/g,
    replacement: '[REDACTED]',
  },
  {
    pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
    replacement: '[REDACTED]',
  },
  {
    pattern: /\bAIza[0-9A-Za-z_-]{20,}\b/g,
    replacement: '[REDACTED]',
  },
  {
    pattern: /\bEAA[A-Za-z0-9]{16,}\b/g,
    replacement: '[REDACTED]',
  },
];

export function collectSecretValuesFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const values: string[] = [];
  for (const [key, value] of Object.entries(env)) {
    if (!SECRET_ENV_KEY_RE.test(key)) continue;
    const trimmed = value?.trim();
    if (trimmed && trimmed.length >= 6) {
      values.push(trimmed);
    }
  }
  return values;
}

export function redactText(
  text: string,
  env: NodeJS.ProcessEnv = process.env,
  extraSecrets: readonly (string | undefined)[] = [],
): string {
  if (!text) return text;

  let sanitized = text;

  const candidates = new Set<string>();
  for (const secret of collectSecretValuesFromEnv(env)) {
    candidates.add(secret);
  }
  for (const secret of extraSecrets) {
    const trimmed = secret?.trim();
    if (trimmed && trimmed.length >= 4) {
      candidates.add(trimmed);
    }
  }

  // Sort longest first so compound tokens (e.g. appId|appSecret) are replaced cleanly
  const sortedSecrets = [...candidates].sort((a, b) => b.length - a.length);
  for (const secret of sortedSecrets) {
    sanitized = sanitized.split(secret).join('[REDACTED]');
    const encoded = encodeURIComponent(secret);
    if (encoded !== secret && encoded.length >= 4) {
      sanitized = sanitized.split(encoded).join('[REDACTED]');
    }
  }

  for (const { pattern, replacement } of REDACTION_PATTERNS) {
    sanitized = sanitized.replace(pattern, replacement);
  }

  return sanitized;
}

export function redactErrorMessage(
  error: unknown,
  env: NodeJS.ProcessEnv = process.env,
  extraSecrets: readonly (string | undefined)[] = [],
): string {
  const raw = error instanceof Error ? error.message : String(error);
  return redactText(raw, env, extraSecrets);
}
