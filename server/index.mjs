import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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

const service = createWorkspaceService({ dataDir: DATA_DIR });

function sendJson(res, status, data, origin) {
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  };
  if (origin) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Access-Control-Allow-Headers'] = 'Content-Type, Authorization';
    headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
  }
  res.writeHead(status, headers);
  res.end(JSON.stringify(data));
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
  res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
  fs.createReadStream(target).pipe(res);
}

const server = http.createServer(async (req, res) => {
  const origin = req.headers.origin || '*';
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Max-Age': '86400',
    });
    res.end();
    return;
  }

  const parsed = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

  if (parsed.pathname === '/api/health' && req.method === 'GET') {
    sendJson(
      res,
      200,
      {
        ok: true,
        service: 'personal-workspace-server',
        version: APP_VERSION,
        authRequired: Boolean(AUTH_TOKEN),
      },
      origin,
    );
    return;
  }

  if (parsed.pathname === '/api/ai/chat/stream' && req.method === 'POST') {
    if (AUTH_TOKEN) {
      const header = req.headers.authorization || '';
      if (header !== `Bearer ${AUTH_TOKEN}`) {
        sendJson(
          res,
          401,
          { code: 'UNAUTHORIZED', message: '服务端访问令牌无效或未配置', retryable: false },
          origin,
        );
        return;
      }
    }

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
    if (AUTH_TOKEN) {
      const header = req.headers.authorization || '';
      if (header !== `Bearer ${AUTH_TOKEN}`) {
        sendJson(
          res,
          401,
          { code: 'UNAUTHORIZED', message: '服务端访问令牌无效或未配置', retryable: false },
          origin,
        );
        return;
      }
    }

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
