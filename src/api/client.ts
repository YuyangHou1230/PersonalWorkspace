import { isCapacitorRuntime, isTauriRuntime } from './events';
import { getSavedServerUrl, httpClient } from './httpClient';
import { mockClient } from './mockClient';
import { tauriClient } from './tauriClient';
import type { ApiClient } from './types';

export type ApiMode = 'mock' | 'tauri' | 'http';

function resolveApiMode(): ApiMode {
  if (import.meta.env.VITE_API_MOCK === '1') return 'mock';
  if (isCapacitorRuntime()) return 'http';
  const explicitServerUrl = getSavedServerUrl();
  if (explicitServerUrl) return 'http';
  if (isTauriRuntime()) return 'tauri';
  if (import.meta.env.MODE === 'test' && import.meta.env.VITE_API_MODE !== 'http') {
    return 'mock';
  }
  return 'http';
}

export function needsServerSetup(): boolean {
  return isCapacitorRuntime() && !getSavedServerUrl();
}

export const apiMode: ApiMode = resolveApiMode();

/**
 * The single API entry point for components.
 * Components must import `api` from here and never call `invoke` or `fetch` directly.
 */
export const api: ApiClient =
  apiMode === 'mock' ? mockClient : apiMode === 'tauri' ? tauriClient : httpClient;
export const isMockApi = apiMode === 'mock';

export * from './types';
export { ApiError, errorMessage, errorCode, isRetryable, isApiError } from './errors';
export {
  checkServerHealth,
  getSavedServerUrl,
  getServerToken,
  getServerUrl,
  resolveDefaultServerUrl,
  setServerToken,
  setServerUrl,
} from './httpClient';
