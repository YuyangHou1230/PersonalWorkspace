import { Check, Loader2, RotateCcw } from 'lucide-react';
import type { GlobalSaveStatus } from '@/stores/ui';
import { t } from '@/i18n';

export interface SaveIndicatorProps {
  status: GlobalSaveStatus;
  onRetry?: () => void;
  compact?: boolean;
}

export function SaveIndicator({ status, onRetry, compact = false }: SaveIndicatorProps) {
  if (status === 'saving') {
    return (
      <span className={`small muted ${compact ? '' : 'row'}`} role="status" aria-live="polite" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
        <Loader2 size={12} className="spin" aria-hidden="true" />
        {t('saveIndicator.saving')}
      </span>
    );
  }
  if (status === 'error') {
    return (
      <button
        type="button"
        className="btn btn-sm"
        style={{ color: 'var(--danger)', borderColor: 'var(--danger)' }}
        onClick={onRetry}
        title={t('saveIndicator.error')}
      >
        <RotateCcw size={12} aria-hidden="true" />
        {t('saveIndicator.error')}
      </button>
    );
  }
  return (
    <span className="small muted" role="status" aria-live="polite" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
      <Check size={12} color="var(--success)" aria-hidden="true" />
      {t('saveIndicator.saved')}
    </span>
  );
}
