import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '@/i18n';
import { AgentsSection } from './AgentsSection';

const { mockApi } = vi.hoisted(() => ({
  mockApi: {
    agentList: vi.fn(),
    agentCreate: vi.fn(),
    agentCalls: vi.fn(),
    folderList: vi.fn(),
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
      <AgentsSection />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  mockApi.agentList.mockResolvedValue({ agents: [] });
  mockApi.agentCalls.mockResolvedValue({ calls: [] });
  mockApi.folderList.mockResolvedValue({
    folders: [
      {
        id: 'folder-inbox',
        module: 'note',
        parentId: null,
        name: '收件箱',
        sensitivity: null,
        effectiveSensitivity: 'normal',
        children: [],
      },
    ],
  });
  mockApi.agentCreate.mockImplementation(async (request: { name: string; tools: string[]; folderIds: string[]; expiresInDays: number | null }) => ({
    agent: {
      id: 'ag-new',
      name: request.name,
      tools: request.tools,
      folderIds: request.folderIds,
      folderNames: ['收件箱'],
      status: 'active',
      expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
      createdAt: new Date().toISOString(),
      lastCallAt: null,
    },
    token: 'tok-once-123',
    configSnippet: JSON.stringify({ token: 'tok-once-123' }, null, 2),
  }));
});

describe('Agent authorization wizard', () => {
  it('defaults to least privilege (note_create only, 30 days) and discards the one-time token on close', async () => {
    renderSection();
    fireEvent.click(screen.getByRole('button', { name: t('settings.agents.add') }));

    const nameInput = await screen.findByLabelText(t('settings.agents.nameLabel'));
    fireEvent.change(nameInput, { target: { value: '测试 Agent' } });
    fireEvent.click(screen.getByRole('button', { name: t('settings.agents.wizardNext') }));

    // Step 2: only note_create is selected by default.
    const noteCreate = screen.getByRole('checkbox', {
      name: t('settings.agents.tool.note_create'),
    }) as HTMLInputElement;
    expect(noteCreate.checked).toBe(true);
    for (const tool of ['search_items', 'note_append', 'software_create', 'credential_create_draft']) {
      const checkbox = screen.getByRole('checkbox', { name: t(`settings.agents.tool.${tool}`) }) as HTMLInputElement;
      expect(checkbox.checked).toBe(false);
    }
    fireEvent.click(screen.getByRole('button', { name: t('settings.agents.wizardNext') }));

    // Step 3: folder scope
    const folderCheckbox = await screen.findByRole('checkbox', { name: /收件箱/ });
    fireEvent.click(folderCheckbox);
    fireEvent.click(screen.getByRole('button', { name: t('settings.agents.wizardNext') }));

    // Step 4: default expiry is 30 days.
    const expiry30 = screen.getByRole('radio', { name: t('settings.agents.expiry.30') }) as HTMLInputElement;
    expect(expiry30.checked).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: t('settings.agents.wizardCreate') }));

    await waitFor(() =>
      expect(mockApi.agentCreate).toHaveBeenCalledWith({
        name: '测试 Agent',
        tools: ['note_create'],
        folderIds: ['folder-inbox'],
        expiresInDays: 30,
      }),
    );

    // Step 5: token shown once
    const snippet = await screen.findByTestId('agent-config-snippet');
    expect(snippet.textContent).toContain('tok-once-123');
    expect(screen.getByText(t('settings.agents.tokenOnceWarning'))).toBeInTheDocument();

    // Closing discards the token from the UI and localStorage.
    const closeButtons = screen.getAllByRole('button', { name: t('common.close') });
    fireEvent.click(closeButtons[closeButtons.length - 1]);
    await waitFor(() => expect(screen.queryByTestId('agent-config-snippet')).toBeNull());
    expect(document.body.textContent).not.toContain('tok-once-123');
    expect(localStorage.length).toBe(0);
  });
});
