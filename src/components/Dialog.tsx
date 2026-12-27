import * as RadixDialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import type { ReactNode } from 'react';
import { t } from '@/i18n';

export interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  size?: 'sm' | 'wide' | 'xl';
}

export function Dialog({ open, onOpenChange, title, children, footer, size = 'sm' }: DialogProps) {
  const sizeClass = size === 'wide' ? 'dialog-content-wide' : size === 'xl' ? 'dialog-content-xl' : '';
  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="dialog-overlay" />
        <RadixDialog.Content className={`dialog-content ${sizeClass}`} aria-describedby={undefined}>
          <div className="row" style={{ alignItems: 'flex-start' }}>
            <RadixDialog.Title className="dialog-title" style={{ flex: 1 }}>
              {title}
            </RadixDialog.Title>
            <RadixDialog.Close asChild>
              <button type="button" className="btn btn-ghost btn-sm btn-icon" aria-label={t('common.close')}>
                <X size={16} />
              </button>
            </RadixDialog.Close>
          </div>
          <div>{children}</div>
          {footer ? <div className="dialog-footer">{footer}</div> : null}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}
