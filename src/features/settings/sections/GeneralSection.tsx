import { useEffect, useState } from 'react';
import { errorMessage } from '@/api/client';
import { KeyboardHint } from '@/components/KeyboardHint';
import { SelectField } from '@/components/SelectField';
import { t } from '@/i18n';
import { acceleratorHasModifier, normalizeAccelerator } from '@/utils/shortcut';
import { SettingGroup, SettingPageHeader, SettingRow, SettingSwitch, SectionError } from '../settingsUi';
import styles from '../Settings.module.css';
import { useSettingsData } from '../useSettingsData';

export function GeneralSection() {
  const { settings, isLoading, error, refetch, update, saving, addToast } = useSettingsData();
  const [recording, setRecording] = useState(false);
  const [shortcutError, setShortcutError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    if (!recording) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setRecording(false);
        return;
      }
      const accelerator = normalizeAccelerator(event);
      if (!accelerator) return;
      event.preventDefault();
      event.stopPropagation();
      if (!acceleratorHasModifier(accelerator)) {
        setShortcutError(t('settings.general.shortcutNeedModifier'));
        setRecording(false);
        return;
      }
      setRecording(false);
      update({ captureShortcut: accelerator })
        .then(() => setShortcutError(null))
        .catch(() => setShortcutError(t('settings.general.shortcutConflict', { keys: accelerator })));
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [recording, update]);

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
    setSaveError(null);
    update(patch).catch((raw) => {
      setSaveError(errorMessage(raw));
      addToast({ kind: 'error', message: errorMessage(raw), persistent: true });
    });
  };

  return (
    <div className="stack" style={{ gap: 20 }}>
      <SettingPageHeader title={t('settings.section.general')} subtitle={t('settings.general.subtitle')} />

      <SettingGroup title={t('settings.general.groupAppearance')}>
        <SettingRow label={t('settings.general.theme')}>
          <div className={styles.controlSelect}>
            <SelectField
              value={settings.theme}
              onChange={(value) => updateSafe({ theme: value as typeof settings.theme })}
              ariaLabel={t('settings.general.theme')}
              options={[
                { value: 'system', label: t('settings.general.theme.system') },
                { value: 'light', label: t('settings.general.theme.light') },
                { value: 'dark', label: t('settings.general.theme.dark') },
              ]}
            />
          </div>
        </SettingRow>

        <SettingRow label={t('settings.general.language')}>
          <div className={styles.controlSelect}>
            <SelectField
              value={settings.language}
              onChange={(value) => updateSafe({ language: value as typeof settings.language })}
              ariaLabel={t('settings.general.language')}
              options={[
                { value: 'zh-CN', label: t('settings.general.language.zhCN') },
                { value: 'en-US', label: t('settings.general.language.enUS'), disabled: true },
              ]}
            />
          </div>
        </SettingRow>
      </SettingGroup>

      <SettingGroup title={t('settings.general.groupDesktop')}>
        <SettingRow label={t('settings.general.shortcut')} hint={t('settings.general.shortcutHint')}>
          <div className="stack" style={{ gap: 6, alignItems: 'flex-end' }}>
            <div className="row" style={{ gap: 6 }}>
              <KeyboardHint keys={settings.captureShortcut} />
              <button
                type="button"
                className="btn btn-sm"
                disabled={saving}
                onClick={() => {
                  setShortcutError(null);
                  setRecording((value) => !value);
                }}
              >
                {recording ? t('settings.general.shortcutRecording') : t('settings.general.shortcutRecord')}
              </button>
            </div>
            {recording ? <div className="small muted">{t('settings.general.shortcutRecording')}</div> : null}
            {shortcutError ? (
              <div className="field-error" role="alert">
                {shortcutError}
              </div>
            ) : null}
          </div>
        </SettingRow>

        <SettingRow label={t('settings.general.launchAtStartup')}>
          <SettingSwitch
            checked={settings.launchAtStartup}
            onChange={(checked) => updateSafe({ launchAtStartup: checked })}
            ariaLabel={t('settings.general.launchAtStartup')}
          />
        </SettingRow>

        <SettingRow label={t('settings.general.minimizeToTray')}>
          <SettingSwitch
            checked={settings.minimizeToTrayOnClose}
            onChange={(checked) => updateSafe({ minimizeToTrayOnClose: checked })}
            ariaLabel={t('settings.general.minimizeToTray')}
          />
        </SettingRow>
      </SettingGroup>

      {saveError ? (
        <div className="banner banner-danger" role="alert">
          {t('settings.saveError', { message: saveError })}
        </div>
      ) : null}
      <div className="small faint">{t('settings.unsavedHint')}</div>
    </div>
  );
}
