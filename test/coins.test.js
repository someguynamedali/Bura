import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { Accounts } from '../src/server/accounts.js';
import { Auth, accountsEnv } from '../src/server/auth.js';
import { startServer } from '../src/server/index.js';
import { RoomManager } from '../src/server/rooms.js';
import { chooseAction } from '../src/bots/bot.js';

const settled = () => new Promise((r) => setTimeout(r, 5));

/** Банк в памяти с тем же поведением, что и функции базы. */
function memoryBank() {
  const games = new Map();
  const accounts = [];
  const bank = {
    down: false,
    delay: null,
    async open(id, stake, ids) {
      if (bank.delay) await bank.delay;
      if (bank.down) throw new Error('нет базы (так задумано в тесте)');
      const who = ids.map((x) => accounts.find((a) => a.id === x));
      const broke = who.filter((a) => a.coins < stake).map((a) => a.id);
      if (broke.length) return broke;
      who.forEach((a) => { a.coins -= stake; });
      games.set(id, stake * ids.length);
      return [];
    },
    async settle(id, payouts) {
      const sum = Object.values(payouts).reduce((a, b) => a + b, 0);
      assert.equal(sum, games.get(id), 'выплаты равны банку, и партия рассчитана один раз');
      games.delete(id);
      for (const [x, n] of Object.entries(payouts)) accounts.find((a) => a.id === x).coins += n;
    },
  };
  return { bank, accounts, games };
}

function room(n, { mode = String(n), stake = 50, coins = 1000 } = {}) {
  const { bank, accounts, games } = memoryBank();
  let clock = 1_000_000;
  const manager = new RoomManager({ bank, now: () => clock, setTimer: () => {} });
  const enter = (account) => {
    const c = { account, errors: [] };
    const link = manager.connect({
      send: (m) => {
        if (m.t === 'session') Object.assign(c, m);
        if (m.t === 'room') c.room = m;
        if (m.t === 'game') c.view = m.view;
        if (m.t === 'error') c.errors.push(m.code);
        if (m.t === 'closed') c.closed = m.reason;
      },
      close() {},
    }, account);
    c.send = link.message;
    c.drop = link.close;
    return c;
  };
  const players = Array.from({ length: n }, (_, i) => {
    accounts.push({ id: 'id' + i, name: 'Игрок' + i, coins });
    return enter(accounts[i]);
  });
  players[0].send({ t: 'create', name: 'Игрок0', mode });
  players.slice(1).forEach((p, i) => p.send({ t: 'join', name: 'Игрок' + (i + 1), code: players[0].code }));
  if (stake !== 50) players[0].send({ t: 'stake', stake });
  const start = async () => {
    players.slice(1).forEach((p) => p.send({ t: 'ready', stake }));
    players[0].send({ t: 'start' });
    await settled();
  };
  const play = async () => {
    for (let i = 0; i < 400 && players[0].view.phase !== 'finished'; i++) {
      const turn = players.find((c) => c.view.turn === c.view.you);
      turn.send({ t: 'action', rev: turn.view.rev, action: chooseAction(turn.view, { level: 'easy' }) });
    }
    await settled();
  };
  return { players, accounts, games, bank, manager, enter, start, play, coins: () => accounts.map((a) => a.coins), tick: (ms) => { clock += ms; } };
}

for (const [mode, n] of [['2', 2], ['3', 3], ['4', 4], ['2x2', 4]]) {
  test(`монеты, режим ${mode}: ставка списывается, победитель забирает банк, повтор снова на ставку`, async () => {
    const r = room(n, { mode, stake: 100 });
    await r.start();
    assert.deepEqual(r.coins(), Array(n).fill(900));
    await r.play();
    const { winners } = r.players[0].view.result;
    const prize = winners.length ? (100 * n) / winners.length : 100;
    const want = r.accounts.map((_, i) => 900 + (!winners.length || winners.includes(i) ? prize : 0));
    assert.deepEqual(r.coins(), want);
    assert.deepEqual(r.players[0].room.payout, want.map((c) => c - 1000));
    assert.equal(r.players[1].room.coins, want[1]);
    r.players.forEach((p) => p.send({ t: 'ready' }));
    await settled();
    assert.equal(r.players[0].room.phase, 'playing');
    assert.deepEqual(r.coins(), want.map((c) => c - 100));
  });
}

test('без согласия на ставку партия не начинается; смена ставки отменяет согласие', async () => {
  const r = room(2);
  const [host, guest] = r.players;
  host.send({ t: 'start' });
  assert.deepEqual(host.errors, ['room.notAgreed']);
  guest.send({ t: 'ready', stake: 50 });
  host.send({ t: 'stake', stake: 500 });
  assert.equal(host.room.seats[1].ready, false);
  guest.send({ t: 'ready', stake: 50 }); // нажатие, отправленное до смены ставки
  assert.equal(host.room.seats[1].ready, false);
  guest.send({ t: 'stake', stake: 0 });
  host.send({ t: 'stake', stake: -5 });
  assert.deepEqual([guest.errors, host.errors.at(-1)], [['room.hostOnly'], 'action.wrong']);
  host.send({ t: 'stake', stake: 0 });
  host.send({ t: 'start' });
  assert.equal(host.room.phase, 'playing');
  assert.deepEqual(r.coins(), [1000, 1000]);
});

test('не хватает монет или база недоступна: партия не начинается, ни у кого не списано', async () => {
  const r = room(3);
  r.accounts[2].coins = 10;
  await r.start();
  assert.deepEqual(r.players[0].room.notice, { code: 'broke', name: 'Игрок2' });
  assert.deepEqual(r.coins(), [1000, 1000, 10]);
  r.accounts[2].coins = 1000;
  r.bank.down = true;
  await r.start();
  assert.equal(r.players[0].room.notice.code, 'bankDown');
  assert.equal(r.players[0].room.phase, 'lobby');
  r.bank.down = false;
  await r.start();
  assert.equal(r.players[0].room.phase, 'playing');
});

test('сам вышел — ставка делится между остальными без потери монет', async () => {
  const r = room(4);
  await r.start();
  r.players[1].send({ t: 'leave' });
  await settled();
  assert.deepEqual(r.coins(), [1017, 950, 1017, 1016]);
  assert.deepEqual(r.players[0].room.notice, { code: 'forfeit', name: 'Игрок1' });
});

test('хозяин не может остановить партию на монеты, чтобы не проиграть', async () => {
  const r = room(2);
  await r.start();
  assert.equal(r.players[0].room.canEnd, false);
  r.players[0].send({ t: 'end' });
  assert.deepEqual(r.players[0].errors, ['room.cannotEnd']);
  r.players[0].send({ t: 'leave' });
  await settled();
  assert.deepEqual(r.coins(), [950, 1050]);
});

test('пропавшего ждут 2 минуты, потом ставку теряет он, даже если выходит другой', async () => {
  for (const how of ['end', 'leave']) {
    const r = room(2);
    await r.start();
    r.players[1].drop();
    r.tick(60_000);
    r.players[0].send({ t: 'end' });
    assert.deepEqual(r.players[0].errors, ['room.cannotEnd']);
    r.tick(60_000);
    r.players[0].send({ t: how });
    await settled();
    assert.deepEqual(r.coins(), [1050, 950], how);
  }
});

test('пропали все — ставки возвращаются', async () => {
  const r = room(2);
  await r.start();
  r.players.forEach((p) => p.drop());
  r.tick(2 * 60 * 60_000);
  r.manager.sweep();
  await settled();
  assert.deepEqual(r.coins(), [1000, 1000]);
  assert.equal(r.manager.rooms.size, 0);
});

test('игрок ушёл, пока списывались ставки: всем возвращают', async () => {
  const r = room(3);
  let go;
  r.bank.delay = new Promise((x) => { go = x; });
  await r.start();
  assert.equal(r.players[0].room.starting, true);
  r.players[0].send({ t: 'start' });
  r.players[0].send({ t: 'mode', mode: '4' });
  assert.deepEqual(r.players[0].errors, ['room.starting', 'room.starting']);
  r.players[2].send({ t: 'leave' });
  go();
  await settled();
  assert.deepEqual(r.coins(), [1000, 1000, 1000]);
  assert.equal(r.games.size, 0);
  assert.equal(r.players[0].room.phase, 'lobby');
});

test('один аккаунт не занимает два места, чужой аккаунт не войдёт по токену места', async () => {
  const r = room(2);
  const again = r.enter(r.accounts[1]);
  again.send({ t: 'join', name: 'Другой', code: r.players[0].code });
  assert.equal(r.players[1].closed, 'replaced');
  assert.equal(again.room.you, 1);
  const thief = r.enter(r.accounts[0]);
  thief.send({ t: 'resume', token: again.token });
  assert.equal(thief.closed, 'expired');
});

// ——— Вход ———

async function withAuth(t) {
  const sessions = new Map();
  let bonus = true;
  const user = () => ({ id: 'u1', name: 'Айбек', coins: bonus ? 1000 : 1200, bonus });
  const rpc = async (fn, a) => {
    if (fn === 'sign_in') { sessions.set(a.p_token_hash, a); return user(); }
    if (fn === 'session_player') return sessions.has(a.p_token_hash) ? user() : null;
    if (fn === 'sign_out') { sessions.delete(a.p_token_hash); return null; }
    if (fn === 'claim_bonus') { bonus = false; return user(); }
    throw new Error(fn);
  };
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const idToken = (extra, key = privateKey) => {
    const text = `${b64({ alg: 'RS256', kid: 'k1' })}.${b64({ ...claims, ...extra })}`;
    return `${text}.${sign('RSA-SHA256', Buffer.from(text), key).toString('base64url')}`;
  };
  const claims = { aud: 'client', iss: 'https://accounts.google.com', exp: Date.now() / 1000 + 60, sub: '42', given_name: 'Айбек' };
  const auth = new Auth({
    accounts: new Accounts(rpc),
    clientId: 'client',
    publicUrl: 'https://bura.test',
    fetch: async () => new Response(JSON.stringify({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256' }] })),
  });
  const dist = await mkdtemp(join(tmpdir(), 'bura-'));
  await writeFile(join(dist, 'index.html'), '<!DOCTYPE html>');
  await writeFile(join(dist, 'bura-offline.html'), '<!DOCTYPE html>');
  const server = await startServer({ port: 0, host: '127.0.0.1', dist, auth });
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.port}`;
  const get = (path, cookie = '', method = 'GET', origin = 'https://bura.test') =>
    fetch(base + path, { method, redirect: 'manual', headers: { cookie, ...(method === 'POST' && { origin }) } });
  const callback = (form, cookie) => fetch(base + '/auth/callback', { method: 'POST', redirect: 'manual', headers: { cookie, origin: 'https://accounts.google.com' }, body: new URLSearchParams(form) });
  return { server, get, callback, idToken, sessions };
}
const cookies = (res) => res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');

test('вход через Google: имя без почты, код комнаты не теряется, выход закрывает сессию', async (t) => {
  const { get, callback, idToken, sessions, server } = await withAuth(t);
  assert.deepEqual(await (await get('/api/me')).json(), { auth: true, user: null });
  assert.equal((await get('/bura-offline.html')).status, 404);

  const go = await get('/auth/google?room=123456');
  const ask = new URL(go.headers.get('location'));
  assert.equal(ask.searchParams.get('scope'), 'openid profile');
  assert.equal(ask.searchParams.get('redirect_uri'), 'https://bura.test/auth/callback');
  assert.match(go.headers.getSetCookie()[0], /SameSite=None; Secure/);
  const back = await callback({ state: ask.searchParams.get('state'), id_token: idToken({ nonce: ask.searchParams.get('nonce') }) }, cookies(go));
  assert.equal(back.headers.get('location'), '/?room=123456');
  const set = back.headers.getSetCookie().find((c) => c.startsWith('bura_sid'));
  assert.match(set, /HttpOnly; SameSite=Lax; Secure/);
  const sid = set.split(';')[0];
  assert.ok(!JSON.stringify([...sessions]).includes(sid.split('=')[1]), 'в базе только хэш');
  assert.deepEqual((await (await get('/api/me', sid)).json()).user, { name: 'Айбек', coins: 1000, bonus: true });
  assert.equal((await get('/api/bonus', sid, 'POST', 'https://evil.test')).status, 403);
  assert.equal((await (await get('/api/bonus', sid, 'POST')).json()).user.coins, 1200);

  const ws = (headers) => new Promise((resolve) => {
    const s = new WebSocket(`ws://127.0.0.1:${server.port}/ws`, { headers });
    s.on('error', (e) => resolve(e.message));
    s.on('open', () => s.send('{"t":"ping"}'));
    s.on('message', (d) => { resolve(JSON.parse(d)); s.close(); });
  });
  assert.match(await ws({ origin: 'https://evil.test', cookie: sid }), /403/);
  assert.deepEqual(await ws({ origin: 'https://bura.test' }), { t: 'closed', reason: 'signin' });
  assert.deepEqual(await ws({ origin: 'https://bura.test', cookie: sid }), { t: 'pong' });

  await get('/auth/logout', sid, 'POST');
  assert.equal((await (await get('/api/me', sid)).json()).user, null);
  assert.deepEqual(await ws({ origin: 'https://bura.test', cookie: sid }), { t: 'closed', reason: 'signin' });
});

test('вход отклоняется: чужой state, отказ, чужой, просроченный, повторный и поддельный токен', async (t) => {
  const { get, callback, idToken, sessions } = await withAuth(t);
  const go = await get('/auth/google');
  const ask = new URL(go.headers.get('location')).searchParams;
  const nonce = ask.get('nonce');
  const where = async (form, cookie = cookies(go)) => (await callback({ state: ask.get('state'), ...form }, cookie)).headers.get('location');
  const good = idToken({ nonce });
  const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  const unsigned = Buffer.from('{"alg":"none","kid":"k1"}').toString('base64url') + '.' + good.split('.')[1] + '.';
  const bad = [
    [{ state: 'чужой', id_token: good }],
    [{ state: '', id_token: good }, ''],
    [{}],
    [{ id_token: idToken({ nonce, aud: 'другое приложение' }) }],
    [{ id_token: idToken({ nonce, iss: 'https://evil.test' }) }],
    [{ id_token: idToken({ nonce, exp: 1 }) }],
    [{ id_token: idToken({ nonce: createHash('sha256').update('другой вход').digest('base64url') }) }],
    [{ id_token: idToken({ nonce }, other) }],
    [{ id_token: unsigned }],
  ];
  for (const [form, cookie] of bad) assert.equal(await where(form, cookie), '/?login=failed', JSON.stringify(form));
  assert.equal(await where({ error: 'access_denied' }), '/?login=cancelled');
  assert.equal(sessions.size, 0);
  assert.equal(await where({ id_token: good }), '/');
});

test('настройки: пусто — без аккаунтов, заполнено частично — понятная ошибка', () => {
  assert.equal(accountsEnv({}), null);
  assert.throws(() => accountsEnv({ GOOGLE_CLIENT_ID: 'x' }), /SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, SERVER_KEY/);
  const all = { GOOGLE_CLIENT_ID: 'x ', SUPABASE_URL: 'x', SUPABASE_PUBLISHABLE_KEY: 'x', SERVER_KEY: 'x', RENDER_EXTERNAL_URL: 'https://r' };
  assert.equal(accountsEnv(all).publicUrl, 'https://r');
  assert.equal(accountsEnv(all).clientId, 'x');
});
