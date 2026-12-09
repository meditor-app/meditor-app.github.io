// Keeping drafts: the text stored as a draft as it is typed, the browser asked to keep the
// site's storage, and the drafts other tabs store.

import { formatSize } from '../images.js';
import { shouldAskPersist } from '../drafts.js';
import { asHint } from '../localfile.js';
import { backups, showBackupStatus, suggestBackup } from './backups.js';
import { $, K, store, drafts, state, toast, draftWarning } from './context.js';
import { src, docId, local } from './document.js';
import { asStored, versionBeforeSave, keepVersion } from './drafthistory.js';
import { setText, draftTimer } from './editor.js';
import { keptDraftAt, syncLocal } from './localfiles.js';
import { when, showBanner, hideBanner } from './navigation.js';
import { renderTree } from './tree.js';

/** Stores the text as a draft, if the user changed it in this tab (see drafts.js). */
export function saveDraftNow() {
  clearTimeout(draftTimer);
  // the tree marks files with a draft: rebuilt only when that changes (it is costly, and
  // reopens directories the user closed)
  // (nothing edited, nothing saved: and nothing read, a long draft being megabytes, #132)
  const key = drafts.key;
  const saved = drafts.save(src().value);
  if (saved.stored === undefined) {
    draftWarning();
    return;
  }
  const had = !!saved.stored;
  if (state.loc && had !== store.has(drafts.key)) {
    renderTree();
    if (!had) suggestBackup();
  }
  draftWarning();
  // what was stored before may be kept as an earlier version (see "draft history")
  if (saved.ok && saved.action !== 'keep') versionBeforeSave(key, asStored(saved.stored));
  if (saved.action === 'set' && saved.ok) keepStorage();
  // the scratchpad's file: the draft it is restored from (see "local files")
  if (saved.action === 'set' && saved.ok && key === K.scratch) keptDraftAt(drafts.seen);
}

// ---------------------------------------------------------------- keeping drafts
//
// Unless asked to keep it, a browser may clear the site's storage, drafts and all, when it runs
// short of room. It is asked once there is a draft (or a pasted image) to keep, not on a bare
// visit, and after a refusal not again for a week (drafts.js shouldAskPersist). The account
// dialog says which it is.

const installedApp = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
let keepAsked = false; // (once per visit at most)

export async function keepStorage() {
  const s = navigator.storage;
  if (keepAsked || !s?.persist || !s.persisted) return;
  keepAsked = true;
  try {
    if (await s.persisted()) return;
    const now = Date.now();
    if (!shouldAskPersist({ last: store.get(K.persist), now, installed: installedApp() })) return;
    store.set(K.persist, { at: now, app: installedApp() });
    await s.persist();
  } catch { /* not offered here: the drafts are kept as the browser sees fit */ }
}

/** The account dialog's line on the drafts: whether the browser may clear them. */
export async function showKeepState() {
  const line = $('keepState');
  const ask = $('keepAsk');
  const s = navigator.storage;
  let kept = null;
  let used = '';
  try {
    if (s?.persisted) kept = await s.persisted();
    const est = s?.estimate ? await s.estimate() : null;
    if (est?.usage) used = ` They take ${formatSize(est.usage)} here.`;
  } catch { /* unknown */ }
  line.className = `help keepstate${kept ? ' kept' : ''}`;
  line.textContent = kept === true
    ? `Kept until you commit them: this browser will not clear them to make room.${used}`
    : kept === false
      ? `Kept until you commit them, but this browser may clear them if it runs short of space (Safari also after weeks unused). Commit what matters, or ask it to keep them.${used}`
      : `Kept until you commit them, as long as this browser keeps the site's data.${used}`;
  line.title = 'Drafts, the scratchpad and pasted images live in this browser\'s storage for this site. Browsers clear it when space runs out, unless the site is allowed to keep it ("persistent storage").';
  ask.hidden = kept !== false;
}

export async function askKeep() {
  const s = navigator.storage;
  let ok = false;
  try { ok = await s.persist(); } catch { /* refused */ }
  store.set(K.persist, { at: Date.now(), app: installedApp() });
  await showKeepState();
  if (!ok) toast('The browser did not agree to keep them (Chrome decides by how much you use the site; installing meditor as an app helps).', 8000, { error: true });
}

/** Another tab stored a draft: show it in the file list, and offer it if it is of this document. */
export function onStorage(e) {
  if (e.key?.startsWith('meditor:backup')) showBackupStatus(); // another tab backed up, or turned it on or off
  if (e.key === K.local) {
    // another tab opened a file into the scratchpad, saved it as one, or let go of it
    const id = (v) => { try { return asHint(JSON.parse(v))?.id ?? null; } catch { return null; } };
    if (id(e.oldValue) !== id(e.newValue)) syncLocal(true);
    return;
  }
  if (e.key?.startsWith(K.draft)) backups.changedKey(e.key);
  if (!e.key || (e.key !== K.scratch && !e.key.startsWith(K.draft))) return;
  if (e.key.startsWith(K.draft) && (e.oldValue === null) !== (e.newValue === null)) renderTree();
  let v = null;
  try { v = e.newValue === null ? null : JSON.parse(e.newValue); } catch { return; }
  offerIncoming(e.key, v);
}

/**
 * Another tab stored `v` under `key`: if it is the open document's draft, and newer than what
 * it shows, it is offered. (Without arguments: what is stored of the open document now, as a
 * tab is put in front: what another window stored while it was not, see src/ui/tabs.js.)
 */
export function offerIncoming(key = drafts.key, v = key && store.get(key)) {
  if (!key) return;
  const d = drafts.incoming(key, v, src().value);
  if (!d) return;
  // made on another version of the file: taking it, then committing, would undo a change
  const stale = d.stale ? `, made on another version of it than the one open here (it has changed on GitHub)` : '';
  showBanner(`Another tab or window saved changes to ${state.loc ? 'this file' : 'the scratchpad'} at ${when(d.at)}${stale}.`, [
    ['show them', () => {
      keepVersion(docId(), src().value, 'before another tab’s changes took its place');
      setText(d.text);
      drafts.take(d);
      hideBanner();
      draftWarning();
      // the scratchpad's file: this tab's text is its draft now; or it may take the file now
      if (!state.loc && local) keptDraftAt(d.at || 0);
      else if (!state.loc) syncLocal(true);
    }],
    ['keep mine', () => { drafts.keepMine(d); hideBanner(); saveDraftNow(); }],
  ]);
}
