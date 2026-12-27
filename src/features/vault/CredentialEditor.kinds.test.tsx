import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '@/i18n';
import { useVaultStore } from '@/stores/vault';
import { CredentialEditor } from './CredentialEditor';

const { mockApi } = vi.hoisted(() => ({
  mockApi: {
    capabilities: {
      credentialExtraFields: false,
      credentialCustomFields: false,
      credentialFavorite: true,
      credentialSoftwareAssociation: false,
      credentialKinds: ['login', 'api_key', 'server', 'license', 'secure_note', 'other'],
    },
    tagList: vi.fn(),
    folderList: vi.fn(),
    credentialGet: vi.fn(),
    credentialCreate: vi.fn(),
    credentialUpdate: vi.fn(),
    credentialHistory: vi.fn(),
    credentialRevealField: vi.fn(),
    credentialCopyField: vi.fn(),
    itemList: vi.fn(),
    softwareGet: vi.fn(),
    linkAdd: vi.fn(),
  },
}));

vi.mock('@/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/client')>();
  return { ...actual, api: mockApi };
});

function detailFor(kind: string) {
  return {
    id: 'cred-1',
    kind,
    serviceName: 'Existing',
    username: '',
    url: '',
    tagIds: [],
    tagNames: [],
    folderId: null,
    folderName: '',
    favorite: false,
    createdAt: '2026-12-15T10:00:00.000Z',
    updatedAt: '2026-12-15T10:00:00.000Z',
    source: { type: 'manual' as const },
    bindingNote: '',
    notes: '',
    keyName: '',
    host: '',
    port: '',
    version: '',
    expiresAt: '',
    encryption: '',
    customFields: [],
    secretFields: [],
    softwareId: null,
  };
}

function renderEditor(credentialId?: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[credentialId ? `/vault/${credentialId}` : '/vault/new']}>
        <CredentialEditor credentialId={credentialId} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('CredentialEditor backend credential kinds (C1/C3/C4)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useVaultStore.setState({ locked: false, statusLoaded: true });
    mockApi.tagList.mockResolvedValue({ tags: [] });
    mockApi.folderList.mockResolvedValue({ folders: [] });
    mockApi.credentialCreate.mockImplementation(async (request: { kind: string }) => ({
      credential: { ...detailFor(request.kind), serviceName: 'Created' },
    }));
    mockApi.credentialUpdate.mockImplementation(async (request: { kind: string }) => ({
      credential: { ...detailFor(request.kind), serviceName: 'Updated' },
    }));
    mockApi.credentialHistory.mockResolvedValue({ history: [] });
  });

  it('creates with the default backend kind (login) and shows its Chinese display name', async () => {
    renderEditor();
    expect(screen.getByText(t('vault.newTitle', { kind: '登录账号（网站和应用）' }))).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/服务名/), { target: { value: 'My Login' } });
    fireEvent.click(screen.getByRole('button', { name: t('vault.save') }));
    await waitFor(() => expect(mockApi.credentialCreate).toHaveBeenCalled());
    expect(mockApi.credentialCreate.mock.calls[0][0]).toMatchObject({ kind: 'login', serviceName: 'My Login' });
  });

  it('preserves an unknown legacy kind on read and sends it back unchanged when not edited', async () => {
    mockApi.credentialGet.mockResolvedValue({ credential: detailFor('legacy_kind') });
    renderEditor('cred-1');
    expect(await screen.findByText(t('vault.editTitle', { kind: 'legacy_kind' }))).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/服务名/), { target: { value: 'Renamed' } });
    fireEvent.click(screen.getByRole('button', { name: t('vault.save') }));
    await waitFor(() => expect(mockApi.credentialUpdate).toHaveBeenCalled());
    expect(mockApi.credentialUpdate.mock.calls[0][0]).toMatchObject({
      id: 'cred-1',
      kind: 'legacy_kind',
      serviceName: 'Renamed',
    });
  });

  it('shows "其他（含 Wi-Fi）" for other and uses generic fields (no Wi-Fi encryption field)', async () => {
    mockApi.credentialGet.mockResolvedValue({ credential: detailFor('other') });
    renderEditor('cred-1');
    expect(await screen.findByText(t('vault.editTitle', { kind: '其他（含 Wi-Fi）' }))).toBeInTheDocument();
    // Generic fields are shown; the Wi-Fi-specific encryption field is not.
    expect(screen.getByLabelText(/服务名/)).toBeInTheDocument();
    expect(screen.getByLabelText(t('vault.urlLabel'))).toBeInTheDocument();
    expect(screen.queryByLabelText(t('vault.encryptionLabel'))).toBeNull();
  });
});
