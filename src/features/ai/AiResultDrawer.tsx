import { X, Sparkles } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { AiResult } from '@/api/types';
import { t } from '@/i18n';

export interface AiApplyPayload {
  summary?: string;
  title?: string;
  tagIds?: string[];
  todos?: string[];
}

export interface AiResultDrawerProps {
  open: boolean;
  result: AiResult | null;
  applying?: boolean;
  onClose: () => void;
  onApply: (payload: AiApplyPayload) => void | Promise<void>;
}

/** AI suggestions as cards (design 9.3). Content is only applied when the user clicks. */
export function AiResultDrawer({ open, result, applying = false, onClose, onApply }: AiResultDrawerProps) {
  const [selectedTitle, setSelectedTitle] = useState<string>('');
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [selectedTodos, setSelectedTodos] = useState<string[]>([]);

  useEffect(() => {
    if (!result) return;
    setSelectedTitle(result.titles?.[0] ?? '');
    setSelectedTags((result.tags ?? []).map((tag) => tag.tagId));
    setSelectedTodos(result.todos ? [...result.todos] : []);
  }, [result]);

  if (!open || !result) return null;

  const toggleTag = (tagId: string) => {
    setSelectedTags((prev) => (prev.includes(tagId) ? prev.filter((id) => id !== tagId) : [...prev, tagId]));
  };

  const toggleTodo = (todo: string) => {
    setSelectedTodos((prev) => (prev.includes(todo) ? prev.filter((item) => item !== todo) : [...prev, todo]));
  };

  return (
    <aside
      aria-label={t('notes.aiDrawerTitle')}
      style={{
        width: 376,
        flex: 'none',
        borderLeft: '1px solid var(--border)',
        background: 'var(--surface-2)',
        display: 'flex',
        flexDirection: 'column',
        minHeight: 0,
      }}
    >
      <div className="row" style={{ padding: '12px 14px', borderBottom: '1px solid var(--border)', background: 'var(--surface)' }}>
        <Sparkles size={15} color="var(--primary)" aria-hidden="true" />
        <div className="strong" style={{ flex: 1 }}>
          {t('notes.aiDrawerTitle')}
        </div>
        <button type="button" className="btn btn-ghost btn-sm btn-icon" aria-label={t('notes.aiDrawerClose')} onClick={onClose}>
          <X size={15} aria-hidden="true" />
        </button>
      </div>
      <div style={{ flex: 1, overflow: 'auto', padding: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
        {result.summary ? (
          <section className="card card-pad" style={{ padding: 10 }}>
            <div className="field-label" style={{ marginBottom: 6 }}>
              {t('notes.aiSuggestedSummary')}
            </div>
            <div style={{ fontSize: 13, lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>{result.summary}</div>
            <div style={{ marginTop: 8 }}>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={applying}
                onClick={() => void onApply({ summary: result.summary })}
              >
                {t('notes.aiApplySummary')}
              </button>
            </div>
          </section>
        ) : null}

        {result.titles && result.titles.length > 0 ? (
          <section className="card card-pad" style={{ padding: 10 }}>
            <div className="field-label" style={{ marginBottom: 6 }}>
              {t('notes.aiSuggestedTitle')}
            </div>
            <div className="stack" style={{ gap: 4 }}>
              {result.titles.map((candidate) => (
                <label key={candidate} className="checkbox-row" style={{ alignItems: 'center' }}>
                  <input
                    type="radio"
                    name="ai-title-candidate"
                    checked={selectedTitle === candidate}
                    onChange={() => setSelectedTitle(candidate)}
                  />
                  <span>{candidate}</span>
                </label>
              ))}
            </div>
            <div style={{ marginTop: 8 }}>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={applying || !selectedTitle}
                onClick={() => void onApply({ title: selectedTitle })}
              >
                {t('notes.aiApplyTitle')}
              </button>
            </div>
          </section>
        ) : null}

        {result.tags && result.tags.length > 0 ? (
          <section className="card card-pad" style={{ padding: 10 }}>
            <div className="field-label" style={{ marginBottom: 6 }}>
              {t('notes.aiSuggestedTags')}
            </div>
            <div className="stack" style={{ gap: 4 }}>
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
            <div style={{ marginTop: 8 }}>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={applying || selectedTags.length === 0}
                onClick={() => void onApply({ tagIds: selectedTags })}
              >
                {t('notes.aiApplyTags')}
              </button>
            </div>
          </section>
        ) : null}

        {result.todos && result.todos.length > 0 ? (
          <section className="card card-pad" style={{ padding: 10 }}>
            <div className="field-label" style={{ marginBottom: 6 }}>
              {t('notes.aiSuggestedTodos')}
            </div>
            <div className="stack" style={{ gap: 4 }}>
              {result.todos.map((todo) => (
                <label key={todo} className="checkbox-row" style={{ alignItems: 'flex-start' }}>
                  <input
                    type="checkbox"
                    checked={selectedTodos.includes(todo)}
                    onChange={() => toggleTodo(todo)}
                  />
                  <span>{todo}</span>
                </label>
              ))}
            </div>
            <div style={{ marginTop: 8 }}>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={applying || selectedTodos.length === 0}
                onClick={() => void onApply({ todos: selectedTodos })}
              >
                {t('notes.aiApplyTodos')}
              </button>
            </div>
          </section>
        ) : null}

        {result.summary || result.titles?.length || result.tags?.length || result.todos?.length ? null : (
          <div className="small muted">{t('notes.aiFailed')}</div>
        )}
      </div>
    </aside>
  );
}
