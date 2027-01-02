import { parseAiChatOutput } from '@/features/ai/aiActionParser';
import { ApiError } from './errors';
import type {
  ApiCapabilities,
  ApiClient,
  AiChatRequest,
  AiChatResponse,
  AiChatStreamCallbacks,
  AiToolTrace,
  CredentialCopyFieldRequest,
  CredentialCopyFieldResult,
  OpenExternalRequest,
} from './types';

export const SERVER_URL_STORAGE_KEY = 'pw.serverUrl';
export const SERVER_TOKEN_STORAGE_KEY = 'pw.serverToken';

/**
 * Default server base URL:
 * - When served from Vite dev/preview (`:1420` / `:4173`), default to `http://localhost:3180`.
 * - When served directly by the PersonalWorkspace server itself (e.g. NAS/Docker/port 3180),
 *   use same-origin (`window.location.origin`).
 */
export function resolveDefaultServerUrl(): string {
  if (import.meta.env.VITE_SERVER_URL) {
    return String(import.meta.env.VITE_SERVER_URL).replace(/\/+$/, '');
  }
  if (typeof window !== 'undefined' && window.location?.origin) {
    const port = window.location.port;
    const host = window.location.hostname;
    if ((host === 'localhost' || host === '127.0.0.1') && (port === '1420' || port === '4173')) {
      return `http://${host}:3180`;
    }
    if (window.location.protocol === 'http:' || window.location.protocol === 'https:') {
      return window.location.origin.replace(/\/+$/, '');
    }
  }
  return 'http://localhost:3180';
}

export function getSavedServerUrl(): string {
  try {
    return (window.localStorage.getItem(SERVER_URL_STORAGE_KEY) || '').trim().replace(/\/+$/, '');
  } catch {
    return '';
  }
}

export function getServerUrl(): string {
  return getSavedServerUrl() || resolveDefaultServerUrl();
}

export function setServerUrl(url: string): void {
  const cleaned = url.trim().replace(/\/+$/, '');
  try {
    if (!cleaned) {
      window.localStorage.removeItem(SERVER_URL_STORAGE_KEY);
    } else {
      window.localStorage.setItem(SERVER_URL_STORAGE_KEY, cleaned);
    }
  } catch {
    // ignore storage quota errors
  }
}

export function getServerToken(): string {
  try {
    return (window.localStorage.getItem(SERVER_TOKEN_STORAGE_KEY) || '').trim();
  } catch {
    return '';
  }
}

export function setServerToken(token: string): void {
  const cleaned = token.trim();
  try {
    if (!cleaned) {
      window.localStorage.removeItem(SERVER_TOKEN_STORAGE_KEY);
    } else {
      window.localStorage.setItem(SERVER_TOKEN_STORAGE_KEY, cleaned);
    }
  } catch {
    // ignore storage quota errors
  }
}

export interface ServerHealthResult {
  ok: boolean;
  service?: string;
  version?: string;
  authRequired?: boolean;
  authValid?: boolean;
  rateLimited?: boolean;
  latencyMs: number;
  error?: string;
}

export async function checkServerHealth(baseUrl?: string, token?: string): Promise<ServerHealthResult> {
  const target = (baseUrl || getServerUrl()).trim().replace(/\/+$/, '');
  const started = Date.now();
  try {
    const headers: Record<string, string> = {};
    const authToken = token !== undefined ? token.trim() : getServerToken();
    if (authToken) headers.Authorization = `Bearer ${authToken}`;
    const resp = await fetch(`${target}/api/health`, { method: 'GET', headers });
    const latencyMs = Date.now() - started;
    if (!resp.ok) {
      return { ok: false, latencyMs, error: `HTTP ${resp.status}` };
    }
    const data = (await resp.json()) as {
      ok?: boolean;
      service?: string;
      version?: string;
      authRequired?: boolean;
      authValid?: boolean;
      rateLimited?: boolean;
    };
    if (data.rateLimited) {
      return {
        ok: false,
        service: data.service,
        version: data.version,
        authRequired: data.authRequired,
        authValid: false,
        rateLimited: true,
        latencyMs,
        error: '鉴权失败次数过多，请 5 分钟后再试',
      };
    }
    if (data.authRequired && data.authValid === false) {
      return {
        ok: false,
        service: data.service,
        version: data.version,
        authRequired: true,
        authValid: false,
        latencyMs,
        error: authToken ? '服务端访问令牌不正确' : '服务端已开启访问令牌保护，请填写访问令牌',
      };
    }
    return {
      ok: Boolean(data.ok),
      service: data.service,
      version: data.version,
      authRequired: data.authRequired,
      authValid: data.authValid,
      latencyMs,
    };
  } catch {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      error: '无法连接服务端，请确认服务端地址正确且已启动',
    };
  }
}

async function rpc<T>(method: string, payload?: unknown): Promise<T> {
  const baseUrl = getServerUrl();
  const token = getServerToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  let resp: Response;
  try {
    resp = await fetch(`${baseUrl}/api/rpc/${encodeURIComponent(method)}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload ?? {}),
    });
  } catch {
    throw new ApiError({
      code: 'INTERNAL',
      message: '无法连接服务端，请确认服务端已启动。',
      retryable: true,
    });
  }

  let data: unknown = null;
  try {
    data = await resp.json();
  } catch {
    data = null;
  }

  if (!resp.ok) {
    if (data && typeof data === 'object' && 'code' in data) {
      throw ApiError.from(data);
    }
    throw new ApiError({
      code: resp.status === 401 ? 'UNAUTHORIZED' : 'INTERNAL',
      message: `服务端返回错误（HTTP ${resp.status}）`,
      retryable: resp.status >= 500,
    });
  }

  return data as T;
}

function unsupported(feature: string): never {
  throw new ApiError({
    code: 'UNSUPPORTED_OPERATION',
    message: `独立服务端模式暂不支持「${feature}」`,
    retryable: false,
  });
}

const HTTP_CAPABILITIES: ApiCapabilities = {
  credentialExtraFields: true,
  credentialCustomFields: true,
  credentialFavorite: true,
  credentialSoftwareAssociation: true,
  credentialKinds: ['login', 'api_key', 'server', 'license', 'secure_note', 'other'],
};

let clipboardClearTimer: ReturnType<typeof setTimeout> | null = null;
const pickedBrowserFiles = new Map<string, File>();

function triggerBrowserDownload(fileName: string, content: string | Blob, mimeType = 'application/octet-stream') {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return;
  const blob = content instanceof Blob ? content : new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export const httpClient: ApiClient = {
  capabilities: HTTP_CAPABILITIES,

  appStatus: () => rpc('appStatus'),
  workspaceCreate: (request) => rpc('workspaceCreate', request),

  vaultStatus: () => rpc('vaultStatus'),
  vaultUnlock: (request) => rpc('vaultUnlock', request),
  vaultLock: () => rpc('vaultLock'),
  vaultTouch: () => rpc('vaultTouch'),
  vaultChangePassword: (request) => rpc('vaultChangePassword', request),

  folderList: (request) => rpc('folderList', request),
  folderCreate: (request) => rpc('folderCreate', request),
  folderUpdate: (request) => rpc('folderUpdate', request),
  folderDelete: (id) => rpc('folderDelete', { id }),
  tagList: (prefix) => rpc('tagList', prefix ? { prefix } : {}),
  tagEnsure: (request) => rpc('tagEnsure', request),

  itemList: (request) => rpc('itemList', request),
  itemSetFlags: (request) => rpc('itemSetFlags', request),
  itemMove: (request) => rpc('itemMove', request),
  itemSetSensitivity: (request) => rpc('itemSetSensitivity', request),
  itemTrash: (request) => rpc('itemTrash', request),

  noteGet: (id) => rpc('noteGet', { id }),
  noteCreate: (request) => rpc('noteCreate', request),
  noteUpdate: (request) => rpc('noteUpdate', request),
  noteVersions: (id) => rpc('noteVersions', { id }),
  noteVersionGet: (request) => rpc('noteVersionGet', request),
  noteVersionRestore: (request) => rpc('noteVersionRestore', request),
  async noteExportMarkdown(id, _targetDir, includePrivate = false) {
    const res = await rpc<{ path: string; fileName: string; content: string }>('noteExportMarkdown', {
      id,
      includePrivate,
    });
    triggerBrowserDownload(res.fileName || res.path || 'note.md', res.content, 'text/markdown; charset=utf-8');
    return { path: res.fileName || res.path };
  },

  async attachmentAdd(request) {
    const file = request.file ?? (request.path ? pickedBrowserFiles.get(request.path) : undefined);
    if (request.path) pickedBrowserFiles.delete(request.path);
    if (!file) {
      throw new ApiError({
        code: 'VALIDATION',
        message: '请选择或拖入要上传的文件',
        retryable: false,
      });
    }
    const baseUrl = getServerUrl();
    const token = getServerToken();
    const fileName = request.name || file.name || 'attachment';
    const headers: Record<string, string> = {
      'Content-Type': request.contentType || file.type || 'application/octet-stream',
      'X-File-Name': encodeURIComponent(fileName),
    };
    if (token) headers.Authorization = `Bearer ${token}`;

    const resp = await fetch(
      `${baseUrl}/api/attachments/upload?itemId=${encodeURIComponent(request.itemId)}&name=${encodeURIComponent(fileName)}`,
      {
        method: 'POST',
        headers,
        body: file,
      },
    );
    let data: unknown = null;
    try {
      data = await resp.json();
    } catch {
      data = null;
    }
    if (!resp.ok) {
      if (data && typeof data === 'object' && 'code' in data) {
        throw ApiError.from(data);
      }
      throw new ApiError({
        code: resp.status === 401 ? 'UNAUTHORIZED' : 'INTERNAL',
        message: `附件上传失败（HTTP ${resp.status}）`,
        retryable: resp.status >= 500,
      });
    }
    return data as { attachment: import('./types').Attachment };
  },
  attachmentRemove: (request) => rpc('attachmentRemove', request),
  async attachmentOpen(request) {
    const baseUrl = getServerUrl();
    const token = getServerToken();
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    const resp = await fetch(`${baseUrl}/api/attachments/${encodeURIComponent(request.attachmentId)}`, {
      method: 'GET',
      headers,
    });
    if (!resp.ok) {
      throw new ApiError({
        code: resp.status === 401 ? 'UNAUTHORIZED' : resp.status === 404 ? 'NOT_FOUND' : 'INTERNAL',
        message: `无法打开附件（HTTP ${resp.status}）`,
        retryable: false,
      });
    }
    const blob = await resp.blob();
    const cd = resp.headers.get('content-disposition') || '';
    const match = cd.match(/filename\*=UTF-8''([^;]+)/i);
    const fileName = match ? decodeURIComponent(match[1]) : 'attachment';
    const blobUrl = URL.createObjectURL(blob);
    const opened = window.open(blobUrl, '_blank', 'noopener,noreferrer');
    if (!opened) {
      triggerBrowserDownload(fileName, blob);
    } else {
      setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
    }
    return { ok: true };
  },

  softwareGet: (id) => rpc('softwareGet', { id }),
  softwareCreate: (request) => rpc('softwareCreate', request),
  softwareUpdate: (request) => rpc('softwareUpdate', request),
  softwareCheckDuplicate: (request) => rpc('softwareCheckDuplicate', request),
  draftList: (request) => rpc('draftList', request),
  draftConfirm: (request) => rpc('draftConfirm', request),
  draftDiscard: (request) => rpc('draftDiscard', request),

  linkList: (request) => rpc('linkList', request),
  linkAdd: (request) => rpc('linkAdd', request),
  linkRemove: (request) => rpc('linkRemove', request),

  credentialList: (request) => rpc('credentialList', request),
  credentialGet: (id) => rpc('credentialGet', { id }),
  credentialCreate: (request) => rpc('credentialCreate', request),
  credentialUpdate: (request) => rpc('credentialUpdate', request),
  credentialRevealField: (request) => rpc('credentialRevealField', request),
  async credentialCopyField(request: CredentialCopyFieldRequest): Promise<CredentialCopyFieldResult> {
    const revealed = await rpc<{ value: string }>('credentialRevealField', request);
    if (!navigator.clipboard?.writeText) {
      throw new ApiError({
        code: 'CLIPBOARD_UNAVAILABLE',
        message: '浏览器当前上下文无法访问剪贴板',
        retryable: false,
      });
    }
    await navigator.clipboard.writeText(revealed.value);
    if (clipboardClearTimer) clearTimeout(clipboardClearTimer);
    const copiedValue = revealed.value;
    clipboardClearTimer = setTimeout(() => {
      navigator.clipboard
        ?.readText?.()
        .then((current) => {
          if (current === copiedValue) return navigator.clipboard.writeText('');
          return undefined;
        })
        .catch(() => {
          // Best-effort clear; ignore background tab permission rejection
        });
    }, 30_000);
    return { clearsAt: new Date(Date.now() + 30_000).toISOString() };
  },
  credentialHistory: (id) => rpc('credentialHistory', { id }),
  credentialDraftGet: (request) => rpc('credentialDraftGet', request),
  credentialDraftComplete: (request) => rpc('credentialDraftComplete', request),
  passwordGenerate: (request) => rpc('passwordGenerate', request),

  searchQuery: (request) => rpc('searchQuery', request),

  trashList: () => rpc('trashList'),
  trashRestore: (request) => rpc('trashRestore', request),
  trashPurge: (request) => rpc('trashPurge', request),
  trashEmpty: () => rpc('trashEmpty'),

  captureDraftGet: () => rpc('captureDraftGet'),
  captureDraftSave: (request) => rpc('captureDraftSave', request),
  captureDraftClear: () => rpc('captureDraftClear'),

  aiSettingsGet: () => rpc('aiSettingsGet'),
  aiSettingsSet: (request) => rpc('aiSettingsSet', request),
  aiSearchSettingsGet: () => rpc('aiSearchSettingsGet'),
  aiSearchSettingsSet: (request) => rpc('aiSearchSettingsSet', request),
  aiProviderList: () => rpc('aiProviderList'),
  aiProviderUpsert: (request) => rpc('aiProviderUpsert', request),
  aiProviderDelete: (request) => rpc('aiProviderDelete', request),
  aiProviderActivate: (request) => rpc('aiProviderActivate', request),
  aiModelsFetch: (request) => rpc('aiModelsFetch', request),
  aiTest: (request) => rpc('aiTest', request ?? {}),
  async aiChat(request: AiChatRequest): Promise<AiChatResponse> {
    const res = await rpc<{ content: string; providerName: string; model: string; toolTraces?: AiToolTrace[] }>(
      'aiChat',
      request,
    );
    const parsed = parseAiChatOutput(res.content);
    return {
      reply: parsed.reply,
      actions: parsed.actions,
      provider: res.providerName,
      model: res.model,
      toolTraces: res.toolTraces,
    };
  },
  async aiChatStream(request: AiChatRequest, callbacks?: AiChatStreamCallbacks): Promise<AiChatResponse> {
    const baseUrl = getServerUrl();
    const token = getServerToken();
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    };
    if (token) headers.Authorization = `Bearer ${token}`;

    let resp: Response;
    try {
      resp = await fetch(`${baseUrl}/api/ai/chat/stream`, {
        method: 'POST',
        headers,
        body: JSON.stringify(request),
        signal: callbacks?.signal,
      });
    } catch (err) {
      if (callbacks?.signal?.aborted) {
        throw new ApiError({ code: 'AI_CANCELLED', message: '已停止生成', retryable: false });
      }
      throw new ApiError({
        code: 'INTERNAL',
        message: err instanceof Error ? err.message : '无法连接服务端，请确认服务端已启动。',
        retryable: true,
      });
    }

    if (!resp.ok) {
      let data: unknown = null;
      try {
        data = await resp.json();
      } catch {
        data = null;
      }
      if (data && typeof data === 'object' && 'code' in data) {
        throw ApiError.from(data);
      }
      throw new ApiError({
        code: resp.status === 401 ? 'UNAUTHORIZED' : 'INTERNAL',
        message: `服务端返回错误（HTTP ${resp.status}）`,
        retryable: resp.status >= 500,
      });
    }

    if (!resp.body) {
      return httpClient.aiChat(request);
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    const streamState: {
      donePayload: { content: string; providerName: string; model: string; toolTraces?: AiToolTrace[] } | null;
      streamError: ApiError | null;
      accumulated: string;
    } = {
      donePayload: null,
      streamError: null,
      accumulated: '',
    };
    const collectedTraces = new Map<string, AiToolTrace>();

    const handleBlock = (rawBlock: string) => {
      const lines = rawBlock.split(/\r?\n/);
      let eventName = 'message';
      const dataLines: string[] = [];
      for (const line of lines) {
        if (!line || line.startsWith(':')) continue;
        if (line.startsWith('event:')) {
          eventName = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trim());
        }
      }
      if (dataLines.length === 0) return;
      let payload: any;
      try {
        payload = JSON.parse(dataLines.join('\n'));
      } catch {
        return;
      }
      if (eventName === 'delta' && typeof payload?.delta === 'string') {
        streamState.accumulated += payload.delta;
        callbacks?.onDelta?.(payload.delta);
      } else if (eventName === 'tool' && payload?.id) {
        const trace = payload as AiToolTrace;
        collectedTraces.set(trace.id, trace);
        callbacks?.onTool?.(trace);
      } else if (eventName === 'done') {
        streamState.donePayload = payload;
      } else if (eventName === 'error') {
        streamState.streamError = ApiError.from(payload);
      }
    };

    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const blocks = buffer.split(/\r?\n\r?\n/);
        buffer = blocks.pop() ?? '';
        for (const block of blocks) {
          if (block.trim()) handleBlock(block);
        }
      }
      buffer += decoder.decode();
      if (buffer.trim()) handleBlock(buffer);
    } catch (err) {
      if (callbacks?.signal?.aborted) {
        throw new ApiError({ code: 'AI_CANCELLED', message: '已停止生成', retryable: false });
      }
      throw new ApiError({
        code: 'AI_PROVIDER_ERROR',
        message: err instanceof Error ? err.message : '流式连接意外中断',
        retryable: true,
      });
    }

    if (streamState.streamError) throw streamState.streamError;
    const finalRaw = streamState.donePayload?.content ?? streamState.accumulated;
    if (!finalRaw.trim()) {
      throw new ApiError({ code: 'AI_PROVIDER_ERROR', message: '模型未返回有效内容', retryable: true });
    }
    const parsed = parseAiChatOutput(finalRaw);
    const traces = streamState.donePayload?.toolTraces ?? Array.from(collectedTraces.values());
    return {
      reply: parsed.reply,
      actions: parsed.actions,
      provider: streamState.donePayload?.providerName ?? '',
      model: streamState.donePayload?.model ?? '',
      toolTraces: traces.length > 0 ? traces : undefined,
    };
  },
  aiPrepare: async () => unsupported('旧版笔记 AI 预览'),
  aiSend: async () => unsupported('旧版笔记 AI 发送'),
  aiApplySuggestion: async () => unsupported('旧版笔记 AI 应用'),
  aiCancel: async () => ({ ok: true }),
  aiLogList: () => rpc('aiLogList'),
  aiLogClear: () => rpc('aiLogClear'),

  taskList: (request) => rpc('taskList', request ?? {}),
  taskCreate: (request) => rpc('taskCreate', request),
  taskUpdate: (request) => rpc('taskUpdate', request),
  taskDelete: (request) => rpc('taskDelete', request),

  agentList: () => rpc('agentList'),
  agentCreate: async () => unsupported('MCP Agent 授权'),
  agentUpdate: async () => unsupported('MCP Agent 授权'),
  agentRevoke: async () => unsupported('MCP Agent 授权'),
  agentCalls: async () => ({ calls: [] }),

  backupStatus: () => rpc('backupStatus'),
  backupNow: () => rpc('backupNow'),
  backupList: () => rpc('backupList'),
  backupDelete: (request) => rpc('backupDelete', request),
  backupSetDir: (request) => rpc('backupSetDir', request),
  backupDrill: (request) => rpc('backupDrill', request),
  backupRestore: (request) => rpc('backupRestore', request),

  exportPreview: (request) => rpc('exportPreview', request),
  async exportRun(request) {
    const res = await rpc<{
      path: string;
      fileName: string;
      mimeType: string;
      content: string;
      itemsCount: number;
      attachmentsCount: number;
    }>('exportRun', request);
    triggerBrowserDownload(
      res.fileName || res.path || 'personal-workspace-export.json',
      res.content,
      res.mimeType || 'application/json; charset=utf-8',
    );
    return {
      path: res.fileName || res.path,
      itemsCount: res.itemsCount,
      attachmentsCount: res.attachmentsCount,
    };
  },

  settingsGet: () => rpc('settingsGet'),
  settingsSet: (request) => rpc('settingsSet', request),
  auditLogClear: () => rpc('auditLogClear'),

  async openExternal(request: OpenExternalRequest) {
    let parsed: URL;
    try {
      parsed = new URL(request.url);
    } catch {
      throw new ApiError({ code: 'EXTERNAL_URL_BLOCKED', message: '无效的外部网址', retryable: false });
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new ApiError({ code: 'EXTERNAL_URL_BLOCKED', message: '仅允许打开 http/https 链接', retryable: false });
    }
    window.open(parsed.toString(), '_blank', 'noopener,noreferrer');
    return { ok: true };
  },
  openFolder: async () => unsupported('打开本机文件夹'),
  async pickFile() {
    if (typeof document === 'undefined') return null;
    return new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.style.display = 'none';
      let settled = false;
      const done = (val: { path: string; name: string; size: number } | null) => {
        if (settled) return;
        settled = true;
        input.remove();
        resolve(val);
      };
      input.addEventListener('change', () => {
        const file = input.files?.[0];
        if (!file) {
          done(null);
          return;
        }
        const key = `browser-file://${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        pickedBrowserFiles.set(key, file);
        done({ path: key, name: file.name, size: file.size });
      });
      input.addEventListener('cancel', () => done(null));
      document.body.appendChild(input);
      input.click();
    });
  },
  async pickDir() {
    return { path: '浏览器下载' };
  },
};
