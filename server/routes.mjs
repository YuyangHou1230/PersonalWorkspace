import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const SERVER_APP_VERSION = (() => {
  try {
    const pkgPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'package.json');
    return JSON.parse(fs.readFileSync(pkgPath, 'utf8')).version || '0.0.1';
  } catch {
    return '0.0.1';
  }
})();
import {
  ServerApiError,
  callUpstreamChat,
  fetchPublicWebpageInfo,
  fetchUpstreamModels,
  isLocalAiUrl,
  normalizeAiBaseUrl,
  searchGitHubRepositories,
  searchWeb,
  streamUpstreamChat,
  urlOrigin,
} from './ai.mjs';
import {
  createVaultEnvelope,
  decryptBuffer,
  encryptBuffer,
  generateStrongPassword,
  loadOrCreateServerKey,
  randomId,
  rewrapVaultEnvelope,
  unwrapVaultEnvelope,
} from './crypto.mjs';
import { deleteKv, getKv, openWorkspaceDb, setKv } from './db.mjs';

const DEFAULT_SETTINGS = {
  theme: 'system',
  language: 'zh-CN',
  captureShortcut: 'Ctrl+Alt+Space',
  launchAtStartup: false,
  minimizeToTrayOnClose: true,
  autoLockMinutes: 5,
  lockOnScreenLock: true,
  copyClearNoticeEnabled: true,
  auditRetentionDays: 30,
};

function nowIso() {
  return new Date().toISOString();
}

function makeSnippet(md = '') {
  return String(md)
    .replace(/[#>*`[\]()_-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140);
}

function safeParseJson(raw, fallback) {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function advanceRecurrenceIso(isoStr, repeat) {
  if (!repeat || repeat === 'none') return null;
  const base = isoStr ? new Date(isoStr) : new Date();
  if (Number.isNaN(base.getTime())) return null;
  const next = new Date(base.getTime());
  if (repeat === 'daily') {
    next.setDate(next.getDate() + 1);
  } else if (repeat === 'weekly') {
    next.setDate(next.getDate() + 7);
  } else if (repeat === 'monthly') {
    const origDay = next.getDate();
    next.setDate(1);
    next.setMonth(next.getMonth() + 1);
    const daysInTargetMonth = new Date(next.getFullYear(), next.getMonth() + 1, 0).getDate();
    next.setDate(Math.min(origDay, daysInTargetMonth));
  } else {
    return null;
  }
  return next.toISOString();
}

export function createWorkspaceService({ dataDir }) {
  let { db, dbPath } = openWorkspaceDb(dataDir);
  const serverKey = loadOrCreateServerKey(dataDir);
  const backupDir = path.join(dataDir, 'backups');
  const attachmentsDir = path.join(dataDir, 'attachments');
  fs.mkdirSync(backupDir, { recursive: true });
  fs.mkdirSync(attachmentsDir, { recursive: true });
  const exportPlans = new Map();

  // Volatile vault session in memory (zero-filled on lock / shutdown).
  let vaultDek = null;
  let autoLockAt = null;
  let failedUnlockCount = 0;
  let cooldownUntil = 0;

  function loadSettings() {
    const stored = getKv(db, 'app_settings') || {};
    return {
      ...DEFAULT_SETTINGS,
      ...stored,
      backupDir: stored.backupDir || backupDir,
      workspaceDir: dataDir,
    };
  }

  function checkVaultIdle() {
    if (vaultDek && autoLockAt !== null && Date.now() >= autoLockAt) {
      lockVaultNow();
    }
  }

  function lockVaultNow() {
    if (vaultDek) {
      vaultDek.fill(0);
      vaultDek = null;
    }
    autoLockAt = null;
  }

  function autoLockIso() {
    return autoLockAt !== null ? new Date(autoLockAt).toISOString() : null;
  }

  function touchVault() {
    checkVaultIdle();
    if (!vaultDek) return { locked: true, autoLockAt: null };
    const settings = loadSettings();
    autoLockAt = Date.now() + (settings.autoLockMinutes || 5) * 60_000;
    return { locked: false, autoLockAt: autoLockIso() };
  }

  function requireUnlocked() {
    checkVaultIdle();
    if (!vaultDek) {
      throw new ServerApiError('VAULT_LOCKED', '保险库已锁定，请先解锁。', false, 403);
    }
    touchVault();
    return vaultDek;
  }

  function getWorkspaceExists() {
    return Boolean(getKv(db, 'vault_envelope'));
  }

  // ---- Folder & Tag helpers -----------------------------------------------
  function buildFolderTree(moduleName) {
    const rows = db
      .prepare('SELECT id, module, name, parent_id, sensitivity FROM folders WHERE module = ? ORDER BY created_at ASC')
      .all(moduleName);
    const byId = new Map();
    for (const row of rows) {
      byId.set(row.id, {
        id: row.id,
        module: row.module,
        name: row.name,
        parentId: row.parent_id ?? null,
        sensitivity: row.sensitivity ?? null,
        effectiveSensitivity: row.sensitivity ?? 'normal',
        children: [],
      });
    }
    const roots = [];
    for (const node of byId.values()) {
      if (node.parentId && byId.has(node.parentId)) {
        byId.get(node.parentId).children.push(node);
      } else {
        roots.push(node);
      }
    }
    const propagate = (list, inherited) => {
      for (const node of list) {
        node.effectiveSensitivity = node.sensitivity ?? inherited;
        propagate(node.children, node.effectiveSensitivity);
      }
    };
    propagate(roots, 'normal');
    return { roots, byId };
  }

  function getFolderMap(moduleName) {
    return buildFolderTree(moduleName).byId;
  }

  function getItemTags(itemId) {
    const rows = db
      .prepare(
        `SELECT t.id, t.name FROM tags t
         JOIN item_tags it ON it.tag_id = t.id
         WHERE it.item_id = ? ORDER BY t.name ASC`,
      )
      .all(itemId);
    return {
      tagIds: rows.map((r) => r.id),
      tagNames: rows.map((r) => r.name),
    };
  }

  function setItemTags(itemId, tagIds = []) {
    db.prepare('DELETE FROM item_tags WHERE item_id = ?').run(itemId);
    const stmt = db.prepare('INSERT OR IGNORE INTO item_tags(item_id, tag_id) VALUES(?, ?)');
    for (const tid of tagIds) {
      if (typeof tid === 'string' && tid.trim()) stmt.run(itemId, tid.trim());
    }
  }

  function mapItemSummary(row, folderMap) {
    const folder = row.folder_id ? folderMap.get(row.folder_id) : null;
    const effectiveSensitivity = row.sensitivity ?? folder?.effectiveSensitivity ?? 'normal';
    const { tagIds, tagNames } = getItemTags(row.id);
    const summary = {
      id: row.id,
      type: row.type,
      title: row.title,
      snippet: row.snippet || '',
      folderId: row.folder_id ?? null,
      folderName: folder?.name ?? '',
      tagIds,
      tagNames,
      sensitivity: row.sensitivity ?? effectiveSensitivity,
      sensitivityOwn: row.sensitivity !== null && row.sensitivity !== undefined,
      effectiveSensitivity,
      source: safeParseJson(row.source_json, { type: 'manual' }),
      favorite: Boolean(row.favorite),
      pinned: Boolean(row.pinned),
      archived: Boolean(row.archived),
      aiEditedAt: row.ai_edited_at ?? null,
      aiFeature: row.ai_feature ?? null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
    if (row.type === 'software') {
      const sw = db.prepare('SELECT * FROM software WHERE item_id = ?').get(row.id);
      if (sw) {
        summary.softwareType = sw.software_type;
        summary.softwareStatus = sw.status;
        summary.website = sw.website ?? undefined;
        summary.platforms = safeParseJson(sw.platforms_json, []);
        summary.category = sw.category ?? undefined;
        summary.rating = sw.rating ?? null;
      }
    }
    return summary;
  }

  // ---- AI provider helpers ------------------------------------------------
  function decryptProviderKey(row) {
    if (!row || !row.key_ciphertext || !row.key_iv || !row.key_tag || !row.key_origin) return null;
    const currentOrigin = urlOrigin(row.base_url);
    if (!currentOrigin || row.key_origin !== currentOrigin) return null;
    try {
      return decryptBuffer(
        serverKey,
        { iv: row.key_iv, tag: row.key_tag, ciphertext: row.key_ciphertext },
        `ai-provider:${row.id}:${row.key_origin}`,
      );
    } catch {
      return null;
    }
  }

  function toProviderDto(row, activeId) {
    const keyPresent = Boolean(decryptProviderKey(row));
    const models = safeParseJson(row.models_json, []);
    return {
      id: row.id,
      preset: row.preset ?? null,
      providerName: row.provider_name,
      baseUrl: row.base_url,
      model: row.model,
      models: models.length > 0 ? models : [row.model],
      apiKeyPresent: keyPresent,
      active: activeId === row.id,
      updatedAt: row.updated_at,
    };
  }

  function getActiveProviderRow() {
    const activeId = getKv(db, 'ai_active_provider_id');
    if (activeId) {
      const row = db.prepare('SELECT * FROM ai_providers WHERE id = ?').get(activeId);
      if (row) return row;
    }
    return db.prepare('SELECT * FROM ai_providers ORDER BY updated_at DESC LIMIT 1').get() ?? null;
  }

  function getAiSettingsSummary() {
    const active = getActiveProviderRow();
    if (!active) {
      return {
        enabled: false,
        provider: '',
        baseUrl: '',
        model: '',
        keySet: false,
        keyLast4: '',
        apiKeyPresent: false,
        hasConfig: false,
      };
    }
    const key = decryptProviderKey(active);
    const localNoKey = isLocalAiUrl(active.base_url);
    const ready = Boolean(key) || localNoKey;
    return {
      enabled: ready,
      provider: active.provider_name,
      baseUrl: active.base_url,
      model: active.model,
      keySet: ready,
      keyLast4: '',
      apiKeyPresent: Boolean(key),
      hasConfig: true,
    };
  }

  function insertAiLog(provider, feature, fields, outcome) {
    db.prepare(
      'INSERT INTO ai_logs(id, at, provider, feature, fields_json, outcome) VALUES(?, ?, ?, ?, ?, ?)',
    ).run(randomId('ailog'), nowIso(), provider, feature, JSON.stringify(fields ?? []), outcome);
  }

  // ---- Read-only Workspace Lookup Tools for AI (strictly non-secret!) -----
  const AI_WORKSPACE_TOOLS = [
    {
      type: 'function',
      function: {
        name: 'search_notes',
        description:
          '搜索用户工作台中的普通级（normal）笔记标题、摘要和正文。留空 query 可获取最近更新的普通笔记列表。无法读取私人（private）和秘密（secret）笔记。',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: '搜索关键词，留空表示按更新时间列出最近笔记' },
            limit: { type: 'integer', description: '返回条数上限（1-10，默认 6）' },
          },
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'read_note',
        description: '按笔记 ID 读取单篇普通级（normal）笔记的完整 Markdown 内容。无法读取私人或秘密笔记。',
        parameters: {
          type: 'object',
          properties: {
            id: { type: 'string', description: '笔记 ID（可先通过 search_notes 获取）' },
          },
          required: ['id'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'list_tasks',
        description: '查询用户工作台中的待办与提醒列表。',
        parameters: {
          type: 'object',
          properties: {
            status: { type: 'string', enum: ['todo', 'done', 'all'], description: '筛选状态，默认 todo' },
            query: { type: 'string', description: '可选关键词过滤标题或备注' },
          },
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'search_software',
        description: '查询用户软件库中已收录的普通级软件工具。',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: '可选搜索关键词（名称/用途/分类/官网）' },
            status: { type: 'string', enum: ['want', 'using', 'deprecated', 'all'], description: '可选状态筛选' },
          },
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'get_software_detail',
        description: '按软件 ID 读取某款普通级软件的完整详情（用途、优缺点、评分、备注、平台、分类、标签）以及关联的普通笔记。',
        parameters: {
          type: 'object',
          properties: {
            id: { type: 'string', description: '软件 ID（可先通过 search_software 获取）' },
          },
          required: ['id'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'list_folders_and_tags',
        description: '获取用户笔记和软件库中已有的普通文件夹结构与标签列表，便于自动归类和复用已有标签。不包含保险库和私人文件夹。',
        parameters: {
          type: 'object',
          properties: {
            module: { type: 'string', enum: ['note', 'software', 'all'], description: '模块范围，默认 all' },
          },
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'get_workspace_overview',
        description: '一次性获取工作台概览：待办统计（含逾期与今日到期）、重点待办、最近 5 篇普通笔记、最近 5 款收录软件。适合晨间/每周复盘和全局概览提问。',
        parameters: {
          type: 'object',
          properties: {},
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'search_github_repos',
        description:
          '搜索 GitHub 开源仓库，返回最匹配的仓库全名（owner/repo）、链接、Star 数、语言、简介与官网。当用户提到 GitHub 软件名或开源项目但没有提供完整仓库链接时，必须优先调用此工具找到真实仓库，再调用 fetch_webpage_info 读取 README。',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: '仓库名、软件名或关键词，例如 winshun' },
            limit: { type: 'number', description: '返回条数（1-8，默认 5）' },
          },
          required: ['query'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'web_search',
        description:
          '执行联网网页搜索，返回最相关的网页标题、网址与摘要。当用户询问不带完整链接的软件官网、工具介绍、技术文档或最新公开信息时，先调用此工具找到准确网址，再按需调用 fetch_webpage_info 读取正文。',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: '搜索关键词' },
            limit: { type: 'number', description: '返回条数（1-8，默认 5）' },
          },
          required: ['query'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'fetch_webpage_info',
        description:
          '抓取公开网页或 GitHub 仓库的真实标题、简介、标签与 README 摘要。当用户提供软件官网或 GitHub 链接（或已通过 search_github_repos / web_search 查到链接）要求收录软件或总结网页时，必须先调用此工具获取真实信息再提炼用途，不要猜测网址或写“用途待补充”。',
        parameters: {
          type: 'object',
          properties: {
            url: { type: 'string', description: '要读取简介的完整 http/https 网址' },
          },
          required: ['url'],
        },
      },
    },
  ];

  function loadWebSearchConfig() {
    const stored = getKv(db, 'ai_search_settings');
    const validProviders = new Set(['auto', 'bing', 'tavily', 'bocha', 'searxng']);
    const envProvider = String(process.env.PW_SEARCH_PROVIDER || '').trim().toLowerCase();
    const provider =
      stored?.provider && validProviders.has(stored.provider)
        ? stored.provider
        : validProviders.has(envProvider)
          ? envProvider
          : 'auto';
    const baseUrl = String(stored?.baseUrl ?? process.env.PW_SEARCH_BASE_URL ?? '').trim();
    let apiKey = '';
    if (stored?.keyIv && stored?.keyTag && stored?.keyCiphertext) {
      try {
        apiKey = decryptBuffer(
          serverKey,
          { iv: stored.keyIv, tag: stored.keyTag, ciphertext: stored.keyCiphertext },
          `ai-search:${provider}`,
        ).toString('utf8');
      } catch {
        apiKey = '';
      }
    } else if (!stored?.keyCleared && process.env.PW_SEARCH_API_KEY) {
      apiKey = String(process.env.PW_SEARCH_API_KEY).trim();
    }
    return {
      provider,
      baseUrl,
      apiKey,
      apiKeyPresent: Boolean(apiKey),
    };
  }

  async function executeAiWorkspaceTool(toolName, rawArgs) {
    let args = {};
    try {
      args = typeof rawArgs === 'string' && rawArgs.trim() ? JSON.parse(rawArgs) : rawArgs || {};
    } catch {
      args = {};
    }

    if (toolName === 'search_notes') {
      const q = String(args.query ?? '').trim().toLowerCase();
      const limit = Math.min(10, Math.max(1, Number(args.limit) || 6));
      const folderMap = getFolderMap('note');
      const rows = db
        .prepare("SELECT * FROM items WHERE type = 'note' AND deleted_at IS NULL AND archived = 0 ORDER BY updated_at DESC LIMIT 200")
        .all();
      const hits = [];
      let skippedPrivateCount = 0;
      for (const r of rows) {
        const summary = mapItemSummary(r, folderMap);
        if (summary.effectiveSensitivity !== 'normal') {
          skippedPrivateCount += 1;
          continue;
        }
        const nr = db.prepare('SELECT body_md FROM notes WHERE item_id = ?').get(r.id);
        const body = nr?.body_md ?? '';
        if (q) {
          const hay = `${summary.title} ${summary.snippet} ${summary.tagNames.join(' ')} ${summary.folderName} ${body}`.toLowerCase();
          if (!hay.includes(q)) continue;
        }
        hits.push({
          id: summary.id,
          title: summary.title,
          folderName: summary.folderName,
          tags: summary.tagNames,
          snippet: summary.snippet,
          updatedAt: summary.updatedAt,
        });
        if (hits.length >= limit) break;
      }
      const label = q ? `检索笔记「${q}」` : '查看最近笔记';
      return {
        label,
        summary: `命中 ${hits.length} 篇${skippedPrivateCount > 0 ? `（已自动跳过 ${skippedPrivateCount} 篇私人笔记）` : ''}`,
        result: { notes: hits, skippedPrivateCount },
      };
    }

    if (toolName === 'read_note') {
      const id = String(args.id ?? '').trim();
      const row = db.prepare("SELECT * FROM items WHERE id = ? AND type = 'note' AND deleted_at IS NULL").get(id);
      if (!row) {
        return {
          label: '读取笔记',
          summary: '未找到该笔记',
          result: { error: '未找到该笔记' },
        };
      }
      const summary = mapItemSummary(row, getFolderMap('note'));
      if (summary.effectiveSensitivity !== 'normal') {
        return {
          label: '读取笔记',
          summary: '已拦截私人笔记（需用户手动勾选附带）',
          result: { error: '该笔记属于私人或秘密等级，AI 无权自动读取，请提示用户打开该笔记并手动勾选「附带当前笔记」。' },
        };
      }
      const nr = db.prepare('SELECT body_md FROM notes WHERE item_id = ?').get(id);
      const bodyMd = String(nr?.body_md ?? '');
      const truncated = bodyMd.length > 8000;
      return {
        label: `读取笔记《${summary.title}》`,
        summary: `${bodyMd.length} 字${truncated ? '（已截断）' : ''}`,
        result: {
          id: summary.id,
          title: summary.title,
          folderName: summary.folderName,
          tags: summary.tagNames,
          updatedAt: summary.updatedAt,
          bodyMd: truncated ? `${bodyMd.slice(0, 8000)}\n...(已截断)` : bodyMd,
        },
      };
    }

    if (toolName === 'list_tasks') {
      const status = ['todo', 'done', 'all'].includes(args.status) ? args.status : 'todo';
      const q = String(args.query ?? '').trim().toLowerCase();
      const rows =
        status === 'all'
          ? db.prepare('SELECT * FROM tasks ORDER BY created_at DESC LIMIT 50').all()
          : db.prepare('SELECT * FROM tasks WHERE status = ? ORDER BY created_at DESC LIMIT 50').all(status);
      let items = rows.map(mapTaskRow);
      if (q) {
        items = items.filter((item) => `${item.title} ${item.notes ?? ''}`.toLowerCase().includes(q));
      }
      const limited = items.slice(0, 25);
      const label = q ? `查询待办「${q}」` : status === 'done' ? '查询已完成待办' : status === 'all' ? '查询全部待办' : '查询待办列表';
      return {
        label,
        summary: `共 ${limited.length} 项`,
        result: { tasks: limited },
      };
    }

    if (toolName === 'search_software') {
      const q = String(args.query ?? '').trim().toLowerCase();
      const statusFilter = ['want', 'using', 'deprecated'].includes(args.status) ? args.status : null;
      const folderMap = getFolderMap('software');
      const rows = db
        .prepare("SELECT * FROM items WHERE type = 'software' AND deleted_at IS NULL AND archived = 0 ORDER BY updated_at DESC LIMIT 200")
        .all();
      const hits = [];
      for (const r of rows) {
        const summary = mapItemSummary(r, folderMap);
        if (summary.effectiveSensitivity !== 'normal') continue;
        const sw = db.prepare('SELECT * FROM software WHERE item_id = ?').get(r.id);
        if (!sw || sw.is_draft) continue;
        if (statusFilter && sw.status !== statusFilter) continue;
        if (q) {
          const hay = `${summary.title} ${sw.category ?? ''} ${sw.purpose ?? ''} ${sw.website ?? ''} ${summary.tagNames.join(' ')}`.toLowerCase();
          if (!hay.includes(q)) continue;
        }
        hits.push({
          id: summary.id,
          name: summary.title,
          softwareType: sw.software_type,
          status: sw.status,
          website: sw.website ?? '',
          category: sw.category ?? '',
          purpose: sw.purpose ?? '',
          rating: sw.rating ?? 0,
        });
        if (hits.length >= 15) break;
      }
      const label = q ? `检索软件库「${q}」` : '查看软件库';
      return {
        label,
        summary: `命中 ${hits.length} 款`,
        result: { software: hits },
      };
    }

    if (toolName === 'get_software_detail') {
      const id = String(args.id ?? '').trim();
      const row = db.prepare("SELECT * FROM items WHERE id = ? AND type = 'software' AND deleted_at IS NULL").get(id);
      if (!row) {
        return { label: '读取软件详情', summary: '未找到该软件', result: { error: '未找到该软件' } };
      }
      const summary = mapItemSummary(row, getFolderMap('software'));
      if (summary.effectiveSensitivity !== 'normal') {
        return {
          label: '读取软件详情',
          summary: '已拦截私人条目',
          result: { error: '该软件条目属于私人或秘密等级，AI 无权自动读取。' },
        };
      }
      const detail = buildSoftwareDetail(id).software;
      const linkRows = db.prepare('SELECT from_id, to_id FROM links WHERE from_id = ? OR to_id = ?').all(id, id);
      const noteFolderMap = getFolderMap('note');
      const linkedNotes = [];
      for (const lr of linkRows) {
        const oid = lr.from_id === id ? lr.to_id : lr.from_id;
        const item = db.prepare("SELECT * FROM items WHERE id = ? AND type = 'note' AND deleted_at IS NULL").get(oid);
        if (!item) continue;
        const noteSum = mapItemSummary(item, noteFolderMap);
        if (noteSum.effectiveSensitivity !== 'normal') continue;
        linkedNotes.push({ id: noteSum.id, title: noteSum.title, snippet: noteSum.snippet, updatedAt: noteSum.updatedAt });
      }
      return {
        label: `读取软件《${detail.name}》`,
        summary: linkedNotes.length > 0 ? `含 ${linkedNotes.length} 篇关联笔记` : detail.category || detail.status,
        result: {
          software: {
            id: detail.id,
            name: detail.name,
            softwareType: detail.softwareType,
            status: detail.status,
            website: detail.website,
            downloadUrl: detail.downloadUrl,
            platforms: detail.platforms,
            category: detail.category,
            purpose: detail.purpose,
            pros: detail.pros,
            cons: detail.cons,
            rating: detail.rating,
            notes: detail.notes,
            tags: detail.tagNames,
            updatedAt: detail.updatedAt,
          },
          linkedNotes,
        },
      };
    }

    if (toolName === 'list_folders_and_tags') {
      const mod = ['note', 'software', 'all'].includes(args.module) ? args.module : 'all';
      const pruneNormal = (nodes) =>
        nodes
          .filter((n) => n.effectiveSensitivity === 'normal')
          .map((n) => ({ id: n.id, name: n.name, children: pruneNormal(n.children || []) }));
      const folders = {};
      if (mod === 'all' || mod === 'note') folders.note = pruneNormal(buildFolderTree('note').roots);
      if (mod === 'all' || mod === 'software') folders.software = pruneNormal(buildFolderTree('software').roots);
      const tags = handlers.tagList().tags.slice(0, 80);
      const folderCount = (folders.note?.length ?? 0) + (folders.software?.length ?? 0);
      return {
        label: '读取文件夹与标签体系',
        summary: `${folderCount} 个根文件夹 · ${tags.length} 个标签`,
        result: { folders, tags },
      };
    }

    if (toolName === 'get_workspace_overview') {
      const allTasks = db.prepare('SELECT * FROM tasks ORDER BY created_at DESC LIMIT 100').all().map(mapTaskRow);
      const nowDate = new Date();
      const startOfToday = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate()).getTime();
      const endOfToday = startOfToday + 86_400_000 - 1;
      const todoTasks = allTasks.filter((t) => t.status === 'todo');
      const doneCount = allTasks.filter((t) => t.status === 'done').length;
      const overdue = todoTasks.filter((t) => t.dueAt && new Date(t.dueAt).getTime() < startOfToday);
      const dueToday = todoTasks.filter((t) => {
        if (!t.dueAt) return false;
        const ms = new Date(t.dueAt).getTime();
        return ms >= startOfToday && ms <= endOfToday;
      });
      const urgentTasks = [...overdue, ...dueToday, ...todoTasks.filter((t) => t.priority === 'high')]
        .filter((t, idx, arr) => arr.findIndex((x) => x.id === t.id) === idx)
        .slice(0, 10);

      const noteFolderMap = getFolderMap('note');
      const recentNotes = db
        .prepare("SELECT * FROM items WHERE type = 'note' AND deleted_at IS NULL AND archived = 0 ORDER BY updated_at DESC LIMIT 20")
        .all()
        .map((r) => mapItemSummary(r, noteFolderMap))
        .filter((s) => s.effectiveSensitivity === 'normal')
        .slice(0, 5)
        .map((s) => ({ id: s.id, title: s.title, folderName: s.folderName, updatedAt: s.updatedAt }));

      const swFolderMap = getFolderMap('software');
      const recentSoftware = db
        .prepare(
          `SELECT i.* FROM items i JOIN software s ON s.item_id = i.id
           WHERE i.type = 'software' AND i.deleted_at IS NULL AND i.archived = 0 AND s.is_draft = 0
           ORDER BY i.updated_at DESC LIMIT 20`,
        )
        .all()
        .map((r) => mapItemSummary(r, swFolderMap))
        .filter((s) => s.effectiveSensitivity === 'normal')
        .slice(0, 5)
        .map((s) => ({
          id: s.id,
          name: s.title,
          softwareType: s.softwareType,
          status: s.softwareStatus,
          category: s.category ?? '',
          updatedAt: s.updatedAt,
        }));

      return {
        label: '读取工作台今日概览',
        summary: `${todoTasks.length} 项待办（今日 ${dueToday.length} / 逾期 ${overdue.length}）· ${recentNotes.length} 篇近期笔记`,
        result: {
          tasks: {
            todoCount: todoTasks.length,
            doneCount,
            overdueCount: overdue.length,
            dueTodayCount: dueToday.length,
            urgentTasks,
          },
          recentNotes,
          recentSoftware,
        },
      };
    }

    if (toolName === 'search_github_repos') {
      const q = String(args.query ?? '').trim();
      const limit = Math.min(8, Math.max(1, Number(args.limit) || 5));
      try {
        const res = await searchGitHubRepositories(q, limit);
        const top = res.repositories[0];
        const summary =
          res.repositories.length === 0
            ? '未找到匹配仓库'
            : `命中 ${res.repositories.length} 个仓库${top ? `（首选 ${top.fullName} ★ ${top.stars}）` : ''}`;
        return {
          label: `搜索 GitHub「${q.slice(0, 36)}」`,
          summary,
          result: res,
        };
      } catch (err) {
        return {
          label: `搜索 GitHub「${q.slice(0, 36)}」`,
          summary: err instanceof ServerApiError ? err.message : 'GitHub 搜索失败',
          result: { error: err instanceof ServerApiError ? err.message : 'GitHub 搜索失败' },
        };
      }
    }

    if (toolName === 'web_search') {
      const q = String(args.query ?? '').trim();
      const limit = Math.min(8, Math.max(1, Number(args.limit) || 5));
      const cfg = loadWebSearchConfig();
      const providerLabels = { bing: 'Bing', tavily: 'Tavily', bocha: '博查', searxng: 'SearXNG' };
      try {
        const res = await searchWeb(q, {
          provider: cfg.provider,
          baseUrl: cfg.baseUrl,
          apiKey: cfg.apiKey,
          limit,
        });
        const engineName = providerLabels[res.provider] || res.provider;
        return {
          label: `联网搜索「${q.slice(0, 36)}」`,
          summary:
            res.results.length === 0
              ? `无结果（${engineName}）`
              : `命中 ${res.results.length} 条（${engineName}）`,
          result: res,
        };
      } catch (err) {
        return {
          label: `联网搜索「${q.slice(0, 36)}」`,
          summary: err instanceof ServerApiError ? err.message : '联网搜索失败',
          result: { error: err instanceof ServerApiError ? err.message : '联网搜索失败' },
        };
      }
    }

    if (toolName === 'fetch_webpage_info') {
      const targetUrl = String(args.url ?? '').trim();
      let shortLabel = targetUrl.replace(/^https?:\/\//i, '').slice(0, 42);
      try {
        const u = new URL(targetUrl);
        shortLabel = `${u.hostname.replace(/^www\./, '')}${u.pathname === '/' ? '' : u.pathname}`.slice(0, 46);
      } catch {
        // keep trimmed label
      }
      try {
        const info = await fetchPublicWebpageInfo(targetUrl);
        const parts = [];
        if (typeof info.stars === 'number') parts.push(`★ ${info.stars}`);
        if (info.language) parts.push(info.language);
        parts.push(info.readmeExcerpt ? '已提取 README' : '已提取简介');
        return {
          label: `读取网页「${shortLabel}」`,
          summary: parts.join(' · '),
          result: info,
        };
      } catch (err) {
        return {
          label: `读取网页「${shortLabel}」`,
          summary: err instanceof ServerApiError ? err.message : '无法读取该网页',
          result: { error: err instanceof ServerApiError ? err.message : '无法访问目标网页' },
        };
      }
    }

    return {
      label: `未知工具 ${toolName}`,
      summary: '已忽略',
      result: { error: `不支持的工具：${toolName}` },
    };
  }

  async function runAiChatStream(req = {}, { emit, signal } = {}) {
    const row = getActiveProviderRow();
    if (!row) throw new ServerApiError('AI_NOT_CONFIGURED', '请先在「设置 > AI 模型」中添加并激活供应商', false);
    const key = decryptProviderKey(row);
    if (!key && !isLocalAiUrl(row.base_url)) {
      throw new ServerApiError('AI_NOT_CONFIGURED', '当前 AI 供应商尚未设置 API Key', false);
    }
    const messages = Array.isArray(req.messages) ? req.messages : [];
    if (messages.length === 0) throw new ServerApiError('VALIDATION', '消息不能为空', false);

    const attached = req.attachedNote ?? null;
    if (attached) {
      if (attached.sensitivity === 'secret') {
        throw new ServerApiError('AI_BLOCKED_SECRET', '秘密级内容禁止发送给 AI', false);
      }
      if (attached.sensitivity === 'private' && !attached.allowPrivate) {
        throw new ServerApiError('AI_PRIVATE_CONSENT_REQUIRED', '发送私人笔记需要显式确认', false);
      }
    }

    const allowTools = req.allowWorkspaceTools !== false && req.mode !== 'summarize_to_note';
    const now = new Date();
    const localTime = now.toLocaleString('zh-CN', { hour12: false });
    const systemPromptLines = [
      `你是「个人工作台」内置的智能个人助理（当前本机时间：${localTime}，ISO：${now.toISOString()}）。`,
      '请用自然、清晰、简洁的中文和用户聊天。',
      '严禁索取、记录或重复用户的真实密码、恢复码、TOTP 密钥或 API Key。',
    ];
    if (allowTools) {
      systemPromptLines.push(
        '你可以使用以下只读工具主动查询工作台真实数据、联网搜索或抓取网页简介：search_notes、read_note、list_tasks、search_software、get_software_detail、list_folders_and_tags、get_workspace_overview、search_github_repos、web_search、fetch_webpage_info。',
        '重要规则：',
        '- 当用户只给出软件名称（特别是 GitHub 开源项目）而没有提供完整网址时，严禁凭空猜测 github.com/xxx 链接；必须先调用 search_github_repos（GitHub 开源项目）或 web_search（普通软件官网/网页信息）找到真实链接，再用 fetch_webpage_info 读取 README/官网简介，最后用简洁准确的中文提炼 purpose、category、softwareType、platforms、tags 输出收录卡片。',
        '- 当用户已提供 GitHub 仓库或软件官网链接要求收录/补全软件时，必须先调用 fetch_webpage_info 读取真实简介/README，严禁在未抓取时写「用途待补充」。',
        '- 当用户要求修改/补全已有软件（如“补全之前收录的 XXX 的用途”）时，先用 search_software 找到其 id（必要时配合 search_github_repos / web_search / fetch_webpage_info），再输出 update_software 卡片。',
        '- 当用户要求完成/勾掉/改期某条待办时，先用 list_tasks 找到其 id，再输出 update_task 卡片。',
        '- 当用户要求新建笔记或软件并希望合理归类时，可调用 list_folders_and_tags 复用已有目录和标签。',
        '- 当用户询问今日安排、近期动态或复盘时，优先调用 get_workspace_overview。',
        '- 工具只能读取普通级资料，无法访问保险库和私人笔记，严禁编造不存在的记录。',
      );
    }
    systemPromptLines.push(
      '当用户明确要求写入、修改或关联工作台数据时，请在回复末尾附加一个 ```workspace-action JSON 代码块（单对象或数组），可用结构：',
      '1) 新建笔记: {"kind":"create_note","title":"标题","bodyMd":"完整 Markdown 正文","folderId":"可选已有文件夹ID","tags":["标签"]}',
      '2) 追加到当前笔记: {"kind":"append_note","itemId":"当前笔记ID","heading":"小节名","contentMd":"追加内容"}',
      '3) 创建待办/提醒: {"kind":"create_task","title":"事项","notes":"可选备注","priority":"high|medium|low","dueAt":"ISO时间或null","remindAt":"ISO时间或null","repeat":"none|daily|weekly|monthly"}',
      '4) 更新/完成待办: {"kind":"update_task","id":"待办ID","title":"标题","status":"todo|done","priority":"high|medium|low","dueAt":"ISO时间或null","remindAt":"ISO时间或null","repeat":"none|daily|weekly|monthly","notes":"可选备注"}',
      '5) 收录新软件: {"kind":"create_software","name":"软件名","softwareType":"desktop|web|extension|ai","website":"https://...","category":"简短分类","platforms":["windows","macos","linux","web"],"purpose":"简洁准确的中文用途简介","tags":["可选标签"],"status":"want|using|deprecated"}',
      '6) 更新已有软件: {"kind":"update_software","id":"软件ID","name":"软件名","softwareType":"desktop|web|extension|ai","website":"https://...","category":"简短分类","platforms":["windows","macos","linux","web"],"purpose":"简洁准确的中文用途简介","pros":"可选优点","cons":"可选缺点","tags":["可选标签"],"status":"want|using|deprecated"}',
      '7) 关联笔记与软件: {"kind":"link_items","fromId":"软件ID或笔记ID","toId":"笔记ID或软件ID","fromTitle":"来源标题","toTitle":"目标标题"}',
      '8) 记录账号密码: {"kind":"save_credential","serviceName":"服务名","kindHint":"login|api_key|server|license|secure_note|other","loginUrl":"https://...","username":"用户名/邮箱"}（绝对不要包含 password 字段，并提醒用户在卡片的本地加密密码框填写密码）。',
      '如果用户只是普通聊天或查询，直接正常回复，不要强行输出 workspace-action 代码块。',
    );

    const outbound = [{ role: 'system', content: systemPromptLines.join('\n') }];
    if (attached) {
      outbound.push({
        role: 'system',
        content: `用户主动附带了当前正在编辑的笔记（itemId=${attached.itemId}，标题=${attached.title}）：\n\n${attached.bodyMd}`,
      });
    }
    for (const m of messages.slice(-20)) {
      outbound.push({
        role: m.role === 'assistant' ? 'assistant' : 'user',
        content: String(m.content ?? ''),
      });
    }
    if (req.mode === 'summarize_to_note') {
      outbound.push({
        role: 'user',
        content:
          '请把以上整段对话的核心结论、知识点和后续行动整理成一篇结构清晰的 Markdown 笔记，并在末尾附上 create_note 的 ```workspace-action JSON 代码块。',
      });
    }

    const toolTraces = [];
    const usedFields = ['chat'];
    if (attached) usedFields.push('attachedNote');
    let finalContent = '';
    const MAX_TOOL_ROUNDS = 6;

    try {
      for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
        const allowThisRound = allowTools && round < MAX_TOOL_ROUNDS - 1;
        let roundText = '';
        const turnResult = await streamUpstreamChat({
          baseUrl: row.base_url,
          apiKey: key,
          model: row.model,
          messages: outbound,
          tools: allowThisRound ? AI_WORKSPACE_TOOLS : [],
          timeoutMs: 90_000,
          signal,
          onDelta(delta) {
            roundText += delta;
            if (emit) emit('delta', { delta });
          },
        });

        const textOut = turnResult.content || roundText;
        if (textOut) {
          finalContent += (finalContent ? '\n\n' : '') + textOut;
        }

        if (!turnResult.toolCalls || turnResult.toolCalls.length === 0) {
          break;
        }

        if (!usedFields.includes('workspaceTools')) usedFields.push('workspaceTools');

        outbound.push({
          role: 'assistant',
          content: textOut || null,
          tool_calls: turnResult.toolCalls,
        });

        for (const tc of turnResult.toolCalls) {
          const traceId = tc.id || randomId('tool');
          const toolName = tc.function?.name || 'unknown';
          const toolRunningLabels = {
            search_notes: '正在检索笔记…',
            read_note: '正在读取笔记内容…',
            list_tasks: '正在查询待办列表…',
            search_software: '正在检索软件库…',
            get_software_detail: '正在读取软件详情…',
            list_folders_and_tags: '正在读取目录与标签…',
            get_workspace_overview: '正在汇总工作台概览…',
            search_github_repos: '正在搜索 GitHub 仓库…',
            web_search: '正在联网搜索…',
            fetch_webpage_info: '正在读取网页简介…',
          };
          if (emit) {
            emit('tool', {
              id: traceId,
              tool: toolName,
              label: toolRunningLabels[toolName] || `正在调用 ${toolName}…`,
              summary: '',
              status: 'running',
            });
          }
          const exec = await executeAiWorkspaceTool(toolName, tc.function?.arguments);
          const doneTrace = {
            id: traceId,
            tool: toolName,
            label: exec.label,
            summary: exec.summary,
            status: 'done',
          };
          toolTraces.push(doneTrace);
          if (emit) emit('tool', doneTrace);
          outbound.push({
            role: 'tool',
            tool_call_id: tc.id,
            content: JSON.stringify(exec.result),
          });
        }
      }

      if (!finalContent.trim()) {
        throw new ServerApiError('AI_PROVIDER_ERROR', '模型未返回有效文本内容', false, 502);
      }

      insertAiLog(row.provider_name, 'chat', usedFields, 'success');
      return {
        content: finalContent.trim(),
        providerName: row.provider_name,
        model: row.model,
        toolTraces,
      };
    } catch (err) {
      const outcome = err instanceof ServerApiError && err.code === 'AI_CANCELLED' ? 'cancelled' : 'failed';
      insertAiLog(row.provider_name, 'chat', usedFields, outcome);
      throw err;
    }
  }

  // ---- Note helpers -------------------------------------------------------
  function listItemAttachments(itemId) {
    const rows = db
      .prepare('SELECT id, item_id, name, size, content_type, created_at FROM attachments WHERE item_id = ? ORDER BY created_at ASC')
      .all(itemId);
    return rows.map((r) => ({
      id: r.id,
      itemId: r.item_id,
      name: r.name,
      size: r.size,
      contentType: r.content_type || 'application/octet-stream',
      createdAt: r.created_at,
    }));
  }

  function sanitizeFilename(raw, fallback = 'untitled') {
    const cleaned = String(raw ?? '')
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120);
    return cleaned || fallback;
  }

  function saveAttachmentBuffer({ itemId, name, contentType, buffer }) {
    const cleanItemId = String(itemId ?? '').trim();
    const row = db.prepare("SELECT id FROM items WHERE id = ? AND type = 'note' AND deleted_at IS NULL").get(cleanItemId);
    if (!row) throw new ServerApiError('NOT_FOUND', '未找到目标笔记，无法上传附件', false, 404);
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      throw new ServerApiError('VALIDATION', '附件内容为空', false);
    }
    if (buffer.length > 20 * 1024 * 1024) {
      throw new ServerApiError('VALIDATION', '单个附件不能超过 20 MB', false, 413);
    }
    const id = randomId('att');
    const safeName = sanitizeFilename(name, 'attachment');
    const ext = path.extname(safeName).slice(0, 16);
    const storageName = `${id}${ext}`;
    fs.mkdirSync(attachmentsDir, { recursive: true });
    fs.writeFileSync(path.join(attachmentsDir, storageName), buffer);
    const createdAt = nowIso();
    const mime = String(contentType || 'application/octet-stream').trim() || 'application/octet-stream';
    db.prepare(
      'INSERT INTO attachments(id, item_id, name, size, content_type, storage_name, created_at) VALUES(?, ?, ?, ?, ?, ?, ?)',
    ).run(id, cleanItemId, safeName, buffer.length, mime, storageName, createdAt);
    return {
      attachment: {
        id,
        itemId: cleanItemId,
        name: safeName,
        size: buffer.length,
        contentType: mime,
        createdAt,
      },
    };
  }

  function getAttachmentFile(attachmentId) {
    const cleanId = String(attachmentId ?? '').trim();
    const row = db
      .prepare('SELECT id, item_id, name, size, content_type, storage_name FROM attachments WHERE id = ?')
      .get(cleanId);
    if (!row) throw new ServerApiError('NOT_FOUND', '未找到该附件', false, 404);
    const filePath = path.join(attachmentsDir, path.basename(row.storage_name));
    if (!fs.existsSync(filePath)) {
      throw new ServerApiError('NOT_FOUND', '附件文件在磁盘上不存在', false, 404);
    }
    return {
      id: row.id,
      itemId: row.item_id,
      name: row.name,
      size: row.size,
      contentType: row.content_type || 'application/octet-stream',
      filePath,
    };
  }

  function buildNoteDetail(itemId) {
    const row = db.prepare("SELECT * FROM items WHERE id = ? AND type = 'note' AND deleted_at IS NULL").get(itemId);
    if (!row) throw new ServerApiError('NOT_FOUND', '未找到这条笔记', false, 404);
    const noteRow = db.prepare('SELECT body_md FROM notes WHERE item_id = ?').get(itemId);
    const folderMap = getFolderMap('note');
    const summary = mapItemSummary(row, folderMap);
    return {
      note: {
        ...summary,
        bodyMd: noteRow?.body_md ?? '',
        version: row.version,
        attachments: listItemAttachments(itemId),
      },
      version: row.version,
    };
  }

  function recordNoteVersion(itemId, versionNo, title, bodyMd, source = 'autosave') {
    db.prepare(
      'INSERT INTO note_versions(id, item_id, version_no, title, body_md, source, created_at) VALUES(?, ?, ?, ?, ?, ?, ?)',
    ).run(randomId('ver'), itemId, versionNo, title, bodyMd, source, nowIso());
    // Keep latest 50 versions
    db.prepare(
      `DELETE FROM note_versions WHERE item_id = ? AND id NOT IN (
        SELECT id FROM note_versions WHERE item_id = ? ORDER BY version_no DESC LIMIT 50
      )`,
    ).run(itemId, itemId);
  }

  // ---- Software helpers ---------------------------------------------------
  function buildSoftwareDetail(itemId) {
    const row = db.prepare("SELECT * FROM items WHERE id = ? AND type = 'software' AND deleted_at IS NULL").get(itemId);
    if (!row) throw new ServerApiError('NOT_FOUND', '未找到这条软件记录', false, 404);
    const sw = db.prepare('SELECT * FROM software WHERE item_id = ?').get(itemId);
    const folderMap = getFolderMap('software');
    const summary = mapItemSummary(row, folderMap);
    return {
      software: {
        ...summary,
        name: row.title,
        softwareType: sw?.software_type ?? 'desktop',
        website: sw?.website ?? '',
        downloadUrl: sw?.download_url ?? '',
        platforms: safeParseJson(sw?.platforms_json, []),
        category: sw?.category ?? '',
        purpose: sw?.purpose ?? '',
        pros: sw?.pros ?? '',
        cons: sw?.cons ?? '',
        rating: sw?.rating ?? 0,
        status: sw?.status ?? 'want',
        notes: sw?.notes ?? '',
        version: row.version,
        isDraft: Boolean(sw?.is_draft),
      },
    };
  }

  // ---- Credential helpers -------------------------------------------------
  function buildCredentialDetail(itemId) {
    const row = db.prepare("SELECT * FROM items WHERE id = ? AND type = 'credential' AND deleted_at IS NULL").get(itemId);
    if (!row) throw new ServerApiError('NOT_FOUND', '未找到该凭据条目', false, 404);
    const cred = db.prepare('SELECT * FROM credentials WHERE item_id = ?').get(itemId);
    const folderMap = getFolderMap('credential');
    const folder = row.folder_id ? folderMap.get(row.folder_id) : null;
    const { tagIds, tagNames } = getItemTags(itemId);
    const extra = safeParseJson(cred?.extra_json, {});
    const secretRows = db
      .prepare('SELECT field, updated_at FROM credential_secrets WHERE item_id = ?')
      .all(itemId);
    return {
      credential: {
        id: row.id,
        kind: cred?.kind ?? 'login',
        serviceName: cred?.service_name ?? row.title,
        username: cred?.username ?? '',
        url: cred?.url ?? '',
        bindingNote: cred?.binding_note ?? '',
        notes: cred?.notes ?? '',
        keyName: extra.keyName ?? '',
        host: extra.host ?? '',
        port: extra.port ?? '',
        version: extra.version ?? '',
        expiresAt: extra.expiresAt ?? '',
        encryption: extra.encryption ?? '',
        customFields: Array.isArray(extra.customFields) ? extra.customFields : [],
        softwareId: cred?.software_id ?? null,
        folderId: row.folder_id ?? null,
        folderName: folder?.name ?? '',
        tagIds,
        tagNames,
        favorite: Boolean(row.favorite),
        source: safeParseJson(row.source_json, { type: 'manual' }),
        secretFields: secretRows.map((s) => ({ field: s.field, isSet: true })),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      },
    };
  }

  // ---- Task helper --------------------------------------------------------
  function mapTaskRow(row) {
    return {
      id: row.id,
      title: row.title,
      notes: row.notes ?? undefined,
      status: row.status,
      priority: row.priority,
      dueAt: row.due_at ?? null,
      remindAt: row.remind_at ?? null,
      repeat: row.repeat_rule ?? 'none',
      source: safeParseJson(row.source_json, { type: 'manual' }),
      linkedItemId: row.linked_item_id ?? null,
      linkedItemType: row.linked_item_type ?? null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      completedAt: row.completed_at ?? null,
    };
  }

  // ---- RPC Method Dispatch Table ------------------------------------------
  const handlers = {
    appStatus() {
      checkVaultIdle();
      return {
        workspaceExists: getWorkspaceExists(),
        online: true,
        schemaVersion: 2,
        appVersion: `${SERVER_APP_VERSION}-server`,
      };
    },

    vaultStatus() {
      checkVaultIdle();
      const retryAfterMs = cooldownUntil > Date.now() ? cooldownUntil - Date.now() : undefined;
      return {
        locked: !vaultDek,
        autoLockAt: autoLockIso(),
        ...(retryAfterMs ? { retryAfterMs } : {}),
      };
    },

    workspaceCreate(req = {}) {
      if (getWorkspaceExists()) {
        throw new ServerApiError('VAULT_ALREADY_INITIALIZED', '工作区已初始化', false);
      }
      const password = String(req.masterPassword ?? '');
      if (password.length < 6) {
        throw new ServerApiError('WEAK_MASTER_PASSWORD', '主密码至少需要 6 位', false);
      }
      const { dek, envelope } = createVaultEnvelope(password);
      setKv(db, 'vault_envelope', envelope);
      const settings = loadSettings();
      if (req.backupDir) {
        setKv(db, 'app_settings', { ...settings, backupDir: req.backupDir });
      }
      // Create default Inbox folder for notes if none exists.
      const existingFolder = db.prepare("SELECT id FROM folders WHERE module = 'note' LIMIT 1").get();
      if (!existingFolder) {
        const now = nowIso();
        db.prepare(
          'INSERT INTO folders(id, module, name, parent_id, sensitivity, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?)',
        ).run(randomId('folder'), 'note', '收件箱', null, null, now, now);
      }
      vaultDek = dek;
      touchVault();
      return { ok: true };
    },

    vaultUnlock(req = {}) {
      const now = Date.now();
      if (cooldownUntil > now) {
        throw new ServerApiError('RATE_LIMITED', '尝试次数过多，请稍后再试', true, 429);
      }
      const envelope = getKv(db, 'vault_envelope');
      if (!envelope) {
        throw new ServerApiError('VAULT_NOT_INITIALIZED', '请先初始化工作区', false);
      }
      try {
        const dek = unwrapVaultEnvelope(String(req.masterPassword ?? ''), envelope);
        failedUnlockCount = 0;
        cooldownUntil = 0;
        vaultDek = dek;
        return touchVault();
      } catch {
        failedUnlockCount += 1;
        if (failedUnlockCount >= 5) {
          cooldownUntil = Date.now() + 30_000;
          throw new ServerApiError('RATE_LIMITED', '尝试次数过多，请在 30 秒后重试', true, 429);
        }
        throw new ServerApiError('UNLOCK_FAILED', '主密码不正确', false, 401);
      }
    },

    vaultLock() {
      lockVaultNow();
      return { ok: true };
    },

    vaultTouch() {
      return touchVault();
    },

    vaultChangePassword(req = {}) {
      const dek = requireUnlocked();
      const envelope = getKv(db, 'vault_envelope');
      try {
        const check = unwrapVaultEnvelope(String(req.oldPassword ?? ''), envelope);
        check.fill(0);
      } catch {
        throw new ServerApiError('UNLOCK_FAILED', '原主密码不正确', false, 401);
      }
      const nextPwd = String(req.newPassword ?? '');
      if (nextPwd.length < 6) {
        throw new ServerApiError('WEAK_MASTER_PASSWORD', '新主密码至少需要 6 位', false);
      }
      const backup = handlers.backupNow();
      const nextEnvelope = rewrapVaultEnvelope(nextPwd, dek);
      setKv(db, 'vault_envelope', nextEnvelope);
      return { backupId: backup.id };
    },

    // ---- Settings ---------------------------------------------------------
    settingsGet() {
      return loadSettings();
    },

    settingsSet(req = {}) {
      const current = loadSettings();
      const next = { ...current, ...(req.patch ?? {}) };
      setKv(db, 'app_settings', next);
      if (vaultDek && req.patch?.autoLockMinutes) touchVault();
      return next;
    },

    // ---- Folders ----------------------------------------------------------
    folderList(req = {}) {
      const moduleName = req.module || 'note';
      return { folders: buildFolderTree(moduleName).roots };
    },

    folderCreate(req = {}) {
      const name = String(req.name ?? '').trim();
      if (!name) throw new ServerApiError('VALIDATION', '文件夹名称不能为空', false);
      const id = randomId('folder');
      const now = nowIso();
      db.prepare(
        'INSERT INTO folders(id, module, name, parent_id, sensitivity, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?)',
      ).run(id, req.module || 'note', name, req.parentId ?? null, req.sensitivity ?? null, now, now);
      const node = getFolderMap(req.module || 'note').get(id);
      return { folder: node };
    },

    folderUpdate(req = {}) {
      const row = db.prepare('SELECT * FROM folders WHERE id = ?').get(req.id);
      if (!row) throw new ServerApiError('NOT_FOUND', '未找到文件夹', false, 404);
      const name = req.name !== undefined ? String(req.name).trim() || row.name : row.name;
      const sensitivity = req.sensitivity !== undefined ? req.sensitivity : row.sensitivity;
      const parentId = req.parentId !== undefined ? req.parentId : row.parent_id;
      db.prepare('UPDATE folders SET name = ?, sensitivity = ?, parent_id = ?, updated_at = ? WHERE id = ?').run(
        name,
        sensitivity,
        parentId,
        nowIso(),
        req.id,
      );
      return { folder: getFolderMap(row.module).get(req.id) };
    },

    folderDelete(req = {}) {
      const row = db.prepare('SELECT * FROM folders WHERE id = ?').get(req.id);
      if (!row) throw new ServerApiError('NOT_FOUND', '未找到文件夹', false, 404);
      db.prepare('UPDATE folders SET parent_id = ? WHERE parent_id = ?').run(row.parent_id ?? null, req.id);
      const countRow = db.prepare('SELECT COUNT(*) as c FROM items WHERE folder_id = ? AND deleted_at IS NULL').get(req.id);
      db.prepare('UPDATE items SET folder_id = NULL WHERE folder_id = ?').run(req.id);
      db.prepare('DELETE FROM folders WHERE id = ?').run(req.id);
      return { ok: true, trashedCount: Number(countRow?.c ?? 0) };
    },

    // ---- Tags -------------------------------------------------------------
    tagList() {
      const rows = db
        .prepare(
          `SELECT t.id, t.name, COUNT(it.item_id) as count
           FROM tags t
           LEFT JOIN item_tags it ON it.tag_id = t.id
           LEFT JOIN items i ON i.id = it.item_id AND i.deleted_at IS NULL
           GROUP BY t.id
           ORDER BY t.name ASC`,
        )
        .all();
      return {
        tags: rows.map((r) => ({ id: r.id, name: r.name, count: Number(r.count || 0) })),
      };
    },

    tagEnsure(req = {}) {
      const names = Array.isArray(req.names) ? req.names : [];
      const out = [];
      for (const rawName of names) {
        const name = String(rawName ?? '').trim();
        if (!name) continue;
        let row = db.prepare('SELECT id, name FROM tags WHERE LOWER(name) = LOWER(?)').get(name);
        if (!row) {
          const id = randomId('tag');
          db.prepare('INSERT INTO tags(id, name, created_at) VALUES(?, ?, ?)').run(id, name, nowIso());
          row = { id, name };
        }
        out.push({ id: row.id, name: row.name, count: 0 });
      }
      return { tags: out };
    },

    // ---- Items (notes + software list & flags) ----------------------------
    itemList(req = {}) {
      const type = req.type || 'note';
      const archived = req.archived ? 1 : 0;
      const limit = Math.min(500, Math.max(1, Number(req.limit) || 200));
      const folderMap = getFolderMap(type);

      let sql = 'SELECT * FROM items WHERE type = ? AND deleted_at IS NULL AND archived = ?';
      const params = [type, archived];
      if (req.folderId) {
        sql += ' AND folder_id = ?';
        params.push(req.folderId);
      }
      if (req.favorite) {
        sql += ' AND favorite = 1';
      }
      if (type === 'software') {
        sql += ' AND id IN (SELECT item_id FROM software WHERE is_draft = 0)';
      }

      if (req.sort === 'title') sql += ' ORDER BY pinned DESC, title COLLATE NOCASE ASC';
      else if (req.sort === 'created') sql += ' ORDER BY pinned DESC, created_at DESC';
      else sql += ' ORDER BY pinned DESC, updated_at DESC';

      const rows = db.prepare(sql).all(...params);
      let items = rows.map((row) => mapItemSummary(row, folderMap));
      if (Array.isArray(req.tagIds) && req.tagIds.length > 0) {
        items = items.filter((item) => req.tagIds.some((tid) => item.tagIds.includes(tid)));
      }
      if (req.source) {
        items = items.filter((item) => item.source.type === req.source);
      }
      return { items: items.slice(0, limit), nextCursor: null };
    },

    itemSetFlags(req = {}) {
      const row = db.prepare('SELECT * FROM items WHERE id = ? AND deleted_at IS NULL').get(req.id);
      if (!row) throw new ServerApiError('NOT_FOUND', '未找到条目', false, 404);
      const fav = req.favorite !== undefined ? (req.favorite ? 1 : 0) : row.favorite;
      const pin = req.pinned !== undefined ? (req.pinned ? 1 : 0) : row.pinned;
      const arch = req.archived !== undefined ? (req.archived ? 1 : 0) : row.archived;
      db.prepare('UPDATE items SET favorite = ?, pinned = ?, archived = ?, updated_at = ? WHERE id = ?').run(
        fav,
        pin,
        arch,
        nowIso(),
        req.id,
      );
      const updated = db.prepare('SELECT * FROM items WHERE id = ?').get(req.id);
      return mapItemSummary(updated, getFolderMap(updated.type));
    },

    itemSetSensitivity(req = {}) {
      const row = db.prepare('SELECT * FROM items WHERE id = ? AND deleted_at IS NULL').get(req.id);
      if (!row) throw new ServerApiError('NOT_FOUND', '未找到条目', false, 404);
      if (req.sensitivity === 'secret') {
        throw new ServerApiError('SENSITIVITY_SECRET_USE_VAULT', '秘密等级内容请在保险库中创建。', false);
      }
      db.prepare('UPDATE items SET sensitivity = ?, updated_at = ? WHERE id = ?').run(
        req.sensitivity ?? null,
        nowIso(),
        req.id,
      );
      const updated = db.prepare('SELECT * FROM items WHERE id = ?').get(req.id);
      return mapItemSummary(updated, getFolderMap(updated.type));
    },

    itemMove(req = {}) {
      const row = db.prepare('SELECT * FROM items WHERE id = ? AND deleted_at IS NULL').get(req.id);
      if (!row) throw new ServerApiError('NOT_FOUND', '未找到条目', false, 404);
      db.prepare('UPDATE items SET folder_id = ?, updated_at = ? WHERE id = ?').run(
        req.folderId ?? null,
        nowIso(),
        req.id,
      );
      const updated = db.prepare('SELECT * FROM items WHERE id = ?').get(req.id);
      return mapItemSummary(updated, getFolderMap(updated.type));
    },

    itemTrash(req = {}) {
      db.prepare('UPDATE items SET deleted_at = ?, updated_at = ? WHERE id = ?').run(nowIso(), nowIso(), req.id);
      return { ok: true };
    },

    // ---- Notes ------------------------------------------------------------
    noteGet(req = {}) {
      return buildNoteDetail(req.id);
    },

    noteCreate(req = {}) {
      const id = randomId('note');
      const now = nowIso();
      const title = String(req.title ?? '').trim() || '无标题笔记';
      const bodyMd = String(req.bodyMd ?? '');
      db.prepare(
        `INSERT INTO items(id, type, title, snippet, folder_id, sensitivity, source_json, version, created_at, updated_at)
         VALUES(?, 'note', ?, ?, ?, ?, ?, 1, ?, ?)`,
      ).run(
        id,
        title,
        makeSnippet(bodyMd),
        req.folderId ?? null,
        req.sensitivity ?? null,
        JSON.stringify(req.source ?? { type: 'manual' }),
        now,
        now,
      );
      db.prepare('INSERT INTO notes(item_id, body_md) VALUES(?, ?)').run(id, bodyMd);
      setItemTags(id, req.tagIds ?? []);
      recordNoteVersion(id, 1, title, bodyMd, 'manual');
      return buildNoteDetail(id);
    },

    noteUpdate(req = {}) {
      const row = db.prepare("SELECT * FROM items WHERE id = ? AND type = 'note' AND deleted_at IS NULL").get(req.id);
      if (!row) throw new ServerApiError('NOT_FOUND', '未找到这条笔记', false, 404);
      if (req.version !== undefined && req.version !== row.version) {
        throw new ServerApiError('VERSION_CONFLICT', '此条目已在别处修改。', false, 409);
      }
      const nextVersion = row.version + 1;
      const now = nowIso();
      const title = req.title !== undefined ? String(req.title).trim() || '无标题笔记' : row.title;
      const currentNote = db.prepare('SELECT body_md FROM notes WHERE item_id = ?').get(req.id);
      const bodyMd = req.bodyMd !== undefined ? String(req.bodyMd) : (currentNote?.body_md ?? '');
      const folderId = req.folderId !== undefined ? req.folderId : row.folder_id;

      db.prepare(
        'UPDATE items SET title = ?, snippet = ?, folder_id = ?, version = ?, updated_at = ? WHERE id = ?',
      ).run(title, makeSnippet(bodyMd), folderId, nextVersion, now, req.id);
      db.prepare('UPDATE notes SET body_md = ? WHERE item_id = ?').run(bodyMd, req.id);
      if (req.tagIds !== undefined) setItemTags(req.id, req.tagIds);
      recordNoteVersion(req.id, nextVersion, title, bodyMd, 'autosave');
      return buildNoteDetail(req.id);
    },

    noteVersions(req = {}) {
      const rows = db
        .prepare('SELECT id, version_no, source, created_at FROM note_versions WHERE item_id = ? ORDER BY version_no DESC LIMIT 50')
        .all(req.id);
      return {
        versions: rows.map((r) => ({
          id: r.id,
          version: r.version_no,
          at: r.created_at,
          source: r.source === 'create' ? 'manual' : r.source,
        })),
      };
    },

    noteVersionGet(req = {}) {
      const row = db
        .prepare('SELECT * FROM note_versions WHERE item_id = ? AND id = ?')
        .get(req.id, req.versionId);
      if (!row) throw new ServerApiError('NOT_FOUND', '未找到该版本', false, 404);
      return {
        id: row.id,
        version: row.version_no,
        title: row.title,
        bodyMd: row.body_md,
        source: row.source === 'create' ? 'manual' : row.source,
        at: row.created_at,
      };
    },

    noteVersionRestore(req = {}) {
      const ver = db
        .prepare('SELECT * FROM note_versions WHERE item_id = ? AND id = ?')
        .get(req.id, req.versionId);
      if (!ver) throw new ServerApiError('NOT_FOUND', '未找到该版本', false, 404);
      const row = db.prepare("SELECT * FROM items WHERE id = ? AND type = 'note'").get(req.id);
      if (!row) throw new ServerApiError('NOT_FOUND', '未找到这条笔记', false, 404);
      const nextVersion = row.version + 1;
      const now = nowIso();
      db.prepare('UPDATE items SET title = ?, snippet = ?, version = ?, updated_at = ? WHERE id = ?').run(
        ver.title,
        makeSnippet(ver.body_md),
        nextVersion,
        now,
        req.id,
      );
      db.prepare('UPDATE notes SET body_md = ? WHERE item_id = ?').run(ver.body_md, req.id);
      recordNoteVersion(req.id, nextVersion, ver.title, ver.body_md, 'manual');
      return buildNoteDetail(req.id);
    },

    // ---- Software ---------------------------------------------------------
    softwareGet(req = {}) {
      return buildSoftwareDetail(req.id);
    },

    softwareCreate(req = {}) {
      const name = String(req.name ?? '').trim();
      if (!name) throw new ServerApiError('VALIDATION', '软件名称不能为空', false);
      const id = randomId('sw');
      const now = nowIso();
      const purpose = String(req.purpose ?? '').trim();
      db.prepare(
        `INSERT INTO items(id, type, title, snippet, folder_id, sensitivity, source_json, version, created_at, updated_at)
         VALUES(?, 'software', ?, ?, ?, ?, ?, 1, ?, ?)`,
      ).run(
        id,
        name,
        purpose.slice(0, 140),
        req.folderId ?? null,
        req.sensitivity ?? null,
        JSON.stringify(req.source ?? { type: 'manual' }),
        now,
        now,
      );
      db.prepare(
        `INSERT INTO software(item_id, software_type, website, download_url, platforms_json, category, purpose, pros, cons, rating, status, notes, is_draft)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
      ).run(
        id,
        req.softwareType ?? 'desktop',
        req.website ?? null,
        req.downloadUrl ?? null,
        JSON.stringify(req.platforms ?? []),
        req.category ?? null,
        purpose || null,
        req.pros ?? null,
        req.cons ?? null,
        req.rating ?? null,
        req.status ?? 'want',
        req.notes ?? null,
      );
      setItemTags(id, req.tagIds ?? []);
      return buildSoftwareDetail(id);
    },

    softwareUpdate(req = {}) {
      const row = db.prepare("SELECT * FROM items WHERE id = ? AND type = 'software' AND deleted_at IS NULL").get(req.id);
      if (!row) throw new ServerApiError('NOT_FOUND', '未找到软件记录', false, 404);
      if (req.version !== undefined && req.version !== row.version) {
        throw new ServerApiError('VERSION_CONFLICT', '此条目已在别处修改。', false, 409);
      }
      const sw = db.prepare('SELECT * FROM software WHERE item_id = ?').get(req.id);
      const nextVersion = row.version + 1;
      const now = nowIso();
      const name = req.name !== undefined ? String(req.name).trim() || row.title : row.title;
      const purpose = req.purpose !== undefined ? req.purpose : sw?.purpose;
      db.prepare(
        'UPDATE items SET title = ?, snippet = ?, folder_id = ?, version = ?, updated_at = ? WHERE id = ?',
      ).run(name, String(purpose ?? '').slice(0, 140), req.folderId !== undefined ? req.folderId : row.folder_id, nextVersion, now, req.id);
      db.prepare(
        `UPDATE software SET software_type = ?, website = ?, download_url = ?, platforms_json = ?,
         category = ?, purpose = ?, pros = ?, cons = ?, rating = ?, status = ?, notes = ? WHERE item_id = ?`,
      ).run(
        req.softwareType ?? sw?.software_type ?? 'desktop',
        req.website !== undefined ? req.website : sw?.website,
        req.downloadUrl !== undefined ? req.downloadUrl : sw?.download_url,
        req.platforms !== undefined ? JSON.stringify(req.platforms) : sw?.platforms_json ?? '[]',
        req.category !== undefined ? req.category : sw?.category,
        purpose ?? null,
        req.pros !== undefined ? req.pros : sw?.pros,
        req.cons !== undefined ? req.cons : sw?.cons,
        req.rating !== undefined ? req.rating : sw?.rating,
        req.status ?? sw?.status ?? 'want',
        req.notes !== undefined ? req.notes : sw?.notes,
        req.id,
      );
      if (req.tagIds !== undefined) setItemTags(req.id, req.tagIds);
      return buildSoftwareDetail(req.id);
    },

    softwareCheckDuplicate(req = {}) {
      const name = String(req.name ?? '').trim().toLowerCase();
      const website = String(req.website ?? '').trim().toLowerCase();
      const rows = db
        .prepare(
          `SELECT i.id, i.title, s.website, s.status, s.is_draft FROM items i
           JOIN software s ON s.item_id = i.id
           WHERE i.type = 'software' AND i.deleted_at IS NULL`,
        )
        .all();
      const duplicates = [];
      for (const r of rows) {
        if (req.excludeId && r.id === req.excludeId) continue;
        if (name && r.title.toLowerCase() === name) {
          duplicates.push({
            id: r.id,
            name: r.title,
            status: r.status ?? 'want',
            matchedBy: 'name',
            isDraft: Boolean(r.is_draft),
          });
        } else if (website && r.website && r.website.toLowerCase() === website) {
          duplicates.push({
            id: r.id,
            name: r.title,
            status: r.status ?? 'want',
            matchedBy: 'website',
            isDraft: Boolean(r.is_draft),
          });
        }
      }
      return { duplicates };
    },

    // ---- Links ------------------------------------------------------------
    linkList(req = {}) {
      checkVaultIdle();
      const rows = db
        .prepare('SELECT from_id, to_id FROM links WHERE from_id = ? OR to_id = ?')
        .all(req.itemId, req.itemId);
      const otherIds = rows.map((r) => (r.from_id === req.itemId ? r.to_id : r.from_id));
      const notes = [];
      const credentials = [];
      let lockedCredentialCount = 0;
      for (const oid of otherIds) {
        const item = db.prepare('SELECT * FROM items WHERE id = ? AND deleted_at IS NULL').get(oid);
        if (!item) continue;
        if (item.type === 'note') {
          notes.push({ id: item.id, title: item.title, updatedAt: item.updated_at });
        } else if (item.type === 'credential') {
          if (!vaultDek) {
            lockedCredentialCount += 1;
          } else {
            const cred = db.prepare('SELECT kind, service_name, username FROM credentials WHERE item_id = ?').get(oid);
            credentials.push({
              id: item.id,
              kind: cred?.kind ?? 'login',
              serviceName: cred?.service_name ?? item.title,
              username: cred?.username ?? '',
            });
          }
        }
      }
      return {
        notes,
        credentials,
        credentialsLocked: !vaultDek,
        hasLocked: lockedCredentialCount > 0,
        lockedCount: lockedCredentialCount,
      };
    },

    linkAdd(req = {}) {
      db.prepare('INSERT OR IGNORE INTO links(from_id, to_id, created_at) VALUES(?, ?, ?)').run(
        req.fromId,
        req.toId,
        nowIso(),
      );
      return { ok: true };
    },

    linkRemove(req = {}) {
      db.prepare('DELETE FROM links WHERE (from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?)').run(
        req.fromId,
        req.toId,
        req.toId,
        req.fromId,
      );
      return { ok: true };
    },

    // ---- Drafts -----------------------------------------------------------
    draftList(req = {}) {
      checkVaultIdle();
      if (req.kind === 'credential') {
        const rows = db
          .prepare(
            `SELECT i.id, i.title, i.source_json, i.created_at, c.service_name, c.username
             FROM items i JOIN credentials c ON c.item_id = i.id
             WHERE i.type = 'credential' AND i.deleted_at IS NULL AND c.is_draft = 1`,
          )
          .all();
        if (!vaultDek) return { hasDrafts: rows.length > 0 };
        return {
          hasDrafts: rows.length > 0,
          items: rows.map((r) => ({
            id: r.id,
            kind: 'credential',
            name: r.service_name ?? r.title,
            serviceName: r.service_name ?? r.title,
            username: r.username ?? undefined,
            source: safeParseJson(r.source_json, { type: 'manual' }),
            createdAt: r.created_at,
          })),
        };
      }
      const rows = db
        .prepare(
          `SELECT i.id, i.title, i.source_json, i.created_at
           FROM items i JOIN software s ON s.item_id = i.id
           WHERE i.type = 'software' AND i.deleted_at IS NULL AND s.is_draft = 1`,
        )
        .all();
      return {
        hasDrafts: rows.length > 0,
        items: rows.map((r) => ({
          id: r.id,
          kind: 'software',
          name: r.title,
          source: safeParseJson(r.source_json, { type: 'manual' }),
          createdAt: r.created_at,
        })),
      };
    },

    draftConfirm(req = {}) {
      if (req.kind === 'software') {
        db.prepare('UPDATE software SET is_draft = 0 WHERE item_id = ?').run(req.id);
      }
      return { id: req.id };
    },

    draftDiscard(req = {}) {
      db.prepare('DELETE FROM items WHERE id = ?').run(req.id);
      return { ok: true };
    },

    // ---- Vault Credentials ------------------------------------------------
    credentialList(req = {}) {
      requireUnlocked();
      const limit = Math.min(200, Math.max(1, Number(req.limit) || 50));
      const offset = Math.max(0, Number(req.cursor) || 0);
      const folderMap = getFolderMap('credential');
      let where = "WHERE i.type = 'credential' AND i.deleted_at IS NULL AND c.is_draft = 0";
      const params = [];
      if (req.kind) {
        where += ' AND c.kind = ?';
        params.push(req.kind);
      }
      if (req.folderId) {
        where += ' AND i.folder_id = ?';
        params.push(req.folderId);
      }
      if (req.favorite) {
        where += ' AND i.favorite = 1';
      }
      const totalRow = db
        .prepare(`SELECT COUNT(*) as total FROM items i JOIN credentials c ON c.item_id = i.id ${where}`)
        .get(...params);
      const rows = db
        .prepare(
          `SELECT i.*, c.kind, c.service_name, c.username, c.url
           FROM items i JOIN credentials c ON c.item_id = i.id
           ${where}
           ORDER BY i.updated_at DESC, i.id DESC
           LIMIT ? OFFSET ?`,
        )
        .all(...params, limit, offset);
      const items = rows.map((r) => {
        const folder = r.folder_id ? folderMap.get(r.folder_id) : null;
        const { tagIds, tagNames } = getItemTags(r.id);
        return {
          id: r.id,
          kind: r.kind,
          serviceName: r.service_name,
          username: r.username ?? '',
          url: r.url ?? '',
          folderId: r.folder_id ?? null,
          folderName: folder?.name ?? '',
          tagIds,
          tagNames,
          favorite: Boolean(r.favorite),
          source: safeParseJson(r.source_json, { type: 'manual' }),
          createdAt: r.created_at,
          updatedAt: r.updated_at,
        };
      });
      const total = Number(totalRow?.total ?? items.length);
      const nextCursor = offset + items.length < total ? String(offset + items.length) : null;
      return { items, total, nextCursor };
    },

    credentialGet(req = {}) {
      requireUnlocked();
      return buildCredentialDetail(req.id);
    },

    credentialCreate(req = {}) {
      const dek = requireUnlocked();
      const serviceName = String(req.serviceName ?? '').trim();
      if (!serviceName) throw new ServerApiError('VALIDATION', '服务名不能为空', false);
      const id = randomId('cred');
      const now = nowIso();
      db.prepare(
        `INSERT INTO items(id, type, title, snippet, folder_id, sensitivity, source_json, favorite, version, created_at, updated_at)
         VALUES(?, 'credential', ?, ?, ?, 'secret', ?, ?, 1, ?, ?)`,
      ).run(
        id,
        serviceName,
        req.username ?? '',
        req.folderId ?? null,
        JSON.stringify(req.source ?? { type: 'manual' }),
        req.favorite ? 1 : 0,
        now,
        now,
      );
      const extra = {};
      for (const k of ['keyName', 'host', 'port', 'version', 'expiresAt', 'encryption', 'customFields']) {
        if (req[k] !== undefined) extra[k] = req[k];
      }
      db.prepare(
        `INSERT INTO credentials(item_id, kind, service_name, username, url, binding_note, notes, extra_json, software_id, is_draft)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
      ).run(
        id,
        req.kind ?? 'login',
        serviceName,
        req.username ?? null,
        req.url ?? null,
        req.bindingNote ?? null,
        req.notes ?? null,
        JSON.stringify(extra),
        req.softwareId ?? null,
      );
      setItemTags(id, req.tagIds ?? []);
      const changedFields = [];
      for (const pair of req.secrets ?? []) {
        if (!pair?.field || !pair?.value) continue;
        const enc = encryptBuffer(dek, pair.value, `${id}:${pair.field}`);
        db.prepare(
          'INSERT INTO credential_secrets(item_id, field, iv, tag, ciphertext, updated_at) VALUES(?, ?, ?, ?, ?, ?)',
        ).run(id, pair.field, enc.iv, enc.tag, enc.ciphertext, now);
        changedFields.push(pair.field);
      }
      db.prepare('INSERT INTO credential_history(id, item_id, at, fields_json) VALUES(?, ?, ?, ?)').run(
        randomId('chist'),
        id,
        now,
        JSON.stringify(changedFields.length > 0 ? changedFields : ['serviceName']),
      );
      return buildCredentialDetail(id);
    },

    credentialUpdate(req = {}) {
      const dek = requireUnlocked();
      const row = db.prepare("SELECT * FROM items WHERE id = ? AND type = 'credential' AND deleted_at IS NULL").get(req.id);
      if (!row) throw new ServerApiError('NOT_FOUND', '未找到该凭据', false, 404);
      const cred = db.prepare('SELECT * FROM credentials WHERE item_id = ?').get(req.id);
      const now = nowIso();
      const serviceName = req.serviceName !== undefined ? String(req.serviceName).trim() || row.title : row.title;
      const extra = safeParseJson(cred?.extra_json, {});
      for (const k of ['keyName', 'host', 'port', 'version', 'expiresAt', 'encryption', 'customFields']) {
        if (req[k] !== undefined) extra[k] = req[k];
      }
      db.prepare('UPDATE items SET title = ?, snippet = ?, folder_id = ?, favorite = ?, version = ?, updated_at = ? WHERE id = ?').run(
        serviceName,
        req.username !== undefined ? req.username ?? '' : row.snippet,
        req.folderId !== undefined ? req.folderId : row.folder_id,
        req.favorite !== undefined ? (req.favorite ? 1 : 0) : row.favorite,
        row.version + 1,
        now,
        req.id,
      );
      db.prepare(
        `UPDATE credentials SET kind = ?, service_name = ?, username = ?, url = ?, binding_note = ?, notes = ?, extra_json = ?, software_id = ? WHERE item_id = ?`,
      ).run(
        req.kind ?? cred?.kind ?? 'login',
        serviceName,
        req.username !== undefined ? req.username : cred?.username,
        req.url !== undefined ? req.url : cred?.url,
        req.bindingNote !== undefined ? req.bindingNote : cred?.binding_note,
        req.notes !== undefined ? req.notes : cred?.notes,
        JSON.stringify(extra),
        req.softwareId !== undefined ? req.softwareId : cred?.software_id,
        req.id,
      );
      if (req.tagIds !== undefined) setItemTags(req.id, req.tagIds);
      const changed = [];
      for (const pair of req.secrets ?? []) {
        if (!pair?.field || !pair?.value) continue;
        const enc = encryptBuffer(dek, pair.value, `${req.id}:${pair.field}`);
        db.prepare(
          `INSERT INTO credential_secrets(item_id, field, iv, tag, ciphertext, updated_at) VALUES(?, ?, ?, ?, ?, ?)
           ON CONFLICT(item_id, field) DO UPDATE SET iv = excluded.iv, tag = excluded.tag, ciphertext = excluded.ciphertext, updated_at = excluded.updated_at`,
        ).run(req.id, pair.field, enc.iv, enc.tag, enc.ciphertext, now);
        changed.push(pair.field);
      }
      db.prepare('INSERT INTO credential_history(id, item_id, at, fields_json) VALUES(?, ?, ?, ?)').run(
        randomId('chist'),
        req.id,
        now,
        JSON.stringify(changed.length > 0 ? changed : ['metadata']),
      );
      return buildCredentialDetail(req.id);
    },

    credentialRevealField(req = {}) {
      const dek = requireUnlocked();
      const row = db
        .prepare('SELECT iv, tag, ciphertext FROM credential_secrets WHERE item_id = ? AND field = ?')
        .get(req.id, req.field);
      if (!row) throw new ServerApiError('NOT_FOUND', '未找到该秘密字段', false, 404);
      const value = decryptBuffer(dek, row, `${req.id}:${req.field}`);
      return { value };
    },

    credentialDelete(req = {}) {
      requireUnlocked();
      db.prepare('UPDATE items SET deleted_at = ?, updated_at = ? WHERE id = ?').run(nowIso(), nowIso(), req.id);
      return { ok: true };
    },

    credentialHistory(req = {}) {
      requireUnlocked();
      const rows = db
        .prepare('SELECT id, at, fields_json FROM credential_history WHERE item_id = ? ORDER BY at DESC LIMIT 50')
        .all(req.id);
      return {
        history: rows.map((r) => ({ at: r.at, fields: safeParseJson(r.fields_json, []) })),
      };
    },

    credentialDraftGet(req = {}) {
      requireUnlocked();
      const row = db
        .prepare(
          `SELECT i.*, c.kind, c.service_name, c.username, c.url, c.notes
           FROM items i JOIN credentials c ON c.item_id = i.id
           WHERE i.id = ? AND i.deleted_at IS NULL AND c.is_draft = 1`,
        )
        .get(req.id);
      if (!row) throw new ServerApiError('NOT_FOUND', '未找到该账号草稿', false, 404);
      const { tagIds } = getItemTags(row.id);
      return {
        draft: {
          id: row.id,
          kind: row.kind ?? 'login',
          serviceName: row.service_name ?? row.title,
          username: row.username ?? '',
          url: row.url ?? '',
          websiteUnverified: true,
          source: safeParseJson(row.source_json, { type: 'agent' }),
          createdAt: row.created_at,
          note: row.notes ?? undefined,
          tagIds,
          targetFolderId: row.folder_id ?? null,
          secretFields: [{ field: 'password', isSet: false }],
        },
      };
    },

    credentialDraftComplete(req = {}) {
      requireUnlocked();
      db.prepare('UPDATE credentials SET is_draft = 0 WHERE item_id = ?').run(req.id);
      return handlers.credentialUpdate(req);
    },

    passwordGenerate(req = {}) {
      return { value: generateStrongPassword(req) };
    },

    // ---- Search -----------------------------------------------------------
    searchQuery(req = {}) {
      checkVaultIdle();
      const q = String(req.q ?? '').trim().toLowerCase();
      if (!q) return { groups: [], total: 0, vaultSkipped: !vaultDek };
      const limit = Math.min(100, Math.max(1, Number(req.limit) || 40));
      const allowedTypes = Array.isArray(req.types) && req.types.length > 0 ? req.types : ['note', 'software', 'credential'];
      const groups = [];
      let total = 0;

      for (const type of ['note', 'software', 'credential']) {
        if (!allowedTypes.includes(type)) continue;
        if (type === 'credential' && !vaultDek) continue;
        const rows = db
          .prepare('SELECT * FROM items WHERE type = ? AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 300')
          .all(type);
        const folderMap = getFolderMap(type);
        const hits = [];
        for (const r of rows) {
          let haystack = `${r.title} ${r.snippet}`;
          if (type === 'note') {
            const nr = db.prepare('SELECT body_md FROM notes WHERE item_id = ?').get(r.id);
            if (nr?.body_md) haystack += ` ${nr.body_md}`;
          }
          if (!haystack.toLowerCase().includes(q)) continue;
          const folder = r.folder_id ? folderMap.get(r.folder_id) : null;
          const { tagNames } = getItemTags(r.id);
          const idx = r.title.toLowerCase().indexOf(q);
          hits.push({
            id: r.id,
            type,
            title: r.title,
            titleHighlights: idx >= 0 ? [[idx, idx + q.length]] : [],
            snippet: r.snippet || '',
            highlights: [],
            folderName: folder?.name ?? '',
            tags: tagNames,
            updatedAt: r.updated_at,
          });
          if (hits.length >= limit) break;
        }
        if (hits.length > 0) {
          groups.push({ type, hits });
          total += hits.length;
        }
      }
      return { groups, total, vaultSkipped: !vaultDek };
    },

    // ---- Trash ------------------------------------------------------------
    trashList() {
      checkVaultIdle();
      const rows = db.prepare('SELECT * FROM items WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC').all();
      const now = Date.now();
      return {
        items: rows.map((r) => {
          const delMs = new Date(r.deleted_at).getTime();
          const purgeMs = delMs + 30 * 86_400_000;
          const daysLeft = Math.max(0, Math.ceil((purgeMs - now) / 86_400_000));
          const credLocked = r.type === 'credential' && !vaultDek;
          return {
            id: r.id,
            type: r.type,
            title: credLocked ? '' : r.title,
            deletedAt: r.deleted_at,
            purgeAt: new Date(purgeMs).toISOString(),
            daysLeft,
            credentialLocked: credLocked,
          };
        }),
      };
    },

    trashRestore(req = {}) {
      const row = db.prepare('SELECT * FROM items WHERE id = ? AND deleted_at IS NOT NULL').get(req.id);
      if (!row) throw new ServerApiError('NOT_FOUND', '未找到回收站条目', false, 404);
      if (row.type === 'credential') requireUnlocked();
      const targetFolder = req.folderId !== undefined ? req.folderId : row.folder_id;
      db.prepare('UPDATE items SET deleted_at = NULL, folder_id = ?, updated_at = ? WHERE id = ?').run(
        targetFolder ?? null,
        nowIso(),
        req.id,
      );
      return { ok: true };
    },

    trashPurge(req = {}) {
      const row = db.prepare('SELECT * FROM items WHERE id = ? AND deleted_at IS NOT NULL').get(req.id);
      if (!row) throw new ServerApiError('NOT_FOUND', '未找到回收站条目', false, 404);
      if (row.type === 'credential') requireUnlocked();
      db.prepare('DELETE FROM links WHERE from_id = ? OR to_id = ?').run(req.id, req.id);
      db.prepare('DELETE FROM items WHERE id = ?').run(req.id);
      return { ok: true };
    },

    trashEmpty() {
      const rows = db.prepare('SELECT id, type FROM items WHERE deleted_at IS NOT NULL').all();
      if (rows.some((r) => r.type === 'credential')) requireUnlocked();
      db.prepare('DELETE FROM items WHERE deleted_at IS NOT NULL').run();
      return { ok: true };
    },

    // ---- Capture Draft ----------------------------------------------------
    captureDraftGet() {
      return { draft: getKv(db, 'capture_draft') };
    },

    captureDraftSave(req = {}) {
      setKv(db, 'capture_draft', req.draft ?? null);
      return { ok: true };
    },

    captureDraftClear() {
      deleteKv(db, 'capture_draft');
      return { ok: true };
    },

    // ---- Tasks & Reminders ------------------------------------------------
    taskList(req = {}) {
      const status = req.status ?? 'all';
      const rows =
        status === 'all'
          ? db.prepare('SELECT * FROM tasks ORDER BY created_at DESC').all()
          : db.prepare('SELECT * FROM tasks WHERE status = ? ORDER BY created_at DESC').all(status);
      return { items: rows.map(mapTaskRow) };
    },

    taskCreate(req = {}) {
      const title = String(req.title ?? '').trim();
      if (!title) throw new ServerApiError('VALIDATION', '待办标题不能为空', false);
      const id = randomId('task');
      const now = nowIso();
      db.prepare(
        `INSERT INTO tasks(id, title, notes, status, priority, due_at, remind_at, repeat_rule, source_json, linked_item_id, linked_item_type, created_at, updated_at)
         VALUES(?, ?, ?, 'todo', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        title,
        req.notes?.trim() || null,
        req.priority ?? 'medium',
        req.dueAt ?? null,
        req.remindAt ?? null,
        req.repeat ?? 'none',
        JSON.stringify(req.source ?? { type: 'manual' }),
        req.linkedItemId ?? null,
        req.linkedItemType ?? null,
        now,
        now,
      );
      const row = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
      return { task: mapTaskRow(row) };
    },

    taskUpdate(req = {}) {
      const row = db.prepare('SELECT * FROM tasks WHERE id = ?').get(req.id);
      if (!row) throw new ServerApiError('NOT_FOUND', '未找到该待办', false, 404);
      const now = nowIso();
      const nextStatus = req.status ?? row.status;
      const nextRepeat = req.repeat ?? row.repeat_rule ?? 'none';
      const nextTitle = req.title !== undefined ? String(req.title).trim() || row.title : row.title;
      const nextNotes = req.notes !== undefined ? req.notes : row.notes;
      const nextPriority = req.priority ?? row.priority;
      const nextDue = req.dueAt !== undefined ? req.dueAt : row.due_at;
      const nextRemind = req.remindAt !== undefined ? req.remindAt : row.remind_at;
      const completedAt =
        nextStatus === 'done'
          ? row.completed_at ?? now
          : req.status === 'todo'
            ? null
            : row.completed_at;
      db.prepare(
        `UPDATE tasks SET title = ?, notes = ?, status = ?, priority = ?, due_at = ?, remind_at = ?, repeat_rule = ?, updated_at = ?, completed_at = ? WHERE id = ?`,
      ).run(
        nextTitle,
        nextNotes,
        nextStatus,
        nextPriority,
        nextDue,
        nextRemind,
        nextRepeat,
        now,
        completedAt,
        req.id,
      );
      const updated = db.prepare('SELECT * FROM tasks WHERE id = ?').get(req.id);

      // Auto-renew recurring tasks when transitioning from todo -> done
      let nextTask = null;
      if (row.status !== 'done' && nextStatus === 'done' && nextRepeat !== 'none') {
        const renewedId = randomId('task');
        const renewedDue = advanceRecurrenceIso(nextDue, nextRepeat);
        const renewedRemind = nextRemind ? advanceRecurrenceIso(nextRemind, nextRepeat) : renewedDue;
        db.prepare(
          `INSERT INTO tasks(id, title, notes, status, priority, due_at, remind_at, repeat_rule, source_json, linked_item_id, linked_item_type, created_at, updated_at)
           VALUES(?, ?, ?, 'todo', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          renewedId,
          nextTitle,
          nextNotes ?? null,
          nextPriority,
          renewedDue,
          renewedRemind,
          nextRepeat,
          row.source_json,
          row.linked_item_id ?? null,
          row.linked_item_type ?? null,
          now,
          now,
        );
        const renewedRow = db.prepare('SELECT * FROM tasks WHERE id = ?').get(renewedId);
        nextTask = mapTaskRow(renewedRow);
      }

      return { task: mapTaskRow(updated), ...(nextTask ? { nextTask } : {}) };
    },

    taskDelete(req = {}) {
      db.prepare('DELETE FROM tasks WHERE id = ?').run(req.id);
      return { ok: true };
    },

    // ---- AI Multi-Provider & Real Upstream Calls --------------------------
    aiSettingsGet() {
      return getAiSettingsSummary();
    },

    aiSettingsSet(req = {}) {
      const active = getActiveProviderRow();
      if (req.enabled === false && active) {
        handlers.aiProviderUpsert({
          id: active.id,
          providerName: active.provider_name,
          baseUrl: active.base_url,
          model: active.model,
          clearApiKey: true,
        });
        return getAiSettingsSummary();
      }
      handlers.aiProviderUpsert({
        id: active?.id,
        providerName: req.provider ?? active?.provider_name ?? 'OpenAI',
        baseUrl: req.baseUrl ?? active?.base_url ?? 'https://api.openai.com/v1',
        model: req.model ?? active?.model ?? 'gpt-4o-mini',
        apiKey: req.apiKey,
        clearApiKey: req.clearApiKey,
        setActive: true,
      });
      return getAiSettingsSummary();
    },

    aiProviderList() {
      const activeId = getKv(db, 'ai_active_provider_id');
      const rows = db.prepare('SELECT * FROM ai_providers ORDER BY updated_at DESC').all();
      return {
        providers: rows.map((r) => toProviderDto(r, activeId)),
        activeProviderId: activeId ?? rows[0]?.id ?? null,
      };
    },

    aiProviderUpsert(req = {}) {
      const providerName = String(req.providerName ?? '').trim();
      const model = String(req.model ?? '').trim();
      if (!providerName || providerName.length > 50) {
        throw new ServerApiError('VALIDATION', '提供方名称需为 1–50 个字符', false);
      }
      if (!model || model.length > 100) {
        throw new ServerApiError('VALIDATION', '模型名称需为 1–100 个字符', false);
      }
      const baseUrl = normalizeAiBaseUrl(req.baseUrl);
      const newOrigin = urlOrigin(baseUrl);
      if (req.apiKey && req.clearApiKey) {
        throw new ServerApiError('VALIDATION', '不能同时设置和清除 API Key', false);
      }

      const id = (req.id && String(req.id).trim()) || randomId('provider');
      const existing = db.prepare('SELECT * FROM ai_providers WHERE id = ?').get(id);
      let keyOrigin = existing?.key_origin ?? null;
      let keyIv = existing?.key_iv ?? null;
      let keyTag = existing?.key_tag ?? null;
      let keyCipher = existing?.key_ciphertext ?? null;

      if (req.clearApiKey) {
        keyOrigin = null;
        keyIv = null;
        keyTag = null;
        keyCipher = null;
      } else if (req.apiKey) {
        const enc = encryptBuffer(serverKey, req.apiKey, `ai-provider:${id}:${newOrigin}`);
        keyOrigin = newOrigin;
        keyIv = enc.iv;
        keyTag = enc.tag;
        keyCipher = enc.ciphertext;
      } else if (keyOrigin && keyOrigin !== newOrigin) {
        // Host changed: clear stored key so it is never sent to a new host.
        keyOrigin = null;
        keyIv = null;
        keyTag = null;
        keyCipher = null;
      }

      const mergedModels = Array.from(
        new Set([model, ...(Array.isArray(req.models) ? req.models : safeParseJson(existing?.models_json, []))].map((m) => String(m).trim()).filter(Boolean)),
      ).slice(0, 200);
      const now = nowIso();
      db.prepare(
        `INSERT INTO ai_providers(id, preset, provider_name, base_url, model, models_json, key_origin, key_iv, key_tag, key_ciphertext, updated_at)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           preset = excluded.preset,
           provider_name = excluded.provider_name,
           base_url = excluded.base_url,
           model = excluded.model,
           models_json = excluded.models_json,
           key_origin = excluded.key_origin,
           key_iv = excluded.key_iv,
           key_tag = excluded.key_tag,
           key_ciphertext = excluded.key_ciphertext,
           updated_at = excluded.updated_at`,
      ).run(
        id,
        req.preset ?? existing?.preset ?? null,
        providerName,
        baseUrl,
        model,
        JSON.stringify(mergedModels),
        keyOrigin,
        keyIv,
        keyTag,
        keyCipher,
        now,
      );

      let activeId = getKv(db, 'ai_active_provider_id');
      if (req.setActive || !activeId) {
        activeId = id;
        setKv(db, 'ai_active_provider_id', id);
      }
      const saved = db.prepare('SELECT * FROM ai_providers WHERE id = ?').get(id);
      return {
        provider: toProviderDto(saved, activeId),
        activeProviderId: activeId,
      };
    },

    aiProviderDelete(req = {}) {
      db.prepare('DELETE FROM ai_providers WHERE id = ?').run(req.id);
      let activeId = getKv(db, 'ai_active_provider_id');
      if (activeId === req.id) {
        const next = db.prepare('SELECT id FROM ai_providers ORDER BY updated_at DESC LIMIT 1').get();
        activeId = next?.id ?? null;
        if (activeId) setKv(db, 'ai_active_provider_id', activeId);
        else deleteKv(db, 'ai_active_provider_id');
      }
      return { ok: true, activeProviderId: activeId };
    },

    aiProviderActivate(req = {}) {
      const row = db.prepare('SELECT * FROM ai_providers WHERE id = ?').get(req.id);
      if (!row) throw new ServerApiError('NOT_FOUND', '未找到对应的 AI 供应商', false, 404);
      if (req.model) {
        const model = String(req.model).trim();
        const models = safeParseJson(row.models_json, []);
        if (!models.includes(model)) models.unshift(model);
        db.prepare('UPDATE ai_providers SET model = ?, models_json = ?, updated_at = ? WHERE id = ?').run(
          model,
          JSON.stringify(models),
          nowIso(),
          req.id,
        );
      }
      setKv(db, 'ai_active_provider_id', req.id);
      const updated = db.prepare('SELECT * FROM ai_providers WHERE id = ?').get(req.id);
      return {
        provider: toProviderDto(updated, req.id),
        activeProviderId: req.id,
      };
    },

    async aiModelsFetch(req = {}) {
      const normalized = normalizeAiBaseUrl(req.baseUrl);
      let key = req.apiKey ? String(req.apiKey).trim() : null;
      if (!key && req.providerId) {
        const row = db.prepare('SELECT * FROM ai_providers WHERE id = ?').get(req.providerId);
        if (row && urlOrigin(row.base_url) === urlOrigin(normalized)) {
          key = decryptProviderKey(row);
        }
      }
      return fetchUpstreamModels(normalized, key);
    },

    async aiTest(req = {}) {
      const row = req.providerId
        ? db.prepare('SELECT * FROM ai_providers WHERE id = ?').get(req.providerId)
        : getActiveProviderRow();
      if (!row) throw new ServerApiError('AI_NOT_CONFIGURED', '尚未配置 AI 供应商', false);
      const key = decryptProviderKey(row);
      if (!key && !isLocalAiUrl(row.base_url)) {
        throw new ServerApiError('AI_NOT_CONFIGURED', '该供应商尚未设置 API Key', false);
      }
      const started = Date.now();
      try {
        await callUpstreamChat(row.base_url, key, row.model, [{ role: 'user', content: 'ping' }], 25_000);
        const latencyMs = Date.now() - started;
        insertAiLog(row.provider_name, 'connection_test', [], 'success');
        return { ok: true, message: '连接成功', errorCode: null, latencyMs };
      } catch (err) {
        const latencyMs = Date.now() - started;
        const code = err instanceof ServerApiError ? err.code : 'AI_PROVIDER_ERROR';
        const message = err instanceof ServerApiError ? err.message : '连接失败';
        insertAiLog(row.provider_name, 'connection_test', [], 'failed');
        return { ok: false, message, errorCode: code, latencyMs };
      }
    },

    async aiChat(req = {}) {
      return runAiChatStream(req);
    },

    aiSearchSettingsGet() {
      const cfg = loadWebSearchConfig();
      return {
        provider: cfg.provider,
        baseUrl: cfg.baseUrl,
        apiKeyPresent: cfg.apiKeyPresent,
      };
    },

    aiSearchSettingsSet(req = {}) {
      const validProviders = new Set(['auto', 'bing', 'tavily', 'bocha', 'searxng']);
      const provider = String(req.provider ?? 'auto').trim().toLowerCase();
      if (!validProviders.has(provider)) {
        throw new ServerApiError('VALIDATION', '不支持的搜索引擎类型', false);
      }
      const baseUrl = String(req.baseUrl ?? '').trim().replace(/\/+$/, '');
      if (provider === 'searxng' && (!baseUrl || !/^https?:\/\//i.test(baseUrl))) {
        throw new ServerApiError('VALIDATION', '使用 SearXNG 时请填写有效的 http/https 地址', false);
      }
      if (req.apiKey && req.clearApiKey) {
        throw new ServerApiError('VALIDATION', '不能同时设置和清除搜索 API Key', false);
      }

      const prev = getKv(db, 'ai_search_settings') || {};
      let keyIv = prev.provider === provider ? prev.keyIv ?? null : null;
      let keyTag = prev.provider === provider ? prev.keyTag ?? null : null;
      let keyCiphertext = prev.provider === provider ? prev.keyCiphertext ?? null : null;
      let keyCleared = Boolean(prev.keyCleared);

      if (req.clearApiKey) {
        keyIv = null;
        keyTag = null;
        keyCiphertext = null;
        keyCleared = true;
      } else if (req.apiKey && String(req.apiKey).trim()) {
        const enc = encryptBuffer(serverKey, String(req.apiKey).trim(), `ai-search:${provider}`);
        keyIv = enc.iv;
        keyTag = enc.tag;
        keyCiphertext = enc.ciphertext;
        keyCleared = false;
      }

      setKv(db, 'ai_search_settings', {
        provider,
        baseUrl,
        keyIv,
        keyTag,
        keyCiphertext,
        keyCleared,
        updatedAt: nowIso(),
      });
      const next = loadWebSearchConfig();
      return {
        provider: next.provider,
        baseUrl: next.baseUrl,
        apiKeyPresent: next.apiKeyPresent,
      };
    },

    aiLogList() {
      const rows = db.prepare('SELECT * FROM ai_logs ORDER BY at DESC LIMIT 100').all();
      return {
        logs: rows.map((r) => ({
          id: r.id,
          at: r.at,
          provider: r.provider,
          feature: r.feature,
          fields: safeParseJson(r.fields_json, []),
          outcome: r.outcome,
        })),
      };
    },

    aiLogClear() {
      db.prepare('DELETE FROM ai_logs').run();
      return { ok: true };
    },

    // ---- Backup & Agents stubs (safe honest responses) --------------------
    backupStatus() {
      const targetDir = loadSettings().backupDir || backupDir;
      const files = fs.existsSync(targetDir) ? fs.readdirSync(targetDir).filter((f) => f.endsWith('.db')) : [];
      const latest = files.sort().at(-1);
      const stat = latest ? fs.statSync(path.join(targetDir, latest)) : null;
      return {
        state: latest ? 'success' : 'idle',
        lastSuccessAt: stat ? stat.mtime.toISOString() : null,
        fileSizeBytes: stat ? stat.size : 0,
        location: targetDir,
      };
    },

    backupNow() {
      requireUnlocked();
      const targetDir = loadSettings().backupDir || backupDir;
      fs.mkdirSync(targetDir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const fileName = `workspace-backup-${stamp}.db`;
      const target = path.join(targetDir, fileName);
      db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
      const stat = fs.statSync(target);
      return {
        id: fileName,
        createdAt: nowIso(),
        fileName,
        filePath: target,
        sizeBytes: stat.size,
        verified: true,
      };
    },

    backupList() {
      const targetDir = loadSettings().backupDir || backupDir;
      if (!fs.existsSync(targetDir)) return { backups: [] };
      const files = fs.readdirSync(targetDir).filter((f) => f.endsWith('.db')).sort().reverse();
      return {
        backups: files.map((fileName) => {
          const full = path.join(targetDir, fileName);
          const stat = fs.statSync(full);
          return {
            id: fileName,
            createdAt: stat.mtime.toISOString(),
            fileName,
            filePath: full,
            sizeBytes: stat.size,
            verified: true,
            schemaVersion: 2,
          };
        }),
      };
    },

    backupDelete(req = {}) {
      const targetDir = loadSettings().backupDir || backupDir;
      const safeName = path.basename(String(req.id ?? ''));
      if (!safeName.endsWith('.db')) throw new ServerApiError('VALIDATION', '无效的备份文件名', false);
      const full = path.join(targetDir, safeName);
      if (fs.existsSync(full)) fs.unlinkSync(full);
      return { ok: true };
    },

    backupSetDir(req = {}) {
      const dir = String(req.dir ?? '').trim();
      if (!dir) throw new ServerApiError('VALIDATION', '备份目录不能为空', false);
      fs.mkdirSync(dir, { recursive: true });
      const current = loadSettings();
      setKv(db, 'app_settings', { ...current, backupDir: dir });
      return { ok: true };
    },

    backupDrill(req = {}) {
      const backupId = path.basename(String(req.backupId ?? '').trim());
      const masterPassword = String(req.masterPassword ?? '');
      if (!backupId || !backupId.endsWith('.db')) {
        throw new ServerApiError('VALIDATION', '请选择有效的备份文件', false);
      }
      if (!masterPassword) {
        throw new ServerApiError('VALIDATION', '请输入主密码以验证备份', false);
      }
      const targetDir = loadSettings().backupDir || backupDir;
      const fullPath = path.join(targetDir, backupId);
      if (!fs.existsSync(fullPath)) {
        throw new ServerApiError('NOT_FOUND', '未找到指定的备份文件', false, 404);
      }

      const stat = fs.statSync(fullPath);
      const warnings = [];
      let checkDb;
      try {
        checkDb = new DatabaseSync(fullPath, { readOnly: true });
        const integrity = checkDb.prepare('PRAGMA integrity_check;').get();
        const integrityVal = integrity ? Object.values(integrity)[0] : 'error';
        if (integrityVal !== 'ok') {
          throw new ServerApiError('BACKUP_CORRUPT', `备份文件完整性校验失败：${integrityVal}`, false);
        }

        const envRow = checkDb.prepare("SELECT value_json FROM kv_store WHERE key = 'vault_envelope'").get();
        let vaultPresent = false;
        if (envRow?.value_json) {
          vaultPresent = true;
          const envelope = JSON.parse(envRow.value_json);
          try {
            const dek = unwrapVaultEnvelope(masterPassword, envelope);
            dek.fill(0);
          } catch {
            throw new ServerApiError('VAULT_INVALID_PASSWORD', '主密码不正确，无法解密该备份', false, 401);
          }
        } else {
          warnings.push('该备份中尚未初始化保险库主密钥');
        }

        const countOf = (sql) => {
          try {
            return Number(checkDb.prepare(sql).get()?.c ?? 0);
          } catch {
            return 0;
          }
        };

        const counts = {
          notes: countOf("SELECT COUNT(*) AS c FROM items WHERE type = 'note' AND deleted_at IS NULL"),
          software: countOf("SELECT COUNT(*) AS c FROM items WHERE type = 'software' AND deleted_at IS NULL"),
          credentials: countOf("SELECT COUNT(*) AS c FROM items WHERE type = 'credential' AND deleted_at IS NULL"),
          attachments: countOf('SELECT COUNT(*) AS c FROM attachments'),
          versions: countOf('SELECT COUNT(*) AS c FROM note_versions'),
          tags: countOf('SELECT COUNT(*) AS c FROM tags'),
          folders: countOf('SELECT COUNT(*) AS c FROM folders'),
        };

        return {
          ok: true,
          counts,
          attachmentsVerified: true,
          vaultPresent,
          totalBytes: stat.size,
          warnings,
        };
      } catch (err) {
        if (err instanceof ServerApiError) throw err;
        throw new ServerApiError('BACKUP_CORRUPT', '备份文件损坏或无法读取', false);
      } finally {
        try {
          checkDb?.close();
        } catch {
          // ignore
        }
      }
    },

    backupRestore(req = {}) {
      // First verify SQLite integrity & master password against the backup file
      handlers.backupDrill(req);
      const backupId = path.basename(String(req.backupId ?? '').trim());
      const targetDir = loadSettings().backupDir || backupDir;
      const fullPath = path.join(targetDir, backupId);

      // Take a pre-restore safety snapshot of the live database
      try {
        fs.mkdirSync(targetDir, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const safetyPath = path.join(targetDir, `workspace-pre-restore-${stamp}.db`);
        db.exec(`VACUUM INTO '${safetyPath.replace(/'/g, "''")}'`);
      } catch {
        // best-effort safety snapshot
      }

      lockVaultNow();
      try {
        db.close();
      } catch {
        // ignore
      }

      for (const suffix of ['-wal', '-shm']) {
        const walFile = `${dbPath}${suffix}`;
        if (fs.existsSync(walFile)) {
          try {
            fs.unlinkSync(walFile);
          } catch {
            // ignore
          }
        }
      }

      fs.copyFileSync(fullPath, dbPath);
      const reopened = openWorkspaceDb(dataDir);
      db = reopened.db;
      dbPath = reopened.dbPath;
      return { ok: true };
    },

    attachmentRemove(req = {}) {
      const itemId = String(req.itemId ?? '').trim();
      const attachmentId = String(req.attachmentId ?? '').trim();
      const row = db
        .prepare('SELECT id, storage_name FROM attachments WHERE id = ? AND item_id = ?')
        .get(attachmentId, itemId);
      if (!row) throw new ServerApiError('NOT_FOUND', '未找到要移除的附件', false, 404);
      db.prepare('DELETE FROM attachments WHERE id = ?').run(attachmentId);
      const filePath = path.join(attachmentsDir, path.basename(row.storage_name));
      if (fs.existsSync(filePath)) {
        try {
          fs.unlinkSync(filePath);
        } catch {
          // ignore unlink errors
        }
      }
      return { ok: true };
    },

    noteExportMarkdown(req = {}) {
      const id = String(req.id ?? '').trim();
      const includePrivate = Boolean(req.includePrivate);
      const detail = buildNoteDetail(id).note;
      if (detail.effectiveSensitivity === 'secret') {
        throw new ServerApiError('FORBIDDEN', '秘密级条目不允许导出', false, 403);
      }
      if (detail.effectiveSensitivity === 'private' && !includePrivate) {
        throw new ServerApiError('EXPORT_PRIVATE_NOT_AUTHORIZED', '导出私人笔记需要明确勾选授权', false, 403);
      }
      const frontmatter = [
        '---',
        `title: "${String(detail.title || '').replace(/"/g, '\\"')}"`,
        `folder: "${String(detail.folderName || '').replace(/"/g, '\\"')}"`,
        `tags: [${(detail.tagNames || []).map((t) => `"${String(t).replace(/"/g, '\\"')}"`).join(', ')}]`,
        `updatedAt: "${detail.updatedAt}"`,
        '---',
        '',
      ].join('\n');
      const content = `${frontmatter}${detail.bodyMd || ''}\n`;
      const fileName = `${sanitizeFilename(detail.title, 'note')}.md`;
      return { path: fileName, fileName, content };
    },

    exportPreview(req = {}) {
      const scope = req.scope;
      const includePrivateSet = new Set(Array.isArray(req.includePrivateItemIds) ? req.includePrivateItemIds : []);
      if (!scope || !['allOrdinary', 'folder', 'items'].includes(scope.kind)) {
        throw new ServerApiError('VALIDATION', '导出范围无效', false);
      }

      const noteFolderMap = getFolderMap('note');
      const swFolderMap = getFolderMap('software');
      let candidates = [];

      if (scope.kind === 'allOrdinary') {
        candidates = db
          .prepare("SELECT * FROM items WHERE type IN ('note', 'software') AND deleted_at IS NULL ORDER BY updated_at DESC")
          .all();
      } else if (scope.kind === 'folder') {
        const fid = String(scope.folderId ?? '').trim();
        const folderExists = db.prepare('SELECT id FROM folders WHERE id = ?').get(fid);
        if (!folderExists) throw new ServerApiError('NOT_FOUND', '未找到指定的导出文件夹', false, 404);
        candidates = db
          .prepare("SELECT * FROM items WHERE type IN ('note', 'software') AND deleted_at IS NULL AND folder_id = ? ORDER BY updated_at DESC")
          .all(fid);
      } else if (scope.kind === 'items') {
        const ids = Array.isArray(scope.itemIds) ? scope.itemIds.map((x) => String(x).trim()).filter(Boolean) : [];
        if (ids.length === 0) throw new ServerApiError('VALIDATION', '请至少选择一个条目', false);
        const placeholders = ids.map(() => '?').join(',');
        candidates = db
          .prepare(`SELECT * FROM items WHERE id IN (${placeholders}) AND type IN ('note', 'software') AND deleted_at IS NULL`)
          .all(...ids);
      }

      const selectedIds = [];
      let excludedPrivateCount = 0;
      let attachmentsCount = 0;
      let totalBytes = 0;

      for (const r of candidates) {
        const folderMap = r.type === 'note' ? noteFolderMap : swFolderMap;
        const summary = mapItemSummary(r, folderMap);
        if (summary.effectiveSensitivity === 'secret') continue;
        if (summary.effectiveSensitivity === 'private' && !includePrivateSet.has(r.id)) {
          excludedPrivateCount += 1;
          continue;
        }
        selectedIds.push({ id: r.id, type: r.type });
        if (r.type === 'note') {
          const nr = db.prepare('SELECT body_md FROM notes WHERE item_id = ?').get(r.id);
          totalBytes += Buffer.byteLength(nr?.body_md ?? '', 'utf8') + Buffer.byteLength(summary.title, 'utf8');
          const atts = listItemAttachments(r.id);
          attachmentsCount += atts.length;
          for (const a of atts) totalBytes += a.size;
        } else {
          const sw = db.prepare('SELECT * FROM software WHERE item_id = ?').get(r.id);
          totalBytes += Buffer.byteLength(JSON.stringify(sw || {}), 'utf8');
        }
      }

      const planId = randomId('exp');
      const expiresAt = new Date(Date.now() + 15 * 60_000).toISOString();
      exportPlans.set(planId, {
        planId,
        expiresAt: Date.now() + 15 * 60_000,
        items: selectedIds,
        attachmentsCount,
      });

      // Prune expired plans
      const nowMs = Date.now();
      for (const [k, v] of exportPlans.entries()) {
        if (v.expiresAt < nowMs) exportPlans.delete(k);
      }

      return {
        planId,
        expiresAt,
        itemsCount: selectedIds.length,
        attachmentsCount,
        totalBytes,
        excludedPrivateCount,
      };
    },

    exportRun(req = {}) {
      const planId = String(req.planId ?? '').trim();
      const plan = exportPlans.get(planId);
      if (!plan) {
        throw new ServerApiError('EXPORT_PLAN_NOT_FOUND', '导出预览计划不存在或已失效，请重新预览', false, 404);
      }
      if (plan.expiresAt < Date.now()) {
        exportPlans.delete(planId);
        throw new ServerApiError('EXPORT_PLAN_STALE', '导出预览已过期，请重新预览', false, 409);
      }
      exportPlans.delete(planId);

      const exportedNotes = [];
      const exportedSoftware = [];
      for (const entry of plan.items) {
        try {
          if (entry.type === 'note') {
            exportedNotes.push(buildNoteDetail(entry.id).note);
          } else if (entry.type === 'software') {
            exportedSoftware.push(buildSoftwareDetail(entry.id).software);
          }
        } catch {
          // skip items deleted after preview
        }
      }

      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      if (exportedNotes.length === 1 && exportedSoftware.length === 0) {
        const note = exportedNotes[0];
        const fileName = `${sanitizeFilename(note.title, 'note')}.md`;
        const content = `# ${note.title}\n\n${note.bodyMd || ''}\n`;
        return {
          path: fileName,
          fileName,
          mimeType: 'text/markdown; charset=utf-8',
          content,
          itemsCount: 1,
          attachmentsCount: note.attachments?.length ?? 0,
        };
      }

      const fileName = `personal-workspace-export-${stamp}.json`;
      const bundle = {
        exportedAt: nowIso(),
        schemaVersion: 2,
        notes: exportedNotes,
        software: exportedSoftware,
      };
      return {
        path: fileName,
        fileName,
        mimeType: 'application/json; charset=utf-8',
        content: JSON.stringify(bundle, null, 2),
        itemsCount: exportedNotes.length + exportedSoftware.length,
        attachmentsCount: plan.attachmentsCount,
      };
    },

    agentList() {
      return { agents: [] };
    },

    auditLogClear() {
      db.prepare('DELETE FROM ai_logs').run();
      return { ok: true };
    },
  };

  return {
    dbPath,
    handlers,
    runAiChatStream,
    executeAiWorkspaceTool,
    saveAttachmentBuffer,
    getAttachmentFile,
    shutdown() {
      lockVaultNow();
      try {
        db.close();
      } catch {
        // ignore
      }
    },
  };
}
