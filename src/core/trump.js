// Козырь. ВРЕМЕННЫЕ правила: точный момент и способ смены ещё не уточнены.
//
// Модуль полностью отвечает за определение и смену козыря. Движок лишь вызывает
// стратегию в известные моменты и применяет ответ. Чтобы записать настоящее правило,
// добавьте объект в TRUMP_RULES и его имя в config.js (параметр trumpRule).
//
// Стратегия:
//   setup(ctx)      — после раздачи и определения первого хода, обязательно вернуть { suit }
//   afterTrick(ctx) — взятка завершена, добора ещё не было
//   afterDraw(ctx)  — добор завершён, перед следующим заходом
//   changesIn(ctx)  — через сколько взяток возможна смена, или null (для подсказки на экране)
//
// ctx  = { stock, trump, tricks, config, lastTrick, rng } — только для чтения.
//        stock[0] — верх колоды, последний элемент — низ.
// Ответ = null (ничего не меняется) или { suit, card?, stock? }:
//   suit  — козырная масть;
//   card  — открытая карта, лежащая внизу колоды;
//   stock — новый порядок колоды (те же карты, движок это проверяет).

import { SUITS, suitOf } from './cards.js';

const bottomCard = ({ stock }) => {
  const card = stock[stock.length - 1];
  return { suit: suitOf(card), card };
};

const every = ({ config, tricks }) => config.trumpEvery - (tricks % config.trumpEvery);
const isDue = ({ config, tricks }) => tricks > 0 && tricks % config.trumpEvery === 0;

export const TRUMP_RULES = {
  /**
   * Каждые N взяток после добора открывается верхняя карта колоды и кладётся
   * открытой под низ. Её масть — новый козырь. Без колоды козырь не меняется.
   */
  openNew: {
    setup: bottomCard,
    afterDraw(ctx) {
      if (!isDue(ctx) || ctx.stock.length < 2) return null;
      const [card, ...rest] = ctx.stock;
      return { suit: suitOf(card), card, stock: [...rest, card] };
    },
    changesIn: (ctx) => (ctx.stock.length < 2 ? null : every(ctx)),
  },

  /** Каждые N взяток козырем становится следующая масть по кругу: пики, червы, трефы, бубны. */
  cycle: {
    setup: bottomCard,
    afterDraw(ctx) {
      if (!isDue(ctx)) return null;
      return { suit: SUITS[(SUITS.indexOf(ctx.trump.suit) + 1) % SUITS.length], card: ctx.trump.card };
    },
    changesIn: every,
  },

  /** Козырь определяется по нижней карте и не меняется. */
  fixed: { setup: bottomCard, changesIn: () => null },
};

export const trumpRule = (config) => TRUMP_RULES[config.trumpRule];
