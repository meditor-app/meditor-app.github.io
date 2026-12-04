// The page: account, repository and file navigation, the editor, the preview, commits.
// The only module that touches the DOM.

import { renderMarkdown, sanitizeHtml, escapeHtml, isExternalLink, ID_PREFIX } from './markdown.js';
import {
  GitHub, GitHubError, MARKDOWN_EXT, bytesToBase64, base64ToBytes, recordCommit, encodeFile, decodeFile, PLAIN_FORMAT,
} from './github.js';
import { Auth, AUTH_KEY, credentialStore, keepSignIn, signInReturn } from './auth.js';
import { GITHUB_APP, buildLabel } from './config.js';
import {
  parseFragment, formatFragment, parseGitHubUrl, splitRefPath, resolveRef, githubUrl, rawUrl,
  dirname, basename, joinPath, addRecent, removeRecent, renameRecent, ago,
} from './links.js';
import {
  wrap, togglePrefix, orderedList, taskList, heading, link, codeBlock, table, rule, indent,
  continueList, toggleTask, countWords, indentUnit, newlineIndent, inCode, pasteLink, insertMarkdown,
  isSubstitution,
} from './edit.js';
import { markdownToPaste, mathMarkdown } from './htmlmd.js';
import { exportCss, exportTitle, exportBody, standaloneHtml, exportFileName } from './export.js';
import { formatTable, nextCell, tableEnter, addRow, removeRow, addColumn, removeColumn, inTable } from './table.js';
import { lineDiff, merge3, findConflicts, theirsLabel, draftLabel } from './diff.js';
import {
  findAll, matchFrom, matchBefore, replaceOne, replaceAll, escapeRegExp, MAX_MATCHES,
  anchorAfter, findShortcut, findOptionKey, shortcutText, commandHeld, quickOpenShortcut,
  findWordInLines, findWordInText, wordOrdinal,
} from './find.js';
import { retokenize, rangesByLine, lineHtml, syntaxFor } from './mdsyntax.js';
import { isMarkdown, isDeck, notTextKind, fileLanguage, newFilePath, MAX_TEXT_BYTES } from './filetypes.js';
import { renderDeck, deckLabels, jimbeamerOutline } from './jimbeamer.js';
import { proposeChange } from './fork.js';
import { proposeImagePath, imageMarkdown, referencedPaths, formatSize } from './images.js';
import {
  Drafts, newFileText, listDrafts, commitRows, commitMessage, baseProblem, commitList, shouldAskPersist,
} from './drafts.js';
import { loadLocation, latest, NotTextError } from './nav.js';
import {
  shouldKeepVersion, pruneVersions, moveVersions, pruneBin, newestFirst, describeKey, textSize, KEEP_VERSIONS,
} from './history.js';
import {
  exportData, exportName, parseImport, planImport, planSummary, applyImport, MAX_FILE, IMAGE_TYPES,
} from './transfer.js';
import { suggest, brokenLinks, headingAnchors } from './linkassist.js';
import { parseQuery, rankFiles, highlightHtml, outline, filterHeadings } from './quickopen.js';
import { Backups, backupRef, backupPolicy, warningText } from './backup.js';
import {
  LOCAL_TYPES, LOCAL_ACCEPT, localTitle, saveButton, changedOnDisk, launchPick, asHint, restoreRule, suggestedName, saveOptions, noSaveBackText,
} from './localfile.js';

const $ = (id) => document.getElementById(id);
const IS_MAC = /mac|iphone|ipad/i.test(navigator.userAgentData?.platform || navigator.platform || '');
/** What the shortcut functions of find.js look at in a key event. */
const keyInfo = (e) => ({
  key: e.key, code: e.code, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey, shiftKey: e.shiftKey,
  altGraph: !!e.getModifierState?.('AltGraph'),
});
const K = {
  oldToken: 'meditor:token',
  pending: 'meditor:signin',
  scratch: 'meditor:scratch',
  draft: 'meditor:draft:',
  persist: 'meditor:persist',
  panels: 'meditor:panels',
  prefs: 'meditor:prefs',
  recent: 'meditor:recent',
  repos: 'meditor:repos',
  local: 'meditor:local', // the scratchpad's file on this computer (localfile.js asHint)
};
const PIXEL = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';

const WELCOME = `# Welcome to meditor

This is the **scratchpad**: it lives only in this browser. Type on the left, see the page on
the right.

To edit a file on GitHub, choose **open repository…** above, pick a repository and a file,
edit, and **commit…** (\`Ctrl+S\`). You can commit straight to the branch or open a pull
request.

- Public repositories open without signing in.
- For private ones, and to commit, **sign in** (top right).
- Unsaved changes are kept in this browser as drafts, file by file, until you commit them.

## Markdown, quickly

| you type | you get |
| --- | --- |
| \`**bold**\`, \`*italic*\`, \`~~struck~~\` | **bold**, *italic*, ~~struck~~ |
| \`[a link](https://github.com)\` | [a link](https://github.com) |
| \`- [ ] a task\` | a box you can tick, here too |

- [x] write the README
- [ ] proof-read it

> [!TIP]
> \`Ctrl+B\`, \`Ctrl+I\`, \`Ctrl+K\` format the selection; \`Tab\` indents a list item;
> \`Enter\` continues a list.
`;

const store = {
  get(k, fallback = null) {
    try { const v = localStorage.getItem(k); return v === null ? fallback : JSON.parse(v); } catch { return fallback; }
  },
  /** False when storage refused it (private mode, or full). */
  set(k, v) {
    try { localStorage.setItem(k, JSON.stringify(v)); } catch { return false; }
    if (k.startsWith(K.draft)) draftStored(k);
    return true;
  },
  del(k) {
    try { localStorage.removeItem(k); } catch { /* ignore */ }
    if (k.startsWith(K.draft)) draftStored(k);
  },
};
/** A draft was stored or deleted, by this tab (its backup, if on, follows: see "backups"). */
let draftStored = () => {};

// The theme chosen with ◐ ('light' or 'dark'; null follows the system), kept in the prefs. It
// is set the moment this module runs, before boot() and, as a rule, before the page is first
// drawn (index.html loads main.js from <head>; the Content Security Policy allows no inline
// script that could do it sooner). app.css makes native controls follow it (color-scheme).
let theme = ((t) => (t === 'light' || t === 'dark' ? t : null))(store.get(K.prefs, {})?.theme);
if (theme) document.documentElement.dataset.theme = theme;

const drafts = new Drafts(store);

const state = {
  gh: new GitHub(null),
  user: null,
  repos: null,
  repo: null, // slimRepo of the open repository
  branches: [],
  tree: null, // { truncated, entries }
  open: new Set(), // expanded directories
  loc: null, // { owner, name, ref, path } of the open file, or null for the scratchpad
  doc: { base: '', sha: null, isNew: false },
  renderer: 'local', // how Markdown is rendered: 'local', 'github' or 'jimbeamer' (slides, or a document)
  deckRenderer: 'jimbeamer', // and a jimbeamer deck (each kind keeps the choice made for it)
  view: 'split', // what is shown: edit, split or preview
  wideView: 'split', // the view chosen on wider screens
  phoneView: 'edit', // and on a phone, which shows one panel at a time
  filesPref: true, // the file list shown beside the panels on wider screens
  mdOnly: false, // the file list shows only the Markdown files
  notText: new Map(), // repo path -> why it is not opened (binary, too large), found on opening
  sync: true,
  images: new Map(), // repo image path -> object URL (private repositories)
  pending: new Map(), // pasted images of the open document, not committed yet (see loadPending)
  loading: 0,
};

// The screen sizes at which the layout changes (app.css asks the same questions): narrow
// screens show the file list as a drawer, phones one panel at a time.
const narrow = matchMedia('(max-width: 900px), (max-height: 500px) and (max-width: 960px)');
const phone = matchMedia('(max-width: 640px)');

// ---------------------------------------------------------------- small helpers

let toastTimer;
/** A message for a moment; `action`: [label, fn], a button after it (an undo, say). */
function toast(html, ms = 4000, action = null) {
  const t = $('toast');
  t.innerHTML = html;
  if (action) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = action[0];
    b.addEventListener('click', () => {
      t.hidden = true;
      action[1]();
    });
    t.append(' ', b);
  }
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}

function status(text, kind = '') {
  const s = $('status');
  s.textContent = text;
  s.className = `status ${kind}`;
}

async function busy(label, fn) {
  state.loading++;
  status(label + '…');
  try {
    return await fn();
  } catch (e) {
    status(e.message || String(e), 'bad');
    throw e;
  } finally {
    state.loading--;
    if (!state.loading && $('status').textContent === label + '…') {
      status('');
      draftWarning(); // what is only in this tab, said again
    }
  }
}

/** The open document is Markdown (the scratchpad is): rendered beside its source, with the toolbar. */
const isMdDoc = () => !state.loc || isMarkdown(state.loc.path);

/** The open document's name: its path, or the local file's in the scratchpad (if any). */
const docName = () => (state.loc ? state.loc.path : local?.name ?? null);

/** The open document is a jimbeamer deck (filetypes.js isDeck: by its name or its text). */
const isDeckDoc = () => isMdDoc() && isDeck(docName(), src().value);

/** How the open document is rendered: the choice made for its kind (Markdown, or a deck). */
const renderer = () => (isDeckDoc() ? state.deckRenderer : state.renderer);

/** Remember `r` as the renderer of the open document's kind. */
function setRenderer(r) {
  if (isDeckDoc()) state.deckRenderer = r;
  else state.renderer = r;
}

const draftKey = (loc) => `${K.draft}${loc.owner}/${loc.name}@${loc.ref}:${loc.path}`;

// ---------------------------------------------------------------- account

const credStore = credentialStore(() => localStorage, () => sessionStorage);
const auth = new Auth(GITHUB_APP, credStore);
const installUrl = () => `https://github.com/apps/${GITHUB_APP.slug}/installations/new`;

/** Whoever the stored credentials say, checked with GitHub. */
async function useCredentials() {
  const gh = new GitHub(auth);
  state.user = await gh.user();
  state.gh = gh;
  // keep the cached repository list: it is checked against the user, and refreshed anyway
  state.repos = null;
  reposFresh = false;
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

function openSignin() {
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

function go(loc, replace = false) {
  const frag = loc ? formatFragment(loc) : '';
  const url = frag || location.pathname + location.search;
  if (replace) history.replaceState(null, '', url);
  else if (frag !== location.hash) history.pushState(null, '', url);
  route();
}

let routing = Promise.resolve();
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

function openScratch() {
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
function showFile(loc, file) {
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

const notTextKey = (loc) => `${loc.owner}/${loc.name}@${loc.ref}:${loc.path}`;

/**
 * Why the file at `path` is not opened in the editor, or '' when it is: `found` is what
 * opening it found ('binary', 'encoding', 'large'), else its name and `size` tell.
 */
function notTextReason(path, size, found) {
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

function when(t) {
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

/** The GitHub version (sha) the banner shows a merge with; null: it shows something else. */
let merging = null;

function showBanner(text, actions = [], kind = '') {
  const b = $('banner');
  b.dataset.kind = kind; // 'restored': a banner that asks nothing, which another may replace
  b.replaceChildren();
  const span = document.createElement('span');
  span.textContent = text;
  b.append(span);
  merging = null; // (a merge's banner says so again, after this)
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

function hideBanner() {
  $('banner').hidden = true;
  merging = null;
}

function showDoc() {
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

// ---------------------------------------------------------------- the editor

const src = () => $('src');

/** Replace the whole text (opening a file); `undoable` keeps it on the undo stack. */
function setText(text, undoable = false) {
  const ta = src();
  if (undoable) {
    applyEdit({ text, start: 0, end: 0 });
    return;
  }
  ta.value = text;
  lineTops = null;
  onTextChanged();
}

/** Apply an edit computed by edit.js through the browser, so Ctrl+Z can undo it. */
function applyEdit(r) {
  const ta = src();
  const old = ta.value;
  let p = 0;
  while (p < old.length && p < r.text.length && old[p] === r.text[p]) p++;
  let s = 0;
  while (s < old.length - p && s < r.text.length - p && old[old.length - 1 - s] === r.text[r.text.length - 1 - s]) s++;
  const ins = r.text.slice(p, r.text.length - s);
  ta.focus();
  ta.setSelectionRange(p, old.length - s);
  let ok = false;
  ownEdit = true; // not a substitution, whatever the selection
  try {
    ok = ins ? document.execCommand('insertText', false, ins) : (p === old.length - s || document.execCommand('delete'));
  } catch { ok = false; } finally { ownEdit = false; }
  if (!ok || ta.value !== r.text) {
    ta.value = r.text;
  }
  ta.setSelectionRange(r.start, r.end);
  drafts.edit();
  onTextChanged();
}

const sel = () => ({ text: src().value, start: src().selectionStart, end: src().selectionEnd });

// ---------------------------------------------------------------- autocorrect
//
// With *autocorrect* off, what is typed stays as typed: no smart quotes or dashes, no text
// replacements, no autocorrection (macOS above all; the Markdown and LaTeX they corrupt).
// The attributes stop what the browser honours them for (Chrome on macOS: all of it, through
// autocorrect="off"); the rest is cancelled as it arrives (isSubstitution, edit.js). Spelling
// is still underlined.

let ownEdit = false; // applyEdit is editing
const subst = {
  on: true, // substitutions allowed (the browser's and system's default)
  sel: [0, 0], // the selection last seen made by the user
  picked: false, // the context menu was opened since the user last typed
};

function applySubstitution() {
  const ta = src();
  if (subst.on) {
    ta.removeAttribute('autocorrect');
    ta.removeAttribute('writingsuggestions');
  } else {
    ta.setAttribute('autocorrect', 'off');
    ta.setAttribute('writingsuggestions', 'false');
  }
}

function initSubstitution() {
  const ta = src();
  const seen = () => { subst.sel = [ta.selectionStart, ta.selectionEnd]; };
  // what the user does to the selection; a substitution's selection comes with none of these
  ta.addEventListener('keydown', () => { subst.picked = false; seen(); });
  ta.addEventListener('input', seen);
  ta.addEventListener('pointerup', seen);
  ta.addEventListener('select', seen);
  ta.addEventListener('focus', seen);
  document.addEventListener('selectionchange', () => { if (document.activeElement === ta) seen(); });
  ta.addEventListener('contextmenu', () => { subst.picked = true; });
  ta.addEventListener('beforeinput', (e) => {
    if (subst.on || ownEdit) return;
    const [s, t] = [ta.selectionStart, ta.selectionEnd];
    if (!isSubstitution({
      inputType: e.inputType,
      data: e.data,
      composing: e.isComposing,
      replaced: ta.value.slice(s, t),
      chosen: s === subst.sel[0] && t === subst.sel[1],
      picked: subst.picked,
    })) return;
    e.preventDefault();
    // Chrome selected what it meant to replace, Safari may move the caret once it has given
    // up: back to where the user left it
    const [a, b] = subst.sel;
    const value = ta.value;
    ta.setSelectionRange(a, b);
    setTimeout(() => {
      if (ta.value === value && (ta.selectionStart !== a || ta.selectionEnd !== b)) ta.setSelectionRange(a, b);
    });
  });
  $('substitute').addEventListener('change', (e) => {
    subst.on = e.target.checked;
    savePrefs();
    applySubstitution();
  });
}

const COMMANDS = {
  bold: (s) => wrap(s, '**', '**', 'bold text'),
  italic: (s) => wrap(s, '*', '*', 'italic text'), // '_' does not work inside a word
  strike: (s) => wrap(s, '~~', '~~', 'struck text'),
  code: (s) => wrap(s, '`', '`', 'code'),
  h1: (s) => heading(s, 1),
  h2: (s) => heading(s, 2),
  h3: (s) => heading(s, 3),
  ul: (s) => togglePrefix(s, '- '),
  ol: (s) => orderedList(s),
  task: (s) => taskList(s),
  quote: (s) => togglePrefix(s, '> '),
  link: (s) => link(s),
  image: (s) => link(s, true),
  codeblock: (s) => codeBlock(s),
  table: (s) => table(s),
  rule: (s) => rule(s),
};

function command(name, button = null, viaKeyboard = false) {
  if (state.view === 'preview') setView(phone.matches ? 'edit' : 'split');
  // the table button, in a table: what to do with it
  if (name === 'table' && button && inTable(sel())) {
    openTableMenu(button, viaKeyboard);
    return;
  }
  applyEdit(COMMANDS[name](sel()));
}

const TABLE_ACTIONS = [
  ['format table', formatTable, 'pad the columns to their widest cell'],
  ['add row below', addRow, 'a new row under this one (Tab in the last cell, or Enter at the end of the last row, add one too)'],
  ['add column after', addColumn, 'a new column right of this one'],
  ['delete row', removeRow, 'remove this row (not the header)'],
  ['delete column', removeColumn, 'remove this column'],
];

function openTableMenu(button, viaKeyboard) {
  const s = sel();
  openMenu(button, TABLE_ACTIONS.map(([label, fn, title]) => ({
    label, title, disabled: !fn(s), run: () => { const r = fn(sel()); if (r) applyEdit(r); },
  })), viaKeyboard);
}

// ---------------------------------------------------------------- menus
//
// A small menu under a toolbar button (the table button in a table, download): its items are
// buttons. Arrows move between them, Esc or a click elsewhere closes it.

let menuFor = null;

/** Opens the menu of `items` ({label, title, disabled, run}) under `button`, or closes it if open. */
function openMenu(button, items, viaKeyboard = false) {
  const m = $('menu');
  if (menuFor === button && !m.hidden) {
    closeMenu();
    return;
  }
  closeMenu(false);
  m.replaceChildren(...items.map((it) => {
    const b = el('button', '', it.label);
    b.type = 'button';
    b.setAttribute('role', 'menuitem');
    if (it.title) b.title = it.title;
    b.disabled = !!it.disabled;
    b.addEventListener('mousedown', (e) => e.preventDefault()); // keep the editor's selection
    b.addEventListener('click', () => {
      closeMenu(false);
      it.run();
    });
    return b;
  }));
  m.hidden = false;
  menuFor = button;
  button.setAttribute('aria-expanded', 'true');
  const r = button.getBoundingClientRect();
  const w = m.offsetWidth;
  m.style.left = `${Math.max(8, Math.min(r.right - w, innerWidth - w - 8))}px`;
  m.style.top = `${Math.round(r.bottom + 4)}px`;
  if (viaKeyboard) m.querySelector('button:not(:disabled)')?.focus();
}

function closeMenu(refocus = true) {
  const m = $('menu');
  if (m.hidden) return;
  const had = m.contains(document.activeElement);
  m.hidden = true;
  m.replaceChildren();
  menuFor?.setAttribute('aria-expanded', 'false');
  if (refocus && had) menuFor?.focus();
  menuFor = null;
}

function onMenuKey(e) {
  const items = [...$('menu').querySelectorAll('button:not(:disabled)')];
  const i = items.indexOf(document.activeElement);
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    const n = items.length;
    items[(i + (e.key === 'ArrowDown' ? 1 : n - 1) + (i < 0 && e.key === 'ArrowUp' ? 1 : 0)) % n]?.focus();
  } else if (e.key === 'Home' || e.key === 'End') {
    e.preventDefault();
    items[e.key === 'Home' ? 0 : items.length - 1]?.focus();
  } else if (e.key === 'Escape') {
    e.preventDefault();
    closeMenu();
  } else if (e.key === 'Tab') closeMenu(false);
}

let draftTimer;
let renderTimer;
function onTextChanged() {
  lineTops = null;
  if (find.open) searchText(false);
  drawSource();
  updateDirty();
  updateStats();
  scheduleLinkCheck();
  if (merging) showMergeBanner();
  clearTimeout(draftTimer);
  draftTimer = setTimeout(saveDraftNow, 400);
  clearTimeout(renderTimer);
  if (!isMdDoc()) return;
  const big = src().value.length > 200000;
  renderTimer = setTimeout(() => renderPreview(), renderer() === 'github' ? 1200 : big ? 300 : 60);
}

/** Stores the text as a draft, if the user changed it in this tab (see drafts.js). */
function saveDraftNow() {
  clearTimeout(draftTimer);
  // the tree marks files with a draft: rebuilt only when that changes (it is costly, and
  // reopens directories the user closed)
  const key = drafts.key;
  const prev = key && store.get(key);
  const had = state.loc && prev !== null;
  const saved = drafts.save(src().value);
  if (state.loc && had !== (store.get(drafts.key) !== null)) {
    renderTree();
    if (!had) suggestBackup();
  }
  draftWarning();
  // what was stored before may be kept as an earlier version (see "draft history")
  if (saved.ok && saved.action !== 'keep') versionBeforeSave(key, asStored(prev));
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

async function keepStorage() {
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
async function showKeepState() {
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

async function askKeep() {
  const s = navigator.storage;
  let ok = false;
  try { ok = await s.persist(); } catch { /* refused */ }
  store.set(K.persist, { at: Date.now(), app: installedApp() });
  await showKeepState();
  if (!ok) toast('The browser did not agree to keep them (Chrome decides by how much you use the site; installing meditor as an app helps).', 8000);
}

// Text that could not be stored stays in this tab; say so for as long as it is the case,
// whichever document is open (the page also asks before it is closed).
const DRAFT_WARN = {
  full: () => 'This browser’s storage is full: your changes are not kept as a draft. Commit or download them before you leave.',
  held: () => 'Your changes are not kept as a draft until you restore or discard the older one above.',
  other: () => {
    const names = [...drafts.memory.keys()].filter((k) => k !== drafts.key)
      .map((k) => (k === K.scratch ? 'the scratchpad' : k.slice(k.indexOf(':', K.draft.length) + 1)));
    return `Your changes to ${names.join(', ')} are only in this tab: they could not be kept as a draft. Open ${names.length > 1 ? 'them' : 'it'} again to commit or download them before you leave.`;
  },
};
let draftWarned = '';
function draftWarning() {
  const why = drafts.unstored;
  if (why) status((draftWarned = DRAFT_WARN[why]()), 'bad');
  else if (draftWarned && $('status').textContent === draftWarned) status('');
  if (!why) draftWarned = '';
}

/** Another tab stored a draft: show it in the file list, and offer it if it is of this document. */
function onStorage(e) {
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
  const d = drafts.incoming(e.key, v, src().value);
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

const isDirty = () => !!state.loc && (state.doc.isNew || src().value !== state.doc.base);

function updateDirty() {
  const was = $('dirty').hidden;
  $('dirty').hidden = !isDirty() && !localDirty();
  // the save button's tooltip says whether there is anything to save
  if (local && was !== $('dirty').hidden) updateCommitButton();
}

function updateStats() {
  const ta = src();
  const text = ta.value;
  const before = text.slice(0, ta.selectionStart);
  const line = before.split('\n').length;
  const col = ta.selectionStart - before.lastIndexOf('\n');
  const words = isMdDoc() ? `${countWords(text).toLocaleString()} words · ` : '';
  $('stats').textContent = `Ln ${line}, Col ${col} · ${words}${text.split('\n').length.toLocaleString()} lines`;
}

function updateCommitButton() {
  const b = $('commit');
  const loc = state.loc;
  // a local file in the scratchpad: the button saves it back (see "local files")
  const save = !loc && saveButton(local, localDirty());
  b.textContent = save ? save.label : 'commit…';
  if (save) {
    b.disabled = false;
    b.title = shortcutText(save.title, IS_MAC);
    return;
  }
  b.disabled = !loc;
  b.title = shortcutText(!loc ? `open a file from a repository to commit it (Ctrl+S ${hasSavePicker() ? 'saves the scratchpad as a file' : 'downloads the scratchpad'})`
    : !state.user ? 'sign in to commit'
      : canFork() ? 'you cannot push here: propose this change through a fork (Ctrl+S)'
        : 'commit this file to GitHub (Ctrl+S)', IS_MAC);
}

/** The user cannot push to the open repository, but can fork it and propose the change. */
const canFork = () => !!state.user && !!state.repo && !state.repo.canPush
  && state.user.login.toLowerCase() !== state.repo.owner.toLowerCase();

function onKeyDown(e) {
  if (suggestKey(e)) return;
  const ta = src();
  const mod = e.ctrlKey || e.metaKey;
  const md = isMdDoc();
  // Ctrl+Shift+V (⌘⇧V): the paste that follows is plain text, as it was
  if (mod && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'v') {
    plainPaste = true;
    setTimeout(() => { plainPaste = false; }, 500);
  }
  if (md && commandHeld(e, IS_MAC) && !e.altKey) {
    const k = e.key.toLowerCase();
    const map = { b: 'bold', i: 'italic', k: 'link', e: 'code', 1: 'h1', 2: 'h2', 3: 'h3' };
    if (map[k] && !e.shiftKey) {
      e.preventDefault();
      command(map[k]);
      return;
    }
  }
  if (e.key === 'Escape' && find.open && !e.isComposing) {
    e.preventDefault();
    closeFind();
    return;
  }
  if (e.key === 'Tab' && !mod && !e.altKey) {
    e.preventDefault();
    // in a table: to the next (previous) cell, unless several lines are selected
    const s = sel();
    const cell = md && !s.text.slice(s.start, s.end).includes('\n') ? nextCell(s, e.shiftKey) : null;
    applyEdit(cell || indent(s, e.shiftKey, md ? null : indentUnit(ta.value, fileLanguage(state.loc.path) === 'make')));
    return;
  }
  if (e.key === 'Enter' && !mod && !e.shiftKey && !e.altKey && !e.isComposing) {
    const r = md ? tableEnter(sel()) || continueList(sel()) : newlineIndent(sel());
    if (r) {
      e.preventDefault();
      applyEdit(r);
      // keep the new line in view
      if (ta.selectionEnd === ta.value.length) ta.scrollTop = ta.scrollHeight;
    }
  }
}

// ---------------------------------------------------------------- highlighting
//
// The textarea's own text is transparent (its caret and selection are not); under it lies a
// copy of the text, one div per line, coloured by mdsyntax.js (Markdown) or highlight.js
// (code, by the file's language: see filetypes.js) and laid out exactly alike:
// same font, padding, wrapping and width, and moved with the textarea's scroll. Find
// matches are marked in the same copy, so it is also shown, uncoloured and under visible
// text, while the find bar is open with highlighting off. An edit re-tokenizes only the
// lines it touched, and those after it whose state it changed (an opened code fence).

const hl = {
  on: true,
  mode: '', // 'colour', 'plain' (find matches only) or '' (not shown)
  syntax: null, // the tokenizer (mdsyntax.js, syntaxFor) the colours are from
  lines: [], // the text drawn, by line
  states: [], // states[i]: the tokenizer's state before line i
  tokens: [],
  marks: [], // per line: the find marks drawn on it, as a string
  marked: 0, // lines with find marks
  els: [], // the lines' divs
};

// The lines' divs are grouped in blocks of CHUNK, so that the browser lays out again only
// the block an edit touched, not a container of thousands of lines. Blocks are not
// rebalanced as lines come and go; a full draw evens them out.
const CHUNK = 64;
const ZWSP = '\u200b'; // gives an empty line its height

/** Bring the highlighted copy up to date with the text and the find matches. */
function drawSource() {
  // the file's language, by its name, or a script's by its #! line; plain text has none
  const text = src().value;
  const nl = text.indexOf('\n');
  let lang = state.loc ? fileLanguage(state.loc.path, text.slice(0, nl < 0 ? 200 : Math.min(nl, 200))) : 'markdown';
  if (lang === 'markdown' && isDeck(docName(), text)) lang = 'jimbeamer';
  const syntax = syntaxFor(lang);
  if (syntax !== hl.syntax) {
    hl.syntax = syntax;
    hl.lines = []; // all again
  }
  const want = hl.on && syntax ? 'colour' : find.open ? 'plain' : '';
  const box = $('srcHlText');
  if (want !== hl.mode) {
    hl.mode = want;
    hl.lines = [];
    $('srcWrap').classList.toggle('coloured', want === 'colour');
    $('srcHl').hidden = !want;
    if (!want) {
      box.replaceChildren();
      hl.els = [];
    } else {
      fitHl();
      scrollHl();
    }
  }
  // (and no reading of the textarea's layout from here on: that would lay it out again
  // at every keystroke; its scroll events keep the copy in place)
  if (!want) return;
  const lines = text.split('\n');
  const marks = find.open && find.matches.length
    ? rangesByLine(lines, find.matches, (k) => (k === find.cur ? 'hit cur' : 'hit')) : null;
  const colour = want === 'colour';
  const markKey = (i) => marks?.get(i)?.map((m) => m.join(',')).join(';') || '';
  const draw = (i) => {
    hl.marks[i] = markKey(i);
    hl.els[i].innerHTML = lineHtml(lines[i], colour ? hl.tokens[i] : [], marks?.get(i)) || ZWSP;
  };

  // the lines that changed: [a, newEnd) now, [a, oldEnd) before
  const old = hl.lines;
  const n = lines.length;
  let a = 0;
  while (a < n && a < old.length && lines[a] === old[a]) a++;
  let b = 0;
  while (b < n - a && b < old.length - a && lines[n - 1 - b] === old[old.length - 1 - b]) b++;
  const newEnd = n - b;
  const oldEnd = old.length - b;
  hl.lines = lines;

  // all at once: one innerHTML is much faster than hundreds of lines one by one
  const drawAll = () => {
    let st = syntax?.start;
    hl.states = [st];
    hl.tokens = [];
    hl.marks = [];
    hl.marked = 0;
    const html = [];
    for (let i = 0; i < n; i++) {
      if (colour) {
        const r = syntax.line(lines[i], st, lines[i + 1]);
        hl.tokens[i] = r.tokens;
        st = r.state;
        hl.states.push(st);
      }
      hl.marks[i] = markKey(i);
      if (hl.marks[i]) hl.marked++;
      if (i % CHUNK === 0) html.push(i ? '</div><div>' : '<div>');
      html.push(`<div>${lineHtml(lines[i], colour ? hl.tokens[i] : [], marks?.get(i)) || ZWSP}</div>`);
    }
    box.innerHTML = html.join('') + '</div>';
    hl.els = [...box.querySelectorAll(':scope > div > div')];
  };
  const MANY = 300;
  if (!old.length || newEnd - a > MANY) {
    // opening a file, a large paste
    drawAll();
    return;
  }

  const fresh = newEnd - a;
  hl.marks.splice(a, oldEnd - a, ...new Array(fresh).fill(null));
  const added = Array.from({ length: fresh }, () => document.createElement('div'));
  const removed = hl.els.splice(a, oldEnd - a, ...added);
  for (const el of removed) el.remove();
  if (a > 0) hl.els[a - 1].after(...added);
  else if (hl.els[fresh]) hl.els[fresh].before(...added);
  else (box.firstElementChild || box.appendChild(document.createElement('div'))).append(...added);

  if (colour) {
    // the lines whose colours may have changed; if that is far (a code fence opened above
    // the rest of the document), everything again
    const end = retokenize(lines, hl.tokens, hl.states, a, oldEnd, newEnd, MANY, syntax);
    if (end < 0) {
      drawAll();
      return;
    }
    for (let i = Math.max(0, a - 1); i < end; i++) draw(i);
  } else {
    for (let i = a; i < newEnd; i++) draw(i);
  }

  // find marks that came, went or moved
  if (marks || hl.marked) {
    hl.marked = 0;
    for (let i = 0; i < n; i++) {
      const k = markKey(i);
      if (k !== hl.marks[i]) draw(i);
      if (k) hl.marked++;
    }
  }
}

/** The copy is as wide and high as the textarea's inside (without its scrollbar). */
function fitHl() {
  if (!hl.mode) return;
  const ta = src();
  const s = $('srcHl').style;
  s.width = `${ta.clientWidth}px`;
  s.height = `${ta.clientHeight}px`;
}

function scrollHl() {
  if (!hl.mode) return;
  const ta = src();
  $('srcHlText').style.transform = `translate(${-ta.scrollLeft}px, ${-ta.scrollTop}px)`;
}

// ---------------------------------------------------------------- link completion
//
// In a Markdown document, typing a link's destination (after '](', '![…](', '[x]: ', or in an
// <img src>) lists the repository's paths there, relative to the file, and after '#' the
// anchors of its headings (linkassist.js). The list sits under the caret; Up/Down choose,
// Enter or Tab take one, Esc closes it, and Ctrl+Space asks for it. Taking a suggestion is an
// edit like any other (Ctrl+Z undoes it); taking a directory goes on inside it. While it is
// closed, Enter and Tab do what they always do.

const sugg = { open: false, start: 0, end: 0, items: [], cur: 0, busy: false };

/** The headings of another Markdown file of the branch, if this browser has its text (a draft). */
function headingsOf(path) {
  const loc = state.loc;
  if (!loc) return null;
  const d = store.get(draftKey({ ...loc, path }));
  return d && typeof d.text === 'string' ? headingAnchors(d.text) : null;
}

/** Shows (or updates, or closes) the suggestions for the caret, as it is in a link being typed or not. */
function refreshSuggest() {
  const ta = src();
  if (!isMdDoc() || ta.selectionStart !== ta.selectionEnd || document.activeElement !== ta) {
    closeSuggest();
    return;
  }
  const loc = state.loc;
  const tree = loc && state.tree && state.tree.ref === loc.ref ? state.tree.entries : null;
  // the debounced check's headings of this document are fresh enough, and spare a render per keystroke
  const headings = linkCheck.doc === docId() ? linkCheck.headings : null;
  const s = suggest(ta.value, ta.selectionStart, { docPath: loc?.path ?? null, entries: tree, headingsOf, headings });
  if (!s) {
    closeSuggest();
    return;
  }
  const keep = sugg.open && sugg.items[sugg.cur]?.value;
  Object.assign(sugg, { open: true, start: s.start, end: s.end, items: s.items.slice(0, 60) });
  sugg.cur = Math.max(0, sugg.items.findIndex((it) => it.value === keep));
  const list = $('suggest');
  list.replaceChildren(...sugg.items.map((it, i) => {
    const li = document.createElement('li');
    li.id = `suggest-${i}`;
    li.setAttribute('role', 'option');
    if (it.dir) li.className = 'dir';
    const nm = document.createElement('span');
    nm.className = 'nm';
    nm.textContent = it.label;
    li.append(nm);
    if (it.detail) {
      const d = document.createElement('span');
      d.className = 'detail';
      d.textContent = it.detail;
      li.append(d);
    }
    return li;
  }));
  list.hidden = false;
  ta.setAttribute('aria-expanded', 'true');
  markSuggest();
  placeSuggest();
}

function closeSuggest() {
  if (!sugg.open) return;
  sugg.open = false;
  sugg.items = [];
  $('suggest').hidden = true;
  $('suggest').replaceChildren();
  const ta = src();
  ta.setAttribute('aria-expanded', 'false');
  ta.removeAttribute('aria-activedescendant');
}

function markSuggest() {
  const list = $('suggest');
  for (const li of list.children) li.setAttribute('aria-selected', String(li.id === `suggest-${sugg.cur}`));
  const li = list.children[sugg.cur];
  if (!li) return;
  src().setAttribute('aria-activedescendant', li.id);
  if (li.offsetTop < list.scrollTop) list.scrollTop = li.offsetTop;
  else if (li.offsetTop + li.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = li.offsetTop + li.offsetHeight - list.clientHeight;
}

/**
 * Puts the list under the caret, or above it if there is no room below. The caret's line is
 * where the highlighted copy drew it (or the hidden mirror's measure, with highlighting off);
 * where in that line, the mirror tells from the line's text up to the caret.
 */
function placeSuggest() {
  if (!sugg.open) return;
  const ta = src();
  const list = $('suggest');
  const text = ta.value;
  const pos = ta.selectionStart;
  const ls = text.lastIndexOf('\n', pos - 1) + 1;
  let line = 0;
  for (let i = text.indexOf('\n'); i >= 0 && i < ls; i = text.indexOf('\n', i + 1)) line++;
  const pad = prepareMirror();
  const el = hl.mode && hl.els[line];
  const lineTop = el ? el.offsetTop : measureLines()[line] ?? pad;
  const row = document.createElement('div');
  const mark = document.createElement('span');
  mark.textContent = '​';
  row.append(document.createTextNode(text.slice(ls, pos)), mark);
  mirror.replaceChildren(row);
  const x = mark.offsetLeft - ta.scrollLeft;
  const y = lineTop + (mark.offsetTop - row.offsetTop) - ta.scrollTop;
  const lh = mark.offsetHeight || parseFloat(getComputedStyle(ta).lineHeight) || 20;
  mirror.replaceChildren();
  const box = $('srcWrap');
  const w = list.offsetWidth;
  const h = list.offsetHeight;
  list.style.left = `${Math.max(4, Math.min(x, box.clientWidth - w - 4))}px`;
  const below = y + lh + 2;
  list.style.top = `${below + h > box.clientHeight && y - h - 2 > 0 ? y - h - 2 : below}px`;
}

/** Takes the suggestion `i`: an edit through applyEdit, so that Ctrl+Z undoes it. */
function acceptSuggest(i = sugg.cur) {
  const it = sugg.items[i];
  if (!it) return;
  const t = src().value;
  const caret = sugg.start + it.value.length;
  sugg.busy = true;
  try {
    applyEdit({ text: t.slice(0, sugg.start) + it.value + t.slice(sugg.end), start: caret, end: caret });
  } finally {
    sugg.busy = false;
  }
  if (it.dir) refreshSuggest();
  else closeSuggest();
}

/** The keys of an open list; true if the key was its. */
function suggestKey(e) {
  if (e.key === ' ' && e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && isMdDoc()) {
    e.preventDefault();
    refreshSuggest();
    return true;
  }
  if (!sugg.open || e.isComposing || e.altKey || e.ctrlKey || e.metaKey) return false;
  const n = sugg.items.length;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    sugg.cur = (sugg.cur + (e.key === 'ArrowDown' ? 1 : -1) + n) % n;
    markSuggest();
  } else if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey) {
    acceptSuggest();
  } else if (e.key === 'Escape') {
    closeSuggest();
  } else {
    return false;
  }
  e.preventDefault();
  return true;
}

function initSuggest() {
  const ta = src();
  const list = $('suggest');
  ta.addEventListener('input', () => {
    if (!sugg.busy) refreshSuggest();
  });
  ta.addEventListener('blur', closeSuggest);
  // the caret moved away (or along) without typing
  ta.addEventListener('click', () => { if (sugg.open) refreshSuggest(); });
  ta.addEventListener('keyup', (e) => {
    if (sugg.open && /^(ArrowLeft|ArrowRight|Home|End|PageUp|PageDown)$/.test(e.key)) refreshSuggest();
  });
  ta.addEventListener('scroll', placeSuggest, { passive: true });
  // a press on the list must not take the focus from the text (which would close it)
  list.addEventListener('mousedown', (e) => e.preventDefault());
  list.addEventListener('click', (e) => {
    const li = e.target.closest('li[role="option"]');
    if (li) acceptSuggest(+li.id.slice('suggest-'.length));
  });
}

// ---------------------------------------------------------------- broken links
//
// The relative links and images of a Markdown document that lead to no file of the branch,
// and the '#anchors' to no heading of it, are counted in the status bar (linkassist.js); a
// click there goes to the next one. Checked a moment after typing stops, not at every key.

const linkCheck = { timer: 0, doc: null, headings: null, broken: [] };
const docId = () => (state.loc ? draftKey(state.loc) : K.scratch);

function scheduleLinkCheck() {
  clearTimeout(linkCheck.timer);
  if (!isMdDoc()) {
    linkCheck.doc = null;
    linkCheck.broken = [];
    showBrokenLinks();
    return;
  }
  linkCheck.timer = setTimeout(runLinkCheck, src().value.length > 200000 ? 2500 : 700);
}

function runLinkCheck() {
  clearTimeout(linkCheck.timer);
  if (!isMdDoc()) return;
  const text = src().value;
  const loc = state.loc;
  // only a whole tree tells that a file is not there
  const entries = loc && state.tree && state.tree.ref === loc.ref && !state.tree.truncated ? state.tree.entries : null;
  try {
    const labels = isDeckDoc() ? deckLabels(text) : null;
    linkCheck.broken = brokenLinks(text, loc?.path ?? null, entries, { known: new Set(state.pending.keys()), labels });
    // (in a deck, the frames' labels are the anchors)
    linkCheck.headings = labels ? [...labels].map((slug) => ({ slug, text: slug, level: 1, line: 0 })) : headingAnchors(text);
    linkCheck.doc = docId();
  } catch {
    linkCheck.broken = [];
    linkCheck.doc = null;
  }
  showBrokenLinks();
  // the tree may still be on its way
  if (loc && !state.tree) linkCheck.timer = setTimeout(runLinkCheck, 3000);
}

function showBrokenLinks() {
  const b = $('brokenLinks');
  const list = linkCheck.broken;
  b.hidden = !list.length;
  if (!list.length) return;
  const n = list.length;
  b.textContent = `${n} broken link${n > 1 ? 's' : ''}`;
  const shown = list.slice(0, 8).map((l) => `line ${l.line + 1}: ${l.url}`).join('\n');
  b.title = `Links and images that lead to no file of this branch, or to no heading of this file; click to go to the next.\n${shown}${n > 8 ? '\n…' : ''}`;
}

/** Selects the next broken link after the caret (from the top after the last one). */
function nextBrokenLink() {
  const list = linkCheck.broken;
  if (!list.length) return;
  const ta = src();
  const text = ta.value;
  const starts = [0];
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  // the URL on its line (the line's start if it is written otherwise there)
  const where = (l) => {
    const from = starts[l.line] ?? 0;
    const end = l.line + 1 < starts.length ? starts[l.line + 1] - 1 : text.length;
    const p = text.slice(from, end).indexOf(l.url);
    return p < 0 ? { start: from, end: from } : { start: from + p, end: from + p + l.url.length };
  };
  const at = list.map((l) => ({ l, ...where(l) })).sort((x, y) => x.start - y.start);
  const c = ta.selectionStart;
  // after the caret, or at it unless it is the one already selected
  const hit = at.find((x) => x.start > c || (x.start === c && ta.selectionEnd === c)) || at[0];
  const pick = hit.l;
  if (state.view === 'preview') setView(phone.matches ? 'edit' : 'split');
  ta.focus();
  ta.setSelectionRange(hit.start, hit.end);
  const top = measureLines()[pick.line] ?? 0;
  if (top < ta.scrollTop + 4 || top > ta.scrollTop + ta.clientHeight - 30) ta.scrollTop = Math.max(0, top - ta.clientHeight / 3);
  updateStats();
  const k = at.indexOf(hit) + 1;
  status(`Broken link ${k} of ${list.length}, line ${pick.line + 1}: ${pick.why === 'anchor' ? `no heading here has the anchor of “${pick.url}”` : `no file “${pick.url}” in this branch`}.`, 'warn');
}

// ---------------------------------------------------------------- find and replace
//
// Ctrl+F (Ctrl+H with replace; ⌘F, ⌥⌘F on macOS) in the editor opens a bar above the
// text. The matches are found by find.js; the current one is selected in the textarea, and
// all of them are marked in the highlighted copy, which also tells where the current one
// is drawn.

const find = {
  open: false,
  opts: { caseSensitive: false, wholeWord: false, regex: false },
  matches: [],
  cur: -1, // index of the current match, or -1 when the selection is on none
  capped: false,
  error: '',
  anchor: 0, // where a changed query looks for its first match from
};

function openFind(replace) {
  const ta = src();
  const input = $('findInput');
  if (state.view === 'preview') setView(phone.matches ? 'edit' : 'split');
  // the selected text becomes the query, unless it is the current match already
  const s = ta.value.slice(ta.selectionStart, ta.selectionEnd);
  const m = find.open && find.matches[find.cur];
  const onMatch = m && m.start === ta.selectionStart && m.end === ta.selectionEnd;
  if (s && !s.includes('\n') && s.length <= 200 && !onMatch) input.value = find.opts.regex ? escapeRegExp(s) : s;
  find.anchor = ta.selectionStart;
  if (!find.open) {
    find.open = true;
    $('findBar').hidden = false;
    showReplace(replace);
    lineTops = null;
  } else if (replace) showReplace(true);
  const to = replace && input.value ? $('replaceInput') : input;
  to.focus();
  to.select();
  searchText(true);
  drawSource();
  reveal();
}

function closeFind() {
  if (!find.open) return;
  find.open = false;
  find.matches = [];
  find.cur = -1;
  $('findBar').hidden = true;
  lineTops = null;
  drawSource();
  src().focus();
}

function showReplace(on) {
  $('replaceRow').hidden = !on;
  $('replaceToggle').setAttribute('aria-expanded', String(on));
}

/** Find the matches again; `jump` makes the first one from the anchor current and selects it. */
function searchText(jump) {
  const ta = src();
  const r = findAll(ta.value, $('findInput').value, find.opts);
  find.matches = r.matches;
  find.capped = r.capped;
  find.error = r.error;
  if (jump) {
    find.cur = matchFrom(find.matches, find.anchor);
    if (find.cur >= 0) select();
  } else {
    // still on a match if the selection is exactly one
    const i = matchFrom(find.matches, ta.selectionStart);
    const m = find.matches[i];
    find.cur = m && m.start === ta.selectionStart && m.end === ta.selectionEnd ? i : -1;
  }
  showCount();
}

function select() {
  const m = find.matches[find.cur];
  src().setSelectionRange(m.start, m.end);
  updateStats();
}

function showCount() {
  const c = $('findCount');
  const q = $('findInput').value;
  const n = find.matches.length;
  const total = find.capped ? `${MAX_MATCHES.toLocaleString()}+` : n.toLocaleString();
  c.textContent = find.error || !q ? find.error
    : !n ? 'no matches'
      : find.cur >= 0 ? `${(find.cur + 1).toLocaleString()} of ${total}` : `${total} found`;
  c.title = find.error ? `not a valid regular expression: ${find.error}` : '';
  const bad = !!find.error || (!!q && !n);
  c.classList.toggle('bad', bad);
  $('findInput').classList.toggle('bad', bad);
  for (const id of ['findPrev', 'findNext', 'replaceOne', 'replaceAll']) $(id).disabled = !n;
}

/** Scroll the textarea so that the current match is in view, if it is not. */
function reveal() {
  const m = find.matches[find.cur];
  if (!m) return;
  const ta = src();
  // the highlighted copy is laid out like the textarea, so its mark is where the match is
  // drawn, wrapping included; an empty match has no mark, but its line's top will do
  const el = $('srcHlText').querySelector('.cur');
  let top;
  let bottom;
  if (el) {
    top = el.offsetTop;
    bottom = top + el.offsetHeight;
  } else {
    const tops = measureLines();
    const line = ta.value.slice(0, m.start).split('\n').length - 1;
    top = tops[line];
    bottom = tops[line + 1];
  }
  const view = ta.clientHeight;
  if (top < ta.scrollTop + 4 || bottom > ta.scrollTop + view - 4) ta.scrollTop = Math.max(0, top - view / 3);
}

/** To the next (1) or previous (-1) match, from the current one or from the selection. */
function step(dir) {
  const n = find.matches.length;
  if (!n) return;
  const ta = src();
  const m = find.matches[find.cur];
  const on = m && m.start === ta.selectionStart && m.end === ta.selectionEnd;
  find.cur = on ? (find.cur + dir + n) % n
    : dir > 0 ? matchFrom(find.matches, ta.selectionEnd) : matchBefore(find.matches, ta.selectionStart);
  find.anchor = find.matches[find.cur].start;
  select();
  showCount();
  drawSource();
  reveal();
}

function replaceCurrent() {
  const ta = src();
  const m = find.matches[find.cur];
  if (!m || m.start !== ta.selectionStart || m.end !== ta.selectionEnd) {
    step(1);
    return;
  }
  const r = replaceOne(ta.value, m, $('findInput').value, $('replaceInput').value, find.opts);
  if (r) {
    find.anchor = anchorAfter(r, m);
    applyEdit({ text: r.text, start: r.end, end: r.end });
  }
  searchText(true);
  drawSource();
  reveal();
  $('replaceInput').focus();
}

function replaceEvery() {
  const ta = src();
  const r = replaceAll(ta.value, $('findInput').value, $('replaceInput').value, find.opts);
  if (!r.count) return;
  // one edit, so one Ctrl+Z undoes it
  applyEdit({ text: r.text, start: r.first, end: r.first });
  status(`Replaced ${r.count.toLocaleString()} ${r.count === 1 ? 'match' : 'matches'}.`);
  $('replaceInput').focus();
}

function initFind() {
  const input = $('findInput');
  // every tooltip's shortcuts as on macOS, when on it (⌘B, not Ctrl+B: ⌃B moves the caret)
  for (const el of document.querySelectorAll('[title]')) el.title = shortcutText(el.title, IS_MAC);
  input.addEventListener('input', () => {
    searchText(true);
    drawSource();
    reveal();
  });
  for (const b of document.querySelectorAll('[data-find-opt]')) {
    b.addEventListener('click', () => {
      const o = b.dataset.findOpt;
      find.opts[o] = !find.opts[o];
      b.setAttribute('aria-pressed', String(find.opts[o]));
      searchText(true);
      drawSource();
      reveal();
    });
  }
  // the buttons leave the focus where it was (the find field, or the text)
  for (const b of $('findBar').querySelectorAll('button')) b.addEventListener('mousedown', (e) => e.preventDefault());
  $('findNext').addEventListener('click', () => step(1));
  $('findPrev').addEventListener('click', () => step(-1));
  $('findClose').addEventListener('click', closeFind);
  $('replaceToggle').addEventListener('click', () => {
    showReplace($('replaceRow').hidden);
    if (!$('replaceRow').hidden) $('replaceInput').focus();
  });
  $('replaceOne').addEventListener('click', replaceCurrent);
  $('replaceAll').addEventListener('click', replaceEvery);
  $('findOpen').addEventListener('click', () => openFind(false));
  $('findBar').addEventListener('keydown', (e) => {
    const mod = commandHeld(e, IS_MAC);
    if (e.key === 'Escape') {
      e.preventDefault();
      closeFind();
      return;
    }
    const opt = findOptionKey(keyInfo(e), IS_MAC);
    if (opt) {
      e.preventDefault();
      $('findBar').querySelector(`[data-find-opt="${opt}"]`).click();
      return;
    }
    if (e.key !== 'Enter' || e.isComposing) return;
    if (e.target === input) {
      e.preventDefault();
      step(e.shiftKey ? -1 : 1);
    } else if (e.target === $('replaceInput')) {
      e.preventDefault();
      if (mod) replaceEvery();
      else replaceCurrent();
    }
  });
}

// ---------------------------------------------------------------- pasted images
//
// An image pasted or dropped into the source goes next to the document (see images.js): its
// link is inserted at once, the preview shows it from an object URL, and it is committed with
// the document, in the same commit. Until then it is kept with the draft, in IndexedDB (local
// storage holds strings, and too few of them for images), under the draft's key. Images whose
// link is gone by the time of the commit are left out, and forgotten.

// The database also keeps the drafts' earlier versions and the bin (see "draft history"):
// version 2 added their stores; and the scratchpad's file on this computer (see "local
// files"): version 3 added its store. An upgrade only adds the stores that are missing, so
// that what is there stays. A tab of an older version holding the database open lets go of
// it (onversionchange), and its later opens fail (VersionError) until it is reloaded.
const IDB = { name: 'meditor', version: 3, store: 'images', versions: 'versions', bin: 'bin', files: 'files' };
// The database is never first opened while the page is being left (`leaving`): an open
// started in beforeunload (the draft saved there keeps the text before it as a version) may
// never complete, and in Chrome it then leaves IndexedDB stuck for the whole browser session
// (seen on GitHub's CI runners: every later open, in every page, waits forever). So what needs
// it then does without (a version), and an open that hangs anyway fails after IDB_TIMEOUT
// rather than hang what waits for it (a commit reads the drafts' images from it); the next
// call tries again.
//
// Nor may a page go into the back/forward cache with an open still under way (begun just
// before the user left, its upgrade not yet started: a cold first open can take a while):
// Chrome freezes the page with it, the upgrade it then gets can never run, and every later
// open of the database, in every page of the site, waits behind it for as long as that page
// stays cached. So while its open is under way a page listens on IDB_CHANNEL, and every open
// first says so there: Chrome evicts a cached page whose channel gets a message, and with it
// its open.
const IDB_TIMEOUT = 8000;
const IDB_CHANNEL = 'meditor:idb-open';
let idb = null;
let idbUpgrade = null; // the upgrade this page has under way: aborted when the page is left
let leaving = false; // beforeunload or pagehide came, and no sign since that the user stayed

function openIdb() {
  if (!idb && leaving) return Promise.reject(new Error('the page is being left'));
  if (!idb) {
    const p = new Promise((resolve, reject) => {
      let req;
      let channel = null;
      try {
        const c = new BroadcastChannel(IDB_CHANNEL);
        c.postMessage('open');
        c.close();
        channel = new BroadcastChannel(IDB_CHANNEL);
        channel.onmessage = () => {}; // (only to be evicted by: it is never read)
      } catch { /* no BroadcastChannel */ }
      const opened = () => { channel?.close(); channel = null; };
      try { req = indexedDB.open(IDB.name, IDB.version); } catch (e) { opened(); reject(e); return; }
      const timer = setTimeout(() => {
        reject(new Error('this browser’s storage (IndexedDB) does not answer'));
        // should it answer after all, that connection is not kept: the next call opens anew
        req.addEventListener('success', () => req.result.close());
      }, IDB_TIMEOUT);
      req.onupgradeneeded = () => {
        idbUpgrade = req.transaction;
        idbUpgrade.addEventListener('complete', () => { idbUpgrade = null; });
        idbUpgrade.addEventListener('abort', () => { idbUpgrade = null; });
        const db = req.result;
        const has = (n) => db.objectStoreNames.contains(n);
        if (!has(IDB.store)) db.createObjectStore(IDB.store, { keyPath: 'id' }).createIndex('doc', 'doc');
        if (!has(IDB.versions)) db.createObjectStore(IDB.versions, { keyPath: 'id', autoIncrement: true }).createIndex('key', 'key');
        if (!has(IDB.bin)) db.createObjectStore(IDB.bin, { keyPath: 'id', autoIncrement: true }).createIndex('key', 'key');
        if (!has(IDB.files)) db.createObjectStore(IDB.files);
      };
      req.onsuccess = () => {
        opened();
        clearTimeout(timer);
        const db = req.result;
        // a newer meditor in another tab upgrades the database: let it (this tab opens it again)
        db.onversionchange = () => {
          db.close();
          if (idb === p) idb = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        opened();
        clearTimeout(timer);
        // a newer meditor in another tab has upgraded the database: this page is out of date
        if (req.error?.name === 'VersionError') status('A newer meditor is open in another tab or window: reload this one, so that it can keep pasted images, earlier versions of drafts and the scratchpad’s file.', 'warn');
        reject(req.error);
      };
      // a tab of an older meditor (before onversionchange above) holds the database open
      req.onblocked = () => status('A meditor tab or window of an older version is open: reload or close it, so that this one can keep pasted images and earlier versions of drafts.', 'warn');
    });
    idb = p;
    p.catch(() => { if (idb === p) idb = null; });
  }
  return idb;
}

/**
 * Leaving the page: an upgrade still under way is aborted, and the connection closed, so that
 * a page kept in the back/forward cache holds nothing the next page's open would wait for.
 * (Coming back, the database is opened again when it is next needed.)
 */
function closeIdb() {
  leaving = true;
  try { idbUpgrade?.abort(); } catch { /* done meanwhile */ }
  idbUpgrade = null;
  const p = idb;
  idb = null;
  p?.then((db) => db.close(), () => {});
}

/**
 * Runs `fn(store)` in a transaction on the object store `name` (the images'); resolves with
 * the result of the request `fn` returned, once done.
 */
async function idbDo(mode, fn, name = IDB.store) {
  const db = await openIdb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(name, mode);
    const r = fn(tx.objectStore(name));
    tx.oncomplete = () => resolve(r?.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

const imageId = (doc, path) => `${doc}\n${path}`;
const imagesOf = (doc) => idbDo('readonly', (s) => s.index('doc').getAll(doc)).catch(() => []);
/** Forgets the images kept for the draft `doc` (only those at `paths`, if given). */
const forgetImages = (doc, paths = null) => idbDo('readwrite', (s) => {
  const req = s.index('doc').openCursor(IDBKeyRange.only(doc));
  req.onsuccess = () => {
    const c = req.result;
    if (!c) return;
    if (!paths || paths.includes(c.value.path)) c.delete();
    c.continue();
  };
}).catch(() => {});

/** Lets go of the open document's pending images (they stay in IndexedDB). */
function clearPending() {
  for (const p of state.pending.values()) URL.revokeObjectURL(p.url);
  state.pending = new Map();
}

const pendingEntry = (blob, rel) => ({ blob, rel, url: URL.createObjectURL(blob) });

/** After opening a file: its images from an earlier visit, less those its text no longer links. */
async function loadPending(loc, draftText) {
  const doc = draftKey(loc);
  const recs = await imagesOf(doc);
  if (!state.loc || draftKey(state.loc) !== doc || !recs.length) return;
  const used = new Set([...referencedPaths(src().value, loc.path), ...referencedPaths(draftText || '', loc.path)]);
  const gone = [];
  for (const r of recs) {
    if (!used.has(r.path)) gone.push(r.path);
    else if (!state.pending.has(r.path)) state.pending.set(r.path, pendingEntry(r.blob, r.rel));
  }
  if (gone.length) forgetImages(doc, gone);
  if (state.pending.size) renderPreview(true);
}

/** The pending images the text still links to, in the order they were pasted. */
function imagesToCommit() {
  if (!state.loc || !state.pending.size) return [];
  const used = referencedPaths(src().value, state.loc.path);
  return [...state.pending].filter(([path]) => used.has(path)).map(([path, p]) => ({ path, ...p }));
}

let plainPaste = false;

/**
 * Pasting into a Markdown file: images are added to the repository with it; a URL over
 * selected text makes it a link; formatted text (a web page, Google Docs, Word: text/html)
 * becomes Markdown (htmlmd.js). Ctrl+Shift+V pastes the plain text, as does any paste into
 * code. Each goes in through applyEdit, so one Ctrl+Z takes it back out.
 */
function onPaste(e) {
  if (!isMdDoc()) return; // a picture means nothing in code: the browser does what it does
  const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
  if (files.length) {
    e.preventDefault();
    addImages(files);
    return;
  }
  const plain = plainPaste;
  plainPaste = false;
  const data = e.clipboardData;
  if (plain || !data) return;
  const text = data.getData('text/plain');
  const s = sel();
  const asLink = text && pasteLink(s, text);
  if (asLink) {
    e.preventDefault();
    applyEdit(asLink);
    return;
  }
  const html = data.getData('text/html');
  if (!html || inCode(s.text, s.start)) return;
  const md = markdownToPaste(html, text, { deck: isDeckDoc() });
  if (md === null) return;
  e.preventDefault();
  applyEdit(insertMarkdown(s, md));
  status(shortcutText('Pasted as Markdown. Ctrl+Z, then Ctrl+Shift+V, pastes the plain text instead.', IS_MAC));
}

function onDragOver(e) {
  if (![...(e.dataTransfer?.types || [])].includes('Files')) return;
  e.preventDefault(); // or the browser opens the file in place of the editor
  e.dataTransfer.dropEffect = 'copy';
}

function onDrop(e) {
  const all = [...(e.dataTransfer?.files || [])];
  if (!all.length) return;
  e.preventDefault();
  const files = all.filter((f) => f.type.startsWith('image/'));
  if (files.length && !isMdDoc()) toast('Images can be added to Markdown files only.');
  else if (files.length) addImages(files);
  else toast('Only images can be dropped into the text.');
}

function addImages(files) {
  const loc = state.loc;
  if (!loc) {
    toast('An image goes into a repository with the document that shows it: open a file from a repository first.');
    return;
  }
  if (state.repo && !state.repo.canPush) {
    toast(canFork()
      ? 'You cannot push to this repository: “fork and propose” will commit the image with the document in your fork.'
      : 'You cannot push to this repository, so the image cannot be committed with the document.');
  }
  const inTree = new Set((state.tree?.entries || []).map((e) => e.path.toLowerCase()));
  const taken = (p) => inTree.has(p.toLowerCase()) || [...state.pending.keys()].some((k) => k.toLowerCase() === p.toLowerCase());
  const doc = draftKey(loc);
  const rels = [];
  for (const f of files) {
    const { path, rel } = proposeImagePath(loc.path, f, taken);
    const blob = f.slice(0, f.size, f.type); // a Blob: IndexedDB need not keep the File's name
    state.pending.set(path, pendingEntry(blob, rel));
    rels.push(rel);
    idbDo('readwrite', (s) => s.put({ id: imageId(doc, path), doc, path, rel, blob, at: Date.now() }))
      .catch(() => status('This browser cannot keep the image for later (no IndexedDB): commit it before closing the page.', 'warn'));
  }
  keepStorage();
  const { text, start, end } = sel();
  const md = imageMarkdown(rels);
  applyEdit({ text: text.slice(0, start) + md + text.slice(end), start: start + md.length, end: start + md.length });
  renderPreview(true);
  status(`${rels.length === 1 ? rels[0] : `${rels.length} images`} will be committed with ${basename(loc.path)}.`);
}

/** A renamed document's images: re-keyed, and moved with it so that their links still hold. */
async function movePending(from, to) {
  const recs = await imagesOf(draftKey(from));
  if (!recs.length) return;
  const doc = draftKey(to);
  const moved = recs.map((r) => {
    const path = joinPath(dirname(to.path), r.rel);
    return { ...r, doc, path, id: imageId(doc, path) };
  });
  await forgetImages(draftKey(from));
  await idbDo('readwrite', (s) => { for (const r of moved) s.put(r); }).catch(() => {});
  if (state.loc && draftKey(state.loc) === doc) {
    clearPending();
    for (const r of moved) state.pending.set(r.path, pendingEntry(r.blob, r.rel));
    renderPreview(true);
  }
}

// ---------------------------------------------------------------- draft history and the bin
//
// Earlier versions of each draft (history.js says when one is kept), and the drafts that were
// discarded, with their pasted images: kept in IndexedDB beside the images, for 30 days after
// the draft is gone. The dialog lists the open document's versions, each of which can be put
// back in the editor (undoably), and the bin, across files.

/** A stored draft as {text, sha, at}: the scratchpad was a bare string once. */
const asStored = (v) => (typeof v === 'string' ? { text: v, at: 0 } : v && typeof v.text === 'string' ? v : null);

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
function moveFileVersions(from, to) {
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
function versionBeforeSave(key, prev) {
  if (!prev) return;
  queueVersion(async () => {
    const now = Date.now();
    if (shouldKeepVersion(await newestVersion(key), prev, now)) await addVersion(key, prev.text, prev.at || now);
  });
}

/** The text `text` of the document `key` is about to be replaced at once (a merge, a restore): keep it. */
function keepVersion(key, text, why) {
  if (key === K.scratch && text === WELCOME) return versioning;
  return queueVersion(() => addVersion(key, text, Date.now(), why));
}

/** Puts the draft `d` ({text, sha, at}) of `key` into the bin, with its pasted images; resolves with its id. */
async function toBin(key, d, why) {
  const images = key === K.scratch ? [] : (await imagesOf(key)).map(({ path, rel, blob, at }) => ({ path, rel, blob, at }));
  const rec = { key, text: d.text, at: d.at || 0, binned: Date.now(), why, images };
  if (key !== K.scratch) rec.sha = d.sha;
  return idbDo('readwrite', (s) => s.add(rec), IDB.bin);
}

/**
 * What discarding the open file's draft loses: the draft made before the file changed on
 * GitHub (while its banner waits), and the text in the editor, if it is not the file's.
 */
function draftsToLose() {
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
async function restoreBinned(id) {
  const rec = await idbDo('readonly', (s) => s.get(id), IDB.bin).catch(() => null);
  if (!rec) {
    toast('That draft is no longer in the bin.');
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
      toast('This browser’s storage is full: the draft could not be restored.', 8000);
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
function reopenDoc() {
  if (!state.loc) openScratch();
  else showFile(state.loc, state.doc.isNew ? null : { text: state.doc.base, sha: state.doc.sha, format: state.doc.format });
}

/** Forgets the versions of drafts gone for 30 days, and what has been in the bin as long. */
async function pruneKept() {
  const now = Date.now();
  const live = new Set([K.scratch]);
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k.startsWith(K.draft)) live.add(k);
    }
  } catch { return; } // (without local storage nothing tells which drafts are gone)
  const versions = await idbDo('readonly', (s) => s.getAll(), IDB.versions);
  const gone = pruneVersions(versions, live, now);
  if (gone.length) await idbDo('readwrite', (s) => { for (const id of gone) s.delete(id); }, IDB.versions);
  const binned = pruneBin(await binEntries(), now);
  if (binned.length) await idbDo('readwrite', (s) => { for (const id of binned) s.delete(id); }, IDB.bin);
}

function el(tag, cls = '', text = '') {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
}

function tinyButton(label, fn, cls = '') {
  const b = el('button', `tiny ${cls}`.trim(), label);
  b.type = 'button';
  b.addEventListener('click', fn);
  return b;
}

let keptIds = 0;
/** A button that shows (and hides) `pre`, filled by `fill` when shown. */
function toggleButton(label, pre, fill) {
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

async function openHistory() {
  saveDraftNow();
  $('signinDlg').close();
  const desc = describeKey(docId());
  $('historyDoc').textContent = desc ? desc.path : '';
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
      pre.innerHTML = v.text === cur ? '  (the same as the text now)\n' : diffHtml(cur, v.text, [], '');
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
      pre.innerHTML = e.text === there ? '  (the same as the text now)\n' : diffHtml(there, e.text, [], '');
    });
    show.title = e.key === key ? 'what restoring it changes in the text now' : 'its text, against the draft this browser has of the file now, if any';
    const back = tinyButton('restore', async () => {
      if (!(await restoreBinned(e.id))) return;
      if (e.key !== docId() && desc) {
        toast(`The draft of ${escapeHtml(desc.path)} is back.`, 8000, ['open it', () => go(desc.scratch ? null : desc.loc)]);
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

// ---------------------------------------------------------------- export and import
//
// Every draft, the scratchpad and the pasted images, in one JSON file (transfer.js), to carry
// to another browser or keep aside; nothing of the sign-in. Importing one shows what it holds
// beside what is here, and takes a draft that differs from the one here only if the user
// ticks it, putting the one here into the bin.

/** The drafts stored in this browser, as {key, text, sha, at}. */
function storedDrafts() {
  const out = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k.startsWith(K.draft)) continue;
      const d = asStored(store.get(k));
      if (d) out.push({ key: k, text: d.text, sha: d.sha, at: d.at });
    }
  } catch { /* no storage */ }
  return out;
}

async function blobBase64(blob) {
  return bytesToBase64(new Uint8Array(await blob.arrayBuffer()));
}

async function exportDrafts() {
  saveDraftNow();
  const list = storedDrafts();
  const scratch = asStored(store.get(K.scratch));
  const recs = await idbDo('readonly', (s) => s.getAll()).catch(() => []);
  const images = [];
  for (const r of recs) {
    if (!r.blob || !IMAGE_TYPES.includes(r.blob.type)) continue;
    images.push({ doc: r.doc, path: r.path, rel: r.rel, type: r.blob.type, base64: await blobBase64(r.blob), at: r.at });
  }
  const now = Date.now();
  const data = exportData({ drafts: list, scratch, images }, now);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' }));
  a.download = exportName(now);
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  const n = data.drafts.length;
  const parts = [`${n} draft${n === 1 ? '' : 's'}`];
  if (data.scratch) parts.push('the scratchpad');
  if (data.images.length) parts.push(`${data.images.length} image${data.images.length === 1 ? '' : 's'}`);
  toast(`Exported ${parts.join(', ')} to ${escapeHtml(a.download)} (nothing of your sign-in).`, 8000);
}

let importRows = null;

async function importDrafts(file) {
  $('signinDlg').close();
  if (file.size > MAX_FILE) {
    toast(`${escapeHtml(file.name)} is too large to be meditor’s drafts.`, 8000);
    return;
  }
  const r = parseImport(await file.text());
  if (r.error) {
    toast(`${escapeHtml(file.name)}: ${escapeHtml(r.error)}`, 10000);
    return;
  }
  saveDraftNow();
  const local = {
    drafts: new Map(storedDrafts().map((d) => [d.key, d])),
    scratch: asStored(store.get(K.scratch)),
    images: new Set(await idbDo('readonly', (s) => s.getAllKeys()).catch(() => [])),
  };
  importRows = planImport(r.data, local);
  $('importFrom').textContent = file.name;
  renderImport();
  $('importError').hidden = true;
  $('importDlg').showModal();
}

function renderImport() {
  const rows = importRows;
  $('importSummary').textContent = rows.length
    ? `It holds ${rows.length} draft${rows.length === 1 ? '' : 's'}: ${planSummary(rows)}.`
    : 'It holds no drafts.';
  const ul = $('importList');
  ul.replaceChildren();
  for (const row of rows) {
    const li = el('li');
    const what = el('span', 'what');
    const imgs = row.images.length ? `${row.images.length} image${row.images.length === 1 ? '' : 's'}` : '';
    const state = { new: 'new here', same: 'identical to yours: nothing to do', differs: 'different from yours' }[row.status];
    what.append(el('b', 'mono', row.path),
      el('span', 'note', [row.where, state, textSize(row.incoming.text), imgs].filter(Boolean).join(' · ')));
    li.append(what);
    if (row.status !== 'same') {
      const label = el('label', 'toggle');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = row.take;
      box.addEventListener('change', () => { row.take = box.checked; });
      label.append(box, row.status === 'new' ? ' import' : ' replace yours (yours goes to the bin)');
      li.append(label);
    }
    if (row.status === 'differs') {
      const pre = el('pre', 'diff');
      pre.hidden = true;
      const show = toggleButton('changes', pre, () => { pre.innerHTML = diffHtml(row.mine.text, row.incoming.text, [], ''); });
      show.title = 'how the imported draft differs from yours';
      li.append(show, pre);
    }
    ul.append(li);
  }
  $('importGo').disabled = !rows.some((r) => r.status !== 'same' || r.images.length);
}

async function doImport() {
  const plan = applyImport(importRows, Date.now());
  const open = docId();
  saveDraftNow();
  for (const b of plan.bin) await toBin(b.key, b.draft, 'replaced by an import').catch(() => {});
  const failed = [];
  for (const p of plan.put) if (!store.set(p.key, p.value)) failed.push(p.key);
  if (plan.images.length) {
    await idbDo('readwrite', (s) => {
      for (const i of plan.images) {
        s.put({ id: imageId(i.doc, i.path), doc: i.doc, path: i.path, rel: i.rel, blob: new Blob([base64ToBytes(i.base64)], { type: i.type }), at: i.at });
      }
    }).catch(() => failed.push('images'));
  }
  $('importDlg').close();
  importRows = null;
  renderTree();
  // the open document's draft was imported: it is opened again, and offered as on opening
  if (plan.put.some((p) => p.key === open && !failed.includes(p.key))) reopenDoc();
  const n = plan.put.length - failed.filter((k) => k !== 'images').length;
  const binned = plan.bin.length ? ` ${plan.bin.length} of yours went to the bin (draft history…).` : '';
  toast(failed.length
    ? `Imported ${n} of ${plan.put.length} drafts: this browser’s storage is full.${binned}`
    : `Imported ${n} draft${n === 1 ? '' : 's'}${plan.images.length ? ` and ${plan.images.length} image${plan.images.length === 1 ? '' : 's'}` : ''}.${binned}`, 10000);
}

// ---------------------------------------------------------------- the preview

function resolveImage(url) {
  const loc = state.loc;
  if (!loc) return { src: url };
  const r = resolveRef(url, loc);
  if (r.kind !== 'repo') return { src: url };
  if (state.pending.has(r.path)) return { src: state.pending.get(r.path).url };
  if (state.repo && !state.repo.private) return { src: rawUrl(loc, r.path) };
  const key = `${loc.owner}/${loc.name}@${loc.ref}:${r.path}`;
  return { src: state.images.get(key) || PIXEL, path: r.path };
}

function resolveLink(url) {
  const loc = state.loc;
  if (!loc) return url;
  const r = resolveRef(url, loc);
  // above the repository's root: on github.com, never relative to the editor's page (#31)
  if (r.kind === 'outside') return r.url;
  if (r.kind !== 'repo') return url;
  // Markdown, and other text files of the repository, open here; the rest on GitHub
  if (MARKDOWN_EXT.test(r.path)) return formatFragment({ ...loc, path: r.path });
  const entry = state.tree?.entries.find((e) => e.path === r.path && e.type === 'file');
  if (entry && !notTextReason(r.path, entry.size, state.notText.get(notTextKey({ ...loc, path: r.path })))) {
    return formatFragment({ ...loc, path: r.path });
  }
  const isDir = state.tree?.entries.some((e) => e.type === 'dir' && e.path === r.path) || url.endsWith('/') || r.path === '';
  return githubUrl(loc, r.path, isDir ? 'tree' : 'blob') + (r.hash ? '#' + r.hash : '');
}

let renderSeq = 0;
async function renderPreview(now = false) {
  clearTimeout(renderTimer);
  const text = src().value;
  const out = $('preview');
  const seq = ++renderSeq;
  if (!isMdDoc()) {
    // nothing to render (and a repository's HTML is never shown as a page): the panel is hidden
    out.replaceChildren();
    out.dataset.rendered = '';
    $('renderNote').textContent = '';
    previewBlocks = null;
    return;
  }
  const by = renderer();
  if ($('renderer').value !== by) $('renderer').value = by; // the document's kind may have changed
  if (by === 'github') {
    if (!now && text === out.dataset.rendered) return;
    $('renderNote').textContent = 'rendering on GitHub…';
    try {
      const ctx = state.loc ? `${state.loc.owner}/${state.loc.name}` : undefined;
      const html = await state.gh.renderMarkdown(text, ctx);
      if (seq !== renderSeq) return;
      out.innerHTML = sanitizeHtml(html);
      fixRelative(out);
      out.dataset.rendered = text;
      const rate = state.gh.rate;
      $('renderNote').textContent = rate ? `${rate.remaining} renders left this hour` : '';
    } catch (e) {
      if (seq !== renderSeq) return;
      $('renderNote').textContent = '';
      status(`GitHub could not render it: ${e.message}. Showing meditor's rendering.`, 'warn');
      setRenderer(isDeckDoc() ? 'jimbeamer' : 'local');
      $('renderer').value = renderer();
      renderPreview(true);
    }
    return;
  }
  $('renderNote').textContent = '';
  let html;
  try {
    html = by === 'jimbeamer' ? renderDeck(text, { resolveImage, resolveLink }) : renderMarkdown(text, { resolveImage, resolveLink });
  } catch (e) {
    // a renderer bug must not leave a stale preview looking current
    status(`meditor could not render this: ${e.message}`, 'warn');
    return;
  }
  out.innerHTML = html;
  out.dataset.rendered = text;
  for (const box of out.querySelectorAll('input.task-list-item-checkbox[data-line]')) box.disabled = false;
  for (const img of out.querySelectorAll('img')) img.addEventListener('error', () => img.classList.add('missing'), { once: true });
  fixRelative(out);
  previewBlocks = null;
  if (by === 'jimbeamer') sizeSlides(out);
}

// The sizes a deck asks for (an image's width, a column's) come as data-jb-width / -height
// (CSS lengths, checked again here): the page's CSP allows no style attributes in HTML.
const CSS_LENGTH = /^\d+(?:\.\d+)?(?:%|cqw|em)$/;

/**
 * Size a deck's or a document's images and columns; count a deck's slides, and mark those their
 * content overflows.
 */
function sizeSlides(root) {
  for (const el of root.querySelectorAll('[data-jb-width], [data-jb-height]')) {
    const w = el.dataset.jbWidth;
    const h = el.dataset.jbHeight;
    if (w && CSS_LENGTH.test(w)) {
      if (el.classList.contains('jb-column')) el.style.flex = `0 1 ${w}`;
      else el.style.width = w;
    }
    if (h && CSS_LENGTH.test(h)) {
      el.style.height = h;
      if (!w) el.style.width = 'auto';
    }
  }
  const paper = root.querySelector('.jb-paper');
  if (paper) $('renderNote').textContent = 'document';
  const deck = root.querySelector('.jb-deck');
  const frames = root.querySelectorAll('.jb-frame');
  if (!paper) $('renderNote').textContent = `${frames.length} slide${frames.length === 1 ? '' : 's'}`;
  const ratio = Number(deck?.dataset.jbRatio) || 4 / 3;
  const mark = () => {
    for (const f of frames) f.classList.toggle('jb-overflow', f.offsetHeight > f.offsetWidth / ratio + 2);
  };
  requestAnimationFrame(mark);
  // images change the height when they arrive
  for (const img of root.querySelectorAll('.jb-frame img')) if (!img.complete) img.addEventListener('load', mark, { once: true });
}

/** Raw HTML in the document, and GitHub's renderer, leave relative links and images as written. */
function fixRelative(root) {
  for (const a of root.querySelectorAll('a[href]')) {
    let href = a.getAttribute('href');
    if (!/^[a-z][a-z0-9+.-]*:|^\/\/|^#/i.test(href)) {
      href = resolveLink(href);
      a.setAttribute('href', href);
    }
    if (isExternalLink(href)) {
      // never navigate the editor away (or hand the new page a handle on it)
      a.target = '_blank';
      a.rel = 'noopener noreferrer nofollow';
    }
  }
  for (const img of root.querySelectorAll('img[src]')) {
    const s = img.getAttribute('src');
    if (/^[a-z][a-z0-9+.-]*:|^\/\//i.test(s)) continue;
    const r = resolveImage(s);
    img.setAttribute('src', r.src);
    if (r.path) img.dataset.path = r.path;
  }
  loadPrivateImages(root);
}

function loadPrivateImages(root) {
  const loc = state.loc;
  if (!loc) return;
  for (const img of root.querySelectorAll('img[data-path]')) {
    const key = `${loc.owner}/${loc.name}@${loc.ref}:${img.dataset.path}`;
    if (state.images.has(key)) {
      img.src = state.images.get(key);
      continue;
    }
    state.images.set(key, PIXEL); // one request per image, however often we re-render
    state.gh.getRaw(loc.owner, loc.name, img.dataset.path, loc.ref).then((blob) => {
      const url = URL.createObjectURL(blob);
      state.images.set(key, url);
      for (const i of $('preview').querySelectorAll('img[data-path]')) {
        if (i.dataset.path === img.dataset.path) i.src = url;
      }
    }).catch(() => {
      img.classList.add('missing');
      state.images.delete(key);
    });
  }
}

function onPreviewClick(e) {
  const box = e.target.closest('input.task-list-item-checkbox[data-line]');
  if (box) {
    e.preventDefault();
    const line = +box.dataset.line;
    const keep = $('previewScroll').scrollTop;
    const ta = src();
    const { selectionStart, selectionEnd } = ta;
    applyEdit({ text: toggleTask(ta.value, line), start: selectionStart, end: selectionEnd });
    renderPreview(true);
    $('previewScroll').scrollTop = keep;
    return;
  }
  // "switch the renderer to GitHub (exact)" under a Mermaid diagram's source
  const sw = e.target.closest('button.mermaid-switch[data-renderer]');
  if (sw) {
    $('renderer').value = sw.dataset.renderer;
    $('renderer').dispatchEvent(new Event('change'));
    return;
  }
  const a = e.target.closest('a[href]');
  if (!a) return;
  const href = a.getAttribute('href');
  if (href.startsWith('#') && !href.startsWith('#repo=')) {
    e.preventDefault();
    // ids in the document all carry the prefix (see ID_PREFIX); links to them may or may not
    let id;
    try { id = decodeURIComponent(href.slice(1)); } catch { id = href.slice(1); }
    const bare = id.startsWith(ID_PREFIX) ? id.slice(ID_PREFIX.length) : id;
    const t = $('preview').querySelector(`[id="${CSS.escape(ID_PREFIX + bare)}"]`);
    if (t) t.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }
}

// Copying from the rendered page, maths and all: the browser leaves out what is not shown, so
// a formula's TeX (its <annotation>, texmath.js) would not go along. With maths in the
// selection (a formula partly selected counts whole), the copy is made here: the HTML as it
// is, TeX included, which a paste here turns back into $…$ (htmlmd.js); and as text, each
// formula as its Markdown.
function onPreviewCopy(e) {
  const s = getSelection();
  if (!e.clipboardData || !s.rangeCount || s.isCollapsed) return;
  const r = s.getRangeAt(0).cloneRange();
  const mathAt = (n) => (n.nodeType === 1 ? n : n.parentElement)?.closest('math');
  const a = mathAt(r.startContainer);
  const b = mathAt(r.endContainer);
  if (a) r.setStartBefore(a);
  if (b) r.setEndAfter(b);
  const box = document.createElement('div');
  box.append(r.cloneContents());
  if (!box.querySelector('math')) return; // the browser's own copy
  // in the element the selection is in (a paragraph, a list, a table), as the browser does
  const outer = r.commonAncestorContainer;
  let html = box.innerHTML;
  if (outer.nodeType === 1 && outer !== $('preview')) {
    const w = outer.cloneNode(false);
    w.append(...box.cloneNode(true).childNodes);
    html = w.outerHTML;
  }
  // the text: as the browser would make it (rendered, so out of sight), the maths as Markdown
  for (const m of box.querySelectorAll('math')) {
    const tex = m.querySelector('annotation[encoding="application/x-tex"]')?.textContent;
    if (tex === undefined) continue;
    const md = mathMarkdown(tex, m.getAttribute('display') === 'block').split('\n');
    m.replaceWith(...md.flatMap((l, k) => (k ? [document.createElement('br'), l] : [l])));
  }
  box.className = 'sr-only';
  document.body.append(box);
  const text = box.innerText;
  box.remove();
  e.clipboardData.setData('text/html', html);
  e.clipboardData.setData('text/plain', text);
  e.preventDefault();
}

// A double-click in the rendered page puts the caret on the same place in the source: in
// the block clicked (its data-line, up to the next block's), on the word clicked if it is
// found there (find.js, findWordInLines), else at the block's start; with GitHub's rendering,
// which has no data-line, the word is looked for in the whole document. The word is selected
// there instead of on the page. A single click still follows links and ticks task boxes, and
// a double-click on a link, a box or a button is theirs.
function onPreviewDblClick(e) {
  if (!(e.target instanceof Element) || e.target.closest('a[href], button, input, select, textarea, summary, label')) return;
  const root = $('preview');
  // GitHub's rendering says nothing of source lines: the word is looked for in the whole
  // document instead, by its place among its occurrences on the page (findWordInText)
  const whole = renderer() === 'github';
  const block = whole ? root : e.target.closest('[data-line]:not(input)');
  if (!block || !root.contains(block)) return;
  const a = whole ? 0 : +block.dataset.line;
  // the lines up to the next block that is not inside this one (a list item holds its sub-items)
  let b = Infinity;
  if (!whole) {
    for (const el of root.querySelectorAll('[data-line]:not(input)')) {
      const l = +el.dataset.line;
      if (l > a && l < b && !block.contains(el)) b = l;
    }
  }
  // the word double-clicked, and which of its occurrences in the block (or page) it is
  const s = getSelection();
  let word = '';
  let ordinal = 0;
  let wordTop = null;
  if (s.rangeCount && block.contains(s.anchorNode)) {
    const raw = s.toString();
    const w = raw.trim();
    if (w && !/\s/.test(w) && w.length <= 100) {
      word = w;
      const r = s.getRangeAt(0);
      const before = document.createRange();
      before.selectNodeContents(block);
      before.setEnd(r.startContainer, r.startOffset);
      ordinal = wordOrdinal(block.textContent, word, before.toString().length + raw.length - raw.trimStart().length);
      const rect = r.getBoundingClientRect();
      if (rect.height) wordTop = rect.top;
    }
  }
  const ta = src();
  const text = ta.value;
  const hit = !word ? null : whole ? findWordInText(text, word, ordinal) : findWordInLines(text, a, b, word, ordinal);
  if (whole && !hit) return; // nothing to go by
  let start = hit ? hit.start : 0;
  if (!hit) for (let k = 0; k < a && start >= 0; k++) start = text.indexOf('\n', start) + 1 || -1;
  if (start < 0) return;
  const end = hit ? hit.end : start;
  // where the place is on screen now, to bring the source level with it
  const pv = $('previewScroll');
  const y = (wordTop ?? block.getBoundingClientRect().top) - pv.getBoundingClientRect().top;
  // only the page is shown (a phone shows one panel at a time): the source instead
  if (state.view === 'preview') setView(phone.matches ? 'edit' : 'split');
  s.removeAllRanges();
  ta.focus({ preventScroll: true });
  ta.setSelectionRange(start, end);
  if (state.view === 'split') {
    // the rendered page stays where it is: sync scroll is held off while the source moves
    syncSource = 'preview';
    syncLock = performance.now() + 200;
    const { top, bottom } = caretBox(start);
    const off = Math.min(Math.max(0, y), Math.max(0, ta.clientHeight - (bottom - top) - 8));
    ta.scrollTop = Math.max(0, top - off);
  } else {
    keepCaretInView();
  }
  updateStats();
}

// ---------------------------------------------------------------- scroll sync
//
// Each top-level block of the preview says which source line it starts at. A hidden copy
// of the textarea, one div per line, tells where each line is drawn once wrapped. The
// two scroll positions are matched by interpolating between neighbouring blocks.

let lineTops = null;
let previewBlocks = null;
let mirror = null;

/** Style the hidden copy of the textarea like it; returns the textarea's top padding. */
function prepareMirror() {
  const ta = src();
  if (!mirror) {
    mirror = document.createElement('div');
    mirror.setAttribute('aria-hidden', 'true');
    Object.assign(mirror.style, { position: 'absolute', visibility: 'hidden', left: '-9999px', top: '0' });
    document.body.append(mirror);
  }
  const cs = getComputedStyle(ta);
  // the font property by property: with font-variant-ligatures set, the `font` shorthand
  // reads as '' and the copy fell back to the page's size
  for (const p of ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'fontVariantLigatures', 'letterSpacing', 'paddingLeft', 'paddingRight', 'tabSize', 'whiteSpace', 'overflowWrap', 'wordBreak', 'lineHeight']) {
    mirror.style[p] = cs[p];
  }
  mirror.style.width = `${ta.clientWidth}px`;
  mirror.style.boxSizing = 'border-box';
  return parseFloat(cs.paddingTop) || 0;
}

function measureLines() {
  if (lineTops) return lineTops;
  const ta = src();
  const pad = prepareMirror();
  const lines = ta.value.split('\n');
  const frag = document.createDocumentFragment();
  for (const l of lines) {
    const d = document.createElement('div');
    d.textContent = l || '​';
    frag.append(d);
  }
  mirror.replaceChildren(frag);
  lineTops = Array.from(mirror.children, (d) => d.offsetTop + pad);
  lineTops.push(mirror.scrollHeight + pad);
  mirror.replaceChildren();
  return lineTops;
}

function blocks() {
  if (previewBlocks) return previewBlocks;
  const root = $('preview');
  const scroller = $('previewScroll');
  const base = scroller.getBoundingClientRect().top - scroller.scrollTop;
  // Top-level blocks and list items: only they carry data-line (checkboxes aside). Some sit
  // inside a raw HTML element (<div align="center">), and some are hidden (a closed <details>).
  previewBlocks = [...root.querySelectorAll('[data-line]:not(input)')]
    .filter((el) => el.getClientRects().length)
    .map((el) => ({ line: +el.dataset.line, top: el.getBoundingClientRect().top - base }))
    .sort((a, b) => a.line - b.line || a.top - b.top);
  return previewBlocks;
}

let syncLock = 0;
let syncSource = null;

function syncFrom(which) {
  if (!state.sync || state.view !== 'split') return;
  if (syncSource && syncSource !== which && performance.now() < syncLock) return;
  syncSource = which;
  syncLock = performance.now() + 80;
  const ta = src();
  const pv = $('previewScroll');
  const bl = renderer() !== 'github' ? blocks() : [];
  if (bl.length < 2) {
    // no landmarks: proportional
    const [from, to] = which === 'editor' ? [ta, pv] : [pv, ta];
    const f = from.scrollTop / Math.max(1, from.scrollHeight - from.clientHeight);
    to.scrollTop = f * (to.scrollHeight - to.clientHeight);
    return;
  }
  const tops = measureLines();
  const pts = [{ e: 0, p: 0 }, ...bl.map((b) => ({ e: tops[b.line] ?? 0, p: b.top })),
    { e: Math.max(ta.scrollHeight, tops[tops.length - 1]), p: pv.scrollHeight }];
  const [key, other, from, to] = which === 'editor' ? ['e', 'p', ta, pv] : ['p', 'e', pv, ta];
  const y = from.scrollTop;
  let k = 0;
  while (k < pts.length - 2 && pts[k + 1][key] <= y) k++;
  const a = pts[k];
  const b = pts[k + 1];
  const f = b[key] > a[key] ? (y - a[key]) / (b[key] - a[key]) : 0;
  to.scrollTop = a[other] + Math.min(1, Math.max(0, f)) * (b[other] - a[other]);
}

// ---------------------------------------------------------------- the file tree

/** The paths of the open branch with a draft in this browser. */
function draftPaths() {
  const out = new Set();
  if (!state.repo || !state.tree) return out;
  try {
    const prefix = `${K.draft}${state.repo.owner}/${state.repo.name}@${state.tree.ref}:`;
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k.startsWith(prefix)) out.add(k.slice(prefix.length));
    }
  } catch { /* no storage */ }
  return out;
}

function renderTree() {
  renderRecent();
  const repo = state.repo;
  $('filesEmpty').hidden = !!repo;
  $('fileTools').hidden = !repo;
  $('branchBox').hidden = !repo;
  const name = $('repoName');
  name.textContent = repo ? repo.full : '';
  if (repo) name.href = `https://github.com/${repo.full}`;
  $('repoBadge').hidden = !repo || (!repo.private && repo.canPush);
  if (repo) $('repoBadge').textContent = repo.private ? 'private' : 'read-only';
  $('repoBadge').title = repo && !repo.canPush ? 'you cannot push to this repository' : '';
  showBackupStatus();
  const tree = $('tree');
  tree.replaceChildren();
  if (!repo || !state.tree) return;

  const filter = $('filter').value.trim().toLowerCase();
  const sizes = new Map();
  const files = [];
  for (const e of state.tree.entries) {
    if (e.type !== 'file' || (state.mdOnly && !MARKDOWN_EXT.test(e.path))) continue;
    files.push(e.path);
    sizes.set(e.path, e.size);
  }
  const loc = { owner: repo.owner, name: repo.name, ref: state.tree.ref };
  const notText = (path) => notTextReason(path, sizes.get(path), state.notText.get(notTextKey({ ...loc, path })));
  const cur = state.loc?.path;
  if (cur && state.doc.isNew && !files.includes(cur)) files.push(cur);
  const drafts = draftPaths();
  for (const d of drafts) if (!files.includes(d)) files.push(d);
  const cantChange = !state.user ? 'sign in to rename or delete files' : !repo.canPush ? 'you cannot push to this repository' : '';

  const fileNode = (path, label) => {
    const li = document.createElement('li');
    li.className = 'file';
    // a file that is not text is listed, but not opened here (see below)
    const why = notText(path);
    const md = MARKDOWN_EXT.test(path);
    // a file meditor does not edit is just a name: the ↗ beside it opens it on GitHub
    const b = document.createElement(why ? 'span' : 'button');
    if (why) {
      b.className = 'node bin';
      b.title = why;
    } else {
      b.type = 'button';
      b.className = 'node' + (path === cur ? ' current' : '') + (md ? '' : ' txt');
      b.dataset.path = path;
      b.title = path;
      if (path === cur) b.setAttribute('aria-current', 'true');
    }
    const icon = why ? '<span class="ic" aria-hidden="true">◦</span>'
      : md ? '<span class="ic" aria-hidden="true">▤</span>' : '<span class="ic" aria-hidden="true">▢</span>';
    b.innerHTML = `${icon}<span class="nm">${escapeHtml(label)}</span>`
      + (why ? '<span class="sr-only">, not text</span>' : '')
      + (drafts.has(path) ? '<span class="draft" title="unsaved changes in this browser" aria-hidden="true">●</span><span class="sr-only">, unsaved changes</span>' : '');
    const acts = document.createElement('span');
    acts.className = 'acts';
    for (const [act, text, title, cls] of [['move', '✎', 'rename or move…', ''], ['delete', '✕', 'delete…', 'del']]) {
      const a = document.createElement('button');
      a.type = 'button';
      a.className = cls;
      a.dataset.act = act;
      a.dataset.path = path;
      a.textContent = text;
      a.disabled = !!cantChange;
      a.title = cantChange || `${title.replace('…', '')} ${path}…`;
      a.setAttribute('aria-label', a.title);
      acts.append(a);
    }
    li.append(b);
    if (why) {
      li.classList.add('bin');
      const open = document.createElement('a');
      open.className = 'ext';
      open.href = githubUrl(loc, path);
      open.target = '_blank';
      open.rel = 'noopener';
      open.textContent = '↗';
      open.title = `${why} Open it on GitHub in a new tab.`;
      open.setAttribute('aria-label', `open ${path} on GitHub (new tab)`);
      li.append(open);
    }
    li.append(acts);
    return li;
  };

  const ul = document.createElement('ul');
  const none = state.mdOnly ? 'Markdown file' : 'file';
  if (filter) {
    const hits = files.filter((p) => p.toLowerCase().includes(filter)).sort();
    // a few hundred at most: a short filter in a large repository matches thousands
    const MAX_HITS = 500;
    for (const p of hits.slice(0, MAX_HITS)) ul.append(fileNode(p, p));
    if (hits.length > MAX_HITS) {
      const li = document.createElement('li');
      li.className = 'note';
      li.textContent = `and ${(hits.length - MAX_HITS).toLocaleString()} more: type more of the name`;
      ul.append(li);
    }
    if (!hits.length) ul.innerHTML = `<li class="note">no ${none} matches</li>`;
  } else {
    // a directory tree holding the files (the Markdown ones only, if so chosen)
    const root = { dirs: new Map(), files: [] };
    for (const p of files) {
      const parts = p.split('/');
      let n = root;
      for (const d of parts.slice(0, -1)) {
        if (!n.dirs.has(d)) n.dirs.set(d, { dirs: new Map(), files: [] });
        n = n.dirs.get(d);
      }
      n.files.push(p);
    }
    if (cur) {
      // open the directories leading to the current file
      const parts = cur.split('/');
      for (let i = 1; i < parts.length; i++) state.open.add(parts.slice(0, i).join('/'));
    }
    const build = (n, prefix, into) => {
      for (const [d, sub] of [...n.dirs].sort(([a], [b]) => a.localeCompare(b))) {
        const path = prefix ? `${prefix}/${d}` : d;
        const li = document.createElement('li');
        li.className = 'dir';
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'node';
        b.dataset.dir = path;
        const isOpen = state.open.has(path);
        b.setAttribute('aria-expanded', String(isOpen));
        b.innerHTML = `<span class="ic" aria-hidden="true">${isOpen ? '▾' : '▸'}</span><span class="nm">${escapeHtml(d)}/</span>`;
        li.append(b);
        if (isOpen) {
          const inner = document.createElement('ul');
          build(sub, path, inner);
          li.append(inner);
        }
        into.append(li);
      }
      for (const p of n.files.sort((a, b) => basename(a).localeCompare(basename(b)))) into.append(fileNode(p, basename(p)));
    };
    build(root, '', ul);
    if (!files.length) ul.innerHTML = `<li class="note">no ${none}s on this branch</li>`;
  }
  tree.append(ul);
  if (state.tree.truncated) {
    const n = document.createElement('p');
    n.className = 'note';
    n.textContent = 'The repository is too large for GitHub to list in full; some files may be missing. Open them by URL.';
    tree.append(n);
  }
  tree.querySelector('.current')?.scrollIntoView({ block: 'nearest' });
}

function onTreeClick(e) {
  const act = e.target.closest('button[data-act]');
  if (act) {
    openFileDialog(act.dataset.act, act.dataset.path);
    return;
  }
  const b = e.target.closest('button.node');
  if (!b) return;
  if (b.dataset.dir) {
    const d = b.dataset.dir;
    if (state.open.has(d)) state.open.delete(d);
    else state.open.add(d);
    renderTree();
    return;
  }
  if (b.dataset.path) closeDrawer();
  // the file list's repository and branch, which are also the open file's (#31)
  if (b.dataset.path && state.repo && state.tree) go({ owner: state.repo.owner, name: state.repo.name, ref: state.tree.ref, path: b.dataset.path });
}

function renderBranches() {
  const sel = $('branch');
  const ref = state.loc?.ref || state.tree?.ref || state.repo?.defaultBranch;
  const names = state.branches.map((b) => b.name);
  if (ref && !names.includes(ref)) names.unshift(ref);
  sel.replaceChildren(...names.map((n) => {
    const o = document.createElement('option');
    o.value = n;
    o.textContent = n + (n === state.repo?.defaultBranch ? '  (default)' : '');
    return o;
  }));
  sel.value = ref || '';
}

// ---------------------------------------------------------------- recent files
//
// The files opened lately, newest first, kept in this browser (local storage, like the
// drafts: nothing about them is sent anywhere).

function rememberRecent(loc) {
  store.set(K.recent, addRecent(store.get(K.recent, []), loc, Date.now()));
  renderRecent();
}

function renderRecent() {
  const list = store.get(K.recent, []);
  const now = Date.now();
  const cur = state.loc;
  const same = (r) => cur && r.owner === cur.owner && r.name === cur.name && r.ref === cur.ref && r.path === cur.path;
  for (const ul of document.querySelectorAll('[data-recent]')) {
    ul.replaceChildren(...list.map((r) => {
      const li = document.createElement('li');
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'open' + (same(r) ? ' current' : '');
      open.dataset.loc = JSON.stringify(r);
      open.title = `${r.owner}/${r.name} @ ${r.ref} : ${r.path}`;
      const dir = dirname(r.path);
      open.innerHTML = `<span class="nm">${escapeHtml(basename(r.path))}</span>`
        + `<span class="where">${escapeHtml(`${r.owner}/${r.name}${dir ? '/' + dir : ''} @ ${r.ref}`)} · ${escapeHtml(ago(r.at, now))}</span>`;
      const forget = document.createElement('button');
      forget.type = 'button';
      forget.className = 'forget';
      forget.dataset.forget = JSON.stringify(r);
      forget.title = 'remove from the recent files';
      forget.setAttribute('aria-label', 'remove from the recent files');
      forget.textContent = '×';
      li.append(open, forget);
      return li;
    }));
  }
  for (const w of document.querySelectorAll('.recentwrap')) w.hidden = !list.length;
  $('recentBox').hidden = !list.length || !state.repo;
}

function onRecentClick(e) {
  const f = e.target.closest('button[data-forget]');
  if (f) {
    store.set(K.recent, removeRecent(store.get(K.recent, []), JSON.parse(f.dataset.forget)));
    renderRecent();
    return;
  }
  const b = e.target.closest('button[data-loc]');
  if (!b) return;
  const dlg = b.closest('dialog');
  if (dlg) dlg.close();
  closeDrawer();
  go(JSON.parse(b.dataset.loc));
}

// ---------------------------------------------------------------- the quick switcher
//
// Ctrl+P (or "go to…"): a dialog that fuzzy-matches what is typed against the files of the
// branch that meditor opens (those the file list does not grey out), recent ones first; or,
// after '#' (or '@'), against the open document's headings, its outline. Without a
// repository, the recent files of any repository stand in for the file list. The pure
// parts are in quickopen.js.

const quick = { mode: 'file', items: [], cur: -1 };
const QUICK_MAX = 100;

/** The branch's files that open as text, and the new ones that so far exist as drafts. */
function quickFiles() {
  const repo = state.repo;
  const tree = state.tree;
  if (!repo || !tree) return [];
  const loc = { owner: repo.owner, name: repo.name, ref: tree.ref };
  const out = [];
  for (const e of tree.entries) {
    if (e.type !== 'file') continue;
    if (notTextReason(e.path, e.size, state.notText.get(notTextKey({ ...loc, path: e.path })))) continue;
    out.push(e.path);
  }
  for (const d of draftPaths()) out.push(d);
  if (state.loc?.path && state.doc.isNew) out.push(state.loc.path);
  return out;
}

function openQuick(mode = 'file') {
  const dlg = $('quickDlg');
  const input = $('quickInput');
  if (!dlg.open) {
    if (document.querySelector('dialog[open]')) return;
    closeSuggest();
    input.value = mode === 'heading' ? '#' : '';
    dlg.showModal();
  } else if ((parseQuery(input.value).mode === 'heading') !== (mode === 'heading')) {
    input.value = mode === 'heading' ? `#${input.value}` : input.value.replace(/^\s*[#@]/, '');
  }
  renderQuick();
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
}

/** The list for what is typed. */
function renderQuick() {
  const { mode, text } = parseQuery($('quickInput').value);
  quick.mode = mode;
  for (const b of document.querySelectorAll('[data-quick]')) b.setAttribute('aria-pressed', String(b.dataset.quick === mode));
  $('quickList').setAttribute('aria-label', mode === 'heading' ? 'headings' : 'files');
  let note = '';
  let best = 0;
  if (mode === 'heading') {
    const heads = !isMdDoc() ? [] : isDeckDoc() ? jimbeamerOutline(src().value) : outline(src().value);
    const r = filterHeadings(text, heads);
    quick.items = r.items.slice(0, 500).map((h) => ({ kind: 'heading', ...h }));
    best = r.best;
    note = !isMdDoc() ? 'No headings: this is not a Markdown file.'
      : !heads.length ? 'No headings in this document.'
        : !quick.items.length ? 'No heading matches.' : '';
  } else if (state.repo && state.tree) {
    const cur = state.loc;
    const same = (r) => r.owner === state.repo.owner && r.name === state.repo.name && r.ref === state.tree.ref;
    const recent = store.get(K.recent, []).filter(same).map((r) => r.path);
    const hits = rankFiles(text, quickFiles(), { recent, current: cur?.path, limit: QUICK_MAX, isMarkdown });
    const loc = { owner: state.repo.owner, name: state.repo.name, ref: state.tree.ref };
    quick.items = hits.map((h) => ({ kind: 'file', ...h, loc: { ...loc, path: h.path } }));
    note = !quick.items.length ? (text ? 'No file matches.' : 'No files on this branch.') : '';
  } else {
    // no repository open: the recent files, of whichever repository
    const recent = store.get(K.recent, []);
    const byKey = new Map(recent.map((r) => [`${r.owner}/${r.name}@${r.ref}/${r.path}`, r]));
    const hits = rankFiles(text, [...byKey.keys()], { recent: [...byKey.keys()], limit: QUICK_MAX });
    quick.items = hits.map((h) => {
      const r = byKey.get(h.path);
      const off = h.path.length - r.path.length;
      return { kind: 'file', path: r.path, positions: h.positions.map((p) => p - off), recent: true, loc: r, where: `${r.owner}/${r.name} @ ${r.ref}` };
    });
    note = !recent.length ? 'No repository is open, and no recent files: type # to go to a heading of the scratchpad.'
      : !quick.items.length ? 'No recent file matches. (No repository is open: only the recent files are listed.)' : '';
  }
  $('quickNote').textContent = note;
  $('quickNote').hidden = !note;
  const ul = $('quickList');
  ul.replaceChildren(...quick.items.map((it, i) => {
    const li = document.createElement('li');
    li.id = `quick-${i}`;
    li.setAttribute('role', 'option');
    li.dataset.i = i;
    if (it.kind === 'heading') {
      li.className = `heading lv${Math.min(6, Math.max(1, it.level))}`;
      li.innerHTML = `<span class="nm">${highlightHtml(it.text, it.positions)}</span><span class="detail">line ${it.line + 1}</span>`;
    } else {
      const dir = dirname(it.path);
      const off = dir ? dir.length + 1 : 0;
      li.className = 'file' + (isMarkdown(it.path) ? '' : ' txt') + (it.path === state.loc?.path && state.repo ? ' current' : '');
      const where = it.where ? `${escapeHtml(it.where)}${dir ? ' : ' : ''}` : '';
      li.innerHTML = `<span class="nm">${highlightHtml(basename(it.path), it.positions, off)}</span>`
        + `<span class="detail">${where}${highlightHtml(dir, it.positions)}</span>`
        + (it.recent && !it.where ? '<span class="tag">recent</span>' : '');
      li.title = it.where ? `${it.where} : ${it.path}` : it.path;
    }
    return li;
  }));
  moveQuick(quick.items.length ? Math.max(0, best) : -1);
}

/** Make item `i` the chosen one (-1: none), and keep it in sight. */
function moveQuick(i) {
  quick.cur = i;
  const input = $('quickInput');
  for (const li of $('quickList').children) li.setAttribute('aria-selected', String(+li.dataset.i === i));
  const li = i >= 0 ? $(`quick-${i}`) : null;
  if (li) {
    input.setAttribute('aria-activedescendant', li.id);
    li.scrollIntoView({ block: 'nearest' });
  } else input.removeAttribute('aria-activedescendant');
}

function chooseQuick(i = quick.cur) {
  const it = quick.items[i];
  if (!it) return;
  $('quickDlg').close();
  if (it.kind === 'heading') {
    goToLine(it.line);
    return;
  }
  closeDrawer();
  go(it.loc);
}

/**
 * Puts the caret at the start of source line `line` and scrolls both panels there: the
 * editor near its top, the rendered page by sync scroll, or (when sync scroll does not
 * apply) to the block of that line.
 */
function goToLine(line) {
  const ta = src();
  let pos = 0;
  for (let k = 0; k < line && pos >= 0; k++) pos = ta.value.indexOf('\n', pos) + 1 || -1;
  if (pos < 0) pos = ta.value.length;
  ta.focus({ preventScroll: true });
  ta.setSelectionRange(pos, pos);
  if (state.view !== 'preview') ta.scrollTop = Math.max(0, caretBox(pos).top - ta.clientHeight / 6);
  if (state.view === 'preview' || (state.view === 'split' && !state.sync) || renderer() === 'github') {
    const el = $('preview').querySelector(`[data-line="${line}"]:not(input)`);
    if (el) el.scrollIntoView({ block: 'start' });
  }
  updateStats();
}

function quickKey(e) {
  const n = quick.items.length;
  if (e.isComposing) return;
  if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !e.altKey && n) {
    e.preventDefault();
    const d = e.key === 'ArrowDown' ? 1 : -1;
    moveQuick(quick.cur < 0 ? (d > 0 ? 0 : n - 1) : (quick.cur + d + n) % n);
  } else if ((e.key === 'PageDown' || e.key === 'PageUp') && n) {
    e.preventDefault();
    moveQuick(Math.min(n - 1, Math.max(0, quick.cur + (e.key === 'PageDown' ? 10 : -10))));
  } else if (e.key === 'Enter') {
    e.preventDefault();
    chooseQuick();
  } else if (quickOpenShortcut(keyInfo(e), IS_MAC)) {
    // Ctrl+P again: the next one
    e.preventDefault();
    if (n) moveQuick((quick.cur + 1) % n);
  }
}

function initQuick() {
  const input = $('quickInput');
  input.addEventListener('input', renderQuick);
  input.addEventListener('keydown', quickKey);
  const ul = $('quickList');
  ul.addEventListener('mousedown', (e) => e.preventDefault()); // the focus stays in the field
  ul.addEventListener('click', (e) => {
    const li = e.target.closest('li[data-i]');
    if (li) chooseQuick(+li.dataset.i);
  });
  for (const b of document.querySelectorAll('[data-quick]')) {
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', () => openQuick(b.dataset.quick));
  }
  // a click on the backdrop (outside the dialog's box) closes it
  $('quickDlg').addEventListener('click', (e) => {
    if (e.target !== $('quickDlg')) return;
    const r = e.target.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) $('quickDlg').close();
  });
  // back to the text, where it was left (or where chooseQuick put it)
  $('quickDlg').addEventListener('close', () => {
    if (state.view !== 'preview') src().focus({ preventScroll: true });
  });
  $('quickOpen').addEventListener('click', () => openQuick());
}

// ---------------------------------------------------------------- repositories

// The list of the user's repositories takes GitHub several requests to produce, so the last
// one is kept in this browser and shown at once, then refreshed in the background once per
// visit (or on ↻). It is dropped on signing in or out, and when the app's repositories change.

let reposFresh = false;
let reposLoading = null;

function forgetRepos() {
  state.repos = null;
  reposFresh = false;
  store.del(K.repos);
}

function cachedRepos() {
  const c = store.get(K.repos);
  if (!c || !state.user || c.login !== state.user.login || c.kind !== auth.kind || !Array.isArray(c.repos)) return null;
  return c;
}

/** Fetch the list from GitHub (one fetch at a time) and keep it. */
function loadRepos() {
  if (reposLoading) return reposLoading;
  const login = state.user.login;
  reposLoading = state.gh.repos().then((repos) => {
    if (state.user?.login !== login) return;
    state.repos = repos;
    reposFresh = true;
    store.set(K.repos, { login, kind: auth.kind, at: Date.now(), repos });
  }).finally(() => { reposLoading = null; });
  return reposLoading;
}

function showReposAge() {
  const c = cachedRepos();
  $('reposAge').textContent = c ? `updated ${ago(c.at, Date.now())}` : '';
}

async function refreshRepos(quiet) {
  const btn = $('reposRefresh');
  btn.disabled = true;
  if (!quiet || !state.repos) $('repoNote').textContent = 'loading your repositories…';
  try {
    await loadRepos();
    if ($('repoNote').textContent === 'loading your repositories…') $('repoNote').textContent = '';
  } catch (e) {
    // with a list on screen already, a failed background refresh is not worth an alarm
    if (!quiet || !state.repos) $('repoNote').textContent = e.message;
  } finally {
    btn.disabled = false;
  }
  if ($('repoDlg').open) {
    renderRepoList();
    showReposAge();
  }
}

async function openRepoDialog() {
  const dlg = $('repoDlg');
  $('repoUrl').value = '';
  $('repoFilter').value = '';
  $('repoNote').textContent = state.user ? '' : 'Sign in to list your repositories, including private ones.';
  $('repoListBox').hidden = !state.user;
  $('repoInstall').hidden = auth.kind !== 'app';
  $('repoInstallLink').href = installUrl();
  renderRecent();
  dlg.showModal();
  $('repoUrl').focus();
  if (!state.user) return;
  if (!state.repos) state.repos = cachedRepos()?.repos ?? null;
  renderRepoList();
  showReposAge();
  if (!reposFresh) refreshRepos(true);
}

// owner/name in alphabetical order, ignoring case
const byName = (a, b) => a.full.localeCompare(b.full, 'en', { sensitivity: 'base' });

function renderRepoList() {
  const list = $('repoList');
  if (!state.repos) { list.replaceChildren(); return; }
  const f = $('repoFilter').value.trim().toLowerCase();
  const hits = state.repos
    .filter((r) => !f || r.full.toLowerCase().includes(f) || r.description.toLowerCase().includes(f))
    .sort(byName)
    .slice(0, 200);
  list.replaceChildren(...hits.map((r) => {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.repo = r.full;
    b.innerHTML = `<span class="full">${escapeHtml(r.full)}</span>${r.private ? '<span class="badge">private</span>' : ''}${r.canPush ? '' : '<span class="badge">read-only</span>'}<span class="desc">${escapeHtml(r.description)}</span>`;
    li.append(b);
    return li;
  }));
  if (!hits.length) $('repoNote').textContent = 'No repository matches.';
  else if ($('repoNote').textContent === 'No repository matches.') $('repoNote').textContent = '';
}

async function openByUrl(input) {
  const p = parseGitHubUrl(input);
  if (!p) {
    $('repoNote').textContent = 'That is not a GitHub repository URL or owner/name.';
    return false;
  }
  if (!p.rest) {
    go({ owner: p.owner, name: p.name });
    return true;
  }
  let branches = [];
  try {
    $('repoNote').textContent = 'looking up the branch…';
    branches = (await state.gh.branches(p.owner, p.name)).map((b) => b.name);
  } catch (e) {
    $('repoNote').textContent = e.message;
    return false;
  }
  const { ref, path } = splitRefPath(p.rest, branches);
  // any file (one that is not text says so); a directory opens its README
  go({ owner: p.owner, name: p.name, ref, path: path || undefined });
  return true;
}

// ---------------------------------------------------------------- committing

// The dialog offers every file of the branch with a draft in this browser (commitRows in
// drafts.js): the open one, checked, and the others, to check. The checked files, and the
// images pasted into them, go into one commit, each refused if it changed on GitHub since
// its draft was made. Each is written back in its own format (line endings, BOM), read from
// GitHub for the files that are not open.

let commitSet = null; // { rows, msgEdited } while the commit dialog is open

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

function openCommitDialog() {
  const loc = state.loc;
  if (!loc) return;
  if (!state.user) {
    toast('Sign in with a GitHub token to commit.');
    openSignin();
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
    li.innerHTML = `<span class="mono">＋ ${escapeHtml(i.path)}</span> <span class="help">${formatSize(i.blob.size)}</span>`;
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
    pre.innerHTML = diffHtml(state.doc.base, src().value, row.images, row.path);
    return;
  }
  pre.textContent = 'reading the file on GitHub…';
  const loc = state.loc;
  try {
    row.file ??= row.isNew ? Promise.resolve(null) : state.gh.getFile(loc.owner, loc.name, row.path, loc.ref);
    const f = await row.file;
    const p = baseProblem(row, f);
    if (p) pre.textContent = p.message;
    else pre.innerHTML = diffHtml(f ? f.text : '', row.text, row.images, row.path);
  } catch (e) {
    row.file = null;
    pre.textContent = e.message;
  }
}

/** A diff for the dialog, with the images that go with the file first. */
function diffHtml(base, text, imgs, path) {
  const head = imgs.map((i) => `<span class="file">new image ${escapeHtml(i.path)} (${formatSize(i.blob.size)})</span>`);
  if (head.length) head.push(`<span class="file">${escapeHtml(path)}</span>`);
  return head.join('') + lineDiff(base, text).map(({ op, line }) => {
    if (op === '…') return '<span class="gap">⋯</span>';
    const cls = op === '+' ? 'add' : op === '-' ? 'del' : '';
    return cls ? `<span class="${cls}">${op} ${escapeHtml(line)}</span>` : `  ${escapeHtml(line)}\n`;
  }).join('');
}

function showDiff() {
  const pre = $('diff');
  if (!pre.hidden) { pre.hidden = true; return; }
  pre.innerHTML = diffHtml(state.doc.base, src().value, imagesToCommit(), state.loc.path);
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
function settleCommitted(files, blobs, openImgs) {
  for (const f of files) {
    drafts.committed(f.row.key, f.text, blobs[f.path], f.row.at);
    forgetImages(f.row.key);
  }
  const open = files.find((f) => f.row.open);
  if (!open) return null;
  const committed = new Map(openImgs.map((i) => [i.path, i]));
  for (const [path, p] of state.pending) if (!committed.has(path)) URL.revokeObjectURL(p.url);
  state.pending = new Map();
  state.doc = { base: open.text, sha: blobs[open.path], isNew: false, format: open.format };
  return committed;
}

async function doCommit() {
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
    const committed = settleCommitted(files, r.blobs, openImgs);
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
      if (openIn) {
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
      for (const [label, fn, cls] of [['merge with GitHub’s version', mergeLatest, 'primary'], ['load the latest version', reloadKeepingText]]) {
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
  const committed = settleCommitted(files, r.blobs, openImgs);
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
async function rebaseOnLatest() {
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

// ---------------------------------------------------------------- merging
//
// The file changed on GitHub while the user edited it (a commit was refused, or a draft was
// made on an older version): their changes and GitHub's are merged (merge3 in diff.js), on
// top of the latest version, which becomes the base. What both changed differently is left
// as conflicts between markers in the text; the banner counts them and steps through them,
// and committing waits until none is left.

/** The commit dialog was refused: merge the text with the file's latest version. */
async function mergeLatest() {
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
async function mergeDraft(draft) {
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
function showMergeBanner(sha = merging) {
  const n = findConflicts(src().value).length;
  if (merging === sha && $('banner').dataset.left === String(n)) return;
  const label = theirsLabel(sha);
  if (n) {
    showBanner(`Merged your changes with GitHub’s version ${sha ? sha.slice(0, 7) : ''}. ${n === 1 ? '1 conflict is' : `${n} conflicts are`} left, `
      + `between “<<<<<<< mine” and “>>>>>>> ${label}”: keep what should stay and delete the marker lines. Until then meditor does not commit.`,
    [['next conflict', nextConflict, 'primary']]);
  } else {
    showBanner('Merged your changes with GitHub’s version, with no conflict left. Check the result, then commit it.');
  }
  $('banner').dataset.left = String(n);
  merging = sha;
}

/** Why the text cannot be committed: the merge conflicts in it ('' if none). */
function conflictsLeft(text = src().value) {
  const n = findConflicts(text).length;
  if (!n) return '';
  return `${n === 1 ? 'A merge conflict is' : `${n} merge conflicts are`} still marked in the text (between “<<<<<<< mine” and “>>>>>>> GitHub …” lines). Resolve ${n === 1 ? 'it' : 'them'} and delete the markers before committing.`;
}

/** Selects the next conflict after the caret (from the top again after the last one). */
function nextConflict() {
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

// ---------------------------------------------------------------- backups on GitHub
//
// Optional, per repository, off until turned on (in the dialog behind the line at the top of
// the file list): the drafts of a repository in this browser, with their pasted images, are
// also kept on GitHub, on a ref of this browser's own (backup.js does the work, and says what
// is written where). Another device with backups of the repository turned on offers a newer
// draft of the file it opens, to take or to merge, and lists the other devices' drafts.

const backups = new Backups({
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
  onStatus: () => showBackupStatus(),
  nav: navigator,
});
draftStored = (key) => backups.changedKey(key);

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

function showBackupStatus() {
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
function suggestBackup() {
  const repo = state.repo;
  // (never for a repository others can read: one click would publish the drafts)
  if (!canBackUp() || !backupPolicy(repo).suggest || backups.isOn(repo.full) || backups.asked(repo.full) || !$('banner').hidden) return;
  backups.setAsked(repo.full);
  showBanner('Your changes are kept in this browser only.', [
    ['back them up to GitHub…', () => { hideBanner(); openBackupDialog(); }],
    ['not now', hideBanner],
  ]);
}

function openBackupDialog() {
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
  $('backupWhat').innerHTML = `Each backup is a commit on ${where} of ${escapeHtml(repo.full)}: the text of every draft of this repository in this browser (all its branches), the images pasted into them, and a list of them. Your branches are never touched. Anyone who can read the repository can read the backups. A backup follows each change after a few seconds; other devices with backups of this repository turned on offer your drafts when they open the file.`;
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

function onBackupSwitch() {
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
function setBackup(on) {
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

async function deleteOwnBackup() {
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
async function checkOtherDevices(loc) {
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
    status(`The images of that draft could not all be fetched: ${e.message}`, 'warn');
  }
  if (state.loc === loc) renderPreview(true);
  backups.changedKey(doc);
}

// ---------------------------------------------------------------- rename, move, delete
//
// Each is one commit straight to the branch of the file list. A rename is made with the Git
// Data API (commitChanges), so that the history shows one commit, not a delete and a create.
// What this browser keeps about the file (its draft, its place in the recent files) follows
// it. A file that is not on GitHub yet (a new file, or only a draft) is renamed or dropped
// here only, without a commit.

let fileAction = null; // { act: 'move'|'delete', path, entry }

function openFileDialog(act, path) {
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
function suggestMoveMessage() {
  const msg = $('fileMsg');
  if (msg.dataset.edited === '1' && msg.value) return;
  const from = fileAction.path;
  const to = joinPath('', $('fileTo').value.trim()) || '';
  msg.value = !to || to === from ? '' : dirname(to) === dirname(from) ? `Rename ${basename(from)} to ${basename(to)}` : `Move ${from} to ${to}`;
  msg.dataset.edited = '';
}

/** Why `to` cannot be the new path of `from`, or '' if it can. */
function badMovePath(from, to) {
  if (!to) return 'Give the new path.';
  if (to === from) return 'That is where it is already.';
  if (/\/$/.test(to)) return 'Give a file name, not a directory.';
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

async function doFileAction() {
  const { act, path, entry } = fileAction;
  const repo = state.repo;
  const ref = state.tree.ref;
  const loc = { owner: repo.owner, name: repo.name, ref, path };
  const isOpen = state.loc && draftKey(state.loc) === draftKey(loc);
  if (isOpen) saveDraftNow();
  const err = $('fileError');
  err.hidden = true;
  const to = act === 'move' ? joinPath('', $('fileTo').value.trim().replace(/^\/+/, '')) : null;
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
    if (state.doc.isNew) status(`${to} is new: it will be created when you commit it.`, 'warn');
  } else if (isOpen) {
    // nothing to show any more: leave it without keeping a draft of it, and open another file
    clearTimeout(draftTimer);
    state.loc = null;
    openScratch();
    go({ owner: repo.owner, name: repo.name, ref }, true);
  } else {
    renderTree();
  }
}

// ---------------------------------------------------------------- new file, download

function openNewDialog() {
  if (!state.repo) return;
  const dir = state.loc ? dirname(state.loc.path) : '';
  $('newPath').value = dir ? `${dir}/untitled.md` : 'untitled.md';
  $('newError').hidden = true;
  $('newDlg').showModal();
  const i = $('newPath');
  i.setSelectionRange(dir ? dir.length + 1 : 0, i.value.length - 3);
}

function createNew() {
  const typed = joinPath('', $('newPath').value.trim());
  if (!typed) return false;
  // any text file: as typed if it has an extension (or is a Makefile, a .gitignore…), else .md
  const r = newFilePath(typed);
  if (r.error) {
    $('newError').textContent = r.error;
    $('newError').hidden = false;
    return false;
  }
  const ref = state.tree?.ref || state.repo.defaultBranch;
  go({ owner: state.repo.owner, name: state.repo.name, ref, path: r.path });
  return true;
}

function download() {
  const name = suggestedName({ local: state.loc ? null : local, path: state.loc?.path, deck: isDeckDoc() });
  const blob = new Blob([src().value], { type: `${isMdDoc() ? 'text/markdown' : 'text/plain'};charset=utf-8` });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------------------------------------------------------------- export: web page, print

function onDownloadClick(e) {
  const md = isMdDoc();
  const items = [{ label: md ? 'Markdown (.md)' : 'the file', title: 'the source, as it is, into your downloads', run: download }];
  // where the browser has it, a file of one's choosing (and, for the scratchpad, kept as its file)
  if (hasSavePicker()) {
    items.push({
      label: 'save as…',
      title: state.loc ? 'save a copy of this file on this computer, where you choose'
        : shortcutText('save the scratchpad as a file on this computer, where you choose: Ctrl+S then saves it there', IS_MAC),
      run: saveAs,
    });
  }
  if (md) {
    items.push(
      { label: 'web page (.html)', title: 'the rendered page as one HTML file, images included, to open in any browser', run: () => exportHtml().catch((err) => status(`Could not export the page: ${err.message}`, 'warn')) },
      { label: 'print or PDF…', title: 'print the rendered page, or save it as a PDF (in the print dialog)', run: printPage },
    );
  }
  if (!state.loc && local) {
    items.push({ label: `forget ${local.name}`, title: `the scratchpad keeps its text, but is no longer ${local.name}’s (nor saves to it)`, run: forgetLocal });
  }
  if (items.length === 1) {
    download();
    return;
  }
  openMenu($('download'), items, e.detail === 0);
}

/** The preview, rendered from the text as it is now. */
async function renderedNow() {
  if ($('preview').dataset.rendered !== src().value) await renderPreview(true);
}

const blobToDataUrl = (blob) => new Promise((ok, fail) => {
  const r = new FileReader();
  r.onload = () => ok(r.result);
  r.onerror = () => fail(r.error);
  r.readAsDataURL(blob);
});

/**
 * Downloads the rendered page as one .html file (export.js): links into the repository go to
 * github.com, images of a private repository and pasted ones not yet committed are put into
 * the file itself (data: URLs), a public repository's are its raw.githubusercontent.com URLs.
 */
async function exportHtml() {
  await renderedNow();
  const out = $('preview');
  const loc = state.loc;
  const name = loc ? basename(loc.path) : local?.name ?? 'scratchpad.md';
  status('Making the web page…');
  const css = await fetch('src/app.css').then((r) => (r.ok ? r.text() : '')).catch(() => '');
  const data = new Map();
  const jobs = [];
  for (const img of out.querySelectorAll('img')) {
    const s = img.getAttribute('src') || '';
    const path = img.dataset.path;
    if (path && loc && !data.has(`path:${path}`)) {
      data.set(`path:${path}`, null);
      jobs.push([`path:${path}`, () => state.gh.getRaw(loc.owner, loc.name, path, loc.ref)]);
    } else if (s.startsWith('blob:') && !data.has(s)) {
      const pending = [...state.pending.values()].find((p) => p.url === s);
      data.set(s, null);
      if (pending) jobs.push([s, async () => pending.blob]);
    }
  }
  let missing = 0;
  await Promise.all(jobs.map(async ([k, get]) => {
    try { data.set(k, await blobToDataUrl(await get())); } catch { missing++; }
  }));
  const body = exportBody(out.innerHTML, {
    link: (href) => {
      if (!href.startsWith('#repo=')) return href;
      const to = parseFragment(href);
      return to ? githubUrl(to, to.path || '', to.path ? 'blob' : 'tree') : null;
    },
    // (a relative image left, as in the scratchpad, is one of this site's: its full address)
    image: (src, path) => data.get(path ? `path:${path}` : src) || (src.startsWith('blob:') || src === PIXEL ? null : new URL(src, document.baseURI).href),
  });
  const html = standaloneHtml({ title: exportTitle(out.innerHTML, name.replace(/\.[^.]*$/, '')), body, css: exportCss(css) });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
  a.download = exportFileName(name);
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  status(missing
    ? `Saved ${a.download}; ${missing} image${missing === 1 ? '' : 's'} could not be fetched, and ${missing === 1 ? 'is' : 'are'} left out.`
    : `Saved ${a.download}: the rendered page, with no scripts.`, missing ? 'warn' : '');
}

/** Prints the rendered page alone (app.css, "print"): the browser's print dialog also saves PDFs. */
async function printPage() {
  await renderedNow();
  print();
}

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

/** { id, name, handle (or null), format (decodeFile's), known: {lastModified, text} as last read or written } */
let local = null;
let localGen = 0; // counts the changes of `local` in this tab: a restore begun before one is moot
const SCRATCH_FILE = 'scratch'; // (the key of its record in IDB.files)

function setLocal(l) {
  local = l;
  localGen++;
}

/** The local file open has changes not saved to it (only a file that can be saved has). */
const localDirty = () => !!local?.handle && !state.loc && src().value !== local.known.text;

/** Lets go of the local file in this tab (a repository's file is opened; another tab took it). */
function dropLocal() {
  if (!local) return;
  if (localDirty()) toast(`Your changes to ${escapeHtml(local.name)} were not saved to it; they stay in the scratchpad.`, 8000);
  setLocal(null);
  updateCommitButton();
}

const newLocalId = () => (crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`);
const keptHint = () => asHint(store.get(K.local));
const localRecord = (l) => ({ id: l.id, name: l.name, handle: l.handle, format: l.format, known: l.known });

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
function keptDraftAt(at) {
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
async function syncLocal(otherTab = false) {
  if (state.loc) return;
  const hint = keptHint();
  // (this tab's own; or one this tab could not keep, which no other tab knows of)
  if (local ? (hint ? hint.id === local.id : !local.kept) : !hint) return;
  const gen = localGen;
  const record = hint ? await idbDo('readonly', (s) => s.get(SCRATCH_FILE), IDB.files).then((r) => r ?? null, () => undefined) : null;
  if (gen !== localGen || state.loc) return;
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
function forgetLocal() {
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

/** Asks (in the banner) before a local file with unsaved changes gives way to `next`: true to go on. */
function askLeaveLocal(next) {
  return new Promise((resolve) => {
    const name = local.name;
    showBanner(`${name} has changes not saved to it.`, [
      [`save, then open ${next}`, async () => { hideBanner(); resolve(await saveLocal()); }, 'primary'],
      [`open ${next} anyway`, () => { hideBanner(); resolve(true); }],
      ['cancel', () => { hideBanner(); resolve(false); }],
    ]);
  });
}

/** Whether two handles are of the same file. */
async function sameEntry(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  try { return !!(await a.isSameEntry?.(b)); } catch { return false; }
}

/**
 * Opens a local file into the scratchpad, keeping the text there as an earlier version:
 * `handle` (a FileSystemFileHandle) or `file` (a File, from the file input). `note`: said
 * after it (that a launch gave more files).
 */
async function openLocal({ handle = null, file = null }, note = '') {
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
    status(`Could not read ${name}: ${e.message}`, 'bad');
    return;
  }
  // (the same file again, its version on disk: what is in the editor is kept as a version)
  if (localDirty() && !(await sameEntry(handle, local.handle)) && !(await askLeaveLocal(file.name))) return;
  if (state.loc) go(null);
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

/** "open a local file" where the browser has showOpenFilePicker: a file with a handle. */
async function pickLocal() {
  let handles;
  try {
    handles = await showOpenFilePicker({ id: 'meditor-local', types: LOCAL_TYPES });
  } catch (e) {
    if (e.name !== 'AbortError') status(`Could not open a file: ${e.message}`, 'bad');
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

const hasSavePicker = () => typeof showSaveFilePicker === 'function';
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
async function saveAs() {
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
  const name = suggestedName({ local: loc ? null : local, path: loc?.path, deck: isDeckDoc() });
  let handle;
  try {
    handle = await showSaveFilePicker(saveOptions(name));
  } catch (e) {
    if (e.name !== 'AbortError') status(`Could not save: ${e.message}`, 'bad');
    return false;
  }
  // (the line endings and byte-order mark of the file it came from; always UTF-8)
  const f = (loc ? state.doc.format : local?.format) || PLAIN_FORMAT;
  const format = { eol: f.eol, bom: f.bom, utf8: true };
  const text = src().value;
  let lastModified;
  try {
    lastModified = await writeHandle(handle, text, format);
  } catch (e) {
    status(`Could not save ${handle.name}: ${e.message}`, 'bad');
    return false;
  }
  if (loc) {
    status(`Saved a copy of ${basename(loc.path)} as ${handle.name} on this computer.`);
    return true;
  }
  if (state.loc) { // (a repository's file was opened meanwhile)
    status(`Saved the scratchpad as ${handle.name}.`);
    return true;
  }
  setLocal({ id: newLocalId(), name: handle.name, handle, format, known: { lastModified, text } });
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
function saveLocal(force = false) {
  if (!local?.handle || state.loc) return Promise.resolve(false);
  localSaving ??= writeLocal(local, force).finally(() => { localSaving = null; });
  return localSaving;
}

async function writeLocal(l, force) {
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
    const text = src().value;
    const lastModified = await writeHandle(handle, text, l.format);
    l.known = { lastModified, text };
    keepKnown(l);
    updateDirty();
    updateCommitButton();
    status(`Saved ${name}.`);
    return true;
  } catch (e) {
    status(`Could not save ${name}: ${e.message}. ${hasSavePicker() ? 'Save it as another file, or download it' : 'Download it'} instead.`, 'bad');
    return false;
  }
}

// ---------------------------------------------------------------- view, panels, theme

// A phone shows one panel at a time and does not offer "both"; what is chosen there is kept
// apart from the choice for wider screens, which the same browser may also have.
function setView(v) {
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
  lineTops = null;
  previewBlocks = null;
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
  lineTops = null;
  previewBlocks = null;
  placeSplits();
}

function closeDrawer() {
  if (narrow.matches && !$('workspace').classList.contains('nofiles')) setFilesVisible(false);
}

function savePrefs() {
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
      lineTops = null;
      previewBlocks = null;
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
        lineTops = null;
        previewBlocks = null;
      };
      h.addEventListener('pointermove', move);
      h.addEventListener('pointerup', up);
      h.addEventListener('pointercancel', up);
    });
  }
  new ResizeObserver(() => {
    placeSplits();
    lineTops = null;
    previewBlocks = null;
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

/** Where the text at `pos` is drawn in the editor, wrapping included: its top and bottom. */
function caretBox(pos) {
  const ta = src();
  const pad = prepareMirror();
  const mark = document.createElement('span');
  mark.textContent = '\u200b';
  mirror.replaceChildren(document.createTextNode(ta.value.slice(0, pos)), mark);
  const top = mark.offsetTop + pad;
  const bottom = top + mark.offsetHeight;
  mirror.replaceChildren();
  return { top, bottom };
}

/** Scroll the editor so that the caret is in sight, if it is not (`at`: where in the panel, then). */
function keepCaretInView(at = 1 / 3) {
  const ta = src();
  if (document.activeElement !== ta) return;
  const { top, bottom } = caretBox(ta.selectionEnd);
  if (top < ta.scrollTop || bottom > ta.scrollTop + ta.clientHeight) {
    ta.scrollTop = Math.max(0, top - ta.clientHeight * at);
  }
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
  const moved = () => { previewBlocks = null; };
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
    leaving = true;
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
  for (const ev of ['pageshow', 'keydown', 'pointerdown']) addEventListener(ev, () => { leaving = false; }, true);
  addEventListener('beforeunload', (e) => {
    leaving = true;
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
