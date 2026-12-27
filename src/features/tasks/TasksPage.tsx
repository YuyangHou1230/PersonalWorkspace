import { LocalNotifications } from '@capacitor/local-notifications';
import * as Tabs from '@radix-ui/react-tabs';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Bell,
  BellRing,
  Calendar,
  CheckCircle2,
  Circle,
  Pencil,
  Plus,
  Repeat,
  Trash2,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { api, errorMessage } from '@/api/client';
import { isCapacitorRuntime } from '@/api/events';
import type { TaskItem, TaskPriority, TaskRepeat } from '@/api/types';
import { SourceBadge } from '@/components/Badges';
import { Dialog } from '@/components/Dialog';
import { EmptyState } from '@/components/EmptyState';
import { ErrorState } from '@/components/ErrorState';
import { SelectField } from '@/components/SelectField';
import { queryKeys } from '@/hooks/queryKeys';
import { t } from '@/i18n';
import { useUiStore } from '@/stores/ui';
import { formatDateTime } from '@/utils/format';
import styles from './Tasks.module.css';

type TaskTab = 'todo' | 'today' | 'reminders' | 'done';

function toLocalDateTimeInput(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fromLocalDateTimeInput(val: string): string | null {
  if (!val.trim()) return null;
  const d = new Date(val);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function isSameLocalDay(iso: string, ref: Date): boolean {
  const d = new Date(iso);
  return (
    d.getFullYear() === ref.getFullYear() &&
    d.getMonth() === ref.getMonth() &&
    d.getDate() === ref.getDate()
  );
}

function priorityClass(priority: TaskPriority): string {
  if (priority === 'high') return `badge ${styles.priorityHigh}`;
  if (priority === 'medium') return `badge ${styles.priorityMedium}`;
  return `badge ${styles.priorityLow}`;
}

export function TasksPage() {
  const queryClient = useQueryClient();
  const addToast = useUiStore((state) => state.addToast);

  const [tab, setTab] = useState<TaskTab>('todo');
  const [title, setTitle] = useState('');
  const [priority, setPriority] = useState<TaskPriority>('medium');
  const [dueInput, setDueInput] = useState('');
  const [repeat, setRepeat] = useState<TaskRepeat>('none');
  const [creating, setCreating] = useState(false);

  const [editing, setEditing] = useState<TaskItem | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [editPriority, setEditPriority] = useState<TaskPriority>('medium');
  const [editDue, setEditDue] = useState('');
  const [editRemind, setEditRemind] = useState('');
  const [editRepeat, setEditRepeat] = useState<TaskRepeat>('none');
  const [savingEdit, setSavingEdit] = useState(false);
  const [notifPermission, setNotifPermission] = useState<'granted' | 'denied' | 'default' | 'unsupported'>(() => {
    if (isCapacitorRuntime()) return 'default';
    if (typeof window === 'undefined' || typeof Notification === 'undefined') return 'unsupported';
    return Notification.permission;
  });

  useEffect(() => {
    if (!isCapacitorRuntime()) return;
    void LocalNotifications.checkPermissions()
      .then((res) => {
        if (res.display === 'granted') setNotifPermission('granted');
        else if (res.display === 'denied') setNotifPermission('denied');
        else setNotifPermission('default');
      })
      .catch(() => {
        setNotifPermission('unsupported');
      });
  }, []);

  const requestNotifications = async () => {
    try {
      if (isCapacitorRuntime()) {
        const res = await LocalNotifications.requestPermissions();
        const next = res.display === 'granted' ? 'granted' : 'denied';
        setNotifPermission(next);
        addToast({
          kind: next === 'granted' ? 'success' : 'error',
          message: next === 'granted' ? t('reminder.permissionGranted') : t('reminder.permissionDenied'),
        });
        return;
      }
      if (typeof Notification === 'undefined') return;
      const perm = await Notification.requestPermission();
      setNotifPermission(perm);
      if (perm === 'granted') {
        addToast({ kind: 'success', message: t('reminder.permissionGranted') });
      } else if (perm === 'denied') {
        addToast({ kind: 'error', message: t('reminder.permissionDenied') });
      }
    } catch {
      addToast({ kind: 'error', message: t('reminder.permissionDenied') });
    }
  };

  const tasksQuery = useQuery({
    queryKey: queryKeys.tasks,
    queryFn: () => api.taskList({ status: 'all' }),
  });

  const allTasks = useMemo(() => tasksQuery.data?.items ?? [], [tasksQuery.data]);
  const todoCount = useMemo(() => allTasks.filter((item) => item.status === 'todo').length, [allTasks]);

  const visibleTasks = useMemo(() => {
    const now = new Date();
    const list = allTasks.filter((item) => {
      if (tab === 'done') return item.status === 'done';
      if (item.status !== 'todo') return false;
      if (tab === 'today') return Boolean(item.dueAt && isSameLocalDay(item.dueAt, now));
      if (tab === 'reminders') return Boolean(item.remindAt);
      return true;
    });
    const priorityRank: Record<TaskPriority, number> = { high: 0, medium: 1, low: 2 };
    return [...list].sort((a, b) => {
      if (tab === 'done') return (b.completedAt ?? b.updatedAt).localeCompare(a.completedAt ?? a.updatedAt);
      if (a.dueAt && b.dueAt && a.dueAt !== b.dueAt) return a.dueAt.localeCompare(b.dueAt);
      if (a.dueAt && !b.dueAt) return -1;
      if (!a.dueAt && b.dueAt) return 1;
      return priorityRank[a.priority] - priorityRank[b.priority];
    });
  }, [allTasks, tab]);

  const invalidate = async () => {
    await queryClient.invalidateQueries({ queryKey: queryKeys.tasks });
  };

  const handleCreate = async () => {
    const trimmed = title.trim();
    if (!trimmed || creating) return;
    setCreating(true);
    try {
      const dueAt = fromLocalDateTimeInput(dueInput);
      await api.taskCreate({
        title: trimmed,
        priority,
        dueAt,
        remindAt: dueAt,
        repeat,
      });
      setTitle('');
      setDueInput('');
      setPriority('medium');
      setRepeat('none');
      await invalidate();
      addToast({ kind: 'success', message: t('tasks.createdToast') });
    } catch (raw) {
      addToast({ kind: 'error', message: errorMessage(raw), persistent: true });
    } finally {
      setCreating(false);
    }
  };

  const toggleStatus = async (task: TaskItem) => {
    try {
      const next = task.status === 'done' ? 'todo' : 'done';
      const res = await api.taskUpdate({ id: task.id, status: next });
      await invalidate();
      if (res.nextTask?.dueAt) {
        addToast({
          kind: 'success',
          message: t('tasks.renewedToast', { time: formatDateTime(res.nextTask.dueAt) }),
        });
      }
    } catch (raw) {
      addToast({ kind: 'error', message: errorMessage(raw), persistent: true });
    }
  };

  const removeTask = async (task: TaskItem) => {
    try {
      await api.taskDelete({ id: task.id });
      await invalidate();
      addToast({ kind: 'success', message: t('tasks.deletedToast') });
    } catch (raw) {
      addToast({ kind: 'error', message: errorMessage(raw), persistent: true });
    }
  };

  const openEdit = (task: TaskItem) => {
    setEditing(task);
    setEditTitle(task.title);
    setEditNotes(task.notes ?? '');
    setEditPriority(task.priority);
    setEditDue(toLocalDateTimeInput(task.dueAt));
    setEditRemind(toLocalDateTimeInput(task.remindAt));
    setEditRepeat(task.repeat);
  };

  const saveEdit = async () => {
    if (!editing || savingEdit || !editTitle.trim()) return;
    setSavingEdit(true);
    try {
      await api.taskUpdate({
        id: editing.id,
        title: editTitle.trim(),
        notes: editNotes.trim(),
        priority: editPriority,
        dueAt: fromLocalDateTimeInput(editDue),
        remindAt: fromLocalDateTimeInput(editRemind),
        repeat: editRepeat,
      });
      setEditing(null);
      await invalidate();
      addToast({ kind: 'success', message: t('tasks.savedToast') });
    } catch (raw) {
      addToast({ kind: 'error', message: errorMessage(raw), persistent: true });
    } finally {
      setSavingEdit(false);
    }
  };

  const nowMs = Date.now();

  return (
    <div className="page">
      <div className={styles.container}>
        <h1 className="sr-only">{t('tasks.title')}</h1>
        <div className={styles.header}>
          <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
            <h2 className="page-title">{t('tasks.title')}</h2>
            <span className="badge badge-primary">{t('tasks.pendingCount', { count: todoCount })}</span>
            {notifPermission === 'default' ? (
              <button type="button" className="btn btn-sm" onClick={() => void requestNotifications()}>
                <BellRing size={13} aria-hidden="true" />
                {t('reminder.enableNotify')}
              </button>
            ) : notifPermission === 'granted' ? (
              <span className="badge badge-muted">
                <BellRing size={11} aria-hidden="true" />
                {t('reminder.notifyEnabled')}
              </span>
            ) : null}
          </div>

          <Tabs.Root value={tab} onValueChange={(v) => setTab(v as TaskTab)}>
            <Tabs.List className="tabs-list" aria-label={t('tasks.title')}>
              <Tabs.Trigger className="tabs-trigger" value="todo">
                {t('tasks.tab.todo')}
              </Tabs.Trigger>
              <Tabs.Trigger className="tabs-trigger" value="today">
                {t('tasks.tab.today')}
              </Tabs.Trigger>
              <Tabs.Trigger className="tabs-trigger" value="reminders">
                {t('tasks.tab.reminders')}
              </Tabs.Trigger>
              <Tabs.Trigger className="tabs-trigger" value="done">
                {t('tasks.tab.done')}
              </Tabs.Trigger>
            </Tabs.List>
          </Tabs.Root>
        </div>

        {/* Quick add composer */}
        <form
          className={styles.composer}
          onSubmit={(event) => {
            event.preventDefault();
            void handleCreate();
          }}
        >
          <div className={styles.composerMain}>
            <input
              className="input"
              data-testid="task-quick-input"
              value={title}
              placeholder={t('tasks.quickPlaceholder')}
              aria-label={t('tasks.quickPlaceholder')}
              onChange={(event) => setTitle(event.target.value)}
            />
            <button type="submit" className="btn btn-primary" disabled={creating || !title.trim()}>
              <Plus size={14} aria-hidden="true" />
              {t('tasks.add')}
            </button>
          </div>
          <div className={styles.composerMeta}>
            <SelectField
              className={styles.metaSelect}
              value={priority}
              onChange={(v) => setPriority(v as TaskPriority)}
              ariaLabel={t('tasks.priority')}
              options={[
                { value: 'high', label: t('tasks.priority.high') },
                { value: 'medium', label: t('tasks.priority.medium') },
                { value: 'low', label: t('tasks.priority.low') },
              ]}
            />
            <input
              type="datetime-local"
              className={`input input-sm ${styles.metaDate}`}
              value={dueInput}
              aria-label={t('tasks.dueAndRemind')}
              onChange={(event) => setDueInput(event.target.value)}
            />
            <SelectField
              className={styles.metaSelect}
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
            <span className="small faint">{t('tasks.aiTip')}</span>
          </div>
        </form>

        {/* Task list */}
        {tasksQuery.isLoading ? (
          <div className="stack">
            <div className="skeleton" style={{ height: 56 }} />
            <div className="skeleton" style={{ height: 56 }} />
          </div>
        ) : tasksQuery.error ? (
          <ErrorState error={tasksQuery.error} onRetry={() => void tasksQuery.refetch()} />
        ) : visibleTasks.length === 0 ? (
          <div className={styles.listCard}>
            <EmptyState
              icon={<CheckCircle2 size={26} aria-hidden="true" />}
              title={t(`tasks.empty.${tab}`)}
              description={t('tasks.emptyHint')}
            />
          </div>
        ) : (
          <div className={styles.listCard} role="list" aria-label={t('tasks.title')}>
            {visibleTasks.map((task) => {
              const overdue = task.status === 'todo' && Boolean(task.dueAt && new Date(task.dueAt).getTime() < nowMs);
              return (
                <div key={task.id} role="listitem" className={styles.taskRow} data-testid={`task-row-${task.id}`}>
                  <button
                    type="button"
                    className={`${styles.checkBtn} ${task.status === 'done' ? styles.checkBtnDone : ''}`}
                    aria-label={task.status === 'done' ? t('tasks.markTodo') : t('tasks.markDone')}
                    onClick={() => void toggleStatus(task)}
                  >
                    {task.status === 'done' ? (
                      <CheckCircle2 size={18} aria-hidden="true" />
                    ) : (
                      <Circle size={18} aria-hidden="true" />
                    )}
                  </button>

                  <div className={styles.taskBody}>
                    <div className={`${styles.taskTitle} ${task.status === 'done' ? styles.taskTitleDone : ''}`}>
                      {task.title}
                    </div>
                    {task.notes ? <div className="small muted">{task.notes}</div> : null}
                    <div className={styles.taskMeta}>
                      <span className={priorityClass(task.priority)}>{t(`tasks.priority.${task.priority}`)}</span>
                      {task.dueAt ? (
                        <span className={`row small ${overdue ? styles.overdue : 'muted'}`} style={{ gap: 4 }}>
                          <Calendar size={12} aria-hidden="true" />
                          {formatDateTime(task.dueAt)}
                        </span>
                      ) : null}
                      {task.remindAt ? (
                        <span className="row small muted" style={{ gap: 4 }}>
                          <Bell size={12} color="var(--primary)" aria-hidden="true" />
                          {t('tasks.reminderSet')}
                        </span>
                      ) : null}
                      {task.repeat !== 'none' ? (
                        <span className="row small muted" style={{ gap: 4 }}>
                          <Repeat size={12} aria-hidden="true" />
                          {t(`tasks.repeat.${task.repeat}`)}
                        </span>
                      ) : null}
                      <SourceBadge source={task.source} />
                    </div>
                  </div>

                  <div className={styles.rowActions}>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm btn-icon"
                      aria-label={t('common.edit')}
                      onClick={() => openEdit(task)}
                    >
                      <Pencil size={13} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm btn-icon"
                      aria-label={t('common.delete')}
                      onClick={() => void removeTask(task)}
                    >
                      <Trash2 size={13} aria-hidden="true" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <Dialog
        open={editing !== null}
        onOpenChange={(open) => (!open ? setEditing(null) : undefined)}
        title={t('tasks.editTitle')}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setEditing(null)}>
              {t('common.cancel')}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={savingEdit || !editTitle.trim()}
              onClick={() => void saveEdit()}
            >
              {t('common.save')}
            </button>
          </>
        }
      >
        <div className="stack" style={{ gap: 12 }}>
          <div className="field">
            <label className="field-label" htmlFor="task-edit-title">
              {t('tasks.fieldTitle')}
            </label>
            <input
              id="task-edit-title"
              className="input"
              value={editTitle}
              onChange={(event) => setEditTitle(event.target.value)}
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="task-edit-notes">
              {t('tasks.fieldNotes')}
            </label>
            <textarea
              id="task-edit-notes"
              className="textarea"
              value={editNotes}
              onChange={(event) => setEditNotes(event.target.value)}
            />
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <div className="field">
              <span className="field-label">{t('tasks.priority')}</span>
              <SelectField
                value={editPriority}
                onChange={(v) => setEditPriority(v as TaskPriority)}
                ariaLabel={t('tasks.priority')}
                options={[
                  { value: 'high', label: t('tasks.priority.high') },
                  { value: 'medium', label: t('tasks.priority.medium') },
                  { value: 'low', label: t('tasks.priority.low') },
                ]}
              />
            </div>
            <div className="field">
              <span className="field-label">{t('tasks.repeat')}</span>
              <SelectField
                value={editRepeat}
                onChange={(v) => setEditRepeat(v as TaskRepeat)}
                ariaLabel={t('tasks.repeat')}
                options={[
                  { value: 'none', label: t('tasks.repeat.none') },
                  { value: 'daily', label: t('tasks.repeat.daily') },
                  { value: 'weekly', label: t('tasks.repeat.weekly') },
                  { value: 'monthly', label: t('tasks.repeat.monthly') },
                ]}
              />
            </div>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <div className="field">
              <label className="field-label" htmlFor="task-edit-due">
                {t('tasks.fieldDue')}
              </label>
              <input
                id="task-edit-due"
                type="datetime-local"
                className="input"
                value={editDue}
                onChange={(event) => setEditDue(event.target.value)}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="task-edit-remind">
                {t('tasks.fieldRemind')}
              </label>
              <input
                id="task-edit-remind"
                type="datetime-local"
                className="input"
                value={editRemind}
                onChange={(event) => setEditRemind(event.target.value)}
              />
            </div>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
