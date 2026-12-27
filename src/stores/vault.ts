import { create } from 'zustand';

function toEpoch(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return value;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

interface VaultState {
  /** Only lock status and timing live here. Never any secret value. */
  locked: boolean;
  autoLockAt: number | null;
  retryAfterMs: number;
  /** Increments on every lock transition (including vault_locked events). */
  lockEpoch: number;
  statusLoaded: boolean;

  setStatus(status: { locked: boolean; autoLockAt?: string | number | null; retryAfterMs?: number }): void;
  setUnlocked(autoLockAt?: string | number | null): void;
  applyLocked(): void;
  setAutoLockAt(autoLockAt: string | number | null): void;
  setRetryAfterMs(ms: number): void;
}

export const useVaultStore = create<VaultState>()((set, get) => ({
  locked: true,
  autoLockAt: null,
  retryAfterMs: 0,
  lockEpoch: 0,
  statusLoaded: false,

  setStatus: (status) => {
    const prev = get();
    const nextLocked = status.locked;
    const becameLocked = prev.statusLoaded && !prev.locked && nextLocked;
    set({
      locked: nextLocked,
      autoLockAt: nextLocked ? null : toEpoch(status.autoLockAt),
      retryAfterMs: status.retryAfterMs ?? 0,
      lockEpoch: becameLocked ? prev.lockEpoch + 1 : prev.lockEpoch,
      statusLoaded: true,
    });
  },
  setUnlocked: (autoLockAt) => {
    set({ locked: false, autoLockAt: toEpoch(autoLockAt), retryAfterMs: 0, statusLoaded: true });
  },
  applyLocked: () => {
    const prev = get();
    const becameLocked = prev.statusLoaded && !prev.locked;
    set({
      locked: true,
      autoLockAt: null,
      lockEpoch: becameLocked ? prev.lockEpoch + 1 : prev.lockEpoch,
      statusLoaded: true,
    });
  },
  setAutoLockAt: (autoLockAt) => set({ autoLockAt: toEpoch(autoLockAt) }),
  setRetryAfterMs: (ms) => set({ retryAfterMs: ms }),
}));
