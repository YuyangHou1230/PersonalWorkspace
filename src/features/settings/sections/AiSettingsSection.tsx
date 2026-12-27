import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { api, errorMessage } from '@/api/client';
import type { AiSettings, AiTestResult } from '@/api/types';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { ErrorState } from '@/components/ErrorState';
import { SecretInput } from '@/components/SecretInput';
import { useSecretLockGuard } from '@/hooks/useSecretLockGuard';
import { queryKeys } from '@/hooks/queryKeys';
import { t } from '@/i18n';
import { useUiStore } from '@/stores/ui';
import { formatDateTime } from '@/utils/format';
import {
  describeAiSaveError,
  describeAiTestError,
  describeAiTestResult,
  redactSecret,
  urlOrigin,
  type AiTestOutcome,
} from '../aiSettingsFeedback';
import { SettingRow } from '../settingsUi';

export function AiSettingsSection() {
  const queryClient = useQueryClient();
  const addToast = useUiStore((state) => state.addToast);
  const offline = !useUiStore((state) => state.online);

  const settingsQuery = useQuery({ queryKey: queryKeys.aiSettings, queryFn: () => api.aiSettingsGet() });
  const logsQuery = useQuery({ queryKey: queryKeys.aiLogs, queryFn: () => api.aiLogList() });

  const [provider, setProvider] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [clearingKey, setClearingKey] = useState(false);
  const [clearingLogs, setClearingLogs] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [testOutcome, setTestOutcome] = useState<AiTestOutcome | null>(null);
  const [clearKeyOpen, setClearKeyOpen] = useState(false);
  const [clearLogsOpen, setClearLogsOpen] = useState(false);
  const loadedRef = useRef(false);

  useSecretLockGuard(() => {
    setApiKey('');
  });

  useEffect(() => {
    const data: AiSettings | undefined = settingsQuery.data;
    if (!data || loadedRef.current) return;
    loadedRef.current = true;
    setProvider(data.provider);
    setBaseUrl(data.baseUrl);
    setModel(data.model);
  }, [settingsQuery.data]);

  if (settingsQuery.isLoading) {
    return (
      <div className="stack">
        <div className="skeleton" style={{ height: 60 }} />
        <div className="skeleton" style={{ height: 120 }} />
        <div className="skeleton" style={{ height: 120 }} />
      </div>
    );
  }
  if (settingsQuery.error || !settingsQuery.data) {
    return (
      <ErrorState
        error={settingsQuery.error ?? new Error('ai settings unavailable')}
        onRetry={() => void settingsQuery.refetch()}
      />
    );
  }
  const settings = settingsQuery.data;
  const hasConfig = Boolean(settings.hasConfig);
  const apiKeyPresent = Boolean(settings.apiKeyPresent);
  const trimmedProvider = provider.trim();
  const trimmedBaseUrl = baseUrl.trim();
  const trimmedModel = model.trim();
  const dirty =
    trimmedProvider !== settings.provider ||
    trimmedBaseUrl !== settings.baseUrl ||
    trimmedModel !== settings.model ||
    apiKey.length > 0;
  const savedOrigin = urlOrigin(settings.baseUrl);
  const enteredOrigin = urlOrigin(trimmedBaseUrl);
  const hostChangePending =
    apiKeyPresent && Boolean(savedOrigin) && Boolean(enteredOrigin) && savedOrigin !== enteredOrigin;
  const testDisabledReason = !hasConfig
    ? t('settings.ai.testNeedsSaved')
    : !apiKeyPresent
      ? t('settings.ai.testNeedsKey')
      : dirty
        ? t('settings.ai.testNeedsSavedChanges')
        : null;
  const canTest = !testDisabledReason && !saving && !testing;

  const save = async () => {
    if (saving) return;
    if (!trimmedProvider || !trimmedBaseUrl || !trimmedModel) {
      setError(t('settings.ai.error.required'));
      setNotice(null);
      return;
    }
    const enteredKey = apiKey;
    const hadKey = apiKeyPresent;
    setSaving(true);
    setError(null);
    setNotice(null);
    setTestOutcome(null);
    try {
      const result = await api.aiSettingsSet({
        provider: trimmedProvider,
        baseUrl: trimmedBaseUrl,
        model: trimmedModel,
        ...(enteredKey ? { apiKey: enteredKey } : {}),
      });
      queryClient.setQueryData(queryKeys.aiSettings, result);
      setProvider(result.provider);
      setBaseUrl(result.baseUrl);
      setModel(result.model);
      setApiKey('');
      if (hadKey && !result.apiKeyPresent) {
        setNotice(t('settings.ai.hostChangedReenter'));
      } else if (!result.apiKeyPresent) {
        setNotice(t('settings.ai.keyMissingAfterSave'));
      } else if (enteredKey) {
        setNotice(t('settings.ai.keySavedRedacted'));
      }
      addToast({ kind: 'success', message: t('settings.ai.saved') });
    } catch (raw) {
      setError(redactSecret(describeAiSaveError(raw, enteredKey), enteredKey));
    } finally {
      setSaving(false);
    }
  };

  const clearKey = async () => {
    if (clearingKey) return;
    setClearingKey(true);
    setError(null);
    setNotice(null);
    setTestOutcome(null);
    try {
      const result = await api.aiSettingsSet({
        provider: settings.provider,
        baseUrl: settings.baseUrl,
        model: settings.model,
        clearApiKey: true,
      });
      queryClient.setQueryData(queryKeys.aiSettings, result);
      setApiKey('');
      setClearKeyOpen(false);
      setNotice(t('settings.ai.keyCleared'));
      addToast({ kind: 'success', message: t('settings.ai.keyClearedToast') });
    } catch (raw) {
      setError(describeAiSaveError(raw));
    } finally {
      setClearingKey(false);
    }
  };

  const testConnection = async () => {
    if (testing || testDisabledReason) return;
    if (offline) {
      setTestOutcome({ ok: false, category: 'offline', text: t('settings.ai.error.offline') });
      return;
    }
    setTesting(true);
    setTestOutcome(null);
    try {
      const result: AiTestResult = await api.aiTest();
      setTestOutcome(describeAiTestResult(result));
      void queryClient.invalidateQueries({ queryKey: queryKeys.aiLogs });
    } catch (raw) {
      setTestOutcome(describeAiTestError(raw));
    } finally {
      setTesting(false);
    }
  };

  const clearLogs = async () => {
    if (clearingLogs) return;
    setClearingLogs(true);
    try {
      await api.aiLogClear();
      await queryClient.invalidateQueries({ queryKey: queryKeys.aiLogs });
      setClearLogsOpen(false);
      addToast({ kind: 'success', message: t('settings.ai.logCleared') });
    } catch (raw) {
      addToast({ kind: 'error', message: errorMessage(raw), persistent: true });
    } finally {
      setClearingLogs(false);
    }
  };

  const fieldLabel = (field: string) => {
    if (field === 'title' || field === 'body') return t(`aiPreview.field.${field}`);
    return field;
  };

  return (
    <div className="stack">
      <h2 className="page-title">{t('settings.section.ai')}</h2>

      <section className="panel stack" style={{ gap: 8 }}>
        <div className="row" style={{ justifyContent: 'space-between', gap: 8 }}>
          <div style={{ minWidth: 0 }}>
            <div className="strong">{t('settings.ai.configTitle')}</div>
            <div className="small muted">{t('settings.ai.singleProviderHint')}</div>
          </div>
          <div className="row" style={{ gap: 6, flex: 'none' }}>
            <span
              className={`badge ${hasConfig ? 'badge-primary' : 'badge-muted'}`}
              data-testid="ai-config-status"
            >
              {hasConfig ? t('settings.ai.statusConfigured') : t('settings.ai.statusNotConfigured')}
            </span>
            <span
              className={`badge ${hasConfig && apiKeyPresent ? 'badge-primary' : 'badge-muted'}`}
              data-testid="ai-enabled-status"
            >
              {hasConfig && apiKeyPresent ? t('settings.ai.statusEnabled') : t('settings.ai.statusDisabled')}
            </span>
          </div>
        </div>
      </section>

      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <SettingRow label={t('settings.ai.providerName')} hint={t('settings.ai.providerNameHint')}>
          <div style={{ width: 240 }}>
            <input
              className="input"
              data-testid="ai-provider-name"
              value={provider}
              maxLength={50}
              autoComplete="off"
              spellCheck={false}
              aria-label={t('settings.ai.providerName')}
              placeholder={t('settings.ai.providerNamePlaceholder')}
              onChange={(event) => setProvider(event.target.value)}
            />
          </div>
        </SettingRow>

        <SettingRow label={t('settings.ai.baseUrl')} hint={t('settings.ai.baseUrlHint')}>
          <div style={{ width: 420, maxWidth: '100%' }}>
            <input
              className="input"
              data-testid="ai-base-url"
              value={baseUrl}
              maxLength={2048}
              autoComplete="off"
              spellCheck={false}
              inputMode="url"
              aria-label={t('settings.ai.baseUrl')}
              placeholder={t('settings.ai.baseUrlPlaceholder')}
              onChange={(event) => setBaseUrl(event.target.value)}
            />
          </div>
        </SettingRow>

        <SettingRow label={t('settings.ai.model')} hint={t('settings.ai.modelHint')}>
          <div style={{ width: 240 }}>
            <input
              className="input"
              data-testid="ai-model"
              value={model}
              maxLength={100}
              autoComplete="off"
              spellCheck={false}
              aria-label={t('settings.ai.model')}
              placeholder={t('settings.ai.modelPlaceholder')}
              onChange={(event) => setModel(event.target.value)}
            />
          </div>
        </SettingRow>

        <section className="panel stack" style={{ gap: 10 }}>
          <div className="row" style={{ justifyContent: 'space-between', gap: 8 }}>
            <span className="strong">{t('settings.ai.apiKey')}</span>
            <span className="small muted" data-testid="ai-key-status">
              {apiKeyPresent ? t('settings.ai.apiKeySetRedacted') : t('settings.ai.apiKeyNotSet')}
            </span>
          </div>
          <SecretInput
            value={apiKey}
            onChange={setApiKey}
            ariaLabel={t('settings.ai.apiKey')}
            autoComplete="off"
            placeholder={t('settings.ai.apiKeyPlaceholder')}
            testId="ai-api-key"
          />
          <div className="small faint">{t('settings.ai.apiKeyHint')}</div>
          {hostChangePending ? (
            <div className="banner banner-warning" role="status" data-testid="ai-host-change-warning">
              {t('settings.ai.hostChangedWarning')}
            </div>
          ) : null}
          {notice ? (
            <div className="banner banner-info" role="status" data-testid="ai-notice">
              {notice}
            </div>
          ) : null}
          {error ? (
            <div className="banner banner-danger" role="alert" data-testid="ai-error">
              {error}
            </div>
          ) : null}
          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <div className="small faint" data-testid="ai-test-hint">
              {testDisabledReason ?? t('settings.ai.saveNoNetworkHint')}
            </div>
            <div className="row" style={{ gap: 8, flex: 'none' }}>
              <button
                type="button"
                className="btn"
                data-testid="ai-test"
                disabled={!canTest}
                onClick={() => void testConnection()}
              >
                {testing ? t('settings.ai.testing') : t('settings.ai.test')}
              </button>
              <button type="submit" className="btn btn-primary" data-testid="ai-save" disabled={saving}>
                {saving ? t('common.saving') : t('settings.ai.saveConfig')}
              </button>
            </div>
          </div>
          {testOutcome ? (
            <div
              className={`banner ${testOutcome.ok ? 'banner-success' : 'banner-danger'}`}
              role="status"
              data-testid="ai-test-result"
            >
              {testOutcome.text}
            </div>
          ) : null}
          <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
            <button
              type="button"
              className="btn btn-sm"
              data-testid="ai-clear-key"
              disabled={!hasConfig || !apiKeyPresent || clearingKey}
              onClick={() => setClearKeyOpen(true)}
            >
              {t('settings.ai.clearKey')}
            </button>
          </div>
        </section>
      </form>

      <section className="panel">
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
          <div>
            <div className="strong">{t('settings.ai.logTitle')}</div>
            <div className="small muted">{t('settings.ai.logHint')}</div>
          </div>
          <button
            type="button"
            className="btn btn-sm"
            disabled={(logsQuery.data?.logs ?? []).length === 0}
            onClick={() => setClearLogsOpen(true)}
          >
            {t('settings.ai.logClear')}
          </button>
        </div>
        {logsQuery.isLoading ? (
          <div className="skeleton" style={{ height: 80 }} />
        ) : logsQuery.error ? (
          <ErrorState error={logsQuery.error} onRetry={() => void logsQuery.refetch()} />
        ) : (logsQuery.data?.logs ?? []).length === 0 ? (
          <div className="small muted">{t('settings.ai.logEmpty')}</div>
        ) : (
          <div style={{ overflow: 'auto' }}>
            <table className="table">
              <thead>
                <tr>
                  <th>{t('settings.ai.logColTime')}</th>
                  <th>{t('settings.ai.logColProvider')}</th>
                  <th>{t('settings.ai.logColFeature')}</th>
                  <th>{t('settings.ai.logColFields')}</th>
                  <th>{t('settings.ai.logColOutcome')}</th>
                </tr>
              </thead>
              <tbody>
                {(logsQuery.data?.logs ?? []).map((entry) => (
                  <tr key={entry.id}>
                    <td className="small">{formatDateTime(entry.at)}</td>
                    <td className="small">{entry.provider}</td>
                    <td className="small">{t(`aiFeature.${entry.feature}`)}</td>
                    <td className="small">{entry.fields.map(fieldLabel).join(t('common.benefitSeparator'))}</td>
                    <td className="small">{t(`settings.ai.outcome.${entry.outcome}`)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <ConfirmDialog
        open={clearKeyOpen}
        onOpenChange={setClearKeyOpen}
        title={t('settings.ai.clearKeyTitle')}
        body={t('settings.ai.clearKeyBody')}
        confirmLabel={t('settings.ai.clearKeyConfirm')}
        onConfirm={() => void clearKey()}
        danger
        busy={clearingKey}
      />

      <ConfirmDialog
        open={clearLogsOpen}
        onOpenChange={setClearLogsOpen}
        title={t('settings.ai.logClearTitle')}
        body={t('settings.ai.logClearBody')}
        confirmLabel={t('settings.ai.logClearConfirm')}
        onConfirm={() => void clearLogs()}
        danger
        busy={clearingLogs}
      />
    </div>
  );
}
