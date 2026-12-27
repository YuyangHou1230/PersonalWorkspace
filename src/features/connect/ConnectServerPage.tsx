import { useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Layers, Loader2, Server, Wifi } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  checkServerHealth,
  getSavedServerUrl,
  getServerToken,
  setServerToken,
  setServerUrl,
} from '@/api/client';
import { SecretInput } from '@/components/SecretInput';
import { queryKeys } from '@/hooks/queryKeys';
import { t } from '@/i18n';

export function ConnectServerPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const existingUrl = getSavedServerUrl();

  const [urlInput, setUrlInput] = useState(() => existingUrl || '');
  const [tokenInput, setTokenInput] = useState(() => getServerToken());
  const [testing, setTesting] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);

  const normalizedInput = urlInput.trim().replace(/\/+$/, '');

  const runHealthCheck = async () => {
    if (!normalizedInput) {
      setStatus({ ok: false, text: t('connectServer.urlRequired') });
      return false;
    }
    setTesting(true);
    setStatus(null);
    const res = await checkServerHealth(normalizedInput, tokenInput);
    setTesting(false);
    if (res.ok) {
      setStatus({
        ok: true,
        text: t('settings.general.serverTestOk', {
          version: res.version || 'v0.2',
          latency: res.latencyMs,
        }),
      });
      return true;
    }
    setStatus({
      ok: false,
      text: t('settings.general.serverTestFailed', { error: res.error || t('common.unknown') }),
    });
    return false;
  };

  const handleConnect = async () => {
    if (connecting) return;
    setConnecting(true);
    const ok = await runHealthCheck();
    if (!ok) {
      setConnecting(false);
      return;
    }
    setServerUrl(normalizedInput);
    setServerToken(tokenInput);
    await queryClient.invalidateQueries({ queryKey: queryKeys.appStatus });
    setConnecting(false);
    navigate('/', { replace: true });
  };

  return (
    <div
      style={{
        minHeight: '100dvh',
        display: 'flex',
        padding: 'calc(24px + env(safe-area-inset-top)) 16px calc(24px + env(safe-area-inset-bottom))',
        background: 'var(--ambient-glow), var(--bg)',
        overflow: 'auto',
      }}
    >
      <div
        className="card"
        style={{
          width: 'min(480px, 100%)',
          padding: '28px 24px',
          margin: 'auto',
          borderRadius: 'var(--radius-dialog)',
          boxShadow: 'var(--shadow-md)',
          borderColor: 'var(--border-strong)',
        }}
      >
        <div className="stack" style={{ gap: 16 }}>
          <div className="stack" style={{ gap: 10, alignItems: 'center', textAlign: 'center' }}>
            <div
              style={{
                width: 56,
                height: 56,
                borderRadius: 16,
                background: 'linear-gradient(135deg, var(--color-primary), #6366f1)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: '#ffffff',
                boxShadow: '0 8px 20px rgba(59, 99, 246, 0.28)',
              }}
            >
              <Layers size={28} aria-hidden="true" />
            </div>
            <h1 className="page-title" style={{ margin: 0 }}>
              {t('connectServer.title')}
            </h1>
            <div className="small muted" style={{ lineHeight: 1.55 }}>
              {t('connectServer.subtitle')}
            </div>
          </div>

          <div className="field">
            <label className="field-label" htmlFor="connect-server-url">
              {t('settings.general.serverUrl')}
            </label>
            <input
              id="connect-server-url"
              type="url"
              className="input"
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              placeholder={t('connectServer.urlPlaceholder')}
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
            />
            <div className="small faint">{t('connectServer.urlHint')}</div>
          </div>

          <div className="field">
            <label className="field-label" htmlFor="connect-server-token">
              {t('settings.general.serverToken')}
            </label>
            <SecretInput
              id="connect-server-token"
              value={tokenInput}
              onChange={setTokenInput}
              placeholder={t('settings.general.serverTokenPlaceholder')}
              ariaLabel={t('settings.general.serverToken')}
            />
          </div>

          {status ? (
            <div className={status.ok ? 'banner banner-success' : 'banner banner-danger'} role="status">
              {status.ok ? (
                <CheckCircle2 size={15} aria-hidden="true" style={{ flex: 'none' }} />
              ) : (
                <Server size={15} aria-hidden="true" style={{ flex: 'none' }} />
              )}
              <span>{status.text}</span>
            </div>
          ) : null}

          <div className="row" style={{ gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
            {existingUrl ? (
              <button type="button" className="btn" onClick={() => navigate('/', { replace: true })}>
                {t('common.back')}
              </button>
            ) : null}
            <button
              type="button"
              className="btn"
              disabled={testing || connecting || !normalizedInput}
              onClick={() => void runHealthCheck()}
            >
              {testing ? <Loader2 size={14} className="spin" aria-hidden="true" /> : <Wifi size={14} aria-hidden="true" />}
              {testing ? t('settings.general.serverTesting') : t('settings.general.serverTest')}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={testing || connecting || !normalizedInput}
              onClick={() => void handleConnect()}
            >
              {connecting ? <Loader2 size={14} className="spin" aria-hidden="true" /> : null}
              {connecting ? t('connectServer.connecting') : t('connectServer.connectBtn')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
