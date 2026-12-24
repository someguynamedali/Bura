import { normalizeConfig } from '../core/config.js';
import { list, setLanguage } from './i18n/index.js';
import { local } from './storage.js';

const pick = (value, options) => (options.includes(value) ? value : options[0]);

export const SPEEDS = ['normal', 'fast', 'off'];
export const COLORS = ['2', '4'];
export const NAME_MAX = 14;
export const settings = {};

export function loadSettings() {
  const raw = local.get('settings') || {};
  const calm = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  settings.speed = raw.speed ? pick(raw.speed, SPEEDS) : calm ? 'off' : 'normal';
  settings.colors = pick(raw.colors, COLORS);
  settings.lang = raw.lang || 'ru';
  settings.rules = normalizeConfig(raw.rules);
  settings.name = typeof raw.name === 'string' ? raw.name : '';
  settings.botMode = raw.botMode || '2';
  settings.botLevel = raw.botLevel || 'normal';
  settings.roomMode = raw.roomMode || '2';
  settings.botNames = [0, 1, 2].map((i) => {
    const name = Array.isArray(raw.botNames) ? raw.botNames[i] : '';
    return typeof name === 'string' ? name.slice(0, NAME_MAX) : '';
  });
  apply();
}

function apply() {
  setLanguage(settings.lang);
  document.documentElement.dataset.colors = settings.colors;
  document.documentElement.dataset.speed = settings.speed;
}

export function saveSettings(patch) {
  Object.assign(settings, patch);
  local.set('settings', settings);
  apply();
}

/** Имена ботов: свои, а где поле пустое — обычные. */
export const botNames = () => list('bot.names').map((name, i) => settings.botNames[i].trim() || name);

/** Множитель длительности анимаций. */
export const pace = () => ({ normal: 1, fast: 0.5, off: 0 })[settings.speed];
