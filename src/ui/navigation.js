// Navigation: the address names what is open; going there opens it (a repository's file, the
// scratchpad, a file on this computer in a tab, a text shared with a link), shows it, and says
// what there is to say of it in the banner.

import { escapeHtml } from '../markdown.js';
import { GitHub, PLAIN_FORMAT } from '../github.js';
import { parseFragment, formatFragment, githubUrl, basename } from '../links.js';
import { shortcutText } from '../find.js';
import { notTextKind, MAX_TEXT_BYTES } from '../filetypes.js';
import { formatSize } from '../images.js';
import { newFileText } from '../drafts.js';
import { loadLocation, latest, sameRepo, NotTextError, restoredTabFailed, restoredTabMissing, recheck } from '../nav.js';
import { signInReturn } from '../auth.js';
import { SCRATCH, locKey, localKey } from '../tabs.js';
import { parseTextFragment } from '../sharetext.js';
import { localTitle } from '../localfile.js';
import { auth } from './account.js';
import { checkOtherDevices } from './backups.js';
import { updateCommitButton } from './commit.js';
import { $, IS_MAC, K, store, drafts, state, toast, status, busy, draftWarning, phone } from './context.js';
import { report } from './errors.js';
import { active, tabs, newDoc, WELCOME, isMdDoc, hasPreview, isTexDoc, draftKey, src, local } from './document.js';
import { toBin, draftsToLose, restoreBinned, openHistory } from './drafthistory.js';
import { setText, updateDirty, updateStats } from './editor.js';
import { drawSource } from './highlighting.js';
import { saveDraftNow } from './keepdrafts.js';
import { syncLocal, loadLocalTab } from './localfiles.js';

import { mergeDraft } from './merge.js';
import { forgetImages, clearPending, loadPending } from './paste.js';
import { renderPreview } from './preview.js';
import { toAnchor } from './previewevents.js';
import { goToLine } from './quickswitch.js';
import { showShare } from './share.js';
import { openShared } from './sharedtext.js';
import { activateDoc, dropDoc } from './tabs.js';
import { rememberRecent } from './recent.js';
import { lookup, remember, forgetTree } from './repocache.js';
import { renderTree, renderBranches } from './tree.js';
import { applyView } from './view.js';

// ---------------------------------------------------------------- navigation

export function go(loc, replace = false) {
  const frag = !loc ? '' : loc.local ? `#local=${loc.local}` : formatFragment(loc);
  const url = frag || location.pathname + location.search;
  if (replace) history.replaceState(null, '', url);
  else if (frag !== location.hash) history.pushState(null, '', url);
  route();
}

/**
 * Another branch of the repository open (the branch selector): its file there, else (not on
 * that branch, and no draft of it here) the branch's README, not a new file (#129).
 */
export function switchBranch(ref) {
  const loc = { owner: state.repo.owner, name: state.repo.name, ref, path: state.loc?.path };
  go(loc);
  switched = loc.path && !store.get(draftKey(loc)) ? { loc, n: routes } : null;
}
let switched = null; // the location switchBranch went to, and the navigation that goes there

let routes = 0; // navigations started
let queued = 0; // and not done
/** Whether a navigation is under way (or waits for one to finish). */
export const navigating = () => queued > 0;

export let routing = Promise.resolve();
export function route() {
  // one navigation at a time, in order
  const n = ++routes;
  queued++;
  routing = routing.then(async () => {
    let want = parseFragment(location.hash);
    const s = switched?.n === n ? switched.loc : null;
    if (want && s && sameRepo(want, s) && want.ref === s.ref && want.path === s.path) want = { ...want, elseDefault: true };
    // a text shared with a link (#text=…): a tab of its own
    const shared = !want && parseTextFragment(location.hash);
    if (shared) {
      await openShared(shared);
      return;
    }
    await applyLocation(want);
    if (want?.line) toLine(want);
    else if (want?.anchor) toHeading(want);
  }).catch((e) => report(e, 'opening the address', { notice: true })).finally(() => { queued--; });
  return routing;
}

/**
 * A link's line (#…&line=12), once its file is open: the caret goes there (and the panels
 * scroll to it), and the address names the file alone, as for any file open.
 */
function toLine(want) {
  const loc = state.loc;
  if (!loc || !sameRepo(loc, want) || loc.path !== want.path || (want.ref && want.ref !== loc.ref)) return;
  history.replaceState(null, '', formatFragment(loc));
  goToLine(want.line - 1, { focus: !phone.matches });
  // and the rendered page, once it shows the text (unless the caret has moved on meanwhile)
  const at = src().selectionStart;
  renderPreview().then(() => {
    if (state.loc === loc && src().selectionStart === at) goToLine(want.line - 1, { focus: false });
  });
}

/**
 * A link's anchor (#…&anchor=install, from a link to docs/setup.md#install), once its file is
 * open: the rendered page scrolls to it, and the address names the file alone.
 */
function toHeading(want) {
  const loc = state.loc;
  if (!loc || !sameRepo(loc, want) || loc.path !== want.path || (want.ref && want.ref !== loc.ref)) return;
  history.replaceState(null, '', formatFragment(loc));
  renderPreview().then(() => {
    if (state.loc === loc) toAnchor(want.anchor);
  });
}

// a branch list asked for one repository must not land in another (#31)
const branchRequests = latest();

async function applyLocation(want) {
  if (!want) {
    // a file on this computer open in a tab of its own (#local=id), or the scratchpad
    const id = /^#local=([\w-]+)$/.exec(location.hash)?.[1];
    const t = id && tabs.find(localKey(id));
    if (t) {
      if (t.loaded) activateDoc(t);
      else await loadLocalTab(t);
      return;
    }
    if (id) history.replaceState(null, '', location.pathname + location.search);
    focusScratch();
    state.repo = null;
    state.tree = null;
    renderTree();
    return;
  }
  // a file open in a tab already: shown as it was left, with its file list (that of the tab
  // in front if it is of the same branch: the newer)
  const open = want.ref && want.path ? tabs.find(locKey(want)) : null;
  if (open?.loaded) {
    if (open !== active && sameRepo(state.repo, want) && state.tree?.ref === want.ref) {
      open.repo = state.repo;
      open.tree = state.tree;
      open.branches = state.branches;
    }
    if (open.repo && sameRepo(open.repo, want) && open.tree?.ref === want.ref && !open.unverified) {
      if (open !== active) activateDoc(open);
      else renderTree();
      renderBranches();
      return;
    }
  }
  // a file read before shows at once, as it was then (#132), and is checked with GitHub below
  // (at boot, showKeptAtBoot may have shown it, named as GitHub names the repository)
  const sameFile = (l) => !!l && sameRepo(l, want) && l.ref === want.ref && l.path === want.path;
  let shown = open?.loaded ? open.unverified : sameFile(active.unverified?.loc) ? active.unverified : null;
  if (!shown && !open?.loaded && want.ref && want.path) {
    const c = await lookup(want);
    if (c && (!open || tabs.items.includes(open)) && !tabs.find(locKey(c.loc))?.loaded) shown = showKept(c);
  }
  if (shown && open?.loaded && open !== active) activateDoc(open);
  let r;
  const prev = { repo: state.repo, tree: state.tree };
  try {
    const notText = (loc) => state.notText.get(notTextKey(loc));
    const isOpen = (loc) => !!tabs.find(locKey(loc))?.loaded;
    // (shown already: checked quietly, its repository and file list read again only if they changed)
    r = shown
      ? await loadLocation(state.gh, { repo: null, tree: null, loc: null, notText, isOpen: () => false, known: shown.known }, want)
      : await loadLocation(state.gh, { repo: state.repo, tree: state.tree, loc: state.loc, notText, isOpen }, want, busy);
  } catch (e) {
    if (shown && !(e instanceof NotTextError)) {
      keptUnchecked(shown, want, e);
      return;
    }
    // (shown as kept, and no longer text: it goes, as below)
    const kd = shown && keptDoc(shown);
    if (kd) dropDoc(kd);
    // a file that is not text (or too large) opens on GitHub instead: say so, with a link
    if (!(e instanceof NotTextError)) report(e, `opening ${want.path || 'a repository'}`);
    if (e instanceof NotTextError) {
      state.notText.set(notTextKey(e.loc), e.notText);
      toast(`${escapeHtml(notTextReason(e.loc.path, e.size, e.notText))} <a href="${escapeHtml(githubUrl(e.loc, e.loc.path))}" target="_blank" rel="noopener">Open it on GitHub ↗</a>`, 10000, { error: true });
      renderTree();
    }
    // a tab restored from an earlier visit whose file is gone: closed, with a word. One of a
    // repository GitHub does not show (private, and not signed in, say) is kept.
    const fate = open && !open.loaded ? restoredTabFailed(e) : null;
    const gone = fate === 'close';
    if (gone) closeGone(open, want);
    else if (fate === 'hidden') {
      const kind = state.gh.auth?.kind;
      const how = !kind ? 'If it is private, sign in to open it.'
        : kind === 'app' ? 'If it is private, meditor may need to be installed on it.'
          : 'If it is private, the token may not reach it.';
      toast(`${escapeHtml(want.path)} could not be opened: GitHub does not show ${escapeHtml(`${want.owner}/${want.name}`)} (it may also have been renamed or deleted). ${how} Its tab is kept.`, 10000, { error: true });
    }
    // nothing has changed (busy said why)
    addressBack(gone);
    return;
  }
  // kept for the next start: the file list if it was read anew, and the text
  const same = shown && r.tree.etag && r.tree.etag === shown.known.tree.etag;
  remember({ ...r, tree: r.tree !== prev.tree && !same ? r.tree : null });
  if (shown) {
    settleKept(shown, want, r);
    return;
  }
  // a tab closed while its file was read: not opened again
  if (open && !tabs.items.includes(open)) {
    addressBack(true);
    return;
  }
  // one restored whose file is gone (GitHub's 404 reads as a new file), and no draft of it here
  if (open && !open.loaded && restoredTabMissing(r, want, !!store.get(draftKey(r.loc)))) {
    closeGone(open, want);
    addressBack(true);
    return;
  }
  const { repo, tree, loc } = r;
  if (!want.ref || want.path !== loc.path) history.replaceState(null, '', formatFragment(loc));
  const ctx = { repo, tree, branches: null };
  let current = null;
  if (r.branches) {
    current = branchRequests.begin();
    ctx.branches = [];
    state.open = new Set();
  }
  let d;
  if (!loc.path) {
    focusScratch();
    d = active;
    Object.assign(d, ctx.branches ? ctx : { repo, tree });
    renderTree();
    status('This branch has no Markdown file to start with: open any file from the list, or create one with “＋ new”.', 'warn');
  } else if (r.same) {
    // open already: the text stays, but the file list may be another (a fork's)
    d = tabs.find(locKey(loc));
    Object.assign(d, ctx.branches ? ctx : { repo, tree });
    if (d !== active) activateDoc(d);
    else renderTree();
  } else {
    d = showFile(loc, r.file, ctx);
  }
  if (r.missing && loc.path) status(`${r.missing} is not on ${loc.ref}: ${loc.path} is open instead.`, 'warn');
  renderBranches();
  r.branches?.then((bs) => {
    if (!bs || !current()) return;
    d.branches = bs;
    if (d === active) renderBranches();
  });
}

// ---------------------------------------------------------------- shown as kept (#132)
//
// A file read before is shown at once from what this browser kept of it (repocache.js): the
// branch's file list and the file's text at the blob it was at. Its document is `unverified`
// until GitHub has said whether that is still so (applyLocation reads it again, quietly, with
// conditional requests); it is not committed until then (commit.js). If the file changed on
// GitHub meanwhile, the latest version is shown, and what was typed over the one shown is a
// draft of it, which the banner offers to merge; one deleted closes its tab as a restored tab's
// would (#129).

/** Shows what lookup found (nav.js cachedLocation) of a file: in its tab, unverified. Returns it. */
function showKept(c) {
  if (!sameRepo(state.repo, c.repo)) state.open = new Set();
  const d = showFile(c.loc, c.file, { repo: c.repo, tree: c.tree, branches: [] });
  d.unverified = c;
  renderBranches();
  return c;
}

/**
 * At boot, before GitHub has answered anything (not even who is signed in): the file the
 * address names, if it was read before, shown as it was then (applyLocation checks it once the
 * page routes).
 */
export async function showKeptAtBoot() {
  if (signInReturn(location.search, null)) return;
  const want = parseFragment(location.hash);
  if (!want?.ref || !want.path || tabs.find(locKey(want))?.loaded) return;
  const c = await lookup(want);
  if (!c || navigating()) return;
  // (its images, in a private repository, are read with the sign-in there is, not yet checked)
  if (auth.creds && !state.gh.auth) state.gh = new GitHub(auth);
  showKept(c);
}

/** The document showing `shown` (what showKept showed), if it still does. */
function keptDoc(shown) {
  const d = tabs.find(locKey(shown.loc));
  return d?.unverified === shown ? d : null;
}

/** GitHub has said what the file shown as kept is now (`r`, loadLocation's): taken. */
function settleKept(shown, want, r) {
  const d = keptDoc(shown);
  if (!d) return; // (closed, or shown anew, meanwhile)
  d.unverified = null;
  const how = recheck(shown, r);
  if (how === 'same') {
    Object.assign(d, { repo: r.repo, tree: r.tree });
    if (d === active) {
      renderTree();
      updateCommitButton();
    }
  } else if (d !== active) {
    // (read again, as it is now, when it comes to the front; what was typed in it is a draft since it was left)
    Object.assign(d, { loaded: false, repo: null, tree: null });
  } else {
    // what was typed over the version shown: a draft of it, made on it (showFile keeps it)
    saveDraftNow();
    if (how === 'gone' && restoredTabMissing(r, want, !!store.get(draftKey(r.loc)))) {
      closeGone(d, want);
      forgetTree(r.loc);
      addressBack(true);
      return;
    }
    showFile(r.loc, r.file, { repo: r.repo, tree: r.tree, branches: d.branches });
    if (how === 'changed' && $('banner').hidden) toast(`${escapeHtml(r.loc.path)} has changed on GitHub since it was last opened here: this is its latest version.`, 6000);
  }
  if (d === active) renderBranches();
  r.branches?.then((bs) => {
    if (!bs || !tabs.items.includes(d)) return;
    d.branches = bs;
    if (d === active) renderBranches();
  });
}

/**
 * The file shown as kept could not be checked with GitHub (`e`): offline, say. It stays shown,
 * unverified (it is not committed so). One GitHub says is gone, or no longer shows (a private
 * repository, and the sign-in no longer reaches it), goes.
 */
function keptUnchecked(shown, want, e) {
  const d = keptDoc(shown);
  if (!d) return;
  const fate = restoredTabFailed(e);
  if (fate === 'close' || fate === 'hidden') {
    forgetTree(shown.loc);
    if (d === active) saveDraftNow();
    if (fate === 'close' && !store.get(draftKey(shown.loc))) {
      closeGone(d, want);
    } else {
      dropDoc(d);
      toast(`${escapeHtml(want.path)} could not be opened: GitHub does not show ${escapeHtml(`${want.owner}/${want.name}`)} (it may be private, or have been renamed or deleted). Its tab is closed.`, 10000, { error: true });
    }
    addressBack(true);
    return;
  }
  if (d === active) status(`${shown.loc.path} is shown as it was last read here: GitHub could not be reached to check it (${e?.message || e}).`, 'warn');
}

/** Checks the file shown as kept with GitHub again (an earlier check failed): resolves once done. */
export function recheckKept() {
  if (!active.unverified) return Promise.resolve();
  return queued ? routing : route();
}

/** A tab restored from an earlier visit whose file is gone from GitHub: closed, with a word. */
function closeGone(d, want) {
  dropDoc(d);
  toast(`${escapeHtml(want.path)} is no longer on GitHub (${escapeHtml(`${want.owner}/${want.name} @ ${want.ref}`)}): its tab is closed.`, 8000, { error: true });
}

/**
 * A navigation that opened nothing: the address goes back to what is still open. With nothing
 * open it is kept, so that reloading (signed in, say) tries it again, unless `cleared`. Left
 * alone when another navigation waits: the address is its already.
 */
function addressBack(cleared = false) {
  if (queued > 1) return;
  if (state.loc) history.replaceState(null, '', formatFragment(state.loc));
  else if (state.repo) history.replaceState(null, '', formatFragment({ owner: state.repo.owner, name: state.repo.name, ref: state.tree?.ref }));
  else {
    if (cleared) history.replaceState(null, '', location.pathname + location.search);
    if (active.kind === 'blank') focusScratch();
  }
}

/** Opens the scratchpad's tab (or opens it again), its text read from what is stored. */
export function openScratch() {
  if (state.loc) saveDraftNow();
  const d = tabs.find(SCRATCH) || tabs.add(newDoc({ kind: 'scratch' }));
  activateDoc(d, { show: false });
  state.loc = null;
  clearPending();
  state.doc = { base: null, sha: null, isNew: false };
  setText(drafts.openScratch(K.scratch, WELCOME));
  d.loaded = true;
  hideBanner();
  showDoc();
  draftWarning();
  syncLocal(); // (the scratchpad's file, if it still is)
}

/** Puts the scratchpad's tab in front: as it was left, or opened. */
export function focusScratch() {
  const d = tabs.find(SCRATCH);
  if (!d?.loaded) {
    openScratch();
    return;
  }
  activateDoc(d);
  syncLocal(); // (another tab may have changed the scratchpad's file meanwhile)
}

/**
 * Shows the file at `loc`, as getFile read it (null: a new file), in its tab (a new one if it
 * has none): read again from what is stored. `ctx`: the repository and the file list it is in.
 * Returns its document.
 */
export function showFile(loc, file, ctx = null) {
  if (state.loc) saveDraftNow();
  const d = tabs.find(locKey(loc)) || tabs.add(newDoc({ kind: 'repo', loc }));
  activateDoc(d, { show: false });
  if (ctx) Object.assign(d, ctx.branches ? ctx : { repo: ctx.repo, tree: ctx.tree });
  d.loaded = true;
  state.loc = loc;
  // the text has LF line endings and no BOM, as the textarea will; `format` writes them back
  state.doc = file ? { base: file.text, sha: file.sha, isNew: false, format: file.format }
    : { base: '', sha: null, isNew: true, format: PLAIN_FORMAT };
  clearPending();
  rememberRecent(loc);
  // a new file starts with a heading, but is not a draft until the user types
  const opened = drafts.openFile(draftKey(loc), state.doc, state.doc.isNew ? newFileText(loc.path) : '');
  const { draft } = opened;
  setText(opened.text);
  let banner = null;
  if (opened.kind === 'restored') {
    banner = {
      text: `Restored your unsaved changes from ${when(draft.at)}.`,
      actions: [['discard them', () => discardDraft()], ['history…', () => openHistory()]],
    };
  } else if (opened.kind === 'conflict') {
    // the draft stays stored until one of these is chosen (or the file is committed)
    banner = {
      text: `You have unsaved changes from ${when(draft.at)}, but the file has changed on GitHub since.`,
      actions: [
        ['merge with GitHub’s version', () => mergeDraft(draft), 'primary'],
        ['restore my version', () => { drafts.resolve(); setText(draft.text, true); hideBanner(); }],
        ['discard it', () => discardDraft()],
      ],
    };
  }
  showDoc();
  if (banner) showBanner(banner.text, banner.actions, opened.kind);
  else hideBanner();
  if (drafts.unstored) draftWarning();
  else if (state.doc.isNew) status(`${loc.path} is new: it will be created when you commit it.`, 'warn');
  else status('');
  loadPending(loc, draft?.text);
  checkOtherDevices(loc);
  $('src').setSelectionRange(0, 0);
  $('src').scrollTop = 0;
  $('previewScroll').scrollTop = 0;
  return d;
}

export const notTextKey = (loc) => `${loc.owner}/${loc.name}@${loc.ref}:${loc.path}`;

/**
 * Why the file at `path` is not opened in the editor, or '' when it is: `found` is what
 * opening it found ('binary', 'encoding', 'large'), else its name and `size` tell.
 */
export function notTextReason(path, size, found) {
  const name = basename(path);
  const kind = found || notTextKind(path, size);
  if (kind === 'binary') return `${name} is not a text file, so meditor does not edit it.`;
  if (kind === 'encoding') {
    return `${name} is not UTF-8 text (it may be Latin-1 or another old encoding): meditor could neither show nor commit it as it is.`;
  }
  if (kind === 'large') {
    return `${name} is ${size ? formatSize(size) : 'too large'}: meditor opens text files up to ${formatSize(MAX_TEXT_BYTES)}.`;
  }
  return '';
}

export function when(t) {
  if (!t) return 'earlier';
  const d = new Date(t);
  return d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : d.toLocaleString();
}

/** Discards the open file's draft: into the bin (with its images), which the toast offers to undo. */
function discardDraft() {
  if (!state.loc) return;
  const key = draftKey(state.loc);
  const lose = draftsToLose();
  // into the bin first: it takes the images with it, then they are forgotten here
  const binned = lose.reduce((p, d) => p.then(async (ids) => [...ids, await toBin(key, d, 'discarded')]), Promise.resolve([]));
  binned.catch(() => []).then((ids) => {
    forgetImages(key);
    if (!ids.length) return;
    // (a draft made before the file changed on GitHub, and edits made since: the first comes
    // back, offered as on opening; the edits stay in the bin)
    toast('Your changes are in the bin (draft history…).', 12000, { action: ['undo', () => restoreBinned(ids[0])] });
  });
  drafts.discard();
  clearPending();
  setText(state.doc.base, true);
  hideBanner();
  renderTree();
  draftWarning();
}

export function showBanner(text, actions = [], kind = '') {
  const b = $('banner');
  b.dataset.kind = kind; // 'restored': a banner that asks nothing, which another may replace
  b.replaceChildren();
  const span = document.createElement('span');
  span.textContent = text;
  b.append(span);
  active.merging = null; // (a merge's banner says so again, after this)
  for (const [label, fn, cls] of actions) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = label;
    if (cls) btn.className = cls;
    btn.addEventListener('click', fn);
    b.append(btn);
  }
  b.hidden = false;
}

export function hideBanner() {
  $('banner').hidden = true;
  active.merging = null;
}

/** The banner of the tab left (what it says, its buttons): kept with it, and taken down. */
export function stashBanner() {
  const b = $('banner');
  const s = b.hidden ? null : { kind: b.dataset.kind, nodes: [...b.childNodes] };
  b.hidden = true;
  b.replaceChildren();
  return s;
}

/** The banner of the tab shown again, as stashBanner() kept it (null: none). */
export function unstashBanner(s) {
  const b = $('banner');
  b.hidden = !s;
  if (!s) return;
  b.replaceChildren(...s.nodes);
  b.dataset.kind = s.kind;
}

/** Shows what the open document is (`preview`: and renders it). */
export function showDoc({ preview = true } = {}) {
  const loc = state.loc;
  $('docPath').textContent = loc ? `‎${loc.path}` : local ? `‎${local.name}` : 'scratchpad';
  $('docPath').title = loc ? `${loc.owner}/${loc.name} @ ${loc.ref} : ${loc.path}`
    : !local ? 'kept in this browser only'
      : local.shared ? 'shared with a link, kept in this browser only: save it as a file, or download it, to keep it'
      : local.handle ? shortcutText('a file on this computer, opened into the scratchpad: Ctrl+S saves it there', IS_MAC)
        : 'a file on this computer, opened into the scratchpad: download it to keep your changes';
  const gh = $('viewOnGh');
  gh.hidden = !loc || state.doc.isNew;
  if (loc) gh.href = githubUrl(loc, loc.path);
  showShare();
  document.title = loc ? `${basename(loc.path)} · ${loc.owner}/${loc.name} — meditor` : local ? localTitle(local.name) : 'meditor';
  showDocKind();
  renderTree();
  updateDirty();
  updateCommitButton();
  if (preview) renderPreview(true);
}

/**
 * Markdown is edited beside its rendered page, with the formatting toolbar and a word count;
 * a LaTeX file beside its rendered page too, as code (no Markdown toolbar); any other text
 * file in the editor alone, full width (the view chosen is kept for the next file that has a
 * rendered page), as code.
 */
function showDocKind() {
  const md = isMdDoc();
  const page = hasPreview();
  const tex = isTexDoc();
  document.body.classList.toggle('codefile', !md);
  const ta = src();
  ta.spellcheck = md;
  ta.setAttribute('aria-label', md ? 'Markdown source' : tex ? 'LaTeX source' : 'source');
  for (const b of document.querySelectorAll('button[data-view]')) {
    b.dataset.title ??= b.title;
    b.disabled = !page;
    b.title = page ? b.dataset.title : 'only Markdown and LaTeX files are rendered';
  }
  // (a LaTeX file has one renderer, latex.js: the choice is Markdown's)
  $('renderer').disabled = tex;
  // download: a file with a rendered page also as that page, or printed (a menu)
  const dl = $('download');
  if (page) dl.setAttribute('aria-haspopup', 'menu');
  else dl.removeAttribute('aria-haspopup');
  dl.title = page ? 'download this file, or its rendered page as a web page, or print it (or save it as a PDF)' : 'download this file';
  applyView();
  updateStats();
  drawSource(); // a rename may have changed the language
}
