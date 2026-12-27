import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Award,
  Copy,
  FileText,
  Folder,
  Globe,
  KeyRound,
  Layers,
  Lock,
  Plus,
  Server,
  Smartphone,
  Star,
  Wifi,
} from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { api, errorCode, errorMessage } from '@/api/client';
import type { CredentialKind, CredentialSummary, DraftSummary } from '@/api/types';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { EmptyState } from '@/components/EmptyState';
import { ErrorState } from '@/components/ErrorState';
import { useFolderTree } from '@/components/FolderPicker';
import { ListPane } from '@/components/ListPane';
import { useAppSettings } from '@/hooks/useAppSettings';
import { queryKeys } from '@/hooks/queryKeys';
import { t } from '@/i18n';
import { useUiStore } from '@/stores/ui';
import { useVaultStore } from '@/stores/vault';
import { copyPlainText } from '@/utils/clipboard';
import { formatRelativeTime } from '@/utils/format';
import { UnlockForm } from '@/features/unlock/UnlockForm';
import { isCopyNoticeDismissed } from './copyNotice';
import styles from './Vault.module.css';
import { kindLabel, primarySecretField } from './vaultFields';
import { CredentialEditor } from './CredentialEditor';
import { CredentialDraftPage } from './CredentialDraftPage';

type VaultFilter =
  | { kind: 'all' }
  | { kind: 'favorites' }
  | { kind: 'type'; credentialKind: CredentialKind }
  | { kind: 'folder'; folderId: string }
  | { kind: 'drafts' };

const PAGE_SIZE = 50;

function iconForKind(kind: CredentialKind) {
  switch (kind) {
    case 'login':
    case 'website':
      return <Globe size={15} aria-hidden="true" />;
    case 'app':
      return <Smartphone size={15} aria-hidden="true" />;
    case 'wifi':
      return <Wifi size={15} aria-hidden="true" />;
    case 'api':
    case 'api_key':
      return <KeyRound size={15} aria-hidden="true" />;
    case 'server':
      return <Server size={15} aria-hidden="true" />;
    case 'license':
      return <Award size={15} aria-hidden="true" />;
    case 'secure_note':
      return <FileText size={15} aria-hidden="true" />;
    case 'other':
    default:
      return <KeyRound size={15} aria-hidden="true" />;
  }
}

function LockedVaultView() {
  return (
    <div className={styles.lockedWrap}>
      <div className={styles.lockedCard}>
        <div
          style={{
            width: 58,
            height: 58,
            borderRadius: 16,
            background: 'var(--warning-soft)',
            border: '1px solid var(--warning-border)',
            color: 'var(--warning)',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Lock size={26} aria-hidden="true" />
        </div>
        <h1 className="page-title">{t('unlock.lockedTitle')}</h1>
        <div className="muted small">{t('unlock.description')}</div>
        <div className={styles.lockedForm}>
          <UnlockForm autoFocus />
        </div>
        <div className="small muted">{t('unlock.lockedDescription')}</div>
      </div>
    </div>
  );
}

function VaultList() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const addToast = useUiStore((state) => state.addToast);
  const settingsQuery = useAppSettings();

  const [filter, setFilter] = useState<VaultFilter>({ kind: 'all' });
  const credentialKinds = api.capabilities.credentialKinds;
  const [page, setPage] = useState(0);
  const [discardDraft, setDiscardDraft] = useState<DraftSummary | null>(null);
  const [discarding, setDiscarding] = useState(false);

  const filterKey = useMemo(() => JSON.stringify(filter), [filter]);
  const applyFilter = (next: VaultFilter) => {
    setFilter(next);
    // Switching type/favorites/folder or clearing filters always returns to the first page.
    setPage(0);
  };
  const pageKey = filter.kind === 'drafts' ? 0 : page;

  const credentialsQuery = useQuery({
    queryKey: queryKeys.vaultCredentials({ filter: filterKey, page: pageKey }),
    queryFn: () =>
      api.credentialList({
        kind: filter.kind === 'type' ? filter.credentialKind : undefined,
        favorite: filter.kind === 'favorites' ? true : undefined,
        folderId: filter.kind === 'folder' ? filter.folderId : undefined,
        cursor: pageKey === 0 ? undefined : String(pageKey * PAGE_SIZE),
        limit: PAGE_SIZE,
      }),
    enabled: filter.kind !== 'drafts',
  });
  const draftsQuery = useQuery({
    queryKey: queryKeys.vaultDrafts,
    queryFn: () => api.draftList({ kind: 'credential' }),
  });
  const foldersQuery = useFolderTree('credential');

  const draftItems = draftsQuery.data?.items ?? [];
  const draftCount = draftsQuery.data?.hasDrafts ? draftItems.length : 0;

  const copyUsername = async (username: string) => {
    if (!username) return;
    const ok = await copyPlainText(username);
    if (ok) addToast({ kind: 'success', message: t('vault.usernameCopied') });
    else addToast({ kind: 'error', message: t('vault.copyUsernameFailed'), persistent: true });
  };

  const copyPassword = async (item: CredentialSummary) => {
    try {
      await api.credentialCopyField({ id: item.id, field: primarySecretField(item.kind) });
      const showFullNotice = settingsQuery.data?.copyClearNoticeEnabled !== false && !isCopyNoticeDismissed();
      if (showFullNotice) useUiStore.getState().openCopyNotice();
      else addToast({ kind: 'success', message: t('vault.copyPasswordToast') });
    } catch (error) {
      if (errorCode(error) === 'VAULT_LOCKED') useUiStore.getState().openUnlockDialog();
      addToast({
        kind: 'error',
        persistent: true,
        message: t('vault.copyFailed', { message: errorMessage(error) }),
      });
    }
  };

  const confirmDiscardDraft = async () => {
    if (!discardDraft) return;
    setDiscarding(true);
    try {
      await api.draftDiscard({ kind: 'credential', id: discardDraft.id });
      addToast({ kind: 'success', message: t('vault.draftDiscardedToast') });
      setDiscardDraft(null);
      void queryClient.invalidateQueries({ queryKey: queryKeys.vaultDrafts });
      void queryClient.invalidateQueries({ queryKey: queryKeys.drafts('credential') });
    } catch (error) {
      addToast({ kind: 'error', message: errorMessage(error), persistent: true });
    } finally {
      setDiscarding(false);
    }
  };

  const renderFolderTree = (nodes: typeof foldersQuery.data, depth: number): ReactNode[] =>
    (nodes ?? []).flatMap((node) => [
      <button
        key={node.id}
        type="button"
        className={`${styles.sideItem} ${filter.kind === 'folder' && filter.folderId === node.id ? styles.sideItemActive : ''}`}
        style={{ paddingLeft: 8 + depth * 12 }}
        onClick={() => applyFilter({ kind: 'folder', folderId: node.id })}
      >
        <Folder size={13} aria-hidden="true" />
        <span className="truncate">{node.name}</span>
      </button>,
      ...renderFolderTree(node.children, depth + 1),
    ]);

  const items = credentialsQuery.data?.items ?? [];
  const total = credentialsQuery.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages - 1);

  useEffect(() => {
    if (page > 0 && credentialsQuery.isSuccess && page * PAGE_SIZE >= Math.max(1, total)) {
      setPage(0);
    }
  }, [page, total, credentialsQuery.isSuccess]);

  const emptyState =
    filter.kind === 'all' ? (
      <EmptyState
        icon={<KeyRound size={26} aria-hidden="true" />}
        title={t('vault.empty')}
        actionLabel={t('vault.emptyAction')}
        onAction={() => navigate('/vault/new')}
      />
    ) : (
      <EmptyState
        title={t('vault.noResults')}
        actionLabel={t('vault.listAll')}
        onAction={() => applyFilter({ kind: 'all' })}
      />
    );

  return (
    <div className={styles.vaultRoot}>
      <aside className={styles.sidebar} aria-label={t('vault.title')}>
        <div className={styles.sidebarScroll}>
          <button
            type="button"
            className={`${styles.sideItem} ${filter.kind === 'all' ? styles.sideItemActive : ''}`}
            onClick={() => applyFilter({ kind: 'all' })}
          >
            <Layers size={13} aria-hidden="true" />
            <span>{t('vault.listAll')}</span>
          </button>
          <button
            type="button"
            className={`${styles.sideItem} ${filter.kind === 'favorites' ? styles.sideItemActive : ''}`}
            onClick={() => applyFilter({ kind: 'favorites' })}
          >
            <Star size={13} aria-hidden="true" />
            <span>{t('vault.listFavorites')}</span>
          </button>

          <div className={styles.sideSection}>{t('vault.listTypes')}</div>
          {credentialKinds.map((kind) => (
            <button
              key={kind}
              type="button"
              className={`${styles.sideItem} ${filter.kind === 'type' && filter.credentialKind === kind ? styles.sideItemActive : ''}`}
              onClick={() => applyFilter({ kind: 'type', credentialKind: kind })}
            >
              {iconForKind(kind)}
              <span className="truncate">{kindLabel(kind)}</span>
            </button>
          ))}

          <div className={styles.sideSection}>{t('vault.listFolders')}</div>
          {foldersQuery.isLoading ? (
            <div className="small muted" style={{ padding: 8 }}>
              {t('state.loading')}
            </div>
          ) : (
            renderFolderTree(foldersQuery.data, 0)
          )}

          <div className={styles.sideSection}>{t('vault.draftsTitle')}</div>
          <button
            type="button"
            className={`${styles.sideItem} ${filter.kind === 'drafts' ? styles.sideItemActive : ''}`}
            onClick={() => applyFilter({ kind: 'drafts' })}
          >
            <KeyRound size={13} aria-hidden="true" />
            <span className="truncate">{t('vault.listDrafts', { count: draftCount })}</span>
          </button>
        </div>
      </aside>

      <section className={styles.listColumn} aria-label={t('vault.title')}>
        <div className={styles.listHeader}>
          <h1 className="page-title" style={{ marginRight: 'auto' }}>
            {t('vault.title')}
          </h1>
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <button type="button" className="btn btn-primary btn-sm">
                <Plus size={13} aria-hidden="true" />
                {t('vault.new')}
              </button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content className="menu-content" align="end" sideOffset={4}>
                <DropdownMenu.Label className="menu-label">{t('vault.kindSelectLabel')}</DropdownMenu.Label>
                {credentialKinds.map((kind) => (
                  <DropdownMenu.Item
                    key={kind}
                    className="menu-item"
                    onSelect={() => navigate(`/vault/new?kind=${kind}`)}
                  >
                    {iconForKind(kind)}
                    {kindLabel(kind)}
                  </DropdownMenu.Item>
                ))}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        </div>

        {filter.kind !== 'drafts' && !credentialsQuery.error ? (
          <div
            className="row"
            style={{ padding: '6px 14px', borderBottom: '1px solid var(--border)', gap: 8 }}
          >
            <span className="small muted" style={{ marginRight: 'auto' }}>
              {t('vault.pageInfo', { page: currentPage + 1, pages: totalPages, total })}
            </span>
            <button
              type="button"
              className="btn btn-sm"
              disabled={currentPage === 0 || credentialsQuery.isFetching}
              onClick={() => setPage((prev) => Math.max(0, prev - 1))}
            >
              {t('vault.prevPage')}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              disabled={!credentialsQuery.data?.nextCursor || credentialsQuery.isFetching}
              onClick={() => setPage((prev) => prev + 1)}
            >
              {t('vault.nextPage')}
            </button>
          </div>
        ) : null}

        {filter.kind === 'drafts' ? (
          <div style={{ flex: 1, overflow: 'auto', padding: 12 }}>
            {draftsQuery.isLoading ? (
              <div className="stack" style={{ gap: 8 }}>
                <div className="skeleton" style={{ height: 48 }} />
                <div className="skeleton" style={{ height: 48 }} />
              </div>
            ) : draftsQuery.error ? (
              <ErrorState error={draftsQuery.error} onRetry={() => void draftsQuery.refetch()} />
            ) : draftItems.length === 0 ? (
              <EmptyState title={t('vault.noDrafts')} />
            ) : (
              draftItems.map((draft) => (
                <div
                  key={draft.id}
                  className="card card-pad row"
                  style={{ marginBottom: 8, justifyContent: 'space-between', gap: 8 }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div className="strong truncate">{draft.serviceName ?? draft.name}</div>
                    <div className="small muted truncate">
                      {draft.username ?? ''} · {formatRelativeTime(draft.createdAt)}
                    </div>
                  </div>
                  <div className="row" style={{ gap: 6 }}>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => navigate(`/vault/drafts/${draft.id}`)}
                    >
                      {t('vault.draftComplete')}
                    </button>
                    <button type="button" className="btn btn-sm" onClick={() => setDiscardDraft(draft)}>
                      {t('vault.draftDiscard')}
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        ) : credentialsQuery.error ? (
          <ErrorState error={credentialsQuery.error} onRetry={() => void credentialsQuery.refetch()} />
        ) : (
          <div className={styles.listScroll}>
            <ListPane<CredentialSummary>
              items={items}
              getId={(item) => item.id}
              ariaLabel={t('vault.title')}
              loading={credentialsQuery.isLoading}
              emptyState={emptyState}
              onSelect={(item) => navigate(`/vault/${item.id}`)}
              onOpen={(item) => navigate(`/vault/${item.id}`)}
              renderItem={(item) => (
                <div className={styles.itemCard}>
                  <span className={styles.itemIcon}>{iconForKind(item.kind)}</span>
                  <div className={styles.itemMain}>
                    <div className="row" style={{ gap: 6 }}>
                      <span className="strong truncate">{item.serviceName}</span>
                      {item.favorite ? (
                        <Star size={11} fill="var(--warning)" color="var(--warning)" aria-hidden="true" />
                      ) : null}
                    </div>
                    <div className="small muted truncate">{item.username || t('vault.noUsername')}</div>
                    <div className="row" style={{ gap: 4, marginTop: 2 }}>
                      {item.tagNames.slice(0, 3).map((name) => (
                        <span key={name} className="chip">
                          {name}
                        </span>
                      ))}
                    </div>
                  </div>
                  <div className={styles.itemActions}>
                    <button
                      type="button"
                      className="btn btn-sm"
                      aria-label={t('vault.copyUsername')}
                      title={t('vault.copyUsername')}
                      disabled={!item.username}
                      onClick={(event) => {
                        event.stopPropagation();
                        void copyUsername(item.username);
                      }}
                    >
                      <Copy size={12} aria-hidden="true" />
                      {t('vault.copyUsername')}
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      aria-label={t('vault.copyPassword')}
                      title={t('vault.copyPassword')}
                      onClick={(event) => {
                        event.stopPropagation();
                        void copyPassword(item);
                      }}
                    >
                      <Copy size={12} aria-hidden="true" />
                      {t('vault.copyPassword')}
                    </button>
                  </div>
                </div>
              )}
            />
          </div>
        )}
      </section>

      <ConfirmDialog
        open={discardDraft !== null}
        onOpenChange={(open) => (!open ? setDiscardDraft(null) : undefined)}
        title={t('vault.draftDiscardTitle')}
        body={t('vault.draftDiscardBody')}
        confirmLabel={t('vault.draftDiscardConfirm')}
        onConfirm={() => void confirmDiscardDraft()}
        danger
        busy={discarding}
      />
    </div>
  );
}

/** Vault gate: locked view for every /vault subroute until unlocked. */
export function VaultPage() {
  const locked = useVaultStore((state) => state.locked);
  const location = useLocation();
  const params = useParams();

  if (locked) return <LockedVaultView />;

  const path = location.pathname;
  if (path === '/vault' || path === '/vault/') return <VaultList />;
  if (path === '/vault/new') return <CredentialEditor key={`new:${location.search}`} />;
  if (path.startsWith('/vault/drafts/')) {
    return <CredentialDraftPage key={`draft:${params.id ?? ''}`} draftId={params.id ?? ''} />;
  }
  return <CredentialEditor key={`edit:${params.id ?? ''}`} credentialId={params.id} />;
}
