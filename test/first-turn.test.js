import test from 'node:test';
import assert from 'node:assert/strict';
import { colorOf, strength } from '../src/core/cards.js';
import { applyAction, auditCards, createGame } from '../src/core/engine.js';
import { createMatch, pickStarter, recordResult, startGame } from '../src/core/match.js';
import { seededRng } from '../src/core/rng.js';

const start = (opts, seed = 1) => createGame(opts, seededRng(seed));

test('двое: начинает игрок, чей цвет выпал', () => {
  for (let seed = 0; seed < 40; seed++) {
    const { state } = start({ n: 2 }, seed);
    assert.equal(state.phase, 'firstTurn');
    assert.equal(state.turn, 0);
    const color = seed % 2 ? 'red' : 'black';
    const { state: next, events } = applyAction(state, 0, { type: 'color', color }, seededRng(seed));
    const { card } = events.find((e) => e.type === 'ftCard');
    assert.equal(next.starter, colorOf(card) === color ? 0 : 1);
    assert.equal(next.phase, 'lead');
    assert.equal(next.turn, next.starter);
  }
});

test('2×2: цвет выбирается для всей команды', () => {
  const { state } = start({ n: 4, team: true });
  const { state: next, events } = applyAction(state, 0, { type: 'color', color: 'red' }, seededRng(2));
  assert.deepEqual(next.firstTurn.colors, ['red', 'black', 'red', 'black']);
  const { card } = events.find((e) => e.type === 'ftCard');
  assert.equal(next.starter % 2, colorOf(card) === 'red' ? 0 : 1);
});

test('трое: начинает тот, у кого карта старше; при равенстве открывают заново только равные', () => {
  let ties = 0;
  for (let seed = 0; seed < 200; seed++) {
    const { state } = start({ n: 3 }, seed);
    const { rounds } = state.firstTurn;
    const last = rounds[rounds.length - 1];
    const top = last.reduce((a, b) => (strength(b.card) > strength(a.card) ? b : a));
    assert.equal(state.starter, top.seat);
    if (rounds.length > 1) {
      ties++;
      assert.ok(rounds[1].length <= rounds[0].length);
      const best = Math.max(...rounds[0].map((r) => strength(r.card)));
      assert.deepEqual(rounds[1].map((r) => r.seat), rounds[0].filter((r) => strength(r.card) === best).map((r) => r.seat));
    }
  }
  assert.ok(ties > 0);
});

test('источник «из колоды» не теряет карты', () => {
  for (const m of [{ n: 2 }, { n: 3 }, { n: 4 }]) {
    for (let seed = 0; seed < 30; seed++) {
      const { state } = start({ ...m, config: { firstSource: 'stock', colorChooser: 'auto' } }, seed);
      assert.deepEqual(auditCards(state), { count: 36, unique: 36, points: 120 });
      for (const r of state.firstTurn.rounds.flat()) assert.ok(state.stock.includes(r.card));
    }
  }
});

const finished = (winners, starter) => ({ result: { winners }, starter });

test('после победы команды следующую партию начинает она, партнёры — по очереди', () => {
  const ids = ['a', 'b', 'c', 'd'];
  const match = createMatch({ team: true });
  startGame(match, ids, seededRng(1));
  recordResult(match, ids, finished([1, 3], 0));
  assert.deepEqual(pickStarter(match, ids, seededRng(1)), { seat: 1, reason: 'prevWinner' });
  startGame(match, ids, seededRng(1));
  recordResult(match, ids, finished([1, 3], 1));
  assert.equal(pickStarter(match, ids, seededRng(1)).seat, 3);
  assert.deepEqual(match.tally, { b: 2, d: 2 });
  // Команда пересела на другие места, но состав прежний.
  assert.equal(pickStarter(match, ['b', 'a', 'd', 'c'], seededRng(1)).seat, 2);
});

test('состав изменился или ничья — первый ход определяется заново', () => {
  const ids = ['a', 'b', 'c'];
  const match = createMatch({});
  startGame(match, ids, seededRng(1));
  recordResult(match, ids, finished([2], 0));
  assert.equal(pickStarter(match, ids, seededRng(1)).seat, 2);
  assert.equal(pickStarter(match, ['c', 'a', 'b'], seededRng(1)).seat, 0);
  assert.equal(pickStarter(match, ['a', 'b', 'x'], seededRng(1)), null);
  assert.equal(pickStarter(match, ['a', 'b'], seededRng(1)), null);
  const { state } = startGame(match, ['a', 'b'], seededRng(1));
  assert.equal(state.phase, 'firstTurn');
  assert.deepEqual(match.tally, {});
  recordResult(match, ['a', 'b'], finished([], 0));
  assert.equal(pickStarter(match, ['a', 'b'], seededRng(1)), null);
  // Перемешанные команды — это уже другой состав.
  const t = createMatch({ team: true });
  startGame(t, ['a', 'b', 'c', 'd'], seededRng(1));
  recordResult(t, ['a', 'b', 'c', 'd'], finished([0, 2], 0));
  assert.equal(pickStarter(t, ['a', 'c', 'b', 'd'], seededRng(1)), null);
});
