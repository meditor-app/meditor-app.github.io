// What the modules of the page (src/ui.js, src/ui/*.js) share: the page's state, local
// storage, the drafts, and the small helpers every part uses (an element by its id, the
// status bar, a toast).
//
// A module cannot assign another's variables (an imported binding is read-only): what one
// module changes is its own variable, which the others read; what several change is a
// property of an object of the module it belongs to (state here, active in document.js,
// sync in scrollsync.js…).

import { GitHub } from '../github.js';
import { Drafts, ParsedDrafts } from '../drafts.js';
import { report } from './errors.js';
import { setHtml } from './html.js';

export const $ = (id) => document.getElementById(id);
export const IS_MAC = /mac|iphone|ipad/i.test(navigator.userAgentData?.platform || navigator.platform || '');
/** What the shortcut functions of find.js look at in a key event. */
export const keyInfo = (e) => ({
  key: e.key, code: e.code, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey, shiftKey: e.shiftKey,
  altGraph: !!e.getModifierState?.('AltGraph'),
});
export const K = {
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
  localDraft: 'meditor:file:', // + id: the text of a file on this computer open in a tab of its own
  tabs: 'meditor:tabs', // the open tabs (src/ui/tabs.js)
  vimHinted: 'meditor:vimhint', // vim's first-time hint was shown (src/ui/vim.js)
};
export const PIXEL = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';

// (a long draft is parsed once, not at every read: drafts.js ParsedDrafts)
const parsed = new ParsedDrafts();
const isDraft = (k) => k === K.scratch || k.startsWith(K.draft);
export const store = {
  get(k, fallback = null) {
    try {
      const v = localStorage.getItem(k);
      return v === null ? fallback : isDraft(k) ? parsed.parse(k, v) : JSON.parse(v);
    } catch { return fallback; }
  },
  /** Whether anything is stored under `k` (without reading it as JSON). */
  has(k) {
    try { return localStorage.getItem(k) !== null; } catch { return false; }
  },
  /** False when storage refused it (private mode, or full). */
  set(k, v) {
    try {
      const raw = JSON.stringify(v);
      localStorage.setItem(k, raw);
      if (isDraft(k)) parsed.keep(k, raw, v);
    } catch {
      parsed.forget(k);
      return false;
    }
    if (k.startsWith(K.draft)) draftStored(k);
    return true;
  },
  del(k) {
    parsed.forget(k);
    try { localStorage.removeItem(k); } catch { /* ignore */ }
    if (k.startsWith(K.draft)) draftStored(k);
  },
};
/** A draft was stored or deleted, by this tab (its backup, if on, follows: see "backups"). */
let draftStored = () => {};
/** Sets what is done when a draft is stored or deleted (see "backups"). */
export function onDraftStored(fn) {
  draftStored = fn;
}

export const drafts = new Drafts(store);

export const state = {
  gh: new GitHub(null),
  user: null,
  repos: null,
  // (loc, doc, pending, and repo, tree and branches: the open document's, see document.js;
  // repo: slimRepo of its repository, tree: its file list { truncated, entries, ref })
  open: new Set(), // expanded directories
  renderer: 'local', // how Markdown is rendered: 'local', 'github' or 'jimbeamer' (slides, or a document)
  deckRenderer: 'jimbeamer', // and a jimbeamer deck (each kind keeps the choice made for it)
  view: 'split', // what is shown: edit, split or preview
  wideView: 'split', // the view chosen on wider screens
  phoneView: 'edit', // and on a phone, which shows one panel at a time
  filesPref: true, // the file list shown beside the panels on wider screens
  mdOnly: false, // the file list shows only the Markdown files
  notText: new Map(), // repo path -> why it is not opened (binary, too large), found on opening
  sync: true,
  vim: false, // vim's key bindings in the source (src/ui/vim.js)
  images: new Map(), // repo image path -> object URL (private repositories)
  loading: 0,
};

// The screen sizes at which the layout changes (app.css asks the same questions): narrow
// screens show the file list as a drawer, phones one panel at a time.
export const narrow = matchMedia('(max-width: 900px), (max-height: 500px) and (max-width: 960px)');
export const phone = matchMedia('(max-width: 640px)');

// ---------------------------------------------------------------- small helpers

let toastTimer;
/**
 * A message for a moment; `action`: [label, fn], a button after it (an undo, say). A screen
 * reader says it when it is done with what it is saying (role=status); `error`: something
 * failed, and it interrupts for it (role=alert).
 */
export function toast(html, ms = 4000, { action = null, error = false } = {}) {
  const t = $('toast');
  t.setAttribute('role', error ? 'alert' : 'status');
  setHtml(t, html);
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

export function status(text, kind = '') {
  const s = $('status');
  s.textContent = text;
  s.className = `status ${kind}`;
}

export async function busy(label, fn) {
  state.loading++;
  status(label + '…');
  try {
    return await fn();
  } catch (e) {
    status(e.message || String(e), 'bad');
    report(e, label);
    throw e;
  } finally {
    state.loading--;
    if (!state.loading && $('status').textContent === label + '…') {
      status('');
      draftWarning(); // what is only in this tab, said again
    }
  }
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
export function draftWarning() {
  const why = drafts.unstored;
  if (why) status((draftWarned = DRAFT_WARN[why]()), 'bad');
  else if (draftWarned && $('status').textContent === draftWarned) status('');
  if (!why) draftWarned = '';
}

export function el(tag, cls = '', text = '') {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
}
