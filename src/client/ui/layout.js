// Раскладка стола: по размеру экрана и числу игроков считает места всех элементов.
// Координаты — центры. Одинаково работает для вертикального и горизонтального экрана.

export const RATIO = 1.42; // высота карты к ширине
const GAP = 7;

/** Где сидят игроки относительно вас. Следующий по часовой стрелке — слева. */
export const SIDES = {
  2: ['bottom', 'top'],
  3: ['bottom', 'left', 'right'],
  4: ['bottom', 'left', 'top', 'right'],
};

/** Ширина карты, при которой веер из 4 карт остаётся читаемым в отведённом месте. */
const fit = (zoneW, zoneH) => Math.min(zoneH / RATIO, zoneW / 2.05);

export function computeLayout(W, H, n) {
  return W > H * 1.15 ? landscape(W, H, n) : portrait(W, H, n);
}

function portrait(W, H, n) {
  const top = 54;
  const bar = 66;
  const cw = Math.min((W - 16 - GAP * 3) / 4, ((H - top - bar) * 0.26) / RATIO, 132);
  const ch = cw * RATIO;
  const handY = H - bar - ch / 2 - 4;
  const say = { x: 10, y: handY - ch / 2 - 18 - 38, w: W - 20, h: 38 };
  const end = say.y - 2;
  const L = { mode: 'portrait', cw, ch, hand: { x: W / 2, y: handY, step: cw + GAP }, say, actions: { x: 10, y: H - bar + 6, w: W - 20, row: true } };
  const panelH = 64;
  const rows = n === 4 ? 3 : 2;
  const rowH = (end - top - panelH) / rows;
  const rowY = (i) => top + panelH + rowH * (i + 0.5);
  const cap = cw * 0.94;

  if (n === 4) {
    const deckW = Math.max(74, W * 0.2);
    const sideW = (W - deckW) / 2 - 12;
    const cross = Math.min(fit(sideW, rowH - 14), cap);
    // На низком экране крестом не разместиться: три соперника встают в один ряд.
    const tallPanel = 78;
    const third = (W - 16) / 3;
    const lowH = (end - top - tallPanel) / 2;
    const line = Math.min(fit(third - 6, lowH - 20), cap);
    if (line > cross) {
      const y = top + tallPanel + lowH / 2;
      const x = (i) => 8 + third * (i + 0.5);
      const ownY = top + tallPanel + lowH * 1.5;
      L.tw = line;
      L.zones = {
        left: { x: x(0), y, w: third - 6 },
        top: { x: x(1), y: y - 4, w: third - 6 },
        right: { x: x(2), y, w: third - 6 },
        bottom: { x: W / 2, y: ownY, w: W - 190 },
      };
      L.panels = {
        left: { x: x(0), y: top + tallPanel / 2 },
        top: { x: x(1), y: top + tallPanel / 2 },
        right: { x: x(2), y: top + tallPanel / 2 },
        bottom: { x: W - 46, y: ownY },
      };
      L.deck = { x: 36, y: ownY, s: Math.min(0.72, 52 / cw) };
      return L;
    }
    L.tw = cross;
    L.zones = {
      top: { x: W / 2, y: rowY(0), w: W - 220 },
      left: { x: 8 + sideW / 2, y: rowY(1), w: sideW },
      right: { x: W - 8 - sideW / 2, y: rowY(1), w: sideW },
      bottom: { x: W / 2, y: rowY(2), w: W - 200 },
    };
    L.panels = {
      top: { x: W / 2, y: top + panelH / 2, flat: true },
      left: { x: 54, y: rowY(0) - 4 },
      right: { x: W - 54, y: rowY(0) - 4 },
      bottom: { x: 50, y: rowY(2) },
    };
    L.deck = { x: W / 2 - cross * 0.1, y: rowY(1), s: (cross / cw) * 0.86 };
  } else {
    const deckW = Math.max(92, W * 0.22);
    const ownW = W - deckW * 2;
    const topW = n === 2 ? W - deckW : W / 2 - 14;
    const tw = Math.min(fit(Math.min(ownW * 1.12, topW), rowH - 14), cap);
    L.tw = tw;
    const own = { x: W / 2, y: rowY(1), w: ownW };
    if (n === 2) {
      L.zones = { top: { x: W / 2, y: rowY(0), w: topW }, bottom: own };
      L.panels = { top: { x: W / 2, y: top + panelH / 2, flat: true } };
    } else {
      L.zones = { left: { x: W * 0.25, y: rowY(0), w: topW }, right: { x: W * 0.75, y: rowY(0), w: topW }, bottom: own };
      const w = Math.min(168, W / 2 - 12);
      L.panels = { left: { x: W * 0.25, y: top + panelH / 2, flat: true, w }, right: { x: W * 0.75, y: top + panelH / 2, flat: true, w } };
    }
    L.panels.bottom = { x: W - deckW / 2, y: rowY(1) };
    L.deck = { x: deckW / 2 - 4, y: rowY(1), s: Math.min((deckW * 0.6) / cw, 0.9) };
  }
  return L;
}

function landscape(W, H, n) {
  const ch = Math.min(H * 0.35, 188, ((W * 0.52 - GAP * 3) / 4) * RATIO);
  const cw = ch / RATIO;
  const handW = cw * 4 + GAP * 3;
  const side = (W - handW) / 2;
  const handY = H - ch / 2 - 8;
  const sayH = 38;
  const end = H - ch - 8 - 40; // ниже — строка подсказки и место для поднятой карты
  const block = Math.min(side - 20, 260);
  const L = {
    mode: 'landscape', cw, ch,
    hand: { x: W / 2, y: handY, step: cw + GAP },
    actions: { x: W - block - 10, y: H - 8 - 104, w: block, row: false },
    say: { x: side * 0.85, y: H - ch - 8 - 18 - sayH, w: W - side * 1.7, h: sayH },
    deck: { x: side * 0.36, y: handY + 8, s: Math.min(0.72, (side * 0.36) / cw) },
  };
  const panelW = 104;
  const topH = 52;
  const cap = cw * 0.95;
  const full = end - topH;
  const mid = topH + full / 2;
  const topPanel = { x: Math.max(W / 2, 342), y: 28, flat: true }; // левее — меню и козырь
  const own = { x: Math.max(side * 0.45, 46), y: handY + 8 - (ch * L.deck.s) / 2 - 32 };
  const sideY = Math.max(94, Math.min(mid, end * 0.55));

  if (n === 2) {
    const colW = Math.min((W - 40) / 2, 420);
    L.tw = Math.min(fit(colW - 20, full - 12), cap);
    const dy = Math.min(12, Math.max(0, (full - L.tw * RATIO) / 2 - 2));
    L.zones = {
      top: { x: W / 2 - colW / 2, y: mid - dy, w: colW - 20 },
      bottom: { x: W / 2 + colW / 2, y: mid + dy, w: colW - 20 },
    };
    L.panels = { top: topPanel, bottom: own };
    return L;
  }

  const inner = W - panelW * 2 - 24;
  const three = Math.min(inner / 3, 300);
  const four = Math.min(inner / 4, 260);
  const cross = fit(three - 10, full / 2 - 8);
  const row = fit(four - 10, full - 12);
  L.panels = { left: { x: panelW / 2 + 8, y: sideY }, right: { x: W - panelW / 2 - 8, y: sideY }, bottom: own };
  if (n === 3) {
    L.tw = Math.min(fit(three - 10, full - 16), cap);
    const dy = Math.min(16, Math.max(0, (full - L.tw * RATIO) / 2 - 4));
    L.zones = {
      left: { x: W / 2 - three, y: mid - dy, w: three - 10 },
      bottom: { x: W / 2, y: mid + dy, w: three - 10 },
      right: { x: W / 2 + three, y: mid - dy, w: three - 10 },
    };
    return L;
  }
  L.panels.top = topPanel;
  if (cross >= row) {
    L.tw = Math.min(cross, cap);
    L.zones = {
      left: { x: W / 2 - three, y: mid, w: three - 10 },
      top: { x: W / 2, y: topH + full * 0.25, w: three - 10 },
      bottom: { x: W / 2, y: topH + full * 0.75, w: three - 10 },
      right: { x: W / 2 + three, y: mid, w: three - 10 },
    };
  } else {
    L.tw = Math.min(row, cap);
    const dy = Math.min(14, Math.max(0, (full - L.tw * RATIO) / 2 - 2));
    L.zones = {
      left: { x: W / 2 - four * 1.5, y: mid, w: four - 10 },
      top: { x: W / 2 - four * 0.5, y: mid - dy, w: four - 10 },
      bottom: { x: W / 2 + four * 0.5, y: mid + dy, w: four - 10 },
      right: { x: W / 2 + four * 1.5, y: mid, w: four - 10 },
    };
  }
  return L;
}
