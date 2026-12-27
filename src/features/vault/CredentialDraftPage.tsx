import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Lock } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, errorCode, errorMessage } from '@/api/client';
import type { CredentialKind, SecretInputPair } from '@/api/types';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { ErrorState } from '@/components/ErrorState';
import { FolderSelect } from '@/components/FolderPicker';
import { SecretInput } from '@/components/SecretInput';
import { TagInput } from '@/components/TagInput';
import { useSecretLockGuard } from '@/hooks/useSecretLockGuard';
import { queryKeys } from '@/hooks/queryKeys';
import { t } from '@/i18n';
import { useUiStore } from '@/stores/ui';
import styles from './Vault.module.css';
import { kindLabel, metaFieldLabel, secretFieldLabel, secretFieldsForKind, visibleMetaFields } from './vaultFields';

export function CredentialDraftPage({ draftId }: { draftId: string }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const addToast = useUiStore((state) => state.addToast);

  const draftQuery = useQuery({
    queryKey: queryKeys.vaultDraft(draftId),
    queryFn: () => api.credentialDraftGet({ id: draftId }),
  });
  const tagsQuery = useQuery({
    queryKey: queryKeys.tags,
    queryFn: async () => (await api.tagList()).tags,
    staleTime: 10_000,
  });

  const [kind, setKind] = useState<CredentialKind>(() => api.capabilities.credentialKinds[0] ?? 'login');
  const [serviceName, setServiceName] = useState('');
  const [username, setUsername] = useState('');
  const [url, setUrl] = useState('');
  const [bindingNote, setBindingNote] = useState('');
  const [notes, setNotes] = useState('');
  const [folderId, setFolderId] = useState<string | null>(null);
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [secretValues, setSecretValues] = useState<Record<string, string>>({});
  const [agentName, setAgentName] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const loadedIdRef = useRef<string | null>(null);

  useSecretLockGuard(() => {
    setSecretValues({});
  });

  useEffect(() => {
    const draft = draftQuery.data?.draft;
    if (!draft || loadedIdRef.current === draft.id) return;
    loadedIdRef.current = draft.id;
    setKind(draft.kind);
    setServiceName(draft.serviceName);
    setUsername(draft.username);
    setUrl(draft.url);
    setNotes(draft.note ?? '');
    setFolderId(draft.targetFolderId ?? null);
    setTagIds(draft.tagIds);
    setAgentName(draft.source.agentName ?? null);
    setSecretValues({});
    setLoaded(true);
  }, [draftQuery.data]);

  const handleSave = async () => {
    if (saving) return;
    if (!serviceName.trim()) {
      setError(t('vault.required'));
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const secrets: SecretInputPair[] = [];
      for (const field of secretFieldsForKind(kind)) {
        const value = secretValues[field];
        if (value) secrets.push({ field, value });
      }
      const result = await api.credentialDraftComplete({
        id: draftId,
        kind,
        serviceName: serviceName.trim(),
        username: username.trim(),
        url: url.trim(),
        bindingNote,
        notes,
        tagIds,
        folderId,
        customFields: [],
        secrets,
      });
      // Clear secret form state immediately after the request completes.
      setSecretValues({});
      await queryClient.invalidateQueries({ queryKey: queryKeys.vaultCredentialsRoot });
      await queryClient.invalidateQueries({ queryKey: queryKeys.vaultDrafts });
      await queryClient.invalidateQueries({ queryKey: queryKeys.drafts('credential') });
      addToast({ kind: 'success', message: t('vault.draftSavedToast') });
      navigate(`/vault/${result.credential.id}`, { replace: true });
    } catch (raw) {
      if (errorCode(raw) === 'VAULT_LOCKED') useUiStore.getState().openUnlockDialog();
      setError(errorMessage(raw));
    } finally {
      setSaving(false);
    }
  };

  const handleDiscard = async () => {
    setDiscarding(true);
    try {
      await api.draftDiscard({ kind: 'credential', id: draftId });
      setSecretValues({});
      await queryClient.invalidateQueries({ queryKey: queryKeys.vaultDrafts });
      await queryClient.invalidateQueries({ queryKey: queryKeys.drafts('credential') });
      addToast({ kind: 'success', message: t('vault.draftDiscardedToast') });
      setDiscardOpen(false);
      navigate('/vault');
    } catch (raw) {
      addToast({ kind: 'error', message: errorMessage(raw), persistent: true });
    } finally {
      setDiscarding(false);
    }
  };

  if (draftQuery.isLoading || (!loaded && !draftQuery.error)) {
    return (
      <div className={styles.editorRoot}>
        <div className={styles.editorInner}>
          <div className="skeleton" style={{ height: 32, width: '36%' }} />
          <div className="skeleton" style={{ height: 120 }} />
          <div className="skeleton" style={{ height: 140 }} />
        </div>
      </div>
    );
  }

  if (draftQuery.error) {
    return (
      <div className={styles.editorRoot}>
        <div className={styles.editorInner}>
          <ErrorState error={draftQuery.error} onRetry={() => void draftQuery.refetch()} title={t('vault.draftUnavailable')} />
          <div className={styles.footerRow}>
            <button type="button" className="btn" onClick={() => navigate('/vault')}>
              {t('vault.backToList')}
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={styles.editorRoot}>
      <div className={styles.editorInner}>
        <div className={styles.editorHeader}>
          <button type="button" className="btn btn-sm" onClick={() => navigate('/vault')}>
            <ArrowLeft size={14} aria-hidden="true" />
            {t('vault.backToList')}
          </button>
          <h1 className={styles.editorTitle}>{t('vault.draftTitle')}</h1>
          <span className="badge badge-private">{kindLabel(kind)}</span>
        </div>

        <div className="banner banner-warning" style={{ alignItems: 'flex-start' }}>
          <Lock size={15} aria-hidden="true" style={{ marginTop: 2 }} />
          <span>
            {agentName ? t('vault.draftInfo', { agent: agentName }) : t('vault.draftInfoGeneric')}
          </span>
        </div>
        {!api.capabilities.credentialExtraFields ? (
          <div className="small faint">{t('vault.fieldsLimitedHint')}</div>
        ) : null}

        <section className={styles.section}>
          <div className="strong">{t('vault.draftMetaTitle')}</div>
          <div className={styles.formGrid}>
            {visibleMetaFields(kind, api.capabilities)
              .filter((key) => key !== 'softwareId')
              .map((key) => {
                if (key === 'serviceName') {
                  return (
                    <div className="field" key={key}>
                      <label className="field-label" htmlFor="draft-service">
                        {metaFieldLabel(kind, key)} *
                      </label>
                      <input
                        id="draft-service"
                        className="input"
                        value={serviceName}
                        onChange={(event) => setServiceName(event.target.value)}
                      />
                    </div>
                  );
                }
                if (key === 'username') {
                  return (
                    <div className="field" key={key}>
                      <label className="field-label" htmlFor="draft-username">
                        {metaFieldLabel(kind, key)}
                      </label>
                      <input
                        id="draft-username"
                        className="input"
                        value={username}
                        onChange={(event) => setUsername(event.target.value)}
                      />
                    </div>
                  );
                }
                if (key === 'url') {
                  return (
                    <div className={`field ${styles.fullRow}`} key={key}>
                      <span className="field-label row" style={{ gap: 6 }}>
                        {metaFieldLabel(kind, key)}
                        <span className="badge badge-private">{t('vault.draftWebsiteUnverified')}</span>
                      </span>
                      <div className={styles.draftUrlRow}>
                        <span className="mono truncate" style={{ flex: 1 }}>
                          {url || t('common.none')}
                        </span>
                      </div>
                      <input
                        className="input"
                        aria-label={metaFieldLabel(kind, key)}
                        value={url}
                        onChange={(event) => setUrl(event.target.value)}
                      />
                      {kind === 'server' && !api.capabilities.credentialExtraFields ? (
                        <div className="small faint">{t('vault.urlServerHint')}</div>
                      ) : null}
                    </div>
                  );
                }
                if (key === 'bindingNote' || key === 'notes') {
                  return (
                    <div className={`field ${styles.fullRow}`} key={key}>
                      <label className="field-label" htmlFor={`draft-${key}`}>
                        {metaFieldLabel(kind, key)}
                      </label>
                      <textarea
                        id={`draft-${key}`}
                        className="textarea"
                        value={key === 'bindingNote' ? bindingNote : notes}
                        onChange={(event) =>
                          key === 'bindingNote' ? setBindingNote(event.target.value) : setNotes(event.target.value)
                        }
                      />
                    </div>
                  );
                }
                return null;
              })}
            <div className="field">
              <span className="field-label">{t('vault.folderLabel')}</span>
              <FolderSelect module="credential" value={folderId} allowNone ariaLabel={t('vault.folderLabel')} onChange={setFolderId} />
            </div>
            <div className="field">
              <span className="field-label">{t('vault.tagsLabel')}</span>
              <TagInput value={tagIds} onChange={setTagIds} available={tagsQuery.data ?? []} ariaLabel={t('vault.tagsLabel')} />
            </div>
          </div>
        </section>

        <section className={styles.section}>
          <div className="strong">{t('vault.draftSecretTitle')}</div>
          {secretFieldsForKind(kind).map((field) => (
            <div className="field" key={field}>
              <span className="field-label">{secretFieldLabel(field)}</span>
              <SecretInput
                value={secretValues[field] ?? ''}
                onChange={(value) => setSecretValues((prev) => ({ ...prev, [field]: value }))}
                ariaLabel={secretFieldLabel(field)}
                showGenerator={field === 'password'}
                autoComplete="off"
                placeholder={t('vault.secretFieldNew', { label: secretFieldLabel(field) })}
                testId={`draft-secret-${field}`}
              />
            </div>
          ))}
        </section>

        {error ? (
          <div className="banner banner-danger" role="alert">
            {error}
          </div>
        ) : null}

        <div className={styles.footerRow}>
          <button type="button" className="btn" onClick={() => setDiscardOpen(true)} disabled={saving}>
            {t('vault.draftDiscard')}
          </button>
          <button type="button" className="btn btn-primary" disabled={saving} onClick={() => void handleSave()}>
            {saving ? t('vault.saving') : t('vault.draftSave')}
          </button>
        </div>
      </div>

      <ConfirmDialog
        open={discardOpen}
        onOpenChange={setDiscardOpen}
        title={t('vault.draftDiscardTitle')}
        body={t('vault.draftDiscardBody')}
        confirmLabel={t('vault.draftDiscardConfirm')}
        onConfirm={() => void handleDiscard()}
        danger
        busy={discarding}
      />
    </div>
  );
}
