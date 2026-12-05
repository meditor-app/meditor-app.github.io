// Where the source's lines are drawn, and the preview's blocks: the two panels scrolled
// together, and the caret kept in sight.

import { $, state } from './context.js';
import { renderer, src } from './document.js';

// ---------------------------------------------------------------- scroll sync
//
// Each top-level block of the preview says which source line it starts at. A hidden copy
// of the textarea, one div per line, tells where each line is drawn once wrapped. The
// two scroll positions are matched by interpolating between neighbouring blocks.

// (an object's properties: the editor, the preview, find and the view let go of them too)
export const sync = {
  lineTops: null, // where each line of the source is drawn, wrapped (measureLines)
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
    Object.assign(mirror.style, { position: 'absolute', visibility: 'hidden', left: '-9999px', top: '0' });
    document.body.append(mirror);
  }
  const cs = getComputedStyle(ta);
  // the font property by property: with font-variant-ligatures set, the `font` shorthand
  // reads as '' and the copy fell back to the page's size
  for (const p of ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'fontVariantLigatures', 'letterSpacing', 'paddingLeft', 'paddingRight', 'tabSize', 'whiteSpace', 'overflowWrap', 'wordBreak', 'lineHeight']) {
    mirror.style[p] = cs[p];
  }
  mirror.style.width = `${ta.clientWidth}px`;
  mirror.style.boxSizing = 'border-box';
  return parseFloat(cs.paddingTop) || 0;
}

let staleTimer;
/**
 * Where each line of the source is drawn. `roughly`: lines measured before the last edits will
 * do (for scroll sync while typing, which scrolls the editor at almost every keystroke:
 * measuring thousands of lines each time made typing in a long document lag); they are
 * measured again once typing pauses.
 */
export function measureLines(roughly = false) {
  if (sync.lineTops && sync.linesStale && roughly) {
    clearTimeout(staleTimer);
    staleTimer = setTimeout(() => { if (sync.linesStale) sync.lineTops = null; }, 300);
    return sync.lineTops;
  }
  if (sync.lineTops && !sync.linesStale) return sync.lineTops;
  sync.linesStale = false;
  const ta = src();
  const pad = prepareMirror();
  const lines = ta.value.split('\n');
  const frag = document.createDocumentFragment();
  for (const l of lines) {
    const d = document.createElement('div');
    d.textContent = l || '​';
    frag.append(d);
  }
  mirror.replaceChildren(frag);
  sync.lineTops = Array.from(mirror.children, (d) => d.offsetTop + pad);
  sync.lineTops.push(mirror.scrollHeight + pad);
  mirror.replaceChildren();
  return sync.lineTops;
}

function blocks() {
  if (sync.previewBlocks) return sync.previewBlocks;
  const root = $('preview');
  const scroller = $('previewScroll');
  const base = scroller.getBoundingClientRect().top - scroller.scrollTop;
  // Top-level blocks and list items: only they carry data-line (checkboxes aside). Some sit
  // inside a raw HTML element (<div align="center">), and some are hidden (a closed <details>).
  sync.previewBlocks = [...root.querySelectorAll('[data-line]:not(input)')]
    .filter((el) => el.getClientRects().length)
    .map((el) => ({ line: +el.dataset.line, top: el.getBoundingClientRect().top - base }))
    .sort((a, b) => a.line - b.line || a.top - b.top);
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
