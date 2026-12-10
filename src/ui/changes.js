// The change marks (#131): beside the source's lines, in the gap between the line numbers and
// the text (or at the text's left edge, the numbers off), a mark for each stretch of lines
// added (a green bar), changed (a blue, dashed bar) or removed (a red triangle between two
// lines) against the document's base: a repository file's text as read from GitHub (or last
// committed), a file on this computer's as last opened or saved; the scratchpad alone, and a
// new file, have none. A bar spans all the rows its lines wrap onto. A click on a mark, or the
// palette's "next change", "previous change" and "show the change at the caret", shows a small
// popover with the lines as they were, and "revert", which puts them back as an edit (Ctrl+Z
// undoes it). The setting "change marks" (under the gear) hides them.
//
// Off the typing path: the hunks (src/changemarks.js) are worked out once typing pauses (the
// base split and numbered once, not at each edit), and only the marks near the visible part are
// drawn, at the tops scroll sync measures (scrollsync.js measureLines, the line numbers' too).

import {
  changeHunks, indexBase, hunksIn, hunkAt, stepHunk, describeHunk, revertHunk, markBox,
} from '../changemarks.js';
import { visibleLines, lineOf, caretAt } from '../linetops.js';
import { $, el } from './context.js';
import { active } from './document.js';
import { applyEdit } from './editor.js';
import { measureLines, keepCaretInView } from './scrollsync.js';

export const marks = {
  on: true,
};

const DELAY = 300; // ms after the last edit before the hunks are worked out again
const BUDGET = 1e6; // diff.js lineHunks: past this, a stretch is aligned more coarsely (some 20 ms)
const SETTLE = 200; // ms the marks stay hidden while the panel is resized

// per document: { base, ix (indexBase's), text, hunks } as last worked out
const known = new WeakMap();
// what is drawn: whose, for which tops and hunks, lines [first, end)
const drawn = { d: null, tops: null, hunks: null, first: 0, end: 0 };
let timer = 0;
let frame = 0;
let settleTimer = 0;

/** The text document `d`'s marks are against, or null: it has none. */
export function baseOf(d) {
  if (!d?.ta || !d.loaded) return null;
  if (d.kind === 'repo') return d.doc.isNew ? null : d.doc.base;
  if (d.kind === 'scratch' || d.kind === 'local') return d.local?.known?.text ?? null;
  return null;
}

/** The open document's hunks, if they are up to date with its text (or, `stale`, as last worked out). */
function hunksOf(d = active, stale = false) {
  const k = known.get(d);
  if (!k || k.base !== baseOf(d)) return null;
  return stale || k.text === d.ta.value ? k.hunks : null;
}

/** Works the open document's hunks out now; returns them (null: it has no base, or marks are off). */
function compute(d = active) {
  clearTimeout(timer);
  timer = 0;
  const base = marks.on ? baseOf(d) : null;
  if (base === null) {
    known.delete(d);
    return null;
  }
  const text = d.ta.value;
  let k = known.get(d);
  if (k && k.base === base && k.text === text) return k.hunks;
  const ix = k && k.base === base ? k.ix : indexBase(base);
  k = { base, ix, text, hunks: changeHunks(ix, text, BUDGET) };
  known.set(d, k);
  return k.hunks;
}

/**
 * The text, its base or the layout changed: the marks are worked out again once typing pauses
 * (at once for a document just shown), and drawn again before the next frame.
 */
export function marksSoon() {
  const d = active;
  if (!marks.on || baseOf(d) === null) {
    if (drawn.d) clear();
    return;
  }
  const k = known.get(d);
  if (pop && (pop.d !== d || d.ta.value !== pop.text)) closePopover(false);
  if (!k || k.base !== baseOf(d)) {
    clearTimeout(timer);
    timer = 0;
    drawSoon(true);
  } else if (k.text !== d.ta.value) {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = 0;
      drawSoon(true);
    }, DELAY);
    // (the lines below an edit moved: the marks in sight are drawn where they are now, until then)
    drawSoon();
  } else drawSoon();
}

function drawSoon(fresh = false) {
  if (fresh) drawn.hunks = null;
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    if (drawn.hunks === null) compute();
    draw();
  });
}

/** The marks' layer of document `d` (made the first time it has any). */
function layerOf(d, make = true) {
  let l = d.wrap.querySelector(':scope > .chmarks');
  if (l && l.owner !== d) {
    l.remove(); // (blank's, copied with its textarea: see document.js makeSource)
    l = null;
  }
  if (!l && make) {
    l = el('div', 'chmarks');
    l.setAttribute('aria-hidden', 'true');
    l.owner = d;
    l.append(el('div', 'chbox'));
    l.addEventListener('mousedown', (e) => e.preventDefault()); // (the caret and the focus stay in the text)
    l.addEventListener('click', onMarkClick);
    d.wrap.append(l);
  }
  return l;
}

function clear() {
  const d = drawn.d;
  if (d?.wrap) layerOf(d, false)?.firstElementChild.replaceChildren();
  Object.assign(drawn, { d: null, tops: null, hunks: null, first: 0, end: 0 });
  closePopover(false);
}

function draw() {
  const d = active;
  const hunks = marks.on ? hunksOf(d, true) : null;
  if (drawn.d && drawn.d !== d) clear();
  if (!hunks?.length) {
    if (drawn.d === d) clear();
    else if (d.wrap) layerOf(d, false)?.firstElementChild.replaceChildren();
    return;
  }
  const ta = d.ta;
  if (!ta.clientWidth || d.wrap.classList.contains('away') || settleTimer) return;
  const tops = measureLines();
  const top = ta.scrollTop;
  const h = ta.clientHeight;
  const [first, end] = visibleLines(tops, Math.max(0, top - h), top + 2 * h);
  const layer = layerOf(d);
  const box = layer.firstElementChild;
  place(box, top);
  if (drawn.d === d && drawn.tops === tops && drawn.hunks === hunks && drawn.first === first && drawn.end === end) return;
  const [i, j] = hunksIn(hunks, first, end);
  const els = [...box.children];
  for (let k = i; k < j; k++) {
    const hk = hunks[k];
    let m = els[k - i];
    if (!m) box.append((m = el('div')));
    const cls = `chmark ${hk.kind}`;
    if (m.className !== cls) m.className = cls;
    const { top: y, height } = markBox(tops, hk);
    m.style.top = `${y}px`;
    m.style.height = hk.kind === 'removed' ? '' : `${height}px`;
    m.title = `${describeHunk(hk)}: click for the old text`;
    m.hunk = hk;
  }
  for (const m of els.slice(j - i)) m.remove();
  Object.assign(drawn, { d, tops, hunks, first, end });
  if (pop) placePopover();
}

/** Moves the marks up by the textarea's scroll. */
function place(box, top) {
  if (box.y === top) return;
  box.y = top;
  box.style.transform = `translateY(${-top}px)`;
}

/** The textarea scrolled: the marks move with it; those coming into sight are drawn. */
export function scrollMarks() {
  const d = active;
  if (drawn.d !== d || settleTimer) return;
  const ta = d.ta;
  const top = ta.scrollTop;
  place(layerOf(d).firstElementChild, top);
  const t = drawn.tops;
  if ((drawn.first > 0 && t[drawn.first] > top) || (drawn.end < t.length - 1 && t[drawn.end] < top + ta.clientHeight)) draw();
  if (pop) placePopover();
}

/**
 * The textarea `ta` changed size: its lines wrap anew. The marks are hidden until it stops
 * (measuring a long document's lines at each step of a drag would make it lag), then drawn.
 */
export function marksResized(ta) {
  const d = active;
  if (ta !== d.ta || drawn.d !== d) return;
  const layer = layerOf(d, false);
  layer?.classList.add('settling');
  clearTimeout(settleTimer);
  settleTimer = setTimeout(() => {
    settleTimer = 0;
    layer?.classList.remove('settling');
    drawn.tops = null;
    drawSoon();
  }, SETTLE);
}

// ---------------------------------------------------------------- the popover

let pop = null; // { el, d, hunk, text }

function onMarkClick(e) {
  const m = e.target.closest('.chmark');
  if (m?.hunk) openPopover(m.hunk, e.detail === 0);
}

/** Shows hunk `h`'s old text, by its mark; `focus`: the popover takes the focus (opened by keyboard). */
function openPopover(h, focus = false) {
  closePopover(false);
  const d = active;
  const box = el('div', 'chpop');
  box.setAttribute('role', 'dialog');
  const what = describeHunk(h);
  box.setAttribute('aria-label', what);
  box.tabIndex = -1;
  const head = el('div', 'chphead');
  const label = el('span', `chpwhat ${h.kind}`, what);
  const button = (text, title, fn, cls = '') => {
    const b = el('button', cls, text);
    b.type = 'button';
    b.title = title;
    b.setAttribute('aria-label', title);
    b.addEventListener('click', fn);
    return b;
  };
  head.append(
    label,
    button('↑', 'previous change', () => goChange(-1, true)),
    button('↓', 'next change', () => goChange(1, true)),
    button('revert', 'put these lines back as they were (Ctrl+Z undoes it)', () => revert(h), 'chprevert'),
    button('×', 'close (Esc)', () => closePopover()),
  );
  const body = h.old.length
    ? el('pre', 'chpold', h.old.map((l) => l || ' ').join('\n'))
    : el('p', 'chpnone', 'Nothing was here: the lines are new.');
  box.append(head, body);
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closePopover();
    }
  });
  $('sources').append(box);
  pop = { el: box, d, hunk: h, text: d.ta.value };
  placePopover();
  if (focus) box.focus();
  document.addEventListener('pointerdown', onOutside, true);
  document.addEventListener('keydown', onEscape, true);
}

/** Puts the popover under its hunk's mark (above it, if there is no room below). */
function placePopover() {
  const { el: box, d, hunk } = pop;
  if (d !== active) return closePopover(false);
  const ta = d.ta;
  const tops = drawn.d === d && drawn.tops ? drawn.tops : measureLines();
  const { top, height } = markBox(tops, hunk);
  const src = $('sources');
  const sr = src.getBoundingClientRect();
  const tr = ta.getBoundingClientRect();
  const y0 = tr.top - sr.top + top - ta.scrollTop;
  const y1 = y0 + Math.max(height, 4);
  // (out of sight, scrolled away: it goes)
  if (y1 < tr.top - sr.top || y0 > tr.bottom - sr.top) return closePopover(false);
  const layer = layerOf(d, false);
  const left = (layer ? layer.getBoundingClientRect().right : tr.left) - sr.left + 2;
  box.style.left = `${Math.max(4, left)}px`;
  box.style.maxWidth = `${Math.max(200, sr.width - left - 12)}px`;
  const h = box.offsetHeight;
  const below = y1 + 4;
  box.style.top = `${below + h <= sr.height - 4 || y0 - 4 - h < 0 ? below : y0 - 4 - h}px`;
}

/** Closes the popover; `refocus`: the text takes the focus back if the popover had it. */
export function closePopover(refocus = true) {
  if (!pop) return;
  const had = pop.el.contains(document.activeElement);
  const d = pop.d;
  pop.el.remove();
  pop = null;
  document.removeEventListener('pointerdown', onOutside, true);
  document.removeEventListener('keydown', onEscape, true);
  if (refocus && had && d === active) d.ta.focus({ preventScroll: true });
}

function onOutside(e) {
  if (pop && !pop.el.contains(e.target) && !e.target.closest?.('.chmark')) closePopover(false);
}

function onEscape(e) {
  if (e.key === 'Escape' && pop && !pop.el.contains(e.target)) closePopover(false);
}

/** Puts hunk `h` back as it was (an edit: Ctrl+Z undoes it). */
function revert(h) {
  const d = active;
  closePopover(false);
  // (the hunks are worked out again if the text changed since: the one on the same line)
  const hunks = compute(d);
  if (!hunks) return;
  let hk = hunks.find((x) => x.from === h.from && x.to === h.to && x.kind === h.kind);
  if (!hk) {
    const k = hunkAt(hunks, h.from);
    if (k < 0) return;
    hk = hunks[k];
  }
  applyEdit(revertHunk(d.ta.value, hk));
  keepCaretInView();
  drawSoon(true);
}

// ---------------------------------------------------------------- by keyboard (the palette)

/** The caret's line in the open document. */
function caretLine() {
  const ta = active.ta;
  return lineOf(ta.value, caretAt(ta.selectionStart, ta.selectionEnd, ta.selectionDirection));
}

/** The open document has changes marked. */
export const hasChanges = () => marks.on && !!compute()?.length;

/** The caret is at a change. */
export const atChange = () => marks.on && hunkAt(compute() || [], caretLine()) >= 0;

/** Goes to the next change (`dir` 1) or the previous (-1), the caret at its start, and shows its old text. */
export function goChange(dir, focus = true) {
  const hunks = compute();
  if (!hunks?.length) return;
  const ta = active.ta;
  const k = stepHunk(hunks, pop ? pop.hunk.from : caretLine(), dir);
  const h = hunks[k];
  // (to the start of its first line; a removal's: the line after it)
  let at = 0;
  for (let i = 0; i < h.from; i++) {
    const nl = ta.value.indexOf('\n', at);
    if (nl < 0) { at = ta.value.length; break; }
    at = nl + 1;
  }
  ta.focus({ preventScroll: true });
  ta.setSelectionRange(at, at);
  keepCaretInView();
  drawSoon();
  // (once it is drawn where it is now)
  requestAnimationFrame(() => requestAnimationFrame(() => openPopover(h, focus)));
}

/** Shows the old text of the change at the caret. */
export function showChange() {
  const hunks = compute();
  const k = hunkAt(hunks || [], caretLine());
  // (after the palette, which gives the text the focus back as it closes)
  if (k >= 0) requestAnimationFrame(() => openPopover(hunks[k], true));
}

// ---------------------------------------------------------------- the setting

/** Shows the marks, or not. */
export function setMarks(on) {
  marks.on = on;
  $('changeMarks').checked = on;
  if (!on) clear();
  else marksSoon();
}

/** Takes the prefs' setting; the checkbox's change shows or hides them (`save`: keeps the prefs). */
export function initChanges(prefs, save) {
  marks.on = prefs.changeMarks !== false;
  $('changeMarks').checked = marks.on;
  $('changeMarks').addEventListener('change', (e) => {
    setMarks(e.target.checked);
    save();
  });
}
