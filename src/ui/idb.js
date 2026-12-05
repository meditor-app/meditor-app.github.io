// The page's IndexedDB database: pasted images (see images.js), the drafts' earlier versions
// and the bin (history.js), and the files on this computer: the scratchpad's, and those open in
// tabs of their own (localfiles.js).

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
let idb = null;
let idbUpgrade = null; // the upgrade this page has under way: aborted when the page is left
// beforeunload or pagehide came, and no sign since that the user stayed (boot() says so too)
export const lifecycle = { leaving: false };

function openIdb() {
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
export function closeIdb() {
  lifecycle.leaving = true;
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
