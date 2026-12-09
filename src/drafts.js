// Unsaved text kept in this browser so that it survives a reload or a closed tab: a draft
// per file (and branch), and the scratchpad. Pure apart from the store it is handed (local
// storage in the page, a Map in the tests); the page (src/ui/) shows what it decides.
//
// Every tab of the site, and the installed app beside them, share that one storage, so a tab
// writes or deletes a draft only when the user changed the text in that tab since it was
// opened or last saved, and never deletes a draft newer than the one it opened or wrote:
// another tab wrote it. A draft made before the file changed on GitHub stays until the user
// restores it, discards it or commits. What storage refuses (it is full) is kept in memory,
// and the tab asks before it is closed for as long as anything is.

import { basename } from './links.js';
import { isMarkdown } from './filetypes.js';

/** @typedef {{text: string, sha?: string|null, at?: number}} Draft */
/** @typedef {{get(k: string): any, set(k: string, v: any): boolean, del(k: string): void}} Store */

/** What a new file starts with: a heading made of its name if it is Markdown, else nothing. */
export function newFileText(path) {
  if (!isMarkdown(path)) return '';
  const title = basename(path).replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ');
  return `# ${title.charAt(0).toUpperCase()}${title.slice(1)}\n\n`;
}

/**
 * Opening a file (`base` and `sha` as on GitHub; `sha` null for a new file): the text to show,
 * and whether it is a draft restored ('restored') or one made before the file changed on
 * GitHub ('conflict', the file's text shown). `drop`: the draft says nothing (it is the
 * file's text, or the heading a new file starts with, left by older versions) and can go.
 */
export function draftOnOpen(draft, { base, sha, isNew }, template = '') {
  if (draft && draft.text !== base && !(isNew && draft.text === template)) {
    return draft.sha === sha ? { text: draft.text, kind: 'restored', drop: false } : { text: base, kind: 'conflict', drop: false };
  }
  return { text: isNew ? template : base, kind: null, drop: !!draft };
}

/**
 * What saving does to the stored draft: 'set' it to the text, 'del' it, or 'keep' it.
 * `base` is null for the scratchpad (always kept), `seen` when the draft this tab opened or
 * last wrote was written, `conflict` while a draft made before the file changed on GitHub
 * waits for the user.
 */
export function draftAction({ stored, text, base, edited, conflict, seen }) {
  if (!edited) return 'keep'; // nothing changed here: what is stored is as fresh, or another tab's
  if (conflict) return 'keep';
  if (base === null || text !== base) return 'set';
  return stored && (stored.at || 0) > seen ? 'keep' : 'del';
}

/** A stored value as a draft: the scratchpad was a bare string before drafts had a time. */
const asDraft = (v) => (typeof v === 'string' ? { text: v, at: 0 } : v && typeof v.text === 'string' ? v : null);

// ---------------------------------------------------------------- reading drafts once
//
// A draft is read back from local storage often: as it is saved (what is stored before it,
// for the draft history and to tell another tab's draft from this one's), as tabs are
// switched, as other tabs store theirs. A long document's draft is megabytes of JSON, and
// parsing it again each time took most of a save (#132). So the last few long drafts read or
// written are kept parsed, beside the JSON they were stored as: if storage still holds that
// very JSON (one native comparison; another tab may have written something else), the
// parsed draft is the same, and a copy of it is returned. (Local storage itself stays the one
// truth: every read still reads it.)

/** How long the JSON must be to be worth keeping parsed. */
export const PARSE_KEEP = 10000;

/** A flat object (a draft): its copy; anything else, null (not kept). */
const flatCopy = (v) => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  for (const x of Object.values(v)) if (x && typeof x === 'object') return null;
  return { ...v };
};

export class ParsedDrafts {
  constructor(size = 4) {
    this.size = size;
    /** @type {Map<string, {raw: string, value: object}>} key -> the JSON stored and its value */
    this.kept = new Map();
  }

  /** The value of `raw`, the JSON stored under `key`: as JSON.parse(raw) would give it. */
  parse(key, raw) {
    const e = this.kept.get(key);
    if (e && e.raw === raw) return { ...e.value };
    const v = JSON.parse(raw);
    this.keep(key, raw, v);
    return v;
  }

  /** `raw` (JSON.stringify(value)) is what is stored under `key` now. */
  keep(key, raw, value) {
    this.kept.delete(key);
    const copy = raw.length >= PARSE_KEEP ? flatCopy(value) : null;
    if (!copy) return;
    this.kept.set(key, { raw, value: copy });
    for (const k of this.kept.keys()) if (this.kept.size > this.size) this.kept.delete(k);
  }

  forget(key) { this.kept.delete(key); }
}

/** The drafts as one tab sees them: the open document's, and what it has not managed to store. */
export class Drafts {
  /** @param {Store} store */
  constructor(store, now = () => Date.now()) {
    this.store = store;
    this.now = now;
    // key -> draft that storage refused, or held back by a conflict; `older`: the draft it
    // waits on, when that one is only here too
    this.memory = new Map();
    this.key = null;
    this.base = null;
    this.sha = null;
    this.edited = false; // the user changed the text since it was opened or last saved
    this.conflict = false;
    this.seen = 0;
  }

  #open(key, base, sha, stored) {
    this.key = key;
    this.base = base;
    this.sha = sha;
    this.edited = false;
    this.conflict = false;
    this.seen = stored?.at || 0;
  }

  /**
   * What is known of the open document (its key, base, and whether it was edited since it
   * was saved). With several documents open (tabs), each keeps its own: it is swapped in
   * when its tab is put in front. Null: no document.
   */
  get session() {
    if (!this.key) return null;
    const { key, base, sha, edited, conflict, seen } = this;
    return { key, base, sha, edited, conflict, seen };
  }

  set session(s) {
    this.key = s?.key ?? null;
    this.base = s?.base ?? null;
    this.sha = s?.sha ?? null;
    this.edited = !!s?.edited;
    this.conflict = !!s?.conflict;
    this.seen = s?.seen ?? 0;
  }

  /** Opens the scratchpad kept under `key`; returns its text. */
  openScratch(key, welcome) {
    const stored = asDraft(this.store.get(key));
    this.#open(key, null, null, stored);
    const mem = this.memory.get(key);
    if (mem) {
      this.edited = true;
      return mem.text;
    }
    return stored ? stored.text : welcome;
  }

  /**
   * Opens a file; returns what draftOnOpen says, the stored draft (`draft`), and `unsaved`
   * when the text shown is one this tab could not store before.
   */
  openFile(key, doc, template = '') {
    const stored = asDraft(this.store.get(key));
    const mem = this.memory.get(key);
    // what this tab could not store is newer than what is stored; made before the file
    // changed on GitHub, it is offered as a stored one would be
    const older = mem && (mem.sha !== doc.sha ? mem : mem.older);
    const draft = older ? { text: older.text, sha: older.sha, at: older.at } : stored;
    const r = draftOnOpen(draft, doc, template);
    if (r.drop && !older) this.store.del(key);
    else if (r.drop && older === mem) this.memory.delete(key);
    else if (r.drop) delete mem.older;
    this.#open(key, doc.base, doc.sha, stored);
    this.conflict = r.kind === 'conflict';
    if (mem && mem.sha === doc.sha) {
      this.edited = true;
      return { ...r, text: mem.text, kind: this.conflict ? 'conflict' : null, draft, unsaved: true };
    }
    return { ...r, draft, unsaved: !!older && !r.drop };
  }

  /** The user changed the text. */
  edit() { this.edited = true; }

  /**
   * Saves the text if this tab changed it. `ok` is false when storage refused it; `stored`:
   * the draft that was stored before (undefined if it was not read: nothing to save).
   */
  save(text) {
    if (!this.key) return { action: 'keep', ok: true };
    // (unedited, nothing is saved, whatever is stored: not read for nothing)
    if (!this.edited) return { action: 'keep', ok: true };
    const stored = asDraft(this.store.get(this.key));
    const action = draftAction({ stored, text, base: this.base, edited: this.edited, conflict: this.conflict, seen: this.seen });
    const draft = this.base === null ? { text, at: this.now() } : { text, sha: this.sha, at: this.now() };
    if (action === 'set') {
      if (this.store.set(this.key, draft) === false) {
        this.memory.set(this.key, draft);
        return { action, ok: false, stored };
      }
      this.seen = draft.at;
    } else if (action === 'del') {
      this.store.del(this.key);
    } else {
      // held back by a conflict: the edits stay in this tab, and in memory if it opens another
      // (with the draft they wait on, if that is only in memory)
      const mem = this.memory.get(this.key);
      const older = mem && (mem.sha !== this.sha ? mem : mem.older);
      this.memory.set(this.key, older ? { ...draft, older: { text: older.text, sha: older.sha, at: older.at } } : draft);
      return { action, ok: false, stored };
    }
    this.memory.delete(this.key);
    this.edited = false;
    return { action, ok: true, stored };
  }

  /** Edits this tab has not stored, of any document (to ask before the page is left). */
  get pending() { return this.edited || this.memory.size > 0; }

  /**
   * Why text is only in this tab: 'held' (the open document's edits wait on an older draft),
   * 'full' (storage refused it), 'other' (another document's), or null.
   */
  get unstored() {
    const mine = this.memory.get(this.key);
    if (mine) return this.conflict && mine.sha === this.sha ? 'held' : 'full';
    return this.memory.size ? 'other' : null;
  }

  /** The user restored the draft made before the file changed on GitHub (and edits it now). */
  resolve() {
    this.conflict = false;
    delete this.memory.get(this.key)?.older;
  }

  /** The user discarded the draft. */
  discard() {
    if (!this.key) return;
    this.store.del(this.key);
    this.memory.delete(this.key);
    this.conflict = false;
    this.edited = false;
  }

  /** The file's latest version became the base; the draft must name it, so it is saved again. */
  rebase(base, sha) {
    this.base = base;
    this.sha = sha;
    this.edited = true;
  }

  /**
   * The text under `key` was committed as `sha`: its draft goes, unless another tab wrote a
   * newer one. For another document than the open one, `at` is the time of the draft that
   * was committed (a newer one stays).
   */
  committed(key, base, sha, at = Infinity) {
    const stored = asDraft(this.store.get(key));
    const seen = key === this.key ? this.seen : at;
    if (!stored || (stored.at || 0) <= seen) this.store.del(key);
    if (key === this.key || (this.memory.get(key)?.at || 0) <= at) this.memory.delete(key);
    if (key !== this.key) return;
    this.base = base;
    this.sha = sha;
    this.conflict = false;
    this.edited = false;
  }

  /** The open document is now kept under `key` (it was moved, or committed to a fork). */
  rename(key) {
    const mem = this.memory.get(this.key);
    if (mem) {
      this.memory.delete(this.key);
      this.memory.set(key, mem);
    }
    this.key = key;
  }

  /**
   * Another tab stored `value` under `key` (a 'storage' event): the draft to offer when it is
   * the open document's, newer than this tab's and not what it shows already; else null.
   * `stale`: it was made on another version of the file than this tab has (before it changed
   * on GitHub, or after), so taking it, then committing, would undo that change.
   */
  incoming(key, value, text) {
    const d = asDraft(value);
    if (key !== this.key || !d || (d.at || 0) <= this.seen || d.text === text) return null;
    return { ...d, stale: this.base !== null && (d.sha ?? null) !== this.sha };
  }

  /** This tab now shows the other tab's draft `d`, as stored. */
  take(d) {
    this.seen = d.at || 0;
    this.edited = false;
    this.conflict = false;
    this.memory.delete(this.key);
  }

  /** The user keeps this tab's text over the other tab's draft `d`: it is saved over it. */
  keepMine(d) {
    this.seen = d.at || 0;
    this.edited = true;
    this.conflict = false;
  }
}

// ---------------------------------------------------------------- committing several drafts
//
// The commit dialog lists every file of the open repository and branch with a draft in this
// browser: the open document (with the text in the editor, which may be newer than its
// draft) and the others, as stored. The checked ones go into one commit, each refused if the
// file is no longer the version its draft was made on.

/**
 * The drafts whose keys start with `prefix` (those of one repository and branch), by path:
 * from `stored` (local storage) and `memory` (what this tab could not store, newer than what
 * is), both iterables of [key, value]. `held`: the draft's edits wait, in this tab, on an
 * older draft made before the file changed on GitHub.
 * @returns {{key: string, path: string, text: string, sha: string|null|undefined, at: number, held: boolean}[]}
 */
export function listDrafts(prefix, stored, memory = []) {
  const found = new Map();
  const add = (key, v, mem) => {
    if (!key.startsWith(prefix) || key.length === prefix.length) return;
    const d = asDraft(v);
    if (!d) return;
    found.set(key, { key, path: key.slice(prefix.length), text: d.text, sha: d.sha, at: d.at || 0, held: !!(mem && v.older) });
  };
  for (const [k, v] of stored) add(k, v, false);
  for (const [k, v] of memory) add(k, v, true);
  return [...found.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/**
 * Why a draft of another file than the open one cannot be committed from the dialog, or
 * null: it was made on another version of the file than the one in the file list `tree`
 * ({entries, truncated}, of the same branch; null: not checked here), or it waits on an
 * older draft. Such a draft is opened first, where meditor shows what happened.
 */
export function draftBlocked(d, tree) {
  if (d.held) return 'an older draft of it waits: open it to restore or discard that one';
  if (d.sha === undefined) return 'it is not known which version of the file this draft was made on: open it first';
  if (!tree) return null;
  const e = tree.entries.find((x) => x.path === d.path);
  if (d.sha === null) return e ? 'it is on GitHub now, created since this draft of a new file was made: open it first' : null;
  if (!e) return tree.truncated ? null : 'it is no longer on GitHub (deleted or moved): open it first';
  if (e.type !== 'file') return 'it is a directory on GitHub now';
  return e.sha === d.sha ? null : 'it changed on GitHub since this draft was made: open it first';
}

/**
 * The files the commit dialog offers: the open document first (when `open.dirty`), checked,
 * then the other drafts, not checked, those that cannot be committed `blocked` (why).
 * @param {{key: string, path: string, text: string, sha: string|null, isNew: boolean, dirty: boolean}} open
 * @param {ReturnType<typeof listDrafts>} others (the open document's own draft is skipped)
 * @param {{entries: {path: string, type: string, sha?: string}[], truncated?: boolean}|null} tree
 */
export function commitRows(open, others, tree) {
  const rows = [];
  if (open.dirty) {
    rows.push({
      key: open.key, path: open.path, text: open.text, sha: open.isNew ? null : open.sha, at: Infinity,
      isNew: open.isNew, open: true, checked: true, blocked: null,
    });
  }
  for (const d of others) {
    if (d.key === open.key) continue;
    rows.push({
      key: d.key, path: d.path, text: d.text, sha: d.sha ?? null, at: d.at,
      isNew: d.sha === null, open: false, checked: false, blocked: draftBlocked(d, tree),
    });
  }
  return rows;
}

const nameList = (names) => (names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

/** A commit message for the files `rows` ({path, isNew}): "Update a.md and b.md", "Update 4 files". */
export function commitMessage(rows) {
  if (!rows.length) return '';
  const verb = rows.every((r) => r.isNew) ? 'Create' : 'Update';
  if (rows.length > 3) return `${verb} ${rows.length} files`;
  return `${verb} ${nameList(rows.map((r) => basename(r.path)))}`;
}

/**
 * Why the file as read from GitHub (getFile's answer, on the branch the commit starts from)
 * cannot take the draft `row` ({path, sha}: null for a new file), or null when it can.
 * `conflict`: the file is no longer the version the draft was made on.
 */
export function baseProblem(row, file) {
  if (row.sha === null) return file ? { conflict: true, message: `${row.path} already exists on GitHub.` } : null;
  if (!file) return { conflict: true, message: `${row.path} is no longer on GitHub: it was deleted or moved since your draft of it was made.` };
  if (file.sha !== row.sha) {
    return { conflict: true, message: `${row.path} changed on GitHub since your draft of it was made. Open it (your text is kept as a draft) and commit again.` };
  }
  if (file.text === null) return { conflict: false, message: `${row.path} is no longer a text file meditor can write.` };
  return null;
}

/**
 * The changes for commitChanges: each file ({path, text, format, sha}; sha null for a new
 * file) expected at its blob, then the images ({path, blobBase64}), which must be new.
 * Throws when two of them are at one path (images pasted into two drafts under one name).
 */
export function commitList(files, images = []) {
  const changes = [
    ...files.map((f) => ({ path: f.path, text: f.text, format: f.format, expect: f.sha ?? null })),
    ...images.map((i) => ({ path: i.path, blobBase64: i.blobBase64, expect: null })),
  ];
  const seen = new Set();
  for (const c of changes) {
    if (seen.has(c.path)) throw new Error(`Two of the files have an image at ${c.path}: commit them one at a time.`);
    seen.add(c.path);
  }
  return changes;
}

// ---------------------------------------------------------------- persistent storage
//
// A browser may clear a site's storage, drafts and all, when it runs short of room (Safari
// also after weeks unused), unless the site asked for it to be kept (navigator.storage.persist).
// meditor asks once there is something worth keeping, not on a bare visit: Firefox asks the
// user, and a question nobody needed is a nag. A refusal is remembered, and asked again only
// a week later, or once the page runs as an installed app (which browsers grant it readily).

/** How long a refused request to keep the drafts is not repeated. */
export const PERSIST_RETRY = 7 * 24 * 3600e3;

/**
 * Whether to ask the browser to keep this site's storage now: `last` is what was stored at
 * the last request ({at, app}: its time, and whether it was asked as an installed app), or
 * null; `installed`: the page runs as an installed app now.
 */
export function shouldAskPersist({ last, now, installed }) {
  if (!last || typeof last.at !== 'number' || !(last.at <= now)) return true;
  if (installed && !last.app) return true;
  return now - last.at >= PERSIST_RETRY;
}
