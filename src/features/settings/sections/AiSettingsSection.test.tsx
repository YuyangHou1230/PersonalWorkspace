import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/api/errors';
import type { AiProviderConfig } from '@/api/types';
import { t } from '@/i18n';
import { useUiStore } from '@/stores/ui';
import { useVaultStore } from '@/stores/vault';
import { AiSettingsSection } from './AiSettingsSection';

const { mockApi } = vi.hoisted(() => ({
  mockApi: {
    aiProviderList: vi.fn(),
    aiProviderUpsert: vi.fn(),
    aiProviderDelete: vi.fn(),
    aiProviderActivate: vi.fn(),
    aiModelsFetch: vi.fn(),
    aiTest: vi.fn(),
    aiLogList: vi.fn(),
    aiLogClear: vi.fn(),
  },
}));

vi.mock('@/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/client')>();
  return { ...actual, api: mockApi };
});

const openaiProvider: AiProviderConfig = {
  id: 'provider-openai',
  preset: 'openai',
  providerName: 'OpenAI',
  baseUrl: 'https://api.openai.com/v1',
  model: 'gpt-4o-mini',
  models: ['gpt-4o-mini', 'gpt-4o'],
  apiKeyPresent: true,
  active: true,
  updatedAt: '2026-12-16T09:00:00.000Z',
};

const deepseekProvider: AiProviderConfig = {
  id: 'provider-deepseek',
  preset: 'deepseek',
  providerName: 'DeepSeek',
  baseUrl: 'https://api.deepseek.com/v1',
  model: 'deepseek-chat',
  models: ['deepseek-chat', 'deepseek-reasoner'],
  apiKeyPresent: false,
  active: false,
  updatedAt: '2026-12-16T09:00:00.000Z',
};

function renderSection() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return {
    client,
    ...render(
      <QueryClientProvider client={client}>
        <AiSettingsSection />
      </QueryClientProvider>,
    ),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  useUiStore.setState({ online: true, toasts: [] });
  useVaultStore.setState({ lockEpoch: 0 });
  mockApi.aiProviderList.mockResolvedValue({
    providers: [{ ...openaiProvider }, { ...deepseekProvider }],
    activeProviderId: openaiProvider.id,
  });
  mockApi.aiProviderUpsert.mockResolvedValue({
    provider: { ...openaiProvider },
    activeProviderId: openaiProvider.id,
  });
  mockApi.aiProviderActivate.mockResolvedValue({
    provider: { ...deepseekProvider, active: true },
    activeProviderId: deepseekProvider.id,
  });
  mockApi.aiProviderDelete.mockResolvedValue({ ok: true, activeProviderId: deepseekProvider.id });
  mockApi.aiModelsFetch.mockResolvedValue({
    models: ['deepseek-chat', 'deepseek-reasoner'],
    normalizedBaseUrl: 'https://api.deepseek.com/v1',
  });
  mockApi.aiTest.mockResolvedValue({ ok: true, message: '连接成功', errorCode: null, latencyMs: 35 });
  mockApi.aiLogList.mockResolvedValue({ logs: [] });
  mockApi.aiLogClear.mockResolvedValue({ ok: true });
});

describe('AiSettingsSection (multi-provider + model fetch)', () => {
  it('renders multiple saved providers with redacted key state and never exposes secrets', async () => {
    renderSection();
    expect(await screen.findByTestId('ai-provider-card-provider-openai')).toBeInTheDocument();
    expect(screen.getByTestId('ai-provider-card-provider-deepseek')).toBeInTheDocument();
    expect(screen.getByTestId('ai-config-status').textContent).toBe(t('settings.ai.statusConfigured'));
    expect(screen.getByTestId('ai-enabled-status').textContent).toBe(t('settings.ai.statusEnabled'));
    expect(document.body.textContent).not.toContain('sk-');

    // Editing a provider masks API Key, never refills it, and shows redacted status.
    fireEvent.click(screen.getByTestId('ai-edit-provider-openai'));
    const keyInput = (await screen.findByTestId('ai-api-key')) as HTMLInputElement;
    expect(keyInput.type).toBe('password');
    expect(keyInput.value).toBe('');
    expect(screen.getByTestId('ai-key-status').textContent).toBe(t('settings.ai.apiKeySetRedacted'));
  });

  it('adds a new provider via preset without prefilling a default model, fetches models, and saves without persisting the key', async () => {
    const { client } = renderSection();
    await screen.findByTestId('ai-add-provider');
    fireEvent.click(screen.getByTestId('ai-add-provider'));

    // Adding a provider must NOT prefill any default model
    expect((screen.getByTestId('ai-model') as HTMLInputElement).value).toBe('');

    // Pick DeepSeek preset (still no default model prefilled)
    fireEvent.click(screen.getByRole('button', { name: t('settings.ai.preset.deepseek') }));
    expect((screen.getByTestId('ai-base-url') as HTMLInputElement).value).toBe('https://api.deepseek.com/v1');
    expect((screen.getByTestId('ai-model') as HTMLInputElement).value).toBe('');

    // Enter API Key and fetch model list
    fireEvent.change(screen.getByTestId('ai-api-key'), { target: { value: 'sk-secret-deepseek-9999' } });
    fireEvent.click(screen.getByTestId('ai-fetch-models'));

    await waitFor(() =>
      expect(mockApi.aiModelsFetch).toHaveBeenCalledWith({
        providerId: undefined,
        baseUrl: 'https://api.deepseek.com/v1',
        apiKey: 'sk-secret-deepseek-9999',
      }),
    );
    expect(await screen.findByTestId('ai-fetched-models')).toBeInTheDocument();
    // Fetching models does not auto-fill a default model either
    expect((screen.getByTestId('ai-model') as HTMLInputElement).value).toBe('');

    // Select deepseek-reasoner as default (second row in fetched models)
    const setDefaultButtons = screen.getAllByRole('button', { name: t('settings.ai.modelSetDefault') });
    expect(setDefaultButtons).toHaveLength(2);
    fireEvent.click(setDefaultButtons[1]);
    expect((screen.getByTestId('ai-model') as HTMLInputElement).value).toBe('deepseek-reasoner');

    // Save provider
    fireEvent.click(screen.getByTestId('ai-save'));
    await waitFor(() => expect(mockApi.aiProviderUpsert).toHaveBeenCalledTimes(1));
    expect(mockApi.aiProviderUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        preset: 'deepseek',
        providerName: 'DeepSeek',
        baseUrl: 'https://api.deepseek.com/v1',
        model: 'deepseek-reasoner',
        models: ['deepseek-reasoner'],
        apiKey: 'sk-secret-deepseek-9999',
        setActive: true,
      }),
    );

    expect(JSON.stringify(client.getQueryData(['aiProviders']))).not.toContain('sk-secret-deepseek-9999');
    expect(JSON.stringify(localStorage)).not.toContain('sk-secret-deepseek-9999');
    expect(JSON.stringify(sessionStorage)).not.toContain('sk-secret-deepseek-9999');
    expect(document.body.textContent).not.toContain('sk-secret-deepseek-9999');
  });

  it('warns when editing Base URL host with a saved key and clears unsaved key on vault lock', async () => {
    renderSection();
    await screen.findByTestId('ai-edit-provider-openai');
    fireEvent.click(screen.getByTestId('ai-edit-provider-openai'));

    const baseInput = await screen.findByTestId('ai-base-url');
    fireEvent.change(baseInput, { target: { value: 'https://proxy.example.com/v1' } });
    expect(screen.getByTestId('ai-host-change-warning')).toBeInTheDocument();

    const keyInput = screen.getByTestId('ai-api-key') as HTMLInputElement;
    fireEvent.change(keyInput, { target: { value: 'sk-unsaved-secret' } });
    expect(keyInput.value).toBe('sk-unsaved-secret');

    act(() => {
      useVaultStore.setState((state) => ({ lockEpoch: state.lockEpoch + 1 }));
    });
    await waitFor(() => expect((screen.getByTestId('ai-api-key') as HTMLInputElement).value).toBe(''));
  });

  it('tests a saved provider, switches active model via pill, and redacts leaked key on save error', async () => {
    renderSection();
    await screen.findByTestId('ai-test-provider-openai');

    // Test connection on OpenAI card
    fireEvent.click(screen.getByTestId('ai-test-provider-openai'));
    await waitFor(() => expect(mockApi.aiTest).toHaveBeenCalledWith({ providerId: 'provider-openai' }));
    expect(await screen.findByTestId('ai-test-result-provider-openai')).toHaveTextContent('35 ms');

    // Click model pill on DeepSeek card to activate it with that model
    fireEvent.click(screen.getByRole('button', { name: /deepseek-reasoner/ }));
    await waitFor(() =>
      expect(mockApi.aiProviderActivate).toHaveBeenCalledWith({
        id: 'provider-deepseek',
        model: 'deepseek-reasoner',
      }),
    );

    // Redacts key if backend error ever echoes it
    fireEvent.click(screen.getByTestId('ai-edit-provider-openai'));
    fireEvent.change(await screen.findByTestId('ai-api-key'), { target: { value: 'sk-leak-me-not' } });
    mockApi.aiProviderUpsert.mockRejectedValueOnce(
      new ApiError({ code: 'VALIDATION', message: 'bad key sk-leak-me-not', retryable: false }),
    );
    fireEvent.click(screen.getByTestId('ai-save'));
    const err = await screen.findByTestId('ai-error');
    expect(err.textContent).not.toContain('sk-leak-me-not');
  });

  it('deletes a saved provider after confirmation', async () => {
    renderSection();
    await screen.findByTestId('ai-delete-provider-deepseek');
    fireEvent.click(screen.getByTestId('ai-delete-provider-deepseek'));
    fireEvent.click(await screen.findByRole('button', { name: t('settings.ai.deleteConfirm') }));
    await waitFor(() => expect(mockApi.aiProviderDelete).toHaveBeenCalledWith({ id: 'provider-deepseek' }));
  });
});
