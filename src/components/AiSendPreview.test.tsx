import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ComponentProps } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '@/i18n';
import { AiSendPreview } from './AiSendPreview';
import { ApiError } from '@/api/errors';

const { mockApi } = vi.hoisted(() => ({
  mockApi: {
    aiPrepare: vi.fn(),
    aiSend: vi.fn(),
    aiCancel: vi.fn(),
  },
}));

vi.mock('@/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/client')>();
  return { ...actual, api: mockApi };
});

const prepareResult = {
  prepareId: 'prepare-1',
  provider: 'Anthropic',
  model: 'claude-sonnet-5-5',
  messages: [
    { role: 'system' as const, content: '你是整理助手。' },
    { role: 'user' as const, content: '标题：周会记录\n正文四字' },
  ],
  totalChars: 20,
  warnings: ['测试警告一'],
  fieldNames: ['title', 'body'],
};

const privatePrepareResult = {
  ...prepareResult,
  prepareId: 'prepare-private-2',
  messages: [
    { role: 'system' as const, content: '你是整理助手（私人授权）。' },
    { role: 'user' as const, content: '标题：私人笔记\n正文内容' },
  ],
  warnings: ['该笔记为私人等级，本次已由用户单独授权发送。'],
};

function newClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

function renderPreview(props?: Partial<ComponentProps<typeof AiSendPreview>>) {
  const onOpenChange = vi.fn();
  const onSent = vi.fn();
  const ui = (
    <QueryClientProvider client={newClient()}>
      <MemoryRouter>
        <AiSendPreview
          open
          onOpenChange={onOpenChange}
          feature="summary"
          itemId="note-1"
          initialFields={['title', 'body']}
          onSent={onSent}
          {...props}
        />
      </MemoryRouter>
    </QueryClientProvider>
  );
  return { ...render(ui), onOpenChange, onSent };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockApi.aiPrepare.mockResolvedValue(prepareResult);
  mockApi.aiSend.mockResolvedValue({
    result: {
      id: 'result-1',
      feature: 'summary',
      provider: 'Anthropic',
      model: 'claude-sonnet-5-5',
      createdAt: new Date().toISOString(),
      summary: '摘要内容',
    },
  });
  mockApi.aiCancel.mockResolvedValue({ ok: true });
});

describe('AiSendPreview', () => {
  it('shows the exact outbound messages, totalChars and warnings returned by ai_prepare and sends nothing on cancel', async () => {
    const { onOpenChange } = renderPreview();
    expect(await screen.findByText('你是整理助手。')).toBeInTheDocument();
    expect(screen.getByText(/正文四字/)).toBeInTheDocument();
    expect(screen.getByText(t('aiPreview.role.system'))).toBeInTheDocument();
    expect(screen.getByText(t('aiPreview.role.user'))).toBeInTheDocument();
    expect(screen.getByText(t('aiPreview.totalChars', { count: 20 }))).toBeInTheDocument();
    expect(screen.getByText('测试警告一')).toBeInTheDocument();
    expect(mockApi.aiPrepare).toHaveBeenCalledWith({
      feature: 'summary',
      itemId: 'note-1',
      fields: ['title', 'body'],
      allowPrivate: false,
    });

    fireEvent.click(screen.getByRole('button', { name: t('aiPreview.cancel') }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(mockApi.aiSend).not.toHaveBeenCalled();
  });

  it('sends with the prepareId when the user confirms', async () => {
    const { onOpenChange, onSent } = renderPreview();
    await screen.findByText('你是整理助手。');
    fireEvent.click(screen.getByRole('button', { name: t('aiPreview.send') }));
    await waitFor(() => expect(mockApi.aiSend).toHaveBeenCalledWith({ prepareId: 'prepare-1' }));
    await waitFor(() => expect(onSent).toHaveBeenCalled());
    expect(onSent.mock.calls[0][0]).toMatchObject({ id: 'result-1', summary: '摘要内容' });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('shows only the blocked reason and no send button when ai_prepare returns AI_BLOCKED_SECRET', async () => {
    mockApi.aiPrepare.mockRejectedValueOnce(
      new ApiError({ code: 'AI_BLOCKED_SECRET', message: 'blocked', retryable: false }),
    );
    renderPreview();
    expect(await screen.findByText(t('aiPreview.blockedTitle'))).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: t('aiPreview.send') })).toBeNull();
    expect(mockApi.aiSend).not.toHaveBeenCalled();
  });

  it('requires per-request consent for private notes and never asks allowPrivate=true before the checkbox is ticked', async () => {
    mockApi.aiPrepare
      .mockRejectedValueOnce(new ApiError({ code: 'AI_PRIVATE_CONSENT_REQUIRED', message: 'consent', retryable: false }))
      .mockResolvedValueOnce(privatePrepareResult);
    renderPreview();

    expect(await screen.findByText(t('aiPreview.privateTitle'))).toBeInTheDocument();
    expect(screen.getByRole('button', { name: t('aiPreview.send') })).toBeDisabled();
    const consentCheckbox = screen.getByRole('checkbox', { name: t('aiPreview.privateConsent') });
    // R14: the private consent checkbox must default to unchecked.
    expect(consentCheckbox).not.toBeChecked();

    // R2: before the user ticks the consent checkbox, no invoke asked for allowPrivate=true.
    const beforeConsent = mockApi.aiPrepare.mock.calls;
    expect(beforeConsent.length).toBeGreaterThan(0);
    expect(beforeConsent.every(([request]) => request.allowPrivate === false)).toBe(true);
    expect(mockApi.aiPrepare).not.toHaveBeenCalledWith(expect.objectContaining({ allowPrivate: true }));

    fireEvent.click(consentCheckbox);
    await waitFor(() =>
      expect(mockApi.aiPrepare).toHaveBeenLastCalledWith({
        feature: 'summary',
        itemId: 'note-1',
        fields: ['title', 'body'],
        allowPrivate: true,
      }),
    );
    expect(await screen.findByText('你是整理助手（私人授权）。')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: t('aiPreview.send') })).toBeEnabled());

    fireEvent.click(screen.getByRole('button', { name: t('aiPreview.send') }));
    await waitFor(() => expect(mockApi.aiSend).toHaveBeenCalledWith({ prepareId: 'prepare-private-2' }));
  });
});
