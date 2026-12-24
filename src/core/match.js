// Серия партий за одним столом: кто начинает следующую и общий счёт.
// Игроки задаются по местам строковыми id; карт здесь нет.

import { normalizeConfig } from './config.js';
import { createGame } from './engine.js';
import { starterInTeam } from './first-turn.js';

export function createMatch({ team = false, config }) {
  return { team, config: normalizeConfig(config), key: null, prevWinners: null, lastStarters: {}, tally: {} };
}

const joined = (ids, sep) => ids.slice().sort().join(sep);
const teamKey = (ids, side) => joined([ids[side], ids[side + 2]], '+');

/** Состав участников. В командах важно, кто с кем играет. */
const compositionKey = (ids, team) => joined(team ? [teamKey(ids, 0), teamKey(ids, 1)] : ids, '|');

/** Место того, кто в прошлый раз начинал за команду (или -1). */
const lastStarterSeat = (match, ids, side) => ids.indexOf(match.lastStarters[teamKey(ids, side)]);

/** Решает, нужен ли жребий: null — провести определение первого хода заново. */
export function pickStarter(match, ids, rng) {
  if (!match.prevWinners || match.key !== compositionKey(ids, match.team)) return null;
  const seats = match.prevWinners.map((id) => ids.indexOf(id)).sort();
  if (match.team) {
    // Подтверждено: после победы команды следующую партию начинает она же.
    const last = lastStarterSeat(match, ids, seats[0] % 2);
    return { seat: starterInTeam(match.config, seats, last, rng), reason: 'prevWinner' };
  }
  // ВРЕМЕННО: в личной игре — победитель прошлой партии (параметр nextStarter).
  return match.config.nextStarter === 'winner' ? { seat: seats[0], reason: 'prevWinner' } : null;
}

export function startGame(match, ids, rng, host = 0) {
  const key = compositionKey(ids, match.team);
  const starter = pickStarter(match, ids, rng);
  if (match.key !== key) {
    match.key = key;
    match.prevWinners = null;
    match.lastStarters = {};
    match.tally = {};
  }
  const lastTeamStarter = match.team ? [0, 1].map((side) => lastStarterSeat(match, ids, side)) : [];
  return createGame({ n: ids.length, team: match.team, config: match.config, host, starter, lastTeamStarter }, rng);
}

/** Запоминает итог завершённой партии. */
export function recordResult(match, ids, state) {
  const { winners } = state.result;
  match.prevWinners = winners.length ? winners.map((s) => ids[s]) : null; // ничья — жребий заново
  if (match.team) match.lastStarters[teamKey(ids, state.starter % 2)] = ids[state.starter];
  for (const s of winners) match.tally[ids[s]] = (match.tally[ids[s]] || 0) + 1;
}
