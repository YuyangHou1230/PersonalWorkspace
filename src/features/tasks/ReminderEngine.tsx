import { LocalNotifications } from '@capacitor/local-notifications';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BellRing, Check, Clock, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, errorMessage } from '@/api/client';
import { isCapacitorRuntime } from '@/api/events';
import type { TaskItem } from '@/api/types';
import { queryKeys } from '@/hooks/queryKeys';
import { t } from '@/i18n';
import { useUiStore } from '@/stores/ui';
import { formatDateTime } from '@/utils/format';
import styles from './ReminderBanner.module.css';

function stableNotificationId(taskId: string): number {
  let hash = 2166136261;
  for (let i = 0; i < taskId.length; i += 1) {
    hash ^= taskId.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash & 0x7fffffff) || 1;
}

function reminderKey(task: TaskItem): string {
  return `${task.id}:${task.remindAt ?? ''}`;
}

/**
 * Background due-reminder engine mounted in AppShell:
 * - Polls server tasks periodically so reminders created on other devices fire here too.
 * - Schedules native Android OS LocalNotifications on Capacitor so alerts fire even in background.
 * - Fires Web Notification API alerts + crisp in-app action cards (Done / +15m / +1h / Dismiss).
 */
export function ReminderEngine() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const addToast = useUiStore((state) => state.addToast);

  const [nowMs, setNowMs] = useState(() => Date.now());
  const [dismissedKeys, setDismissedKeys] = useState<string[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const notifiedKeysRef = useRef<Set<string>>(new Set());

  const tasksQuery = useQuery({
    queryKey: queryKeys.tasks,
    queryFn: () => api.taskList({ status: 'all' }),
    staleTime: 25_000,
    refetchInterval: 30_000,
  });

  // Tick every 10 seconds to detect newly due reminders without excessive renders.
  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 10_000);
    return () => window.clearInterval(timer);
  }, []);

  const todoTasks = useMemo(
    () => (tasksQuery.data?.items ?? []).filter((item) => item.status === 'todo'),
    [tasksQuery.data],
  );

  // Sync future reminders to Android native LocalNotifications when running in Capacitor.
  useEffect(() => {
    if (!isCapacitorRuntime()) return;
    let cancelled = false;

    const syncNative = async () => {
      try {
        const perm = await LocalNotifications.checkPermissions();
        if (perm.display !== 'granted' || cancelled) return;
        const pending = await LocalNotifications.getPending();
        if (pending.notifications.length > 0) {
          await LocalNotifications.cancel({ notifications: pending.notifications });
        }
        const now = Date.now();
        const future = todoTasks
          .filter((item) => item.remindAt && new Date(item.remindAt).getTime() > now + 2_000)
          .slice(0, 40)
          .map((item) => ({
            id: stableNotificationId(item.id),
            title: t('reminder.systemTitle'),
            body: item.title,
            schedule: { at: new Date(item.remindAt as string), allowWhileIdle: true },
            extra: { taskId: item.id },
          }));
        if (future.length > 0 && !cancelled) {
          await LocalNotifications.schedule({ notifications: future });
        }
      } catch {
        // Native notification scheduling is best-effort
      }
    };

    void syncNative();
    return () => {
      cancelled = true;
    };
  }, [todoTasks]);

  // Navigate to /tasks when user taps an Android local notification.
  useEffect(() => {
    if (!isCapacitorRuntime()) return;
    let removed = false;
    let handle: { remove: () => Promise<void> } | null = null;
    void LocalNotifications.addListener('localNotificationActionPerformed', () => {
      navigate('/tasks');
    }).then((listener) => {
      if (removed) void listener.remove();
      else handle = listener;
    });
    return () => {
      removed = true;
      if (handle) void handle.remove();
    };
  }, [navigate]);

  const dueReminders = useMemo(() => {
    return todoTasks
      .filter((task) => {
        if (!task.remindAt) return false;
        const remindMs = new Date(task.remindAt).getTime();
        if (Number.isNaN(remindMs) || remindMs > nowMs) return false;
        return !dismissedKeys.includes(reminderKey(task));
      })
      .sort((a, b) => (a.remindAt ?? '').localeCompare(b.remindAt ?? ''))
      .slice(0, 3);
  }, [todoTasks, nowMs, dismissedKeys]);

  // Fire Web OS Notification once per newly due reminder key.
  useEffect(() => {
    if (isCapacitorRuntime()) return;
    if (typeof window === 'undefined' || typeof Notification === 'undefined') return;
    if (Notification.permission !== 'granted') return;

    for (const task of dueReminders) {
      const key = reminderKey(task);
      if (notifiedKeysRef.current.has(key)) continue;
      notifiedKeysRef.current.add(key);
      try {
        const n = new Notification(t('reminder.systemTitle'), {
          body: task.title,
          icon: '/icon.svg',
          tag: key,
        });
        n.onclick = () => {
          window.focus();
          navigate('/tasks');
          n.close();
        };
      } catch {
        // Ignore browser notification errors in restricted contexts
      }
    }
  }, [dueReminders, navigate]);

  if (dueReminders.length === 0) return null;

  const dismiss = (task: TaskItem) => {
    const key = reminderKey(task);
    setDismissedKeys((prev) => (prev.includes(key) ? prev : [...prev, key]));
  };

  const completeTask = async (task: TaskItem) => {
    if (busyId) return;
    setBusyId(task.id);
    try {
      const res = await api.taskUpdate({ id: task.id, status: 'done' });
      dismiss(task);
      await queryClient.invalidateQueries({ queryKey: queryKeys.tasks });
      if (res.nextTask?.dueAt) {
        addToast({
          kind: 'success',
          message: t('tasks.renewedToast', { time: formatDateTime(res.nextTask.dueAt) }),
        });
      } else {
        addToast({ kind: 'success', message: t('tasks.completedToast') });
      }
    } catch (raw) {
      addToast({ kind: 'error', message: errorMessage(raw), persistent: true });
    } finally {
      setBusyId(null);
    }
  };

  const snoozeTask = async (task: TaskItem, minutes: number) => {
    if (busyId) return;
    setBusyId(task.id);
    try {
      const nextRemind = new Date(Date.now() + minutes * 60_000).toISOString();
      await api.taskUpdate({ id: task.id, remindAt: nextRemind });
      dismiss(task);
      await queryClient.invalidateQueries({ queryKey: queryKeys.tasks });
      addToast({ kind: 'success', message: t('reminder.snoozedToast', { minutes }) });
    } catch (raw) {
      addToast({ kind: 'error', message: errorMessage(raw), persistent: true });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className={styles.stackWrap} role="region" aria-label={t('reminder.regionAria')}>
      {dueReminders.map((task) => {
        const busy = busyId === task.id;
        return (
          <div key={reminderKey(task)} className={styles.card} role="alert" data-testid={`reminder-card-${task.id}`}>
            <div className={styles.topRow}>
              <span className={styles.bellBadge} aria-hidden="true">
                <BellRing size={15} />
              </span>
              <div className={styles.body}>
                <span className={styles.kicker}>{t('reminder.dueNow')}</span>
                <div className={styles.title}>{task.title}</div>
                {task.remindAt ? (
                  <div className="small muted">{formatDateTime(task.remindAt)}</div>
                ) : null}
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-sm btn-icon"
                aria-label={t('common.close')}
                onClick={() => dismiss(task)}
              >
                <X size={14} aria-hidden="true" />
              </button>
            </div>

            <div className={styles.actions}>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={busy}
                onClick={() => void completeTask(task)}
              >
                <Check size={13} aria-hidden="true" />
                {t('reminder.markDone')}
              </button>
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy}
                onClick={() => void snoozeTask(task, 15)}
              >
                <Clock size={12} aria-hidden="true" />
                {t('reminder.snooze15')}
              </button>
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy}
                onClick={() => void snoozeTask(task, 60)}
              >
                {t('reminder.snooze60')}
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
