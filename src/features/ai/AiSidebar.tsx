import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AppWindow,
  ArrowUp,
  Bell,
  CheckCircle2,
  Database,
  FilePlus2,
  FileText,
  History,
  KeyRound,
  Loader2,
  Paperclip,
  Plus,
  Settings,
  ShieldAlert,
  Sparkles,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, errorCode, errorMessage } from '@/api/client';
import type { AiMessage, AiToolTrace } from '@/api/types';
import { SelectField } from '@/components/SelectField';
import { MarkdownPreview } from '@/features/notes/MarkdownPreview';
import { queryKeys } from '@/hooks/queryKeys';
import { t } from '@/i18n';
import { useAiChatStore, type AiChatActionEntry, type AiChatTurn } from '@/stores/aiChat';
import { useUiStore } from '@/stores/ui';
import { formatRelativeTime } from '@/utils/format';
import { AiActionCard } from './AiActionCard';
import styles from './AiSidebar.module.css';

const PASSWORD_PATTERN = /(密码|口令|password|passwd|pwd)\s*[是为:：=]\s*\S+/i;

const STARTERS = [
  { key: 'aiChat.starter1', Icon: FileText },
  { key: 'aiChat.starter2', Icon: Bell },
  { key: 'aiChat.starter3', Icon: KeyRound },
  { key: 'aiChat.starter4', Icon: AppWindow },
] as const;

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * Strips any in-progress or completed `workspace-action` JSON code fence while
 * streaming so the user sees clean Markdown + a subtle "preparing card" pill
 * instead of raw JSON syntax flashing across the bubble.
 */
function formatStreamingPreview(raw: string): { display: string; buildingAction: boolean } {
  const idx = raw.indexOf('```workspace-action');
  if (idx === -1) return { display: raw, buildingAction: false };
  return {
    display: raw.slice(0, idx).trimEnd(),
    buildingAction: true,
  };
}

function ToolTraceList({ traces }: { traces: AiToolTrace[] }) {
  if (traces.length === 0) return null;
  return (
    <div className={styles.toolTraceList}>
      {traces.map((trace) => (
        <div key={trace.id} className={styles.toolTracePill}>
          {trace.status === 'running' ? (
            <Loader2 size={12} className="spin" aria-hidden="true" style={{ color: 'var(--primary)', flex: 'none' }} />
          ) : (
            <CheckCircle2 size={12} aria-hidden="true" style={{ color: 'var(--success)', flex: 'none' }} />
          )}
          <span className="strong">{trace.label}</span>
          {trace.summary ? <span className="muted">· {trace.summary}</span> : null}
        </div>
      ))}
    </div>
  );
}

export function AiSidebar() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const open = useUiStore((state) => state.aiSidebarOpen);
  const setOpen = useUiStore((state) => state.setAiSidebarOpen);
  const addToast = useUiStore((state) => state.addToast);
  const online = useUiStore((state) => state.online);
  const noteCtx = useUiStore((state) => state.aiNoteContext);

  const sessions = useAiChatStore((state) => state.sessions);
  const activeSessionId = useAiChatStore((state) => state.activeSessionId);
  const newSession = useAiChatStore((state) => state.newSession);
  const selectSession = useAiChatStore((state) => state.selectSession);
  const deleteSession = useAiChatStore((state) => state.deleteSession);
  const appendTurn = useAiChatStore((state) => state.appendTurn);
  const markActionDone = useAiChatStore((state) => state.markActionDone);

  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [streamingText, setStreamingText] = useState('');
  const [streamingTools, setStreamingTools] = useState<AiToolTrace[]>([]);
  const [allowWorkspaceTools, setAllowWorkspaceTools] = useState(true);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [attachNote, setAttachNote] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const streamingTextRef = useRef('');
  const streamingToolsRef = useRef<AiToolTrace[]>([]);

  const aiSettingsQuery = useQuery({
    queryKey: queryKeys.aiSettings,
    queryFn: () => api.aiSettingsGet(),
    enabled: open,
    staleTime: 30_000,
  });
  const providersQuery = useQuery({
    queryKey: queryKeys.aiProviders,
    queryFn: () => api.aiProviderList(),
    enabled: open,
    staleTime: 30_000,
  });

  // Reset attachNote toggle whenever the user navigates away from a note or switches notes.
  const currentNoteId = noteCtx?.noteId ?? null;
  useEffect(() => {
    setAttachNote(false);
  }, [currentNoteId]);

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) ?? null,
    [sessions, activeSessionId],
  );
  const turns = useMemo(() => activeSession?.turns ?? [], [activeSession]);

  useEffect(() => {
    if (!open) return;
    messagesEndRef.current?.scrollIntoView({ behavior: sending ? 'auto' : 'smooth' });
  }, [open, turns.length, sending, streamingText, streamingTools.length]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const modelChoices = useMemo(() => {
    const list = providersQuery.data?.providers ?? [];
    const out: Array<{ value: string; label: string; providerId: string; model: string }> = [];
    for (const p of list) {
      const models = p.models.length > 0 ? p.models : [p.model];
      for (const m of models) {
        out.push({
          value: `${p.id}::${m}`,
          label: `${p.providerName} · ${m}`,
          providerId: p.id,
          model: m,
        });
      }
    }
    return out;
  }, [providersQuery.data]);

  const activeChoice = useMemo(() => {
    const list = providersQuery.data?.providers ?? [];
    const active = list.find((p) => p.id === providersQuery.data?.activeProviderId) ?? list.find((p) => p.active);
    return active ? `${active.id}::${active.model}` : '';
  }, [providersQuery.data]);

  if (!open) return null;

  const settings = aiSettingsQuery.data;
  const configured = Boolean(settings?.enabled && settings?.keySet);
  const canSend = online && configured && !sending;
  const passwordSuspected = PASSWORD_PATTERN.test(input);

  const switchModel = async (compound: string) => {
    const choice = modelChoices.find((c) => c.value === compound);
    if (!choice) return;
    try {
      await api.aiProviderActivate({ id: choice.providerId, model: choice.model });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.aiProviders }),
        queryClient.invalidateQueries({ queryKey: queryKeys.aiSettings }),
      ]);
    } catch (raw) {
      addToast({ kind: 'error', message: errorMessage(raw), persistent: true });
    }
  };

  const stopStreaming = () => {
    abortRef.current?.abort();
  };

  const sendMessage = async (textOverride?: string, mode: 'chat' | 'summarize_to_note' = 'chat') => {
    const text = (textOverride ?? input).trim();
    if (!text || sending) return;
    if (!online) {
      setErrorBanner(t('notes.aiOffline'));
      return;
    }
    if (!configured) {
      setErrorBanner(t('notes.aiNotConfiguredBody'));
      return;
    }

    setErrorBanner(null);
    setHistoryOpen(false);
    const sid = activeSessionId && sessions.some((s) => s.id === activeSessionId) ? activeSessionId : newSession();
    const existingTurns = useAiChatStore.getState().sessions.find((s) => s.id === sid)?.turns ?? [];

    const includeNote = Boolean(attachNote && noteCtx && noteCtx.sensitivity !== 'secret');
    const userTurn: AiChatTurn = {
      id: makeId('turn'),
      role: 'user',
      content: text,
      at: new Date().toISOString(),
      attachedNoteTitle: includeNote && noteCtx ? noteCtx.title || t('notes.untitled') : undefined,
    };
    appendTurn(sid, userTurn);
    if (!textOverride) setInput('');
    setSending(true);
    setStreamingText('');
    setStreamingTools([]);
    streamingTextRef.current = '';
    streamingToolsRef.current = [];

    const ac = new AbortController();
    abortRef.current = ac;

    try {
      const apiMessages: AiMessage[] = [...existingTurns, userTurn].slice(-20).map((turn) => ({
        role: turn.role,
        content: turn.content,
      }));
      const chatReq = {
        messages: apiMessages,
        mode,
        allowWorkspaceTools,
        attachedNote:
          includeNote && noteCtx
            ? {
                itemId: noteCtx.noteId,
                title: noteCtx.title,
                bodyMd: noteCtx.bodyMd,
                sensitivity: noteCtx.sensitivity,
                allowPrivate: noteCtx.sensitivity === 'private' ? true : undefined,
              }
            : null,
      };

      const res = api.aiChatStream
        ? await api.aiChatStream(chatReq, {
            signal: ac.signal,
            onDelta(delta) {
              streamingTextRef.current += delta;
              setStreamingText(streamingTextRef.current);
            },
            onTool(trace) {
              const prev = streamingToolsRef.current;
              const idx = prev.findIndex((item) => item.id === trace.id);
              const next = idx >= 0 ? prev.map((item, i) => (i === idx ? trace : item)) : [...prev, trace];
              streamingToolsRef.current = next;
              setStreamingTools(next);
            },
          })
        : await api.aiChat(chatReq);

      const actionEntries: AiChatActionEntry[] = res.actions.map((proposal) => ({
        id: makeId('act'),
        proposal,
        status: 'pending',
      }));

      appendTurn(sid, {
        id: makeId('turn'),
        role: 'assistant',
        content: res.reply,
        at: new Date().toISOString(),
        provider: res.provider,
        model: res.model,
        toolTraces: res.toolTraces && res.toolTraces.length > 0 ? res.toolTraces : undefined,
        actions: actionEntries.length > 0 ? actionEntries : undefined,
      });
      void queryClient.invalidateQueries({ queryKey: queryKeys.aiLogs });
    } catch (raw) {
      if (errorCode(raw) === 'AI_CANCELLED') {
        const partial = formatStreamingPreview(streamingTextRef.current).display.trim();
        if (partial) {
          appendTurn(sid, {
            id: makeId('turn'),
            role: 'assistant',
            content: `${partial}\n\n${t('aiChat.stoppedNotice')}`,
            at: new Date().toISOString(),
            toolTraces: streamingToolsRef.current.length > 0 ? streamingToolsRef.current : undefined,
          });
        }
      } else {
        setErrorBanner(errorMessage(raw));
      }
    } finally {
      abortRef.current = null;
      setSending(false);
      setStreamingText('');
      setStreamingTools([]);
      streamingTextRef.current = '';
      streamingToolsRef.current = [];
    }
  };

  return (
    <aside className={styles.sidebar} aria-label={t('aiSidebar.title')} data-testid="ai-chat-sidebar">
      {/* Header */}
      <div className={styles.header}>
        <span className={styles.headerIcon} aria-hidden="true">
          <Sparkles size={14} />
        </span>
        <div className="strong truncate" style={{ flex: 1, fontSize: 13.5 }}>
          {t('aiSidebar.title')}
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-sm btn-icon"
          title={t('aiChat.newSession')}
          aria-label={t('aiChat.newSession')}
          onClick={() => {
            newSession();
            setHistoryOpen(false);
            setErrorBanner(null);
          }}
        >
          <Plus size={15} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-sm btn-icon"
          title={t('aiChat.history')}
          aria-label={t('aiChat.history')}
          aria-expanded={historyOpen}
          onClick={() => setHistoryOpen((prev) => !prev)}
        >
          <History size={15} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-sm btn-icon"
          title={t('notes.aiGoSettings')}
          aria-label={t('notes.aiGoSettings')}
          onClick={() => navigate('/settings/ai')}
        >
          <Settings size={14} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-sm btn-icon"
          aria-label={t('aiSidebar.close')}
          onClick={() => setOpen(false)}
        >
          <X size={15} aria-hidden="true" />
        </button>
      </div>

      {/* History Popover */}
      {historyOpen ? (
        <div className={styles.historyPopover} role="region" aria-label={t('aiChat.history')}>
          <div className="small faint" style={{ padding: '2px 6px 4px', fontWeight: 600 }}>
            {t('aiChat.history')}
          </div>
          {sessions.length === 0 ? (
            <div className="small muted" style={{ padding: 8 }}>
              {t('aiChat.historyEmpty')}
            </div>
          ) : (
            sessions.map((s) => (
              <div
                key={s.id}
                className={`${styles.historyRow} ${s.id === activeSession?.id ? styles.historyRowActive : ''}`}
              >
                <button
                  type="button"
                  style={{ border: 'none', background: 'transparent', padding: 0, flex: 1, minWidth: 0, textAlign: 'left' }}
                  onClick={() => {
                    selectSession(s.id);
                    setHistoryOpen(false);
                  }}
                >
                  <div className="small strong truncate">{s.title || t('aiChat.newSession')}</div>
                  <div className="small faint">{formatRelativeTime(s.updatedAt)}</div>
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm btn-icon"
                  aria-label={t('common.delete')}
                  onClick={() => deleteSession(s.id)}
                >
                  <Trash2 size={12} aria-hidden="true" />
                </button>
              </div>
            ))
          )}
        </div>
      ) : null}

      {/* Model Switcher Strip */}
      <div className={styles.modelStrip}>
        {!online ? (
          <span className="small" style={{ color: 'var(--warning)' }}>
            {t('notes.aiOffline')}
          </span>
        ) : configured && modelChoices.length > 0 ? (
          <div style={{ flex: 1, minWidth: 0 }}>
            <SelectField
              value={activeChoice}
              onChange={(val) => void switchModel(val)}
              ariaLabel={t('aiSidebar.switchModel')}
              options={modelChoices.map((c) => ({ value: c.value, label: c.label }))}
            />
          </div>
        ) : (
          <div className="row" style={{ flex: 1, justifyContent: 'space-between' }}>
            <span className="small muted">{t('notes.aiNotConfiguredTitle')}</span>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => navigate('/settings/ai')}>
              {t('notes.aiGoSettings')}
            </button>
          </div>
        )}
      </div>

      {/* Messages */}
      <div className={styles.messages}>
        {turns.length === 0 ? (
          <div className={styles.welcome}>
            <div className={styles.welcomeHead}>
              <span className={styles.welcomeEmblem} aria-hidden="true">
                <Sparkles size={20} />
              </span>
              <div className="strong" style={{ fontSize: 15 }}>
                {t('aiChat.welcomeTitle')}
              </div>
              <div className="small muted" style={{ lineHeight: 1.55, maxWidth: 320 }}>
                {t('aiChat.welcomeDesc')}
              </div>
            </div>
            <div className={styles.starterList}>
              {STARTERS.map(({ key, Icon }) => {
                const prompt = t(key);
                return (
                  <button
                    key={key}
                    type="button"
                    className={styles.starterBtn}
                    disabled={!canSend}
                    onClick={() => void sendMessage(prompt)}
                  >
                    <Icon size={14} color="var(--primary)" aria-hidden="true" style={{ flex: 'none' }} />
                    <span>{prompt}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
          turns.map((turn) =>
            turn.role === 'user' ? (
              <div key={turn.id} className={styles.turnUser}>
                {turn.attachedNoteTitle ? (
                  <span className="badge badge-muted">
                    <Paperclip size={10} aria-hidden="true" />
                    {turn.attachedNoteTitle}
                  </span>
                ) : null}
                <div className={styles.bubbleUser}>{turn.content}</div>
              </div>
            ) : (
              <div key={turn.id} className={styles.turnAssistant}>
                {turn.toolTraces && turn.toolTraces.length > 0 ? (
                  <ToolTraceList traces={turn.toolTraces} />
                ) : null}
                <div className={styles.bubbleAssistant}>
                  <MarkdownPreview
                    content={turn.content}
                    compact
                    onExternalLink={(url) => void api.openExternal({ url })}
                  />
                </div>
                {turn.actions && activeSession ? (
                  <div className="stack" style={{ gap: 8 }}>
                    {turn.actions.map((entry) => (
                      <AiActionCard
                        key={entry.id}
                        entry={entry}
                        onDone={(createdId, createdRoute) =>
                          markActionDone(activeSession.id, turn.id, entry.id, createdId, createdRoute)
                        }
                      />
                    ))}
                  </div>
                ) : null}
              </div>
            ),
          )
        )}

        {sending ? (
          <div className={styles.turnAssistant} data-testid="ai-streaming-turn">
            {streamingTools.length > 0 ? <ToolTraceList traces={streamingTools} /> : null}
            {streamingText ? (() => {
              const preview = formatStreamingPreview(streamingText);
              return (
                <div className={styles.bubbleAssistant}>
                  {preview.display ? (
                    <MarkdownPreview
                      content={preview.display}
                      compact
                      onExternalLink={(url) => void api.openExternal({ url })}
                    />
                  ) : null}
                  {preview.buildingAction ? (
                    <div className={styles.preparingAction}>
                      <Loader2 size={12} className="spin" aria-hidden="true" />
                      <span>{t('aiChat.preparingActionCard')}</span>
                    </div>
                  ) : (
                    <span className={styles.streamCursor} aria-hidden="true" />
                  )}
                </div>
              );
            })() : (
              <div className={styles.thinkingBubble}>
                <Loader2 size={14} className="spin" aria-hidden="true" />
                <span>{t('aiChat.thinking')}</span>
              </div>
            )}
          </div>
        ) : null}

        {errorBanner ? (
          <div className="banner banner-danger" role="alert">
            {errorBanner}
          </div>
        ) : null}

        <div ref={messagesEndRef} />
      </div>

      {/* Composer Footer */}
      <div className={styles.composerWrap}>
        <div className={styles.quickActionBar}>
          <button
            type="button"
            className={`${styles.attachChip} ${allowWorkspaceTools ? styles.attachChipActive : ''}`}
            aria-pressed={allowWorkspaceTools}
            title={t('aiChat.workspaceToolsTitle')}
            onClick={() => setAllowWorkspaceTools((prev) => !prev)}
          >
            <Database size={11} aria-hidden="true" />
            <span>{allowWorkspaceTools ? t('aiChat.workspaceToolsOn') : t('aiChat.workspaceToolsOff')}</span>
          </button>
          {noteCtx && noteCtx.sensitivity !== 'secret' ? (
            <button
              type="button"
              className={`${styles.attachChip} ${attachNote ? styles.attachChipActive : ''}`}
              aria-pressed={attachNote}
              onClick={() => setAttachNote((prev) => !prev)}
            >
              <Paperclip size={11} aria-hidden="true" />
              <span className="truncate" style={{ maxWidth: 145 }}>
                {t('aiChat.attachNote', { title: noteCtx.title || t('notes.untitled') })}
              </span>
            </button>
          ) : null}
          {turns.length >= 2 ? (
            <button
              type="button"
              className={styles.summarizeBtn}
              data-testid="ai-summarize-to-note"
              disabled={!canSend}
              onClick={() => void sendMessage(t('aiChat.summarizeToNote'), 'summarize_to_note')}
            >
              <FilePlus2 size={12} aria-hidden="true" />
              <span>{t('aiChat.summarizeToNote')}</span>
            </button>
          ) : null}
        </div>

        {attachNote && noteCtx?.sensitivity === 'private' ? (
          <div className="small" style={{ color: 'var(--warning)' }}>
            {t('aiChat.privateNoteWarn')}
          </div>
        ) : null}

        {passwordSuspected ? (
          <div className="banner banner-warning" role="status" style={{ padding: '7px 10px', fontSize: 12 }}>
            <ShieldAlert size={14} aria-hidden="true" style={{ flex: 'none' }} />
            <span>{t('aiChat.passwordDetectedWarn')}</span>
          </div>
        ) : null}

        <div className={styles.inputBox}>
          <textarea
            className={styles.textarea}
            data-testid="ai-chat-input"
            rows={2}
            value={input}
            placeholder={t('aiChat.inputPlaceholder')}
            aria-label={t('aiChat.inputPlaceholder')}
            disabled={sending}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                void sendMessage();
              }
            }}
          />
          {sending ? (
            <button
              type="button"
              className={`${styles.sendBtn} ${styles.stopBtn}`}
              data-testid="ai-chat-stop"
              aria-label={t('aiChat.stop')}
              title={t('aiChat.stop')}
              onClick={stopStreaming}
            >
              <Square size={12} fill="currentColor" aria-hidden="true" />
            </button>
          ) : (
            <button
              type="button"
              className={styles.sendBtn}
              data-testid="ai-chat-send"
              aria-label={t('aiChat.send')}
              disabled={!canSend || !input.trim()}
              onClick={() => void sendMessage()}
            >
              <ArrowUp size={16} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
    </aside>
  );
}
