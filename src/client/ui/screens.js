// Экраны вне стола: меню, настройка партии, комната, правила, настройки, итог.
import { POINTS, RANKS } from '../../core/cards.js';
import { RULE_PARAMS, defaultConfig } from '../../core/config.js';
import { BOT_LEVELS } from '../../bots/bot.js';
import { explain, languageName, languages, list, rankLabel, t, tn } from '../i18n/index.js';
import { account, inAppBrowser, signInUrl } from '../account.js';
import { COLORS, NAME_MAX, SPEEDS, saveSettings, settings } from '../settings.js';
import { staticCard } from './cards.js';
import { choice, dialog, fillEl, h, icon } from './dom.js';
import { rug } from './ornament.js';

export const MODES = ['2', '3', '4', '2x2'];
const modeOptions = () => MODES.map((m) => ({ value: m, label: t('mode.' + m) }));

function page(title, onback, ...body) {
  return h('main.page', {},
    h('header', {}, h('button.round', { 'aria-label': t('back'), onclick: onback }, icon('i-back')), h('h1', {}, title)),
    h('div.body', {}, body));
}

const plus = (n) => (n > 0 ? '+' : n < 0 ? '−' : '') + tn('coins', Math.abs(n));

const home = (...body) => h('main.home', {},
  h('div.art', {}, rug(), h('div.fan', {}, ['HK', 'S10', 'DA', 'CQ'].map((c) => staticCard(c)))),
  h('div.menu', {}, h('h1', {}, t('app.title')), body));

/** Пока сервер не ответил, кто мы. retry есть, только если он не ответил совсем. */
export const waitScreen = (retry) => home(
  h('p', { role: 'status' }, t(retry ? 'auth.noServer' : 'auth.loading')),
  retry && h('button.btn.main', { id: 'retry', onclick: retry }, t('auth.retry')));

export function signInScreen({ room, problem }) {
  const note = h('p.note', { role: 'status' });
  const url = location.origin + '/' + (room ? '?room=' + room : '');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      note.textContent = t('lobby.copied');
    } catch (e) {
      note.textContent = t('lobby.shareFail', { url });
    }
  };
  return home(
    problem && h('p.error', { role: 'alert' }, t(problem === 'cancelled' ? 'auth.cancelled' : 'auth.failed')),
    inAppBrowser() && [h('p.notice', {}, t('auth.inApp')), h('button.btn.second', { id: 'copy-link', onclick: copy }, t('auth.copy')), note],
    h('a.btn.main', { id: 'google', href: signInUrl(room) }, t('auth.google')),
    h('p', {}, t('auth.why')),
    h('p.links', {}, h('a', { href: '/privacy.html' }, t('auth.privacy')), h('a', { href: '/terms.html' }, t('auth.terms'))));
}

function purse(bonus) {
  const { user } = account;
  const take = h('button.btn.second', {
    id: 'bonus',
    onclick: async () => {
      take.disabled = true;
      if (!await bonus()) {
        take.disabled = false;
        take.textContent = t('bonus.fail');
      }
    },
  }, t('bonus.take'));
  return [h('p.purse', { id: 'purse' }, h('span', {}, user.name), h('b', {}, tn('coins', user.coins))), user.bonus && take];
}

export function menuScreen({ saved, room, go, bonus }) {
  const item = (id, cls, onclick, label = t('menu.' + id)) => h('button.btn', { id: 'menu-' + id, class: cls, onclick }, label);
  return home(
      account.user ? purse(bonus) : h('p', {}, t('app.tagline')),
      saved && item('continue', 'main', () => go('continue')),
      room && item('return', 'main', () => go('return'), t('menu.returnRoom', { code: room.code })),
      item('bots', saved || room ? 'second' : 'main', () => go('bots')),
      item('friends', 'second', () => go('friends')),
      h('div.pair', {}, item('rules', 'ghost', () => go('rules')), item('settings', 'ghost', () => go('settings'))));
}

export function botsScreen({ back, start }) {
  const hint = h('p.note');
  const names = list('bot.names').map((placeholder, i) => h('input', {
    id: 'bot-name-' + (i + 1),
    type: 'text',
    maxLength: NAME_MAX,
    value: settings.botNames[i],
    placeholder,
    autocomplete: 'off',
    'aria-label': t('bots.name', { n: i + 1 }),
    oninput: (e) => saveSettings({ botNames: settings.botNames.map((old, k) => (k === i ? e.target.value : old)) }),
  }));
  const show = () => {
    hint.textContent = t('mode.hint.' + settings.botMode);
    const bots = settings.botMode === '2x2' ? 3 : Number(settings.botMode) - 1;
    names.forEach((el, i) => { el.hidden = i >= bots; });
  };
  show();
  return page(t('bots.title'), back,
    choice({ name: 'mode', label: t('bots.players'), options: modeOptions(), value: settings.botMode, onpick: (v) => { saveSettings({ botMode: v }); show(); } }),
    hint,
    choice({ name: 'level', label: t('bots.level'), options: BOT_LEVELS.slice().reverse().map((l) => ({ value: l, label: t('bots.level.' + l) })), value: settings.botLevel, onpick: (v) => saveSettings({ botLevel: v }) }),
    h('fieldset.choice', {}, h('legend', {}, t('bots.names')), h('div.names', {}, names)),
    h('button.btn.main', { id: 'bots-start', onclick: start }, t('bots.start')),
    !account.on && h('p.note', {}, t('bots.offline')));
}

export function friendsScreen({ back, code, enter, standalone }) {
  if (standalone) return page(t('friends.title'), back, h('p', {}, t('friends.standalone')));
  const error = h('p.error', { role: 'alert' });
  const name = h('input', { id: 'name', type: 'text', maxLength: 14, value: settings.name || (account.user ? account.user.name : ''), autocomplete: 'nickname', oninput: () => saveSettings({ name: name.value }) });
  const codeEl = h('input.code', { id: 'code', type: 'text', inputMode: 'numeric', maxLength: 7, value: code || '', autocomplete: 'off', placeholder: '000000' });
  const buttons = [];
  const busy = (on) => {
    buttons.forEach((b) => { b.disabled = on; });
    error.textContent = on ? t('friends.connecting') : '';
    error.classList.toggle('calm', on);
  };
  const run = (hello) => {
    if (!name.value.trim()) {
      fail({ code: 'name.empty' });
      name.focus();
      return;
    }
    busy(true);
    saveSettings({ name: name.value });
    enter({ ...hello, name: name.value });
  };
  const fail = (e) => {
    busy(false);
    error.textContent = e.text || explain(e);
  };
  const join = h('button.btn.main', { type: 'submit', id: 'join' }, t('friends.joinBtn'));
  const create = h('button.btn', { type: 'button', id: 'create', class: code ? 'second' : 'main', onclick: () => run({ t: 'create', mode: settings.roomMode, config: settings.rules }) }, t('friends.createBtn'));
  buttons.push(join, create);
  const joinForm = h('form.block', {
    onsubmit: (e) => {
      e.preventDefault();
      const digits = codeEl.value.replace(/\D/g, '');
      if (digits.length !== 6) fail({ code: 'code.format' });
      else run({ t: 'join', code: digits });
    },
  }, h('h2', {}, t('friends.join')), h('label', { htmlFor: 'code' }, t('friends.code')), h('div.row', {}, codeEl, join));
  const createForm = h('div.block', {}, h('h2', {}, t('friends.create')),
    choice({ name: 'room-mode', label: t('bots.players'), options: modeOptions(), value: settings.roomMode, onpick: (v) => saveSettings({ roomMode: v }) }), create);
  const el = page(t('friends.title'), back,
    h('div.block', {}, h('label', { htmlFor: 'name' }, t('friends.name')), name),
    error, code ? [joinForm, createForm] : [createForm, joinForm]);
  el.fail = fail;
  return el;
}

const noticeText = (n) => (n ? t('notice.' + n.code, { name: n.name }) : '');

/** Комната. Возвращает элемент с методом update(room). */
export function lobbyScreen({ send, leave, share }) {
  const body = h('div.body');
  const el = h('main.page', {}, h('header', {}, h('button.round', { 'aria-label': t('lobby.leave'), onclick: leave }, icon('i-back')), h('h1', {}, t('lobby.title'))), body);
  let picked = null;
  const shareNote = h('p.note', { role: 'status' });
  const error = h('p.error', { role: 'alert' });
  el.fail = (e) => { error.textContent = explain(e); };

  el.update = (room) => {
    error.textContent = '';
    const { seats, host, you } = room;
    const missing = seats.filter((s) => !s).length;
    const allOn = seats.every((s) => s && s.online);
    const team = room.mode === '2x2';
    const { stake } = room;
    const me = seats[you];
    const hostName = (seats.find((s) => s && s.host) || {}).name;
    const waiting = stake ? seats.filter((s) => s && !s.host && !s.ready).map((s) => s.name) : [];
    const poor = stake > 0 && room.coins < stake;
    const seat = (s, i) => h('li', { class: `${s ? '' : 'free'}${picked === i ? ' picked' : ''}` },
      h(host ? 'button' : 'div', {
        class: 'place',
        id: 'seat-' + i,
        onclick: host && (() => {
          if (picked === null) picked = i;
          else {
            if (picked !== i) send({ t: 'swap', a: picked, b: i });
            picked = null;
          }
          el.update(room);
        }),
      },
      h('b', {}, s ? s.name : t('lobby.empty')),
      s && h('span', {}, [i === you && t('lobby.you'), s.host && t('lobby.host'), !s.online && t('lobby.offline'), stake > 0 && !s.host && s.ready && t('stake.ok')].filter(Boolean).join(', '))),
      host && s && i !== you && h('button.round.small', { 'aria-label': t('lobby.kick', { name: s.name }), onclick: () => send({ t: 'kick', seat: i }) }, icon('i-close')));
    const places = team
      ? h('div.teams', {}, [0, 1].map((k) => h('section', {}, h('h3', {}, t('lobby.team', { n: k + 1 })), h('ul.seats', {}, seat(seats[k], k), seat(seats[k + 2], k + 2)))))
      : h('ul.seats', {}, seats.map(seat));
    fillEl(body,
      room.notice && h('p.notice', { role: 'status' }, noticeText(room.notice)),
      h('div.codebox', {}, h('span', {}, t('lobby.code')), h('strong', {}, room.code.slice(0, 3) + ' ' + room.code.slice(3)),
        h('button.btn.second', { id: 'share', onclick: async () => { shareNote.textContent = await share(room.code); } }, t('lobby.share')), shareNote),
      host && choice({ name: 'lobby-mode', label: t('bots.players'), options: modeOptions(), value: room.mode, onpick: (mode) => send({ t: 'mode', mode }) }),
      places,
      host && team && h('p.note', {}, t('lobby.swapHint')),
      room.stakes.length > 0 && h('div.block', {},
        host
          ? choice({ name: 'stake', label: t('stake.label'), options: room.stakes.map((n) => ({ value: n, label: n || t('stake.none') })), value: stake, onpick: (n) => send({ t: 'stake', stake: n }) })
          : h('p', { id: 'stake-now' }, h('b', {}, stake ? t('stake.now', { coins: tn('coins', stake) }) : t('stake.free'))),
        h('p.note', { id: 'balance' }, t('stake.balance', { coins: tn('coins', room.coins) })),
        poor && h('p.note', {}, t('stake.poor')),
        !host && stake > 0 && !me.ready && h('button.btn.main', { id: 'agree', disabled: poor, onclick: () => send({ t: 'ready', stake }) }, t('stake.agree', { coins: tn('coins', stake) }))),
      error,
      room.starting ? h('p.ready', { role: 'status' }, t('stake.starting')) : host
        ? h('button.btn.main', { id: 'room-start', disabled: missing > 0 || !allOn || waiting.length > 0 || poor, onclick: () => send({ t: 'start' }) },
          missing ? t('lobby.waitPlayers', { n: missing }) : !allOn ? t('lobby.waitOnline')
            : waiting.length ? t('stake.wait', { names: waiting.join(', ') }) : t('lobby.start'))
        : h('p.note', {}, missing ? t('lobby.waitPlayers', { n: missing }) : t(stake && me.ready ? 'stake.agreed' : 'lobby.waitHost', { name: hostName })),
      h('details', {}, h('summary', {}, t('lobby.rules')), rulesTable(room.config)));
  };
  return el;
}

const optionText = (p, value) => (p.id === 'trumpEvery' ? tn('tricks', value) : t(`rule.${p.id}.${value}`));
const relevant = (p, config) => p.id !== 'trumpEvery' || config.trumpRule !== 'fixed';

function rulesTable(config) {
  return h('dl.temp', {}, RULE_PARAMS.filter((p) => relevant(p, config)).map((p) =>
    h('div', {}, h('dt', {}, t('rule.' + p.id)), h('dd', {}, optionText(p, config[p.id])))));
}

export function rulesContent(config) {
  return h('div.rules', {},
    h('h2', {}, t('rules.fixed')),
    h('ul', {}, [1, 2, 3, 4, 5, 6, 7].map((i) => h('li', {}, t('rules.fixed.' + i)))),
    h('h2', {}, t('rules.points')),
    h('div.values', {}, RANKS.slice().reverse().map((r) => h('div', {}, h('b', {}, rankLabel(r)), h('span', {}, POINTS[r])))),
    h('p.note', {}, t('rules.pointsNote')),
    h('h2', {}, t('rules.score')),
    h('p', {}, t('rules.scoreNote')),
    account.on && [h('h2', {}, t('rules.coins')), h('ul', {}, [1, 2, 3, 4].map((i) => h('li', {}, t('rules.coins.' + i))))],
    h('h2', {}, t('rules.temp')),
    h('p', {}, t('rules.tempNote')),
    rulesTable(config),
    h('ul', {}, h('li', {}, t('rules.tempExtra1')), h('li', {}, t('rules.tempExtra2'))));
}

export const rulesScreen = ({ back }) => page(t('rules.title'), back, rulesContent(settings.rules));

export function viewSettings(onchange = () => {}) {
  const pick = (key) => (v) => {
    saveSettings({ [key]: v });
    onchange(key);
  };
  return [
    choice({ name: 'speed', label: t('settings.speed'), options: SPEEDS.map((s) => ({ value: s, label: t('settings.speed.' + s) })), value: settings.speed, onpick: pick('speed') }),
    choice({ name: 'colors', label: t('settings.colors'), options: COLORS.map((c) => ({ value: c, label: t('settings.colors.' + c) })), value: settings.colors, onpick: pick('colors') }),
    languages().length > 1 && choice({ name: 'lang', label: t('settings.lang'), options: languages().map((l) => ({ value: l, label: languageName(l) })), value: settings.lang, onpick: pick('lang') }),
  ];
}

export function settingsScreen({ back, reload, signOut }) {
  const body = h('div');
  const draw = () => fillEl(body,
    h('h2', {}, t('settings.view')),
    viewSettings((key) => { if (key === 'lang') reload(); }),
    h('h2', {}, t('settings.rules')),
    h('p.note', {}, t('settings.rulesNote')),
    RULE_PARAMS.filter((p) => p.options.length > 1 && relevant(p, settings.rules)).map((p) =>
      choice({
        name: 'rule-' + p.id,
        cls: p.id === 'trumpEvery' ? '' : 'list',
        label: t('rule.' + p.id),
        options: p.options.slice().sort((a, b) => (typeof a === 'number' ? a - b : 0)).map((o) => ({ value: o, label: optionText(p, o) })),
        value: settings.rules[p.id],
        onpick: (v) => {
          saveSettings({ rules: { ...settings.rules, [p.id]: v } });
          if (p.id === 'trumpRule') draw();
        },
      })),
    h('button.btn.second', { onclick: () => { saveSettings({ rules: defaultConfig() }); draw(); } }, t('settings.reset')),
    account.user && [h('h2', {}, t('auth.account')), h('p', {}, account.user.name), h('button.btn.second', { id: 'sign-out', onclick: signOut }, t('auth.out'))]);
  draw();
  return page(t('settings.title'), back, body);
}

const joinNames = (names) => (names.length === 2 ? t('end.and', { a: names[0], b: names[1] }) : names[0]);

/** Одна взятка: кто что положил. */
export function trickRow(trick, name, you) {
  return h('div.trickrow', {}, trick.plays.map((p) =>
    h('div', { class: trick.winner === p.seat ? 'won' : '' },
      h('span', {}, name(p.seat), ' ', h('small', {}, t(`kind.${p.kind}${p.kind === 'beat' && p.seat === you ? '.you' : ''}`).toLowerCase())),
      h('div.mini', { class: p.kind }, p.cards.map((c) => staticCard(c))))));
}

/** Сколько монет принесла партия. Приходит с сервера отдельно, поэтому рисуется отдельно. */
export const payoutLine = (payout, you) => (payout ? plus(payout[you]) : '');

/** Итог партии поверх стола. actions — кнопки. */
export function resultPanel({ view, name, wins, actions, payout }) {
  const { result, you, team } = view;
  const mine = result.winners.includes(you);
  const title = !result.winners.length
    ? t('end.draw')
    : mine ? t(team ? 'end.winTeam' : 'end.win') : t(team ? 'end.loseTeam' : 'end.lose', { name: joinNames(result.winners.map(name)) });
  const order = result.sides.map((s, i) => ({ ...s, i })).sort((a, b) => b.points - a.points);
  return h('section.result', { role: 'dialog', 'aria-label': title, tabIndex: -1, class: mine ? 'won' : '' },
    h('h2', {}, title),
    h('div.won-coins', { id: 'payout' }, payoutLine(payout, you)),
    h('div.scores', {}, order.map((s) =>
      h('div', { class: result.winnerSide === s.i ? 'top' : '' },
        h('div.line', {}, h('b', {}, joinNames(s.seats.map(name))), h('span', {}, tn('points', s.points))),
        h('div.bar', {}, h('i', { style: `width:${(s.points / 1.2).toFixed(1)}%` })),
        h('small', {}, team
          ? s.seats.map((x) => `${name(x)}: ${result.points[x]}`).join(', ')
          : tn('tricksCount', view.taken[s.seats[0]].tricks),
        wins && wins[s.seats[0]] ? '. ' + t('end.wins', { n: wins[s.seats[0]] }) : '')))),
    h('div.acts', {}, actions),
    h('details', {}, h('summary', {}, t('end.log')), view.history.map((trick) => trickRow(trick, name, you))),
    h('p.note', {}, t('end.temp')));
}

export { dialog };
