import { useQueryClient } from '@tanstack/react-query';
import { zxcvbn, zxcvbnOptions } from '@zxcvbn-ts/core';
import * as zxcvbnCommon from '@zxcvbn-ts/language-common';
import { FolderOpen, KeyRound, Lock, ShieldCheck, Sparkles } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, errorMessage, type AppStatus } from '@/api/client';
import { queryKeys } from '@/hooks/queryKeys';
import { SecretInput } from '@/components/SecretInput';
import { t } from '@/i18n';
import { useUiStore } from '@/stores/ui';

zxcvbnOptions.setOptions({
  dictionary: zxcvbnCommon.dictionary,
  graphs: zxcvbnCommon.adjacencyGraphs,
});

export function OnboardingPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const addToast = useUiStore((state) => state.addToast);
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [password, setPassword] = useState('');
  const [passwordAgain, setPasswordAgain] = useState('');
  const [riskConfirm, setRiskConfirm] = useState(false);
  const [savedOffline, setSavedOffline] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [backupDir, setBackupDir] = useState<string | null>(null);

  const score = useMemo(() => {
    if (!password) return 0;
    try {
      return zxcvbn(password).score;
    } catch {
      return password.length >= 16 ? 3 : 2;
    }
  }, [password]);

  const longEnough = password.length >= 6;
  const matches = password.length > 0 && password === passwordAgain;
  const weak = longEnough && score < 2;
  const canContinue = longEnough && matches && savedOffline && (!weak || riskConfirm);

  const submitWorkspace = async () => {
    if (!canContinue || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await api.workspaceCreate({ masterPassword: password, backupDir: backupDir ?? undefined });
      queryClient.setQueryData<AppStatus>(queryKeys.appStatus, (prev) =>
        prev ? { ...prev, workspaceExists: true } : prev,
      );
      void queryClient.invalidateQueries({ queryKey: queryKeys.appStatus });
      // Rule 1.2.1: clear the secret inputs' local state immediately after submit.
      setPassword('');
      setPasswordAgain('');
      setRiskConfirm(false);
      setSavedOffline(false);
      setStep(3);
    } catch (raw) {
      setError(t('onboarding.error', { message: errorMessage(raw) }));
    } finally {
      setSubmitting(false);
    }
  };

  const chooseBackupDir = async () => {
    try {
      const picked = await api.pickDir();
      if (picked) setBackupDir(picked.path);
    } catch (raw) {
      addToast({ kind: 'error', message: errorMessage(raw), persistent: true });
    }
  };

  const finish = async () => {
    if (backupDir) {
      try {
        await api.settingsSet({ patch: { backupDir } });
      } catch (raw) {
        addToast({ kind: 'error', message: errorMessage(raw), persistent: true });
        return;
      }
    }
    await queryClient.invalidateQueries({ queryKey: queryKeys.appStatus });
    navigate('/', { replace: true });
  };

  const strengthLabel = t(`onboarding.strength.${score}`);
  const strengthColor =
    score >= 3 ? 'var(--success)' : score === 2 ? 'var(--warning)' : 'var(--danger)';

  return (
    <div style={{ height: '100vh', overflow: 'auto', display: 'flex', padding: 28, background: 'var(--ambient-glow), var(--bg)' }}>
      <div className="card" style={{ width: 'min(560px, 100%)', padding: '34px 36px', margin: 'auto', borderRadius: 'var(--radius-dialog)', boxShadow: 'var(--shadow-md)', borderColor: 'var(--border-strong)' }}>
        <div className="row" style={{ justifyContent: 'center', gap: 6, marginBottom: 22 }} aria-hidden="true">
          {[1, 2, 3].map((idx) => (
            <span
              key={idx}
              style={{
                height: 4,
                width: step === idx ? 28 : 12,
                borderRadius: 999,
                background: step >= idx ? 'var(--primary)' : 'var(--surface-3)',
                transition: 'width var(--transition-base), background var(--transition-base)',
              }}
            />
          ))}
        </div>
        {step === 1 ? (
          <div className="stack" style={{ gap: 16, textAlign: 'center', alignItems: 'center' }}>
            <div style={{ width: 64, height: 64, borderRadius: 18, background: 'linear-gradient(135deg, var(--color-primary), #6366f1)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#ffffff', boxShadow: '0 8px 20px rgba(59, 99, 246, 0.28)' }}>
              <ShieldCheck size={32} aria-hidden="true" />
            </div>
            <h1 className="page-title">{t('onboarding.step1Title')}</h1>
            <div style={{ fontSize: 15 }}>{t('onboarding.welcomeLine')}</div>
            <div className="muted">{t('onboarding.welcomeDetail')}</div>
            <button type="button" className="btn btn-primary btn-lg" style={{ marginTop: 8 }} onClick={() => setStep(2)}>
              {t('onboarding.start')}
            </button>
          </div>
        ) : null}

        {step === 2 ? (
          <div className="stack" style={{ gap: 14 }}>
            <div className="row" style={{ gap: 8 }}>
              <KeyRound size={20} aria-hidden="true" />
              <h1 className="page-title">{t('onboarding.step2Title')}</h1>
            </div>
            <div className="muted">{t('onboarding.step2Intro')}</div>

            <div className="field">
              <label className="field-label" htmlFor="onboarding-password">
                {t('onboarding.masterPassword')}
              </label>
              <SecretInput
                id="onboarding-password"
                value={password}
                onChange={setPassword}
                autoComplete="new-password"
                ariaLabel={t('onboarding.masterPassword')}
                placeholder={t('unlock.masterPasswordPlaceholder')}
                testId="onboarding-password"
              />
              <div style={{ marginTop: 4 }}>
                <div style={{ height: 6, borderRadius: 999, background: 'var(--surface-3)', overflow: 'hidden' }} aria-hidden="true">
                  <div style={{ height: '100%', width: `${((score + 1) / 5) * 100}%`, background: strengthColor, transition: 'width 0.18s ease' }} />
                </div>
                <div className="small muted" style={{ marginTop: 4 }}>
                  {t('onboarding.strengthLabel', { label: strengthLabel })}
                </div>
              </div>
              {password.length > 0 && !longEnough ? <div className="field-error">{t('onboarding.passwordTooShort')}</div> : null}
            </div>

            <div className="field">
              <label className="field-label" htmlFor="onboarding-password-again">
                {t('onboarding.masterPasswordAgain')}
              </label>
              <SecretInput
                id="onboarding-password-again"
                value={passwordAgain}
                onChange={setPasswordAgain}
                autoComplete="new-password"
                ariaLabel={t('onboarding.masterPasswordAgain')}
                placeholder={t('onboarding.masterPasswordAgain')}
                testId="onboarding-password-again"
              />
              {passwordAgain.length > 0 && !matches ? <div className="field-error">{t('onboarding.passwordMismatch')}</div> : null}
            </div>

            <div className="banner banner-danger" role="note" style={{ alignItems: 'flex-start' }}>
              <Lock size={16} aria-hidden="true" style={{ marginTop: 2 }} />
              <span>{t('onboarding.lossWarning')}</span>
            </div>

            {weak ? (
              <div className="banner banner-warning" style={{ alignItems: 'flex-start' }}>
                <div className="stack" style={{ gap: 6 }}>
                  <div>{t('onboarding.weakWarning')}</div>
                  <label className="checkbox-row">
                    <input type="checkbox" checked={riskConfirm} onChange={(e) => setRiskConfirm(e.target.checked)} />
                    <span>{t('onboarding.weakRiskConfirm')}</span>
                  </label>
                </div>
              </div>
            ) : null}

            <label className="checkbox-row">
              <input type="checkbox" checked={savedOffline} onChange={(e) => setSavedOffline(e.target.checked)} />
              <span>{t('onboarding.savedOfflineConfirm')}</span>
            </label>

            <div className="small faint">{t('onboarding.strengthNote')}</div>
            {error ? (
              <div className="banner banner-danger" role="alert">
                {error}
              </div>
            ) : null}

            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="btn btn-primary btn-lg" disabled={!canContinue || submitting} onClick={() => void submitWorkspace()}>
                {submitting ? t('onboarding.submitting') : t('onboarding.next')}
              </button>
            </div>
          </div>
        ) : null}

        {step === 3 ? (
          <div className="stack" style={{ gap: 16 }}>
            <h1 className="page-title">{t('onboarding.step3Title')}</h1>
            <div className="field">
              <div className="field-label">{t('onboarding.backupLocation')}</div>
              <div className="row">
                <input className="input" readOnly value={backupDir ?? t('onboarding.backupDefault')} aria-label={t('onboarding.backupLocation')} />
                <button type="button" className="btn" onClick={() => void chooseBackupDir()}>
                  <FolderOpen size={14} aria-hidden="true" />
                  {t('common.browse')}
                </button>
              </div>
            </div>
            <div className="card card-pad row" style={{ justifyContent: 'space-between' }}>
              <div className="row" style={{ gap: 8 }}>
                <Sparkles size={16} aria-hidden="true" />
                <span>{t('onboarding.aiOption')}</span>
              </div>
              <span className="muted small">{t('onboarding.aiLater')}</span>
            </div>
            <div className="card card-pad row" style={{ justifyContent: 'space-between' }}>
              <div className="row" style={{ gap: 8 }}>
                <KeyRound size={16} aria-hidden="true" />
                <span>{t('onboarding.agentOption')}</span>
              </div>
              <span className="muted small">{t('onboarding.agentLater')}</span>
            </div>
            <div className="small faint">{t('onboarding.skipNote')}</div>
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="btn btn-primary btn-lg" onClick={() => void finish()}>
                {t('onboarding.finish')}
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
