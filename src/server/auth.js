// Вход через Google (OAuth 2.0, код + PKCE) и HTTP-запросы аккаунта.
// Просим только имя профиля: почта не запрашивается и не хранится.

import { createHash, randomBytes } from 'node:crypto';
import { cleanName } from './rooms.js';

const GOOGLE = {
  authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
  token: 'https://oauth2.googleapis.com/token',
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
export const sessionToken = (req) => readCookie(req, SESSION);

export class Auth {
  constructor({ accounts, clientId, clientSecret, publicUrl, google = GOOGLE, fetch = globalThis.fetch }) {
    Object.assign(this, { accounts, clientId, clientSecret, google, fetch });
    this.origin = new URL(publicUrl).origin;
    this.redirectUri = this.origin + '/auth/callback';
  }

  cookie(name, value, age, path = '/') {
    return `${name}=${value}; Path=${path}; Max-Age=${age}; HttpOnly; SameSite=Lax${this.origin.startsWith('https:') ? '; Secure' : ''}`;
  }

  /** Обрабатывает /auth/* и /api/*. */
  async handle(req, res, url) {
    const json = (status, data) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(JSON.stringify(data));
    };
    const go = (location, cookies = []) => {
      res.writeHead(302, { location, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'set-cookie': cookies });
      res.end();
    };
    const route = `${req.method} ${url.pathname}`;
    if (req.method === 'POST' && req.headers.origin !== this.origin) return json(403, {});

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
        const verifier = randomBytes(32).toString('base64url');
        const room = /^\d{6}$/.test(url.searchParams.get('room') || '') ? url.searchParams.get('room') : '';
        const ask = new URL(this.google.authorize);
        ask.search = new URLSearchParams({
          client_id: this.clientId,
          redirect_uri: this.redirectUri,
          response_type: 'code',
          scope: 'openid profile',
          state,
          code_challenge: createHash('sha256').update(verifier).digest('base64url'),
          code_challenge_method: 'S256',
          prompt: 'select_account',
        });
        return go(ask.href, [this.cookie(FLOW, [state, verifier, room].join('.'), 600, '/auth')]);
      }
      case 'GET /auth/callback': {
        const [state, verifier, room] = readCookie(req, FLOW).split('.');
        const clear = this.cookie(FLOW, '', 0, '/auth');
        const home = (why) => {
          const q = new URLSearchParams({ ...(room && { room }), ...(why && { login: why }) }).toString();
          return '/' + (q && '?' + q);
        };
        const code = url.searchParams.get('code');
        if (!state || url.searchParams.get('state') !== state) return go(home('failed'), [clear]);
        if (!code) return go(home(url.searchParams.get('error') === 'access_denied' ? 'cancelled' : 'failed'), [clear]);
        try {
          const user = await this.exchange(code, verifier);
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

  async exchange(code, verifier) {
    const res = await this.fetch(this.google.token, {
      method: 'POST',
      body: new URLSearchParams({
        code,
        code_verifier: verifier,
        client_id: this.clientId,
        client_secret: this.clientSecret,
        redirect_uri: this.redirectUri,
        grant_type: 'authorization_code',
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(`${res.status} ${data.error || ''} ${data.error_description || ''}`);
    // Токен получен напрямую от Google по TLS, поэтому подпись можно не проверять (OpenID Connect Core, 3.1.3.7).
    const claims = JSON.parse(Buffer.from(data.id_token.split('.')[1], 'base64url'));
    if (claims.aud !== this.clientId || !this.google.issuers.includes(claims.iss) || claims.exp * 1000 < Date.now() || !claims.sub) {
      throw new Error('неверный id_token');
    }
    return { sub: String(claims.sub), name: cleanName(claims.given_name || claims.name) || 'Игрок' };
  }
}

const publicUser = (a) => a && { name: a.name, coins: a.coins, bonus: a.bonus };

/** Настройки из окружения. Ни одной — игра без входа и монет; заданы не все — ошибка запуска. */
export function accountsEnv(env) {
  const names = ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'SUPABASE_URL', 'SUPABASE_SECRET_KEY'];
  const value = (n) => (env[n] || '').trim();
  const missing = names.filter((n) => !value(n));
  if (missing.length === names.length) return null;
  if (missing.length) throw new Error(`Вход через Google настроен не полностью. Не хватает: ${missing.join(', ')}`);
  return {
    clientId: value('GOOGLE_CLIENT_ID'),
    clientSecret: value('GOOGLE_CLIENT_SECRET'),
    url: value('SUPABASE_URL'),
    key: value('SUPABASE_SECRET_KEY'),
    publicUrl: value('PUBLIC_URL') || value('RENDER_EXTERNAL_URL') || `http://localhost:${Number(env.PORT) || 3000}`,
  };
}
