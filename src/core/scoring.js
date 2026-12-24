// Подсчёт очков и итог партии.
// ВРЕМЕННО: порог победы и условия ничьей не уточнены. Побеждает наибольшая сумма
// после розыгрыша всех карт, равенство наверху — ничья. Правила «31 очко» нет намеренно.

import { sumPoints } from './cards.js';

const RESULT_RULES = {
  mostPoints(sides) {
    const top = Math.max(...sides.map((s) => s.points));
    const winners = sides.filter((s) => s.points === top);
    return winners.length === 1 ? winners[0] : null;
  },
};

/** Стороны партии: игроки по отдельности или команды 0/2 и 1/3 с общей суммой. */
export function sidesOf(n, team) {
  return team ? [[0, 2], [1, 3]] : Array.from({ length: n }, (_, s) => [s]);
}

export function computeResult(state) {
  const points = state.piles.map(sumPoints);
  const sides = sidesOf(state.n, state.team).map((seats) => ({
    seats,
    points: seats.reduce((sum, s) => sum + points[s], 0),
  }));
  const winner = RESULT_RULES[state.config.resultRule](sides);
  return { points, sides, winnerSide: winner ? sides.indexOf(winner) : null, winners: winner ? winner.seats : [] };
}
