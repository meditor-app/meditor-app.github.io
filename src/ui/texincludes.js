// The files a LaTeX document includes (\input, \include …: latex.js reads them in place), as
// the preview needs them: from the same repository and branch as the document, each the text
// the user sees of it — its tab's, if it is open; else its draft in this browser, if that was
// made on the version the branch has; else the branch's, read from GitHub once (by its blob
// sha, kept in src/ui/repocache.js too, so that opening the document again costs nothing).
// The file list (state.tree) says which exist: one it does not list is no file, and is not
// asked for. Only what the document reaches is read: latex.js says what it still needs at each
// rendering, and the page renders again once that has come. A package or class it loads
// (\usepackage{mymacros}) is read only if the repository has it (the file list says so, or it
// is open in a tab, or drafted here): amsmath is none of its files, and costs no request.
//
// A file on this computer, or a shared text, has no repository: its \input's stay links.

import { isSafePath } from '../github.js';
import { locKey } from '../tabs.js';
import { state, store } from './context.js';
import { tabs, draftKey } from './document.js';
import { report } from './errors.js';
import { keptText, rememberText } from './repocache.js';

const CONCURRENCY = 4; // files read from GitHub at once
const RETRY = 60e3; // ms before a file that could not be read is asked for again

const texts = new Map(); // owner/name:sha -> text (null: not text), read from GitHub
const byPath = new Map(); // owner/name@ref:path -> text or null, for a file the list does not say (truncated)
const failed = new Map(); // either key -> when it could not be read
const inflight = new Set(); // either key, being read
const waiting = []; // reads waiting for their turn
let running = 0;

// the file lists' entries by path (a list is replaced, not changed, when read anew)
const indexes = new WeakMap();
function entryOf(tree, path) {
  if (!tree) return null;
  let ix = indexes.get(tree);
  if (!ix || ix.n !== tree.entries.length) {
    ix = { n: tree.entries.length, map: new Map(tree.entries.filter((e) => e.type === 'file').map((e) => [e.path, e])) };
    indexes.set(tree, ix);
  }
  return ix.map.get(path) ?? null;
}

const blobId = (loc, sha) => `${loc.owner}/${loc.name}:${sha}`;

/** What `d` (a repository's document) sees of the file `path` of its branch: its text, null (no such file), false (could not be read), undefined (not read yet). */
function textOf(d, path) {
  const loc = d.loc;
  const want = { owner: loc.owner, name: loc.name, ref: loc.ref, path };
  const tab = tabs.find(locKey(want));
  if (tab && tab !== d && tab.loaded && tab.ta) return tab.ta.value;
  const entry = entryOf(d.tree, path);
  const draft = store.get(draftKey(want));
  if (draft && typeof draft.text === 'string' && (!entry || draft.sha === entry.sha)) return draft.text;
  const key = entry ? blobId(loc, entry.sha) : locKey(want);
  if (entry ? texts.has(key) : byPath.has(key)) return entry ? texts.get(key) : byPath.get(key);
  if (failed.has(key) && Date.now() - failed.get(key) < RETRY) return false;
  if (!entry && d.tree && !d.tree.truncated) return null;
  return undefined;
}

/**
 * The texts the open document's last rendering read or asked for (`d.texPaths`), for the next
 * (latex.js renderLatex's `files`): path → text, null or false; what is not known yet left out.
 * Null for a document of no repository: nothing is included then.
 */
export function texFiles(d) {
  if (d.kind !== 'repo' || !d.loc) return null;
  const files = {};
  for (const p of d.texPaths ?? []) {
    const v = textOf(d, p);
    if (v !== undefined) files[p] = v;
  }
  return files;
}

/** Whether two `files` (texFiles) are the same texts. */
export function sameFiles(a, b) {
  if (!a || !b) return a === b;
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  return ka.every((k) => Object.hasOwn(b, k) && a[k] === b[k]);
}

/** Whether the package (or class) at `path` is a file of `d`'s branch: open in a tab, drafted here, or in its file list. */
function hasPackage(d, path) {
  const loc = d.loc;
  const want = { owner: loc.owner, name: loc.name, ref: loc.ref, path };
  const tab = tabs.find(locKey(want));
  if (tab && tab !== d && tab.loaded && tab.ta) return true;
  if (entryOf(d.tree, path)) return true;
  const draft = store.get(draftKey(want));
  return !!(draft && typeof draft.text === 'string');
}

/**
 * A rendering of `d` read the files `used` and needs `needs` (renderJob's `includes`), and loads
 * packages that may be at `packages`: the ones not known yet are read (of the packages, those
 * the repository has), and `again()` is called once something new is known (it renders again,
 * if `d` is still in front).
 */
export function noteIncludes(d, { used = [], needs = [], packages = [] }, again) {
  if (d.kind !== 'repo' || !d.loc) return;
  const local = packages.filter((p) => hasPackage(d, p));
  d.texPaths = new Set([...used, ...needs, ...local]);
  let known = false;
  for (const p of [...needs, ...local]) {
    if (textOf(d, p) !== undefined) known = true;
    else fetchText(d, p, again);
  }
  if (known) later(again);
}

let pending = null;
/** `again` soon, once for all that arrives together. */
function later(again) {
  if (pending) return;
  pending = setTimeout(() => {
    pending = null;
    again();
  }, 0);
}

function fetchText(d, path, again) {
  const { owner, name, ref } = d.loc;
  const entry = entryOf(d.tree, path);
  const key = entry ? blobId(d.loc, entry.sha) : locKey({ owner, name, ref, path });
  if (inflight.has(key)) return;
  if (!entry && !isSafePath(path)) {
    byPath.set(key, null);
    later(again);
    return;
  }
  inflight.add(key);
  const repo = d.repo;
  const gh = state.gh;
  const read = async () => {
    try {
      if (entry) {
        let text = await keptText(entry.sha);
        if (text === null) {
          const blob = await gh.getBlob(owner, name, entry.sha);
          text = blob ? blob.text : null;
          if (blob) rememberText(repo, { sha: entry.sha, text: blob.text, format: blob.format });
        }
        texts.set(key, text);
      } else {
        const f = await gh.getFile(owner, name, path, ref);
        byPath.set(key, f && typeof f.text === 'string' ? f.text : null);
      }
      failed.delete(key);
    } catch (e) {
      report(e, `reading ${path} (included by a LaTeX file)`);
      failed.set(key, Date.now());
    } finally {
      inflight.delete(key);
    }
    later(again);
  };
  waiting.push(read);
  pump();
}

function pump() {
  while (running < CONCURRENCY && waiting.length) {
    const job = waiting.shift();
    running++;
    job().finally(() => {
      running--;
      pump();
    });
  }
}
