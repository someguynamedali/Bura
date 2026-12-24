// Источники случайности. rng(n) возвращает целое от 0 до n-1.

/** Криптостойкий генератор: работает и в браузере, и в Node 18+. */
export function cryptoRng() {
  const c = globalThis.crypto;
  if (!c || !c.getRandomValues) return (n) => Math.floor(Math.random() * n);
  const buf = new Uint32Array(1);
  return (n) => {
    const limit = Math.floor(0x100000000 / n) * n; // без перекоса в сторону малых чисел
    do c.getRandomValues(buf); while (buf[0] >= limit);
    return buf[0] % n;
  };
}

/** Повторяемый генератор для тестов (mulberry32). */
export function seededRng(seed) {
  let a = seed >>> 0;
  return (n) => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n);
  };
}

/** Перемешивание Фишера — Йетса, возвращает новый массив. */
export function shuffle(cards, rng) {
  const a = cards.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = rng(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
