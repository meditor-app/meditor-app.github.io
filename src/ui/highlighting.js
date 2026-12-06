// The source's colours, and the find matches marked in it: drawSource brings them up to date
// with the text.

import { retokenize, rangesByLine, lineHtml, syntaxFor } from '../mdsyntax.js';
import { isDeck, fileLanguage } from '../filetypes.js';
import { $ } from './context.js';
import { docName, typedPath, src } from './document.js';
import { find } from './findbar.js';

// ---------------------------------------------------------------- highlighting
//
// The textarea's own text is transparent (its caret and selection are not); under it lies a
// copy of the text, one div per line, coloured by mdsyntax.js (Markdown) or highlight.js
// (code, by the file's language: see filetypes.js) and laid out exactly alike:
// same font, padding, wrapping and width, and moved with the textarea's scroll. Find
// matches are marked in the same copy, so it is also shown, uncoloured and under visible
// text, while the find bar is open with highlighting off. An edit re-tokenizes only the
// lines it touched, and those after it whose state it changed (an opened code fence).

export const hl = {
  on: true,
  mode: '', // 'colour', 'plain' (find matches only) or '' (not shown)
  syntax: null, // the tokenizer (mdsyntax.js, syntaxFor) the colours are from
  lines: [], // the text drawn, by line
  states: [], // states[i]: the tokenizer's state before line i
  tokens: [],
  marks: [], // per line: the find marks drawn on it, as a string
  marked: 0, // lines with find marks
  els: [], // the lines' divs
};

// Each open document has its own copy (tabs): what `hl` says of it is kept with it while
// another is in front.
const FIELDS = ['mode', 'syntax', 'lines', 'states', 'tokens', 'marks', 'marked', 'els'];
/** What `hl` says of the copy in front, to keep while another is. */
export function hlState() {
  return Object.fromEntries(FIELDS.map((k) => [k, hl[k]]));
}
/** Puts back what hlState() gave (null: a copy never drawn). */
export function setHlState(s) {
  Object.assign(hl, s || { mode: '', syntax: null, lines: [], states: [], tokens: [], marks: [], marked: 0, els: [] });
}

// The lines' divs are grouped in blocks of CHUNK, so that the browser lays out again only
// the block an edit touched, not a container of thousands of lines. Blocks are not
// rebalanced as lines come and go; a full draw evens them out.
const CHUNK = 64;
const ZWSP = '\u200b'; // gives an empty line its height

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
  const box = $('srcHlText');
  if (want !== hl.mode) {
    hl.mode = want;
    hl.lines = [];
    $('srcWrap').classList.toggle('coloured', want === 'colour');
    $('srcHl').hidden = !want;
    if (!want) {
      box.replaceChildren();
      hl.els = [];
    } else {
      fitHl();
      scrollHl();
    }
  }
  // (and no reading of the textarea's layout from here on: that would lay it out again
  // at every keystroke; its scroll events keep the copy in place)
  if (!want) return;
  const lines = text.split('\n');
  const marks = find.open && find.matches.length
    ? rangesByLine(lines, find.matches, (k) => (k === find.cur ? 'hit cur' : 'hit')) : null;
  const colour = want === 'colour';
  const markKey = (i) => marks?.get(i)?.map((m) => m.join(',')).join(';') || '';
  const draw = (i) => {
    hl.marks[i] = markKey(i);
    hl.els[i].innerHTML = lineHtml(lines[i], colour ? hl.tokens[i] : [], marks?.get(i)) || ZWSP;
  };

  // the lines that changed: [a, newEnd) now, [a, oldEnd) before
  const old = hl.lines;
  const n = lines.length;
  let a = 0;
  while (a < n && a < old.length && lines[a] === old[a]) a++;
  let b = 0;
  while (b < n - a && b < old.length - a && lines[n - 1 - b] === old[old.length - 1 - b]) b++;
  const newEnd = n - b;
  const oldEnd = old.length - b;
  hl.lines = lines;

  // all at once: one innerHTML is much faster than hundreds of lines one by one
  const drawAll = () => {
    let st = syntax?.start;
    hl.states = [st];
    hl.tokens = [];
    hl.marks = [];
    hl.marked = 0;
    const html = [];
    for (let i = 0; i < n; i++) {
      if (colour) {
        const r = syntax.line(lines[i], st, lines[i + 1]);
        hl.tokens[i] = r.tokens;
        st = r.state;
        hl.states.push(st);
      }
      hl.marks[i] = markKey(i);
      if (hl.marks[i]) hl.marked++;
      if (i % CHUNK === 0) html.push(i ? '</div><div>' : '<div>');
      html.push(`<div>${lineHtml(lines[i], colour ? hl.tokens[i] : [], marks?.get(i)) || ZWSP}</div>`);
    }
    box.innerHTML = html.join('') + '</div>';
    hl.els = [...box.querySelectorAll(':scope > div > div')];
  };
  const MANY = 300;
  if (!old.length || newEnd - a > MANY) {
    // opening a file, a large paste
    drawAll();
    return;
  }

  const fresh = newEnd - a;
  hl.marks.splice(a, oldEnd - a, ...new Array(fresh).fill(null));
  const added = Array.from({ length: fresh }, () => document.createElement('div'));
  const removed = hl.els.splice(a, oldEnd - a, ...added);
  for (const el of removed) el.remove();
  if (a > 0) hl.els[a - 1].after(...added);
  else if (hl.els[fresh]) hl.els[fresh].before(...added);
  else (box.firstElementChild || box.appendChild(document.createElement('div'))).append(...added);

  if (colour) {
    // the lines whose colours may have changed; if that is far (a code fence opened above
    // the rest of the document), everything again
    const end = retokenize(lines, hl.tokens, hl.states, a, oldEnd, newEnd, MANY, syntax);
    if (end < 0) {
      drawAll();
      return;
    }
    for (let i = Math.max(0, a - 1); i < end; i++) draw(i);
  } else {
    for (let i = a; i < newEnd; i++) draw(i);
  }

  // find marks that came, went or moved
  if (marks || hl.marked) {
    hl.marked = 0;
    for (let i = 0; i < n; i++) {
      const k = markKey(i);
      if (k !== hl.marks[i]) draw(i);
      if (k) hl.marked++;
    }
  }
}

/** The copy is as wide and high as the textarea's inside (without its scrollbar). */
export function fitHl() {
  if (!hl.mode) return;
  const ta = src();
  const s = $('srcHl').style;
  s.width = `${ta.clientWidth}px`;
  s.height = `${ta.clientHeight}px`;
}

export function scrollHl() {
  if (!hl.mode) return;
  const ta = src();
  $('srcHlText').style.transform = `translate(${-ta.scrollLeft}px, ${-ta.scrollTop}px)`;
}
