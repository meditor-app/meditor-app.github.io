// Tabs (#80): several documents open at once, a tab each in a row above the panels (on a
// phone, a list to choose from). The model is src/tabs.js; the documents are document.js's.
//
// Switching keeps everything of the document left: its textarea (text, caret, selection,
// scroll) and highlighted copy stay, hidden; its undo history (undo.js), its draft's session
// (drafts.js), its banner, and its rendered page (preview.js keeps the last few) are put
// aside and back. Its draft is stored as it is left, so another tab's change to it (a
// 'storage' event while it is not in front) is offered when it is shown again.
//
// A tab is opened by going to its document (navigation.js): from the file list, Ctrl+P,
// recent files, a link in the preview, the open… dialog, the address; one open already is
// put in front. Clicking a tab goes to its document too, so the address (and the back
// button) follows. Closing a tab never discards a draft; a file on this computer with
// changes not saved to it asks first. Closing the last shows the scratchpad.
//
// The tabs are kept per window: in session storage (a reload of this window), and in local
// storage, which a new window, or the app started again, begins with. A window opened on a
// document's address starts with the same tabs, and that document in front.

import { escapeHtml } from '../markdown.js';
import { basename, dirname, formatFragment } from '../links.js';
import { asHint } from '../localfile.js';
import { tabListKey } from '../listkeys.js';
import { readTabs, tabShortcut, locKey, SCRATCH } from '../tabs.js';
import { $, IS_MAC, keyInfo, K, store, drafts, state, phone, status, draftWarning } from './context.js';
import {
  active, blank, tabs, newDoc, draftKey, makeSource, dropSource, setActive, isDirty, localDirty,
} from './document.js';
import { draftTimer, updateStats } from './editor.js';
import { find, searchText } from './findbar.js';
import { drawGutterSoon } from './gutter.js';
import { hlState, setHlState, fitHl, scrollHl } from './highlighting.js';
import { saveDraftNow, offerIncoming } from './keepdrafts.js';
import { download } from './download.js';
import { saveLocal, forgetLocalTab, localTabDraft } from './localfiles.js';
import { go, routing, navigating, showDoc, stashBanner, unstashBanner } from './navigation.js';
import { stashPreview, showPreview, forgetPreview } from './preview.js';
import { sync, keepLines, takeLines } from './scrollsync.js';
import { closeSuggest } from './suggest.js';
import { renderBranches } from './tree.js';
import { setHtml } from './html.js';

const installedApp = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

// ---------------------------------------------------------------- switching

/** The ids the page finds the source by go with the document in front. */
function giveIds(d) {
  for (const [k, id] of [['wrap', 'srcWrap'], ['hlBox', 'srcHl'], ['hlText', 'srcHlText'], ['ta', 'src']]) {
    document.getElementById(id)?.removeAttribute('id');
    d[k].id = id;
  }
}

/** The document in front is left: what it keeps is put aside with it. */
function leave() {
  const d = active;
  saveDraftNow();
  closeSuggest();
  d.drafts = drafts.session;
  d.hl = hlState();
  d.banner = stashBanner();
  d.scroll = { src: d.ta.scrollTop, preview: $('previewScroll').scrollTop, focused: document.activeElement === d.ta };
  d.lines = keepLines();
  stashPreview();
  d.wrap.classList.add('away');
}

/**
 * Puts `d` in front. `show`: shows it as it was left (else the caller reads it in, and
 * shows it: navigation.js showFile, openScratch); `focus`: puts the caret in it.
 */
export function activateDoc(d, { show = true, focus = false } = {}) {
  if (d !== blank) tabs.focus(d);
  if (d === active) {
    renderTabs();
    return;
  }
  leave();
  makeSource(d);
  setActive(d);
  giveIds(d);
  d.wrap.classList.remove('away');
  drafts.session = d.drafts;
  setHlState(d.hl);
  unstashBanner(d.banner);
  d.drafts = d.hl = d.banner = null;
  const scroll = d.scroll;
  d.scroll = null;
  if (scroll) d.ta.scrollTop = scroll.src;
  fitHl();
  scrollHl();
  takeLines(d.lines);
  d.lines = null;
  drawGutterSoon();
  sync.previewBlocks = null;
  if (show && d.loaded) {
    if (find.open) searchText(false);
    showDoc({ preview: false });
    renderBranches();
    showPreview().then(() => {
      if (active === d && scroll) $('previewScroll').scrollTop = scroll.preview;
    });
    status('');
    draftWarning();
    offerIncoming();
    updateStats();
    if ((focus || scroll?.focused) && state.view !== 'preview') d.ta.focus({ preventScroll: true });
  } else {
    forgetPreview(d); // (it is read anew, and rendered so)
  }
  renderTabs();
  saveTabs();
}

/** Goes to the document of tab `d` (so that the address says it): puts it in front. */
export function showTab(d, focus = true) {
  if (d === active) return;
  go(d.kind === 'repo' ? d.loc : d.kind === 'local' ? { local: d.localId } : null);
  if (!focus) return;
  routing.then(() => {
    if (active === d && state.view !== 'preview' && !phone.matches) d.ta.focus({ preventScroll: true });
  });
}

// ---------------------------------------------------------------- closing

/**
 * Closes the tab of `d` (the × on it, a middle click, Ctrl+W in the app). Its draft is kept;
 * a file on this computer with changes not saved to it asks first.
 */
export async function closeDoc(d) {
  // (a local file's tab not read yet, with unsaved text stored: read first, then asked)
  if (d.kind === 'local' && !d.ta && localTabDraft(d)) {
    showTab(d);
    await routing;
    if (active !== d || !d.ta) return; // (it could not be read: it stays)
  }
  if (d.kind === 'local' && d.ta && d.local && d.ta.value !== d.local.known.text) {
    const choice = await askClose(d);
    if (choice === 'cancel') return;
    if (choice === 'save') {
      if (d !== active) {
        showTab(d);
        await routing;
        if (active !== d) return;
      }
      if (d.local.handle) {
        if (!(await saveLocal())) return;
      } else download();
    }
  }
  dropDoc(d);
}

/** Asks whether to save a file on this computer before its tab is closed: 'save', 'discard' or 'cancel'. */
function askClose(d) {
  return new Promise((resolve) => {
    const dlg = $('closeDlg');
    $('closeName').textContent = d.local.name;
    $('closeSave').textContent = d.local.handle ? 'save, then close' : 'download, then close';
    $('closeText').textContent = d.local.handle
      ? `${d.local.name} has changes not saved to it. Closed without saving, they are lost.`
      : d.local.shared ? `${d.local.name} was shared with a link, and is kept only here: download it to keep it (closed, it goes into the bin, under draft history…).`
        : `${d.local.name} has changes that are only here (this browser cannot save to the file): download them, or they are lost.`;
    let choice = 'cancel';
    const pick = (c) => () => { choice = c; dlg.close(); };
    const save = pick('save');
    const discard = pick('discard');
    $('closeSave').addEventListener('click', save);
    $('closeDiscard').addEventListener('click', discard);
    dlg.addEventListener('close', () => {
      $('closeSave').removeEventListener('click', save);
      $('closeDiscard').removeEventListener('click', discard);
      resolve(choice);
    }, { once: true });
    dlg.showModal();
    $('closeSave').focus();
  });
}

/**
 * Takes the tab of `d` away. `keep` false: its draft is not stored as it goes (its file was
 * deleted). `forget` false: a local file's tab is not forgotten (its record is gone already).
 * The tab after it (or before) comes to the front if it was in front; with none left, the
 * scratchpad.
 */
export function dropDoc(d, { keep = true, forget = true } = {}) {
  if (!tabs.items.includes(d)) return;
  const wasActive = d === active;
  if (wasActive && !keep) {
    clearTimeout(draftTimer);
    drafts.session = null;
  }
  if (wasActive) saveDraftNow();
  const next = tabs.remove(d);
  if (wasActive) {
    // (a tab not read yet is read as it comes to the front: blank waits in front meanwhile)
    const front = next?.loaded ? next : blank;
    activateDoc(front, { show: true });
    const address = () => {
      if (!next) go(null, true);
      else if (!next.loaded) go(next.kind === 'repo' ? next.loc : next.kind === 'local' ? { local: next.localId } : null, true);
      else history.replaceState(null, '', next.kind === 'repo' ? formatFragment(next.loc) : next.kind === 'local' ? `#local=${next.localId}` : location.pathname + location.search);
    };
    // another file on its way to the front (opened, and not read yet): the address is its, and
    // so is the front once it is read; this tab's neighbour only if it is still in front then
    // (it failed, say) (#129)
    if (navigating()) routing.then(() => { if (active === front && !navigating()) address(); });
    else address();
  }
  forgetPreview(d);
  for (const p of d.pending.values()) URL.revokeObjectURL(p.url);
  if (d.kind === 'local' && forget) forgetLocalTab(d);
  dropSource(d);
  renderTabs();
  saveTabs();
}

/** A file was deleted (or moved) on GitHub from here: its tab, if open and not in front, goes. */
export function dropFileTab(loc) {
  const d = tabs.find(locKey(loc));
  if (d && d !== active) dropDoc(d, { keep: false });
}

/** Signed in or out: the repositories are read again as their tabs are shown. */
export function forgetRepos() {
  for (const d of tabs.items) {
    d.repo = null;
    d.tree = null;
    d.branches = [];
  }
}

/**
 * The draft `key` (of a file open in a tab not in front) was committed: that tab's base is
 * what was. `elsewhere`: to another branch (a pull request's, a fork's): the tab goes, its
 * file being as it was on its branch.
 */
export function committedElsewhere(key, text, sha, format, elsewhere = false) {
  const d = tabs.items.find((x) => x !== active && x.loc && draftKey(x.loc) === key);
  if (d && elsewhere) {
    dropDoc(d, { keep: false });
    return;
  }
  if (!d?.loaded) return;
  d.doc = { base: text, sha, isNew: false, format };
  if (d.drafts) Object.assign(d.drafts, { base: text, sha, conflict: false, edited: false });
  for (const p of d.pending.values()) URL.revokeObjectURL(p.url);
  d.pending = new Map();
  markTab(d);
}

/** The tab of a file on this computer that has changes not saved to it, if any. */
export const anyLocalDirty = () => tabs.items.some((d) => localDirty(d));

// ---------------------------------------------------------------- keys

/** The keys that switch and close tabs (tabs.js tabShortcut), anywhere on the page. True: taken. */
export function onTabKey(e) {
  if (document.querySelector('dialog[open]') || e.isComposing) return false;
  const t = tabShortcut(keyInfo(e), { mac: IS_MAC, app: installedApp() });
  if (!t) return false;
  e.preventDefault();
  const cur = tabs.active;
  if (t.close) {
    if (cur) closeDoc(cur);
    return true;
  }
  const d = t.go === 'next' ? tabs.step(1) : t.go === 'prev' ? tabs.step(-1) : tabs.nth(t.go);
  if (d) showTab(d);
  return true;
}

// ---------------------------------------------------------------- the strip

/** `d` is a text shared with a link (its tab not read yet: as stored), not saved as a file since. */
const isShared = (d) => d.kind === 'local' && (d.local ? !!d.local.shared : !!d.localShared);

/** What a tab says: its name, where it is (when another has the same name), and its tooltip. */
function labels() {
  // (the scratchpad not read yet: the file kept for it, if any, as the hint names it)
  const hint = asHint(store.get(K.local));
  const name = (d) => (d.kind === 'repo' ? basename(d.loc.path) : d.local ? d.local.name
    : d.kind === 'local' ? d.localName || 'file' : !d.loaded && hint ? hint.name : 'scratchpad');
  const count = new Map();
  for (const d of tabs.items) count.set(name(d), (count.get(name(d)) || 0) + 1);
  return tabs.items.map((d) => {
    const n = name(d);
    let where = '';
    if (count.get(n) > 1) {
      if (d.kind === 'repo') {
        const dir = dirname(d.loc.path);
        const twin = tabs.items.some((x) => x !== d && x.kind === 'repo' && basename(x.loc.path) === n && dirname(x.loc.path) === dir);
        // its directory; at the top, its repository; the same path elsewhere: its repository and branch
        where = twin ? `${d.loc.name}@${d.loc.ref}${dir ? `/${dir}` : ''}` : dir || d.loc.name;
      } else where = d.kind === 'scratch' ? 'scratchpad' : isShared(d) ? 'shared' : 'this computer';
    }
    const title = d.kind === 'repo' ? `${d.loc.owner}/${d.loc.name} @ ${d.loc.ref} : ${d.loc.path}`
      : d.kind === 'scratch' ? (d.local ? `${d.local.name}, in the scratchpad` : 'the scratchpad: kept in this browser only')
        : isShared(d) ? `${n}, shared with a link` : `${n}, on this computer`;
    return { d, name: n, where, title };
  });
}

/** Whether the tab of `d` shows the ● of changes not committed (or not saved to its file). */
function marked(d) {
  if (d.ta) return isDirty(d) || localDirty(d) || (!!d.local?.shared && d.ta.value !== d.local.known.text);
  if (d.kind === 'local') return !!localTabDraft(d);
  return d.kind === 'repo' && store.get(draftKey(d.loc)) !== null;
}

const tabEls = new Map(); // document -> its tab's element

/** Draws the tabs again (the list changed, or another is in front). */
export function renderTabs() {
  const list = $('tabList');
  const sel = $('tabSelect');
  // (the focus on a tab stays on it, drawn anew)
  const focused = list.contains(document.activeElement) ? docOfEl(document.activeElement) : null;
  tabEls.clear();
  list.replaceChildren();
  sel.replaceChildren();
  for (const { d, name, where, title } of labels()) {
    const front = d === tabs.active;
    const box = document.createElement('div');
    // (the scratchpad alone: nothing to close it for)
    const only = tabs.size === 1 && d.kind === 'scratch';
    box.className = `tab${front ? ' front' : ''}${marked(d) ? ' changed' : ''}${only ? ' only' : ''}`;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'tabname';
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', String(front));
    // one Tab stop, the tab in front; ←/→ move between them (onTabListKey)
    b.tabIndex = front ? 0 : -1;
    b.title = title;
    setHtml(b, `<span class="nm">${escapeHtml(name)}</span>${where ? `<span class="where">${escapeHtml(where)}</span>` : ''}`);
    const x = document.createElement('button');
    x.type = 'button';
    x.className = 'tabx';
    x.title = 'close (middle click, or Delete on the tab); a draft is kept';
    x.tabIndex = -1;
    x.setAttribute('aria-label', `close ${name}`);
    setHtml(x, '<span class="dot" aria-hidden="true">●</span><span class="cross" aria-hidden="true">×</span>');
    box.append(b, x);
    list.append(box);
    tabEls.set(d, box);
    const o = document.createElement('option');
    o.textContent = `${marked(d) ? '● ' : ''}${name}${where ? ` (${where})` : ''}`;
    o.selected = front;
    sel.append(o);
  }
  if (!tabs.active) list.querySelector('.tabname')?.setAttribute('tabindex', '0');
  if (focused && tabEls.has(focused)) roveTo(tabEls.get(focused).querySelector('.tabname'));
  const n = tabs.size;
  $('tabs').classList.toggle('single', n < 2);
  $('tabScratch').hidden = !!tabs.find(SCRATCH);
  $('tabClose').disabled = !tabs.active || (n === 1 && tabs.active.kind === 'scratch');
  tabEls.get(tabs.active)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  saveTabs(); // (a document's key may have changed: renamed, committed to another branch)
}

/** The ● of `d`'s tab, brought up to date (as the text changes). */
export function markTab(d) {
  const box = tabEls.get(d);
  if (!box) return;
  const m = marked(d);
  if (box.classList.contains('changed') === m) return;
  box.classList.toggle('changed', m);
  const i = tabs.items.indexOf(d);
  const o = $('tabSelect').options[i];
  if (o) o.textContent = m ? `● ${o.textContent}` : o.textContent.replace(/^● /, '');
}

/** The document of the tab `el` is in (or null). */
function docOfEl(el) {
  const box = el?.closest?.('.tab');
  return box ? [...tabEls].find(([, b]) => b === box)?.[0] ?? null : null;
}

/** The focus to the tab button `b`, the one Tab stop of the strip while it is there. */
function roveTo(b) {
  for (const t of $('tabList').querySelectorAll('.tabname')) t.tabIndex = t === b ? 0 : -1;
  b.focus();
  b.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

/** ←/→, Home, End and Delete on a tab (listkeys.js tabListKey); Enter and Space are the button's. */
function onTabListKey(e) {
  if (!e.target.closest('.tabname') || e.isComposing) return;
  const names = [...$('tabList').querySelectorAll('.tabname')];
  const r = tabListKey(keyInfo(e), names.indexOf(e.target.closest('.tabname')), names.length);
  if (!r) return;
  e.preventDefault();
  if (r.close) {
    const d = docOfEl(e.target);
    if (!d) return;
    // the focus to the tab that takes its place (after it, or before)
    const i = tabs.items.indexOf(d);
    closeDoc(d).then(() => {
      const next = tabs.items[Math.min(i, tabs.items.length - 1)];
      const b = next && tabEls.get(next)?.querySelector('.tabname');
      if (b && !tabs.items.includes(d)) roveTo(b);
    });
    return;
  }
  roveTo(names[r.focus]);
}

export function initTabs() {
  const list = $('tabList');
  const docOf = (e) => docOfEl(e.target);
  list.addEventListener('keydown', onTabListKey);
  // the focus gone from the strip: its one Tab stop is the tab in front again (the ARIA tabs pattern)
  list.addEventListener('focusout', (e) => {
    if (list.contains(e.relatedTarget)) return;
    const front = tabEls.get(tabs.active)?.querySelector('.tabname') ?? list.querySelector('.tabname');
    for (const t of list.querySelectorAll('.tabname')) t.tabIndex = t === front ? 0 : -1;
  });
  list.addEventListener('click', (e) => {
    const d = docOf(e);
    if (!d) return;
    if (e.target.closest('.tabx')) closeDoc(d);
    else showTab(d);
  });
  // more tabs than fit: the row scrolls sideways, with the wheel too
  list.addEventListener('wheel', (e) => {
    if (!e.deltaY || e.deltaX || list.scrollWidth <= list.clientWidth) return;
    e.preventDefault();
    list.scrollLeft += e.deltaY;
  }, { passive: false });
  // a middle click closes (and does not scroll the page)
  list.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); });
  list.addEventListener('auxclick', (e) => {
    if (e.button !== 1) return;
    const d = docOf(e);
    if (!d) return;
    e.preventDefault();
    closeDoc(d);
  });
  $('tabSelect').addEventListener('change', (e) => {
    const d = tabs.items[e.target.selectedIndex];
    if (d) showTab(d, false);
  });
  $('tabClose').addEventListener('click', () => { if (tabs.active) closeDoc(tabs.active); });
  $('tabScratch').addEventListener('click', () => go(null));
  // another window's drafts (stored or committed) change the ● of tabs not in front
  addEventListener('storage', (e) => {
    if (e.key?.startsWith(K.draft) && (e.oldValue === null) !== (e.newValue === null)) renderTabs();
  });
}

// ---------------------------------------------------------------- kept over a reload

const stored = (d) => (d.kind === 'repo' ? { loc: d.loc }
  : d.kind === 'local' ? { local: d.localId, name: d.local?.name ?? d.localName, ...(isShared(d) ? { shared: true } : {}) }
    : { scratch: true });

/** Keeps the tabs, and which is in front, for a reload of this window, and for the next start. */
export function saveTabs() {
  const v = { tabs: tabs.items.map(stored), active: tabs.items.indexOf(tabs.active) };
  store.set(K.tabs, v);
  try { sessionStorage.setItem(K.tabs, JSON.stringify(v)); } catch { /* not kept */ }
}

/**
 * At boot, before the address is gone to: the tabs as this window (or, a new one, the last
 * window) left them, not read until shown. With no document in the address, the one in front
 * then is shown.
 */
export function restoreTabs() {
  let v = null;
  try { v = JSON.parse(sessionStorage.getItem(K.tabs)); } catch { /* none */ }
  v ??= store.get(K.tabs);
  const { tabs: list, active: i } = readTabs(v);
  for (const t of list) {
    tabs.add(t.scratch ? newDoc({ kind: 'scratch' })
      : t.local ? newDoc({ kind: 'local', localId: t.local, localName: t.name, localShared: !!t.shared })
        : newDoc({ kind: 'repo', loc: t.loc }), tabs.items.at(-1) ?? null);
  }
  const front = list[i];
  if (!location.hash && front && !front.scratch) {
    history.replaceState(null, '', front.local ? `#local=${front.local}` : formatFragment(front.loc));
  }
  renderTabs();
}

