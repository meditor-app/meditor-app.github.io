// The page's IndexedDB database: pasted images (see images.js), the drafts' earlier versions
// and the bin (history.js), and the files on this computer: the scratchpad's, and those open in
// tabs of their own (localfiles.js). And a second one, of what was read from GitHub, kept to
// show at once on the next start (repocache.js): it can be lost at any time, so it has a
// database of its own, never upgraded together with the first.

import { status } from './context.js';

// The database also keeps the drafts' earlier versions and the bin (see "draft history"):
// version 2 added their stores; and the scratchpad's file on this computer (see "local
// files"): version 3 added its store. An upgrade only adds the stores that are missing, so
// that what is there stays. A tab of an older version holding the database open lets go of
// it (onversionchange), and its later opens fail (VersionError) until it is reloaded.
export const IDB = { name: 'meditor', version: 3, store: 'images', versions: 'versions', bin: 'bin', files: 'files' };
// The database is never first opened while the page is being left (`lifecycle.leaving`): an open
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
const opened = new Map(); // a database's name -> the promise of this page's connection to it
const upgrades = new Set(); // the upgrades this page has under way: aborted when the page is left
// beforeunload or pagehide came, and no sign since that the user stayed (boot() says so too)
export const lifecycle = { leaving: false };

/** The page's database (IDB), its stores made as it is first opened. */
const MAIN = {
  name: IDB.name,
  version: IDB.version,
  upgrade(db) {
    const has = (n) => db.objectStoreNames.contains(n);
    if (!has(IDB.store)) db.createObjectStore(IDB.store, { keyPath: 'id' }).createIndex('doc', 'doc');
    if (!has(IDB.versions)) db.createObjectStore(IDB.versions, { keyPath: 'id', autoIncrement: true }).createIndex('key', 'key');
    if (!has(IDB.bin)) db.createObjectStore(IDB.bin, { keyPath: 'id', autoIncrement: true }).createIndex('key', 'key');
    if (!has(IDB.files)) db.createObjectStore(IDB.files);
  },
};

const openIdb = () => openDatabase(MAIN);

/**
 * This page's connection to the database `spec` ({name, version, upgrade(db), quiet}), opened
 * once (and again after it failed or was let go of). `quiet`: its troubles are not the user's
 * to hear of (a cache).
 */
function openDatabase(spec) {
  let idb = opened.get(spec.name);
  if (!idb && lifecycle.leaving) return Promise.reject(new Error('the page is being left'));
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
      const answered = () => { channel?.close(); channel = null; };
      try { req = indexedDB.open(spec.name, spec.version); } catch (e) { answered(); reject(e); return; }
      const timer = setTimeout(() => {
        reject(new Error('this browser’s storage (IndexedDB) does not answer'));
        // should it answer after all, that connection is not kept: the next call opens anew
        req.addEventListener('success', () => req.result.close());
      }, IDB_TIMEOUT);
      req.onupgradeneeded = () => {
        const tx = req.transaction;
        upgrades.add(tx);
        tx.addEventListener('complete', () => upgrades.delete(tx));
        tx.addEventListener('abort', () => upgrades.delete(tx));
        spec.upgrade(req.result);
      };
      req.onsuccess = () => {
        answered();
        clearTimeout(timer);
        const db = req.result;
        // a newer meditor in another tab upgrades the database: let it (this tab opens it again)
        db.onversionchange = () => {
          db.close();
          if (opened.get(spec.name) === p) opened.delete(spec.name);
        };
        resolve(db);
      };
      req.onerror = () => {
        answered();
        clearTimeout(timer);
        // a newer meditor in another tab has upgraded the database: this page is out of date
        if (req.error?.name === 'VersionError' && !spec.quiet) status('A newer meditor is open in another tab or window: reload this one, so that it can keep pasted images, earlier versions of drafts and the scratchpad’s file.', 'warn');
        reject(req.error);
      };
      // a tab of an older meditor (before onversionchange above) holds the database open
      req.onblocked = () => spec.quiet || status('A meditor tab or window of an older version is open: reload or close it, so that this one can keep pasted images and earlier versions of drafts.', 'warn');
    });
    idb = p;
    opened.set(spec.name, p);
    p.catch(() => { if (opened.get(spec.name) === p) opened.delete(spec.name); });
  }
  return idb;
}

/**
 * Leaving the page: an upgrade still under way is aborted, and the connection closed, so that
 * a page kept in the back/forward cache holds nothing the next page's open would wait for.
 * (Coming back, the database is opened again when it is next needed.)
 */
export function closeIdb() {
  lifecycle.leaving = true;
  for (const tx of upgrades) {
    try { tx.abort(); } catch { /* done meanwhile */ }
  }
  upgrades.clear();
  for (const p of opened.values()) p.then((db) => db.close(), () => {});
  opened.clear();
}

/**
 * Runs `fn(store)` in a transaction on the object store `name` (the images'); resolves with
 * the result of the request `fn` returned, once done.
 */
export async function idbDo(mode, fn, name = IDB.store) {
  const db = await openIdb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(name, mode);
    const r = fn(tx.objectStore(name));
    tx.oncomplete = () => resolve(r?.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

/**
 * Runs `fn(stores)` in a transaction on the stores `names` of the database `spec` (see
 * openDatabase), `stores` by name; resolves with what `fn` returned (a request: its result),
 * once done.
 */
export async function dbDo(spec, names, mode, fn) {
  const db = await openDatabase(spec);
  return new Promise((resolve, reject) => {
    const tx = db.transaction(names, mode);
    const r = fn(Object.fromEntries(names.map((n) => [n, tx.objectStore(n)])));
    tx.oncomplete = () => resolve(r instanceof IDBRequest ? r.result : r);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}
