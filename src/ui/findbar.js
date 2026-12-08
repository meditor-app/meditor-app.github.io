// Find and replace in the source: the bar above it, its keys, and the matches, which
// highlighting.js marks.

import {
  findAll, matchFrom, matchBefore, replaceOne, replaceAll, escapeRegExp, MAX_MATCHES, anchorAfter,
  findOptionKey, shortcutText, commandHeld,
} from '../find.js';
import { $, IS_MAC, keyInfo, state, phone, status } from './context.js';
import { src } from './document.js';
import { applyEdit, updateStats } from './editor.js';
import { drawSource } from './highlighting.js';
import { sync, measureLines } from './scrollsync.js';
import { setView } from './view.js';

// ---------------------------------------------------------------- find and replace
//
// Ctrl+F (Ctrl+H with replace; ⌘F, ⌥⌘F on macOS) in the editor opens a bar above the
// text. The matches are found by find.js; the current one is selected in the textarea, and
// all of them are marked in the highlighted copy, which also tells where the current one
// is drawn.

export const find = {
  open: false,
  opts: { caseSensitive: false, wholeWord: false, regex: false },
  matches: [],
  cur: -1, // index of the current match, or -1 when the selection is on none
  capped: false,
  error: '',
  anchor: 0, // where a changed query looks for its first match from
};

export function openFind(replace) {
  const ta = src();
  const input = $('findInput');
  if (state.view === 'preview') setView(phone.matches ? 'edit' : 'split');
  // the selected text becomes the query, unless it is the current match already
  const s = ta.value.slice(ta.selectionStart, ta.selectionEnd);
  const m = find.open && find.matches[find.cur];
  const onMatch = m && m.start === ta.selectionStart && m.end === ta.selectionEnd;
  // (vim's normal mode selects the character under its cursor: no query)
  if (s && !s.includes('\n') && s.length <= 200 && !onMatch && ta.dataset.vim !== 'normal') input.value = find.opts.regex ? escapeRegExp(s) : s;
  find.anchor = ta.selectionStart;
  if (!find.open) {
    find.open = true;
    $('findBar').hidden = false;
    showReplace(replace);
    sync.lineTops = null;
  } else if (replace) showReplace(true);
  const to = replace && input.value ? $('replaceInput') : input;
  to.focus();
  to.select();
  searchText(true);
  drawSource();
  reveal();
}

export function closeFind() {
  if (!find.open) return;
  find.open = false;
  find.matches = [];
  find.cur = -1;
  $('findBar').hidden = true;
  sync.lineTops = null;
  drawSource();
  src().focus();
}

function showReplace(on) {
  $('replaceRow').hidden = !on;
  $('replaceToggle').setAttribute('aria-expanded', String(on));
}

/** Find the matches again; `jump` makes the first one from the anchor current and selects it. */
export function searchText(jump) {
  const ta = src();
  const r = findAll(ta.value, $('findInput').value, find.opts);
  find.matches = r.matches;
  find.capped = r.capped;
  find.error = r.error;
  if (jump) {
    find.cur = matchFrom(find.matches, find.anchor);
    if (find.cur >= 0) select();
  } else {
    // still on a match if the selection is exactly one
    const i = matchFrom(find.matches, ta.selectionStart);
    const m = find.matches[i];
    find.cur = m && m.start === ta.selectionStart && m.end === ta.selectionEnd ? i : -1;
  }
  showCount();
}

function select() {
  const m = find.matches[find.cur];
  src().setSelectionRange(m.start, m.end);
  updateStats();
}

function showCount() {
  const c = $('findCount');
  const q = $('findInput').value;
  const n = find.matches.length;
  const total = find.capped ? `${MAX_MATCHES.toLocaleString()}+` : n.toLocaleString();
  c.textContent = find.error || !q ? find.error
    : !n ? 'no matches'
      : find.cur >= 0 ? `${(find.cur + 1).toLocaleString()} of ${total}` : `${total} found`;
  c.title = find.error ? `not a valid regular expression: ${find.error}` : '';
  const bad = !!find.error || (!!q && !n);
  c.classList.toggle('bad', bad);
  $('findInput').classList.toggle('bad', bad);
  for (const id of ['findPrev', 'findNext', 'replaceOne', 'replaceAll']) $(id).disabled = !n;
}

/** Scroll the textarea so that the current match is in view, if it is not. */
function reveal() {
  const m = find.matches[find.cur];
  if (!m) return;
  const ta = src();
  // the highlighted copy is laid out like the textarea, so its mark is where the match is
  // drawn, wrapping included; an empty match has no mark, but its line's top will do
  const el = $('srcHlText').querySelector('.cur');
  let top;
  let bottom;
  if (el) {
    top = el.offsetTop;
    bottom = top + el.offsetHeight;
  } else {
    const tops = measureLines();
    const line = ta.value.slice(0, m.start).split('\n').length - 1;
    top = tops[line];
    bottom = tops[line + 1];
  }
  const view = ta.clientHeight;
  if (top < ta.scrollTop + 4 || bottom > ta.scrollTop + view - 4) ta.scrollTop = Math.max(0, top - view / 3);
}

/** To the next (1) or previous (-1) match, from the current one or from the selection. */
export function step(dir) {
  const n = find.matches.length;
  if (!n) return;
  const ta = src();
  const m = find.matches[find.cur];
  const on = m && m.start === ta.selectionStart && m.end === ta.selectionEnd;
  find.cur = on ? (find.cur + dir + n) % n
    : dir > 0 ? matchFrom(find.matches, ta.selectionEnd) : matchBefore(find.matches, ta.selectionStart);
  find.anchor = find.matches[find.cur].start;
  select();
  showCount();
  drawSource();
  reveal();
}

function replaceCurrent() {
  const ta = src();
  const m = find.matches[find.cur];
  if (!m || m.start !== ta.selectionStart || m.end !== ta.selectionEnd) {
    step(1);
    return;
  }
  const r = replaceOne(ta.value, m, $('findInput').value, $('replaceInput').value, find.opts);
  if (r) {
    find.anchor = anchorAfter(r, m);
    applyEdit({ text: r.text, start: r.end, end: r.end });
  }
  searchText(true);
  drawSource();
  reveal();
  $('replaceInput').focus();
}

function replaceEvery() {
  const ta = src();
  const r = replaceAll(ta.value, $('findInput').value, $('replaceInput').value, find.opts);
  if (!r.count) return;
  // one edit, so one Ctrl+Z undoes it
  applyEdit({ text: r.text, start: r.first, end: r.first });
  status(`Replaced ${r.count.toLocaleString()} ${r.count === 1 ? 'match' : 'matches'}.`);
  $('replaceInput').focus();
}

export function initFind() {
  const input = $('findInput');
  // every tooltip's shortcuts as on macOS, when on it (⌘B, not Ctrl+B: ⌃B moves the caret)
  for (const el of document.querySelectorAll('[title]')) el.title = shortcutText(el.title, IS_MAC);
  input.addEventListener('input', () => {
    searchText(true);
    drawSource();
    reveal();
  });
  for (const b of document.querySelectorAll('[data-find-opt]')) {
    b.addEventListener('click', () => {
      const o = b.dataset.findOpt;
      find.opts[o] = !find.opts[o];
      b.setAttribute('aria-pressed', String(find.opts[o]));
      searchText(true);
      drawSource();
      reveal();
    });
  }
  // the buttons leave the focus where it was (the find field, or the text)
  for (const b of $('findBar').querySelectorAll('button')) b.addEventListener('mousedown', (e) => e.preventDefault());
  $('findNext').addEventListener('click', () => step(1));
  $('findPrev').addEventListener('click', () => step(-1));
  $('findClose').addEventListener('click', closeFind);
  $('replaceToggle').addEventListener('click', () => {
    showReplace($('replaceRow').hidden);
    if (!$('replaceRow').hidden) $('replaceInput').focus();
  });
  $('replaceOne').addEventListener('click', replaceCurrent);
  $('replaceAll').addEventListener('click', replaceEvery);
  $('findOpen').addEventListener('click', () => openFind(false));
  $('findBar').addEventListener('keydown', (e) => {
    const mod = commandHeld(e, IS_MAC);
    if (e.key === 'Escape') {
      e.preventDefault();
      closeFind();
      return;
    }
    const opt = findOptionKey(keyInfo(e), IS_MAC);
    if (opt) {
      e.preventDefault();
      $('findBar').querySelector(`[data-find-opt="${opt}"]`).click();
      return;
    }
    if (e.key !== 'Enter' || e.isComposing) return;
    if (e.target === input) {
      e.preventDefault();
      step(e.shiftKey ? -1 : 1);
    } else if (e.target === $('replaceInput')) {
      e.preventDefault();
      if (mod) replaceEvery();
      else replaceCurrent();
    }
  });
}
