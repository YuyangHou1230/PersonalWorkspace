import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AppWindow,
  Bell,
  CheckCircle2,
  Circle,
  ClipboardPaste,
  FileText,
  KeyRound,
  Lock,
  Package,
  Star,
} from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, errorMessage } from '@/api/client';
import type { DraftKind, ItemType } from '@/api/types';
import { AiMark, SourceBadge } from '@/components/Badges';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { EmptyState } from '@/components/EmptyState';
import { ErrorState } from '@/components/ErrorState';
import { KeyboardHint } from '@/components/KeyboardHint';
import { queryKeys } from '@/hooks/queryKeys';
import { t } from '@/i18n';
import { useUiStore } from '@/stores/ui';
import { useVaultStore } from '@/stores/vault';
import { formatDateTime, formatRelativeTime } from '@/utils/format';
import { itemRoute } from '@/utils/routes';
import styles from './HomePage.module.css';

interface RecentEntry {
  id: string;
  type: ItemType;
  title: string;
  updatedAt: string;
  aiEditedAt?: string | null;
  aiFeature?: 'summary' | 'title' | 'tags' | 'todos' | null;
}

interface DiscardTarget {
  kind: DraftKind;
  id: string;
  name: string;
}

export function HomePage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const addToast = useUiStore((state) => state.addToast);
  const locked = useVaultStore((state) => state.locked);
  const [discardTarget, setDiscardTarget] = useState<DiscardTarget | null>(null);
  const [discarding, setDiscarding] = useState(false);

  const tasksQuery = useQuery({
    queryKey: queryKeys.tasks,
    queryFn: () => api.taskList({ status: 'todo' }),
  });

  const softwareDraftsQuery = useQuery({
    queryKey: queryKeys.drafts('software'),
    queryFn: () => api.draftList({ kind: 'software' }),
  });
  const credentialDraftsQuery = useQuery({
    queryKey: queryKeys.drafts('credential'),
    queryFn: () => api.draftList({ kind: 'credential' }),
  });
  const recentNotesQuery = useQuery({
    queryKey: queryKeys.items('note', { scope: 'recent' }),
    queryFn: () => api.itemList({ type: 'note', sort: 'updated', limit: 20 }),
  });
  const recentSoftwareQuery = useQuery({
    queryKey: queryKeys.items('software', { scope: 'recent' }),
    queryFn: () => api.itemList({ type: 'software', sort: 'updated', limit: 20 }),
  });
  const favoriteNotesQuery = useQuery({
    queryKey: queryKeys.items('note', { scope: 'favorites' }),
    queryFn: () => api.itemList({ type: 'note', favorite: true, sort: 'updated', limit: 50 }),
  });
  const favoriteSoftwareQuery = useQuery({
    queryKey: queryKeys.items('software', { scope: 'favorites' }),
    queryFn: () => api.itemList({ type: 'software', favorite: true, sort: 'updated', limit: 50 }),
  });
  const credentialRecentQuery = useQuery({
    queryKey: queryKeys.vaultCredentials({ scope: 'recent' }),
    queryFn: () => api.credentialList({ limit: 10 }),
    enabled: !locked,
  });
  const credentialFavoritesQuery = useQuery({
    queryKey: queryKeys.vaultCredentials({ scope: 'favorites' }),
    queryFn: () => api.credentialList({ favorite: true }),
    enabled: !locked,
  });

  const coreQueries = [recentNotesQuery, recentSoftwareQuery, favoriteNotesQuery, favoriteSoftwareQuery];
  const loading = coreQueries.some((q) => q.isLoading);
  const coreError = coreQueries.find((q) => q.error)?.error ?? null;

  const recent: RecentEntry[] = [
    ...(recentNotesQuery.data?.items ?? []).map((item) => ({
      id: item.id,
      type: item.type,
      title: item.title || t('notes.untitled'),
      updatedAt: item.updatedAt,
      aiEditedAt: item.aiEditedAt,
      aiFeature: item.aiFeature,
    })),
    ...(recentSoftwareQuery.data?.items ?? []).map((item) => ({
      id: item.id,
      type: item.type,
      title: item.title,
      updatedAt: item.updatedAt,
      aiEditedAt: item.aiEditedAt,
      aiFeature: item.aiFeature,
    })),
    ...(locked
      ? []
      : (credentialRecentQuery.data?.items ?? []).map((item) => ({
          id: item.id,
          type: 'credential' as const,
          title: item.serviceName,
          updatedAt: item.updatedAt,
        }))),
  ]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 20);

  const favorites: RecentEntry[] = [
    ...(favoriteNotesQuery.data?.items ?? []).map((item) => ({
      id: item.id,
      type: item.type,
      title: item.title || t('notes.untitled'),
      updatedAt: item.updatedAt,
    })),
    ...(favoriteSoftwareQuery.data?.items ?? []).map((item) => ({
      id: item.id,
      type: item.type,
      title: item.title,
      updatedAt: item.updatedAt,
    })),
    ...(locked
      ? []
      : (credentialFavoritesQuery.data?.items ?? []).map((item) => ({
          id: item.id,
          type: 'credential' as const,
          title: item.serviceName,
          updatedAt: item.updatedAt,
        }))),
  ];

  const softwareDrafts = softwareDraftsQuery.data?.items ?? [];
  const credentialDraftData = credentialDraftsQuery.data;
  const credentialDrafts = credentialDraftData?.items ?? [];
  const hasCredentialDrafts = Boolean(credentialDraftData?.hasDrafts);
  const hasAnyDraft = softwareDrafts.length > 0 || hasCredentialDrafts;

  const refetchAll = () => {
    void softwareDraftsQuery.refetch();
    void credentialDraftsQuery.refetch();
    for (const query of coreQueries) void query.refetch();
    if (!locked) {
      void credentialRecentQuery.refetch();
      void credentialFavoritesQuery.refetch();
    }
  };

  const openNewAccount = () => {
    if (locked) useUiStore.getState().openUnlockDialog(t('home.quickAccountLockedBody'));
    else navigate('/vault/new');
  };

  const pasteFromClipboard = async () => {
    try {
      // Only read the clipboard on explicit user click (REQ-HOME-04).
      const text = await navigator.clipboard.readText();
      useUiStore.getState().setCapturePrefill(text);
      navigate('/capture');
    } catch {
      addToast({ kind: 'error', message: t('home.pasteFailed'), persistent: true });
    }
  };

  const confirmDiscard = async () => {
    if (!discardTarget) return;
    setDiscarding(true);
    try {
      await api.draftDiscard({ kind: discardTarget.kind, id: discardTarget.id });
      addToast({
        kind: 'success',
        message: discardTarget.kind === 'software' ? t('software.draftDiscardedToast') : t('vault.draftDiscardedToast'),
      });
      setDiscardTarget(null);
      refetchAll();
    } catch (error) {
      addToast({ kind: 'error', message: errorMessage(error), persistent: true });
    } finally {
      setDiscarding(false);
    }
  };

  const iconForType = (type: ItemType) => {
    if (type === 'note') return <FileText size={15} aria-hidden="true" />;
    if (type === 'software') return <AppWindow size={15} aria-hidden="true" />;
    return <KeyRound size={15} aria-hidden="true" />;
  };

  const emptyWorkspace = recent.length === 0 && favorites.length === 0 && !hasAnyDraft;
  const upcomingTasks = (tasksQuery.data?.items ?? []).filter((item) => item.status === 'todo').slice(0, 5);

  const toggleHomeTask = async (taskId: string) => {
    try {
      await api.taskUpdate({ id: taskId, status: 'done' });
      await queryClient.invalidateQueries({ queryKey: queryKeys.tasks });
      addToast({ kind: 'success', message: t('tasks.completedToast') });
    } catch (error) {
      addToast({ kind: 'error', message: errorMessage(error), persistent: true });
    }
  };

  return (
    <div className="page">
      <h1 className="sr-only">{t('nav.home')}</h1>
      <div className={styles.container}>
        <section className="panel">
          <div className="section-title">{t('home.quickAdd')}</div>
          <div className={styles.quickGrid}>
            <button type="button" className={styles.quickTile} onClick={() => navigate('/notes?new=1')}>
              <span className={styles.quickIcon} aria-hidden="true">
                <FileText size={16} />
              </span>
              <span className="truncate">{t('home.quickNote')}</span>
            </button>
            <button type="button" className={styles.quickTile} onClick={() => navigate('/software/new')}>
              <span className={`${styles.quickIcon} ${styles.quickIconSoftware}`} aria-hidden="true">
                <AppWindow size={16} />
              </span>
              <span className="truncate">{t('home.quickSoftware')}</span>
            </button>
            <button type="button" className={styles.quickTile} onClick={openNewAccount}>
              <span className={`${styles.quickIcon} ${styles.quickIconVault}`} aria-hidden="true">
                <KeyRound size={16} />
              </span>
              <span className="truncate">{t('home.quickAccount')}</span>
            </button>
            <button type="button" className={styles.quickTile} onClick={() => void pasteFromClipboard()}>
              <span className={`${styles.quickIcon} ${styles.quickIconPaste}`} aria-hidden="true">
                <ClipboardPaste size={16} />
              </span>
              <span className="truncate">{t('home.quickPaste')}</span>
            </button>
          </div>
          <div className={`small faint ${styles.quickHintRow}`}>{t('home.pasteHint')}</div>
        </section>

        {coreError ? (
          <ErrorState error={coreError} onRetry={refetchAll} title={t('home.loadError')} />
        ) : loading ? (
          <div className={styles.grid}>
            <div className="skeleton" style={{ height: 180 }} />
            <div className="skeleton" style={{ height: 180 }} />
          </div>
        ) : (
          <div className={styles.grid}>
            <section className="panel">
              <div className="section-title">{t('home.inboxTitle')}</div>
              {softwareDraftsQuery.error ? (
                <ErrorState error={softwareDraftsQuery.error} onRetry={() => void softwareDraftsQuery.refetch()} title={t('home.draftsLoadError')} />
              ) : (
                <>
                  {softwareDrafts.map((draft) => (
                    <div key={draft.id} className={styles.draftRow}>
                      <Package size={15} aria-hidden="true" />
                      <div className="truncate" style={{ flex: 1, minWidth: 0 }}>
                        <div className="truncate strong">{draft.name}</div>
                        <div className="row" style={{ gap: 6, marginTop: 2 }}>
                          <SourceBadge source={draft.source} />
                          <span className="small faint">{formatRelativeTime(draft.createdAt)}</span>
                        </div>
                      </div>
                      <button type="button" className="btn btn-sm" onClick={() => navigate(`/software/${draft.id}`)}>
                        {t('home.draftReview')}
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => setDiscardTarget({ kind: 'software', id: draft.id, name: draft.name })}
                      >
                        {t('home.draftDiscard')}
                      </button>
                    </div>
                  ))}

                  {hasCredentialDrafts ? (
                    locked ? (
                      <div className={styles.draftRow}>
                        <Lock size={15} aria-hidden="true" />
                        <span className="truncate" style={{ flex: 1 }}>
                          {t('home.vaultDraftLocked')}
                        </span>
                        <button type="button" className="btn btn-sm" onClick={() => useUiStore.getState().openUnlockDialog()}>
                          {t('home.vaultDraftUnlock')}
                        </button>
                      </div>
                    ) : (
                      credentialDrafts.map((draft) => (
                        <div key={draft.id} className={styles.draftRow}>
                          <KeyRound size={15} aria-hidden="true" />
                          <div className="truncate" style={{ flex: 1, minWidth: 0 }}>
                            <div className="truncate strong">{draft.serviceName ?? draft.name}</div>
                            <div className="row" style={{ gap: 6, marginTop: 2 }}>
                              {draft.username ? <span className="small muted truncate">{draft.username}</span> : null}
                              <SourceBadge source={draft.source} />
                              <span className="small faint">{formatRelativeTime(draft.createdAt)}</span>
                            </div>
                          </div>
                          <button type="button" className="btn btn-sm" onClick={() => navigate(`/vault/drafts/${draft.id}`)}>
                            {t('home.vaultDraftComplete')}
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() =>
                              setDiscardTarget({ kind: 'credential', id: draft.id, name: draft.serviceName ?? draft.name })
                            }
                          >
                            {t('home.draftDiscard')}
                          </button>
                        </div>
                      ))
                    )
                  ) : null}

                  {!hasAnyDraft ? <div className="small muted">{t('home.inboxEmpty')}</div> : null}
                </>
              )}
            </section>

            <section className="panel">
              <div className="section-title">{t('home.recentTitle')}</div>
              {recent.length === 0 ? (
                <div className="small muted">{t('home.recentEmpty')}</div>
              ) : (
                <div className={styles.rowList}>
                  {recent.map((item) => (
                    <button
                      key={`${item.type}-${item.id}`}
                      type="button"
                      className={styles.rowItem}
                      onClick={() => navigate(itemRoute(item.type, item.id))}
                    >
                      <span className={styles.rowIcon}>{iconForType(item.type)}</span>
                      <span className="truncate" style={{ flex: 1 }}>
                        {item.title}
                      </span>
                      <AiMark editedAt={item.aiEditedAt} feature={item.aiFeature} />
                      <span className="small faint">{formatRelativeTime(item.updatedAt)}</span>
                    </button>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}

        {emptyWorkspace && !loading && !coreError ? (
          <section className="panel">
            <EmptyState
              icon={<FileText size={28} aria-hidden="true" />}
              title={t('home.emptyWorkspace')}
              description={t('home.emptyHint')}
            />
            <div className="row" style={{ justifyContent: 'center' }}>
              <KeyboardHint keys="Ctrl+Alt+Space" />
            </div>
          </section>
        ) : null}

        <section className="panel">
          <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
            <div className="section-title row" style={{ gap: 6, margin: 0 }}>
              <CheckCircle2 size={14} color="var(--primary)" aria-hidden="true" />
              {t('home.tasksTitle')}
            </div>
            <button type="button" className="btn-link small" onClick={() => navigate('/tasks')}>
              {t('home.tasksViewAll')}
            </button>
          </div>
          {upcomingTasks.length === 0 ? (
            <div className="small muted">{t('home.tasksEmpty')}</div>
          ) : (
            <div className={styles.rowList}>
              {upcomingTasks.map((task) => (
                <div key={task.id} className={styles.rowItem} style={{ cursor: 'default' }}>
                  <button
                    type="button"
                    aria-label={t('tasks.markDone')}
                    style={{ border: 'none', background: 'transparent', padding: 0, display: 'inline-flex', color: 'var(--text-faint)' }}
                    onClick={() => void toggleHomeTask(task.id)}
                  >
                    <Circle size={15} aria-hidden="true" />
                  </button>
                  <span className="truncate" style={{ flex: 1 }}>
                    {task.title}
                  </span>
                  {task.remindAt ? <Bell size={12} color="var(--primary)" aria-hidden="true" /> : null}
                  {task.dueAt ? <span className="small faint">{formatDateTime(task.dueAt)}</span> : null}
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="panel">
          <div className="section-title row" style={{ gap: 6 }}>
            <Star size={14} aria-hidden="true" />
            {t('home.favoritesTitle')}
          </div>
          {favorites.length === 0 ? (
            <div className="small muted">{t('home.favoritesEmpty')}</div>
          ) : (
            <div className={styles.favGrid}>
              {favorites.map((item) => (
                <button
                  key={`${item.type}-${item.id}`}
                  type="button"
                  className={styles.favCard}
                  onClick={() => navigate(itemRoute(item.type, item.id))}
                >
                  <span className="row" style={{ gap: 6, color: 'var(--text-muted)' }}>
                    {iconForType(item.type)}
                    <span className="small">{t(`search.type.${item.type}`)}</span>
                  </span>
                  <span className="truncate strong">{item.title}</span>
                  <span className="small faint">{formatRelativeTime(item.updatedAt)}</span>
                </button>
              ))}
            </div>
          )}
          {locked ? <div className="small faint" style={{ marginTop: 8 }}>{t('home.vaultNote')}</div> : null}
        </section>
      </div>

      <ConfirmDialog
        open={discardTarget !== null}
        onOpenChange={(open) => (!open ? setDiscardTarget(null) : undefined)}
        title={
          discardTarget?.kind === 'software'
            ? t('home.draftDiscardTitle')
            : t('home.draftDiscardTitle')
        }
        body={
          discardTarget?.kind === 'software'
            ? t('home.draftDiscardSoftwareBody')
            : t('home.draftDiscardCredentialBody')
        }
        confirmLabel={t('home.draftDiscardConfirm')}
        onConfirm={() => void confirmDiscard()}
        danger
        busy={discarding}
      />
    </div>
  );
}
