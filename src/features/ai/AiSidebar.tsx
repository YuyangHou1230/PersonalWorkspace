import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CheckSquare,
  FileText,
  Heading,
  ListChecks,
  Settings,
  Sparkles,
  Tag,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, errorMessage } from '@/api/client';
import type { AiFeature } from '@/api/types';
import { SensitivityBadge } from '@/components/Badges';
import { SelectField } from '@/components/SelectField';
import { queryKeys } from '@/hooks/queryKeys';
import { t } from '@/i18n';
import { useUiStore } from '@/stores/ui';
import styles from './AiSidebar.module.css';

const FEATURES: Array<{ id: AiFeature; labelKey: string; Icon: typeof FileText }> = [
  { id: 'summary', labelKey: 'notes.aiFeature.summary', Icon: FileText },
  { id: 'title', labelKey: 'notes.aiFeature.title', Icon: Heading },
  { id: 'tags', labelKey: 'notes.aiFeature.tags', Icon: Tag },
  { id: 'todos', labelKey: 'notes.aiFeature.todos', Icon: ListChecks },
];

export function AiSidebar() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const open = useUiStore((state) => state.aiSidebarOpen);
  const setOpen = useUiStore((state) => state.setAiSidebarOpen);
  const addToast = useUiStore((state) => state.addToast);
  const online = useUiStore((state) => state.online);
  const noteCtx = useUiStore((state) => state.aiNoteContext);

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

  const result = noteCtx?.result ?? null;
  const [selectedTitle, setSelectedTitle] = useState('');
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [selectedTodos, setSelectedTodos] = useState<string[]>([]);

  useEffect(() => {
    if (!result) {
      setSelectedTitle('');
      setSelectedTags([]);
      setSelectedTodos([]);
      return;
    }
    setSelectedTitle(result.titles?.[0] ?? '');
    setSelectedTags((result.tags ?? []).map((tag) => tag.tagId));
    setSelectedTodos(result.todos ? [...result.todos] : []);
  }, [result]);

  if (!open) return null;

  const settings = aiSettingsQuery.data;
  const configured = Boolean(settings?.enabled && settings?.keySet);
  const canRun = online && configured;

  const toggleTag = (tagId: string) => {
    setSelectedTags((prev) => (prev.includes(tagId) ? prev.filter((id) => id !== tagId) : [...prev, tagId]));
  };

  const toggleTodo = (todo: string) => {
    setSelectedTodos((prev) => (prev.includes(todo) ? prev.filter((item) => item !== todo) : [...prev, todo]));
  };

  return (
    <aside className={styles.sidebar} aria-label={t('aiSidebar.title')}>
      <div className={styles.header}>
        <span className={styles.headerIcon} aria-hidden="true">
          <Sparkles size={14} />
        </span>
        <div className="strong" style={{ flex: 1, fontSize: 13.5 }}>
          {t('aiSidebar.title')}
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-sm btn-icon"
          aria-label={t('aiSidebar.close')}
          onClick={() => setOpen(false)}
        >
          <X size={15} aria-hidden="true" />
        </button>
      </div>

      <div className={styles.body}>
        {/* Connection / configuration status */}
        {!online ? (
          <div className="banner banner-warning">{t('notes.aiOffline')}</div>
        ) : aiSettingsQuery.isLoading ? (
          <div className="skeleton" style={{ height: 42 }} />
        ) : configured ? (
          <div className={styles.contextCard} style={{ gap: 8 }}>
            <div className="row" style={{ justifyContent: 'space-between', gap: 8 }}>
              <span className="small faint">{t('aiSidebar.switchModel')}</span>
              <button
                type="button"
                className="btn btn-ghost btn-sm btn-icon"
                title={t('notes.aiGoSettings')}
                aria-label={t('notes.aiGoSettings')}
                onClick={() => navigate('/settings/ai')}
              >
                <Settings size={14} aria-hidden="true" />
              </button>
            </div>
            {modelChoices.length > 0 ? (
              <SelectField
                value={activeChoice}
                onChange={(val) => void switchModel(val)}
                ariaLabel={t('aiSidebar.switchModel')}
                options={modelChoices.map((c) => ({ value: c.value, label: c.label }))}
              />
            ) : (
              <div className="strong truncate">{settings?.model || settings?.provider}</div>
            )}
            <div className="small faint">{t('aiSidebar.readyHint')}</div>
          </div>
        ) : (
          <div className={styles.contextCard}>
            <div className="strong">{t('notes.aiNotConfiguredTitle')}</div>
            <div className="small muted">{t('notes.aiNotConfiguredBody')}</div>
            <div>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => navigate('/settings/ai')}>
                {t('notes.aiGoSettings')}
              </button>
            </div>
          </div>
        )}

        {/* Active note context & actions */}
        {noteCtx ? (
          <>
            <div className={styles.contextCard}>
              <div className="row" style={{ justifyContent: 'space-between', gap: 8 }}>
                <span className="small faint">{t('aiSidebar.currentNote')}</span>
                <SensitivityBadge level={noteCtx.sensitivity} />
              </div>
              <div className="strong truncate">{noteCtx.title || t('notes.untitled')}</div>
            </div>

            <div className={styles.featureGrid}>
              {FEATURES.map(({ id, labelKey, Icon }) => (
                <button
                  key={id}
                  type="button"
                  className={styles.featureBtn}
                  disabled={!online}
                  onClick={() => noteCtx.onRunFeature(id)}
                >
                  <span className={styles.featureBtnIcon} aria-hidden="true">
                    <Icon size={13} />
                  </span>
                  <span className="truncate">{t(labelKey)}</span>
                </button>
              ))}
            </div>

            {result ? (
              <div className="stack" style={{ gap: 10 }}>
                <div className={styles.resultHeader}>
                  <span className="field-label">{t('notes.aiDrawerTitle')}</span>
                  <button
                    type="button"
                    className="btn-link small"
                    onClick={() => noteCtx.onClearResult()}
                  >
                    {t('common.clear')}
                  </button>
                </div>

                {result.summary ? (
                  <section className={styles.resultCard}>
                    <div className="field-label">{t('notes.aiSuggestedSummary')}</div>
                    <div style={{ fontSize: 13, lineHeight: 1.65, whiteSpace: 'pre-wrap' }}>{result.summary}</div>
                    <div>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={noteCtx.applying}
                        onClick={() => void noteCtx.onApply({ summary: result.summary })}
                      >
                        {t('notes.aiApplySummary')}
                      </button>
                    </div>
                  </section>
                ) : null}

                {result.titles && result.titles.length > 0 ? (
                  <section className={styles.resultCard}>
                    <div className="field-label">{t('notes.aiSuggestedTitle')}</div>
                    <div className="stack" style={{ gap: 5 }}>
                      {result.titles.map((candidate) => (
                        <label key={candidate} className="checkbox-row" style={{ alignItems: 'center' }}>
                          <input
                            type="radio"
                            name="ai-sidebar-title-candidate"
                            checked={selectedTitle === candidate}
                            onChange={() => setSelectedTitle(candidate)}
                          />
                          <span>{candidate}</span>
                        </label>
                      ))}
                    </div>
                    <div>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={noteCtx.applying || !selectedTitle}
                        onClick={() => void noteCtx.onApply({ title: selectedTitle })}
                      >
                        {t('notes.aiApplyTitle')}
                      </button>
                    </div>
                  </section>
                ) : null}

                {result.tags && result.tags.length > 0 ? (
                  <section className={styles.resultCard}>
                    <div className="field-label">{t('notes.aiSuggestedTags')}</div>
                    <div className="stack" style={{ gap: 5 }}>
                      {result.tags.map((tag) => (
                        <label key={tag.tagId} className="checkbox-row" style={{ alignItems: 'center' }}>
                          <input
                            type="checkbox"
                            checked={selectedTags.includes(tag.tagId)}
                            onChange={() => toggleTag(tag.tagId)}
                          />
                          <span>{tag.name}</span>
                        </label>
                      ))}
                    </div>
                    <div>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={noteCtx.applying || selectedTags.length === 0}
                        onClick={() => void noteCtx.onApply({ tagIds: selectedTags })}
                      >
                        {t('notes.aiApplyTags')}
                      </button>
                    </div>
                  </section>
                ) : null}

                {result.todos && result.todos.length > 0 ? (
                  <section className={styles.resultCard}>
                    <div className="field-label">{t('notes.aiSuggestedTodos')}</div>
                    <div className="stack" style={{ gap: 5 }}>
                      {result.todos.map((todo) => (
                        <label key={todo} className="checkbox-row" style={{ alignItems: 'center' }}>
                          <input
                            type="checkbox"
                            checked={selectedTodos.includes(todo)}
                            onChange={() => toggleTodo(todo)}
                          />
                          <span>{todo}</span>
                        </label>
                      ))}
                    </div>
                    <div>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={noteCtx.applying || selectedTodos.length === 0}
                        onClick={() => void noteCtx.onApply({ todos: selectedTodos })}
                      >
                        <CheckSquare size={12} aria-hidden="true" />
                        {t('notes.aiApplyTodos')}
                      </button>
                    </div>
                  </section>
                ) : null}
              </div>
            ) : (
              <div className="small muted" style={{ padding: '4px 2px' }}>
                {canRun ? t('aiSidebar.pickActionHint') : null}
              </div>
            )}
          </>
        ) : (
          <div className={styles.contextCard}>
            <div className="strong">{t('aiSidebar.noNoteTitle')}</div>
            <div className="small muted">{t('aiSidebar.noNoteBody')}</div>
            <div>
              <button type="button" className="btn btn-sm" onClick={() => navigate('/notes')}>
                <FileText size={13} aria-hidden="true" />
                {t('aiSidebar.goNotes')}
              </button>
            </div>
          </div>
        )}

        <div className={styles.privacyNote}>{t('aiSidebar.privacyNote')}</div>
      </div>
    </aside>
  );
}
