// The source's line numbers: a gutter left of the text (each document's textarea has one, see
// document.js), its numbers the source's lines (not the rows they wrap onto), each at the top of
// its line's first row. Where the lines are drawn is what scroll sync measures already
// (scrollsync.js measureLines, which after an edit measures only the lines it changed); only
// the numbers near the visible part are drawn (linetops.js visibleLines), moved with the
// textarea's scroll like the highlighted copy, and drawn again once per frame at most, after
// the text, the size or the font changed. The caret's line (the status bar's "Ln") is
// emphasised. A click on a number selects its line; a drag, the lines it goes over. The marks
// of the lines changed are changes.js's, drawn as the numbers are (and with them off).

import { visibleLines, lineAtY, gutterDigits, lineOf } from '../linetops.js';
import { marksSoon, scrollMarks, marksResized } from './changes.js';
import { $ } from './context.js';
import { active, eachSource } from './document.js';
import { sync, measureLines, linesFit } from './scrollsync.js';

export const gutter = {
  on: true,
};

// what is drawn: whose, for which tops, lines [first, end), and their elements
const drawn = { d: null, tops: null, first: 0, end: 0, els: [], cur: -1 };
let caretLine = 0; // the caret's line (0-based), as updateStats found it
let frame = 0;

/** Shows the line numbers, or not. */
export function setLineNumbers(on) {
  gutter.on = on;
  $('sources').classList.toggle('numbered', on);
  // (the text is narrower or wider: it wraps anew)
  sync.lineTops = null;
  sync.previewBlocks = null;
  drawn.d = null;
  drawGutterSoon();
}

/** Draws the numbers again before the next frame (the text, the layout or the document in front changed). */
export function drawGutterSoon() {
  marksSoon(); // (the change marks, with the numbers or without: changes.js)
  if (!gutter.on || frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    drawGutter();
  });
}

/** The caret is on line `line` (0-based): its number is emphasised. */
export function setCaretLine(line) {
  caretLine = line;
  if (drawn.d !== active || drawn.cur === line) return;
  drawn.els[drawn.cur - drawn.first]?.classList.remove('cur');
  drawn.els[line - drawn.first]?.classList.add('cur');
  drawn.cur = line;
}

/** Moves the numbers with the textarea's scroll; draws those coming into sight. */
export function scrollGutter() {
  scrollMarks();
  const d = active;
  if (!gutter.on || !d.gutter || drawn.d !== d || settleTimer) return;
  const ta = d.ta;
  const top = ta.scrollTop;
  place(d.gutter.firstElementChild, top);
  const t = drawn.tops;
  // (the margin drawn around the visible part is a screen high: draw again before it runs out)
  if (t !== sync.lineTops || (drawn.first > 0 && t[drawn.first] > top) || (drawn.end < t.length - 1 && t[drawn.end] < top + ta.clientHeight)) drawGutter();
}

/** Moves the numbers up by the textarea's scroll (when it changed: a style set is laid out again, even unchanged). */
function place(box, top) {
  if (box.y === top) return;
  box.y = top;
  box.style.transform = `translateY(${-top}px)`;
}

function drawGutter() {
  const d = active;
  if (!gutter.on || !d.gutter || settleTimer || d.wrap.classList.contains('away')) return;
  const ta = d.ta;
  if (!ta.clientWidth) return; // (not shown: the rendered page alone)
  // (first: a digit more or fewer makes the gutter wider or narrower, and the text wrap anew)
  const digits = gutterDigits(lineOf(ta.value, Infinity) + 1);
  if (digits !== d.digits) {
    d.digits = digits;
    d.wrap.style.setProperty('--ln-digits', String(digits));
    sync.lineTops = null;
    sync.previewBlocks = null;
  }
  const tops = measureLines();
  const top = ta.scrollTop;
  const h = ta.clientHeight;
  const box = d.gutter.firstElementChild;
  place(box, top);
  const [first, end] = visibleLines(tops, Math.max(0, top - h), top + 2 * h);
  if (drawn.d === d && drawn.tops === tops && drawn.first === first && drawn.end === end) {
    setCaretLine(caretLine);
    return;
  }
  // (the elements drawn before are used again: a keystroke moves a few, or none)
  const els = drawn.d === d ? drawn.els : [];
  if (drawn.d !== d) box.replaceChildren();
  for (let i = first; i < end; i++) {
    let el = els[i - first];
    if (!el) {
      el = els[i - first] = document.createElement('div');
      el.top = null;
      box.append(el);
    }
    const k = String(i + 1);
    if (el.textContent !== k) el.textContent = k;
    if (el.top !== tops[i]) el.style.top = `${(el.top = tops[i])}px`;
    const cls = i === caretLine ? 'cur' : '';
    if (el.className !== cls) el.className = cls;
  }
  for (const el of els.splice(end - first)) el.remove();
  Object.assign(drawn, { d, tops, first, end, els, cur: caretLine });
}

// ---------------------------------------------------------------- selecting lines

let pointer = 'mouse'; // what pressed last: a mouse (a finger's tap on a number only puts the caret there)
let anchor = null; // a drag from a number: the line it began on

/** The line drawn at the pointer, if it is over the gutter. */
function lineAtPointer(ta, e, anywhere = false) {
  const r = ta.getBoundingClientRect();
  const g = active.gutter;
  if (!anywhere && (!gutter.on || !g || e.clientX - r.left >= g.offsetWidth)) return -1;
  return lineAtY(measureLines(), e.clientY - r.top + ta.scrollTop);
}

/** Selects lines `a` to `b` (either way round), their line breaks included. */
function selectLines(ta, a, b) {
  const lines = sync.lines; // (measureLines' own: the text's lines)
  const [from, to] = a <= b ? [a, b] : [b, a];
  let start = 0;
  for (let i = 0; i < from; i++) start += lines[i].length + 1;
  let end = start;
  for (let i = from; i <= to; i++) end += lines[i].length + 1;
  end = Math.min(end, ta.value.length);
  ta.focus({ preventScroll: true });
  ta.setSelectionRange(start, end, a <= b ? 'forward' : 'backward');
}

function onPointerDown(e) {
  pointer = e.pointerType;
}

function onMouseDown(e) {
  const ta = e.currentTarget;
  if (e.button !== 0 || pointer !== 'mouse' || ta !== active.ta) return;
  const line = lineAtPointer(ta, e);
  if (line < 0) return;
  e.preventDefault();
  // (shift: from the selection's other end, the one the caret is not at)
  const from = ta.selectionDirection === 'backward' ? ta.selectionEnd : ta.selectionStart;
  anchor = e.shiftKey ? lineOf(ta.value, from) : line;
  selectLines(ta, anchor, line);
  const move = (ev) => selectLines(ta, anchor, lineAtPointer(ta, ev, true));
  const up = () => {
    removeEventListener('mousemove', move);
    removeEventListener('mouseup', up);
  };
  addEventListener('mousemove', move);
  addEventListener('mouseup', up);
}

export function initGutter() {
  eachSource((ta) => {
    ta.addEventListener('pointerdown', onPointerDown);
    ta.addEventListener('mousedown', onMouseDown);
  });
  // a font that loads lays the text out anew
  document.fonts?.addEventListener('loadingdone', () => {
    sync.lineTops = null;
    drawGutterSoon();
  });
}

// A textarea wider or narrower wraps its text anew: all its lines are measured again, which
// takes a while in a long document (some 50 ms for 5,000 lines). Once, at once; while the panel
// keeps changing (a split or a window dragged), the numbers are hidden until it stops.
const SETTLE = 200;
let lastResize = -Infinity;
let settleTimer = 0;

/** The textarea `ta` changed size (a ResizeObserver's word). */
export function gutterResized(ta) {
  if (ta !== active.ta) return; // (it is measured as it comes to the front)
  marksResized(ta);
  if (!gutter.on) {
    if (!linesFit()) sync.lineTops = null; // (scroll sync measures them again as it needs them)
    return;
  }
  if (!linesFit()) {
    sync.lineTops = null;
    const now = performance.now();
    if (now - lastResize < SETTLE || settleTimer) {
      clearTimeout(settleTimer);
      active.gutter?.classList.add('settling');
      settleTimer = setTimeout(() => {
        settleTimer = 0;
        for (const el of document.querySelectorAll('.lngutter.settling')) el.classList.remove('settling');
        drawGutterSoon();
      }, SETTLE);
    }
    lastResize = now;
  }
  if (!settleTimer) drawGutterSoon();
}
