// What was read from GitHub, kept in this browser (#132): a branch's file list with its
// repository, and files' texts by their blob shas (src/nav.js says what of it may be shown,
// and how it is checked). On the next start the file in the address shows at once from it,
// and is then checked with GitHub (src/ui/navigation.js).
//
// It is a database of its own (idb.js), which can be lost at any time: anything it cannot do
// (no IndexedDB, a private window that refuses it, a full disk) it does without, and the page
// reads from GitHub as it would without it. Records are bounded, the least recently used
// forgotten first; a private repository's go on signing out (account.js), and are shown only
// to the account that read them.

import { treeKey, blobKey, mayShow, keptBlob, cachedLocation, evictions } from '../nav.js';
import { auth } from './account.js';
import { state } from './context.js';
import { dbDo } from './idb.js';

const DB = {
  name: 'meditor-cache',
  version: 1,
  quiet: true,
  upgrade(db) {
    // data: the records ({key, ...}); seen: of each, {key, used, bytes, private, user}, small,
    // which is what is written when one is used (a large file list is not written again)
    if (!db.objectStoreNames.contains('data')) db.createObjectStore('data', { keyPath: 'key' });
    if (!db.objectStoreNames.contains('seen')) db.createObjectStore('seen', { keyPath: 'key' });
  },
};
const STORES = ['data', 'seen'];

// at most this much kept: a few large file lists (one of 50,000 files is some 5 MB) and many files
const LIMITS = { maxItems: 400, maxBytes: 40e6 };
// a lookup that takes longer than this (a cold disk, a stuck database) is not waited for
const LOOKUP_WAIT = 400;

const who = () => ({ signedIn: !!auth.creds, login: state.user?.login ?? null });

/** Runs `fn` on the stores; whatever fails gives `fallback`. */
async function tx(mode, fn, fallback = null) {
  if (typeof indexedDB === 'undefined') return fallback;
  try {
    return await dbDo(DB, STORES, mode, fn);
  } catch {
    return fallback;
  }
}

const get = (key) => tx('readonly', (s) => s.data.get(key));

/** Marks records as used now (for the least recently used to go first). */
function touch(keys) {
  tx('readwrite', (s) => {
    for (const key of keys) {
      const r = s.seen.get(key);
      r.onsuccess = () => { if (r.result) s.seen.put({ ...r.result, used: Date.now() }); };
    }
  });
}

/**
 * What can be shown of `want` at once (nav.js cachedLocation), from what is kept, or null:
 * nothing kept, not to be shown to whoever is signed in, or not answered within LOOKUP_WAIT.
 */
export async function lookup(want) {
  if (!want?.ref || !want.path) return null;
  if (!auth.creds) forgetPrivate(); // (signed out, or the sign-in expired, since it was kept)
  const find = (async () => {
    const tk = treeKey(want);
    const kept = await get(tk);
    if (!mayShow(kept, who())) return null;
    const sha = keptBlob(want, kept);
    if (!sha) return null;
    const blob = await get(blobKey(sha));
    if (!mayShow(blob, who())) return null;
    const r = cachedLocation(want, kept, blob);
    if (r) touch([tk, blobKey(sha)]);
    return r;
  })();
  return Promise.race([find, new Promise((ok) => { setTimeout(() => ok(null), LOOKUP_WAIT); })]);
}

/**
 * A file's text kept by its blob `sha` (a LaTeX file's included files, src/ui/texincludes.js),
 * or null: none kept, not to be shown to whoever is signed in, or not answered in LOOKUP_WAIT.
 */
export async function keptText(sha) {
  if (!sha) return null;
  const find = get(blobKey(sha)).then((blob) => {
    if (!mayShow(blob, who()) || typeof blob?.text !== 'string') return null;
    touch([blobKey(sha)]);
    return blob.text;
  });
  return Promise.race([find, new Promise((ok) => { setTimeout(() => ok(null), LOOKUP_WAIT); })]);
}

/** Keeps a record ({key, ...}) of `bytes`, of a repository that may be private. */
function put(rec, bytes, repo) {
  const priv = !!repo?.private;
  const user = priv ? state.user?.login ?? null : null;
  // (a private repository's, read before GitHub said who is signed in: not kept)
  if (priv && !user) return Promise.resolve();
  return tx('readwrite', (s) => {
    const r = s.seen.get(rec.key);
    r.onsuccess = () => {
      // (a blob in a public repository and a private one is the private one's too: it goes on signing out)
      const was = r.result;
      const p = priv || (!!was?.private && was.user === user);
      s.data.put({ ...rec, private: p, user: p ? user : null });
      s.seen.put({ key: rec.key, used: Date.now(), bytes, private: p, user: p ? user : null });
    };
  }).then(prune);
}

/** Keeps what loadLocation read (`r`): the branch's file list (`tree`, if read anew) with its repository, and the file's text, if any. */
export function remember({ repo, tree, file }) {
  if (!repo) return Promise.resolve();
  const done = [rememberText(repo, file)];
  // (`tree` may be changed in place later, a file renamed: it is copied as it is now)
  if (tree?.ref && tree.entries.length) done.push(put({ key: treeKey({ owner: repo.owner, name: repo.name, ref: tree.ref }), repo, tree }, 80 * tree.entries.length + 200, repo));
  return Promise.all(done);
}

/** Keeps a file's text, at its blob `file.sha` ({text, format, sha}), read from (or committed to) `repo`. */
export function rememberText(repo, file) {
  if (!file?.sha || typeof file.text !== 'string') return Promise.resolve();
  return put({ key: blobKey(file.sha), sha: file.sha, text: file.text, format: file.format }, 2 * file.text.length + 100, repo);
}

/** Forgets a branch's file list (`loc`: {owner, name, ref}): it has changed (a commit made here). */
export function forgetTree(loc) {
  const key = treeKey(loc);
  return tx('readwrite', (s) => {
    s.data.delete(key);
    s.seen.delete(key);
  });
}

/**
 * Forgets what was read from private repositories (signing out); `except`: the account whose
 * records stay (signed in as it: others' go).
 */
export function forgetPrivate(except = null) {
  return tx('readwrite', (s) => {
    const r = s.seen.getAll();
    r.onsuccess = () => {
      for (const rec of r.result) {
        if (!rec.private || (except && rec.user === except)) continue;
        s.data.delete(rec.key);
        s.seen.delete(rec.key);
      }
    };
  });
}

let pruning = null;
/** Forgets the least recently used records beyond LIMITS (once at a time). */
function prune() {
  pruning ??= tx('readwrite', (s) => {
    const r = s.seen.getAll();
    r.onsuccess = () => {
      for (const key of evictions(r.result, LIMITS)) {
        s.data.delete(key);
        s.seen.delete(key);
      }
    };
  }).finally(() => { pruning = null; });
  return pruning;
}
