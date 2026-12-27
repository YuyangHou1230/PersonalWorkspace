import { listen } from '@tauri-apps/api/event';
import { errorMessage } from './errors';

export type AppEventName =
  | 'vault_status'
  | 'vault_locked'
  | 'vault_unlocked'
  | 'inbox_changed'
  | 'audit_changed'
  | 'agent_activity'
  | 'item_changed'
  | 'backup_status'
  | 'shortcut_conflict'
  | 'shortcut_triggered'
  | 'app_status';

export interface VaultStatusEvent {
  locked: boolean;
  autoLockAt?: string | null;
}

/** Raw backend payload for `vault_locked` (contract §7). */
export interface VaultLockedEvent {
  reason: string;
  lockedAt: string;
}

export interface VaultUnlockedEvent {
  unlockedAt: string;
}

export interface InboxChangedEvent {
  kind: 'software_draft' | 'credential_draft';
}

export interface AuditChangedEvent {
  source: 'mcp' | 'ai';
}

export interface ShortcutTriggeredEvent {
  accelerator: string;
}

export interface AgentActivityEvent {
  agentName: string;
  tool: string;
  itemId?: string | null;
  resultClass: string;
}

export interface ItemChangedEvent {
  id: string;
  type: 'note' | 'software' | 'credential';
}

export interface BackupStatusEvent {
  state: 'idle' | 'running' | 'success' | 'failed';
  lastSuccessAt?: string | null;
  error?: string | null;
}

export interface ShortcutConflictEvent {
  accelerator: string;
}

export interface AppStatusEvent {
  online: boolean;
}

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export function isCapacitorRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  return Boolean(cap?.isNativePlatform?.());
}

type Handler = (payload: any) => void;
const handlers = new Map<AppEventName, Set<Handler>>();

/**
 * Normalizes backend payloads to the event shapes consumed by the UI bridge:
 * - `vault_locked` carries `{reason, lockedAt}` in the contract; the bridge only needs the lock signal.
 * - `backup_status.error` is a contract error code; localize it for the UI toast.
 */
function normalizePayload(event: AppEventName, payload: unknown): unknown {
  if (event === 'vault_locked') {
    return { locked: true, autoLockAt: null };
  }
  if (event === 'backup_status' && payload && typeof payload === 'object') {
    const data = payload as { error?: unknown };
    if (typeof data.error === 'string' && /^[A-Z][A-Z0-9_]+$/.test(data.error)) {
      return {
        ...(payload as Record<string, unknown>),
        error: errorMessage({ code: data.error, message: data.error, retryable: false }),
      };
    }
  }
  return payload;
}

/**
 * Subscribe to a backend event. In Tauri the subscription goes through the
 * Tauri event API; in browser/mock mode it receives events emitted by mockClient
 * (or tests) through `emitMockEvent`.
 */
export function onEvent<T>(event: AppEventName, handler: (payload: T) => void): () => void {
  let set = handlers.get(event);
  if (!set) {
    set = new Set<Handler>();
    handlers.set(event, set);
  }
  const wrapped: Handler = (payload) => handler(normalizePayload(event, payload) as T);
  set.add(wrapped);

  let disposed = false;
  let unlisten: (() => void) | null = null;

  if (isTauriRuntime()) {
    void listen(event, (e) => {
      wrapped(e.payload);
    })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {
        // Event bridge unavailable (e.g. permission issue); UI keeps working without it.
      });
  }

  return () => {
    disposed = true;
    set?.delete(wrapped);
    if (unlisten) unlisten();
  };
}

/** Used by mockClient (and tests) to simulate backend events while in browser mode. */
export function emitMockEvent<T>(event: AppEventName, payload: T): void {
  const set = handlers.get(event);
  if (!set) return;
  for (const handler of Array.from(set)) {
    handler(payload);
  }
}
