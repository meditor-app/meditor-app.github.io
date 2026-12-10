// Where the source's lines are drawn, and the preview's blocks: the two panels scrolled
// together, and the caret kept in sight.

import { $, state } from './context.js';
import { changedLines, patchTops } from '../linetops.js';
import { renderer, src } from './document.js';

// ---------------------------------------------------------------- scroll sync
//
// Each top-level block of the preview says which source line it starts at. A hidden copy
// of the textarea, one div per line, tells where each line is drawn once wrapped. The
// two scroll positions are matched by interpolating between neighbouring blocks.

// (an object's properties: the editor, the preview, find and the view let go of them too)
export const sync = {
  lineTops: null, // where each line of the source is drawn, wrapped (measureLines)
  lines: null, // the text's lines they were measured for
  fit: '', // and the textarea's width and padding then (linesFit)
  linesStale: false, // the text changed since lineTops were measured
  previewBlocks: null, // the preview's blocks and where they are (blocks)
  syncLock: 0,
  syncSource: null,
};
export let mirror = null;

/** Style the hidden copy of the textarea like it; returns the textarea's top padding. */
export function prepareMirror() {
  const ta = src();
  if (!mirror) {
    mirror = document.createElement('div');
    mirror.setAttribute('aria-hidden', 'true');
    mirror.dataset.mirror = '';
    // (contained: what is laid out in it makes nothing else on the page be laid out again)
    Object.assign(mirror.style, { position: 'absolute', visibility: 'hidden', left: '-9999px', top: '0', height: '0', overflow: 'hidden', contain: 'strict', paddingTop: '0', paddingBottom: '0' });
  }
  // styled as the highlighted copy is (app.css lays it out as the textarea), beside it, so
  // with the same font, padding and wrapping: not copied from the textarea's computed style,
  // whose line height, in pixels, rounds otherwise than the stylesheet's 1.6 (a proportional
  // font's lines were measured some 450 px off by line 12,000)
  mirror.className = 'srchltext';
  const wrap = ta.parentElement;
  if (mirror.parentElement !== wrap) wrap.append(mirror);
  // (only when it changed: a style set, even to what it was, has the page's style worked out again)
  const width = `${ta.clientWidth}px`;
  if (mirror.style.width !== width) mirror.style.width = width;
  return parseFloat(getComputedStyle(ta).paddingTop) || 0;
}

/** What the lines' layout depends on: the textarea's width, and its left padding (the line numbers'). */
const fitKey = () => `${src().clientWidth}|${getComputedStyle(src()).paddingLeft}`;

/** The lines measured still hold: the textarea is as wide and as padded as it was then. */
export const linesFit = () => !!sync.lineTops && sync.fit === fitKey();

let staleTimer;
// After an edit that changed no more lines than this (typing), only those are measured again
// and the others moved: measuring thousands of lines at each keystroke made typing in a long
// document lag
const PATCH = 300;

/** Lays `lines` out in the hidden copy: where each is drawn, and where they end (the textarea's top padding added). */
function layLines(lines) {
  const pad = prepareMirror();
  const frag = document.createDocumentFragment();
  for (const l of lines) {
    const d = document.createElement('div');
    d.textContent = l || '​';
    frag.append(d);
  }
  mirror.replaceChildren(frag);
  // (not offsetTop, which is rounded: a line's height measured alone, added to the others',
  // would be a fraction of a pixel off where it is drawn, and an edit's more)
  const base = mirror.getBoundingClientRect().top - pad;
  const tops = Array.from(mirror.children, (d) => d.getBoundingClientRect().top - base);
  tops.push((mirror.lastElementChild?.getBoundingClientRect().bottom ?? base + pad) - base);
  mirror.replaceChildren();
  return tops;
}

/**
 * Where each line of the source is drawn: its first row's top, in the textarea's scrolled
 * content, and, last, where the text ends (the scroll sync, the line numbers). After an edit,
 * only the lines it changed are measured again (linetops.js patchTops); after a larger one (a
 * paste, a replace-all), all of them, unless `roughly`: lines measured before the edits will
 * do then (for scroll sync), until typing pauses.
 */
export function measureLines(roughly = false) {
  if (sync.lineTops && !sync.linesStale) return sync.lineTops;
  const lines = src().value.split('\n');
  if (sync.lineTops && sync.lines && sync.fit === fitKey()) {
    const { a, oldEnd, newEnd } = changedLines(sync.lines, lines);
    if (newEnd - a <= PATCH) {
      const t = layLines(lines.slice(a, newEnd));
      sync.lineTops = patchTops(sync.lineTops, a, oldEnd, t.slice(1).map((y, i) => y - t[i]));
      sync.lines = lines;
      sync.linesStale = false;
      return sync.lineTops;
    }
    if (roughly) {
      clearTimeout(staleTimer);
      staleTimer = setTimeout(() => { if (sync.linesStale) sync.lineTops = null; }, 300);
      return sync.lineTops;
    }
  }
  sync.linesStale = false;
  sync.lines = lines;
  sync.lineTops = layLines(lines);
  sync.fit = fitKey();
  return sync.lineTops;
}

/** Where the lines of the document in front are drawn, to keep while another is (tabs.js). */
export function keepLines() {
  return sync.lineTops && { tops: sync.lineTops, lines: sync.lines, fit: sync.fit };
}

/** Puts back what keepLines gave, if the textarea is as wide as it was then (its text may have changed: see measureLines). */
export function takeLines(kept) {
  const ok = !!kept && kept.fit === fitKey();
  sync.lineTops = ok ? kept.tops : null;
  sync.lines = ok ? kept.lines : null;
  sync.fit = ok ? kept.fit : '';
  sync.linesStale = ok;
}

function blocks() {
  if (sync.previewBlocks) return sync.previewBlocks;
  const root = $('preview');
  const scroller = $('previewScroll');
  const base = scroller.getBoundingClientRect().top - scroller.scrollTop;
  // Top-level blocks and list items: only they carry data-line (checkboxes aside). Some sit
  // inside a raw HTML element (<div align="center">), and some are hidden (a closed <details>).
  // A LaTeX file's blocks from a file it includes all name the line of its \input: only the
  // first is a landmark (the source's line is all of them, its next line what comes after).
  sync.previewBlocks = [...root.querySelectorAll('[data-line]:not(input)')]
    .filter((el) => el.getClientRects().length)
    .map((el) => ({ line: +el.dataset.line, top: el.getBoundingClientRect().top - base, included: 'file' in el.dataset }))
    .sort((a, b) => a.line - b.line || a.top - b.top)
    .filter((b, i, all) => !b.included || !i || all[i - 1].line !== b.line);
  return sync.previewBlocks;
}

export function syncFrom(which) {
  if (!state.sync || state.view !== 'split') return;
  if (sync.syncSource && sync.syncSource !== which && performance.now() < sync.syncLock) return;
  sync.syncSource = which;
  sync.syncLock = performance.now() + 80;
  const ta = src();
  const pv = $('previewScroll');
  const bl = renderer() !== 'github' ? blocks() : [];
  if (bl.length < 2) {
    // no landmarks: proportional
    const [from, to] = which === 'editor' ? [ta, pv] : [pv, ta];
    const f = from.scrollTop / Math.max(1, from.scrollHeight - from.clientHeight);
    to.scrollTop = f * (to.scrollHeight - to.clientHeight);
    return;
  }
  const tops = measureLines(true);
  const pts = [{ e: 0, p: 0 }, ...bl.map((b) => ({ e: tops[b.line] ?? 0, p: b.top })),
    { e: Math.max(ta.scrollHeight, tops[tops.length - 1]), p: pv.scrollHeight }];
  const [key, other, from, to] = which === 'editor' ? ['e', 'p', ta, pv] : ['p', 'e', pv, ta];
  const y = from.scrollTop;
  let k = 0;
  while (k < pts.length - 2 && pts[k + 1][key] <= y) k++;
  const a = pts[k];
  const b = pts[k + 1];
  const f = b[key] > a[key] ? (y - a[key]) / (b[key] - a[key]) : 0;
  to.scrollTop = a[other] + Math.min(1, Math.max(0, f)) * (b[other] - a[other]);
}

/** Where the text at `pos` is drawn in the editor, wrapping included: its top and bottom. */
export function caretBox(pos) {
  const ta = src();
  const pad = prepareMirror();
  const mark = document.createElement('span');
  mark.textContent = '\u200b';
  mirror.replaceChildren(document.createTextNode(ta.value.slice(0, pos)), mark);
  const top = mark.offsetTop + pad;
  const bottom = top + mark.offsetHeight;
  mirror.replaceChildren();
  return { top, bottom };
}

/** Scroll the editor so that the caret is in sight, if it is not (`at`: where in the panel, then). */
export function keepCaretInView(at = 1 / 3) {
  const ta = src();
  if (document.activeElement !== ta) return;
  const { top, bottom } = caretBox(ta.selectionEnd);
  if (top < ta.scrollTop || bottom > ta.scrollTop + ta.clientHeight) {
    ta.scrollTop = Math.max(0, top - ta.clientHeight * at);
  }
}
