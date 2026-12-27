import {
  Archive,
  Bot,
  Database,
  Info,
  Lock,
  Shield,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react';
import { Navigate, NavLink, useParams } from 'react-router-dom';
import { t } from '@/i18n';
import styles from './Settings.module.css';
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

const SECTION_ICONS = {
  general: SlidersHorizontal,
  vault: Lock,
  ai: Sparkles,
  agents: Bot,
  backup: Archive,
  data: Database,
  privacy: Shield,
  about: Info,
} as const;

const NAV_GROUPS: Array<{ labelKey: string; items: SettingsSection[] }> = [
  { labelKey: 'settings.navGroup.workspace', items: ['general', 'vault'] },
  { labelKey: 'settings.navGroup.integrations', items: ['ai', 'agents'] },
  { labelKey: 'settings.navGroup.data', items: ['backup', 'data', 'privacy', 'about'] },
];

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
      <div className={styles.layout}>
        <h1 className="sr-only">{t('settings.title')}</h1>
        <nav className={styles.sideNav} aria-label={t('settings.navAria')}>
          {NAV_GROUPS.map((group) => (
            <div key={group.labelKey} className={styles.navGroup}>
              <div className={styles.navGroupLabel}>{t(group.labelKey)}</div>
              {group.items.map((item) => {
                const Icon = SECTION_ICONS[item];
                return (
                  <NavLink
                    key={item}
                    to={`/settings/${item}`}
                    className={({ isActive }) => `${styles.navLink} ${isActive ? styles.navLinkActive : ''}`}
                  >
                    <Icon size={15} aria-hidden="true" />
                    <span>{t(`settings.section.${item}`)}</span>
                  </NavLink>
                );
              })}
            </div>
          ))}
        </nav>

        <div className={styles.content}>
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
