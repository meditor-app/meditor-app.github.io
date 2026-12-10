// Backups of the drafts on GitHub, and the other devices' drafts.

import { escapeHtml } from '../markdown.js';
import { merge3, draftLabel } from '../diff.js';
import { Backups, backupRef, backupPolicy, warningText } from '../backup.js';
import { $, store, onDraftStored, state, status, busy } from './context.js';
import { report } from './errors.js';
import { draftKey, src } from './document.js';
import { setText } from './editor.js';
import { idbDo } from './idb.js';
import { saveDraftNow } from './keepdrafts.js';
import { nextConflict } from './merge.js';
import { go, when, showBanner, hideBanner } from './navigation.js';
import { imageId, imagesOf, pendingEntry } from './paste.js';
import { renderPreview } from './preview.js';
import { closeDrawer } from './view.js';
import { setHtml } from './html.js';

// ---------------------------------------------------------------- backups on GitHub
//
// Optional, per repository, off until turned on (in the dialog behind the line at the top of
// the file list): the drafts of a repository in this browser, with their pasted images, are
// also kept on GitHub, on a ref of this browser's own (backup.js does the work, and says what
// is written where). Another device with backups of the repository turned on offers a newer
// draft of the file it opens, to take or to merge, and lists the other devices' drafts.

export const backups = new Backups({
  store,
  keys: () => {
    const out = [];
    try { for (let i = 0; i < localStorage.length; i++) out.push(localStorage.key(i)); } catch { /* no storage */ }
    return out;
  },
  gh: () => (state.user ? state.gh : null),
  images: async (key) => Promise.all((await imagesOf(key)).map(async (r) => (
    { path: r.path, rel: r.rel, type: r.blob.type, bytes: new Uint8Array(await r.blob.arrayBuffer()) }))),
  online: () => navigator.onLine !== false,
  onStatus: (repo, s) => {
    noteBackupFailure(repo, s);
    showBackupStatus();
  },
  nav: navigator,
});
onDraftStored((key) => backups.changedKey(key));

/** A backup that failed (it is retried) is recorded; its retries only if they fail differently. */
const backupFailed = new Map(); // repository: the error its backup last failed with
function noteBackupFailure(repo, s) {
  const error = s?.state === 'failed' ? String(s.error || 'failed') : '';
  if (s?.state === 'running') return; // (a retry: its outcome tells)
  if (error && error !== backupFailed.get(repo)) report(new Error(error), `backing up the drafts of ${repo}`);
  backupFailed.set(repo, error);
}

/** The open repository's backups can be offered: signed in, and it can be pushed to. */
const canBackUp = () => !!state.repo && !!state.user && state.repo.canPush;

/** What the line at the top of the file list says of the open repository's backups: [text, title, class]. */
function backupLine(s) {
  const where = s.mode === 'branch' ? `the branch ${s.ref.slice('refs/heads/'.length)}` : s.ref;
  if (!s.on) return ['back up drafts…', 'Your drafts of this repository are kept in this browser only. Click to back them up to GitHub.', ''];
  if (s.state === 'running') return ['backing up…', `Backing up the drafts to ${where}.`, 'on'];
  if (s.state === 'failed') {
    return [`backup failed, retrying${s.retryAt ? ` at ${when(s.retryAt)}` : ''}`, `The last backup to ${where} failed: ${s.error}`, 'bad'];
  }
  if (s.state === 'waiting') return [`backup waits (${s.error})`, `The drafts are backed up to ${where} once you are ${s.error === 'offline' ? 'online' : 'signed in'}.`, 'on'];
  const last = s.at ? `backed up ${when(s.at)}` : 'backup soon';
  return [s.state === 'pending' && s.at ? `${last} · changes soon` : last, `The drafts are backed up to ${where} of this repository.`, 'on'];
}

/** backupLine, saying so when anyone (or the enterprise) can read the backups. */
function backupLineFor(repo) {
  const s = backups.status(repo.full);
  const [text, title, cls] = backupLine(s);
  const { warning } = backupPolicy(repo);
  if (!s.on || !warning) return [text, title, cls];
  return [`${warning}! · ${text}`, `${title} ${warningText(warning)}`, 'bad']; // (first: the line may be cut)
}

export function showBackupStatus() {
  const b = $('backupBtn');
  b.hidden = !canBackUp();
  if (b.hidden) return;
  const [text, title, cls] = backupLineFor(state.repo);
  b.textContent = text;
  b.title = title;
  b.className = `backupstate ${cls}`;
  if ($('backupDlg').open && backups.isOn(state.repo.full)) $('backupState').textContent = title;
}

/** The first draft of a repository that could be backed up: say once that it is only here. */
export function suggestBackup() {
  const repo = state.repo;
  // (never for a repository others can read: one click would publish the drafts)
  if (!canBackUp() || !backupPolicy(repo).suggest || backups.isOn(repo.full) || backups.asked(repo.full) || !$('banner').hidden) return;
  backups.setAsked(repo.full);
  showBanner('Your changes are kept in this browser only.', [
    ['back them up to GitHub…', () => { hideBanner(); openBackupDialog(); }],
    ['not now', hideBanner],
  ]);
}

export function openBackupDialog() {
  if (!canBackUp()) return;
  const repo = state.repo;
  const on = backups.isOn(repo.full);
  $('backupRepo').textContent = repo.full;
  $('backupOn').checked = on;
  $('backupConfirm').hidden = true;
  const { warning } = backupPolicy(repo);
  $('backupWarn').hidden = !warning;
  $('backupWarn').textContent = warningText(warning);
  $('backupConfirmGo').textContent = `yes, back up to this ${warning || 'public'} repository`;
  $('backupOff').hidden = true;
  $('backupError').hidden = true;
  $('backupOthers').hidden = true;
  $('backupDevices').replaceChildren(); // (a list from before must not be clicked while the new one loads)
  $('deviceName').value = backups.device().name;
  showBackupWhat();
  $('backupState').textContent = on ? backupLineFor(repo)[1] : '';
  $('backupDlg').showModal();
  listOtherDevices(true);
}

function showBackupWhat() {
  const repo = state.repo;
  const ref = backupRef(backups.device().id, backups.mode(repo.full));
  const where = ref.startsWith('refs/heads/')
    ? `the branch <code>${escapeHtml(ref.slice('refs/heads/'.length))}</code> (GitHub would not take a ref outside the branches here)`
    : `<code>${escapeHtml(ref)}</code>, a ref that is not a branch, so github.com lists it nowhere,`;
  setHtml($('backupWhat'), `Each backup is a commit on ${where} of ${escapeHtml(repo.full)}: the text of every draft of this repository in this browser (all its branches), the images pasted into them, and a list of them. Your branches are never touched. Anyone who can read the repository can read the backups. A backup follows each change after a few seconds; other devices with backups of this repository turned on offer your drafts when they open the file.`);
}

/** The list of the drafts that other devices backed up (and a way to delete a lost device's backup). */
async function listOtherDevices(fresh = false) {
  const repo = state.repo;
  const box = $('backupOthers');
  const list = $('backupDevices');
  let devices;
  try {
    devices = await backups.devices(repo.owner, repo.name, { fresh });
  } catch (e) {
    report(e, 'listing the other devices’ backups');
    if (state.repo !== repo || !$('backupDlg').open) return;
    box.hidden = false;
    list.replaceChildren();
    $('backupOthersNote').textContent = `The other devices’ backups could not be listed: ${e.message}`;
    return;
  }
  if (state.repo !== repo || !$('backupDlg').open) return;
  const others = devices.filter((d) => !d.self);
  box.hidden = !others.length;
  $('backupOthersNote').textContent = 'Open a draft to take it, or to merge it with yours. A device you no longer have: delete its backup.';
  list.replaceChildren();
  for (const d of others) {
    const li = document.createElement('li');
    const head = document.createElement('div');
    head.className = 'devhead';
    const name = document.createElement('b');
    name.textContent = d.manifest ? d.manifest.device.name : 'a backup that cannot be read';
    const info = document.createElement('span');
    info.className = 'help';
    const n = d.manifest?.drafts.length || 0;
    const last = d.manifest ? Math.max(d.manifest.written, ...d.manifest.drafts.map((x) => x.at)) : 0;
    info.textContent = d.manifest ? `${n === 1 ? '1 draft' : `${n} drafts`}${last ? ` · ${when(last)}` : ''}` : d.ref;
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'tiny danger';
    del.textContent = 'delete its backup';
    del.title = `delete ${d.ref} from GitHub`;
    del.addEventListener('click', async () => {
      if (del.dataset.sure !== '1') {
        del.dataset.sure = '1';
        del.textContent = 'delete it for good?';
        return;
      }
      del.disabled = true;
      try {
        await backups.remove(repo.owner, repo.name, d.id, d.mode);
        listOtherDevices();
      } catch (e) {
        showBackupError(e);
        del.disabled = false;
      }
    });
    head.append(name, info, del);
    li.append(head);
    if (d.manifest?.drafts.length) {
      const ul = document.createElement('ul');
      for (const x of d.manifest.drafts) {
        const item = document.createElement('li');
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = x.path;
        const meta = document.createElement('span');
        meta.className = 'help';
        meta.textContent = ` ${x.ref} · ${when(x.at)}`;
        b.addEventListener('click', () => openDeviceDraft(repo, d.id, x));
        item.append(b, meta);
        ul.append(item);
      }
      li.append(ul);
    }
    list.append(li);
  }
}

function showBackupError(e) {
  report(e, 'changing the backups');
  $('backupError').textContent = e.message || String(e);
  $('backupError').hidden = false;
}

/** A draft chosen in the list of other devices' drafts: open its file, and offer it there. */
let backupPick = null;
function openDeviceDraft(repo, id, d) {
  const loc = { owner: repo.owner, name: repo.name, ref: d.ref, path: d.path };
  backupPick = { id, key: draftKey(loc) };
  $('backupDlg').close();
  closeDrawer();
  if (state.loc && draftKey(state.loc) === draftKey(loc)) checkOtherDevices(state.loc);
  else go(loc);
}

export function onBackupSwitch() {
  const repo = state.repo;
  const on = $('backupOn').checked;
  // a repository others can read: the box alone does not turn backups on, the button below does
  $('backupConfirm').hidden = !(on && backupPolicy(repo).confirm && !backups.isOn(repo.full));
  if (!$('backupConfirm').hidden) {
    $('backupConfirmGo').focus();
    return;
  }
  setBackup(on);
}

/** Turns the open repository's backups on or off (asked, and confirmed where that is needed). */
export function setBackup(on) {
  const repo = state.repo;
  $('backupOn').checked = on;
  $('backupConfirm').hidden = true;
  const had = !!backups.state(repo.full).commit;
  backups.setOn(repo.full, on);
  $('backupOff').hidden = on || !had;
  $('backupError').hidden = true;
  showBackupWhat();
  $('backupState').textContent = on ? backupLineFor(repo)[1] : 'Backups are off: the drafts are kept in this browser only.';
}

export async function deleteOwnBackup() {
  const repo = state.repo;
  $('backupDelete').disabled = true;
  try {
    await backups.remove(repo.owner, repo.name);
    $('backupOff').hidden = true;
    $('backupState').textContent = 'Backups are off, and this browser’s backup is deleted from GitHub.';
  } catch (e) {
    showBackupError(e);
  } finally {
    $('backupDelete').disabled = false;
  }
}

/**
 * The file `loc` was opened: if another device has a newer draft of it (its repository being
 * backed up), offer it in the banner, to take or to merge with the text here.
 */
export async function checkOtherDevices(loc) {
  const pick = backupPick?.key === draftKey(loc) ? backupPick : null;
  backupPick = null;
  if (!state.user || !backups.isOn(`${loc.owner}/${loc.name}`) || navigator.onLine === false) return;
  const local = store.get(draftKey(loc));
  let o;
  try {
    o = await backups.offer(loc, src().value, local?.at || 0, pick);
  } catch {
    return; // (quietly: it is only an offer)
  }
  if (state.loc !== loc) return;
  if (!o) {
    if (pick) status('That draft is the text you have here already.');
    return;
  }
  // a banner that waits for an answer (a draft made on another version, a merge) stays
  if (!pick && !$('banner').hidden && $('banner').dataset.kind !== 'restored') return;
  let text;
  try {
    text = (await state.gh.getBlob(loc.owner, loc.name, o.draft.blob))?.text;
  } catch {
    return;
  }
  if (typeof text !== 'string' || state.loc !== loc || text === src().value) return;
  const name = o.device.name;
  const sameBase = (o.draft.base === undefined ? state.doc.sha : o.draft.base) === (state.doc.isNew ? null : state.doc.sha);
  const what = `${pick ? 'The' : 'A newer'} draft of this file from ${name} (${when(o.draft.at)})${sameBase ? '' : ', made on another version of it than the one on GitHub now'}.`;
  const ignore = ['ignore', () => { backups.ignore(o.id, loc.ref, loc.path, o.draft.at); hideBanner(); }];
  const merge = ['merge it with mine', () => mergeDeviceDraft(loc, o, text)];
  const use = ['use it', () => {
    setText(text, true);
    hideBanner();
    saveDraftNow();
    importDeviceImages(loc, o);
    status(`The draft from ${name} is in the editor; Ctrl+Z goes back to yours.`);
  }];
  showBanner(what, sameBase ? [[...use, 'primary'], merge, ignore] : [[...merge, 'primary'], ignore]);
}

/** Merges another device's draft `o` (its text `theirs`) with the text here, as git would. */
async function mergeDeviceDraft(loc, o, theirs) {
  let base = state.doc.base; // the version it was made on; if not known, the one open here
  if (o.draft.base === null) base = '';
  else if (o.draft.base) {
    let blob;
    try {
      blob = await busy('loading the version that draft was made on', () => state.gh.getBlob(loc.owner, loc.name, o.draft.base));
    } catch {
      return; // (busy said why)
    }
    if (state.loc !== loc) return;
    if (!blob) {
      status('The version that draft was made on is not text meditor can read, so it cannot be merged.', 'bad');
      return;
    }
    base = blob.text;
  }
  const label = draftLabel(o.device.name);
  const r = merge3(base, src().value, theirs, { theirsLabel: label });
  setText(r.text, true);
  saveDraftNow();
  importDeviceImages(loc, o);
  const n = r.conflicts.length;
  if (n) {
    showBanner(`Merged the draft from ${o.device.name} with yours. ${n === 1 ? '1 conflict is' : `${n} conflicts are`} left, between “<<<<<<< mine” and “>>>>>>> ${label}”: keep what should stay and delete the marker lines. Until then meditor does not commit.`,
      [['next conflict', nextConflict, 'primary']]);
    nextConflict();
  } else {
    showBanner(`Merged the draft from ${o.device.name} with yours, with no conflict. Check the result; Ctrl+Z undoes it.`);
  }
}

/** The images pasted into another device's draft come along: kept with this draft, as if pasted here. */
async function importDeviceImages(loc, o) {
  const doc = draftKey(loc);
  const missing = o.draft.images.filter((i) => !state.pending.has(i.path));
  if (!missing.length) return;
  try {
    for (const i of missing) {
      const bytes = await state.gh.blobBytes(loc.owner, loc.name, i.blob);
      const blob = new Blob([bytes], { type: i.type || '' });
      await idbDo('readwrite', (s) => s.put({ id: imageId(doc, i.path), doc, path: i.path, rel: i.rel, blob, at: Date.now() }));
      if (state.loc === loc) state.pending.set(i.path, pendingEntry(blob, i.rel));
    }
  } catch (e) {
    report(e, 'fetching the images of another device’s draft');
    status(`The images of that draft could not all be fetched: ${e.message}`, 'warn');
  }
  if (state.loc === loc) renderPreview(true);
  backups.changedKey(doc);
}
