// Сервер: раздаёт собранную игру из dist/ и держит комнаты по WebSocket (/ws).

import { createServer } from 'node:http';
import { readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { networkInterfaces } from 'node:os';
import { extname, join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { WebSocketServer } from 'ws';
import { Accounts, supabaseRpc } from './accounts.js';
import { Auth, accountsEnv, sessionToken } from './auth.js';
import { RoomManager } from './rooms.js';

const DIST = fileURLToPath(new URL('../../dist/', import.meta.url));
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};
const MAX_MESSAGE = 4096;
const HEARTBEAT = 15_000;

/** Все файлы читаются в память один раз; наружу доступны только они. */
async function loadFiles(dir) {
  const files = new Map();
  const walk = async (d) => {
    for (const entry of await readdir(d, { withFileTypes: true })) {
      const path = join(d, entry.name);
      if (entry.isDirectory()) await walk(path);
      else {
        const body = await readFile(path);
        const type = TYPES[extname(path)] || 'application/octet-stream';
        files.set('/' + relative(dir, path).split(sep).join('/'), {
          body,
          type,
          gzip: /text|json|svg/.test(type) ? gzipSync(body) : null,
          etag: '"' + createHash('sha1').update(body).digest('base64url') + '"',
        });
      }
    }
  };
  await walk(dir);
  return files;
}

export async function startServer({ port = 3000, host = '0.0.0.0', auth = null, manager = new RoomManager({ bank: auth && auth.accounts }), dist = DIST, rate = 20 } = {}) {
  let files;
  try {
    files = await loadFiles(dist);
    if (!files.has('/index.html')) throw new Error();
  } catch {
    throw new Error('Папка dist не собрана. Выполните: npm install && npm run build');
  }

  const http = createServer((req, res) => {
    const path = new URL(req.url, 'http://x').pathname;
    if (path === '/healthz') return res.end('ok');
    if (path.startsWith('/api/') || path.startsWith('/auth/')) {
      if (auth) {
        return auth.handle(req, res, new URL(req.url, 'http://x')).catch((e) => {
          console.error(e.message);
          if (!res.headersSent) res.writeHead(503, { 'content-type': 'application/json' });
          res.end('{}');
        });
      }
      res.writeHead(path === '/api/me' ? 200 : 404, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      return res.end('{"auth":false}');
    }
    // Автономная копия играет без входа, поэтому при включённых аккаунтах не раздаётся.
    const file = auth && path === '/bura-offline.html' ? null : files.get(path === '/' ? '/index.html' : path);
    if (!file || (req.method !== 'GET' && req.method !== 'HEAD')) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      return res.end('Не найдено');
    }
    const headers = {
      'content-type': file.type,
      'cache-control': 'no-cache',
      etag: file.etag,
      'x-content-type-options': 'nosniff',
      vary: 'accept-encoding',
    };
    if (req.headers['if-none-match'] === file.etag) {
      res.writeHead(304, headers);
      return res.end();
    }
    const gz = file.gzip && /\bgzip\b/.test(req.headers['accept-encoding'] || '');
    if (gz) headers['content-encoding'] = 'gzip';
    const body = gz ? file.gzip : file.body;
    headers['content-length'] = body.length;
    res.writeHead(200, headers);
    return res.end(req.method === 'HEAD' ? undefined : body);
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE });
  http.on('upgrade', async (req, socket, head) => {
    socket.on('error', () => {});
    const refuse = (status) => socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
    if (req.url.split('?')[0] !== '/ws') return refuse('404 Not Found');
    let account = null;
    if (auth) {
      if (req.headers.origin !== auth.origin) return refuse('403 Forbidden');
      try {
        account = await auth.accounts.bySession(sessionToken(req));
      } catch (e) {
        console.error(e.message);
        return refuse('503 Service Unavailable');
      }
    }
    return wss.handleUpgrade(req, socket, head, (ws) => {
      if (!auth || account) return wss.emit('connection', ws, account);
      ws.on('error', () => {});
      ws.send(JSON.stringify({ t: 'closed', reason: 'signin' }));
      return ws.close();
    });
  });
  wss.on('connection', (ws, account) => {
    const conn = {
      send: (obj) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(obj)),
      close: () => ws.close(),
    };
    const client = manager.connect(conn, account);
    let budget = rate; // сообщений в секунду
    let last = Date.now();
    ws.alive = true;
    ws.on('pong', () => { ws.alive = true; });
    ws.on('error', () => {});
    ws.on('close', () => client.close());
    ws.on('message', (data) => {
      ws.alive = true;
      const now = Date.now();
      budget = Math.min(rate, budget + ((now - last) / 1000) * rate);
      last = now;
      if (--budget < 0) return ws.close(1008, 'rate');
      let msg;
      try {
        msg = JSON.parse(data);
      } catch {
        return ws.close(1007, 'json');
      }
      if (!msg || typeof msg !== 'object') return ws.close(1007, 'json');
      try {
        client.message(msg);
      } catch (e) {
        console.error('Ошибка обработки сообщения', e);
        conn.send({ t: 'error', code: 'server.error', params: {} });
      }
    });
  });

  const beat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.alive) ws.terminate();
      ws.alive = false;
      if (ws.readyState === ws.OPEN) ws.ping();
    }
  }, HEARTBEAT);
  const sweep = setInterval(() => manager.sweep(), 60_000);

  await new Promise((resolve, reject) => {
    http.once('error', reject);
    http.listen(port, host, resolve);
  });
  return {
    port: http.address().port,
    manager,
    close: () => new Promise((resolve) => {
      clearInterval(beat);
      clearInterval(sweep);
      for (const ws of wss.clients) ws.terminate();
      http.close(resolve);
    }),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const env = accountsEnv(process.env);
    const auth = env && new Auth({ ...env, accounts: new Accounts(supabaseRpc(env)) });
    // До открытия порта: позже это вернуло бы ставки и уже новым партиям.
    if (auth) await auth.accounts.refundAll().catch(() => console.error('База недоступна: вход не будет работать, пока она не ответит.'));
    const { port } = await startServer({ port: Number(process.env.PORT) || 3000, auth });
    console.log(auth ? `Вход через Google и монеты включены: ${auth.redirectUri}` : 'Вход через Google не настроен: игра идёт без аккаунтов и монет.');
    const lan = Object.values(networkInterfaces()).flat().filter((i) => i.family === 'IPv4' && !i.internal);
    console.log(`Бура запущена.\n  На этом устройстве: http://localhost:${port}`);
    for (const i of lan) console.log(`  В той же сети Wi-Fi: http://${i.address}:${port}`);
  } catch (e) {
    console.error(e.code === 'EADDRINUSE' ? 'Порт занят. Укажите другой: PORT=3001 npm start' : e.message);
    process.exit(1);
  }
}
