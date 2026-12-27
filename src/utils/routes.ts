import type { ItemType } from '@/api/types';

export function itemRoute(type: ItemType, id: string): string {
  if (type === 'note') return `/notes/${id}`;
  if (type === 'software') return `/software/${id}`;
  return `/vault/${id}`;
}
