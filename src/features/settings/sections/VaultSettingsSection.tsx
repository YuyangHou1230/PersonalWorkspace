import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api, errorCode, errorMessage } from '@/api/client';
import { Dialog } from '@/components/Dialog';
import { SecretInput } from '@/components/SecretInput';
import { SelectField } from '@/components/SelectField';
import { useSecretLockGuard } from '@/hooks/useSecretLockGuard';
import { t } from '@/i18n';
import { useUiStore } from '@/stores/ui';
import { useVaultStore } from '@/stores/vault';
import { resetCopyNoticeDismissed } from '@/features/vault/copyNotice';
import { SettingGroup, SettingPageHeader, SettingRow, SettingSwitch, SectionError } from '../settingsUi';
import styles from '../Settings.module.css';
import { useSettingsData } from '../useSettingsData';

export function VaultSettingsSection() {
  const { settings, isLoading, error, refetch, update, addToast } = useSettingsData();
  const locked = useVaultStore((state) => state.locked);
  const [changeOpen, setChangeOpen] = useState(false);

  if (isLoading) {
    return (
      <div className="stack">
        <div className="skeleton" style={{ height: 60 }} />
        <div className="skeleton" style={{ height: 60 }} />
        <div className="skeleton" style={{ height: 60 }} />
      </div>
    );
  }
  if (error || !settings) return <SectionError error={error ?? new Error('settings unavailable')} onRetry={refetch} />;

  const updateSafe = (patch: Parameters<typeof update>[0]) => {
    update(patch).catch((raw) => addToast({ kind: 'error', message: errorMessage(raw), persistent: true }));
  };

  return (
    <div className="stack" style={{ gap: 20 }}>
      <SettingPageHeader title={t('settings.section.vault')} subtitle={t('settings.vault.subtitle')} />

      <SettingGroup title={t('settings.vault.groupSecurity')}>
        <SettingRow label={t('settings.vault.autoLock')} hint={t('settings.vault.autoLockHint')}>
          <div className={styles.controlSelect}>
            <SelectField
              value={String(settings.autoLockMinutes)}
              onChange={(value) =>
                updateSafe({ autoLockMinutes: Number(value) as typeof settings.autoLockMinutes })
              }
              ariaLabel={t('settings.vault.autoLock')}
              options={[1, 5, 10, 15].map((minutes) => ({
                value: String(minutes),
                label: t('settings.vault.autoLockMinutes', { minutes }),
              }))}
            />
          </div>
        </SettingRow>

        <SettingRow label={t('settings.vault.lockOnScreenLock')} hint={t('settings.vault.lockOnScreenLockFixed')}>
          <SettingSwitch
            checked={settings.lockOnScreenLock}
            onChange={() => undefined}
            ariaLabel={t('settings.vault.lockOnScreenLock')}
            disabled
          />
        </SettingRow>

        <SettingRow label={t('settings.vault.copyNotice')} hint={t('settings.vault.copyNoticeHint')}>
          <SettingSwitch
            checked={settings.copyClearNoticeEnabled}
            onChange={(checked) => {
              if (checked) resetCopyNoticeDismissed();
              updateSafe({ copyClearNoticeEnabled: checked });
            }}
            ariaLabel={t('settings.vault.copyNotice')}
          />
        </SettingRow>
      </SettingGroup>

      <SettingGroup title={t('settings.vault.groupPassword')}>
        <SettingRow label={t('settings.vault.changePassword')} hint={t('settings.vault.changeRiskWarning')}>
          <button
            type="button"
            className="btn"
            onClick={() => {
              if (locked) useUiStore.getState().openUnlockDialog(t('settings.vault.unlockRequired'));
              else setChangeOpen(true);
            }}
          >
            {t('settings.vault.changePassword')}
          </button>
        </SettingRow>
      </SettingGroup>

      <div className="banner banner-warning" style={{ alignItems: 'flex-start', flexDirection: 'column', gap: 4 }}>
        <div className="strong">{t('settings.vault.lostTitle')}</div>
        <div className="small muted">{t('settings.vault.lostBody')}</div>
      </div>

      <ChangePasswordDialog open={changeOpen} onOpenChange={setChangeOpen} />
    </div>
  );
}

function ChangePasswordDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const queryClient = useQueryClient();
  const addToast = useUiStore((state) => state.addToast);
  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newPasswordAgain, setNewPasswordAgain] = useState('');
  const [riskConfirmed, setRiskConfirmed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setOldPassword('');
      setNewPassword('');
      setNewPasswordAgain('');
      setRiskConfirmed(false);
      setError(null);
    }
  }, [open]);

  useSecretLockGuard(() => {
    setOldPassword('');
    setNewPassword('');
    setNewPasswordAgain('');
    onOpenChange(false);
  });

  const submit = async () => {
    if (busy) return;
    if (newPassword.length < 12) {
      setError(t('settings.vault.newPasswordTooShort'));
      return;
    }
    if (newPassword !== newPasswordAgain) {
      setError(t('settings.vault.newPasswordMismatch'));
      return;
    }
    if (newPassword === oldPassword) {
      setError(t('settings.vault.newPasswordSame'));
      return;
    }
    if (!riskConfirmed) return;
    setBusy(true);
    setError(null);
    try {
      await api.vaultChangePassword({ oldPassword, newPassword });
      setOldPassword('');
      setNewPassword('');
      setNewPasswordAgain('');
      setRiskConfirmed(false);
      onOpenChange(false);
      addToast({ kind: 'success', message: t('vault.passwordChangedToast') });
      void queryClient.invalidateQueries({ queryKey: ['backups'] });
    } catch (raw) {
      setOldPassword('');
      if (errorCode(raw) === 'RATE_LIMITED') setError(t('errors.RATE_LIMITED'));
      else if (errorCode(raw) === 'UNLOCK_FAILED') setError(t('errors.UNLOCK_FAILED'));
      else setError(t('vault.passwordChangeFailed', { message: errorMessage(raw) }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('settings.vault.changePasswordTitle')}
      footer={
        <>
          <button type="button" className="btn" onClick={() => onOpenChange(false)} disabled={busy}>
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || !riskConfirmed || !oldPassword || !newPassword || !newPasswordAgain}
            onClick={() => void submit()}
          >
            {busy ? t('settings.vault.changeSubmitting') : t('settings.vault.changeSubmit')}
          </button>
        </>
      }
    >
      <div className="stack" style={{ gap: 10 }}>
        <div className="field">
          <label className="field-label" htmlFor="cp-old">
            {t('settings.vault.oldPassword')}
          </label>
          <SecretInput
            id="cp-old"
            value={oldPassword}
            onChange={setOldPassword}
            autoComplete="current-password"
            ariaLabel={t('settings.vault.oldPassword')}
          />
        </div>
        <div className="field">
          <label className="field-label" htmlFor="cp-new">
            {t('settings.vault.newPassword')}
          </label>
          <SecretInput
            id="cp-new"
            value={newPassword}
            onChange={setNewPassword}
            autoComplete="new-password"
            ariaLabel={t('settings.vault.newPassword')}
          />
        </div>
        <div className="field">
          <label className="field-label" htmlFor="cp-new2">
            {t('settings.vault.newPasswordAgain')}
          </label>
          <SecretInput
            id="cp-new2"
            value={newPasswordAgain}
            onChange={setNewPasswordAgain}
            autoComplete="new-password"
            ariaLabel={t('settings.vault.newPasswordAgain')}
          />
        </div>
        <div className="banner banner-warning" style={{ alignItems: 'flex-start' }}>
          {t('settings.vault.changeRiskWarning')}
        </div>
        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={riskConfirmed}
            onChange={(event) => setRiskConfirmed(event.target.checked)}
          />
          <span>{t('settings.vault.changeRiskConfirm')}</span>
        </label>
        {error ? (
          <div className="field-error" role="alert">
            {error}
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}
