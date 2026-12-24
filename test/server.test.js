import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { startServer } from '../src/server/index.js';
import { RoomManager, cleanName } from '../src/server/rooms.js';
import { chooseAction } from '../src/bots/bot.js';

/** Настоящий сетевой клиент: помнит последнее состояние и умеет ждать условие. */
class Client {
  constructor(port) {
    this.port = port;
    this.log = [];
    this.waiters = [];
  }
  open() {
    this.ws = new WebSocket(`ws://127.0.0.1:${this.port}/ws`);
    this.ws.on('message', (d) => {
      const m = JSON.parse(d);
      this.log.push(m);
      if (m.t === 'session') Object.assign(this, { token: m.token, code: m.code });
      if (m.t === 'room') this.room = m;
      if (m.t === 'game') this.view = m.view;
      if (m.t === 'error') this.error = m;
      if (m.t === 'closed') this.closed = m.reason;
      this.waiters = this.waiters.filter((w) => !w());
    });
    return new Promise((r) => this.ws.once('open', () => r(this)));
  }
  send(o) { this.ws.send(JSON.stringify(o)); }
  until(cond, what = cond.toString()) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Не дождались: ' + what)), 3000);
      const check = () => {
        if (!cond(this)) return false;
        clearTimeout(timer);
        resolve(this);
        return true;
      };
      if (!check()) this.waiters.push(check);
    });
  }
  act(action) { this.send({ t: 'action', rev: this.view.rev, action }); }
}

async function table(t, mode, names, config) {
  const dist = await mkdtemp(join(tmpdir(), 'bura-'));
  await writeFile(join(dist, 'index.html'), '<!DOCTYPE html><title>t</title>');
  let clock = 1_000_000;
  const manager = new RoomManager({ now: () => clock });
  const server = await startServer({ port: 0, host: '127.0.0.1', manager, dist, rate: 1000 });
  t.after(() => server.close());
  const clients = [];
  for (const name of names) {
    const c = await new Client(server.port).open();
    c.send(clients.length ? { t: 'join', code: clients[0].code, name } : { t: 'create', name, mode, config });
    await c.until((x) => x.room);
    clients.push(c);
  }
  const [host] = clients;
  await host.until((c) => c.room.seats.every(Boolean));
  return { clients, host, manager, server, tick: (ms) => { clock += ms; } };
}

/** Доигрывает партию: каждый клиент решает только по своему view. */
async function finishGame(clients) {
  for (let i = 0; i < 400; i++) {
    const turn = clients.find((c) => c.view.turn === c.view.you);
    if (!turn || clients.every((c) => c.view.phase === 'finished')) break;
    const { rev } = turn.view;
    turn.act(chooseAction(turn.view, { level: 'easy' }));
    await Promise.all(clients.map((c) => c.until((x) => x.view.rev > rev)));
  }
  await Promise.all(clients.map((c) => c.until((x) => x.room.phase === 'result')));
}

const MODES = [['2', 2], ['3', 3], ['4', 4], ['2x2', 4]];
const NAMES = ['Айбек', 'Нурай', 'Данияр', 'Элина'];

for (const [mode, n] of MODES) {
  test(`сеть, режим ${mode}: комната по коду, полная партия, повтор без жребия после победы`, async (t) => {
    const { clients, host } = await table(t, mode, NAMES.slice(0, n));
    assert.match(host.code, /^\d{6}$/);
    host.send({ t: 'start' });
    await Promise.all(clients.map((c) => c.until((x) => x.view)));
    assert.deepEqual(clients.map((c) => c.view.you), [...Array(n).keys()]);
    await finishGame(clients);
    const { result } = host.view;
    assert.equal(result.points.reduce((a, b) => a + b, 0), 120);
    for (const c of clients) assert.deepEqual(c.view.result, result);
    clients.forEach((c) => c.send({ t: 'ready' }));
    await Promise.all(clients.map((c) => c.until((x) => x.room.phase === 'playing' && x.view.phase !== 'finished')));
    if (result.winners.length) {
      assert.ok(result.winners.includes(host.view.starter));
      assert.equal(host.view.phase, 'lead');
    }
  });
}

test('сервер отклоняет чужой ход, чужие карты, мусор и не раскрывает скрытое', async (t) => {
  const { clients, host } = await table(t, '2', NAMES.slice(0, 2), { colorChooser: 'auto' });
  host.send({ t: 'start' });
  await Promise.all(clients.map((c) => c.until((x) => x.view)));
  const turn = clients.find((c) => c.view.turn === c.view.you);
  const other = clients.find((c) => c !== turn);
  const { rev } = turn.view;
  other.act({ type: 'lead', cards: [other.view.hand[0]] });
  assert.equal((await other.until((c) => c.error)).error.code, 'turn.notYours');
  turn.act({ type: 'lead', cards: [other.view.hand[0]] });
  assert.equal((await turn.until((c) => c.error)).error.code, 'cards.notYours');
  turn.error = null;
  turn.act({ type: 'lead', cards: { length: 1 } });
  await turn.until((c) => c.error);
  assert.equal(turn.view.rev, rev);
  const text = JSON.stringify(other.log);
  for (const card of turn.view.hand) assert.ok(!text.includes(`"${card}"`), card);
});

test('повторная отправка того же хода не срабатывает дважды', async (t) => {
  const { clients, host } = await table(t, '2', NAMES.slice(0, 2), { colorChooser: 'auto' });
  host.send({ t: 'start' });
  await Promise.all(clients.map((c) => c.until((x) => x.view)));
  const turn = clients.find((c) => c.view.turn === c.view.you);
  const msg = { t: 'action', rev: turn.view.rev, action: { type: 'lead', cards: [turn.view.hand[0]] } };
  turn.send(msg);
  turn.send(msg);
  turn.send({ t: 'ping' });
  await turn.until((c) => c.log.some((m) => m.t === 'pong'));
  assert.equal(turn.view.rev, msg.rev + 1);
  assert.equal(turn.error, undefined);
});

test('обрыв связи: место сохраняется, по токену возвращаются свои карты', async (t) => {
  const { clients, host, server } = await table(t, '3', NAMES.slice(0, 3));
  host.send({ t: 'start' });
  await Promise.all(clients.map((c) => c.until((x) => x.view)));
  const lost = clients[1];
  const { hand } = lost.view;
  lost.ws.terminate();
  await host.until((c) => c.room.seats[1].online === false);
  assert.equal(host.room.phase, 'playing');
  const back = await new Client(server.port).open();
  back.send({ t: 'resume', token: lost.token });
  await back.until((c) => c.view);
  assert.deepEqual(back.view.hand, hand);
  assert.equal(back.view.you, 1);
  await host.until((c) => c.room.seats[1].online);
  await finishGame([host, back, clients[2]]);
});

test('вход с того же места на другом экране отключает старый', async (t) => {
  const { clients, server } = await table(t, '2', NAMES.slice(0, 2));
  const again = await new Client(server.port).open();
  again.send({ t: 'resume', token: clients[1].token });
  await again.until((c) => c.room);
  await clients[1].until((c) => c.closed);
  assert.equal(clients[1].closed, 'replaced');
  assert.equal(again.room.seats[1].online, true);
});

test('выход участника останавливает партию, место освобождается, хозяин передаётся', async (t) => {
  const { clients, host, server } = await table(t, '3', NAMES.slice(0, 3));
  host.send({ t: 'start' });
  await Promise.all(clients.map((c) => c.until((x) => x.view)));
  host.send({ t: 'leave' });
  await clients[1].until((c) => c.room.phase === 'lobby');
  assert.deepEqual(clients[1].room.notice, { code: 'leftGame', name: 'Айбек' });
  assert.equal(clients[1].room.seats[0], null);
  assert.equal(clients[1].room.host, true);
  const fresh = await new Client(server.port).open();
  fresh.send({ t: 'join', code: host.code, name: 'Элина' });
  await clients[1].until((c) => c.room.seats.every(Boolean));
  clients[1].view = null;
  clients[1].send({ t: 'start' });
  await clients[1].until((c) => c.view);
  assert.ok(clients[1].view.firstTurn, 'состав изменился — первый ход определяется заново');
});

test('пропавшего ждут; через 20 секунд любой может остановить партию', async (t) => {
  const { clients, host, tick } = await table(t, '2', NAMES.slice(0, 2));
  host.send({ t: 'start' });
  await Promise.all(clients.map((c) => c.until((x) => x.view)));
  host.ws.terminate();
  const guest = clients[1];
  await guest.until((c) => c.room.seats[0].online === false);
  guest.send({ t: 'end' });
  await guest.until((c) => c.error);
  assert.equal(guest.error.code, 'room.cannotEnd');
  tick(21_000);
  guest.send({ t: 'end' });
  await guest.until((c) => c.room.phase === 'lobby');
  assert.equal(guest.room.seats[0], null);
  assert.equal(guest.room.host, true);
});

test('лобби: полный стол, неверный код, смена мест только хозяином, исключение', async (t) => {
  const { clients, host, server } = await table(t, '2x2', NAMES);
  const extra = await new Client(server.port).open();
  extra.send({ t: 'join', code: host.code, name: 'Пятый' });
  assert.equal((await extra.until((c) => c.error)).error.code, 'room.full');
  extra.error = null;
  extra.send({ t: 'join', code: '000000', name: 'Пятый' });
  assert.equal((await extra.until((c) => c.error)).error.code, 'room.notFound');
  clients[1].send({ t: 'swap', a: 0, b: 1 });
  assert.equal((await clients[1].until((c) => c.error)).error.code, 'room.hostOnly');
  host.send({ t: 'swap', a: 1, b: 2 });
  await host.until((c) => c.room.seats[1].name === 'Данияр');
  host.send({ t: 'kick', seat: 3 });
  await clients[3].until((c) => c.closed);
  assert.equal(clients[3].closed, 'kicked');
  await host.until((c) => c.room.seats[3] === null);
  host.send({ t: 'start' });
  assert.equal((await host.until((c) => c.error)).error.code, 'room.notFull');
});

test('после партии хозяин может вернуть всех в комнату, выход одного не ломает её', async (t) => {
  const { clients, host } = await table(t, '2', NAMES.slice(0, 2));
  host.send({ t: 'start' });
  await Promise.all(clients.map((c) => c.until((x) => x.view)));
  await finishGame(clients);
  host.send({ t: 'end' });
  await clients[1].until((c) => c.room.phase === 'lobby');
  assert.equal(clients[1].room.notice, null);
  clients[1].send({ t: 'leave' });
  await host.until((c) => c.room.seats[1] === null);
  assert.deepEqual(host.room.notice, null);
});

test('брошенные комнаты удаляются', async (t) => {
  const { clients, manager, tick } = await table(t, '2', NAMES.slice(0, 2));
  clients.forEach((c) => c.ws.terminate());
  await new Promise((r) => setTimeout(r, 50));
  tick(30 * 60_000);
  manager.sweep();
  assert.equal(manager.rooms.size, 0);
  assert.equal(manager.tokens.size, 0);
});

test('имена очищаются от управляющих символов и обрезаются', () => {
  assert.equal(cleanName('  Ай\u202Eбек\n '), 'Айбек');
  assert.equal(cleanName('Оченьдлинноеимяигрока').length, 14);
  assert.equal(cleanName(null), '');
});
