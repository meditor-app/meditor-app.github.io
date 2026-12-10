// Completion: the repository's paths and the headings' anchors, listed under the caret while a
// link is typed; and emoji shortcodes, footnote and reference labels, a deck's directives and
// macros (completions.js).

import { suggest, headingAnchors } from '../linkassist.js';
import { suggestMore } from '../completions.js';
import { linkCheck } from './brokenlinks.js';
import { $, store, state } from './context.js';
import { eachSource, isMdDoc, isDeckDoc, draftKey, src, docId } from './document.js';
import { applyEdit } from './editor.js';
import { hl } from './highlighting.js';
import { mirror, prepareMirror, measureLines } from './scrollsync.js';

// ---------------------------------------------------------------- link completion
//
// In a Markdown document, typing a link's destination (after '](', '![…](', '[x]: ', or in an
// <img src>) lists the repository's paths there, relative to the file, and after '#' the
// anchors of its headings (linkassist.js). The list sits under the caret; Up/Down choose,
// Enter or Tab take one, Esc closes it, and Ctrl+Space asks for it. Taking a suggestion is an
// edit like any other (Ctrl+Z undoes it); taking a directory goes on inside it. While it is
// closed, Enter and Tab do what they always do.
//
// The same list, the same keys, for what completions.js finds at the caret: after `:` and two
// letters, emoji shortcodes (the emoji beside each name); after `[^`, the document's footnotes
// (at a line's start, those referenced and not yet defined); after `[text][`, its reference
// labels; in a jimbeamer deck, `@` at a line's start its directives and `\` and a letter its own
// macros and jimbeamer's. Ctrl+Space asks with less typed (`:` or `\` alone).

const sugg = { open: false, start: 0, end: 0, items: [], cur: 0, busy: false, explicit: false };

/** The headings of another Markdown file of the branch, if this browser has its text (a draft). */
function headingsOf(path) {
  const loc = state.loc;
  if (!loc) return null;
  const d = store.get(draftKey({ ...loc, path }));
  return d && typeof d.text === 'string' ? headingAnchors(d.text) : null;
}

/**
 * Shows (or updates, or closes) the suggestions for the caret, as it is in a link (or a
 * shortcode, a label …) being typed or not. `explicit`: asked for (Ctrl+Space), which a list
 * so opened stays while typing goes on in it.
 */
function refreshSuggest(explicit = false) {
  explicit ||= sugg.open && sugg.explicit;
  const ta = src();
  if (!isMdDoc() || ta.selectionStart !== ta.selectionEnd || document.activeElement !== ta) {
    closeSuggest();
    return;
  }
  const loc = state.loc;
  const tree = loc && state.tree && state.tree.ref === loc.ref ? state.tree.entries : null;
  // the debounced check's headings of this document are fresh enough, and spare a render per keystroke
  const headings = linkCheck.doc === docId() ? linkCheck.headings : null;
  const s = suggest(ta.value, ta.selectionStart, { docPath: loc?.path ?? null, entries: tree, headingsOf, headings })
    || suggestMore(ta.value, ta.selectionStart, { deck: isDeckDoc(), explicit });
  if (!s) {
    closeSuggest();
    return;
  }
  const keep = sugg.open && sugg.items[sugg.cur]?.value;
  Object.assign(sugg, { open: true, explicit, start: s.start, end: s.end, items: s.items.slice(0, 60) });
  sugg.cur = Math.max(0, sugg.items.findIndex((it) => it.value === keep));
  const list = $('suggest');
  list.replaceChildren(...sugg.items.map((it, i) => {
    const li = document.createElement('li');
    li.id = `suggest-${i}`;
    li.setAttribute('role', 'option');
    if (it.dir) li.className = 'dir';
    if (it.icon) {
      const ic = document.createElement('span');
      ic.className = 'icon';
      ic.setAttribute('aria-hidden', 'true');
      ic.textContent = it.icon;
      li.append(ic);
    }
    const nm = document.createElement('span');
    nm.className = 'nm';
    nm.textContent = it.label;
    li.append(nm);
    if (it.detail) {
      const d = document.createElement('span');
      d.className = 'detail';
      d.textContent = it.detail;
      li.append(d);
    }
    return li;
  }));
  list.hidden = false;
  ta.setAttribute('aria-expanded', 'true');
  markSuggest();
  placeSuggest();
}

export function closeSuggest() {
  if (!sugg.open) return;
  sugg.open = false;
  sugg.items = [];
  $('suggest').hidden = true;
  $('suggest').replaceChildren();
  const ta = src();
  ta.setAttribute('aria-expanded', 'false');
  ta.removeAttribute('aria-activedescendant');
}

function markSuggest() {
  const list = $('suggest');
  for (const li of list.children) li.setAttribute('aria-selected', String(li.id === `suggest-${sugg.cur}`));
  const li = list.children[sugg.cur];
  if (!li) return;
  src().setAttribute('aria-activedescendant', li.id);
  if (li.offsetTop < list.scrollTop) list.scrollTop = li.offsetTop;
  else if (li.offsetTop + li.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = li.offsetTop + li.offsetHeight - list.clientHeight;
}

/**
 * Puts the list under the caret, or above it if there is no room below. The caret's line is
 * where the highlighted copy drew it (or the hidden mirror's measure, with highlighting off);
 * where in that line, the mirror tells from the line's text up to the caret.
 */
function placeSuggest() {
  if (!sugg.open) return;
  const ta = src();
  const list = $('suggest');
  const text = ta.value;
  const pos = ta.selectionStart;
  const ls = text.lastIndexOf('\n', pos - 1) + 1;
  let line = 0;
  for (let i = text.indexOf('\n'); i >= 0 && i < ls; i = text.indexOf('\n', i + 1)) line++;
  const pad = prepareMirror();
  const el = hl.mode && hl.els[line];
  const lineTop = el ? el.offsetTop : measureLines()[line] ?? pad;
  const row = document.createElement('div');
  const mark = document.createElement('span');
  mark.textContent = '​';
  row.append(document.createTextNode(text.slice(ls, pos)), mark);
  mirror.replaceChildren(row);
  const x = mark.offsetLeft - ta.scrollLeft;
  const y = lineTop + (mark.offsetTop - row.offsetTop) - ta.scrollTop;
  const lh = mark.offsetHeight || parseFloat(getComputedStyle(ta).lineHeight) || 20;
  mirror.replaceChildren();
  const box = $('srcWrap');
  const w = list.offsetWidth;
  const h = list.offsetHeight;
  list.style.left = `${Math.max(4, Math.min(x, box.clientWidth - w - 4))}px`;
  const below = y + lh + 2;
  list.style.top = `${below + h > box.clientHeight && y - h - 2 > 0 ? y - h - 2 : below}px`;
}

/** Takes the suggestion `i`: an edit through applyEdit, so that Ctrl+Z undoes it. */
function acceptSuggest(i = sugg.cur) {
  const it = sugg.items[i];
  if (!it) return;
  const t = src().value;
  const caret = sugg.start + it.value.length;
  sugg.busy = true;
  try {
    applyEdit({ text: t.slice(0, sugg.start) + it.value + t.slice(sugg.end), start: caret, end: caret });
  } finally {
    sugg.busy = false;
  }
  if (it.dir) refreshSuggest();
  else closeSuggest();
}

/** The keys of an open list; true if the key was its. */
export function suggestKey(e) {
  if (e.key === ' ' && e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && isMdDoc()) {
    e.preventDefault();
    refreshSuggest(true);
    return true;
  }
  if (!sugg.open || e.isComposing || e.altKey || e.ctrlKey || e.metaKey) return false;
  const n = sugg.items.length;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    sugg.cur = (sugg.cur + (e.key === 'ArrowDown' ? 1 : -1) + n) % n;
    markSuggest();
  } else if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey) {
    acceptSuggest();
  } else if (e.key === 'Escape') {
    closeSuggest();
  } else {
    return false;
  }
  e.preventDefault();
  return true;
}

export function initSuggest() {
  const list = $('suggest');
  eachSource((ta) => {
    ta.addEventListener('input', () => {
      if (!sugg.busy) refreshSuggest();
    });
    ta.addEventListener('blur', closeSuggest);
    // the caret moved away (or along) without typing
    ta.addEventListener('click', () => { if (sugg.open) refreshSuggest(); });
    ta.addEventListener('keyup', (e) => {
      if (sugg.open && /^(ArrowLeft|ArrowRight|Home|End|PageUp|PageDown)$/.test(e.key)) refreshSuggest();
    });
    ta.addEventListener('scroll', placeSuggest, { passive: true });
  });
  // a press on the list must not take the focus from the text (which would close it)
  list.addEventListener('mousedown', (e) => e.preventDefault());
  list.addEventListener('click', (e) => {
    const li = e.target.closest('li[role="option"]');
    if (li) acceptSuggest(+li.id.slice('suggest-'.length));
  });
}
