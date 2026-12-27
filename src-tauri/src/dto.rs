use crate::domain::*;
use crate::error::{ApiError, ApiResult};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use std::collections::HashMap;

pub fn double_option<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: Deserializer<'de>,
{
    Ok(Some(Option::<T>::deserialize(deserializer)?))
}

pub fn parse_request<T: serde::de::DeserializeOwned>(value: Value) -> ApiResult<T> {
    serde_json::from_value(value).map_err(|_| ApiError::invalid_request())
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EmptyRequest {}

pub type AppBootstrapRequest = EmptyRequest;
pub type SettingsGetRequest = EmptyRequest;
pub type VaultStatusRequest = EmptyRequest;
pub type VaultLockRequest = EmptyRequest;
pub type VaultTouchRequest = EmptyRequest;
pub type SearchQueryRequestAlias = EmptyRequest;
pub type InboxListRequest = EmptyRequest;

// ---------------------------------------------------------------------------
// System / settings / shortcut
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct VaultUnlockRequest {
    pub master_password: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct VaultSetupRequest {
    pub master_password: String,
    pub master_password_confirm: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct VaultUpdateAutoLockRequest {
    pub minutes: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct VaultChangeMasterPasswordRequest {
    pub current_password: String,
    pub new_password: String,
    pub confirm_new_password: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ShortcutUpdateRequest {
    pub accelerator: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SettingsUpdateRequest {
    pub auto_lock_minutes: Option<i64>,
    #[serde(default, deserialize_with = "double_option")]
    pub backup_dir: Option<Option<String>>,
    pub backup_schedule_enabled: Option<bool>,
    pub backup_retention_count: Option<i64>,
    pub mcp_audit_retention_days: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultStatusResponse {
    pub vault_state: VaultState,
    pub auto_lock_minutes: i64,
    pub unlocked_at: Option<String>,
    pub auto_lock_at: Option<String>,
    pub retry_after_ms: Option<i64>,
    pub envelope_version: Option<i64>,
    pub rotated_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShortcutStatusDto {
    pub accelerator: String,
    pub registered: bool,
    pub error_code: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsResponse {
    pub auto_lock_minutes: i64,
    pub backup_dir: Option<String>,
    pub backup_schedule_enabled: bool,
    pub backup_retention_count: i64,
    pub mcp_audit_retention_days: i64,
    pub trash_retention_days: i64,
    pub mcp_bridge_pipe_name: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BootstrapCountsDto {
    pub notes: i64,
    pub software: i64,
    pub credentials: i64,
    pub attachments: i64,
    pub trash_items: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MigrationInfoDto {
    pub current_schema_version: i64,
    pub applied_this_launch: i64,
    pub pre_migration_snapshot_path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppBootstrapResponse {
    pub workspace_path: String,
    pub database_path: String,
    pub schema_version: i64,
    pub app_version: String,
    pub platform: String,
    pub vault: VaultStatusResponse,
    pub settings: SettingsResponse,
    pub backup: BackupStatusResponse,
    pub counts: BootstrapCountsDto,
    pub migration: MigrationInfoDto,
    pub locked_credential_items_present: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultChangeMasterPasswordResponse {
    pub changed: bool,
    pub backup: BackupCreateResponse,
    pub vault: VaultStatusResponse,
}

// ---------------------------------------------------------------------------
// Folders / tags
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FolderListRequest {
    pub scope: Option<FolderScope>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FolderCreateRequest {
    pub name: String,
    pub parent_id: Option<String>,
    pub scope: FolderScope,
    pub sensitivity: Sensitivity,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FolderUpdateRequest {
    pub id: String,
    pub name: Option<String>,
    #[serde(default, deserialize_with = "double_option")]
    pub parent_id: Option<Option<String>>,
    pub sensitivity: Option<Sensitivity>,
    pub sort_order: Option<i64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FolderDeleteRequest {
    pub id: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TagListRequest {
    pub scope: Option<FolderScope>,
    pub prefix: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TagCreateRequest {
    pub name: String,
    pub scope: FolderScope,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TagDeleteRequest {
    pub id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderDto {
    pub id: String,
    pub name: String,
    pub parent_id: Option<String>,
    pub scope: FolderScope,
    pub sensitivity: Sensitivity,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderListResponse {
    pub folders: Vec<FolderDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderDeleteResponse {
    pub deleted_id: String,
    pub moved_folders: i64,
    pub moved_items: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TagDto {
    pub id: String,
    pub name: String,
    pub scope: FolderScope,
    pub created_at: String,
    pub item_count: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TagListResponse {
    pub tags: Vec<TagDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TagDeleteResponse {
    pub deleted_id: String,
}

// ---------------------------------------------------------------------------
// Notes
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NoteListRequest {
    pub folder_id: Option<String>,
    pub tag_id: Option<String>,
    pub favorite: Option<bool>,
    pub archived: Option<bool>,
    pub include_archived: Option<bool>,
    pub sensitivity: Option<Sensitivity>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NoteCreateRequest {
    pub title: String,
    pub markdown_body: String,
    pub folder_id: Option<String>,
    #[serde(default)]
    pub tag_ids: Vec<String>,
    pub sensitivity: Option<Sensitivity>,
    pub favorite: Option<bool>,
    pub pinned: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NoteSaveRequest {
    pub item_id: String,
    pub title: Option<String>,
    pub markdown_body: String,
    pub base_version: i64,
    pub cause: NoteSaveCause,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NoteUpdateMetaRequest {
    pub item_id: String,
    pub expected_version: i64,
    pub title: Option<String>,
    #[serde(default, deserialize_with = "double_option")]
    pub folder_id: Option<Option<String>>,
    pub tag_ids: Option<Vec<String>>,
    pub favorite: Option<bool>,
    pub pinned: Option<bool>,
    pub archived: Option<bool>,
    #[serde(default, deserialize_with = "double_option")]
    pub sensitivity: Option<Option<Sensitivity>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NoteDeleteRequest {
    pub item_id: String,
    pub expected_version: Option<i64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NoteVersionListRequest {
    pub item_id: String,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NoteVersionGetRequest {
    pub item_id: String,
    pub version_no: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NoteVersionRestoreRequest {
    pub item_id: String,
    pub version_no: i64,
    pub base_version: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteSummaryDto {
    pub id: String,
    pub title: String,
    pub excerpt: String,
    pub folder_id: Option<String>,
    pub explicit_sensitivity: Option<Sensitivity>,
    pub effective_sensitivity: Sensitivity,
    pub favorite: bool,
    pub pinned: bool,
    pub archived: bool,
    pub source_kind: SourceKind,
    pub ai_modified: bool,
    pub created_at: String,
    pub updated_at: String,
    pub version: i64,
    pub tags: Vec<TagDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteListResponse {
    pub items: Vec<NoteSummaryDto>,
    pub total: i64,
    pub limit: i64,
    pub offset: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteDetailDto {
    pub id: String,
    pub title: String,
    pub markdown_body: String,
    pub folder_id: Option<String>,
    pub explicit_sensitivity: Option<Sensitivity>,
    pub effective_sensitivity: Sensitivity,
    pub favorite: bool,
    pub pinned: bool,
    pub archived: bool,
    pub source_kind: SourceKind,
    pub source_connection_id: Option<String>,
    pub ai_modified: bool,
    pub created_at: String,
    pub updated_at: String,
    pub version: i64,
    pub schema_version: i64,
    pub latest_version_no: i64,
    pub tags: Vec<TagDto>,
    pub attachments: Vec<AttachmentDto>,
    pub deleted_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteVersionSummaryDto {
    pub id: String,
    pub version_no: i64,
    pub title: String,
    pub cause: NoteVersionCause,
    pub created_at: String,
    pub char_count: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteVersionListResponse {
    pub versions: Vec<NoteVersionSummaryDto>,
    pub total: i64,
    pub limit: i64,
    pub offset: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteVersionDetailDto {
    pub id: String,
    pub item_id: String,
    pub version_no: i64,
    pub title: String,
    pub markdown_body: String,
    pub cause: NoteVersionCause,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteItemResponse {
    pub item_id: String,
    pub deleted_at: String,
}

// ---------------------------------------------------------------------------
// Software / links
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SoftwareListRequest {
    pub folder_id: Option<String>,
    pub tag_id: Option<String>,
    pub status: Option<SoftwareStatus>,
    pub software_kind: Option<SoftwareKind>,
    pub favorite: Option<bool>,
    pub archived: Option<bool>,
    pub include_archived: Option<bool>,
    pub include_drafts: Option<bool>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SoftwareCheckDuplicatesRequest {
    pub name: String,
    pub website: Option<String>,
    pub exclude_item_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SoftwareCreateRequest {
    pub name: String,
    pub software_kind: SoftwareKind,
    pub website: Option<String>,
    pub download_url: Option<String>,
    #[serde(default)]
    pub platforms: Vec<String>,
    pub category: Option<String>,
    pub status: Option<SoftwareStatus>,
    pub rating: Option<i64>,
    pub purpose: Option<String>,
    pub pros: Option<String>,
    pub cons: Option<String>,
    pub notes: Option<String>,
    pub folder_id: Option<String>,
    #[serde(default)]
    pub tag_ids: Vec<String>,
    pub sensitivity: Option<Sensitivity>,
    pub favorite: Option<bool>,
    pub save_as_draft: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SoftwareUpdateRequest {
    pub item_id: String,
    pub expected_version: i64,
    pub name: Option<String>,
    pub software_kind: Option<SoftwareKind>,
    #[serde(default, deserialize_with = "double_option")]
    pub website: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option")]
    pub download_url: Option<Option<String>>,
    pub platforms: Option<Vec<String>>,
    #[serde(default, deserialize_with = "double_option")]
    pub category: Option<Option<String>>,
    pub status: Option<SoftwareStatus>,
    #[serde(default, deserialize_with = "double_option")]
    pub rating: Option<Option<i64>>,
    pub purpose: Option<String>,
    pub pros: Option<String>,
    pub cons: Option<String>,
    pub notes: Option<String>,
    #[serde(default, deserialize_with = "double_option")]
    pub folder_id: Option<Option<String>>,
    pub tag_ids: Option<Vec<String>>,
    #[serde(default, deserialize_with = "double_option")]
    pub sensitivity: Option<Option<Sensitivity>>,
    pub favorite: Option<bool>,
    pub pinned: Option<bool>,
    pub archived: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SoftwareDeleteRequest {
    pub item_id: String,
    pub expected_version: Option<i64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SoftwareConfirmDraftRequest {
    pub item_id: String,
    pub expected_version: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ItemLinkAddRequest {
    pub from_item_id: String,
    pub to_item_id: String,
    pub relation: LinkRelation,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ItemLinkRemoveRequest {
    pub link_id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SoftwareSummaryDto {
    pub id: String,
    pub name: String,
    pub software_kind: SoftwareKind,
    pub website: Option<String>,
    pub category: Option<String>,
    pub status: SoftwareStatus,
    pub rating: Option<i64>,
    pub folder_id: Option<String>,
    pub explicit_sensitivity: Option<Sensitivity>,
    pub effective_sensitivity: Sensitivity,
    pub favorite: bool,
    pub archived: bool,
    pub is_draft: bool,
    pub source_kind: SourceKind,
    pub created_at: String,
    pub updated_at: String,
    pub version: i64,
    pub tags: Vec<TagDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SoftwareListResponse {
    pub items: Vec<SoftwareSummaryDto>,
    pub total: i64,
    pub limit: i64,
    pub offset: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkedCredentialsDto {
    pub locked: bool,
    pub items: Vec<CredentialLinkDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CredentialLinkDto {
    pub item_id: String,
    pub service_name: String,
    pub username: Option<String>,
    pub login_url: Option<String>,
    pub credential_kind: CredentialKind,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SoftwareDetailDto {
    pub id: String,
    pub name: String,
    pub software_kind: SoftwareKind,
    pub website: Option<String>,
    pub download_url: Option<String>,
    pub platforms: Vec<String>,
    pub category: Option<String>,
    pub status: SoftwareStatus,
    pub rating: Option<i64>,
    pub purpose: String,
    pub pros: String,
    pub cons: String,
    pub notes: String,
    pub folder_id: Option<String>,
    pub explicit_sensitivity: Option<Sensitivity>,
    pub effective_sensitivity: Sensitivity,
    pub favorite: bool,
    pub pinned: bool,
    pub archived: bool,
    pub is_draft: bool,
    pub source_kind: SourceKind,
    pub source_connection_id: Option<String>,
    pub ai_modified: bool,
    pub created_at: String,
    pub updated_at: String,
    pub version: i64,
    pub tags: Vec<TagDto>,
    pub links: Vec<LinkDto>,
    pub linked_credentials: LinkedCredentialsDto,
    pub attachments: Vec<AttachmentDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateCandidateDto {
    pub item_id: String,
    pub name: String,
    pub website: Option<String>,
    pub reason: String,
    pub is_draft: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateCheckResponse {
    pub candidates: Vec<DuplicateCandidateDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SoftwareCreateResponse {
    pub item: SoftwareDetailDto,
    pub duplicate_candidates: Vec<DuplicateCandidateDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkDto {
    pub id: String,
    pub from_item_id: String,
    pub to_item_id: String,
    pub relation: LinkRelation,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkListResponse {
    pub has_locked: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub links: Option<Vec<LinkDto>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub credential_links_locked: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkRemoveResponse {
    pub link_id: String,
    pub removed: bool,
}

// ---------------------------------------------------------------------------
// Inbox / capture / search / trash
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CredentialDraftSummaryDto {
    pub item_id: String,
    pub service_name: String,
    pub credential_kind: CredentialKind,
    pub login_url: Option<String>,
    pub username: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InboxResponse {
    pub software_drafts: Vec<SoftwareSummaryDto>,
    pub credential_drafts_locked: bool,
    pub credential_drafts: Vec<CredentialDraftSummaryDto>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DraftListRequest {
    pub kind: DraftKind,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DraftSummaryDto {
    pub id: String,
    pub kind: DraftKind,
    pub name: String,
    pub source: SourceKind,
    pub created_at: String,
    pub service_name: Option<String>,
    pub username: Option<String>,
    pub website: Option<String>,
    pub status: Option<SoftwareStatus>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DraftListResponse {
    pub has_drafts: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub locked: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub items: Option<Vec<DraftSummaryDto>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CaptureDraftContent {
    #[serde(rename = "type")]
    pub kind: String,
    pub title: String,
    pub body: Option<String>,
    pub website: Option<String>,
    pub folder_id: Option<String>,
    pub tag_ids: Option<Vec<String>>,
}

pub type CaptureDraftSaveRequest = CaptureDraftContent;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureDraftDto {
    pub content: CaptureDraftContent,
    pub saved_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureDraftGetResponse {
    pub draft: Option<CaptureDraftDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureDraftSaveResponse {
    pub saved_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureDraftClearResponse {
    pub cleared: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SearchQueryRequest {
    pub query: String,
    #[serde(default)]
    pub types: Vec<ItemType>,
    pub folder_id: Option<String>,
    #[serde(default)]
    pub tag_ids: Vec<String>,
    pub date_from: Option<String>,
    pub date_to: Option<String>,
    pub date_field: Option<String>,
    #[serde(default)]
    pub source_kinds: Vec<SourceKind>,
    pub favorite: Option<bool>,
    pub include_archived: Option<bool>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHighlightDto {
    pub field: String,
    pub start: u32,
    pub end: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHitDto {
    pub item_id: String,
    pub item_type: ItemType,
    pub title: String,
    pub snippet: String,
    pub highlights: Vec<SearchHighlightDto>,
    pub folder_id: Option<String>,
    pub tags: Vec<TagDto>,
    pub effective_sensitivity: Sensitivity,
    pub archived: bool,
    pub is_draft: bool,
    pub source_kind: SourceKind,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchQueryResponse {
    pub query: String,
    pub hits: Vec<SearchHitDto>,
    pub total: i64,
    pub limit: i64,
    pub offset: i64,
    pub credentials_included: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TrashListRequest {
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TrashRestoreRequest {
    pub item_ids: Vec<String>,
    pub folder_choices: Option<HashMap<String, String>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TrashPurgeRequest {
    pub item_ids: Vec<String>,
    pub confirm: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TrashEmptyRequest {
    pub confirm: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashItemDto {
    pub item_id: String,
    pub item_type: ItemType,
    pub title: String,
    pub effective_sensitivity: Sensitivity,
    pub deleted_at: String,
    pub trash_folder_id: Option<String>,
    pub trash_folder_available: bool,
    pub version: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashListResponse {
    pub items: Vec<TrashItemDto>,
    pub total: i64,
    pub limit: i64,
    pub offset: i64,
    pub locked_credential_items_present: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashRestoreFailureDto {
    pub item_id: String,
    pub code: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashRestoreResponse {
    pub restored_ids: Vec<String>,
    pub pending_folder_choice_ids: Vec<String>,
    pub failed: Vec<TrashRestoreFailureDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashPurgeResponse {
    pub purged_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashEmptyResponse {
    pub purged_count: i64,
}

// ---------------------------------------------------------------------------
// Attachments
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AttachmentAddRequest {
    pub item_id: String,
    pub source_path: String,
    pub file_name: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AttachmentRemoveRequest {
    pub attachment_id: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AttachmentReadRequest {
    pub attachment_id: String,
    pub max_bytes: Option<u64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AttachmentOpenRequest {
    pub attachment_id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentDto {
    pub id: String,
    pub item_id: String,
    pub original_name: String,
    pub sha256: String,
    pub size_bytes: i64,
    pub content_type: String,
    pub sensitivity: Sensitivity,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentListResponse {
    pub attachments: Vec<AttachmentDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentRemoveResponse {
    pub attachment_id: String,
    pub removed: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentReadResponse {
    pub attachment_id: String,
    pub content_type: String,
    pub size_bytes: i64,
    pub base64_data: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentOpenResponse {
    pub attachment_id: String,
    pub opened: bool,
}

// ---------------------------------------------------------------------------
// Vault / credentials
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CredentialListRequest {
    pub folder_id: Option<String>,
    pub tag_id: Option<String>,
    pub status: Option<CredentialStatus>,
    pub kind: Option<CredentialKind>,
    pub favorite: Option<bool>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SecretFieldInputDto {
    pub field_key: String,
    pub label: String,
    pub field_type: SecretFieldType,
    pub value: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CredentialCreateRequest {
    pub title: String,
    pub credential_kind: CredentialKind,
    pub login_url: Option<String>,
    pub username: Option<String>,
    pub email: Option<String>,
    pub private_notes: Option<String>,
    pub folder_id: Option<String>,
    #[serde(default)]
    pub tag_ids: Vec<String>,
    pub fields: Vec<SecretFieldInputDto>,
    pub favorite: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CredentialUpdateRequest {
    pub item_id: String,
    pub expected_version: i64,
    pub title: Option<String>,
    pub credential_kind: Option<CredentialKind>,
    #[serde(default, deserialize_with = "double_option")]
    pub login_url: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option")]
    pub username: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option")]
    pub email: Option<Option<String>>,
    pub private_notes: Option<String>,
    #[serde(default, deserialize_with = "double_option")]
    pub folder_id: Option<Option<String>>,
    pub tag_ids: Option<Vec<String>>,
    pub upsert_fields: Option<Vec<SecretFieldInputDto>>,
    pub remove_field_keys: Option<Vec<String>>,
    pub favorite: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CredentialRevealFieldRequest {
    pub item_id: String,
    pub field_key: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CredentialCopyFieldRequest {
    pub item_id: String,
    pub field_key: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CredentialDeleteRequest {
    pub item_id: String,
    pub expected_version: Option<i64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CredentialCompleteDraftRequest {
    pub item_id: String,
    pub expected_version: i64,
    pub title: Option<String>,
    pub credential_kind: Option<CredentialKind>,
    #[serde(default, deserialize_with = "double_option")]
    pub login_url: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option")]
    pub username: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option")]
    pub email: Option<Option<String>>,
    pub private_notes: Option<String>,
    #[serde(default, deserialize_with = "double_option")]
    pub folder_id: Option<Option<String>>,
    pub tag_ids: Option<Vec<String>>,
    pub fields: Vec<SecretFieldInputDto>,
    pub favorite: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PasswordGenerateRequest {
    pub length: i64,
    pub include_uppercase: bool,
    pub include_lowercase: bool,
    pub include_digits: bool,
    pub include_symbols: bool,
    pub exclude_ambiguous: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CredentialSummaryDto {
    pub item_id: String,
    pub title: String,
    pub credential_kind: CredentialKind,
    pub login_url: Option<String>,
    pub username: Option<String>,
    pub email: Option<String>,
    pub status: CredentialStatus,
    pub folder_id: Option<String>,
    pub favorite: bool,
    pub created_at: String,
    pub updated_at: String,
    pub version: i64,
    pub tags: Vec<TagDto>,
    pub field_count: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CredentialListResponse {
    pub items: Vec<CredentialSummaryDto>,
    pub total: i64,
    pub limit: i64,
    pub offset: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CredentialFieldMetaDto {
    pub field_key: String,
    pub label: String,
    pub field_type: SecretFieldType,
    pub sort_order: i64,
    pub object_version: i64,
    pub updated_at: String,
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SecretFieldStatusDto {
    pub field: String,
    pub is_set: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CredentialDetailDto {
    pub item_id: String,
    pub title: String,
    pub credential_kind: CredentialKind,
    pub login_url: Option<String>,
    pub username: Option<String>,
    pub email: Option<String>,
    pub private_notes: String,
    pub status: CredentialStatus,
    pub folder_id: Option<String>,
    pub explicit_sensitivity: Sensitivity,
    pub effective_sensitivity: Sensitivity,
    pub favorite: bool,
    pub pinned: bool,
    pub archived: bool,
    pub source_kind: SourceKind,
    pub source_connection_id: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub version: i64,
    pub tags: Vec<TagDto>,
    pub secret_fields: Vec<SecretFieldStatusDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RevealFieldResponse {
    pub item_id: String,
    pub field_key: String,
    pub value: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CopyFieldResponse {
    pub copied: bool,
    pub clear_after_seconds: i64,
    pub clears_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PasswordGenerateResponse {
    pub value: String,
    pub length: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CancelDraftResponse {
    pub item_id: String,
    pub cancelled: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CredentialChangeEntryDto {
    pub id: i64,
    pub at: String,
    pub action: CredentialChangeAction,
    pub field_keys: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CredentialHistoryResponse {
    pub entries: Vec<CredentialChangeEntryDto>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ItemIdRequest {
    pub item_id: String,
}

// ---------------------------------------------------------------------------
// Backup
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BackupListRequest {
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BackupSettingsUpdateRequest {
    #[serde(default, deserialize_with = "double_option")]
    pub backup_dir: Option<Option<String>>,
    pub schedule_enabled: Option<bool>,
    pub retention_count: Option<i64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BackupRestorePreviewRequest {
    pub backup_path: String,
    pub master_password: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BackupRestoreFinalizeRequest {
    pub preview_id: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BackupRestoreCancelRequest {
    pub preview_id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupStatusResponse {
    pub state: BackupState,
    pub last_success_at: Option<String>,
    pub last_success_file_name: Option<String>,
    pub last_backup_size_bytes: Option<i64>,
    pub last_error_code: Option<String>,
    pub last_error_at: Option<String>,
    pub backup_dir: String,
    pub schedule_enabled: bool,
    pub retention_count: i64,
    pub needs_unlock: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupCreateResponse {
    pub backup_id: String,
    pub created_at: String,
    pub kind: BackupKind,
    pub file_name: String,
    pub file_path: String,
    pub size_bytes: i64,
    pub sha256: String,
    pub verified: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupRecordDto {
    pub id: String,
    pub created_at: String,
    pub kind: BackupKind,
    pub status: BackupRecordStatus,
    pub schema_version: i64,
    pub file_name: String,
    pub size_bytes: i64,
    pub sha256: String,
    pub verification_result: Option<String>,
    pub error_code: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupListResponse {
    pub backups: Vec<BackupRecordDto>,
    pub total: i64,
    pub limit: i64,
    pub offset: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreCountsDto {
    pub notes: i64,
    pub software: i64,
    pub credentials: i64,
    pub attachments: i64,
    pub versions: i64,
    pub tags: i64,
    pub folders: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestorePreviewResponse {
    pub preview_id: String,
    pub created_at: String,
    pub schema_version: i64,
    pub app_version: Option<String>,
    pub counts: RestoreCountsDto,
    pub attachments_verified: bool,
    pub vault_present: bool,
    pub total_bytes: i64,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreFinalizeResponse {
    pub restored: bool,
    pub workspace_path: String,
    pub vault_state: VaultState,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreCancelResponse {
    pub preview_id: String,
    pub cancelled: bool,
}

// ---------------------------------------------------------------------------
// AI
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AiConfigSetRequest {
    pub provider_name: String,
    pub base_url: String,
    pub model: String,
    pub api_key: Option<String>,
    pub clear_api_key: Option<bool>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AiTestRequest {
    pub provider_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AiProviderUpsertRequest {
    pub id: Option<String>,
    pub preset: Option<String>,
    pub provider_name: String,
    pub base_url: String,
    pub model: String,
    pub models: Option<Vec<String>>,
    pub api_key: Option<String>,
    pub clear_api_key: Option<bool>,
    pub set_active: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AiProviderDeleteRequest {
    pub id: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AiProviderActivateRequest {
    pub id: String,
    pub model: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AiModelsFetchRequest {
    pub provider_id: Option<String>,
    pub base_url: String,
    pub api_key: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AiChatAttachedNoteDto {
    pub item_id: String,
    pub title: String,
    pub body_md: String,
    pub sensitivity: String,
    pub allow_private: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AiChatRequest {
    pub messages: Vec<AiMessageDto>,
    pub attached_note: Option<AiChatAttachedNoteDto>,
    pub mode: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiChatResponse {
    pub content: String,
    pub provider_name: String,
    pub model: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AiSelectedFieldDto {
    pub source: AiFieldSource,
    pub field_name: Option<String>,
    pub text: Option<String>,
    pub label: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AiPreviewCreateRequest {
    pub purpose: AiPurpose,
    pub item_id: Option<String>,
    pub selected_fields: Vec<AiSelectedFieldDto>,
    pub allow_private: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AiSendConfirmedRequest {
    pub preview_id: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AiPreviewCancelRequest {
    pub preview_id: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AiApplySuggestionRequest {
    pub suggestion_id: String,
    pub item_id: Option<String>,
    pub base_version: Option<i64>,
    pub title: Option<String>,
    pub append_summary: Option<String>,
    pub append_todos: Option<Vec<String>>,
    pub add_tags: Option<Vec<String>>,
    pub software_fields: Option<HashMap<String, String>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AiLogListRequest {
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiConfigResponse {
    pub configured: bool,
    pub provider_name: Option<String>,
    pub base_url: Option<String>,
    pub model: Option<String>,
    pub api_key_present: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiProviderDto {
    pub id: String,
    pub preset: Option<String>,
    pub provider_name: String,
    pub base_url: String,
    pub model: String,
    pub models: Vec<String>,
    pub api_key_present: bool,
    pub active: bool,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiProviderListResponse {
    pub providers: Vec<AiProviderDto>,
    pub active_provider_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiProviderMutationResponse {
    pub provider: AiProviderDto,
    pub active_provider_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiProviderDeleteResponse {
    pub ok: bool,
    pub active_provider_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiModelsFetchResponse {
    pub models: Vec<String>,
    pub normalized_base_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiMessageDto {
    pub role: String,
    pub content: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiTestResponse {
    pub ok: bool,
    pub latency_ms: i64,
    pub error_code: Option<String>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiPreviewResponse {
    pub preview_id: String,
    pub provider_name: String,
    pub model: String,
    pub purpose: AiPurpose,
    pub field_names: Vec<String>,
    pub messages: Vec<AiMessageDto>,
    pub total_chars: i64,
    pub warnings: Vec<String>,
    pub expires_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiSuggestionResponse {
    pub suggestion_id: String,
    pub content: String,
    pub provider_name: String,
    pub model: String,
    pub purpose: AiPurpose,
    pub item_id: Option<String>,
    pub generated_at: String,
    pub expires_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiPreviewCancelResponse {
    pub preview_id: String,
    pub cancelled: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiApplyResponse {
    pub item_id: String,
    pub item_type: ItemType,
    pub applied_fields: Vec<String>,
    pub note: Option<NoteDetailDto>,
    pub software: Option<SoftwareDetailDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiLogEntryDto {
    pub id: i64,
    pub at: String,
    pub provider: String,
    pub model: String,
    pub purpose: String,
    pub field_names: Vec<String>,
    pub result_class: String,
    pub item_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiLogListResponse {
    pub entries: Vec<AiLogEntryDto>,
    pub total: i64,
    pub limit: i64,
    pub offset: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiLogClearResponse {
    pub cleared: i64,
}

// ---------------------------------------------------------------------------
// MCP admin
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct McpConnectionCreateRequest {
    pub name: String,
    pub scopes: Vec<McpScope>,
    pub folder_ids: Vec<String>,
    pub allow_private: bool,
    pub expires_at: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct McpConnectionUpdateRequest {
    pub id: String,
    pub name: Option<String>,
    pub scopes: Option<Vec<McpScope>>,
    pub folder_ids: Option<Vec<String>>,
    pub allow_private: Option<bool>,
    #[serde(default, deserialize_with = "double_option")]
    pub expires_at: Option<Option<String>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct McpConnectionIdRequest {
    pub id: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct McpAuditListRequest {
    pub connection_id: Option<String>,
    pub from: Option<String>,
    pub to: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct McpAuditClearRequest {
    pub before: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct McpAuditSettingsUpdateRequest {
    pub retention_days: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpConnectionDto {
    pub id: String,
    pub name: String,
    pub token_prefix: String,
    pub scopes: Vec<McpScope>,
    pub folder_ids: Vec<String>,
    pub allow_private: bool,
    pub expires_at: Option<String>,
    pub revoked_at: Option<String>,
    pub created_at: String,
    pub last_used_at: Option<String>,
    pub status: McpConnectionStatus,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpBridgeInfoDto {
    pub executable_path: String,
    pub subcommand: String,
    pub pipe_name: String,
    pub token_env_var: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpConnectionListResponse {
    pub connections: Vec<McpConnectionDto>,
    pub bridge: McpBridgeInfoDto,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpConnectionCreateResponse {
    pub connection: McpConnectionDto,
    pub token: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpAuditEntryDto {
    pub id: i64,
    pub at: String,
    pub connection_id: Option<String>,
    pub actor_kind: String,
    pub tool: String,
    pub item_id: Option<String>,
    pub result_class: String,
    pub permission_result: String,
    pub detail_code: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpAuditListResponse {
    pub entries: Vec<McpAuditEntryDto>,
    pub total: i64,
    pub limit: i64,
    pub offset: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpAuditClearResponse {
    pub cleared: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpAuditSettingsResponse {
    pub retention_days: i64,
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExportScopeInput {
    pub kind: String,                    // allOrdinary | folder | items
    pub folder_id: Option<String>,
    pub item_ids: Option<Vec<String>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExportPreviewRequest {
    pub scope: ExportScopeInput,
    #[serde(default)]
    pub include_private_item_ids: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExportRunRequest {
    pub plan_id: String,
    pub target_dir: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportPlanItemDto {
    pub item_id: String,
    pub item_type: ItemType,
    pub title: String,
    pub effective_sensitivity: Sensitivity,
    pub attachment_count: i64,
    pub included_reason: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportPreviewResponse {
    pub plan_id: String,
    pub expires_at: String,
    pub items: Vec<ExportPlanItemDto>,
    pub excluded_private_count: i64,
    pub excluded_draft_count: i64,
    pub excluded_trash_count: i64,
    pub excluded_credential_count: i64,
    pub total_attachments: i64,
    pub total_bytes: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportRunResponse {
    pub target_dir: String,
    pub written_files: i64,
    pub written_attachments: i64,
    pub manifest_path: String,
    pub total_bytes: i64,
}
