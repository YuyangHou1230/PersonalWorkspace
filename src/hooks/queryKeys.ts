import type { DraftKind, FolderModule, ItemType } from '@/api/types';

/** Central query keys. All vault-related keys start with ['vault', ...] (design 1.2 rule 6). */
export const queryKeys = {
  appStatus: ['appStatus'] as const,
  settings: ['settings'] as const,
  folders: (module: FolderModule) =>
    module === 'credential' ? (['vault', 'folders', 'credential'] as const) : (['folders', module] as const),
  tags: ['tags'] as const,
  items: (type: ItemType, params: Record<string, unknown>) => ['items', type, params] as const,
  itemsRoot: (type: ItemType) => ['items', type] as const,
  note: (id: string) => ['note', id] as const,
  noteVersions: (id: string) => ['noteVersions', id] as const,
  noteVersion: (id: string, versionId: string) => ['noteVersion', id, versionId] as const,
  software: (id: string) => ['software', id] as const,
  softwareRoot: ['software'] as const,
  links: (id: string) => ['links', id] as const,
  drafts: (kind: DraftKind) => ['drafts', kind] as const,
  aiSettings: ['aiSettings'] as const,
  aiSearchSettings: ['aiSearchSettings'] as const,
  aiProviders: ['aiProviders'] as const,
  aiLogs: ['aiLogs'] as const,
  tasks: ['tasks'] as const,
  search: (key: string) => ['search', key] as const,
  trash: ['trash'] as const,
  captureDraft: ['captureDraft'] as const,
  agents: ['agents'] as const,
  agentCalls: (id: string) => ['agentCalls', id] as const,
  backups: ['backups'] as const,
  exportPreview: (scopeKey: string) => ['exportPreview', scopeKey] as const,
  // Vault-scoped keys (removed wholesale on lock)
  vaultCredentials: (params: Record<string, unknown>) => ['vault', 'credentials', params] as const,
  vaultCredentialsRoot: ['vault', 'credentials'] as const,
  vaultCredential: (id: string) => ['vault', 'credential', id] as const,
  vaultHistory: (id: string) => ['vault', 'history', id] as const,
  vaultDraft: (id: string) => ['vault', 'draft', id] as const,
  vaultDrafts: ['vault', 'drafts'] as const,
} as const;
