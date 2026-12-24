// Сборка: src/client → dist/ (для сервера) и dist/bura-offline.html (один файл, только боты).
import { build, transform } from 'esbuild';
import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'src/client');
const DIST = join(ROOT, 'dist');
// Синтаксис понижается, чтобы игра шла на старых Android WebView.
const JS_TARGET = 'es2018';
const CSS_TARGET = ['chrome64', 'safari12', 'firefox68'];

const RANGES = {
  latin: 'U+0020-007E,U+00A0,U+00AB,U+00B7,U+00BB,U+00D7,U+2013-2014,U+2018-201E,U+2026,U+2212',
  cyr: 'U+0401,U+0410-044F,U+0451,U+2116',
  ky: 'U+04A2-04A3,U+04AE-04AF,U+04E8-04E9',
};
const FONTS = [['Oswald', 'oswald', '200 700'], ['Rubik', 'rubik', '300 900']];

const fontCss = (src) => Promise.all(FONTS.flatMap(([family, file, weight]) =>
  Object.keys(RANGES).map(async (part) =>
    `@font-face{font-family:${family};font-weight:${weight};font-display:swap;src:url(${await src(`${file}-${part}.woff2`)}) format('woff2');unicode-range:${RANGES[part]}}`)))
  .then((x) => x.join(''));

const read = (f) => readFile(join(SRC, f), 'utf8');

async function script(standalone) {
  const out = await build({
    entryPoints: [join(SRC, 'main.js')],
    bundle: true,
    minify: true,
    write: false,
    format: 'iife',
    target: JS_TARGET,
    charset: 'utf8',
    define: { STANDALONE: String(standalone) },
  });
  return out.outputFiles[0].text;
}
async function style(src) {
  const css = (await read('style.css')).replace('/*FONTS*/', await fontCss(src));
  return (await transform(css, { loader: 'css', minify: true, target: CSS_TARGET, charset: 'utf8' })).code;
}

await rm(DIST, { recursive: true, force: true });
await mkdir(DIST, { recursive: true });
const html = await read('index.html');

// Версия для сервера
await cp(join(SRC, 'assets'), DIST, { recursive: true });
await cp(join(SRC, 'manifest.webmanifest'), join(DIST, 'manifest.webmanifest'));
const js = await script(false);
const css = await style(async (f) => `fonts/${f}`);
await writeFile(join(DIST, 'app.js'), js);
await writeFile(join(DIST, 'app.css'), css);
const page = html
  .replace('<!--HEAD-->', '<link rel="stylesheet" href="/app.css">\n<link rel="manifest" href="/manifest.webmanifest">\n<link rel="icon" href="/icons/icon-192.png">\n<link rel="apple-touch-icon" href="/icons/icon-192.png">')
  .replace('<!--SCRIPT-->', '<script src="/app.js"></script>');
await writeFile(join(DIST, 'index.html'), page);
const files = ['/', '/app.js', '/app.css', '/manifest.webmanifest', '/icons/icon-192.png',
  ...FONTS.flatMap(([, f]) => Object.keys(RANGES).map((p) => `/fonts/${f}-${p}.woff2`))];
const version = 'bura-' + createHash('sha1').update(page + js + css).digest('hex').slice(0, 10);
const sw = await transform(await read('sw.js'), {
  minify: true,
  target: JS_TARGET,
  define: { VERSION: JSON.stringify(version), FILES: JSON.stringify(files) },
});
await writeFile(join(DIST, 'sw.js'), sw.code);

// Один файл без сервера
const inline = async (f) => `data:font/woff2;base64,${(await readFile(join(SRC, 'assets/fonts', f))).toString('base64')}`;
const soloJs = (await script(true)).replace(/<\/script/gi, '<\\/script');
const soloCss = await style(inline);
const solo = html
  .replace('<!--HEAD-->', () => `<style>${soloCss}</style>`)
  .replace('<!--SCRIPT-->', () => `<script>${soloJs}</script>`);
await writeFile(join(DIST, 'bura-offline.html'), solo);

console.log(`Готово: app.js ${(js.length / 1024).toFixed(0)} КБ, app.css ${(css.length / 1024).toFixed(0)} КБ, bura-offline.html ${(Buffer.byteLength(solo) / 1024).toFixed(0)} КБ`);
