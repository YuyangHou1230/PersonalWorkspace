import { useState } from 'react';
import { api, errorMessage } from '@/api/client';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { SelectField } from '@/components/SelectField';
import { t } from '@/i18n';
import { SettingRow, SectionError } from '../settingsUi';
import { useSettingsData } from '../useSettingsData';

export function PrivacySection() {
  const { settings, isLoading, error, refetch, update, addToast } = useSettingsData();
  const [clearOpen, setClearOpen] = useState(false);
  const [clearing, setClearing] = useState(false);

  if (isLoading) {
    return (
      <div className="stack">
        <div className="skeleton" style={{ height: 60 }} />
        <div className="skeleton" style={{ height: 160 }} />
      </div>
    );
  }
  if (error || !settings) return <SectionError error={error ?? new Error('settings unavailable')} onRetry={refetch} />;

  const retentionOptions = Array.from(new Set([1, 7, 14, 30, settings.auditRetentionDays]))
    .sort((a, b) => a - b)
    .map((days) => ({ value: String(days), label: t('settings.privacy.retentionDays', { days }) }));

  const clearLogs = async () => {
    if (clearing) return;
    setClearing(true);
    try {
      await api.auditLogClear();
      setClearOpen(false);
      addToast({ kind: 'success', message: t('settings.privacy.clearedToast') });
    } catch (raw) {
      addToast({ kind: 'error', message: errorMessage(raw), persistent: true });
    } finally {
      setClearing(false);
    }
  };

  return (
    <div className="stack">
      <h2 className="page-title">{t('settings.section.privacy')}</h2>

      <SettingRow label={t('settings.privacy.retentionTitle')} hint={t('settings.privacy.retentionHint')}>
        <div style={{ width: 140 }}>
          <SelectField
            value={String(settings.auditRetentionDays)}
            onChange={(value) =>
              update({ auditRetentionDays: Number(value) }).catch((raw) =>
                addToast({ kind: 'error', message: errorMessage(raw), persistent: true }),
              )
            }
            ariaLabel={t('settings.privacy.retentionTitle')}
            options={retentionOptions}
          />
        </div>
      </SettingRow>

      <SettingRow label={t('settings.privacy.clearLogs')}>
        <button type="button" className="btn btn-danger" onClick={() => setClearOpen(true)}>
          {t('settings.privacy.clearLogs')}
        </button>
      </SettingRow>

      <section className="panel stack" style={{ gap: 8 }}>
        <div className="strong">{t('settings.privacy.leavingTitle')}</div>
        <div className="small muted">{t('settings.privacy.leavingBody')}</div>
        <ul style={{ margin: 0, paddingLeft: 20, fontSize: 13, lineHeight: 1.8 }}>
          <li>{t('settings.privacy.leavingPoint1')}</li>
          <li>{t('settings.privacy.leavingPoint2')}</li>
          <li>{t('settings.privacy.leavingPoint3')}</li>
          <li>{t('settings.privacy.leavingPoint4')}</li>
        </ul>
      </section>

      <ConfirmDialog
        open={clearOpen}
        onOpenChange={setClearOpen}
        title={t('settings.privacy.clearLogsTitle')}
        body={t('settings.privacy.clearLogsBody')}
        confirmLabel={t('settings.privacy.clearLogsConfirm')}
        onConfirm={() => void clearLogs()}
        danger
        busy={clearing}
      />
    </div>
  );
}
