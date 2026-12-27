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
        gap: '8px',
        padding: '28px 20px',
        textAlign: 'center',
        color: 'var(--text-muted)',
      }}
    >
      <div className="state-icon-box state-icon-box-danger">
        <AlertCircle size={22} aria-hidden="true" />
      </div>
      <div style={{ fontSize: 14, fontWeight: 650, color: 'var(--text)' }}>{title ?? t('common.error')}</div>
      <div style={{ fontSize: 13, maxWidth: 420 }}>{errorMessage(error)}</div>
      {canRetry ? (
        <button type="button" className="btn btn-sm" onClick={onRetry} style={{ marginTop: 4 }}>
          <RotateCcw size={13} aria-hidden="true" />
          {t('empty.retry')}
        </button>
      ) : null}
      <div className="small faint mono">{t('empty.errorCode', { code: apiError.code })}</div>
    </div>
  );
}
