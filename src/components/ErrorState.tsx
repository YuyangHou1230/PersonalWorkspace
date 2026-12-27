import { AlertCircle, RotateCcw } from 'lucide-react';
import { ApiError, errorMessage } from '@/api/errors';
import { t } from '@/i18n';

export interface ErrorStateProps {
  error: unknown;
  onRetry?: () => void;
  title?: string;
}

export function ErrorState({ error, onRetry, title }: ErrorStateProps) {
  const apiError = ApiError.from(error);
  const canRetry = apiError.retryable && onRetry;
  return (
    <div
      role="alert"
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: '6px',
        padding: '24px 16px',
        textAlign: 'center',
        color: 'var(--text-muted)',
      }}
    >
      <AlertCircle size={22} color="var(--danger)" aria-hidden="true" />
      <div style={{ fontWeight: 600, color: 'var(--text)' }}>{title ?? t('common.error')}</div>
      <div style={{ fontSize: 13 }}>{errorMessage(error)}</div>
      {canRetry ? (
        <button type="button" className="btn btn-sm" onClick={onRetry} style={{ marginTop: 4 }}>
          <RotateCcw size={13} aria-hidden="true" />
          {t('empty.retry')}
        </button>
      ) : null}
      <div className="small faint">{t('empty.errorCode', { code: apiError.code })}</div>
    </div>
  );
}
