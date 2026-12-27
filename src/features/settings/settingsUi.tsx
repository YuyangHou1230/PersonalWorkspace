import * as Switch from '@radix-ui/react-switch';
import type { ReactNode } from 'react';
import { ErrorState } from '@/components/ErrorState';
import { t } from '@/i18n';

export function SettingRow({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div
      className="card card-pad row"
      style={{ justifyContent: 'space-between', alignItems: 'flex-start', gap: 16 }}
    >
      <div style={{ minWidth: 0 }}>
        <div className="strong">{label}</div>
        {hint ? (
          <div className="small muted" style={{ marginTop: 2 }}>
            {hint}
          </div>
        ) : null}
      </div>
      <div style={{ flex: 'none' }}>{children}</div>
    </div>
  );
}

export function SettingSwitch({
  checked,
  onChange,
  ariaLabel,
  disabled,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  ariaLabel: string;
  disabled?: boolean;
}) {
  return (
    <Switch.Root
      className="switch"
      checked={checked}
      onCheckedChange={onChange}
      aria-label={ariaLabel}
      disabled={disabled}
    >
      <Switch.Thumb className="switch-thumb" />
    </Switch.Root>
  );
}

export function SectionError({
  error,
  onRetry,
  title,
}: {
  error: unknown;
  onRetry?: () => void;
  title?: string;
}) {
  return <ErrorState error={error} onRetry={onRetry} title={title ?? t('settings.loadError')} />;
}
