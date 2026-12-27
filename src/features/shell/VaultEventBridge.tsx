import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ApiError, errorMessage } from '@/api/client';
import {
  onEvent,
  type AgentActivityEvent,
  type AppStatusEvent,
  type BackupStatusEvent,
  type ItemChangedEvent,
  type ShortcutConflictEvent,
  type VaultStatusEvent,
} from '@/api/events';
import { useUiStore } from '@/stores/ui';
import { useVaultStore } from '@/stores/vault';
import { queryKeys } from '@/hooks/queryKeys';
import { t } from '@/i18n';

/**
 * Single place that wires backend events to stores and query invalidation.
 * Also enforces design rule 1.2.6: on lock, remove every ['vault', ...] query.
 */
export function VaultEventBridge() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const lockEpoch = useVaultStore((state) => state.lockEpoch);
  const locked = useVaultStore((state) => state.locked);

  useEffect(() => {
    const unsubs = [
      onEvent<VaultStatusEvent>('vault_status', (payload) => {
        const store = useVaultStore.getState();
        if (payload.locked) store.applyLocked();
        else store.setUnlocked(payload.autoLockAt ?? null);
      }),
      onEvent<VaultStatusEvent>('vault_locked', (payload) => {
        void payload;
        useVaultStore.getState().applyLocked();
      }),
      onEvent<ItemChangedEvent>('item_changed', (payload) => {
        void queryClient.invalidateQueries({ queryKey: queryKeys.itemsRoot(payload.type) });
        if (payload.type === 'note') void queryClient.invalidateQueries({ queryKey: queryKeys.note(payload.id) });
        if (payload.type === 'software') void queryClient.invalidateQueries({ queryKey: queryKeys.software(payload.id) });
        if (payload.type === 'credential') void queryClient.invalidateQueries({ queryKey: ['vault'] });
        const editingSame =
          (payload.type === 'note' && location.pathname === `/notes/${payload.id}`) ||
          (payload.type === 'software' && location.pathname === `/software/${payload.id}`);
        if (editingSame) {
          useUiStore.getState().addToast({ kind: 'info', message: t('events.itemChangedGeneric') });
        }
      }),
      onEvent<AgentActivityEvent>('agent_activity', (payload) => {
        useUiStore.getState().setAgentActivity({
          agentName: payload.agentName,
          tool: payload.tool,
          itemId: payload.itemId ?? null,
          at: Date.now(),
        });
        void queryClient.invalidateQueries({ queryKey: ['items'] });
        void queryClient.invalidateQueries({ queryKey: ['drafts'] });
        void queryClient.invalidateQueries({ queryKey: ['links'] });
        if (!useVaultStore.getState().locked) {
          void queryClient.invalidateQueries({ queryKey: ['vault'] });
        }
      }),
      onEvent<BackupStatusEvent>('backup_status', (payload) => {
        void queryClient.invalidateQueries({ queryKey: queryKeys.backups });
        if (payload.state === 'failed') {
          useUiStore.getState().addToast({
            kind: 'error',
            persistent: true,
            message: t('events.backupFailed', { message: payload.error ?? '' }),
          });
        }
      }),
      onEvent<ShortcutConflictEvent>('shortcut_conflict', (payload) => {
        useUiStore.getState().addToast({
          kind: 'error',
          persistent: true,
          message: t('events.shortcutConflict', { keys: payload.accelerator }),
          actionLabel: t('capture.shortcutConflictAction'),
          onAction: () => navigate('/settings/general'),
        });
      }),
      onEvent<AppStatusEvent>('app_status', (payload) => {
        useUiStore.getState().setOnline(payload.online);
      }),
    ];
    return () => {
      for (const unsub of unsubs) unsub();
    };
  }, [queryClient, navigate, location.pathname]);

  // Lock transition: drop vault queries, cached search results that might contain
  // vault hits, and refetch locked-shape data (drafts, links, trash).
  useEffect(() => {
    if (lockEpoch <= 0) return;
    queryClient.removeQueries({ queryKey: ['vault'] });
    queryClient.removeQueries({ queryKey: ['search'] });
    queryClient.removeQueries({ queryKey: ['links'] });
    queryClient.removeQueries({ queryKey: ['trash'] });
    queryClient.removeQueries({ queryKey: ['drafts', 'credential'] });
    void queryClient.invalidateQueries({ queryKey: ['drafts', 'software'] });
    void queryClient.invalidateQueries({ queryKey: ['tags'] });
    useUiStore.getState().addToast({ kind: 'info', message: t('errors.lockedVaultNotice') });
  }, [lockEpoch, queryClient]);

  // Unlock transition: refresh data that has a locked shape (drafts, links, trash, search).
  useEffect(() => {
    if (locked) return;
    void queryClient.invalidateQueries({ queryKey: ['drafts'] });
    void queryClient.invalidateQueries({ queryKey: ['links'] });
    void queryClient.invalidateQueries({ queryKey: ['trash'] });
    void queryClient.invalidateQueries({ queryKey: ['tags'] });
    void queryClient.invalidateQueries({ queryKey: ['search'] });
  }, [locked, queryClient]);

  return null;
}

export function errorText(error: unknown): string {
  return errorMessage(ApiError.from(error));
}
