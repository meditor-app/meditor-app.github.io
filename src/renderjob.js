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
//
// Where it runs, it keeps what it rendered of the last few documents: the next job of one
// renders only the sections (a deck: the frames) that an edit changed, and takes the others
// from there (#132). The HTML is the same as rendering it all.

import { renderMarkdown, BlockCache } from './markdown.js';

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

// latex.js (a .tex file's renderer) is loaded the same way: by the page when a LaTeX file is
// first rendered (loadLatex), by the render worker at once (useLatex).
let latex = null;
let loadingLatex = null;

/** latex.js's exports, or null while it is not loaded. */
export const latexLoaded = () => latex;

/** Loads latex.js (once; again after a failure): a promise of its exports. */
export function loadLatex() {
  if (latex) return Promise.resolve(latex);
  loadingLatex ??= import('./latex.js').then((m) => (latex = m), (e) => {
    loadingLatex = null;
    throw e;
  });
  return loadingLatex;
}

/** latex.js, imported by who runs the jobs (the render worker). */
export function useLatex(m) {
  latex = m;
}

// tikz.js (TikZ pictures in a LaTeX file, drawn as SVG) the same way, by the page only when a
// LaTeX file it renders has a picture (wantsTikz); without it, latex.js shows a placeholder.
let tikz = null;
let loadingTikz = null;

/** tikz.js's exports, or null while it is not loaded. */
export const tikzLoaded = () => tikz;

/** Loads tikz.js (once; again after a failure): a promise of its exports. */
export function loadTikz() {
  if (tikz) return Promise.resolve(tikz);
  loadingTikz ??= import('./tikz.js').then((m) => (tikz = m), (e) => {
    loadingTikz = null;
    throw e;
  });
  return loadingTikz;
}

/** tikz.js, imported by who runs the jobs (the render worker). */
export function useTikz(m) {
  tikz = m;
}

const TIKZ = /\\begin\s*\{tikzpicture\}|\\tikz(?![A-Za-z@])/;

/** Whether a LaTeX file (or one of the files it includes, `files`: path → text) draws a TikZ picture. */
export function wantsTikz(text, files = null) {
  if (TIKZ.test(text)) return true;
  return !!files && Object.values(files).some((t) => typeof t === 'string' && TIKZ.test(t));
}

// What was rendered of the last few documents (`doc`: which document, by which renderer),
// for the renderers to take the parts an edit did not change from (#132: a deck's frames, a
// long document's sections; see BlockCache in markdown.js). The newest last.
const KEEP_DOCS = 3;
const caches = new Map();

function cacheOf(doc) {
  if (doc == null) return null;
  let c = caches.get(doc);
  if (c) caches.delete(doc);
  else c = new BlockCache();
  caches.set(doc, c);
  for (const k of caches.keys()) if (caches.size > KEEP_DOCS) caches.delete(k);
  return c;
}

/**
 * `doc`, if given, names the document (and renderer): what was rendered of it last time is
 * kept for the next job of the same `doc`, and taken from where the text has not changed.
 * The HTML is the same either way.
 * A LaTeX file ('latex') is rendered whole each time (its numbers and references run through
 * all of it); only its blocks that changed are replaced on the page, as for the others. Its
 * job may carry the texts of the files it includes (`files`, path → text, and its own `path`:
 * latex.js renderLatex), and its result then says which it read and which it still needs
 * (`includes`: {used, needs, packages}), for the page to fetch.
 * @param {{kind: 'local'|'jimbeamer'|'latex', text: string, doc?: string, files?: object, path?: string}} job
 * @returns {{html: string, blocks: Blocks|null, includes?: {used: string[], needs: string[], packages: string[]}}}
 */
export function renderJob({ kind, text, doc = null, files = null, path = '' }) {
  if (kind === 'jimbeamer' && !jimbeamer) throw new Error('jimbeamer.js is not loaded (loadJimbeamer)');
  if (kind === 'latex' && !latex) throw new Error('latex.js is not loaded (loadLatex)');
  const cache = cacheOf(doc);
  const includes = kind === 'latex' && files ? {} : null;
  const lopts = includes ? { files, path, report: includes } : {};
  if (tikz) lopts.tikz = tikz;
  const html = kind === 'latex' ? latex.renderLatex(text, lopts)
    : kind === 'jimbeamer' ? jimbeamer.renderDeck(text, {}, cache) : renderMarkdown(text, cache ? { cache } : {});
  // (cut, as far as it is the same, where the last HTML was cut)
  const blocks = splitBlocks(html, cache?.blocks);
  if (cache) cache.blocks = blocks;
  return includes ? { html, blocks, includes } : { html, blocks };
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
export function splitBlocks(html, before = null) {
  const again = before ? splitAgain(html, before) : null;
  if (again) return again;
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
    return { open, close, depth, chunks, ...keyed(chunks) };
  }
}

/** The keys and bases of `chunks` (splitBlocks). */
function keyed(chunks) {
  const bases = [];
  const keys = chunks.map((c, i) => {
    const m = c.match(/ data-line="(\d+)"/);
    const base = m ? +m[1] : 0;
    bases[i] = base;
    return c.replace(/ data-line="(\d+)"/g, (_, n) => ` data-line="${n - base}"`);
  });
  return { keys, bases };
}

/**
 * splitBlocks(html), from the blocks `before` of the HTML before an edit (#132): the blocks
 * at its start and end that are the same are taken as they are, and only what is between them
 * is read. Null where that cannot be told (splitBlocks then reads it all).
 *
 * It is what splitBlocks gives: the elements around the blocks are the same (the same text
 * before and after them, and what is between balanced); a block that is the same, where a
 * block starts (nothing open), reads the same and ends where a block starts again, whatever
 * follows it; and what is between is read on its own (nothing open there either), its first
 * element at its start (else its text before it would be the block before's).
 * @param {Blocks} before
 */
function splitAgain(html, before) {
  const { open, close, depth, chunks } = before;
  if (chunks.length < 2 || html.length < open.length + close.length || !html.startsWith(open) || !html.endsWith(close)) return null;
  const body = html.slice(open.length, html.length - close.length);
  let pos = 0;
  let i = 0;
  while (i < chunks.length && body.startsWith(chunks[i], pos)) pos += chunks[i++].length;
  let end = body.length;
  let j = chunks.length;
  while (j > i && end - chunks[j - 1].length >= pos && body.endsWith(chunks[j - 1], end)) end -= chunks[--j].length;
  const mid = body.slice(pos, end);
  let between = [];
  if (mid) {
    // (the text after the last block before it would be that block's: there is none)
    if (j === 0) return null;
    const top = topLevel(mid);
    if (!top || !top.length || (i > 0 && top[0].start !== 0)) return null;
    between = top.map((el, k) => mid.slice(k ? el.start : 0, k + 1 < top.length ? top[k + 1].start : mid.length));
  }
  // one block left: splitBlocks would look inside it
  if (i + between.length + chunks.length - j < 2) return null;
  const fresh = keyed(between);
  return {
    open, close, depth,
    chunks: [...chunks.slice(0, i), ...between, ...chunks.slice(j)],
    keys: [...before.keys.slice(0, i), ...fresh.keys, ...before.keys.slice(j)],
    bases: [...before.bases.slice(0, i), ...fresh.bases, ...before.bases.slice(j)],
  };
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
