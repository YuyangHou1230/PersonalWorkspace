import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Archive,
  ArrowLeft,
  Download,
  History,
  ListTree,
  Lock,
  MoreHorizontal,
  PanelLeftOpen,
  Paperclip,
  Pin,
  PinOff,
  Star,
  Trash2,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { useBlocker, useLocation, useNavigate } from 'react-router-dom';
import { api, ApiError, errorMessage } from '@/api/client';
import type {
  AiApplySuggestionRequest,
  AiField,
  AiFeature,
  AiResult,
  Attachment,
  NoteGetResult,
  SensitivityLevel,
  Source,
} from '@/api/types';
import { AiMark, SensitivityBadge, SourceBadge } from '@/components/Badges';
import { AiSendPreview } from '@/components/AiSendPreview';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Dialog } from '@/components/Dialog';
import { ErrorState } from '@/components/ErrorState';
import { FolderPicker, FolderSelect, useFolderTree } from '@/components/FolderPicker';
import { SaveIndicator } from '@/components/SaveIndicator';
import { TagInput } from '@/components/TagInput';
import type { AiApplyPayload } from '@/features/ai/AiResultDrawer';
import { setSecureNoteTransfer } from '@/features/vault/secureNoteTransfer';
import { queryKeys } from '@/hooks/queryKeys';
import { t } from '@/i18n';
import { useUiStore, type GlobalSaveStatus } from '@/stores/ui';
import { useVaultStore } from '@/stores/vault';
import { formatBytes, formatDateTime } from '@/utils/format';
import styles from './NoteEditor.module.css';
import { MarkdownEditor } from './MarkdownEditor';
import { MarkdownPreview } from './MarkdownPreview';
import { extractMarkdownHeadings, toggleMarkdownTaskAtIndex } from './markdownUtils';
import { NoteVersionDrawer } from './NoteVersionDrawer';

const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

const AI_FIELDS_BY_FEATURE: Record<AiFeature, AiField[]> = {
  summary: ['title', 'body'],
  title: ['body'],
  tags: ['title', 'body'],
  todos: ['body'],
};

function sameStringArray(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((value, index) => value === b[index]);
}

function exportSubfolderName(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  return `personal-workspace-markdown-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

function joinFsPath(base: string, name: string): string {
  const trimmed = base.replace(/[\\/]+$/, '');
  const sep = trimmed.includes('/') && !trimmed.includes('\\') ? '/' : '\\';
  return `${trimmed}${sep}${name}`;
}

export function NoteEditor({ id }: { id: string }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  // Keep the notes list view/category (e.g. ?view=favorites or ?folder=...) when returning to the list.
  const listSearchParams = new URLSearchParams(location.search);
  listSearchParams.delete('new');
  const listSearch = listSearchParams.toString();
  const listPath = listSearch ? `/notes?${listSearch}` : '/notes';
  const addToast = useUiStore((state) => state.addToast);
  const setGlobalSaveStatus = useUiStore((state) => state.setGlobalSaveStatus);
  const notesListCollapsed = useUiStore((state) => state.notesListCollapsed);
  const setNotesListCollapsed = useUiStore((state) => state.setNotesListCollapsed);
  const setAiSidebarOpen = useUiStore((state) => state.setAiSidebarOpen);
  const setAiNoteContext = useUiStore((state) => state.setAiNoteContext);
  const locked = useVaultStore((state) => state.locked);

  const noteQuery = useQuery({
    queryKey: queryKeys.note(id),
    queryFn: () => api.noteGet(id),
    staleTime: 30_000,
  });
  const foldersQuery = useFolderTree('note');
  const tagsQuery = useQuery({
    queryKey: queryKeys.tags,
    queryFn: async () => (await api.tagList()).tags,
    staleTime: 10_000,
  });
  const aiSettingsQuery = useQuery({
    queryKey: queryKeys.aiSettings,
    queryFn: () => api.aiSettingsGet(),
    staleTime: 10_000,
  });

  const [loaded, setLoaded] = useState(false);
  const [title, setTitle] = useState('');
  const [bodyMd, setBodyMd] = useState('');
  const [folderId, setFolderId] = useState<string | null>(null);
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [sensitivityOwn, setSensitivityOwn] = useState(false);
  const [effectiveSensitivity, setEffectiveSensitivity] = useState<SensitivityLevel>('normal');
  const [favorite, setFavorite] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [archived, setArchived] = useState(false);
  const [source, setSource] = useState<Source>({ type: 'manual' });
  const [createdAt, setCreatedAt] = useState('');
  const [updatedAt, setUpdatedAt] = useState('');
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [aiEditedAt, setAiEditedAt] = useState<string | null>(null);
  const [aiFeature, setAiFeature] = useState<AiFeature | null>(null);
  const mode = useUiStore((state) => state.noteViewMode);
  const setMode = useUiStore((state) => state.setNoteViewMode);
  const [tocOpen, setTocOpen] = useState(true);
  const previewPaneRef = useRef<HTMLDivElement | null>(null);
  const headings = useMemo(() => extractMarkdownHeadings(bodyMd), [bodyMd]);
  const [saveStatus, setSaveStatus] = useState<GlobalSaveStatus>('saved');
  const [dragOver, setDragOver] = useState(false);

  const [versionDrawerOpen, setVersionDrawerOpen] = useState(false);
  const [sensitivityDialogOpen, setSensitivityDialogOpen] = useState(false);
  const [secretDialogOpen, setSecretDialogOpen] = useState(false);
  const [moveDialogOpen, setMoveDialogOpen] = useState(false);
  const [moveTarget, setMoveTarget] = useState<string | null>(null);
  const [exportDialogOpen, setExportDialogOpen] = useState(false);
  const [exportTargetDir, setExportTargetDir] = useState('');
  const [exportIncludePrivate, setExportIncludePrivate] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [externalUrl, setExternalUrl] = useState<string | null>(null);
  const [attachmentToRemove, setAttachmentToRemove] = useState<Attachment | null>(null);

  const [conflictOpen, setConflictOpen] = useState(false);
  const [conflictStage, setConflictStage] = useState<'choose' | 'merge'>('choose');
  const [serverNote, setServerNote] = useState<NoteGetResult | null>(null);
  const [conflictLoading, setConflictLoading] = useState(false);
  const [mergeTitle, setMergeTitle] = useState('');
  const [mergeBody, setMergeBody] = useState('');

  const [aiPreview, setAiPreview] = useState<{ feature: AiFeature; fields: AiField[] } | null>(null);
  const [aiResult, setAiResult] = useState<AiResult | null>(null);
  const [aiNotConfiguredOpen, setAiNotConfiguredOpen] = useState(false);
  const [aiApplying, setAiApplying] = useState(false);

  const mountedRef = useRef(true);
  const versionRef = useRef(0);
  const loadedRef = useRef(false);
  const loadedIdRef = useRef<string | null>(null);
  const savingRef = useRef(false);
  const pendingSaveRef = useRef(false);
  const dirtyRef = useRef(false);
  const saveFailedRef = useRef(false);
  const snapshotRef = useRef({ title: '', bodyMd: '', folderId: null as string | null, tagIds: [] as string[] });
  snapshotRef.current = { title, bodyMd, folderId, tagIds };
  const saveNowRef = useRef<(opts?: { force?: boolean }) => Promise<NoteGetResult | null>>(async () => null);
  const runAiFeatureRef = useRef<(feature: AiFeature) => void>(() => {});
  const applyAiResultRef = useRef<(payload: AiApplyPayload) => Promise<void>>(async () => {});

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (dirtyRef.current && loadedRef.current) {
        const snap = snapshotRef.current;
        void api
          .noteUpdate({
            id,
            title: snap.title,
            bodyMd: snap.bodyMd,
            folderId: snap.folderId,
            tagIds: snap.tagIds,
            version: versionRef.current,
          })
          .catch(() => undefined);
      }
      useUiStore.getState().setGlobalSaveStatus('idle');
    };
  }, [id]);

  // Initialize local state once per note.
  useEffect(() => {
    const data = noteQuery.data;
    if (!data) return;
    if (loadedIdRef.current === id) return;
    loadedIdRef.current = id;
    const note = data.note;
    setTitle(note.title);
    setBodyMd(note.bodyMd);
    setFolderId(note.folderId);
    setTagIds(note.tagIds);
    setSensitivityOwn(Boolean(note.sensitivityOwn));
    setEffectiveSensitivity(note.effectiveSensitivity);
    setFavorite(note.favorite);
    setPinned(note.pinned);
    setArchived(note.archived);
    setSource(note.source);
    setCreatedAt(note.createdAt);
    setUpdatedAt(note.updatedAt);
    setAttachments(note.attachments);
    setAiEditedAt(note.aiEditedAt ?? null);
    setAiFeature(note.aiFeature ?? null);
    versionRef.current = data.version ?? note.version;
    dirtyRef.current = false;
    loadedRef.current = true;
    saveFailedRef.current = false;
    setLoaded(true);
    setSaveStatus('saved');
    setGlobalSaveStatus('saved');
  }, [noteQuery.data, id, setGlobalSaveStatus]);

  const markEdited = () => {
    dirtyRef.current = true;
    setSaveStatus('saving');
    setGlobalSaveStatus('saving');
  };

  const applyResultToLocal = (result: NoteGetResult) => {
    versionRef.current = result.version;
    const note = result.note;
    setUpdatedAt(note.updatedAt);
    setAttachments(note.attachments);
    setAiEditedAt(note.aiEditedAt ?? null);
    setAiFeature(note.aiFeature ?? null);
    queryClient.setQueryData(queryKeys.note(id), result);
    void queryClient.invalidateQueries({ queryKey: queryKeys.itemsRoot('note') });
  };

  const saveNow = useCallback(
    async (opts?: { force?: boolean }): Promise<NoteGetResult | null> => {
      if (!loadedRef.current) return null;
      if (!dirtyRef.current && !opts?.force) return null;
      if (savingRef.current) {
        pendingSaveRef.current = true;
        return null;
      }
      const snap = snapshotRef.current;
      savingRef.current = true;
      setSaveStatus('saving');
      setGlobalSaveStatus('saving');
      try {
        const result = await api.noteUpdate({
          id,
          title: snap.title,
          bodyMd: snap.bodyMd,
          folderId: snap.folderId,
          tagIds: snap.tagIds,
          version: versionRef.current,
        });
        versionRef.current = result.version;
        queryClient.setQueryData(queryKeys.note(id), result);
        void queryClient.invalidateQueries({ queryKey: queryKeys.itemsRoot('note') });
        if (!mountedRef.current) return result;
        const current = snapshotRef.current;
        const unchanged =
          current.title === snap.title &&
          current.bodyMd === snap.bodyMd &&
          current.folderId === snap.folderId &&
          sameStringArray(current.tagIds, snap.tagIds);
        if (unchanged) {
          dirtyRef.current = false;
          saveFailedRef.current = false;
          setSaveStatus('saved');
          setGlobalSaveStatus('saved');
        }
        setUpdatedAt(result.note.updatedAt);
        setAttachments(result.note.attachments);
        setAiEditedAt(result.note.aiEditedAt ?? null);
        setAiFeature(result.note.aiFeature ?? null);
        return result;
      } catch (raw) {
        if (mountedRef.current) {
          const err = ApiError.from(raw);
          saveFailedRef.current = true;
          setSaveStatus('error');
          setGlobalSaveStatus('error');
          if (err.code === 'VERSION_CONFLICT') {
            setConflictStage('choose');
            setConflictOpen(true);
          } else {
            addToast({
              kind: 'error',
              persistent: true,
              message: t('notes.autosaveFailedToast'),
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
    [id, queryClient, addToast, setGlobalSaveStatus],
  );
  saveNowRef.current = saveNow;

  // Autosave 2 seconds after typing stops (REQ-NOTE-03).
  useEffect(() => {
    if (!loaded || !dirtyRef.current || conflictOpen) return;
    const timer = window.setTimeout(() => {
      void saveNow();
    }, 2000);
    return () => window.clearTimeout(timer);
  }, [title, bodyMd, folderId, tagIds, loaded, conflictOpen, saveNow]);

  // Flush immediately when the window loses focus.
  useEffect(() => {
    const onBlur = () => {
      if (dirtyRef.current && loadedRef.current) void saveNow({ force: true });
    };
    window.addEventListener('blur', onBlur);
    return () => window.removeEventListener('blur', onBlur);
  }, [saveNow]);

  // Ctrl+S / topbar save action
  useEffect(() => {
    const onSaveEvent = () => {
      if (!loadedRef.current) return;
      if (dirtyRef.current) void saveNowRef.current({ force: true });
      else useUiStore.getState().addToast({ kind: 'info', message: t('notes.noSaveNeeded') });
    };
    window.addEventListener('app:save', onSaveEvent);
    return () => window.removeEventListener('app:save', onSaveEvent);
  }, []);

  // If a save failed, confirm before leaving the page (design 3.2).
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      saveFailedRef.current && nextLocation.pathname !== currentLocation.pathname,
  );

  // Esc closes the preview / version history (dialogs handle their own Esc).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (
        conflictOpen ||
        sensitivityDialogOpen ||
        secretDialogOpen ||
        moveDialogOpen ||
        exportDialogOpen ||
        externalUrl !== null ||
        attachmentToRemove !== null ||
        aiNotConfiguredOpen ||
        aiPreview !== null
      ) {
        return;
      }
      if (useUiStore.getState().aiSidebarOpen) {
        setAiSidebarOpen(false);
        return;
      }
      if (versionDrawerOpen) {
        setVersionDrawerOpen(false);
        return;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    conflictOpen,
    sensitivityDialogOpen,
    secretDialogOpen,
    moveDialogOpen,
    exportDialogOpen,
    externalUrl,
    attachmentToRemove,
    aiNotConfiguredOpen,
    aiPreview,
    setAiSidebarOpen,
    versionDrawerOpen,
  ]);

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

  const handleAiFeature = async (feature: AiFeature) => {
    let settings = aiSettingsQuery.data;
    if (!settings) {
      try {
        settings = await api.aiSettingsGet();
      } catch {
        settings = undefined;
      }
    }
    if (!settings || !settings.enabled || !settings.keySet) {
      setAiNotConfiguredOpen(true);
      return;
    }
    setAiPreview({ feature, fields: AI_FIELDS_BY_FEATURE[feature] });
  };
  runAiFeatureRef.current = (feature) => {
    void handleAiFeature(feature);
  };

  const toggleFavorite = async () => {
    const next = !favorite;
    try {
      await api.itemSetFlags({ id, favorite: next });
      setFavorite(next);
      void queryClient.invalidateQueries({ queryKey: queryKeys.itemsRoot('note') });
    } catch (error) {
      addToast({ kind: 'error', message: errorMessage(error), persistent: true });
    }
  };

  const togglePinned = async () => {
    const next = !pinned;
    try {
      await api.itemSetFlags({ id, pinned: next });
      setPinned(next);
      void queryClient.invalidateQueries({ queryKey: queryKeys.itemsRoot('note') });
    } catch (error) {
      addToast({ kind: 'error', message: errorMessage(error), persistent: true });
    }
  };

  const applySensitivity = async (level: SensitivityLevel) => {
    setSensitivityDialogOpen(false);
    if (level === 'secret') {
      setSecretDialogOpen(true);
      return;
    }
    try {
      const result = await api.itemSetSensitivity({ id, sensitivity: level });
      setEffectiveSensitivity(result.effectiveSensitivity);
      setSensitivityOwn(Boolean(result.sensitivityOwn));
      void queryClient.invalidateQueries({ queryKey: queryKeys.itemsRoot('note') });
      addToast({ kind: 'success', message: t('notes.sensitivitySet', { level: t(`sensitivity.${level}`) }) });
    } catch (error) {
      addToast({ kind: 'error', message: errorMessage(error), persistent: true });
    }
  };

  const convertToVault = () => {
    setSecretDialogOpen(false);
    if (locked) {
      useUiStore.getState().openUnlockDialog(t('notes.secretNeedsUnlock'));
      return;
    }
    setSecureNoteTransfer({ noteId: id, title: title || t('notes.untitled'), body: bodyMd });
    navigate('/vault/new?kind=secure_note&fromNote=1');
  };

  const openMoveDialog = () => {
    setMoveTarget(folderId);
    setMoveDialogOpen(true);
  };

  const confirmMove = async () => {
    try {
      await api.itemMove({ id, folderId: moveTarget });
      setFolderId(moveTarget);
      setMoveDialogOpen(false);
      void queryClient.invalidateQueries({ queryKey: queryKeys.itemsRoot('note') });
    } catch (error) {
      addToast({ kind: 'error', message: errorMessage(error), persistent: true });
    }
  };

  const toggleArchive = async () => {
    const next = !archived;
    try {
      await api.itemSetFlags({ id, archived: next });
      setArchived(next);
      void queryClient.invalidateQueries({ queryKey: queryKeys.itemsRoot('note') });
      if (next) {
        addToast({ kind: 'success', message: t('notes.archivedToast') });
        dirtyRef.current = false;
        navigate(listPath);
      }
    } catch (error) {
      addToast({ kind: 'error', message: errorMessage(error), persistent: true });
    }
  };

  const moveToTrash = async () => {
    try {
      await api.itemTrash({ id });
      dirtyRef.current = false;
      void queryClient.invalidateQueries({ queryKey: queryKeys.itemsRoot('note') });
      void queryClient.invalidateQueries({ queryKey: queryKeys.trash });
      addToast({ kind: 'success', message: t('notes.trashedToast') });
      navigate(listPath);
    } catch (error) {
      addToast({ kind: 'error', message: errorMessage(error), persistent: true });
    }
  };

  const exportMarkdown = async () => {
    try {
      const picked = await api.pickDir();
      if (!picked) return;
      // Default behavior: create a fresh subfolder under the chosen location (export target
      // must be empty or nonexistent).
      setExportTargetDir(joinFsPath(picked.path, exportSubfolderName()));
      setExportIncludePrivate(false);
      setExportDialogOpen(true);
    } catch (error) {
      addToast({ kind: 'error', message: errorMessage(error), persistent: true });
    }
  };

  const confirmExportMarkdown = async () => {
    if (exporting) return;
    const isPrivate = effectiveSensitivity !== 'normal';
    if (isPrivate && !exportIncludePrivate) return;
    setExporting(true);
    try {
      const result = await api.noteExportMarkdown(id, exportTargetDir, isPrivate);
      addToast({ kind: 'success', message: t('notes.exportedToast', { path: result.path }) });
      setExportDialogOpen(false);
    } catch (error) {
      addToast({ kind: 'error', message: errorMessage(error), persistent: true });
    } finally {
      setExporting(false);
    }
  };

  const openExternal = async () => {
    if (!externalUrl) return;
    const url = externalUrl;
    setExternalUrl(null);
    try {
      await api.openExternal({ url });
    } catch (error) {
      addToast({ kind: 'error', message: errorMessage(error), persistent: true });
    }
  };

  const handleTogglePreviewTask = (taskIndex: number) => {
    setBodyMd((prev) => {
      const next = toggleMarkdownTaskAtIndex(prev, taskIndex);
      if (next !== prev) {
        snapshotRef.current = { ...snapshotRef.current, bodyMd: next };
        markEdited();
      }
      return next;
    });
  };

  const handlePasteImage = useCallback(
    async (file: File): Promise<string | null> => {
      if (file.size > MAX_ATTACHMENT_BYTES) {
        addToast({ kind: 'error', message: t('attachment.tooLarge', { name: file.name || 'image.png' }), persistent: true });
        return null;
      }
      const extFromMime = (file.type || 'image/png').split('/')[1]?.replace(/[^a-z0-9]/gi, '') || 'png';
      const now = new Date();
      const pad = (n: number) => String(n).padStart(2, '0');
      const fallbackName = `screenshot-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}.${extFromMime}`;
      const fileName = !file.name || /^image\.(png|jpe?g|webp)$/i.test(file.name) ? fallbackName : file.name;
      try {
        const result = await api.attachmentAdd({
          itemId: id,
          name: fileName,
          size: file.size,
          contentType: file.type || 'image/png',
          file,
        });
        setAttachments((prev) => [...prev, result.attachment]);
        addToast({ kind: 'success', message: t('attachment.added', { name: result.attachment.name }) });
        return `![${result.attachment.name}](/api/attachments/${result.attachment.id})`;
      } catch (error) {
        addToast({ kind: 'error', message: errorMessage(error), persistent: true });
        return null;
      }
    },
    [id, addToast],
  );

  const scrollToHeading = useCallback((headingId: string) => {
    const container = previewPaneRef.current;
    if (!container) return;
    const target = container.querySelector<HTMLElement>(`#${headingId}`);
    target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, []);

  const addAttachmentByPick = async () => {
    try {
      const picked = await api.pickFile();
      if (!picked) return;
      if (picked.size > MAX_ATTACHMENT_BYTES) {
        addToast({ kind: 'error', message: t('attachment.tooLarge', { name: picked.name }), persistent: true });
        return;
      }
      const result = await api.attachmentAdd({ itemId: id, path: picked.path, name: picked.name, size: picked.size });
      setAttachments((prev) => [...prev, result.attachment]);
      addToast({ kind: 'success', message: t('attachment.added', { name: result.attachment.name }) });
    } catch (error) {
      addToast({ kind: 'error', message: errorMessage(error), persistent: true });
    }
  };

  const handleDrop = async (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragOver(false);
    const files = Array.from(event.dataTransfer?.files ?? []);
    for (const file of files) {
      if (file.size > MAX_ATTACHMENT_BYTES) {
        addToast({ kind: 'error', message: t('attachment.tooLarge', { name: file.name }), persistent: true });
        continue;
      }
      try {
        const result = await api.attachmentAdd({
          itemId: id,
          name: file.name,
          size: file.size,
          contentType: file.type || undefined,
          file,
        });
        setAttachments((prev) => [...prev, result.attachment]);
        addToast({ kind: 'success', message: t('attachment.added', { name: file.name }) });
      } catch (error) {
        addToast({ kind: 'error', message: errorMessage(error), persistent: true });
      }
    }
  };

  const openAttachment = async (attachment: Attachment) => {
    try {
      await api.attachmentOpen({ itemId: id, attachmentId: attachment.id });
    } catch (error) {
      addToast({
        kind: 'error',
        message: t('attachment.openFailed', { message: errorMessage(error) }),
        persistent: true,
      });
    }
  };

  const removeAttachment = async () => {
    if (!attachmentToRemove) return;
    const target = attachmentToRemove;
    try {
      await api.attachmentRemove({ itemId: id, attachmentId: target.id });
      setAttachments((prev) => prev.filter((item) => item.id !== target.id));
      setAttachmentToRemove(null);
      addToast({ kind: 'success', message: t('attachment.removed') });
    } catch (error) {
      addToast({ kind: 'error', message: errorMessage(error), persistent: true });
    }
  };

  // ---- version conflict resolution -----------------------------------------
  const loadServerNote = async (): Promise<NoteGetResult | null> => {
    setConflictLoading(true);
    try {
      const latest = await api.noteGet(id);
      setServerNote(latest);
      return latest;
    } catch (error) {
      addToast({ kind: 'error', message: errorMessage(error), persistent: true });
      return null;
    } finally {
      setConflictLoading(false);
    }
  };

  const keepMine = async () => {
    let latest = serverNote;
    if (!latest) latest = await loadServerNote();
    if (!latest) return;
    try {
      const result = await api.noteUpdate({
        id,
        title,
        bodyMd,
        folderId,
        tagIds,
        version: latest.version,
      });
      applyResultToLocal(result);
      dirtyRef.current = false;
      saveFailedRef.current = false;
      setSaveStatus('saved');
      setGlobalSaveStatus('saved');
      setConflictOpen(false);
      setConflictStage('choose');
    } catch (error) {
      addToast({ kind: 'error', message: errorMessage(error), persistent: true });
    }
  };

  const openMerge = async () => {
    const latest = serverNote ?? (await loadServerNote());
    if (!latest) return;
    setMergeTitle(title);
    setMergeBody(bodyMd);
    setConflictStage('merge');
  };

  const saveMerge = async () => {
    if (!serverNote) return;
    try {
      const result = await api.noteUpdate({
        id,
        title: mergeTitle,
        bodyMd: mergeBody,
        folderId,
        tagIds,
        version: serverNote.version,
      });
      setTitle(mergeTitle);
      setBodyMd(mergeBody);
      applyResultToLocal(result);
      dirtyRef.current = false;
      saveFailedRef.current = false;
      setSaveStatus('saved');
      setGlobalSaveStatus('saved');
      setConflictOpen(false);
      setConflictStage('choose');
      setServerNote(null);
    } catch (error) {
      addToast({ kind: 'error', message: errorMessage(error), persistent: true });
    }
  };

  // ---- AI apply -------------------------------------------------------------
  const applyAiResult = async (payload: AiApplyPayload) => {
    if (!aiResult) return;
    const feature = aiResult.feature;
    setAiApplying(true);
    try {
      // Save the current content as a version before applying AI output.
      if (dirtyRef.current) {
        const saved = await saveNow({ force: true });
        if (!saved) return;
      }
      const request: AiApplySuggestionRequest = {
        suggestionId: aiResult.id,
        itemId: id,
        baseVersion: versionRef.current,
      };
      if (feature === 'summary' && payload.summary) {
        request.appendSummary = payload.summary;
      } else if (feature === 'title' && payload.title) {
        request.title = payload.title;
      } else if (feature === 'tags' && payload.tagIds) {
        // ai_apply_suggestion takes tag names and creates missing tags at apply time.
        const names = (aiResult.tags ?? [])
          .filter((candidate) => payload.tagIds!.includes(candidate.tagId))
          .map((candidate) => candidate.name);
        if (names.length === 0) return;
        request.addTags = names;
      } else if (feature === 'todos' && payload.todos && payload.todos.length > 0) {
        request.appendTodos = payload.todos;
      } else {
        return;
      }
      const applied = await api.aiApplySuggestion(request);
      if (!applied.note) {
        addToast({ kind: 'error', message: t('notes.aiFailed'), persistent: true });
        return;
      }
      const result = applied.note;
      setTitle(result.note.title);
      setBodyMd(result.note.bodyMd);
      setTagIds(result.note.tagIds);
      applyResultToLocal(result);
      if (!result.note.aiEditedAt) setAiEditedAt(new Date().toISOString());
      setAiFeature(feature);
      dirtyRef.current = false;
      saveFailedRef.current = false;
      setSaveStatus('saved');
      setGlobalSaveStatus('saved');
      addToast({ kind: 'success', message: t('notes.aiAppliedToast') });
    } catch (raw) {
      const err = ApiError.from(raw);
      if (err.code === 'VERSION_CONFLICT') {
        saveFailedRef.current = true;
        setConflictStage('choose');
        setConflictOpen(true);
      } else {
        addToast({ kind: 'error', message: errorMessage(raw), persistent: true });
      }
    } finally {
      setAiApplying(false);
    }
  };
  applyAiResultRef.current = applyAiResult;

  // Publish active note context for the global right-side AI sidebar.
  useEffect(() => {
    if (!loaded) return;
    setAiNoteContext({
      noteId: id,
      title,
      bodyMd,
      sensitivity: effectiveSensitivity,
      result: aiResult,
      applying: aiApplying,
      onRunFeature: (feature) => runAiFeatureRef.current(feature),
      onApply: (payload) => applyAiResultRef.current(payload),
      onClearResult: () => setAiResult(null),
    });
  }, [loaded, id, title, bodyMd, effectiveSensitivity, aiResult, aiApplying, setAiNoteContext]);

  useEffect(() => {
    return () => {
      if (useUiStore.getState().aiNoteContext?.noteId === id) {
        setAiNoteContext(null);
      }
    };
  }, [id, setAiNoteContext]);

  const restoreVersion = (result: NoteGetResult) => {
    setTitle(result.note.title);
    setBodyMd(result.note.bodyMd);
    setTagIds(result.note.tagIds);
    applyResultToLocal(result);
    dirtyRef.current = false;
    saveFailedRef.current = false;
    setSaveStatus('saved');
    setGlobalSaveStatus('saved');
  };

  if (noteQuery.isLoading) {
    return (
      <div className={styles.root} style={{ padding: 16 }}>
        <div className="skeleton" style={{ height: 36, width: '60%', marginBottom: 12 }} />
        <div className="skeleton" style={{ height: 18, width: '40%', marginBottom: 24 }} />
        <div className="skeleton" style={{ flex: 1, minHeight: 120 }} />
      </div>
    );
  }

  if (noteQuery.error) {
    return (
      <div className={styles.root} style={{ padding: 16 }}>
        <ErrorState error={noteQuery.error} onRetry={() => void noteQuery.refetch()} title={t('notes.notFound')} />
        <div className="row" style={{ justifyContent: 'center' }}>
          <button type="button" className="btn" onClick={() => navigate(listPath)}>
            {t('notes.backToList')}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className={styles.root}>
      <div className={styles.header}>
        <div className={styles.titleRow}>
          <button
            type="button"
            className={`${styles.inlineIconBtn} ${styles.mobileBackBtn}`}
            aria-label={t('notes.backToList')}
            title={t('notes.backToList')}
            onClick={() => navigate(listPath)}
          >
            <ArrowLeft size={18} aria-hidden="true" />
          </button>
          {notesListCollapsed ? (
            <button
              type="button"
              className={styles.inlineIconBtn}
              aria-label={t('notes.expandList')}
              title={t('notes.expandList')}
              onClick={() => setNotesListCollapsed(false)}
            >
              <PanelLeftOpen size={17} aria-hidden="true" />
            </button>
          ) : null}
          <input
            className={styles.titleInput}
            value={title}
            placeholder={t('notes.titlePlaceholder')}
            aria-label={t('notes.titleAria')}
            onChange={(event) => {
              setTitle(event.target.value);
              markEdited();
            }}
          />
          <button
            type="button"
            className={styles.inlineIconBtn}
            aria-label={favorite ? t('notes.unfavorite') : t('notes.favorite')}
            title={favorite ? t('notes.unfavorite') : t('notes.favorite')}
            onClick={() => void toggleFavorite()}
          >
            <Star size={16} fill={favorite ? 'var(--warning)' : 'none'} color={favorite ? 'var(--warning)' : 'currentColor'} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={styles.inlineIconBtn}
            aria-label={pinned ? t('notes.unpin') : t('notes.pin')}
            title={pinned ? t('notes.unpin') : t('notes.pin')}
            onClick={() => void togglePinned()}
          >
            {pinned ? <PinOff size={16} aria-hidden="true" /> : <Pin size={16} aria-hidden="true" />}
          </button>
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <button type="button" className={styles.inlineIconBtn} aria-label={t('notes.menuMore')}>
                <MoreHorizontal size={17} aria-hidden="true" />
              </button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content className="menu-content" align="end" sideOffset={4}>
                <DropdownMenu.Item className="menu-item" onSelect={() => setVersionDrawerOpen(true)}>
                  <History size={14} aria-hidden="true" />
                  {t('notes.menuVersionHistory')}
                </DropdownMenu.Item>
                <DropdownMenu.Item className="menu-item" onSelect={() => setSensitivityDialogOpen(true)}>
                  <Lock size={14} aria-hidden="true" />
                  {t('notes.menuSensitivity')}
                </DropdownMenu.Item>
                <DropdownMenu.Item className="menu-item" onSelect={openMoveDialog}>
                  {t('notes.menuMove')}
                </DropdownMenu.Item>
                <DropdownMenu.Item className="menu-item" onSelect={() => void toggleArchive()}>
                  <Archive size={14} aria-hidden="true" />
                  {archived ? t('notes.menuUnarchive') : t('notes.menuArchive')}
                </DropdownMenu.Item>
                <DropdownMenu.Item className="menu-item" onSelect={() => void exportMarkdown()}>
                  <Download size={14} aria-hidden="true" />
                  {t('notes.menuExport')}
                </DropdownMenu.Item>
                <DropdownMenu.Separator className="menu-separator" />
                <DropdownMenu.Item className="menu-item menu-item-danger" onSelect={() => void moveToTrash()}>
                  <Trash2 size={14} aria-hidden="true" />
                  {t('notes.menuTrash')}
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        </div>

        <div className={styles.metaRow}>
          <div className={styles.folderBox}>
            <FolderSelect
              module="note"
              value={folderId}
              allowNone
              ariaLabel={t('notes.folder')}
              onChange={(value) => {
                setFolderId(value);
                markEdited();
              }}
            />
          </div>
          <div className={styles.tagsBox}>
            <TagInput
              value={tagIds}
              onChange={(next) => {
                setTagIds(next);
                markEdited();
              }}
              available={tagsQuery.data ?? []}
              ariaLabel={t('tag.label')}
            />
          </div>
          <SensitivityBadge
            level={effectiveSensitivity}
            own={sensitivityOwn}
            inheritedFrom={!sensitivityOwn ? folderName : null}
          />
          <AiMark editedAt={aiEditedAt} feature={aiFeature} />
          <div className="spacer" />
          <SaveIndicator status={saveStatus} onRetry={() => void saveNow({ force: true })} />
        </div>

        <div className={styles.metaText}>
          <SourceBadge source={source} showManual />
          <span>{t('notes.metaCreated', { time: formatDateTime(createdAt) })}</span>
          <span>{t('notes.metaUpdated', { time: formatDateTime(updatedAt) })}</span>
        </div>

        <div className={styles.toolbar}>
          <div className={styles.modeGroup} role="group" aria-label={t('notes.modeSplit')}>
            {(
              [
                ['preview', 'notes.modePreview'],
                ['split', 'notes.modeSplit'],
                ['edit', 'notes.modeEdit'],
              ] as const
            ).map(([value, labelKey]) => (
              <button
                key={value}
                type="button"
                className={`${styles.modeBtn} ${mode === value ? styles.modeBtnActive : ''}`}
                aria-pressed={mode === value}
                onClick={() => setMode(value)}
              >
                {t(labelKey)}
              </button>
            ))}
          </div>
          {mode !== 'edit' && headings.length >= 2 ? (
            <button
              type="button"
              className="btn btn-sm"
              aria-pressed={tocOpen}
              onClick={() => setTocOpen((v) => !v)}
            >
              <ListTree size={13} aria-hidden="true" />
              <span>目录 ({headings.length})</span>
            </button>
          ) : null}
        </div>
      </div>

      <div
        className={`${styles.bodyRow} ${dragOver ? styles.dragOver : ''}`}
        onDragOver={(event) => {
          event.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(event) => void handleDrop(event)}
      >
        <div className={styles.mainPane}>
          {mode !== 'preview' ? (
            <div className={styles.paneEditor}>
              <MarkdownEditor
                value={bodyMd}
                ariaLabel={t('notes.editorAria')}
                onPasteImage={handlePasteImage}
                onChange={(next) => {
                  setBodyMd(next);
                  markEdited();
                }}
              />
            </div>
          ) : null}
          {mode !== 'edit' ? (
            <div
              ref={previewPaneRef}
              className={`${styles.panePreview} ${mode === 'preview' ? styles.panePreviewFull : ''}`}
            >
              {mode === 'preview' ? (
                <div className={tocOpen && headings.length >= 2 ? styles.previewReadingLayout : styles.previewReadingInner}>
                  <div className={styles.previewReadingInner}>
                    <MarkdownPreview
                      content={bodyMd}
                      showHeadingIds
                      onToggleTask={handleTogglePreviewTask}
                      onExternalLink={(url) => setExternalUrl(url)}
                    />
                  </div>
                  {tocOpen && headings.length >= 2 ? (
                    <nav className={styles.tocRail} aria-label="文章目录">
                      <div className={styles.tocTitle}>目录</div>
                      <div className={styles.tocList}>
                        {headings.map((h) => (
                          <button
                            key={h.id}
                            type="button"
                            className={`${styles.tocItem} ${h.level === 2 ? styles.tocLevel2 : h.level === 3 ? styles.tocLevel3 : ''}`}
                            title={h.text}
                            onClick={() => scrollToHeading(h.id)}
                          >
                            {h.text}
                          </button>
                        ))}
                      </div>
                    </nav>
                  ) : null}
                </div>
              ) : (
                <>
                  {tocOpen && headings.length >= 2 ? (
                    <nav className={styles.tocInlineCard} aria-label="文章目录">
                      <div className={styles.tocTitle}>目录</div>
                      <div className={styles.tocList}>
                        {headings.map((h) => (
                          <button
                            key={h.id}
                            type="button"
                            className={`${styles.tocItem} ${h.level === 2 ? styles.tocLevel2 : h.level === 3 ? styles.tocLevel3 : ''}`}
                            title={h.text}
                            onClick={() => scrollToHeading(h.id)}
                          >
                            {h.text}
                          </button>
                        ))}
                      </div>
                    </nav>
                  ) : null}
                  <MarkdownPreview
                    content={bodyMd}
                    showHeadingIds
                    onToggleTask={handleTogglePreviewTask}
                    onExternalLink={(url) => setExternalUrl(url)}
                  />
                </>
              )}
            </div>
          ) : null}
        </div>

        {versionDrawerOpen ? (
          <NoteVersionDrawer
            noteId={id}
            currentBodyMd={bodyMd}
            onClose={() => setVersionDrawerOpen(false)}
            onRestored={restoreVersion}
            onBeforeRestore={async () => {
              if (!dirtyRef.current) return true;
              const saved = await saveNow({ force: true });
              return Boolean(saved);
            }}
          />
        ) : null}
      </div>

      <div className={styles.attachments}>
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 4 }}>
          <span className="field-label row" style={{ gap: 4 }}>
            <Paperclip size={12} aria-hidden="true" />
            {t('attachment.title')}
          </span>
          <div className="row" style={{ gap: 6 }}>
            <span className="small faint">{t('attachment.dropHint')}</span>
            <button type="button" className="btn btn-sm" onClick={() => void addAttachmentByPick()}>
              <Paperclip size={12} aria-hidden="true" />
              {t('attachment.add')}
            </button>
          </div>
        </div>
        {attachments.length === 0 ? (
          <div className="small faint">{t('attachment.empty')}</div>
        ) : (
          attachments.map((attachment) => (
            <div key={attachment.id} className={styles.attachmentRow}>
              <Paperclip size={12} aria-hidden="true" />
              <span className="truncate" style={{ flex: 1 }}>
                {attachment.name}
              </span>
              <span className="faint">{formatBytes(attachment.size)}</span>
              <button type="button" className="btn btn-sm" onClick={() => void openAttachment(attachment)}>
                {t('common.open')}
              </button>
              <button type="button" className="btn btn-sm" onClick={() => setAttachmentToRemove(attachment)}>
                {t('common.remove')}
              </button>
            </div>
          ))
        )}
      </div>

      {/* Version conflict: choose */}
      <Dialog
        open={conflictOpen && conflictStage === 'choose'}
        onOpenChange={(open) => (!open ? setConflictOpen(false) : undefined)}
        title={t('notes.conflictTitle')}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setConflictOpen(false)}>
              {t('common.cancel')}
            </button>
            <button type="button" className="btn" disabled={conflictLoading} onClick={() => void keepMine()}>
              {t('notes.conflictKeepMine')}
            </button>
            <button type="button" className="btn btn-primary" disabled={conflictLoading} onClick={() => void openMerge()}>
              {t('notes.conflictMerge')}
            </button>
          </>
        }
      >
        <div className="dialog-body">{t('notes.conflictBody')}</div>
      </Dialog>

      {/* Version conflict: merge */}
      <Dialog
        open={conflictOpen && conflictStage === 'merge'}
        onOpenChange={(open) => {
          if (!open) setConflictStage('choose');
        }}
        title={t('notes.conflictDialogTitle')}
        size="xl"
        footer={
          <>
            <button type="button" className="btn" onClick={() => setConflictStage('choose')}>
              {t('common.back')}
            </button>
            <button type="button" className="btn btn-primary" onClick={() => void saveMerge()}>
              {t('notes.conflictSaveMerge')}
            </button>
          </>
        }
      >
        <div className="stack" style={{ gap: 10 }}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <div>
              <div className="field-label" style={{ marginBottom: 4 }}>
                {t('notes.conflictMine')}
              </div>
              <pre className="code-block">{bodyMd}</pre>
            </div>
            <div>
              <div className="field-label" style={{ marginBottom: 4 }}>
                {t('notes.conflictTheirs')}
              </div>
              <pre className="code-block">{serverNote?.note.bodyMd ?? ''}</pre>
            </div>
          </div>
          <div className="field">
            <label className="field-label" htmlFor="conflict-merge-title">
              {t('notes.titleAria')}
            </label>
            <input
              id="conflict-merge-title"
              className="input"
              value={mergeTitle}
              onChange={(event) => setMergeTitle(event.target.value)}
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="conflict-merge-body">
              {t('notes.conflictMerged')}
            </label>
            <textarea
              id="conflict-merge-body"
              className="textarea"
              style={{ minHeight: 140 }}
              value={mergeBody}
              onChange={(event) => setMergeBody(event.target.value)}
            />
          </div>
        </div>
      </Dialog>

      {/* Sensitivity picker */}
      <Dialog
        open={sensitivityDialogOpen}
        onOpenChange={setSensitivityDialogOpen}
        title={t('notes.menuSensitivity')}
        footer={
          <button type="button" className="btn" onClick={() => setSensitivityDialogOpen(false)}>
            {t('common.cancel')}
          </button>
        }
      >
        <div className="stack" style={{ gap: 8 }}>
          <button type="button" className="btn" style={{ justifyContent: 'flex-start' }} onClick={() => void applySensitivity('normal')}>
            {t('sensitivity.normal')}
          </button>
          <button type="button" className="btn" style={{ justifyContent: 'flex-start' }} onClick={() => void applySensitivity('private')}>
            {t('sensitivity.private')}
          </button>
          <button type="button" className="btn" style={{ justifyContent: 'flex-start' }} onClick={() => void applySensitivity('secret')}>
            {t('sensitivity.secret')} · {t('notes.secretDialogTitle')}
          </button>
        </div>
      </Dialog>

      {/* Secret conversion */}
      <ConfirmDialog
        open={secretDialogOpen}
        onOpenChange={setSecretDialogOpen}
        title={t('notes.secretDialogTitle')}
        body={
          <div className="stack" style={{ gap: 8 }}>
            <div>{t('notes.secretDialogBody')}</div>
            <div className="small">{t('notes.secretDialogNote')}</div>
          </div>
        }
        confirmLabel={t('notes.secretDialogConfirm')}
        onConfirm={convertToVault}
      />

      {/* Move dialog */}
      <Dialog
        open={moveDialogOpen}
        onOpenChange={setMoveDialogOpen}
        title={t('notes.moveTitle')}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setMoveDialogOpen(false)}>
              {t('common.cancel')}
            </button>
            <button type="button" className="btn btn-primary" onClick={() => void confirmMove()}>
              {t('notes.moveConfirm')}
            </button>
          </>
        }
      >
        <FolderPicker module="note" value={moveTarget} allowNone onChange={setMoveTarget} />
      </Dialog>

      {/* External link confirmation */}
      <ConfirmDialog
        open={externalUrl !== null}
        onOpenChange={(open) => (!open ? setExternalUrl(null) : undefined)}
        title={t('notes.externalLinkTitle')}
        body={t('notes.externalLinkBody', { url: externalUrl ?? '' })}
        confirmLabel={t('notes.externalLinkConfirm')}
        onConfirm={() => void openExternal()}
      />

      {/* Single-note Markdown export (scoped export plan: kind=items) */}
      <Dialog
        open={exportDialogOpen}
        onOpenChange={(open) => (!open && !exporting ? setExportDialogOpen(false) : undefined)}
        title={t('notes.exportDialogTitle')}
        footer={
          <>
            <button
              type="button"
              className="btn"
              disabled={exporting}
              onClick={() => setExportDialogOpen(false)}
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={exporting || (effectiveSensitivity !== 'normal' && !exportIncludePrivate)}
              onClick={() => void confirmExportMarkdown()}
            >
              {exporting ? t('notes.exporting') : t('notes.exportConfirm')}
            </button>
          </>
        }
      >
        <div className="stack" style={{ gap: 8 }}>
          <div className="small">{t('notes.exportScopeSingle')}</div>
          <div className="small mono">{t('notes.exportTargetDir', { path: exportTargetDir })}</div>
          <div className="small faint">{t('notes.exportNewSubfolderHint')}</div>
          <div className="small faint">{t('notes.exportEmptyDirRule')}</div>
          {effectiveSensitivity !== 'normal' ? (
            <div className="banner banner-warning" style={{ alignItems: 'flex-start' }}>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={exportIncludePrivate}
                  onChange={(event) => setExportIncludePrivate(event.target.checked)}
                />
                <span>{t('notes.exportPrivateConfirm')}</span>
              </label>
            </div>
          ) : null}
        </div>
      </Dialog>

      {/* Attachment remove */}
      <ConfirmDialog
        open={attachmentToRemove !== null}
        onOpenChange={(open) => (!open ? setAttachmentToRemove(null) : undefined)}
        title={t('attachment.removeTitle', { name: attachmentToRemove?.name ?? '' })}
        body={t('attachment.removeBody')}
        confirmLabel={t('attachment.removeConfirm')}
        onConfirm={() => void removeAttachment()}
        danger
      />

      {/* AI not configured */}
      <Dialog
        open={aiNotConfiguredOpen}
        onOpenChange={setAiNotConfiguredOpen}
        title={t('notes.aiNotConfiguredTitle')}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setAiNotConfiguredOpen(false)}>
              {t('common.cancel')}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                setAiNotConfiguredOpen(false);
                navigate('/settings/ai');
              }}
            >
              {t('notes.aiGoSettings')}
            </button>
          </>
        }
      >
        <div className="dialog-body">{t('notes.aiNotConfiguredBody')}</div>
      </Dialog>

      {/* AI send preview */}
      <AiSendPreview
        open={aiPreview !== null}
        onOpenChange={(open) => {
          if (!open) setAiPreview(null);
        }}
        feature={aiPreview?.feature ?? 'summary'}
        initialFields={aiPreview?.fields ?? []}
        itemId={id}
        onSent={(result) => {
          setAiResult(result);
          setAiSidebarOpen(true);
        }}
      />

      {/* Leave page while save failed */}
      <ConfirmDialog
        open={blocker.state === 'blocked'}
        onOpenChange={(open) => {
          if (!open && blocker.state === 'blocked') blocker.reset();
        }}
        title={t('notes.leaveTitle')}
        body={t('notes.leaveBody')}
        confirmLabel={t('notes.leaveConfirm')}
        cancelLabel={t('notes.leaveStay')}
        onConfirm={() => {
          dirtyRef.current = false;
          saveFailedRef.current = false;
          if (blocker.state === 'blocked') blocker.proceed();
        }}
        danger
      />
    </div>
  );
}
