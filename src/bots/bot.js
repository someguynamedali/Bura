// Бот. Получает только view своего места — ровно то, что видел бы человек.
// Порядок колоды и чужие карты ему недоступны; неизвестные карты он оценивает
// случайными прикидками по картам, которых ещё не видел.

import { createDeck, strength, suitOf, sumPoints } from '../core/cards.js';
import { legalBeats, legalClosed, legalLeads } from '../core/beat.js';
import { trickInfo } from '../core/engine.js';
import { cryptoRng, shuffle } from '../core/rng.js';

export const BOT_LEVELS = ['normal', 'easy'];

export function chooseAction(view, { level = 'normal', rng = cryptoRng() } = {}) {
  if (view.phase === 'firstTurn') return { type: 'color', color: rng(2) ? 'red' : 'black' };
  const { config, hand } = view;
  const trump = view.trump.suit;
  let options;
  if (view.phase === 'lead') {
    options = legalLeads(hand).map((cards) => ({ type: 'lead', cards }));
  } else {
    const trick = trickInfo(view.trick);
    options = [
      ...legalBeats(config, trick, trump, hand).map((cards) => ({ type: 'beat', cards })),
      ...legalClosed(config, trick, trump, hand).map((cards) => ({ type: 'closed', cards })),
    ];
  }
  return level === 'easy' ? chooseEasy(options, trump, rng) : chooseNormal(view, options, trump, rng);
}

/** Насколько жалко расстаться с картой: козыри и старшие карты ещё пригодятся. */
const keepValue = (card, trump) => (suitOf(card) === trump ? 4 + strength(card) * 0.9 : strength(card) * 0.45);
const cost = (cards, trump) => cards.reduce((s, c) => s + keepValue(c, trump), 0);

const bestBy = (list, score) => {
  let best = list[0];
  let top = -Infinity;
  for (const x of list) {
    const v = score(x);
    if (v > top) [best, top] = [x, v];
  }
  return best;
};

/** Лёгкий бот: ходит мелкой картой, бьёт самым дешёвым, иногда ленится бить. */
function chooseEasy(options, trump, rng) {
  const leads = options.filter((o) => o.type === 'lead');
  if (leads.length) return bestBy(leads, (o) => -cost(o.cards, trump) - o.cards.length * 2 + rng(6));
  const beats = options.filter((o) => o.type === 'beat');
  const closed = options.filter((o) => o.type === 'closed');
  const pool = beats.length && (rng(4) || !closed.length) ? beats : closed;
  return bestBy(pool, (o) => -cost(o.cards, trump) - sumPoints(o.cards) + rng(3));
}

const SAMPLES = 36;
const AVG_CLOSED = 1.6; // сколько очков в среднем отдают закрытой картой

/** Карты, местонахождение которых бот честно не знает. */
export function unseenCards(view) {
  const seen = new Set(view.hand);
  const plays = [...view.history, ...(view.trick ? [view.trick] : [])].flatMap((t) => t.plays);
  for (const c of plays.flatMap((p) => p.cards)) if (c) seen.add(c);
  if (view.trump.card) seen.add(view.trump.card);
  return createDeck().filter((c) => !seen.has(c));
}

function sampleHands(view, rng) {
  const unseen = unseenCards(view);
  return Array.from({ length: SAMPLES }, () => {
    const pool = shuffle(unseen, rng);
    return view.counts.map((n, seat) => (seat === view.you ? [] : pool.splice(0, n)));
  });
}

function chooseNormal(view, options, trump, rng) {
  if (options.length === 1) return options[0];
  const { n, you, team, config } = view;
  const isFriend = (seat) => team && seat % 2 === you % 2;
  const samples = sampleHands(view, rng);
  const done = view.trick ? view.trick.plays.map((p) => p.seat) : [];
  const later = [];
  for (let i = 1; i < n; i++) {
    const s = (you + i) % n;
    if (!done.includes(s) && view.counts[s] > 0) later.push(s);
  }
  const enemies = later.filter((s) => !isFriend(s));

  /** Доля прикидок, в которых никто из оставшихся соперников не перебьёт эти карты. */
  const holdChance = (cards) => {
    if (!enemies.length) return 1;
    const trick = { leadCards: cards, bestCards: cards };
    const open = { ...config, obligation: 'free' };
    const safe = samples.filter((hands) => !enemies.some((s) => legalBeats(open, trick, trump, hands[s]).length));
    return safe.length / samples.length;
  };

  // К концу партии беречь карты незачем.
  const left = Math.min(1, (view.stock + view.hand.length * n) / 20);
  const price = (cards) => cost(cards, trump) * 0.55 * left;

  if (view.phase === 'lead') {
    return bestBy(options, ({ cards }) => {
      const p = holdChance(cards);
      const pts = sumPoints(cards);
      const gain = pts + cards.length * AVG_CLOSED * enemies.length + 3;
      return p * gain - (1 - p) * (pts + 2) - price(cards);
    });
  }

  const { bestCards } = trickInfo(view.trick);
  const winner = view.trick.plays[view.trick.best].seat;
  const onTable = view.trick.plays.reduce(
    (s, p) => s + (p.cards[0] ? sumPoints(p.cards) : p.cards.length * AVG_CLOSED),
    0,
  );
  const friendHold = isFriend(winner) ? holdChance(bestCards) : 0;
  return bestBy(options, ({ type, cards }) => {
    const pts = sumPoints(cards);
    if (type === 'beat') {
      const p = holdChance(cards);
      return (2 * p - 1) * (onTable + pts) + 3 * p - price(cards);
    }
    return (2 * friendHold - 1) * (onTable + pts) - price(cards);
  });
}
