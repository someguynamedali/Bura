// Колода: 36 карт, старшинство и стоимость. Подтверждённые правила.
// Карта — строка: масть + ранг, например 'S6', 'H10', 'DA'.

export const SUITS = ['S', 'H', 'C', 'D']; // пики, червы, трефы, бубны
export const RANKS = ['6', '7', '8', '9', 'J', 'Q', 'K', '10', 'A']; // от младшей к старшей
export const POINTS = { A: 11, 10: 10, K: 4, Q: 3, J: 2, 9: 0, 8: 0, 7: 0, 6: 0 };
export const TOTAL_POINTS = 120;

export const suitOf = (card) => card[0];
export const rankOf = (card) => card.slice(1);
export const strength = (card) => RANKS.indexOf(rankOf(card));
export const pointsOf = (card) => POINTS[rankOf(card)];
export const sumPoints = (cards) => cards.reduce((sum, c) => sum + pointsOf(c), 0);
export const colorOf = (card) => (suitOf(card) === 'H' || suitOf(card) === 'D' ? 'red' : 'black');

export function createDeck() {
  const deck = [];
  for (const s of SUITS) for (const r of RANKS) deck.push(s + r);
  return deck;
}

const DECK_SET = new Set(createDeck());
export const isCard = (x) => typeof x === 'string' && DECK_SET.has(x);
