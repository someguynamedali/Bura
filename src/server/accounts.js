// Аккаунты и монеты. Хранятся в Supabase (Postgres); все операции с монетами — функции
// базы из supabase/migrations, поэтому ставка не может списаться или выплатиться дважды.

import { createHash, randomBytes } from 'node:crypto';

const CACHE_TTL = 5 * 60_000;
const RETRY = [0, 1000, 3000, 10_000, 30_000];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const hashOf = (token) => createHash('sha256').update(token).digest('hex');

/** Вызов функций базы через REST: публичный ключ проекта и пароль сервера. */
export function supabaseRpc({ url, key, serverKey, fetch = globalThis.fetch }) {
  return async (fn, args) => {
    const res = await fetch(`${url.replace(/\/+$/, '')}/rest/v1/rpc/server_call`, {
      method: 'POST',
      headers: { apikey: key, 'content-type': 'application/json' },
      body: JSON.stringify({ p_key: serverKey, p_fn: fn, p_args: args }),
      signal: AbortSignal.timeout(10_000),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`База, ${fn}: ${res.status} ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : null;
  };
}

export class Accounts {
  constructor(rpc, { retry = RETRY } = {}) {
    this.rpc = rpc;
    this.retry = retry;
    this.known = new Map(); // id → аккаунт, один объект на игрока
    this.cache = new Map(); // хэш токена → { account, until }
  }

  remember(data) {
    if (!data) return null;
    const account = Object.assign(this.known.get(data.id) || {}, data);
    this.known.set(data.id, account);
    return account;
  }

  setCoins(coins) {
    for (const [id, n] of Object.entries(coins || {})) this.remember({ id, coins: n });
  }

  async signIn(sub, name) {
    const token = randomBytes(32).toString('base64url');
    this.remember(await this.rpc('sign_in', { p_sub: sub, p_name: name, p_token_hash: hashOf(token) }));
    return token;
  }

  /** Аккаунт по токену из cookie или null. fresh — обязательно спросить базу. */
  async bySession(token, fresh = false) {
    if (!token) return null;
    const hash = hashOf(token);
    const hit = this.cache.get(hash);
    if (!fresh && hit && hit.until > Date.now()) return hit.account;
    const account = this.remember(await this.rpc('session_player', { p_token_hash: hash }));
    if (this.cache.size > 5000) this.cache.clear();
    if (account) this.cache.set(hash, { account, until: Date.now() + CACHE_TTL });
    else this.cache.delete(hash);
    return account;
  }

  async signOut(token) {
    if (!token) return;
    await this.rpc('sign_out', { p_token_hash: hashOf(token) });
    this.cache.delete(hashOf(token));
  }

  async bonus(account) {
    return this.remember(await this.rpc('claim_bonus', { p_player: account.id }));
  }

  /** Списывает ставки. Возвращает id тех, кому не хватило (тогда не списано ни у кого). */
  async open(game, stake, ids) {
    let res;
    try {
      res = await this.rpc('open_game', { p_game: game, p_stake: stake, p_players: ids });
    } catch (e) {
      // Ответ мог потеряться уже после списания, поэтому возвращаем ставки.
      this.persist('refund_games', { p_game: game }).catch(() => {});
      throw e;
    }
    this.setCoins(res.coins);
    return res.broke || [];
  }

  /** Выплаты по id игроков. База выплачивает банк один раз, поэтому повтор безопасен. */
  async settle(game, payouts) {
    this.setCoins(await this.persist('settle_game', { p_game: game, p_payouts: payouts }));
  }

  /** Партии, прерванные перезапуском сервера: ставки возвращаются. */
  refundAll() {
    return this.persist('refund_games', {});
  }

  async persist(fn, args) {
    for (let i = 0; ; i++) {
      await wait(this.retry[i]);
      try {
        return await this.rpc(fn, args);
      } catch (e) {
        console.error(e.message);
        if (i === this.retry.length - 1) throw e;
      }
    }
  }
}
