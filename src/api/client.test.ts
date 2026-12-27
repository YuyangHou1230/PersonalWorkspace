import { afterEach, describe, expect, it, vi } from 'vitest';

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));

vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));

describe('API client runtime selection (R14)', () => {
  afterEach(() => {
    delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    vi.resetModules();
  });

  it('uses mockClient in a plain browser (no Tauri runtime)', async () => {
    vi.resetModules();
    delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    const [{ api, isMockApi }, { mockClient }] = await Promise.all([import('./client'), import('./mockClient')]);
    expect(isMockApi).toBe(true);
    expect(api).toBe(mockClient);
  });

  it('uses tauriClient in Tauri runtime and never falls back to mockClient when an IPC call fails', async () => {
    vi.resetModules();
    (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
    invokeMock.mockRejectedValue({ code: 'INTERNAL_ERROR', message: 'backend down', retryable: false });

    const { mockClient } = await import('./mockClient');
    const mockSpy = vi.spyOn(mockClient, 'appStatus');
    const [{ api, isMockApi }, { tauriClient }] = await Promise.all([import('./client'), import('./tauriClient')]);

    expect(isMockApi).toBe(false);
    expect(api).toBe(tauriClient);
    expect(api.capabilities).toEqual(tauriClient.capabilities);

    // A failing Tauri IPC call rejects as an ApiError; the mock backend is never invoked.
    await expect(api.appStatus()).rejects.toMatchObject({ code: 'INTERNAL', retryable: false });
    expect(invokeMock).toHaveBeenCalledWith('app_bootstrap', { request: {} });
    expect(mockSpy).not.toHaveBeenCalled();
  });
});
