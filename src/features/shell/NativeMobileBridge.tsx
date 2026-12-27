import { App as CapacitorApp } from '@capacitor/app';
import { StatusBar, Style } from '@capacitor/status-bar';
import { useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { isCapacitorRuntime } from '@/api/events';
import { useUiStore } from '@/stores/ui';

/**
 * Integrates native Android/iOS Capacitor lifecycle events:
 * - Hardware Back button closes AI drawer first, then pops route history, then minimizes app.
 * - Keeps mobile status bar styled consistently with the app theme.
 */
export function NativeMobileBridge() {
  const navigate = useNavigate();
  const location = useLocation();

  useEffect(() => {
    if (!isCapacitorRuntime()) return;

    const prefersDark =
      document.documentElement.getAttribute('data-theme') === 'dark' ||
      (document.documentElement.getAttribute('data-theme') === 'system' &&
        window.matchMedia('(prefers-color-scheme: dark)').matches);
    void StatusBar.setStyle({ style: prefersDark ? Style.Dark : Style.Light }).catch(() => {
      // Ignore if status bar plugin is unavailable
    });
  }, []);

  useEffect(() => {
    if (!isCapacitorRuntime()) return;
    let removed = false;
    let handle: { remove: () => Promise<void> } | null = null;

    void CapacitorApp.addListener('backButton', ({ canGoBack }) => {
      const ui = useUiStore.getState();
      if (ui.aiSidebarOpen) {
        ui.setAiSidebarOpen(false);
        return;
      }
      if (canGoBack && location.pathname !== '/') {
        navigate(-1);
        return;
      }
      void CapacitorApp.minimizeApp();
    }).then((listener) => {
      if (removed) void listener.remove();
      else handle = listener;
    });

    return () => {
      removed = true;
      if (handle) void handle.remove();
    };
  }, [location.pathname, navigate]);

  return null;
}
