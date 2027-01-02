export class ServerApiError extends Error {
  constructor(code, message, retryable = false, status = 400) {
    super(message);
    this.code = code;
    this.retryable = retryable;
    this.status = status;
  }
}

function isPrivateOrLocalHost(hostname) {
  const h = hostname.toLowerCase();
  if (h === 'localhost' || h === '127.0.0.1' || h === '::1') return true;
  if (/^10\./.test(h) || /^192\.168\./.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(h)) return true;
  return false;
}

export function normalizeAiBaseUrl(raw) {
  let trimmed = String(raw ?? '').trim().replace(/\/+$/, '');
  if (!trimmed || trimmed.length > 2048 || /\s/.test(trimmed)) {
    throw new ServerApiError('VALIDATION', 'AI 提供方地址不合法', false);
  }
  while (trimmed.endsWith('/chat/completions')) {
    trimmed = trimmed.slice(0, -'/chat/completions'.length).replace(/\/+$/, '');
    if (!trimmed) throw new ServerApiError('VALIDATION', 'AI 提供方地址不合法', false);
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ServerApiError('VALIDATION', 'AI 提供方地址不合法', false);
  }
  const allowed = parsed.protocol === 'https:' || (parsed.protocol === 'http:' && isPrivateOrLocalHost(parsed.hostname));
  if (!allowed) {
    throw new ServerApiError('VALIDATION', 'AI 提供方地址必须使用 https（本机或局域网服务允许 http）', false);
  }
  if (parsed.username || parsed.password) {
    throw new ServerApiError('VALIDATION', 'AI 提供方地址不能包含用户名或密码', false);
  }
  if (parsed.search || parsed.hash) {
    throw new ServerApiError('VALIDATION', 'AI 提供方地址不能包含查询参数或片段', false);
  }
  return trimmed;
}

export function urlOrigin(raw) {
  try {
    const u = new URL(raw);
    const port = u.port || (u.protocol === 'https:' ? '443' : '80');
    return `${u.protocol}//${u.hostname.toLowerCase()}:${port}`;
  } catch {
    return null;
  }
}

export function isLocalAiUrl(raw) {
  try {
    const u = new URL(raw);
    return isPrivateOrLocalHost(u.hostname);
  } catch {
    return false;
  }
}

export async function fetchUpstreamModels(baseUrl, apiKey) {
  const normalized = normalizeAiBaseUrl(baseUrl);
  const url = `${normalized}/models`;
  const headers = { Accept: 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  let response;
  try {
    response = await fetch(url, {
      method: 'GET',
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
      throw new ServerApiError('AI_TIMEOUT', '获取模型列表超时，请检查网络或服务地址', true, 504);
    }
    throw new ServerApiError('AI_PROVIDER_ERROR', '无法连接到模型服务，请检查地址与网络', true, 502);
  }

  if (response.status >= 300 && response.status < 400) {
    throw new ServerApiError('AI_PROVIDER_ERROR', '出于安全考虑已拦截重定向，请填写最终 API 地址', false, 502);
  }
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      throw new ServerApiError('AI_PROVIDER_ERROR', 'API Key 无效或无权限访问模型列表（HTTP ' + response.status + '）', false, 502);
    }
    throw new ServerApiError('AI_PROVIDER_ERROR', `模型服务返回 HTTP ${response.status}`, true, 502);
  }

  const text = await response.text();
  if (text.length > 2 * 1024 * 1024) {
    throw new ServerApiError('AI_PROVIDER_ERROR', '模型列表响应过大', false, 502);
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new ServerApiError('AI_PROVIDER_ERROR', '模型服务返回的不是有效 JSON', false, 502);
  }

  const entries = Array.isArray(data?.data)
    ? data.data
    : Array.isArray(data?.models)
      ? data.models
      : null;
  if (!entries) {
    throw new ServerApiError('AI_PROVIDER_ERROR', '未在响应中找到模型列表字段（data/models）', false, 502);
  }

  const seen = new Set();
  for (const item of entries) {
    const id = typeof item === 'string' ? item : item?.id ?? item?.name;
    if (typeof id === 'string') {
      const cleaned = id.trim();
      if (cleaned && cleaned.length <= 120) seen.add(cleaned);
    }
  }
  return {
    normalizedBaseUrl: normalized,
    models: Array.from(seen).sort((a, b) => a.localeCompare(b)),
  };
}

export async function callUpstreamChat(baseUrl, apiKey, model, messages, timeoutMs = 60_000) {
  const normalized = normalizeAiBaseUrl(baseUrl);
  const url = `${normalized}/chat/completions`;
  const headers = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
      body: JSON.stringify({
        model,
        messages,
        stream: false,
      }),
    });
  } catch (err) {
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
      throw new ServerApiError('AI_TIMEOUT', 'AI 请求超时，请重试', true, 504);
    }
    throw new ServerApiError('AI_PROVIDER_ERROR', '无法连接到模型服务，请检查网络或 API 地址', true, 502);
  }

  if (response.status >= 300 && response.status < 400) {
    throw new ServerApiError('AI_PROVIDER_ERROR', '出于安全考虑已拦截重定向，请填写最终 API 地址', false, 502);
  }
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      throw new ServerApiError('AI_PROVIDER_ERROR', `认证失败（HTTP ${response.status}），请检查 API Key`, false, 502);
    }
    if (response.status === 404) {
      throw new ServerApiError('AI_PROVIDER_ERROR', `接口或模型不存在（HTTP 404），请检查 Base URL 与模型名`, false, 502);
    }
    if (response.status === 429) {
      throw new ServerApiError('AI_PROVIDER_ERROR', '请求过于频繁或额度不足（HTTP 429）', true, 502);
    }
    throw new ServerApiError('AI_PROVIDER_ERROR', `模型服务返回错误（HTTP ${response.status}）`, true, 502);
  }

  const text = await response.text();
  if (text.length > 2 * 1024 * 1024) {
    throw new ServerApiError('AI_PROVIDER_ERROR', '模型响应过大', false, 502);
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ServerApiError('AI_PROVIDER_ERROR', '模型返回的不是有效 JSON', false, 502);
  }
  const content = parsed?.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content.trim()) {
    throw new ServerApiError('AI_PROVIDER_ERROR', '模型未返回有效文本内容', false, 502);
  }
  return content.trim();
}

function combineSignals(timeoutMs, externalSignal) {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!externalSignal) return timeoutSignal;
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any([timeoutSignal, externalSignal]);
  }
  return externalSignal;
}

/**
 * Streams an OpenAI-compatible Chat Completions request (SSE) with optional
 * tool-calling support. If the upstream provider rejects `tools` with 400/422,
 * automatically retries once without `tools` for compatibility.
 */
export async function streamUpstreamChat({
  baseUrl,
  apiKey,
  model,
  messages,
  tools = [],
  timeoutMs = 90_000,
  signal,
  onDelta,
}) {
  const normalized = normalizeAiBaseUrl(baseUrl);
  const url = `${normalized}/chat/completions`;
  const headers = {
    Accept: 'text/event-stream, application/json',
    'Content-Type': 'application/json',
  };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const doRequest = async (includeTools) => {
    const body = {
      model,
      messages,
      stream: true,
    };
    if (includeTools && tools.length > 0) {
      body.tools = tools;
      body.tool_choice = 'auto';
    }
    try {
      return await fetch(url, {
        method: 'POST',
        headers,
        redirect: 'manual',
        signal: combineSignals(timeoutMs, signal),
        body: JSON.stringify(body),
      });
    } catch (err) {
      if (signal?.aborted) {
        throw new ServerApiError('AI_CANCELLED', '已停止生成', false, 499);
      }
      if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
        throw new ServerApiError('AI_TIMEOUT', 'AI 请求超时，请重试', true, 504);
      }
      throw new ServerApiError('AI_PROVIDER_ERROR', '无法连接到模型服务，请检查网络或 API 地址', true, 502);
    }
  };

  let response = await doRequest(tools.length > 0);
  if ((response.status === 400 || response.status === 422) && tools.length > 0) {
    // Some local/legacy OpenAI-compatible models reject the `tools` parameter.
    try {
      await response.text();
    } catch {
      // ignore body read error
    }
    response = await doRequest(false);
  }

  if (response.status >= 300 && response.status < 400) {
    throw new ServerApiError('AI_PROVIDER_ERROR', '出于安全考虑已拦截重定向，请填写最终 API 地址', false, 502);
  }
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      throw new ServerApiError('AI_PROVIDER_ERROR', `认证失败（HTTP ${response.status}），请检查 API Key`, false, 502);
    }
    if (response.status === 404) {
      throw new ServerApiError('AI_PROVIDER_ERROR', '接口或模型不存在（HTTP 404），请检查 Base URL 与模型名', false, 502);
    }
    if (response.status === 429) {
      throw new ServerApiError('AI_PROVIDER_ERROR', '请求过于频繁或额度不足（HTTP 429）', true, 502);
    }
    throw new ServerApiError('AI_PROVIDER_ERROR', `模型服务返回错误（HTTP ${response.status}）`, true, 502);
  }

  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('application/json') && !contentType.includes('text/event-stream')) {
    const text = await response.text();
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new ServerApiError('AI_PROVIDER_ERROR', '模型返回的不是有效 JSON', false, 502);
    }
    const msg = parsed?.choices?.[0]?.message ?? {};
    const content = typeof msg.content === 'string' ? msg.content : '';
    if (content && onDelta) onDelta(content);
    const toolCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
    return { content, toolCalls };
  }

  if (!response.body) {
    throw new ServerApiError('AI_PROVIDER_ERROR', '模型服务未返回响应流', true, 502);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let content = '';
  const toolCallsByIndex = new Map();

  const processLine = (rawLine) => {
    const line = rawLine.trim();
    if (!line || line.startsWith(':') || !line.startsWith('data:')) return;
    const payload = line.slice(5).trim();
    if (!payload || payload === '[DONE]') return;
    let parsed;
    try {
      parsed = JSON.parse(payload);
    } catch {
      return;
    }
    const choice = parsed?.choices?.[0];
    const delta = choice?.delta;
    if (!delta) return;

    if (typeof delta.content === 'string' && delta.content.length > 0) {
      content += delta.content;
      if (onDelta) onDelta(delta.content);
    }

    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        const idx = typeof tc.index === 'number' ? tc.index : 0;
        let entry = toolCallsByIndex.get(idx);
        if (!entry) {
          entry = {
            id: tc.id || `call_${idx}_${Date.now()}`,
            type: 'function',
            function: { name: '', arguments: '' },
          };
          toolCallsByIndex.set(idx, entry);
        }
        if (tc.id) entry.id = tc.id;
        if (tc.function?.name) entry.function.name += tc.function.name;
        if (tc.function?.arguments) entry.function.arguments += tc.function.arguments;
      }
    }
  };

  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines) processLine(line);
    }
    buffer += decoder.decode();
    if (buffer) {
      for (const line of buffer.split(/\r?\n/)) processLine(line);
    }
  } catch (err) {
    if (signal?.aborted) {
      throw new ServerApiError('AI_CANCELLED', '已停止生成', false, 499);
    }
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
      throw new ServerApiError('AI_TIMEOUT', 'AI 流式响应超时，请重试', true, 504);
    }
    throw new ServerApiError('AI_PROVIDER_ERROR', '读取模型响应流失败', true, 502);
  }

  const toolCalls = Array.from(toolCallsByIndex.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([, v]) => v)
    .filter((tc) => tc.function.name);

  return { content, toolCalls };
}

function isBlockedWebHost(hostname) {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (isPrivateOrLocalHost(h)) return true;
  if (h === '0.0.0.0' || h.startsWith('169.254.') || h.startsWith('127.')) return true;
  if (h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80:')) return true;
  if (h.endsWith('.local') || h.endsWith('.internal')) return true;
  return false;
}

function decodeHtmlEntities(str = '') {
  return String(str)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&(nbsp|ensp|emsp);/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractMeta(html, attrName, attrValue) {
  const re1 = new RegExp(
    `<meta[^>]*${attrName}=["']${attrValue}["'][^>]*content=["']([^"']+)["'][^>]*>`,
    'i',
  );
  const re2 = new RegExp(
    `<meta[^>]*content=["']([^"']+)["'][^>]*${attrName}=["']${attrValue}["'][^>]*>`,
    'i',
  );
  const match = html.match(re1) || html.match(re2);
  return match ? decodeHtmlEntities(match[1]) : '';
}

function extractHtmlSummary(html) {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? decodeHtmlEntities(titleMatch[1]).slice(0, 200) : '';
  const description =
    extractMeta(html, 'property', 'og:description') ||
    extractMeta(html, 'name', 'description') ||
    extractMeta(html, 'name', 'twitter:description') ||
    '';
  const ogTitle = extractMeta(html, 'property', 'og:title');

  const bodyOnly = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<[^>]+>/g, ' ');
  const excerpt = decodeHtmlEntities(bodyOnly).slice(0, 1500);

  return {
    title: ogTitle || title,
    description: description.slice(0, 500),
    excerpt,
  };
}

/**
 * Safely fetches public webpage / GitHub repository metadata for AI summarization.
 * Blocks private/loopback/link-local hosts (SSRF protection).
 */
export async function fetchPublicWebpageInfo(rawUrl) {
  const trimmed = String(rawUrl ?? '').trim();
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ServerApiError('VALIDATION', '网址格式不正确', false);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new ServerApiError('VALIDATION', '仅允许抓取 http/https 公开网页', false);
  }
  if (parsed.username || parsed.password) {
    throw new ServerApiError('VALIDATION', '网址不能包含账号密码', false);
  }
  if (isBlockedWebHost(parsed.hostname)) {
    throw new ServerApiError('VALIDATION', '出于安全限制，不允许抓取本机或内网地址', false);
  }

  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  const segs = parsed.pathname.split('/').filter(Boolean);
  const GITHUB_RESERVED = new Set([
    'search',
    'topics',
    'explore',
    'trending',
    'orgs',
    'users',
    'marketplace',
    'settings',
    'login',
    'signup',
    'issues',
    'pulls',
    'notifications',
    'features',
    'pricing',
    'about',
  ]);

  // Fast path: GitHub repository metadata + README via public GitHub API
  if (host === 'github.com' && segs.length >= 2 && !GITHUB_RESERVED.has(segs[0].toLowerCase())) {
    const owner = segs[0];
    const repo = segs[1].replace(/\.git$/i, '');
    const apiHeaders = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'PersonalWorkspace/0.2',
    };
    let repoResp;
    let readmeResp = null;
    try {
      [repoResp, readmeResp] = await Promise.all([
        fetch(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`, {
          headers: apiHeaders,
          signal: AbortSignal.timeout(10_000),
        }),
        fetch(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/readme`, {
          headers: { ...apiHeaders, Accept: 'application/vnd.github.raw+json' },
          signal: AbortSignal.timeout(10_000),
        }).catch(() => null),
      ]);
    } catch {
      repoResp = null;
    }

    if (repoResp?.ok) {
      const info = await repoResp.json();
      let readmeExcerpt = '';
      if (readmeResp && readmeResp.ok) {
        const rawMd = await readmeResp.text();
        readmeExcerpt = rawMd.replace(/!\[[^\]]*\]\([^)]*\)/g, '').trim().slice(0, 2200);
      }
      return {
        source: 'github',
        url: info.html_url || parsed.toString(),
        name: info.name || repo,
        fullName: info.full_name || `${owner}/${repo}`,
        description: info.description || '',
        homepage: info.homepage || '',
        language: info.language || '',
        topics: Array.isArray(info.topics) ? info.topics.slice(0, 10) : [],
        stars: typeof info.stargazers_count === 'number' ? info.stargazers_count : null,
        license: info.license?.spdx_id || '',
        readmeExcerpt,
      };
    }
    if (repoResp && repoResp.status === 404) {
      throw new ServerApiError(
        'NOT_FOUND',
        `未找到 GitHub 仓库 ${owner}/${repo}，请改用 search_github_repos 搜索准确仓库名`,
        false,
        404,
      );
    }
  }

  // Generic public HTML fetch
  let resp;
  try {
    resp = await fetch(parsed.toString(), {
      method: 'GET',
      headers: {
        Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5',
        'User-Agent': 'Mozilla/5.0 (compatible; PersonalWorkspace/0.2)',
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(12_000),
    });
  } catch (err) {
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
      throw new ServerApiError('AI_TIMEOUT', '抓取网页超时', true, 504);
    }
    throw new ServerApiError('AI_PROVIDER_ERROR', '无法访问目标网页', true, 502);
  }

  // Re-check final URL after redirects for SSRF
  try {
    const finalUrl = new URL(resp.url || parsed.toString());
    if (isBlockedWebHost(finalUrl.hostname)) {
      throw new ServerApiError('VALIDATION', '目标网址重定向到内网地址，已拦截', false);
    }
  } catch (err) {
    if (err instanceof ServerApiError) throw err;
  }

  if (!resp.ok) {
    throw new ServerApiError('AI_PROVIDER_ERROR', `目标网页返回 HTTP ${resp.status}`, false, 502);
  }

  const rawText = (await resp.text()).slice(0, 512 * 1024);
  const summary = extractHtmlSummary(rawText);
  return {
    source: host === 'github.com' ? 'github' : 'web',
    url: resp.url || parsed.toString(),
    title: summary.title,
    description: summary.description,
    excerpt: summary.excerpt,
  };
}

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/**
 * Searches public GitHub repositories via GitHub REST Search API.
 */
export async function searchGitHubRepositories(rawQuery, limit = 5) {
  const query = String(rawQuery ?? '').trim();
  if (!query) {
    throw new ServerApiError('VALIDATION', '搜索关键词不能为空', false);
  }
  const perPage = Math.min(10, Math.max(1, Number(limit) || 5));
  let resp;
  try {
    resp = await fetch(
      `https://api.github.com/search/repositories?q=${encodeURIComponent(query)}&per_page=${perPage}`,
      {
        method: 'GET',
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': 'PersonalWorkspace/0.2',
        },
        signal: AbortSignal.timeout(10_000),
      },
    );
  } catch (err) {
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
      throw new ServerApiError('AI_TIMEOUT', '搜索 GitHub 超时', true, 504);
    }
    throw new ServerApiError('AI_PROVIDER_ERROR', '无法连接 GitHub 搜索接口', true, 502);
  }
  if (!resp.ok) {
    if (resp.status === 403 || resp.status === 429) {
      throw new ServerApiError('AI_RATE_LIMITED', 'GitHub 搜索接口暂时限流，请稍后再试', true, 429);
    }
    throw new ServerApiError('AI_PROVIDER_ERROR', `GitHub 搜索接口返回 HTTP ${resp.status}`, false, 502);
  }
  const data = await resp.json();
  const items = Array.isArray(data?.items) ? data.items : [];
  return {
    query,
    totalCount: typeof data?.total_count === 'number' ? data.total_count : items.length,
    repositories: items.slice(0, perPage).map((r) => ({
      fullName: r.full_name || '',
      name: r.name || '',
      owner: r.owner?.login || '',
      url: r.html_url || '',
      homepage: r.homepage || '',
      description: String(r.description || '').slice(0, 400),
      language: r.language || '',
      stars: typeof r.stargazers_count === 'number' ? r.stargazers_count : 0,
      topics: Array.isArray(r.topics) ? r.topics.slice(0, 8) : [],
      updatedAt: r.updated_at || '',
    })),
  };
}

function parseBingRssItems(xml, limit) {
  const results = [];
  const itemMatches = xml.matchAll(/<item>([\s\S]*?)<\/item>/gi);
  for (const m of itemMatches) {
    const block = m[1];
    const title = decodeHtmlEntities(block.match(/<title>([\s\S]*?)<\/title>/i)?.[1] ?? '');
    const url = decodeHtmlEntities(block.match(/<link>([\s\S]*?)<\/link>/i)?.[1] ?? '');
    const snippet = decodeHtmlEntities(block.match(/<description>([\s\S]*?)<\/description>/i)?.[1] ?? '').slice(0, 320);
    if (title && /^https?:\/\//i.test(url)) {
      results.push({ title, url, snippet });
      if (results.length >= limit) break;
    }
  }
  return results;
}

function parseBingHtmlItems(html, limit) {
  const results = [];
  const blocks = html.split(/<li[^>]+class="[^"]*\bb_algo\b[^"]*"/i).slice(1);
  for (const b of blocks) {
    const linkMatch = b.match(/<h2[^>]*>[\s\S]*?<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
    if (!linkMatch) continue;
    const url = decodeHtmlEntities(linkMatch[1]);
    const title = decodeHtmlEntities(linkMatch[2].replace(/<[^>]+>/g, ' '));
    const snippetRaw = b.match(/<p[^>]*>([\s\S]*?)<\/p>/i)?.[1] ?? '';
    const snippet = decodeHtmlEntities(snippetRaw.replace(/<[^>]+>/g, ' ')).slice(0, 320);
    if (title && /^https?:\/\//i.test(url)) {
      results.push({ title, url, snippet });
      if (results.length >= limit) break;
    }
  }
  return results;
}

async function searchViaBing(query, limit) {
  const headers = {
    'User-Agent': BROWSER_UA,
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
  };
  try {
    const rssResp = await fetch(`https://cn.bing.com/search?format=rss&q=${encodeURIComponent(query)}`, {
      headers,
      signal: AbortSignal.timeout(10_000),
    });
    if (rssResp.ok) {
      const xml = await rssResp.text();
      const rssItems = parseBingRssItems(xml, limit);
      if (rssItems.length > 0) {
        return { provider: 'bing', query, results: rssItems };
      }
    }
  } catch {
    // fall through to HTML search
  }

  let htmlResp;
  try {
    htmlResp = await fetch(`https://cn.bing.com/search?q=${encodeURIComponent(query)}`, {
      headers,
      signal: AbortSignal.timeout(10_000),
    });
  } catch (err) {
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
      throw new ServerApiError('AI_TIMEOUT', '联网搜索超时', true, 504);
    }
    throw new ServerApiError('AI_PROVIDER_ERROR', '无法连接默认搜索引擎', true, 502);
  }
  if (!htmlResp.ok) {
    throw new ServerApiError('AI_PROVIDER_ERROR', `搜索引擎返回 HTTP ${htmlResp.status}`, true, 502);
  }
  const html = await htmlResp.text();
  return { provider: 'bing', query, results: parseBingHtmlItems(html, limit) };
}

async function searchViaTavily(query, limit, apiKey) {
  if (!apiKey) {
    throw new ServerApiError('AI_NOT_CONFIGURED', 'Tavily 搜索尚未配置 API Key', false);
  }
  let resp;
  try {
    resp = await fetch('https://api.tavily.com/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key: apiKey,
        query,
        max_results: limit,
        search_depth: 'basic',
      }),
      signal: AbortSignal.timeout(12_000),
    });
  } catch (err) {
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
      throw new ServerApiError('AI_TIMEOUT', 'Tavily 搜索超时', true, 504);
    }
    throw new ServerApiError('AI_PROVIDER_ERROR', '无法连接 Tavily 搜索服务', true, 502);
  }
  if (!resp.ok) {
    throw new ServerApiError('AI_PROVIDER_ERROR', `Tavily 搜索返回 HTTP ${resp.status}`, false, 502);
  }
  const data = await resp.json();
  const rows = Array.isArray(data?.results) ? data.results : [];
  return {
    provider: 'tavily',
    query,
    results: rows.slice(0, limit).map((r) => ({
      title: String(r.title || '').trim(),
      url: String(r.url || '').trim(),
      snippet: String(r.content || r.snippet || '').trim().slice(0, 360),
    })),
  };
}

async function searchViaBocha(query, limit, apiKey) {
  if (!apiKey) {
    throw new ServerApiError('AI_NOT_CONFIGURED', '博查搜索尚未配置 API Key', false);
  }
  let resp;
  try {
    resp = await fetch('https://api.bochaai.com/v1/web-search', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ query, count: limit, summary: true }),
      signal: AbortSignal.timeout(12_000),
    });
  } catch (err) {
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
      throw new ServerApiError('AI_TIMEOUT', '博查搜索超时', true, 504);
    }
    throw new ServerApiError('AI_PROVIDER_ERROR', '无法连接博查搜索服务', true, 502);
  }
  if (!resp.ok) {
    throw new ServerApiError('AI_PROVIDER_ERROR', `博查搜索返回 HTTP ${resp.status}`, false, 502);
  }
  const data = await resp.json();
  const rows = Array.isArray(data?.data?.webPages?.value)
    ? data.data.webPages.value
    : Array.isArray(data?.webPages?.value)
      ? data.webPages.value
      : [];
  return {
    provider: 'bocha',
    query,
    results: rows.slice(0, limit).map((r) => ({
      title: String(r.name || r.title || '').trim(),
      url: String(r.url || '').trim(),
      snippet: String(r.summary || r.snippet || '').trim().slice(0, 360),
    })),
  };
}

async function searchViaSearxng(query, limit, baseUrl) {
  const cleanBase = String(baseUrl ?? '').trim().replace(/\/+$/, '');
  if (!cleanBase || !/^https?:\/\//i.test(cleanBase)) {
    throw new ServerApiError('VALIDATION', 'SearXNG 地址须为有效的 http/https 网址', false);
  }
  let resp;
  try {
    resp = await fetch(`${cleanBase}/search?format=json&q=${encodeURIComponent(query)}`, {
      headers: { Accept: 'application/json', 'User-Agent': 'PersonalWorkspace/0.2' },
      signal: AbortSignal.timeout(12_000),
    });
  } catch (err) {
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
      throw new ServerApiError('AI_TIMEOUT', 'SearXNG 搜索超时', true, 504);
    }
    throw new ServerApiError('AI_PROVIDER_ERROR', '无法连接 SearXNG 实例', true, 502);
  }
  if (!resp.ok) {
    throw new ServerApiError('AI_PROVIDER_ERROR', `SearXNG 返回 HTTP ${resp.status}`, false, 502);
  }
  const data = await resp.json();
  const rows = Array.isArray(data?.results) ? data.results : [];
  return {
    provider: 'searxng',
    query,
    results: rows.slice(0, limit).map((r) => ({
      title: String(r.title || '').trim(),
      url: String(r.url || '').trim(),
      snippet: String(r.content || r.snippet || '').trim().slice(0, 360),
    })),
  };
}

/**
 * Pluggable web search for AI agents.
 * Supports built-in zero-config Bing search, Tavily, Bocha (博查), and self-hosted SearXNG.
 */
export async function searchWeb(rawQuery, options = {}) {
  const query = String(rawQuery ?? '').trim();
  if (!query) {
    throw new ServerApiError('VALIDATION', '搜索关键词不能为空', false);
  }
  const limit = Math.min(8, Math.max(1, Number(options.limit) || 5));
  const rawProvider = String(options.provider ?? 'auto').trim().toLowerCase();
  const apiKey = String(options.apiKey ?? '').trim();
  const baseUrl = String(options.baseUrl ?? '').trim();

  if (rawProvider === 'tavily') {
    return searchViaTavily(query, limit, apiKey);
  }
  if (rawProvider === 'bocha') {
    return searchViaBocha(query, limit, apiKey);
  }
  if (rawProvider === 'searxng') {
    return searchViaSearxng(query, limit, baseUrl);
  }
  return searchViaBing(query, limit);
}
