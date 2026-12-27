import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/api/errors';
import { t } from '@/i18n';
import { useUiStore } from '@/stores/ui';
import { BackupSection } from './BackupSection';

const { mockApi } = vi.hoisted(() => ({
  mockApi: {
    backupStatus: vi.fn(),
    backupList: vi.fn(),
    backupSetDir: vi.fn(),
    backupNow: vi.fn(),
    pickDir: vi.fn(),
  },
}));

vi.mock('@/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/client')>();
  return { ...actual, api: mockApi };
});

function renderSection() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <BackupSection />
    </QueryClientProvider>,
  );
}

function statusAt(location: string) {
  return {
    state: 'success' as const,
    lastSuccessAt: null,
    fileSizeBytes: 0,
    location,
    error: null,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  useUiStore.setState({ toasts: [] });
  mockApi.backupList.mockResolvedValue({ backups: [] });
});

describe('BackupSection backup directory setting', () => {
  it('sends the picked directory to the backend and refreshes the displayed location', async () => {
    let location = 'D:\\old-backups';
    mockApi.backupStatus.mockImplementation(async () => statusAt(location));
    mockApi.pickDir.mockResolvedValue({ path: 'D:\\new-backups' });
    mockApi.backupSetDir.mockImplementation(async ({ dir }: { dir: string }) => {
      location = dir;
      return { ok: true };
    });

    renderSection();
    await waitFor(() =>
      expect(screen.getAllByText('D:\\old-backups').length).toBeGreaterThan(0),
    );

    fireEvent.click(screen.getByRole('button', { name: t('settings.backup.changeLocation') }));

    await waitFor(() =>
      expect(mockApi.backupSetDir).toHaveBeenCalledWith({ dir: 'D:\\new-backups' }),
    );
    await waitFor(() =>
      expect(screen.getAllByText('D:\\new-backups').length).toBeGreaterThan(0),
    );
    expect(useUiStore.getState().toasts).toHaveLength(0);
  });

  it('shows a clear backup-folder error and keeps the previous location when setting fails', async () => {
    mockApi.backupStatus.mockResolvedValue(statusAt('D:\\old-backups'));
    mockApi.pickDir.mockResolvedValue({ path: 'D:\\blocked-backups' });
    mockApi.backupSetDir.mockRejectedValue(
      new ApiError({ code: 'BACKUP_TARGET_UNAVAILABLE', message: 'unavailable', retryable: true }),
    );

    renderSection();
    await waitFor(() =>
      expect(screen.getAllByText('D:\\old-backups').length).toBeGreaterThan(0),
    );

    fireEvent.click(screen.getByRole('button', { name: t('settings.backup.changeLocation') }));

    await waitFor(() => {
      const toasts = useUiStore.getState().toasts;
      expect(toasts).toHaveLength(1);
      expect(toasts[0].message).toBe(t('settings.backup.dirUnavailable'));
      expect(toasts[0].persistent).toBe(true);
    });
    expect(screen.getAllByText('D:\\old-backups').length).toBeGreaterThan(0);
  });

  it('still allows changing location when backup status fails for the current directory', async () => {
    let statusFails = true;
    let location = 'D:\\broken-backups';
    mockApi.backupStatus.mockImplementation(async () => {
      if (statusFails) {
        throw new ApiError({
          code: 'BACKUP_TARGET_UNAVAILABLE',
          message: 'current backup directory unavailable',
          retryable: true,
        });
      }
      return statusAt(location);
    });
    mockApi.pickDir.mockResolvedValue({ path: 'D:\\fixed-backups' });
    mockApi.backupSetDir.mockImplementation(async ({ dir }: { dir: string }) => {
      location = dir;
      statusFails = false;
      return { ok: true };
    });

    renderSection();
    expect(
      await screen.findByText(t('errors.BACKUP_TARGET_UNAVAILABLE')),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: t('settings.backup.changeLocation') }));

    await waitFor(() =>
      expect(mockApi.backupSetDir).toHaveBeenCalledWith({ dir: 'D:\\fixed-backups' }),
    );
    await waitFor(() =>
      expect(screen.getAllByText('D:\\fixed-backups').length).toBeGreaterThan(0),
    );
  });
});
