import { useQuery } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { ChevronDown, Folder as FolderIcon } from 'lucide-react';
import { api } from '@/api/client';
import type { FolderModule, FolderNode } from '@/api/types';
import { queryKeys } from '@/hooks/queryKeys';
import { t } from '@/i18n';
import { SensitivityBadge } from './Badges';
import { Dialog } from './Dialog';

function flattenFolders(nodes: FolderNode[], out: FolderNode[] = []): FolderNode[] {
  for (const node of nodes) {
    out.push(node);
    flattenFolders(node.children, out);
  }
  return out;
}

function findFolderName(nodes: FolderNode[], id: string | null): string | null {
  if (!id) return null;
  return flattenFolders(nodes).find((node) => node.id === id)?.name ?? null;
}

export function useFolderTree(module: FolderModule) {
  return useQuery({
    queryKey: queryKeys.folders(module),
    queryFn: async () => (await api.folderList({ module })).folders,
    staleTime: 10_000,
  });
}

export interface FolderPickerProps {
  module: FolderModule;
  value: string | null;
  onChange: (folderId: string | null) => void;
  allowNone?: boolean;
}

/** Folder tree picker showing each folder's effective sensitivity level. */
export function FolderPicker({ module, value, onChange, allowNone }: FolderPickerProps) {
  const query = useFolderTree(module);

  const renderNodes = (nodes: FolderNode[], depth: number): ReactNode[] =>
    nodes.flatMap((node) => [
      <button
        key={node.id}
        type="button"
        className="menu-item"
        aria-pressed={value === node.id}
        style={{
          width: '100%',
          border: 'none',
          background: value === node.id ? 'var(--primary-soft)' : 'transparent',
          paddingLeft: 8 + depth * 16,
          textAlign: 'left',
        }}
        onClick={() => onChange(node.id)}
      >
        <FolderIcon size={14} aria-hidden="true" />
        <span className="truncate" style={{ flex: 1 }}>
          {node.name}
        </span>
        <SensitivityBadge level={node.effectiveSensitivity} own={node.sensitivity !== null} />
      </button>,
      ...renderNodes(node.children, depth + 1),
    ]);

  return (
    <div role="tree" aria-label={t('folder.treeAria')} style={{ display: 'flex', flexDirection: 'column', gap: 2, maxHeight: 320, overflow: 'auto' }}>
      {allowNone ? (
        <button
          type="button"
          className="menu-item"
          aria-pressed={value === null}
          style={{ width: '100%', border: 'none', background: value === null ? 'var(--primary-soft)' : 'transparent', textAlign: 'left' }}
          onClick={() => onChange(null)}
        >
          <FolderIcon size={14} aria-hidden="true" />
          <span style={{ flex: 1 }}>{t('folder.noFolder')}</span>
        </button>
      ) : null}
      {query.isLoading ? <div className="small muted" style={{ padding: 8 }}>{t('state.loading')}</div> : null}
      {query.data && query.data.length === 0 && !allowNone ? (
        <div className="small muted" style={{ padding: 8 }}>
          {t('folder.empty')}
        </div>
      ) : null}
      {query.data ? renderNodes(query.data, 0) : null}
    </div>
  );
}

export interface FolderSelectProps {
  module: FolderModule;
  value: string | null;
  onChange: (folderId: string | null) => void;
  allowNone?: boolean;
  ariaLabel?: string;
  id?: string;
}

/** Button + dialog wrapper around FolderPicker for inline folder fields. */
export function FolderSelect({ module, value, onChange, allowNone, ariaLabel, id }: FolderSelectProps) {
  const [open, setOpen] = useState(false);
  const query = useFolderTree(module);
  const name = query.data ? findFolderName(query.data, value) : null;

  return (
    <>
      <button
        id={id}
        type="button"
        className="btn"
        aria-label={ariaLabel ?? t('folder.select')}
        style={{ justifyContent: 'space-between', width: '100%' }}
        onClick={() => setOpen(true)}
      >
        <span className="row" style={{ gap: 6 }}>
          <FolderIcon size={14} aria-hidden="true" />
          <span className="truncate">{name ?? t('folder.noFolder')}</span>
        </span>
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      <Dialog open={open} onOpenChange={setOpen} title={t('folder.pickTitle')}>
        <FolderPicker
          module={module}
          value={value}
          allowNone={allowNone}
          onChange={(next) => {
            onChange(next);
            setOpen(false);
          }}
        />
      </Dialog>
    </>
  );
}
