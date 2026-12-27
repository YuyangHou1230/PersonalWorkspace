import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Archive,
  ChevronDown,
  ChevronRight,
  Clock,
  FilePlus2,
  Folder,
  FolderOpen,
  Inbox,
  Library,
  MoreHorizontal,
  PanelLeftClose,
  Pin,
  Plus,
  Search,
  Star,
  Trash2,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactElement } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, errorMessage } from '@/api/client';
import type { FolderNode, ItemSummary, SensitivityLevel, SortOption, SourceType } from '@/api/types';
import { SensitivityBadge, SourceBadge } from '@/components/Badges';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Dialog } from '@/components/Dialog';
import { EmptyState } from '@/components/EmptyState';
import { ErrorState } from '@/components/ErrorState';
import { useFolderTree } from '@/components/FolderPicker';
import { ListPane } from '@/components/ListPane';
import { SelectField } from '@/components/SelectField';
import { queryKeys } from '@/hooks/queryKeys';
import { t } from '@/i18n';
import { useUiStore } from '@/stores/ui';
import { formatRelativeTime } from '@/utils/format';
import { NoteEditor } from './NoteEditor';
import styles from './NotesPage.module.css';

/**
 * System views are fixed, app-level entry points (全部/最近/收藏/未分类/回收站).
 * User categories are the existing note folders, kept separate and never merged.
 */
type NotesView =
  | { kind: 'all' }
  | { kind: 'recent' }
  | { kind: 'favorites' }
  | { kind: 'uncategorized' }
  | { kind: 'archived' }
  | { kind: 'folder'; folderId: string };

interface NoteCounts {
  all?: number;
  recent?: number;
  favorites?: number;
  uncategorized?: number;
  byFolder?: Map<string, number>;
}

const RECENT_LIMIT = 20;
const AUTO_EXPAND_CATEGORY_LIMIT = 6;

interface FolderDialogState {
  mode: 'create' | 'rename' | 'sensitivity';
  parentId?: string | null;
  folder?: FolderNode;
}

function flattenFolders(nodes: FolderNode[]): FolderNode[] {
  const out: FolderNode[] = [];
  const walk = (list: FolderNode[]) => {
    for (const node of list) {
      out.push(node);
      walk(node.children);
    }
  };
  walk(nodes);
  return out;
}

function collectSubtreeIds(folder: FolderNode): string[] {
  const ids = [folder.id];
  for (const child of folder.children) ids.push(...collectSubtreeIds(child));
  return ids;
}

function viewFromSearchParams(params: URLSearchParams): NotesView {
  const folderId = params.get('folder');
  if (folderId) return { kind: 'folder', folderId };
  const view = params.get('view');
  if (view === 'recent' || view === 'favorites' || view === 'uncategorized' || view === 'archived') {
    return { kind: view };
  }
  return { kind: 'all' };
}

function viewSearchParams(view: NotesView): URLSearchParams {
  const params = new URLSearchParams();
  if (view.kind === 'folder') params.set('folder', view.folderId);
  else if (view.kind !== 'all') params.set('view', view.kind);
  return params;
}

/** Keep the tree shape while filtering category names (matching nodes keep their subtree). */
function filterFolderTree(nodes: FolderNode[], query: string): FolderNode[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return nodes;
  const walk = (list: FolderNode[]): FolderNode[] => {
    const out: FolderNode[] = [];
    for (const node of list) {
      if (node.name.toLowerCase().includes(needle)) {
        out.push(node);
        continue;
      }
      const children = walk(node.children);
      if (children.length > 0) out.push({ ...node, children });
    }
    return out;
  };
  return walk(nodes);
}

export function NotesPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const queryClient = useQueryClient();
  const addToast = useUiStore((state) => state.addToast);
  const listWidth = useUiStore((state) => state.listPaneWidth);
  const setListPaneWidth = useUiStore((state) => state.setListPaneWidth);
  const notesListCollapsed = useUiStore((state) => state.notesListCollapsed);
  const setNotesListCollapsed = useUiStore((state) => state.setNotesListCollapsed);

  const foldersQuery = useFolderTree('note');
  const tagsQuery = useQuery({
    queryKey: queryKeys.tags,
    queryFn: async () => (await api.tagList()).tags,
    staleTime: 10_000,
  });

  const [tagFilter, setTagFilter] = useState('all');
  const [sourceFilter, setSourceFilter] = useState('all');
  const [sort, setSort] = useState<SortOption>('updated');
  const [categoryMenuOpen, setCategoryMenuOpen] = useState(false);
  const [categorySearch, setCategorySearch] = useState('');
  const [categoriesOpenOverride, setCategoriesOpenOverride] = useState<boolean | null>(null);
  const pickerRef = useRef<HTMLDivElement | null>(null);
  const contextMenuRef = useRef<HTMLDivElement | null>(null);

  const [contextMenu, setContextMenu] = useState<{ folderId: string; x: number; y: number } | null>(null);
  const [folderDialog, setFolderDialog] = useState<FolderDialogState | null>(null);
  const [folderName, setFolderName] = useState('');
  const [sensitivityChoice, setSensitivityChoice] = useState<'inherit' | SensitivityLevel>('inherit');
  const [deleteTarget, setDeleteTarget] = useState<{ folder: FolderNode; count: number } | null>(null);
  const [deleting, setDeleting] = useState(false);

  const allFolders = useMemo(() => flattenFolders(foldersQuery.data ?? []), [foldersQuery.data]);
  const inboxFolder = allFolders.find((folder) => folder.name === t('folder.inbox'));
  const inboxId = inboxFolder?.id ?? null;

  const rawView = useMemo(() => viewFromSearchParams(searchParams), [searchParams]);
  // If the URL points at a folder that no longer exists, fall back to "全部" instead of showing a broken filter.
  const activeView = useMemo<NotesView>(() => {
    if (
      rawView.kind === 'folder' &&
      !foldersQuery.isLoading &&
      !foldersQuery.isError &&
      !allFolders.some((folder) => folder.id === rawView.folderId)
    ) {
      return { kind: 'all' };
    }
    return rawView;
  }, [rawView, foldersQuery.isLoading, foldersQuery.isError, allFolders]);
  const activeFolder =
    activeView.kind === 'folder' ? allFolders.find((folder) => folder.id === activeView.folderId) : undefined;
  const activeFolderId = activeView.kind === 'folder' ? activeView.folderId : null;

  const effectiveSort: SortOption = activeView.kind === 'recent' ? 'updated' : sort;

  // Read-only overview used only for navigation counts and "最近"; it never writes or migrates data.
  const overviewQuery = useQuery({
    queryKey: queryKeys.items('note', { archived: false, sort: 'updated' }),
    queryFn: () => api.itemList({ type: 'note', archived: false, sort: 'updated', limit: 200 }),
  });

  const trashQuery = useQuery({
    queryKey: queryKeys.trash,
    queryFn: () => api.trashList(),
  });

  const listParams = useMemo(() => {
    const params: Record<string, unknown> = {
      archived: activeView.kind === 'archived',
      sort: effectiveSort,
    };
    if (activeView.kind === 'folder') params.folderId = activeView.folderId;
    if (activeView.kind === 'favorites') params.favorite = true;
    if (activeView.kind === 'recent') params.recent = true;
    if (activeView.kind === 'uncategorized') params.uncategorized = true;
    if (tagFilter !== 'all') params.tagId = tagFilter;
    if (sourceFilter !== 'all') params.source = sourceFilter;
    return params;
  }, [activeView, effectiveSort, tagFilter, sourceFilter]);

  const listQuery = useQuery({
    queryKey: queryKeys.items('note', listParams),
    queryFn: async () => {
      const result = await api.itemList({
        type: 'note',
        folderId: activeView.kind === 'folder' ? activeView.folderId : undefined,
        archived: activeView.kind === 'archived',
        favorite: activeView.kind === 'favorites' ? true : undefined,
        tagIds: tagFilter !== 'all' ? [tagFilter] : undefined,
        source: sourceFilter !== 'all' ? (sourceFilter as SourceType) : undefined,
        sort: effectiveSort,
        limit: 200,
      });
      let items = result.items;
      // The list API has no "uncategorized" filter; filter the returned page locally without changing API semantics.
      if (activeView.kind === 'uncategorized') items = items.filter((item) => item.folderId === null);
      if (activeView.kind === 'recent') items = items.slice(0, RECENT_LIMIT);
      return { ...result, items };
    },
  });

  const counts = useMemo<NoteCounts>(() => {
    const items = overviewQuery.data?.items;
    if (!items) return {};
    const byFolder = new Map<string, number>();
    let favorites = 0;
    let uncategorized = 0;
    for (const item of items) {
      if (item.favorite) favorites += 1;
      if (item.folderId === null) uncategorized += 1;
      else byFolder.set(item.folderId, (byFolder.get(item.folderId) ?? 0) + 1);
    }
    return {
      all: items.length,
      recent: Math.min(items.length, RECENT_LIMIT),
      favorites,
      uncategorized,
      byFolder,
    };
  }, [overviewQuery.data]);

  const trashNoteCount = trashQuery.data
    ? trashQuery.data.items.filter((item) => item.type === 'note').length
    : undefined;

  const viewSearch = useMemo(() => {
    const qs = viewSearchParams(activeView).toString();
    return qs ? `?${qs}` : '';
  }, [activeView]);

  const selectView = (next: NotesView) => {
    setSearchParams(viewSearchParams(next), { replace: true });
    setCategoryMenuOpen(false);
  };

  const noteLink = (noteId: string) => `/notes/${noteId}${viewSearch}`;

  const folderTree = useMemo(
    () => filterFolderTree(foldersQuery.data ?? [], categorySearch),
    [foldersQuery.data, categorySearch],
  );
  const defaultCategoriesOpen =
    activeFolderId !== null || (!foldersQuery.isLoading && allFolders.length <= AUTO_EXPAND_CATEGORY_LIMIT);
  const categoriesOpen = categoriesOpenOverride ?? defaultCategoriesOpen;
  const toggleCategories = () => setCategoriesOpenOverride(!categoriesOpen);

  const creatingRef = useRef(false);

  const createNote = async (folderIdForNew: string | null) => {
    try {
      const result = await api.noteCreate({ folderId: folderIdForNew });
      await queryClient.invalidateQueries({ queryKey: queryKeys.itemsRoot('note') });
      navigate(noteLink(result.note.id));
    } catch (error) {
      addToast({ kind: 'error', message: errorMessage(error), persistent: true });
    }
  };

  // Ctrl+N / ?new=1 → create a note then open it.
  useEffect(() => {
    if (searchParams.get('new') !== '1' || creatingRef.current) return;
    if (foldersQuery.isPending) return;
    creatingRef.current = true;
    const targetFolder = activeFolderId ?? inboxId;
    (async () => {
      try {
        const result = await api.noteCreate({ folderId: targetFolder });
        await queryClient.invalidateQueries({ queryKey: queryKeys.itemsRoot('note') });
        navigate(noteLink(result.note.id), { replace: true });
      } catch (error) {
        addToast({ kind: 'error', message: errorMessage(error), persistent: true });
        navigate(`/notes${viewSearch}`, { replace: true });
      } finally {
        creatingRef.current = false;
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, foldersQuery.isPending, inboxId]);

  useEffect(() => {
    if (!categoryMenuOpen) return;
    const onMouseDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (pickerRef.current?.contains(target)) return;
      if (contextMenuRef.current?.contains(target)) return;
      setCategoryMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setCategoryMenuOpen(false);
    };
    document.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [categoryMenuOpen]);

  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setContextMenu(null);
    };
    document.addEventListener('mousedown', close);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [contextMenu]);

  const startResize = (event: ReactMouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = listWidth;
    const onMove = (moveEvent: MouseEvent) => setListPaneWidth(startWidth + (moveEvent.clientX - startX));
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const invalidateFolders = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.folders('note') });
  };

  const openCreateFolder = (parentId: string | null) => {
    setFolderName('');
    setFolderDialog({ mode: 'create', parentId });
  };

  const openRenameFolder = (folder: FolderNode) => {
    setFolderName(folder.name);
    setFolderDialog({ mode: 'rename', folder });
  };

  const openSensitivityFolder = (folder: FolderNode) => {
    setSensitivityChoice(folder.sensitivity ?? 'inherit');
    setFolderDialog({ mode: 'sensitivity', folder });
  };

  const submitFolderDialog = async () => {
    if (!folderDialog) return;
    try {
      if (folderDialog.mode === 'create') {
        if (!folderName.trim()) return;
        await api.folderCreate({ module: 'note', parentId: folderDialog.parentId ?? null, name: folderName.trim() });
        invalidateFolders();
      } else if (folderDialog.mode === 'rename' && folderDialog.folder) {
        if (!folderName.trim()) return;
        await api.folderUpdate({ id: folderDialog.folder.id, name: folderName.trim() });
        invalidateFolders();
      } else if (folderDialog.mode === 'sensitivity' && folderDialog.folder) {
        await api.folderUpdate({
          id: folderDialog.folder.id,
          sensitivity: sensitivityChoice === 'inherit' ? null : sensitivityChoice,
        });
        invalidateFolders();
        void queryClient.invalidateQueries({ queryKey: queryKeys.itemsRoot('note') });
      }
      setFolderDialog(null);
    } catch (error) {
      addToast({ kind: 'error', message: errorMessage(error), persistent: true });
    }
  };

  const askDeleteFolder = async (folder: FolderNode) => {
    try {
      const ids = collectSubtreeIds(folder);
      const responses = await Promise.all(
        ids.map((folderId) => api.itemList({ type: 'note', folderId, limit: 1000 })),
      );
      const count = responses.reduce((sum, response) => sum + response.items.length, 0);
      setDeleteTarget({ folder, count });
    } catch {
      setDeleteTarget({ folder, count: 0 });
    }
  };

  const confirmDeleteFolder = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.folderDelete(deleteTarget.folder.id);
      invalidateFolders();
      void queryClient.invalidateQueries({ queryKey: queryKeys.itemsRoot('note') });
      void queryClient.invalidateQueries({ queryKey: queryKeys.trash });
      if (activeView.kind === 'folder' && activeView.folderId === deleteTarget.folder.id) {
        selectView({ kind: 'all' });
      }
      setDeleteTarget(null);
    } catch (error) {
      addToast({ kind: 'error', message: errorMessage(error), persistent: true });
    } finally {
      setDeleting(false);
    }
  };

  const openFolderMenu = (folder: FolderNode, x: number, y: number) => {
    setContextMenu({ folderId: folder.id, x, y });
  };

  const onFolderContextMenu = (folder: FolderNode, event: ReactMouseEvent) => {
    event.preventDefault();
    openFolderMenu(folder, event.clientX, event.clientY);
  };

  const menuFolder = contextMenu ? allFolders.find((folder) => folder.id === contextMenu.folderId) : undefined;

  const filtersActive = tagFilter !== 'all' || sourceFilter !== 'all';
  const clearFilters = () => {
    setTagFilter('all');
    setSourceFilter('all');
  };

  const items = listQuery.data?.items ?? [];

  const renderTreeRow = (folder: FolderNode, depth: number): ReactElement => {
    const active = activeView.kind === 'folder' && activeView.folderId === folder.id;
    const count = counts.byFolder ? counts.byFolder.get(folder.id) ?? 0 : undefined;
    return (
      <div key={folder.id}>
        <div className={styles.treeRow}>
          <button
            type="button"
            className={`${styles.treeItem} ${active ? styles.treeItemActive : ''}`}
            style={{ paddingLeft: 6 + depth * 12 }}
            aria-current={active ? 'true' : undefined}
            title={folder.name}
            onClick={() => selectView({ kind: 'folder', folderId: folder.id })}
            onContextMenu={(event) => onFolderContextMenu(folder, event)}
          >
            <Folder size={13} aria-hidden="true" />
            <span className="truncate" style={{ flex: 1 }}>
              {folder.name}
            </span>
            {folder.effectiveSensitivity === 'private' ? <SensitivityBadge level="private" own={folder.sensitivity !== null} /> : null}
            {count !== undefined ? <span className={styles.countBadge}>{count}</span> : null}
          </button>
          <button
            type="button"
            className={styles.treeRowMenuBtn}
            aria-label={t('common.more')}
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              openFolderMenu(folder, rect.left, rect.bottom + 2);
            }}
          >
            <MoreHorizontal size={13} aria-hidden="true" />
          </button>
        </div>
        {folder.children.map((child) => renderTreeRow(child, depth + 1))}
      </div>
    );
  };

  const renderSystemView = (view: NotesView, Icon: LucideIcon, label: string, count?: number) => {
    const active = activeView.kind === view.kind;
    return (
      <button
        type="button"
        className={`${styles.treeItem} ${active ? styles.treeItemActive : ''}`}
        aria-current={active ? 'true' : undefined}
        onClick={() => selectView(view)}
      >
        <Icon size={13} aria-hidden="true" />
        <span className="truncate" style={{ flex: 1 }}>
          {label}
        </span>
        {count !== undefined ? <span className={styles.countBadge}>{count}</span> : null}
      </button>
    );
  };

  const viewTitle =
    activeView.kind === 'folder'
      ? activeFolder?.name ?? t('notes.folder')
      : t(`notes.viewTitle.${activeView.kind}`);

  const activeViewCount = (() => {
    if (activeView.kind === 'all') return counts.all;
    if (activeView.kind === 'recent') return counts.recent;
    if (activeView.kind === 'favorites') return counts.favorites;
    if (activeView.kind === 'uncategorized') return counts.uncategorized;
    if (activeView.kind === 'folder') return counts.byFolder?.get(activeView.folderId);
    return undefined;
  })();

  const ActiveViewIcon: LucideIcon = (() => {
    if (activeView.kind === 'recent') return Clock;
    if (activeView.kind === 'favorites') return Star;
    if (activeView.kind === 'uncategorized') return Inbox;
    if (activeView.kind === 'archived') return Archive;
    if (activeView.kind === 'folder') return Folder;
    return Library;
  })();

  const showListColumn = !notesListCollapsed || !id;

  const emptyState = (() => {
    if (filtersActive) {
      return (
        <EmptyState
          title={t('notes.searchEmpty')}
          actionLabel={t('common.clearFilters')}
          onAction={clearFilters}
        />
      );
    }
    switch (activeView.kind) {
      case 'all':
        return (
          <EmptyState
            icon={<FolderOpen size={26} aria-hidden="true" />}
            title={t('notes.empty')}
            actionLabel={t('notes.emptyAction')}
            onAction={() => void createNote(inboxId)}
          />
        );
      case 'folder':
        return (
          <EmptyState
            icon={<FolderOpen size={26} aria-hidden="true" />}
            title={t('notes.emptyFolder', { name: activeFolder?.name ?? t('notes.folder') })}
            actionLabel={t('notes.emptyAction')}
            onAction={() => void createNote(activeView.folderId)}
          />
        );
      case 'recent':
        return (
          <EmptyState
            icon={<Clock size={26} aria-hidden="true" />}
            title={t('notes.emptyRecent')}
            actionLabel={t('notes.emptyAction')}
            onAction={() => void createNote(inboxId)}
          />
        );
      case 'favorites':
        return (
          <EmptyState
            icon={<Star size={26} aria-hidden="true" />}
            title={t('notes.emptyFavorites')}
            actionLabel={t('notes.emptyViewAction')}
            onAction={() => selectView({ kind: 'all' })}
          />
        );
      case 'uncategorized':
        return (
          <EmptyState
            icon={<Inbox size={26} aria-hidden="true" />}
            title={t('notes.emptyUncategorized')}
            actionLabel={t('notes.emptyViewAction')}
            onAction={() => selectView({ kind: 'all' })}
          />
        );
      case 'archived':
        return (
          <EmptyState
            icon={<Archive size={26} aria-hidden="true" />}
            title={t('notes.emptyArchived')}
            actionLabel={t('notes.emptyViewAction')}
            onAction={() => selectView({ kind: 'all' })}
          />
        );
    }
  })();

  return (
    <div className={`${styles.root} ${id ? styles.hasSelection : ''}`}>
      {showListColumn ? (
        <section className={styles.listColumn} style={{ width: listWidth }} aria-label={t('notes.listAria')}>
          <div className={styles.listHeader}>
            <div className={styles.listTitleRow}>
              <div className={styles.viewPickerWrap} ref={pickerRef}>
                <button
                  type="button"
                  data-testid="notes-category-picker"
                  className={`${styles.viewPickerBtn} ${categoryMenuOpen ? styles.viewPickerBtnOpen : ''}`}
                  aria-label={t('notes.categoryPickerAria')}
                  aria-expanded={categoryMenuOpen}
                  aria-haspopup="true"
                  onClick={() => setCategoryMenuOpen((open) => !open)}
                >
                  <ActiveViewIcon size={14} aria-hidden="true" style={{ color: 'var(--primary)', flex: 'none' }} />
                  <span className="truncate">{viewTitle}</span>
                  {activeViewCount !== undefined ? <span className={styles.countBadge}>{activeViewCount}</span> : null}
                  <ChevronDown size={13} className={styles.viewPickerChevron} aria-hidden="true" />
                </button>

                {categoryMenuOpen ? (
                  <aside className={styles.categoryPopover} aria-label={t('folder.treeAria')}>
                    <div className={styles.popoverHeader}>
                      <span>{t('notes.systemViews')}</span>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm btn-icon"
                        aria-label={t('folder.newSubfolder')}
                        title={t('folder.newSubfolder')}
                        onClick={() => {
                          setCategoryMenuOpen(false);
                          openCreateFolder(null);
                        }}
                      >
                        <Plus size={14} aria-hidden="true" />
                      </button>
                    </div>
                    <div className={styles.popoverScroll}>
                      <div className={styles.systemNav} role="group" aria-label={t('notes.systemViews')}>
                        {renderSystemView({ kind: 'all' }, Library, t('notes.view.all'), counts.all)}
                        {renderSystemView({ kind: 'recent' }, Clock, t('notes.view.recent'), counts.recent)}
                        {renderSystemView({ kind: 'favorites' }, Star, t('notes.view.favorites'), counts.favorites)}
                        {renderSystemView({ kind: 'uncategorized' }, Inbox, t('notes.view.uncategorized'), counts.uncategorized)}
                        <Link to="/trash" className={styles.treeItem} onClick={() => setCategoryMenuOpen(false)}>
                          <Trash2 size={13} aria-hidden="true" />
                          <span className="truncate" style={{ flex: 1 }}>
                            {t('notes.view.trash')}
                          </span>
                          {trashNoteCount !== undefined ? <span className={styles.countBadge}>{trashNoteCount}</span> : null}
                        </Link>
                        <div className={styles.navDivider} />
                        {renderSystemView({ kind: 'archived' }, Archive, t('notes.view.archived'))}
                      </div>

                      <section className={styles.categoriesSection} aria-label={t('notes.categories')}>
                        <button
                          type="button"
                          className={styles.categoriesToggle}
                          aria-expanded={categoriesOpen}
                          aria-controls="notes-category-panel"
                          onClick={toggleCategories}
                        >
                          {categoriesOpen ? (
                            <ChevronDown size={13} aria-hidden="true" />
                          ) : (
                            <ChevronRight size={13} aria-hidden="true" />
                          )}
                          <span className="truncate" style={{ flex: 1 }}>
                            {t('notes.categories')}
                          </span>
                          <span className={styles.countBadge}>{allFolders.length}</span>
                        </button>
                        {categoriesOpen ? (
                          <div id="notes-category-panel" className={styles.categoriesPanel}>
                            <div className={styles.categorySearchWrap}>
                              <Search size={12} aria-hidden="true" />
                              <input
                                type="search"
                                className={`input input-sm ${styles.categorySearch}`}
                                value={categorySearch}
                                placeholder={t('notes.categorySearchPlaceholder')}
                                aria-label={t('notes.categorySearch')}
                                onChange={(event) => setCategorySearch(event.target.value)}
                              />
                            </div>
                            {foldersQuery.isLoading ? (
                              <div className="small muted" style={{ padding: 8 }}>
                                {t('state.loading')}
                              </div>
                            ) : folderTree.length === 0 ? (
                              <div className="small muted" style={{ padding: 8 }}>
                                {categorySearch.trim() ? t('notes.categorySearchEmpty') : t('notes.categoryEmpty')}
                              </div>
                            ) : (
                              folderTree.map((folder) => renderTreeRow(folder, 0))
                            )}
                          </div>
                        ) : null}
                      </section>
                    </div>
                  </aside>
                ) : null}
              </div>

              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => void createNote(activeFolderId ?? inboxId)}
              >
                <FilePlus2 size={13} aria-hidden="true" />
                {t('notes.new')}
              </button>
              {id ? (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm btn-icon"
                  aria-label={t('notes.collapseList')}
                  title={t('notes.collapseList')}
                  onClick={() => setNotesListCollapsed(true)}
                >
                  <PanelLeftClose size={14} aria-hidden="true" />
                </button>
              ) : null}
            </div>
            <div className={styles.filtersRow}>
            <SelectField
              className={styles.filterSelect}
              value={effectiveSort}
              onChange={(value) => setSort(value as SortOption)}
              ariaLabel={t('notes.sort')}
              disabled={activeView.kind === 'recent'}
              options={[
                { value: 'updated', label: t('notes.sort.updated') },
                { value: 'created', label: t('notes.sort.created') },
                { value: 'title', label: t('notes.sort.title') },
              ]}
            />
            <SelectField
              className={styles.filterSelect}
              value={tagFilter}
              onChange={setTagFilter}
              ariaLabel={t('notes.filterTag')}
              options={[
                { value: 'all', label: t('notes.allTags') },
                ...(tagsQuery.data ?? []).map((tag) => ({ value: tag.id, label: tag.name })),
              ]}
            />
            <SelectField
              className={styles.filterSelect}
              value={sourceFilter}
              onChange={setSourceFilter}
              ariaLabel={t('notes.filterSource')}
              options={[
                { value: 'all', label: t('notes.allSources') },
                { value: 'manual', label: t('source.manual') },
                { value: 'clipboard', label: t('source.clipboard') },
                { value: 'capture', label: t('source.capture') },
                { value: 'ai', label: t('source.ai') },
                { value: 'agent', label: t('source.agent', { name: '…' }) },
              ]}
            />
          </div>
        </div>

        {listQuery.error ? (
          <ErrorState error={listQuery.error} onRetry={() => void listQuery.refetch()} />
        ) : (
          <ListPane<ItemSummary>
            items={items}
            getId={(item) => item.id}
            selectedId={id ?? null}
            loading={listQuery.isLoading}
            ariaLabel={t('notes.listAria')}
            onSelect={(item) => navigate(noteLink(item.id))}
            onOpen={(item) => navigate(noteLink(item.id))}
            emptyState={emptyState}
            renderItem={(item) => (
              <div className="stack" style={{ gap: 4 }}>
                <div className="row" style={{ gap: 6 }}>
                  {item.pinned ? <Pin size={12} aria-hidden="true" /> : null}
                  <span className="strong truncate" style={{ flex: 1 }}>
                    {item.title || t('notes.untitled')}
                  </span>
                  {item.favorite ? <Star size={12} fill="var(--warning)" color="var(--warning)" aria-hidden="true" /> : null}
                  <span className="small faint">{formatRelativeTime(item.updatedAt)}</span>
                </div>
                {item.snippet ? <div className="small muted truncate">{item.snippet}</div> : null}
                <div className="row" style={{ gap: 4, flexWrap: 'wrap' }}>
                  {item.effectiveSensitivity === 'private' ? (
                    <SensitivityBadge level="private" own={item.sensitivityOwn} />
                  ) : null}
                  {(tagsQuery.data ?? [])
                    .filter((tag) => item.tagIds.includes(tag.id))
                    .slice(0, 3)
                    .map((tag) => (
                      <span key={tag.id} className="chip">
                        {tag.name}
                      </span>
                    ))}
                  <SourceBadge source={item.source} />
                </div>
              </div>
            )}
          />
        )}

        <div
          className={styles.resizer}
          role="separator"
          aria-orientation="vertical"
          aria-label={t('tooltip.listWidthDrag')}
          title={t('tooltip.listWidthDrag')}
          onMouseDown={startResize}
        />
        </section>
      ) : null}

      <section className={styles.detail}>
        {id ? (
          <NoteEditor key={id} id={id} />
        ) : (
          <EmptyState
            icon={<FilePlus2 size={28} aria-hidden="true" />}
            title={t('notes.noSelection')}
            actionLabel={t('notes.new')}
            onAction={() => void createNote(activeFolderId ?? inboxId)}
          />
        )}
      </section>

      {contextMenu && menuFolder ? (
        <div
          ref={contextMenuRef}
          className={styles.contextMenu}
          role="menu"
          style={{ left: Math.min(contextMenu.x, window.innerWidth - 200), top: Math.min(contextMenu.y, window.innerHeight - 180) }}
          onMouseDown={(event) => event.stopPropagation()}
          onContextMenu={(event) => event.preventDefault()}
        >
          <button type="button" className="menu-item" role="menuitem" style={{ width: '100%', border: 'none', background: 'transparent', textAlign: 'left' }} onClick={() => { setContextMenu(null); openCreateFolder(menuFolder.id); }}>
            {t('folder.newSubfolder')}
          </button>
          <button type="button" className="menu-item" role="menuitem" style={{ width: '100%', border: 'none', background: 'transparent', textAlign: 'left' }} onClick={() => { setContextMenu(null); openRenameFolder(menuFolder); }}>
            {t('folder.rename')}
          </button>
          <button type="button" className="menu-item" role="menuitem" style={{ width: '100%', border: 'none', background: 'transparent', textAlign: 'left' }} onClick={() => { setContextMenu(null); openSensitivityFolder(menuFolder); }}>
            {t('folder.setSensitivity')}
          </button>
          <div className="menu-separator" />
          <button type="button" className="menu-item menu-item-danger" role="menuitem" style={{ width: '100%', border: 'none', background: 'transparent', textAlign: 'left' }} onClick={() => { setContextMenu(null); void askDeleteFolder(menuFolder); }}>
            {t('folder.delete')}
          </button>
        </div>
      ) : null}

      {/* Folder create / rename / sensitivity */}
      <Dialog
        open={folderDialog !== null}
        onOpenChange={(open) => (!open ? setFolderDialog(null) : undefined)}
        title={
          folderDialog?.mode === 'create'
            ? t('folder.newSubfolder')
            : folderDialog?.mode === 'rename'
              ? t('folder.rename')
              : t('folder.sensitivityTitle')
        }
        footer={
          <>
            <button type="button" className="btn" onClick={() => setFolderDialog(null)}>
              {t('common.cancel')}
            </button>
            {folderDialog?.mode !== 'sensitivity' ? (
              <button type="button" className="btn btn-primary" onClick={() => void submitFolderDialog()}>
                {folderDialog?.mode === 'rename' ? t('folder.renameConfirm') : t('folder.createConfirm')}
              </button>
            ) : null}
          </>
        }
      >
        {folderDialog?.mode === 'create' || folderDialog?.mode === 'rename' ? (
          <div className="field">
            <label className="field-label" htmlFor="folder-name-input">
              {t('folder.nameLabel')}
            </label>
            <input
              id="folder-name-input"
              className="input"
              autoFocus
              value={folderName}
              placeholder={t('folder.namePlaceholder')}
              onChange={(event) => setFolderName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void submitFolderDialog();
              }}
            />
          </div>
        ) : (
          <div className="stack" style={{ gap: 6 }}>
            <label className="checkbox-row">
              <input type="radio" name="folder-sensitivity" checked={sensitivityChoice === 'inherit'} onChange={() => setSensitivityChoice('inherit')} />
              <span>{t('folder.inherit')}</span>
            </label>
            <label className="checkbox-row">
              <input type="radio" name="folder-sensitivity" checked={sensitivityChoice === 'normal'} onChange={() => setSensitivityChoice('normal')} />
              <span>{t('sensitivity.normal')}</span>
            </label>
            <label className="checkbox-row">
              <input type="radio" name="folder-sensitivity" checked={sensitivityChoice === 'private'} onChange={() => setSensitivityChoice('private')} />
              <span>{t('sensitivity.private')}</span>
            </label>
            <div className="row" style={{ justifyContent: 'flex-end', marginTop: 8 }}>
              <button type="button" className="btn btn-primary" onClick={() => void submitFolderDialog()}>
                {t('common.save')}
              </button>
            </div>
          </div>
        )}
      </Dialog>

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => (!open ? setDeleteTarget(null) : undefined)}
        title={t('folder.deleteTitle', { name: deleteTarget?.folder.name ?? '' })}
        body={
          deleteTarget && deleteTarget.count > 0
            ? t('folder.deleteWithItems', { count: deleteTarget.count })
            : t('folder.deleteEmpty')
        }
        confirmLabel={t('folder.deleteConfirm')}
        onConfirm={() => void confirmDeleteFolder()}
        danger
        busy={deleting}
      />

    </div>
  );
}
