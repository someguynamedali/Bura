import ru from './ru.js';
import ky from './ky.js';

const DICTS = { ru, ky };
let current = 'ru';

/** Языки, готовые к показу в настройках. */
export const languages = () => Object.keys(DICTS).filter((id) => id === 'ru' || DICTS[id].ready);
export const languageName = (id) => DICTS[id].lang;
export function setLanguage(id) {
  current = languages().includes(id) ? id : 'ru';
  document.documentElement.lang = current;
}

const raw = (key) => (DICTS[current][key] !== undefined ? DICTS[current][key] : ru[key]);
const fill = (text, params) => text.replace(/\{(\w+)\}/g, (_, k) => (params[k] === undefined ? '' : params[k]));

export const has = (key) => raw(key) !== undefined;
export const list = (key) => raw(key);
export function t(key, params = {}) {
  const text = raw(key);
  return text === undefined ? key : fill(text, params);
}

/** Число со словом: tn('cards', 3) → «3 карты». */
export function tn(key, n) {
  const forms = raw(key);
  const d = n % 10;
  const h = n % 100;
  const i = d === 1 && h !== 11 ? 0 : d >= 2 && d <= 4 && (h < 12 || h > 14) ? 1 : 2;
  return fill(forms[Math.min(i, forms.length - 1)], { n });
}

export const rankLabel = (rank) => (has('rank.' + rank) ? t('rank.' + rank) : rank);
export const cardName = (card) => t('card.name', { rank: t('rankName.' + card.slice(1)), suit: t('suitOf.' + card[0]) });

/** Объяснение ошибки от правил или сервера простыми словами. */
export function explain({ code, params = {} }) {
  const p = { ...params };
  if (code === 'closed.count' && p.min !== p.max) return t('err.closed.range', p);
  if (p.card) p.card = cardName(p.card);
  if (p.suit) p.suit = t('suit.' + p.suit);
  if (p.need || p.max) p.cards = tn('cardsAcc', p.need || p.max);
  return t(has('err.' + code) ? 'err.' + code : 'err.server.error', p);
}
