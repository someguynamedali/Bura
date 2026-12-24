// Партия с ботами на самом устройстве. Движок тот же, что на сервере; боты и экран
// получают только view своего места.

import { applyAction } from '../../core/engine.js';
import { createMatch, recordResult, startGame } from '../../core/match.js';
import { cryptoRng } from '../../core/rng.js';
import { eventsFor, viewFor } from '../../core/view.js';
import { chooseAction } from '../../bots/bot.js';
import { local } from '../storage.js';
import { pace } from '../settings.js';

const YOU = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class OfflineGame {
  /** emit({ view, events }) возвращает Promise, который ждёт конца анимации. */
  constructor({ mode, level, config, emit, saved = null }) {
    this.rng = cryptoRng();
    this.emit = emit;
    this.stopped = false;
    if (saved) {
      Object.assign(this, { mode: saved.mode, level: saved.level, match: saved.match, state: saved.state });
    } else {
      Object.assign(this, { mode, level, match: createMatch({ team: mode === '2x2', config }), state: null });
    }
    const n = mode === '2x2' || this.mode === '2x2' ? 4 : Number(this.mode);
    this.ids = Array.from({ length: n }, (_, i) => (i === YOU ? 'you' : 'bot' + i));
  }

  get tally() {
    return this.ids.map((id) => this.match.tally[id] || 0);
  }

  async start() {
    const { state, events } = startGame(this.match, this.ids, this.rng, YOU);
    this.state = state;
    await this.publish(events);
  }

  resume() {
    return this.publish([]);
  }

  /** Ход человека. Возвращает ошибку правил или null. */
  act(action) {
    const res = applyAction(this.state, YOU, action, this.rng);
    if (res.error) return res.error;
    this.state = res.state;
    this.publish(res.events);
    return null;
  }

  stop() {
    this.stopped = true;
  }

  async publish(events) {
    const over = this.state.phase === 'finished';
    if (over && events.length) recordResult(this.match, this.ids, this.state);
    local.set('game', over ? null : { mode: this.mode, level: this.level, match: this.match, state: this.state });
    await this.emit({ view: viewFor(this.state, YOU), events: eventsFor(this.state, events, YOU) });
    if (this.stopped || over || this.state.turn === YOU) return;
    await sleep((450 + this.rng(450)) * Math.max(pace(), 0.35));
    if (this.stopped) return;
    const seat = this.state.turn;
    const action = chooseAction(viewFor(this.state, seat), { level: this.level, rng: this.rng });
    const res = applyAction(this.state, seat, action, this.rng);
    if (res.error) throw new Error('Бот ошибся: ' + res.error.code);
    this.state = res.state;
    await this.publish(res.events);
  }
}

export const savedGame = () => {
  const s = local.get('game');
  return s && s.state && s.match && s.state.phase !== 'finished' ? s : null;
};
export const dropSavedGame = () => local.set('game', null);
