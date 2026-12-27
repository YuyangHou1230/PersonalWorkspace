import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, Download, ExternalLink, Loader2, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { api } from '@/api/client';
import { ErrorState } from '@/components/ErrorState';
import { queryKeys } from '@/hooks/queryKeys';
import { t } from '@/i18n';
import {
  CLIENT_VERSION,
  GITHUB_REPO,
  checkForAppUpdate,
  getAutoCheckUpdate,
  setAutoCheckUpdate,
  type AppUpdateInfo,
} from '@/utils/updateChecker';
import { SettingGroup, SettingPageHeader, SettingRow, SettingSwitch } from '../settingsUi';

export function AboutSection() {
  const appStatusQuery = useQuery({ queryKey: queryKeys.appStatus, queryFn: () => api.appStatus() });
  const [autoCheck, setAutoCheck] = useState(() => getAutoCheckUpdate());
  const [checking, setChecking] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<AppUpdateInfo | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);

  const handleCheckUpdate = async () => {
    if (checking) return;
    setChecking(true);
    setCheckError(null);
    try {
      const info = await checkForAppUpdate();
      setUpdateInfo(info);
    } catch (err) {
      setCheckError(err instanceof Error ? err.message : t('common.unknown'));
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="stack" style={{ gap: 20 }}>
      <SettingPageHeader title={t('settings.section.about')} subtitle={t('settings.about.subtitle')} />

      {appStatusQuery.error ? (
        <ErrorState error={appStatusQuery.error} onRetry={() => void appStatusQuery.refetch()} />
      ) : (
        <SettingGroup title={t('settings.about.groupInfo')}>
          <SettingRow label={t('settings.about.clientVersion')}>
            <span className="mono small">v{CLIENT_VERSION}</span>
          </SettingRow>
          <SettingRow label={t('settings.about.version')}>
            <span className="mono small">{appStatusQuery.data?.appVersion ?? '—'}</span>
          </SettingRow>
          <SettingRow label={t('settings.about.schemaVersion')}>
            <span className="mono small">{appStatusQuery.data?.schemaVersion ?? '—'}</span>
          </SettingRow>
          <SettingRow label={t('settings.about.platform')}>
            <span className="small muted">{t('settings.about.platformValue')}</span>
          </SettingRow>
        </SettingGroup>
      )}

      <SettingGroup title={t('settings.about.groupUpdate')}>
        <SettingRow label={t('settings.about.autoCheckUpdate')} hint={t('settings.about.autoCheckUpdateHint')}>
          <SettingSwitch
            checked={autoCheck}
            ariaLabel={t('settings.about.autoCheckUpdate')}
            onChange={(checked) => {
              setAutoCheck(checked);
              setAutoCheckUpdate(checked);
            }}
          />
        </SettingRow>
        <SettingRow label={t('settings.about.checkUpdate')} hint={t('settings.about.checkUpdateHint')}>
          <div className="row" style={{ gap: 8 }}>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => void api.openExternal({ url: `https://github.com/${GITHUB_REPO}/releases` })}
            >
              <ExternalLink size={13} aria-hidden="true" />
              {t('settings.about.viewReleases')}
            </button>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={checking}
              onClick={() => void handleCheckUpdate()}
            >
              {checking ? <Loader2 size={13} className="spin" aria-hidden="true" /> : <RefreshCw size={13} aria-hidden="true" />}
              {checking ? t('settings.about.checkingUpdate') : t('settings.about.checkUpdateBtn')}
            </button>
          </div>
        </SettingRow>
      </SettingGroup>

      {checkError ? (
        <div className="banner banner-danger" role="alert">
          {t('settings.about.updateFailed', { error: checkError })}
        </div>
      ) : null}

      {updateInfo ? (
        updateInfo.hasUpdate ? (
          <div className="panel stack" style={{ gap: 10, borderColor: 'var(--primary-ring)' }}>
            <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              <div className="row" style={{ gap: 8 }}>
                <span className="badge badge-primary">v{updateInfo.latestVersion}</span>
                <span className="strong">{t('settings.about.newVersionFound', { version: `v${updateInfo.latestVersion}` })}</span>
              </div>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => void api.openExternal({ url: updateInfo.downloadUrl })}
              >
                <Download size={13} aria-hidden="true" />
                {updateInfo.downloadName
                  ? t('settings.about.downloadAsset', { name: updateInfo.downloadName })
                  : t('settings.about.downloadUpdate')}
              </button>
            </div>
            {updateInfo.notes ? (
              <pre
                className="small muted"
                style={{
                  margin: 0,
                  whiteSpace: 'pre-wrap',
                  fontFamily: 'inherit',
                  lineHeight: 1.55,
                  maxHeight: 180,
                  overflow: 'auto',
                }}
              >
                {updateInfo.notes}
              </pre>
            ) : null}
          </div>
        ) : (
          <div className="banner banner-success" role="status">
            <CheckCircle2 size={15} aria-hidden="true" />
            <span>{t('settings.about.upToDate', { version: `v${updateInfo.currentVersion}` })}</span>
          </div>
        )
      ) : null}

      <section className="panel stack" style={{ gap: 8 }}>
        <div className="strong">{t('settings.about.securityTitle')}</div>
        <div className="small muted">{t('settings.about.securityIntro')}</div>
        <ul style={{ margin: 0, paddingLeft: 20, fontSize: 13, lineHeight: 1.8 }}>
          <li>{t('settings.about.limit1')}</li>
          <li>{t('settings.about.limit2')}</li>
          <li>{t('settings.about.limit3')}</li>
          <li>{t('settings.about.limit4')}</li>
          <li>{t('settings.about.limit5')}</li>
          <li>{t('settings.about.limit6')}</li>
        </ul>
        <div className="banner banner-warning">{t('settings.about.passwordNote')}</div>
      </section>
    </div>
  );
}
