import { useQuery } from '@tanstack/react-query';
import { Search as SearchIcon } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '@/api/client';
import type { FolderNode, ItemType, SourceType } from '@/api/types';
import { EmptyState } from '@/components/EmptyState';
import { ErrorState } from '@/components/ErrorState';
import { SelectField } from '@/components/SelectField';
import { queryKeys } from '@/hooks/queryKeys';
import { t } from '@/i18n';
import { useUiStore } from '@/stores/ui';
import { useVaultStore } from '@/stores/vault';
import { formatRelativeTime } from '@/utils/format';
import { itemRoute } from '@/utils/routes';

function Highlighted({ text, ranges }: { text: string; ranges: [number, number][] }) {
  if (!ranges || ranges.length === 0) return <>{text}</>;
  const parts: ReactNode[] = [];
  let cursor = 0;
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  for (const [rawStart, rawEnd] of sorted) {
    const start = Math.max(cursor, Math.min(rawStart, text.length));
    const end = Math.min(Math.max(rawEnd, start), text.length);
    if (start > cursor) parts.push(text.slice(cursor, start));
    if (end > start) {
      parts.push(
        <mark key={`${start}-${end}`} style={{ background: 'var(--warning-soft)', color: 'inherit', padding: '0 1px', borderRadius: 2 }}>
          {text.slice(start, end)}
        </mark>,
      );
    }
    cursor = end;
  }
  if (cursor < text.length) parts.push(text.slice(cursor));
  return <>{parts}</>;
}

function flatten(nodes: FolderNode[]): FolderNode[] {
  const out: FolderNode[] = [];
  const walk = (list: FolderNode[]) => {
    for (const node of list) {
      out.push(node);
      walk(node.children);
    }
  };
  walk(nodes);
  return out;
}

export function SearchPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const locked = useVaultStore((state) => state.locked);

  const q = searchParams.get('q') ?? '';
  const typeParam = searchParams.get('type') ?? '';
  const tagParam = searchParams.get('tag') ?? '';
  const folderParam = searchParams.get('folder') ?? '';
  const fromParam = searchParams.get('from') ?? '';
  const toParam = searchParams.get('to') ?? '';
  const sourceParam = searchParams.get('source') ?? '';
  const favParam = searchParams.get('fav') === '1';

  const [inputValue, setInputValue] = useState(q);
  useEffect(() => setInputValue(q), [q]);

  const updateParam = (key: string, value: string | null) => {
    const next = new URLSearchParams(searchParams);
    if (!value) next.delete(key);
    else next.set(key, value);
    setSearchParams(next, { replace: true });
  };

  const searchKey = JSON.stringify({ q, typeParam, tagParam, folderParam, fromParam, toParam, sourceParam, favParam });
  const resultQuery = useQuery({
    queryKey: queryKeys.search(searchKey),
    queryFn: () =>
      api.searchQuery({
        q,
        types: typeParam ? [typeParam as ItemType] : undefined,
        filters: {
          tagIds: tagParam ? [tagParam] : undefined,
          folderId: folderParam || undefined,
          from: fromParam || undefined,
          to: toParam || undefined,
          source: sourceParam ? (sourceParam as SourceType) : undefined,
          favorite: favParam || undefined,
        },
        limit: 100,
      }),
    enabled: q.trim().length > 0,
  });

  const tagsQuery = useQuery({
    queryKey: queryKeys.tags,
    queryFn: async () => (await api.tagList()).tags,
    staleTime: 10_000,
  });
  const noteFoldersQuery = useQuery({
    queryKey: queryKeys.folders('note'),
    queryFn: async () => (await api.folderList({ module: 'note' })).folders,
    staleTime: 30_000,
  });
  const softwareFoldersQuery = useQuery({
    queryKey: queryKeys.folders('software'),
    queryFn: async () => (await api.folderList({ module: 'software' })).folders,
    staleTime: 30_000,
  });

  const folderOptions = [
    { value: 'all', label: t('search.allFolders') },
    ...flatten(noteFoldersQuery.data ?? []).map((folder) => ({
      value: folder.id,
      label: `${folder.name} · ${t('search.type.note')}`,
    })),
    ...flatten(softwareFoldersQuery.data ?? []).map((folder) => ({
      value: folder.id,
      label: `${folder.name} · ${t('search.type.software')}`,
    })),
  ];

  const filtersActive = Boolean(typeParam || tagParam || folderParam || fromParam || toParam || sourceParam || favParam);

  const clearFilters = () => {
    if (filtersActive) {
      const next = new URLSearchParams(searchParams);
      for (const key of ['type', 'tag', 'folder', 'from', 'to', 'source', 'fav']) next.delete(key);
      setSearchParams(next, { replace: true });
    } else {
      updateParam('q', null);
    }
  };

  const groups = resultQuery.data?.groups ?? [];
  const total = resultQuery.data?.total ?? 0;

  return (
    <div className="page">
      <div style={{ maxWidth: 1180, margin: '0 auto' }}>
        <h1 className="sr-only">{t('search.title')}</h1>
        <div className="row" style={{ marginBottom: 16, gap: 10 }}>
          <div style={{ position: 'relative', flex: 1, maxWidth: 640 }}>
            <SearchIcon
              size={15}
              aria-hidden="true"
              style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-faint)', pointerEvents: 'none' }}
            />
            <input
              className="input"
              style={{ paddingLeft: 34, height: 38, borderRadius: 'var(--radius-md)' }}
              value={inputValue}
              placeholder={t('search.placeholder')}
              aria-label={t('search.inputLabel')}
              onChange={(event) => setInputValue(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  updateParam('q', inputValue.trim() || null);
                }
              }}
            />
          </div>
          <button type="button" className="btn btn-primary" style={{ minHeight: 38, padding: '0 18px' }} onClick={() => updateParam('q', inputValue.trim() || null)}>
            {t('search.submit')}
          </button>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '236px minmax(0, 1fr)', gap: 20, alignItems: 'start' }}>
        <aside className="panel" aria-label={t('search.filters')} style={{ position: 'sticky', top: 0 }}>
          <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
            <span className="section-title" style={{ margin: 0 }}>
              {t('search.filters')}
            </span>
            <button type="button" className="btn-link small" style={{ border: 'none', background: 'transparent' }} onClick={clearFilters}>
              {t('search.clearFilters')}
            </button>
          </div>
          <div className="stack" style={{ gap: 10 }}>
            <div className="field">
              <span className="field-label">{t('search.filterType')}</span>
              <SelectField
                value={typeParam || 'all'}
                onChange={(value) => updateParam('type', value === 'all' ? null : value)}
                ariaLabel={t('search.filterType')}
                options={[
                  { value: 'all', label: t('search.allTypes') },
                  { value: 'note', label: t('search.type.note') },
                  { value: 'software', label: t('search.type.software') },
                  { value: 'credential', label: t('search.type.credential') },
                ]}
              />
            </div>
            <div className="field">
              <span className="field-label">{t('search.filterTags')}</span>
              <SelectField
                value={tagParam || 'all'}
                onChange={(value) => updateParam('tag', value === 'all' ? null : value)}
                ariaLabel={t('search.filterTags')}
                options={[
                  { value: 'all', label: t('software.allTags') },
                  ...(tagsQuery.data ?? []).map((tag) => ({ value: tag.id, label: tag.name })),
                ]}
              />
            </div>
            <div className="field">
              <span className="field-label">{t('search.filterFolder')}</span>
              <SelectField
                value={folderParam || 'all'}
                onChange={(value) => updateParam('folder', value === 'all' ? null : value)}
                ariaLabel={t('search.filterFolder')}
                options={folderOptions}
              />
            </div>
            <div className="field">
              <span className="field-label">{t('search.filterDate')}</span>
              <div className="stack" style={{ gap: 4 }}>
                <input
                  className="input input-sm"
                  type="date"
                  aria-label={t('search.filterFrom')}
                  value={fromParam}
                  onChange={(event) => updateParam('from', event.target.value || null)}
                />
                <input
                  className="input input-sm"
                  type="date"
                  aria-label={t('search.filterTo')}
                  value={toParam}
                  onChange={(event) => updateParam('to', event.target.value || null)}
                />
              </div>
            </div>
            <div className="field">
              <span className="field-label">{t('search.filterSource')}</span>
              <SelectField
                value={sourceParam || 'all'}
                onChange={(value) => updateParam('source', value === 'all' ? null : value)}
                ariaLabel={t('search.filterSource')}
                options={[
                  { value: 'all', label: t('search.allSources') },
                  { value: 'manual', label: t('source.manual') },
                  { value: 'clipboard', label: t('source.clipboard') },
                  { value: 'capture', label: t('source.capture') },
                  { value: 'ai', label: t('source.ai') },
                  { value: 'agent', label: t('source.agent', { name: '…' }) },
                ]}
              />
            </div>
            <label className="checkbox-row">
              <input type="checkbox" checked={favParam} onChange={(event) => updateParam('fav', event.target.checked ? '1' : null)} />
              <span>{t('search.filterFavorite')}</span>
            </label>
          </div>
        </aside>

        <section aria-label={t('search.title')}>
          {q.trim().length === 0 ? (
            <EmptyState icon={<SearchIcon size={26} aria-hidden="true" />} title={t('search.noResultsNoQuery')} />
          ) : resultQuery.isLoading ? (
            <div className="stack" style={{ gap: 8 }}>
              <div className="skeleton" style={{ height: 56 }} />
              <div className="skeleton" style={{ height: 56 }} />
              <div className="skeleton" style={{ height: 56 }} />
            </div>
          ) : resultQuery.error ? (
            <ErrorState error={resultQuery.error} onRetry={() => void resultQuery.refetch()} title={t('search.loadError')} />
          ) : groups.length === 0 ? (
            <EmptyState
              title={t('search.noResults', { query: q })}
              actionLabel={t('search.clearFilters')}
              onAction={clearFilters}
            />
          ) : (
            <div className="stack" style={{ gap: 14 }}>
              <div className="small muted">{t('search.resultCount', { count: total })}</div>
              {groups.map((group) => (
                <div key={group.type}>
                  <div className="section-title">{t(`search.group.${group.type}`)}</div>
                  <div className="stack" style={{ gap: 8 }}>
                    {group.hits.map((hit) => (
                      <button
                        key={`${hit.type}-${hit.id}`}
                        type="button"
                        className="card card-pad card-interactive"
                        style={{ textAlign: 'left', cursor: 'pointer', display: 'flex', flexDirection: 'column', gap: 6 }}
                        onClick={() => navigate(itemRoute(hit.type, hit.id))}
                      >
                        <div className="row" style={{ justifyContent: 'space-between', gap: 8 }}>
                          <span className="strong truncate">
                            <Highlighted text={hit.title} ranges={hit.titleHighlights} />
                          </span>
                          <span className="small faint">{formatRelativeTime(hit.updatedAt)}</span>
                        </div>
                        {hit.snippet ? (
                          <div className="small muted">
                            <Highlighted text={hit.snippet} ranges={hit.highlights} />
                          </div>
                        ) : null}
                        <div className="row" style={{ gap: 6 }}>
                          <span className="badge badge-muted">{t(`search.type.${hit.type}`)}</span>
                          {hit.folderName ? <span className="small faint">{hit.folderName}</span> : null}
                          {(hit.tags ?? []).map((tag) => (
                            <span key={tag} className="chip">
                              {tag}
                            </span>
                          ))}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              ))}
              <div className="small faint">{t('search.noMore')}</div>
            </div>
          )}

          {locked || resultQuery.data?.vaultSkipped ? (
            <div className="row small muted" style={{ marginTop: 14, gap: 6 }}>
              <span>{t('search.vaultLockedNotice')}</span>
              <button
                type="button"
                className="btn-link small"
                style={{ border: 'none', background: 'transparent' }}
                onClick={() => useUiStore.getState().openUnlockDialog()}
              >
                {t('search.unlockToSearch')}
              </button>
            </div>
          ) : null}
        </section>
        </div>
      </div>
    </div>
  );
}
