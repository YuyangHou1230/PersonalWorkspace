import { useQuery } from '@tanstack/react-query';
import { FolderOpen, Lock } from 'lucide-react';
import { useMemo, useState } from 'react';
import { api, errorCode, errorMessage } from '@/api/client';
import type { ExportScope, FolderNode, ItemSummary } from '@/api/types';
import { ErrorState } from '@/components/ErrorState';
import { SelectField } from '@/components/SelectField';
import { useAppSettings } from '@/hooks/useAppSettings';
import { queryKeys } from '@/hooks/queryKeys';
import { t } from '@/i18n';
import { useUiStore } from '@/stores/ui';
import { formatBytes } from '@/utils/format';

function flatten(nodes: FolderNode[]): FolderNode[] {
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

function defaultExportSubfolder(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  return `personal-workspace-export-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
}

function joinPath(base: string, name: string): string {
  const trimmed = base.replace(/[\\/]+$/, '');
  const sep = trimmed.includes('/') && !trimmed.includes('\\') ? '/' : '\\';
  return `${trimmed}${sep}${name}`;
}

interface PrivateGroup {
  key: string;
  label: string;
  items: ItemSummary[];
}

function groupPrivateByFolder(items: ItemSummary[], folders: FolderNode[]): PrivateGroup[] {
  const names = new Map(flatten(folders).map((folder) => [folder.id, folder.name]));
  const groups = new Map<string, { label: string; items: ItemSummary[] }>();
  for (const item of items) {
    const key = item.folderId ?? '__root__';
    const label = item.folderId
      ? names.get(item.folderId) ?? (item.folderName || item.folderId)
      : t('settings.data.rootFolder');
    const group = groups.get(key) ?? { label, items: [] };
    group.items.push(item);
    groups.set(key, group);
  }
  return Array.from(groups.entries())
    .map(([key, group]) => ({ key, label: group.label, items: group.items }))
    .sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'));
}

async function loadExportableItems(type: 'note' | 'software'): Promise<ItemSummary[]> {
  const out: ItemSummary[] = [];
  let cursor: string | null = null;
  let guard = 0;
  do {
    const page = await api.itemList({ type, sort: 'updated', limit: 200, cursor: cursor ?? undefined });
    out.push(...page.items);
    cursor = page.nextCursor ?? null;
    guard += 1;
  } while (cursor && guard < 20);
  return out;
}

type ScopeKind = 'allOrdinary' | 'folder' | 'items';

export function DataSection() {
  const addToast = useUiStore((state) => state.addToast);
  const settingsQuery = useAppSettings();
  const appStatusQuery = useQuery({ queryKey: queryKeys.appStatus, queryFn: () => api.appStatus() });
  const noteFoldersQuery = useQuery({
    queryKey: queryKeys.folders('note'),
    queryFn: async () => (await api.folderList({ module: 'note' })).folders,
    staleTime: 30_000,
  });
  const softwareFoldersQuery = useQuery({
    queryKey: queryKeys.folders('software'),
    queryFn: async () => (await api.folderList({ module: 'software' })).folders,
    staleTime: 30_000,
  });
  // Used to list private items for explicit per-item authorization and for the single-item scope.
  const noteItemsQuery = useQuery({
    queryKey: queryKeys.items('note', { scope: 'export-list' }),
    queryFn: () => loadExportableItems('note'),
  });
  const softwareItemsQuery = useQuery({
    queryKey: queryKeys.items('software', { scope: 'export-list' }),
    queryFn: () => loadExportableItems('software'),
  });

  const noteFolders = useMemo(() => flatten(noteFoldersQuery.data ?? []), [noteFoldersQuery.data]);
  const softwareFolders = useMemo(() => flatten(softwareFoldersQuery.data ?? []), [softwareFoldersQuery.data]);
  const noteItems = useMemo(() => noteItemsQuery.data ?? [], [noteItemsQuery.data]);
  const softwareItems = useMemo(() => softwareItemsQuery.data ?? [], [softwareItemsQuery.data]);

  const [scopeKind, setScopeKind] = useState<ScopeKind | null>(null);
  const [allOrdinaryConfirmed, setAllOrdinaryConfirmed] = useState(false);
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null);
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [selectedPrivateIds, setSelectedPrivateIds] = useState<string[]>([]);

  const [baseDir, setBaseDir] = useState('');
  const [subfolderEnabled, setSubfolderEnabled] = useState(true);
  const [subfolderName, setSubfolderName] = useState(defaultExportSubfolder);
  const [running, setRunning] = useState(false);
  const [exportResult, setExportResult] = useState<{ path: string; itemsCount: number; attachmentsCount: number } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const allItems = useMemo(
    () => [
      ...noteItems.map((item) => ({ item, type: 'note' as const })),
      ...softwareItems.map((item) => ({ item, type: 'software' as const })),
    ],
    [noteItems, softwareItems],
  );
  const selectedItem = useMemo(
    () => allItems.find(({ item }) => item.id === selectedItemId)?.item ?? null,
    [allItems, selectedItemId],
  );

  const folderOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const folder of [...noteFolders, ...softwareFolders]) {
      if (!map.has(folder.id)) map.set(folder.id, folder.name);
    }
    return Array.from(map.entries())
      .map(([value, label]) => ({ value, label }))
      .sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'));
  }, [noteFolders, softwareFolders]);

  const itemOptions = useMemo(
    () =>
      allItems
        .map(({ item, type }) => ({
          value: item.id,
          label: `[${t(type === 'note' ? 'settings.data.itemTypeNote' : 'settings.data.itemTypeSoftware')}] ${
            item.title || t('notes.untitled')
          }`,
        }))
        .sort((a, b) => a.label.localeCompare(b.label, 'zh-CN')),
    [allItems],
  );

  // A scope is only effective after an explicit selection (and confirmation for allOrdinary).
  const scope = useMemo<ExportScope | null>(() => {
    if (scopeKind === 'allOrdinary') return allOrdinaryConfirmed ? { kind: 'allOrdinary' } : null;
    if (scopeKind === 'folder') return selectedFolderId ? { kind: 'folder', folderId: selectedFolderId } : null;
    if (scopeKind === 'items') return selectedItemId ? { kind: 'items', itemIds: [selectedItemId] } : null;
    return null;
  }, [scopeKind, allOrdinaryConfirmed, selectedFolderId, selectedItemId]);

  const privateNotes = useMemo(
    () => noteItems.filter((item) => item.effectiveSensitivity === 'private'),
    [noteItems],
  );
  const privateSoftware = useMemo(
    () => softwareItems.filter((item) => item.effectiveSensitivity === 'private'),
    [softwareItems],
  );

  const eligiblePrivateNotes = useMemo(() => {
    if (!scope) return [];
    if (scope.kind === 'allOrdinary') return privateNotes;
    if (scope.kind === 'folder') return privateNotes.filter((item) => item.folderId === scope.folderId);
    const ids = new Set(scope.itemIds);
    return privateNotes.filter((item) => ids.has(item.id));
  }, [privateNotes, scope]);
  const eligiblePrivateSoftware = useMemo(() => {
    if (!scope) return [];
    if (scope.kind === 'allOrdinary') return privateSoftware;
    if (scope.kind === 'folder') return privateSoftware.filter((item) => item.folderId === scope.folderId);
    const ids = new Set(scope.itemIds);
    return privateSoftware.filter((item) => ids.has(item.id));
  }, [privateSoftware, scope]);
  const eligiblePrivateIds = useMemo(
    () => new Set([...eligiblePrivateNotes, ...eligiblePrivateSoftware].map((item) => item.id)),
    [eligiblePrivateNotes, eligiblePrivateSoftware],
  );
  const includePrivateItemIds = useMemo(
    () => [...selectedPrivateIds].filter((id) => eligiblePrivateIds.has(id)).sort(),
    [selectedPrivateIds, eligiblePrivateIds],
  );

  const noteGroups = useMemo(
    () => groupPrivateByFolder(eligiblePrivateNotes, noteFolders),
    [eligiblePrivateNotes, noteFolders],
  );
  const softwareGroups = useMemo(
    () => groupPrivateByFolder(eligiblePrivateSoftware, softwareFolders),
    [eligiblePrivateSoftware, softwareFolders],
  );

  const itemsScopeNeedsPrivateAuth =
    scope?.kind === 'items' &&
    selectedItem?.effectiveSensitivity === 'private' &&
    !includePrivateItemIds.includes(selectedItem.id);

  const previewParams = useMemo(
    () => (scope ? { scope, includePrivateItemIds } : null),
    [scope, includePrivateItemIds],
  );
  const previewQuery = useQuery({
    queryKey: queryKeys.exportPreview(previewParams ? JSON.stringify(previewParams) : 'no-scope'),
    queryFn: () => api.exportPreview(previewParams!),
    enabled: Boolean(previewParams),
  });

  const scopePrompt = !scopeKind
    ? t('settings.data.scopeRequired')
    : scopeKind === 'allOrdinary' && !allOrdinaryConfirmed
      ? t('settings.data.scopeAllOrdinaryNeedsConfirm')
      : scopeKind === 'folder' && !selectedFolderId
        ? t('settings.data.scopeFolderRequired')
        : scopeKind === 'items' && !selectedItemId
          ? t('settings.data.scopeItemRequired')
          : null;

  const targetDir = useMemo(() => {
    if (!baseDir) return '';
    if (!subfolderEnabled) return baseDir;
    const name = subfolderName.trim();
    return name ? joinPath(baseDir, name) : baseDir;
  }, [baseDir, subfolderEnabled, subfolderName]);

  const chooseDir = async () => {
    try {
      const picked = await api.pickDir();
      if (picked) {
        setBaseDir(picked.path);
        setExportResult(null);
      }
    } catch (raw) {
      addToast({ kind: 'error', message: errorMessage(raw), persistent: true });
    }
  };

  const runExport = async () => {
    if (running) return;
    setError(null);
    if (!scope) {
      setError(t('settings.data.scopeRequired'));
      return;
    }
    if (!targetDir) {
      setError(t('settings.data.dirRequired'));
      return;
    }
    if (subfolderEnabled && baseDir && !subfolderName.trim()) {
      setError(t('settings.data.subfolderNameRequired'));
      return;
    }
    if (itemsScopeNeedsPrivateAuth) {
      setError(t('settings.data.scopeItemsPrivateHint'));
      return;
    }
    if ((previewQuery.data?.itemsCount ?? 0) === 0) {
      setError(t('settings.data.nothingSelected'));
      return;
    }
    if (!previewQuery.data?.planId) {
      setError(t('settings.data.previewStale'));
      void previewQuery.refetch();
      return;
    }
    setRunning(true);
    try {
      const result = await api.exportRun({ planId: previewQuery.data.planId, targetDir });
      setExportResult(result);
      addToast({ kind: 'success', message: t('settings.data.exportDone', { count: result.itemsCount }) });
      void previewQuery.refetch();
    } catch (raw) {
      const code = errorCode(raw);
      setError(t('settings.data.exportFailed', { message: errorMessage(raw) }));
      if (code === 'EXPORT_PLAN_STALE' || code === 'EXPORT_PLAN_NOT_FOUND') {
        void previewQuery.refetch();
      }
    } finally {
      setRunning(false);
    }
  };

  const openFolder = async (path: string) => {
    try {
      await api.openFolder({ path });
    } catch (raw) {
      addToast({ kind: 'error', message: errorMessage(raw), persistent: true });
    }
  };

  const changeScope = (next: ScopeKind) => {
    setScopeKind(next);
    setAllOrdinaryConfirmed(false);
    setSelectedPrivateIds([]);
    setError(null);
  };

  const changeFolder = (value: string) => {
    setSelectedFolderId(value === '__none__' ? null : value);
    setSelectedPrivateIds([]);
  };

  const changeItem = (value: string) => {
    setSelectedItemId(value === '__none__' ? null : value);
    setSelectedPrivateIds([]);
  };

  const togglePrivate = (id: string, checked: boolean) =>
    setSelectedPrivateIds((prev) => (checked ? Array.from(new Set([...prev, id])) : prev.filter((item) => item !== id)));

  const renderPrivateGroups = (groups: PrivateGroup[]) => (
    <div className="stack" style={{ gap: 6 }}>
      {groups.map((group) => (
        <details key={group.key} open className="card card-pad" style={{ padding: '8px 10px' }}>
          <summary className="small strong" style={{ cursor: 'pointer' }}>
            {group.label}（{group.items.length}）
          </summary>
          <div className="stack" style={{ gap: 4, marginTop: 6, paddingLeft: 4 }}>
            {group.items.map((item) => (
              <label key={item.id} className="checkbox-row">
                <input
                  type="checkbox"
                  checked={selectedPrivateIds.includes(item.id)}
                  onChange={(event) => togglePrivate(item.id, event.target.checked)}
                />
                <span>{item.title || t('notes.untitled')}</span>
              </label>
            ))}
          </div>
        </details>
      ))}
    </div>
  );

  const preview = previewQuery.data;
  const itemsError = noteItemsQuery.error ?? softwareItemsQuery.error ?? noteFoldersQuery.error ?? softwareFoldersQuery.error;
  const exportDisabled =
    running ||
    !previewParams ||
    previewQuery.isLoading ||
    previewQuery.isError ||
    !targetDir ||
    itemsScopeNeedsPrivateAuth;

  return (
    <div className="stack">
      <h2 className="page-title">{t('settings.section.data')}</h2>

      <section className="panel stack" style={{ gap: 10 }}>
        <div className="strong">{t('settings.data.exportTitle')}</div>
        <div className="small muted">{t('settings.data.exportHint')}</div>

        <div className="banner banner-info small">{t('settings.data.normalIncluded')}</div>

        <div className="stack" style={{ gap: 6 }}>
          <div className="field-label">{t('settings.data.scopeTitle')}</div>
          <label className="checkbox-row" style={{ alignItems: 'center' }}>
            <input
              type="radio"
              name="export-scope"
              checked={scopeKind === 'allOrdinary'}
              onChange={() => changeScope('allOrdinary')}
            />
            <span>{t('settings.data.scopeAllOrdinary')}</span>
          </label>
          {scopeKind === 'allOrdinary' ? (
            <label className="checkbox-row" style={{ alignItems: 'flex-start', marginLeft: 22 }}>
              <input
                type="checkbox"
                checked={allOrdinaryConfirmed}
                onChange={(event) => setAllOrdinaryConfirmed(event.target.checked)}
              />
              <span>{t('settings.data.scopeAllOrdinaryConfirm')}</span>
            </label>
          ) : null}
          <label className="checkbox-row" style={{ alignItems: 'center' }}>
            <input
              type="radio"
              name="export-scope"
              checked={scopeKind === 'folder'}
              onChange={() => changeScope('folder')}
            />
            <span>{t('settings.data.scopeFolder')}</span>
          </label>
          {scopeKind === 'folder' ? (
            <div className="field" style={{ marginLeft: 22, maxWidth: 360 }}>
              <SelectField
                value={selectedFolderId ?? '__none__'}
                onChange={changeFolder}
                options={[{ value: '__none__', label: t('settings.data.scopeFolderSelect') }, ...folderOptions]}
                ariaLabel={t('settings.data.scopeFolderSelect')}
              />
              <div className="small faint">{t('settings.data.folderNoRecursiveHint')}</div>
              <div className="small faint">{t('settings.data.folderRootHint')}</div>
            </div>
          ) : null}
          <label className="checkbox-row" style={{ alignItems: 'center' }}>
            <input
              type="radio"
              name="export-scope"
              checked={scopeKind === 'items'}
              onChange={() => changeScope('items')}
            />
            <span>{t('settings.data.scopeItems')}</span>
          </label>
          {scopeKind === 'items' ? (
            <div className="field" style={{ marginLeft: 22, maxWidth: 480 }}>
              <SelectField
                value={selectedItemId ?? '__none__'}
                onChange={changeItem}
                options={[{ value: '__none__', label: t('settings.data.scopeItemSelect') }, ...itemOptions]}
                ariaLabel={t('settings.data.scopeItemSelect')}
              />
            </div>
          ) : null}
        </div>

        <div className="small muted">{t('settings.data.privateItemsHint')}</div>
        {scope ? (
          noteGroups.length === 0 && softwareGroups.length === 0 ? (
            <div className="small muted">{t('settings.data.noPrivateInScope')}</div>
          ) : (
            <>
              {noteGroups.length > 0 ? (
                <div>
                  <div className="field-label" style={{ marginBottom: 4 }}>
                    {t('settings.data.privateNotesTitle')}
                  </div>
                  {renderPrivateGroups(noteGroups)}
                </div>
              ) : null}
              {softwareGroups.length > 0 ? (
                <div>
                  <div className="field-label" style={{ marginBottom: 4 }}>
                    {t('settings.data.privateSoftwareTitle')}
                  </div>
                  {renderPrivateGroups(softwareGroups)}
                </div>
              ) : null}
            </>
          )
        ) : null}

        {itemsScopeNeedsPrivateAuth ? (
          <div className="banner banner-warning" role="status">
            {t('settings.data.scopeItemsPrivateHint')}
          </div>
        ) : null}

        <div className="row small muted" style={{ gap: 6 }}>
          <Lock size={13} aria-hidden="true" />
          {t('settings.data.exportVaultDisabled')}
        </div>

        <div className="card card-pad" style={{ background: 'var(--surface-2)' }}>
          <div className="row" style={{ justifyContent: 'space-between', marginBottom: 4 }}>
            <span className="strong small">{t('settings.data.previewTitle')}</span>
            <button
              type="button"
              className="btn btn-sm"
              disabled={!previewParams || previewQuery.isFetching}
              onClick={() => void previewQuery.refetch()}
            >
              {t('settings.data.preview')}
            </button>
          </div>
          {scopePrompt ? (
            <div className="small muted">{scopePrompt}</div>
          ) : previewQuery.isLoading ? (
            <div className="skeleton" style={{ height: 40 }} />
          ) : previewQuery.isError ? (
            <ErrorState error={previewQuery.error} onRetry={() => void previewQuery.refetch()} />
          ) : preview ? (
            <div className="stack" style={{ gap: 4 }}>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <span className="small muted">{t('settings.data.previewItems')}</span>
                <span>{preview.itemsCount}</span>
              </div>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <span className="small muted">{t('settings.data.previewAttachments')}</span>
                <span>{preview.attachmentsCount}</span>
              </div>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <span className="small muted">{t('settings.data.previewSize')}</span>
                <span>{formatBytes(preview.totalBytes)}</span>
              </div>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <span className="small muted">{t('settings.data.previewExcluded')}</span>
                <span>{preview.excludedPrivateCount}</span>
              </div>
            </div>
          ) : (
            <div className="skeleton" style={{ height: 40 }} />
          )}
          <div className="small faint" style={{ marginTop: 6 }}>
            {t('settings.data.exportDirEmptyRule')}
          </div>
        </div>

        <div className="field">
          <span className="field-label">{t('settings.data.targetDir')}</span>
          <div className="row">
            <input
              className="input"
              readOnly
              value={targetDir}
              placeholder={t('settings.data.chooseBaseDir')}
              aria-label={t('settings.data.targetDir')}
            />
            <button type="button" className="btn" onClick={() => void chooseDir()}>
              {t('settings.data.chooseBaseDir')}
            </button>
          </div>
          <div className="small muted" style={{ marginTop: 4 }}>
            {t('settings.data.targetDirHint')}
          </div>
        </div>

        {baseDir ? (
          <div className="stack" style={{ gap: 6 }}>
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={subfolderEnabled}
                onChange={(event) => setSubfolderEnabled(event.target.checked)}
              />
              <span>{t('settings.data.subfolderEnable')}</span>
            </label>
            {subfolderEnabled ? (
              <>
                <div className="field">
                  <label className="field-label" htmlFor="export-subfolder-name">
                    {t('settings.data.subfolderName')}
                  </label>
                  <input
                    id="export-subfolder-name"
                    className="input"
                    value={subfolderName}
                    onChange={(event) => setSubfolderName(event.target.value)}
                  />
                </div>
                <div className="small muted">{t('settings.data.subfolderHint', { path: targetDir })}</div>
              </>
            ) : (
              <div className="small" style={{ color: 'var(--warning)' }}>
                {t('settings.data.subfolderDisabledHint')}
              </div>
            )}
          </div>
        ) : null}

        {error ? (
          <div className="banner banner-danger" role="alert">
            {error}
          </div>
        ) : null}
        {exportResult ? (
          <div className="banner banner-success" role="status" style={{ flexWrap: 'wrap' }}>
            <span style={{ flex: 1 }}>{t('settings.data.exportPath', { path: exportResult.path })}</span>
            <button type="button" className="btn btn-sm" onClick={() => void openFolder(exportResult.path)}>
              <FolderOpen size={12} aria-hidden="true" />
              {t('settings.data.openFolder')}
            </button>
          </div>
        ) : null}

        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button
            type="button"
            className="btn btn-primary"
            disabled={exportDisabled}
            onClick={() => void runExport()}
          >
            {running ? t('settings.data.exporting') : t('settings.data.runExport')}
          </button>
        </div>
      </section>

      <section className="panel stack" style={{ gap: 8 }}>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <span className="small muted">{t('settings.data.schemaVersion')}</span>
          <span>{appStatusQuery.data?.schemaVersion ?? '—'}</span>
        </div>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <span className="small muted">{t('settings.data.workspaceDir')}</span>
          <div className="row" style={{ gap: 6 }}>
            <span className="mono small">{settingsQuery.data?.workspaceDir ?? '—'}</span>
            <button
              type="button"
              className="btn btn-sm"
              disabled={!settingsQuery.data?.workspaceDir}
              onClick={() => {
                if (settingsQuery.data?.workspaceDir) void openFolder(settingsQuery.data.workspaceDir);
              }}
            >
              <FolderOpen size={12} aria-hidden="true" />
              {t('settings.data.openWorkspace')}
            </button>
          </div>
        </div>
        <div className="small faint">{t('settings.data.workspaceDirNote')}</div>
      </section>

      {itemsError ? (
        <ErrorState
          error={itemsError}
          onRetry={() => {
            void noteFoldersQuery.refetch();
            void softwareFoldersQuery.refetch();
            void noteItemsQuery.refetch();
            void softwareItemsQuery.refetch();
          }}
        />
      ) : null}
    </div>
  );
}
