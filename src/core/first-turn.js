// Определение первого хода после раздачи.
//
// Подтверждено: двое и 2×2 — «красное или чёрное», трое — по старшей карте.
// ВРЕМЕННО: четверо без команд — тоже по старшей карте; источник карт, равенство,
// кто выбирает цвет и кто начинает внутри команды — параметры config.js.

import { colorOf, createDeck, strength } from './cards.js';
import { shuffle } from './rng.js';

export const methodFor = (n, team) => (n === 2 || team ? 'color' : 'high');

/** Открывает карты из выбранного источника. Игровую колоду не теряет и не дублирует. */
function openSource(state, rng) {
  const fromStock = state.config.firstSource === 'stock';
  const cards = () => shuffle(fromStock ? state.stock : createDeck(), rng);
  let pile = cards();
  return {
    next() {
      if (!pile.length) pile = cards();
      return pile.pop();
    },
    /** Открытые из колоды карты возвращаются, остаток перемешивается заново. */
    close() {
      if (fromStock) state.stock = shuffle(state.stock, rng);
    },
  };
}

/** Кто начинает внутри команды. lastStarter — кто начинал за эту команду в прошлый раз. */
export function starterInTeam(config, seats, lastStarter, rng) {
  if (config.teamStarter === 'random') return seats[rng(seats.length)];
  if (config.teamStarter === 'alternate' && seats.includes(lastStarter)) {
    return seats[(seats.indexOf(lastStarter) + 1) % seats.length];
  }
  return seats[0];
}

/** Начинает процедуру. Возвращает события; если нужен выбор игрока, фаза остаётся firstTurn. */
export function beginFirstTurn(state, rng) {
  const method = methodFor(state.n, state.team);
  state.firstTurn = { method, chooser: null, colors: null, rounds: [], reason: 'determined' };
  if (method === 'high') return [{ type: 'ftStart', method }, ...drawHigh(state, rng)];

  const { colorChooser } = state.config;
  if (colorChooser === 'auto') {
    return [{ type: 'ftStart', method, chooser: null }, ...resolveColor(state, 0, rng(2) ? 'red' : 'black', rng)];
  }
  const chooser = colorChooser === 'random' ? rng(state.n) : state.host;
  state.firstTurn.chooser = chooser;
  state.turn = chooser;
  return [{ type: 'ftStart', method, chooser }];
}

/** Игрок назвал цвет: он (и его партнёр) играет за него, соперник — за другой. */
export function resolveColor(state, seat, color, rng) {
  const other = color === 'red' ? 'black' : 'red';
  const side = (s) => (state.team ? s % 2 : s);
  const colors = Array.from({ length: state.n }, (_, s) => (side(s) === side(seat) ? color : other));
  const source = openSource(state, rng);
  const card = source.next();
  source.close();

  const winners = colors.map((c, s) => (c === colorOf(card) ? s : -1)).filter((s) => s >= 0);
  const starter = state.team
    ? starterInTeam(state.config, winners, state.lastTeamStarter[winners[0] % 2], rng)
    : winners[0];
  state.firstTurn.colors = colors;
  state.firstTurn.rounds = [[{ seat: null, card }]];
  return [
    { type: 'ftColors', colors, chooser: state.firstTurn.chooser },
    { type: 'ftCard', seat: null, card },
    ...setStarter(state, starter, 'determined'),
  ];
}

function drawHigh(state, rng) {
  const events = [];
  const source = openSource(state, rng);
  const all = Array.from({ length: state.n }, (_, i) => (state.host + i) % state.n);
  let active = all;
  let starter = null;
  while (starter === null) {
    const round = active.map((seat) => ({ seat, card: source.next() }));
    state.firstTurn.rounds.push(round);
    for (const r of round) events.push({ type: 'ftCard', ...r });
    const top = Math.max(...round.map((r) => strength(r.card)));
    const tied = round.filter((r) => strength(r.card) === top).map((r) => r.seat);
    if (tied.length === 1 || state.config.firstTie === 'clockwise') {
      starter = tied[0]; // порядок active — по часовой стрелке от хозяина стола
    } else {
      events.push({ type: 'ftTie', seats: tied });
      active = state.config.firstTie === 'redrawAll' ? all : tied;
    }
  }
  source.close();
  return [...events, ...setStarter(state, starter, 'determined')];
}

export function setStarter(state, seat, reason) {
  state.starter = seat;
  state.turn = seat;
  state.leader = seat;
  if (state.firstTurn) state.firstTurn.reason = reason;
  return [{ type: 'ftDone', seat, reason }];
}
