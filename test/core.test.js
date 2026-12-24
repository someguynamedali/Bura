import test from 'node:test';
import assert from 'node:assert/strict';
import { RANKS, SUITS, TOTAL_POINTS, createDeck, pointsOf, strength, sumPoints, suitOf } from '../src/core/cards.js';
import { RULE_PARAMS, defaultConfig, normalizeConfig } from '../src/core/config.js';
import { cardBeats, checkBeat, checkClosed, checkLead, legalBeats } from '../src/core/beat.js';
import { applyAction, auditCards, createGame } from '../src/core/engine.js';
import { computeResult } from '../src/core/scoring.js';
import { seededRng } from '../src/core/rng.js';
import { MODES, playOut, rig } from './helpers.js';

const cfg = (over = {}) => ({ ...defaultConfig(), ...over });
const rng = () => seededRng(3);
const codeOf = (res) => (res && res.error ? res.error.code : res && res.code);

test('колода: 36 уникальных карт, 120 очков, верное старшинство', () => {
  const deck = createDeck();
  assert.equal(deck.length, 36);
  assert.equal(new Set(deck).size, 36);
  assert.equal(sumPoints(deck), TOTAL_POINTS);
  assert.equal(TOTAL_POINTS, 120);
  assert.deepEqual(RANKS, ['6', '7', '8', '9', 'J', 'Q', 'K', '10', 'A']);
  assert.ok(strength('S10') > strength('SK') && strength('SA') > strength('S10'));
  assert.deepEqual(RANKS.map((r) => pointsOf('H' + r)), [0, 0, 0, 0, 2, 3, 4, 10, 11]);
});

test('раздача: по 4 карты, по одной за круг', () => {
  for (const m of MODES) {
    const { state, events } = createGame({ ...m, starter: { seat: 0, reason: 'test' } }, rng());
    assert.ok(state.hands.every((h) => h.length === 4));
    assert.equal(state.stock.length, 36 - 4 * m.n);
    const seats = events.filter((e) => e.type === 'deal').map((e) => e.seat);
    assert.deepEqual(seats, Array.from({ length: 4 * m.n }, (_, i) => i % m.n));
  }
});

test('заход: несколько карт разрешены только одной масти', () => {
  const hand = ['S6', 'S9', 'SA', 'H7'];
  assert.equal(checkLead(hand, ['S6']), null);
  assert.equal(checkLead(hand, ['S6', 'S9', 'SA']), null);
  assert.equal(codeOf(checkLead(hand, ['S6', 'H7'])), 'lead.mixedSuits');
  assert.equal(codeOf(checkLead(hand, [])), 'cards.none');
  assert.equal(codeOf(checkLead(hand, ['D6'])), 'cards.notYours');
  assert.equal(codeOf(checkLead(hand, ['S6', 'S6'])), 'cards.duplicate');
});

test('старшинство при битье: масть, козырь', () => {
  assert.ok(cardBeats('S10', 'SK', 'H'));
  assert.ok(!cardBeats('SK', 'S10', 'H'));
  assert.ok(cardBeats('H6', 'SA', 'H'));
  assert.ok(!cardBeats('SA', 'H6', 'H'));
  assert.ok(!cardBeats('DA', 'S6', 'H'));
});

test('временное правило битья: каждая карта отдельно; параметр oneSuit независим', () => {
  const trick = { leadCards: ['S7', 'SK'], bestCards: ['S7', 'SK'] };
  const hand = ['S8', 'S10', 'H6', 'D9'];
  assert.equal(checkBeat(cfg(), trick, 'H', hand, ['S8', 'S10']), null);
  assert.equal(checkBeat(cfg(), trick, 'H', hand, ['S8', 'H6']), null);
  assert.deepEqual(checkBeat(cfg(), trick, 'H', hand, ['S8', 'D9']), { code: 'beat.notBeaten', params: { card: 'SK' } });
  assert.equal(codeOf(checkBeat(cfg(), trick, 'H', hand, ['S10'])), 'beat.count');
  assert.equal(codeOf(checkBeat(cfg({ beatRule: 'oneSuit' }), trick, 'H', hand, ['S8', 'H6'])), 'beat.oneSuit');
  assert.equal(checkBeat(cfg({ beatRule: 'oneSuit' }), trick, 'H', hand, ['S8', 'S10']), null);
});

test('перебивать нужно текущую старшую комбинацию, а не первый заход', () => {
  const trick = { leadCards: ['S7'], bestCards: ['SK'] };
  assert.equal(codeOf(checkBeat(cfg(), trick, 'H', ['S9', 'SA', 'D6', 'D7'], ['S9'])), 'beat.notBeaten');
  assert.equal(checkBeat(cfg(), trick, 'H', ['S9', 'SA', 'D6', 'D7'], ['SA']), null);
});

test('закрытая отдача: количество и обязательность — независимые параметры', () => {
  const trick = { leadCards: ['S7', 'S8'], bestCards: ['S7', 'S8'] };
  const hand = ['S9', 'S10', 'D6', 'C6'];
  assert.equal(checkClosed(cfg(), trick, 'H', hand, ['D6', 'C6']), null);
  assert.equal(codeOf(checkClosed(cfg(), trick, 'H', hand, ['D6'])), 'closed.count');
  assert.equal(checkClosed(cfg({ closedCount: 'upTo' }), trick, 'H', hand, ['D6']), null);
  assert.equal(codeOf(checkClosed(cfg({ obligation: 'mustBeat' }), trick, 'H', hand, ['D6', 'C6'])), 'beat.must');
  assert.equal(codeOf(checkClosed(cfg({ obligation: 'mustFollow' }), trick, 'H', hand, ['D6', 'S9'])), 'follow.must');
  assert.equal(checkClosed(cfg({ obligation: 'mustFollow' }), trick, 'H', hand, ['S10', 'S9']), null);
});

test('закрытая отдача после битья не делает отдавшего победителем', () => {
  const state = rig({
    hands: [['S7', 'D6', 'D7', 'D8'], ['S9', 'C6', 'C7', 'C8'], ['SA', 'C9', 'CJ', 'CQ']],
    stock: [], phase: 'lead', turn: 0, leader: 0, trump: { suit: 'H', card: null },
  }, { n: 3 });
  const a = applyAction(state, 0, { type: 'lead', cards: ['S7'] }, rng());
  const b = applyAction(a.state, 1, { type: 'beat', cards: ['S9'] }, rng());
  const c = applyAction(b.state, 2, { type: 'closed', cards: ['SA'] }, rng());
  assert.equal(c.state.history[0].winner, 1);
  assert.deepEqual(c.state.piles[1].slice().sort(), ['S7', 'S9', 'SA']);
  assert.equal(c.state.turn, 1);
});

test('ходить не в свою очередь и чужими картами нельзя', () => {
  const state = rig({ hands: [['S7'], ['S9']], stock: [], phase: 'lead', turn: 0, trump: { suit: 'H', card: null } });
  assert.equal(codeOf(applyAction(state, 1, { type: 'lead', cards: ['S9'] }, rng())), 'turn.notYours');
  assert.equal(codeOf(applyAction(state, 0, { type: 'lead', cards: ['S9'] }, rng())), 'cards.notYours');
  assert.equal(codeOf(applyAction(state, 0, { type: 'closed', cards: ['S7'] }, rng())), 'action.wrong');
  assert.equal(codeOf(applyAction(state, 0, null, rng())), 'action.wrong');
});

test('добор: с победителя, по часовой стрелке, по одной карте за круг', () => {
  // Все сыграли по 3 карты: три круга добора, а не три карты подряд одному.
  const state = rig({
    hands: [['S6', 'S7', 'S8', 'D6'], ['S9', 'SJ', 'SQ', 'D7'], ['C6', 'C7', 'C8', 'D8']],
    phase: 'lead', turn: 0, leader: 0, trump: { suit: 'H', card: null },
    stock: ['H6', 'H7', 'H8', 'H9', 'HJ', 'HQ', 'HK', 'H10', 'HA', 'DA', 'DK', 'DQ'],
  }, { n: 3, config: { trumpRule: 'fixed' } });
  const a = applyAction(state, 0, { type: 'lead', cards: ['S6', 'S7', 'S8'] }, rng());
  const b = applyAction(a.state, 1, { type: 'beat', cards: ['S9', 'SJ', 'SQ'] }, rng());
  const c = applyAction(b.state, 2, { type: 'closed', cards: ['C6', 'C7', 'C8'] }, rng());
  const draws = c.events.filter((e) => e.type === 'draw');
  assert.deepEqual(draws.map((e) => e.seat), [1, 2, 0, 1, 2, 0, 1, 2, 0]);
  assert.deepEqual(draws.map((e) => e.card), ['H6', 'H7', 'H8', 'H9', 'HJ', 'HQ', 'HK', 'H10', 'HA']);
  assert.ok(c.state.hands.every((h) => h.length === 4));
});

test('добор: полная рука пропускается, колода может кончиться посреди круга', () => {
  const state = rig({
    hands: [['S7', 'S8', 'D6', 'D7'], ['C6', 'C7', 'C8', 'C9'], ['H6', 'H7', 'D8', 'D9']],
    phase: 'lead', turn: 0, leader: 0, trump: { suit: 'H', card: 'DA' }, stock: ['DJ', 'DQ', 'DK', 'DA'],
  }, { n: 3, config: { closedCount: 'upTo', trumpRule: 'fixed' } });
  let r = applyAction(state, 0, { type: 'lead', cards: ['S7', 'S8'] }, rng());
  r = applyAction(r.state, 1, { type: 'closed', cards: ['C6'] }, rng());
  r = applyAction(r.state, 2, { type: 'beat', cards: ['H6', 'H7'] }, rng());
  const draws = r.events.filter((e) => e.type === 'draw');
  assert.deepEqual(draws.map((e) => e.seat), [2, 0, 1, 2]); // второй круг: у игрока 2 — последняя карта
  assert.deepEqual(r.state.hands.map((h) => h.length), [3, 4, 4]);
  assert.equal(draws[3].open, true); // нижняя открытая карта видна всем
  assert.equal(r.state.trump.card, null);
  assert.equal(r.state.trump.suit, 'H');
});

test('карты не теряются и не дублируются во всех режимах до конца колоды', () => {
  for (const m of MODES) {
    for (let seed = 0; seed < 60; seed++) {
      const end = playOut({
        ...m, seed,
        onStep: ({ state }) => assert.deepEqual(auditCards(state), { count: 36, unique: 36, points: 120 }),
      });
      assert.equal(end.stock.length, 0);
      assert.ok(end.hands.every((h) => h.length === 0));
      assert.equal(end.result.points.reduce((a, b) => a + b, 0), 120);
    }
  }
});

test('каждое сочетание параметров правил доигрывается до конца без потерь', () => {
  const combos = RULE_PARAMS.reduce(
    (acc, p) => acc.flatMap((c) => p.options.map((o) => ({ ...c, [p.id]: o }))), [{}]);
  const pick = seededRng(11);
  for (let i = 0; i < 700; i++) {
    const m = MODES[i % 4];
    const config = combos[pick(combos.length)];
    playOut({
      ...m, config, seed: i, level: 'easy',
      onStep: ({ state }) => assert.deepEqual(auditCards(state), { count: 36, unique: 36, points: 120 }),
    });
  }
});

test('командные очки складываются: партнёры напротив друг друга', () => {
  const base = { n: 4, team: true, config: defaultConfig() };
  const r = computeResult({ ...base, piles: [['SA'], ['HA', 'DK'], ['S10', 'CJ'], ['D6']] });
  assert.deepEqual(r.points, [11, 15, 12, 0]);
  assert.deepEqual(r.sides, [{ seats: [0, 2], points: 23 }, { seats: [1, 3], points: 15 }]);
  assert.deepEqual(r.winners, [0, 2]);
  for (let seed = 0; seed < 30; seed++) {
    const { result } = playOut({ n: 4, team: true, seed });
    assert.equal(result.sides[0].points, result.points[0] + result.points[2]);
    assert.equal(result.sides[1].points, result.points[1] + result.points[3]);
    assert.equal(result.sides[0].points + result.sides[1].points, 120);
  }
});

test('итог: больше очков — победа, равенство наверху — ничья, правила 31 очка нет', () => {
  const base = { n: 2, team: false, config: defaultConfig() };
  assert.deepEqual(computeResult({ ...base, piles: [['SA'], ['HA']] }).winners, []);
  assert.deepEqual(computeResult({ ...base, piles: [['SA'], ['H10']] }).winners, [0]);
  let sawOver31 = false;
  playOut({
    n: 2, seed: 5,
    onStep: ({ state }) => {
      if (state.phase !== 'finished' && state.piles.some((p) => sumPoints(p) >= 31)) sawOver31 = true;
    },
  });
  assert.ok(sawOver31, 'партия продолжается и после 31 очка');
});

test('козырь: смена по временному правилу, состав колоды прежний', () => {
  for (const rule of ['openNew', 'cycle', 'fixed']) {
    let changes = 0;
    playOut({
      n: 2, seed: 4, config: { trumpRule: rule, trumpEvery: 2 },
      onStep: ({ prev, state, events }) => {
        for (const e of events.filter((x) => x.type === 'trump' && x.prev)) {
          changes++;
          assert.equal(state.history.length % 2, 0);
          assert.ok(events.findIndex((x) => x === e) > events.findIndex((x) => x.type === 'trickEnd'));
          assert.equal(e.prev, prev.trump.suit);
        }
        if (rule === 'openNew' && state.trump && state.trump.card) {
          assert.equal(state.stock[state.stock.length - 1], state.trump.card);
          assert.equal(suitOf(state.trump.card), state.trump.suit);
        }
      },
    });
    assert.equal(changes > 0, rule !== 'fixed');
  }
});

test('настройки из чужих данных очищаются', () => {
  assert.deepEqual(normalizeConfig({ beatRule: '__proto__', trumpEvery: '4', evil: 1 }), { ...defaultConfig(), trumpEvery: 4 });
  assert.deepEqual(normalizeConfig(null), defaultConfig());
});

test('подсказка возможных способов побить', () => {
  const trick = { leadCards: ['S7'], bestCards: ['S7'] };
  assert.deepEqual(legalBeats(cfg(), trick, 'H', ['S6', 'S8', 'H6', 'D6']), [['S8'], ['H6']]);
});
