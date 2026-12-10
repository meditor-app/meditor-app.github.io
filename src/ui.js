// The page: boot() starts it, and wires its controls to what they do. Its parts (account,
// repository and file navigation, the editor, the preview, commits…) are the modules in
// src/ui/; they and this module are the only ones that touch the DOM.

import { escapeHtml } from './markdown.js';
import { GitHub } from './github.js';
import { AUTH_KEY, keepSignIn } from './auth.js';
import { findShortcut, commandHeld, quickOpenShortcut, keyLetter } from './find.js';
import { LOCAL_ACCEPT, launchPick } from './localfile.js';
import {
  credStore, auth, useCredentials, signInWithToken, signInWithGitHub, finishSignIn, signOut, accountChanged,
  showAccount, openSignin,
} from './ui/account.js';
import {
  backups, showBackupStatus, openBackupDialog, onBackupSwitch, setBackup, deleteOwnBackup,
} from './ui/backups.js';
import { nextBrokenLink } from './ui/brokenlinks.js';
import { initChanges } from './ui/changes.js';
import { commitSet, openCommitDialog, showDiff, doCommit, wireCommitDialog } from './ui/commit.js';
import { $, IS_MAC, keyInfo, K, store, drafts, state, narrow, phone, toast, busy } from './ui/context.js';
import { renderer, setRenderer, eachSource, onDropSource, local, active, tabs, isDeckDoc, isMdDoc } from './ui/document.js';
import { onDownloadClick } from './ui/download.js';
import { initFmtbar } from './ui/fmtbar.js';
import { report, started, setDocumentInfo } from './ui/errors.js';
import { onShareClick } from './ui/share.js';
import { pruneKept, openHistory, fileHistory } from './ui/drafthistory.js';
import {
  subst, applySubstitution, initSubstitution, command, onInput, updateStats, onKeyDown,
} from './ui/editor.js';
import { suggestMoveMessage, doFileAction, openNewDialog, createNew } from './ui/fileops.js';
import { find, openFind, step, initFind } from './ui/findbar.js';
import { gutter, setLineNumbers, scrollGutter, gutterResized, initGutter } from './ui/gutter.js';
import { hl, drawSource, fitHl, scrollHl } from './ui/highlighting.js';
import { lifecycle, closeIdb } from './ui/idb.js';
import { initInstall } from './ui/install.js';
import { saveDraftNow, askKeep, onStorage } from './ui/keepdrafts.js';
import { openLocal, pickLocal, saveAs, saveLocal } from './ui/localfiles.js';
import { menuFor, closeMenu, onMenuKey } from './ui/menus.js';
import { onSrcMoreClick, onSrcSettingsClick, onViewSettingsClick } from './ui/srcmenu.js';
import { go, route, switchBranch, showKeptAtBoot } from './ui/navigation.js';
import { onPaste, onDragOver, onDrop } from './ui/paste.js';
import { renderPreview } from './ui/preview.js';
import { onPreviewClick, onPreviewCopy, onPreviewDblClick } from './ui/previewevents.js';
import { steps, applySteps, initSteps, present } from './ui/steps.js';
import { openQuick, initQuick } from './ui/quickswitch.js';
import { onRecentClick } from './ui/recent.js';
import { initTabs, restoreTabs, saveTabs, onTabKey, anyLocalDirty, forgetRepos, closeDoc } from './ui/tabs.js';
import { refreshRepos, openRepoDialog, renderRepoList, openByUrl } from './ui/repos.js';
import { forgetPrivate } from './ui/repocache.js';
import { sync, syncFrom } from './ui/scrollsync.js';
import { initSuggest } from './ui/suggest.js';
import { initTypography } from './ui/typography.js';
import { initVim, setVim } from './ui/vim.js';
import { renderTree, initTree } from './ui/tree.js';
import {
  setView, setFilesVisible, closeDrawer, savePrefs, initSplits, initViewport, initTheme,
} from './ui/view.js';

// ---------------------------------------------------------------- boot

/**
 * Ctrl+S (and vim's :w): the commit dialog for a repository's file, or the file on this
 * computer saved (or saved as one). 'dialog', or whether the file was saved.
 */
function save() {
  if (state.loc) {
    openCommitDialog();
    return Promise.resolve('dialog');
  }
  return (local?.handle ? saveLocal() : saveAs()).then((ok) => ok !== false, () => false); // (or download(), without showSaveFilePicker)
}

/**
 * What the diagnostics report says of the open document: its kind only. Not a repository
 * file's repository, branch or path, which may be private and the report is for an issue
 * (#129). (An error's message may name them: the dialog says so.)
 */
function documentInfo() {
  const d = active;
  const what = d.kind === 'repo' && d.loc ? `a file of a ${d.repo?.visibility ?? 'not yet read'} repository${isMdDoc() ? ', Markdown' : ''}`
    : d.kind === 'local' ? 'a file on this computer, in a tab of its own'
      : d.kind === 'scratch' ? `the scratchpad${local ? ` (a file on this computer${local.handle ? '' : ', without a handle'})` : ''}`
        : d.kind;
  const deck = d.kind !== 'blank' && isDeckDoc() ? ', a jimbeamer deck' : '';
  return `${what}${deck}; rendered by ${renderer()}; ${tabs.items.length} tab(s); ${state.user ? `signed in (${auth.kind === 'app' ? 'GitHub App' : 'token'})` : 'signed out'}`;
}

export async function boot() {
  setDocumentInfo(documentInfo);
  initTheme();
  initInstall();
  initSplits();
  initViewport();
  initFmtbar();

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
  gutter.on = prefs.lineNumbers !== false;
  $('lineNumbers').checked = gutter.on;
  $('sources').classList.toggle('numbered', gutter.on);
  initTypography(prefs);
  applySubstitution();
  steps.on = prefs.overlays === 'step';
  $('overlays').checked = steps.on;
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
  $('share').addEventListener('click', onShareClick);
  $('srcMore').addEventListener('click', onSrcMoreClick);
  $('srcSettings').addEventListener('click', onSrcSettingsClick);
  $('viewSettings').addEventListener('click', onViewSettingsClick);
  $('commit').addEventListener('click', () => save()); // (commit…, or in the scratchpad save / save as… / download)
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

  // editor (each open document has a textarea of its own: see document.js)
  const resized = new ResizeObserver((entries) => {
    fitHl();
    for (const e of entries) gutterResized(e.target);
  });
  eachSource((ta) => {
    ta.addEventListener('input', onInput);
    ta.addEventListener('keydown', onKeyDown);
    ta.addEventListener('paste', onPaste);
    ta.addEventListener('dragover', onDragOver);
    ta.addEventListener('drop', onDrop);
    for (const ev of ['keyup', 'click', 'select', 'selectionchange']) ta.addEventListener(ev, updateStats);
    ta.addEventListener('scroll', () => {
      scrollHl();
      scrollGutter();
      syncFrom('editor');
    }, { passive: true });
    resized.observe(ta);
  });
  onDropSource((ta) => resized.unobserve(ta));
  $('highlight').addEventListener('change', (e) => {
    hl.on = e.target.checked;
    savePrefs();
    drawSource();
  });
  $('lineNumbers').addEventListener('change', (e) => {
    setLineNumbers(e.target.checked);
    savePrefs();
  });
  initGutter();
  initChanges(prefs, savePrefs);
  initSubstitution();
  initFind();
  initSuggest();
  initQuick({ save });
  initVim({ save, quit: () => { if (tabs.active) closeDoc(tabs.active); } });
  setVim(prefs.vim === true);
  $('brokenLinks').addEventListener('click', nextBrokenLink);
  $('previewScroll').addEventListener('scroll', () => syncFrom('preview'), { passive: true });
  // (on its scroller: each tab has its own page, the one in front #preview, see preview.js)
  $('previewScroll').addEventListener('click', onPreviewClick);
  $('previewScroll').addEventListener('dblclick', onPreviewDblClick);
  $('previewScroll').addEventListener('copy', onPreviewCopy);
  // an image that loads (or is swapped in) or a <details> that opens moves the blocks below
  // it; neither event bubbles, so they are caught on the way down (#31)
  const moved = () => { sync.previewBlocks = null; };
  $('previewScroll').addEventListener('load', moved, true);
  $('previewScroll').addEventListener('toggle', moved, true);
  $('renderer').addEventListener('change', (e) => {
    setRenderer(e.target.value);
    savePrefs();
    renderPreview(true);
  });
  $('overlays').addEventListener('change', (e) => {
    steps.on = e.target.checked;
    savePrefs();
    applySteps();
  });
  initSteps();
  $('present').addEventListener('click', present);
  $('syncScroll').addEventListener('change', (e) => {
    state.sync = e.target.checked;
    savePrefs();
  });

  // files
  initTree();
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
  $('branch').addEventListener('change', (e) => switchBranch(e.target.value));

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
        // the repositories may look different now (private, writable): read again as each
        // tab is shown
        forgetRepos();
        go(state.loc || null, true);
      }
    } catch (err) {
      report(err, 'signing in with a token');
      $('signinError').textContent = err.status === 401 ? 'GitHub did not accept this token.' : err.message;
      $('signinError').hidden = false;
    } finally {
      $('signinGo').disabled = false;
    }
  });
  $('ghSignin').addEventListener('click', () => {
    signInWithGitHub().catch((err) => {
      $('signinError').textContent = report(err, 'signing in with GitHub').message;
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
  $('fileHistOpen').addEventListener('click', fileHistory);
  // (draftexport.js, with what it needs, is loaded when drafts are first exported or imported)
  const draftExport = () => import('./ui/draftexport.js');
  $('exportDrafts').addEventListener('click', () => draftExport().then((m) => m.exportDrafts()).catch((e) => toast(escapeHtml(report(e, 'exporting the drafts').message), 8000, { error: true })));
  $('importOpen').addEventListener('click', () => $('importFile').click());
  $('importFile').addEventListener('change', (e) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (f) draftExport().then((m) => m.importDrafts(f)).catch((err) => toast(escapeHtml(report(err, 'reading drafts to import').message), 8000, { error: true }));
  });
  $('importForm').addEventListener('submit', (e) => {
    e.preventDefault();
    $('importGo').disabled = true;
    draftExport().then((m) => m.doImport()).catch((err) => {
      $('importError').textContent = report(err, 'importing drafts').message;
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
  wireCommitDialog();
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
    if (onTabKey(e)) return;
    if (e.key === 'Escape' && !document.querySelector('dialog[open]')) closeDrawer();
    const mod = e.ctrlKey || e.metaKey;
    // a deck presented (the browser would reload the page)
    if (e.key === 'F5' && !mod && !e.altKey && !e.shiftKey && !$('present').hidden && !document.querySelector('dialog[open]')) {
      e.preventDefault();
      present();
      return;
    }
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
    const k = keyLetter(keyInfo(e), IS_MAC); // (on a Russian layout too: 'ы' is S's place)
    // not over a dialog: Ctrl+S would reopen (and so reset) the commit dialog (#122), Ctrl+O
    // stack a dialog on another; Ctrl+S is still kept from the browser's 'save page'
    if (document.querySelector('dialog[open]')) {
      if (k === 's') e.preventDefault();
      return;
    }
    if (k === 's') {
      e.preventDefault();
      save();
    } else if (k === 'o') {
      e.preventDefault();
      openRepoDialog();
    }
  });
  // the address changed by hand, a link to a fragment, back and forward: popstate is fired for
  // each (hashchange too, for most, which would open the same twice: #129). What the page
  // changes itself (pushState, replaceState) fires neither: go() routes.
  addEventListener('popstate', route);
  // signing in or out in another tab (sessionStorage changes are not shared, so no event for them)
  auth.onchange = accountChanged;
  addEventListener('storage', (e) => { if (e.key === AUTH_KEY || e.key === null) auth.sync(); });
  addEventListener('pagehide', () => {
    lifecycle.leaving = true;
    saveDraftNow();
    saveTabs();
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
    if (drafts.pending || anyLocalDirty()) e.preventDefault();
  });
  addEventListener('storage', onStorage);

  // tokens pasted before sign-in through GitHub existed
  const old = credStore.get(K.oldToken);
  if (old && !auth.creds) {
    try { credStore.remember = !!localStorage.getItem(K.oldToken); } catch { /* ignore */ }
    auth.usePat(old);
  }
  credStore.del(K.oldToken);

  initTabs();
  restoreTabs();
  // the file the address names, as it was last read here, while GitHub is asked (#132)
  const kept = showKeptAtBoot().catch((e) => report(e, 'showing the file as it was last read'));
  // back from github.com, or signed in from before; then go wherever the address says
  await finishSignIn();
  if (auth.creds && !state.user) {
    try {
      await useCredentials();
    } catch (e) {
      report(e, 'checking the sign-in');
      if (!keepSignIn(e)) {
        auth.save(null);
        forgetPrivate();
        toast('Your GitHub sign-in has expired; please sign in again.', 4000, { error: true });
      } else {
        // offline or rate-limited: carry on with what we have
        state.gh = new GitHub(auth);
      }
    }
  }
  showAccount();
  await kept;
  await route();
  updateStats();
  // files opened with the installed app, from the operating system (manifest "file_handlers"):
  // the launch's, now that the page is ready, and those of later launches, which come to this
  // same window (manifest "launch_handler": focus-existing); several, a tab each (one after
  // the other: the first may go into the scratchpad, the next then into tabs of their own)
  if (window.launchQueue?.setConsumer) {
    let launched = Promise.resolve();
    window.launchQueue.setConsumer((params) => {
      const pick = launchPick(params?.files);
      if (!pick) return;
      pick.handles.forEach((handle, i) => {
        const note = i === pick.handles.length - 1 ? pick.note : '';
        launched = launched.then(() => openLocal({ handle }, note)).catch((e) => report(e, 'opening a file the app was launched with', { notice: true }));
      });
    });
  }
  setTimeout(() => pruneKept().catch((e) => report(e, 'pruning the draft history')), 10000);
  started();
}
