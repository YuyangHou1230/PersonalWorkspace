import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '@/i18n';
import { useVaultStore } from '@/stores/vault';
import { VaultPage } from './VaultPage';

const { mockApi } = vi.hoisted(() => ({
  mockApi: {
    credentialList: vi.fn(),
    draftList: vi.fn(),
    folderList: vi.fn(),
    settingsGet: vi.fn(),
    capabilities: {
      credentialExtraFields: true,
      credentialCustomFields: true,
      credentialFavorite: true,
      credentialSoftwareAssociation: true,
      credentialKinds: ['website', 'app', 'wifi', 'api', 'server', 'license', 'secure_note'],
    },
  },
}));

vi.mock('@/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/client')>();
  return { ...actual, api: mockApi };
});

function summary(id: string, kind = 'website') {
  return {
    id,
    kind,
    serviceName: id,
    username: 'user',
    url: '',
    tagIds: [],
    tagNames: [],
    folderId: null,
    folderName: '',
    favorite: false,
    createdAt: '2026-12-15T10:00:00.000Z',
    updatedAt: '2026-12-15T10:00:00.000Z',
    source: { type: 'manual' as const },
  };
}

describe('VaultPage credential list pagination (K3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useVaultStore.setState({ locked: false, statusLoaded: true });
    mockApi.capabilities.credentialKinds = ['website', 'app', 'wifi', 'api', 'server', 'license', 'secure_note'];
    mockApi.draftList.mockResolvedValue({ hasDrafts: false, items: [] });
    mockApi.folderList.mockResolvedValue({ folders: [] });
    mockApi.settingsGet.mockResolvedValue({ copyClearNoticeEnabled: true });
    mockApi.credentialList.mockImplementation(async (request: { cursor?: string | null; limit?: number }) => {
      const offset = request.cursor ? parseInt(request.cursor, 10) || 0 : 0;
      const limit = request.limit ?? 50;
      return {
        items: [summary(`item-${offset}`)],
        total: 120,
        nextCursor: offset + limit < 120 ? String(offset + limit) : null,
      };
    });
  });

  it('returns to the first page when switching type/favorite filters and when clearing filters', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0, gcTime: 0 } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/vault']}>
          <Routes>
            <Route path="/vault" element={<VaultPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() => expect(mockApi.credentialList).toHaveBeenCalled());
    expect(mockApi.credentialList.mock.calls.at(-1)?.[0]).toMatchObject({ limit: 50 });
    expect(mockApi.credentialList.mock.calls.at(-1)?.[0].cursor).toBeUndefined();

    // Move to page 2 (cursor = offset 50).
    await waitFor(() => expect(screen.getByRole('button', { name: t('vault.nextPage') })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: t('vault.nextPage') }));
    await waitFor(() =>
      expect(mockApi.credentialList.mock.calls.some(([request]) => request.cursor === '50')).toBe(true),
    );

    // Switching type filter resets to page 1 (no cursor) and sends kind.
    fireEvent.click(screen.getByRole('button', { name: t('vault.kind.wifi') }));
    await waitFor(() => {
      const last = mockApi.credentialList.mock.calls.at(-1)?.[0];
      expect(last).toMatchObject({ kind: 'wifi', limit: 50 });
      expect(last.cursor).toBeUndefined();
    });

    // Page 2 of the filtered list, then switch to favorites -> back to page 1 with favorite=true.
    await waitFor(() => expect(screen.getByRole('button', { name: t('vault.nextPage') })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: t('vault.nextPage') }));
    await waitFor(() =>
      expect(mockApi.credentialList.mock.calls.some(([request]) => request.kind === 'wifi' && request.cursor === '50')).toBe(
        true,
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: t('vault.listFavorites') }));
    await waitFor(() => {
      const last = mockApi.credentialList.mock.calls.at(-1)?.[0];
      expect(last).toMatchObject({ favorite: true, limit: 50 });
      expect(last.kind).toBeUndefined();
      expect(last.cursor).toBeUndefined();
    });

    // Page 2 of favorites, then clear filters ("全部") -> back to page 1 without kind/favorite.
    await waitFor(() => expect(screen.getByRole('button', { name: t('vault.nextPage') })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: t('vault.nextPage') }));
    await waitFor(() =>
      expect(mockApi.credentialList.mock.calls.some(([request]) => request.favorite === true && request.cursor === '50')).toBe(
        true,
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: t('vault.listAll') }));
    await waitFor(() => {
      const last = mockApi.credentialList.mock.calls.at(-1)?.[0];
      expect(last).toMatchObject({ limit: 50 });
      expect(last.kind).toBeUndefined();
      expect(last.favorite).toBeUndefined();
      expect(last.cursor).toBeUndefined();
    });
  });

  it('shows only the six backend kinds in real mode and sends "other" verbatim (C1/C2)', async () => {
    mockApi.capabilities.credentialKinds = ['login', 'api_key', 'server', 'license', 'secure_note', 'other'];
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0, gcTime: 0 } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/vault']}>
          <Routes>
            <Route path="/vault" element={<VaultPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() => expect(mockApi.credentialList).toHaveBeenCalled());
    expect(screen.getByRole('button', { name: '登录账号（网站和应用）' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'API 与令牌' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '服务器' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '许可证' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '安全备注' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '其他（含 Wi-Fi）' })).toBeInTheDocument();
    // Real mode does not offer the UI-only kinds.
    expect(screen.queryByRole('button', { name: '网站' })).toBeNull();
    expect(screen.queryByRole('button', { name: '应用' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Wi-Fi' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '其他（含 Wi-Fi）' }));
    await waitFor(() => {
      const last = mockApi.credentialList.mock.calls.at(-1)?.[0];
      expect(last).toMatchObject({ kind: 'other', limit: 50 });
      expect(last.cursor).toBeUndefined();
    });
  });
});
