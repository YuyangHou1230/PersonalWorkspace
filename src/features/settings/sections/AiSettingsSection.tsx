import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Check,
  Loader2,
  Pencil,
  PlugZap,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { api, errorMessage } from '@/api/client';
import type { AiProviderConfig, AiSearchProvider, AiTestResult } from '@/api/types';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Dialog } from '@/components/Dialog';
import { EmptyState } from '@/components/EmptyState';
import { ErrorState } from '@/components/ErrorState';
import { SecretInput } from '@/components/SecretInput';
import { SelectField } from '@/components/SelectField';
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
import styles from '../Settings.module.css';
import { SettingPageHeader } from '../settingsUi';

interface ProviderPreset {
  id: string;
  labelKey: string;
  providerName: string;
  baseUrl: string;
}

const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: 'openai',
    labelKey: 'settings.ai.preset.openai',
    providerName: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
  },
  {
    id: 'deepseek',
    labelKey: 'settings.ai.preset.deepseek',
    providerName: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
  },
  {
    id: 'openrouter',
    labelKey: 'settings.ai.preset.openrouter',
    providerName: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
  },
  {
    id: 'siliconflow',
    labelKey: 'settings.ai.preset.siliconflow',
    providerName: '硅基流动',
    baseUrl: 'https://api.siliconflow.cn/v1',
  },
  {
    id: 'dashscope',
    labelKey: 'settings.ai.preset.dashscope',
    providerName: '通义千问',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  },
  {
    id: 'zhipu',
    labelKey: 'settings.ai.preset.zhipu',
    providerName: '智谱 GLM',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
  },
  {
    id: 'ollama',
    labelKey: 'settings.ai.preset.ollama',
    providerName: 'Ollama',
    baseUrl: 'http://localhost:11434/v1',
  },
  {
    id: 'custom',
    labelKey: 'settings.ai.preset.custom',
    providerName: '',
    baseUrl: '',
  },
];

function displayHost(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    return parsed.host + (parsed.pathname && parsed.pathname !== '/' ? parsed.pathname : '');
  } catch {
    return rawUrl;
  }
}

export function AiSettingsSection() {
  const queryClient = useQueryClient();
  const addToast = useUiStore((state) => state.addToast);
  const offline = !useUiStore((state) => state.online);

  const providersQuery = useQuery({
    queryKey: queryKeys.aiProviders,
    queryFn: () => api.aiProviderList(),
  });
  const logsQuery = useQuery({ queryKey: queryKeys.aiLogs, queryFn: () => api.aiLogList() });

  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<AiProviderConfig | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AiProviderConfig | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testOutcomes, setTestOutcomes] = useState<Record<string, AiTestOutcome>>({});
  const [activatingId, setActivatingId] = useState<string | null>(null);
  const [clearLogsOpen, setClearLogsOpen] = useState(false);
  const [clearingLogs, setClearingLogs] = useState(false);

  const invalidateAi = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.aiProviders }),
      queryClient.invalidateQueries({ queryKey: queryKeys.aiSettings }),
    ]);
  };

  if (providersQuery.isLoading) {
    return (
      <div className="stack" style={{ gap: 16 }}>
        <div className="skeleton" style={{ height: 56 }} />
        <div className="skeleton" style={{ height: 96 }} />
        <div className="skeleton" style={{ height: 120 }} />
      </div>
    );
  }

  if (providersQuery.error || !providersQuery.data) {
    return (
      <ErrorState
        error={providersQuery.error ?? new Error('ai providers unavailable')}
        onRetry={() => void providersQuery.refetch()}
      />
    );
  }

  const providers = providersQuery.data.providers;
  const activeProvider =
    providers.find((item) => item.id === providersQuery.data.activeProviderId) ??
    providers.find((item) => item.active) ??
    null;

  const openAdd = () => {
    setEditing(null);
    setEditorOpen(true);
  };

  const openEdit = (provider: AiProviderConfig) => {
    setEditing(provider);
    setEditorOpen(true);
  };

  const activate = async (provider: AiProviderConfig, model?: string) => {
    if (activatingId) return;
    setActivatingId(provider.id);
    try {
      const res = await api.aiProviderActivate({ id: provider.id, model });
      await invalidateAi();
      addToast({
        kind: 'success',
        message: t('settings.ai.activatedToast', {
          provider: res.provider.providerName,
          model: res.provider.model,
        }),
      });
    } catch (raw) {
      addToast({ kind: 'error', message: errorMessage(raw), persistent: true });
    } finally {
      setActivatingId(null);
    }
  };

  const testProvider = async (provider: AiProviderConfig) => {
    if (testingId) return;
    if (offline) {
      setTestOutcomes((prev) => ({
        ...prev,
        [provider.id]: { ok: false, category: 'offline', text: t('settings.ai.error.offline') },
      }));
      return;
    }
    setTestingId(provider.id);
    try {
      const result: AiTestResult = await api.aiTest({ providerId: provider.id });
      setTestOutcomes((prev) => ({ ...prev, [provider.id]: describeAiTestResult(result) }));
      void queryClient.invalidateQueries({ queryKey: queryKeys.aiLogs });
    } catch (raw) {
      setTestOutcomes((prev) => ({ ...prev, [provider.id]: describeAiTestError(raw) }));
    } finally {
      setTestingId(null);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    try {
      const name = deleteTarget.providerName;
      await api.aiProviderDelete({ id: deleteTarget.id });
      await invalidateAi();
      setDeleteTarget(null);
      addToast({ kind: 'success', message: t('settings.ai.deletedToast', { name }) });
    } catch (raw) {
      addToast({ kind: 'error', message: errorMessage(raw), persistent: true });
    } finally {
      setDeleting(false);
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
    <div className="stack" style={{ gap: 20 }}>
      <SettingPageHeader
        title={t('settings.section.ai')}
        subtitle={t('settings.ai.subtitle')}
        action={
          <button type="button" className="btn btn-primary" data-testid="ai-add-provider" onClick={openAdd}>
            <Plus size={14} aria-hidden="true" />
            {t('settings.ai.addProvider')}
          </button>
        }
      />

      {/* Active provider overview */}
      <section className={styles.activeBanner}>
        <div className={styles.activeLeft}>
          <span className={styles.activeIcon} aria-hidden="true">
            <Sparkles size={18} />
          </span>
          <div style={{ minWidth: 0 }}>
            <div className="row" style={{ gap: 6 }}>
              <span className="small muted">{t('settings.ai.activeLabel')}</span>
              <span
                className={`badge ${activeProvider ? 'badge-primary' : 'badge-muted'}`}
                data-testid="ai-config-status"
              >
                {activeProvider ? t('settings.ai.statusConfigured') : t('settings.ai.statusNotConfigured')}
              </span>
              <span
                className={`badge ${activeProvider?.apiKeyPresent ? 'badge-primary' : 'badge-muted'}`}
                data-testid="ai-enabled-status"
              >
                {activeProvider?.apiKeyPresent ? t('settings.ai.statusEnabled') : t('settings.ai.statusDisabled')}
              </span>
            </div>
            {activeProvider ? (
              <div className="row" style={{ gap: 8, marginTop: 3, flexWrap: 'wrap' }}>
                <span className="strong">{activeProvider.providerName}</span>
                <span className="mono small muted">{activeProvider.model}</span>
              </div>
            ) : (
              <div className="small muted" style={{ marginTop: 3 }}>
                {t('settings.ai.noActiveHint')}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Saved providers list */}
      <section className={styles.group}>
        <div className={styles.groupTitle}>{t('settings.ai.providerListTitle')}</div>
        {providers.length === 0 ? (
          <div className={styles.groupCard}>
            <EmptyState
              icon={<Sparkles size={24} aria-hidden="true" />}
              title={t('settings.ai.emptyTitle')}
              description={t('settings.ai.emptyDesc')}
              actionLabel={t('settings.ai.addProvider')}
              onAction={openAdd}
            />
          </div>
        ) : (
          <div className={styles.providerGrid} data-testid="ai-provider-list">
            {providers.map((provider) => {
              const isActive = provider.active || provider.id === activeProvider?.id;
              const outcome = testOutcomes[provider.id];
              const isTesting = testingId === provider.id;
              const modelList = provider.models.length > 0 ? provider.models : [provider.model];
              return (
                <article
                  key={provider.id}
                  data-testid={`ai-provider-card-${provider.id}`}
                  className={`${styles.providerCard} ${isActive ? styles.providerCardActive : ''}`}
                >
                  <div className={styles.providerCardTop}>
                    <div className={styles.providerIdentity}>
                      <span className={styles.providerAvatar} aria-hidden="true">
                        {(provider.providerName.trim()[0] || 'A').toUpperCase()}
                      </span>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div className={styles.providerMetaRow}>
                          <span className="strong truncate">{provider.providerName}</span>
                          {isActive ? (
                            <span className="badge badge-primary">
                              <Check size={10} aria-hidden="true" />
                              {t('settings.ai.activeBadge')}
                            </span>
                          ) : null}
                          <span className={`badge ${provider.apiKeyPresent ? 'badge-normal' : 'badge-private'}`}>
                            {provider.apiKeyPresent ? t('settings.ai.keyBadgeSet') : t('settings.ai.keyBadgeMissing')}
                          </span>
                        </div>
                        <div className="mono small faint truncate" style={{ marginTop: 2 }}>
                          {displayHost(provider.baseUrl)}
                        </div>
                      </div>
                    </div>

                    <div className={styles.providerActions}>
                      {!isActive ? (
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={activatingId === provider.id}
                          onClick={() => void activate(provider)}
                        >
                          {t('settings.ai.setActive')}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="btn btn-sm"
                        data-testid={`ai-test-${provider.id}`}
                        disabled={!provider.apiKeyPresent || isTesting}
                        title={!provider.apiKeyPresent ? t('settings.ai.testNeedsKey') : undefined}
                        onClick={() => void testProvider(provider)}
                      >
                        {isTesting ? (
                          <Loader2 size={12} className="spin" aria-hidden="true" />
                        ) : (
                          <PlugZap size={12} aria-hidden="true" />
                        )}
                        {isTesting ? t('settings.ai.testing') : t('settings.ai.test')}
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        data-testid={`ai-edit-${provider.id}`}
                        onClick={() => openEdit(provider)}
                      >
                        <Pencil size={12} aria-hidden="true" />
                        {t('common.edit')}
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm btn-icon"
                        data-testid={`ai-delete-${provider.id}`}
                        aria-label={t('settings.ai.deleteProvider')}
                        title={t('settings.ai.deleteProvider')}
                        onClick={() => setDeleteTarget(provider)}
                      >
                        <Trash2 size={14} aria-hidden="true" />
                      </button>
                    </div>
                  </div>

                  {/* Quick model switcher pills */}
                  <div className={styles.modelPillRow}>
                    {modelList.map((m) => {
                      const isCurrentModel = isActive && provider.model === m;
                      const isDefaultForProvider = provider.model === m;
                      return (
                        <button
                          key={m}
                          type="button"
                          className={`${styles.modelPill} ${isCurrentModel ? styles.modelPillActive : ''}`}
                          disabled={activatingId === provider.id}
                          onClick={() => void activate(provider, m)}
                        >
                          {isCurrentModel ? <Check size={10} aria-hidden="true" /> : null}
                          <span>{m}</span>
                          {!isActive && isDefaultForProvider ? (
                            <span className="faint">· {t('settings.ai.modelDefaultBadge')}</span>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>

                  {outcome ? (
                    <div
                      className={`banner ${outcome.ok ? 'banner-success' : 'banner-danger'}`}
                      role="status"
                      data-testid={`ai-test-result-${provider.id}`}
                    >
                      {outcome.text}
                    </div>
                  ) : null}
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Web search engine config */}
      {typeof api.aiSearchSettingsGet === 'function' ? <WebSearchSettingsCard /> : null}

      {/* Audit log */}
      <section className={styles.group}>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <div className={styles.groupTitle}>{t('settings.ai.logTitle')}</div>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={(logsQuery.data?.logs ?? []).length === 0}
            onClick={() => setClearLogsOpen(true)}
          >
            {t('settings.ai.logClear')}
          </button>
        </div>
        <div className={styles.groupCard} style={{ padding: (logsQuery.data?.logs ?? []).length === 0 ? '14px 18px' : 0 }}>
          {logsQuery.isLoading ? (
            <div style={{ padding: 14 }}>
              <div className="skeleton" style={{ height: 64 }} />
            </div>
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
        </div>
        <div className="small faint">{t('settings.ai.logHint')}</div>
      </section>

      <ProviderEditorDialog
        open={editorOpen}
        provider={editing}
        offline={offline}
        onOpenChange={setEditorOpen}
        onSaved={async () => {
          await invalidateAi();
          setEditorOpen(false);
        }}
      />

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => (!open ? setDeleteTarget(null) : undefined)}
        title={t('settings.ai.deleteTitle', { name: deleteTarget?.providerName ?? '' })}
        body={t('settings.ai.deleteBody')}
        confirmLabel={t('settings.ai.deleteConfirm')}
        onConfirm={() => void confirmDelete()}
        danger
        busy={deleting}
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

function WebSearchSettingsCard() {
  const queryClient = useQueryClient();
  const addToast = useUiStore((state) => state.addToast);

  const searchQuery = useQuery({
    queryKey: queryKeys.aiSearchSettings,
    queryFn: () => api.aiSearchSettingsGet!(),
  });

  const [provider, setProvider] = useState<AiSearchProvider>('auto');
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [clearKey, setClearKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [syncedKey, setSyncedKey] = useState('');

  useSecretLockGuard(() => {
    setApiKey('');
  });

  const data = searchQuery.data;
  const nextSyncKey = data ? `${data.provider}|${data.baseUrl}|${data.apiKeyPresent}` : '';
  if (nextSyncKey && nextSyncKey !== syncedKey) {
    setSyncedKey(nextSyncKey);
    setProvider(data!.provider === 'bing' ? 'auto' : data!.provider);
    setBaseUrl(data!.baseUrl || '');
    setApiKey('');
    setClearKey(false);
    setError(null);
  }

  const needsKey = provider === 'tavily' || provider === 'bocha';
  const needsBaseUrl = provider === 'searxng';

  const handleSave = async () => {
    if (saving || !api.aiSearchSettingsSet) return;
    setSaving(true);
    setError(null);
    const enteredKey = apiKey;
    try {
      await api.aiSearchSettingsSet({
        provider,
        baseUrl: needsBaseUrl ? baseUrl.trim() : '',
        ...(needsKey && enteredKey.trim()
          ? { apiKey: enteredKey.trim() }
          : clearKey
            ? { clearApiKey: true }
            : {}),
      });
      setApiKey('');
      setClearKey(false);
      await queryClient.invalidateQueries({ queryKey: queryKeys.aiSearchSettings });
      addToast({ kind: 'success', message: t('settings.ai.searchSaved') });
    } catch (raw) {
      setError(redactSecret(errorMessage(raw), enteredKey));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className={styles.group}>
      <div className={styles.groupTitle}>{t('settings.ai.searchTitle')}</div>
      <div className={styles.groupCard} style={{ padding: '14px 18px' }}>
        <div className="stack" style={{ gap: 12 }}>
          <div className="small muted">{t('settings.ai.searchHint')}</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
            <div className="field">
              <span className="field-label">{t('settings.ai.searchProvider')}</span>
              <SelectField
                value={provider}
                onChange={(val) => {
                  setProvider(val as AiSearchProvider);
                  setApiKey('');
                  setClearKey(false);
                  setError(null);
                }}
                ariaLabel={t('settings.ai.searchProvider')}
                options={[
                  { value: 'auto', label: t('settings.ai.searchProvider.auto') },
                  { value: 'tavily', label: t('settings.ai.searchProvider.tavily') },
                  { value: 'bocha', label: t('settings.ai.searchProvider.bocha') },
                  { value: 'searxng', label: t('settings.ai.searchProvider.searxng') },
                ]}
              />
            </div>

            {needsBaseUrl ? (
              <div className="field">
                <label className="field-label" htmlFor="ai-search-base-url">
                  {t('settings.ai.searchBaseUrl')}
                </label>
                <input
                  id="ai-search-base-url"
                  className="input"
                  value={baseUrl}
                  placeholder={t('settings.ai.searchBaseUrlPlaceholder')}
                  onChange={(e) => setBaseUrl(e.target.value)}
                />
              </div>
            ) : null}

            {needsKey ? (
              <div className="field">
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <label className="field-label" htmlFor="ai-search-api-key">
                    {t('settings.ai.searchApiKey')}
                  </label>
                  <div className="row" style={{ gap: 8 }}>
                    <span className="small muted">
                      {data?.apiKeyPresent && data.provider === provider && !clearKey
                        ? t('settings.ai.apiKeySetRedacted')
                        : t('settings.ai.apiKeyNotSet')}
                    </span>
                    {data?.apiKeyPresent && data.provider === provider && !clearKey ? (
                      <button
                        type="button"
                        className="btn-link small"
                        onClick={() => {
                          setClearKey(true);
                          setApiKey('');
                        }}
                      >
                        {t('settings.ai.clearKey')}
                      </button>
                    ) : null}
                  </div>
                </div>
                <SecretInput
                  id="ai-search-api-key"
                  value={apiKey}
                  onChange={(v) => {
                    setApiKey(v);
                    if (v) setClearKey(false);
                  }}
                  ariaLabel={t('settings.ai.searchApiKey')}
                  placeholder={t('settings.ai.searchApiKeyPlaceholder')}
                />
              </div>
            ) : null}
          </div>

          {error ? (
            <div className="banner banner-danger" role="alert">
              {error}
            </div>
          ) : null}

          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="btn btn-primary btn-sm" disabled={saving} onClick={() => void handleSave()}>
              {saving ? t('common.saving') : t('settings.ai.searchSave')}
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}

interface ProviderEditorDialogProps {
  open: boolean;
  provider: AiProviderConfig | null;
  offline: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => Promise<void>;
}

function ProviderEditorDialog({ open, provider, offline, onOpenChange, onSaved }: ProviderEditorDialogProps) {
  const addToast = useUiStore((state) => state.addToast);
  const [preset, setPreset] = useState<string>('openai');
  const [providerName, setProviderName] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('');
  const [selectedModels, setSelectedModels] = useState<string[]>([]);
  const [apiKey, setApiKey] = useState('');
  const [clearKeyFlag, setClearKeyFlag] = useState(false);
  const [setAsActive, setSetAsActive] = useState(true);

  const [fetchedModels, setFetchedModels] = useState<string[] | null>(null);
  const [modelSearch, setModelSearch] = useState('');
  const [fetchingModels, setFetchingModels] = useState(false);
  const [fetchInfo, setFetchInfo] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastInitKey, setLastInitKey] = useState<string>('');

  useSecretLockGuard(() => {
    setApiKey('');
  });

  // Synchronize form fields whenever the dialog opens for a new/different target.
  const initKey = open ? (provider ? `edit:${provider.id}:${provider.updatedAt}` : 'new') : 'closed';
  if (initKey !== lastInitKey) {
    setLastInitKey(initKey);
    if (open) {
      if (provider) {
        setPreset(provider.preset ?? 'custom');
        setProviderName(provider.providerName);
        setBaseUrl(provider.baseUrl);
        setModel(provider.model);
        setSelectedModels(provider.models.length > 0 ? [...provider.models] : [provider.model]);
        setApiKey('');
        setClearKeyFlag(false);
        setSetAsActive(provider.active);
      } else {
        const first = PROVIDER_PRESETS[0];
        setPreset(first.id);
        setProviderName(first.providerName);
        setBaseUrl(first.baseUrl);
        setModel('');
        setSelectedModels([]);
        setApiKey('');
        setClearKeyFlag(false);
        setSetAsActive(true);
      }
      setFetchedModels(null);
      setModelSearch('');
      setFetchInfo(null);
      setError(null);
    }
  }

  const savedOrigin = provider ? urlOrigin(provider.baseUrl) : null;
  const enteredOrigin = urlOrigin(baseUrl.trim());
  const hostChangePending =
    Boolean(provider?.apiKeyPresent) &&
    !clearKeyFlag &&
    !apiKey &&
    Boolean(savedOrigin) &&
    Boolean(enteredOrigin) &&
    savedOrigin !== enteredOrigin;

  const filteredFetched = useMemo(() => {
    if (!fetchedModels) return [];
    const q = modelSearch.trim().toLowerCase();
    if (!q) return fetchedModels;
    return fetchedModels.filter((m) => m.toLowerCase().includes(q));
  }, [fetchedModels, modelSearch]);

  const applyPreset = (item: ProviderPreset) => {
    setPreset(item.id);
    if (item.id !== 'custom') {
      setProviderName(item.providerName);
      setBaseUrl(item.baseUrl);
    } else {
      setProviderName('');
      setBaseUrl('');
    }
    setModel('');
    setSelectedModels([]);
    setFetchedModels(null);
    setFetchInfo(null);
    setError(null);
  };

  const toggleModel = (modelId: string) => {
    setSelectedModels((prev) => {
      if (prev.includes(modelId)) {
        const next = prev.filter((item) => item !== modelId);
        if (model === modelId) setModel(next[0] ?? '');
        return next;
      }
      if (!model.trim()) setModel(modelId);
      return [...prev, modelId];
    });
  };

  const chooseDefaultModel = (modelId: string) => {
    setModel(modelId);
    setSelectedModels((prev) => (prev.includes(modelId) ? prev : [modelId, ...prev]));
  };

  const fetchModels = async () => {
    if (fetchingModels) return;
    if (!baseUrl.trim()) {
      setError(t('settings.ai.fetchModelsNeedUrl'));
      return;
    }
    if (offline) {
      setError(t('settings.ai.error.offline'));
      return;
    }
    setFetchingModels(true);
    setError(null);
    setFetchInfo(null);
    const enteredKey = apiKey;
    try {
      const res = await api.aiModelsFetch({
        providerId: provider?.id,
        baseUrl: baseUrl.trim(),
        ...(enteredKey.trim() ? { apiKey: enteredKey.trim() } : {}),
      });
      setBaseUrl(res.normalizedBaseUrl);
      setFetchedModels(res.models);
      if (res.models.length === 0) {
        setFetchInfo(t('settings.ai.fetchModelsEmpty'));
      } else {
        setFetchInfo(t('settings.ai.fetchModelsSuccess', { count: res.models.length }));
      }
    } catch (raw) {
      setError(redactSecret(describeAiSaveError(raw, enteredKey), enteredKey));
    } finally {
      setFetchingModels(false);
    }
  };

  const handleSave = async () => {
    if (saving) return;
    const trimmedName = providerName.trim();
    const trimmedUrl = baseUrl.trim();
    const trimmedModel = model.trim();
    if (!trimmedName || !trimmedUrl || !trimmedModel) {
      setError(t('settings.ai.error.required'));
      return;
    }
    const enteredKey = apiKey;
    const models = Array.from(new Set([trimmedModel, ...selectedModels.map((m) => m.trim()).filter(Boolean)]));
    setSaving(true);
    setError(null);
    try {
      await api.aiProviderUpsert({
        ...(provider ? { id: provider.id } : {}),
        preset,
        providerName: trimmedName,
        baseUrl: trimmedUrl,
        model: trimmedModel,
        models,
        ...(enteredKey ? { apiKey: enteredKey } : clearKeyFlag ? { clearApiKey: true } : {}),
        setActive: setAsActive,
      });
      setApiKey('');
      addToast({ kind: 'success', message: t('settings.ai.saved') });
      await onSaved();
    } catch (raw) {
      setError(redactSecret(describeAiSaveError(raw, enteredKey), enteredKey));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setApiKey('');
        onOpenChange(next);
      }}
      title={provider ? t('settings.ai.editProvider') : t('settings.ai.addProvider')}
      size="wide"
      footer={
        <>
          <button type="button" className="btn" onClick={() => onOpenChange(false)}>
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            data-testid="ai-save"
            disabled={saving}
            onClick={() => void handleSave()}
          >
            {saving ? t('common.saving') : t('settings.ai.saveConfig')}
          </button>
        </>
      }
    >
      <div className="stack" style={{ gap: 14 }}>
        {!provider ? (
          <div className="field">
            <span className="field-label">{t('settings.ai.presetLabel')}</span>
            <div className={styles.presetGrid}>
              {PROVIDER_PRESETS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`${styles.presetBtn} ${preset === item.id ? styles.presetBtnActive : ''}`}
                  onClick={() => applyPreset(item)}
                >
                  {t(item.labelKey)}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
          <div className="field">
            <label className="field-label" htmlFor="ai-provider-name-input">
              {t('settings.ai.providerName')}
            </label>
            <input
              id="ai-provider-name-input"
              className="input"
              data-testid="ai-provider-name"
              value={providerName}
              maxLength={50}
              autoComplete="off"
              spellCheck={false}
              placeholder={t('settings.ai.providerNamePlaceholder')}
              onChange={(event) => setProviderName(event.target.value)}
            />
          </div>

          <div className="field">
            <label className="field-label" htmlFor="ai-base-url-input">
              {t('settings.ai.baseUrl')}
            </label>
            <input
              id="ai-base-url-input"
              className="input"
              data-testid="ai-base-url"
              value={baseUrl}
              maxLength={2048}
              autoComplete="off"
              spellCheck={false}
              inputMode="url"
              placeholder={t('settings.ai.baseUrlPlaceholder')}
              onChange={(event) => setBaseUrl(event.target.value)}
            />
          </div>
        </div>

        <div className="field">
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <label className="field-label" htmlFor="ai-api-key-input">
              {t('settings.ai.apiKey')}
            </label>
            <div className="row" style={{ gap: 8 }}>
              <span className="small muted" data-testid="ai-key-status">
                {provider?.apiKeyPresent && !clearKeyFlag
                  ? t('settings.ai.apiKeySetRedacted')
                  : t('settings.ai.apiKeyNotSet')}
              </span>
              {provider?.apiKeyPresent && !clearKeyFlag ? (
                <button
                  type="button"
                  className="btn-link small"
                  data-testid="ai-clear-key"
                  onClick={() => {
                    setClearKeyFlag(true);
                    setApiKey('');
                  }}
                >
                  {t('settings.ai.clearKey')}
                </button>
              ) : null}
            </div>
          </div>
          <SecretInput
            id="ai-api-key-input"
            value={apiKey}
            onChange={(val) => {
              setApiKey(val);
              if (val) setClearKeyFlag(false);
            }}
            ariaLabel={t('settings.ai.apiKey')}
            autoComplete="off"
            placeholder={t('settings.ai.apiKeyPlaceholder')}
            testId="ai-api-key"
          />
          <div className="small faint">{t('settings.ai.apiKeyHint')}</div>
        </div>

        {hostChangePending ? (
          <div className="banner banner-warning" role="status" data-testid="ai-host-change-warning">
            {t('settings.ai.hostChangedWarning')}
          </div>
        ) : null}

        {/* Default model + Fetch Models button */}
        <div className="field">
          <label className="field-label" htmlFor="ai-model-input">
            {t('settings.ai.model')}
          </label>
          <div className="row" style={{ gap: 8 }}>
            <input
              id="ai-model-input"
              className="input"
              data-testid="ai-model"
              value={model}
              maxLength={100}
              autoComplete="off"
              spellCheck={false}
              placeholder={t('settings.ai.modelPlaceholder')}
              onChange={(event) => setModel(event.target.value)}
            />
            <button
              type="button"
              className="btn"
              data-testid="ai-fetch-models"
              disabled={fetchingModels || !baseUrl.trim()}
              onClick={() => void fetchModels()}
            >
              {fetchingModels ? (
                <Loader2 size={13} className="spin" aria-hidden="true" />
              ) : (
                <RefreshCw size={13} aria-hidden="true" />
              )}
              {fetchingModels ? t('settings.ai.fetchingModels') : t('settings.ai.fetchModels')}
            </button>
          </div>
        </div>

        {fetchInfo ? (
          <div className="banner banner-info" role="status" data-testid="ai-fetch-info">
            {fetchInfo}
          </div>
        ) : null}

        {/* Searchable fetched model list */}
        {fetchedModels && fetchedModels.length > 0 ? (
          <div className={styles.modelPickerBox} data-testid="ai-fetched-models">
            <div style={{ position: 'relative' }}>
              <Search
                size={13}
                aria-hidden="true"
                style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-faint)', pointerEvents: 'none' }}
              />
              <input
                type="search"
                className="input input-sm"
                style={{ paddingLeft: 28 }}
                value={modelSearch}
                placeholder={t('settings.ai.modelSearchPlaceholder')}
                aria-label={t('settings.ai.modelSearchPlaceholder')}
                onChange={(event) => setModelSearch(event.target.value)}
              />
            </div>
            <div className={styles.modelPickerList}>
              {filteredFetched.map((modelId) => {
                const checked = selectedModels.includes(modelId);
                const isDefault = model.trim() === modelId;
                return (
                  <div key={modelId} className={styles.modelOptionRow}>
                    <input
                      type="checkbox"
                      checked={checked}
                      aria-label={modelId}
                      onChange={() => toggleModel(modelId)}
                    />
                    <span className="mono truncate" style={{ flex: 1 }}>
                      {modelId}
                    </span>
                    {isDefault ? (
                      <span className="badge badge-primary">{t('settings.ai.modelDefaultBadge')}</span>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => chooseDefaultModel(modelId)}
                      >
                        {t('settings.ai.modelSetDefault')}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        ) : null}

        {/* Saved model chips for this provider */}
        {selectedModels.length > 0 ? (
          <div className="field">
            <span className="small faint">{t('settings.ai.selectedModelsHint')}</span>
            <div className={styles.modelPillRow}>
              {selectedModels.map((m) => (
                <span
                  key={m}
                  className={`${styles.modelPill} ${model.trim() === m ? styles.modelPillActive : ''}`}
                >
                  <button
                    type="button"
                    style={{ border: 'none', background: 'transparent', padding: 0, color: 'inherit' }}
                    onClick={() => setModel(m)}
                  >
                    {m}
                  </button>
                  <button
                    type="button"
                    aria-label={t('common.remove')}
                    style={{ border: 'none', background: 'transparent', padding: 0, display: 'inline-flex', color: 'inherit', opacity: 0.7 }}
                    onClick={() => toggleModel(m)}
                  >
                    <X size={11} aria-hidden="true" />
                  </button>
                </span>
              ))}
            </div>
          </div>
        ) : null}

        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={setAsActive}
            onChange={(event) => setSetAsActive(event.target.checked)}
          />
          <span>{t('settings.ai.setAsActiveAfterSave')}</span>
        </label>

        {error ? (
          <div className="banner banner-danger" role="alert" data-testid="ai-error">
            {error}
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}
