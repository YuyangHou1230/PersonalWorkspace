import { useQuery } from '@tanstack/react-query';
import { api } from '@/api/client';
import { ErrorState } from '@/components/ErrorState';
import { queryKeys } from '@/hooks/queryKeys';
import { t } from '@/i18n';
import { SettingGroup, SettingPageHeader, SettingRow } from '../settingsUi';

export function AboutSection() {
  const appStatusQuery = useQuery({ queryKey: queryKeys.appStatus, queryFn: () => api.appStatus() });

  return (
    <div className="stack" style={{ gap: 20 }}>
      <SettingPageHeader title={t('settings.section.about')} subtitle={t('settings.about.subtitle')} />

      {appStatusQuery.error ? (
        <ErrorState error={appStatusQuery.error} onRetry={() => void appStatusQuery.refetch()} />
      ) : (
        <SettingGroup title={t('settings.about.groupInfo')}>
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
