// The drafts' earlier versions and the bin, and the dialog that lists them.

import { escapeHtml } from '../markdown.js';
import { ago } from '../links.js';
import {
  shouldKeepVersion, pruneVersions, moveVersions, pruneBin, newestFirst, describeKey, textSize, KEEP_VERSIONS, isDraftKey,
} from '../history.js';
import { diffHtml } from './commit.js';
import { $, K, store, drafts, state, toast, status, el } from './context.js';
import { WELCOME, src, docId, local } from './document.js';
import { setText } from './editor.js';
import { report } from './errors.js';
import { IDB, idbDo } from './idb.js';
import { saveDraftNow } from './keepdrafts.js';
import { go, openScratch, showFile, when, hideBanner } from './navigation.js';
import { imageId, imagesOf, loadPending } from './paste.js';
import { renderTree } from './tree.js';
import { setHtml } from './html.js';

// ---------------------------------------------------------------- draft history and the bin
//
// Earlier versions of each draft (history.js says when one is kept), and the drafts that were
// discarded, with their pasted images: kept in IndexedDB beside the images, for 30 days after
// the draft is gone. The dialog lists the open document's versions, each of which can be put
// back in the editor (undoably), and the bin, across files.

/** A stored draft as {text, sha, at}: the scratchpad was a bare string once. */
export const asStored = (v) => (typeof v === 'string' ? { text: v, at: 0 } : v && typeof v.text === 'string' ? v : null);

const versionsOf = (key) => idbDo('readonly', (s) => s.index('key').getAll(key), IDB.versions)
  .then((l) => l.sort(newestFirst)).catch(() => []);
const binEntries = () => idbDo('readonly', (s) => s.getAll(), IDB.bin)
  .then((l) => l.sort((a, b) => b.binned - a.binned)).catch(() => []);

let versioning = Promise.resolve(); // versions are written one at a time, in order
const lastVersion = new Map(); // key -> its newest version ({text, at}) as this tab knows it

function queueVersion(fn) {
  versioning = versioning.then(fn).catch(() => {});
  return versioning;
}

async function newestVersion(key) {
  if (!lastVersion.has(key)) lastVersion.set(key, (await versionsOf(key))[0] || null);
  return lastVersion.get(key);
}

/** A file moved: the versions of its draft go with it (history.js moveVersions; the bin stays). */
export function moveFileVersions(from, to) {
  return queueVersion(async () => {
    const all = [...await versionsOf(from), ...await versionsOf(to)];
    const { put, del } = moveVersions(all, from, to);
    if (put.length) await idbDo('readwrite', (s) => { for (const e of put) s.put(e); for (const id of del) s.delete(id); }, IDB.versions);
    lastVersion.delete(from);
    lastVersion.delete(to);
  });
}

async function addVersion(key, text, at, why = '') {
  const last = await newestVersion(key);
  if (last && last.text === text) return;
  await idbDo('readwrite', (s) => s.add({ key, text, at, why }), IDB.versions);
  lastVersion.set(key, { text, at });
  const gone = pruneVersions(await versionsOf(key), null, Date.now());
  if (gone.length) await idbDo('readwrite', (s) => { for (const id of gone) s.delete(id); }, IDB.versions);
}

/** A save replaced the stored draft `prev` of `key`: it is kept as a version, if it is time. */
export function versionBeforeSave(key, prev) {
  if (!prev) return;
  queueVersion(async () => {
    const now = Date.now();
    if (shouldKeepVersion(await newestVersion(key), prev, now)) await addVersion(key, prev.text, prev.at || now);
  });
}

/** The text `text` of the document `key` is about to be replaced at once (a merge, a restore): keep it. */
export function keepVersion(key, text, why) {
  if (key === K.scratch && text === WELCOME) return versioning;
  return queueVersion(() => addVersion(key, text, Date.now(), why));
}

/** Puts the draft `d` ({text, sha, at}) of `key` into the bin, with its pasted images; resolves with its id. */
export async function toBin(key, d, why) {
  const images = key === K.scratch ? [] : (await imagesOf(key)).map(({ path, rel, blob, at }) => ({ path, rel, blob, at }));
  const rec = { key, text: d.text, at: d.at || 0, binned: Date.now(), why, images };
  if (key !== K.scratch) rec.sha = d.sha;
  return idbDo('readwrite', (s) => s.add(rec), IDB.bin);
}

/**
 * What discarding the open file's draft loses: the draft made before the file changed on
 * GitHub (while its banner waits), and the text in the editor, if it is not the file's.
 */
export function draftsToLose() {
  const out = [];
  if (drafts.conflict) {
    const mem = drafts.memory.get(drafts.key);
    const d = (mem && (mem.sha !== state.doc.sha ? mem : mem.older)) || asStored(store.get(drafts.key));
    if (d) out.push(d);
  }
  const text = src().value;
  if (text !== state.doc.base && !out.some((d) => d.text === text)) {
    out.push({ text, sha: state.doc.isNew ? null : state.doc.sha, at: Date.now() });
  }
  return out;
}

/** A draft from the bin, by its id, back where it was (a draft there now goes into the bin in its place). */
export async function restoreBinned(id) {
  const rec = await idbDo('readonly', (s) => s.get(id), IDB.bin).catch(() => null);
  if (!rec) {
    toast('That draft is no longer in the bin.', 4000, { error: true });
    return false;
  }
  const open = docId() === rec.key;
  if (open) saveDraftNow();
  const scratch = rec.key === K.scratch;
  const cur = asStored(store.get(rec.key));
  if (cur && cur.text !== rec.text) await toBin(rec.key, cur, 'replaced by one from the bin');
  if (rec.images?.length) {
    await idbDo('readwrite', (s) => { for (const i of rec.images) s.put({ ...i, id: imageId(rec.key, i.path), doc: rec.key }); }).catch(() => {});
  }
  await idbDo('readwrite', (s) => s.delete(id), IDB.bin).catch(() => {});
  if (open && !drafts.conflict && (scratch || (rec.sha ?? null) === (state.doc.isNew ? null : state.doc.sha))) {
    // made on the version open here: into the editor, so that Ctrl+Z takes it out again
    setText(rec.text, true);
    saveDraftNow();
    hideBanner();
    if (!scratch) loadPending(state.loc, rec.text);
  } else {
    if (!store.set(rec.key, scratch ? { text: rec.text, at: Date.now() } : { text: rec.text, sha: rec.sha, at: Date.now() })) {
      toast('This browser’s storage is full: the draft could not be restored.', 8000, { error: true });
      await idbDo('readwrite', (s) => s.add(rec), IDB.bin).catch(() => {});
      return false;
    }
    // (made on another version: opened again, it offers a merge)
    if (open) reopenDoc();
  }
  renderTree();
  return true;
}

/** Opens the open document again, from what is stored: its draft is offered as on opening. */
export function reopenDoc() {
  if (!state.loc) openScratch();
  else showFile(state.loc, state.doc.isNew ? null : { text: state.doc.base, sha: state.doc.sha, format: state.doc.format });
}

/** Forgets the versions of drafts gone for 30 days, and what has been in the bin as long. */
export async function pruneKept() {
  const now = Date.now();
  const live = new Set([K.scratch]);
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (isDraftKey(k)) live.add(k);
    }
  } catch { return; } // (without local storage nothing tells which drafts are gone)
  const versions = await idbDo('readonly', (s) => s.getAll(), IDB.versions);
  const gone = pruneVersions(versions, live, now);
  if (gone.length) await idbDo('readwrite', (s) => { for (const id of gone) s.delete(id); }, IDB.versions);
  const binned = pruneBin(await binEntries(), now);
  if (binned.length) await idbDo('readwrite', (s) => { for (const id of binned) s.delete(id); }, IDB.bin);
}

function tinyButton(label, fn, cls = '') {
  const b = el('button', `tiny ${cls}`.trim(), label);
  b.type = 'button';
  b.addEventListener('click', fn);
  return b;
}

let keptIds = 0;
/** A button that shows (and hides) `pre`, filled by `fill` when shown. */
export function toggleButton(label, pre, fill) {
  pre.id ||= `kept${++keptIds}`;
  const b = tinyButton(label, () => {
    pre.hidden = !pre.hidden;
    b.setAttribute('aria-expanded', String(!pre.hidden));
    if (!pre.hidden) fill();
  });
  b.setAttribute('aria-expanded', 'false');
  b.setAttribute('aria-controls', pre.id);
  return b;
}

/** The open file's commits on GitHub (src/ui/filehistory.js, loaded on first use). */
export function fileHistory() {
  return import('./filehistory.js').then((m) => m.openFileHistory(),
    (e) => toast(escapeHtml(report(e, 'loading the file’s history').message), 8000, { error: true }));
}

export async function openHistory() {
  saveDraftNow();
  $('signinDlg').close();
  const desc = describeKey(docId());
  $('historyDoc').textContent = desc ? desc.path : local?.name ?? '';
  $('fileHistOpen').hidden = !state.loc || !!state.doc.isNew;
  await renderHistory();
  if (!$('historyDlg').open) $('historyDlg').showModal();
}

async function renderHistory() {
  const key = docId();
  const [versions, bin] = await Promise.all([versionsOf(key), binEntries()]);
  const now = Date.now();
  const cur = src().value;

  const vl = $('versionList');
  vl.replaceChildren();
  $('versionsNote').textContent = versions.length
    ? `The draft as it was, every five minutes at most while you edited, and before a merge or a restore replaced it (the last ${KEEP_VERSIONS}).${drafts.conflict ? ' Restore or discard the older draft above the editor before you restore one.' : ''}`
    : `None yet. While you edit, the draft is kept as it was every five minutes (the last ${KEEP_VERSIONS}), and before a merge or a restore replaces it.`;
  for (const v of versions) {
    const li = el('li');
    const what = el('span', 'what');
    what.append(el('b', '', `${when(v.at)} · ${ago(v.at, now)}`),
      el('span', 'note', [textSize(v.text), v.why, v.text === cur ? 'the text now' : ''].filter(Boolean).join(' · ')));
    const pre = el('pre', 'diff');
    pre.hidden = true;
    const show = toggleButton('changes', pre, () => {
      setHtml(pre, v.text === cur ? '  (the same as the text now)\n' : diffHtml(cur, v.text, [], ''));
    });
    show.title = 'what restoring this version changes in the text now';
    const back = tinyButton('restore this version', () => restoreVersion(v));
    back.disabled = v.text === cur || drafts.conflict;
    li.append(what, show, back, pre);
    vl.append(li);
  }

  const bl = $('binList');
  bl.replaceChildren();
  $('binNote').textContent = bin.length
    ? 'Drafts you discarded, or that another took the place of, kept for 30 days.'
    : 'Empty. A draft you discard is kept here for 30 days.';
  for (const e of bin) {
    const desc = describeKey(e.key);
    const li = el('li');
    const what = el('span', 'what');
    const imgs = e.images?.length ? `${e.images.length} image${e.images.length > 1 ? 's' : ''}` : '';
    what.append(el('b', 'mono', desc ? desc.path : e.key),
      el('span', 'note', [desc && !desc.scratch ? desc.where : '', `${e.why} ${ago(e.binned, now)}`, textSize(e.text), imgs].filter(Boolean).join(' · ')));
    const pre = el('pre', 'diff');
    pre.hidden = true;
    const show = toggleButton('show', pre, () => {
      // against what this browser has of the document now (else it is all new)
      const there = e.key === key ? cur : asStored(store.get(e.key))?.text ?? '';
      setHtml(pre, e.text === there ? '  (the same as the text now)\n' : diffHtml(there, e.text, [], ''));
    });
    show.title = e.key === key ? 'what restoring it changes in the text now' : 'its text, against the draft this browser has of the file now, if any';
    const back = tinyButton('restore', async () => {
      if (!(await restoreBinned(e.id))) return;
      if (e.key !== docId() && desc) {
        toast(`The draft of ${escapeHtml(desc.path)} is back.`, 8000, { action: ['open it', () => go(desc.scratch ? null : desc.loc)] });
      }
      renderHistory();
    });
    back.title = 'put it back as the draft of its file (a draft there now goes into the bin in its place)';
    const items = [what, show, back];
    if (desc && e.key !== key) {
      items.push(tinyButton('open', () => {
        $('historyDlg').close();
        go(desc.scratch ? null : desc.loc);
      }));
    }
    const del = tinyButton('delete for good', async () => {
      if (!del.dataset.armed) {
        del.dataset.armed = '1';
        del.textContent = 'really delete?';
        return;
      }
      await idbDo('readwrite', (s) => s.delete(e.id), IDB.bin).catch(() => {});
      renderHistory();
    }, 'danger');
    items.push(del, pre);
    li.append(...items);
    bl.append(li);
  }
}

/** Puts the version `v` of the open document back in the editor (Ctrl+Z undoes it). */
function restoreVersion(v) {
  if (docId() !== v.key) return;
  $('historyDlg').close();
  keepVersion(v.key, src().value, 'before an earlier one was restored');
  setText(v.text, true);
  saveDraftNow();
  status('The earlier version is in the editor: Ctrl+Z takes it out again.');
}
