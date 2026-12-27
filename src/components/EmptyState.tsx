import type { ReactNode } from 'react';

export interface EmptyStateProps {
  icon?: ReactNode;
  title: string;
  description?: string;
  actionLabel?: string;
  onAction?: () => void;
}

export function EmptyState({ icon, title, description, actionLabel, onAction }: EmptyStateProps) {
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: '8px',
        padding: '32px 20px',
        textAlign: 'center',
        color: 'var(--text-muted)',
      }}
    >
      {icon ? <div style={{ color: 'var(--text-faint)' }}>{icon}</div> : null}
      <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text)' }}>{title}</div>
      {description ? <div style={{ fontSize: 12, maxWidth: 360 }}>{description}</div> : null}
      {actionLabel && onAction ? (
        <button type="button" className="btn btn-primary" style={{ marginTop: 8 }} onClick={onAction}>
          {actionLabel}
        </button>
      ) : null}
    </div>
  );
}
