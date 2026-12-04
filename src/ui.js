// The page: account, repository and file navigation, the editor, the preview, commits.
// The only module that touches the DOM.

import { escapeHtml } from './markdown.js';
import { GitHub, PLAIN_FORMAT } from './github.js';
import { Auth, AUTH_KEY, credentialStore, keepSignIn, signInReturn } from './auth.js';
import { GITHUB_APP, buildLabel } from './config.js';
import { parseFragment, formatFragment, githubUrl, basename } from './links.js';
import { findShortcut, shortcutText, commandHeld, quickOpenShortcut } from './find.js';
import { notTextKind, MAX_TEXT_BYTES } from './filetypes.js';
import { formatSize } from './images.js';
import { newFileText } from './drafts.js';
import { loadLocation, latest, NotTextError } from './nav.js';
import { LOCAL_ACCEPT, localTitle, launchPick } from './localfile.js';
import {
  backups, showBackupStatus, openBackupDialog, onBackupSwitch, setBackup, deleteOwnBackup, checkOtherDevices,
} from './ui/backups.js';
import { nextBrokenLink } from './ui/brokenlinks.js';
import { commitSet, openCommitDialog, showDiff, doCommit, updateCommitButton } from './ui/commit.js';
import {
  $, IS_MAC, keyInfo, K, store, drafts, state, narrow, phone, toast, status, busy, draftWarning,
} from './ui/context.js';
import {
  active, WELCOME, isMdDoc, renderer, setRenderer, draftKey, src, local, localDirty,
} from './ui/document.js';
import { onDownloadClick } from './ui/download.js';
import { exportDrafts, importDrafts, doImport } from './ui/draftexport.js';
import { toBin, draftsToLose, restoreBinned, pruneKept, openHistory } from './ui/drafthistory.js';
import {
  setText, subst, applySubstitution, initSubstitution, command, onTextChanged, updateDirty, updateStats,
  onKeyDown,
} from './ui/editor.js';
import { suggestMoveMessage, doFileAction, openNewDialog, createNew } from './ui/fileops.js';
import { find, openFind, step, initFind } from './ui/findbar.js';
import { hl, drawSource, fitHl, scrollHl } from './ui/highlighting.js';
import { lifecycle, closeIdb } from './ui/idb.js';
import { saveDraftNow, showKeepState, askKeep, onStorage } from './ui/keepdrafts.js';
import { dropLocal, syncLocal, openLocal, pickLocal, saveAs, saveLocal } from './ui/localfiles.js';
import { menuFor, closeMenu, onMenuKey } from './ui/menus.js';
import { mergeDraft } from './ui/merge.js';
import { forgetImages, clearPending, loadPending, onPaste, onDragOver, onDrop } from './ui/paste.js';
import { renderPreview } from './ui/preview.js';
import { onPreviewClick, onPreviewCopy, onPreviewDblClick } from './ui/previewevents.js';
import { openQuick, initQuick } from './ui/quickswitch.js';
import { rememberRecent, onRecentClick } from './ui/recent.js';
import {
  repoList, forgetRepos, refreshRepos, openRepoDialog, renderRepoList, openByUrl,
} from './ui/repos.js';
import { sync, syncFrom, keepCaretInView } from './ui/scrollsync.js';
import { initSuggest } from './ui/suggest.js';
import { renderTree, onTreeClick, renderBranches } from './ui/tree.js';

// The theme chosen with ◐ ('light' or 'dark'; null follows the system), kept in the prefs. It
// is set the moment this module runs, before boot() and, as a rule, before the page is first
// drawn (index.html loads main.js from <head>; the Content Security Policy allows no inline
// script that could do it sooner). app.css makes native controls follow it (color-scheme).
let theme = ((t) => (t === 'light' || t === 'dark' ? t : null))(store.get(K.prefs, {})?.theme);
if (theme) document.documentElement.dataset.theme = theme;

// ---------------------------------------------------------------- account

const credStore = credentialStore(() => localStorage, () => sessionStorage);
export const auth = new Auth(GITHUB_APP, credStore);
export const installUrl = () => `https://github.com/apps/${GITHUB_APP.slug}/installations/new`;

/** Whoever the stored credentials say, checked with GitHub. */
async function useCredentials() {
  const gh = new GitHub(auth);
  state.user = await gh.user();
  state.gh = gh;
  // keep the cached repository list: it is checked against the user, and refreshed anyway
  state.repos = null;
  repoList.reposFresh = false;
  showAccount();
}

async function signInWithToken(token, remember) {
  const user = await new GitHub(token).user();
  credStore.remember = remember;
  auth.usePat(token);
  state.gh = new GitHub(auth);
  state.user = user;
  forgetRepos();
  showAccount();
}

async function signInWithGitHub() {
  saveDraftNow();
  const { url, pending } = await auth.begin(location.href);
  sessionStorage.setItem(K.pending, JSON.stringify({ ...pending, hash: location.hash }));
  location.assign(url);
}

/**
 * Back from github.com: either signed in (?code=…&state=…), or meditor was installed on more
 * repositories (?installation_id=…&setup_action=…). Returns where to go next.
 */
async function finishSignIn() {
  if (!signInReturn(location.search, null)) return;
  let pending = null;
  try { pending = JSON.parse(sessionStorage.getItem(K.pending) || 'null'); sessionStorage.removeItem(K.pending); } catch { /* none */ }
  const back = signInReturn(location.search, pending);
  // drop the query: the code is single-use and should not stay in the address or history
  history.replaceState(null, '', location.pathname + (pending?.hash || location.hash));
  if (back.kind === 'ignore') return; // an error that answers no sign-in of this tab
  if (back.kind === 'error') {
    toast(`GitHub did not sign you in: ${escapeHtml(back.message)}`, 8000);
    return;
  }
  if (back.kind === 'code') {
    let issued = false;
    try {
      credStore.remember = true;
      await auth.complete(back.code, back.state, pending);
      issued = true;
      forgetRepos();
      await useCredentials();
      const inst = await state.gh.request('GET', '/user/installations?per_page=1').catch(() => null);
      if (inst && inst.total_count === 0) {
        toast(`Signed in as <b>${escapeHtml(state.user.login)}</b>. Now <a href="${escapeHtml(installUrl())}">choose the repositories</a> meditor may edit.`, 15000);
      } else {
        toast(`Signed in as <b>${escapeHtml(state.user.login)}</b>.`);
      }
    } catch (e) {
      // A code GitHub would not take leaves things as they were. After it, an outage keeps the
      // new token (boot tries the user check again); GitHub refusing it revokes it.
      if (issued && !keepSignIn(e)) auth.signOut();
      toast(escapeHtml(e.message), 8000);
    }
    return;
  }
  // setup_action=install|update: meditor can see a different set of repositories now
  forgetRepos();
  toast(auth.kind === 'app'
    ? 'meditor can now see the repositories you chose. Open one with “open…”.'
    : 'meditor is installed. Sign in with GitHub to use it.', 8000);
}

function signOut() {
  const was = auth.signOut();
  signedOut();
  toast(was?.kind === 'pat'
    ? 'Signed out. The token is forgotten by this browser; revoke it on GitHub if you no longer need it.'
    : 'Signed out.');
}

function signedOut() {
  state.gh = new GitHub(null);
  state.user = null;
  forgetRepos();
  for (const url of state.images.values()) URL.revokeObjectURL(url);
  state.images.clear();
  showAccount();
}

/** Another tab signed out, or signed in as someone else: follow it. */
async function accountChanged() {
  const was = state.user;
  signedOut(); // at once, so nothing is committed under the old name meanwhile
  if (!auth.creds) {
    if (was) toast('Signed out in another tab.');
    return;
  }
  try {
    await useCredentials();
  } catch (e) {
    if (keepSignIn(e)) state.gh = new GitHub(auth);
  }
}

function showAccount() {
  const b = $('account');
  if (state.user) {
    b.innerHTML = `<img src="${escapeHtml(state.user.avatar_url)}&amp;s=40" alt=""> <span class="login">${escapeHtml(state.user.login)}</span>`;
    b.title = 'signed in to GitHub; click to sign out';
  } else {
    b.textContent = 'sign in';
    b.title = 'sign in to GitHub';
  }
  updateCommitButton();
  renderTree(); // whether files can be renamed or deleted
  if (state.user) backups.kick();
}

export function openSignin() {
  $('tokenInput').value = '';
  $('signinError').hidden = true;
  $('signout').hidden = !state.user;
  const who = $('whoBox');
  who.hidden = !state.user;
  if (state.user) {
    const how = auth.kind === 'app'
      ? `with GitHub · <a href="${escapeHtml(installUrl())}" target="_blank" rel="noopener">choose repositories ↗</a>`
      : 'with a personal access token';
    who.innerHTML = `<img src="${escapeHtml(state.user.avatar_url)}&amp;s=56" alt=""><span>Signed in as <b>${escapeHtml(state.user.login)}</b> ${how}</span>`;
  }
  $('appBox').hidden = !auth.enabled || !!state.user;
  $('installLink').href = installUrl();
  $('patBox').open = !auth.enabled && !state.user;
  $('patBox').hidden = !!state.user;
  showKeepState();
  $('signinDlg').showModal();
}

// ---------------------------------------------------------------- navigation

export function go(loc, replace = false) {
  const frag = loc ? formatFragment(loc) : '';
  const url = frag || location.pathname + location.search;
  if (replace) history.replaceState(null, '', url);
  else if (frag !== location.hash) history.pushState(null, '', url);
  route();
}

export let routing = Promise.resolve();
function route() {
  // one navigation at a time, in order
  routing = routing.then(() => applyLocation(parseFragment(location.hash))).catch((e) => console.error(e));
  return routing;
}

// a branch list asked for one repository must not land in another (#31)
const branchRequests = latest();

async function applyLocation(want) {
  if (!want) {
    if (state.loc) saveDraftNow();
    state.repo = null;
    state.tree = null;
    openScratch();
    renderTree();
    return;
  }
  let r;
  try {
    const notText = (loc) => state.notText.get(notTextKey(loc));
    r = await loadLocation(state.gh, { repo: state.repo, tree: state.tree, loc: state.loc, notText }, want, busy);
  } catch (e) {
    // a file that is not text (or too large) opens on GitHub instead: say so, with a link
    if (e instanceof NotTextError) {
      state.notText.set(notTextKey(e.loc), e.notText);
      toast(`${escapeHtml(notTextReason(e.loc.path, e.size, e.notText))} <a href="${escapeHtml(githubUrl(e.loc, e.loc.path))}" target="_blank" rel="noopener">Open it on GitHub ↗</a>`, 10000);
      renderTree();
    }
    // nothing has changed (busy said why): the address goes back to what is still open. With
    // nothing open it is kept, so that reloading (signed in, say) tries it again.
    if (state.repo) history.replaceState(null, '', formatFragment(state.loc || { owner: state.repo.owner, name: state.repo.name, ref: state.tree?.ref }));
    else if (!state.loc) openScratch();
    return;
  }
  const { repo, tree, loc } = r;
  dropLocal(); // a repository's file is open now, or its scratchpad
  if (!want.ref || want.path !== loc.path) history.replaceState(null, '', formatFragment(loc));
  if (r.branches) {
    const current = branchRequests.begin();
    state.branches = [];
    state.open = new Set();
    r.branches.then((bs) => {
      if (!bs || !current()) return;
      state.branches = bs;
      renderBranches();
    });
  }
  state.repo = repo;
  state.tree = tree;
  if (!loc.path) {
    openScratch();
    renderBranches();
    status('This branch has no Markdown file to start with: open any file from the list, or create one with “＋ new”.', 'warn');
    return;
  }
  if (!r.same) showFile(loc, r.file);
  else renderTree(); // the text stays, but the file list may be another (a fork's)
  renderBranches();
}

export function openScratch() {
  if (state.loc) saveDraftNow();
  state.loc = null;
  clearPending();
  state.doc = { base: null, sha: null, isNew: false };
  setText(drafts.openScratch(K.scratch, WELCOME));
  hideBanner();
  showDoc();
  draftWarning();
  syncLocal(); // (the scratchpad's file, if it still is)
}

/** Shows the file at `loc`, as getFile read it (null: a new file). */
export function showFile(loc, file) {
  if (state.loc) saveDraftNow();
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
    toast('Your changes are in the bin (draft history…).', 12000, ['undo', () => restoreBinned(ids[0])]);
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

export function showDoc() {
  const loc = state.loc;
  $('docPath').textContent = loc ? `‎${loc.path}` : local ? `‎${local.name}` : 'scratchpad';
  $('docPath').title = loc ? `${loc.owner}/${loc.name} @ ${loc.ref} : ${loc.path}`
    : !local ? 'kept in this browser only'
      : local.handle ? shortcutText('a file on this computer, opened into the scratchpad: Ctrl+S saves it there', IS_MAC)
        : 'a file on this computer, opened into the scratchpad: download it to keep your changes';
  const gh = $('viewOnGh');
  gh.hidden = !loc || state.doc.isNew;
  if (loc) gh.href = githubUrl(loc, loc.path);
  document.title = loc ? `${basename(loc.path)} · ${loc.owner}/${loc.name} — meditor` : local ? localTitle(local.name) : 'meditor';
  showDocKind();
  renderTree();
  updateDirty();
  updateCommitButton();
  renderPreview(true);
}

/**
 * Markdown is edited beside its rendered page, with the formatting toolbar and a word count;
 * any other text file in the editor alone, full width (the view chosen for Markdown is kept
 * for the next Markdown file), as code.
 */
function showDocKind() {
  const md = isMdDoc();
  document.body.classList.toggle('codefile', !md);
  const ta = src();
  ta.spellcheck = md;
  ta.setAttribute('aria-label', md ? 'Markdown source' : 'source');
  for (const b of document.querySelectorAll('button[data-view]')) {
    b.dataset.title ??= b.title;
    b.disabled = !md;
    b.title = md ? b.dataset.title : 'only Markdown files are rendered';
  }
  // download: a Markdown file also as its rendered page, or printed (a menu)
  const dl = $('download');
  if (md) dl.setAttribute('aria-haspopup', 'menu');
  else dl.removeAttribute('aria-haspopup');
  dl.title = md ? 'download this file, or its rendered page as a web page, or print it (or save it as a PDF)' : 'download this file';
  applyView();
  updateStats();
  drawSource(); // a rename may have changed the language
}

// ---------------------------------------------------------------- view, panels, theme

// A phone shows one panel at a time and does not offer "both"; what is chosen there is kept
// apart from the choice for wider screens, which the same browser may also have.
export function setView(v) {
  if (!phone.matches) state.wideView = v;
  else if (v !== 'split') state.phoneView = v;
  savePrefs();
  applyView();
}

/** Shows the view chosen (or, for a file that is not Markdown, the source alone). */
function applyView() {
  let v = phone.matches ? state.phoneView : state.wideView;
  if (!isMdDoc()) v = 'edit';
  state.view = v;
  $('workspace').dataset.view = v;
  for (const b of document.querySelectorAll('[data-view]')) {
    if (b.tagName === 'BUTTON') b.setAttribute('aria-checked', String(b.dataset.view === v));
  }
  sync.lineTops = null;
  sync.previewBlocks = null;
  placeSplits();
}

// On narrow screens the file list is a drawer over the panels: opened for a moment, and not
// remembered.
function setFilesVisible(on) {
  $('workspace').classList.toggle('nofiles', !on);
  $('toggleFiles').setAttribute('aria-pressed', String(on));
  if (!narrow.matches) {
    state.filesPref = on;
    savePrefs();
  }
  sync.lineTops = null;
  sync.previewBlocks = null;
  placeSplits();
}

export function closeDrawer() {
  if (narrow.matches && !$('workspace').classList.contains('nofiles')) setFilesVisible(false);
}

export function savePrefs() {
  store.set(K.prefs, {
    view: state.wideView,
    phoneView: state.phoneView,
    files: state.filesPref,
    renderer: state.renderer,
    deckRenderer: state.deckRenderer,
    sync: state.sync,
    highlight: hl.on,
    substitute: subst.on,
    mdOnly: state.mdOnly,
    theme,
  });
}

function placeSplits() {
  const ws = $('workspace');
  const panes = ws.querySelectorAll('.files, .editorpane, .previewpane');
  const wsLeft = ws.getBoundingClientRect().left;
  const right = (el) => el.getBoundingClientRect().right - wsLeft;
  const [files, editor] = panes;
  ws.querySelector('[data-split="files"]').style.left = `${right(files)}px`;
  ws.querySelector('[data-split="editor"]').style.left = `${right(editor)}px`;
}

function initSplits() {
  const ws = $('workspace');
  const saved = store.get(K.panels, {});
  const apply = (s) => {
    if (s.files) ws.style.setProperty('--files-w', `${s.files}px`);
    else ws.style.removeProperty('--files-w');
    if (s.editor) {
      ws.style.setProperty('--editor-fr', `${s.editor}fr`);
      ws.style.setProperty('--preview-fr', `${1 - s.editor}fr`);
    } else {
      ws.style.removeProperty('--editor-fr');
      ws.style.removeProperty('--preview-fr');
    }
    requestAnimationFrame(placeSplits);
  };
  apply(saved);
  for (const h of ws.querySelectorAll('.split')) {
    const which = h.dataset.split;
    h.addEventListener('dblclick', () => {
      delete saved[which];
      store.set(K.panels, saved);
      apply(saved);
      sync.lineTops = null;
      sync.previewBlocks = null;
    });
    h.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      h.setPointerCapture(e.pointerId);
      h.classList.add('active');
      document.body.classList.add('resizing');
      const r = ws.getBoundingClientRect();
      const move = (ev) => {
        if (which === 'files') {
          saved.files = Math.round(Math.min(Math.max(ev.clientX - r.left, 150), r.width * 0.45));
        } else {
          const ed = ws.querySelector('.editorpane').getBoundingClientRect();
          const pv = ws.querySelector('.previewpane').getBoundingClientRect();
          const total = pv.right - ed.left - 8;
          saved.editor = Math.min(Math.max((ev.clientX - ed.left - 4) / total, 0.15), 0.85);
        }
        apply(saved);
      };
      const up = () => {
        h.removeEventListener('pointermove', move);
        h.removeEventListener('pointerup', up);
        h.removeEventListener('pointercancel', up);
        h.classList.remove('active');
        document.body.classList.remove('resizing');
        store.set(K.panels, saved);
        sync.lineTops = null;
        sync.previewBlocks = null;
      };
      h.addEventListener('pointermove', move);
      h.addEventListener('pointerup', up);
      h.addEventListener('pointercancel', up);
    });
  }
  new ResizeObserver(() => {
    placeSplits();
    sync.lineTops = null;
    sync.previewBlocks = null;
  }).observe(ws);
}

// The on-screen keyboard. Chrome on Android shrinks the page for it (the viewport's
// interactive-widget), Safari only the part of it that is visible: there the page is fitted
// to the visual viewport (--vvh and --vvtop in app.css). Either way the caret is kept in
// sight, and while the keyboard is up, body.keyboard lets the narrow layout drop its masthead.
function initViewport() {
  const vv = window.visualViewport;
  if (!vv) return;
  const root = document.documentElement.style;
  let width = 0;
  let tallest = 0;
  const fit = () => {
    if (vv.scale > 1.01) return; // zoomed in with two fingers: leave the layout alone
    if (innerWidth !== width) { // turned: the keyboard has another height now
      width = innerWidth;
      tallest = 0;
    }
    tallest = Math.max(tallest, vv.height);
    if (vv.height < innerHeight - 1) {
      root.setProperty('--vvh', `${Math.round(vv.height)}px`);
      root.setProperty('--vvtop', `${Math.round(vv.offsetTop)}px`);
    } else {
      root.removeProperty('--vvh');
      root.removeProperty('--vvtop');
    }
    const typing = !!document.activeElement?.matches('input, textarea, select');
    document.body.classList.toggle('keyboard', typing && vv.height < tallest * 0.75);
    requestAnimationFrame(() => keepCaretInView());
  };
  vv.addEventListener('resize', fit);
  vv.addEventListener('scroll', fit);
  addEventListener('focusout', () => setTimeout(fit, 100));
  fit();
}

function initTheme() {
  $('theme').addEventListener('click', () => {
    const cur = document.documentElement.dataset.theme
      || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    theme = cur === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = theme;
    savePrefs();
  });
}

// ---------------------------------------------------------------- installing as an app
//
// The browser offers to install the page (manifest.webmanifest) when it qualifies; Chrome
// and Edge let the page offer it too, with a button, through beforeinstallprompt. Other
// browsers install from their own menu (Safari: Share → Add to Dock / Home Screen).

let installPrompt = null;

function initInstall() {
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(() => { /* offline start just will not work */ });
  }
  addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    installPrompt = e;
    $('install').hidden = false;
  });
  addEventListener('appinstalled', () => {
    installPrompt = null;
    $('install').hidden = true;
    toast('meditor is installed: start it from your applications like any other.');
  });
  $('install').addEventListener('click', async () => {
    if (!installPrompt) return;
    installPrompt.prompt();
    await installPrompt.userChoice.catch(() => null);
    installPrompt = null;
    $('install').hidden = true;
  });
}

// ---------------------------------------------------------------- boot

/** The status bar's label of the commit the site was deployed from (pages.yml stamps it). */
function showBuild() {
  const a = $('build');
  const b = buildLabel(a.dataset.sha, a.dataset.date);
  a.textContent = b.text;
  a.title = b.title;
  if (b.href) a.href = b.href;
  else a.removeAttribute('href');
}

export async function boot() {
  showBuild();
  initTheme();
  initInstall();
  initSplits();
  initViewport();

  const prefs = store.get(K.prefs, {});
  const RENDERERS = ['local', 'github', 'jimbeamer'];
  state.renderer = RENDERERS.includes(prefs.renderer) ? prefs.renderer : 'local';
  state.deckRenderer = RENDERERS.includes(prefs.deckRenderer) ? prefs.deckRenderer : 'jimbeamer';
  state.sync = prefs.sync !== false;
  $('renderer').value = renderer();
  $('syncScroll').checked = state.sync;
  hl.on = prefs.highlight !== false;
  $('highlight').checked = hl.on;
  subst.on = prefs.substitute !== false;
  $('substitute').checked = subst.on;
  applySubstitution();
  state.mdOnly = prefs.mdOnly === true;
  $('mdOnly').setAttribute('aria-pressed', String(state.mdOnly));
  state.wideView = ['edit', 'split', 'preview'].includes(prefs.view) ? prefs.view : 'split';
  state.phoneView = prefs.phoneView === 'preview' ? 'preview' : 'edit';
  state.filesPref = prefs.files !== false;
  setView(phone.matches ? state.phoneView : state.wideView);
  setFilesVisible(state.filesPref && !narrow.matches);
  // a tablet turned, or a window resized across the breakpoints
  phone.addEventListener('change', () => setView(phone.matches ? state.phoneView : state.wideView));
  narrow.addEventListener('change', () => setFilesVisible(state.filesPref && !narrow.matches));

  // toolbar
  for (const b of document.querySelectorAll('[data-cmd]')) {
    b.addEventListener('mousedown', (e) => e.preventDefault()); // keep the selection
    b.addEventListener('click', (e) => command(b.dataset.cmd, b, e.detail === 0));
  }
  $('menu').addEventListener('keydown', onMenuKey);
  document.addEventListener('pointerdown', (e) => {
    if (!$('menu').hidden && !$('menu').contains(e.target) && !menuFor?.contains(e.target)) closeMenu(false);
  }, true);
  addEventListener('resize', () => closeMenu(false));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('menu').hidden) closeMenu(); });
  for (const b of document.querySelectorAll('button[data-view]')) b.addEventListener('click', () => setView(b.dataset.view));
  $('toggleFiles').addEventListener('click', () => setFilesVisible($('workspace').classList.contains('nofiles')));
  $('scrim').addEventListener('click', closeDrawer);
  $('openRepo').addEventListener('click', openRepoDialog);
  $('openRepo2').addEventListener('click', openRepoDialog);
  $('download').addEventListener('click', onDownloadClick);
  $('commit').addEventListener('click', () => (!state.loc && local?.handle ? saveLocal() : openCommitDialog()));
  $('localFile').accept = LOCAL_ACCEPT;
  // where the browser has it, a picker that gives a handle, so that the file can be saved back
  $('localFile').addEventListener('click', (e) => {
    if (typeof showOpenFilePicker !== 'function') return;
    e.preventDefault();
    pickLocal();
  });
  // the same from the open… dialog (the input it clicks may be out of sight: it still opens)
  $('repoLocal').addEventListener('click', () => {
    $('repoDlg').close();
    $('localFile').click();
  });
  $('localFile').addEventListener('change', (e) => {
    const f = e.target.files[0];
    if (f) openLocal({ file: f });
    e.target.value = '';
  });

  // editor
  const ta = src();
  ta.addEventListener('input', () => { drafts.edit(); onTextChanged(); });
  ta.addEventListener('keydown', onKeyDown);
  ta.addEventListener('paste', onPaste);
  ta.addEventListener('dragover', onDragOver);
  ta.addEventListener('drop', onDrop);
  for (const ev of ['keyup', 'click', 'select']) ta.addEventListener(ev, updateStats);
  ta.addEventListener('scroll', () => {
    scrollHl();
    syncFrom('editor');
  }, { passive: true });
  new ResizeObserver(fitHl).observe(ta);
  $('highlight').addEventListener('change', (e) => {
    hl.on = e.target.checked;
    savePrefs();
    drawSource();
  });
  initSubstitution();
  initFind();
  initSuggest();
  initQuick();
  $('brokenLinks').addEventListener('click', nextBrokenLink);
  $('previewScroll').addEventListener('scroll', () => syncFrom('preview'), { passive: true });
  $('preview').addEventListener('click', onPreviewClick);
  $('preview').addEventListener('dblclick', onPreviewDblClick);
  $('preview').addEventListener('copy', onPreviewCopy);
  // an image that loads (or is swapped in) or a <details> that opens moves the blocks below
  // it; neither event bubbles, so they are caught on the way down (#31)
  const moved = () => { sync.previewBlocks = null; };
  $('preview').addEventListener('load', moved, true);
  $('preview').addEventListener('toggle', moved, true);
  $('renderer').addEventListener('change', (e) => {
    setRenderer(e.target.value);
    savePrefs();
    renderPreview(true);
  });
  $('syncScroll').addEventListener('change', (e) => {
    state.sync = e.target.checked;
    savePrefs();
  });

  // files
  $('tree').addEventListener('click', onTreeClick);
  $('filter').addEventListener('input', renderTree);
  $('mdOnly').addEventListener('click', () => {
    state.mdOnly = !state.mdOnly;
    $('mdOnly').setAttribute('aria-pressed', String(state.mdOnly));
    savePrefs();
    renderTree();
  });
  $('newFile').addEventListener('click', openNewDialog);
  $('refresh').addEventListener('click', async () => {
    if (!state.repo) return;
    const repo = state.repo;
    const ref = state.tree?.ref;
    let t;
    try {
      t = await busy('reading the file list', () => state.gh.tree(repo.owner, repo.name, ref));
    } catch {
      return; // busy said why
    }
    // the editor may have moved on to another repository or branch meanwhile (#31)
    if (state.repo !== repo || state.tree?.ref !== ref) return;
    state.tree = { ...t, ref };
    renderTree();
  });
  $('branch').addEventListener('change', (e) => {
    const ref = e.target.value;
    const path = state.loc?.path;
    go({ owner: state.repo.owner, name: state.repo.name, ref, path });
  });

  // account
  $('account').addEventListener('click', openSignin);
  $('signin2').addEventListener('click', (e) => { e.preventDefault(); openSignin(); });
  for (const b of document.querySelectorAll('[data-close]')) b.addEventListener('click', () => b.closest('dialog').close());
  $('backupBtn').addEventListener('click', openBackupDialog);
  $('backupOn').addEventListener('change', onBackupSwitch);
  $('backupConfirmGo').addEventListener('click', () => setBackup(true));
  $('backupKeep').addEventListener('click', () => { $('backupOff').hidden = true; });
  $('backupDelete').addEventListener('click', deleteOwnBackup);
  $('deviceName').addEventListener('change', () => { backups.setDeviceName($('deviceName').value); $('deviceName').value = backups.device().name; });
  $('signinForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const token = $('tokenInput').value.trim();
    if (!token) return;
    $('signinGo').disabled = true;
    try {
      await signInWithToken(token, $('rememberToken').checked);
      $('signinDlg').close();
      toast(`Signed in as <b>${escapeHtml(state.user.login)}</b>.`);
      if (state.repo) {
        // the repository may look different now (private, writable)
        const loc = state.loc;
        state.repo = null;
        state.tree = null;
        state.loc = null;
        go(loc || null, true);
      }
    } catch (err) {
      $('signinError').textContent = err.status === 401 ? 'GitHub did not accept this token.' : err.message;
      $('signinError').hidden = false;
    } finally {
      $('signinGo').disabled = false;
    }
  });
  $('ghSignin').addEventListener('click', () => {
    signInWithGitHub().catch((err) => {
      $('signinError').textContent = err.message;
      $('signinError').hidden = false;
    });
  });
  $('signout').addEventListener('click', () => {
    $('signinDlg').close();
    signOut();
  });
  $('keepAsk').addEventListener('click', askKeep);
  $('historyOpen').addEventListener('click', openHistory);
  $('historyBtn').addEventListener('click', openHistory);
  $('exportDrafts').addEventListener('click', () => exportDrafts().catch((e) => toast(escapeHtml(e.message), 8000)));
  $('importOpen').addEventListener('click', () => $('importFile').click());
  $('importFile').addEventListener('change', (e) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (f) importDrafts(f).catch((err) => toast(escapeHtml(err.message), 8000));
  });
  $('importForm').addEventListener('submit', (e) => {
    e.preventDefault();
    $('importGo').disabled = true;
    doImport().catch((err) => {
      $('importError').textContent = err.message;
      $('importError').hidden = false;
    }).finally(() => { $('importGo').disabled = false; });
  });

  // repositories
  $('repoFilter').addEventListener('input', renderRepoList);
  $('reposRefresh').addEventListener('click', () => refreshRepos(false));
  for (const ul of document.querySelectorAll('[data-recent]')) ul.addEventListener('click', onRecentClick);
  $('repoList').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-repo]');
    if (!b) return;
    const [owner, name] = b.dataset.repo.split('/');
    $('repoDlg').close();
    go({ owner, name });
  });
  $('repoForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (document.activeElement === $('repoFilter')) {
      $('repoList').querySelector('button')?.click();
      return;
    }
    if (await openByUrl($('repoUrl').value)) $('repoDlg').close();
  });

  // commit
  $('commitForm').addEventListener('submit', (e) => {
    e.preventDefault();
    doCommit();
  });
  $('showDiff').addEventListener('click', showDiff);
  $('commitMsg').addEventListener('input', () => { if (commitSet) commitSet.msgEdited = true; });
  $('prBranch').addEventListener('focus', () => { document.querySelector('input[name="target"][value="pr"]').checked = true; });
  $('forkBranch').addEventListener('focus', () => { document.querySelector('input[name="target"][value="fork"]').checked = true; });

  // rename, move, delete
  $('fileForm').addEventListener('submit', (e) => {
    e.preventDefault();
    doFileAction();
  });
  $('fileTo').addEventListener('input', () => {
    $('fileError').hidden = true;
    suggestMoveMessage();
  });
  $('fileMsg').addEventListener('input', () => { $('fileMsg').dataset.edited = '1'; });

  // new file
  $('newForm').addEventListener('submit', (e) => {
    e.preventDefault();
    if (createNew()) $('newDlg').close();
  });

  // keyboard
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !document.querySelector('dialog[open]')) closeDrawer();
    const mod = e.ctrlKey || e.metaKey;
    if (e.key === 'F3' && find.open && !mod && !e.altKey) {
      e.preventDefault();
      step(e.shiftKey ? -1 : 1);
      return;
    }
    // find and replace in the editor; elsewhere Ctrl+F stays the browser's own find
    const inEditor = e.target instanceof Element && e.target.closest('.editorpane');
    const findKey = inEditor && findShortcut(keyInfo(e), IS_MAC);
    if (findKey) {
      e.preventDefault();
      openFind(findKey === 'replace');
      return;
    }
    // the quick switcher, anywhere on the page (the browser would print)
    if (quickOpenShortcut(keyInfo(e), IS_MAC)) {
      e.preventDefault();
      if (!$('quickDlg').open) openQuick();
      return;
    }
    if (!commandHeld(e, IS_MAC) || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === 's') {
      e.preventDefault();
      if (state.loc) openCommitDialog();
      else if (local?.handle) saveLocal();
      else saveAs(); // (or download(), without showSaveFilePicker)
    } else if (k === 'o') {
      e.preventDefault();
      openRepoDialog();
    }
  });
  addEventListener('popstate', route);
  // signing in or out in another tab (sessionStorage changes are not shared, so no event for them)
  auth.onchange = accountChanged;
  addEventListener('storage', (e) => { if (e.key === AUTH_KEY || e.key === null) auth.sync(); });
  addEventListener('hashchange', route);
  addEventListener('pagehide', () => {
    lifecycle.leaving = true;
    saveDraftNow();
    closeIdb();
  });
  // a phone may kill a page in the background without pagehide (switching apps, the tab
  // switcher), so the draft is stored the moment the page is hidden, not 400 ms later, and what
  // waits for a backup goes now. (A pasted image is written to IndexedDB as soon as it is
  // pasted: nothing waits for it.)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'hidden') return;
    saveDraftNow();
    backups.flush();
  });
  addEventListener('online', () => backups.kick());
  addEventListener('offline', showBackupStatus);
  // (pageshow: back from the back/forward cache; input: the user stayed after beforeunload)
  for (const ev of ['pageshow', 'keydown', 'pointerdown']) addEventListener(ev, () => { lifecycle.leaving = false; }, true);
  addEventListener('beforeunload', (e) => {
    lifecycle.leaving = true;
    saveDraftNow();
    // edits storage refused (or held back by a conflicting draft) would be lost, or a local
    // file's are not saved to it: ask first
    if (drafts.pending || localDirty()) e.preventDefault();
  });
  addEventListener('storage', onStorage);

  // tokens pasted before sign-in through GitHub existed
  const old = credStore.get(K.oldToken);
  if (old && !auth.creds) {
    try { credStore.remember = !!localStorage.getItem(K.oldToken); } catch { /* ignore */ }
    auth.usePat(old);
  }
  credStore.del(K.oldToken);

  // back from github.com, or signed in from before; then go wherever the address says
  await finishSignIn();
  if (auth.creds && !state.user) {
    try {
      await useCredentials();
    } catch (e) {
      if (!keepSignIn(e)) {
        auth.save(null);
        toast('Your GitHub sign-in has expired; please sign in again.');
      } else {
        // offline or rate-limited: carry on with what we have
        state.gh = new GitHub(auth);
      }
    }
  }
  showAccount();
  await route();
  updateStats();
  // files opened with the installed app, from the operating system (manifest "file_handlers"):
  // the launch's, now that the page is ready, and those of later launches, which come to this
  // same window (manifest "launch_handler": focus-existing)
  if (window.launchQueue?.setConsumer) {
    window.launchQueue.setConsumer((params) => {
      const pick = launchPick(params?.files);
      if (pick) openLocal({ handle: pick.handle }, pick.note);
    });
  }
  setTimeout(() => pruneKept().catch(() => {}), 10000);
}
