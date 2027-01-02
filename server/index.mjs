import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { ServerApiError } from './ai.mjs';
import { createWorkspaceService } from './routes.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const APP_VERSION = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8')).version || '0.0.1';
  } catch {
    return '0.0.1';
  }
})();
const DATA_DIR = process.env.PW_DATA_DIR || path.join(__dirname, 'data');
const DIST_DIR = path.join(ROOT_DIR, 'dist');
const PORT = Number(process.env.PORT || 3180);
const HOST = process.env.HOST || '0.0.0.0';
const AUTH_TOKEN = (process.env.PW_AUTH_TOKEN || '').trim();
const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;

// Sliding-window brute-force protection for failed Bearer token attempts
const AUTH_FAIL_WINDOW_MS = 60_000;
const AUTH_FAIL_MAX = 20;
const AUTH_BLOCK_MS = 5 * 60_000;
const authFailureStore = new Map();

function getClientIp(req) {
  const realIp = String(req.headers['x-real-ip'] || '').trim();
  if (realIp) return realIp;
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  if (fwd) return fwd;
  return req.socket?.remoteAddress || 'unknown';
}

function isTokenMatch(headerValue) {
  if (!AUTH_TOKEN) return true;
  const expected = `Bearer ${AUTH_TOKEN}`;
  const a = Buffer.from(String(headerValue || ''), 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function checkAuthRateLimit(ip) {
  const now = Date.now();
  const rec = authFailureStore.get(ip);
  if (!rec) return { blocked: false, retryAfterSec: 0 };
  if (rec.blockedUntil > now) {
    return { blocked: true, retryAfterSec: Math.max(1, Math.ceil((rec.blockedUntil - now) / 1000)) };
  }
  return { blocked: false, retryAfterSec: 0 };
}

function recordAuthFailure(ip) {
  const now = Date.now();
  let rec = authFailureStore.get(ip);
  if (!rec) {
    rec = { timestamps: [], blockedUntil: 0 };
    authFailureStore.set(ip, rec);
  }
  rec.timestamps = rec.timestamps.filter((ts) => now - ts <= AUTH_FAIL_WINDOW_MS);
  rec.timestamps.push(now);
  if (rec.timestamps.length >= AUTH_FAIL_MAX) {
    rec.blockedUntil = now + AUTH_BLOCK_MS;
    rec.timestamps = [];
  }
  // Bound memory if scanned by many IPs
  if (authFailureStore.size > 2000) {
    for (const [k, v] of authFailureStore.entries()) {
      if (v.blockedUntil <= now && v.timestamps.every((ts) => now - ts > AUTH_FAIL_WINDOW_MS)) {
        authFailureStore.delete(k);
      }
    }
  }
}

function clearAuthFailures(ip) {
  authFailureStore.delete(ip);
}

function verifyRequestAuth(req, res, origin) {
  if (!AUTH_TOKEN) return true;
  const ip = getClientIp(req);
  const limit = checkAuthRateLimit(ip);
  if (limit.blocked) {
    const headers = {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Retry-After': String(limit.retryAfterSec),
    };
    if (origin) {
      headers['Access-Control-Allow-Origin'] = origin;
      headers['Access-Control-Allow-Headers'] = 'Content-Type, Authorization, X-File-Name';
      headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
    }
    res.writeHead(429, headers);
    res.end(
      JSON.stringify({
        code: 'RATE_LIMITED',
        message: '鉴权失败次数过多，请 5 分钟后再试',
        retryable: true,
      }),
    );
    return false;
  }
  if (!isTokenMatch(req.headers.authorization || '')) {
    recordAuthFailure(ip);
    sendJson(
      res,
      401,
      { code: 'UNAUTHORIZED', message: '服务端访问令牌无效或未配置', retryable: false },
      origin,
    );
    return false;
  }
  clearAuthFailures(ip);
  return true;
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

const COMPRESSIBLE_EXTS = new Set(['.html', '.js', '.css', '.json', '.webmanifest', '.svg']);

const service = createWorkspaceService({ dataDir: DATA_DIR });

function sendJson(res, status, data, origin) {
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  };
  if (origin) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Access-Control-Allow-Headers'] = 'Content-Type, Authorization, X-File-Name';
    headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
  }
  res.writeHead(status, headers);
  res.end(JSON.stringify(data));
}

function readRawBody(req, maxBytes = MAX_ATTACHMENT_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new ServerApiError('VALIDATION', '上传文件超过大小限制', false, 413));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 5 * 1024 * 1024) {
        reject(new ServerApiError('VALIDATION', '请求体过大', false, 413));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new ServerApiError('VALIDATION', '无效的 JSON 请求体', false, 400));
      }
    });
    req.on('error', reject);
  });
}

function serveStatic(req, res, urlPath) {
  if (!fs.existsSync(DIST_DIR)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Frontend dist/ not built yet. Run npm run build.');
    return;
  }
  const safePath = path.normalize(urlPath === '/' ? '/index.html' : urlPath).replace(/^(\.\.[/\\])+/, '');
  let target = path.join(DIST_DIR, safePath);
  if (!target.startsWith(DIST_DIR) || !fs.existsSync(target) || fs.statSync(target).isDirectory()) {
    target = path.join(DIST_DIR, 'index.html');
  }
  const ext = path.extname(target).toLowerCase();
  const relPosix = path.relative(DIST_DIR, target).replace(/\\/g, '/');
  const cacheControl = relPosix.startsWith('assets/')
    ? 'public, max-age=31536000, immutable'
    : 'no-cache';
  const headers = {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'Cache-Control': cacheControl,
  };
  const acceptEncoding = String(req.headers['accept-encoding'] || '');
  if (COMPRESSIBLE_EXTS.has(ext) && /\bgzip\b/i.test(acceptEncoding)) {
    headers['Content-Encoding'] = 'gzip';
    headers.Vary = 'Accept-Encoding';
    res.writeHead(200, headers);
    fs.createReadStream(target).pipe(zlib.createGzip({ level: 6 })).pipe(res);
    return;
  }
  res.writeHead(200, headers);
  fs.createReadStream(target).pipe(res);
}

const server = http.createServer(async (req, res) => {
  const origin = req.headers.origin || '*';
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-File-Name',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Max-Age': '86400',
    });
    res.end();
    return;
  }

  const parsed = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

  if (parsed.pathname === '/api/health' && req.method === 'GET') {
    const ip = getClientIp(req);
    const limit = checkAuthRateLimit(ip);
    const hasAuthHeader = Boolean(req.headers.authorization);
    let authValid = !AUTH_TOKEN;
    if (AUTH_TOKEN && !limit.blocked) {
      authValid = isTokenMatch(req.headers.authorization || '');
      if (hasAuthHeader && !authValid) {
        recordAuthFailure(ip);
      } else if (authValid) {
        clearAuthFailures(ip);
      }
    }
    sendJson(
      res,
      200,
      {
        ok: true,
        service: 'personal-workspace-server',
        version: APP_VERSION,
        authRequired: Boolean(AUTH_TOKEN),
        authValid,
        rateLimited: limit.blocked,
      },
      origin,
    );
    return;
  }

  if (parsed.pathname === '/api/attachments/upload' && req.method === 'POST') {
    if (!verifyRequestAuth(req, res, origin)) return;
    try {
      const itemId = parsed.searchParams.get('itemId') || '';
      const rawName = parsed.searchParams.get('name') || String(req.headers['x-file-name'] || 'attachment');
      let decodedName = rawName;
      try {
        decodedName = decodeURIComponent(rawName);
      } catch {
        // keep rawName
      }
      const contentType = String(req.headers['content-type'] || 'application/octet-stream');
      const buffer = await readRawBody(req, MAX_ATTACHMENT_BYTES);
      const result = service.saveAttachmentBuffer({ itemId, name: decodedName, contentType, buffer });
      sendJson(res, 200, result, origin);
    } catch (err) {
      if (err instanceof ServerApiError) {
        sendJson(res, err.status, { code: err.code, message: err.message, retryable: err.retryable }, origin);
      } else {
        sendJson(res, 500, { code: 'INTERNAL', message: '附件上传失败', retryable: true }, origin);
      }
    }
    return;
  }

  if (parsed.pathname.startsWith('/api/attachments/') && req.method === 'GET') {
    if (!verifyRequestAuth(req, res, origin)) return;
    try {
      const attachmentId = decodeURIComponent(parsed.pathname.slice('/api/attachments/'.length));
      const file = service.getAttachmentFile(attachmentId);
      const headers = {
        'Content-Type': file.contentType,
        'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(file.name)}`,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, max-age=3600',
      };
      if (origin) {
        headers['Access-Control-Allow-Origin'] = origin;
        headers['Access-Control-Allow-Headers'] = 'Content-Type, Authorization, X-File-Name';
        headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
      }
      res.writeHead(200, headers);
      fs.createReadStream(file.filePath).pipe(res);
    } catch (err) {
      if (err instanceof ServerApiError) {
        sendJson(res, err.status, { code: err.code, message: err.message, retryable: err.retryable }, origin);
      } else {
        sendJson(res, 500, { code: 'INTERNAL', message: '无法读取附件', retryable: true }, origin);
      }
    }
    return;
  }

  if (parsed.pathname === '/api/ai/chat/stream' && req.method === 'POST') {
    if (!verifyRequestAuth(req, res, origin)) return;

    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      if (err instanceof ServerApiError) {
        sendJson(res, err.status, { code: err.code, message: err.message, retryable: err.retryable }, origin);
      } else {
        sendJson(res, 400, { code: 'VALIDATION', message: '无效的请求体', retryable: false }, origin);
      }
      return;
    }

    const headers = {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    };
    if (origin) {
      headers['Access-Control-Allow-Origin'] = origin;
      headers['Access-Control-Allow-Headers'] = 'Content-Type, Authorization';
      headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
    }
    res.writeHead(200, headers);

    const ac = new AbortController();
    req.on('close', () => {
      if (!res.writableEnded) ac.abort();
    });

    const emit = (eventName, payload) => {
      if (res.writableEnded) return;
      res.write(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
    };

    try {
      const result = await service.runAiChatStream(body, { emit, signal: ac.signal });
      emit('done', result);
    } catch (err) {
      if (err instanceof ServerApiError) {
        emit('error', { code: err.code, message: err.message, retryable: err.retryable });
      } else {
        emit('error', { code: 'INTERNAL', message: '服务端内部错误', retryable: true });
      }
    } finally {
      if (!res.writableEnded) res.end();
    }
    return;
  }

  if (parsed.pathname.startsWith('/api/rpc/') && req.method === 'POST') {
    if (!verifyRequestAuth(req, res, origin)) return;

    const method = parsed.pathname.slice('/api/rpc/'.length);
    const handler = service.handlers[method];
    if (!handler) {
      sendJson(
        res,
        404,
        { code: 'UNSUPPORTED_OPERATION', message: `服务端暂未实现接口：${method}`, retryable: false },
        origin,
      );
      return;
    }

    try {
      const body = await readJsonBody(req);
      const result = await handler(body);
      sendJson(res, 200, result ?? { ok: true }, origin);
    } catch (err) {
      if (err instanceof ServerApiError) {
        sendJson(res, err.status, { code: err.code, message: err.message, retryable: err.retryable }, origin);
      } else {
        sendJson(res, 500, { code: 'INTERNAL', message: '服务端内部错误', retryable: true }, origin);
      }
    }
    return;
  }

  // Serve built frontend static bundle for direct web / mobile access
  serveStatic(req, res, parsed.pathname);
});

server.listen(PORT, HOST, () => {
  process.stdout.write(
    `[personal-workspace-server] listening on http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}\n` +
      `[personal-workspace-server] SQLite DB: ${service.dbPath}\n`,
  );
});

function handleShutdown() {
  service.shutdown();
  server.close(() => process.exit(0));
}

process.on('SIGINT', handleShutdown);
process.on('SIGTERM', handleShutdown);
