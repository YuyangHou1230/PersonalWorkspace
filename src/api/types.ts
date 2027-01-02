// Shared DTO types for the IPC adapter layer.
// All request/response fields are camelCase; command names are snake_case (see tauriClient).

export type SensitivityLevel = 'normal' | 'private' | 'secret';
export type ItemType = 'note' | 'software' | 'credential';
export type FolderModule = 'note' | 'software' | 'credential';
export type SourceType = 'manual' | 'clipboard' | 'capture' | 'ai' | 'agent';

export interface Source {
  type: SourceType;
  agentName?: string | null;
}

export type SortOption = 'updated' | 'created' | 'title';

export type SoftwareStatus = 'want' | 'using' | 'deprecated';
export type SoftwareType = 'desktop' | 'web' | 'extension' | 'ai';
export type Platform = 'windows' | 'macos' | 'linux' | 'android' | 'ios' | 'web';

/** Backend credential kinds (real Tauri mode, 1:1 with the contract). */
export type BackendCredentialKind = 'login' | 'api_key' | 'server' | 'license' | 'secure_note' | 'other';
/** UI-only mock kinds kept for browser walkthroughs. */
export type MockCredentialKind = 'website' | 'app' | 'wifi' | 'api' | 'server' | 'license' | 'secure_note';
/**
 * Credential kind value. Real mode uses only BackendCredentialKind; mock mode keeps the
 * 7 UI kinds. Unknown/legacy values returned by the backend are preserved verbatim.
 */
export type CredentialKind = BackendCredentialKind | MockCredentialKind | (string & {});

export type AiFeature = 'summary' | 'title' | 'tags' | 'todos';
export type AiField = 'title' | 'body';
export type ThemeMode = 'system' | 'light' | 'dark';
export type AppLanguage = 'zh-CN' | 'en-US';

export type AgentTool =
  | 'search_items'
  | 'note_create'
  | 'note_append'
  | 'software_create'
  | 'credential_create_draft';
export type AgentStatus = 'active' | 'expired' | 'revoked';
export type AgentCallResult = 'success' | 'no_permission' | 'need_unlock' | 'invalid_input';

export interface ApiErrorPayload {
  code: string;
  message: string;
  retryable: boolean;
}

// ---------------------------------------------------------------------------
// App / workspace / vault
// ---------------------------------------------------------------------------

export interface AppStatus {
  workspaceExists: boolean;
  online: boolean;
  schemaVersion: number;
  appVersion: string;
}

export interface WorkspaceCreateRequest {
  masterPassword: string;
  backupDir?: string;
}

export interface VaultStatus {
  locked: boolean;
  autoLockAt?: string | null;
  retryAfterMs?: number;
}

export interface VaultUnlockRequest {
  masterPassword: string;
}

export interface VaultTouchResult {
  locked: boolean;
  autoLockAt?: string | null;
}

export interface VaultChangePasswordRequest {
  oldPassword: string;
  newPassword: string;
}

export interface VaultChangePasswordResult {
  backupId: string;
}

// ---------------------------------------------------------------------------
// Folders / tags
// ---------------------------------------------------------------------------

export interface FolderNode {
  id: string;
  module: FolderModule;
  parentId: string | null;
  name: string;
  sensitivity: SensitivityLevel | null;
  effectiveSensitivity: SensitivityLevel;
  children: FolderNode[];
}

export interface FolderListRequest {
  module: FolderModule;
}

export interface FolderListResult {
  folders: FolderNode[];
}

export interface FolderCreateRequest {
  module: FolderModule;
  parentId?: string | null;
  name: string;
  sensitivity?: SensitivityLevel | null;
}

export interface FolderUpdateRequest {
  id: string;
  name?: string;
  sensitivity?: SensitivityLevel | null;
}

export interface FolderDeleteResult {
  ok: boolean;
  trashedCount: number;
}

export interface Tag {
  id: string;
  name: string;
  count: number;
}

export interface TagListResult {
  tags: Tag[];
}

export interface TagEnsureRequest {
  names: string[];
}

export interface TagEnsureResult {
  tags: Tag[];
}

// ---------------------------------------------------------------------------
// Items (notes / software summaries)
// ---------------------------------------------------------------------------

export interface ItemSummary {
  id: string;
  type: ItemType;
  title: string;
  snippet: string;
  folderId: string | null;
  folderName: string;
  tagIds: string[];
  tagNames: string[];
  sensitivity: SensitivityLevel;
  effectiveSensitivity: SensitivityLevel;
  sensitivityOwn?: boolean;
  source: Source;
  favorite: boolean;
  pinned: boolean;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string | null;
  // software extras
  softwareType?: SoftwareType;
  softwareStatus?: SoftwareStatus;
  platforms?: Platform[];
  rating?: number;
  category?: string;
  website?: string;
  // credential extras
  credentialKind?: CredentialKind;
  username?: string;
  url?: string;
  // AI marks
  aiEditedAt?: string | null;
  aiFeature?: AiFeature | null;
  // draft
  isDraft?: boolean;
}

export interface ItemListRequest {
  type: 'note' | 'software';
  folderId?: string | null;
  tagIds?: string[];
  source?: SourceType;
  favorite?: boolean;
  archived?: boolean;
  sort?: SortOption;
  cursor?: string | null;
  limit?: number;
}

export interface ItemListResult {
  items: ItemSummary[];
  nextCursor?: string | null;
}

export interface ItemFlagsRequest {
  id: string;
  favorite?: boolean;
  pinned?: boolean;
  archived?: boolean;
}

export interface ItemMoveRequest {
  id: string;
  folderId: string | null;
}

export interface ItemSensitivityRequest {
  id: string;
  sensitivity: SensitivityLevel;
}

export interface ItemTrashRequest {
  id: string;
}

export interface OkResult {
  ok: boolean;
}

// ---------------------------------------------------------------------------
// Notes
// ---------------------------------------------------------------------------

export interface Attachment {
  id: string;
  itemId?: string;
  name: string;
  size: number;
  contentType?: string;
  createdAt: string;
}

export interface NoteDetail {
  id: string;
  title: string;
  bodyMd: string;
  folderId: string | null;
  folderName?: string;
  tagIds: string[];
  tagNames: string[];
  sensitivity: SensitivityLevel;
  effectiveSensitivity: SensitivityLevel;
  sensitivityOwn?: boolean;
  source: Source;
  favorite: boolean;
  pinned: boolean;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
  version: number;
  attachments: Attachment[];
  aiEditedAt?: string | null;
  aiFeature?: AiFeature | null;
}

export interface NoteGetResult {
  note: NoteDetail;
  version: number;
}

export interface NoteCreateRequest {
  title?: string;
  bodyMd?: string;
  folderId?: string | null;
  tagIds?: string[];
  sensitivity?: SensitivityLevel;
  source?: Source;
}

export interface NoteUpdateRequest {
  id: string;
  title?: string;
  bodyMd?: string;
  folderId?: string | null;
  tagIds?: string[];
  sensitivity?: SensitivityLevel;
  version: number;
  aiFeature?: AiFeature;
}

export type VersionSource = 'manual' | 'autosave' | 'ai' | 'agent';

export interface NoteVersionSummary {
  id: string;
  version: number;
  at: string;
  source: VersionSource;
}

export interface NoteVersionListResult {
  versions: NoteVersionSummary[];
}

export interface NoteVersionDetail {
  id: string;
  version: number;
  title: string;
  bodyMd: string;
  at: string;
  source: VersionSource;
}

export interface NoteVersionGetRequest {
  id: string;
  versionId: string;
}

export interface NoteVersionRestoreRequest {
  id: string;
  versionId: string;
}

export interface AttachmentAddRequest {
  itemId: string;
  path?: string;
  name?: string;
  size?: number;
  contentType?: string;
  /** Optional browser File object used in HTTP/Web mode for direct binary upload. */
  file?: File;
}

export interface AttachmentRemoveRequest {
  itemId: string;
  attachmentId: string;
}

export interface AttachmentOpenRequest {
  itemId: string;
  attachmentId: string;
}

export interface NoteExportMarkdownResult {
  path: string;
}

// ---------------------------------------------------------------------------
// Software
// ---------------------------------------------------------------------------

export interface SoftwareDetail {
  id: string;
  name: string;
  softwareType: SoftwareType | '';
  website: string;
  downloadUrl: string;
  platforms: Platform[];
  category: string;
  tagIds: string[];
  tagNames: string[];
  purpose: string;
  pros: string;
  cons: string;
  rating: number;
  status: SoftwareStatus;
  notes: string;
  folderId: string | null;
  folderName?: string;
  sensitivity: SensitivityLevel;
  effectiveSensitivity: SensitivityLevel;
  sensitivityOwn?: boolean;
  source: Source;
  favorite: boolean;
  pinned: boolean;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
  version: number;
  isDraft?: boolean;
  draftNote?: string | null;
  aiEditedAt?: string | null;
  aiFeature?: AiFeature | null;
}

export interface SoftwareGetResult {
  software: SoftwareDetail;
}

export interface SoftwareCreateRequest {
  name: string;
  softwareType?: SoftwareType | '';
  website?: string;
  downloadUrl?: string;
  platforms?: Platform[];
  category?: string;
  tagIds?: string[];
  purpose?: string;
  pros?: string;
  cons?: string;
  rating?: number;
  status?: SoftwareStatus;
  notes?: string;
  folderId?: string | null;
  sensitivity?: SensitivityLevel;
  source?: Source;
}

export interface SoftwareUpdateRequest {
  id: string;
  name?: string;
  softwareType?: SoftwareType | '';
  website?: string;
  downloadUrl?: string;
  platforms?: Platform[];
  category?: string;
  tagIds?: string[];
  purpose?: string;
  pros?: string;
  cons?: string;
  rating?: number;
  status?: SoftwareStatus;
  notes?: string;
  folderId?: string | null;
  sensitivity?: SensitivityLevel;
  version?: number;
}

export interface SoftwareCheckDuplicateRequest {
  name?: string;
  website?: string;
  excludeId?: string;
}

export interface SoftwareDuplicate {
  id: string;
  name: string;
  status: SoftwareStatus;
  matchedBy: 'name' | 'website';
  isDraft?: boolean;
}

export interface SoftwareCheckDuplicateResult {
  duplicates: SoftwareDuplicate[];
}

// ---------------------------------------------------------------------------
// Drafts (agent-created)
// ---------------------------------------------------------------------------

export type DraftKind = 'software' | 'credential';

export interface DraftSummary {
  id: string;
  kind: DraftKind;
  name: string;
  source: Source;
  createdAt: string;
  // credential-only non-secret metadata (only returned when unlocked)
  serviceName?: string;
  username?: string;
  website?: string;
  status?: SoftwareStatus;
}

export interface DraftListRequest {
  kind: DraftKind;
}

export interface DraftListResult {
  hasDrafts: boolean;
  locked?: boolean;
  items?: DraftSummary[];
}

export interface DraftConfirmRequest {
  kind: DraftKind;
  id: string;
}

export interface DraftDiscardRequest {
  kind: DraftKind;
  id: string;
}

export interface DraftConfirmResult {
  id: string;
}

// ---------------------------------------------------------------------------
// Links (software <-> notes/credentials)
// ---------------------------------------------------------------------------

export interface LinkedNote {
  id: string;
  title: string;
  updatedAt: string;
}

export interface LinkedCredential {
  id: string;
  kind: CredentialKind;
  serviceName: string;
  username: string;
}

export interface LinkListRequest {
  itemId: string;
}

export interface LinkListResult {
  notes: LinkedNote[];
  credentials: LinkedCredential[];
  credentialsLocked: boolean;
  hasLocked: boolean;
  lockedCount: number | null;
}

export interface LinkAddRequest {
  fromId: string;
  toId: string;
  relation: 'note' | 'credential';
}

export interface LinkRemoveRequest {
  fromId: string;
  toId: string;
}

// ---------------------------------------------------------------------------
// Credentials (vault)
// ---------------------------------------------------------------------------

export interface SecretFieldMeta {
  field: string;
  isSet: boolean;
}

export interface CustomFieldInput {
  key: string;
  secret: boolean;
  value?: string;
}

export interface CustomFieldMeta {
  key: string;
  secret: boolean;
  value?: string;
}

export interface CredentialSummary {
  id: string;
  kind: CredentialKind;
  serviceName: string;
  username: string;
  url: string;
  tagIds: string[];
  tagNames: string[];
  folderId: string | null;
  folderName: string;
  favorite: boolean;
  createdAt: string;
  updatedAt: string;
  source: Source;
}

export interface CredentialDetail extends CredentialSummary {
  bindingNote: string;
  notes: string;
  keyName: string;
  host: string;
  port: string;
  version: string;
  expiresAt: string;
  encryption: string;
  customFields: CustomFieldMeta[];
  secretFields: SecretFieldMeta[];
  softwareId?: string | null;
}

export interface CredentialListRequest {
  folderId?: string | null;
  kind?: CredentialKind;
  favorite?: boolean;
  tagIds?: string[];
  cursor?: string | null;
  limit?: number;
}

export interface CredentialListResult {
  items: CredentialSummary[];
  /** Total matching rows reported by the backend (after filters, before pagination). */
  total: number;
  nextCursor?: string | null;
}

export interface CredentialMetaInput {
  kind: CredentialKind;
  serviceName: string;
  username?: string;
  url?: string;
  bindingNote?: string;
  notes?: string;
  keyName?: string;
  host?: string;
  port?: string;
  version?: string;
  expiresAt?: string;
  encryption?: string;
  tagIds?: string[];
  folderId?: string | null;
  favorite?: boolean;
  customFields?: CustomFieldInput[];
  softwareId?: string | null;
}

export interface SecretInputPair {
  field: string;
  value: string;
}

export interface CredentialCreateRequest extends CredentialMetaInput {
  secrets?: SecretInputPair[];
  source?: Source;
}

export interface CredentialUpdateRequest extends CredentialMetaInput {
  id: string;
  secrets?: SecretInputPair[];
}

export interface CredentialIdRequest {
  id: string;
}

export interface CredentialGetResult {
  credential: CredentialDetail;
}

export interface CredentialRevealFieldRequest {
  id: string;
  field: string;
}

export interface CredentialRevealFieldResult {
  value: string;
}

export interface CredentialCopyFieldRequest {
  id: string;
  field: string;
}

export interface CredentialCopyFieldResult {
  clearsAt: string;
}

export interface CredentialHistoryEntry {
  at: string;
  fields: string[];
}

export interface CredentialHistoryResult {
  history: CredentialHistoryEntry[];
}

export interface CredentialDraft {
  id: string;
  kind: CredentialKind;
  serviceName: string;
  username: string;
  url: string;
  websiteUnverified: boolean;
  source: Source;
  createdAt: string;
  note?: string;
  tagIds: string[];
  targetFolderId?: string | null;
  secretFields: SecretFieldMeta[];
}

export interface CredentialDraftGetRequest {
  id: string;
}

export interface CredentialDraftGetResult {
  draft: CredentialDraft;
}

export interface CredentialDraftCompleteRequest extends CredentialMetaInput {
  id: string;
  secrets?: SecretInputPair[];
}

export interface PasswordGenerateRequest {
  length: number;
  sets: {
    lowercase: boolean;
    uppercase: boolean;
    digits: boolean;
    symbols: boolean;
  };
  excludeAmbiguous: boolean;
}

export interface PasswordGenerateResult {
  value: string;
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

export interface SearchFilters {
  tagIds?: string[];
  folderId?: string | null;
  from?: string;
  to?: string;
  source?: SourceType;
  favorite?: boolean;
}

export interface SearchHit {
  id: string;
  type: ItemType;
  title: string;
  titleHighlights: [number, number][];
  snippet: string;
  highlights: [number, number][];
  credentialKind?: CredentialKind;
  updatedAt: string;
  folderName?: string;
  tags?: string[];
}

export interface SearchGroup {
  type: ItemType;
  hits: SearchHit[];
}

export interface SearchQueryRequest {
  q: string;
  types?: ItemType[];
  filters?: SearchFilters;
  limit?: number;
  cursor?: string | null;
}

export interface SearchQueryResult {
  groups: SearchGroup[];
  vaultSkipped: boolean;
  total: number;
  nextCursor?: string | null;
}

// ---------------------------------------------------------------------------
// Trash
// ---------------------------------------------------------------------------

export interface TrashItem {
  id: string;
  type: ItemType;
  title: string;
  deletedAt: string;
  purgeAt: string;
  daysLeft: number;
  folderId?: string | null;
  folderMissing?: boolean;
  credentialLocked?: boolean;
  credentialKind?: CredentialKind;
}

export interface TrashListResult {
  items: TrashItem[];
}

export interface TrashRestoreRequest {
  id: string;
  folderId?: string | null;
}

export interface TrashPurgeRequest {
  id: string;
}

// ---------------------------------------------------------------------------
// Capture
// ---------------------------------------------------------------------------

export interface CaptureDraft {
  kind: 'note' | 'software';
  title: string;
  bodyMd: string;
  folderId: string | null;
  tagIds: string[];
  softwareName: string;
  website: string;
  purpose: string;
  status: SoftwareStatus;
  savedAt?: string;
}

export interface CaptureDraftGetResult {
  draft: CaptureDraft | null;
}

export interface CaptureDraftSaveRequest {
  draft: CaptureDraft;
}

// ---------------------------------------------------------------------------
// AI
// ---------------------------------------------------------------------------

export interface AiSettings {
  /** True when a provider config exists and an API Key is stored (AI entry points use this). */
  enabled: boolean;
  /** Provider display name (`AiConfigResponse.providerName`); empty when not configured. */
  provider: string;
  /** Normalized base URL returned by the backend; empty when not configured. */
  baseUrl: string;
  model: string;
  /** Redacted key presence (same value as `apiKeyPresent`; kept for existing consumers). */
  keySet: boolean;
  /** Backend never returns key material or a last-4 suffix; kept for legacy DTO compatibility. */
  keyLast4: string;
  /** Redacted key presence bound to the current base URL origin. */
  apiKeyPresent: boolean;
  /** True when providerName/baseUrl/model are stored (key may still be absent). */
  hasConfig: boolean;
}

export interface AiSettingsSetRequest {
  provider?: string;
  /** OpenAI-compatible base URL; backend accepts a full `.../chat/completions` and echoes the normalized URL. */
  baseUrl?: string;
  model?: string;
  /** Write-only secret; never stored in frontend state after save. */
  apiKey?: string;
  /** Deletes the stored API Key (mutually exclusive with `apiKey` in the backend). */
  clearApiKey?: boolean;
  /** Legacy toggle: `false` clears the stored key (the backend has no separate enabled flag). */
  enabled?: boolean;
}

export interface AiTestResult {
  ok: boolean;
  message?: string;
  errorCode?: string | null;
  latencyMs?: number;
}

export type AiSearchProvider = 'auto' | 'bing' | 'tavily' | 'bocha' | 'searxng';

export interface AiSearchSettings {
  provider: AiSearchProvider;
  baseUrl: string;
  apiKeyPresent: boolean;
}

export interface AiSearchSettingsSetRequest {
  provider: AiSearchProvider;
  baseUrl?: string;
  apiKey?: string;
  clearApiKey?: boolean;
}

export interface AiProviderConfig {
  id: string;
  preset?: string | null;
  providerName: string;
  baseUrl: string;
  model: string;
  models: string[];
  apiKeyPresent: boolean;
  active: boolean;
  updatedAt: string;
}

export interface AiProviderListResult {
  providers: AiProviderConfig[];
  activeProviderId: string | null;
}

export interface AiProviderUpsertRequest {
  id?: string;
  preset?: string;
  providerName: string;
  baseUrl: string;
  model: string;
  models?: string[];
  apiKey?: string;
  clearApiKey?: boolean;
  setActive?: boolean;
}

export interface AiProviderMutationResult {
  provider: AiProviderConfig;
  activeProviderId: string | null;
}

export interface AiProviderDeleteRequest {
  id: string;
}

export interface AiProviderDeleteResult {
  ok: true;
  activeProviderId: string | null;
}

export interface AiProviderActivateRequest {
  id: string;
  model?: string;
}

export interface AiModelsFetchRequest {
  providerId?: string;
  baseUrl: string;
  apiKey?: string;
}

export interface AiModelsFetchResult {
  models: string[];
  normalizedBaseUrl: string;
}

export interface AiTestRequest {
  providerId?: string;
}

export interface AiPrepareRequest {
  feature: AiFeature;
  itemId: string;
  fields: AiField[];
  allowPrivate: boolean;
}

export interface AiMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/** Preview from `ai_preview_create`: the exact outbound messages (contract §4.9). */
export interface AiPrepareResult {
  prepareId: string;
  provider: string;
  model: string;
  messages: AiMessage[];
  totalChars: number;
  warnings: string[];
  fieldNames: string[];
}

export interface AiSendRequest {
  prepareId: string;
}

export interface AiTagCandidate {
  name: string;
  tagId: string;
}

export interface AiResult {
  id: string;
  feature: AiFeature;
  provider: string;
  model: string;
  createdAt: string;
  summary?: string;
  titles?: string[];
  tags?: AiTagCandidate[];
  todos?: string[];
}

export interface AiSendResult {
  result: AiResult;
}

/** Decomposed apply request for `ai_apply_suggestion` (contract §4.9). */
export interface AiApplySuggestionRequest {
  suggestionId: string;
  itemId?: string | null;
  baseVersion?: number;
  title?: string;
  appendSummary?: string;
  appendTodos?: string[];
  addTags?: string[];
}

export interface AiApplySuggestionResult {
  itemId: string;
  itemType: 'note' | 'software';
  appliedFields: string[];
  note: NoteGetResult | null;
}

export interface AiCancelRequest {
  prepareId: string;
}

export interface AiLogEntry {
  id: string;
  at: string;
  provider: string;
  feature: AiFeature | 'connection_test' | 'chat';
  fields: string[];
  outcome: 'success' | 'failed' | 'blocked' | 'cancelled';
}

export type TaskStatus = 'todo' | 'done';
export type TaskPriority = 'low' | 'medium' | 'high';
export type TaskRepeat = 'none' | 'daily' | 'weekly' | 'monthly';

export interface TaskItem {
  id: string;
  title: string;
  notes?: string;
  status: TaskStatus;
  priority: TaskPriority;
  dueAt?: string | null;
  remindAt?: string | null;
  repeat: TaskRepeat;
  source: Source;
  linkedItemId?: string | null;
  linkedItemType?: 'note' | 'software' | null;
  createdAt: string;
  updatedAt: string;
  completedAt?: string | null;
}

export interface TaskListRequest {
  status?: TaskStatus | 'all';
}

export interface TaskListResult {
  items: TaskItem[];
}

export interface TaskCreateRequest {
  title: string;
  notes?: string;
  priority?: TaskPriority;
  dueAt?: string | null;
  remindAt?: string | null;
  repeat?: TaskRepeat;
  source?: Source;
  linkedItemId?: string | null;
  linkedItemType?: 'note' | 'software' | null;
}

export interface TaskUpdateRequest {
  id: string;
  title?: string;
  notes?: string;
  status?: TaskStatus;
  priority?: TaskPriority;
  dueAt?: string | null;
  remindAt?: string | null;
  repeat?: TaskRepeat;
}

export interface TaskDeleteRequest {
  id: string;
}

export type AiChatActionProposal =
  | {
      kind: 'create_note';
      title: string;
      bodyMd: string;
      folderId?: string | null;
      tags?: string[];
    }
  | {
      kind: 'append_note';
      itemId: string;
      heading?: string;
      contentMd: string;
      suggestedTitle?: string;
      addTags?: string[];
    }
  | {
      kind: 'create_task';
      title: string;
      notes?: string;
      priority?: TaskPriority;
      dueAt?: string | null;
      remindAt?: string | null;
      repeat?: TaskRepeat;
    }
  | {
      kind: 'update_task';
      id: string;
      title?: string;
      status?: TaskStatus;
      priority?: TaskPriority;
      dueAt?: string | null;
      remindAt?: string | null;
      repeat?: TaskRepeat;
      notes?: string;
    }
  | {
      kind: 'create_software';
      name: string;
      softwareType?: SoftwareType;
      website?: string;
      category?: string;
      platforms?: Platform[];
      purpose?: string;
      tags?: string[];
      status?: SoftwareStatus;
    }
  | {
      kind: 'update_software';
      id: string;
      name?: string;
      softwareType?: SoftwareType;
      website?: string;
      category?: string;
      platforms?: Platform[];
      purpose?: string;
      pros?: string;
      cons?: string;
      tags?: string[];
      status?: SoftwareStatus;
    }
  | {
      kind: 'link_items';
      fromId: string;
      toId: string;
      fromTitle?: string;
      toTitle?: string;
    }
  | {
      kind: 'save_credential';
      serviceName: string;
      kindHint?: CredentialKind;
      loginUrl?: string;
      username?: string;
      note?: string;
    };

export interface AiToolTrace {
  id: string;
  tool: string;
  label: string;
  summary: string;
  status: 'running' | 'done' | 'error';
}

export interface AiChatRequest {
  messages: AiMessage[];
  attachedNote?: {
    itemId: string;
    title: string;
    bodyMd: string;
    sensitivity: SensitivityLevel;
    allowPrivate?: boolean;
  } | null;
  mode?: 'chat' | 'summarize_to_note';
  allowWorkspaceTools?: boolean;
}

export interface AiChatResponse {
  reply: string;
  actions: AiChatActionProposal[];
  provider: string;
  model: string;
  toolTraces?: AiToolTrace[];
}

export interface AiChatStreamCallbacks {
  signal?: AbortSignal;
  onDelta?: (delta: string) => void;
  onTool?: (trace: AiToolTrace) => void;
}

export interface AiLogListResult {
  logs: AiLogEntry[];
}

// ---------------------------------------------------------------------------
// Agents
// ---------------------------------------------------------------------------

export interface AgentSummary {
  id: string;
  name: string;
  tools: AgentTool[];
  folderIds: string[];
  folderNames: string[];
  status: AgentStatus;
  expiresAt: string | null;
  createdAt: string;
  revokedAt?: string | null;
  lastCallAt?: string | null;
}

export interface AgentListResult {
  agents: AgentSummary[];
}

export interface AgentCreateRequest {
  name: string;
  tools: AgentTool[];
  folderIds: string[];
  expiresInDays: number | null;
}

export interface AgentCreateResult {
  agent: AgentSummary;
  token: string;
  configSnippet: string;
}

export interface AgentUpdateRequest {
  id: string;
  tools?: AgentTool[];
  folderIds?: string[];
  expiresInDays?: number | null;
}

export interface AgentRevokeRequest {
  id: string;
}

export interface AgentCallsRequest {
  id: string;
}

export interface AgentCallEntry {
  at: string;
  tool: AgentTool;
  resultClass: AgentCallResult;
}

export interface AgentCallsResult {
  calls: AgentCallEntry[];
}

// ---------------------------------------------------------------------------
// Backups
// ---------------------------------------------------------------------------

export interface BackupStatus {
  state: 'idle' | 'running' | 'success' | 'failed';
  lastSuccessAt: string | null;
  fileSizeBytes: number;
  location: string;
  error?: string | null;
}

export interface BackupRecord {
  id: string;
  createdAt: string;
  kind?: string;
  fileName?: string;
  filePath?: string;
  sizeBytes: number;
  sha256?: string;
  verified: boolean;
  verificationMessage?: string;
  /** Only present on backup_list records; backup_create does not return it. */
  schemaVersion?: number;
}

export interface BackupListResult {
  backups: BackupRecord[];
}

export interface BackupDeleteRequest {
  id: string;
}

export interface BackupSetDirRequest {
  dir: string;
}

export interface BackupDrillRequest {
  backupId: string;
  masterPassword: string;
}

export interface BackupDrillCounts {
  notes: number;
  software: number;
  credentials: number;
  attachments: number;
  versions: number;
  tags: number;
  folders: number;
}

/** Mirrors `backup_restore_preview` (contract §4.8): counts + attachmentsVerified + warnings. */
export interface BackupDrillResult {
  ok: boolean;
  counts: BackupDrillCounts;
  attachmentsVerified: boolean;
  vaultPresent: boolean;
  totalBytes: number;
  warnings: string[];
}

export interface BackupRestoreRequest {
  backupId: string;
  masterPassword: string;
}

export interface BackupRestoreResult {
  ok: boolean;
}

// ---------------------------------------------------------------------------
// Export / settings / system
// ---------------------------------------------------------------------------

/**
 * Export range (contract extension):
 * - allOrdinary: every ordinary note/software item (explicit user confirmation required in UI);
 * - folder: ordinary items in a folder;
 * - items: explicitly selected item ids (single item, also used for single-note Markdown export).
 * Private items are never implied by the scope: they must be listed individually in
 * `includePrivateItemIds` (vault items stay excluded).
 */
export type ExportScope =
  | { kind: 'allOrdinary' }
  | { kind: 'folder'; folderId: string }
  | { kind: 'items'; itemIds: string[] };

export interface ExportPreviewRequest {
  scope: ExportScope;
  includePrivateItemIds: string[];
}

export interface ExportPreviewResult {
  planId: string;
  expiresAt: string;
  itemsCount: number;
  attachmentsCount: number;
  totalBytes: number;
  excludedPrivateCount: number;
}

export interface ExportRunRequest {
  /** Binds the frozen snapshot created by export_preview. */
  planId: string;
  targetDir: string;
}

export interface ExportRunResult {
  path: string;
  itemsCount: number;
  attachmentsCount: number;
}

export interface AppSettings {
  theme: ThemeMode;
  language: AppLanguage;
  captureShortcut: string;
  launchAtStartup: boolean;
  minimizeToTrayOnClose: boolean;
  autoLockMinutes: 1 | 5 | 10 | 15;
  lockOnScreenLock: boolean;
  copyClearNoticeEnabled: boolean;
  auditRetentionDays: number;
  backupDir: string;
  workspaceDir: string;
}

export type SettingsPatch = Partial<AppSettings>;

export interface SettingsSetRequest {
  patch: SettingsPatch;
}

export interface OpenExternalRequest {
  url: string;
}

export interface PickedFile {
  path: string;
  name: string;
  size: number;
}

export interface PickFileRequest {
  filters?: string[];
}

export interface PickedDir {
  path: string;
}

export interface OpenFolderRequest {
  path: string;
}

// ---------------------------------------------------------------------------
// Client interface
// ---------------------------------------------------------------------------

/**
 * Runtime capabilities of the active adapter. Components hide UI fields the
 * backend contract cannot persist instead of silently dropping user input.
 */
export interface ApiCapabilities {
  credentialExtraFields: boolean;
  credentialCustomFields: boolean;
  credentialFavorite: boolean;
  credentialSoftwareAssociation: boolean;
  /** Kinds offered by list sidebar / create / edit / detail for this runtime. */
  credentialKinds: CredentialKind[];
}

export interface ApiClient {
  readonly capabilities: ApiCapabilities;
  appStatus(): Promise<AppStatus>;
  workspaceCreate(request: WorkspaceCreateRequest): Promise<OkResult>;

  vaultStatus(): Promise<VaultStatus>;
  vaultUnlock(request: VaultUnlockRequest): Promise<VaultStatus>;
  vaultLock(): Promise<OkResult>;
  vaultTouch(): Promise<VaultTouchResult>;
  vaultChangePassword(request: VaultChangePasswordRequest): Promise<VaultChangePasswordResult>;

  folderList(request: FolderListRequest): Promise<FolderListResult>;
  folderCreate(request: FolderCreateRequest): Promise<{ folder: FolderNode }>;
  folderUpdate(request: FolderUpdateRequest): Promise<{ folder: FolderNode }>;
  folderDelete(id: string): Promise<FolderDeleteResult>;
  tagList(prefix?: string): Promise<TagListResult>;
  tagEnsure(request: TagEnsureRequest): Promise<TagEnsureResult>;

  itemList(request: ItemListRequest): Promise<ItemListResult>;
  itemSetFlags(request: ItemFlagsRequest): Promise<ItemSummary>;
  itemMove(request: ItemMoveRequest): Promise<ItemSummary>;
  itemSetSensitivity(request: ItemSensitivityRequest): Promise<ItemSummary>;
  itemTrash(request: ItemTrashRequest): Promise<OkResult>;

  noteGet(id: string): Promise<NoteGetResult>;
  noteCreate(request: NoteCreateRequest): Promise<NoteGetResult>;
  noteUpdate(request: NoteUpdateRequest): Promise<NoteGetResult>;
  noteVersions(id: string): Promise<NoteVersionListResult>;
  noteVersionGet(request: NoteVersionGetRequest): Promise<NoteVersionDetail>;
  noteVersionRestore(request: NoteVersionRestoreRequest): Promise<NoteGetResult>;
  noteExportMarkdown(id: string, targetDir: string, includePrivate?: boolean): Promise<NoteExportMarkdownResult>;

  attachmentAdd(request: AttachmentAddRequest): Promise<{ attachment: Attachment }>;
  attachmentRemove(request: AttachmentRemoveRequest): Promise<OkResult>;
  attachmentOpen(request: AttachmentOpenRequest): Promise<OkResult>;

  softwareGet(id: string): Promise<SoftwareGetResult>;
  softwareCreate(request: SoftwareCreateRequest): Promise<SoftwareGetResult>;
  softwareUpdate(request: SoftwareUpdateRequest): Promise<SoftwareGetResult>;
  softwareCheckDuplicate(request: SoftwareCheckDuplicateRequest): Promise<SoftwareCheckDuplicateResult>;
  draftList(request: DraftListRequest): Promise<DraftListResult>;
  draftConfirm(request: DraftConfirmRequest): Promise<DraftConfirmResult>;
  draftDiscard(request: DraftDiscardRequest): Promise<OkResult>;

  linkList(request: LinkListRequest): Promise<LinkListResult>;
  linkAdd(request: LinkAddRequest): Promise<OkResult>;
  linkRemove(request: LinkRemoveRequest): Promise<OkResult>;

  credentialList(request: CredentialListRequest): Promise<CredentialListResult>;
  credentialGet(id: string): Promise<CredentialGetResult>;
  credentialCreate(request: CredentialCreateRequest): Promise<CredentialGetResult>;
  credentialUpdate(request: CredentialUpdateRequest): Promise<CredentialGetResult>;
  credentialRevealField(request: CredentialRevealFieldRequest): Promise<CredentialRevealFieldResult>;
  credentialCopyField(request: CredentialCopyFieldRequest): Promise<CredentialCopyFieldResult>;
  credentialHistory(id: string): Promise<CredentialHistoryResult>;
  credentialDraftGet(request: CredentialDraftGetRequest): Promise<CredentialDraftGetResult>;
  credentialDraftComplete(request: CredentialDraftCompleteRequest): Promise<CredentialGetResult>;
  passwordGenerate(request: PasswordGenerateRequest): Promise<PasswordGenerateResult>;

  searchQuery(request: SearchQueryRequest): Promise<SearchQueryResult>;

  trashList(): Promise<TrashListResult>;
  trashRestore(request: TrashRestoreRequest): Promise<OkResult>;
  trashPurge(request: TrashPurgeRequest): Promise<OkResult>;
  trashEmpty(): Promise<OkResult>;

  captureDraftGet(): Promise<CaptureDraftGetResult>;
  captureDraftSave(request: CaptureDraftSaveRequest): Promise<OkResult>;
  captureDraftClear(): Promise<OkResult>;

  aiSettingsGet(): Promise<AiSettings>;
  aiSettingsSet(request: AiSettingsSetRequest): Promise<AiSettings>;
  aiSearchSettingsGet?(): Promise<AiSearchSettings>;
  aiSearchSettingsSet?(request: AiSearchSettingsSetRequest): Promise<AiSearchSettings>;
  aiProviderList(): Promise<AiProviderListResult>;
  aiProviderUpsert(request: AiProviderUpsertRequest): Promise<AiProviderMutationResult>;
  aiProviderDelete(request: AiProviderDeleteRequest): Promise<AiProviderDeleteResult>;
  aiProviderActivate(request: AiProviderActivateRequest): Promise<AiProviderMutationResult>;
  aiModelsFetch(request: AiModelsFetchRequest): Promise<AiModelsFetchResult>;
  aiTest(request?: AiTestRequest): Promise<AiTestResult>;
  aiChat(request: AiChatRequest): Promise<AiChatResponse>;
  aiChatStream?(request: AiChatRequest, callbacks?: AiChatStreamCallbacks): Promise<AiChatResponse>;
  aiPrepare(request: AiPrepareRequest): Promise<AiPrepareResult>;
  aiSend(request: AiSendRequest): Promise<AiSendResult>;
  aiApplySuggestion(request: AiApplySuggestionRequest): Promise<AiApplySuggestionResult>;
  aiCancel(request: AiCancelRequest): Promise<OkResult>;
  aiLogList(): Promise<AiLogListResult>;
  aiLogClear(): Promise<OkResult>;

  taskList(request?: TaskListRequest): Promise<TaskListResult>;
  taskCreate(request: TaskCreateRequest): Promise<{ task: TaskItem }>;
  taskUpdate(request: TaskUpdateRequest): Promise<{ task: TaskItem; nextTask?: TaskItem }>;
  taskDelete(request: TaskDeleteRequest): Promise<OkResult>;

  agentList(): Promise<AgentListResult>;
  agentCreate(request: AgentCreateRequest): Promise<AgentCreateResult>;
  agentUpdate(request: AgentUpdateRequest): Promise<{ agent: AgentSummary }>;
  agentRevoke(request: AgentRevokeRequest): Promise<{ agent: AgentSummary }>;
  agentCalls(request: AgentCallsRequest): Promise<AgentCallsResult>;

  backupStatus(): Promise<BackupStatus>;
  backupNow(): Promise<BackupRecord>;
  backupList(): Promise<BackupListResult>;
  backupDelete(request: BackupDeleteRequest): Promise<OkResult>;
  backupSetDir(request: BackupSetDirRequest): Promise<OkResult>;
  backupDrill(request: BackupDrillRequest): Promise<BackupDrillResult>;
  backupRestore(request: BackupRestoreRequest): Promise<BackupRestoreResult>;

  exportPreview(request: ExportPreviewRequest): Promise<ExportPreviewResult>;
  exportRun(request: ExportRunRequest): Promise<ExportRunResult>;

  settingsGet(): Promise<AppSettings>;
  settingsSet(request: SettingsSetRequest): Promise<AppSettings>;
  auditLogClear(): Promise<OkResult>;

  openExternal(request: OpenExternalRequest): Promise<OkResult>;
  openFolder(request: OpenFolderRequest): Promise<OkResult>;
  pickFile(request?: PickFileRequest): Promise<PickedFile | null>;
  pickDir(): Promise<PickedDir | null>;
}
