import { useQuery } from '@tanstack/react-query';
import {
  AppWindow,
  Check,
  CheckSquare,
  Home,
  Layers,
  Loader2,
  Lock,
  LockOpen,
  PanelLeftClose,
  PanelLeftOpen,
  Search as SearchIcon,
  Settings as SettingsIcon,
  Sparkles,
  StickyNote,
  Trash2,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Navigate, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { api, apiMode, errorCode, errorMessage, getServerUrl, needsServerSetup } from '@/api/client';
import { AiSidebar } from '@/features/ai/AiSidebar';
import { SearchBox } from '@/features/search/SearchBox';
import { NativeMobileBridge } from '@/features/shell/NativeMobileBridge';
import { VaultEventBridge } from '@/features/shell/VaultEventBridge';
import { ReminderEngine } from '@/features/tasks/ReminderEngine';
import { queryKeys } from '@/hooks/queryKeys';
import { t } from '@/i18n';
import { useUiStore, type GlobalSaveStatus } from '@/stores/ui';
import { useVaultStore } from '@/stores/vault';
import { formatCountdown } from '@/utils/format';
import { checkForAppUpdate, getAutoCheckUpdate } from '@/utils/updateChecker';
import { Tooltip } from './Tooltip';
import styles from './AppShell.module.css';

const NAV_ITEMS = [
  { to: '/', labelKey: 'nav.home', Icon: Home, end: true },
  { to: '/notes', labelKey: 'nav.notes', Icon: StickyNote, end: false },
  { to: '/tasks', labelKey: 'nav.tasks', Icon: CheckSquare, end: false },
  { to: '/software', labelKey: 'nav.software', Icon: AppWindow, end: false },
  { to: '/vault', labelKey: 'nav.vault', Icon: Lock, end: false },
  { to: '/search', labelKey: 'nav.search', Icon: SearchIcon, end: false },
  { to: '/trash', labelKey: 'nav.trash', Icon: Trash2, end: false },
];

export function AppShell() {
  const navigate = useNavigate();
  const location = useLocation();
  const sidebarCollapsed = useUiStore((state) => state.sidebarCollapsed);
  const toggleSidebar = useUiStore((state) => state.toggleSidebar);
  const online = useUiStore((state) => state.online);
  const saveStatus = useUiStore((state) => state.globalSaveStatus);
  const agentActivity = useUiStore((state) => state.agentActivity);
  const aiSidebarOpen = useUiStore((state) => state.aiSidebarOpen);
  const toggleAiSidebar = useUiStore((state) => state.toggleAiSidebar);
  const setAiSidebarOpen = useUiStore((state) => state.setAiSidebarOpen);
  const locked = useVaultStore((state) => state.locked);
  const autoLockAt = useVaultStore((state) => state.autoLockAt);
  const [now, setNow] = useState(() => Date.now());
  const lastTouchRef = useRef(0);
  const isVaultRoute = location.pathname.startsWith('/vault');

  // Privacy boundary (UI-SEC-07): never show AI sidebar on vault pages.
  useEffect(() => {
    if (isVaultRoute && aiSidebarOpen) setAiSidebarOpen(false);
  }, [isVaultRoute, aiSidebarOpen, setAiSidebarOpen]);

  const appStatusQuery = useQuery({
    queryKey: queryKeys.appStatus,
    queryFn: () => api.appStatus(),
    staleTime: 60_000,
  });

  const remaining = autoLockAt !== null ? Math.max(0, autoLockAt - now) : 0;
  const expiring = !locked && autoLockAt !== null && remaining > 0 && remaining <= 30_000;

  useEffect(() => {
    if (locked || autoLockAt === null) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [locked, autoLockAt]);

  const lockVaultNow = async () => {
    try {
      await api.vaultLock();
      useVaultStore.getState().applyLocked();
    } catch (error) {
      useUiStore.getState().addToast({ kind: 'error', message: errorMessage(error), persistent: true });
    }
  };

  const handleVaultStatusClick = () => {
    if (!useVaultStore.getState().locked) void lockVaultNow();
    else useUiStore.getState().openUnlockDialog();
  };

  const extendLock = async () => {
    try {
      const result = await api.vaultTouch();
      if (result.locked) useVaultStore.getState().applyLocked();
      else useVaultStore.getState().setAutoLockAt(result.autoLockAt ?? null);
    } catch {
      // ignore
    }
  };

  // Global in-app shortcuts (design 2.4)
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.ctrlKey || event.altKey || event.metaKey) return;
      const key = event.key.toLowerCase();
      if (key === 'k') return; // handled by SearchBox
      if (key === 'n') {
        event.preventDefault();
        const path = location.pathname;
        if (path.startsWith('/notes')) navigate('/notes?new=1');
        else if (path.startsWith('/software')) navigate('/software/new');
        else if (path.startsWith('/vault')) {
          if (useVaultStore.getState().locked) useUiStore.getState().openUnlockDialog();
          else navigate('/vault/new');
        } else navigate('/notes?new=1');
      } else if (key === 'l') {
        event.preventDefault();
        if (!useVaultStore.getState().locked) void lockVaultNow();
      } else if (key === ',') {
        event.preventDefault();
        navigate('/settings/general');
      } else if (key === 's') {
        event.preventDefault();
        window.dispatchEvent(new Event('app:save'));
      } else if (key === '\\') {
        event.preventDefault();
        toggleSidebar();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navigate, location.pathname, toggleSidebar]);

  // Refresh auto-lock timer on real user activity (throttled to 10s). Agent activity never calls this.
  useEffect(() => {
    const onUserActivity = () => {
      if (useVaultStore.getState().locked) return;
      const time = Date.now();
      if (time - lastTouchRef.current < 10_000) return;
      lastTouchRef.current = time;
      api
        .vaultTouch()
        .then((result) => {
          if (result.locked) useVaultStore.getState().applyLocked();
          else useVaultStore.getState().setAutoLockAt(result.autoLockAt ?? null);
        })
        .catch(() => {
          // ignore transient touch failures
        });
    };
    window.addEventListener('mousemove', onUserActivity);
    window.addEventListener('mousedown', onUserActivity);
    window.addEventListener('keydown', onUserActivity);
    return () => {
      window.removeEventListener('mousemove', onUserActivity);
      window.removeEventListener('mousedown', onUserActivity);
      window.removeEventListener('keydown', onUserActivity);
    };
  }, []);

  useEffect(() => {
    if (!agentActivity) return;
    const timer = window.setTimeout(() => useUiStore.getState().setAgentActivity(null), 6000);
    return () => window.clearTimeout(timer);
  }, [agentActivity]);

  // Optional startup update check (enabled by default in native Desktop/Android Apps).
  useEffect(() => {
    if (!getAutoCheckUpdate()) return;
    const timer = window.setTimeout(() => {
      void checkForAppUpdate()
        .then((info) => {
          if (info.hasUpdate) {
            useUiStore.getState().addToast({
              kind: 'info',
              message: t('settings.about.startupUpdateToast', { version: `v${info.latestVersion}` }),
              persistent: true,
            });
          }
        })
        .catch(() => {
          // Silent failure on startup offline/rate-limit
        });
    }, 4500);
    return () => window.clearTimeout(timer);
  }, []);

  if (needsServerSetup()) {
    return <Navigate to="/connect-server" replace />;
  }

  if (apiMode === 'http' && appStatusQuery.isError && !appStatusQuery.data) {
    const errCode = errorCode(appStatusQuery.error);
    const isAuthError = errCode === 'UNAUTHORIZED';
    const isRateLimited = errCode === 'RATE_LIMITED';
    const title = isAuthError
      ? t('connectServer.authRequiredTitle')
      : isRateLimited
        ? t('connectServer.rateLimitedTitle')
        : t('connectServer.unreachableTitle');
    const desc = isAuthError
      ? t('connectServer.authRequiredDesc', { url: getServerUrl() })
      : isRateLimited
        ? t('connectServer.rateLimitedDesc')
        : t('connectServer.unreachableDesc', { url: getServerUrl() });
    const actionLabel = isAuthError ? t('connectServer.enterToken') : t('connectServer.changeServer');
    return (
      <div
        style={{
          minHeight: '100dvh',
          display: 'flex',
          padding: 20,
          background: 'var(--ambient-glow), var(--bg)',
        }}
      >
        <div
          className="card"
          style={{
            width: 'min(440px, 100%)',
            padding: '28px 24px',
            margin: 'auto',
            textAlign: 'center',
          }}
        >
          <div className="stack" style={{ gap: 12, alignItems: 'center' }}>
            <div className="strong" style={{ fontSize: 16 }}>
              {title}
            </div>
            <div className="small muted" style={{ lineHeight: 1.55 }}>
              {desc}
            </div>
            <div className="row" style={{ gap: 8, marginTop: 6, flexWrap: 'wrap', justifyContent: 'center' }}>
              <button type="button" className="btn" onClick={() => void appStatusQuery.refetch()}>
                {t('common.retry')}
              </button>
              <button type="button" className="btn btn-primary" onClick={() => navigate('/connect-server')}>
                {actionLabel}
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (appStatusQuery.data && !appStatusQuery.data.workspaceExists) {
    return <Navigate to="/onboarding" replace />;
  }

  const collapsed = sidebarCollapsed;

  const agentText = (): string | null => {
    if (!agentActivity) return null;
    switch (agentActivity.tool) {
      case 'note_create':
        return t('topbar.agentCreatedNote', { agent: agentActivity.agentName });
      case 'note_append':
        return t('topbar.agentAppendedNote', { agent: agentActivity.agentName });
      case 'software_create':
        return t('topbar.agentCreatedSoftware', { agent: agentActivity.agentName });
      case 'credential_create_draft':
        return t('topbar.agentCreatedCredentialDraft', { agent: agentActivity.agentName });
      default:
        return t('events.agentActivitySaved');
    }
  };

  const openAgentActivity = () => {
    if (!agentActivity) return;
    const { tool, itemId } = agentActivity;
    if (tool === 'credential_create_draft') {
      if (useVaultStore.getState().locked) navigate('/vault');
      else navigate(itemId ? `/vault/drafts/${itemId}` : '/vault');
    } else if (tool === 'software_create') {
      navigate(itemId ? `/software/${itemId}` : '/software');
    } else if (tool === 'note_create' || tool === 'note_append') {
      navigate(itemId ? `/notes/${itemId}` : '/notes');
    } else {
      navigate('/');
    }
    useUiStore.getState().setAgentActivity(null);
  };

  const renderSaveStatus = (status: GlobalSaveStatus) => {
    if (status === 'saving') {
      return (
        <span className="row" style={{ gap: 4 }}>
          <Loader2 size={12} className="spin" aria-hidden="true" />
          {t('topbar.saveSaving')}
        </span>
      );
    }
    if (status === 'error') {
      return (
        <span style={{ color: 'var(--danger)', fontWeight: 600 }}>{t('topbar.saveError')}</span>
      );
    }
    return (
      <span className="row" style={{ gap: 4 }}>
        <Check size={12} color="var(--success)" aria-hidden="true" />
        {t('topbar.saveSaved')}
      </span>
    );
  };

  return (
    <div className={styles.shell}>
      <VaultEventBridge />
      <NativeMobileBridge />
      <ReminderEngine />
      <aside className={`${styles.sidebar} ${collapsed ? styles.sidebarCollapsed : ''}`} aria-label={t('nav.mainNav')}>
        <div className={styles.brand}>
          <span className={styles.brandMark} aria-hidden="true">
            <Layers size={15} strokeWidth={2.2} />
          </span>
          {!collapsed ? <span className={styles.brandName}>PersonalWorkspace</span> : null}
        </div>
        <nav className={styles.nav} aria-label={t('nav.mainNav')}>
          {NAV_ITEMS.map(({ to, labelKey, Icon, end }) => {
            const label = t(labelKey);
            return (
              <NavLink
                key={to}
                to={to}
                end={end}
                title={collapsed ? label : undefined}
                className={({ isActive }) => `${styles.navItem} ${isActive ? styles.navItemActive : ''}`}
              >
                <Icon size={17} aria-hidden="true" />
                {!collapsed ? <span className={styles.navLabel}>{label}</span> : <span className="sr-only">{label}</span>}
              </NavLink>
            );
          })}
          <div className={styles.divider} />
          <NavLink
            to="/settings/general"
            title={collapsed ? t('nav.settings') : undefined}
            className={`${styles.navItem} ${location.pathname.startsWith('/settings') ? styles.navItemActive : ''}`}
          >
            <SettingsIcon size={17} aria-hidden="true" />
            {!collapsed ? <span className={styles.navLabel}>{t('nav.settings')}</span> : <span className="sr-only">{t('nav.settings')}</span>}
          </NavLink>
        </nav>
        <div className={styles.sidebarFooter}>
          <Tooltip label={collapsed ? t('nav.expandSidebar') : t('nav.collapseSidebar')}>
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              aria-label={collapsed ? t('nav.expandSidebar') : t('nav.collapseSidebar')}
              onClick={toggleSidebar}
            >
              {collapsed ? <PanelLeftOpen size={16} aria-hidden="true" /> : <PanelLeftClose size={16} aria-hidden="true" />}
            </button>
          </Tooltip>
        </div>
      </aside>

      <div className={styles.main}>
        <header className={styles.topbar}>
          <SearchBox />
          <div className={styles.topbarRight}>
            {agentActivity ? (
              <button type="button" className={styles.agentBanner} onClick={openAgentActivity}>
                <span className="truncate">{agentText()}</span>
                <span className={styles.agentBannerLink}>{t('topbar.agentActivityOpen')}</span>
              </button>
            ) : null}
            {!online ? <span className="badge badge-private">{t('topbar.offline')}</span> : null}
            <button
              type="button"
              className={`${styles.iconTextBtn} ${styles.desktopOnly}`}
              onClick={() => window.dispatchEvent(new Event('app:save'))}
              title={saveStatus === 'error' ? t('saveIndicator.error') : undefined}
            >
              {renderSaveStatus(saveStatus)}
            </button>
            {expiring ? (
              <button
                type="button"
                className={styles.expiring}
                style={{ border: 'none', background: 'transparent' }}
                onClick={() => void extendLock()}
                title={t('topbar.vaultExtend')}
              >
                {t('topbar.vaultExpiring')}
              </button>
            ) : null}
            <Tooltip label={locked ? t('topbar.vaultUnlockNow') : t('topbar.vaultLockNow')}>
              <button
                type="button"
                className={`${styles.iconTextBtn} ${locked ? styles.vaultLocked : styles.vaultUnlocked}`}
                onClick={handleVaultStatusClick}
                aria-label={locked ? t('topbar.vaultLocked') : t('topbar.vaultUnlocked')}
              >
                {locked ? <Lock size={14} aria-hidden="true" /> : <LockOpen size={14} aria-hidden="true" />}
                <span className={styles.topbarBtnLabel}>
                  {locked
                    ? t('topbar.vaultLocked')
                    : autoLockAt !== null
                      ? t('topbar.vaultRemaining', { time: formatCountdown(remaining) })
                      : t('topbar.vaultUnlocked')}
                </span>
              </button>
            </Tooltip>
            <button
              type="button"
              className={`${styles.iconTextBtn} ${styles.mobileSettingsBtn} ${location.pathname.startsWith('/settings') ? styles.aiBtnActive : ''}`}
              aria-label={t('nav.settings')}
              title={t('nav.settings')}
              onClick={() => navigate('/settings/general')}
            >
              <SettingsIcon size={15} aria-hidden="true" />
            </button>
            <Tooltip
              label={
                isVaultRoute
                  ? t('topbar.aiVaultBlocked')
                  : aiSidebarOpen
                    ? t('topbar.aiToggleClose')
                    : t('topbar.aiToggleOpen')
              }
            >
              <button
                type="button"
                className={`${styles.iconTextBtn} ${styles.aiBtn} ${aiSidebarOpen && !isVaultRoute ? styles.aiBtnActive : ''}`}
                disabled={isVaultRoute}
                aria-pressed={aiSidebarOpen && !isVaultRoute}
                aria-label={t('topbar.aiAssistant')}
                onClick={toggleAiSidebar}
              >
                <Sparkles size={14} aria-hidden="true" />
                <span className={styles.topbarAiLabel}>{t('topbar.aiAssistant')}</span>
              </button>
            </Tooltip>
          </div>
        </header>
        <div className={styles.workspaceRow}>
          <main className={styles.content}>
            <Outlet />
          </main>
          {!isVaultRoute ? <AiSidebar /> : null}
        </div>
        <nav className={styles.mobileTabBar} aria-label={t('nav.mainNav')}>
          {NAV_ITEMS.filter((item) => item.to !== '/search' && item.to !== '/trash').map(({ to, labelKey, Icon, end }) => {
            const label = t(labelKey);
            return (
              <NavLink
                key={to}
                to={to}
                end={end}
                className={({ isActive }) =>
                  `${styles.mobileTabItem} ${isActive ? styles.mobileTabItemActive : ''}`
                }
              >
                <Icon size={19} aria-hidden="true" />
                <span>{label}</span>
              </NavLink>
            );
          })}
        </nav>
      </div>
    </div>
  );
}
