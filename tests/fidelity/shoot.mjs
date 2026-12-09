// meditor's half of the fidelity comparison (compare.py runs it): each deck given, rendered by
// renderDeck as the preview renders it, in headless Chrome with src/app.css and src/deck.css,
// and every slide screenshot at a fixed width.
//
//   node tests/fidelity/shoot.mjs OUTDIR WIDTH deck.jimd…
//
// writes OUTDIR/<deck>/preview-NN.png (NN from 01, in the order of the deck's slides) and
// OUTDIR/<deck>/preview.json (each slide's height in px, and whether it overflows). Node
// built-ins only; CHROME=/path/to/chrome as for tests/smoke.mjs.

import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { join, basename, dirname, extname, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { renderDeck } from '../../src/jimbeamer.js';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const [outArg, widthArg, ...decks] = process.argv.slice(2);
if (!outArg || !widthArg || !decks.length) {
  console.error('usage: node tests/fidelity/shoot.mjs OUTDIR WIDTH deck.jimd…');
  process.exit(2);
}
const OUT = resolve(outArg);
const WIDTH = Number(widthArg);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };

// /src/… from the repository, /deck/<name>/… the page and the deck's own files (its images)
const pages = new Map();
const server = createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let file = null;
  if (path.startsWith('/src/')) file = join(ROOT, path);
  else {
    const m = path.match(/^\/deck\/([^/]+)\/(.*)$/);
    if (m && m[2] === 'index.html' && pages.has(m[1])) {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(pages.get(m[1]).html);
      return;
    }
    if (m && pages.has(m[1])) file = join(pages.get(m[1]).dir, m[2]);
  }
  // nothing above the repository's src/ or the deck's directory
  const inside = (f, dir) => resolve(f).startsWith(resolve(dir) + sep);
  if (!file || !(inside(file, join(ROOT, 'src')) || [...pages.values()].some((p) => inside(file, p.dir))) || !existsSync(file)) {
    res.writeHead(404);
    res.end();
    return;
  }
  res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' });
  res.end(readFileSync(file));
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const origin = `http://127.0.0.1:${server.address().port}`;

function findChrome() {
  if (process.env.CHROME) return process.env.CHROME;
  for (const c of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']) {
    try { return execFileSync('which', [c]).toString().trim(); } catch { /* next */ }
  }
  throw new Error('no Chrome found: set CHROME to its path');
}

const profile = mkdtempSync(join(tmpdir(), 'meditor-fidelity-'));
const chrome = spawn(findChrome(), [
  '--headless=new', `--user-data-dir=${profile}`, '--remote-debugging-port=0', '--no-first-run',
  '--no-default-browser-check', '--disable-gpu', '--disable-extensions', '--hide-scrollbars',
  '--force-device-scale-factor=1', `--window-size=${WIDTH + 40},900`, 'about:blank',
], { detached: true, stdio: 'ignore' });
const done = (code) => {
  try { process.kill(-chrome.pid, 'SIGKILL'); } catch { /* gone */ }
  server.close();
  rmSync(profile, { recursive: true, force: true });
  process.exit(code);
};
process.on('uncaughtException', (e) => { console.error(e); done(1); });
process.on('unhandledRejection', (e) => { console.error(e); done(1); });

const portFile = join(profile, 'DevToolsActivePort');
for (let t = 0; !existsSync(portFile) || !readFileSync(portFile, 'utf8').includes('\n'); t++) {
  if (t > 600) throw new Error('Chrome did not start');
  await sleep(50);
}
const port = readFileSync(portFile, 'utf8').split('\n')[0];
const target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === 'page');
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((ok) => ws.addEventListener('open', ok, { once: true }));
let seq = 0;
const pending = new Map();
ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    const p = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) p.reject(new Error(msg.error.message));
    else p.resolve(msg.result);
  }
});
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++seq;
  pending.set(id, { resolve, reject });
  ws.send(JSON.stringify({ id, method, params }));
});
const evaluate = async (expression) => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result.value;

await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: WIDTH + 40, height: 900, deviceScaleFactor: 1, mobile: false });
for (const deck of decks) {
  const name = basename(deck, extname(deck));
  const html = renderDeck(readFileSync(deck, 'utf8'), { resolveImage: (url) => ({ src: url }) });
  pages.set(name, {
    dir: dirname(resolve(deck)),
    html: `<!doctype html><html data-theme="light"><head><meta charset="utf-8"><link rel="stylesheet" href="/src/app.css"><link rel="stylesheet" href="/src/deck.css">`
      + `<style>body{margin:0;padding:20px;background:#888}.markdown-body{max-width:none;margin:0;padding:0;width:${WIDTH}px}`
      + `.markdown-body .jb-frame{border:0;border-radius:0;box-shadow:none}</style></head>`
      + `<body><main class="markdown-body">${html}</main></body></html>`,
  });
  await send('Page.navigate', { url: `${origin}/deck/${name}/index.html` });
  await evaluate(`new Promise((ok) => { const go = () => document.fonts.ready.then(() => Promise.all([...document.images].map((i) => i.complete ? 0 : new Promise((r) => { i.onload = i.onerror = r; })))).then(() => setTimeout(ok, 100)); if (document.readyState === 'complete') go(); else addEventListener('load', go); })`);
  // sized and marked as ui.js's sizeSlides does
  const rects = await evaluate(`(async () => {
    for (const el of document.querySelectorAll('[data-jb-width], [data-jb-height]')) {
      const w = el.dataset.jbWidth;
      const h = el.dataset.jbHeight;
      const ok = (v) => /^\\d+(?:\\.\\d+)?(?:%|cqw|em|lh)$/.test(v);
      if (w && ok(w)) {
        if (el.classList.contains('jb-column')) el.style.flex = '0 1 ' + w;
        else el.style.width = w;
      }
      if (h && ok(h)) {
        el.style.height = h;
        if (!w) el.style.width = 'auto';
      }
    }
    for (const el of document.querySelectorAll('[data-jb-vspace], [data-jb-hspace], [data-jb-grow]')) {
      const { jbVspace: v, jbHspace: h, jbGrow: g } = el.dataset;
      const ok = (x) => /^-?\\d+(?:\\.\\d+)?(?:%|cqw|em|lh)$/.test(x);
      if (v && ok(v)) { if (v.startsWith('-')) el.style.marginBottom = v; else el.style.height = v; }
      if (h && ok(h)) { if (h.startsWith('-')) el.style.marginRight = h; else el.style.width = h; }
      if (g && /^\\d+(?:\\.\\d+)?$/.test(g)) el.style.flexGrow = g;
    }
    await new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)));
    const deck = document.querySelector('.jb-deck');
    const ratio = Number(deck?.dataset.jbRatio) || 4 / 3;
    return [...document.querySelectorAll('.jb-frame')].map((f) => {
      f.classList.toggle('jb-overflow', f.offsetHeight > f.offsetWidth / ratio + 2);
      const r = f.getBoundingClientRect();
      return { x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height, overflow: f.classList.contains('jb-overflow') };
    });
  })()`);
  mkdirSync(join(OUT, name), { recursive: true });
  for (const [i, r] of rects.entries()) {
    const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: r.x, y: r.y, width: r.w, height: r.h, scale: 1 } });
    writeFileSync(join(OUT, name, `preview-${String(i + 1).padStart(2, '0')}.png`), Buffer.from(shot.data, 'base64'));
  }
  writeFileSync(join(OUT, name, 'preview.json'), JSON.stringify(rects.map(({ h, overflow }) => ({ h, overflow }))));
  console.log(`${name}: ${rects.length} slides`);
}
done(0);
