import { useNavigate } from 'react-router-dom';
import { t } from '@/i18n';
import { useVaultStore } from '@/stores/vault';
import { UnlockForm } from './UnlockForm';

/** Direct /unlock route (design 2.2). Normally unlocking is done inline or via dialog. */
export function UnlockPage() {
  const navigate = useNavigate();
  const locked = useVaultStore((state) => state.locked);

  return (
    <div style={{ height: '100vh', overflow: 'auto', display: 'flex', padding: 28, background: 'var(--ambient-glow), var(--bg)' }}>
      <div className="card" style={{ width: 'min(420px, 100%)', padding: '30px 28px', margin: 'auto', borderRadius: 'var(--radius-dialog)', boxShadow: 'var(--shadow-md)', borderColor: 'var(--border-strong)' }}>
        <h1 className="page-title" style={{ marginBottom: 10 }}>
          {t('unlock.title')}
        </h1>
        {locked ? (
          <UnlockForm autoFocus showCancel onCancel={() => navigate('/')} onSuccess={() => navigate('/')} />
        ) : (
          <div className="stack" style={{ gap: 10 }}>
            <div className="small muted">{t('topbar.vaultUnlocked')}</div>
            <button type="button" className="btn btn-primary" onClick={() => navigate('/')}>
              {t('common.back')}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
