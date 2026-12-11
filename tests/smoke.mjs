// A smoke test of the page in a real browser: node tests/smoke.mjs
//
// It builds the site as .github/workflows/pages.yml does (running that workflow's own copy
// step), serves it, opens it in headless Chrome and drives it over the DevTools protocol, with
// api.github.com answered by the fake repository below (CDP Fetch: no network, no account).
// It sees what the node tests cannot: a module that fails to load, a CSP violation, a file
// missing from SHELL or from the Pages copy, a broken boot.
//
// Node built-ins only (global WebSocket and fetch, Node 22+). Not a *.test.js on purpose:
// `node --test tests/*.test.js` stays fast and needs no browser.
//
//   CHROME=/path/to/chrome   the browser (default: google-chrome, chromium, … on the PATH)
//   SMOKE_ARTIFACTS=dir      write the log and, for each failed check, a screenshot there

import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, copyFileSync, readFileSync, writeFileSync, rmSync, existsSync, statSync, readdirSync } from 'node:fs';
import { join, dirname, extname, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { bigReadme } from './bigdocs.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const OUT = process.env.SMOKE_ARTIFACTS ? resolve(process.env.SMOKE_ARTIFACTS) : null;
const GLOBAL_TIMEOUT = 240_000; // CI must never hang (two Chrome starts of up to 45 s fit in it, and a slow runner's run)
const WAIT = 10_000; // any one condition
const T0 = Date.now();

const logLines = [];
function log(s) {
  logLines.push(s);
  console.log(s);
}

// ---------------------------------------------------------------- cleanup, always

const tmp = mkdtempSync(join(tmpdir(), 'meditor-smoke-'));
let chrome = null;
let server = null;

function stopChrome() {
  if (chrome && chrome.exitCode === null) {
    try { process.kill(-chrome.pid, 'SIGKILL'); } catch { try { chrome.kill('SIGKILL'); } catch { /* gone */ } }
  }
  chrome = null;
}

function cleanup() {
  stopChrome();
  try { server?.close(); server?.closeAllConnections?.(); } catch { /* ignore */ }
  server = null;
  try { rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }); } catch { /* ignore */ }
  if (OUT) {
    try { mkdirSync(OUT, { recursive: true }); writeFileSync(join(OUT, 'smoke.log'), logLines.join('\n') + '\n'); } catch { /* ignore */ }
  }
}
process.on('exit', cleanup);
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { log(`killed by ${sig}`); process.exit(130); });
process.on('uncaughtException', (e) => { log(`FAIL uncaught: ${e?.stack || e}`); process.exit(1); });
process.on('unhandledRejection', (e) => { log(`FAIL unhandled: ${e?.stack || e}`); process.exit(1); });
const globalTimer = setTimeout(async () => {
  log(`FAIL global timeout: the smoke test took over ${GLOBAL_TIMEOUT / 1000} s`);
  await Promise.race([screenshot('timeout'), sleep(3000)]).catch(() => {});
  process.exit(1);
}, GLOBAL_TIMEOUT);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- the site, as Pages gets it

/** The `run:` of the workflow step named `name`, and the directory the Pages artifact uploads. */
function pagesStep(yml, name) {
  const lines = yml.split('\n');
  const at = lines.findIndex((l) => new RegExp(`^\\s*-\\s+name:\\s*${name}\\s*$`).test(l));
  if (at < 0) throw new Error(`pages.yml has no step "${name}"`);
  const indent = lines[at].search(/\S/);
  let run = null;
  for (let i = at + 1; i < lines.length; i++) {
    const l = lines[i];
    if (l.trim() && l.search(/\S/) <= indent) break; // the next step
    const m = l.match(/^(\s*)run:\s*(.*)$/);
    if (!m) continue;
    if (!/^[|>]/.test(m[2])) { run = m[2]; break; }
    const body = [];
    for (let j = i + 1; j < lines.length && (!lines[j].trim() || lines[j].search(/\S/) > m[1].length); j++) body.push(lines[j].trim());
    run = body.join('\n');
    break;
  }
  if (!run) throw new Error(`pages.yml step "${name}" has no run:`);
  const site = yml.match(/upload-pages-artifact@[^\n]*\n\s*with:\s*\n\s*path:\s*(\S+)/)?.[1];
  if (!site) throw new Error('pages.yml uploads no path');
  return { run, site };
}

/**
 * A copy of the repository as a checkout has it (the files git tracks, and new ones it does
 * not ignore), in which pages.yml's own "Collect the site" step is run: so a file the page
 * needs but the step leaves out is missing here too.
 */
function buildSite() {
  const checkout = join(tmp, 'checkout');
  let files;
  try {
    files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: ROOT, maxBuffer: 64 << 20 })
      .toString().split('\0').filter(Boolean);
  } catch {
    files = [];
    const walk = (d) => {
      for (const e of readdirSync(join(ROOT, d), { withFileTypes: true })) {
        if (['.git', 'node_modules'].includes(e.name)) continue;
        const p = d ? `${d}/${e.name}` : e.name;
        if (e.isDirectory()) walk(p); else files.push(p);
      }
    };
    walk('');
  }
  for (const f of files) {
    const from = join(ROOT, f);
    if (!existsSync(from) || !statSync(from).isFile()) continue; // deleted, not yet committed
    mkdirSync(dirname(join(checkout, f)), { recursive: true });
    copyFileSync(from, join(checkout, f));
  }
  const { run, site } = pagesStep(readFileSync(join(ROOT, '.github/workflows/pages.yml'), 'utf8'), 'Collect the site');
  execFileSync('bash', ['-e', '-c', run], { cwd: checkout, stdio: 'inherit' });
  return join(checkout, site);
}

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.woff2': 'font/woff2',
};

/** Serves `dir` as Pages would, at the root; every 4xx is kept in `missing`. */
function serve(dir) {
  const missing = [];
  const net = { down: false }; // down: every request fails (the connection is dropped), as offline
  const srv = createServer((req, res) => {
    if (net.down) {
      req.socket.destroy();
      return;
    }
    let path;
    try { path = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { path = '/'; }
    let file = resolve(dir, '.' + path);
    if (file !== dir && !file.startsWith(dir + sep)) file = null;
    if (file && existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
    if (!file || !existsSync(file)) {
      missing.push(path);
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': 'max-age=600' });
    res.end(readFileSync(file));
  });
  return new Promise((ok) => srv.listen(0, '127.0.0.1', () => ok({ srv, missing, net, origin: `http://127.0.0.1:${srv.address().port}` })));
}

// ---------------------------------------------------------------- Chrome

function findChrome() {
  if (process.env.CHROME) return process.env.CHROME;
  for (const c of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']) {
    try { return execFileSync('which', [c]).toString().trim(); } catch { /* next */ }
  }
  throw new Error('no Chrome found: set CHROME to its path');
}

// A runner's first, cold Chrome can take long to start, and now and then one never comes
// up: wait longer, and try once more with a fresh profile before failing.
async function launchChrome() {
  for (let attempt = 1; ; attempt++) {
    try {
      return await startChrome(attempt);
    } catch (e) {
      if (attempt >= 2) throw e;
      log(`Chrome did not start (${e.message.split('\n')[0]}); trying once more`);
      stopChrome();
    }
  }
}

async function startChrome(attempt) {
  const profile = join(tmp, `profile-${attempt}`);
  mkdirSync(profile);
  const args = [
    '--headless=new', `--user-data-dir=${profile}`, '--remote-debugging-port=0',
    '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--disable-extensions',
    '--disable-background-networking', '--disable-component-update', '--disable-sync',
    '--disable-default-apps', '--metrics-recording-only', '--mute-audio', '--password-store=basic',
    '--window-size=1280,900', 'about:blank',
  ];
  // GitHub's runners do not let Chrome make its sandbox (and the page is our own)
  if (process.env.CI) args.unshift('--no-sandbox');
  chrome = spawn(findChrome(), args, { detached: true, stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  chrome.stderr.on('data', (d) => { stderr = (stderr + d).slice(-4000); });
  const portFile = join(profile, 'DevToolsActivePort');
  const until = Date.now() + 45_000;
  while (!existsSync(portFile) || !readFileSync(portFile, 'utf8').includes('\n')) {
    if (chrome.exitCode !== null) throw new Error(`Chrome exited (${chrome.exitCode}) before it started:\n${stderr}`);
    if (Date.now() > until) throw new Error(`Chrome did not start within 45 s:\n${stderr}`);
    await sleep(50);
  }
  const port = readFileSync(portFile, 'utf8').split('\n')[0];
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page = targets.find((t) => t.type === 'page');
  if (!page) throw new Error('Chrome has no page');
  return page.webSocketDebuggerUrl;
}

class CDP {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.id = 0;
    this.pending = new Map();
    this.handlers = new Map();
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id) {
        const p = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) p?.reject(new Error(`${p.method}: ${msg.error.message}`));
        else p?.resolve(msg.result);
      } else for (const fn of this.handlers.get(msg.method) || []) fn(msg.params);
    });
  }

  open() {
    return new Promise((ok, fail) => {
      this.ws.addEventListener('open', ok, { once: true });
      this.ws.addEventListener('error', () => fail(new Error('cannot connect to Chrome')), { once: true });
    });
  }

  /** (`sessionId`: to a tab of its own, attached with Target.attachToTarget, flatten) */
  send(method, params = {}, sessionId = undefined) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params, sessionId }));
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      setTimeout(() => { if (this.pending.delete(id)) reject(new Error(`${method}: no answer`)); }, WAIT).unref();
    });
  }

  on(method, fn) {
    if (!this.handlers.has(method)) this.handlers.set(method, []);
    this.handlers.get(method).push(fn);
  }
}

// ---------------------------------------------------------------- the fake GitHub

const OWNER = 'octo';
const REPO = 'notes';
const sha = (s) => s.padEnd(40, '0');
const HEAD = sha('c0ffee');
const TREE = sha('7ee');
const DOCS_TREE = sha('d0c5');
const FILES = {
  'README.md': { sha: sha('a1'), text: '# Notes\n\nKept in **meditor**.\n\n- [ ] read the guide\n' },
  'docs/guide.md': { sha: sha('b2'), text: '# Guide\n\nHow it goes.\n\n```js\nconst x = 1;\n```\n' },
  'docs/notes.txt': { sha: sha('c3'), text: 'plain text\n' },
  // long, for the render worker: meditor's README again and again (without its images, which
  // would be fetched from raw.githubusercontent.com; the <picture>'s are never chosen)
  'docs/long.md': {
    sha: sha('d4'),
    text: '# Long\n\nSee [the guide](guide.md).\n\n<picture><source media="not all" srcset="logo-dark.png 2x, ../logo.png 1x"><img alt="logo"></picture>\n\n'
      + bigReadme(5000).replace(/!\[[^\]]*\]\([^)]*\)|<img[^>]*>/g, ''),
  },
};
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
// the commits of main that changed README.md, newest first, and its text at each (#131)
const HISTORY = {
  [sha('e3')]: { msg: 'Tidy the notes\n\nAnd say where they are kept.', text: FILES['README.md'].text, parent: sha('e2'), date: '2026-03-03T10:00:00Z' },
  [sha('e2')]: { msg: 'Add a task', text: '# Notes\n\nKept here.\n\n- [ ] read the guide\n', parent: sha('e1'), date: '2026-02-02T10:00:00Z' },
  [sha('e1')]: { msg: 'Start the notes', text: '# Notes\n\nKept here.\n', parent: sha('e0'), date: '2026-01-01T10:00:00Z', added: true },
};
const commitItem = (s) => ({
  sha: s, html_url: `https://github.com/${OWNER}/${REPO}/commit/${s}`, parents: [{ sha: HISTORY[s].parent }],
  author: { login: 'smoke-user' }, commit: { message: HISTORY[s].msg, author: { name: 'Smoke Test', date: HISTORY[s].date } },
});

function treeEntries(prefix, recursive) {
  const out = [];
  if (!prefix) out.push({ path: 'docs', mode: '040000', type: 'tree', sha: DOCS_TREE });
  // (the directories below docs/ that files added by a check are in, as GitHub lists them)
  if (!prefix && recursive) {
    const dirs = new Set(Object.keys(FILES).flatMap((p) => p.split('/').slice(0, -1).map((_, k, a) => a.slice(0, k + 1).join('/'))));
    for (const d of [...dirs].filter((x) => x.includes('/')).sort()) out.push({ path: d, mode: '040000', type: 'tree', sha: sha(`d1${d.length}`) });
  }
  for (const [path, f] of Object.entries(FILES)) {
    const inDir = prefix ? path.startsWith(prefix + '/') : true;
    if (!inDir) continue;
    const rel = prefix ? path.slice(prefix.length + 1) : path;
    if (!recursive && rel.includes('/')) continue;
    out.push({ path: rel, mode: '100644', type: 'blob', sha: f.sha, size: Buffer.byteLength(f.text) });
  }
  return out;
}

/** Answers one API request ({method, path (decoded, with query), body}): [status, json]. */
function github(req, origin) {
  const R = `/repos/${OWNER}/${REPO}`;
  const { method, path, body } = req;
  const [p, q = ''] = path.split('?');
  const query = new URLSearchParams(q);
  const fresh = () => sha(`f${(api.made = (api.made || 0) + 1)}`);
  if (method === 'GET' && p === '/user') return [200, { login: 'smoke-user', id: 1, name: 'Smoke Test', avatar_url: `${origin}/icons/icon-192.png?u=1` }];
  if (method === 'GET' && p === '/user/repos') return [200, []]; // (the open… dialog's list)
  if (method === 'GET' && p === R) {
    return [200, {
      name: REPO, full_name: `${OWNER}/${REPO}`, owner: { login: OWNER }, private: api.private, visibility: api.private ? 'private' : 'public',
      default_branch: 'main', permissions: { admin: false, push: true, pull: true }, fork: false, description: 'smoke', pushed_at: '2026-01-01T00:00:00Z',
    }];
  }
  // a private repository, to someone GitHub does not show it to
  if (method === 'GET' && p === `/repos/${OWNER}/secret`) return [404, { message: 'Not Found' }];
  if (method === 'GET' && p === `${R}/branches`) return [200, [{ name: 'main', commit: { sha: HEAD } }]];
  if (method === 'GET' && p === `${R}/git/trees/main` && query.get('recursive') === '1') return [200, { sha: TREE, truncated: false, tree: treeEntries('', true) }];
  if (method === 'GET' && p === `${R}/git/trees/${TREE}`) return [200, { sha: TREE, truncated: false, tree: treeEntries('', false) }];
  if (method === 'GET' && p === `${R}/git/trees/${DOCS_TREE}`) return [200, { sha: DOCS_TREE, truncated: false, tree: treeEntries('docs', false) }];
  if (method === 'GET' && p.startsWith(`${R}/contents/`) && query.get('ref') === 'main') {
    const f = FILES[p.slice(`${R}/contents/`.length)];
    if (!f) return [404, { message: 'Not Found' }];
    const path = p.slice(`${R}/contents/`.length);
    return [200, { type: 'file', name: path.split('/').pop(), path, sha: f.sha, size: Buffer.byteLength(f.text), encoding: 'base64', content: b64(f.text) }];
  }
  // a file's text by its blob sha (a LaTeX file's \input's, src/ui/texincludes.js)
  if (method === 'GET' && p.startsWith(`${R}/git/blobs/`)) {
    const f = Object.values(FILES).find((x) => x.sha === p.slice(`${R}/git/blobs/`.length));
    if (!f) return [404, { message: 'Not Found' }];
    return [200, { sha: f.sha, size: Buffer.byteLength(f.text), encoding: 'base64', content: b64(f.text) }];
  }
  if (method === 'GET' && p === `${R}/git/ref/heads/main`) return [200, { ref: 'refs/heads/main', object: { type: 'commit', sha: HEAD } }];
  if (method === 'GET' && p === `${R}/git/commits/${HEAD}`) return [200, { sha: HEAD, tree: { sha: TREE }, parents: [] }];
  if (method === 'POST' && p === `${R}/git/blobs`) {
    if (body?.encoding !== 'base64' || typeof body.content !== 'string') return [422, { message: 'Invalid blob' }];
    return [201, { sha: fresh() }];
  }
  if (method === 'POST' && p === `${R}/git/trees`) {
    if (body?.base_tree !== TREE || !Array.isArray(body.tree)) return [422, { message: 'Invalid tree' }];
    return [201, { sha: fresh() }];
  }
  if (method === 'POST' && p === `${R}/git/commits`) {
    if (!body?.message || !body.tree || body.parents?.[0] !== HEAD) return [422, { message: 'Invalid commit' }];
    const s = fresh();
    api.commit = s;
    return [201, { sha: s, html_url: `https://github.com/${OWNER}/${REPO}/commit/${s}`, tree: { sha: body.tree } }];
  }
  if (method === 'PATCH' && p === `${R}/git/refs/heads/main`) {
    if (body?.sha !== api.commit || body.force !== false) return [422, { message: 'Update is not a fast forward' }];
    return [200, { ref: 'refs/heads/main', object: { type: 'commit', sha: body.sha } }];
  }
  // README.md's history on main (#131): two pages, its oldest commit the one that added it
  if (method === 'GET' && p === `${R}/commits` && query.get('path') === 'README.md' && query.get('sha') === 'main') {
    if (api.historyError) return api.historyError;
    const shas = Object.keys(HISTORY);
    if (query.get('page') === '2') return [200, shas.slice(2).map(commitItem)];
    return [200, shas.slice(0, 2).map(commitItem), { link: `<https://api.github.com${R}/commits?path=README.md&sha=main&per_page=30&page=2>; rel="next"` }];
  }
  if (method === 'GET' && p.startsWith(`${R}/commits/`) && HISTORY[p.slice(`${R}/commits/`.length)]) {
    const s = p.slice(`${R}/commits/`.length);
    return [200, { ...commitItem(s), files: [{ filename: 'README.md', status: HISTORY[s].added ? 'added' : 'modified' }] }];
  }
  if (method === 'GET' && p === `${R}/contents/README.md` && HISTORY[query.get('ref')]) {
    const t = HISTORY[query.get('ref')].text;
    return [200, { type: 'file', name: 'README.md', path: 'README.md', sha: sha(`b${query.get('ref').slice(0, 2)}`), size: Buffer.byteLength(t), encoding: 'base64', content: b64(t) }];
  }
  return [404, { message: 'Not Found (not mocked)' }];
}
const api = { calls: [], unmocked: [], made: 0, commit: null, hold: null, holdReads: null, private: false, historyError: null }; // (hold: a promise the API's writes wait for; holdReads(path): one its reads wait for; historyError: [status, json] for README.md's commits)
// a check that leaves the page with changes it asks about (beforeunload) sets `accept`
const leaving = { accept: false };

// ---------------------------------------------------------------- the run

const checks = [];
const held = new Map(); // a path of the site: a promise its request waits for
let cdp;
let site;
// a 1×1 transparent PNG, base64 (Fetch.fulfillRequest takes the body so)
const PIXEL_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
const otherSites = new Set(); // origins of their own some checks serve the site at too
const problems = []; // what went wrong in the page since the last check took them

function take() {
  const p = problems.splice(0);
  for (const m of site?.missing.splice(0) || []) p.push(`404 from the site: ${m}`);
  for (const u of api.unmocked.splice(0)) p.push(`API request not mocked: ${u}`);
  return [...new Set(p)];
}

async function screenshot(name) {
  if (!OUT || !cdp) return;
  try {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
    mkdirSync(OUT, { recursive: true });
    writeFileSync(join(OUT, `${name.replace(/[^a-z0-9]+/gi, '-')}.png`), Buffer.from(data, 'base64'));
  } catch { /* no screenshot then */ }
}

/**
 * Runs one check: PASS, or FAIL with why (and a screenshot). One whose `needs` (the names
 * before the colon) failed is skipped, and counts as failed: it would only time out.
 */
async function check(name, fn, needs = []) {
  const t = Date.now();
  take(); // what earlier checks left is theirs
  const blocked = needs.filter((n) => checks.some(([c, ok]) => !ok && c.startsWith(`${n}:`)));
  if (blocked.length) {
    checks.push([name, false]);
    log(`SKIP ${name} (as ${blocked.join(', ')} failed)`);
    return;
  }
  try {
    await fn();
    const p = take();
    if (p.length) throw new Error(p.join('\n'));
    checks.push([name, true]);
    log(`PASS ${name} (${Date.now() - t} ms)`);
  } catch (e) {
    checks.push([name, false]);
    log(`FAIL ${name} (${Date.now() - t} ms)`);
    for (const p of [e?.message || e, ...take()]) for (const line of String(p).split('\n')) log(`    ${line}`);
    await screenshot(name);
  }
}

function assert(ok, msg) { if (!ok) throw new Error(msg); }

/** Takes out of `problems` those a check caused on purpose (matching `re`); returns how many. */
function expectProblems(re) {
  let n = 0;
  for (let i = problems.length - 1; i >= 0; i--) {
    if (re.test(problems[i])) {
      problems.splice(i, 1);
      n++;
    }
  }
  return n;
}

async function evaluate(expression) {
  const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(`in the page: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
  return r.result.value;
}

/** Polls `expression` in the page until it is truthy; returns its value. */
async function waitFor(what, expression, ms = WAIT) {
  const until = Date.now() + ms;
  let last;
  for (;;) {
    try { last = await evaluate(expression); } catch (e) { last = e; }
    if (last && !(last instanceof Error)) return last;
    // the page threw: what it waits for is not coming
    const thrown = problems.find((p) => p.startsWith('exception: '));
    if (thrown) throw new Error(`while waiting for ${what}, the page threw`);
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}${last instanceof Error ? ` (${last.message})` : ''}; ${await pageState()}`);
    await sleep(50);
  }
}

/** What a check that timed out may want to know of the page: focus, messages, dialogs, storage. */
async function pageState() {
  const said = (id) => `(() => { const e = document.getElementById(${JSON.stringify(id)}); return e && !e.hidden ? e.textContent.trim().slice(0, 160) : ''; })()`;
  const state = await Promise.race([
    evaluate(`JSON.stringify({
      focus: document.activeElement ? document.activeElement.tagName + (document.activeElement.id ? '#' + document.activeElement.id : '') + (document.activeElement.className ? '.' + String(document.activeElement.className).split(' ').join('.') : '') : null,
      status: ${said('status')}, banner: ${said('banner')}, toast: ${said('toast')},
      dialogs: [...document.querySelectorAll('dialog[open]')].map((d) => d.id),
      storage: (() => { try { let n = 0; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); n += k.length + (localStorage.getItem(k) || '').length; } return localStorage.length + ' keys, ' + Math.round(n / 1024) + ' K chars'; } catch (e) { return String(e); } })(),
    })`),
    sleep(2000).then(() => 'no answer'),
  ]).catch((e) => e.message);
  return `the page: ${state}`;
}

/** Waits until no request of the page has been in flight for `quiet` ms. */
const inflight = new Map(); // requestId: { url, loader }
let lastNet = Date.now();
async function settle(quiet = 300, ms = WAIT) {
  const until = Date.now() + ms;
  while (inflight.size || Date.now() - lastNet < quiet) {
    if (Date.now() > until) throw new Error(`the page kept loading: ${[...inflight.values()].map((r) => r.url).join(', ')}`);
    await sleep(25);
  }
}

async function navigate(url) {
  await cdp.send('Page.navigate', { url: 'about:blank' });
  await cdp.send('Page.navigate', { url });
  // (an address that names no document may come to name the tab restored in front)
  const at = url.includes('#') ? 'location.href' : `location.href.replace(/#.*$/, '')`;
  await waitFor(`${url} to load`, `document.readyState === 'complete' && ${at} === ${JSON.stringify(url)}`);
}

async function key(k, { ctrl = false, shift = false } = {}) {
  const map = {
    Enter: [13, 'Enter', '\r'], a: [65, 'KeyA', 'a'], p: [80, 'KeyP', 'p'], r: [82, 'KeyR', 'r'], s: [83, 'KeyS', 's'], z: [90, 'KeyZ', 'z'], ArrowLeft: [37, 'ArrowLeft', ''], ArrowRight: [39, 'ArrowRight', ''],
    PageUp: [33, 'PageUp', ''], PageDown: [34, 'PageDown', ''], ArrowDown: [40, 'ArrowDown', ''], ArrowUp: [38, 'ArrowUp', ''], End: [35, 'End', ''], Home: [36, 'Home', ''], Escape: [27, 'Escape', ''],
    '/': [191, 'Slash', '/'], '?': [191, 'Slash', '?'], ' ': [32, 'Space', ' '], n: [78, 'KeyN', 'n'], F5: [116, 'F5', ''],
  };
  const [code, phys, text] = map[k];
  const modifiers = (ctrl ? 2 : 0) | (shift ? 8 : 0);
  await cdp.send('Input.dispatchKeyEvent', { type: ctrl || !text ? 'rawKeyDown' : 'keyDown', key: k, code: phys, windowsVirtualKeyCode: code, modifiers, ...(ctrl || !text ? {} : { text }) });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: phys, windowsVirtualKeyCode: code, modifiers });
}

/** Types `text` at the end of the editor (or over all of it). */
async function typeInEditor(text, { replace = false } = {}) {
  await evaluate(`(() => { const t = document.getElementById('src'); t.focus(); ${replace ? 't.select()' : 't.setSelectionRange(t.value.length, t.value.length)'}; })()`);
  await cdp.send('Input.insertText', { text });
}

// a LaTeX file (added to the repository by its check)
const PAPER = String.raw`\documentclass{article}
\usepackage{graphicx}
\newcommand{\R}{\mathbb{R}}
\title{A Paper}
\begin{document}
\maketitle
\section{Intro}\label{sec:intro}
See Section~\ref{sec:method}; $x \in \R$.
\subsection{Detail}
\begin{equation}\label{eq:one}
  E = mc^2
\end{equation}
\section{Method}\label{sec:method}
\begin{figure}
\centering
\includegraphics[width=0.5\textwidth]{plot}
\caption{A plot.}
\end{figure}
As in~\eqref{eq:one}.
\end{document}
`;

// a LaTeX main file and the chapters it includes (added to the repository by its check):
// \input'd, \include'd, and one \input'd by a chapter (from the main file's directory, as TeX);
// a package of its own (\usepackage'd: xparse, @ in names) and a standard one (no file)
const THESIS = {
  'docs/thesis.tex': String.raw`\documentclass{article}
\usepackage{amsmath}
\usepackage{thesismacros}
\newcommand{\project}{meditor}
\begin{document}
\section{Overview}\label{sec:overview}
See Section~\ref{sec:method} on \project.
\input{chapters/intro}
\include{chapters/method}
\section{Conclusion}
Back to Section~\ref{sec:intro}.
\bibliographystyle{plain}
\bibliography{refs}
\end{document}
`,
  'docs/chapters/intro.tex': String.raw`\section{Introduction}\label{sec:intro}
Intro text about \project.
`,
  'docs/chapters/method.tex': String.raw`\section{Method}\label{sec:method}
Method text, \Tool* and \Tool[v2] at \Uni, in $\Prob(\set{x})$.
As in~\cite{lengal21} and~\cite{abdulla19}.
\input{chapters/nested/detail}
`,
  'docs/chapters/nested/detail.tex': String.raw`\subsection{Detail}
Detail text.
`,
  'docs/thesismacros.sty': String.raw`\NeedsTeXFormat{LaTeX2e}
\ProvidesPackage{thesismacros}[2026/12/10]
\RequirePackage{xparse}
\NewDocumentCommand{\Tool}{s o}{\IfBooleanTF{#1}{TOOL}{Tool}\IfValueT{#2}{ #2}}
\NewDocumentCommand{\set}{m}{\{#1\}}
\def\th@uni{Brno}
\def\th@prob{\mathbb{P}}
\newcommand{\Uni}{\th@uni}
\newcommand{\Prob}{\th@prob}
Text of the package, never shown.
\endinput
`,
  // its bibliography (\bibliography{refs}): two entries cited, one not
  'docs/refs.bib': String.raw`@article{lengal21, author = {Leng{\'a}l, Ond{\v r}ej and Vojnar, Tom{\'a}{\v s}},
  title = {Efficient Solving}, journal = {Formal Methods}, volume = 58, pages = {12--34}, year = 2021, doi = {10.1007/abc}}
@inproceedings{abdulla19, author = {Abdulla, Parosh Aziz}, title = {Chain-Free Constraints}, booktitle = {TACAS}, year = 2019}
@misc{uncited, title = {Never Cited}}
`,
};

// a LaTeX file with a TikZ picture (added to the repository by its check): a DFA in a file of
// its own, \input in a figure (TeX tries automaton.tikz.tex first: no such file)
const AUTOMATON = {
  'docs/automaton.tex': String.raw`\documentclass{article}
\usepackage{tikz}
\usetikzlibrary{automata,positioning}
\tikzset{every state/.style={fill=blue!10}}
\begin{document}
\section{Automata}
\begin{figure}
\centering
\input{figs/aut.tikz}
\caption{A DFA for words ending in b.}\label{fig:dfa}
\end{figure}
Figure~\ref{fig:dfa} is drawn.
\end{document}
`,
  'docs/figs/aut.tikz': String.raw`\begin{tikzpicture}[->, >=stealth, shorten >=1pt, auto, node distance=2.5cm, semithick]
  \node[state, initial] (q0) {$q_0$};
  \node[state] (q1) [right=of q0] {$q_1$};
  \node[state, accepting] (q2) [right=of q1] {$q_2$};
  \path (q0) edge node {$a$} (q1)
        (q1) edge [bend left] node {$b$} (q2)
        (q2) edge [bend left] node {$a$} (q1)
        (q0) edge [loop above] node {$b$} ()
        (q2) edge [loop above] node {$b$} ();
\end{tikzpicture}
`,
};

// the file the fake launch opens (a .jimd: a deck by its name alone)
const LAUNCHED = '# A talk\n\nIts first slide.\n';

// the source's typography in its settings' menu, as it is by default (src/ui/srcmenu.js)
const TYPO_ITEMS = ['text size: 12 pixels=false', 'text size: 13.5 pixels=true', 'text size: 15 pixels=false', 'text size: 17 pixels=false', 'text size: 20 pixels=false']
  .map((i) => `menuitemradio:${i}`).concat('menuitemcheckbox:proportional font=false',
    ['line width: the panel\u2019s width=true', 'line width: 100 characters=false', 'line width: 80 characters=false', 'line width: 72 characters=false'].map((i) => `menuitemradio:${i}`)).join();

// In the page: the text once a paste is in, which may be a moment after the paste event (the
// first formatted paste waits for htmlmd.js to load).
const PASTED = `async (t, before) => {
  for (let i = 0; i < 100 && t.value === before; i++) await new Promise((r) => setTimeout(r, 20));
  return t.value;
}`;

// The modules loaded on first use (a deck, vim, a formatted paste, an export), not at start.
const LATER = ['jimbeamer.js', 'vim.js', 'htmlmd.js', 'export.js', 'ui/draftexport.js', 'transfer.js', 'ui/filehistory.js', 'filehistory.js', 'ui/present.js', 'present.js',
  'latex.js', 'latexwords.js', 'tikz.js'];
const draftKey = (path) => `meditor:draft:${OWNER}/${REPO}@main:${path}`;

async function main() {
  log(`building the site as pages.yml does`);
  const dir = buildSite();
  site = await serve(dir);
  server = site.srv;
  const origin = site.origin;
  log(`serving ${dir} at ${origin}`);
  const ws = await launchChrome();
  cdp = new CDP(ws);
  await cdp.open();

  // what goes wrong in the page
  cdp.on('Runtime.exceptionThrown', (e) => problems.push(`exception: ${e.exceptionDetails.exception?.description || e.exceptionDetails.text}`));
  cdp.on('Runtime.consoleAPICalled', (e) => {
    if (e.type === 'error' || e.type === 'assert') problems.push(`console.${e.type}: ${e.args.map((a) => a.value ?? a.description ?? '').join(' ')}`);
  });
  cdp.on('Log.entryAdded', ({ entry }) => {
    if (entry.source === 'security' || entry.source === 'violation' || entry.level === 'error') {
      problems.push(`${entry.source} ${entry.level}: ${entry.text}${entry.url ? ` (${entry.url})` : ''}`);
    }
  });
  // every file of the site the page loads
  const local = (u) => u.startsWith(origin + '/');
  const loaded = [];
  cdp.on('Network.requestWillBeSent', (e) => {
    lastNet = Date.now();
    // (a worker's script: the page's target sees it asked for, only the worker's sees it arrive)
    if (e.type === 'Script' && e.initiator?.type === 'other') return;
    inflight.set(e.requestId, { url: e.request.url, loader: e.loaderId });
  });
  const done = (e) => { inflight.delete(e.requestId); lastNet = Date.now(); };
  // a page navigated away from: what it had asked for is not coming, and (loaded while the
  // next was on its way) is not always said to have finished or failed
  cdp.on('Page.frameNavigated', ({ frame }) => {
    if (frame.parentId) return;
    for (const [id, r] of inflight) if (r.loader !== frame.loaderId) inflight.delete(id);
  });
  cdp.on('Network.loadingFinished', done);
  cdp.on('Network.loadingFailed', (e) => {
    done(e);
    if (!e.canceled && e.type !== 'Fetch' && e.errorText !== 'net::ERR_ABORTED') problems.push(`failed to load (${e.type}): ${e.errorText}`);
  });
  cdp.on('Network.responseReceived', ({ response, type }) => {
    if (!local(response.url)) return;
    loaded.push({ url: response.url.slice(origin.length), status: response.status, type, mime: response.mimeType });
    if (response.status !== 200 && response.status !== 304) problems.push(`${type} ${response.url.slice(origin.length)}: HTTP ${response.status}`);
  });
  // the network: the site goes through, api.github.com is the fake, anything else is refused
  cdp.on('Fetch.requestPaused', async ({ requestId, request }) => {
    const url = new URL(request.url);
    try {
      if (url.origin === origin || otherSites.has(url.origin)) {
        await held.get(url.pathname);
        await cdp.send('Fetch.continueRequest', { requestId });
        return;
      }
      // a public repository's images are <img>s at raw.githubusercontent.com: the fake
      // repository's get a pixel (so that one requested late, as the page re-renders, is not
      // taken for a leak by the next check); anything else there is still one
      if (url.origin === 'https://raw.githubusercontent.com' && request.method === 'GET'
        && url.pathname.startsWith(`/${OWNER}/${REPO}/`) && /\.(png|jpe?g|gif|svg|webp)$/i.test(url.pathname)) {
        await cdp.send('Fetch.fulfillRequest', {
          requestId, responseCode: 200, body: PIXEL_PNG,
          responseHeaders: [{ name: 'Content-Type', value: 'image/png' }, { name: 'Cache-Control', value: 'no-store' }],
        });
        return;
      }
      if (url.origin !== 'https://api.github.com') {
        problems.push(`request outside the site and the API: ${request.method} ${request.url}`);
        await cdp.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
        return;
      }
      const cors = [
        { name: 'Access-Control-Allow-Origin', value: '*' },
        { name: 'Access-Control-Expose-Headers', value: 'ETag, Link, X-RateLimit-Remaining, X-RateLimit-Reset' },
      ];
      if (request.method === 'OPTIONS') {
        await cdp.send('Fetch.fulfillRequest', {
          requestId, responseCode: 204, body: '',
          responseHeaders: [...cors, { name: 'Access-Control-Allow-Methods', value: 'GET, POST, PATCH, PUT, DELETE' },
            { name: 'Access-Control-Allow-Headers', value: 'Authorization, Content-Type, Accept, If-None-Match, X-GitHub-Api-Version' }],
        });
        return;
      }
      let body;
      try { body = request.postData ? JSON.parse(request.postData) : undefined; } catch { body = request.postData; }
      const path = decodeURIComponent(url.pathname) + url.search;
      if (api.hold && request.method !== 'GET') { api.waiting = true; await api.hold; }
      if (api.holdReads && request.method === 'GET') await api.holdReads(path);
      const auth = request.headers.Authorization || request.headers.authorization;
      let [status, json, extra = {}] = auth === 'Bearer smoke-fake-token' ? github({ method: request.method, path, body }, origin)
        : [401, { message: 'Bad credentials' }];
      // a repository and a file list have ETags, as GitHub's: asked for with the one it has,
      // nothing changed, the page gets a 304, without a body (#132)
      const headers = [...cors, { name: 'Content-Type', value: 'application/json; charset=utf-8' }, ...Object.entries(extra).map(([name, value]) => ({ name, value }))];
      if (request.method === 'GET' && status === 200 && /^\/repos\/[^/]+\/[^/]+(\/git\/trees\/[^/?]+\?recursive=1)?$/.test(path)) {
        const etag = `W/"${createHash('sha1').update(JSON.stringify(json)).digest('hex')}"`;
        headers.push({ name: 'ETag', value: etag });
        if ((request.headers['If-None-Match'] || request.headers['if-none-match']) === etag) status = 304;
      }
      api.calls.push({ method: request.method, path, body, status });
      if (status === 404) api.unmocked.push(`${request.method} ${path}`);
      await cdp.send('Fetch.fulfillRequest', {
        requestId, responseCode: status, responseHeaders: headers,
        body: status === 304 ? '' : b64(JSON.stringify(json)),
      });
    } catch (e) {
      problems.push(`mock: ${e.message}`);
    }
  });

  cdp.on('Page.javascriptDialogOpening', (e) => {
    if (e.type === 'beforeunload' && leaving.accept) cdp.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
    else {
      problems.push(`a dialog the page opened: ${e.type} ${e.message}`);
      // (a failure all the same; but left open, it holds up every navigation after it, and
      // one check's failure becomes every later one's)
      if (e.type === 'beforeunload') cdp.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
    }
  });
  for (const d of ['Runtime', 'Log', 'Network', 'Page']) await cdp.send(`${d}.enable`);
  await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
  await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  // securitypolicyviolation events, on every document (a script CDP adds is not the page's,
  // so the policy does not stop it)
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `addEventListener('securitypolicyviolation', (e) => console.error('CSP violation: ' + e.violatedDirective + ' ' + (e.blockedURI || '') + ' ' + (e.sourceFile || '') + ':' + e.lineNumber), true);`,
  });
  // every toast the page shows, in window.smokeToasts: a check can look for one that a later
  // toast has already replaced
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    // (watched from the moment the parser adds #toast: the page's modules can show one before
    // DOMContentLoaded, when the service worker serves them at once)
    source: `window.smokeToasts = []; (() => {
      const watch = (t) => new MutationObserver(() => { if (!t.hidden && t.textContent) window.smokeToasts.push(t.textContent); }).observe(t, { childList: true, characterData: true, subtree: true, attributes: true });
      const parsing = new MutationObserver(() => {
        const t = document.getElementById('toast');
        if (!t) return;
        parsing.disconnect();
        watch(t);
      });
      parsing.observe(document, { childList: true, subtree: true });
    })();`,
  });
  // ?noworker: a browser that cannot start the render worker (src/ui/preview.js)
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `if (location.search === '?noworker') window.Worker = function () { throw new TypeError('no module workers here'); };`,
  });
  // Files on "this computer": real FileSystemFileHandles of the origin private file system
  // (so that the page can keep them in IndexedDB, as it does a file's from a disk), its "disk",
  // with window.smokeDisk to look at and change it: the text last written by the page
  // (`text`), how many times (`writes`), how many times it asked for permission to write
  // (`asked`: a handle has it from then on, in this document; a new one, after a reload, has
  // not), and how many times the save dialog was shown (`picked`; showSaveFilePicker is a fake
  // that picks notes.md). On /?launch, the installed app launched with a file from the
  // operating system: a fake launch queue hands the page talk.jimd (what Chrome gives an app
  // with manifest "file_handlers"), its text LAUNCHED.
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `if (window.FileSystemFileHandle && navigator.storage?.getDirectory) {
      const disk = window.smokeDisk = { text: null, writes: 0, asked: 0, picked: 0, pickedName: null };
      const createWritable = FileSystemFileHandle.prototype.createWritable;
      FileSystemHandle.prototype.queryPermission = async function () { return disk.asked ? 'granted' : 'prompt'; };
      FileSystemHandle.prototype.requestPermission = async function () { disk.asked++; return 'granted'; };
      FileSystemFileHandle.prototype.createWritable = async function (...a) {
        const w = await createWritable.apply(this, a);
        const chunks = [];
        const write = w.write.bind(w);
        const close = w.close.bind(w);
        w.write = (d) => { chunks.push(d); return write(d); };
        w.close = async () => {
          if (disk.slow) await new Promise((r) => setTimeout(r, disk.slow)); // (a slow disk: smokeDisk.slow ms)
          await close();
          disk.text = await new Blob(chunks).text();
          disk.writes++;
        };
        return w;
      };
      const dir = () => navigator.storage.getDirectory();
      disk.file = async (name) => (await dir()).getFileHandle(name, { create: true });
      // (as another program writes it)
      disk.put = async (name, text) => { const w = await createWritable.call(await disk.file(name)); await w.write(text); await w.close(); };
      disk.read = async (name) => (await (await (await dir()).getFileHandle(name)).getFile()).text();
      disk.remove = async (name) => (await dir()).removeEntry(name);
      Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, writable: true, value: async (o) => {
        disk.picked++;
        disk.pickedName = o?.suggestedName ?? null;
        return disk.file('notes.md');
      } });
      if (location.search === '?launch') {
        disk.text = ${JSON.stringify(LAUNCHED)};
        Object.defineProperty(window, 'launchQueue', { configurable: true, value: {
          setConsumer(fn) {
            disk.put('talk.jimd', disk.text).then(() => disk.file('talk.jimd'))
              .then((h) => fn({ targetURL: location.href, files: [h] }), (e) => console.error('smoke: ' + e));
          },
        } });
      }
    }`,
  });

  // 1 ----------------------------------------------------------------
  await check('boot: no exceptions, console errors or CSP violations; every file loads', async () => {
    await navigate(`${origin}/`);
    await waitFor('the scratchpad to render', `document.querySelector('#preview [data-line]') && document.getElementById('docPath').textContent === 'scratchpad'`);
    await settle();
    const scripts = loaded.filter((l) => l.type === 'Script');
    assert(scripts.some((s) => s.url === '/src/main.js') && scripts.some((s) => s.url === '/src/ui.js'), `the modules were not loaded: ${scripts.map((s) => s.url).join(' ')}`);
    assert(loaded.some((l) => l.type === 'Stylesheet' && l.url === '/src/app.css'), 'app.css was not loaded');
    for (const l of loaded) {
      assert(l.status === 200, `${l.url}: HTTP ${l.status}`);
      if (l.type === 'Script') assert(l.mime === 'text/javascript', `${l.url} served as ${l.mime}`);
    }
    // what only some documents and actions need is loaded on first use, not at start (#132)
    const early = scripts.filter((s) => LATER.some((f) => s.url === `/src/${f}`)).map((s) => s.url);
    assert(!early.length, `loaded at start, though only wanted later: ${early.join(' ')}`);
    // the styles: app.css, and print.css for print only; a deck's not yet
    const sheets = await evaluate(`[...document.styleSheets].map((s) => new URL(s.href).pathname + (s.media.mediaText ? ' ' + s.media.mediaText : '')).join()`);
    assert(sheets === '/src/app.css,/src/print.css print', `the style sheets at start: ${sheets}`);
    // Trusted Types are enforced (index.html's CSP): a plain string is refused by an HTML sink
    // and by a worker's script URL, and the violation is reported, so that a sink missed by
    // src/ui/html.js fails a check here; no other policy can be made
    const tt = await evaluate(`(() => {
      const r = [];
      try { document.createElement('div').innerHTML = '<b>x</b>'; r.push('innerHTML allowed'); } catch (e) { r.push(e.name); }
      try { new Worker('src/render-worker.js', { type: 'module' }).terminate(); r.push('Worker allowed'); } catch (e) { r.push(e.name); }
      try { trustedTypes.createPolicy('other', {}); r.push('policy allowed'); } catch (e) { r.push(e.name); }
      return r.join();
    })()`);
    assert(tt === 'TypeError,TypeError,TypeError', `Trusted Types not enforced: ${tt}`);
    await sleep(100);
    const reported = expectProblems(/TrustedHTML|TrustedScriptURL|trusted-types|Trusted Type/);
    assert(reported >= 2, `the Trusted Types violations were not reported (${reported})`);
    log(`    ${scripts.length} modules, ${loaded.length} files of the site loaded`);
  });

  // 2 ----------------------------------------------------------------
  await check('the toolbar is one row at 1280 px, as on a laptop (#130)', async () => {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    try {
      const rows = await waitFor('the toolbar laid out', `(() => {
        const tops = new Set([...document.querySelectorAll('.toolbar button')].filter((b) => b.offsetWidth)
          .map((b) => Math.round(b.getBoundingClientRect().top)));
        return innerWidth === 1280 && tops.size ? [...tops] : null;
      })()`);
      assert(rows.length === 1, `the toolbar's buttons are on ${rows.length} rows (tops ${rows.join(', ')})`);
      // and still with "equal widths" shown (the panels made uneven), and "present" (a deck)
      const also = await evaluate(`(() => {
        const bs = ['equalWidths', 'present'].map((id) => document.getElementById(id));
        const was = bs.map((b) => b.hidden);
        for (const b of bs) b.hidden = false;
        const tops = new Set([...document.querySelectorAll('.toolbar button')].filter((x) => x.offsetWidth).map((x) => Math.round(x.getBoundingClientRect().top)));
        bs.forEach((b, i) => { b.hidden = was[i]; });
        return [...tops];
      })()`);
      assert(also.length === 1, `with "equal widths" and "present" shown, the toolbar's buttons are on ${also.length} rows (tops ${also.join(', ')})`);
      // (its icons say what they are)
      const unnamed = await evaluate(`[...document.querySelectorAll('.toolbar button')].filter((b) => !(b.getAttribute('aria-label') || b.textContent.trim())).map((b) => b.outerHTML.slice(0, 60))`);
      assert(!unnamed.length, `toolbar buttons without a name: ${unnamed.join(' ')}`);
    } finally {
      await cdp.send('Emulation.clearDeviceMetricsOverride');
    }
  }, ['boot']);

  // 3 ----------------------------------------------------------------
  await check('scratchpad: typed Markdown renders (data-line blocks, heading, highlighted code, task list)', async () => {
    const md = '# Smoke heading\n\nSome *text*.\n\n```js\nconst answer = 42; // yes\n```\n\n- [ ] a task\n- [x] done\n';
    await typeInEditor(md, { replace: true });
    await waitFor('the heading', `document.querySelector('#preview h1')?.textContent.includes('Smoke heading')`);
    const r = await waitFor('the rendered page', `(() => {
      const p = document.getElementById('preview');
      const r = {
        blocks: p.querySelectorAll(':scope > [data-line]').length,
        code: p.querySelectorAll('pre [class^="pl-"]').length,
        tasks: p.querySelectorAll('li.task-list-item input[type=checkbox]').length,
        checked: p.querySelectorAll('li.task-list-item input[type=checkbox]:checked').length,
      };
      return r.blocks >= 4 && r.code && r.tasks === 2 ? r : null;
    })()`);
    assert(r.checked === 1, `${r.checked} task boxes ticked, not 1`);
    assert(await evaluate(`!document.getElementById('share').hidden && document.getElementById('viewOnGh').hidden`), 'the scratchpad offers no link with its text, or one to GitHub');
    await waitFor('the scratchpad to be stored', `(localStorage.getItem('meditor:scratch') || '').includes('Smoke heading')`);
  }, ['boot']); // (in the page boot opened)

  // 3a ---------------------------------------------------------------
  await check('maths: $…$ and $$…$$ are MathML, laid out by the browser in Latin Modern Math', async () => {
    await typeInEditor('Inline $x_1^2 + \\frac{a}{b}$ and\n\n$$\n\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}\n$$\n', { replace: true });
    await waitFor('the maths', `document.querySelectorAll('#preview math').length === 2`);
    await evaluate(`document.fonts.load('16px "Latin Modern Math"')`);
    const r = await waitFor('the maths laid out', `(() => {
      const box = (el) => { const b = el.getBoundingClientRect(); return { w: b.width, h: b.height }; };
      const [inline, block] = document.querySelectorAll('#preview math');
      const r = {
        inline: box(inline), block: box(block),
        x: box(inline.querySelector('mi')),
        frac: box(block.querySelector('mfrac')),
        sum: box(block.querySelector('munderover')),
        font: document.fonts.check('16px "Latin Modern Math"'),
        family: getComputedStyle(inline).fontFamily,
        namespace: inline.namespaceURI,
      };
      return r.font && r.inline.w > 0 ? r : null;
    })()`);
    assert(r.namespace === 'http://www.w3.org/1998/Math/MathML', `<math> is in ${r.namespace}`);
    assert(r.inline.w > 0 && r.inline.h > 0 && r.block.w > 0 && r.block.h > 0, `maths of no size: ${JSON.stringify(r)}`);
    // laid out as maths, not as text: a fraction stacks, a sum's limits go under and over it
    assert(r.frac.h > 1.5 * r.x.h, `the fraction does not stack: ${JSON.stringify(r)}`);
    assert(r.sum.h > 2 * r.x.h, `the sum's limits are not under and over it: ${JSON.stringify(r)}`);
    assert(/Latin Modern Math/.test(r.family), `the maths font is ${r.family}`);
    const font = loaded.find((l) => l.url === '/src/fonts/latinmodern-math.woff2');
    assert(font && font.status === 200, `the maths font was not loaded: ${JSON.stringify(font)}`);
    log(`    inline ${r.inline.w.toFixed(0)}×${r.inline.h.toFixed(0)}, display ${r.block.w.toFixed(0)}×${r.block.h.toFixed(0)} px`);
  }, ['scratchpad']);

  // 3a' --------------------------------------------------------------
  await check('maths copied from the preview keeps its TeX, unseen; pasted, it is $…$ and $$…$$ again', async () => {
    await typeInEditor('Inline $x_1^2 + \\frac{a}{b}$ and\n\n$$\n\\sum_{i=1}^{n} i\n$$\n', { replace: true });
    await waitFor('the maths', `document.querySelectorAll('#preview math').length === 2 && document.querySelector('#preview .math-display annotation')?.textContent === '\\\\sum_{i=1}^{n} i'`);
    const c = await evaluate(`(() => {
      const p = document.getElementById('preview');
      const shown = [...p.querySelectorAll('annotation')].map((a) => getComputedStyle(a).display + ' ' + a.getBoundingClientRect().width);
      // from inside the first formula (copied whole) to the end
      const x = p.querySelector('math mi');
      const r = document.createRange();
      r.setStart(x.firstChild, 0);
      r.setEnd(p, p.childNodes.length);
      getSelection().removeAllRanges();
      getSelection().addRange(r);
      const dt = new DataTransfer();
      const ev = new ClipboardEvent('copy', { clipboardData: dt, bubbles: true, cancelable: true });
      x.dispatchEvent(ev);
      getSelection().removeAllRanges();
      return { shown, prevented: ev.defaultPrevented, html: dt.getData('text/html'), text: dt.getData('text/plain') };
    })()`);
    assert(c.shown.length === 2 && c.shown.every((s) => s === 'none 0'), `the TeX annotations are shown: ${c.shown}`);
    assert(c.prevented, 'the copy was the browser\'s');
    assert(c.html.includes('<annotation encoding="application/x-tex">x_1^2 + \\frac{a}{b}</annotation>')
      && c.html.includes('<annotation encoding="application/x-tex">\\sum_{i=1}^{n} i</annotation>') && !c.html.includes('Inline'), `the HTML copied: ${c.html}`);
    const want = '$x_1^2 + \\frac{a}{b}$ and\n\n$$\n\\sum_{i=1}^{n} i\n$$';
    assert(c.text.trim() === want, `the text copied: ${JSON.stringify(c.text)}`);
    const pasted = await evaluate(`(() => {
      const t = document.getElementById('src');
      t.focus();
      t.select();
      const dt = new DataTransfer();
      dt.setData('text/html', ${JSON.stringify(c.html)});
      dt.setData('text/plain', 'not this');
      const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
      const before = t.value;
      t.dispatchEvent(ev);
      return ev.defaultPrevented && (${PASTED})(t, before);
    })()`);
    assert(pasted === want, `pasting the copy gave ${JSON.stringify(pasted)}`);
  }, ['scratchpad']);

  // 3a'' -------------------------------------------------------------
  await check('numbered maths: an equation\u2019s number is never over the formula, however wide its rows (1280 and 360 px)', async () => {
    const wide = String.raw`P ::= {}& PP ~\mid~ U_k[qp_1, \ldots, qp_k] ~\mid~ \texttt{for}~i~\texttt{from}~c_1~\texttt{to}~c_2~\texttt{by}~c_3~\texttt{do}~B_{p,c_1,c_2} ~\mid~ \mathit{skip}`;
    const doc = `---\ndocumentclass: article\n---\n\n@align\n${wide} \\\\\nB_{p,c_1,c_2} ::= {}& B_{p,c_1,c_2} B_{p,c_1,c_2} ~\\mid~ \\mathit{skip}\n@end align\n\n@align\nf(x) &= (x + 1)^2 \\\\\n&= x^2 + 2x + 1\n@end align\n\n@equation\n${wide.replace('{}&', '')}\n@end equation\n\n@equation\nE = mc^2\n@end equation\n`;
    await typeInEditor(doc, { replace: true });
    await waitFor('the numbered displays', `document.querySelectorAll('#preview .jb-numbered-rows').length === 2 && document.querySelectorAll('#preview .jb-numbered').length === 2`);
    await evaluate(`document.fonts.load('16px "Latin Modern Math"')`);
    // each number's box against each of its display's formula's boxes (a row's cells, or the
    // formula of an @equation); a number may be scrolled out of sight, never under the formula
    const measure = (at) => evaluate(`(() => {
      const out = [];
      const hit = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
      const ds = [...document.querySelectorAll('#preview .jb-numbered-rows, #preview .jb-numbered')];
      for (const [k, d] of ds.entries()) {
        const rows = d.matches('.jb-numbered-rows');
        const nums = [...d.querySelectorAll(rows ? '.tex-eqno > mtext' : '.jb-eqno')].map((e) => e.getBoundingClientRect());
        const parts = [...d.querySelectorAll(rows ? 'mtd:not(.tex-eqpad) > *' : 'math > semantics > :not(annotation)')].map((e) => e.getBoundingClientRect());
        if (!nums.length || !nums.every((n) => n.width > 0) || !parts.length) out.push('display ' + k + ': no number or no formula');
        for (const n of nums) for (const p of parts) if (hit(n, p)) out.push('display ' + k + ': the number at ' + Math.round(n.left) + '..' + Math.round(n.right) + ' over the formula at ' + Math.round(p.left) + '..' + Math.round(p.right));
        // one that fits: its number at the right margin
        if (d.scrollWidth <= d.clientWidth) {
          const r = d.getBoundingClientRect();
          for (const n of nums) if (Math.abs(n.right - r.right) > 2) out.push('display ' + k + ': the number at ' + Math.round(n.right) + ', not the margin ' + Math.round(r.right));
        }
      }
      return { out, scrolls: ds.map((d) => d.scrollWidth > d.clientWidth) };
    })()`).then((r) => {
      assert(!r.out.length, `at ${at}: ${r.out.join('; ')}`);
      return r;
    });
    const desk = await measure('1280 px');
    assert(!desk.scrolls[1] && !desk.scrolls[3], `at 1280 px, a narrow display scrolls: ${desk.scrolls}`);
    log(`    at 1280 px, the displays that scroll: ${desk.scrolls}`);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 360, height: 740, deviceScaleFactor: 2, mobile: true });
    try {
      await waitFor('phone width', `matchMedia('(max-width: 640px)').matches`);
      await evaluate(`document.querySelector('button[data-view="preview"]').click()`);
      await waitFor('the preview at phone width', `document.getElementById('preview').getBoundingClientRect().width > 200`);
      await settle();
      const phone = await measure('360 px');
      assert(phone.scrolls[0] && !phone.scrolls[3], `at 360 px, which displays scroll: ${phone.scrolls}`);
      log(`    at 360 px, the displays that scroll: ${phone.scrolls}`);
    } finally {
      await evaluate(`document.querySelector('button[data-view="edit"]').click()`);
      await cdp.send('Emulation.clearDeviceMetricsOverride');
    }
    await waitFor('desktop width', `!matchMedia('(max-width: 900px)').matches`);
  }, ['scratchpad']);

  // 3b ---------------------------------------------------------------
  await check('paste: a URL over selected words makes a link, formatted text becomes Markdown; Ctrl+Z undoes', async () => {
    await typeInEditor('Read the guide.\n', { replace: true });
    const paste = (html, plain) => evaluate(`(() => {
      const t = document.getElementById('src');
      const dt = new DataTransfer();
      ${html ? `dt.setData('text/html', ${JSON.stringify(html)});` : ''}
      dt.setData('text/plain', ${JSON.stringify(plain)});
      const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
      const before = t.value;
      t.dispatchEvent(ev);
      return ev.defaultPrevented && (${PASTED})(t, before);
    })()`);
    await evaluate(`(() => { const t = document.getElementById('src'); t.focus(); const i = t.value.indexOf('the guide'); t.setSelectionRange(i, i + 9); })()`);
    const linked = await paste(null, 'https://example.com/guide');
    assert(linked === 'Read [the guide](https://example.com/guide).\n', `pasting the URL gave ${JSON.stringify(linked)}`);
    await waitFor('the link in the preview', `document.querySelector('#preview a[href="https://example.com/guide"]')?.textContent === 'the guide'`);
    await evaluate(`(() => { const t = document.getElementById('src'); t.setSelectionRange(t.value.length, t.value.length); })()`);
    const rich = await paste('<h2>Copied</h2><p>with <b>bold</b></p><ul><li>a</li><li>b</li></ul>', 'Copied\nwith bold\na\nb');
    assert(rich === 'Read [the guide](https://example.com/guide).\n\n## Copied\n\nwith **bold**\n\n- a\n- b', `pasting HTML gave ${JSON.stringify(rich)}`);
    await waitFor('the pasted heading in the preview', `document.querySelector('#preview h2')?.textContent.includes('Copied') && document.querySelectorAll('#preview li').length === 2`);
    await evaluate(`document.execCommand('undo')`);
    const undone = await evaluate(`document.getElementById('src').value`);
    assert(undone === 'Read [the guide](https://example.com/guide).\n', `one undo left ${JSON.stringify(undone)}`);
  }, ['scratchpad']);

  // 3c ---------------------------------------------------------------
  await check('table: Tab pads the columns and selects the next cell; Tab in the last cell adds a row', async () => {
    await typeInEditor('| a | b |\n|-|-:|\n| one | 2 |\n', { replace: true });
    await evaluate(`(() => { const t = document.getElementById('src'); const i = t.value.indexOf('one'); t.setSelectionRange(i, i); })()`);
    const tab = async () => {
      await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
      return evaluate(`(() => { const t = document.getElementById('src'); return [t.value, t.value.slice(t.selectionStart, t.selectionEnd), document.activeElement === t]; })()`);
    };
    let [text, selected, focused] = await tab();
    assert(text === '| a   |   b |\n| --- | --: |\n| one |   2 |\n' && selected === '2' && focused, `after Tab: ${JSON.stringify([text, selected, focused])}`);
    [text, selected] = await tab();
    assert(text === '| a   |   b |\n| --- | --: |\n| one |   2 |\n|     |     |\n' && selected === '', `after the second Tab: ${JSON.stringify(text)}`);
    await waitFor('the new row in the preview', `document.querySelectorAll('#preview tbody tr').length === 2`);
  }, ['scratchpad']);

  // 3c' --------------------------------------------------------------
  await check('completion (#131): emoji after `:ta`, footnotes after `[^`, a deck\u2019s directives after `@`; Enter takes one, Esc closes; not in prose', async () => {
    const list = `(() => { const l = document.getElementById('suggest'); return l.hidden ? null : [...l.querySelectorAll('li')].map((li) => li.textContent); })()`;
    const value = `document.getElementById('src').value`;
    await typeInEditor('Note: th', { replace: true });
    await sleep(100);
    assert(await evaluate(list) === null, `prose with a colon opened the list: ${await evaluate(list)}`);
    await typeInEditor('Party :ta', { replace: true });
    await waitFor('the emoji list', `${list}?.[0] === '🌮taco'`);
    await key('ArrowDown');
    const second = (await evaluate(list))[1].replace(/^\P{L}+/u, '');
    await key('Enter');
    let text = await evaluate(value);
    assert(text === `Party :${second}:` && await evaluate(list) === null, `Enter on the second emoji gave ${JSON.stringify(text)}`);
    await waitFor('the emoji in the preview', `document.getElementById('preview').textContent.includes('Party ') && !document.getElementById('preview').textContent.includes(':${second}:')`);
    await typeInEditor('One[^a] and two[^b].\n\n[^b]: Bee\n\nMore[^', { replace: true });
    await waitFor('the footnote list', `JSON.stringify(${list}) === JSON.stringify(['^bBee'])`);
    await key('Enter');
    text = await evaluate(value);
    assert(text.endsWith('More[^b]'), `Enter on the footnote gave ${JSON.stringify(text)}`);
    // a definition begun: the footnotes used but not defined
    await typeInEditor('\n\n[^');
    await waitFor('the undefined footnotes', `${list}?.[0]?.startsWith('^a')`);
    await key('Escape');
    assert(await evaluate(list) === null && (await evaluate(value)).endsWith('\n\n[^'), 'Esc closed the list, and left the text');
    // a deck (\pausex makes the scratchpad one): its directives at a line's start
    await typeInEditor('# Frame\n\n- one\n  \\pausex\n\n@col', { replace: true });
    await waitFor('the directives', `${list}?.[0]?.startsWith('@column')`);
    await key('Enter');
    assert((await evaluate(value)).endsWith('\n@column'), `Enter on the directive gave ${JSON.stringify(await evaluate(value))}`);
  }, ['scratchpad']);

  // 3d ---------------------------------------------------------------
  await check('autocorrect: off, the attributes are set and substitutions are cancelled; typing still works', async () => {
    await typeInEditor('say "', { replace: true });
    // what Chrome on macOS does for a smart quote: select what was typed, insert over it
    const substitute = (inputType, data) => evaluate(`(() => {
      const t = document.getElementById('src');
      const p = t.selectionEnd;
      if (${JSON.stringify(inputType)} === 'insertText') t.setSelectionRange(p - 1, p);
      const ev = new InputEvent('beforeinput', { inputType: ${JSON.stringify(inputType)}, data: ${JSON.stringify(data)}, bubbles: true, cancelable: true });
      t.dispatchEvent(ev);
      const r = [ev.defaultPrevented, t.selectionStart, t.selectionEnd];
      t.setSelectionRange(p, p);
      return r;
    })()`);
    const attrs = () => evaluate(`(() => { const t = document.getElementById('src'); return [t.getAttribute('autocorrect'), t.getAttribute('writingsuggestions')]; })()`);
    let a = await attrs();
    assert(a[0] === null && a[1] === null, `on, the attributes are ${a}`);
    let r = await substitute('insertReplacementText', '“');
    assert(!r[0], 'on, insertReplacementText was cancelled');
    r = await substitute('insertText', '“');
    assert(!r[0], 'on, a substitution was cancelled');
    await evaluate(`document.getElementById('substitute').click()`);
    a = await attrs();
    assert(a[0] === 'off' && a[1] === 'false', `off, the attributes are ${a}`);
    const prefs = await evaluate(`localStorage.getItem('meditor:prefs')`);
    assert(JSON.parse(prefs || '{}').substitute === false, `the preference stored: ${prefs}`);
    r = await substitute('insertReplacementText', '“');
    assert(r[0], 'off, insertReplacementText went through');
    r = await substitute('insertText', '“');
    assert(r[0] && r[1] === 5 && r[2] === 5, `off, a substitution went through, or left the selection at ${r.slice(1)}`);
    await cdp.send('Input.insertText', { text: 'hi"' });
    const text = await evaluate(`document.getElementById('src').value`);
    assert(text === 'say "hi"', `typed with autocorrect off: ${JSON.stringify(text)}`);
    await evaluate(`document.getElementById('substitute').click()`);
    a = await attrs();
    assert(a[0] === null && a[1] === null, `on again, the attributes are ${a}`);
  }, ['scratchpad']);

  // 3c'' -------------------------------------------------------------
  await check('line numbers: each at its line’s first row, as it scrolls, changes and narrows to a phone; a click selects a line; the toggle hides them, and is kept', async () => {
    const long = 'a line that wraps, ' + 'and wraps again, '.repeat(14) + 'to its end.';
    await typeInEditor(Array.from({ length: 150 }, (_, i) => (i % 5 === 2 ? `${i + 1} ${long}` : `line ${i + 1}`)).join('\n'), { replace: true });
    const frames = () => evaluate(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`);
    // the numbers in sight against where the highlighted copy (laid out like the textarea)
    // draws each line's first row: number k on line k's, within a pixel, and none missing
    const aligned = async (what) => {
      // (a frame first: a resize is the ResizeObserver's word, and the gutter's settling begun,
      // only in the frame after the layout changed; checked before, the numbers are measured
      // hidden and not yet drawn again)
      await frames();
      await waitFor(`the numbers ${what}`, `!document.querySelector('.lngutter.settling')`);
      await frames();
      const r = await evaluate(`(() => {
        const ta = document.getElementById('src');
        const view = ta.getBoundingClientRect();
        const rows = [...document.querySelectorAll('#srcHlText > div > div')].map((d) => d.getBoundingClientRect().top);
        const nums = [...document.querySelectorAll('#srcWrap .lnnums > div')].map((n) => ({ k: +n.textContent, top: n.getBoundingClientRect().top }))
          .filter((n) => n.top >= view.top && n.top < view.bottom);
        const bad = nums.filter((n) => !(Math.abs(n.top - rows[n.k - 1]) <= 1)).map((n) => n.k + ': ' + n.top + ' vs ' + rows[n.k - 1]);
        const want = rows.map((t, i) => (t >= view.top && t < view.bottom ? i + 1 : 0)).filter(Boolean);
        const missing = want.filter((k) => !nums.some((n) => n.k === k));
        const cur = document.querySelector('#srcWrap .lnnums > .cur')?.textContent;
        const ln = document.getElementById('stats').textContent.match(/Ln (\\d+)/)[1];
        const g = document.querySelector('#srcWrap .lngutter');
        return { n: nums.length, first: nums[0]?.k, bad, missing, cur, ln, width: g.getBoundingClientRect().width, shown: getComputedStyle(g).display !== 'none' && getComputedStyle(g.querySelector('.lnnums')).visibility !== 'hidden' };
      })()`);
      assert(r.shown && r.n >= 5, `${what}: ${r.n} numbers in sight`);
      assert(!r.bad.length, `${what}: numbers off their lines: ${r.bad.slice(0, 5).join('; ')}`);
      assert(!r.missing.length, `${what}: lines without a number: ${r.missing.slice(0, 10).join(', ')}`);
      assert(!r.cur || r.cur === r.ln, `${what}: number ${r.cur} emphasised, the caret on line ${r.ln}`);
      return r;
    };
    // (the caret at the start: left at the end of the text typed, the browser may scroll it into
    // sight after the scroll to the top)
    await waitFor('the top', `new Promise((ok) => {
      const t = document.getElementById('src');
      t.setSelectionRange(0, 0);
      t.scrollTop = 0;
      requestAnimationFrame(() => requestAnimationFrame(() => ok(t.scrollTop === 0)));
    })`);
    let r = await aligned('at the top');
    assert(r.first === 1, `at the top, the first number is ${r.first}`);
    await evaluate(`(() => { const t = document.getElementById('src'); t.scrollTop = t.scrollHeight / 2; })()`);
    r = await aligned('scrolled half way');
    assert(r.first > 40, `scrolled half way, the first number is ${r.first}`);

    // a click on a number selects its line; Ln follows the caret (at the next line's start)
    const box = await evaluate(`(() => {
      const n = [...document.querySelectorAll('#srcWrap .lnnums > div')].find((d) => +d.textContent === ${r.first + 3});
      const b = n.getBoundingClientRect();
      return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
    })()`);
    for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, button: 'left', clickCount: 1 });
    const picked = await evaluate(`(() => { const t = document.getElementById('src'); return t.value.slice(t.selectionStart, t.selectionEnd); })()`);
    assert(picked === `line ${r.first + 3}\n`, `the click on ${r.first + 3} selected ${JSON.stringify(picked)}`);
    r = await aligned('a line selected');
    assert(r.ln === String(r.first + 4), `a line selected, Ln ${r.ln}`);

    // lines added in sight: the numbers below move with them
    await cdp.send('Input.insertText', { text: `${long}\n\n` });
    await aligned('two lines typed');
    // the scratchpad (no file of its own) has nothing to mark changes against (#131)
    await evaluate(`new Promise((r) => setTimeout(r, 500))`);
    assert(await evaluate(`!document.querySelector('.chmarks .chmark')`), 'change marks in the scratchpad');

    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 360, height: 740, deviceScaleFactor: 2, mobile: true });
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    try {
      await waitFor('phone width', `matchMedia('(max-width: 640px)').matches && document.getElementById('src').clientWidth < 360`);
      r = await aligned('at phone width');
      assert(r.width <= 40, `at phone width, the gutter is ${r.width} px wide`);
    } finally {
      await cdp.send('Emulation.clearDeviceMetricsOverride');
      await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false });
    }
    await waitFor('desktop width', `!matchMedia('(max-width: 900px)').matches`);
    await aligned('wide again');

    // off: no gutter, the text where it was without one; kept over a reload
    const pad = () => evaluate(`parseFloat(getComputedStyle(document.getElementById('src')).paddingLeft)`);
    const before = await pad();
    await evaluate(`document.getElementById('lineNumbers').click()`);
    assert(await evaluate(`getComputedStyle(document.querySelector('#srcWrap .lngutter')).display === 'none'`), 'off, the gutter is shown');
    assert(await pad() === 16 && before > 30, `the text's left padding: ${before} px with numbers, ${await pad()} without`);
    assert(JSON.parse(await evaluate(`localStorage.getItem('meditor:prefs')`)).lineNumbers === false, 'off is not stored');
    await navigate(`${origin}/`);
    await waitFor('the scratchpad again', `document.getElementById('src').value.startsWith('line 1\\n')`);
    assert(await evaluate(`!document.getElementById('lineNumbers').checked && getComputedStyle(document.querySelector('#srcWrap .lngutter')).display === 'none'`), 'after a reload, the line numbers are back');
    await evaluate(`document.getElementById('lineNumbers').click()`);
    await aligned('on again');
  }, ['scratchpad']);

  await check('equal widths: a button, shown once the source and the rendered page differ, makes them equally wide again', async () => {
    const widths = () => evaluate(`(() => {
      const w = (s) => document.querySelector(s).getBoundingClientRect().width;
      return { ed: w('.editorpane'), pv: w('.previewpane'), shown: !document.getElementById('equalWidths').hidden,
        group: getComputedStyle(document.getElementById('equalWidths').parentElement).display,
        kept: JSON.parse(localStorage.getItem('meditor:panels') || '{}').editor ?? null };
    })()`);
    try {
      await evaluate(`localStorage.setItem('meditor:panels', JSON.stringify({ editor: 0.7 }))`);
      await navigate(`${origin}/?equal`);
      await settle();
      let w = await widths();
      assert(w.shown && w.ed > w.pv * 1.8, `uneven, the button shown: ${JSON.stringify(w)}`);
      await evaluate(`document.getElementById('equalWidths').click()`);
      await waitFor('equal widths', `(() => { const a = document.querySelector('.editorpane').getBoundingClientRect().width, b = document.querySelector('.previewpane').getBoundingClientRect().width; return Math.abs(a - b) <= 2; })()`);
      w = await widths();
      assert(!w.shown && w.group === 'none' && w.kept === null, `even, the button and its gap gone, nothing kept: ${JSON.stringify(w)}`);
      // from the command palette, too
      await evaluate(`localStorage.setItem('meditor:panels', JSON.stringify({ editor: 0.3 }))`);
      await navigate(`${origin}/?equal-again`);
      await settle();
      await evaluate(`document.getElementById('src').focus()`);
      await key('p', { ctrl: true });
      await waitFor('go to…', `document.getElementById('quickDlg').open`);
      await cdp.send('Input.insertText', { text: '>equally wide' });
      await key('Enter');
      await waitFor('equal widths from the palette', `(() => { const a = document.querySelector('.editorpane').getBoundingClientRect().width, b = document.querySelector('.previewpane').getBoundingClientRect().width; return Math.abs(a - b) <= 2 && document.getElementById('equalWidths').hidden; })()`);
    } finally {
      await evaluate(`localStorage.removeItem('meditor:panels')`).catch(() => {});
    }
  });

  await check('typography: the source’s text size, a proportional font and a line width, from the gear; the coloured copy and the numbers stay on the text; kept', async () => {
    const frames = () => evaluate(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`);
    const pick = (label) => evaluate(`[...document.querySelectorAll('#menu button')].find((b) => b.getAttribute('aria-label') === ${JSON.stringify(label)}).click()`);
    // the copy laid out as the textarea: the same font and padding, as wide, as high (its lines
    // wrap where the textarea's do); each number in sight at its line's first row
    const aligned = async (what) => {
      await frames();
      await waitFor(`the numbers ${what}`, `!document.querySelector('.lngutter.settling')`);
      await frames();
      const r = await evaluate(`(() => {
        const ta = document.getElementById('src');
        const copy = document.getElementById('srcHlText');
        const a = getComputedStyle(ta);
        const b = getComputedStyle(copy);
        const props = ['fontSize', 'fontFamily', 'lineHeight', 'paddingLeft', 'paddingRight', 'paddingTop', 'letterSpacing', 'tabSize'];
        const differ = props.filter((p) => a[p] !== b[p]).map((p) => p + ': ' + a[p] + ' vs ' + b[p]);
        const view = ta.getBoundingClientRect();
        const rows = [...copy.querySelectorAll(':scope > div > div')].map((d) => d.getBoundingClientRect().top);
        const nums = [...document.querySelectorAll('#srcWrap .lnnums > div')].map((n) => ({ k: +n.textContent, top: n.getBoundingClientRect().top }))
          .filter((n) => n.top >= view.top && n.top < view.bottom);
        const off = nums.filter((n) => !(Math.abs(n.top - rows[n.k - 1]) <= 1)).map((n) => n.k + ': ' + n.top + ' vs ' + rows[n.k - 1]);
        const lines = ta.value.split('\\n').length;
        return { differ, off, n: nums.length, size: a.fontSize, family: a.fontFamily, sans: a.fontFamily.startsWith('ui-sans-serif'),
          taH: ta.scrollHeight, copyH: copy.offsetHeight, wraps: ta.scrollHeight > lines * parseFloat(a.lineHeight) + 400,
          w: ta.clientWidth, hlW: document.getElementById('srcHl').offsetWidth, wrapW: document.getElementById('srcWrap').getBoundingClientRect().width,
          paneW: document.getElementById('sources').getBoundingClientRect().width };
      })()`);
      assert(!r.differ.length, `${what}: the copy is laid out otherwise: ${r.differ.join('; ')}`);
      assert(Math.abs(r.taH - r.copyH) <= 1 && r.w === r.hlW, `${what}: the textarea ${r.w}×${r.taH}, the copy ${r.hlW}×${r.copyH}`);
      assert(r.wraps, `${what}: no line wraps, so the check proves little`);
      assert(r.n >= 5 && !r.off.length, `${what}: ${r.n} numbers, off their lines: ${r.off.slice(0, 5).join('; ')}`);
      return r;
    };
    const long = 'a line that wraps, ' + 'and wraps again, '.repeat(14) + 'to its end.';
    await typeInEditor(Array.from({ length: 60 }, (_, i) => (i % 3 === 1 ? `${i + 1} ${long}` : `line ${i + 1}`)).join('\n'), { replace: true });
    await evaluate(`(() => { const t = document.getElementById('src'); t.setSelectionRange(0, 0); t.scrollTop = 0; })()`);
    let r = await aligned('by default');
    assert(r.size === '13.5px' && !r.sans, `by default: ${r.size} ${r.family}`);
    const first = r.taH;
    try {
      await evaluate(`document.getElementById('srcSettings').click()`);
      await waitFor('the gear’s menu', `!document.getElementById('menu').hidden`);
      await pick('text size: 17 pixels');
      r = await aligned('at 17 px');
      assert(r.size === '17px' && r.taH > first, `at 17 px: ${r.size}, ${r.taH} px high (${first} before)`);
      assert(await evaluate(`document.querySelector('#menu [aria-label="text size: 17 pixels"]').getAttribute('aria-checked') === 'true'
        && document.querySelector('#menu [aria-label="text size: 13.5 pixels"]').getAttribute('aria-checked') === 'false' && !document.getElementById('menu').hidden`), 'the menu does not tick 17 alone, or closed');
      await pick('proportional font');
      r = await aligned('proportional, 17 px');
      assert(r.sans && r.size === '17px', `proportional: ${r.size} ${r.family}`);
      await pick('text size: 12 pixels');
      r = await aligned('proportional, 12 px');
      // a line width, in the source alone (the panel wide): the column narrower, in the middle
      await pick('line width: 72 characters');
      await evaluate(`document.querySelector('button[data-view="edit"]').click()`);
      r = await aligned('72 characters wide, the source alone');
      assert(r.wrapW < r.paneW - 100, `72 characters: the column ${r.wrapW} px of the panel's ${r.paneW}`);
      const prefs = JSON.parse(await evaluate(`localStorage.getItem('meditor:prefs')`));
      assert(prefs.srcSize === 12 && prefs.srcFont === 'sans' && prefs.srcMeasure === 72, `not kept: ${JSON.stringify(prefs)}`);
      // kept over a reload
      await navigate(`${origin}/`);
      await waitFor('the scratchpad again', `document.getElementById('src').value.startsWith('line 1\\n')`);
      r = await aligned('after a reload');
      assert(r.size === '12px' && r.sans && r.wrapW < r.paneW - 100, `after a reload: ${JSON.stringify(r)}`);
      // and from the palette: larger
      await key('p', { ctrl: true });
      await waitFor('go to…', `document.getElementById('quickDlg').open`);
      await cdp.send('Input.insertText', { text: '>larger text' });
      await key('Enter');
      await waitFor('13.5 px from the palette', `getComputedStyle(document.getElementById('src')).fontSize === '13.5px'`);
      await aligned('13.5 px from the palette');
    } finally {
      // as it was, whatever failed: the later checks count on it
      await evaluate(`(() => {
        if (document.getElementById('quickDlg').open) document.getElementById('quickDlg').close();
        const p = JSON.parse(localStorage.getItem('meditor:prefs'));
        delete p.srcSize; delete p.srcFont; delete p.srcMeasure;
        p.view = 'split';
        localStorage.setItem('meditor:prefs', JSON.stringify(p));
      })()`).catch(() => {});
      await navigate(`${origin}/`);
    }
    r = await aligned('the defaults again');
    assert(r.size === '13.5px' && !r.sans && Math.abs(r.taH - first) <= 1, `the defaults again: ${JSON.stringify(r)}`);
  }, ['scratchpad']);

  await check('long source (#132): only the coloured lines near those in sight are drawn, each where the textarea draws it, scrolled, typed in and in a proportional font', async () => {
    const long = 'a line that wraps, ' + 'and **wraps** again, '.repeat(14) + 'to its end.';
    const N = 3000;
    // (put in at once: the browser takes half a minute to type that much)
    const text = Array.from({ length: N }, (_, i) => (i % 4 === 1 ? `${i + 1} ${long}` : i % 9 === 0 ? `## heading ${i + 1}` : `line ${i + 1} ${'漢字 ünï '.repeat(i % 7)}`)).join('\n');
    await evaluate(`(() => {
      const t = document.getElementById('src');
      t.focus();
      t.value = ${JSON.stringify(text)};
      t.dispatchEvent(new InputEvent('input', { inputType: 'insertFromPaste' }));
    })()`);
    // each line drawn in sight against where the textarea draws it: its top is the height of a
    // copy of the textarea holding the lines above it (whole pixels: within one)
    const aligned = async (what) => {
      const r = await evaluate(`(async () => {
        const frame = () => new Promise((ok) => requestAnimationFrame(() => setTimeout(ok, 0)));
        await frame(); await frame();
        const { hl } = await import('/src/ui/highlighting.js');
        const ta = document.getElementById('src');
        const cs = getComputedStyle(ta);
        const clone = ta.cloneNode(false);
        clone.removeAttribute('id');
        Object.assign(clone.style, { position: 'absolute', visibility: 'hidden', left: '0', top: '0', width: ta.offsetWidth + 'px', height: '0' });
        ta.parentNode.append(clone);
        const lines = ta.value.split('\\n');
        const view = ta.getBoundingClientRect();
        const topOf = (k) => { clone.value = lines.slice(0, k).join('\\n'); return k ? clone.scrollHeight - parseFloat(cs.paddingBottom) : parseFloat(cs.paddingTop); };
        let k = hl.first;
        while (k < hl.end && view.top + topOf(k + 1) - ta.scrollTop <= view.top) k++;
        const off = [];
        let n = 0;
        for (; k < lines.length; k++) {
          const y = view.top + topOf(k) - ta.scrollTop;
          if (y >= view.bottom) break;
          const el = hl.els[k];
          if (!el) { off.push(k + 1 + ': not drawn'); continue; }
          n++;
          const top = el.getBoundingClientRect().top;
          if (Math.abs(top - y) > 1.01) off.push(k + 1 + ': ' + top.toFixed(1) + ' vs ' + y.toFixed(1));
        }
        clone.remove();
        return { n, off, drawn: document.querySelectorAll('#srcHlText > div > div').length, coloured: !!document.querySelector('#srcHlText .hd') || !!document.querySelector('#srcHlText .strong') };
      })()`);
      assert(r.n >= 5 && !r.off.length, `${what}: ${r.n} lines in sight, off: ${r.off.slice(0, 5).join('; ')}`);
      assert(r.drawn < N / 4, `${what}: ${r.drawn} of ${N} lines drawn`);
      assert(r.coloured, `${what}: no colours drawn`);
    };
    const scroll = (f) => evaluate(`(() => { const t = document.getElementById('src'); t.scrollTop = (t.scrollHeight - t.clientHeight) * ${f}; })()`);
    await evaluate(`(() => { const t = document.getElementById('src'); t.setSelectionRange(0, 0); t.scrollTop = 0; })()`);
    await aligned('at the top');
    await scroll(0.5);
    await aligned('half way');
    await scroll(1);
    await aligned('at the end');
    // typed into, in sight: a line that wraps on more rows, and lines added
    await scroll(0.4);
    await evaluate(`(() => {
      const t = document.getElementById('src');
      const y = t.scrollTop + t.clientHeight / 3;
      const lines = t.value.split('\\n');
      let at = 0;
      for (let i = 0; i < lines.length; i++) { const k = Math.round((y / t.scrollHeight) * lines.length); if (i === k) break; at += lines[i].length + 1; }
      t.focus();
      t.setSelectionRange(at, at);
    })()`);
    await cdp.send('Input.insertText', { text: `${long} ${long}\n\nmore` });
    await aligned('typed into');
    // a proportional font: the copy, and where the lines above are measured, alike
    try {
      await evaluate(`import('/src/ui/typography.js').then((m) => m.setTypography({ srcSize: 17, srcFont: 'sans' }))`);
      await scroll(0.7);
      await aligned('proportional, 17 px');
    } finally {
      await evaluate(`import('/src/ui/typography.js').then((m) => m.setTypography({ srcSize: 13.5, srcFont: 'mono' }))`).catch(() => {});
    }
  }, ['scratchpad']);

  // 3c''' ------------------------------------------------------------
  await check('vim: normal-mode keys edit (dd, p, ciw, u, :2, /word n), :w does what Ctrl+S does; off, typing is plain', async () => {
    await typeInEditor('one two\nthree four\nfive six\n', { replace: true });
    await evaluate(`document.getElementById('vim').click()`);
    assert(await evaluate(`!document.getElementById('vimBar').hidden && JSON.parse(localStorage.getItem('meditor:prefs')).vim === true`), 'on: no mode line, or not stored');
    // a key as the keyboard sends it: keyDown with its text, which the read-only textarea would not take anyway
    const vk = async (seq) => {
      for (const k of seq.match(/<[A-Za-z]+>|./gsu)) {
        const named = { '<Esc>': ['Escape', 27, ''], '<CR>': ['Enter', 13, '\r'], '<BS>': ['Backspace', 8, ''] }[k];
        const [key, code, text] = named || [k, /[a-z0-9]/i.test(k) ? k.toUpperCase().charCodeAt(0) : 0, k]; // (a key code for letters and digits only: 37 is ←, not %)
        await cdp.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key, windowsVirtualKeyCode: code, ...(text ? { text } : {}), modifiers: /^[A-Z:?{}%$^*#"~<>]$/.test(k) ? 8 : 0 });
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key, windowsVirtualKeyCode: code });
      }
    };
    const st = () => evaluate(`(() => { const t = document.getElementById('src'); return {
      text: t.value, s: t.selectionStart, e: t.selectionEnd, ro: t.readOnly, mode: document.getElementById('vimMode').textContent,
      keys: document.getElementById('vimKeys').textContent, msg: document.getElementById('vimMsg').textContent }; })()`);
    await evaluate(`(() => { const t = document.getElementById('src'); t.focus(); t.setSelectionRange(0, 0); })()`);
    let s = await waitFor('the block cursor', `(() => { const t = document.getElementById('src'); return t.selectionStart === 0 && t.selectionEnd === 1 && t.readOnly; })()`);
    // the first time: how to type and how to turn it off, until a key goes to vim (#130)
    s = await st();
    assert(/i to type, Esc for commands; turn them off in ⚙/.test(s.msg) && await evaluate(`localStorage.getItem('meditor:vimhint') === 'true'`), `the first-time hint: ${JSON.stringify(s.msg)}`);
    await vk('2');
    s = await st();
    assert(s.keys === '2' && !s.msg, `pending keys shown, the hint gone: ${JSON.stringify(s)}`);
    await vk('<Esc>dd');
    s = await st();
    assert(s.text === 'three four\nfive six\n' && s.s === 0 && s.e === 1, `dd: ${JSON.stringify(s)}`);
    await vk('p');
    s = await st();
    assert(s.text === 'three four\none two\nfive six\n' && s.s === 11, `p: ${JSON.stringify(s)}`);
    await vk('wciw');
    s = await st();
    assert(s.mode === '-- INSERT --' && !s.ro && s.s === s.e && s.s === 15 && s.text === 'three four\none \nfive six\n', `ciw: ${JSON.stringify(s)}`);
    await cdp.send('Input.insertText', { text: 'TWO' });
    await vk('<Esc>');
    s = await st();
    assert(s.text === 'three four\none TWO\nfive six\n' && s.mode === '' && s.ro && s.s === 17 && s.e === 18, `ciw TWO Esc: ${JSON.stringify(s)}`);
    // what follows an edit follows vim's: the preview, the draft, the word count
    const follows = (word, has) => waitFor(`the preview, draft and count ${has ? 'with' : 'without'} ${word}`, `(() => {
      const p = document.getElementById('preview').textContent.includes(${JSON.stringify(word)});
      const d = (localStorage.getItem('meditor:scratch') || '').includes(${JSON.stringify(word)});
      return p === ${has} && d === ${has} && /\\b6 words/.test(document.getElementById('stats').textContent);
    })()`);
    await follows('TWO', true);
    await screenshot('vim-normal');
    await vk('u');
    s = await st();
    assert(s.text === 'three four\none two\nfive six\n' && s.s === 15, `u (the change and its typing, one step): ${JSON.stringify(s)}`);
    await follows('TWO', false);
    await key('r', { ctrl: true });
    s = await st();
    assert(s.text === 'three four\none TWO\nfive six\n' && await evaluate(`!!document.getElementById('vimBar')`), `Ctrl+R (redo, not a reload): ${JSON.stringify(s)}`);
    await follows('TWO', true);
    await vk(':%s/six/SIX/<CR>');
    await follows('SIX', true);
    await vk('u');
    await follows('SIX', false);
    await vk('uu');
    s = await st();
    assert(s.text === 'three four\nfive six\n', `u again: ${JSON.stringify(s)}`);
    await vk(':');
    assert(await evaluate(`document.activeElement === document.getElementById('vimCmd') && !document.getElementById('vimForm').hidden`), ': opens no command line');
    await vk('2');
    await screenshot('vim-command-line');
    await vk('<CR>');
    s = await st();
    assert(s.s === 11 && s.e === 12 && await evaluate(`document.activeElement === document.getElementById('src')`), `:2: ${JSON.stringify(s)}`);
    await vk('gg/f<CR>');
    s = await st();
    assert(s.s === 6, `/f: ${JSON.stringify(s)}`);
    await vk('n');
    s = await st();
    assert(s.s === 11, `n: ${JSON.stringify(s)}`);
    await vk('n');
    s = await st();
    assert(s.s === 6 && /BOTTOM/.test(s.msg), `n, wrapping: ${JSON.stringify(s)}`);
    await vk('Vj');
    s = await st();
    assert(s.mode === '-- VISUAL LINE --' && s.s === 0 && s.e === 20, `Vj: ${JSON.stringify(s)}`);
    await screenshot('vim-visual');
    await evaluate(`document.documentElement.dataset.theme = 'dark'`);
    await screenshot('vim-visual-dark');
    await vk('<Esc>');
    await screenshot('vim-normal-dark');
    await evaluate(`document.documentElement.dataset.theme = 'light'`);
    // :w and Ctrl+S: the same (here, save as…, its dialog cancelled)
    await evaluate(`window.smokeSaves = 0; window.smokeSavePicker = window.showSaveFilePicker;
      window.showSaveFilePicker = async () => { window.smokeSaves++; throw new DOMException('cancelled', 'AbortError'); }`);
    await key('s', { ctrl: true });
    await waitFor('Ctrl+S to ask where to save', `window.smokeSaves === 1`);
    await vk(':w<CR>');
    await waitFor(':w to ask where to save', `window.smokeSaves === 2`);
    await evaluate(`window.showSaveFilePicker = window.smokeSavePicker`);
    s = await st();
    assert(s.text === 'three four\nfive six\n', `:w changed the text: ${JSON.stringify(s)}`);
    // Ctrl+A (the browser's): all of it selected, in visual mode, so that Ctrl+C copies it all
    await key('a', { ctrl: true });
    await waitFor('Ctrl+A to select everything, in visual mode', `(() => { const t = document.getElementById('src');
      return t.selectionStart === 0 && t.selectionEnd === t.value.length && document.getElementById('vimMode').textContent === '-- VISUAL --'; })()`);
    await vk('<Esc>gg');
    // Ctrl+Z, the page's, still undoes
    await vk('x');
    await key('z', { ctrl: true });
    s = await st();
    assert(s.text === 'three four\nfive six\n' && s.s === s.e - 1, `Ctrl+Z: ${JSON.stringify(s)}`);
    // off: the textarea as it was, typing types
    await evaluate(`document.getElementById('vim').click()`);
    s = await st();
    assert(!s.ro && await evaluate(`!document.getElementById('src').dataset.vim && document.getElementById('vimBar').hidden`), `off, still vim's: ${JSON.stringify(s)}`);
    await evaluate(`(() => { const t = document.getElementById('src'); t.focus(); t.setSelectionRange(0, 0); })()`);
    await vk('dd');
    s = await st();
    assert(s.text === 'ddthree four\nfive six\n', `off, typing: ${JSON.stringify(s)}`);
    // on again: no hint the second time
    await evaluate(`document.getElementById('vim').click()`);
    s = await st();
    assert(!s.msg, `the hint again: ${JSON.stringify(s.msg)}`);
    await evaluate(`document.getElementById('vim').click()`);
    assert(JSON.parse(await evaluate(`localStorage.getItem('meditor:prefs')`)).vim === false, 'off is not stored');
  }, ['scratchpad']);

  await check('vim: keys typed while vim.js still loads are held, then done in order (none typed raw, none lost)', async () => {
    // a fresh page (past the HTTP cache), vim.js held back on its way
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
    let release;
    held.set('/src/vim.js', new Promise((r) => { release = r; }));
    try {
      await navigate(`${origin}/`);
      await waitFor('the scratchpad', `document.getElementById('docPath').textContent === 'scratchpad'`);
      await typeInEditor('one two\n', { replace: true });
      await evaluate(`document.getElementById('vim').click()`);
      await evaluate(`(() => { const t = document.getElementById('src'); t.focus(); t.setSelectionRange(0, 0); })()`);
      for (const [key, code, text] of [['x', 88, 'x'], ['i', 73, 'i'], ['A', 65, 'A'], ['B', 66, 'B'], ['Escape', 27, ''], [':', 186, ':'], ['2', 50, '2'], ['Enter', 13, '\r']]) {
        await cdp.send('Input.dispatchKeyEvent', { type: text && key !== 'Enter' ? 'keyDown' : 'rawKeyDown', key, windowsVirtualKeyCode: code, ...(text ? { text } : {}), modifiers: /^[A-Z:]$/.test(key) ? 8 : 0 });
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key, windowsVirtualKeyCode: code });
      }
      const before = await evaluate(`(() => { const t = document.getElementById('src'); return { text: t.value, ro: t.readOnly, vim: typeof t.dataset.vim }; })()`);
      assert(before.text === 'one two\n' && before.ro, `while vim.js loads, the text took the keys: ${JSON.stringify(before)}`);
      release();
      const s = await waitFor('the held keys done', `(() => { const t = document.getElementById('src'); return t.value !== 'one two\\n' && document.getElementById('vimForm').hidden && { text: t.value, s: t.selectionStart, ro: t.readOnly, mode: document.getElementById('vimMode').textContent }; })()`);
      // x deleted the o, i typed AB before the n, Esc went back a character, :2 to the next line
      assert(s.text === 'ABne two\n' && s.ro && s.mode === '' && s.s === 9, `after the held keys: ${JSON.stringify(s)}`);
      await evaluate(`document.execCommand('undo')`);
    } finally {
      release();
      held.delete('/src/vim.js');
      await cdp.send('Network.setCacheDisabled', { cacheDisabled: false });
      await evaluate(`document.getElementById('vim').checked && document.getElementById('vim').click()`).catch(() => {});
    }
  }, ['scratchpad']);

  // 3d' --------------------------------------------------------------
  await check('overlays: a deck shown all at once by default; stepped through, a frame shows one slide at a time, and keeps it while typing', async () => {
    const deck = '# Steps\n\n- one\n  \\pausex\n- two\n\nSeen \\only<3>{at three} and \\alert<2>{hot}\n';
    await typeInEditor(deck, { replace: true });
    await waitFor('the deck', `document.querySelector('#preview .jb-frame .jb-pause-mark') && !document.getElementById('overlaysBox').hidden`);
    // its styles came with it, between the page's and print's (the cascade's order)
    const sheets = await evaluate(`[...document.styleSheets].map((s) => new URL(s.href).pathname).join()`);
    assert(sheets === '/src/app.css,/src/deck.css,/src/print.css', `the style sheets with a deck: ${sheets}`);
    const look = `(() => {
      const p = document.getElementById('preview');
      const vis = (el) => el && getComputedStyle(el).visibility !== 'hidden' && el.getClientRects().length > 0;
      const two = [...p.querySelectorAll('.jb-frame li')].find((li) => li.textContent.includes('two'));
      const alert = p.querySelector('.jb-frame [data-jb-mode="action"]');
      return {
        count: p.querySelector('.jb-stepper .jb-stepcount')?.textContent ?? null,
        mark: vis(p.querySelector('.jb-pause-mark')),
        two: vis(two),
        three: vis(p.querySelector('[data-jb-mode="only"]')),
        alerted: getComputedStyle(alert).color !== getComputedStyle(alert.parentElement).color,
        classes: p.querySelectorAll('[class*="jb-step-"]').length,
      };
    })()`;
    let s = await evaluate(look);
    assert(s.count === null && s.mark && s.two && s.three && s.alerted && !s.classes, `all at once: ${JSON.stringify(s)}`);

    // step through: the frame at its last slide
    await evaluate(`(() => { const o = document.getElementById('overlays'); o.checked = true; o.dispatchEvent(new Event('change')); })()`);
    await waitFor('the stepper at 3/3', `document.querySelector('#preview .jb-stepper .jb-stepcount')?.textContent === '3/3'`);
    s = await evaluate(look);
    assert(!s.mark && s.two && s.three && !s.alerted, `at 3/3: ${JSON.stringify(s)}`);
    assert(await evaluate(`JSON.parse(localStorage.getItem('meditor:prefs')).overlays`) === 'step', 'the choice is not kept');
    // back to the first slide: what follows the pause hidden in its room, \only<3> gone
    await evaluate(`document.querySelector('#preview .jb-stepper button[data-step="-1"]').click()`);
    await evaluate(`document.querySelector('#preview .jb-stepper button[data-step="-1"]').click()`);
    s = await evaluate(look);
    assert(s.count === '1/3' && !s.two && !s.three, `at 1/3: ${JSON.stringify(s)}`);
    // typing renders the page again: the frame stays at its slide
    await typeInEditor('More text.\n');
    await waitFor('the new text', `document.querySelector('#preview .jb-frame')?.textContent.includes('More text.')`);
    s = await evaluate(look);
    assert(s.count === '1/3' && !s.two, `after typing: ${JSON.stringify(s)}`);
    // the keys, with the preview focused
    await evaluate(`document.getElementById('previewScroll').focus()`);
    await key('ArrowRight');
    s = await evaluate(look);
    assert(s.count === '2/3' && s.two && !s.three && s.alerted, `at 2/3: ${JSON.stringify(s)}`);
    await key('ArrowLeft');
    assert((await evaluate(look)).count === '1/3', 'ArrowLeft did not step back');

    // all at once again: as before
    await evaluate(`(() => { const o = document.getElementById('overlays'); o.checked = false; o.dispatchEvent(new Event('change')); })()`);
    s = await evaluate(look);
    assert(s.count === null && s.mark && s.two && s.three && s.alerted && !s.classes, `all at once again: ${JSON.stringify(s)}`);
    assert(await evaluate(`JSON.parse(localStorage.getItem('meditor:prefs')).overlays`) === 'all', 'the choice is not kept');
    // (not a deck: the choice is not offered)
    await typeInEditor('Plain text.\n', { replace: true });
    await waitFor('the choice hidden', `document.getElementById('overlaysBox').hidden`);
  }, ['scratchpad']);

  // 3d'' -------------------------------------------------------------
  await check('presenting a deck: F5 shows the slide at the caret, full screen or over the window; → steps through its overlays, N the strip, Esc leaves at the slide shown', async () => {
    const deck = '# One\n\nfirst\n\n# Two\n\n- alpha\n  \\pause\n- beta\n\n@note\nSay hello.\n@end\n\n# Three\n\nthe end\n';
    await typeInEditor(deck, { replace: true });
    await waitFor('the deck and its button', `document.querySelectorAll('#preview .jb-frame').length === 3 && !document.getElementById('present').hidden`);
    // the caret in the second frame
    await evaluate(`(() => { const t = document.getElementById('src'); t.focus(); const i = t.value.indexOf('- alpha'); t.setSelectionRange(i, i); })()`);
    await key('F5');
    await waitFor('the presentation', `!!document.querySelector('#presenting .jb-frame')`);
    const look = `(() => {
      const p = document.getElementById('presenting');
      if (!p) return null;
      const f = p.querySelector('.jb-frame');
      const r = f.getBoundingClientRect();
      const vis = (el) => !!el && getComputedStyle(el).visibility !== 'hidden' && el.getClientRects().length > 0;
      const li = (t) => [...f.querySelectorAll('li')].find((x) => x.textContent.includes(t));
      const info = p.querySelector('.jb-presentinfo');
      return {
        at: p.dataset.frame + '.' + p.dataset.step, frames: p.querySelectorAll('.jb-frame').length,
        title: f.querySelector('.jb-frametitle')?.textContent ?? '', alpha: vis(li('alpha')), beta: vis(li('beta')),
        w: r.width, h: r.height, vw: innerWidth, vh: innerHeight, note: vis(f.querySelector('.jb-note')),
        full: document.fullscreenElement === p, focused: p.contains(document.activeElement),
        info: info.hidden ? null : info.textContent,
      };
    })()`;
    let s = await evaluate(look);
    log(`    presenting ${s.full ? 'full screen' : 'over the window (full screen refused)'}: a slide ${Math.round(s.w)}×${Math.round(s.h)} in ${s.vw}×${s.vh}`);
    assert(s.at === '2.1' && s.frames === 1 && s.title === 'Two' && s.alpha && !s.beta && !s.note && s.focused, `at the caret's frame, its first overlay: ${JSON.stringify(s)}`);
    // as large as fits, at 4:3
    assert(Math.abs(s.w / s.h - 4 / 3) < 0.02 && s.w <= s.vw + 1 && s.h <= s.vh + 1 && (s.w >= s.vw - 2 || s.h >= s.vh - 2), `the slide's size: ${JSON.stringify(s)}`);
    await key('ArrowRight');
    s = await evaluate(look);
    assert(s.at === '2.2' && s.alpha && s.beta, `→: the second overlay: ${JSON.stringify(s)}`);
    await key(' ');
    s = await evaluate(look);
    assert(s.at === '3.1' && s.title === 'Three', `Space: the next frame: ${JSON.stringify(s)}`);
    await key('ArrowLeft');
    s = await evaluate(look);
    assert(s.at === '2.2' && s.beta, `←: back to the frame before, at its last overlay: ${JSON.stringify(s)}`);
    await key('Home');
    assert((await evaluate(look)).at === '1.1', 'Home: not the first slide');
    await evaluate(`document.getElementById('presenting').click()`);
    s = await evaluate(look);
    assert(s.at === '2.1' && s.title === 'Two', `a click: the next slide: ${JSON.stringify(s)}`);
    // N: the strip, with where it is, the time and the slide's note
    await key('n');
    s = await evaluate(look);
    assert(s.info && s.info.includes('slide 2 / 3') && s.info.includes('overlay 1 / 2') && /\d:\d\d/.test(s.info) && s.info.includes('Say hello.'), `the strip: ${JSON.stringify(s)}`);
    await key('n');
    await key('ArrowRight');
    // the page's own keys wait: ? does not open the shortcut list under it
    await key('?');
    assert(!(await evaluate(`!!document.querySelector('dialog[open]')`)), 'a dialog opened under the presentation');
    await key('Escape');
    await waitFor('the presentation left', `!document.getElementById('presenting') && !document.fullscreenElement`);
    // the preview at the slide shown last (the second frame)
    await waitFor('the preview at the second slide', `(() => {
      const pv = document.getElementById('previewScroll').getBoundingClientRect();
      const f = document.querySelectorAll('#preview .jb-frame')[1].getBoundingClientRect();
      return Math.abs(f.top - pv.top - 12) < 4;
    })()`);
    assert(await evaluate(`document.activeElement === document.getElementById('src')`), 'the focus is not back in the source');
  }, ['scratchpad']);

  // 3e ---------------------------------------------------------------
  await check('launched with a file: talk.jimd opens as a deck; Ctrl+S saves it back, asking first if it changed on disk; open… opens another', async () => {
    await typeInEditor('Scratchpad text before the launch.\n', { replace: true });
    await waitFor('the scratchpad to be stored', `(localStorage.getItem('meditor:scratch') || '').includes('before the launch')`);
    await navigate(`${origin}/?launch`);
    await waitFor('talk.jimd to open', `document.getElementById('src').value === ${JSON.stringify(LAUNCHED)} && document.getElementById('docPath').textContent.includes('talk.jimd')`);
    assert(await evaluate('document.title') === 'talk.jimd — meditor', `the title is ${await evaluate('document.title')}`);
    // the name makes it a deck, though its text has nothing of one
    await waitFor('the deck renderer', `document.getElementById('renderer').value === 'jimbeamer'`);
    await waitFor('the button to say save', `document.getElementById('commit').textContent === 'save' && !document.getElementById('commit').disabled && document.getElementById('dirty').hidden`);
    // what the scratchpad held is kept as an earlier version
    // (never the first to open the database: an open with no version would create it empty, at
    // version 1, and its connection would block the page's own upgrade to the real schema)
    const kept = await waitFor('the scratchpad text kept as a version', `new Promise((ok) => {
      const r = indexedDB.open('meditor');
      r.onupgradeneeded = () => r.transaction.abort();
      r.onsuccess = () => {
        const db = r.result;
        try {
          const q = db.transaction('versions').objectStore('versions').getAll();
          q.onsuccess = () => { db.close(); ok(q.result.some((v) => v.key === 'meditor:scratch' && v.text.includes('before the launch') && /talk\.jimd/.test(v.why))); };
          q.onerror = () => { db.close(); ok(false); };
        } catch { db.close(); ok(false); }
      };
      r.onerror = () => ok(false);
    })`);
    assert(kept, 'no version');

    await typeInEditor('\nSaved by the smoke test.\n');
    await waitFor('the unsaved mark', `!document.getElementById('dirty').hidden`);
    await key('s', { ctrl: true });
    await waitFor('the file to be written', `smokeDisk.writes === 1 && document.getElementById('dirty').hidden`);
    const disk = await evaluate('smokeDisk');
    assert(disk.text === `${LAUNCHED}\nSaved by the smoke test.\n`, `the file holds ${JSON.stringify(disk.text)}`);
    assert(disk.asked === 1, `permission to write was asked for ${disk.asked} times`);

    // changed meanwhile by another program: asked before it is overwritten
    await sleep(20); // (its time of modification differs from the last write's)
    await evaluate(`smokeDisk.put('talk.jimd', 'Changed elsewhere.\\n')`);
    await typeInEditor('And more.\n');
    await key('s', { ctrl: true });
    await waitFor('the question', `!document.getElementById('banner').hidden && document.getElementById('banner').textContent.includes('changed on disk')`);
    assert(await evaluate('smokeDisk.writes') === 1, 'written without asking');
    await evaluate(`[...document.querySelectorAll('#banner button')].find((b) => b.textContent === 'overwrite it').click()`);
    await waitFor('the file to be overwritten', `smokeDisk.writes === 2 && smokeDisk.text.endsWith('And more.\\n') && document.getElementById('dirty').hidden`);

  }, ['scratchpad']);

  // 3e' --------------------------------------------------------------
  // what the page keeps of the scratchpad's file in IndexedDB (never the first to open it)
  const keptFile = `new Promise((ok) => {
    const r = indexedDB.open('meditor');
    r.onupgradeneeded = () => r.transaction.abort();
    r.onsuccess = () => {
      const db = r.result;
      try {
        const q = db.transaction('files').objectStore('files').get('scratch');
        q.onsuccess = () => { db.close(); ok(q.result ? { name: q.result.name, text: q.result.known.text, handle: q.result.handle?.kind } : null); };
        q.onerror = () => { db.close(); ok(null); };
      } catch { db.close(); ok(null); }
    };
    r.onerror = () => ok(null);
  })`;
  // a file saved from the scratchpad: what was saved is stored as its draft at once (not when
  // the typing pauses), and the hint names that draft; so that another tab opened just then
  // shows that text, and takes the file
  const draftIsSaved = async (what) => {
    // (the hint is set once the file is kept in IndexedDB)
    await waitFor('the file kept', `localStorage.getItem('meditor:local')`);
    assert(await evaluate(`(() => {
      const d = JSON.parse(localStorage.getItem('meditor:scratch'));
      const h = JSON.parse(localStorage.getItem('meditor:local'));
      return d.text === document.getElementById('src').value && h.at === d.at;
    })()`), `${what}, but not stored as its draft`);
  };
  await check('the launched file is the scratchpad’s still after a reload: Ctrl+S saves it, asking again; moved away, save as…', async () => {
    const saved = await evaluate('smokeDisk.text');
    await waitFor('the file kept, as last saved', `${keptFile}.then((k) => k && k.name === 'talk.jimd' && k.handle === 'file' && k.text === ${JSON.stringify(saved)})`);
    await navigate(`${origin}/`);
    await waitFor('talk.jimd in the scratchpad again', `document.getElementById('docPath').textContent.includes('talk.jimd') && document.getElementById('src').value === ${JSON.stringify(saved)}`);
    await waitFor('the button to say save', `document.getElementById('commit').textContent === 'save' && !document.getElementById('commit').disabled && document.getElementById('dirty').hidden`);
    assert(await evaluate('document.title') === 'talk.jimd — meditor', `the title is ${await evaluate('document.title')}`);
    await waitFor('the deck renderer', `document.getElementById('renderer').value === 'jimbeamer'`);
    assert(await evaluate('smokeDisk.asked') === 0, 'permission was asked for before saving');

    await typeInEditor('After the reload.\n');
    await waitFor('the unsaved mark', `!document.getElementById('dirty').hidden`);
    await key('s', { ctrl: true });
    await waitFor('the file to be written', `smokeDisk.writes === 1 && document.getElementById('dirty').hidden`);
    assert(await evaluate('smokeDisk.asked') === 1, 'permission to write was not asked for again');
    const disk = await evaluate(`smokeDisk.read('talk.jimd')`);
    assert(disk === `${saved}After the reload.\n`, `the file holds ${JSON.stringify(disk)}`);

    // moved or deleted meanwhile: said, and saved as another file instead
    await evaluate(`smokeDisk.remove('talk.jimd')`);
    await typeInEditor('Once more.\n');
    await key('s', { ctrl: true });
    await waitFor('the word that it is gone', `!document.getElementById('banner').hidden && document.getElementById('banner').textContent.includes('no longer where it was')`);
    assert(await evaluate('smokeDisk.writes') === 1, 'written anew where it was');
    await evaluate(`[...document.querySelectorAll('#banner button')].find((b) => b.textContent === 'save as…').click()`);
    await waitFor('notes.md to be the scratchpad’s file', `smokeDisk.picked === 1 && document.getElementById('docPath').textContent.includes('notes.md') && document.getElementById('dirty').hidden`);
    assert(await evaluate('smokeDisk.pickedName') === 'talk.jimd', `the dialog suggested ${await evaluate('smokeDisk.pickedName')}`);
    assert(await evaluate(`smokeDisk.read('notes.md')`) === `${saved}After the reload.\nOnce more.\n`, 'notes.md does not hold the text');
  }, ['launched with a file']);

  // 3e'' -------------------------------------------------------------
  await check('save as: the plain scratchpad, its save as… button (as Ctrl+S), saved to a file of one’s choosing, is that file’s from then on', async () => {
    await waitFor('notes.md kept', `${keptFile}.then((k) => k && k.name === 'notes.md')`);
    // forgotten: the scratchpad is a plain one again (and the next visit's too)
    await evaluate(`document.getElementById('download').click()`);
    await evaluate(`[...document.querySelectorAll('#menu button')].find((b) => b.textContent === 'forget notes.md').click()`);
    await waitFor('the plain scratchpad', `document.getElementById('docPath').textContent === 'scratchpad' && document.getElementById('commit').textContent === 'save as…' && !document.getElementById('commit').disabled && !localStorage.getItem('meditor:local')`);
    await waitFor('nothing kept', `${keptFile}.then((k) => !k)`);

    await typeInEditor('A plain scratchpad.\n', { replace: true });
    // (its button, "save as…", does what Ctrl+S does: #130)
    await evaluate(`document.getElementById('commit').click()`);
    await waitFor('the save dialog, and notes.md the scratchpad’s file', `smokeDisk.picked === 2 && document.getElementById('docPath').textContent.includes('notes.md') && document.getElementById('commit').textContent === 'save'`);
    await draftIsSaved('saved as notes.md');
    assert(await evaluate('smokeDisk.pickedName') === 'scratchpad.md', `the dialog suggested ${await evaluate('smokeDisk.pickedName')}`);
    assert(await evaluate(`smokeDisk.read('notes.md')`) === 'A plain scratchpad.\n', 'notes.md does not hold the text');
    const writes = await evaluate('smokeDisk.writes');
    // and Ctrl+S saves there, with no dialog
    await typeInEditor('Saved again.\n');
    await key('s', { ctrl: true });
    await waitFor('the file to be written', `smokeDisk.writes === ${writes + 1} && document.getElementById('dirty').hidden`);
    await draftIsSaved('saved to notes.md');
    assert(await evaluate('smokeDisk.picked') === 2, 'the dialog was shown again');
    assert(await evaluate(`smokeDisk.read('notes.md')`) === 'A plain scratchpad.\nSaved again.\n', 'notes.md was not saved to');
    await waitFor('notes.md kept', `${keptFile}.then((k) => k && k.name === 'notes.md' && k.text === 'A plain scratchpad.\\nSaved again.\\n')`);
  }, ['the launched file is the scratchpad’s still after a reload']);

  // 3e''' ------------------------------------------------------------
  await check('two tabs: both have the scratchpad’s file; one lets go of it, or takes another, and so does the other', async () => {
    let tab = null;
    try {
      ({ targetId: tab } = await cdp.send('Target.createTarget', { url: `${origin}/` }));
      const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: tab, flatten: true });
      const inTab = async (expression) => (await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId)).result.value;
      const tabWaits = async (what, expression) => {
        for (const until = Date.now() + WAIT; !(await inTab(expression).catch(() => false));) {
          if (Date.now() > until) throw new Error(`the other tab: timed out waiting for ${what}`);
          await sleep(50);
        }
      };
      const name = `document.getElementById('docPath').textContent`;
      await tabWaits('notes.md there too', `${name}.includes('notes.md') && document.getElementById('commit').textContent === 'save'`);
      // forgotten here: there too
      await evaluate(`document.getElementById('download').click()`);
      await evaluate(`[...document.querySelectorAll('#menu button')].find((b) => b.textContent === 'forget notes.md').click()`);
      await tabWaits('the other tab to let go', `${name} === 'scratchpad' && document.getElementById('status').textContent.includes('let go')`);
      // saved as a file here: the other tab, which shows the same text, has it too
      await key('s', { ctrl: true });
      await waitFor('notes.md the scratchpad’s file again', `smokeDisk.picked === 3 && ${name}.includes('notes.md')`);
      await draftIsSaved('saved as notes.md');
      await tabWaits('the other tab to take it', `${name}.includes('notes.md') && document.getElementById('status').textContent.includes('Another tab or window opened notes.md')`);
    } finally {
      if (tab) await cdp.send('Target.closeTarget', { targetId: tab }).catch(() => {});
    }
  }, ['save as']);

  // 3e'''' -----------------------------------------------------------
  // (what the page keeps of a local file's own tab in IndexedDB, under its id)
  const keptTab = (id) => keptFile.replace(`get('scratch')`, `get(${JSON.stringify(id)})`);
  const tabNames = `[...document.querySelectorAll('#tabList .tab .nm')].map((n) => n.textContent).join(' ')`;
  await check('local file tabs: a file opened while the scratchpad has one gets a tab of its own; it saves back, and its unsaved text is there after a reload; closing it asks', async () => {
    // (the picker faked: a handle of opened.md on the smoke test's disk)
    await evaluate(`smokeDisk.put('opened.md', '# Notes from disk\\n').then(() => {
      window.showOpenFilePicker = async () => [await smokeDisk.file('opened.md')];
    })`);
    await evaluate(`document.getElementById('openRepo').click()`);
    await waitFor('the open… dialog', `document.getElementById('repoDlg').open`);
    await evaluate(`document.getElementById('repoLocal').click()`);
    await waitFor('opened.md to open, in a tab of its own', `document.getElementById('src').value === '# Notes from disk\\n' && document.getElementById('docPath').textContent.includes('opened.md') && !document.getElementById('repoDlg').open && document.getElementById('commit').textContent === 'save' && location.hash.startsWith('#local=')`);
    const id = await evaluate(`location.hash.slice('#local='.length)`);
    const names = await evaluate(tabNames);
    assert(names === 'notes.md opened.md', `the tabs are ${names}`);
    await typeInEditor('Saved from the dialog’s file.\n');
    await key('s', { ctrl: true });
    await waitFor('opened.md to be written', `smokeDisk.read('opened.md').then((t) => t === '# Notes from disk\\nSaved from the dialog’s file.\\n')`);
    await waitFor('opened.md kept under its tab', `${keptTab(id)}.then((k) => k && k.name === 'opened.md' && k.text.endsWith('dialog’s file.\\n'))`);
    assert(await evaluate(`${keptFile}.then((k) => k && k.name)`) === 'notes.md', 'the scratchpad’s file is no longer notes.md');
    // the scratchpad's tab, and back (Ctrl+PageDown, round the end)
    await evaluate(`[...document.querySelectorAll('#tabList .tab')].find((t) => t.textContent.includes('notes.md')).querySelector('.tabname').click()`);
    await waitFor('the scratchpad, notes.md', `document.getElementById('docPath').textContent.includes('notes.md') && location.hash === '' && document.getElementById('commit').textContent === 'save'`);
    await key('PageDown', { ctrl: true });
    await waitFor('opened.md again', `document.getElementById('docPath').textContent.includes('opened.md') && location.hash === '#local=${id}'`);
    // not saved: kept as its draft, and there after a reload
    await typeInEditor('Not saved yet.\n');
    await waitFor('its draft', `(localStorage.getItem('meditor:file:${id}') || '').includes('Not saved yet.') && document.querySelector('#tabList .tab.front.changed')`);
    leaving.accept = true; // (the page asks before it is left: a file has changes not saved to it)
    try {
      await cdp.send('Page.reload');
      await waitFor('the page to load again', `document.readyState === 'complete' && document.getElementById('tabList').children.length > 0`);
    } finally {
      leaving.accept = false;
    }
    await waitFor('opened.md restored, unsaved', `location.hash === '#local=${id}' && document.getElementById('src').value.endsWith('Not saved yet.\\n') && document.getElementById('docPath').textContent.includes('opened.md') && !document.getElementById('dirty').hidden && document.getElementById('commit').textContent === 'save'`);
    assert(await evaluate(tabNames) === 'notes.md opened.md', `the tabs after a reload are ${await evaluate(tabNames)}`);
    // reloaded with the scratchpad in front: opened.md's tab is not read, but marked, and
    // closing it asks all the same (it is read first)
    const tabOf = (name) => `[...document.querySelectorAll('#tabList .tab')].find((t) => t.querySelector('.nm').textContent === ${JSON.stringify(name)})`;
    const reload = async () => {
      leaving.accept = true;
      try {
        await cdp.send('Page.reload');
        await waitFor('the page to load again', `document.readyState === 'complete' && document.getElementById('tabList').children.length > 0`);
      } finally {
        leaving.accept = false;
      }
      // (asking was what the page meant to do; Chrome lets it only after a click of a person's)
      for (let i = problems.length - 1; i >= 0; i--) if (/Blocked attempt to show a 'beforeunload'/.test(problems[i])) problems.splice(i, 1);
    };
    await evaluate(`${tabOf('notes.md')}.querySelector('.tabname').click()`);
    await waitFor('the scratchpad in front', `location.hash === '' && document.getElementById('docPath').textContent.includes('notes.md')`);
    await reload();
    await waitFor('the scratchpad, opened.md’s tab marked', `location.hash === '' && document.getElementById('docPath').textContent.includes('notes.md') && ${tabOf('opened.md')}?.classList.contains('changed')`);
    await evaluate(`${tabOf('opened.md')}.querySelector('.tabx').click()`);
    await waitFor('the question', `document.getElementById('closeDlg').open && document.getElementById('closeName').textContent === 'opened.md'`);
    await evaluate(`document.getElementById('closeDiscard').click()`);
    await waitFor('the scratchpad, alone', `!document.getElementById('closeDlg').open && ${tabNames} === 'notes.md' && document.getElementById('docPath').textContent.includes('notes.md')`);
    await waitFor('opened.md forgotten', `${keptTab(id)}.then((k) => !k && !localStorage.getItem('meditor:file:${id}'))`);
    assert(await evaluate(`smokeDisk.read('opened.md')`) === '# Notes from disk\nSaved from the dialog’s file.\n', 'opened.md was written');
    // its unsaved text is not lost: in the bin, as the scratchpad's
    const binned = `new Promise((ok) => {
      const r = indexedDB.open('meditor');
      r.onupgradeneeded = () => r.transaction.abort();
      r.onsuccess = () => {
        const db = r.result;
        const q = db.transaction('bin').objectStore('bin').getAll();
        q.onsuccess = () => { db.close(); ok(q.result.map((e) => e.key + ' ' + e.why + ' ' + JSON.stringify(e.text)).join('\\n')); };
        q.onerror = () => { db.close(); ok(''); };
      };
      r.onerror = () => ok('');
    })`;
    await waitFor('its text in the bin', `${binned}.then((b) => /meditor:scratch opened\\.md: its tab was closed .*Not saved yet/.test(b))`);

    // a tab whose record is gone (closed in another window) goes, its unsaved text into the bin
    const openIt = async (what) => {
      await evaluate(`window.showOpenFilePicker = async () => [await smokeDisk.file('opened.md')]`); // (a reload took it)
      await evaluate(`document.getElementById('openRepo').click()`);
      await waitFor('the open… dialog', `document.getElementById('repoDlg').open`);
      await evaluate(`document.getElementById('repoLocal').click()`);
      await waitFor(what, `!document.getElementById('repoDlg').open && document.getElementById('docPath').textContent.includes('opened.md') && location.hash.startsWith('#local=')`);
      return evaluate(`location.hash.slice('#local='.length)`);
    };
    const id2 = await openIt('opened.md in a new tab');
    assert(id2 !== id, 'the same id again');
    await typeInEditor('Second try.\n');
    await waitFor('its draft', `(localStorage.getItem('meditor:file:${id2}') || '').includes('Second try.')`);
    await evaluate(`${tabOf('notes.md')}.querySelector('.tabname').click()`);
    await waitFor('the scratchpad in front', `location.hash === ''`);
    await reload();
    await waitFor('the scratchpad, opened.md’s tab not read', `location.hash === '' && ${tabOf('opened.md')}`);
    await evaluate(`new Promise((ok) => { const r = indexedDB.open('meditor'); r.onsuccess = () => { const tx = r.result.transaction('files', 'readwrite'); tx.objectStore('files').delete(${JSON.stringify(id2)}); tx.oncomplete = () => { r.result.close(); ok(); }; }; })`);
    await evaluate(`${tabOf('opened.md')}.querySelector('.tabname').click()`);
    await waitFor('its tab gone, said so', `!${tabOf('opened.md')} && document.getElementById('toast').textContent.includes('in the bin')`);
    await waitFor('its text in the bin', `${binned}.then((b) => /closed in another window .*Second try/.test(b))`);
    assert(!(await evaluate(`localStorage.getItem('meditor:file:${id2}')`)), 'its draft is still stored');

    // a file whose tab is not read yet, opened again: that tab, not another
    const id3 = await openIt('opened.md in a new tab');
    await evaluate(`${tabOf('notes.md')}.querySelector('.tabname').click()`);
    await waitFor('the scratchpad in front', `location.hash === ''`);
    await reload();
    await waitFor('the scratchpad, opened.md’s tab not read', `location.hash === '' && ${tabOf('opened.md')}`);
    assert(await openIt('opened.md in its tab') === id3, 'opened in another tab');
    assert(await evaluate(tabNames) === 'notes.md opened.md', `the tabs are ${await evaluate(tabNames)}`);

    // save as… from it, and another tab put in front while it is written: the tab saved
    // from is the new file's, the scratchpad stays notes.md's
    await evaluate(`window.showSaveFilePicker = async () => smokeDisk.file('saved-as.md'); smokeDisk.slow = 600;`);
    await evaluate(`document.getElementById('download').click()`);
    await evaluate(`[...document.querySelectorAll('#menu button')].find((b) => b.textContent === 'save as…').click()`);
    await sleep(100);
    await evaluate(`${tabOf('notes.md')}.querySelector('.tabname').click()`);
    await waitFor('saved-as.md written', `smokeDisk.read('saved-as.md').then((t) => t.includes('Saved from the dialog’s file.')).catch(() => false)`);
    await evaluate(`smokeDisk.slow = 0`);
    await waitFor('its tab named saved-as.md, the scratchpad still notes.md', `${tabNames} === 'notes.md saved-as.md' && document.getElementById('docPath').textContent.includes('notes.md')`);
    await waitFor('saved-as.md kept under its tab', `${keptTab(id3)}.then((k) => k && k.name === 'saved-as.md')`);
    assert(await evaluate(`${keptFile}.then((k) => k && k.name)`) === 'notes.md', 'the scratchpad’s file is no longer notes.md');
    await evaluate(`${tabOf('saved-as.md')}.querySelector('.tabx').click()`);
    await waitFor('the scratchpad, alone', `${tabNames} === 'notes.md'`);
  }, ['save as']);



  // 3f ---------------------------------------------------------------
  // The page left (into the back/forward cache) while its first open of IndexedDB was under way
  // was frozen with it, and every later open, in every page of the site, waited behind it (as
  // on a CI runner's cold first Chrome, its disk slow). An open waits here until another tab
  // lets go of the database; on a fresh origin, so that the database is not there yet.
  await check('IndexedDB: a page left while its open waits does not hold up the next page’s', async () => {
    const other = await serve(dir);
    otherSites.add(other.origin);
    let tab = null;
    try {
      ({ targetId: tab } = await cdp.send('Target.createTarget', { url: `${other.origin}/manifest.webmanifest` }));
      const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: tab, flatten: true });
      const inTab = async (expression) => (await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId)).result.value;
      for (const until = Date.now() + WAIT; await inTab('document.readyState') !== 'complete';) {
        if (Date.now() > until) throw new Error('the other tab did not load');
        await sleep(50);
      }
      const held = await inTab(`new Promise((ok) => {
        const r = indexedDB.open('meditor', 1);
        r.onsuccess = () => { window.held = r.result; ok('held'); };
        r.onerror = () => ok('error: ' + r.error);
      })`);
      assert(held === 'held', `the other tab: ${held}`);
      await navigate(`${other.origin}/`);
      await waitFor('the scratchpad', `document.getElementById('docPath').textContent === 'scratchpad'`);
      await typeInEditor('Kept as a version.\n', { replace: true });
      await waitFor('the scratchpad to be stored', `(localStorage.getItem('meditor:scratch') || '').includes('Kept as')`);
      // the next save keeps that as a version: the page's first open, which waits, and is left
      await evaluate(`(() => {
        const open = indexedDB.open.bind(indexedDB);
        indexedDB.open = (...a) => {
          indexedDB.open = open;
          const r = open(...a);
          r.addEventListener('blocked', () => { location.href = '/?launch'; });
          return r;
        };
      })()`);
      await typeInEditor('Replaced.\n', { replace: true });
      // the next page (a file launched into the scratchpad keeps what was there as a version)
      await waitFor('the page to be left', `location.search === '?launch' && document.readyState === 'complete'`);
      assert(await inTab(`(held.close(), 'closed')`) === 'closed', 'the other tab did not let go');
      await waitFor('the next page’s version of the scratchpad', `new Promise((ok) => {
        const t = setTimeout(() => ok(false), 2000);
        const r = indexedDB.open('meditor');
        r.onupgradeneeded = () => r.transaction.abort();
        r.onsuccess = () => {
          clearTimeout(t);
          const db = r.result;
          try {
            const q = db.transaction('versions').objectStore('versions').getAll();
            q.onsuccess = () => { db.close(); ok(q.result.some((v) => v.text === 'Replaced.\\n' && /talk\\.jimd/.test(v.why))); };
            q.onerror = () => { db.close(); ok(false); };
          } catch { db.close(); ok(false); }
        };
        r.onerror = () => { clearTimeout(t); ok(false); };
      })`);
    } finally {
      if (tab) await cdp.send('Target.closeTarget', { targetId: tab }).catch(() => {});
      // (the checks after this one begin on the site's origin)
      await navigate(`${origin}/`).then(() => settle(), () => {}).catch(() => {});
      other.srv.closeAllConnections?.();
      other.srv.close();
      other.missing.splice(0);
    }
  }, ['scratchpad']);

  // 4 ----------------------------------------------------------------
  await check('repository: open a file from the address, file list, preview, draft, Ctrl+P', async () => {
    // a fake sign-in, as auth.js stores a personal access token
    await evaluate(`localStorage.setItem('meditor:auth', JSON.stringify({ kind: 'pat', token: 'smoke-fake-token', id: 'smoke' }))`);
    await navigate(`${origin}/?smoke#repo=${OWNER}/${REPO}&ref=main&path=README.md`);
    await waitFor('README.md to open', `document.getElementById('docPath').textContent.includes('README.md') && document.getElementById('src').value.startsWith('# Notes')`);
    await waitFor('the account', `document.getElementById('account').textContent.includes('smoke-user')`);
    await waitFor('the file list', `(() => { const t = document.getElementById('tree').textContent; return t.includes('README.md') && t.includes('docs'); })()`);
    await waitFor('the preview', `document.querySelector('#preview h1')?.textContent.includes('Notes') && document.querySelector('#preview [data-line] strong')?.textContent === 'meditor'`);
    // IndexedDB answers (an open begun while the last page was being left must not wedge it)
    const idb = await evaluate(`new Promise((ok) => {
      const t = setTimeout(() => ok('no answer in 5 s'), 5000);
      const r = indexedDB.open('meditor');
      r.onupgradeneeded = () => r.transaction.abort(); // (the page creates it, not this)
      r.onsuccess = () => { clearTimeout(t); r.result.close(); ok('open'); };
      r.onerror = () => { clearTimeout(t); ok('error: ' + r.error); };
    })`);
    assert(idb === 'open', `IndexedDB: ${idb}`);
    await typeInEditor('\nEdited by the smoke test.\n');
    await waitFor('the draft of README.md to be stored', `(localStorage.getItem(${JSON.stringify(draftKey('README.md'))}) || '').includes('Edited by the smoke test.')`);
    await waitFor('the preview to follow', `document.getElementById('preview').textContent.includes('Edited by the smoke test.')`);

    await key('p', { ctrl: true });
    await waitFor('the quick switcher', `document.getElementById('quickDlg').open && document.activeElement === document.getElementById('quickInput')`);
    await cdp.send('Input.insertText', { text: 'guide' });
    await waitFor('docs/guide.md first in the switcher', `document.querySelector('#quickList li')?.textContent.includes('guide.md')`);
    await key('Enter');
    await waitFor('docs/guide.md to open', `!document.getElementById('quickDlg').open && document.getElementById('docPath').textContent.includes('docs/guide.md') && location.hash.includes('path=docs/guide.md')`);
    await waitFor('its preview', `document.querySelector('#preview h1')?.textContent.includes('Guide') && document.querySelector('#preview pre [class^="pl-"]')`);
    await typeInEditor('\nAnd the guide too.\n');
    await waitFor('the draft of docs/guide.md', `(localStorage.getItem(${JSON.stringify(draftKey('docs/guide.md'))}) || '').includes('And the guide too.')`);
    await settle();
  });

  // 5 ----------------------------------------------------------------
  await check('commit: both drafts in one commit through the Git Data API; drafts cleared', async () => {
    const before = api.calls.length;
    await evaluate(`document.getElementById('commit').click()`);
    await waitFor('the commit dialog with both files', `document.getElementById('commitDlg').open && document.querySelectorAll('#commitFiles li input[type=checkbox]').length === 2`);
    // the open file is checked; the other draft is offered, to check
    await evaluate(`(() => {
      for (const b of document.querySelectorAll('#commitFiles li input[type=checkbox]')) if (!b.checked) b.click();
      const msg = document.getElementById('commitMsg');
      msg.value = 'Smoke test commit';
      msg.dispatchEvent(new Event('input'));
      document.querySelector('input[name="target"][value="pr"]').checked = true;
      msg.focus();
    })()`);
    // Ctrl+S over the dialog leaves it as it is (#122)
    await key('s', { ctrl: true });
    const kept = await evaluate(`[document.getElementById('commitDlg').open, document.getElementById('commitMsg').value, document.querySelector('input[name="target"]:checked').value, document.querySelectorAll('#commitFiles li input:checked').length].join('|')`);
    assert(kept === 'true|Smoke test commit|pr|2', `after Ctrl+S, the dialog (open|message|target|checked) is ${kept}`);
    // while the commit is under way, neither Escape nor cancel closes the dialog (#115)
    let release;
    api.hold = new Promise((r) => { release = r; });
    await evaluate(`(() => {
      document.querySelector('input[name="target"][value="direct"]').checked = true;
      document.getElementById('commitGo').click();
    })()`);
    try {
      for (const t0 = Date.now(); !api.waiting; await sleep(20)) if (Date.now() - t0 > 10000) throw new Error('the commit never wrote');
      await key('Escape');
      await key('Escape');
      await evaluate(`document.querySelector('#commitDlg [data-close]').click()`);
      assert(await evaluate(`document.getElementById('commitDlg').open`), 'the dialog closed while the commit was under way');
    } finally {
      api.hold = null;
      api.waiting = false;
      release();
    }
    await waitFor('the commit to finish', `!document.getElementById('commitDlg').open && document.getElementById('toast').textContent.includes('Committed')`);
    const calls = api.calls.slice(before).map((c) => ({ ...c, path: c.path.replace(`/repos/${OWNER}/${REPO}`, '') }));
    const seq = calls.map((c) => `${c.method} ${c.path}`);
    const writes = seq.filter((s) => !s.startsWith('GET'));
    const want = ['POST /git/blobs', 'POST /git/blobs', 'POST /git/trees', 'POST /git/commits', 'PATCH /git/refs/heads/main'];
    assert(JSON.stringify(writes) === JSON.stringify(want), `writes were:\n      ${writes.join('\n      ')}`);
    const firstWrite = seq.indexOf('POST /git/blobs');
    assert(seq.indexOf('GET /git/ref/heads/main') >= 0 && seq.indexOf('GET /git/ref/heads/main') < firstWrite, 'the branch head was not read first');
    assert(seq.indexOf(`GET /git/commits/${HEAD}`) < firstWrite, 'the head commit was not read before writing');
    assert(calls.every((c) => c.status < 300), `a call failed: ${calls.filter((c) => c.status >= 300).map((c) => `${c.method} ${c.path} ${c.status}`).join(', ')}`);
    const blobs = calls.filter((c) => c.path === '/git/blobs').map((c) => Buffer.from(c.body.content, 'base64').toString('utf8'));
    assert(blobs.some((t) => t.includes('Edited by the smoke test.')) && blobs.some((t) => t.includes('And the guide too.')), 'the blobs are not the edited texts');
    const tree = calls.find((c) => c.path === '/git/trees').body.tree.map((e) => e.path).sort();
    assert(JSON.stringify(tree) === JSON.stringify(['README.md', 'docs/guide.md']), `the tree has ${tree.join(', ')}`);
    assert(calls.find((c) => c.path === '/git/commits').body.message === 'Smoke test commit', 'the commit message was not ours');
    await waitFor('the drafts to be cleared', `!localStorage.getItem(${JSON.stringify(draftKey('README.md'))}) && !localStorage.getItem(${JSON.stringify(draftKey('docs/guide.md'))})`);
    log(`    ${seq.join(' → ')}`);
  }, ['repository']);

  // 5' ---------------------------------------------------------------
  await check('change marks (#131): lines changed, added and removed against the commit are marked, on their rows (wrapped, proportional, numbers off); a click shows the old text; revert, and undo it; by the palette', async () => {
    const src = `document.getElementById('src')`;
    await evaluate(`location.hash = '#repo=${OWNER}/${REPO}&ref=main&path=README.md'`);
    await waitFor('README.md in front', `document.getElementById('docPath').textContent.includes('README.md') && ${src}.value.startsWith('# Notes')`);
    const base = await evaluate(`${src}.value`);
    const lines = base.split('\n');
    assert(lines.length >= 6 && lines[4] === '- [ ] read the guide', `README.md is ${JSON.stringify(base)}`);
    assert(await evaluate(`!document.querySelector('#srcWrap .chmark')`), 'marks on a file just committed');
    const at = (i) => lines.slice(0, i).join('\n').length + (i ? 1 : 0); // (where line i begins, in the base)
    const long = ', changed, and long enough to wrap onto rows of its own: ' + 'more words, '.repeat(16) + 'its end';
    // line 1 changed (and wrapped), two lines added after line 2, line 5 removed
    await evaluate(`(() => { const t = ${src}; t.focus(); t.setSelectionRange(${at(4)}, ${at(5)}); document.execCommand('delete'); })()`);
    await evaluate(`(() => { const t = ${src}; t.setSelectionRange(${at(2)}, ${at(2)}); })()`);
    await cdp.send('Input.insertText', { text: 'added one\nadded two\n' });
    await evaluate(`(() => { const t = ${src}; t.setSelectionRange(${lines[0].length}, ${lines[0].length}); })()`);
    await cdp.send('Input.insertText', { text: long });
    const want = 'changed:0-1,added:2-4,removed:6';
    // the marks against the highlighted copy's lines (laid out as the textarea's): a bar from its
    // first line's top to its last line's bottom, a removal's triangle on the line's top edge
    const marks = (what) => waitFor(`the marks ${what}`, `(() => {
      const rows = [...document.querySelectorAll('#srcHlText > div > div')].map((d) => d.getBoundingClientRect());
      const ta = ${src}.getBoundingClientRect();
      const text = ta.left + parseFloat(getComputedStyle(${src}).paddingLeft);
      const g = document.querySelector('#srcWrap .lngutter').getBoundingClientRect();
      const ms = [...document.querySelectorAll('#srcWrap .chmarks .chmark')].map((m) => {
        const r = m.getBoundingClientRect();
        const h = m.hunk;
        const kind = m.className.replace('chmark ', '');
        const off = kind === 'removed' ? Math.abs(r.top + r.height / 2 - rows[h.from].top)
          : Math.max(Math.abs(r.top - rows[h.from].top), Math.abs(r.bottom - rows[h.to - 1].bottom));
        return { k: kind + ':' + h.from + (kind === 'removed' ? '' : '-' + h.to), off, rows: kind === 'removed' ? 0 : Math.round(r.height / parseFloat(getComputedStyle(${src}).lineHeight)),
          inGap: r.left >= (g.width ? g.right - 1 : ta.left) && r.right <= text + 1, title: m.title };
      });
      const got = ms.map((m) => m.k).join();
      if (got !== ${JSON.stringify(want)}) return false;
      return ms;
    })()`);
    let ms = await marks('after the edits');
    await screenshot('change-marks-mono');
    const aligned = (ms, what) => {
      for (const m of ms) assert(m.off <= 1.5 && m.inGap, `${what}: ${m.k} is ${m.off} px off its lines${m.inGap ? '' : ', not in the gap'}`);
      assert(ms[0].rows >= 3, `${what}: the wrapped line's bar spans ${ms[0].rows} rows`);
    };
    aligned(ms, 'monospaced');
    assert(/^changed: line 1, was 1 line/.test(ms[0].title) && /^added: lines 3–4/.test(ms[1].title) && /^removed: 1 line, after line 6/.test(ms[2].title), `their titles: ${ms.map((m) => m.title).join('; ')}`);
    // in the proportional font, and with the line numbers off: still on their lines
    const gear = async (label) => {
      await evaluate(`document.getElementById('srcSettings').click()`);
      await waitFor('the gear’s menu', `!document.getElementById('menu').hidden`);
      await evaluate(`[...document.querySelectorAll('#menu button')].find((b) => b.getAttribute('aria-label') === ${JSON.stringify(label)} || b.textContent.trim().startsWith(${JSON.stringify(label)})).click()`);
      await key('Escape');
    };
    const mono = await evaluate(`getComputedStyle(${src}).fontFamily`);
    await gear('proportional font');
    await waitFor('the proportional font', `getComputedStyle(${src}).fontFamily !== ${JSON.stringify(mono)}`);
    await evaluate(`new Promise((r) => setTimeout(r, 400))`);
    aligned(await marks('in the proportional font'), 'proportional');
    await screenshot('change-marks-proportional');
    await gear('proportional font');
    await evaluate(`document.getElementById('lineNumbers').click()`);
    await evaluate(`new Promise((r) => setTimeout(r, 400))`);
    aligned(await marks('with the line numbers off'), 'numbers off');
    await screenshot('change-marks-nonumbers');
    await evaluate(`document.getElementById('lineNumbers').click()`);
    await evaluate(`new Promise((r) => setTimeout(r, 400))`);
    ms = await marks('with the numbers back');
    aligned(ms, 'numbers back');

    // a click on the changed line's mark: its old text, and revert puts it back
    const clickAt = async (sel, i = 0) => {
      const b = await evaluate(`(() => { const r = document.querySelectorAll(${JSON.stringify(sel)})[${i}].getBoundingClientRect(); return { x: r.left + Math.min(3, r.width / 2), y: r.top + Math.min(r.height / 2, 8) }; })()`);
      for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', { type, x: b.x, y: b.y, button: 'left', clickCount: 1 });
    };
    const popover = () => evaluate(`(() => { const p = document.querySelector('.chpop'); return p && { label: p.getAttribute('aria-label'), role: p.getAttribute('role'), old: p.querySelector('.chpold')?.textContent ?? null, none: p.querySelector('.chpnone')?.textContent ?? null, focus: p.contains(document.activeElement) }; })()`);
    await clickAt('#srcWrap .chmark.changed');
    await waitFor('the popover', `document.querySelector('.chpop')`);
    let p = await popover();
    assert(p.role === 'dialog' && p.label === 'changed: line 1, was 1 line' && p.old === lines[0], `the changed line's popover: ${JSON.stringify(p)}`);
    await screenshot('change-marks-popover');
    const theme = await evaluate(`document.documentElement.dataset.theme ?? null`);
    await evaluate(`document.documentElement.dataset.theme = 'dark'`);
    await screenshot('change-marks-popover-dark');
    await evaluate(theme ? `document.documentElement.dataset.theme = ${JSON.stringify(theme)}` : `delete document.documentElement.dataset.theme`);
    const edited = await evaluate(`${src}.value`);
    await clickAt('.chpop .chprevert');
    await waitFor('line 1 put back', `${src}.value.split('\\n')[0] === ${JSON.stringify(lines[0])} && !document.querySelector('.chpop')`);
    await waitFor('its mark gone', `[...document.querySelectorAll('#srcWrap .chmark')].map((m) => m.className).join() === 'chmark added,chmark removed'`);
    // Ctrl+Z undoes the revert
    await evaluate(`${src}.focus()`);
    await key('z', { ctrl: true });
    await waitFor('the revert undone', `${src}.value === ${JSON.stringify(edited)}`);
    await waitFor('its mark back', `document.querySelectorAll('#srcWrap .chmark').length === 3`);

    // the added lines: nothing was there
    await clickAt('#srcWrap .chmark.added');
    await waitFor('the added lines’ popover', `document.querySelector('.chpop .chpnone')`);
    p = await popover();
    assert(p.label === 'added: lines 3–4' && p.old === null, `the added lines' popover: ${JSON.stringify(p)}`);
    await key('Escape');
    await waitFor('it closed by Esc', `!document.querySelector('.chpop')`);

    // by keyboard: the palette's "next change", from line 1, goes to the added lines (and the
    // caret with it), the popover taking the focus; ↓ in it to the removal; Esc gives the text
    // the focus back
    await evaluate(`(() => { const t = ${src}; t.focus(); t.setSelectionRange(0, 0); })()`);
    await key('p', { ctrl: true });
    await waitFor('go to…', `document.getElementById('quickDlg').open && document.activeElement === document.getElementById('quickInput')`);
    await cdp.send('Input.insertText', { text: '>next change' });
    await waitFor('"next change" chosen', `document.querySelector('#quickList li[aria-selected="true"] .nm')?.textContent === 'next change'`);
    await key('Enter');
    await waitFor('the next change shown', `document.querySelector('.chpop')?.contains(document.activeElement)`);
    p = await popover();
    const caret = await evaluate(`${src}.selectionStart`);
    assert(p.label === 'added: lines 3–4' && caret === edited.split('\n').slice(0, 2).join('\n').length + 1, `"next change": ${JSON.stringify(p)}, the caret at ${caret}`);
    await evaluate(`document.querySelector('.chpop button[aria-label="next change"]').click()`);
    await waitFor('the removal', `document.querySelector('.chpop')?.getAttribute('aria-label') === 'removed: 1 line, after line 6'`);
    p = await popover();
    assert(p.old === lines[4], `the removed line's popover: ${JSON.stringify(p)}`);
    await key('Escape');
    await waitFor('the focus back in the text', `!document.querySelector('.chpop') && document.activeElement === ${src}`);

    // the text as committed again: no marks, not dirty
    await typeInEditor(base, { replace: true });
    await waitFor('no marks', `${src}.value === ${JSON.stringify(base)} && !document.querySelector('#srcWrap .chmark') && document.getElementById('dirty').hidden`);
  }, ['commit']);

  // 5a ---------------------------------------------------------------
  await check('share: a link with a line opens the file there; the menu copies its links', async () => {
    await evaluate(`location.hash = '#repo=${OWNER}/${REPO}&ref=main&path=README.md&line=3'`);
    // the caret on line 3 (after '# Notes\n\n'), and the address names the file alone
    await waitFor('README.md, the caret on line 3', `document.getElementById('docPath').textContent.includes('README.md')
      && document.getElementById('src').selectionStart === 9 && !location.hash.includes('line=')`);
    assert(await evaluate(`!document.getElementById('share').hidden`), 'no share button for a repository file');
    // no clipboard to grant in headless Chrome: what is written is kept
    await evaluate(`Object.defineProperty(navigator.clipboard, 'writeText', { configurable: true, value: (t) => { window.smokeCopied = t; return Promise.resolve(); } })`);
    const pick = async (label) => {
      await evaluate(`window.smokeCopied = null; document.getElementById('toast').hidden = true; document.getElementById('share').click()`);
      await waitFor('the share menu', `!document.getElementById('menu').hidden && document.activeElement?.closest('#menu')`);
      const labels = await evaluate(`[...document.querySelectorAll('#menu button')].map((b) => b.textContent)`);
      const i = labels.indexOf(label);
      assert(i >= 0, `the menu has ${labels.join(', ')}`);
      await evaluate(`document.querySelectorAll('#menu button')[${i}].click()`);
      await waitFor('the link copied', `window.smokeCopied && !document.getElementById('toast').hidden && document.getElementById('toast').textContent.includes('Link copied') && document.getElementById('toast').getAttribute('role') === 'status' && document.getElementById('menu').hidden`);
      return evaluate('window.smokeCopied');
    };
    const base = `${origin}/`;
    let got = await pick('meditor link');
    assert(got === `${base}#repo=${OWNER}/${REPO}&path=README.md`, `copied ${got}`);
    got = await pick('meditor link to line 3');
    assert(got === `${base}#repo=${OWNER}/${REPO}&path=README.md&line=3`, `copied ${got}`);
    got = await pick('GitHub link to “Notes”');
    assert(got === `https://github.com/${OWNER}/${REPO}/blob/main/README.md#notes`, `copied ${got}`);
    assert(await evaluate(`!document.querySelector('#menu .menunote')`), 'a public repository said to be private');
  }, ['repository']);

  // 5a' --------------------------------------------------------------
  await check('file history (#131): the commits that changed README.md, paged; one chosen shows its changes; restored as a draft, Ctrl+Z undoes it; errors in a toast', () => (async () => {
    const S = `document.getElementById('src')`;
    const dlg = `document.getElementById('fileHistDlg')`;
    const rows = `[...document.querySelectorAll('#fileHistList [role=option]')]`;
    const chosen = `document.querySelector('#fileHistList [aria-selected="true"]')`;
    const diff = `document.getElementById('fileHistDiff')`;
    await waitFor('README.md in front', `document.getElementById('docPath').textContent.includes('README.md') && !${dlg}.open`);
    const before = await evaluate(`${S}.value`);
    // from the command palette, loaded on first use
    await evaluate(`${S}.focus()`);
    await key('p', { ctrl: true });
    await waitFor('go to…', `document.getElementById('quickDlg').open`);
    await cdp.send('Input.insertText', { text: '>file history' });
    await waitFor('the command', `document.querySelector('#quickList li[aria-selected="true"] .nm')?.textContent === 'file history'`);
    await key('Enter');
    await waitFor('the history, its first page', `${dlg}.open && ${rows}.length === 2 && document.activeElement === ${rows}[0]`);
    const first = await evaluate(`${rows}.map((r) => r.textContent).join(' / ')`);
    assert(/^Tidy the notes.*smoke-user.*e300000/.test(first) && first.includes('Add a task'), `the rows: ${first}`);
    assert(await evaluate(`${rows}[0].querySelector('a').href`) === `https://github.com/${OWNER}/${REPO}/commit/${sha('e3')}`, 'the short sha does not link to the commit');
    assert(await evaluate(`!document.getElementById('fileHistMore').hidden`), 'no button for the older commits');
    // the newest, chosen: what it changed against the commit before it
    await waitFor('its changes', `${diff}.querySelector('.add')?.textContent.includes('Kept in **meditor**.') && ${diff}.querySelector('.del')?.textContent.includes('Kept here.')`);
    // ↓: the next, then past the end the older page, which ends where the file was added
    await key('ArrowDown');
    await waitFor('the second chosen, its changes', `${chosen}?.textContent.startsWith('Add a task') && document.activeElement === ${chosen}
      && ${diff}.querySelector('.add')?.textContent.includes('- [ ] read the guide') && !${diff}.querySelector('.del')`);
    await key('ArrowDown');
    await waitFor('the older page', `${rows}.length === 3 && ${chosen}?.textContent.startsWith('Start the notes') && document.activeElement === ${chosen}`);
    await waitFor('the end of the history', `document.getElementById('fileHistMore').hidden && document.getElementById('fileHistEnd').textContent.includes('was added in its oldest commit')
      && [...${diff}.querySelectorAll('.add')].some((a) => a.textContent === '+ Kept here.') && !${diff}.querySelector('.del')`);
    // against the text now; its text
    await evaluate(`document.querySelector('[data-fh="now"]').click()`);
    await waitFor('against the text now', `document.querySelector('[data-fh="now"]').getAttribute('aria-pressed') === 'true' && ${diff}.querySelector('.del')?.textContent.includes('Kept in **meditor**.')`);
    await evaluate(`document.querySelector('[data-fh="text"]').click()`);
    await waitFor('its text', `${diff}.textContent === ${JSON.stringify(HISTORY[sha('e1')].text)}`);
    // restore as draft: the editor has it, as an edit, and it is the draft; Ctrl+Z takes it out
    await waitFor('restore enabled', `!document.getElementById('fileHistRestore').disabled`);
    await evaluate(`document.getElementById('fileHistRestore').click()`);
    await waitFor('the old text in the editor', `!${dlg}.open && ${S}.value === ${JSON.stringify(HISTORY[sha('e1')].text)} && document.activeElement === ${S}`);
    await waitFor('the draft stored', `(JSON.parse(localStorage.getItem(${JSON.stringify(draftKey('README.md'))}) || 'null')?.text) === ${JSON.stringify(HISTORY[sha('e1')].text)}`);
    await key('z', { ctrl: true });
    await waitFor('Ctrl+Z to undo the restore', `${S}.value === ${JSON.stringify(before)}`);
    await waitFor('the draft to follow', `(JSON.parse(localStorage.getItem(${JSON.stringify(draftKey('README.md'))}) || 'null')?.text ?? ${JSON.stringify(before)}) === ${JSON.stringify(before)}`);
    // errors: the rate limit, then a repository GitHub does not show: a toast each, no dialog
    const reads = api.calls.length;
    for (const [status, message, said] of [[403, 'API rate limit exceeded for 127.0.0.1.', 'limiting how fast'], [404, 'Not Found', 'Not found']]) {
      api.historyError = [status, { message }];
      try {
        await evaluate(`window.smokeToasts.length = 0; document.getElementById('historyBtn').click()`);
        await waitFor('draft history, with the file’s commits', `document.getElementById('historyDlg').open && !document.getElementById('fileHistOpen').hidden`);
        await evaluate(`document.getElementById('fileHistOpen').click()`);
        await waitFor(`the ${status} said in a toast`, `window.smokeToasts.some((t) => t.includes(${JSON.stringify(said)})) && document.getElementById('toast').getAttribute('role') === 'alert'`);
        assert(await evaluate(`!${dlg}.open && !document.getElementById('historyDlg').open`), `a dialog open after the ${status}`);
      } finally {
        api.historyError = null;
      }
    }
    for (let i = api.unmocked.length - 1; i >= 0; i--) if (api.unmocked[i].includes('/commits?path=README.md')) api.unmocked.splice(i, 1);
    expectProblems(/status of 40[34] .*\/commits\?path=README\.md/);
    assert(api.calls.length - reads === 2, `after an error, more was asked: ${api.calls.slice(reads).map((c) => c.path).join(', ')}`);
  })().catch(async (e) => {
    // (a dialog left open would hold up the checks after this one)
    await evaluate(`for (const d of document.querySelectorAll('dialog[open]')) d.close()`).catch(() => {});
    throw e;
  }), ['repository']);

  // 5b ---------------------------------------------------------------
  await check('keys (#130): the tabs and the file list are a Tab stop each, moved about with the arrows; the filter is fuzzy, highlighted', async () => {
    const src = `document.getElementById('src')`;
    const front = `document.querySelector('#tabList .tab.front .nm')?.textContent`;
    const focusedTab = `document.activeElement?.closest('#tabList .tab')?.querySelector('.nm').textContent`;
    await waitFor('README.md in front, guide.md in a tab', `${front} === 'README.md' && [...document.querySelectorAll('#tabList .nm')].some((n) => n.textContent === 'guide.md')`);
    const names = await evaluate(`[...document.querySelectorAll('#tabList .nm')].map((n) => n.textContent)`);
    const stops = await evaluate(`[...document.querySelectorAll('#tabList button')].filter((b) => b.tabIndex >= 0).map((b) => b.className + ':' + b.textContent)`);
    assert(stops.length === 1 && stops[0] === 'tabname:README.md', `the tab strip's Tab stops: ${stops.join(', ')}`);
    const n = names.length;
    const at = names.indexOf('README.md');
    await evaluate(`document.querySelector('#tabList .tab.front .tabname').focus()`);
    // ←/→ around the ends, Home, End: the focus moves, the tab in front does not
    const seen = [];
    for (const k of ['ArrowRight', 'ArrowRight', 'ArrowLeft', 'Home', 'End', 'ArrowRight']) {
      await key(k);
      seen.push(await evaluate(focusedTab));
    }
    const want = [names[(at + 1) % n], names[(at + 2) % n], names[(at + 1) % n], names[0], names[n - 1], names[0]];
    assert(JSON.stringify(seen) === JSON.stringify(want), `the focus went ${seen.join(' → ')}, not ${want.join(' → ')}`);
    assert(await evaluate(`${front} === 'README.md' && [...document.querySelectorAll('#tabList .tabname')].filter((b) => b.tabIndex === 0).length === 1`), 'arrows switched the tab, or left more than one Tab stop');
    // Enter shows the focused tab
    for (let i = 0; i < n && await evaluate(focusedTab) !== 'guide.md'; i++) await key('ArrowRight');
    await key('Enter');
    await waitFor('guide.md in front', `${front} === 'guide.md' && ${src}.value.startsWith('# Guide')`);
    // the focus gone from the strip (to the source): its Tab stop is the tab in front
    await waitFor('the Tab stop on guide.md', `[...document.querySelectorAll('#tabList .tabname')].filter((b) => b.tabIndex === 0).map((b) => b.textContent).join() === 'guide.md'`);

    // the file list: one Tab stop, the open file (and its ✎ ✕)
    const tree = `document.getElementById('tree')`;
    const focusedItem = `(document.activeElement?.closest('#tree .node')?.querySelector('.nm').textContent ?? '')`;
    await waitFor('the file list with guide.md current', `${tree}.querySelector('.node.current')?.dataset.path === 'docs/guide.md'`);
    const treeStops = await evaluate(`[...${tree}.querySelectorAll('.node, button, a')].filter((b) => b.tabIndex >= 0).map((b) => b.dataset.path || b.dataset.dir || b.className)`);
    assert(JSON.stringify(treeStops) === JSON.stringify(['docs/guide.md', 'docs/guide.md', 'docs/guide.md']), `the file list's Tab stops: ${treeStops.join(', ')}`);
    await evaluate(`${tree}.querySelector('.node.current').focus()`);
    const walk = async (keys) => {
      const out = [];
      for (const k of keys) {
        await key(k);
        out.push(await evaluate(focusedItem));
      }
      return out.join(' ');
    };
    // ↑ to docs/, ← closes it (the focus stays), ↓ README.md, Home, → opens docs/, → into it, ↓, ← up, End
    let got = await walk(['ArrowUp', 'ArrowLeft', 'ArrowDown', 'Home', 'ArrowRight', 'ArrowRight', 'ArrowDown', 'ArrowLeft', 'End']);
    assert(got === 'docs/ docs/ README.md docs/ docs/ guide.md long.md docs/ README.md', `the focus went: ${got}`);
    assert(await evaluate(`${tree}.querySelector('[data-dir="docs"]').getAttribute('aria-expanded')`) === 'true', 'docs/ is not open again');
    // ← on docs/ closes it, though the open file is in it
    await evaluate(`${tree}.querySelector('[data-dir="docs"]').focus()`);
    await key('ArrowLeft');
    assert(await evaluate(`${tree}.querySelector('[data-dir="docs"]').getAttribute('aria-expanded') === 'false' && !${tree}.querySelector('[data-path="docs/guide.md"]')`), '← did not close docs/');
    await key('ArrowRight');
    got = await walk(['ArrowRight', 'ArrowDown', 'ArrowDown', 'ArrowDown']);
    assert(got === 'guide.md long.md notes.txt README.md', `the focus went: ${got}`);
    // Enter opens README.md (in its tab); the item last focused is the Tab stop still
    await key('Enter');
    await waitFor('README.md in front', `${front} === 'README.md' && ${src}.value.startsWith('# Notes')`);
    await waitFor('README.md current in the list', `${tree}.querySelector('.node.current')?.dataset.path === 'README.md'`);
    assert(await evaluate(`[...${tree}.querySelectorAll('.node')].filter((b) => b.tabIndex === 0).map((b) => b.dataset.path).join()`) === 'README.md', 'not one Tab stop after opening');
    // the editor keeps its arrows: ← in the source moves the caret, not the list or the tabs
    await evaluate(`(() => { const t = ${src}; t.focus(); t.setSelectionRange(5, 5); })()`);
    await key('ArrowLeft');
    assert(await evaluate(`${src}.selectionStart === 4 && document.activeElement === ${src} && ${front} === 'README.md'`), 'an arrow in the editor went elsewhere');

    // the filter: fuzzy, the matched characters marked, drawn once typing stops
    const filter = `document.getElementById('filter')`;
    await evaluate(`${filter}.focus()`);
    await cdp.send('Input.insertText', { text: 'gdmd' });
    await waitFor('the filtered list', `[...${tree}.querySelectorAll('.node')].map((b) => b.dataset.path).join() === 'docs/guide.md'`);
    const marks = await evaluate(`[...${tree}.querySelectorAll('.node .nm mark')].map((m) => m.textContent).join('|')`);
    assert(marks === 'g|d|md', `marked: ${marks}`);
    assert(await evaluate(`${tree}.querySelector('.node .nm').textContent === 'docs/guide.md'`), 'the hit does not read its path');
    // ↓ from the filter: into the list
    await key('ArrowDown');
    assert(await evaluate(focusedItem) === 'docs/guide.md', 'ArrowDown from the filter did not reach the list');
    await evaluate(`(() => { const f = ${filter}; f.value = 'zzzq'; f.dispatchEvent(new Event('input')); })()`);
    await waitFor('no hits', `${tree}.textContent.includes('no file matches')`);
    // cleared: the tree, at once
    await evaluate(`(() => { const f = ${filter}; f.value = ''; f.dispatchEvent(new Event('input')); })()`);
    assert(await evaluate(`!!${tree}.querySelector('[data-dir="docs"]')`), 'clearing the filter did not bring the tree back at once');
  }, ['repository']);

  // 5' ---------------------------------------------------------------
  await check('file list (#132): a directory opened or closed draws its own items only; the others stay as they were, and so does the Tab stop', async () => {
    const r = await evaluate(`(async () => {
      const tree = document.getElementById('tree');
      const frame = () => new Promise((ok) => requestAnimationFrame(() => setTimeout(ok, 0)));
      const docs = () => tree.querySelector('.node[data-dir="docs"]');
      if (docs().getAttribute('aria-expanded') === 'true') { docs().click(); await frame(); }
      const readme = tree.querySelector('.node[data-path="README.md"]');
      const stop = [...tree.querySelectorAll('.node')].find((n) => n.tabIndex === 0);
      docs().click();
      await frame();
      const open = { same: tree.querySelector('.node[data-path="README.md"]') === readme, items: [...tree.querySelectorAll('.node[data-path^="docs/"]')].map((n) => n.dataset.path),
        stops: [...tree.querySelectorAll('.node, .acts button, .ext')].filter((n) => n.tabIndex === 0).length, expanded: docs().getAttribute('aria-expanded') };
      docs().click();
      await frame();
      return { open, closed: { same: readme.isConnected, items: tree.querySelectorAll('.node[data-path^="docs/"]').length, stop: stop === readme || stop === docs() ? stop.tabIndex : 'elsewhere', expanded: docs().getAttribute('aria-expanded') } };
    })()`);
    assert(r.open.same && r.closed.same, `the other items were drawn anew: ${JSON.stringify(r)}`);
    assert(r.open.expanded === 'true' && r.open.items.includes('docs/guide.md') && r.closed.expanded === 'false' && r.closed.items === 0, `opened and closed: ${JSON.stringify(r)}`);
    assert(r.open.stops >= 1 && r.open.stops <= 3 && r.closed.stop !== -1, `the Tab stops: ${JSON.stringify(r)}`);
  }, ['repository']);

  await check('settings: at 1280 px the source\u2019s header has room for a long name; each panel\u2019s settings in its gear\u2019s menu, by keyboard and by mouse, kept', async () => {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    try {
      await waitFor('1280 px, both panels', `innerWidth === 1280 && !!document.querySelector('.previewpane .panehead').offsetParent && !!document.getElementById('docPath').offsetParent`);
      // a resize closes any open menu (ui.js): the emulated one may arrive late, so wait until resizes stop
      await evaluate(`new Promise((done) => { let t; const quiet = () => { clearTimeout(t); t = setTimeout(() => { removeEventListener('resize', quiet); done(); }, 300); }; addEventListener('resize', quiet); quiet(); })`);
      // a long name, in full beside on GitHub, share, history, find and the gear; nothing sticks out
      const head = await evaluate(`(() => {
        const p = document.getElementById('docPath');
        const was = p.textContent;
        p.textContent = '\u200edocs/guides/getting-started.md';
        const r = { name: p.getBoundingClientRect().width, needs: p.scrollWidth };
        p.textContent = was;
        const shown = (id) => !!document.getElementById(id).offsetParent;
        const over = (sel) => { const h = document.querySelector(sel); return h.scrollWidth - h.clientWidth; };
        return { ...r, over: over('.editorpane .panehead'), overR: over('.previewpane .panehead'),
          shown: ['viewOnGh', 'share', 'historyBtn', 'findOpen', 'srcSettings', 'renderer', 'viewSettings'].filter(shown).length,
          boxes: ['highlight', 'substitute', 'lineNumbers', 'vim', 'syncScroll', 'srcMore'].filter((id) => shown(id) || document.getElementById(id).closest('label')?.offsetParent).join() };
      })()`);
      log(`    the document's name at 1280 px: ${Math.round(head.name)} px of the ${head.needs} it needs`);
      assert(head.name >= head.needs - 1, `a long name cut short at 1280 px: ${JSON.stringify(head)}`);
      assert(head.over <= 0 && head.overR <= 0, `a header overflows at 1280 px: ${JSON.stringify(head)}`);
      assert(head.shown === 7 && !head.boxes, `the headers at 1280 px: ${JSON.stringify(head)}`);
      const menu = () => evaluate(`(() => {
        const m = document.getElementById('menu');
        const name = (b) => b.getAttribute('aria-label') || b.textContent;
        return { open: !m.hidden, focus: document.activeElement.closest('#menu') ? name(document.activeElement) : document.activeElement.id,
          expanded: document.getElementById('srcSettings').getAttribute('aria-expanded'),
          hints: [...m.querySelectorAll('button')].filter((b) => document.getElementById(b.getAttribute('aria-describedby'))?.textContent).length,
          items: [...m.querySelectorAll('button')].map((b) => b.getAttribute('role') + ':' + name(b) + '=' + b.getAttribute('aria-checked')) };
      })()`);
      const prefs = () => evaluate(`JSON.parse(localStorage.getItem('meditor:prefs'))`);
      // by keyboard: Enter on the gear opens it on its first item, each setting ticked as it is
      await evaluate(`document.getElementById('srcSettings').focus()`);
      await key('Enter');
      let m = await menu();
      assert(m.open && m.expanded === 'true' && m.focus === 'colours', `the source's settings, opened by Enter: ${JSON.stringify(m)}`);
      assert(m.items.join() === `menuitemcheckbox:colours=true,menuitemcheckbox:autocorrect=true,menuitemcheckbox:line numbers=true,menuitemcheckbox:change marks=true,menuitemcheckbox:vim keys=false,${TYPO_ITEMS}`, `its items: ${m.items.join()}`);
      assert(m.hints === 6, `each setting with its hint: ${m.hints}`);
      await key('End');
      m = await menu();
      assert(m.focus === 'line width: 72 characters', `End: ${m.focus}`);
      await key('Home');
      await key('ArrowDown');
      await key('ArrowDown');
      m = await menu();
      assert(m.focus === 'line numbers', `Home, ArrowDown, ArrowDown: ${m.focus}`);
      // line numbers off: the gutter goes, the pref is kept, the menu stays open, unticked
      await key('Enter');
      const off = await evaluate(`(() => ({ gutter: getComputedStyle(document.querySelector('#srcWrap .lngutter')).display, box: document.getElementById('lineNumbers').checked }))()`);
      assert(off.gutter === 'none' && !off.box && (await prefs()).lineNumbers === false, `line numbers off from the gear's menu: ${JSON.stringify(off)}`);
      m = await menu();
      assert(m.open && m.items[2] === 'menuitemcheckbox:line numbers=false', `after it, the menu: ${JSON.stringify(m)}`);
      await key('Enter');
      assert((await prefs()).lineNumbers === true && await evaluate(`document.getElementById('lineNumbers').checked`), 'line numbers not back on');
      await key('Escape');
      m = await menu();
      assert(!m.open && m.expanded === 'false' && m.focus === 'srcSettings', `Esc: ${JSON.stringify(m)}`);
      // by mouse: autocorrect off and on, a click outside closes it
      const clickOn = async (sel, label) => {
        const b = await evaluate(`(() => { const e = ${label ? `[...document.querySelectorAll('${sel}')].find((x) => x.getAttribute('aria-label') === '${label}')` : `document.querySelector('${sel}')`}.getBoundingClientRect(); return { x: e.left + e.width / 2, y: e.top + e.height / 2 }; })()`);
        for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', { type, x: b.x, y: b.y, button: 'left', clickCount: 1 });
      };
      await clickOn('#srcSettings');
      await waitFor('the gear\u2019s menu, by a click', `!document.getElementById('menu').hidden`);
      await clickOn('#menu button', 'autocorrect');
      await waitFor('autocorrect off from the menu', `!document.getElementById('substitute').checked && JSON.parse(localStorage.getItem('meditor:prefs')).substitute === false`);
      await clickOn('#menu button', 'autocorrect');
      await waitFor('autocorrect on again', `document.getElementById('substitute').checked && JSON.parse(localStorage.getItem('meditor:prefs')).substitute === true`);
      await clickOn('.previewscroll');
      await waitFor('the menu closed by a click outside', `document.getElementById('menu').hidden`);
      // the rendered panel's: sync scroll (step overlays only for a deck)
      await clickOn('#viewSettings');
      await waitFor('the rendered panel\u2019s settings', `!document.getElementById('menu').hidden`);
      m = await menu();
      assert(m.items.join() === 'menuitemcheckbox:sync scroll=true', `the rendered panel's settings: ${m.items.join()}`);
      await clickOn('#menu button', 'sync scroll');
      await waitFor('sync scroll off', `!document.getElementById('syncScroll').checked && JSON.parse(localStorage.getItem('meditor:prefs')).sync === false`);
      await clickOn('#menu button', 'sync scroll');
      await waitFor('sync scroll on again', `document.getElementById('syncScroll').checked && JSON.parse(localStorage.getItem('meditor:prefs')).sync === true`);
      await key('Escape');
      assert(await evaluate(`document.getElementById('menu').hidden`), 'Esc left the menu open');
    } finally {
      // the settings as they were, whatever failed: the later checks count on them
      await evaluate(`(() => {
        for (const [id, on] of [['highlight', true], ['substitute', true], ['lineNumbers', true], ['vim', false], ['syncScroll', true]]) {
          const b = document.getElementById(id);
          if (b.checked !== on) b.click();
        }
        if (!document.getElementById('menu').hidden) document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      })()`).catch(() => {});
      await cdp.send('Emulation.clearDeviceMetricsOverride');
    }
  }, ['repository']);

  await check('command palette: > in go to… lists commands with their keys and runs them; Ctrl+/ and ? list the shortcuts', async () => {
    const quick = () => evaluate(`(() => {
      const d = document.getElementById('quickDlg');
      return { open: d.open, value: document.getElementById('quickInput').value,
        label: document.getElementById('quickList').getAttribute('aria-label'),
        items: [...document.querySelectorAll('#quickList li')].map((li) => li.querySelector('.nm')?.textContent + '|' + [...li.querySelectorAll('kbd')].map((k) => k.textContent).join(' ') + '|' + (li.querySelector('.tag')?.textContent ?? '')),
        chosen: document.querySelector('#quickList li[aria-selected="true"] .nm')?.textContent };
    })()`);
    const prefs = () => evaluate(`JSON.parse(localStorage.getItem('meditor:prefs'))`);
    try {
      await evaluate(`document.getElementById('src').focus()`);
      await key('p', { ctrl: true });
      await waitFor('go to…', `document.getElementById('quickDlg').open && document.activeElement === document.getElementById('quickInput')`);
      await cdp.send('Input.insertText', { text: '>' });
      let q = await quick();
      assert(q.label === 'commands' && q.items.length > 30, `> lists the commands: ${JSON.stringify(q)}`);
      assert(q.items.some((i) => i === 'bold|Ctrl+B|') && q.items.some((i) => i === 'line numbers||on'), `with their keys and state: ${q.items.slice(0, 50).join('; ')}`);
      assert(await evaluate(`document.querySelector('[data-quick="command"]').getAttribute('aria-pressed')`) === 'true', 'the commands button not pressed');
      // a setting, by name: off, kept, the dialog closed and the focus back in the text
      await cdp.send('Input.insertText', { text: 'line num' });
      q = await quick();
      assert(q.chosen === 'line numbers', `"line num" chooses ${q.chosen}`);
      await key('Enter');
      await waitFor('line numbers off from the palette', `!document.getElementById('quickDlg').open && !document.getElementById('lineNumbers').checked && document.activeElement === document.getElementById('src')`);
      assert((await prefs()).lineNumbers === false, 'line numbers off, not kept');
      // the button switches to the commands, keeping what was typed; a view
      await key('p', { ctrl: true });
      await waitFor('go to… again', `document.getElementById('quickDlg').open`);
      await cdp.send('Input.insertText', { text: 'source only' });
      await evaluate(`document.querySelector('[data-quick="command"]').click()`);
      q = await quick();
      assert(q.value === '>source only' && q.chosen === 'show the source only', `the commands button: ${JSON.stringify({ value: q.value, chosen: q.chosen })}`);
      await key('Enter');
      await waitFor('the source alone', `document.getElementById('workspace').dataset.view === 'edit' && !document.getElementById('quickDlg').open`);
      // both panels again, and line numbers back on
      await key('p', { ctrl: true });
      await waitFor('go to… once more', `document.getElementById('quickDlg').open`);
      await cdp.send('Input.insertText', { text: '>both' });
      await key('Enter');
      await waitFor('both panels', `document.getElementById('workspace').dataset.view === 'split'`);
      await key('p', { ctrl: true });
      await waitFor('go to…, for line numbers back', `document.getElementById('quickDlg').open`);
      await cdp.send('Input.insertText', { text: '>line numbers' });
      await key('Enter');
      await waitFor('line numbers on again', `document.getElementById('lineNumbers').checked && JSON.parse(localStorage.getItem('meditor:prefs')).lineNumbers === true`);

      // Ctrl+/ in the text: the shortcut list, only what has keys
      await evaluate(`document.getElementById('src').focus()`);
      const before = await evaluate(`document.getElementById('src').value`);
      await key('/', { ctrl: true });
      await waitFor('the shortcut list by Ctrl+/', `document.getElementById('quickDlg').open && document.getElementById('quickInput').value === '?'`);
      q = await quick();
      assert(q.label === 'keyboard shortcuts' && q.items.every((i) => i.split('|')[1]), `only shortcuts: ${q.items.join('; ')}`);
      assert(q.items.includes('bold|Ctrl+B|') && q.items.includes('paste as plain text|Ctrl+Shift+V|') && q.items.includes('redo|Ctrl+Shift+Z Ctrl+Y|'), `the shortcuts: ${q.items.join('; ')}`);
      await cdp.send('Input.insertText', { text: 'ctrl+k' });
      q = await quick();
      assert(q.chosen === 'link', `?ctrl+k chooses ${q.chosen}`);
      await key('Escape');
      await waitFor('closed', `!document.getElementById('quickDlg').open`);
      assert(await evaluate(`document.getElementById('src').value`) === before, 'Ctrl+/ changed the text');
      // ? in the text types a ?; in the rendered panel, it lists the shortcuts
      await evaluate(`(() => { const t = document.getElementById('src'); t.focus(); t.setSelectionRange(t.value.length, t.value.length); })()`);
      await key('?', { shift: true });
      await waitFor('? typed into the text', `document.getElementById('src').value.endsWith('?')`);
      assert(!await evaluate(`document.getElementById('quickDlg').open`), '? in the text opened the shortcut list');
      await evaluate(`(() => { const t = document.getElementById('src'); t.setSelectionRange(t.value.length - 1, t.value.length); document.execCommand('delete'); })()`);
      // (focused, and still so when the key comes: on CI the ? once went into the text instead,
      // and that file's stray edit failed the next check too)
      await waitFor('the rendered panel focused', `(() => { const p = document.getElementById('previewScroll'); p.tabIndex = p.tabIndex; if (document.activeElement !== p) p.focus(); return document.activeElement === p; })()`);
      await key('?', { shift: true });
      await waitFor('the shortcut list by ? in the rendered panel', `document.getElementById('quickDlg').open && document.getElementById('quickInput').value === '?'`);
      await key('Escape');
    } finally {
      await evaluate(`(() => {
        if (document.getElementById('quickDlg').open) document.getElementById('quickDlg').close();
        // (a ? typed where it should have opened the list: not left as an edit to the file)
        const t = document.getElementById('src');
        if (t.value.endsWith('?')) { t.focus(); t.setSelectionRange(t.value.length - 1, t.value.length); document.execCommand('delete'); }
        if (!document.getElementById('lineNumbers').checked) document.getElementById('lineNumbers').click();
        document.querySelector('button[data-view="split"]').click();
      })()`).catch(() => {});
    }
  }, ['repository']);

  // 5a' --------------------------------------------------------------
  await check('tabs: two files edited, each keeps its caret and undo; restored after a reload; closing keeps a draft', async () => {
    const src = `document.getElementById('src')`;
    const front = `document.querySelector('#tabList .tab.front .nm')?.textContent`;
    const tabOf = (name) => `[...document.querySelectorAll('#tabList .tab')].find((t) => t.querySelector('.nm').textContent === ${JSON.stringify(name)})`;
    await navigate(`${origin}/?tabs#repo=${OWNER}/${REPO}&ref=main&path=README.md`);
    await waitFor('README.md, with guide.md in a tab', `${src}.value.startsWith('# Notes') && ${tabOf('guide.md')} && ${front} === 'README.md'`);
    // (guide.md, restored with the tabs, is read as it is first shown)
    await evaluate(`${tabOf('guide.md')}.querySelector('.tabname').click()`);
    await waitFor('guide.md in front', `${src}.value.startsWith('# Guide') && ${front} === 'guide.md'`);
    await evaluate(`${tabOf('README.md')}.querySelector('.tabname').click()`);
    await waitFor('README.md in front', `${src}.value.startsWith('# Notes') && ${front} === 'README.md'`);
    await evaluate(`(() => { const t = ${src}; t.focus(); t.setSelectionRange(9, 9); })()`);
    await cdp.send('Input.insertText', { text: 'One ' });
    await cdp.send('Input.insertText', { text: 'two' });
    // to guide.md by its tab: not read again from GitHub
    const before = api.calls.length;
    await evaluate(`${tabOf('guide.md')}.querySelector('.tabname').click()`);
    await waitFor('guide.md in front', `${src}.value.startsWith('# Guide') && location.hash.includes('path=docs/guide.md') && document.activeElement === ${src}`);
    await typeInEditor('Guide edit.');
    assert(!api.calls.slice(before).some((c) => c.path.includes('/contents/')), 'a file was read again');
    // back with Ctrl+PageUp: the caret where it was; undo is README.md's own, a word at a time
    await key('PageUp', { ctrl: true });
    await waitFor('README.md in front', `${src}.value.startsWith('# Notes') && ${front} === 'README.md'`);
    const caret = await evaluate(`[${src}.selectionStart, document.activeElement === ${src}]`);
    assert(caret[0] === 9 + 'One two'.length && caret[1], `the caret is at ${caret}`);
    await key('z', { ctrl: true });
    assert((await evaluate(`${src}.value`)).startsWith('# Notes\n\nOne Kept'), `one undo left ${JSON.stringify(await evaluate(`${src}.value.slice(0, 20)`))}`);
    await key('z', { ctrl: true });
    assert((await evaluate(`${src}.value`)).startsWith('# Notes\n\nKept'), 'two undos did not take the typing away');
    await key('z', { ctrl: true, shift: true });
    assert((await evaluate(`${src}.value`)).startsWith('# Notes\n\nOne Kept'), 'redo did not bring it back');
    // guide.md kept its edit, and undoes only its own
    await key('PageDown', { ctrl: true });
    await waitFor('guide.md in front', `${src}.value.startsWith('# Guide') && ${src}.value.endsWith('Guide edit.')`);
    await key('z', { ctrl: true });
    assert(!(await evaluate(`${src}.value`)).includes('Guide edit.'), 'guide.md’s undo did not take its edit');
    await typeInEditor('Guide again.');
    await waitFor('both drafts stored', `(localStorage.getItem(${JSON.stringify(draftKey('README.md'))}) || '').includes('One Kept') && (localStorage.getItem(${JSON.stringify(draftKey('docs/guide.md'))}) || '').includes('Guide again.')`);
    await waitFor('both marked', `${tabOf('README.md')}.classList.contains('changed') && ${tabOf('guide.md')}.classList.contains('changed')`);
    // a reload: the same tabs, guide.md in front; README.md not read until it is shown
    const tabs = await evaluate(`[...document.querySelectorAll('#tabList .tab .nm')].map((n) => n.textContent).join(' ')`);
    await navigate(`${origin}/?tabs`);
    await waitFor('guide.md in front again', `${front} === 'guide.md' && ${src}.value.endsWith('Guide again.') && location.hash.includes('path=docs/guide.md')`);
    assert(await evaluate(`[...document.querySelectorAll('#tabList .tab .nm')].map((n) => n.textContent).join(' ')`) === tabs, 'other tabs after the reload');
    await waitFor('README.md marked, its draft there', `${tabOf('README.md')}.classList.contains('changed')`);
    // a middle click closes README.md; its draft stays
    await evaluate(`${tabOf('README.md')}.querySelector('.tabname').dispatchEvent(new MouseEvent('auxclick', { button: 1, bubbles: true }))`);
    await waitFor('README.md’s tab gone', `!${tabOf('README.md')} && ${front} === 'guide.md'`);
    assert(await evaluate(`(localStorage.getItem(${JSON.stringify(draftKey('README.md'))}) || '').includes('One Kept')`), 'README.md’s draft went with its tab');
    // × on the tab in front: the one before it comes to the front, the draft stays
    await evaluate(`document.querySelector('#tabList .tab.front .tabx').click()`);
    await waitFor('guide.md’s tab gone', `!${tabOf('guide.md')} && !location.hash.includes('guide.md')`);
    assert(await evaluate(`(localStorage.getItem(${JSON.stringify(draftKey('docs/guide.md'))}) || '').includes('Guide again.')`), 'guide.md’s draft went with its tab');
    // opened again (from the file list): with its draft, in a tab
    await navigate(`${origin}/?tabs#repo=${OWNER}/${REPO}&ref=main&path=README.md`);
    await waitFor('README.md with its draft', `${src}.value.includes('One Kept') && ${front} === 'README.md' && !document.getElementById('banner').hidden`);
  }, ['commit']);

  await check('tabs: one restored of a repository GitHub does not show (private, the sign-in expired) is kept, not closed as gone (#123)', async () => {
    const tabOf = (name) => `[...document.querySelectorAll('#tabList .tab')].find((t) => t.querySelector('.nm').textContent === ${JSON.stringify(name)})`;
    const hidden = { owner: OWNER, name: 'secret', ref: 'main', path: 'plan.md' };
    await navigate(`${origin}/?hidden`);
    // the tabs as a window left them, that one in front (put back after the page's own pagehide)
    await evaluate(`(() => {
      const v = JSON.parse(localStorage.getItem('meditor:tabs') || '{"tabs":[]}');
      const s = JSON.stringify({ tabs: [${JSON.stringify(hidden)}].map((loc) => ({ loc })).concat(v.tabs), active: 0 });
      const put = () => { localStorage.setItem('meditor:tabs', s); sessionStorage.setItem('meditor:tabs', s); };
      put();
      addEventListener('pagehide', put);
    })()`);
    await navigate(`${origin}/?hidden-again`);
    await waitFor('the failure said, as an alert (#130)', `document.getElementById('toast').textContent.includes('could not be opened') && document.getElementById('toast').getAttribute('role') === 'alert'`);
    const said = await evaluate(`document.getElementById('toast').textContent`);
    assert(!said.includes('no longer on GitHub') && /secret/.test(said), `the toast says: ${said}`);
    assert(await evaluate(`!!${tabOf('plan.md')}`), 'its tab was closed');
    for (let i = api.unmocked.length - 1; i >= 0; i--) if (api.unmocked[i].includes(`/repos/${OWNER}/secret`)) api.unmocked.splice(i, 1);
    expectProblems(/status of 404 .*\/repos\/[^/]+\/secret\)/);
    // closed by hand, as anyone would who knows it is gone
    await evaluate(`${tabOf('plan.md')}.querySelector('.tabx').click()`);
    await waitFor('its tab closed', `!${tabOf('plan.md')}`);
  }, ['tabs']);

  await check('app shell (#129): a restored tab of a file deleted on GitHub is closed; a link to an address opens it once; Ctrl+O on a Russian layout', async () => {
    const tabOf = (name) => `[...document.querySelectorAll('#tabList .tab')].find((t) => t.querySelector('.nm').textContent === ${JSON.stringify(name)})`;
    const gone = { owner: OWNER, name: REPO, ref: 'main', path: 'docs/gone.md' };
    await navigate(`${origin}/?gone`);
    await evaluate(`(() => {
      const v = JSON.parse(localStorage.getItem('meditor:tabs') || '{"tabs":[]}');
      const s = JSON.stringify({ tabs: [${JSON.stringify(gone)}].map((loc) => ({ loc })).concat(v.tabs), active: 0 });
      const put = () => { localStorage.setItem('meditor:tabs', s); sessionStorage.setItem('meditor:tabs', s); };
      put();
      addEventListener('pagehide', put);
    })()`);
    await navigate(`${origin}/?gone-again`);
    // (GitHub's 404 for the file reads as a new file: not for a tab restored, without a draft)
    await waitFor('its tab closed, with a word', `window.smokeToasts.some((t) => t.includes('no longer on GitHub')) && !${tabOf('gone.md')}`)
      .catch(async (e) => { throw new Error(`${e.message}; toasts: ${await evaluate('JSON.stringify(window.smokeToasts)')}; tabs: ${await evaluate(`JSON.stringify([...document.querySelectorAll('#tabList .tab .nm')].map((n) => n.textContent))`)}`); });
    assert(await evaluate(`!document.getElementById('status').textContent.includes('is new')`), 'it was opened as a new file');
    for (let i = api.unmocked.length - 1; i >= 0; i--) if (api.unmocked[i].includes('/contents/docs/gone.md')) api.unmocked.splice(i, 1);
    expectProblems(/status of 404 .*\/contents\/docs\/gone\.md/);
    await settle();
    // the scratchpad in front instead (named after its file, if it has one): nothing open, a
    // link to a repository that is not there is asked for once, not twice (popstate and
    // hashchange both come for it)
    await waitFor('the scratchpad', `!location.hash.slice(1) && document.querySelector('#tabList .tab.front') && document.getElementById('viewOnGh').hidden`);
    await settle();
    const before = api.calls.length;
    await evaluate(`location.hash = '#repo=${OWNER}/nowhere'`);
    await waitFor('the failure said', `/not found/i.test(document.getElementById('status').textContent)`);
    await settle();
    const asked = api.calls.slice(before).filter((c) => c.path === `/repos/${OWNER}/nowhere`).length;
    assert(asked === 1, `the repository was asked for ${asked} times`);
    for (let i = api.unmocked.length - 1; i >= 0; i--) if (api.unmocked[i].includes(`/repos/${OWNER}/nowhere`)) api.unmocked.splice(i, 1);
    expectProblems(/status of 404 .*\/repos\/[^/]+\/nowhere/);
    // Ctrl+O where the key types 'щ'
    await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'щ', code: 'KeyO', ctrlKey: true, bubbles: true, cancelable: true }))`);
    await waitFor('the repository dialog', `document.getElementById('repoDlg').open`);
    await evaluate(`document.getElementById('repoDlg').close(); location.hash = ''`);
    await settle();
  }, ['tabs']);

  // 5b ---------------------------------------------------------------

  await check('kept (#132): a file read before shows at once on the next start, before GitHub answers, and is then checked (304s, not read again); changed on GitHub, it follows, a draft typed meanwhile offered to merge; not committed unchecked; a private repository’s forgotten on signing out', async () => {
    const at = `${origin}/?kept#repo=${OWNER}/${REPO}&ref=main&path=docs/guide.md`;
    const guide = FILES['docs/guide.md'];
    const shows = (text) => `document.getElementById('docPath').textContent.includes('docs/guide.md') && document.getElementById('src').value === ${JSON.stringify(text)}`;
    const unverified = () => evaluate(`import('/src/ui/document.js').then((m) => !!m.active.unverified)`);
    // what the page keeps (src/ui/repocache.js): the records' {key, private, user}
    const kept = () => evaluate(`new Promise((ok) => {
      const r = indexedDB.open('meditor-cache');
      r.onupgradeneeded = () => r.transaction.abort(); // (the page makes it, not this)
      r.onerror = () => ok(null);
      r.onsuccess = () => {
        const db = r.result;
        const q = db.transaction('seen').objectStore('seen').getAll();
        q.onsuccess = () => { db.close(); ok(q.result.map((x) => ({ key: x.key, private: x.private, user: x.user }))); };
        q.onerror = () => { db.close(); ok(null); };
      };
    })`);
    const keptAll = async (keys) => { const k = await kept(); return !!k && keys.every((key) => k.some((x) => x.key === key)); };
    const treeKey = `tree:${OWNER}/${REPO}@main`;
    // (the reads held: the page starts with GitHub not answering, not even who is signed in)
    // (pass(path): those let through)
    let held = [];
    let pass = () => false;
    const hold = () => {
      held = [];
      pass = () => false;
      api.holdReads = (path) => (pass(path) ? Promise.resolve() : new Promise((ok) => held.push({ path, ok })));
    };
    const letThrough = (p) => {
      pass = p;
      for (const h of held.filter((x) => p(x.path))) h.ok();
      held = held.filter((x) => !p(x.path));
    };
    const release = () => {
      letThrough(() => true);
      api.holdReads = null;
    };
    const callsSince = (n) => api.calls.slice(n).map((c) => `${c.method} ${c.path.replace(`/repos/${OWNER}/${REPO}`, '')} ${c.status}`);
    try {
      await evaluate(`localStorage.removeItem(${JSON.stringify(draftKey('docs/guide.md'))})`);
      await navigate(at);
      await waitFor('docs/guide.md', shows(guide.text));
      await settle();
      for (let i = 0; i < 40 && !await keptAll([treeKey, `blob:${guide.sha}`]); i++) await sleep(50);
      assert(await keptAll([treeKey, `blob:${guide.sha}`]), `not kept: ${JSON.stringify(await kept())}`);

      // the next start: shown before GitHub answers anything, then checked
      hold();
      let n = api.calls.length;
      const t0 = Date.now();
      await navigate(at);
      await waitFor('docs/guide.md, as kept, before GitHub answers', shows(guide.text));
      const ms = await evaluate(`Math.round(performance.now())`);
      log(`    shown as kept ${ms} ms after the page began loading (${Date.now() - t0} ms here), no API request answered`);
      assert(api.calls.length === n && await unverified(), `GitHub answered first (${callsSince(n).join(', ')}), or it was not shown as kept`);
      assert(await evaluate(`document.getElementById('tree').textContent.includes('guide.md') && document.querySelector('#preview h1')?.textContent.includes('Guide') !== false`), 'the file list is not shown');
      // not committed on until it is checked (GitHub has said who is signed in, not yet what the file is)
      letThrough((path) => path === '/user');
      await waitFor('the account', `document.getElementById('account').textContent.includes('smoke-user')`);
      await evaluate(`import('/src/ui/commit.js').then((m) => m.openCommitDialog())`);
      assert(await evaluate(`!document.getElementById('commitDlg').open && window.smokeToasts.some((t) => t.includes('still being checked'))`), 'the commit dialog opened on what was kept, unchecked');
      assert(await unverified(), 'checked before the file list was read');
      release();
      await waitFor('it checked', `import('/src/ui/document.js').then((m) => !m.active.unverified)`);
      await settle();
      let calls = callsSince(n);
      assert(calls.includes('GET  304') && calls.includes('GET /git/trees/main?recursive=1 304'), `the repository and its file list were not asked for with their ETags: ${calls.join(', ')}`);
      assert(!calls.some((c) => c.includes('/contents/docs/guide.md')), `the file was read again: ${calls.join(', ')}`);
      assert(await evaluate(shows(guide.text)), 'the text changed');

      // changed on GitHub since: shown as kept, then as it is now
      FILES['docs/guide.md'] = { sha: sha('b3'), text: `${guide.text}\nChanged on GitHub.\n` };
      hold();
      n = api.calls.length;
      await navigate(at);
      await waitFor('docs/guide.md as kept', shows(guide.text));
      release();
      await waitFor('its latest version', shows(FILES['docs/guide.md'].text));
      await waitFor('a word of it', `window.smokeToasts.some((t) => t.includes('has changed on GitHub since'))`);
      await settle();
      calls = callsSince(n);
      assert(calls.includes('GET /git/trees/main?recursive=1 200') && calls.includes('GET /contents/docs/guide.md?ref=main 200'), `not read anew: ${calls.join(', ')}`);
      for (let i = 0; i < 40 && !await keptAll([`blob:${sha('b3')}`]); i++) await sleep(50);

      // typed over before the check: a draft of the version shown, offered to merge with GitHub's
      const shown = FILES['docs/guide.md'].text;
      FILES['docs/guide.md'] = { sha: sha('b4'), text: `${shown}Again.\n` };
      hold();
      await navigate(at);
      await waitFor('docs/guide.md as kept', shows(shown));
      await typeInEditor('Typed before the check.\n');
      release();
      await waitFor('the draft offered against GitHub’s version', `!document.getElementById('banner').hidden && document.getElementById('banner').textContent.includes('changed on GitHub since')
        && [...document.querySelectorAll('#banner button')].some((b) => b.textContent.startsWith('merge'))`);
      const d = JSON.parse(await evaluate(`localStorage.getItem(${JSON.stringify(draftKey('docs/guide.md'))})`));
      assert(d?.text.includes('Typed before the check.') && d.sha === sha('b3'), `the draft: ${JSON.stringify(d)?.slice(0, 200)}`);
      await settle();
    } finally {
      release();
      FILES['docs/guide.md'] = guide;
      await evaluate(`localStorage.removeItem(${JSON.stringify(draftKey('docs/guide.md'))})`).catch(() => {});
    }

    // a private repository's: kept with the account; forgotten on signing out
    api.private = true;
    try {
      await navigate(at);
      await waitFor('docs/guide.md', shows(guide.text));
      await settle();
      const mine = async () => (await kept() || []).filter((x) => x.private && x.user === 'smoke-user').length;
      for (let i = 0; i < 40 && await mine() < 2; i++) await sleep(50);
      assert(await mine() >= 2, `not kept as private: ${JSON.stringify(await kept())}`);
      await evaluate(`import('/src/ui/account.js').then((m) => m.signOut())`);
      let left = [];
      for (let i = 0; i < 40; i++) {
        left = (await kept() || []).filter((x) => x.private);
        if (!left.length) break;
        await sleep(50);
      }
      assert(!left.length, `kept after signing out: ${JSON.stringify(left)}`);
    } finally {
      api.private = false;
      await evaluate(`localStorage.setItem('meditor:auth', JSON.stringify({ kind: 'pat', token: 'smoke-fake-token', id: 'smoke' }))`);
      await navigate(`${origin}/`);
      await settle();
    }
  }, ['repository']);

  await check('long document: rendered by the worker, links resolved; typing patches the page and keeps the keystroke cheap', async () => {
    await navigate(`${origin}/?long#repo=${OWNER}/${REPO}&ref=main&path=docs/long.md`);
    await waitFor('docs/long.md to render', `(() => {
      const p = document.getElementById('preview');
      return p.dataset.rendered === document.getElementById('src').value && p.dataset.rendered.length > 100000;
    })()`, 20_000);
    let r = await evaluate(`(() => {
      const p = document.getElementById('preview');
      return { by: p.dataset.renderedBy, blocks: p.querySelectorAll(':scope > [data-line]').length,
        link: [...p.querySelectorAll('a')].find((a) => a.textContent === 'the guide')?.getAttribute('href'),
        srcset: p.querySelector('picture source')?.getAttribute('srcset') };
    })()`);
    assert(r.by === 'worker', `rendered by ${r.by}, not the worker`);
    // (many: how many depends on the README it repeats, whose paragraphs and lists grow)
    assert(r.blocks > 200, `${r.blocks} blocks`);
    // relative links are resolved on the page, once the worker's HTML is back
    assert(r.link === `#repo=${OWNER}/${REPO}&ref=main&path=docs/guide.md`, `the guide's link is ${r.link}`);
    // and so is a <picture>'s srcset (#106)
    const raw = `https://raw.githubusercontent.com/${OWNER}/${REPO}/main`;
    assert(r.srcset === `${raw}/docs/logo-dark.png 2x, ${raw}/logo.png 1x`, `the <picture>'s srcset is ${r.srcset}`);

    // type in the middle: the blocks far from the caret stay the same elements (the page is
    // patched, not replaced), the one typed in follows, and the lines below move with an Enter
    await evaluate(`(() => {
      const t = document.getElementById('src');
      const p = document.getElementById('preview');
      let at = t.value.indexOf('\\n\\n', t.value.length >> 1);
      // (the end of a paragraph, not of a heading: ' worker' would change its anchor, and
      // with it the numbers of the same headings' anchors below, wherever the README's
      // length puts the middle)
      while (t.value[t.value.lastIndexOf('\\n', at - 1) + 1] === '#') at = t.value.indexOf('\\n\\n', at + 2);
      t.focus();
      t.setSelectionRange(at, at);
      const blocks = [...p.querySelectorAll(':scope > [data-line]')];
      const below = blocks.find((b) => +b.dataset.line > t.value.slice(0, at).split('\\n').length + 5);
      window.smokeLong = { first: blocks[0], last: blocks[blocks.length - 1], below, line: +below.dataset.line, handler: [] };
      let t0;
      addEventListener('input', () => { t0 = performance.now(); }, true);
      addEventListener('input', () => { window.smokeLong.handler.push(performance.now() - t0); });
    })()`);
    for (const ch of ' worker') await cdp.send('Input.insertText', { text: ch });
    await cdp.send('Input.insertText', { text: '\n\nSmokeword.' });
    await waitFor('the preview to follow', `document.getElementById('preview').dataset.rendered === document.getElementById('src').value
      && document.getElementById('preview').textContent.includes('Smokeword.')`);
    r = await evaluate(`(async () => {
      const p = document.getElementById('preview');
      const s = window.smokeLong;
      // the same text rendered here, on the page's thread, for comparison
      const { renderJob } = await import('/src/renderjob.js');
      const text = document.getElementById('src').value;
      let render = Infinity;
      for (let i = 0; i < 3; i++) { const t0 = performance.now(); renderJob({ kind: 'local', text }); render = Math.min(render, performance.now() - t0); }
      const h = [...s.handler].sort((a, b) => a - b);
      return { by: p.dataset.renderedBy, kept: [s.first, s.last, s.below].every((b) => b.isConnected),
        moved: +s.below.dataset.line - s.line, handler: h[h.length >> 1], keys: h.length, render };
    })()`);
    assert(r.by === 'worker', `rendered by ${r.by}, not the worker`);
    assert(r.kept, 'blocks the typing did not touch were replaced');
    assert(r.moved === 2, `a block below moved by ${r.moved} lines, not 2`);
    assert(r.keys >= 8, `${r.keys} input events`);
    // (no clock limit: a keystroke's handler must just cost far less than rendering the page)
    assert(r.handler < r.render / 3, `a keystroke took ${r.handler.toFixed(1)} ms, rendering the page ${r.render.toFixed(1)} ms`);
    log(`    a keystroke: ${r.handler.toFixed(1)} ms on the page; rendering it there would take ${r.render.toFixed(1)} ms`);

    // the word count comes from the worker, with the page (#132): right once it is back, and
    // a long paste is not counted on the page as it happens (the count shown is the one before)
    const wordsRight = `(async () => {
      const { countWords } = await import('/src/edit.js');
      const n = countWords(document.getElementById('src').value);
      return document.getElementById('stats').textContent.includes(\` \${n.toLocaleString()} words\`) && n;
    })()`;
    const before = await waitFor('the word count', wordsRight);
    r = await evaluate(`(() => {
      const t = document.getElementById('src');
      let seen = null;
      const look = () => { seen = document.getElementById('stats').textContent; };
      addEventListener('input', look, { once: true });
      t.focus();
      t.setSelectionRange(t.value.length, t.value.length);
      document.execCommand('insertText', false, '\\n\\n' + 'pasted words '.repeat(100));
      return { seen, old: ' ' + (${before}).toLocaleString() + ' words' };
    })()`);
    assert(r.seen?.includes(r.old), `as the paste happened, the stats said ${r.seen}, not ${before} words`);
    const after = await waitFor('the word count after the paste', wordsRight);
    assert(after === before + 200, `${after} words after pasting 200 into ${before}`);

    // its draft (hundreds of kilobytes, read back parsed once: #132) is stored, and is the
    // text after a reload; not written again with nothing edited
    const longKey = JSON.stringify(draftKey('docs/long.md'));
    await waitFor('the long draft to be stored', `(() => {
      const d = JSON.parse(localStorage.getItem(${longKey}) || 'null');
      return d?.text === document.getElementById('src').value && d.text.length > 100000;
    })()`);
    const stored = await evaluate(`localStorage.getItem(${longKey})`);
    await navigate(`${origin}/?long#repo=${OWNER}/${REPO}&ref=main&path=docs/long.md`);
    await waitFor('the long draft restored', `document.getElementById('src').value === JSON.parse(localStorage.getItem(${longKey})).text
      && document.getElementById('src').value.includes('pasted words pasted words')`, 20_000);
    await sleep(600); // (a save with nothing edited, as the caret moves, writes nothing)
    assert(await evaluate(`localStorage.getItem(${longKey})`) === stored, 'the draft was written again with nothing edited');
    // (gone again, for what follows)
    await evaluate(`localStorage.removeItem(${longKey})`);

    // without a worker (a browser without module workers), the page renders it itself
    await navigate(`${origin}/?noworker#repo=${OWNER}/${REPO}&ref=main&path=docs/long.md`);
    await waitFor('docs/long.md to render on the page', `(() => {
      const p = document.getElementById('preview');
      return p.dataset.rendered === document.getElementById('src').value && p.dataset.rendered.length > 100000 && p.dataset.renderedBy === 'page';
    })()`, 20_000);
    await typeInEditor('\nTyped without a worker.\n');
    await waitFor('the preview to follow', `document.getElementById('preview').textContent.includes('Typed without a worker.')`);
    // (and counts its words itself, once typing pauses)
    await waitFor('the word count without a worker', wordsRight);
    await settle();
  }, ['repository']);

  // 5b' --------------------------------------------------------------
  await check('LaTeX: a .tex file rendered beside its source (numbered headings, maths, references, an image found in the repository, data-line); the view switch; its renderer loaded only then', async () => {
    // (added now, after the checks that walk the file list)
    FILES['docs/paper.tex'] = { sha: sha('e7'), text: PAPER };
    FILES['docs/plot.png'] = { sha: sha('e8'), text: 'not really a PNG' };
    await navigate(`${origin}/?latex#repo=${OWNER}/${REPO}&ref=main&path=README.md`);
    await waitFor('README.md rendered', `document.querySelector('#preview h1')?.textContent.includes('Notes')`);
    await settle();
    // Markdown alone loads nothing of LaTeX's
    const has = `({ js: performance.getEntriesByType('resource').some((e) => new URL(e.name).pathname === '/src/latex.js'),
      css: [...document.styleSheets].some((s) => s.href && new URL(s.href).pathname === '/src/latex.css') })`;
    let loadedNow = await evaluate(has);
    assert(!loadedNow.js && !loadedNow.css, `LaTeX's renderer loaded for Markdown: ${JSON.stringify(loadedNow)}`);
    await evaluate(`location.hash = '#repo=${OWNER}/${REPO}&ref=main&path=docs/paper.tex'`);
    const r = await waitFor('docs/paper.tex to render', `(() => {
      const p = document.getElementById('preview');
      const doc = p.querySelector('.ltx-doc');
      if (!doc || p.querySelectorAll('.ltx-h').length < 3 || !p.querySelector('img.ltx-img')) return null;
      return {
        h: [...p.querySelectorAll('.ltx-h')].map((x) => x.textContent),
        title: p.querySelector('.ltx-title')?.textContent,
        refs: [...p.querySelectorAll('a.ltx-ref')].map((a) => a.textContent + ' ' + a.getAttribute('href')),
        maths: p.querySelectorAll('.math math').length, eqno: p.querySelector('.ltx-eqno')?.textContent,
        img: p.querySelector('img.ltx-img').getAttribute('src'), caption: p.querySelector('.ltx-caption')?.textContent,
        lines: [...doc.children].map((c) => c.dataset.line ?? 'none'),
        renderer: document.getElementById('renderer').value, fixed: document.getElementById('renderer').disabled,
        codefile: document.body.classList.contains('codefile'), view: document.getElementById('workspace').dataset.view,
        off: [...document.querySelectorAll('button[data-view]')].filter((b) => b.disabled).length,
      };
    })()`);
    assert(JSON.stringify(r.h) === JSON.stringify(['1Intro', '1.1Detail', '2Method']), `the headings: ${JSON.stringify(r.h)}`);
    assert(r.title === 'A Paper', `the title: ${r.title}`);
    // \ref forward, \eqref back, as links to their targets
    assert(JSON.stringify(r.refs) === JSON.stringify(['2 #ltx-sec-method', '(1) #ltx-eq-1']), `the references: ${JSON.stringify(r.refs)}`);
    assert(r.maths === 2 && r.eqno === '(1)', `the maths: ${r.maths}, numbered ${r.eqno}`);
    // \includegraphics{plot}: the extension the repository has, next to the .tex file
    assert(r.img === `https://raw.githubusercontent.com/${OWNER}/${REPO}/main/docs/plot.png`, `the image: ${r.img}`);
    assert(r.caption === 'Figure 1: A plot.', `the caption: ${r.caption}`);
    // every top-level block names its source line, for scroll sync
    assert(r.lines.length > 5 && r.lines.every((l) => /^\d+$/.test(l)), `the blocks' lines: ${r.lines.join()}`);
    assert(r.lines[0] === '5' && r.lines.includes('6'), `the blocks' lines: ${r.lines.join()}`);
    // the view as for Markdown, the Markdown toolbar not, the renderer LaTeX's own
    assert(r.view === 'split' && r.off === 0, `the view ${r.view}, ${r.off} view buttons disabled`);
    assert(r.codefile && r.renderer === 'latex' && r.fixed, `toolbar hidden ${r.codefile}, renderer ${r.renderer} (fixed: ${r.fixed})`);
    loadedNow = await evaluate(has);
    assert(loadedNow.js && loadedNow.css, `LaTeX's renderer not loaded: ${JSON.stringify(loadedNow)}`);
    // (a document without a TikZ picture: not its renderer)
    assert(!await evaluate(`performance.getEntriesByType('resource').some((e) => new URL(e.name).pathname === '/src/tikz.js')`), 'tikz.js loaded for a document without a picture');
    for (const [v, want] of [['preview', 'preview'], ['edit', 'edit'], ['split', 'split']]) {
      await evaluate(`document.querySelector('button[data-view="${v}"]').click()`);
      await waitFor(`the view ${v}`, `document.getElementById('workspace').dataset.view === '${want}'`);
    }
    // a click on a reference scrolls the page, and leaves the document open
    await evaluate(`document.querySelector('#preview a.ltx-ref').click()`);
    await sleep(100);
    assert(await evaluate(`location.hash.includes('path=docs/paper.tex')`), 'a reference navigated away');
    // typed into, the page follows (its numbers too)
    await evaluate(`(() => { const t = document.getElementById('src'); t.focus(); const at = t.value.indexOf('\\\\end{document}'); t.setSelectionRange(at, at); })()`);
    await cdp.send('Input.insertText', { text: '\\section{Added}\nTyped here.\n' });
    await waitFor('the new section', `[...document.querySelectorAll('#preview .ltx-h')].map((x) => x.textContent).join() === '1Intro,1.1Detail,2Method,3Added'`);
    // its source coloured as LaTeX
    assert(await evaluate(`!!document.querySelector('#srcHlText .pl-k') && [...document.querySelectorAll('#srcHlText .pl-en')].some((e) => e.textContent === 'equation')`), 'the source is not coloured as LaTeX');
    await settle();
    await evaluate(`localStorage.removeItem(${JSON.stringify(draftKey('docs/paper.tex'))})`);
    // (the image comes from the fake: a pixel, see Fetch.requestPaused)
    await waitFor('the image to load', `document.querySelector('#preview img.ltx-img')?.naturalWidth === 1`);
  }, ['repository']);

  // 5b'' -------------------------------------------------------------
  await check('LaTeX: a main file’s \\input and \\include read from the repository (each once), in order, numbered as one, references across them; its \\bibliography from refs.bib (read once): the cited entries, numbered, each citation a link with the entry as its tooltip, the .bib a link; double-click opens a chapter at its line; a chapter edited in its tab shows in the main file’s page', async () => {
    const src = `document.getElementById('src')`;
    const front = `document.querySelector('#tabList .tab.front .nm')?.textContent`;
    const tabOf = (name) => `[...document.querySelectorAll('#tabList .tab')].find((t) => t.querySelector('.nm').textContent === ${JSON.stringify(name)})`;
    // (added now, after the checks that walk the file list)
    Object.keys(THESIS).forEach((path, k) => { FILES[path] = { sha: sha(`aa7${k}`), text: THESIS[path] }; });
    const chapters = Object.keys(THESIS).filter((p) => p.includes('chapters/') || p.endsWith('.bib'));
    const before = api.calls.length;
    const thesis = `#repo=${OWNER}/${REPO}&ref=main&path=docs/thesis.tex`;
    await navigate(`${origin}/?thesis${thesis}`);
    const page = `(() => {
      const p = document.getElementById('preview');
      if (!p.querySelector('.ltx-doc') || p.querySelector('.ltx-loading') || p.querySelectorAll('.ltx-h').length < 6 || !p.querySelector('.ltx-bibitem')) return null;
      return {
        h: [...p.querySelectorAll('.ltx-h')].map((x) => x.textContent),
        text: p.textContent.replace(/\\s+/g, ' ').trim(),
        refs: [...p.querySelectorAll('a.ltx-ref')].map((a) => a.textContent),
        files: [...p.querySelectorAll('.ltx-doc > [data-file]')].map((e) => e.dataset.line + ' ' + e.dataset.file + ':' + e.dataset.fileLine),
        boxes: p.querySelectorAll('.ltx-input').length,
        math: [...p.querySelectorAll('math')].map((m) => [...m.querySelectorAll('mi, mo, mn')].map((x) => x.textContent).join('')).join(' | '),
        undef: p.querySelectorAll('.ltx-undef, .tex-unknown').length,
      };
    })()`;
    const r = await waitFor('docs/thesis.tex with its chapters (and its package)', `(() => { const r = ${page}; return r && r.text.includes('TOOL') && r; })()`);
    assert(JSON.stringify(r.h) === JSON.stringify(['1Overview', '2Introduction', '3Method', '3.1Detail', '4Conclusion', 'References']), `the headings: ${JSON.stringify(r.h)}`);
    assert(/See Section.3 on meditor\. 2Introduction Intro text about meditor\. 3Method Method text, TOOL and Tool v2 at Brno, in .+\. 3\.1Detail Detail text\. 4Conclusion Back to Section.2\./.test(r.text), `the text: ${r.text}`);
    // the package's macros in the maths too (an @-name's, an xparse command's), its own text nowhere
    assert(r.math === 'ℙ({x})', `the maths: ${r.math}`);
    assert(!/never shown|ProvidesPackage|NoValue|Boolean|th@/.test(r.text) && r.undef === 0, `the package's text, or a macro not expanded: ${r.text} (${r.undef})`);
    assert(JSON.stringify(r.refs) === JSON.stringify(['3', '2']), `the references: ${JSON.stringify(r.refs)}`);
    assert(r.boxes === 0, `${r.boxes} \\input's not read`);
    // the chapters' blocks name the line of their \input in thesis.tex, and their own
    for (const want of ['7 docs/chapters/intro.tex:0', '7 docs/chapters/intro.tex:1', '8 docs/chapters/method.tex:0', '8 docs/chapters/method.tex:1', '8 docs/chapters/nested/detail.tex:0']) {
      assert(r.files.includes(want), `no block ${want}: ${r.files.join(', ')}`);
    }
    await settle();
    const blobsRead = () => api.calls.slice(before).filter((c) => c.path.includes('/git/blobs/')).map((c) => c.path.split('/').pop()).sort();
    const want = [...chapters, 'docs/thesismacros.sty'].map((p) => FILES[p].sha).sort();
    assert(JSON.stringify(blobsRead()) === JSON.stringify(want), `the chapters and the package read: ${blobsRead().join(', ')}`);
    assert(!api.calls.slice(before).some((c) => c.path.includes('/contents/docs/chapters/') || c.path.includes('.sty') || c.path.includes('.bib')), 'a chapter, the package or the .bib was read by its path');
    // the .bbl BibTeX would make is no file of the repository's: never asked for
    assert(!api.calls.slice(before).some((c) => c.path.includes('.bbl')), 'thesis.bbl asked for');
    // the bibliography: what the chapter cites, sorted (plain), numbered; a DOI a link; the .bib named, a link
    const bib = await evaluate(`(() => {
      const p = document.getElementById('preview');
      const items = [...p.querySelectorAll('.ltx-bibliography .ltx-bibitem')].map((d) => d.querySelector('.ltx-biblabel').textContent + ' ' + d.querySelector('.ltx-bibbody').textContent.replace(/\\s+/g, ' ').trim());
      const cites = [...p.querySelectorAll('a.ltx-cite')].map((a) => ({ text: a.textContent, href: a.getAttribute('href'), title: a.title, to: !!p.querySelector('[id="user-content-' + a.getAttribute('href').slice(1) + '"]') }));
      const file = p.querySelector('.ltx-bibliography .ltx-bibsrc a.ltx-bibfile');
      return { items, cites, doi: !!p.querySelector('.ltx-bibliography a[href="https://doi.org/10.1007/abc"]'), file: file && file.textContent };
    })()`);
    assert(JSON.stringify(bib.items) === JSON.stringify(['[1] Parosh Aziz Abdulla. Chain-free constraints. In TACAS, 2019.', '[2] Ondřej Lengál and Tomáš Vojnar. Efficient solving. Formal Methods, 58:12–34, 2021. https://doi.org/10.1007/abc.']), `the bibliography: ${JSON.stringify(bib.items)}`);
    assert(bib.doi && bib.file === 'refs.bib', `the DOI's link, the .bib's: ${JSON.stringify(bib)}`);
    assert(bib.cites.length === 2 && bib.cites[0].text === '2' && bib.cites[0].href === '#ltx-bib-lengal21' && bib.cites[1].text === '1' && bib.cites.every((c) => c.to), `the citations: ${JSON.stringify(bib.cites)}`);
    assert(bib.cites[0].title.includes('Ondřej Lengál and Tomáš Vojnar') && bib.cites[0].title.includes('Efficient solving'), `the citation's tooltip: ${bib.cites[0].title}`);
    assert(/As in.\[2\] and.\[1\]\./.test(r.text), `the citations' text: ${r.text}`);
    // a standard package (amsmath) is no file of the repository's: never asked for
    assert(!api.calls.slice(before).some((c) => /amsmath/.test(c.path)), `amsmath asked for: ${api.calls.slice(before).filter((c) => /amsmath/.test(c.path)).map((c) => c.path).join(', ')}`);
    // a double-click on a chapter's paragraph: that chapter, its caret on that line
    await evaluate(`[...document.querySelectorAll('#preview .ltx-doc > p[data-file]')].find((p) => p.textContent.includes('Method text')).dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
    await waitFor('method.tex open at line 2', `${front} === 'method.tex' && ${src}.value.startsWith('\\\\section{Method}') && ${src}.value.slice(0, ${src}.selectionStart).split('\\n').length === 2`);
    // a chapter edited in its own tab: the main file's page shows it when it is back in front
    await evaluate(`location.hash = '#repo=${OWNER}/${REPO}&ref=main&path=docs/chapters/intro.tex'`);
    await waitFor('intro.tex open', `${front} === 'intro.tex' && ${src}.value.startsWith('\\\\section{Introduction}')`);
    await typeInEditor('Typed in the chapter.\n');
    await waitFor('its draft', `(localStorage.getItem(${JSON.stringify(draftKey('docs/chapters/intro.tex'))}) || '').includes('Typed in the chapter.')`);
    await evaluate(`location.hash = '${thesis}'`);
    const again = await waitFor('the main file with the edited chapter', `(() => { const r = ${page}; return r && r.text.includes('Typed in the chapter.') && ${front} === 'thesis.tex' && r; })()`);
    assert(/Intro text about meditor\. Typed in the chapter\. 3Method/.test(again.text), `the text: ${again.text}`);
    await settle();
    assert(JSON.stringify(blobsRead()) === JSON.stringify(want), `the chapters read again: ${blobsRead().join(', ')}`);
    // the bibliography's link to its .bib opens it, here
    await evaluate(`document.querySelector('#preview .ltx-bibsrc a.ltx-bibfile').click()`);
    await waitFor('refs.bib open from the bibliography', `${front} === 'refs.bib' && ${src}.value.startsWith('@article{lengal21')`);
    await evaluate(`location.hash = '${thesis}'`);
    await waitFor('thesis.tex in front again', `${front} === 'thesis.tex'`);
    await evaluate(`${tabOf('refs.bib')}?.querySelector('.tabx').click()`);
    await waitFor('refs.bib\'s tab closed', `!${tabOf('refs.bib')}`);
    // (the chapters' tabs closed, their drafts gone)
    for (const name of ['intro.tex', 'method.tex']) {
      await evaluate(`${tabOf(name)}?.querySelector('.tabx').click()`);
      await waitFor(`${name}'s tab closed`, `!${tabOf(name)}`);
    }
    await evaluate(`localStorage.removeItem(${JSON.stringify(draftKey('docs/chapters/intro.tex'))})`);
    // a long main file, rendered by the worker: the package's text goes with the job, its macros apply
    const filler = Array.from({ length: 300 }, (_, k) => `Paragraph ${k} of filler text, long enough to make this document one for the worker.\n`).join('\n');
    FILES['docs/longthesis.tex'] = { sha: sha('aa7f0'), text: `\\documentclass{article}\n\\usepackage{amsmath,thesismacros}\n\\begin{document}\nLong: \\Tool*, \\Uni, $\\Prob$.\n\n${filler}\\end{document}\n` };
    await navigate(`${origin}/?longthesis#repo=${OWNER}/${REPO}&ref=main&path=docs/longthesis.tex`);
    const long = await waitFor('docs/longthesis.tex rendered by the worker, with its package', `(() => {
      const p = document.getElementById('preview');
      const first = p.querySelector('.ltx-doc > p');
      if (!first || !first.textContent.includes('TOOL') || p.dataset.renderedBy !== 'worker') return null;
      return { text: first.textContent.replace(/\\s+/g, ' ').trim(), math: first.querySelector('math mi')?.textContent, undef: p.querySelectorAll('.ltx-undef, .tex-unknown').length };
    })()`, 20_000);
    assert(/^Long: TOOL, Brno, .+\.$/.test(long.text) && long.math === 'ℙ' && long.undef === 0, `the long file's first paragraph: ${JSON.stringify(long)}`);
    await evaluate(`${tabOf('longthesis.tex')}?.querySelector('.tabx').click()`);
    await waitFor('longthesis.tex\'s tab closed', `!${tabOf('longthesis.tex')}`);
    delete FILES['docs/longthesis.tex'];
  }, ['repository']);

  // 5b''' ------------------------------------------------------------
  await check('LaTeX: a TikZ picture (a DFA \\input from a .tikz file, in a figure) drawn as SVG: its states, edges and labels, the caption numbered, visible in both themes; tikz.js loaded only then', async () => {
    Object.keys(AUTOMATON).forEach((path, k) => { FILES[path] = { sha: sha(`ab${k}`), text: AUTOMATON[path] }; });
    const ttLoaded = `performance.getEntriesByType('resource').some((e) => new URL(e.name).pathname === '/src/tikz.js')`;
    await navigate(`${origin}/?tikz#repo=${OWNER}/${REPO}&ref=main&path=docs/automaton.tex`);
    const r = await waitFor('the automaton drawn', `(() => {
      const p = document.getElementById('preview');
      const svg = p.querySelector('.ltx-figure svg.ltx-tikz');
      if (!svg || p.querySelector('.ltx-loading')) return null;
      const box = svg.getBoundingClientRect();
      return {
        // (a state filled blue!10 is the page's ground under the translucent blue: a circle more)
        circles: svg.querySelectorAll('circle[stroke="currentColor"]').length, grounds: svg.querySelectorAll('circle.ltx-tk-f-paper').length,
        lines: svg.querySelectorAll('path[fill="none"]').length,
        tips: svg.querySelectorAll('path[stroke="none"]').length,
        texts: [...svg.querySelectorAll('text')].map((t) => t.textContent),
        caption: p.querySelector('.ltx-caption')?.textContent, ref: p.querySelector('a.ltx-ref')?.textContent,
        placeholder: !!p.querySelector('.ltx-placeholder'), w: box.width, h: box.height, pw: p.getBoundingClientRect().width,
      };
    })()`);
    // three states (the accepting one twice), five edges and the initial arrow, each with its tip
    assert(r.circles === 4 && r.grounds === 3, `circles: ${r.circles}, under the fills: ${r.grounds}`);
    assert(r.lines === 6 && r.tips === 6, `lines ${r.lines}, tips ${r.tips}`);
    assert(JSON.stringify(r.texts) === JSON.stringify(['q0', 'start', 'q1', 'q2', 'a', 'b', 'a', 'b', 'b']), `texts: ${JSON.stringify(r.texts)}`);
    assert(r.caption === 'Figure 1: A DFA for words ending in b.' && r.ref === '1' && !r.placeholder, `the caption ${r.caption}, the reference ${r.ref}`);
    assert(r.w > 200 && r.h > 50 && r.w <= r.pw, `its size: ${r.w} × ${r.h} in ${r.pw}`);
    assert(await evaluate(ttLoaded), 'tikz.js not loaded');
    // its lines and text are the page's ink in both themes, never the background's colour
    const shot = async (name) => {
      if (!OUT) return;
      const b = await evaluate(`(() => { const r = document.querySelector('#preview .ltx-figure').getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })()`);
      try {
        const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { ...b, scale: 2 } });
        mkdirSync(OUT, { recursive: true });
        writeFileSync(join(OUT, `${name}.png`), Buffer.from(data, 'base64'));
      } catch { /* no screenshot then */ }
    };
    const colours = `(() => {
      const svg = document.querySelector('#preview svg.ltx-tikz');
      const cs = (el) => getComputedStyle(el);
      let bg = 'rgba(0, 0, 0, 0)';
      for (let e = svg; e && /rgba\\(0, 0, 0, 0\\)|transparent/.test(bg); e = e.parentElement) bg = cs(e).backgroundColor;
      const state = svg.querySelector('circle[stroke="currentColor"]');
      return { stroke: cs(state).stroke, line: cs(svg.querySelector('path[fill="none"]')).stroke, text: cs(svg.querySelector('text')).fill,
        fill: cs(state).fill, bg };
    })()`;
    await evaluate(`document.documentElement.dataset.theme = 'light'`);
    const light = await evaluate(colours);
    await shot('tikz-dfa-light');
    await evaluate(`document.documentElement.dataset.theme = 'dark'`);
    const dark = await evaluate(colours);
    await shot('tikz-dfa-dark');
    await evaluate(`delete document.documentElement.dataset.theme`);
    for (const [name, c] of [['light', light], ['dark', dark]]) {
      assert(c.stroke !== c.bg && c.line !== c.bg && c.text !== c.bg, `${name}: drawn in the background's colour: ${JSON.stringify(c)}`);
      assert(c.stroke === c.text && c.fill !== c.stroke, `${name}: ${JSON.stringify(c)}`);
    }
    assert(light.stroke !== dark.stroke, `the same ink in both themes: ${light.stroke}`);
    await settle();
  }, ['repository']);

  // 5c ---------------------------------------------------------------
  await check('shared text: the scratchpad’s, as a link with its text, opens in a tab of its own, inert; the address cleaned; kept over a reload', async () => {
    const src = `document.getElementById('src')`;
    const front = `document.querySelector('#tabList .tab.front .nm')?.textContent`;
    const tabNames = `[...document.querySelectorAll('#tabList .tab .nm')].map((n) => n.textContent).join(' ')`;
    const text = '# Shared smoke\n\nŽluťoučký kůň 🐎\n\n<img src="#" onerror="window.smokeXss = 1">\n\n[bad](javascript:window.smokeXss=2) <a href="javascript:window.smokeXss=3">worse</a>\n';
    await navigate(`${origin}/?shared`);
    await waitFor('the page', `document.getElementById('tabList').children.length > 0`);
    await evaluate(`location.hash && (location.hash = '')`);
    await waitFor('the scratchpad', `!location.hash.slice(1) && document.getElementById('tabScratch').hidden && !${src}.readOnly && document.getElementById('preview').textContent`);
    // (the scratchpad no longer a file's, which leaving the page with changes would ask about:
    // once the file kept for it, if any, is its again)
    await waitFor('the scratchpad’s file', `!localStorage.getItem('meditor:local') || document.getElementById('docPath').textContent !== 'scratchpad'`);
    await evaluate(`document.getElementById('download').click()`);
    await waitFor('the download menu', `!document.getElementById('menu').hidden`);
    await evaluate(`(() => { const f = [...document.querySelectorAll('#menu button')].find((b) => b.textContent.startsWith('forget ')); if (f) f.click(); else document.getElementById('download').click(); })()`);
    await waitFor('the scratchpad, no file’s', `document.getElementById('docPath').textContent === 'scratchpad' && document.getElementById('menu').hidden`);
    await typeInEditor(text, { replace: true });
    await waitFor('the scratchpad stored', `localStorage.getItem('meditor:scratch')?.includes('Shared smoke')`);
    await evaluate(`Object.defineProperty(navigator.clipboard, 'writeText', { configurable: true, value: (t) => { window.smokeCopied = t; return Promise.resolve(); } })`);
    await evaluate(`window.smokeCopied = null; document.getElementById('share').click()`);
    await waitFor('the share menu', `!document.getElementById('menu').hidden`);
    const labels = await evaluate(`[...document.querySelectorAll('#menu button')].map((b) => b.textContent)`);
    assert(labels.length === 1 && /^link with this text \(\d+ characters\)$/.test(labels[0]), `the menu has ${labels.join(', ')}`);
    await evaluate(`document.querySelector('#menu button').click()`);
    await waitFor('the link copied', `window.smokeCopied && document.getElementById('toast').textContent.includes('with the text in it')`);
    const link = await evaluate('window.smokeCopied');
    assert(link.startsWith(`${origin}/#text=t1.`) && link.endsWith('&name=scratchpad.md'), `copied ${link}`);
    // opened: a tab of its own, the address names it instead; the scratchpad as it was
    const opened = async () => {
      await cdp.send('Page.navigate', { url: 'about:blank' });
      await cdp.send('Page.navigate', { url: link });
      return waitFor('the shared text in a tab', `/^#local=[\\w-]+$/.test(location.hash) && ${front} === 'scratchpad.md' && ${src}.value === ${JSON.stringify(text)}
        && document.querySelector('#preview h1')?.textContent.includes('Shared smoke') && document.getElementById('banner').textContent.includes('Shared with a link') && location.hash`);
    };
    const hash = await opened();
    assert((await evaluate(tabNames)).split(' ').includes('scratchpad'), `the tabs are ${await evaluate(tabNames)}`);
    assert(await evaluate(`localStorage.getItem('meditor:scratch').includes('Shared smoke') && document.querySelector('#tabList .tab.front').classList.contains('changed')`), 'the scratchpad changed, or the shared text is not unsaved');
    // untrusted: rendered as any document, inert
    const inert = await evaluate(`(() => {
      const p = document.getElementById('preview');
      return !p.querySelector('[onerror], [onload], script') && ![...p.querySelectorAll('a')].some((a) => /^javascript:/i.test(a.getAttribute('href') || '')) && window.smokeXss === undefined;
    })()`);
    assert(inert, 'the shared text’s HTML is not inert');
    // a reload: the same tab, not a second copy
    const n = await evaluate(`document.querySelectorAll('#tabList .tab').length`);
    await evaluate('window.smokeOld = true');
    await cdp.send('Page.reload');
    await waitFor('the shared text again', `!window.smokeOld && document.readyState === 'complete' && location.hash === ${JSON.stringify(hash)} && ${src}.value === ${JSON.stringify(text)} && document.getElementById('banner').textContent.includes('Shared with a link')`);
    assert(await evaluate(`document.querySelectorAll('#tabList .tab').length`) === n, `a reload opened another tab: ${await evaluate(tabNames)}`);
    // the same link again: its tab
    assert(await opened() === hash, 'the same link opened a second tab');
    assert(await evaluate(`document.querySelectorAll('#tabList .tab').length`) === n, 'the same link opened another tab');
    // its kind follows its name, as a repository file's: a .py is Python source, no page; a .jimd a deck
    const linkOf = (text, name) => evaluate(`import('./src/sharetext.js').then((m) => m.textLink(location.origin + '/', { text: ${JSON.stringify(text)}, name: ${JSON.stringify(name)} })).then((l) => l.url)`);
    const py = await linkOf('def f():\n    return "x"  # done\n', 'tool.py');
    await cdp.send('Page.navigate', { url: py });
    await waitFor('tool.py as Python', `${front} === 'tool.py' && document.body.classList.contains('codefile') && !document.getElementById('preview').childElementCount
      && document.querySelector('#srcHlText .pl-k')?.textContent === 'def' && document.querySelector('button[data-view]').disabled`);
    const deck = await linkOf('# One\n\ntext\n', 'talk2.jimd');
    await cdp.send('Page.navigate', { url: deck });
    await waitFor('talk2.jimd as a deck', `${front} === 'talk2.jimd' && !document.body.classList.contains('codefile') && document.getElementById('renderer').value === 'jimbeamer'`);
    // after a reload, a shared tab not shown yet still says it is one
    await evaluate(`[...document.querySelectorAll('#tabList .tab')].find((t) => t.querySelector('.nm').textContent === 'tool.py').querySelector('.tabname').click()`);
    await waitFor('tool.py in front', `${front} === 'tool.py'`);
    await evaluate('window.smokeOld = true');
    await cdp.send('Page.reload');
    await waitFor('tool.py again', `!window.smokeOld && document.readyState === 'complete' && ${front} === 'tool.py' && document.body.classList.contains('codefile')`);
    const title = await evaluate(`[...document.querySelectorAll('#tabList .tab')].find((t) => t.querySelector('.nm').textContent === 'talk2.jimd').querySelector('.tabname').title`);
    assert(title === 'talk2.jimd, shared with a link', `the tab not shown yet says ${title}`);
    for (const name of ['tool.py', 'talk2.jimd']) {
      await evaluate(`[...document.querySelectorAll('#tabList .tab')].find((t) => t.querySelector('.nm').textContent === ${JSON.stringify(name)}).querySelector('.tabx').click()`);
      await waitFor('the question', `document.getElementById('closeDlg').open`);
      await evaluate(`document.getElementById('closeDiscard').click()`);
      await waitFor(`${name}’s tab gone`, `!document.getElementById('closeDlg').open && !${tabNames}.split(' ').includes(${JSON.stringify(name)})`);
    }
    // a damaged link: said, and the address cleaned
    await cdp.send('Page.navigate', { url: `${origin}/?shared#text=t1.!!&name=x.md` });
    await waitFor('the word', `document.getElementById('toast').textContent.includes('Could not open the shared text') && !location.hash.includes('text=')`);
    // closed: asked first (its text is only here)
    await evaluate(`[...document.querySelectorAll('#tabList .tab')].find((t) => t.querySelector('.nm').textContent === 'scratchpad.md').querySelector('.tabx').click()`);
    await waitFor('the question', `document.getElementById('closeDlg').open && document.getElementById('closeName').textContent === 'scratchpad.md'`);
    await evaluate(`document.getElementById('closeDiscard').click()`);
    await waitFor('its tab gone', `!document.getElementById('closeDlg').open && !${tabNames}.split(' ').includes('scratchpad.md')`);
    await settle(); // (the tab now in front, read)
  }, ['boot']);

  // 5d ---------------------------------------------------------------
  await check('errors: an uncaught error and a rejected promise show a notice; the diagnostics list them and copy a report without secrets', async () => {
    await navigate(`${origin}/`);
    // The tabs earlier checks left are restored, the one in front then in front again (and so
    // in the address): docs/long.md, once the shared text's tab is closed. While that file is
    // read, nothing shows but the name 'scratchpad', so waiting for that name alone passed only
    // when it came before the file. The scratchpad is brought to the front instead, once the
    // file is in.
    await settle();
    await evaluate(`location.hash && (location.hash = '')`);
    await waitFor('the scratchpad', `!location.hash.slice(1) && document.querySelector('#tabList .tab.front .nm')?.textContent === 'scratchpad'
      && document.getElementById('docPath').textContent === 'scratchpad'`);
    await settle();
    // a token in a message, a sign-in on its way (its state and verifier), an OAuth code in a URL
    const TOKEN = 'ghu_SmokeFakeToken0123456789abcdefghijKL';
    const SECRETS = [TOKEN, 'smoke-verifier-5678abcd', 'smoke-state-1234', 'smokecode123'];
    await evaluate(`(() => {
      Object.defineProperty(navigator.clipboard, 'writeText', { configurable: true, value: (t) => { window.smokeCopied = t; return Promise.resolve(); } });
      window.smokeCopied = null;
      sessionStorage.setItem('meditor:signin', JSON.stringify({ state: 'smoke-state-1234', verifier: 'smoke-verifier-5678abcd', redirect: location.origin + '/', hash: '' }));
      const boom = () => { throw new Error('smoke: uncaught with ${TOKEN}'); };
      setTimeout(boom, 0);
      setTimeout(boom, 5); // the same again: counted, not listed twice
      setTimeout(() => { Promise.reject(new Error('smoke: rejected at https://example.invalid/?code=smokecode123&state=smoke-state-1234')); }, 10);
      // noise, not recorded
      setTimeout(() => { throw new Error('ResizeObserver loop completed with undelivered notifications.'); }, 15);
      setTimeout(() => { Promise.reject(new DOMException('The user aborted a request.', 'AbortError')); }, 20);
    })()`);
    await sleep(300);
    // what the page reported to the console is expected here, nothing else
    const expected = expectProblems(/smoke: uncaught|smoke: rejected|ResizeObserver loop|aborted a request/);
    assert(expected >= 4, `the page did not report the thrown errors (${expected})`);
    await waitFor('the error notice', `!document.getElementById('errNotice').hidden && document.getElementById('errText').textContent.startsWith('smoke: ')`);
    const notice = await evaluate(`({ text: document.getElementById('errNotice').textContent, count: document.getElementById('errCount').textContent, badge: document.getElementById('buildErrors').textContent })`);
    assert(!notice.text.includes(TOKEN) && notice.text.includes('[redacted]'), `the notice says ${notice.text}`);
    assert(/\+1 more/.test(notice.count), `the notice counts ${notice.count}`);
    assert(notice.badge === '⚠ 2', `the build label says ${notice.badge}`);
    await evaluate(`document.getElementById('errDetails').click()`);
    await waitFor('the diagnostics', `document.getElementById('diagDlg').open && document.getElementById('errNotice').hidden`);
    const listed = await evaluate(`[...document.querySelectorAll('#diagList > li')].map((li) => li.textContent)`);
    assert(listed.length === 2, `the diagnostics list ${listed.length} errors:\n${listed.join('\n')}`);
    assert(listed.some((t) => t.includes('×2') && t.includes('smoke: uncaught')) && listed.some((t) => t.includes('smoke: rejected')), listed.join('\n'));
    await evaluate(`document.getElementById('diagCopy').click()`);
    await waitFor('the report copied', 'window.smokeCopied');
    const text = await evaluate('window.smokeCopied');
    for (const x of SECRETS) assert(!text.includes(x), `the report holds ${x}:\n${text}`);
    // the build: "dev build" here, the commit (and its date) where pages.yml stamped it, as in CI
    assert(/\nbuild: (?:dev build|[0-9a-f]{7,40}\b)/.test(text), `the report's build:\n${text}`);
    for (const x of ['meditor diagnostics', 'browser: Mozilla/', 'display: browser', 'online: yes', 'smoke: uncaught', 'smoke: rejected', '(×2, first']) {
      assert(text.includes(x), `the report lacks "${x}":\n${text}`);
    }
    assert(/\ndocument: the scratchpad; rendered by /.test(text), `the report's document:\n${text}`);
    assert(!/ResizeObserver|aborted a request/.test(text), `noise in the report:\n${text}`);
    // the same from the status bar, once closed
    await evaluate(`document.getElementById('diagClose').click()`);
    await waitFor('the diagnostics closed', `!document.getElementById('diagDlg').open`);
    await evaluate(`document.getElementById('build').click()`);
    await waitFor('the diagnostics again', `document.getElementById('diagDlg').open && document.querySelectorAll('#diagList > li').length === 2`);
    await evaluate(`document.getElementById('diagClear').click(); document.getElementById('diagClose').click(); sessionStorage.removeItem('meditor:signin')`);
    assert(await evaluate(`document.getElementById('buildErrors').hidden`), 'the count stayed after clearing');
    // a repository file: what kind it is, not its repository, branch or path (#129)
    await evaluate(`[...document.querySelectorAll('#tabList .tab')].find((t) => t.querySelector('.nm').textContent === 'README.md').querySelector('.tabname').click()`);
    await waitFor('README.md in front', `document.getElementById('docPath').textContent.endsWith('README.md')`);
    await settle();
    const report = await evaluate(`import('./src/ui/errors.js').then((m) => m.diagnosticsText())`);
    assert(/\ndocument: a file of a public repository, Markdown; rendered by /.test(report), `the report's document:\n${report}`);
    assert(!report.includes(OWNER) && !report.includes(REPO) && !report.includes('README'), `the report names the file:\n${report}`);
  });

  // 6 ----------------------------------------------------------------
  await check('phone width (360 px, touch): nothing wider than the screen; the source\u2019s settings in a menu, the name with room', async () => {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 360, height: 740, deviceScaleFactor: 2, mobile: true });
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await navigate(`${origin}/?phone#repo=${OWNER}/${REPO}&ref=main&path=README.md`);
    await waitFor('README.md to open', `document.getElementById('docPath').textContent.includes('README.md') && matchMedia('(max-width: 640px)').matches && matchMedia('(pointer: coarse)').matches`);
    await settle();
    const r = await evaluate(`(() => {
      const w = document.documentElement.clientWidth;
      const out = [];
      if (document.documentElement.scrollWidth > w) out.push('the page scrolls sideways: ' + document.documentElement.scrollWidth + ' > ' + w);
      for (const sel of ['.masthead', '.toolbar']) {
        const el = document.querySelector(sel);
        if (el.scrollWidth > el.clientWidth) out.push(sel + ' overflows: ' + el.scrollWidth + ' > ' + el.clientWidth);
        for (const c of el.querySelectorAll('*')) {
          // what a strip that scrolls sideways on purpose (the formatting buttons) holds
          let clipped = false;
          for (let a = c.parentElement; a && a !== el.parentElement; a = a.parentElement) {
            if (getComputedStyle(a).overflowX !== 'visible') clipped = true;
          }
          if (clipped) continue;
          const b = c.getBoundingClientRect();
          if (b.width && (b.right > w + 0.5 || b.left < -0.5)) out.push(sel + ' ' + c.tagName.toLowerCase() + (c.id ? '#' + c.id : '') + ' sticks out: ' + Math.round(b.left) + '..' + Math.round(b.right));
        }
      }
      return { w, out };
    })()`);
    assert(r.w === 360, `the page is ${r.w} px wide, not 360`);
    assert(!r.out.length, r.out.join('\n'));
    // the tabs: a list of the open documents to choose from
    const tabs = await evaluate(`(() => {
      const sel = document.getElementById('tabSelect');
      const b = document.getElementById('tabs').getBoundingClientRect();
      return { list: !!document.getElementById('tabList').offsetParent, sel: !!sel.offsetParent, n: sel.options.length, chosen: sel.value, right: b.right };
    })()`);
    assert(!tabs.list && tabs.sel && tabs.n >= 2, `the tabs on a phone: ${JSON.stringify(tabs)}`);
    assert(tabs.chosen.includes('README.md') && tabs.right <= 360.5, `the list: ${JSON.stringify(tabs)}`);

    // the source's header: the name has room (a long one, cut short); find, history and the
    // settings are in a menu
    const head = await evaluate(`(() => {
      const p = document.getElementById('docPath');
      const was = p.textContent;
      p.textContent = 'docs/guides/getting-started/installing-on-a-phone.md';
      const name = p.getBoundingClientRect().width;
      p.textContent = was;
      const shown = (id) => !!document.getElementById(id).offsetParent;
      const h = document.querySelector('.editorpane .panehead');
      const hb = h.getBoundingClientRect();
      const out = [...h.children].filter((c) => c.offsetParent).map((c) => c.getBoundingClientRect())
        .filter((b) => b.width && (b.right > hb.right + 0.5 || b.left < hb.left - 0.5)).length;
      return {
        name, over: h.scrollWidth - h.clientWidth, out,
        more: shown('srcMore'), share: shown('share'),
        hidden: ['findOpen', 'historyBtn', 'srcSettings', 'highlight', 'substitute', 'lineNumbers', 'vim'].filter((id) => !shown(id) && !document.getElementById(id).closest('label')?.offsetParent).length,
      };
    })()`);
    log(`    the document's name: ${Math.round(head.name)} px wide at 360 px`);
    assert(head.name >= 120, `the document's name has ${head.name} px`);
    assert(head.over <= 0 && !head.out, `the source's header overflows: ${JSON.stringify(head)}`);
    assert(head.more && head.share && head.hidden === 7, `the source's header on a phone: ${JSON.stringify(head)}`);
    // by keyboard: Enter opens it on its first item; the settings ticked as they are
    await evaluate(`document.getElementById('srcMore').focus()`);
    await key('Enter');
    const menu = () => evaluate(`(() => {
      const m = document.getElementById('menu');
      const name = (b) => b.getAttribute('aria-label') || b.textContent;
      return { open: !m.hidden, focus: name(document.activeElement), expanded: document.getElementById('srcMore').getAttribute('aria-expanded'),
        items: [...m.querySelectorAll('button')].map((b) => b.getAttribute('role') + ':' + name(b) + (b.hasAttribute('aria-checked') ? '=' + b.getAttribute('aria-checked') : '')) };
    })()`);
    let m = await menu();
    assert(m.open && m.expanded === 'true' && m.focus === 'find and replace', `the menu, opened by Enter: ${JSON.stringify(m)}`);
    assert(m.items.join() === `menuitem:find and replace,menuitem:draft history,menuitem:file history,menuitemcheckbox:colours=true,menuitemcheckbox:autocorrect=true,menuitemcheckbox:line numbers=true,menuitemcheckbox:change marks=true,menuitemcheckbox:vim keys=false,${TYPO_ITEMS}`, `its items: ${m.items.join()}`);
    await key('End');
    m = await menu();
    assert(m.focus === 'line width: 72 characters', `End goes to ${m.focus}`);
    for (let i = 0; i < 12; i++) await key('ArrowUp');
    m = await menu();
    assert(m.focus === 'line numbers', `ArrowUp from the last, to line numbers, goes to ${m.focus}`);
    // line numbers off through it: the gutter goes, the pref is kept, the menu stays, unticked
    await key('Enter');
    const after = await evaluate(`(() => ({
      gutter: getComputedStyle(document.querySelector('#srcWrap .lngutter')).display, box: document.getElementById('lineNumbers').checked,
      pref: JSON.parse(localStorage.getItem('meditor:prefs')).lineNumbers,
    }))()`);
    assert(after.gutter === 'none' && !after.box && after.pref === false, `line numbers off from the menu: ${JSON.stringify(after)}`);
    m = await menu();
    assert(m.open && m.items[5] === 'menuitemcheckbox:line numbers=false', `after it, the menu: ${JSON.stringify(m)}`);
    // colours: a tap
    const tap = await evaluate(`(() => { const b = [...document.querySelectorAll('#menu button')].find((x) => x.getAttribute('aria-label') === 'colours').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [tap] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await waitFor('colours off from the menu', `!document.getElementById('highlight').checked && JSON.parse(localStorage.getItem('meditor:prefs')).highlight === false && document.getElementById('srcHl').hidden`);
    m = await menu();
    assert(m.items[3] === 'menuitemcheckbox:colours=false', `colours in the menu: ${m.items[3]}`);
    // both back on; Esc closes it, back to its button
    await evaluate(`[...document.querySelectorAll('#menu button[role="menuitemcheckbox"]')].filter((b) => b.getAttribute('aria-checked') === 'false' && b.getAttribute('aria-label') !== 'proportional font').forEach((b) => b.click())`);
    await key('Escape');
    m = await menu();
    assert(!m.open && m.expanded === 'false', `Esc: ${JSON.stringify(m)}`);
    assert(await evaluate(`document.activeElement.id === 'srcMore' && document.getElementById('highlight').checked && document.getElementById('lineNumbers').checked`), 'Esc: the settings not back on, or the focus not on the button');
    // find, from the menu
    await evaluate(`document.getElementById('srcMore').click()`);
    await evaluate(`[...document.querySelectorAll('#menu button')].find((b) => b.textContent === 'find and replace').click()`);
    await waitFor('the find bar, from the menu', `!document.getElementById('findBar').hidden && document.getElementById('menu').hidden`);
    await evaluate(`document.getElementById('findClose').click()`);
    // the rendered panel's header fits too
    await evaluate(`document.querySelector('button[data-view="preview"]').click()`);
    const ph = await evaluate(`(() => { const h = document.querySelector('.previewpane .panehead'); return h.offsetParent ? h.scrollWidth - h.clientWidth : 'hidden'; })()`);
    assert(ph === 0 || ph < 0, `the rendered panel's header overflows by ${ph} px`);
    await evaluate(`document.querySelector('button[data-view="edit"]').click()`);
    await evaluate(`(() => {
      const sel = document.getElementById('tabSelect');
      sel.selectedIndex = [...sel.options].findIndex((o) => o.textContent.includes('long.md'));
      sel.dispatchEvent(new Event('change'));
    })()`);
    await waitFor('long.md, chosen from the list', `document.getElementById('docPath').textContent.includes('docs/long.md') && document.getElementById('tabSelect').value.includes('long.md')`);
    await cdp.send('Emulation.clearDeviceMetricsOverride');
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false });
    // wide again: find, history and the gear, no ⋯
    await waitFor('desktop width', `!matchMedia('(max-width: 900px)').matches`);
    const wide = await evaluate(`(() => ({ more: !!document.getElementById('srcMore').offsetParent,
      buttons: ['findOpen', 'historyBtn', 'srcSettings'].filter((id) => document.getElementById(id).offsetParent).length }))()`);
    assert(!wide.more && wide.buttons === 3, `on a desktop, the source's header: ${JSON.stringify(wide)}`);
  });

  await check('phone width (390 px, touch): the formatting strip shows which way it scrolls; with the keyboard up, it rests on it', async () => {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    try {
      await navigate(`${origin}/`);
      await waitFor('390 px, a Markdown document', `innerWidth === 390 && matchMedia('(max-width: 640px)').matches && !!document.getElementById('src').offsetParent && !!document.querySelector('.fmtbar').offsetParent`);
      const bar = () => evaluate(`(() => {
        const b = document.querySelector('.fmtbar');
        const r = b.getBoundingClientRect();
        const arrow = (p) => getComputedStyle(b, p).content;
        return { left: b.classList.contains('more-left'), right: b.classList.contains('more-right'), before: arrow('::before'), after: arrow('::after'),
          scroll: b.scrollLeft, max: b.scrollWidth - b.clientWidth, top: r.top, bottom: r.bottom, width: r.width, pos: getComputedStyle(b).position,
          pad: parseFloat(getComputedStyle(document.querySelector('.app')).paddingBottom), focus: document.activeElement.id, dock: document.body.classList.contains('fmtdock') };
      })()`);
      // at the start: more to the right, a chevron there; scrolled: both; at the end: the left
      let b = await waitFor('the strip’s right edge', `document.querySelector('.fmtbar').classList.contains('more-right') && document.querySelector('.fmtbar')`).then(bar);
      assert(!b.left && b.right && b.after.includes('›') && b.before === 'none' && b.max > 100, `at the start: ${JSON.stringify(b)}`);
      await evaluate(`document.querySelector('.fmtbar').scrollLeft = 100`);
      await waitFor('both edges', `document.querySelector('.fmtbar').classList.contains('more-left') && document.querySelector('.fmtbar').classList.contains('more-right')`);
      await evaluate(`document.querySelector('.fmtbar').scrollLeft = 1e6`);
      await waitFor('the left edge alone', `document.querySelector('.fmtbar').classList.contains('more-left') && !document.querySelector('.fmtbar').classList.contains('more-right')`);
      b = await bar();
      assert(b.before.includes('‹') && b.after === 'none', `at the end: ${JSON.stringify(b)}`);
      await evaluate(`document.querySelector('.fmtbar').scrollLeft = 0`);
      await waitFor('back at the start', `!document.querySelector('.fmtbar').classList.contains('more-left')`);
      const shot = async (name) => { if (OUT) { mkdirSync(OUT, { recursive: true }); writeFileSync(join(OUT, name), Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64')); } };
      await shot('fmtbar-390.png');

      // the keyboard up over the lower 344 px, as in Safari (which does not shrink the page): the
      // visual viewport faked, as view.js would see it, and body.keyboard as it sets it
      await evaluate(`(() => {
        Object.defineProperty(window, 'visualViewport', { configurable: true, value: { offsetTop: 0, height: 500, scale: 1, addEventListener() {} } });
        document.getElementById('src').focus();
        document.body.classList.add('keyboard');
      })()`);
      await waitFor('the strip docked', `document.body.classList.contains('fmtdock')`);
      await evaluate(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`);
      b = await bar();
      assert(b.pos === 'fixed' && Math.abs(b.bottom - 500) <= 1 && b.width === 390 && b.right, `docked on the keyboard: ${JSON.stringify(b)}`);
      assert(b.pad >= b.bottom - b.top, `the page leaves it no room: ${b.pad} px below the panels for a strip ${b.bottom - b.top} px high`);
      await shot('fmtbar-390-docked.png');
      // a tap on its chevron scrolls it, the focus stays in the text (the keyboard stays up)
      const at = { x: 390 - 10, y: (b.top + b.bottom) / 2 };
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await waitFor('the strip scrolled by its chevron', `document.querySelector('.fmtbar').scrollLeft > 100`);
      assert((await bar()).focus === 'src', 'the chevron took the focus from the text');
      // the keyboard down: back in the toolbar
      await evaluate(`document.body.classList.remove('keyboard')`);
      await waitFor('the strip back in the toolbar', `!document.body.classList.contains('fmtdock') && getComputedStyle(document.querySelector('.fmtbar')).position === 'static'`);
      b = await bar();
      assert(b.top < 200 && b.pad < 20, `undocked: ${JSON.stringify(b)}`);
    } finally {
      await cdp.send('Emulation.clearDeviceMetricsOverride');
      await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false });
      await navigate(`${origin}/`).catch(() => {}); // (the real visualViewport again)
    }
    // on a desktop: no strip, no edges, nothing docked
    await waitFor('desktop width', `!matchMedia('(max-width: 900px)').matches`);
    const d = await evaluate(`(() => { const b = document.querySelector('.fmtbar'); return { cls: b.className, display: getComputedStyle(b).display }; })()`);
    assert(d.cls === 'fmtbar' && d.display === 'contents', `on a desktop: ${JSON.stringify(d)}`);
  });

  // 2 ---------------------------------------------------------------- (last: it takes the page over)
  let shell = [];
  let fonts = [];
  await check('service worker: registers, installs, and every SHELL file is served', async () => {
    const swSrc = readFileSync(join(dir, 'sw.js'), 'utf8');
    const list = (name) => [...swSrc.match(new RegExp(`const ${name} = \\[([\\s\\S]*?)\\];`))[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
    shell = list('SHELL');
    fonts = list('FONTS');
    assert(shell.length > 10, `SHELL has ${shell.length} entries`);
    const bad = [];
    for (const f of [...shell, ...fonts]) {
      const res = await fetch(new URL(f, `${origin}/`));
      if (res.status !== 200) bad.push(`${f}: HTTP ${res.status}`);
    }
    site.missing.splice(0); // (said here, with the file's name)
    assert(!bad.length, `SHELL files the built site lacks:\n${bad.join('\n')}`);
    await navigate(`${origin}/`);
    // the page registers it only over https (Pages); localhost is as secure a context. Its
    // script URL through the page's Trusted Types policy, as install.js does (a plain string
    // is refused)
    const state = await evaluate(`(async () => {
      const { scriptUrl } = await import('./src/ui/html.js');
      const reg = await navigator.serviceWorker.register(scriptUrl('sw.js'));
      const w = reg.installing || reg.waiting || reg.active;
      if (w.state === 'activated') return w.state;
      return await new Promise((ok) => {
        const t = setTimeout(() => ok('stuck: ' + w.state), ${WAIT - 1000});
        w.addEventListener('statechange', () => { if (w.state === 'activated' || w.state === 'redundant') { clearTimeout(t); ok(w.state); } });
      });
    })()`);
    assert(state === 'activated', `the service worker did not install: ${state}`);
    const cached = await evaluate(`caches.keys().then((ks) => Promise.all(ks.map((k) => caches.open(k).then((c) => c.keys())))).then((ls) => ls.flat().length)`);
    assert(cached >= shell.length, `the cache holds ${cached} files, SHELL ${shell.length}`);
    log(`    ${shell.length} SHELL files, all cached`);
  });

  await check('service worker: an offline start is served from its cache, cache first', async () => {
    const before = loaded.length;
    // the fonts, as the installed app asks for them (any other page: each when first used)
    await evaluate(`navigator.serviceWorker.ready.then((r) => r.active.postMessage('meditor:cache-fonts'))`);
    await waitFor('the fonts kept', `caches.open('meditor-fonts-v1').then((c) => c.keys()).then((k) => k.length >= ${fonts.length})`);
    site.net.down = true;
    try {
      await navigate(`${origin}/`);
      await waitFor('the page, offline', `navigator.serviceWorker.controller && document.querySelector('#preview [data-line]') && document.querySelectorAll('#tabList .tab').length`);
      await evaluate(`[...document.querySelectorAll('#tabList .tab')].find((t) => t.querySelector('.nm')?.textContent === 'scratchpad').click()`);
      await waitFor('the scratchpad', `document.getElementById('docPath').textContent === 'scratchpad'`);
      // a deck: its modules and sheet, loaded only now, from the cache too
      await typeInEditor('# A slide\n\n- one\n\n<!-- vim: set filetype=jimbeamer: -->\n', { replace: true });
      await waitFor('the deck, offline', `!!document.querySelector('#preview .jb-frame')`);
      await evaluate(`document.fonts.ready`);
      const past = await evaluate(`[...performance.getEntriesByType('navigation'), ...performance.getEntriesByType('resource')]
        .filter((r) => (r.name === location.origin + '/' || r.name.startsWith(location.origin + '/src/')) && !(r.workerStart > 0)).map((r) => r.name)`);
      // (the user's avatar, the fake API's, is not the site's: it fails offline, as it should)
      assert(!past.length, `not through the service worker: ${past.join(' ')}`);
    } finally {
      site.net.down = false;
    }
    // (the network's failures are expected; anything else is not)
    problems.push(...take().filter((m) => !/failed to load|net::ERR_/.test(m)));
    log(`    ${loaded.length - before} files, none from the network`);
  }, ['service worker']);

  await check('service worker: a new deploy installs in the background, and a toast reloads into it', async () => {
    // the next deploy: its own stamp in sw.js (a new worker), a mark in its page
    const files = ['sw.js', 'index.html'].map((f) => [join(dir, f), readFileSync(join(dir, f), 'utf8')]);
    try {
      writeFileSync(files[0][0], files[0][1].replace(/const COMMIT = '[^']*';/, "const COMMIT = 'smoke-next';"));
      writeFileSync(files[1][0], files[1][1].replace('<head>', '<head>\n<meta name="smoke-deploy" content="next">'));
      await navigate(`${origin}/`);
      // (the page in front is still the deploy it started with)
      await waitFor('the update offered', `[...(window.smokeToasts || []), document.getElementById('toast').textContent].some((t) => t.includes('A new version of meditor is ready'))`, 20000);
      assert(!(await evaluate(`!!document.querySelector('meta[name="smoke-deploy"]')`)), 'the new deploy was served before it was taken');
      await evaluate(`document.querySelector('#toast button').click()`);
      await waitFor('the new deploy, reloaded into', `!!document.querySelector('meta[name="smoke-deploy"]') && document.readyState === 'complete'`, 15000);
      await waitFor('the page started', `!!document.querySelector('#preview [data-line], #preview .jb-frame')`);
      const keys = await evaluate(`caches.keys()`);
      assert(keys.includes('meditor-v5-smoke-next'), `the caches: ${keys}`);
    } finally {
      for (const [f, text] of files) writeFileSync(f, text);
    }
  }, ['service worker']);

  await check('service worker: a deploy that fails to start offers the next one at once; reloading lands on it', async () => {
    const files = Object.fromEntries(['sw.js', 'index.html', 'src/ui.js'].map((f) => [f, readFileSync(join(dir, f), 'utf8')]));
    const deploy = (commit, { ui = files['src/ui.js'], mark = '' } = {}) => {
      writeFileSync(join(dir, 'sw.js'), files['sw.js'].replace(/const COMMIT = '[^']*';/, `const COMMIT = '${commit}';`));
      writeFileSync(join(dir, 'src/ui.js'), ui);
      writeFileSync(join(dir, 'index.html'), mark ? files['index.html'].replace('<head>', `<head>\n<meta name="smoke-deploy" content="${mark}">`) : files['index.html']);
    };
    // (as waitFor, but the broken deploy's own exception is expected)
    const until = async (what, expression, ms = WAIT) => {
      const end = Date.now() + ms;
      for (;;) {
        expectProblems(/a broken deploy/);
        if (await evaluate(expression).catch(() => false)) return;
        if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
        await sleep(50);
      }
    };
    const go = async () => {
      await cdp.send('Page.navigate', { url: 'about:blank' });
      await cdp.send('Page.navigate', { url: `${origin}/` });
      await until('the page to load', `document.readyState === 'complete' && location.href === ${JSON.stringify(`${origin}/`)}`);
    };
    try {
      // a deploy whose ui.js throws as it is imported, taken as any update is
      deploy('smoke-broken', { ui: `throw new Error('smoke: a broken deploy');\n${files['src/ui.js']}` });
      await go();
      await until('the update offered', `[...(window.smokeToasts || []), document.getElementById('toast').textContent].some((t) => t.includes('A new version of meditor is ready'))`, 20000);
      await evaluate(`document.querySelector('#toast button').click()`);
      await until('the broken deploy, failing to start', `!document.getElementById('errNotice').hidden && document.getElementById('errText').textContent.includes('a broken deploy')`, 15000);
      await sleep(500);
      assert(await evaluate(`document.getElementById('errUpdate').hidden`), 'a newer version offered, with none deployed');
      // the fix deployed: the broken page, started again, offers it, and it takes over at once
      deploy('smoke-fixed', { mark: 'fixed' });
      await go();
      await until('the broken deploy again', `!document.getElementById('errNotice').hidden`);
      await until('the newer version offered', `!document.getElementById('errUpdate').hidden`, 20000);
      await evaluate(`document.getElementById('errUpdate').click()`);
      await until('the fixed deploy, started', `document.querySelector('meta[name="smoke-deploy"]')?.content === 'fixed' && !!document.querySelector('#preview [data-line], #preview .jb-frame')`, 15000);
      assert(await evaluate(`document.getElementById('errNotice').hidden`), 'the fixed deploy failed too');
      expectProblems(/a broken deploy/);
      // back from the back/forward cache with its deploy's cache gone: it reloads, rather than mix
      await evaluate(`(async () => {
        for (const k of await caches.keys()) if (k === 'meditor-v5-smoke-fixed') await caches.delete(k);
        window.smokeStale = true;
        dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
      })()`);
      await until('the page reloaded', `!window.smokeStale && document.readyState === 'complete'`, 10000);
    } finally {
      for (const [f, text] of Object.entries(files)) writeFileSync(join(dir, f), text);
    }
  }, ['service worker']);
}

try {
  await main();
} catch (e) {
  log(`FAIL setup: ${e?.stack || e}`);
  checks.push(['setup', false]);
  await screenshot('setup');
}
clearTimeout(globalTimer);
const failed = checks.filter(([, ok]) => !ok).length;
log(`\n${checks.length - failed} passed, ${failed} failed, in ${((Date.now() - T0) / 1000).toFixed(1)} s`);
process.exit(failed || !checks.length ? 1 : 0);
