// Маленький помощник для разметки. Весь текст попадает на страницу как текст, не как HTML.
export function h(tag, props = {}, ...children) {
  const [name, ...classes] = tag.split('.');
  const el = document.createElement(name || 'div');
  if (classes.length) el.className = classes.join(' ');
  for (const [key, value] of Object.entries(props || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key === 'class') el.className = (el.className + ' ' + value).trim();
    else if (key in el && key !== 'list' && key !== 'style') el[key] = value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
}

export function fillEl(el, ...children) {
  el.textContent = '';
  append(el, children);
  return el;
}

const NS = 'http://www.w3.org/2000/svg';
/** Значок из набора символов в index.html. */
export function icon(id, cls = 'ic') {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', cls);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('viewBox', '0 0 24 24');
  const use = document.createElementNS(NS, 'use');
  use.setAttribute('href', '#' + id);
  svg.append(use);
  return svg;
}

export const suitIcon = (suit, cls = '') => icon('suit-' + suit, `suit s-${suit} ${cls}`.trim());

/** Переключатель из нескольких вариантов. */
export function choice({ name, label, options, value, onpick, cls = '' }) {
  return h('fieldset', { class: 'choice ' + cls },
    h('legend', {}, label),
    h('div.opts', {}, options.map((o) =>
      h('label', {},
        h('input', { type: 'radio', name, id: `${name}-${o.value}`, checked: String(o.value) === String(value), onchange: () => onpick(o.value) }),
        h('span', {}, o.label)))));
}

/** Окно поверх экрана. Возвращает { el, close }. */
export function dialog(title, content, { onclose, closeLabel, wide } = {}) {
  let done = false;
  const before = document.activeElement;
  const close = () => {
    if (done) return;
    done = true;
    document.removeEventListener('keydown', key);
    wrap.remove();
    if (before && before.focus) before.focus();
    if (onclose) onclose();
  };
  const key = (e) => {
    if (e.key === 'Escape') close();
  };
  const box = h('div.dialog', { role: 'dialog', 'aria-modal': 'true', 'aria-label': title, tabIndex: -1, class: wide ? 'wide' : '' },
    h('h2', {}, title), content,
    closeLabel && h('button.btn.ghost', { onclick: close }, closeLabel));
  const wrap = h('div.veil', { onclick: (e) => { if (e.target === wrap) close(); } }, box);
  document.addEventListener('keydown', key);
  document.body.append(wrap);
  box.focus();
  return { el: box, close };
}
