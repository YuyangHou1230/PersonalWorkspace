import { CheckCircle2, Info, X, XCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useUiStore, type ToastItem } from '@/stores/ui';
import { t } from '@/i18n';

function ToastView({ toast }: { toast: ToastItem }) {
  const dismiss = useUiStore((state) => state.dismissToast);
  const [paused] = useState(false);

  useEffect(() => {
    if (toast.persistent || toast.kind === 'error' || paused) return;
    const timer = window.setTimeout(() => dismiss(toast.id), 3000);
    return () => window.clearTimeout(timer);
  }, [toast.id, toast.kind, toast.persistent, paused, dismiss]);

  const icon =
    toast.kind === 'success' ? (
      <CheckCircle2 size={16} color="var(--success)" aria-hidden="true" />
    ) : toast.kind === 'error' ? (
      <XCircle size={16} color="var(--danger)" aria-hidden="true" />
    ) : (
      <Info size={16} color="var(--primary)" aria-hidden="true" />
    );

  return (
    <div className={`toast toast-${toast.kind}`} role={toast.kind === 'error' ? 'alert' : 'status'}>
      <span style={{ marginTop: 2 }}>{icon}</span>
      <div style={{ flex: 1, lineHeight: 1.5 }}>{toast.message}</div>
      {toast.actionLabel && toast.onAction ? (
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => {
            toast.onAction?.();
            dismiss(toast.id);
          }}
        >
          {toast.actionLabel}
        </button>
      ) : null}
      {toast.kind === 'error' ? (
        <button
          type="button"
          className="btn btn-ghost btn-sm btn-icon"
          aria-label={t('common.close')}
          onClick={() => dismiss(toast.id)}
        >
          <X size={14} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}

export function ToastRegion() {
  const toasts = useUiStore((state) => state.toasts);
  const aiSidebarOpen = useUiStore((state) => state.aiSidebarOpen);
  if (toasts.length === 0) return null;
  return (
    <div
      className="toast-region"
      aria-live="polite"
      style={aiSidebarOpen ? { right: 422 } : undefined}
    >
      {toasts.map((toast) => (
        <ToastView key={toast.id} toast={toast} />
      ))}
    </div>
  );
}
