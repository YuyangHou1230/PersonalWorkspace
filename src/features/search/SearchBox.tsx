import { useQuery } from '@tanstack/react-query';
import { Search as SearchIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '@/api/client';
import type { SearchGroup } from '@/api/types';
import { queryKeys } from '@/hooks/queryKeys';
import { t } from '@/i18n';
import { itemRoute } from '@/utils/routes';

export function SearchBox() {
  const navigate = useNavigate();
  const [value, setValue] = useState('');
  const [debounced, setDebounced] = useState('');
  const [focused, setFocused] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value.trim()), 150);
    return () => window.clearTimeout(timer);
  }, [value]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey && !event.altKey && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
        setFocused(true);
      }
    };
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setFocused(false);
    };
    window.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, []);

  const query = useQuery({
    queryKey: queryKeys.search(`top:${debounced}`),
    queryFn: () => api.searchQuery({ q: debounced, limit: 8 }),
    enabled: debounced.length > 0,
    staleTime: 5000,
  });

  const showDropdown = focused && value.trim().length > 0;
  const groups: SearchGroup[] = query.data?.groups ?? [];

  const go = (path: string) => {
    navigate(path);
    setFocused(false);
    setValue('');
    setDebounced('');
  };

  const submit = () => {
    const q = value.trim();
    if (!q) return;
    setFocused(false);
    navigate(`/search?q=${encodeURIComponent(q)}`);
  };

  const groupLabel = (type: SearchGroup['type']) => {
    if (type === 'note') return t('topbar.searchGroupNote');
    if (type === 'software') return t('topbar.searchGroupSoftware');
    return t('topbar.searchGroupCredential');
  };

  return (
    <div ref={rootRef} style={{ position: 'relative', flex: '1 1 0', maxWidth: 440, minWidth: 0 }}>
      <SearchIcon
        size={14}
        aria-hidden="true"
        style={{ position: 'absolute', left: 11, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-faint)', pointerEvents: 'none' }}
      />
      <input
        ref={inputRef}
        className="input"
        style={{
          paddingLeft: 32,
          paddingRight: value ? 10 : 54,
          height: 34,
          minHeight: 34,
          borderRadius: 'var(--radius-md)',
          background: focused ? 'var(--surface)' : 'var(--surface-2)',
          borderColor: focused ? 'var(--primary)' : 'var(--border)',
          boxShadow: focused ? '0 0 0 3px var(--primary-ring)' : 'none',
        }}
        type="search"
        value={value}
        placeholder={t('topbar.searchPlaceholder')}
        aria-label={t('topbar.searchLabel')}
        onChange={(event) => setValue(event.target.value)}
        onFocus={() => setFocused(true)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            submit();
          } else if (event.key === 'Escape') {
            event.preventDefault();
            setFocused(false);
            inputRef.current?.blur();
          }
        }}
      />
      {!value && !focused ? (
        <span
          className="kbd"
          aria-hidden="true"
          style={{ position: 'absolute', right: 8, top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none' }}
        >
          Ctrl+K
        </span>
      ) : null}
      {showDropdown ? (
        <div
          className="popover-content"
          role="listbox"
          aria-label={t('topbar.searchResults')}
          style={{ position: 'absolute', top: '100%', left: 0, right: 0, marginTop: 6, maxHeight: 420, overflow: 'auto', padding: 4, zIndex: 90 }}
        >
          {query.isLoading ? (
            <div className="small muted" style={{ padding: 8 }}>
              {t('state.loading')}
            </div>
          ) : (
            <>
              {groups.map((group) => (
                <div key={group.type}>
                  <div className="menu-label">{groupLabel(group.type)}</div>
                  {group.hits.map((hit) => (
                    <button
                      key={`${hit.type}-${hit.id}`}
                      type="button"
                      className="menu-item"
                      style={{ width: '100%', border: 'none', background: 'transparent', textAlign: 'left', display: 'block' }}
                      onClick={() => go(itemRoute(hit.type, hit.id))}
                    >
                      <div className="truncate" style={{ fontWeight: 600 }}>
                        {hit.title}
                      </div>
                      {hit.snippet ? (
                        <div className="small muted truncate" style={{ marginTop: 2 }}>
                          {hit.snippet}
                        </div>
                      ) : null}
                    </button>
                  ))}
                </div>
              ))}
              {groups.length === 0 ? (
                <div className="small muted" style={{ padding: 8 }}>
                  {t('topbar.searchEmpty')}
                </div>
              ) : null}
              {query.data?.vaultSkipped ? (
                <div className="small faint" style={{ padding: '4px 8px' }}>
                  {t('search.vaultLockedNotice')}
                </div>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
