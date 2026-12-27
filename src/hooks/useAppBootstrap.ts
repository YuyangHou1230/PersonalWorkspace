import { useEffect } from 'react';
import { api } from '@/api/client';
import { setLanguage, t } from '@/i18n';
import { useUiStore } from '@/stores/ui';
import { useVaultStore } from '@/stores/vault';
import { applyTheme } from '@/utils/theme';

/** Loads initial settings / app status / vault status once at startup. */
export function useAppBootstrap(): void {
  useEffect(() => {
    document.title = t('app.title');
    let cancelled = false;
    (async () => {
      try {
        const settings = await api.settingsGet();
        if (cancelled) return;
        applyTheme(settings.theme);
        setLanguage(settings.language);
      } catch {
        // default theme stays as-is
      }
      try {
        const status = await api.appStatus();
        if (cancelled) return;
        useUiStore.getState().setOnline(status.online);
      } catch {
        // keep optimistic online state
      }
      try {
        const vaultStatus = await api.vaultStatus();
        if (cancelled) return;
        useVaultStore.getState().setStatus(vaultStatus);
      } catch {
        // vault stays locked by default
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);
}
