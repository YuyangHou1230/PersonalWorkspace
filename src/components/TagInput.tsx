import { useEffect, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { api, errorMessage } from '@/api/client';
import type { Tag } from '@/api/types';
import { t } from '@/i18n';
import { useUiStore } from '@/stores/ui';

export interface TagInputProps {
  /** Selected tag ids. */
  value: string[];
  onChange: (ids: string[]) => void;
  /** Available tags for autocomplete (from tag_list). */
  available: Tag[];
  id?: string;
  ariaLabel?: string;
  placeholder?: string;
}

export function TagInput({ value, onChange, available, id, ariaLabel, placeholder }: TagInputProps) {
  const [input, setInput] = useState('');
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const addToast = useUiStore((state) => state.addToast);

  const selectedNames = useMemo(() => {
    const map = new Map(available.map((tag) => [tag.id, tag.name]));
    return value.map((tagId) => ({ id: tagId, name: map.get(tagId) ?? tagId }));
  }, [value, available]);

  const suggestions = useMemo(() => {
    const needle = input.trim().toLowerCase();
    return available
      .filter((tag) => !value.includes(tag.id))
      .filter((tag) => !needle || tag.name.toLowerCase().includes(needle))
      .slice(0, 8);
  }, [available, input, value]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [open]);

  const addTagId = (tagId: string) => {
    if (!value.includes(tagId)) onChange([...value, tagId]);
    setInput('');
    setOpen(false);
  };

  const commitInput = async () => {
    const name = input.trim().replace(/,+$/, '');
    if (!name || busy) return;
    const existing = available.find((tag) => tag.name.toLowerCase() === name.toLowerCase());
    if (existing) {
      addTagId(existing.id);
      return;
    }
    setBusy(true);
    try {
      const result = await api.tagEnsure({ names: [name] });
      const tag = result.tags[0];
      if (tag) {
        if (!value.includes(tag.id)) onChange([...value, tag.id]);
        setInput('');
        setOpen(false);
      }
    } catch (error) {
      addToast({ kind: 'error', message: errorMessage(error), persistent: true });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      ref={rootRef}
      style={{
        position: 'relative',
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: 4,
        minHeight: 32,
        padding: '3px 6px',
        border: '1px solid var(--border)',
        borderRadius: 'var(--radius-sm)',
        background: 'var(--surface)',
      }}
    >
      {selectedNames.map((tag) => (
        <span key={tag.id} className="chip">
          {tag.name}
          <button
            type="button"
            className="btn-link"
            aria-label={t('tag.remove', { name: tag.name })}
            onClick={() => onChange(value.filter((tagId) => tagId !== tag.id))}
            style={{ border: 'none', background: 'none', padding: 0, display: 'inline-flex', color: 'var(--text-muted)' }}
          >
            <X size={11} aria-hidden="true" />
          </button>
        </span>
      ))}
      <input
        id={id}
        className="input-sm"
        style={{ flex: 1, minWidth: 90, border: 'none', background: 'transparent', padding: '2px 4px', outline: 'none' }}
        value={input}
        aria-label={ariaLabel ?? t('tag.label')}
        placeholder={placeholder ?? t('tag.placeholder')}
        onChange={(e) => {
          const next = e.target.value;
          if (next.endsWith(',') || next.endsWith('，')) {
            setInput(next.slice(0, -1));
            setOpen(true);
            void commitInputWithName(next.slice(0, -1));
          } else {
            setInput(next);
            setOpen(true);
          }
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            void commitInput();
          } else if (e.key === 'Backspace' && input === '' && value.length > 0) {
            onChange(value.slice(0, -1));
          } else if (e.key === 'Escape') {
            setOpen(false);
          }
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => {
          // allow clicking a suggestion before closing
          window.setTimeout(() => setOpen(false), 120);
        }}
      />
      {open && suggestions.length > 0 ? (
        <div
          className="popover-content"
          style={{ position: 'absolute', top: '100%', left: 0, right: 0, marginTop: 4, padding: 4, maxHeight: 220, overflow: 'auto', zIndex: 50 }}
          role="listbox"
        >
          {suggestions.map((tag) => (
            <button
              key={tag.id}
              type="button"
              className="menu-item"
              style={{ width: '100%', border: 'none', background: 'transparent', textAlign: 'left' }}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => addTagId(tag.id)}
            >
              {tag.name}
              <span className="small faint" style={{ marginLeft: 'auto' }}>
                {tag.count}
              </span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );

  async function commitInputWithName(name: string) {
    const trimmed = name.trim();
    if (!trimmed) return;
    const existing = available.find((tag) => tag.name.toLowerCase() === trimmed.toLowerCase());
    if (existing) {
      addTagId(existing.id);
      return;
    }
    try {
      const result = await api.tagEnsure({ names: [trimmed] });
      const tag = result.tags[0];
      if (tag) addTagId(tag.id);
    } catch (error) {
      addToast({ kind: 'error', message: errorMessage(error), persistent: true });
    }
  }
}
