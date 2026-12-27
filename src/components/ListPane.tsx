import { useVirtualizer } from '@tanstack/react-virtual';
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react';

export interface ListItemState {
  selected: boolean;
  active: boolean;
  multiSelected: boolean;
}

export interface ListPaneProps<T> {
  items: T[];
  getId: (item: T) => string;
  selectedId?: string | null;
  onSelect: (item: T, index: number) => void;
  onOpen?: (item: T) => void;
  renderItem: (item: T, state: ListItemState) => ReactNode;
  loading?: boolean;
  emptyState?: ReactNode;
  ariaLabel: string;
  multiSelect?: boolean;
  onMultiSelectionChange?: (ids: string[]) => void;
  header?: ReactNode;
  className?: string;
  style?: CSSProperties;
  estimateSize?: number;
  autoFocus?: boolean;
}

export function ListItem({
  children,
  selected,
  active,
  onClick,
  onDoubleClick,
  style,
  role = 'option',
}: {
  children: ReactNode;
  selected?: boolean;
  active?: boolean;
  onClick?: (event: ReactMouseEvent<HTMLDivElement>) => void;
  onDoubleClick?: () => void;
  style?: CSSProperties;
  role?: string;
}) {
  return (
    <div
      role={role}
      aria-selected={selected}
      tabIndex={-1}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      style={{
        padding: '8px 10px',
        borderRadius: 'var(--radius-sm)',
        cursor: 'pointer',
        border: active ? '1px solid var(--primary)' : '1px solid transparent',
        background: selected ? 'var(--primary-soft)' : 'transparent',
        outlineOffset: -2,
        ...style,
      }}
    >
      {children}
    </div>
  );
}

/**
 * Virtualized, keyboard accessible list pane.
 * Up/Down move the active row, Enter opens it. Optional Shift/Ctrl multi-select.
 */
export function ListPane<T>({
  items,
  getId,
  selectedId,
  onSelect,
  onOpen,
  renderItem,
  loading = false,
  emptyState,
  ariaLabel,
  multiSelect = false,
  onMultiSelectionChange,
  header,
  className,
  style,
  estimateSize = 72,
  autoFocus = false,
}: ListPaneProps<T>) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [multiIds, setMultiIds] = useState<string[]>([]);
  const anchorRef = useRef(0);

  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => estimateSize,
    overscan: 6,
  });

  useEffect(() => {
    if (selectedId) {
      const idx = items.findIndex((item) => getId(item) === selectedId);
      if (idx >= 0) setActiveIndex(idx);
    }
    // only re-sync when the selected id changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);

  useEffect(() => {
    if (activeIndex > items.length - 1) {
      setActiveIndex(items.length > 0 ? items.length - 1 : 0);
    }
  }, [items.length, activeIndex]);

  useEffect(() => {
    if (multiIds.length > 0) {
      const valid = new Set(items.map(getId));
      const kept = multiIds.filter((id) => valid.has(id));
      if (kept.length !== multiIds.length) setMultiIds(kept);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items]);

  useEffect(() => {
    if (autoFocus) scrollRef.current?.focus();
  }, [autoFocus]);

  const updateMulti = (next: string[]) => {
    setMultiIds(next);
    onMultiSelectionChange?.(next);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (items.length === 0) return;
      const next = Math.min(items.length - 1, activeIndex + 1);
      setActiveIndex(next);
      virtualizer.scrollToIndex(next, { align: 'auto' });
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (items.length === 0) return;
      const next = Math.max(0, activeIndex - 1);
      setActiveIndex(next);
      virtualizer.scrollToIndex(next, { align: 'auto' });
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const item = items[activeIndex];
      if (!item) return;
      if (onOpen) onOpen(item);
      else onSelect(item, activeIndex);
    } else if (event.key === 'Home') {
      event.preventDefault();
      setActiveIndex(0);
      virtualizer.scrollToIndex(0, { align: 'auto' });
    } else if (event.key === 'End') {
      event.preventDefault();
      const last = Math.max(0, items.length - 1);
      setActiveIndex(last);
      virtualizer.scrollToIndex(last, { align: 'auto' });
    }
  };

  return (
    <div className={className} style={{ display: 'flex', flexDirection: 'column', minHeight: 0, height: '100%', ...style }}>
      {header}
      {loading ? (
        <div style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="skeleton" style={{ height: 54 }} />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{emptyState}</div>
      ) : (
        <div
          ref={scrollRef}
          tabIndex={0}
          role="listbox"
          aria-label={ariaLabel}
          onKeyDown={handleKeyDown}
          style={{ flex: 1, overflow: 'auto', padding: '4px 6px', outlineOffset: -2, minHeight: 0 }}
        >
          <div style={{ height: virtualizer.getTotalSize(), width: '100%', position: 'relative' }}>
            {virtualizer.getVirtualItems().map((virtualRow) => {
              const item = items[virtualRow.index];
              if (!item) return null;
              const id = getId(item);
              const state: ListItemState = {
                selected: selectedId === id,
                active: activeIndex === virtualRow.index,
                multiSelected: multiIds.includes(id),
              };
              return (
                <div
                  key={id}
                  data-index={virtualRow.index}
                  ref={virtualizer.measureElement}
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    width: '100%',
                    transform: `translateY(${virtualRow.start}px)`,
                    padding: '2px 0',
                  }}
                >
                  <ListItem
                    selected={state.selected || state.multiSelected}
                    active={state.active}
                    onClick={(event) => {
                      const index = virtualRow.index;
                      setActiveIndex(index);
                      if (multiSelect && (event.ctrlKey || event.metaKey)) {
                        const next = multiIds.includes(id) ? multiIds.filter((x) => x !== id) : [...multiIds, id];
                        anchorRef.current = index;
                        updateMulti(next);
                        return;
                      }
                      if (multiSelect && event.shiftKey) {
                        const [from, to] = anchorRef.current <= index ? [anchorRef.current, index] : [index, anchorRef.current];
                        const rangeIds = items.slice(from, to + 1).map(getId);
                        updateMulti(Array.from(new Set(rangeIds)));
                        return;
                      }
                      if (multiIds.length > 0) updateMulti([]);
                      anchorRef.current = index;
                      onSelect(item, index);
                    }}
                    onDoubleClick={() => onOpen?.(item)}
                  >
                    {renderItem(item, state)}
                  </ListItem>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
