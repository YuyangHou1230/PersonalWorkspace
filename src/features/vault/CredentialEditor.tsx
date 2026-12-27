import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, History, MoreHorizontal, Plus, Star } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api, errorCode, errorMessage } from '@/api/client';
import type {
  CustomFieldMeta,
  CredentialKind,
  SecretFieldMeta,
  SecretInputPair,
  Source,
} from '@/api/types';
import { SourceBadge } from '@/components/Badges';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Dialog } from '@/components/Dialog';
import { ErrorState } from '@/components/ErrorState';
import { FolderSelect } from '@/components/FolderPicker';
import { SecretField } from '@/components/SecretField';
import { SecretInput } from '@/components/SecretInput';
import { SelectField } from '@/components/SelectField';
import { TagInput } from '@/components/TagInput';
import { useSecretLockGuard } from '@/hooks/useSecretLockGuard';
import { queryKeys } from '@/hooks/queryKeys';
import { t } from '@/i18n';
import { useUiStore } from '@/stores/ui';
import { formatDateTime } from '@/utils/format';
import styles from './Vault.module.css';
import {
  clearOriginalNoteCleanup,
  clearSecureNoteTransfer,
  peekOriginalNoteCleanup,
  rememberOriginalNoteCleanup,
  takeSecureNoteTransfer,
} from './secureNoteTransfer';
import {
  historyFieldLabel,
  isMetaRequired,
  isValidKind,
  kindLabel,
  metaFieldLabel,
  secretFieldLabel,
  secretFieldsForKind,
  visibleMetaFields,
  type MetaFieldKey,
} from './vaultFields';

interface MetaState {
  serviceName: string;
  username: string;
  url: string;
  bindingNote: string;
  notes: string;
  keyName: string;
  host: string;
  port: string;
  version: string;
  expiresAt: string;
  encryption: string;
  softwareId: string | null;
}

const EMPTY_META: MetaState = {
  serviceName: '',
  username: '',
  url: '',
  bindingNote: '',
  notes: '',
  keyName: '',
  host: '',
  port: '',
  version: '',
  expiresAt: '',
  encryption: '',
  softwareId: null,
};

interface CustomRow {
  rowId: string;
  key: string;
  secret: boolean;
  value: string;
  isExisting: boolean;
}

export interface CredentialEditorProps {
  credentialId?: string;
}

export function CredentialEditor({ credentialId }: CredentialEditorProps) {
  const isNew = !credentialId;
  const navigate = useNavigate();
  const capabilities = api.capabilities;
  const allowedKinds = capabilities.credentialKinds;
  const queryClient = useQueryClient();
  const addToast = useUiStore((state) => state.addToast);
  const [searchParams] = useSearchParams();
  const softwareIdParam = searchParams.get('softwareId');
  const fromNote = searchParams.get('fromNote') === '1';
  const requestedKind = searchParams.get('kind');
  const initialKind: CredentialKind = isValidKind(requestedKind, allowedKinds)
    ? requestedKind
    : (allowedKinds[0] ?? 'login');

  const [kind, setKind] = useState<CredentialKind>(initialKind);
  const [meta, setMeta] = useState<MetaState>(
    isNew && softwareIdParam && initialKind === 'license' ? { ...EMPTY_META, softwareId: softwareIdParam } : EMPTY_META,
  );
  const [folderId, setFolderId] = useState<string | null>(null);
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [favorite, setFavorite] = useState(false);
  const [customRows, setCustomRows] = useState<CustomRow[]>([]);
  const [secretValues, setSecretValues] = useState<Record<string, string>>({});
  const [modifyingFields, setModifyingFields] = useState<Record<string, boolean>>({});
  const [existingSecretFields, setExistingSecretFields] = useState<SecretFieldMeta[]>([]);
  const [createdAt, setCreatedAt] = useState('');
  const [updatedAt, setUpdatedAt] = useState('');
  const [source, setSource] = useState<Source>({ type: 'manual' });
  const [loaded, setLoaded] = useState(isNew);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [transferBanner, setTransferBanner] = useState(false);
  const [softwarePrefill, setSoftwarePrefill] = useState(false);
  const [originalNoteId, setOriginalNoteId] = useState<string | null>(null);
  const [originalDeleteOpen, setOriginalDeleteOpen] = useState(false);
  const [originalDeleting, setOriginalDeleting] = useState(false);

  const loadedIdRef = useRef<string | null>(null);
  const transferAppliedRef = useRef(false);
  const prefillAppliedRef = useRef(false);
  const pendingNoteIdRef = useRef<string | null>(null);

  const credentialQuery = useQuery({
    queryKey: queryKeys.vaultCredential(credentialId ?? 'new'),
    queryFn: () => api.credentialGet(credentialId ?? ''),
    enabled: !isNew,
  });
  const tagsQuery = useQuery({
    queryKey: queryKeys.tags,
    queryFn: async () => (await api.tagList()).tags,
    staleTime: 10_000,
  });
  const linkedSoftwareId = meta.softwareId ?? softwareIdParam;
  const linkedSoftwareQuery = useQuery({
    queryKey: queryKeys.software(linkedSoftwareId ?? 'none'),
    queryFn: () => api.softwareGet(linkedSoftwareId ?? ''),
    enabled: Boolean(linkedSoftwareId),
    retry: false,
  });
  const softwareListQuery = useQuery({
    queryKey: queryKeys.items('software', { scope: 'vault-picker' }),
    queryFn: () => api.itemList({ type: 'software', limit: 200 }),
    enabled: kind === 'license',
  });
  const historyQuery = useQuery({
    queryKey: queryKeys.vaultHistory(credentialId ?? 'none'),
    queryFn: () => api.credentialHistory(credentialId ?? ''),
    enabled: historyOpen && Boolean(credentialId),
  });

  useSecretLockGuard(() => {
    setSecretValues({});
    setModifyingFields({});
  });

  // Drop any unconsumed note-to-vault transfer when leaving the form (rule 1.2.1).
  useEffect(() => {
    return () => {
      clearSecureNoteTransfer();
    };
  }, []);

  // R3: after saving a converted secure note the original note is NOT auto-deleted;
  // surface the manual cleanup reminder on the saved credential page.
  useEffect(() => {
    if (isNew || !credentialId) {
      setOriginalNoteId(null);
      return;
    }
    setOriginalNoteId(peekOriginalNoteCleanup(credentialId));
  }, [isNew, credentialId]);

  // Secure note converted from a note: prefill title + body (consumed once from memory).
  useEffect(() => {
    if (!isNew || transferAppliedRef.current) return;
    if (!fromNote || kind !== 'secure_note') {
      transferAppliedRef.current = true;
      return;
    }
    transferAppliedRef.current = true;
    const transfer = takeSecureNoteTransfer();
    if (!transfer) return;
    pendingNoteIdRef.current = transfer.noteId;
    setMeta((prev) => ({ ...prev, serviceName: transfer.title }));
    setSecretValues({ body: transfer.body });
    setTransferBanner(true);
  }, [isNew, fromNote, kind]);

  // Prefill from a software link (/vault/new?softwareId=...).
  useEffect(() => {
    if (!isNew || prefillAppliedRef.current) return;
    const software = linkedSoftwareQuery.data?.software;
    if (!software) return;
    prefillAppliedRef.current = true;
    setMeta((prev) => ({
      ...prev,
      serviceName: prev.serviceName || software.name,
      url: prev.url || software.website,
      softwareId: software.id,
    }));
    setSoftwarePrefill(true);
  }, [isNew, linkedSoftwareQuery.data]);

  // Load an existing credential.
  useEffect(() => {
    if (isNew) return;
    const data = credentialQuery.data?.credential;
    if (!data || loadedIdRef.current === data.id) return;
    loadedIdRef.current = data.id;
    setKind(data.kind);
    setMeta({
      serviceName: data.serviceName,
      username: data.username,
      url: data.url,
      bindingNote: data.bindingNote,
      notes: data.notes,
      keyName: data.keyName,
      host: data.host,
      port: data.port,
      version: data.version,
      expiresAt: data.expiresAt,
      encryption: data.encryption,
      softwareId: data.softwareId ?? null,
    });
    setFolderId(data.folderId);
    setTagIds(data.tagIds);
    setFavorite(data.favorite);
    setExistingSecretFields(data.secretFields);
    setCustomRows(
      data.customFields.map((cf: CustomFieldMeta) => ({
        rowId: cf.secret ? `custom:${cf.key}` : `existing:${cf.key}`,
        key: cf.key,
        secret: cf.secret,
        value: cf.value ?? '',
        isExisting: true,
      })),
    );
    setCreatedAt(data.createdAt);
    setUpdatedAt(data.updatedAt);
    setSource(data.source);
    setSecretValues({});
    setModifyingFields({});
    setLoaded(true);
  }, [credentialQuery.data, isNew]);

  const existingMeta = (field: string): SecretFieldMeta | undefined =>
    existingSecretFields.find((item) => item.field === field);

  const startModify = (field: string) => {
    setModifyingFields((prev) => ({ ...prev, [field]: true }));
    setSecretValues((prev) => ({ ...prev, [field]: '' }));
  };

  const cancelModify = (field: string) => {
    setModifyingFields((prev) => {
      const next = { ...prev };
      delete next[field];
      return next;
    });
    setSecretValues((prev) => {
      const next = { ...prev };
      delete next[field];
      return next;
    });
  };

  const addCustomRow = () => {
    setCustomRows((prev) => [
      ...prev,
      { rowId: `new-custom-${Date.now()}-${prev.length}`, key: '', secret: false, value: '', isExisting: false },
    ]);
  };

  const updateCustomRow = (rowId: string, patch: Partial<CustomRow>) => {
    setCustomRows((prev) => prev.map((row) => (row.rowId === rowId ? { ...row, ...patch } : row)));
  };

  const removeCustomRow = (rowId: string) => {
    setCustomRows((prev) => prev.filter((row) => row.rowId !== rowId));
    setSecretValues((prev) => {
      const next = { ...prev };
      delete next[rowId];
      return next;
    });
    setModifyingFields((prev) => {
      const next = { ...prev };
      delete next[rowId];
      return next;
    });
  };

  const changeKind = (nextKind: CredentialKind) => {
    if (isNew) {
      const params = new URLSearchParams();
      params.set('kind', nextKind);
      if (softwareIdParam && nextKind === 'license') params.set('softwareId', softwareIdParam);
      navigate(`/vault/new?${params.toString()}`, { replace: true });
      return;
    }
    // Existing entry: keep the raw value unless the user explicitly picks another kind.
    setKind(nextKind);
  };

  const toggleFavorite = async () => {
    const next = !favorite;
    if (isNew) {
      setFavorite(next);
      return;
    }
    try {
      await api.credentialUpdate({
        id: credentialId ?? '',
        kind,
        serviceName: meta.serviceName.trim(),
        username: meta.username,
        url: meta.url,
        bindingNote: meta.bindingNote,
        notes: meta.notes,
        keyName: meta.keyName,
        host: meta.host,
        port: meta.port,
        version: meta.version,
        expiresAt: meta.expiresAt,
        encryption: meta.encryption,
        tagIds,
        folderId,
        favorite: next,
        softwareId: meta.softwareId,
      });
      setFavorite(next);
      void queryClient.invalidateQueries({ queryKey: queryKeys.vaultCredentialsRoot });
    } catch (raw) {
      if (errorCode(raw) === 'VAULT_LOCKED') useUiStore.getState().openUnlockDialog();
      addToast({ kind: 'error', message: errorMessage(raw), persistent: true });
    }
  };

  interface Payload {
    kind: CredentialKind;
    serviceName: string;
    username: string;
    url: string;
    bindingNote: string;
    notes: string;
    keyName: string;
    host: string;
    port: string;
    version: string;
    expiresAt: string;
    encryption: string;
    tagIds: string[];
    folderId: string | null;
    favorite: boolean;
    customFields: { key: string; secret: boolean; value?: string }[];
    softwareId: string | null;
    secrets: SecretInputPair[];
  }

  const buildPayload = (): Payload | null => {
    const name = meta.serviceName.trim();
    if (!name) {
      setError(t('vault.required'));
      return null;
    }
    const seen = new Set<string>();
    for (const row of customRows) {
      const key = row.key.trim();
      if (!key || seen.has(key)) {
        setError(t('vault.customFieldKeyNeed'));
        return null;
      }
      seen.add(key);
    }
    const secrets: SecretInputPair[] = [];
    for (const field of secretFieldsForKind(kind)) {
      const value = secretValues[field];
      if (value) secrets.push({ field, value });
    }
    for (const row of customRows) {
      if (!row.secret) continue;
      const value = secretValues[row.rowId];
      if (!value) continue;
      secrets.push({ field: row.isExisting ? row.rowId : `custom:${row.key.trim()}`, value });
    }
    const customFields = customRows.map((row) =>
      row.secret ? { key: row.key.trim(), secret: true } : { key: row.key.trim(), secret: false, value: row.value },
    );
    const softwareId = meta.softwareId;
    return {
      kind,
      serviceName: name,
      username: meta.username.trim(),
      url: meta.url.trim(),
      bindingNote: meta.bindingNote,
      notes: meta.notes,
      // Fields the backend contract cannot persist are not submitted in Tauri mode.
      keyName: capabilities.credentialExtraFields ? meta.keyName.trim() : '',
      host: capabilities.credentialExtraFields ? meta.host.trim() : '',
      port: capabilities.credentialExtraFields ? meta.port.trim() : '',
      version: capabilities.credentialExtraFields ? meta.version.trim() : '',
      expiresAt: capabilities.credentialExtraFields ? meta.expiresAt : '',
      encryption: capabilities.credentialExtraFields ? meta.encryption.trim() : '',
      tagIds,
      folderId,
      favorite,
      customFields: capabilities.credentialCustomFields ? customFields : [],
      softwareId,
      secrets,
    };
  };

  const handleSave = async () => {
    if (saving) return;
    setError(null);
    const payload = buildPayload();
    if (!payload) return;
    const { secrets, ...metaPayload } = payload;
    setSaving(true);
    try {
      if (isNew) {
        const result = await api.credentialCreate({
          ...metaPayload,
          customFields: metaPayload.customFields,
          secrets,
          source: { type: 'manual' },
        });
        // Rule 1.2.1 / 8.3: clear secret form state right after the request completes.
        setSecretValues({});
        setModifyingFields({});
        await queryClient.invalidateQueries({ queryKey: queryKeys.vaultCredentialsRoot });
        await queryClient.invalidateQueries({ queryKey: queryKeys.vaultDrafts });
        const convertedNoteId = pendingNoteIdRef.current;
        pendingNoteIdRef.current = null;
        let createdMessageSent = false;
        if (convertedNoteId) {
          // R3 (revised): do NOT auto-delete or purge the original note after saving.
          // Keep it untouched and surface a manual, separately-confirmed cleanup reminder.
          rememberOriginalNoteCleanup(result.credential.id, convertedNoteId);
          addToast({ kind: 'success', message: t('vault.secureNoteSavedPending') });
          createdMessageSent = true;
        }
        // R8: /vault/new?softwareId= links the new credential to the software item.
        // If the prefill already applied and the user cleared the software selection, do not
        // re-link via the URL parameter; fall back to it only when the prefill has not loaded yet.
        const linkSoftwareId = metaPayload.softwareId ?? (prefillAppliedRef.current ? null : softwareIdParam);
        if (linkSoftwareId) {
          try {
            await api.linkAdd({ fromId: linkSoftwareId, toId: result.credential.id, relation: 'credential' });
            await queryClient.invalidateQueries({ queryKey: queryKeys.links(linkSoftwareId) });
            void queryClient.invalidateQueries({ queryKey: queryKeys.software(linkSoftwareId) });
            if (!createdMessageSent) {
              addToast({ kind: 'success', message: t('vault.createdForSoftware') });
              createdMessageSent = true;
            }
          } catch (raw) {
            addToast({
              kind: 'error',
              persistent: true,
              message: t('vault.linkedAfterCreateFailed', { message: errorMessage(raw) }),
            });
          }
        }
        if (!createdMessageSent) {
          addToast({ kind: 'success', message: t('vault.createdToast') });
        }
        navigate(`/vault/${result.credential.id}`, { replace: true });
      } else {
        const result = await api.credentialUpdate({ id: credentialId ?? '', ...metaPayload, secrets });
        setSecretValues({});
        setModifyingFields({});
        setExistingSecretFields(result.credential.secretFields);
        setCustomRows(
          result.credential.customFields.map((cf: CustomFieldMeta) => ({
            rowId: cf.secret ? `custom:${cf.key}` : `existing:${cf.key}`,
            key: cf.key,
            secret: cf.secret,
            value: cf.value ?? '',
            isExisting: true,
          })),
        );
        setUpdatedAt(result.credential.updatedAt);
        await queryClient.invalidateQueries({ queryKey: queryKeys.vaultCredentialsRoot });
        await queryClient.invalidateQueries({ queryKey: queryKeys.vaultCredential(credentialId ?? '') });
        addToast({ kind: 'success', message: t('vault.savedToast') });
      }
    } catch (raw) {
      if (errorCode(raw) === 'VAULT_LOCKED') useUiStore.getState().openUnlockDialog();
      setError(errorMessage(raw));
    } finally {
      setSaving(false);
    }
  };

  const deleteOriginalNote = async () => {
    if (!originalNoteId || !credentialId || originalDeleting) return;
    setOriginalDeleting(true);
    try {
      // Normal move-to-trash only; never auto-purge or auto-clear version history/old backups.
      await api.itemTrash({ id: originalNoteId });
      clearOriginalNoteCleanup(credentialId);
      setOriginalNoteId(null);
      setOriginalDeleteOpen(false);
      await queryClient.invalidateQueries({ queryKey: queryKeys.itemsRoot('note') });
      await queryClient.invalidateQueries({ queryKey: queryKeys.trash });
      void queryClient.invalidateQueries({ queryKey: queryKeys.note(originalNoteId) });
      addToast({ kind: 'success', message: t('vault.originalNoteTrashedToast') });
    } catch (raw) {
      if (errorCode(raw) === 'VAULT_LOCKED') useUiStore.getState().openUnlockDialog();
      addToast({ kind: 'error', message: errorMessage(raw), persistent: true });
    } finally {
      setOriginalDeleting(false);
    }
  };

  if (!isNew && (credentialQuery.isLoading || !loaded) && !credentialQuery.error) {
    return (
      <div className={styles.editorRoot}>
        <div className={styles.editorInner}>
          <div className="skeleton" style={{ height: 32, width: '40%' }} />
          <div className="skeleton" style={{ height: 220 }} />
          <div className="skeleton" style={{ height: 160 }} />
        </div>
      </div>
    );
  }

  if (!isNew && credentialQuery.error) {
    return (
      <div className={styles.editorRoot}>
        <div className={styles.editorInner}>
          <ErrorState error={credentialQuery.error} onRetry={() => void credentialQuery.refetch()} title={t('vault.notFound')} />
          <div className={styles.footerRow}>
            <button type="button" className="btn" onClick={() => navigate('/vault')}>
              {t('vault.backToList')}
            </button>
          </div>
        </div>
      </div>
    );
  }

  const softwareName = linkedSoftwareQuery.data?.software.name;
  const softwareOptions = [
    { value: '__none__', label: t('common.none') },
    ...(softwareListQuery.data?.items ?? []).map((item) => ({ value: item.id, label: item.title })),
  ];

  return (
    <div className={styles.editorRoot}>
      <div className={styles.editorInner}>
        <div className={styles.editorHeader}>
          <button type="button" className="btn btn-sm" onClick={() => navigate('/vault')}>
            <ArrowLeft size={14} aria-hidden="true" />
            {t('vault.backToList')}
          </button>
          <h1 className={styles.editorTitle}>
            {isNew ? t('vault.newTitle', { kind: kindLabel(kind) }) : t('vault.editTitle', { kind: kindLabel(kind) })}
          </h1>
          {!isNew && capabilities.credentialFavorite ? (
            <button
              type="button"
              className="btn btn-icon"
              aria-label={favorite ? t('vault.unfavorite') : t('vault.favorite')}
              title={favorite ? t('vault.unfavorite') : t('vault.favorite')}
              onClick={() => void toggleFavorite()}
            >
              <Star size={15} fill={favorite ? 'var(--warning)' : 'none'} color={favorite ? 'var(--warning)' : 'currentColor'} aria-hidden="true" />
            </button>
          ) : null}
          {!isNew ? (
            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild>
                <button type="button" className="btn btn-icon" aria-label={t('common.more')}>
                  <MoreHorizontal size={16} aria-hidden="true" />
                </button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content className="menu-content" align="end" sideOffset={4}>
                  <DropdownMenu.Item className="menu-item" onSelect={() => setHistoryOpen(true)}>
                    <History size={14} aria-hidden="true" />
                    {t('vault.menuHistory')}
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          ) : null}
        </div>

        <div className="field" style={{ maxWidth: 240 }}>
          <span className="field-label">{t('vault.kindSelectLabel')}</span>
          <SelectField
            value={kind}
            onChange={(value) => changeKind(value as CredentialKind)}
            options={(allowedKinds.includes(kind) ? allowedKinds : [...allowedKinds, kind]).map((value) => ({
              value,
              label: kindLabel(value),
            }))}
            ariaLabel={t('vault.kindSelectLabel')}
          />
        </div>

        {transferBanner ? <div className="banner banner-info">{t('vault.secureNoteFromNoteBody')}</div> : null}
        {softwarePrefill ? <div className="banner banner-info">{t('vault.newFromSoftwarePrefill')}</div> : null}
        {originalNoteId ? (
          <div className="banner banner-warning" role="status" style={{ alignItems: 'flex-start', flexWrap: 'wrap', gap: 8 }}>
            <div className="stack" style={{ gap: 4, flex: 1, minWidth: 220 }}>
              <div className="strong">{t('vault.originalNoteReminder')}</div>
              <div className="small">{t('vault.originalNoteReminderDetail')}</div>
            </div>
            <button type="button" className="btn btn-sm" onClick={() => setOriginalDeleteOpen(true)}>
              {t('vault.deleteOriginalNote')}
            </button>
          </div>
        ) : null}
        {softwareName ? (
          <div className="small muted">{t('vault.softwareLinked', { name: softwareName })}</div>
        ) : null}
        {!capabilities.credentialExtraFields || !capabilities.credentialCustomFields || !capabilities.credentialFavorite ? (
          <div className="small faint">{t('vault.fieldsLimitedHint')}</div>
        ) : null}

        {!isNew ? (
          <div className="small muted row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <SourceBadge source={source} showManual />
            <span>{t('notes.metaCreated', { time: formatDateTime(createdAt) })}</span>
            <span>{t('notes.metaUpdated', { time: formatDateTime(updatedAt) })}</span>
          </div>
        ) : null}

        <section className={styles.section}>
          <div className="strong">{t('vault.detailMeta')}</div>
          <div className={styles.formGrid}>
            {visibleMetaFields(kind, capabilities).map((key: MetaFieldKey) => {
              if (key === 'softwareId') {
                if (isNew) {
                  return (
                    <div className="field" key={key}>
                      <span className="field-label">{metaFieldLabel(kind, key)}</span>
                      <SelectField
                        value={meta.softwareId ?? '__none__'}
                        onChange={(value) =>
                          setMeta((prev) => ({ ...prev, softwareId: value === '__none__' ? null : value }))
                        }
                        options={softwareOptions}
                        ariaLabel={metaFieldLabel(kind, key)}
                      />
                    </div>
                  );
                }
                return (
                  <div className="field" key={key}>
                    <span className="field-label">{metaFieldLabel(kind, key)}</span>
                    <div className="small">{softwareName ?? t('common.none')}</div>
                  </div>
                );
              }
              const label = metaFieldLabel(kind, key);
              const value = String((meta as unknown as Record<string, unknown>)[key] ?? '');
              const setValue = (next: string) => setMeta((prev) => ({ ...prev, [key]: next }) as MetaState);
              const inputId = `cred-${key}`;
              if (key === 'expiresAt') {
                return (
                  <div className="field" key={key}>
                    <label className="field-label" htmlFor={inputId}>
                      {label}
                    </label>
                    <input
                      id={inputId}
                      className="input"
                      type="date"
                      value={value}
                      onChange={(event) => setValue(event.target.value)}
                    />
                  </div>
                );
              }
              if (key === 'notes' || key === 'bindingNote') {
                return (
                  <div className={`field ${styles.fullRow}`} key={key}>
                    <label className="field-label" htmlFor={inputId}>
                      {label}
                    </label>
                    <textarea
                      id={inputId}
                      className="textarea"
                      value={value}
                      onChange={(event) => setValue(event.target.value)}
                    />
                  </div>
                );
              }
              return (
                <div className="field" key={key}>
                  <label className="field-label" htmlFor={inputId}>
                    {label}
                    {isMetaRequired(key) ? ' *' : ''}
                  </label>
                  <input
                    id={inputId}
                    className="input"
                    value={value}
                    onChange={(event) => setValue(event.target.value)}
                    autoComplete="off"
                  />
                  {key === 'url' && kind === 'server' && !capabilities.credentialExtraFields ? (
                    <div className="small faint">{t('vault.urlServerHint')}</div>
                  ) : null}
                </div>
              );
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
          <div className="strong">{t('vault.secretFieldsTitle')}</div>
          <div className="small muted">{t('vault.secretFieldsLockedHint')}</div>
          {secretFieldsForKind(kind).map((field) => {
            const isSet = !isNew && Boolean(existingMeta(field)?.isSet);
            const modifying = Boolean(modifyingFields[field]);
            const label = secretFieldLabel(field);
            if (isSet && !modifying && credentialId) {
              return (
                <div className={styles.secretRow} key={field}>
                  <div className={styles.secretHeader}>
                    <div className={styles.secretValueBox}>
                      <SecretField credentialId={credentialId} field={field} label={label} hasValue />
                    </div>
                    <button type="button" className="btn btn-sm" onClick={() => startModify(field)}>
                      {t('vault.secretFieldModify')}
                    </button>
                  </div>
                </div>
              );
            }
            return (
              <div className={styles.secretRow} key={field}>
                <div className={styles.secretHeader}>
                  <span className="field-label" style={{ flex: 1 }}>
                    {label}
                    {isSet ? ` · ${t('vault.secretFieldSet')}` : ''}
                  </span>
                  {modifying ? (
                    <button type="button" className="btn btn-sm" onClick={() => cancelModify(field)}>
                      {t('vault.secretFieldCancelModify')}
                    </button>
                  ) : null}
                </div>
                <SecretInput
                  value={secretValues[field] ?? ''}
                  onChange={(value) => setSecretValues((prev) => ({ ...prev, [field]: value }))}
                  ariaLabel={label}
                  showGenerator={field === 'password'}
                  autoComplete="off"
                  placeholder={isSet ? t('vault.secretFieldEnterNew', { label }) : t('vault.secretFieldNew', { label })}
                  testId={`secret-input-${field}`}
                />
              </div>
            );
          })}
        </section>

        {capabilities.credentialCustomFields ? (
        <section className={styles.section}>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <div className="strong">{t('vault.customFieldsTitle')}</div>
            <button type="button" className="btn btn-sm" onClick={addCustomRow}>
              <Plus size={12} aria-hidden="true" />
              {t('vault.customFieldAdd')}
            </button>
          </div>
          {customRows.map((row) => {
            const secretIsSet =
              row.secret && row.isExisting ? Boolean(existingMeta(row.rowId)?.isSet) : false;
            const modifying = Boolean(modifyingFields[row.rowId]);
            return (
              <div className={styles.customRow} key={row.rowId}>
                <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                  <div className="field" style={{ flex: 1, minWidth: 160 }}>
                    <label className="field-label" htmlFor={`${row.rowId}-key`}>
                      {t('vault.customFieldKey')}
                    </label>
                    <input
                      id={`${row.rowId}-key`}
                      className="input"
                      value={row.key}
                      disabled={row.isExisting && row.secret}
                      onChange={(event) => updateCustomRow(row.rowId, { key: event.target.value })}
                    />
                  </div>
                  <label className="checkbox-row" style={{ alignItems: 'center', marginTop: 18 }}>
                    <input
                      type="checkbox"
                      checked={row.secret}
                      onChange={(event) => {
                        const nextSecret = event.target.checked;
                        updateCustomRow(row.rowId, { secret: nextSecret });
                        if (nextSecret !== row.secret) {
                          setSecretValues((prev) => ({ ...prev, [row.rowId]: '' }));
                        }
                      }}
                    />
                    <span>{t('vault.customFieldSecret')}</span>
                  </label>
                  <button
                    type="button"
                    className="btn btn-sm"
                    style={{ marginTop: 18 }}
                    onClick={() => removeCustomRow(row.rowId)}
                  >
                    {t('vault.customFieldRemove')}
                  </button>
                </div>
                {row.secret ? (
                  row.isExisting && secretIsSet && !modifying && credentialId ? (
                    <div className={styles.secretHeader}>
                      <div className={styles.secretValueBox}>
                        <SecretField
                          credentialId={credentialId}
                          field={row.rowId}
                          label={t('vault.customFieldValue')}
                          hasValue={secretIsSet}
                        />
                      </div>
                      <button type="button" className="btn btn-sm" onClick={() => startModify(row.rowId)}>
                        {t('vault.secretFieldModify')}
                      </button>
                    </div>
                  ) : (
                    <div className="field">
                      <div className="row" style={{ justifyContent: 'space-between' }}>
                        <span className="field-label">
                          {t('vault.customFieldValue')}
                          {row.isExisting && secretIsSet ? ` · ${t('vault.secretFieldSet')}` : ''}
                        </span>
                        {modifying ? (
                          <button type="button" className="btn btn-sm" onClick={() => cancelModify(row.rowId)}>
                            {t('vault.secretFieldCancelModify')}
                          </button>
                        ) : null}
                      </div>
                      <SecretInput
                        value={secretValues[row.rowId] ?? ''}
                        onChange={(value) => setSecretValues((prev) => ({ ...prev, [row.rowId]: value }))}
                        ariaLabel={t('vault.customFieldValue')}
                        autoComplete="off"
                        placeholder={t('vault.customFieldValue')}
                      />
                    </div>
                  )
                ) : (
                  <div className="field">
                    <label className="field-label" htmlFor={`${row.rowId}-value`}>
                      {t('vault.customFieldValue')}
                    </label>
                    <input
                      id={`${row.rowId}-value`}
                      className="input"
                      value={row.value}
                      onChange={(event) => updateCustomRow(row.rowId, { value: event.target.value })}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </section>
        ) : null}

        {error ? (
          <div className="banner banner-danger" role="alert">
            {error}
          </div>
        ) : null}

        <div className={styles.footerRow}>
          <button type="button" className="btn" onClick={() => navigate('/vault')}>
            {t('common.cancel')}
          </button>
          <button type="button" className="btn btn-primary" disabled={saving} onClick={() => void handleSave()}>
            {saving ? t('vault.saving') : t('vault.save')}
          </button>
        </div>
      </div>

      <Dialog
        open={historyOpen}
        onOpenChange={setHistoryOpen}
        title={t('vault.historyTitle')}
        footer={
          <button type="button" className="btn" onClick={() => setHistoryOpen(false)}>
            {t('common.close')}
          </button>
        }
      >
        {historyQuery.isLoading ? (
          <div className="skeleton" style={{ height: 80 }} />
        ) : historyQuery.error ? (
          <ErrorState error={historyQuery.error} onRetry={() => void historyQuery.refetch()} />
        ) : (historyQuery.data?.history ?? []).length === 0 ? (
          <div className="small muted">{t('vault.historyEmpty')}</div>
        ) : (
          <div className="stack" style={{ gap: 6 }}>
            {(historyQuery.data?.history ?? []).map((entry, index) => (
              <div key={index} className="small">
                {t('vault.historyLine', {
                  time: formatDateTime(entry.at),
                  fields: entry.fields.map(historyFieldLabel).join(t('common.benefitSeparator')),
                })}
              </div>
            ))}
          </div>
        )}
      </Dialog>

      <ConfirmDialog
        open={originalDeleteOpen}
        onOpenChange={(open) => (!open ? setOriginalDeleteOpen(false) : undefined)}
        title={t('vault.deleteOriginalNoteTitle')}
        body={t('vault.deleteOriginalNoteBody')}
        confirmLabel={t('vault.deleteOriginalNoteConfirm')}
        onConfirm={() => void deleteOriginalNote()}
        danger
        busy={originalDeleting}
      />

    </div>
  );
}
