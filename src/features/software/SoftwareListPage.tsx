import * as Tabs from '@radix-ui/react-tabs';
import { useQuery } from '@tanstack/react-query';
import {
  AppWindow,
  Globe,
  Monitor,
  Plus,
  Puzzle,
  Sparkles,
  Star,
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
  if (type === 'desktop') return <Monitor size={18} aria-hidden="true" />;
  if (type === 'web') return <Globe size={18} aria-hidden="true" />;
  if (type === 'extension') return <Puzzle size={18} aria-hidden="true" />;
  if (type === 'ai') return <Sparkles size={18} aria-hidden="true" />;
  return <AppWindow size={18} aria-hidden="true" />;
}

function iconBoxClass(type?: SoftwareType): string {
  if (type === 'web') return `${styles.iconBox} ${styles.iconWeb}`;
  if (type === 'extension') return `${styles.iconBox} ${styles.iconExtension}`;
  if (type === 'ai') return `${styles.iconBox} ${styles.iconAi}`;
  return styles.iconBox;
}

function statusBadgeClass(status?: SoftwareStatus): string {
  if (status === 'using') return 'badge badge-primary';
  if (status === 'want') return 'badge badge-private';
  return 'badge badge-muted';
}

function displayHost(website?: string): string | null {
  if (!website) return null;
  try {
    return new URL(website).hostname.replace(/^www\./, '');
  } catch {
    return website;
  }
}

export function SoftwareListPage() {
  const navigate = useNavigate();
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

  const filtersActive =
    statusTab !== 'all' ||
    typeFilter !== 'all' ||
    platformFilter !== 'all' ||
    categoryFilter !== 'all' ||
    tagFilter !== 'all';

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
      <div className={styles.container}>
        <h1 className="sr-only">{t('software.title')}</h1>
        <div className={styles.pageHead}>
          <h2 className="page-title">{t('software.title')}</h2>
          {!listQuery.isLoading && !listQuery.error ? (
            <span className="badge badge-muted">{t('software.count', { count: filtered.length })}</span>
          ) : null}
          <div className="spacer" />
          <button type="button" className="btn btn-primary" onClick={() => navigate('/software/new')}>
            <Plus size={14} aria-hidden="true" />
            {t('software.new')}
          </button>
        </div>

        <div className={styles.toolbarRow}>
          <Tabs.Root value={statusTab} onValueChange={(value) => setStatusTab(value as 'all' | SoftwareStatus)}>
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

          <div className={styles.filterRow}>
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
            {filtersActive ? (
              <button type="button" className="btn btn-ghost btn-sm" onClick={clearFilters}>
                {t('common.clearFilters')}
              </button>
            ) : null}
          </div>
        </div>

        {listQuery.error ? (
          <ErrorState error={listQuery.error} onRetry={() => void listQuery.refetch()} />
        ) : listQuery.isLoading ? (
          <div className={styles.cardGrid}>
            {Array.from({ length: 6 }).map((_, index) => (
              <div key={index} className="skeleton" style={{ height: 158 }} />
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
        ) : (
          <div className={styles.cardGrid} role="list" aria-label={t('software.listAria')}>
            {filtered.map((item, index) => {
              const host = displayHost(item.website);
              return (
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
                  <div className={styles.cardTop}>
                    <span className={iconBoxClass(item.softwareType)}>
                      <SoftwareTypeIcon type={item.softwareType} />
                    </span>
                    <div className={styles.cardTitleGroup}>
                      <span className={`${styles.cardTitle} truncate`}>{item.title}</span>
                      {host ? <span className={`${styles.cardUrl} truncate`}>{host}</span> : null}
                    </div>
                    <span className={statusBadgeClass(item.softwareStatus)}>
                      {t(`software.status.${item.softwareStatus ?? 'want'}`)}
                    </span>
                  </div>

                  {item.snippet ? <div className={styles.cardDesc}>{item.snippet}</div> : null}

                  {(item.platforms?.length ?? 0) > 0 || item.tagNames.length > 0 ? (
                    <div className={styles.platformChips}>
                      {(item.platforms ?? []).map((platform) => (
                        <span key={platform} className="chip">
                          {t(`software.platform.${platform}`)}
                        </span>
                      ))}
                      {item.tagNames.slice(0, 3).map((name) => (
                        <span key={name} className="chip">
                          {name}
                        </span>
                      ))}
                    </div>
                  ) : null}

                  <div className={styles.cardFooter}>
                    <span className="row" style={{ gap: 8 }}>
                      {item.softwareType ? (
                        <span className="small muted">{t(`software.type.${item.softwareType}`)}</span>
                      ) : null}
                      {item.rating ? (
                        <span className="row" style={{ gap: 3 }}>
                          <Star size={12} fill="var(--warning)" color="var(--warning)" aria-hidden="true" />
                          <span className="small strong">{item.rating}</span>
                        </span>
                      ) : null}
                    </span>
                    <span className="small faint">{formatRelativeTime(item.updatedAt)}</span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
