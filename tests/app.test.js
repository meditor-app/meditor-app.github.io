import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');
/** The page's styles, its three sheets in the cascade's order (app.css, deck.css, print.css), as one. */
const readCss = () => ['src/app.css', 'src/deck.css', 'src/print.css'].map(read).join('\n');
/** The page's code: src/ui.js and the modules in src/ui/. */
const readUi = () => ['src/ui.js', ...readdirSync(new URL('src/ui/', root)).filter((f) => f.endsWith('.js')).sort().map((f) => `src/ui/${f}`)]
  .map(read).join('\n');

test('the service worker keeps every module and stylesheet the page loads', () => {
  const sw = read('sw.js');
  for (const f of readdirSync(new URL('src/', root), { recursive: true })) {
    // (the fonts' licences are not the page's)
    if (statSync(new URL(`src/${f}`, root)).isDirectory() || f.endsWith('.txt')) continue;
    assert.ok(sw.includes(`'src/${f}'`), `sw.js SHELL is missing src/${f}`);
  }
});

test('the manifest is valid and its icons exist', () => {
  const m = JSON.parse(read('manifest.webmanifest'));
  assert.equal(m.display, 'standalone');
  assert.ok(m.icons.some((i) => i.sizes === '512x512' && i.purpose === 'maskable'));
  for (const i of m.icons) assert.ok(existsSync(new URL(i.src, root)), i.src);
});

test('the installed app opens Markdown files from the operating system', async () => {
  const m = JSON.parse(read('manifest.webmanifest'));
  const { LOCAL_TYPES, LOCAL_ACCEPT } = await import('../src/localfile.js');
  assert.equal(m.file_handlers.length, 1);
  const h = m.file_handlers[0];
  // the action must lie within the app's scope (or Chrome ignores the handler)
  const base = 'https://meditor-app.github.io/';
  assert.ok(new URL(h.action, base).href.startsWith(new URL(m.scope, base).href), h.action);
  // what the picker and the file input take, too
  const want = Object.assign({}, ...LOCAL_TYPES.map((t) => t.accept));
  assert.deepEqual(h.accept, want);
  for (const [mime, exts] of Object.entries(h.accept)) {
    assert.match(mime, /^[a-z]+\/[-+.a-z0-9]+$/, mime);
    for (const e of exts) assert.match(e, /^\.[a-z0-9]+$/, e);
  }
  assert.ok(h.accept['text/markdown'].includes('.jimd'));
  assert.equal(read('index.html').match(/id="localFile" accept="([^"]+)"/)[1], LOCAL_ACCEPT);
  // a file opened while meditor is open goes to that window (src/ui/localfiles.js)
  assert.equal([m.launch_handler.client_mode].flat()[0], 'focus-existing');
});

test('Pages publishes everything the page refers to', () => {
  const wf = read('.github/workflows/pages.yml');
  for (const f of ['index.html', 'manifest.webmanifest', 'sw.js', 'icons', 'src', 'meditor']) assert.match(wf, new RegExp(`cp -r .*\\b${f.replace('.', '\\.')}\\b`));
});

test('the Content Security Policy allows what the page needs and nothing inline', async () => {
  const html = read('index.html');
  const csp = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1];
  const dir = Object.fromEntries(csp.split(';').map((d) => d.trim().split(/\s+/)).map(([k, ...v]) => [k, v]));
  assert.deepEqual(dir['script-src'], ["'self'"]);
  assert.deepEqual(dir['style-src'], ["'self'"]);
  // the render worker (src/render-worker.js), started from the page's own origin
  assert.deepEqual(dir['worker-src'], ["'self'"]);
  assert.match(read('src/ui/preview.js'), /new Worker\(new URL\('\.\.\/render-worker\.js', import\.meta\.url\), \{ type: 'module' \}\)/);
  assert.deepEqual(dir['object-src'], ["'none'"]);
  const { GITHUB_APP } = await import('../src/config.js');
  for (const origin of ['https://api.github.com', new URL(GITHUB_APP.relay).origin]) {
    assert.ok(dir['connect-src'].includes(origin), `connect-src lacks ${origin}`);
  }
  // nothing inline for the policy to block
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/, 'inline <script>');
  assert.doesNotMatch(html, /\son[a-z]+=|\sstyle=|<style/i, 'inline handler or style');
});

test('the styles: the page\'s in app.css, a deck\'s in deck.css (linked when one is rendered), printing\'s in print.css', () => {
  const html = read('index.html');
  // app.css waited for; print.css not (media="print"), after it; deck.css not linked by the page
  const app = html.indexOf('<link rel="stylesheet" href="src/app.css">');
  const print = html.indexOf('<link rel="stylesheet" href="src/print.css" media="print" id="printCss">');
  assert.ok(app > 0 && print > app, 'index.html links app.css, then print.css for print');
  assert.doesNotMatch(html, /<link[^>]*deck\.css/);
  // deck.css goes in before print.css, so that the cascade's order is app, deck, print
  const preview = read('src/ui/preview.js');
  assert.match(preview, /link\.href = 'src\/deck\.css';/);
  assert.match(preview, /document\.head\.insertBefore\(link, \$\('printCss'\)\);/);
  // what is in which: every rule of deck.css is a jimbeamer one (or its fonts), none of app.css's
  const uncomment = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
  const selectorsOf = (css) => [...uncomment(css).matchAll(/([^{};]+)\{[^{}]*\}/g)].map((m) => m[1].trim());
  for (const sel of selectorsOf(read('src/deck.css'))) assert.ok(/jb-|^@font-face$/.test(sel) || /^(from|to|\d+%)$/.test(sel), `in deck.css: ${sel}`);
  for (const sel of selectorsOf(read('src/app.css'))) {
    assert.ok(!/\.jb-/.test(sel) || sel.split(',').some((x) => !/\.jb-/.test(x)), `a deck's rule in app.css: ${sel}`);
  }
  assert.doesNotMatch(uncomment(read('src/app.css')), /@media print|JB Latin Modern/);
  // print.css: printing only, also when it is read as part of all the styles (src/export.js)
  const p = uncomment(read('src/print.css')).trim();
  for (const block of p.split(/\n(?=@)/)) assert.match(block, /^@(media print \{|page \w+ \{)/, block.slice(0, 60));
});

test('the scroller of the preview is laid out apart from its content, except in print', () => {
  // a patched block is laid out again alone, not the whole page (src/ui/preview.js); printed,
  // the page has the height of its content
  const css = readCss().replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(css, /\n\.previewscroll \{[^}]*contain: strict;/);
  const print = css.slice(css.indexOf('@media print'));
  assert.match(print, /\.previewscroll \{[^}]*contain: none;/);
});

test('maths inherits no text-align but its table cells\' own (Safari aligns every token by it)', () => {
  // WebKit lays out <mi>, <mo>, <mrow> … as blocks and aligns each by the text-align it
  // inherits: an aligned cell's -webkit-right spread `QubitPos_F` into `QubitPo  s _F` and
  // pushed the column over the next one
  const css = readCss().replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(css, /\n\.markdown-body math, \.markdown-body math \* \{ text-align: start; \}/);
  const reset = css.indexOf('.markdown-body math, .markdown-body math * {');
  for (const a of ['left', 'right', 'center']) {
    // (more specific than the reset, so the cell itself keeps its alignment for Chrome)
    const rule = `.markdown-body math mtd.tex-${a} { text-align: ${a}; text-align: -webkit-${a}; }`;
    assert.ok(css.includes(rule), rule);
    assert.ok(css.indexOf(rule) > reset, `${rule} before the reset`);
  }
});

test('whatever lays out the source text is set on its highlighted copy too', () => {
  // the coloured copy lies under the textarea and must place every character alike
  // (src/ui/highlighting.js), also where a media query changes the textarea, as on phones
  const css = readCss().replace(/\/\*[\s\S]*?\*\//g, '');
  const layout = /(^|;|\{)\s*(font(-size|-family)?|line-height|padding(-\w+)?|letter-spacing|word-spacing|tab-size|white-space|overflow-wrap|word-break)\s*:/;
  let checked = 0;
  for (const [, selectors, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const list = selectors.split(',').map((s) => s.trim());
    if (!list.includes('.src') || !layout.test(body)) continue;
    assert.ok(list.includes('.srchltext'), `"${list.join(', ')}" lays out .src but not .srchltext`);
    checked++;
  }
  assert.ok(checked >= 3, `found only ${checked} rules`);
});

/**
 * Runs sw.js in a sandbox registered at `scope`, with a network that answers every page (until
 * `offline()`, or `stall()`: it never answers). Returns its cache, the cache modes of the
 * requests it sent (`modes`: url -> mode), and a function that navigates to a URL.
 */
async function serviceWorker(scope) {
  const { runInNewContext } = await import('node:vm');
  const handlers = {};
  const cache = new Map(); // url -> body
  const modes = new Map();
  const caches = {
    open: async () => ({
      put: async (req, res) => { cache.set(req.url, await res.text()); },
      addAll: async (reqs) => {
        for (const r of reqs) {
          modes.set(r.url, r.cache);
          cache.set(r.url, `shell ${new URL(r.url).pathname}`);
        }
      },
    }),
    match: async (req, { ignoreSearch } = {}) => {
      const u = new URL(req.url);
      if (ignoreSearch) u.search = '';
      return cache.has(u.href) ? new Response(cache.get(u.href)) : undefined;
    },
    keys: async () => [],
    delete: async () => true,
  };
  let online = true;
  let stalled = false;
  const fetch = async (req, init) => {
    if (!online) throw new TypeError('offline');
    if (stalled) return new Promise(() => {});
    modes.set(req.url, init?.cache);
    return new Response(`page ${new URL(req.url).pathname}`, { status: 200 });
  };
  const self = {
    location: new URL(scope),
    registration: { scope },
    clients: { claim: async () => {} },
    skipWaiting: async () => {},
    addEventListener: (type, f) => { handlers[type] = f; },
  };
  // (no waiting for the network that stalls)
  const soon = (f) => setTimeout(f, 0);
  runInNewContext(read('sw.js'), { self, caches, fetch, Request, Response, URL, Promise, setTimeout: soon, clearTimeout });
  const wait = [];
  handlers.install({ waitUntil: (p) => wait.push(p) });
  await Promise.all(wait);
  async function navigate(url) {
    let answer = null;
    const kept = [];
    handlers.fetch({ request: { url, method: 'GET', mode: 'navigate' }, respondWith: (p) => { answer = p; }, waitUntil: (p) => kept.push(p) });
    // not answered by the worker: the browser asks the network itself
    const res = await (answer ?? fetch({ url })).catch(() => Response.error());
    if (!stalled) await Promise.all(kept); // (the cache written, as the worker waits for it)
    return res.type === 'error' ? null : res.text();
  }
  return { cache, modes, navigate, offline: () => { online = false; }, stall: () => { stalled = true; } };
}

test('the service worker keeps only the app itself as the page to start offline', async () => {
  // #32: opening the old /meditor/ address (a forwarding page) replaced the cached app, so the
  // installed app showed "meditor has moved" offline and reloaded forever
  const sw = await serviceWorker('https://meditor-app.github.io/');
  assert.equal(await sw.navigate('https://meditor-app.github.io/?code=c&state=s'), 'page /');
  assert.equal(await sw.navigate('https://meditor-app.github.io/meditor/#repo=a/b'), 'page /meditor/');
  assert.equal(await sw.navigate('https://meditor-app.github.io/icons/icon.svg'), 'page /icons/icon.svg');
  assert.equal(sw.cache.get('https://meditor-app.github.io/'), 'page /');
  assert.ok(!sw.cache.has('https://meditor-app.github.io/meditor/'));
  await sw.navigate('https://meditor-app.github.io/index.html');
  assert.equal(sw.cache.get('https://meditor-app.github.io/'), 'page /index.html');
  sw.offline();
  assert.equal(await sw.navigate('https://meditor-app.github.io/?x=1#repo=a/b'), 'page /index.html');
  assert.equal(await sw.navigate('https://meditor-app.github.io/meditor/'), null);
});

test('the service worker fetches past the HTTP cache, into a cache of each deploy\'s own; a stalled network shows the copy', async () => {
  // #127: the browser keeps Pages' files for 10 minutes, so a new worker could cache the
  // previous deploy's modules beside the new ones, and an offline start mix them
  const sw = await serviceWorker('https://meditor-app.github.io/');
  assert.equal(sw.modes.get('https://meditor-app.github.io/src/vim.js'), 'reload');
  assert.equal(sw.cache.get('https://meditor-app.github.io/src/vim.js'), 'shell /src/vim.js');
  assert.equal(await sw.navigate('https://meditor-app.github.io/'), 'page /');
  assert.equal(sw.modes.get('https://meditor-app.github.io/'), 'no-cache');
  assert.equal(sw.cache.get('https://meditor-app.github.io/'), 'page /');
  sw.stall();
  assert.equal(await sw.navigate('https://meditor-app.github.io/?x=1'), 'page /');
  // the cache is named after the commit deployed, which pages.yml stamps into sw.js
  assert.match(read('sw.js'), /const CACHE = 'meditor-v\d+-__MEDITOR_COMMIT__';/);
  assert.match(read('.github/workflows/pages.yml'), /sed -i "s\/__MEDITOR_COMMIT__\/.*_site\/sw\.js/);
});

test('an edit of meditor\'s own is followed up once, not again by the input event it fires', () => {
  // #128: execCommand('insertText') fires 'input' at once, so onInput ran the after-edit work
  // (undo, draft, highlighting, find, counts) and applyEdit then ran it again
  const ed = read('src/ui/editor.js');
  const onInput = ed.slice(ed.indexOf('export function onInput('), ed.indexOf('\n}\n', ed.indexOf('export function onInput(')));
  assert.match(onInput, /^\s*if \(ownEdit\) return;/m);
  assert.ok(onInput.indexOf('if (ownEdit) return;') < onInput.indexOf('onTextChanged()'));
  const apply = ed.slice(ed.indexOf('export function applyEdit('), ed.indexOf('\n}\n', ed.indexOf('export function applyEdit(')));
  assert.match(apply, /ownEdit = true;[\s\S]*execCommand[\s\S]*ownEdit = false;[\s\S]*drafts\.edit\(\);\s*onTextChanged\(\);\s*$/);
});

test('package.json asks for a Node that has what the code uses', () => {
  // src/auth.js uses the global `crypto` (Web Crypto), which Node has without a flag from 19 on
  const pkg = JSON.parse(read('package.json'));
  const min = Number(pkg.engines.node.match(/^>=\s*(\d+)/)[1]);
  assert.ok(min >= 20, `engines.node is ${pkg.engines.node}`);
  assert.match(read('src/auth.js'), /\bcrypto\.getRandomValues/);
});

// ---- accessibility (#33)

/** The colour tokens of one rule of app.css, by its exact selector. */
function tokens(css, selector) {
  const at = css.indexOf(`${selector} {`);
  assert.ok(at >= 0, `no rule ${selector}`);
  const body = css.slice(at, css.indexOf('}', at));
  return Object.fromEntries([...body.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})\s*;/gi)].map(([, k, v]) => [k, v.toLowerCase()]));
}

/** WCAG 2 contrast ratio of two #rrggbb colours. */
function contrast(a, b) {
  const lum = (hex) => {
    const [r, g, bl] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

test('the contrast formula gives the known ratios', () => {
  assert.equal(contrast('#000000', '#ffffff'), 21);
  assert.equal(contrast('#777777', '#777777'), 1);
  assert.equal(contrast('#767676', '#ffffff').toFixed(2), '4.54'); // the classic lightest AA grey
});

test('jimbeamer slides are drawn in the light theme, in the dark one too (white, like the PDF); documents in the theme', () => {
  const css = readCss().replace(/\/\*[\s\S]*?\*\//g, '');
  assert.deepEqual(tokens(css, '.markdown-body .jb-deck .jb-frame'), tokens(css, ':root'));
  assert.match(css, /\n\.markdown-body \.jb-deck \.jb-frame \{\s*color-scheme: light;/);
  // a document is shown as Markdown is: no colours, background or sheet of its own
  for (const [sel, body] of css.matchAll(/([^{}]*\.jb-(?:doc|paper)\b[^{}]*)\{([^}]*)\}/g)) {
    if (/@page|page:/.test(sel + body)) continue;
    assert.doesNotMatch(body, /--(?:plate|ink|paper)\s*:|color-scheme|background:\s*var\(--plate\)|box-shadow|max-width/, sel.trim());
  }
});

test('the page prints in the light theme, in the dark one too', () => {
  const css = readCss().replace(/\/\*[\s\S]*?\*\//g, '');
  const print = css.slice(css.lastIndexOf('@media print'));
  assert.deepEqual(tokens(print, ':root:is([data-theme], :not([data-theme]))'), tokens(css, ':root'));
  assert.match(print, /:root:is\(\[data-theme\], :not\(\[data-theme\]\)\) \{\s*color-scheme: light;/);
  // after the dark rules, so that it wins over them (same specificity)
  assert.ok(css.lastIndexOf('@media print') > css.lastIndexOf('[data-theme="dark"]'));
});

test('every text colour reaches WCAG AA (4.5:1) on the grounds it is used on, in both themes', () => {
  const css = readCss().replace(/\/\*[\s\S]*?\*\//g, '');
  const light = tokens(css, ':root');
  const dark = tokens(css, ':root[data-theme="dark"]');
  // the dark theme is written twice: chosen with ◐, and the system's when none is chosen
  assert.deepEqual(tokens(css, ':root:not([data-theme="light"])'), dark);

  // text token → the backgrounds it is written on (see app.css): --paper the page and status
  // bar, --panel the file list, pane heads and dialogs, --plate the panes, lists and inputs,
  // --code-bg code in the preview, --accent-soft the open file and hovered rows
  const everywhere = ['paper', 'panel', 'plate', 'code-bg', 'accent-soft'];
  const content = ['panel', 'plate', 'code-bg']; // the preview, the highlighted source, dialogs
  const used = {
    'ink': everywhere,
    'ink-soft': everywhere,
    'ink-faint': everywhere,
    'link': ['paper', 'panel', 'plate'],
    'accent': ['paper', 'panel', 'plate'],
    'bad': ['paper', ...content],
    'good': content,
    'note': content,
    'tip': content,
    'important': content,
    'warning': content,
    'caution': content,
  };
  const failures = [];
  for (const [name, theme] of [['light', light], ['dark', dark]]) {
    for (const [fg, grounds] of Object.entries(used)) {
      for (const bg of grounds) {
        assert.ok(theme[fg] && theme[bg], `${name}: --${fg} or --${bg} missing`);
        const r = contrast(theme[fg], theme[bg]);
        if (r < 4.5) failures.push(`${name}: --${fg} ${theme[fg]} on --${bg} ${theme[bg]} is ${r.toFixed(2)}:1`);
      }
    }
  }
  assert.deepEqual(failures, []);
});

test('a chosen theme is remembered, set before boot, and draws native controls in it too', () => {
  const css = readCss().replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(css, /:root\[data-theme="light"\]\s*\{[^}]*color-scheme:\s*light\s*;/);
  assert.match(css, /:root\[data-theme="dark"\]\s*\{[^}]*color-scheme:\s*dark\s*;/);
  const ui = read('src/ui/view.js');
  const at = ui.indexOf('function savePrefs()');
  assert.match(ui.slice(at, ui.indexOf('\n}\n', at)), /\btheme\b/, 'savePrefs does not keep the theme');
  // read back and applied at the top level of the module (src/ui.js imports it), not in boot() or later
  assert.match(read('src/ui.js'), /^import \{[^}]*\} from '\.\/ui\/view\.js';$/m);
  const top = ui.slice(0, ui.search(/\n(export )?(async )?function /));
  assert.match(top, /store\.get\(K\.prefs[^)]*\)\?\.theme/);
  assert.match(top, /^if \(theme\) document\.documentElement\.dataset\.theme = theme;$/m);
  // and the module is fetched from <head>, not after the body has been read
  const html = read('index.html');
  assert.ok(html.indexOf('src="src/main.js"') < html.indexOf('</head>'));
});

/** A small HTML parser, enough for index.html: elements with attributes, children and text. */
function parseHtml(html) {
  const VOID = new Set(['meta', 'link', 'input', 'img', 'br', 'hr', 'source', 'wbr']);
  const root = { tag: '#root', attrs: {}, children: [], parent: null };
  let cur = root;
  const decode = (t) => t.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  for (const m of html.matchAll(/<!--[\s\S]*?-->|<!doctype[^>]*>|<(\/?)([a-z][\w-]*)((?:\s+[\w:-]+(?:="[^"]*")?)*)\s*\/?>|[^<]+/gi)) {
    if (m[0].startsWith('<!')) continue;
    if (!m[2]) { cur.children.push({ text: decode(m[0]) }); continue; }
    const tag = m[2].toLowerCase();
    if (m[1]) {
      let n = cur;
      while (n !== root && n.tag !== tag) n = n.parent;
      assert.ok(n !== root, `unmatched </${tag}>`);
      cur = n.parent;
      continue;
    }
    const attrs = Object.fromEntries([...m[3].matchAll(/([\w:-]+)(?:="([^"]*)")?/g)].map(([, k, v]) => [k.toLowerCase(), decode(v ?? '')]));
    const el = { tag, attrs, children: [], parent: cur };
    cur.children.push(el);
    if (!VOID.has(tag)) cur = el;
  }
  return root;
}

function* walk(n) {
  for (const c of n.children || []) { yield c; yield* walk(c); }
}
/** The text a screen reader reads from an element's content (aria-hidden parts left out). */
const textOf = (n) => (n.text ?? (n.attrs['aria-hidden'] === 'true' ? '' : n.children.map(textOf).join(''))).replace(/\s+/g, ' ');
/** Words, not just symbols such as ◐ ↻ ☐ or "1.", which are read by their Unicode names. */
const words = (t) => /\p{L}{2,}/u.test(t);
const labelable = (n) => ['button', 'select', 'textarea', 'meter', 'output', 'progress'].includes(n.tag)
  || (n.tag === 'input' && n.attrs.type !== 'hidden');

test('every button, input and select in index.html has a spoken name', () => {
  const doc = parseHtml(read('index.html'));
  const all = [...walk(doc)].filter((n) => n.tag);
  const byFor = new Map(all.filter((n) => n.tag === 'label' && n.attrs.for).map((n) => [n.attrs.for, n]));
  const nameOf = (el) => {
    if (el.attrs['aria-label']?.trim()) return el.attrs['aria-label'];
    if (el.attrs['aria-labelledby']) return el.attrs['aria-labelledby'];
    if (el.tag === 'button' && words(textOf(el))) return textOf(el);
    // a <label for> it, or the <label> around it if it is the first control in there (a label
    // labels only that one): the label's own text, without the controls in it
    let label = el.attrs.id && byFor.get(el.attrs.id);
    for (let p = el.parent; !label && p; p = p.parent) {
      if (p.tag === 'label') {
        if ([...walk(p)].find((n) => n.tag && labelable(n)) === el) label = p;
        break;
      }
    }
    const own = (n) => (n.text ?? (labelable(n) ? '' : n.children.map(own).join('')));
    if (label && words(own(label))) return own(label);
    // a tooltip names a control only when nothing else does: not a button showing a symbol
    if (el.attrs.title && !(el.tag === 'button' && textOf(el).trim())) return el.attrs.title;
    return '';
  };
  const controls = all.filter(labelable);
  assert.ok(controls.length > 50, `found only ${controls.length} controls`);
  const unnamed = controls.filter((n) => !words(nameOf(n)))
    .map((n) => `<${n.tag}${n.attrs.id ? ` id="${n.attrs.id}"` : ''}${n.attrs['data-cmd'] ? ` data-cmd="${n.attrs['data-cmd']}"` : ''}>${textOf(n).trim()}`);
  assert.deepEqual(unnamed, []);
});

test('the welcome text and the first tooltips say what the page shows, on any screen (#130)', () => {
  const welcome = read('src/ui/document.js').match(/export const WELCOME = `([\s\S]*?)`;/)[1];
  const html = read('index.html');
  // the buttons it names (**open…**, **commit…**) read so in the toolbar
  const named = [...welcome.matchAll(/\*\*([^*]+…)\*\*/g)].map((m) => m[1]);
  assert.ok(named.length >= 2, named.join(', '));
  for (const b of named) assert.ok(html.includes(`>${b}</button>`), `no toolbar button reads ${b}`);
  // a phone shows one panel: nothing on the left or the right
  assert.doesNotMatch(welcome, /\b(?:on|to) the (?:left|right)\b/);
  // the sign-in button, before boot, as src/ui/account.js titles it: the GitHub App's, not a token's
  assert.match(html, /<button id="account" type="button" title="sign in to GitHub">/);
  assert.match(read('src/ui/account.js'), /b\.title = 'sign in to GitHub';/);
});

test('a toast is a status, an alert only for a failure (#130)', () => {
  assert.match(read('index.html'), /<div id="toast" class="toast" role="status" hidden><\/div>/);
  const ui = readUi();
  assert.match(ui, /export function toast\(html, ms = 4000, \{ action = null, error = false \} = \{\}\)/);
  assert.match(ui, /t\.setAttribute\('role', error \? 'alert' : 'status'\)/);
  // (an action goes in the options: a third argument that is an array is the old way)
  assert.doesNotMatch(ui, /\btoast\([^;]*?, \d+, \[/);
  assert.ok((ui.match(/\{ error: true \}/g) || []).length >= 10);
});

test('the file list does not claim to be a tree that it is not', () => {
  // role="tree" promises treeitems, groups and arrow keys; the list is plain buttons instead
  const ui = readUi();
  const html = read('index.html');
  if (/role="tree"/.test(html)) assert.match(ui, /treeitem/);
  assert.match(html, /<nav id="tree" class="tree" aria-label="[^"]+">/);
  // its glyphs (▤ ▸ ▾ ●) are not read out, and the rename and delete buttons say what they do
  assert.match(ui, /<span class="ic" aria-hidden="true">▤<\/span>/);
  assert.match(ui, /<span class="ic" aria-hidden="true">\$\{isOpen/);
  assert.match(ui, /a\.setAttribute\('aria-label', a\.title\)/);
  assert.match(ui, /forget\.setAttribute\('aria-label'/);
});

test('the page carries the commit it was deployed from, stamped by pages.yml', async () => {
  const html = read('index.html');
  assert.match(html, /id="build"[^>]*data-sha="__MEDITOR_COMMIT__"[^>]*data-date="__MEDITOR_DATE__"/);
  const wf = read('.github/workflows/pages.yml');
  assert.match(wf, /sed -i "s\/__MEDITOR_COMMIT__\/\$\{GITHUB_SHA:-\}\/g; s\/__MEDITOR_DATE__\//);
  assert.match(wf, /_site\/index\.html/);
  const { buildLabel } = await import('../src/config.js');
  const sha = '2e075e66ebf74512df7a7a18b77fb54556e789f9';
  assert.deepEqual(buildLabel(sha, '2026-12-03'), {
    text: '2e075e6 · 2026-12-03',
    title: `meditor as deployed from commit ${sha} of 2026-12-03`,
    href: `https://github.com/meditor-app/meditor-app.github.io/commit/${sha}`,
  });
  assert.equal(buildLabel(sha, '').text, '2e075e6');
  for (const [s, d] of [['__MEDITOR_COMMIT__', '__MEDITOR_DATE__'], ['', ''], [undefined, undefined], ['<b>', 'x']]) {
    assert.deepEqual(buildLabel(s, d), { text: 'dev build', title: 'meditor served from a checkout, not deployed from a commit', href: null });
  }
});
