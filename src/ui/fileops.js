// A file of the branch renamed, moved or deleted (each a commit), or a new one begun.

import { escapeHtml } from '../markdown.js';
import { formatFragment, dirname, basename, joinPath, movePath, removeRecent, renameRecent } from '../links.js';
import { newFilePath } from '../filetypes.js';
import { $, K, store, drafts, state, toast, status, busy, draftWarning } from './context.js';
import { report } from './errors.js';
import { active, draftKey, isDirty } from './document.js';
import { asStored, moveFileVersions, toBin } from './drafthistory.js';
import { draftTimer } from './editor.js';
import { saveDraftNow } from './keepdrafts.js';
import { go, showDoc } from './navigation.js';
import { forgetImages, movePending } from './paste.js';
import { rememberRecent } from './recent.js';
import { dropDoc, dropFileTab, renderTabs } from './tabs.js';
import { renderTree, treeChanged } from './tree.js';

// ---------------------------------------------------------------- rename, move, delete
//
// Each is one commit straight to the branch of the file list. A rename is made with the Git
// Data API (commitChanges), so that the history shows one commit, not a delete and a create.
// What this browser keeps about the file (its draft, its place in the recent files) follows
// it. A file that is not on GitHub yet (a new file, or only a draft) is renamed or dropped
// here only, without a commit.

let fileAction = null; // { act: 'move'|'delete', path, entry }

export function openFileDialog(act, path) {
  const repo = state.repo;
  if (!repo || !state.tree) return;
  if (!state.user || !repo.canPush) return;
  const entry = state.tree.entries.find((e) => e.type === 'file' && e.path === path) || null;
  fileAction = { act, path, entry };
  const move = act === 'move';
  $('fileVerb').textContent = move ? 'Rename or move' : 'Delete';
  $('fileFrom').textContent = path;
  $('fileToBox').hidden = !move;
  $('fileTo').required = move;
  $('fileTo').value = path;
  $('fileMsgBox').hidden = !entry;
  $('fileMsg').required = !!entry;
  $('fileMsg').value = move ? '' : `Delete ${basename(path)}`;
  $('fileMsg').dataset.edited = '';
  $('fileError').hidden = true;
  const go = $('fileGo');
  go.textContent = move ? 'rename' : 'delete';
  go.classList.toggle('danger', !move);
  go.disabled = false;
  const draft = store.get(draftKey({ owner: repo.owner, name: repo.name, ref: state.tree.ref, path }));
  const open = state.loc?.path === path;
  const unsaved = draft || (open && isDirty());
  $('fileNote').textContent = !entry
    ? (move ? 'It is not on GitHub yet: only the draft in this browser is renamed.' : 'It is not on GitHub yet: this discards the draft kept in this browser.')
    : move ? `This commits straight to ${state.tree.ref}.${unsaved ? ' Your unsaved changes to it move with it.' : ''}`
      : `This commits straight to ${state.tree.ref}.${unsaved ? ' Your unsaved changes to it are discarded.' : ''} The file stays in the branch's history.`;
  $('fileDlg').showModal();
  if (move) {
    const i = $('fileTo');
    const dir = dirname(path);
    i.focus();
    i.setSelectionRange(dir ? dir.length + 1 : 0, path.replace(/\.[^./]+$/, '').length);
    suggestMoveMessage();
  } else {
    $('fileMsg').select();
  }
}

/** The default message, kept in step with the new path until the user edits it. */
export function suggestMoveMessage() {
  const msg = $('fileMsg');
  if (msg.dataset.edited === '1' && msg.value) return;
  const from = fileAction.path;
  const to = movePath(from, $('fileTo').value) || '';
  msg.value = !to || to === from ? '' : dirname(to) === dirname(from) ? `Rename ${basename(from)} to ${basename(to)}` : `Move ${from} to ${to}`;
  msg.dataset.edited = '';
}

/** Why `to` cannot be the new path of `from`, or '' if it can. */
function badMovePath(from, to) {
  if (to === null) return 'Give a path inside the repository.';
  if (!to) return 'Give the new path.';
  if (to === from) return 'That is where it is already.';
  const entries = state.tree.entries;
  const hit = entries.find((e) => e.path === to);
  if (hit) return hit.type === 'dir' ? `${to} is a directory.` : `There is already a file ${to}.`;
  const parts = to.split('/');
  for (let i = 1; i < parts.length; i++) {
    const p = parts.slice(0, i).join('/');
    if (entries.some((e) => e.type === 'file' && e.path === p)) return `${p} is a file, so it cannot hold others.`;
  }
  const repo = state.repo;
  if (store.get(draftKey({ owner: repo.owner, name: repo.name, ref: state.tree.ref, path: to }))) return `You have a draft of ${to} in this browser; open it and commit or discard it first.`;
  return '';
}

export async function doFileAction() {
  const { act, path, entry } = fileAction;
  const repo = state.repo;
  const ref = state.tree.ref;
  const loc = { owner: repo.owner, name: repo.name, ref, path };
  const isOpen = state.loc && draftKey(state.loc) === draftKey(loc);
  if (isOpen) saveDraftNow();
  const err = $('fileError');
  err.hidden = true;
  const to = act === 'move' ? movePath(path, $('fileTo').value) : null;
  if (act === 'move') {
    const why = badMovePath(path, to);
    if (why) {
      err.textContent = why;
      err.hidden = false;
      return;
    }
  }
  const message = $('fileMsg').value.trim();
  $('fileGo').disabled = true;
  let r = null;
  try {
    if (entry) {
      const changes = act === 'move'
        ? [{ path, delete: true, expect: entry.sha }, { path: to, sha: entry.sha, mode: entry.mode, expect: null }]
        : [{ path, delete: true, expect: entry.sha }];
      r = await busy(act === 'move' ? `moving ${path}` : `deleting ${path}`,
        () => state.gh.commitChanges(repo.owner, repo.name, ref, { message, changes }));
    }
  } catch (e) {
    report(e, act === 'move' ? 'moving a file' : 'deleting a file');
    // renames and deletes go straight to the branch: there is no pull request to offer here
    err.textContent = e.body?.protected
      ? `GitHub refused to change ${ref}, a protected branch: ${String(e.body.message).trim().replace(/\.$/, '')}. Rename or delete the file through a pull request on GitHub instead.`
      : e.message;
    err.hidden = false;
    $('fileGo').disabled = false;
    return;
  }
  $('fileDlg').close();

  // what this browser keeps about the file follows it
  const draft = store.get(draftKey(loc));
  store.del(draftKey(loc));
  if (act === 'move') {
    if (draft) store.set(draftKey({ ...loc, path: to }), draft);
    movePending(loc, { ...loc, path: to });
    moveFileVersions(draftKey(loc), draftKey({ ...loc, path: to }));
    store.set(K.recent, renameRecent(store.get(K.recent, []), loc, to));
    if (entry) {
      entry.path = to;
      treeChanged();
      // the directories it may have moved into, for the checks of the next move
      const parts = to.split('/');
      for (let i = 1; i < parts.length; i++) {
        const d = parts.slice(0, i).join('/');
        if (!state.tree.entries.some((e) => e.path === d)) state.tree.entries.push({ path: d, type: 'dir' });
      }
    }
  } else {
    // a draft of a file deleted is not committed anywhere: it goes into the bin
    const d = asStored(draft);
    if (d) toBin(draftKey(loc), d, 'deleted with its file').catch(() => {}).finally(() => forgetImages(draftKey(loc)));
    else forgetImages(draftKey(loc));
    store.set(K.recent, removeRecent(store.get(K.recent, []), loc));
    if (entry) state.tree.entries = state.tree.entries.filter((e) => e !== entry);
  }

  const commit = r ? ` in <a href="${escapeHtml(r.html_url)}" target="_blank" rel="noopener">${r.sha.slice(0, 7)}</a>` : '';
  toast(act === 'move'
    ? `Moved ${escapeHtml(path)} to ${escapeHtml(to)}${commit}.`
    : `Deleted ${escapeHtml(path)}${commit}.`, 9000);
  status('');
  draftWarning();

  if (isOpen && act === 'move') {
    // the same text, under its new name: no need to read it again
    state.loc = { ...loc, path: to };
    rememberRecent(state.loc);
    history.replaceState(null, '', formatFragment(state.loc));
    drafts.rename(draftKey(state.loc));
    saveDraftNow();
    showDoc();
    renderTabs();
    if (state.doc.isNew) status(`${to} is new: it will be created when you commit it.`, 'warn');
  } else if (isOpen) {
    // nothing to show any more: its tab goes without keeping a draft of it, and another file opens
    clearTimeout(draftTimer);
    dropDoc(active, { keep: false });
    go({ owner: repo.owner, name: repo.name, ref }, true);
  } else {
    // (open in a tab not in front: it goes; moved, its draft is under the new name)
    dropFileTab(loc);
    renderTree();
  }
}

// ---------------------------------------------------------------- new file

export function openNewDialog() {
  if (!state.repo) return;
  const dir = state.loc ? dirname(state.loc.path) : '';
  $('newPath').value = dir ? `${dir}/untitled.md` : 'untitled.md';
  $('newError').hidden = true;
  $('newDlg').showModal();
  const i = $('newPath');
  i.setSelectionRange(dir ? dir.length + 1 : 0, i.value.length - 3);
}

export function createNew() {
  const typed = joinPath('', $('newPath').value.trim());
  // any text file: as typed if it has an extension (or is a Makefile, a .gitignore…), else .md
  const r = typed === null ? { error: 'Give a path inside the repository.' } : newFilePath(typed);
  if (r.error) {
    $('newError').textContent = r.error;
    $('newError').hidden = false;
    return false;
  }
  const ref = state.tree?.ref || state.repo.defaultBranch;
  go({ owner: state.repo.owner, name: state.repo.name, ref, path: r.path });
  return true;
}
