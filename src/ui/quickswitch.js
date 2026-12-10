// The quick switcher (go to…, Ctrl+P): to a file of the branch, or a heading of the document.

import { escapeHtml } from '../markdown.js';
import { dirname, basename } from '../links.js';
import { quickOpenShortcut } from '../find.js';
import { isMarkdown } from '../filetypes.js';
import { jimbeamerLoaded, loadJimbeamer, latexLoaded, loadLatex } from '../renderjob.js';
import { parseQuery, withMode, rankFiles, highlightHtml, outline, filterHeadings } from '../quickopen.js';
import { filterCommands, shortcutListKey } from '../commands.js';
import { $, IS_MAC, keyInfo, K, store, state } from './context.js';
import { isMdDoc, isDeckDoc, isTexDoc, renderer, src } from './document.js';
import { updateStats } from './editor.js';
import { report } from './errors.js';
import { go, notTextKey, notTextReason } from './navigation.js';
import { actionOf, initPalette } from './palette.js';
import { caretBox } from './scrollsync.js';
import { closeSuggest } from './suggest.js';
import { draftPaths } from './tree.js';
import { closeDrawer } from './view.js';
import { setHtml } from './html.js';

// ---------------------------------------------------------------- the quick switcher
//
// Ctrl+P (or "go to…"): a dialog that fuzzy-matches what is typed against the files of the
// branch that meditor opens (those the file list does not grey out), recent ones first; or,
// after '#' (or '@'), against the open document's headings, its outline. Without a
// repository, the recent files of any repository stand in for the file list. After '>', it
// is a command palette: meditor's commands, with their keys; after '?' (or opened by Ctrl+/,
// or ? where it types nothing), the list of its keyboard shortcuts. The pure parts are in
// quickopen.js and commands.js; what each command does, in palette.js.

// (files: what quickFiles gave, kept while the dialog is open: not listed again at each
// keystroke; after: the command chosen, run once the dialog has closed and given the focus back)
const quick = { mode: 'file', items: [], cur: -1, files: null, after: null };
const QUICK_MAX = 100;

/** The branch's files that open as text, and the new ones that so far exist as drafts. */
function quickFiles() {
  const repo = state.repo;
  const tree = state.tree;
  if (!repo || !tree) return [];
  const loc = { owner: repo.owner, name: repo.name, ref: tree.ref };
  const out = [];
  for (const e of tree.entries) {
    if (e.type !== 'file') continue;
    if (notTextReason(e.path, e.size, state.notText.get(notTextKey({ ...loc, path: e.path })))) continue;
    out.push(e.path);
  }
  for (const d of draftPaths()) out.push(d);
  if (state.loc?.path && state.doc.isNew) out.push(state.loc.path);
  return out;
}

export function openQuick(mode = 'file') {
  const dlg = $('quickDlg');
  const input = $('quickInput');
  if (!dlg.open) {
    if (document.querySelector('dialog[open]')) return;
    closeSuggest();
    input.value = withMode('', mode);
    dlg.showModal();
  } else if (parseQuery(input.value).mode !== mode) {
    input.value = withMode(input.value, mode);
  }
  renderQuick();
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
}

/** The list for what is typed. */
function renderQuick() {
  const { mode, text } = parseQuery($('quickInput').value);
  quick.mode = mode;
  for (const b of document.querySelectorAll('[data-quick]')) b.setAttribute('aria-pressed', String(b.dataset.quick === mode));
  $('quickList').setAttribute('aria-label', { heading: 'headings', command: 'commands', shortcut: 'keyboard shortcuts' }[mode] ?? 'files');
  let note = '';
  let best = 0;
  if (mode === 'command' || mode === 'shortcut') {
    // the commands that can be run now; the shortcuts all (those of what cannot be done now
    // are still worth knowing)
    const shortcuts = mode === 'shortcut';
    quick.items = filterCommands(text, undefined, { mac: IS_MAC, shortcuts }).flatMap((h) => {
      const action = actionOf(h.cmd.id);
      const can = !!action && action.available();
      if (!shortcuts && !can) return [];
      return [{ kind: 'command', ...h, action: can ? action : null }];
    });
    note = quick.items.length ? '' : shortcuts ? 'No shortcut matches.' : 'No command matches.';
  } else if (mode === 'heading') {
    // (a deck's frames are jimbeamer's to tell: it is loaded first, if no deck was rendered yet)
    const deck = isMdDoc() && isDeckDoc();
    const jb = deck && jimbeamerLoaded();
    if (deck && !jb) {
      loadJimbeamer().then(() => { if ($('quickDlg').open && quick.mode === 'heading') renderQuick(); }, () => {});
    }
    // (and a LaTeX file's headings are latex.js's)
    const tex = isTexDoc();
    const lx = tex && latexLoaded();
    if (tex && !lx) loadLatex().then(() => { if ($('quickDlg').open && quick.mode === 'heading') renderQuick(); }, () => {});
    const heads = tex ? (lx ? lx.latexOutline(src().value) : [])
      : !isMdDoc() || (deck && !jb) ? [] : deck ? jb.jimbeamerOutline(src().value) : outline(src().value);
    const r = filterHeadings(text, heads);
    quick.items = r.items.slice(0, 500).map((h) => ({ kind: 'heading', ...h }));
    best = r.best;
    note = tex && !lx ? 'Reading the LaTeX file’s headings…'
      : !isMdDoc() && !tex ? 'No headings: this is not a Markdown or LaTeX file.'
      : deck && !jb ? 'Reading the deck’s frames…'
        : !heads.length ? 'No headings in this document.'
          : !quick.items.length ? 'No heading matches.' : '';
  } else if (state.repo && state.tree) {
    const cur = state.loc;
    const same = (r) => r.owner === state.repo.owner && r.name === state.repo.name && r.ref === state.tree.ref;
    const recent = store.get(K.recent, []).filter(same).map((r) => r.path);
    if (quick.files?.tree !== state.tree) quick.files = { tree: state.tree, paths: quickFiles() };
    const hits = rankFiles(text, quick.files.paths, { recent, current: cur?.path, limit: QUICK_MAX, isMarkdown });
    const loc = { owner: state.repo.owner, name: state.repo.name, ref: state.tree.ref };
    quick.items = hits.map((h) => ({ kind: 'file', ...h, loc: { ...loc, path: h.path } }));
    note = !quick.items.length ? (text ? 'No file matches.' : 'No files on this branch.') : '';
  } else {
    // no repository open: the recent files, of whichever repository
    const recent = store.get(K.recent, []);
    const byKey = new Map(recent.map((r) => [`${r.owner}/${r.name}@${r.ref}/${r.path}`, r]));
    const hits = rankFiles(text, [...byKey.keys()], { recent: [...byKey.keys()], limit: QUICK_MAX });
    quick.items = hits.map((h) => {
      const r = byKey.get(h.path);
      const off = h.path.length - r.path.length;
      return { kind: 'file', path: r.path, positions: h.positions.map((p) => p - off), recent: true, loc: r, where: `${r.owner}/${r.name} @ ${r.ref}` };
    });
    note = !recent.length ? 'No repository is open, and no recent files: type # to go to a heading of the scratchpad.'
      : !quick.items.length ? 'No recent file matches. (No repository is open: only the recent files are listed.)' : '';
  }
  $('quickNote').textContent = note;
  $('quickNote').hidden = !note;
  const ul = $('quickList');
  ul.replaceChildren(...quick.items.map((it, i) => {
    const li = document.createElement('li');
    li.id = `quick-${i}`;
    li.setAttribute('role', 'option');
    li.dataset.i = i;
    if (it.kind === 'command') {
      const { cmd, action } = it;
      const on = action?.checked?.();
      li.className = `command${action ? '' : ' info'}`;
      setHtml(li, `<span class="nm">${highlightHtml(cmd.label, it.positions)}</span>`
        + (on ? '<span class="tag">on</span>' : on === false && cmd.setting ? '<span class="tag">off</span>' : '')
        + `<span class="detail">${escapeHtml(cmd.hint ?? '')}</span>`
        + (it.keys.length ? `<span class="keys">${it.keys.map((k) => `<kbd>${escapeHtml(k)}</kbd>`).join(' ')}</span>` : ''));
      if (cmd.hint) li.title = cmd.hint;
    } else if (it.kind === 'heading') {
      li.className = `heading lv${Math.min(6, Math.max(1, it.level))}`;
      setHtml(li, `<span class="nm">${highlightHtml(it.text, it.positions)}</span><span class="detail">line ${it.line + 1}</span>`);
    } else {
      const dir = dirname(it.path);
      const off = dir ? dir.length + 1 : 0;
      li.className = 'file' + (isMarkdown(it.path) ? '' : ' txt') + (it.path === state.loc?.path && state.repo ? ' current' : '');
      const where = it.where ? `${escapeHtml(it.where)}${dir ? ' : ' : ''}` : '';
      setHtml(li, `<span class="nm">${highlightHtml(basename(it.path), it.positions, off)}</span>`
        + `<span class="detail">${where}${highlightHtml(dir, it.positions)}</span>`
        + (it.recent && !it.where ? '<span class="tag">recent</span>' : ''));
      li.title = it.where ? `${it.where} : ${it.path}` : it.path;
    }
    return li;
  }));
  moveQuick(quick.items.length ? Math.max(0, best) : -1);
}

/** Make item `i` the chosen one (-1: none), and keep it in sight. */
function moveQuick(i) {
  quick.cur = i;
  const input = $('quickInput');
  for (const li of $('quickList').children) li.setAttribute('aria-selected', String(+li.dataset.i === i));
  const li = i >= 0 ? $(`quick-${i}`) : null;
  if (li) {
    input.setAttribute('aria-activedescendant', li.id);
    li.scrollIntoView({ block: 'nearest' });
  } else input.removeAttribute('aria-activedescendant');
}

function chooseQuick(i = quick.cur) {
  const it = quick.items[i];
  if (!it) return;
  if (it.kind === 'command') {
    const a = it.action;
    if (!a) return; // (a key to press where it works: nothing to run from here)
    if (a.quick) {
      openQuick(a.quick);
      return;
    }
    quick.after = a.run;
    $('quickDlg').close();
    return;
  }
  $('quickDlg').close();
  if (it.kind === 'heading') {
    goToLine(it.line);
    return;
  }
  closeDrawer();
  go(it.loc);
}

/**
 * Puts the caret at the start of source line `line` and scrolls both panels there: the
 * editor near its top, the rendered page by sync scroll, or (when sync scroll does not
 * apply) to the block of that line. `focus`: the editor takes it (a phone's keyboard comes up).
 */
export function goToLine(line, { focus = true } = {}) {
  const ta = src();
  let pos = 0;
  for (let k = 0; k < line && pos >= 0; k++) pos = ta.value.indexOf('\n', pos) + 1 || -1;
  if (pos < 0) pos = ta.value.length;
  if (focus) ta.focus({ preventScroll: true });
  ta.setSelectionRange(pos, pos);
  if (state.view !== 'preview') ta.scrollTop = Math.max(0, caretBox(pos).top - ta.clientHeight / 6);
  if (state.view === 'preview' || (state.view === 'split' && !state.sync) || renderer() === 'github') {
    const el = $('preview').querySelector(`[data-line="${line}"]:not(input)`);
    if (el) el.scrollIntoView({ block: 'start' });
  }
  updateStats();
}

function quickKey(e) {
  const n = quick.items.length;
  if (e.isComposing) return;
  if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !e.altKey && n) {
    e.preventDefault();
    const d = e.key === 'ArrowDown' ? 1 : -1;
    moveQuick(quick.cur < 0 ? (d > 0 ? 0 : n - 1) : (quick.cur + d + n) % n);
  } else if ((e.key === 'PageDown' || e.key === 'PageUp') && n) {
    e.preventDefault();
    moveQuick(Math.min(n - 1, Math.max(0, quick.cur + (e.key === 'PageDown' ? 10 : -10))));
  } else if (e.key === 'Enter') {
    e.preventDefault();
    chooseQuick();
  } else if (quickOpenShortcut(keyInfo(e), IS_MAC)) {
    // Ctrl+P again: the next one
    e.preventDefault();
    if (n) moveQuick((quick.cur + 1) % n);
  }
}

/** `save`: what Ctrl+S does, for the palette's command. */
export function initQuick({ save } = {}) {
  initPalette({ save });
  const input = $('quickInput');
  input.addEventListener('input', renderQuick);
  input.addEventListener('keydown', quickKey);
  const ul = $('quickList');
  ul.addEventListener('mousedown', (e) => e.preventDefault()); // the focus stays in the field
  ul.addEventListener('click', (e) => {
    const li = e.target.closest('li[data-i]');
    if (li) chooseQuick(+li.dataset.i);
  });
  for (const b of document.querySelectorAll('[data-quick]')) {
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', () => openQuick(b.dataset.quick));
  }
  // a click on the backdrop (outside the dialog's box) closes it
  $('quickDlg').addEventListener('click', (e) => {
    if (e.target !== $('quickDlg')) return;
    const r = e.target.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) $('quickDlg').close();
  });
  // back to the text, where it was left (or where chooseQuick put it)
  $('quickDlg').addEventListener('close', () => {
    quick.files = null; // (listed again when it opens next)
    if (state.view !== 'preview') src().focus({ preventScroll: true });
    // a command chosen: now that the focus is back (where it may open a menu, or a dialog)
    const after = quick.after;
    quick.after = null;
    if (!after) return;
    try {
      Promise.resolve(after()).catch((e) => report(e, 'running a command', { notice: true }));
    } catch (e) {
      report(e, 'running a command', { notice: true });
    }
  });
  $('quickOpen').addEventListener('click', () => openQuick());
  // the shortcut list: Ctrl+/ (⌘/), anywhere; ? where it types nothing
  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.isComposing) return;
    const typing = e.target instanceof Element && !!e.target.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]');
    if (!shortcutListKey(keyInfo(e), IS_MAC, typing) || !$('menu').hidden) return;
    const open = document.querySelector('dialog[open]');
    if (open && open !== $('quickDlg')) return;
    e.preventDefault();
    openQuick('shortcut');
  });
}
