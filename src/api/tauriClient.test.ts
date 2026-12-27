import { beforeEach, describe, expect, it, vi } from 'vitest';
import { tauriClient } from './tauriClient';
import { errorMessage } from './errors';
import { useVaultStore } from '@/stores/vault';
import { kindLabel, secretFieldsForKind, visibleMetaFields } from '@/features/vault/vaultFields';

const { invokeMock, openUrlMock, revealItemInDirMock, openDialogMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  openUrlMock: vi.fn(),
  revealItemInDirMock: vi.fn(),
  openDialogMock: vi.fn(),
}));

vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: openUrlMock, revealItemInDir: revealItemInDirMock }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: openDialogMock }));

function backendNote(overrides: Record<string, unknown> = {}) {
  return {
    id: 'note-1',
    title: '标题',
    markdownBody: '正文',
    folderId: null,
    explicitSensitivity: null,
    effectiveSensitivity: 'normal',
    favorite: false,
    pinned: false,
    archived: false,
    sourceKind: 'user',
    sourceConnectionId: null,
    aiModified: false,
    createdAt: '2026-12-15T10:00:00.000Z',
    updatedAt: '2026-12-15T10:00:00.000Z',
    version: 1,
    tags: [{ id: 'tag-1', name: '工作', itemCount: 2 }],
    attachments: [],
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  openUrlMock.mockResolvedValue(undefined);
  revealItemInDirMock.mockResolvedValue(undefined);
  openDialogMock.mockResolvedValue(null);
});

describe('tauriClient adapter (backend IPC contract v1.0)', () => {
  it('uses invoke(command, { request }) and maps app_bootstrap / vault_status / unlock errors', async () => {
    invokeMock.mockImplementation(async (command: string, args: any) => {
      if (command === 'app_bootstrap') {
        return { schemaVersion: 1, appVersion: '0.1.0', workspacePath: 'D:\\ws', settings: {} };
      }
      if (command === 'vault_status') return { vaultState: 'locked', autoLockAt: null, retryAfterMs: 0 };
      if (command === 'vault_unlock') {
        if (args.request.masterPassword === 'test-master-password') {
          return { vaultState: 'unlocked', autoLockAt: '2026-12-15T11:00:00.000Z', retryAfterMs: null };
        }
        throw { code: 'MASTER_PASSWORD_INCORRECT', message: 'bad', retryable: true };
      }
      return {};
    });

    const app = await tauriClient.appStatus();
    expect(app).toMatchObject({ workspaceExists: true, schemaVersion: 1, appVersion: '0.1.0' });
    expect(invokeMock).toHaveBeenCalledWith('app_bootstrap', { request: {} });

    await expect(tauriClient.vaultUnlock({ masterPassword: 'wrong' })).rejects.toMatchObject({ code: 'UNLOCK_FAILED' });
    const unlocked = await tauriClient.vaultUnlock({ masterPassword: 'test-master-password' });
    expect(unlocked.locked).toBe(false);
    expect(unlocked.autoLockAt).toBe('2026-12-15T11:00:00.000Z');
  });

  it('maps note_get / note_create / note_save + note_update_meta', async () => {
    invokeMock.mockImplementation(async (command: string, args: any) => {
      if (command === 'note_get') return backendNote();
      if (command === 'note_create') {
        expect(args.request.title).toBe('新笔记');
        expect(args.request.markdownBody).toBe('正文');
        return backendNote({ id: 'note-new', title: args.request.title, markdownBody: args.request.markdownBody });
      }
      if (command === 'note_save') {
        return backendNote({ title: args.request.title, markdownBody: args.request.markdownBody, version: 2 });
      }
      if (command === 'note_update_meta') {
        expect(args.request.expectedVersion).toBe(2);
        expect(args.request.folderId).toBe('folder-1');
        return backendNote({ version: 3, folderId: 'folder-1' });
      }
      return {};
    });

    const got = await tauriClient.noteGet('note-1');
    expect(got.version).toBe(1);
    expect(got.note.bodyMd).toBe('正文');
    expect(got.note.tagNames).toEqual(['工作']);

    const created = await tauriClient.noteCreate({ title: '新笔记', bodyMd: '正文' });
    expect(created.note.id).toBe('note-new');

    const saved = await tauriClient.noteUpdate({
      id: 'note-1',
      title: '新标题',
      bodyMd: '新正文',
      folderId: 'folder-1',
      tagIds: ['tag-1'],
      version: 1,
      aiFeature: 'summary',
    });
    expect(saved.version).toBe(3);
    expect(invokeMock).toHaveBeenCalledWith('note_save', {
      request: { itemId: 'note-1', markdownBody: '新正文', baseVersion: 1, cause: 'manual', title: '新标题' },
    });
    expect(invokeMock).toHaveBeenCalledWith('note_update_meta', {
      request: { itemId: 'note-1', expectedVersion: 2, folderId: 'folder-1', tagIds: ['tag-1'] },
    });
  });

  it('maps credential field reveal/copy to { itemId, fieldKey } and never unwraps extra values', async () => {
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'credential_reveal_field') return { itemId: 'cred-1', fieldKey: 'password', value: 'v' };
      if (command === 'credential_copy_field') {
        return { copied: true, clearAfterSeconds: 30, clearsAt: '2026-12-15T11:00:30.000Z' };
      }
      return {};
    });
    const revealed = await tauriClient.credentialRevealField({ id: 'cred-1', field: 'password' });
    expect(revealed.value).toBe('v');
    expect(invokeMock).toHaveBeenCalledWith('credential_reveal_field', {
      request: { itemId: 'cred-1', fieldKey: 'password' },
    });
    const copied = await tauriClient.credentialCopyField({ id: 'cred-1', field: 'password' });
    expect(copied.clearsAt).toBe('2026-12-15T11:00:30.000Z');
    expect(JSON.stringify(copied)).not.toContain('"v"');
  });

  it('maps AI preview/create messages and blocked-forbidden errors without rebuilding payload from note_get', async () => {
    invokeMock.mockImplementation(async (command: string, args: any) => {
      if (command === 'ai_preview_create') {
        if (args.request.selectedFields.length === 1) throw { code: 'AI_SECRET_FORBIDDEN', message: 'blocked', retryable: false };
        return {
          previewId: 'pv-1',
          providerName: 'anthropic',
          model: 'claude',
          purpose: 'note_summary',
          fieldNames: ['title', 'body'],
          messages: [
            { role: 'system', content: '你是整理助手。' },
            { role: 'user', content: '标题：周会记录\n正文四字' },
          ],
          totalChars: 20,
          warnings: ['测试警告一'],
        };
      }
      return {};
    });

    const preview = await tauriClient.aiPrepare({
      feature: 'summary',
      itemId: 'note-1',
      fields: ['title', 'body'],
      allowPrivate: false,
    });
    expect(preview.prepareId).toBe('pv-1');
    expect(preview.messages).toEqual([
      { role: 'system', content: '你是整理助手。' },
      { role: 'user', content: '标题：周会记录\n正文四字' },
    ]);
    expect(preview.totalChars).toBe(20);
    expect(preview.warnings).toEqual(['测试警告一']);
    expect(preview.fieldNames).toEqual(['title', 'body']);
    expect(invokeMock.mock.calls.some(([command]) => command === 'note_get')).toBe(false);
    expect(invokeMock).toHaveBeenCalledWith('ai_preview_create', {
      request: {
        purpose: 'note_summary',
        itemId: 'note-1',
        selectedFields: [
          { source: 'noteTitle', label: '标题' },
          { source: 'noteBody', label: '正文' },
        ],
        allowPrivate: false,
      },
    });

    invokeMock.mockRejectedValueOnce({ code: 'AI_SECRET_FORBIDDEN', message: 'blocked', retryable: false });
    await expect(
      tauriClient.aiPrepare({ feature: 'summary', itemId: 'note-1', fields: ['title'], allowPrivate: false }),
    ).rejects.toMatchObject({ code: 'AI_BLOCKED_SECRET' });
  });

  it('maps backup drill to preview + cancel and keeps restore errors specific', async () => {
    const calls: string[] = [];
    let finalizeShouldFail = true;
    invokeMock.mockImplementation(async (command: string, args: any) => {
      calls.push(command);
      if (command === 'backup_list') {
        return { backups: [{ id: 'b1', createdAt: '2026-12-15T04:00:00.000Z', kind: 'manual', status: 'succeeded', schemaVersion: 1, fileName: 'b1.pwbak', sizeBytes: 10, sha256: '', verificationResult: null, errorCode: null }] };
      }
      if (command === 'backup_status') return { state: 'succeeded', lastSuccessAt: null, lastBackupSizeBytes: 10, lastErrorCode: null, backupDir: 'D:\\backups' };
      if (command === 'backup_create') {
        return {
          backupId: 'b-new',
          createdAt: '2026-12-15T05:00:00.000Z',
          kind: 'manual',
          fileName: 'b-new.pwbak',
          filePath: 'D:\\backups\\b-new.pwbak',
          sizeBytes: 42,
          sha256: 'abc123',
          verified: false,
        };
      }
      if (command === 'backup_restore_preview') {
        if (args.request.masterPassword === 'bad') throw { code: 'BACKUP_PASSWORD_INCORRECT', message: 'bad', retryable: true };
        return {
          previewId: 'pv-1',
          createdAt: '2026-12-15T04:00:00.000Z',
          schemaVersion: 1,
          appVersion: '0.1.0',
          counts: { notes: 2, software: 1, credentials: 3, attachments: 4, versions: 5, tags: 6, folders: 7 },
          attachmentsVerified: true,
          vaultPresent: true,
          totalBytes: 1234,
          warnings: ['备份来自较旧的数据库结构，恢复落地时会自动执行迁移'],
        };
      }
      if (command === 'backup_restore_finalize') {
        if (finalizeShouldFail) throw { code: 'BACKUP_TARGET_NOT_EMPTY', message: 'not empty', retryable: false };
        return { restored: true, workspacePath: 'D:\\ws', vaultState: 'locked' };
      }
      return {};
    });

    await expect(tauriClient.backupDrill({ backupId: 'b1', masterPassword: 'bad' })).rejects.toMatchObject({
      code: 'BACKUP_WRONG_PASSWORD',
    });

    const drill = await tauriClient.backupDrill({ backupId: 'b1', masterPassword: 'ok' });
    expect(drill).toEqual({
      ok: true,
      counts: { notes: 2, software: 1, credentials: 3, attachments: 4, versions: 5, tags: 6, folders: 7 },
      attachmentsVerified: true,
      vaultPresent: true,
      totalBytes: 1234,
      warnings: ['备份来自较旧的数据库结构，恢复落地时会自动执行迁移'],
    });
    expect(drill).not.toHaveProperty('linksCount');
    expect(calls).toContain('backup_restore_cancel');

    const backup = await tauriClient.backupNow();
    expect(backup).toMatchObject({
      id: 'b-new',
      createdAt: '2026-12-15T05:00:00.000Z',
      kind: 'manual',
      fileName: 'b-new.pwbak',
      filePath: 'D:\\backups\\b-new.pwbak',
      sizeBytes: 42,
      sha256: 'abc123',
      verified: false,
    });
    // backup_create has no schemaVersion and no safety-backup claim.
    expect(backup).not.toHaveProperty('schemaVersion');

    await expect(tauriClient.backupRestore({ backupId: 'b1', masterPassword: 'ok' })).rejects.toMatchObject({
      code: 'BACKUP_TARGET_NOT_EMPTY',
    });
    finalizeShouldFail = false;
    const restored = await tauriClient.backupRestore({ backupId: 'b1', masterPassword: 'ok' });
    expect(restored).toEqual({ ok: true });
    expect(restored).not.toHaveProperty('safetyBackupId');
  });

  it('maps agent create to mcp_connection_create and builds the config snippet from bridge info', async () => {
    invokeMock.mockImplementation(async (command: string, args: any) => {
      if (command === 'folder_list') return { folders: [{ id: 'folder-inbox', name: '收件箱', parentId: null, scope: 'workspace', sensitivity: 'normal' }] };
      if (command === 'mcp_connection_create') {
        expect(args.request).toMatchObject({ name: 'Agent', scopes: ['note_create'], folderIds: ['folder-inbox'], allowPrivate: false });
        return {
          connection: { id: 'c1', name: 'Agent', scopes: ['note_create'], folderIds: ['folder-inbox'], allowPrivate: false, expiresAt: null, revokedAt: null, createdAt: '2026-12-15T10:00:00.000Z', lastUsedAt: null, status: 'active' },
          token: 'tok-once',
        };
      }
      if (command === 'mcp_connection_list') {
        return { connections: [], bridge: { executablePath: 'C:\\App\\pw.exe', subcommand: 'mcp-stdio', pipeName: 'p', tokenEnvVar: 'PW_MCP_TOKEN' } };
      }
      return {};
    });

    const created = await tauriClient.agentCreate({ name: 'Agent', tools: ['note_create'], folderIds: ['folder-inbox'], expiresInDays: 30 });
    expect(created.token).toBe('tok-once');
    expect(created.agent.folderNames).toEqual(['收件箱']);
    expect(created.configSnippet).toContain('C:\\\\App\\\\pw.exe');
    expect(created.configSnippet).toContain('PW_MCP_TOKEN');
    expect(created.configSnippet).toContain('tok-once');
  });
});

describe('tauriClient contract edge mappings', () => {
  it('derives workspaceExists from vault state and flips the cached status after workspaceCreate', async () => {
    let initialized = false;
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'app_bootstrap') {
        return { schemaVersion: 1, appVersion: '0.1.0', workspacePath: 'D:\\ws', vault: { vaultState: initialized ? 'unlocked' : 'uninitialized' } };
      }
      if (command === 'vault_setup') {
        initialized = true;
        return { vaultState: 'unlocked', autoLockMinutes: 5, unlockedAt: null, autoLockAt: null, retryAfterMs: null, envelopeVersion: 1, rotatedAt: null };
      }
      return {};
    });

    const first = await tauriClient.appStatus();
    expect(first.workspaceExists).toBe(false);
    expect(first.online).toBe(true);
    await tauriClient.workspaceCreate({ masterPassword: 'test-master-password' });
    expect(first.workspaceExists).toBe(true);
    expect(useVaultStore.getState().locked).toBe(false);
    expect((await tauriClient.appStatus()).workspaceExists).toBe(true);
    expect(invokeMock).toHaveBeenCalledWith('vault_setup', {
      request: { masterPassword: 'test-master-password', masterPasswordConfirm: 'test-master-password' },
    });
  });

  it('maps settingsGet/settingsSet to settings_get, settings_update and shortcut_update', async () => {
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'settings_get') {
        return { autoLockMinutes: 5, backupDir: null, backupScheduleEnabled: true, backupRetentionCount: 30, mcpAuditRetentionDays: 30, trashRetentionDays: 30, mcpBridgePipeName: 'p' };
      }
      if (command === 'shortcut_get' || command === 'shortcut_update') {
        return { accelerator: 'Ctrl+Alt+Space', registered: true, errorCode: null };
      }
      if (command === 'app_bootstrap') return { workspacePath: 'D:\\ws', schemaVersion: 1, appVersion: '0.1.0' };
      return {};
    });

    const settings = await tauriClient.settingsGet();
    expect(settings).toMatchObject({ autoLockMinutes: 5, auditRetentionDays: 30, workspaceDir: 'D:\\ws', lockOnScreenLock: true });
    await tauriClient.settingsSet({
      patch: { autoLockMinutes: 10, auditRetentionDays: 14, backupDir: 'D:\\Backups', theme: 'dark', captureShortcut: 'Ctrl+Alt+X' },
    });
    expect(invokeMock).toHaveBeenCalledWith('settings_update', {
      request: { autoLockMinutes: 10, backupDir: 'D:\\Backups', mcpAuditRetentionDays: 14 },
    });
    expect(invokeMock).toHaveBeenCalledWith('shortcut_update', { request: { accelerator: 'Ctrl+Alt+X' } });
    expect(JSON.parse(localStorage.getItem('pw.tauri.uiPrefs') ?? '{}')).toMatchObject({ theme: 'dark' });
  });

  it('sends capture_draft_save as the content DTO itself and maps capture drafts back', async () => {
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'capture_draft_save') return { savedAt: '2026-12-15T10:00:00.000Z' };
      if (command === 'capture_draft_get') {
        return {
          draft: {
            content: { type: 'software', title: '捕获软件', body: '记录用途', website: 'https://example.com', folderId: null, tagIds: ['t1'] },
            savedAt: '2026-12-15T10:00:00.000Z',
          },
        };
      }
      return {};
    });

    await tauriClient.captureDraftSave({
      draft: {
        kind: 'software',
        title: '',
        bodyMd: '',
        folderId: null,
        tagIds: ['t1'],
        softwareName: '捕获软件',
        website: 'https://example.com',
        purpose: '记录用途',
        status: 'want',
      },
    });
    expect(invokeMock).toHaveBeenCalledWith('capture_draft_save', {
      request: { type: 'software', title: '捕获软件', body: '记录用途', folderId: null, tagIds: ['t1'], website: 'https://example.com' },
    });
    const got = await tauriClient.captureDraftGet();
    expect(got.draft).toMatchObject({ kind: 'software', softwareName: '捕获软件', purpose: '记录用途', website: 'https://example.com' });
  });

  it('maps credential create/update to SecretFieldInputDto fields and expectedVersion', async () => {
    const detail = {
      itemId: 'cred-1',
      title: 'Site',
      credentialKind: 'login',
      loginUrl: 'https://site.example',
      username: 'u',
      email: null,
      privateNotes: 'n',
      status: 'confirmed',
      folderId: null,
      explicitSensitivity: 'secret',
      effectiveSensitivity: 'secret',
      favorite: false,
      pinned: false,
      archived: false,
      sourceKind: 'user',
      sourceConnectionId: null,
      createdAt: '2026-12-15T10:00:00.000Z',
      updatedAt: '2026-12-15T10:00:00.000Z',
      version: 4,
      tags: [],
      secretFields: [],
    };
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'credential_create' || command === 'credential_update') return detail;
      if (command === 'credential_get') return detail;
      return {};
    });

    await tauriClient.credentialCreate({
      kind: 'login',
      serviceName: 'Site',
      username: 'u',
      url: 'https://site.example',
      notes: 'n',
      secrets: [{ field: 'password', value: 'SecretValue' }],
    });
    expect(invokeMock).toHaveBeenCalledWith('credential_create', {
      request: {
        title: 'Site',
        credentialKind: 'login',
        loginUrl: 'https://site.example',
        username: 'u',
        email: null,
        privateNotes: 'n',
        folderId: null,
        tagIds: [],
        fields: [{ fieldKey: 'password', label: '密码', fieldType: 'password', value: 'SecretValue' }],
      },
    });

    await tauriClient.credentialUpdate({
      id: 'cred-1',
      kind: 'login',
      serviceName: 'Site 2',
      username: 'u2',
      bindingNote: 'e@x',
      notes: 'n',
      secrets: [{ field: 'password', value: 'SecretValue2' }],
    });
    const updateCall = invokeMock.mock.calls.find(([command]) => command === 'credential_update');
    expect(updateCall?.[1]).toEqual({
      request: {
        itemId: 'cred-1',
        expectedVersion: 4,
        title: 'Site 2',
        credentialKind: 'login',
        username: 'u2',
        email: 'e@x',
        privateNotes: 'n',
        upsertFields: [{ fieldKey: 'password', label: '密码', fieldType: 'password', value: 'SecretValue2' }],
      },
    });
  });

  it('passes favorite through credential create/update/complete_draft and lets credential_list filter on the backend', async () => {
    const detail = {
      itemId: 'cred-1',
      title: 'Fav',
      credentialKind: 'login',
      loginUrl: null,
      username: null,
      email: null,
      privateNotes: '',
      status: 'confirmed',
      folderId: null,
      explicitSensitivity: 'secret',
      effectiveSensitivity: 'secret',
      favorite: true,
      pinned: false,
      archived: false,
      sourceKind: 'user',
      sourceConnectionId: null,
      createdAt: '2026-12-15T10:00:00.000Z',
      updatedAt: '2026-12-15T10:00:00.000Z',
      version: 1,
      tags: [],
      secretFields: [],
    };
    const summaries = [
      { itemId: 'c-fav', title: 'Fav', credentialKind: 'login', status: 'confirmed', folderId: null, favorite: true, createdAt: '', updatedAt: '', version: 1, tags: [], fieldCount: 0 },
      { itemId: 'c-plain', title: 'Plain', credentialKind: 'login', status: 'confirmed', folderId: null, favorite: false, createdAt: '', updatedAt: '', version: 1, tags: [], fieldCount: 0 },
    ];
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'credential_get') return detail;
      if (command === 'credential_create' || command === 'credential_update' || command === 'credential_complete_draft') return detail;
      if (command === 'credential_list') return { items: summaries, total: 2 };
      return {};
    });

    await tauriClient.credentialCreate({ kind: 'login', serviceName: 'Fav', favorite: true });
    expect(invokeMock).toHaveBeenLastCalledWith('credential_create', {
      request: expect.objectContaining({ favorite: true }),
    });
    await tauriClient.credentialUpdate({ id: 'cred-1', kind: 'login', serviceName: 'Fav', favorite: false });
    expect(invokeMock).toHaveBeenLastCalledWith('credential_update', {
      request: expect.objectContaining({ itemId: 'cred-1', favorite: false }),
    });
    await tauriClient.credentialDraftComplete({ id: 'cred-1', kind: 'login', serviceName: 'Fav', favorite: true });
    expect(invokeMock).toHaveBeenLastCalledWith('credential_complete_draft', {
      request: expect.objectContaining({ itemId: 'cred-1', favorite: true }),
    });

    const list = await tauriClient.credentialList({ favorite: true });
    expect(invokeMock).toHaveBeenLastCalledWith('credential_list', {
      request: { limit: 200, offset: 0, favorite: true },
    });
    // No local favorite filtering: both rows from the backend response are returned untouched.
    expect(list.items.map((item) => item.id)).toEqual(['c-fav', 'c-plain']);
    await tauriClient.credentialList({ favorite: false });
    expect(invokeMock).toHaveBeenLastCalledWith('credential_list', {
      request: { limit: 200, offset: 0, favorite: false },
    });
    invokeMock.mockRejectedValueOnce({ code: 'VAULT_LOCKED', message: 'locked', retryable: false });
    await expect(tauriClient.credentialList({ favorite: true })).rejects.toMatchObject({ code: 'VAULT_LOCKED' });
  });

  it('credential_list sends kind/favorite filters to the backend, uses backend total, and omits kind for all types (K1/K2/K5)', async () => {
    const rows = [
      { id: 'c-web-1', kind: 'login', favorite: true },
      { id: 'c-web-2', kind: 'login', favorite: false },
      { id: 'c-api-fav', kind: 'api_key', favorite: true },
      { id: 'c-api-2', kind: 'api_key', favorite: false },
    ] as const;
    const summary = (row: { id: string; kind: string; favorite: boolean }) => ({
      itemId: row.id,
      title: row.id,
      credentialKind: row.kind,
      status: 'confirmed',
      folderId: null,
      favorite: row.favorite,
      createdAt: '2026-12-15T10:00:00.000Z',
      updatedAt: '2026-12-15T10:00:00.000Z',
      version: 1,
      tags: [],
      fieldCount: 0,
    });
    invokeMock.mockImplementation(async (command: string, args: any) => {
      if (command !== 'credential_list') return {};
      const request = args.request;
      let filtered = [...rows];
      if (request.kind) filtered = filtered.filter((row) => row.kind === request.kind);
      if (request.favorite !== undefined) filtered = filtered.filter((row) => row.favorite === request.favorite);
      const offset = request.offset ?? 0;
      const limit = request.limit ?? 50;
      return {
        items: filtered.slice(offset, offset + limit).map(summary),
        total: filtered.length,
        limit,
        offset,
      };
    });

    // Unfiltered page 2 (limit 2): the matching API rows live on page 2 before filtering.
    const page2 = await tauriClient.credentialList({ limit: 2, cursor: '2' });
    expect(invokeMock).toHaveBeenLastCalledWith('credential_list', {
      request: { limit: 2, offset: 2 },
    });
    expect(page2.items.map((item) => item.id)).toEqual(['c-api-fav', 'c-api-2']);
    expect(page2.total).toBe(4);
    expect(page2.nextCursor).toBeNull();

    // K5/C2: filtering sends the backend CredentialKind verbatim and returns the matching
    // page-2 items on the first page.
    const byKind = await tauriClient.credentialList({ kind: 'api_key', limit: 2 });
    expect(invokeMock).toHaveBeenLastCalledWith('credential_list', {
      request: { limit: 2, offset: 0, kind: 'api_key' },
    });
    expect(byKind.items.map((item) => item.id)).toEqual(['c-api-fav', 'c-api-2']);
    expect(byKind.total).toBe(2);
    expect(byKind.nextCursor).toBeNull();

    // K5: combined kind + favorite filter.
    const combined = await tauriClient.credentialList({ kind: 'api_key', favorite: true, limit: 2 });
    expect(invokeMock).toHaveBeenLastCalledWith('credential_list', {
      request: { limit: 2, offset: 0, kind: 'api_key', favorite: true },
    });
    expect(combined.items.map((item) => item.id)).toEqual(['c-api-fav']);
    expect(combined.total).toBe(1);

    // K1/K5: "all types" omits kind (and favorite) from the request.
    const allTypes = await tauriClient.credentialList({ limit: 2 });
    expect(invokeMock).toHaveBeenLastCalledWith('credential_list', {
      request: { limit: 2, offset: 0 },
    });
    const allTypesRequest = invokeMock.mock.calls.at(-1)?.[1].request;
    expect(allTypesRequest).not.toHaveProperty('kind');
    expect(allTypesRequest).not.toHaveProperty('favorite');
    expect(allTypes.items.map((item) => item.id)).toEqual(['c-web-1', 'c-web-2']);
    expect(allTypes.total).toBe(4);
    expect(allTypes.nextCursor).toBe('2');

    // Backend kinds are sent verbatim (no multi-to-one UI mapping anymore).
    invokeMock.mockImplementationOnce(async () => ({ items: [], total: 0, limit: 2, offset: 0 }));
    await tauriClient.credentialList({ kind: 'other', limit: 2 });
    expect(invokeMock).toHaveBeenLastCalledWith('credential_list', {
      request: { limit: 2, offset: 0, kind: 'other' },
    });
    invokeMock.mockImplementationOnce(async () => ({ items: [], total: 0, limit: 2, offset: 0 }));
    await tauriClient.credentialList({ kind: 'login', limit: 2 });
    expect(invokeMock).toHaveBeenLastCalledWith('credential_list', {
      request: { limit: 2, offset: 0, kind: 'login' },
    });

    // K2: pagination/total comes from CredentialListResponse.total, not items.length.
    invokeMock.mockImplementationOnce(async () => ({
      items: [summary({ id: 'only-one', kind: 'login', favorite: false })],
      total: 5,
      limit: 2,
      offset: 0,
    }));
    const backendTotal = await tauriClient.credentialList({ limit: 2 });
    expect(backendTotal.items).toHaveLength(1);
    expect(backendTotal.total).toBe(5);
    expect(backendTotal.nextCursor).toBe('2');

    // K1: no local kind filtering — the adapter returns backend rows untouched.
    invokeMock.mockImplementationOnce(async () => ({
      items: [summary({ id: 'backend-row', kind: 'login', favorite: false })],
      total: 1,
      limit: 2,
      offset: 0,
    }));
    const notFilteredLocally = await tauriClient.credentialList({ kind: 'api_key', limit: 2 });
    expect(invokeMock).toHaveBeenLastCalledWith('credential_list', {
      request: { limit: 2, offset: 0, kind: 'api_key' },
    });
    expect(notFilteredLocally.items.map((item) => item.kind)).toEqual(['login']);
  });

  it('maps link list locked shape and link add/remove relation + linkId', async () => {
    invokeMock.mockImplementation(async (command: string, args: any) => {
      if (command === 'item_link_list') {
        return args.request.itemId === 'locked-item'
          ? { hasLocked: true }
          : {
              hasLocked: false,
              links: [
                { id: 'l1', fromItemId: 'sw-1', toItemId: 'note-1', relation: 'related_note', createdAt: '2026-12-15T10:00:00.000Z' },
                { id: 'l2', fromItemId: 'sw-1', toItemId: 'cred-1', relation: 'related_credential', createdAt: '2026-12-15T10:00:00.000Z' },
              ],
              credentialLinksLocked: false,
            };
      }
      if (command === 'note_get') return backendNote({ id: 'note-1', title: '关联笔记' });
      if (command === 'credential_get') {
        return { itemId: 'cred-1', title: 'GitHub', credentialKind: 'login', username: 'dev', email: null, privateNotes: '', favorite: false, createdAt: '', updatedAt: '', version: 1, tags: [], secretFields: [] };
      }
      if (command === 'item_link_add' || command === 'item_link_remove') return {};
      return {};
    });

    const locked = await tauriClient.linkList({ itemId: 'locked-item' });
    expect(locked).toEqual({ notes: [], credentials: [], credentialsLocked: true, hasLocked: true, lockedCount: null });

    const unlocked = await tauriClient.linkList({ itemId: 'sw-1' });
    expect(unlocked).toMatchObject({
      notes: [{ id: 'note-1', title: '关联笔记' }],
      credentials: [{ id: 'cred-1', kind: 'login', serviceName: 'GitHub', username: 'dev' }],
      credentialsLocked: false,
      lockedCount: 1,
    });
    await tauriClient.linkAdd({ fromId: 'sw-1', toId: 'note-2', relation: 'note' });
    expect(invokeMock).toHaveBeenCalledWith('item_link_add', {
      request: { fromItemId: 'sw-1', toItemId: 'note-2', relation: 'related_note' },
    });
    await tauriClient.linkAdd({ fromId: 'sw-1', toId: 'cred-1', relation: 'credential' });
    expect(invokeMock).toHaveBeenCalledWith('item_link_add', {
      request: { fromItemId: 'sw-1', toItemId: 'cred-1', relation: 'related_credential' },
    });
    await tauriClient.linkRemove({ fromId: 'sw-1', toId: 'note-1' });
    expect(invokeMock).toHaveBeenCalledWith('item_link_remove', { request: { linkId: 'l1' } });
  });

  it('uses one backend kind list for filter/create/edit/detail and labels/fields (C2-C5)', async () => {
    const realKinds = tauriClient.capabilities.credentialKinds;
    expect(realKinds).toEqual(['login', 'api_key', 'server', 'license', 'secure_note', 'other']);
    const labels: Record<string, string> = {
      login: '登录账号（网站和应用）',
      api_key: 'API 与令牌',
      server: '服务器',
      license: '许可证',
      secure_note: '安全备注',
      other: '其他（含 Wi-Fi）',
    };
    const detailFor = (kind: string) => ({
      itemId: 'cred-1',
      title: 'Cred',
      credentialKind: kind,
      loginUrl: null,
      username: null,
      email: null,
      privateNotes: '',
      status: 'confirmed',
      folderId: null,
      explicitSensitivity: 'secret',
      effectiveSensitivity: 'secret',
      favorite: false,
      pinned: false,
      archived: false,
      sourceKind: 'user',
      sourceConnectionId: null,
      createdAt: '2026-12-15T10:00:00.000Z',
      updatedAt: '2026-12-15T10:00:00.000Z',
      version: 1,
      tags: [],
      secretFields: [],
    });
    const summaryFor = (id: string, kind: string) => ({
      itemId: id,
      title: id,
      credentialKind: kind,
      status: 'confirmed',
      folderId: null,
      favorite: false,
      createdAt: '2026-12-15T10:00:00.000Z',
      updatedAt: '2026-12-15T10:00:00.000Z',
      version: 1,
      tags: [],
      fieldCount: 0,
    });

    let currentKind = 'login';
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'credential_list') {
        return { items: [summaryFor(`c-${currentKind}`, currentKind)], total: 1, limit: 200, offset: 0 };
      }
      if (
        command === 'credential_get' ||
        command === 'credential_create' ||
        command === 'credential_update' ||
        command === 'credential_complete_draft'
      ) {
        return detailFor(currentKind);
      }
      return {};
    });

    const realCaps = { credentialExtraFields: false, credentialSoftwareAssociation: false };
    for (const kind of realKinds) {
      currentKind = kind;
      // Filter request carries the exact backend kind value.
      const list = await tauriClient.credentialList({ kind });
      expect(invokeMock).toHaveBeenLastCalledWith('credential_list', {
        request: { limit: 200, offset: 0, kind },
      });
      expect(list.items[0].kind).toBe(kind);

      // Create sends the selected backend value as credentialKind.
      await tauriClient.credentialCreate({ kind, serviceName: 'Cred' });
      expect(invokeMock).toHaveBeenLastCalledWith('credential_create', {
        request: expect.objectContaining({ credentialKind: kind }),
      });

      // Detail read-back preserves the raw kind; edit with unchanged kind sends it back verbatim.
      const got = await tauriClient.credentialGet('cred-1');
      expect(got.credential.kind).toBe(kind);
      await tauriClient.credentialUpdate({ id: 'cred-1', kind: got.credential.kind, serviceName: 'Cred' });
      expect(invokeMock).toHaveBeenLastCalledWith('credential_update', {
        request: expect.objectContaining({ credentialKind: kind }),
      });

      // Correct Chinese display names (other is "其他（含 Wi-Fi）", never just "Wi-Fi").
      expect(kindLabel(kind)).toBe(labels[kind]);
    }
    expect(kindLabel('other')).not.toBe('Wi-Fi');
    expect(kindLabel('other')).toBe('其他（含 Wi-Fi）');

    // C4: login uses the website/app field set; other uses generic fields (no Wi-Fi encryption).
    expect(visibleMetaFields('login', realCaps)).toEqual(['serviceName', 'url', 'username', 'bindingNote', 'notes']);
    expect(visibleMetaFields('other', realCaps)).toEqual(['serviceName', 'url', 'username', 'bindingNote', 'notes']);
    expect(visibleMetaFields('other', realCaps)).not.toContain('encryption');
    expect(visibleMetaFields('server', realCaps)).toEqual(['serviceName', 'url', 'username', 'notes']);
    expect(visibleMetaFields('api_key', realCaps)).toEqual(['serviceName', 'url', 'notes']);
    expect(visibleMetaFields('license', realCaps)).toEqual(['serviceName', 'notes']);
    expect(visibleMetaFields('secure_note', realCaps)).toEqual(['serviceName']);
    expect(secretFieldsForKind('login')).toEqual(secretFieldsForKind('website'));
    expect(secretFieldsForKind('other')).toEqual(secretFieldsForKind('website'));

    // C3: an unknown/legacy backend value is preserved on read, display and unchanged edit.
    const legacyKind = 'legacy_kind';
    currentKind = legacyKind;
    const legacy = await tauriClient.credentialGet('cred-1');
    expect(legacy.credential.kind).toBe(legacyKind);
    expect(kindLabel(legacyKind)).toBe(legacyKind);
    expect(visibleMetaFields(legacyKind, realCaps)).toEqual(['serviceName', 'url', 'username', 'bindingNote', 'notes']);
    await tauriClient.credentialUpdate({ id: 'cred-1', kind: legacy.credential.kind, serviceName: 'Cred' });
    expect(invokeMock).toHaveBeenLastCalledWith('credential_update', {
      request: expect.objectContaining({ credentialKind: legacyKind }),
    });
  });

  it('maps search filters and derives vaultSkipped from credentialsIncluded', async () => {
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'search_query') {
        return { hits: [{ itemId: 'n1', itemType: 'note', title: '标题', snippet: '片段', highlights: [{ field: 'title', start: 0, end: 1 }], folderId: null, tags: [], effectiveSensitivity: 'normal', archived: false, isDraft: false, sourceKind: 'user', updatedAt: '' }], total: 1, credentialsIncluded: false };
      }
      return {};
    });

    const filtered = await tauriClient.searchQuery({
      q: '关键词',
      types: ['note'],
      filters: { tagIds: ['t1'], folderId: 'f1', from: '2026-01-02', to: '2026-01-03', source: 'agent', favorite: true },
      limit: 8,
    });
    expect(filtered.vaultSkipped).toBe(false);
    expect(invokeMock).toHaveBeenCalledWith('search_query', {
      request: {
        query: '关键词',
        limit: 8,
        offset: 0,
        types: ['note'],
        folderId: 'f1',
        tagIds: ['t1'],
        dateFrom: '2026-01-02T00:00:00.000Z',
        dateTo: '2026-01-03T23:59:59.999Z',
        favorite: true,
        sourceKinds: ['mcp'],
      },
    });
    expect(filtered.groups[0]).toMatchObject({ type: 'note', hits: [{ id: 'n1', titleHighlights: [[0, 1]] }] });

    const wantsVaultLocked = await tauriClient.searchQuery({ q: '关键词' });
    expect(wantsVaultLocked.vaultSkipped).toBe(true);
    expect((await tauriClient.searchQuery({ q: '关键词' })).groups.length).toBeGreaterThan(0);
  });

  it('handles AI private-consent without auto-retry, key/clear exclusivity, cancel propagation, and apply_suggestion', async () => {
    invokeMock.mockImplementation(async (command: string, args: any) => {
      if (command === 'ai_config_get') {
        return { configured: true, providerName: 'Anthropic', baseUrl: 'https://api.anthropic.com', model: 'claude', apiKeyPresent: true };
      }
      if (command === 'ai_config_set') {
        return { configured: !args.request.clearApiKey, providerName: 'Anthropic', baseUrl: 'https://api.anthropic.com', model: 'claude', apiKeyPresent: Boolean(args.request.apiKey) || !args.request.clearApiKey };
      }
      if (command === 'ai_preview_create') {
        if (!args.request.allowPrivate) throw { code: 'AI_PRIVATE_CONSENT_REQUIRED', message: 'consent', retryable: false };
        return {
          previewId: 'pv-1',
          providerName: 'Anthropic',
          model: 'claude',
          purpose: 'note_summary',
          fieldNames: ['title', 'body'],
          messages: [
            { role: 'system', content: '系统消息' },
            { role: 'user', content: '将发送的正文' },
          ],
          totalChars: 11,
          warnings: ['测试警告'],
        };
      }
      if (command === 'ai_preview_cancel') throw { code: 'AI_PREVIEW_NOT_FOUND', message: 'gone', retryable: false };
      if (command === 'tag_list') return { tags: [{ id: 'tag-ai', name: 'AI' }] };
      if (command === 'ai_send_confirmed') {
        return { suggestionId: 'sg-1', content: '{"summary":"摘要","titles":["标题一"],"tags":["AI","待跟进"],"todos":["待办一"]}', providerName: 'Anthropic', model: 'claude', purpose: 'note_summary', itemId: 'note-1', generatedAt: '2026-12-15T10:00:00.000Z', expiresAt: '2026-12-15T10:30:00.000Z' };
      }
      if (command === 'ai_apply_suggestion') {
        return { itemId: 'note-1', itemType: 'note', appliedFields: ['title', 'appendSummary', 'appendTodos', 'addTags'], note: backendNote({ title: '新标题', markdownBody: '正文\n\n## AI 摘要\n\n摘要' }) };
      }
      return {};
    });

    // R2: no automatic allowPrivate=true retry before the user consents.
    await expect(
      tauriClient.aiPrepare({ feature: 'summary', itemId: 'note-1', fields: ['title', 'body'], allowPrivate: false }),
    ).rejects.toMatchObject({ code: 'AI_PRIVATE_CONSENT_REQUIRED' });
    let previewCalls = invokeMock.mock.calls.filter(([command]) => command === 'ai_preview_create');
    expect(previewCalls).toHaveLength(1);
    expect(previewCalls[0][1].request.allowPrivate).toBe(false);
    expect(invokeMock.mock.calls.some(([, args]) => args?.request?.allowPrivate === true)).toBe(false);

    // Only after consent does the frontend request the real preview with allowPrivate=true.
    const preview = await tauriClient.aiPrepare({
      feature: 'summary',
      itemId: 'note-1',
      fields: ['title', 'body'],
      allowPrivate: true,
    });
    previewCalls = invokeMock.mock.calls.filter(([command]) => command === 'ai_preview_create');
    expect(previewCalls).toHaveLength(2);
    expect(previewCalls[1][1].request.allowPrivate).toBe(true);
    expect(preview.messages[1].content).toBe('将发送的正文');
    expect(preview.totalChars).toBe(11);
    expect(preview.warnings).toEqual(['测试警告']);

    const sent = await tauriClient.aiSend({ prepareId: 'pv-1' });
    expect(sent.result).toMatchObject({ id: 'sg-1', feature: 'summary', summary: '摘要', titles: ['标题一'], todos: ['待办一'] });
    // R10: tag candidates resolve existing tags only; no tag_create before apply.
    expect(sent.result.tags).toEqual([
      { name: 'AI', tagId: 'tag-ai' },
      { name: '待跟进', tagId: 'name:待跟进' },
    ]);
    expect(invokeMock.mock.calls.some(([command]) => command === 'tag_create')).toBe(false);

    // R9: apply goes through ai_apply_suggestion with decomposed fields.
    const applied = await tauriClient.aiApplySuggestion({
      suggestionId: 'sg-1',
      itemId: 'note-1',
      baseVersion: 2,
      title: '新标题',
      appendSummary: '摘要',
      appendTodos: ['待办一'],
      addTags: ['AI', '待跟进'],
    });
    expect(invokeMock).toHaveBeenCalledWith('ai_apply_suggestion', {
      request: {
        suggestionId: 'sg-1',
        itemId: 'note-1',
        baseVersion: 2,
        title: '新标题',
        appendSummary: '摘要',
        appendTodos: ['待办一'],
        addTags: ['AI', '待跟进'],
      },
    });
    expect(applied).toMatchObject({ itemId: 'note-1', itemType: 'note', appliedFields: ['title', 'appendSummary', 'appendTodos', 'addTags'] });
    expect(applied.note?.note.title).toBe('新标题');
    expect(invokeMock.mock.calls.some(([command]) => command === 'note_update_meta' || command === 'note_save')).toBe(false);

    await tauriClient.aiSettingsSet({ enabled: false });
    let configSet = invokeMock.mock.calls.filter(([command]) => command === 'ai_config_set').at(-1)?.[1].request;
    expect(configSet).toMatchObject({ clearApiKey: true });
    expect(configSet).not.toHaveProperty('apiKey');
    await tauriClient.aiSettingsSet({ enabled: false, apiKey: 'sk-new-key' });
    configSet = invokeMock.mock.calls.filter(([command]) => command === 'ai_config_set').at(-1)?.[1].request;
    expect(configSet).toMatchObject({ apiKey: 'sk-new-key' });
    expect(configSet).not.toHaveProperty('clearApiKey');

    await expect(tauriClient.aiCancel({ prepareId: 'pv-1' })).rejects.toMatchObject({ code: 'AI_PREVIEW_STALE' });
  });

  it('maps ai_config_get/set/test with normalized baseUrl, redacted key state, host-change clearing and connection-test errors', async () => {
    let stored = {
      configured: true,
      providerName: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      apiKeyPresent: true,
    };
    let key: string | null = 'sk-existing-secret';
    let keyOrigin = 'https://api.openai.com:443';
    const originOf = (raw: string) => {
      const parsed = new URL(raw);
      const port = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
      return `${parsed.protocol}//${parsed.hostname.toLowerCase()}:${port}`;
    };

    invokeMock.mockImplementation(async (command: string, args: any) => {
      if (command === 'ai_config_get') return { ...stored };
      if (command === 'ai_config_set') {
        const req = args.request;
        let base = req.baseUrl.trim().replace(/\/+$/, '');
        while (base.endsWith('/chat/completions')) base = base.slice(0, -'/chat/completions'.length).replace(/\/+$/, '');
        const allowed =
          base.startsWith('https://') || base.startsWith('http://localhost') || base.startsWith('http://127.0.0.1');
        if (!base || !allowed) {
          throw {
            code: 'VALIDATION',
            message: 'AI 提供方地址必须使用 https（本地测试允许 localhost）',
            retryable: false,
          };
        }
        if (req.apiKey && req.clearApiKey) {
          throw { code: 'VALIDATION', message: '不能同时设置和清除 API Key', retryable: false };
        }
        if (req.apiKey) {
          key = req.apiKey;
          keyOrigin = originOf(base);
        } else if (req.clearApiKey) {
          key = null;
          keyOrigin = '';
        } else if (key && keyOrigin !== originOf(base)) {
          key = null;
          keyOrigin = '';
        }
        stored = {
          configured: Boolean(key),
          providerName: req.providerName,
          baseUrl: base,
          model: req.model,
          apiKeyPresent: Boolean(key),
        };
        return { ...stored };
      }
      if (command === 'ai_test') {
        return {
          ok: false,
          latencyMs: 321,
          errorCode: 'AI_PROVIDER_ERROR',
          message: '模型服务返回错误，请稍后重试',
        };
      }
      if (command === 'ai_log_list') {
        return {
          entries: [
            {
              id: 1,
              at: '2026-12-15T10:00:00.000Z',
              provider: 'openai',
              model: 'gpt-4o-mini',
              purpose: 'connection_test',
              fieldNames: [],
              resultClass: 'provider_error',
              itemId: null,
            },
          ],
        };
      }
      return {};
    });

    const loaded = await tauriClient.aiSettingsGet();
    expect(loaded).toEqual({
      enabled: true,
      provider: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      keySet: true,
      keyLast4: '',
      apiKeyPresent: true,
      hasConfig: true,
    });
    expect(JSON.stringify(loaded)).not.toContain('sk-existing-secret');

    // A full `.../chat/completions` endpoint is forwarded as typed; the backend echoes the normalized base URL.
    const saved = await tauriClient.aiSettingsSet({
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1/chat/completions/',
      model: 'deepseek-chat',
      apiKey: 'sk-new-secret-9999',
    });
    const setCall = invokeMock.mock.calls.filter(([command]) => command === 'ai_config_set').at(-1)!;
    expect(setCall[1].request).toEqual({
      providerName: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1/chat/completions/',
      model: 'deepseek-chat',
      apiKey: 'sk-new-secret-9999',
    });
    expect(saved.baseUrl).toBe('https://api.deepseek.com/v1');
    expect(saved.apiKeyPresent).toBe(true);
    expect(saved.keyLast4).toBe('');
    expect(JSON.stringify(saved)).not.toContain('sk-new-secret-9999');

    // Saving with all fields supplied does not need an extra ai_config_get round trip.
    const getsBefore = invokeMock.mock.calls.filter(([command]) => command === 'ai_config_get').length;
    await tauriClient.aiSettingsSet({
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
    });
    expect(invokeMock.mock.calls.filter(([command]) => command === 'ai_config_get').length).toBe(getsBefore);

    // Changing the service host without a new key clears the stored key (apiKeyPresent=false).
    const moved = await tauriClient.aiSettingsSet({
      provider: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
    });
    expect(moved.baseUrl).toBe('https://api.openai.com/v1');
    expect(moved.apiKeyPresent).toBe(false);
    expect(moved.keySet).toBe(false);
    expect(moved.enabled).toBe(false);
    expect(moved.hasConfig).toBe(true);

    // Explicit clear sends clearApiKey without an apiKey field.
    await tauriClient.aiSettingsSet({
      provider: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      apiKey: 'sk-clear-me',
    });
    const cleared = await tauriClient.aiSettingsSet({
      provider: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      clearApiKey: true,
    });
    const clearCall = invokeMock.mock.calls.filter(([command]) => command === 'ai_config_set').at(-1)!;
    expect(clearCall[1].request).toEqual({
      providerName: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      clearApiKey: true,
    });
    expect(clearCall[1].request).not.toHaveProperty('apiKey');
    expect(cleared.apiKeyPresent).toBe(false);

    // Invalid address: the backend VALIDATION code and its field-specific message are preserved.
    await expect(
      tauriClient.aiSettingsSet({ provider: 'openai', baseUrl: 'ftp://bad.example', model: 'm' }),
    ).rejects.toMatchObject({
      code: 'VALIDATION',
      message: 'AI 提供方地址必须使用 https（本地测试允许 localhost）',
    });

    const tested = await tauriClient.aiTest();
    expect(tested).toEqual({
      ok: false,
      message: '模型服务返回错误，请稍后重试',
      errorCode: 'AI_PROVIDER_ERROR',
      latencyMs: 321,
    });

    const logs = await tauriClient.aiLogList();
    expect(logs.logs[0]).toMatchObject({ feature: 'connection_test', fields: [], outcome: 'failed' });
    expect(JSON.stringify(logs)).not.toContain('sk-new-secret-9999');
    expect(JSON.stringify(localStorage)).not.toContain('sk-new-secret-9999');
    expect(JSON.stringify(sessionStorage)).not.toContain('sk-new-secret-9999');
  });

  it('maps backup error codes, export plan totals, and plugin capability failures to ApiError', async () => {
    invokeMock.mockImplementation(async (command: string, args: any) => {
      if (command === 'backup_status') {
        return { state: 'needs_unlock', lastSuccessAt: null, lastBackupSizeBytes: null, lastErrorCode: null, backupDir: 'D:\\b' };
      }
      if (command === 'export_preview') {
        expect(args.request).toEqual({ scope: { kind: 'allOrdinary' }, includePrivateItemIds: ['p1'] });
        return {
          planId: 'plan-1',
          expiresAt: '2026-12-15T10:10:00.000Z',
          items: [
            { itemId: 'n1', itemType: 'note', title: 'n1', effectiveSensitivity: 'normal', attachmentCount: 1, includedReason: 'normal' },
            { itemId: 'p1', itemType: 'note', title: 'p1', effectiveSensitivity: 'private', attachmentCount: 2, includedReason: 'privateSelected' },
          ],
          excludedPrivateCount: 0,
          totalAttachments: 3,
          totalBytes: 1000,
        };
      }
      if (command === 'export_run') return { targetDir: 'D:\\out', writtenFiles: 2, writtenAttachments: 3, manifestPath: 'D:\\out\\manifest.json', totalBytes: 1000 };
      return {};
    });

    const status = await tauriClient.backupStatus();
    expect(status.state).toBe('failed');
    expect(status.error).toContain('锁定');

    const preview = await tauriClient.exportPreview({ scope: { kind: 'allOrdinary' }, includePrivateItemIds: ['p1'] });
    expect(preview).toMatchObject({
      planId: 'plan-1',
      expiresAt: '2026-12-15T10:10:00.000Z',
      itemsCount: 2,
      attachmentsCount: 3,
      totalBytes: 1000,
    });
    expect(invokeMock).toHaveBeenCalledWith('export_preview', {
      request: { scope: { kind: 'allOrdinary' }, includePrivateItemIds: ['p1'] },
    });
    const run = await tauriClient.exportRun({ planId: preview.planId, targetDir: 'D:\\out' });
    expect(run).toMatchObject({ path: 'D:\\out', itemsCount: 2, attachmentsCount: 3 });
    expect(invokeMock).toHaveBeenCalledWith('export_run', {
      request: { planId: 'plan-1', targetDir: 'D:\\out' },
    });
  });

  it('maps export scopes (folder/items), binds export_run to the preview planId, and surfaces scope/plan errors', async () => {
    let previewSeq = 0;
    invokeMock.mockImplementation(async (command: string, args: any) => {
      if (command === 'export_preview') {
        previewSeq += 1;
        const kind = args.request.scope.kind;
        return {
          planId: `plan-${kind}-${previewSeq}`,
          expiresAt: '2026-12-15T10:10:00.000Z',
          items: Array.from({ length: args.request.scope.kind === 'items' ? 1 : 2 }, (_, index) => ({
            itemId: `i${index}`,
            itemType: 'note',
            title: `t${index}`,
            effectiveSensitivity: 'normal',
            attachmentCount: 0,
            includedReason: 'normal',
          })),
          excludedPrivateCount: 0,
          totalAttachments: 0,
          totalBytes: 10,
        };
      }
      if (command === 'export_run') return { targetDir: args.request.targetDir, writtenFiles: 1, writtenAttachments: 0 };
      return {};
    });

    const folderPreview = await tauriClient.exportPreview({
      scope: { kind: 'folder', folderId: 'folder-1' },
      includePrivateItemIds: [],
    });
    expect(folderPreview).toMatchObject({ planId: 'plan-folder-1', itemsCount: 2 });
    expect(invokeMock).toHaveBeenCalledWith('export_preview', {
      request: { scope: { kind: 'folder', folderId: 'folder-1' }, includePrivateItemIds: [] },
    });
    const previewCallsBeforeRun = invokeMock.mock.calls.filter(([command]) => command === 'export_preview').length;
    const folderRun = await tauriClient.exportRun({ planId: folderPreview.planId, targetDir: 'D:\\out\\folder' });
    expect(folderRun).toEqual({ path: 'D:\\out\\folder', itemsCount: 1, attachmentsCount: 0 });
    expect(invokeMock).toHaveBeenCalledWith('export_run', {
      request: { planId: 'plan-folder-1', targetDir: 'D:\\out\\folder' },
    });
    // exportRun must not create a second plan; it binds the previewed planId.
    expect(invokeMock.mock.calls.filter(([command]) => command === 'export_preview')).toHaveLength(previewCallsBeforeRun);

    const singleNote = await tauriClient.noteExportMarkdown('note-1', 'D:\\out\\single', false);
    expect(singleNote).toEqual({ path: 'D:\\out\\single' });
    expect(invokeMock).toHaveBeenCalledWith('export_preview', {
      request: { scope: { kind: 'items', itemIds: ['note-1'] }, includePrivateItemIds: [] },
    });
    expect(invokeMock).toHaveBeenCalledWith('export_run', {
      request: { planId: 'plan-items-2', targetDir: 'D:\\out\\single' },
    });
    const privateNote = await tauriClient.noteExportMarkdown('note-private', 'D:\\out\\private', true);
    expect(privateNote).toEqual({ path: 'D:\\out\\private' });
    expect(invokeMock).toHaveBeenCalledWith('export_preview', {
      request: { scope: { kind: 'items', itemIds: ['note-private'] }, includePrivateItemIds: ['note-private'] },
    });

    invokeMock.mockClear();
    await expect(
      tauriClient.exportPreview({ scope: { kind: 'folder', folderId: '  ' }, includePrivateItemIds: [] }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(invokeMock).not.toHaveBeenCalled();

    // Backend enforces scope: invalid/out-of-scope selections return EXPORT_SCOPE_INVALID.
    const scopeCalls: any[] = [];
    invokeMock.mockImplementation(async (command: string, args: any) => {
      if (command === 'export_preview') {
        scopeCalls.push(args.request);
        throw { code: 'EXPORT_SCOPE_INVALID', message: 'private item outside scope', retryable: false };
      }
      return {};
    });
    await expect(
      tauriClient.exportPreview({ scope: { kind: 'allOrdinary' }, includePrivateItemIds: [] }),
    ).rejects.toMatchObject({ code: 'EXPORT_SCOPE_INVALID' });
    // Never silently retries export_preview without `scope`.
    expect(scopeCalls.every((request) => request && typeof request.scope === 'object')).toBe(true);
    expect(scopeCalls.every((request) => !('includePrivateItemIds' in request) || 'scope' in request)).toBe(true);

    // Plan errors from export_run are preserved with actionable codes.
    invokeMock.mockImplementation(async (command: string, args: any) => {
      if (command === 'export_run') {
        if (args.request.planId === 'plan-stale') throw { code: 'EXPORT_PLAN_STALE', message: 'stale', retryable: false };
        if (args.request.planId === 'plan-missing') throw { code: 'EXPORT_PLAN_NOT_FOUND', message: 'missing', retryable: false };
      }
      return {};
    });
    await expect(tauriClient.exportRun({ planId: 'plan-stale', targetDir: 'D:\\out\\s' })).rejects.toMatchObject({
      code: 'EXPORT_PLAN_STALE',
    });
    await expect(tauriClient.exportRun({ planId: 'plan-missing', targetDir: 'D:\\out\\m' })).rejects.toMatchObject({
      code: 'EXPORT_PLAN_NOT_FOUND',
    });
    expect(errorMessage({ code: 'EXPORT_SCOPE_INVALID', message: '', retryable: false })).toContain('导出范围');
    expect(errorMessage({ code: 'EXPORT_PLAN_STALE', message: '', retryable: false })).toContain('重新预览');
    expect(errorMessage({ code: 'EXPORT_PLAN_NOT_FOUND', message: '', retryable: false })).toContain('重新预览');
  });

  it('uses Tauri plugin JS APIs, allows only http/https external URLs, and reveals folders', async () => {
    await expect(tauriClient.openExternal({ url: 'https://example.com/a?b=1' })).resolves.toEqual({ ok: true });
    expect(openUrlMock).toHaveBeenCalledWith('https://example.com/a?b=1');
    await expect(tauriClient.openExternal({ url: 'http://example.com' })).resolves.toEqual({ ok: true });
    expect(openUrlMock).toHaveBeenLastCalledWith('http://example.com/');

    for (const blocked of ['file:///C:/secret.txt', 'javascript:alert(1)', 'mailto:a@b.com', 'not a url']) {
      await expect(tauriClient.openExternal({ url: blocked })).rejects.toMatchObject({ code: 'EXTERNAL_URL_BLOCKED' });
    }
    expect(openUrlMock).toHaveBeenCalledTimes(2);

    openUrlMock.mockRejectedValueOnce(new Error('opener unavailable'));
    await expect(tauriClient.openExternal({ url: 'https://example.com' })).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
    });
    openUrlMock.mockRejectedValueOnce('opener.open_url not allowed. Permissions associated with this command: opener:allow-open-url');
    await expect(tauriClient.openExternal({ url: 'https://example.com' })).rejects.toMatchObject({
      code: 'PLUGIN_PERMISSION_DENIED',
    });

    await expect(tauriClient.openFolder({ path: 'D:\\out' })).resolves.toEqual({ ok: true });
    expect(revealItemInDirMock).toHaveBeenCalledWith('D:\\out');
    await expect(tauriClient.openFolder({ path: '  ' })).rejects.toMatchObject({ code: 'VALIDATION' });
    revealItemInDirMock.mockRejectedValueOnce(new Error('opener unavailable'));
    await expect(tauriClient.openFolder({ path: 'D:\\out' })).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' });
    revealItemInDirMock.mockRejectedValueOnce('opener.reveal_item_in_dir not allowed: permission denied');
    await expect(tauriClient.openFolder({ path: 'D:\\out' })).rejects.toMatchObject({
      code: 'PLUGIN_PERMISSION_DENIED',
    });

    openDialogMock.mockResolvedValueOnce('C:\\pics\\a.png');
    await expect(tauriClient.pickFile()).resolves.toEqual({ path: 'C:\\pics\\a.png', name: 'a.png', size: 0 });
    expect(openDialogMock).toHaveBeenLastCalledWith({ multiple: false, directory: false });
    openDialogMock.mockResolvedValueOnce(null);
    await expect(tauriClient.pickFile()).resolves.toBeNull();
    openDialogMock.mockRejectedValueOnce(new Error('dialog unavailable'));
    await expect(tauriClient.pickFile()).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' });
    openDialogMock.mockRejectedValueOnce('dialog.open not allowed: scope denied');
    await expect(tauriClient.pickFile()).rejects.toMatchObject({ code: 'PLUGIN_PERMISSION_DENIED' });

    openDialogMock.mockResolvedValueOnce('D:\\exports');
    await expect(tauriClient.pickDir()).resolves.toEqual({ path: 'D:\\exports' });
    expect(openDialogMock).toHaveBeenLastCalledWith({ multiple: false, directory: true });
    openDialogMock.mockResolvedValueOnce(null);
    await expect(tauriClient.pickDir()).resolves.toBeNull();
    openDialogMock.mockRejectedValueOnce(new Error('dialog unavailable'));
    await expect(tauriClient.pickDir()).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' });
    openDialogMock.mockRejectedValueOnce('dialog.open not allowed: permission denied');
    await expect(tauriClient.pickDir()).rejects.toMatchObject({ code: 'PLUGIN_PERMISSION_DENIED' });
    expect(errorMessage({ code: 'PLUGIN_PERMISSION_DENIED', message: '', retryable: false })).toContain('权限');

    // No handwritten `plugin:*` IPC commands are used anymore.
    expect(invokeMock.mock.calls.some(([command]) => String(command).startsWith('plugin:'))).toBe(false);
  });

  it('exposes Tauri capabilities that hide credential fields the contract cannot persist', () => {
    expect(tauriClient.capabilities).toEqual({
      credentialExtraFields: false,
      credentialCustomFields: false,
      credentialFavorite: true,
      credentialSoftwareAssociation: false,
      credentialKinds: ['login', 'api_key', 'server', 'license', 'secure_note', 'other'],
    });
  });
});
