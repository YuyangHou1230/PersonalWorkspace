import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/api/errors';
import type { AiSettings } from '@/api/types';
import { t } from '@/i18n';
import { useUiStore } from '@/stores/ui';
import { useVaultStore } from '@/stores/vault';
import { AiSettingsSection } from './AiSettingsSection';

const { mockApi } = vi.hoisted(() => ({
  mockApi: {
    aiSettingsGet: vi.fn(),
    aiSettingsSet: vi.fn(),
    aiTest: vi.fn(),
    aiLogList: vi.fn(),
    aiLogClear: vi.fn(),
  },
}));

vi.mock('@/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/client')>();
  return { ...actual, api: mockApi };
});

const savedSettings: AiSettings = {
  enabled: true,
  provider: 'openai',
  baseUrl: 'https://api.openai.com/v1',
  model: 'gpt-4o-mini',
  keySet: true,
  keyLast4: '',
  apiKeyPresent: true,
  hasConfig: true,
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
  mockApi.aiSettingsGet.mockResolvedValue({ ...savedSettings });
  mockApi.aiLogList.mockResolvedValue({ logs: [] });
  mockApi.aiLogClear.mockResolvedValue({ ok: true });
});

describe('AiSettingsSection', () => {
  it('loads only redacted key state, never refills the key, and masks the input by default', async () => {
    renderSection();
    const providerInput = (await screen.findByTestId('ai-provider-name')) as HTMLInputElement;
    expect(providerInput.value).toBe('openai');
    expect((screen.getByTestId('ai-base-url') as HTMLInputElement).value).toBe('https://api.openai.com/v1');
    expect((screen.getByTestId('ai-model') as HTMLInputElement).value).toBe('gpt-4o-mini');
    const keyInput = screen.getByTestId('ai-api-key') as HTMLInputElement;
    expect(keyInput.type).toBe('password');
    expect(keyInput.value).toBe('');
    expect(screen.getByTestId('ai-key-status').textContent).toBe(t('settings.ai.apiKeySetRedacted'));
    expect(screen.getByTestId('ai-config-status').textContent).toBe(t('settings.ai.statusConfigured'));
    expect(screen.getByTestId('ai-enabled-status').textContent).toBe(t('settings.ai.statusEnabled'));
    expect(mockApi.aiTest).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain('sk-');
  });

  it('saves a custom full endpoint, shows the normalized baseUrl, clears the key input and never persists the key', async () => {
    mockApi.aiSettingsGet.mockResolvedValue({
      enabled: false,
      provider: '',
      baseUrl: '',
      model: '',
      keySet: false,
      keyLast4: '',
      apiKeyPresent: false,
      hasConfig: false,
    } satisfies AiSettings);
    mockApi.aiSettingsSet.mockImplementation(async (request: { provider: string; baseUrl: string; model: string }) => ({
      enabled: true,
      provider: request.provider,
      baseUrl: 'https://api.deepseek.com/v1',
      model: request.model,
      keySet: true,
      keyLast4: '',
      apiKeyPresent: true,
      hasConfig: true,
    }));

    const { client, unmount } = renderSection();
    await screen.findByTestId('ai-provider-name');
    fireEvent.change(screen.getByTestId('ai-provider-name'), { target: { value: 'deepseek' } });
    fireEvent.change(screen.getByTestId('ai-base-url'), {
      target: { value: 'https://api.deepseek.com/v1/chat/completions/' },
    });
    fireEvent.change(screen.getByTestId('ai-model'), { target: { value: 'deepseek-chat' } });
    fireEvent.change(screen.getByTestId('ai-api-key'), { target: { value: 'sk-secret-key-1234' } });

    fireEvent.click(screen.getByTestId('ai-save'));
    await waitFor(() => expect(mockApi.aiSettingsSet).toHaveBeenCalledTimes(1));
    expect(mockApi.aiSettingsSet).toHaveBeenCalledWith({
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1/chat/completions/',
      model: 'deepseek-chat',
      apiKey: 'sk-secret-key-1234',
    });
    await waitFor(() =>
      expect((screen.getByTestId('ai-base-url') as HTMLInputElement).value).toBe('https://api.deepseek.com/v1'),
    );
    expect((screen.getByTestId('ai-api-key') as HTMLInputElement).value).toBe('');
    expect(screen.getByTestId('ai-key-status').textContent).toBe(t('settings.ai.apiKeySetRedacted'));
    expect(screen.getByTestId('ai-notice').textContent).toBe(t('settings.ai.keySavedRedacted'));
    expect(mockApi.aiTest).not.toHaveBeenCalled();
    expect(JSON.stringify(client.getQueryData(['aiSettings']))).not.toContain('sk-secret-key-1234');
    expect(JSON.stringify(localStorage)).not.toContain('sk-secret-key-1234');
    expect(JSON.stringify(sessionStorage)).not.toContain('sk-secret-key-1234');
    expect(document.body.textContent).not.toContain('sk-secret-key-1234');

    // Reopening the section reads only the redacted state; the old key is never refilled.
    unmount();
    mockApi.aiSettingsGet.mockResolvedValue({
      ...savedSettings,
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
    });
    renderSection();
    await waitFor(() =>
      expect((screen.getByTestId('ai-base-url') as HTMLInputElement).value).toBe('https://api.deepseek.com/v1'),
    );
    expect((screen.getByTestId('ai-api-key') as HTMLInputElement).value).toBe('');
    expect(screen.getByTestId('ai-key-status').textContent).toBe(t('settings.ai.apiKeySetRedacted'));
    expect(document.body.textContent).not.toContain('sk-secret-key-1234');
  });

  it('rejects empty required fields locally and surfaces backend address validation errors', async () => {
    renderSection();
    await screen.findByTestId('ai-base-url');

    fireEvent.change(screen.getByTestId('ai-base-url'), { target: { value: '   ' } });
    fireEvent.click(screen.getByTestId('ai-save'));
    expect(screen.getByTestId('ai-error').textContent).toBe(t('settings.ai.error.required'));
    expect(mockApi.aiSettingsSet).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('ai-base-url'), { target: { value: 'ftp://bad.example' } });
    mockApi.aiSettingsSet.mockRejectedValueOnce(
      new ApiError({
        code: 'VALIDATION',
        message: 'AI 提供方地址必须使用 https（本地测试允许 localhost）',
        retryable: false,
      }),
    );
    fireEvent.click(screen.getByTestId('ai-save'));
    await waitFor(() =>
      expect(screen.getByTestId('ai-error').textContent).toBe(
        t('settings.ai.error.validation', {
          detail: 'AI 提供方地址必须使用 https（本地测试允许 localhost）',
        }),
      ),
    );
  });

  it('classifies ai_test success, auth/service, model/response, timeout, not-configured and offline outcomes', async () => {
    renderSection();
    await screen.findByTestId('ai-test');
    expect(mockApi.aiTest).not.toHaveBeenCalled();

    const testButton = () => screen.getByTestId('ai-test') as HTMLButtonElement;
    expect(testButton().disabled).toBe(false);

    mockApi.aiTest.mockResolvedValueOnce({ ok: true, message: '连接成功', errorCode: null, latencyMs: 42 });
    fireEvent.click(testButton());
    await waitFor(() =>
      expect(screen.getByTestId('ai-test-result').textContent).toBe(
        t('settings.ai.testOkLatency', { message: '连接成功', latency: 42 }),
      ),
    );
    await waitFor(() => expect(testButton().disabled).toBe(false));

    mockApi.aiTest.mockResolvedValueOnce({
      ok: false,
      errorCode: 'AI_PROVIDER_ERROR',
      message: '模型服务返回错误，请稍后重试',
      latencyMs: 30,
    });
    fireEvent.click(testButton());
    await waitFor(() =>
      expect(screen.getByTestId('ai-test-result').textContent).toContain(t('settings.ai.category.provider')),
    );
    expect(screen.getByTestId('ai-test-result').textContent).toContain('模型服务返回错误，请稍后重试');
    await waitFor(() => expect(testButton().disabled).toBe(false));

    mockApi.aiTest.mockResolvedValueOnce({
      ok: false,
      errorCode: 'AI_RESPONSE_INVALID',
      message: '模型返回内容无法解析',
      latencyMs: 30,
    });
    fireEvent.click(testButton());
    await waitFor(() =>
      expect(screen.getByTestId('ai-test-result').textContent).toContain(t('settings.ai.category.response')),
    );
    await waitFor(() => expect(testButton().disabled).toBe(false));

    mockApi.aiTest.mockResolvedValueOnce({
      ok: false,
      errorCode: 'AI_TIMEOUT',
      message: '模型请求超时，请稍后重试',
      latencyMs: 30000,
    });
    fireEvent.click(testButton());
    await waitFor(() =>
      expect(screen.getByTestId('ai-test-result').textContent).toContain(t('settings.ai.category.timeout')),
    );
    await waitFor(() => expect(testButton().disabled).toBe(false));

    mockApi.aiTest.mockRejectedValueOnce(
      new ApiError({ code: 'AI_NOT_CONFIGURED', message: 'AI_NOT_CONFIGURED', retryable: false }),
    );
    fireEvent.click(testButton());
    await waitFor(() =>
      expect(screen.getByTestId('ai-test-result').textContent).toBe(t('settings.ai.error.notConfigured')),
    );
    await waitFor(() => expect(testButton().disabled).toBe(false));

    act(() => {
      useUiStore.setState({ online: false });
    });
    fireEvent.click(testButton());
    await waitFor(() =>
      expect(screen.getByTestId('ai-test-result').textContent).toBe(t('settings.ai.error.offline')),
    );
    expect(mockApi.aiTest).toHaveBeenCalledTimes(5);
  });

  it('clears the old key when the service host changes and prompts the user to re-enter it', async () => {
    const { client } = renderSection();
    await screen.findByTestId('ai-base-url');

    fireEvent.change(screen.getByTestId('ai-base-url'), {
      target: { value: 'https://api.deepseek.com/v1/chat/completions' },
    });
    expect(screen.getByTestId('ai-host-change-warning').textContent).toBe(t('settings.ai.hostChangedWarning'));

    mockApi.aiSettingsSet.mockResolvedValueOnce({
      enabled: false,
      provider: 'openai',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'gpt-4o-mini',
      keySet: false,
      keyLast4: '',
      apiKeyPresent: false,
      hasConfig: true,
    });
    fireEvent.click(screen.getByTestId('ai-save'));
    await waitFor(() =>
      expect(screen.getByTestId('ai-notice').textContent).toBe(t('settings.ai.hostChangedReenter')),
    );
    expect(mockApi.aiSettingsSet).toHaveBeenCalledWith({
      provider: 'openai',
      baseUrl: 'https://api.deepseek.com/v1/chat/completions',
      model: 'gpt-4o-mini',
    });
    expect((screen.getByTestId('ai-api-key') as HTMLInputElement).value).toBe('');
    expect(screen.getByTestId('ai-key-status').textContent).toBe(t('settings.ai.apiKeyNotSet'));
    expect((screen.getByTestId('ai-test') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('ai-test-hint').textContent).toBe(t('settings.ai.testNeedsKey'));
    expect(mockApi.aiTest).not.toHaveBeenCalled();
    expect(JSON.stringify(client.getQueryData(['aiSettings']))).not.toContain('sk-');
  });

  it('clears the saved API Key through the existing clearApiKey contract capability', async () => {
    renderSection();
    await screen.findByTestId('ai-clear-key');
    fireEvent.click(screen.getByTestId('ai-clear-key'));
    const dialog = await screen.findByRole('dialog');

    mockApi.aiSettingsSet.mockResolvedValueOnce({
      ...savedSettings,
      enabled: false,
      keySet: false,
      apiKeyPresent: false,
    });
    fireEvent.click(within(dialog).getByRole('button', { name: t('settings.ai.clearKeyConfirm') }));
    await waitFor(() =>
      expect(mockApi.aiSettingsSet).toHaveBeenCalledWith({
        provider: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        clearApiKey: true,
      }),
    );
    await waitFor(() => expect(screen.getByTestId('ai-key-status').textContent).toBe(t('settings.ai.apiKeyNotSet')));
    expect(screen.getByTestId('ai-notice').textContent).toBe(t('settings.ai.keyCleared'));
    expect((screen.getByTestId('ai-clear-key') as HTMLButtonElement).disabled).toBe(true);
    expect(mockApi.aiTest).not.toHaveBeenCalled();
  });

  it('does not call ai_test on load or save; only a user click sends the test request', async () => {
    renderSection();
    await screen.findByTestId('ai-test');
    expect(mockApi.aiTest).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('ai-model'), { target: { value: 'gpt-4o' } });
    expect((screen.getByTestId('ai-test') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('ai-test-hint').textContent).toBe(t('settings.ai.testNeedsSavedChanges'));

    mockApi.aiSettingsSet.mockResolvedValueOnce({ ...savedSettings, model: 'gpt-4o' });
    fireEvent.click(screen.getByTestId('ai-save'));
    await waitFor(() => expect(mockApi.aiSettingsSet).toHaveBeenCalledTimes(1));
    await waitFor(() => expect((screen.getByTestId('ai-test') as HTMLButtonElement).disabled).toBe(false));
    expect(mockApi.aiTest).not.toHaveBeenCalled();

    mockApi.aiTest.mockResolvedValueOnce({ ok: true, message: '连接成功', errorCode: null, latencyMs: 12 });
    fireEvent.click(screen.getByTestId('ai-test'));
    await waitFor(() => expect(mockApi.aiTest).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByTestId('ai-test-result').textContent).toBe(
        t('settings.ai.testOkLatency', { message: '连接成功', latency: 12 }),
      ),
    );
  });

  it('renders connection_test log metadata without exposing secrets', async () => {
    mockApi.aiLogList.mockResolvedValue({
      logs: [
        {
          id: 'ailog-1',
          at: '2026-12-15T10:00:00.000Z',
          provider: 'openai',
          feature: 'connection_test',
          fields: [],
          outcome: 'failed',
        },
      ],
    });
    renderSection();
    const table = await screen.findByRole('table');
    expect(within(table).getByText(t('aiFeature.connection_test'))).toBeInTheDocument();
    expect(within(table).getByText(t('settings.ai.outcome.failed'))).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('sk-');
  });

  it('clears a typed API Key when the vault locks', async () => {
    renderSection();
    const keyInput = (await screen.findByTestId('ai-api-key')) as HTMLInputElement;
    fireEvent.change(keyInput, { target: { value: 'sk-typed-before-lock' } });
    expect(keyInput.value).toBe('sk-typed-before-lock');
    useVaultStore.setState({ lockEpoch: 1 });
    await waitFor(() => expect((screen.getByTestId('ai-api-key') as HTMLInputElement).value).toBe(''));
    expect(document.body.textContent).not.toContain('sk-typed-before-lock');
  });
});
