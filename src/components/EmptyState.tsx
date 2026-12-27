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
        gap: '10px',
        padding: '40px 24px',
        textAlign: 'center',
        color: 'var(--text-muted)',
      }}
    >
      {icon ? <div className="state-icon-box">{icon}</div> : null}
      <div style={{ fontSize: 14.5, fontWeight: 650, letterSpacing: '-0.01em', color: 'var(--text)' }}>{title}</div>
      {description ? <div style={{ fontSize: 12.5, maxWidth: 380, lineHeight: 1.6 }}>{description}</div> : null}
      {actionLabel && onAction ? (
        <button type="button" className="btn btn-primary" style={{ marginTop: 6 }} onClick={onAction}>
          {actionLabel}
        </button>
      ) : null}
    </div>
  );
}
