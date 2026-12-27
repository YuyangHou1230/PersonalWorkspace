import { useQuery, useQueryClient } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { useState } from 'react';
import { api, errorMessage } from '@/api/client';
import type { NoteGetResult, NoteVersionSummary, VersionSource } from '@/api/types';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { ErrorState } from '@/components/ErrorState';
import { queryKeys } from '@/hooks/queryKeys';
import { t } from '@/i18n';
import { useUiStore } from '@/stores/ui';
import { formatDateTime } from '@/utils/format';
import { diffLines } from './diff';
import { MarkdownPreview } from './MarkdownPreview';

export interface NoteVersionDrawerProps {
  noteId: string;
  currentBodyMd: string;
  onClose: () => void;
  onRestored: (result: NoteGetResult) => void;
  onBeforeRestore?: () => Promise<boolean> | boolean;
}

function versionSourceLabel(source: VersionSource): string {
  if (source === 'agent') return t('notes.versionSource.agentUnknown');
  if (source === 'ai') return t('notes.versionSource.ai');
  if (source === 'autosave') return t('notes.versionSource.autosave');
  return t('notes.versionSource.manual');
}

export function NoteVersionDrawer({ noteId, currentBodyMd, onClose, onRestored, onBeforeRestore }: NoteVersionDrawerProps) {
  const queryClient = useQueryClient();
  const addToast = useUiStore((state) => state.addToast);
  const [selected, setSelected] = useState<NoteVersionSummary | null>(null);
  const [showDiff, setShowDiff] = useState(false);
  const [restoreOpen, setRestoreOpen] = useState(false);
  const [restoring, setRestoring] = useState(false);

  const versionsQuery = useQuery({
    queryKey: queryKeys.noteVersions(noteId),
    queryFn: () => api.noteVersions(noteId),
  });

  const versionDetailQuery = useQuery({
    queryKey: queryKeys.noteVersion(noteId, selected?.id ?? 'none'),
    queryFn: () => api.noteVersionGet({ id: noteId, versionId: selected?.id ?? '' }),
    enabled: Boolean(selected?.id),
  });

  const restore = async () => {
    if (!selected) return;
    setRestoring(true);
    try {
      if (onBeforeRestore) {
        const ok = await onBeforeRestore();
        if (!ok) {
          setRestoreOpen(false);
          return;
        }
      }
      const result = await api.noteVersionRestore({ id: noteId, versionId: selected.id });
      onRestored(result);
      await queryClient.invalidateQueries({ queryKey: queryKeys.noteVersions(noteId) });
      await queryClient.invalidateQueries({ queryKey: queryKeys.itemsRoot('note') });
      setRestoreOpen(false);
      addToast({ kind: 'success', message: t('notes.versionRestored') });
    } catch (error) {
      addToast({ kind: 'error', message: errorMessage(error), persistent: true });
    } finally {
      setRestoring(false);
    }
  };

  const detail = versionDetailQuery.data;
  const diff = detail && showDiff ? diffLines(detail.bodyMd, currentBodyMd) : null;

  return (
    <aside
      aria-label={t('notes.versionHistoryTitle')}
      style={{
        width: 384,
        flex: 'none',
        borderLeft: '1px solid var(--border)',
        background: 'var(--surface-2)',
        display: 'flex',
        flexDirection: 'column',
        minHeight: 0,
      }}
    >
      <div className="row" style={{ padding: '12px 14px', borderBottom: '1px solid var(--border)', background: 'var(--surface)' }}>
        <div className="strong" style={{ flex: 1 }}>
          {t('notes.versionHistoryTitle')}
        </div>
        <button type="button" className="btn btn-ghost btn-sm btn-icon" aria-label={t('common.close')} onClick={onClose}>
          <X size={15} aria-hidden="true" />
        </button>
      </div>

      {versionsQuery.isLoading ? (
        <div className="stack" style={{ padding: 12 }}>
          <div className="skeleton" style={{ height: 40 }} />
          <div className="skeleton" style={{ height: 40 }} />
        </div>
      ) : versionsQuery.error ? (
        <ErrorState error={versionsQuery.error} onRetry={() => void versionsQuery.refetch()} title={t('notes.versionLoadError')} />
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
          <div style={{ maxHeight: 240, overflow: 'auto', padding: 8, borderBottom: '1px solid var(--border)' }}>
            {(versionsQuery.data?.versions ?? []).length === 0 ? (
              <div className="small muted" style={{ padding: 8 }}>
                {t('notes.versionEmpty')}
              </div>
            ) : (
              (versionsQuery.data?.versions ?? []).map((version) => (
                <button
                  key={version.id}
                  type="button"
                  className="menu-item"
                  aria-pressed={selected?.id === version.id}
                  style={{
                    width: '100%',
                    border: 'none',
                    background: selected?.id === version.id ? 'var(--primary-soft)' : 'transparent',
                    textAlign: 'left',
                    justifyContent: 'space-between',
                  }}
                  onClick={() => {
                    setSelected(version);
                    setShowDiff(false);
                  }}
                >
                  <span>{formatDateTime(version.at)}</span>
                  <span className="small muted">{versionSourceLabel(version.source)}</span>
                </button>
              ))
            )}
          </div>
          <div style={{ flex: 1, overflow: 'auto', padding: 12 }}>
            {!selected ? (
              <div className="small muted">{t('notes.versionSelectHint')}</div>
            ) : versionDetailQuery.isLoading ? (
              <div className="skeleton" style={{ height: 120 }} />
            ) : versionDetailQuery.error ? (
              <ErrorState error={versionDetailQuery.error} onRetry={() => void versionDetailQuery.refetch()} />
            ) : detail ? (
              <div className="stack" style={{ gap: 8 }}>
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <span className="small strong">{t('notes.versionReadOnly')}</span>
                  <span className="small faint">{formatDateTime(detail.at)}</span>
                </div>
                <label className="checkbox-row">
                  <input type="checkbox" checked={showDiff} onChange={(event) => setShowDiff(event.target.checked)} />
                  <span>{t('notes.versionDiffToggle')}</span>
                </label>
                {diff ? (
                  <div
                    className="mono"
                    style={{ fontSize: 12, border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', overflow: 'auto', maxHeight: 320 }}
                  >
                    {diff.map((line, index) => (
                      <div
                        key={index}
                        style={{
                          padding: '1px 8px',
                          whiteSpace: 'pre-wrap',
                          background:
                            line.type === 'added'
                              ? 'var(--success-soft)'
                              : line.type === 'removed'
                                ? 'var(--danger-soft)'
                                : 'transparent',
                          color: line.type === 'added' ? 'var(--success)' : line.type === 'removed' ? 'var(--danger)' : 'var(--text)',
                        }}
                      >
                        {line.type === 'added' ? '+ ' : line.type === 'removed' ? '- ' : '  '}
                        {line.text}
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="card card-pad" style={{ padding: 10 }}>
                    <div className="strong" style={{ marginBottom: 6 }}>
                      {detail.title || t('notes.untitled')}
                    </div>
                    <MarkdownPreview content={detail.bodyMd} />
                  </div>
                )}
                <div>
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => setRestoreOpen(true)}>
                    {t('notes.versionRestore')}
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      )}

      <ConfirmDialog
        open={restoreOpen}
        onOpenChange={setRestoreOpen}
        title={t('notes.versionRestoreTitle')}
        body={t('notes.versionRestoreBody', { time: formatDateTime(selected?.at) })}
        confirmLabel={t('notes.versionRestoreConfirm')}
        onConfirm={() => void restore()}
        busy={restoring}
      />
    </aside>
  );
}
