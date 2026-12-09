// Tabs (#80): the documents open at once, in a row above the panels. Each is a repository's
// file (any repository and branch: `owner/name@ref:path` is its key), the scratchpad, or a
// file on this computer opened beside it. Opening a document already open focuses its tab;
// closing one never discards a draft. The list and the tab in front are kept per window
// (src/ui/tabs.js), and restored when the page is loaded again.
//
// Pure: the list as data, its keys, what is stored of it, and the keys that switch tabs.

import { isOwner, isRepoName, isSafePath, isSafeRef } from './github.js';
import { keyLetter } from './find.js';

/** The scratchpad's key. */
export const SCRATCH = 'scratch';

/** A repository file's key (and its draft's, after meditor:draft:). */
export const locKey = (loc) => `${loc.owner}/${loc.name}@${loc.ref}:${loc.path}`;

/** A local file's tab's key (one opened beside the scratchpad, `id` its own). */
export const localKey = (id) => `local:${id}`;

/**
 * The open documents, in the order of their tabs, and the one in front (`active`). Items
 * are whatever the page keeps of a document; `keyOf(item)` says which document it is (its
 * key may change: a file renamed, committed to a fork).
 */
export class TabList {
  constructor(keyOf) {
    this.keyOf = keyOf;
    this.items = [];
    this.active = null;
  }

  get size() { return this.items.length; }

  /** The tab of the document `key`, or null. */
  find(key) {
    return this.items.find((t) => this.keyOf(t) === key) ?? null;
  }

  /** Adds `item` after `after` (by default the tab in front; at the end without one). */
  add(item, after = this.active) {
    const i = after ? this.items.indexOf(after) : -1;
    if (i < 0) this.items.push(item);
    else this.items.splice(i + 1, 0, item);
    return item;
  }

  /** Puts `item` in front. */
  focus(item) {
    if (!this.items.includes(item)) throw new Error('not a tab of this list');
    this.active = item;
  }

  /**
   * Removes `item`; returns the tab to put in front instead when it was in front (the one
   * after it, else the one before; null when it was the last), else the one in front.
   */
  remove(item) {
    const i = this.items.indexOf(item);
    if (i < 0) return this.active;
    this.items.splice(i, 1);
    if (this.active !== item) return this.active;
    this.active = null;
    return this.items[i] ?? this.items[i - 1] ?? null;
  }

  /** The tab `dir` (1: next, -1: previous) from the one in front, round the end. */
  step(dir) {
    const n = this.items.length;
    if (!n) return null;
    const i = this.items.indexOf(this.active);
    return this.items[(((i < 0 ? 0 : i + dir) % n) + n) % n];
  }

  /** The `n`-th tab (from 1), as browsers number them: 9 is the last, however many there are. */
  nth(n) {
    if (n === 9) return this.items.at(-1) ?? null;
    return this.items[n - 1] ?? null;
  }

  /** Moves `item` to place `to` (from 0). */
  move(item, to) {
    const i = this.items.indexOf(item);
    if (i < 0) return;
    this.items.splice(i, 1);
    this.items.splice(Math.max(0, Math.min(to, this.items.length)), 0, item);
  }
}

// ---------------------------------------------------------------- kept over a reload
//
// What is stored of a tab: {loc} for a repository's file, {scratch: true}, or {local: id, name}
// (and `shared: true`, a text shared with a link)
// for a file on this computer (its handle and text are kept under that id: src/ui/localfiles.js).

const MAX_TABS = 50;

/** One stored tab, checked: as stored, or null if it is not one. */
export function storedTab(v) {
  if (!v || typeof v !== 'object') return null;
  if (v.scratch === true) return { scratch: true };
  if (typeof v.local === 'string' && /^[\w-]{1,80}$/.test(v.local)) {
    const t = typeof v.name === 'string' && v.name.length <= 255 ? { local: v.local, name: v.name } : { local: v.local };
    if (v.shared === true) t.shared = true;
    return t;
  }
  const l = v.loc;
  if (l && isOwner(l.owner) && isRepoName(l.name) && isSafeRef(l.ref) && isSafePath(l.path)) {
    return { loc: { owner: l.owner, name: l.name, ref: l.ref, path: l.path } };
  }
  return null;
}

/** The key of a stored tab. */
export const storedKey = (t) => (t.scratch ? SCRATCH : t.local ? localKey(t.local) : locKey(t.loc));

/**
 * The tabs as stored ({tabs, active}): those that are not tabs, or twice, dropped; `active`
 * the index of the one in front (or -1).
 */
export function readTabs(v) {
  const out = { tabs: [], active: -1 };
  if (!v || !Array.isArray(v.tabs)) return out;
  const seen = new Set();
  const want = Number.isInteger(v.active) ? v.active : -1;
  v.tabs.forEach((x, i) => {
    const t = storedTab(x);
    if (!t || out.tabs.length >= MAX_TABS) return;
    const k = storedKey(t);
    if (seen.has(k)) return;
    seen.add(k);
    if (i === want) out.active = out.tabs.length;
    out.tabs.push(t);
  });
  return out;
}

// ---------------------------------------------------------------- keys
//
// Ctrl+Tab and Ctrl+Shift+Tab, as in a browser; Ctrl+PageDown and Ctrl+PageUp; on a Mac
// also ⌥⌘→ and ⌥⌘←. Alt+1…9 (^1…9 on a Mac, where ⌥ and a digit type a character) the
// n-th tab, 9 the last. A browser keeps some of these for its own tabs (the page never sees
// them); an installed app's window gets them all. Ctrl+W (⌘W) closes the tab, but only in
// the installed app: in a browser it closes the browser's tab, which is what it is for there.

/**
 * What the key `k` ({key, code, ctrlKey, metaKey, altKey, shiftKey}) does to the tabs:
 * {go: 'next' | 'prev'}, {go: n} (1…9), {close: true}, or null. `app`: the page is an
 * installed app's window.
 */
export function tabShortcut(k, { mac = false, app = false } = {}) {
  const cmd = mac ? k.metaKey && !k.ctrlKey : k.ctrlKey && !k.metaKey;
  if (k.ctrlKey && !k.metaKey && !k.altKey && k.key === 'Tab') return { go: k.shiftKey ? 'prev' : 'next' };
  if (k.ctrlKey && !k.metaKey && !k.altKey && !k.shiftKey && (k.key === 'PageDown' || k.key === 'PageUp')) {
    return { go: k.key === 'PageDown' ? 'next' : 'prev' };
  }
  if (mac && k.metaKey && k.altKey && !k.ctrlKey && !k.shiftKey && (k.key === 'ArrowRight' || k.key === 'ArrowLeft')) {
    return { go: k.key === 'ArrowRight' ? 'next' : 'prev' };
  }
  const digit = /^Digit([1-9])$/.exec(k.code || '')?.[1];
  const nth = mac ? k.ctrlKey && !k.metaKey && !k.altKey : k.altKey && !k.ctrlKey && !k.metaKey;
  if (digit && nth && !k.shiftKey) return { go: Number(digit) };
  if (app && cmd && !k.altKey && !k.shiftKey && keyLetter(k, mac) === 'w') return { close: true }; // (a Russian 'ц' too)
  return null;
}
