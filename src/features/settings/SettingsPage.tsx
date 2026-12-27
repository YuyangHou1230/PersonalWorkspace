import { Navigate, NavLink, useParams } from 'react-router-dom';
import { t } from '@/i18n';
import { AboutSection } from './sections/AboutSection';
import { AgentsSection } from './sections/AgentsSection';
import { AiSettingsSection } from './sections/AiSettingsSection';
import { BackupSection } from './sections/BackupSection';
import { DataSection } from './sections/DataSection';
import { GeneralSection } from './sections/GeneralSection';
import { PrivacySection } from './sections/PrivacySection';
import { VaultSettingsSection } from './sections/VaultSettingsSection';

const SECTIONS = ['general', 'vault', 'ai', 'agents', 'backup', 'data', 'privacy', 'about'] as const;
type SettingsSection = (typeof SECTIONS)[number];

function isSection(value: string | undefined): value is SettingsSection {
  return Boolean(value) && (SECTIONS as readonly string[]).includes(value as string);
}

export function SettingsPage() {
  const params = useParams();
  const section = params.section;

  if (section !== undefined && !isSection(section)) {
    return <Navigate to="/settings/general" replace />;
  }
  const active: SettingsSection = isSection(section) ? section : 'general';

  return (
    <div className="page">
      <h1 className="sr-only">{t('settings.title')}</h1>
      <div style={{ display: 'grid', gridTemplateColumns: '190px minmax(0, 1fr)', gap: 16, alignItems: 'start' }}>
        <nav
          className="panel"
          aria-label={t('settings.navAria')}
          style={{ padding: 6, position: 'sticky', top: 0, display: 'flex', flexDirection: 'column', gap: 2 }}
        >
          {SECTIONS.map((item) => (
            <NavLink
              key={item}
              to={`/settings/${item}`}
              className="menu-item"
              style={({ isActive }) => ({
                textDecoration: 'none',
                background: isActive ? 'var(--primary-soft)' : undefined,
                color: isActive ? 'var(--primary)' : undefined,
                fontWeight: isActive ? 600 : undefined,
              })}
            >
              {t(`settings.section.${item}`)}
            </NavLink>
          ))}
        </nav>
        <div style={{ minWidth: 0 }}>
          {active === 'general' ? <GeneralSection /> : null}
          {active === 'vault' ? <VaultSettingsSection /> : null}
          {active === 'ai' ? <AiSettingsSection /> : null}
          {active === 'agents' ? <AgentsSection /> : null}
          {active === 'backup' ? <BackupSection /> : null}
          {active === 'data' ? <DataSection /> : null}
          {active === 'privacy' ? <PrivacySection /> : null}
          {active === 'about' ? <AboutSection /> : null}
        </div>
      </div>
    </div>
  );
}
