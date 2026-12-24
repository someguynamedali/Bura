// Игровой стол: показывает view, по очереди проигрывает события и собирает ход игрока.
// Правил не содержит — спрашивает их у core/beat.js, поэтому подсказки всегда совпадают
// с проверкой движка. Анимируются только transform и opacity.

import { checkBeat, checkClosed, checkLead, closedRange, legalBeats, legalClosed } from '../../core/beat.js';
import { colorOf, strength, suitOf } from '../../core/cards.js';
import { trickInfo } from '../../core/engine.js';
import { cardName, explain, t, tn } from '../i18n/index.js';
import { pace } from '../settings.js';
import { createCard, flip, staticCard } from './cards.js';
import { fillEl, h, icon, suitIcon } from './dom.js';
import { SIDES, computeLayout } from './layout.js';

const SUIT_ORDER = ['S', 'H', 'C', 'D'];
const bySuit = (a, b) => SUIT_ORDER.indexOf(suitOf(a.card)) - SUIT_ORDER.indexOf(suitOf(b.card)) || strength(a.card) - strength(b.card);

export class Table {
  /** on: { action(action) → ошибка|null, menu(), lastTrick(), finish(view) } */
  constructor(on) {
    this.on = on;
    this.view = null;
    this.seats = [];
    this.selected = [];
    this.locked = true;
    this.dead = false;
    this.queue = Promise.resolve();
    this.build();
    this.clear();
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(this.el);
    this.onkey = (e) => this.key(e);
    document.addEventListener('keydown', this.onkey);
  }

  build() {
    this.trumpEl = h('div.trump', { 'aria-live': 'polite' });
    this.stage = h('div.stage', { onclick: (e) => this.tap(e) });
    this.sayEl = h('div.say', { role: 'status', 'aria-live': 'polite' });
    this.actionsEl = h('div.actions');
    this.ftEl = h('div.ft', { hidden: true });
    this.bannerEl = h('div.banner', { hidden: true, role: 'status' });
    this.netEl = h('div.net', { hidden: true, role: 'status' });
    this.deckEl = h('div.deck', {}, createCard(null, 'still'), createCard(null, 'still'));
    this.countEl = h('div.count');
    this.frame = h('div.frame', {},
      h('div.hud', {},
        h('button.round', { 'aria-label': t('table.menu'), onclick: () => this.on.menu() }, icon('i-menu')),
        this.trumpEl,
        h('button.round', { 'aria-label': t('table.lastTrick'), title: t('table.lastTrick'), onclick: () => this.on.lastTrick() }, icon('i-last'))),
      this.stage, this.sayEl, this.actionsEl, this.ftEl, this.bannerEl);
    this.el = h('div.table', {}, h('div.rug'), this.frame, this.netEl);
  }

  destroy() {
    this.dead = true;
    this.observer.disconnect();
    document.removeEventListener('keydown', this.onkey);
    clearTimeout(this.hintTimer);
    this.el.remove();
  }

  // ——— Время ———

  wait(ms) {
    if (this.dead || document.hidden || ms <= 0) return Promise.resolve();
    return new Promise((r) => setTimeout(r, ms));
  }
  /** Движение: пропадает при выключенных анимациях. */
  move(ms) {
    return this.wait(ms * pace());
  }
  /** Время, чтобы успеть прочитать: сокращается, но не исчезает. */
  read(ms) {
    return this.wait(ms * Math.max(pace(), 0.6));
  }

  // ——— Обновления ———

  /** Ставит обновление в очередь. Promise завершается, когда всё показано. */
  update({ view, events }) {
    this.queue = this.queue.then(() => this.run(view, events)).catch((e) => {
      console.error(e);
      if (!this.dead) this.rebuild(view);
    });
    return this.queue;
  }

  async run(view, events) {
    if (this.dead) return;
    this.lock();
    this.you = view.you;
    if (this.n !== view.n) {
      this.n = view.n;
      this.clear();
      this.resize();
    }
    const step = this.view && view.rev === this.view.rev + 1;
    const fresh = events.length && events[0].type === 'deal';
    if (document.hidden || !events.length || !(step || fresh)) {
      this.rebuild(view);
      return;
    }
    if (fresh) this.clear();
    this.next = view;
    for (const e of events) {
      if (this.dead) return;
      await this.play(e, view);
    }
    if (this.dead) return;
    this.view = view;
    const same = view.counts.every((c, s) => c === this.hands[s].length) && this.count === view.stock;
    if (same) this.sync();
    else this.rebuild(view);
  }

  clear() {
    for (const el of this.stage.querySelectorAll('.card.live, .seat, .tag')) el.remove();
    this.hands = Array.from({ length: this.n || 0 }, () => []);
    this.zones = Array.from({ length: this.n || 0 }, () => null);
    this.panels = this.hands.map((_, s) => {
      const p = { name: h('span.name'), info: h('span.info') };
      p.el = h('div.seat', {}, p.name, p.info);
      p.tag = h('div.tag', { hidden: true });
      this.stage.append(p.el, p.tag);
      return p;
    });
    this.trumpCard = null;
    this.count = 36;
    this.selected = [];
    this.stage.append(this.deckEl, this.countEl);
    this.hideFt();
    this.bannerEl.hidden = true;
  }

  /** Мгновенно рисует состояние без анимации: вход, возврат после обрыва, рассинхрон. */
  rebuild(view) {
    this.view = view;
    this.clear();
    this.count = view.stock;
    view.counts.forEach((n, seat) => {
      for (let i = 0; i < n; i++) this.hands[seat].push(this.newCard(seat === view.you ? view.hand[i] : null));
    });
    if (view.trump && view.trump.card) this.trumpCard = this.newCard(view.trump.card);
    if (view.trick) {
      for (const p of view.trick.plays) {
        this.zones[p.seat] = { kind: p.kind, els: p.cards.map((c) => this.newCard(p.kind === 'closed' ? null : c)) };
      }
    }
    this.still(() => this.arrange());
    this.sync();
  }

  // ——— Раскладка ———

  resize() {
    const W = Math.min(this.el.clientWidth, 1180);
    const H = Math.min(this.el.clientHeight, W < this.el.clientHeight ? 1180 : 880);
    if (!W || !H || !this.n) return;
    this.frame.style.width = W + 'px';
    this.frame.style.height = H + 'px';
    const L = computeLayout(W, H, this.n);
    this.L = L;
    this.el.dataset.mode = L.mode;
    this.el.style.setProperty('--cw', L.cw + 'px');
    for (const [el, box] of [[this.sayEl, L.say], [this.actionsEl, L.actions]]) {
      el.style.transform = `translate(${box.x}px, ${box.y}px)`;
      el.style.width = box.w + 'px';
      if (box.h) el.style.height = box.h + 'px';
    }
    this.actionsEl.classList.toggle('stack', !L.actions.row);
    this.still(() => this.arrange());
  }

  still(fn) {
    this.stage.classList.add('still');
    fn();
    void this.stage.offsetWidth;
    this.stage.classList.remove('still');
  }

  side(seat) {
    return SIDES[this.n][(seat - this.you + this.n) % this.n];
  }

  place(el, x, y, s = 1, rot = 0, z = 1) {
    const { cw, ch } = this.L;
    el.style.transform = `translate(${(x - cw / 2).toFixed(1)}px, ${(y - ch / 2).toFixed(1)}px) rotate(${rot}deg) scale(${s.toFixed(3)})`;
    el.style.zIndex = z;
  }

  /** Карта на столе. el.card — что это за карта, el.face — что сейчас показано. */
  newCard(card = null) {
    const el = createCard(card, 'live');
    el.card = card;
    if (this.L) this.place(el, this.L.deck.x, this.L.deck.y, this.L.deck.s, 0, 5);
    this.stage.append(el);
    return el;
  }

  arrange() {
    const { L } = this;
    if (!L) return;
    this.hands.forEach((els, seat) => {
      const side = this.side(seat);
      const p = L.panels[side];
      const panel = this.panels[seat];
      panel.el.dataset.side = side;
      panel.el.classList.toggle('flat', !!p.flat);
      panel.el.style.width = p.w ? p.w + 'px' : '';
      panel.el.style.transform = `translate(${p.x}px, ${p.y}px) translate(-50%, -50%)`;
      if (seat === this.you) {
        els.sort(bySuit);
        els.forEach((el, i) => {
          const up = this.selected.includes(el.card) ? 16 : 0;
          this.place(el, L.hand.x + (i - (els.length - 1) / 2) * L.hand.step, L.hand.y - up, 1, 0, 20 + i);
        });
      } else {
        const s = 42 / L.ch;
        const x = p.flat ? p.x - (p.w || 168) / 2 + 36 : p.x;
        const y = p.flat ? p.y : p.y - 18;
        els.forEach((el, i) => this.place(el, x + (i - (els.length - 1) / 2) * 11, y, s, 0, 3 + i));
      }
      this.arrangeZone(seat, L.zones[side]);
    });
    const { deck } = L;
    this.deckEl.style.transform = `translate(${deck.x - L.cw / 2}px, ${deck.y - L.ch / 2}px) scale(${deck.s})`;
    this.countEl.style.transform = `translate(${deck.x}px, ${deck.y}px) translate(-50%, -50%)`;
    if (this.trumpCard) this.place(this.trumpCard, deck.x + L.cw * deck.s * 0.62, deck.y, deck.s, 90, 1);
    this.showDeck();
  }

  arrangeZone(seat, zone) {
    const { tag } = this.panels[seat];
    const play = this.zones[seat];
    tag.hidden = !play;
    if (!play) return;
    const { L } = this;
    const n = play.els.length;
    const step = n > 1 ? Math.min(L.tw * 0.66, (zone.w - L.tw) / (n - 1)) : 0;
    play.els.forEach((el, i) => this.place(el, zone.x + (i - (n - 1) / 2) * step, zone.y, L.tw / L.cw, 0, 8 + i));
    const best = this.best === seat && this.zones.filter(Boolean).length > 1;
    const kind = best ? 'best' : play.kind;
    tag.textContent = t(`kind.${kind}${seat === this.you && (best || kind === 'beat') ? '.you' : ''}`);
    tag.className = `tag ${play.kind}${best ? ' best' : ''}`;
    tag.style.transform = `translate(${zone.x}px, ${zone.y + (L.tw * 1.42) / 2}px) translate(-50%, -45%)`;
  }

  showDeck() {
    const backs = this.count - (this.trumpCard ? 1 : 0);
    this.deckEl.hidden = backs < 1;
    this.deckEl.classList.toggle('thin', backs < 2);
    this.countEl.textContent = this.count ? this.count : t('table.deckEmpty');
    this.countEl.classList.toggle('empty', !this.count);
    this.countEl.setAttribute('aria-label', this.count ? tn('cards', this.count) : t('table.deckEmpty'));
  }

  // ——— Имена и счёт ———

  /** list[seat] = { name, online } */
  setSeats(list) {
    this.seats = list;
    if (this.view) this.showSeats(this.view);
  }

  name(seat) {
    return seat === this.you ? t('table.you') : (this.seats[seat] || {}).name || '';
  }

  showSeats(view, turn = view.turn) {
    const score = (seats) => {
      const open = seats.reduce((s, x) => s + view.taken[x].openPoints, 0);
      const closed = seats.some((x) => view.taken[x].closed > 0);
      return [h('b', {}, open + (closed ? '+' : '')), ' ' + tn('points', open).split(' ').pop()];
    };
    this.panels.forEach((p, seat) => {
      const ally = view.team && seat !== this.you && seat % 2 === this.you % 2;
      const info = this.seats[seat] || {};
      p.name.textContent = this.name(seat);
      if (view.team && seat === this.you) {
        p.name.textContent = '';
        const foes = [0, 1, 2, 3].filter((s) => s % 2 !== this.you % 2);
        const ours = [0, 1, 2, 3].filter((s) => s % 2 === this.you % 2);
        fillEl(p.info, h('span.line', {}, t('table.we') + ' ', score(ours)[0]), h('span.line', {}, t('table.they') + ' ', score(foes)[0]));
      } else if (info.online === false) {
        p.info.textContent = t('lobby.offline');
      } else if (ally) {
        p.info.textContent = t('table.partner');
      } else if (view.team) {
        p.info.textContent = '';
      } else {
        fillEl(p.info, score([seat]));
      }
      p.el.classList.toggle('turn', turn === seat);
      p.el.classList.toggle('ally', !!ally);
      p.el.classList.toggle('off', info.online === false);
    });
  }

  showTrump(view, changed = false) {
    const { trump, config } = view;
    this.trumpEl.hidden = !trump;
    if (!trump) return;
    const note = config.trumpRule === 'fixed'
      ? t('table.trumpFixed')
      : trump.changesIn ? t('table.trumpIn', { tricks: tn('tricks', trump.changesIn) }) : t('table.trumpStays');
    fillEl(this.trumpEl, h('span.disc', {}, suitIcon(trump.suit)),
      h('span.txt', {}, h('b', {}, `${t('table.trump')}: ${t('suit.' + trump.suit)}`), h('small', {}, note)));
    if (changed) {
      this.trumpEl.classList.remove('pulse');
      void this.trumpEl.offsetWidth;
      this.trumpEl.classList.add('pulse');
    }
  }

  // ——— События ———

  async play(e, view) {
    const run = this['on_' + e.type];
    if (run) await run.call(this, e, view);
  }

  async on_deal(e, view) {
    if (this.count === 36) {
      this.trumpEl.hidden = true;
      this.showSeats({ ...view, taken: view.taken.map(() => ({ openPoints: 0, closed: 0 })) }, null);
      this.still(() => this.arrange());
      this.say('');
    }
    await this.toHand(e, 75);
  }

  async on_draw(e) {
    await this.toHand(e, 170);
  }

  async toHand(e, ms) {
    this.count--;
    const el = e.open && this.trumpCard ? this.trumpCard : this.newCard(null);
    if (e.open) this.trumpCard = null;
    void el.offsetWidth;
    this.hands[e.seat].push(el);
    el.card = e.seat === this.you ? e.card : null;
    flip(el, el.card, 220 * pace());
    this.arrange();
    await this.move(ms);
  }

  async on_ftStart(e) {
    await this.move(300);
    this.openFt(e.method, e.chooser);
    if (e.method === 'high') await this.read(500);
  }

  async on_ftColors(e, view) {
    if (this.ftEl.hidden) this.openFt('color', null);
    this.showColors(e.colors, view.team);
    await this.read(700);
  }

  async on_ftCard(e) {
    this.ftCards.append(h('figure', { class: 'pop' }, staticCard(e.card),
      h('figcaption', {}, e.seat === null ? t(colorOf(e.card) === 'red' ? 'ft.red' : 'ft.black') : this.name(e.seat))));
    await this.read(e.seat === null ? 600 : 450);
  }

  async on_ftTie(e) {
    this.ftText.textContent = t('ft.tie', { names: e.seats.map((s) => this.name(s)).join(', ') });
    await this.read(1300);
    this.ftCards.textContent = '';
  }

  async on_ftDone(e, view) {
    const me = e.seat === this.you;
    const name = this.name(e.seat);
    if (e.reason === 'prevWinner') {
      this.openFt('prev', null);
      this.ftText.textContent = view.team
        ? me ? t('ft.startYou') : t('ft.prevTeam', { name })
        : me ? t('ft.prevYou') : t('ft.prev', { name });
    } else {
      this.ftText.textContent = me ? t('ft.startYou') : t('ft.start', { name });
    }
    this.ftText.classList.add('done');
    this.ftChoice.textContent = '';
    await this.read(1600);
    this.hideFt();
  }

  async on_trump(e, view) {
    const first = e.prev === null;
    const same = e.prev === e.suit;
    if (this.trumpCard && this.trumpCard.card !== e.card) {
      const old = this.trumpCard; // прежняя открытая карта уходит внутрь колоды
      this.trumpCard = null;
      flip(old, null, 200 * pace());
      this.place(old, this.L.deck.x, this.L.deck.y, this.L.deck.s, 0, 0);
      setTimeout(() => old.remove(), 400);
    }
    if (e.card && !this.trumpCard) {
      const el = this.newCard(null);
      void el.offsetWidth;
      this.trumpCard = el;
      el.card = e.card;
      flip(el, e.card, 240 * pace());
      this.arrange();
      await this.move(260);
    }
    this.showTrump(view, !same);
    for (const el of this.hands[this.you]) el.classList.toggle('istrump', suitOf(el.card) === e.suit);
    fillEl(this.bannerEl,
      h('span', {}, t(first ? 'table.trumpFirst' : same ? 'table.trumpSame' : 'table.trumpNew')),
      h('span.suits', {},
        !first && !same && [h('span.disc.old', {}, suitIcon(e.prev)), icon('i-arrow')],
        h('span.disc', {}, suitIcon(e.suit))),
      h('b', {}, t('suit.' + e.suit)));
    this.bannerEl.hidden = false;
    await this.read(same ? 900 : first ? 1000 : 1700);
    this.bannerEl.hidden = true;
  }

  async on_play(e) {
    const hand = this.hands[e.seat];
    const own = e.seat === this.you;
    const els = own ? e.cards.map((c) => hand.find((el) => el.card === c)) : hand.slice(-e.cards.length);
    if (els.some((el) => !el)) throw new Error('Экран разошёлся с партией');
    this.hands[e.seat] = hand.filter((el) => !els.includes(el));
    this.selected = [];
    els.forEach((el, i) => {
      this.idle(el);
      flip(el, e.kind === 'closed' ? null : e.cards[i], 200 * pace());
    });
    this.zones[e.seat] = { kind: e.kind, els };
    this.best = e.best;
    this.arrange();
    await this.move(300);
    if (!own) await this.read(220);
  }

  async on_trickEnd(e, view) {
    const { winner, trick } = e;
    this.best = winner;
    this.arrange();
    this.say(winner === this.you ? t('say.trickYou') : t('say.trick', { name: this.name(winner) }));
    this.panels.forEach((p, s) => p.el.classList.toggle('turn', s === winner));
    await this.read(850);
    const closed = trick.plays.filter((p) => p.kind === 'closed');
    if (closed.length && (view.config.revealClosed === 'trickEnd' || (view.phase === 'finished' && view.config.revealClosed !== 'never'))) {
      closed.forEach((p) => this.zones[p.seat].els.forEach((el, i) => flip(el, p.cards[i], 220 * pace())));
      await this.read(1300);
    }
    const to = this.L.panels[this.side(winner)];
    const gone = this.zones.filter(Boolean).flatMap((z) => z.els);
    this.zones = this.zones.map(() => null);
    this.arrange();
    gone.forEach((el) => {
      el.classList.add('gone');
      this.place(el, to.x, to.y, 0.25, 0, 9);
    });
    this.showSeats(view, winner);
    await this.move(360);
    gone.forEach((el) => el.remove());
  }

  // ——— Определение первого хода ———

  openFt(method, chooser) {
    this.ftText = h('p');
    this.ftCards = h('div.ftcards');
    this.ftChoice = h('div.ftchoice');
    fillEl(this.ftEl, h('h2', {}, t('ft.title')), this.ftText, this.ftCards, this.ftChoice);
    if (method === 'high') this.ftText.textContent = t('ft.high');
    else if (method === 'color' && chooser !== null) {
      this.ftText.textContent = chooser === this.you ? t('ft.choose') : t('ft.waiting', { name: this.name(chooser) });
    }
    this.ftEl.hidden = false;
  }

  hideFt() {
    this.ftEl.hidden = true;
  }

  showColors(colors, team) {
    const groups = team
      ? [[this.you, (this.you + 2) % 4], [(this.you + 1) % 4, (this.you + 3) % 4]]
      : colors.map((_, s) => [s]);
    this.ftText.textContent = '';
    fillEl(this.ftChoice, groups.map((g) =>
      h('span.pick', { class: colors[g[0]] }, `${g.map((s) => this.name(s)).join(', ')}: ${t(colors[g[0]] === 'red' ? 'ft.red' : 'ft.black').toLowerCase()}`)));
  }

  askColor(view) {
    if (this.ftEl.hidden) this.openFt('color', view.firstTurn.chooser);
    if (view.turn !== this.you) return;
    this.ftText.textContent = t(view.team ? 'ft.chooseTeam' : 'ft.choose');
    const btn = (color, suits) =>
      h('button.colorbtn', { class: color, onclick: () => this.submit({ type: 'color', color }) },
        suits.map((s) => suitIcon(s)), h('span', {}, t('ft.' + color)));
    fillEl(this.ftChoice, btn('red', ['H', 'D']), btn('black', ['S', 'C']));
  }

  // ——— Ход игрока ———

  lock() {
    this.locked = true;
    this.stage.classList.remove('mine');
    this.actionsEl.textContent = '';
    this.say('');
  }

  idle(el) {
    el.classList.remove('sel', 'ok', 'dim');
    for (const a of ['role', 'tabindex', 'aria-pressed', 'aria-label', 'aria-disabled']) el.removeAttribute(a);
  }

  /** Состояние показано полностью: включает подсказки и кнопки. */
  sync() {
    const { view } = this;
    this.selected = [];
    this.showSeats(view);
    this.showTrump(view);
    if (view.phase === 'finished') {
      this.say('');
      this.on.finish(view);
      return;
    }
    if (view.trick) this.best = view.trick.plays[view.trick.best].seat;
    this.arrange();
    this.locked = false;
    if (view.phase === 'firstTurn') {
      this.askColor(view);
      return;
    }
    this.mine = view.turn === this.you;
    this.stage.classList.toggle('mine', this.mine);
    this.refresh();
    document.title = this.mine ? '● ' + t('say.lead').split('.')[0] : t('app.title');
  }

  trick() {
    return trickInfo(this.view.trick);
  }

  /** Подсветка карт, кнопки и подсказка по текущему выбору. */
  refresh() {
    const { view, selected, mine } = this;
    const { hand, config, phase } = view;
    const trump = view.trump.suit;
    let ok = () => false;
    let dim = () => false;
    if (mine && phase === 'lead') {
      ok = (c) => !selected.length || suitOf(c) === suitOf(selected[0]);
      dim = (c) => !ok(c);
    } else if (mine) {
      const trick = this.trick();
      const beats = legalBeats(config, trick, trump, hand);
      const all = config.obligation === 'free' ? null : [...beats, ...legalClosed(config, trick, trump, hand)];
      this.beats = beats;
      ok = (c) => beats.some((b) => b.includes(c) && selected.every((s) => b.includes(s)));
      dim = (c) => !!all && !all.some((b) => b.includes(c));
    }
    for (const el of this.hands[this.you]) {
      const c = el.card;
      const on = selected.includes(c);
      el.classList.toggle('sel', on);
      el.classList.toggle('ok', mine && ok(c));
      el.classList.toggle('dim', mine && dim(c));
      el.classList.toggle('istrump', suitOf(c) === trump);
      el.setAttribute('role', 'button');
      el.tabIndex = 0;
      el.setAttribute('aria-pressed', String(on));
      el.setAttribute('aria-label', cardName(c) + (suitOf(c) === trump ? ', ' + t('card.trump') : ''));
    }
    this.showActions();
    this.sayDefault();
  }

  showActions() {
    const { view, selected, mine } = this;
    if (!mine) {
      this.actionsEl.textContent = '';
      return;
    }
    const button = (type, error, cls) =>
      h('button.btn', {
        id: 'act-' + type,
        class: cls,
        'aria-disabled': error ? 'true' : 'false',
        onclick: () => (error ? this.hint(explain(error)) : this.submit({ type, cards: selected.slice() })),
      }, t('btn.' + type));
    if (view.phase === 'lead') {
      fillEl(this.actionsEl, button('lead', checkLead(view.hand, selected), 'main'));
      return;
    }
    const args = [view.config, this.trick(), view.trump.suit, view.hand, selected];
    fillEl(this.actionsEl, button('beat', checkBeat(...args), 'main'), button('closed', checkClosed(...args), 'second'));
  }

  sayDefault() {
    const { view, selected, mine } = this;
    if (!mine) {
      this.say(t('say.wait', { name: this.name(view.turn) }));
      return;
    }
    if (view.phase === 'lead') {
      this.say(selected.length ? t('say.selected', { cards: tn('cards', selected.length) }) : t('say.lead'));
      return;
    }
    const trick = this.trick();
    const { min, max } = closedRange(view.config, trick, view.hand);
    const cards = tn('cardsAcc', max);
    if (!this.beats.length) this.say(min === max ? t('say.cantBeat', { cards }) : t('say.cantBeatUpTo', { min, max }));
    else if (view.config.obligation === 'mustBeat') this.say(t('say.mustBeat'));
    else if (max === 1) this.say(t('say.respond1'));
    else this.say(t('say.respond', { cards }));
  }

  say(text) {
    clearTimeout(this.hintTimer);
    this.sayEl.classList.remove('warn');
    this.sayEl.textContent = text;
  }

  /** Короткое объяснение, почему так нельзя. Само исчезает. */
  hint(text) {
    this.say(text);
    void this.sayEl.offsetWidth;
    this.sayEl.classList.add('warn');
    this.hintTimer = setTimeout(() => {
      if (!this.locked) this.sayDefault();
    }, 4000);
  }

  tap(e) {
    const el = e.target.closest('.card.live');
    if (el) this.toggle(el);
  }

  toggle(el) {
    if (!this.hands[this.you] || !this.hands[this.you].includes(el) || !this.view || this.view.phase === 'firstTurn') return;
    if (this.locked) return;
    if (!this.mine) {
      this.hint(explain({ code: 'turn.notYours' }));
      return;
    }
    const { card } = el;
    let note = null;
    if (this.selected.includes(card)) {
      this.selected = this.selected.filter((c) => c !== card);
    } else if (this.view.phase === 'lead') {
      if (this.selected.length && suitOf(card) !== suitOf(this.selected[0])) {
        this.selected = [];
        note = t('say.newSuit');
      }
      this.selected.push(card);
    } else {
      const need = this.trick().leadCards.length;
      if (this.selected.length >= need) {
        this.selected.shift();
        if (need > 1) note = t('say.onlyN', { cards: tn('cardsAcc', need) });
      }
      this.selected.push(card);
    }
    this.refresh();
    this.arrange();
    if (note) this.hint(note);
  }

  submit(action) {
    if (this.locked) return;
    this.lock();
    const error = this.on.action({ rev: this.view.rev, action });
    if (error) this.reject(error);
    else if (action.type !== 'color' && this.on.remote) this.say(t('say.sending'));
  }

  /** Ход отклонён: возвращает управление и объясняет причину. */
  reject(error) {
    this.queue = this.queue.then(() => {
      if (this.dead || !this.view || this.view.phase === 'finished') return;
      this.locked = false;
      if (this.view.phase === 'firstTurn') {
        this.askColor(this.view);
        return;
      }
      this.stage.classList.toggle('mine', this.mine);
      this.refresh();
      this.hint(explain(error));
    });
  }

  key(e) {
    if (this.locked || e.ctrlKey || e.metaKey || e.altKey || document.querySelector('.veil')) return;
    const own = this.hands[this.you] || [];
    const i = Number(e.key) - 1;
    if (i >= 0 && i < own.length) this.toggle(own[i]);
    else if (e.key === 'Enter' || e.key === ' ') {
      if (e.target.closest && e.target.closest('button')) return;
      const el = e.target.closest && e.target.closest('.card.live');
      if (el && (e.key === ' ' || !this.selected.length)) {
        e.preventDefault();
        this.toggle(el);
      } else if (e.key === 'Enter') {
        const main = this.actionsEl.querySelector('.main');
        if (main) main.click();
      }
    }
  }

  /** Полоса о связи: текст и необязательная кнопка. */
  setNet(text, button) {
    this.netEl.hidden = !text;
    if (text) fillEl(this.netEl, h('span', {}, text), button);
  }
}

