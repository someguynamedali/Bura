// Комнаты с кодом. Сервер — единственный, кто знает колоду и чужие карты: он сам
// раздаёт, проверяет каждый ход движком и отправляет каждому только его view.
// Модуль не зависит от WebSocket: соединение — любой объект { send(obj), close() }.

import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { applyAction } from '../core/engine.js';
import { normalizeConfig } from '../core/config.js';
import { createMatch, recordResult, startGame } from '../core/match.js';
import { eventsFor, viewFor } from '../core/view.js';

export const ROOM_MODES = {
  2: { n: 2, team: false },
  3: { n: 3, team: false },
  4: { n: 4, team: false },
  '2x2': { n: 4, team: true },
};

/** ВРЕМЕННО: доступные ставки, 0 — без монет. Второе значение стоит в новой комнате. */
export const STAKES = [0, 50, 100, 200, 500];

const NAME_MAX = 14;
const OFFLINE_GRACE = 20_000; // после этого любой игрок может завершить зависшую партию
const STAKE_GRACE = 120_000; // то же для партии на монеты: пропавший теряет ставку, поэтому ждём дольше
const LOBBY_TTL = 15 * 60_000; // сколько хранится место отключившегося в лобби
const ROOM_TTL = 60 * 60_000; // сколько живёт комната, из которой пропали все
const MAX_ROOMS = 2000;

const fail = (code, params = {}) => Object.assign(new Error(code), { code, params, expected: true });

export function cleanName(raw) {
  const text = String(raw ?? '')
    .replace(/[\p{C}\p{Zl}\p{Zp}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  return Array.from(text).slice(0, NAME_MAX).join('').trim();
}

class Room {
  constructor(manager, code, mode, config) {
    this.manager = manager;
    this.code = code;
    this.config = normalizeConfig(config);
    this.players = new Map(); // id → игрок
    this.phase = 'lobby'; // lobby | playing | result
    this.notice = null;
    this.game = null;
    this.hostId = null;
    this.seats = [];
    this.stake = manager.bank ? STAKES[1] : 0;
    this.pot = null; // { game, stake, players } — списанные ставки идущей партии
    this.payout = null; // сколько монет принесла каждому месту последняя партия
    this.starting = false; // ждём ответа базы о списании ставок
    this.settling = Promise.resolve();
    this.applyMode(mode);
  }

  applyMode(mode) {
    if (!Object.hasOwn(ROOM_MODES, String(mode))) throw fail('room.badMode');
    const { n, team } = ROOM_MODES[mode];
    const seated = this.seats.filter(Boolean);
    if (seated.length > n) throw fail('room.tooMany');
    this.mode = String(mode);
    this.seats = Array.from({ length: n }, (_, i) => seated[i] || null);
    this.match = createMatch({ team, config: this.config });
  }

  seatOf(player) {
    return this.seats.indexOf(player.id);
  }

  add(name, account) {
    const free = this.seats.indexOf(null);
    if (this.phase !== 'lobby') throw fail('room.playing');
    if (free < 0) throw fail('room.full');
    const taken = [...this.players.values()].map((p) => p.name);
    let unique = name;
    for (let i = 2; taken.includes(unique); i++) unique = `${Array.from(name).slice(0, NAME_MAX - 2).join('')} ${i}`;
    const player = {
      id: randomBytes(6).toString('hex'),
      token: randomBytes(24).toString('base64url'),
      name: unique,
      account,
      conn: null,
      offlineSince: null,
      ready: false,
      room: this,
    };
    this.players.set(player.id, player);
    this.seats[free] = player.id;
    this.hostId = this.hostId || player.id;
    this.manager.tokens.set(player.token, player);
    return player;
  }

  remove(player) {
    this.players.delete(player.id);
    this.manager.tokens.delete(player.token);
    this.seats = this.seats.map((id) => (id === player.id ? null : id));
    if (this.hostId === player.id) {
      const rest = this.seats.filter(Boolean).map((id) => this.players.get(id));
      const next = rest.find((p) => p.conn) || rest[0];
      this.hostId = next ? next.id : null;
    }
    if (!this.players.size) this.manager.rooms.delete(this.code);
  }

  toLobby(notice) {
    this.phase = 'lobby';
    this.game = null;
    this.notice = notice;
    for (const p of this.players.values()) p.ready = false;
  }

  start() {
    const all = this.seats.map((id) => this.players.get(id));
    if (all.some((p) => !p)) throw fail('room.notFull');
    if (all.some((p) => !p.conn)) throw fail('room.someOffline');
    if (!this.stake) return this.deal(all);
    if (all.some((p) => !p.ready && p.id !== this.hostId)) throw fail('room.notAgreed');
    this.starting = true;
    this.broadcast();
    return this.takeStakes(all).catch((e) => console.error('Не удалось начать партию', e));
  }

  /** Списывает ставки и раздаёт. Пока база отвечает, состав мог измениться. */
  async takeStakes(all) {
    const { stake } = this;
    const game = randomUUID();
    let broke;
    try {
      await this.settling;
      broke = await this.manager.bank.open(game, stake, all.map((p) => p.account.id));
    } catch (e) {
      console.error(e.message);
    }
    this.starting = false;
    if (!broke || broke.length) {
      const name = all.filter((p) => broke && broke.includes(p.account.id)).map((p) => p.name).join(', ');
      this.toLobby(broke ? { code: 'broke', name } : { code: 'bankDown' });
      return this.broadcast();
    }
    this.pot = { game, stake, players: all };
    if (all.some((p, i) => this.seats[i] !== p.id)) {
      this.closePot(all); // кто-то ушёл до раздачи: ставки возвращаются всем
      return this.broadcast();
    }
    return this.deal(all);
  }

  /** Партия на монеты сорвана: ставки losers делят остальные, свои ставки они получают назад. */
  closePot(losers) {
    const { pot } = this;
    if (!pot) return;
    const rest = pot.players.filter((p) => !losers.includes(p));
    const lost = rest.length ? losers.length * pot.stake : 0;
    this.pay(pot.players.map((p) => {
      if (!rest.length) return pot.stake;
      const i = rest.indexOf(p);
      return i < 0 ? 0 : pot.stake + Math.floor(lost / rest.length) + (i < lost % rest.length ? 1 : 0);
    }));
  }

  /** Выплаты по порядку мест. */
  pay(amounts) {
    const { game, stake, players } = this.pot;
    this.pot = null;
    this.payout = amounts.map((n) => n - stake);
    this.settling = this.manager.bank.settle(game, Object.fromEntries(players.map((p, i) => [p.account.id, amounts[i]])))
      .then(() => this.broadcast())
      .catch((e) => console.error(`Партия ${game} не рассчитана, ставки вернутся при перезапуске:`, e.message));
  }

  deal(all) {
    const { state, events } = startGame(this.match, this.seats, this.manager.rng, this.seats.indexOf(this.hostId));
    this.game = state;
    this.phase = 'playing';
    this.notice = null;
    this.payout = null;
    for (const p of all) p.ready = false;
    this.broadcast();
    this.sendGame(events);
  }

  act(player, msg) {
    if (this.phase !== 'playing') throw fail('game.none');
    if (msg.rev !== this.game.rev) {
      this.sendGame([], player); // двойное нажатие или устаревший экран: просто обновляем
      return;
    }
    const res = applyAction(this.game, this.seatOf(player), msg.action, this.manager.rng);
    if (res.error) throw fail(res.error.code, res.error.params);
    this.game = res.state;
    if (this.game.phase === 'finished') {
      recordResult(this.match, this.seats, this.game);
      this.phase = 'result';
      if (this.pot) {
        const { winners } = this.game.result;
        const { stake } = this.pot;
        const prize = (stake * this.seats.length) / winners.length;
        this.pay(this.seats.map((_, s) => (winners.length ? (winners.includes(s) ? prize : 0) : stake)));
      }
    }
    this.sendGame(res.events);
    if (this.phase === 'result') this.broadcast();
  }

  /** Кто пропал дольше, чем положено ждать. */
  overdue() {
    const limit = this.pot ? STAKE_GRACE : OFFLINE_GRACE;
    const now = this.manager.now();
    return [...this.players.values()].filter((p) => p.offlineSince !== null && now - p.offlineSince >= limit);
  }

  canEnd(player) {
    if (this.phase === 'lobby' || this.starting) return false;
    // На монеты даже хозяин не может остановить партию просто так: это был бы побег от проигрыша.
    if (player.id === this.hostId && !this.pot) return true;
    return this.overdue().length > 0;
  }

  sendGame(events, only = null) {
    if (!this.game) return;
    this.seats.forEach((id, seat) => {
      const p = this.players.get(id);
      if (!p || !p.conn || (only && p !== only)) return;
      p.conn.send({ t: 'game', view: viewFor(this.game, seat), events: eventsFor(this.game, events, seat) });
    });
  }

  broadcast() {
    const seats = this.seats.map((id) => {
      const p = id && this.players.get(id);
      return p
        ? { name: p.name, online: !!p.conn, ready: p.ready, host: p.id === this.hostId, wins: this.match.tally[p.id] || 0 }
        : null;
    });
    for (const p of this.players.values()) {
      if (!p.conn) continue;
      p.conn.send({
        t: 'room',
        code: this.code,
        phase: this.phase,
        mode: this.mode,
        config: this.config,
        seats,
        you: this.seatOf(p),
        host: p.id === this.hostId,
        canEnd: this.canEnd(p),
        notice: this.notice,
        stake: this.stake,
        stakes: this.manager.bank ? STAKES : [],
        starting: this.starting,
        payout: this.phase === 'result' ? this.payout : null,
        coins: p.account ? p.account.coins : null,
      });
    }
  }
}

export class RoomManager {
  /** bank — учёт монет (Accounts) или null, если игра идёт без аккаунтов. */
  constructor({ bank = null, rng = (n) => randomInt(n), now = () => Date.now(), setTimer = (fn, ms) => setTimeout(fn, ms).unref() } = {}) {
    this.bank = bank;
    this.rng = rng;
    this.now = now;
    this.setTimer = setTimer;
    this.rooms = new Map();
    this.tokens = new Map();
  }

  newCode() {
    for (;;) {
      const code = String(100000 + randomInt(900000));
      if (!this.rooms.has(code)) return code;
    }
  }

  /** Подключает соединение. Возвращает обработчики входящих сообщений и разрыва. */
  connect(conn, account = null) {
    const session = { conn, account, player: null, misses: 0 };
    return {
      message: (msg) => {
        try {
          this.handle(session, msg);
        } catch (e) {
          if (!e.expected) throw e;
          conn.send({ t: 'error', code: e.code, params: e.params });
          if (session.misses >= 12) conn.close();
        }
      },
      close: () => this.dropped(session),
    };
  }

  bind(session, player) {
    if (session.player && session.player !== player) this.leave(session.player);
    if (player.conn && player.conn !== session.conn) {
      player.conn.send({ t: 'closed', reason: 'replaced' });
      player.conn.close();
    }
    session.player = player;
    player.conn = session.conn;
    player.offlineSince = null;
    session.conn.send({ t: 'session', code: player.room.code, token: player.token });
  }

  handle(session, msg) {
    const { t } = msg;
    if (t === 'ping') return session.conn.send({ t: 'pong' });

    if (t === 'create' || t === 'join') {
      const name = cleanName(msg.name);
      if (!name) throw fail('name.empty');
      let room;
      if (t === 'create') {
        if (this.rooms.size >= MAX_ROOMS) throw fail('server.busy');
        room = new Room(this, this.newCode(), msg.mode, msg.config);
        this.rooms.set(room.code, room);
      } else {
        room = this.rooms.get(String(msg.code ?? '').replace(/\D/g, ''));
        if (!room) {
          session.misses++;
          throw fail('room.notFound');
        }
      }
      // С одного аккаунта нельзя занять два места: второй вход — это возвращение на своё.
      const mine = session.account && [...room.players.values()].find((p) => p.account.id === session.account.id);
      this.bind(session, mine || room.add(name, session.account));
      if (mine) room.sendGame([], mine);
      return room.broadcast();
    }

    if (t === 'resume') {
      const player = this.tokens.get(String(msg.token));
      if (!player || (player.account && player.account.id) !== (session.account && session.account.id)) {
        return session.conn.send({ t: 'closed', reason: 'expired' });
      }
      this.bind(session, player);
      player.room.broadcast();
      return player.room.sendGame([], player);
    }

    const { player } = session;
    if (!player || player.conn !== session.conn) throw fail('room.none');
    const { room } = player;
    const hostOnly = () => {
      if (player.id !== room.hostId) throw fail('room.hostOnly');
    };
    const inLobby = () => {
      if (room.phase !== 'lobby') throw fail('room.playing');
      if (room.starting) throw fail('room.starting');
    };

    switch (t) {
      case 'start':
        hostOnly();
        inLobby();
        return room.start();
      case 'mode':
        hostOnly();
        inLobby();
        room.applyMode(msg.mode);
        return room.broadcast();
      case 'stake':
        hostOnly();
        inLobby();
        if (!this.bank || !STAKES.includes(msg.stake)) throw fail('action.wrong');
        room.stake = msg.stake;
        for (const p of room.players.values()) p.ready = false; // согласие даётся на конкретную ставку
        return room.broadcast();
      case 'swap': {
        hostOnly();
        inLobby();
        const { a, b } = msg;
        const valid = (s) => Number.isInteger(s) && s >= 0 && s < room.seats.length;
        if (!valid(a) || !valid(b)) throw fail('action.wrong');
        [room.seats[a], room.seats[b]] = [room.seats[b], room.seats[a]];
        return room.broadcast();
      }
      case 'kick': {
        hostOnly();
        inLobby();
        const target = room.players.get(room.seats[msg.seat]);
        if (!target || target === player) throw fail('action.wrong');
        if (target.conn) {
          target.conn.send({ t: 'closed', reason: 'kicked' });
          target.conn.close();
          target.conn = null;
        }
        room.remove(target);
        return room.broadcast();
      }
      case 'action':
        return room.act(player, msg);
      case 'ready':
        if (room.phase === 'playing' || room.starting) throw fail('action.wrong');
        if (room.phase === 'lobby') {
          player.ready = msg.stake === room.stake; // пока шло нажатие, хозяин мог сменить ставку
          return room.broadcast();
        }
        player.ready = true;
        if ([...room.players.values()].every((p) => p.ready && p.conn)) return room.start();
        return room.broadcast();
      case 'end': {
        if (!room.canEnd(player)) throw fail('room.cannotEnd');
        const gone = [...room.players.values()].filter((p) => !p.conn);
        const lost = room.pot ? room.overdue() : [];
        room.closePot(lost);
        gone.forEach((p) => room.remove(p));
        room.toLobby(room.phase !== 'playing' ? null
          : lost.length ? { code: 'forfeit', name: lost.map((p) => p.name).join(', ') } : { code: 'ended', name: player.name });
        return room.broadcast();
      }
      case 'leave':
        session.player = null;
        this.leave(player);
        return session.conn.send({ t: 'closed', reason: 'left' });
      default:
        throw fail('action.wrong');
    }
  }

  /** Осознанный выход: партия без участника не продолжается, ботом его не заменяем. */
  leave(player) {
    const { room } = player;
    player.conn = null;
    // Если партию уже сорвал пропавший, ставку теряет он, а не тот, кто его не дождался.
    const overdue = room.overdue();
    const lost = overdue.length ? overdue : [player];
    const staked = !!room.pot;
    room.closePot(lost);
    room.remove(player);
    if (!room.players.size) return;
    if (staked) room.toLobby({ code: 'forfeit', name: lost.map((p) => p.name).join(', ') });
    else if (room.phase !== 'lobby') room.toLobby({ code: room.phase === 'playing' ? 'leftGame' : 'left', name: player.name });
    room.broadcast();
  }

  /** Обрыв связи: место и карты сохраняются, остальные видят «нет связи». */
  dropped(session) {
    const { player } = session;
    if (!player || player.conn !== session.conn) return;
    player.conn = null;
    player.offlineSince = this.now();
    player.room.broadcast();
    this.setTimer(() => {
      if (this.tokens.has(player.token) && player.offlineSince !== null) player.room.broadcast();
    }, (player.room.pot ? STAKE_GRACE : OFFLINE_GRACE) + 100);
  }

  /** Уборка брошенных комнат и мест. Вызывается сервером раз в минуту. */
  sweep() {
    const now = this.now();
    for (const room of [...this.rooms.values()]) {
      const players = [...room.players.values()];
      const allGone = players.every((p) => p.offlineSince !== null && now - p.offlineSince > ROOM_TTL);
      const stale = players.filter((p) =>
        p.offlineSince !== null && (allGone || (room.phase === 'lobby' && now - p.offlineSince > LOBBY_TTL)));
      if (allGone) room.closePot(players); // не вернулся никто: ставки возвращаются всем
      stale.forEach((p) => room.remove(p));
      if (stale.length && room.players.size) room.broadcast();
    }
  }
}
