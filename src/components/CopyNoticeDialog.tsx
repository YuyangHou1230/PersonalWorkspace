import { useEffect, useState } from 'react';
import { Dialog } from './Dialog';
import { useUiStore } from '@/stores/ui';
import { t } from '@/i18n';
import { dismissCopyNotice } from '@/features/vault/copyNotice';

/** First-time full clipboard notice for copied passwords (design 8.4 / REQ-VAULT-08). */
export function CopyNoticeDialog() {
  const open = useUiStore((state) => state.copyNoticeOpen);
  const close = useUiStore((state) => state.closeCopyNotice);
  const [dontShowAgain, setDontShowAgain] = useState(false);

  useEffect(() => {
    if (open) setDontShowAgain(false);
  }, [open]);

  const handleClose = () => {
    if (dontShowAgain) dismissCopyNotice();
    close();
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) handleClose();
      }}
      title={t('vault.copyNoticeTitle')}
      footer={
        <button type="button" className="btn btn-primary" onClick={handleClose}>
          {t('vault.copyNoticeOk')}
        </button>
      }
    >
      <div className="dialog-body stack">
        <div>{t('vault.copyPasswordFullNotice')}</div>
        <label className="checkbox-row">
          <input type="checkbox" checked={dontShowAgain} onChange={(e) => setDontShowAgain(e.target.checked)} />
          <span>{t('vault.copyNoticeDontShow')}</span>
        </label>
      </div>
    </Dialog>
  );
}
