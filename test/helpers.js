import { applyAction, createGame } from '../src/core/engine.js';
import { chooseAction } from '../src/bots/bot.js';
import { viewFor } from '../src/core/view.js';
import { seededRng } from '../src/core/rng.js';

export const MODES = [
  { n: 2, team: false },
  { n: 3, team: false },
  { n: 4, team: false },
  { n: 4, team: true },
];

/** Доигрывает партию ботами; onStep вызывается после каждого шага. */
export function playOut({ n, team, config, seed = 1, level = 'normal', onStep = () => {}, ...rest }) {
  const rng = seededRng(seed);
  let { state, events } = createGame({ n, team, config, ...rest }, rng);
  onStep({ state, events });
  let guard = 0;
  while (state.phase !== 'finished') {
    if (++guard > 400) throw new Error('Партия не заканчивается');
    const seat = state.turn;
    const lv = typeof level === 'function' ? level(seat) : level;
    const action = chooseAction(viewFor(state, seat), { rng, level: lv });
    const res = applyAction(state, seat, action, rng);
    if (res.error) throw new Error(`Бот сделал недопустимый ход: ${JSON.stringify({ action, error: res.error })}`);
    onStep({ prev: state, state: res.state, events: res.events, seat, action });
    state = res.state;
  }
  return state;
}

/** Состояние с заданными руками для проверки отдельных правил. */
export function rig(patch, opts = { n: 2 }) {
  const { state } = createGame({ starter: { seat: 0, reason: 'test' }, ...opts }, seededRng(7));
  return Object.assign(state, patch);
}
