import { useQuery } from '@tanstack/react-query';
import { api } from '@/api/client';
import { ErrorState } from '@/components/ErrorState';
import { queryKeys } from '@/hooks/queryKeys';
import { t } from '@/i18n';

export function AboutSection() {
  const appStatusQuery = useQuery({ queryKey: queryKeys.appStatus, queryFn: () => api.appStatus() });

  return (
    <div className="stack">
      <h2 className="page-title">{t('settings.section.about')}</h2>

      {appStatusQuery.error ? (
        <ErrorState error={appStatusQuery.error} onRetry={() => void appStatusQuery.refetch()} />
      ) : (
        <section className="panel stack" style={{ gap: 8 }}>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <span className="small muted">{t('settings.about.version')}</span>
            <span className="mono">{appStatusQuery.data?.appVersion ?? '—'}</span>
          </div>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <span className="small muted">{t('settings.about.schemaVersion')}</span>
            <span className="mono">{appStatusQuery.data?.schemaVersion ?? '—'}</span>
          </div>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <span className="small muted">{t('settings.about.platform')}</span>
            <span>{t('settings.about.platformValue')}</span>
          </div>
        </section>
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
