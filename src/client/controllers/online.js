// Соединение с сервером комнат: отправка действий, проверка связи и автоматическое
// возвращение на своё место по секретному токену.

import { local, session } from '../storage.js';

const RETRY = [300, 1000, 2000, 4000, 8000];
const PING_EVERY = 10000;
const SILENCE = 25000;
const FIRST_TRIES = 3;

export const savedSession = () => local.get('session');
export const tabSession = () => session.get('session');
export function forgetSession() {
  local.set('session', null);
  session.set('session', null);
}

export class OnlineClient {
  /** on: { room, game, error, closed(reason), link(isUp) } */
  constructor(on) {
    this.on = on;
    this.token = null;
    this.hello = null;
    this.ws = null;
    this.tries = 0;
    this.finished = false;
    this.wake = () => {
      if (!document.hidden) this.poke();
    };
    document.addEventListener('visibilitychange', this.wake);
    window.addEventListener('online', this.wake);
    this.pinger = setInterval(() => this.checkAlive(), PING_EVERY);
  }

  /** hello — первое сообщение: create, join или resume. */
  open(hello) {
    this.hello = hello;
    if (hello.t === 'resume') this.token = hello.token;
    this.connect();
  }

  connect() {
    clearTimeout(this.timer);
    if (this.finished) return;
    const url = location.protocol.replace('http', 'ws') + '//' + location.host + '/ws';
    let ws;
    try {
      ws = new WebSocket(url);
    } catch (e) {
      this.finish('unreachable');
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      this.heard = Date.now();
      ws.send(JSON.stringify(this.token ? { t: 'resume', token: this.token } : this.hello));
    };
    ws.onmessage = (e) => {
      if (ws === this.ws) this.receive(JSON.parse(e.data));
    };
    ws.onclose = () => {
      if (ws === this.ws) this.lost();
    };
  }

  receive(msg) {
    this.heard = Date.now();
    if (msg.t === 'pong') return;
    if (msg.t === 'session') {
      this.token = msg.token;
      this.tries = 0;
      const data = { code: msg.code, token: msg.token };
      local.set('session', data);
      session.set('session', data);
      this.on.link(true);
    } else if (msg.t === 'closed') {
      this.finish(msg.reason);
    } else if (msg.t === 'error') {
      if (this.token) this.on.error(msg);
      else this.finish('refused', msg);
    } else if (this.on[msg.t]) {
      this.on[msg.t](msg);
    }
  }

  lost() {
    this.ws = null;
    if (this.finished) return;
    if (!this.token && this.tries >= FIRST_TRIES) {
      this.finish('unreachable');
      return;
    }
    if (this.token) this.on.link(false);
    this.timer = setTimeout(() => this.connect(), RETRY[Math.min(this.tries, RETRY.length - 1)]);
    this.tries++;
  }

  send(msg) {
    if (!this.ws || this.ws.readyState !== 1) return false;
    this.ws.send(JSON.stringify(msg));
    return true;
  }

  drop() {
    const { ws } = this;
    if (!ws) return;
    ws.onclose = null;
    ws.close();
    this.lost();
  }

  checkAlive() {
    if (!this.ws || this.ws.readyState !== 1) return;
    if (Date.now() - this.heard > SILENCE) this.drop();
    else this.send({ t: 'ping' });
  }

  /** Экран снова активен: телефон мог усыпить соединение, проверяем сразу. */
  poke() {
    if (this.finished) return;
    if (!this.ws) {
      this.tries = 0;
      this.connect();
      return;
    }
    if (!this.send({ t: 'ping' })) return;
    const { ws } = this;
    const asked = Date.now();
    setTimeout(() => {
      if (ws === this.ws && this.heard < asked) this.drop();
    }, 4000);
  }

  leave() {
    this.send({ t: 'leave' });
    this.finish(null);
  }

  finish(reason, error) {
    if (this.finished) return;
    this.finished = true;
    clearTimeout(this.timer);
    clearInterval(this.pinger);
    document.removeEventListener('visibilitychange', this.wake);
    window.removeEventListener('online', this.wake);
    if (reason === 'replaced') session.set('session', null);
    else if (reason !== 'unreachable' && reason !== 'refused') forgetSession();
    const { ws } = this;
    this.ws = null;
    if (ws) setTimeout(() => ws.close(), 50);
    if (reason) this.on.closed(reason, error);
  }
}
