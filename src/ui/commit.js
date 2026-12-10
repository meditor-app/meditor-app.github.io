// Committing: the commit dialog, and the commit (to the branch, a new branch and a pull
// request, or a fork's).

import { escapeHtml } from '../markdown.js';
import { GitHubError, bytesToBase64, recordCommit, encodeFile, PLAIN_FORMAT } from '../github.js';
import { formatFragment, basename } from '../links.js';
import { lineDiff } from '../diff.js';
import { shortcutText } from '../find.js';
import { proposeChange } from '../fork.js';
import { referencedPaths, formatSize } from '../images.js';
import { listDrafts, commitRows, commitMessage, baseProblem, commitList } from '../drafts.js';
import { saveButton } from '../localfile.js';
import { auth, installUrl, openSignin } from './account.js';
import { $, IS_MAC, store, drafts, state, toast, status, busy, draftWarning } from './context.js';
import { report } from './errors.js';
import { active, draftKey, src, isDirty, local, localDirty } from './document.js';
import { updateDirty } from './editor.js';
import { idbDo } from './idb.js';
import { saveDraftNow } from './keepdrafts.js';
import { hasSavePicker } from './localfiles.js';
import { mergeLatest, conflictsLeft, nextConflict } from './merge.js';
import { go, routing, notTextReason, when, showBanner, hideBanner, showDoc, recheckKept } from './navigation.js';
import { imagesOf, forgetImages, imagesToCommit } from './paste.js';
import { rememberRecent } from './recent.js';
import { rememberText, forgetTree } from './repocache.js';
import { committedElsewhere, renderTabs } from './tabs.js';
import { renderTree, renderBranches } from './tree.js';
import { setHtml } from './html.js';

// ---------------------------------------------------------------- committing

// The dialog offers every file of the branch with a draft in this browser (commitRows in
// drafts.js): the open one, checked, and the others, to check. The checked files, and the
// images pasted into them, go into one commit, each refused if it changed on GitHub since
// its draft was made. Each is written back in its own format (line endings, BOM), read from
// GitHub for the files that are not open.

export let commitSet = null; // { rows, msgEdited } while the commit dialog is open

/** The drafts of the branch of `loc` in this browser: stored, or only in this tab. */
function branchDrafts(loc) {
  const prefix = draftKey({ ...loc, path: '' });
  const stored = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k.startsWith(prefix)) stored.push([k, store.get(k)]);
    }
  } catch { /* no storage */ }
  return listDrafts(prefix, stored, drafts.memory);
}

/** A draft's pasted images that its text still links to, from IndexedDB. */
async function draftImages(row, strict = false) {
  const used = referencedPaths(row.text, row.path);
  if (!used.size) return [];
  const recs = strict
    ? await idbDo('readonly', (s) => s.index('doc').getAll(row.key)).catch((e) => {
      throw new Error(`The images pasted into ${row.path} cannot be read: ${e?.message || e}. Reload the page and commit again.`);
    })
    : await imagesOf(row.key);
  return recs.filter((r) => used.has(r.path)).map((r) => ({ path: r.path, blob: r.blob }));
}

export function openCommitDialog() {
  const loc = state.loc;
  // (open already, or a commit under way: building it again would reset what is typed in it,
  // and swap the files a running commit settles)
  if (!loc || $('commitDlg').open || committing) return;
  if (!state.user) {
    toast('Sign in to GitHub to commit.');
    openSignin();
    return;
  }
  // shown as it was last read here (#132): not committed on until GitHub has said it still is
  if (active.unverified) {
    toast(`${escapeHtml(loc.path)} is shown as it was last read here, and is still being checked with GitHub: commit again in a moment.`);
    recheckKept();
    return;
  }
  const repo = state.repo;
  // the file list of this branch tells which drafts were made on another version of a file
  const tree = state.tree?.ref === loc.ref && repo?.owner === loc.owner && repo?.name === loc.name ? state.tree : null;
  const rows = commitRows({
    key: draftKey(loc), path: loc.path, text: src().value, sha: state.doc.sha, isNew: state.doc.isNew, dirty: isDirty(),
  }, branchDrafts(loc), tree);
  if (!rows.length) {
    toast('Nothing to commit: the file is as it is on GitHub.');
    return;
  }
  if (conflictsLeft()) {
    toast(escapeHtml(conflictsLeft()), 8000);
    nextConflict();
    return;
  }
  commitSet = { rows, msgEdited: false };
  const set = commitSet;
  for (const row of rows) {
    row.images = row.open ? imagesToCommit() : [];
    if (!row.open && !row.blocked) {
      draftImages(row).then((imgs) => {
        row.images = imgs;
        if (commitSet === set) { renderCommitFiles(); updateCommitHead(); }
      });
    }
  }
  $('commitBranch').textContent = loc.ref;
  $('commitBody').value = '';
  $('commitError').hidden = true;
  $('diff').hidden = true;
  $('commitProgress').hidden = true;
  const login = state.user.login.toLowerCase().replace(/[^a-z0-9-]/g, '');
  const topic = `${basename(rows[0].path).replace(/\.[^.]+$/, '').toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${Date.now().toString(36).slice(-4)}`;
  $('prBranch').value = `${login}/${topic}`;
  // in the user's own fork the branch needs no name of theirs in front
  $('forkBranch').value = topic;
  const radio = (v) => document.querySelector(`input[name="target"][value="${v}"]`);
  const fork = canFork();
  radio('direct').closest('label').hidden = !repo.canPush;
  radio('pr').closest('label').hidden = !repo.canPush;
  $('forkChoice').hidden = !fork;
  radio(fork ? 'fork' : 'direct').checked = true;
  $('forkUser').textContent = state.user.login;
  $('forkBase').textContent = `${repo.full} @ ${loc.ref}`;
  $('commitGo').textContent = fork ? 'fork and propose' : 'commit';
  $('commitNote').textContent = repo.canPush ? ''
    : !fork ? 'You cannot push to this repository. Download the file, or fork the repository on GitHub and open the fork here.'
      : `You cannot push to ${repo.full}. meditor forks it to your account (or uses the fork you have), commits the files to a new branch there and opens a pull request; you can then keep editing on that branch.`
        + (auth.kind === 'app' ? ' Signed in with GitHub, meditor needs to be installed on the fork as well; if it is not, it will say how.' : '');
  renderCommitFiles();
  updateCommitHead();
  $('commitDlg').showModal();
  $('commitMsg').select();
}

const commitAllowed = () => !!commitSet?.rows.some((r) => r.checked) && (!!state.repo?.canPush || canFork());

/** The title, images, message and button of the commit dialog, for the files checked. */
function updateCommitHead() {
  const on = commitSet.rows.filter((r) => r.checked);
  const imgs = on.flatMap((r) => r.images);
  const nImgs = imgs.length ? `${imgs.length === 1 ? 'an image' : `${imgs.length} images`}` : '';
  $('commitPath').textContent = on.length === 1 ? on[0].path : '';
  $('commitWith').textContent = on.length === 1 ? (nImgs ? ` and ${nImgs}` : '')
    : on.length ? `${on.length} files${nImgs ? ` and ${nImgs}` : ''}` : 'files: choose them below';
  $('commitImages').hidden = !imgs.length;
  $('commitImages').replaceChildren(...imgs.map((i) => {
    const li = document.createElement('li');
    setHtml(li, `<span class="mono">＋ ${escapeHtml(i.path)}</span> <span class="help">${formatSize(i.blob.size)}</span>`);
    return li;
  }));
  if (!commitSet.msgEdited) $('commitMsg').value = commitMessage(on.length ? on : commitSet.rows.slice(0, 1));
  $('commitGo').disabled = !commitAllowed();
}

/** The list of files in the commit dialog: shown when there is more than the open one to choose from. */
function renderCommitFiles() {
  const { rows } = commitSet;
  const shown = rows.length > 1 || !rows[0].open;
  $('commitFilesBox').hidden = !shown;
  // with the list, each file shows its own changes
  $('showDiff').hidden = shown;
  if (!shown) return;
  const open = new Set([...$('commitFiles').querySelectorAll('pre.diff:not([hidden])')].map((p) => p.dataset.key));
  $('commitFiles').replaceChildren(...rows.map((row, i) => {
    const li = document.createElement('li');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.id = `commitFile${i}`;
    box.checked = row.checked;
    box.disabled = !!row.blocked;
    box.addEventListener('change', () => {
      row.checked = box.checked;
      $('commitError').hidden = true;
      updateCommitHead();
    });
    const label = document.createElement('label');
    label.htmlFor = box.id;
    const name = document.createElement('span');
    name.className = 'mono';
    name.textContent = row.path;
    label.append(box, name);
    const note = document.createElement('span');
    note.id = `commitFileNote${i}`;
    note.className = row.blocked ? 'note bad' : 'note';
    const imgs = row.images.length ? (row.images.length === 1 ? 'an image' : `${row.images.length} images`) : '';
    note.textContent = row.blocked ? `Not committed here: ${row.blocked}.`
      : [row.open ? 'open in the editor' : `draft from ${when(row.at)}`, row.isNew ? 'a new file' : '', imgs && `with ${imgs}`].filter(Boolean).join(' · ');
    box.setAttribute('aria-describedby', note.id);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'tiny';
    li.append(label, btn, note);
    if (row.blocked) {
      btn.textContent = 'open';
      btn.setAttribute('aria-label', `open ${row.path}`);
      btn.addEventListener('click', () => openFromCommit(row.path));
    } else {
      const pre = document.createElement('pre');
      pre.className = 'diff';
      pre.id = `commitDiff${i}`;
      pre.dataset.key = row.key;
      pre.hidden = true;
      pre.tabIndex = 0;
      pre.setAttribute('aria-label', `changes to ${row.path}`);
      btn.textContent = 'changes';
      btn.setAttribute('aria-label', `changes to ${row.path}`);
      btn.setAttribute('aria-controls', pre.id);
      btn.setAttribute('aria-expanded', 'false');
      btn.addEventListener('click', () => toggleRowDiff(row, pre, btn));
      li.append(pre);
      if (open.has(row.key)) toggleRowDiff(row, pre, btn);
    }
    return li;
  }));
}

/** Closes the commit dialog and opens `path` of the same branch (to deal with its draft there). */
function openFromCommit(path) {
  $('commitDlg').close();
  go({ ...state.loc, path });
}

/** The changes of one file of the commit dialog, against the file as it is on GitHub. */
async function toggleRowDiff(row, pre, btn) {
  if (!pre.hidden) {
    pre.hidden = true;
    btn.setAttribute('aria-expanded', 'false');
    return;
  }
  pre.hidden = false;
  btn.setAttribute('aria-expanded', 'true');
  if (row.open) {
    setHtml(pre, diffHtml(state.doc.base, src().value, row.images, row.path));
    return;
  }
  pre.textContent = 'reading the file on GitHub…';
  const loc = state.loc;
  try {
    row.file ??= row.isNew ? Promise.resolve(null) : state.gh.getFile(loc.owner, loc.name, row.path, loc.ref);
    const f = await row.file;
    const p = baseProblem(row, f);
    if (p) pre.textContent = p.message;
    else setHtml(pre, diffHtml(f ? f.text : '', row.text, row.images, row.path));
  } catch (e) {
    row.file = null;
    pre.textContent = report(e, 'reading the file for the diff').message;
  }
}

/** A diff for the dialog, with the images that go with the file first. */
export function diffHtml(base, text, imgs, path) {
  const head = imgs.map((i) => `<span class="file">new image ${escapeHtml(i.path)} (${formatSize(i.blob.size)})</span>`);
  if (head.length) head.push(`<span class="file">${escapeHtml(path)}</span>`);
  return head.join('') + lineDiff(base, text).map(({ op, line }) => {
    if (op === '…') return '<span class="gap">⋯</span>';
    const cls = op === '+' ? 'add' : op === '-' ? 'del' : '';
    return cls ? `<span class="${cls}">${op} ${escapeHtml(line)}</span>` : `  ${escapeHtml(line)}\n`;
  }).join('');
}

export function showDiff() {
  const pre = $('diff');
  if (!pre.hidden) { pre.hidden = true; return; }
  setHtml(pre, diffHtml(state.doc.base, src().value, imagesToCommit(), state.loc.path));
  pre.hidden = false;
}

/**
 * The checked files of the commit dialog as they go into the commit ({row, path, text,
 * format, sha}), the open one first. The others are read from GitHub at `loc.ref`, for their
 * format and to refuse one that changed since its draft was made before anything (a branch,
 * a fork) is made; so is a file that was not UTF-8.
 */
async function filesToCommit(chosen) {
  const loc = state.loc;
  const files = [];
  for (const row of chosen) {
    if (row.open) {
      // (as the editor has it now: "load the latest version" may have changed its base)
      files.push({ row, path: row.path, text: src().value, format: state.doc.format, sha: state.doc.isNew ? null : state.doc.sha });
      continue;
    }
    const f = await busy(`reading ${row.path}`, () => state.gh.getFile(loc.owner, loc.name, row.path, loc.ref));
    const p = baseProblem(row, f);
    if (p) throw new GitHubError(409, p.message, { path: row.path, conflict: p.conflict });
    files.push({ row, path: row.path, text: row.text, format: row.isNew ? PLAIN_FORMAT : f.format, sha: row.sha });
  }
  for (const f of files) encodeFile(f.text, f.format, f.path);
  // (a merge's conflicts, in the open file or in a draft merged and left)
  for (const f of files) {
    const why = conflictsLeft(f.text);
    if (why) throw new Error(f.row.open ? why : `${f.path}: ${why}`);
  }
  return files;
}

/**
 * After a commit: the drafts that went in go (each unless another tab wrote a newer one),
 * with their images. The open document, if it went in, now has what was committed as its
 * base; returns its images that went in (path -> pending entry), or null.
 */
function settleCommitted(files, blobs, openImgs, elsewhere = false) {
  for (const f of files) {
    drafts.committed(f.row.key, f.text, blobs[f.path], f.row.at);
    forgetImages(f.row.key);
    // (a file open in a tab not in front: what went in is its base now; or, committed to
    // another branch, it is as on GitHub again, and its tab goes)
    if (!f.row.open) committedElsewhere(f.row.key, f.text, blobs[f.path], f.format, elsewhere);
  }
  renderTabs();
  const open = files.find((f) => f.row.open);
  if (!open) return null;
  const committed = new Map(openImgs.map((i) => [i.path, i]));
  for (const [path, p] of state.pending) if (!committed.has(path)) URL.revokeObjectURL(p.url);
  state.pending = new Map();
  state.doc = { base: open.text, sha: blobs[open.path], isNew: false, format: open.format };
  return committed;
}

// A commit under way: the dialog stays until it is done (#115). Closed, the editor would
// take new text, and the commit, once done, would settle what is open by then (the draft
// deleted, another document's base replaced).
let committing = false;

/** The commit dialog closes (Escape, its cancel button) only when no commit is under way. */
export function wireCommitDialog() {
  const dlg = $('commitDlg');
  dlg.addEventListener('cancel', (e) => { if (committing) e.preventDefault(); });
  // (Chrome lets a second Escape close a dialog whatever its cancel event says; not its keydown's default)
  dlg.addEventListener('keydown', (e) => { if (committing && e.key === 'Escape') e.preventDefault(); });
}

function lockCommit(on) {
  committing = on;
  for (const b of $('commitDlg').querySelectorAll('[data-close]')) b.disabled = on;
}

export async function doCommit() {
  if (committing) return;
  lockCommit(true);
  try {
    await commitNow();
  } finally {
    lockCommit(false);
  }
}

async function commitNow() {
  const loc = state.loc;
  const title = $('commitMsg').value.trim();
  const body = $('commitBody').value.trim();
  const message = body ? `${title}\n\n${body}` : title;
  const target = document.querySelector('input[name="target"]:checked').value;
  const pr = target === 'pr';
  const err = $('commitError');
  err.hidden = true;
  $('commitGo').disabled = true;
  const chosen = commitSet.rows.filter((r) => r.checked);
  const openIn = chosen.some((r) => r.open);
  try {
    if (!chosen.length) throw new Error('Choose the files to commit.');
    if (openIn && active.unverified) throw new Error(`${loc.path} has not been checked with GitHub yet: close this and commit again in a moment.`);
    const files = await filesToCommit(chosen);
    // the images pasted into them, in the same commit
    const openImgs = openIn ? imagesToCommit() : [];
    const imgs = [...openImgs];
    for (const row of chosen) if (!row.open) imgs.push(...await draftImages(row, true));
    const images = [];
    for (const i of imgs) images.push({ path: i.path, blobBase64: bytesToBase64(new Uint8Array(await i.blob.arrayBuffer())) });
    const changes = commitList(files, images); // (refuses two images at one path)
    if (target === 'fork') {
      await propose({ files, images, openImgs, title, body, message });
      return;
    }
    let branch = loc.ref;
    let made = null;
    if (pr) {
      branch = $('prBranch').value.trim();
      if (!branch) throw new Error('Name the new branch.');
      made = `${loc.owner}/${loc.name}@${loc.ref}:${branch}`;
      const resume = prBranchMade === made;
      await busy(`creating branch ${branch}`, () => state.gh.createBranch(loc.owner, loc.name, branch, loc.ref, { resume }));
      prBranchMade = made;
    }
    let r;
    if (files.length > 1 || images.length) {
      // the files and their images in one commit; each file must still be as its draft
      // was made on (or still not exist), as putFile checks with `sha`
      const c = await busy('committing', () => state.gh.commitChanges(loc.owner, loc.name, branch, { message, changes }));
      r = { commit: { sha: c.sha, html_url: c.html_url }, blobs: c.blobs };
    } else {
      const [f] = files;
      const p = await busy('committing', () => state.gh.putFile(loc.owner, loc.name, f.path, { text: f.text, message, branch, sha: f.sha, format: f.format }));
      r = { commit: p.commit, blobs: { [f.path]: p.sha } };
    }
    if (made) prBranchMade = null;
    // kept for the next start: what went in, at its blobs; the branch's file list is another now
    forgetTree({ ...loc, ref: branch });
    for (const f of files) rememberText(state.repo, { sha: r.blobs[f.path], text: f.text, format: f.format });
    const committed = settleCommitted(files, r.blobs, openImgs, branch !== loc.ref);
    $('commitDlg').close();
    if (openIn) hideBanner();
    const others = files.length - (openIn ? 1 : 0);
    let note = `Committed <a href="${escapeHtml(r.commit.html_url)}" target="_blank" rel="noopener">${r.commit.sha.slice(0, 7)}</a>`
      + `${files.length > 1 ? ` (${files.length} files)` : !openIn ? ` (${escapeHtml(files[0].path)})` : ''} to ${escapeHtml(branch)}.`;
    if (pr) {
      try {
        const p = await busy('opening the pull request', () => state.gh.createPull(loc.owner, loc.name, { head: branch, base: loc.ref, title, body }));
        note += ` Opened <a href="${escapeHtml(p.html_url)}" target="_blank" rel="noopener">pull request #${p.number}</a>.`;
      } catch {
        const cmp = `https://github.com/${loc.owner}/${loc.name}/compare/${encodeURIComponent(loc.ref)}...${encodeURIComponent(branch)}?expand=1`;
        note += ` <a href="${escapeHtml(cmp)}" target="_blank" rel="noopener">Open the pull request on GitHub</a>.`;
      }
      state.branches.push({ name: branch, sha: r.commit.sha });
      // (the dialog is closed while the pull request is opened: not if another document is open by then)
      if (openIn && state.loc === loc) {
        // further commits go to the pull request's branch (the open document's: one left
        // out stays a draft on the branch it was opened on, and the editor with it)
        const next = { ...loc, ref: branch };
        state.loc = next;
        drafts.rename(draftKey(next));
        rememberRecent(next);
        history.pushState(null, '', formatFragment(next));
        state.tree = { ...(await state.gh.tree(loc.owner, loc.name, branch)), ref: branch };
      } else if (others) {
        note += ` You stay on ${escapeHtml(loc.ref)}; the drafts that went in are cleared.`;
      }
      renderBranches();
    } else if (state.tree?.ref === branch) {
      // the file list's shas are those a rename or delete checks against
      recordCommit(state.tree.entries, r.blobs);
    }
    // the images are in the repository now; a private one's are shown from what we have
    for (const [path, i] of committed || []) {
      const key = `${state.loc.owner}/${state.loc.name}@${state.loc.ref}:${path}`;
      if (state.repo?.private && !state.images.has(key)) state.images.set(key, i.url);
      else URL.revokeObjectURL(i.url);
    }
    status('');
    draftWarning();
    toast(note, 9000);
    showDoc();
  } catch (e) {
    report(e, 'committing');
    $('commitProgress').hidden = true;
    err.textContent = e.message;
    err.hidden = false;
    // something to do on github.com first (install meditor, fork by hand, …), then retry
    for (const { url, label } of e.actions || []) {
      const a = document.createElement('a');
      a.href = url;
      a.target = '_blank';
      a.rel = 'noopener';
      a.textContent = `${label} ↗`;
      err.append(' ', a);
    }
    // a file is not the version it was opened at, or its draft made on (not a protected
    // branch, nor a moved one): the open one can take the latest version here, another is
    // opened, where its draft is offered against what changed
    const conflict = e.status === 409 && e.body?.conflict ? (e.body.path || (chosen.length === 1 ? chosen[0].path : loc.path)) : null;
    const other = conflict && chosen.find((r) => !r.open && r.path === conflict);
    if (conflict && openIn && conflict === loc.path) {
      err.append(' Merge your changes into GitHub’s version, or load that version and keep your text as it is (committing it would undo the changes made on GitHub):');
      for (const [label, fn, cls] of [['merge with GitHub’s version', () => mergeLatest().catch((x) => report(x, 'merging with GitHub’s version', { notice: true })), 'primary'], ['load the latest version', reloadKeepingText]]) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = label;
        if (cls) btn.className = cls;
        btn.addEventListener('click', fn);
        err.append(' ', btn);
      }
    } else if (other) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = `open ${other.path}`;
      btn.addEventListener('click', () => openFromCommit(other.path));
      err.append(' ', btn);
    }
    if (e.body?.protected && target === 'direct' && state.repo?.canPush) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = 'commit to a new branch instead';
      btn.addEventListener('click', () => {
        document.querySelector('input[name="target"][value="pr"]').checked = true;
        $('prBranch').focus();
      });
      err.append(' ', btn);
    }
  } finally {
    $('commitGo').disabled = !commitAllowed();
  }
}

// The branch a "fork and propose" created in the fork before failing later on (say, the
// file had changed upstream): trying again with the same name takes that branch over.
let forkBranchMade = null;
// The same for "commit to a new branch": the branch it created before the commit failed.
let prBranchMade = null;

/**
 * Forks the open repository (or finds the user's fork), commits `files` (filesToCommit's,
 * with `images`, as commitList takes them) there, and opens a pull request. Afterwards the
 * editor is on the fork's new branch, as after "commit to a new branch" it is on that
 * branch: further commits go to it, and so to the pull request. (If the open document was
 * left out, the editor stays where it is.)
 */
async function propose({ files, images, openImgs, title, body, message }) {
  const loc = state.loc;
  const branch = $('forkBranch').value.trim();
  if (!branch) throw new Error('Name the new branch.');
  const key = `${loc.owner}/${loc.name}@${loc.ref}:${branch}`;
  const shown = $('commitProgress');
  const [main, ...rest] = files;
  const r = await busy('proposing the change', () => proposeChange(state.gh, {
    upstream: { ...loc, path: main.path }, login: state.user.login, branch, text: main.text, message, sha: main.sha, title, body,
    installUrl: installUrl(), resume: forkBranchMade === key, images, format: main.format,
    files: rest.map((f) => ({ path: f.path, text: f.text, format: f.format, sha: f.sha })),
  }, {
    progress: (t) => { shown.textContent = `${t}…`; shown.hidden = false; },
    created: () => { forkBranchMade = key; },
  }));
  forkBranchMade = null;
  const committed = settleCommitted(files, r.blobs, openImgs, true);
  $('commitDlg').close();
  const link = (url, label) => `<a href="${escapeHtml(url)}" target="_blank" rel="noopener">${escapeHtml(label)}</a>`;
  let note = `Committed ${link(r.commit.html_url, r.commit.sha.slice(0, 7))}${files.length > 1 ? ` (${files.length} files)` : ''} to ${escapeHtml(branch)} in your fork ${escapeHtml(r.fork.full)}.`;
  note += r.pull ? ` Opened ${link(r.pull.html_url, `pull request #${r.pull.number}`)} in ${escapeHtml(loc.owner)}/${escapeHtml(loc.name)}.`
    : ` ${link(r.compare, 'Open the pull request on GitHub')}.`;
  if (!committed) {
    // the open document stays a draft here, and the editor with it
    status('');
    draftWarning();
    renderTree();
    toast(note, 12000);
    return;
  }
  hideBanner();
  // the images are in the fork now: shown from what we have if it is private, else from it
  for (const [path, i] of committed) {
    const k = `${r.fork.owner}/${r.fork.name}@${branch}:${path}`;
    if (r.fork.private && !state.images.has(k)) state.images.set(k, i.url);
    else URL.revokeObjectURL(i.url);
  }
  // Go on in the fork, on the new branch: its file list, its branches, and commits that go
  // to the pull request. The text is kept (state.loc is set first, so applyLocation does not read it again).
  const next = { owner: r.fork.owner, name: r.fork.name, ref: branch, path: loc.path };
  state.loc = next;
  drafts.rename(draftKey(next));
  rememberRecent(next);
  go(next);
  await routing;
  status('');
  draftWarning();
  showDoc();
  toast(note, 12000);
  const pull = r.pull;
  showBanner(`This is your fork ${r.fork.full}, on the branch ${branch}${pull ? ` of pull request #${pull.number}` : ''}: what you commit here goes to ${pull ? 'the pull request' : 'that branch'}.`,
    [[pull ? `pull request #${pull.number} ↗` : 'open the pull request ↗', () => window.open(pull ? pull.html_url : r.compare, '_blank', 'noopener')]]);
}

/**
 * The file changed on GitHub: its latest version becomes the base the text is committed
 * on (and the draft's). Returns it, or null when it could not be read as text.
 */
export async function rebaseOnLatest() {
  const loc = state.loc;
  const f = await busy('loading the latest version', () => state.gh.getFile(loc.owner, loc.name, loc.path, loc.ref));
  if (!f || f.text === null || state.loc !== loc) {
    // (it may have become binary, or too large, on GitHub since)
    if (f?.text === null) status(notTextReason(loc.path, f.size, f.tooLarge ? 'large' : f.notUtf8 ? 'encoding' : 'binary'), 'bad');
    return null;
  }
  state.doc = { base: f.text, sha: f.sha, isNew: false, format: f.format };
  if (state.tree?.ref === loc.ref) recordCommit(state.tree.entries, { [loc.path]: f.sha });
  drafts.rebase(f.text, f.sha);
  return f;
}

/** The file changed on GitHub: take its new version as the base, keep the text being edited. */
async function reloadKeepingText() {
  if (!(await rebaseOnLatest())) return;
  saveDraftNow();
  updateDirty();
  $('commitError').hidden = true;
  $('diff').hidden = true;
  showDiff();
  $('commitNote').textContent = 'The diff now compares your text with the latest version on GitHub; committing replaces it with yours.';
}

export function updateCommitButton() {
  const b = $('commit');
  const loc = state.loc;
  b.disabled = false;
  // the scratchpad: the button does what Ctrl+S does there (saves its local file back, saves
  // it as a file, or downloads it: see "local files"), not greyed out (#130)
  if (!loc) {
    const save = saveButton(local, localDirty(), hasSavePicker());
    b.textContent = save.label;
    b.title = shortcutText(save.title, IS_MAC);
    return;
  }
  b.textContent = 'commit…';
  b.title = shortcutText(!state.user ? 'sign in to commit'
    : canFork() ? 'you cannot push here: propose this change through a fork (Ctrl+S)'
      : 'commit this file to GitHub (Ctrl+S)', IS_MAC);
}

/** The user cannot push to the open repository, but can fork it and propose the change. */
export const canFork = () => !!state.user && !!state.repo && !state.repo.canPush
  && state.user.login.toLowerCase() !== state.repo.owner.toLowerCase();
