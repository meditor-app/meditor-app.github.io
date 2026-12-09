// A file on this computer, opened into the scratchpad or saved from it.

import { escapeHtml } from '../markdown.js';
import { encodeFile, decodeFile, PLAIN_FORMAT } from '../github.js';
import { basename } from '../links.js';
import { shortcutText } from '../find.js';
import { MAX_TEXT_BYTES } from '../filetypes.js';
import { formatSize } from '../images.js';
import {
  LOCAL_TYPES, changedOnDisk, asHint, restoreRule, suggestedName, saveOptions, noSaveBackText,
} from '../localfile.js';
import { updateCommitButton } from './commit.js';
import { IS_MAC, K, store, drafts, state, toast, status } from './context.js';
import { report } from './errors.js';
import {
  active, tabs, newDoc, localDraftKey, isDeckDoc, src, local, localGen, setLocal, localDirty,
} from './document.js';
import { download } from './download.js';
import { asStored, keepVersion, toBin, openHistory } from './drafthistory.js';
import { setText, updateDirty } from './editor.js';
import { IDB, idbDo } from './idb.js';
import { saveDraftNow } from './keepdrafts.js';
import { SCRATCH } from '../tabs.js';
import { go, routing, showBanner, hideBanner, showDoc } from './navigation.js';
import { activateDoc, dropDoc, renderTabs } from './tabs.js';
import { showSharedBanner } from './sharedtext.js';

// ---------------------------------------------------------------- local files
//
// A file on this computer is opened into the scratchpad (state.loc stays null): with "open a
// local file", or from the operating system (the installed app handles Markdown files:
// manifest.webmanifest "file_handlers", and the launch queue at the end of boot); or the
// scratchpad is saved as one ("save as…", or Ctrl+S in the scratchpad, where the browser has
// showSaveFilePicker). The scratchpad is then that file's, as `local`: its name names the
// document (the title, the pane head, a `.jimd` deck, the download). With a
// FileSystemFileHandle (Chrome, Edge) the commit button, which then says "save", and Ctrl+S
// write the text back to the file, in its own line endings, after asking if it has changed on
// disk meanwhile. Without one (the file input of other browsers) the text is downloaded, as
// the scratchpad's.
//
// It stays the file's over a reload or a restart of the app, and while a repository is open
// (the scratchpad is the file's again when shown), until another file is opened into it, it
// is saved as another, or "forget" in the download menu lets go of it: the handle, with the
// name, format and `known`, is kept in IndexedDB (IDB.files, under SCRATCH_FILE), and a hint
// in local storage (K.local, localfile.js asHint) says that there is one, and which. A handle
// kept over a restart has lost its permission to write ('prompt'), which only a user's gesture
// may ask for: it is asked for on saving (Ctrl+S, the button), not when the page opens.
//
// When the scratchpad is shown (at boot, too), the file kept is taken if the scratchpad is
// still its (localfile.js restoreRule): its stored text is the file's as last read or saved,
// or the draft a tab with the file last stored (the hint's `at`, which such a tab updates
// with every draft it stores). Anything else that replaced it (a tab without the file, an
// import, the bin) makes the file kept stale, and it is forgotten.
//
// Tabs: the scratchpad is one, so is its file. A tab that opens a file into it, or saves it
// as one, takes it: the hint's id changes, and every other tab lets go of the file it had
// (saying so), then takes the new one if it shows the scratchpad's stored text (or once it
// takes the other tab's text, from the banner that offers it). Tabs that show the scratchpad
// when a file is kept all have it; saving from one, then from another, asks first in the
// second (the file has changed on disk since it read it).
//
// A file opened while the scratchpad holds one already (or several, from a launch) opens in
// a tab of its own (a document of kind 'local', src/ui/document.js), kept by its id: its
// handle, name, format and `known` in IndexedDB (IDB.files, under the id), and its text, when
// it has changes not saved to the file, as a draft (localDraftKey: drafts.js, with the file's
// text as last read or saved as its base). Closing the tab forgets both (after asking, if
// there are unsaved changes; the unsaved text goes into the bin all the same). A tab whose
// record is gone (closed in another window, which began with the same tabs) is closed, its
// unsaved text put into the bin; one whose record cannot be read just now stays.
//
// A text opened from a link (src/ui/sharedtext.js) is such a tab too, with no file (no handle;
// its record says `shared`), and all its text unsaved: a draft, which closing asks about.
const SCRATCH_FILE = 'scratch'; // (the key of its record in IDB.files)
const LOCAL_SHA = 'local'; // (the "version" a local file's tab's draft is of: always the same)

/** Keeps what a local file's tab knows of its file (its record in IndexedDB). */
export function keepLocalTab(d) {
  if (!d.local) return Promise.resolve();
  return idbDo('readwrite', (s) => s.put(localRecord(d.local), d.localId), IDB.files).catch(() => {});
}

/** The unsaved text of a local file's tab, as stored (its draft), or null. */
export const localTabDraft = (d) => asStored(store.get(localDraftKey(d.localId)));

/**
 * The unsaved text of a local file's tab whose tab goes goes into the bin first, as the
 * scratchpad's (the bin's "restore" puts it there, and what the scratchpad holds into the
 * bin in its place): never lost. Resolves with whether there was any.
 */
async function binLocalDraft(d, why) {
  const draft = localTabDraft(d);
  if (!draft) return false;
  const name = d.local?.name || d.localName || 'a file';
  try {
    await toBin(K.scratch, draft, `${name}: ${why}`);
  } catch {
    return null; // (no IndexedDB: the draft stays where it is)
  }
  store.del(localDraftKey(d.localId));
  return true;
}

/**
 * The tab of a file on this computer (opened beside the scratchpad) is closed: it is
 * forgotten, its unsaved text (if any) into the bin.
 */
export function forgetLocalTab(d) {
  binLocalDraft(d, 'its tab was closed').then((r) => {
    if (r !== null) idbDo('readwrite', (s) => s.delete(d.localId), IDB.files).catch(() => {});
  });
}

/** Shows the text of the local file's tab in front (`d`): its draft, else the file's as last read or saved. */
export function fillLocalTab(d) {
  state.doc = { base: d.local.known.text, sha: LOCAL_SHA, isNew: false };
  const opened = drafts.openFile(localDraftKey(d.localId), state.doc);
  setText(opened.text);
  d.loaded = true;
  hideBanner();
  showDoc();
  renderTabs();
}

/**
 * A local file's tab restored from an earlier visit (or another window) is shown: what is kept
 * of it is read. Gone (forgotten, in another window), the tab is closed, with a word.
 */
export async function loadLocalTab(d) {
  let rec;
  try {
    rec = await idbDo('readonly', (s) => s.get(d.localId), IDB.files);
  } catch (e) {
    report(e, 'reading what this browser keeps of a file');
    // (it may answer next time: the tab, and its unsaved text, stay)
    status(`Could not read what this browser keeps of ${d.localName || 'the file'}: ${e?.message || e}. Try again.`, 'bad');
    return;
  }
  if (!tabs.items.includes(d)) return;
  if (!rec?.known) {
    // gone (its tab closed in another window): its tab goes, but its unsaved text, if any,
    // is put in the bin, never dropped
    const name = d.localName || 'The file';
    const binned = await binLocalDraft(d, 'its tab was closed in another window');
    if (binned === null || !tabs.items.includes(d)) return;
    dropDoc(d, { forget: false });
    if (binned) {
      toast(`${escapeHtml(name)} is no longer kept in this browser (its tab was closed in another window?). Your unsaved changes to it are in the bin.`, 12000, { action: ['draft history…', () => openHistory()] });
    } else {
      status(`${name} is no longer kept in this browser (its tab was closed in another window?): open it again from this computer.`, 'warn');
    }
    return;
  }
  if (d.loaded) {
    activateDoc(d);
    return;
  }
  activateDoc(d, { show: false });
  setLocal({ id: d.localId, name: rec.name, handle: rec.handle || null, format: rec.format, known: rec.known, ...(rec.shared ? { shared: rec.shared } : {}) });
  fillLocalTab(d);
  if (rec.shared) showSharedBanner();
  if (rec.handle) status(shortcutText(`${rec.name}, as before: Ctrl+S saves it there (the browser may ask you to allow it again).`, IS_MAC));
}

/** Whether the scratchpad holds a file on this computer (in its tab; or kept for it, its tab closed or not read yet). */
function scratchHasFile() {
  const s = tabs.find(SCRATCH);
  return s?.loaded ? !!s.local : !!keptHint();
}

/** The tab whose file is the one of `handle`, if any (a local file's tab not read yet: by its record). */
async function tabOfHandle(handle) {
  if (!handle) return null;
  for (const d of tabs.items) {
    let h = d.local?.handle;
    if (!h && d.kind === 'local' && !d.loaded) {
      h = (await idbDo('readonly', (s) => s.get(d.localId), IDB.files).catch(() => null))?.handle;
    }
    if (h && (await sameEntry(handle, h))) return d;
  }
  return null;
}

/** Lets go of the local file in this tab (another tab took it). */
export function dropLocal() {
  if (!local) return;
  if (localDirty()) toast(`Your changes to ${escapeHtml(local.name)} were not saved to it; they stay in the scratchpad.`, 8000);
  setLocal(null);
  updateCommitButton();
}

export const newLocalId = () => (crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`);
const keptHint = () => asHint(store.get(K.local));
const localRecord = (l) => ({ id: l.id, name: l.name, handle: l.handle, format: l.format, known: l.known, ...(l.shared ? { shared: l.shared } : {}) });

/**
 * Keeps `local` as the scratchpad's file for the next visit, and for the other tabs: the
 * record first, then the hint (a tab that sees the hint change reads the record).
 */
async function keepLocal() {
  const l = local;
  if (!l) return;
  try {
    await idbDo('readwrite', (s) => s.put(localRecord(l), SCRATCH_FILE), IDB.files);
  } catch { return; } // (no IndexedDB, or a handle it cannot keep: it is this visit's only)
  if (local !== l) return;
  if (store.set(K.local, { id: l.id, name: l.name, at: drafts.key === K.scratch ? drafts.seen : 0 }) !== false) l.kept = true;
}

/** What was last read or saved of the kept file, for the next visit (if it is still this tab's). */
function keepKnown(l) {
  if (keptHint()?.id !== l.id) return;
  idbDo('readwrite', (s) => s.put(localRecord(l), SCRATCH_FILE), IDB.files).catch(() => {});
}

/** A tab with the file stored the scratchpad's draft of time `at`: the hint says so. */
export function keptDraftAt(at) {
  const h = keptHint();
  if (local && h?.id === local.id && h.at !== at) store.set(K.local, { ...h, at });
}

/** Forgets the file kept as `hint` says (unless another has been kept meanwhile). */
function forgetKept(hint, record) {
  if (keptHint()?.id === hint.id) store.del(K.local);
  if (record?.id === hint.id) {
    idbDo('readwrite', (s) => {
      const r = s.get(SCRATCH_FILE);
      r.onsuccess = () => { if (r.result?.id === hint.id) s.delete(SCRATCH_FILE); };
    }, IDB.files).catch(() => {});
  }
}

/**
 * The scratchpad is shown, or another tab changed the file kept: this tab takes the file kept,
 * if the scratchpad is still its (see above), or lets go of its own, if another tab took the
 * scratchpad. `otherTab`: it comes of what another tab did (and is said so).
 */
export async function syncLocal(otherTab = false) {
  if (active.kind !== 'scratch') return;
  const hint = keptHint();
  // (this tab's own; or one this tab could not keep, which no other tab knows of)
  if (local ? (hint ? hint.id === local.id : !local.kept) : !hint) return;
  const gen = localGen;
  const record = hint ? await idbDo('readonly', (s) => s.get(SCRATCH_FILE), IDB.files).then((r) => r ?? null, () => undefined) : null;
  if (gen !== localGen || active.kind !== 'scratch') return;
  const r = restoreRule({ hint, record, stored: asStored(store.get(K.scratch)), shown: src().value });
  if (r === 'drop') forgetKept(hint, record);
  // another tab took the scratchpad (or let go of the file): so does this one
  const was = local && (!hint || r !== 'none') ? local.name : null;
  if (was) dropLocal();
  if (r === 'restore') {
    setLocal({ id: record.id, name: record.name, handle: record.handle || null, format: record.format, known: record.known, kept: true });
  }
  if (!was && r !== 'restore') return;
  showDoc();
  if (was) {
    status(r === 'restore' ? `Another tab or window opened ${record.name} into the scratchpad: here, too, it is that file’s now, no longer ${was}’s.`
      : `The scratchpad here is no longer ${was}’s: another tab or window ${hint && r !== 'drop' ? `opened ${hint.name} into it` : 'let go of it'}.`, 'warn');
  } else if (otherTab) {
    status(shortcutText(`Another tab or window opened ${record.name} into the scratchpad: here, too, it is that file’s now${record.handle ? ', and Ctrl+S saves it there' : ''}.`, IS_MAC));
  } else if (record.handle) {
    status(shortcutText(`${record.name} is in the scratchpad, as before: Ctrl+S saves it there (the browser may ask you to allow it again).`, IS_MAC));
  }
}

/** "forget" in the download menu: the scratchpad keeps its text, but is no longer the file's. */
export function forgetLocal() {
  if (!local) return;
  const { name } = local;
  const hint = keptHint();
  dropLocal();
  if (hint) forgetKept(hint, { id: hint.id });
  showDoc();
  status(`The scratchpad no longer saves to ${name}; its text stays.`);
}

/** The text of `file` as the editor holds it, and how to write it back. */
async function readLocal(file) {
  const { text, format } = decodeFile(new Uint8Array(await file.arrayBuffer()));
  return { text, format, known: { lastModified: file.lastModified, text } };
}


/** Whether two handles are of the same file. */
async function sameEntry(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  try { return !!(await a.isSameEntry?.(b)); } catch { return false; }
}

/**
 * Opens a local file: `handle` (a FileSystemFileHandle) or `file` (a File, from the file
 * input). Into the scratchpad, keeping the text there as an earlier version, if it holds no
 * file; else into a tab of its own. A file open already is read again in its tab. `note`:
 * said after it (that a launch gave more files than are opened).
 */
export async function openLocal({ handle = null, file = null }, note = '') {
  const name = handle?.name || file?.name || 'the file';
  let read;
  try {
    file ??= await handle.getFile();
    if (file.size > MAX_TEXT_BYTES) {
      status(`${name} is too large to edit here (${formatSize(file.size)}; at most ${formatSize(MAX_TEXT_BYTES)}).`, 'warn');
      return;
    }
    read = await readLocal(file);
  } catch (e) {
    report(e, 'opening a file from this computer');
    status(`Could not read ${name}: ${e.message}`, 'bad');
    return;
  }
  const open = await tabOfHandle(handle);
  if (open?.kind === 'local' || (!open && scratchHasFile())) {
    await openLocalTab(open, { handle, file, read }, note);
    return;
  }
  // (the same file again, its version on disk: what is in the editor is kept as a version)
  if (active.kind !== 'scratch') go(null);
  await routing;
  keepVersion(K.scratch, src().value, `before ${file.name} was opened into it`);
  setLocal({ id: newLocalId(), name: file.name, handle, format: read.format, known: read.known });
  setText(read.text, true);
  saveDraftNow();
  keepLocal();
  hideBanner();
  showDoc();
  const how = read.format.utf8 === false
    ? `It is not UTF-8 text: the characters meditor cannot read show as �, and it is not saved back.`
    : handle ? shortcutText('Ctrl+S saves it back to the file.', IS_MAC)
      : canPickFiles() ? 'Download it when done, or open a repository to commit it there.'
        : shortcutText(noSaveBackText(isBrave()), IS_MAC);
  status(`${file.name} is in the scratchpad now. ${how}${note ? ` ${note}` : ''}`, read.format.utf8 === false || note || (!handle && !canPickFiles()) ? 'warn' : '');
}

/**
 * Opens a local file in a tab of its own (`d`: the tab it is open in already, whose text is
 * then the file's version on disk, undoably; null: a new one).
 */
async function openLocalTab(d, { handle, file, read }, note) {
  if (d) {
    if (d !== active) {
      go({ local: d.localId });
      await routing;
    }
    if (active !== d) return;
    setLocal({ ...d.local, name: file.name, handle, format: read.format, known: read.known });
    state.doc = { base: read.text, sha: LOCAL_SHA, isNew: false };
    drafts.rebase(read.text, LOCAL_SHA);
    setText(read.text, true);
    saveDraftNow();
    keepLocalTab(d);
    hideBanner();
    showDoc();
    status(`${file.name} is as on disk now (Ctrl+Z goes back to what was here).${note ? ` ${note}` : ''}`, note ? 'warn' : '');
    return;
  }
  const id = newLocalId();
  d = tabs.add(newDoc({ kind: 'local', localId: id }));
  activateDoc(d, { show: false });
  history.pushState(null, '', `#local=${id}`);
  setLocal({ id, name: file.name, handle, format: read.format, known: read.known });
  fillLocalTab(d);
  keepLocalTab(d);
  const how = read.format.utf8 === false
    ? `It is not UTF-8 text: the characters meditor cannot read show as �, and it is not saved back.`
    : handle ? shortcutText('Ctrl+S saves it back to the file.', IS_MAC)
      : shortcutText(noSaveBackText(isBrave()), IS_MAC);
  status(`${file.name} is open in a tab of its own (the scratchpad holds another file). ${how}${note ? ` ${note}` : ''}`, read.format.utf8 === false || note || !handle ? 'warn' : '');
}

/** "open a local file" where the browser has showOpenFilePicker: a file with a handle. */
export async function pickLocal() {
  let handles;
  try {
    handles = await showOpenFilePicker({ id: 'meditor-local', types: LOCAL_TYPES });
  } catch (e) {
    if (e.name !== 'AbortError') status(`Could not open a file: ${report(e, 'picking a file to open').message}`, 'bad');
    return;
  }
  if (handles?.[0]) openLocal({ handle: handles[0] });
}

/** Writes `text` to the file `handle`, in `format`; resolves with its time of modification. */
async function writeHandle(handle, text, format) {
  const w = await handle.createWritable();
  try {
    await w.write(encodeFile(text, format));
    await w.close();
  } catch (e) {
    await w.abort?.().catch(() => {});
    throw e;
  }
  try { return (await handle.getFile()).lastModified; } catch { return Date.now(); }
}

export const hasSavePicker = () => typeof showSaveFilePicker === 'function';
/** The browser lets a page open a file it can write back (Chrome, Edge; not Safari, Firefox, nor Brave by default). */
const canPickFiles = () => typeof showOpenFilePicker === 'function';
/** Brave, which says so (its users are told of the flag that lets pages write files). */
const isBrave = () => !!navigator.brave;

/**
 * "save as…": the open document, to a file on this computer chosen in the browser's dialog
 * (where it has showSaveFilePicker; elsewhere it is downloaded). The scratchpad then is that
 * file's (Ctrl+S saves it there); a repository's file is saved as a copy, and stays the
 * repository's. A dialog cancelled does nothing. Resolves with whether it was written.
 */
export async function saveAs() {
  if (!hasSavePicker()) {
    download();
    // (a file opened from this computer, downloaded instead: say why, once per file)
    if (!state.loc && local && !local.handle && !local.toldNoSave) {
      local.toldNoSave = true;
      status(shortcutText(noSaveBackText(isBrave()), IS_MAC), 'warn');
    }
    return false;
  }
  const loc = state.loc;
  // (the tab it is saved from: another may be in front by the time it is written)
  const d = active;
  const dLocal = local;
  const name = suggestedName({ local: loc ? null : dLocal, path: loc?.path, deck: isDeckDoc() });
  let handle;
  try {
    handle = await showSaveFilePicker(saveOptions(name));
  } catch (e) {
    if (e.name !== 'AbortError') status(`Could not save: ${report(e, 'picking where to save').message}`, 'bad');
    return false;
  }
  if (!d.ta) return false; // (its tab was closed meanwhile)
  // (the line endings and byte-order mark of the file it came from; always UTF-8)
  const f = (loc ? d.doc.format : dLocal?.format) || PLAIN_FORMAT;
  const format = { eol: f.eol, bom: f.bom, utf8: true };
  const text = d.ta.value;
  let lastModified;
  try {
    lastModified = await writeHandle(handle, text, format);
  } catch (e) {
    report(e, 'saving a file to this computer (save as)');
    status(`Could not save ${handle.name}: ${e.message}`, 'bad');
    return false;
  }
  if (loc) {
    status(`Saved a copy of ${basename(loc.path)} as ${handle.name} on this computer.`);
    return true;
  }
  if (d.kind === 'local') {
    // a local file's tab is the file saved as, from then on (even if another is in front now)
    const l = { id: d.localId, name: handle.name, handle, format, known: { lastModified, text } };
    if (active === d) setLocal(l);
    else d.local = l;
    savedLocalTab(d, text);
    if (active === d) showDoc();
    if (active === d && dLocal?.shared) hideBanner(); // (no longer a text kept only here)
    renderTabs();
    status(shortcutText(`Saved as ${handle.name}: its tab is that file now, and Ctrl+S saves it there.`, IS_MAC));
    return true;
  }
  if (active !== d) { // (another tab came to the front meanwhile: a copy, the scratchpad stays as it was)
    status(`Saved the scratchpad as ${handle.name}.`);
    return true;
  }

  setLocal({ id: newLocalId(), name: handle.name, handle, format, known: { lastModified, text } });
  // (the text stored now, not when the typing pauses: else the hint's `at` would name the
  // draft stored before, of other text, and a tab opened meanwhile would take the file with it)
  saveDraftNow();
  keepLocal();
  showDoc();
  status(shortcutText(`Saved as ${handle.name}: the scratchpad is that file now, and Ctrl+S saves it there.`, IS_MAC));
  return true;
}

let localSaving = null;
/**
 * Saves the scratchpad's text to the local file (asking for permission to write, if need be);
 * `force`: even if it has changed on disk. Resolves with whether it was written.
 */
export function saveLocal(force = false) {
  if (!local?.handle || state.loc) return Promise.resolve(false);
  localSaving ??= writeLocal(local, force, active).finally(() => { localSaving = null; });
  return localSaving;
}

/** A local file's tab (`d`) was saved, `text` written: that is its base now, and its draft goes. */
function savedLocalTab(d, text) {
  keepLocalTab(d);
  const doc = { base: text, sha: LOCAL_SHA, isNew: false };
  if (d === active) {
    state.doc = doc;
    drafts.committed(localDraftKey(d.localId), text, LOCAL_SHA);
  } else {
    d.doc = doc;
    if (d.drafts) Object.assign(d.drafts, { base: text, edited: false });
    store.del(localDraftKey(d.localId));
  }
}

async function writeLocal(l, force, d) {
  const { handle, name } = l;
  if (l.format.utf8 === false) {
    status(`${name} is not UTF-8 text, so meditor does not write over the characters it could not read: download it instead.`, 'bad');
    return false;
  }
  try {
    // (a handle kept from an earlier visit has lost it: the browser asks the user again)
    const mode = { mode: 'readwrite' };
    if (handle.queryPermission && (await handle.queryPermission(mode)) !== 'granted'
      && (await handle.requestPermission(mode)) !== 'granted') {
      status(`meditor may not write to ${name}: allow it when asked, or download the text instead.`, 'warn');
      return false;
    }
    if (!force) {
      let file = null;
      try {
        file = await handle.getFile();
      } catch (e) {
        // moved, renamed or deleted since: written anew there, it would surprise
        if (e.name !== 'NotFoundError') throw e;
        showBanner(`${name} is no longer where it was (moved, renamed or deleted).`, hasSavePicker()
          ? [['save as…', () => { hideBanner(); saveAs(); }, 'primary'], ['cancel', () => hideBanner()]]
          : [['download it', () => { hideBanner(); download(); }, 'primary'], ['cancel', () => hideBanner()]]);
        return false;
      }
      if (await changedOnDisk(l.known, file)) {
        showBanner(`${name} has changed on disk since meditor last read or saved it.`, [
          ['overwrite it', () => { hideBanner(); saveLocal(true); }],
          ['open the version on disk', () => { hideBanner(); openLocal({ handle }); }],
          ['cancel', () => hideBanner()],
        ]);
        return false;
      }
    }
    const text = d.ta.value; // (its own: another tab may be in front by now)
    const lastModified = await writeHandle(handle, text, l.format);
    l.known = { lastModified, text };
    if (d.kind === 'local') savedLocalTab(d, text);
    else keepKnown(l);
    // what was saved is the scratchpad's draft now, too: a tab opened meanwhile shows it
    if (d.kind === 'scratch' && local === l) saveDraftNow();

    updateDirty();
    updateCommitButton();
    status(`Saved ${name}.`);
    return true;
  } catch (e) {
    report(e, 'saving a file to this computer');
    status(`Could not save ${name}: ${e.message}. ${hasSavePicker() ? 'Save it as another file, or download it' : 'Download it'} instead.`, 'bad');
    return false;
  }
}
