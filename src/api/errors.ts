import { t } from '@/i18n';
import type { ApiErrorPayload } from './types';

/** Normalized error thrown by every adapter method. */
export class ApiError extends Error {
  readonly code: string;
  readonly retryable: boolean;

  constructor(payload: ApiErrorPayload) {
    super(payload.message || payload.code);
    this.name = 'ApiError';
    this.code = payload.code;
    this.retryable = payload.retryable;
  }

  static from(input: unknown): ApiError {
    if (input instanceof ApiError) return input;
    if (input && typeof input === 'object' && 'code' in input) {
      const obj = input as Partial<ApiErrorPayload>;
      return new ApiError({
        code: typeof obj.code === 'string' ? obj.code : 'INTERNAL',
        message: typeof obj.message === 'string' ? obj.message : String(obj.code),
        retryable: Boolean(obj.retryable),
      });
    }
    if (input instanceof Error) {
      return new ApiError({ code: 'INTERNAL', message: input.message, retryable: false });
    }
    return new ApiError({ code: 'INTERNAL', message: String(input), retryable: false });
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

export function errorCode(error: unknown): string {
  return ApiError.from(error).code;
}

export function isRetryable(error: unknown): boolean {
  return ApiError.from(error).retryable;
}

/** Backend error code -> i18n key. Unknown codes fall back to the generic message. */
const CODE_KEYS: Record<string, string> = {
  INVALID_REQUEST: 'errors.VALIDATION',
  VALIDATION_FAILED: 'errors.VALIDATION',
  CONFLICT: 'errors.CONFLICT',
  FOLDER_CYCLE: 'errors.FOLDER_CYCLE',
  INVALID_PATH: 'errors.INVALID_PATH',
  SENSITIVITY_SECRET_USE_VAULT: 'errors.SENSITIVITY_SECRET_USE_VAULT',
  FOLDER_SCOPE_MISMATCH: 'errors.FOLDER_SCOPE_MISMATCH',
  VAULT_NOT_INITIALIZED: 'errors.VAULT_NOT_INITIALIZED',
  VAULT_ALREADY_INITIALIZED: 'errors.VAULT_ALREADY_INITIALIZED',
  MASTER_PASSWORD_INCORRECT: 'errors.UNLOCK_FAILED',
  WEAK_MASTER_PASSWORD: 'errors.WEAK_MASTER_PASSWORD',
  MASTER_PASSWORD_MISMATCH: 'errors.MASTER_PASSWORD_MISMATCH',
  MASTER_PASSWORD_UNCHANGED: 'errors.MASTER_PASSWORD_UNCHANGED',
  MASTER_PASSWORD_CHANGE_BACKUP_FAILED: 'errors.MASTER_PASSWORD_CHANGE_BACKUP_FAILED',
  VAULT_INTEGRITY_ERROR: 'errors.VAULT_INTEGRITY_ERROR',
  ATTACHMENT_SECRET_UNSUPPORTED: 'errors.ATTACHMENT_SECRET_UNSUPPORTED',
  ATTACHMENT_NOT_ALLOWED_FOR_CREDENTIAL: 'errors.ATTACHMENT_NOT_ALLOWED_FOR_CREDENTIAL',
  ATTACHMENT_TOO_LARGE: 'errors.ATTACHMENT_TOO_LARGE',
  ATTACHMENT_SOURCE_INVALID: 'errors.ATTACHMENT_SOURCE_INVALID',
  ATTACHMENT_NOT_FOUND: 'errors.ATTACHMENT_NOT_FOUND',
  ATTACHMENT_PREVIEW_TOO_LARGE: 'errors.ATTACHMENT_PREVIEW_TOO_LARGE',
  ATTACHMENT_OPEN_FAILED: 'errors.ATTACHMENT_OPEN_FAILED',
  CLIPBOARD_UNAVAILABLE: 'errors.CLIPBOARD_UNAVAILABLE',
  BACKUP_PASSWORD_INCORRECT: 'errors.BACKUP_WRONG_PASSWORD',
  BACKUP_CORRUPTED: 'errors.BACKUP_CORRUPT',
  BACKUP_UNSUPPORTED_VERSION: 'errors.BACKUP_CORRUPT',
  BACKUP_TARGET_NOT_EMPTY: 'errors.BACKUP_TARGET_NOT_EMPTY',
  BACKUP_DIR_UNAVAILABLE: 'errors.BACKUP_TARGET_UNAVAILABLE',
  BACKUP_PREVIEW_NOT_FOUND: 'errors.BACKUP_PREVIEW_NOT_FOUND',
  MIGRATION_FAILED: 'errors.MIGRATION_FAILED',
  MIGRATION_BACKUP_FAILED: 'errors.MIGRATION_FAILED',
  AI_SECRET_FORBIDDEN: 'errors.AI_BLOCKED_SECRET',
  AI_PRIVATE_CONSENT_REQUIRED: 'errors.AI_PRIVATE_CONSENT_REQUIRED',
  AI_PREVIEW_NOT_FOUND: 'errors.AI_PREVIEW_STALE',
  AI_PREVIEW_EXPIRED: 'errors.AI_PREVIEW_STALE',
  AI_PREVIEW_ALREADY_USED: 'errors.AI_PREVIEW_USED',
  AI_PREVIEW_CANCELLED: 'errors.AI_CANCELLED',
  AI_PREVIEW_STALE: 'errors.AI_PREVIEW_STALE',
  AI_PROVIDER_ERROR: 'errors.AI_PROVIDER_ERROR',
  AI_RESPONSE_INVALID: 'errors.AI_PROVIDER_ERROR',
  AI_SUGGESTION_NOT_FOUND: 'errors.AI_SUGGESTION',
  AI_SUGGESTION_EXPIRED: 'errors.AI_SUGGESTION',
  AI_SUGGESTION_ALREADY_APPLIED: 'errors.AI_SUGGESTION',
  AI_APPLY_CONFLICT: 'errors.AI_APPLY_CONFLICT',
  AI_API_KEY_STORE_FAILED: 'errors.AI_API_KEY_STORE_FAILED',
  MCP_UNAUTHORIZED: 'errors.MCP_UNAUTHORIZED',
  MCP_FORBIDDEN: 'errors.MCP_FORBIDDEN',
  MCP_SCHEMA_REJECTED: 'errors.VALIDATION',
  MCP_VAULT_LOCKED: 'errors.VAULT_LOCKED',
  MCP_IDEMPOTENCY_CONFLICT: 'errors.CONFLICT',
  EXPORT_PLAN_NOT_FOUND: 'errors.EXPORT_PLAN_NOT_FOUND',
  EXPORT_PLAN_STALE: 'errors.EXPORT_PLAN_STALE',
  EXPORT_SCOPE_INVALID: 'errors.EXPORT_SCOPE_INVALID',
  EXPORT_TARGET_NOT_EMPTY: 'errors.EXPORT_TARGET_NOT_EMPTY',
  EXTERNAL_URL_BLOCKED: 'errors.EXTERNAL_URL_BLOCKED',
  PLUGIN_PERMISSION_DENIED: 'errors.PLUGIN_PERMISSION_DENIED',
  DB_BUSY: 'errors.DB_BUSY',
  IO_ERROR: 'errors.IO_ERROR',
  UNSUPPORTED_OPERATION: 'errors.UNSUPPORTED_OPERATION',
  INTERNAL_ERROR: 'errors.INTERNAL',
  VAULT_LOCKED: 'errors.VAULT_LOCKED',
  UNLOCK_FAILED: 'errors.UNLOCK_FAILED',
  RATE_LIMITED: 'errors.RATE_LIMITED',
  VERSION_CONFLICT: 'errors.VERSION_CONFLICT',
  NOT_FOUND: 'errors.NOT_FOUND',
  FOLDER_MISSING: 'errors.FOLDER_MISSING',
  VALIDATION: 'errors.VALIDATION',
  DUPLICATE_SUSPECTED: 'errors.DUPLICATE_SUSPECTED',
  AI_NOT_CONFIGURED: 'errors.AI_NOT_CONFIGURED',
  AI_OFFLINE: 'errors.AI_OFFLINE',
  AI_BLOCKED_SECRET: 'errors.AI_BLOCKED_SECRET',
  AI_TIMEOUT: 'errors.AI_TIMEOUT',
  AI_CANCELLED: 'errors.AI_CANCELLED',
  BACKUP_TARGET_UNAVAILABLE: 'errors.BACKUP_TARGET_UNAVAILABLE',
  BACKUP_CORRUPT: 'errors.BACKUP_CORRUPT',
  BACKUP_WRONG_PASSWORD: 'errors.BACKUP_WRONG_PASSWORD',
  INTERNAL: 'errors.INTERNAL',
  UNAUTHORIZED: 'errors.UNAUTHORIZED',
  SHORTCUT_CONFLICT: 'errors.SHORTCUT_CONFLICT',
};

export function errorMessage(error: unknown): string {
  const err = ApiError.from(error);
  const key = CODE_KEYS[err.code];
  if (key) return t(key);
  return t('errors.unknown', { code: err.code });
}
