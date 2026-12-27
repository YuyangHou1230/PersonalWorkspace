import { Copy, Eye, EyeOff } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError, errorCode, errorMessage } from '@/api/client';
import { useAppSettings } from '@/hooks/useAppSettings';
import { useSecretLockGuard } from '@/hooks/useSecretLockGuard';
import { useUiStore } from '@/stores/ui';
import { isCopyNoticeDismissed } from '@/features/vault/copyNotice';
import { t } from '@/i18n';

const REVEAL_TIMEOUT_MS = 30_000;

export interface SecretFieldProps {
  credentialId: string;
  field: string;
  label: string;
  hasValue: boolean;
}

/**
 * Displays a saved secret as a mask. Reveal calls credential_reveal_field and keeps
 * the plaintext ONLY in this component's local state; it is cleared on hide, item
 * switch, unmount, window minimize, vault lock, or after 30 seconds.
 * Copy calls credential_copy_field so the frontend never touches the secret value.
 */
export function SecretField({ credentialId, field, label, hasValue }: SecretFieldProps) {
  const [revealed, setRevealed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const timerRef = useRef<number | null>(null);
  const aliveRef = useRef(true);
  const requestKeyRef = useRef(`${credentialId}:${field}`);
  requestKeyRef.current = `${credentialId}:${field}`;
  const addToast = useUiStore((state) => state.addToast);
  const settingsQuery = useAppSettings();

  const hide = useCallback(() => {
    if (timerRef.current) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setRevealed(null);
    setError(null);
  }, []);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      if (timerRef.current) window.clearTimeout(timerRef.current);
    };
  }, []);

  // Switching credential / field re-masks without requesting anything.
  useEffect(() => {
    hide();
  }, [credentialId, field, hide]);

  // vault_locked / vault_status locked=true
  useSecretLockGuard(hide);

  // Window minimize (page hidden) hides immediately.
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') hide();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [hide]);

  const show = async () => {
    if (busy || !hasValue) return;
    const keyAtRequest = requestKeyRef.current;
    setBusy(true);
    setError(null);
    try {
      const result = await api.credentialRevealField({ id: credentialId, field });
      if (!aliveRef.current || requestKeyRef.current !== keyAtRequest) return;
      setRevealed(result.value);
      if (timerRef.current) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => {
        setRevealed(null);
        timerRef.current = null;
      }, REVEAL_TIMEOUT_MS);
    } catch (raw) {
      if (!aliveRef.current) return;
      setRevealed(null);
      setError(t('secretField.revealFailed', { message: errorMessage(raw) }));
      if (errorCode(raw) === 'VAULT_LOCKED') useUiStore.getState().openUnlockDialog();
    } finally {
      if (aliveRef.current) setBusy(false);
    }
  };

  const copy = async () => {
    if (busy || !hasValue) return;
    setBusy(true);
    setError(null);
    try {
      await api.credentialCopyField({ id: credentialId, field });
      const settings = settingsQuery.data;
      const showFullNotice = settings?.copyClearNoticeEnabled !== false && !isCopyNoticeDismissed();
      if (showFullNotice) useUiStore.getState().openCopyNotice();
      else addToast({ kind: 'success', message: t('vault.copyPasswordToast') });
    } catch (raw) {
      const message = errorMessage(raw);
      if (ApiError.from(raw).code === 'VAULT_LOCKED') useUiStore.getState().openUnlockDialog();
      addToast({ kind: 'error', message: t('secretField.copyFailed', { message }), persistent: true });
    } finally {
      if (aliveRef.current) setBusy(false);
    }
  };

  return (
    <div className="stack" style={{ gap: 4 }}>
      <div className="row" style={{ alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span className="field-label">{label}</span>
        {hasValue ? (
          revealed !== null ? (
            <span
              className="mono"
              data-testid="secret-revealed"
              style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all', flex: 1, fontSize: 14 }}
            >
              {Array.from(revealed).map((char, index) => (
                <span key={index} style={{ color: charColor(char) }}>
                  {char}
                </span>
              ))}
            </span>
          ) : (
            <span className="mono" data-testid="secret-masked" style={{ flex: 1, letterSpacing: 1 }}>
              {t('secretInput.masked')}
            </span>
          )
        ) : (
          <span className="small muted" style={{ flex: 1 }}>
            {t('vault.secretFieldNotSet')}
          </span>
        )}
        <div className="row" style={{ gap: 4 }}>
          {hasValue ? (
            revealed !== null ? (
              <button
                type="button"
                className="btn btn-sm"
                aria-label={t('secretField.hideAria', { label })}
                onClick={hide}
                disabled={busy}
              >
                <EyeOff size={13} aria-hidden="true" />
                {t('secretField.hide')}
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-sm"
                aria-label={t('secretField.revealAria', { label })}
                onClick={() => void show()}
                disabled={busy || !hasValue}
              >
                <Eye size={13} aria-hidden="true" />
                {t('secretField.show')}
              </button>
            )
          ) : null}
          <button
            type="button"
            className="btn btn-sm"
            aria-label={t('secretField.copyAria', { label })}
            onClick={() => void copy()}
            disabled={busy || !hasValue}
          >
            <Copy size={13} aria-hidden="true" />
            {t('secretField.copy')}
          </button>
        </div>
      </div>
      {error ? <div className="field-error">{error}</div> : null}
    </div>
  );
}

function charColor(char: string): string | undefined {
  if (/[A-Za-z]/.test(char)) return 'var(--secret-letter)';
  if (/[0-9]/.test(char)) return 'var(--secret-digit)';
  if (/\s/.test(char)) return undefined;
  return 'var(--secret-symbol)';
}
