import * as Tabs from '@radix-ui/react-tabs';
import { useQuery } from '@tanstack/react-query';
import {
  AppWindow,
  Globe,
  LayoutGrid,
  List as ListIcon,
  Monitor,
  Puzzle,
  Sparkles,
  Star,
  Plus,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '@/api/client';
import type { ItemSummary, Platform, SoftwareStatus, SoftwareType } from '@/api/types';
import { EmptyState } from '@/components/EmptyState';
import { ErrorState } from '@/components/ErrorState';
import { SelectField } from '@/components/SelectField';
import { queryKeys } from '@/hooks/queryKeys';
import { t } from '@/i18n';
import { formatRelativeTime } from '@/utils/format';
import styles from './Software.module.css';

const SOFTWARE_TYPES: SoftwareType[] = ['desktop', 'web', 'extension', 'ai'];
const PLATFORMS: Platform[] = ['windows', 'macos', 'linux', 'android', 'ios', 'web'];
const STATUSES: SoftwareStatus[] = ['want', 'using', 'deprecated'];

function SoftwareTypeIcon({ type }: { type?: SoftwareType }) {
  if (type === 'desktop') return <Monitor size={15} aria-hidden="true" />;
  if (type === 'web') return <Globe size={15} aria-hidden="true" />;
  if (type === 'extension') return <Puzzle size={15} aria-hidden="true" />;
  if (type === 'ai') return <Sparkles size={15} aria-hidden="true" />;
  return <AppWindow size={15} aria-hidden="true" />;
}

function statusBadgeClass(status?: SoftwareStatus): string {
  if (status === 'using') return 'badge badge-primary';
  if (status === 'want') return 'badge badge-private';
  return 'badge badge-muted';
}

export function SoftwareListPage() {
  const navigate = useNavigate();
  const [view, setView] = useState<'table' | 'card'>('table');
  const [statusTab, setStatusTab] = useState<'all' | SoftwareStatus>('all');
  const [typeFilter, setTypeFilter] = useState('all');
  const [platformFilter, setPlatformFilter] = useState('all');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [tagFilter, setTagFilter] = useState('all');
  const [activeIndex, setActiveIndex] = useState(0);
  const itemRefs = useRef<Array<HTMLElement | null>>([]);
  const focusRequested = useRef(false);

  const listQuery = useQuery({
    queryKey: queryKeys.items('software', { scope: 'list', sort: 'updated' }),
    queryFn: () => api.itemList({ type: 'software', sort: 'updated', limit: 500 }),
  });
  const tagsQuery = useQuery({
    queryKey: queryKeys.tags,
    queryFn: async () => (await api.tagList()).tags,
    staleTime: 10_000,
  });

  const all = useMemo(() => listQuery.data?.items ?? [], [listQuery.data]);
  const categories = useMemo(
    () => Array.from(new Set(all.map((item) => item.category).filter((value): value is string => Boolean(value)))),
    [all],
  );

  const filtered = useMemo(
    () =>
      all.filter((item) => {
        if (statusTab !== 'all' && item.softwareStatus !== statusTab) return false;
        if (typeFilter !== 'all' && item.softwareType !== typeFilter) return false;
        if (platformFilter !== 'all' && !(item.platforms ?? []).includes(platformFilter as Platform)) return false;
        if (categoryFilter !== 'all' && item.category !== categoryFilter) return false;
        if (tagFilter !== 'all' && !item.tagIds.includes(tagFilter)) return false;
        return true;
      }),
    [all, statusTab, typeFilter, platformFilter, categoryFilter, tagFilter],
  );

  useEffect(() => {
    setActiveIndex(0);
  }, [statusTab, typeFilter, platformFilter, categoryFilter, tagFilter]);

  useEffect(() => {
    if (activeIndex > filtered.length - 1) setActiveIndex(filtered.length > 0 ? filtered.length - 1 : 0);
  }, [filtered.length, activeIndex]);

  useEffect(() => {
    if (!focusRequested.current) return;
    focusRequested.current = false;
    itemRefs.current[activeIndex]?.focus();
  }, [activeIndex]);

  const handleItemKeyDown = (event: KeyboardEvent<HTMLElement>, index: number, item: ItemSummary) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
      event.preventDefault();
      if (filtered.length === 0) return;
      focusRequested.current = true;
      setActiveIndex(Math.min(filtered.length - 1, index + 1));
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
      event.preventDefault();
      if (filtered.length === 0) return;
      focusRequested.current = true;
      setActiveIndex(Math.max(0, index - 1));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      navigate(`/software/${item.id}`);
    }
  };

  const clearFilters = () => {
    setStatusTab('all');
    setTypeFilter('all');
    setPlatformFilter('all');
    setCategoryFilter('all');
    setTagFilter('all');
  };

  const typeOptions = [
    { value: 'all', label: t('software.allTypes') },
    ...SOFTWARE_TYPES.map((value) => ({ value, label: t(`software.type.${value}`) })),
  ];
  const platformOptions = [
    { value: 'all', label: t('software.allPlatforms') },
    ...PLATFORMS.map((value) => ({ value, label: t(`software.platform.${value}`) })),
  ];
  const categoryOptions = [
    { value: 'all', label: t('software.allCategories') },
    ...categories.map((value) => ({ value, label: value })),
  ];
  const tagOptions = [
    { value: 'all', label: t('software.allTags') },
    ...(tagsQuery.data ?? []).map((tag) => ({ value: tag.id, label: tag.name })),
  ];

  return (
    <div className="page">
      <h1 className="sr-only">{t('software.title')}</h1>
      <div className={styles.pageHead}>
        <h2 className="page-title" style={{ marginRight: 'auto' }}>
          {t('software.title')}
        </h2>
        <div className={styles.viewToggle} role="group" aria-label={t('software.title')}>
          <button
            type="button"
            className={`${styles.viewBtn} ${view === 'table' ? styles.viewBtnActive : ''}`}
            aria-pressed={view === 'table'}
            onClick={() => setView('table')}
          >
            <ListIcon size={13} aria-hidden="true" />
            {t('software.viewTable')}
          </button>
          <button
            type="button"
            className={`${styles.viewBtn} ${view === 'card' ? styles.viewBtnActive : ''}`}
            aria-pressed={view === 'card'}
            onClick={() => setView('card')}
          >
            <LayoutGrid size={13} aria-hidden="true" />
            {t('software.viewCard')}
          </button>
        </div>
        <button type="button" className="btn btn-primary" onClick={() => navigate('/software/new')}>
          <Plus size={14} aria-hidden="true" />
          {t('software.new')}
        </button>
      </div>

      <Tabs.Root
        value={statusTab}
        onValueChange={(value) => setStatusTab(value as 'all' | SoftwareStatus)}
        style={{ marginBottom: 10 }}
      >
        <Tabs.List className="tabs-list" aria-label={t('software.filterStatus')}>
          <Tabs.Trigger className="tabs-trigger" value="all">
            {t('software.tabAll')}
          </Tabs.Trigger>
          {STATUSES.map((status) => (
            <Tabs.Trigger key={status} className="tabs-trigger" value={status}>
              {t(`software.status.${status}`)}
            </Tabs.Trigger>
          ))}
        </Tabs.List>
      </Tabs.Root>

      <div className={styles.filterRow} style={{ marginBottom: 12 }}>
        <SelectField
          className={styles.filterSelect}
          value={typeFilter}
          onChange={setTypeFilter}
          ariaLabel={t('software.filterType')}
          options={typeOptions}
        />
        <SelectField
          className={styles.filterSelect}
          value={platformFilter}
          onChange={setPlatformFilter}
          ariaLabel={t('software.filterPlatform')}
          options={platformOptions}
        />
        <SelectField
          className={styles.filterSelect}
          value={categoryFilter}
          onChange={setCategoryFilter}
          ariaLabel={t('software.filterCategory')}
          options={categoryOptions}
        />
        <SelectField
          className={styles.filterSelect}
          value={tagFilter}
          onChange={setTagFilter}
          ariaLabel={t('software.filterTag')}
          options={tagOptions}
        />
      </div>

      {listQuery.error ? (
        <ErrorState error={listQuery.error} onRetry={() => void listQuery.refetch()} />
      ) : listQuery.isLoading ? (
        <div className="stack" style={{ gap: 8 }}>
          {Array.from({ length: 5 }).map((_, index) => (
            <div key={index} className="skeleton" style={{ height: 44 }} />
          ))}
        </div>
      ) : all.length === 0 ? (
        <EmptyState
          icon={<AppWindow size={28} aria-hidden="true" />}
          title={t('software.empty')}
          actionLabel={t('software.emptyAction')}
          onAction={() => navigate('/software/new')}
        />
      ) : filtered.length === 0 ? (
        <EmptyState title={t('software.noResults')} actionLabel={t('common.clearFilters')} onAction={clearFilters} />
      ) : view === 'table' ? (
        <div className={styles.tableWrap} role="grid" aria-label={t('software.listAria')}>
          <table className="table">
            <thead>
              <tr>
                <th>{t('software.colIcon')}</th>
                <th>{t('software.colName')}</th>
                <th>{t('software.colType')}</th>
                <th>{t('software.colPlatforms')}</th>
                <th>{t('software.colStatus')}</th>
                <th>{t('software.colRating')}</th>
                <th>{t('software.colTags')}</th>
                <th>{t('software.colUpdated')}</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((item, index) => (
                <tr
                  key={item.id}
                  ref={(element) => {
                    itemRefs.current[index] = element;
                  }}
                  tabIndex={activeIndex === index ? 0 : -1}
                  className={styles.tableRow}
                  onFocus={() => setActiveIndex(index)}
                  onKeyDown={(event) => handleItemKeyDown(event, index, item)}
                  onClick={() => navigate(`/software/${item.id}`)}
                >
                  <td>
                    <span className={styles.iconBox}>
                      <SoftwareTypeIcon type={item.softwareType} />
                    </span>
                  </td>
                  <td>
                    <div className="strong">{item.title}</div>
                    {item.website ? <div className="small faint truncate" style={{ maxWidth: 240 }}>{item.website}</div> : null}
                  </td>
                  <td>{item.softwareType ? t(`software.type.${item.softwareType}`) : '—'}</td>
                  <td>
                    <div className={styles.platformChips}>
                      {(item.platforms ?? []).map((platform) => (
                        <span key={platform} className="chip">
                          {t(`software.platform.${platform}`)}
                        </span>
                      ))}
                    </div>
                  </td>
                  <td>
                    <span className={statusBadgeClass(item.softwareStatus)}>
                      {t(`software.status.${item.softwareStatus ?? 'want'}`)}
                    </span>
                  </td>
                  <td>
                    {item.rating ? (
                      <span className="row" style={{ gap: 3 }}>
                        <Star size={12} fill="var(--warning)" color="var(--warning)" aria-hidden="true" />
                        {item.rating}
                      </span>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td>
                    <div className={styles.platformChips}>
                      {item.tagNames.slice(0, 3).map((name) => (
                        <span key={name} className="chip">
                          {name}
                        </span>
                      ))}
                    </div>
                  </td>
                  <td className="small muted">{formatRelativeTime(item.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className={styles.cardGrid} role="list" aria-label={t('software.listAria')}>
          {filtered.map((item, index) => (
            <button
              key={item.id}
              type="button"
              role="listitem"
              ref={(element) => {
                itemRefs.current[index] = element;
              }}
              tabIndex={activeIndex === index ? 0 : -1}
              className={styles.swCard}
              onFocus={() => setActiveIndex(index)}
              onKeyDown={(event) => handleItemKeyDown(event, index, item)}
              onClick={() => navigate(`/software/${item.id}`)}
            >
              <div className="row" style={{ gap: 8 }}>
                <span className={styles.iconBox}>
                  <SoftwareTypeIcon type={item.softwareType} />
                </span>
                <span className="strong truncate" style={{ flex: 1 }}>
                  {item.title}
                </span>
                <span className={statusBadgeClass(item.softwareStatus)}>
                  {t(`software.status.${item.softwareStatus ?? 'want'}`)}
                </span>
              </div>
              {item.snippet ? <div className="small muted">{item.snippet}</div> : null}
              <div className={styles.platformChips}>
                {(item.platforms ?? []).map((platform) => (
                  <span key={platform} className="chip">
                    {t(`software.platform.${platform}`)}
                  </span>
                ))}
                {item.tagNames.slice(0, 2).map((name) => (
                  <span key={name} className="chip">
                    {name}
                  </span>
                ))}
              </div>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <span className="row" style={{ gap: 3 }}>
                  {item.rating ? (
                    <>
                      <Star size={12} fill="var(--warning)" color="var(--warning)" aria-hidden="true" />
                      <span className="small">{item.rating}</span>
                    </>
                  ) : (
                    <span className="small faint">—</span>
                  )}
                </span>
                <span className="small faint">{formatRelativeTime(item.updatedAt)}</span>
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
