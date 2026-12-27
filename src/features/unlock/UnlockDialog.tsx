import { Dialog } from '@/components/Dialog';
import { useUiStore } from '@/stores/ui';
import { t } from '@/i18n';
import { UnlockForm } from './UnlockForm';

/** Global master-password dialog (design 4.3). Rendered once in App. */
export function GlobalUnlockDialog() {
  const open = useUiStore((state) => state.unlockDialogOpen);
  const message = useUiStore((state) => state.unlockDialogMessage);
  const close = useUiStore((state) => state.closeUnlockDialog);

  return (
    <Dialog open={open} onOpenChange={(next) => (!next ? close() : undefined)} title={t('unlock.title')}>
      <div className="stack" style={{ marginTop: 4 }}>
        <div className="dialog-body">{message ?? t('unlock.description')}</div>
        <UnlockForm autoFocus showCancel onCancel={close} onSuccess={close} />
      </div>
    </Dialog>
  );
}
