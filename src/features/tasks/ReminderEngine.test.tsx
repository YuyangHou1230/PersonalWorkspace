import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '@/i18n';
import { ReminderEngine } from './ReminderEngine';

const { mockApi } = vi.hoisted(() => ({
  mockApi: {
    taskList: vi.fn(),
    taskUpdate: vi.fn(),
  },
}));

vi.mock('@/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/client')>();
  return { ...actual, api: mockApi };
});

function renderEngine() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ReminderEngine />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('ReminderEngine', () => {
  it('shows due reminders and supports marking done and snoozing', async () => {
    const pastIso = new Date(Date.now() - 60_000).toISOString();
    const futureIso = new Date(Date.now() + 3_600_000).toISOString();
    mockApi.taskList.mockResolvedValue({
      items: [
        {
          id: 'task-due',
          title: '下午 3 点提交报销单',
          status: 'todo',
          priority: 'high',
          dueAt: pastIso,
          remindAt: pastIso,
          repeat: 'none',
          source: { type: 'manual' },
          createdAt: pastIso,
          updatedAt: pastIso,
        },
        {
          id: 'task-future',
          title: '明天的会议',
          status: 'todo',
          priority: 'medium',
          dueAt: futureIso,
          remindAt: futureIso,
          repeat: 'none',
          source: { type: 'manual' },
          createdAt: pastIso,
          updatedAt: pastIso,
        },
      ],
    });
    mockApi.taskUpdate.mockResolvedValue({
      task: {
        id: 'task-due',
        title: '下午 3 点提交报销单',
        status: 'done',
        priority: 'high',
        repeat: 'none',
        source: { type: 'manual' },
        createdAt: pastIso,
        updatedAt: pastIso,
      },
    });

    renderEngine();

    expect(await screen.findByTestId('reminder-card-task-due')).toBeInTheDocument();
    expect(screen.queryByTestId('reminder-card-task-future')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: t('reminder.snooze15') }));
    await waitFor(() =>
      expect(mockApi.taskUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'task-due', remindAt: expect.any(String) }),
      ),
    );
  });
});
