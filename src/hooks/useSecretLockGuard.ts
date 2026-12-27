import { useEffect, useRef } from 'react';
import { useVaultStore } from '@/stores/vault';

/**
 * Runs `onLock` whenever the vault transitions to locked (vault_locked / vault_status
 * locked=true). Secret forms use it to clear their local state immediately.
 */
export function useSecretLockGuard(onLock: () => void): void {
  const lockEpoch = useVaultStore((state) => state.lockEpoch);
  const previous = useRef(lockEpoch);
  const callback = useRef(onLock);
  callback.current = onLock;

  useEffect(() => {
    if (lockEpoch !== previous.current) {
      previous.current = lockEpoch;
      callback.current();
    }
  }, [lockEpoch]);
}
