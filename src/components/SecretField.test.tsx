import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppSettings } from '@/api/types';
import { SecretField } from '@/components/SecretField';
import { useVaultStore } from '@/stores/vault';

const { mockApi } = vi.hoisted(() => ({
  mockApi: {
    credentialRevealField: vi.fn(),
    credentialCopyField: vi.fn(),
    settingsGet: vi.fn(),
  },
}));

vi.mock('@/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/client')>();
  return { ...actual, api: mockApi };
});

const settingsFixture: AppSettings = {
  theme: 'system',
  language: 'zh-CN',
  captureShortcut: 'Ctrl+Alt+Space',
  launchAtStartup: false,
  minimizeToTrayOnClose: true,
  autoLockMinutes: 5,
  lockOnScreenLock: true,
  copyClearNoticeEnabled: true,
  auditRetentionDays: 30,
  backupDir: 'D:\\backups',
  workspaceDir: 'D:\\workspace',
};

function newClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

function renderField(credentialId: string, field = 'password') {
  const client = newClient();
  const ui = (
    <QueryClientProvider client={client}>
      <SecretField credentialId={credentialId} field={field} label="密码" hasValue />
    </QueryClientProvider>
  );
  const result = render(ui);
  return { ...result, client, ui };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  localStorage.clear();
  useVaultStore.setState({ locked: false, statusLoaded: true, autoLockAt: Date.now() + 60_000, lockEpoch: 0 });
  mockApi.settingsGet.mockResolvedValue(settingsFixture);
  mockApi.credentialRevealField.mockResolvedValue({ value: 'MockSecret-123' });
  mockApi.credentialCopyField.mockResolvedValue({ clearsAt: new Date(Date.now() + 30_000).toISOString() });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('SecretField', () => {
  it('masks by default, reveals via credential_reveal_field, and auto-hides after 30 seconds', async () => {
    renderField('cred-1');
    expect(screen.getByTestId('secret-masked')).toBeInTheDocument();
    expect(screen.queryByText(/MockSecret/)).toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '显示密码' }));
    });
    expect(mockApi.credentialRevealField).toHaveBeenCalledWith({ id: 'cred-1', field: 'password' });
    expect(screen.getByTestId('secret-revealed').textContent).toBe('MockSecret-123');

    act(() => {
      vi.advanceTimersByTime(30_000);
    });
    expect(screen.queryByTestId('secret-revealed')).toBeNull();
    expect(screen.getByTestId('secret-masked')).toBeInTheDocument();
  });

  it('re-masks on hide, on credential switch, on vault lock, and when the page becomes hidden', async () => {
    const { rerender, client } = renderField('cred-1');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '显示密码' }));
    });
    expect(screen.getByTestId('secret-revealed')).toBeInTheDocument();

    // Manual hide
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '隐藏密码' }));
    });
    expect(screen.queryByTestId('secret-revealed')).toBeNull();

    // Switch credential without requesting a reveal again
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '显示密码' }));
    });
    expect(screen.getByTestId('secret-revealed')).toBeInTheDocument();
    mockApi.credentialRevealField.mockClear();
    rerender(
      <QueryClientProvider client={client}>
        <SecretField credentialId="cred-2" field="password" label="密码" hasValue />
      </QueryClientProvider>,
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByTestId('secret-revealed')).toBeNull();
    expect(mockApi.credentialRevealField).not.toHaveBeenCalled();

    // Vault lock
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '显示密码' }));
    });
    expect(screen.getByTestId('secret-revealed')).toBeInTheDocument();
    await act(async () => {
      useVaultStore.getState().setStatus({ locked: true });
      await Promise.resolve();
    });
    expect(screen.queryByTestId('secret-revealed')).toBeNull();

    // Re-unlock, reveal, then page hidden (window minimize)
    useVaultStore.setState({ locked: false, statusLoaded: true, autoLockAt: Date.now() + 60_000 });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '显示密码' }));
    });
    expect(screen.getByTestId('secret-revealed')).toBeInTheDocument();
    const originalVisibility = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
    });
    expect(screen.queryByTestId('secret-revealed')).toBeNull();
    if (originalVisibility) Object.defineProperty(document, 'visibilityState', originalVisibility);
  });

  it('copies through credential_copy_field without touching the plaintext', async () => {
    renderField('cred-1');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '复制密码' }));
    });
    expect(mockApi.credentialCopyField).toHaveBeenCalledWith({ id: 'cred-1', field: 'password' });
    expect(screen.queryByText(/MockSecret/)).toBeNull();
  });
});
