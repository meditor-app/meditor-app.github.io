// The editor: its text replaced or edited (undoably), what follows a change, its keys and
// toolbar commands, and autocorrect.

import {
  wrap, togglePrefix, orderedList, taskList, heading, link, codeBlock, table, rule, indent, continueList,
  countWords, indentUnit, newlineIndent, isSubstitution, inFence,
} from '../edit.js';
import {
  formatTable, nextCell, tableEnter, addRow, removeRow, addColumn, removeColumn, inTable,
} from '../table.js';
import { commandHeld } from '../find.js';
import { undoShortcut, diffSpan } from '../undo.js';
import { fileLanguage } from '../filetypes.js';
import { lineOf, caretAt } from '../linetops.js';
import { scheduleLinkCheck } from './brokenlinks.js';
import { marksSoon } from './changes.js';
import { updateCommitButton } from './commit.js';
import { $, IS_MAC, keyInfo, drafts, state, phone } from './context.js';
import { active, blank, tabs, eachSource, isMdDoc, hasPreview, typedPath, src, sel, isDirty, local, localDirty } from './document.js';
import { find, closeFind, searchText } from './findbar.js';
import { drawGutterSoon, setCaretLine } from './gutter.js';
import { drawSource } from './highlighting.js';
import { saveDraftNow } from './keepdrafts.js';
import { openMenu } from './menus.js';
import { showMergeBanner } from './merge.js';
import { paste } from './paste.js';
import { renderPreview, renderDelay, workerCounts } from './preview.js';
import { sync, keepCaretInView } from './scrollsync.js';
import { suggestKey } from './suggest.js';
import { markTab } from './tabs.js';
import { setView, savePrefs } from './view.js';

// ---------------------------------------------------------------- the editor

/** Replace the whole text (opening a file); `undoable` keeps it on the undo stack. */
export function setText(text, undoable = false) {
  const ta = src();
  if (undoable) {
    applyEdit({ text, start: 0, end: 0 });
    return;
  }
  ta.value = text;
  active.undo.reset(text);
  sync.lineTops = null;
  onTextChanged();
}

/** The user changed the text (an input event of the textarea in front). */
export function onInput(e) {
  if (ownEdit) return; // (applyEdit's: it does what follows an edit itself, once)
  // (typing is one step of the undo history at a time; meditor's own edits, and what an input
  // method composes, a step each: see undo.js)
  // (the caret: where the edit ends, most likely; diffSpan compares around it, #132)
  if (!e.isComposing) active.undo.record(src().value, e.inputType, src().selectionEnd);
  drafts.edit();
  onTextChanged();
}

// ---------------------------------------------------------------- undo
//
// Each document has its own undo history (undo.js): the browser's is one for the whole page,
// all tabs' textareas together. Ctrl+Z and the others, and Undo and Redo from the browser's
// menus, go to it; edits made through execCommand still go to the browser's too, unused.

/** Undo (`which`: 'undo') or redo ('redo') in the document in front. */
export function undoRedo(which) {
  const ta = src();
  const h = active.undo;
  if (active === blank) return;
  h.record(ta.value); // (an edit no event told of)
  const e = which === 'undo' ? h.undo() : h.redo();
  if (!e) return;
  ta.focus({ preventScroll: true });
  ta.setRangeText(e.insert, e.at, e.at + e.remove);
  ta.setSelectionRange(e.select[0], e.select[1]);
  keepCaretInView();
  drafts.edit();
  onTextChanged();
}

/** In a textarea: its undo keys, and the browser's Undo and Redo, are the document's. */
function initUndo(ta) {
  ta.addEventListener('keydown', (e) => {
    const which = undoShortcut(keyInfo(e), IS_MAC);
    if (!which || e.isComposing) return;
    e.preventDefault();
    undoRedo(which);
  });
  ta.addEventListener('beforeinput', (e) => {
    if (e.inputType !== 'historyUndo' && e.inputType !== 'historyRedo') return;
    e.preventDefault();
    undoRedo(e.inputType === 'historyUndo' ? 'undo' : 'redo');
  });
  ta.addEventListener('compositionend', () => active.undo.record(ta.value));
}

/** Apply an edit computed by edit.js through the browser, so Ctrl+Z can undo it. */
export function applyEdit(r) {
  const ta = src();
  const old = ta.value;
  const { at: p, del, ins } = diffSpan(old, r.text, r.end);
  const s = old.length - p - del.length;
  // (vim's normal mode keeps the textarea read-only: not for its own edits, nor the toolbar's)
  const locked = ta.readOnly && !!ta.dataset.vim;
  if (locked) ta.readOnly = false;
  ta.focus();
  ta.setSelectionRange(p, old.length - s);
  let ok = false;
  ownEdit = true; // not a substitution, whatever the selection
  try {
    ok = ins ? document.execCommand('insertText', false, ins) : (p === old.length - s || document.execCommand('delete'));
  } catch { ok = false; } finally {
    ownEdit = false;
    if (locked) ta.readOnly = true;
  }
  if (!ok || ta.value !== r.text) {
    ta.value = r.text;
  }
  ta.setSelectionRange(r.start, r.end);
  active.undo.record(ta.value, '', r.end);
  drafts.edit();
  onTextChanged();
}

// ---------------------------------------------------------------- autocorrect
//
// With *autocorrect* off, what is typed stays as typed: no smart quotes or dashes, no text
// replacements, no autocorrection (macOS above all; the Markdown and LaTeX they corrupt).
// The attributes stop what the browser honours them for (Chrome on macOS: all of it, through
// autocorrect="off"); the rest is cancelled as it arrives (isSubstitution, edit.js). Spelling
// is still underlined.

let ownEdit = false; // applyEdit is editing
export const subst = {
  on: true, // substitutions allowed (the browser's and system's default)
  sel: [0, 0], // the selection last seen made by the user
  picked: false, // the context menu was opened since the user last typed
};

export function applySubstitution() {
  for (const d of [blank, ...tabs.items]) if (d.ta) substitutionOf(d.ta);
}

function substitutionOf(ta) {
  if (subst.on) {
    ta.removeAttribute('autocorrect');
    ta.removeAttribute('writingsuggestions');
  } else {
    ta.setAttribute('autocorrect', 'off');
    ta.setAttribute('writingsuggestions', 'false');
  }
}

export function initSubstitution() {
  eachSource((ta) => {
    substitutionOf(ta);
    substitutionIn(ta);
    initUndo(ta);
  });
  document.addEventListener('selectionchange', () => {
    const ta = src();
    if (document.activeElement === ta) subst.sel = [ta.selectionStart, ta.selectionEnd];
  });
  $('substitute').addEventListener('change', (e) => {
    subst.on = e.target.checked;
    savePrefs();
    applySubstitution();
  });
}

function substitutionIn(ta) {
  const seen = () => { subst.sel = [ta.selectionStart, ta.selectionEnd]; };
  // what the user does to the selection; a substitution's selection comes with none of these
  ta.addEventListener('keydown', () => { subst.picked = false; seen(); });
  ta.addEventListener('input', seen);
  ta.addEventListener('pointerup', seen);
  ta.addEventListener('select', seen);
  ta.addEventListener('focus', seen);
  ta.addEventListener('contextmenu', () => { subst.picked = true; });
  ta.addEventListener('beforeinput', (e) => {
    if (subst.on || ownEdit) return;
    const [s, t] = [ta.selectionStart, ta.selectionEnd];
    if (!isSubstitution({
      inputType: e.inputType,
      data: e.data,
      composing: e.isComposing,
      replaced: ta.value.slice(s, t),
      chosen: s === subst.sel[0] && t === subst.sel[1],
      picked: subst.picked,
    })) return;
    e.preventDefault();
    // Chrome selected what it meant to replace, Safari may move the caret once it has given
    // up: back to where the user left it
    const [a, b] = subst.sel;
    const value = ta.value;
    ta.setSelectionRange(a, b);
    setTimeout(() => {
      if (ta.value === value && (ta.selectionStart !== a || ta.selectionEnd !== b)) ta.setSelectionRange(a, b);
    });
  });
}

const COMMANDS = {
  bold: (s) => wrap(s, '**', '**', 'bold text'),
  italic: (s) => wrap(s, '*', '*', 'italic text'), // '_' does not work inside a word
  strike: (s) => wrap(s, '~~', '~~', 'struck text'),
  code: (s) => wrap(s, '`', '`', 'code'),
  h1: (s) => heading(s, 1),
  h2: (s) => heading(s, 2),
  h3: (s) => heading(s, 3),
  ul: (s) => togglePrefix(s, '- '),
  ol: (s) => orderedList(s),
  task: (s) => taskList(s),
  quote: (s) => togglePrefix(s, '> '),
  link: (s) => link(s),
  image: (s) => link(s, true),
  codeblock: (s) => codeBlock(s),
  table: (s) => table(s),
  rule: (s) => rule(s),
};

export function command(name, button = null, viaKeyboard = false) {
  if (state.view === 'preview') setView(phone.matches ? 'edit' : 'split');
  // the table button, in a table: what to do with it
  if (name === 'table' && button && inTable(sel())) {
    openTableMenu(button, viaKeyboard);
    return;
  }
  applyEdit(COMMANDS[name](sel()));
}

const TABLE_ACTIONS = [
  ['format table', formatTable, 'pad the columns to their widest cell'],
  ['add row below', addRow, 'a new row under this one (Tab in the last cell, or Enter at the end of the last row, add one too)'],
  ['add column after', addColumn, 'a new column right of this one'],
  ['delete row', removeRow, 'remove this row (not the header)'],
  ['delete column', removeColumn, 'remove this column'],
];

function openTableMenu(button, viaKeyboard) {
  const s = sel();
  openMenu(button, TABLE_ACTIONS.map(([label, fn, title]) => ({
    label, title, disabled: !fn(s), run: () => { const r = fn(sel()); if (r) applyEdit(r); },
  })), viaKeyboard);
}

export let draftTimer;
export let renderTimer;
export function onTextChanged() {
  sync.linesStale = true;
  if (find.open) searchText(false);
  drawSource();
  drawGutterSoon();
  updateDirty();
  updateStats();
  scheduleLinkCheck();
  if (active.merging) showMergeBanner();
  clearTimeout(draftTimer);
  draftTimer = setTimeout(saveDraftNow, 400);
  clearTimeout(renderTimer);
  if (!hasPreview()) return;
  renderTimer = setTimeout(() => renderPreview(), renderDelay());
}

export function updateDirty() {
  const was = $('dirty').hidden;
  $('dirty').hidden = !isDirty() && !localDirty();
  markTab(active);
  // the save button's tooltip says whether there is anything to save
  if (local && was !== $('dirty').hidden) updateCommitButton();
  marksSoon(); // (committed, saved, merged: the base the change marks are against may be another)
}


// The word count reads the whole text: tens of milliseconds in a long document. So a long
// document's count comes from the render worker, after its page (#132: noteWords); until it
// does, the count shown is the one before the edit, or '…' for a document not yet counted.
// Without the worker (GitHub renders the page, or there is no worker), a long document is
// counted here, but not at every keystroke: once typing (or pasting) pauses. A short one is
// counted at once.
const counted = []; // the last few texts counted, {text, n}: several documents' (tabs)
let wordsTimer;

/** `text` has `n` words (counted by the render worker). */
export function noteWords(text, n) {
  remember(text, n);
  if (text === src().value) updateStats();
}

function remember(text, n) {
  const i = counted.findIndex((c) => c.text === text);
  if (i >= 0) counted.splice(i, 1);
  counted.push({ text, n });
  if (counted.length > 3) counted.shift();
}

/** The word count to show for `text` (the open document's): a number, or null if not yet known. */
function wordCount(text) {
  const known = counted.findLast((c) => c.text === text);
  if (known) return (active.words = known.n);
  clearTimeout(wordsTimer);
  if (text.length > 20000) {
    const worker = workerCounts(text);
    if (worker || active.words !== undefined) {
      // (with the worker, this is only in case its count does not come: the rendering
      // failed, or the page was not rendered again, its text being one rendered before)
      wordsTimer = setTimeout(() => {
        const now = src().value;
        if (counted.some((c) => c.text === now)) return;
        if (now.length > 20000) remember(now, countWords(now));
        updateStats();
      }, worker ? 3000 : 500);
      return active.words ?? null;
    }
  }
  const n = countWords(text);
  remember(text, n);
  return (active.words = n);
}

export function updateStats() {
  const ta = src();
  const text = ta.value;
  // (the caret's line, as the line numbers emphasise it)
  const at = caretAt(ta.selectionStart, ta.selectionEnd, ta.selectionDirection);
  const line = lineOf(text, at);
  setCaretLine(line);
  const col = at - (at ? text.lastIndexOf('\n', at - 1) : -1);
  const n = isMdDoc() ? wordCount(text) : undefined;
  const words = n === undefined ? '' : `${n === null ? '…' : n.toLocaleString()} words · `;
  $('stats').textContent = `Ln ${line + 1}, Col ${col} · ${words}${(lineOf(text, text.length) + 1).toLocaleString()} lines`;
}

export function onKeyDown(e) {
  if (suggestKey(e)) return;
  const ta = src();
  const mod = e.ctrlKey || e.metaKey;
  const md = isMdDoc();
  // Ctrl+Shift+V (⌘⇧V): the paste that follows is plain text, as it was
  if (mod && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'v') {
    paste.plainPaste = true;
    setTimeout(() => { paste.plainPaste = false; }, 500);
  }
  if (md && commandHeld(e, IS_MAC) && !e.altKey) {
    const k = e.key.toLowerCase();
    const map = { b: 'bold', i: 'italic', k: 'link', e: 'code', 1: 'h1', 2: 'h2', 3: 'h3' };
    if (map[k] && !e.shiftKey) {
      e.preventDefault();
      command(map[k]);
      return;
    }
  }
  if (e.key === 'Escape' && find.open && !e.isComposing) {
    e.preventDefault();
    closeFind();
    return;
  }
  if (e.key === 'Tab' && !mod && !e.altKey) {
    e.preventDefault();
    // in a table: to the next (previous) cell, unless several lines are selected
    const s = sel();
    const cell = md && !s.text.slice(s.start, s.end).includes('\n') ? nextCell(s, e.shiftKey) : null;
    applyEdit(cell || indent(s, e.shiftKey, md ? null : indentUnit(ta.value, fileLanguage(typedPath()) === 'make')));
    return;
  }
  if (e.key === 'Enter' && !mod && !e.shiftKey && !e.altKey && !e.isComposing) {
    const s = sel();
    // (in a fenced code block, as in a code file: the new line indented like the one it breaks)
    const r = !md ? newlineIndent(s) : tableEnter(s) || continueList(s)
      || (inFence(s.text, s.text.lastIndexOf('\n', s.start - 1) + 1) ? newlineIndent(s) : null);
    if (r) {
      e.preventDefault();
      applyEdit(r);
      // keep the new line in view
      if (ta.selectionEnd === ta.value.length) ta.scrollTop = ta.scrollHeight;
    }
  }
}
