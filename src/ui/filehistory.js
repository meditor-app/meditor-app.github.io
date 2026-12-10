// The open file's history (#131, item 3): the commits of its branch that changed it, from
// GitHub, a page at a time (src/filehistory.js reads them, and follows a rename). One chosen,
// the dialog shows what that commit changed in the file, the file then against the text now,
// or its text, and *restore as draft* puts that text in the editor as an edit (Ctrl+Z takes it
// out again), which becomes the draft: nothing is committed. Loaded on first use (ui.js
// fileHistory), from the command palette, the draft history dialog and the source's ⋯ menu.

import { escapeHtml } from '../markdown.js';
import { ago } from '../links.js';
import { parseCommits, historyEnd, historyRows, previousOf, endNote, PER_PAGE } from '../filehistory.js';
import { diffHtml } from './commit.js';
import { $, state, drafts, toast, status, el } from './context.js';
import { src, docId } from './document.js';
import { keepVersion } from './drafthistory.js';
import { setText } from './editor.js';
import { report } from './errors.js';
import { saveDraftNow } from './keepdrafts.js';
import { setHtml } from './html.js';

/**
 * The history the dialog shows, while it is open: of `loc` (whose draft is `key`), `segments`
 * ({path, ref, next, commits, end, loaded}: the file under one name, newest first), its rows
 * (filehistory.js historyRows), the one chosen (`sel`), what is shown of it (`view`), and the
 * versions read (by commit and path, and their texts by blob sha), for the dialog's lifetime.
 */
let h = null;
let gen = 0; // counts what the dialog was asked to show: an answer for an older one is dropped
let showTimer = 0;

const VIEWS = {
  commit: 'what this commit changed in the file',
  now: 'what restoring this version changes in the text now',
  text: 'the file as this commit left it',
};

/** Whether the open document has a history on GitHub to show: a repository's file that is there. */
export const hasFileHistory = () => !!state.loc && !state.doc?.isNew;

export async function openFileHistory() {
  if (!state.loc) {
    toast('Only a file of a repository has a history on GitHub.', 5000, { error: true });
    return;
  }
  if (state.doc?.isNew) {
    toast(`${escapeHtml(state.loc.path)} is not on GitHub yet: it has no history there until it is committed.`, 6000, { error: true });
    return;
  }
  for (const d of document.querySelectorAll('dialog[open]')) d.close();
  const loc = state.loc;
  h = {
    loc, key: docId(), segments: [{ path: loc.path, ref: loc.ref, next: null, commits: [], end: null, loaded: false }],
    rows: [], sel: -1, view: 'commit', versions: new Map(), blobs: new Map(), loading: false,
  };
  $('fileHistPath').textContent = loc.path;
  $('fileHistNote').textContent = `The commits on ${loc.ref} that changed it, newest first. Choose one (↑ ↓) to see what it changed; restore as draft puts its text in the editor, to commit or not.`;
  $('fileHistView').hidden = true;
  $('fileHistRestore').disabled = true;
  $('fileHistList').replaceChildren();
  $('fileHistEnd').textContent = '';
  $('fileHistMore').hidden = true;
  status('Reading the file’s history…');
  try {
    await loadMore();
  } catch (e) {
    status('');
    h = null;
    toast(escapeHtml(report(e, 'reading the file’s history').message), 10000, { error: true });
    return;
  }
  status('');
  if (h?.loc !== loc) return;
  $('fileHistDlg').showModal();
  if (h.rows.length) select(0, { focus: true, now: true });
}

/** The next page of the list, or the history before a rename. */
async function loadMore() {
  const mine = h;
  let seg = mine.segments.at(-1);
  if (seg.loaded && !seg.next) {
    // the end of this name's history: on under the older one, from the commit before the rename
    const parent = seg.commits.at(-1)?.parents[0];
    if (seg.end?.kind !== 'renamed' || !parent) return;
    seg = { path: seg.end.from, ref: parent, next: null, commits: [], end: null, loaded: false };
    mine.segments.push(seg);
  }
  mine.loading = true;
  try {
    const { list, next } = await state.gh.fileCommits(mine.loc.owner, mine.loc.name, seg.path, seg.ref, { next: seg.next, perPage: PER_PAGE });
    seg.commits.push(...parseCommits(list));
    seg.next = next;
    seg.loaded = true;
    if (!next) seg.end = await endOf(seg);
  } finally {
    mine.loading = false;
  }
  if (h !== mine) return;
  mine.rows = historyRows(mine.segments);
  renderList();
}

/** How the history under `seg`'s name ends (filehistory.js historyEnd), or unknown if GitHub does not say. */
async function endOf(seg) {
  const last = seg.commits.at(-1);
  if (!last) return { kind: 'unknown' };
  if (!last.parents.length) return { kind: 'added' };
  try {
    return historyEnd(await state.gh.commitFiles(h.loc.owner, h.loc.name, last.sha), seg.path);
  } catch (e) {
    report(e, 'reading a commit of the file’s history');
    return { kind: 'unknown' };
  }
}

function renderList() {
  const now = Date.now();
  const list = $('fileHistList');
  const here = h.loc.path;
  list.replaceChildren(...h.rows.map((r, i) => {
    const c = r.commit;
    const li = el('li');
    li.id = `fhrow${i}`;
    li.setAttribute('role', 'option');
    li.setAttribute('aria-selected', String(i === h.sel));
    li.tabIndex = i === Math.max(h.sel, 0) ? 0 : -1;
    const what = el('span', 'what');
    const sha = c.url ? el('a', 'mono', c.short) : el('span', 'mono', c.short);
    if (c.url) {
      sha.href = c.url;
      sha.target = '_blank';
      sha.rel = 'noopener';
      sha.tabIndex = -1; // (the list is one stop; the chosen commit's link is below it)
      sha.title = 'this commit on GitHub';
    }
    const note = el('span', 'note', `${c.author} · ${c.date ? ago(c.date, now) : 'undated'} · `);
    note.append(sha);
    if (r.path !== here) note.append(` · as ${r.path}`);
    if (r.renamedFrom) note.append(` · renamed from ${r.renamedFrom}`);
    what.append(el('b', '', c.title), note);
    li.append(what);
    li.addEventListener('click', (e) => {
      if (e.target.closest('a')) return;
      select(i, { focus: true, now: true });
    });
    return li;
  }));
  const seg = h.segments.at(-1);
  const more = !!seg.next || (seg.end?.kind === 'renamed' && !!seg.commits.at(-1)?.parents.length);
  const b = $('fileHistMore');
  b.hidden = !more;
  b.disabled = false;
  b.textContent = seg.next ? 'older commits' : seg.end?.kind === 'renamed' ? `older commits, as ${seg.end.from}` : '';
  $('fileHistEnd').textContent = h.rows.length
    ? endNote(seg.end, seg.path, { more: !!seg.next })
    : `GitHub lists no commits of ${here} on ${h.loc.ref}.`;
}

/** Chooses row `i`: it is shown (`now`, or after a moment: arrowing past rows reads none of them). */
function select(i, { focus = false, now = false } = {}) {
  if (!h || i < 0 || i >= h.rows.length) return;
  const changed = i !== h.sel;
  h.sel = i;
  for (const [j, li] of [...$('fileHistList').children].entries()) {
    li.setAttribute('aria-selected', String(j === i));
    li.tabIndex = j === i ? 0 : -1;
  }
  const li = $(`fhrow${i}`);
  if (focus) li?.focus();
  li?.scrollIntoView({ block: 'nearest' });
  clearTimeout(showTimer);
  if (!changed && !now) return;
  if (now) showSelected();
  else showTimer = setTimeout(showSelected, 250);
}

export function onFileHistKey(e) {
  if (!h || !e.target.closest?.('[role=option]')) return;
  const n = h.rows.length;
  const to = { ArrowDown: h.sel + 1, ArrowUp: h.sel - 1, Home: 0, End: n - 1, PageDown: h.sel + 10, PageUp: h.sel - 10 }[e.key];
  if (to !== undefined) {
    e.preventDefault();
    select(Math.max(0, Math.min(n - 1, to)), { focus: true });
    // (at the end, the next page, if there is one)
    if (to >= n && !$('fileHistMore').hidden) onMoreClick();
    return;
  }
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    select(h.sel, { now: true });
  }
}

export async function onMoreClick() {
  if (!h || h.loading) return;
  const b = $('fileHistMore');
  b.disabled = true;
  const at = h.rows.length;
  try {
    await loadMore();
    if (h && h.rows.length > at) select(at, { focus: true, now: true });
  } catch (e) {
    b.disabled = false;
    fail(e, 'reading more of the file’s history');
  }
}

export function onViewClick(e) {
  const b = e.target.closest('[data-fh]');
  if (!b || !h) return;
  h.view = b.dataset.fh;
  showSelected();
}

/** The file at commit `commit` under `path`: {text, sha}, {deleted}, or {notText: why}. */
function version(commit, path) {
  const mine = h;
  const key = `${commit}:${path}`;
  if (!mine.versions.has(key)) {
    const { owner, name } = mine.loc;
    const p = state.gh.getFile(owner, name, path, commit).then((f) => {
      if (!f) return { deleted: true };
      if (f.text === null) return { notText: f.tooLarge ? 'it is too large to show' : f.notUtf8 ? 'it is not UTF-8 text' : 'it is not text' };
      // (the same text under several commits, a revert's, is kept once: by its blob sha)
      if (!mine.blobs.has(f.sha)) mine.blobs.set(f.sha, f.text);
      return { text: mine.blobs.get(f.sha), sha: f.sha };
    });
    p.catch(() => mine.versions.delete(key)); // (a failure is tried again the next time)
    mine.versions.set(key, p);
  }
  return mine.versions.get(key);
}

/** The version the chosen row's commit changed (filehistory.js previousOf): its text, '' if none. */
async function previousText(i) {
  const last = h.segments.at(-1);
  const prev = previousOf(h.rows, i, { added: last.loaded && !last.next && last.end?.kind === 'added' });
  if (!prev) return '';
  const v = prev.row ? await version(prev.row.sha, prev.row.path) : await version(prev.commit, prev.path);
  return v.text ?? (v.deleted ? '' : null);
}

async function showSelected() {
  if (!h || h.sel < 0) return;
  const mine = ++gen;
  const r = h.rows[h.sel];
  const c = r.commit;
  $('fileHistView').hidden = false;
  const which = $('fileHistWhich');
  which.replaceChildren(el('span', '', `${c.title} `));
  if (c.url) {
    const a = el('a', 'mono', `${c.short} on GitHub ↗`);
    a.href = c.url;
    a.target = '_blank';
    a.rel = 'noopener';
    which.append(a);
  } else which.append(el('span', 'mono', c.short));
  for (const b of $('fileHistView').querySelectorAll('[data-fh]')) b.setAttribute('aria-pressed', String(b.dataset.fh === h.view));
  const pre = $('fileHistDiff');
  pre.setAttribute('aria-label', VIEWS[h.view]);
  const msg = $('fileHistMsg');
  const say = (text, bad = false) => {
    msg.textContent = text;
    msg.className = bad ? 'error' : 'help';
    msg.setAttribute('role', bad ? 'alert' : 'status');
  };
  say('Reading…');
  const restore = $('fileHistRestore');
  restore.disabled = true;
  let v;
  let before = null;
  try {
    v = await version(r.sha, r.path);
    if (h.view === 'commit') before = await previousText(h.sel);
  } catch (e) {
    if (mine !== gen) return;
    pre.replaceChildren();
    fail(e, 'reading an earlier version of the file', say);
    return;
  }
  if (mine !== gen || !h) return;
  const cur = src().value;
  if (v.notText) {
    say(`This version cannot be shown: ${v.notText}.`);
    pre.replaceChildren();
    return;
  }
  const text = v.deleted ? null : v.text;
  if (h.view === 'text') {
    say(v.deleted ? `${r.path} was deleted in this commit.` : `${r.path} as this commit left it.`);
    pre.textContent = text ?? '';
  } else if (h.view === 'now') {
    if (text === null) {
      say(`${r.path} was deleted in this commit: there is no text to compare.`);
      pre.replaceChildren();
    } else {
      say(text === cur ? 'The same as the text now.' : 'What restoring this version changes in the text now.');
      setHtml(pre, text === cur ? '  (the same as the text now)\n' : diffHtml(cur, text, [], ''));
    }
  } else {
    const was = before ?? '';
    say(v.deleted ? `${r.path} was deleted in this commit.` : before === null ? 'What the commit changed (the version before it could not be shown).'
      : r.renamedFrom && was === text ? `Renamed from ${r.renamedFrom}, its text unchanged.`
        : 'What this commit changed in the file.');
    setHtml(pre, was === (text ?? '') ? '  (no change to the text)\n' : diffHtml(was, text ?? '', [], ''));
  }
  restore.disabled = text === null || text === cur || !!drafts.conflict;
  restore.title = drafts.conflict ? 'restore or discard the older draft above the editor first'
    : text === cur ? 'the text now is this version already' : 'put this version in the editor, as an edit (Ctrl+Z undoes it); nothing is committed';
}

/** An error while the dialog is open: said in it (`say`), and in a toast, and recorded. */
function fail(e, what, say = null) {
  const m = report(e, what).message;
  say?.(m, true);
  toast(escapeHtml(m), 10000, { error: true });
}

/** Puts the chosen version in the editor, as an edit: it becomes the draft (nothing is committed). */
export async function onRestoreClick() {
  if (!h || h.sel < 0) return;
  const { key } = h;
  const r = h.rows[h.sel];
  const v = await version(r.sha, r.path).catch(() => null);
  if (!v || typeof v.text !== 'string' || docId() !== key || drafts.conflict) return;
  $('fileHistDlg').close();
  keepVersion(key, src().value, 'before an earlier commit’s version was restored');
  setText(v.text, true);
  saveDraftNow();
  src().focus();
  status(`The version of ${r.commit.short} is in the editor, as a draft: Ctrl+Z takes it out again.`);
}

/** The dialog closed: what it read goes. */
function onFileHistClose() {
  clearTimeout(showTimer);
  gen++;
  h = null;
}

// (this module is loaded on first use: its dialog's controls are wired as it is)
$('fileHistList').addEventListener('keydown', onFileHistKey);
$('fileHistMore').addEventListener('click', onMoreClick);
$('fileHistView').addEventListener('click', onViewClick);
$('fileHistRestore').addEventListener('click', onRestoreClick);
$('fileHistDlg').addEventListener('close', onFileHistClose);
