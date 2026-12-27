import * as Tabs from '@radix-ui/react-tabs';
import { useQuery } from '@tanstack/react-query';
import {
  AppWindow,
  ArrowUpRight,
  FolderOpen,
  Globe,
  Monitor,
  Package,
  Plus,
  Puzzle,
  Sparkles,
  Star,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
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

function GitHubIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 0.5C5.37 0.5 0 5.87 0 12.5c0 5.3 3.44 9.8 8.21 11.39.6.11.82-.26.82-.58 0-.29-.01-1.04-.02-2.04-3.34.73-4.04-1.61-4.04-1.61-.55-1.39-1.33-1.76-1.33-1.76-1.09-.74.08-.73.08-.73 1.2.09 1.84 1.24 1.84 1.24 1.07 1.83 2.81 1.3 3.49.99.11-.78.42-1.3.76-1.6-2.67-.3-5.47-1.33-5.47-5.93 0-1.31.47-2.38 1.24-3.22-.13-.3-.54-1.52.12-3.18 0 0 1.01-.32 3.3 1.23a11.5 11.5 0 0 1 6.01 0c2.29-1.55 3.3-1.23 3.3-1.23.66 1.66.25 2.88.12 3.18.77.84 1.24 1.91 1.24 3.22 0 4.61-2.81 5.62-5.48 5.92.43.37.81 1.1.81 2.22 0 1.61-.01 2.9-.01 3.29 0 .32.22.7.83.58C20.57 22.3 24 17.8 24 12.5 24 5.87 18.63 0.5 12 0.5Z" />
    </svg>
  );
}

function GitLabIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M23.6 9.59 20.89 1.2a.72.72 0 0 0-1.37 0l-2.38 7.34H6.86L4.48 1.2a.72.72 0 0 0-1.37 0L.4 9.59a1.45 1.45 0 0 0 .53 1.62L12 19.26l11.07-8.05a1.45 1.45 0 0 0 .53-1.62Z" />
    </svg>
  );
}

function GiteeIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M11.984 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0zm5.69 10.667c.368 0 .666.298.666.666v1.334a5.667 5.667 0 0 1-5.667 5.666H6.333a.666.666 0 0 1-.666-.666V12a6.333 6.333 0 0 1 6.333-6.333h5.667c.368 0 .666.298.666.666v1.334a.666.666 0 0 1-.666.666H12A3.667 3.667 0 0 0 8.333 12v3.667h4.34a3 3 0 0 0 3-3H11.33a.666.666 0 0 1-.666-.667v-.667c0-.368.298-.666.666-.666z" />
    </svg>
  );
}

interface SourceMeta {
  label: string;
  sublabel?: string;
  variant: 'github' | 'gitlab' | 'gitee' | 'store' | 'package' | 'ai' | 'web';
  icon: ReactNode;
}

function detectSoftwareSource(website?: string): SourceMeta | null {
  if (!website) return null;
  let parsed: URL;
  try {
    parsed = new URL(website);
  } catch {
    return {
      label: website.replace(/^https?:\/\//, '').slice(0, 28),
      variant: 'web',
      icon: <Globe size={11} aria-hidden="true" />,
    };
  }
  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  const segs = parsed.pathname.split('/').filter(Boolean);

  if (host === 'github.com' || host.endsWith('.github.io')) {
    const repo = host === 'github.com' && segs.length >= 2 ? `${segs[0]}/${segs[1]}` : undefined;
    return { label: 'GitHub', sublabel: repo, variant: 'github', icon: <GitHubIcon /> };
  }
  if (host === 'gitee.com') {
    const repo = segs.length >= 2 ? `${segs[0]}/${segs[1]}` : undefined;
    return { label: 'Gitee', sublabel: repo, variant: 'gitee', icon: <GiteeIcon /> };
  }
  if (host === 'gitlab.com' || host.includes('gitlab')) {
    const repo = segs.length >= 2 ? `${segs[0]}/${segs[1]}` : undefined;
    return { label: 'GitLab', sublabel: repo, variant: 'gitlab', icon: <GitLabIcon /> };
  }
  if (host === 'huggingface.co') {
    return { label: 'Hugging Face', variant: 'ai', icon: <Sparkles size={11} aria-hidden="true" /> };
  }
  if (
    host === 'chromewebstore.google.com' ||
    host === 'chrome.google.com' ||
    host === 'addons.mozilla.org' ||
    host === 'microsoftedge.microsoft.com'
  ) {
    return { label: '扩展商店', variant: 'store', icon: <Puzzle size={11} aria-hidden="true" /> };
  }
  if (host === 'apps.apple.com' || host === 'play.google.com' || host === 'apps.microsoft.com') {
    const label = host === 'apps.apple.com' ? 'App Store' : host === 'play.google.com' ? 'Google Play' : 'Microsoft Store';
    return { label, variant: 'store', icon: <AppWindow size={11} aria-hidden="true" /> };
  }
  if (host === 'npmjs.com' || host === 'pypi.org' || host === 'crates.io') {
    const label = host === 'npmjs.com' ? 'npm' : host === 'pypi.org' ? 'PyPI' : 'Crates';
    return { label, variant: 'package', icon: <Package size={11} aria-hidden="true" /> };
  }
  return {
    label: host,
    variant: 'web',
    icon: <Globe size={11} aria-hidden="true" />,
  };
}

function SoftwareTypeIcon({ type }: { type?: SoftwareType }) {
  if (type === 'desktop') return <Monitor size={19} aria-hidden="true" />;
  if (type === 'web') return <Globe size={19} aria-hidden="true" />;
  if (type === 'extension') return <Puzzle size={19} aria-hidden="true" />;
  if (type === 'ai') return <Sparkles size={19} aria-hidden="true" />;
  return <AppWindow size={19} aria-hidden="true" />;
}

function iconBoxClass(type?: SoftwareType): string {
  if (type === 'web') return `${styles.iconBox} ${styles.iconWeb}`;
  if (type === 'extension') return `${styles.iconBox} ${styles.iconExtension}`;
  if (type === 'ai') return `${styles.iconBox} ${styles.iconAi}`;
  return styles.iconBox;
}

function cardAccentClass(type?: SoftwareType): string {
  if (type === 'web') return `${styles.swCard} ${styles.swCardWeb}`;
  if (type === 'extension') return `${styles.swCard} ${styles.swCardExtension}`;
  if (type === 'ai') return `${styles.swCard} ${styles.swCardAi}`;
  return `${styles.swCard} ${styles.swCardDesktop}`;
}

function sourceBadgeClass(variant: SourceMeta['variant']): string {
  switch (variant) {
    case 'github':
      return `${styles.sourcePill} ${styles.sourceGithub}`;
    case 'gitee':
      return `${styles.sourcePill} ${styles.sourceGitee}`;
    case 'gitlab':
      return `${styles.sourcePill} ${styles.sourceGitlab}`;
    case 'store':
      return `${styles.sourcePill} ${styles.sourceStore}`;
    case 'package':
      return `${styles.sourcePill} ${styles.sourcePackage}`;
    case 'ai':
      return `${styles.sourcePill} ${styles.sourceAi}`;
    default:
      return `${styles.sourcePill} ${styles.sourceWeb}`;
  }
}

function statusBadgeClass(status?: SoftwareStatus): string {
  if (status === 'using') return 'badge badge-primary';
  if (status === 'want') return 'badge badge-private';
  return 'badge badge-muted';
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
              const source = detectSoftwareSource(item.website);
              return (
                <div
                  key={item.id}
                  role="listitem"
                  ref={(element) => {
                    itemRefs.current[index] = element;
                  }}
                  tabIndex={activeIndex === index ? 0 : -1}
                  className={cardAccentClass(item.softwareType)}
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
                      <div className={styles.cardSubRow}>
                        {source ? (
                          <button
                            type="button"
                            className={sourceBadgeClass(source.variant)}
                            title={item.website}
                            aria-label={t('software.openWebsiteAria')}
                            onClick={(e) => {
                              e.stopPropagation();
                              if (item.website) void api.openExternal({ url: item.website });
                            }}
                          >
                            {source.icon}
                            <span>{source.label}</span>
                            {source.sublabel ? <span className={styles.sourceSub}>{source.sublabel}</span> : null}
                            <ArrowUpRight size={11} className={styles.sourceArrow} aria-hidden="true" />
                          </button>
                        ) : null}
                      </div>
                    </div>
                    <span className={statusBadgeClass(item.softwareStatus)}>
                      {t(`software.status.${item.softwareStatus ?? 'want'}`)}
                    </span>
                  </div>

                  {item.snippet ? <div className={styles.cardDesc}>{item.snippet}</div> : null}

                  {item.category || (item.platforms?.length ?? 0) > 0 || item.tagNames.length > 0 ? (
                    <div className={styles.platformChips}>
                      {item.category ? (
                        <span className={styles.categoryChip}>
                          <FolderOpen size={10} aria-hidden="true" />
                          {item.category}
                        </span>
                      ) : null}
                      {(item.platforms ?? []).map((platform) => (
                        <span key={platform} className={styles.platformChip}>
                          {t(`software.platform.${platform}`)}
                        </span>
                      ))}
                      {item.tagNames.slice(0, 3).map((name) => (
                        <span key={name} className={styles.tagChip}>
                          #{name}
                        </span>
                      ))}
                    </div>
                  ) : null}

                  <div className={styles.cardFooter}>
                    <span className="row" style={{ gap: 8 }}>
                      {item.softwareType ? (
                        <span className={styles.typePill}>{t(`software.type.${item.softwareType}`)}</span>
                      ) : null}
                      {item.rating ? (
                        <span className={styles.ratingPill}>
                          <Star size={11} fill="var(--warning)" color="var(--warning)" aria-hidden="true" />
                          <span>{item.rating}.0</span>
                        </span>
                      ) : null}
                    </span>
                    <span className="small faint">{formatRelativeTime(item.updatedAt)}</span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
