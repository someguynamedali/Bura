// Запуск и переходы между экранами. Связывает стол с партией: офлайн или по сети.
import { account, loadAccount, signOut, takeBonus } from './account.js';
import { OfflineGame, dropSavedGame, savedGame } from './controllers/offline.js';
import { OnlineClient, forgetSession, savedSession, tabSession } from './controllers/online.js';
import { t, tn } from './i18n/index.js';
import { botNames, loadSettings, settings } from './settings.js';
import { dialog, fillEl, h } from './ui/dom.js';
import {
  botsScreen, friendsScreen, lobbyScreen, menuScreen, resultPanel, rulesContent, payoutLine, rulesScreen, settingsScreen, signInScreen,
  trickRow, viewSettings, waitScreen,
} from './ui/screens.js';
import { Table } from './ui/table.js';

/* global STANDALONE */
const root = document.getElementById('app');
let table = null;
let offline = null;
let online = null;
let result = null;
let openDialog = null;
let onBack = null; // что делает системная кнопка «Назад»

// ——— Навигация ———

function show(el, back) {
  if (table) table.destroy();
  table = null;
  closeOverlays();
  document.title = t('app.title');
  fillEl(root, el);
  window.scrollTo(0, 0);
  setBack(back);
}

function closeOverlays() {
  if (openDialog) openDialog.close();
  if (result) result.remove();
  result = null;
}

/** Системная кнопка «Назад» ведёт на экран выше, а не закрывает игру. */
function setBack(fn) {
  onBack = fn || null;
  try {
    if (fn && !(history.state && history.state.bura)) history.pushState({ bura: true }, '');
  } catch (e) {
    /* в некоторых просмотрщиках история недоступна */
  }
}
window.addEventListener('popstate', () => {
  if (openDialog) {
    openDialog.close();
    setBack(onBack);
  } else if (onBack) onBack();
});

function popup(title, content, options = {}) {
  if (openDialog) openDialog.close();
  const d = dialog(title, content, { ...options, onclose: () => { if (openDialog === d) openDialog = null; } });
  openDialog = d;
  return d;
}

/** Без входа не открывается ничего, даже игра с ботами. then — что показать вошедшему. */
async function gate(then, { room, problem } = {}) {
  if (STANDALONE) {
    then();
    return;
  }
  show(waitScreen(), null);
  try {
    await loadAccount();
  } catch (e) {
    show(waitScreen(() => gate(then, { room, problem })), null);
    return;
  }
  if (account.on && !account.user) show(signInScreen({ room, problem }), null);
  else then();
}

/** Баланс в меню мог устареть: партия рассчитывается на сервере. */
function refreshPurse() {
  if (!account.user) return;
  loadAccount().then(() => {
    const el = document.getElementById('purse');
    if (!account.user) gate(menu);
    else if (el) el.lastChild.textContent = tn('coins', account.user.coins);
  }).catch(() => {});
}

function menu(fresh = false) {
  if (offline) offline.stop();
  offline = null;
  show(menuScreen({
    saved: savedGame(),
    room: STANDALONE ? null : savedSession(),
    bonus: () => takeBonus().then(() => { menu(true); return true; }, () => false),
    go: (where) => ({
      continue: () => playOffline(savedGame()),
      return: () => enterRoom({ t: 'resume', token: savedSession().token }),
      bots: () => show(botsScreen({ back: menu, start: () => { dropSavedGame(); playOffline(null); } }), menu),
      friends: () => friends(),
      rules: () => show(rulesScreen({ back: menu }), menu),
      settings: () => show(settingsScreen({ back: menu, reload: () => location.reload(), signOut: () => signOut().then(() => { forgetSession(); gate(menu); }, () => gate(menu)) }), menu),
    })[where](),
  }), null);
  if (fresh !== true) refreshPurse();
}

// ——— Общее для стола ———

function mountTable(on, back) {
  closeOverlays();
  table = new Table(on);
  fillEl(root, table.el);
  table.resize();
  setBack(back);
  return table;
}

function lastTrick() {
  const { view } = table;
  if (!view) return;
  const trick = view.history[view.history.length - 1];
  const name = (s) => table.name(s);
  popup(t('table.lastTrick'), trick
    ? h('div', {}, trickRow(trick, name, view.you), h('p.note', {}, t('table.taker', { name: name(trick.winner) })))
    : h('p', {}, t('table.noTricks')), { closeLabel: t('close') });
}

function tableMenu(config, extra) {
  const box = h('div.menulist');
  const btn = (id, label, onclick, cls = 'second') => h('button.btn', { id, class: cls, onclick }, label);
  fillEl(box,
    btn('tm-resume', t('table.resume'), () => openDialog.close(), 'main'),
    btn('tm-rules', t('menu.rules'), () => popup(t('rules.title'), rulesContent(config), { closeLabel: t('close'), wide: true })),
    btn('tm-settings', t('menu.settings'), () => popup(t('settings.title'), h('div', {}, viewSettings((key) => { if (key === 'lang') location.reload(); })), { closeLabel: t('close') })),
    extra(btn));
  popup(t('table.menu'), box);
}

function showResult(view, wins, actions, payout) {
  if (result) result.remove();
  result = resultPanel({ view, name: (s) => table.name(s), wins, actions, payout });
  const veil = h('div.veil.soft', {}, result);
  const panel = result;
  result = { remove: () => veil.remove(), actions: panel.querySelector('.acts'), payout: panel.querySelector('.won-coins') };
  document.body.append(veil);
  panel.focus();
}

// ——— Боты ———

function playOffline(saved) {
  if (offline) offline.stop();
  const game = new OfflineGame({
    mode: settings.botMode,
    level: settings.botLevel,
    config: settings.rules,
    saved,
    emit: (update) => (table ? table.update(update) : Promise.resolve()),
  });
  offline = game;
  const names = [t('table.you'), ...botNames()];
  const openMenu = () => tableMenu(game.match.config, (btn) => btn('tm-leave', t('table.leave'), menu));
  mountTable({
    action: ({ action }) => game.act(action),
    menu: openMenu,
    lastTrick,
    finish: (view) => showResult(view, game.tally, [
      h('button.btn.main', { id: 'again', onclick: () => { closeOverlays(); game.start(); } }, t('end.again')),
      h('button.btn.second', { id: 'to-menu', onclick: menu }, t('end.menu')),
    ]),
  }, () => { openMenu(); setBack(onBack); });
  table.setSeats(game.ids.map((_, i) => ({ name: names[i], online: true })));
  if (saved) game.resume();
  else game.start();
}

// ——— Друзья ———

function friends(code) {
  const el = friendsScreen({ back: menu, code, standalone: STANDALONE, enter: enterRoom });
  show(el, menu);
  return el;
}

async function shareRoom(code) {
  const url = `${location.origin}/?room=${code}`;
  try {
    if (navigator.share) {
      await navigator.share({ title: t('app.title'), text: t('lobby.shareText', { code }), url });
      return '';
    }
    await navigator.clipboard.writeText(url);
    return t('lobby.copied');
  } catch (e) {
    return e.name === 'AbortError' ? '' : t('lobby.shareFail', { url });
  }
}

function enterRoom(hello) {
  const screen = root.firstChild;
  let room = null;
  let lobby = null;
  let over = false; // партия закончена, игрок ещё смотрит итог
  let up = true;
  const client = new OnlineClient({
    link(isUp) {
      up = isUp;
      showNet();
    },
    room(msg) {
      room = msg;
      if (account.user && msg.coins !== null) account.user.coins = msg.coins;
      if (room.phase === 'lobby') {
        // Чей-то выход после партии не отбирает у остальных итоговый экран.
        if (over && table) {
          if (result) fillEl(result.actions, resultButtons());
        } else openLobby();
        return;
      }
      lobby = null;
      if (!table) openTable();
      table.setSeats(room.seats);
      showNet();
      if (result && room.phase === 'result') {
        fillEl(result.actions, resultButtons());
        fillEl(result.payout, payoutLine(room.payout, room.you));
      }
    },
    game(msg) {
      if (!table) openTable();
      over = msg.view.phase === 'finished';
      if (!over && result) closeOverlays();
      table.update(msg);
    },
    error(e) {
      if (lobby) lobby.fail(e);
      else if (table) table.reject(e);
    },
    closed(reason, error) {
      online = null;
      if (reason === 'refused' || reason === 'unreachable') {
        const e = reason === 'refused' ? error : { text: t('err.net') };
        const target = screen && screen.fail && screen.isConnected ? screen : friends(hello.code);
        target.fail(e);
      } else if (reason === 'left') menu();
      else if (reason === 'signin') gate(menu, { room: hello.code });
      else friends().fail({ text: t('closed.' + reason) });
    },
  });
  online = client;
  client.open(hello);

  function leave() {
    client.leave();
    online = null;
    menu();
  }

  function openLobby() {
    over = false;
    if (!lobby) {
      lobby = lobbyScreen({ send: (m) => client.send(m), leave, share: shareRoom });
      show(lobby, leave);
    }
    lobby.update(room);
  }

  function openTable() {
    lobby = null;
    const openMenu = () => tableMenu(room.config, (btn) => [
      room.canEnd && room.phase === 'playing' && btn('tm-stop', t('table.stop'), () => { openDialog.close(); client.send({ t: 'end' }); }),
      h('p.note', {}, t(room.stake && room.phase === 'playing' ? 'stake.leaveAsk' : 'table.leaveAsk')),
      btn('tm-leave', t('table.leaveOnline'), leave),
    ]);
    mountTable({
      remote: true,
      action: ({ rev, action }) => (client.send({ t: 'action', rev, action }) ? null : { code: 'net' }),
      menu: openMenu,
      lastTrick,
      finish: (view) => showResult(view, room.seats.map((s) => (s ? s.wins : 0)), resultButtons(), room.payout),
    }, () => { openMenu(); setBack(onBack); });
    if (room) table.setSeats(room.seats);
  }

  function resultButtons() {
    const exit = h('button.btn.second', { id: 'to-menu', onclick: leave }, t('end.menu'));
    if (room.phase === 'lobby') {
      return [
        room.notice && h('p.ready', { role: 'status' }, t('notice.' + room.notice.code, { name: room.notice.name })),
        h('button.btn.main', { id: 'to-lobby', onclick: openLobby }, t('end.lobby')),
        exit,
      ];
    }
    const me = room.seats[room.you];
    const ready = room.seats.filter((s) => s && s.ready).length;
    const next = room.stake ? h('p.note', {}, `${t('stake.now', { coins: tn('coins', room.stake) })}. ${t('stake.balance', { coins: tn('coins', room.coins) })}`) : null;
    if (room.starting) return [h('p.ready', { role: 'status' }, t('stake.starting')), exit];
    return [
      next,
      me && me.ready
        ? h('p.ready', { role: 'status' }, t('end.waiting', { ready, total: room.seats.length }))
        : h('button.btn.main', { id: 'again', onclick: () => client.send({ t: 'ready' }) }, t('end.again')),
      room.canEnd && h('button.btn.second', { id: 'end-lobby', onclick: () => { over = false; client.send({ t: 'end' }); } }, t('end.lobby')),
      exit,
    ];
  }

  function showNet() {
    if (!table || !room) return;
    const gone = room.seats.filter((s) => s && !s.online).map((s) => s.name);
    if (!up) table.setNet(t('table.reconnect'));
    else if (gone.length && room.phase !== 'lobby') {
      table.setNet(t('table.offline', { name: gone.join(', ') }) + (room.stake && room.phase === 'playing' && !room.canEnd ? ' ' + t('stake.offline') : ''),
        room.canEnd && h('button.btn', { id: 'net-stop', onclick: () => client.send({ t: 'end' }) }, t('table.stop')));
    } else table.setNet('');
  }
}

// ——— Старт ———

loadSettings();
const invited = STANDALONE ? null : (/[?&]room=(\d{6})\b/.exec(location.search) || [])[1];
const problem = STANDALONE ? null : (/[?&]login=(\w+)/.exec(location.search) || [])[1];
if (invited || problem) history.replaceState(null, '', location.pathname);
gate(() => {
  const mineTab = STANDALONE ? null : tabSession();
  menu(true);
  if (mineTab && (!invited || invited === mineTab.code)) enterRoom({ t: 'resume', token: mineTab.token });
  else if (invited) {
    const old = savedSession();
    if (old && old.code === invited) enterRoom({ t: 'resume', token: old.token });
    else friends(invited);
  }
}, { room: invited, problem });

if (!STANDALONE && 'serviceWorker' in navigator && window.isSecureContext) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}
