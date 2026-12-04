// Merging the text being edited with the file's latest version on GitHub.

import { merge3, findConflicts, theirsLabel } from '../diff.js';
import { showDiff, rebaseOnLatest } from './commit.js';
import { $, drafts, state, status, busy, draftWarning } from './context.js';
import { active, draftKey, src } from './document.js';
import { keepVersion } from './drafthistory.js';
import { setText, updateDirty } from './editor.js';
import { saveDraftNow } from './keepdrafts.js';
import { showBanner } from './navigation.js';
import { measureLines } from './scrollsync.js';

// ---------------------------------------------------------------- merging
//
// The file changed on GitHub while the user edited it (a commit was refused, or a draft was
// made on an older version): their changes and GitHub's are merged (merge3 in diff.js), on
// top of the latest version, which becomes the base. What both changed differently is left
// as conflicts between markers in the text; the banner counts them and steps through them,
// and committing waits until none is left.

/** The commit dialog was refused: merge the text with the file's latest version. */
export async function mergeLatest() {
  const base = state.doc.base; // what the text was made on
  const mine = src().value;
  const f = await rebaseOnLatest();
  if (!f) return;
  keepVersion(draftKey(state.loc), mine, 'before it was merged with GitHub’s version');
  const r = applyMerge(base, mine, f.text, f.sha);
  saveDraftNow();
  $('commitError').hidden = true;
  if (r.conflicts.length) {
    $('commitDlg').close();
    return;
  }
  updateDirty();
  $('diff').hidden = true;
  showDiff();
  $('commitNote').textContent = `Your changes are merged into the latest version on GitHub (${f.sha.slice(0, 7)}): the diff shows what committing changes in it.`;
}

/** The draft `draft` was made before the file changed on GitHub: merge it with what is there now. */
export async function mergeDraft(draft) {
  const loc = state.loc;
  const theirs = { text: state.doc.base, sha: state.doc.sha };
  let base = ''; // (a draft of a new file, which someone else has created since)
  if (draft.sha) {
    let blob;
    try {
      blob = await busy('loading the version your changes were made to', () => state.gh.getBlob(loc.owner, loc.name, draft.sha));
    } catch {
      return; // (busy said why)
    }
    if (state.loc !== loc) return;
    if (!blob) {
      status('The version your changes were made to is not text that meditor can read, so they cannot be merged.', 'bad');
      return;
    }
    base = blob.text;
  }
  drafts.resolve();
  keepVersion(draftKey(loc), draft.text, 'before it was merged with GitHub’s version');
  applyMerge(base, draft.text, theirs.text, theirs.sha);
  saveDraftNow();
  draftWarning();
}

/** Puts the merge of `mine` and `theirs` (GitHub's, as `sha`) in the editor, undoably; returns merge3's result. */
function applyMerge(base, mine, theirs, sha) {
  const r = merge3(base, mine, theirs, { theirsSha: sha });
  setText(r.text, true);
  showMergeBanner(sha);
  if (r.conflicts.length) nextConflict();
  return r;
}

/** Says how many conflicts are left (the banner is kept up to date as the text changes). */
export function showMergeBanner(sha = active.merging) {
  const n = findConflicts(src().value).length;
  if (active.merging === sha && $('banner').dataset.left === String(n)) return;
  const label = theirsLabel(sha);
  if (n) {
    showBanner(`Merged your changes with GitHub’s version ${sha ? sha.slice(0, 7) : ''}. ${n === 1 ? '1 conflict is' : `${n} conflicts are`} left, `
      + `between “<<<<<<< mine” and “>>>>>>> ${label}”: keep what should stay and delete the marker lines. Until then meditor does not commit.`,
    [['next conflict', nextConflict, 'primary']]);
  } else {
    showBanner('Merged your changes with GitHub’s version, with no conflict left. Check the result, then commit it.');
  }
  $('banner').dataset.left = String(n);
  active.merging = sha;
}

/** Why the text cannot be committed: the merge conflicts in it ('' if none). */
export function conflictsLeft(text = src().value) {
  const n = findConflicts(text).length;
  if (!n) return '';
  return `${n === 1 ? 'A merge conflict is' : `${n} merge conflicts are`} still marked in the text (between “<<<<<<< mine” and “>>>>>>> GitHub …” lines). Resolve ${n === 1 ? 'it' : 'them'} and delete the markers before committing.`;
}

/** Selects the next conflict after the caret (from the top again after the last one). */
export function nextConflict() {
  const ta = src();
  const all = findConflicts(ta.value);
  if (!all.length) return;
  const c = all.find((x) => x.start >= ta.selectionEnd) || all[0];
  ta.focus();
  ta.setSelectionRange(c.start, c.end);
  const tops = measureLines();
  const line = ta.value.slice(0, c.start).split('\n').length - 1;
  const view = ta.clientHeight;
  if (tops[line] < ta.scrollTop + 4 || tops[line] > ta.scrollTop + view - 40) ta.scrollTop = Math.max(0, tops[line] - view / 3);
}
