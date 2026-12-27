import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FolderNode, ItemListRequest, ItemSummary, TrashItem } from '@/api/types';
import { t } from '@/i18n';
import { NotesPage } from './NotesPage';

const { mockApi } = vi.hoisted(() => ({
  mockApi: {
    folderList: vi.fn(),
    folderCreate: vi.fn(),
    folderUpdate: vi.fn(),
    folderDelete: vi.fn(),
    itemList: vi.fn(),
    tagList: vi.fn(),
    trashList: vi.fn(),
    noteCreate: vi.fn(),
    noteUpdate: vi.fn(),
    itemMove: vi.fn(),
    itemSetFlags: vi.fn(),
  },
}));

vi.mock('@/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/client')>();
  return { ...actual, api: mockApi };
});

vi.mock('@/components/ListPane', () => ({
  ListPane: ({
    items,
    getId,
    renderItem,
    emptyState,
    loading,
    onSelect,
  }: {
    items: ItemSummary[];
    getId: (item: ItemSummary) => string;
    renderItem: (item: ItemSummary, state: { selected: boolean; active: boolean; multiSelected: boolean }) => ReactNode;
    emptyState?: ReactNode;
    loading?: boolean;
    onSelect?: (item: ItemSummary, index: number) => void;
  }) => {
    if (loading) return <div data-testid="list-loading">loading</div>;
    if (items.length === 0) return <div data-testid="list-empty">{emptyState}</div>;
    return (
      <div data-testid="note-list">
        {items.map((item, index) => (
          <div
            key={getId(item)}
            data-testid={`item-${item.id}`}
            role="option"
            onClick={() => onSelect?.(item, index)}
          >
            {renderItem(item, { selected: false, active: false, multiSelected: false })}
          </div>
        ))}
      </div>
    );
  },
}));

function folder(overrides: Partial<FolderNode> & { id: string; name: string }): FolderNode {
  return {
    module: 'note',
    parentId: null,
    sensitivity: null,
    effectiveSensitivity: 'normal',
    children: [],
    ...overrides,
  };
}

function note(overrides: Partial<ItemSummary> & { id: string; title: string }): ItemSummary {
  return {
    type: 'note',
    snippet: '',
    folderId: null,
    folderName: '',
    tagIds: [],
    tagNames: [],
    sensitivity: 'normal',
    effectiveSensitivity: 'normal',
    source: { type: 'manual' },
    favorite: false,
    pinned: false,
    archived: false,
    createdAt: '2026-12-01T09:00:00.000Z',
    updatedAt: '2026-12-01T09:00:00.000Z',
    ...overrides,
  };
}

const baseFolders: FolderNode[] = [
  folder({ id: 'folder-inbox', name: '收件箱' }),
  folder({
    id: 'folder-work',
    name: '工作',
    children: [folder({ id: 'folder-meetings', parentId: 'folder-work', name: '周会' })],
  }),
  folder({ id: 'folder-private', name: '私人备忘', sensitivity: 'private', effectiveSensitivity: 'private' }),
];

const baseNotes: ItemSummary[] = [
  note({ id: 'n-inbox', title: '收件箱随手记', folderId: 'folder-inbox', updatedAt: '2026-12-16T09:00:00.000Z' }),
  note({ id: 'n-meeting', title: '周会记录', folderId: 'folder-meetings', updatedAt: '2026-12-15T09:00:00.000Z' }),
  note({
    id: 'n-work',
    title: '工作计划',
    folderId: 'folder-work',
    favorite: true,
    updatedAt: '2026-12-14T09:00:00.000Z',
  }),
  note({ id: 'n-uncat', title: '未分类草稿', folderId: null, updatedAt: '2026-12-13T09:00:00.000Z' }),
  note({
    id: 'n-private',
    title: '私人备忘笔记',
    folderId: 'folder-private',
    effectiveSensitivity: 'private',
    updatedAt: '2026-12-12T09:00:00.000Z',
  }),
  note({
    id: 'n-archived',
    title: '已归档旧计划',
    folderId: 'folder-work',
    archived: true,
    updatedAt: '2026-11-01T09:00:00.000Z',
  }),
];

const trashItems: TrashItem[] = [
  { id: 'trash-note', type: 'note', title: '已删除笔记', deletedAt: '2026-12-10T09:00:00.000Z', purgeAt: '2027-01-09T09:00:00.000Z', daysLeft: 20 },
  { id: 'trash-sw', type: 'software', title: '已删除软件', deletedAt: '2026-12-10T09:00:00.000Z', purgeAt: '2027-01-09T09:00:00.000Z', daysLeft: 20 },
];

let currentFolders: FolderNode[] = baseFolders;
let currentNotes: ItemSummary[] = baseNotes;

function LocationEcho() {
  const location = useLocation();
  return <div data-testid="location">{`${location.pathname}${location.search}`}</div>;
}

function renderNotes(initialEntry = '/notes') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <LocationEcho />
        <Routes>
          <Route path="/notes" element={<NotesPage />} />
          <Route path="/notes/:id" element={<div>note-detail</div>} />
          <Route path="/trash" element={<div>trash-page</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  currentFolders = baseFolders;
  currentNotes = baseNotes;
  mockApi.folderList.mockImplementation(async () => ({ folders: currentFolders }));
  mockApi.tagList.mockResolvedValue({ tags: [] });
  mockApi.trashList.mockResolvedValue({ items: trashItems });
  mockApi.itemList.mockImplementation(async (request: ItemListRequest) => {
    const source = request.type === 'note' ? currentNotes : [];
    let items = source.filter((item) => (request.archived ? item.archived : !item.archived));
    items = items.filter((item) => {
      if (request.folderId !== undefined && request.folderId !== null && item.folderId !== request.folderId) return false;
      if (request.tagIds && request.tagIds.length > 0 && !request.tagIds.some((id) => item.tagIds.includes(id))) return false;
      if (request.source && item.source.type !== request.source) return false;
      if (request.favorite && !item.favorite) return false;
      return true;
    });
    items = [...items].sort((a, b) => {
      if (request.sort === 'title') return a.title.localeCompare(b.title, 'zh-CN');
      if (request.sort === 'created') return b.createdAt.localeCompare(a.createdAt);
      return b.updatedAt.localeCompare(a.updatedAt);
    });
    return { items: items.slice(0, request.limit ?? 200), nextCursor: null };
  });
});

function openCategoryPicker() {
  const trigger = screen.getByTestId('notes-category-picker');
  if (trigger.getAttribute('aria-expanded') !== 'true') {
    fireEvent.click(trigger);
  }
  return trigger;
}

function viewButton(name: string) {
  openCategoryPicker();
  return screen.getByRole('button', { name: new RegExp(`^${name}`) });
}

describe('NotesPage category navigation (G2)', () => {
  it('shows fixed system views and keeps legacy categories with counts and without merging duplicates', async () => {
    currentFolders = [
      ...baseFolders,
      folder({ id: 'folder-legacy-a', name: '旧分类' }),
      folder({ id: 'folder-legacy-b', name: '旧分类' }),
    ];
    currentNotes = [
      ...baseNotes,
      note({ id: 'n-legacy-a', title: '旧分类笔记 A', folderId: 'folder-legacy-a', folderName: '旧分类' }),
      note({ id: 'n-legacy-b', title: '旧分类笔记 B', folderId: 'folder-legacy-b', folderName: '旧分类' }),
    ];
    renderNotes();
    await screen.findByText('收件箱随手记');
    openCategoryPicker();

    for (const label of [
      t('notes.view.all'),
      t('notes.view.recent'),
      t('notes.view.favorites'),
      t('notes.view.uncategorized'),
    ]) {
      expect(screen.getByRole('button', { name: new RegExp(`^${label}`) })).toBeInTheDocument();
    }
    expect(screen.getByRole('link', { name: new RegExp(`^${t('notes.view.trash')}`) })).toHaveAttribute('href', '/trash');

    // Counts: 7 active notes, 1 favorite, 1 uncategorized, 1 note in trash.
    expect(within(viewButton(t('notes.view.all'))).getByText('7')).toBeInTheDocument();
    expect(within(viewButton(t('notes.view.recent'))).getByText('7')).toBeInTheDocument();
    expect(within(viewButton(t('notes.view.favorites'))).getByText('1')).toBeInTheDocument();
    expect(within(viewButton(t('notes.view.uncategorized'))).getByText('1')).toBeInTheDocument();
    expect(within(screen.getByRole('link', { name: new RegExp(`^${t('notes.view.trash')}`) })).getByText('1')).toBeInTheDocument();

    // All legacy categories remain, including 收件箱 as a regular user category.
    expect(screen.getAllByRole('button', { name: /^收件箱/ })).toHaveLength(1);
    expect(within(viewButton('工作')).getByText('1')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /^周会/ })).toHaveLength(1);
    expect(within(viewButton('周会')).getByText('1')).toBeInTheDocument();
    expect(within(viewButton('私人备忘')).getByText('1')).toBeInTheDocument();

    // Two folders sharing an old name are both listed (not merged); each keeps its own notes.
    const legacyButtons = screen.getAllByRole('button', { name: /^旧分类/ });
    expect(legacyButtons).toHaveLength(2);
    expect(within(legacyButtons[0]).getByText('1')).toBeInTheDocument();
    expect(within(legacyButtons[1]).getByText('1')).toBeInTheDocument();

    fireEvent.click(legacyButtons[0]);
    await waitFor(() =>
      expect(mockApi.itemList.mock.calls.some(([request]) => (request as ItemListRequest).folderId === 'folder-legacy-a')).toBe(true),
    );
    await waitFor(() => expect(screen.getByTestId('item-n-legacy-a')).toBeInTheDocument());
    expect(screen.queryByTestId('item-n-legacy-b')).toBeNull();
    openCategoryPicker();
    expect(screen.getAllByRole('button', { name: /^旧分类/ })).toHaveLength(2);
  });

  it('collapses and expands user categories, auto-expanding when many categories or an active folder needs it', async () => {
    const view = renderNotes();
    await screen.findByText('收件箱随手记');
    openCategoryPicker();
    const toggle = screen.getByRole('button', { name: new RegExp(`^${t('notes.categories')}`) });
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('searchbox', { name: t('notes.categorySearch') })).toBeInTheDocument();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('button', { name: /^工作/ })).toBeNull();
    expect(screen.queryByRole('searchbox', { name: t('notes.categorySearch') })).toBeNull();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: /^工作/ })).toBeInTheDocument();
    view.unmount();

    // With many categories the section stays collapsed by default so system views are not crowded.
    currentFolders = [
      ...baseFolders,
      ...Array.from({ length: 6 }, (_, index) => folder({ id: `folder-extra-${index}`, name: `分类${index}` })),
    ];
    const many = renderNotes();
    await screen.findByText('收件箱随手记');
    openCategoryPicker();
    const manyToggle = screen.getByRole('button', { name: new RegExp(`^${t('notes.categories')}`) });
    expect(manyToggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('button', { name: /^分类0/ })).toBeNull();
    many.unmount();

    // Refreshing with an active folder URL auto-expands and echoes the active category.
    renderNotes('/notes?folder=folder-work');
    await screen.findByText('工作计划');
    openCategoryPicker();
    expect(screen.getByRole('button', { name: new RegExp(`^${t('notes.categories')}`) })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: /^工作/ })).toHaveAttribute('aria-current', 'true');
  });

  it('filters user categories by search while keeping the tree context', async () => {
    renderNotes();
    await screen.findByText('收件箱随手记');
    openCategoryPicker();
    const search = screen.getByRole('searchbox', { name: t('notes.categorySearch') });

    fireEvent.change(search, { target: { value: '周' } });
    expect(screen.getByRole('button', { name: /^周会/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^工作/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^私人备忘/ })).toBeNull();

    fireEvent.change(search, { target: { value: '不存在' } });
    expect(screen.getByText(t('notes.categorySearchEmpty'))).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^周会/ })).toBeNull();

    fireEvent.change(search, { target: { value: '' } });
    expect(screen.getByRole('button', { name: /^私人备忘/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^收件箱/ })).toBeInTheDocument();
  });

  it('filters by system views, echoes the active view in the URL, and restores it after refresh', async () => {
    const first = renderNotes();
    await screen.findByText('收件箱随手记');

    // 收藏
    fireEvent.click(viewButton(t('notes.view.favorites')));
    await waitFor(() =>
      expect(mockApi.itemList.mock.calls.some(([request]) => (request as ItemListRequest).favorite === true)).toBe(true),
    );
    await waitFor(() => expect(screen.getByTestId('item-n-work')).toBeInTheDocument());
    expect(screen.queryByTestId('item-n-inbox')).toBeNull();
    expect(screen.getByTestId('location')).toHaveTextContent('/notes?view=favorites');
    expect(viewButton(t('notes.view.favorites'))).toHaveAttribute('aria-current', 'true');

    // Opening a note keeps the current view in the URL so refreshing/returning echoes it.
    fireEvent.click(screen.getByTestId('item-n-work'));
    await screen.findByText('note-detail');
    expect(screen.getByTestId('location')).toHaveTextContent('/notes/n-work?view=favorites');

    // Refresh (fresh mount + fresh query cache) restores favorites view from the URL.
    first.unmount();
    const refreshed = renderNotes('/notes?view=favorites');
    await waitFor(() =>
      expect(mockApi.itemList.mock.calls.some(([request]) => (request as ItemListRequest).favorite === true)).toBe(true),
    );
    await waitFor(() => expect(screen.getByTestId('item-n-work')).toBeInTheDocument());
    expect(screen.queryByTestId('item-n-inbox')).toBeNull();
    expect(viewButton(t('notes.view.favorites'))).toHaveAttribute('aria-current', 'true');
    expect(screen.getByTestId('location')).toHaveTextContent('/notes?view=favorites');
    refreshed.unmount();

    // 未分类 (client-side filter over the returned page, no API change)
    renderNotes();
    await screen.findByText('收件箱随手记');
    fireEvent.click(viewButton(t('notes.view.uncategorized')));
    await waitFor(() => expect(screen.getByTestId('item-n-uncat')).toBeInTheDocument());
    expect(screen.queryByTestId('item-n-inbox')).toBeNull();
    expect(screen.getByTestId('location')).toHaveTextContent('/notes?view=uncategorized');

    // 最近 (most recently updated first, capped at 20)
    fireEvent.click(viewButton(t('notes.view.recent')));
    await waitFor(() => expect(screen.getByTestId('note-list')).toBeInTheDocument());
    expect(screen.getByTestId('location')).toHaveTextContent('/notes?view=recent');
    expect(viewButton(t('notes.view.recent'))).toHaveAttribute('aria-current', 'true');
    const recentIds = screen.getAllByTestId(/^item-/).map((node) => node.getAttribute('data-testid'));
    expect(recentIds).toEqual(['item-n-inbox', 'item-n-meeting', 'item-n-work', 'item-n-uncat', 'item-n-private']);

    // 全部 (default view in the URL)
    fireEvent.click(viewButton(t('notes.view.all')));
    await waitFor(() => expect(screen.getByTestId('item-n-inbox')).toBeInTheDocument());
    expect(screen.queryByTestId('item-n-archived')).toBeNull();
    expect(screen.getByTestId('location')).toHaveTextContent('/notes');

    // 已归档 retained for existing archived notes
    fireEvent.click(viewButton(t('notes.view.archived')));
    await waitFor(() => expect(screen.getByTestId('item-n-archived')).toBeInTheDocument());
    expect(screen.queryByTestId('item-n-inbox')).toBeNull();
    expect(screen.getByTestId('location')).toHaveTextContent('/notes?view=archived');

    // 回收站 system view links to the trash page
    openCategoryPicker();
    fireEvent.click(screen.getByRole('link', { name: new RegExp(`^${t('notes.view.trash')}`) }));
    await screen.findByText('trash-page');
    expect(screen.getByTestId('location')).toHaveTextContent('/trash');
  });

  it('shows view and category specific empty states', async () => {
    currentFolders = [...baseFolders, folder({ id: 'folder-empty', name: '空分类' })];
    const first = renderNotes();
    await screen.findByText('收件箱随手记');

    fireEvent.click(viewButton('空分类'));
    await waitFor(() => expect(screen.getByTestId('list-empty')).toHaveTextContent(t('notes.emptyFolder', { name: '空分类' })));
    expect(within(viewButton('空分类')).getByText('0')).toBeInTheDocument();
    first.unmount();

    currentNotes = [];
    renderNotes();
    await waitFor(() => expect(screen.getByTestId('list-empty')).toHaveTextContent(t('notes.empty')));
    fireEvent.click(viewButton(t('notes.view.favorites')));
    await waitFor(() => expect(screen.getByTestId('list-empty')).toHaveTextContent(t('notes.emptyFavorites')));
    fireEvent.click(screen.getByRole('button', { name: t('notes.emptyViewAction') }));
    await waitFor(() => expect(screen.getByTestId('list-empty')).toHaveTextContent(t('notes.empty')));
  });

  it('keeps legacy categories and note assignments after switching and refreshing without writing data', async () => {
    const first = renderNotes('/notes?folder=folder-work');
    await waitFor(() => expect(screen.getByTestId('item-n-work')).toBeInTheDocument());
    expect(screen.queryByTestId('item-n-meeting')).toBeNull();
    expect(viewButton('工作')).toHaveAttribute('aria-current', 'true');
    expect(screen.getByTestId('location')).toHaveTextContent('/notes?folder=folder-work');
    expect(mockApi.itemList.mock.calls.some(([request]) => (request as ItemListRequest).folderId === 'folder-work')).toBe(true);
    first.unmount();

    // Simulated refresh: same URL and old folders/notes still produce the same assignment.
    renderNotes('/notes?folder=folder-work');
    await waitFor(() => expect(screen.getByTestId('item-n-work')).toBeInTheDocument());
    openCategoryPicker();
    expect(screen.getByRole('button', { name: /^收件箱/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^周会/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^私人备忘/ })).toBeInTheDocument();
    expect(viewButton('工作')).toHaveAttribute('aria-current', 'true');

    fireEvent.click(viewButton('周会'));
    await waitFor(() => expect(screen.getByTestId('item-n-meeting')).toBeInTheDocument());
    expect(screen.queryByTestId('item-n-work')).toBeNull();
    await waitFor(() =>
      expect(mockApi.itemList.mock.calls.some(([request]) => (request as ItemListRequest).folderId === 'folder-meetings')).toBe(true),
    );

    // No migration, merge, or batch rewrite API was invoked by the navigation.
    expect(mockApi.folderCreate).not.toHaveBeenCalled();
    expect(mockApi.folderUpdate).not.toHaveBeenCalled();
    expect(mockApi.folderDelete).not.toHaveBeenCalled();
    expect(mockApi.noteCreate).not.toHaveBeenCalled();
    expect(mockApi.noteUpdate).not.toHaveBeenCalled();
    expect(mockApi.itemMove).not.toHaveBeenCalled();
    expect(mockApi.itemSetFlags).not.toHaveBeenCalled();
  });
});
