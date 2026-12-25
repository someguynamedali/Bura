// Вход через Google (OpenID Connect, подписанный id_token) и HTTP-запросы аккаунта.
// Нужен только открытый Client ID, секретного ключа Google нет.
// Просим только имя профиля: почта не запрашивается и не хранится.

import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto';
import { cleanName } from './rooms.js';

const GOOGLE = {
  authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
  keys: 'https://www.googleapis.com/oauth2/v3/certs',
  issuers: ['https://accounts.google.com', 'accounts.google.com'],
};
const SESSION = 'bura_sid';
const FLOW = 'bura_oauth';
const SESSION_AGE = 180 * 24 * 3600;

export function readCookie(req, name) {
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return '';
}
const hash = (text) => createHash('sha256').update(text).digest('base64url');
export const sessionToken = (req) => readCookie(req, SESSION);

export class Auth {
  constructor({ accounts, clientId, publicUrl, google = GOOGLE, fetch = globalThis.fetch }) {
    Object.assign(this, { accounts, clientId, google, fetch, keys: new Map(), keysAt: 0 });
    this.origin = new URL(publicUrl).origin;
    this.redirectUri = this.origin + '/auth/callback';
  }

  /** Google возвращает игрока POST-запросом со своей страницы, поэтому здесь нужен SameSite=None. */
  flowCookie(value, age) {
    return `${FLOW}=${value}; Path=/auth; Max-Age=${age}; HttpOnly; SameSite=None; Secure`;
  }

  cookie(name, value, age) {
    return `${name}=${value}; Path=/; Max-Age=${age}; HttpOnly; SameSite=Lax${this.origin.startsWith('https:') ? '; Secure' : ''}`;
  }

  /** Обрабатывает /auth/* и /api/*. */
  async handle(req, res, url) {
    const json = (status, data) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(JSON.stringify(data));
    };
    const go = (location, cookies = []) => {
      res.writeHead(303, { location, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'set-cookie': cookies });
      res.end();
    };
    const route = `${req.method} ${url.pathname}`;
    if (req.method === 'POST' && url.pathname !== '/auth/callback' && req.headers.origin !== this.origin) return json(403, {});

    switch (route) {
      case 'GET /api/me':
        return json(200, { auth: true, user: publicUser(await this.accounts.bySession(sessionToken(req), true)) });
      case 'POST /api/bonus': {
        const account = await this.accounts.bySession(sessionToken(req));
        return account ? json(200, { user: publicUser(await this.accounts.bonus(account)) }) : json(401, {});
      }
      case 'POST /auth/logout':
        await this.accounts.signOut(sessionToken(req));
        res.setHeader('set-cookie', this.cookie(SESSION, '', 0));
        return json(200, {});
      case 'GET /auth/google': {
        const state = randomBytes(16).toString('base64url');
        const nonce = randomBytes(32).toString('base64url');
        const room = /^\d{6}$/.test(url.searchParams.get('room') || '') ? url.searchParams.get('room') : '';
        const ask = new URL(this.google.authorize);
        ask.search = new URLSearchParams({
          client_id: this.clientId,
          redirect_uri: this.redirectUri,
          response_type: 'id_token',
          response_mode: 'form_post',
          scope: 'openid profile',
          state,
          nonce: hash(nonce),
          prompt: 'select_account',
        });
        return go(ask.href, [this.flowCookie([state, nonce, room].join('.'), 600)]);
      }
      case 'POST /auth/callback': {
        const [state, nonce, room] = readCookie(req, FLOW).split('.');
        const clear = this.flowCookie('', 0);
        const home = (why) => {
          const q = new URLSearchParams({ ...(room && { room }), ...(why && { login: why }) }).toString();
          return '/' + (q && '?' + q);
        };
        try {
          const form = await readForm(req);
          if (!state || form.get('state') !== state) throw new Error('чужой state');
          if (form.get('error') === 'access_denied') return go(home('cancelled'), [clear]);
          if (form.get('error')) throw new Error(form.get('error'));
          const user = await this.verify(form.get('id_token'), nonce);
          const token = await this.accounts.signIn(user.sub, user.name);
          return go(home(), [clear, this.cookie(SESSION, token, SESSION_AGE)]);
        } catch (e) {
          console.error('Вход через Google не удался:', e.message);
          return go(home('failed'), [clear]);
        }
      }
      default:
        return json(404, {});
    }
  }

  /** Проверяет id_token: подпись Google, адресата, срок и что он выдан именно на этот вход. */
  async verify(token, nonce) {
    const [head, body, sign] = String(token).split('.');
    const part = (x) => JSON.parse(Buffer.from(x, 'base64url'));
    const { alg, kid } = part(head);
    const key = alg === 'RS256' && await this.googleKey(kid);
    if (!key || !verify('RSA-SHA256', Buffer.from(`${head}.${body}`), key, Buffer.from(sign, 'base64url'))) throw new Error('неверная подпись');
    const claims = part(body);
    if (claims.aud !== this.clientId || !this.google.issuers.includes(claims.iss) || !(claims.exp * 1000 > Date.now())
      || claims.nonce !== hash(nonce) || !claims.sub) throw new Error('неверный id_token');
    return { sub: String(claims.sub), name: cleanName(claims.given_name || claims.name) || 'Игрок' };
  }

  /** Открытый ключ Google. Ключи меняются, поэтому незнакомый kid — повод спросить снова. */
  async googleKey(kid) {
    if (!this.keys.has(kid) && Date.now() - this.keysAt > 10_000) {
      this.keysAt = Date.now();
      const res = await this.fetch(this.google.keys, { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`ключи Google: ${res.status}`);
      this.keys = new Map((await res.json()).keys.map((k) => [k.kid, createPublicKey({ key: k, format: 'jwk' })]));
    }
    return this.keys.get(kid);
  }
}

async function readForm(req) {
  let text = '';
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 16_384) throw new Error('слишком большой ответ');
  }
  return new URLSearchParams(text);
}

const publicUser = (a) => a && { name: a.name, coins: a.coins, bonus: a.bonus };

/** Настройки из окружения. Ни одной — игра без входа и монет; заданы не все — ошибка запуска. */
export function accountsEnv(env) {
  const names = ['GOOGLE_CLIENT_ID', 'SUPABASE_URL', 'SUPABASE_PUBLISHABLE_KEY', 'SERVER_KEY'];
  const value = (n) => (env[n] || '').trim();
  const missing = names.filter((n) => !value(n));
  if (missing.length === names.length) return null;
  if (missing.length) throw new Error(`Вход через Google настроен не полностью. Не хватает: ${missing.join(', ')}`);
  return {
    clientId: value('GOOGLE_CLIENT_ID'),
    url: value('SUPABASE_URL'),
    key: value('SUPABASE_PUBLISHABLE_KEY'),
    serverKey: value('SERVER_KEY'),
    publicUrl: value('PUBLIC_URL') || value('RENDER_EXTERNAL_URL') || `http://localhost:${Number(env.PORT) || 3000}`,
  };
}
