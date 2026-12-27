use crate::dto::*;
use crate::error::{ApiError, ApiResult};
use crate::state::{AppCore, AppState};
use serde::de::DeserializeOwned;
use serde_json::Value;
use std::sync::Arc;
use tauri::State;

fn parse<T: DeserializeOwned>(value: Value) -> ApiResult<T> {
    parse_request(value)
}

async fn run_plain<T, F>(core: Arc<AppCore>, f: F) -> ApiResult<T>
where
    T: Send + 'static,
    F: FnOnce(Arc<AppCore>) -> ApiResult<T> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(move || f(core))
        .await
        .map_err(|_| ApiError::internal())?
}

async fn run_cmd<T, F>(core: Arc<AppCore>, f: F) -> ApiResult<T>
where
    T: Send + 'static,
    F: FnOnce(Arc<AppCore>) -> ApiResult<T> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(move || {
        core.touch_after_command();
        f(core)
    })
    .await
    .map_err(|_| ApiError::internal())?
}

// ---------------------------------------------------------------------------
// System / settings / shortcut
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn app_bootstrap(state: State<'_, AppState>, request: Value) -> Result<AppBootstrapResponse, ApiError> {
    let _req: AppBootstrapRequest = parse(request)?;
    let core = state.core()?;
    run_plain(core, |c| crate::service::system::app_bootstrap(&c)).await
}

#[tauri::command]
pub async fn settings_get(state: State<'_, AppState>, request: Value) -> Result<SettingsResponse, ApiError> {
    let _req: SettingsGetRequest = parse(request)?;
    let core = state.core()?;
    run_plain(core, |c| crate::service::system::settings_get(&c)).await
}

#[tauri::command]
pub async fn settings_update(state: State<'_, AppState>, request: Value) -> Result<SettingsResponse, ApiError> {
    let req: SettingsUpdateRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::system::settings_update(&c, req)).await
}

#[tauri::command]
pub async fn vault_setup(state: State<'_, AppState>, request: Value) -> Result<VaultStatusResponse, ApiError> {
    let req: VaultSetupRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::vault::vault_setup(&c, req)).await
}

#[tauri::command]
pub async fn vault_status(state: State<'_, AppState>, request: Value) -> Result<VaultStatusResponse, ApiError> {
    let _req: VaultStatusRequest = parse(request)?;
    let core = state.core()?;
    run_plain(core, |c| crate::service::vault::vault_status(&c)).await
}

#[tauri::command]
pub async fn vault_unlock(state: State<'_, AppState>, request: Value) -> Result<VaultStatusResponse, ApiError> {
    let req: VaultUnlockRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::vault::vault_unlock(&c, req)).await
}

#[tauri::command]
pub async fn vault_lock(state: State<'_, AppState>, request: Value) -> Result<VaultStatusResponse, ApiError> {
    let _req: VaultLockRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, |c| crate::service::vault::vault_lock(&c)).await
}

#[tauri::command]
pub async fn vault_touch(state: State<'_, AppState>, request: Value) -> Result<VaultStatusResponse, ApiError> {
    let _req: EmptyRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, |c| crate::service::system::touch_vault(&c)).await
}

#[tauri::command]
pub async fn vault_change_master_password(
    state: State<'_, AppState>,
    request: Value,
) -> Result<VaultChangeMasterPasswordResponse, ApiError> {
    let req: VaultChangeMasterPasswordRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::vault::vault_change_master_password(&c, req)).await
}

#[tauri::command]
pub async fn vault_update_auto_lock(
    state: State<'_, AppState>,
    request: Value,
) -> Result<VaultStatusResponse, ApiError> {
    let req: VaultUpdateAutoLockRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::vault::vault_update_auto_lock(&c, req)).await
}

#[tauri::command]
pub async fn shortcut_get(state: State<'_, AppState>, request: Value) -> Result<ShortcutStatusDto, ApiError> {
    let _req: EmptyRequest = parse(request)?;
    let core = state.core()?;
    run_plain(core, |c| crate::service::system::shortcut_get(&c)).await
}

#[tauri::command]
pub async fn shortcut_update(state: State<'_, AppState>, request: Value) -> Result<ShortcutStatusDto, ApiError> {
    let req: ShortcutUpdateRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::system::shortcut_update(&c, req)).await
}

// ---------------------------------------------------------------------------
// Folders / tags
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn folder_list(state: State<'_, AppState>, request: Value) -> Result<FolderListResponse, ApiError> {
    let req: FolderListRequest = parse(request)?;
    let core = state.core()?;
    run_plain(core, move |c| crate::service::organize::folder_list(&c, req)).await
}

#[tauri::command]
pub async fn folder_create(state: State<'_, AppState>, request: Value) -> Result<FolderDto, ApiError> {
    let req: FolderCreateRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::organize::folder_create(&c, req)).await
}

#[tauri::command]
pub async fn folder_update(state: State<'_, AppState>, request: Value) -> Result<FolderDto, ApiError> {
    let req: FolderUpdateRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::organize::folder_update(&c, req)).await
}

#[tauri::command]
pub async fn folder_delete(state: State<'_, AppState>, request: Value) -> Result<FolderDeleteResponse, ApiError> {
    let req: FolderDeleteRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::organize::folder_delete(&c, req)).await
}

#[tauri::command]
pub async fn tag_list(state: State<'_, AppState>, request: Value) -> Result<TagListResponse, ApiError> {
    let req: TagListRequest = parse(request)?;
    let core = state.core()?;
    run_plain(core, move |c| crate::service::organize::tag_list(&c, req)).await
}

#[tauri::command]
pub async fn tag_create(state: State<'_, AppState>, request: Value) -> Result<TagDto, ApiError> {
    let req: TagCreateRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::organize::tag_create(&c, req)).await
}

#[tauri::command]
pub async fn tag_delete(state: State<'_, AppState>, request: Value) -> Result<TagDeleteResponse, ApiError> {
    let req: TagDeleteRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::organize::tag_delete(&c, req)).await
}

// ---------------------------------------------------------------------------
// Notes
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn note_list(state: State<'_, AppState>, request: Value) -> Result<NoteListResponse, ApiError> {
    let req: NoteListRequest = parse(request)?;
    let core = state.core()?;
    run_plain(core, move |c| crate::service::notes::note_list(&c, req)).await
}

#[tauri::command]
pub async fn note_get(state: State<'_, AppState>, request: Value) -> Result<NoteDetailDto, ApiError> {
    let req: ItemIdRequest = parse(request)?;
    let core = state.core()?;
    run_plain(core, move |c| crate::service::notes::note_get(&c, req)).await
}

#[tauri::command]
pub async fn note_create(state: State<'_, AppState>, request: Value) -> Result<NoteDetailDto, ApiError> {
    let req: NoteCreateRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::notes::note_create(&c, req)).await
}

#[tauri::command]
pub async fn note_save(state: State<'_, AppState>, request: Value) -> Result<NoteDetailDto, ApiError> {
    let req: NoteSaveRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::notes::note_save(&c, req)).await
}

#[tauri::command]
pub async fn note_update_meta(state: State<'_, AppState>, request: Value) -> Result<NoteDetailDto, ApiError> {
    let req: NoteUpdateMetaRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::notes::note_update_meta(&c, req)).await
}

#[tauri::command]
pub async fn note_delete(state: State<'_, AppState>, request: Value) -> Result<DeleteItemResponse, ApiError> {
    let req: NoteDeleteRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::notes::note_delete(&c, req)).await
}

#[tauri::command]
pub async fn note_version_list(
    state: State<'_, AppState>,
    request: Value,
) -> Result<NoteVersionListResponse, ApiError> {
    let req: NoteVersionListRequest = parse(request)?;
    let core = state.core()?;
    run_plain(core, move |c| crate::service::notes::note_version_list(&c, req)).await
}

#[tauri::command]
pub async fn note_version_get(
    state: State<'_, AppState>,
    request: Value,
) -> Result<NoteVersionDetailDto, ApiError> {
    let req: NoteVersionGetRequest = parse(request)?;
    let core = state.core()?;
    run_plain(core, move |c| crate::service::notes::note_version_get(&c, req)).await
}

#[tauri::command]
pub async fn note_version_restore(
    state: State<'_, AppState>,
    request: Value,
) -> Result<NoteDetailDto, ApiError> {
    let req: NoteVersionRestoreRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::notes::note_version_restore(&c, req)).await
}

// ---------------------------------------------------------------------------
// Software / links
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn software_list(state: State<'_, AppState>, request: Value) -> Result<SoftwareListResponse, ApiError> {
    let req: SoftwareListRequest = parse(request)?;
    let core = state.core()?;
    run_plain(core, move |c| crate::service::software::software_list(&c, req)).await
}

#[tauri::command]
pub async fn software_get(state: State<'_, AppState>, request: Value) -> Result<SoftwareDetailDto, ApiError> {
    let req: ItemIdRequest = parse(request)?;
    let core = state.core()?;
    run_plain(core, move |c| crate::service::software::software_get(&c, req)).await
}

#[tauri::command]
pub async fn software_check_duplicates(
    state: State<'_, AppState>,
    request: Value,
) -> Result<DuplicateCheckResponse, ApiError> {
    let req: SoftwareCheckDuplicatesRequest = parse(request)?;
    let core = state.core()?;
    run_plain(core, move |c| crate::service::software::software_check_duplicates(&c, req)).await
}

#[tauri::command]
pub async fn software_create(
    state: State<'_, AppState>,
    request: Value,
) -> Result<SoftwareCreateResponse, ApiError> {
    let req: SoftwareCreateRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::software::software_create(&c, req)).await
}

#[tauri::command]
pub async fn software_update(state: State<'_, AppState>, request: Value) -> Result<SoftwareDetailDto, ApiError> {
    let req: SoftwareUpdateRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::software::software_update(&c, req)).await
}

#[tauri::command]
pub async fn software_delete(state: State<'_, AppState>, request: Value) -> Result<DeleteItemResponse, ApiError> {
    let req: SoftwareDeleteRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::software::software_delete(&c, req)).await
}

#[tauri::command]
pub async fn software_confirm_draft(
    state: State<'_, AppState>,
    request: Value,
) -> Result<SoftwareDetailDto, ApiError> {
    let req: SoftwareConfirmDraftRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::software::software_confirm_draft(&c, req)).await
}

#[tauri::command]
pub async fn software_cancel_draft(
    state: State<'_, AppState>,
    request: Value,
) -> Result<CancelDraftResponse, ApiError> {
    let req: ItemIdRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::software::software_cancel_draft(&c, req)).await
}

#[tauri::command]
pub async fn item_link_add(state: State<'_, AppState>, request: Value) -> Result<LinkDto, ApiError> {
    let req: ItemLinkAddRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::software::item_link_add(&c, req)).await
}

#[tauri::command]
pub async fn item_link_remove(state: State<'_, AppState>, request: Value) -> Result<LinkRemoveResponse, ApiError> {
    let req: ItemLinkRemoveRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::software::item_link_remove(&c, req)).await
}

#[tauri::command]
pub async fn item_link_list(state: State<'_, AppState>, request: Value) -> Result<LinkListResponse, ApiError> {
    let req: ItemIdRequest = parse(request)?;
    let core = state.core()?;
    run_plain(core, move |c| crate::service::software::item_link_list(&c, req)).await
}

// ---------------------------------------------------------------------------
// Inbox / capture / search / trash
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn inbox_list(state: State<'_, AppState>, request: Value) -> Result<InboxResponse, ApiError> {
    let _req: InboxListRequest = parse(request)?;
    let core = state.core()?;
    run_plain(core, |c| crate::service::credentials::inbox_list(&c)).await
}

#[tauri::command]
pub async fn draft_list(state: State<'_, AppState>, request: Value) -> Result<DraftListResponse, ApiError> {
    let req: DraftListRequest = parse(request)?;
    let core = state.core()?;
    run_plain(core, move |c| crate::service::credentials::draft_list(&c, req)).await
}

#[tauri::command]
pub async fn capture_draft_get(
    state: State<'_, AppState>,
    request: Value,
) -> Result<CaptureDraftGetResponse, ApiError> {
    let _req: EmptyRequest = parse(request)?;
    let core = state.core()?;
    run_plain(core, |c| crate::service::capture::capture_draft_get(&c)).await
}

#[tauri::command]
pub async fn capture_draft_save(
    state: State<'_, AppState>,
    request: Value,
) -> Result<CaptureDraftSaveResponse, ApiError> {
    let req: CaptureDraftSaveRequest = parse(request)?;
    let core = state.core()?;
    run_plain(core, move |c| crate::service::capture::capture_draft_save(&c, req)).await
}

#[tauri::command]
pub async fn capture_draft_clear(
    state: State<'_, AppState>,
    request: Value,
) -> Result<CaptureDraftClearResponse, ApiError> {
    let _req: EmptyRequest = parse(request)?;
    let core = state.core()?;
    run_plain(core, |c| crate::service::capture::capture_draft_clear(&c)).await
}

#[tauri::command]
pub async fn search_query(state: State<'_, AppState>, request: Value) -> Result<SearchQueryResponse, ApiError> {
    let req: SearchQueryRequest = parse(request)?;
    let core = state.core()?;
    run_plain(core, move |c| crate::service::search::search_query(&c, req)).await
}

#[tauri::command]
pub async fn trash_list(state: State<'_, AppState>, request: Value) -> Result<TrashListResponse, ApiError> {
    let req: TrashListRequest = parse(request)?;
    let core = state.core()?;
    run_plain(core, move |c| crate::service::trash::trash_list(&c, req)).await
}

#[tauri::command]
pub async fn trash_restore(state: State<'_, AppState>, request: Value) -> Result<TrashRestoreResponse, ApiError> {
    let req: TrashRestoreRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::trash::trash_restore(&c, req)).await
}

#[tauri::command]
pub async fn trash_purge(state: State<'_, AppState>, request: Value) -> Result<TrashPurgeResponse, ApiError> {
    let req: TrashPurgeRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::trash::trash_purge(&c, req)).await
}

#[tauri::command]
pub async fn trash_empty(state: State<'_, AppState>, request: Value) -> Result<TrashEmptyResponse, ApiError> {
    let req: TrashEmptyRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::trash::trash_empty(&c, req)).await
}

// ---------------------------------------------------------------------------
// Attachments
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn attachment_list(
    state: State<'_, AppState>,
    request: Value,
) -> Result<AttachmentListResponse, ApiError> {
    let req: ItemIdRequest = parse(request)?;
    let core = state.core()?;
    run_plain(core, move |c| crate::service::attachments::attachment_list(&c, req)).await
}

#[tauri::command]
pub async fn attachment_add(state: State<'_, AppState>, request: Value) -> Result<AttachmentDto, ApiError> {
    let req: AttachmentAddRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::attachments::attachment_add(&c, req)).await
}

#[tauri::command]
pub async fn attachment_remove(
    state: State<'_, AppState>,
    request: Value,
) -> Result<AttachmentRemoveResponse, ApiError> {
    let req: AttachmentRemoveRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::attachments::attachment_remove(&c, req)).await
}

#[tauri::command]
pub async fn attachment_read(
    state: State<'_, AppState>,
    request: Value,
) -> Result<AttachmentReadResponse, ApiError> {
    let req: AttachmentReadRequest = parse(request)?;
    let core = state.core()?;
    run_plain(core, move |c| crate::service::attachments::attachment_read(&c, req)).await
}

#[tauri::command]
pub async fn attachment_open(
    state: State<'_, AppState>,
    request: Value,
) -> Result<AttachmentOpenResponse, ApiError> {
    let req: AttachmentOpenRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::attachments::attachment_open(&c, req)).await
}

// ---------------------------------------------------------------------------
// Vault credentials
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn credential_list(
    state: State<'_, AppState>,
    request: Value,
) -> Result<CredentialListResponse, ApiError> {
    let req: CredentialListRequest = parse(request)?;
    let core = state.core()?;
    run_plain(core, move |c| crate::service::credentials::credential_list(&c, req)).await
}

#[tauri::command]
pub async fn credential_get(
    state: State<'_, AppState>,
    request: Value,
) -> Result<CredentialDetailDto, ApiError> {
    let req: ItemIdRequest = parse(request)?;
    let core = state.core()?;
    run_plain(core, move |c| crate::service::credentials::credential_get(&c, req)).await
}

#[tauri::command]
pub async fn credential_create(
    state: State<'_, AppState>,
    request: Value,
) -> Result<CredentialDetailDto, ApiError> {
    let req: CredentialCreateRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::credentials::credential_create(&c, req)).await
}

#[tauri::command]
pub async fn credential_update(
    state: State<'_, AppState>,
    request: Value,
) -> Result<CredentialDetailDto, ApiError> {
    let req: CredentialUpdateRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::credentials::credential_update(&c, req)).await
}

#[tauri::command]
pub async fn credential_reveal_field(
    state: State<'_, AppState>,
    request: Value,
) -> Result<RevealFieldResponse, ApiError> {
    let req: CredentialRevealFieldRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::credentials::credential_reveal_field(&c, req)).await
}

#[tauri::command]
pub async fn credential_copy_field(
    state: State<'_, AppState>,
    request: Value,
) -> Result<CopyFieldResponse, ApiError> {
    let req: CredentialCopyFieldRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::credentials::credential_copy_field(&c, req)).await
}

#[tauri::command]
pub async fn credential_delete(
    state: State<'_, AppState>,
    request: Value,
) -> Result<DeleteItemResponse, ApiError> {
    let req: CredentialDeleteRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::credentials::credential_delete(&c, req)).await
}

#[tauri::command]
pub async fn credential_complete_draft(
    state: State<'_, AppState>,
    request: Value,
) -> Result<CredentialDetailDto, ApiError> {
    let req: CredentialCompleteDraftRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::credentials::credential_complete_draft(&c, req)).await
}

#[tauri::command]
pub async fn credential_cancel_draft(
    state: State<'_, AppState>,
    request: Value,
) -> Result<CancelDraftResponse, ApiError> {
    let req: ItemIdRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::credentials::credential_cancel_draft(&c, req)).await
}

#[tauri::command]
pub async fn credential_history(
    state: State<'_, AppState>,
    request: Value,
) -> Result<CredentialHistoryResponse, ApiError> {
    let req: ItemIdRequest = parse(request)?;
    let core = state.core()?;
    run_plain(core, move |c| crate::service::credentials::credential_history(&c, req)).await
}

#[tauri::command]
pub async fn password_generate(
    state: State<'_, AppState>,
    request: Value,
) -> Result<PasswordGenerateResponse, ApiError> {
    let req: PasswordGenerateRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |_c| crate::service::credentials::password_generate(req)).await
}

// ---------------------------------------------------------------------------
// Backup
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn backup_status(state: State<'_, AppState>, request: Value) -> Result<BackupStatusResponse, ApiError> {
    let _req: EmptyRequest = parse(request)?;
    let core = state.core()?;
    run_plain(core, |c| crate::service::backup::backup_status(&c)).await
}

#[tauri::command]
pub async fn backup_create(state: State<'_, AppState>, request: Value) -> Result<BackupCreateResponse, ApiError> {
    let _req: EmptyRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, |c| crate::service::backup::create_backup(&c, crate::domain::BackupKind::Manual)).await
}

#[tauri::command]
pub async fn backup_list(state: State<'_, AppState>, request: Value) -> Result<BackupListResponse, ApiError> {
    let req: BackupListRequest = parse(request)?;
    let core = state.core()?;
    run_plain(core, move |c| crate::service::backup::backup_list(&c, req)).await
}

#[tauri::command]
pub async fn backup_settings_update(
    state: State<'_, AppState>,
    request: Value,
) -> Result<BackupStatusResponse, ApiError> {
    let req: BackupSettingsUpdateRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::backup::backup_settings_update(&c, req)).await
}

#[tauri::command]
pub async fn backup_restore_preview(
    state: State<'_, AppState>,
    request: Value,
) -> Result<RestorePreviewResponse, ApiError> {
    let req: BackupRestorePreviewRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::backup::backup_restore_preview(&c, req)).await
}

#[tauri::command]
pub async fn backup_restore_finalize(
    state: State<'_, AppState>,
    request: Value,
) -> Result<RestoreFinalizeResponse, ApiError> {
    let req: BackupRestoreFinalizeRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::backup::backup_restore_finalize(&c, req)).await
}

#[tauri::command]
pub async fn backup_restore_cancel(
    state: State<'_, AppState>,
    request: Value,
) -> Result<RestoreCancelResponse, ApiError> {
    let req: BackupRestoreCancelRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::backup::backup_restore_cancel(&c, req)).await
}

// ---------------------------------------------------------------------------
// AI
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn ai_config_get(state: State<'_, AppState>, request: Value) -> Result<AiConfigResponse, ApiError> {
    let _req: EmptyRequest = parse(request)?;
    let core = state.core()?;
    run_plain(core, |c| crate::service::ai::ai_config_get(&c)).await
}

#[tauri::command]
pub async fn ai_config_set(state: State<'_, AppState>, request: Value) -> Result<AiConfigResponse, ApiError> {
    let req: AiConfigSetRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::ai::ai_config_set(&c, req)).await
}

#[tauri::command]
pub async fn ai_test(state: State<'_, AppState>, request: Value) -> Result<AiTestResponse, ApiError> {
    let req: AiTestRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::ai::ai_test_with_request(&c, req)).await
}

#[tauri::command]
pub async fn ai_provider_list(
    state: State<'_, AppState>,
    request: Value,
) -> Result<AiProviderListResponse, ApiError> {
    let _req: EmptyRequest = parse(request)?;
    let core = state.core()?;
    run_plain(core, |c| crate::service::ai::ai_provider_list(&c)).await
}

#[tauri::command]
pub async fn ai_provider_upsert(
    state: State<'_, AppState>,
    request: Value,
) -> Result<AiProviderMutationResponse, ApiError> {
    let req: AiProviderUpsertRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::ai::ai_provider_upsert(&c, req)).await
}

#[tauri::command]
pub async fn ai_provider_delete(
    state: State<'_, AppState>,
    request: Value,
) -> Result<AiProviderDeleteResponse, ApiError> {
    let req: AiProviderDeleteRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::ai::ai_provider_delete(&c, req)).await
}

#[tauri::command]
pub async fn ai_provider_activate(
    state: State<'_, AppState>,
    request: Value,
) -> Result<AiProviderMutationResponse, ApiError> {
    let req: AiProviderActivateRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::ai::ai_provider_activate(&c, req)).await
}

#[tauri::command]
pub async fn ai_models_fetch(
    state: State<'_, AppState>,
    request: Value,
) -> Result<AiModelsFetchResponse, ApiError> {
    let req: AiModelsFetchRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::ai::ai_models_fetch(&c, req)).await
}

#[tauri::command]
pub async fn ai_chat(
    state: State<'_, AppState>,
    request: Value,
) -> Result<AiChatResponse, ApiError> {
    let req: AiChatRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::ai::ai_chat(&c, req)).await
}

#[tauri::command]
pub async fn ai_preview_create(
    state: State<'_, AppState>,
    request: Value,
) -> Result<AiPreviewResponse, ApiError> {
    let req: AiPreviewCreateRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::ai::ai_preview_create(&c, req)).await
}

#[tauri::command]
pub async fn ai_send_confirmed(
    state: State<'_, AppState>,
    request: Value,
) -> Result<AiSuggestionResponse, ApiError> {
    let req: AiSendConfirmedRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::ai::ai_send_confirmed(&c, req)).await
}

#[tauri::command]
pub async fn ai_preview_cancel(
    state: State<'_, AppState>,
    request: Value,
) -> Result<AiPreviewCancelResponse, ApiError> {
    let req: AiPreviewCancelRequest = parse(request)?;
    let core = state.core()?;
    run_plain(core, move |c| crate::service::ai::ai_preview_cancel(&c, req)).await
}

#[tauri::command]
pub async fn ai_apply_suggestion(
    state: State<'_, AppState>,
    request: Value,
) -> Result<AiApplyResponse, ApiError> {
    let req: AiApplySuggestionRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::ai::ai_apply_suggestion(&c, req)).await
}

#[tauri::command]
pub async fn ai_log_list(state: State<'_, AppState>, request: Value) -> Result<AiLogListResponse, ApiError> {
    let req: AiLogListRequest = parse(request)?;
    let core = state.core()?;
    run_plain(core, move |c| crate::service::ai::ai_log_list(&c, req)).await
}

#[tauri::command]
pub async fn ai_log_clear(state: State<'_, AppState>, request: Value) -> Result<AiLogClearResponse, ApiError> {
    let _req: EmptyRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, |c| crate::service::ai::ai_log_clear(&c)).await
}

// ---------------------------------------------------------------------------
// MCP admin
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn mcp_connection_list(
    state: State<'_, AppState>,
    request: Value,
) -> Result<McpConnectionListResponse, ApiError> {
    let _req: EmptyRequest = parse(request)?;
    let core = state.core()?;
    run_plain(core, |c| crate::service::mcp::mcp_connection_list(&c)).await
}

#[tauri::command]
pub async fn mcp_connection_create(
    state: State<'_, AppState>,
    request: Value,
) -> Result<McpConnectionCreateResponse, ApiError> {
    let req: McpConnectionCreateRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::mcp::mcp_connection_create(&c, req)).await
}

#[tauri::command]
pub async fn mcp_connection_update(
    state: State<'_, AppState>,
    request: Value,
) -> Result<McpConnectionDto, ApiError> {
    let req: McpConnectionUpdateRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::mcp::mcp_connection_update(&c, req)).await
}

#[tauri::command]
pub async fn mcp_connection_revoke(
    state: State<'_, AppState>,
    request: Value,
) -> Result<McpConnectionDto, ApiError> {
    let req: McpConnectionIdRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::mcp::mcp_connection_revoke(&c, req)).await
}

#[tauri::command]
pub async fn mcp_audit_list(
    state: State<'_, AppState>,
    request: Value,
) -> Result<McpAuditListResponse, ApiError> {
    let req: McpAuditListRequest = parse(request)?;
    let core = state.core()?;
    run_plain(core, move |c| crate::service::audit::mcp_audit_list(&c, req)).await
}

#[tauri::command]
pub async fn mcp_audit_clear(
    state: State<'_, AppState>,
    request: Value,
) -> Result<McpAuditClearResponse, ApiError> {
    let req: McpAuditClearRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::audit::mcp_audit_clear(&c, req)).await
}

#[tauri::command]
pub async fn mcp_audit_settings_update(
    state: State<'_, AppState>,
    request: Value,
) -> Result<McpAuditSettingsResponse, ApiError> {
    let req: McpAuditSettingsUpdateRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::audit::mcp_audit_settings_update(&c, req)).await
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn export_preview(
    state: State<'_, AppState>,
    request: Value,
) -> Result<ExportPreviewResponse, ApiError> {
    let req: ExportPreviewRequest = parse(request)?;
    let core = state.core()?;
    run_plain(core, move |c| crate::service::export::export_preview(&c, req)).await
}

#[tauri::command]
pub async fn export_run(state: State<'_, AppState>, request: Value) -> Result<ExportRunResponse, ApiError> {
    let req: ExportRunRequest = parse(request)?;
    let core = state.core()?;
    run_cmd(core, move |c| crate::service::export::export_run(&c, req)).await
}
