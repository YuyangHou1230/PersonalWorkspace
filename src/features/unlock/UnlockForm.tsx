import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { api, errorCode, errorMessage, isMockApi } from '@/api/client';
import { useSecretLockGuard } from '@/hooks/useSecretLockGuard';
import { useVaultStore } from '@/stores/vault';
import { t } from '@/i18n';

export interface UnlockFormProps {
  autoFocus?: boolean;
  onSuccess?: () => void;
  showCancel?: boolean;
  onCancel?: () => void;
  inputId?: string;
}

/** Inline master-password unlock form, shared by UnlockDialog and the locked vault view. */
export function UnlockForm({ autoFocus = true, onSuccess, showCancel = false, onCancel, inputId }: UnlockFormProps) {
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [failCount, setFailCount] = useState(0);
  const [cooldownEnd, setCooldownEnd] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [shaking, setShaking] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const generatedId = useId();
  const fieldId = inputId ?? generatedId;
  const queryClient = useQueryClient();
  const setUnlocked = useVaultStore((state) => state.setUnlocked);
  const setRetryAfterMs = useVaultStore((state) => state.setRetryAfterMs);

  useSecretLockGuard(() => {
    setPassword('');
    setSubmitting(false);
  });

  useEffect(() => {
    if (autoFocus) inputRef.current?.focus();
  }, [autoFocus]);

  useEffect(() => {
    if (cooldownEnd === null) return;
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [cooldownEnd]);

  useEffect(() => {
    if (cooldownEnd !== null && now >= cooldownEnd) {
      setCooldownEnd(null);
      setRetryAfterMs(0);
      setError(null);
    }
  }, [cooldownEnd, now, setRetryAfterMs]);

  const cooldownRemaining = cooldownEnd !== null ? Math.max(0, cooldownEnd - now) : 0;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting || cooldownRemaining > 0) return;
    if (!password) {
      setError(t('unlock.incorrect'));
      inputRef.current?.focus();
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const status = await api.vaultUnlock({ masterPassword: password });
      setPassword('');
      setFailCount(0);
      setUnlocked(status.autoLockAt ?? null);
      await queryClient.invalidateQueries({ queryKey: ['vault'] });
      onSuccess?.();
    } catch (raw) {
      setPassword('');
      const code = errorCode(raw);
      if (code === 'UNLOCK_FAILED') {
        setFailCount((count) => count + 1);
        setError(t('unlock.incorrect'));
        setShaking(true);
        window.setTimeout(() => setShaking(false), 420);
      } else if (code === 'RATE_LIMITED') {
        let retryAfterMs = 30_000;
        try {
          const status = await api.vaultStatus();
          if (status.retryAfterMs && status.retryAfterMs > 0) retryAfterMs = status.retryAfterMs;
        } catch {
          // keep the default 30s cooldown
        }
        setCooldownEnd(Date.now() + retryAfterMs);
        setNow(Date.now());
        setRetryAfterMs(retryAfterMs);
        setError(t('unlock.cooldown', { seconds: Math.ceil(retryAfterMs / 1000) }));
      } else {
        setError(errorMessage(raw));
      }
      window.setTimeout(() => inputRef.current?.focus(), 0);
    } finally {
      setSubmitting(false);
    }
  };

  const shownError =
    cooldownRemaining > 0 ? t('unlock.cooldown', { seconds: Math.ceil(cooldownRemaining / 1000) }) : error;

  return (
    <form onSubmit={submit} className="stack" style={{ gap: 8 }} noValidate>
      <label className="field-label" htmlFor={fieldId}>
        {t('unlock.masterPassword')}
      </label>
      <div className={shaking ? 'shake' : undefined}>
        <input
          ref={inputRef}
          id={fieldId}
          className="input"
          type="password"
          autoComplete="current-password"
          spellCheck={false}
          autoCorrect="off"
          autoCapitalize="off"
          value={password}
          placeholder={t('unlock.masterPasswordPlaceholder')}
          aria-label={t('unlock.masterPassword')}
          aria-invalid={Boolean(shownError)}
          onChange={(event) => setPassword(event.target.value)}
        />
      </div>
      {shownError ? (
        <div className="field-error" role="alert">
          {shownError}
          {failCount >= 3 && cooldownRemaining === 0 ? (
            <span className="small faint"> · {t('unlock.failedTimes', { count: failCount })}</span>
          ) : null}
        </div>
      ) : null}
      {isMockApi ? (
        <div className="small faint">{t('unlock.testHint')}</div>
      ) : null}
      <div className="row" style={{ justifyContent: 'flex-end', marginTop: 4 }}>
        {showCancel ? (
          <button type="button" className="btn" onClick={onCancel}>
            {t('unlock.cancel')}
          </button>
        ) : null}
        <button type="submit" className="btn btn-primary" disabled={submitting || cooldownRemaining > 0}>
          {submitting ? t('unlock.submitting') : t('unlock.submit')}
        </button>
      </div>
    </form>
  );
}
