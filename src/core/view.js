// Что разрешено видеть конкретному игроку. Единственный выход данных партии наружу:
// им пользуются сервер, боты и интерфейс офлайн-игры.

import { sumPoints } from './cards.js';
import { trumpChangesIn } from './engine.js';

/** Открыты ли закрытые карты завершённых взяток (параметр revealClosed). */
function closedVisible(state) {
  const rule = state.config.revealClosed;
  return rule === 'trickEnd' || (rule === 'gameEnd' && state.phase === 'finished');
}

function maskPlay(play, seat, visible) {
  if (play.kind !== 'closed' || visible || play.seat === seat) return play;
  return { ...play, cards: play.cards.map(() => null) };
}

const maskTrick = (trick, seat, visible) => ({ ...trick, plays: trick.plays.map((p) => maskPlay(p, seat, visible)) });

export function viewFor(state, seat) {
  const visible = closedVisible(state);
  const finished = state.phase === 'finished';
  const taken = Array.from({ length: state.n }, () => ({ tricks: 0, cards: 0, openPoints: 0, closed: 0 }));
  for (const t of state.history) {
    const own = taken[t.winner];
    own.tricks++;
    for (const p of t.plays) {
      own.cards += p.cards.length;
      if (p.kind === 'closed' && !visible && !finished) own.closed += p.cards.length;
      else own.openPoints += sumPoints(p.cards);
    }
  }
  return {
    rev: state.rev,
    you: seat,
    n: state.n,
    team: state.team,
    config: state.config,
    phase: state.phase,
    turn: state.turn,
    leader: state.leader,
    starter: state.starter,
    hand: state.hands[seat].slice(),
    counts: state.hands.map((h) => h.length),
    stock: state.stock.length,
    trump: state.trump ? { ...state.trump, changesIn: trumpChangesIn(state) } : null,
    trick: state.trick ? maskTrick(state.trick, seat, false) : null,
    history: state.history.map((t) => maskTrick(t, seat, visible)),
    taken, // openPoints — только то, что видел весь стол; closed — сколько карт взято закрытыми
    firstTurn: state.firstTurn,
    result: state.result,
  };
}

/** События для анимации без чужих скрытых карт. */
export function eventsFor(state, events, seat) {
  const visible = closedVisible(state);
  const showAtTrickEnd = state.config.revealClosed === 'trickEnd';
  return events.map((e) => {
    if (e.type === 'deal' && e.seat !== seat) return { ...e, card: null };
    if (e.type === 'draw' && e.seat !== seat && !e.open) return { ...e, card: null };
    if (e.type === 'play' && e.kind === 'closed' && e.seat !== seat) return { ...e, cards: e.cards.map(() => null) };
    if (e.type === 'trickEnd') return { ...e, trick: maskTrick(e.trick, seat, visible || showAtTrickEnd) };
    return e;
  });
}
