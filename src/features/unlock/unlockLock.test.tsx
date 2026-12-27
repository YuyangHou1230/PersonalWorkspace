import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SecretInput } from '@/components/SecretInput';
import { ToastRegion } from '@/components/Toast';
import { emitMockEvent } from '@/api/events';
import { t } from '@/i18n';
import { useUiStore } from '@/stores/ui';
import { useVaultStore } from '@/stores/vault';
import { VaultEventBridge } from '@/features/shell/VaultEventBridge';
import { ApiError } from '@/api/client';
import { UnlockForm } from './UnlockForm';

const { mockApi } = vi.hoisted(() => ({
  mockApi: {
    vaultUnlock: vi.fn(),
    vaultStatus: vi.fn(),
    vaultLock: vi.fn(),
  },
}));

vi.mock('@/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/client')>();
  return { ...actual, api: mockApi };
});

function newClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  useVaultStore.setState({ locked: true, autoLockAt: null, lockEpoch: 0, retryAfterMs: 0, statusLoaded: false });
  useUiStore.setState({
    toasts: [],
    unlockDialogOpen: false,
    unlockDialogMessage: null,
    online: true,
    agentActivity: null,
    copyNoticeOpen: false,
    capturePrefill: null,
    globalSaveStatus: 'idle',
  });
});

describe('unlock / lock', () => {
  it('clears the master password input after a successful unlock and unlocks the vault', async () => {
    useVaultStore.setState({ locked: true, statusLoaded: true, autoLockAt: null, lockEpoch: 0 });
    mockApi.vaultUnlock.mockResolvedValue({
      locked: false,
      autoLockAt: new Date(Date.now() + 300_000).toISOString(),
    });
    mockApi.vaultStatus.mockResolvedValue({ locked: false, autoLockAt: null, retryAfterMs: 0 });
    const onSuccess = vi.fn();
    render(
      <QueryClientProvider client={newClient()}>
        <UnlockForm onSuccess={onSuccess} />
      </QueryClientProvider>,
    );

    const input = screen.getByLabelText(t('unlock.masterPassword')) as HTMLInputElement;
    expect(input.type).toBe('password');
    expect(input.autocomplete).toBe('current-password');
    fireEvent.change(input, { target: { value: 'test-master-password' } });
    fireEvent.click(screen.getByRole('button', { name: t('unlock.submit') }));

    await waitFor(() => expect(onSuccess).toHaveBeenCalled());
    expect(mockApi.vaultUnlock).toHaveBeenCalledWith({ masterPassword: 'test-master-password' });
    expect(input.value).toBe('');
    expect(useVaultStore.getState().locked).toBe(false);
  });

  it('shows the wrong-password error, clears the input, and keeps the vault locked', async () => {
    useVaultStore.setState({ locked: true, statusLoaded: true, autoLockAt: null, lockEpoch: 0 });
    mockApi.vaultUnlock.mockRejectedValueOnce(new ApiError({ code: 'UNLOCK_FAILED', message: 'bad', retryable: true }));
    render(
      <QueryClientProvider client={newClient()}>
        <UnlockForm />
      </QueryClientProvider>,
    );
    const input = screen.getByLabelText(t('unlock.masterPassword')) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'wrong-password' } });
    fireEvent.click(screen.getByRole('button', { name: t('unlock.submit') }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(t('unlock.incorrect')));
    expect(input.value).toBe('');
    expect(useVaultStore.getState().locked).toBe(true);
  });

  it('vault_locked event clears secret form state and shows the reset notice toast', async () => {
    useVaultStore.setState({
      locked: false,
      statusLoaded: true,
      autoLockAt: Date.now() + 60_000,
      lockEpoch: 0,
    });

    function Harness() {
      const [value, setValue] = useState('secret-in-form');
      return <SecretInput value={value} onChange={setValue} ariaLabel="秘密字段" testId="secret-input" />;
    }

    const router = createMemoryRouter([
      {
        path: '/',
        element: (
          <>
            <VaultEventBridge />
            <Harness />
            <ToastRegion />
          </>
        ),
      },
    ]);
    render(
      <QueryClientProvider client={newClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );

    const input = screen.getByTestId('secret-input') as HTMLInputElement;
    expect(input.value).toBe('secret-in-form');
    expect(input.type).toBe('password');
    expect(input.autocomplete).toBe('off');

    act(() => {
      emitMockEvent('vault_locked', { locked: true });
    });

    await waitFor(() => expect(input.value).toBe(''));
    await waitFor(() => expect(screen.getByText(t('errors.lockedVaultNotice'))).toBeInTheDocument());
    expect(useVaultStore.getState().locked).toBe(true);
    expect(useVaultStore.getState().lockEpoch).toBe(1);
  });
});
