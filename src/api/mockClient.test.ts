import { beforeEach, describe, expect, it } from 'vitest';
import { mockClient } from './mockClient';
import { t } from '@/i18n';
import { useVaultStore } from '@/stores/vault';

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

beforeEach(async () => {
  // Make sure each test starts from a known vault state (the demo password always works in mock mode).
  await mockClient.vaultUnlock({ masterPassword: 'test-master-password' }).catch(() => undefined);
});

describe('mockClient (browser walkthrough backend)', () => {
  it('locks the vault by default and enforces VAULT_LOCKED until test-master-password unlocks it', async () => {
    await mockClient.vaultLock();
    await expect(mockClient.credentialList({})).rejects.toMatchObject({ code: 'VAULT_LOCKED' });
    await expect(mockClient.credentialRevealField({ id: 'cred-1', field: 'password' })).rejects.toMatchObject({
      code: 'VAULT_LOCKED',
    });
    await expect(mockClient.credentialCopyField({ id: 'cred-1', field: 'password' })).rejects.toMatchObject({
      code: 'VAULT_LOCKED',
    });

    await expect(mockClient.vaultUnlock({ masterPassword: 'wrong-password' })).rejects.toMatchObject({
      code: 'UNLOCK_FAILED',
    });
    const status = await mockClient.vaultUnlock({ masterPassword: 'test-master-password' });
    expect(status.locked).toBe(false);
    expect(status.autoLockAt).toBeTruthy();

    const list = await mockClient.credentialList({});
    expect(list.items.length).toBeGreaterThan(0);
    const revealed = await mockClient.credentialRevealField({ id: 'cred-1', field: 'password' });
    expect(revealed.value.length).toBeGreaterThan(0);
    const copied = await mockClient.credentialCopyField({ id: 'cred-1', field: 'password' });
    expect(Date.parse(copied.clearsAt)).toBeGreaterThan(Date.now());

    const created = await mockClient.credentialCreate({
      kind: 'website',
      serviceName: 'Mock Test Site',
      username: 'tester',
      secrets: [{ field: 'password', value: 'Synthetic-Mock-Value-1' }],
    });
    expect(created.credential.secretFields.find((field) => field.field === 'password')?.isSet).toBe(true);
    expect(JSON.stringify(created)).not.toContain('Synthetic-Mock-Value-1');
    const revealCreated = await mockClient.credentialRevealField({ id: created.credential.id, field: 'password' });
    expect(revealCreated.value).toBe('Synthetic-Mock-Value-1');
    await mockClient.credentialUpdate({
      id: created.credential.id,
      kind: 'website',
      serviceName: 'Mock Test Site',
      username: 'tester',
      secrets: [{ field: 'password', value: 'Synthetic-Mock-Value-2' }],
    });
    const history = await mockClient.credentialHistory(created.credential.id);
    expect(history.history[0]?.fields).toContain('password');
  });

  it('hides credential drafts while locked and exposes them only after unlock', async () => {
    await mockClient.vaultLock();
    const lockedDrafts = await mockClient.draftList({ kind: 'credential' });
    expect(lockedDrafts.hasDrafts).toBe(true);
    expect(lockedDrafts.locked).toBe(true);
    expect(lockedDrafts.items).toBeUndefined();
    await expect(mockClient.credentialDraftGet({ id: 'draft-cred-1' })).rejects.toMatchObject({ code: 'VAULT_LOCKED' });

    await mockClient.vaultUnlock({ masterPassword: 'test-master-password' });
    const unlockedDrafts = await mockClient.draftList({ kind: 'credential' });
    expect(unlockedDrafts.locked).toBe(false);
    expect((unlockedDrafts.items ?? []).length).toBeGreaterThan(0);
    const draft = await mockClient.credentialDraftGet({ id: 'draft-cred-1' });
    expect(draft.draft.serviceName).toBe('Notion');
    const completed = await mockClient.credentialDraftComplete({
      id: 'draft-cred-1',
      kind: draft.draft.kind,
      serviceName: draft.draft.serviceName,
      username: draft.draft.username,
      url: draft.draft.url,
      secrets: [{ field: 'password', value: 'Synthetic-Draft-Value' }],
    });
    expect(completed.credential.serviceName).toBe('Notion');
    await expect(mockClient.credentialDraftGet({ id: 'draft-cred-1' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('simulates notes autosave versions and VERSION_CONFLICT', async () => {
    const created = await mockClient.noteCreate({ title: '测试笔记', bodyMd: '初始正文' });
    expect(created.version).toBe(1);
    const updated = await mockClient.noteUpdate({
      id: created.note.id,
      title: '测试笔记 2',
      bodyMd: '更新后的正文',
      version: created.version,
    });
    expect(updated.version).toBe(2);
    await expect(
      mockClient.noteUpdate({ id: created.note.id, title: '过期版本', version: 1 }),
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });

    const versions = await mockClient.noteVersions(created.note.id);
    expect(versions.versions.length).toBeGreaterThanOrEqual(2);
    const oldest = versions.versions[versions.versions.length - 1];
    expect(oldest).toBeDefined();
    const restored = await mockClient.noteVersionRestore({ id: created.note.id, versionId: oldest!.id });
    expect(restored.note.title).toBe('测试笔记');
  });

  it('simulates duplicate software detection without merging and draft confirm/discard', async () => {
    const duplicate = await mockClient.softwareCheckDuplicate({ name: 'davinci resolve' });
    expect(duplicate.duplicates.length).toBeGreaterThan(0);
    expect(duplicate.duplicates[0]?.name).toBe('DaVinci Resolve');
    expect(duplicate.duplicates[0]?.matchedBy).toBe('name');

    const created = await mockClient.softwareCreate({ name: 'Unique Mock App', website: 'https://unique.example' });
    expect(created.software.status).toBe('want');
    const updated = await mockClient.softwareUpdate({
      id: created.software.id,
      status: 'using',
      version: created.software.version,
    });
    expect(updated.software.status).toBe('using');
    await expect(
      mockClient.softwareUpdate({ id: created.software.id, status: 'using', version: created.software.version }),
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });

    const drafts = await mockClient.draftList({ kind: 'software' });
    expect((drafts.items ?? []).length).toBeGreaterThan(0);
    const draftId = drafts.items![0]!.id;
    await mockClient.draftConfirm({ kind: 'software', id: draftId });
    const confirmed = await mockClient.softwareGet(draftId);
    expect(confirmed.software.isDraft).toBe(false);
  });

  it('searches non-secret fields and marks vault results as skipped while locked', async () => {
    await mockClient.vaultLock();
    const lockedResult = await mockClient.searchQuery({ q: 'GitHub' });
    expect(lockedResult.vaultSkipped).toBe(true);
    expect(lockedResult.groups.some((group) => group.type === 'credential')).toBe(false);

    await mockClient.vaultUnlock({ masterPassword: 'test-master-password' });
    const unlockedResult = await mockClient.searchQuery({ q: 'GitHub' });
    expect(unlockedResult.vaultSkipped).toBe(false);
    const credentialGroup = unlockedResult.groups.find((group) => group.type === 'credential');
    expect(credentialGroup?.hits[0]?.title).toBe('GitHub');
    // Secrets are never searchable.
    const secretSearch = await mockClient.searchQuery({ q: 'Synthetic-Mock-Value-1' });
    expect(secretSearch.total).toBe(0);
  });

  it('AI prepare returns backend messages, requires explicit private consent, and cancels sends', async () => {
    await expect(
      mockClient.aiPrepare({ feature: 'summary', itemId: 'note-secret-demo', fields: ['title', 'body'], allowPrivate: false }),
    ).rejects.toMatchObject({ code: 'AI_BLOCKED_SECRET' });

    await expect(
      mockClient.aiPrepare({ feature: 'summary', itemId: 'note-3', fields: ['title', 'body'], allowPrivate: false }),
    ).rejects.toMatchObject({ code: 'AI_PRIVATE_CONSENT_REQUIRED' });
    const privatePrepare = await mockClient.aiPrepare({
      feature: 'summary',
      itemId: 'note-3',
      fields: ['title', 'body'],
      allowPrivate: true,
    });
    expect(privatePrepare.messages.map((message) => message.role)).toEqual(['system', 'user']);
    expect(privatePrepare.totalChars).toBeGreaterThan(0);
    expect(privatePrepare.warnings.length).toBeGreaterThan(0);
    expect(privatePrepare.fieldNames).toEqual(['title', 'body']);

    const prepare = await mockClient.aiPrepare({ feature: 'summary', itemId: 'note-1', fields: ['title', 'body'], allowPrivate: false });
    expect(prepare.messages.map((message) => message.role)).toEqual(['system', 'user']);
    expect(prepare.messages[1].content).toContain('周会记录');
    expect(prepare.totalChars).toBe(prepare.messages.reduce((sum, message) => sum + message.content.length, 0));
    expect(prepare.warnings.length).toBeGreaterThan(0);
    const sent = await mockClient.aiSend({ prepareId: prepare.prepareId });
    expect(sent.result.summary).toBeTruthy();
    const logs = await mockClient.aiLogList();
    expect(logs.logs.length).toBeGreaterThan(0);
    expect(JSON.stringify(logs.logs)).not.toContain('周会记录');

    const cancelPrepare = await mockClient.aiPrepare({ feature: 'todos', itemId: 'note-1', fields: ['body'], allowPrivate: false });
    const pending = mockClient.aiSend({ prepareId: cancelPrepare.prepareId });
    await sleep(60);
    await mockClient.aiCancel({ prepareId: cancelPrepare.prepareId });
    await expect(pending).rejects.toMatchObject({ code: 'AI_CANCELLED' });
  });

  it('creates AI tag candidates only when ai_apply_suggestion applies them (R10) and applies decomposed fields (R9)', async () => {
    const tagsBefore = (await mockClient.tagList()).tags.map((tag) => tag.name);
    const prep = await mockClient.aiPrepare({ feature: 'tags', itemId: 'note-1', fields: ['title', 'body'], allowPrivate: false });
    const sent = await mockClient.aiSend({ prepareId: prep.prepareId });
    const candidates = sent.result.tags ?? [];
    const missing = candidates.find((candidate) => candidate.tagId.startsWith('name:'));
    expect(missing).toBeDefined();
    // R10: suggesting a tag must not create it before the user applies.
    expect(tagsBefore).not.toContain(missing!.name);
    expect((await mockClient.tagList()).tags.map((tag) => tag.name)).not.toContain(missing!.name);

    const noteBefore = await mockClient.noteGet('note-1');
    const applied = await mockClient.aiApplySuggestion({
      suggestionId: sent.result.id,
      itemId: 'note-1',
      baseVersion: noteBefore.note.version,
      addTags: [missing!.name],
    });
    expect(applied.appliedFields).toContain('addTags');
    expect((await mockClient.tagList()).tags.map((tag) => tag.name)).toContain(missing!.name);
    expect(applied.note?.note.tagIds.length).toBeGreaterThan(noteBefore.note.tagIds.length);

    // R9: decomposed apply for title/summary/todos updates the note and marks AI edit.
    const beforeText = await mockClient.noteGet('note-1');
    const textApplied = await mockClient.aiApplySuggestion({
      suggestionId: sent.result.id,
      itemId: 'note-1',
      baseVersion: beforeText.note.version,
      title: 'AI 整理标题',
      appendSummary: 'AI 摘要内容',
      appendTodos: ['待办 A', '待办 B'],
    });
    expect(textApplied.appliedFields).toEqual(['title', 'appendSummary', 'appendTodos']);
    expect(textApplied.note?.note.title).toBe('AI 整理标题');
    expect(textApplied.note?.note.bodyMd).toContain('AI 摘要内容');
    expect(textApplied.note?.note.bodyMd).toContain('- [ ] 待办 A');
    expect(textApplied.note?.note.aiEditedAt).toBeTruthy();
  });

  it('AI config mirrors the OpenAI-compatible contract: endpoint normalization, key redaction, host-change clearing, clearApiKey and ai_test', async () => {
    const initial = await mockClient.aiSettingsGet();
    expect(initial).toMatchObject({
      enabled: true,
      provider: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      keySet: true,
      apiKeyPresent: true,
      hasConfig: true,
    });

    const saved = await mockClient.aiSettingsSet({
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1/chat/completions/',
      model: 'deepseek-chat',
      apiKey: 'sk-mock-secret-1234',
    });
    expect(saved.baseUrl).toBe('https://api.deepseek.com/v1');
    expect(saved.apiKeyPresent).toBe(true);
    expect(saved.keyLast4).toBe('1234');
    expect(JSON.stringify(saved)).not.toContain('sk-mock-secret-1234');

    // Switching hosts without a new key clears the stored key.
    const moved = await mockClient.aiSettingsSet({
      provider: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
    });
    expect(moved.apiKeyPresent).toBe(false);
    expect(moved.enabled).toBe(false);
    await expect(mockClient.aiTest()).rejects.toMatchObject({ code: 'AI_NOT_CONFIGURED' });

    // Address validation mirrors the backend.
    await expect(
      mockClient.aiSettingsSet({ provider: 'openai', baseUrl: 'ftp://bad.example', model: 'gpt-4o-mini' }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(
      mockClient.aiSettingsSet({ provider: 'openai', baseUrl: '', model: 'gpt-4o-mini' }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });

    // Re-enter key (pasting the full endpoint normalizes to the base URL) and test the connection.
    const rekeyed = await mockClient.aiSettingsSet({
      provider: 'openai',
      baseUrl: 'https://api.openai.com/v1/chat/completions',
      model: 'gpt-4o-mini',
      apiKey: 'sk-mock-secret-5678',
    });
    expect(rekeyed.baseUrl).toBe('https://api.openai.com/v1');
    expect(rekeyed.apiKeyPresent).toBe(true);
    const tested = await mockClient.aiTest();
    expect(tested).toMatchObject({ ok: true, errorCode: null });
    const logs = await mockClient.aiLogList();
    expect(logs.logs.some((entry) => entry.feature === 'connection_test')).toBe(true);
    expect(JSON.stringify(logs)).not.toContain('sk-mock-secret-5678');

    // Clear key (the contract-supported delete capability).
    const cleared = await mockClient.aiSettingsSet({
      provider: rekeyed.provider,
      baseUrl: rekeyed.baseUrl,
      model: rekeyed.model,
      clearApiKey: true,
    });
    expect(cleared.apiKeyPresent).toBe(false);
    expect(cleared.keySet).toBe(false);
    expect(JSON.stringify(localStorage)).not.toContain('sk-mock-secret-5678');

    // Restore the default walkthrough configuration for later tests.
    await mockClient.aiSettingsSet({
      provider: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      apiKey: 'mock-restore-key-9f3a',
    });
  });

  it('export preview/run use explicit scopes and per-item private authorization (R6)', async () => {
    const all = await mockClient.exportPreview({ scope: { kind: 'allOrdinary' }, includePrivateItemIds: [] });
    expect(all.planId).toBeTruthy();
    expect(all.itemsCount).toBeGreaterThan(0);
    expect(all.excludedPrivateCount).toBeGreaterThan(0);
    const notes = await mockClient.itemList({ type: 'note', limit: 200 });
    const privateItem = notes.items.find((item) => item.effectiveSensitivity === 'private');
    expect(privateItem).toBeDefined();
    const included = await mockClient.exportPreview({
      scope: { kind: 'allOrdinary' },
      includePrivateItemIds: [privateItem!.id],
    });
    expect(included.itemsCount).toBe(all.itemsCount + 1);
    expect(included.excludedPrivateCount).toBe(all.excludedPrivateCount - 1);

    const scopeFolder = await mockClient.folderCreate({ module: 'note', parentId: null, name: 'Scope Folder', sensitivity: null });
    await mockClient.noteCreate({ title: 'Scope Note', folderId: scopeFolder.folder.id });
    const folderPlan = await mockClient.exportPreview({
      scope: { kind: 'folder', folderId: scopeFolder.folder.id },
      includePrivateItemIds: [],
    });
    expect(folderPlan.itemsCount).toBe(1);

    const singlePlan = await mockClient.exportPreview({
      scope: { kind: 'items', itemIds: ['note-1'] },
      includePrivateItemIds: [],
    });
    expect(singlePlan.itemsCount).toBe(1);
    expect(singlePlan.planId).toBeTruthy();

    await expect(
      mockClient.exportPreview({ scope: { kind: 'items', itemIds: [] }, includePrivateItemIds: [] }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(
      mockClient.exportPreview({ scope: { kind: 'folder', folderId: 'missing-folder' }, includePrivateItemIds: [] }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    const singleExport = await mockClient.noteExportMarkdown('note-1', 'D:\\out\\single', false);
    expect(singleExport.path).toBe('D:\\out\\single');
    await expect(mockClient.noteExportMarkdown(privateItem!.id, 'D:\\out\\private', false)).rejects.toMatchObject({
      code: 'VALIDATION',
    });
    const privateExport = await mockClient.noteExportMarkdown(privateItem!.id, 'D:\\out\\private', true);
    expect(privateExport.path).toBe('D:\\out\\private');

    const run = await mockClient.exportRun({ planId: singlePlan.planId, targetDir: 'D:\\out\\run' });
    expect(run).toMatchObject({ path: 'D:\\out\\run', itemsCount: 1 });
    // A consumed plan cannot be reused.
    await expect(mockClient.exportRun({ planId: singlePlan.planId, targetDir: 'D:\\out\\run2' })).rejects.toMatchObject({
      code: 'EXPORT_PLAN_NOT_FOUND',
    });
    await expect(mockClient.exportRun({ planId: 'missing-plan', targetDir: 'D:\\out\\run3' })).rejects.toMatchObject({
      code: 'EXPORT_PLAN_NOT_FOUND',
    });

    // Preview -> item changes -> stale plan is rejected instead of silently exporting new content.
    const staleNote = await mockClient.noteCreate({ title: 'Stale Note' });
    const stalePlan = await mockClient.exportPreview({
      scope: { kind: 'items', itemIds: [staleNote.note.id] },
      includePrivateItemIds: [],
    });
    await mockClient.noteUpdate({
      id: staleNote.note.id,
      title: 'Stale Note Updated',
      version: staleNote.note.version,
    });
    await expect(mockClient.exportRun({ planId: stalePlan.planId, targetDir: 'D:\\out\\stale' })).rejects.toMatchObject({
      code: 'EXPORT_PLAN_STALE',
    });
  });

  it('simulates backup drill success, wrong password, and corrupt backup errors', async () => {
    const list = await mockClient.backupList();
    const good = list.backups.find((backup) => backup.verified);
    const corrupt = list.backups.find((backup) => !backup.verified);
    expect(good).toBeDefined();
    expect(corrupt).toBeDefined();

    await expect(
      mockClient.backupDrill({ backupId: good!.id, masterPassword: 'wrong-password' }),
    ).rejects.toMatchObject({ code: 'BACKUP_WRONG_PASSWORD' });
    await expect(
      mockClient.backupDrill({ backupId: corrupt!.id, masterPassword: 'test-master-password' }),
    ).rejects.toMatchObject({ code: 'BACKUP_CORRUPT' });
    const result = await mockClient.backupDrill({ backupId: good!.id, masterPassword: 'test-master-password' });
    expect(result.ok).toBe(true);
    expect(result.counts.notes).toBeGreaterThan(0);
    expect(result.counts.attachments).toBeGreaterThanOrEqual(0);
    expect(result.attachmentsVerified).toBe(true);
    expect(Array.isArray(result.warnings)).toBe(true);
    expect(result).not.toHaveProperty('linksCount');
    const created = await mockClient.backupNow();
    expect(created.id).toBeTruthy();
    expect(created.verified).toBe(true);
    expect(created.schemaVersion).toBeUndefined();
  });

  it('simulates trash restore with FOLDER_MISSING, purge, capture drafts, settings conflicts, and agents', async () => {
    const trash = await mockClient.trashList();
    const missingFolderItem = trash.items.find((item) => item.folderMissing);
    expect(missingFolderItem).toBeDefined();
    await expect(mockClient.trashRestore({ id: missingFolderItem!.id })).rejects.toMatchObject({
      code: 'FOLDER_MISSING',
    });
    await mockClient.trashRestore({ id: missingFolderItem!.id, folderId: 'folder-work' });

    await mockClient.captureDraftSave({
      draft: {
        kind: 'note',
        title: '捕获草稿',
        bodyMd: '正文',
        folderId: 'folder-inbox',
        tagIds: [],
        softwareName: '',
        website: '',
        purpose: '',
        status: 'want',
      },
    });
    const capture = await mockClient.captureDraftGet();
    expect(capture.draft?.title).toBe('捕获草稿');
    await mockClient.captureDraftClear();
    expect((await mockClient.captureDraftGet()).draft).toBeNull();

    await expect(mockClient.settingsSet({ patch: { captureShortcut: 'Ctrl+K' } })).rejects.toMatchObject({
      code: 'SHORTCUT_CONFLICT',
    });
    const updatedSettings = await mockClient.settingsSet({ patch: { captureShortcut: 'Ctrl+Alt+X', autoLockMinutes: 10 } });
    expect(updatedSettings.captureShortcut).toBe('Ctrl+Alt+X');
    expect(updatedSettings.autoLockMinutes).toBe(10);
    await mockClient.settingsSet({ patch: { autoLockMinutes: 5 } });

    const createdAgent = await mockClient.agentCreate({
      name: 'Mock Agent',
      tools: ['note_create'],
      folderIds: ['folder-inbox'],
      expiresInDays: 30,
    });
    expect(createdAgent.token.length).toBeGreaterThan(10);
    const agents = await mockClient.agentList();
    expect(JSON.stringify(agents)).not.toContain(createdAgent.token);
    await mockClient.agentRevoke({ id: createdAgent.agent.id });
    await expect(mockClient.agentUpdate({ id: createdAgent.agent.id, tools: ['note_create'] })).rejects.toMatchObject({
      code: 'VALIDATION',
    });
  });

  it('mirrors contract lock shapes, contract gaps, folder move semantics, and favorite support', async () => {
    await mockClient.vaultUnlock({ masterPassword: 'test-master-password' }).catch(() => undefined);
    await mockClient.vaultLock();

    expect((await mockClient.searchQuery({ q: '周会' })).vaultSkipped).toBe(true);
    expect((await mockClient.searchQuery({ q: '周会', types: ['note'] })).vaultSkipped).toBe(false);
    expect(await mockClient.linkList({ itemId: 'sw-1' })).toMatchObject({
      notes: [],
      credentials: [],
      credentialsLocked: true,
      hasLocked: true,
      lockedCount: null,
    });
    await expect(mockClient.trashPurge({ id: 'cred-trash-1' })).rejects.toMatchObject({ code: 'VAULT_LOCKED' });
    await expect(mockClient.trashEmpty()).rejects.toMatchObject({ code: 'VAULT_LOCKED' });

    await mockClient.vaultUnlock({ masterPassword: 'test-master-password' });
    await expect(
      mockClient.backupRestore({ backupId: 'backup-20261215-0400', masterPassword: 'test-master-password' }),
    ).rejects.toMatchObject({ code: 'BACKUP_TARGET_NOT_EMPTY' });
    await expect(mockClient.backupDelete({ id: 'backup-20261215-0400' })).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
    });
    await expect(mockClient.openExternal({ url: 'file:///C:/secret.txt' })).rejects.toMatchObject({
      code: 'EXTERNAL_URL_BLOCKED',
    });
    await expect(mockClient.openExternal({ url: 'mailto:a@b.com' })).rejects.toMatchObject({
      code: 'EXTERNAL_URL_BLOCKED',
    });

    const before = (await mockClient.credentialList({})).items.find((item) => item.serviceName === 'Steam');
    expect(before?.favorite).toBe(false);
    await mockClient.credentialUpdate({ id: before!.id, kind: 'app', serviceName: 'Steam', favorite: true });
    const after = (await mockClient.credentialList({})).items.find((item) => item.id === before!.id);
    expect(after?.favorite).toBe(true);
    expect((await mockClient.credentialList({ favorite: true })).items.map((item) => item.id)).toContain(before!.id);
    expect((await mockClient.credentialList({ favorite: false })).items.map((item) => item.id)).not.toContain(before!.id);
    const createdFav = await mockClient.credentialCreate({
      kind: 'website',
      serviceName: 'Favorite Site',
      favorite: true,
    });
    expect(createdFav.credential.favorite).toBe(true);

    expect((await mockClient.noteCreate({ title: '   ' })).note.title).toBe(t('notes.untitled'));

    const folder = await mockClient.folderCreate({ module: 'note', parentId: null, name: 'Contract Folder', sensitivity: null });
    const child = await mockClient.folderCreate({
      module: 'note',
      parentId: folder.folder.id,
      name: 'Child Folder',
      sensitivity: null,
    });
    const note = await mockClient.noteCreate({ title: 'Folder Note', folderId: folder.folder.id });
    const deleted = await mockClient.folderDelete(folder.folder.id);
    expect(deleted.trashedCount).toBeGreaterThanOrEqual(1);
    expect((await mockClient.noteGet(note.note.id)).note.folderId).toBeNull();
    const tree = await mockClient.folderList({ module: 'note' });
    const flat: { id: string; parentId: string | null }[] = [];
    const walk = (nodes: typeof tree.folders) => {
      for (const node of nodes) {
        flat.push({ id: node.id, parentId: node.parentId });
        walk(node.children);
      }
    };
    walk(tree.folders);
    expect(flat.find((item) => item.id === child.folder.id)?.parentId).toBeNull();
    expect(flat.find((item) => item.id === folder.folder.id)).toBeUndefined();
  });

  it('credential_list filters before pagination and returns the filtered total (K4/K5)', async () => {
    await mockClient.vaultUnlock({ masterPassword: 'test-master-password' }).catch(() => undefined);

    const wifiFav = await mockClient.credentialCreate({
      kind: 'wifi',
      serviceName: 'Office WiFi',
      favorite: true,
    });
    const wifiPlain = await mockClient.credentialCreate({
      kind: 'wifi',
      serviceName: 'Cafe WiFi',
      favorite: false,
    });
    await mockClient.credentialCreate({ kind: 'website', serviceName: 'Newest Site 1' });
    await mockClient.credentialCreate({ kind: 'website', serviceName: 'Newest Site 2' });

    // Unfiltered page 1 (limit 2) contains the newest websites; the WiFi items are on page 2.
    const unfilteredPage1 = await mockClient.credentialList({ limit: 2 });
    expect(unfilteredPage1.items).toHaveLength(2);
    expect(unfilteredPage1.total).toBeGreaterThan(2);
    expect(unfilteredPage1.nextCursor).toBe('2');
    expect(unfilteredPage1.items.map((item) => item.kind)).not.toContain('wifi');
    const unfilteredPage2 = await mockClient.credentialList({ limit: 2, cursor: '2' });
    const page2Ids = unfilteredPage2.items.map((item) => item.id);
    expect(page2Ids).toContain(wifiFav.credential.id);
    expect(page2Ids).toContain(wifiPlain.credential.id);

    // K5: an item that only appeared on page 2 unfiltered is on page 1 after server-side kind filter.
    const wifiFirstPage = await mockClient.credentialList({ kind: 'wifi', limit: 2 });
    expect(wifiFirstPage.items.map((item) => item.id)).toEqual(
      expect.arrayContaining([wifiFav.credential.id, wifiPlain.credential.id]),
    );
    expect(wifiFirstPage.items.every((item) => item.kind === 'wifi')).toBe(true);
    expect(wifiFirstPage.total).toBeGreaterThanOrEqual(2);
    expect(wifiFirstPage.total).toBeLessThan(unfilteredPage1.total);

    // K5: combined kind + favorite filter.
    const combined = await mockClient.credentialList({ kind: 'wifi', favorite: true, limit: 2 });
    expect(combined.items.map((item) => item.id)).toEqual([wifiFav.credential.id]);
    expect(combined.total).toBe(1);
    expect(combined.nextCursor).toBeNull();

    // K5: clearing filters restores the full unfiltered list and page 1.
    const cleared = await mockClient.credentialList({ limit: 2 });
    expect(cleared.items.map((item) => item.id)).toEqual(unfilteredPage1.items.map((item) => item.id));
    expect(cleared.total).toBe(unfilteredPage1.total);
    expect(cleared.nextCursor).toBe('2');
  });

  it('exposes browser-walkthrough capabilities and unlocks the vault store after workspaceCreate (R7, R11)', async () => {
    expect(mockClient.capabilities).toEqual({
      credentialExtraFields: true,
      credentialCustomFields: true,
      credentialFavorite: true,
      credentialSoftwareAssociation: true,
      credentialKinds: ['website', 'app', 'wifi', 'api', 'server', 'license', 'secure_note'],
    });
    useVaultStore.setState({ locked: true, autoLockAt: null, retryAfterMs: 0 });
    await mockClient.workspaceCreate({ masterPassword: 'new-test-master-password' });
    expect(useVaultStore.getState().locked).toBe(false);
  });
});
