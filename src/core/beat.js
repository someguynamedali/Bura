// Проверка ходов: заход, перебивание, закрытая отдача.
// Функции видят только руку самого игрока и открытую часть взятки, поэтому
// одинаково используются сервером, ботами и подсказками в интерфейсе.
// Каждая проверка возвращает null (можно) или { code, params } (почему нельзя).

import { suitOf, strength } from './cards.js';

const no = (code, params = {}) => ({ code, params });

/** Бьёт ли одна карта другую: старшая той же масти или козырь против некозыря. */
export function cardBeats(card, target, trump) {
  if (suitOf(card) === suitOf(target)) return strength(card) > strength(target);
  return suitOf(card) === trump;
}

/** Все подмножества карт заданного размера. */
export function subsets(cards, size) {
  if (size === 0) return [[]];
  const out = [];
  for (let i = 0; i <= cards.length - size; i++) {
    for (const rest of subsets(cards.slice(i + 1), size - 1)) out.push([cards[i], ...rest]);
  }
  return out;
}

/** Подбирает каждой цели свою бьющую карту. Возвращает число побитых целей и непобитые. */
function matchCards(cards, targets, trump) {
  let best = { count: -1, left: targets };
  const walk = (i, used, left) => {
    if (i === targets.length) {
      if (targets.length - left.length > best.count) best = { count: targets.length - left.length, left };
      return;
    }
    cards.forEach((c, k) => {
      if (!(used & (1 << k)) && cardBeats(c, targets[i], trump)) walk(i + 1, used | (1 << k), left);
    });
    walk(i + 1, used, [...left, targets[i]]);
  };
  walk(0, 0, []);
  return best;
}

// ВРЕМЕННЫЕ варианты перебивания нескольких карт. Каждый вариант: (карты, цель, козырь) → ошибка | null.
const BEAT_RULES = {
  /** Каждая карта текущей старшей комбинации бьётся отдельной картой. */
  eachCard(cards, targets, trump) {
    const { left } = matchCards(cards, targets, trump);
    return left.length ? no('beat.notBeaten', { card: left[0] }) : null;
  },
  /** То же, но отвечать можно только картами одной масти. */
  oneSuit(cards, targets, trump) {
    if (new Set(cards.map(suitOf)).size > 1) return no('beat.oneSuit');
    return BEAT_RULES.eachCard(cards, targets, trump);
  },
};

function checkOwned(hand, cards) {
  if (!Array.isArray(cards) || cards.length === 0) return no('cards.none');
  if (new Set(cards).size !== cards.length) return no('cards.duplicate');
  if (cards.some((c) => !hand.includes(c))) return no('cards.notYours');
  return null;
}

/** Заход: одна или несколько карт одной масти. Подтверждённое правило. */
export function checkLead(hand, cards) {
  const bad = checkOwned(hand, cards);
  if (bad) return bad;
  if (cards.some((c) => suitOf(c) !== suitOf(cards[0]))) return no('lead.mixedSuits');
  return null;
}

/**
 * ВРЕМЕННО: обязательность ответа мастью (параметр obligation = mustFollow).
 * В ответе должно быть столько карт масти захода, сколько возможно.
 */
function checkFollow(config, trick, hand, cards) {
  if (config.obligation !== 'mustFollow') return null;
  const suit = suitOf(trick.leadCards[0]);
  const have = hand.filter((c) => suitOf(c) === suit).length;
  const used = cards.filter((c) => suitOf(c) === suit).length;
  return used < Math.min(have, cards.length) ? no('follow.must', { suit }) : null;
}

/**
 * Ответ «побить».
 * trick = { leadCards, bestCards } — карты захода и текущая старшая комбинация.
 */
export function checkBeat(config, trick, trump, hand, cards) {
  const need = trick.leadCards.length;
  if (hand.length < need) return no('beat.fewCards', { need });
  const bad = checkOwned(hand, cards);
  if (bad) return bad.code === 'cards.none' ? no('beat.count', { need, got: 0 }) : bad;
  if (cards.length !== need) return no('beat.count', { need, got: cards.length });
  return BEAT_RULES[config.beatRule](cards, trick.bestCards, trump) || checkFollow(config, trick, hand, cards);
}

/** Все допустимые способы побить. */
export function legalBeats(config, trick, trump, hand) {
  const need = trick.leadCards.length;
  if (hand.length < need) return [];
  return subsets(hand, need).filter((cards) => !checkBeat(config, trick, trump, hand, cards));
}

/** ВРЕМЕННО: сколько карт отдаётся закрыто (параметр closedCount). */
export function closedRange(config, trick, hand) {
  const max = Math.min(trick.leadCards.length, hand.length);
  return { min: config.closedCount === 'upTo' ? 1 : max, max };
}

/** Закрытая отдача — «жаап берүү». */
export function checkClosed(config, trick, trump, hand, cards) {
  const { min, max } = closedRange(config, trick, hand);
  const got = Array.isArray(cards) ? cards.length : 0;
  if (got === 0) return no('closed.count', { min, max, got });
  const bad = checkOwned(hand, cards);
  if (bad) return bad;
  if (got < min || got > max) return no('closed.count', { min, max, got });
  if (config.obligation === 'mustBeat' && legalBeats(config, trick, trump, hand).length) return no('beat.must');
  return checkFollow(config, trick, hand, cards);
}

export function legalLeads(hand) {
  const out = [];
  for (let n = 1; n <= hand.length; n++) {
    for (const cards of subsets(hand, n)) if (!checkLead(hand, cards)) out.push(cards);
  }
  return out;
}

export function legalClosed(config, trick, trump, hand) {
  const { min, max } = closedRange(config, trick, hand);
  const out = [];
  for (let n = min; n <= max; n++) {
    for (const cards of subsets(hand, n)) if (!checkClosed(config, trick, trump, hand, cards)) out.push(cards);
  }
  return out;
}
