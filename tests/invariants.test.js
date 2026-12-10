// The project's hard rules (CLAUDE.md) that a reading of the files can check (#35): only
// src/ui.js and src/ui/ touch the DOM; every import names a file and exports that exist; and
// every pure module loads in node, with no DOM.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'src');

const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : e.name.endsWith('.js') ? [join(dir, e.name)] : []));
const FILES = walk(SRC);
const rel = (f) => relative(ROOT, f);
const isUi = (f) => /^src\/(ui\.js|main\.js|ui\/)/.test(rel(f));

/**
 * The code of a module with its comments, strings and regular expressions blanked out (each
 * character a space, newlines kept), so that words in them are not taken for code. The
 * expressions inside a template's ${…} stay code.
 */
export function codeOnly(src) {
  const out = src.split('');
  const blank = (a, b) => { for (let k = a; k < b; k++) if (out[k] !== '\n') out[k] = ' '; };
  const stack = []; // open template literals: the depth of braces at each ${
  let depth = 0;
  let i = 0;
  let prev = ''; // the last character of code that was not a space: does a / start a regex?
  const regexCan = () => prev === '' || /[(,=:[!&|?{};+\-*%<>~^]/.test(prev) || /\b(return|typeof|case|in|of|delete|void|throw|new|do|else|yield|await)$/.test(src.slice(Math.max(0, i - 12), i).trimEnd());
  const template = () => { // from just inside a ` (or after a }), to its end or a ${
    const a = i;
    while (i < src.length && src[i] !== '`') {
      if (src[i] === '\\') { i += 2; continue; }
      if (src[i] === '$' && src[i + 1] === '{') { blank(a, i); i += 2; stack.push(depth); depth = 0; prev = '{'; return; }
      i++;
    }
    blank(a, i); i++; prev = 'x';
  };
  while (i < src.length) {
    const c = src[i];
    const d = src[i + 1];
    if (c === '/' && d === '/') { const a = i; while (i < src.length && src[i] !== '\n') i++; blank(a, i); continue; }
    if (c === '/' && d === '*') { const a = i; i = src.indexOf('*/', i + 2); i = i < 0 ? src.length : i + 2; blank(a, i); continue; }
    if (c === '"' || c === "'") {
      const a = i++;
      while (i < src.length && src[i] !== c && src[i] !== '\n') i += src[i] === '\\' ? 2 : 1;
      blank(a + 1, i); i++; prev = 'x'; continue;
    }
    if (c === '`') { i++; template(); continue; }
    if (c === '/' && regexCan()) {
      const a = i++;
      let cls = false;
      while (i < src.length && src[i] !== '\n' && (cls || src[i] !== '/')) {
        if (src[i] === '\\') i++;
        else if (src[i] === '[') cls = true;
        else if (src[i] === ']') cls = false;
        i++;
      }
      i++;
      while (/[a-z]/.test(src[i] || '')) i++;
      blank(a, i); prev = 'x'; continue;
    }
    if (c === '{') depth++;
    if (c === '}') {
      if (depth === 0 && stack.length) { depth = stack.pop(); i++; template(); continue; }
      depth--;
    }
    if (!/\s/.test(c)) prev = c;
    i++;
  }
  return out.join('');
}

// what only a page has: its document, window, storage, layout and events
const DOM = ['document', 'window', 'localStorage', 'sessionStorage', 'navigator', 'location', 'history',
  'HTMLElement', 'Element', 'DOMParser', 'MutationObserver', 'ResizeObserver', 'IntersectionObserver',
  'requestAnimationFrame', 'getComputedStyle', 'matchMedia', 'customElements', 'addEventListener',
  'innerHTML', 'outerHTML', 'insertAdjacentHTML', 'getElementById', 'querySelector', 'querySelectorAll', 'createElement'];

/**
 * The DOM words a module uses as code: [{line, word}]. A property of something else
 * (`x.history`) or a key (`history:`) is not one, `globalThis.x` is, unless it only looks
 * whether there is one (`globalThis.navigator?.locks ?? null`: a default the page passes in).
 */
export function domUses(src) {
  const code = codeOnly(src);
  const found = [];
  const re = new RegExp(`(?<![\\w$])(${DOM.join('|')})(?![\\w$])`, 'g');
  for (const m of code.matchAll(re)) {
    const before = code.slice(0, m.index);
    const after = code.slice(m.index + m[1].length);
    const member = /(?<!globalThis|self)\??\.\s*$/.test(before) || /globalThis\??\.\s*$/.test(before) && /^\?\./.test(after);
    const key = /^\s*:/.test(after) && /[{,]\s*$/.test(before);
    const named = /\b(?:const|let|var|function|class)\s+$/.test(before) || /^\s*[=(]/.test(after) && /[,(]\s*$/.test(before);
    // innerHTML and the like are DOM wherever they are, as members too
    const always = /^(innerHTML|outerHTML|insertAdjacentHTML|getElementById|querySelector|querySelectorAll|createElement|addEventListener)$/.test(m[1]);
    if (always ? !key : !member && !key && !named) found.push({ line: before.split('\n').length, word: m[1] });
  }
  return found;
}

test('codeOnly blanks comments, strings and regexes, and keeps the code in ${…}', () => {
  const src = "const a = 'document'; // window\nconst r = /window/g; /* location */ x = `navigator ${document.title} ${{ a: 1 }.a} location`;\nreturn /\\/document/.test(y) / 2;";
  const code = codeOnly(src);
  assert.equal(code.length, src.length);
  assert.deepEqual(domUses(src).map((u) => u.word), ['document']);
  assert.match(code, /\$\{document\.title\}/.test(code) ? /x/ : /document\.title/);
  assert.doesNotMatch(code, /window|location|navigator/);
  assert.match(code, /\) \/ 2;$/);
  assert.deepEqual(domUses('a.history.push(1); f({ location: 1 }); const x = globalThis.navigator?.locks; let window = 1; globalThis.document.title; el.innerHTML = s;').map((u) => u.word), ['document', 'innerHTML']);
});

test('only src/ui.js, src/main.js and src/ui/ touch the DOM (the render worker: below)', () => {
  const bad = [];
  for (const f of FILES.filter((f) => !isUi(f) && !f.endsWith('render-worker.js'))) {
    for (const u of domUses(readFileSync(f, 'utf8'))) bad.push(`${rel(f)}:${u.line} ${u.word}`);
  }
  assert.deepEqual(bad, [], 'DOM used outside src/ui/: move it there, or pass what it needs in');
});

/** The relative imports of a module: [{line, spec, names}] (names: null for import * or a dynamic import). */
export function importsOf(src) {
  const code = codeOnly(src);
  const out = [];
  // the specifier is a string, blanked in `code`: take it from the source at the same place
  const re = /\b(import|export)\s*(?:([\w$\s{},*]*?)\s*from\s*)?(['"])|\bimport\s*\(\s*(['"`])/g;
  for (const m of code.matchAll(re)) {
    const q = m.index + m[0].length - 1;
    const end = src.indexOf(src[q], q + 1);
    const spec = src.slice(q + 1, end);
    if (!/^\.\.?\//.test(spec)) continue;
    let names = null;
    const clause = m[2] && /\{([^}]*)\}/.exec(m[2]);
    if (clause) names = clause[1].split(',').map((s) => s.trim().split(/\s+as\s+/)[0]).filter(Boolean);
    if (m[2] && !/[{*]/.test(m[2]) && m[1] === 'import') names = ['default'];
    out.push({ line: code.slice(0, m.index).split('\n').length, spec, names });
  }
  return out;
}

/** The names a module exports. */
export function exportsOf(src) {
  const code = codeOnly(src);
  const names = new Set();
  for (const m of code.matchAll(/\bexport\s+(?:async\s+)?(?:function\s*\*?|class|const|let|var)\s+([\w$]+)/g)) names.add(m[1]);
  for (const m of code.matchAll(/\bexport\s+(?:const|let|var)\s*\{([^}]*)\}/g)) for (const n of m[1].split(',')) names.add(n.trim().split(/\s*:\s*/).pop());
  for (const m of code.matchAll(/\bexport\s*\{([^}]*)\}/g)) for (const n of m[1].split(',')) if (n.trim()) names.add(n.trim().split(/\s+as\s+/).pop());
  if (/\bexport\s+default\b/.test(code)) names.add('default');
  return names;
}

test('every import names a file that exists, and names it exports', () => {
  const bad = [];
  const exp = new Map();
  for (const f of FILES) {
    for (const { line, spec, names } of importsOf(readFileSync(f, 'utf8'))) {
      const target = resolve(dirname(f), spec);
      if (!existsSync(target)) { bad.push(`${rel(f)}:${line} ${spec}: no such file`); continue; }
      if (!names || !target.endsWith('.js')) continue;
      if (!exp.has(target)) exp.set(target, exportsOf(readFileSync(target, 'utf8')));
      for (const n of names) if (!exp.get(target).has(n)) bad.push(`${rel(f)}:${line} ${spec} exports no ${n}`);
    }
  }
  // and the modules index.html loads
  const html = readFileSync(join(ROOT, 'index.html'), 'utf8');
  for (const m of html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)) if (!existsSync(join(ROOT, m[1]))) bad.push(`index.html: ${m[1]}: no such file`);
  assert.deepEqual(bad, []);
});

test('the import checks see what they should', () => {
  const src = "import { a, b as c } from './x.js';\nimport d from \"../y.js\";\nimport * as e from './z.js';\nexport { f } from './w.js';\nconst g = await import('./v.js');\nimport 'node:fs';\n// import { h } from './no.js'";
  assert.deepEqual(importsOf(src), [
    { line: 1, spec: './x.js', names: ['a', 'b'] },
    { line: 2, spec: '../y.js', names: ['default'] },
    { line: 3, spec: './z.js', names: null },
    { line: 4, spec: './w.js', names: ['f'] },
    { line: 5, spec: './v.js', names: null },
  ]);
  assert.deepEqual([...exportsOf('export function a() {}\nexport async function b() {}\nexport const c = 1, x = 2;\nexport class D {}\nexport { e, f as g };\nexport default 1;\n// export const no = 1')].sort(),
    ['D', 'a', 'b', 'c', 'default', 'e', 'g']);
});

test('every pure module loads in node, where there is no DOM', async () => {
  assert.equal(typeof globalThis.document, 'undefined');
  const pure = FILES.filter((f) => !isUi(f) && !f.endsWith('render-worker.js'));
  assert.ok(pure.length > 40, `${pure.length} pure modules`);
  const failed = [];
  for (const f of pure) {
    try { await import(pathToFileURL(f).href); } catch (e) { failed.push(`${rel(f)}: ${e.message}`); }
  }
  assert.deepEqual(failed, []);
});

test('the render worker imports only pure modules', () => {
  const f = join(SRC, 'render-worker.js');
  const specs = importsOf(readFileSync(f, 'utf8')).map((i) => rel(resolve(dirname(f), i.spec)));
  assert.ok(specs.length > 0);
  assert.deepEqual(specs.filter((s) => !/^src\/[^/]+\.js$/.test(s) || /^src\/(ui|main)\.js$/.test(s)), []);
  // (a worker has `self` and its events, not a page)
  assert.deepEqual(domUses(readFileSync(f, 'utf8')).filter((u) => u.word !== 'addEventListener'), []);
});
