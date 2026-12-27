import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import { api, errorCode, errorMessage } from '@/api/client';
import type { TrashItem } from '@/api/types';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Dialog } from '@/components/Dialog';
import { EmptyState } from '@/components/EmptyState';
import { ErrorState } from '@/components/ErrorState';
import { FolderPicker } from '@/components/FolderPicker';
import { queryKeys } from '@/hooks/queryKeys';
import { t } from '@/i18n';
import { useUiStore } from '@/stores/ui';
import { useVaultStore } from '@/stores/vault';
import { formatDateTime } from '@/utils/format';

export function TrashPage() {
  const queryClient = useQueryClient();
  const addToast = useUiStore((state) => state.addToast);
  const locked = useVaultStore((state) => state.locked);
  const trashQuery = useQuery({ queryKey: queryKeys.trash, queryFn: () => api.trashList() });

  const [purgeTarget, setPurgeTarget] = useState<TrashItem | null>(null);
  const [emptyOpen, setEmptyOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [restorePicker, setRestorePicker] = useState<{ item: TrashItem; folderId: string | null } | null>(null);

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.trash });
    void queryClient.invalidateQueries({ queryKey: ['items'] });
    void queryClient.invalidateQueries({ queryKey: ['vault'] });
  };

  const displayTitle = (item: TrashItem) => {
    if (item.credentialLocked || (locked && item.type === 'credential')) return t('trash.lockedCredential');
    return item.title || t('notes.untitled');
  };

  const restore = async (item: TrashItem, folderId?: string) => {
    try {
      await api.trashRestore({ id: item.id, folderId });
      invalidate();
      addToast({ kind: 'success', message: t('trash.restoredToast') });
      setRestorePicker(null);
    } catch (raw) {
      const code = errorCode(raw);
      if (code === 'FOLDER_MISSING') {
        setRestorePicker({ item, folderId: null });
      } else if (code === 'VAULT_LOCKED') {
        useUiStore.getState().openUnlockDialog(t('trash.restoreCredentialLocked'));
      } else {
        addToast({ kind: 'error', message: errorMessage(raw), persistent: true });
      }
    }
  };

  const handleRestoreClick = (item: TrashItem) => {
    if (item.credentialLocked) {
      useUiStore.getState().openUnlockDialog(t('trash.restoreCredentialLocked'));
      return;
    }
    void restore(item);
  };

  const purge = async () => {
    if (!purgeTarget || busy) return;
    setBusy(true);
    try {
      await api.trashPurge({ id: purgeTarget.id });
      invalidate();
      addToast({ kind: 'success', message: t('trash.purgedToast') });
      setPurgeTarget(null);
    } catch (raw) {
      addToast({ kind: 'error', message: errorMessage(raw), persistent: true });
    } finally {
      setBusy(false);
    }
  };

  const emptyBin = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await api.trashEmpty();
      invalidate();
      addToast({ kind: 'success', message: t('trash.emptiedToast') });
      setEmptyOpen(false);
    } catch (raw) {
      addToast({ kind: 'error', message: errorMessage(raw), persistent: true });
    } finally {
      setBusy(false);
    }
  };

  const items = trashQuery.data?.items ?? [];

  return (
    <div className="page">
      <div style={{ maxWidth: 1080, margin: '0 auto' }}>
        <h1 className="sr-only">{t('trash.title')}</h1>
        <div className="page-header">
          <h2 className="page-title" style={{ marginRight: 'auto' }}>
            {t('trash.title')}
          </h2>
          <button
            type="button"
            className="btn btn-danger"
            disabled={items.length === 0}
            onClick={() => setEmptyOpen(true)}
          >
            <Trash2 size={14} aria-hidden="true" />
            {t('trash.emptyBin')}
          </button>
        </div>

      {trashQuery.isLoading ? (
        <div className="stack" style={{ gap: 8 }}>
          {Array.from({ length: 4 }).map((_, index) => (
            <div key={index} className="skeleton" style={{ height: 44 }} />
          ))}
        </div>
      ) : trashQuery.error ? (
        <ErrorState error={trashQuery.error} onRetry={() => void trashQuery.refetch()} title={t('trash.loadError')} />
      ) : items.length === 0 ? (
        <EmptyState
          icon={<Trash2 size={28} aria-hidden="true" />}
          title={t('trash.empty')}
          description={t('trash.emptyDetail')}
        />
      ) : (
        <div className="card" style={{ overflow: 'auto' }}>
          <table className="table">
            <thead>
              <tr>
                <th>{t('trash.colType')}</th>
                <th>{t('trash.colTitle')}</th>
                <th>{t('trash.colDeletedAt')}</th>
                <th>{t('trash.colPurge')}</th>
                <th aria-label={t('common.more')} />
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id}>
                  <td>
                    <span className="badge badge-muted">{t(`trash.type.${item.type}`)}</span>
                  </td>
                  <td>
                    <span className="strong">{displayTitle(item)}</span>
                  </td>
                  <td className="small muted">{formatDateTime(item.deletedAt)}</td>
                  <td className="small">{t('trash.daysLeft', { days: item.daysLeft })}</td>
                  <td>
                    <div className="row" style={{ gap: 6, justifyContent: 'flex-end' }}>
                      <button type="button" className="btn btn-sm" onClick={() => handleRestoreClick(item)}>
                        {t('trash.restore')}
                      </button>
                      <button type="button" className="btn btn-sm" onClick={() => setPurgeTarget(item)}>
                        {t('trash.purge')}
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <ConfirmDialog
        open={purgeTarget !== null}
        onOpenChange={(open) => (!open ? setPurgeTarget(null) : undefined)}
        title={t('trash.purgeTitle', { title: purgeTarget ? displayTitle(purgeTarget) : '' })}
        body={t('trash.purgeBody')}
        confirmLabel={t('trash.purgeConfirm')}
        onConfirm={() => void purge()}
        danger
        busy={busy}
      />

      <ConfirmDialog
        open={emptyOpen}
        onOpenChange={setEmptyOpen}
        title={t('trash.emptyTitle')}
        body={t('trash.emptyBody', { count: items.length })}
        confirmLabel={t('trash.emptyConfirm', { count: items.length })}
        onConfirm={() => void emptyBin()}
        danger
        busy={busy}
      />

      <Dialog
        open={restorePicker !== null}
        onOpenChange={(open) => (!open ? setRestorePicker(null) : undefined)}
        title={t('trash.restoreFolderTitle')}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setRestorePicker(null)}>
              {t('common.cancel')}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!restorePicker?.folderId}
              onClick={() => {
                if (restorePicker?.folderId) void restore(restorePicker.item, restorePicker.folderId);
              }}
            >
              {t('trash.restoreFolderConfirm')}
            </button>
          </>
        }
      >
        {restorePicker ? (
          <div className="stack" style={{ gap: 8 }}>
            <div className="dialog-body">
              {t('trash.restoreFolderBody', { title: displayTitle(restorePicker.item) })}
            </div>
            <FolderPicker
              module={restorePicker.item.type === 'software' ? 'software' : restorePicker.item.type === 'credential' ? 'credential' : 'note'}
              value={restorePicker.folderId}
              allowNone={false}
              onChange={(folderId) => setRestorePicker((prev) => (prev ? { ...prev, folderId } : prev))}
            />
          </div>
        ) : null}
      </Dialog>
      </div>
    </div>
  );
}
