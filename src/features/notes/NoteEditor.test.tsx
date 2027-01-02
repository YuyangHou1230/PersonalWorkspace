import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NoteDetail, NoteGetResult, NoteUpdateRequest } from '@/api/types';
import { ApiError } from '@/api/errors';
import { t } from '@/i18n';
import { useUiStore } from '@/stores/ui';
import { extractMarkdownHeadings, toggleMarkdownTaskAtIndex } from './markdownUtils';
import { NoteEditor } from './NoteEditor';

const { mockApi } = vi.hoisted(() => ({
  mockApi: {
    noteGet: vi.fn(),
    noteUpdate: vi.fn(),
    folderList: vi.fn(),
    tagList: vi.fn(),
    aiSettingsGet: vi.fn(),
  },
}));

vi.mock('@/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/client')>();
  return { ...actual, api: mockApi };
});

// CodeMirror needs real layout APIs; replace the editor with a plain textarea in tests.
vi.mock('./MarkdownEditor', () => ({
  MarkdownEditor: ({
    value,
    onChange,
    ariaLabel,
  }: {
    value: string;
    onChange: (value: string) => void;
    ariaLabel: string;
  }) => <textarea aria-label={ariaLabel} value={value} onChange={(event) => onChange(event.target.value)} />,
}));

function noteFixture(overrides: Partial<NoteDetail> = {}): NoteGetResult {
  const note: NoteDetail = {
    id: 'note-1',
    title: '原标题',
    bodyMd: '原正文',
    folderId: null,
    folderName: '',
    tagIds: [],
    tagNames: [],
    sensitivity: 'normal',
    effectiveSensitivity: 'normal',
    sensitivityOwn: false,
    source: { type: 'manual' },
    favorite: false,
    pinned: false,
    archived: false,
    createdAt: '2026-12-15T10:00:00.000Z',
    updatedAt: '2026-12-15T10:00:00.000Z',
    version: 1,
    attachments: [],
    aiEditedAt: null,
    aiFeature: null,
    ...overrides,
  };
  return { note, version: note.version };
}

function renderEditor() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter(
    [
      { path: '/notes/:id', element: <NoteEditor id="note-1" /> },
      { path: '/notes', element: <div>notes-list</div> },
    ],
    { initialEntries: ['/notes/note-1'] },
  );
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  useUiStore.setState({ noteViewMode: 'preview' });
  mockApi.noteGet.mockResolvedValue(noteFixture());
  mockApi.noteUpdate.mockImplementation(async (request: NoteUpdateRequest) => {
    const base = noteFixture();
    const nextVersion = request.version + 1;
    return {
      note: {
        ...base.note,
        title: request.title ?? base.note.title,
        bodyMd: request.bodyMd ?? base.note.bodyMd,
        version: nextVersion,
        updatedAt: '2026-12-15T11:00:00.000Z',
      },
      version: nextVersion,
    };
  });
  mockApi.folderList.mockResolvedValue({ folders: [] });
  mockApi.tagList.mockResolvedValue({ tags: [] });
  mockApi.aiSettingsGet.mockResolvedValue({
    enabled: true,
    provider: 'Anthropic',
    model: 'claude-sonnet-5-5',
    keySet: true,
    keyLast4: '1234',
  });
});

describe('NoteEditor', () => {
  it('auto-saves 2 seconds after typing stops and shows the saved state', async () => {
    renderEditor();
    const titleInput = await screen.findByLabelText(t('notes.titleAria'));
    fireEvent.change(titleInput, { target: { value: '新标题' } });

    await waitFor(() => expect(mockApi.noteUpdate).toHaveBeenCalledTimes(1), { timeout: 4000 });
    const request = mockApi.noteUpdate.mock.calls[0][0] as NoteUpdateRequest;
    expect(request).toMatchObject({
      id: 'note-1',
      title: '新标题',
      bodyMd: '原正文',
      version: 1,
    });
    await waitFor(() => expect(screen.getAllByText(t('saveIndicator.saved')).length).toBeGreaterThan(0));
  });

  it('shows the version conflict dialog and keeps the local input when the backend reports VERSION_CONFLICT', async () => {
    mockApi.noteUpdate.mockRejectedValueOnce(
      new ApiError({ code: 'VERSION_CONFLICT', message: 'version mismatch', retryable: true }),
    );
    renderEditor();
    const titleInput = await screen.findByLabelText(t('notes.titleAria'));
    fireEvent.change(titleInput, { target: { value: '冲突标题' } });

    await waitFor(() => expect(screen.getByText(t('notes.conflictTitle'))).toBeInTheDocument(), { timeout: 4000 });
    expect(screen.getByRole('button', { name: t('notes.conflictMerge') })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: t('notes.conflictKeepMine') })).toBeInTheDocument();
    expect(screen.getByLabelText(t('notes.titleAria'))).toHaveValue('冲突标题');
  });

  it('defaults to preview mode, persists view mode across remounts, and renders code block header', async () => {
    mockApi.noteGet.mockResolvedValue(
      noteFixture({
        bodyMd: '# 示例标题\n\n```bash\necho hello\n```',
      }),
    );

    const first = renderEditor();
    await screen.findByLabelText(t('notes.previewAria'));
    expect(screen.getByRole('button', { name: t('notes.modePreview') })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByLabelText(t('notes.editorAria'))).not.toBeInTheDocument();
    expect(screen.getByText('bash')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '复制代码' })).toBeInTheDocument();

    // Switch to split mode and verify persistence across unmount/remount
    fireEvent.click(screen.getByRole('button', { name: t('notes.modeSplit') }));
    expect(screen.getByRole('button', { name: t('notes.modeSplit') })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByLabelText(t('notes.editorAria'))).toBeInTheDocument();

    first.unmount();

    renderEditor();
    await screen.findByLabelText(t('notes.editorAria'));
    expect(screen.getByRole('button', { name: t('notes.modeSplit') })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByLabelText(t('notes.previewAria'))).toBeInTheDocument();
  });

  it('toggles task checkboxes directly in preview mode and renders TOC outline for multi-heading notes', async () => {
    const sampleMd = [
      '# 一、背景说明',
      '',
      '```md',
      '# 代码块里的假标题',
      '- [ ] 代码块里的假待办',
      '```',
      '',
      '## 二、后续跟进计划',
      '',
      '- [ ] 测试 24 小时有效期',
      '- [x] 已完成的项',
    ].join('\n');

    expect(extractMarkdownHeadings(sampleMd)).toEqual([
      { id: 'md-heading-0', level: 1, text: '一、背景说明' },
      { id: 'md-heading-1', level: 2, text: '二、后续跟进计划' },
    ]);
    expect(toggleMarkdownTaskAtIndex(sampleMd, 0)).toContain('- [x] 测试 24 小时有效期');

    mockApi.noteGet.mockResolvedValue(noteFixture({ bodyMd: sampleMd }));
    renderEditor();

    const toc = await screen.findByRole('navigation', { name: '文章目录' });
    expect(toc).toHaveTextContent('一、背景说明');
    expect(toc).toHaveTextContent('二、后续跟进计划');
    expect(toc).not.toHaveTextContent('代码块里的假标题');

    const checkboxes = screen.getAllByRole('checkbox');
    expect(checkboxes).toHaveLength(2);
    expect(checkboxes[0]).not.toBeChecked();
    expect(checkboxes[1]).toBeChecked();

    fireEvent.click(checkboxes[0]);
    expect(checkboxes[0]).toBeChecked();

    await waitFor(() => expect(mockApi.noteUpdate).toHaveBeenCalledTimes(1), { timeout: 4000 });
    const req = mockApi.noteUpdate.mock.calls[0][0] as NoteUpdateRequest;
    expect(req.bodyMd).toContain('- [x] 测试 24 小时有效期');
    expect(req.bodyMd).toContain('- [ ] 代码块里的假待办');
  });
});
