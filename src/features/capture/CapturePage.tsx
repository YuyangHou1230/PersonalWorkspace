import * as Tabs from '@radix-ui/react-tabs';
import { useQuery } from '@tanstack/react-query';
import { KeyRound } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, errorMessage } from '@/api/client';
import type { CaptureDraft, SoftwareStatus } from '@/api/types';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { FolderSelect } from '@/components/FolderPicker';
import { KeyboardHint } from '@/components/KeyboardHint';
import { SelectField } from '@/components/SelectField';
import { TagInput } from '@/components/TagInput';
import { useFolderTree } from '@/components/FolderPicker';
import { queryKeys } from '@/hooks/queryKeys';
import { t } from '@/i18n';
import { useUiStore } from '@/stores/ui';
import styles from './CapturePage.module.css';

function hasContent(draft: CaptureDraft): boolean {
  return Boolean(
    draft.title.trim() ||
      draft.bodyMd.trim() ||
      draft.softwareName.trim() ||
      draft.website.trim() ||
      draft.purpose.trim() ||
      draft.tagIds.length > 0,
  );
}

export function CapturePage() {
  const navigate = useNavigate();
  const addToast = useUiStore((state) => state.addToast);

  const [kind, setKind] = useState<'note' | 'software'>('note');
  const [title, setTitle] = useState('');
  const [bodyMd, setBodyMd] = useState('');
  const [folderId, setFolderId] = useState<string | null>(null);
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [softwareName, setSoftwareName] = useState('');
  const [website, setWebsite] = useState('');
  const [purpose, setPurpose] = useState('');
  const [status, setStatus] = useState<SoftwareStatus>('want');

  const [saving, setSaving] = useState(false);
  const [savedMessage, setSavedMessage] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [autosaveError, setAutosaveError] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [initialized, setInitialized] = useState(false);

  const dirtyRef = useRef(false);
  const completedRef = useRef(false);
  const defaultFolderApplied = useRef(false);
  const folderIdRef = useRef(folderId);
  folderIdRef.current = folderId;

  const foldersQuery = useFolderTree('note');
  const foldersData = foldersQuery.data;
  const tagsQuery = useQuery({ queryKey: queryKeys.tags, queryFn: async () => (await api.tagList()).tags, staleTime: 10_000 });

  // Default folder: 收件箱
  useEffect(() => {
    if (!foldersData || defaultFolderApplied.current) return;
    if (folderIdRef.current !== null) {
      defaultFolderApplied.current = true;
      return;
    }
    const flat: { id: string; name: string }[] = [];
    const walk = (nodes: NonNullable<typeof foldersData>) => {
      for (const node of nodes) {
        flat.push({ id: node.id, name: node.name });
        walk(node.children);
      }
    };
    walk(foldersData);
    const inbox = flat.find((folder) => folder.name === t('folder.inbox')) ?? flat[0];
    if (inbox) setFolderId(inbox.id);
    defaultFolderApplied.current = true;
  }, [foldersData]);

  const folderName = (() => {
    if (!foldersQuery.data) return null;
    const walk = (nodes: typeof foldersQuery.data): string | null => {
      for (const node of nodes) {
        if (node.id === folderId) return node.name;
        const child = walk(node.children);
        if (child) return child;
      }
      return null;
    };
    return walk(foldersQuery.data);
  })();

  const markDirty = () => {
    dirtyRef.current = true;
  };

  // Restore prefill from clipboard or an unfinished capture draft.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const prefill = useUiStore.getState().capturePrefill;
      if (prefill !== null) {
        useUiStore.getState().setCapturePrefill(null);
        setBodyMd(prefill);
        dirtyRef.current = true;
      }
      try {
        const result = await api.captureDraftGet();
        if (cancelled) return;
        if (result.draft && prefill === null) {
          const draft = result.draft;
          setKind(draft.kind === 'software' ? 'software' : 'note');
          setTitle(draft.title);
          setBodyMd(draft.bodyMd);
          setFolderId(draft.folderId);
          defaultFolderApplied.current = true;
          setTagIds(draft.tagIds);
          setSoftwareName(draft.softwareName);
          setWebsite(draft.website);
          setPurpose(draft.purpose);
          setStatus(draft.status);
          addToast({ kind: 'info', message: t('capture.restoredNotice') });
        }
      } catch {
        // ignore restore failure; user can still type
      }
      if (!cancelled) setInitialized(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [addToast]);

  const snapshot = (): CaptureDraft => ({
    kind,
    title,
    bodyMd,
    folderId,
    tagIds,
    softwareName,
    website,
    purpose,
    status,
  });
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;

  // Auto-save plain text to the local draft every 2 seconds while unsubmitted.
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (!dirtyRef.current || completedRef.current || !initialized) return;
      const draft = snapshotRef.current();
      if (!hasContent(draft)) return;
      dirtyRef.current = false;
      api
        .captureDraftSave({ draft })
        .then(() => setAutosaveError(false))
        .catch(() => {
          dirtyRef.current = true;
          setAutosaveError(true);
        });
    }, 2000);
    return () => window.clearInterval(timer);
  }, [initialized]);

  const closePanel = () => {
    if (window.opener) window.close();
    else navigate('/');
  };

  const handleSave = async () => {
    if (saving || completedRef.current) return;
    setSaveError(null);
    if (kind === 'software' && !softwareName.trim()) {
      setSaveError(t('capture.nameRequired'));
      return;
    }
    setSaving(true);
    try {
      if (kind === 'note') {
        const firstLine = bodyMd.split('\n').find((line) => line.trim().length > 0)?.trim() ?? '';
        await api.noteCreate({
          title: title.trim() || firstLine,
          bodyMd,
          folderId,
          tagIds,
          source: { type: 'capture' },
        });
        completedRef.current = true;
        dirtyRef.current = false;
        await api.captureDraftClear().catch(() => undefined);
        setSavedMessage(t('capture.savedTo', { folder: folderName ?? t('folder.noFolder') }));
      } else {
        await api.softwareCreate({
          name: softwareName.trim(),
          website: website.trim(),
          purpose: purpose.trim(),
          status,
          source: { type: 'capture' },
        });
        completedRef.current = true;
        dirtyRef.current = false;
        await api.captureDraftClear().catch(() => undefined);
        setSavedMessage(t('capture.savedSoftware', { name: softwareName.trim() }));
      }
      window.setTimeout(closePanel, 800);
    } catch (raw) {
      setSaveError(t('capture.saveFailed', { message: errorMessage(raw) }));
    } finally {
      setSaving(false);
    }
  };

  const cancel = () => {
    if (savedMessage) return;
    if (hasContent(snapshotRef.current())) setDiscardOpen(true);
    else closePanel();
  };

  const confirmDiscard = async () => {
    completedRef.current = true;
    dirtyRef.current = false;
    try {
      await api.captureDraftClear();
    } catch {
      // ignore
    }
    setDiscardOpen(false);
    closePanel();
  };

  const saveRef = useRef<() => void>(() => undefined);
  const cancelRef = useRef<() => void>(() => undefined);
  saveRef.current = () => void handleSave();
  cancelRef.current = cancel;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey && event.key === 'Enter') {
        event.preventDefault();
        saveRef.current();
      } else if (event.key === 'Escape' && !discardOpen) {
        event.preventDefault();
        cancelRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [discardOpen]);

  const statusOptions = [
    { value: 'want', label: t('software.status.want') },
    { value: 'using', label: t('software.status.using') },
    { value: 'deprecated', label: t('software.status.deprecated') },
  ];

  return (
    <div className={styles.root}>
      <div className={styles.card}>
        <Tabs.Root
          value={kind}
          onValueChange={(value) => {
            setKind(value as 'note' | 'software');
            markDirty();
          }}
          style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, gap: 10 }}
        >
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <h1 className="section-title" style={{ marginBottom: 0 }}>
              {t('capture.title')}
            </h1>
            <Tabs.List className="tabs-list" aria-label={t('capture.typeLabel')}>
              <Tabs.Trigger className="tabs-trigger" value="note">
                {t('capture.typeNote')}
              </Tabs.Trigger>
              <Tabs.Trigger className="tabs-trigger" value="software">
                {t('capture.typeSoftware')}
              </Tabs.Trigger>
            </Tabs.List>
          </div>

          <div className={styles.body}>
            <Tabs.Content value="note" style={{ display: 'flex', flexDirection: 'column', gap: 10, outline: 'none' }}>
              <div className="field">
                <label className="field-label" htmlFor="capture-title">
                  {t('capture.noteTitle')}
                </label>
                <input
                  id="capture-title"
                  className="input"
                  value={title}
                  placeholder={t('capture.noteTitlePlaceholder')}
                  onChange={(event) => {
                    setTitle(event.target.value);
                    markDirty();
                  }}
                />
              </div>
              <div className="field" style={{ flex: 1 }}>
                <label className="field-label" htmlFor="capture-body">
                  {t('capture.noteBody')}
                </label>
                <textarea
                  id="capture-body"
                  className="textarea"
                  style={{ minHeight: 120 }}
                  value={bodyMd}
                  placeholder={t('capture.noteBodyPlaceholder')}
                  onChange={(event) => {
                    setBodyMd(event.target.value);
                    markDirty();
                  }}
                />
              </div>
              <div className="row" style={{ alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
                <div className="field" style={{ flex: 1, minWidth: 180 }}>
                  <span className="field-label">{t('capture.folder')}</span>
                  <FolderSelect
                    module="note"
                    value={folderId}
                    allowNone
                    ariaLabel={t('capture.folder')}
                    onChange={(value) => {
                      setFolderId(value);
                      defaultFolderApplied.current = true;
                      markDirty();
                    }}
                  />
                </div>
                <div className="field" style={{ flex: 1, minWidth: 200 }}>
                  <span className="field-label">{t('capture.tags')}</span>
                  <TagInput
                    value={tagIds}
                    available={tagsQuery.data ?? []}
                    onChange={(ids) => {
                      setTagIds(ids);
                      markDirty();
                    }}
                    ariaLabel={t('capture.tags')}
                  />
                </div>
              </div>
            </Tabs.Content>

            <Tabs.Content value="software" style={{ display: 'flex', flexDirection: 'column', gap: 10, outline: 'none' }}>
              <div className="field">
                <label className="field-label" htmlFor="capture-sw-name">
                  {t('capture.softwareName')}
                </label>
                <input
                  id="capture-sw-name"
                  className="input"
                  value={softwareName}
                  placeholder={t('capture.softwareNamePlaceholder')}
                  onChange={(event) => {
                    setSoftwareName(event.target.value);
                    markDirty();
                  }}
                />
              </div>
              <div className="field">
                <label className="field-label" htmlFor="capture-sw-website">
                  {t('capture.softwareWebsite')}
                </label>
                <input
                  id="capture-sw-website"
                  className="input"
                  value={website}
                  placeholder={t('capture.softwareWebsitePlaceholder')}
                  onChange={(event) => {
                    setWebsite(event.target.value);
                    markDirty();
                  }}
                />
              </div>
              <div className="field">
                <label className="field-label" htmlFor="capture-sw-purpose">
                  {t('capture.softwarePurpose')}
                </label>
                <textarea
                  id="capture-sw-purpose"
                  className="textarea"
                  value={purpose}
                  placeholder={t('capture.softwarePurposePlaceholder')}
                  onChange={(event) => {
                    setPurpose(event.target.value);
                    markDirty();
                  }}
                />
              </div>
              <div className="field" style={{ maxWidth: 220 }}>
                <span className="field-label">{t('capture.softwareStatus')}</span>
                <SelectField
                  value={status}
                  onChange={(value) => {
                    setStatus(value as SoftwareStatus);
                    markDirty();
                  }}
                  options={statusOptions}
                  ariaLabel={t('capture.softwareStatus')}
                />
              </div>
            </Tabs.Content>
          </div>

          {savedMessage ? (
            <div className="banner banner-success" role="status">
              {savedMessage}
            </div>
          ) : null}
          {saveError ? (
            <div className="banner banner-danger" role="alert">
              <span style={{ flex: 1 }}>{saveError}</span>
              <button type="button" className="btn btn-sm" onClick={() => void handleSave()}>
                {t('common.retry')}
              </button>
            </div>
          ) : null}
          {autosaveError ? <div className="small field-error">{t('capture.autosaveFailed')}</div> : null}

          <div className={styles.footer}>
            <button type="button" className="btn btn-primary" onClick={() => void handleSave()} disabled={saving || Boolean(savedMessage)}>
              {saving ? t('common.saving') : t('capture.save')}
            </button>
            <KeyboardHint keys="Ctrl+Enter" />
            <button type="button" className="btn" onClick={cancel} disabled={saving || Boolean(savedMessage)}>
              {t('capture.cancel')}
            </button>
            <KeyboardHint keys="Esc" />
          </div>
        </Tabs.Root>

        <div className={styles.vaultLinkRow}>
          <button
            type="button"
            className="btn-link small"
            style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
            onClick={() => navigate('/vault/new')}
          >
            <KeyRound size={12} aria-hidden="true" />
            {t('capture.vaultLink')}
          </button>
        </div>
      </div>

      <ConfirmDialog
        open={discardOpen}
        onOpenChange={setDiscardOpen}
        title={t('capture.discardTitle')}
        body={t('capture.discardBody')}
        confirmLabel={t('capture.discardConfirm')}
        cancelLabel={t('capture.continueEditing')}
        onConfirm={() => void confirmDiscard()}
        danger
      />
    </div>
  );
}
