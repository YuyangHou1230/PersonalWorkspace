import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  ExternalLink,
  KeyRound,
  Paperclip,
  Plus,
  Sparkles,
  Star,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { api, ApiError, errorMessage } from '@/api/client';
import type {
  LinkListResult,
  Platform,
  SensitivityLevel,
  SoftwareDetail,
  SoftwareDuplicate,
  SoftwareStatus,
  SoftwareType,
  Source,
} from '@/api/types';
import { AiMark, SensitivityBadge, SourceBadge } from '@/components/Badges';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Dialog } from '@/components/Dialog';
import { ErrorState } from '@/components/ErrorState';
import { FolderSelect } from '@/components/FolderPicker';
import { SaveIndicator } from '@/components/SaveIndicator';
import { SelectField } from '@/components/SelectField';
import { TagInput } from '@/components/TagInput';
import { queryKeys } from '@/hooks/queryKeys';
import { t } from '@/i18n';
import { useUiStore, type GlobalSaveStatus } from '@/stores/ui';
import { useVaultStore } from '@/stores/vault';
import { formatDateTime } from '@/utils/format';
import styles from './Software.module.css';

const SOFTWARE_TYPES: SoftwareType[] = ['desktop', 'web', 'extension', 'ai'];
const PLATFORMS: Platform[] = ['windows', 'macos', 'linux', 'android', 'ios', 'web'];
const STATUSES: SoftwareStatus[] = ['want', 'using', 'deprecated'];

interface FormState {
  name: string;
  softwareType: SoftwareType | '';
  website: string;
  downloadUrl: string;
  platforms: Platform[];
  category: string;
  tagIds: string[];
  purpose: string;
  pros: string;
  cons: string;
  rating: number;
  status: SoftwareStatus;
  notes: string;
  folderId: string | null;
  sensitivity: SensitivityLevel;
}

const EMPTY_FORM: FormState = {
  name: '',
  softwareType: '',
  website: '',
  downloadUrl: '',
  platforms: [],
  category: '',
  tagIds: [],
  purpose: '',
  pros: '',
  cons: '',
  rating: 0,
  status: 'want',
  notes: '',
  folderId: null,
  sensitivity: 'normal',
};

export function SoftwareEditorPage() {
  const params = useParams();
  const id = params.id;
  const isNew = !id;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const addToast = useUiStore((state) => state.addToast);
  const setGlobalSaveStatus = useUiStore((state) => state.setGlobalSaveStatus);
  const online = useUiStore((state) => state.online);
  const vaultLocked = useVaultStore((state) => state.locked);

  const softwareQuery = useQuery({
    queryKey: queryKeys.software(id ?? 'new'),
    queryFn: () => api.softwareGet(id ?? ''),
    enabled: !isNew,
    staleTime: 30_000,
  });
  const tagsQuery = useQuery({
    queryKey: queryKeys.tags,
    queryFn: async () => (await api.tagList()).tags,
    staleTime: 10_000,
  });
  const linksQuery = useQuery({
    queryKey: queryKeys.links(id ?? 'none'),
    queryFn: () => api.linkList({ itemId: id ?? '' }),
    enabled: !isNew && Boolean(id),
  });

  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const formRef = useRef(form);
  formRef.current = form;
  const [effectiveSensitivity, setEffectiveSensitivity] = useState<SensitivityLevel>('normal');
  const [sensitivityOwn, setSensitivityOwn] = useState(false);
  const [sensitivityTouched, setSensitivityTouched] = useState(false);
  const [source, setSource] = useState<Source>({ type: 'manual' });
  const [createdAt, setCreatedAt] = useState('');
  const [updatedAt, setUpdatedAt] = useState('');
  const [aiEditedAt, setAiEditedAt] = useState<string | null>(null);
  const [aiFeature, setAiFeature] = useState<SoftwareDetail['aiFeature']>(null);
  const [isDraft, setIsDraft] = useState(false);
  const [draftNote, setDraftNote] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(isNew);

  const [saveStatus, setSaveStatus] = useState<GlobalSaveStatus>('saved');
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [duplicates, setDuplicates] = useState<SoftwareDuplicate[]>([]);
  const [duplicateDismissed, setDuplicateDismissed] = useState(false);
  const [urlToOpen, setUrlToOpen] = useState<string | null>(null);
  const [conflictOpen, setConflictOpen] = useState(false);
  const [discardDraftOpen, setDiscardDraftOpen] = useState(false);
  const [draftConfirmBusy, setDraftConfirmBusy] = useState(false);
  const [linkNoteOpen, setLinkNoteOpen] = useState(false);
  const [linkNoteSearch, setLinkNoteSearch] = useState('');

  const mountedRef = useRef(true);
  const loadedRef = useRef(isNew);
  loadedRef.current = loaded;
  const isDraftRef = useRef(false);
  isDraftRef.current = isDraft;
  const versionRef = useRef(0);
  const loadedIdRef = useRef<string | null>(null);
  const savingRef = useRef(false);
  const pendingSaveRef = useRef(false);
  const dirtyRef = useRef(false);
  const saveFailedRef = useRef(false);
  const saveNowRef = useRef<(opts?: { force?: boolean }) => Promise<SoftwareDetail | null>>(async () => null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (!isNew && !isDraftRef.current && dirtyRef.current && loadedRef.current) {
        const snap = formRef.current;
        void api
          .softwareUpdate({ id: id ?? '', ...snap, version: versionRef.current })
          .catch(() => undefined);
      }
      useUiStore.getState().setGlobalSaveStatus('idle');
    };
  }, [id, isNew]);

  useEffect(() => {
    if (isNew) return;
    const data = softwareQuery.data?.software;
    if (!data) return;
    if (loadedIdRef.current === data.id) return;
    loadedIdRef.current = data.id;
    setForm({
      name: data.name,
      softwareType: data.softwareType,
      website: data.website,
      downloadUrl: data.downloadUrl,
      platforms: data.platforms,
      category: data.category,
      tagIds: data.tagIds,
      purpose: data.purpose,
      pros: data.pros,
      cons: data.cons,
      rating: data.rating,
      status: data.status,
      notes: data.notes,
      folderId: data.folderId,
      sensitivity: data.sensitivityOwn ? data.sensitivity : data.effectiveSensitivity,
    });
    setEffectiveSensitivity(data.effectiveSensitivity);
    setSensitivityOwn(Boolean(data.sensitivityOwn));
    setSource(data.source);
    setCreatedAt(data.createdAt);
    setUpdatedAt(data.updatedAt);
    setAiEditedAt(data.aiEditedAt ?? null);
    setAiFeature(data.aiFeature ?? null);
    setIsDraft(Boolean(data.isDraft));
    setDraftNote(data.draftNote ?? null);
    versionRef.current = data.version;
    dirtyRef.current = false;
    loadedIdRef.current = data.id;
    saveFailedRef.current = false;
    setLoaded(true);
    setSaveStatus('saved');
    setGlobalSaveStatus('saved');
  }, [softwareQuery.data, isNew, setGlobalSaveStatus]);

  useEffect(() => {
    if (!isNew) return;
    setLoaded(true);
    setGlobalSaveStatus('idle');
  }, [isNew, setGlobalSaveStatus]);

  const patchForm = (partial: Partial<FormState>, mark = true) => {
    setForm((prev) => ({ ...prev, ...partial }));
    if (mark) {
      dirtyRef.current = true;
      if (!isNew && !isDraft) {
        setSaveStatus('saving');
        setGlobalSaveStatus('saving');
      }
    }
  };

  const saveNow = useCallback(
    async (opts?: { force?: boolean }): Promise<SoftwareDetail | null> => {
      if (isNew || isDraft) return null;
      if (!loaded) return null;
      if (!dirtyRef.current && !opts?.force) return null;
      if (savingRef.current) {
        pendingSaveRef.current = true;
        return null;
      }
      const snap = formRef.current;
      if (!snap.name.trim()) {
        setFormError(t('software.nameRequired'));
        setSaveStatus('error');
        setGlobalSaveStatus('error');
        saveFailedRef.current = true;
        return null;
      }
      savingRef.current = true;
      setSaveStatus('saving');
      setGlobalSaveStatus('saving');
      try {
        const result = await api.softwareUpdate({
          id: id ?? '',
          ...snap,
          version: versionRef.current,
        });
        versionRef.current = result.software.version;
        queryClient.setQueryData(queryKeys.software(id ?? ''), result);
        void queryClient.invalidateQueries({ queryKey: queryKeys.itemsRoot('software') });
        if (!mountedRef.current) return result.software;
        const unchanged = JSON.stringify(formRef.current) === JSON.stringify(snap);
        if (unchanged) {
          dirtyRef.current = false;
          saveFailedRef.current = false;
          setSaveStatus('saved');
          setGlobalSaveStatus('saved');
        }
        setUpdatedAt(result.software.updatedAt);
        setEffectiveSensitivity(result.software.effectiveSensitivity);
        setSensitivityOwn(Boolean(result.software.sensitivityOwn));
        setAiEditedAt(result.software.aiEditedAt ?? null);
        setAiFeature(result.software.aiFeature ?? null);
        return result.software;
      } catch (raw) {
        if (mountedRef.current) {
          const err = ApiError.from(raw);
          saveFailedRef.current = true;
          setSaveStatus('error');
          setGlobalSaveStatus('error');
          if (err.code === 'VERSION_CONFLICT') {
            setConflictOpen(true);
          } else {
            addToast({
              kind: 'error',
              persistent: true,
              message: t('software.autosaveFailedToast'),
              actionLabel: t('common.retry'),
              onAction: () => {
                void saveNowRef.current({ force: true });
              },
            });
          }
        }
        return null;
      } finally {
        savingRef.current = false;
        if (pendingSaveRef.current && !saveFailedRef.current) {
          pendingSaveRef.current = false;
          window.setTimeout(() => {
            void saveNowRef.current({ force: true });
          }, 0);
        }
      }
    },
    [id, isNew, isDraft, loaded, queryClient, addToast, setGlobalSaveStatus],
  );
  saveNowRef.current = saveNow;

  useEffect(() => {
    if (isNew || isDraft || !loaded || !dirtyRef.current || conflictOpen) return;
    const timer = window.setTimeout(() => {
      void saveNow();
    }, 2000);
    return () => window.clearTimeout(timer);
  }, [form, loaded, isNew, isDraft, conflictOpen, saveNow]);

  useEffect(() => {
    const onBlur = () => {
      if (!isNew && !isDraft && dirtyRef.current && loaded) void saveNow({ force: true });
    };
    window.addEventListener('blur', onBlur);
    return () => window.removeEventListener('blur', onBlur);
  }, [isNew, isDraft, loaded, saveNow]);

  useEffect(() => {
    const onSaveEvent = () => {
      if (isNew || isDraft || !loaded) return;
      if (dirtyRef.current) void saveNowRef.current({ force: true });
      else useUiStore.getState().addToast({ kind: 'info', message: t('common.saved') });
    };
    window.addEventListener('app:save', onSaveEvent);
    return () => window.removeEventListener('app:save', onSaveEvent);
  }, [isNew, isDraft, loaded]);

  const runDuplicateCheck = async () => {
    const current = formRef.current;
    if (!current.name.trim() && !current.website.trim()) return;
    try {
      const result = await api.softwareCheckDuplicate({
        name: current.name.trim() || undefined,
        website: current.website.trim() || undefined,
        excludeId: isNew ? undefined : id,
      });
      if (result.duplicates.length > 0) {
        setDuplicates(result.duplicates);
        setDuplicateDismissed(false);
      } else {
        setDuplicates([]);
      }
    } catch {
      // duplicate check is advisory; ignore transient failure
    }
  };

  const openUrl = async () => {
    if (!urlToOpen) return;
    const url = urlToOpen;
    setUrlToOpen(null);
    try {
      await api.openExternal({ url });
    } catch (error) {
      addToast({ kind: 'error', message: errorMessage(error), persistent: true });
    }
  };

  const changeSensitivity = async (level: SensitivityLevel) => {
    patchForm({ sensitivity: level });
    setSensitivityTouched(true);
    if (isNew) return;
    try {
      const result = await api.itemSetSensitivity({ id: id ?? '', sensitivity: level });
      setEffectiveSensitivity(result.effectiveSensitivity);
      setSensitivityOwn(Boolean(result.sensitivityOwn));
      void queryClient.invalidateQueries({ queryKey: queryKeys.itemsRoot('software') });
    } catch (error) {
      addToast({ kind: 'error', message: errorMessage(error), persistent: true });
    }
  };

  const handleCreate = async () => {
    const current = formRef.current;
    if (!current.name.trim()) {
      setFormError(t('software.nameRequired'));
      return;
    }
    setBusy(true);
    setFormError(null);
    try {
      const result = await api.softwareCreate({
        name: current.name.trim(),
        softwareType: current.softwareType,
        website: current.website.trim(),
        downloadUrl: current.downloadUrl.trim(),
        platforms: current.platforms,
        category: current.category.trim(),
        tagIds: current.tagIds,
        purpose: current.purpose,
        pros: current.pros,
        cons: current.cons,
        rating: current.rating,
        status: current.status,
        notes: current.notes,
        folderId: current.folderId,
        sensitivity: sensitivityTouched ? current.sensitivity : undefined,
      });
      await queryClient.invalidateQueries({ queryKey: queryKeys.itemsRoot('software') });
      addToast({ kind: 'success', message: t('software.createdToast', { name: result.software.name }) });
      navigate(`/software/${result.software.id}`, { replace: true });
    } catch (error) {
      setFormError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const confirmDraft = async () => {
    if (!id) return;
    const current = formRef.current;
    if (!current.name.trim()) {
      addToast({ kind: 'error', message: t('software.nameRequired'), persistent: true });
      return;
    }
    setDraftConfirmBusy(true);
    try {
      if (dirtyRef.current) {
        const updated = await api.softwareUpdate({ id, ...current, version: versionRef.current });
        versionRef.current = updated.software.version;
        dirtyRef.current = false;
      }
      await api.draftConfirm({ kind: 'software', id });
      setIsDraft(false);
      dirtyRef.current = false;
      saveFailedRef.current = false;
      setSaveStatus('saved');
      setGlobalSaveStatus('saved');
      const fresh = await api.softwareGet(id);
      queryClient.setQueryData(queryKeys.software(id), fresh);
      versionRef.current = fresh.software.version;
      setUpdatedAt(fresh.software.updatedAt);
      void queryClient.invalidateQueries({ queryKey: queryKeys.drafts('software') });
      void queryClient.invalidateQueries({ queryKey: queryKeys.itemsRoot('software') });
      void queryClient.invalidateQueries({ queryKey: queryKeys.links(id) });
      addToast({ kind: 'success', message: t('software.draftConfirmedToast') });
    } catch (error) {
      addToast({ kind: 'error', message: errorMessage(error), persistent: true });
    } finally {
      setDraftConfirmBusy(false);
    }
  };

  const discardDraft = async () => {
    if (!id) return;
    try {
      await api.draftDiscard({ kind: 'software', id });
      void queryClient.invalidateQueries({ queryKey: queryKeys.drafts('software') });
      void queryClient.invalidateQueries({ queryKey: queryKeys.itemsRoot('software') });
      addToast({ kind: 'success', message: t('software.draftDiscardedToast') });
      navigate('/software');
    } catch (error) {
      addToast({ kind: 'error', message: errorMessage(error), persistent: true });
    }
  };

  const resolveKeepMine = async () => {
    if (!id) return;
    try {
      const latest = await api.softwareGet(id);
      const result = await api.softwareUpdate({ id, ...formRef.current, version: latest.software.version });
      versionRef.current = result.software.version;
      queryClient.setQueryData(queryKeys.software(id), result);
      dirtyRef.current = false;
      saveFailedRef.current = false;
      setSaveStatus('saved');
      setGlobalSaveStatus('saved');
      setConflictOpen(false);
      setUpdatedAt(result.software.updatedAt);
      addToast({ kind: 'success', message: t('common.saved') });
    } catch (error) {
      addToast({ kind: 'error', message: errorMessage(error), persistent: true });
    }
  };

  const resolveReload = async () => {
    if (!id) return;
    try {
      const latest = await api.softwareGet(id);
      const data = latest.software;
      loadedIdRef.current = data.id;
      setForm({
        name: data.name,
        softwareType: data.softwareType,
        website: data.website,
        downloadUrl: data.downloadUrl,
        platforms: data.platforms,
        category: data.category,
        tagIds: data.tagIds,
        purpose: data.purpose,
        pros: data.pros,
        cons: data.cons,
        rating: data.rating,
        status: data.status,
        notes: data.notes,
        folderId: data.folderId,
        sensitivity: data.sensitivityOwn ? data.sensitivity : data.effectiveSensitivity,
      });
      setEffectiveSensitivity(data.effectiveSensitivity);
      setSensitivityOwn(Boolean(data.sensitivityOwn));
      setUpdatedAt(data.updatedAt);
      versionRef.current = data.version;
      dirtyRef.current = false;
      saveFailedRef.current = false;
      setSaveStatus('saved');
      setGlobalSaveStatus('saved');
      setConflictOpen(false);
    } catch (error) {
      addToast({ kind: 'error', message: errorMessage(error), persistent: true });
    }
  };

  // ---- related links --------------------------------------------------------
  const createUsageNote = async () => {
    if (!id) return;
    try {
      const created = await api.noteCreate({ title: t('software.linkNoteDefaultTitle', { name: formRef.current.name }) });
      await api.linkAdd({ fromId: id, toId: created.note.id, relation: 'note' });
      void queryClient.invalidateQueries({ queryKey: queryKeys.links(id) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.itemsRoot('note') });
      addToast({ kind: 'success', message: t('software.linkedNoteCreated') });
      navigate(`/notes/${created.note.id}`);
    } catch (error) {
      addToast({ kind: 'error', message: errorMessage(error), persistent: true });
    }
  };

  const linkExistingNote = async (noteId: string) => {
    if (!id) return;
    try {
      await api.linkAdd({ fromId: id, toId: noteId, relation: 'note' });
      void queryClient.invalidateQueries({ queryKey: queryKeys.links(id) });
      setLinkNoteOpen(false);
      addToast({ kind: 'success', message: t('software.noteLinked') });
    } catch (error) {
      addToast({ kind: 'error', message: errorMessage(error), persistent: true });
    }
  };

  const unlinkNote = async (noteId: string) => {
    if (!id) return;
    try {
      await api.linkRemove({ fromId: id, toId: noteId });
      void queryClient.invalidateQueries({ queryKey: queryKeys.links(id) });
      addToast({ kind: 'success', message: t('software.unlinkedToast') });
    } catch (error) {
      addToast({ kind: 'error', message: errorMessage(error), persistent: true });
    }
  };

  const noteSearchQuery = useQuery({
    queryKey: queryKeys.items('note', { scope: 'link-picker' }),
    queryFn: () => api.itemList({ type: 'note', sort: 'updated', limit: 100 }),
    enabled: linkNoteOpen,
  });

  const linkCandidates = (noteSearchQuery.data?.items ?? []).filter((note) =>
    !linkNoteSearch.trim() ? true : note.title.toLowerCase().includes(linkNoteSearch.trim().toLowerCase()),
  );

  if (!isNew && softwareQuery.isLoading) {
    return (
      <div className={styles.editorRoot}>
        <div className={styles.editorInner}>
          <div className="skeleton" style={{ height: 36, width: '50%' }} />
          <div className="skeleton" style={{ height: 180 }} />
          <div className="skeleton" style={{ height: 180 }} />
        </div>
      </div>
    );
  }

  if (!isNew && softwareQuery.error) {
    return (
      <div className={styles.editorRoot}>
        <div className={styles.editorInner}>
          <ErrorState error={softwareQuery.error} onRetry={() => void softwareQuery.refetch()} title={t('software.notFound')} />
          <div className="row" style={{ justifyContent: 'center' }}>
            <button type="button" className="btn" onClick={() => navigate('/software')}>
              {t('software.backToList')}
            </button>
          </div>
        </div>
      </div>
    );
  }

  const typeOptions = [
    { value: '__none__', label: t('common.none') },
    ...SOFTWARE_TYPES.map((value) => ({ value, label: t(`software.type.${value}`) })),
  ];
  const statusOptions = STATUSES.map((value) => ({ value, label: t(`software.status.${value}`) }));
  const sensitivityOptions = [
    { value: 'normal', label: t('sensitivity.normal') },
    { value: 'private', label: t('sensitivity.private') },
  ];

  const duplicate = duplicates[0];
  const links: LinkListResult | undefined = linksQuery.data;

  return (
    <div className={styles.editorRoot}>
      <div className={styles.editorInner}>
        <div className={styles.editorHeader}>
          <button type="button" className="btn btn-sm" onClick={() => navigate('/software')}>
            <ArrowLeft size={14} aria-hidden="true" />
            {t('software.backToList')}
          </button>
          <input
            className={styles.editorTitleInput}
            value={form.name}
            placeholder={t('software.namePlaceholder')}
            aria-label={t('software.nameLabel')}
            onChange={(event) => patchForm({ name: event.target.value })}
            onBlur={() => void runDuplicateCheck()}
          />
          {!isNew && !isDraft ? (
            <>
              <SaveIndicator status={saveStatus} onRetry={() => void saveNow({ force: true })} />
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  if (dirtyRef.current) void saveNow({ force: true });
                  else addToast({ kind: 'info', message: t('common.saved') });
                }}
              >
                {t('software.save')}
              </button>
            </>
          ) : null}
          {isNew ? (
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void handleCreate()}>
              {busy ? t('software.saving') : t('software.save')}
            </button>
          ) : null}
        </div>

        {isDraft ? (
          <div className="banner banner-info" style={{ flexWrap: 'wrap' }}>
            <div style={{ flex: 1, minWidth: 200 }}>
              <div className="strong">{t('software.draftBanner', { source: source.agentName ?? t('source.agent', { name: '' }) })}</div>
              {draftNote ? <div className="small muted">{draftNote}</div> : null}
            </div>
            <button type="button" className="btn btn-primary btn-sm" disabled={draftConfirmBusy} onClick={() => void confirmDraft()}>
              {t('software.draftSaveFormal')}
            </button>
            <button type="button" className="btn btn-sm" onClick={() => setDiscardDraftOpen(true)}>
              {t('software.draftDiscard')}
            </button>
          </div>
        ) : null}

        {duplicate && !duplicateDismissed ? (
          <div className="banner banner-warning" style={{ flexWrap: 'wrap' }} role="status">
            <span style={{ flex: 1 }}>
              {t('software.duplicateBanner', { name: duplicate.name, status: t(`software.status.${duplicate.status}`) })}
            </span>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => navigate(`/software/${duplicate.id}`)}
            >
              {t('software.duplicateOpen')}
            </button>
            <button type="button" className="btn btn-sm" onClick={() => setDuplicateDismissed(true)}>
              {t('software.duplicateContinue')}
            </button>
          </div>
        ) : null}

        {formError ? (
          <div className="banner banner-danger" role="alert">
            {formError}
          </div>
        ) : null}

        <div className={styles.metaLine}>
          <SourceBadge source={source} showManual />
          <SensitivityBadge
            level={effectiveSensitivity}
            own={sensitivityOwn}
            inheritedFrom={!sensitivityOwn ? t('folder.allSoftware') : null}
          />
          <AiMark editedAt={aiEditedAt} feature={aiFeature} />
          {createdAt ? <span>{t('notes.metaCreated', { time: formatDateTime(createdAt) })}</span> : null}
          {updatedAt ? <span>{t('notes.metaUpdated', { time: formatDateTime(updatedAt) })}</span> : null}
          <button
            type="button"
            className="btn btn-sm"
            disabled
            title={online ? t('software.aiComingSoon') : t('software.aiDisabledOffline')}
          >
            <Sparkles size={12} aria-hidden="true" />
            {t('software.aiFill')}
            <span className="badge badge-muted">{t('software.aiComingSoon')}</span>
          </button>
        </div>

        <section className={styles.section}>
          <div className="strong">{t('software.basicSection')}</div>
          <div className={styles.formGrid}>
            <div className="field">
              <label className="field-label" htmlFor="sw-name">
                {t('software.nameLabel')}
              </label>
              <input
                id="sw-name"
                className="input"
                value={form.name}
                placeholder={t('software.namePlaceholder')}
                onChange={(event) => patchForm({ name: event.target.value })}
                onBlur={() => void runDuplicateCheck()}
              />
            </div>
            <div className="field">
              <span className="field-label">{t('software.typeLabel')}</span>
              <SelectField
                value={form.softwareType || '__none__'}
                onChange={(value) =>
                  patchForm({ softwareType: value === '__none__' ? '' : (value as SoftwareType) })
                }
                options={typeOptions}
                ariaLabel={t('software.typeLabel')}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="sw-website">
                {t('software.websiteLabel')}
              </label>
              <div className="row">
                <input
                  id="sw-website"
                  className="input"
                  value={form.website}
                  placeholder={t('software.websitePlaceholder')}
                  onChange={(event) => patchForm({ website: event.target.value })}
                  onBlur={() => void runDuplicateCheck()}
                />
                {form.website.trim() ? (
                  <button
                    type="button"
                    className="btn btn-sm"
                    aria-label={t('software.openWebsiteAria')}
                    onClick={() => setUrlToOpen(form.website.trim())}
                  >
                    <ExternalLink size={13} aria-hidden="true" />
                    {t('software.websiteOpen')}
                  </button>
                ) : null}
              </div>
            </div>
            <div className="field">
              <label className="field-label" htmlFor="sw-download">
                {t('software.downloadLabel')}
              </label>
              <div className="row">
                <input
                  id="sw-download"
                  className="input"
                  value={form.downloadUrl}
                  placeholder={t('software.websitePlaceholder')}
                  onChange={(event) => patchForm({ downloadUrl: event.target.value })}
                />
                {form.downloadUrl.trim() ? (
                  <button type="button" className="btn btn-sm" onClick={() => setUrlToOpen(form.downloadUrl.trim())}>
                    <ExternalLink size={13} aria-hidden="true" />
                    {t('software.downloadOpen')}
                  </button>
                ) : null}
              </div>
            </div>
            <div className="field">
              <span className="field-label">{t('software.platformsLabel')}</span>
              <div className={styles.platformsRow} role="group" aria-label={t('software.platformsAria')}>
                {PLATFORMS.map((platform) => (
                  <label key={platform} className="checkbox-row" style={{ alignItems: 'center' }}>
                    <input
                      type="checkbox"
                      checked={form.platforms.includes(platform)}
                      onChange={(event) => {
                        const next = event.target.checked
                          ? [...form.platforms, platform]
                          : form.platforms.filter((item) => item !== platform);
                        patchForm({ platforms: next });
                      }}
                    />
                    <span>{t(`software.platform.${platform}`)}</span>
                  </label>
                ))}
              </div>
            </div>
            <div className="field">
              <label className="field-label" htmlFor="sw-category">
                {t('software.categoryLabel')}
              </label>
              <input
                id="sw-category"
                className="input"
                value={form.category}
                placeholder={t('software.categoryPlaceholder')}
                onChange={(event) => patchForm({ category: event.target.value })}
              />
            </div>
            <div className="field">
              <span className="field-label">{t('software.tagsLabel')}</span>
              <TagInput
                value={form.tagIds}
                onChange={(ids) => patchForm({ tagIds: ids })}
                available={tagsQuery.data ?? []}
                ariaLabel={t('software.tagsLabel')}
              />
            </div>
            <div className="field">
              <span className="field-label">{t('software.folderLabel')}</span>
              <FolderSelect
                module="software"
                value={form.folderId}
                allowNone
                ariaLabel={t('software.folderLabel')}
                onChange={(value) => patchForm({ folderId: value })}
              />
            </div>
            <div className="field">
              <span className="field-label">{t('software.sensitivityLabel')}</span>
              <SelectField
                value={form.sensitivity}
                onChange={(value) => void changeSensitivity(value as SensitivityLevel)}
                options={sensitivityOptions}
                ariaLabel={t('software.sensitivityLabel')}
              />
              {!isNew ? (
                <div className="small faint">
                  {t('folder.effectiveSensitivity', { level: t(`sensitivity.${effectiveSensitivity}`) })}
                </div>
              ) : null}
            </div>
            <div className="field">
              <span className="field-label">{t('software.statusLabel')}</span>
              <SelectField
                value={form.status}
                onChange={(value) => patchForm({ status: value as SoftwareStatus })}
                options={statusOptions}
                ariaLabel={t('software.statusLabel')}
              />
            </div>
            <div className="field">
              <span className="field-label">{t('software.ratingLabel')}</span>
              <div className={styles.starsRow} role="group" aria-label={t('software.ratingStarsAria')}>
                {[1, 2, 3, 4, 5].map((value) => (
                  <button
                    key={value}
                    type="button"
                    className={`${styles.starBtn} ${value <= form.rating ? styles.starBtnActive : ''}`}
                    aria-label={t('software.ratingAria', { n: value })}
                    aria-pressed={value <= form.rating}
                    onClick={() => patchForm({ rating: form.rating === value ? 0 : value })}
                  >
                    <Star size={18} fill={value <= form.rating ? 'var(--warning)' : 'none'} aria-hidden="true" />
                  </button>
                ))}
                <span className="small muted">{form.rating}</span>
                {form.rating > 0 ? (
                  <button type="button" className="btn btn-sm" onClick={() => patchForm({ rating: 0 })}>
                    {t('software.ratingClear')}
                  </button>
                ) : null}
              </div>
            </div>
            <div className={`field ${styles.formGridFull}`}>
              <label className="field-label" htmlFor="sw-purpose">
                {t('software.purposeLabel')}
              </label>
              <textarea
                id="sw-purpose"
                className="textarea"
                value={form.purpose}
                placeholder={t('software.purposePlaceholder')}
                onChange={(event) => patchForm({ purpose: event.target.value })}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="sw-pros">
                {t('software.prosLabel')}
              </label>
              <textarea
                id="sw-pros"
                className="textarea"
                value={form.pros}
                onChange={(event) => patchForm({ pros: event.target.value })}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="sw-cons">
                {t('software.consLabel')}
              </label>
              <textarea
                id="sw-cons"
                className="textarea"
                value={form.cons}
                onChange={(event) => patchForm({ cons: event.target.value })}
              />
            </div>
          </div>
        </section>

        <section className={styles.section}>
          <div className="strong">{t('software.notesSection')}</div>
          <div className="field">
            <label className="field-label" htmlFor="sw-notes">
              {t('software.notesLabel')}
            </label>
            <textarea
              id="sw-notes"
              className="textarea"
              style={{ minHeight: 90 }}
              value={form.notes}
              onChange={(event) => patchForm({ notes: event.target.value })}
            />
          </div>
        </section>

        {!isNew && !isDraft ? (
          <section className={styles.section}>
            <div className="strong">{t('software.relatedSection')}</div>

            <div>
              <div className={styles.sectionHead}>
                <span className="field-label">{t('software.linkNotesTitle')}</span>
                <div className="row" style={{ gap: 6 }}>
                  <button type="button" className="btn btn-sm" onClick={() => void createUsageNote()}>
                    <Plus size={12} aria-hidden="true" />
                    {t('software.newNote')}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      setLinkNoteSearch('');
                      setLinkNoteOpen(true);
                    }}
                  >
                    {t('software.linkExistingNote')}
                  </button>
                </div>
              </div>
              {linksQuery.isLoading ? (
                <div className="skeleton" style={{ height: 36 }} />
              ) : (links?.notes ?? []).length === 0 ? (
                <div className="small muted">{t('software.linkNotesEmpty')}</div>
              ) : (
                (links?.notes ?? []).map((note) => (
                  <div key={note.id} className={styles.linkRow}>
                    <button
                      type="button"
                      className="btn-link"
                      style={{ flex: 1, textAlign: 'left', border: 'none', background: 'transparent' }}
                      onClick={() => navigate(`/notes/${note.id}`)}
                    >
                      {note.title || t('notes.untitled')}
                    </button>
                    <span className="small faint">{formatDateTime(note.updatedAt)}</span>
                    <button type="button" className="btn btn-sm" onClick={() => void unlinkNote(note.id)}>
                      {t('software.unlinkNote')}
                    </button>
                  </div>
                ))
              )}
            </div>

            <div>
              <div className={styles.sectionHead}>
                <span className="field-label">{t('software.linkCredentialsTitle')}</span>
              </div>
              {vaultLocked || links?.credentialsLocked ? (
                <div className="stack" style={{ gap: 4 }}>
                  <div>{t('software.linkCredentialsLocked')}</div>
                  <div className="small muted">{t('software.linkCredentialsLockedHint')}</div>
                </div>
              ) : (
                <>
                  {(links?.credentials ?? []).length === 0 ? (
                    <div className="small muted">{t('software.linkCredentialsEmpty')}</div>
                  ) : (
                    (links?.credentials ?? []).map((cred) => (
                      <div key={cred.id} className={styles.linkRow}>
                        <KeyRound size={14} aria-hidden="true" />
                        <span className="strong">{cred.serviceName}</span>
                        <span className="small muted" style={{ flex: 1 }}>
                          {cred.username || t('vault.noUsername')}
                        </span>
                        <button type="button" className="btn btn-sm" onClick={() => navigate(`/vault/${cred.id}`)}>
                          {t('software.openCredential')}
                        </button>
                      </div>
                    ))
                  )}
                  <div style={{ marginTop: 8 }}>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => navigate(`/vault/new?softwareId=${id ?? ''}`)}
                    >
                      <Plus size={12} aria-hidden="true" />
                      {t('software.newLinkedAccount')}
                    </button>
                  </div>
                </>
              )}
            </div>

            <div>
              <div className={styles.sectionHead}>
                <span className="field-label">{t('software.relatedSection')}</span>
              </div>
              <button
                type="button"
                className="btn-link"
                style={{ border: 'none', background: 'transparent', padding: 0 }}
                onClick={() => navigate(`/vault/new?kind=license&softwareId=${id ?? ''}`)}
              >
                {t('software.licenseLink')}
              </button>
              <div className="small muted" style={{ marginTop: 4 }}>
                {t('software.licenseHint')}
              </div>
            </div>
          </section>
        ) : null}

        {isNew ? (
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="btn" onClick={() => navigate('/software')}>
              {t('common.cancel')}
            </button>
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void handleCreate()}>
              {busy ? t('software.saving') : t('software.save')}
            </button>
          </div>
        ) : null}
      </div>

      {/* Link existing note dialog */}
      <Dialog
        open={linkNoteOpen}
        onOpenChange={setLinkNoteOpen}
        title={t('software.linkExistingNote')}
        footer={
          <button type="button" className="btn" onClick={() => setLinkNoteOpen(false)}>
            {t('common.cancel')}
          </button>
        }
      >
        <div className="stack" style={{ gap: 8 }}>
          <input
            className="input"
            value={linkNoteSearch}
            placeholder={t('software.linkNoteSearch')}
            aria-label={t('software.linkNoteSearch')}
            onChange={(event) => setLinkNoteSearch(event.target.value)}
          />
          <div style={{ maxHeight: 280, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
            {linkCandidates.length === 0 ? (
              <div className="small muted" style={{ padding: 8 }}>
                {t('software.linkNoteEmpty')}
              </div>
            ) : (
              linkCandidates.map((note) => (
                <div key={note.id} className={styles.linkRow}>
                  <Paperclip size={12} aria-hidden="true" />
                  <span className="truncate" style={{ flex: 1 }}>
                    {note.title || t('notes.untitled')}
                  </span>
                  <button type="button" className="btn btn-sm" onClick={() => void linkExistingNote(note.id)}>
                    {t('software.linkAdd')}
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      </Dialog>

      {/* External URL confirmation */}
      <ConfirmDialog
        open={urlToOpen !== null}
        onOpenChange={(open) => (!open ? setUrlToOpen(null) : undefined)}
        title={t('software.websiteOpenTitle')}
        body={t('software.websiteOpenBody', { url: urlToOpen ?? '' })}
        confirmLabel={t('common.open')}
        onConfirm={() => void openUrl()}
      />

      {/* Draft discard */}
      <ConfirmDialog
        open={discardDraftOpen}
        onOpenChange={setDiscardDraftOpen}
        title={t('software.draftDiscardTitle')}
        body={t('software.draftDiscardBody')}
        confirmLabel={t('software.draftDiscard')}
        onConfirm={() => void discardDraft()}
        danger
      />

      {/* Version conflict */}
      <Dialog
        open={conflictOpen}
        onOpenChange={(open) => (!open ? setConflictOpen(false) : undefined)}
        title={t('software.conflictTitle')}
        footer={
          <>
            <button type="button" className="btn" onClick={() => void resolveReload()}>
              {t('software.conflictReload')}
            </button>
            <button type="button" className="btn btn-primary" onClick={() => void resolveKeepMine()}>
              {t('software.conflictKeepMine')}
            </button>
          </>
        }
      >
        <div className="dialog-body">{t('software.conflictBody')}</div>
      </Dialog>
    </div>
  );
}
