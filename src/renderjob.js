// The preview's rendering as a job that can run anywhere: in the render worker
// (render-worker.js), or on the page when there is none. Pure (no DOM).
//
// A job is the document's text and the renderer's kind; its result is the HTML, cut into the
// page's top-level blocks (splitBlocks), so that the page can replace only the blocks an edit
// changed (diffBlocks) instead of laying out the whole page again at every keystroke.
//
// Links and images are left as the document wrote them: what they resolve to depends on the
// page (the repository's file list, pasted images not yet committed, a private repository's
// images fetched with the token), so the page resolves them once the HTML is back, as it does
// for raw HTML and GitHub's renderer anyway (fixRelative in src/ui/preview.js). Raw HTML in
// the document is sanitised by the renderers themselves (markdown.js, sanitizeHtml), wherever
// they run.

import { renderMarkdown } from './markdown.js';

// jimbeamer.js is big (a third of the page's code) and only decks need it, so it is not
// imported here: the page loads it when a deck is first rendered (loadJimbeamer), the render
// worker imports it outright and hands it over (useJimbeamer). A deck's job needs it loaded.
let jimbeamer = null;
let loading = null;

/** jimbeamer.js's exports, or null while it is not loaded. */
export const jimbeamerLoaded = () => jimbeamer;

/** Loads jimbeamer.js (once; again after a failure): a promise of its exports. */
export function loadJimbeamer() {
  if (jimbeamer) return Promise.resolve(jimbeamer);
  loading ??= import('./jimbeamer.js').then((m) => (jimbeamer = m), (e) => {
    loading = null;
    throw e;
  });
  return loading;
}

/** jimbeamer.js, imported by who runs the jobs (the render worker). */
export function useJimbeamer(m) {
  jimbeamer = m;
}

/**
 * @param {{kind: 'local'|'jimbeamer', text: string}} job
 * @returns {{html: string, blocks: Blocks|null}}
 */
export function renderJob({ kind, text }) {
  if (kind === 'jimbeamer' && !jimbeamer) throw new Error('jimbeamer.js is not loaded (loadJimbeamer)');
  const html = kind === 'jimbeamer' ? jimbeamer.renderDeck(text) : renderMarkdown(text);
  return { html, blocks: splitBlocks(html) };
}

// ---------------------------------------------------------------- blocks

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const FOREIGN = new Set(['math', 'svg']);
const TAG = /<(\/?)([a-zA-Z][^\s/>]*)(?:\s+[^\s"'>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*\s*(\/?)>/y;
const MAX_UNWRAP = 3;

/**
 * @typedef {{open: string, close: string, depth: number, chunks: string[], keys: string[],
 *            bases: number[]}} Blocks
 * The HTML is `open + chunks.join('') + close`. `depth` elements wrap the blocks (a deck's
 * `<div class="jb-deck">`, a document's two), their open tags in `open`. Each chunk is one
 * element and the text after it (the first one also the text before it). `bases[i]` is the
 * first source line a chunk names (its first data-line, or 0), and `keys[i]` the chunk with
 * every data-line counted from there: a block that only moved up or down in the source keeps
 * its key.
 */

/**
 * The HTML cut into its top-level blocks, or null where the browser could read it otherwise
 * (an element left open or closed twice in raw HTML, an element that closes another one
 * implicitly, `<div/>`): the page then replaces everything at once, as it reads it.
 * @returns {Blocks|null}
 */
export function splitBlocks(html) {
  let open = '';
  let close = '';
  let body = html;
  for (let depth = 0; ; depth++) {
    const top = topLevel(body);
    if (!top || !top.length) return null;
    const only = top.length === 1 && !body.slice(top[0].end).trim() && !body.slice(0, top[0].start).trim();
    if (only && top[0].inner && depth < MAX_UNWRAP) {
      const inner = body.slice(top[0].inner[0], top[0].inner[1]);
      const t = topLevel(inner);
      if (t && t.length) {
        open += body.slice(0, top[0].inner[0]);
        close = body.slice(top[0].inner[1]) + close;
        body = inner;
        continue;
      }
    }
    const chunks = top.map((el, i) => body.slice(i ? el.start : 0, i + 1 < top.length ? top[i + 1].start : body.length));
    const bases = [];
    const keys = chunks.map((c, i) => {
      const m = c.match(/ data-line="(\d+)"/);
      const base = m ? +m[1] : 0;
      bases[i] = base;
      return c.replace(/ data-line="(\d+)"/g, (_, n) => ` data-line="${n - base}"`);
    });
    return { open, close, depth, chunks, keys, bases };
  }
}

/**
 * The top-level elements of `html`: where each starts and ends, and its content (none for a
 * void element); null if the tags do not nest as written.
 */
function topLevel(html) {
  const out = [];
  const stack = []; // open elements: [name, start of their content]
  let foreign = 0;
  let i = html.indexOf('<');
  while (i >= 0) {
    if (html.startsWith('<!--', i)) {
      const e = html.indexOf('-->', i + 4);
      if (e < 0) return null;
      i = html.indexOf('<', e + 3);
      continue;
    }
    TAG.lastIndex = i;
    const m = TAG.exec(html);
    if (!m) {
      i = html.indexOf('<', i + 1);
      continue;
    }
    const end = TAG.lastIndex;
    const [, closing, rawName, selfClosing] = m;
    const name = rawName.toLowerCase();
    if (closing) {
      // only the innermost open element: anything else the browser would close implicitly
      if (!stack.length || stack[stack.length - 1][0] !== name) return null;
      const [, contentStart] = stack.pop();
      if (FOREIGN.has(name)) foreign--;
      if (!stack.length) {
        const el = out[out.length - 1];
        el.end = end;
        el.inner = [contentStart, i];
      }
    } else {
      if (!stack.length) out.push({ start: i, end, inner: null });
      if (VOID.has(name)) {
        // (no content, whether written <br> or <br/>)
      } else if (selfClosing) {
        if (!foreign) return null; // <div/> opens a div in HTML
      } else {
        stack.push([name, end]);
        if (FOREIGN.has(name)) foreign++;
      }
    }
    i = html.indexOf('<', end);
  }
  return stack.length ? null : out;
}

/**
 * Which blocks changed, by their keys: the old blocks [start, oldEnd) give way to the new
 * ones [start, newEnd); those before and after are kept (moved up or down, maybe).
 */
export function diffBlocks(oldKeys, newKeys) {
  const n = Math.min(oldKeys.length, newKeys.length);
  let start = 0;
  while (start < n && oldKeys[start] === newKeys[start]) start++;
  let tail = 0;
  while (tail < n - start && oldKeys[oldKeys.length - 1 - tail] === newKeys[newKeys.length - 1 - tail]) tail++;
  return { start, oldEnd: oldKeys.length - tail, newEnd: newKeys.length - tail };
}
