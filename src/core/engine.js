// Движок партии: чистое состояние (обычный JSON) и переходы между фазами.
// Не знает об интерфейсе, ботах и сети. Состояние содержит скрытые карты —
// наружу его отдаёт только view.js.
//
// Фазы: firstTurn → (lead → respond)* → finished

import { createDeck, sumPoints } from './cards.js';
import { HAND_SIZE, normalizeConfig } from './config.js';
import { shuffle } from './rng.js';
import { checkBeat, checkClosed, checkLead } from './beat.js';
import { trumpRule } from './trump.js';
import { beginFirstTurn, resolveColor, setStarter } from './first-turn.js';
import { computeResult } from './scoring.js';

/** По часовой стрелке: следующий номер места. */
export const nextSeat = (state, seat) => (seat + 1) % state.n;

/** Места по часовой стрелке, начиная с seat. */
export const clockwiseFrom = (state, seat) => Array.from({ length: state.n }, (_, i) => (seat + i) % state.n);

/**
 * Новая партия.
 * starter — { seat, reason }, если первый ход уже известен (победитель прошлой партии).
 * lastTeamStarter — [место, место]: кто в прошлый раз начинал за команды 0/2 и 1/3, либо -1.
 */
export function createGame({ n, team = false, config, host = 0, starter = null, lastTeamStarter = [] }, rng) {
  if (!(n >= 2 && n <= 4)) throw new Error('Игроков должно быть от 2 до 4');
  if (team && n !== 4) throw new Error('Команды возможны только вчетвером');
  const state = {
    rev: 0,
    n,
    team,
    config: normalizeConfig(config),
    host,
    lastTeamStarter,
    phase: 'firstTurn',
    turn: null,
    leader: null,
    starter: null,
    stock: shuffle(createDeck(), rng), // [0] — верх, последний — низ
    trump: null, // { suit, card } card — открытая карта внизу колоды или null
    hands: Array.from({ length: n }, () => []),
    piles: Array.from({ length: n }, () => []),
    trick: null, // { leader, plays: [{ seat, kind, cards }], best }
    history: [], // завершённые взятки { leader, plays, winner }
    firstTurn: null,
    result: null,
  };
  const events = [];

  // Раздача по одной карте за круг.
  for (let round = 0; round < HAND_SIZE; round++) {
    for (const seat of clockwiseFrom(state, host)) {
      const card = state.stock.shift();
      state.hands[seat].push(card);
      events.push({ type: 'deal', seat, card });
    }
  }

  if (starter) {
    events.push(...setStarter(state, starter.seat, starter.reason));
  } else {
    events.push(...beginFirstTurn(state, rng));
  }
  if (state.starter !== null) events.push(...startPlay(state, rng));
  return { state, events };
}

function trumpContext(state, rng) {
  return {
    stock: state.stock.slice(),
    trump: state.trump,
    tricks: state.history.length,
    config: state.config,
    lastTrick: state.history[state.history.length - 1] || null,
    rng,
  };
}

export const trumpChangesIn = (state) =>
  state.trump && state.phase !== 'finished' ? trumpRule(state.config).changesIn(trumpContext(state)) : null;

function applyTrump(state, hook, rng) {
  const rule = trumpRule(state.config);
  const answer = rule[hook] ? rule[hook](trumpContext(state, rng)) : null;
  if (!answer) return [];
  if (answer.stock) {
    const same = answer.stock.slice().sort().join() === state.stock.slice().sort().join();
    if (!same) throw new Error('Правило козыря изменило состав колоды');
    state.stock = answer.stock;
  }
  const prev = state.trump;
  const card = answer.card && state.stock.includes(answer.card) ? answer.card : null;
  state.trump = { suit: answer.suit, card };
  return [{ type: 'trump', suit: answer.suit, card, prev: prev ? prev.suit : null }];
}

function startPlay(state, rng) {
  const events = applyTrump(state, 'setup', rng);
  state.phase = 'lead';
  return events;
}

/** Что видно всем за столом о текущем заходе. */
export function trickInfo(trick) {
  return { leadCards: trick.plays[0].cards, bestCards: trick.plays[trick.best].cards };
}

/** Проверка действия без изменения состояния. null — можно. */
export function checkAction(state, seat, action) {
  if (state.phase === 'finished') return { code: 'game.over', params: {} };
  if (state.turn !== seat) return { code: 'turn.notYours', params: {} };
  const type = action && action.type;
  const hand = state.hands[seat];
  if (state.phase === 'firstTurn') {
    if (type !== 'color' || (action.color !== 'red' && action.color !== 'black')) return { code: 'action.wrong', params: {} };
    return null;
  }
  if (state.phase === 'lead') {
    return type === 'lead' ? checkLead(hand, action.cards) : { code: 'action.wrong', params: {} };
  }
  const trick = trickInfo(state.trick);
  if (type === 'beat') return checkBeat(state.config, trick, state.trump.suit, hand, action.cards);
  if (type === 'closed') return checkClosed(state.config, trick, state.trump.suit, hand, action.cards);
  return { code: 'action.wrong', params: {} };
}

/** Применяет действие. Возвращает { state, events } либо { error }. Исходное состояние не меняется. */
export function applyAction(prev, seat, action, rng) {
  const error = checkAction(prev, seat, action);
  if (error) return { error };
  const state = JSON.parse(JSON.stringify(prev));
  state.rev++;
  const events = [];

  if (state.phase === 'firstTurn') {
    events.push(...resolveColor(state, seat, action.color, rng), ...startPlay(state, rng));
    return { state, events };
  }

  const cards = action.cards.slice();
  state.hands[seat] = state.hands[seat].filter((c) => !cards.includes(c));
  if (action.type === 'lead') {
    state.trick = { leader: seat, plays: [], best: 0 };
    state.phase = 'respond';
  }
  state.trick.plays.push({ seat, kind: action.type, cards });
  // Закрытая отдача никогда не меняет текущего победителя взятки.
  if (action.type === 'beat') state.trick.best = state.trick.plays.length - 1;
  events.push({ type: 'play', seat, kind: action.type, cards, best: state.trick.plays[state.trick.best].seat });

  const played = state.trick.plays.map((p) => p.seat);
  const next = clockwiseFrom(state, seat).find((s) => !played.includes(s) && state.hands[s].length > 0);
  if (next !== undefined) state.turn = next;
  else events.push(...finishTrick(state, rng));
  return { state, events };
}

function finishTrick(state, rng) {
  const { trick } = state;
  const winner = trick.plays[trick.best].seat;
  const cards = trick.plays.flatMap((p) => p.cards);
  state.piles[winner].push(...cards);
  state.history.push({ leader: trick.leader, plays: trick.plays, winner });
  state.trick = null;
  const events = [{ type: 'trickEnd', winner, trick: state.history[state.history.length - 1] }];
  events.push(...applyTrump(state, 'afterTrick', rng));
  events.push(...drawCards(state, winner));
  events.push(...applyTrump(state, 'afterDraw', rng));

  if (state.hands.every((h) => h.length === 0)) {
    state.phase = 'finished';
    state.turn = null;
    state.result = computeResult(state);
    events.push({ type: 'finish', result: state.result });
    return events;
  }
  // Обычно заходит победитель; если у него не осталось карт — следующий по часовой стрелке.
  state.leader = clockwiseFrom(state, winner).find((s) => state.hands[s].length > 0);
  state.turn = state.leader;
  state.phase = 'lead';
  return events;
}

/** Добор: первым — забравший взятку, далее по часовой стрелке, по одной карте за круг. */
function drawCards(state, winner) {
  const events = [];
  const order = clockwiseFrom(state, winner);
  while (state.stock.length && state.hands.some((h) => h.length < HAND_SIZE)) {
    for (const seat of order) {
      if (!state.stock.length) break;
      if (state.hands[seat].length >= HAND_SIZE) continue;
      const card = state.stock.shift();
      const open = state.trump.card === card; // нижнюю открытую карту видят все
      if (open) state.trump.card = null;
      state.hands[seat].push(card);
      events.push({ type: 'draw', seat, card, open });
      if (!state.stock.length) events.push({ type: 'stockEmpty' });
    }
  }
  return events;
}

/** Самопроверка для тестов: все 36 карт на месте и не повторяются. */
export function auditCards(state) {
  const all = [
    ...state.stock,
    ...state.hands.flat(),
    ...state.piles.flat(),
    ...(state.trick ? state.trick.plays.flatMap((p) => p.cards) : []),
  ];
  return { count: all.length, unique: new Set(all).size, points: sumPoints(all) };
}

