import { useQueryClient } from '@tanstack/react-query';
import {
  AppWindow,
  Check,
  CheckSquare,
  ExternalLink,
  FilePlus2,
  FileText,
  KeyRound,
  Link2,
  ShieldCheck,
  Wand2,
} from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, errorMessage } from '@/api/client';
import type { SoftwareStatus, SoftwareType, TaskPriority, TaskRepeat, TaskStatus } from '@/api/types';
import { FolderSelect } from '@/components/FolderPicker';
import { SecretInput } from '@/components/SecretInput';
import { SelectField } from '@/components/SelectField';
import { queryKeys } from '@/hooks/queryKeys';
import { useSecretLockGuard } from '@/hooks/useSecretLockGuard';
import { t } from '@/i18n';
import type { AiChatActionEntry } from '@/stores/aiChat';
import { useUiStore } from '@/stores/ui';
import { useVaultStore } from '@/stores/vault';
import { generatePassword } from '@/utils/password';
import styles from './AiSidebar.module.css';

interface AiActionCardProps {
  entry: AiChatActionEntry;
  onDone: (createdId?: string, createdRoute?: string) => void;
}

function toLocalInput(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fromLocalInput(val: string): string | null {
  if (!val.trim()) return null;
  const d = new Date(val);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function AiActionCard({ entry, onDone }: AiActionCardProps) {
  const { proposal } = entry;
  if (proposal.kind === 'create_note') return <CreateNoteActionCard entry={entry} proposal={proposal} onDone={onDone} />;
  if (proposal.kind === 'append_note') return <AppendNoteActionCard entry={entry} proposal={proposal} onDone={onDone} />;
  if (proposal.kind === 'create_task') return <CreateTaskActionCard entry={entry} proposal={proposal} onDone={onDone} />;
  if (proposal.kind === 'update_task') return <UpdateTaskActionCard entry={entry} proposal={proposal} onDone={onDone} />;
  if (proposal.kind === 'create_software') return <CreateSoftwareActionCard entry={entry} proposal={proposal} onDone={onDone} />;
  if (proposal.kind === 'update_software') return <UpdateSoftwareActionCard entry={entry} proposal={proposal} onDone={onDone} />;
  if (proposal.kind === 'link_items') return <LinkItemsActionCard entry={entry} proposal={proposal} onDone={onDone} />;
  return <SaveCredentialActionCard entry={entry} proposal={proposal} onDone={onDone} />;
}

function DoneBanner({ label, linkLabel, route }: { label: string; linkLabel: string; route?: string }) {
  const navigate = useNavigate();
  return (
    <div className={styles.actionDone}>
      <span className="row" style={{ gap: 6 }}>
        <Check size={14} color="var(--success)" aria-hidden="true" />
        <span className="strong">{label}</span>
      </span>
      {route ? (
        <button type="button" className="btn-link small row" style={{ gap: 4 }} onClick={() => navigate(route)}>
          {linkLabel}
          <ExternalLink size={11} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}

function CreateNoteActionCard({
  entry,
  proposal,
  onDone,
}: {
  entry: AiChatActionEntry;
  proposal: Extract<AiChatActionEntry['proposal'], { kind: 'create_note' }>;
  onDone: (id?: string, route?: string) => void;
}) {
  const queryClient = useQueryClient();
  const addToast = useUiStore((state) => state.addToast);
  const [title, setTitle] = useState(proposal.title);
  const [bodyMd, setBodyMd] = useState(proposal.bodyMd);
  const [folderId, setFolderId] = useState<string | null>(proposal.folderId ?? null);
  const [busy, setBusy] = useState(false);

  if (entry.status === 'done') {
    return (
      <DoneBanner
        label={t('aiChat.action.noteSaved')}
        linkLabel={t('aiChat.action.openNote')}
        route={entry.createdRoute}
      />
    );
  }

  const commit = async () => {
    if (busy || !title.trim()) return;
    setBusy(true);
    try {
      let tagIds: string[] = [];
      if (proposal.tags && proposal.tags.length > 0) {
        try {
          const ensured = await api.tagEnsure({ names: proposal.tags });
          tagIds = ensured.tags.map((tag) => tag.id);
        } catch {
          // ignore tag creation error and still save note
        }
      }
      const created = await api.noteCreate({
        title: title.trim(),
        bodyMd,
        folderId,
        tagIds,
      });
      await queryClient.invalidateQueries({ queryKey: queryKeys.itemsRoot('note') });
      await queryClient.invalidateQueries({ queryKey: queryKeys.tags });
      const route = `/notes/${created.note.id}`;
      addToast({ kind: 'success', message: t('aiChat.action.noteSaved') });
      onDone(created.note.id, route);
    } catch (raw) {
      addToast({ kind: 'error', message: errorMessage(raw), persistent: true });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={styles.actionCard} data-testid="ai-action-create-note">
      <div className={styles.actionHead}>
        <FilePlus2 size={14} color="var(--primary)" aria-hidden="true" />
        <span className="strong">{t('aiChat.action.createNote')}</span>
      </div>
      <input
        className="input input-sm"
        value={title}
        aria-label={t('notes.titleAria')}
        onChange={(e) => setTitle(e.target.value)}
      />
      <textarea
        className="textarea"
        style={{ minHeight: 88, fontSize: 12 }}
        value={bodyMd}
        aria-label={t('notes.editorAria')}
        onChange={(e) => setBodyMd(e.target.value)}
      />
      <div className="row" style={{ gap: 6 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <FolderSelect module="note" value={folderId} allowNone ariaLabel={t('notes.folder')} onChange={setFolderId} />
        </div>
        <button type="button" className="btn btn-primary btn-sm" disabled={busy || !title.trim()} onClick={() => void commit()}>
          {t('aiChat.action.createNoteBtn')}
        </button>
      </div>
    </div>
  );
}

function AppendNoteActionCard({
  entry,
  proposal,
  onDone,
}: {
  entry: AiChatActionEntry;
  proposal: Extract<AiChatActionEntry['proposal'], { kind: 'append_note' }>;
  onDone: (id?: string, route?: string) => void;
}) {
  const queryClient = useQueryClient();
  const addToast = useUiStore((state) => state.addToast);
  const [content, setContent] = useState(proposal.contentMd);
  const [busy, setBusy] = useState(false);

  if (entry.status === 'done') {
    return (
      <DoneBanner
        label={t('aiChat.action.noteAppended')}
        linkLabel={t('aiChat.action.openNote')}
        route={entry.createdRoute}
      />
    );
  }

  const commit = async () => {
    if (busy || !content.trim()) return;
    setBusy(true);
    try {
      const current = await api.noteGet(proposal.itemId);
      const nextBody = `${current.note.bodyMd.trimEnd()}\n\n${content.trim()}\n`;
      await api.noteUpdate({
        id: proposal.itemId,
        title: proposal.suggestedTitle || current.note.title,
        bodyMd: nextBody,
        folderId: current.note.folderId,
        tagIds: current.note.tagIds,
        version: current.version,
      });
      await queryClient.invalidateQueries({ queryKey: queryKeys.note(proposal.itemId) });
      await queryClient.invalidateQueries({ queryKey: queryKeys.itemsRoot('note') });
      addToast({ kind: 'success', message: t('aiChat.action.noteAppended') });
      onDone(proposal.itemId, `/notes/${proposal.itemId}`);
    } catch (raw) {
      addToast({ kind: 'error', message: errorMessage(raw), persistent: true });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={styles.actionCard} data-testid="ai-action-append-note">
      <div className={styles.actionHead}>
        <FileText size={14} color="var(--primary)" aria-hidden="true" />
        <span className="strong">{proposal.heading || t('aiChat.action.appendNote')}</span>
      </div>
      <textarea
        className="textarea"
        style={{ minHeight: 74, fontSize: 12 }}
        value={content}
        onChange={(e) => setContent(e.target.value)}
      />
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void commit()}>
          {t('aiChat.action.appendNoteBtn')}
        </button>
      </div>
    </div>
  );
}

function CreateTaskActionCard({
  entry,
  proposal,
  onDone,
}: {
  entry: AiChatActionEntry;
  proposal: Extract<AiChatActionEntry['proposal'], { kind: 'create_task' }>;
  onDone: (id?: string, route?: string) => void;
}) {
  const queryClient = useQueryClient();
  const addToast = useUiStore((state) => state.addToast);
  const [title, setTitle] = useState(proposal.title);
  const [priority, setPriority] = useState<TaskPriority>(proposal.priority ?? 'medium');
  const [dueVal, setDueVal] = useState(toLocalInput(proposal.dueAt ?? proposal.remindAt));
  const [repeat, setRepeat] = useState<TaskRepeat>(proposal.repeat ?? 'none');
  const [busy, setBusy] = useState(false);

  if (entry.status === 'done') {
    return (
      <DoneBanner
        label={t('aiChat.action.taskSaved')}
        linkLabel={t('aiChat.action.openTasks')}
        route="/tasks"
      />
    );
  }

  const commit = async () => {
    if (busy || !title.trim()) return;
    setBusy(true);
    try {
      const isoTime = fromLocalInput(dueVal);
      const created = await api.taskCreate({
        title: title.trim(),
        notes: proposal.notes,
        priority,
        dueAt: isoTime,
        remindAt: isoTime,
        repeat,
        source: { type: 'ai' },
      });
      await queryClient.invalidateQueries({ queryKey: queryKeys.tasks });
      addToast({ kind: 'success', message: t('aiChat.action.taskSaved') });
      onDone(created.task.id, '/tasks');
    } catch (raw) {
      addToast({ kind: 'error', message: errorMessage(raw), persistent: true });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={styles.actionCard} data-testid="ai-action-create-task">
      <div className={styles.actionHead}>
        <CheckSquare size={14} color="var(--primary)" aria-hidden="true" />
        <span className="strong">{t('aiChat.action.createTask')}</span>
      </div>
      <input className="input input-sm" value={title} onChange={(e) => setTitle(e.target.value)} />
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
        <SelectField
          value={priority}
          onChange={(v) => setPriority(v as TaskPriority)}
          ariaLabel={t('tasks.priority')}
          options={[
            { value: 'high', label: t('tasks.priority.high') },
            { value: 'medium', label: t('tasks.priority.medium') },
            { value: 'low', label: t('tasks.priority.low') },
          ]}
        />
        <SelectField
          value={repeat}
          onChange={(v) => setRepeat(v as TaskRepeat)}
          ariaLabel={t('tasks.repeat')}
          options={[
            { value: 'none', label: t('tasks.repeat.none') },
            { value: 'daily', label: t('tasks.repeat.daily') },
            { value: 'weekly', label: t('tasks.repeat.weekly') },
            { value: 'monthly', label: t('tasks.repeat.monthly') },
          ]}
        />
      </div>
      <input
        type="datetime-local"
        className="input input-sm"
        value={dueVal}
        aria-label={t('tasks.dueAndRemind')}
        onChange={(e) => setDueVal(e.target.value)}
      />
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button type="button" className="btn btn-primary btn-sm" disabled={busy || !title.trim()} onClick={() => void commit()}>
          {t('aiChat.action.createTaskBtn')}
        </button>
      </div>
    </div>
  );
}

function CreateSoftwareActionCard({
  entry,
  proposal,
  onDone,
}: {
  entry: AiChatActionEntry;
  proposal: Extract<AiChatActionEntry['proposal'], { kind: 'create_software' }>;
  onDone: (id?: string, route?: string) => void;
}) {
  const queryClient = useQueryClient();
  const addToast = useUiStore((state) => state.addToast);
  const [name, setName] = useState(proposal.name);
  const [website, setWebsite] = useState(proposal.website ?? '');
  const [category, setCategory] = useState(proposal.category ?? '');
  const [purpose, setPurpose] = useState(proposal.purpose ?? '');
  const [softwareType, setSoftwareType] = useState<SoftwareType>(proposal.softwareType ?? 'desktop');
  const [status] = useState<SoftwareStatus>(proposal.status ?? 'want');
  const [busy, setBusy] = useState(false);

  if (entry.status === 'done') {
    return (
      <DoneBanner
        label={t('aiChat.action.softwareSaved')}
        linkLabel={t('aiChat.action.openSoftware')}
        route={entry.createdRoute}
      />
    );
  }

  const commit = async () => {
    if (busy || !name.trim()) return;
    setBusy(true);
    try {
      let tagIds: string[] = [];
      if (proposal.tags && proposal.tags.length > 0) {
        const ensured = await api.tagEnsure({ names: proposal.tags });
        tagIds = ensured.tags.map((tag) => tag.id);
      }
      const created = await api.softwareCreate({
        name: name.trim(),
        softwareType,
        website: website.trim() || undefined,
        category: category.trim() || undefined,
        purpose: purpose.trim() || undefined,
        status,
        platforms: proposal.platforms && proposal.platforms.length > 0 ? proposal.platforms : ['windows'],
        tagIds,
      });
      await queryClient.invalidateQueries({ queryKey: queryKeys.itemsRoot('software') });
      const route = `/software/${created.software.id}`;
      addToast({ kind: 'success', message: t('aiChat.action.softwareSaved') });
      onDone(created.software.id, route);
    } catch (raw) {
      addToast({ kind: 'error', message: errorMessage(raw), persistent: true });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={styles.actionCard} data-testid="ai-action-create-software">
      <div className={styles.actionHead}>
        <AppWindow size={14} color="var(--success)" aria-hidden="true" />
        <span className="strong">{t('aiChat.action.createSoftware')}</span>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 112px', gap: 6 }}>
        <input className="input input-sm" value={name} placeholder={t('capture.softwareNamePlaceholder')} onChange={(e) => setName(e.target.value)} />
        <SelectField
          value={softwareType}
          onChange={(v) => setSoftwareType(v as SoftwareType)}
          ariaLabel={t('software.filterType')}
          options={[
            { value: 'desktop', label: t('software.type.desktop') },
            { value: 'web', label: t('software.type.web') },
            { value: 'extension', label: t('software.type.extension') },
            { value: 'ai', label: t('software.type.ai') },
          ]}
        />
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 112px', gap: 6 }}>
        <input className="input input-sm" value={website} placeholder={t('capture.softwareWebsitePlaceholder')} onChange={(e) => setWebsite(e.target.value)} />
        <input className="input input-sm" value={category} placeholder={t('software.categoryPlaceholder')} onChange={(e) => setCategory(e.target.value)} />
      </div>
      <textarea
        className="textarea"
        style={{ minHeight: 56, fontSize: 12 }}
        value={purpose}
        placeholder={t('capture.softwarePurposePlaceholder')}
        onChange={(e) => setPurpose(e.target.value)}
      />
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button type="button" className="btn btn-primary btn-sm" disabled={busy || !name.trim()} onClick={() => void commit()}>
          {t('aiChat.action.createSoftwareBtn')}
        </button>
      </div>
    </div>
  );
}

function UpdateSoftwareActionCard({
  entry,
  proposal,
  onDone,
}: {
  entry: AiChatActionEntry;
  proposal: Extract<AiChatActionEntry['proposal'], { kind: 'update_software' }>;
  onDone: (id?: string, route?: string) => void;
}) {
  const queryClient = useQueryClient();
  const addToast = useUiStore((state) => state.addToast);
  const [name, setName] = useState(proposal.name ?? '');
  const [category, setCategory] = useState(proposal.category ?? '');
  const [purpose, setPurpose] = useState(proposal.purpose ?? '');
  const [softwareType, setSoftwareType] = useState<SoftwareType>(proposal.softwareType ?? 'desktop');
  const [status, setStatus] = useState<SoftwareStatus>(proposal.status ?? 'want');
  const [busy, setBusy] = useState(false);

  if (entry.status === 'done') {
    return (
      <DoneBanner
        label={t('aiChat.action.softwareUpdated')}
        linkLabel={t('aiChat.action.openSoftware')}
        route={entry.createdRoute}
      />
    );
  }

  const commit = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const current = (await api.softwareGet(proposal.id)).software;
      let tagIds = current.tagIds;
      if (proposal.tags && proposal.tags.length > 0) {
        const ensured = await api.tagEnsure({ names: proposal.tags });
        tagIds = Array.from(new Set([...current.tagIds, ...ensured.tags.map((tag) => tag.id)]));
      }
      await api.softwareUpdate({
        id: proposal.id,
        name: name.trim() || current.name,
        softwareType: proposal.softwareType ? softwareType : current.softwareType || softwareType,
        website: proposal.website ?? current.website,
        category: category.trim() || current.category,
        purpose: purpose.trim() || current.purpose,
        pros: proposal.pros ?? current.pros,
        cons: proposal.cons ?? current.cons,
        platforms: proposal.platforms && proposal.platforms.length > 0 ? proposal.platforms : current.platforms,
        status: proposal.status ? status : current.status,
        tagIds,
        version: current.version,
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.itemsRoot('software') }),
        queryClient.invalidateQueries({ queryKey: queryKeys.software(proposal.id) }),
      ]);
      addToast({ kind: 'success', message: t('aiChat.action.softwareUpdated') });
      onDone(proposal.id, `/software/${proposal.id}`);
    } catch (raw) {
      addToast({ kind: 'error', message: errorMessage(raw), persistent: true });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={styles.actionCard} data-testid="ai-action-update-software">
      <div className={styles.actionHead}>
        <AppWindow size={14} color="var(--primary)" aria-hidden="true" />
        <span className="strong">{t('aiChat.action.updateSoftware')}</span>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 112px', gap: 6 }}>
        <input
          className="input input-sm"
          value={name}
          placeholder={t('capture.softwareNamePlaceholder')}
          onChange={(e) => setName(e.target.value)}
        />
        <SelectField
          value={softwareType}
          onChange={(v) => setSoftwareType(v as SoftwareType)}
          ariaLabel={t('software.filterType')}
          options={[
            { value: 'desktop', label: t('software.type.desktop') },
            { value: 'web', label: t('software.type.web') },
            { value: 'extension', label: t('software.type.extension') },
            { value: 'ai', label: t('software.type.ai') },
          ]}
        />
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 112px', gap: 6 }}>
        <input
          className="input input-sm"
          value={category}
          placeholder={t('software.categoryPlaceholder')}
          onChange={(e) => setCategory(e.target.value)}
        />
        <SelectField
          value={status}
          onChange={(v) => setStatus(v as SoftwareStatus)}
          ariaLabel={t('software.filterStatus')}
          options={[
            { value: 'want', label: t('software.status.want') },
            { value: 'using', label: t('software.status.using') },
            { value: 'deprecated', label: t('software.status.deprecated') },
          ]}
        />
      </div>
      <textarea
        className="textarea"
        style={{ minHeight: 56, fontSize: 12 }}
        value={purpose}
        placeholder={t('capture.softwarePurposePlaceholder')}
        onChange={(e) => setPurpose(e.target.value)}
      />
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void commit()}>
          {t('aiChat.action.updateSoftwareBtn')}
        </button>
      </div>
    </div>
  );
}

function UpdateTaskActionCard({
  entry,
  proposal,
  onDone,
}: {
  entry: AiChatActionEntry;
  proposal: Extract<AiChatActionEntry['proposal'], { kind: 'update_task' }>;
  onDone: (id?: string, route?: string) => void;
}) {
  const queryClient = useQueryClient();
  const addToast = useUiStore((state) => state.addToast);
  const [title, setTitle] = useState(proposal.title ?? '');
  const [status, setStatus] = useState<TaskStatus>(proposal.status ?? 'done');
  const [priority, setPriority] = useState<TaskPriority>(proposal.priority ?? 'medium');
  const [dueVal, setDueVal] = useState(toLocalInput(proposal.dueAt ?? proposal.remindAt));
  const [busy, setBusy] = useState(false);

  if (entry.status === 'done') {
    return (
      <DoneBanner
        label={t('aiChat.action.taskUpdated')}
        linkLabel={t('aiChat.action.openTasks')}
        route="/tasks"
      />
    );
  }

  const commit = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const isoTime = dueVal ? fromLocalInput(dueVal) : proposal.dueAt;
      await api.taskUpdate({
        id: proposal.id,
        title: title.trim() || undefined,
        status,
        priority: proposal.priority ? priority : undefined,
        dueAt: isoTime,
        remindAt: isoTime,
        repeat: proposal.repeat,
        notes: proposal.notes,
      });
      await queryClient.invalidateQueries({ queryKey: queryKeys.tasks });
      addToast({ kind: 'success', message: t('aiChat.action.taskUpdated') });
      onDone(proposal.id, '/tasks');
    } catch (raw) {
      addToast({ kind: 'error', message: errorMessage(raw), persistent: true });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={styles.actionCard} data-testid="ai-action-update-task">
      <div className={styles.actionHead}>
        <CheckSquare size={14} color="var(--success)" aria-hidden="true" />
        <span className="strong">{t('aiChat.action.updateTask')}</span>
      </div>
      {title ? <input className="input input-sm" value={title} onChange={(e) => setTitle(e.target.value)} /> : null}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
        <SelectField
          value={status}
          onChange={(v) => setStatus(v as TaskStatus)}
          ariaLabel={t('tasks.title')}
          options={[
            { value: 'done', label: t('tasks.tab.done') },
            { value: 'todo', label: t('tasks.tab.todo') },
          ]}
        />
        <SelectField
          value={priority}
          onChange={(v) => setPriority(v as TaskPriority)}
          ariaLabel={t('tasks.priority')}
          options={[
            { value: 'high', label: t('tasks.priority.high') },
            { value: 'medium', label: t('tasks.priority.medium') },
            { value: 'low', label: t('tasks.priority.low') },
          ]}
        />
      </div>
      {proposal.dueAt !== undefined || proposal.remindAt !== undefined ? (
        <input
          type="datetime-local"
          className="input input-sm"
          value={dueVal}
          aria-label={t('tasks.dueAndRemind')}
          onChange={(e) => setDueVal(e.target.value)}
        />
      ) : null}
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void commit()}>
          {status === 'done' ? t('aiChat.action.markTaskDoneBtn') : t('aiChat.action.updateTaskBtn')}
        </button>
      </div>
    </div>
  );
}

function LinkItemsActionCard({
  entry,
  proposal,
  onDone,
}: {
  entry: AiChatActionEntry;
  proposal: Extract<AiChatActionEntry['proposal'], { kind: 'link_items' }>;
  onDone: (id?: string, route?: string) => void;
}) {
  const queryClient = useQueryClient();
  const addToast = useUiStore((state) => state.addToast);
  const [busy, setBusy] = useState(false);

  if (entry.status === 'done') {
    return (
      <DoneBanner
        label={t('aiChat.action.itemsLinked')}
        linkLabel={t('aiChat.action.openSoftware')}
        route={entry.createdRoute}
      />
    );
  }

  const commit = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await api.linkAdd({ fromId: proposal.fromId, toId: proposal.toId, relation: 'note' });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.links(proposal.fromId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.links(proposal.toId) }),
      ]);
      const targetRoute = proposal.fromId.startsWith('sw-')
        ? `/software/${proposal.fromId}`
        : proposal.toId.startsWith('sw-')
          ? `/software/${proposal.toId}`
          : `/notes/${proposal.fromId}`;
      addToast({ kind: 'success', message: t('aiChat.action.itemsLinked') });
      onDone(proposal.fromId, targetRoute);
    } catch (raw) {
      addToast({ kind: 'error', message: errorMessage(raw), persistent: true });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={styles.actionCard} data-testid="ai-action-link-items">
      <div className={styles.actionHead}>
        <Link2 size={14} color="var(--primary)" aria-hidden="true" />
        <span className="strong">{t('aiChat.action.linkItems')}</span>
      </div>
      <div className="small muted" style={{ lineHeight: 1.5 }}>
        {t('aiChat.action.linkItemsDesc', {
          from: proposal.fromTitle || proposal.fromId,
          to: proposal.toTitle || proposal.toId,
        })}
      </div>
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void commit()}>
          {t('aiChat.action.linkItemsBtn')}
        </button>
      </div>
    </div>
  );
}

/**
 * Local encrypted vault credential card:
 * AI only fills non-secret metadata (serviceName, loginUrl, username).
 * The real password is entered or generated locally here, written directly to
 * the encrypted vault, immediately cleared from component state, and NEVER
 * sent to any AI model or stored in chat history.
 */
function SaveCredentialActionCard({
  entry,
  proposal,
  onDone,
}: {
  entry: AiChatActionEntry;
  proposal: Extract<AiChatActionEntry['proposal'], { kind: 'save_credential' }>;
  onDone: (id?: string, route?: string) => void;
}) {
  const queryClient = useQueryClient();
  const addToast = useUiStore((state) => state.addToast);
  const locked = useVaultStore((state) => state.locked);

  const [serviceName, setServiceName] = useState(proposal.serviceName);
  const [loginUrl, setLoginUrl] = useState(proposal.loginUrl ?? '');
  const [username, setUsername] = useState(proposal.username ?? '');
  const [secretValue, setSecretValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useSecretLockGuard(() => {
    setSecretValue('');
  });

  if (entry.status === 'done') {
    return (
      <DoneBanner
        label={t('aiChat.action.credentialSaved')}
        linkLabel={t('aiChat.action.openVault')}
        route={entry.createdRoute ?? '/vault'}
      />
    );
  }

  const defaultKind = api.capabilities.credentialKinds.includes(proposal.kindHint ?? 'login')
    ? (proposal.kindHint ?? 'login')
    : (api.capabilities.credentialKinds[0] ?? 'login');

  const fillStrongPassword = () => {
    setSecretValue(
      generatePassword({
        length: 20,
        sets: {
          lowercase: true,
          uppercase: true,
          digits: true,
          symbols: true,
        },
        excludeAmbiguous: true,
      }),
    );
    setError(null);
  };

  const commit = async () => {
    if (busy || !serviceName.trim()) return;
    if (locked) {
      useUiStore.getState().openUnlockDialog(t('aiChat.action.unlockFirst'));
      return;
    }
    if (!secretValue) {
      setError(t('aiChat.action.pwdRequired'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const secretKey = defaultKind === 'api' || defaultKind === 'api_key' ? 'token' : 'password';
      const created = await api.credentialCreate({
        kind: defaultKind,
        serviceName: serviceName.trim(),
        url: loginUrl.trim() || undefined,
        username: username.trim() || undefined,
        notes: proposal.note,
        secrets: [{ field: secretKey, value: secretValue }],
      });
      // Immediately clear secret input from local state after saving.
      setSecretValue('');
      await queryClient.invalidateQueries({ queryKey: queryKeys.vaultCredentialsRoot });
      addToast({ kind: 'success', message: t('aiChat.action.credentialSaved') });
      onDone(created.credential.id, `/vault/${created.credential.id}`);
    } catch (raw) {
      setError(errorMessage(raw));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={`${styles.actionCard} ${styles.actionCardVault}`} data-testid="ai-action-save-credential">
      <div className={styles.actionHead}>
        <KeyRound size={14} color="var(--warning)" aria-hidden="true" />
        <span className="strong">{t('aiChat.action.saveCredential')}</span>
      </div>
      <div className={styles.vaultShieldNote}>
        <ShieldCheck size={13} aria-hidden="true" style={{ flex: 'none', marginTop: 1 }} />
        <span>{t('aiChat.action.credentialLocalNote')}</span>
      </div>
      <input
        className="input input-sm"
        value={serviceName}
        placeholder={t('vault.field.serviceName')}
        onChange={(e) => setServiceName(e.target.value)}
      />
      <input
        className="input input-sm"
        value={loginUrl}
        placeholder={t('vault.field.url')}
        onChange={(e) => setLoginUrl(e.target.value)}
      />
      <input
        className="input input-sm"
        value={username}
        placeholder={t('vault.field.username')}
        onChange={(e) => setUsername(e.target.value)}
      />
      <div className="row" style={{ gap: 6 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <SecretInput
            value={secretValue}
            onChange={(val) => {
              setSecretValue(val);
              setError(null);
            }}
            ariaLabel={t('vault.field.password')}
            placeholder={t('vault.field.password')}
            autoComplete="new-password"
            testId="ai-vault-card-password"
          />
        </div>
        <button type="button" className="btn btn-sm" title={t('aiChat.action.generatePwd')} onClick={fillStrongPassword}>
          <Wand2 size={12} aria-hidden="true" />
        </button>
      </div>
      {error ? <div className="field-error">{error}</div> : null}
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button type="button" className="btn btn-primary btn-sm" disabled={busy || !serviceName.trim()} onClick={() => void commit()}>
          {locked ? t('home.vaultDraftUnlock') : t('aiChat.action.saveCredentialBtn')}
        </button>
      </div>
    </div>
  );
}
