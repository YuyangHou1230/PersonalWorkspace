import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createWorkspaceService } from './routes.mjs';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'pw-server-test-'));
}

test('SQLite persistence, vault encryption, tasks, notes, software, and AI key encryption', async () => {
  const dataDir = makeTempDir();
  try {
    let svc = createWorkspaceService({ dataDir });

    // 1. Fresh workspace has workspaceExists = false and zero fake AI providers
    const s0 = svc.handlers.appStatus();
    assert.equal(s0.workspaceExists, false);
    assert.equal(svc.handlers.aiProviderList().providers.length, 0);
    assert.equal(svc.handlers.aiSettingsGet().enabled, false);

    // 2. Create workspace with real master password (>=6 chars)
    assert.throws(() => svc.handlers.workspaceCreate({ masterPassword: '12345' }), /6/);
    svc.handlers.workspaceCreate({ masterPassword: 'My-Super-Strong-Password-2026!' });
    assert.equal(svc.handlers.appStatus().workspaceExists, true);
    assert.equal(svc.handlers.vaultStatus().locked, false);

    // 3. Create real Note, Task, Software, and encrypted Vault Credential
    const createdNote = svc.handlers.noteCreate({
      title: '独立服务端笔记',
      bodyMd: '# 标题\n真实持久化测试内容',
    });
    assert.equal(createdNote.note.title, '独立服务端笔记');
    assert.equal(createdNote.version, 1);

    const createdTask = svc.handlers.taskCreate({
      title: '明天下午 3 点提交报销单',
      priority: 'high',
      dueAt: '2026-12-28T15:00:00.000Z',
    });
    assert.equal(createdTask.task.status, 'todo');

    const createdSw = svc.handlers.softwareCreate({
      name: 'Raycast',
      softwareType: 'desktop',
      website: 'https://raycast.com',
      purpose: '效率启动器',
      status: 'using',
    });
    assert.equal(createdSw.software.name, 'Raycast');
    assert.equal(svc.handlers.softwareCheckDuplicate({ name: 'raycast' }).duplicates.length, 1);

    const secretPassword = 'UltraSecret-Vault-Pass-987654!';
    const createdCred = svc.handlers.credentialCreate({
      kind: 'login',
      serviceName: 'GitHub',
      username: 'alice@example.com',
      url: 'https://github.com',
      secrets: [{ field: 'password', value: secretPassword }],
    });
    assert.equal(createdCred.credential.serviceName, 'GitHub');
    assert.equal(createdCred.credential.secretFields[0].isSet, true);

    // 4. Save an AI provider with a real API key and verify key is encrypted at rest
    const fakeKey = 'sk-secret-provider-key-should-never-appear-in-sqlite-plaintext';
    const upserted = svc.handlers.aiProviderUpsert({
      preset: 'deepseek',
      providerName: 'DeepSeek',
      baseUrl: 'https://api.deepseek.com/v1/chat/completions',
      model: 'deepseek-chat',
      apiKey: fakeKey,
      setActive: true,
    });
    assert.equal(upserted.provider.baseUrl, 'https://api.deepseek.com/v1');
    assert.equal(upserted.provider.apiKeyPresent, true);
    assert.equal(svc.handlers.aiSettingsGet().enabled, true);

    // 5. Verify raw SQLite DB file contains NEITHER the vault password NOR the AI API key in plaintext
    const dbBytes = fs.readFileSync(svc.dbPath).toString('utf8');
    assert.equal(dbBytes.includes(secretPassword), false, 'Vault password must never be stored in plaintext');
    assert.equal(dbBytes.includes(fakeKey), false, 'AI API key must never be stored in plaintext');

    // 6. Lock vault -> credential reveal must fail with VAULT_LOCKED
    svc.handlers.vaultLock();
    assert.equal(svc.handlers.vaultStatus().locked, true);
    assert.throws(
      () => svc.handlers.credentialRevealField({ id: createdCred.credential.id, field: 'password' }),
      (err) => err.code === 'VAULT_LOCKED',
    );

    // 7. Close & restart service (simulates process/container restart) and verify full persistence!
    svc.shutdown();
    svc = createWorkspaceService({ dataDir });
    assert.equal(svc.handlers.appStatus().workspaceExists, true);
    assert.equal(svc.handlers.vaultStatus().locked, true);
    assert.equal(svc.handlers.itemList({ type: 'note' }).items.length, 1);
    assert.equal(svc.handlers.taskList({ status: 'all' }).items.length, 1);
    assert.equal(svc.handlers.itemList({ type: 'software' }).items.length, 1);
    assert.equal(svc.handlers.aiProviderList().providers.length, 1);
    assert.equal(svc.handlers.aiProviderList().providers[0].apiKeyPresent, true);

    // Wrong password rejected; right password unlocks and decrypts original secret
    assert.throws(
      () => svc.handlers.vaultUnlock({ masterPassword: 'Wrong-Password-123456' }),
      (err) => err.code === 'UNLOCK_FAILED',
    );
    svc.handlers.vaultUnlock({ masterPassword: 'My-Super-Strong-Password-2026!' });
    const revealed = svc.handlers.credentialRevealField({ id: createdCred.credential.id, field: 'password' });
    assert.equal(revealed.value, secretPassword);

    // Host change clears stored AI API key automatically
    const hostChanged = svc.handlers.aiProviderUpsert({
      id: upserted.provider.id,
      providerName: 'DeepSeek',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
    });
    assert.equal(hostChanged.provider.apiKeyPresent, false);

    svc.shutdown();
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('AI workspace lookup tools enforce privacy boundary and stream multi-round tool calls over SSE', async () => {
  const dataDir = makeTempDir();
  let upstreamCalls = 0;
  const receivedBodies = [];

  // Spin up a local fake OpenAI-compatible SSE server to verify real streaming + tool-calling loop
  const upstream = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      receivedBodies.push(body);
      upstreamCalls += 1;

      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      if (upstreamCalls === 1) {
        // Round 1: model streams a tool call to search_notes
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'search_notes', arguments: '{"que' } }],
                },
              },
            ],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [{ index: 0, function: { arguments: 'ry":"Nginx"}' } }],
                },
              },
            ],
          })}\n\n`,
        );
        res.write('data: [DONE]\n\n');
        res.end();
      } else {
        // Round 2: model streams final answer deltas
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '我查到' } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '你的 Nginx 笔记了！' } }] })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
      }
    });
  });

  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const { port } = upstream.address();

  try {
    const svc = createWorkspaceService({ dataDir });
    svc.handlers.workspaceCreate({ masterPassword: 'test-pass-2026' });

    const normalNote = svc.handlers.noteCreate({
      title: 'Nginx 反向代理踩坑记录',
      bodyMd: '记得配置 proxy_buffering off 支持 SSE 流式输出',
    });
    const privateNote = svc.handlers.noteCreate({
      title: '私人日记 Nginx',
      bodyMd: '不应该被 AI 自动检索到的私人内容',
      sensitivity: 'private',
    });
    svc.handlers.taskCreate({ title: '检查 Nginx SSL 证书', priority: 'high' });

    // Direct tool privacy boundary assertions
    const searchRes = await svc.executeAiWorkspaceTool('search_notes', { query: 'Nginx' });
    assert.equal(searchRes.result.notes.length, 1);
    assert.equal(searchRes.result.notes[0].id, normalNote.note.id);
    assert.equal(searchRes.result.skippedPrivateCount, 1);

    const blockedRead = await svc.executeAiWorkspaceTool('read_note', { id: privateNote.note.id });
    assert.ok(blockedRead.result.error, 'Private note must be blocked from automatic AI read');

    // SSRF guard: fetch_webpage_info must reject localhost / private IPs
    const blockedSsrf = await svc.executeAiWorkspaceTool('fetch_webpage_info', { url: 'http://127.0.0.1:3180/api/health' });
    assert.ok(blockedSsrf.result.error, 'Localhost URL must be rejected by SSRF guard');

    // New read-only tools: list_folders_and_tags (skips private folders), get_workspace_overview, get_software_detail
    svc.handlers.folderCreate({ module: 'note', name: '技术笔记' });
    svc.handlers.folderCreate({ module: 'note', name: '私人日记夹', sensitivity: 'private' });
    const folderTagRes = await svc.executeAiWorkspaceTool('list_folders_and_tags', { module: 'all' });
    const noteFolderNames = folderTagRes.result.folders.note.map((f) => f.name);
    assert.ok(noteFolderNames.includes('技术笔记'));
    assert.equal(noteFolderNames.includes('私人日记夹'), false, 'Private folders must be excluded');

    const sw = svc.handlers.softwareCreate({
      name: 'FileTerm',
      softwareType: 'desktop',
      website: 'https://github.com/St0ff3l/fileterm',
      category: '终端工具',
      purpose: '终端文件管理器',
      status: 'want',
    });
    svc.handlers.linkAdd({ fromId: sw.software.id, toId: normalNote.note.id, relation: 'note' });
    svc.handlers.linkAdd({ fromId: sw.software.id, toId: privateNote.note.id, relation: 'note' });

    const swDetailRes = await svc.executeAiWorkspaceTool('get_software_detail', { id: sw.software.id });
    assert.equal(swDetailRes.result.software.name, 'FileTerm');
    assert.equal(swDetailRes.result.linkedNotes.length, 1, 'Linked private notes must be excluded');
    assert.equal(swDetailRes.result.linkedNotes[0].id, normalNote.note.id);

    const overviewRes = await svc.executeAiWorkspaceTool('get_workspace_overview', {});
    assert.equal(overviewRes.result.tasks.todoCount, 1);
    assert.equal(overviewRes.result.recentNotes.length, 1);
    assert.equal(overviewRes.result.recentSoftware.length, 1);

    // Recurring task auto-renewal (daily + monthly end-of-month clamping + no duplicate renewal)
    const monthly = svc.handlers.taskCreate({
      title: '月底提交费用报表',
      priority: 'high',
      dueAt: '2026-01-31T09:00:00.000Z',
      remindAt: '2026-01-31T08:30:00.000Z',
      repeat: 'monthly',
    });
    const completedMonthly = svc.handlers.taskUpdate({ id: monthly.task.id, status: 'done' });
    assert.equal(completedMonthly.task.status, 'done');
    assert.ok(completedMonthly.nextTask, 'Completing recurring task must spawn next occurrence');
    assert.equal(completedMonthly.nextTask.status, 'todo');
    assert.equal(completedMonthly.nextTask.repeat, 'monthly');
    assert.equal(completedMonthly.nextTask.dueAt, '2026-02-28T09:00:00.000Z');
    assert.equal(completedMonthly.nextTask.remindAt, '2026-02-28T08:30:00.000Z');

    // Re-saving an already-done recurring task must NOT create another duplicate
    const reUpdated = svc.handlers.taskUpdate({ id: monthly.task.id, notes: '已归档' });
    assert.equal(reUpdated.nextTask, undefined);

    // Configure local upstream provider (http://127.0.0.1:<port>/v1)
    svc.handlers.aiProviderUpsert({
      providerName: 'LocalMock',
      baseUrl: `http://127.0.0.1:${port}/v1`,
      model: 'test-model',
      setActive: true,
    });

    const emittedDeltas = [];
    const emittedTools = [];
    const streamRes = await svc.runAiChatStream(
      {
        messages: [{ role: 'user', content: '我之前记的 Nginx 笔记写了什么？' }],
        allowWorkspaceTools: true,
      },
      {
        emit(eventName, payload) {
          if (eventName === 'delta') emittedDeltas.push(payload.delta);
          if (eventName === 'tool') emittedTools.push(payload);
        },
      },
    );

    assert.equal(upstreamCalls, 2);
    assert.deepEqual(emittedDeltas, ['我查到', '你的 Nginx 笔记了！']);
    assert.equal(streamRes.content, '我查到你的 Nginx 笔记了！');
    assert.equal(streamRes.toolTraces.length, 1);
    assert.equal(streamRes.toolTraces[0].tool, 'search_notes');
    assert.equal(streamRes.toolTraces[0].status, 'done');
    assert.ok(emittedTools.some((t) => t.status === 'running') && emittedTools.some((t) => t.status === 'done'));

    // Verify Round 2 received the tool message containing ONLY the normal note (never the private note)
    const toolMsg = receivedBodies[1].messages.find((m) => m.role === 'tool');
    assert.ok(toolMsg);
    assert.ok(toolMsg.content.includes('Nginx 反向代理踩坑记录'));
    assert.equal(toolMsg.content.includes('私人日记'), false);

    // Web search settings encryption & validation (SearXNG local mock)
    const defaultSearchCfg = svc.handlers.aiSearchSettingsGet();
    assert.equal(defaultSearchCfg.provider, 'auto');
    assert.equal(defaultSearchCfg.apiKeyPresent, false);

    const savedTavily = svc.handlers.aiSearchSettingsSet({
      provider: 'tavily',
      apiKey: 'tvly-super-secret-search-key-1234',
    });
    assert.equal(savedTavily.provider, 'tavily');
    assert.equal(savedTavily.apiKeyPresent, true);
    // Secret must never appear in plaintext inside workspace.db
    const dbRaw = fs.readFileSync(svc.dbPath, 'utf8');
    assert.equal(dbRaw.includes('tvly-super-secret-search-key-1234'), false);

    // Mock SearXNG server to test web_search end-to-end offline
    const searxServer = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          results: [
            {
              title: 'WinShun - Windows Launcher',
              url: 'https://github.com/LingCore/WinShun',
              content: '免费开源的 Windows 快速搜索启动器',
            },
          ],
        }),
      );
    });
    await new Promise((resolve) => searxServer.listen(0, '127.0.0.1', resolve));
    const searxPort = searxServer.address().port;
    try {
      svc.handlers.aiSearchSettingsSet({
        provider: 'searxng',
        baseUrl: `http://127.0.0.1:${searxPort}`,
      });
      const webSearchToolRes = await svc.executeAiWorkspaceTool('web_search', { query: 'winshun', limit: 3 });
      assert.equal(webSearchToolRes.result.provider, 'searxng');
      assert.equal(webSearchToolRes.result.results.length, 1);
      assert.equal(webSearchToolRes.result.results[0].url, 'https://github.com/LingCore/WinShun');
      assert.ok(webSearchToolRes.summary.includes('SearXNG'));
    } finally {
      searxServer.close();
    }

    // Attachment upload, read, and remove lifecycle
    const attUpload = svc.saveAttachmentBuffer({
      itemId: normalNote.note.id,
      name: 'diagram.png',
      contentType: 'image/png',
      buffer: Buffer.from('fake-png-binary-content'),
    });
    assert.equal(attUpload.attachment.name, 'diagram.png');
    assert.equal(svc.handlers.noteGet({ id: normalNote.note.id }).note.attachments.length, 1);
    const attFile = svc.getAttachmentFile(attUpload.attachment.id);
    assert.equal(fs.readFileSync(attFile.filePath, 'utf8'), 'fake-png-binary-content');

    // Single-note Markdown export (ordinary succeeds, private requires consent)
    const exportedMd = svc.handlers.noteExportMarkdown({ id: normalNote.note.id, includePrivate: false });
    assert.ok(exportedMd.fileName.endsWith('.md'));
    assert.ok(exportedMd.content.includes('proxy_buffering'));
    assert.throws(
      () => svc.handlers.noteExportMarkdown({ id: privateNote.note.id, includePrivate: false }),
      /授权/,
    );
    const exportedPriv = svc.handlers.noteExportMarkdown({ id: privateNote.note.id, includePrivate: true });
    assert.ok(exportedPriv.content.includes('私人内容'));

    // Batch export preview & one-shot run
    const expPreview = svc.handlers.exportPreview({
      scope: { kind: 'allOrdinary' },
      includePrivateItemIds: [],
    });
    assert.equal(expPreview.itemsCount, 2);
    assert.equal(expPreview.excludedPrivateCount, 1);
    assert.equal(expPreview.attachmentsCount, 1);
    const expRun = svc.handlers.exportRun({ planId: expPreview.planId, targetDir: 'browser' });
    assert.equal(expRun.itemsCount, 2);
    assert.ok(expRun.content.includes('Nginx 反向代理踩坑记录'));
    assert.throws(() => svc.handlers.exportRun({ planId: expPreview.planId, targetDir: 'browser' }), /不存在/);

    // Remove attachment and verify disk cleanup
    svc.handlers.attachmentRemove({ itemId: normalNote.note.id, attachmentId: attUpload.attachment.id });
    assert.equal(svc.handlers.noteGet({ id: normalNote.note.id }).note.attachments.length, 0);
    assert.equal(fs.existsSync(attFile.filePath), false);

    // Online backup drill & live backup restore
    const createdBackup = svc.handlers.backupNow();
    assert.throws(
      () => svc.handlers.backupDrill({ backupId: createdBackup.id, masterPassword: 'Wrong-Password' }),
      /主密码/,
    );
    const drillOk = svc.handlers.backupDrill({
      backupId: createdBackup.id,
      masterPassword: 'test-pass-2026',
    });
    assert.equal(drillOk.ok, true);
    assert.equal(drillOk.vaultPresent, true);
    assert.equal(drillOk.counts.notes, 2);
    assert.equal(drillOk.counts.software, 1);

    // Mutate workspace after backup, then restore and confirm rollback
    svc.handlers.noteCreate({ title: '恢复后应消失的临时笔记', bodyMd: 'temp' });
    assert.equal(svc.handlers.itemList({ type: 'note' }).items.length, 3);
    const restored = svc.handlers.backupRestore({
      backupId: createdBackup.id,
      masterPassword: 'test-pass-2026',
    });
    assert.equal(restored.ok, true);
    assert.equal(svc.handlers.itemList({ type: 'note' }).items.length, 2);

    svc.shutdown();
  } finally {
    upstream.close();
    try {
      fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      // ignore transient Windows temp cleanup lock
    }
  }
});
