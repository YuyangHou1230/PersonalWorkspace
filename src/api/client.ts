import { isTauriRuntime } from './events';
import { mockClient } from './mockClient';
import { tauriClient } from './tauriClient';
import type { ApiClient } from './types';

const forceMock = import.meta.env.VITE_API_MOCK === '1';
const useMock = forceMock || !isTauriRuntime();

/**
 * The single API entry point for components.
 * Components must import `api` from here and never call `invoke` directly.
 */
export const api: ApiClient = useMock ? mockClient : tauriClient;
export const isMockApi = useMock;

export * from './types';
export { ApiError, errorMessage, errorCode, isRetryable, isApiError } from './errors';
