import { invoke } from '@tauri-apps/api/core';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { openUrl, revealItemInDir } from '@tauri-apps/plugin-opener';
import { ApiError, errorMessage } from './errors';
import { parseAiChatOutput } from '@/features/ai/aiActionParser';
import { t } from '@/i18n';
import { useVaultStore } from '@/stores/vault';
import type {
  AgentCallResult,
  AgentSummary,
  AgentTool,
  AiApplySuggestionRequest,
  AiApplySuggestionResult,
  AiFeature,
  AiLogEntry,
  AiMessage,
  AiProviderConfig,
  AiResult,
  AiSettings,
  AiTagCandidate,
  ApiClient,
  AppStatus,
  AppLanguage,
  AppSettings,
  Attachment,
  BackupRecord,
  BackupStatus,
  CaptureDraft,
  CredentialDetail,
  CredentialDraft,
  CredentialKind,
  CredentialSummary,
  DraftSummary,
  ExportPreviewRequest,
  ExportScope,
  FolderModule,
  FolderNode,
  ItemSummary,
  NoteDetail,
  NoteGetResult,
  NoteVersionDetail,
  NoteVersionSummary,
  SearchGroup,
  SearchHit,
  SensitivityLevel,
  SoftwareDetail,
  SoftwareStatus,
  SoftwareType,
  Source,
  Tag,
  TaskItem,
  ThemeMode,
  TrashItem,
  VersionSource,
} from './types';

// ---------------------------------------------------------------------------
// Raw Tauri adapter aligned to docs/后端接口契约.md (v1.0).
// All interop differences between the UI-facing ApiClient DTOs and the backend
// contract are translated here; components, stores and mockClient stay on the
// UI-facing DTOs (design §11: "不一致时前端改适配层，不改组件").
// Command calls are ALWAYS invoke('<command>', { request: <DTO> }).
// ---------------------------------------------------------------------------

type Json = Record<string, any>;

const CODE_MAP: Record<string, string> = {
  INVALID_REQUEST: 'VALIDATION',
  VALIDATION_FAILED: 'VALIDATION',
  MASTER_PASSWORD_INCORRECT: 'UNLOCK_FAILED',
  BACKUP_PASSWORD_INCORRECT: 'BACKUP_WRONG_PASSWORD',
  BACKUP_CORRUPTED: 'BACKUP_CORRUPT',
  BACKUP_UNSUPPORTED_VERSION: 'BACKUP_CORRUPT',
  BACKUP_DIR_UNAVAILABLE: 'BACKUP_TARGET_UNAVAILABLE',
  AI_SECRET_FORBIDDEN: 'AI_BLOCKED_SECRET',
  AI_PREVIEW_CANCELLED: 'AI_CANCELLED',
  AI_PREVIEW_NOT_FOUND: 'AI_PREVIEW_STALE',
  AI_PREVIEW_EXPIRED: 'AI_PREVIEW_STALE',
  AI_PREVIEW_STALE: 'AI_PREVIEW_STALE',
  INTERNAL_ERROR: 'INTERNAL',
};

function normalizeError(raw: unknown): ApiError {
  const err = ApiError.from(raw);
  const mapped = CODE_MAP[err.code];
  if (!mapped || mapped === err.code) return err;
  return new ApiError({ code: mapped, message: err.message, retryable: err.retryable });
}

async function invokeRaw<T>(command: string, request?: unknown): Promise<T> {
  return invoke<T>(command, { request: request ?? {} });
}

async function call<T>(command: string, request?: unknown): Promise<T> {
  try {
    return await invokeRaw<T>(command, request);
  } catch (raw) {
    throw normalizeError(raw);
  }
}

function onlineNow(): boolean {
  return typeof navigator !== 'undefined' ? navigator.onLine !== false : true;
}

function aiOffline(): ApiError {
  return new ApiError({ code: 'AI_OFFLINE', message: errorMessage({ code: 'AI_OFFLINE' }), retryable: true });
}

function unsupported(): ApiError {
  return new ApiError({ code: 'UNSUPPORTED_OPERATION', message: '', retryable: false });
}

// Shared bootstrap-derived status object. The app bootstraps the workspace DB on open;
// the workspace counts as "created" once the vault leaves the uninitialized state.
let cachedAppStatus: AppStatus | null = null;

// ---------------------------------------------------------------------------
// Backend raw DTO shapes (subset that this adapter reads)
// ---------------------------------------------------------------------------

interface BackendTag {
  id: string;
  name: string;
  scope?: string;
  itemCount?: number;
}

interface BackendAttachment {
  id: string;
  itemId: string;
  originalName: string;
  sizeBytes: number;
  contentType: string;
  createdAt: string;
}

interface BackendFolder {
  id: string;
  name: string;
  parentId: string | null;
  scope: string;
  sensitivity: 'normal' | 'private';
  sortOrder?: number;
}

interface BackendVaultStatus {
  vaultState: 'uninitialized' | 'locked' | 'unlocked';
  autoLockMinutes?: number;
  autoLockAt: string | null;
  retryAfterMs: number | null;
}

interface BackendNoteDetail {
  id: string;
  title: string;
  markdownBody: string;
  folderId: string | null;
  explicitSensitivity: 'normal' | 'private' | null;
  effectiveSensitivity: 'normal' | 'private';
  favorite: boolean;
  pinned: boolean;
  archived: boolean;
  sourceKind: string;
  sourceConnectionId?: string | null;
  aiModified: boolean;
  createdAt: string;
  updatedAt: string;
  version: number;
  tags: BackendTag[];
  attachments?: BackendAttachment[];
}

interface BackendNoteSummary {
  id: string;
  title: string;
  excerpt: string;
  folderId: string | null;
  explicitSensitivity: 'normal' | 'private' | null;
  effectiveSensitivity: 'normal' | 'private';
  favorite: boolean;
  pinned: boolean;
  archived: boolean;
  sourceKind: string;
  aiModified: boolean;
  createdAt: string;
  updatedAt: string;
  tags: BackendTag[];
}

interface BackendSoftwareSummary {
  id: string;
  name: string;
  softwareKind: string;
  website: string | null;
  category: string | null;
  status: string;
  rating: number | null;
  folderId: string | null;
  explicitSensitivity: 'normal' | 'private' | null;
  effectiveSensitivity: 'normal' | 'private';
  favorite: boolean;
  archived: boolean;
  isDraft: boolean;
  sourceKind: string;
  createdAt: string;
  updatedAt: string;
  version: number;
  tags: BackendTag[];
}

interface BackendSoftwareDetail {
  id: string;
  name: string;
  softwareKind: string;
  website: string | null;
  downloadUrl: string | null;
  platforms: string[];
  category: string | null;
  status: string;
  rating: number | null;
  purpose: string;
  pros: string;
  cons: string;
  notes: string;
  folderId: string | null;
  explicitSensitivity: 'normal' | 'private' | null;
  effectiveSensitivity: 'normal' | 'private';
  favorite: boolean;
  pinned: boolean;
  archived: boolean;
  isDraft: boolean;
  sourceKind: string;
  sourceConnectionId?: string | null;
  aiModified: boolean;
  createdAt: string;
  updatedAt: string;
  version: number;
  tags: BackendTag[];
}

interface BackendCredentialSummary {
  itemId: string;
  title: string;
  credentialKind: string;
  loginUrl: string | null;
  username: string | null;
  email: string | null;
  folderId: string | null;
  favorite: boolean;
  createdAt: string;
  updatedAt: string;
  version: number;
  tags?: BackendTag[];
  sourceKind?: string;
}

interface BackendCredentialDetail extends BackendCredentialSummary {
  privateNotes: string;
  sourceKind?: string;
  secretFields: { field: string; isSet: boolean }[];
}

interface BackendLink {
  id: string;
  fromItemId: string;
  toItemId: string;
  relation: string;
  createdAt: string;
}

interface BackendBackupStatus {
  state: string;
  lastSuccessAt: string | null;
  lastBackupSizeBytes: number | null;
  lastErrorCode: string | null;
  backupDir: string;
}

interface BackendBackupRecord {
  id: string;
  createdAt: string;
  kind: string;
  status: string;
  schemaVersion: number;
  fileName: string;
  sizeBytes: number;
  sha256: string;
  verificationResult: string | null;
  errorCode: string | null;
}

interface BackendBackupCreateResponse {
  backupId: string;
  createdAt: string;
  kind: string;
  fileName: string;
  filePath: string;
  sizeBytes: number;
  sha256: string;
  verified: boolean;
}

interface BackendAiConfig {
  configured: boolean;
  providerName: string | null;
  baseUrl: string | null;
  model: string | null;
  apiKeyPresent: boolean;
}

interface BackendAiPreview {
  previewId: string;
  providerName: string;
  model: string;
  purpose: string;
  fieldNames: string[];
  messages: { role: string; content: string }[];
  totalChars: number;
  warnings: string[];
}

interface BackendAiSuggestion {
  suggestionId: string;
  content: string;
  providerName: string;
  model: string;
  purpose: string;
  itemId: string | null;
  generatedAt: string;
}

interface BackendMcpConnection {
  id: string;
  name: string;
  scopes: string[];
  folderIds: string[];
  allowPrivate: boolean;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  status: string;
}

interface BackendMcpBridge {
  executablePath: string;
  subcommand: string;
  pipeName: string;
  tokenEnvVar: string;
}

// ---------------------------------------------------------------------------
// Mapping helpers
// ---------------------------------------------------------------------------

function mapSource(kind?: string | null): Source {
  if (kind === 'mcp') return { type: 'agent', agentName: null };
  if (kind === 'ai') return { type: 'ai' };
  return { type: 'manual' };
}

function mapTag(tag: BackendTag): Tag {
  return { id: tag.id, name: tag.name, count: tag.itemCount ?? 0 };
}

function mapAttachment(attachment: BackendAttachment): Attachment {
  return {
    id: attachment.id,
    itemId: attachment.itemId,
    name: attachment.originalName,
    size: attachment.sizeBytes,
    contentType: attachment.contentType,
    createdAt: attachment.createdAt,
  };
}

function mapVaultStatus(raw: BackendVaultStatus) {
  return {
    locked: raw.vaultState !== 'unlocked',
    autoLockAt: raw.autoLockAt,
    retryAfterMs: raw.retryAfterMs ?? 0,
  };
}

function scopeFor(module: FolderModule): 'workspace' | 'vault' {
  return module === 'credential' ? 'vault' : 'workspace';
}

function buildFolderTree(flat: BackendFolder[], module: FolderModule): FolderNode[] {
  const map = new Map<string, FolderNode>();
  const nodes: FolderNode[] = (flat ?? []).map((folder) => {
    const node: FolderNode = {
      id: folder.id,
      module,
      parentId: folder.parentId ?? null,
      name: folder.name,
      sensitivity: module === 'credential' ? null : folder.sensitivity,
      // Contract FolderDto carries an explicit sensitivity per folder (no folder-level inherit);
      // vault folders are always secret in the UI even though vault-scope folder rows are normal.
      effectiveSensitivity: module === 'credential' ? 'secret' : folder.sensitivity,
      children: [],
    };
    map.set(node.id, node);
    return node;
  });

  const roots: FolderNode[] = [];
  for (const node of nodes) {
    const parent = node.parentId ? map.get(node.parentId) : undefined;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  return roots;
}

function singleFolderNode(folder: BackendFolder, module: FolderModule): FolderNode {
  return {
    id: folder.id,
    module,
    parentId: folder.parentId ?? null,
    name: folder.name,
    sensitivity: module === 'credential' ? null : folder.sensitivity,
    effectiveSensitivity: module === 'credential' ? 'secret' : folder.sensitivity === 'private' ? 'private' : 'normal',
    children: [],
  };
}

function mapNoteDetail(dto: BackendNoteDetail): NoteGetResult {
  const tags = dto.tags ?? [];
  const note: NoteDetail = {
    id: dto.id,
    title: dto.title ?? '',
    bodyMd: dto.markdownBody ?? '',
    folderId: dto.folderId ?? null,
    folderName: '',
    tagIds: tags.map((tag) => tag.id),
    tagNames: tags.map((tag) => tag.name),
    sensitivity: (dto.explicitSensitivity ?? 'normal') as SensitivityLevel,
    effectiveSensitivity: (dto.effectiveSensitivity ?? 'normal') as SensitivityLevel,
    sensitivityOwn: dto.explicitSensitivity !== null && dto.explicitSensitivity !== undefined,
    source: mapSource(dto.sourceKind),
    favorite: Boolean(dto.favorite),
    pinned: Boolean(dto.pinned),
    archived: Boolean(dto.archived),
    createdAt: dto.createdAt,
    updatedAt: dto.updatedAt,
    version: dto.version,
    attachments: (dto.attachments ?? []).map(mapAttachment),
    aiEditedAt: dto.aiModified ? dto.updatedAt : null,
    aiFeature: null,
  };
  return { note, version: note.version };
}

function noteDetailToSummary(dto: BackendNoteDetail): ItemSummary {
  const detail = mapNoteDetail(dto).note;
  return {
    id: detail.id,
    type: 'note',
    title: detail.title || t('notes.untitled'),
    snippet: (dto.markdownBody ?? '').slice(0, 60),
    folderId: detail.folderId,
    folderName: '',
    tagIds: detail.tagIds,
    tagNames: detail.tagNames,
    sensitivity: detail.sensitivity,
    effectiveSensitivity: detail.effectiveSensitivity,
    sensitivityOwn: detail.sensitivityOwn,
    source: detail.source,
    favorite: detail.favorite,
    pinned: detail.pinned,
    archived: detail.archived,
    createdAt: detail.createdAt,
    updatedAt: detail.updatedAt,
    deletedAt: null,
    aiEditedAt: detail.aiEditedAt,
    aiFeature: detail.aiFeature,
  };
}

function mapNoteSummary(dto: BackendNoteSummary): ItemSummary {
  const tags = dto.tags ?? [];
  return {
    id: dto.id,
    type: 'note',
    title: dto.title || t('notes.untitled'),
    snippet: dto.excerpt ?? '',
    folderId: dto.folderId ?? null,
    folderName: '',
    tagIds: tags.map((tag) => tag.id),
    tagNames: tags.map((tag) => tag.name),
    sensitivity: (dto.explicitSensitivity ?? 'normal') as SensitivityLevel,
    effectiveSensitivity: (dto.effectiveSensitivity ?? 'normal') as SensitivityLevel,
    sensitivityOwn: dto.explicitSensitivity !== null && dto.explicitSensitivity !== undefined,
    source: mapSource(dto.sourceKind),
    favorite: Boolean(dto.favorite),
    pinned: Boolean(dto.pinned),
    archived: Boolean(dto.archived),
    createdAt: dto.createdAt,
    updatedAt: dto.updatedAt,
    aiEditedAt: dto.aiModified ? dto.updatedAt : null,
    aiFeature: null,
  };
}

function mapSoftwareKind(kind?: string | null): SoftwareType | '' {
  if (kind === 'desktop') return 'desktop';
  if (kind === 'web_service') return 'web';
  if (kind === 'browser_extension') return 'extension';
  if (kind === 'ai_tool') return 'ai';
  return '';
}

function toBackendSoftwareKind(type: SoftwareType | '' | undefined): string {
  if (type === 'web') return 'web_service';
  if (type === 'extension') return 'browser_extension';
  if (type === 'ai') return 'ai_tool';
  return 'desktop';
}

function mapSoftwareStatus(status?: string | null): SoftwareStatus {
  if (status === 'using') return 'using';
  if (status === 'deprecated') return 'deprecated';
  return 'want';
}

function toBackendSoftwareStatus(status: SoftwareStatus): string {
  if (status === 'using') return 'using';
  if (status === 'deprecated') return 'deprecated';
  return 'want_to_try';
}

function mapSoftwareDetail(dto: BackendSoftwareDetail): SoftwareDetail {
  const tags = dto.tags ?? [];
  return {
    id: dto.id,
    name: dto.name,
    softwareType: mapSoftwareKind(dto.softwareKind),
    website: dto.website ?? '',
    downloadUrl: dto.downloadUrl ?? '',
    platforms: (dto.platforms ?? []) as SoftwareDetail['platforms'],
    category: dto.category ?? '',
    tagIds: tags.map((tag) => tag.id),
    tagNames: tags.map((tag) => tag.name),
    purpose: dto.purpose ?? '',
    pros: dto.pros ?? '',
    cons: dto.cons ?? '',
    rating: dto.rating ?? 0,
    status: mapSoftwareStatus(dto.status),
    notes: dto.notes ?? '',
    folderId: dto.folderId ?? null,
    folderName: '',
    sensitivity: (dto.explicitSensitivity ?? 'normal') as SensitivityLevel,
    effectiveSensitivity: (dto.effectiveSensitivity ?? 'normal') as SensitivityLevel,
    sensitivityOwn: dto.explicitSensitivity !== null && dto.explicitSensitivity !== undefined,
    source: mapSource(dto.sourceKind),
    favorite: Boolean(dto.favorite),
    pinned: Boolean(dto.pinned),
    archived: Boolean(dto.archived),
    createdAt: dto.createdAt,
    updatedAt: dto.updatedAt,
    version: dto.version,
    isDraft: Boolean(dto.isDraft),
    draftNote: null,
    aiEditedAt: dto.aiModified ? dto.updatedAt : null,
    aiFeature: null,
  };
}

function mapSoftwareSummary(dto: BackendSoftwareSummary): ItemSummary {
  const tags = dto.tags ?? [];
  return {
    id: dto.id,
    type: 'software',
    title: dto.name,
    snippet: dto.category ?? '',
    folderId: dto.folderId ?? null,
    folderName: '',
    tagIds: tags.map((tag) => tag.id),
    tagNames: tags.map((tag) => tag.name),
    sensitivity: (dto.explicitSensitivity ?? 'normal') as SensitivityLevel,
    effectiveSensitivity: (dto.effectiveSensitivity ?? 'normal') as SensitivityLevel,
    sensitivityOwn: dto.explicitSensitivity !== null && dto.explicitSensitivity !== undefined,
    source: mapSource(dto.sourceKind),
    favorite: Boolean(dto.favorite),
    pinned: false,
    archived: Boolean(dto.archived),
    createdAt: dto.createdAt,
    updatedAt: dto.updatedAt,
    softwareType: mapSoftwareKind(dto.softwareKind) || undefined,
    softwareStatus: mapSoftwareStatus(dto.status),
    platforms: [],
    rating: dto.rating ?? 0,
    category: dto.category ?? '',
    website: dto.website ?? '',
    isDraft: dto.isDraft,
  };
}

function softwareDetailToSummary(dto: BackendSoftwareDetail): ItemSummary {
  const detail = mapSoftwareDetail(dto);
  return {
    id: detail.id,
    type: 'software',
    title: detail.name,
    snippet: detail.purpose ?? '',
    folderId: detail.folderId,
    folderName: '',
    tagIds: detail.tagIds,
    tagNames: detail.tagNames,
    sensitivity: detail.sensitivity,
    effectiveSensitivity: detail.effectiveSensitivity,
    sensitivityOwn: detail.sensitivityOwn,
    source: detail.source,
    favorite: detail.favorite,
    pinned: detail.pinned,
    archived: detail.archived,
    createdAt: detail.createdAt,
    updatedAt: detail.updatedAt,
    deletedAt: null,
    softwareType: detail.softwareType || undefined,
    softwareStatus: detail.status,
    platforms: detail.platforms,
    rating: detail.rating,
    category: detail.category,
    website: detail.website,
    aiEditedAt: detail.aiEditedAt,
    aiFeature: detail.aiFeature,
  };
}

function mapCredentialSummary(dto: BackendCredentialSummary): CredentialSummary {
  const tags = dto.tags ?? [];
  return {
    id: dto.itemId,
    // Real mode is 1:1 with the backend CredentialKind enum. Unknown/legacy values are
    // preserved verbatim (never guessed or rewritten).
    kind: dto.credentialKind as CredentialKind,
    serviceName: dto.title,
    username: dto.username ?? '',
    url: dto.loginUrl ?? '',
    tagIds: tags.map((tag) => tag.id),
    tagNames: tags.map((tag) => tag.name),
    folderId: dto.folderId ?? null,
    folderName: '',
    favorite: Boolean(dto.favorite),
    createdAt: dto.createdAt,
    updatedAt: dto.updatedAt,
    source: mapSource(dto.sourceKind ?? 'user'),
  };
}

function mapCredentialDetail(dto: BackendCredentialDetail): CredentialDetail {
  return {
    ...mapCredentialSummary(dto),
    bindingNote: dto.email ?? '',
    notes: dto.privateNotes ?? '',
    keyName: '',
    host: '',
    port: '',
    version: '',
    expiresAt: '',
    encryption: '',
    customFields: [],
    secretFields: (dto.secretFields ?? []).map((field) => ({
      field: field.field,
      isSet: field.isSet,
    })),
    softwareId: null,
  };
}

function backendFieldType(field: string): string {
  if (field === 'password') return 'password';
  if (field === 'recovery_codes') return 'recovery_codes';
  if (field === 'api_key') return 'api_key';
  if (field === 'license_key') return 'license_key';
  return 'custom';
}

function backendFieldLabel(field: string): string {
  if (field.startsWith('custom:')) return field.slice('custom:'.length);
  const key = `vault.secretField.${field}`;
  const label = t(key);
  return label === key ? field : label;
}

function backendFieldKey(field: string): string {
  if (field.startsWith('custom:')) {
    return `custom_${field.slice('custom:'.length).toLowerCase().replace(/[^a-z0-9_]/g, '_')}`;
  }
  return field;
}

function toFieldInputs(secrets: { field: string; value: string }[] | undefined): Json[] {
  return (secrets ?? [])
    .filter((secret) => secret.value !== '')
    .map((secret) => ({
      fieldKey: backendFieldKey(secret.field),
      label: backendFieldLabel(secret.field),
      fieldType: backendFieldType(secret.field),
      value: secret.value,
    }));
}

function mapVersionSource(cause: string): VersionSource {
  if (cause === 'autosave') return 'autosave';
  if (cause === 'ai_applied') return 'ai';
  if (cause === 'mcp_append') return 'agent';
  return 'manual';
}

function mapTrashItem(dto: Json, vaultLocked: boolean): TrashItem {
  const deletedAt: string = dto.deletedAt ?? new Date().toISOString();
  const purgeAt = new Date(Date.parse(deletedAt) + 30 * 86_400_000).toISOString();
  const daysLeft = Math.max(0, Math.ceil((Date.parse(purgeAt) - Date.now()) / 86_400_000));
  const isCredential = dto.itemType === 'credential';
  return {
    id: dto.itemId,
    type: dto.itemType,
    title: isCredential && vaultLocked ? '' : dto.title ?? '',
    deletedAt,
    purgeAt,
    daysLeft,
    folderId: dto.trashFolderId ?? null,
    folderMissing: isCredential ? false : dto.trashFolderAvailable === false,
    credentialLocked: isCredential ? vaultLocked : undefined,
  };
}

function mapAgent(connection: BackendMcpConnection, folderNames: Map<string, string>): AgentSummary {
  return {
    id: connection.id,
    name: connection.name,
    tools: (connection.scopes ?? []) as AgentTool[],
    folderIds: connection.folderIds ?? [],
    folderNames: (connection.folderIds ?? []).map((id) => folderNames.get(id) ?? id),
    status: connection.status as AgentSummary['status'],
    expiresAt: connection.expiresAt,
    createdAt: connection.createdAt,
    revokedAt: connection.revokedAt,
    lastCallAt: connection.lastUsedAt,
  };
}

function mapAgentCallResult(resultClass: string): AgentCallResult {
  if (resultClass === 'success' || resultClass === 'idempotent_replay') return 'success';
  if (resultClass === 'denied_scope' || resultClass === 'forbidden_folder') return 'no_permission';
  if (resultClass === 'denied_vault_locked') return 'need_unlock';
  return 'invalid_input';
}

function toBackendPurpose(feature: AiFeature): string {
  switch (feature) {
    case 'summary':
      return 'note_summary';
    case 'title':
      return 'note_title';
    case 'tags':
      return 'note_tags';
    case 'todos':
      return 'note_todo';
  }
}

function fromBackendPurpose(purpose: string | null | undefined): AiFeature {
  if (purpose === 'note_title') return 'title';
  if (purpose === 'note_tags') return 'tags';
  if (purpose === 'note_todo') return 'todos';
  return 'summary';
}

function mapAiLogFeature(purpose: string | null | undefined): AiLogEntry['feature'] {
  if (purpose === 'connection_test') return 'connection_test';
  if (purpose === 'chat') return 'chat';
  return fromBackendPurpose(purpose);
}

const TAURI_TASKS_KEY = 'pw.tauri.tasks.v1';

function readStoredTasks(): TaskItem[] {
  try {
    const raw = localStorage.getItem(TAURI_TASKS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as TaskItem[]) : [];
  } catch {
    return [];
  }
}

function writeStoredTasks(tasks: TaskItem[]): void {
  try {
    localStorage.setItem(TAURI_TASKS_KEY, JSON.stringify(tasks));
  } catch {
    // ignore storage quota failures
  }
}

function mapAiLogOutcome(resultClass: string): 'success' | 'failed' | 'blocked' | 'cancelled' {
  if (resultClass === 'success') return 'success';
  if (resultClass === 'cancelled') return 'cancelled';
  return 'failed';
}

/**
 * Maps the redacted backend `AiConfigResponse` into the UI-facing settings DTO.
 * The backend only returns `apiKeyPresent`; no key material or last-4 suffix is exposed.
 */
function mapAiSettings(config: BackendAiConfig): AiSettings {
  const provider = config.providerName ?? '';
  const baseUrl = config.baseUrl ?? '';
  const model = config.model ?? '';
  const hasConfig = Boolean(provider && baseUrl && model);
  const apiKeyPresent = Boolean(config.apiKeyPresent);
  return {
    enabled: hasConfig && apiKeyPresent,
    provider,
    baseUrl,
    model,
    keySet: apiKeyPresent,
    keyLast4: '',
    apiKeyPresent,
    hasConfig,
  };
}

async function resolveTagCandidates(names: string[]): Promise<AiTagCandidate[]> {
  const unique = Array.from(new Set(names.map((name) => name.trim()).filter(Boolean))).slice(0, 12);
  if (unique.length === 0) return [];
  let existing: BackendTag[] = [];
  try {
    const list = await call<{ tags: BackendTag[] }>('tag_list', { scope: 'workspace' });
    existing = list.tags ?? [];
  } catch {
    existing = [];
  }
  // Candidates are suggestions only: never create tags before the user applies.
  // Missing tags get a synthetic selection key; ai_apply_suggestion creates them on apply.
  return unique.map((name) => {
    const found = existing.find((tag) => tag.name.toLowerCase() === name.toLowerCase());
    return found
      ? { name: found.name, tagId: found.id }
      : { name, tagId: `name:${name}` };
  });
}

function splitLines(content: string): string[] {
  return content
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*(?:[-*+]|\d+[.)])\s*/, '').replace(/^["'\s]+|["'\s]+$/g, '').trim())
    .filter(Boolean);
}

async function parseAiContent(feature: AiFeature, content: string): Promise<Partial<AiResult>> {
  const trimmed = content.trim();
  try {
    const parsed = JSON.parse(trimmed) as Record<string, any>;
    const summary = typeof parsed.summary === 'string' ? parsed.summary : undefined;
    const rawTitles = parsed.titles ?? parsed.titleCandidates ?? parsed.title_candidates;
    const titles = Array.isArray(rawTitles)
      ? rawTitles.filter((item: unknown): item is string => typeof item === 'string')
      : undefined;
    const rawTodos = parsed.todos ?? parsed.todo_items;
    const todos = Array.isArray(rawTodos)
      ? rawTodos.filter((item: unknown): item is string => typeof item === 'string')
      : undefined;
    const rawTags = parsed.tags ?? parsed.tagCandidates ?? parsed.tag_candidates;
    let tags: AiTagCandidate[] | undefined;
    if (Array.isArray(rawTags)) {
      const names = rawTags
        .map((item: any) => (typeof item === 'string' ? item : typeof item?.name === 'string' ? item.name : ''))
        .filter(Boolean);
      tags = await resolveTagCandidates(names);
    }
    if (summary || titles || tags || todos) {
      return { summary, titles, tags, todos };
    }
  } catch {
    // model output is not JSON: fall back to plain-text parsing below
  }

  if (feature === 'summary') return { summary: trimmed };
  if (feature === 'title') return { titles: splitLines(trimmed).slice(0, 5) };
  if (feature === 'todos') return { todos: splitLines(trimmed).slice(0, 12) };
  const tagNames = trimmed
    .split(/[\n,，、;；]+/)
    .map((item) => item.replace(/^[#\-\s"']+|[#\s"']+$/g, '').trim())
    .filter(Boolean);
  return { tags: await resolveTagCandidates(tagNames) };
}

// ---------------------------------------------------------------------------
// UI-only preferences (non-secret) + settings composition
// ---------------------------------------------------------------------------

interface UiPrefs {
  theme: ThemeMode;
  language: AppLanguage;
  launchAtStartup: boolean;
  minimizeToTrayOnClose: boolean;
  copyClearNoticeEnabled: boolean;
}

const UI_PREFS_KEY = 'pw.tauri.uiPrefs';

const DEFAULT_UI_PREFS: UiPrefs = {
  theme: 'system',
  language: 'zh-CN',
  launchAtStartup: false,
  minimizeToTrayOnClose: true,
  copyClearNoticeEnabled: true,
};

// Non-secret interface preferences only (contract §9.7). Never store secrets here.
function readUiPrefs(): UiPrefs {
  try {
    const raw = localStorage.getItem(UI_PREFS_KEY);
    if (!raw) return { ...DEFAULT_UI_PREFS };
    const parsed = JSON.parse(raw) as Partial<UiPrefs>;
    return { ...DEFAULT_UI_PREFS, ...parsed };
  } catch {
    return { ...DEFAULT_UI_PREFS };
  }
}

function writeUiPrefs(prefs: UiPrefs): void {
  try {
    localStorage.setItem(UI_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage failures
  }
}

interface BackendSettings {
  autoLockMinutes: number;
  backupDir: string | null;
  backupScheduleEnabled: boolean;
  backupRetentionCount: number;
  mcpAuditRetentionDays: number;
}

async function fetchShortcut(): Promise<string> {
  const status = await call<{ accelerator: string; registered?: boolean; errorCode?: string | null }>('shortcut_get');
  return status.accelerator || 'Ctrl+Alt+Space';
}

async function buildAppSettings(): Promise<AppSettings> {
  const [settings, shortcut, bootstrap] = await Promise.all([
    call<BackendSettings>('settings_get'),
    fetchShortcut(),
    call<Json>('app_bootstrap'),
  ]);
  const prefs = readUiPrefs();
  return {
    theme: prefs.theme,
    language: prefs.language,
    captureShortcut: shortcut,
    launchAtStartup: prefs.launchAtStartup,
    minimizeToTrayOnClose: prefs.minimizeToTrayOnClose,
    autoLockMinutes: ([1, 5, 10, 15] as number[]).includes(settings.autoLockMinutes)
      ? (settings.autoLockMinutes as AppSettings['autoLockMinutes'])
      : 5,
    lockOnScreenLock: true,
    copyClearNoticeEnabled: prefs.copyClearNoticeEnabled,
    auditRetentionDays: Math.min(30, Math.max(1, settings.mcpAuditRetentionDays || 30)),
    backupDir: settings.backupDir ?? '',
    workspaceDir: (bootstrap.workspacePath as string) ?? '',
  };
}

async function fetchFolderNameMap(): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const workspace = await call<{ folders: BackendFolder[] }>('folder_list', { scope: 'workspace' });
  for (const folder of workspace.folders ?? []) map.set(folder.id, folder.name);
  try {
    const vault = await call<{ folders: BackendFolder[] }>('folder_list', { scope: 'vault' });
    for (const folder of vault.folders ?? []) map.set(folder.id, folder.name);
  } catch (error) {
    // Vault folders need unlock; agent connections may still include workspace folders while locked.
    if (ApiError.from(error).code !== 'VAULT_LOCKED') throw normalizeError(error);
  }
  return map;
}

async function foldersArePrivate(folderIds: string[]): Promise<boolean> {
  if (folderIds.length === 0) return false;
  // Vault-scope folder sensitivity is always normal in the contract; only workspace folders can be private.
  const res = await call<{ folders: BackendFolder[] }>('folder_list', { scope: 'workspace' });
  return (res.folders ?? []).some(
    (folder) => folderIds.includes(folder.id) && folder.sensitivity === 'private',
  );
}

// ---------------------------------------------------------------------------
// Export helpers (backend export preview is item-based; UI selects folders)
// ---------------------------------------------------------------------------

interface BackendExportPreview {
  planId: string;
  expiresAt?: string;
  items: { itemId: string; itemType: string; title: string; effectiveSensitivity: string; attachmentCount: number }[];
  excludedPrivateCount: number;
  totalAttachments: number;
  totalBytes: number;
}

// ---------------------------------------------------------------------------
// AI prepare bookkeeping (feature per preview id; no content/secret stored)
// ---------------------------------------------------------------------------

const prepareFeatures = new Map<string, { feature: AiFeature; provider: string; model: string; itemId: string }>();

// ---------------------------------------------------------------------------
// Scoped export helpers (contract extension; never falls back to a scope-less plan)
// ---------------------------------------------------------------------------

function validationError(): ApiError {
  return new ApiError({ code: 'VALIDATION', message: t('errors.VALIDATION'), retryable: false });
}

function externalUrlBlocked(): ApiError {
  return new ApiError({
    code: 'EXTERNAL_URL_BLOCKED',
    message: t('errors.EXTERNAL_URL_BLOCKED'),
    retryable: false,
  });
}

function toBackendExportScope(scope: ExportScope): Json {
  switch (scope.kind) {
    case 'allOrdinary':
      return { kind: 'allOrdinary' };
    case 'folder':
      if (!scope.folderId || !scope.folderId.trim()) throw validationError();
      return { kind: 'folder', folderId: scope.folderId };
    case 'items':
      if (!scope.itemIds || scope.itemIds.length === 0 || scope.itemIds.some((id) => !id)) throw validationError();
      return { kind: 'items', itemIds: scope.itemIds };
  }
}

async function createExportPlan(request: ExportPreviewRequest): Promise<BackendExportPreview> {
  const body: Json = {
    scope: toBackendExportScope(request.scope),
    includePrivateItemIds: request.includePrivateItemIds ?? [],
  };
  // The backend enforces scope and returns EXPORT_SCOPE_INVALID for invalid/out-of-scope
  // selections. Never fall back to a scope-less request.
  return call<BackendExportPreview>('export_preview', body);
}

function pluginFailure(raw: unknown): ApiError {
  const text =
    raw instanceof Error
      ? raw.message
      : typeof raw === 'string'
        ? raw
        : (() => {
            try {
              return JSON.stringify(raw ?? '');
            } catch {
              return '';
            }
          })();
  if (/not allowed|denied|permission|forbidden|not permitted|scope|不允许|权限/i.test(text)) {
    return new ApiError({
      code: 'PLUGIN_PERMISSION_DENIED',
      message: t('errors.PLUGIN_PERMISSION_DENIED'),
      retryable: false,
    });
  }
  return unsupported();
}

// ---------------------------------------------------------------------------
// Adapter implementation
// ---------------------------------------------------------------------------

export const tauriClient: ApiClient = {
  capabilities: {
    credentialExtraFields: false,
    credentialCustomFields: false,
    credentialFavorite: true,
    credentialSoftwareAssociation: false,
    credentialKinds: ['login', 'api_key', 'server', 'license', 'secure_note', 'other'],
  },

  async appStatus() {
    const bootstrap = await call<Json>('app_bootstrap');
    const workspaceExists = bootstrap?.vault?.vaultState !== 'uninitialized';
    if (!cachedAppStatus) {
      cachedAppStatus = {
        workspaceExists,
        online: onlineNow(),
        schemaVersion: bootstrap.schemaVersion ?? 1,
        appVersion: bootstrap.appVersion ?? '0.1.0',
      };
    } else {
      cachedAppStatus.workspaceExists = workspaceExists;
      cachedAppStatus.schemaVersion = bootstrap.schemaVersion ?? cachedAppStatus.schemaVersion;
      cachedAppStatus.appVersion = bootstrap.appVersion ?? cachedAppStatus.appVersion;
      cachedAppStatus.online = onlineNow();
    }
    return cachedAppStatus;
  },

  async workspaceCreate(request) {
    const created = await call<BackendVaultStatus>('vault_setup', {
      masterPassword: request.masterPassword,
      masterPasswordConfirm: request.masterPassword,
    });
    if (cachedAppStatus) cachedAppStatus.workspaceExists = true;
    // Reflect the vault state returned by the backend (vault_setup unlocks the fresh vault).
    useVaultStore.getState().setStatus({
      locked: created.vaultState !== 'unlocked',
      autoLockAt: created.autoLockAt,
      retryAfterMs: created.retryAfterMs ?? 0,
    });
    if (request.backupDir) {
      await call('settings_update', { backupDir: request.backupDir });
    }
    return { ok: true };
  },

  async vaultStatus() {
    const raw = await call<BackendVaultStatus>('vault_status');
    return mapVaultStatus(raw);
  },

  async vaultUnlock(request) {
    try {
      const raw = await invokeRaw<BackendVaultStatus>('vault_unlock', { masterPassword: request.masterPassword });
      return mapVaultStatus(raw);
    } catch (rawError) {
      const err = ApiError.from(rawError);
      if (err.code === 'MASTER_PASSWORD_INCORRECT') {
        let retryAfterMs = 0;
        try {
          const status = await invokeRaw<BackendVaultStatus>('vault_status');
          retryAfterMs = status.retryAfterMs ?? 0;
        } catch {
          retryAfterMs = 0;
        }
        if (retryAfterMs > 0) {
          throw new ApiError({ code: 'RATE_LIMITED', message: err.message, retryable: true });
        }
        throw new ApiError({ code: 'UNLOCK_FAILED', message: err.message, retryable: true });
      }
      throw normalizeError(rawError);
    }
  },

  async vaultLock() {
    await call('vault_lock');
    return { ok: true };
  },

  async vaultTouch() {
    const raw = await call<BackendVaultStatus>('vault_touch');
    const status = mapVaultStatus(raw);
    return { locked: status.locked, autoLockAt: status.autoLockAt };
  },

  async vaultChangePassword(request) {
    const raw = await call<{ backup?: { backupId?: string } }>('vault_change_master_password', {
      currentPassword: request.oldPassword,
      newPassword: request.newPassword,
      confirmNewPassword: request.newPassword,
    });
    return { backupId: raw.backup?.backupId ?? '' };
  },

  async folderList(request) {
    const scope = scopeFor(request.module);
    const res = await call<{ folders: BackendFolder[] }>('folder_list', { scope });
    return { folders: buildFolderTree(res.folders ?? [], request.module) };
  },

  async folderCreate(request) {
    const scope = scopeFor(request.module);
    const folder = await call<BackendFolder>('folder_create', {
      name: request.name,
      parentId: request.parentId ?? null,
      scope,
      sensitivity: request.module === 'credential' ? 'normal' : request.sensitivity === 'private' ? 'private' : 'normal',
    });
    return { folder: singleFolderNode(folder, request.module) };
  },

  async folderUpdate(request) {
    const body: Json = { id: request.id };
    if (request.name !== undefined) body.name = request.name;
    if (request.sensitivity === 'normal' || request.sensitivity === 'private') body.sensitivity = request.sensitivity;
    const folder = await call<BackendFolder>('folder_update', body);
    return { folder: singleFolderNode(folder, 'note') };
  },

  async folderDelete(id) {
    const res = await call<{ movedItems?: number; movedFolders?: number }>('folder_delete', { id });
    return { ok: true, trashedCount: res.movedItems ?? 0 };
  },

  async tagList(prefix) {
    const res = await call<{ tags: BackendTag[] }>('tag_list', {
      ...(prefix ? { prefix } : {}),
    });
    return { tags: (res.tags ?? []).map(mapTag) };
  },

  async tagEnsure(request) {
    const ensured: Tag[] = [];
    for (const rawName of request.names) {
      const name = rawName.trim();
      if (!name) continue;
      try {
        const created = await call<BackendTag>('tag_create', { name, scope: 'workspace' });
        ensured.push(mapTag(created));
      } catch (error) {
        if (ApiError.from(error).code === 'CONFLICT') {
          try {
            const list = await call<{ tags: BackendTag[] }>('tag_list', { prefix: name });
            const found = (list.tags ?? []).find((tag) => tag.name.toLowerCase() === name.toLowerCase());
            if (found) ensured.push(mapTag(found));
          } catch {
            // ignore lookup failure
          }
        } else {
          throw error;
        }
      }
    }
    return { tags: ensured };
  },

  async itemList(request) {
    if (request.type === 'note') {
      const offset = request.cursor ? parseInt(request.cursor, 10) || 0 : 0;
      const limit = Math.min(200, request.limit ?? 200);
      const noteReq: Json = { archived: request.archived === true, limit, offset };
      if (request.folderId !== undefined && request.folderId !== null) noteReq.folderId = request.folderId;
      if (request.tagIds && request.tagIds.length > 0) noteReq.tagId = request.tagIds[0];
      if (request.archived) noteReq.includeArchived = true;
      if (request.favorite) noteReq.favorite = true;
      const res = await call<{ items: BackendNoteSummary[]; total?: number }>('note_list', noteReq);
      const items = (res.items ?? []).map(mapNoteSummary);
      if (request.source) {
        items.splice(
          0,
          items.length,
          ...items.filter((item) => {
            if (request.source === 'agent') return item.source.type === 'agent';
            if (request.source === 'ai') return item.source.type === 'ai';
            return item.source.type === 'manual';
          }),
        );
      }
      items.sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        if (request.sort === 'title') return a.title.localeCompare(b.title, 'zh-CN');
        if (request.sort === 'created') return b.createdAt.localeCompare(a.createdAt);
        return b.updatedAt.localeCompare(a.updatedAt);
      });
      const total = res.total ?? offset + items.length;
      return { items, nextCursor: offset + limit < total ? String(offset + limit) : null };
    }

    const offset = request.cursor ? parseInt(request.cursor, 10) || 0 : 0;
    const limit = Math.min(200, request.limit ?? 200);
    const swReq: Json = { archived: request.archived === true, includeDrafts: false, limit, offset };
    if (request.folderId !== undefined && request.folderId !== null) swReq.folderId = request.folderId;
    if (request.tagIds && request.tagIds.length > 0) swReq.tagId = request.tagIds[0];
    if (request.archived) swReq.includeArchived = true;
    if (request.favorite) swReq.favorite = true;
    const res = await call<{ items: BackendSoftwareSummary[]; total?: number }>('software_list', swReq);
    const items = (res.items ?? []).map(mapSoftwareSummary);
    if (request.source) {
      items.splice(
        0,
        items.length,
        ...items.filter((item) => {
          if (request.source === 'agent') return item.source.type === 'agent';
          if (request.source === 'ai') return item.source.type === 'ai';
          return item.source.type === 'manual';
        }),
      );
    }
    items.sort((a, b) => {
      if (request.sort === 'title') return a.title.localeCompare(b.title, 'zh-CN');
      if (request.sort === 'created') return b.createdAt.localeCompare(a.createdAt);
      return b.updatedAt.localeCompare(a.updatedAt);
    });
    const total = res.total ?? offset + items.length;
    return { items, nextCursor: offset + limit < total ? String(offset + limit) : null };
  },

  async itemSetFlags(request) {
    try {
      const note = await call<BackendNoteDetail>('note_get', { itemId: request.id });
      const body: Json = { itemId: request.id, expectedVersion: note.version };
      if (request.favorite !== undefined) body.favorite = request.favorite;
      if (request.pinned !== undefined) body.pinned = request.pinned;
      if (request.archived !== undefined) body.archived = request.archived;
      return noteDetailToSummary(await call<BackendNoteDetail>('note_update_meta', body));
    } catch (noteError) {
      if (ApiError.from(noteError).code !== 'NOT_FOUND') throw normalizeError(noteError);
    }
    const software = await call<BackendSoftwareDetail>('software_get', { itemId: request.id });
    const body: Json = { itemId: request.id, expectedVersion: software.version };
    if (request.favorite !== undefined) body.favorite = request.favorite;
    if (request.pinned !== undefined) body.pinned = request.pinned;
    if (request.archived !== undefined) body.archived = request.archived;
    return softwareDetailToSummary(await call<BackendSoftwareDetail>('software_update', body));
  },

  async itemMove(request) {
    try {
      const note = await call<BackendNoteDetail>('note_get', { itemId: request.id });
      const updated = await call<BackendNoteDetail>('note_update_meta', {
        itemId: request.id,
        expectedVersion: note.version,
        folderId: request.folderId,
      });
      return noteDetailToSummary(updated);
    } catch (noteError) {
      if (ApiError.from(noteError).code !== 'NOT_FOUND') throw normalizeError(noteError);
    }
    const software = await call<BackendSoftwareDetail>('software_get', { itemId: request.id });
    const updated = await call<BackendSoftwareDetail>('software_update', {
      itemId: request.id,
      expectedVersion: software.version,
      folderId: request.folderId,
    });
    return softwareDetailToSummary(updated);
  },

  async itemSetSensitivity(request) {
    if (request.sensitivity === 'secret') {
      throw new ApiError({
        code: 'VALIDATION',
        message: errorMessage({ code: 'errors.SENSITIVITY_SECRET_USE_VAULT' }),
        retryable: false,
      });
    }
    try {
      const note = await call<BackendNoteDetail>('note_get', { itemId: request.id });
      const updated = await call<BackendNoteDetail>('note_update_meta', {
        itemId: request.id,
        expectedVersion: note.version,
        sensitivity: request.sensitivity,
      });
      return noteDetailToSummary(updated);
    } catch (noteError) {
      if (ApiError.from(noteError).code !== 'NOT_FOUND') throw normalizeError(noteError);
    }
    const software = await call<BackendSoftwareDetail>('software_get', { itemId: request.id });
    const updated = await call<BackendSoftwareDetail>('software_update', {
      itemId: request.id,
      expectedVersion: software.version,
      sensitivity: request.sensitivity,
    });
    return softwareDetailToSummary(updated);
  },

  async itemTrash(request) {
    let lastError: unknown = null;
    for (const command of ['note_delete', 'software_delete', 'credential_delete']) {
      try {
        await call(command, { itemId: request.id });
        return { ok: true };
      } catch (error) {
        lastError = error;
        if (ApiError.from(error).code !== 'NOT_FOUND') throw normalizeError(error);
      }
    }
    throw normalizeError(lastError);
  },

  async noteGet(id) {
    const dto = await call<BackendNoteDetail>('note_get', { itemId: id });
    return mapNoteDetail(dto);
  },

  async noteCreate(request) {
    const body: Json = {
      title: (request.title ?? '').trim() || t('notes.untitled'),
      markdownBody: request.bodyMd ?? '',
    };
    if (request.folderId !== undefined) body.folderId = request.folderId;
    if (request.tagIds !== undefined) body.tagIds = request.tagIds;
    if (request.sensitivity === 'normal' || request.sensitivity === 'private') body.sensitivity = request.sensitivity;
    const dto = await call<BackendNoteDetail>('note_create', body);
    return mapNoteDetail(dto);
  },

  async noteUpdate(request) {
    let last: BackendNoteDetail | null = null;
    if (request.title !== undefined || request.bodyMd !== undefined) {
      let markdownBody = request.bodyMd;
      if (markdownBody === undefined) {
        last = await call<BackendNoteDetail>('note_get', { itemId: request.id });
        markdownBody = last.markdownBody;
      }
      const saveReq: Json = {
        itemId: request.id,
        markdownBody,
        baseVersion: request.version,
        cause: request.aiFeature ? 'manual' : 'autosave',
      };
      if (request.title !== undefined) saveReq.title = request.title.trim() || t('notes.untitled');
      last = await call<BackendNoteDetail>('note_save', saveReq);
    }
    if (request.folderId !== undefined || request.tagIds !== undefined || request.sensitivity !== undefined) {
      if (!last) last = await call<BackendNoteDetail>('note_get', { itemId: request.id });
      const metaReq: Json = { itemId: request.id, expectedVersion: last.version };
      if (request.folderId !== undefined) metaReq.folderId = request.folderId;
      if (request.tagIds !== undefined) metaReq.tagIds = request.tagIds;
      if (request.sensitivity !== undefined) metaReq.sensitivity = request.sensitivity;
      last = await call<BackendNoteDetail>('note_update_meta', metaReq);
    }
    if (!last) last = await call<BackendNoteDetail>('note_get', { itemId: request.id });
    return mapNoteDetail(last);
  },

  async noteVersions(id) {
    const res = await call<{ versions: Json[] }>('note_version_list', { itemId: id, limit: 50 });
    const versions: NoteVersionSummary[] = (res.versions ?? []).map((version) => ({
      id: String(version.versionNo),
      version: Number(version.versionNo),
      at: version.createdAt,
      source: mapVersionSource(version.cause),
    }));
    return { versions };
  },

  async noteVersionGet(request) {
    const dto = await call<Json>('note_version_get', {
      itemId: request.id,
      versionNo: Number(request.versionId),
    });
    const detail: NoteVersionDetail = {
      id: String(dto.versionNo ?? request.versionId),
      version: Number(dto.versionNo ?? 0),
      title: dto.title ?? '',
      bodyMd: dto.markdownBody ?? '',
      at: dto.createdAt ?? '',
      source: mapVersionSource(dto.cause ?? 'manual'),
    };
    return detail;
  },

  async noteVersionRestore(request) {
    const current = await call<BackendNoteDetail>('note_get', { itemId: request.id });
    const restored = await call<BackendNoteDetail>('note_version_restore', {
      itemId: request.id,
      versionNo: Number(request.versionId),
      baseVersion: current.version,
    });
    return mapNoteDetail(restored);
  },

  async noteExportMarkdown(id, targetDir, includePrivate = false) {
    if (!targetDir.trim()) {
      throw new ApiError({ code: 'VALIDATION', message: errorMessage({ code: 'errors.INVALID_PATH' }), retryable: false });
    }
    // Single-note Markdown export uses the scoped export plan with the item scope.
    const plan = await createExportPlan({
      scope: { kind: 'items', itemIds: [id] },
      includePrivateItemIds: includePrivate ? [id] : [],
    });
    const res = await call<{ targetDir?: string }>('export_run', { planId: plan.planId, targetDir });
    return { path: res.targetDir ?? targetDir };
  },

  async attachmentAdd(request) {
    if (!request.path) {
      throw new ApiError({
        code: 'VALIDATION',
        message: errorMessage({ code: 'errors.ATTACHMENT_SOURCE_INVALID' }),
        retryable: false,
      });
    }
    const body: Json = { itemId: request.itemId, sourcePath: request.path };
    if (request.name) body.fileName = request.name;
    const dto = await call<BackendAttachment>('attachment_add', body);
    return { attachment: mapAttachment(dto) };
  },

  async attachmentRemove(request) {
    await call('attachment_remove', { attachmentId: request.attachmentId });
    return { ok: true };
  },

  async attachmentOpen(request) {
    await call('attachment_open', { attachmentId: request.attachmentId });
    return { ok: true };
  },

  async softwareGet(id) {
    const dto = await call<BackendSoftwareDetail>('software_get', { itemId: id });
    return { software: mapSoftwareDetail(dto) };
  },

  async softwareCreate(request) {
    const body: Json = {
      name: request.name,
      softwareKind: toBackendSoftwareKind(request.softwareType),
      platforms: request.platforms ?? [],
      status: toBackendSoftwareStatus(request.status ?? 'want'),
      purpose: request.purpose ?? '',
      pros: request.pros ?? '',
      cons: request.cons ?? '',
      notes: request.notes ?? '',
      website: request.website?.trim() || null,
      downloadUrl: request.downloadUrl?.trim() || null,
      category: request.category?.trim() || null,
      rating: request.rating && request.rating > 0 ? request.rating : null,
      folderId: request.folderId ?? null,
      tagIds: request.tagIds ?? [],
      sensitivity: request.sensitivity === 'private' ? 'private' : request.sensitivity === 'normal' ? 'normal' : null,
      saveAsDraft: false,
    };
    const res = await call<{ item: BackendSoftwareDetail }>('software_create', body);
    return { software: mapSoftwareDetail(res.item) };
  },

  async softwareUpdate(request) {
    let expectedVersion = request.version;
    if (expectedVersion === undefined) {
      const current = await call<BackendSoftwareDetail>('software_get', { itemId: request.id });
      expectedVersion = current.version;
    }
    const body: Json = { itemId: request.id, expectedVersion };
    if (request.name !== undefined) body.name = request.name;
    if (request.softwareType !== undefined && request.softwareType !== '') {
      body.softwareKind = toBackendSoftwareKind(request.softwareType);
    }
    if (request.website !== undefined) body.website = request.website.trim() || null;
    if (request.downloadUrl !== undefined) body.downloadUrl = request.downloadUrl.trim() || null;
    if (request.platforms !== undefined) body.platforms = request.platforms;
    if (request.category !== undefined) body.category = request.category.trim() || null;
    if (request.status !== undefined) body.status = toBackendSoftwareStatus(request.status);
    if (request.rating !== undefined) body.rating = request.rating > 0 ? request.rating : null;
    if (request.purpose !== undefined) body.purpose = request.purpose;
    if (request.pros !== undefined) body.pros = request.pros;
    if (request.cons !== undefined) body.cons = request.cons;
    if (request.notes !== undefined) body.notes = request.notes;
    if (request.folderId !== undefined) body.folderId = request.folderId;
    if (request.tagIds !== undefined) body.tagIds = request.tagIds;
    if (request.sensitivity !== undefined) body.sensitivity = request.sensitivity;
    const dto = await call<BackendSoftwareDetail>('software_update', body);
    return { software: mapSoftwareDetail(dto) };
  },

  async softwareCheckDuplicate(request) {
    const name = request.name?.trim() || request.website?.trim() || '';
    if (!name) return { duplicates: [] };
    const res = await call<{ candidates: Json[] }>('software_check_duplicates', {
      name,
      website: request.website?.trim() || null,
      excludeItemId: request.excludeId ?? null,
    });
    const duplicates = [];
    for (const candidate of res.candidates ?? []) {
      let status: SoftwareStatus = 'want';
      if (!candidate.isDraft) {
        try {
          const detail = await call<BackendSoftwareDetail>('software_get', { itemId: candidate.itemId });
          status = mapSoftwareStatus(detail.status);
        } catch (error) {
          if (ApiError.from(error).code !== 'NOT_FOUND') throw normalizeError(error);
        }
      }
      duplicates.push({
        id: candidate.itemId,
        name: candidate.name,
        status,
        matchedBy: (candidate.reason === 'website' ? 'website' : 'name') as 'name' | 'website',
        isDraft: Boolean(candidate.isDraft),
      });
    }
    return { duplicates };
  },

  async draftList(request) {
    const res = await call<{ hasDrafts: boolean; items?: Json[] }>('draft_list', { kind: request.kind });
    if (!res.items) {
      return request.kind === 'credential'
        ? { hasDrafts: Boolean(res.hasDrafts), locked: true }
        : { hasDrafts: Boolean(res.hasDrafts), items: [] };
    }
    const items: DraftSummary[] = res.items.map((dto) => ({
      id: dto.id,
      kind: request.kind,
      name: dto.name ?? '',
      source: mapSource(dto.source),
      createdAt: dto.createdAt,
      serviceName: dto.serviceName ?? undefined,
      username: dto.username ?? undefined,
      website: dto.website ?? undefined,
      status: dto.status ? mapSoftwareStatus(dto.status) : undefined,
    }));
    return { hasDrafts: Boolean(res.hasDrafts), locked: request.kind === 'credential' ? false : undefined, items };
  },

  async draftConfirm(request) {
    if (request.kind === 'software') {
      const detail = await call<BackendSoftwareDetail>('software_get', { itemId: request.id });
      const confirmed = await call<BackendSoftwareDetail>('software_confirm_draft', {
        itemId: request.id,
        expectedVersion: detail.version,
      });
      return { id: confirmed.id };
    }
    throw new ApiError({ code: 'VALIDATION', message: 'use credentialDraftComplete', retryable: false });
  },

  async draftDiscard(request) {
    if (request.kind === 'software') {
      await call('software_cancel_draft', { itemId: request.id });
      return { ok: true };
    }
    await call('credential_cancel_draft', { itemId: request.id });
    return { ok: true };
  },

  async linkList(request) {
    const res = await call<{ hasLocked: boolean; links?: BackendLink[] }>('item_link_list', {
      itemId: request.itemId,
    });
    if (!res.links) {
      return { notes: [], credentials: [], credentialsLocked: true, hasLocked: Boolean(res.hasLocked), lockedCount: null };
    }
    const notes = [];
    const credentials = [];
    for (const link of res.links) {
      const otherId = link.fromItemId === request.itemId ? link.toItemId : link.fromItemId;
      if (link.relation === 'related_note') {
        try {
          const note = await call<BackendNoteDetail>('note_get', { itemId: otherId });
          notes.push({ id: note.id, title: note.title || t('notes.untitled'), updatedAt: note.updatedAt });
        } catch (error) {
          if (ApiError.from(error).code !== 'NOT_FOUND') throw normalizeError(error);
        }
      } else if (link.relation === 'related_credential') {
        try {
          const credential = await call<BackendCredentialDetail>('credential_get', { itemId: otherId });
          credentials.push({
            id: credential.itemId,
            kind: credential.credentialKind as CredentialKind,
            serviceName: credential.title,
            username: credential.username ?? '',
          });
        } catch (error) {
          const code = ApiError.from(error).code;
          if (code === 'VAULT_LOCKED') {
            return { notes, credentials: [], credentialsLocked: true, hasLocked: true, lockedCount: null };
          }
          if (code !== 'NOT_FOUND') throw normalizeError(error);
        }
      }
    }
    return {
      notes,
      credentials,
      credentialsLocked: false,
      hasLocked: credentials.length > 0 || Boolean(res.hasLocked),
      lockedCount: credentials.length,
    };
  },

  async linkAdd(request) {
    await call('item_link_add', {
      fromItemId: request.fromId,
      toItemId: request.toId,
      relation: request.relation === 'note' ? 'related_note' : 'related_credential',
    });
    return { ok: true };
  },

  async linkRemove(request) {
    const res = await call<{ links?: BackendLink[] }>('item_link_list', { itemId: request.fromId });
    const link = (res.links ?? []).find((item) => {
      const otherId = item.fromItemId === request.fromId ? item.toItemId : item.fromItemId;
      return otherId === request.toId;
    });
    if (link) await call('item_link_remove', { linkId: link.id });
    return { ok: true };
  },

  async credentialList(request) {
    const offset = request.cursor ? parseInt(request.cursor, 10) || 0 : 0;
    const limit = Math.min(200, request.limit ?? 200);
    const body: Json = { limit, offset };
    if (request.folderId) body.folderId = request.folderId;
    if (request.tagIds && request.tagIds.length > 0) body.tagId = request.tagIds[0];
    if (request.favorite !== undefined) body.favorite = request.favorite;
    // Type filter is performed by the backend before pagination. "All types" omits the field.
    // Real mode sends the selected backend CredentialKind value verbatim (1:1, no mapping).
    if (request.kind) body.kind = request.kind;
    const res = await call<{ items: BackendCredentialSummary[]; total: number; limit?: number; offset?: number }>(
      'credential_list',
      body,
    );
    const items = (res.items ?? []).map(mapCredentialSummary);
    // CredentialListResponse.total is the filtered total reported by the backend.
    const total = res.total ?? 0;
    return { items, total, nextCursor: offset + limit < total ? String(offset + limit) : null };
  },

  async credentialGet(id) {
    const dto = await call<BackendCredentialDetail>('credential_get', { itemId: id });
    return { credential: mapCredentialDetail(dto) };
  },

  async credentialCreate(request) {
    const body: Json = {
      title: request.serviceName,
      credentialKind: request.kind,
      loginUrl: request.url?.trim() || null,
      username: request.username?.trim() || null,
      email: request.bindingNote?.trim() || null,
      privateNotes: request.notes ?? '',
      folderId: request.folderId ?? null,
      tagIds: request.tagIds ?? [],
      fields: toFieldInputs(request.secrets),
    };
    if (request.favorite !== undefined) body.favorite = request.favorite;
    const dto = await call<BackendCredentialDetail>('credential_create', body);
    return { credential: mapCredentialDetail(dto) };
  },

  async credentialUpdate(request) {
    const current = await call<BackendCredentialDetail>('credential_get', { itemId: request.id });
    const body: Json = { itemId: request.id, expectedVersion: current.version ?? 1 };
    if (request.serviceName !== undefined) body.title = request.serviceName;
    if (request.kind !== undefined) body.credentialKind = request.kind;
    if (request.url !== undefined) body.loginUrl = request.url.trim() || null;
    if (request.username !== undefined) body.username = request.username.trim() || null;
    if (request.bindingNote !== undefined) body.email = request.bindingNote.trim() || null;
    if (request.notes !== undefined) body.privateNotes = request.notes;
    if (request.folderId !== undefined) body.folderId = request.folderId;
    if (request.tagIds !== undefined) body.tagIds = request.tagIds;
    if (request.favorite !== undefined) body.favorite = request.favorite;
    const upsertFields = toFieldInputs(request.secrets);
    if (upsertFields.length > 0) body.upsertFields = upsertFields;
    const dto = await call<BackendCredentialDetail>('credential_update', body);
    return { credential: mapCredentialDetail(dto) };
  },

  async credentialRevealField(request) {
    const res = await call<{ value: string }>('credential_reveal_field', {
      itemId: request.id,
      fieldKey: request.field,
    });
    return { value: res.value };
  },

  async credentialCopyField(request) {
    const res = await call<{ clearsAt: string }>('credential_copy_field', {
      itemId: request.id,
      fieldKey: request.field,
    });
    return { clearsAt: res.clearsAt };
  },

  async credentialHistory(id) {
    const res = await call<{ entries?: { at: string; fieldKeys?: string[] }[] }>('credential_history', {
      itemId: id,
    });
    return {
      history: (res.entries ?? []).map((entry) => ({ at: entry.at, fields: entry.fieldKeys ?? [] })),
    };
  },

  async credentialDraftGet(request) {
    const dto = await call<BackendCredentialDetail>('credential_get', { itemId: request.id });
    const draft: CredentialDraft = {
      id: dto.itemId,
      kind: dto.credentialKind as CredentialKind,
      serviceName: dto.title,
      username: dto.username ?? '',
      url: dto.loginUrl ?? '',
      websiteUnverified: true,
      source: { type: 'agent', agentName: null },
      createdAt: dto.createdAt,
      note: dto.privateNotes ?? '',
      tagIds: ((dto as any).tags ?? []).map((tag: BackendTag) => tag.id),
      targetFolderId: dto.folderId ?? null,
      secretFields: (dto.secretFields ?? []).map((field) => ({ field: field.field, isSet: field.isSet })),
    };
    return { draft };
  },

  async credentialDraftComplete(request) {
    const current = await call<BackendCredentialDetail>('credential_get', { itemId: request.id });
    const body: Json = {
      itemId: request.id,
      expectedVersion: current.version ?? 1,
      title: request.serviceName ?? current.title,
      // If the caller did not choose a kind, preserve the draft's original backend value.
      credentialKind: request.kind ?? (current.credentialKind as CredentialKind),
      loginUrl: request.url?.trim() || null,
      username: request.username?.trim() || null,
      email: request.bindingNote?.trim() || null,
      privateNotes: request.notes ?? '',
      folderId: request.folderId ?? null,
      tagIds: request.tagIds ?? [],
      fields: toFieldInputs(request.secrets),
    };
    if (request.favorite !== undefined) body.favorite = request.favorite;
    const dto = await call<BackendCredentialDetail>('credential_complete_draft', body);
    return { credential: mapCredentialDetail(dto) };
  },

  async passwordGenerate(request) {
    const res = await call<{ value: string }>('password_generate', {
      length: request.length,
      includeUppercase: request.sets.uppercase,
      includeLowercase: request.sets.lowercase,
      includeDigits: request.sets.digits,
      includeSymbols: request.sets.symbols,
      excludeAmbiguous: request.excludeAmbiguous,
    });
    return { value: res.value };
  },

  async searchQuery(request) {
    const offset = request.cursor ? parseInt(request.cursor, 10) || 0 : 0;
    const limit = Math.min(200, request.limit ?? 100);
    const wantsCredentials =
      !request.types || request.types.length === 0 || request.types.includes('credential');
    const filters = request.filters ?? {};
    const body: Json = { query: request.q, limit, offset };
    if (request.types && request.types.length > 0) body.types = request.types;
    if (filters.folderId) body.folderId = filters.folderId;
    if (filters.tagIds && filters.tagIds.length > 0) body.tagIds = filters.tagIds;
    if (filters.from) body.dateFrom = `${filters.from}T00:00:00.000Z`;
    if (filters.to) body.dateTo = `${filters.to}T23:59:59.999Z`;
    if (filters.favorite) body.favorite = true;
    if (filters.source) {
      body.sourceKinds =
        filters.source === 'ai' ? ['ai'] : filters.source === 'agent' ? ['mcp'] : ['user'];
    }
    const res = await call<{
      hits: Json[];
      total?: number;
      credentialsIncluded?: boolean;
    }>('search_query', body);
    const grouped: Record<string, SearchHit[]> = { note: [], software: [], credential: [] };
    for (const raw of res.hits ?? []) {
      const highlights: { field: string; start: number; end: number }[] = raw.highlights ?? [];
      const hit: SearchHit = {
        id: raw.itemId,
        type: raw.itemType,
        title: raw.title ?? '',
        titleHighlights: highlights.filter((h) => h.field === 'title').map((h) => [h.start, h.end]),
        snippet: raw.snippet ?? '',
        highlights: highlights.filter((h) => h.field === 'snippet').map((h) => [h.start, h.end]),
        updatedAt: raw.updatedAt ?? '',
        folderName: '',
        tags: ((raw.tags ?? []) as BackendTag[]).map((tag) => tag.name),
      };
      if (grouped[hit.type]) grouped[hit.type].push(hit);
    }
    const groups: SearchGroup[] = [];
    for (const type of ['note', 'software', 'credential'] as const) {
      if (grouped[type].length > 0) groups.push({ type, hits: grouped[type] });
    }
    const total = res.total ?? groups.reduce((sum, group) => sum + group.hits.length, 0);
    return {
      groups,
      // credentialsIncluded is false when the vault is locked OR when credential type was not requested.
      vaultSkipped: wantsCredentials && !res.credentialsIncluded,
      total,
      nextCursor: offset + limit < total ? String(offset + limit) : null,
    };
  },

  async trashList() {
    const res = await call<{ items: Json[] }>('trash_list', { limit: 200, offset: 0 });
    let vaultLocked = false;
    if ((res.items ?? []).some((item) => item.itemType === 'credential')) {
      try {
        const vault = await invokeRaw<BackendVaultStatus>('vault_status');
        vaultLocked = vault.vaultState !== 'unlocked';
      } catch {
        vaultLocked = true;
      }
    }
    return { items: (res.items ?? []).map((item) => mapTrashItem(item, vaultLocked)) };
  },

  async trashRestore(request) {
    const body: Json = { itemIds: [request.id] };
    if (request.folderId !== undefined) body.folderChoices = { [request.id]: request.folderId };
    const res = await call<{ restoredIds?: string[]; pendingFolderChoiceIds?: string[]; failed?: { itemId: string; code: string }[] }>(
      'trash_restore',
      body,
    );
    if ((res.pendingFolderChoiceIds ?? []).includes(request.id)) {
      throw new ApiError({ code: 'FOLDER_MISSING', message: errorMessage({ code: 'errors.FOLDER_MISSING' }), retryable: false });
    }
    const failure = (res.failed ?? []).find((item) => item.itemId === request.id);
    if (failure) throw normalizeError({ code: failure.code, message: failure.code, retryable: false });
    return { ok: true };
  },

  async trashPurge(request) {
    await call('trash_purge', { itemIds: [request.id], confirm: true });
    return { ok: true };
  },

  async trashEmpty() {
    await call('trash_empty', { confirm: true });
    return { ok: true };
  },

  async captureDraftGet() {
    const res = await call<{ draft: { content: Json; savedAt?: string } | null }>('capture_draft_get');
    if (!res.draft) return { draft: null };
    const content = res.draft.content ?? {};
    const kind = content.type === 'software' ? 'software' : 'note';
    const draft: CaptureDraft = {
      kind,
      title: kind === 'note' ? content.title ?? '' : '',
      bodyMd: kind === 'note' ? content.body ?? '' : '',
      folderId: content.folderId ?? null,
      tagIds: content.tagIds ?? [],
      softwareName: kind === 'software' ? content.title ?? '' : '',
      website: content.website ?? '',
      purpose: kind === 'software' ? content.body ?? '' : '',
      status: 'want',
      savedAt: res.draft.savedAt,
    };
    return { draft };
  },

  async captureDraftSave(request) {
    const draft = request.draft;
    const content: Json = {
      type: draft.kind,
      title: draft.kind === 'software' ? draft.softwareName : draft.title,
      body: draft.kind === 'software' ? draft.purpose : draft.bodyMd,
      folderId: draft.folderId,
      tagIds: draft.tagIds,
    };
    if (draft.kind === 'software' && draft.website.trim()) content.website = draft.website.trim();
    await call('capture_draft_save', content);
    return { ok: true };
  },

  async captureDraftClear() {
    await call('capture_draft_clear');
    return { ok: true };
  },

  async aiSettingsGet() {
    const config = await call<BackendAiConfig>('ai_config_get');
    return mapAiSettings(config);
  },

  async aiSettingsSet(request) {
    const needsCurrent =
      request.provider === undefined || request.baseUrl === undefined || request.model === undefined;
    const current = needsCurrent ? await call<BackendAiConfig>('ai_config_get') : null;
    const provider = (request.provider ?? current?.providerName ?? '').trim();
    const baseUrl = (request.baseUrl ?? current?.baseUrl ?? '').trim();
    const model = (request.model ?? current?.model ?? '').trim();
    const body: Json = {
      providerName: provider,
      baseUrl,
      model,
    };
    // Backend rejects apiKey + clearApiKey together; an entered key wins over the disable toggle.
    if (request.apiKey) body.apiKey = request.apiKey;
    else if (request.clearApiKey) body.clearApiKey = true;
    else if (request.enabled === false) body.clearApiKey = true;
    const config = await call<BackendAiConfig>('ai_config_set', body);
    return mapAiSettings(config);
  },

  async aiProviderList() {
    const res = await call<{ providers: AiProviderConfig[]; activeProviderId: string | null }>('ai_provider_list');
    return {
      providers: res.providers ?? [],
      activeProviderId: res.activeProviderId ?? null,
    };
  },

  async aiProviderUpsert(request) {
    const body: Json = {
      providerName: request.providerName.trim(),
      baseUrl: request.baseUrl.trim(),
      model: request.model.trim(),
    };
    if (request.id) body.id = request.id;
    if (request.preset) body.preset = request.preset;
    if (request.models && request.models.length > 0) body.models = request.models;
    if (request.apiKey) body.apiKey = request.apiKey;
    else if (request.clearApiKey) body.clearApiKey = true;
    if (request.setActive !== undefined) body.setActive = request.setActive;
    const res = await call<{ provider: AiProviderConfig; activeProviderId: string | null }>('ai_provider_upsert', body);
    return {
      provider: res.provider,
      activeProviderId: res.activeProviderId ?? null,
    };
  },

  async aiProviderDelete(request) {
    const res = await call<{ ok: boolean; activeProviderId: string | null }>('ai_provider_delete', { id: request.id });
    return { ok: true as const, activeProviderId: res.activeProviderId ?? null };
  },

  async aiProviderActivate(request) {
    const body: Json = { id: request.id };
    if (request.model) body.model = request.model.trim();
    const res = await call<{ provider: AiProviderConfig; activeProviderId: string | null }>('ai_provider_activate', body);
    return {
      provider: res.provider,
      activeProviderId: res.activeProviderId ?? null,
    };
  },

  async aiModelsFetch(request) {
    if (!onlineNow()) throw aiOffline();
    const body: Json = { baseUrl: request.baseUrl.trim() };
    if (request.providerId) body.providerId = request.providerId;
    if (request.apiKey) body.apiKey = request.apiKey;
    const res = await call<{ models: string[]; normalizedBaseUrl: string }>('ai_models_fetch', body);
    return {
      models: res.models ?? [],
      normalizedBaseUrl: res.normalizedBaseUrl ?? request.baseUrl.trim(),
    };
  },

  async aiTest(request) {
    if (!onlineNow()) throw aiOffline();
    const body: Json = request?.providerId ? { providerId: request.providerId } : {};
    const res = await call<{ ok: boolean; latencyMs?: number; message?: string; errorCode?: string | null }>('ai_test', body);
    const errorCode = res.errorCode ?? null;
    return {
      ok: Boolean(res.ok),
      message:
        res.message ||
        (errorCode ? errorMessage({ code: errorCode, message: errorCode, retryable: false }) : ''),
      errorCode,
      latencyMs: typeof res.latencyMs === 'number' ? res.latencyMs : undefined,
    };
  },

  async aiChat(request) {
    if (!onlineNow()) throw aiOffline();
    const res = await call<{ content: string; providerName: string; model: string }>('ai_chat', {
      messages: request.messages,
      attachedNote: request.attachedNote ?? undefined,
      mode: request.mode ?? 'chat',
    });
    const parsed = parseAiChatOutput(res.content ?? '');
    return {
      reply: parsed.reply,
      actions: parsed.actions,
      provider: res.providerName ?? '',
      model: res.model ?? '',
    };
  },

  async aiPrepare(request) {
    if (!onlineNow()) throw aiOffline();
    const purpose = toBackendPurpose(request.feature);
    const selectedFields = request.fields.map((field) => ({
      source: field === 'title' ? 'noteTitle' : 'noteBody',
      label: field === 'title' ? t('aiPreview.field.title') : t('aiPreview.field.body'),
    }));
    // `AI_PRIVATE_CONSENT_REQUIRED` is surfaced to the UI as-is: never auto-retry with
    // allowPrivate=true before the user explicitly consents.
    // `AI_SECRET_FORBIDDEN` is normalized to AI_BLOCKED_SECRET by `call`.
    const preview = await call<BackendAiPreview>('ai_preview_create', {
      purpose,
      itemId: request.itemId,
      selectedFields,
      allowPrivate: request.allowPrivate,
    });
    prepareFeatures.set(preview.previewId, {
      feature: request.feature,
      provider: preview.providerName,
      model: preview.model,
      itemId: request.itemId,
    });
    const messages: AiMessage[] = (preview.messages ?? []).map((message) => ({
      role: message.role === 'system' ? 'system' : 'user',
      content: message.content ?? '',
    }));
    return {
      prepareId: preview.previewId,
      provider: preview.providerName,
      model: preview.model,
      messages,
      totalChars: preview.totalChars ?? messages.reduce((sum, message) => sum + message.content.length, 0),
      warnings: preview.warnings ?? [],
      fieldNames: preview.fieldNames ?? [],
    };
  },

  async aiSend(request) {
    if (!onlineNow()) throw aiOffline();
    const meta = prepareFeatures.get(request.prepareId);
    const suggestion = await call<BackendAiSuggestion>('ai_send_confirmed', { previewId: request.prepareId });
    prepareFeatures.delete(request.prepareId);
    const feature = meta?.feature ?? fromBackendPurpose(suggestion.purpose);
    const parsed = await parseAiContent(feature, suggestion.content ?? '');
    const result: AiResult = {
      id: suggestion.suggestionId,
      feature,
      provider: suggestion.providerName ?? meta?.provider ?? '',
      model: suggestion.model ?? meta?.model ?? '',
      createdAt: suggestion.generatedAt ?? new Date().toISOString(),
      summary: parsed.summary,
      titles: parsed.titles,
      tags: parsed.tags,
      todos: parsed.todos,
    };
    return { result };
  },

  async aiCancel(request) {
    await call('ai_preview_cancel', { previewId: request.prepareId });
    prepareFeatures.delete(request.prepareId);
    return { ok: true };
  },

  async aiApplySuggestion(request: AiApplySuggestionRequest): Promise<AiApplySuggestionResult> {
    const body: Json = { suggestionId: request.suggestionId };
    if (request.itemId !== undefined) body.itemId = request.itemId;
    if (request.baseVersion !== undefined) body.baseVersion = request.baseVersion;
    if (request.title !== undefined) body.title = request.title;
    if (request.appendSummary !== undefined) body.appendSummary = request.appendSummary;
    if (request.appendTodos !== undefined && request.appendTodos.length > 0) body.appendTodos = request.appendTodos;
    if (request.addTags !== undefined && request.addTags.length > 0) body.addTags = request.addTags;
    const res = await call<{
      itemId: string;
      itemType: 'note' | 'software';
      appliedFields?: string[];
      note?: BackendNoteDetail | null;
    }>('ai_apply_suggestion', body);
    return {
      itemId: res.itemId,
      itemType: res.itemType,
      appliedFields: res.appliedFields ?? [],
      note: res.note ? mapNoteDetail(res.note) : null,
    };
  },

  async aiLogList() {
    const res = await call<{ entries: Json[] }>('ai_log_list', { limit: 100, offset: 0 });
    return {
      logs: (res.entries ?? []).map((entry) => ({
        id: String(entry.id),
        at: entry.at,
        provider: entry.provider ?? '',
        feature: mapAiLogFeature(entry.purpose),
        fields: (entry.fieldNames ?? []) as string[],
        outcome: mapAiLogOutcome(entry.resultClass),
      })),
    };
  },

  async aiLogClear() {
    await call('ai_log_clear');
    return { ok: true };
  },

  async taskList(request) {
    const all = readStoredTasks();
    const status = request?.status ?? 'all';
    const items = status === 'all' ? all : all.filter((item) => item.status === status);
    return { items };
  },

  async taskCreate(request) {
    const title = request.title.trim();
    if (!title) throw new ApiError({ code: 'VALIDATION', message: '待办标题不能为空', retryable: false });
    const now = new Date().toISOString();
    const task: TaskItem = {
      id: `task-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      title,
      notes: request.notes?.trim() || undefined,
      status: 'todo',
      priority: request.priority ?? 'medium',
      dueAt: request.dueAt ?? null,
      remindAt: request.remindAt ?? null,
      repeat: request.repeat ?? 'none',
      source: request.source ?? { type: 'manual' },
      linkedItemId: request.linkedItemId ?? null,
      linkedItemType: request.linkedItemType ?? null,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
    };
    const all = readStoredTasks();
    writeStoredTasks([task, ...all]);
    return { task };
  },

  async taskUpdate(request) {
    const all = readStoredTasks();
    const idx = all.findIndex((item) => item.id === request.id);
    if (idx < 0) throw new ApiError({ code: 'NOT_FOUND', message: '未找到该待办', retryable: false });
    const current = all[idx];
    const now = new Date().toISOString();
    const nextStatus = request.status ?? current.status;
    const updated: TaskItem = {
      ...current,
      title: request.title !== undefined ? request.title.trim() || current.title : current.title,
      notes: request.notes !== undefined ? request.notes : current.notes,
      status: nextStatus,
      priority: request.priority ?? current.priority,
      dueAt: request.dueAt !== undefined ? request.dueAt : current.dueAt,
      remindAt: request.remindAt !== undefined ? request.remindAt : current.remindAt,
      repeat: request.repeat ?? current.repeat,
      updatedAt: now,
      completedAt:
        nextStatus === 'done'
          ? current.completedAt ?? now
          : request.status === 'todo'
            ? null
            : current.completedAt,
    };
    all[idx] = updated;
    writeStoredTasks(all);
    return { task: updated };
  },

  async taskDelete(request) {
    const all = readStoredTasks();
    writeStoredTasks(all.filter((item) => item.id !== request.id));
    return { ok: true };
  },

  async agentList() {
    const res = await call<{ connections: BackendMcpConnection[] }>('mcp_connection_list');
    const names = await fetchFolderNameMap();
    return { agents: (res.connections ?? []).map((connection) => mapAgent(connection, names)) };
  },

  async agentCreate(request) {
    const expiresAt =
      request.expiresInDays === null ? null : new Date(Date.now() + request.expiresInDays * 86_400_000).toISOString();
    // Gather everything that cannot be retried after the one-time token is issued, before creating.
    const [allowPrivate, names, connectionList] = await Promise.all([
      foldersArePrivate(request.folderIds),
      fetchFolderNameMap(),
      call<{ bridge: BackendMcpBridge }>('mcp_connection_list'),
    ]);
    const bridge = connectionList.bridge;
    const res = await call<{ connection: BackendMcpConnection; token: string }>('mcp_connection_create', {
      name: request.name,
      scopes: request.tools,
      folderIds: request.folderIds,
      allowPrivate,
      expiresAt,
    });
    const configSnippet = JSON.stringify(
      {
        mcpServers: {
          'personal-workspace': {
            command: bridge.executablePath,
            args: [bridge.subcommand],
            env: { [bridge.tokenEnvVar]: res.token },
          },
        },
      },
      null,
      2,
    );
    return { agent: mapAgent(res.connection, names), token: res.token, configSnippet };
  },

  async agentUpdate(request) {
    const names = await fetchFolderNameMap();
    const body: Json = { id: request.id };
    if (request.tools !== undefined) body.scopes = request.tools;
    if (request.folderIds !== undefined) {
      body.folderIds = request.folderIds;
      body.allowPrivate = await foldersArePrivate(request.folderIds);
    }
    if (request.expiresInDays !== undefined) {
      body.expiresAt = request.expiresInDays === null ? null : new Date(Date.now() + request.expiresInDays * 86_400_000).toISOString();
    }
    const connection = await call<BackendMcpConnection>('mcp_connection_update', body);
    return { agent: mapAgent(connection, names) };
  },

  async agentRevoke(request) {
    const names = await fetchFolderNameMap();
    const connection = await call<BackendMcpConnection>('mcp_connection_revoke', { id: request.id });
    return { agent: mapAgent(connection, names) };
  },

  async agentCalls(request) {
    const res = await call<{ entries: Json[] }>('mcp_audit_list', { connectionId: request.id, limit: 50, offset: 0 });
    return {
      calls: (res.entries ?? []).map((entry) => ({
        at: entry.at,
        tool: entry.tool as AgentTool,
        resultClass: mapAgentCallResult(entry.resultClass),
      })),
    };
  },

  async backupStatus() {
    const raw = await call<BackendBackupStatus>('backup_status');
    const state: BackupStatus['state'] =
      raw.state === 'running'
        ? 'running'
        : raw.state === 'succeeded' || raw.state === 'success'
          ? 'success'
          : raw.state === 'failed' || raw.state === 'needs_unlock'
            ? 'failed'
            : 'idle';
    const errorCode = raw.lastErrorCode ?? (raw.state === 'needs_unlock' ? 'VAULT_LOCKED' : null);
    return {
      state,
      lastSuccessAt: raw.lastSuccessAt,
      fileSizeBytes: raw.lastBackupSizeBytes ?? 0,
      location: raw.backupDir ?? '',
      error: errorCode ? errorMessage({ code: errorCode, message: errorCode, retryable: false }) : null,
    };
  },

  async backupNow() {
    const res = await call<BackendBackupCreateResponse>('backup_create');
    const record: BackupRecord = {
      id: res.backupId,
      createdAt: res.createdAt,
      kind: res.kind,
      fileName: res.fileName,
      filePath: res.filePath,
      sizeBytes: res.sizeBytes,
      sha256: res.sha256,
      verified: res.verified,
      // backup_create has no schemaVersion in the contract; do not fabricate one.
    };
    return record;
  },

  async backupList() {
    const res = await call<{ backups: BackendBackupRecord[] }>('backup_list', { limit: 200, offset: 0 });
    return {
      backups: (res.backups ?? []).map((backup) => ({
        id: backup.id,
        createdAt: backup.createdAt,
        kind: backup.kind,
        fileName: backup.fileName,
        sizeBytes: backup.sizeBytes,
        sha256: backup.sha256,
        verified: backup.status === 'succeeded',
        verificationMessage: backup.verificationResult ?? backup.errorCode ?? undefined,
        schemaVersion: backup.schemaVersion,
      })),
    };
  },

  async backupDelete(_request) {
    // The P0 backend contract has no single-backup delete command (noted for P1).
    throw unsupported();
  },

  async backupSetDir(request) {
    await call('backup_settings_update', { backupDir: request.dir });
    return { ok: true };
  },

  async backupDrill(request) {
    const backupPath = await resolveBackupPath(request.backupId);
    const preview = await call<{
      previewId: string;
      counts?: {
        notes?: number;
        software?: number;
        credentials?: number;
        attachments?: number;
        versions?: number;
        tags?: number;
        folders?: number;
      };
      attachmentsVerified?: boolean;
      vaultPresent?: boolean;
      totalBytes?: number;
      warnings?: string[];
    }>('backup_restore_preview', { backupPath, masterPassword: request.masterPassword });
    try {
      await call('backup_restore_cancel', { previewId: preview.previewId });
    } catch {
      // best-effort cleanup of the isolated drill directory
    }
    const counts = preview.counts ?? {};
    return {
      ok: true,
      counts: {
        notes: counts.notes ?? 0,
        software: counts.software ?? 0,
        credentials: counts.credentials ?? 0,
        attachments: counts.attachments ?? 0,
        versions: counts.versions ?? 0,
        tags: counts.tags ?? 0,
        folders: counts.folders ?? 0,
      },
      attachmentsVerified: preview.attachmentsVerified !== false,
      vaultPresent: Boolean(preview.vaultPresent),
      totalBytes: preview.totalBytes ?? 0,
      warnings: preview.warnings ?? [],
    };
  },

  async backupRestore(request) {
    const backupPath = await resolveBackupPath(request.backupId);
    const preview = await call<{ previewId: string }>('backup_restore_preview', {
      backupPath,
      masterPassword: request.masterPassword,
    });
    try {
      const res = await call<{ restored?: boolean }>('backup_restore_finalize', { previewId: preview.previewId });
      return { ok: res.restored !== false };
    } catch (error) {
      try {
        await call('backup_restore_cancel', { previewId: preview.previewId });
      } catch {
        // ignore cleanup failure
      }
      throw normalizeError(error);
    }
  },

  async exportPreview(request) {
    const plan = await createExportPlan(request);
    const items = plan.items ?? [];
    return {
      planId: plan.planId,
      expiresAt: plan.expiresAt ?? '',
      itemsCount: items.length,
      attachmentsCount: plan.totalAttachments ?? items.reduce((sum, item) => sum + (item.attachmentCount ?? 0), 0),
      totalBytes: plan.totalBytes ?? 0,
      excludedPrivateCount: plan.excludedPrivateCount ?? 0,
    };
  },

  async exportRun(request) {
    if (!request.targetDir.trim()) {
      throw new ApiError({ code: 'VALIDATION', message: errorMessage({ code: 'errors.INVALID_PATH' }), retryable: false });
    }
    if (!request.planId.trim()) throw validationError();
    const res = await call<{ targetDir?: string; writtenFiles?: number; writtenAttachments?: number; manifestPath?: string }>(
      'export_run',
      { planId: request.planId, targetDir: request.targetDir },
    );
    return {
      path: res.targetDir ?? request.targetDir,
      itemsCount: res.writtenFiles ?? 0,
      attachmentsCount: res.writtenAttachments ?? 0,
    };
  },

  async settingsGet() {
    return buildAppSettings();
  },

  async settingsSet(request) {
    const patch = request.patch;
    const prefs = readUiPrefs();
    let uiChanged = false;
    if (patch.theme !== undefined) {
      prefs.theme = patch.theme;
      uiChanged = true;
    }
    if (patch.language !== undefined) {
      prefs.language = patch.language;
      uiChanged = true;
    }
    if (patch.launchAtStartup !== undefined) {
      prefs.launchAtStartup = patch.launchAtStartup;
      uiChanged = true;
    }
    if (patch.minimizeToTrayOnClose !== undefined) {
      prefs.minimizeToTrayOnClose = patch.minimizeToTrayOnClose;
      uiChanged = true;
    }
    if (patch.copyClearNoticeEnabled !== undefined) {
      prefs.copyClearNoticeEnabled = patch.copyClearNoticeEnabled;
      uiChanged = true;
    }
    if (uiChanged) writeUiPrefs(prefs);
    if (patch.captureShortcut !== undefined) {
      const res = await call<{ accelerator: string; registered: boolean; errorCode: string | null }>('shortcut_update', {
        accelerator: patch.captureShortcut,
      });
      if (res.errorCode === 'SHORTCUT_CONFLICT' || res.registered === false) {
        throw new ApiError({ code: 'SHORTCUT_CONFLICT', message: errorMessage({ code: 'errors.SHORTCUT_CONFLICT' }), retryable: false });
      }
    }
    const backendPatch: Json = {};
    if (patch.autoLockMinutes !== undefined) backendPatch.autoLockMinutes = patch.autoLockMinutes;
    if (patch.backupDir !== undefined) backendPatch.backupDir = patch.backupDir || null;
    if (patch.auditRetentionDays !== undefined) {
      backendPatch.mcpAuditRetentionDays = Math.min(30, Math.max(1, patch.auditRetentionDays));
    }
    if (Object.keys(backendPatch).length > 0) await call('settings_update', backendPatch);
    return buildAppSettings();
  },

  async auditLogClear() {
    await call('mcp_audit_clear');
    return { ok: true };
  },

  async openExternal(request) {
    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      throw externalUrlBlocked();
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw externalUrlBlocked();
    try {
      await openUrl(url.toString());
      return { ok: true };
    } catch (raw) {
      throw pluginFailure(raw);
    }
  },

  async openFolder(request) {
    if (!request.path || !request.path.trim()) throw validationError();
    try {
      // Opening a directory directly needs a backend-granted capability; until then only
      // reveal (locate) the item in the system file manager.
      await revealItemInDir(request.path);
      return { ok: true };
    } catch (raw) {
      throw pluginFailure(raw);
    }
  },

  async pickFile() {
    try {
      const selected = await openDialog({ multiple: false, directory: false });
      const path = Array.isArray(selected) ? selected[0] : selected;
      if (!path) return null;
      return { path, name: path.split(/[\\/]/).pop() ?? 'file', size: 0 };
    } catch (raw) {
      // The plugin is unavailable or denied (not a user cancel): surface it as an ApiError.
      throw pluginFailure(raw);
    }
  },

  async pickDir() {
    try {
      const selected = await openDialog({ multiple: false, directory: true });
      const path = Array.isArray(selected) ? selected[0] : selected;
      return path ? { path } : null;
    } catch (raw) {
      throw pluginFailure(raw);
    }
  },
};

async function resolveBackupPath(backupId: string): Promise<string> {
  const [list, status] = await Promise.all([
    call<{ backups: BackendBackupRecord[] }>('backup_list', { limit: 200, offset: 0 }),
    call<BackendBackupStatus>('backup_status'),
  ]);
  const record = (list.backups ?? []).find((backup) => backup.id === backupId);
  if (!record) {
    throw new ApiError({ code: 'NOT_FOUND', message: errorMessage({ code: 'errors.NOT_FOUND' }), retryable: false });
  }
  const dir = (status.backupDir ?? '').replace(/[\\/]+$/, '');
  const sep = dir.includes('/') && !dir.includes('\\') ? '/' : '\\';
  return `${dir}${sep}${record.fileName}`;
}
