import { ApiError, errorMessage } from '@/api/errors';
import type { AiTestResult } from '@/api/types';
import { t } from '@/i18n';

export type AiFailureCategory =
  | 'validation'
  | 'provider'
  | 'response'
  | 'timeout'
  | 'offline'
  | 'notConfigured'
  | 'keyStore'
  | 'unknown';

export type AiTestOutcome = {
  ok: boolean;
  category: AiFailureCategory | 'ok';
  text: string;
};

/** Maps the existing backend/frontend error codes onto the categories the settings page shows. */
export function classifyAiErrorCode(code: string | null | undefined): AiFailureCategory {
  switch (code) {
    case 'VALIDATION':
    case 'INVALID_REQUEST':
    case 'VALIDATION_FAILED':
      return 'validation';
    case 'AI_PROVIDER_ERROR':
      return 'provider';
    case 'AI_RESPONSE_INVALID':
      return 'response';
    case 'AI_TIMEOUT':
      return 'timeout';
    case 'AI_OFFLINE':
      return 'offline';
    case 'AI_NOT_CONFIGURED':
      return 'notConfigured';
    case 'AI_API_KEY_STORE_FAILED':
      return 'keyStore';
    default:
      return 'unknown';
  }
}

/** Removes the typed API Key from any display string as a defense-in-depth measure. */
export function redactSecret(text: string, secret?: string): string {
  const trimmed = secret?.trim();
  if (!trimmed) return text;
  return text.split(trimmed).join('••••');
}

function categoryLabel(category: AiFailureCategory): string {
  return t(`settings.ai.category.${category}`);
}

function errorDetail(error: unknown): string {
  const err = ApiError.from(error);
  if (
    (err.code === 'VALIDATION' || err.code === 'INVALID_REQUEST' || err.code === 'VALIDATION_FAILED') &&
    err.message &&
    err.message !== err.code
  ) {
    // Backend validation messages describe the rejected field (e.g. URL rules) and never contain secrets.
    return err.message;
  }
  return errorMessage(err);
}

/** Formats a save/clear failure; `secret` is only used to redact accidental echoes. */
export function describeAiSaveError(error: unknown, secret?: string): string {
  const err = ApiError.from(error);
  const category = classifyAiErrorCode(err.code);
  if (category === 'notConfigured' || category === 'offline' || category === 'keyStore') {
    return t(`settings.ai.error.${category}`);
  }
  const detail = redactSecret(errorDetail(err), secret);
  if (category === 'unknown') return redactSecret(errorMessage(err), secret);
  return t(`settings.ai.error.${category}`, { detail });
}

/** Formats the `ai_test` command response (`ok=false` carries `errorCode` + fixed message). */
export function describeAiTestResult(result: AiTestResult): AiTestOutcome {
  if (result.ok) {
    const message = result.message || t('settings.ai.category.ok');
    if (typeof result.latencyMs === 'number') {
      return {
        ok: true,
        category: 'ok',
        text: t('settings.ai.testOkLatency', { message, latency: result.latencyMs }),
      };
    }
    return { ok: true, category: 'ok', text: t('settings.ai.testOk', { message }) };
  }
  const category = classifyAiErrorCode(result.errorCode);
  if (category === 'notConfigured' || category === 'offline' || category === 'keyStore') {
    return { ok: false, category, text: t(`settings.ai.error.${category}`) };
  }
  const detail =
    result.message ||
    (result.errorCode
      ? errorMessage({ code: result.errorCode, message: result.errorCode, retryable: false })
      : t('settings.ai.category.unknown'));
  return { ok: false, category, text: `${categoryLabel(category)}：${detail}` };
}

/** Formats a command-level failure thrown by `ai_test` (e.g. AI_NOT_CONFIGURED / AI_OFFLINE). */
export function describeAiTestError(error: unknown): AiTestOutcome {
  const err = ApiError.from(error);
  const category = classifyAiErrorCode(err.code);
  if (category === 'notConfigured' || category === 'offline' || category === 'keyStore') {
    return { ok: false, category, text: t(`settings.ai.error.${category}`) };
  }
  const detail = errorDetail(err);
  if (category === 'unknown') return { ok: false, category, text: detail };
  return { ok: false, category, text: `${categoryLabel(category)}：${detail}` };
}

/**
 * Returns scheme+host+port for a user-entered base URL so the UI can warn before
 * saving a host change. Mirrors the backend origin binding (default ports filled in).
 */
export function urlOrigin(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    const port = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
    return `${parsed.protocol}//${parsed.hostname.toLowerCase()}:${port}`;
  } catch {
    return null;
  }
}
