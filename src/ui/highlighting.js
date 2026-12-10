// The source's colours, and the find matches marked in it: drawSource brings them up to date
// with the text.

import { retokenize, rangesByLine, lineHtml, syntaxFor } from '../mdsyntax.js';
import { isDeck, fileLanguage } from '../filetypes.js';
import { changedLines, visibleLines, shiftWindow } from '../linetops.js';
import { $ } from './context.js';
import { docName, typedPath, src } from './document.js';
import { find } from './findbar.js';
import { measureLines, sync } from './scrollsync.js';
import { setHtml, insertHtml } from './html.js';

// ---------------------------------------------------------------- highlighting
//
// The textarea's own text is transparent (its caret and selection are not); under it lies a
// copy of the text, one div per line, coloured by mdsyntax.js (Markdown) or highlight.js
// (code, by the file's language: see filetypes.js) and laid out exactly alike:
// same font, padding, wrapping and width, and moved with the textarea's scroll. Find
// matches are marked in the same copy, so it is also shown, uncoloured and under visible
// text, while the find bar is open with highlighting off. An edit re-tokenizes only the
// lines it touched, and those after it whose state it changed (an opened code fence).
//
// Only the lines near the part in sight are drawn (a screen above and below it), as the line
// numbers are (gutter.js): the copy is a spacer as high as the lines above them, as the hidden
// copy of scrollsync.js measured them, then those lines, which the browser lays out as it does
// the textarea's. A short document is drawn whole, without measuring.

export const hl = {
  on: true,
  mode: '', // 'colour', 'plain' (find matches only) or '' (not shown)
  syntax: null, // the tokenizer (mdsyntax.js, syntaxFor) the colours are from
  lines: [], // the text drawn, by line
  states: [], // states[i]: the tokenizer's state before line i
  tokens: [],
  marks: [], // per line: the find marks on it, as a string
  marked: 0, // lines with find marks
  found: null, // the find marks by line (mdsyntax.js rangesByLine), or null
  els: [], // by line, the divs of those drawn: lines [first, end)
  first: 0,
  end: 0,
  top: 0, // the spacer's height: how far below the first line line `first` begins
  cover: [0, 0], // where the lines drawn begin and end, in the textarea's scrolled content
  fitW: 0, // the textarea's width when the copy was last fitted to it
};

// Each open document has its own copy (tabs): what `hl` says of it is kept with it while
// another is in front.
const FIELDS = Object.keys(hl).filter((k) => k !== 'on');
const blankState = () => ({ mode: '', syntax: null, lines: [], states: [], tokens: [], marks: [], marked: 0, found: null, els: [], first: 0, end: 0, top: 0, cover: [0, 0], fitW: 0 });
/** What `hl` says of the copy in front, to keep while another is. */
export function hlState() {
  return Object.fromEntries(FIELDS.map((k) => [k, hl[k]]));
}
/** Puts back what hlState() gave (null: a copy never drawn). */
export function setHlState(s) {
  Object.assign(hl, s || blankState());
}

// A document of up to this many lines is drawn whole; a longer one, near the part in sight.
const WHOLE = 500;
const ZWSP = '​'; // gives an empty line its height

/** The copy's spacer, and the box of the lines drawn under it. */
function parts() {
  const box = $('srcHlText');
  if (box.childElementCount !== 2) box.replaceChildren(document.createElement('div'), document.createElement('div'));
  return { spacer: box.firstElementChild, list: box.lastElementChild };
}

/** Line i as the copy draws it. */
const lineAt = (i) => lineHtml(hl.lines[i], hl.mode === 'colour' ? hl.tokens[i] || [] : [], hl.found?.get(i)) || ZWSP;

/** Draws line i again, if it is drawn. */
function redraw(i) {
  const el = hl.els[i];
  if (el) setHtml(el, lineAt(i));
}

/**
 * Draws lines [first, end): those drawn already stay as they are, those out of it go, the
 * others come (each run of them in one innerHTML: much faster than line by line).
 */
function render(first, end) {
  const { list } = parts();
  const els = hl.els;
  if (first >= hl.end || end <= hl.first) {
    // (nothing in common: all anew)
    for (let i = hl.first; i < hl.end; i++) els[i] = undefined;
    list.textContent = '';
  } else {
    for (let i = hl.first; i < hl.end; i++) {
      if ((i < first || i >= end) && els[i]) {
        els[i].remove();
        els[i] = undefined;
      }
    }
  }
  let prev = null; // the element of the line before, if drawn
  for (let i = first; i < end;) {
    if (els[i]) {
      prev = els[i++];
      continue;
    }
    const html = [];
    let j = i;
    for (; j < end && !els[j]; j++) html.push(`<div>${lineAt(j)}</div>`);
    if (prev) insertHtml(prev, 'afterend', html.join(''));
    else insertHtml(list, 'afterbegin', html.join(''));
    let el = prev ? prev.nextElementSibling : list.firstElementChild;
    for (; i < j; i++, el = el.nextElementSibling) els[i] = el;
    prev = els[j - 1];
  }
  hl.first = first;
  hl.end = end;
}

function setTop(y) {
  if (hl.top === y) return;
  hl.top = y;
  parts().spacer.style.height = `${y}px`;
}

/** Bring the highlighted copy up to date with the text and the find matches. */
export function drawSource() {
  // the file's language, by its name, or a script's by its #! line; plain text has none
  const text = src().value;
  const nl = text.indexOf('\n');
  const path = typedPath();
  let lang = path ? fileLanguage(path, text.slice(0, nl < 0 ? 200 : Math.min(nl, 200))) : 'markdown';
  if (lang === 'markdown' && isDeck(docName(), text)) lang = 'jimbeamer';
  const syntax = syntaxFor(lang);
  if (syntax !== hl.syntax) {
    hl.syntax = syntax;
    hl.lines = []; // all again
  }
  const want = hl.on && syntax ? 'colour' : find.open ? 'plain' : '';
  if (want !== hl.mode) {
    hl.mode = want;
    hl.lines = [];
    $('srcWrap').classList.toggle('coloured', want === 'colour');
    $('srcHl').hidden = !want;
    $('srcHlText').replaceChildren();
    Object.assign(hl, { els: [], first: 0, end: 0, top: 0, cover: [0, 0] });
    if (want) {
      fitHl();
      scrollHl();
    }
  }
  // (and no reading of the textarea's layout from here on: that would lay it out again
  // at every keystroke; its scroll events keep the copy in place)
  if (!want) return;
  const lines = text.split('\n');
  const found = find.open && find.matches.length
    ? rangesByLine(lines, find.matches, (k) => (k === find.cur ? 'hit cur' : 'hit')) : null;
  const colour = want === 'colour';
  const markKey = (i) => found?.get(i)?.map((m) => m.join(',')).join(';') || '';

  // the lines that changed: [a, newEnd) now, [a, oldEnd) before
  const old = hl.lines;
  const n = lines.length;
  const { a, oldEnd, newEnd } = changedLines(old, lines);
  hl.lines = lines;
  hl.found = found;

  // all at once: opening a file, a large paste, a code fence opened above the rest
  const drawAll = () => {
    let st = syntax?.start;
    hl.states = [st];
    hl.tokens = [];
    hl.marks = [];
    hl.marked = 0;
    for (let i = 0; i < n; i++) {
      if (colour) {
        const r = syntax.line(lines[i], st, lines[i + 1]);
        hl.tokens[i] = r.tokens;
        st = r.state;
        hl.states.push(st);
      }
      hl.marks[i] = markKey(i);
      if (hl.marks[i]) hl.marked++;
    }
    parts().list.textContent = '';
    hl.els = new Array(n);
    hl.first = hl.end = 0;
    place();
  };
  const MANY = 300;
  if (!old.length || newEnd - a > MANY) {
    drawAll();
    return;
  }

  // the lines whose colours may have changed: [a - 1, end)
  let end = newEnd;
  if (colour) {
    end = retokenize(lines, hl.tokens, hl.states, a, oldEnd, newEnd, MANY, syntax);
    if (end < 0) {
      drawAll();
      return;
    }
  }
  hl.marks.splice(a, oldEnd - a, ...Array.from({ length: newEnd - a }, (_, k) => markKey(a + k)));

  // the lines replaced go, and those drawn below them move up or down
  for (let i = Math.max(a, hl.first); i < Math.min(oldEnd, hl.end); i++) hl.els[i]?.remove();
  hl.els.splice(a, oldEnd - a, ...new Array(newEnd - a));
  const win = shiftWindow(hl.first, hl.end, a, oldEnd, newEnd);
  if (win) {
    [hl.first, hl.end] = [win[0], Math.min(win[1], n)];
    render(hl.first, hl.end); // (the lines typed drawn)
  } else {
    // (an edit from above reaching into them: drawn anew where they are now, see place)
    for (const el of hl.els) el?.remove();
    hl.els = new Array(n);
    hl.first = hl.end = 0;
  }
  for (let i = Math.max(0, a - 1); i < end; i++) if (i < a || i >= newEnd) redraw(i);

  // find marks that came, went or moved
  if (found || hl.marked) {
    hl.marked = 0;
    for (let i = 0; i < n; i++) {
      const k = markKey(i);
      if (k !== hl.marks[i]) {
        hl.marks[i] = k;
        redraw(i);
      }
      if (k) hl.marked++;
    }
  }
  place();
}

/** Draws the lines near those in sight: a short document's at once, a long one's before the next frame. */
function place() {
  const n = hl.lines.length;
  if (n > WHOLE) {
    placeSoon();
    return;
  }
  render(0, n);
  setTop(0);
  hl.cover = [-Infinity, Infinity];
}

let frame = 0;
function placeSoon() {
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    placeWindow();
  });
}

/** Draws the lines a screen above and below those in sight, under a spacer as high as the lines above them. */
function placeWindow() {
  const n = hl.lines.length;
  if (!hl.mode || settling) return;
  if (n <= WHOLE) {
    place();
    return;
  }
  const ta = src();
  if (!ta.clientWidth) return; // (not shown: the rendered page alone; drawn once it is, see fitHl)
  const tops = measureLines();
  if (tops.length !== n + 1) return; // (the text changed and drawSource is yet to see it: it calls again)
  const top = ta.scrollTop;
  const h = ta.clientHeight;
  const [first, end] = visibleLines(tops, Math.max(0, top - h), top + 2 * h);
  render(first, end);
  setTop(tops[first] - tops[0]);
  hl.cover = [first > 0 ? tops[first] : -Infinity, end < n ? tops[end] : Infinity];
  watchFonts();
}

let fontsWatched = false;
/** A font that loads lays the text out anew: the spacer is measured again. */
function watchFonts() {
  if (fontsWatched) return;
  fontsWatched = true;
  document.fonts?.addEventListener('loadingdone', () => {
    sync.lineTops = null;
    if (hl.lines.length > WHOLE) placeSoon();
  });
}

// A textarea wider or narrower wraps its text anew, and where the lines drawn begin is measured
// again, which takes a while in a long document. Once, at once; while it keeps changing (a split
// or a window dragged), the textarea's own text is shown, uncoloured, until it stops (as the line
// numbers are hidden then: gutter.js).
const SETTLE = 200;
let lastResize = -Infinity;
let settling = 0;

/** The copy is as wide and high as the textarea's inside (without its scrollbar). */
export function fitHl() {
  if (!hl.mode) return;
  const ta = src();
  const s = $('srcHl').style;
  const w = ta.clientWidth;
  s.width = `${w}px`;
  s.height = `${ta.clientHeight}px`;
  if (hl.lines.length > WHOLE) {
    if (w !== hl.fitW && hl.fitW) {
      const now = performance.now();
      if (now - lastResize < SETTLE || settling) settle();
      lastResize = now;
    }
    placeSoon();
  }
  hl.fitW = w;
}

function settle() {
  clearTimeout(settling);
  const wrap = $('srcWrap');
  const box = $('srcHl');
  const mode = hl.mode;
  wrap.classList.remove('coloured');
  box.hidden = true;
  settling = setTimeout(() => {
    settling = 0;
    // (as the copy is now, if it is still in front)
    const m = wrap === $('srcWrap') ? hl.mode : mode;
    wrap.classList.toggle('coloured', m === 'colour');
    box.hidden = !m;
    placeSoon();
  }, SETTLE);
}

/** Moves the copy with the textarea's scroll; draws the lines coming into sight. */
export function scrollHl() {
  if (!hl.mode) return;
  const ta = src();
  const top = ta.scrollTop;
  $('srcHlText').style.transform = `translate(${-ta.scrollLeft}px, ${-top}px)`;
  // (the margin drawn around the part in sight is a screen high: drawn again before it runs out)
  if (hl.lines.length > WHOLE && (top < hl.cover[0] || top + ta.clientHeight > hl.cover[1])) placeSoon();
}
