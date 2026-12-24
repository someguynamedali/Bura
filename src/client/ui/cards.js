// Внешний вид карты. Один элемент умеет показывать лицо и рубашку.
import { rankOf, suitOf } from '../../core/cards.js';
import { cardName, rankLabel, t } from '../i18n/index.js';
import { h, suitIcon } from './dom.js';

const COURT = new Set(['J', 'Q', 'K', 'A']);

export function createCard(card = null, cls = '') {
  const el = h('div.card', { class: cls }, h('div.side'));
  setFace(el, card);
  return el;
}

/** Меняет показанную сторону. card = null — рубашка. */
export function setFace(el, card) {
  if (el.face === card) return;
  el.face = card;
  const side = el.firstChild;
  side.textContent = '';
  side.className = 'side';
  el.classList.toggle('up', !!card);
  if (!card) return;
  const suit = suitOf(card);
  side.className = `side s-${suit}${COURT.has(rankOf(card)) ? ' court' : ''}`;
  side.append(h('b', {}, rankLabel(rankOf(card))), suitIcon(suit, 'small'), suitIcon(suit, 'big'));
}

/** Переворот на месте: сужение, смена стороны, расширение. */
export function flip(el, card, ms) {
  if (el.face === card) return;
  if (!ms) {
    setFace(el, card);
    return;
  }
  const side = el.firstChild;
  side.style.transition = `transform ${ms / 2}ms ease-in`;
  side.style.transform = 'scaleX(0.05)';
  setTimeout(() => {
    setFace(el, card);
    side.style.transition = `transform ${ms / 2}ms ease-out`;
    side.style.transform = '';
  }, ms / 2);
}

/** Неподвижная карта для окон и справки. */
export function staticCard(card) {
  const el = createCard(card, 'still');
  el.setAttribute('role', 'img');
  el.setAttribute('aria-label', card ? cardName(card) : t('card.back'));
  return el;
}
