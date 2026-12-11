// The rendered page: renderPreview renders the open document into the preview panel (by
// meditor's renderer, jimbeamer's, or GitHub's; a LaTeX file by latex.js), with the
// repository's links and images resolved.

import { sanitizeGithubHtml, isExternalLink } from '../markdown.js';
import { renderJob, diffBlocks, jimbeamerLoaded, loadJimbeamer, latexLoaded, loadLatex, tikzLoaded, loadTikz, wantsTikz } from '../renderjob.js';
import { RenderQueue } from '../renderqueue.js';
import { MARKDOWN_EXT } from '../github.js';
import { formatFragment, resolveRef, githubUrl, rawUrl, mapSrcset } from '../links.js';
import { $, PIXEL, state, status } from './context.js';
import { report } from './errors.js';
import { active, docKey, isMdDoc, hasPreview, isDeckDoc, renderer, setRenderer, src } from './document.js';
import { renderTimer, noteWords, updateStats } from './editor.js';
import { notTextKey, notTextReason } from './navigation.js';
import { sync } from './scrollsync.js';
import { noteSteps, restoreSteps } from './steps.js';
import { scriptUrl, setHtml } from './html.js';
import { texFiles, sameFiles, noteIncludes } from './texincludes.js';

// ---------------------------------------------------------------- the preview

function resolveImage(url) {
  const loc = state.loc;
  if (!loc) return { src: url };
  const r = resolveRef(url, loc);
  if (r.kind !== 'repo') return { src: url };
  if (state.pending.has(r.path)) return { src: state.pending.get(r.path).url };
  if (state.repo && !state.repo.private) return { src: rawUrl(loc, r.path) };
  const key = `${loc.owner}/${loc.name}@${loc.ref}:${r.path}`;
  return { src: state.images.get(key) || PIXEL, path: r.path };
}

function resolveLink(url) {
  const loc = state.loc;
  if (!loc) return url;
  const r = resolveRef(url, loc);
  // above the repository's root: on github.com, never relative to the editor's page (#31)
  if (r.kind === 'outside') return r.url;
  if (r.kind !== 'repo') return url;
  // Markdown, and other text files of the repository, open here; the rest on GitHub
  if (MARKDOWN_EXT.test(r.path)) return formatFragment({ ...loc, path: r.path, anchor: r.hash });
  const entry = state.tree?.entries.find((e) => e.path === r.path && e.type === 'file');
  if (entry && !notTextReason(r.path, entry.size, state.notText.get(notTextKey({ ...loc, path: r.path })))) {
    return formatFragment({ ...loc, path: r.path });
  }
  const isDir = state.tree?.entries.some((e) => e.type === 'dir' && e.path === r.path) || url.endsWith('/') || r.path === '';
  return githubUrl(loc, r.path, isDir ? 'tree' : 'blob') + (r.hash ? '#' + r.hash : '');
}

// A long document is rendered by the render worker (src/render-worker.js), so that typing
// does not wait for its page; a short one here, at once (quicker than the trip to the worker
// and back). Either way the HTML comes cut into its top-level blocks (renderjob.js), and only
// the blocks an edit changed are replaced: the browser then lays out a block again, not the
// whole page. Without a worker (it could not be started, or it failed) everything is
// rendered here.
//
// The worker's HTML is the pure renderers' (raw HTML in the document sanitised by them, as
// here), with links and images as written: they are resolved here (fixRelative), against
// what only the page knows. GitHub's renderer's HTML goes through sanitizeGithubHtml here.
const SMALL = 20000; // characters rendered here even with a worker

let worker = null; // the render worker; false if there is none
let queue = null; // its jobs (renderqueue.js)

function startWorker() {
  if (worker !== null) return worker;
  try {
    worker = new Worker(scriptUrl(new URL('../render-worker.js', import.meta.url)), { type: 'module' });
  } catch {
    worker = false;
    return worker;
  }
  const w = worker;
  queue = new RenderQueue((msg) => w.postMessage(msg));
  w.addEventListener('message', (e) => fromWorker(e.data));
  // a module worker the browser cannot run, a module of it that does not load
  w.addEventListener('error', (e) => {
    e.preventDefault();
    report(new Error(`the render worker failed${e.message ? `: ${e.message}` : ''}`), 'rendering');
    giveUpWorker();
  });
  w.addEventListener('messageerror', () => {
    report(new Error('a message from the render worker could not be read'), 'rendering');
    giveUpWorker();
  });
  return worker;
}

/** The worker failed: everything is rendered here from now on, the text it was given too. */
function giveUpWorker() {
  if (!worker) return;
  worker.terminate();
  worker = false;
  const q = queue;
  queue = null;
  const left = q.abandon();
  if (left) renderPreview(true).finally(() => q.settle(Infinity));
  else q.settle(Infinity);
  updateStats(); // (the words the worker was to count: the page counts them now)
}

// the texts of the last jobs sent, by their seq: for the word counts that come after them
const sentTexts = new Map();

function fromWorker(msg) {
  if (msg && 'of' in msg) {
    // a word count, of a job's text (whether or not its page is still shown)
    const text = sentTexts.get(msg.of);
    if (text !== undefined && typeof msg.words === 'number') noteWords(text, msg.words);
    return;
  }
  const job = queue?.receive(msg);
  // (not if the page shows newer text already, or another renderer's page)
  if (job && job.at >= shownAt && renderer() === job.kind) {
    if (msg.error) {
      report(new Error(msg.error), 'rendering (in the worker)');
      status(`meditor could not render this: ${msg.error}`, 'warn');
    }
    else show(job, { ...(msg.blocks ? { blocks: msg.blocks } : { html: msg.html }), includes: msg.includes }, 'worker');
  }
  queue?.settle(msg.seq);
}

/**
 * Whether the render worker counts the words of `text` (#132): a long text the worker
 * renders. Its count comes after the page, as typing pauses (noteWords), and the page does
 * not count it.
 */
export function workerCounts(text) {
  return text.length > SMALL && isMdDoc() && renderer() !== 'github' && !!startWorker();
}

/** How long typing waits before the preview is rendered again (ms). */
export function renderDelay() {
  if (renderer() === 'github') return 1200;
  const n = src().value.length;
  if (n > SMALL && startWorker()) return 16; // the worker takes the newest text whenever it is free
  return n > 200000 ? 300 : 60;
}

let renderSeq = 0;
let shownAt = 0; // the renderSeq of the text the preview shows

/**
 * Render the text into the preview (`now`: even if it shows this text already). Resolves
 * once the preview shows this text, or newer.
 */
export async function renderPreview(now = false) {
  clearTimeout(renderTimer);
  const text = src().value;
  const out = $('preview');
  const seq = ++renderSeq;
  if (!hasPreview()) {
    // nothing to render (and a repository's HTML is never shown as a page): the panel is hidden
    out.replaceChildren();
    out.dataset.rendered = '';
    $('renderNote').textContent = '';
    sync.previewBlocks = null;
    shown = null;
    shownFiles = null;
    shownAt = seq;
    noteSteps(out, [], null);
    return;
  }
  const by = renderer();
  if ($('renderer').value !== by) $('renderer').value = by; // the document's kind may have changed
  if (by === 'github') {
    if (!now && text === out.dataset.rendered) return;
    $('renderNote').textContent = 'rendering on GitHub…';
    try {
      const ctx = state.loc ? `${state.loc.owner}/${state.loc.name}` : undefined;
      const html = await state.gh.renderMarkdown(text, ctx);
      if (seq !== renderSeq) return;
      setHtml(out, sanitizeGithubHtml(html));
      fixRelative(out);
      noteSteps(out, [], null);
      out.dataset.rendered = text;
      out.dataset.renderedBy = 'github';
      shown = null;
      shownFiles = null;
      shownAt = seq;
      sync.previewBlocks = null;
      const rate = state.gh.rate;
      $('renderNote').textContent = rate ? `${rate.remaining} renders left this hour` : '';
    } catch (e) {
      report(e, 'rendering with GitHub');
      if (seq !== renderSeq) return;
      $('renderNote').textContent = '';
      status(`GitHub could not render it: ${e.message}. Showing meditor's rendering.`, 'warn');
      setRenderer(isDeckDoc() ? 'jimbeamer' : 'local');
      $('renderer').value = renderer();
      await renderPreview(true);
    }
    return;
  }
  // (a LaTeX file of a repository: the texts of the files it includes, see texincludes.js)
  const files = by === 'latex' ? texFiles(active) : null;
  if (!now && text === out.dataset.rendered && shown?.kind === by && sameContext(shown.ctx) && sameFiles(shownFiles, files)) return;
  if (by === 'jimbeamer' && (!jimbeamerLoaded() || !deckSheet.loaded)) {
    // (its first deck: jimbeamer.js is loaded first, see renderjob.js, and its styles, which
    // must apply before a slide is measured)
    $('renderNote').textContent = 'loading jimbeamer…';
    try {
      await Promise.all([loadJimbeamer(), deckStyles()]);
    } catch (e) {
      report(e, 'loading jimbeamer');
      if (seq === renderSeq) {
        $('renderNote').textContent = '';
        status(`meditor could not load its deck renderer: ${e.message}`, 'warn');
      }
      return;
    }
    if (seq !== renderSeq) return; // (newer text, or another document, is on its way)
    $('renderNote').textContent = '';
  }
  if (by === 'latex' && (!latexLoaded() || !latexSheet.loaded)) {
    // (the first LaTeX file: latex.js and latex.css, as a deck's are)
    $('renderNote').textContent = 'loading the LaTeX renderer…';
    try {
      await Promise.all([loadLatex(), sheetLoaded(latexSheet)]);
    } catch (e) {
      report(e, 'loading the LaTeX renderer');
      if (seq === renderSeq) {
        $('renderNote').textContent = '';
        status(`meditor could not load its LaTeX renderer: ${e.message}`, 'warn');
      }
      return;
    }
    if (seq !== renderSeq) return;
    $('renderNote').textContent = '';
  }
  if (by === 'latex' && !tikzLoaded() && wantsTikz(text, files)) {
    // (its first TikZ picture: tikz.js; if it does not load, the pictures stay placeholders)
    $('renderNote').textContent = 'loading the TikZ renderer…';
    try {
      await loadTikz();
    } catch (e) {
      report(e, 'loading the TikZ renderer');
    }
    if (seq !== renderSeq) return;
    $('renderNote').textContent = '';
  }
  const job = { kind: by, text, doc: pageId(by), at: seq, ...(files ? { files, path: state.loc.path } : {}) };
  const size = text.length + (files ? Object.values(files).reduce((n, t) => n + (typeof t === 'string' ? t.length : 0), 0) : 0);
  if (size > SMALL && startWorker()) {
    const r = queue.request({ ...job, words: by !== 'latex' });
    sentTexts.set(r.seq, text);
    for (const k of sentTexts.keys()) if (sentTexts.size > 3) sentTexts.delete(k);
    return r.done;
  }
  let res;
  try {
    res = renderJob(job);
  } catch (e) {
    // a renderer bug must not leave a stale preview looking current
    report(e, 'rendering');
    status(`meditor could not render this: ${e.message}`, 'warn');
    return;
  }
  show(job, res, 'page');
}

// A deck's styles are a sheet of their own, deck.css (half of all the styles: the page waits for
// app.css before it is first drawn, so they are not in it). It is linked when a deck is first
// rendered, before print.css, so that the cascade's order is app.css, deck.css, print.css. A
// LaTeX file's, latex.css, the same way, when one is first rendered (app.css, deck.css and
// latex.css style apart: their order among them does not matter, print.css's after them does).
const deckSheet = { href: 'src/deck.css', what: 'rendering a deck', loaded: false, ready: null };
const latexSheet = { href: 'src/latex.css', what: 'rendering a LaTeX file', loaded: false, ready: null };

/** Links deck.css (once): resolves once its rules apply, or (reported) it failed to load. */
const deckStyles = () => sheetLoaded(deckSheet);

/** Links a sheet (once): resolves once its rules apply, or (reported) it failed to load. */
function sheetLoaded(sheet) {
  if (sheet.loaded) return Promise.resolve();
  sheet.ready ??= new Promise((ok) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = sheet.href;
    link.addEventListener('load', () => {
      sheet.loaded = true;
      ok();
    }, { once: true });
    link.addEventListener('error', () => {
      // (the page unstyled, rather than none: the next render tries again)
      report(new Error(`the styles ${sheet.href} did not load`), sheet.what);
      link.remove();
      sheet.ready = null;
      ok();
    }, { once: true });
    document.head.insertBefore(link, $('printCss'));
  });
  return sheet.ready;
}

/** Which page the preview shows: of which document, by which renderer (steps.js keeps its slides by it). */
const pageId = (by) => `${by} ${docKey(active)}`;

// ---------------------------------------------------------------- tabs
//
// The page of a document whose tab is left is kept, as it is laid out, beside the one shown
// (an <article> of its own, not drawn: app.css .markdown-body.away), so that coming back to
// it, if its text has not changed, shows it at once: a long deck takes a while to render,
// and even to lay out again. Only the last few left are kept (KEEP_PAGES), for memory. The
// page in front is #preview.
const KEEP_PAGES = 4;
const kept = []; // the documents whose page is kept, the last left last

/** The tab of the document in front is left: its page is kept with it, and an empty one shown. */
export function stashPreview() {
  const out = $('preview');
  const d = active;
  clearTimeout(renderTimer);
  // (what is still on its way for it is not shown)
  shownAt = ++renderSeq;
  forgetPreview(d);
  if (out.dataset.rendered) {
    d.preview = {
      el: out, shown, by: out.dataset.renderedBy, kind: renderer(), note: $('renderNote').textContent,
      page: pageId(renderer()), ctx: context(), files: shownFiles,
    };
    kept.push(d);
    while (kept.length > KEEP_PAGES) forgetPreview(kept[0]);
    out.removeAttribute('id');
    out.classList.add('away');
    const fresh = document.createElement('article');
    fresh.id = 'preview';
    fresh.className = 'markdown-body';
    out.after(fresh);
  } else {
    out.replaceChildren();
  }
  shown = null;
  shownFiles = null;
  $('renderNote').textContent = '';
  sync.previewBlocks = null;
}

/**
 * The tab of the document in front is shown again: its page as it was left, if that is still
 * its page (the same text, renderer and links); else it is rendered. Resolves once shown.
 */
export function showPreview() {
  const d = active;
  const p = d.preview;
  const now = context();
  // (a LaTeX file's included files may have changed meanwhile: edited in their own tabs)
  const files = renderer() === 'latex' ? texFiles(d) : null;
  if (!p || !hasPreview() || p.el.dataset.rendered !== src().value || p.kind !== renderer() || !Object.keys(now).every((k) => now[k] === p.ctx[k])
    || !sameFiles(p.files, files)) {
    forgetPreview(d);
    return renderPreview(true);
  }
  const i = kept.indexOf(d);
  if (i >= 0) kept.splice(i, 1);
  d.preview = null;
  const out = $('preview');
  if ($('renderer').value !== p.kind) $('renderer').value = p.kind;
  p.el.classList.remove('away');
  out.remove(); // (the kept page stays where it is: moved, it would be laid out anew)
  p.el.id = 'preview';
  shown = p.shown;
  shownFiles = p.files;
  shownAt = ++renderSeq;
  $('renderNote').textContent = p.note;
  sync.previewBlocks = null;
  restoreSteps(p.el, p.page);
  return Promise.resolve();
}

/** `d`'s page is kept no longer (its tab is closed, it is read anew, or others were left since). */
export function forgetPreview(d) {
  const i = kept.indexOf(d);
  if (i >= 0) kept.splice(i, 1);
  d.preview?.el.remove();
  d.preview = null;
}

// ---------------------------------------------------------------- showing it


// What the preview shows: the blocks it was made of, the element they are in, the first node
// of each, and what its links were resolved against; null when it was not made of blocks.
let shown = null; // {kind, blocks, container, starts, ctx}
let shownFiles = null; // the texts of the files a LaTeX file includes that the page was rendered with (texincludes.js)

/** What the links and images of the HTML resolve against (resolveLink, resolveImage). */
function context() {
  return {
    loc: state.loc,
    tree: state.tree,
    repo: state.repo,
    pending: [...state.pending].map(([path, p]) => `${path}\0${p.url}`).join('\n'),
  };
}

function sameContext(c) {
  const now = context();
  return Object.keys(now).every((k) => now[k] === c[k]);
}

// HTML is read into a document of its own, which shows nothing and loads nothing (an image,
// before its address is resolved), until it is moved into the page
let inert = null;
function parse(html) {
  inert ??= document.implementation.createHTMLDocument('');
  const box = inert.createElement('div');
  setHtml(box, html);
  return box;
}

/**
 * Show the result of `job`: {blocks} (renderjob.js), or {html} that could not be cut into
 * blocks (`where`: by whom it was rendered). The blocks an edit changed replace those shown;
 * the others stay, their data-line moved with the text. Everything is replaced when anything
 * else changed: the renderer, the elements around the blocks (a deck's shape), what links
 * resolve against (another file, a pasted image, the file list), or when the browser reads
 * the HTML otherwise than splitBlocks did.
 */
function show(job, { blocks = null, html = null, includes = null }, where) {
  const out = $('preview');
  shownAt = job.at;
  shownFiles = job.files ?? null;
  // (the files it includes that are not read yet: read, and then it is rendered again)
  if (includes) noteIncludes(active, includes, () => renderPreview());
  const keep = shown && blocks && shown.kind === job.kind && shown.container.isConnected
    && shown.blocks.open === blocks.open && shown.blocks.close === blocks.close && sameContext(shown.ctx);
  let fresh = keep ? patch(blocks) : null;
  if (!fresh) {
    const box = parse(blocks ? blocks.open + blocks.chunks.join('') + blocks.close : html);
    prepare(box);
    let container = box;
    for (let d = 0; blocks && d < blocks.depth && container; d++) container = container.firstElementChild;
    const ok = blocks && container && container.children.length === blocks.chunks.length;
    const starts = ok && chunkStarts(container, 0, blocks.chunks.length);
    fresh = [...box.children];
    out.replaceChildren(...box.childNodes);
    shown = ok ? { kind: job.kind, blocks, container: container === box ? out : container, starts } : null;
  }
  if (shown) shown.ctx = context();
  out.dataset.rendered = job.text;
  out.dataset.renderedBy = where;
  sync.previewBlocks = null;
  // the browser keeps the preview's visible part in place as blocks above it change, by
  // scrolling it: that is no reason to scroll the editor (nor to measure all its lines anew,
  // at every keystroke); as if the editor had scrolled it, which it may still do
  sync.syncSource = 'editor';
  sync.syncLock = performance.now() + 200;
  noteSteps(out, fresh, job.doc);
  if (job.kind === 'jimbeamer') noteSlides(out, fresh);
  else $('renderNote').textContent = '';
}

/** The first node of each of `n` chunks (renderjob.js), the `from`-th on, whose elements are `box`'s. */
function chunkStarts(box, from, n) {
  const els = box.children;
  return Array.from({ length: n }, (_, k) => (from + k === 0 ? box.firstChild : els[k]));
}

/** Replace the blocks that changed; returns the new elements, or null if it cannot. */
function patch(blocks) {
  const { container, starts } = shown;
  const old = shown.blocks;
  const { start, oldEnd, newEnd } = diffBlocks(old.keys, blocks.keys);
  const box = parse(blocks.chunks.slice(start, newEnd).join(''));
  if (box.children.length !== newEnd - start) return null;
  prepare(box);
  const fresh = [...box.children];
  const added = chunkStarts(box, start, newEnd - start);
  // the blocks kept may have moved in the source: their lines follow (before the old ones go)
  for (let i = 0; i < start; i++) moveLines(starts, i, blocks.bases[i] - old.bases[i]);
  for (let i = oldEnd; i < old.keys.length; i++) moveLines(starts, i, blocks.bases[i - oldEnd + newEnd] - old.bases[i]);
  const stop = starts[oldEnd] ?? null;
  for (let n = starts[start] ?? null; n && n !== stop;) {
    const next = n.nextSibling;
    n.remove();
    n = next;
  }
  const frag = document.createDocumentFragment();
  frag.append(...box.childNodes);
  container.insertBefore(frag, stop);
  shown = { ...shown, blocks, starts: [...starts.slice(0, start), ...added, ...starts.slice(oldEnd)] };
  return fresh;
}

/** Add `delta` to the data-line of chunk `i` (its nodes start at starts[i]) and of all in it. */
function moveLines(starts, i, delta) {
  if (!delta) return;
  const end = starts[i + 1] ?? null;
  for (let n = starts[i]; n && n !== end; n = n.nextSibling) {
    if (n.nodeType !== 1) continue;
    for (const el of [n, ...n.querySelectorAll('[data-line]')]) {
      if (el.dataset.line) el.dataset.line = +el.dataset.line + delta;
    }
  }
}

/** What the page adds to rendered HTML before it is shown: live task boxes, resolved links. */
function prepare(root) {
  for (const box of root.querySelectorAll('input.task-list-item-checkbox[data-line]')) box.disabled = false;
  for (const img of root.querySelectorAll('img')) img.addEventListener('error', () => img.classList.add('missing'), { once: true });
  fixRelative(root);
  sizeBlocks(root);
}

// The sizes a deck asks for (an image's width, a column's) come as data-jb-width / -height
// (CSS lengths, checked again here): the page's CSP allows no style attributes in HTML. So
// does its space: data-jb-vspace, -hspace (below zero, a negative margin) and -grow (\vfill's).
const CSS_LENGTH = /^\d+(?:\.\d+)?(?:%|cqw|em|lh)$/;
const CSS_SPACE = /^-?\d+(?:\.\d+)?(?:%|cqw|em|lh)$/;

/** Size a deck's or a document's images and columns, and its space. */
function sizeBlocks(root) {
  for (const el of root.querySelectorAll('[data-jb-width], [data-jb-height]')) {
    const w = el.dataset.jbWidth;
    const h = el.dataset.jbHeight;
    if (w && CSS_LENGTH.test(w)) {
      if (el.classList.contains('jb-column')) el.style.flex = `0 1 ${w}`;
      else el.style.width = w;
    }
    if (h && CSS_LENGTH.test(h)) {
      el.style.height = h;
      if (!w) el.style.width = 'auto';
    }
  }
  for (const el of root.querySelectorAll('[data-jb-vspace], [data-jb-hspace], [data-jb-grow]')) {
    const { jbVspace: v, jbHspace: h, jbGrow: g } = el.dataset;
    if (v && CSS_SPACE.test(v)) {
      if (v.startsWith('-')) el.style.marginBottom = v;
      else el.style.height = v;
    }
    if (h && CSS_SPACE.test(h)) {
      if (h.startsWith('-')) el.style.marginRight = h;
      else el.style.width = h;
    }
    if (g && /^\d+(?:\.\d+)?$/.test(g)) el.style.flexGrow = g;
  }
}

/** Count a deck's slides, and mark those of `fresh` (elements just shown) their content overflows. */
function noteSlides(root, fresh) {
  const paper = root.querySelector('.jb-paper');
  const count = root.querySelectorAll('.jb-frame').length;
  $('renderNote').textContent = paper ? 'document' : `${count} slide${count === 1 ? '' : 's'}`;
  const ratio = Number(root.querySelector('.jb-deck')?.dataset.jbRatio) || 4 / 3;
  const frames = fresh.flatMap((el) => [...(el.matches('.jb-frame') ? [el] : []), ...el.querySelectorAll('.jb-frame')]);
  const mark = () => {
    // all the sizes first, then the marks: a mark between two reads would lay the page out again
    const over = frames.map((f) => f.offsetHeight > f.offsetWidth / ratio + 2);
    frames.forEach((f, i) => f.classList.toggle('jb-overflow', over[i]));
  };
  requestAnimationFrame(mark);
  // images change the height when they arrive
  for (const f of frames) for (const img of f.querySelectorAll('img')) if (!img.complete) img.addEventListener('load', mark, { once: true });
}

/** Raw HTML in the document, and GitHub's renderer, leave relative links and images as written. */
function fixRelative(root) {
  pickTexImages(root);
  for (const a of root.querySelectorAll('a[href]')) {
    let href = a.getAttribute('href');
    if (!/^[a-z][a-z0-9+.-]*:|^\/\/|^#/i.test(href)) {
      href = resolveLink(href);
      a.setAttribute('href', href);
    }
    if (isExternalLink(href)) {
      // never navigate the editor away (or hand the new page a handle on it)
      a.target = '_blank';
      a.rel = 'noopener noreferrer nofollow';
    }
  }
  for (const img of root.querySelectorAll('img[src]')) {
    const s = img.getAttribute('src');
    if (/^[a-z][a-z0-9+.-]*:|^\/\//i.test(s)) continue;
    const r = resolveImage(s);
    img.setAttribute('src', r.src);
    if (r.path) img.dataset.path = r.path;
  }
  // <picture><source srcset="logo-dark.png" media="(prefers-color-scheme: dark)">: chosen over
  // the <img>'s src, so resolved as it is. A private repository's are not loaded one by one:
  // without the srcset the <img> shows.
  for (const el of root.querySelectorAll('img[srcset], source[srcset]')) {
    const set = mapSrcset(el.getAttribute('srcset'), (u) => {
      if (/^[a-z][a-z0-9+.-]*:|^\/\//i.test(u)) return u;
      const r = resolveImage(u);
      return r.path ? null : r.src;
    });
    if (set == null) el.removeAttribute('srcset');
    else el.setAttribute('srcset', set);
  }
  loadPrivateImages(root);
}

// A LaTeX file's \includegraphics{plot} names no extension (LaTeX tries .png, .jpg, .pdf …,
// in each \graphicspath directory): latex.js lists the paths it may be (data-ltx-try, the
// first in src), and the one the repository has is taken. A PDF or PostScript image, which an
// <img> cannot show, is a box with its name instead.
function pickTexImages(root) {
  const loc = state.loc;
  for (const img of root.querySelectorAll('img[data-ltx-try]')) {
    const tries = img.dataset.ltxTry.split('|');
    img.removeAttribute('data-ltx-try');
    if (!loc || !state.tree) continue;
    const found = tries.find((t) => {
      const r = resolveRef(t, loc);
      return r.kind === 'repo' && (state.pending.has(r.path) || state.tree.entries.some((e) => e.path === r.path && e.type === 'file'));
    });
    if (!found) continue;
    if (/\.(?:pdf|eps|ps)$/i.test(found)) {
      const box = document.createElement('span');
      box.className = 'ltx-noimg';
      box.title = `${found}: a PDF or PostScript image, which a browser does not show in a page`;
      box.textContent = found;
      img.replaceWith(box);
      continue;
    }
    img.setAttribute('src', found);
  }
}

function loadPrivateImages(root) {
  const loc = state.loc;
  if (!loc) return;
  for (const img of root.querySelectorAll('img[data-path]')) {
    const key = `${loc.owner}/${loc.name}@${loc.ref}:${img.dataset.path}`;
    if (state.images.has(key)) {
      img.src = state.images.get(key);
      continue;
    }
    state.images.set(key, PIXEL); // one request per image, however often we re-render
    state.gh.getRaw(loc.owner, loc.name, img.dataset.path, loc.ref).then((blob) => {
      const url = URL.createObjectURL(blob);
      state.images.set(key, url);
      img.src = url; // (its page may be another tab's now, kept out of the preview)
      for (const i of $('preview').querySelectorAll('img[data-path]')) {
        if (i.dataset.path === img.dataset.path) i.src = url;
      }
    }).catch(() => {
      img.classList.add('missing');
      state.images.delete(key);
    });
  }
}
