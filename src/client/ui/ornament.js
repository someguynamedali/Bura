// Узор «кочкор мүйүз» (бараний рог) для ковра-шырдака и рубашек карт.
import { h } from './dom.js';

const HORN = 'M0 26V8C0-5-19-7-19 6-19 15-7 15-7 7M0 8C0-5 19-7 19 6 19 15 7 15 7 7';
const horn = (x, y, s, rot, color, w = 6.5) =>
  `<path d="${HORN}" transform="translate(${x} ${y}) rotate(${rot}) scale(${s})" fill="none" stroke="${color}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;

/** Ковёр: кайма из рогов и крупный медальон. Рисуется один раз, не анимируется. */
export function rug() {
  const W = 480;
  const H = 300;
  const red = 'var(--rug-red)';
  const light = 'var(--rug-light)';
  const dark = 'var(--rug-dark)';
  let s = `<rect width="${W}" height="${H}" rx="6" fill="${light}"/><rect x="7" y="7" width="${W - 14}" height="${H - 14}" rx="3" fill="${dark}"/>`;
  for (let i = 0; i < 9; i++) {
    const x = 40 + i * 50;
    s += horn(x, 28, 0.72, 180, light) + horn(x, H - 28, 0.72, 0, light);
  }
  for (let i = 0; i < 4; i++) {
    const y = 75 + i * 50;
    s += horn(28, y, 0.72, 90, light) + horn(W - 28, y, 0.72, 270, light);
  }
  s += `<rect x="52" y="52" width="${W - 104}" height="${H - 104}" fill="${light}"/><rect x="58" y="58" width="${W - 116}" height="${H - 116}" fill="${red}"/>`;
  for (const cx of [150, 330]) {
    s += `<path d="M${cx} 70L${cx + 82} 150 ${cx} 230 ${cx - 82} 150Z" fill="${dark}"/>`;
    for (const r of [0, 90, 180, 270]) {
      const [dx, dy] = [[0, -34], [34, 0], [0, 34], [-34, 0]][r / 90];
      s += horn(cx + dx, 150 + dy, 1, r, light, 6);
    }
  }
  const box = h('div.rugart', { 'aria-hidden': 'true' });
  box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid slice">${s}</svg>`;
  return box;
}
