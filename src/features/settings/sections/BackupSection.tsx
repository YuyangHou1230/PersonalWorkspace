import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api, errorCode, errorMessage } from '@/api/client';
import type { BackupDrillResult, BackupRecord } from '@/api/types';
import { Dialog } from '@/components/Dialog';
import { ErrorState } from '@/components/ErrorState';
import { SecretInput } from '@/components/SecretInput';
import { SelectField } from '@/components/SelectField';
import { useSecretLockGuard } from '@/hooks/useSecretLockGuard';
import { queryKeys } from '@/hooks/queryKeys';
import { t } from '@/i18n';
import { useUiStore } from '@/stores/ui';
import { useVaultStore } from '@/stores/vault';
import { formatBytes, formatDateTime } from '@/utils/format';

export function BackupSection() {
  const queryClient = useQueryClient();
  const addToast = useUiStore((state) => state.addToast);
  const locked = useVaultStore((state) => state.locked);

  const statusQuery = useQuery({
    queryKey: [...queryKeys.backups, 'status'],
    queryFn: () => api.backupStatus(),
  });
  const listQuery = useQuery({
    queryKey: [...queryKeys.backups, 'list'],
    queryFn: () => api.backupList(),
  });

  const [backingUp, setBackingUp] = useState(false);
  const [drillOpen, setDrillOpen] = useState(false);
  const [restoreOpen, setRestoreOpen] = useState(false);

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.backups });
  };

  const requireUnlocked = (): boolean => {
    if (locked) {
      useUiStore.getState().openUnlockDialog(t('settings.vault.unlockRequired'));
      return false;
    }
    return true;
  };

  const backupNow = async () => {
    if (!requireUnlocked() || backingUp) return;
    setBackingUp(true);
    try {
      await api.backupNow();
      invalidate();
      addToast({ kind: 'success', message: t('settings.backup.backedUpToast') });
    } catch (raw) {
      addToast({ kind: 'error', message: t('settings.backup.backupFailed', { message: errorMessage(raw) }), persistent: true });
    } finally {
      setBackingUp(false);
    }
  };

  const changeLocation = async () => {
    try {
      const picked = await api.pickDir();
      if (!picked) return;
      await api.backupSetDir({ dir: picked.path });
      invalidate();
      void queryClient.invalidateQueries({ queryKey: queryKeys.settings });
    } catch (raw) {
      addToast({ kind: 'error', message: backupDirErrorMessage(raw), persistent: true });
    }
  };

  const backups = listQuery.data?.backups ?? [];
  const status = statusQuery.data;

  return (
    <div className="stack">
      <h2 className="page-title">{t('settings.section.backup')}</h2>

      <section className="panel stack" style={{ gap: 8 }}>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <span className="strong">{t('settings.backup.statusTitle')}</span>
            {status ? (
              <span
                className={
                  status.state === 'failed'
                    ? 'badge badge-secret'
                    : status.state === 'success'
                      ? 'badge badge-primary'
                      : 'badge badge-muted'
                }
              >
                {t(`settings.backup.state.${status.state}`)}
              </span>
            ) : null}
          </div>
          {statusQuery.error ? (
            <ErrorState error={statusQuery.error} onRetry={() => void statusQuery.refetch()} />
          ) : statusQuery.isLoading || !status ? (
            <div className="skeleton" style={{ height: 80 }} />
          ) : (
            <>
              <div className="row" style={{ gap: 8 }}>
                <span className="small muted" style={{ width: 120 }}>
                  {t('settings.backup.lastSuccess')}
                </span>
                <span>{status.lastSuccessAt ? formatDateTime(status.lastSuccessAt) : t('settings.backup.never')}</span>
              </div>
              <div className="row" style={{ gap: 8 }}>
                <span className="small muted" style={{ width: 120 }}>
                  {t('settings.backup.fileSize')}
                </span>
                <span>{formatBytes(status.fileSizeBytes)}</span>
              </div>
              <div className="row" style={{ gap: 8 }}>
                <span className="small muted" style={{ width: 120 }}>
                  {t('settings.backup.location')}
                </span>
                <span className="mono small">{status.location}</span>
              </div>
              {status.state === 'failed' ? (
                <div className="banner banner-danger" role="alert">
                  {t('settings.backup.error')}: {status.error ?? ''}
                </div>
              ) : null}
            </>
          )}
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-primary" disabled={backingUp} onClick={() => void backupNow()}>
              {backingUp ? t('settings.backup.backingUp') : t('settings.backup.backupNow')}
            </button>
            <button type="button" className="btn" onClick={() => void changeLocation()}>
              {t('settings.backup.changeLocation')}
            </button>
            <button
              type="button"
              className="btn"
              disabled={backups.length === 0}
              onClick={() => {
                if (requireUnlocked()) setDrillOpen(true);
              }}
            >
              {t('settings.backup.drillTitle')}
            </button>
            <button
              type="button"
              className="btn"
              disabled={backups.length === 0}
              onClick={() => {
                if (requireUnlocked()) setRestoreOpen(true);
              }}
            >
              {t('settings.backup.restoreTitle')}
            </button>
          </div>
          <div className="small faint">{t('settings.backup.deleteOldHint')}</div>
      </section>

      <section className="panel">
        <div className="strong" style={{ marginBottom: 6 }}>
          {t('settings.backup.listTitle')}
        </div>
        {listQuery.isLoading ? (
          <div className="skeleton" style={{ height: 80 }} />
        ) : listQuery.error ? (
          <ErrorState error={listQuery.error} onRetry={() => void listQuery.refetch()} />
        ) : backups.length === 0 ? (
          <div className="small muted">{t('settings.backup.listEmpty')}</div>
        ) : (
          <div style={{ overflow: 'auto' }}>
            <table className="table">
              <thead>
                <tr>
                  <th>{t('settings.backup.colTime')}</th>
                  <th>{t('settings.backup.colSize')}</th>
                  <th>{t('settings.backup.colVerify')}</th>
                </tr>
              </thead>
              <tbody>
                {backups.map((backup) => (
                  <tr key={backup.id}>
                    <td>
                      <div className="small">{formatDateTime(backup.createdAt)}</div>
                      <div className="small faint mono">{backup.id}</div>
                    </td>
                    <td className="small">{formatBytes(backup.sizeBytes)}</td>
                    <td className="small">
                      {backup.verified ? (
                        <span className="badge badge-primary">{t('settings.backup.verified')}</span>
                      ) : (
                        <span className="badge badge-secret" title={backup.verificationMessage}>
                          {t('settings.backup.notVerified')}
                        </span>
                      )}
                      {backup.verificationMessage ? (
                        <div className="small faint">{backup.verificationMessage}</div>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="panel stack" style={{ gap: 6 }}>
        <div className="strong small">{t('settings.backup.cleanupTitle')}</div>
        <div className="row" style={{ gap: 8 }}>
          <span className="small muted" style={{ width: 80 }}>
            {t('settings.backup.location')}
          </span>
          <span className="mono small">{status?.location || '—'}</span>
        </div>
        <div className="small muted">{t('settings.backup.retentionPolicy')}</div>
        <div className="small muted">{t('settings.backup.manualCleanupHint')}</div>
      </section>

      <DrillDialog open={drillOpen} onOpenChange={setDrillOpen} backups={backups} />
      <RestoreDialog open={restoreOpen} onOpenChange={setRestoreOpen} backups={backups} />
    </div>
  );
}

function backupDirErrorMessage(raw: unknown): string {
  const code = errorCode(raw);
  if (code === 'INVALID_PATH') return t('settings.backup.dirInvalid');
  if (code === 'BACKUP_TARGET_UNAVAILABLE') return t('settings.backup.dirUnavailable');
  return errorMessage(raw);
}

function DrillDialog({
  open,
  onOpenChange,
  backups,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  backups: BackupRecord[];
}) {
  const [backupId, setBackupId] = useState('');
  const [password, setPassword] = useState('');
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<BackupDrillResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setBackupId(backups[0]?.id ?? '');
    setPassword('');
    setRunning(false);
    setResult(null);
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useSecretLockGuard(() => {
    setPassword('');
    onOpenChange(false);
  });

  const start = async () => {
    if (running) return;
    if (!backupId) {
      setError(t('settings.backup.selectRequired'));
      return;
    }
    if (!password) {
      setError(t('settings.backup.passwordRequired'));
      return;
    }
    setRunning(true);
    setError(null);
    setResult(null);
    try {
      const outcome = await api.backupDrill({ backupId, masterPassword: password });
      setResult(outcome);
    } catch (raw) {
      setError(t('settings.backup.drillFailed', { message: errorMessage(raw) }));
    } finally {
      // Clear the master password input immediately after the request completes.
      setPassword('');
      setRunning(false);
    }
  };

  const steps: Array<'decrypt' | 'verify' | 'extract' | 'compare'> = ['decrypt', 'verify', 'extract', 'compare'];

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('settings.backup.drillTitle')}
      size="wide"
      footer={
        result ? (
          <>
            <button
              type="button"
              className="btn"
              onClick={() => {
                setResult(null);
                setError(null);
              }}
            >
              {t('settings.backup.drillAgain')}
            </button>
            <button type="button" className="btn btn-primary" onClick={() => onOpenChange(false)}>
              {t('common.close')}
            </button>
          </>
        ) : (
          <>
            <button type="button" className="btn" onClick={() => onOpenChange(false)} disabled={running}>
              {t('common.cancel')}
            </button>
            <button type="button" className="btn btn-primary" disabled={running} onClick={() => void start()}>
              {running ? t('settings.backup.drillRunning') : t('settings.backup.drillStart')}
            </button>
          </>
        )
      }
    >
      <div className="stack" style={{ gap: 10 }}>
        {!result ? (
          <>
            <div className="small muted">{t('settings.backup.drillIntro')}</div>
            <div className="field">
              <span className="field-label">{t('settings.backup.drillSelect')}</span>
              <SelectField
                value={backupId || backups[0]?.id || ''}
                onChange={setBackupId}
                ariaLabel={t('settings.backup.drillSelect')}
                options={backups.map((backup) => ({
                  value: backup.id,
                  label: `${formatDateTime(backup.createdAt)} · ${formatBytes(backup.sizeBytes)}${backup.verified ? '' : ' · ✗'}`,
                }))}
              />
            </div>
            <div className="field">
              <span className="field-label">{t('settings.backup.drillPassword')}</span>
              <SecretInput
                value={password}
                onChange={setPassword}
                autoComplete="current-password"
                ariaLabel={t('settings.backup.drillPassword')}
                testId="drill-password"
              />
            </div>
            {running ? (
              <div className="stack" style={{ gap: 6 }}>
                <div className="progress-bar" role="progressbar" aria-label={t('settings.backup.drillRunning')}>
                  <div />
                </div>
                <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                  {steps.map((step) => (
                    <span key={step} className="chip">
                      {t(`settings.backup.drillStep.${step}`)}
                    </span>
                  ))}
                </div>
              </div>
            ) : null}
            {error ? (
              <div className="banner banner-danger" role="alert">
                {error}
              </div>
            ) : null}
          </>
        ) : (
          <div className="stack" style={{ gap: 8 }}>
            <div className="strong">{t('settings.backup.drillResultTitle')}</div>
            <div className="strong small">{t('settings.backup.drillCountsTitle')}</div>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span className="small muted">{t('settings.backup.drillNotes')}</span>
              <span>{result.counts.notes}</span>
            </div>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span className="small muted">{t('settings.backup.drillSoftware')}</span>
              <span>{result.counts.software}</span>
            </div>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span className="small muted">{t('settings.backup.drillCredentials')}</span>
              <span>{result.counts.credentials}</span>
            </div>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span className="small muted">{t('settings.backup.drillAttachmentsCount')}</span>
              <span>{result.counts.attachments}</span>
            </div>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span className="small muted">{t('settings.backup.drillVersions')}</span>
              <span>{result.counts.versions}</span>
            </div>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span className="small muted">{t('settings.backup.drillTags')}</span>
              <span>{result.counts.tags}</span>
            </div>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span className="small muted">{t('settings.backup.drillFolders')}</span>
              <span>{result.counts.folders}</span>
            </div>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span className="small muted">{t('settings.backup.drillTotalBytes')}</span>
              <span>{formatBytes(result.totalBytes)}</span>
            </div>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span className="small muted">{t('settings.backup.drillAttachmentsVerified')}</span>
              <span>
                {result.attachmentsVerified
                  ? t('settings.backup.drillAttachmentsOk')
                  : t('settings.backup.drillAttachmentsBad')}
              </span>
            </div>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span className="small muted">{t('settings.backup.drillVaultPresent')}</span>
              <span>
                {result.vaultPresent ? t('settings.backup.drillVaultYes') : t('settings.backup.drillVaultNo')}
              </span>
            </div>
            <div>
              <div className="field-label">{t('settings.backup.drillWarnings')}</div>
              {result.warnings.length === 0 ? (
                <div className="small faint">{t('settings.backup.drillWarningsEmpty')}</div>
              ) : (
                <ul style={{ margin: '4px 0 0', paddingLeft: 18, fontSize: 12, lineHeight: 1.6 }}>
                  {result.warnings.map((warning, index) => (
                    <li key={index}>{warning}</li>
                  ))}
                </ul>
              )}
            </div>
            <div className="small muted">{t('settings.backup.drillNoOverwrite')}</div>
          </div>
        )}
      </div>
    </Dialog>
  );
}

function RestoreDialog({
  open,
  onOpenChange,
  backups,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  backups: BackupRecord[];
}) {
  const queryClient = useQueryClient();
  const addToast = useUiStore((state) => state.addToast);
  const [step, setStep] = useState<1 | 2>(1);
  const [backupId, setBackupId] = useState('');
  const [password, setPassword] = useState('');
  const [running, setRunning] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setStep(1);
    setBackupId(backups[0]?.id ?? '');
    setPassword('');
    setRunning(false);
    setDone(false);
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useSecretLockGuard(() => {
    setPassword('');
    onOpenChange(false);
  });

  const start = async () => {
    if (running) return;
    if (!backupId) {
      setError(t('settings.backup.selectRequired'));
      return;
    }
    if (!password) {
      setError(t('settings.backup.passwordRequired'));
      return;
    }
    setRunning(true);
    setError(null);
    try {
      const result = await api.backupRestore({ backupId, masterPassword: password });
      if (!result.ok) {
        setError(t('settings.backup.restoreFailed', { message: t('errors.INTERNAL') }));
        return;
      }
      setDone(true);
      void queryClient.invalidateQueries({ queryKey: queryKeys.backups });
      addToast({ kind: 'success', message: t('settings.backup.restoreDone') });
    } catch (raw) {
      if (errorCode(raw) === 'BACKUP_TARGET_NOT_EMPTY') {
        setError(t('settings.backup.restoreTargetNotEmpty'));
      } else {
        setError(t('settings.backup.restoreFailed', { message: errorMessage(raw) }));
      }
    } finally {
      setPassword('');
      setRunning(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('settings.backup.restoreTitle')}
      size="wide"
      footer={
        done ? (
          <button type="button" className="btn btn-primary" onClick={() => onOpenChange(false)}>
            {t('settings.backup.restoreClose')}
          </button>
        ) : step === 1 ? (
          <>
            <button type="button" className="btn" onClick={() => onOpenChange(false)}>
              {t('common.cancel')}
            </button>
            <button type="button" className="btn btn-primary" disabled={!backupId} onClick={() => setStep(2)}>
              {t('settings.backup.restoreNext')}
            </button>
          </>
        ) : (
          <>
            <button type="button" className="btn" onClick={() => setStep(1)} disabled={running}>
              {t('common.previous')}
            </button>
            <button type="button" className="btn btn-danger" disabled={running} onClick={() => void start()}>
              {running ? t('settings.backup.restoreRunning') : t('settings.backup.restoreStart')}
            </button>
          </>
        )
      }
    >
      {done ? (
        <div className="banner banner-success" role="status">
          {t('settings.backup.restoreDone')}
        </div>
      ) : step === 1 ? (
        <div className="field">
          <span className="field-label">{t('settings.backup.restoreStep1')}</span>
          <SelectField
            value={backupId || backups[0]?.id || ''}
            onChange={setBackupId}
            ariaLabel={t('settings.backup.restoreStep1')}
            options={backups.map((backup) => ({
              value: backup.id,
              label: `${formatDateTime(backup.createdAt)} · ${formatBytes(backup.sizeBytes)}${backup.verified ? '' : ' · ✗'}`,
            }))}
          />
        </div>
      ) : (
        <div className="stack" style={{ gap: 10 }}>
          <div className="strong">{t('settings.backup.restoreStep2')}</div>
          <div className="banner banner-warning" role="alert">
            <div className="stack" style={{ gap: 4 }}>
              <div>{t('settings.backup.restoreWarning')}</div>
              <div className="small">{t('settings.backup.restoreWarningDetail')}</div>
            </div>
          </div>
          <div className="field">
            <span className="field-label">{t('settings.backup.restorePassword')}</span>
            <SecretInput
              value={password}
              onChange={setPassword}
              autoComplete="current-password"
              ariaLabel={t('settings.backup.restorePassword')}
              testId="restore-password"
            />
          </div>
          {error ? (
            <div className="banner banner-danger" role="alert">
              {error}
            </div>
          ) : null}
        </div>
      )}
    </Dialog>
  );
}
