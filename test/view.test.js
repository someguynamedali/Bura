import test from 'node:test';
import assert from 'node:assert/strict';
import { eventsFor, viewFor } from '../src/core/view.js';
import { unseenCards } from '../src/bots/bot.js';
import { MODES, playOut } from './helpers.js';

const CARD = /"([SHCD](?:10|[6-9JQKA]))"/g;
const cardsIn = (x) => new Set([...JSON.stringify(x).matchAll(CARD)].map((m) => m[1]));

/** Карты, которые место seat вправе знать: своя рука, открыто сыгранное, свои закрытые, козырь внизу. */
function allowed(state, seat, publicCards) {
  const ok = new Set([...state.hands[seat], ...publicCards]);
  for (const t of [...state.history, ...(state.trick ? [state.trick] : [])]) {
    for (const p of t.plays) if (p.kind !== 'closed' || p.seat === seat) p.cards.forEach((c) => ok.add(c));
  }
  return ok;
}

test('игроку и боту не уходят чужие карты, порядок колоды и закрытые отдачи', () => {
  for (const firstSource of ['separate', 'stock']) {
    for (const m of MODES) {
      for (let seed = 0; seed < 25; seed++) {
        const pub = new Set();
        playOut({
          ...m, seed, config: { firstSource },
          onStep: ({ state, events }) => {
            for (const e of events) {
              if (e.type === 'ftCard' || (e.type === 'trump' && e.card)) pub.add(e.card);
            }
            if (state.phase === 'finished') return;
            for (let seat = 0; seat < m.n; seat++) {
              const ok = allowed(state, seat, pub);
              const sent = cardsIn({ view: viewFor(state, seat), events: eventsFor(state, events, seat) });
              for (const c of sent) assert.ok(ok.has(c), `место ${seat} узнало ${c}`);
            }
          },
        });
      }
    }
  }
});

test('закрытые карты открываются в момент, заданный параметром revealClosed', () => {
  const hidden = (view) => view.history.some((t) => t.plays.some((p) => p.cards.includes(null)));
  for (const [revealClosed, during, after] of [['gameEnd', true, false], ['trickEnd', false, false], ['never', true, true]]) {
    let sawHidden = false;
    const end = playOut({
      n: 3, seed: 8, config: { revealClosed },
      onStep: ({ state }) => { if (state.phase !== 'finished' && hidden(viewFor(state, 0))) sawHidden = true; },
    });
    assert.equal(sawHidden, during, revealClosed);
    assert.equal(hidden(viewFor(end, 0)), after, revealClosed);
  }
});

test('до конца партии очки за столом не выдают стоимость закрытых карт', () => {
  playOut({
    n: 2, seed: 3,
    onStep: ({ state }) => {
      if (state.phase === 'finished') return;
      const a = viewFor(state, 0).taken;
      const open = state.history.flatMap((t) => t.plays.filter((p) => p.kind !== 'closed').flatMap((p) => p.cards));
      const pts = open.reduce((s, c) => s + ({ A: 11, 10: 10, K: 4, Q: 3, J: 2 }[c.slice(1)] || 0), 0);
      assert.equal(a[0].openPoints + a[1].openPoints, pts);
    },
  });
});

test('бот считает неизвестными ровно чужие руки, колоду и закрытые отдачи', () => {
  playOut({
    n: 3, seed: 6,
    onStep: ({ state }) => {
      if (state.phase === 'finished' || !state.trump) return;
      const unseen = unseenCards(viewFor(state, 1));
      const foreign = [...state.hands[0], ...state.hands[2]];
      for (const c of foreign) assert.ok(unseen.includes(c), c);
      for (const c of state.hands[1]) assert.ok(!unseen.includes(c));
    },
  });
});
