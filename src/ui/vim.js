// Vim key bindings in the source (the *vim* setting, off unless chosen). src/vim.js is the
// machine; here the keys of the textarea in front go to it, and what it answers is done:
// a command's change goes in through applyEdit (one step of the document's undo history, a
// draft, the preview, the line numbers, as any edit), its selection is set, and the mode,
// the keys typed so far and the messages are shown in the line under the source, which is
// also the command line (: / ?).
//
// In normal and visual mode the textarea is read-only, so that nothing types into it (an
// input method, a paste, a tap on a phone) and the keys are vim's; the character under the
// cursor is selected, which app.css draws as a block. In insert mode it is the plain
// textarea: typing, input methods, autocorrect cancelling, link completion and the toolbar
// work as always, until Esc (or Ctrl+[), and the command that began it and what was typed
// become one undo step. Shortcuts vim does not take (Ctrl+S, Ctrl+F, Ctrl+P, Ctrl+Z, ⌘ ones)
// stay the page's, and nothing is taken from the find bar, menus or dialogs, which have the
// keyboard while they are open.
//
// vim.js itself is loaded only when vim is on (at start, or when it is turned on): until it is
// in (a moment, from the app's cache), the textarea is read-only already, and the keys meant
// for vim are held and then given to it in order (typed into the text if one of them began
// insert mode, into the command line if one opened it), so that none is lost or typed raw.

import { vimKey } from '../vimkey.js';
import { indentUnit } from '../edit.js';
import { fileLanguage } from '../filetypes.js';
import { visibleLines } from '../linetops.js';
import { $, IS_MAC, K, phone, state, store, status } from './context.js';
import { active, blank, tabs, eachSource, src, isMdDoc, typedPath } from './document.js';
import { report } from './errors.js';
import { applyEdit, undoRedo, updateStats } from './editor.js';
import { measureLines } from './scrollsync.js';
import { closeSuggest } from './suggest.js';
import { savePrefs } from './view.js';

let vim = null; // the machine (vim.js's Vim), once loaded
let lineNo = null; // (vim.js's)
let loading = null;
const early = []; // the keys typed for vim before it was loaded: {ta, k}
let shown = null; // what was last set in the textarea: {ta, text, start, end}
let mark = null; // where the change under way began in its document's undo history: {doc, m}
let pointer = false; // the mouse (a finger) is down in the source
const hooks = { save: async () => false, quit: () => {} };
const history = { ':': [], '/': [] };
let histAt = -1;
// The first time vim is turned on here, its line says how to type and how to turn it off, until
// a key goes to vim: one who turned it on by mistake otherwise sees a block cursor and keys
// that do nothing (#130).
let hint = '';

/** `save()`: what Ctrl+S does (a promise of 'dialog', or of whether the file was saved); `quit()`: closes the tab in front. */
export function initVim({ save, quit }) {
  Object.assign(hooks, { save, quit });
  eachSource((ta) => {
    ta.addEventListener('keydown', onKey, true);
    ta.addEventListener('pointerdown', () => { pointer = true; });
    ta.addEventListener('focus', () => setTimeout(() => onSelection(false)));
    lock(ta);
  });
  const up = () => {
    if (!pointer) return;
    pointer = false;
    setTimeout(() => onSelection(true));
  };
  addEventListener('pointerup', up, true);
  addEventListener('pointercancel', up, true);
  document.addEventListener('selectionchange', () => onSelection(false));
  $('vim').addEventListener('change', (e) => {
    const first = e.target.checked && !store.get(K.vimHinted, false);
    setVim(e.target.checked);
    if (first) {
      store.set(K.vimHinted, true);
      // (the settings: under the source's ⚙, on a phone in its ⋯ menu)
      hint = `vim keys on: i to type, Esc for commands; turn them off in ${phone.matches ? '⋯' : '⚙'} above the source`;
      say(vim?.status().label ?? '', '', '');
    }
    savePrefs();
  });
  $('vimForm').addEventListener('submit', (e) => {
    e.preventDefault();
    closePrompt(true);
  });
  $('vimCmd').addEventListener('keydown', onPromptKey);
  $('vimCmd').addEventListener('blur', () => { if (!$('vimForm').hidden) closePrompt(false, false); });
}

/** Turns the bindings on or off (the setting). */
export function setVim(on) {
  state.vim = on;
  $('vim').checked = on;
  $('vimBar').hidden = !on;
  if (vim) {
    vim.mode = 'normal';
    vim.keys = [];
  }
  shown = null;
  mark = null;
  hint = '';
  early.length = 0;
  for (const d of [blank, ...tabs.items]) if (d.ta) lock(d.ta);
  if (!on) {
    $('vimForm').hidden = true;
    return;
  }
  if (!vim) {
    say('', '');
    loadVim();
    return;
  }
  start();
}

/** vim is on and loaded: it takes the text in front as it is. */
function start() {
  const ta = src();
  if (ta !== blank.ta) {
    vim.sync(ta.value, ta.selectionStart);
    render(result(), document.activeElement === ta);
  }
  say('', '');
}

/** Loads vim.js; once it is in, vim starts, with the keys typed meanwhile. */
function loadVim() {
  loading ??= import('../vim.js').then((m) => {
    vim = new m.Vim();
    lineNo = m.lineNo;
    if (!state.vim) return;
    start();
    replay();
  }).catch((e) => {
    loading = null;
    report(e, 'loading the vim keys');
    if (!state.vim) return;
    setVim(false); // (for now: the setting stays, for the next start)
    status(`The vim keys could not be loaded (${e.message}): they are off for now.`, 'warn');
  });
}

/** A textarea as the mode wants it: read-only (and drawn as such) but in insert mode. */
function lock(ta, mode = vim?.mode ?? 'normal') {
  if (ta === blank.ta) return; // (read-only always: no document's)
  if (!state.vim) {
    delete ta.dataset.vim;
    ta.readOnly = false;
    return;
  }
  ta.dataset.vim = mode;
  ta.readOnly = mode !== 'insert';
}

/** The machine's state, as a result with nothing done. */
function result() {
  vim.begin();
  return vim.result();
}

/** The textarea in front as vim knows it: if it changed (another document, an edit, a click), vim takes it as it is. */
function ensure(ta) {
  if (shown?.ta !== ta) {
    if (vim.mode === 'insert' || vim.mode === 'replace') mark = null; // (left in another document)
    vim.mode = 'normal';
    vim.keys = [];
  }
  vim.opts.indent = () => (isMdDoc() ? '  ' : indentUnit(ta.value, fileLanguage(typedPath()) === 'make'));
  if (shown?.ta === ta && shown.text === ta.value && shown.start === ta.selectionStart && shown.end === ta.selectionEnd) return;
  vim.sync(ta.value, ta.selectionStart, ta.selectionEnd, ta.selectionDirection);
}

/** The selection changed, or the textarea was focused (`byPointer`: a click, a drag, a tap ended). */
function onSelection(byPointer) {
  const ta = src();
  if (!state.vim || !vim || pointer || ta === blank.ta || document.activeElement !== ta || !$('vimForm').hidden) return;
  if (shown?.ta === ta && shown.text === ta.value && shown.start === ta.selectionStart && shown.end === ta.selectionEnd) return;
  if (vim.mode === 'insert') {
    ensure(ta);
    return;
  }
  // a selection made with the mouse is visual mode, and so is all of the text (Ctrl+A, Select
  // All: so that Ctrl+C copies it); one made otherwise (Ctrl+Z, the find bar) leaves the
  // cursor at its start
  const all = ta.selectionStart === 0 && ta.selectionEnd === ta.value.length;
  if (!byPointer && !all && ta.selectionEnd > ta.selectionStart) ta.setSelectionRange(ta.selectionStart, ta.selectionStart);
  if (shown?.ta !== ta) vim.mode = 'normal';
  vim.sync(ta.value, ta.selectionStart, ta.selectionEnd, ta.selectionDirection);
  render(result(), true);
}

function onKey(e) {
  if (!state.vim || e.isComposing || e.keyCode === 229) return;
  const ta = e.currentTarget;
  if (ta !== src() || ta === blank.ta || !$('menu').hidden || document.querySelector('dialog[open]')) return;
  if (!vim) {
    // (vim.js is on its way: the key is held for it, as it would take it)
    const k = vimKey(e, IS_MAC);
    if (!k || (k === '<Esc>' && !early.length)) return;
    hint = '';
    stop(e);
    early.push({ ta, k });
    return;
  }
  ensure(ta);
  const k = vimKey(e, IS_MAC);
  if (k) hint = ''; // (a key for vim: the hint has done its work)
  if (vim.mode === 'insert') {
    if (k !== '<Esc>' && k !== '<C-[>') return;
    stop(e);
    closeSuggest();
    const caret = ta.selectionDirection === 'backward' ? ta.selectionStart : ta.selectionEnd;
    render(vim.endInsert(ta.value, caret));
    return;
  }
  if (!k) return; // a shortcut of the page's, a modifier
  // Esc with nothing to cancel: the page's (the find bar, the drawer)
  if (k === '<Esc>' && vim.mode === 'normal' && !vim.keys.length) return;
  stop(e);
  if (/^(?:[HML]|<C-[du]>)$/.test(k)) vim.view = view(ta);
  render(vim.key(k));
}

/**
 * vim.js is in: the keys typed while it loaded, in order, as if they came now; those typed in
 * insert mode go into the text, those after a ':' or '/' into the command line. (Into the
 * document they were typed in only.)
 */
function replay() {
  for (const { ta, k } of early.splice(0)) {
    if (ta !== src() || !state.vim) return;
    if (!$('vimForm').hidden) {
      promptKey(k);
      continue;
    }
    ensure(ta);
    if (vim.mode === 'insert') {
      typeKey(ta, k);
      continue;
    }
    if (k === '<Esc>' && vim.mode === 'normal' && !vim.keys.length) continue;
    if (/^(?:[HML]|<C-[du]>)$/.test(k)) vim.view = view(ta);
    render(vim.key(k));
  }
}

/** A held key, in insert mode: typed, a line broken, a character deleted, or insert mode left. */
function typeKey(ta, k) {
  if (k === '<Esc>' || k === '<C-[>') {
    closeSuggest();
    render(vim.endInsert(ta.value, ta.selectionEnd));
    return;
  }
  const t = ta.value;
  const s = ta.selectionStart;
  const e = ta.selectionEnd;
  const typed = k === '<CR>' ? '\n' : [...k].length === 1 ? k : null;
  if (typed !== null) applyEdit({ text: t.slice(0, s) + typed + t.slice(e), start: s + typed.length, end: s + typed.length });
  else if (k === '<BS>' && e > 0) {
    const from = s < e ? s : s - [...t.slice(Math.max(0, s - 2), s)].at(-1).length;
    applyEdit({ text: t.slice(0, from) + t.slice(e), start: from, end: from });
  }
  // (anything else, arrows and the like, is not replayed)
}

/** A held key, with the command line open. */
function promptKey(k) {
  const input = $('vimCmd');
  if (k === '<CR>') closePrompt(true);
  else if (k === '<Esc>' || k === '<C-[>' || (k === '<BS>' && !input.value)) closePrompt(false);
  else if (k === '<BS>') input.value = [...input.value].slice(0, -1).join('');
  else if ([...k].length === 1) input.value += k;
}

function stop(e) {
  e.preventDefault();
  e.stopImmediatePropagation();
}

/** The lines in sight: {first, last}. */
function view(ta) {
  const tops = measureLines(true);
  const [first, end] = visibleLines(tops, ta.scrollTop, ta.scrollTop + ta.clientHeight);
  return { first, last: Math.max(first, end - 1) };
}

/** Does what result `r` of the machine says. `focus` false: the textarea is not focused (vim turned on from the menu). */
function render(r, focus = true) {
  const ta = src();
  if (r.begin) mark = { doc: active, m: active.undo.mark() };
  if (r.changed && r.text !== ta.value) applyEdit({ text: r.text, start: r.sel[0], end: r.sel[1] });
  if (r.end && mark) {
    if (mark.doc === active) active.undo.squash(mark.m);
    mark = null;
  }
  lock(ta, r.mode);
  if (focus && document.activeElement !== ta) ta.focus({ preventScroll: true });
  ta.setSelectionRange(r.sel[0], r.sel[1], r.sel[2]);
  shown = { ta, text: ta.value, start: ta.selectionStart, end: ta.selectionEnd };
  if (r.scroll) scrollFor(ta, r.scroll);
  reveal(ta, r.jump);
  updateStats();
  say(r.label, r.keys, r.error || r.msg || '', !!r.error);
  if (r.clipboard !== undefined) {
    navigator.clipboard?.writeText(r.clipboard).catch(() => say(vim.status().label, '', 'the clipboard could not be written', true));
  }
  if (r.readClipboard) {
    const read = navigator.clipboard?.readText ? navigator.clipboard.readText() : Promise.reject();
    read.then((t) => t, () => null).then((t) => {
      if (src() !== ta) return;
      ensure(ta); // (the text as it is now: keys may have been typed while it was read)
      render(vim.clipboard(t));
    });
  }
  if (r.prompt) openPrompt(r.prompt);
  if (r.cmd) run(r.cmd);
}

/** Shows the mode (`label`), the keys of the command being typed, and a message. */
function say(label, keys, msg = null, bad = false) {
  $('vimMode').textContent = label;
  $('vimKeys').textContent = keys;
  if (msg !== null) {
    $('vimMsg').textContent = msg || hint;
    $('vimMsg').classList.toggle('bad', bad);
    $('vimMsg').classList.toggle('hint', !msg && !!hint);
  }
}

/** The cursor kept in sight; after a jump (G, a search) in the middle, if it was out of it. */
function reveal(ta, jump) {
  const tops = measureLines(true);
  const l = lineNo(ta.value, vim.cursor);
  const top = tops[l];
  const bottom = tops[l + 1] ?? top + 20;
  if (top === undefined) return;
  const h = ta.clientHeight;
  const line = Math.min(bottom - top, 40);
  if (top >= ta.scrollTop && bottom <= ta.scrollTop + h) return;
  if (jump) ta.scrollTop = Math.max(0, top - h / 2);
  else if (top < ta.scrollTop) ta.scrollTop = Math.max(0, top - line);
  else ta.scrollTop = bottom - h + line;
}

/** Ctrl+D, Ctrl+U, zz, zt, zb. */
function scrollFor(ta, how) {
  const h = ta.clientHeight;
  if (how === 'halfdown') ta.scrollTop += h / 2;
  else if (how === 'halfup') ta.scrollTop -= h / 2;
  else {
    const tops = measureLines(true);
    const top = tops[lineNo(ta.value, vim.cursor)] ?? 0;
    ta.scrollTop = how === 'top' ? top - 14 : how === 'bottom' ? top - h + 40 : top - h / 2;
  }
}

/** What the page does for vim: undo, :w, :q, :set nu. */
async function run(cmd) {
  const ta = src();
  switch (cmd.name) {
    case 'undo': case 'redo': {
      for (let i = 0; i < cmd.count; i++) undoRedo(cmd.name);
      // (the cursor at the change's start, in normal mode)
      vim.mode = 'normal';
      vim.sync(ta.value, ta.selectionStart);
      render(result());
      return;
    }
    case 'write':
      await hooks.save();
      return;
    case 'writequit': {
      const saved = await hooks.save();
      if (saved === 'dialog') say('', '', 'commit in the dialog, then :q to close the tab');
      else if (saved) hooks.quit();
      return;
    }
    case 'quit':
      hooks.quit();
      return;
    case 'set': {
      const box = $('lineNumbers');
      if (cmd.value === 'toggle' || box.checked !== cmd.value) box.click();
      return;
    }
    default:
  }
}

// ---------------------------------------------------------------- the command line

function openPrompt({ kind, init }) {
  $('vimKind').textContent = kind;
  $('vimForm').hidden = false;
  $('vimMsg').hidden = true;
  const input = $('vimCmd');
  input.value = init;
  histAt = -1;
  input.focus();
  input.setSelectionRange(init.length, init.length);
}

/** Leaves the command line: entered (`ok`), or not; back to the source (`refocus`). */
function closePrompt(ok, refocus = true) {
  const kind = $('vimKind').textContent;
  const line = $('vimCmd').value;
  $('vimForm').hidden = true;
  $('vimMsg').hidden = false;
  const ta = src();
  if (refocus) ta.focus({ preventScroll: true });
  if (ok) {
    const h = history[kind === ':' ? ':' : '/'];
    if (line && h.at(-1) !== line) h.push(line);
  }
  render(ok ? vim.submit(line) : vim.cancel(), refocus);
}

function onPromptKey(e) {
  const input = e.currentTarget;
  if (e.isComposing) return;
  if (e.key === 'Escape' || (e.ctrlKey && (e.key === '[' || e.key === 'c'))
      || (e.key === 'Backspace' && !input.value)) {
    e.preventDefault();
    e.stopPropagation();
    closePrompt(false);
    return;
  }
  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
    e.preventDefault();
    const h = history[$('vimKind').textContent === ':' ? ':' : '/'];
    if (!h.length) return;
    histAt = e.key === 'ArrowUp' ? (histAt < 0 ? h.length - 1 : Math.max(0, histAt - 1)) : histAt < 0 ? -1 : histAt + 1;
    if (histAt >= h.length) histAt = -1;
    input.value = histAt < 0 ? '' : h[histAt];
  }
}
